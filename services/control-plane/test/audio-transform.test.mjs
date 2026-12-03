import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { sha256Hex, stableUuid } from '../src/domain.mjs';
import { validateAudioTransformRequest, assertTransformSourceSnapshot, audioTransformHash } from '../src/audio-transform-contract.mjs';
import { qualifyAudioTransformRuntime, audioTransformCapability, renderAudioTransform, inspectTransformWav, encodeTransformWav } from '../src/audio-transform-runtime.mjs';
import { createStemJobs } from '../src/stem-jobs.mjs';
import { createAudioTransformPerformer, dispatchAudioTransformRoute, finalizeAudioTransform } from '../src/audio-transform-api.mjs';
import { measureStemReconstruction, separateLocalStems, runStemTool } from '../src/stem-runtime.mjs';
import { dispatchStemRoute } from '../src/stem-api.mjs';

const songId = '22222222-2222-4222-8222-222222222222', assetId = '33333333-3333-4333-8333-333333333333', revisionId = '44444444-4444-4444-8444-444444444444', projectId = '55555555-5555-4555-8555-555555555555';
const deploymentIdentity = `sha256:${'a'.repeat(64)}`;
let root, qualification, sourcePath, sourceBytes, sourceSha256;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sr-transform-test-'));
  qualification = await qualifyAudioTransformRuntime({ workDir: path.join(root, 'qualification'), deploymentIdentity });
  sourcePath = path.join(root, 'qualification/tone.wav'); sourceBytes = await readFile(sourcePath); sourceSha256 = sha256Hex(sourceBytes);
});
after(async () => { await rm(root, { recursive: true, force: true }); });
const request = (changes = {}) => ({ schemaVersion: 1, baseRevisionId: revisionId, sources: [{ assetId, sha256: sourceSha256, startFrame: 17, endFrame: 96020, sampleRateHz: 48000 }], pitchRatio: { numerator: 4, denominator: 3 }, durationRatio: { numerator: 13, denominator: 10 }, formantMode: 'preserved', linkedPolicy: 'joint_channels_shared_map', ...changes });
const snapshot = () => ({ asset: { id: assetId, sha256: sourceSha256, channels: 2, byteCount: sourceBytes.length, blobName: 'source', provenance: { source: 'workstation_audio_upload' } }, source: { role: 'source', sampleCount: 96037, decodeSampleRateHz: 48000 } });
const context = () => ({ projectId, documentSha256: audioTransformHash({}), sourceSnapshots: assertTransformSourceSnapshot(request(), [snapshot()], {}), qualificationSha256: audioTransformHash(qualification), deploymentIdentity });
const startInput = (changes = {}) => ({ songId, sourceAssetId: assetId, sourceSha256, idempotencyKey: 'transform-fixture-one', request: request(), context: context(), ...changes });
function spectralPeak(wav, expected) {
  const { data, channels, sampleRateHz, sampleCount } = inspectTransformWav(wav), start = Math.floor(sampleCount * 0.3), length = Math.min(48000, Math.floor(sampleCount * 0.4));
  let best = { hz: 0, power: 0 };
  for (let hz = expected - 5; hz <= expected + 5; hz += 0.25) {
    let real = 0, imaginary = 0;
    for (let i = 0; i < length; i++) { const value = data.readFloatLE(((start + i) * channels) * 4) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (length - 1))); real += value * Math.cos(2 * Math.PI * hz * i / sampleRateHz); imaginary -= value * Math.sin(2 * Math.PI * hz * i / sampleRateHz); }
    const power = real * real + imaginary * imaginary; if (power > best.power) best = { hz, power };
  }
  return best.hz;
}

