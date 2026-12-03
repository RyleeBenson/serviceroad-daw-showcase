// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {api,setup,SONG,ACTION,NATIVE,H2,hash,clone,denied} from './helpers/aggregate-uuid-fixture.mjs';

async function occupiedOutput({receiptSongId=SONG,reservationSongId=SONG,actionId=ACTION}={}) {
  const s=await setup({songId:receiptSongId,actionId}),identity=s.outputs[0];
  const financialIdentity={songId:receiptSongId,actionId,immutableSha256:s.record.immutableSha256,stage:'native_output:step-1',attemptId:identity.attemptId,requestSha256:hash(identity),wireRequestSha256:identity.requestHash};
  const owner='synthetic-output-case-owner',maximumNanoUsd=NATIVE.reservationNanoUsd;
  // Isolate carry from the separate parent-lookup bug. This constructs precisely
  // the native receipt shape, backed by an actual in-memory production ledger.
  const hold=await s.ledger.reserve({identity:financialIdentity,owner,maximumNanoUsd,...await api.conservativeAggregateCarry(s.policy,s.options)});
  assert.equal(hold.allowed,true);
  const financialReservation={schemaVersion:1,taskId:s.policy.taskId,policySha256:hash(s.policy),identity:financialIdentity,nativeIdentitySha256:hash(identity),owner,maximumNanoUsd,kind:'output'};
  financialReservation.receiptSha256=hash(financialReservation);
  const reservation={schemaVersion:1,policyId:NATIVE.id,policy:clone(NATIVE),policyHash:hash(NATIVE),songId:reservationSongId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey,claimNonce:'synthetic-output-claim',financialReservation,slot:5,reservationNanoUsd:NATIVE.reservationNanoUsd,createdAt:'2026-10-21T20:00:00.000Z'};
  s.slots[5]={reservation,settlement:null};
  return {...s,reservation,financialReservation};
}
const rehashReceipt = s => {const {receiptSha256,...body}=s.financialReservation;s.financialReservation.receiptSha256=hash(body);};

for(const [name,receiptSongId,reservationSongId] of [
  ['lowercase control',SONG,SONG],
  ['uppercase receipt, canonical outer reservation',SONG.toUpperCase(),SONG],
  ['mixed-case receipt, canonical outer reservation',SONG.replace('8cabc','8CaBc'),SONG],
]) test(`occupied output carry accepts the same valid Song UUID: ${name}`,async()=>{
  const s=await occupiedOutput({receiptSongId,reservationSongId}),before=hash(s.store.snapshot()),slotBefore=hash(s.slots);
  const carry=await api.conservativeAggregateCarry(s.policy,s.options),state=await s.ledger.read();
  assert.equal(carry.externalCarryNanoUsd,api.maximumAggregateCarry(s.policy));
  assert.equal(state.budget.heldNanoUsd,NATIVE.reservationNanoUsd);
  assert.equal(hash(s.store.snapshot()),before);assert.equal(hash(s.slots),slotBefore);
  assert.equal(s.financialReservation.identity.songId,receiptSongId);assert.equal(s.reservation.songId,reservationSongId);
});
for(const value of ['',null,123,'not-a-uuid','8cabc123-45de-0fab-8cde-123456789abc','8cabc123-45de-4fab-7cde-123456789abc',` ${SONG}`,`${SONG}\n`]) test(`malformed matching output Song IDs ${JSON.stringify(value)} are rejected`,async()=>{
  const s=await occupiedOutput(),before=hash(s.store.snapshot());s.financialReservation.identity.songId=value;s.reservation.songId=value;rehashReceipt(s);
  await assert.rejects(api.conservativeAggregateCarry(s.policy,s.options));assert.equal(hash(s.store.snapshot()),before);
});
for(const [name,change] of [
  ['different Song',s=>s.reservation.songId='9cabc123-45de-4fab-8cde-123456789abc'],
  ['different action',s=>s.financialReservation.identity.actionId='bb12cd34-56ef-4abc-8def-123456789abc'],
  ['different immutable hash',s=>s.financialReservation.identity.immutableSha256=H2],
  ['owner spelling',s=>s.financialReservation.owner=s.financialReservation.owner.toUpperCase()],
  ['different task',s=>s.financialReservation.taskId='ee12ab34-56cd-4ef0-9abc-123456789abc'],
  ['task spelling',s=>s.financialReservation.taskId=s.financialReservation.taskId.toUpperCase()],
  ['different request hash',s=>s.reservation.requestHash=H2],
  ['attempt spelling',s=>s.reservation.attemptId=s.reservation.attemptId.toUpperCase()],
  ['different policy hash',s=>s.financialReservation.policySha256=H2],
]) test(`output accounting still rejects ${name}`,async()=>{
  const s=await occupiedOutput(),before=hash(s.store.snapshot());change(s);rehashReceipt(s);
  await assert.rejects(api.conservativeAggregateCarry(s.policy,s.options));assert.equal(hash(s.store.snapshot()),before);
});
test('receipt hash itself is not case-folded',async()=>{
  const s=await occupiedOutput();s.financialReservation.receiptSha256=s.financialReservation.receiptSha256.toUpperCase();
  await assert.rejects(api.conservativeAggregateCarry(s.policy,s.options),denied('output_reservation_changed'));
});
