import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { CONTINUATION_ENGINE, continuationHash } from '../src/continuation-contract.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { createContinuationJobStore } from '../src/continuation-job-store.mjs';
import { createContinuationArchive, verifyContinuationArchive } from '../src/continuation-job-archive.mjs';
import { dispatchContinuationRoute } from '../src/continuation-api.mjs';
import { verifyContinuationResult, finalizeContinuationResult } from '../src/continuation-result.mjs';
import { syntheticContinuationRuntime, syntheticContinuationRequest } from './fixtures/continuation-runtime.mjs';

// Synthetic local ledger fixtures, never a migrated production record.
const historicalPin = '56c6c8d9d084330e4c680aa8b675a895c7b9a931ed6ca1cc9439e9cb181caa14';
const identity = { subject: 'historical-owner' }, ownerKey = sha256Hex(identity.subject);
const songId = stableUuid('historical-song'), projectId = stableUuid('historical-project'), assetId = stableUuid('historical-asset');
const request = syntheticContinuationRequest(assetId), source = { assetId, sha256: request.sourceSha256 };
const retained = { audioAssetId: assetId, receiptSha256: 'b'.repeat(64), outputSha256: 'c'.repeat(64) };
const output = { assetId, takeId: stableUuid('historical-take'), sha256: retained.outputSha256 };
async function fixture(t, status = 'failed', extra = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'continuation-engine-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createContinuationJobStore({ production: false, rootDirectory: root });
  const jobs = createContinuationJobs({ store, enabled: true, now: () => 1000000 });
  await jobs.reportWorker({ workerId: 'current-worker', ready: true, runtime: syntheticContinuationRuntime() });
  const start = (idempotencyKey = 'historical-request-0001', service = jobs, input = request) => service.start({ ownerKey, songId, projectId, request: input, source, conditioning: { source }, idempotencyKey });
  const first = await start(), key = { ownerKey, songId, jobId: first.job.id };
  const state = await store.readVersioned(), job = state.value.jobs[0];
  Object.assign(job, { enginePin: historicalPin, status, stage: status, dispatchAttempted: true,
    ...(status === 'completed' ? { retained, output, finalizationStarted: true, completedAt: '2026-10-16T20:00:00.000Z' } : {}), ...extra });
  assert.equal(await store.compareAndSwap(state.etag, state.value), true);
  return { store, jobs, start, key, original: structuredClone(job), snapshot: () => store.readVersioned() };
}

for (const status of ['failed', 'cancelled', 'completed']) test(`known historical ${status} remains exact through hot reads, retry, archive and reopen`, async t => {
  const f = await fixture(t, status), disabled = createContinuationJobs({ store: f.store });
  const before = await f.snapshot();
  assert.equal((await f.jobs.get(f.key)).enginePin, historicalPin);
  assert.equal((await f.jobs.list({ ownerKey, songId }))[0].status, status);
  assert.equal((await f.jobs.cancel(f.key)).status, status);
  assert.equal((await f.start(undefined, disabled)).reused, true);
  await assert.rejects(f.start(undefined, disabled, { ...request, style: 'changed request' }), error => error.code === 'idempotency_conflict');
  assert.equal(await f.jobs.claim('current-worker'), null);
  assert.equal(await f.jobs.claimRecovery('current-worker'), null);
  assert.deepEqual(await f.snapshot(), before, 'Read/retry/no-claim must not change the old ledger');
  const page = await f.jobs.history({ ownerKey, songId });
  assert.equal(page.jobs[0].enginePin, historicalPin);
  assert.deepEqual((await f.snapshot()).value.jobs[0], f.original, 'History may create its cursor key but must not relabel the job');
  const visible = page.jobs[0];
  for (const field of ['ownerKey', 'projectId', 'request', 'requestHash', 'conditioning', 'retained', 'leaseToken', 'workerId']) assert.equal(field in visible, false);
  await f.jobs.archive(f.key);
  const saved = await f.store.readArchive(f.key);
  assert.deepEqual(saved.job, f.original);
  assert.equal(saved.jobHash, continuationHash(f.original));
  assert.equal(saved.retainedHash, continuationHash(f.original.retained));
  const reopened = createContinuationJobs({ store: f.store });
  assert.equal((await f.start(undefined, reopened)).job.enginePin, historicalPin);
  assert.equal((await reopened.get(f.key)).status, status);
  assert.equal((await reopened.history({ ownerKey, songId })).jobs[0].id, f.key.jobId);
  await assert.rejects(f.start(undefined, reopened, { ...request, seed: 999 }), error => error.code === 'idempotency_conflict');
  await assert.rejects(reopened.get({ ...f.key, ownerKey: 'other' }), error => error.status === 404);
  assert.equal(await reopened.claim('current-worker'), null);
  assert.equal(await reopened.claimRecovery('current-worker'), null);
});

