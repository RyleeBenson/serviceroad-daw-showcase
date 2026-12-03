#!/usr/bin/env python3
"""Private, offline-cache-only SheetSage2 original-author qualification adapter.

Importing this module performs no model/dependency initialization, network access,
or filesystem writes. Inputs are canonical prepared PCM16 WAVs, never media URLs.
"""
import argparse
import base64
import binascii
import copy
from fractions import Fraction
import hashlib
import importlib
import importlib.metadata
import io
import json
import math
import os
from pathlib import Path
import shutil
import struct
import stat
import sys
import time
import uuid

HERE = Path(__file__).resolve().parent
PROTOCOL = 'service-road-sheetsage2-author-v1'
MULTIWINDOW_PROTOCOL = 'service-road-sheetsage2-author-multiwindow-v1'
MULTIWINDOW = False
MODEL_REVISION = '398b22834dac7dd05e09b9c4e40a39fc479ec502'
PARENT_REVISION = 'd8ba1c745e733b3908ce6ad16ebeb17ac7600a42'
MODEL_SHA256 = 'b235f68091a5f5b644000f2b5acb57d1e70432aca2b34ab1b9cf27236e1f4274'
MODEL_ID = 'm-a-p/SheetSage2'
MODEL = dict(repository=MODEL_ID, revision=MODEL_REVISION, codeRevision=MODEL_REVISION,
             sha256=MODEL_SHA256, parentRepository='m-a-p/MERT-v2-FullSong',
             parentRevision=PARENT_REVISION, dtype='fp32')
MAX_SECONDS = 300
MAX_SAMPLES = MAX_SECONDS * 24000
MAX_WAV_BYTES = 44 + 2 * MAX_SAMPLES
MAX_REQUEST_BYTES = 20 * 1024 * 1024
MAX_RESPONSE_BYTES = 16 * 1024 * 1024
MAX_TOKENS = 5120


class AdapterError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode_json(value, *, pretty=False):
    return json.dumps(value, allow_nan=False, ensure_ascii=False,
                      indent=2 if pretty else None, separators=None if pretty else (',', ':')).encode()


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode_json(value, pretty=True) + b'\n')


def read_json(path):
    return json.loads(Path(path).read_text(), parse_constant=lambda x: (_ for _ in ()).throw(ValueError('Nonfinite JSON')))


def read_wav_file(path):
    """Bound disk reads too, before model initialization or output allocation."""
    path = Path(path)
    with path.open('rb') as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise AdapterError('PREPARED_WAV_FILE', 'Prepared input must be a regular WAV file')
        data = stream.read(MAX_WAV_BYTES + 1)
    prepared_wav(data)
    return data


def prepared_wav(data):
    """Accept only the exact 44-byte-header format emitted by the Node preparer.

    An exact RIFF/data size check prevents hidden trailing bytes, shortened data,
    ancillary chunks, float WAVs, compressed audio, and duration truncation.
    """
    if not isinstance(data, bytes) or len(data) < 44 or len(data) > MAX_WAV_BYTES:
        raise AdapterError('PREPARED_WAV_SIZE', f'Prepared WAV exceeds the configured {MAX_SECONDS}-second transport capacity or is incomplete; no truncation is performed.')
    if data[:4] != b'RIFF' or data[8:16] != b'WAVEfmt ' or data[36:40] != b'data':
        raise AdapterError('PREPARED_WAV_FORMAT', 'Require canonical 44-byte-header PCM16 mono 24 kHz WAV.')
    riff_size, fmt_size = struct.unpack_from('<I', data, 4)[0], struct.unpack_from('<I', data, 16)[0]
    fmt, channels, rate, byte_rate, align, bits = struct.unpack_from('<HHIIHH', data, 20)
    data_size = struct.unpack_from('<I', data, 40)[0]
    if (riff_size != len(data) - 8 or fmt_size != 16 or (fmt, channels, rate, byte_rate, align, bits) != (1, 1, 24000, 48000, 2, 16)
            or data_size != len(data) - 44 or data_size % 2):
        raise AdapterError('PREPARED_WAV_FORMAT', 'Prepared WAV header, format, or exact sample extent does not match its bytes.')
    count = data_size // 2
    if not 1025 <= count <= MAX_SAMPLES:
        raise AdapterError('PREPARED_WAV_SAMPLES', f'Prepared WAV requires 1025–{MAX_SAMPLES} samples; this is a transport capacity, not a product limit.')
    duration = count / 24000
    return dict(sha256=sha(data), bytes=len(data), sampleCount=str(count), sampleRateHz=24000,
                channels=1, format='wav-pcm-s16le', durationSeconds=duration, selectionSeconds=[0, duration])


def error_dict(exc):
    return dict(code=getattr(exc, 'code', type(exc).__name__), message=str(exc)[:2000])


def new_output(output, data):
    receipt = prepared_wav(data)
    output = Path(output)
    output.mkdir(parents=True, exist_ok=False)
    (output / 'input').mkdir()
    (output / 'input/prepared.wav').write_bytes(data)
    write_json(output / 'input/receipt.json', receipt)
    (output / 'native').mkdir()
    return output, receipt


