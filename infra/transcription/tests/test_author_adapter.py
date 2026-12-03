"""Offline contract tests. No GPU, model initialization, downloads, or paid jobs."""
import base64
from contextlib import nullcontext
from fractions import Fraction
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch
import wave

HERE = Path(__file__).resolve().parents[1]
REPO = HERE.parents[1]
FIXTURE = REPO.parent / 'live-transcription-probe'
SOURCES = [FIXTURE / 'diagnosis/pinned_sources', FIXTURE / 'evidence']
# Existing isolated offline conversion dependencies, deliberately not installed
# or imported by production runtime initialization or ordinary module import.
VENDOR = Path(os.environ.get('SHEETSAGE2_TEST_VENDOR', FIXTURE / 'diagnosis/vendor'))
sys.path.insert(0, str(HERE))
import author_adapter as a


def wav_bytes(samples=24000, channels=1, rate=24000, width=2):
    stream = io.BytesIO()
    with wave.open(stream, 'wb') as out:
        out.setnchannels(channels)
        out.setsampwidth(width)
        out.setframerate(rate)
        out.writeframes(bytes(samples * width * channels))
    return stream.getvalue()


def request(data, **overrides):
    value = dict(model=a.MODEL_ID, request=dict(audio_base64=base64.b64encode(data).decode(), max_tokens=5120))
    value.update(overrides)
    return a.encode_json(value)


