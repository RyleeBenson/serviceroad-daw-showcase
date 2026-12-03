import test from 'node:test';import assert from 'node:assert/strict';import{mkdtemp,rm,stat}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';import{Readable}from'node:stream';
import{recoverPartPerformance}from'../src/recover-part-performance.mjs';import{assetBlobName}from'../src/blob.mjs';import{sha256Hex,stableJson,stableUuid}from'../src/domain.mjs';
function fixture(){
 const id=n=>stableUuid('recovery-test:'+n),sourceRoot={songEndFrame:4,songId:id('song'),revisionId:id('revision'),documentSha256:'a'.repeat(64),compositionSha256:'b'.repeat(64)};
 const bytes=Buffer.alloc(76);bytes.write('RIFF');bytes.writeUInt32LE(68,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(3,20);bytes.writeUInt16LE(2,22);bytes.writeUInt32LE(48000,24);bytes.writeUInt32LE(384000,28);bytes.writeUInt16LE(8,32);bytes.writeUInt16LE(32,34);bytes.write('data',36);bytes.writeUInt32LE(32,40);for(let i=44;i<76;i+=4)bytes.writeFloatLE(.25,i);
 const decoded={sampleRateHz:48000,sampleCount:4,channels:2,sha256:sha256Hex(bytes),peak:.25,rms:.25};
 const job={sourceRoot,schedule:{sampleRateHz:48000,outputFrames:4,commandsSha256:'c'.repeat(64)},librarySha256:'d'.repeat(64),instrumentSha256:'e'.repeat(64),adapterSha256:'f'.repeat(64),compilerSha256:'0'.repeat(64),sampleManifestSha256:'1'.repeat(64)};
 const manifest={sourceRoot,endingPolicy:'exact_length_truncate_v1',artifactKey:'2'.repeat(64),jobSha256:sha256Hex(stableJson(job))};const lease={workerId:'new-worker',leaseToken:id('new-lease')};
 const claim={id:id('job'),attemptId:id('original-attempt'),workerLease:{workerId:'old-worker',leaseToken:id('old-lease')},leaseToken:id('job-token'),job,manifest};
 const receipt={...job,...decoded,commandsSha256:job.schedule.commandsSha256,sampleManifest:{sha256:job.sampleManifestSha256},partPerformanceId:claim.id,attemptId:claim.attemptId,artifactKey:manifest.artifactKey};delete receipt.schedule;
 const audio={id:id('audio'),sha256:decoded.sha256,byteCount:bytes.length,contentType:'audio/wav',blobName:assetBlobName(id('audio'),decoded.sha256)};
 claim.journal={schemaVersion:1,artifactKey:manifest.artifactKey,sourceRoot,attemptId:claim.attemptId,decoded,verifiedReceipt:receipt,receiptSha256:sha256Hex(stableJson(receipt)),audioUploadIntent:audio};
 const blobs=new Map([[audio.blobName,bytes]]),assets=new Map(),calls=[];let lastJournal;
 const dependencies={
  findAssetByHash:async hash=>assets.get(hash),
  downloadBlob:async name=>{calls.push('download');const b=blobs.get(name);if(!b)throw Object.assign(Error('not found'),{statusCode:404});return{contentLength:b.length,readableStreamBody:Readable.from([b])};},
  insertAssetRecord:async input=>{calls.push('insert');const old=assets.get(input.sha256);if(old)return{asset:old,inserted:false};assets.set(input.sha256,input);return{asset:input,inserted:true};},
  checkpoint:async(c,l,j)=>{assert.equal(c,claim);assert.equal(l,lease);lastJournal=structuredClone(j);calls.push('checkpoint');},
  persistReceipt:async({bytes,contentType},unused,hooks)=>{calls.push('uploadReceipt');const record={id:id('receipt'),sha256:sha256Hex(bytes),contentType,byteCount:bytes.length};record.blobName=assetBlobName(record.id,record.sha256);await hooks.beforeUpload(record);blobs.set(record.blobName,bytes);assets.set(record.sha256,record);return{asset:record};},
  complete:async(c,result,l)=>{assert.equal(l,lease);assert.equal(c.attemptId,id('original-attempt'));assert.equal(result.receipt.attemptId,c.attemptId);calls.push('complete');return{id:c.id,status:'completed'};},
  render:async()=>{throw Error('Recovery must never render');},deleteBlob:async()=>{throw Error('Recovery must never delete');}
 };
 return{claim,lease,dependencies,calls,blobs,assets,audio,bytes,receipt,get journal(){return lastJournal;}};
}
async function work(t){const dir=await mkdtemp(path.join(tmpdir(),'sampled-recovery-'));t.after(()=>rm(dir,{force:true,recursive:true}));return path.join(dir,'new-process');}
test('new worker recovers journaled audio after staging loss and reconstructs exact receipt',async t=>{
 const f=fixture();const result=await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies);
 assert.equal(result.state,'completed');assert.equal(f.calls.filter(x=>x==='complete').length,1);assert.equal(f.journal.receiptSha256,sha256Hex(stableJson(f.receipt)));assert.equal(f.journal.audioAssetId,f.audio.id);
});
test('canonical audio and receipt are read and verified without uploading or duplicating assets',async t=>{
 const f=fixture();f.assets.set(f.audio.sha256,f.audio);const b=Buffer.from(stableJson(f.receipt)),sha=sha256Hex(b),r={id:stableUuid('dedup-receipt'),sha256:sha,contentType:'application/json',byteCount:b.length,blobName:assetBlobName(stableUuid('dedup-receipt'),sha)};f.assets.set(sha,r);f.blobs.set(r.blobName,b);
 assert.equal((await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies)).state,'completed');assert.ok(!f.calls.includes('insert'));assert.ok(!f.calls.includes('uploadReceipt'));
});
test('unknown upload and absent native receipt remain unresolved without rerender',async t=>{
 for(const missing of ['audio','receipt']){const f=fixture();if(missing==='audio')f.blobs.clear();else delete f.claim.journal.verifiedReceipt;
  assert.equal((await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies)).state,'unresolved');assert.ok(!f.calls.includes('complete'));assert.ok(!f.calls.includes('insert'));assert.ok(!f.calls.includes('uploadReceipt'));
 }
});
test('foreign receipt is rejected before blob or database access',async t=>{
 const f=fixture();f.claim.journal.verifiedReceipt.attemptId=stableUuid('foreign');f.claim.journal.receiptSha256=sha256Hex(stableJson(f.claim.journal.verifiedReceipt));
 await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies),e=>e.code==='performance_receipt_mismatch');assert.deepEqual(f.calls,[]);
});
test('partial or corrupt committed audio cannot publish',async t=>{
 for(const corrupt of ['truncate','bytes']){const f=fixture();let b=Buffer.from(f.bytes);if(corrupt==='truncate')b=b.subarray(0,70);else b[60]^=1;f.blobs.set(f.audio.blobName,b);
  await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies));assert.ok(!f.calls.includes('insert'));assert.ok(!f.calls.includes('complete'));
 }
});
test('cancellation at the recovery fence prevents registration and publication',async t=>{
 const f=fixture();f.dependencies.checkpoint=async()=>{throw Object.assign(Error('owner cancelled'),{code:'performance_job_ineligible'});};
 await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies),/owner cancelled/);assert.ok(!f.calls.includes('insert'));assert.ok(!f.calls.includes('uploadReceipt'));assert.ok(!f.calls.includes('complete'));
});
test('journaled receipt upload with unknown outcome never becomes a different upload',async t=>{
 const f=fixture();const b=Buffer.from(stableJson(f.receipt)),sha=sha256Hex(b),id=stableUuid('pending-receipt');f.claim.journal.receiptUploadIntent={id,sha256:sha,byteCount:b.length,contentType:'application/json',blobName:assetBlobName(id,sha)};
 const result=await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies);assert.equal(result.reason,'receipt_upload_outcome_unconfirmed');assert.ok(!f.calls.includes('uploadReceipt'));assert.ok(!f.calls.includes('complete'));
});
test('authorization or transport errors are never treated as evidence of absent uploads',async t=>{
 const f=fixture();f.dependencies.downloadBlob=async()=>{throw Object.assign(Error('forbidden'),{statusCode:403});};await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies),/forbidden/);assert.ok(!f.calls.includes('insert'));assert.ok(!f.calls.includes('complete'));
});

