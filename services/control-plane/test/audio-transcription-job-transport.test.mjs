import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranscriptionJobTransport, normalizeTranscriptionJobTemplate, normalizeTranscriptionExecutionTemplate, TRANSCRIPTION_JOB_TRANSPORT, TRANSCRIPTION_JOB_ADMISSION_NAME } from '../src/audio-transcription-job-transport.mjs';
import { validateTranscriptionJobManifest } from '../src/audio-transcription-job-worker.mjs';
import { createAudioTranscriptionProvider } from '../src/audio-transcription-provider.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL } from '../src/audio-transcription-author-response.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const copy = value => JSON.parse(JSON.stringify(value));
const json = value => Buffer.from(stableJson(value));
const hash = value => sha256Hex(stableJson(value));
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const jobId = `/subscriptions/${uuid(1)}/resourceGroups/isolated-test/providers/Microsoft.App/jobs/transcription-test`;
const imageDigest = `sha256:${'a'.repeat(64)}`;
const providerIdentity = createAudioTranscriptionProvider({ enabled: true, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, endpointBaseUrl: 'http://127.0.0.1:9080', modelId: AUTHOR_TRANSCRIPTION_MODEL.repository, modelRepository: AUTHOR_TRANSCRIPTION_MODEL.repository, modelRevision: AUTHOR_TRANSCRIPTION_MODEL.revision, modelSha256: AUTHOR_TRANSCRIPTION_MODEL.sha256, runtimeCommit: 'b'.repeat(40), deploymentDigest: imageDigest, inlineWavQualified: true, licenseStatus: 'cleared-for-intended-use' }).identity;
const fixedTemplate = { containers: [{ name: 'worker', image: `example.invalid/author@${imageDigest}`, command: ['node', '/app/job.mjs'], args: ['--once'], resources: { cpu: 1, memory: '2Gi' }, env: [{ name: 'FIXED_SAFE_SETTING', value: 'one' }] }], initContainers: [{ name: 'prepare', image: `example.invalid/init@sha256:${'c'.repeat(64)}`, command: ['/bin/check'], resources: { cpu: 0.5, memory: '1Gi' } }] };
const configuration = { triggerType: 'Manual', replicaRetryLimit: 0, replicaTimeout: 600, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 } };
const config = { enabled: true, jobResourceId: jobId, imageDigest, containerName: 'worker', providerIdentity, jobTemplate: fixedTemplate, timeoutMs: 100 };
function wav(seconds = 1) {
  const bytes = Buffer.alloc(44 + seconds * 48000); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40); return bytes;
}
function request(n = 1, seconds = 1) {
  const songId = uuid(2), requestId = uuid(n + 10), wavBytes = wav(seconds), sha256 = sha256Hex(wavBytes);
  const selection = { startSample: '0', endSample: String(seconds * 48000), sampleRateHz: 48000 };
  const decodedAudio = { sampleRateHz: 48000, channels: 2, sampleCount: String(seconds * 48000) };
  const sourceAsset = { songId, assetId: uuid(3), sha256: 'd'.repeat(64), contentType: 'audio/wav', fileName: 'original.wav' };
  const receipt = { schemaVersion: 1, sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource: decodedAudio, originalPreserved: true, timeOrigin: 'relative-to-exact-source-selection', prepared: { sha256, bytes: wavBytes.length, channels: 1, sampleRateHz: 24000, sampleCount: String(seconds * 24000), format: 'wav-pcm-s16le', contentType: 'audio/wav' }, retainedArtifacts: { prepared: { name: `transcription-inputs/${songId}/${requestId}/prepared-${sha256}.wav`, sha256, byteCount: wavBytes.length, contentType: 'audio/wav' } } };
  receipt.selectionHash = hash({ sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource: decodedAudio });
  const identity = { songId, requestId, refId: uuid(4), baseRevisionId: uuid(5), referenceSha256: 'e'.repeat(64), sourceSha256: sourceAsset.sha256, selection, decodedAudio, providerConfigSha256: hash(providerIdentity), options: { transport: TRANSCRIPTION_JOB_TRANSPORT, protocol: providerIdentity.protocol, providerIdentity: copy(providerIdentity), preparation: receipt, inputReceiptSha256: hash(receipt) } };
  return { identity, inputSha256: hash(identity), claimNonce: uuid(n + 30), preparedInput: { wavBytes, receipt } };
}
function memoryStore() {
  const objects = new Map(), etags = new Map(), writes = []; let version = 0;
  return {
    objects, writes,
    async read(name, { maxBytes = Infinity } = {}) { const found = objects.get(name); if (found && found.length > maxBytes) throw new Error('Too large'); return found ? Buffer.from(found) : null; },
    async create(name, value) { const found = objects.get(name); if (found) { if (!found.equals(value)) throw new Error('Immutable conflict'); return { created: false }; } objects.set(name, Buffer.from(value)); etags.set(name, String(++version)); writes.push(['create', name]); return { created: true }; },
    async readVersioned(name) { const found = objects.get(name); return found ? { bytes: Buffer.from(found), etag: etags.get(name) } : null; },
    async compareAndSwap(name, expected, value) { if ((etags.get(name) ?? null) !== expected) return { swapped: false }; objects.set(name, Buffer.from(value)); etags.set(name, String(++version)); writes.push(['cas', name]); return { swapped: true, etag: etags.get(name) }; },
    seed(name, value) { objects.set(name, Buffer.from(value)); etags.set(name, String(++version)); }
  };
}
function harness(overrides = {}, store = memoryStore()) {
  const calls = [], credentialCalls = [], state = { execution: 'Running', starts: 0, stops: 0, template: copy(fixedTemplate), configuration: copy(configuration), failure: null, lastStart: null, executionName: 'transcription-test-exec-1' };
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    assert.equal(new URL(url).origin, 'https://management.azure.com'); assert.equal(options.redirect, 'error');
    const path = new URL(url).pathname;
    if (path === `${jobId}/start`) {
      state.starts++; state.lastStart = JSON.parse(options.body);
      if (state.failure === 'start_throw') throw new Error('Opaque transport loss');
      if (state.failure === 'start_hang') return new Promise(() => {});
      if (state.failure === 'accepted') return new Response(null, { status: 202, headers: { Location: 'https://evil.invalid/steal-token' } });
      if (state.failure === 'foreign_ack') return Response.json({ id: '/subscriptions/foreign/executions/fake', name: state.executionName });
      return Response.json({ id: `${jobId}/executions/${state.executionName}`, name: state.executionName });
    }
    if (path === jobId) return Response.json({ id: jobId, properties: { template: state.template, configuration: state.configuration } });
    if (path.endsWith('/stop')) { state.stops++; if (state.failure === 'stop_throw') throw new Error('Lost stop acknowledgement'); return new Response(null, { status: 202, headers: { Location: 'https://evil.invalid/stop' } }); }
    if (path.includes('/executions/')) {
      if (state.failure === 'get_throw') throw new Error('ARM unavailable');
      if (state.failure === 'get_404') return new Response(null, { status: 404 });
      return Response.json({ id: state.failure === 'foreign_execution' ? `${jobId}/executions/other` : path, name: path.split('/').at(-1), properties: { status: state.execution, template: state.executionTemplate ?? state.lastStart } });
    }
    assert.fail(`Unexpected ARM path ${path}`);
  };
  const credential = { async getToken(scope) { credentialCalls.push(scope); return { token: 'fake-do-not-log' }; } };
  const options = { ...config, ...overrides };
  const transport = createTranscriptionJobTransport(options, { store, fetchImpl, credential });
  return { transport, state, calls, store, credentialCalls, fetchImpl, credential, options };
}
const prefix = req => `transcription-dispatch/${req.identity.songId}/${req.identity.requestId}`;
const evidencePrefix = req => `transcription-job-evidence/${req.identity.songId}/${req.identity.requestId}`;
function seedInput(h, req) { h.store.seed(req.preparedInput.receipt.retainedArtifacts.prepared.name, req.preparedInput.wavBytes); }
function binding(h, req) {
  const manifest = h.store.objects.get(`${prefix(req)}/manifest.json`);
  return { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, identity: req.identity, inputSha256: req.inputSha256, claimNonce: req.claimNonce, manifestSha256: sha256Hex(manifest), executionName: h.state.executionName, jobResourceId: jobId, imageDigest };
}
function rawResponse(body = 'unparsed author output') { const buffer = Buffer.from(body); return { schemaVersion: 1, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, status: 200, contentType: 'application/json', bodyBase64: buffer.toString('base64'), bodySha256: sha256Hex(buffer), bytes: buffer.length, complete: true, truncated: false, receivedAt: '2026-10-05T00:00:00.000Z' }; }
function seedResponse(h, req, raw = rawResponse()) { h.store.seed(`${evidencePrefix(req)}/raw_response.json`, json({ ...binding(h, req), rawResponse: raw })); return raw; }