test('typed transform contract rejects covert tempo edits, formant factors, malformed ratios and unrelated anchors', () => {
  assert.deepEqual(validateAudioTransformRequest(request()), request());
  for (const changes of [{ tempoBpm: 90 }, { formantRatio: 1.2 }, { pitchRatio: { numerator: 0, denominator: 1 } }, { linkedPolicy: 'independent' }]) assert.throws(() => validateAudioTransformRequest(request(changes)));
  assert.throws(() => validateAudioTransformRequest(request({ sources: [...request().sources, { ...request().sources[0], assetId: revisionId, startFrame: 18 }] })), /share exact/);
  assert.throws(() => assertTransformSourceSnapshot(request(), [{ ...snapshot(), source: null }], {}), error => error.code === 'audio_transform_source_changed');
  assert.throws(() => assertTransformSourceSnapshot(request(), [snapshot()], { arrangement: { clips: [{ source: { assetId }, locks: [], recordingProtection: 'exact_master_pcm' }] } }), error => error.code === 'audio_transform_protected');
  const estimated = snapshot(); estimated.source.role = 'estimated_stem';
  assert.equal(assertTransformSourceSnapshot(request(), [estimated], {})[0].category, 'estimated_separated_source');
});

test('actual installed runtime qualification is pinned and default dispatch stays disabled', async () => {
  assert.equal((await audioTransformCapability()).available, false);
  assert.equal((await audioTransformCapability({ enabled: true, qualification, deploymentIdentity })).available, true);
  assert.equal((await audioTransformCapability({ enabled: true, qualification, deploymentIdentity: `sha256:${'b'.repeat(64)}` })).available, false);
  assert.equal((await audioTransformCapability({ enabled: true, qualification: { ...qualification, runtimeSha256: '0'.repeat(64) }, deploymentIdentity })).available, false);
  assert.equal(qualification.musicalListeningQualified, false);
  assert.equal(qualification.independentFormantShiftQualified, false);
  assert.ok(qualification.runtime.version.includes('--enable-librubberband'));
  assert.deepEqual(qualification.linkedMeasurements.map(item => item.channels), [4, 6, 8]);
  assert.ok(qualification.impulse.peaks.some(item => item.deviationFrames !== 0), 'receipt must preserve actual imperfect impulse alignment');
  // Independent frequency estimator; does not call the qualification crossing counter.
  assert.ok(Math.abs(spectralPeak(await readFile(path.join(root, 'qualification/pitch_only.wav')), 660) - 660) < 3);
  assert.ok(Math.abs(spectralPeak(await readFile(path.join(root, 'qualification/time_only.wav')), 440) - 440) < 3);
});

test('actual DSP consumes selected PCM and retains nonround output duration without modifying the original', async () => {
  const result = await renderAudioTransform({ request: request(), sources: [{ ...context().sourceSnapshots[0], path: sourcePath }], workDir: path.join(root, 'transform'), qualification, deploymentIdentity, enabled: true });
  const output = result.outputs[0], bytes = await readFile(output.path), measured = inspectTransformWav(bytes);
  assert.equal(measured.sampleCount, output.sampleCount);
  assert.ok(Math.abs(output.sampleCount - 96003 * 1.3) < 2048);
  assert.equal(result.receipt.mapping.actualDestinationAnchors[1], output.sampleCount);
  assert.deepEqual(result.receipt.mapping.sourceAnchors, [17, 96020]);
  assert.equal(result.receipt.processing.outputTrimmed, false); assert.equal(result.receipt.processing.paddingAdded, false);
  assert.equal(result.receipt.processing.latencyFrames, null); assert.equal(result.receipt.mapping.interiorAnchorsVerified, false);
  assert.equal(result.receipt.contribution.kind, 'actual_selected_pcm');
  assert.ok(Math.abs(spectralPeak(bytes, 440 * 4 / 3) - 440 * 4 / 3) < 3);
  assert.deepEqual(await readFile(sourcePath), sourceBytes);
  await assert.rejects(() => renderAudioTransform({ request: request({ sources: [{ ...request().sources[0], sha256: 'c'.repeat(64) }] }), sources: [{ ...context().sourceSnapshots[0], path: sourcePath }], workDir: path.join(root, 'changed'), qualification, deploymentIdentity, enabled: true }), error => error.code === 'audio_transform_source_changed');
});