test('SQL UUID letter casing does not change the original receipt bytes or attempt identity',async t=>{
 const f=fixture();f.claim.id=f.claim.id.toUpperCase();f.claim.attemptId=f.claim.attemptId.toUpperCase();const receiptSha=f.claim.journal.receiptSha256;
 f.dependencies.complete=async(c,result)=>{assert.equal(result.receipt.attemptId,c.attemptId.toLowerCase());assert.equal(sha256Hex(stableJson(result.receipt)),receiptSha);return{status:'completed'};};
 assert.equal((await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies)).state,'completed');
});


test('a stalled download has a bounded deadline and removes disposable staging',async t=>{
 const f=fixture(),workDir=await work(t);f.dependencies.downloadBlob=async()=>new Promise(()=>{});
 await assert.rejects(recoverPartPerformance({...f,workDir,timeoutMs:25},f.dependencies),e=>e.code==='performance_recovery_timeout');
 await assert.rejects(stat(workDir),e=>e.code==='ENOENT');assert.ok(!f.calls.includes('complete'));
});
test('a stalled receipt stream is aborted and never publishes',async t=>{
 const f=fixture(),workDir=await work(t);const original=f.dependencies.downloadBlob;
 const b=Buffer.from(stableJson(f.receipt)),sha=sha256Hex(b),id=stableUuid('stalled-receipt');const receiptAsset={id,sha256:sha,byteCount:b.length,contentType:'application/json',blobName:assetBlobName(id,sha)};f.assets.set(sha,receiptAsset);
 const stalled=new Readable({read(){}});f.dependencies.downloadBlob=async name=>name===receiptAsset.blobName?{contentLength:b.length,readableStreamBody:stalled}:original(name);
 await assert.rejects(recoverPartPerformance({...f,workDir,timeoutMs:40},f.dependencies),e=>e.code==='performance_recovery_timeout');
 assert.equal(stalled.destroyed,true);await assert.rejects(stat(workDir),e=>e.code==='ENOENT');assert.ok(!f.calls.includes('complete'));
});
test('a racing receipt deduplication is verified by bytes before publication',async t=>{
 const f=fixture();f.dependencies.persistReceipt=async({bytes,contentType})=>{
  const sha=sha256Hex(bytes),id=stableUuid('raced-receipt'),asset={id,sha256:sha,contentType,byteCount:bytes.length,blobName:assetBlobName(id,sha)};
  const corrupted=Buffer.from(bytes);corrupted[0]^=1;f.blobs.set(asset.blobName,corrupted);return{asset,inserted:false};
 };
 await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies),e=>e.code==='performance_asset_mismatch');assert.ok(!f.calls.includes('complete'));
});

