import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { createProductionJobStore } from '../src/production-job-store.mjs';
import { createProductionJobs, PRODUCTION_JOB_LIMITS, productionResponseBinding, verifyProductionResponseReceipt } from '../src/production-jobs.mjs';
import { createProductionService, dispatchProductionRoute } from '../src/production-api.mjs';
import { runProductionJob } from '../src/production-worker-core.mjs';
import { createProductionWorkerSupervisor } from '../src/production-worker-supervisor.mjs';
import { createOwnerInputEvidence } from '../src/owner-input-evidence.mjs';
import { productionFixture, encodeAdmittedProductionFixture, ids } from './fixtures/production-fixture.mjs';
const hash = value => sha256Hex(stableJson(value));
const ownerKey = sha256Hex('local-production-development');
const songId = ids.song;
test('unknown response evidence version is rejected before loading a response or dispatching', () => {
  const payload = { ownerKey, songId, baseRevisionId: ids.base, responseEvidenceVersion: 2 }, digest = hash(payload);
  assert.throws(() => verifyProductionResponseReceipt({ ownerKey, songId, baseRevisionId: ids.base, requestHash: digest, requestReceiptHash: digest }, { payload, payloadSha256: digest }, null), /Unsupported producer response evidence version/);
});
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'producer-durable-')); t.after(() => rm(root, { recursive: true, force: true }));
  let time = 1_000_000;
  const evidence = createCompositionEvidenceStore({ namespace: 'production-provider-evidence', rootDirectory: path.join(root, 'evidence'), production: false, historicalReader: null });
  const store = createProductionJobStore({ production: false, rootDirectory: path.join(root, 'jobs') });
  const limits = { ...PRODUCTION_JOB_LIMITS, ...overrides.limits };
  const jobs = createProductionJobs({ store, evidence, now: () => time, limits });
  async function admit(label = 'one', song = songId) {
    const attemptId = stableUuid(label), payload = { ownerKey, songId: song, baseRevisionId: ids.base, admissionVersion: 1, fixture: label };
    await evidence.append({ runId: song, attemptId, eventType: 'started', payload });
    const args = { ownerKey, songId: song, attemptId, baseRevisionId: ids.base, requestHash: hash(payload), requestReceiptHash: hash(payload) };
    return { ...await jobs.admit(args), args };
  }
  return { root, jobs, evidence, store, limits, admit, now: () => time, advance: ms => { time += ms; } };
}
test('durable CAS admission survives reopening and same-key ACK loss without duplicate claims', async t => {
  const f = await fixture(t), admitted = await f.admit();
  const reopened = createProductionJobs({ store: createProductionJobStore({ production: false, rootDirectory: path.join(f.root, 'jobs') }), evidence: f.evidence, now: f.now });
  assert.equal((await reopened.get(admitted.args)).status, 'queued');
  assert.equal((await reopened.admit(admitted.args)).reused, true);
  const claims = await Promise.all([f.jobs.claim('worker-one'), reopened.claim('worker-two')]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal((await reopened.get(admitted.args)).status, 'running');
});
test('different keys and devices cannot occupy the same Song; backlog is bounded across Songs', async t => {
  const f = await fixture(t, { limits: { maxPending: 2 } }); await f.admit();
  await assert.rejects(f.admit('two'), error => error.code === 'production_active_request');
  await f.admit('three', stableUuid('other-song'));
  await assert.rejects(f.admit('four', stableUuid('third-song')), error => error.code === 'production_queue_full');
});
test('expired pre-dispatch lease requeues; reservation expiry is unknown and never redispatches', async t => {
  const f = await fixture(t), item = await f.admit();
  const first = await f.jobs.claim('first'); f.advance(f.limits.leaseMs + 1);
  const resumed = await f.jobs.claim('second'); assert.equal(resumed.attemptId, first.attemptId); assert.notEqual(first.leaseToken, resumed.leaseToken);
  await assert.rejects(f.jobs.reserve(first.attemptId, first.leaseToken, {}), error => error.code === 'production_lease_lost');
  await f.jobs.reserve(resumed.attemptId, resumed.leaseToken, { fixture: true }); f.advance(f.limits.leaseMs + 1);
  assert.equal(await f.jobs.claim('third'), null);
  const saved = await f.jobs.get(item.args); assert.equal(saved.workflow.status, 'reconciliation_required'); assert.equal(saved.provider.status, 'unknown');
  await assert.rejects(f.admit('replacement'), error => error.code === 'production_active_request');
});
test('raw response persisted before lost ledger ACK recovers without inference', async t => {
  const f = await fixture(t), item = await f.admit(), claim = await f.jobs.claim('first');
  await f.jobs.reserve(claim.attemptId, claim.leaseToken, {});
  await f.evidence.append({ runId: songId, attemptId: claim.attemptId, eventType: 'raw_response', payload: { value: { exact: 'unchanged' } } });
  f.advance(f.limits.leaseMs + 1);
  const recovered = await f.jobs.claim('recovery'); let dispatched = 0;
  const result = await runProductionJob({ jobs: f.jobs, claim: recovered, limits: f.limits,
    loadRequest: async () => ({ readResponse: () => f.evidence.readEvent({ runId: songId, attemptId: claim.attemptId, eventType: 'raw_response' }) }),
    dispatch: async () => { dispatched++; }, preflight: () => assert.fail('No inference preparation during response recovery'), retainResponse: () => assert.fail('Already retained'),
    processResponse: async () => ({ candidate: { status: 'valid' }, publication: { status: 'saved', revisionId: ids.saved } }), retainFailure: () => assert.fail('Unexpected failure') });
  assert.equal(dispatched, 0); assert.equal(result.status, 'completed'); assert.equal((await f.jobs.get(item.args)).publication.status, 'saved');
});
test('cancellation arbitration persists; publication latch reports actual unavailability', async t => {
  const f = await fixture(t), item = await f.admit(), claim = await f.jobs.claim('first');
  await f.jobs.cancel(item.args);
  await assert.rejects(f.jobs.beginPublication(claim.attemptId, claim.leaseToken, { publicationId: ids.saved }), error => error.code === 'production_cancelled');
  const other = await fixture(t), next = await other.admit(), publisher = await other.jobs.claim('publisher');
  await other.jobs.beginPublication(publisher.attemptId, publisher.leaseToken, { publicationId: ids.saved });
  const cancelled = await other.jobs.cancel(next.args); assert.equal(cancelled.cancellationUnavailable, true); assert.match(cancelled.message, /pending/);
  assert.equal((await other.evidence.readEvent({ runId: songId, attemptId: publisher.attemptId, eventType: 'admission' })).payload.action, 'apply');
});
test('archive readback frees hot capacity and retained tombstone prevents replay', async t => {
  const f = await fixture(t, { limits: { maxJobs: 1 } }), first = await f.admit(), claim = await f.jobs.claim('worker');
  await f.jobs.finish(claim.attemptId, claim.leaseToken, 'failed');
  await f.admit('new');
  assert.equal((await f.store.readVersioned()).value.jobs.length, 1);
  assert.equal((await f.jobs.admit(first.args)).reused, true);
  assert.ok(await f.evidence.readEvent({ runId: songId, attemptId: first.args.attemptId, eventType: 'job_archive' }));
  const page = await f.evidence.listStarts({ runId: songId }); assert.ok(page.attemptIds.includes(first.args.attemptId));
});
test('failed archive retention cannot delete the only hot job', async t => {
  const f = await fixture(t), item = await f.admit(), claim = await f.jobs.claim('worker'); await f.jobs.finish(claim.attemptId, claim.leaseToken, 'failed');
  const broken = createProductionJobs({ store: f.store, evidence: { ...f.evidence, append: async () => { throw new Error('archive outage'); } }, now: f.now });
  await assert.rejects(broken.archive(item.args), /archive outage/); assert.equal((await f.store.readVersioned()).value.jobs.length, 1);
});
test('opaque cursors reject modification, foreign owner and wrong Song', async t => {
  const f = await fixture(t), binding = { ownerKey, songId, namespace: 'production-provider-evidence', limit: 25 };
  const cursor = await f.jobs.cursor({ raw: 'retained-blob-token' }, binding);
  assert.deepEqual(await f.jobs.cursor(cursor, binding), { raw: 'retained-blob-token' });
  for (const other of [{ ...binding, ownerKey: 'other' }, { ...binding, songId: ids.base }]) await assert.rejects(f.jobs.cursor(cursor, other), error => error.code === 'invalid_production_cursor');
  await assert.rejects(f.jobs.cursor(cursor.slice(0, -5), binding), error => error.code === 'invalid_production_cursor');
});
test('history traverses empty raw Blob pages, caps scans, verifies envelopes and preserves collection capabilities', async t => {
  const f = await fixture(t); const item = await f.admit(); let scans = 0;
  const store = { ...f.evidence, listStarts: async ({ cursor }) => { scans++; return scans <= 4 ? { attemptIds: [], cursor: `page-${scans}` } : { attemptIds: [item.args.attemptId], cursor: null }; } };
  const deps = { jobs: f.jobs, store, song: async () => ({}), references: async () => [], runtimeConfig: { composerDispatchEnabled: false } };
  const service = createProductionService(deps), first = await service.history({ ownerKey, songId });
  assert.equal(scans, 4); assert.deepEqual(first.attempts, []); assert.equal(first.partial, true); assert.ok(first.cursor);
  const next = await service.history({ ownerKey, songId, cursor: first.cursor }); assert.equal(next.attempts.length, 1); assert.equal(next.cursor, null); assert.equal(next.activeAttemptId, item.args.attemptId); assert.equal(next.attempts[0].providerInput, undefined);
  const capabilities = await dispatchProductionRoute({ method: 'GET', pathname: `/v1/songs/${songId}/production-decisions` }, deps); assert.ok(capabilities.body.capabilityManifest); assert.equal(capabilities.body.attempts, undefined);
  const receipt = path.join(f.root, 'evidence', songId, item.args.attemptId, 'started.json'), invalid = JSON.parse(await readFile(receipt)); invalid.payload.fixture = 'tampered'; await writeFile(receipt, JSON.stringify(invalid));
  await assert.rejects(service.history({ ownerKey, songId }), /integrity/);
});
test('permission and service failures are not empty history; production status requires authenticated identity', async t => {
  const f = await fixture(t), deps = { jobs: f.jobs, store: { ...f.evidence, listStarts: async () => { throw new Error('permission denied'); } }, song: async () => ({}), runtimeConfig: { production: true } };
  await assert.rejects(createProductionService(deps).history({ ownerKey, songId }), /permission denied/);
  await assert.rejects(dispatchProductionRoute({ method: 'GET', pathname: `/v1/songs/${songId}/production-decisions/history` }, deps), error => error.status === 401);
});
test('production Blob CAS transport uses bounded reads and rejects lost/tampered ranges', async () => {
  let bytes = null, etag = null;
  const containerClient = { getBlockBlobClient(name) { assert.equal(name, 'production-jobs/v1/ledger.json'); return {
    async download(offset, count) { assert.ok(count <= 4 * 1024 * 1024 + 1); if (!bytes) throw Object.assign(new Error('absent'), { statusCode: 404, code: 'BlobNotFound' }); return { etag, contentLength: bytes.length, contentRange: `bytes 0-${bytes.length - 1}/${bytes.length}`, readableStreamBody: Readable.from([bytes]) }; },
    async uploadData(next, { conditions }) { if ((conditions.ifNoneMatch && bytes) || (conditions.ifMatch && conditions.ifMatch !== etag)) throw Object.assign(new Error('CAS'), { statusCode: 412, code: 'ConditionNotMet' }); bytes = Buffer.from(next); etag = `v${Number(etag?.slice(1) ?? 0) + 1}`; }
  }; } };
  const store = createProductionJobStore({ production: true, containerClient }); assert.equal(await store.readVersioned(), null); assert.equal(await store.compareAndSwap(null, { version: 1 }), true); assert.equal(await store.compareAndSwap(null, {}), false); assert.deepEqual((await store.readVersioned()).value, { version: 1 });
  const denied = createProductionJobStore({ production: true, containerClient: { getBlockBlobClient: () => ({ download: async () => { throw Object.assign(new Error('denied'), { statusCode: 403 }); } }) } }); await assert.rejects(denied.readVersioned(), /denied/);
});
test('disabled supervisor never instantiates storage or provider services', async () => {
  let calls = 0; const supervisor = createProductionWorkerSupervisor({ enabled: false, serviceFactory: async () => { calls++; throw new Error('no cloud'); } }); supervisor.start(); await supervisor.pump(); await supervisor.stop(); assert.equal(calls, 0); assert.equal(supervisor.status().started, false);
});
test('HTTP POST returns durable 202 before provider; explicit worker publishes then ACK recovery returns same revision', async t => {
  const f = await fixture(t), musical = productionFixture(), ownerEvidence = createOwnerInputEvidence({ store: createCompositionEvidenceStore({ namespace: 'owner-input-evidence', rootDirectory: path.join(f.root, 'owner'), production: false, historicalReader: null }) });
  await ownerEvidence.attest(songId, musical.source.document.musicalPlan.ownerInput);
  let current = { songId, currentRevision: { id: ids.base, document: musical.source.document } }, calls = 0, saves = 0; const receipts = new Map();
  const deps = { jobs: f.jobs, store: f.evidence, ownerEvidence, song: async () => ({}), plan: async () => structuredClone(current), references: async () => [], runtimeConfig: { composerDispatchEnabled: true }, prepare: async request => ({ ...request, contractVersion: 2 }),
    invoke: async request => { calls++; await request.beforeDispatch(); const { schemaVersion, binding, ...candidate } = structuredClone(musical.decision); delete candidate.intent.ownerBriefReference; return { value: await encodeAdmittedProductionFixture(candidate, request.input, f.evidence), evidence: { fixture: true } }; },
    append: async (input, { publication }) => { saves++; current = { songId, currentRevision: { id: ids.saved, document: input.document } }; const receipt = { ...current, publishedRevision: current.currentRevision, publication: { ...publication, status: 'saved' } }; receipts.set(publication.publicationId, receipt); return receipt; }, readPublication: async ({ publication }) => receipts.get(publication.publicationId) ?? null };
  const request = { method: 'POST', pathname: `/v1/songs/${songId}/production-decisions`, body: { baseRevisionId: ids.base }, idempotencyKey: 'durable-api-request' };
  const accepted = await dispatchProductionRoute(request, deps); assert.equal(accepted.status, 202); assert.equal(accepted.body.status, 'queued'); assert.equal(calls, 0); assert.equal(accepted.headers['Retry-After'], '2'); assert.match(accepted.headers.Location, /production-decisions/);
  const duplicate = await dispatchProductionRoute(request, { ...deps }); assert.equal(duplicate.body.attemptId, accepted.body.attemptId); assert.equal(calls, 0);
  await assert.rejects(dispatchProductionRoute({ ...request, idempotencyKey: 'other-device-key' }, deps), error => error.code === 'production_active_request');
  const outcome = await createProductionService(deps).runNext({ workerId: 'cpu-fixture' }); assert.equal(outcome.status, 'completed', outcome.error?.stack); assert.equal(calls, 1); assert.equal(saves, 1);
  const readback = await dispatchProductionRoute({ method: 'GET', pathname: `/v1/songs/${songId}/production-decisions/${accepted.body.attemptId}` }, deps); assert.equal(readback.body.publication.status, 'saved'); assert.equal(readback.body.publishedRevision.id, ids.saved);
  assert.equal((await dispatchProductionRoute(request, deps)).body.reused, true); assert.equal(calls, 1); assert.equal(saves, 1);
});
test('actual v3 wire is retained before expansion; explicit disabled recovery consumes only retained bytes', async t => {
  const f = await fixture(t), musical = productionFixture();
  const ownerEvidence = createOwnerInputEvidence({ store: createCompositionEvidenceStore({ namespace: 'owner-input-evidence', rootDirectory: path.join(f.root, 'owner'), production: false, historicalReader: null }) });
  await ownerEvidence.attest(songId, musical.source.document.musicalPlan.ownerInput);
  const runtimeConfig = { composerDispatchEnabled: true, coproducerEndpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1', coproducerDeployment: 'serviceroad-coproducer-luna', coproducerModelVersion: 'offline-fixture-version' };
  let current = { songId, currentRevision: { id: ids.base, document: musical.source.document } }, calls = 0, saved = null;
  const deps = { jobs: f.jobs, store: f.evidence, ownerEvidence, song: async () => ({}), plan: async () => structuredClone(current), references: async () => [], runtimeConfig,
    invoke: async () => { calls++; assert.fail('Disabled explicit recovery must never invoke the provider'); },
    append: async (input, { publication }) => { current = { songId, currentRevision: { id: ids.saved, document: input.document } }; return saved = { ...current, publishedRevision: current.currentRevision, publication: { ...publication, status: 'saved' } }; }, readPublication: async () => saved };
  const request = { method: 'POST', pathname: `/v1/songs/${songId}/production-decisions`, body: { baseRevisionId: ids.base }, idempotencyKey: 'actual-wire-retained-recovery' };
  const admitted = await dispatchProductionRoute(request, deps); assert.equal(admitted.status, 202); assert.equal(calls, 0);
  const claim = await f.jobs.claim('crashed-after-receive'); await f.jobs.reserve(claim.attemptId, claim.leaseToken, {});
  const started = await f.evidence.readEvent({ runId: songId, attemptId: claim.attemptId, eventType: 'started' }); assert.equal(started.payload.providerContractVersion, 3);
  assert.ok(started.payload.preparedProviderRequest.preflight.schemaSha256); assert.equal(started.payload.preparedProviderRequest.profile.modelVersion, 'offline-fixture-version');
  const { schemaVersion, binding, ...candidate } = structuredClone(musical.decision); delete candidate.intent.ownerBriefReference;
  const handleValue = await encodeAdmittedProductionFixture(candidate, started.payload.providerInput, f.evidence);
  const { encodeProductionWireCandidate } = await import('../src/production-provider-wire.mjs');
  const value = encodeProductionWireCandidate(handleValue, { schema: started.payload.canonicalResponseSchema, profile: started.payload.preparedProviderRequest.profile });
  await f.evidence.append({ runId: songId, attemptId: claim.attemptId, eventType: 'raw_response', payload: { responseBinding: productionResponseBinding(claim), value, providerEvidence: { fixture: true, exactWireRetained: true } } });
  const rawBefore = await f.evidence.readEvent({ runId: songId, attemptId: claim.attemptId, eventType: 'raw_response' });
  f.advance(f.limits.leaseMs + 1); runtimeConfig.composerDispatchEnabled = false;
  const recovered = await dispatchProductionRoute({ method: 'POST', pathname: `${request.pathname}/${claim.attemptId}/recover`, body: {} }, deps);
  assert.equal(recovered.body.publication.status, 'saved', JSON.stringify(recovered.body.error)); assert.equal(calls, 0); assert.equal(recovered.body.publishedRevision.id, ids.saved);
  const expanded = await f.evidence.readEvent({ runId: songId, attemptId: claim.attemptId, eventType: 'wire_expansion' }); assert.deepEqual(expanded.payload.candidate, handleValue);
  assert.deepEqual(await f.evidence.readEvent({ runId: songId, attemptId: claim.attemptId, eventType: 'raw_response' }), rawBefore);
  // Recovery mode cannot make a queued, response-less job eligible for inference.
  await f.admit('queued-without-response', stableUuid('another-song'));
  assert.equal(await f.jobs.claim('recovery-only', { enabled: false, recoveryOnly: true }), null);
});
test('lost CAS acceptance acknowledgement recovers the accepted identity instead of another attempt', async t => {
  const f = await fixture(t), original = f.store.compareAndSwap;
  let loseAck = true;
  f.store.compareAndSwap = async (...args) => { const result = await original(...args); if (result && loseAck) { loseAck = false; throw new Error('acceptance ACK lost'); } return result; };
  await assert.rejects(f.admit('lost-ack'), /acceptance ACK lost/);
  const retried = await f.admit('lost-ack'); assert.equal(retried.reused, true); assert.equal(retried.job.status, 'queued');
  assert.equal((await f.store.readVersioned()).value.jobs.length, 1);
});
test('expired worker cannot complete a latched publisher or write another output state', async t => {
  const f = await fixture(t), item = await f.admit(), claim = await f.jobs.claim('old-worker');
  await f.jobs.beginPublication(claim.attemptId, claim.leaseToken, { publicationId: ids.saved }); f.advance(f.limits.leaseMs + 1);
  await assert.rejects(f.jobs.finish(claim.attemptId, claim.leaseToken, 'settled', { publication: { status: 'saved' } }), error => error.code === 'production_lease_lost');
  const retained = await f.jobs.get(item.args); assert.equal(retained.publication.status, 'pending'); assert.notEqual(retained.status, 'completed');
});
