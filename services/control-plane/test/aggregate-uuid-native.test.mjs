// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {api,general,setup,SONG,ACTION,NATIVE,clone,hash,stable} from './helpers/aggregate-uuid-fixture.mjs';

function nativeBudget(s) {
  const events=new Map(),key=r=>`${r.runId}/${r.attemptId}/${r.eventType}`;
  const store={async readEvent(r){return events.has(key(r))?{payload:clone(events.get(key(r)))}:null;},async append(r){const k=key(r);if(events.has(k))assert.equal(stable(events.get(k)),stable(r.payload));events.set(k,clone(r.payload));}};
  const budget=general.createGeneralAudioPerceptionBudget({store,policy:NATIVE,aggregateBudgetOptions:s.options});
  s.options.aggregateListenerLedger={policy:NATIVE,read:budget.read};
  const reserve=i=>budget.reserve({songId:i.songId,attemptId:i.attemptId,requestHash:i.requestHash,analysisKey:i.analysisContract.cacheKey,identity:i});
  return {budget,reserve};
}
const usage={prompt_tokens:100,completion_tokens:10,total_tokens:110,prompt_tokens_details:{audio_tokens:80,text_tokens:20},completion_tokens_details:{text_tokens:10,audio_tokens:0}};
for(const [name,songId,actionId] of [
  ['lowercase control',SONG,ACTION],
  ['uppercase Song',SONG.toUpperCase(),ACTION],
  ['uppercase action',SONG,ACTION.toUpperCase()],
  ['mixed-case Song and action',SONG.replace('8cabc','8CaBc'),ACTION.replace('ab12cd','Ab12Cd')],
]) for(const kind of ['source','output']) test(`${name}: ${kind} retains the same accounting and one-use dispatch rules`,async()=>{
  const s=await setup({songId,actionId}),recordBefore=hash(s.record),native=nativeBudget(s),identity=kind==='source'?s.sources[0]:s.outputs[0];
  const reservation=await native.reserve(identity),held=kind==='source'?0:NATIVE.reservationNanoUsd;
  assert.equal(reservation.songId,SONG);assert.equal(reservation.financialReservation.identity.songId,songId);
  assert.equal(reservation.financialReservation.identity.actionId,actionId);assert.equal(reservation.slot,kind==='source'?0:5);
  assert.equal((await s.ledger.read()).budget.heldNanoUsd,held);
  await api.conservativeAggregateCarry(s.policy,s.options);
  // Exercise only the local production accounting gate. There is no provider
  // transport in this fixture and the process-wide guard blocks all networking.
  await native.budget.beforeDispatch(reservation);
  await assert.rejects(native.budget.beforeDispatch(reservation),e=>e.code==='aggregate_budget_paused');
  await assert.rejects(native.reserve(identity),e=>e.code==='perception_evidence_already_retained');
  assert.equal((await s.ledger.read()).budget.heldNanoUsd,held);
  const settlement=await native.budget.settle({reservation,status:200,rawResponseText:JSON.stringify({usage,choices:[{message:{content:'synthetic local response, no provider call'}}]})});
  assert.equal(settlement.conservativeNanoUsd,3960000);assert.equal(settlement.dispatchSlotReusable,false);
  const state=await s.ledger.read();assert.equal(state.budget.heldNanoUsd,0);assert.equal(state.budget.settledNanoUsd,kind==='source'?0:3960000);
  const carry=await api.conservativeAggregateCarry(s.policy,s.options);
  assert.equal(carry.externalCarryNanoUsd,api.maximumAggregateCarry(s.policy)-(kind==='source'?NATIVE.reservationNanoUsd-3960000:0));
  await assert.rejects(native.reserve(identity),e=>e.code==='perception_evidence_already_retained');
  await assert.rejects(native.budget.beforeDispatch(clone(reservation)),e=>e.code==='aggregate_budget_paused');
  assert.equal(hash(s.record),recordBefore);
});
