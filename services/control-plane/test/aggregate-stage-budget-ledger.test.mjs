import test from 'node:test';
import assert from 'node:assert/strict';
import {createAggregateStageBudgetLedger} from '../src/aggregate-stage-budget-ledger.mjs';

const H='1'.repeat(64),H2='2'.repeat(64),H3='3'.repeat(64);
const TASK='11111111-1111-4111-8111-111111111111';
const SONG='22222222-2222-4222-8222-222222222222';
const ACTION='33333333-3333-4333-8333-333333333333';
const OWNER='44444444-4444-4444-8444-444444444444';
const OWNER2='55555555-5555-4555-8555-555555555555';
const NOW='2026-10-21T20:00:00.000Z';
const POLICY={version:'aggregate-stage-budget-ledger-v1',taskId:TASK,ceilingNanoUsd:1000,expiresAt:'2026-10-22T20:00:00.000Z',policySha256:H,scopeSha256:H2,maximumExternalCarryNanoUsd:300};
const identity=(stage='planning',other={})=>({songId:SONG,actionId:ACTION,immutableSha256:H,stage,attemptId:`attempt-${stage}`,requestSha256:H2,wireRequestSha256:H3,...other});

function memoryStore(){
 const rows=new Map();let version=0,reads=0,writes=0,hook=null;
 return {
  async readVersioned(scopeId,taskId){reads++;const found=rows.get(`${scopeId}/${taskId}`);return found?structuredClone(found):null;},
  async compareAndSwap(scopeId,taskId,etag,value){
   writes++;const key=`${scopeId}/${taskId}`,old=rows.get(key),active=hook;hook=null;
   if(active?.before)await active.before();
   if(active?.mode==='throw-before')throw new Error('Storage failed before writing.');
   if(active?.mode==='conflict')return false;
   if((old?.etag??null)!==etag)return false;
   rows.set(key,{etag:`version-${++version}`,value:structuredClone(value)});
   if(active?.after)await active.after();
   if(active?.mode==='throw-after')throw new Error('Lost write acknowledgement.');
   if(active?.mode==='invalid-ack')return undefined;
   return true;
  },
  next(options){hook=options;},
  peek(){return structuredClone([...rows.values()][0]?.value??null);},
  tamper(fn){const entry=[...rows.values()][0];fn(entry.value);entry.etag=`version-${++version}`;},
  get reads(){return reads;},get writes(){return writes;},
 };
}
function fixture({policy=POLICY,now=()=>new Date(NOW),storage=memoryStore()}={}){
 const ledger=createAggregateStageBudgetLedger({storage,policy,now});
 const reserve=(stage='planning',overrides={})=>ledger.reserve({identity:identity(stage),owner:OWNER,maximumNanoUsd:400,externalCarryNanoUsd:300,evidenceSha256:H,...overrides});
 const dispatch=reservation=>ledger.markDispatched({reservation,owner:OWNER,wireRequestSha256:reservation.identity.wireRequestSha256});
 const settle=(reservation,settledNanoUsd=100,evidenceSha256=H2)=>ledger.settle({reservation,owner:OWNER,settledNanoUsd,evidenceSha256});
 return {ledger,storage,reserve,dispatch,settle};
}

test('exact-threshold reservation uses aggregate carry and permits exactly one dispatch',async()=>{
 const {ledger,reserve,dispatch}=fixture();
 const held=await reserve('planning',{maximumNanoUsd:700});
 assert.equal(held.allowed,true);assert.equal(held.dispatchAllowed,false);
 assert.equal(held.budget.availableNanoUsd,0);assert.equal(held.budget.heldNanoUsd,700);
 const sent=await dispatch(held.reservation);assert.equal(sent.dispatchAllowed,true);
 assert.equal((await dispatch(held.reservation)).dispatchAllowed,false);
 const denied=await reserve('next',{maximumNanoUsd:1});
 assert.equal(denied.allowed,false);assert.equal(denied.budget.reason,'insufficient_budget');assert.equal(denied.budget.neededNanoUsd,1);
 assert.equal((await ledger.read()).budget.heldNanoUsd,700);
});

