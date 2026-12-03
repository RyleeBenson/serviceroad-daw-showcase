"""Offline only: in-memory HTTP and synthetic files, NEVER real Azure/model audio."""
import copy
import datetime as dt
import hashlib
import json
import os
import pathlib
import signal
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT=pathlib.Path(__file__).resolve().parents[2]
sys.path[:0]=[str(ROOT/'transport'),str(ROOT/'python')]
import blob_checkpoint as blob
import request_contract as contract
import new_operation_host as host
from tokenization_checkpoint import validate_checkpoint_ack,run_bounded

sha=lambda data:hashlib.sha256(data).hexdigest()
U='00000000-0000-4000-8000-000000000001'
P='00000000-0000-4000-8000-000000000002'
R='00000000-0000-4000-8000-000000000003'
H='a'*64

class Response:
    def __init__(self,status=200,data=b'',headers=None):
        self.status_code=status;self.data=data;self.headers=headers or {};self.closed=False
    def iter_content(self,_size):
        for i in range(0,len(self.data),4096):yield self.data[i:i+4096]
    def close(self):self.closed=True

class Credential:
    def get_token(self,*args):return type('Token',(),{'token':'TEST-SECRET-DO-NOT-EXPORT'})()
    def close(self):pass

class MemorySession:
    def __init__(self):self.blobs={};self.puts=[];self.gets=[];self.corrupt=set();self.uncertain=set();self.denied=set()
    def put(self,url,*,data,headers,**kwargs):
        assert headers['If-None-Match']=='*' and headers['x-ms-blob-type']=='BlockBlob'
        assert kwargs['allow_redirects'] is False
        assert isinstance(data,bytes) and len(data)<=blob.MAX_BLOB_BYTES
        self.puts.append(url)
        if url in self.blobs:return Response(412,headers={'x-ms-error-code':'BlobAlreadyExists'})
        if any(url.endswith(x) for x in self.denied):return Response(403,headers={'x-ms-error-code':'AuthorizationFailure'})
        self.blobs[url]=data
        if any(url.endswith(x) for x in self.uncertain):raise TimeoutError('synthetic lost acknowledgement')
        return Response(201)
    def get(self,url,**kwargs):
        assert kwargs['allow_redirects'] is False
        self.gets.append(url)
        if url not in self.blobs:return Response(404,headers={'x-ms-error-code':'BlobNotFound'})
        data=self.blobs[url]
        if any(url.endswith(x) for x in self.corrupt):data=data+b'CORRUPT'
        return Response(data=data)
    def close(self):pass

def source(asset,hash_,frames=48000,channels=2):
    return dict(assetId=asset,sha256=hash_,sampleCount=frames,sampleRateHz=48000,channels=channels,
                region=dict(startSample=0,endSample=frames,sampleRateHz=48000))

def jsonraw(value):return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()

def hashobj(value):return contract.object_hash(contract.wire_tree(jsonraw(value)))

def signed_request():
    primary=source(P,'b'*64);reference=source(R,'c'*64)
    canonical={**primary,'path':'inputs/source.wav','byteCount':44+48000*8}
    artifact=lambda name:dict(path='inputs/'+name,sha256=H,byteCount=100)
    request=dict(schemaVersion=contract.REQUEST_SCHEMA,operation=contract.OPERATION,qualification='experimental_unqualified',jobId=U,
        inputs=dict(primaryOriginal=primary,canonicalSource=canonical,referenceOriginal=reference,
                    conversionEvidence=artifact('conversion.json'),listeningEvidence=artifact('listening.json'),progressionMap=artifact('progression.json')),
        style='Synthetic fixture only',lyrics='',sampling=dict(seed=7,guidanceScale=1,prefillChunkTokens=0,temperature=1,topP=1,topK=100,repetitionPenalty=1,penaltyWindow=50),
        finalMinNewCodes=5,runtime=dict(imageDigest='example.invalid/image@sha256:'+H,engineSha256=H,semanticEngineSha256=H,
            templateSha256=H,hostManifestSha256=H,nativeSourceCommit='d'*40,deadlineSeconds=120,threads=1,device='cuda',attention='eager',narSteps=32))
    selection={'sourceSelections':[]}
    authority={'actionId':P,'songId':U,'requestSha256':'e'*64,'sourceContextSha256':hashobj(selection)}
    authority['authoritySha256']=hashobj(authority)
    obligations=dict(version='source-use-obligations-v1',scope='generative_source_development',requestSha256='e'*64,
        output=dict(separateRecording=True,originalsUnchanged=True),sources=[])
    for identity,role,relationship in ((primary,'generator_waveform_codes','development'),(reference,'timed_progression_control','progression_control')):
        obligations['sources'].append(dict(sourceIdentity={k:identity[k] for k in ('assetId','sha256','sampleCount')}|identity['region'],
            requiredUse=role,relationship=relationship,timedProgressionRequired=role=='timed_progression_control'))
    obligations['obligationsSha256']=hashobj(obligations)
    plan={'steps':[{'id':'step1','operation':{'kind':contract.OPERATION}}]}
    proof=dict(version='source-use-dispatch-v1',obligations=obligations,authority=authority,sourceSelection=selection,
        plan=plan,planSha256=hashobj(plan),stepId='step1',sourceOperation=contract.OPERATION,actionKind=contract.OPERATION,
        inputType='source_development',inputSha256=hashobj({'type':'source_development','body':request}),sourceUseResolution={'attempt':{'request':{'input':{'immutableSha256':H,'requestSha256':'e'*64}}}})
    proof['dispatchSha256']=hashobj(proof);request['sourceUseDispatch']=proof
    return request

