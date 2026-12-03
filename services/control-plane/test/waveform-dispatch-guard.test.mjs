import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { WAVEFORM_ENGINE } from '../src/waveform-contract.mjs';
import { createWaveformDispatchGuard } from '../src/waveform-dispatch-guard.mjs';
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
  const adapter = createWaveformDispatchGuard({ getCostMetadata: () => policy, storage, readJob: async () => structuredClone(job), now: () => time });
  job.financialBudget = adapter.bind(job);
  const sourceBytes = Buffer.from('synthetic selected WAV; no real inference');
  const wire = { schemaVersion: 'serviceroad.waveform.request.v1', jobId: job.id, mode: 'reconstruction', source: { path: 'input/source.wav', sha256: sha256Hex(sourceBytes), region: { startSample: 0, endSample: 768000, sampleRateHz: 48000 } }, sourceOriginal: { assetId: source.assetId, sha256: source.sha256, region: source.region }, style: request.style, lyrics: request.lyrics, seed: request.seed, narSteps: request.narSteps };
  function executionTemplate(wireHash) { const result = structuredClone(template); result.containers[0].env = [{ name: 'WAVEFORM_OUTPUT_PREFIX', value: `waveform-jobs/v1/outputs/${job.id}/` }, { name: 'WAVEFORM_REQUEST_BLOB', value: `waveform-jobs/v1/requests/${job.id}/request.json` }, { name: 'WAVEFORM_REQUEST_SHA256', value: wireHash }]; return result; }
  function input() { const requestBytes = Buffer.from(JSON.stringify(wire)); return { job, prepared: { request: wire, requestSha256: sha256Hex(requestBytes) }, requestBytes, sourceBytes, runtime, qualified: { qualified: true, hardJobTimeoutSeconds: 2700, jobTemplateSha256: hash(template) }, executionTemplate: executionTemplate(sha256Hex(requestBytes)), slotToken: id('slot') }; }
  function release(receipt, status = 'Succeeded') { const executed = executionTemplate(receipt.reservation.identity.wireRequestSha256); return { schemaVersion: 1, jobResourceId: runtime.jobResourceId.toLowerCase(), owner: { lane: 'waveform', jobId: job.id, token: receipt.slotToken, requestSha256: receipt.reservation.identity.wireRequestSha256, executionTemplate: executed }, proof: { basis: 'exact_arm_terminal', executionId: `${runtime.jobResourceId}/executions/one`, executionName: 'one', executionStatus: status, templateSha256: hash(executed) } }; }
  return { adapter, input, release, wire, runtime, storage, source, request, get job() { return job; }, get policy() { return policy; }, setPolicy(p) { policy = p; }, advance(ms) { time += ms; }, loseNext() { lose = new Error('Synthetic lost CAS ACK'); }, peek() { return structuredClone(row?.value); } };
}


