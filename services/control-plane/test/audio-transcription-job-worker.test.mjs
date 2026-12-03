import test from 'node:test';
import assert from 'node:assert/strict';
import { runTranscriptionJob, validateTranscriptionJobManifest, TRANSCRIPTION_JOB_TRANSPORT } from '../src/audio-transcription-job-worker.mjs';
import { createAudioTranscriptionProvider } from '../src/audio-transcription-provider.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL } from '../src/audio-transcription-author-response.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const claimNonce = '33333333-3333-4333-8333-333333333333';
const hash = value => sha256Hex(stableJson(value));
const clone = value => JSON.parse(JSON.stringify(value));
function wav() {
  const bytes = Buffer.alloc(44 + 12000 * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}
const config = { enabled: true, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, endpointBaseUrl: 'http://127.0.0.1:8080', modelId: AUTHOR_TRANSCRIPTION_MODEL.repository,
  runtimeCommit: 'a'.repeat(40), deploymentDigest: `sha256:${'b'.repeat(64)}`, modelRepository: AUTHOR_TRANSCRIPTION_MODEL.repository,
  modelRevision: AUTHOR_TRANSCRIPTION_MODEL.revision, modelSha256: AUTHOR_TRANSCRIPTION_MODEL.sha256, inlineWavQualified: true, licenseStatus: 'cleared-for-intended-use' };
function fixture() {
  const wavBytes = wav(), preparedSha = sha256Hex(wavBytes);
  const providerIdentity = createAudioTranscriptionProvider(config).identity;
  const selection = { startSample: '12000', endSample: '36000', sampleRateHz: 48000 };
  const decodedSource = { sampleCount: '48000', sampleRateHz: 48000, channels: 2 };
  const sourceAsset = { songId, assetId: '44444444-4444-4444-8444-444444444444', sha256: 'e'.repeat(64), contentType: 'audio/wav' };
  const prepared = { name: `transcription-inputs/${songId}/${requestId}/prepared-${preparedSha}.wav`, sha256: preparedSha, byteCount: wavBytes.length };
  const preparation = { schemaVersion: 1, sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource,
    selectionHash: hash({ sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource }),
    prepared: { sha256: preparedSha, bytes: wavBytes.length, contentType: 'audio/wav', sampleRateHz: 24000, channels: 1, sampleCount: '12000', format: 'wav-pcm-s16le' },
    sourceCrop: { sha256: '9'.repeat(64), bytes: 192044, sampleCount: '24000', sampleRateHz: 48000, channels: 2, format: 'wav-f32le' },
    retainedArtifacts: { prepared: { ...prepared, contentType: 'audio/wav' } },
    originalPreserved: true, timeOrigin: 'relative-to-exact-source-selection', losses: ['Fixture channel mix.'] };
  const identity = { songId, requestId, refId: '55555555-5555-4555-8555-555555555555', baseRevisionId: '66666666-6666-4666-8666-666666666666',
    referenceSha256: 'f'.repeat(64), sourceSha256: sourceAsset.sha256, selection, decodedAudio: decodedSource, providerConfigSha256: hash(providerIdentity),
    options: { transport: TRANSCRIPTION_JOB_TRANSPORT, protocol: providerIdentity.protocol, providerIdentity, preparation, inputReceiptSha256: hash(preparation) } };
  const manifest = { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, identity, inputSha256: hash(identity), claimNonce, prepared, providerIdentity, preparation,
    jobResourceId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/rg-fixture/providers/Microsoft.App/jobs/transcription-fixture', imageDigest: config.deploymentDigest };
  const state = new Map([[prepared.name, wavBytes]]), reads = [], writes = [];
  const store = {
    async read(name, { maxBytes } = {}) { reads.push(name); const value = state.get(name); if (!value) return null; if (value.length > maxBytes) throw new Error('bounded read'); return Buffer.from(value); },
    async create(name, bytes, contentType) {
      writes.push(name); assert.equal(contentType, 'application/json');
      if (state.has(name)) { if (!state.get(name).equals(bytes)) throw new Error('immutable conflict'); return { created: false }; }
      state.set(name, Buffer.from(bytes)); return { created: true };
    }
  };
  const prefix = `transcription-job-evidence/${songId}/${requestId}`;
  function args(patch = {}) { const manifestBytes = Buffer.from(stableJson(manifest)); return { manifestBytes, manifestSha256: sha256Hex(manifestBytes), executionName: 'fixture-execution-1', store, ...patch }; }
  return { manifest, wavBytes, state, reads, writes, store, args, names: { started: `${prefix}/worker_started.json`, raw: `${prefix}/raw_response.json`, terminal: `${prefix}/terminal.json` } };
}
const raw = (body = '{"fixture":true}', patch = {}) => ({ schemaVersion: 1, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, status: 200, contentType: 'application/json',
  bodyBase64: Buffer.from(body).toString('base64'), bodySha256: sha256Hex(Buffer.from(body)), bytes: Buffer.byteLength(body), receivedAt: '2026-10-05T00:00:00.000Z', complete: true, truncated: false, ...patch });
function fake(f, invoke) { return async cfg => { assert.equal(cfg.endpointBaseUrl, config.endpointBaseUrl); return { configured: true, identity: f.manifest.providerIdentity, transcribe: invoke }; }; }
const saved = (f, name) => JSON.parse(f.state.get(name).toString());
function reseal(f) {
  f.manifest.identity.options.preparation = f.manifest.preparation;
  f.manifest.identity.options.providerIdentity = f.manifest.providerIdentity;
  f.manifest.identity.options.protocol = f.manifest.providerIdentity.protocol;
  f.manifest.identity.providerConfigSha256 = hash(f.manifest.providerIdentity);
  f.manifest.identity.options.inputReceiptSha256 = hash(f.manifest.preparation);
  f.manifest.inputSha256 = hash(f.manifest.identity);
}

test('manifest retains the exact prepared WAV, source selection, claim and provider binding', async () => {
  const f = fixture(); let calls = 0;
  const response = raw();
  const result = await runTranscriptionJob(f.args({ providerFactory: fake(f, async ({ preparedInput, onRawResponse }) => {
    calls++;
    assert.deepEqual(preparedInput.wavBytes, f.wavBytes); assert.deepEqual(preparedInput.receipt, f.manifest.preparation);
    assert.ok(Object.isFrozen(preparedInput.receipt)); assert.ok(f.state.has(f.names.started));
    await onRawResponse(response);
    assert.deepEqual(saved(f, f.names.raw).rawResponse, response);
    return { rawAbc: 'X:1\nK:C\nC|', outcome: { inference: 'complete', notation: 'native', usable: true } };
  }) }));
  assert.equal(result.status, 'complete'); assert.equal(result.hasRawResponse, true); assert.equal(calls, 1);
  assert.deepEqual(f.writes, [f.names.started, f.names.raw, f.names.terminal]);
  assert.equal(saved(f, f.names.raw).manifestSha256, f.args().manifestSha256);
  assert.equal(saved(f, f.names.terminal).claimNonce, claimNonce);
});

test('canonical manifest hash, duplicate fields, UTF-8, unsafe JSON, size and nesting are strict', () => {
  const f = fixture(), original = f.args();
  assert.throws(() => validateTranscriptionJobManifest(original.manifestBytes, '0'.repeat(64)), /validation/);
  for (const bytes of [Buffer.from(JSON.stringify(f.manifest, null, 2)), Buffer.from('{"schemaVersion":1,"schemaVersion":1}'), Buffer.from([0xff]),
    Buffer.from('{"__proto__":{}}'), Buffer.alloc(1024 * 1024 + 1, 32), Buffer.from('{"a":'.repeat(66) + '0' + '}'.repeat(66))]) {
    assert.throws(() => validateTranscriptionJobManifest(bytes, sha256Hex(bytes)), /validation/);
  }
});

test('manifest contradictions are rejected before any store write or provider factory', async () => {
  const changes = [
    m => { m.claimNonce = '../claim'; }, m => { m.identity.songId = m.identity.songId.toUpperCase() + '/'; },
    m => { m.prepared.name = 'https://evil.example/source.wav'; }, m => { m.prepared.name = m.prepared.name.replace('/prepared-', '/../prepared-'); },
    m => { m.prepared.name = m.prepared.name.replace(songId, requestId); }, m => { m.inputSha256 = '0'.repeat(64); },
    m => { m.identity.providerConfigSha256 = '0'.repeat(64); }, m => { m.preparation.sourceSha256 = '0'.repeat(64); },
    m => { m.prepared.byteCount++; }, m => { m.preparation.prepared.sampleCount = '300'; },
    m => { m.imageDigest = `sha256:${'9'.repeat(64)}`; }, m => { m.jobResourceId += '/executions/other'; },
    m => { m.preparation.originalPreserved = false; }, m => { m.preparation.retainedArtifacts.prepared.name = 'other'; },
    m => { m.identity.options.transport = 'http'; },
    m => { m.untrustedPath = '/tmp/audio'; }
  ];
  for (const change of changes) {
    const f = fixture(); change(f.manifest);
    await assert.rejects(runTranscriptionJob(f.args({ providerFactory: () => assert.fail('No factory on invalid manifest') })), /validation/);
    assert.equal(f.writes.length, 0);
  }
});

test('even internally rehashed manifests cannot alter the source or choose a remote runtime', async () => {
  for (const endpoint of ['https://example.com', 'http://127.0.0.2:8080', 'http://127.0.0.1.evil.example', 'http://user:pass@127.0.0.1:8080', 'http://127.0.0.1:8080/path', 'http://127.0.0.1:8080?q=1']) {
    const f = fixture(); f.manifest.providerIdentity = clone(f.manifest.providerIdentity); f.manifest.providerIdentity.configured.endpointBaseUrl = endpoint; reseal(f);
    await assert.rejects(runTranscriptionJob(f.args()), /validation/); assert.equal(f.writes.length, 0);
  }
  for (const mutate of [m => { m.preparation.sourceAsset.sha256 = '0'.repeat(64); }, m => { m.identity.selection.endSample = '48001'; },
    m => { m.identity.decodedAudio.channels = 9; }, m => { m.preparation.selectionHash = '0'.repeat(64); }]) {
    const f = fixture(); mutate(f.manifest); reseal(f);
    await assert.rejects(runTranscriptionJob(f.args()), /validation/); assert.equal(f.writes.length, 0);
  }
});

test('missing, altered and noncanonical WAVs cannot acquire the inference claim', async () => {
  for (const mutate of [f => f.state.delete(f.manifest.prepared.name), f => f.state.set(f.manifest.prepared.name, Buffer.from('bad')),
    f => { f.state.get(f.manifest.prepared.name)[100] ^= 1; }]) {
    const f = fixture(); mutate(f); await assert.rejects(runTranscriptionJob(f.args()), /validation/); assert.equal(f.writes.length, 0);
  }
  for (const mutate of [b => b.writeUInt32LE(48000, 24), b => b.writeUInt16LE(2, 20), b => b.writeUInt32LE(b.length - 10, 4), b => b.writeUInt16LE(4, 32), b => b.writeUInt32LE(10, 40)]) {
    const f = fixture(); const bytes = Buffer.from(f.wavBytes); mutate(bytes);
    const sha256 = sha256Hex(bytes), name = `transcription-inputs/${songId}/${requestId}/prepared-${sha256}.wav`;
    Object.assign(f.manifest.prepared, { name, sha256 }); Object.assign(f.manifest.preparation.prepared, { sha256 });
    Object.assign(f.manifest.preparation.retainedArtifacts.prepared, { name, sha256 }); reseal(f); f.state.set(name, bytes);
    await assert.rejects(runTranscriptionJob(f.args()), /validation/); assert.equal(f.writes.length, 0);
  }
});

test('concurrent executions and identical-execution replays have one inference winner', async () => {
  const f = fixture(); let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const providerFactory = fake(f, async ({ onRawResponse }) => { calls++; await gate; await onRawResponse(raw()); return { rawAbc: null }; });
  const first = runTranscriptionJob(f.args({ providerFactory }));
  while (calls === 0) await new Promise(resolve => setImmediate(resolve));
  const repeated = await runTranscriptionJob(f.args({ providerFactory }));
  const concurrent = await runTranscriptionJob(f.args({ executionName: 'fixture-execution-2', providerFactory }));
  assert.equal(repeated.status, 'outcome_unknown'); assert.equal(concurrent.status, 'outcome_unknown'); assert.equal(calls, 1);
  release(); const completed = await first; assert.equal(completed.status, 'complete');
  const replay = await runTranscriptionJob(f.args({ executionName: 'fixture-execution-3', providerFactory }));
  assert.equal(replay.status, 'complete'); assert.equal(replay.recovered, true); assert.equal(calls, 1);
});

test('lost worker claim acknowledgement and interrupted execution never start inference', async () => {
  const f = fixture(), create = f.store.create;
  f.store.create = async (...args) => { const result = await create(...args); if (args[0] === f.names.started) throw new Error('write acknowledged late'); return result; };
  const providerFactory = () => assert.fail('An uncertain claim cannot infer a win');
  assert.equal((await runTranscriptionJob(f.args({ providerFactory }))).status, 'outcome_unknown');
  assert.equal((await runTranscriptionJob(f.args({ providerFactory }))).status, 'outcome_unknown');
});

test('lost raw and terminal acknowledgements recover exact writes without redispatch', async () => {
  const f = fixture(), create = f.store.create; let calls = 0;
  f.store.create = async (...args) => { const result = await create(...args); if (args[0] !== f.names.started) throw new Error('lost acknowledgement'); return result; };
  const providerFactory = fake(f, async ({ onRawResponse }) => { calls++; await onRawResponse(raw()); return { rawAbc: null }; });
  assert.equal((await runTranscriptionJob(f.args({ providerFactory }))).status, 'complete');
  assert.equal((await runTranscriptionJob(f.args({ providerFactory }))).status, 'complete'); assert.equal(calls, 1);
});

test('parse errors retain exact raw HTTP bytes before a sanitized failed terminal', async () => {
  const f = fixture(); let calls = 0;
  const body = '{ invalid ABC or private text';
  const providerFactory = cfg => createAudioTranscriptionProvider(cfg, { fetchImpl: async () => { calls++; return new Response(body); } });
  const result = await runTranscriptionJob(f.args({ providerFactory }));
  assert.equal(result.status, 'failed'); assert.equal(result.hasRawResponse, true); assert.equal(result.failure.retryPermitted, false);
  assert.equal(Buffer.from(saved(f, f.names.raw).rawResponse.bodyBase64, 'base64').toString(), body);
  assert.ok(!f.state.get(f.names.terminal).toString().includes(body));
  assert.equal((await runTranscriptionJob(f.args({ providerFactory }))).status, 'failed'); assert.equal(calls, 1);
});

test('known notation failure is a terminal saved outcome and never retries inference', async () => {
  const f = fixture(); const outcome = { inference: 'complete', notation: 'failed', import: 'not_available', usable: false }; let calls = 0;
  const providerFactory = fake(f, async ({ onRawResponse }) => { calls++; await onRawResponse(raw()); return { rawAbc: null, outcome }; });
  const terminal = await runTranscriptionJob(f.args({ providerFactory }));
  assert.equal(terminal.status, 'complete'); assert.equal(terminal.hasRawResponse, true);
  await runTranscriptionJob(f.args({ providerFactory })); assert.equal(calls, 1);
});

test('missing raw response and invalid raw integrity fail closed with no parsed completion', async () => {
  for (const makeRaw of [() => null, () => raw('x', { bodySha256: '0'.repeat(64) }), () => raw('x', { bodyBase64: 'eA===' }), () => raw('x', { status: 1000 })]) {
    const f = fixture(); const value = makeRaw();
    const result = await runTranscriptionJob(f.args({ providerFactory: fake(f, async ({ onRawResponse }) => { if (value) await onRawResponse(value); return { rawAbc: 'not established' }; }) }));
    assert.equal(result.status, 'failed'); assert.equal(result.hasRawResponse, false); assert.ok(!f.state.has(f.names.raw));
  }
});

test('provider exceptions and storage exceptions never leak sensitive error details', async () => {
  const f = fixture();
  const result = await runTranscriptionJob(f.args({ providerFactory: fake(f, async () => { throw new Error('private source /home/secret and token=private'); }) }));
  assert.equal(result.status, 'failed'); assert.equal(result.inferenceMayHaveRun, true);
  assert.doesNotMatch(f.state.get(f.names.terminal).toString(), /secret|token=private|\/home/);
});

test('an aborted signal saves cancelled without invoking the provider', async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  const result = await runTranscriptionJob(f.args({ signal: controller.signal, providerFactory: () => assert.fail('cancelled before provider') }));
  assert.equal(result.status, 'cancelled'); assert.equal(result.inferenceMayHaveRun, false); assert.ok(f.state.has(f.names.terminal));
});

test('cancellation during provider work retains cancellation and refuses replay', async () => {
  const f = fixture(), controller = new AbortController(); let calls = 0;
  const providerFactory = fake(f, async () => { calls++; controller.abort(); throw new DOMException('private', 'AbortError'); });
  const result = await runTranscriptionJob(f.args({ signal: controller.signal, providerFactory }));
  assert.equal(result.status, 'cancelled'); assert.equal(result.inferenceMayHaveRun, true);
  await runTranscriptionJob(f.args({ providerFactory })); assert.equal(calls, 1);
});

test('retained records cannot be rebound to another manifest, nonce or execution', async () => {
  for (const mutation of [record => { record.claimNonce = requestId; }, record => { record.inputSha256 = '0'.repeat(64); }, record => { record.manifestSha256 = '0'.repeat(64); }, record => { record.executionName = 'other-execution'; }]) {
    const f = fixture(); const providerFactory = fake(f, async ({ onRawResponse }) => { await onRawResponse(raw()); return { rawAbc: null }; });
    await runTranscriptionJob(f.args({ providerFactory })); const terminal = saved(f, f.names.terminal); mutation(terminal); f.state.set(f.names.terminal, Buffer.from(stableJson(terminal)));
    await assert.rejects(runTranscriptionJob(f.args({ providerFactory: () => assert.fail('No inference for corrupt records') })), /validation/);
  }
});

function cancelRecord(f, patch = {}) {
  const { identity, inputSha256, claimNonce, transport } = f.manifest;
  return Buffer.from(stableJson({ schemaVersion: 1, transport, identity, inputSha256, claimNonce, manifestSha256: f.args().manifestSha256, ...patch }));
}
const cancelName = `transcription-dispatch/${songId}/${requestId}/cancel_requested.json`;
test('preexisting cancellation is bound to the dispatch and terminal without inference', async () => {
  const f = fixture(); f.state.set(cancelName, cancelRecord(f, { requestedAt: '2026-10-05T00:00:00.000Z' }));
  const result = await runTranscriptionJob(f.args({ providerFactory: () => assert.fail('cancelled dispatch') }));
  assert.equal(result.status, 'cancelled'); assert.equal(result.inferenceMayHaveRun, false);
  assert.equal(saved(f, f.names.terminal).status, 'cancelled');
});

test('cancellation racing the claim or provider setup prevents invocation', async () => {
  for (const during of ['claim', 'factory']) {
    const f = fixture(), create = f.store.create;
    f.store.create = async (...args) => { const result = await create(...args); if (during === 'claim' && args[0] === f.names.started) f.state.set(cancelName, cancelRecord(f)); return result; };
    const providerFactory = async () => {
      assert.equal(during, 'factory'); f.state.set(cancelName, cancelRecord(f));
      return { configured: true, identity: f.manifest.providerIdentity, transcribe() { assert.fail('cancel raced setup'); } };
    };
    const result = await runTranscriptionJob(f.args({ providerFactory }));
    assert.equal(result.status, 'cancelled'); assert.equal(result.inferenceMayHaveRun, false);
  }
});

test('corrupt or foreign cancellation cannot cancel or dispatch this attempt', async () => {
  for (const patch of [{ claimNonce: requestId }, { manifestSha256: '0'.repeat(64) }, { inputSha256: '0'.repeat(64) }, { transport: 'http' }]) {
    const f = fixture(); f.state.set(cancelName, cancelRecord(f, patch));
    await assert.rejects(runTranscriptionJob(f.args({ providerFactory: () => assert.fail('foreign cancellation') })), /validation/);
    assert.equal(f.writes.length, 0);
  }
});

test('raw retention failure is terminal and never followed by inference replay', async () => {
  const f = fixture(), create = f.store.create; let calls = 0;
  f.store.create = async (...args) => { if (args[0] === f.names.raw) throw new Error('private storage error'); return create(...args); };
  const providerFactory = fake(f, async ({ onRawResponse }) => { calls++; await onRawResponse(raw()); assert.fail('parse cannot follow failed retention'); });
  const result = await runTranscriptionJob(f.args({ providerFactory }));
  assert.equal(result.status, 'failed'); assert.equal(result.failure.phase, 'raw_retention'); assert.equal(result.hasRawResponse, false);
  await runTranscriptionJob(f.args({ providerFactory })); assert.equal(calls, 1);
});

test('damaged or missing raw evidence prevents a replay claiming complete', async () => {
  for (const change of [f => f.state.delete(f.names.raw), f => { const record = saved(f, f.names.raw); record.rawResponse.bodySha256 = '0'.repeat(64); f.state.set(f.names.raw, Buffer.from(stableJson(record))); },
    f => { const record = saved(f, f.names.raw); record.executionName = 'other-execution'; f.state.set(f.names.raw, Buffer.from(stableJson(record))); }]) {
    const f = fixture(); await runTranscriptionJob(f.args({ providerFactory: fake(f, async ({ onRawResponse }) => { await onRawResponse(raw()); return { rawAbc: null }; }) }));
    change(f); await assert.rejects(runTranscriptionJob(f.args({ providerFactory: () => assert.fail('never infer after tamper') })), /validation/);
  }
});

test('simultaneous initial claim race invokes exactly one provider', async () => {
  const f = fixture(); let calls = 0;
  const providerFactory = fake(f, async ({ onRawResponse }) => { calls++; await onRawResponse(raw()); return { rawAbc: null }; });
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => runTranscriptionJob(f.args({ executionName: `execution-${i}`, providerFactory }))));
  assert.equal(calls, 1); assert.equal(results.filter(result => !result.recovered).length, 1);
  assert.ok(results.some(result => result.status === 'complete'));
});

