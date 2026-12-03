import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { getSongWaveformSource, getSongAudioSource } from '../src/audio-repository.mjs';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { validateWaveformRequest, validateSourceSnapshot, validateWaveformSourceBinding, WAVEFORM_ENGINE, waveformHash } from '../src/waveform-contract.mjs';
import { prepareWaveformInput, inspectWaveformWav } from '../src/waveform-native-adapter.mjs';
import { verifyWaveformResult, retainWaveformResult, finalizeWaveformResult } from '../src/waveform-result.mjs';
import { dispatchWaveformRoute } from '../src/waveform-api.mjs';
import { createWaveformJobStore } from '../src/waveform-job-store.mjs';
import { createWaveformJobs } from '../src/waveform-jobs.mjs';
import { runWaveformJob } from '../src/waveform-worker-core.mjs';

const capacityDirectory = await mkdtemp(path.join(tmpdir(), 'waveform-estimated-capacity-'));
process.env.CONTROL_LOCAL_AUDIO_CAPACITY_DIRECTORY = capacityDirectory;
after(() => rm(capacityDirectory, { recursive: true, force: true }));

const songId = stableUuid('waveform-stem-song'), parentId = stableUuid('original-parent'), assetId = stableUuid('estimated-stem'), projectId = stableUuid('stem-project');
const parentHash = 'a'.repeat(64), separationJobId = stableUuid('separation-job'), separationReceiptId = stableUuid('separation-receipt');
const sourceRegion = { startSample: 50 * 48000, endSample: 51 * 48000, sampleRateHz: 48000 };
function wav(frames = 48000) { const b = Buffer.alloc(44 + frames * 8); b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(384000, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(frames * 8, 40); for (let i = 44; i < b.length; i += 4) b.writeFloatLE(0.125, i); return b; }
const sourceBytes = wav(), sourceHash = sha256Hex(sourceBytes);
const request = (patch = {}) => validateWaveformRequest({ sourceAssetId: assetId, sourceSha256: sourceHash, sourceStemRole: 'other', sourceRegion: { startSample: 0, endSample: 48000, sampleRateHz: 48000 }, mode: 'reconstruction', style: 'Instrumental guitar.', ...patch });
const asset = () => ({ id: assetId, sha256: sourceHash, byteCount: sourceBytes.length, contentType: 'audio/wav', blobName: 'synthetic/estimated.wav' });

function repositoryFixture({ roles = ['other'], region = sourceRegion } = {}) {
  const details = { estimated: true, jobId: separationJobId, stemName: roles[0], sourceSha256: parentHash, outputSha256: sourceHash, modelRevision: 'qualified-existing-model-revision', ...(region ? { sourceRegion: region } : {}) };
  const manifest = { jobId: separationJobId, sourceSha256: parentHash, receiptSha256: 'b'.repeat(64), modelRevision: details.modelRevision, outputAssetIds: [assetId], ...(region ? { sourceRegion: region } : {}) };
  const state = { row: { AssetId: assetId, Sha256: sourceHash, ContentType: 'audio/wav', ByteCount: sourceBytes.length, DurationMs: 1000, SampleRateHz: 48000, Channels: 2, DecodeSampleRateHz: 48000, SampleCount: 48000, FileName: 'other.wav', Role: 'estimated_stem', SourceAssetId: parentId, PeaksAssetId: stableUuid('peaks') },
    parents: roles.map(role => ({ ParentAssetId: parentId, ParentSha256: parentHash, ParentDecodeSampleRateHz: 48000, ParentSampleCount: 65 * 48000, DetailsJson: JSON.stringify(details), StemRole: `estimated_${role}` })),
    receipts: [{ AssetId: separationReceiptId, Sha256: manifest.receiptSha256, ContentType: 'application/json', DetailsJson: JSON.stringify(manifest) }], queries: [] };
  class RequestClass {
    constructor() { this.params = {}; }
    input(name, type, value) { this.params[name] = value; return this; }
    async query(sql) {
      state.queries.push(sql);
      assert.equal(this.params.song, songId);
      if (sql.includes('FROM dbo.SongAudioAssets s JOIN dbo.Assets')) {
        assert.equal(this.params.asset, assetId); assert.match(sql, /s.SongId=@song AND s.AssetId=@asset/);
        const roles = Object.keys(this.params).filter(key => key.startsWith('role')).map(key => this.params[key]);
        return { recordset: state.row && roles.includes(state.row.Role) ? [state.row] : [] };
      }
      if (sql.includes('FROM dbo.SongAudioAssets p')) { assert.match(sql, /r.SongId=p.SongId/); assert.match(sql, /p.SongId=@song AND p.AssetId=@parent AND p.Role='source'/); return { recordset: state.parents }; }
      assert.match(sql, /s.SongId=@song AND s.Role='separation_receipt'/); assert.equal(this.params.asset, assetId); assert.match(sql, /OPENJSON\(d.DetailsJson,'\$\.outputAssetIds'\)/); return { recordset: state.receipts };
    }
  }
  const dependencies = { database: async fn => fn({ syntheticOnly: true }), RequestClass };
  return { state, details, manifest, dependencies, resolve: () => getSongWaveformSource(songId, assetId, dependencies) };
}
async function directory(t) { const root = await mkdtemp(path.join(tmpdir(), 'waveform-estimated-source-')); t.after(() => rm(root, { recursive: true, force: true })); return root; }
async function admitted(t, fixture = repositoryFixture()) {
  const root = await directory(t), source = await fixture.resolve();
  const store = createWaveformJobStore({ production: false, rootDirectory: path.join(root, 'ledger') });
  const jobs = createWaveformJobs({ store, enabled: true });
  await jobs.reportWorker({ workerId: 'synthetic-worker', runtime: { syntheticOnly: true }, ready: true });
  const body = request();
  const deps = { jobs, getSong: async () => ({ id: songId, projectId }), getAsset: async () => asset(), getSongWaveformSource: async () => source };
  const route = { method: 'POST', pathname: `/v1/songs/${songId}/waveform-jobs`, identity: { subject: 'verified-fixture-owner' }, idempotencyKey: 'estimated-waveform-fixture', body };
  const accepted = await dispatchWaveformRoute(route, deps);
  return { root, fixture, source, jobs, route, deps, accepted };
}
function sourceDependencies(source) { return { getAsset: async () => asset(), getSongWaveformSource: async () => source, downloadBlob: async () => ({ readableStreamBody: Readable.from(sourceBytes) }), analyzeAudio: async file => { assert.deepEqual(await readFile(file), sourceBytes); return { sampleRateHz: 48000, sampleCount: 48000, channels: 2, ffmpegVersion: 'synthetic-decoder-evidence' }; } }; }
async function syntheticNativeResult(job, prepared) {
  // This is explicitly synthetic native output. Only preparation runs local
  // FFmpeg; no models, Azure, SQL, paid work, GPU or production services run.
  const root = prepared.workDir;
  await mkdir(path.join(root, 'output')); await mkdir(path.join(root, 'logs'));
  const file = async (relative, bytes) => { await writeFile(path.join(root, relative), bytes); return { path: relative, sha256: sha256Hex(bytes), byteCount: bytes.length }; };
  const outputBytes = wav(47936), output = await file('output/reconstruction.wav', outputBytes), tokens = await file('output/semantic.i32', Buffer.alloc(100));
  const artifacts = { tokens, prefix: await file('output/conditioning-prefix.i32', Buffer.alloc(4)), noise: await file('output/noise.f32', Buffer.alloc(25 * 64 * 4)), latent: await file('output/latent.f32', Buffer.alloc(25 * 64 * 4)), style: await file('output/style.txt', Buffer.from(job.request.style)), lyrics: await file('output/lyrics.txt', Buffer.from(job.request.lyrics)), mono: await file('output/tokenizer-input-mono24.f32', Buffer.alloc(24000 * 4)), selected: await file('output/selected.wav', await readFile(path.join(root, 'input/source.wav'))) };
  const stages = {};
  for (const name of ['tokenize', 'flow', 'decode']) {
    const text = name === 'tokenize' ? 'QUAL_AUDIO_COVERAGE_TOTAL original_samples=24000 covered_samples=24000 dropped_samples=0 padded_samples=0' : '[yue2] backend: CUDA0 (synthetic fixture only)';
    const log = await file(`logs/${name}.log`, Buffer.from(text)); stages[name] = { exitCode: 0, elapsedSeconds: 1, syntheticOnly: true, logPath: log.path, logSha256: log.sha256, observedBackendLines: name === 'tokenize' ? [] : [text] };
  }
  const receipt = { schemaVersion: 'serviceroad.waveform.receipt.v1', status: 'completed', mode: 'reconstruction', jobId: job.id, requestSha256: prepared.requestSha256, source: prepared.request.source, sourceOriginal: prepared.request.sourceOriginal,
    output: { ...output, ...inspectWaveformWav(outputBytes), encoding: 'pcm_f32le', durationSeconds: 47936 / 48000 }, tokens: { ...tokens, count: 25, frameRateHz: 25, min: 0, max: 0 }, artifacts, selection: artifacts.selected,
    coverage: { selectedFrames48k: 48000, monoSamples24k: 24000, expectedTokenCount: 25, observedTokenCount: 25, processedSamples24k: 24000, windows: [{ offset: 0, count: 24000 }], paddingSamples: 0, droppedSamples: 0 },
    runtime: { engineCommit: WAVEFORM_ENGINE.engineCommit, ggmlCommit: WAVEFORM_ENGINE.ggmlCommit, executableSha256: prepared.runtime.engineSha256, modelFiles: Object.fromEntries(Object.entries(WAVEFORM_ENGINE.models).map(([name, sha256]) => [name, { sha256 }])), patches: { 'runtime-input-lifetime.patch': WAVEFORM_ENGINE.patches.narInputLifetime, 'semantic-tail-coverage.patch': WAVEFORM_ENGINE.patches.semanticTailCoverage }, requestedDevices: { tokenize: 'cpu', flow: 'cuda', decode: 'cuda' }, stages } };
  await writeFile(path.join(root, 'receipt.json'), JSON.stringify(receipt));
  return prepared;
}
const persistAsset = async value => ({ asset: { id: stableUuid(sha256Hex(value.bytes)), sha256: sha256Hex(value.bytes), byteCount: value.bytes.length } });
function finalDependencies(source, retained, observe = () => {}) {
  let imported;
  return { ...sourceDependencies(source), importCompletedGeneration: async input => { imported = input; observe(input); return { generationId: input.generationId }; }, getGenerationResult: async () => ({ generation: { id: imported.generationId, songId, status: 'succeeded', requestHash: imported.requestHash }, takes: [{ id: imported.takes[0].takeId, audio: { id: retained.audioAssetId, sha256: retained.outputSha256, byteCount: retained.measured.byteCount }, receipt: { id: retained.receiptAssetId, sha256: retained.receiptSha256 }, score: null }] }) };
}

test('purpose-specific resolver preserves original-only separation and same-Song linked stem provenance', async () => {
  const f = repositoryFixture(), source = await f.resolve();
  assert.equal(await getSongAudioSource(songId, assetId, f.dependencies), null);
  assert.equal(source.sourceAssetId, parentId); assert.equal(source.waveformProvenance.parentSha256, parentHash);
  assert.deepEqual(source.waveformProvenance.sourceRegion, sourceRegion); assert.equal(source.waveformProvenance.alignment, 'original_source_region_to_output_zero');
  assert.equal(source.waveformProvenance.receipts[0].assetId, separationReceiptId);
  assert.ok(f.state.queries.every(sql => !sql.includes('ProvenanceJson')));
  f.state.row = null; assert.equal(await f.resolve(), null);
});
test('same bytes with role aliases preserve selected category and first recorded derivation without relabeling', async () => {
  const f = repositoryFixture({ roles: ['bass', 'other'] }), source = await f.resolve(), snapshot = validateSourceSnapshot(request(), asset(), source);
  assert.equal(snapshot.sourceStemRole, 'other'); assert.equal(snapshot.provenance.derivation.recordedStemRole, 'bass');
  assert.deepEqual(snapshot.provenance.stemRoles, ['bass', 'other']);
  assert.throws(() => validateSourceSnapshot(request({ sourceStemRole: undefined }), asset(), source), /verified estimated stem category/);
  f.state.receipts = []; assert.deepEqual((await f.resolve()).waveformProvenance.receipts, []); // No cross-Song/global receipt guess.
});
test('deduplicated global first derivation cannot replace this Song receipt range or selected role', async () => {
  const f = repositoryFixture();
  f.details.sourceRegion = { startSample: 12 * 48000, endSample: 13 * 48000, sampleRateHz: 48000 };
  f.details.stemName = 'bass'; f.details.jobId = stableUuid('first-global-job');
  f.state.parents[0].DetailsJson = JSON.stringify(f.details);
  const source = await f.resolve(), snapshot = validateSourceSnapshot(request(), asset(), source);
  assert.equal(snapshot.sourceStemRole, 'other'); assert.equal(snapshot.provenance.derivation.recordedStemRole, 'bass');
  assert.deepEqual(snapshot.provenance.derivation.recordedSourceRegion, f.details.sourceRegion);
  assert.deepEqual(snapshot.provenance.sourceRegion, sourceRegion); assert.equal(snapshot.provenance.receipts[0].jobId, separationJobId);
  const another = { ...f.manifest, jobId: stableUuid('another-local-job'), sourceRegion: f.details.sourceRegion };
  f.state.receipts.push({ ...f.state.receipts[0], AssetId: stableUuid('another-receipt'), DetailsJson: JSON.stringify(another) });
  await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_ambiguous');
});
for (const role of ['guitar', 'piano']) test(`provenanced six-target ${role} is admitted, never inferred from a four-target alias`, async () => {
  const f = repositoryFixture({ roles: [role] });
  await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_changed');
  f.manifest.modelName = 'htdemucs_6s';
  f.manifest.outputRoles = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].map(name => ({ name, assetId: name === role ? assetId : stableUuid(`six-target-${name}`), sha256: sourceHash }));
  f.manifest.outputAssetIds = f.manifest.outputRoles.map(output => output.assetId);
  f.state.receipts[0].DetailsJson = JSON.stringify(f.manifest);
  const source = await f.resolve(), snapshot = validateSourceSnapshot(request({ sourceStemRole: role }), asset(), source);
  assert.equal(snapshot.sourceStemRole, role); assert.equal(snapshot.provenance.receipts[0].modelName, 'htdemucs_6s');
  const missing = structuredClone(source); delete missing.waveformProvenance.receipts[0].outputRoles;
  assert.throws(() => validateSourceSnapshot(request({ sourceStemRole: role }), asset(), missing), e => e.code === 'waveform_source_provenance_changed');
  f.manifest.outputRoles.find(output => output.name === role).sha256 = parentHash;
  f.state.receipts[0].DetailsJson = JSON.stringify(f.manifest);
  await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_changed');
});
for (const [name, change] of [
  ['cross-Song parent', f => { f.state.parents = []; }],
  ['parent hash', f => { f.state.parents[0].ParentSha256 = 'f'.repeat(64); }],
  ['output hash', f => { f.details.outputSha256 = 'f'.repeat(64); f.state.parents[0].DetailsJson = JSON.stringify(f.details); }],
  ['forged category', f => { f.state.parents[0].StemRole = 'estimated_cello'; }],
  ['wrong receipt bytes', f => { f.state.receipts[0].Sha256 = 'f'.repeat(64); }],
  ['wrong parent range rate', f => { f.state.parents[0].ParentDecodeSampleRateHz = 44100; }],
  ['parent range out of bounds', f => { f.state.parents[0].ParentSampleCount = 50 * 48000; }],
  ['ranged output duration mismatch', f => { f.state.row.SampleCount = 48002; }]
]) test(`resolver rejects ${name}`, async () => { const f = repositoryFixture(); change(f); await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_changed'); });
test('malformed extended roles fail with controlled provenance error, not a raw TypeError', async () => {
  const f = repositoryFixture(); f.manifest.outputRoles = [null]; f.state.receipts[0].DetailsJson = JSON.stringify(f.manifest);
  await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_changed');
  const source = await repositoryFixture().resolve(); source.waveformProvenance.stemRoles = ['guitar']; source.waveformProvenance.receipts = [{ modelName: 'htdemucs_6s', outputRoles: [null] }];
  assert.throws(() => validateSourceSnapshot(request({ sourceStemRole: 'guitar' }), asset(), source), e => e.code === 'waveform_source_provenance_changed');
});
test('large honest receipt histories are bounded before admission, not after inference', async () => {
  const f = repositoryFixture();
  f.state.receipts = Array.from({ length: 64 }, (_, index) => ({ ...f.state.receipts[0], AssetId: stableUuid(`history-receipt-${index}`), DetailsJson: JSON.stringify({ ...f.manifest, jobId: stableUuid(`history-job-${index}`) }) }));
  const source = await f.resolve(); let started = false;
  const deps = { jobs: { list: async () => [], start: async () => { started = true; assert.fail('Oversized lineage must not queue inference'); } }, getSong: async () => ({ id: songId, projectId }), getAsset: async () => asset(), getSongWaveformSource: async () => source };
  await assert.rejects(dispatchWaveformRoute({ method: 'POST', pathname: `/v1/songs/${songId}/waveform-jobs`, identity: { subject: 'fixture-owner' }, idempotencyKey: 'oversized-lineage-key', body: request() }, deps), e => e.code === 'waveform_source_evidence_too_large');
  assert.equal(started, false);
  f.state.receipts.push(f.state.receipts[0]);
  await assert.rejects(f.resolve(), e => e.code === 'waveform_source_provenance_bound');
});
test('snapshot rejects forged role, source hash, wrong local clock and bounds; original snapshot stays byte compatible', async () => {
  const source = await repositoryFixture().resolve();
  for (const [req, a, s] of [[request({ sourceStemRole: 'vocals' }), asset(), source], [request(), { ...asset(), sha256: parentHash }, source], [request(), asset(), { ...source, role: 'flip_candidate' }], [request(), asset(), { ...source, decodeSampleRateHz: 44100 }], [request(), asset(), { ...source, sampleCount: 47000 }], [request(), asset(), null]]) assert.throws(() => validateSourceSnapshot(req, a, s));
  const originalRequest = request({ sourceStemRole: undefined }), original = { role: 'source', decodeSampleRateHz: 48000, sampleCount: 48000 };
  const expected = { assetId, sha256: sourceHash, byteCount: sourceBytes.length, region: originalRequest.sourceRegion, decodedSampleCount: 48000 };
  assert.equal(JSON.stringify(validateSourceSnapshot(originalRequest, asset(), original)), JSON.stringify(expected));
  assert.ok(!Object.hasOwn(originalRequest, 'sourceStemRole'));
});
test('owned selected estimate passes API, local preparation, immutable wire, retention and separate Take finalization', async t => {
  const f = await admitted(t), job = await f.jobs.claim('synthetic-worker'); assert.equal(f.accepted.status, 202);
  assert.equal(job.source.sourceRole, 'estimated_stem'); assert.equal(job.source.sourceStemRole, 'other');
  const saved = [], config = { workRoot: path.join(f.root, 'work'), ffmpegPath: '/usr/bin/ffmpeg', engineSha256: 'c'.repeat(64), imageDigest: `sha256:${'d'.repeat(64)}` };
  let imported, retained;
  const result = await runWaveformJob({ jobs: f.jobs, claim: job,
    execute: async (claim, options) => syntheticNativeResult(claim, await prepareWaveformInput(claim, options, config, sourceDependencies(f.source))),
    retainResult: async (claim, result) => { assert.deepEqual(Object.keys(result.request.sourceOriginal).sort(), ['assetId', 'region', 'sha256']); assert.ok(!Object.hasOwn(result.request, 'sourceStemRole')); retained = await retainWaveformResult(claim, result, { persistAsset: async value => { saved.push(value); return persistAsset(value); } }); return retained; },
    finalize: (claim, retained) => finalizeWaveformResult(claim, retained, finalDependencies(f.source, retained, input => { imported = input; })) });
  assert.equal(result.status, 'completed'); assert.equal(imported.requestJson.source.sourceStemRole, 'other');
  assert.deepEqual(imported.requestJson.source.provenance, job.source.provenance); assert.deepEqual(retained.receipt.serviceRoad.sourceProvenance, job.source.provenance);
  assert.ok(saved.every(value => value.provenance.sourceRole === 'estimated_stem')); assert.notEqual(result.output.assetId, assetId);
  assert.equal(retained.receipt.serviceRoad.parentAssetId, assetId); assert.equal(retained.receipt.serviceRoad.sourceProvenance.parentAssetId, parentId);
  const replay = await dispatchWaveformRoute(f.route, { ...f.deps, getSongWaveformSource: () => assert.fail('same-key replay must not re-resolve source') }); assert.equal(replay.body.reused, true);
  await assert.rejects(dispatchWaveformRoute({ ...f.route, body: { ...f.route.body, sourceStemRole: 'bass' } }, f.deps), e => e.code === 'idempotency_conflict');
});
test('changed linked provenance blocks prepare before download and retained recovery before import', async t => {
  const f = await admitted(t), job = await f.jobs.claim('synthetic-worker'), changed = structuredClone(f.source);
  changed.waveformProvenance.derivation.jobId = stableUuid('changed-separation');
  assert.throws(() => validateWaveformSourceBinding(job, asset(), changed), e => e.code === 'waveform_source_provenance_changed');
  await assert.rejects(prepareWaveformInput(job, { signal: new AbortController().signal }, { workRoot: path.join(f.root, 'blocked') }, { ...sourceDependencies(changed), downloadBlob: () => assert.fail('changed lineage must fail before any download') }), e => e.code === 'waveform_source_provenance_changed');
  const config = { workRoot: path.join(f.root, 'valid'), ffmpegPath: '/usr/bin/ffmpeg', engineSha256: 'c'.repeat(64), imageDigest: `sha256:${'d'.repeat(64)}` };
  const prepared = await syntheticNativeResult(job, await prepareWaveformInput(job, { signal: new AbortController().signal }, config, sourceDependencies(f.source)));
  const retained = await retainWaveformResult(job, prepared, { persistAsset }); await f.jobs.arm(job.id, job.leaseToken); await f.jobs.retain(job.id, job.leaseToken, retained);
  const claimed = { ...job, retained, dispatchAttempted: true };
  const result = await runWaveformJob({ jobs: f.jobs, claim: claimed, execute: () => assert.fail('retained recovery must not rerun inference'), retainResult: () => assert.fail('retained recovery must not repeat persistence'), finalize: (claim, retained) => finalizeWaveformResult(claim, retained, { ...finalDependencies(changed, retained), importCompletedGeneration: () => assert.fail('changed lineage must block import') }) });
  assert.equal(result.status, 'recovery_required');
  const recovery = await f.jobs.claim('recovery-worker');
  const completed = await runWaveformJob({ jobs: f.jobs, claim: recovery, execute: () => assert.fail('restoring lineage does not authorize inference'), finalize: (claim, retained) => finalizeWaveformResult(claim, retained, finalDependencies(f.source, retained)) });
  assert.equal(completed.status, 'completed');
});
test('stem conversion and retained receipt cannot silently drop frozen provenance', async t => {
  const f = await admitted(t), job = await f.jobs.claim('synthetic-worker');
  const config = { workRoot: path.join(f.root, 'work'), ffmpegPath: '/usr/bin/ffmpeg', engineSha256: 'c'.repeat(64), imageDigest: `sha256:${'d'.repeat(64)}` };
  const prepared = await syntheticNativeResult(job, await prepareWaveformInput(job, { signal: new AbortController().signal }, config, sourceDependencies(f.source)));
  const retained = await retainWaveformResult(job, prepared, { persistAsset }); delete retained.receipt.serviceRoad.sourceProvenance;
  await assert.rejects(finalizeWaveformResult(job, retained, finalDependencies(f.source, retained)), /lost its selected stem lineage/);
  await writeFile(path.join(prepared.workDir, 'source-conversion.json'), '{}');
  await assert.rejects(verifyWaveformResult(job, prepared), /preparation lineage/);
});