def artifact_inventory(output, *, include_base64=True):
    """Only output evidence is returned inline. Input WAV is retained separately."""
    rows = []
    budget = 0
    for root in ('native', 'derived', 'reports'):
        directory = Path(output) / root
        if not directory.exists():
            continue
        for path in sorted(directory.rglob('*')):
            if path.is_symlink():
                raise AdapterError('ARTIFACT_SYMLINK', 'Artifact symlinks are not supported')
            if not path.is_file():
                continue
            size = path.stat().st_size
            budget += 4 * ((size + 2) // 3) + 512
            if include_base64 and budget > MAX_RESPONSE_BYTES:
                raise AdapterError('RESPONSE_TOO_LARGE', 'Complete artifacts are retained locally; their envelope exceeds 16 MiB. No artifact is truncated or silently omitted.')
            data = path.read_bytes()
            row = dict(path=path.relative_to(output).as_posix(), bytes=len(data), sha256=sha(data))
            if include_base64:
                row['base64'] = base64.b64encode(data).decode('ascii')
            rows.append(row)
    return rows


def snapshot_native(output):
    return {r['path']: r for r in artifact_inventory(output, include_base64=False) if r['path'].startswith('native/')}


def assert_native_unchanged(output, original):
    if snapshot_native(output) != original:
        raise AdapterError('NATIVE_ARTIFACT_CHANGED', 'A retained original-author artifact changed during conversion')


def check_stock(output, receipt, helpers):
    stock = read_json(output / 'native/result.json')
    tokens = read_json(output / 'native/tokens.json')
    decoded = read_json(output / 'native/events.json')
    if stock.get('duration_seconds') != receipt['durationSeconds']:
        raise AdapterError('AUTHOR_INPUT_EXTENT', 'Author result duration differs from exact prepared WAV samples')
    raw, reconstructed, lookup = helpers.decode(tokens, receipt['durationSeconds'])
    if json.loads(json.dumps(reconstructed)) != decoded:
        raise AdapterError('AUTHOR_EVENT_LINEAGE', 'Retained events do not equal the pinned token decode and stitch')
    return stock, tokens, raw, decoded, lookup


def note_projection(raw, decoded, lookup, duration):
    projected = copy.deepcopy(decoded)
    per_note = []
    raw_index = {event['subbeat']: index for index, event in enumerate(raw['events'])}
    if len(raw_index) != len(raw['events']):
        raise AdapterError('AMBIGUOUS_EVENT_LINEAGE', 'Repeated raw subbeats cannot be assigned unambiguous note lineage')
    for event_index, event in enumerate(projected['events']):
        for note_index, note in enumerate(event['values'].get('melody', [])):
            step = event['source_subbeat']
            duration_steps = note.get('duration_steps')
            if type(duration_steps) is not int or duration_steps <= 0 or note.get('track') not in (0, 1):
                raise AdapterError('UNSUPPORTED_NATIVE_NOTE', 'Native note duration or track is unsupported')
            start, end = float(event['time']), float(lookup(step + duration_steps))
            if not math.isfinite(end) or end <= start or end >= MAX_SECONDS:
                # The timing helper clamps at the model horizon: there is no evidence
                # for a complete emitted note tail at or beyond that clamp.
                raise AdapterError('UNSUPPORTED_NATIVE_HORIZON', 'Native duration reaches an unverified or clamped window horizon')
            per_note.append(dict(sourceId=f'window-0/event-{event_index}/note-{note_index}',
                rawEventIndex=raw_index[step], eventIndex=event_index, noteIndex=note_index,
                pitch=note['pitch'], track=note['track'], nativeVoice='Vocal' if note['track'] == 0 else 'Ins',
                sourceSubbeat=step, durationSteps=duration_steps,
                estimatedAudioOnsetSeconds=start, stockClippedEndSeconds=note['end_time'], nativeEndSeconds=end,
                audibleOverlapSeconds=[start, min(duration, end)],
                boundary='right_censored' if end > duration else 'within_selection',
                nativeOnsetQuarters=str(Fraction(step, 4)), nativeDurationQuarters=str(Fraction(duration_steps, 4)),
                expectedAbcOnsetQuarters=None, expectedAbcDurationQuarters=None, noteGridMatched=False))
            note['end_time'] = end
    outside = [dict(rawEventIndex=i, sourceSubbeat=e['subbeat'], estimatedOnsetSeconds=lookup(e['subbeat']),
                    notes=copy.deepcopy(e['values'].get('melody', [])))
               for i, e in enumerate(raw['events']) if lookup(e['subbeat']) >= duration - 1e-4]
    return projected, per_note, outside


def require_lossless_voices(per_note, helpers):
    rows = [[n['estimatedAudioOnsetSeconds'], n['nativeEndSeconds'], n['pitch'], n['track']] for n in per_note]
    clean, diagnostics = helpers.exports.notation_notes(rows)
    if len(clean) != len(rows) or sorted(clean) != sorted(rows) or diagnostics:
        raise AdapterError('UNSUPPORTED_NOTATION_LOSS', 'Author notation_notes would clip/drop overlapping notes: ' + '; '.join(diagnostics))


def verify_score_lineage(directory, per_note, helpers):
    """Verify native durations against the author's own score arrays and serializer.

    This does not invent or serialize notes. It checks every source note against
    the score object actually serialized by verified author helpers.
    """
    n = helpers.notation
    score = n.build_rebuilt_abc_score(directory / 'notation/song_melody.mid', directory / 'notation/song_beats.txt',
        directory / 'notation/song_chords.txt', directory / 'notation/song_keys.txt', directory / 'notation/song_structures.txt')
    n.validate_serialized_abc((directory / 'score.abc').read_text(), score)
    unit = n.abc_unit_denominator(score)
    padding = []
    for measure in score.measures:
        amount = Fraction(n._measure_padding_units(measure, unit) * 4, unit)
        if amount:
            grid_index = measure.start_t if measure.pad_before else measure.end_t
            native_quarter = sum((Fraction(1, int(x)) for x in score.subbeat_denominators[:grid_index]), Fraction())
            padding.append(dict(measure=measure.index, gridIndex=grid_index, atNativeQuarter=str(native_quarter),
                                side='leading' if measure.pad_before else 'trailing', quarters=str(amount)))
    mapped = set()
    for note in per_note:
        start = n._quantize_time(note['estimatedAudioOnsetSeconds'], score.subbeat_times)
        end = n._quantize_time(note['nativeEndSeconds'], score.subbeat_times)
        if end <= start or start < 0 or end >= len(score.subbeat_times):
            raise AdapterError('NATIVE_NOTE_GRID_MISMATCH', 'Author grid cannot retain the native note extent')
        # Fractions come from declared meter arithmetic, not fitted wall-clock time.
        onset = sum((Fraction(1, int(x)) for x in score.subbeat_denominators[:start]), Fraction())
        length = sum((Fraction(1, int(x)) for x in score.subbeat_denominators[start:end]), Fraction())
        if onset != Fraction(note['nativeOnsetQuarters']) or length != Fraction(note['nativeDurationQuarters']):
            raise AdapterError('NATIVE_NOTE_GRID_MISMATCH', 'Author quantization changes emitted native onset or duration')
        arr = score.voice_arrs[note['nativeVoice']]
        sustain = note['pitch'] * 2 + 2
        if int(arr[start]) != sustain + 1 or any(int(v) != sustain for v in arr[start + 1:end]):
            raise AdapterError('NATIVE_NOTE_IDENTITY_MISMATCH', 'Author score changed note pitch, onset, or duration')
        # Trailing padding inside a note would add an unsupported duration.
        if any(start < p['gridIndex'] < end for p in padding):
            raise AdapterError('UNSUPPORTED_INTERIOR_PADDING', 'Notation padding interrupts a native note')
        offset = sum((Fraction(p['quarters']) for p in padding
                      if p['gridIndex'] <= start), Fraction())
        note.update(expectedAbcOnsetQuarters=str(onset + offset), expectedAbcDurationQuarters=str(length),
                    notationGridStart=start, notationGridEnd=end, noteGridMatched=True)
        mapped.add((note['nativeVoice'], start))
    score_onsets = {(voice, i) for voice, arr in score.voice_arrs.items() for i, v in enumerate(arr) if int(v) % 2}
    if score_onsets != mapped or len(mapped) != len(per_note):
        raise AdapterError('NOTE_COUNT_MISMATCH', 'Author score introduced, merged, or dropped note onsets')
    return padding


def convert_retained(output, receipt, helpers, *, recover=True):
    original = snapshot_native(output)
    stock, tokens = read_json(output / 'native/result.json'), read_json(output / 'native/tokens.json')
    original_abc = (output / 'native/score.abc').read_text() if (output / 'native/score.abc').is_file() else None
    original_error = stock.get('abc_error')
    report = dict(schemaVersion=1, sourceSelectionSeconds=receipt['selectionSeconds'], projectionExtentSeconds=None,
        sourceSelectedNotes=stock.get('melody_notes', 0),
        perNote=[], projectedSoundingNotes=0, noteMappingVerified=False, notationLeadingQuarterNotes='0', outsideSelectionEvents=[], nativeWarnings=stock.get('warnings', []), nativeDiagnostics=stock.get('diagnostics', []), derivedDiagnostics=[],
        losses=[], recoveryAttempted=False, originalArtifactsUnchanged=True, inferenceRepeated=False,
        confidence=None, reviewRequired=True, originalQualificationPassed=False)
    notation = dict(status='failed', originalAbc=original_abc, candidateAbc=None,
                    originalError=original_error, recoveryError=None)
    try:
        stock, tokens, raw, decoded, lookup = check_stock(output, receipt, helpers)
        report['sourceSelectedNotes'] = sum(len(e['values'].get('melody', [])) for e in decoded['events'])
        projector = getattr(helpers, 'project_notes', note_projection)
        projected, per_note, outside = projector(raw, decoded, lookup, receipt['durationSeconds'])
        report.update(perNote=per_note, outsideSelectionEvents=outside)
        report['projectionExtentSeconds'] = max([receipt['durationSeconds']] + [n['nativeEndSeconds'] for n in per_note])
        report['losses'] = [dict(kind='right_censored_terminal_note', sourceId=n['sourceId'],
            audibleEndSeconds=receipt['durationSeconds'], symbolicEndSeconds=n['nativeEndSeconds'],
            meaning='Emitted native duration is retained; no audio beyond the selected WAV is claimed.')
            for n in per_note if n['boundary'] == 'right_censored']
        if outside:
            report['losses'].append(dict(kind='out_of_scope_onsets', count=len(outside), meaning='Raw decode retained; outside onsets excluded using the unchanged author stitcher epsilon of 0.0001 seconds.'))
        report['losses'].append(dict(kind='tempo_projection', meaning='ABC uses one global tempo; native nonuniform timestamp map remains in retained events.'))
        require_lossless_voices(per_note, helpers)
        if original_abc and not original_error:
            # A stock score can exist despite a silently clipped native duration.
            # Keep it untouched, reject that candidate, then try isolated recovery.
            try:
                report['notationPadding'] = verify_score_lineage(output / 'native', per_note, helpers)
                if any('notation only:' in d for d in report['nativeDiagnostics']):
                    raise AdapterError('UNSUPPORTED_NOTATION_LOSS', 'Original author notation reported a note adjustment')
                notation.update(status='native', candidateAbc=original_abc)
                report['originalQualificationPassed'] = True
            except (ValueError, RuntimeError, OSError) as exc:
                report['nativeCandidateRejected'] = error_dict(exc)
                for note in per_note:
                    note.update(expectedAbcOnsetQuarters=None, expectedAbcDurationQuarters=None, noteGridMatched=False)
                if not recover:
                    raise
        if notation['status'] != 'native' and recover:
            report['recoveryAttempted'] = True
            derived = output / 'derived'
            derived.mkdir(exist_ok=False)
            exported = helpers.exports.export_result(projected, helpers.tokenizer, derived, report['projectionExtentSeconds'])
            payload = exported.pop('payload')
            write_json(derived / 'result.json', exported)
            report['derivedDiagnostics'] = exported.get('diagnostics', [])
            if exported.get('abc_error') or not payload.get('abc'):
                raise AdapterError('AUTHOR_RECOVERY_NOTATION_FAILED', exported.get('abc_error') or 'Author exporter returned no ABC')
            if any('notation only:' in diagnostic for diagnostic in report['derivedDiagnostics']):
                raise AdapterError('UNSUPPORTED_NOTATION_LOSS', 'Author exporter reported a notation-only note adjustment')
            report['notationPadding'] = verify_score_lineage(derived, per_note, helpers)
            notation.update(status='derived', candidateAbc=payload['abc'])
        elif notation['status'] != 'native':
            notation['recoveryError'] = 'Conversion-only recovery was not requested'
        if report.get('notationPadding'):
            report['losses'].append(dict(kind='notation_only_padding', measures=report['notationPadding'],
                                        meaning='Author serializer pads partial bars; per-note ABC offsets include this padding.'))
        if report['projectionExtentSeconds'] > receipt['durationSeconds']:
            report['losses'].append(dict(kind='terminal_label_context', fromSeconds=receipt['durationSeconds'],
                toSeconds=report['projectionExtentSeconds'], meaning='Final decoded labels extend to the symbolic horizon; heard harmony is not asserted beyond the WAV.'))
    except (ValueError, RuntimeError, OSError) as exc:
        notation.update(status='failed', candidateAbc=None, recoveryError=str(exc))
        report['failure'] = error_dict(exc)
    report['noteMappingVerified'] = bool(notation['candidateAbc']) and all(n['noteGridMatched'] for n in report['perNote'])
    report['projectedSoundingNotes'] = len(report['perNote']) if report['noteMappingVerified'] else 0
    report['notationLeadingQuarterNotes'] = str(sum((Fraction(p['quarters']) for p in report.get('notationPadding', []) if p['side'] == 'leading' and p['gridIndex'] == 0), Fraction()))
    for loss in report['losses']:
        loss['code'] = loss.pop('kind')
        loss['message'] = loss.pop('meaning', loss['code'])
    for warning in report['nativeWarnings']:
        report['losses'].append(dict(code='author_inference_warning', message=str(warning)))
    for diagnostic in report['nativeDiagnostics']:
        report['losses'].append(dict(code='author_native_notation_diagnostic', message=str(diagnostic)))
    for diagnostic in report['derivedDiagnostics']:
        report['losses'].append(dict(code='author_derived_notation_diagnostic', message=str(diagnostic)))
    assert_native_unchanged(output, original)
    write_json(output / 'reports/loss-report.json', report)
    return stock, tokens, notation, report


def finish_envelope(output, receipt, helpers, *, inference, recover=True):
    stock, tokens, notation, report = convert_retained(output, receipt, helpers, recover=recover)
    saturated = any(len(row['tokens']) >= MAX_TOKENS for row in tokens)
    inference = dict(inference, outcome='complete', tokenSaturated=saturated)
    # A score is not a completeness/quality claim. Saturated output stays visible but
    # cannot acquire an original qualification pass.
    original_passed = report['originalQualificationPassed'] and not saturated and bool(report['sourceSelectedNotes'])
    if MULTIWINDOW and any(row.get('decode_warning') is not None for row in tokens):
        original_passed = False
    if saturated:
        report['losses'].append(dict(code='possible_token_truncation', message='Decoder reached its token bound; coverage is not verified.', maximumTokens=MAX_TOKENS))
        write_json(output / 'reports/loss-report.json', report)
    write_json(output / 'reports/runtime-sources.json', read_json(HERE / 'author-sources.json'))
    write_json(output / 'reports/parent-sources.json', read_json(HERE / 'parent-sources.json'))
    envelope = dict(protocol=PROTOCOL, schemaVersion=1, preparedWav=receipt, model=MODEL,
        inference=inference, notation=notation, lossReport=report,
        qualification=dict(originalPassed=original_passed, productionQualified=False, ownerAccepted=False),
        limits=dict(maximumSeconds=MAX_SECONDS, maximumSamples=MAX_SAMPLES, maximumResponseBytes=MAX_RESPONSE_BYTES,
                    scope='native-overlapping-full-selection' if MULTIWINDOW else 'one-window-backend-only', productLimit=False))
    write_json(output / 'artifact-manifest.json', artifact_inventory(output, include_base64=False))
    envelope['artifacts'] = artifact_inventory(output)
    body = encode_json(envelope)
    if len(body) > MAX_RESPONSE_BYTES:
        raise AdapterError('RESPONSE_TOO_LARGE', 'Complete artifacts are retained locally; serialized envelope exceeds 16 MiB. Nothing was truncated.')
    (output / 'envelope.json').write_bytes(body)
    return envelope


class AuthorBackend:
    """Explicit initialization of already available local model/parent caches only."""
    def __init__(self, cache_dir):
        self.cache_dir = str(Path(cache_dir).resolve())
        self.model = None
        self.helpers = None
        self._dynamic_cache = None
        self._dynamic_manifests = None

    def verify_runtime(self, required_modules=()):
        from author_integrity import verify_dynamic_modules
        if self._dynamic_cache is None:
            raise AdapterError('MODEL_RUNTIME_UNVERIFIED', 'Author runtime has no fresh verified dynamic module cache')
        audit = verify_dynamic_modules(self._dynamic_cache, self._dynamic_manifests, required_modules=required_modules)
        if hasattr(self, 'runtime'):
            self.runtime['executableSourceVerification'] = audit
        return audit

    def initialize(self):
        if self.model is not None:
            return
        if sys.version_info[:2] not in ((3, 10), (3, 11)):
            raise AdapterError('AUTHOR_PYTHON_VERSION', 'The qualified original-author environment requires Python 3.10 or 3.11')
        # Enforced before loading transformers or touching the HF cache. No token,
        # credential setup, package installation, or download path is provided.
        os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_IMPLICIT_TOKEN='1',
                          HF_HUB_DISABLE_TELEMETRY='1', TOKENIZERS_PARALLELISM='false')
        versions = {}
        for line in (HERE / 'requirements-author.txt').read_text().splitlines():
            name, expected = line.split('==')
            observed = importlib.metadata.version(name)
            if observed.split('+')[0] != expected:
                raise AdapterError('AUTHOR_DEPENDENCY_VERSION', name + ' must match the pinned official requirements')
            versions[name] = observed
        from author_integrity import fresh_modules_cache, confirm_modules_cache, verify_source_set
        self._dynamic_cache = fresh_modules_cache()
        import torch
        if not torch.cuda.is_available() or torch.cuda.get_device_capability() != (7, 5) or 'T4' not in torch.cuda.get_device_name():
            raise AdapterError('AUTHOR_GPU_PROFILE', 'This private backend requires the qualified T4 FP32 profile; no fallback GPU or CPU inference')
        from huggingface_hub import hf_hub_download
        from transformers import AutoModel
        from transformers.utils.hub import HF_MODULES_CACHE as HUB_MODULES_CACHE
        from transformers.dynamic_module_utils import HF_MODULES_CACHE as DYNAMIC_MODULES_CACHE
        confirm_modules_cache(self._dynamic_cache, hub_cache=HUB_MODULES_CACHE, dynamic_cache=DYNAMIC_MODULES_CACHE)
        from author_helpers import AuthorHelpers
        weights = Path(hf_hub_download(MODEL_ID, 'model.safetensors', revision=MODEL_REVISION,
                        cache_dir=self.cache_dir, local_files_only=True, token=False))
        digest = hashlib.sha256()
        with weights.open('rb') as stream:
            for block in iter(lambda: stream.read(8 << 20), b''):
                digest.update(block)
        if digest.hexdigest() != MODEL_SHA256:
            raise AdapterError('AUTHOR_WEIGHT_INTEGRITY', 'Pinned SheetSage2 adapter weight hash mismatch')
        author_sources = read_json(HERE / 'author-sources.json')
        parent_sources = read_json(HERE / 'parent-sources.json')
        source_paths = []
        for row in author_sources:
            path = Path(hf_hub_download(MODEL_ID, row['name'], revision=MODEL_REVISION,
                           cache_dir=self.cache_dir, local_files_only=True, token=False))
            source_paths.append(path.parent)
        source_paths = list(dict.fromkeys(source_paths))
        verify_source_set(source_paths, author_sources)
        parent_paths = []
        for row in parent_sources:
            path = Path(hf_hub_download(MODEL['parentRepository'], row['name'], revision=PARENT_REVISION,
                cache_dir=self.cache_dir, local_files_only=True, token=False))
            parent_paths.append(path.parent)
        verify_source_set(list(dict.fromkeys(parent_paths)), parent_sources)
        self._dynamic_manifests = [dict(repository=MODEL_ID, revision=MODEL_REVISION, files=author_sources),
                                  dict(repository=MODEL['parentRepository'], revision=PARENT_REVISION, files=parent_sources)]
        torch.set_num_threads(4)
        torch.manual_seed(0)
        torch.backends.cuda.matmul.allow_tf32 = False
        torch.backends.cudnn.allow_tf32 = False
        model = AutoModel.from_pretrained(MODEL_ID, revision=MODEL_REVISION, code_revision=MODEL_REVISION,
            cache_dir=self.cache_dir, local_files_only=True, token=False, trust_remote_code=True,
            torch_dtype=torch.float32, attn_implementation='sdpa').eval().to('cuda')
        if (model.config.base_model_revision != PARENT_REVISION or model.config.sampling_rate != 24000
                or model.hparams.input_audio_length != 300 or model.max_output_seq_len != MAX_TOKENS):
            self.model = None
            raise AdapterError('AUTHOR_MODEL_CONFIG', 'Pinned model shape, parent, rate, or decoder bound differs')
        audit = self.verify_runtime(required_modules=(model.__class__.__module__, model.config.__class__.__module__, model.encoder.__class__.__module__))
        if MULTIWINDOW:
            from author_multiwindow import MultiwindowAuthorHelpers
            self.helpers = MultiwindowAuthorHelpers(source_paths)
        else:
            self.helpers = AuthorHelpers(source_paths)
        self.model = model
        self.runtime = dict(dependencies=versions, python=sys.version, device=torch.cuda.get_device_name(),
            dtype='fp32', offlineCacheOnly=True, executableSourceVerification=audit)

    def infer(self, data, native, receipt):
        """Use author decoder/stitch/export functions, checkpointing before notation.

        Equivalent to the pinned pipeline's single default window; intermediate
        tokens/events are retained before invoking its unchanged exporter.
        """
        if self.model is None:
            raise AdapterError('MODEL_NOT_INITIALIZED', 'Initialize the pinned offline author model explicitly before inference')
        self.verify_runtime()
        import numpy as np
        import torch
        package = self.model.__class__.__module__.rsplit('.', 1)[0]
        gen = importlib.import_module(package + '.generation_sheetsage2')
        audio_module = importlib.import_module(package + '.audio_sheetsage2')
        exporter = importlib.import_module(package + '.exports_sheetsage2')
        self.verify_runtime(required_modules=(gen.__name__, audio_module.__name__, exporter.__name__))
        write_json(native / 'runtime.json', self.runtime)
        started = time.monotonic()
        waveform = np.frombuffer(data, dtype='<i2', offset=44).astype(np.float32) / 32768.0
        audio = audio_module.load_audio(waveform, sampling_rate=24000, preset='default')
        if len(audio) != int(receipt['sampleCount']):
            raise AdapterError('AUTHOR_INPUT_EXTENT', 'Author audio loader changed the exact prepared sample count')
        duration = receipt['durationSeconds']
        with torch.inference_mode():
            torch.cuda.reset_peak_memory_stats()
            segment = audio_module.slice_audio(audio, 0., 300.)[None].to('cuda')
            tick = time.monotonic()
            tokens = gen.constrained_prompt_generate(self.model, segment, gen.FULL_TASK_PROMPTS, MAX_TOKENS,
                prefix_tokens=None, autocast_dtype=None, stop_time_seconds=duration)
            record = dict(start=0., end=duration, accept_start=0., accept_end=duration, prefix_end=0.,
                          generation_stop=None, window_index=0, prefix_tokens=0, tokens=tokens.tolist(),
                          elapsed_seconds=time.monotonic() - tick)
            write_json(native / 'tokens.json', [record])
            # Strict decode refuses malformed/truncated grammar instead of repairing it.
            raw, warning = gen.decode_generated_tokens(self.model.tokenizer, tokens, 'prepared', 0)
            lookup = gen.event_time_map(raw, 300.)
            accepted = gen.stitched_window_events(raw, lookup, 0., 0., duration, duration, 0)
            accepted.sort(key=lambda event: (event['time'], event['global_subbeat']))
            decoded = dict(schema_version=self.model.tokenizer.schema_version, prompts=list(gen.FULL_TASK_PROMPTS), events=accepted, has_eos=True)
            (native / 'events.json').write_text(json.dumps(decoded, indent=2))
            write_json(native / 'decoded-window-events.json', raw)
            record.update(events=len(raw['events']), accepted_events=len(accepted))
            write_json(native / 'tokens.json', [record])
            gen.write_window_tokens(native / 'tokens.txt', [dict(record, tokens=tokens)], self.model.tokenizer)
            warnings = [] if warning is None else [warning['error']]
            exported = exporter.export_result(decoded, self.model.tokenizer, native, duration)
            exported.pop('payload')
            result = dict(audio='prepared.wav', duration_seconds=duration, prompts=list(gen.FULL_TASK_PROMPTS),
                preset='default', melody_only=False, dtype='fp32', window_seconds=300., overlap_seconds=200., lookahead_seconds=100.,
                windows=[dict(record, tokens=len(tokens))], elapsed_seconds=time.monotonic() - started,
                warnings=warnings, peak_gpu_mib=torch.cuda.max_memory_allocated() / 1024**2, **exported)
            write_json(native / 'result.json', result)
            self.verify_runtime()
            write_json(native / 'runtime.json', self.runtime)


