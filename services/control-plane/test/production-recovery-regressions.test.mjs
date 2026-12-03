import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { createProductionJobStore } from '../src/production-job-store.mjs';
import { createProductionJobs, PRODUCTION_JOB_LIMITS, productionResponseBinding } from '../src/production-jobs.mjs';
import { createProductionService, dispatchProductionRoute } from '../src/production-api.mjs';
import { runProductionJob } from '../src/production-worker-core.mjs';
import { createOwnerInputEvidence } from '../src/owner-input-evidence.mjs';
import { appendSongPlanRevision, getSongPlanPublication } from '../src/song-plan-repository.mjs';
import { buildSongRootDependencies, songRootContentBindings } from '../src/song-root-dependencies.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { sha256Hex, stableUuid, stableJson } from '../src/domain.mjs';
import { productionFixture, encodeAdmittedProductionFixture, ids } from './fixtures/production-fixture.mjs';
import { createSongPlanTransactionTransport } from './fixtures/song-plan-transaction-transport.mjs';

const ownerKey = sha256Hex('local-production-development'), songId = ids.song;
const endpoint = `/v1/songs/${songId}/production-decisions`;
const hash = value => sha256Hex(stableJson(value));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const unbound = value => { const { schemaVersion, binding, ...candidate } = structuredClone(value); delete candidate.intent.ownerBriefReference; return candidate; };

