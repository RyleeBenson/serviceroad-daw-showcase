import test from 'node:test';
import assert from 'node:assert/strict';
import { stableJson } from '../src/domain.mjs';
import { observeAudioPlanParkedSourceProjection } from '../src/audio-plan-worker.mjs';
import { publicConversationAudioAction } from '../src/conversation-audio-api.mjs';
import { fixture } from './helpers/audio-plan-parked-source-fixture.mjs';

test('production wrapper and public action preserve all authority while copying only the proven parked step status',async()=>{
 const f=fixture(),before=stableJson(f);let reads=0,sqlReads=0,attemptReads=0;
 const options={identity:{subject:f.ownerSubject},terminalObservationRecords:f.records,terminalObservationContinuation:null,
  audioPlanStore:{read:async()=>{reads++;return {value:f.record};},update:()=>assert.fail('No parent write')},records:async()=>{sqlReads++;return f.records;},
  readParkedSourceAttempt:async request=>{attemptReads++;assert.deepEqual(request,{songId:f.action.songId,requestId:f.prep.requestId});return f.attempt;}};
 const result=await observeAudioPlanParkedSourceProjection(f.action,f.state,options);assert.ok(result);
 assert.deepEqual({reads,sqlReads,attemptReads},{reads:2,sqlReads:1,attemptReads:1});
 const old=publicConversationAudioAction(f.action,f.state),current=publicConversationAudioAction(f.action,result.state);
 assert.deepEqual(current,{...old,steps:[{...old.steps[0],status:'blocked'}]});assert.equal(current.canContinue,false);assert.equal(current.status,'blocked');
 assert.equal(current.input,undefined);assert.equal(stableJson(f),before);
 f.attempt.slotReleased=false;assert.equal(await observeAudioPlanParkedSourceProjection(f.action,f.state,options),null);
});
