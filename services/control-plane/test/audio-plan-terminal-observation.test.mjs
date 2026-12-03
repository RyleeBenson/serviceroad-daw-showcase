import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { inspectAudioPlanTerminalObservation, hasParkedTerminalAuthoringEpoch } from '../src/audio-plan-terminal-observation.mjs';
import { isCompleteComposerOutputLimit, musicalAttemptFailureStatus } from '../src/phase-a-terminal-outcome.mjs';
const hash = value => sha256Hex(stableJson(value));
import { fixture, ids, complete } from './helpers/audio-plan-terminal-observation-fixture.mjs';
function rebind(f) {
  f.attempt.failureSha256=hash(f.attempt.failure);
  f.record.actionSha256=hash(f.action);f.record.immutableSha256=hash(f.record.immutable);f.record.planSha256=hash(f.record.plan);
}

test('historical retained terminal projects exact identities without changing bytes, status, hold, or retry classification',()=>{
  const f=fixture(),before=stableJson(f.record), result=inspectAudioPlanTerminalObservation(f);
  assert.ok(result);
  assert.deepEqual(result,{version:'song-authoring-terminal-observation-v1',kind:'composer_output_limit_terminal',songId:f.action.songId,actionId:f.action.id,activeStepId:f.record.activeStepId,attemptId:f.attempt.attemptId,responseId:'resp_exact',requestSha256:f.attempt.requestSha256,recordSha256:hash(f.record),evidenceSha256:hash(f.evidence),outstandingExecution:false,observationOnly:true});
  assert.equal(stableJson(f.record),before);assert.equal(f.record.financialReservations.unknownHoldNanoUsd,'334200000');
  assert.equal(isCompleteComposerOutputLimit(f.evidence),false);
  assert.equal(musicalAttemptFailureStatus({code:'composer_incomplete',details:{evidence:f.evidence}}),'outcome_unknown');
});

test('missing, partial, contradictory, earlier or wrong-request terminal evidence remains guarded',()=>{
  const changes=[
    f=>delete f.attempt.failure, f=>f.evidence.terminalResponseComplete=false, f=>f.evidence.terminalFailureCode='another_failure',
    f=>f.evidence.status='completed', f=>f.evidence.outcome='unknown', f=>f.evidence.httpStatus=502,
    f=>f.evidence.incompleteDetails.reason='content_filter', f=>f.evidence.providerError={code:'rate_limit_exceeded'},
    f=>f.evidence.stream.terminalEventType='response.completed', f=>f.evidence.stream.responseId='resp_other',
    f=>delete f.evidence.stream.sha256, f=>f.evidence.stream.partialText='truncated', f=>f.evidence.stream.partialTruncated=false,
    f=>f.evidence.stream.errorEvents=[], f=>f.evidence.streamEventCount=250, f=>f.evidence.terminalSequenceNumber=249,
    f=>delete f.evidence.completedAt, f=>f.evidence.completedAt='2026-10-24T20:00:00.000Z',
    f=>f.evidence.transportError={code:'ECONNRESET'}, f=>f.evidence.responseRead={partial:true},
    f=>f.evidence.instructions='other request', f=>f.evidence.input={unrelated:true}, f=>f.evidence.requestSha256='b'.repeat(64),
    f=>f.evidence.responseFormat={type:'json_object'}, f=>f.evidence.requestCapacity.requestSha256='b'.repeat(64),
    f=>f.evidence.usage.output_tokens=1, f=>f.evidence.usage.total_tokens=1,
    f=>f.attempt.status='armed', f=>f.attempt.status='dispatched', f=>f.attempt.completion={value:'partial'},
    f=>f.attempt.attemptId=ids[4], f=>f.record.activeStepId='other_step', f=>f.music.stepId='other_step',
    f=>f.attempt.request.input.currentStep.id='other_step', f=>f.attempt.request.input.currentStep.operation.kind='different_operation', f=>f.attempt.request.input.occurrenceId='other_unit',
    f=>{delete f.music.attempts[f.stage];f.music.attempts['reinterpret:death_metal_alternative:4715bea2633d6ecc:planning']=f.attempt;},
    f=>f.attempt.failure.evidence=structuredClone(f.music.attempts.earlier.completion.evidence)
  ];
  for(let i=0;i<changes.length;i++){const f=fixture();changes[i](f);if(f.attempt.failure)rebind(f);assert.equal(inspectAudioPlanTerminalObservation(f),null,`mutation ${i}`);}
});

