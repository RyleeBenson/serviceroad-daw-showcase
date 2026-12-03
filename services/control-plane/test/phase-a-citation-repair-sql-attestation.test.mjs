import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {citationRecoveryFixture,envelope,evidence} from './helpers/citation-repair-recovery-fixture.mjs';
import {selectCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {buildCompositionPlanConformanceCitationRepairReport} from '../src/composition-plan-conformance-citation-repair.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const hash=value=>sha256Hex(stableJson(value));

// Exercise the unchanged private SQL attestation function in isolation, without
// adding a production export. This is a synthetic SQL-boundary test, not a live
// SQL check or proof of the complete public held-draft import workflow.
const repositoryUrl=new URL('../src/phase-a-repository.mjs',import.meta.url);
const repositorySource=(await readFile(repositoryUrl,'utf8'))
  .replace(/'(\.{1,2}\/[^']+\.mjs)'/g,(_match,path)=>`'${new URL(path,repositoryUrl)}'`);
const {attestPlanConformance}=await import('data:text/javascript;base64,'+
  Buffer.from(repositorySource+'\nexport {attestPlanConformance};\n').toString('base64'));

function fixture(){
  const f=citationRecoveryFixture();
  f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});
  const state=f.run.state,decision=state.citationRepairRecoveryMode,request=decision.repairRequest;
  const value={
    ...Object.fromEntries(Object.keys(request.schema.properties).filter(key=>key!=='additions').map(key=>[key,request.input[key]])),
    additions:request.input.missingPassingCoverage.map(item=>({requirementId:item.requirementId,addEventIds:['ending:entry']}))
  };
  const started=envelope(f.run.id,decision.recoveryAttemptId,'started',{
    input:request.input,instructions:request.instructions,leaseToken:f.run.leaseToken
  });
  const completed=envelope(f.run.id,decision.recoveryAttemptId,'completed',{output:value,evidence:evidence(request,value)});
  state.attempts.push({id:decision.recoveryAttemptId,stage:decision.stage,attempt:0,status:'completed',
    citationRepairRecoveryDecisionId:decision.id,completedAt:completed.payload.evidence.completedAt,
    outputSha256:hash(value),evidenceDurablyReconciled:true});
  state.requiresPlanConformance=true;
  state.planConformance={...buildCompositionPlanConformanceCitationRepairReport({
    request:decision.sourceRequest,planDocument:state.planDocument,composition:state.composition,
    sourceValue:f.sourceReceipt.payload.output,sourceEvidence:f.sourceReceipt.payload.evidence,
    repairRequest:request,repairValue:value,repairEvidence:completed.payload.evidence
  }),providerAttemptId:decision.sourceAttemptId,citationRepairAttemptId:decision.recoveryAttemptId};
  const sourceStartedReceipt=envelope(f.run.id,decision.sourceAttemptId,'started',{input:decision.sourceRequest.input,instructions:decision.sourceRequest.instructions,leaseToken:f.run.leaseToken});
  const receipts=[sourceStartedReceipt,f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt,started,completed];
  const rows=receipts.map(receipt=>({AttemptEventId:crypto.randomUUID(),AttemptId:receipt.attemptId,
    Stage:state.attempts.find(attempt=>attempt.id===receipt.attemptId).stage,AttemptNumber:0,
    EventType:receipt.eventType,PayloadJson:stableJson(receipt.payload)}));
  const repairRows=rows.filter(row=>row.AttemptId===decision.recoveryAttemptId);
  state.attempts.at(-1).evidenceRef={store:'composition-provider-evidence',runId:f.run.id,attemptId:decision.recoveryAttemptId,
    localEvents:[started,completed].map(receipt=>({eventType:receipt.eventType,payloadSha256:receipt.payloadSha256})),
    providerAttemptEventIds:repairRows.map(row=>row.AttemptEventId)};
  return {...f,rows,decision};
}

async function attest(f){
  class Request{
    values={};
    input(name,_type,value){this.values[name]=value;return this;}
    async query(statement){
      assert.equal(this.values.song,f.run.songId);
      assert.equal(this.values.run,f.run.id);
      assert.match(statement,/WITH\(UPDLOCK,HOLDLOCK\)/);
      if(statement.startsWith('SELECT PayloadJson,Stage')){
        return {recordset:f.rows.filter(row=>row.AttemptId===this.values.attempt&&row.EventType==='completed')};
      }
      assert.match(statement,/AttemptId IN \(@source,@failed,@repair\)/);
      const ids=[this.values.source,this.values.failed,this.values.repair];
      return {recordset:f.rows.filter(row=>ids.includes(row.AttemptId))};
    }
  }
  return attestPlanConformance({},f.run.songId,f.run.id,f.run.state,{Request,UniqueIdentifier:'uuid'},
    {expectedStatus:'review_required',reviewId:f.run.reviewId});
}