def run_author(data, output, backend, *, recover=True):
    output, receipt = new_output(output, data)
    try:
        if hasattr(backend, 'runtime'):
            write_json(output / 'native/runtime.json', backend.runtime)
        if MULTIWINDOW:
            from author_multiwindow import infer_multiwindow
            infer_multiwindow(backend, data, output / 'native', receipt)
        else:
            backend.infer(data, output / 'native', receipt)
    except Exception as exc:
        # Never equate a programming/environment failure with a known notation failure.
        write_json(output / 'reports/inference-failure.json', error_dict(exc))
        envelope = dict(protocol=PROTOCOL, schemaVersion=1, preparedWav=receipt, model=MODEL,
            inference=dict(outcome='failed', mode='author', inputBinding='exact-prepared-wav', error=error_dict(exc), tokenSaturated=False),
            notation=dict(status='failed', originalAbc=None, candidateAbc=None, originalError=None, recoveryError=None),
            lossReport=dict(schemaVersion=1, sourceSelectionSeconds=receipt['selectionSeconds'], projectionExtentSeconds=None,
                sourceSelectedNotes=0, projectedSoundingNotes=0, noteMappingVerified=False, notationLeadingQuarterNotes='0',
                perNote=[], outsideSelectionEvents=[], losses=[dict(code='inference_failed', message=str(exc)[:2000])],
                reviewRequired=True, failure=error_dict(exc), recoveryAttempted=False, inferenceRepeated=False),
            artifacts=artifact_inventory(output),
            qualification=dict(originalPassed=False, productionQualified=False, ownerAccepted=False))
        body = encode_json(envelope)
        if len(body) > MAX_RESPONSE_BYTES:
            raise AdapterError('RESPONSE_TOO_LARGE', 'Failed-run artifacts are retained locally; envelope exceeds 16 MiB')
        (output / 'envelope.json').write_bytes(body)
        return envelope
    return finish_envelope(output, receipt, backend.helpers, recover=recover,
        inference=dict(mode='author', inputBinding='exact-prepared-wav', error=None))