test('normal admission accepts absent malformed expired changed and exceeded financial metadata', async () => {
  for (const metadata of [null, {}, 'broken-json', { taskCeilingNanoUsd: 0 }, { costSnapshot: { validUntil: '2000-01-01' } }]) {
    const f = fixture(); f.setPolicy(metadata);
    f.job.financialBudget = f.adapter.bind(f.job);
    const ticket = await f.adapter.reserve(f.input()); await ticket.beforeDispatch();
    assert.equal(ticket.receipt.cost.actualChargeNanoUsd, null);
    assert.equal(f.peek(), undefined);
    await assert.rejects(ticket.beforeDispatch(), /dispatch_capability_unavailable/);
  }
});
test('any newly selected valid source and range binds without environment mutation', async () => {
  const f = fixture(); f.job.id = id('second-job'); f.job.request.style = 'Instrumental guitar.';
  f.job.requestHash = hash(f.job.request); f.job.source.decodedSampleCount += 48000;
  f.job.financialBudget = f.adapter.bind(f.job); f.adapter.assertBound(f.job);
  assert.equal(f.job.financialBudget.schemaVersion, 'waveform-integrity-v1');
});
test('cost estimate is labeled historical planning only, never actual charge or cap', async () => {
  const f = fixture(); f.policy.taskCeilingNanoUsd = 0; f.advance(999999999);
  const ticket = await f.adapter.reserve(f.input());
  assert.equal(ticket.receipt.cost.estimatedExecutionNanoUsd, 1169100000);
  assert.equal(ticket.receipt.cost.actualChargeNanoUsd, null);
  assert.equal(ticket.receipt.cost.status, 'historical_rate_estimate');
});
test('owner source request and engine mutations remain rejected', async () => {
  for (const mutate of [j => j.ownerKey = 'b'.repeat(64), j => j.songId = id('other'), j => j.request.style += 'changed', j => j.source.decodedSampleCount++, j => j.enginePin = H]) {
    const f = fixture(); mutate(f.job); await assert.rejects(f.adapter.reserve(f.input()));
  }
});
test('wire bytes source and execution template corruption remain rejected', async () => {
  for (const mutate of [i => i.sourceBytes = Buffer.from('wrong'), i => i.requestBytes = Buffer.from('{}'), i => i.executionTemplate.containers[0].env[0].value = 'wrong', i => i.qualified.qualified = false, i => i.qualified.hardJobTimeoutSeconds = 999999]) {
    const f = fixture(), i = f.input(); mutate(i); await assert.rejects(f.adapter.reserve(i));
  }
});
test('fresh parent cancellation completion recovery and lease expiry prevent dispatch', async () => {
  for (const mutate of [j => j.cancelRequested = true, j => j.status = 'completed', j => j.recoveryOnly = true, j => j.leaseUntil = NOW]) {
    const f = fixture(), ticket = await f.adapter.reserve(f.input()); mutate(f.job); await assert.rejects(ticket.beforeDispatch(), /parent_not_dispatchable/);
  }
});
test('default job factory creates normal integrity bindings without a policy', async () => {
  const f = fixture(); let state = { version: 1, jobs: [], worker: null }, etag = 0;
  const store = { async readVersioned() { return { etag: String(etag), value: structuredClone(state) }; }, async compareAndSwap(e, v) { if (e !== String(etag)) return false; state = structuredClone(v); etag++; return true; }, async readArchive() { return null; } };
  const jobs = createWaveformJobs({ store, enabled: true, now: () => NOW });
  await jobs.reportWorker({ workerId: 'synthetic', runtime: {}, ready: true });
  const input = { ownerKey: H, songId: id('song'), projectId: id('project'), request: f.request, source: f.source, idempotencyKey: 'normal-new-request' };
  await jobs.start(input); assert.equal(state.jobs[0].financialBudget.schemaVersion, 'waveform-integrity-v1');
  assert.equal((await jobs.start(input)).reused, true);
  await jobs.start({ ...input, idempotencyKey: 'normal-second-request', request: { ...f.request, style: 'Different guitar' } });
  assert.equal(state.jobs.length, 2);
});

test('throwing or asynchronous cost metadata cannot delay normal dispatch', async () => {
  for (const getCostMetadata of [() => { throw new Error('monitor unavailable'); }, () => new Promise(() => {})]) {
    const f = fixture();
    const adapter = createWaveformDispatchGuard({ getCostMetadata, readJob: async () => structuredClone(f.job), now: () => NOW });
    const ticket = await adapter.reserve(f.input()); await ticket.beforeDispatch();
    assert.equal(ticket.receipt.cost.status, 'unavailable');
    assert.equal(adapter.pendingJob, undefined);
  }
});
test('retained legacy binding recovers without current policy or rewriting historical bytes', async () => {
  const { createWaveformBudget } = await import('../src/waveform-budget.mjs');
  const f = fixture(), legacy = createWaveformBudget({ getPolicy: () => f.policy, now: () => NOW });
  f.job.financialBudget = legacy.bind(f.job); const original = stableJson(f.job.financialBudget); f.setPolicy(null);
  const ticket = await f.adapter.reserve(f.input()); await ticket.beforeDispatch();
  assert.equal(stableJson(f.job.financialBudget), original);
});
test('configured production runtime selects integrity-only default, no budget adapter', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/waveform-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /createWaveformDispatchGuard\(/); assert.doesNotMatch(source, /createWaveformBudget\(/);
});
