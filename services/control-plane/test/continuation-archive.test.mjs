import { syntheticContinuationRuntime, syntheticContinuationRequest } from './fixtures/continuation-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createContinuationJobStore } from '../src/continuation-job-store.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { createContinuationArchive, CONTINUATION_ARCHIVE_MAX_BYTES } from '../src/continuation-job-archive.mjs';
import { CONTINUATION_LIMITS, continuationHash } from '../src/continuation-contract.mjs';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { dispatchContinuationRoute } from '../src/continuation-api.mjs';

const songId = stableUuid('archive-song'), projectId = stableUuid('archive-project'), assetId = stableUuid('archive-asset');
const request = syntheticContinuationRequest(assetId);
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'continuation-archive-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = createContinuationJobStore({ production: false, rootDirectory: root }), limits = { ...CONTINUATION_LIMITS, maxJobs: 2 };
  const ownerKey = options.ownerKey ?? 'owner', jobs = createContinuationJobs({ store, enabled: true, limits });
  await jobs.reportWorker({ workerId: 'archive-worker', ready: true, runtime: syntheticContinuationRuntime() });
  const start = (key = 'archive-request-0001', input = request, service = jobs) => service.start({ ownerKey, songId, projectId, request: input, source: { assetId, sha256: request.sourceSha256 }, conditioning: {source: { assetId, sha256: request.sourceSha256 }}, idempotencyKey: key });
  const key = jobId => ({ ownerKey, songId, jobId });
  const cancel = async id => jobs.cancel(key(id));
  return { root, store, jobs, start, key, cancel, ownerKey, limits };
}

test('archive-before-capacity retains owner/key cancellation tombstone across reopen and disabled dispatch', async t => {
  const f = await fixture(t), first = await f.start(); await f.cancel(first.job.id);
  await f.start('archive-request-0002'); await f.start('archive-request-0003');
  const hot = (await f.store.readVersioned()).value.jobs;
  assert.equal(hot.length, 2); assert(!hot.some(job => job.id === first.job.id));
  const saved = await f.store.readArchive(f.key(first.job.id)); assert.equal(saved.job.cancelRequested, true); assert.equal(saved.job.dispatchAttempted, false);
  const reopened = createContinuationJobs({ store: createContinuationJobStore({ production: false, rootDirectory: f.root }), enabled: false });
  const replay = await f.start('archive-request-0001', request, reopened);
  assert.equal(replay.reused, true); assert.equal(replay.job.status, 'cancelled'); assert.equal(replay.job.id, first.job.id);
  assert.equal((await reopened.get(f.key(first.job.id))).cancelRequested, true);
  assert.equal((await reopened.cancel(f.key(first.job.id))).cancelRequested, true);
  await assert.rejects(reopened.get({ ...f.key(first.job.id), ownerKey: 'other' }), error => error.status === 404);
  await assert.rejects(f.start('archive-request-0001', { ...request, style: 'Changed' }, reopened), error => error.code === 'idempotency_conflict');
  assert.equal(await reopened.claim('disabled-worker'), null);
});

test('completed archive pins request, retained receipt, result identity and commit latch exactly', async t => {
  const f = await fixture(t), first = await f.start(), claim = await f.jobs.claim('worker');
  const retained = { audioAssetId: assetId, receiptSha256: 'b'.repeat(64), outputSha256: 'c'.repeat(64) }, output = { assetId, takeId: stableUuid('archive-take'), sha256: retained.outputSha256 };
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.retain(claim.id, claim.leaseToken, retained); await f.jobs.beginCommit(claim.id, claim.leaseToken); await f.jobs.complete(claim.id, claim.leaseToken, output);
  await f.jobs.archive(f.key(first.job.id));
  const envelope = await f.store.readArchive(f.key(first.job.id));
  assert.equal(envelope.retainedHash, continuationHash(retained)); assert.equal(envelope.outputHash, continuationHash(output)); assert.equal(envelope.requestHash, continuationHash(request));
  assert.equal(envelope.job.finalizationStarted, true); assert.equal(envelope.job.cancelRequested, false);
  assert.deepEqual((await f.jobs.get(f.key(first.job.id))).output, output);
  const filename = path.join(f.root, 'continuation-jobs/v1/archive', sha256Hex(f.ownerKey), songId, `${first.job.id}.json`);
  const changed = JSON.parse(await readFile(filename, 'utf8')); changed.job.output.sha256 = 'd'.repeat(64); await writeFile(filename, JSON.stringify(changed));
  await assert.rejects(f.jobs.get(f.key(first.job.id)), error => error.code === 'continuation_archive_integrity');
  await assert.rejects(f.start(), error => error.code === 'continuation_archive_integrity');
});

