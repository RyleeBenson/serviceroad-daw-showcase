import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseAAudioPlanRequestBudget, inspectAudioPlanRequestBudgetRecovery } from '../src/phase-a-request-budget.mjs';
import { readLunaResponseText, lunaTerminalArtifactReserveBytes, assertLunaTerminalArtifact, LUNA_TERMINAL_RESPONSE_RESERVE_BYTES, LUNA_TERMINAL_ARTIFACT_MAX_BYTES } from '../src/provider-response-budget.mjs';

function legacy() {
  const request={instructions:'Preserve exact supplied source.',input:{context:'x'.repeat(61000)},schema:null,stream:true,outputBudgetProfile:'audio-plan-v1'};
  const requestBudget=phaseAAudioPlanRequestBudget(request,{policyVersion:'audio-plan-request-budget-v1'});
  const evidence={status:'not_dispatched',outcome:'not_dispatched',startedAt:'2026-10-15T00:00:00Z',completedAt:'2026-10-15T00:00:01Z',correlationId:'offline-proof',deployment:'serviceroad-coproducer-luna',requestedModel:'gpt-6-luna',reasoningEffort:'max',responseStream:true,outputBudgetProfile:request.outputBudgetProfile,instructions:request.instructions,input:request.input,responseFormat:{type:'json_object'},maxOutputTokens:requestBudget.maxOutputTokens,requestBudget,requestSha256:requestBudget.requestSha256};
  return {request,failure:{code:'composer_request_budget_exceeded',evidence}};
}
test('legacy local rejection recovery authenticates unchanged wire without dispatching or changing output budget',()=>{
  const f=legacy(), before=structuredClone(f), proof=inspectAudioPlanRequestBudgetRecovery(f);
  assert.ok(proof);assert.equal(proof.priorBudget.eligible,false);assert.equal(proof.currentBudget.eligible,true);
  assert.equal(proof.currentBudget.requestSha256,proof.priorBudget.requestSha256);
  assert.equal(proof.currentBudget.maxOutputTokens,proof.priorBudget.maxOutputTokens);
  assert.equal(proof.currentBudget.inputTokens,null);assert.deepEqual(f,before);
});
test('remote outcome evidence, changed input, bad chronology or forged budget cannot authorize legacy recovery',()=>{
  for(const mutate of [
    f=>f.failure.evidence.dispatchedAt='2026-10-15T00:00:00Z',
    f=>f.failure.evidence.httpStatus=429,
    f=>f.failure.evidence.responseId='remote-response',
    f=>f.failure.evidence.usage={input_tokens:1},
    f=>f.failure.evidence.outcome='unknown',
    f=>f.failure.evidence.completedAt='2026-10-14T00:00:00Z',
    f=>f.request.instructions+=' changed',
    f=>f.request.input={context:'different'},
    f=>f.failure.evidence.requestBudget.requestEnvelopeBytes++,
    f=>f.failure.evidence.requestSha256='0'.repeat(64),
    f=>f.request.content=[{type:'input_text',text:'new content'}],
    f=>f.request.stream=false,
    f=>f.failure.code='provider_response_interrupted'
  ]) {const f=legacy();mutate(f);assert.equal(inspectAudioPlanRequestBudgetRecovery(f),null,mutate.toString());}
});
test('async iterable response preserves bytes and calls return only after incomplete read',async()=>{
  for(const interrupt of [false,true]){
    let i=0,returned=0;
    const response={body:{[Symbol.asyncIterator](){return {async next(){if(i++===0)return {value:Buffer.from('hello'),done:false};if(interrupt)throw Error('lost');return {done:true};},async return(){returned++;return {done:true};}};}}};
    if(interrupt)await assert.rejects(readLunaResponseText(response),e=>e.code==='provider_response_interrupted'&&e.privateProviderResponseRead.partialText==='hello');
    else assert.equal(await readLunaResponseText(response),'hello');
    assert.equal(returned,interrupt?1:0);
  }
});
test('missing reader and non-byte chunk fail explicitly; broken cancellation does not hide original failure',async()=>{
  await assert.rejects(readLunaResponseText({}),e=>e.code==='provider_response_unreadable');
  let released=false;
  const response={body:{getReader(){return {async read(){return {value:'not bytes',done:false};},async cancel(){throw Error('cleanup failure');},releaseLock(){released=true;}};}}};
  await assert.rejects(readLunaResponseText(response),e=>e.code==='provider_response_unreadable');assert.equal(released,true);
});
test('terminal reservation remains independent from token budget and rejects invalid storage reservations',()=>{
  const small={input:{text:'music'},instructions:'Preserve',schema:null,content:null,max_output_tokens:1};
  const reserve=lunaTerminalArtifactReserveBytes(small);
  assert(reserve>LUNA_TERMINAL_RESPONSE_RESERVE_BYTES&&reserve<=LUNA_TERMINAL_ARTIFACT_MAX_BYTES);
  assert.equal(lunaTerminalArtifactReserveBytes({...small,max_output_tokens:128000}),reserve);
  const artifact={evidence:{status:'completed'},value:{music:'retained'}};
  assert.equal(assertLunaTerminalArtifact(artifact,{maximumBytes:reserve}),artifact);
  for(const maximumBytes of [0,LUNA_TERMINAL_RESPONSE_RESERVE_BYTES-1,LUNA_TERMINAL_ARTIFACT_MAX_BYTES+1,Infinity,NaN])assert.throws(()=>assertLunaTerminalArtifact(artifact,{maximumBytes}),/Invalid terminal artifact reservation/);
});