test('linked actual transforms share one processor and measured extent, with identical-channel phase evidence only', async () => {
  const linked = request({ sources: [request().sources[0], { ...request().sources[0], assetId: revisionId }] });
  const sources = [0, 1].map(() => ({ ...context().sourceSnapshots[0], path: sourcePath }));
  const result = await renderAudioTransform({ request: linked, sources, workDir: path.join(root, 'linked'), qualification, deploymentIdentity, enabled: true });
  assert.equal(result.outputs.length, 2); assert.equal(result.outputs[0].sampleCount, result.outputs[1].sampleCount);
  assert.deepEqual(await readFile(result.outputs[0].path), await readFile(result.outputs[1].path));
  assert.equal(result.receipt.phaseCoherenceGuaranteed, false);
  assert.match(result.receipt.processing.filterGraph, /amerge=inputs=2/); assert.match(result.receipt.processing.filterGraph, /channels=together/);
});

test('existing local spool distinguishes job kinds, request identities, retained recovery and no rerender', async () => {
  const dir = path.join(root, 'jobs'); let calls = 0;
  const jobs = createStemJobs({ root: dir, jobKind: 'audio_transform', capability: async () => ({ available: true }), perform: async ({ persistEvidence }) => { calls++; await persistEvidence({ outputs: [{ sha256: 'a'.repeat(64) }], receipt: { complete: true } }); throw new Error('synthetic registration acknowledgement lost'); } });
  const accepted = await jobs.start(startInput()); await jobs.wait(accepted.job.id);
  assert.equal((await jobs.get(songId, accepted.job.id)).status, 'recovery_required');
  const reopened = createStemJobs({ root: dir, jobKind: 'audio_transform', capability: async () => ({ available: false }), perform: async () => assert.fail('must not rerender') });
  assert.equal((await reopened.start(startInput())).reused, true); assert.equal(calls, 1);
  await assert.rejects(() => reopened.start(startInput({ request: request({ formantMode: 'shifted' }) })), error => error.code === 'idempotency_conflict');
  const legacy = createStemJobs({ root: dir, capability: async () => ({ available: true }), perform: async () => assert.fail() });
  assert.equal(await legacy.get(songId, accepted.job.id), null);
  const recovered = await reopened.reconcile(songId, accepted.job.id, async (job, retained) => { assert.equal(retained.receipt.complete, true); return { registered: true }; });
  assert.equal(recovered.status, 'succeeded'); assert.equal(calls, 1);
  assert.equal((await reopened.reconcile(songId, accepted.job.id, () => assert.fail())).status, 'succeeded');
});

test('transform cancellation stops prepublication work and retains a cancelled job', async () => {
  let started; const ready = new Promise(resolve => { started = resolve; });
  const jobs = createStemJobs({ root: path.join(root, 'cancel-jobs'), jobKind: 'audio_transform', capability: async () => ({ available: true }), perform: async ({ signal }) => { started(); await new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }); } });
  const accepted = await jobs.start(startInput()); await ready; await jobs.cancel(songId, accepted.job.id); await jobs.wait(accepted.job.id);
  assert.equal((await jobs.get(songId, accepted.job.id)).status, 'cancelled');
});

test('transform API rejects foreign/stale/disabled requests and saved same-key lookup never repeats work', async () => {
  const route = { method: 'POST', pathname: `/v1/songs/${songId}/audio-transforms`, body: request(), idempotencyKey: 'transform-api-fixture' };
  let starts = 0;
  const deps = { getSong: async () => ({ projectId }), getSongPlan: async () => ({ currentRevision: { id: revisionId, document: {} } }), getAsset: async () => snapshot().asset, getSongAudioRegionSource: async () => null,
    configuration: async () => ({ enabled: true, qualification, deploymentIdentity }), capability: async () => ({ available: true }), jobs: { get: async () => null, start: async value => { starts++; return { reused: false, job: { id: stableUuid('test-transform'), ...value } }; } } };
  await assert.rejects(() => dispatchAudioTransformRoute(route, deps), error => error.code === 'audio_transform_source_changed');
  deps.getSongAudioRegionSource = async () => snapshot().source;
  await assert.rejects(() => dispatchAudioTransformRoute({ ...route, body: request({ baseRevisionId: assetId }) }, deps), error => error.code === 'audio_transform_stale');
  assert.equal((await dispatchAudioTransformRoute(route, deps)).status, 202); assert.equal(starts, 1);
  deps.capability = async () => ({ available: false });
  await assert.rejects(() => dispatchAudioTransformRoute(route, deps), error => error.code === 'audio_transform_unavailable');
  deps.jobs.get = async () => ({ requestSha256: audioTransformHash(request()), status: 'recovery_required' });
  assert.equal((await dispatchAudioTransformRoute(route, deps)).body.reused, true); assert.equal(starts, 1);
});