test('two independent workers racing for aggregate capacity cannot both reserve',async()=>{
 const storage=memoryStore(),one=fixture({storage}),two=fixture({storage});
 const results=await Promise.all([one.reserve('outline'),two.reserve('notes')]);
 assert.equal(results.filter(r=>r.allowed).length,1);
 assert.equal(results.filter(r=>r.budget.reason==='insufficient_budget').length,1);
 assert.equal((await one.ledger.read()).budget.heldNanoUsd,400);
 assert.equal(Object.keys(storage.peek().reservations).length,1);
});

test('first successful cross-action race atomically pins one parent even with capacity for both',async()=>{
 const storage=memoryStore(),one=fixture({storage}),two=fixture({storage});
 const other=identity('notes',{actionId:'66666666-6666-4666-8666-666666666666'});
 const results=await Promise.all([one.reserve('outline',{maximumNanoUsd:100}),two.reserve('notes',{identity:other,maximumNanoUsd:100})]);
 assert.equal(results.filter(r=>r.allowed).length,1);assert.equal(results.find(r=>!r.allowed).budget.reason,'task_parent_binding_conflict');
 const chosen=results.find(r=>r.allowed).reservation.identity,snapshot=await one.ledger.read();
 assert.deepEqual(snapshot.binding,{songId:chosen.songId,actionId:chosen.actionId,immutableSha256:chosen.immutableSha256});
 assert.equal(snapshot.budget.heldNanoUsd,100);assert.equal(Object.keys(storage.peek().reservations).length,1);
 assert.equal(Object.isFrozen(snapshot.binding),true);
});

test('denied reservation does not pin a parent and restart retains the eventual winning parent',async()=>{
 const storage=memoryStore(),first=fixture({storage});
 assert.equal((await first.ledger.read()).binding,null);
 await first.reserve('denied',{maximumNanoUsd:701});assert.equal((await first.ledger.read()).binding,null);
 const selected=identity('chosen',{actionId:'66666666-6666-4666-8666-666666666666'});
 assert.equal((await first.reserve('chosen',{identity:selected,maximumNanoUsd:100})).allowed,true);
 const restarted=fixture({storage}),snapshot=await restarted.ledger.read();assert.equal(snapshot.binding.actionId,selected.actionId);
 assert.equal((await restarted.reserve('old-parent',{maximumNanoUsd:100})).budget.reason,'task_parent_binding_conflict');
 const next={...selected,stage:'next',attemptId:'next-attempt'};
 assert.equal((await restarted.reserve('next',{identity:next,maximumNanoUsd:100})).allowed,true);
 assert.equal((await restarted.ledger.read()).budget.heldNanoUsd,200);
});

test('song, immutable parent and action remain pinned after settlement releases every held unit',async()=>{
 const {ledger,reserve,dispatch,settle}=fixture();const held=await reserve();await dispatch(held.reservation);await settle(held.reservation,0);
 for(const changed of [{actionId:'66666666-6666-4666-8666-666666666666'},{songId:'66666666-6666-4666-8666-666666666666'},{immutableSha256:H2}]){
  const denied=await reserve('other',{identity:identity('other',changed),maximumNanoUsd:1});assert.equal(denied.allowed,false);assert.equal(denied.budget.reason,'task_parent_binding_conflict');
 }
 assert.deepEqual((await ledger.read()).binding,{songId:SONG,actionId:ACTION,immutableSha256:H});
});

test('durable parent binding deletion, tamper and cross-record replacement fail closed after restart',async()=>{
 for(const mutation of [value=>{value.binding.actionId='66666666-6666-4666-8666-666666666666';},value=>{value.binding=null;value.bindingSha256=null;},value=>{value.bindingSha256=H;},value=>{delete value.binding;}]){
  const storage=memoryStore(),first=fixture({storage});await first.reserve();storage.tamper(mutation);
  await assert.rejects(fixture({storage}).ledger.read(),{code:'aggregate_budget_corrupt'});
 }
});

