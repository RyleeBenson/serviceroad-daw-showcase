"""Synthetic offline fixtures only. No model/audio-quality qualification."""
import copy
import pathlib
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from whole_source_accounting import *


class CoverageTest(unittest.TestCase):
    def test_known_accepted_even_frame_law(self):
        source = SourceIdentity("a" * 64, 1474496, 48000, 2)
        plan = source_domain_plan(source, source.sample_count)
        self.assertEqual(plan["expectedSourceCodes"], 768)
        self.assertEqual(plan["predictedFixedCodeDecodedFrames48k"], 1474496)
        self.assertEqual(plan["tokenizerWindows"], [{"offset": 0, "count": 737248, "mergedTail": True}])
        self.assertFalse(plan["observedRuntimeEvidence"])

    def test_odd_source_frame_not_called_lossless(self):
        source = SourceIdentity("a" * 64, 48001, 48000, 1)
        plan = source_domain_plan(source, 48001)
        self.assertEqual(plan["canonicalToMonoCountRemainder48kFrames"], 1)
        self.assertFalse(plan["fullOriginalConsumptionProven"])
        self.assertEqual(plan["predictedFixedCodeOutputMinusCanonicalFrames"], -65)

    def test_tail_merged_not_padded(self):
        self.assertEqual(tokenizer_windows(1462857), [
            {"offset": 0, "count": 720000, "mergedTail": False},
            {"offset": 720000, "count": 742857, "mergedTail": True}])

    def test_exact_one_second_tail_separate(self):
        self.assertEqual([w["count"] for w in tokenizer_windows(744000)], [720000, 24000])

    def test_subsecond_input_refused(self):
        with self.assertRaises(ValueError): tokenizer_windows(23999)

    def test_every_qualifiable_length_contiguous(self):
        for n in [24000, 719999, 720000, 720001, 743999, 744000, 1440000, 1440001, 12131328]:
            windows = tokenizer_windows(n)
            cursor = 0
            for w in windows:
                self.assertEqual(w["offset"], cursor)
                self.assertGreaterEqual(w["count"], 24000)
                self.assertLess(w["count"], 744000)
                cursor += w["count"]
            self.assertEqual(cursor, n)

    def test_full_region_refuses_prefix_crop(self):
        s = SourceIdentity("b" * 64, 100000, 48000, 2)
        require_whole_source(s, s.full_region())
        for region in [dict(startSample=0,endSample=99999,sampleRateHz=48000),
                       dict(startSample=1,endSample=100000,sampleRateHz=48000),
                       dict(startSample=False,endSample=100000,sampleRateHz=48000)]:
            with self.assertRaises(ValueError): require_whole_source(s, region)

    def test_resample_duration_rounding_not_whole_input_proof(self):
        s = SourceIdentity("b" * 64, 44101, 44100, 1)
        self.assertFalse(canonical_extent(s, 48001)["fullOriginalConsumptionProven"])
        canonical_extent(s, 48002)
        with self.assertRaises(ValueError): canonical_extent(s, 48000)

    def test_acoustic_context_exact_accounting(self):
        c = acoustic_chunks(12637, 100)
        self.assertEqual(c[0]["endCode"], 12236)
        self.assertEqual(c[-1]["endCode"], 12637)
        self.assertTrue(all(x["totalContextTokenCount"] <= 24576 for x in c))
        self.assertEqual(sum(x["endCode"]-x["startCode"] for x in c), 12637)

    def test_acoustic_overflow(self):
        for args in [(1, 24573), (1, 0), (0, 1), (1, 1, 24577)]:
            with self.assertRaises(ValueError): acoustic_chunks(*args)

    def test_all_future_semantic_sections_preflight(self):
        c = semantic_section_contexts(12000, [dict(positivePrefixTokens=100,negativePrefixTokens=70,maxNewCodes=500)] * 3)
        self.assertEqual(c["sections"][2]["priorNewCodesWorstCase"],1000)
        self.assertEqual(c["sourceCodesInDecodedOutput"],0)
        self.assertFalse(c["prefixCacheReusePermitted"])
        self.assertEqual(c["totalPositivePrefillTokens"],37800)

    def test_later_semantic_section_overflow_is_refused_up_front(self):
        sections=[dict(positivePrefixTokens=100,maxNewCodes=1000)] * 13
        with self.assertRaises(ValueError): semantic_section_contexts(12000, sections)

    def test_cfg_negative_branch_is_also_checked(self):
        with self.assertRaises(ValueError):
            semantic_section_contexts(12000,[dict(positivePrefixTokens=100,negativePrefixTokens=13000,maxNewCodes=1)])

    def test_actual_artifact_coverage_and_mutations(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d); mono=root/'mono.f32'; ids=root/'ids.i32'; log=root/'tokenize.log'
            mono.write_bytes(struct.pack('<f',0.1) * 24000)
            ids.write_bytes(struct.pack('<i',10) * 25)
            good='QUAL_AUDIO_COVERAGE offset_samples=0 count_samples=24000 padded_samples=0 merged_tail=0 feature_frames=50\nQUAL_AUDIO_COVERAGE_TOTAL original_samples=24000 covered_samples=24000 dropped_samples=0 padded_samples=0\n'
            log.write_text(good)
            args=dict(canonical_frames=48001,mono_path=mono,ids_path=ids,log_path=log)
            receipt=verify_tokenizer_evidence(**args)
            self.assertFalse(receipt['originalPcmLosslessClaim'])
            self.assertEqual(receipt['canonicalCountRemainderFrames'],1)
            for invalid in [good.replace('offset_samples=0','offset_samples=1'),
                            good.replace('padded_samples=0','padded_samples=1'),
                            good.replace('merged_tail=0','merged_tail=1'),
                            good+good.splitlines()[-1]+'\n',good.replace('feature_frames=50','feature_frames=0'),
                            good+'QUAL_AUDIO_COVERAGE offset_samples=-1 count_samples=1 padded_samples=1 merged_tail=0 feature_frames=1\n',
                            good+'QUAL_AUDIO_COVERAGE_TOTAL original_samples=bad covered_samples=24000 dropped_samples=0 padded_samples=0\n']:
                log.write_text(invalid)
                with self.assertRaises(ValueError): verify_tokenizer_evidence(**args)
            log.write_text(good)
            mono.write_bytes(struct.pack('<f',float('nan'))+struct.pack('<f',0)*23999)
            with self.assertRaises(ValueError): verify_tokenizer_evidence(**args)
            mono.write_bytes(struct.pack('<f',0)*24000)
            ids.write_bytes(struct.pack('<i',32768)*25)
            with self.assertRaises(ValueError): verify_tokenizer_evidence(**args)

    def test_full_source_artifact_cap_checked_before_compute(self):
        p=artifact_publication_preflight({'selected.wav':194101300,'new.wav':1000044})
        self.assertFalse(p['canPublishUnderDeclaredCap'])
        self.assertEqual(p['failures'][0]['error'],'output exceeds the single-Put-Blob artifact cap')
        self.assertFalse(p['capMutationApplied'])

    def test_transport_limit_boundary(self):
        self.assertTrue(artifact_publication_preflight({'x':ACCEPTED_ARTIFACT_CAP})['canPublishUnderDeclaredCap'])
        self.assertFalse(artifact_publication_preflight({'x':ACCEPTED_ARTIFACT_CAP+1})['canPublishUnderDeclaredCap'])