test('connected performer retains exact complete assets before pinned import and rejects stale final registration', async () => {
  const assets = new Map(); let savedResult = null, imported = 0, changeRoot = false, retained;
  const deps = { getSongPlan: async () => ({ currentRevision: { id: changeRoot ? assetId : revisionId, document: {} } }), getAsset: async () => snapshot().asset, getSongAudioRegionSource: async () => snapshot().source,
    configuration: async () => ({ enabled: true, qualification, deploymentIdentity }), downloadBlob: async () => ({ readableStreamBody: Readable.from([sourceBytes]) }), renderAudioTransform,
    persistFileAsset: async value => { const asset = { id: stableUuid(value.sha256), sha256: value.sha256, byteCount: value.byteCount }; assets.set(asset.id, asset); return { asset }; },
    persistAsset: async value => { const sha256 = sha256Hex(value.bytes), asset = { id: stableUuid(sha256), sha256, byteCount: value.bytes.length }; assets.set(asset.id, asset); return { asset }; },
    getGenerationResult: async () => savedResult,
    importCompletedGeneration: async input => { imported++; assert.ok(retained, 'complete evidence must be durable before import'); assert.deepEqual(input.expectedSongPlan, { revisionId, documentSha256: context().documentSha256 }); assert.equal(input.expectedSourceAssets[0].sampleCount, 96037);
      savedResult = { generation: { id: input.generationId, songId, status: 'succeeded', requestHash: input.requestHash }, takes: input.takes.map(take => ({ id: take.takeId, audio: assets.get(take.audioAssetId), receipt: assets.get(take.receiptAssetId) })) }; } };
  const job = { id: stableUuid('connected-transform'), songId, request: request(), context: context(), createdAt: new Date().toISOString() };
  const perform = createAudioTransformPerformer(deps);
  const result = await perform({ job, workDir: path.join(root, 'connected'), signal: new AbortController().signal, persistEvidence: async value => { retained = structuredClone(value); } });
  assert.equal(imported, 1); assert.equal(result.output.currentSongRetargeted, false); assert.equal(result.output.takeIds.length, 1);
  changeRoot = true;
  assert.deepEqual(await finalizeAudioTransform(job, retained, deps), result.output, 'lost acknowledgement reconciles exact earlier import after a later edit');
  savedResult = null;
  await assert.rejects(() => finalizeAudioTransform(job, retained, deps), error => error.code === 'audio_transform_stale'); assert.equal(imported, 1);
  const partial = structuredClone(retained); partial.outputs = [];
  await assert.rejects(() => finalizeAudioTransform(job, partial, deps), /complete admitted source/);
});

test('four-stem reconstruction measures actual residual and does not declare isolated-ground-truth leakage', async () => {
  const frames = 48000, pcm = Buffer.alloc(frames * 8); for (let i = 0; i < frames; i++) { const sample = Math.sin(2 * Math.PI * 220 * i / 44100) * 0.25; pcm.writeFloatLE(sample, i * 8); pcm.writeFloatLE(sample, i * 8 + 4); }
  const files = [];
  for (let i = 0; i < 5; i++) { const bytes = Buffer.from(pcm); if (i) for (let n = 0; n < bytes.length; n += 4) bytes.writeFloatLE(bytes.readFloatLE(n) / 4, n); const file = path.join(root, `sum-${i}.wav`); await writeFile(file, encodeTransformWav(bytes, 44100, 2)); files.push(file); }
  const result = await measureStemReconstruction({ normalizedPath: files[0], stemPaths: files.slice(1), sampleCount: frames, ffmpegPath: qualification.runtime.binaryPath });
  assert.equal(result.frames, frames); assert.ok(result.rmsError < 1e-7); assert.ok(result.peakError < 1e-7); assert.equal(result.sourceLeakage, null); assert.equal(result.acceptedMusically, false);
  await assert.rejects(() => measureStemReconstruction({ normalizedPath: files[0], stemPaths: files.slice(1, 4), sampleCount: frames, ffmpegPath: qualification.runtime.binaryPath }), /every estimated stem/);
});

