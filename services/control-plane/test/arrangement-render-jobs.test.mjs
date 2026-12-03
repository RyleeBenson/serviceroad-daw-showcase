import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { createProductionJobs, PRODUCTION_JOB_LIMITS } from '../src/production-jobs.mjs';
import { createArrangementRenderService, createDurableArrangementDispatcher } from '../src/arrangement-render-jobs.mjs';
import { createArrangementRenderWorkerSupervisor } from '../src/arrangement-render-worker-supervisor.mjs';
const id = x => stableUuid(`durable-arrangement-test:${x}`), hash = x => sha256Hex(stableJson(x));

function fixture(options = {}) {
  let ledger = null, version = 0, clock = 1000, renderCount = 0, registerCount = 0, registered = null, assetPresent = false, loseAdmissionAck = false;
  const events = new Map(), songId = id('song'), revisionId = id('revision'), ownerKey = 'owner';
  const arrangement = { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 120 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' },
    tracks: [{ id: id('track'), name: 'Original', kind: 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [{ id: id('clip'), trackId: id('track'), source: { assetId: id('source'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 4800 }, timelineStartFrame: 0, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] }] };
  const saved = { planRevisionId: revisionId, currentRevisionId: revisionId, document: { arrangement, rootDependencies: { scope: 'original' } }, arrangement,
    assets: [{ id: id('source'), sha256: 'a'.repeat(64), byteCount: 19244, blobName: 'source.wav', sampleRateHz: 48000, channels: 2 }], references: [] };
  const artifact = { songId, planRevisionId: revisionId, arrangementId: arrangement.id, sourceAssetIds: [id('source')], activeClipCount: 1, timelineFrames: 4800, decodedSampleCount: 4800, durationMs: 100, sampleRateHz: 48000, channels: 2, decoder: 'ffmpeg', decoderVersion: 'fixture',
    asset: { id: id('asset'), sha256: 'b'.repeat(64), byteCount: 19244, contentType: 'audio/wav', sampleRateHz: 48000, channels: 2 } };
  const evidence = {
    async listStarts({ runId, limit = 25 }) { return { attemptIds: [...events.values()].filter(event => event.runId === runId && event.eventType === 'started').slice(0, limit).map(event => event.attemptId), cursor: null }; },
    async readEvent(q) { return structuredClone(events.get(`${q.runId}:${q.attemptId}:${q.eventType}`) ?? null); },
    async append(q) { const key = `${q.runId}:${q.attemptId}:${q.eventType}`, value = { schemaVersion: 1, runId: q.runId, attemptId: q.attemptId, eventType: q.eventType, payload: structuredClone(q.payload), payloadSha256: hash(q.payload) }; if (events.has(key) && hash(events.get(key)) !== hash(value)) throw new Error('Immutable conflict'); events.set(key, value); }
  };
  const store = {
    async readVersioned() { return ledger ? { value: structuredClone(ledger), etag: String(version) } : null; },
    async compareAndSwap(etag, value) { if ((ledger ? String(version) : null) !== etag) return false; ledger = structuredClone(value); version++; if (loseAdmissionAck && value.jobs.length) { loseAdmissionAck = false; throw new Error('Committed admission lost ACK'); } return true; }
  };
  const jobs = createProductionJobs({ store, evidence, now: () => clock });
  let execute = async options => { const { asset, ...prepared } = artifact; await options.onRendered({ ...prepared, output: { sha256: asset.sha256, byteCount: asset.byteCount, contentType: 'audio/wav' } }); assetPresent = true; return { body: { prepared: structuredClone(artifact) } }; };
  let register = async () => { registered = { id: id('render'), ...structuredClone(artifact) }; return { registered: true, arrangementRenderId: registered.id }; };
  let lookup = async () => registered;
  const operations = { async getSavedSource() { return structuredClone(saved); }, async validateProducerAdmission() {}, async executeRender(options) { renderCount++; return execute(options); }, async dispatch() { throw new Error('Synchronous bypass must never run'); } };
  const service = createArrangementRenderService({ operations, jobs, evidence, enabled: true, coordinatorReady: async () => true, findAsset: async () => assetPresent ? artifact.asset : null,
    registerRender: async input => { registerCount++; return register(input); }, findRender: (...args) => lookup(...args),
    retainCandidate: async () => { registered = { id: id('render'), ...structuredClone(artifact), productionDisposition: { status: 'stale_unaccepted' }, candidateReceiptHash: 'e'.repeat(64) }; return { status: 'unaccepted', contentHash: 'e'.repeat(64) }; }, ...options });
  const input = { ownerKey, songId, planRevisionId: revisionId, idempotencyKey: 'durable-key-1' };
  const key = attempt => ({ ownerKey, songId, attemptId: attempt.attemptId });
  return { service, operations, jobs, evidence, input, key, saved, artifact,
    setExecute: fn => { execute = fn; }, setRegister: fn => { register = fn; }, setLookup: fn => { lookup = fn; }, setRegistered: value => { registered = value; }, setAsset: value => { assetPresent = value; },
    expire: () => { clock += PRODUCTION_JOB_LIMITS.leaseMs + 1; }, loseAdmission: () => { loseAdmissionAck = true; }, counts: () => ({ renderCount, registerCount }) };
}

test('durable HTTP render returns admission only; same-key replay and worker produce one exact registered output', async () => {
  const f = fixture(), dispatcher = createDurableArrangementDispatcher({ operations: f.operations, service: f.service });
  const response = { writeHead(status) { this.status = status; }, end(bytes) { this.body = JSON.parse(bytes); } };
  const request = Readable.from([JSON.stringify({ planRevisionId: f.input.planRevisionId })]); request.method = 'POST'; request.headers = { 'idempotency-key': 'durable-key-1' }; request.identity = { subject: 'owner' };
  await dispatcher({ request, response, url: new URL(`http://local/v1/songs/${f.input.songId}/arrangement/render`) });
  assert.equal(response.status, 202); assert.equal(response.body.job.status, 'queued'); assert.equal(f.counts().renderCount, 0); assert.ok(response.body.statusUrl);
  await f.service.runNext({ workerId: 'cpu' }); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 1 });
  const replay = await f.service.admit({ ...f.input, ownerKey: sha256Hex('owner') }); assert.equal(replay.status, 'completed'); assert.equal(replay.render.asset.sha256, f.artifact.asset.sha256); assert.equal(replay.reused, true);
  assert.equal(await f.service.status({ ...f.key(replay), ownerKey: 'foreign' }), null);
  await assert.rejects(f.service.admit({ ...f.input, ownerKey: sha256Hex('owner'), planRevisionId: id('other-revision') }), { code: 'arrangement_idempotency_conflict' });
});