test('identical reservation race has one owner and never yields a second dispatch capability',async()=>{
 const storage=memoryStore(),one=fixture({storage}),two=fixture({storage});
 const [first,second]=await Promise.all([one.reserve(),two.reserve('planning',{owner:OWNER2})]);
 assert.equal([first,second].filter(r=>r.allowed).length,1);
 const winner=first.allowed?first:second,loser=first.allowed?second:first;
 assert.equal(loser.budget.reason,'reservation_owner_conflict');
 const replay=await one.reserve('planning',{owner:winner.reservation.owner});assert.equal(replay.allowed,false);
 assert.equal(replay.budget.reason,'reservation_already_exists');
 const changed=await one.reserve('planning',{owner:winner.reservation.owner,maximumNanoUsd:401});
 assert.equal(changed.budget.reason,'reservation_maximum_conflict');
 assert.equal((await one.ledger.read()).budget.heldNanoUsd,400);
});

test('lost reserve acknowledgement is re-read but cannot grant or reconstruct dispatch',async()=>{
 const {ledger,storage,reserve,dispatch}=fixture();storage.next({mode:'throw-after'});
 const result=await reserve();
 assert.equal(result.allowed,false);assert.equal(result.dispatchAllowed,false);
 assert.equal(result.budget.reason,'reservation_acknowledgement_unknown');assert.equal(storage.reads,2);
 assert.equal(result.reservation.state,'reserved');assert.equal(result.budget.heldNanoUsd,400);
 assert.equal((await dispatch(result.reservation)).dispatchAllowed,false);
 assert.equal((await reserve()).allowed,false);
 const readback=await ledger.readReservation(identity());assert.equal((await dispatch(readback.reservation)).dispatchAllowed,false);
});

test('invalid acknowledgement is treated as unknown rather than successful or conflicted',async()=>{
 const {storage,reserve,dispatch}=fixture();storage.next({mode:'invalid-ack'});
 const result=await reserve();assert.equal(result.allowed,false);assert.equal(result.budget.reason,'reservation_acknowledgement_unknown');
 assert.equal((await dispatch(result.reservation)).dispatchAllowed,false);assert.equal(storage.peek().reservations[result.reservation.reservationId].state,'reserved');
});

test('write failure before reservation does not manufacture a dispatch or saved reservation',async()=>{
 const {storage,reserve}=fixture();storage.next({mode:'throw-before'});
 const result=await reserve();assert.equal(result.allowed,false);assert.equal(result.reservation,null);assert.equal(storage.peek(),null);assert.equal(storage.reads,2);
});

test('lost dispatch acknowledgement retains full hold and cannot authorize a retry',async()=>{
 const {ledger,storage,reserve,dispatch}=fixture();const held=await reserve();storage.next({mode:'throw-after'});
 const unknown=await dispatch(held.reservation);
 assert.equal(unknown.dispatchAllowed,false);assert.equal(unknown.budget.reason,'dispatch_acknowledgement_unknown');
 assert.equal(unknown.reservation.state,'dispatched');assert.equal(unknown.budget.heldNanoUsd,400);
 assert.equal((await dispatch(held.reservation)).dispatchAllowed,false);
 const loaded=await ledger.readReservation(identity());assert.equal((await dispatch(loaded.reservation)).dispatchAllowed,false);
 const restarted=fixture({storage});assert.equal((await restarted.dispatch(unknown.reservation)).dispatchAllowed,false);
 assert.equal((await restarted.reserve()).allowed,false);
});

test('dispatch failure before write consumes capability rather than retrying an uncertain operation',async()=>{
 const {storage,reserve,dispatch}=fixture();const held=await reserve();storage.next({mode:'throw-before'});
 const result=await dispatch(held.reservation);assert.equal(result.dispatchAllowed,false);assert.equal(result.reservation.state,'reserved');
 assert.equal((await dispatch(held.reservation)).dispatchAllowed,false);assert.equal(result.budget.heldNanoUsd,400);
});

