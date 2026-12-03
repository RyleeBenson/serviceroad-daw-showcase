import test from 'node:test';
import {readFileSync} from 'node:fs';
// Exact output of retained October 9 preparePartPerformance; not a legacy-policy default.
const historicalPrepared=JSON.parse(readFileSync(new URL('./fixtures/historical-performance-oct09-prepared.json',import.meta.url),'utf8'));
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performClaimedPart} from '../src/perform-claimed-part.mjs';
import {stableJson,sha256Hex,stableUuid} from '../src/domain.mjs';
function fixture(workDir){
 const id=name=>stableUuid('performed-claim:'+name);
 const {job,manifest}=structuredClone(historicalPrepared),sourceRoot=job.sourceRoot;
 const claim={id:id('job'),attemptId:id('attempt'),job,manifest};
 const calls=[];
 const decoded={sampleRateHz:48000,sampleCount:job.schedule.outputFrames,channels:2,sha256:'d'.repeat(64),peak:0.2,rms:0.03};
 const dependencies={
  render:async()=>{calls.push('render');const outputPath=path.join(workDir,'part.wav');await writeFile(outputPath,Buffer.alloc(44));return {outputPath,decoded,receipt:{sourceRoot,commandsSha256:job.schedule.commandsSha256,...decoded,partPerformanceId:claim.id,attemptId:claim.attemptId,artifactKey:manifest.artifactKey,sampleManifest:{sha256:job.sampleManifestSha256},...Object.fromEntries(['librarySha256','instrumentSha256','adapterSha256','compilerSha256'].map(key=>[key,job[key]]))}};},
  checkpoint:async(c,stage)=>{assert.equal(c,claim);calls.push(stage);},
  persistAudio:async()=>{calls.push('audio');return {asset:{id:id('audio')}};},
  persistReceipt:async({bytes})=>{calls.push('receipt');const value=JSON.parse(bytes);assert.equal(value.partPerformanceId,claim.id);assert.deepEqual(value.sourceRoot,sourceRoot);return {asset:{id:id('receipt')}};},
  complete:async(c,result)=>{calls.push('complete');assert.equal(result.audioAssetId,id('audio'));return {id:c.id,status:'completed'};}
 };
 return {claim,calls,dependencies};
}
async function temporary(t){const dir=await mkdtemp(path.join(tmpdir(),'performed-claim-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
test('claimed part runs once then registers exact audio and per-job receipt',async t=>{
 const workDir=await temporary(t),f=fixture(workDir);
 const result=await performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies);assert.equal(result.status,'completed');
 assert.deepEqual(f.calls,['claimed','render','rendered','audio','audio_uploaded','receipt','receipt_uploaded','complete']);
 await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),e=>e.code==='EEXIST');assert.equal(f.calls.filter(c=>c==='render').length,1);
});
test('cancellation revokes upload/publication after rendering',async t=>{
 const workDir=await temporary(t),f=fixture(workDir),controller=new AbortController();
 f.dependencies.checkpoint=async(c,stage)=>{f.calls.push(stage);if(stage==='rendered')controller.abort();};
 await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir,signal:controller.signal},f.dependencies),e=>e.code==='performance_cancelled');
 assert.ok(!f.calls.includes('audio'));assert.ok(!f.calls.includes('complete'));assert.match(await readFile(path.join(workDir,'recovery.json'),'utf8'),/performance_cancelled/);
});
test('lost completion acknowledgement preserves uploaded identities without rerender',async t=>{
 const workDir=await temporary(t),f=fixture(workDir);f.dependencies.complete=async()=>{throw Error('completion acknowledgement lost');};
 await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),/acknowledgement lost/);
 const recovery=JSON.parse(await readFile(path.join(workDir,'recovery.json')));assert.ok(recovery.audioAssetId);assert.ok(recovery.receiptAssetId);assert.equal(recovery.artifactKey,f.claim.manifest.artifactKey);
 assert.equal(f.calls.filter(c=>c==='render').length,1);
});

test('legacy or inconsistent capacity cannot reach the native renderer',async t=>{
 for(const capacity of [undefined,{maxIsolatedLanes:1,usedIsolatedLanes:2}]){
  const workDir=await temporary(t),f=fixture(workDir);f.claim.manifest.resourceAdmission=capacity;
  await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),e=>['performer_resources_unqualified','performance_manifest_mismatch'].includes(e.code));assert.deepEqual(f.calls,[]);
 }
});

test('verified native receipt is durably checkpointed before any upload',async t=>{
 const workDir=await temporary(t),f=fixture(workDir);let saved;
 f.dependencies.checkpoint=async(c,stage,journal)=>{if(stage==='rendered')saved=structuredClone(journal);};
 f.dependencies.persistAudio=async()=>{
  assert.ok(saved.verifiedReceipt);
  assert.equal(saved.verifiedReceipt.attemptId,f.claim.attemptId);
  assert.equal(saved.receiptSha256,sha256Hex(stableJson(saved.verifiedReceipt)));
  assert.deepEqual(saved.verifiedReceipt.independentVerification,saved.decoded);
  throw Error('upload acknowledgement unknown');
 };
 await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),/acknowledgement unknown/);
 assert.ok(saved.verifiedReceipt.sha256);
 assert.ok(!f.calls.includes('receipt'));assert.ok(!f.calls.includes('complete'));
});

test('receipt checkpoint failure prevents starting either upload',async t=>{
 const workDir=await temporary(t),f=fixture(workDir);
 f.dependencies.checkpoint=async(c,stage)=>{if(stage==='rendered')throw Error('SQL acknowledgement unknown');};
 await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),/SQL acknowledgement unknown/);
 assert.ok(!f.calls.includes('audio'));assert.ok(!f.calls.includes('receipt'));
 const journal=JSON.parse(await readFile(path.join(workDir,'recovery.json')));
 assert.equal(journal.receiptSha256,sha256Hex(stableJson(journal.verifiedReceipt)));
});

test('completed WAV staging is released only after durable publication; small retry guards remain',async t=>{
 const workDir=await temporary(t),f=fixture(workDir);
 await performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies);
 await assert.rejects(readFile(path.join(workDir,'part.wav')),e=>e.code==='ENOENT');assert.ok(await readFile(path.join(workDir,'manifest.json')));
});

test('missing historical ending policy or ending frame is rejected before rendering or persistence',async t=>{
 for(const field of ['endingPolicy','songEndFrame']){
  const workDir=await temporary(t),f=fixture(workDir);
  if(field==='endingPolicy')delete f.claim.manifest.endingPolicy;
  else {delete f.claim.job.sourceRoot.songEndFrame;delete f.claim.manifest.sourceRoot.songEndFrame;f.claim.manifest.jobSha256=sha256Hex(stableJson(f.claim.job));}
  await assert.rejects(performClaimedPart({claim:f.claim,runtime:{},workDir},f.dependencies),e=>e.code==='performance_audio_extent_changed');assert.deepEqual(f.calls,[]);
 }
});
