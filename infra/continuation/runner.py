#!/usr/bin/env python3
"""Private, offline continuation file-job coordinator. No network or downloads.

The app stages immutable original-derived selected.wav and authenticated native
ABC. This runner pins existing models, supervises the new C++ command, verifies
its byte-level claims, and publishes one attempt-scoped result.json.
"""
import argparse
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import struct
import subprocess
import time

HERE = Path(__file__).resolve().parent
CONTEXT = 24576
ARTIFACTS = {
    'sourceSemantic': 'output/source-semantic.i32', 'semantic': 'output/semantic.i32',
    'latents': 'output/latent.f32', 'abc': 'output/conditioning.abc',
    'abcTokens': 'output/abc-tokens.i32', 'full': 'output/full.wav',
    'suffix': 'output/suffix.wav', 'tokenizerInput': 'output/tokenizer-input-mono24.f32',
    'nativeResult': 'output/native-result.json', 'log': 'logs/continue.log',
}


class Cancelled(RuntimeError):
    pass


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def strict_object(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, 'duplicate JSON key: ' + key)
        out[key] = value
    return out


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'), object_pairs_hook=strict_object,
                      parse_constant=lambda value: (_ for _ in ()).throw(ValueError('nonfinite JSON: ' + value)))


def write_json(path, value):
    with path.with_suffix(path.suffix + '.tmp').open('x', encoding='utf-8') as stream:
        json.dump(value, stream, indent=2, allow_nan=False)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    require(not path.exists(), 'result already exists; new attempt required')
    path.with_suffix(path.suffix + '.tmp').rename(path)


def exact_keys(value, keys, label):
    require(type(value) is dict and set(value) == set(keys.split()), label + ' has missing/unknown fields')


def integer(value, label, minimum=0, maximum=2**32-1):
    require(type(value) is int and minimum <= value <= maximum, label + ' is outside its native integer bounds')


def finite_number(value, label, minimum=0, maximum=None):
    require(type(value) in (int, float) and math.isfinite(value) and value >= minimum and
            (maximum is None or value <= maximum), label + ' is outside its native numeric bounds')


def safe_file(root, relative):
    # All names come from code; still reject links and wrong file types at each boundary.
    path = root / relative
    for parent in [path, *path.parents]:
        if parent == root:
            break
        require(not parent.is_symlink(), 'job contains symlink: ' + relative)
    require(path.is_file() and path.resolve().is_relative_to(root.resolve()), 'missing/escaping regular file: ' + relative)
    return path


def wav_info(path, scan=True):
    size = path.stat().st_size
    fmt = data = None
    with path.open('rb') as stream:
        header = stream.read(12)
        require(len(header) == 12 and header[:4] == b'RIFF' and header[8:] == b'WAVE' and
                struct.unpack_from('<I', header, 4)[0] + 8 == size, 'malformed complete RIFF/WAVE')
        while stream.tell() + 8 <= size:
            tag, length = struct.unpack('<4sI', stream.read(8)); offset = stream.tell()
            require(offset + length + (length & 1) <= size, 'truncated WAV chunk')
            if tag == b'fmt ':
                require(fmt is None and length >= 16, 'duplicate/invalid WAV format')
                fmt = struct.unpack('<HHIIHH', stream.read(16))
            elif tag == b'data':
                require(data is None, 'duplicate WAV data')
                data = (offset, length)
            stream.seek(offset + length + (length & 1))
        require(stream.tell() == size and fmt is not None and data is not None, 'WAV chunk extent mismatch')
    kind, channels, rate, byte_rate, align, bits = fmt
    require(kind == 3 and channels in (1, 2) and rate == 48000 and bits == 32 and
            align == 4 * channels and byte_rate == rate * align and data[1] > 0 and data[1] % align == 0,
            'expected finite float32 48k mono/stereo WAV')
    result = dict(sampleRateHz=rate, channels=channels, sampleCount=data[1] // align,
                  dataOffset=data[0], dataBytes=data[1], byteCount=size)
    if scan:
        result.update(scan_floats(path, offset=data[0], length=data[1]))
    return result


