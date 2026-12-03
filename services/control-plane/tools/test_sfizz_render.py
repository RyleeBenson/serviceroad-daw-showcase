"""No sfizz installation needed: validate malformed jobs before native loading."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest
import tempfile

spec = importlib.util.spec_from_file_location('adapter', Path(__file__).with_name('sfizz-render.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


def signed(job):
    schedule = job['schedule']
    unsigned = {k: v for k, v in schedule.items() if k != 'commandsSha256'}
    schedule['commandsSha256'] = hashlib.sha256(json.dumps(unsigned, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    return job


def fixture():
    return signed({'schemaVersion': 1, 'librarySha256': 'a'*64, 'instrumentSha256': 'b'*64, 'sampleManifestSha256': 'e'*64, 'adapterSha256': 'f'*64, 'compilerSha256': '0'*64,
                   'sourceRoot': {'songId': '11111111-1111-4111-8111-111111111111', 'revisionId': '22222222-2222-4222-8222-222222222222', 'documentSha256': 'c'*64, 'compositionSha256': 'd'*64},
                   'schedule': {'schemaVersion': 1, 'partId': 'guitar', 'profileId': 'ordinary', 'sampleRateHz': 48000, 'outputFrames': 48000,
                                'lanes': [{'id': 'lane-1', 'events': [{'frame': 19, 'type': 'note_on', 'key': 60, 'velocity': 96}, {'frame': 100, 'type': 'note_off', 'key': 60}]}]}})


class Validation(unittest.TestCase):
    def test_sample_pack_mutation_is_detected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample = root / 'sample.wav'
            sample.write_bytes(b'original')
            manifest = root / 'manifest.json'
            manifest.write_text(json.dumps({'files': [{'path': 'sample.wav', 'bytes': 8, 'sha256': adapter.digest(sample)}]}))
            job = {'sampleManifestPath': str(manifest), 'sampleManifestSha256': adapter.digest(manifest), 'sampleRoot': str(root)}
            self.assertEqual(adapter.verify_sample_manifest(job, root)['fileCount'], 1)
            sample.write_bytes(b'changed!')
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                adapter.verify_sample_manifest(job, root)

    def test_unlisted_sample_and_include_dependencies_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instrument = root / 'instrument.sfz'
            sample = root / 'sample.wav'
            sample.write_bytes(b'test')
            instrument.write_text('<region> sample=sample.wav key=60')
            with self.assertRaisesRegex(ValueError, 'absent'):
                adapter.verify_instrument_dependencies(instrument, set())
            self.assertEqual(adapter.verify_instrument_dependencies(instrument, {sample}), 1)
            include = root / 'included.sfz'
            include.write_text('<region> sample=sample.wav')
            instrument.write_text('#include "included.sfz"')
            with self.assertRaisesRegex(ValueError, 'absent'):
                adapter.verify_instrument_dependencies(instrument, {sample})
            self.assertEqual(adapter.verify_instrument_dependencies(instrument, {sample, include}), 2)

    def test_valid_exact_frame_schedule(self):
        self.assertEqual(adapter.validate_job(fixture())['lanes'][0]['events'][0]['frame'], 19)

    def test_tampering_is_rejected(self):
        job = fixture()
        job['schedule']['lanes'][0]['events'][0]['key'] = 61
        with self.assertRaisesRegex(ValueError, 'digest mismatch'):
            adapter.validate_job(job)

    def test_negative_and_end_boundary_onsets_are_rejected(self):
        for frame in (-1, 48000):
            job = fixture()
            job['schedule']['lanes'][0]['events'] = [{'frame': frame, 'type': 'note_on', 'key': 60, 'velocity': 96}]
            with self.assertRaises(ValueError):
                adapter.validate_job(signed(job))

    def test_root_must_exist_before_native_loading(self):
        job = fixture()
        del job['sourceRoot']
        with self.assertRaisesRegex(ValueError, 'source root'):
            adapter.validate_job(job)

    def test_duplicate_lanes_rejected(self):
        job = fixture()
        job['schedule']['lanes'].append(copy.deepcopy(job['schedule']['lanes'][0]))
        with self.assertRaisesRegex(ValueError, 'duplicate lane'):
            adapter.validate_job(signed(job))

    def test_bool_is_not_a_frame(self):
        job = fixture()
        job['schedule']['lanes'][0]['events'][0]['frame'] = True
        with self.assertRaises(ValueError):
            adapter.validate_job(signed(job))


if __name__ == '__main__':
    unittest.main()