// Every test is synthetic: memory-only receipts and fake ARM; no Azure identity,
// cloud service, paid provider, process, HTTP adapter, or live audio inference.
test('disabled by default and construction never contacts ARM', async () => {
  assert.equal(createTranscriptionJobTransport().configured, false);
  await assert.rejects(createTranscriptionJobTransport().dispatch({}), { code: 'TRANSCRIPTION_JOB_UNCONFIGURED' });
  const h = harness({ enabled: false }); assert.equal(h.calls.length, 0);
  await assert.rejects(h.transport.dispatch(request()), { code: 'TRANSCRIPTION_JOB_DISABLED' });
  assert.equal(h.calls.length, 0); assert.equal(h.store.writes.length, 0);
});
test('server-owned resource, pins, template and bounds are validated without acquiring credentials', () => {
  for (const override of [{ jobResourceId: `${jobId}?url=https://evil.invalid` }, { jobResourceId: `https://management.azure.com${jobId}` }, { imageDigest: 'latest' }, { providerIdentity: { ...providerIdentity, protocol: 'untrusted' } }, { timeoutMs: 60001 }, { maxSelectedSeconds: 301 }, { jobTemplate: { containers: [{ ...fixedTemplate.containers[0], image: 'image:latest' }] } }, { jobTemplate: { containers: [{ ...fixedTemplate.containers[0], env: [{ name: 'TRANSCRIPTION_MANIFEST_NAME', value: 'client' }] }] } }]) assert.throws(() => harness(override));
});
test('dispatch retains canonical manifest and sends complete fixed template with only locator/hash dynamic env', async () => {
  const h = harness(), req = request(); seedInput(h, req);
  const result = await h.transport.dispatch(req);
  assert.equal(result.status, 'queued'); assert.equal(h.state.starts, 1);
  const manifestBytes = h.store.objects.get(`${prefix(req)}/manifest.json`), manifest = JSON.parse(manifestBytes);
  assert.deepEqual(manifestBytes, json(manifest)); assert.equal(result.manifestSha256, sha256Hex(manifestBytes));
  assert.equal(manifest.prepared.name, req.preparedInput.receipt.retainedArtifacts.prepared.name);
  assert.deepEqual(validateTranscriptionJobManifest(manifestBytes, result.manifestSha256), manifest);
  assert.equal(manifest.transport, TRANSCRIPTION_JOB_TRANSPORT); assert.deepEqual(manifest.preparation, req.preparedInput.receipt);
  const sent = h.state.lastStart, expected = copy(fixedTemplate);
  expected.containers[0].env.push({ name: 'TRANSCRIPTION_MANIFEST_NAME', value: `${prefix(req)}/manifest.json` }, { name: 'TRANSCRIPTION_MANIFEST_SHA256', value: result.manifestSha256 });
  assert.deepEqual(sent, expected); assert.ok(!JSON.stringify(sent).includes('bodyBase64')); assert.ok(h.store.objects.has(`${prefix(req)}/dispatch_armed.json`)); assert.ok(h.store.objects.has(`${prefix(req)}/dispatch_ack.json`));
  assert.ok(h.credentialCalls.every(scope => scope === 'https://management.azure.com/.default'));
});
test('prepared data and selection bounds reject mismatches before any ARM request', async () => {
  for (const kind of ['missing', 'changed', 'too_long', 'hash', 'selection']) {
    const h = harness(), req = request(1, kind === 'too_long' ? 31 : 1); seedInput(h, req);
    if (kind === 'missing') h.store.objects.clear();
    if (kind === 'changed') req.preparedInput.wavBytes[44] = 42;
    if (kind === 'hash') req.inputSha256 = '0'.repeat(64);
    if (kind === 'selection') { req.identity.selection.endSample = '100000000'; req.inputSha256 = hash(req.identity); }
    await assert.rejects(h.transport.dispatch(req)); assert.equal(h.calls.length, 0); assert.equal(h.state.starts, 0);
  }
});
test('template drift or automatic-retry/parallel configuration cannot start', async () => {
  for (const mutate of [s => { s.template.containers[0].command = ['/bin/evil']; }, s => { s.template.containers[0].image = 'unpinned'; }, s => { s.template.initContainers = []; }, s => { s.configuration.replicaRetryLimit = 1; }, s => { s.configuration.manualTriggerConfig.parallelism = 2; }, s => { s.configuration.replicaTimeout = 601; }, s => { s.configuration.triggerType = 'Schedule'; }]) {
    const h = harness(), req = request(); seedInput(h, req); mutate(h.state);
    assert.equal((await h.transport.dispatch(req)).status, 'failed');
    assert.equal(h.state.starts, 0); assert.ok(!h.store.objects.has(TRANSCRIPTION_JOB_ADMISSION_NAME));
  }
});
test('identical concurrent and restarted dispatches have one Start winner', async () => {
  const h = harness(), req = request(); seedInput(h, req);
  const two = createTranscriptionJobTransport(h.options, { store: h.store, fetchImpl: h.fetchImpl, credential: h.credential });
  await Promise.all([h.transport.dispatch(req), two.dispatch(req), h.transport.dispatch(req)]);
  await two.dispatch(req); assert.equal(h.state.starts, 1);
});
test('same request with a different claim cannot overwrite manifest or start again', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req);
  const old = Buffer.from(h.store.objects.get(`${prefix(req)}/manifest.json`));
  await assert.rejects(h.transport.dispatch({ ...req, claimNonce: uuid(999) }));
  assert.deepEqual(h.store.objects.get(`${prefix(req)}/manifest.json`), old); assert.equal(h.state.starts, 1);
});
test('uncertain Start, empty 202, foreign ACK and timeout never replay or follow LRO locations', async () => {
  for (const failure of ['start_throw', 'accepted', 'foreign_ack', 'start_hang']) {
    const h = harness({ timeoutMs: 15 }), req = request(); seedInput(h, req); h.state.failure = failure;
    assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown');
    h.state.failure = null;
    assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown');
    assert.equal((await h.transport.observe(req)).status, 'outcome_unknown'); assert.equal(h.state.starts, 1); assert.equal(h.state.stops, 0);
    assert.equal((await h.transport.reconcile(req)).released, false);
    assert.ok(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner);
  }
});
test('ambiguous armed write never authorizes Start, even after restart', async () => {
  const h = harness(), req = request(); seedInput(h, req);
  const original = h.store.create; h.store.create = async (...args) => { const result = await original(...args); if (args[0].endsWith('/dispatch_armed.json')) throw new Error('Lost Blob ACK'); return result; };
  await assert.rejects(h.transport.dispatch(req)); h.store.create = original;
  assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown'); assert.equal(h.state.starts, 0);
});
test('global admission remains held until explicit verified terminal reconciliation', async () => {
  const h = harness(), a = request(1), b = request(2); seedInput(h, a); seedInput(h, b); await h.transport.dispatch(a);
  assert.equal((await h.transport.dispatch(b)).status, 'failed');
  assert.equal((await h.transport.observe(b)).inferenceStarted, false);
  assert.equal((await h.transport.observe(b)).failure.code, 'transcription_not_dispatched');
  seedResponse(h, a); assert.equal((await h.transport.observe(a)).status, 'response_available');
  assert.equal((await h.transport.reconcile(a)).released, false);
  h.state.execution = 'Succeeded'; const writes = h.store.writes.length;
  assert.equal((await h.transport.observe(a)).terminalVerified, true); assert.equal(h.store.writes.length, writes);
  assert.equal((await h.transport.reconcile(a)).released, true);
  assert.equal(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner, null);
  assert.equal((await h.transport.dispatch(b)).status, 'failed'); assert.equal(h.state.starts, 1);
  const fresh = request(3); seedInput(h, fresh); assert.equal((await h.transport.dispatch(fresh)).status, 'queued'); assert.equal(h.state.starts, 2);
});
test('observe is GET-only with bounded startup grace and no replay or slot release', async t => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req);
  const writes = h.store.writes.length, calls = h.calls.length;
  for (const [armState, expected] of [['Processing', 'queued'], ['Running', 'running'], ['Stopped', 'cancelled'], ['Failed', 'failed'], ['Succeeded', 'outcome_unknown'], ['Degraded', 'outcome_unknown'], ['Unknown', 'queued']]) { h.state.execution = armState; assert.equal((await h.transport.observe(req)).status, expected); }
  assert.equal(h.store.writes.length, writes); assert.ok(h.calls.slice(calls).every(call => call.method === 'GET'));
  assert.equal(h.state.starts, 1); assert.equal(h.state.stops, 0);
  assert.equal((await h.transport.observe(request(100))).status, 'outcome_unknown'); assert.equal(h.store.writes.length, writes);
  h.state.execution = 'Unknown';
  const acknowledged = await h.transport.observe(req);
  const start = Date.parse(acknowledged.acknowledgedAt);
  const startupEnd = Date.parse(acknowledged.startupObservationDeadline);
  const observationEnd = Date.parse(acknowledged.observationDeadline);
  assert.ok(startupEnd > start && startupEnd - start <= 120000);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  for (const [at, expected, pending] of [[start - 1, 'outcome_unknown', false], [start, 'queued', true], [startupEnd, 'queued', true], [startupEnd + 1, 'outcome_unknown', true], [observationEnd + 1, 'outcome_unknown', false]]) {
    now = at;
    const observed = await h.transport.observe(req);
    assert.equal(observed.status, expected);
    assert.equal(observed.executionStatus, 'Unknown');
    assert.equal(observed.observationPending, pending);
    assert.equal(observed.terminalVerified, false);
    assert.equal(observed.slotReleased, false);
  }
  assert.equal(h.state.starts, 1); assert.equal(h.state.stops, 0);
  assert.equal(h.store.writes.length, writes);
  assert.ok(h.calls.slice(calls).every(call => call.method === 'GET'));
});
test('retained raw bytes are returned without parsing and survive ARM read outages after ACK', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req); const raw = seedResponse(h, req, rawResponse('{ not valid JSON }'));
  const writes = h.store.writes.length; assert.deepEqual(await h.transport.retainedResponse(req), raw);
  h.state.failure = 'get_throw'; assert.deepEqual(await h.transport.retainedResponse(req), raw);
  assert.equal((await h.transport.observe(req)).executionStatus, 'Unknown'); assert.equal(h.store.writes.length, writes);
});
test('raw wrapper binding, size, base64 and hash mutations are rejected', async () => {
  const changes = [x => { x.claimNonce = uuid(500); }, x => { x.manifestSha256 = '0'.repeat(64); }, x => { x.executionName = '../escape'; }, x => { x.jobResourceId = `${jobId}-other`; }, x => { x.imageDigest = `sha256:${'0'.repeat(64)}`; }, x => { x.rawResponse.bodySha256 = '0'.repeat(64); }, x => { x.rawResponse.bytes++; }, x => { x.rawResponse.bodyBase64 += '\n'; }, x => { x.rawResponse.bytes = 20 * 1024 ** 2; }];
  for (const change of changes) {
    const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req); const evidence = { ...binding(h, req), rawResponse: rawResponse() }; change(evidence); h.store.seed(`${evidencePrefix(req)}/raw_response.json`, json(evidence));
    await assert.rejects(h.transport.retainedResponse(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' }); assert.equal(h.state.starts, 1);
  }
});
test('lost ACK recovers only bound worker evidence and exact ARM execution template', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.failure = 'start_throw'; await h.transport.dispatch(req);
  const raw = seedResponse(h, req); h.state.failure = null;
  assert.deepEqual(await h.transport.retainedResponse(req), raw); assert.ok(!h.store.objects.has(`${prefix(req)}/dispatch_ack.json`));
  h.state.executionTemplate = copy(h.state.lastStart); h.state.executionTemplate.containers[0].env.at(-1).value = '0'.repeat(64);
  await assert.rejects(h.transport.retainedResponse(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' });
  h.state.executionTemplate = null; h.state.failure = 'get_404'; assert.equal(await h.transport.retainedResponse(req), null); assert.equal((await h.transport.reconcile(req)).released, false);
  assert.equal(h.state.starts, 1);
});
test('bound worker_started enables lost-ACK observation and exact-execution cancellation', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.failure = 'accepted'; await h.transport.dispatch(req); h.state.failure = null;
  h.store.seed(`${evidencePrefix(req)}/worker_started.json`, json(binding(h, req)));
  assert.equal((await h.transport.observe(req)).status, 'running');
  assert.equal((await h.transport.cancel(req)).status, 'running'); assert.equal(h.state.stops, 1);
  assert.ok(h.calls.filter(call => call.method === 'POST' && call.url.includes('/stop')).every(call => new URL(call.url).pathname === `${jobId}/executions/${h.state.executionName}/stop`));
});
test('cancel intent and Stop ACK are retained but do not prove termination or release admission', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req);
  const result = await h.transport.cancel(req); assert.equal(result.status, 'running'); assert.equal(result.cancelRequested, true); assert.equal(result.terminalVerified, false);
  assert.ok(h.store.objects.has(`${prefix(req)}/cancel_requested.json`)); assert.ok(h.store.objects.has(`${prefix(req)}/stop_ack.json`));
  await h.transport.cancel(req); assert.equal(h.state.stops, 1); assert.equal((await h.transport.reconcile(req)).released, false);
  h.state.execution = 'Stopped'; assert.equal((await h.transport.observe(req)).status, 'cancelled'); assert.equal((await h.transport.reconcile(req)).released, true);
});
test('uncertain stop does not repeat and unknown Start cannot issue a job-wide stop', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req); h.state.failure = 'stop_throw';
  assert.equal((await h.transport.cancel(req)).status, 'running'); await h.transport.cancel(req); assert.equal(h.state.stops, 1);
  const other = harness(), second = request(); seedInput(other, second); other.state.failure = 'start_throw'; await other.transport.dispatch(second);
  assert.equal((await other.transport.cancel(second)).status, 'outcome_unknown'); assert.equal(other.state.stops, 0); assert.equal(other.state.starts, 1);
});
test('cancel before arming prevents later dispatch without touching ARM', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.configuration.replicaRetryLimit = 2;
  assert.equal((await h.transport.dispatch(req)).status, 'failed'); const calls = h.calls.length;
  assert.equal((await h.transport.cancel(req)).status, 'cancelled'); h.state.configuration.replicaRetryLimit = 0;
  assert.equal((await h.transport.dispatch(req)).status, 'cancelled'); assert.equal(h.state.starts, 0); assert.equal(h.calls.length, calls);
});
test('terminal evidence or an execution with mismatching ARM identity cannot release a slot', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req);
  h.store.seed(`${evidencePrefix(req)}/terminal.json`, json({ ...binding(h, req), status: 'succeeded' }));
  assert.equal((await h.transport.reconcile(req)).released, false);
  h.state.failure = 'foreign_execution'; h.state.execution = 'Succeeded'; await assert.rejects(h.transport.reconcile(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' });
  assert.ok(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner);
});
test('disabled complete configuration can observe and stop an already acknowledged execution', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req);
  const disabled = createTranscriptionJobTransport({ ...h.options, enabled: false }, { store: h.store, credential: h.credential, fetchImpl: h.fetchImpl });
  assert.equal((await disabled.observe(req)).status, 'running'); await disabled.cancel(req); assert.equal(h.state.stops, 1);
});

