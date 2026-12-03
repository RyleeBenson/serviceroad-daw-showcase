import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
const fixture=()=>{const songId=randomUUID(),id=randomUUID();return{songId,id,pathname:`/v1/songs/${songId}/composition-runs/${id}/retry-unknown-section`,body:{attemptId:randomUUID(),baseRevisionId:randomUUID(),reviewId:randomUUID(),expectedStateSha256:'a'.repeat(64),reason:'I acknowledge the earlier result may have completed unseen.',acknowledgeUnknownOutcome:true}};};
test('unknown retry authenticates receipts, records decision then claims exact state before starting',async()=>{
 const f=fixture(),events=[],startedReceipt={marker:'start'},unknownReceipt={marker:'unknown'},decision={id:randomUUID()},run={id:f.id,state:{units:[{occurrenceId:'opening'}]}};
 const result=await dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:f.body},{song:async()=>({engineeringFixture:true}),compositionEvidence:{readEvent:async input=>{events.push(input.eventType);return input.eventType==='started'?startedReceipt:unknownReceipt;}},repo:{recordCompositionUnknownStreamDecision:async input=>{events.push('record');assert.equal(input.engineeringDecision,true);assert.equal(input.startedReceipt,startedReceipt);assert.equal(input.unknownReceipt,unknownReceipt);assert.equal(input.expectedStateSha256,f.body.expectedStateSha256);return{decision,stateSha256:'b'.repeat(64)};},claimCompositionRun:async input=>{events.push('claim');assert.equal(input.recoveryStateSha256,'b'.repeat(64));assert.equal(input.unknownStreamDecisionId,decision.id);assert.equal(input.unknownStreamStartedReceipt,startedReceipt);assert.equal(input.unknownStreamUnknownReceipt,unknownReceipt);assert.equal(input.acknowledgeUnknownOutcome,true);return run;}},start:async input=>{events.push('start');assert.equal(input,run);}});
 assert.equal(result.status,202);assert.deepEqual(events,['started','outcome_unknown','record','claim','start']);
});
test('missing acknowledgement, malformed pins and mixed modes cannot record or dispatch',async()=>{
 const f=fixture();let writes=0;
 for(const patch of [{acknowledgeUnknownOutcome:false},{attemptId:'bad'},{expectedStateSha256:'bad'},{reviewId:'bad'},{baseRevisionId:'bad'},{reason:''},{manualRecoveryOnly:true},{reviewCurrentOnly:true},{interruptionAttemptId:randomUUID()}]){
 await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:{...f.body,...patch}},{song:async()=>({}),repo:{recordCompositionUnknownStreamDecision:async()=>{writes++;}},start:async()=>{writes++;}}));}
 assert.equal(writes,0);
});
test('unavailable receipt or rejected locked decision cannot start a worker',async()=>{
 const f=fixture();let starts=0,records=0;
 for(const receipts of [null,{readEvent:async()=>null},{readEvent:async()=>{throw Error('Unreadable');}}]){
 await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:f.body},{song:async()=>({}),compositionEvidence:receipts,repo:{recordCompositionUnknownStreamDecision:async()=>{records++;}},start:async()=>{starts++;}}));}
 assert.equal(records,0);assert.equal(starts,0);
 await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:f.body},{song:async()=>({}),compositionEvidence:{readEvent:async()=>({})},repo:{recordCompositionUnknownStreamDecision:async()=>{throw Error('Stale');}},start:async()=>{starts++;}}));assert.equal(starts,0);
});

test('progress exposes authenticated eligibility while its hash stays bound to raw persisted state',async()=>{
 const {makeCompositionUnknownStreamRecoveryFixture,unknownStreamFixtureHash}=await import('./helpers/composition-unknown-stream-recovery-fixture.mjs');
 const f=makeCompositionUnknownStreamRecoveryFixture();
 const options={song:async()=>({}),compositionEvidence:{readEvent:async({eventType})=>eventType==='started'?f.startedReceipt:f.unknownReceipt},repo:{listCompositionRuns:async()=>[f.run],getCompositionRun:async()=>f.run,listCompositionProviderAttempts:async()=>[]}};
 const pathname=`/v1/songs/${f.run.songId}/composition-runs`;
 const list=await dispatchPhaseARoute({method:'GET',pathname},options);
 assert.equal(list.body.runs[0].state.unknownStreamRecovery.attemptId,f.attempt.id);
 assert.equal(list.body.runs[0].stateSha256,unknownStreamFixtureHash(f.run.state));
 const detail=await dispatchPhaseARoute({method:'GET',pathname:`${pathname}/${f.run.id}`},options);
 assert.equal(detail.body.run.state.unknownStreamRecovery.previousRequestMayHaveCompleted,true);
 assert.equal(detail.body.stateSha256,unknownStreamFixtureHash(f.run.state));
 assert.equal(Object.hasOwn(f.run.state,'unknownStreamRecovery'),false);
});
