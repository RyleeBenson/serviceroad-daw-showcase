import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {selectCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {citationRecoveryFixture,envelope} from './helpers/citation-repair-recovery-fixture.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
function fixture(){
  const f=citationRecoveryFixture(),reads=[],claims=[],starts=[],events=new Map([f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt].map(e=>[`${e.attemptId}:${e.eventType}`,e]));
  const request={method:'POST',pathname:`/v1/songs/${f.run.songId}/composition-runs/${f.run.id}/repair-citations`,body:Object.fromEntries(['expectedStateSha256','baseRevisionId','reviewId','sourceAttemptId','failedRepairAttemptId','reason'].map(key=>[key,f.selection[key]]))};
  const read=async e=>{reads.push(e);return events.get(`${e.attemptId}:${e.eventType}`)??null;};
  const options={song:async()=>({id:f.run.songId}),compositionEvidence:{readEvent:read,readEventReadOnly:read},repo:{getCompositionRun:async()=>f.run,getPlanReviewState:async()=>({baseRevisionId:f.run.state.baseRevisionId,review:{id:f.run.reviewId},contentHash:f.run.state.planSha256,referenceSetSha256:f.run.state.referenceSetSha256}),claimCompositionRun:async input=>{
    claims.push(input);return{...f.run,status:'running',state:selectCompositionCitationRepairRecovery({run:f.run,expectedStateSha256:input.recoveryStateSha256,baseRevisionId:input.baseRevisionId,reviewId:input.reviewId,...input.citationRepairSelection})};}},start:async run=>starts.push(run)};
  return{...f,reads,claims,starts,events,request,options};
}
test('explicit repair-citations action authenticates source and failure receipts before persisting a single dispatch choice',async()=>{
  const f=fixture(),result=await dispatchPhaseARoute(f.request,f.options);
  assert.equal(result.status,202);assert.equal(f.claims.length,1);assert.equal(f.starts.length,1);
  assert.equal(f.claims[0].citationRepairOnly,true);assert.equal(f.claims[0].recoveryStateSha256,f.selection.expectedStateSha256);
  assert.equal(result.body.stateSha256,hash(f.starts[0].state));assert.equal(f.reads.length,9);
  assert.equal(f.starts[0].state.citationRepairRecoveryMode.sourceAttemptId,f.selection.sourceAttemptId);
  assert.equal(f.starts[0].state.citationRepairRecoveryMode.repairRequest.input.citationRepairPromptVersion,2);
});
test('citation repair rejects mixed authorization, missing pins and stale score before starting a worker',async()=>{
  for(const change of [{expectedStateSha256:'bad'},{reviewId:null},{sourceAttemptId:null},{failedRepairAttemptId:null},{reason:''},{manualRecoveryOnly:true},{acknowledgeUnknownOutcome:true},{reviewCurrentOnly:true},{expectedStateSha256:'0'.repeat(64)}]){
    const f=fixture();Object.assign(f.request.body,change);await assert.rejects(dispatchPhaseARoute(f.request,f.options));assert.equal(f.starts.length,0);
  }
});
test('citation repair blocks missing completed source and contradictory immutable terminal receipts before claim',async()=>{
  for(const [which,eventType] of [['source','failed'],['source','validation_failed'],['source','outcome_unknown'],['failed','completed'],['failed','validation_failed'],['failed','outcome_unknown']]){
    const f=fixture(),attemptId=which==='source'?f.selection.sourceAttemptId:f.selection.failedRepairAttemptId;
    f.events.set(`${attemptId}:${eventType}`,envelope(f.run.id,attemptId,eventType,{}));
    await assert.rejects(dispatchPhaseARoute(f.request,f.options));assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);
  }
  const f=fixture();f.events.delete(`${f.selection.sourceAttemptId}:completed`);await assert.rejects(dispatchPhaseARoute(f.request,f.options));assert.equal(f.claims.length,0);
});
test('GET eligibility derives exact server pins read-only and returns no provider input, stream text or tokens',async()=>{
  const f=fixture(),before=stableJson(f.run),expected={...f.request.body};delete expected.reason;
  f.options.compositionEvidence.readEvent=async()=>assert.fail('GET must not call the hydrating evidence reader');
  const result=await dispatchPhaseARoute({...f.request,method:'GET',body:{sourceAttemptId:crypto.randomUUID()}},f.options);
  assert.equal(result.status,200);assert.equal(result.body.status,'eligible');assert.deepEqual(result.body.candidate,expected);assert.equal(result.body.reason,null);
  assert.equal(result.body.failureShape.digestsConsistent,true);assert.equal(result.body.failureShape.sequencesStrict,true);
  assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);assert.equal(stableJson(f.run),before);
  const json=JSON.stringify(result.body);for(const secret of [f.run.leaseToken,f.failedReceipt.payload.evidence.stream.partialText,f.sourceReceipt.payload.evidence.instructions])assert.ok(!json.includes(secret));
  assert.ok(!json.includes('sourceAssessment'));assert.ok(!json.includes('originalConformanceInput'));
});
test('POST response omits raw recovery decisions, provider inputs and lease tokens',async()=>{
  const f=fixture(),result=await dispatchPhaseARoute(f.request,f.options),json=JSON.stringify(result.body);
  assert.equal(result.status,202);assert.equal(result.body.run.leaseToken,undefined);assert.equal(result.body.run.state.citationRepairRecoveryMode.mode,'citation_repair_only_v2');assert.equal(result.body.run.state.citationRepairRecoveryMode.repairRequest,undefined);assert.equal(result.body.run.state.citationRepairRecoveryDecisions,undefined);
  assert.ok(!json.includes(f.failedReceipt.payload.evidence.stream.partialText));assert.ok(!json.includes(f.run.leaseToken));assert.ok(!json.includes('originalConformanceInput'));
});
test('GET reports precise missing failure metadata without broadening eligibility',async()=>{
  const f=fixture();delete f.failedReceipt.payload.evidence.stream.partialText;f.failedReceipt.payloadSha256=hash(f.failedReceipt.payload);
  const result=await dispatchPhaseARoute({...f.request,method:'GET'},f.options);
  assert.equal(result.body.status,'unavailable');assert.equal(result.body.candidate,null);
  assert.ok(result.body.reason.missingFields.includes('evidence.stream.partialText'));assert.match(result.body.reason.message,/evidence.stream.partialText/);
  assert.equal(result.body.failureShape.partialTextPresent,false);assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);
});
test('GET reports unsupported sequence shape and mismatched digests as safe diagnostic booleans',async()=>{
  const f=fixture();f.failedReceipt.payload.evidence.stream.sha256='0'.repeat(64);f.failedReceipt.payloadSha256=hash(f.failedReceipt.payload);
  const result=await dispatchPhaseARoute({...f.request,method:'GET'},f.options);
  assert.equal(result.body.status,'unavailable');assert.equal(result.body.failureShape.digestsConsistent,false);
  assert.ok(result.body.failureShape.unsupportedFields.includes('evidence.stream.byteCountsAndDigests'));
  assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);
});
test('GET reports a persisted decision without a completed request as unavailable and cannot spend another call',async()=>{
  const f=fixture();f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});
  const result=await dispatchPhaseARoute({...f.request,method:'GET'},f.options);
  assert.equal(result.body.status,'unavailable');assert.equal(result.body.candidate,null);assert.equal(result.body.reason.code,'composition_citation_completion_unavailable');
  assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);
});
test('GET changed current approval, missing receipts and contradictory tombstones remain unavailable without writes',async()=>{
  for(const change of [f=>{f.options.repo.getPlanReviewState=async()=>({baseRevisionId:crypto.randomUUID()});},f=>{f.events.delete(`${f.selection.sourceAttemptId}:completed`);},f=>{f.events.set(`${f.selection.failedRepairAttemptId}:completed`,envelope(f.run.id,f.selection.failedRepairAttemptId,'completed',{}));},f=>{f.events.set(`${f.selection.sourceAttemptId}:validation_failed`,envelope(f.run.id,f.selection.sourceAttemptId,'validation_failed',{}));},f=>{f.options.compositionEvidence.readEventReadOnly=undefined;}]){
    const f=fixture();change(f);const result=await dispatchPhaseARoute({...f.request,method:'GET'},f.options);
    assert.equal(result.body.status,'unavailable');assert.equal(result.body.candidate,null);assert.equal(f.claims.length,0);assert.equal(f.starts.length,0);
  }
});