def replay_fixture(data, output, fixture, source_paths, *, recover=True):
    """Offline transport/conversion test, explicitly NOT inference on supplied WAV."""
    from author_helpers import AuthorHelpers
    helpers = AuthorHelpers(source_paths)
    fixture = Path(fixture)
    output, receipt = new_output(output, data)
    # The recorded sample input was an MP3 with max_seconds=30. Prepared PCM/WAV
    # bytes were not retained. Do not bind that inference to a made-up WAV hash.
    if receipt['durationSeconds'] != 30.0:
        raise AdapterError('FIXTURE_EXTENT', 'Recorded evidence fixture has exactly 30 seconds')
    manifest = read_json(fixture / 'artifacts/probe-manifest.json')
    if manifest.get('model_revision') != MODEL_REVISION or manifest.get('parent_revision') != PARENT_REVISION:
        raise AdapterError('FIXTURE_MODEL_PIN', 'Recorded fixture pins differ from author runtime')
    for path in (fixture / 'artifacts').rglob('*'):
        if path.is_symlink():
            raise AdapterError('FIXTURE_SYMLINK', 'Fixture symlinks are not accepted')
        if path.is_file():
            target = output / 'native' / path.relative_to(fixture / 'artifacts')
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
    # Recovered events are original-byte-identical according to the retained log
    # receipt; checked against the pinned decode again in finish_envelope.
    events = (fixture / 'diagnosis/reconstructed-events.json').read_bytes()
    if sha(events) != 'd592e1de840449fc0d94ad2ecdc59ad8de0fef8615956abe5121398a80a65158':
        raise AdapterError('FIXTURE_EVENT_INTEGRITY', 'Recorded event reconstruction hash mismatch')
    (output / 'native/events.json').write_bytes(events)
    # Some original exports were recovered later. Keep all available byte-exact
    # replays (particularly raw MIDI) without rewriting the original result.
    for path in (fixture / 'diagnosis/replayed-original-export').rglob('*'):
        if path.is_file() and not path.is_symlink():
            target = output / 'native' / path.relative_to(fixture / 'diagnosis/replayed-original-export')
            if target.exists():
                if target.read_bytes() != path.read_bytes():
                    raise AdapterError('FIXTURE_ARTIFACT_INTEGRITY', 'Replay contradicts retained native artifact: ' + path.name)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, target)
    return finish_envelope(output, receipt, helpers, recover=recover,
        inference=dict(mode='recorded-fixture', inputBinding='unverified-recorded-fixture', error=None,
            recordedSourceSha256=manifest['audio_sha256'], inferencePerformed=False))


