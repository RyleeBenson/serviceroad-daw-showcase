import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { WAVEFORM_ENGINE } from '../src/waveform-contract.mjs';
import { createWaveformBudget, validateWaveformBudgetPolicy, waveformAllocationMaximum } from '../src/waveform-budget.mjs';
import { createWaveformJobs } from '../src/waveform-jobs.mjs';

const hash = value => sha256Hex(stableJson(value)), id = value => stableUuid(value), H = 'a'.repeat(64), NOW = Date.parse('2026-10-28T01:00:00Z');
function fixture() {
  const request = { sourceAssetId: id('source'), sourceSha256: H, sourceRegion: { startSample: 576000, endSample: 1344000, sampleRateHz: 48000 }, mode: 'reconstruction', style: 'Original guitar recording', lyrics: '[instrumental]', seed: 831006, narSteps: 32 };
  const source = { assetId: request.sourceAssetId, sha256: H, region: request.sourceRegion, byteCount: 8000000, decodedSampleCount: 2000000 };
  const runtime = { jobResourceId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/fixture/providers/Microsoft.App/jobs/waveform', imageDigest: `sha256:${H}`, engineSha256: H, runnerSha256: H };
  const template = { containers: [{ name: 'fixture', env: [] }] };
  let policy = { schemaVersion: 'waveform-budget-policy-v1', taskId: id('budget-task'), authorizationEvidenceSha256: H, requestBinding: { ownerKey: H, songId: id('song'), requestSha256: hash(request), sourceSnapshotSha256: hash(source) }, runtime: { ...runtime, protocol: WAVEFORM_ENGINE.protocol, enginePin: hash(WAVEFORM_ENGINE), jobTemplateSha256: hash(template), hardJobTimeoutSeconds: 2700, allocationTailAllowanceSeconds: 900, rawNanoUsdPerReplicaSecond: 433000, headroomBasisPoints: 2000, rateEvidenceSha256: H, allocationEvidenceSha256: H }, costSnapshot: { asOf: new Date(NOW).toISOString(), validUntil: new Date(NOW + 86400000).toISOString(), taskPriorNanoUsd: 0, taskStandingUpperNanoUsdPerSecond: 1000, evidenceSha256: H }, otherAggregateExposure: { scope: 'all_other_aggregate_exposure', excludesTaskId: id('budget-task'), settledNanoUsd: 1000000000, outstandingMaximumNanoUsd: 0, furtherAdmissionMaximumNanoUsd: 0, coveredFrom: new Date(NOW).toISOString(), coveredUntil: new Date(NOW + 90000000).toISOString(), standingAccounting: 'task_standing_excluded', evidenceSha256: H }, taskCeilingNanoUsd: 4000000000, aggregateCeilingNanoUsd: 10000000000 };
  runtime.jobTemplate = template;
  let time = NOW, row = null, version = 0, lose = null;
  const storage = { async readVersioned() { return row && structuredClone(row); }, async compareAndSwap(scope, task, etag, value) { if ((row?.etag ?? null) !== etag) return false; row = { etag: String(++version), value: structuredClone(value) }; if (lose) { const error = lose; lose = null; throw error; } return true; } };
  let job = { id: id('job'), ownerKey: H, songId: id('song'), projectId: id('project'), idempotencyKey: 'fixture-request', request, requestHash: hash(request), source, sourcePlanRevisionId: null, enginePin: hash(WAVEFORM_ENGINE), status: 'running', dispatchAttempted: true, leaseUntil: NOW + 86400000 };
  const adapter = createWaveformBudget({ getPolicy: () => policy, storage, readJob: async () => structuredClone(job), now: () => time });
  job.financialBudget = adapter.bind(job);
  const sourceBytes = Buffer.from('synthetic selected WAV; no real inference');
  const wire = { schemaVersion: 'serviceroad.waveform.request.v1', jobId: job.id, mode: 'reconstruction', source: { path: 'input/source.wav', sha256: sha256Hex(sourceBytes), region: { startSample: 0, endSample: 768000, sampleRateHz: 48000 } }, sourceOriginal: { assetId: source.assetId, sha256: source.sha256, region: source.region }, style: request.style, lyrics: request.lyrics, seed: request.seed, narSteps: request.narSteps };
  function executionTemplate(wireHash) { const result = structuredClone(template); result.containers[0].env = [{ name: 'WAVEFORM_OUTPUT_PREFIX', value: `waveform-jobs/v1/outputs/${job.id}/` }, { name: 'WAVEFORM_REQUEST_BLOB', value: `waveform-jobs/v1/requests/${job.id}/request.json` }, { name: 'WAVEFORM_REQUEST_SHA256', value: wireHash }]; return result; }
  function input() { const requestBytes = Buffer.from(JSON.stringify(wire)); return { job, prepared: { request: wire, requestSha256: sha256Hex(requestBytes) }, requestBytes, sourceBytes, runtime, qualified: { qualified: true, hardJobTimeoutSeconds: 2700, jobTemplateSha256: hash(template) }, executionTemplate: executionTemplate(sha256Hex(requestBytes)), slotToken: id('slot') }; }
  function release(receipt, status = 'Succeeded') { const executed = executionTemplate(receipt.reservation.identity.wireRequestSha256); return { schemaVersion: 1, jobResourceId: runtime.jobResourceId.toLowerCase(), owner: { lane: 'waveform', jobId: job.id, token: receipt.slotToken, requestSha256: receipt.reservation.identity.wireRequestSha256, executionTemplate: executed }, proof: { basis: 'exact_arm_terminal', executionId: `${runtime.jobResourceId}/executions/one`, executionName: 'one', executionStatus: status, templateSha256: hash(executed) } }; }
  return { adapter, input, release, wire, runtime, storage, source, request, get job() { return job; }, get policy() { return policy; }, setPolicy(p) { policy = p; }, advance(ms) { time += ms; }, loseNext() { lose = new Error('Synthetic lost CAS ACK'); }, peek() { return structuredClone(row?.value); } };
}

test('synthetic policy prices one complete allocation, not input seconds or text stages', async () => {
  const f = fixture();
  assert.equal(waveformAllocationMaximum(f.policy), 1870560000);
  const ticket = await f.adapter.reserve(f.input());
  assert.equal(ticket.receipt.reservation.maximumNanoUsd, 1870560000);
  assert.equal(f.peek().externalCarryNanoUsd, 3600000);
  assert.equal(Object.keys(f.peek().reservations).length, 1);
  await ticket.beforeDispatch();
  await assert.rejects(ticket.beforeDispatch(), /dispatch_capability_unavailable/);
});

test('absent, malformed, stale or changed server policy fails closed without issuing authority', async () => {
  const f = fixture();
  for (const policy of [null, {}, { ...f.policy, surprise: true }]) { f.setPolicy(policy); assert.throws(() => f.adapter.assertBound(f.job)); }
  const g = fixture(); g.advance(86400000); assert.throws(() => g.adapter.bind(g.job), /cost_snapshot_stale/);
  const h = fixture(); h.policy.runtime.rawNanoUsdPerReplicaSecond++; assert.throws(() => h.adapter.assertBound(h.job), /policy_changed/);
  assert.throws(() => validateWaveformBudgetPolicy({ ...fixture().policy, taskCeilingNanoUsd: -1 }));
});

test('complete maximum and elapsed standing must fit BOTH task and aggregate headroom', async () => {
  for (const kind of ['task', 'aggregate']) {
    const f = fixture();
    if (kind === 'task') f.policy.taskCeilingNanoUsd = 1874000000;
    else f.policy.aggregateCeilingNanoUsd = f.policy.otherAggregateExposure.settledNanoUsd + 1874000000;
    assert.throws(() => f.adapter.bind(f.job), /complete_allocation_exceeds_budget/);
  }
  const f = fixture(); f.policy.taskCeilingNanoUsd = 1874560000; f.job.financialBudget = f.adapter.bind(f.job);
  const held = await f.adapter.reserve(f.input()); f.advance(500000);
  await assert.rejects(held.beforeDispatch(), /external_carry_exceeds_budget/);
  assert.equal(Object.values(f.peek().reservations)[0].state, 'reserved');
});

test('outside-task envelope must include all outstanding and possible admissions through the allocation horizon', async () => {
  // These hashes and finite maxima are synthetic assumptions, NOT evidence of
  // live cross-lane isolation, actual spend, or a certified global dollar cap.
  for (const mutate of [p => { delete p.otherAggregateExposure; }, p => { p.otherAggregateExposure.furtherAdmissionMaximumNanoUsd = null; }, p => { p.otherAggregateExposure.coveredUntil = p.costSnapshot.validUntil; }, p => { p.otherAggregateExposure.standingAccounting = 'already_included'; }, p => { p.otherAggregateExposure.excludesTaskId = id('unrelated'); }]) {
    const f = fixture(); mutate(f.policy); assert.throws(() => f.adapter.bind(f.job));
  }
  const f = fixture(); f.policy.otherAggregateExposure.outstandingMaximumNanoUsd = 2000000000; f.policy.otherAggregateExposure.furtherAdmissionMaximumNanoUsd = 6000000000;
  assert.throws(() => f.adapter.bind(f.job), /complete_allocation_exceeds_budget/);
  const g = fixture(); g.policy.otherAggregateExposure.outstandingMaximumNanoUsd = 2000000000; g.policy.otherAggregateExposure.furtherAdmissionMaximumNanoUsd = 5000000000; g.job.financialBudget = g.adapter.bind(g.job);
  await g.adapter.reserve(g.input()); assert.equal(g.peek().policy.ceilingNanoUsd, 2000000000); assert.equal(g.peek().externalCarryNanoUsd, 3600000);
});

test('owner, Song, request, exact range and whole source evidence cannot be rebound', async () => {
  for (const mutate of [j => { j.ownerKey = 'b'.repeat(64); }, j => { j.songId = id('other'); }, j => { j.request.style += 'changed'; }, j => { j.source.region.startSample++; }, j => { j.source.decodedSampleCount++; }, j => { j.enginePin = H; }]) {
    const f = fixture(); mutate(f.job); await assert.rejects(f.adapter.reserve(f.input())); assert.equal(f.peek(), undefined);
  }
});

test('native wire/source bytes and qualified runtime must match independently', async () => {
  for (const mutate of [i => { i.prepared.request.style = 'switched'; }, i => { i.sourceBytes = Buffer.from('wrong'); }, i => { i.qualified.hardJobTimeoutSeconds = 600; }, i => { i.runtime.runnerSha256 = 'b'.repeat(64); }, i => { i.prepared.request.sourceOriginal.region = { startSample: 0, endSample: 768000, sampleRateHz: 48000 }; }]) {
    const f = fixture(), input = f.input(); mutate(input); await assert.rejects(f.adapter.reserve(input)); assert.equal(f.peek(), undefined);
  }
});

test('concurrent reservations/new UI identities cannot mint another task allowance', async () => {
  const f = fixture(); const results = await Promise.allSettled([f.adapter.reserve(f.input()), f.adapter.reserve(f.input())]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1); assert.equal(Object.keys(f.peek().reservations).length, 1);
  f.job.id = id('different-ui-key'); f.job.financialBudget = f.adapter.bind(f.job); f.wire.jobId = f.job.id;
  await assert.rejects(f.adapter.reserve(f.input()), /task_parent_binding_conflict/);
});

test('the first CAS pins native wire bytes as well as the job, and altered execution templates fail', async () => {
  const f = fixture(); await f.adapter.reserve(f.input());
  const changed = f.input(); changed.sourceBytes = Buffer.from('different internally consistent canonical source');
  changed.prepared.request.source.sha256 = sha256Hex(changed.sourceBytes); changed.requestBytes = Buffer.from(JSON.stringify(changed.prepared.request)); changed.prepared.requestSha256 = sha256Hex(changed.requestBytes);
  changed.executionTemplate.containers[0].env.find(e => e.name === 'WAVEFORM_REQUEST_SHA256').value = changed.prepared.requestSha256;
  await assert.rejects(f.adapter.reserve(changed), /task_parent_binding_conflict/); assert.equal(Object.keys(f.peek().reservations).length, 1);
  const g = fixture(), input = g.input(); input.executionTemplate.containers[0].env[0].value = 'different/output';
  await assert.rejects(g.adapter.reserve(input), /execution_template_changed/); assert.equal(g.peek(), undefined);
});

test('unknown reservation or dispatch CAS retains full maximum and cannot recreate capability', async () => {
  const f = fixture(); f.loseNext(); await assert.rejects(f.adapter.reserve(f.input()), /reservation_acknowledgement_unknown/);
  await assert.rejects(f.adapter.reserve(f.input()), /reservation_already_exists|reservation_owner_conflict/);
  assert.equal(Object.values(f.peek().reservations)[0].maximumNanoUsd, 1870560000);
  const g = fixture(), held = await g.adapter.reserve(g.input()); g.loseNext(); await assert.rejects(held.beforeDispatch(), /dispatch_acknowledgement_unknown/);
  await assert.rejects(held.beforeDispatch(), /dispatch_capability_unavailable/); assert.equal(Object.values(g.peek().reservations)[0].state, 'dispatched');
});

test('completed or cancelled parent denies new dispatch without releasing reservation', async () => {
  for (const mutate of [j => { j.status = 'completed'; }, j => { j.cancelRequested = true; }, j => { j.recoveryOnly = true; }, j => { j.leaseUntil = NOW; }]) {
    const f = fixture(), held = await f.adapter.reserve(f.input()); mutate(f.job); await assert.rejects(held.beforeDispatch(), /parent_not_dispatchable/);
    assert.equal(Object.values(f.peek().reservations)[0].state, 'reserved');
  }
});

test('only exact ARM terminal allocation proof settles full max; duplicate is safe and conflict fuses', async () => {
  const f = fixture(), held = await f.adapter.reserve(f.input()); await held.beforeDispatch(); f.job.status = 'completed';
  await assert.rejects(f.adapter.settle(f.job, held.receipt, { status: 'completed' }), /allocation_terminal_unverified/);
  const proof = f.release(held.receipt); await f.adapter.settle(f.job, held.receipt, proof); await f.adapter.settle(f.job, held.receipt, proof);
  const record = Object.values(f.peek().reservations)[0]; assert.equal(record.state, 'settled'); assert.equal(record.settledNanoUsd, record.maximumNanoUsd);
  f.advance(86400000); assert.equal((await f.adapter.pendingJob()).id, f.job.id); // stale policy still reconciles
  await f.adapter.settle(f.job, held.receipt, f.release(held.receipt, 'Failed'));
  assert.equal(f.peek().fuse.reason, 'conflicting_settlement_evidence');
});

test('new direct jobs require policy; historical same-key replay and reads do not fabricate binding', async () => {
  const f = fixture(); let state = { version: 1, jobs: [], worker: null }, etag = 0;
  const store = { async readVersioned() { return { etag: String(etag), value: structuredClone(state) }; }, async compareAndSwap(e, v) { if (e !== String(etag)) return false; state = structuredClone(v); etag++; return true; }, async readArchive() { return null; } };
  const jobs = createWaveformJobs({ store, enabled: true, now: () => NOW, financialBudget: f.adapter });
  await jobs.reportWorker({ workerId: 'synthetic', runtime: { synthetic: true }, ready: true });
  const input = { ownerKey: H, songId: id('song'), projectId: id('project'), request: f.request, source: f.source, idempotencyKey: 'direct-ui-request' };
  const started = await jobs.start(input); assert.ok(state.jobs[0].financialBudget); assert.equal(started.job.financialBudget, undefined);
  f.setPolicy(null); assert.equal((await jobs.start({ ...input, source: undefined })).reused, true); assert.equal((await jobs.get({ ownerKey: H, songId: id('song'), jobId: started.job.id })).id, started.job.id);
  await assert.rejects(jobs.start({ ...input, idempotencyKey: 'different-request' }), /policy_unavailable/);
  delete state.jobs[0].financialBudget; assert.equal((await jobs.start(input)).reused, true); assert.equal(state.jobs[0].financialBudget, undefined);
});