test('a lost ACK storage receipt recovers the saved acknowledgement without another Start', async () => {
  const h = harness(), req = request(); seedInput(h, req);
  const create = h.store.create; h.store.create = async (...args) => { const result = await create(...args); if (args[0].endsWith('/dispatch_ack.json')) throw new Error('Lost ACK write response'); return result; };
  assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown'); h.store.create = create;
  assert.equal((await h.transport.observe(req)).status, 'running'); assert.equal((await h.transport.dispatch(req)).status, 'running'); assert.equal(h.state.starts, 1);
});
test('late credential resolution after ARM timeout cannot start execution', async () => {
  const h = harness({ timeoutMs: 15 }), req = request(); seedInput(h, req); let tokens = 0;
  const credential = { async getToken() { if (++tokens === 2) await new Promise(resolve => setTimeout(resolve, 50)); return { token: 'fake' }; } };
  const transport = createTranscriptionJobTransport(h.options, { store: h.store, credential, fetchImpl: h.fetchImpl });
  assert.equal((await transport.dispatch(req)).status, 'outcome_unknown');
  await new Promise(resolve => setTimeout(resolve, 70)); assert.equal(h.state.starts, 0);
  assert.equal((await transport.dispatch(req)).status, 'outcome_unknown'); assert.equal(h.state.starts, 0);
});
test('ARM redirects and oversized preflight bodies are rejected without dispatch', async () => {
  for (const response of [() => new Response(null, { status: 302, headers: { Location: 'https://evil.invalid/token' } }), () => new Response('x'.repeat(1024 ** 2 + 1))]) {
    const h = harness(), req = request(); seedInput(h, req); const calls = [];
    const transport = createTranscriptionJobTransport(h.options, { store: h.store, credential: h.credential, fetchImpl: async (url, options) => { calls.push({ url, ...options }); return response(); } });
    assert.equal((await transport.dispatch(req)).status, 'failed'); assert.equal(calls.length, 1); assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].redirect, 'error');
    assert.equal((await transport.observe(req)).status, 'failed'); assert.equal(calls.length, 1);
  }
});
test('ARM cannot release admission through 404 or Unknown even with terminal-looking raw evidence', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.dispatch(req); seedResponse(h, req);
  h.state.execution = 'Unknown'; assert.equal((await h.transport.reconcile(req)).released, false);
  h.state.failure = 'get_404'; assert.equal((await h.transport.reconcile(req)).released, false);
  assert.ok(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner);
});
test('unarmed manifest without a rejection is unknown, with no implied future dispatcher', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.template.containers[0].image = 'wrong'; await h.transport.dispatch(req);
  h.store.objects.delete(`${prefix(req)}/dispatch_rejected.json`);
  const result = await h.transport.observe(req); assert.equal(result.status, 'outcome_unknown'); assert.equal(result.inferenceStarted, false); assert.equal(h.state.starts, 0);
});

