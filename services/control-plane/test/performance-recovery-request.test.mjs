import test from'node:test';import assert from'node:assert/strict';
import{requestPartPerformanceRecovery,checkpointRecoveredPartPerformance,listRecoverablePartPerformances,markPartRecoveryRequestProcessed}from'../src/part-performance-repository.mjs';
import{stableUuid}from'../src/domain.mjs';
const id=n=>stableUuid('durable-recovery:'+n);
function fixture(){
 const state={journal:{verifiedReceipt:{retained:true}},requests:0,queries:[],status:'interrupted'};let tail=Promise.resolve();
 const claim={id:id('job'),attemptId:id('attempt'),leaseToken:id('job-token'),workerLease:{workerId:'old',leaseToken:id('old-lease')}};const lease={workerId:'new',leaseToken:id('new-lease')};
 class Transaction{async begin(){const prior=tail;tail=new Promise(r=>this.release=r);await prior;}async commit(){this.release();}async rollback(){this.release();}}
 class Request{values={};input(k,t,v){this.values[k]=v;return this;}async query(q){state.queries.push(q);const v=this.values;
  if(q.includes('FROM dbo.WorkerLeases'))return{recordset:[{found:1}]};
  if(q.startsWith('SELECT * FROM dbo.SongPartPerformances')){assert.equal(v.song,id('song'));assert.equal(v.id,id('job'));return{recordset:[{PartPerformanceId:id('job'),SongId:id('song'),Status:state.status,ArtifactKey:'a'.repeat(64)}]};}
  if(q.startsWith('SELECT TOP(1) AttemptId'))return{recordset:[{AttemptId:id('attempt'),ArtifactJournalJson:JSON.stringify(state.journal)}]};
  if(q.startsWith('SELECT 1 AS found FROM dbo.SongPartPerformances'))return{recordset:state.status==='cancelled'?[]:[{found:1}]};
  if(q.startsWith('SELECT TOP(20)'))return{recordset:[]};
  if(q.includes("'$.recoveryRequestId',@request")){state.journal.recoveryRequestId=v.request;state.requests++;return{recordset:[]};}
  if(q.includes("'$.recoveryProcessedRequestId',@request")){state.journal.recoveryProcessedRequestId=v.request;return{recordset:[]};}
  if(q.includes('SET ArtifactJournalJson=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@journal')){state.journal={...JSON.parse(v.journal),recoveryRequestId:state.journal.recoveryRequestId,recoveryProcessedRequestId:state.journal.recoveryProcessedRequestId};return{recordset:[{changed:1}]};}
  throw Error('Unexpected SQL: '+q);
 }}
 const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'uuid',NVarChar:()=>'',Bit:'bit',MAX:'max'};
 return{state,claim,lease,options:{database:run=>run({}),Sql}};
}
test('concurrent clicks coalesce one retained target request without creating render attempts',async()=>{
 const f=fixture();const result=await Promise.all([requestPartPerformanceRecovery(id('song'),id('job'),f.options),requestPartPerformanceRecovery(id('song'),id('job'),f.options)]);
 assert.equal(f.state.requests,1);assert.ok(result.every(r=>r.requested));assert.deepEqual(f.state.journal.verifiedReceipt,{retained:true});assert.ok(f.state.queries.every(q=>!q.includes('INSERT')));
});
test('new recovery request survives an older recovery checkpoint and completion marker',async()=>{
 const f=fixture();await requestPartPerformanceRecovery(id('song'),id('job'),f.options);f.claim.journal=structuredClone(f.state.journal);
 await markPartRecoveryRequestProcessed(f.claim,f.lease,f.options);await requestPartPerformanceRecovery(id('song'),id('job'),f.options);const latest=f.state.journal.recoveryRequestId;
 assert.notEqual(latest,f.claim.journal.recoveryRequestId);
 await checkpointRecoveredPartPerformance(f.claim,f.lease,{...f.claim.journal,audioAssetId:id('audio')},f.options);
 await markPartRecoveryRequestProcessed(f.claim,f.lease,f.options);
 assert.equal(f.state.journal.recoveryRequestId,latest);assert.notEqual(f.state.journal.recoveryProcessedRequestId,latest);assert.equal(f.state.journal.audioAssetId,id('audio'));
});
test('scan prioritizes unconsumed requests ahead of older arbitrary failed history',async()=>{
 const f=fixture();await listRecoverablePartPerformances(f.lease,{...f.options,requestedOnly:true});const q=f.state.queries.find(q=>q.startsWith('SELECT TOP(20)'));
 assert.match(q,/@requestedOnly=0 OR/);assert.match(q,/ORDER BY CASE WHEN .*recoveryRequestId.*recoveryProcessedRequestId.*THEN 0 ELSE 1 END/s);
});
test('cancelled jobs cannot request or checkpoint recovery',async()=>{
 const f=fixture();f.state.status='cancelled';await assert.rejects(requestPartPerformanceRecovery(id('song'),id('job'),f.options),e=>e.code==='performance_recovery_ineligible');
 await assert.rejects(checkpointRecoveredPartPerformance(f.claim,f.lease,{},f.options),e=>e.code==='performance_job_ineligible');assert.equal(f.state.requests,0);
});