test('concurrent calls with the same original handle dispatch at most once',async()=>{
 const {reserve,dispatch}=fixture();const held=await reserve();
 const results=await Promise.all([dispatch(held.reservation),dispatch(held.reservation)]);
 assert.equal(results.filter(r=>r.dispatchAllowed).length,1);
});

test('genuine CAS conflicts may retry without creating a new owner or reservation',async()=>{
 const {storage,reserve,dispatch}=fixture();storage.next({mode:'conflict'});
 const held=await reserve();assert.equal(held.allowed,true);assert.equal(storage.writes,2);
 storage.next({mode:'conflict'});assert.equal((await dispatch(held.reservation)).dispatchAllowed,true);
 assert.equal(Object.keys(storage.peek().reservations).length,1);
});

test('unsettled dispatched stage and unused reservation retain the full hold forever',async()=>{
 let now=NOW;const {ledger,reserve,dispatch}=fixture({now:()=>new Date(now)});
 const held=await reserve();await dispatch(held.reservation);await reserve('never-dispatched',{maximumNanoUsd:300});
 now='2036-10-21T20:00:00.000Z';const snapshot=await ledger.read();
 assert.equal(snapshot.budget.heldNanoUsd,700);assert.equal(snapshot.budget.availableNanoUsd,0);assert.equal(snapshot.budget.reason,'policy_expired');
 assert.equal((await reserve('after-expiry',{maximumNanoUsd:0})).allowed,false);
});

test('settlement releases only proven difference and repeated identical proof releases nothing twice',async()=>{
 const {ledger,reserve,dispatch,settle}=fixture();const held=await reserve();await dispatch(held.reservation);
 const settled=await settle(held.reservation,125);assert.equal(settled.allowed,true);assert.equal(settled.dispatchAllowed,false);
 assert.equal(settled.budget.settledNanoUsd,125);assert.equal(settled.budget.heldNanoUsd,0);assert.equal(settled.budget.availableNanoUsd,575);
 for(let i=0;i<3;i++){const repeated=await settle(held.reservation,125);assert.equal(repeated.allowed,true);assert.equal(repeated.budget.reason,'settlement_already_recorded');}
 assert.equal((await ledger.read()).budget.availableNanoUsd,575);
});

test('lost settlement acknowledgement is safely reconciled by the exact same proof',async()=>{
 const {ledger,storage,reserve,dispatch,settle}=fixture();const held=await reserve();await dispatch(held.reservation);storage.next({mode:'throw-after'});
 const result=await settle(held.reservation,123);
 assert.equal(result.allowed,true);assert.equal(result.budget.reason,'settlement_confirmed_by_readback');assert.equal(result.dispatchAllowed,false);
 assert.equal((await settle(held.reservation,123)).budget.availableNanoUsd,577);
 const reread=await ledger.readReservation(identity());assert.equal(reread.dispatchAllowed,false);assert.equal((await dispatch(reread.reservation)).dispatchAllowed,false);
});

test('unknown settlement that did not write retries only the exact financial proof',async()=>{
 const {storage,reserve,dispatch,settle}=fixture();const held=await reserve();await dispatch(held.reservation);storage.next({mode:'throw-before'});
 const result=await settle(held.reservation,100);assert.equal(result.allowed,true);assert.equal(result.budget.settledNanoUsd,100);assert.equal(result.dispatchAllowed,false);
 assert.equal(storage.writes,4);assert.equal((await settle(held.reservation,100)).budget.availableNanoUsd,600);
});

test('transient failure writing a detected overrun cannot silently omit the durable fuse',async()=>{
 const {storage,reserve,dispatch,settle,ledger}=fixture();const held=await reserve();await dispatch(held.reservation);storage.next({mode:'throw-before'});
 const result=await settle(held.reservation,401);assert.equal(result.allowed,false);assert.equal(result.budget.reason,'safety_fuse_open');
 assert.equal(storage.writes,4);assert.equal((await ledger.read()).budget.heldNanoUsd,400);assert.ok(storage.peek().fuse);
});