// Connected offline modules: real local immutable envelopes/CAS, real worker,
// actual appendSongPlanRevision and publication readback. The SQL transport and
// provider are explicit simulations; no deployed SQL/Blob or inference is used.
async function harness(t, { completeRoot = false, legacyOwner = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'producer-recovery-regression-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = productionFixture(), exactOwner = structuredClone(f.source.document.musicalPlan.ownerInput);
  if (legacyOwner) delete f.source.document.musicalPlan.ownerInput;
  if (completeRoot) f.source.document.rootDependencies = buildSongRootDependencies({ document: f.source.document,
    authorities: [{ target: { kind: 'part', id: 'vocal' }, mode: 'score_authoritative', bounds: null }],
    dependencies: [{ id: 'fixture:performer', kind: 'model', scope: { kind: 'part', id: 'vocal' }, state: 'pinned', identity: { id: 'offline-fixture', version: '1', sha256: hash('offline-fixture') }, requires: [], reason: null }] });
  f.source.document = validateSongPlanDocument(f.source.document);
  const transport = createSongPlanTransactionTransport(f.source);
  const evidence = { ...createCompositionEvidenceStore({ namespace: 'production-provider-evidence', rootDirectory: path.join(root, 'evidence'), production: false, historicalReader: null }) };
  const ledger = createProductionJobStore({ production: false, rootDirectory: path.join(root, 'jobs') });
  let time = 1_000_000;
  const limits = { ...PRODUCTION_JOB_LIMITS }, now = () => time;
  const reopenJobs = () => createProductionJobs({ store: ledger, evidence, now, limits });
  const jobs = reopenJobs();
  const ownerEvidence = createOwnerInputEvidence({ store: createCompositionEvidenceStore({ namespace: 'owner-input-evidence', rootDirectory: path.join(root, 'owner'), production: false, historicalReader: null }) });
  if (!legacyOwner) await ownerEvidence.attest(songId, exactOwner);
  let calls = 0;
  const deps = { jobs, store: evidence, ownerEvidence, song: async () => ({ id: songId }), plan: async () => transport.readPlan(), references: async () => [],
    legacyOwnerInput: async () => ({ brief: exactOwner.brief, style: exactOwner.style, ...exactOwner.provenance }),
    runtimeConfig: { composerDispatchEnabled: true }, prepare: async request => ({ ...request, contractVersion: 2 }),
    invoke: async request => { calls++; await request.beforeDispatch(); return { value: await encodeAdmittedProductionFixture(unbound(f.decision), request.input, evidence), evidence: { fixture: 'offline-provider', responseId: 'response-1', status: 'completed' } }; },
    append: (input, options) => appendSongPlanRevision(input, { ...transport.dependencies, ...options }),
    readPublication: input => getSongPlanPublication(input, transport.dependencies) };
  const service = () => createProductionService(deps);
  const post = (key = 'recovery-regression-key') => dispatchProductionRoute({ method: 'POST', pathname: endpoint, body: { baseRevisionId: ids.base }, idempotencyKey: key }, deps);
  const key = (attemptId = stableUuid(`production-decision:${songId}:recovery-regression-key`)) => ({ ownerKey, songId, attemptId });
  const event = (attemptId, eventType) => evidence.readEvent({ runId: songId, attemptId, eventType });
  return { f, deps, jobs, reopenJobs, ledger, evidence, transport, service, post, key, event, advance: () => { time += limits.leaseMs + 1; }, get calls() { return calls; } };
}

test('late successful provider return is retained after actual lease expiry, then recovered once without inference', async t => {
  const h = await harness(t, { completeRoot: true }), returned = deferred(), entered = deferred(), originalInvoke = h.deps.invoke;
  h.deps.invoke = async request => { const output = await originalInvoke(request); entered.resolve(); await returned.promise; return output; };
  const accepted = await h.post(), attempt = accepted.body.attemptId, running = h.service().runNext({ workerId: 'expired-provider-worker' });
  await entered.promise; h.advance();
  assert.equal(await h.jobs.claim('replacement-before-return'), null);
  returned.resolve();
  assert.equal((await running).status, 'reconciliation_required');
  const raw = await h.event(attempt, 'raw_response'), job = await h.jobs.find(h.key(attempt));
  assert.deepEqual(raw.payload.responseBinding, productionResponseBinding(job));
  assert.equal(h.transport.pool.state.revisions.length, 1);
  assert.equal(await h.event(attempt, 'admission'), null);
  assert.equal(await h.event(attempt, 'completed'), null);
  h.deps.runtimeConfig.composerDispatchEnabled = false; h.deps.jobs = h.reopenJobs();
  const recovered = await h.service().recover(h.key(attempt));
  assert.equal(recovered.status, 'completed'); assert.equal(h.calls, 1);
  assert.equal(h.transport.pool.state.revisions.length, 2); assert.equal(h.transport.pool.state.publications.length, 1);
  assert.deepEqual(await h.event(attempt, 'raw_response'), raw);
  assert.equal((await h.service().recover(h.key(attempt))).publishedRevision.id, recovered.publishedRevision.id);
});

test('cancellation plus actual lease expiry retains late success but forbids acceptance and publication', async t => {
  const h = await harness(t), returned = deferred(), entered = deferred(), originalInvoke = h.deps.invoke;
  h.deps.invoke = async request => { const output = await originalInvoke(request); entered.resolve(); await returned.promise; return output; };
  const accepted = await h.post(), attempt = accepted.body.attemptId, running = h.service().runNext();
  await entered.promise; await h.service().cancel(h.key(attempt)); h.advance(); returned.resolve(); await running;
  assert.ok(await h.event(attempt, 'raw_response')); assert.equal(await h.event(attempt, 'completed'), null);
  const recovered = await h.service().recover(h.key(attempt));
  assert.equal(recovered.status, 'cancelled'); assert.equal(await h.service().runNext(), null);
  assert.equal(h.transport.pool.state.revisions.length, 1); assert.equal(h.calls, 1);
});

for (const code of ['composer_provider_rejected', 'composer_incomplete', 'composer_invalid_json']) test(`late ${code} evidence settles an expired reservation without redispatch`, async t => {
  const h = await harness(t), returned = deferred(), entered = deferred(); let calls = 0;
  const providerEvidence = { correlationId: 'offline-failure', status: code === 'composer_incomplete' ? 'incomplete' : 'completed', httpStatus: code === 'composer_provider_rejected' ? 400 : 200, dispatchedAt: '2026-10-07T00:00:00Z', completedAt: '2026-10-07T00:00:01Z', output: [{ text: '{malformed retained output' }] };
  h.deps.invoke = async request => { calls++; await request.beforeDispatch(); entered.resolve(); await returned.promise; throw Object.assign(new Error('Synthetic provider failure'), { code, details: { evidence: providerEvidence } }); };
  const accepted = await h.post(), attempt = accepted.body.attemptId, running = h.service().runNext();
  await entered.promise; h.advance(); assert.equal(await h.jobs.claim('replacement-before-failure'), null); returned.resolve();
  assert.equal((await running).status, 'reconciliation_required');
  const failed = await h.event(attempt, 'provider_failure'); assert.deepEqual(failed.payload.providerEvidence, providerEvidence);
  assert.equal(failed.payload.phase, 'dispatch'); assert.deepEqual(failed.payload.responseBinding, productionResponseBinding(await h.jobs.find(h.key(attempt))));
  h.deps.jobs = h.reopenJobs(); assert.equal(await h.service().runNext(), null);
  const saved = await h.service().status(h.key(attempt)); assert.equal(saved.workflow.status, 'failed');
  assert.equal(saved.provider.status, code === 'composer_provider_rejected' ? 'rejected' : code === 'composer_incomplete' ? 'incomplete' : 'response_retained');
  assert.equal(saved.savedResponse, false); assert.equal(await h.service().recover(h.key(attempt)).then(x => x.workflow.status), 'failed');
  assert.equal(await h.service().runNext(), null); assert.equal(calls, 1); assert.equal(h.transport.pool.state.revisions.length, 1);
  assert.deepEqual(await h.event(attempt, 'provider_failure'), failed);
});

test('terminal failure receipt survives a ledger write failure before terminal ACK and process restart', async t => {
  const h = await harness(t), originalCAS = h.ledger.compareAndSwap; let calls = 0;
  h.deps.invoke = async () => { calls++; throw Object.assign(new Error('Rejected offline'), { code: 'composer_provider_rejected', details: { evidence: { httpStatus: 400, status: 'failed', completedAt: '2026-10-07T00:00:01Z' } } }); };
  const accepted = await h.post(), attempt = accepted.body.attemptId;
  h.ledger.compareAndSwap = async (etag, value) => {
    if (value.jobs.some(job => job.workflow.status === 'failed')) throw new Error('Injected terminal ledger outage before commit');
    return originalCAS(etag, value);
  };
  const failed = await h.service().runNext(); assert.equal(failed.status, 'reconciliation_required');
  assert.match(failed.retentionError.message, /ledger outage/); assert.ok(await h.event(attempt, 'provider_failure'));
  h.ledger.compareAndSwap = originalCAS; h.advance(); h.deps.jobs = h.reopenJobs();
  assert.equal(await h.service().runNext(), null);
  const saved = await h.service().status(h.key(attempt)); assert.equal(saved.workflow.status, 'failed'); assert.equal(saved.provider.status, 'rejected'); assert.equal(calls, 1);
});

test('lost terminal ledger acknowledgement after commit remains failed on restart without another invocation', async t => {
  const h = await harness(t), originalCAS = h.ledger.compareAndSwap; let calls = 0, loseAck = true;
  h.deps.invoke = async () => { calls++; throw Object.assign(new Error('Rejected offline'), { code: 'composer_provider_rejected', details: { evidence: { httpStatus: 400, completedAt: '2026-10-07T00:00:01Z' } } }); };
  const accepted = await h.post();
  h.ledger.compareAndSwap = async (etag, value) => {
    const result = await originalCAS(etag, value);
    if (result && loseAck && value.jobs.some(job => job.workflow.status === 'failed')) { loseAck = false; throw new Error('Injected terminal ledger ACK lost after commit'); }
    return result;
  };
  const outcome = await h.service().runNext(); assert.equal(outcome.status, 'reconciliation_required'); assert.match(outcome.retentionError.message, /ACK lost/);
  h.deps.jobs = h.reopenJobs(); assert.equal(await h.service().runNext(), null);
  assert.equal((await h.service().recover(h.key(accepted.body.attemptId))).provider.status, 'rejected'); assert.equal(calls, 1);
});

for (const result of ['success', 'failure']) test(`a started-receipt read outage after returned ${result} cannot prevent immutable result retention`, async t => {
  const h = await harness(t), originalInvoke = h.deps.invoke, originalRead = h.evidence.readEvent;
  const providerEvidence = { httpStatus: 400, completedAt: '2026-10-07T00:00:01Z', fixture: 'returned terminal failure' };
  h.deps.invoke = async request => {
    const output = await originalInvoke(request);
    h.evidence.readEvent = async input => { if (input.eventType === 'started') throw new Error('Injected started-read outage after provider return'); return originalRead(input); };
    if (result === 'failure') throw Object.assign(new Error('Rejected offline'), { code: 'composer_provider_rejected', details: { evidence: providerEvidence } });
    return output;
  };
  const accepted = await h.post(), attempt = accepted.body.attemptId;
  await h.service().runNext();
  const retained = await originalRead({ runId: songId, attemptId: attempt, eventType: result === 'success' ? 'raw_response' : 'provider_failure' });
  assert.ok(retained); assert.equal(retained.payload.responseBinding.requestReceiptHash, (await originalRead({ runId: songId, attemptId: attempt, eventType: 'started' })).payloadSha256);
  if (result === 'failure') assert.deepEqual(retained.payload.providerEvidence, providerEvidence);
  h.evidence.readEvent = originalRead; h.advance(); h.deps.runtimeConfig.composerDispatchEnabled = false;
  const saved = await h.service().recover(h.key(attempt)); assert.equal(result === 'success' ? saved.status : saved.provider.status, result === 'success' ? 'completed' : 'rejected');
  assert.equal(h.calls, 1);
});

test('actual heartbeat lease failure aborts execution but still retains its late returned failure', async t => {
  const h = await harness(t), accepted = await h.post(), claim = await h.jobs.claim('heartbeat-worker'); let failures = 0, dispatched = 0;
  const started = await h.event(claim.attemptId, 'started'), terminal = { code: 'composer_incomplete', details: { evidence: { status: 'incomplete' } } };
  // A short real timer drives runProductionJob's heartbeat; the jobs module still
  // uses its actual CAS lease/fence and virtual clock advanced past expiry.
  const result = await runProductionJob({ jobs: h.jobs, claim, limits: { ...PRODUCTION_JOB_LIMITS, leaseMs: 30 },
    loadRequest: async () => ({ started, requestHash: claim.requestHash, readResponse: async () => null }), preflight: async () => {},
    dispatch: async (_job, _request, { signal }) => {
      dispatched++; h.advance();
      // Keep the event loop alive while the worker's unref heartbeat fires.
      await new Promise(resolve => { const timer = setTimeout(resolve, 1000); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
      assert.equal(signal.aborted, true); throw Object.assign(new Error('Late incomplete provider result'), terminal);
    },
    retainResponse: () => assert.fail('The simulated provider returned an error'), processResponse: () => assert.fail('An expired worker cannot accept a response'),
    retainFailure: async (job, error, { request, phase }) => {
      failures++; assert.equal(phase, 'dispatch'); assert.equal(request.started.payloadSha256, claim.requestReceiptHash);
      await h.evidence.append({ runId: songId, attemptId: claim.attemptId, eventType: 'provider_failure', payload: { responseBinding: productionResponseBinding(job), phase, failure: { code: error.code, message: error.message }, providerEvidence: error.details.evidence } });
      return { workflow: 'failed', provider: { status: 'incomplete' } };
    } });
  assert.equal(result.status, 'reconciliation_required'); assert.equal(failures, 1); assert.equal(dispatched, 1);
  assert.equal(await h.jobs.claim('recover-terminal-failure'), null);
  assert.equal((await h.service().status(h.key(accepted.body.attemptId))).provider.status, 'incomplete'); assert.equal(h.transport.pool.state.revisions.length, 1);
});

test('a reclaimed pre-dispatch worker diagnostic cannot displace the real provider failure across a lost terminal write', async t => {
  const h = await harness(t), accepted = await h.post(), attempt = accepted.body.attemptId;
  const oldEntered = deferred(), oldRelease = deferred(), providerEntered = deferred(), providerRelease = deferred();
  const readPlan = h.deps.plan, originalCAS = h.ledger.compareAndSwap; let holdOld = true, calls = 0;
  h.deps.plan = async () => { if (holdOld) { holdOld = false; oldEntered.resolve(); await oldRelease.promise; } return readPlan(); };
  h.deps.invoke = async request => {
    calls++; await request.beforeDispatch(); providerEntered.resolve(); await providerRelease.promise;
    throw Object.assign(new Error('Returned rejection after worker replacement'), { code: 'composer_provider_rejected', details: { evidence: { httpStatus: 400, completedAt: '2026-10-07T00:00:01Z', responseId: 'actual-returned-failure' } } });
  };
  const oldWork = h.service().runNext({ workerId: 'old-preflight' }); await oldEntered.promise; h.advance();
  const newWork = h.service().runNext({ workerId: 'replacement-dispatch' }); await providerEntered.promise;
  oldRelease.resolve(); assert.equal((await oldWork).status, 'reconciliation_required');
  const diagnostic = await h.event(attempt, 'failed'); assert.equal(diagnostic.payload.phase, 'preflight'); assert.equal(diagnostic.payload.providerEvidence, null);
  h.ledger.compareAndSwap = async (etag, value) => { if (value.jobs.some(job => job.workflow.status === 'failed')) throw new Error('Injected terminal write outage'); return originalCAS(etag, value); };
  providerRelease.resolve(); assert.equal((await newWork).status, 'reconciliation_required');
  const failure = await h.event(attempt, 'provider_failure'); assert.equal(failure.payload.providerEvidence.responseId, 'actual-returned-failure');
  assert.deepEqual(await h.event(attempt, 'failed'), diagnostic);
  h.ledger.compareAndSwap = originalCAS; h.advance(); h.deps.jobs = h.reopenJobs();
  assert.equal(await h.service().runNext(), null);
  const recovered = await h.service().status(h.key(attempt)); assert.equal(recovered.provider.status, 'rejected'); assert.equal(recovered.workflow.status, 'failed');
  assert.equal(calls, 1); assert.equal(h.transport.pool.state.revisions.length, 1);
});

test('unknown failure evidence never clears its reservation or permits automatic inference', async t => {
  const h = await harness(t); let calls = 0;
  h.deps.invoke = async () => { calls++; throw Object.assign(new Error('Connection lost'), { code: 'composer_provider_rejected', details: { evidence: { outcome: 'unknown', dispatchedAt: '2026-10-07T00:00:00Z' } } }); };
  const accepted = await h.post(); await h.service().runNext(); h.advance(); h.deps.jobs = h.reopenJobs();
  assert.equal(await h.service().runNext(), null); const saved = await h.service().recover(h.key(accepted.body.attemptId));
  assert.equal(saved.provider.status, 'unknown'); assert.equal(saved.workflow.status, 'reconciliation_required'); assert.equal(calls, 1);
});

for (const eventType of ['raw_response', 'provider_failure', 'failed']) for (const binding of ['missing', 'foreign']) test(`${eventType} ${binding} response binding cannot reconcile a versioned request`, async t => {
  const h = await harness(t), accepted = await h.post(), attempt = accepted.body.attemptId, claim = await h.jobs.claim('crashed-worker');
  await h.jobs.reserve(attempt, claim.leaseToken, {}); h.advance();
  const payload = eventType === 'raw_response' ? { value: {} } : { phase: 'dispatch', failure: { code: 'composer_provider_rejected' }, providerEvidence: { httpStatus: 400 } };
  if (binding === 'foreign') payload.responseBinding = { ...productionResponseBinding(claim), requestHash: hash('different-request') };
  await h.evidence.append({ runId: songId, attemptId: attempt, eventType, payload });
  await assert.rejects(h.service().recover(h.key(attempt)), /evidence binding failed/);
  assert.equal((await h.service().status(h.key(attempt))).provider.status, 'unknown'); assert.equal(h.calls, 0); assert.equal(h.transport.pool.state.revisions.length, 1);
});

for (const legacyOwner of [false, true]) test(`proposal rebinds complete trusted root before latch and actual revision publication (${legacyOwner ? 'restored owner' : 'attested owner'})`, async t => {
  const h = await harness(t, { completeRoot: true, legacyOwner }), before = structuredClone(h.f.source.document);
  const originalBegin = h.jobs.beginPublication; let publicationLatches = 0;
  h.jobs.beginPublication = async (...args) => { publicationLatches++; const completed = await h.event(args[0], 'completed'); assert.ok(completed); return originalBegin(...args); };
  const accepted = await h.post(), result = await h.service().runNext(); assert.equal(result.status, 'completed', result.error?.stack);
  const saved = await h.service().status(h.key(accepted.body.attemptId)), document = saved.publishedRevision.document;
  assert.deepEqual(document.rootDependencies.contentBindings, songRootContentBindings(document));
  assert.deepEqual(document.rootDependencies.authorities, before.rootDependencies.authorities);
  assert.deepEqual(document.rootDependencies.dependencies, before.rootDependencies.dependencies);
  assert.equal(document.rootDependencies.contentBindings.productionHash, hash(document.production));
  assert.deepEqual(document.composition, before.composition); assert.equal(publicationLatches, 1);
  assert.equal(h.transport.pool.state.revisions.length, 2); assert.equal(h.transport.pool.state.publications.length, 1);
  const insert = h.transport.pool.queries.find(q => q.q.startsWith('INSERT dbo.SongPlanPublications'));
  assert.ok(h.transport.pool.queries.some(q => q.transactionId === insert.transactionId && q.q.includes('FROM dbo.MusicReferenceSnapshots r')));
  if (legacyOwner) { assert.ok(document.musicalPlan.ownerInput); assert.notEqual(document.rootDependencies.contentBindings.planStructureHash, before.rootDependencies.contentBindings.planStructureHash); }
});

test('tampered root is rejected before provider admission or publication latch', async t => {
  const h = await harness(t, { completeRoot: true });
  const row = h.transport.pool.state.revisions[0], document = JSON.parse(row.DocumentJson); document.rootDependencies.contentBindings.productionHash = hash('forged'); row.DocumentJson = stableJson(document);
  await assert.rejects(h.post(), { code: 'song_root_dependencies_changed' }); assert.equal(h.calls, 0);
  assert.equal(await h.event(h.key().attemptId, 'started'), null); assert.equal(await h.event(h.key().attemptId, 'admission'), null);
});

test('held initial admission stays pending in GET/history; explicit recovery and same-key POST share immutable identity', async t => {
  const h = await harness(t), held = deferred(), entered = deferred(), actualAdmit = h.jobs.admit; let first = true;
  h.jobs.admit = async args => { if (first) { first = false; entered.resolve(); await held.promise; } return actualAdmit(args); };
  const initial = h.post(); await entered.promise;
  const key = h.key(), started = await h.event(key.attemptId, 'started');
  assert.equal((await h.service().status(key)).status, 'admission_pending');
  const history = await h.service().history({ ownerKey, songId }); assert.equal(history.activeAttemptId, key.attemptId); assert.equal(history.attempts[0].workflow.status, 'admission_pending');
  h.deps.runtimeConfig.composerDispatchEnabled = false;
  const [recovered, reposted] = await Promise.all([h.service().recover(key), h.post()]);
  assert.equal(recovered.status, 'queued'); assert.equal(reposted.body.attemptId, key.attemptId);
  held.resolve(); assert.equal((await initial).body.attemptId, key.attemptId);
  assert.equal((await h.ledger.readVersioned()).value.jobs.length, 1); assert.deepEqual(await h.event(key.attemptId, 'started'), started);
  assert.equal(await h.service().runNext(), null); assert.equal(h.calls, 0);
});

test('cancellation during held missing-ledger admission survives the later CAS and recovery', async t => {
  const h = await harness(t), held = deferred(), entered = deferred(), actualAdmit = h.jobs.admit;
  h.jobs.admit = async args => { entered.resolve(); await held.promise; return actualAdmit(args); };
  const initial = h.post(); await entered.promise; const key = h.key();
  assert.equal((await h.service().cancel(key)).status, 'cancelled');
  held.resolve(); assert.equal((await initial).body.status, 'cancelled');
  h.deps.jobs = h.reopenJobs(); assert.equal((await h.service().recover(key)).status, 'cancelled'); assert.equal(await h.service().runNext(), null);
  assert.equal((await h.event(key.attemptId, 'admission')).payload.action, 'cancel'); assert.equal(h.calls, 0); assert.equal(h.transport.pool.state.revisions.length, 1);
});

test('cancel after the admission latch read survives a delayed CAS and lost admission acknowledgement with dispatch disabled', async t => {
  const h = await harness(t), held = deferred(), entered = deferred(), originalCAS = h.ledger.compareAndSwap; let first = true;
  h.ledger.compareAndSwap = async (etag, value) => {
    if (first && value.jobs.some(job => job.workflow.status === 'queued')) {
      first = false; entered.resolve(); await held.promise;
      assert.equal(await originalCAS(etag, value), true); throw new Error('Injected admitted CAS ACK loss');
    }
    return originalCAS(etag, value);
  };
  const initial = h.post(), rejected = assert.rejects(initial, /CAS ACK loss/); await entered.promise;
  assert.equal((await h.service().cancel(h.key())).status, 'cancelled'); held.resolve(); await rejected;
  assert.equal((await h.jobs.find(h.key())).workflow.status, 'queued', 'The simulated crash occurred before the API post-CAS latch repair.');
  h.deps.runtimeConfig.composerDispatchEnabled = false; h.deps.jobs = h.reopenJobs();
  assert.equal((await h.service().status(h.key())).status, 'cancelled');
  assert.equal((await h.service().history({ ownerKey, songId })).attempts[0].status, 'cancelled');
  h.deps.runtimeConfig.composerDispatchEnabled = true;
  const replacement = await h.post('deliberate-request-after-cancellation');
  assert.equal(replacement.status, 202); assert.notEqual(replacement.body.attemptId, h.key().attemptId);
  assert.equal((await h.deps.jobs.find(h.key())).workflow.status, 'cancelled', 'The normal new-key action repairs cancellation without hidden recovery.');
  h.deps.runtimeConfig.composerDispatchEnabled = false;
  assert.equal((await h.service().recover(h.key())).status, 'cancelled');
  assert.equal((await h.deps.jobs.find(h.key())).workflow.status, 'cancelled');
  assert.equal(await h.service().runNext(), null); assert.equal(h.calls, 0);
});

test('pending admission recovery rejects foreign owner and changed source without creating a ledger job', async t => {
  const h = await harness(t); h.jobs.admit = async () => { throw new Error('Injected admission outage'); };
  await assert.rejects(h.post(), /admission outage/); const key = h.key(); h.deps.jobs = h.reopenJobs();
  await assert.rejects(h.service().recover({ ...key, ownerKey: 'another-owner' }), { code: 'not_found' });
  const row = h.transport.pool.state.revisions[0], document = JSON.parse(row.DocumentJson); document.notes = 'Changed at the same synthetic revision'; row.DocumentJson = stableJson(document);
  await assert.rejects(h.service().recover(key), { code: 'production_sources_changed' });
  assert.equal(await h.deps.jobs.find(key), null); assert.equal((await h.service().status(key)).status, 'admission_pending'); assert.equal(h.calls, 0);
});