test('lost durable admission acknowledgement resumes the same attempt without executing HTTP work', async () => {
  const f = fixture(); f.loseAdmission(); await assert.rejects(f.service.admit(f.input), /lost ACK/);
  const job = await f.service.admit(f.input); assert.equal(job.reused, true); assert.equal(job.status, 'queued'); assert.equal(f.counts().renderCount, 0);
  await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).status, 'completed');
});

test('Song root changes before execution reject the retained snapshot without rendering', async () => {
  const f = fixture(), job = await f.service.admit(f.input); f.saved.document.rootDependencies.scope = 'new';
  await f.service.runNext({ workerId: 'cpu' }); const state = await f.service.status(f.key(job));
  assert.equal(f.counts().renderCount, 0); assert.equal(state.workflow.status, 'failed'); assert.equal(state.error.code, 'arrangement_snapshot_changed');
});

test('SQL commit followed by lost ACK is recovered by exact artifact tuple without rerender or candidate downgrade', async () => {
  const f = fixture(), job = await f.service.admit(f.input);
  f.setRegister(async () => { f.setRegistered({ id: id('render'), ...f.artifact }); throw new Error('SQL commit lost ACK'); });
  await f.service.runNext({ workerId: 'cpu' }); const state = await f.service.status(f.key(job));
  assert.equal(state.status, 'completed'); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 1 });
});

