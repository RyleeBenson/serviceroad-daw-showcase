"""Synthetic local artifacts/acknowledgements only; no real encoding or upload."""
import copy
import hashlib
import json
import pathlib
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from source_development_manifest import emit_manifest
from tokenization_checkpoint import TOKENIZER_SHA256
from whole_source_accounting import SourceIdentity, source_domain_plan, verify_tokenizer_evidence


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class ManifestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.cp = self.root / 'checkpoint'
        (self.cp / 'encoded').mkdir(parents=True)
        self.codes = struct.pack('<100i', *range(100))
        (self.cp / 'encoded/semantic.i32').write_bytes(self.codes)
        (self.cp / 'encoded/tokenizer-input-mono24.f32').write_bytes(struct.pack('<f', .125) * 96000)
        (self.cp / 'tokenize.log').write_text(
            'SOURCE_CONVERSION canonical_frames=192000 mono24_samples=96000 count_remainder_48k=0 original_pcm_lossless=false\n'
            'QUAL_AUDIO_COVERAGE offset_samples=0 count_samples=96000 padded_samples=0 merged_tail=0 feature_frames=200\n'
            'QUAL_AUDIO_COVERAGE_TOTAL original_samples=96000 covered_samples=96000 dropped_samples=0 padded_samples=0\n')
        identity = SourceIdentity('a' * 64, 192000, 48000, 2)
        coverage = verify_tokenizer_evidence(canonical_frames=192000,
            mono_path=self.cp / 'encoded/tokenizer-input-mono24.f32',
            ids_path=self.cp / 'encoded/semantic.i32', log_path=self.cp / 'tokenize.log')
        rows = []
        for name in ('encoded/semantic.i32', 'encoded/tokenizer-input-mono24.f32', 'tokenize.log'):
            raw = (self.cp / name).read_bytes()
            rows.append(dict(path=name, sha256=digest(raw), byteCount=len(raw)))
        self.receipt = dict(schemaVersion='serviceroad.experimental.full-source-encoding.v1',
            status='encoded_and_verified_not_yet_durable',
            canonicalSource=dict(sha256=identity.sha256, region=identity.full_region(), channels=2),
            nativeStagesSha256='b' * 64, semanticTokenizerSha256=TOKENIZER_SHA256,
            coverage=coverage, dimensionPlan=source_domain_plan(identity, 192000),
            stage=dict(exitCode=0, elapsedSeconds=.1, logSha256=coverage['logSha256'], terminationReason=None),
            artifacts=rows, originalConversionEvidenceRequiredSeparately=True, newSemanticGenerationStarted=False)
        raw = (json.dumps(self.receipt, sort_keys=True) + '\n').encode()
        (self.cp / 'encoding-checkpoint.json').write_bytes(raw)
        ack = dict(schemaVersion='serviceroad.experimental.encoding-publication.v1',
            status='complete_encoding_durable_not_music_qualified', receiptSha256=digest(raw),
            readbackVerified=True, artifacts=[dict(row, readbackVerified=True) for row in rows],
            receipt=dict(sha256=digest(raw), byteCount=len(raw), readbackVerified=True),
            publicationReceipt=dict(sha256='c' * 64, byteCount=123, readbackVerified=True))
        checkpoint = dict(receiptPath=str(self.cp / 'encoding-checkpoint.json'), receiptSha256=digest(raw),
            semanticPath=str(self.cp / 'encoded/semantic.i32'), semanticSha256=coverage['codesSha256'],
            coverage=coverage, durableCheckpoint=ack)
        original = SourceIdentity('d' * 64, 176400, 44100, 2)
        primary = dict(assetId='synthetic-primary', sha256=original.sha256,
            sampleCount=original.sample_count, sampleRateHz=original.sample_rate, channels=2, region=original.full_region(),
            originalToCanonical=dict(receiptSha256='e' * 64, originalSha256=original.sha256,
                originalRegion=original.full_region(), canonicalSha256=identity.sha256,
                canonicalRegion=identity.full_region(), readbackVerified=True, wholeOriginalConsumptionVerified=True))
        ref = SourceIdentity('f' * 64, 132300, 44100, 1)
        reference = dict(assetId='synthetic-reference', sha256=ref.sha256,
            sampleCount=ref.sample_count, sampleRateHz=ref.sample_rate, channels=1, region=ref.full_region())
        mapping = dict(schemaVersion='serviceroad.experimental.progression-map.v1',
            referenceSha256=ref.sha256, referenceRegion=ref.full_region(), listeningEvidenceSha256='1' * 64,
            controlClaim='prompt_conditioned_best_effort', observations=[
                dict(id='a', startSample=0, endSample=44100, evidenceExcerpt='Synthetic quiet\n"opening".', uncertainty='Beat and meter unknown.'),
                dict(id='b', startSample=44100, endSample=88200, evidenceExcerpt='Synthetic increased activity.', uncertainty='No measured pulse rate.'),
                dict(id='c', startSample=88200, endSample=132300, evidenceExcerpt='Synthetic release.', uncertainty='Onset timings unknown.')],
            sections=[dict(id='one', startCode=0, endCode=40, observationIds=['a'], nativeStyle='Sparse opening.', timingClaim='codec_clock_not_exact_musical_onsets'),
                dict(id='two', startCode=40, endCode=90, observationIds=['b'], nativeStyle='Relative build.', timingClaim='codec_clock_not_exact_musical_onsets'),
                dict(id='three', startCode=90, endCode=120, observationIds=['c'], nativeStyle='Relative release.', timingClaim='codec_clock_not_exact_musical_onsets')])
        self.args = dict(output_dir=self.root / 'manifest', checkpoint=checkpoint, primary=primary,
            reference=reference, progression_map=mapping, listening_evidence_sha256='1' * 64,
            overall_style='Synthetic instrumental fixture only.', final_min_new_codes=10,
            models=dict(baseModelSha256='2' * 64, textTokenizerSha256='3' * 64, nativeSourceCommit='4' * 40),
            sampling=dict(seed=42, guidanceScale=1.01, prefillChunkTokens=1024, temperature=1.0,
                          topP=.95, topK=100, repetitionPenalty=1.2, penaltyWindow=50))

    def rejects(self, args=None, pattern=None):
        args = args or self.args
        context = self.assertRaisesRegex((ValueError, RuntimeError, OSError), pattern) if pattern else self.assertRaises((ValueError, RuntimeError, OSError))
        with context:
            emit_manifest(**args)
        self.assertFalse(pathlib.Path(args['output_dir']).exists())

    def test_complete_manifest_preserves_actual_codes_evidence_and_hashes(self):
        result = emit_manifest(**self.args)
        out = pathlib.Path(result['artifactRoot'])
        self.assertEqual((out / 'semantic.i32').read_bytes(), self.codes)
        self.assertFalse(list(out.rglob('*.wav')))
        self.assertFalse(list(out.rglob('*.f32')))
        manifest = pathlib.Path(result['manifestPath']).read_bytes()
        self.assertEqual(digest(manifest), result['manifestSha256'])
        text = manifest.decode()
        self.assertIn('section "one" 40 40', text)
        self.assertIn('section "two" 50 50', text)
        self.assertIn('section "three" 10 30', text)
        self.assertIn('44100 176400 96000 0 96000', text)
        self.assertIn(self.args['checkpoint']['receiptSha256'], text)
        self.assertEqual((out / 'observations/0000.excerpt.txt').read_text(), 'Synthetic quiet\n"opening".')
        self.assertEqual((out / 'observations/0002.uncertainty.txt').read_text(), 'Onset timings unknown.')
        for artifact in result['artifacts']:
            raw = (out / artifact['path']).read_bytes()
            self.assertEqual((digest(raw), len(raw)), (artifact['sha256'], artifact['byteCount']))
        binding = json.loads(pathlib.Path(result['bindingReceiptPath']).read_bytes())
        self.assertEqual(binding['models']['semanticLoraAdapters'], [])
        self.assertEqual(binding['models']['semanticRole'], 'base_ar')
        self.assertFalse(binding['independentOriginalRedecodePerformed'])
        self.assertTrue(binding['nativeContextPreflightRequired'])
        self.assertFalse(binding['neuralInferencePerformed'])

    def test_overwrite_existing_directory_refused_without_change(self):
        first = emit_manifest(**self.args)
        before = pathlib.Path(first['manifestPath']).read_bytes()
        with self.assertRaises(FileExistsError):
            emit_manifest(**self.args)
        self.assertEqual(pathlib.Path(first['manifestPath']).read_bytes(), before)

    def test_codes_changed_after_durable_checkpoint(self):
        (self.cp / 'encoded/semantic.i32').write_bytes(struct.pack('<100i', *([1] * 100)))
        self.rejects(pattern='coverage|codes')

    def test_mono_or_native_log_changed(self):
        for filename in ('encoded/tokenizer-input-mono24.f32', 'tokenize.log'):
            with self.subTest(filename=filename):
                path = self.cp / filename
                before = path.read_bytes()
                path.write_bytes(before + b'x')
                self.rejects(pattern='byte count')
                path.write_bytes(before)

    def test_receipt_hash_changed(self):
        (self.cp / 'encoding-checkpoint.json').write_bytes(b'{}')
        self.rejects(pattern='receipt bytes')

    def test_ack_requires_complete_readbacks(self):
        for mutation in ('top', 'artifact', 'receipt', 'publication'):
            args = copy.deepcopy(self.args)
            ack = args['checkpoint']['durableCheckpoint']
            if mutation == 'top': ack['readbackVerified'] = False
            if mutation == 'artifact': ack['artifacts'][0]['sha256'] = '5' * 64
            if mutation == 'receipt': ack['receipt']['byteCount'] += 1
            if mutation == 'publication': ack['publicationReceipt']['readbackVerified'] = False
            self.rejects(args)

    def test_original_conversion_cannot_be_inferred_or_cropped(self):
        for field, value in [('wholeOriginalConsumptionVerified', False), ('readbackVerified', False),
                             ('originalSha256', '5' * 64), ('canonicalSha256', '6' * 64)]:
            args = copy.deepcopy(self.args)
            args['primary']['originalToCanonical'][field] = value
            self.rejects(args)
        args = copy.deepcopy(self.args)
        args['primary'].pop('originalToCanonical')
        self.rejects(args)
        args = copy.deepcopy(self.args)
        args['primary']['originalToCanonical']['originalRegion']['endSample'] -= 1
        self.rejects(args)

    def test_mapping_hash_and_whole_reference_coverage_required(self):
        args = copy.deepcopy(self.args)
        args['listening_evidence_sha256'] = '5' * 64
        self.rejects(args)
        args = copy.deepcopy(self.args)
        args['progression_map']['observations'][-1]['endSample'] -= 1
        self.rejects(args)
        args = copy.deepcopy(self.args)
        args['progression_map']['sections'][-1]['observationIds'] = ['a']
        self.rejects(args)

    def test_duplicate_section_or_observation_link_refused(self):
        args = copy.deepcopy(self.args)
        args['progression_map']['sections'][1]['id'] = 'one'
        self.rejects(args)
        args = copy.deepcopy(self.args)
        args['progression_map']['sections'][1]['observationIds'] = ['b', 'b']
        self.rejects(args)

    def test_no_sampling_or_budget_defaults(self):
        for key in self.args['sampling']:
            args = copy.deepcopy(self.args)
            del args['sampling'][key]
            self.rejects(args)
        for minimum in (None, False, 0, 31):
            args = copy.deepcopy(self.args)
            args['final_min_new_codes'] = minimum
            self.rejects(args)

    def test_invalid_native_sampling_values(self):
        for key, value in [('seed', True), ('seed', (1 << 64) - 1), ('guidanceScale', float('nan')),
                           ('temperature', 6), ('topP', 0), ('topK', 0),
                           ('prefillChunkTokens', 24577), ('penaltyWindow', 101),
                           ('repetitionPenalty', 1e100), ('repetitionPenalty', 1e-100)]:
            args = copy.deepcopy(self.args)
            args['sampling'][key] = value
            self.rejects(args)

    def test_no_lora_pairing_or_unbounded_native_strings(self):
        args = copy.deepcopy(self.args)
        args['models']['loraSha256'] = '5' * 64
        self.rejects(args)
        for key, value in [('nativeStyle', '\0bad'), ('nativeStyle', 'é' * 2049)]:
            args = copy.deepcopy(self.args)
            args['progression_map']['sections'][0][key] = value
            self.rejects(args)

    def test_artifact_symlinks_refused(self):
        path = self.cp / 'encoded/semantic.i32'
        outside = self.root / 'outside.i32'
        path.rename(outside)
        path.symlink_to(outside)
        self.rejects(pattern='symlink')

    def test_entire_source_and_output_must_leave_context_room(self):
        args = copy.deepcopy(self.args)
        args['progression_map']['sections'][-1]['endCode'] = 24576
        self.rejects(args, pattern='prefix room')

    def test_caller_records_not_mutated(self):
        before = copy.deepcopy(self.args)
        emit_manifest(**self.args)
        self.assertEqual(self.args, before)


if __name__ == '__main__':
    unittest.main()