test('completed-stage reconciliation from another instance settles but never dispatches',async()=>{
 const storage=memoryStore(),first=fixture({storage});const held=await first.reserve();await first.dispatch(held.reservation);
 const restarted=fixture({storage});const prior=await restarted.ledger.readReservation(identity());
 assert.equal(prior.budget.reason,'reconciliation_only');assert.equal((await restarted.dispatch(prior.reservation)).dispatchAllowed,false);
 const result=await restarted.settle(prior.reservation,50);assert.equal(result.allowed,true);assert.equal(result.budget.settledNanoUsd,50);
});

test('settlement after expiry can reconcile but no new stage may dispatch',async()=>{
 let now=NOW;const {reserve,dispatch,settle}=fixture({now:()=>now});const held=await reserve();await dispatch(held.reservation);
 now=POLICY.expiresAt;assert.equal((await settle(held.reservation,60)).allowed,true);
 assert.equal((await reserve('later')).budget.reason,'policy_expired');
});

test('expired pending reservation and expiry during dispatch CAS fail closed without releasing hold',async()=>{
 let now=NOW;const {storage,reserve,dispatch,ledger}=fixture({now:()=>now});const held=await reserve();
 storage.next({after:()=>{now=POLICY.expiresAt;}});
 const result=await dispatch(held.reservation);assert.equal(result.dispatchAllowed,false);assert.equal(result.budget.reason,'policy_expired');
 assert.equal((await ledger.read()).budget.heldNanoUsd,400);assert.equal((await dispatch(held.reservation)).dispatchAllowed,false);
});

test('wire evidence, owner, immutable identity, and capability must all match dispatch',async()=>{
 for(const mutation of [r=>({...r,owner:OWNER2}),r=>({...r,maximumNanoUsd:399}),r=>({...r,identity:{...r.identity,immutableSha256:H2}})]){
  const {ledger,reserve}=fixture();const held=await reserve();const altered=mutation(held.reservation);
  const denied=await ledger.markDispatched({reservation:altered,owner:OWNER,wireRequestSha256:H3});assert.equal(denied.dispatchAllowed,false);
 }
 const one=fixture();const held=await one.reserve();const denied=await one.ledger.markDispatched({reservation:held.reservation,owner:OWNER,wireRequestSha256:H2});
 assert.equal(denied.budget.reason,'wire_request_mismatch');assert.equal((await one.dispatch(held.reservation)).dispatchAllowed,false);
 const two=fixture();const other=await two.reserve();const ownerDenied=await two.ledger.markDispatched({reservation:other.reservation,owner:OWNER2,wireRequestSha256:H3});
 assert.equal(ownerDenied.budget.reason,'reservation_binding_mismatch');assert.equal(ownerDenied.budget.heldNanoUsd,400);
});

test('trusted lower carry can release settled external reserve, and each admitted snapshot remains exact',async()=>{
 const {storage,reserve}=fixture();const first=await reserve('outline',{maximumNanoUsd:600});
 const next=await reserve('notes',{maximumNanoUsd:200,externalCarryNanoUsd:100,evidenceSha256:H2});
 assert.equal(next.allowed,true);assert.equal(next.budget.availableNanoUsd,100);
 const values=Object.values(storage.peek().reservations);
 assert.equal(values.find(r=>r.identity.stage==='outline').externalCarryNanoUsd,300);
 assert.equal(values.find(r=>r.identity.stage==='outline').evidenceSha256,H);
 assert.equal(values.find(r=>r.identity.stage==='notes').externalCarryNanoUsd,100);
 assert.equal(values.find(r=>r.identity.stage==='notes').evidenceSha256,H2);
 assert.equal(first.reservation.externalCarryNanoUsd,300);
});