def admission_for(request):
    now=dt.datetime.now(dt.timezone.utc)
    a=dict(schemaVersion=contract.ADMISSION_SCHEMA,status='dispatched',operation=contract.OPERATION,taskId=U,policySha256=H,parentImmutableSha256=H,
        parentRequestSha256=request['sourceUseDispatch']['authority']['requestSha256'],actionId=P,attemptId=R,jobId=request['jobId'],nativeWireSha256=sha(jsonraw(request)),
        sourceUseDispatchSha256=hashobj(request['sourceUseDispatch']),maximumNanoUsd=1000000000,reservationId=H,reservationFingerprint=H,
        ledgerScopeId=U,dispatchEvidenceSha256=H,issuedAt=(now-dt.timedelta(seconds=1)).isoformat(),notAfter=(now+dt.timedelta(seconds=600)).isoformat(),
        runtimeBinding=copy.deepcopy(request['runtime']),hardJobTimeoutSeconds=600,allocationTailAllowanceSeconds=900)
    return a

class Base(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name)
        self.session=MemorySession();self.gate=blob.Deadline(time.monotonic()+120)
        self.store=blob.BlobStore(account='testaccount',container='test-container',job_id=U,credential=Credential(),
            session=self.session,gate=self.gate,journal_dir=self.root/'journal')