class ProgressionTest(unittest.TestCase):
    def setUp(self):
        self.source=SourceIdentity('c'*64,96000,48000,1)
        self.mapping={
            'schemaVersion':'serviceroad.experimental.progression-map.v1',
            'referenceSha256':self.source.sha256,'referenceRegion':self.source.full_region(),
            'listeningEvidenceSha256':'d'*64,'controlClaim':'prompt_conditioned_best_effort',
            'observations':[
                dict(id='quiet',startSample=0,endSample=48000,evidenceExcerpt='Synthetic quiet test.',uncertainty='No onset or BPM estimate.'),
                dict(id='loud',startSample=48000,endSample=96000,evidenceExcerpt='Synthetic louder test.',uncertainty='No onset or BPM estimate.')],
            'sections':[
                dict(id='a',startCode=0,endCode=100,observationIds=['quiet'],nativeStyle='Quiet synthetic test.',timingClaim='codec_clock_not_exact_musical_onsets'),
                dict(id='b',startCode=100,endCode=250,observationIds=['loud'],nativeStyle='Louder synthetic test.',timingClaim='codec_clock_not_exact_musical_onsets')]}

    def test_whole_reference_separate_output_duration(self):
        result=validate_progression_map(self.source,self.mapping)
        self.assertEqual(result['outputCodes'],250)
        self.assertTrue(result['newOutputDurationChosenSeparately'])
        self.assertFalse(result['rhythmEnforcementQualified'])
        self.assertEqual(result['nativeSections'][1]['nativeStyle'],'Louder synthetic test.')

    def test_incomplete_reference_tail_rejected(self):
        self.mapping['observations'][1]['endSample']=95999
        with self.assertRaises(ValueError): validate_progression_map(self.source,self.mapping)

    def test_reference_observation_never_used_rejected(self):
        self.mapping['sections'][1]['observationIds']=['quiet']
        with self.assertRaises(ValueError): validate_progression_map(self.source,self.mapping)

    def test_gaps_overlaps_invalid_source_and_exact_claim_rejected(self):
        changes=[('observations',1,'startSample',47000),('sections',1,'startCode',101),
                 ('sections',1,'observationIds',['invented']),('sections',1,'timingClaim','exact_beats'),
                 ('observations',1,'uncertainty',''),('sections',0,'nativeStyle','')]
        for key,index,field,value in changes:
            candidate=copy.deepcopy(self.mapping);candidate[key][index][field]=value
            with self.assertRaises(ValueError): validate_progression_map(self.source,candidate)
        self.mapping['referenceSha256']='e'*64
        with self.assertRaises(ValueError): validate_progression_map(self.source,self.mapping)

    def test_native_style_bound_uses_utf8_bytes(self):
        self.mapping['sections'][0]['nativeStyle'] = 'é' * 2048
        validate_progression_map(self.source,self.mapping)
        self.mapping['sections'][0]['nativeStyle'] = 'é' * 2049
        with self.assertRaises(ValueError): validate_progression_map(self.source,self.mapping)

    def test_exact_control_claim_rejected(self):
        self.mapping['controlClaim']='exact_rhythm'
        with self.assertRaises(ValueError): validate_progression_map(self.source,self.mapping)

    def test_source_boolean_integer_rejected(self):
        with self.assertRaises(ValueError): SourceIdentity('a'*64,True,48000,1)
        with self.assertRaises(ValueError): SourceIdentity('a'*64,1,48000,True)


if __name__=='__main__': unittest.main(verbosity=2)
