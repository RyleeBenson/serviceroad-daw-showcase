import test from 'node:test';
import assert from 'node:assert/strict';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {selectCompositionCurrentReview,resolveCompositionPlanConformanceStages} from '../src/composition-review-current.mjs';
import {selectCompositionCitationRepairRecovery,validateCompositionCitationRepairRecovery,compositionCitationReconciliationCandidate,executeCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {buildCompositionPlanConformanceRequest} from '../src/composition-plan-conformance.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest} from '../src/composition-plan-conformance-citation-repair.mjs';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {sha256Hex,stableJson,HttpError} from '../src/domain.mjs';
import {citationRecoveryFixture,envelope,evidence} from './helpers/citation-repair-recovery-fixture.mjs';
const hash=v=>sha256Hex(stableJson(v)),clone=v=>structuredClone(v);
function selected(){const f=citationRecoveryFixture();f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});return f;}
function harness(f,{crashAfterCompletion=false,providerFailure=false}={}){
  const events=new Map(),snapshots=[],calls=[];
  for(const event of [f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt])events.set(`${event.attemptId}:${event.eventType}`,clone(event));
  const options={observe:()=>{},repo:{checkpointCompositionRun:async input=>{snapshots.push(clone(input));return true;},recordCompositionProviderAttempt:async()=>({id:crypto.randomUUID()})},
    evidenceStore:{readEvent:async({attemptId,eventType})=>clone(events.get(`${attemptId}:${eventType}`)??null),append:async e=>{events.set(`${e.attemptId}:${e.eventType}`,envelope(e.runId,e.attemptId,e.eventType,clone(e.payload)));if(crashAfterCompletion&&e.eventType==='completed'){crashAfterCompletion=false;throw Error('simulated post-append interruption');}}},
    begin:async()=>assert.fail('No proposal may begin'),save:async()=>assert.fail('No proposal may be published'),
    invoke:async req=>{
      calls.push(clone({input:req.input,instructions:req.instructions,schema:req.schema}));
      assert.equal(req.input.citationRepairPromptVersion,2);
      assert.equal(snapshots.at(-1).state.attempts.at(-1).id,f.run.state.citationRepairRecoveryMode.recoveryAttemptId);
      if(req.beforeDispatch)await req.beforeDispatch();
      if(providerFailure)throw new HttpError(502,'composer_stream_failed','V2 failed',{evidence:{outcome:'failed'}});
      const repair=f.run.state.citationRepairRecoveryMode.repairRequest;
      const value={...Object.fromEntries(Object.keys(repair.schema.properties).filter(key=>key!=='additions').map(key=>[key,repair.input[key]])),additions:repair.input.missingPassingCoverage.map(item=>({requirementId:item.requirementId,addEventIds:['ending:entry']}))};
      return{value,evidence:evidence(repair,value)};
    }};
  options.evidenceStore.readEventReadOnly=options.evidenceStore.readEvent;
  return{options,events,snapshots,calls};
}
test('selects exactly one V2 citation request with original receipts and musical pins untouched',()=>{
  const f=citationRecoveryFixture(),before=clone(f.run.state),state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});
  for(const key of Object.keys(before))assert.deepEqual(state[key],before[key]);
  assert.equal(state.citationRepairRecoveryMode.repairRequest.input.citationRepairPromptVersion,2);
  assert.equal(state.citationRepairRecoveryMode.sourceRequest.promptEncodingVersion,5);
  assert.doesNotThrow(()=>validateCompositionCitationRepairRecovery({run:{...f.run,state}}));
  assert.throws(()=>selectCompositionCitationRepairRecovery({run:{...f.run,state},...f.selection,expectedStateSha256:hash(state)}));
});
test('rejects stale state, wrong approval, wrong stage, altered source and wrong failure before any new attempt',()=>{
  for(const mutate of [f=>{f.selection.expectedStateSha256='0'.repeat(64);},f=>{f.selection.reviewId=crypto.randomUUID();},f=>{f.run.state.attempts[0].stage='wrong';},f=>{f.selection.sourceReceipt.payload.output.issues.push('altered');},f=>{f.selection.failedReceipt.payload.evidence.providerError.type='server_error';},f=>{f.selection.failedCompletedReceipt=f.sourceReceipt;},f=>{f.run.state.unitRecoveryDecisions=[{id:'pending',status:'pending'}];}]){
    const f=citationRecoveryFixture();mutate(f);if(f.selection.expectedStateSha256!=='0'.repeat(64))f.selection.expectedStateSha256=hash(f.run.state);
    assert.throws(()=>selectCompositionCitationRepairRecovery({run:f.run,...f.selection}));
  }
});
test('only one V2 provider request runs and the negative original musical assessment remains held',async()=>{
  const f=selected(),h=harness(f),before=clone(f.run.state),result=await executeCompositionRun({...f.run,status:'running'},h.options);
  assert.equal(h.calls.length,1);assert.equal(result.failure?.code,'composition_plan_conformance_required',JSON.stringify(result));
  const state=h.snapshots.at(-1).state;assert.equal(h.snapshots.at(-1).status,'review_required');
  for(const field of ['composition','compositionSha256','units','palette','planDocument','reviewCurrentMode'])assert.deepEqual(state[field],before[field]);
  assert.deepEqual(state.attempts.slice(0,-1),before.attempts);
  assert.deepEqual(state.planConformance.assessment.issues,f.value.issues);
  assert.deepEqual(state.planConformance.assessment.requirementAssessments.map(({requirementId,status,reason})=>({requirementId,status,reason})),f.value.requirementAssessments.map(({requirementId,status,reason})=>({requirementId,status,reason})));
  assert.equal(state.planConformance.providerAttemptId,f.selection.sourceAttemptId);
  const stages=resolveCompositionPlanConformanceStages({run:{...f.run,state},compositionSha256:state.compositionSha256,providerAttemptId:state.planConformance.providerAttemptId,citationRepairAttemptId:state.planConformance.citationRepairAttemptId});
  assert.equal(stages.citationRepairPromptVersion,2);assert.equal(stages.repairStage,state.citationRepairRecoveryMode.stage);
  await executeCompositionRun({...f.run,state,status:'running'},h.options);assert.equal(h.calls.length,1);
});
test('a persisted completed V2 response is recovered after the completion/checkpoint gap with no duplicate request',async()=>{
  const f=selected(),h=harness(f,{crashAfterCompletion:true});
  const first=await executeCompositionRun({...f.run,status:'running'},h.options);assert.equal(first.failure?.code,'composition_completion_persistence_failed');
  const state=h.snapshots.at(-1).state;assert.equal(state.attempts.at(-1).status,'started');
  const recovered=await executeCompositionRun({...f.run,state,status:'running'},h.options);
  assert.equal(recovered.failure?.code,'composition_plan_conformance_required',JSON.stringify(recovered));assert.equal(h.calls.length,1);
});
test('a started, unknown, failed or unauthenticated completed V2 attempt never retries blindly',async()=>{
  for(const status of ['started','outcome_unknown','failed','completed']){
    const f=selected(),h=harness(f),d=f.run.state.citationRepairRecoveryMode;
    f.run.state.attempts.push({id:d.recoveryAttemptId,stage:d.stage,attempt:0,status});
    const result=await executeCompositionRun({...f.run,status:'running'},h.options);assert.ok(result.failure);assert.equal(h.calls.length,0);
  }
  const f=selected(),h=harness(f,{providerFailure:true});await executeCompositionRun({...f.run,status:'running'},h.options);
  await executeCompositionRun({...f.run,state:h.snapshots.at(-1).state,status:'running'},h.options);assert.equal(h.calls.length,1);
});
test('changed source evidence, duplicated attempts, changed mode and unrelated new stages cause zero provider calls',async()=>{
  for(const mutate of [(f,h)=>h.events.delete(`${f.selection.sourceAttemptId}:completed`),(f)=>{f.run.state.reviewCurrentMode.reason='changed';},f=>{f.run.state.attempts[0].status='failed';},f=>{f.run.state.attempts.push(clone(f.run.state.attempts[0]));},f=>{f.run.state.attempts.push({id:crypto.randomUUID(),stage:'shared_palette',attempt:0,status:'started'});},f=>{f.run.state.citationRepairRecoveryMode.reason='altered';},f=>{delete f.run.state.citationRepairRecoveryMode;}]){
    const f=selected(),h=harness(f);mutate(f,h);const result=await executeCompositionRun({...f.run,status:'running'},h.options);assert.ok(result.failure);assert.equal(h.calls.length,0);
  }
});
test('source tombstones, contradictory embedded failure evidence and provider tool output never qualify',async()=>{
  for(const change of [f=>{f.run.state.attempts[0].validationFailed=true;},f=>{f.run.state.attempts[1].evidence={outcome:'completed',output:[{type:'message'}]};},f=>{f.run.state.attempts[1].evidenceSummary={requestSha256:'0'.repeat(64)};},f=>{const a=f.run.state.attempts[0];a.evidenceRef={runId:f.run.id,attemptId:a.id,store:'composition-provider-evidence',providerAttemptEventIds:[],localEvents:[{eventType:'validation_failed',payloadSha256:'0'.repeat(64)}]};}]){
    const f=citationRecoveryFixture();change(f);f.selection.expectedStateSha256=hash(f.run.state);assert.throws(()=>selectCompositionCitationRepairRecovery({run:f.run,...f.selection}));
  }
  for(const eventType of ['failed','outcome_unknown','validation_failed']){
    const f=selected(),h=harness(f);h.events.set(`${f.selection.sourceAttemptId}:${eventType}`,envelope(f.run.id,f.selection.sourceAttemptId,eventType,{}));
    assert.ok((await executeCompositionRun({...f.run,status:'running'},h.options)).failure);assert.equal(h.calls.length,0);
  }
  const f=citationRecoveryFixture(),stream=f.failedReceipt.payload.evidence.stream;
  const frames=stream.partialText.trim().split('\n\n').map(chunk=>JSON.parse(chunk.split('\ndata: ')[1]));
  frames.splice(1,0,{type:'response.output_item.added',sequence_number:1,item:{type:'function_call',arguments:'{"result":1}'}});frames.at(-1).sequence_number=2;
  stream.partialText=frames.map(frame=>`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join('');
  const bytes=Buffer.from(stream.partialText);stream.byteCount=stream.partialByteCount=bytes.length;stream.sha256=stream.partialSha256=sha256Hex(bytes);stream.eventCount=f.failedReceipt.payload.evidence.streamEventCount=frames.length;f.failedReceipt.payloadSha256=hash(f.failedReceipt.payload);
  assert.throws(()=>selectCompositionCitationRepairRecovery({run:f.run,...f.selection}));
});
test('V2 completion corroboration rejects altered output, evidence references or decision identity on restart',async()=>{
  for(const change of [a=>{a.outputSha256='0'.repeat(64);},a=>{a.output={forged:true};},a=>{a.evidence={forged:true};},a=>{a.evidenceSummary={requestSha256:'0'.repeat(64)};},a=>{a.evidenceRef.localEvents.find(e=>e.eventType==='completed').payloadSha256='0'.repeat(64);},a=>{a.citationRepairRecoveryDecisionId=crypto.randomUUID();},a=>{a.evidenceRef.localEvents.push({eventType:'validation_failed',payloadSha256:'0'.repeat(64)});}]){
    const f=selected(),h=harness(f);await executeCompositionRun({...f.run,status:'running'},h.options);
    const state=clone(h.snapshots.at(-1).state);change(state.attempts.at(-1));
    const result=await executeCompositionRun({...f.run,state,status:'running'},h.options);
    assert.equal(result.failure?.code,'composition_citation_recovery_unavailable');assert.equal(h.calls.length,1);
  }
});
test('V2 completion with a failed or unknown immutable tombstone is never promoted',async()=>{
  for(const eventType of ['failed','outcome_unknown','validation_failed']){
    const f=selected(),h=harness(f);await executeCompositionRun({...f.run,status:'running'},h.options);
    const state=clone(h.snapshots.at(-1).state),id=state.citationRepairRecoveryMode.recoveryAttemptId;
    h.events.set(`${id}:${eventType}`,envelope(f.run.id,id,eventType,{}));
    assert.equal((await executeCompositionRun({...f.run,state,status:'running'},h.options)).failure?.code,'composition_citation_recovery_unavailable');assert.equal(h.calls.length,1);
  }
});
test('invalid completed V2 output remains immutable and gets a validation tombstone without another inference',async()=>{
  const f=selected(),h=harness(f),baseInvoke=h.options.invoke;
  h.options.invoke=async request=>{const result=await baseInvoke(request);result.value.additions[0].addEventIds=['invented-event'];result.evidence=evidence(f.run.state.citationRepairRecoveryMode.repairRequest,result.value);return result;};
  const result=await executeCompositionRun({...f.run,status:'running'},h.options);assert.equal(result.failure?.code,'composition_conformance_citation_repair_invalid');
  const state=clone(h.snapshots.at(-1).state),id=state.citationRepairRecoveryMode.recoveryAttemptId;
  assert.equal(state.attempts.at(-1).status,'failed');assert.equal(state.attempts.at(-1).validationFailed,true);
  const completion=clone(h.events.get(`${id}:completed`));assert.ok(h.events.has(`${id}:validation_failed`));
  await executeCompositionRun({...f.run,state,status:'running'},h.options);assert.deepEqual(h.events.get(`${id}:completed`),completion);assert.equal(h.calls.length,1);
});
test('SQL completion persistence failure stays recoverable and is re-confirmed before zero-call report attachment',async()=>{
  const f=selected(),h=harness(f),writes=[];let fail=true;
  h.options.repo.recordCompositionProviderAttempt=async input=>{writes.push(input.eventType);if(input.eventType==='completed'&&fail){fail=false;throw Error('SQL unavailable');}return{id:crypto.randomUUID()};};
  assert.equal((await executeCompositionRun({...f.run,status:'running'},h.options)).failure?.code,'composition_completion_persistence_failed');
  const state=clone(h.snapshots.at(-1).state);assert.equal(state.planConformance,undefined);assert.equal(state.attempts.at(-1).status,'started');
  const recovered=await executeCompositionRun({...f.run,state,status:'running'},h.options);assert.equal(recovered.failure?.code,'composition_plan_conformance_required');
  assert.equal(writes.filter(type=>type==='completed').length,2);assert.equal(h.calls.length,1);assert.equal(h.snapshots.at(-1).state.attempts.at(-1).evidenceDurablyReconciled,true);
});


test('a genuine passing source repairs only citations and reuses a zero-additional-model finalizer',async()=>{
  const f=citationRecoveryFixture({passing:true}),before=clone(f.run),sourceReceipt=clone(f.sourceReceipt);
  f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});
  const h=harness(f);let finalized=0;
  h.options.finalizeReviewedComposition=async({state,report})=>{
    finalized++;assert.equal(report.status,'pass');assert.equal(h.calls.length,1);
    assert.deepEqual(state.composition,before.state.composition);
    assert.deepEqual(state.units,before.state.units);
    assert.equal(report.assessment.status,'pass');
    return {status:'completed',proposal:{id:'saved-passing-proposal'}};
  };
  const result=await executeCompositionCitationRepairRecovery({...f.run,status:'running'},h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result));assert.equal(result.proposal.id,'saved-passing-proposal');
  assert.equal(finalized,1);assert.equal(h.calls.length,1);
  assert.deepEqual(f.sourceReceipt,sourceReceipt,'citation recovery cannot rewrite the source verdict or receipt');
  const retained=clone(h.snapshots.at(-1).state);
  const recovered=await executeCompositionCitationRepairRecovery({...f.run,state:retained,status:'running'},h.options);
  assert.equal(recovered.proposal?.id,'saved-passing-proposal',JSON.stringify(recovered));
  assert.equal(h.calls.length,1,'retained completion never starts a second model request');
  assert.equal(finalized,2,'restart delegates publication to the existing idempotent finalizer');
});

test('explicit receipt-only worker holds decision-before-dispatch and started-only crashes without attempts or calls',async()=>{
  for(const started of [false,true]){
    const f=selected(),h=harness(f),d=f.run.state.citationRepairRecoveryMode;
    if(started){
      f.run.state.attempts.push({id:d.recoveryAttemptId,stage:d.stage,attempt:0,status:'started',citationRepairRecoveryDecisionId:d.id});
      h.events.set(`${d.recoveryAttemptId}:started`,envelope(f.run.id,d.recoveryAttemptId,'started',{input:d.repairRequest.input,instructions:d.repairRequest.instructions,leaseToken:f.run.leaseToken}));
    }
    const scope=compositionCitationReconciliationCandidate(f.run),before=clone(f.run.state);
    const result=await executeCompositionRun({...f.run,status:'running'},{...h.options,citationReceiptReconciliation:scope});
    assert.equal(result.failure.code,'composition_citation_completion_unavailable');
    assert.equal(h.calls.length,0);assert.equal(h.snapshots.length,1);assert.equal(h.snapshots[0].status,'review_required');
    assert.deepEqual(h.snapshots[0].state.attempts,before.attempts);assert.deepEqual(f.run.state,before);
  }
});

test('explicit zero-call recovery authenticates the completed receipt and preserves the original negative review',async()=>{
  const f=selected(),h=harness(f,{crashAfterCompletion:true});
  await executeCompositionRun({...f.run,status:'running'},h.options);
  const state=clone(h.snapshots.at(-1).state),run={...f.run,state,status:'running'},before=clone(state);
  const recovered=await executeCompositionRun(run,{...h.options,citationReceiptReconciliation:compositionCitationReconciliationCandidate(run)});
  assert.equal(recovered.failure.code,'composition_plan_conformance_required');assert.equal(h.calls.length,1);
  const after=h.snapshots.at(-1).state;assert.deepEqual(after.attempts.slice(0,-1),before.attempts.slice(0,-1));
  assert.equal(after.attempts.length,before.attempts.length);assert.equal(after.planConformance.status,'review_required');
  assert.deepEqual(after.planConformance.assessment.issues,f.value.issues);
});

test('receipt-only worker reauthenticates stale pins, corrupted output and tombstones before attachment',async()=>{
  for(const change of [(_f,h,run)=>{run.state.failure={code:'changed',message:'changed'};},(_f,h,run)=>{h.events.get(`${run.state.citationRepairRecoveryMode.recoveryAttemptId}:completed`).payload.output={changed:true};},(_f,h,run)=>{const id=run.state.citationRepairRecoveryMode.recoveryAttemptId;h.events.set(`${id}:outcome_unknown`,envelope(run.id,id,'outcome_unknown',{}));},(_f,h,run)=>{h.events.delete(`${run.state.citationRepairRecoveryMode.recoveryAttemptId}:completed`);}]){
    const f=selected(),h=harness(f,{crashAfterCompletion:true});await executeCompositionRun({...f.run,status:'running'},h.options);
    const run={...f.run,state:clone(h.snapshots.at(-1).state),status:'running'},scope=compositionCitationReconciliationCandidate(run),count=h.snapshots.length,events=h.events.size;
    change(f,h,run);
    if(hash(run.state)!==scope.expectedStateSha256){
      await assert.rejects(executeCompositionRun(run,{...h.options,citationReceiptReconciliation:scope}));assert.equal(h.snapshots.length,count);
    }else{
      const result=await executeCompositionRun(run,{...h.options,citationReceiptReconciliation:scope});assert.ok(result.failure);
      assert.equal(h.snapshots.length,count+1);assert.equal(h.snapshots.at(-1).status,'review_required');
      assert.deepEqual(h.snapshots.at(-1).state.attempts,run.state.attempts);assert.equal(h.snapshots.at(-1).state.planConformance,undefined);
    }
    assert.equal(h.calls.length,1);
  }
});
