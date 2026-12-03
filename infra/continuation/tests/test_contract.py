"""Isolated stdlib fixtures. They do not load models or call cloud services."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

HERE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HERE))
import runner
import blob_worker


def write_json(path,value):
    path.write_text(json.dumps(value)+'\n')


def wav(path,frames,channels=1,values=None):
    raw=struct.pack('<'+'f'*len(values),*values) if values is not None else b'\0'*(frames*channels*4)
    path.write_bytes(b'RIFF'+struct.pack('<I',36+len(raw))+b'WAVEfmt '+struct.pack('<IHHIIHH',16,3,channels,48000,48000*channels*4,channels*4,32)+b'data'+struct.pack('<I',len(raw))+raw)


def fixture(root,frames=48000):
    (root/'input').mkdir()
    wav(root/'input/selected.wav',frames)
    (root/'input/conditioning.abc').write_text('X: 1\nM: 4/4\nL: 1/4\nQ: 1/4=120\nK: C\n% source\nV: Vocal\nz4 |\nV: Ins\nC4 |\n')
    abc=dict(temperature=.7,topP=.9,topK=30,repetitionPenalty=1.005,penaltyWindow=100,minTokens=32,maxTokens=16384)
    semantic=dict(temperature=1,topP=.95,topK=100,repetitionPenalty=1.2,penaltyWindow=50,minTokens=200,maxTokens=9000)
    request=dict(schemaVersion='serviceroad.continuation.native.request.v1',mode='continue_recording',jobId='11111111-2222-3333-4444-555555555555',
        source=dict(sha256=runner.sha(root/'input/selected.wav'),selectedFrames=frames,sampleRateHz=48000,channels=1),
        conditioning=dict(mode='abc_prefix',sha256=runner.sha(root/'input/conditioning.abc'),symbolicMode='full',totalScoreConfirmed=False),
        style='A continuation of the retained recording',lyrics='',seed=831006,
        generation=dict(abc=abc,semantic=semantic,semanticBudgetExplicit=False,guidanceScale=1),
        extension=dict(naturalMaxSeconds=8,targetBars=0,endingMode='natural',outroBars=4,planningOverrun=2,planningLoopBars=16),
        runtime=dict(device='cpu',tokenizerDevice='cpu',attention='eager',threads=6,contextLength=24576,keepModels=False,nar=dict(odeSteps=32),vaeTiled=True))
    write_json(root/'request.json',request)
    return request


def synthetic_result(root,request):
    (root/'output').mkdir();(root/'logs').mkdir()
    p=25;n=75;start=1920*p;end=1920*n-64
    (root/'output/source-semantic.i32').write_bytes(struct.pack('<25i',*range(p)))
    (root/'output/semantic.i32').write_bytes(struct.pack('<'+str(n)+'i',*range(n)))
    (root/'output/latent.f32').write_bytes(b'\0'*(64*n*4))
    (root/'output/tokenizer-input-mono24.f32').write_bytes(b'\0'*(24000*4))
    (root/'output/abc-tokens.i32').write_bytes(struct.pack('<2i',10,20))
    (root/'output/conditioning.abc').write_text((root/'input/conditioning.abc').read_text()+'% generated\nV: Vocal\nz4 |\nV: Ins\nD4 |\n')
    wav(root/'output/full.wav',end,2);wav(root/'output/suffix.wav',end-start,2)
    (root/'logs/continue.log').write_text('QUAL_AUDIO_COVERAGE offset_samples=0 count_samples=24000 padded_samples=0 merged_tail=0 feature_frames=25\nQUAL_AUDIO_COVERAGE_TOTAL original_samples=24000 covered_samples=24000 dropped_samples=0 padded_samples=0\nCONTINUATION_PROGRESS complete 1 1\n')
    generation=copy.deepcopy(request['generation']);generation['semantic']['maxTokens']=100;generation['semantic']['minTokens']=50
    native=dict(schemaVersion='serviceroad.continuation.native.result.v1',mode='continue_recording',jobId=request['jobId'],sourcePrefixFrames=p,totalSemanticFrames=n,newSemanticFrames=n-p,prefixCodeEquality=True,latentFloats=64*n,
        full=dict(sampleRateHz=48000,channels=2,sampleCount=end),suffix=dict(sampleRateHz=48000,channels=2,startFrame=start,endFrame=end,sampleCount=end-start),
        abc=dict(scoreBars=2,scoreDurationSeconds=4,truncated=False,repaired=False,inputPrefixBytePreserved=True,inputScoreBars=1,inputScoreDurationSeconds=2,transformationsPossible=True),
        semantic=dict(budget=100,minimum=50,budgetBasis='abc-prefix-added-bars-final-clock-v1',truncated=False),context=dict(limit=24576,planningPrefixTokens=100,positivePrefixTokens=100,negativePrefixTokens=80,sourcePrefixFrames=p,flowChunkFrames=(24576-100-3)//2),
        effective=dict(generation=generation,runtime=request['runtime'],extension=request['extension'],seed=request['seed']),contextBudgetAdjusted=False)
    write_json(root/'output/native-result.json',native)
    return native


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.request=fixture(self.root)
    def tearDown(self):self.temp.cleanup()
    def mutate(self,key,value):
        self.request[key]=value;write_json(self.root/'request.json',self.request)
    def test_valid_input_preserves_new_duration(self):
        request,_,wave=runner.validate_request(self.root/'request.json')
        self.assertEqual(request['extension']['naturalMaxSeconds'],8)
        self.assertEqual(wave['sampleCount'],48000)
    def test_no_reconstruction_schema_alias(self):
        self.mutate('schemaVersion','serviceroad.waveform.request.v1')
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
    def test_no_planner_paths(self):
        self.request['source']['path']='../../escaped.wav';write_json(self.root/'request.json',self.request)
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
    def test_source_hash_required(self):
        self.request['source']['sha256']='0'*64;write_json(self.root/'request.json',self.request)
        with self.assertRaisesRegex(ValueError,'hash mismatch'):runner.validate_request(self.root/'request.json')
    def test_symlink_input_denied(self):
        selected=self.root/'input/selected.wav';selected.rename(self.root/'retained.wav');selected.symlink_to(self.root/'retained.wav')
        with self.assertRaisesRegex(ValueError,'symlink'):runner.validate_request(self.root/'request.json')
    def test_duplicate_keys_denied(self):
        (self.root/'request.json').write_text('{"mode":"continue_recording","mode":"reconstruction"}')
        with self.assertRaisesRegex(ValueError,'duplicate'):runner.validate_request(self.root/'request.json')
    def test_complete_abc_requires_affirmation(self):
        self.request['conditioning']['mode']='complete_abc';write_json(self.root/'request.json',self.request)
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
        self.request['conditioning']['totalScoreConfirmed']=True;write_json(self.root/'request.json',self.request)
        self.assertTrue(runner.validate_request(self.root/'request.json')[0]['conditioning']['totalScoreConfirmed'])
    def test_prefix_abc_newline_required(self):
        abc=self.root/'input/conditioning.abc';abc.write_text(abc.read_text().rstrip('\n'))
        self.request['conditioning']['sha256']=runner.sha(abc);write_json(self.root/'request.json',self.request)
        with self.assertRaisesRegex(ValueError,'newline'):runner.validate_request(self.root/'request.json')
    def test_native_minimum_not_invented(self):
        self.request['source']['selectedFrames']=47999;write_json(self.root/'request.json',self.request)
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
    def test_sixty_seconds_is_not_continuation_ceiling(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);fixture(root,61*48000)
            self.assertEqual(runner.validate_request(root/'request.json')[0]['source']['selectedFrames'],61*48000)
    def test_shared_context_not_relaxed(self):
        self.request['runtime']['contextLength']=32768;write_json(self.root/'request.json',self.request)
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
    def test_no_cpu_fallback_value(self):
        self.request['runtime']['device']='auto';write_json(self.root/'request.json',self.request)
        with self.assertRaises(ValueError):runner.validate_request(self.root/'request.json')
    def test_native_result_dimensions_and_artifacts(self):
        synthetic_result(self.root,self.request)
        native,coverage,artifacts=runner.verify_result(self.root,self.request)
        self.assertEqual(native['suffix']['startFrame'],48000)
        self.assertEqual(native['suffix']['sampleCount'],95936)
        self.assertEqual(coverage['droppedSamples'],0)
        self.assertEqual(set(artifacts),set(runner.ARTIFACTS))
    def test_added_score_floor_excludes_padded_input_clock(self):
        native={'abc':dict(scoreBars=10,inputScoreBars=6,scoreDurationSeconds=19.2)}
        self.assertEqual(runner.semantic_budget_policy(self.request,native,200),
            (192,'abc-prefix-added-bars-final-clock-v1'))
    def test_added_score_floor_uses_final_clock_not_input_difference(self):
        native={'abc':dict(scoreBars=10,inputScoreBars=6,scoreDurationSeconds=36,inputScoreDurationSeconds=11.52)}
        self.assertEqual(runner.semantic_budget_policy(self.request,native,200),
            (360,'abc-prefix-added-bars-final-clock-v1'))
    def test_complete_and_explicit_budget_policy_unchanged(self):
        native={'abc':dict(scoreBars=10,inputScoreBars=6,scoreDurationSeconds=19.2)}
        self.request['conditioning']['mode']='complete_abc'
        self.assertEqual(runner.semantic_budget_policy(self.request,native,200),(280,'complete-total-score-v1'))
        self.request['generation']['semanticBudgetExplicit']=True
        self.assertEqual(runner.semantic_budget_policy(self.request,native,200),(200,'explicit-semantic-budget-v1'))
    def test_prefix_requires_positive_added_score(self):
        native={'abc':dict(scoreBars=6,inputScoreBars=6,scoreDurationSeconds=11.52)}
        with self.assertRaisesRegex(ValueError,'does not add'):
            runner.semantic_budget_policy(self.request,native,200)
    def test_effective_floor_and_versioned_basis_are_verified(self):
        native=synthetic_result(self.root,self.request)
        for key,value in [('minimum',1),('budgetBasis','complete-total-score-v1')]:
            altered=copy.deepcopy(native);altered['semantic'][key]=value;write_json(self.root/'output/native-result.json',altered)
            with self.assertRaisesRegex(ValueError,'floor/budget'):runner.verify_result(self.root,self.request)
    def test_implicit_tail_cannot_exceed_existing_fifty_frames(self):
        native=synthetic_result(self.root,self.request);native['semantic']['budget']=101
        native['effective']['generation']['semantic']['maxTokens']=101;write_json(self.root/'output/native-result.json',native)
        with self.assertRaisesRegex(ValueError,'floor/budget'):runner.verify_result(self.root,self.request)
    def test_no_new_tokens_rejected(self):
        native=synthetic_result(self.root,self.request)
        (self.root/'output/semantic.i32').write_bytes((self.root/'output/source-semantic.i32').read_bytes())
        with self.assertRaisesRegex(ValueError,'new generation'):runner.verify_result(self.root,self.request)
    def test_source_semantics_immutable(self):
        synthetic_result(self.root,self.request)
        p=self.root/'output/semantic.i32';raw=bytearray(p.read_bytes());struct.pack_into('<i',raw,0,999);p.write_bytes(raw)
        with self.assertRaisesRegex(ValueError,'prefix invariant'):runner.verify_result(self.root,self.request)
    def test_wrong_minus64_cut_rejected(self):
        native=synthetic_result(self.root,self.request);native['suffix']['startFrame']-=64;write_json(self.root/'output/native-result.json',native)
        with self.assertRaisesRegex(ValueError,'lattice'):runner.verify_result(self.root,self.request)
    def test_suffix_exact_bytes_required(self):
        synthetic_result(self.root,self.request)
        p=self.root/'output/suffix.wav';raw=bytearray(p.read_bytes());struct.pack_into('<f',raw,44,.25);p.write_bytes(raw)
        with self.assertRaisesRegex(ValueError,'exact full-output'):runner.verify_result(self.root,self.request)
    def test_nonfinite_audio_rejected(self):
        synthetic_result(self.root,self.request)
        p=self.root/'output/full.wav';raw=bytearray(p.read_bytes());struct.pack_into('<f',raw,44,float('nan'));p.write_bytes(raw)
        with self.assertRaisesRegex(ValueError,'nonfinite'):runner.verify_result(self.root,self.request)
    def test_cfg_branch_uses_native_float32(self):
        self.request['generation']['guidanceScale']=1.00000001
        native=synthetic_result(self.root,self.request)
        native['effective']['generation']['guidanceScale']=1
        # This unused negative branch must not become an extra constraint when
        # the native float32 guidance rounds to the exact no-CFG value.
        native['context']['negativePrefixTokens']=24550
        write_json(self.root/'output/native-result.json',native)
        self.assertEqual(runner.verify_result(self.root,self.request)[0]['effective']['generation']['guidanceScale'],1)
    def test_context_accounts_for_source_frames(self):
        native=synthetic_result(self.root,self.request);native['context']['positivePrefixTokens']=24530;write_json(self.root/'output/native-result.json',native)
        with self.assertRaisesRegex(ValueError,'context'):runner.verify_result(self.root,self.request)
    def test_coverage_total_required(self):
        synthetic_result(self.root,self.request)
        p=self.root/'logs/continue.log';p.write_text(p.read_text().replace('dropped_samples=0','dropped_samples=1'))
        with self.assertRaisesRegex(ValueError,'coverage'):runner.verify_result(self.root,self.request)
    def test_tail_merge_proof(self):
        (self.root/'output').mkdir(); count=30*24000+12000
        (self.root/'output/tokenizer-input-mono24.f32').write_bytes(b'\0'*(count*4))
        log=f'QUAL_AUDIO_COVERAGE offset_samples=0 count_samples={count} padded_samples=0 merged_tail=1 feature_frames=763\nQUAL_AUDIO_COVERAGE_TOTAL original_samples={count} covered_samples={count} dropped_samples=0 padded_samples=0\n'
        coverage=runner.verify_coverage(self.root,count*2,763,log)
        self.assertTrue(coverage['windows'][0]['mergedTail'])
    def test_immutable_abc_verified_after_execution(self):
        synthetic_result(self.root,self.request);(self.root/'input/conditioning.abc').write_text('changed\n')
        with self.assertRaisesRegex(ValueError,'immutable'):runner.verify_result(self.root,self.request)
    def test_failed_transport_omits_partial_audio(self):
        synthetic_result(self.root,self.request)
        artifacts={k:runner.artifact(self.root,p) for k,p in runner.ARTIFACTS.items()}
        selected=blob_worker.publishable_artifacts(self.root,dict(status='failed',artifacts=artifacts))
        self.assertEqual(set(selected),{'log'})
    def test_blob_namespace_is_distinct(self):
        job=self.request['jobId'];env=dict(CONTINUATION_STORAGE_ACCOUNT='account123',CONTINUATION_REQUEST_BLOB=f'continuation-jobs/v1/requests/{job}/request.json',CONTINUATION_OUTPUT_PREFIX=f'continuation-jobs/v1/outputs/{job}/',CONTINUATION_REQUEST_SHA256='a'*64)
        self.assertEqual(blob_worker.resolve_boundary(env)[3],job)
        env['CONTINUATION_REQUEST_BLOB']=env['CONTINUATION_REQUEST_BLOB'].replace('continuation-jobs','waveform-jobs')
        with self.assertRaises(ValueError):blob_worker.resolve_boundary(env)
    def test_blob_http_error_preserves_safe_service_identity(self):
        response=SimpleNamespace(status_code=403,headers={'x-ms-error-code':'AuthorizationPermissionMismatch',
            'x-ms-request-id':'12345678-abcd-1234-abcd-123456789abc'})
        message=str(blob_worker.blob_http_error('write',response,'output/source-semantic.i32'))
        self.assertEqual(message,'Create-only Blob write failed: HTTP 403, code=AuthorizationPermissionMismatch, requestId=12345678-abcd-1234-abcd-123456789abc, artifact=output/source-semantic.i32')
    def test_blob_read_error_preserves_safe_service_identity(self):
        response=SimpleNamespace(status_code=404,headers={'x-ms-error-code':'BlobNotFound',
            'x-ms-request-id':'12345678-abcd-1234-abcd-123456789abc'})
        self.assertIn('Blob read failed: HTTP 404, code=BlobNotFound, requestId=12345678-abcd-1234-abcd-123456789abc, artifact=input/conditioning.abc',
            str(blob_worker.blob_http_error('read',response,'input/conditioning.abc')))
    def test_blob_http_error_excludes_untrusted_fields_and_body(self):
        class Response:
            status_code=403
            headers={'x-ms-error-code':'AuthorizationFailure\nBearer private-token',
                'x-ms-request-id':'https://private.blob.core.windows.net/path?sig=private-token'}
            @property
            def text(self):raise AssertionError('Response body must not be read')
            @property
            def content(self):raise AssertionError('Response body must not be read')
        self.assertEqual(str(blob_worker.blob_http_error('write',Response(),'../private-url')),
            'Create-only Blob write failed: HTTP 403, code=unknown, requestId=unknown, artifact=unknown')
    def test_blob_http_error_headers_are_optional_and_bounded(self):
        for headers in ({},{'x-ms-error-code':'A'*129,'x-ms-request-id':'a'*1000}):
            response=SimpleNamespace(status_code=503,headers=headers)
            self.assertEqual(str(blob_worker.blob_http_error('write',response,'result.json')),
                'Create-only Blob write failed: HTTP 503, code=unknown, requestId=unknown, artifact=result.json')
    def test_cancel_before_model_access(self):
        (self.root/'cancel.request').touch()
        code=runner.main(['--request',str(self.root/'request.json'),'--models',str(self.root/'absent-models'),'--engine',str(self.root/'absent-engine'),'--timeout-seconds','2700'])
        self.assertEqual(code,2);self.assertEqual(runner.read_json(self.root/'result.json')['status'],'cancelled')
    def test_existing_output_never_publishes_competing_result(self):
        (self.root/'logs').mkdir()
        with self.assertRaisesRegex(ValueError,'already has'):
            runner.main(['--request',str(self.root/'request.json'),'--models',str(self.root/'absent-models'),'--engine',str(self.root/'absent-engine'),'--timeout-seconds','2700'])
        self.assertFalse((self.root/'result.json').exists())
    def test_overlapping_invocation_does_not_own_result(self):
        entered=threading.Event();release=threading.Event();errors=[]
        def blocked_validation(_):
            entered.set();release.wait(timeout=5)
            raise ValueError('synthetic first owner stops before models')
        args=['--request',str(self.root/'request.json'),'--models',str(self.root/'absent-models'),'--engine',str(self.root/'absent-engine'),'--timeout-seconds','2700']
        def first():
            try:runner.main(args)
            except Exception as error:errors.append(error)
        with patch.object(runner,'validate_request',side_effect=blocked_validation):
            thread=threading.Thread(target=first);thread.start()
            self.assertTrue(entered.wait(timeout=5))
            try:
                with self.assertRaises(FileExistsError):runner.main(args)
                self.assertFalse((self.root/'result.json').exists())
            finally:
                release.set();thread.join(timeout=5)
        self.assertFalse(thread.is_alive());self.assertFalse(errors)
        self.assertEqual(runner.read_json(self.root/'result.json')['error']['message'],'synthetic first owner stops before models')
    def test_complete_fitted_score_must_extend_source(self):
        self.request['conditioning']['mode']='complete_abc';self.request['conditioning']['totalScoreConfirmed']=True
        native=synthetic_result(self.root,self.request);native['context']['planningPrefixTokens']=0
        native['abc']['scoreDurationSeconds']=.5
        write_json(self.root/'output/native-result.json',native)
        with self.assertRaisesRegex(ValueError,'complete ABC'):
            runner.verify_result(self.root,self.request)
    def test_blob_cancel_signals_only_attempt_child(self):
        cancel=blob_worker.AttemptCancellation(self.root)
        # Own inert Python child. No model, archive implementation or cloud SDK.
        timer=threading.Timer(.2,lambda:cancel.handle(15,None));timer.start()
        try:
            code=cancel.run([sys.executable,'-c','import time; time.sleep(30)'])
        finally:timer.cancel()
        self.assertNotEqual(code,0);self.assertTrue(cancel.cancelled)
        self.assertIsNotNone(cancel.child.poll());self.assertTrue((self.root/'cancel.request').exists())
        with self.assertRaises(runner.Cancelled):cancel.check()
    def test_validate_only_does_not_claim_attempt(self):
        code=runner.main(['--request',str(self.root/'request.json'),'--models',str(self.root/'absent-models'),'--engine',str(self.root/'absent-engine'),'--timeout-seconds','2700','--validate-only'])
        self.assertEqual(code,0);self.assertFalse((self.root/'.continuation-owner').exists());self.assertFalse((self.root/'result.json').exists())
    def test_source_pins_and_headers_are_exact(self):
        pins=runner.read_json(HERE/'source-pins.json')
        for path in (HERE/'pinned-api/yue2').glob('*.h'):
            self.assertEqual(runner.sha(path),pins['files']['include/yue2/'+path.name])
        self.assertEqual(runner.sha(HERE/'models-manifest.json'),runner.read_json(HERE/'runtime-provenance.json')['modelsManifestSha256'])


if __name__=='__main__':unittest.main()