def recover_existing(source, output, source_paths):
    from author_helpers import AuthorHelpers
    source = Path(source)
    prior = read_json(source / 'envelope.json')
    if prior.get('protocol') != PROTOCOL or prior.get('inference', {}).get('outcome') != 'complete':
        raise AdapterError('RECOVERY_SOURCE', 'Conversion-only recovery requires a completed author inference envelope')
    data = read_wav_file(source / 'input/prepared.wav')
    receipt = prepared_wav(data)
    if receipt != prior.get('preparedWav'):
        raise AdapterError('RECOVERY_INPUT_INTEGRITY', 'Retained prepared WAV differs from prior inference receipt')
    for artifact in prior['artifacts']:
        if not artifact['path'].startswith('native/'):
            continue
        path = source / artifact['path']
        if path.is_symlink() or '..' in Path(artifact['path']).parts:
            raise AdapterError('RECOVERY_ARTIFACT_PATH', 'Unsafe prior artifact path')
        content = path.read_bytes()
        if len(content) != artifact['bytes'] or sha(content) != artifact['sha256']:
            raise AdapterError('RECOVERY_ARTIFACT_INTEGRITY', 'Retained native artifact does not match its envelope')
    expected = {row['path']: {key: row[key] for key in ('path', 'bytes', 'sha256')} for row in prior['artifacts'] if row['path'].startswith('native/')}
    if snapshot_native(source) != expected:
        raise AdapterError('RECOVERY_ARTIFACT_INTEGRITY', 'Native artifact set differs from prior envelope')
    output, receipt = new_output(output, data)
    shutil.copytree(source / 'native', output / 'native', dirs_exist_ok=True, symlinks=True)
    if MULTIWINDOW:
        from author_multiwindow import MultiwindowAuthorHelpers
        helpers = MultiwindowAuthorHelpers(source_paths)
    else:
        helpers = AuthorHelpers(source_paths)
    return finish_envelope(output, receipt, helpers, inference=prior['inference'], recover=True)


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate JSON keys are not accepted')
        result[key] = value
    return result


