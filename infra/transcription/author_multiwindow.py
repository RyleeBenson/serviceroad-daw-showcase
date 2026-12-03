"""Whole-source binding to the pinned author's unchanged overlapping pipeline.

Only observation/checkpoint wrappers are installed around pipeline aliases. The
original Transcriber.analyze owns planning, inference, overlap and stitching.
Its untouched files live under native/original; the root native files add the
evidence needed for conversion-only recovery. Importing this module loads no
model, optional dependency, network resource or output file.
"""
import ast
import copy
from fractions import Fraction
import hashlib
import importlib
import json
import math
from pathlib import Path
import shutil
import threading
import time
import types

from author_helpers import AuthorHelpers


WINDOW_SECONDS = 300.0
OVERLAP_SECONDS = 200.0
LOOKAHEAD_SECONDS = 100.0
PIPELINE_SHA256 = '0ae572554ca375323e2aa4ea1fb25ba27e7f4d520c0ba5b101d74930c0a66c33'
GENERATION_SHA256 = 'b58dbbfaebfba2a441a79b8c36183f0e4956acdd3aaf7c655c559933b4c20afd'
PREFIX_HELPERS = {
    'refresh_event_values', 'set_event_local_timestamp', 'active_context_before',
    'apply_prefix_context', 'build_overlap_prefix_tokens', 'decode_generated_tokens',
}
_PIPELINE_LOCK = threading.Lock()


class MultiwindowError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class _RetainedExporterFailure(Exception):
    """Only raised after complete inference and exporter failure are durable."""


def _require(condition, code, message):
    if not condition:
        raise MultiwindowError(code, message)


def _plain(value):
    """Compare the JSON representation actually retained as evidence."""
    return json.loads(json.dumps(value, allow_nan=False))


def _token_ids(value):
    return value.tolist() if callable(getattr(value, 'tolist', None)) else list(value)