class InputContractTests(unittest.TestCase):
    def test_import_has_no_heavy_modules_or_model_initialization(self):
        result = subprocess.run([sys.executable, '-I', '-S', '-c', "import sys,socket; sys.path.insert(0,sys.argv[1]); socket.socket=lambda *a,**k: (_ for _ in ()).throw(AssertionError('network')); import author_adapter,author_helpers; assert not any(m in sys.modules for m in ('torch','transformers','numpy','huggingface_hub')); assert author_adapter.AuthorBackend('/unused').model is None", str(HERE)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_exact_wav_receipt(self):
        data = wav_bytes(720000)
        receipt = a.prepared_wav(data)
        self.assertEqual(receipt['sha256'], hashlib.sha256(data).hexdigest())
        self.assertEqual(receipt['sampleCount'], '720000')
        self.assertEqual(receipt['selectionSeconds'], [0, 30])
        self.assertEqual(a.request_wav(request(data)), data)

    def test_backend_maximum_accepts_300_and_rejects_larger_without_truncation(self):
        self.assertEqual(a.prepared_wav(wav_bytes(a.MAX_SAMPLES))['durationSeconds'], 300)
        with self.assertRaisesRegex(a.AdapterError, 'no truncation'):
            a.prepared_wav(wav_bytes(a.MAX_SAMPLES + 1))

    def test_invalid_or_ambiguous_format_rejected(self):
        invalid = [wav_bytes(channels=2), wav_bytes(rate=48000), wav_bytes(width=1), wav_bytes(samples=1024),
                   wav_bytes()[:-2], wav_bytes() + b'xx', b'not wav']
        non_pcm = bytearray(wav_bytes())
        struct.pack_into('<H', non_pcm, 20, 3)
        invalid.append(bytes(non_pcm))
        for data in invalid:
            with self.subTest(size=len(data)), self.assertRaises(a.AdapterError):
                a.prepared_wav(data)

    def test_request_refuses_urls_overrides_noncanonical_base64_and_model_aliases(self):
        valid = json.loads(request(wav_bytes()))
        variants = [dict(valid, model='sheetsage2'), dict(valid, url='https://example.invalid/a.wav')]
        for key, value in [('max_tokens', 5000), ('max_tokens', True), ('audio_base64', 'AAAA='), ('audio_base64', None)]:
            changed = json.loads(json.dumps(valid)); changed['request'][key] = value; variants.append(changed)
        changed = json.loads(json.dumps(valid)); changed['request']['audio_url'] = 'file:///etc/passwd'; variants.append(changed)
        for value in variants:
            with self.subTest(value=str(value)[:80]), self.assertRaises(a.AdapterError):
                a.request_wav(a.encode_json(value))

    def test_transport_rejects_duplicate_json_keys(self):
        with self.assertRaisesRegex(a.AdapterError, 'Duplicate JSON'):
            a.request_wav(b'{"model":"m-a-p/SheetSage2","model":"m-a-p/SheetSage2","request":{}}')

    def test_disk_input_is_bounded_before_model_initialization(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'too-large.wav'
            with path.open('wb') as stream:
                stream.truncate(a.MAX_WAV_BYTES + 1)
            with self.assertRaises(a.AdapterError):
                a.read_wav_file(path)

    def test_backend_never_lazily_initializes(self):
        with tempfile.TemporaryDirectory() as tmp:
            backend = a.AuthorBackend('/unused')
            with patch.object(backend, 'initialize', side_effect=AssertionError('Implicit initialization')):
                result = a.run_author(wav_bytes(), Path(tmp) / 'run', backend)
            self.assertEqual(result['inference']['outcome'], 'failed')
            self.assertEqual(result['inference']['error']['code'], 'MODEL_NOT_INITIALIZED')
            self.assertIsNone(result['notation']['candidateAbc'])
            self.assertTrue((Path(tmp) / 'run/input/prepared.wav').is_file())

    def test_native_inventory_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp); (path / 'native').mkdir(); (path / 'native/link').symlink_to('/etc/passwd')
            with self.assertRaisesRegex(a.AdapterError, 'symlink'):
                a.artifact_inventory(path)

    def test_response_budget_refuses_omission_or_truncation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp); (path / 'native').mkdir(); (path / 'native/retained').write_bytes(b'x' * 1000)
            with patch.object(a, 'MAX_RESPONSE_BYTES', 100), self.assertRaisesRegex(a.AdapterError, 'No artifact is truncated'):
                a.artifact_inventory(path)
            self.assertEqual((path / 'native/retained').stat().st_size, 1000)

    def test_no_public_binding(self):
        for host in ('0.0.0.0', 'localhost', '::', '::1', 'example.com'):
            with self.subTest(host=host), self.assertRaisesRegex(a.AdapterError, '127.0.0.1'):
                a.make_server(host, 0, '/unused', lambda *_: None)


class RecordedFixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (FIXTURE / 'artifacts/result.json').is_file():
            raise unittest.SkipTest('External recorded author evidence absent; fixture conversion is NOT a CI pass')
        if os.environ.get('SHEETSAGE2_STDLIB_ONLY') == '1':
            raise unittest.SkipTest('Stdlib-only CI profile excludes recorded-fixture conversion and its optional dependencies')
        if VENDOR.exists():
            sys.path.insert(0, str(VENDOR))
        try:
            from author_helpers import AuthorHelpers
            cls.helpers = AuthorHelpers(SOURCES)
        except ImportError as exc:
            raise unittest.SkipTest('Offline author conversion dependencies unavailable: ' + str(exc))
        cls.data = wav_bytes(720000)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def replay(self, **kwargs):
        with patch('socket.create_connection', side_effect=AssertionError('No external connections permitted')):
            return a.replay_fixture(self.data, self.root / 'run', FIXTURE, SOURCES, **kwargs)

    def test_recorded_failure_is_retained_and_88_native_notes_recovered(self):
        result = self.replay()
        self.assertEqual(result['protocol'], a.PROTOCOL)
        self.assertEqual(result['inference']['outcome'], 'complete')
        self.assertEqual(result['inference']['mode'], 'recorded-fixture')
        self.assertEqual(result['inference']['inputBinding'], 'unverified-recorded-fixture')
        self.assertFalse(result['inference']['inferencePerformed'])
        self.assertEqual(result['notation']['status'], 'derived')
        self.assertIsNone(result['notation']['originalAbc'])
        self.assertEqual(result['notation']['originalError'], json.loads((FIXTURE / 'artifacts/result.json').read_text())['abc_error'])
        self.assertFalse(result['qualification']['originalPassed'])
        self.assertFalse(result['qualification']['productionQualified'])
        self.assertFalse(result['qualification']['ownerAccepted'])
        report = result['lossReport']
        self.assertEqual(report['sourceSelectedNotes'], 88)
        self.assertEqual(report['projectedSoundingNotes'], 88)
        self.assertTrue(report['noteMappingVerified'])
        self.assertEqual(report['sourceSelectionSeconds'], [0, 30])
        self.assertEqual(report['projectionExtentSeconds'], 30.12)
        self.assertEqual(report['notationLeadingQuarterNotes'], '2')
        self.assertEqual([p['atNativeQuarter'] for p in report['notationPadding']], ['0', '53'])
        self.assertEqual(sum(n['boundary'] == 'right_censored' for n in report['perNote']), 1)
        last = report['perNote'][-1]
        self.assertEqual((last['pitch'], last['sourceSubbeat'], last['durationSteps']), (79, 210, 1))
        self.assertEqual(last['audibleOverlapSeconds'], [29.97, 30])
        self.assertEqual(last['nativeEndSeconds'], 30.12)
        self.assertEqual(last['expectedAbcOnsetQuarters'], '109/2')
        self.assertEqual(last['expectedAbcDurationQuarters'], '1/4')
        self.assertEqual((last['notationGridStart'], last['notationGridEnd']), (210, 211))
        outside = report['outsideSelectionEvents']
        self.assertEqual(len(outside), 2)
        self.assertEqual(outside[0]['notes'][0]['pitch'], 81)
        self.assertTrue(all(n['noteGridMatched'] for n in report['perNote']))
        for path in (FIXTURE / 'artifacts').rglob('*'):
            if path.is_file():
                self.assertEqual((self.root / 'run/native' / path.relative_to(FIXTURE / 'artifacts')).read_bytes(), path.read_bytes())
        self.assertEqual(result['notation']['candidateAbc'], (FIXTURE / 'diagnosis/derived-symbolic-projection/score.abc').read_text())
        self.assertEqual((self.root / 'run/input/prepared.wav').read_bytes(), self.data)

    def test_author_orchestration_exact_pcm_and_retention_with_recorded_decoder(self):
        # This is a recorded-decoder interface test, not a real model/GPU run.
        # All token decoding, timing, selection, MIDI and ABC use author helpers.
        import numpy as np
        data = bytearray(self.data)
        struct.pack_into('<hhh', data, 44, -32768, 0, 32767)
        struct.pack_into('<h', data, len(data) - 2, 12345)
        data = bytes(data)
        native = self.root / 'native'; native.mkdir()
        tokens = np.asarray(a.read_json(FIXTURE / 'artifacts/tokens.json')[0]['tokens'])
        observed = {}
        class Segment:
            def __getitem__(self, key):
                self.key = key
                return self
            def to(self, device):
                observed['device'] = device
                return self
        def load_audio(waveform, **kwargs):
            observed['waveform'] = waveform.copy()
            observed['loadKwargs'] = kwargs
            return waveform
        def slice_audio(waveform, start, seconds):
            observed['slice'] = (len(waveform), start, seconds)
            return Segment()
        def generate(model, segment, prompts, maximum, **kwargs):
            observed['decode'] = dict(maximum=maximum, prompts=prompts, **kwargs)
            return tokens
        def decode(tokenizer, token_values, song, window):
            return tokenizer.decode_sequence(token_values, strict=True), None
        gen = types.SimpleNamespace(__name__='_recorded_author.generation_sheetsage2', FULL_TASK_PROMPTS=('timestamp','downbeat_meter','structure','key','chord_full','melody_full'),
            constrained_prompt_generate=generate, decode_generated_tokens=decode,
            event_time_map=self.helpers.generation.event_time_map,
            stitched_window_events=self.helpers.generation.stitched_window_events,
            write_window_tokens=lambda path, records, tokenizer: path.write_text('recorded interface test'))
        fake_torch = types.SimpleNamespace(inference_mode=nullcontext,
            cuda=types.SimpleNamespace(reset_peak_memory_stats=lambda: None, max_memory_allocated=lambda: 0))
        backend = a.AuthorBackend('/unused')
        model_type = type('RecordedDecoderModel', (), {'__module__':'_recorded_author.modeling_sheetsage2'})
        backend.model = model_type(); backend.model.tokenizer = self.helpers.tokenizer
        backend.runtime = {'simulatedDecoder':True}; backend.helpers = self.helpers
        backend.verify_runtime = lambda *args, **kwargs: None
        modules = {'_recorded_author.generation_sheetsage2':gen,
                   '_recorded_author.audio_sheetsage2':types.SimpleNamespace(__name__='_recorded_author.audio_sheetsage2', load_audio=load_audio, slice_audio=slice_audio),
                   '_recorded_author.exports_sheetsage2':self.helpers.exports}
        original_import = a.importlib.import_module
        with patch.dict(sys.modules, {'torch':fake_torch}), patch.object(a.importlib, 'import_module', side_effect=lambda name: modules[name] if name in modules else original_import(name)):
            backend.infer(data, native, a.prepared_wav(data))
        waveform = observed['waveform']
        self.assertEqual(waveform.dtype, np.float32)
        self.assertEqual(len(waveform), 720000)
        self.assertEqual(waveform[:3].tolist(), [-1.0, 0.0, 32767/32768])
        self.assertEqual(waveform[-1], 12345/32768)
        self.assertEqual(observed['loadKwargs'], {'sampling_rate':24000,'preset':'default'})
        self.assertEqual(observed['slice'], (720000, 0, 300))
        self.assertEqual(observed['decode']['maximum'], 5120)
        self.assertEqual(observed['decode']['stop_time_seconds'], 30)
        self.assertIsNone(observed['decode']['autocast_dtype'])
        self.assertEqual(observed['device'], 'cuda')
        self.assertEqual(a.sha((native/'events.json').read_bytes()), 'd592e1de840449fc0d94ad2ecdc59ad8de0fef8615956abe5121398a80a65158')
        stock = a.read_json(native/'result.json')
        self.assertEqual(stock['abc_error'], a.read_json(FIXTURE/'artifacts/result.json')['abc_error'])
        self.assertEqual(stock['melody_notes'], 88)
        self.assertTrue((native/'tokens.json').is_file())
        self.assertTrue((native/'melody.mid').is_file())
        self.assertFalse((native/'score.abc').exists())

    def test_all_artifacts_are_inline_bounded_and_hash_verified(self):
        result = self.replay()
        self.assertLess(len(a.encode_json(result)), 16 * 1024 * 1024)
        paths = set()
        for artifact in result['artifacts']:
            data = base64.b64decode(artifact['base64'], validate=True)
            self.assertEqual(len(data), artifact['bytes'])
            self.assertEqual(a.sha(data), artifact['sha256'])
            self.assertEqual(data, (self.root / 'run' / artifact['path']).read_bytes())
            self.assertNotIn(artifact['path'], paths)
            paths.add(artifact['path'])
        self.assertIn('native/result.json', paths)
        self.assertIn('native/tokens.json', paths)
        self.assertIn('native/events.json', paths)
        self.assertIn('native/melody.mid', paths)
        self.assertIn('native/transcription.mid', paths)
        self.assertIn('derived/score.abc', paths)
        self.assertIn('reports/loss-report.json', paths)
        self.assertNotIn('input/prepared.wav', paths)

    def test_known_notation_failure_is_valid_complete_envelope(self):
        result = self.replay(recover=False)
        self.assertEqual(result['inference']['outcome'], 'complete')
        self.assertEqual(result['notation']['status'], 'failed')
        self.assertIsNone(result['notation']['candidateAbc'])
        self.assertFalse(result['lossReport']['noteMappingVerified'])
        self.assertFalse(result['lossReport']['recoveryAttempted'])
        self.assertFalse((self.root / 'run/derived').exists())

    def test_native_success_branch_with_synthetic_extent_and_recorded_tokens(self):
        # Conversion-only branch coverage: this 30.12-second extent is synthetic,
        # not a claim that a new waveform was transcribed or heard beyond 30 s.
        duration = 30.12
        data = wav_bytes(round(duration * 24000))
        output, receipt = a.new_output(self.root / 'native-case', data)
        records = a.read_json(FIXTURE / 'artifacts/tokens.json')
        records[0].update(end=duration, accept_end=duration)
        raw, decoded, lookup = self.helpers.decode(records, duration)
        exported = self.helpers.exports.export_result(decoded, self.helpers.tokenizer, output / 'native', duration)
        payload = exported.pop('payload')
        self.assertIsNone(exported['abc_error'])
        a.write_json(output / 'native/tokens.json', records)
        a.write_json(output / 'native/result.json', dict(duration_seconds=duration, warnings=[], **exported))
        result = a.finish_envelope(output, receipt, self.helpers,
            inference=dict(mode='recorded-fixture', inputBinding='unverified-recorded-fixture', error=None))
        self.assertEqual(result['notation']['status'], 'native')
        self.assertEqual(result['notation']['candidateAbc'], payload['abc'])
        self.assertEqual(result['notation']['originalAbc'], payload['abc'])
        self.assertTrue(result['lossReport']['noteMappingVerified'])
        self.assertEqual(result['lossReport']['sourceSelectedNotes'], 88)
        self.assertFalse(result['lossReport']['recoveryAttempted'])
        self.assertFalse((output / 'derived').exists())

    def test_conversion_only_recovery_uses_existing_evidence(self):
        prior = self.replay(recover=False)
        with patch.object(a.AuthorBackend, 'initialize', side_effect=AssertionError('No model for recovery')):
            result = a.recover_existing(self.root / 'run', self.root / 'recovered', SOURCES)
        self.assertEqual(result['notation']['status'], 'derived')
        self.assertEqual(result['preparedWav'], prior['preparedWav'])
        self.assertEqual(result['inference'], prior['inference'])
        self.assertFalse(result['lossReport']['inferenceRepeated'])
        self.assertEqual(a.snapshot_native(self.root / 'run'), a.snapshot_native(self.root / 'recovered'))

    def test_recovery_rejects_tampered_native_evidence(self):
        self.replay(recover=False)
        (self.root / 'run/native/result.json').write_text('{}')
        with self.assertRaisesRegex(a.AdapterError, 'native artifact'):
            a.recover_existing(self.root / 'run', self.root / 'recovered', SOURCES)
        self.assertFalse((self.root / 'recovered').exists())

    def test_recovery_rejects_unmanifested_native_files(self):
        self.replay(recover=False)
        (self.root / 'run/native/added.json').write_text('{}')
        with self.assertRaisesRegex(a.AdapterError, 'artifact set'):
            a.recover_existing(self.root / 'run', self.root / 'recovered', SOURCES)

    def test_corrupt_token_lineage_keeps_completed_inference_but_refuses_candidate(self):
        self.replay(recover=False)
        output = self.root / 'run'
        events = a.read_json(output / 'native/events.json')
        events['events'][0]['time'] = 0.123
        a.write_json(output / 'native/events.json', events)
        result = a.finish_envelope(output, a.prepared_wav(self.data), self.helpers,
                                  inference=dict(mode='recorded-fixture', inputBinding='unverified-recorded-fixture', error=None))
        self.assertEqual(result['inference']['outcome'], 'complete')
        self.assertEqual(result['notation']['status'], 'failed')
        self.assertIsNone(result['notation']['candidateAbc'])
        self.assertEqual(result['lossReport']['failure']['code'], 'AUTHOR_EVENT_LINEAGE')

    def test_generated_envelope_matches_json_schema(self):
        try:
            import jsonschema
        except ImportError:
            self.skipTest('Optional local JSON Schema validator unavailable')
        result = self.replay()
        schema = a.read_json(HERE / 'envelope.schema.json')
        jsonschema.Draft202012Validator.check_schema(schema)
        jsonschema.validate(result, schema)
        with tempfile.TemporaryDirectory() as tmp:
            failed = a.run_author(wav_bytes(), Path(tmp) / 'run', a.AuthorBackend('/unused'))
            jsonschema.validate(failed, schema)

    def test_overlaps_and_simultaneous_notes_refuse_notation_loss(self):
        for second_start in (0.5, 0):
            notes = [dict(estimatedAudioOnsetSeconds=0, nativeEndSeconds=1, pitch=60, track=0),
                     dict(estimatedAudioOnsetSeconds=second_start, nativeEndSeconds=1.5, pitch=64, track=0)]
            with self.assertRaisesRegex(a.AdapterError, 'clip/drop'):
                a.require_lossless_voices(notes, self.helpers)

    def test_wrong_source_bytes_fail_closed(self):
        from author_helpers import verified_sources
        source = self.root / 'source'; source.mkdir()
        (source / 'tokenization_sheetsage2.py').write_text('raise AssertionError("must not execute")')
        with self.assertRaisesRegex(ValueError, 'integrity mismatch'):
            verified_sources([source, *SOURCES])

    def test_wrong_duration_refuses_recorded_fixture(self):
        with self.assertRaisesRegex(a.AdapterError, 'exactly 30'):
            a.replay_fixture(wav_bytes(719999), self.root / 'run', FIXTURE, SOURCES)

    def test_cli_transport_and_exit_codes(self):
        wav = self.root / 'prepared.wav'; wav.write_bytes(self.data)
        env = dict(os.environ, PYTHONPATH=str(VENDOR))
        common = [sys.executable, str(HERE / 'author_adapter.py'), 'replay', '--wav', str(wav), '--fixture', str(FIXTURE),
                  '--sources', str(SOURCES[0]), '--sources', str(SOURCES[1])]
        failed = subprocess.run([*common, '--output', str(self.root / 'cli-failed'), '--no-recovery'], env=env, capture_output=True)
        self.assertEqual(failed.returncode, 2, failed.stderr)
        self.assertEqual(json.loads(failed.stdout)['inference']['outcome'], 'complete')
        passed = subprocess.run([*common, '--output', str(self.root / 'cli-derived')], env=env, capture_output=True)
        self.assertEqual(passed.returncode, 0, passed.stderr)
        self.assertEqual(json.loads(passed.stdout)['notation']['status'], 'derived')
        self.assertNotIn(b'traceback', passed.stderr.lower())

    def test_real_loopback_http_boundary_uses_same_inline_wav(self):
        captured = []
        def runner(data, output):
            captured.append(data)
            return a.replay_fixture(data, output, FIXTURE, SOURCES, recover=False)
        server = a.make_server('127.0.0.1', 0, self.root / 'http', runner)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        try:
            conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=10)
            conn.request('POST', '/v1/tasks/run', request(self.data), {'Content-Type': 'application/json'})
            response = conn.getresponse(); body = response.read(); conn.close()
            self.assertEqual(response.status, 200)
            result = json.loads(body)
            self.assertEqual(result['preparedWav']['sha256'], a.sha(self.data))
            self.assertEqual(result['notation']['status'], 'failed')
            self.assertEqual(captured, [self.data])
            conn = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=10)
            conn.request('POST', '/v1/tasks/run', b'{}', {'Content-Type': 'application/json', 'Origin': 'https://untrusted.invalid'})
            response = conn.getresponse(); response.read(); conn.close()
            self.assertEqual(response.status, 400)
            self.assertEqual(len(captured), 1)
        finally:
            server.shutdown(); server.server_close(); worker.join(5)


if __name__ == '__main__':
    unittest.main()