test('cancellation racing admission or armed creation suppresses Start and can explicitly release its exact slot', async () => {
  for (const race of ['admission', 'armed']) {
    const h = harness(), req = request(); seedInput(h, req);
    const writeCancellation = () => h.store.seed(`${prefix(req)}/cancel_requested.json`, json(binding(h, req)));
    if (race === 'admission') { const original = h.store.compareAndSwap; h.store.compareAndSwap = async (...args) => { const result = await original(...args); if (result.swapped && args[1] === null) writeCancellation(); return result; }; }
    else { const original = h.store.create; h.store.create = async (...args) => { const result = await original(...args); if (args[0].endsWith('/dispatch_armed.json') && result.created) writeCancellation(); return result; }; }
    const result = await h.transport.dispatch(req); assert.equal(result.status, 'cancelled'); assert.equal(result.inferenceStarted, false); assert.equal(h.state.starts, 0);
    assert.ok(h.store.objects.has(`${prefix(req)}/start_suppressed.json`));
    assert.equal((await h.transport.reconcile(req)).released, true); assert.equal(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner, null);
    assert.equal((await h.transport.dispatch(req)).status, 'cancelled'); assert.equal(h.state.starts, 0);
  }
});
test('cancellation after unknown Start cannot fabricate suppression or release its slot', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.failure = 'start_throw'; await h.transport.dispatch(req); await h.transport.cancel(req);
  assert.equal(h.store.objects.has(`${prefix(req)}/start_suppressed.json`), false); assert.equal((await h.transport.reconcile(req)).released, false); assert.equal(h.state.starts, 1);
});