test('active, uncertain and pending-publication jobs never release archive capacity', async t => {
  const f = await fixture(t); const first = await f.start(), claim = await f.jobs.claim('worker');
  await assert.rejects(f.jobs.archive(f.key(first.job.id)), error => error.code === 'continuation_archive_blocked');
  await f.jobs.arm(claim.id, claim.leaseToken); await f.jobs.stop(claim.id, claim.leaseToken, { recovery: true });
  await assert.rejects(f.jobs.archive(f.key(first.job.id)), error => error.code === 'continuation_archive_blocked');
  const second = await f.start('archive-request-0002');
  await assert.rejects(f.start('archive-request-0003'), error => error.code === 'continuation_history_full');
  assert.equal((await f.store.readVersioned()).value.jobs.length, 2);
  const snapshot = await f.store.readVersioned(), pending = snapshot.value.jobs.find(job => job.id === second.job.id);
  Object.assign(pending, { status: 'failed', retained: { audioAssetId: assetId }, finalizationStarted: true });
  await f.store.compareAndSwap(snapshot.etag, snapshot.value);
  await assert.rejects(f.jobs.archive(f.key(second.job.id)), error => error.code === 'continuation_archive_blocked');
  assert.equal(await f.store.readArchive(f.key(second.job.id)), null);
});

test('archive upload/readback failure leaves hot evidence and admission blocked', async t => {
  const f = await fixture(t), first = await f.start(); await f.cancel(first.job.id); await f.start('archive-request-0002');
  const failed = createContinuationJobs({ enabled: true, limits: f.limits, store: { ...f.store, writeArchive: async () => { throw new Error('archive unavailable'); } } });
  await assert.rejects(f.start('archive-request-0003', request, failed), /archive unavailable/);
  assert.equal((await f.store.readVersioned()).value.jobs.length, 2);
  const lostReadback = createContinuationJobs({ store: { ...f.store, writeArchive: async (...args) => { await f.store.writeArchive(...args); }, readArchive: async () => null } });
  await assert.rejects(lostReadback.archive(f.key(first.job.id)), /readback/);
  assert.equal((await f.store.readVersioned()).value.jobs.length, 2);
});

test('lost archive CAS acknowledgement still resolves original key and never dispatches it', async t => {
  const f = await fixture(t), first = await f.start(); await f.cancel(first.job.id);
  let lose = true;
  const jobs = createContinuationJobs({ store: { ...f.store, compareAndSwap: async (etag, value) => {
    const result = await f.store.compareAndSwap(etag, value);
    if (result && lose && !value.jobs.some(job => job.id === first.job.id)) { lose = false; throw new Error('lost archive CAS acknowledgement'); }
    return result;
  } } });
  await assert.rejects(jobs.archive(f.key(first.job.id)), /lost archive CAS/);
  assert.equal((await f.start('archive-request-0001', request, jobs)).job.status, 'cancelled');
  assert.equal(await jobs.claim('replacement'), null);
});

test('same-key admission checks archive again after a concurrent hot removal', async t => {
  const f = await fixture(t), first = await f.start(); await f.cancel(first.job.id);
  // Model a prior request whose initial lookup missed the in-flight admission.
  // On its later CAS ledger read, the old job was archived and removed.
  let reads = 0;
  const jobs = createContinuationJobs({ enabled: true, limits: f.limits, store: { ...f.store,
    readVersioned: async () => {
      const snapshot = await f.store.readVersioned();
      if (++reads === 1) return { ...snapshot, value: { ...snapshot.value, jobs: [] } };
      if (reads === 3) { await f.jobs.archive(f.key(first.job.id)); return f.store.readVersioned(); }
      return snapshot;
    },
    readArchive: async key => reads === 1 ? null : f.store.readArchive(key)
  } });
  const result = await f.start('archive-request-0001', request, jobs);
  assert.equal(result.reused, true); assert.equal(result.job.status, 'cancelled');
  assert.equal((await f.store.readVersioned()).value.jobs.length, 0);
});

test('signed history pages deduplicate archive-write/hot-CAS gaps and resolve snapshotted hot jobs after eviction', async t => {
  const f = await fixture(t), ids = [];
  for (let i = 0; i < 5; i++) { const { job } = await f.start(`archive-request-000${i}`); ids.push(job.id); await f.cancel(job.id); }
  const current = (await f.store.readVersioned()).value.jobs;
  await f.store.writeArchive(f.key(current[0].id), createContinuationArchive(current[0]));
  let page = await f.jobs.history({ ownerKey: f.ownerKey, songId, limit: 1 }), found = [...page.jobs];
  const firstCursor = page.cursor;
  // Archive a hot ID held in the cursor before its next page is fetched.
  await f.jobs.archive(f.key(current[0].id));
  for (let pages = 0; page.cursor && pages < 20; pages++) { page = await f.jobs.history({ ownerKey: f.ownerKey, songId, limit: 1, cursor: page.cursor }); found.push(...page.jobs); }
  assert.equal(page.cursor, null); assert.deepEqual(found.map(job => job.id).sort(), ids.sort());
  for (const patch of [{ ownerKey: 'other' }, { songId: stableUuid('other-song') }, { limit: 2 }, { cursor: `${firstCursor.slice(0, -1)}${firstCursor.endsWith('0') ? '1' : '0'}` }]) {
    await assert.rejects(f.jobs.history({ ownerKey: f.ownerKey, songId, limit: 1, cursor: firstCursor, ...patch }), error => error.code === 'invalid_continuation_cursor');
  }
});