test('publication readback outage retains output; later worker reads committed render without invoking FFmpeg again', async () => {
  const f = fixture(), job = await f.service.admit(f.input); let outage = false;
  f.setRegister(async () => { outage = true; f.setRegistered({ id: id('render'), ...f.artifact }); return { registered: true, arrangementRenderId: id('render') }; });
  f.setLookup(async () => { if (outage) throw new Error('SQL readback offline'); return null; });
  await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).status, 'outcome_unknown');
  f.setLookup(async () => ({ id: id('render'), ...f.artifact })); await f.service.runNext({ workerId: 'replacement' });
  assert.equal((await f.service.status(f.key(job))).status, 'completed'); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 1 });
});

test('late returned output survives lease loss and is published by replacement without another render', async () => {
  const f = fixture(), job = await f.service.admit(f.input); f.setExecute(async () => { f.expire(); return { body: { prepared: f.artifact } }; });
  await f.service.runNext({ workerId: 'old' }); assert.equal((await f.service.status(f.key(job))).technicalStatus, 'output_saved');
  await f.service.runNext({ workerId: 'new' }); assert.equal((await f.service.status(f.key(job))).status, 'completed'); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 1 });
});

test('staged output and committed asset survive crash before raw receipt; recovery never repeats rendering', async () => {
  const f = fixture(), job = await f.service.admit(f.input);
  f.setExecute(async options => { const { asset, ...prepared } = f.artifact; await options.onRendered({ ...prepared, output: { sha256: asset.sha256, byteCount: asset.byteCount } }); f.setAsset(true); f.expire(); throw new Error('Asset insert ACK lost'); });
  await f.service.runNext({ workerId: 'old' }); await f.service.runNext({ workerId: 'new' });
  assert.equal((await f.service.status(f.key(job))).status, 'completed'); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 1 });
});

test('unknown staged upload without asset readback stays recoverable and blocks automatic redispatch', async () => {
  const f = fixture(), job = await f.service.admit(f.input);
  f.setExecute(async options => { const { asset, ...prepared } = f.artifact; await options.onRendered({ ...prepared, output: { sha256: asset.sha256, byteCount: asset.byteCount } }); throw new Error('Upload outcome unknown'); });
  await f.service.runNext({ workerId: 'old' }); await f.service.recover(f.key(job)); assert.equal(await f.service.runNext({ workerId: 'new' }), null);
  assert.equal((await f.service.status(f.key(job))).status, 'outcome_unknown'); assert.deepEqual(f.counts(), { renderCount: 1, registerCount: 0 });
});

test('cancelled queued work never renders; cancellation during rendering retains output without publication', async () => {
  const f = fixture(), queued = await f.service.admit(f.input); await f.service.cancel(f.key(queued)); assert.equal(await f.service.runNext({ workerId: 'cpu' }), null);
  const g = fixture(), job = await g.service.admit(g.input); g.setExecute(async () => { await g.service.cancel(g.key(job)); return { body: { prepared: g.artifact } }; });
  await g.service.runNext({ workerId: 'cpu' }); const state = await g.service.status(g.key(job));
  assert.equal(state.status, 'cancelled'); assert.equal(state.technicalStatus, 'output_saved'); assert.equal(state.retainedOutput.automaticallyAccepted, false); assert.equal(g.counts().registerCount, 0);
});

test('publication arbitration makes cancellation unavailable after commit intent and preserves saved render', async () => {
  const f = fixture(), job = await f.service.admit(f.input); let cancellation;
  f.setRegister(async () => { cancellation = await f.service.cancel(f.key(job)); f.setRegistered({ id: id('render'), ...f.artifact }); return { registered: true, arrangementRenderId: id('render') }; });
  await f.service.runNext({ workerId: 'cpu' }); assert.equal(cancellation.cancellationUnavailable, true); assert.equal((await f.service.status(f.key(job))).status, 'completed');
});

