"""Synthetic end-to-end host wiring only. No engine weights, neural or cloud run.

The REAL semantic manifest/parser/section generator and host are exercised with
an unmistakable compiled fake tokenizer/model; codec stages are a local Python
stub. Runtime model integrity is deliberately bypassed ONLY in this test.
"""
import copy
import hashlib
import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from test_transport import Base,ROOT,U,P,R,H,sha,jsonraw,hashobj,signed_request,admission_for,source
import blob_checkpoint as blob
import new_operation_host as host
import tokenization_checkpoint as checkpoint_module
import source_development_manifest as emitter

NATIVE_STUB=r'''#!/usr/bin/env python3
# TEST DOUBLE ONLY: no neural model or artist material.
import pathlib,struct,sys
stage,models,input_,output,threads,seed,steps,device,attention=sys.argv[1:]
p=pathlib.Path(input_);out=pathlib.Path(output);out.mkdir()
if stage!='tokenize': print('[yue2] backend: CUDA0 (SYNTHETIC TEST DOUBLE, NOT GPU)')
if stage=='tokenize':
 raw=p.read_bytes();frames=struct.unpack_from('<I',raw,40)[0]//8;mono=frames//2;n=(mono*25+12000)//24000
 (out/'tokenizer-input-mono24.f32').write_bytes(struct.pack('<f',0.125)*mono)
 (out/'semantic.i32').write_bytes(struct.pack('<'+str(n)+'i',*range(n)))
 print(f'SOURCE_CONVERSION canonical_frames={frames} mono24_samples={mono} count_remainder_48k={frames%2} original_pcm_lossless=false')
 print(f'QUAL_AUDIO_COVERAGE offset_samples=0 count_samples={mono} padded_samples=0 merged_tail=0 feature_frames=50')
 print(f'QUAL_AUDIO_COVERAGE_TOTAL original_samples={mono} covered_samples={mono} dropped_samples=0 padded_samples=0')
 print(f'TOKENIZE_RESULT source_codes={n} mono24_samples={mono}')
elif stage=='flow_generated':
 n=len(p.read_bytes())//4
 (out/'positive-prefix.i32').write_bytes(struct.pack('<4i',151643,151847,151848,151851))
 (out/'latent.f32').write_bytes(struct.pack('<f',.25)*(n*64))
 print(f'FLOW_RESULT requested_code_role=new_semantic_only host_lineage_verification=required lora=none prefix_tokens=4 new_codes={n} latent_frames={n}')
elif stage=='decode':
 n=len(p.read_bytes())//256;frames=1920*n-64;data=struct.pack('<f',.1)*frames*2
 fmt=struct.pack('<HHIIHH',3,2,48000,384000,8,32)
 wav=b'RIFF'+struct.pack('<I',36+len(data))+b'WAVEfmt '+struct.pack('<I',16)+fmt+b'data'+struct.pack('<I',len(data))+data
 (out/'new-recording.wav').write_bytes(wav)
 print(f'DECODE_RESULT new_frames={frames} source_prefix_exclusion=requires_bound_semantic_receipt stereo=true sample_rate=48000')
else:raise SystemExit(2)
'''