test('higher or stale conservative carry pauses admission and existing dispatch without freeing stages',async()=>{
 const {reserve,dispatch,ledger}=fixture();const first=await reserve('outline',{maximumNanoUsd:800,externalCarryNanoUsd:100});
 const denied=await reserve('next',{maximumNanoUsd:0,externalCarryNanoUsd:300});
 assert.equal(denied.allowed,false);assert.equal(denied.budget.reason,'external_carry_exceeds_budget');assert.equal(denied.budget.availableNanoUsd,0);
 assert.equal((await dispatch(first.reservation)).dispatchAllowed,false);assert.equal((await ledger.read()).budget.heldNanoUsd,800);
});

test('invalid or above-authority carry cannot reserve, while policy mutation never resets durable allowance',async()=>{
 const {storage,reserve}=fixture();await reserve();
 for(const carry of [-1,301,0.1,Number.MAX_SAFE_INTEGER+1,NaN,Infinity,'100'])await assert.rejects(reserve('bad',{externalCarryNanoUsd:carry}),{code:'aggregate_budget_invalid'});
 await assert.rejects(reserve('bad',{evidenceSha256:'missing'}),{code:'aggregate_budget_invalid'});
 for(const changes of [{ceilingNanoUsd:1001},{maximumExternalCarryNanoUsd:299},{expiresAt:'2027-10-22T20:00:00.000Z'},{policySha256:H2},{scopeSha256:H3}]){
  const altered=fixture({storage,policy:{...POLICY,...changes}});
  await assert.rejects(altered.ledger.read(),{code:'aggregate_budget_policy_drift'});
 }
 assert.equal(Object.keys(storage.peek().reservations).length,1);
});

test('overrun, fractional cost, invalid evidence, and contradictory settlement all open a durable fuse',async()=>{
 for(const [cost,evidence] of [[401,H2],[-1,H2],[0.1,H2],[NaN,H2],[Infinity,H2],['100',H2],[100,'bad']]){
  const {storage,reserve,dispatch,settle,ledger}=fixture();const held=await reserve();await dispatch(held.reservation);
  const result=await settle(held.reservation,cost,evidence);assert.equal(result.allowed,false);assert.equal(result.budget.reason,'safety_fuse_open');assert.equal(result.budget.heldNanoUsd,400);
  assert.equal((await reserve('blocked')).budget.reason,'safety_fuse_open');assert.equal((await ledger.read()).budget.heldNanoUsd,400);
  const restarted=fixture({storage});assert.equal((await restarted.ledger.read()).budget.reason,'safety_fuse_open');
 }
 const other=fixture();const held=await other.reserve();await other.dispatch(held.reservation);await other.settle(held.reservation,100);
 const conflict=await other.settle(held.reservation,100,H3);assert.equal(conflict.budget.heldNanoUsd,400);assert.equal(conflict.budget.settledNanoUsd,0);
});

test('conflicting settlement restores full maximum even when prior release has been consumed',async()=>{
 const {ledger,reserve,dispatch,settle}=fixture();const first=await reserve('first',{maximumNanoUsd:700});await dispatch(first.reservation);await settle(first.reservation,0);
 const second=await reserve('second',{maximumNanoUsd:700});assert.equal(second.allowed,true);
 const invalid=await settle(first.reservation,1);assert.equal(invalid.budget.heldNanoUsd,1400);assert.equal(invalid.budget.availableNanoUsd,0);
 const durable=await ledger.read();assert.equal(durable.budget.reason,'safety_fuse_open');assert.equal(durable.budget.heldNanoUsd,1400);
 assert.equal((await dispatch(second.reservation)).dispatchAllowed,false);
});

test('all arithmetic remains exact at MAX_SAFE_INTEGER, including fused over-cap totals',async()=>{
 const max=Number.MAX_SAFE_INTEGER,{ledger,reserve,dispatch,settle}=fixture({policy:{...POLICY,ceilingNanoUsd:max,maximumExternalCarryNanoUsd:0}});
 const first=await reserve('first',{maximumNanoUsd:max,externalCarryNanoUsd:0});assert.equal(first.budget.availableNanoUsd,0);
 await dispatch(first.reservation);await settle(first.reservation,0);
 await reserve('second',{maximumNanoUsd:max,externalCarryNanoUsd:0});
 const fused=await settle(first.reservation,1);assert.equal(fused.budget.heldNanoUsd,(2n*BigInt(max)).toString());
 assert.equal((await ledger.read()).budget.heldNanoUsd,'18014398509481982');
});