def request_wav(body):
    if not isinstance(body, bytes) or len(body) > MAX_REQUEST_BYTES:
        raise AdapterError('REQUEST_TOO_LARGE', 'Inline WAV request exceeds its bounded transport size')
    try:
        value = json.loads(body, object_pairs_hook=unique_json_object, parse_constant=lambda x: (_ for _ in ()).throw(ValueError('Nonfinite JSON')))
        if set(value) != {'model', 'request'} or value['model'] != MODEL_ID:
            raise ValueError('Require the pinned author model id')
        request = value['request']
        if set(request) != {'audio_base64', 'max_tokens'} or type(request['max_tokens']) is not int or request['max_tokens'] != MAX_TOKENS:
            raise ValueError('Only the fixed 5120-token author decoder bound is supported')
        encoded = request['audio_base64']
        if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_WAV_BYTES + 2) // 3):
            raise ValueError('Invalid or oversized inline WAV')
        data = base64.b64decode(encoded, validate=True)
        if base64.b64encode(data).decode() != encoded:
            raise ValueError('Require canonical base64')
        prepared_wav(data)
        return data
    except (ValueError, TypeError, KeyError, binascii.Error) as exc:
        if isinstance(exc, AdapterError):
            raise
        raise AdapterError('INVALID_REQUEST', str(exc)) from exc


