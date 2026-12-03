// Offline descriptor/SDK seam, deliberately NOT a complete native result.
// Reaching the next strict encoding-checkpoint rejection proves only that all
// declared artifact bytes were read and hash/size verified, not model success.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sdkBlobFixture} from './source-development-sdk-fixture.mjs';
import {createSourceDevelopmentTransferStore} from '../src/source-development-transport.mjs';
import {verifySourceDevelopmentResult} from '../src/source-development-result.mjs';
import {sourceDevelopmentBlobPaths,sdHash} from '../src/source-development-runtime.mjs';
import {sha256Hex,stableUuid} from '../src/domain.mjs';

function fixture(){
 const sdk=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(sdk.container),jobId=stableUuid('synthetic-sdk-result-artifact-order'),prefix=sourceDevelopmentBlobPaths(jobId).output;
 const nativeRequest={runtime:{synthetic:true},inputs:{synthetic:true},sourceUseDispatch:{synthetic:true}},nativeRequestSha256=sdHash(nativeRequest),admissionBytes=Buffer.from('{}'),admission={reservationId:'synthetic',reservationFingerprint:'synthetic',maximumNanoUsd:1,dispatchEvidenceSha256:sdHash('synthetic')};
 const binding={jobId,nativeRequest,nativeRequestSha256};
 const artifacts=Array.from({length:26},(_,i)=>{
  const path=i===24?'semantic-output/lyrics.txt':i===25?'semantic-output/new-only.i32':i===23?'semantic-preflight/preflight.json':`semantic-input/synthetic-${i}.txt`;
  const bytes=i===24?Buffer.alloc(0):Buffer.from('Synthetic bytes '+i);sdk.objects.set(prefix+path,bytes);
  const descriptor={path,byteCount:bytes.length,sha256:sha256Hex(bytes),readbackVerified:true};return {...descriptor,parts:[{...descriptor,offsetBytes:0}]};
 });
 const receipt={schemaVersion:'serviceroad.source-developed.receipt.v1',status:'completed',operation:'source_developed_recording',qualification:'experimental_unqualified',
  binding:{jobId,operation:'source_developed_recording',requestSha256:nativeRequestSha256,admissionSha256:sha256Hex(admissionBytes),sourceUseDispatchSha256:sdHash(nativeRequest.sourceUseDispatch)},
  runtime:nativeRequest.runtime,inputs:nativeRequest.inputs,sourceUseDispatchSha256:sdHash(nativeRequest.sourceUseDispatch),admission:{...admission,settledCostKnown:false},
  sourceCodesInDecodedOutput:0,originalsUnchanged:true,separateRecording:true,musicQualified:false,ownerAccepted:false,exactRhythmQualified:false,genreOrMotifSuccessClaim:false,artifacts};
 const observation={terminalEvidence:{status:'Succeeded'},admission,admissionBytes};
 const verify=()=>verifySourceDevelopmentResult({binding,observation:{...observation,receiptBytes:Buffer.from(JSON.stringify(receipt))},progressionMap:{},readArtifact:async(id,path,bound)=>{assert.equal(id,jobId);return store.read(prefix+path,bound);}});
 return {sdk,receipt,prefix,verify};
}

test('ordered result publication verification passes a real empty lyrics body then retains the next strict native guard',async()=>{
 const f=fixture();await assert.rejects(f.verify(),/Pre-AR encoding durability checkpoint is missing/);
 assert.equal(f.sdk.downloads.length,26);assert.equal(f.sdk.downloads[24].name,f.prefix+'semantic-output/lyrics.txt');assert.equal(f.sdk.downloads[24].range,null);
 assert.equal(f.sdk.downloads[25].name,f.prefix+'semantic-output/new-only.i32');assert.equal(f.sdk.requests.length,0);
});
for(const [label,change,expected] of [
 ['missing empty object',f=>f.sdk.objects.delete(f.prefix+'semantic-output/lyrics.txt'),/body hash\/size readback failed/],
 ['nonempty replacement',f=>f.sdk.objects.set(f.prefix+'semantic-output/lyrics.txt',Buffer.from('x')),/exceeds its declared bound/],
 ['wrong empty-part hash',f=>f.receipt.artifacts[24].parts[0].sha256='f'.repeat(64),/body hash\/size readback failed/],
 ['wrong aggregate empty hash',f=>f.receipt.artifacts[24].sha256='f'.repeat(64),/Complete native artifact differs/],
 ['changed ordered offset',f=>f.receipt.artifacts[24].parts[0].offsetBytes=1,/physical part order or path differs/],
 ['false readback claim',f=>f.receipt.artifacts[24].parts[0].readbackVerified=false,/physical part order or path differs/],
 ['foreign checkpoint origin',f=>f.receipt.artifacts[24].parts[0].storageJobId=stableUuid('foreign'),/unadmitted Job/],
 ['forged declared total',f=>f.receipt.artifacts[24].byteCount=1,/Complete native artifact differs/],
 ['negative declared size',f=>f.receipt.artifacts[24].byteCount=-1,/descriptor is invalid/]
])test(`ordered empty-artifact verification rejects ${label} without reading later output`,async()=>{
 const f=fixture();change(f);await assert.rejects(f.verify(),expected);assert.ok(f.sdk.downloads.length<=25);assert.equal(f.sdk.requests.length,0);
});
