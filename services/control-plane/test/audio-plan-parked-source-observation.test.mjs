import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { inspectAudioPlanParkedSourceStep, observeAudioPlanParkedSourceStep } from '../src/audio-plan-parked-source-observation.mjs';
const hash = x => sha256Hex(stableJson(x)), id = x => stableUuid(x);
import { fixture } from './helpers/audio-plan-parked-source-fixture.mjs';
function rehash(f) {
  f.prior.completionSha256=hash(f.prior.completion);
  for(const key of ['sources','sourceListening','sourceListeningGate','sourceListeningSelection','sourcePreparation'])f.music[key+'Sha256']=hash(f.music[key]);
  f.record.immutableSha256=hash(f.record.immutable);
}
function boundary(f,overrides={}){return {...f,readRecord:async()=>f.record,readRecords:async()=>f.records,isLocallyActive:()=>false,readSourceAttempt:async()=>f.attempt,...overrides};}

test('exact parked source completion corrects only a copied active step, never stored bytes or authority',async()=>{
  const f=fixture(),before=stableJson(f),proof=inspectAudioPlanParkedSourceStep(f);assert.ok(proof);
  const result=await observeAudioPlanParkedSourceStep(boundary(f));assert.deepEqual(result.proof,proof);
  assert.deepEqual(result.state,{...f.state,steps:[{...f.state.steps[0],status:'blocked'}]});
  assert.notEqual(result.state,f.state);assert.notEqual(result.state.steps[0],f.state.steps[0]);assert.equal(stableJson(f),before);
});

test('wrong source, range, reference, revision, execution and missing terminal or slot evidence fail closed',()=>{
  const changes=[f=>f.attempt.identity.songId=id('other'),f=>f.attempt.identity.requestId=id('other'),f=>f.attempt.identity.baseRevisionId=id('other'),
    f=>f.attempt.identity.refId=id('other'),f=>f.attempt.identity.referenceSha256='e'.repeat(64),f=>f.attempt.identity.sourceSha256='e'.repeat(64),
    f=>f.attempt.identity.selection.endSample++,f=>f.attempt.identity.options.transport='http',f=>f.attempt.status='running',f=>delete f.attempt.result,
    f=>f.attempt.execution.id+='/other',f=>f.attempt.execution.name='other',f=>f.attempt.execution.status='Running',f=>f.attempt.execution.status='Unknown',
    f=>f.attempt.execution.terminalVerified=false,f=>f.attempt.execution.workerTerminalRecorded=false,f=>f.attempt.execution.observationPending=true,
    f=>f.attempt.slotReleased=false,f=>f.attempt.slotReconciled=false,f=>f.attempt.terminalReconciled=false,f=>f.attempt.slotReconciliationPending=true,
    f=>f.prep.requestId=id('wrong'),f=>f.prep.actionId=id('wrong'),f=>f.prep.preparationId=id('wrong'),f=>f.prep.baseRevisionId=id('wrong'),
    f=>f.prep.source.endSample++,f=>f.prep.execution.id='/different/executions/exact-one',f=>f.prep.attachment.beforeRevisionId=id('wrong')];
  changes.forEach((change,i)=>{const f=fixture();change(f);rehash(f);assert.equal(inspectAudioPlanParkedSourceStep(f),null,`mutation ${i}`);});
});