test('stale producer output is retained on its original revision as unaccepted', async () => {
  const f = fixture(); f.artifact.productionCompilation = { contentHash: 'c'.repeat(64) };
  const job = await f.service.admit({ ...f.input, compilationHash: 'c'.repeat(64) });
  f.setRegister(async () => { throw Object.assign(new Error('New current Song'), { code: 'production_compilation_stale' }); });
  await f.service.runNext({ workerId: 'cpu' }); const state = await f.service.status(f.key(job));
  assert.equal(state.status, 'unaccepted'); assert.equal(state.render.productionDisposition.status, 'stale_unaccepted'); assert.equal(state.render.planRevisionId, f.input.planRevisionId);
});

test('disabled arrangement supervisor does not instantiate storage or execute work', async () => {
  let calls = 0; const supervisor = createArrangementRenderWorkerSupervisor({ enabled: false, serviceFactory: async () => { calls++; } }); supervisor.start(); await supervisor.pump(); await supervisor.stop(); assert.equal(calls, 0);
});


test('immutable starts discover unadmitted and cancelled retained outputs after browser state is lost', async () => {
  const f = fixture(), original = f.jobs.admit; f.jobs.admit = async () => { throw new Error('CAS unavailable before commit'); };
  await assert.rejects(f.service.admit(f.input));
  const pending = (await f.service.list(f.input)).jobs[0]; assert.equal(pending.status, 'admission_pending');
  await f.service.cancel(f.key(pending)); assert.equal((await f.service.recover(f.key(pending))).status, 'cancelled');
  assert.equal((await f.service.list(f.input)).jobs[0].status, 'cancelled');
  f.jobs.admit = original; assert.equal((await f.service.admit(f.input)).status, 'cancelled'); assert.equal(f.counts().renderCount, 0);
  const g = fixture(), job = await g.service.admit(g.input); g.setExecute(async () => { await g.service.cancel(g.key(job)); return { body: { prepared: g.artifact } }; });
  await g.service.runNext({ workerId: 'cpu' }); const retained = (await g.service.list(g.input)).jobs[0]; assert.equal(retained.status, 'cancelled'); assert.ok(retained.retainedOutput.contentUrl);
});

for (const change of ['bytes', 'sources', 'proof']) test(`mismatched committed ${change} cannot become a completed render`, async () => {
  const f = fixture(); f.artifact.recordingProtection = { status: 'verified', marker: 'original-proof' }; const job = await f.service.admit(f.input);
  f.setRegister(async () => { const altered = structuredClone(f.artifact); if (change === 'bytes') altered.asset.byteCount++; if (change === 'sources') altered.sourceAssetIds = []; if (change === 'proof') delete altered.recordingProtection; f.setRegistered({ id: id('render'), ...altered }); return { registered: true, arrangementRenderId: id('render') }; });
  await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).status, 'outcome_unknown');
});

test('unaccepted candidate needs exact durable readback before terminal settlement', async () => {
  const f = fixture(); f.artifact.productionCompilation = { contentHash: 'c'.repeat(64) }; const job = await f.service.admit({ ...f.input, compilationHash: 'c'.repeat(64) });
  f.setRegister(async () => { throw Object.assign(new Error('Stale Song'), { code: 'production_compilation_stale' }); }); f.setLookup(async () => null);
  await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).status, 'outcome_unknown');
});

test('ordinary saved audio can acquire an exact producer binding without another render failure', async () => {
  const f = fixture(), old = { id: id('render'), ...structuredClone(f.artifact) }; f.setRegistered(old); f.artifact.productionCompilation = { contentHash: 'c'.repeat(64) };
  const job = await f.service.admit({ ...f.input, compilationHash: 'c'.repeat(64) }); await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).status, 'completed'); assert.equal(f.counts().registerCount, 1);
});

test('Date-bearing repository metadata is retained as ISO JSON without changing shared canonicalization', async () => {
  const f = fixture(), job = await f.service.admit(f.input); f.setRegister(async () => { f.setRegistered({ id: id('render'), ...f.artifact, createdAt: new Date('2026-10-07T12:00:00Z') }); return { registered: true, arrangementRenderId: id('render') }; });
  await f.service.runNext({ workerId: 'cpu' }); assert.equal((await f.service.status(f.key(job))).render.createdAt, '2026-10-07T12:00:00.000Z');
});

