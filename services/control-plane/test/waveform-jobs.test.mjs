import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWaveformJobStore } from '../src/waveform-job-store.mjs';
import { createWaveformJobs } from '../src/waveform-jobs.mjs';
import { validateWaveformRequest, validateSourceSnapshot, WAVEFORM_LIMITS } from '../src/waveform-contract.mjs';
import { dispatchWaveformRoute } from '../src/waveform-api.mjs';
import { runWaveformJob } from '../src/waveform-worker-core.mjs';

const songId = '11111111-1111-4111-8111-111111111111', projectId = '22222222-2222-4222-8222-222222222222', assetId = '33333333-3333-4333-8333-333333333333';
const request = () => ({ sourceAssetId: assetId, sourceSha256: 'a'.repeat(64), sourceRegion: { startSample: 0, endSample: 1474496, sampleRateHz: 48000 }, mode: 'reconstruction', style: 'Instrumental electronic dance music', lyrics: '[instrumental]', seed: 831006, narSteps: 32 });
const asset = { id: assetId, sha256: 'a'.repeat(64), byteCount: 5898028 };
const source = { decodeSampleRateHz: 48000, sampleCount: 1474496 };
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'waveform-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  let time = 1000000;
  const store = createWaveformJobStore({ production: false, rootDirectory: root });
  // These legacy lifecycle fixtures deliberately have no monetary authority.
  // Real fail-closed admission is exercised in waveform-budget.test.mjs.
  const jobs = createWaveformJobs({ store, enabled: true, now: () => time, financialBudget: { bind: () => null }, ...overrides });
  await jobs.reportWorker({ workerId: 'test-worker', runtime: { backend: 'fixture', syntheticOnly: true }, ready: true });
  const start = (key = 'request-0001', req = request()) => jobs.start({ ownerKey: 'owner', songId, projectId, request: req, source: validateSourceSnapshot(req, asset, source), idempotencyKey: key });
  return { root, store, jobs, start, advance: ms => { time += ms; }, now: () => time };
}
test('request pins source selection, qualified NAR parameters and explicit mode', () => {
  assert.deepEqual(validateWaveformRequest(request()), request());
  for (const patch of [{ mode: 'style_variation' }, { mode: 'continuation' }, { narSteps: 16 }, { lyrics: 'lyrics' }, { seed: -1 }, { sourceSha256: 'x' }, { style: '' }, { path: '/tmp/source' }, { sourceRegion: { startSample: 0, endSample: 61 * 48000, sampleRateHz: 48000 } }]) assert.throws(() => validateWaveformRequest({ ...request(), ...patch }));
});
test('wire and recovery bounds accommodate a valid fully escaped 4096-byte style', async () => {
  const input = validateWaveformRequest({ ...request(), style: 'x' + '\u0001'.repeat(4095) });
  const bytes = Buffer.byteLength(JSON.stringify(input)); assert.ok(bytes > 8192 && bytes < 32768);
  const api = await readFile(new URL('../src/api.mjs', import.meta.url), 'utf8'); assert.match(api, /readJson\(request, 32 \* 1024\)/);
  const transport = await readFile(new URL('../src/waveform-job-transport.mjs', import.meta.url), 'utf8'); assert.match(transport, /store\.read\(requestName, 32768\)/);
});
test('source validation rejects changed bytes, wrong ownership and out-of-bounds range', () => {
  assert.equal(validateSourceSnapshot(request(), asset, source).decodedSampleCount, 1474496);
  for (const [a, s] of [[{ ...asset, sha256: 'b'.repeat(64) }, source], [asset, null], [asset, { ...source, decodeSampleRateHz: 44100 }], [asset, { ...source, sampleCount: 1000 }], [{ ...asset, byteCount: 129 * 1024 * 1024 }, source]]) assert.throws(() => validateSourceSnapshot(request(), a, s));
});
test('disabled capability never reads storage or pretends to have GPU', async () => {
  const jobs = createWaveformJobs({ enabled: false, store: { readVersioned() { throw new Error('unexpected'); } } });
  const c = await jobs.capabilities(); assert.equal(c.enabled, false); assert.equal(c.modes.reconstruction.supported, true); assert.equal(c.modes.continuation.supported, false);
});
test('local store CAS preserves concurrent updates and reopened jobs', async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.start(), f.start(), f.start()]);
  assert.equal(new Set(results.map(x => x.job.id)).size, 1);
  const reopened = createWaveformJobs({ store: createWaveformJobStore({ production: false, rootDirectory: f.root }), now: f.now });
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
  await assert.rejects(f.start('request-005'), e => e.status === 429 && e.code === 'waveform_queue_full');
});
test('local CAS contention fails boundedly and same-key reconciliation preserves queue capacity', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) await f.start(`request-00${i}`);
  // An in-progress local write owns this exclusive lock. Hold it without a
  // timer so the result is independent of filesystem speed or CI scheduling.
  const lock = path.join(f.root, 'ledger.json.lock');
  await writeFile(lock, 'controlled-test-writer', { flag: 'wx', mode: 0o600 });
  try {
    await assert.rejects(f.start('request-003'), e => e.status === 503 && e.code === 'waveform_store_busy');
    const retained = await f.jobs.list({ ownerKey: 'owner', songId });
    assert.equal(retained.length, 3); assert.ok(retained.every(job => job.dispatchAttempted === false));
    assert.deepEqual(await f.jobs.list({ ownerKey: 'owner', songId, idempotencyKey: 'request-003' }), []);
  } finally { await unlink(lock); }
  const fourth = await f.start('request-003'), replay = await f.start('request-003');
  assert.equal(replay.reused, true); assert.equal(replay.job.id, fourth.job.id);
  assert.equal((await f.jobs.list({ ownerKey: 'owner', songId })).length, 4);
  await assert.rejects(f.start('request-004'), e => e.status === 429 && e.code === 'waveform_queue_full');
});
test('only one worker can claim and uncertain lease expiry does not relaunch inference', async t => {
  const f = await fixture(t); await f.start(); await f.start('request-0002');
  const claims = await Promise.all([f.jobs.claim('one'), f.jobs.claim('two')]);
  assert.equal(claims.filter(Boolean).length, 1);
  const claim = claims.find(Boolean); await f.jobs.arm(claim.id, claim.leaseToken);
  f.advance(WAVEFORM_LIMITS.leaseMs + 1);
  assert.equal(await f.jobs.claim('replacement'), null);
  const visible = await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id }); assert.equal(visible.status, 'recovery_required');
  await assert.rejects(f.jobs.heartbeat(claim.id, claim.leaseToken), e => e.code === 'waveform_lease_lost');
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
  f.advance(WAVEFORM_LIMITS.leaseMs + 1); const next = await f.jobs.claim('replacement');
  assert.equal(next.id, original.id); assert.equal(next.dispatchAttempted, false); assert.notEqual(next.leaseToken, original.leaseToken);
  await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: next.id }); f.advance(WAVEFORM_LIMITS.leaseMs + 1);
  assert.equal(await f.jobs.claim('another'), null); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: next.id })).status, 'cancelled');
});
test('artifact persistence failure recovers existing GPU output rather than inference', async t => {
  const f = await fixture(t); await f.start(); let claim = await f.jobs.claim('one'), inference = 0;
  await runWaveformJob({ jobs: f.jobs, claim, execute: async () => { inference++; return {}; }, retainResult: async () => { throw new Error('Blob acknowledgement was lost'); } });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  claim = await f.jobs.claimRecovery('replacement'); assert.equal(claim.recoveryOnly, true);
  await runWaveformJob({ jobs: f.jobs, claim, execute: async job => { assert.equal(job.recoveryOnly, true); return {}; }, retainResult: async () => ({}), finalize: async () => ({ assetId }) });
  assert.equal(inference, 1); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'completed');
});
test('a transient heartbeat failure is a lost lease, not an owner cancellation', { timeout: 5000 }, async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  let executing = false; const jobs = { ...f.jobs, heartbeat: async (...args) => { if (executing) throw Object.assign(new Error('Temporary CAS contention'), { code: 'waveform_store_busy' }); return f.jobs.heartbeat(...args); } };
  const result = await runWaveformJob({ jobs, claim, heartbeatMs: 5, execute: async (job, { signal }) => { executing = true; if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); assert.equal(signal.reason.code, 'waveform_lease_lost'); throw signal.reason; } });
  assert.equal(result.status, 'recovery_required'); assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).cancelRequested, false);
});
test('fresh Blob heartbeat cannot admit work when the live supervisor is absent', async t => {
  const f = await fixture(t, { coordinatorReady: async () => false }); assert.equal((await f.jobs.capabilities()).enabled, false);
  await assert.rejects(f.start(), e => e.code === 'waveform_unavailable');
});
test('retained result recovers finalization without a second inference', async t => {
  const f = await fixture(t); await f.start(); let claim = await f.jobs.claim('one');
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, { audioAssetId: assetId });
  f.advance(WAVEFORM_LIMITS.leaseMs + 1); claim = await f.jobs.claim('replacement');
  const result = await runWaveformJob({ jobs: f.jobs, claim, execute: () => assert.fail('Repeated inference'), retainResult: () => assert.fail('Repeated retention'), finalize: async () => ({ assetId, takeId: projectId }) });
  assert.equal(result.status, 'completed');
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'completed');
});
test('lost registration acknowledgement retains evidence and retries only registration', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one'); let executions = 0, saves = 0;
  const deps = { jobs: f.jobs, execute: async () => { executions++; return {}; }, retainResult: async () => ({ audioAssetId: assetId }), finalize: async () => { if (++saves === 1) throw new Error('Lost SQL acknowledgement'); return { assetId }; } };
  await runWaveformJob({ ...deps, claim });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  const recovered = await f.jobs.claim('two'); await runWaveformJob({ ...deps, claim: recovered }); assert.equal(executions, 1); assert.equal(saves, 2);
});
test('finalizing result cannot race cancellation into a false cancelled take', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, {}); await f.jobs.beginCommit(claim.id, claim.leaseToken);
  const job = await f.jobs.cancel({ ownerKey: 'owner', songId, jobId: claim.id }); assert.equal(job.cancelRequested, false); assert.match(job.cancellationUnavailable, /being saved/);
  await f.jobs.complete(claim.id, claim.leaseToken, { assetId });
});
test('unexpected engine interruption blocks rerun and retains recovery state', async t => {
  const f = await fixture(t); await f.start(); const claim = await f.jobs.claim('one');
  await runWaveformJob({ jobs: f.jobs, claim, execute: async () => { throw new Error('Connection disappeared'); } });
  assert.equal((await f.jobs.get({ ownerKey: 'owner', songId, jobId: claim.id })).status, 'recovery_required');
  assert.equal(await f.jobs.claim('two'), null);
});
test('API rejects unauthenticated ownership and cross-song source', async t => {
  const f = await fixture(t), deps = { jobs: f.jobs, getSong: async () => ({ id: songId, projectId }), getAsset: async () => asset, getSongAudioSource: async () => null };
  const req = { method: 'POST', pathname: `/v1/songs/${songId}/waveform-jobs`, body: request(), idempotencyKey: 'request-api1' };
  await assert.rejects(dispatchWaveformRoute(req, deps), e => e.status === 401);
  await assert.rejects(dispatchWaveformRoute({ ...req, identity: { subject: 'verified-owner' } }, deps), e => e.code === 'waveform_source_changed');
});
test('API returns 202 before inference and supports lost-response reconciliation by key', async t => {
  const f = await fixture(t), deps = { jobs: f.jobs, getSong: async () => ({ id: songId, projectId }), getAsset: async () => asset, getSongAudioSource: async () => source };
  const req = { method: 'POST', pathname: `/v1/songs/${songId}/waveform-jobs`, body: request(), idempotencyKey: 'request-api1', identity: { subject: 'verified-owner' } };
  const started = await dispatchWaveformRoute(req, deps); assert.equal(started.status, 202); assert.equal(started.body.job.status, 'queued'); assert.equal(started.body.job.dispatchAttempted, false);
  const read = await dispatchWaveformRoute({ ...req, method: 'GET', query: { idempotencyKey: req.idempotencyKey } }, deps); assert.equal(read.body.jobs.length, 1);
  const other = await dispatchWaveformRoute({ ...req, method: 'GET', identity: { subject: 'other' } }, deps); assert.deepEqual(other.body.jobs, []);
  assert.equal((await dispatchWaveformRoute(req, deps)).status, 200);
});