def compile_stub(destination):
    retained=ROOT.parent/'audio-route-runtime-20261025'
    include=destination/'include/yue2';include.mkdir(parents=True)
    shutil.copy2(retained/'yuey-generation-pinned.h',include/'generation.h')
    shutil.copy2(retained/'yuey-autoregressive.h',include/'autoregressive.h')
    shutil.copy2(ROOT/'semantic/tests/stub_tokenizer.h',include/'tokenizer.h')
    raw=(retained/'yuey-generation.cpp').read_bytes()
    assert sha(raw)=='66dde818eab100ea3c4eecc70af32fd0432617d3d2be12ac4e4cb95884f71b2e'
    source_=raw.decode();start=source_.index('const char * generation_instruction(');end=source_.index('GenerationPackageInfo inspect_generation_package(',start)
    prelude='''#include "yue2/generation.h"
#include "yue2/tokenizer.h"
#include <cmath>
#include <stdexcept>
namespace yue2 { namespace {
void append(std::vector<std::int32_t>&a,const std::vector<std::int32_t>&b){a.insert(a.end(),b.begin(),b.end());}
void validate_abc_ids(const std::vector<std::int32_t>&ids){for(auto id:ids)if(id<0||id>=kEodToken)throw std::invalid_argument("bad ABC");}
}
'''
    protocol=destination/'protocol.cpp';protocol.write_text(prelude+source_[start:end]+'\n}\n')
    model_stub=destination/'explicit-backend-stub.cpp'
    stub=(ROOT/'semantic/tests/stub_model.cpp').read_text().replace('#include <random>','#include <random>\n#include <iostream>')
    stub=stub.replace('const AutoregressiveOptions &) {}','const AutoregressiveOptions &) { std::cerr << "[yue2] backend: CUDA0 (SYNTHETIC TEST DOUBLE, NOT GPU)\\n"; }')
    model_stub.write_text(stub)
    binary=destination/'STUB-source-developed-sections'
    subprocess.run(['g++','-std=c++17','-O0','-I'+str(destination/'include'),'-I'+str(ROOT/'semantic'),'-I'+str(ROOT/'semantic/tests'),
        str(ROOT/'semantic/source_developed_sections.cpp'),str(ROOT/'semantic/source_developed_main.cpp'),str(protocol),
        str(model_stub),'-o',str(binary)],check=True,capture_output=True)
    return binary


def resign(request):
    proof=request['sourceUseDispatch']
    for use,identity in zip(proof['obligations']['sources'],[request['inputs']['primaryOriginal'],request['inputs']['referenceOriginal']]):
        use['sourceIdentity']={k:identity[k] for k in ('assetId','sha256','sampleCount')}|identity['region']
    proof['obligations']['obligationsSha256']=hashobj({k:v for k,v in proof['obligations'].items() if k!='obligationsSha256'})
    proof['inputSha256']=hashobj({'type':'source_development','body':{k:v for k,v in request.items() if k!='sourceUseDispatch'}})
    proof['dispatchSha256']=hashobj({k:v for k,v in proof.items() if k!='dispatchSha256'})