test('validate checks exact input and retained bytes with no writes, credentials or ARM', async () => {
  const h = harness(), req = request(); seedInput(h, req);
  const result = await h.transport.validate(req);
  assert.equal(result.validated, true); assert.deepEqual(result.identity, req.identity); assert.equal(result.inputSha256, req.inputSha256); assert.equal(result.claimNonce, req.claimNonce);
  assert.equal(result.prepared.name, req.preparedInput.receipt.retainedArtifacts.prepared.name);
  assert.equal(h.store.writes.length, 0); assert.equal(h.credentialCalls.length, 0); assert.equal(h.calls.length, 0);
  for (const kind of ['missing', 'retained_changed', 'input_changed', 'too_long', 'binding']) {
    const trial = request(20, kind === 'too_long' ? 31 : 1); seedInput(h, trial);
    if (kind === 'missing') h.store.objects.delete(trial.preparedInput.receipt.retainedArtifacts.prepared.name);
    if (kind === 'retained_changed') h.store.objects.get(trial.preparedInput.receipt.retainedArtifacts.prepared.name)[44] = 99;
    if (kind === 'input_changed') trial.preparedInput.wavBytes[44] = 99;
    if (kind === 'binding') trial.inputSha256 = '0'.repeat(64);
    await assert.rejects(h.transport.validate(trial));
  }
  assert.equal(h.store.writes.length, 0); assert.equal(h.credentialCalls.length, 0); assert.equal(h.calls.length, 0);
});
test('dispatch revalidates retained bytes after a successful validation', async () => {
  const h = harness(), req = request(); seedInput(h, req); await h.transport.validate(req);
  h.store.objects.delete(req.preparedInput.receipt.retainedArtifacts.prepared.name);
  await assert.rejects(h.transport.dispatch(req), { code: 'TRANSCRIPTION_JOB_INPUT_MISSING' }); assert.equal(h.store.writes.length, 0); assert.equal(h.calls.length, 0);
});
test('unverified lost-ACK cancellation can explicitly finish later, but ambiguous Stop never retries', async () => {
  const h = harness(), req = request(); seedInput(h, req); h.state.failure = 'start_throw'; await h.transport.dispatch(req);
  h.store.seed(`${evidencePrefix(req)}/worker_started.json`, json(binding(h, req))); h.state.failure = 'get_404';
  const pending = await h.transport.cancel(req); assert.equal(pending.cancelRequested, true); assert.equal(pending.stopArmed, false); assert.equal(pending.execution.stopArmed, false); assert.equal(h.state.stops, 0);
  h.state.failure = 'stop_throw'; const stopping = await h.transport.cancel(req); assert.equal(stopping.stopArmed, true); assert.equal(stopping.execution.stopArmed, true); assert.equal(h.state.stops, 1);
  h.state.failure = null; assert.equal((await h.transport.cancel(req)).stopArmed, true); assert.equal(h.state.stops, 1);
});

