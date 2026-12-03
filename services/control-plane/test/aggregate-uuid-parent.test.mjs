// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {api,setup,SONG,ACTION,TASK,H2,clone,hash,env,denied} from './helpers/aggregate-uuid-fixture.mjs';

test('lowercase alphabetic parent IDs resolve from the canonical ledger binding',async()=>{
  const s=await setup(),before=hash(s.store.snapshot()),context=await api.configuredAggregateTaskContext(s.options);
  assert.equal(context.record.songId,SONG);assert.equal(context.record.id,ACTION);
  assert.equal(s.parentReads.length,1);assert.equal(hash(s.store.snapshot()),before);
});
for(const [name,songId,actionId] of [
  ['uppercase Song',SONG.toUpperCase(),ACTION],
  ['uppercase action',SONG,ACTION.toUpperCase()],
  ['mixed-case Song and action',SONG.replace('8cabc','8CaBc'),ACTION.replace('ab12cd','Ab12Cd')],
]) test(`${name} resolves without rewriting retained identity or financial hashes`,async()=>{
  const s=await setup({songId,actionId}),before=hash(s.store.snapshot()),recordBefore=hash(s.record);
  const context=await api.configuredAggregateTaskContext(s.options);
  assert.equal(s.parentReads.length,1);assert.deepEqual(s.parentReads[0],{songId:SONG,actionId:ACTION,immutableSha256:s.record.immutableSha256});
  assert.equal(context.record.songId,songId);assert.equal(context.record.id,actionId);
  assert.equal(hash(s.record),recordBefore);assert.equal(hash(s.store.snapshot()),before);
});
for(const field of ['songId','id']) for(const value of ['',null,123,'not-a-uuid','8cabc123-45de-0fab-8cde-123456789abc','8cabc123-45de-4fab-7cde-123456789abc',` ${SONG}`,`${SONG}\n`]) test(`malformed ${field} ${JSON.stringify(value)} is rejected`,async()=>{
  const s=await setup(),before=hash(s.store.snapshot());s.record[field]=value;
  await assert.rejects(api.configuredAggregateTaskContext(s.options));assert.equal(hash(s.store.snapshot()),before);
});
for(const [field,value] of [['songId','9cabc123-45de-4fab-8cde-123456789abc'],['id','bb12cd34-56ef-4abc-8def-123456789abc'],['immutableSha256',H2]]) test(`different ${field} cannot substitute for the retained parent`,async()=>{
  const s=await setup(),before=hash(s.store.snapshot());s.record[field]=value;
  await assert.rejects(api.configuredAggregateTaskContext(s.options),denied('parent_binding_unavailable'));assert.equal(hash(s.store.snapshot()),before);
});
for(const [name,change] of [
  ['owner subject case',s=>s.record.immutable.executionIdentity.subject='Synthetic-case-sensitive-owner'],
  ['request bytes',s=>s.record.immutable.request.message+=' Changed.'],
  ['immutable binding',s=>s.record.financialBudget.immutableSha256=H2],
  ['task identity',s=>s.record.financialBudget.taskId='ee12ab34-56cd-4ef0-9abc-123456789abc'],
  ['task spelling',s=>s.record.financialBudget.taskId=s.record.financialBudget.taskId.toUpperCase()],
  ['financial policy hash',s=>s.record.financialBudget.policySha256=H2],
  ['financial binding hash',s=>s.record.financialBudget.bindingSha256=H2],
]) test(`${name} stays exact and fail closed`,async()=>{
  const s=await setup(),before=hash(s.store.snapshot());change(s);
  await assert.rejects(api.configuredAggregateTaskContext(s.options));assert.equal(hash(s.store.snapshot()),before);
});
test('a different configured task cannot reuse the old durable task ledger',async()=>{
  const s=await setup(),policy=clone(s.policy);policy.taskId='ee12ab34-56cd-4ef0-9abc-123456789abc';s.options.aggregateBudgetEnv=env(policy);
  await assert.rejects(api.configuredAggregateTaskContext(s.options),error=>error.code==='aggregate_budget_policy_drift');
});
test('configured policy evidence and hashes remain case-sensitive',async()=>{
  const s=await setup(),policy=clone(s.policy);policy.authorizationEvidenceSha256=policy.authorizationEvidenceSha256.toUpperCase();s.options.aggregateBudgetEnv=env(policy);
  await assert.rejects(api.configuredAggregateTaskContext(s.options));
});
test('a missing parent remains unavailable',async()=>{
  const s=await setup();s.options.aggregateReadParent=async()=>null;
  await assert.rejects(api.configuredAggregateTaskContext(s.options),denied('parent_binding_unavailable'));
});