test('historical failed job does not disable current worker readiness or fresh current-only admission', async t => {
  const f = await fixture(t);
  assert.equal((await f.jobs.capabilities()).enabled, true);
  await f.jobs.reportWorker({ workerId: 'replacement', ready: true, runtime: syntheticContinuationRuntime() });
  const fresh = await f.start('current-request-0002'), claim = await f.jobs.claim('replacement');
  assert.equal(fresh.reused, false);
  assert.equal(fresh.job.enginePin, continuationHash(CONTINUATION_ENGINE));
  assert.equal(claim.id, fresh.job.id);
  assert.equal(claim.enginePin, continuationHash(CONTINUATION_ENGINE));
  await f.jobs.arm(claim.id, claim.leaseToken);
  await f.jobs.beforeDispatch(claim.id, claim.leaseToken);
  assert.deepEqual((await f.snapshot()).value.jobs[0], f.original);
});

test('historical worker runtime cannot advertise current dispatch readiness', async t => {
  const f = await fixture(t), runtime = syntheticContinuationRuntime();
  runtime.enginePin = historicalPin; runtime.qualification.enginePin = historicalPin;
  await f.jobs.reportWorker({ workerId: 'historical-worker', ready: true, runtime });
  assert.equal((await f.jobs.capabilities()).enabled, false);
  await assert.rejects(f.start('current-request-0002'), error => error.code === 'continuation_unavailable');
  assert.deepEqual((await f.snapshot()).value.jobs[0], f.original);
});

for (const status of ['queued', 'running', 'recovery_required']) test(`known historical ${status} stays fail-closed without replay or lease rewrites`, async t => {
  const f = await fixture(t, status, { leaseUntil: 1, leaseToken: 'old-token' }), before = await f.snapshot();
  for (const operation of [() => f.jobs.get(f.key), () => f.jobs.capabilities(), () => f.jobs.claim('current-worker'),
    () => f.jobs.claimRecovery('current-worker'), () => f.jobs.archive(f.key), () => f.start('current-request-0002'),
    () => f.jobs.reportWorker({ workerId: 'current-worker', ready: true, runtime: syntheticContinuationRuntime() })]) {
    await assert.rejects(operation, /Continuation ledger input evidence changed/);
    assert.deepEqual(await f.snapshot(), before);
  }
});

for (const enginePin of ['f'.repeat(64), 'invalid', null]) test(`unknown terminal engine ${String(enginePin).slice(0, 8)} is rejected in hot and archived history`, async t => {
  const f = await fixture(t, 'failed', { enginePin }), before = await f.snapshot();
  await assert.rejects(f.jobs.get(f.key), /Continuation ledger input evidence changed/);
  await assert.rejects(f.jobs.claim('current-worker'), /Continuation ledger input evidence changed/);
  assert.throws(() => createContinuationArchive(f.original), error => error.code === 'continuation_archive_integrity');
  assert.deepEqual(await f.snapshot(), before);
});

for (const field of ['request', 'conditioning']) test(`historical ${field} hash tampering still blocks ledger reads`, async t => {
  const f = await fixture(t), state = await f.snapshot();
  state.value.jobs[0][field].unexpectedChange = true;
  await f.store.compareAndSwap(state.etag, state.value);
  await assert.rejects(f.jobs.get(f.key), /Continuation ledger input evidence changed/);
  await assert.rejects(f.jobs.capabilities(), /Continuation ledger input evidence changed/);
});