test('unknown uploaded bytes are recovered only by explicit same-attempt recovery, never by rendering again', async () => {
  let recoveries = 0; const f = fixture({ recoverUpload: async () => { recoveries++; return f.artifact.asset; } }); const job = await f.service.admit(f.input);
  f.setExecute(async options => { const { asset, ...prepared } = f.artifact; await options.onRendered({ ...prepared, output: { sha256: asset.sha256, byteCount: asset.byteCount } }); await options.beforeUpload({ id: asset.id, sha256: asset.sha256, byteCount: asset.byteCount, blobName: 'fixture' }); throw new Error('Upload ACK lost'); });
  await f.service.runNext({ workerId: 'first' }); assert.equal(recoveries, 0); await f.service.recover(f.key(job)); assert.equal(recoveries, 1); await f.service.runNext({ workerId: 'recovered' }); assert.equal((await f.service.status(f.key(job))).status, 'completed'); assert.equal(f.counts().renderCount, 1);
});


test('new admission requires a fresh persistent CPU coordinator; same-key retention remains readable after expiry', async () => {
  const f = fixture({ coordinatorReady: null });
  assert.equal((await f.service.capabilities()).available, false); await assert.rejects(f.service.admit(f.input), { code: 'arrangement_worker_unavailable' }); assert.deepEqual((await f.service.list(f.input)).jobs, []);
  await f.jobs.reportWorker({ workerId: 'cpu-ready', kind: 'cpu_arrangement', ready: true }); assert.equal((await f.service.capabilities()).available, true);
  const job = await f.service.admit(f.input); f.expire(); assert.equal((await f.service.capabilities()).available, false);
  await assert.rejects(f.service.admit({ ...f.input, songId: id('another-song'), idempotencyKey: 'fresh-other-attempt' }), { code: 'arrangement_worker_unavailable' });
  assert.equal((await f.service.admit(f.input)).attemptId, job.attemptId); assert.equal((await f.service.status(f.key(job))).status, 'queued');
  assert.equal(f.counts().renderCount, 0);
});

test('coordinator shutdown is identity-fenced and readiness is rechecked inside atomic admission', async () => {
  const f = fixture({ coordinatorReady: null });
  await f.jobs.reportWorker({ workerId: 'old', kind: 'cpu_arrangement', ready: true }); await f.jobs.reportWorker({ workerId: 'new', kind: 'cpu_arrangement', ready: true });
  await f.jobs.reportWorker({ workerId: 'old', kind: 'cpu_arrangement', ready: false }); assert.equal((await f.service.capabilities()).available, true);
  const original = f.jobs.admit; f.jobs.admit = async input => { await f.jobs.reportWorker({ workerId: 'new', kind: 'cpu_arrangement', ready: false }); return original(input); };
  await assert.rejects(f.service.admit(f.input), { code: 'production_worker_unavailable' }); assert.equal((await f.service.list(f.input)).jobs[0].status, 'admission_pending');
  assert.equal(f.counts().renderCount, 0);
});


test('a coordinator failing its claim/reconciliation pass does not keep advertising admission readiness', async () => {
  const f = fixture({ coordinatorReady: null }); await f.jobs.reportWorker({ workerId: 'broken-worker', kind: 'cpu_arrangement', ready: true });
  const healthyClaim = f.jobs.claim;
  f.jobs.claim = async () => { throw new Error('Retained evidence storage unavailable'); };
  await assert.rejects(f.service.runNext({ workerId: 'broken-worker' }), /storage unavailable/); assert.equal((await f.service.capabilities()).available, false);
  await assert.rejects(f.service.admit(f.input), { code: 'arrangement_worker_unavailable' }); assert.equal(f.counts().renderCount, 0);
  f.jobs.claim = healthyClaim; await f.service.runNext({ workerId: 'broken-worker' }); assert.equal((await f.service.capabilities()).available, true);
});