def make_server(host, port, output_root, runner):
    """Serialized requests, loopback numeric hosts only; no credential or CORS path."""
    if host != '127.0.0.1':
        raise AdapterError('LOOPBACK_ONLY', 'This qualification server may bind only 127.0.0.1')
    from http.server import BaseHTTPRequestHandler, HTTPServer
    output_root = Path(output_root)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Audio, paths, tokens and credentials never enter HTTP logs.

        def respond(self, status, value):
            body = encode_json(value)
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(body)
            self.close_connection = True

        def do_POST(self):
            self.connection.settimeout(10)
            try:
                if self.path != '/v1/tasks/run':
                    return self.respond(404, dict(error='NOT_FOUND'))
                if self.headers.get('Origin') or self.headers.get('Transfer-Encoding') or self.headers.get_content_type() != 'application/json':
                    raise AdapterError('INVALID_HTTP_REQUEST', 'Require nonbrowser JSON with Content-Length; no chunked input or Origin')
                lengths = self.headers.get_all('Content-Length', [])
                if len(lengths) != 1 or not lengths[0].isdigit():
                    raise AdapterError('INVALID_HTTP_REQUEST', 'Require exactly one bounded Content-Length')
                size = int(lengths[0])
                if not 1 <= size <= MAX_REQUEST_BYTES:
                    raise AdapterError('REQUEST_TOO_LARGE', 'Inline WAV request exceeds its bounded transport size')
                body = self.rfile.read(size)
                if len(body) != size:
                    raise AdapterError('INCOMPLETE_REQUEST', 'Request body was shorter than Content-Length')
                data = request_wav(body)
                result = runner(data, output_root / str(uuid.uuid4()))
                if len(encode_json(result)) > MAX_RESPONSE_BYTES:
                    raise AdapterError('RESPONSE_TOO_LARGE', 'Response exceeds 16 MiB; retained output is not truncated')
                self.respond(200, result)
            except (ValueError, OSError) as exc:
                self.respond(413 if getattr(exc, 'code', '') in ('REQUEST_TOO_LARGE', 'RESPONSE_TOO_LARGE', 'PREPARED_WAV_SIZE') else 400,
                             dict(protocol=PROTOCOL, error=error_dict(exc)))

    return HTTPServer((host, port), Handler)


