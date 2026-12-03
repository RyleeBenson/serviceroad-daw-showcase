import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
function fixture(){
 const songId=randomUUID(),id=randomUUID(),sourceAttemptId=randomUUID(),attemptId=randomUUID();
 const attachment={sourceAttemptId,retryAttemptId:attemptId,stage:'occurrence:ending',occurrenceId:'ending',attachmentSha256:'b'.repeat(64)};
 const run={id,songId,state:{unknownStreamAttachments:[attachment],units:[]}};
 const body={attemptId,expectedStateSha256:'a'.repeat(64),baseRevisionId:randomUUID(),reviewId:randomUUID()};
 return {songId,id,attachment,run,body,pathname:`/v1/songs/${songId}/composition-runs/${id}/recover-saved-section-response`};
}
test('recovery starts only after exact claim, with internal scope bound to retained authenticated attachment',async()=>{
 const f=fixture(),events=[],receipts=new Map();
 const result=await dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:{...f.body,savedResponseRecovery:{attemptId:'untrusted'}}},{song:async()=>({}),compositionEvidence:{readEvent:async input=>{const key=`${input.attemptId}:${input.eventType}`;const receipt={key};receipts.set(key,receipt);events.push(key);return receipt;}},repo:{
  getCompositionRun:async()=>f.run,
  claimCompositionRun:async input=>{events.push('claim');assert.equal(input.unknownStreamRecoveryAttemptId,f.body.attemptId);assert.equal(input.recoveryStateSha256,f.body.expectedStateSha256);assert.equal(input.baseRevisionId,f.body.baseRevisionId);assert.equal(input.reviewId,f.body.reviewId);assert.equal(input.unknownStreamCompletedReceipt,receipts.get(`${f.body.attemptId}:completed`));return f.run;}
 },start:async(run,options)=>{events.push('start');assert.equal(run,f.run);assert.deepEqual(options,{savedResponseRecovery:{attemptId:f.attachment.retryAttemptId,stage:f.attachment.stage,occurrenceId:f.attachment.occurrenceId,attachmentSha256:f.attachment.attachmentSha256}});}});
 assert.equal(result.status,202);assert.deepEqual(events.slice(-2),['claim','start']);assert.equal(receipts.size,4);
});
test('mixed recovery modes, unavailable proof and rejected claim never start',async()=>{
 const f=fixture();let starts=0;
 const options={song:async()=>({}),compositionEvidence:{readEvent:async()=>({})},repo:{getCompositionRun:async()=>f.run,claimCompositionRun:async()=>null},start:async()=>{starts++;}};
 for(const key of ['acknowledgeUnknownOutcome','manualRecoveryOnly','interruptionAttemptId','reviewCurrentOnly'])await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:{...f.body,[key]:false}},options));
 await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:f.body},options));
 await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:f.pathname,body:f.body},{...options,compositionEvidence:{readEvent:async()=>null}}));
 assert.equal(starts,0);
});
test('unknown retry endpoint binds its one-section worker scope to the persisted decision',async()=>{
 const f=fixture(),decision={id:randomUUID(),decisionSha256:'d'.repeat(64),attemptId:f.body.attemptId,stage:'occurrence:ending',occurrenceId:'ending'};
 let observed;
 const result=await dispatchPhaseARoute({method:'POST',pathname:f.pathname.replace('recover-saved-section-response','retry-unknown-section'),body:{...f.body,acknowledgeUnknownOutcome:true,reason:'Retry this exact section once.',unknownSectionRetry:{stage:'untrusted'}}},{song:async()=>({}),compositionEvidence:{readEvent:async()=>({})},repo:{recordCompositionUnknownStreamDecision:async()=>({decision,stateSha256:'e'.repeat(64)}),claimCompositionRun:async input=>{assert.equal(input.unknownStreamDecisionId,decision.id);return f.run;}},start:async(run,options)=>{observed={run,options};}});
 assert.equal(result.status,202);assert.equal(observed.run,f.run);
 assert.deepEqual(observed.options,{unknownSectionRetry:{decisionId:decision.id,decisionSha256:decision.decisionSha256,sourceAttemptId:decision.attemptId,stage:decision.stage,occurrenceId:decision.occurrenceId}});
});