test('all concurrent workers, other uncertain attempts, continuations and pending outputs remain guarded',()=>{
  const changes=[
    f=>f.locallyActive=true, f=>delete f.locallyActive, f=>f.ownerSubject='other', f=>delete f.ownerSubject,
    f=>f.state.status='running', f=>f.state.canContinue=true, f=>f.state.output={id:'pending'}, f=>f.state.outputs=[{}], f=>f.state.childExecution={status:'running'},
    f=>f.continuation={status:'pending'}, f=>f.continuation={status:'unconfirmed'},
    f=>f.record.pendingPublication={}, f=>f.record.pendingKeep={}, f=>f.record.workerLease={}, f=>f.music.pendingPublication={}, f=>f.music.profileLease={status:'active'},
    f=>f.record.steps[f.record.activeStepId].action={id:ids[4]}, f=>f.record.steps[f.record.activeStepId].childActionId=ids[4],
    f=>f.record.steps[f.record.activeStepId].output={}, f=>f.music.preparedMaterial={}, f=>f.music.performanceRequest={},
    f=>f.record.sourceSoundPreviews=[{status:'running'}], f=>f.record.sourceSoundCandidates=[{status:'outcome_unknown'}],
    f=>f.music.sourcePreparation.status='pending', f=>delete f.music.sourceListeningGate, f=>f.music.sourceListeningGate.status='unknown', f=>f.music.sourceListeningGate.entries=[], f=>f.music.sourceListeningGate.entries[0].status='running',
    f=>f.music.attempts.earlier.status='outcome_unknown', f=>f.record.attempts.planning.status='dispatched',
    f=>f.music.attempts.earlier.completedAt='2026-10-24T22:00:00.000Z',
    f=>f.music.attempts.successor={status:'armed'}, f=>f.record.error.canContinue=true,
    f=>f.record.steps.other={status:'running'}, f=>f.record.error.code='transport_error'
  ];
  for(let i=0;i<changes.length;i++){const f=fixture();changes[i](f);rebind(f);assert.equal(inspectAudioPlanTerminalObservation(f),null,`mutation ${i}`);}
});

test('parked observation binds latest exact scheduler epoch, requester and completed response time',()=>{
  const changes=[
    f=>f.records=[], f=>f.records.pop(), f=>f.records[1].context.conversationAudioOutcome.outcomeEpoch=ids[4],
    f=>f.records[1].context.conversationAudioOutcome.actionId=ids[4], f=>f.records[1].context.requestMessageId=ids[4],
    f=>f.records[1].threadId=ids[3], f=>f.records[1].createdAt='2026-10-24T21:33:00.000Z',
    f=>delete f.records[1].context.conversationAudioOutcome.error, f=>f.records[1].context.conversationAudioOutcome.canContinue=true,
    f=>f.records.push({...f.records[0],id:stableUuid('new-resume'),createdAt:'2026-10-24T22:00:00.000Z',context:{requestMessageId:f.action.requestMessageId,conversationAudioResume:{actionId:f.action.id}}}),
    f=>f.records.push({...f.records[0],id:stableUuid('new-wake'),createdAt:'2026-10-24T22:00:00.000Z',context:{requestMessageId:f.action.requestMessageId,conversationAudioObservation:{actionId:f.action.id,ownerOutcomeEpoch:f.records[0].id,wake:true}}})
  ];
  for(let i=0;i<changes.length;i++){const f=fixture();changes[i](f);assert.equal(inspectAudioPlanTerminalObservation(f),null,`mutation ${i}`);}
  const f=fixture();assert.equal(hasParkedTerminalAuthoringEpoch(f.action,f.records,complete),true);
  delete f.records[1].context.conversationAudioOutcome.outcomeEpoch;
  assert.equal(hasParkedTerminalAuthoringEpoch(f.action,f.records,complete),true,'legacy original-epoch parked receipt remains valid');
});