test('late provider callback after failure cannot mutate already-terminal evidence', async () => {
  const f = fixture(); let late;
  const result = await runTranscriptionJob(f.args({ providerFactory: fake(f, async ({ onRawResponse }) => { late = onRawResponse; throw new Error('timeout'); }) }));
  assert.equal(result.status, 'failed'); await assert.rejects(late(raw()), /retain/); assert.equal(f.state.has(f.names.raw), false);
});

test('audio.cpp provider identity cannot enter this original-author job transport', async () => {
  const f = fixture();
  f.manifest.providerIdentity = createAudioTranscriptionProvider({ ...config, protocol: 'audio-cpp-sheetsage2-task-run-v1' }).identity;
  reseal(f); await assert.rejects(runTranscriptionJob(f.args()), /validation/); assert.equal(f.writes.length, 0);
});

test('storage read failures are sanitized without leaking service details', async () => {
  const f = fixture(); f.store.read = async () => { throw new Error('https://private.blob.test/private?secret=token'); };
  await assert.rejects(runTranscriptionJob(f.args()), error => {
    assert.equal(error.code, 'TRANSCRIPTION_JOB_STORAGE_UNAVAILABLE');
    assert.doesNotMatch(error.message, /blob|secret|token/); return true;
  });
});

test('HTTPS or noncanonical loopback origins are rejected before dispatch', async () => {
  for (const endpoint of ['https://127.0.0.1:8080', 'http://127.0.0.1:8080/', 'http://LOCALHOST:8080']) {
    const f = fixture(); f.manifest.providerIdentity = clone(f.manifest.providerIdentity);
    f.manifest.providerIdentity.configured.endpointBaseUrl = endpoint; reseal(f);
    await assert.rejects(runTranscriptionJob(f.args()), /validation/);
    assert.equal(f.writes.length, 0);
  }
});