test('malformed policy, identity, and money are rejected without creating a ledger',async()=>{
 for(const policy of [{...POLICY,ceilingNanoUsd:1.1},{...POLICY,ceilingNanoUsd:Number.MAX_SAFE_INTEGER+1},{...POLICY,expiresAt:'not-a-date'},{...POLICY,unexpected:1},{...POLICY,policySha256:{toString:()=>H}}])assert.throws(()=>fixture({policy}),{code:'aggregate_budget_invalid'});
 const {storage,reserve}=fixture();
 for(const maximumNanoUsd of [-1,NaN,Infinity,0.01,Number.MAX_SAFE_INTEGER+1,'100'])await assert.rejects(reserve('bad',{maximumNanoUsd}),{code:'aggregate_budget_invalid'});
 for(const identityValue of [{...identity(),extra:1},{...identity(),songId:'bad'},{...identity(),stage:'x'.repeat(193)},{...identity(),requestSha256:'bad'}])await assert.rejects(reserve('bad',{identity:identityValue}),{code:'aggregate_budget_invalid'});
 assert.equal(storage.peek(),null);
});

test('stored reservation mutation and missing ETag fail closed instead of manufacturing availability',async()=>{
 const {storage,reserve,ledger}=fixture();await reserve();storage.tamper(value=>{Object.values(value.reservations)[0].identity.stage='changed';});
 await assert.rejects(ledger.read(),{code:'aggregate_budget_corrupt'});
 const broken=createAggregateStageBudgetLedger({policy:POLICY,storage:{readVersioned:async()=>({value:{}}),compareAndSwap:async()=>true}});
 await assert.rejects(broken.read(),{code:'aggregate_budget_unavailable'});
});

test('immutable maximum, carry evidence and owner tampering are detected on durable read',async()=>{
 for(const mutation of [record=>{record.maximumNanoUsd--;},record=>{record.externalCarryNanoUsd--;},record=>{record.evidenceSha256=H2;},record=>{record.owner=OWNER2;}]){
  const {storage,reserve,ledger}=fixture();await reserve();storage.tamper(value=>mutation(Object.values(value.reservations)[0]));
  await assert.rejects(ledger.read(),{code:'aggregate_budget_corrupt'});
 }
});

test('a valid integral maximum larger than the whole cap returns a concise budget denial',async()=>{
 const {reserve}=fixture();const denied=await reserve('too-large',{maximumNanoUsd:1001});
 assert.equal(denied.allowed,false);assert.equal(denied.budget.reason,'insufficient_budget');assert.equal(denied.budget.neededNanoUsd,1001);assert.equal(denied.budget.availableNanoUsd,700);
});

test('concurrent same-proof settlement never releases the same hold twice',async()=>{
 const storage=memoryStore(),one=fixture({storage}),two=fixture({storage});const held=await one.reserve();await one.dispatch(held.reservation);
 const results=await Promise.all([one.settle(held.reservation,100),two.settle(held.reservation,100)]);
 assert.ok(results.every(r=>r.allowed&&!r.dispatchAllowed));assert.equal((await one.ledger.read()).budget.availableNanoUsd,600);assert.equal((await one.ledger.read()).budget.settledNanoUsd,100);
});

test('a reserved stage cannot be settled without durable pre-dispatch evidence',async()=>{
 const {ledger,reserve,settle}=fixture();const held=await reserve();const denied=await settle(held.reservation,0);
 assert.equal(denied.allowed,false);assert.equal(denied.budget.reason,'reservation_not_dispatched');assert.equal((await ledger.read()).budget.heldNanoUsd,400);
});