def main(argv=None):
    global MULTIWINDOW, PROTOCOL, MAX_SECONDS, MAX_SAMPLES, MAX_WAV_BYTES, MAX_REQUEST_BYTES
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('run', 'serve', 'replay', 'recover'):
        p = commands.add_parser(name)
        p.add_argument('--output', required=True, help='New retained output directory (serve: parent directory)')
        if name in ('run', 'replay'):
            p.add_argument('--wav', required=True)
        if name != 'replay':
            p.add_argument('--multiwindow', action='store_true', help='Explicit whole-selection native overlapping-window protocol; never narrows input')
        if name in ('run', 'serve'):
            p.add_argument('--cache-dir', required=True)
            p.add_argument('--initialize-model', action='store_true', required=True,
                           help='Explicitly load already cached, pinned author model; never download')
        if name in ('replay', 'recover'):
            p.add_argument('--sources', action='append', required=True, help='Hash-verified author source directory; repeat as needed')
        if name == 'replay':
            p.add_argument('--fixture', required=True)
        if name == 'recover':
            p.add_argument('--input', required=True)
        if name != 'recover':
            p.add_argument('--no-recovery', action='store_true')
        if name == 'serve':
            p.add_argument('--host', default='127.0.0.1', choices=['127.0.0.1'])
            p.add_argument('--port', type=int, default=8791)
    args = parser.parse_args(argv)
    if getattr(args, 'multiwindow', False):
        MULTIWINDOW = True
        PROTOCOL = MULTIWINDOW_PROTOCOL
        # Same 32 MiB prepared-file budget as the admitted Node/job manifest.
        # Native encoder windows remain the pinned 300 seconds, not this bound.
        MAX_SECONDS = (32 * 1024 ** 2 - 44) // (24000 * 2)
        MAX_SAMPLES = MAX_SECONDS * 24000
        MAX_WAV_BYTES = 44 + 2 * MAX_SAMPLES
        MAX_REQUEST_BYTES = 48 * 1024 ** 2
    try:
        if args.command == 'recover':
            envelope = recover_existing(args.input, args.output, args.sources)
        elif args.command == 'replay':
            envelope = replay_fixture(read_wav_file(args.wav), args.output, args.fixture, args.sources, recover=not args.no_recovery)
        else:
            # Validate input BEFORE explicit model initialization.
            data = read_wav_file(args.wav) if args.command == 'run' else None
            if data is not None:
                prepared_wav(data)
            backend = AuthorBackend(args.cache_dir)
            backend.initialize()
            if args.command == 'serve':
                server = make_server(args.host, args.port, args.output,
                                     lambda data, output: run_author(data, output, backend, recover=not args.no_recovery))
                print(json.dumps(dict(protocol=PROTOCOL, listening=f'http://127.0.0.1:{server.server_port}', privateQualificationOnly=True)), flush=True)
                try:
                    server.serve_forever()
                finally:
                    server.server_close()
                return 0
            envelope = run_author(data, args.output, backend, recover=not args.no_recovery)
        print(encode_json(envelope).decode())
        return 0 if envelope['inference']['outcome'] == 'complete' and envelope['notation']['candidateAbc'] else 2
    except (ValueError, OSError, ImportError) as exc:
        print(encode_json(dict(protocol=PROTOCOL, error=error_dict(exc))).decode(), file=sys.stderr)
        return 3


if __name__ == '__main__':
    sys.exit(main())