test('lost asset insert acknowledgement reconciles its canonical hash without another insert',async t=>{
 const f=fixture();let inserts=0;f.dependencies.insertAssetRecord=async input=>{inserts++;f.assets.set(input.sha256,input);throw Error('insert acknowledgement lost');};
 assert.equal((await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies)).state,'completed');assert.equal(inserts,1);
});
test('lost publication acknowledgement reads back the same completed result without publishing twice',async t=>{
 const f=fixture();let publications=0,saved;
 f.dependencies.complete=async(c,result)=>{publications++;saved={id:c.id,status:'completed',artifactKey:c.manifest.artifactKey,audioAssetId:result.audioAssetId,receiptAssetId:result.receiptAssetId};throw Error('commit acknowledgement lost');};
 f.dependencies.readJob=async()=>saved;
 const result=await recoverPartPerformance({...f,workDir:await work(t)},f.dependencies);assert.equal(result.state,'completed');assert.equal(publications,1);
});

test('wrong declared length closes a stalled response body immediately',async t=>{
 const f=fixture(),body=new Readable({read(){}}),workDir=await work(t);
 f.dependencies.downloadBlob=async()=>({contentLength:f.bytes.length+1,readableStreamBody:body});
 await assert.rejects(recoverPartPerformance({...f,workDir},f.dependencies),e=>e.code==='performance_asset_mismatch');
 assert.equal(body.destroyed,true);await assert.rejects(stat(workDir),e=>e.code==='ENOENT');
});

test('missing ending authority and injected extent reject before recovery effects',async t=>{for(const change of [f=>delete f.claim.manifest.endingPolicy,f=>{f.claim.manifest.audioExtent={tailFrames:1};}]){const f=fixture();change(f);await assert.rejects(recoverPartPerformance({...f,workDir:await work(t)},f.dependencies),e=>e.code==='performance_audio_extent_changed');assert.deepEqual(f.calls,[]);}});