test('terminal historical states with unregistered evidence remain readable but unarchivable and unclaimable', async t => {
  for (const [status, extra] of [
    ['failed', { retained }], ['cancelled', { finalizationStarted: true }],
    ['completed', { finalizationStarted: false }], ['completed', { retained: null }],
    ['completed', { output: null }], ['completed', { completedAt: null }], ['completed', { cancelRequested: true }]
  ]) {
    const f = await fixture(t, status, extra), before = await f.snapshot();
    assert.equal((await f.jobs.get(f.key)).enginePin, historicalPin);
    await assert.rejects(f.jobs.archive(f.key), error => error.code === 'continuation_archive_blocked');
    assert.equal(await f.jobs.claim('current-worker'), null);
    assert.equal(await f.jobs.claimRecovery('current-worker'), null);
    assert.deepEqual(await f.snapshot(), before);
    assert.equal(await f.store.readArchive(f.key), null);
  }
});

test('historical terminal jobs cannot be mutated, reverified or registered as the current engine', async t => {
  const f = await fixture(t, 'completed', { leaseToken: 'old-token', leaseUntil: 2000000 }), before = await f.snapshot();
  for (const [name, args] of [['heartbeat', []], ['stage', ['generate']], ['arm', []], ['beforeDispatch', []], ['beforeStop', []],
    ['retain', [retained]], ['beginCommit', []], ['complete', [output]], ['stop', [{}]]]) {
    await assert.rejects(f.jobs[name](f.key.jobId, 'old-token', ...args), error => error.code === 'continuation_engine_mismatch');
    assert.deepEqual(await f.snapshot(), before);
  }
  await assert.rejects(verifyContinuationResult(f.original, {}), /engine pins differ/);
  const never = () => assert.fail('Historical finalization must stop before source reads or registration');
  await assert.rejects(finalizeContinuationResult(f.original, retained, {
    getAsset: never, getSongAudioSource: never, importCompletedGeneration: never, getGenerationResult: never
  }), /Historical continuation results cannot be registered/);
});

test('historical archive retains whole-job and input integrity even when envelope hashes are recomputed', async t => {
  const f = await fixture(t, 'completed'), original = createContinuationArchive(f.original);
  for (const mutate of [
    value => { value.job.output.sha256 = 'd'.repeat(64); },
    value => { value.job.request.style = 'tampered'; value.jobHash = continuationHash(value.job); },
    value => { value.job.conditioning.extra = true; value.jobHash = continuationHash(value.job); },
    value => { value.job.enginePin = 'f'.repeat(64); value.jobHash = continuationHash(value.job); },
    value => { value.job.finalizationStarted = false; value.jobHash = continuationHash(value.job); }
  ]) {
    const changed = structuredClone(original); mutate(changed);
    assert.throws(() => verifyContinuationArchive(changed, f.key), error => error.code === 'continuation_archive_integrity');
  }
});

test('authenticated same-key POST and history recover historical evidence without rereading source', async t => {
  const f = await fixture(t), jobs = createContinuationJobs({ store: f.store });
  const never = () => assert.fail('Same-key history cannot trigger new source admission');
  const deps = { jobs, getSong: async () => ({ id: songId, projectId }), getAsset: never, getSongAudioSource: never };
  for (const archived of [false, true]) {
    if (archived) await jobs.archive(f.key);
    const response = await dispatchContinuationRoute({ method: 'POST', pathname: `/v1/songs/${songId}/continuation-jobs`,
      body: request, identity, idempotencyKey: 'historical-request-0001' }, deps);
    assert.equal(response.status, 200); assert.equal(response.body.reused, true);
    assert.equal(response.body.job.enginePin, historicalPin); assert.equal(response.body.job.status, 'failed');
    const history = await dispatchContinuationRoute({ method: 'GET', pathname: `/v1/songs/${songId}/continuation-jobs/history`, identity }, deps);
    assert.equal(history.body.jobs[0].id, f.key.jobId);
  }
});