test('SQL authenticates an exact V2 negative report without changing its assessment or score',async()=>{
  const f=fixture(),before=stableJson(f.run.state);
  await attest(f);
  assert.equal(stableJson(f.run.state),before);
  assert.equal(f.run.state.planConformance.status,'review_required');
  assert.deepEqual(f.run.state.planConformance.assessment.issues,f.value.issues);
});

for(const [label,attemptKey,eventType] of [
  ['source completion','sourceAttemptId','completed'],
  ['legacy start','failedRepairAttemptId','started'],
  ['legacy failure','failedRepairAttemptId','failed'],
  ['V2 start','recoveryAttemptId','started'],
  ['V2 completion','recoveryAttemptId','completed']
]){
  test(`SQL rejects a missing ${label}`,async()=>{
    const f=fixture();
    f.rows=f.rows.filter(row=>row.AttemptId!==f.decision[attemptKey]||row.EventType!==eventType);
    await assert.rejects(attest(f));
  });
}

for(const [label,attemptKey,eventTypes] of [
  ['source','sourceAttemptId',['failed','outcome_unknown','validation_failed']],
  ['legacy','failedRepairAttemptId',['completed','outcome_unknown','validation_failed']],
  ['V2','recoveryAttemptId',['failed','outcome_unknown','validation_failed']]
]){
  for(const eventType of eventTypes){
    test(`SQL rejects a contradictory ${label} ${eventType} receipt`,async()=>{
      const f=fixture(),attemptId=f.decision[attemptKey];
      f.rows.push({AttemptEventId:crypto.randomUUID(),AttemptId:attemptId,
        Stage:f.run.state.attempts.find(attempt=>attempt.id===attemptId).stage,AttemptNumber:0,
        EventType:eventType,PayloadJson:'{}'});
      await assert.rejects(attest(f));
    });
  }
}

for(const [label,mutate] of [
  ['SQL attempt number',f=>{f.rows.find(row=>row.AttemptId===f.decision.recoveryAttemptId).AttemptNumber=77;}],
  ['SQL stage',f=>{f.rows.find(row=>row.AttemptId===f.decision.recoveryAttemptId).Stage='shared_palette';}],
  ['V2 started instructions',f=>{const row=f.rows.find(row=>row.AttemptId===f.decision.recoveryAttemptId&&row.EventType==='started');
    row.PayloadJson=stableJson({...JSON.parse(row.PayloadJson),instructions:'Changed request'});}],
  ['retained V2 output hash',f=>{f.run.state.attempts.at(-1).outputSha256='0'.repeat(64);}],
  ['retained V2 output',f=>{f.run.state.attempts.at(-1).output={changed:true};}],
  ['retained V2 receipt digest',f=>{f.run.state.attempts.at(-1).evidenceRef.localEvents[1].payloadSha256='0'.repeat(64);}],
  ['retained V2 missing rejection proof',f=>{f.run.state.attempts.at(-1).evidenceRef.localEvents.push({eventType:'validation_failed',payloadSha256:'0'.repeat(64)});}],
  ['retained V2 decision identity',f=>{f.run.state.attempts.at(-1).citationRepairRecoveryDecisionId=crypto.randomUUID();}]
]){
  test(`SQL rejects changed ${label}`,async()=>{
    const f=fixture();mutate(f);await assert.rejects(attest(f));
  });
}

test('SQL rejects missing original assessment start authority',async()=>{const f=fixture();f.rows=f.rows.filter(row=>!(row.AttemptId===f.decision.sourceAttemptId&&row.EventType==='started'));await assert.rejects(attest(f),error=>error.code==='composition_citation_recovery_unavailable');});

for(const sqlPresent of [true,false])test(`retained legacy failure rehash cannot replace original SQL authority (row present: ${sqlPresent})`,async()=>{
 const f=fixture();for(const d of [f.run.state.citationRepairRecoveryMode,...f.run.state.citationRepairRecoveryDecisions]){d.failedReceipt.payload.evidence.completedAt='2026-10-08T07:01:07.000Z';d.failedReceipt.payloadSha256=hash(d.failedReceipt.payload);const {decisionSha256,...core}=d;d.decisionSha256=hash(core);}
 if(!sqlPresent)f.rows=f.rows.filter(row=>row.AttemptId!==f.decision.failedRepairAttemptId||row.EventType!=='failed');
 await assert.rejects(attest(f),error=>error.code==='composition_citation_recovery_unavailable');
});
