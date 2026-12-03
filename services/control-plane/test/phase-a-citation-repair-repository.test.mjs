import test from 'node:test';
import assert from 'node:assert/strict';
import {claimCompositionRun} from '../src/phase-a-repository.mjs';
import {citationRecoveryFixture} from './helpers/citation-repair-recovery-fixture.mjs';
import {fakeSqlRunStateRow,fakeSqlStoredState} from './helpers/composition-run-state-sql.mjs';
import {stableJson} from '../src/domain.mjs';
function fixture(){
  const f=citationRecoveryFixture(),run=f.run;
  const state={run:{RunId:run.id,SongId:run.songId,ReviewId:run.reviewId,Status:run.status,LeaseToken:null,LeaseExpiresAt:null,ProposalId:null,CreatedAt:new Date(),UpdatedAt:new Date(),StateJson:stableJson(run.state)},revisionId:run.state.baseRevisionId,document:run.state.planDocument,updates:[],committed:false};
  const sourceStart={attemptId:f.selection.sourceAttemptId,eventType:'started',payload:{input:f.request.input,instructions:f.request.instructions,leaseToken:run.leaseToken}};
  state.providerEvents=[sourceStart,f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt].map(receipt=>{
    const attempt=run.state.attempts.find(item=>item.id===receipt.attemptId);
    return{AttemptId:receipt.attemptId,Stage:attempt.stage,AttemptNumber:attempt.attempt,EventType:receipt.eventType,PayloadJson:stableJson(receipt.payload)};
  });
  class Connection{async query(statement,inputs={}){
    if(statement==='SELECT AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (@source,@failed,@repair);'){
      assert.equal(inputs.song,run.songId);assert.equal(inputs.run,run.id);assert.equal(inputs.source,f.selection.sourceAttemptId);assert.equal(inputs.failed,f.selection.failedRepairAttemptId);
      assert.match(inputs.repair,/^[a-f0-9-]{36}$/);
      return{recordset:state.providerEvents.filter(row=>[inputs.source,inputs.failed,inputs.repair].includes(row.AttemptId))};
    }

    if(statement.startsWith('SELECT RunId,SongId,ReviewId'))return{recordset:[fakeSqlRunStateRow(state.run)]};
    if(statement.startsWith('SELECT p.PlanId'))return{recordset:[{PlanId:run.songId,SongId:run.songId,CurrentRevisionId:state.revisionId,DocumentJson:stableJson(state.document),VersionNumber:1,SchemaVersion:2,CreatedAt:new Date(),PlanCreatedAt:new Date(),PlanUpdatedAt:new Date(),RevisionCreatedAt:new Date(),Origin:'user_edit',ParentRevisionId:null}]};
    if(statement.startsWith('SELECT r.ReferenceId'))return{recordset:[]};
    if(statement.startsWith('SELECT * FROM dbo.MusicalPlanReviews'))return{recordset:[{ReviewId:run.reviewId,SongId:run.songId,PlanRevisionId:run.state.baseRevisionId,PlanSha256:run.state.planSha256,ReferenceSetSha256:run.state.referenceSetSha256,CreatedAt:new Date(),IsEngineeringDecision:true}]};
    if(statement.startsWith("UPDATE dbo.CompositionRuns SET Status='running'")){state.updates.push(inputs);state.run.StateJson=fakeSqlStoredState(inputs.stateGzip);return{recordset:[]};}
    throw Error(`Unexpected SQL: ${statement}`);
  }}
  class Transaction extends Connection{async begin(){}async commit(){state.committed=true;}async rollback(){state.rolledBack=true;}}
  class Request{constructor(connection){this.connection=connection;this.inputs={};}input(name,_type,value){this.inputs[name]=value;return this;}query(statement){return this.connection.query(statement,this.inputs);}}
  const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'},UniqueIdentifier:'uuid',VarBinary:n=>n,VarChar:n=>n,NVarChar:n=>n,DateTime2:n=>n,Int:'int',MAX:'max'};
  const options={Sql,database:operation=>operation(new Connection())};
  const input={songId:run.songId,id:run.id,resume:true,citationRepairOnly:true,recoveryStateSha256:f.selection.expectedStateSha256,baseRevisionId:run.state.baseRevisionId,reviewId:run.reviewId,citationRepairSelection:Object.fromEntries(Object.entries(f.selection).filter(([key])=>!['expectedStateSha256','baseRevisionId','reviewId'].includes(key)))};
  return{...f,state,options,input};
}
test('citation repair claim checks current approval and durably selects one request under the run lock',async()=>{
  const f=fixture(),claimed=await claimCompositionRun(f.input,f.options);
  assert.equal(claimed.status,'running');assert.equal(f.state.updates.length,1);assert.equal(f.state.committed,true);
  const saved=JSON.parse(f.state.run.StateJson);assert.equal(saved.citationRepairRecoveryMode.repairRequest.input.citationRepairPromptVersion,2);
  assert.deepEqual(saved.attempts,f.run.state.attempts);assert.deepEqual(saved.composition,f.run.state.composition);
  await assert.rejects(claimCompositionRun({...f.input,recoveryStateSha256:undefined},f.options));assert.equal(f.state.updates.length,1);
});
test('changed approval, stale state, and mixed recovery modes cannot claim citation repair',async()=>{
  for(const change of [f=>{f.state.revisionId=crypto.randomUUID();},f=>{f.state.document={...f.state.document,title:'changed'};},f=>{f.input.recoveryStateSha256='0'.repeat(64);},f=>{f.input.manualRecoveryOnly=false;},f=>{f.input.reviewCurrentOnly=true;},f=>{f.input.acknowledgeUnknownOutcome=true;}]){
    const f=fixture();change(f);await assert.rejects(claimCompositionRun(f.input,f.options));assert.equal(f.state.updates.length,0);
  }
});

test('citation claim rejects absent or mismatched immutable source receipts before any write',async()=>{
  for(const fault of ['source_start','source_completion','failed_receipt','stage','attempt_number','request']){
    const f=fixture();
    if(fault==='source_start')f.state.providerEvents=f.state.providerEvents.filter(r=>r.AttemptId!==f.selection.sourceAttemptId||r.EventType!=='started');
    if(fault==='source_completion')f.state.providerEvents=f.state.providerEvents.filter(r=>r.AttemptId!==f.selection.sourceAttemptId||r.EventType!=='completed');
    if(fault==='failed_receipt')f.state.providerEvents=f.state.providerEvents.filter(r=>r.EventType!=='failed');
    if(fault==='stage')f.state.providerEvents[0].Stage='other_stage';
    if(fault==='attempt_number')f.state.providerEvents[0].AttemptNumber=8;
    if(fault==='request'){const payload=JSON.parse(f.state.providerEvents[0].PayloadJson);payload.input.planSha256='0'.repeat(64);f.state.providerEvents[0].PayloadJson=stableJson(payload);}
    await assert.rejects(claimCompositionRun(f.input,f.options),undefined,fault);assert.equal(f.state.updates.length,0,fault);
  }
});