def scan_floats(path, offset=0, length=None):
    length = path.stat().st_size - offset if length is None else length
    require(length > 0 and length % 4 == 0, 'float artifact shape is invalid')
    peak = 0.0; over = 0
    with path.open('rb') as stream:
        stream.seek(offset)
        remaining = length
        while remaining:
            data = stream.read(min(remaining, 1024 * 1024))
            require(len(data) > 0 and len(data) % 4 == 0, 'truncated float artifact')
            for (value,) in struct.iter_unpack('<f', data):
                require(math.isfinite(value), 'nonfinite float artifact')
                peak = max(peak, abs(value)); over += abs(value) > 1
            remaining -= len(data)
    return dict(nonfiniteCount=0, peakAbs=peak, overFullscaleCount=over)


def sampling(value, label):
    exact_keys(value, 'temperature topP topK repetitionPenalty penaltyWindow minTokens maxTokens', label)
    finite_number(value['temperature'], label + '.temperature', 0, 5)
    finite_number(value['topP'], label + '.topP', 0, 1); require(value['topP'] > 0, 'topP must be positive')
    finite_number(value['repetitionPenalty'], label + '.repetitionPenalty'); require(value['repetitionPenalty'] > 0, 'repetition penalty must be positive')
    integer(value['topK'], label + '.topK', 1)
    integer(value['penaltyWindow'], label + '.penaltyWindow', 1, 100)
    integer(value['maxTokens'], label + '.maxTokens', 1, CONTEXT - 1)
    integer(value['minTokens'], label + '.minTokens', 0, value['maxTokens'])