class BlobTests(Base):
    def test_actual_body_readback_create_only_and_no_secret(self):
        path=self.root/'artifact.bin';path.write_bytes(bytes(range(256))*200)
        result=self.store.publish_file('output/artifact.bin',path)
        self.assertTrue(result['readbackVerified']);self.assertEqual(result['sha256'],sha(path.read_bytes()))
        self.assertEqual(len(self.session.puts),1);self.assertEqual(len(self.session.gets),1)
        self.assertNotIn('TEST-SECRET',''.join(p.read_text() for p in (self.root/'journal').iterdir()))
        with self.assertRaises(blob.PublicationUncertain):self.store.publish_file('output/artifact.bin',path)
        self.assertEqual(len(self.session.puts),1)

    def test_uncertain_create_is_never_repeated(self):
        self.session.uncertain.add('x.bin')
        with self.assertRaises(blob.PublicationUncertain):self.store.put_bytes_readback('x.bin',b'abc')
        self.assertEqual(len(self.session.blobs),1)
        with self.assertRaises(blob.PublicationUncertain):self.store.put_bytes_readback('x.bin',b'abc')
        self.assertEqual(len(self.session.puts),1)

    def test_http_denial_is_exact_and_not_retried(self):
        self.session.denied.add('x.bin')
        with self.assertRaisesRegex(RuntimeError,'HTTP 403, code=AuthorizationFailure'):self.store.put_bytes_readback('x.bin',b'abc')
        with self.assertRaises(blob.PublicationUncertain):self.store.put_bytes_readback('x.bin',b'abc')
        self.assertEqual(len(self.session.puts),1)

    def test_remote_corruption_never_acknowledged(self):
        self.session.corrupt.add('x.bin')
        with self.assertRaisesRegex(ValueError,'readback byte'):self.store.put_bytes_readback('x.bin',b'abc')
        self.assertNotIn('x.bin',self.store.readbacks)

    def test_single_put_cap_and_whole_logical_parts(self):
        path=self.root/'large.f32';path.write_bytes(bytes(range(100)))
        with mock.patch.object(blob,'MAX_BLOB_BYTES',32):
            with self.assertRaisesRegex(ValueError,'cap'):self.store.publish_file('x.bin',path)
            row=self.store.publish_file('mono.f32',path,allow_parts=True)
        self.assertEqual(row['byteCount'],100);self.assertEqual(row['sha256'],sha(path.read_bytes()))
        self.assertEqual([p['offsetBytes'] for p in row['parts']],[0,32,64,96])
        self.assertTrue(all(p['byteCount']<=32 for p in row['parts']))

    def test_traversal_symlink_namespaces(self):
        for bad in ('../x','/x','a//b','a/./b','a\\b','a?x','a/%2f'):
            with self.subTest(bad=bad),self.assertRaises(ValueError):blob.safe_relative(bad)
        outside=self.root/'outside';outside.write_bytes(b'x');(self.root/'alias').symlink_to(outside)
        with self.assertRaises(ValueError):blob.checked_path(self.root,'alias')
        with self.assertRaises(ValueError):self.store._url('waveform-jobs/v1/requests/'+U+'/x')

    def test_source_download_512mib_bound_separate_from_output_cap(self):
        self.assertEqual(blob.MAX_SOURCE_BYTES,512*1024*1024)
        self.assertEqual(blob.MAX_BLOB_BYTES,64*1024*1024)
        url=self.store.base+self.store.request_prefix+'inputs/source.wav';data=b'FULLSOURCE'
        self.session.blobs[url]=data
        self.store.download('inputs/source.wav',self.root/'source',expected_sha256=sha(data),expected_bytes=len(data),maximum=len(data))
        with self.assertRaisesRegex(ValueError,'transport bound'):
            self.store.download('inputs/source.wav',self.root/'too-small',expected_sha256=sha(data),maximum=len(data)-1)

    def test_deadline_and_cancellation_prevent_dispatch(self):
        self.store.gate=blob.Deadline(time.monotonic()-1)
        with self.assertRaises(blob.DeadlineExceeded):self.store.put_bytes_readback('late',b'x')
        self.assertFalse(self.session.puts)
        self.store.gate=blob.Deadline(time.monotonic()+5,lambda:True)
        with self.assertRaises(blob.Cancelled):self.store.put_bytes_readback('cancelled',b'x')
        self.assertFalse(self.session.puts)

    def test_wall_deadline_interrupts_blocked_http(self):
        def block(*a,**k):time.sleep(2)
        self.store.gate=blob.Deadline(time.monotonic()+.08)
        self.session.put=block
        start=time.monotonic()
        with self.assertRaises(blob.DeadlineExceeded):self.store.put_bytes_readback('x',b'x')
        self.assertLess(time.monotonic()-start,.5)

    def test_all_encoding_bytes_and_receipts_read_before_ack(self):
        cp=self.root/'encoding';(cp/'encoded').mkdir(parents=True)
        paths={'encoded/semantic.i32':b'codes','encoded/tokenizer-input-mono24.f32':b'mono','tokenize.log':b'coverage'}
        manifest=[]
        for name,data in paths.items():
            (cp/name).write_bytes(data);manifest.append(dict(path=name,sha256=sha(data),byteCount=len(data)))
        raw=jsonraw({'artifacts':manifest,'newSemanticGenerationStarted':False})
        (cp/'encoding-checkpoint.json').write_bytes(raw)
        publisher=blob.EncodingPublisher(self.store,binding={'jobId':U,'requestSha256':H})
        ack=publisher(cp,cp/'encoding-checkpoint.json',sha(raw),manifest)
        validate_checkpoint_ack(ack,sha(raw),manifest)
        self.assertTrue(self.session.puts[-1].endswith('checkpoint/encoding-publication.json'))
        self.assertEqual(len(self.session.puts),5)
        self.assertEqual(len(self.session.gets),5)

    def test_checkpoint_failure_prevents_marker_and_ack(self):
        cp=self.root/'encoding';(cp/'encoded').mkdir(parents=True)
        manifest=[]
        for name in ('encoded/semantic.i32','encoded/tokenizer-input-mono24.f32','tokenize.log'):
            (cp/name).write_bytes(b'x');manifest.append(dict(path=name,sha256=sha(b'x'),byteCount=1))
        raw=jsonraw({'artifacts':manifest,'newSemanticGenerationStarted':False});(cp/'encoding-checkpoint.json').write_bytes(raw)
        self.session.corrupt.add('semantic.i32')
        publisher=blob.EncodingPublisher(self.store,binding={})
        with self.assertRaises(ValueError):publisher(cp,cp/'encoding-checkpoint.json',sha(raw),manifest)
        self.assertIsNone(publisher.completed)
        self.assertFalse(any(x.endswith('encoding-publication.json') for x in self.session.puts))

