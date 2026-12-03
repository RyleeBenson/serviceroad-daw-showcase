import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { sha256Hex, stableUuid } from '../src/domain.mjs';
import { validateRecordingCapture, verifyRecordingEncodedStream, assertRecordingSourceIdentity, recordingManifestBytes, RECORDING_MANIFEST_CONTENT_TYPE } from '../src/recording-capture.mjs';
import { dispatchRecordingCaptureRoute } from '../src/recording-capture-api.mjs';
import { registerRecordingCapture, getRecordingCapture, listRecordingCaptures } from '../src/recording-capture-repository.mjs';
import { createRecordingController, assembleRecording, recordingHash } from '../../../apps/web/src/lib/workspace/recording-session.js';

const ids = Object.fromEntries(['song', 'other', 'capture', 'base', 'source', 'plan'].map(key => [key, stableUuid(`recording-fixture:${key}`)]));
function fixture() {
  const chunks = [Buffer.from('original-header'), Buffer.from('encoded-middle'), Buffer.from('final-encoder-tail')], encoded = Buffer.concat(chunks);
  const manifest = { schemaVersion: 1, kind: 'recording_capture', session: { schemaVersion: 1, id: ids.capture, songId: ids.song, baseRevisionId: ids.base, label: 'Voice idea', state: 'stopped', createdAt: '2026-10-07T21:00:00.000Z', endedAt: '2026-10-07T21:00:03.000Z', mimeType: 'audio/webm;codecs=opus', chunkCount: 3, byteCount: encoded.length, completeCapture: true, clockOriginMs: 100, clock: 'performance_now_observation_only', input: { sampleRateHz: 48000, channels: 1, reportedLatencySeconds: 0.02, measuredLatencySeconds: null, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, placement: 'source_only_not_timeline_aligned', dropoutMeasurement: 'unqualified' }, sourceAssetId: ids.source, encodedSha256: sha256Hex(encoded), completeCapture: true,
    chunkObservations: chunks.map((bytes, sequence) => ({ sessionId: ids.capture, sequence, sha256: sha256Hex(bytes), byteCount: bytes.length, observedAtMs: 1100 + sequence * 1000, timecodeMs: sequence * 1000 })), decoded: { sampleRateHz: 48000, sampleCount: 144000, channels: 1 }, timingQualification: 'input_latency_and_timeline_placement_unqualified' };
  const source = { role: 'source', decodeSampleRateHz: 48000, sampleCount: 144000, asset: { id: ids.source, sha256: sha256Hex(encoded), byteCount: encoded.length, contentType: 'audio/webm', channels: 1, blobName: 'source-blob' } };
  return { manifest, source, encoded, chunks };
}
const stream = bytes => Readable.from([bytes.subarray(0, 5), bytes.subarray(5, 25), bytes.subarray(25)]);
const post = manifest => ({ method: 'POST', pathname: `/v1/songs/${ids.song}/recordings`, body: manifest });
function harness() {
  const f = fixture(), assets = new Map([[ids.source, f.source.asset]]), blobs = new Map([['source-blob', f.encoded]]), bindings = new Map(); let persists = 0, registrations = 0, originalReads = 0;
  const deps = {
    song: async songId => songId === ids.song ? { id: ids.song } : null,
    source: async (songId, sourceId) => songId === ids.song && sourceId === ids.source ? f.source : null,
    revision: async (songId, revisionId) => songId === ids.song && revisionId === ids.base ? { planId: ids.plan, revisionId } : null,
    asset: async assetId => assets.get(assetId),
    download: async name => { if (name === 'source-blob') originalReads++; const bytes = blobs.get(name); return { readableStreamBody: bytes && stream(bytes) }; },
    read: async (songId, captureId) => songId === ids.song ? bindings.get(captureId) ?? null : null,
    list: async songId => ({ recordings: songId === ids.song ? [...bindings.values()] : [], cursor: null }),
    persist: async ({ bytes, contentType }) => { persists++; const hash = sha256Hex(bytes), assetId = stableUuid(`manifest:${hash}`), existing = assets.get(assetId); if (existing) return { asset: existing, inserted: false }; const asset = { id: assetId, sha256: hash, byteCount: bytes.length, contentType, blobName: `manifest:${hash}` }; assets.set(assetId, asset); blobs.set(asset.blobName, bytes); return { asset, inserted: true }; },
    register: async ({ songId, manifest, manifestAsset }) => { registrations++; const existing = bindings.get(manifest.session.id); if (existing && existing.manifestSha256 !== manifestAsset.sha256) throw Object.assign(new Error('Different manifest'), { status: 409 }); const binding = { songId, captureId: manifest.session.id, baseRevisionId: manifest.session.baseRevisionId, sourceAssetId: manifest.sourceAssetId, planId: ids.plan, manifestSha256: manifestAsset.sha256, manifestAsset, encodedSha256: manifest.encodedSha256, encodedByteCount: manifest.session.byteCount, linked: true }; bindings.set(manifest.session.id, binding); return { reused: !!existing }; }
  };
  return { ...f, deps, assets, blobs, bindings, get persists() { return persists; }, get registrations() { return registrations; }, get originalReads() { return originalReads; } };
}

test('actual encoded stream verifies each exact chunk independently of network segmentation', async () => {
  const { manifest, source, encoded } = fixture(); validateRecordingCapture(manifest, ids.song); assertRecordingSourceIdentity(manifest, source);
  const result = await verifyRecordingEncodedStream(manifest, stream(encoded));
  assert.equal(result.encodedBytes, 'verified'); assert.equal(result.completion, 'client_encoder_claim_only'); assert.equal(result.timing, 'unqualified');
  const forged = structuredClone(manifest); forged.chunkObservations[1].sha256 = '0'.repeat(64);
  await assert.rejects(verifyRecordingEncodedStream(forged, stream(encoded)), /chunk differs/);
  for (const changed of [encoded.subarray(1), Buffer.concat([encoded, Buffer.from('extra')]), Buffer.from(encoded).fill(1, 12, 18)]) await assert.rejects(verifyRecordingEncodedStream(manifest, stream(changed)), { code: 'recording_capture_identity_mismatch' });
});

test('capture schema rejects retargeting, fabricated timing qualification, incomplete sequences and false complete claims', () => {
  const { manifest } = fixture();
  for (const mutate of [m => { m.session.songId = ids.other; }, m => { m.session.state = 'recording'; }, m => { m.session.state = 'interrupted'; }, m => { m.session.input.measuredLatencySeconds = 0; }, m => { m.session.dropoutMeasurement = 'measured'; }, m => { m.chunkObservations.reverse(); }, m => { m.chunkObservations[0].sessionId = ids.other; }, m => { m.chunkObservations[2].observedAtMs = 0; }, m => { m.session.byteCount++; }, m => { m.session.sourceAssetId = ids.other; }, m => { m.session.chunkCount = 1201; }, m => { m.decoded.channels = 0; }, m => { m.ownerAccepted = true; }]) {
    const changed = structuredClone(manifest); mutate(changed); assert.throws(() => validateRecordingCapture(changed, ids.song));
  }
  const partial = structuredClone(manifest); partial.session.state = 'interrupted'; partial.session.completeCapture = false; partial.completeCapture = false; partial.session.recoveredFromSessionId = ids.other; partial.session.failure = 'Recovered retained prefix'; delete partial.session.endedAt;
  assert.equal(validateRecordingCapture(partial, ids.song).completeCapture, false);
  const upper = structuredClone(manifest); upper.session.id = upper.session.id.toUpperCase(); upper.session.songId = upper.session.songId.toUpperCase(); upper.chunkObservations.forEach(c => { c.sessionId = c.sessionId.toUpperCase(); });
  assert.equal(validateRecordingCapture(upper, ids.song).session.id, ids.capture);
});

test('source identity must match same-Song original role, exact encoded bytes and decoder metadata', () => {
  const { manifest, source } = fixture();
  for (const mutate of [s => { s.role = 'estimated_stem'; }, s => { s.asset.sha256 = '0'.repeat(64); }, s => { s.asset.byteCount++; }, s => { s.sampleCount++; }, s => { s.decodeSampleRateHz = 44100; }, s => { s.asset.channels = 2; }, s => { s.asset.contentType = 'audio/mp4'; }]) {
    const changed = structuredClone(source); mutate(changed); assert.throws(() => assertRecordingSourceIdentity(manifest, changed), { code: 'recording_capture_identity_mismatch' });
  }
});

test('typed capture saves canonical manifest, reads it back, lists it and retries without a second source verification', async () => {
  const h = harness(), first = await dispatchRecordingCaptureRoute(post(h.manifest), h.deps);
  assert.equal(first.status, 201); assert.equal(first.body.reused, false); assert.equal(first.body.recording.label, 'Voice idea'); assert.equal(first.body.recording.createdAt, h.manifest.session.createdAt);
  assert.equal(first.body.recording.verification.completion, 'client_encoder_claim_only'); assert.equal(first.body.recording.baseRevisionId, ids.base);
  const asset = h.assets.get(first.body.recording.manifestAsset.id); assert.equal(asset.contentType, RECORDING_MANIFEST_CONTENT_TYPE); assert.deepEqual(h.blobs.get(asset.blobName), recordingManifestBytes(h.manifest));
  const retry = await dispatchRecordingCaptureRoute(post(h.manifest), h.deps); assert.equal(retry.status, 200); assert.equal(retry.body.reused, true); assert.equal(h.persists, 1); assert.equal(h.registrations, 1); assert.equal(h.originalReads, 1);
  const page = await dispatchRecordingCaptureRoute({ method: 'GET', pathname: post(h.manifest).pathname }, h.deps); assert.deepEqual(page.body.recordings, [first.body.recording]); assert.equal(page.body.cursor, null);
});

test('same capture identity cannot change its manifest or silently retarget a historical base', async () => {
  const h = harness(); await dispatchRecordingCaptureRoute(post(h.manifest), h.deps);
  const changed = structuredClone(h.manifest); changed.session.label = 'Different immutable label';
  await assert.rejects(dispatchRecordingCaptureRoute(post(changed), h.deps), { code: 'recording_capture_conflict' }); assert.equal(h.registrations, 1);
  const fresh = harness(); fresh.manifest.session.baseRevisionId = ids.other;
  await assert.rejects(dispatchRecordingCaptureRoute(post(fresh.manifest), fresh.deps), { code: 'recording_capture_revision_mismatch' }); assert.equal(fresh.persists, 0);
  await assert.rejects(dispatchRecordingCaptureRoute(post(h.manifest), { ...h.deps, source: async () => null }), { code: 'recording_capture_identity_mismatch' });
});

test('lost commit acknowledgement recovers only exact binding and unresolved commit retains bytes without saved claim', async () => {
  const h = harness(), original = h.deps.register;
  h.deps.register = async input => { await original(input); throw new Error('Lost commit acknowledgement'); };
  const recovered = await dispatchRecordingCaptureRoute(post(h.manifest), h.deps); assert.equal(recovered.status, 200); assert.equal(recovered.body.reused, true);
  const missing = harness(); missing.deps.register = async () => { throw new Error('No confirmed commit'); };
  await assert.rejects(dispatchRecordingCaptureRoute(post(missing.manifest), missing.deps), { code: 'recording_capture_readback_pending' }); assert.equal(missing.assets.size, 2); assert.equal(missing.bindings.size, 0);
});

test('missing link, corrupt canonical Blob, and failed history read never become a saved or empty result', async () => {
  const h = harness(); await dispatchRecordingCaptureRoute(post(h.manifest), h.deps);
  const saved = h.bindings.get(ids.capture); saved.linked = false;
  await assert.rejects(dispatchRecordingCaptureRoute(post(h.manifest), h.deps), { code: 'recording_capture_readback_pending' }); saved.linked = true;
  h.blobs.set(saved.manifestAsset.blobName, Buffer.from('corrupt'));
  await assert.rejects(dispatchRecordingCaptureRoute({ method: 'GET', pathname: post(h.manifest).pathname }, h.deps), { code: 'recording_capture_readback_pending' });
  await assert.rejects(dispatchRecordingCaptureRoute({ method: 'GET', pathname: post(h.manifest).pathname }, { ...h.deps, list: async () => { throw new Error('History storage down'); } }), /History storage down/);
});

test('missing migration fails closed before original download or generic manifest persistence', async () => {
  const h = harness(); h.deps.read = async () => { throw Object.assign(new Error("Invalid object name 'dbo.SongRecordingCaptures'"), { number: 208 }); };
  await assert.rejects(dispatchRecordingCaptureRoute(post(h.manifest), h.deps), error => error.status === 503 && error.code === 'recording_capture_storage_unavailable');
  assert.equal(h.persists, 0); assert.equal(h.originalReads, 0);
});

test('actual browser controller session and assembly fields enter the typed contract for complete and interrupted capture', async () => {
  for (const partial of [false, true]) {
    let session, recorder; const chunks = [];
    class Recorder {
      constructor() { recorder = this; this.state = 'inactive'; this.mimeType = 'audio/webm;codecs=opus'; }
      start() { this.state = 'recording'; }
      emit(bytes) { this.ondataavailable({ data: new Blob([bytes]), timecode: 0 }); }
      stop() { this.state = 'inactive'; this.emit('tail'); queueMicrotask(() => this.onstop()); }
    }
    const store = {
      create: async value => { session = structuredClone(value); },
      append: async (sessionId, sequence, blob, observation) => { chunks.push({ sessionId, sequence, blob, sha256: await recordingHash(blob), byteCount: blob.size, ...observation }); session.chunkCount++; session.byteCount += blob.size; },
      settle: async (_id, state, details) => Object.assign(session, { state, completeCapture: state === 'stopped' }, details)
    };
    const track = { getSettings: () => ({ sampleRate: 48000, channelCount: 1 }), stop() {}, addEventListener() {} };
    const controller = createRecordingController({ store, Recorder, getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }), schedule: () => 1, unschedule() {} });
    await controller.start({ songId: ids.song, baseRevisionId: ids.base, mimeType: 'audio/webm;codecs=opus' }); recorder.emit('header');
    if (partial) await controller.interrupt('Selected Song changed'); else await controller.stop();
    const assembled = await assembleRecording({ session, chunks });
    const manifest = { schemaVersion: 1, kind: 'recording_capture', session, sourceAssetId: ids.source, encodedSha256: assembled.sha256, completeCapture: assembled.complete,
      chunkObservations: assembled.observations, decoded: { sampleRateHz: 48000, sampleCount: 1, channels: 1 }, timingQualification: 'input_latency_and_timeline_placement_unqualified' };
    assert.equal(validateRecordingCapture(manifest, ids.song).completeCapture, !partial);
    await verifyRecordingEncodedStream(manifest, Readable.from([Buffer.from(await assembled.blob.arrayBuffer())]));
  }
});