def validate_request(request_path):
    root = request_path.parent.resolve()
    require(request_path.name == 'request.json', 'request filename is server-owned request.json')
    safe_file(root, 'request.json')
    request = read_json(request_path)
    exact_keys(request, 'schemaVersion mode jobId source conditioning style lyrics seed generation extension runtime', 'request')
    require(request['schemaVersion'] == 'serviceroad.continuation.native.request.v1' and request['mode'] == 'continue_recording', 'unsupported continuation schema/mode')
    require(type(request['jobId']) is str and re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}', request['jobId']), 'invalid jobId')
    for key in ('style', 'lyrics'):
        require(type(request[key]) is str and '\0' not in request[key], 'invalid ' + key)
    require(request['style'].strip(), 'style must be nonempty')
    integer(request['seed'], 'seed')
    source = request['source']; exact_keys(source, 'sha256 selectedFrames sampleRateHz channels', 'source')
    require(type(source['sha256']) is str and re.fullmatch('[a-f0-9]{64}', source['sha256']), 'invalid selected source hash')
    integer(source['selectedFrames'], 'selectedFrames', 48000)
    require(source['sampleRateHz'] == 48000 and type(source['sampleRateHz']) is int and type(source['channels']) is int and source['channels'] in (1, 2), 'invalid selected source format')
    selected = safe_file(root, 'input/selected.wav')
    require(sha(selected) == source['sha256'], 'immutable selected source hash mismatch')
    wave = wav_info(selected)
    require(all(wave[key] == source[key] for key in ('sampleRateHz', 'channels')) and wave['sampleCount'] == source['selectedFrames'], 'selected source decoded bounds mismatch')
    expected_frames = ((source['selectedFrames'] // 2) * 25 + 12000) // 24000
    require(0 < expected_frames < CONTEXT, 'selected source alone exhausts native context')
    condition = request['conditioning']; exact_keys(condition, 'mode sha256 symbolicMode totalScoreConfirmed', 'conditioning')
    require(type(condition['sha256']) is str and re.fullmatch('[a-f0-9]{64}', condition['sha256']), 'invalid ABC hash')
    require(condition['symbolicMode'] in ('full', 'melody') and condition['mode'] in ('abc_prefix', 'complete_abc') and
            type(condition['totalScoreConfirmed']) is bool and condition['totalScoreConfirmed'] == (condition['mode'] == 'complete_abc'), 'invalid ABC mode/complete score affirmation')
    abc_path = safe_file(root, 'input/conditioning.abc'); abc = abc_path.read_text(encoding='utf-8')
    require(sha(abc_path) == condition['sha256'] and abc and abc.endswith('\n') and '\0' not in abc, 'ABC hash/newline invariant failed')
    # Exact musical dialect validation is app-side plus inspect_abc_score in C++.
    generation = request['generation']; exact_keys(generation, 'abc semantic semanticBudgetExplicit guidanceScale', 'generation')
    sampling(generation['abc'], 'generation.abc'); sampling(generation['semantic'], 'generation.semantic')
    require(type(generation['semanticBudgetExplicit']) is bool, 'semanticBudgetExplicit must be boolean')
    finite_number(generation['guidanceScale'], 'guidanceScale', 0, 20)
    extension = request['extension']; exact_keys(extension, 'naturalMaxSeconds targetBars endingMode outroBars planningOverrun planningLoopBars', 'extension')
    finite_number(extension['naturalMaxSeconds'], 'naturalMaxSeconds'); finite_number(extension['planningOverrun'], 'planningOverrun')
    integer(extension['targetBars'], 'targetBars'); integer(extension['outroBars'], 'outroBars'); integer(extension['planningLoopBars'], 'planningLoopBars')
    require(extension['endingMode'] in ('natural', 'outro') and (extension['targetBars'] > 0) == (extension['endingMode'] == 'outro'), 'targetBars requires outro and describes total score bars')
    if extension['targetBars']:
        require(1 <= extension['outroBars'] <= extension['targetBars'], 'outroBars outside target')
    runtime = request['runtime']; exact_keys(runtime, 'device tokenizerDevice attention threads contextLength keepModels nar vaeTiled', 'runtime')
    require(runtime['device'] in ('cpu', 'cuda') and runtime['tokenizerDevice'] == 'cpu' and runtime['attention'] in ('eager', 'flash'), 'invalid explicit runtime selection')
    integer(runtime['threads'], 'threads', 1, 64)
    require(runtime['contextLength'] == CONTEXT and type(runtime['contextLength']) is int and type(runtime['keepModels']) is bool and runtime['vaeTiled'] is True, 'pinned context/residency/VAE settings invalid')
    exact_keys(runtime['nar'], 'odeSteps', 'runtime.nar'); integer(runtime['nar']['odeSteps'], 'odeSteps', 1)
    return request, sha(request_path), wave


def artifact(root, relative):
    path = safe_file(root, relative)
    return dict(path=relative, sha256=sha(path), byteCount=path.stat().st_size)


def verify_coverage(root, selected_frames, token_count, log):
    mono_count = selected_frames // 2
    mono = safe_file(root, ARTIFACTS['tokenizerInput'])
    expected = (mono_count * 25 + 12000) // 24000
    require(mono.stat().st_size == mono_count * 4 and token_count == expected, 'tokenizer input/frame count mismatch')
    scan_floats(mono)
    windows = []
    for match in re.finditer(r'^QUAL_AUDIO_COVERAGE offset_samples=(\d+) count_samples=(\d+) padded_samples=(\d+) merged_tail=([01]) feature_frames=(\d+)$', log, re.M):
        offset, count, padding, merged, features = map(int, match.groups())
        windows.append(dict(offset=offset, count=count, paddingSamples=padding, mergedTail=bool(merged), featureFrames=features))
    totals = re.findall(r'^QUAL_AUDIO_COVERAGE_TOTAL original_samples=(\d+) covered_samples=(\d+) dropped_samples=(\d+) padded_samples=(\d+)$', log, re.M)
    cursor = 0
    for window in windows:
        require(window['offset'] == cursor and 24000 <= window['count'] < 31 * 24000 and
                window['paddingSamples'] == 0 and window['featureFrames'] > 0, 'invalid/noncontiguous tokenizer coverage')
        remaining = mono_count - cursor
        merged = 30 * 24000 < remaining < 31 * 24000
        require(window['mergedTail'] == merged and window['count'] == (remaining if merged else min(30 * 24000, remaining)), 'tokenizer coverage does not match pinned tail merge')
        cursor += window['count']
    require(windows and cursor == mono_count and len(totals) == 1 and tuple(map(int, totals[0])) == (mono_count, mono_count, 0, 0), 'tokenizer did not prove complete source coverage')
    return dict(selectedFrames48k=selected_frames, monoSamples24k=mono_count, expectedTokenCount=expected,
                observedTokenCount=token_count, processedSamples24k=cursor, windows=windows, paddingSamples=0, droppedSamples=0)


def read_ids(path):
    data = path.read_bytes(); require(data and len(data) % 4 == 0, 'invalid semantic byte shape')
    ids = [v[0] for v in struct.iter_unpack('<i', data)]
    require(all(0 <= v < 32768 for v in ids), 'semantic ID outside native codebook')
    return ids


def compare_suffix(full_path, full, suffix_path, suffix, start):
    require(suffix['dataBytes'] == full['dataBytes'] - start * 8, 'suffix byte extent mismatch')
    with full_path.open('rb') as a, suffix_path.open('rb') as b:
        a.seek(full['dataOffset'] + start * 8); b.seek(suffix['dataOffset'])
        remaining = suffix['dataBytes']
        while remaining:
            count = min(remaining, 1024 * 1024)
            require(a.read(count) == b.read(count), 'suffix is not the exact full-output derivative')
            remaining -= count


def semantic_budget_policy(request, native, prefix_frames):
    """Recompute effective floor from score coordinates, never the returned floor."""
    if request['generation']['semanticBudgetExplicit']:
        return request['generation']['semantic']['minTokens'], 'explicit-semantic-budget-v1'
    score = native['abc']
    bars = score['scoreBars']; integer(bars, 'actual score bars', 1, 2**32-1)
    seconds = score['scoreDurationSeconds']
    require(type(seconds) in (int, float) and math.isfinite(seconds) and seconds > 0, 'invalid actual score duration')
    if request['conditioning']['mode'] == 'abc_prefix':
        source_bars = score['inputScoreBars']; integer(source_bars, 'input score bars', 1, 2**32-1)
        require(bars > source_bars, 'actual ABC prefix continuation does not add score bars')
        # The native final fitting clock governs added bars. Input notation can
        # contain padding and tempo projection unrelated to real source P/25.
        minimum = max(1, math.ceil((bars-source_bars) * (seconds/bars) * 25))
        return minimum, 'abc-prefix-added-bars-final-clock-v1'
    require(math.ceil(seconds*25) > prefix_frames, 'actual complete ABC no longer covers source plus extension')
    return max(1, math.ceil(seconds*25)-prefix_frames), 'complete-total-score-v1'


def verify_result(root, request):
    native = read_json(safe_file(root, ARTIFACTS['nativeResult']))
    require(native['schemaVersion'] == 'serviceroad.continuation.native.result.v1' and native['mode'] == 'continue_recording' and native['jobId'] == request['jobId'], 'native result identity mismatch')
    prefix = read_ids(safe_file(root, ARTIFACTS['sourceSemantic'])); combined = read_ids(safe_file(root, ARTIFACTS['semantic']))
    p, n = len(prefix), len(combined)
    require(n > p and combined[:p] == prefix and native['sourcePrefixFrames'] == p and native['totalSemanticFrames'] == n and
            native['newSemanticFrames'] == n-p and native['prefixCodeEquality'] is True, 'new generation/source prefix invariant failed')
    latent = safe_file(root, ARTIFACTS['latents'])
    require(latent.stat().st_size == 64*n*4 and native['latentFloats'] == 64*n, 'latent shape mismatch'); scan_floats(latent)
    abc = safe_file(root, ARTIFACTS['abc']).read_text(encoding='utf-8')
    require(abc and '\0' not in abc, 'empty/invalid actual output ABC')
    abc_tokens = safe_file(root, ARTIFACTS['abcTokens']).read_bytes()
    require(abc_tokens and len(abc_tokens) % 4 == 0 and all(0 <= x[0] < 151643 for x in struct.iter_unpack('<i', abc_tokens)), 'invalid output ABC token IDs')
    for key in ('truncated', 'repaired'):
        require(type(native['abc'][key]) is bool, 'missing ABC completion evidence')
    require(type(native['semantic']['truncated']) is bool, 'missing semantic completion evidence')
    full_path, suffix_path = safe_file(root, ARTIFACTS['full']), safe_file(root, ARTIFACTS['suffix'])
    full, suffix = wav_info(full_path), wav_info(suffix_path)
    start, end = 1920*p, 1920*n-64
    for actual, measured in ((native['full'], full), (native['suffix'], suffix)):
        require(actual['sampleRateHz'] == measured['sampleRateHz'] == 48000 and actual['channels'] == measured['channels'] == 2 and actual['sampleCount'] == measured['sampleCount'], 'output format/dimension mismatch')
    require(full['sampleCount'] == end and suffix['sampleCount'] == end-start and native['suffix']['startFrame'] == start and native['suffix']['endFrame'] == end, 'decoder lattice/suffix interval mismatch')
    compare_suffix(full_path, full, suffix_path, suffix, start)
    context = native['context']; budget = native['semantic']['budget']
    integer(budget, 'effective semantic budget', 1, CONTEXT-1)
    require(context['limit'] == CONTEXT and context['sourcePrefixFrames'] == p, 'context evidence mismatch')
    for key in ('planningPrefixTokens', 'positivePrefixTokens', 'negativePrefixTokens', 'flowChunkFrames'):
        integer(context[key], 'context.'+key, 0 if key == 'planningPrefixTokens' else 1, CONTEXT-1)
    positive, negative = context['positivePrefixTokens'], context['negativePrefixTokens']
    require(positive+p+budget <= CONTEXT and positive+n <= CONTEXT and context['flowChunkFrames'] == (CONTEXT-positive-3)//2,
            'actual positive/flow context exceeded')
    if struct.unpack('<f', struct.pack('<f', request['generation']['guidanceScale']))[0] != 1:
        require(negative+p+budget <= CONTEXT and negative+n <= CONTEXT, 'actual negative context exceeded')
    effective = native['effective']
    require(effective['runtime'] == request['runtime'] and effective['extension'] == request['extension'] and effective['seed'] == request['seed'], 'runtime settings changed')
    require(effective['generation']['semantic']['maxTokens'] == budget and effective['generation']['semanticBudgetExplicit'] == request['generation']['semanticBudgetExplicit'], 'effective generation settings mismatch')
    minimum, budget_basis = semantic_budget_policy(request, native, p)
    require(native['semantic'].get('minimum') == minimum and native['semantic'].get('budgetBasis') == budget_basis and
            effective['generation']['semantic']['minTokens'] == minimum and minimum <= n-p <= budget and
            (request['generation']['semanticBudgetExplicit'] or budget <= minimum+50), 'effective new-frame floor/budget mismatch')
    if request['conditioning']['mode'] == 'abc_prefix':
        require(context['planningPrefixTokens'] + request['generation']['abc']['maxTokens'] <= CONTEXT, 'actual planning context exceeded')
    else:
        require(context['planningPrefixTokens'] == 0, 'complete ABC unexpectedly used planner')
    # Score-aligned budget is intentionally derived by the native engine.
    for phase in ('abc', 'semantic'):
        for key, value in request['generation'][phase].items():
            if phase == 'semantic' and key in ('minTokens', 'maxTokens'):
                continue
            require(math.isclose(effective['generation'][phase][key], value, rel_tol=1e-6, abs_tol=1e-7), 'effective sampling changed: '+phase+'.'+key)
    require(math.isclose(effective['generation']['guidanceScale'], request['generation']['guidanceScale'], rel_tol=1e-6, abs_tol=1e-7), 'effective CFG changed')
    log = safe_file(root, ARTIFACTS['log']).read_text(errors='replace')
    require(re.search(r'^CONTINUATION_PROGRESS complete 1 1$', log, re.M), 'native pipeline completion missing')
    coverage = verify_coverage(root, request['source']['selectedFrames'], p, log)
    require(sha(safe_file(root, 'input/selected.wav')) == request['source']['sha256'] and
            sha(safe_file(root, 'input/conditioning.abc')) == request['conditioning']['sha256'], 'immutable native input changed during execution')
    return native, coverage, {key: artifact(root, relative) for key, relative in ARTIFACTS.items()}


def supervise(root, engine, models, request, timeout_seconds):
    log_path = root / ARTIFACTS['log']; start = time.monotonic()
    record = dict(stage='continue', startedAt=now(), requestedDevice=request['runtime']['device'])
    cancellation = False; timed_out = False; signalled_at = None
    with log_path.open('xb') as log:
        command = [str(engine), '--job', str(root), '--models', str(models)]
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        while process.poll() is None:
            cancellation = cancellation or (root/'cancel.request').exists()
            timed_out = timed_out or time.monotonic()-start >= timeout_seconds
            if cancellation or timed_out:
                if signalled_at is None:
                    process.terminate(); signalled_at=time.monotonic()
                elif time.monotonic()-signalled_at > 5:
                    process.kill()
            time.sleep(0.1)
        code = process.wait()
    content = log_path.read_text(errors='replace')
    record.update(exitCode=code, finishedAt=now(), elapsedSeconds=time.monotonic()-start,
                  logPath=ARTIFACTS['log'], logSha256=sha(log_path),
                  observedBackendLines=[line for line in content.splitlines() if '[yue2] backend:' in line],
                  cancelled=cancellation, timedOut=timed_out)
    return record


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', type=Path, required=True)
    parser.add_argument('--models', type=Path, required=True)
    parser.add_argument('--engine', type=Path, required=True)
    parser.add_argument('--timeout-seconds', type=float, required=True)
    parser.add_argument('--validate-only', action='store_true')
    args = parser.parse_args(argv)
    require(args.request.is_absolute() and args.models.is_absolute() and args.engine.is_absolute(), 'server-owned absolute runtime paths required')
    root = args.request.parent.resolve(); result_path=root/'result.json'
    # A validation-only read never owns or publishes an attempt.
    if args.validate_only:
        request, request_hash, wave = validate_request(args.request)
        print(json.dumps(dict(valid=True,requestSha256=request_hash,selectedFrames=wave['sampleCount']))); return 0
    # Reject collision before the terminal-receipt try block. Exactly one
    # invocation may write this attempt, including while model hashes are read.
    require(not result_path.exists() and not (root/'output').exists() and not (root/'logs').exists(),
            'attempt already has results/output/logs; use a new attempt')
    descriptor = os.open(root/'.continuation-owner', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(descriptor,'w') as owner:
        owner.write(json.dumps({'pid':os.getpid(),'startedAt':now()})+'\n')
    # The marker deliberately remains after failure/interrupt. Recovery reads
    # this attempt; replaying inference always requires a new authorized attempt.
    result = dict(schemaVersion='serviceroad.continuation.result.v1',mode='continue_recording',status='failed',startedAt=now(),runtime={'stages':[]})
    try:
        request, request_hash, wave = validate_request(args.request)
        result.update(jobId=request['jobId'],requestSha256=request_hash,request=request,source=request['source'],conditioning=request['conditioning'])
        finite_number(args.timeout_seconds,'timeoutSeconds',0); require(args.timeout_seconds>0,'positive inherited timeout required')
        if (root/'cancel.request').exists(): raise Cancelled('cancelled before execution')
        require(not (root/'output').exists() and not (root/'logs').exists(), 'new attempt required; output/logs already exist')
        (root/'logs').mkdir(mode=0o700)
        engine=args.engine.resolve(); models=args.models.resolve()
        require(engine.is_file(), 'native executable missing')
        manifest=read_json(HERE/'models-manifest.json'); provenance=read_json(HERE/'runtime-provenance.json')
        require(sha(HERE/'models-manifest.json')==provenance['modelsManifestSha256'], 'retained model manifest changed')
        for name, expected in manifest['files'].items():
            path=models/name
            require(path.is_file() and not path.is_symlink() and path.stat().st_size==expected['byteCount'] and sha(path)==expected['sha256'], 'pinned model identity mismatch: '+name)
        result['runtime'].update(provenance,modelFiles=manifest['files'],executableSha256=sha(engine),runnerSha256=sha(Path(__file__)),
            requestedDevice=request['runtime']['device'],attention=request['runtime']['attention'],threads=request['runtime']['threads'])
        def on_signal(_sig,_frame):
            # Cooperative marker and five-second native termination grace are the
            # same existing execution policy. Parent process group is preserved.
            (root/'cancel.request').touch(exist_ok=True)
        prior={sig:signal.signal(sig,on_signal) for sig in (signal.SIGTERM,signal.SIGINT)}
        try: record=supervise(root,engine,models,request,args.timeout_seconds)
        finally:
            for sig,handler in prior.items(): signal.signal(sig,handler)
        result['runtime']['stages'].append(record)
        if record['cancelled'] or (root/'cancel.request').exists(): raise Cancelled('cancelled during native continuation')
        require(not record['timedOut'], 'continuation exceeded inherited execution deadline')
        require(record['exitCode']==0, 'native continuation failed with exit '+str(record['exitCode']))
        if request['runtime']['device']=='cuda':
            require(sum('backend: CUDA' in line for line in record['observedBackendLines'])>=2, 'AR/NAR and VAE CUDA backend evidence missing')
        native, coverage, artifacts=verify_result(root,request)
        if (root/'cancel.request').exists(): raise Cancelled('cancelled before result publication')
        require(sha(args.request)==request_hash, 'immutable request changed during execution')
        result.update(nativeResult=native,coverage=coverage,artifacts=artifacts,status='completed')
    except Exception as error:
        result['status']='cancelled' if isinstance(error,Cancelled) else 'failed'
        result['error']=dict(type=type(error).__name__,message=str(error))
        result['artifacts']={}
        for key, relative in ARTIFACTS.items():
            try: result['artifacts'][key]=artifact(root,relative)
            except (ValueError,OSError): pass
    result['finishedAt']=now(); write_json(result_path,result)
    print(json.dumps(result,allow_nan=False)); return 0 if result['status']=='completed' else 2


if __name__=='__main__':
    raise SystemExit(main())