test('history bounds empty provider pages and fails closed on permission/outage instead of empty success', async t => {
  const f = await fixture(t); let pages = 0;
  const jobs = createContinuationJobs({ store: { ...f.store, listArchives: async () => ({ jobIds: [], cursor: `page-${++pages}` }) } });
  const page = await jobs.history({ ownerKey: f.ownerKey, songId, limit: 2 });
  assert.equal(pages, 4); assert.equal(page.partial, true); assert(page.cursor); assert.deepEqual(page.jobs, []);
  const denied = createContinuationJobs({ store: { ...f.store, listArchives: async () => { throw Object.assign(new Error('forbidden'), { statusCode: 403 }); } } });
  await assert.rejects(denied.history({ ownerKey: f.ownerKey, songId }), /forbidden/);
  const missing = createContinuationJobs({ store: { ...f.store, listArchives: async () => ({ jobIds: [stableUuid('missing-archive')], cursor: null }) } });
  await assert.rejects(missing.history({ ownerKey: f.ownerKey, songId }), /listed continuation archive is missing/);
});

test('authenticated history and archived POST retry work after source removal with dispatch disabled', async t => {
  const identity = { subject: 'verified-owner' }, f = await fixture(t, { ownerKey: sha256Hex(identity.subject) }), first = await f.start();
  await f.cancel(first.job.id); await f.jobs.archive(f.key(first.job.id));
  const jobs = createContinuationJobs({ store: f.store }), deps = { jobs, getSong: async () => ({ id: songId, projectId }), getAsset: () => assert.fail('old source reread'), getSongAudioSource: () => assert.fail('old source reread') };
  const response = await dispatchContinuationRoute({ method: 'POST', pathname: `/v1/songs/${songId}/continuation-jobs`, body: request, identity, idempotencyKey: 'archive-request-0001' }, deps);
  assert.equal(response.status, 200); assert.equal(response.body.job.status, 'cancelled');
  const history = { method: 'GET', pathname: `/v1/songs/${songId}/continuation-jobs/history`, identity, query: { limit: '1' } };
  assert.equal((await dispatchContinuationRoute(history, deps)).body.jobs[0].id, first.job.id);
  await assert.rejects(dispatchContinuationRoute({ ...history, identity: null }, deps), error => error.status === 401);
});

test('private Blob archive adapter verifies immutable exact bytes, bounded reads and scoped page names', async t => {
  const f = await fixture(t), first = await f.start(); await f.cancel(first.job.id);
  const hot = (await f.store.readVersioned()).value.jobs[0], envelope = createContinuationArchive(hot), objects = new Map(), writes = [], reads = [];
  let listName = null, rangeOverride = null;
  const container = {
    getBlockBlobClient: name => ({
      uploadData: async (bytes, options) => { writes.push(options); if (objects.has(name)) throw { statusCode: 412, code: 'ConditionNotMet' }; objects.set(name, Buffer.from(bytes)); },
      download: async (offset, count) => { reads.push({ offset, count }); const bytes = objects.get(name); if (!bytes) throw { statusCode: 404, code: 'BlobNotFound' }; return { etag: 'archive-etag', contentLength: bytes.length, ...(rangeOverride ? { contentRange: rangeOverride } : {}), readableStreamBody: Readable.from([bytes]) }; }
    }),
    listBlobsFlat: ({ prefix }) => ({ byPage: ({ maxPageSize }) => ({ next: async () => ({ done: false, value: { segment: { blobItems: [{ name: listName ?? [...objects.keys()].find(name => name.startsWith(prefix)) }] } } }) }) })
  };
  const store = createContinuationJobStore({ production: true, containerClient: container });
  await store.writeArchive(f.key(first.job.id), envelope); await store.writeArchive(f.key(first.job.id), envelope);
  assert(writes.every(options => options.conditions.ifNoneMatch === '*')); assert(reads.every(read => read.offset === 0 && read.count === CONTINUATION_ARCHIVE_MAX_BYTES + 1));
  assert.deepEqual((await store.listArchives(f.key(first.job.id))).jobIds, [first.job.id]);
  listName = `continuation-jobs/v1/archive/foreign/${songId}/${first.job.id}.json`;
  await assert.rejects(store.listArchives(f.key(first.job.id)), /escaped its owner/);
  rangeOverride = `bytes 0-2/100`;
  await assert.rejects(store.readArchive(f.key(first.job.id)), /Incomplete continuation archive range/);
});