function sqlHarness(mode = 'fresh') {
  const f = fixture(), bytes = recordingManifestBytes(f.manifest), asset = { id: stableUuid('sql-manifest'), sha256: sha256Hex(bytes), byteCount: bytes.length, contentType: RECORDING_MANIFEST_CONTENT_TYPE, blobName: 'canonical-blob' };
  const calls = [], lifecycle = []; let tx;
  class Transaction {
    constructor() { tx = this; }
    async begin(level) { lifecycle.push(`begin:${level}`); }
    async commit() { lifecycle.push('commit'); }
    async rollback() { lifecycle.push('rollback'); }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    async query(statement) {
      calls.push({ statement, inputs: this.inputs, connection: this.connection });
      if (statement.includes('SELECT ManifestSha256,ManifestAssetId')) return { recordset: mode.startsWith('existing') ? [{ ManifestSha256: mode === 'existing-conflict' ? Buffer.alloc(32) : Buffer.from(asset.sha256, 'hex'), ManifestAssetId: asset.id }] : [] };
      if (statement.includes('SELECT p.PlanId')) return { recordset: mode === 'foreign-revision' ? [] : [{ PlanId: ids.plan }] };
      if (statement.includes('SELECT s.Role')) return { recordset: [{ Role: 'source', DecodeSampleRateHz: 48000, SampleCount: mode === 'decoder-race' ? 1 : 144000, AssetId: ids.source, Sha256: Buffer.from(f.manifest.encodedSha256, 'hex'), ByteCount: f.encoded.length, Channels: 1, ContentType: 'audio/webm' }] };
      if (statement.includes('SELECT Sha256,ByteCount')) return { recordset: [{ Sha256: Buffer.from(asset.sha256, 'hex'), ByteCount: asset.byteCount, ContentType: RECORDING_MANIFEST_CONTENT_TYPE, BlobName: mode === 'blob-race' ? 'other' : asset.blobName }] };
      if (statement.includes('INSERT dbo.SongRecordingCaptures')) { if (mode === 'insert-fails') throw new Error('Unknown SQL insert result'); return { recordset: [] }; }
      if (statement.includes('FROM dbo.SongRecordingCaptures c')) return { recordset: [] };
      assert.fail(`Unexpected SQL ${statement}`);
    }
  }
  const Sql = { Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' }, UniqueIdentifier: 'uuid', BigInt: 'bigint', Binary: () => 'binary', DateTime2: () => 'date' };
  return { ...f, asset, calls, lifecycle, options: { Sql, database: async operation => operation({ pool: true }) }, get tx() { return tx; } };
}

test('SQL publication locks exact capture, historical revision, source and manifest and atomically inserts the typed binding plus Song link', async () => {
  const h = sqlHarness(), result = await registerRecordingCapture({ songId: ids.song, manifest: h.manifest, manifestAsset: h.asset }, h.options);
  assert.equal(result.reused, false); assert.deepEqual(h.lifecycle, ['begin:serializable', 'commit']); assert.ok(h.calls.every(call => call.connection === h.tx));
  for (const call of h.calls.slice(0, 4)) assert.match(call.statement, /UPDLOCK,HOLDLOCK/);
  assert.match(h.calls[1].statement, /p.SongId=@song AND r.PlanRevisionId=@revision/);
  assert.match(h.calls[2].statement, /s.SongId=@song AND s.AssetId=@source AND s.Role='source'/);
  const inserted = h.calls.at(-1); assert.match(inserted.statement, /INSERT dbo.SongRecordingCaptures/); assert.match(inserted.statement, /INSERT dbo.SongAssets/); assert.equal(inserted.inputs.revision, ids.base); assert.equal(inserted.inputs.source, ids.source);
  const same = sqlHarness('existing'); assert.equal((await registerRecordingCapture({ songId: ids.song, manifest: same.manifest, manifestAsset: same.asset }, same.options)).reused, true); assert.equal(same.calls.length, 1);
});

test('SQL publication rejects conflicting identity and membership or decoder drift and rolls back without a false commit', async () => {
  for (const mode of ['existing-conflict', 'foreign-revision', 'decoder-race', 'blob-race', 'insert-fails']) {
    const h = sqlHarness(mode); await assert.rejects(registerRecordingCapture({ songId: ids.song, manifest: h.manifest, manifestAsset: h.asset }, h.options));
    assert.deepEqual(h.lifecycle, ['begin:serializable', 'rollback']);
    if (mode !== 'insert-fails') assert.ok(h.calls.every(call => !call.statement.includes('INSERT dbo.SongRecordingCaptures')));
  }
});

test('typed history and capture lookup remain Song-scoped and expose a bounded continuation instead of generic asset metadata', async () => {
  const h = sqlHarness(); await getRecordingCapture(ids.song, ids.capture, h.options); await listRecordingCaptures(ids.song, ids.capture, h.options);
  assert.match(h.calls[0].statement, /WHERE c.SongId=@song AND c.CaptureId=@capture/); assert.match(h.calls[1].statement, /c.SongId=@song AND \(@cursor IS NULL OR c.CaptureId>@cursor\)/);
  assert.match(h.calls[1].statement, /FETCH NEXT 51 ROWS ONLY/); assert.match(h.calls[1].statement, /l.Role='recording_manifest'/); assert.equal(h.calls[1].inputs.cursor, ids.capture);
  assert.ok(h.calls.every(call => !call.statement.includes('MetadataJson')));
});
