import { syntheticContinuationRuntime, syntheticContinuationRequest } from './fixtures/continuation-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContinuationJobStore } from '../src/continuation-job-store.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { validateContinuationRequest, validateContinuationSource, CONTINUATION_LIMITS } from '../src/continuation-contract.mjs';
import { dispatchContinuationRoute } from '../src/continuation-api.mjs';
import { loadContinuationWorkerConfig, continuationDispatchAuthorized, continuationRuntimeQualified } from '../src/continuation-worker-config.mjs';
import { runContinuationJob } from '../src/continuation-worker-core.mjs';

const songId = '11111111-1111-4111-8111-111111111111', projectId = '22222222-2222-4222-8222-222222222222', assetId = '33333333-3333-4333-8333-333333333333';
const request = () => syntheticContinuationRequest(assetId);
const asset = { id: assetId, sha256: 'a'.repeat(64), byteCount: 5898028 };
const source = { decodeSampleRateHz: 48000, sampleCount: 1474496 };
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'continuation-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  let time = 1000000;
  const store = createContinuationJobStore({ production: false, rootDirectory: root });
  const jobs = createContinuationJobs({ store, enabled: true, now: () => time, ...overrides });
  await jobs.reportWorker({ workerId: 'test-worker', runtime: syntheticContinuationRuntime(), ready: true });
  const start = (key = 'request-0001', req = request()) => jobs.start({ ownerKey: 'owner', songId, projectId, request: req, source: validateContinuationSource({songId,request:req,asset,source}), conditioning: {source: validateContinuationSource({songId,request:req,asset,source})}, idempotencyKey: key });
  return { root, store, jobs, start, advance: ms => { time += ms; }, now: () => time };
}
test('disabled capability never reads storage or pretends to have GPU', async () => {
  const jobs = createContinuationJobs({ enabled: false, store: { readVersioned() { throw new Error('unexpected'); } } });
  const c = await jobs.capabilities(); assert.equal(c.enabled, false); assert.equal(c.mode, 'continue_recording'); assert.equal(c.qualification.nativeRuntime, false);
});
test('local store CAS preserves concurrent updates and reopened jobs', async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.start(), f.start(), f.start()]);
  assert.equal(new Set(results.map(x => x.job.id)).size, 1);
  const reopened = createContinuationJobs({ store: createContinuationJobStore({ production: false, rootDirectory: f.root }), now: f.now });
  assert.equal((await reopened.list({ ownerKey: 'owner', songId })).length, 1);
  assert.equal((await reopened.list({ ownerKey: 'other', songId })).length, 0);
});
test('same key reconciles without rerun and changed request conflicts', async t => {
  const f = await fixture(t), first = await f.start();
  f.advance(999999); // stale worker does not block returning existing job
  const second = await f.start(); assert.equal(second.reused, true); assert.equal(second.job.id, first.job.id);
  await assert.rejects(f.start('request-0001', { ...request(), style: 'Different style' }), e => e.code === 'idempotency_conflict');
});
test('bounded queue admits four requests and rejects the fifth', async t => {
  const f = await fixture(t);
  // Capacity does not promise that competing local fsync writers all finish
  // inside one bounded CAS retry budget. Concurrency is covered separately.
  for (let i = 0; i < 4; i++) await f.start(`request-00${i}`);
  const admitted = await f.jobs.list({ ownerKey: 'owner', songId });
  assert.equal(admitted.length, 4); assert.equal(new Set(admitted.map(job => job.id)).size, 4);
  await assert.rejects(f.start('request-005'), e => e.status === 429 && e.code === 'continuation_queue_full');
});
test('local CAS contention fails boundedly and same-key reconciliation preserves queue capacity', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) await f.start(`request-00${i}`);
  // An in-progress local write owns this exclusive lock. Hold it without a
  // timer so the result is independent of filesystem speed or CI scheduling.
  const lock = path.join(f.root, 'ledger.json.lock');
  await writeFile(lock, 'controlled-test-writer', { flag: 'wx', mode: 0o600 });
  try {
    await assert.rejects(f.start('request-003'), e => e.status === 503 && e.code === 'continuation_store_busy');
    const retained = await f.jobs.list({ ownerKey: 'owner', songId });
    assert.equal(retained.length, 3); assert.ok(retained.every(job => job.dispatchAttempted === false));
    assert.deepEqual(await f.jobs.list({ ownerKey: 'owner', songId, idempotencyKey: 'request-003' }), []);
  } finally { await unlink(lock); }
  const fourth = await f.start('request-003'), replay = await f.start('request-003');
  assert.equal(replay.reused, true); assert.equal(replay.job.id, fourth.job.id);
  assert.equal((await f.jobs.list({ ownerKey: 'owner', songId })).length, 4);
  await assert.rejects(f.start('request-004'), e => e.status === 429 && e.code === 'continuation_queue_full');
});
test('only one worker can claim and uncertain lease expiry does not relaunch inference', async t => {
  const f = await fixture(t); await f.start(); await f.start('request-0002');
  const claims = await Promise.all([f.jobs.claim('one'), f.jobs.claim('two')]);
  assert.equal(claims.filter(Boolean).length, 1);
  const claim = claims.find(Boolean); await f.jobs.arm(claim.id, claim.leaseToken);
  f.advance(CONTINUATION_LIMITS.leaseMs + 1);
  assert.equal(await f.jobs.claim('replacement'), null);
  const visible = await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id }); assert.equal(visible.status, 'recovery_required');
  await assert.rejects(f.jobs.heartbeat(claim.id, claim.leaseToken), e => e.code === 'continuation_lease_lost');
});
test('queued cancellation is durable; running cancellation awaits process stop', async t => {
  const f = await fixture(t), a = await f.start();
  assert.equal((await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: a.job.id })).status, 'cancelled');
  await f.start('request-0002'); const claim = await f.jobs.claim('one'); await f.jobs.arm(claim.id, claim.leaseToken);
  const cancelled = await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: claim.id }); assert.equal(cancelled.status, 'running'); assert.equal(cancelled.cancelRequested, true);
  await f.jobs.stop(claim.id, claim.leaseToken, { cancelled: true });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'cancelled');
});
test('expired proven-unarmed claim safely requeues, or respects queued cancellation', async t => {
  const f = await fixture(t); await f.start(); const original = await f.jobs.claim('crashed-before-arm');
  f.advance(CONTINUATION_LIMITS.leaseMs + 1); const next = await f.jobs.claim('replacement');
  assert.equal(next.id, original.id); assert.equal(next.dispatchAttempted, false); assert.notEqual(next.leaseToken, original.leaseToken);
  await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: next.id }); f.advance(CONTINUATION_LIMITS.leaseMs + 1);
  assert.equal(await f.jobs.claim('another'), null); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: next.id })).status, 'cancelled');
});
test('artifact persistence failure recovers existing GPU output rather than inference', async t => {
  const f = await fixture(t); await f.start(); let claim = await f.jobs.claim('one'), inference = 0;
  await runContinuationJob({ jobs: f.jobs, claim, execute: async () => { inference++; return {}; }, retainResult: async () => { throw new Error('Blob acknowledgement was lost'); } });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  claim = await f.jobs.claimRecovery('replacement'); assert.equal(claim.recoveryOnly, true);
  await runContinuationJob({ jobs: f.jobs, claim, execute: async job => { assert.equal(job.recoveryOnly, true); return {}; }, retainResult: async () => ({}), finalize: async () => ({ assetId }) });
  assert.equal(inference, 1); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'completed');
});
test('a transient heartbeat failure is a lost lease, not an owner cancellation', { timeout: 5000 }, async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  let executing = false; const jobs = { ...f.jobs, heartbeat: async (...args) => { if (executing) throw Object.assign(new Error('Temporary CAS contention'), { code: 'continuation_store_busy' }); return f.jobs.heartbeat(...args); } };
  const result = await runContinuationJob({ jobs, claim, heartbeatMs: 5, execute: async (job, { signal }) => { executing = true; if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); assert.equal(signal.reason.code, 'continuation_lease_lost'); throw signal.reason; } });
  assert.equal(result.status, 'recovery_required'); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).cancelRequested, false);
});
test('fresh Blob heartbeat cannot admit work when the live supervisor is absent', async t => {
  const f = await fixture(t, { coordinatorReady: async () => false }); assert.equal((await f.jobs.capabilities()).enabled, false);
  await assert.rejects(f.start(), e => e.code === 'continuation_unavailable');
});
test('retained result recovers finalization without a second inference', async t => {
  const f = await fixture(t); await f.start(); let claim = await f.jobs.claim('one');
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, { audioAssetId: assetId });
  f.advance(CONTINUATION_LIMITS.leaseMs + 1); claim = await f.jobs.claim('replacement');
  const result = await runContinuationJob({ jobs: f.jobs, claim, execute: () => assert.fail('Repeated inference'), retainResult: () => assert.fail('Repeated retention'), finalize: async () => ({ assetId, takeId: projectId }) });
  assert.equal(result.status, 'completed');
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'completed');
});
test('lost registration acknowledgement retains evidence and retries only registration', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one'); let executions = 0, saves = 0;
  const deps = { jobs: f.jobs, execute: async () => { executions++; return {}; }, retainResult: async () => ({ audioAssetId: assetId }), finalize: async () => { if (++saves === 1) throw new Error('Lost SQL acknowledgement'); return { assetId }; } };
  await runContinuationJob({ ...deps, claim });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  const recovered = await f.jobs.claim('two'); await runContinuationJob({ ...deps, claim: recovered }); assert.equal(executions, 1); assert.equal(saves, 2);
});
test('finalizing result cannot race cancellation into a false cancelled take', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, {}); await f.jobs.beginCommit(claim.id, claim.leaseToken);
  const job = await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: claim.id }); assert.equal(job.cancelRequested, false); assert.match(job.cancellationUnavailable, /being saved/);
  await f.jobs.complete(claim.id, claim.leaseToken, { assetId });
});
test('unexpected engine interruption blocks rerun and retains recovery state', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  await runContinuationJob({ jobs: f.jobs, claim, execute: async () => { throw new Error('Connection disappeared'); } });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  assert.equal(await f.jobs.claim('two'), null);
});
test('reconstruction heartbeat and incomplete continuation qualification never enable dispatch', async t => {
  const f = await fixture(t);
  for (const runtime of [{ qualified: true, backend: 'cuda' }, { ...syntheticContinuationRuntime(), protocol: 'service-road-yue2-waveform-v1' },
    { ...syntheticContinuationRuntime(), qualification: { ...syntheticContinuationRuntime().qualification, suffixValidated: false } }]) {
    await f.jobs.reportWorker({ workerId: 'wrong-worker', ready: true, runtime });
    assert.equal((await f.jobs.capabilities()).enabled, false);
    await assert.rejects(f.start(), error => error.code === 'continuation_unavailable');
  }
});
test('restart finalizes the exact full and suffix identities without GPU dispatch', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  const retained = { full: { assetId, sha256: 'a'.repeat(64) }, suffix: { assetId: projectId, sha256: 'b'.repeat(64) } };
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, retained);
  f.advance(CONTINUATION_LIMITS.leaseMs + 1);
  const replacement = await f.jobs.claim('replacement');
  const output = { assetId: projectId, fullOutput: { assetId }, sourcePreserved: true };
  const result = await runContinuationJob({ jobs: f.jobs, claim: replacement, execute: () => assert.fail('Duplicate GPU inference'),
    finalize: async (job, saved) => { assert.deepEqual(saved, retained); return output; } });
  assert.deepEqual(result.output, output); assert.equal(result.status, 'completed');
});
test('authenticated same-key API recovery does not reread source or transcription after shutdown', async t => {
  const f = await fixture(t), first = await f.start();
  const jobs = createContinuationJobs({ store: f.store, now: f.now });
  const deps = { jobs, localDevelopment: false, getSong: async () => ({ id: songId, projectId }) };
  // Use the actual public owner derivation for a separate request.
  const { sha256Hex } = await import('../src/domain.mjs');
  const ownerKey = sha256Hex('verified-owner'), req = request(), input = validateContinuationSource({ songId, request:req, asset, source });
  await f.jobs.reportWorker({ workerId: 'test-worker', runtime: syntheticContinuationRuntime(), ready: true });
  const admitted = await f.jobs.start({ ownerKey, songId, projectId, request:req, source:input, conditioning:{source:input}, idempotencyKey:'api-same-key' });
  const route = { method:'POST',pathname:`/v1/songs/${songId}/continuation-jobs`,body:req,idempotencyKey:'api-same-key',identity:{subject:'verified-owner'} };
  assert.equal((await dispatchContinuationRoute(route,deps)).body.job.id,admitted.job.id);
  await assert.rejects(dispatchContinuationRoute({...route,identity:null},deps),error=>error.status===401);
  assert.equal(first.job.dispatchAttempted,false);
});

