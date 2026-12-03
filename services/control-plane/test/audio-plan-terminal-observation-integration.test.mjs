import test from 'node:test';
import assert from 'node:assert/strict';
import { stableJson, stableUuid } from '../src/domain.mjs';
import { observeAudioPlanTerminalObservation } from '../src/audio-plan-worker.mjs';
import { publicConversationAudioAction } from '../src/conversation-audio-api.mjs';
import { fixture } from './helpers/audio-plan-terminal-observation-fixture.mjs';

function deps(f, { secondRecord = f.record, currentRecords = f.records, readError = null } = {}) {
  let blobReads=0,sqlReads=0;
  return { options:{identity:{subject:f.ownerSubject},terminalObservationRecords:f.records,terminalObservationContinuation:null,
    audioPlanStore:{read:async()=>({value:structuredClone(++blobReads===1?f.record:secondRecord)}),update:async()=>assert.fail('Observation cannot update saved work')},
    records:async()=>{sqlReads++;if(readError)throw readError;return structuredClone(currentRecords);}},counts:()=>({blobReads,sqlReads}) };
}

test('production projection reads only, fences SQL/blob state and retains original public semantics',async()=>{
  const f=fixture(),before=stableJson(f.record),d=deps(f);
  const observation=await observeAudioPlanTerminalObservation(f.action,f.state,d.options);
  assert.ok(observation);assert.deepEqual(d.counts(),{blobReads:2,sqlReads:1});assert.equal(stableJson(f.record),before);
  const projected=publicConversationAudioAction(f.action,{...f.state,terminalObservation:observation});
  assert.equal(projected.status,'outcome_unknown');assert.equal(projected.canContinue,false);assert.equal(projected.error.code,'composer_incomplete');
  assert.deepEqual(projected.terminalObservation,observation);assert.equal(projected.input,undefined);
});

test('new cross-process resume or wake during projection invalidates the parked SQL epoch',async()=>{
  for(const kind of ['resume','wake']){
    const f=fixture(),notice={id:stableUuid(`new-${kind}`),threadId:f.records[0].threadId,role:'assistant',kind:'notice',createdAt:'2026-10-24T22:00:00.000Z',context:{requestMessageId:f.action.requestMessageId}};
    if(kind==='resume')notice.context.conversationAudioResume={actionId:f.action.id};
    else notice.context.conversationAudioObservation={actionId:f.action.id,ownerOutcomeEpoch:f.records[0].id,wake:true};
    const d=deps(f,{currentRecords:[...f.records,notice]});
    assert.equal(await observeAudioPlanTerminalObservation(f.action,f.state,d.options),null);
    assert.deepEqual(d.counts(),{blobReads:1,sqlReads:1});
  }
});

test('changed blob or uncertain SQL read omits optional proof, never repairs or authorizes execution',async()=>{
  const f=fixture(),changed=structuredClone(f.record);changed.pendingPublication={identity:'new work'};
  const changedDeps=deps(f,{secondRecord:changed});
  assert.equal(await observeAudioPlanTerminalObservation(f.action,f.state,changedDeps.options),null);
  const failedDeps=deps(f,{readError:new Error('read unavailable')});
  assert.equal(await observeAudioPlanTerminalObservation(f.action,f.state,failedDeps.options),null);
});

test('nonterminal and already-continuable actions do not invoke extra observations',async()=>{
  const f=fixture(),d=deps(f);
  for(const state of [{...f.state,status:'running'},{...f.state,canContinue:true},{...f.state,error:{code:'transport_error'}}])
    assert.equal(await observeAudioPlanTerminalObservation(f.action,state,d.options),null);
  assert.deepEqual(d.counts(),{blobReads:0,sqlReads:0});
});


test('production wrapper accepts real SQL Date row shapes on both reads without serialization',async()=>{
  const f=fixture();f.records=f.records.map(row=>({...row,createdAt:new Date(row.createdAt)}));
  const d=deps(f),observation=await observeAudioPlanTerminalObservation(f.action,f.state,d.options);
  assert.ok(observation);assert.deepEqual(d.counts(),{blobReads:2,sqlReads:1});
  assert.ok(f.records.every(row=>row.createdAt instanceof Date));
  const resumed={id:stableUuid('date-resume'),threadId:f.records[0].threadId,role:'assistant',kind:'notice',createdAt:new Date('2026-10-24T22:00:00.000Z'),context:{requestMessageId:f.action.requestMessageId,conversationAudioResume:{actionId:f.action.id}}};
  assert.equal(await observeAudioPlanTerminalObservation(f.action,f.state,deps(f,{currentRecords:[...f.records,resumed]}).options),null);
});