test('synthetic separator plus actual conversion publishes only complete exact-frame manifests and retains partial failure evidence', async () => {
  const configPath = path.join(root, 'synthetic-stem-runtime.json');
  await writeFile(configPath, JSON.stringify({ backend: 'cpu', cliPath: 'synthetic-separator', modelPath: '/unused-synthetic-model', ffmpegPath: qualification.runtime.binaryPath, ffprobePath: '/usr/bin/ffprobe' }));
  let failMode = null;
  const run = async (binary, args, options) => {
    if (binary !== 'synthetic-separator') return runStemTool(binary, args, options);
    const normalized = args[args.indexOf('--audio') + 1], outputDir = args[args.indexOf('--out-dir') + 1], converted = path.join(path.dirname(normalized), 'synthetic-float.wav');
    await runStemTool(qualification.runtime.binaryPath, ['-v', 'error', '-i', normalized, '-c:a', 'pcm_f32le', converted]);
    const measured = inspectTransformWav(await readFile(converted)), data = Buffer.from(measured.data);
    for (let i = 0; i < data.length; i += 4) data.writeFloatLE(data.readFloatLE(i) / 4, i);
    for (const name of ['drums', 'bass', 'other', 'vocals']) {
      if (failMode === 'missing' && name === 'vocals') continue;
      const selected = failMode === 'short' && name === 'vocals' ? data.subarray(0, data.length - 8) : data;
      await writeFile(path.join(outputDir, `${name}.wav`), encodeTransformWav(selected, 44100, 2));
    }
    return { stdout: '', stderr: 'synthetic separator only; no HTDemucs model executed' };
  };
  const deps = { run, capability: async () => ({ available: true, runtime: { version: 'synthetic', sha256: 'f'.repeat(64), backend: 'cpu' } }) };
  const full = await separateLocalStems({ inputPath: sourcePath, workDir: path.join(root, 'separation-complete'), sourceSha256, configPath }, deps);
  assert.equal(full.receipt.separationManifest.complete, true);
  assert.equal(full.receipt.separationManifest.category, 'estimated_separated_source');
  assert.equal(full.receipt.separationManifest.alignment.noTrimOrPad, true);
  assert.ok(full.receipt.separationManifest.reconstruction.rmsError < 1e-7);
  assert.ok(full.stems.every(stem => stem.sampleCount === full.receipt.separationManifest.alignment.sampleCount));
  for (const mode of ['missing', 'short']) {
    failMode = mode;
    await assert.rejects(() => separateLocalStems({ inputPath: sourcePath, workDir: path.join(root, `separation-${mode}`), sourceSha256, configPath }, deps), error => { assert.equal(error.code, 'stem_output_invalid'); assert.equal(error.partialEvidence.completed, false); assert.equal(error.partialEvidence.sourceSha256, sourceSha256); return true; });
  }
  assert.deepEqual(await readFile(sourcePath), sourceBytes);
  let starts = 0;
  await assert.rejects(() => dispatchStemRoute({ method: 'POST', pathname: `/v1/songs/${songId}/stem-separations`, body: { sourceAssetId: assetId, target: 'guitar' }, idempotencyKey: 'unsupported-guitar-target' }, { getSong: async () => ({}), jobs: { start: async () => { starts++; } } }), error => error.code === 'invalid_stem_request');
  assert.equal(starts, 0);
});