test('all workers, successors, unresolved requests, outputs and other parked epochs remain guarded',()=>{
  const changes=[f=>f.locallyActive=true,f=>f.ownerSubject='other',f=>f.state.canContinue=true,f=>f.continuation={status:'pending'},f=>f.record.workerLease={},
    f=>f.record.pendingPublication={},f=>f.record.steps.reinterpret.action={id:id('child')},f=>f.record.steps.reinterpret.output={},f=>f.state.childExecution={},
    f=>f.state.transcriptionObservation={status:'running'},f=>f.state.sourceSoundReview={},f=>f.state.steps[0].actionId=id('child'),f=>f.music.preparedMaterial={},
    f=>f.music.sourceListeningGate.entries[0].status='running',f=>f.prior.status='outcome_unknown',f=>f.record.attemptHistory=[{status:'running'}],
    f=>f.prior.completion.evidence.outcome='unknown',f=>f.prior.completion.evidence.completedAt='2026-10-21T00:59:00.000Z',
    f=>f.prior.completion.evidence.completedAt=new Date('2026-10-21T00:46:00.000Z'),f=>f.records.pop(),
    f=>f.records[1].context.conversationAudioOutcome.outcomeEpoch=id('other'),f=>f.records[1].createdAt=new Date(NaN),
    f=>f.records[1].createdAt=new Date(Date.parse(f.record.updatedAt)-1),f=>f.records[0].createdAt=new Date(f.records[1].createdAt.getTime()+1),
    f=>f.records.push({...f.records[0],id:id('resume'),context:{requestMessageId:f.action.requestMessageId,conversationAudioResume:{actionId:f.action.id}}}),
    f=>f.records.push({...f.records[0],id:id('wake'),context:{requestMessageId:f.action.requestMessageId,conversationAudioObservation:{actionId:f.action.id,ownerOutcomeEpoch:f.records[0].id,wake:true}}})];
  changes.forEach((change,i)=>{const f=fixture();change(f);rehash(f);assert.equal(inspectAudioPlanParkedSourceStep(f),null,`mutation ${i}`);});
});

test('async projection rereads SQL and parent, rejects local activity and failures, and never invokes observation for unrelated states',async()=>{
  for(const changed of ['sql','parent','active','readError','attemptError']){
    const f=fixture();let reads=0,activeCalls=0;
    const opts=boundary(f,{readRecord:async()=>{if(changed==='readError')throw Error('read failed');return ++reads===2&&changed==='parent'?{...f.record,changed:true}:f.record;},
      readRecords:async()=>changed==='sql'?[...f.records,{...f.records[0],id:id('new resume'),context:{requestMessageId:f.action.requestMessageId,conversationAudioResume:{actionId:f.action.id}}}]:f.records,
      isLocallyActive:()=>changed==='active'&&++activeCalls>1,readSourceAttempt:async()=>{if(changed==='attemptError')throw Error('read failed');return f.attempt;}});
    assert.equal(await observeAudioPlanParkedSourceStep(opts),null,changed);
  }
  const f=fixture();f.state.error.code='unrelated';assert.equal(await observeAudioPlanParkedSourceStep(boundary(f,{readRecord:()=>{throw Error('must not read');}})),null);
});


test('canonical transcription integer strings bind numeric preparation coordinates exactly',()=>{
  const f=fixture();assert.equal(typeof f.attempt.identity.selection.startSample,'string');assert.equal(typeof f.prep.source.startSample,'number');
  assert.ok(inspectAudioPlanParkedSourceStep(f));
  for(const value of ['816001','815999',' 816000','816000 ','0816000','8.16e5','816000.0','816000.1','+816000','-816000','NaN','Infinity','',null,undefined,816000,{},[]]){
    const g=fixture();g.attempt.identity.selection.startSample=value;assert.equal(inspectAudioPlanParkedSourceStep(g),null,`noncanonical or changed bound ${String(value)}`);
  }
  for(const bound of [0.5,-1,Number.MAX_SAFE_INTEGER+1,NaN,Infinity]){
    const g=fixture();g.prep.source.startSample=bound;g.attempt.identity.selection.startSample=String(bound);
    const selection=g.music.sourceListeningSelection;delete selection.selectionSha256;selection.selectionSha256=hash(selection);
    g.prep.requestId=id(`conversation-source-transcription:v1:${g.prep.preparationId}:${hash(g.prep.source)}`);g.attempt.identity.requestId=g.prep.requestId;
    rehash(g);assert.equal(inspectAudioPlanParkedSourceStep(g),null,`unsafe preparation bound ${bound}`);
  }
  for(const rate of ['48000',48001,0,48000.5]){const g=fixture();g.attempt.identity.selection.sampleRateHz=rate;assert.equal(inspectAudioPlanParkedSourceStep(g),null);}
});