test('only the exact legacy top-level completed planner can use its retained provider completion timestamp',()=>{
  const f=fixture();assert.equal(f.record.attempts.planning.completedAt,undefined);assert.ok(inspectAudioPlanTerminalObservation(f));
  for(const mutate of [
    g=>delete g.record.attempts.planning.completion.evidence.completedAt,
    g=>delete g.record.attempts.planning.completion.evidence.dispatchedAt,
    g=>g.record.attempts.planning.completion.evidence.dispatchedAt='malformed',
    g=>g.record.attempts.planning.completion.evidence.completedAt='malformed',
    g=>g.record.attempts.planning.completion.evidence.completedAt='2026-10-24T20:00:00.000Z',
    g=>g.record.attempts.planning.completion.evidence.outcome='unknown',
    g=>g.record.attempts.planning.completedAt=null,
    g=>g.record.attempts.planning.completedAt='malformed',
    g=>g.record.attempts.planning.completion.evidence.status='incomplete',
    g=>g.record.attempts.planning.completion.evidence.completedAt='2026-10-24T23:00:00.000Z',
    g=>delete g.music.attempts.earlier.completedAt
  ]){const g=fixture();mutate(g);g.record.attempts.planning.completionSha256=hash(g.record.attempts.planning.completion);assert.equal(inspectAudioPlanTerminalObservation(g),null);}
  const corrupted=fixture();corrupted.record.attempts.planning.completionSha256='b'.repeat(64);assert.equal(inspectAudioPlanTerminalObservation(corrupted),null);
});


test('SQL Date timestamps and serialized ISO timestamps produce identical read-only observations',()=>{
  const f=fixture(),expected=inspectAudioPlanTerminalObservation(f);
  for(const dates of [[true,true],[true,false],[false,true]]){
    const g=fixture();g.records=g.records.map((row,i)=>({...row,createdAt:dates[i]?new Date(row.createdAt):row.createdAt}));
    const before=g.records.map(row=>({value:row.createdAt,epoch:row.createdAt instanceof Date?row.createdAt.getTime():row.createdAt}));
    assert.deepEqual(inspectAudioPlanTerminalObservation(g),expected);
    g.records.forEach((row,i)=>{assert.equal(row.createdAt,before[i].value);assert.equal(row.createdAt instanceof Date?row.createdAt.getTime():row.createdAt,before[i].epoch);});
  }
});

test('SQL timestamp normalization preserves millisecond ordering and rejects invalid or coercible values',()=>{
  for(const invalid of [new Date(NaN),null,undefined,0,Date.parse(complete),{},[],true,'not-a-date']){
    for(const index of [0,1]){const f=fixture();f.records[index].createdAt=invalid;assert.equal(inspectAudioPlanTerminalObservation(f),null);}
  }
  const beforeTerminal=fixture();beforeTerminal.records[1].createdAt=new Date(Date.parse(complete)-1);
  assert.equal(inspectAudioPlanTerminalObservation(beforeTerminal),null,'One millisecond before terminal is not a parked outcome');
  const beforeEpoch=fixture();beforeEpoch.records[0].createdAt=new Date(Date.parse(beforeEpoch.records[1].createdAt)+1);
  assert.equal(inspectAudioPlanTerminalObservation(beforeEpoch),null,'An outcome before the scheduler epoch remains unconfirmed');
  const equal=fixture();equal.records[1].createdAt=new Date(complete);assert.ok(inspectAudioPlanTerminalObservation(equal));
});

test('SQL Date support never relaxes string-only retained provider timestamps',()=>{
  for(const key of ['startedAt','dispatchedAt','completedAt']){
    const f=fixture();f.evidence[key]=new Date(f.evidence[key]);f.attempt.failureSha256=hash(f.attempt.failure);
    assert.equal(inspectAudioPlanTerminalObservation(f),null,key);
  }
});
