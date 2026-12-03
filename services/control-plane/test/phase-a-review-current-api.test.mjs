import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {sha256Hex,stableJson,HttpError} from '../src/domain.mjs';

const songId='91a09840-49b2-4d0b-b45b-ea7c82567052',runId='cf7b0081-729d-4376-8d9d-97538ef1eaf9';
const baseRevisionId='3e99dc16-4196-441a-9c0e-22565e05b8d3',reviewId='91d6d84f-ae3d-4f69-aaf9-7ba13176cd70';
const body={baseRevisionId,reviewId,expectedStateSha256:'a'.repeat(64),reason:'Review this complete saved arrangement.'};
const request=extra=>({method:'POST',pathname:`/v1/songs/${songId}/composition-runs/${runId}/review`,body:{...body,...extra}});
function dependencies({claimError=null,claimed=true}={}){
  const calls=[],run={id:runId,status:'running',state:{units:[{occurrenceId:'verse'}]}};
  return {calls,run,options:{song:async()=>({id:songId,engineeringFixture:true}),repo:{claimCompositionRun:async input=>{calls.push(['claim',input]);if(claimError)throw claimError;return claimed?run:null;}},start:async value=>{calls.push(['start',value]);}}};
}
test('saved arrangement review forwards exact approval and state pins without retry authorization',async()=>{
  const {calls,run,options}=dependencies();const result=await dispatchPhaseARoute(request(),options);
  assert.equal(result.status,202);assert.deepEqual(calls[0],['claim',{songId,id:runId,resume:true,reviewCurrentOnly:true,recoveryStateSha256:body.expectedStateSha256,reviewReason:body.reason,baseRevisionId,reviewId}]);
  assert.deepEqual(calls[1],['start',run]);assert.equal(result.body.stateSha256,sha256Hex(stableJson(run.state)));
});
test('saved arrangement review rejects invalid state and approval pins before a claim',async()=>{
  for(const fields of [{expectedStateSha256:null},{expectedStateSha256:'changed'},{baseRevisionId:'changed'},{reviewId:null},{reason:''}]){
    const {calls,options}=dependencies();await assert.rejects(dispatchPhaseARoute(request(fields),options));assert.deepEqual(calls,[]);
  }
});
test('saved arrangement review cannot carry section retry or automatic repair authorization',async()=>{
  for(const fields of [{manualRecoveryOnly:true},{manualRecoveryOnly:false},{acknowledgeUnknownOutcome:true},{acknowledgeUnknownOutcome:false},{interruptionAttemptId:runId}]){
    const {calls,options}=dependencies();await assert.rejects(dispatchPhaseARoute(request(fields),options),e=>e.code==='invalid_composition_review');assert.deepEqual(calls,[]);
  }
});
test('stale or unavailable saved arrangements never start a provider task',async()=>{
  for(const settings of [{claimError:new HttpError(409,'stale_composition_recovery','Saved arrangement changed')},{claimed:false}]){
    const {calls,options}=dependencies(settings);await assert.rejects(dispatchPhaseARoute(request(),options));assert.deepEqual(calls.map(c=>c[0]),['claim']);
  }
});
