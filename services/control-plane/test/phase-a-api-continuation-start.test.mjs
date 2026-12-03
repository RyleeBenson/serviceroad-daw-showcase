import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
const songId='91a09840-49b2-4d0b-b45b-ea7c82567052',baseRevisionId='3e99dc16-4196-441a-9c0e-22565e05b8d3',reviewId='91d6d84f-ae3d-4f69-aaf9-7ba13176cd70',sourceRunId='a06ef970-1c4c-44c0-a596-707747bf38fd',runId='cf7b0081-729d-4376-8d9d-97538ef1eaf9';
const sourceCompositionSha256='a'.repeat(64);
const sourceStateSha256='b'.repeat(64);
function dependencies({reused=false}={}){
  const calls=[];const run={id:runId,songId,status:'queued',state:{}};
  return {calls,options:{song:async()=>({id:songId,engineeringFixture:true}),repo:{
    createCompositionRun:async input=>{calls.push(['create',input]);return {run,reused};},
    claimCompositionRun:async input=>{calls.push(['claim',input]);return {...run,status:'running',leaseToken:'fixture'};},
    listCompositionRuns:async()=>[]
  },start:async claimed=>{calls.push(['start',claimed.id]);}}};
}
function request(extra={}){return {method:'POST',pathname:`/v1/songs/${songId}/composition-runs`,body:{baseRevisionId,reviewId,idempotencyKey:'engineering-continuation-identity',...extra}};}
test('continuation start forwards the exact source hash and approval before claiming one new run',async()=>{
  const {calls,options}=dependencies();const result=await dispatchPhaseARoute(request({sourceRunId,sourceCompositionSha256}),options);
  assert.equal(result.status,202);assert.deepEqual(calls[0],['create',{songId,baseRevisionId,reviewId,idempotencyKey:'engineering-continuation-identity',sourceRunId,sourceCompositionSha256}]);
  assert.deepEqual(calls.slice(1).map(call=>call[0]),['claim','start']);
});
test('duplicate continuation submissions reuse the saved run without a second claim or provider start',async()=>{
  const {calls,options}=dependencies({reused:true});const result=await dispatchPhaseARoute(request({sourceRunId,sourceCompositionSha256}),options);
  assert.equal(result.status,200);assert.equal(calls.length,1);
});
test('held-draft continuation forwards explicit mode and both exact source hashes before one new claim',async()=>{
  const {calls,options}=dependencies();
  const result=await dispatchPhaseARoute(request({sourceMode:'held_complete_draft',sourceRunId,sourceCompositionSha256,sourceStateSha256}),options);
  assert.equal(result.status,202);
  assert.deepEqual(calls[0],['create',{songId,baseRevisionId,reviewId,idempotencyKey:'engineering-continuation-identity',sourceRunId,
    sourceCompositionSha256,sourceMode:'held_complete_draft',sourceStateSha256}]);
  assert.deepEqual(calls.slice(1).map(call=>call[0]),['claim','start']);
});
test('held-draft continuation rejects missing or malformed exact state pins before repository writes',async()=>{
  for(const fields of [
    {sourceMode:'held_complete_draft',sourceRunId,sourceCompositionSha256},
    {sourceMode:'held_complete_draft',sourceRunId,sourceCompositionSha256,sourceStateSha256:'changed'},
    {sourceMode:'held_complete_draft',sourceRunId,sourceStateSha256},
    {sourceMode:'completed_composition',sourceRunId,sourceCompositionSha256,sourceStateSha256}
  ]){
    const {calls,options}=dependencies();
    await assert.rejects(dispatchPhaseARoute(request(fields),options));
    assert.deepEqual(calls,[]);
  }
});
test('missing or malformed source pins cannot become an empty new composition',async()=>{
  for(const fields of [{sourceRunId},{sourceCompositionSha256},{sourceRunId,sourceCompositionSha256:'changed'},{sourceRunId:null,sourceCompositionSha256}]){
    const {calls,options}=dependencies();await assert.rejects(dispatchPhaseARoute(request(fields),options));assert.deepEqual(calls,[]);
  }
});
test('ordinary composition starts retain their existing request shape',async()=>{
  const {calls,options}=dependencies();await dispatchPhaseARoute(request(),options);
  assert.deepEqual(calls[0][1],{songId,baseRevisionId,reviewId,idempotencyKey:'engineering-continuation-identity'});
});
test('normal workspace discovers continuation support from the running API',async()=>{
  const {options}=dependencies();const result=await dispatchPhaseARoute({method:'GET',pathname:`/v1/songs/${songId}/composition-runs`},options);
  assert.deepEqual(result.body,{capabilities:{composerInferenceEnabled:true,compositionContinuation:true,reviewSavedArrangement:true,reviewUnknownResponse:true,savedCompositionScore:true},runs:[]});
});