class PipelineTests(Base):
    @classmethod
    def setUpClass(cls):
        cls.build=tempfile.TemporaryDirectory();cls.semantic=compile_stub(pathlib.Path(cls.build.name))
    @classmethod
    def tearDownClass(cls):cls.build.cleanup()

    def fixture(self):
        native=self.root/'STUB-native.py';native.write_text(NATIVE_STUB);native.chmod(0o700)
        models=self.root/'models';models.mkdir()
        model_ids={}
        for name in host.MODEL_FILES:
            raw=('SYNTHETIC MODEL/TOKENIZER DOUBLE '+name).encode();(models/name).write_bytes(raw);model_ids[name]=(sha(raw),len(raw))
        inp=self.root/'inputs';inp.mkdir()
        data=struct.pack('<f',.125)*48000*2
        wav=b'RIFF'+struct.pack('<I',36+len(data))+b'WAVEfmt '+struct.pack('<I',16)+struct.pack('<HHIIHH',3,2,48000,384000,8,32)+b'data'+struct.pack('<I',len(data))+data
        (inp/'source.wav').write_bytes(wav)
        request=signed_request();primary=source(P,sha(wav));reference=source(R,'c'*64)
        request['inputs']['primaryOriginal']=primary
        request['inputs']['canonicalSource']={**primary,'path':'inputs/source.wav','byteCount':len(wav)}
        request['runtime']['engineSha256']=sha(native.read_bytes());request['runtime']['semanticEngineSha256']=sha(self.semantic.read_bytes())
        # Fractional CFG deliberately checks the real C++ float32 receipt format.
        request['sampling']['guidanceScale']=1.01
        conversion=dict(schemaVersion='serviceroad.source-developed.canonical-lineage.v1',status='complete',originalSource=primary,canonicalSource=primary,
            originalConsumption=dict(startSample=0,endSample=48000,decodedSampleCount=48000,droppedSamples=0,paddedSamples=0),
            canonicalFramesWritten=48000,originalPcmLosslessClaim=False)
        observations=[dict(id='a',startSample=0,endSample=24000,evidenceExcerpt='SYNTHETIC quiet opening',uncertainty='No exact rhythm claim'),
                      dict(id='b',startSample=24000,endSample=48000,evidenceExcerpt='SYNTHETIC relative build',uncertainty='No exact rhythm claim')]
        listening=dict(schemaVersion='serviceroad.source-developed.whole-listening.v1',status='complete_retained_listening_not_rhythm_qualification',
            source=reference,observations=observations,exactBeatGridQualified=False,musicalAcceptance=False)
        mapping=dict(schemaVersion='serviceroad.experimental.progression-map.v1',referenceSha256=reference['sha256'],referenceRegion=reference['region'],
            listeningEvidenceSha256=sha(jsonraw(listening)),controlClaim='prompt_conditioned_best_effort',observations=observations,
            sections=[dict(id='one',startCode=0,endCode=10,observationIds=['a'],nativeStyle='Sparse synthetic opening',timingClaim='codec_clock_not_exact_musical_onsets'),
                      dict(id='two',startCode=10,endCode=20,observationIds=['b'],nativeStyle='Synthetic relative build',timingClaim='codec_clock_not_exact_musical_onsets')])
        for name,filename,value in [('conversionEvidence','conversion.json',conversion),('listeningEvidence','listening.json',listening),('progressionMap','progression.json',mapping)]:
            raw=jsonraw(value);(inp/filename).write_bytes(raw);request['inputs'][name]=dict(path='inputs/'+filename,sha256=sha(raw),byteCount=len(raw))
        resign(request);admission=admission_for(request)
        (self.root/'request.json').write_bytes(jsonraw(request));(self.root/'admission.json').write_bytes(jsonraw(admission))
        return request,admission,native,models,model_ids

    def execute(self,fixture):
        request,admission,native,models,model_ids=fixture
        tokenizer_hash,tokenizer_size=model_ids[checkpoint_module.TOKENIZER_FILE]
        # Explicit synthetic bypass: real runtime verification is NOT tested by
        # this fake-model end-to-end harness. Ordinary contract tests test pins.
        with mock.patch.object(host,'verify_runtime',return_value=({'native':native,'semantic':self.semantic},{})),\
             mock.patch.dict(host.MODEL_FILES,model_ids,clear=True),\
             mock.patch.object(checkpoint_module,'TOKENIZER_SHA256',tokenizer_hash),\
             mock.patch.object(checkpoint_module,'TOKENIZER_BYTES',tokenizer_size),\
             mock.patch.object(emitter,'TOKENIZER_SHA256',tokenizer_hash):
            return host.run_pipeline(root=self.root,request=request,request_sha=sha(jsonraw(request)),admission=admission,admission_sha=sha(jsonraw(admission)),
                store=self.store,gate=self.gate,runtime_root=ROOT,models_dir=models,
                accepted_runner_path=ROOT.parent/'audio-route-runtime-20261025/qualified-image-evidence/opt/waveform/runner.py')

    def next_reuse_attempt(self,fixture,previous_result):
        request,admission,native,models,model_ids=fixture
        marker_url=self.store.base+self.store.output_prefix+'checkpoint/encoding-publication.json'
        marker_raw=self.session.blobs[marker_url];marker=json.loads(marker_raw)
        prior_root=self.root;self.root=prior_root/'next-attempt';self.root.mkdir()
        shutil.copytree(prior_root/'inputs',self.root/'inputs')
        request=copy.deepcopy(request);request['jobId']='00000000-0000-4000-8000-000000000004'
        request['checkpointReuse']={'jobId':U,'requestSha256':marker['binding']['requestSha256'],
            'admissionSha256':marker['binding']['admissionSha256'],'publicationSha256':sha(marker_raw),'publicationByteCount':len(marker_raw),
            'authorization':{'sameOwnerVerified':True,'sameSongVerified':True,'songId':U,'authorizationReceiptSha256':H},
            'sourceBinding':copy.deepcopy(marker['sourceBinding'])}
        resign(request);admission=admission_for(request)
        (self.root/'request.json').write_bytes(jsonraw(request));(self.root/'admission.json').write_bytes(jsonraw(admission))
        self.gate=blob.Deadline(time.monotonic()+120)
        self.store=blob.BlobStore(account='testaccount',container='test-container',job_id=request['jobId'],credential=__import__('test_transport').Credential(),
            session=self.session,gate=self.gate,journal_dir=self.root/'journal')
        return request,admission,native,models,model_ids

    def test_explicit_verified_reuse_skips_tokenizer_and_rechecks_every_byte(self):
        fixture=self.fixture();prior=self.execute(fixture);next_fixture=self.next_reuse_attempt(fixture,prior)
        with mock.patch.object(host,'run_tokenization_checkpoint',side_effect=AssertionError('MUST NOT RE-ENCODE')):
            result=self.execute(next_fixture)
        self.assertEqual(result['status'],'completed')
        final=json.loads((self.root/'receipt.json').read_bytes())
        self.assertEqual(final['encodingCheckpoint']['reusedFrom']['jobId'],U)
        self.assertEqual(final['encodingCheckpoint']['binding']['jobId'],next_fixture[0]['jobId'])
        self.assertTrue(all(x['storageJobId']==U for x in final['encodingCheckpoint']['artifacts']))
        current_puts=[x for x in self.session.puts if '/outputs/'+next_fixture[0]['jobId']+'/' in x]
        self.assertFalse(any(x.endswith('/checkpoint/encoded/semantic.i32') for x in current_puts))
        self.assertFalse(any(x.endswith('/checkpoint/encoded/tokenizer-input-mono24.f32') for x in current_puts))

    def test_reuse_remote_corruption_stops_before_new_native_work(self):
        fixture=self.fixture();prior=self.execute(fixture);next_fixture=self.next_reuse_attempt(fixture,prior)
        self.session.corrupt.add('checkpoint/encoded/semantic.i32')
        with self.assertRaisesRegex(ValueError,'prior checkpoint read exceeds'):
            self.execute(next_fixture)
        self.assertFalse((self.root/'logs/semantic-preflight.log').exists())
        self.assertFalse((self.root/'receipt.json').exists())

    def test_reuse_foreign_source_engine_or_owner_admission_refused(self):
        fixture=self.fixture();prior=self.execute(fixture);base=self.next_reuse_attempt(fixture,prior)
        for mutate in (lambda r:r['checkpointReuse']['authorization'].update(sameOwnerVerified=False),
                       lambda r:r['checkpointReuse']['authorization'].update(songId=P),
                       lambda r:r['checkpointReuse']['sourceBinding']['primaryOriginal'].update(sha256='f'*64),
                       lambda r:r['checkpointReuse']['sourceBinding']['encoder'].update(engineSha256='f'*64)):
            request=copy.deepcopy(base[0]);mutate(request);resign(request);admission=admission_for(request)
            (self.root/'request.json').write_bytes(jsonraw(request));(self.root/'admission.json').write_bytes(jsonraw(admission))
            with self.assertRaises(ValueError):self.execute((request,admission,*base[2:]))
        self.assertFalse((self.root/'logs/semantic-preflight.log').exists())

    def test_end_to_end_checkpoint_before_sampling_final_receipt_last(self):
        fixture=self.fixture();result=self.execute(fixture)
        self.assertEqual(result['status'],'completed')
        self.assertTrue(self.session.puts[-1].endswith('/receipt.json'))
        cp=next(i for i,url in enumerate(self.session.puts) if url.endswith('checkpoint/encoding-publication.json'))
        semantic=next(i for i,url in enumerate(self.session.puts) if '/semantic-output/' in url)
        self.assertLess(cp,semantic)
        final=json.loads((self.root/'receipt.json').read_bytes())
        self.assertEqual(final['newOnlyCodeCount'],20);self.assertFalse(final['musicQualified'])
        self.assertEqual(final['sourceCodesInDecodedOutput'],0)
        self.assertFalse(any(url.endswith('source.wav') for url in self.session.puts))
        self.assertEqual(final['encodingCheckpoint']['binding']['requestSha256'],sha(jsonraw(fixture[0])))

    def test_uncertain_final_put_remains_last_and_is_not_overwritten_by_failure(self):
        fixture=self.fixture()
        self.session.uncertain.add('/outputs/'+U+'/receipt.json')
        with self.assertRaises(blob.PublicationUncertain):self.execute(fixture)
        self.assertTrue(self.session.puts[-1].endswith('/outputs/'+U+'/receipt.json'))
        self.assertFalse(any(x.endswith('/failure.json') for x in self.session.puts))
        local=json.loads((self.root/'failure.json').read_bytes())
        self.assertEqual(local['publicationOutcome'],'final_receipt_uncertain_read_before_deciding')
        self.assertFalse(local['retryPermitted'])

    def test_requested_cuda_without_observed_backend_fails(self):
        fixture=self.fixture();request,admission,native,models,model_ids=fixture
        native.write_text(NATIVE_STUB.replace("if stage!='tokenize': print('[yue2] backend: CUDA0 (SYNTHETIC TEST DOUBLE, NOT GPU)')",''));native.chmod(0o700)
        request['runtime']['engineSha256']=sha(native.read_bytes());resign(request);admission=admission_for(request)
        (self.root/'request.json').write_bytes(jsonraw(request));(self.root/'admission.json').write_bytes(jsonraw(admission))
        with self.assertRaisesRegex(ValueError,'observed CUDA backend'):
            self.execute((request,admission,native,models,model_ids))
        self.assertFalse((self.root/'decode-output').exists())
        self.assertTrue(any(url.endswith('checkpoint/encoding-publication.json') for url in self.session.puts))

    def test_failed_durable_readback_stops_before_any_ar(self):
        fixture=self.fixture();self.session.corrupt.add('checkpoint/encoding-publication.json')
        with self.assertRaises(ValueError):self.execute(fixture)
        self.assertFalse((self.root/'semantic-input').exists())
        self.assertFalse((self.root/'logs/semantic-preflight.log').exists())
        self.assertFalse(any(url.endswith('/receipt.json') for url in self.session.puts))
        self.assertTrue((self.root/'failure.json').exists())

    def test_later_native_failure_keeps_complete_encoding(self):
        fixture=self.fixture();request,admission,native,models,model_ids=fixture
        native.write_text(NATIVE_STUB.replace("elif stage=='flow_generated':","elif stage=='flow_generated':\n raise SystemExit(23)"));native.chmod(0o700)
        request['runtime']['engineSha256']=sha(native.read_bytes());resign(request);admission=admission_for(request)
        (self.root/'request.json').write_bytes(jsonraw(request));(self.root/'admission.json').write_bytes(jsonraw(admission))
        with self.assertRaisesRegex(RuntimeError,'23'):self.execute((request,admission,native,models,model_ids))
        self.assertTrue(any(url.endswith('checkpoint/encoding-publication.json') for url in self.session.puts))
        self.assertTrue(any(url.endswith('logs/flow-generated.log') for url in self.session.puts))
        self.assertTrue(any(url.endswith('/failure.json') for url in self.session.puts))
        self.assertFalse(any('/decode-output/' in url for url in self.session.puts))
        self.assertFalse(any(url.endswith('/outputs/'+U+'/receipt.json') for url in self.session.puts))

if __name__=='__main__':unittest.main(verbosity=2)
