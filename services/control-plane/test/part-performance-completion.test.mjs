import test from 'node:test';
import assert from 'node:assert/strict';
import {completePartPerformance,completeRecoveredPartPerformance} from '../src/part-performance-repository.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const songId='11111111-1111-4111-8111-111111111111',revisionId='22222222-2222-4222-8222-222222222222',audioId='33333333-3333-4333-8333-333333333333',receiptId='44444444-4444-4444-8444-444444444444';
function fixture(){
 const root={songId,revisionId,songEndFrame:96000,documentSha256:'a'.repeat(64)};
 const job={sourceRoot:root,schedule:{sampleRateHz:48000,outputFrames:96000,commandsSha256:'b'.repeat(64)},librarySha256:'c'.repeat(64),instrumentSha256:'d'.repeat(64),adapterSha256:'e'.repeat(64),compilerSha256:'f'.repeat(64),sampleManifestSha256:'9'.repeat(64)};
 const manifest={sourceRoot:root,endingPolicy:'exact_length_truncate_v1',jobSha256:sha256Hex(stableJson(job)),partId:'guitar',artifactKey:'0'.repeat(64)};
 const claim={id:songId,attemptId:audioId,leaseToken:revisionId,workerLease:{workerId:'worker',leaseToken:receiptId},manifest,job};
 const receipt={...job,sampleManifest:{sha256:job.sampleManifestSha256},partPerformanceId:claim.id,attemptId:claim.attemptId,artifactKey:manifest.artifactKey,commandsSha256:job.schedule.commandsSha256,sha256:'1'.repeat(64),sampleRateHz:48000,sampleCount:96000,channels:2};delete receipt.schedule;
 const result={audioAssetId:audioId,receiptAssetId:receiptId,sampleRateHz:48000,sampleCount:96000,channels:2,sha256:receipt.sha256,receipt};
 const state={workerLive:true,jobStatus:'running',leaseInputs:[],jobEligible:true,attemptEligible:true,committed:false,rolledBack:false,writes:[],queries:[]};
 class Transaction{async begin(level){assert.equal(level,'serializable');}async commit(){state.committed=true;}async rollback(){state.rolledBack=true;state.writes=[];}}
 class Request{
  values={};input(name,type,value){this.values[name]=value;return this;}
  async query(statement){
   state.queries.push(statement);
   if(statement.includes('FROM dbo.WorkerLeases')){state.leaseInputs.push(this.values);return {recordset:state.workerLive?[{found:1}]:[]};}
   if(statement.startsWith('SELECT * FROM dbo.SongPartPerformances'))return {recordset:state.jobEligible?[{PartPerformanceId:claim.id,Status:state.jobStatus,ArtifactKey:manifest.artifactKey,AudioAssetId:audioId,ReceiptAssetId:receiptId,SongId:songId,PartId:'guitar',ManifestJson:JSON.stringify(manifest),JobJson:JSON.stringify(job)}]:[]};
   if(statement.startsWith('SELECT ArtifactJournalJson'))return {recordset:state.attemptEligible?[{ArtifactJournalJson:JSON.stringify({audioAssetId:audioId,receiptAssetId:receiptId,artifactKey:manifest.artifactKey,decoded:{sha256:result.sha256},sourceRoot:root})}]:[]};
   if(statement.startsWith('SELECT AssetId,Sha256'))return {recordset:[{AssetId:audioId,Sha256:result.sha256,ContentType:'audio/wav'},{AssetId:receiptId,Sha256:sha256Hex(stableJson(receipt)),ContentType:'application/json'}]};
   state.writes.push(statement);
   if(statement.startsWith('UPDATE dbo.SongPartPerformances'))return {recordset:[{PartPerformanceId:claim.id,SongId:songId,PlanRevisionId:revisionId,PartId:'guitar',Status:'completed',ArtifactKey:manifest.artifactKey,AudioAssetId:audioId,ReceiptAssetId:receiptId}]};
   return {recordset:[]};
  }
 }
 const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'uuid',NVarChar:()=>'',Int:'int',BigInt:'bigint',MAX:'max'};
 return {state,claim,result,options:{database:fn=>fn({}),Sql}};
}
test('expired worker or cancelled job cannot publish Song assets',async()=>{
 for(const flag of ['workerLive','jobEligible']){
  const f=fixture();f.state[flag]=false;await assert.rejects(completePartPerformance(f.claim,f.result,f.options),e=>['performance_lease_lost','performance_job_ineligible'].includes(e.code));
  assert.deepEqual(f.state.writes,[]);assert.equal(f.state.committed,false);assert.equal(f.state.rolledBack,true);
 }
});
test('completed historical root registers its audio/receipt without editing the current Song',async()=>{
 const f=fixture();const done=await completePartPerformance(f.claim,f.result,f.options);
 assert.equal(done.status,'completed');assert.equal(done.revisionId,revisionId);assert.equal(f.state.committed,true);
 assert.equal(f.state.writes.filter(s=>s.includes('INSERT dbo.SongAssets')).length,2);
 assert.equal(f.state.writes.filter(s=>s.includes('INSERT dbo.AssetDerivations')).length,2);
 assert.ok(f.state.queries.every(s=>!s.includes('UPDATE dbo.SongPlans')&&!s.includes('INSERT dbo.PlanRevisions')));
});
test('wrong receipt lineage rejects before SQL or publication',async()=>{
 const f=fixture();f.result.receipt={...f.result.receipt,sourceRoot:{...f.result.receipt.sourceRoot,revisionId:songId}};
 await assert.rejects(completePartPerformance(f.claim,f.result,f.options),e=>e.code==='performance_receipt_mismatch');assert.deepEqual(f.state.queries,[]);
});

