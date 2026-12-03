import test from 'node:test';
import assert from 'node:assert/strict';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {planContentHash} from '../src/musical-plan.mjs';
import {validateCompositionUnknownStreamAttachment,validateCompositionUnknownStreamCompletedReceipt} from '../src/composition-unknown-stream-recovery.mjs';
import {makeCompositionUnknownStreamRecoveryFixture, persistAndClaimUnknownStreamFixtureDecision,
  attachCompletedUnknownStreamFixtureRetry,unknownStreamFixtureHash as hash} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

async function fixture({extraSection=false,status='started',retryOnly=false}={}){
  const f=makeCompositionUnknownStreamRecoveryFixture();
  if(extraSection){
    const plan=f.run.state.planDocument.musicalPlan;
    plan.occurrences.push({...structuredClone(plan.occurrences[1]),id:'outro',startBeat:{n:2,d:1}});
    plan.ending.occurrenceId='outro';plan.durationSeconds=1.5;
    f.run.state.planSha256=planContentHash(f.run.state.planDocument);
    for(const receipt of [f.startedReceipt,f.unknownReceipt]){
      const input=receipt.payload.input||receipt.payload.evidence.input;
      input.planSha256=f.run.state.planSha256;receipt.payloadSha256=hash(receipt.payload);
    }
    f.attempt.evidenceRef.localEvents[0].payloadSha256=f.startedReceipt.payloadSha256;
    f.attempt.evidenceRef.localEvents[1].payloadSha256=f.unknownReceipt.payloadSha256;
  }
  f.run.state.requiresPlanConformance=true;
  const decision=persistAndClaimUnknownStreamFixtureDecision(f);
  const output={occurrenceId:'ending',voices:[],events:[],harmony:[],motifs:[],grooveMap:[]};
  const {attachment,retry}=retryOnly?{attachment:null,retry:null}:attachCompletedUnknownStreamFixtureRetry(f,decision,{includeUnit:false,status,outputSha256:hash(output)});
  if(!retryOnly){
  await f.evidenceStore.append({runId:f.run.id,attemptId:retry.id,eventType:'started',payload:{...structuredClone(f.startedReceipt.payload),leaseToken:'retry-dispatch-lease'}});
  await f.evidenceStore.append({runId:f.run.id,attemptId:retry.id,eventType:'completed',payload:{output,evidence:{status:'completed',outcome:'completed',completedAt:'2026-09-30T09:01:00.000Z'}}});
  }
  const scope=retryOnly?{decisionId:decision.id,decisionSha256:decision.decisionSha256,sourceAttemptId:decision.attemptId,stage:decision.stage,occurrenceId:decision.occurrenceId}:{attemptId:retry.id,stage:attachment.stage,occurrenceId:attachment.occurrenceId,attachmentSha256:attachment.attachmentSha256};
  const checkpoints=[],calls={invoke:0,begin:0,save:0,review:0};
  const options={...(retryOnly?{unknownSectionRetry:scope}:{savedResponseRecovery:scope}),evidenceStore:f.evidenceStore,observe:()=>{},
    repo:{checkpointCompositionRun:async input=>{checkpoints.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async()=>null},
    validateUnit:value=>value,assemble:({units})=>({schemaVersion:3,units:structuredClone(units),events:[]}),
    invoke:async()=>{calls.invoke++;throw Error('Forbidden provider dispatch');},
    begin:async()=>{calls.begin++;throw Error('Forbidden request');},
    save:async()=>{calls.save++;throw Error('Forbidden proposal');},
    reviewPlanConformance:async()=>{calls.review++;throw Error('Forbidden conformance review');}};
  return {...f,attachment,retry,output,scope,checkpoints,calls,options};
}
for(const extraSection of [false,true])test(`zero-call recovery stops at its target with ${extraSection?'another missing section':'a full score requiring conformance'}`,async()=>{
  const f=await fixture({extraSection}),original=structuredClone(f.attempt),prefix=structuredClone(f.run.state.units);
  const result=await executeCompositionRun(f.run,f.options);
  assert.equal(result.status,'review_required',JSON.stringify(result));assert.equal(result.recoveredOccurrenceId,'ending');
  assert.deepEqual(f.calls,{invoke:0,begin:0,save:0,review:0});
  const final=f.checkpoints.at(-1);assert.equal(final.status,'review_required');assert.equal(final.state.attempts.length,2);
  assert.deepEqual(final.state.attempts[0],original);assert.deepEqual(final.state.units.slice(0,1),prefix);
  assert.equal(final.state.units.length,2);assert.equal(final.state.units[1].occurrenceId,'ending');
  assert.equal(Boolean(final.state.compositionSha256),!extraSection);
  assert.equal(validateCompositionUnknownStreamAttachment({run:{...f.run,state:final.state},attachment:f.attachment}).consumed,true);
});
test('invalid saved output stays reviewable and cannot fall through to a repair dispatch',async()=>{
  const f=await fixture();f.options.validateUnit=()=>{throw Error('Invalid retained notes');};
  const result=await executeCompositionRun(f.run,f.options);
  assert.equal(result.failure.code,'composition_saved_response_validation_failed');assert.deepEqual(f.calls,{invoke:0,begin:0,save:0,review:0});
  const final=f.checkpoints.at(-1);assert.equal(final.status,'review_required');assert.equal(final.state.units.length,1);
  assert.equal(final.state.attempts[1].validationFailed,true);assert.deepEqual(final.state.attempts[1].output,f.output);
  assert(await f.evidenceStore.readEvent({attemptId:f.retry.id,eventType:'completed'}));
});
test('scope or receipt mismatch blocks before attempts or provider work',async()=>{
  for(const mismatch of ['attempt','scope','receipt']){
    const f=await fixture();
    if(mismatch==='attempt')f.scope.attemptId='other';
    if(mismatch==='scope')f.scope.occurrenceId='outro';
    if(mismatch==='receipt')f.evidenceStore.events.get(`${f.retry.id}:completed`).payloadSha256='0'.repeat(64);
    const result=await executeCompositionRun(f.run,f.options);assert(result.failure);
    assert.deepEqual(f.calls,{invoke:0,begin:0,save:0,review:0});assert.equal(f.checkpoints.at(-1).state.attempts.length,2);
  }
});
test('after a lost checkpoint the same authenticated response can be recovered again without dispatch',async()=>{
  const f=await fixture();let lost=true;
  f.options.repo.checkpointCompositionRun=async input=>{if(input.state.units.length===2&&lost){lost=false;throw Error('Checkpoint interrupted');}f.checkpoints.push(structuredClone(input));return true;};
  await executeCompositionRun(f.run,f.options);
  const result=await executeCompositionRun(f.run,f.options);
  assert.equal(result.status,'review_required',JSON.stringify(result));assert.deepEqual(f.calls,{invoke:0,begin:0,save:0,review:0});
});
for(const extraSection of [false,true])test(`endpoint-scoped unknown retry permits one target dispatch and holds ${extraSection?'before later missing sections':'before required conformance review'}`,async()=>{
  const f=await fixture({extraSection,retryOnly:true}),original=structuredClone(f.attempt),originalReceipt=structuredClone(f.unknownReceipt);
  f.options.invoke=async({beforeDispatch,input,instructions})=>{await beforeDispatch();f.calls.invoke++;assert.deepEqual(input,f.startedReceipt.payload.input);assert.equal(instructions,f.startedReceipt.payload.instructions);return {value:f.output,evidence:{status:'completed',outcome:'completed'}};};
  const result=await executeCompositionRun(f.run,f.options);
  assert.equal(result.status,'review_required',JSON.stringify(result));assert.equal(result.retriedOccurrenceId,'ending');
  assert.deepEqual(f.calls,{invoke:1,begin:0,save:0,review:0});
  const final=f.checkpoints.at(-1);assert.equal(final.status,'review_required');assert.equal(final.state.units.length,2);assert.equal(final.state.attempts.length,2);
  assert.deepEqual(final.state.attempts[0],original);assert.deepEqual(await f.evidenceStore.readEvent({attemptId:original.id,eventType:'outcome_unknown'}),originalReceipt);
  assert.equal(final.state.unknownStreamAttachments.length,1);assert.equal(final.state.unknownStreamAttachments[0].sourceAttemptId,original.id);
  // Simulate a completed receipt stranded before its unit checkpoint. The
  // retry must authenticate through the exact zero-call recovery validator.
  const stranded=structuredClone(final.state);stranded.units.pop();
  const attachment=stranded.unknownStreamAttachments[0];
  const proof=validateCompositionUnknownStreamCompletedReceipt({run:{...f.run,state:stranded},attachment,
    sourceStartedReceipt:f.startedReceipt,sourceUnknownReceipt:f.unknownReceipt,
    retryStartedReceipt:await f.evidenceStore.readEvent({attemptId:attachment.retryAttemptId,eventType:'started'}),
    completedReceipt:await f.evidenceStore.readEvent({attemptId:attachment.retryAttemptId,eventType:'completed'})});
  assert.equal(proof.valid,true);

});
test('an invalid one-section retry cannot spend a second provider request on correction',async()=>{
  const f=await fixture({extraSection:true,retryOnly:true});
  f.options.invoke=async()=>{f.calls.invoke++;return {value:f.output,evidence:{status:'completed',outcome:'completed'}};};
  f.options.validateUnit=()=>{throw Error('Invalid fresh retry');};
  const result=await executeCompositionRun(f.run,f.options);assert(result.failure);
  assert.deepEqual(f.calls,{invoke:1,begin:0,save:0,review:0});assert.equal(f.checkpoints.at(-1).state.units.length,1);
  assert.equal(f.checkpoints.at(-1).state.attempts.length,2);assert.equal(f.checkpoints.at(-1).status,'review_required');
});
test('one-section retry rejects a substituted decision, source, or target without dispatch',async()=>{
  for(const key of ['decisionId','decisionSha256','sourceAttemptId','stage','occurrenceId']){
    const f=await fixture({retryOnly:true});f.scope[key]='substituted';
    const result=await executeCompositionRun(f.run,f.options);assert.equal(result.failure.code,'composition_unknown_section_scope_invalid');
    assert.deepEqual(f.calls,{invoke:0,begin:0,save:0,review:0});assert.equal(f.checkpoints.at(-1).state.attempts.length,1);
  }
});