class ContractTests(unittest.TestCase):
    def test_complete_bound_request_and_dispatched_admission(self):
        request=signed_request();raw=jsonraw(request)
        proof_sha=contract.validate_request(request,raw)
        self.assertEqual(proof_sha,hashobj(request['sourceUseDispatch']))
        self.assertEqual(contract.validate_admission(admission_for(request),request,sha(raw),proof_sha),120)

    def test_changed_native_body_cannot_reuse_source_use_proof(self):
        request=signed_request();request['style']='Changed source outcome'
        with self.assertRaisesRegex(ValueError,'action.input'):contract.validate_request(request,jsonraw(request))

    def test_crops_roles_notation_unknown_fields_and_literals_fail(self):
        for mutate in (lambda r:r['inputs']['primaryOriginal']['region'].update(startSample=1),
                       lambda r:r.update(operation='continue_recording'),lambda r:r.update(score='not allowed'),
                       lambda r:r['runtime'].update(device='cpu'),lambda r:r.update(lyrics='silently ignored lyrics')):
            request=signed_request();mutate(request)
            with self.assertRaises(ValueError):contract.validate_request(request,jsonraw(request))

    def test_admission_rejects_reserved_mismatch_expiry_and_invented_budget(self):
        request=signed_request();proof=hashobj(request['sourceUseDispatch'])
        for mutate in (lambda a:a.update(status='reserved'),lambda a:a.update(maximumNanoUsd=0),lambda a:a.update(nativeWireSha256='f'*64),
                       lambda a:a.update(notAfter='2020-01-01T00:00:00Z'),lambda a:a['runtimeBinding'].update(deadlineSeconds=1),
                       lambda a:a.update(hardJobTimeoutSeconds=120),lambda a:a.update(reservationId='not-real'),lambda a:a.update(actionId=U),lambda a:a.update(parentImmutableSha256='f'*64)):
            a=admission_for(request);mutate(a)
            with self.assertRaises(ValueError):contract.validate_admission(a,request,sha(jsonraw(request)),proof)

    def test_duplicate_nonfinite_surrogate_json_rejected(self):
        for raw in (b'{"x":1,"x":2}',b'{"x":NaN}',b'{"x":1e999}',b'{"x":"\\ud800"}',b'{"\\udfff":1}'):
            with self.subTest(raw=raw),self.assertRaises(ValueError):contract.parse_json(raw)
        with self.assertRaisesRegex(ValueError,'wire number lexemes'):contract.object_hash({'value':.95})

    def test_safe_integer_boundaries(self):
        self.assertEqual(contract.integer(9007199254740991,'v'),9007199254740991)
        for value in (9007199254740992,True,1.0):
            with self.assertRaises(ValueError):contract.integer(value,'v')

    def test_real_javascript_numeric_and_unicode_canonical_parity(self):
        # Exact wire tokens come FROM JavaScript, rather than guessing its double
        # formatter. Includes notorious exponent/subnormal/tie cases and UTF-16
        # key order differing from Unicode scalar order.
        script=r'''const crypto=require('crypto');
        const stable=x=>Array.isArray(x)?'['+x.map(stable).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}':JSON.stringify(x);
        const x={fraction:.95,tie:1.0000000000000002,large:1e23,min:Number.MIN_VALUE,small:1e-7,boundary:1e-6,max:Number.MAX_VALUE,negativeZero:-0,
          safe:Number.MAX_SAFE_INTEGER,unsafe:Number.MAX_SAFE_INTEGER+1,'\u{10000}':'astral','\uE000':'bmp',text:'é \u2028 slash/ quote" line\n',array:[0.1,1.01,1e21,1e20]};
        console.log(JSON.stringify({wire:JSON.stringify(x),canonical:stable(x),sha256:crypto.createHash('sha256').update(stable(x)).digest('hex')}));'''
        r=subprocess.run(['node','-e',script],text=True,capture_output=True,check=True)
        expected=json.loads(r.stdout);tree=contract.wire_tree(expected['wire'].encode())
        self.assertEqual(contract.canonical_json(tree),expected['canonical'])
        self.assertEqual(contract.object_hash(tree),expected['sha256'])
        self.assertIn('1e+23',contract.canonical_json(tree));self.assertIn('5e-324',contract.canonical_json(tree))

class ProcessTests(unittest.TestCase):
    def test_process_group_deadline_kills_descendants(self):
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp);child=root/'descendant.pid'
            code='import subprocess,time,pathlib; p=subprocess.Popen(["sleep","30"]); pathlib.Path('+repr(str(child))+').write_text(str(p.pid)); time.sleep(30)'
            with self.assertRaisesRegex(RuntimeError,'deadline_expired'):
                run_bounded([sys.executable,'-c',code],root/'stage.log',time.monotonic()+.15)
            pid=int(child.read_text());status=pathlib.Path('/proc')/str(pid)/'status'
            if status.exists():self.assertIn('Z (zombie)',status.read_text())
            self.assertTrue((root/'stage.log').exists())

if __name__=='__main__':unittest.main(verbosity=2)