// Real ARM shape observed on the dedicated private job; all IDs/data here stay synthetic.
function armDefaults(template) {
  const result = copy(template);
  if (!result.initContainers?.length) result.initContainers = null;
  result.volumes = null;
  for (const container of [...result.containers, ...(result.initContainers ?? [])]) {
    if (!container.args?.length) delete container.args;
    container.resources.ephemeralStorage = '';
  }
  return result;
}
test('reviewed ARM defaults normalize without changing caller data or dropping meaningful fields', () => {
  const expected = copy(fixedTemplate); delete expected.initContainers; expected.containers[0].args = [];
  const actual = armDefaults(expected), original = copy(actual);
  assert.deepEqual(normalizeTranscriptionJobTemplate(actual), normalizeTranscriptionJobTemplate(expected));
  assert.deepEqual(actual, original);
  for (const volumes of [null, []]) for (const initContainers of [null, []]) {
    assert.deepEqual(normalizeTranscriptionJobTemplate({ ...expected, volumes, initContainers }), normalizeTranscriptionJobTemplate(expected));
  }
});
test('Azure representation equivalents allow one dispatch and exact lost-ACK recovery', async () => {
  const expected = copy(fixedTemplate); delete expected.initContainers; expected.containers[0].args = [];
  const h = harness({ jobTemplate: expected }), req = request(); seedInput(h, req); h.state.template = armDefaults(expected);
  h.state.failure = 'start_throw'; assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown');
  assert.equal(h.state.starts, 1); const raw = seedResponse(h, req); h.state.failure = null;
  h.state.executionTemplate = armDefaults(h.state.lastStart);
  assert.deepEqual(await h.transport.retainedResponse(req), raw);
  h.state.executionTemplate.volumes = [{ name: 'unreviewed' }];
  await assert.rejects(h.transport.retainedResponse(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' });
  assert.equal(h.state.starts, 1);
});
test('normalization never hides unknown/nonempty fields or changed execution behavior', async () => {
  const changes = [
    t => { t.unknown = null; }, t => { t.volumes = [{}]; }, t => { t.volumes = {}; },
    t => { t.containers[0].resources.ephemeralStorage = '1Gi'; }, t => { t.containers[0].resources.ephemeralStorage = null; },
    t => { t.containers[0].resources.unknown = ''; }, t => { t.containers[0].probes = []; },
    t => { t.containers[0].args = null; }, t => { t.containers[0].args = ['--other']; },
    t => { t.containers[0].command = ['/other']; }, t => { t.containers[0].resources.cpu = 2; },
    t => { t.containers[0].env.push({ name: 'EXTRA', value: 'value' }); },
    t => { t.initContainers = [copy(fixedTemplate.initContainers[0])]; }
  ];
  for (const change of changes) {
    const expected = copy(fixedTemplate); delete expected.initContainers; expected.containers[0].args = [];
    const h = harness({ jobTemplate: expected }), req = request(); seedInput(h, req); h.state.template = armDefaults(expected); change(h.state.template);
    assert.equal((await h.transport.dispatch(req)).status, 'failed'); assert.equal(h.state.starts, 0);
    assert.ok(!h.store.objects.has(TRANSCRIPTION_JOB_ADMISSION_NAME));
  }
});

// Sanitized reproduction of the ds5 execution-only representation; not the
// retained raw ARM export, its identifiers, its exact bytes, or live acceptance.
function executionDefaults(template) {
  const result = armDefaults(template);
  if (!result.initContainers?.length) result.initContainers = [];
  for (const container of [...result.containers, ...(result.initContainers ?? [])]) container.imageType = 'ContainerImage';
  return result;
}
test('execution-only ContainerImage normalization preserves raw, submitted and normalized hash meanings', () => {
  const submitted = copy(fixedTemplate); delete submitted.initContainers; submitted.containers[0].resources.cpu = 8;
  const actual = executionDefaults(submitted), untouched = copy(actual);
  // Keep original wire bytes; parsing JSON numbers necessarily erases 8.0 spelling.
  const raw = Buffer.from(JSON.stringify({ properties: { template: actual } }).replace('"cpu":8,', '"cpu":8.0,'));
  const rawSha256 = sha256Hex(raw), submittedSha256 = hash(submitted);
  const normalized = normalizeTranscriptionExecutionTemplate(JSON.parse(raw).properties.template);
  assert.equal(hash(normalized), submittedSha256);
  assert.notEqual(rawSha256, submittedSha256);
  assert.notEqual(hash(actual), submittedSha256);
  assert.deepEqual(actual, untouched);
  assert.equal(sha256Hex(raw), rawSha256);
  assert.deepEqual(normalizeTranscriptionExecutionTemplate(normalized), normalized);
  assert.deepEqual(normalizeTranscriptionExecutionTemplate(fixedTemplate), normalizeTranscriptionJobTemplate(fixedTemplate));
  assert.deepEqual(normalizeTranscriptionExecutionTemplate(executionDefaults(fixedTemplate)), normalizeTranscriptionJobTemplate(fixedTemplate));
});
test('ContainerImage never enters submitted configuration or saved-job admission', async () => {
  for (const location of ['containers', 'initContainers']) {
    const template = copy(fixedTemplate); template[location][0].imageType = 'ContainerImage';
    assert.throws(() => normalizeTranscriptionJobTemplate(template));
    assert.throws(() => harness({ jobTemplate: template }));
    const h = harness(), req = request(); seedInput(h, req); h.state.template = template;
    assert.equal((await h.transport.dispatch(req)).status, 'failed');
    assert.equal(h.state.starts, 0); assert.ok(!h.store.objects.has(TRANSCRIPTION_JOB_ADMISSION_NAME));
  }
});
test('only exact string ContainerImage is a reviewed execution extension', () => {
  for (const location of ['containers', 'initContainers']) {
    for (const imageType of ['', 'containerimage', 'ContainerImage ', 'ContainerImage\n', 'Image', 'Artifact', null, false, true, 0, 1, [], {}, ['ContainerImage']]) {
      const template = copy(fixedTemplate); template[location][0].imageType = imageType;
      assert.throws(() => normalizeTranscriptionExecutionTemplate(template), JSON.stringify({ location, imageType }));
    }
    const unknown = executionDefaults(fixedTemplate); unknown[location][0].unreviewed = null;
    assert.throws(() => normalizeTranscriptionExecutionTemplate(unknown));
  }
  for (const mutate of [t => { t.imageType = 'ContainerImage'; }, t => { t.containers[0].resources.imageType = 'ContainerImage'; }, t => { t.containers[0].imageType = undefined; }]) {
    const template = copy(fixedTemplate); mutate(template); assert.throws(() => normalizeTranscriptionExecutionTemplate(template));
  }
});
test('CPU normalization requires finite JSON numbers and preserves fractional differences', () => {
  for (const normalize of [normalizeTranscriptionJobTemplate, normalizeTranscriptionExecutionTemplate]) {
    for (const cpu of [true, false, '8', '8.0', null, [], {}, NaN, Infinity, -Infinity, undefined, JSON.parse('1' + '0'.repeat(400)), JSON.parse('-1' + '0'.repeat(400))]) {
      const template = copy(fixedTemplate); template.containers[0].resources.cpu = cpu;
      assert.throws(() => normalize(template));
      assert.throws(() => harness({ jobTemplate: template }));
    }
    for (const cpu of [0.5, 8, 8.0, 8.125, 8.000000000000002]) {
      const template = copy(fixedTemplate); template.containers[0].resources.cpu = cpu;
      assert.equal(normalize(template).containers[0].resources.cpu, cpu);
    }
    const integer = copy(fixedTemplate), fraction = copy(fixedTemplate);
    integer.containers[0].resources.cpu = 8; fraction.containers[0].resources.cpu = 8.000000000000002;
    assert.notEqual(hash(normalize(integer)), hash(normalize(fraction)));
  }
});
test('execution ContainerImage permits lost-ACK recovery, terminal reconciliation and no repeat Start', async () => {
  const expected = copy(fixedTemplate); delete expected.initContainers; expected.containers[0].resources.cpu = 8;
  const h = harness({ jobTemplate: expected }), req = request(); seedInput(h, req); h.state.template = armDefaults(expected);
  h.state.failure = 'start_throw'; assert.equal((await h.transport.dispatch(req)).status, 'outcome_unknown');
  assert.equal(h.state.starts, 1); const raw = seedResponse(h, req); h.state.failure = null;
  h.state.executionTemplate = executionDefaults(h.state.lastStart);
  assert.deepEqual(await h.transport.retainedResponse(req), raw);
  assert.equal((await h.transport.dispatch(req)).status, 'response_available');
  assert.equal((await h.transport.reconcile(req)).released, false);
  h.state.execution = 'Succeeded'; assert.equal((await h.transport.observe(req)).terminalVerified, true);
  assert.equal((await h.transport.reconcile(req)).released, true);
  assert.equal(h.state.starts, 1); assert.equal(h.state.stops, 0);
  assert.ok(!JSON.stringify(h.state.lastStart).includes('imageType'));
});
test('execution compatibility rejects unknown fields, invalid types and every meaningful binding drift', async () => {
  const changes = [
    ...['Artifact', 'containerimage', '', null, true, 1, [], {}].map(value => t => { t.containers[0].imageType = value; }),
    t => { t.containers[0].unknown = null; }, t => { t.unknown = null; },
    t => { t.containers[0].resources.unknown = null; }, t => { t.containers[0].resources.ephemeralStorage = '1Gi'; },
    t => { t.containers[0].resources.cpu = 8.000000000000002; }, t => { t.containers[0].resources.cpu = '8'; },
    t => { t.containers[0].resources.cpu = true; }, t => { t.containers[0].resources.memory = '64Gi'; },
    t => { t.containers[0].command = ['/other']; }, t => { t.containers[0].args = ['--other']; },
    t => { t.containers[0].image = `other.invalid/author@${imageDigest}`; }, t => { t.containers[0].name = 'other'; },
    t => { t.containers[0].env.find(e => e.name === 'TRANSCRIPTION_MANIFEST_NAME').value += '-other'; },
    t => { t.containers[0].env.find(e => e.name === 'TRANSCRIPTION_MANIFEST_SHA256').value = 'f'.repeat(64); },
    t => { t.containers[0].env.push({ name: 'OTHER', value: 'one' }); },
    t => { t.initContainers = [copy(fixedTemplate.initContainers[0])]; }, t => { t.volumes = [{}]; }
  ];
  for (const change of changes) {
    const expected = copy(fixedTemplate); delete expected.initContainers; expected.containers[0].resources.cpu = 8;
    const h = harness({ jobTemplate: expected }), req = request(); seedInput(h, req); h.state.template = armDefaults(expected);
    h.state.failure = 'start_throw'; await h.transport.dispatch(req); seedResponse(h, req); h.state.failure = null;
    h.state.executionTemplate = executionDefaults(h.state.lastStart); change(h.state.executionTemplate);
    await assert.rejects(h.transport.retainedResponse(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' });
    await assert.rejects(h.transport.reconcile(req), { code: 'TRANSCRIPTION_JOB_INTEGRITY' });
    assert.equal(h.state.starts, 1); assert.equal(h.state.stops, 0);
    assert.ok(JSON.parse(h.store.objects.get(TRANSCRIPTION_JOB_ADMISSION_NAME)).owner);
  }
});