test('explicit reviewed private Studio acceptance enables first dispatch without claiming observed runtime', async t => {
  const f = await fixture(t), runtime = syntheticContinuationRuntime({ qualified: false, artifactReviewed: true, executionMode: 'private_studio_acceptance' });
  runtime.qualification = { stage: 'artifact_reviewed', operation: 'continue_recording', protocol: runtime.protocol, enginePin: runtime.enginePin,
    backend: 'cuda', imageDigest: runtime.imageDigest, engineSha256: runtime.engineSha256, runnerSha256: runtime.runnerSha256 };
  assert.equal(continuationDispatchAuthorized(runtime), true); assert.equal(continuationRuntimeQualified(runtime), false);
  assert.deepEqual(await loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify(runtime) }), runtime);
  await f.jobs.reportWorker({ workerId: 'acceptance', ready: true, runtime });
  const capability = await f.jobs.capabilities(); assert.equal(capability.enabled, true); assert.equal(capability.qualification.nativeRuntime, false);
  assert.equal(capability.qualification.privateStudioAcceptance, true); assert.equal(capability.qualification.liveMusicalAcceptance, false);
  assert.equal((await f.start()).job.status, 'queued');
  for (const patch of [{ device: undefined }, { device: 'cpu' }, { artifactReviewed: false }, { executionMode: undefined },
    { qualification: { ...runtime.qualification, stage: 'reconstruction_reviewed' } }, { qualification: { ...runtime.qualification, enginePin: 'f'.repeat(64) } }]) {
    const changed = { ...runtime, ...patch }; assert.equal(continuationDispatchAuthorized(changed), false);
    await assert.rejects(loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify(changed) }));
  }
});