test('missing uploaded attempt and mismatched sample set cannot publish',async()=>{
 let f=fixture();f.state.attemptEligible=false;await assert.rejects(completePartPerformance(f.claim,f.result,f.options),e=>e.code==='performance_attempt_ineligible');assert.deepEqual(f.state.writes,[]);
 f=fixture();f.result.receipt.sampleManifest.sha256='8'.repeat(64);await assert.rejects(completePartPerformance(f.claim,f.result,f.options),e=>e.code==='performance_receipt_mismatch');assert.deepEqual(f.state.queries,[]);
});


test('recovery publication uses fresh global lease while retaining original attempt identity',async()=>{
 const f=fixture();f.state.jobStatus='interrupted';const lease={workerId:'new-worker',leaseToken:audioId};
 const done=await completeRecoveredPartPerformance(f.claim,f.result,lease,f.options);assert.equal(done.status,'completed');
 assert.equal(f.state.leaseInputs[0].worker,'new-worker');assert.equal(f.state.leaseInputs[0].token,audioId);
 assert.ok(f.state.queries.some(s=>s.includes("Status IN ('interrupted','failed','completed')")));
 assert.ok(f.state.queries.every(s=>!s.includes('UPDATE dbo.SongPlans')&&!s.includes('INSERT dbo.PlanRevisions')));
});
test('lost recovery acknowledgement returns completed result without duplicate links',async()=>{
 const f=fixture();f.state.jobStatus='completed';await completeRecoveredPartPerformance(f.claim,f.result,{workerId:'new-worker',leaseToken:audioId},f.options);
 assert.deepEqual(f.state.writes,[]);assert.equal(f.state.committed,true);
});
test('cancelled recovery and expired recovery lease cannot publish',async()=>{
 for(const flag of ['workerLive','jobEligible']){const f=fixture();f.state[flag]=false;await assert.rejects(completeRecoveredPartPerformance(f.claim,f.result,{workerId:'new-worker',leaseToken:audioId},f.options));assert.deepEqual(f.state.writes,[]);assert.equal(f.state.rolledBack,true);}
});
test('ordinary completion cannot opt into the recovery eligibility lane',async()=>{
 const f=fixture();await completePartPerformance(f.claim,f.result,{...f.options,recoveryLease:{workerId:'new-worker',leaseToken:audioId}});
 assert.equal(f.state.leaseInputs[0].worker,'worker');assert.ok(f.state.queries.some(s=>s.includes("AND Status='running'")));assert.ok(!f.state.queries.some(s=>s.includes("Status IN ('interrupted','failed','completed')")));
});

test('missing ending authority and injected extent reject before SQL publication',async()=>{for(const change of [f=>delete f.claim.manifest.endingPolicy,f=>{f.claim.manifest.audioExtent={tailFrames:1};}]){const f=fixture();change(f);await assert.rejects(completePartPerformance(f.claim,f.result,f.options),e=>e.code==='performance_audio_extent_changed');assert.deepEqual(f.state.queries,[]);}});