def _write_json(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + '.checkpoint-tmp')
    temporary.write_text(json.dumps(value, allow_nan=False, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(path)


def _error(exc):
    return dict(code=getattr(exc, 'code', type(exc).__name__), message=str(exc)[:2000])


def _verified_file(path, digest):
    path = Path(path)
    _require(hashlib.sha256(path.read_bytes()).hexdigest() == digest,
             'AUTHOR_SOURCE_INTEGRITY', 'Pinned author source differs: ' + path.name)
    return path


def _extract_functions(path, names, namespace):
    nodes = [node for node in ast.parse(path.read_text()).body
             if isinstance(node, ast.FunctionDef) and node.name in names]
    _require({node.name for node in nodes} == set(names), 'AUTHOR_SOURCE_HELPERS',
             'Pinned author helper set changed')
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)


class _WindowLookups(list):
    def __init__(self, duration, records):
        super().__init__()
        self.duration = duration
        self.records = records


class MultiwindowAuthorHelpers(AuthorHelpers):
    """Replay exact author prefix/timing/stitch functions without importing torch."""

    def __init__(self, source_paths):
        source_paths = [Path(path).resolve() for path in source_paths]
        super().__init__(source_paths)
        pipeline = next((path / 'pipeline_sheetsage2.py' for path in source_paths
                         if (path / 'pipeline_sheetsage2.py').is_file()), None)
        _require(pipeline is not None, 'AUTHOR_SOURCE_MISSING', 'Missing pinned author pipeline source')
        pipeline = _verified_file(pipeline, PIPELINE_SHA256)
        generation = _verified_file(self.sources['generation_sheetsage2.py'], GENERATION_SHA256)
        _extract_functions(generation, PREFIX_HELPERS, self.generation.__dict__)
        self.pipeline = types.SimpleNamespace()
        namespace = {}
        _extract_functions(pipeline, {'sliding_window_plan'}, namespace)
        self.pipeline.sliding_window_plan = namespace['sliding_window_plan']
        assignments = [node for node in ast.parse(generation.read_text()).body
                       if isinstance(node, ast.Assign) and any(
                           isinstance(target, ast.Name) and target.id == 'FULL_TASK_PROMPTS'
                           for target in node.targets)]
        _require(len(assignments) == 1, 'AUTHOR_SOURCE_HELPERS', 'Missing pinned full-task prompts')
        self.prompts = list(self.tokenizer.normalize_prompts(ast.literal_eval(assignments[0].value)))
        self.sources['pipeline_sheetsage2.py'] = pipeline

    def decode(self, token_records, duration):
        _require(isinstance(duration, (int, float)) and math.isfinite(duration) and duration > 0,
                 'AUTHOR_INPUT_EXTENT', 'A finite complete prepared duration is required')
        plan = self.pipeline.sliding_window_plan(duration, WINDOW_SECONDS, OVERLAP_SECONDS, LOOKAHEAD_SECONDS)
        _require(isinstance(token_records, list) and len(token_records) == len(plan),
                 'AUTHOR_WINDOW_COVERAGE', 'Retained windows do not cover the complete author plan')
        raw_windows, stitched = [], []
        lookups = _WindowLookups(duration, [])
        for index, (record, window) in enumerate(zip(token_records, plan)):
            _require(isinstance(record, dict) and type(record.get('window_index')) is int
                     and record['window_index'] == index
                     and all(record.get(key) == value for key, value in window.items()),
                     'AUTHOR_WINDOW_PLAN', 'Retained author window differs from the exact original plan')
            prefix, base = None, 0
            if index:
                _, prefix, base = self.generation.build_overlap_prefix_tokens(
                    stitched, self.tokenizer, self.prompts, window['start'], window['prefix_end'])
            base = base or 0
            prefix_ids = None if prefix is None else _token_ids(prefix)
            _require(record.get('prefix_token_ids') == prefix_ids
                     and record.get('prefix_tokens') == (0 if prefix is None else len(prefix))
                     and type(record.get('global_subbeat_base')) is int
                     and record['global_subbeat_base'] == base,
                     'AUTHOR_PREFIX_LINEAGE', 'Retained prefix or global offset differs from original overlap construction')
            tokens = record.get('tokens')
            _require(isinstance(tokens, list) and 1 <= len(tokens) <= 5121
                     and all(type(token) is int and 0 <= token < self.tokenizer.n_tokens for token in tokens),
                     'AUTHOR_TOKEN_BOUND', 'Retained window tokens are malformed or exceed the native decoder bound')
            expected_prefix = prefix_ids if prefix is not None else _token_ids(self.tokenizer.prompt_prefix(self.prompts))
            if expected_prefix and expected_prefix[-1] == self.tokenizer.eos_token:
                expected_prefix = expected_prefix[:-1]
            _require(tokens[:len(expected_prefix)] == expected_prefix and tokens[-1] == self.tokenizer.eos_token,
                     'AUTHOR_PREFIX_LINEAGE', 'Generated tokens do not retain their exact original prefix and EOS')
            raw, warning = self.generation.decode_generated_tokens(self.tokenizer, tokens, 'audio', index)
            _require(_plain(raw) == record.get('raw_decoded')
                     and _plain(warning) == record.get('decode_warning')
                     and list(raw['prompts']) == self.prompts and record.get('events') == len(raw['events']),
                     'AUTHOR_DECODE_LINEAGE', 'Retained raw events differ from the original token decoder')
            lookup = self.generation.event_time_map(raw, WINDOW_SECONDS)
            accepted = self.generation.stitched_window_events(
                raw, lookup, window['start'], window['accept_start'], window['accept_end'],
                duration, index, global_subbeat_base=base)
            _require(_plain(accepted) == record.get('accepted_event_data')
                     and record.get('accepted_events') == len(accepted),
                     'AUTHOR_EVENT_LINEAGE', 'Retained accepted events differ from the original overlap stitcher')
            raw_windows.append(raw)
            lookups.append(lookup)
            lookups.records.append(dict(window, window_index=index, global_subbeat_base=base))
            stitched.extend(accepted)
        stitched.sort(key=lambda event: (event['time'], event['global_subbeat']))
        decoded = dict(schema_version=self.tokenizer.schema_version, prompts=self.prompts,
                       events=stitched, has_eos=True)
        return raw_windows, decoded, lookups

    def project_notes(self, raw_windows, decoded, lookups, duration):
        _require(isinstance(lookups, _WindowLookups) and lookups.duration == duration
                 and len(raw_windows) == len(lookups) == len(lookups.records),
                 'AUTHOR_WINDOW_LINEAGE', 'Projection requires the exact decoded per-window timing evidence')
        raw_indices = []
        for raw in raw_windows:
            indices = {event['subbeat']: index for index, event in enumerate(raw['events'])}
            _require(len(indices) == len(raw['events']), 'AMBIGUOUS_EVENT_LINEAGE',
                     'Repeated raw subbeats cannot be assigned unambiguous note lineage')
            raw_indices.append(indices)
        projected, per_note = copy.deepcopy(decoded), []
        for event_index, event in enumerate(projected['events']):
            index = event['window_index']
            _require(type(index) is int and 0 <= index < len(lookups), 'AUTHOR_WINDOW_LINEAGE',
                     'Selected event has no original source window')
            window, step = lookups.records[index], event['source_subbeat']
            _require(event['window_start'] == window['start'] and step in raw_indices[index]
                     and event['global_subbeat'] == window['global_subbeat_base'] + step,
                     'AUTHOR_WINDOW_LINEAGE', 'Selected event has an inconsistent global subbeat offset')
            for note_index, note in enumerate(event['values'].get('melody', [])):
                duration_steps = note.get('duration_steps')
                _require(type(duration_steps) is int and duration_steps > 0 and note.get('track') in (0, 1),
                         'UNSUPPORTED_NATIVE_NOTE', 'Native note duration or track is unsupported')
                start = float(event['time'])
                local_end = float(lookups[index](step + duration_steps))
                end = float(window['start']) + local_end
                _require(math.isfinite(end) and end > start and local_end < WINDOW_SECONDS,
                         'UNSUPPORTED_NATIVE_HORIZON', 'Native duration reaches an unverified or clamped local window horizon')
                per_note.append(dict(
                    sourceId=f'window-{index}/event-{event_index}/note-{note_index}', windowIndex=index,
                    rawEventIndex=raw_indices[index][step], eventIndex=event_index, noteIndex=note_index,
                    pitch=note['pitch'], track=note['track'], nativeVoice='Vocal' if note['track'] == 0 else 'Ins',
                    sourceSubbeat=step, globalSubbeat=event['global_subbeat'], durationSteps=duration_steps,
                    estimatedAudioOnsetSeconds=start, stockClippedEndSeconds=note['end_time'], nativeEndSeconds=end,
                    audibleOverlapSeconds=[start, min(duration, end)],
                    boundary='right_censored' if end > duration else 'within_selection',
                    nativeOnsetQuarters=str(Fraction(event['global_subbeat'], 4)),
                    nativeSourceOnsetQuarters=str(Fraction(step, 4)),
                    nativeDurationQuarters=str(Fraction(duration_steps, 4)),
                    expectedAbcOnsetQuarters=None, expectedAbcDurationQuarters=None, noteGridMatched=False))
                note['end_time'] = end
        # Repeated overlap context is not an out-of-selection note. Only absolute
        # onsets beyond the actual prepared source end receive that disclosure.
        outside = []
        for index, (raw, lookup, window) in enumerate(zip(raw_windows, lookups, lookups.records)):
            for raw_index, event in enumerate(raw['events']):
                onset = float(window['start']) + float(lookup(event['subbeat']))
                if onset >= duration - 1e-4:
                    outside.append(dict(windowIndex=index, rawEventIndex=raw_index,
                        sourceSubbeat=event['subbeat'], globalSubbeat=window['global_subbeat_base'] + event['subbeat'],
                        estimatedOnsetSeconds=onset, notes=copy.deepcopy(event['values'].get('melody', []))))
        return projected, per_note, outside


def infer_multiwindow(backend, data, native, receipt):
    """Invoke original analyze exactly once, retaining evidence before export.

    An exporter exception is not an inference exception: all completed windows
    stay available to conversion-only recovery. No failure path calls the model
    again. Interrupted or failed generation remains explicitly incomplete.
    """
    _require(backend.model is not None, 'MODEL_NOT_INITIALIZED',
             'Initialize the pinned offline author model explicitly before inference')
    backend.verify_runtime()
    import numpy as np
    package = backend.model.__class__.__module__.rsplit('.', 1)[0]
    pipeline = importlib.import_module(package + '.pipeline_sheetsage2')
    generation = importlib.import_module(package + '.generation_sheetsage2')
    audio_module = importlib.import_module(package + '.audio_sheetsage2')
    exporter = importlib.import_module(package + '.exports_sheetsage2')
    backend.verify_runtime(required_modules=(pipeline.__name__, generation.__name__, audio_module.__name__, exporter.__name__))
    _verified_file(pipeline.__file__, PIPELINE_SHA256)
    _verified_file(generation.__file__, GENERATION_SHA256)
    _require(float(backend.model.hparams.input_audio_length) == WINDOW_SECONDS,
             'AUTHOR_MODEL_CONFIG', 'Pinned author model window must remain 300 seconds')
    native = Path(native)
    original_dir = native / 'original'
    original_dir.mkdir(exist_ok=False)
    waveform = np.frombuffer(data, dtype='<i2', offset=44).astype(np.float32) / 32768.0
    duration = receipt['durationSeconds']
    _require(len(waveform) == int(receipt['sampleCount']) and len(waveform) / 24000 == duration
             and hashlib.sha256(data).hexdigest() == receipt['sha256'],
             'AUTHOR_INPUT_EXTENT', 'Prepared waveform differs from its complete input receipt')
    _write_json(native / 'runtime.json', backend.runtime)
    started = time.monotonic()
    records, plan, warnings = [], [], []
    state = dict(stage='initializing', active=None, inferenceComplete=False, exportStarted=False,
                 exportCompleted=False, originalOutputDirectory='native/original')

    def checkpoint():
        _write_json(native / 'tokens.json', records)
        _write_json(native / 'multiwindow-checkpoint.json', dict(
            schemaVersion=1, sourcePreparationPolicy='whole-source-transcription-v1',
            preparedWav=receipt, windowSeconds=WINDOW_SECONDS, overlapSeconds=OVERLAP_SECONDS,
            lookaheadSeconds=LOOKAHEAD_SECONDS, plan=plan, **state))

    def current():
        _require(state['active'] is not None and state['active'] < len(records),
                 'AUTHOR_WINDOW_LINEAGE', 'Original pipeline did not announce its current window')
        return records[state['active']]

    def progress(update):
        stage = update['stage']
        if stage == 'encoding':
            index = update['window'] - 1
            _require(index == len(records) and update['windows'] == len(plan),
                     'AUTHOR_WINDOW_COVERAGE', 'Original window order changed')
            state['active'] = index
            records.append(dict(plan[index], window_index=index, prefix_tokens=0, prefix_token_ids=None,
                                global_subbeat_base=0, tokens=[], events=0, accepted_events=0,
                                elapsed_seconds=0.0, raw_decoded=None, decode_warning=None,
                                accepted_event_data=None))
        elif stage == 'window_complete':
            _require(current()['accepted_event_data'] is not None, 'AUTHOR_WINDOW_LINEAGE',
                     'Original window completed without a retained accepted-event checkpoint')
        state['stage'] = stage
        if stage != 'decoding':
            checkpoint()

    with _PIPELINE_LOCK:
        names = ('load_audio', 'sliding_window_plan', 'build_overlap_prefix_tokens',
                 'constrained_prompt_generate', 'decode_generated_tokens', 'stitched_window_events', 'export_result')
        originals = {name: getattr(pipeline, name) for name in names}

        def load_audio(*args, **kwargs):
            _require(kwargs.get('max_seconds') is None and kwargs.get('sampling_rate') == 24000
                     and kwargs.get('preset') == 'default', 'AUTHOR_INPUT_EXTENT',
                     'Whole-source inference must not truncate or resample the prepared waveform')
            audio = originals['load_audio'](*args, **kwargs)
            _require(len(audio) == int(receipt['sampleCount']), 'AUTHOR_INPUT_EXTENT',
                     'Original audio loader changed the exact prepared sample count')
            return audio

        def sliding_window_plan(*args, **kwargs):
            result = originals['sliding_window_plan'](*args, **kwargs)
            _require(args == (duration, WINDOW_SECONDS, OVERLAP_SECONDS, LOOKAHEAD_SECONDS) and not kwargs,
                     'AUTHOR_WINDOW_PLAN', 'Original pipeline changed the whole-source default window policy')
            plan.extend(copy.deepcopy(result))
            checkpoint()
            return result

        def build_overlap_prefix_tokens(*args, **kwargs):
            result = originals['build_overlap_prefix_tokens'](*args, **kwargs)
            _, prefix, base = result
            row = current()
            row.update(prefix_tokens=0 if prefix is None else len(prefix),
                       prefix_token_ids=None if prefix is None else _token_ids(prefix), global_subbeat_base=base or 0)
            checkpoint()
            return result

        def constrained_prompt_generate(*args, **kwargs):
            row = current()
            prefix = kwargs.get('prefix_tokens')
            _require((None if prefix is None else _token_ids(prefix)) == row['prefix_token_ids'], 'AUTHOR_PREFIX_LINEAGE',
                     'Original generation prefix differs from its checkpoint')
            tick = time.monotonic()
            tokens = originals['constrained_prompt_generate'](*args, **kwargs)
            row.update(tokens=tokens.tolist(), elapsed_seconds=time.monotonic() - tick)
            if len(tokens) > backend.model.max_output_seq_len:
                warnings.append(f"Window {row['window_index'] + 1} reached the token limit; inspect its token coverage")
            state['stage'] = 'tokens_retained'
            checkpoint()
            return tokens

        def decode_generated_tokens(*args, **kwargs):
            result = originals['decode_generated_tokens'](*args, **kwargs)
            decoded, warning = result
            current().update(raw_decoded=_plain(decoded), decode_warning=_plain(warning), events=len(decoded['events']))
            if warning:
                warnings.append(warning['error'])
            state['stage'] = 'decoded_retained'
            checkpoint()
            return result

        def stitched_window_events(*args, **kwargs):
            accepted = originals['stitched_window_events'](*args, **kwargs)
            current().update(accepted_event_data=_plain(accepted), accepted_events=len(accepted))
            state['stage'] = 'accepted_retained'
            checkpoint()
            return accepted

        def export_result(decoded, tokenizer, output_dir, song_duration, **kwargs):
            _require(len(records) == len(plan) and all(row['accepted_event_data'] is not None for row in records)
                     and song_duration == duration, 'AUTHOR_WINDOW_COVERAGE',
                     'Original exporter did not receive complete whole-source inference')
            expected = [event for row in records for event in row['accepted_event_data']]
            expected.sort(key=lambda event: (event['time'], event['global_subbeat']))
            _require(expected == _plain(decoded['events']), 'AUTHOR_EVENT_LINEAGE',
                     'Original exporter timeline differs from the retained accepted windows')
            _write_json(native / 'events.json', decoded)
            state.update(inferenceComplete=True, exportStarted=True, stage='exporting')
            checkpoint()
            try:
                result = originals['export_result'](decoded, tokenizer, output_dir, song_duration, **kwargs)
            except Exception as exc:
                state.update(stage='export_failed', exportError=_error(exc))
                checkpoint()
                _write_json(native / 'export-failure.json', dict(error=_error(exc), inferenceComplete=True,
                            inferenceRepeated=False, originalOutputDirectory='native/original'))
                raise _RetainedExporterFailure() from exc
            state.update(exportCompleted=True, stage='exported')
            checkpoint()
            return result

        wrappers = dict(load_audio=load_audio, sliding_window_plan=sliding_window_plan,
                        build_overlap_prefix_tokens=build_overlap_prefix_tokens,
                        constrained_prompt_generate=constrained_prompt_generate,
                        decode_generated_tokens=decode_generated_tokens, stitched_window_events=stitched_window_events,
                        export_result=export_result)
        try:
            for name, function in wrappers.items():
                setattr(pipeline, name, function)
            transcriber = pipeline.Transcriber(backend.model, dtype='fp32')
            transcriber.analyze(
                waveform, original_dir, sampling_rate=24000, max_seconds=None, preset='default',
                overlap_seconds=OVERLAP_SECONDS, lookahead_seconds=LOOKAHEAD_SECONDS, progress=progress)
        except _RetainedExporterFailure:
            # All token/decode/stitch work finished. Preserve the original failure
            # and permit only the existing, loss-checked conversion recovery.
            pass
        except Exception as exc:
            state.update(stage='inference_failed' if not state['inferenceComplete'] else 'post_inference_failed',
                         failure=_error(exc))
            checkpoint()
            _write_json(native / 'inference-failure.json', dict(error=_error(exc), **state))
            raise
        finally:
            for name, function in originals.items():
                setattr(pipeline, name, function)

    # Preserve untouched original outputs, including partial exporter files, and
    # mirror their usable artifacts for the existing converter's stable paths.
    for path in original_dir.rglob('*'):
        _require(not path.is_symlink(), 'ARTIFACT_SYMLINK', 'Original author artifacts cannot be symlinks')
        if path.is_file() and path.relative_to(original_dir).as_posix() not in ('tokens.json', 'events.json', 'result.json'):
            target = native / path.relative_to(original_dir)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
    if state.get('exportError'):
        decoded = json.loads((native / 'events.json').read_text())
        notes = [note for event in decoded['events'] for note in event['values'].get('melody', [])]
        summary = dict(audio='audio', duration_seconds=duration, prompts=list(backend.model.tokenizer.normalize_prompts(generation.FULL_TASK_PROMPTS)),
            preset='default', melody_only=False, dtype='fp32', window_seconds=WINDOW_SECONDS,
            overlap_seconds=OVERLAP_SECONDS, lookahead_seconds=LOOKAHEAD_SECONDS,
            windows=[{key: (len(value) if key == 'tokens' else value) for key, value in row.items()
                      if key in set(plan[index]) | {'window_index', 'prefix_tokens', 'tokens', 'events', 'accepted_events', 'elapsed_seconds'}}
                     for index, row in enumerate(records)],
            elapsed_seconds=time.monotonic() - started, warnings=warnings,
            peak_gpu_mib=(pipeline.torch.cuda.max_memory_allocated(transcriber.device) / 1024**2
                          if transcriber.device.type == 'cuda' else 0),
            events=len(decoded['events']), melody_notes=len(notes),
            vocal_notes=sum(note['track'] == 0 for note in notes), instrumental_notes=sum(note['track'] == 1 for note in notes),
            abc_measures=0, abc_error=state['exportError']['message'], diagnostics=[],
            adapterGeneratedFailureSummary=True, inference_complete=True)
        _write_json(native / 'result.json', summary)
        _write_json(native / 'failure-summary-provenance.json', dict(
            summary='native/result.json', originalResultEmitted=False, inferenceComplete=True,
            meaning='Adapter summary of retained completed windows, not an original successful export.',
            exporterError=state['exportError']))
    else:
        original_records = json.loads((original_dir / 'tokens.json').read_text())
        _require(len(original_records) == len(records), 'AUTHOR_WINDOW_COVERAGE',
                 'Original completion omitted token windows')
        for row, original in zip(records, original_records):
            _require(all(row[key] == value for key, value in original.items() if key != 'elapsed_seconds'),
                     'AUTHOR_WINDOW_LINEAGE', 'Original completed token records differ from pre-export checkpoints')
            row['elapsed_seconds'] = original['elapsed_seconds']
        _require(_plain(json.loads((original_dir / 'events.json').read_text())) ==
                 _plain(json.loads((native / 'events.json').read_text())),
                 'AUTHOR_EVENT_LINEAGE', 'Original exported events differ from pre-export evidence')
        shutil.copyfile(original_dir / 'result.json', native / 'result.json')
    state['stage'] = 'complete' if state['exportCompleted'] else 'conversion_recovery_required'
    checkpoint()
    backend.verify_runtime()
    _write_json(native / 'runtime.json', backend.runtime)
