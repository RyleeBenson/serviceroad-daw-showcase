"""Host-side complete-source encoding and mandatory durable checkpoint hook.

This module cannot dispatch cloud jobs or write remote storage. The authorized
host supplies an on_checkpoint callback that MUST durably preserve and read
back EVERY verified artifact plus its receipt, or throw before later paid semantic generation can begin.
"""
from __future__ import annotations
import hashlib
import importlib.util
import json
import math
import os
import pathlib
import re
import signal
import subprocess
import time

from whole_source_accounting import (
    SourceIdentity, require_whole_source, require_sha256, sha256_file,
    verify_tokenizer_evidence, source_domain_plan,
)

ACCEPTED_RUNNER_SHA256 = '2f66a1c401cdbd477e683c6a879afe2e9b62b31c92fb8d831b35d1768599b64b'
TOKENIZER_SHA256 = 'e0005d6ea838e444c83561609624f85a0c0f6fc703bade2e477eb034a327a0cc'
TOKENIZER_BYTES = 1352153056
TOKENIZER_FILE = 'yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf'


def load_accepted_wave_inspector(runner_path):
    """Reuse byte-verified WAV parsing only, never its <=60s request admission."""
    path = pathlib.Path(runner_path)
    if sha256_file(path) != ACCEPTED_RUNNER_SHA256:
        raise ValueError('accepted WAV-inspector runner identity mismatch')
    spec = importlib.util.spec_from_file_location('accepted_waveform_wave_inspector', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.wav_info


def write_new_json(path, value):
    raw = (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()
    with pathlib.Path(path).open('xb') as stream:
        stream.write(raw)
    return hashlib.sha256(raw).hexdigest()


def run_bounded(command, log_path, deadline, cancel_requested=lambda: False):
    if not isinstance(deadline, (int, float)) or isinstance(deadline, bool) or not math.isfinite(deadline):
        raise ValueError('finite monotonic stage deadline is required')
    if time.monotonic() >= deadline or cancel_requested():
        raise RuntimeError('cancelled or deadline expired before stage dispatch')
    started = time.monotonic()
    with pathlib.Path(log_path).open('xb') as log:
        log.write(('COMMAND ' + json.dumps(command) + '\n').encode()); log.flush()
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        terminated, failure = None, None
        def kill_group(sig):
            try:
                os.killpg(process.pid, sig)
            except ProcessLookupError:
                pass
        try:
            while process.poll() is None:
                cancelled = cancel_requested()
                if cancelled or time.monotonic() >= deadline:
                    if terminated is None:
                        failure = 'cancelled' if cancelled else 'deadline_expired'
                        kill_group(signal.SIGTERM)
                        terminated = time.monotonic()
                    elif time.monotonic() - terminated > 5:
                        kill_group(signal.SIGKILL)
                time.sleep(.05)
        finally:
            # Exceptions from cancellation callbacks or logging must not leave
            # an unbounded native process running outside the caller's budget.
            if process.poll() is None:
                kill_group(signal.SIGTERM)
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    kill_group(signal.SIGKILL)
                    process.wait()
            # The leader may have exited while descendants remain in its
            # dedicated group. No stage may leave background work behind.
            kill_group(signal.SIGKILL)
        result = {'exitCode': process.returncode, 'elapsedSeconds': time.monotonic() - started,
                  'logSha256': sha256_file(log_path), 'terminationReason': failure}
        if process.returncode != 0 or failure:
            error = RuntimeError('native stage did not complete: ' + json.dumps(result))
            error.stage_result = result
            raise error
        return result


def validate_checkpoint_ack(acknowledged, receipt_hash, manifest):
    if not isinstance(acknowledged, dict) or acknowledged.get('receiptSha256') != receipt_hash or acknowledged.get('readbackVerified') is not True:
        raise RuntimeError('full-source encoding receipt not durably acknowledged; later inference remains stopped')
    rows = acknowledged.get('artifacts')
    if not isinstance(rows, list) or len(rows) != len(manifest):
        raise RuntimeError('durable checkpoint must include readback of every artifact')
    expected = {x['path']: (x['sha256'], x['byteCount']) for x in manifest}
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            raise RuntimeError('invalid durable artifact acknowledgement')
        path = row.get('path')
        if not isinstance(path, str) or path in seen or path not in expected or row.get('readbackVerified') is not True or (row.get('sha256'), row.get('byteCount')) != expected[path]:
            raise RuntimeError('durable artifact readback binding mismatch')
        seen.add(path)
    return acknowledged


def run_tokenization_checkpoint(*, canonical_path, canonical_identity, region,
        accepted_runner_path, native_stages_path, native_stages_sha256, models_dir,
        attempt_dir, deadline, on_checkpoint, cancel_requested=lambda: False,
        threads=6):
    """Return only after complete observed coverage AND checkpoint acknowledgement.

    canonical_identity describes the complete canonical input, not a claim about
    any different original sample rate. The caller must separately verify its
    original→canonical immutable conversion receipt. No source selection occurs.
    Source/hashes, mode and required patches belong in the host's job identity.
    """
    if not isinstance(canonical_identity, SourceIdentity):
        raise ValueError('canonical identity must be explicit')
    if canonical_identity.sample_rate != 48000:
        raise ValueError('canonical input must be48k; no implicit conversion')
    if type(threads) is not int or not 1 <= threads <= 64:
        raise ValueError('threads outside1..64')
    if not callable(on_checkpoint):
        raise ValueError('durable checkpoint callback is required before encoding')
    require_whole_source(canonical_identity, region)
    source = pathlib.Path(canonical_path).resolve()
    engine = pathlib.Path(native_stages_path).resolve()
    require_sha256(native_stages_sha256, 'native stages executable hash')
    if sha256_file(source) != canonical_identity.sha256:
        raise ValueError('immutable full canonical source hash mismatch')
    inspect = load_accepted_wave_inspector(accepted_runner_path)
    wave = inspect(source)
    if (wave['sampleCount'], wave['sampleRateHz'], wave['channels']) != (
            canonical_identity.sample_count, 48000, canonical_identity.channels):
        raise ValueError('complete decoded WAV extent differs from bound canonical identity')
    if wave['kind'] != 3 or wave['bits'] != 32:
        raise ValueError('prepared canonical input must be IEEE-float32 WAV')
    if sha256_file(engine) != native_stages_sha256:
        raise ValueError('native stages executable identity mismatch')
    models = pathlib.Path(models_dir).resolve()
    model = models / TOKENIZER_FILE
    if model.stat().st_size != TOKENIZER_BYTES or sha256_file(model) != TOKENIZER_SHA256:
        raise ValueError('matched semantic tokenizer model identity mismatch')
    # Admission arithmetic and source diagnostics occur before any model call.
    dimensional = source_domain_plan(canonical_identity, wave['sampleCount'])
    root = pathlib.Path(attempt_dir).resolve()
    root.mkdir(parents=False, exist_ok=False)
    output, log = root / 'encoded', root / 'tokenize.log'
    result = run_bounded([str(engine), 'tokenize', str(models), str(source), str(output),
                          str(threads), '0', '32', 'cpu', 'eager'], log, deadline, cancel_requested)
    if sha256_file(source) != canonical_identity.sha256:
        raise ValueError('source changed during full-source encoding')
    coverage = verify_tokenizer_evidence(canonical_frames=wave['sampleCount'],
        mono_path=output/'tokenizer-input-mono24.f32', ids_path=output/'semantic.i32', log_path=log)
    # Verify source-visible stage's original/canonical resampling boundary too.
    text = log.read_text()
    conversions = re.findall(r'^SOURCE_CONVERSION canonical_frames=(\d+) mono24_samples=(\d+) count_remainder_48k=(\d+) original_pcm_lossless=false$', text, re.M)
    expected = (wave['sampleCount'], wave['sampleCount']//2, wave['sampleCount']%2)
    if len(conversions) != 1 or tuple(map(int, conversions[0])) != expected:
        raise ValueError('native canonical-to-mono conversion receipt is missing or inconsistent')
    files = [output/'semantic.i32', output/'tokenizer-input-mono24.f32', log]
    verified_hashes = {output/'semantic.i32': coverage['codesSha256'],
                       output/'tokenizer-input-mono24.f32': coverage['monoSha256'],
                       log: coverage['logSha256']}
    manifest = []
    for p in files:
        if sha256_file(p) != verified_hashes[p]:
            raise ValueError('artifact changed after coverage validation')
        manifest.append({'path': str(p.relative_to(root)), 'sha256': verified_hashes[p],
                         'byteCount': p.stat().st_size})
    receipt = {'schemaVersion': 'serviceroad.experimental.full-source-encoding.v1',
               'status': 'encoded_and_verified_not_yet_durable',
               'canonicalSource': {'sha256': canonical_identity.sha256, 'region': region,
                                   'channels': canonical_identity.channels},
               'nativeStagesSha256': native_stages_sha256, 'semanticTokenizerSha256': TOKENIZER_SHA256,
               'coverage': coverage, 'dimensionPlan': dimensional, 'stage': result,
               'artifacts': manifest, 'originalConversionEvidenceRequiredSeparately': True,
               'newSemanticGenerationStarted': False}
    receipt_path = root/'encoding-checkpoint.json'
    receipt_hash = write_new_json(receipt_path, receipt)
    acknowledged = on_checkpoint(root, receipt_path, receipt_hash, manifest)
    # Host must return its readback-verified durable receipt binding. A request
    # to upload, pending response or truthy boolean is not acknowledgement.
    validate_checkpoint_ack(acknowledged, receipt_hash, manifest)
    write_new_json(root/'encoding-checkpoint-ack.json', acknowledged)
    return {'receiptPath': str(receipt_path), 'receiptSha256': receipt_hash,
            'semanticPath': str(output/'semantic.i32'), 'semanticSha256': coverage['codesSha256'],
            'coverage': coverage, 'durableCheckpoint': acknowledged}
