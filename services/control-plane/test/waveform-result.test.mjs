import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex, stableUuid } from '../src/domain.mjs';
import { WAVEFORM_ENGINE, waveformHash } from '../src/waveform-contract.mjs';
import { inspectWaveformWav, readVerifiedWaveformArtifact } from '../src/waveform-native-adapter.mjs';
import { verifyWaveformResult, retainWaveformResult, finalizeWaveformResult } from '../src/waveform-result.mjs';
import { exactDecodedAudioSampleCount } from '../src/repository.mjs';

function wav(frames) { const b = Buffer.alloc(44 + frames * 8); b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(384000, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(frames * 8, 40); return b; }
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'waveform-result-')); t.after(() => rm(root, { recursive: true, force: true })); await mkdir(path.join(root, 'output')); await mkdir(path.join(root, 'input')); await mkdir(path.join(root, 'logs'));
  const id = stableUuid('result-job'), assetId = stableUuid('source'), original = { assetId, sha256: 'a'.repeat(64), region: { startSample: 12, endSample: 48012, sampleRateHz: 48000 } };
  const settings = { style: 'Instrumental fixture', lyrics: '[instrumental]', seed: 831006, narSteps: 32 };
  const request = { jobId: id, mode: 'reconstruction', ...settings, source: { path: 'input/source.wav', sha256: sha256Hex(wav(48000)), region: { startSample: 0, endSample: 48000, sampleRateHz: 48000 } }, sourceOriginal: original }, requestBytes = Buffer.from(JSON.stringify(request));
  await writeFile(path.join(root, 'request.json'), requestBytes); await writeFile(path.join(root, 'source-conversion.json'), '{}'); await writeFile(path.join(root, 'input/source.wav'), wav(48000));
  const descriptor = async (name, bytes) => { await writeFile(path.join(root, name), bytes); return { path: name, sha256: sha256Hex(bytes), byteCount: bytes.length }; };
  const output = await descriptor('output/reconstruction.wav', wav(25 * 1920 - 64)), tokens = await descriptor('output/semantic.i32', Buffer.alloc(25 * 4));
  const artifacts = { tokens, prefix: await descriptor('output/conditioning-prefix.i32', Buffer.alloc(4)), noise: await descriptor('output/noise.f32', Buffer.alloc(25 * 64 * 4)), latent: await descriptor('output/latent.f32', Buffer.alloc(25 * 64 * 4)) };
  artifacts.style = await descriptor('output/style.txt', Buffer.from(settings.style)); artifacts.lyrics = await descriptor('output/lyrics.txt', Buffer.from(settings.lyrics)); artifacts.mono = await descriptor('output/tokenizer-input-mono24.f32', Buffer.alloc(24000 * 4));
  artifacts.selected = await descriptor('output/selected.wav', wav(48000));
  const stages = {};
  for (const name of ['tokenize', 'flow', 'decode']) { const line = name === 'tokenize' ? 'QUAL_AUDIO_COVERAGE_TOTAL original_samples=24000 covered_samples=24000 dropped_samples=0 padded_samples=0' : '[yue2] backend: CUDA0 (synthetic fixture)'; const file = await descriptor(`logs/${name}.log`, Buffer.from(line)); stages[name] = { exitCode: 0, elapsedSeconds: 1, syntheticOnly: true, logPath: file.path, logSha256: file.sha256, observedBackendLines: name === 'tokenize' ? [] : [line] }; }
  const receipt = { schemaVersion: 'serviceroad.waveform.receipt.v1', status: 'completed', mode: 'reconstruction', jobId: id, requestSha256: sha256Hex(requestBytes), source: request.source, sourceOriginal: original,
    output: { ...output, ...inspectWaveformWav(await readFile(path.join(root, output.path))), encoding: 'pcm_f32le', durationSeconds: (25 * 1920 - 64) / 48000 },
    tokens: { ...tokens, count: 25, frameRateHz: 25, min: 0, max: 0 }, artifacts, selection: artifacts.selected,
    coverage: { selectedFrames48k: 48000, monoSamples24k: 24000, expectedTokenCount: 25, observedTokenCount: 25, processedSamples24k: 24000, windows: [{ offset: 0, count: 24000 }], paddingSamples: 0, droppedSamples: 0 },
    runtime: { engineCommit: WAVEFORM_ENGINE.engineCommit, ggmlCommit: WAVEFORM_ENGINE.ggmlCommit, executableSha256: 'c'.repeat(64), modelFiles: Object.fromEntries(Object.entries(WAVEFORM_ENGINE.models).map(([file, hash]) => [file, { sha256: hash, byteCount: 1 }])),
      patches: { 'runtime-input-lifetime.patch': WAVEFORM_ENGINE.patches.narInputLifetime, 'semantic-tail-coverage.patch': WAVEFORM_ENGINE.patches.semanticTailCoverage }, requestedDevices: { tokenize: 'cpu', flow: 'cuda', decode: 'cuda' }, stages } };
  const save = () => writeFile(path.join(root, 'receipt.json'), JSON.stringify(receipt)); await save();
  const job = { id, enginePin: waveformHash(WAVEFORM_ENGINE), songId: stableUuid('song'), projectId: stableUuid('project'), source: structuredClone({ ...original, byteCount: 44 + 48000 * 8 }), mode: 'reconstruction', request: { mode: 'reconstruction', ...settings }, createdAt: '2026-10-06T00:00:00Z', startedAt: '2026-10-06T00:00:01Z', sourcePlanRevisionId: null };
  return { root, job, receipt, save, result: { workDir: root, request: structuredClone(request), requestSha256: sha256Hex(requestBytes), runtime: { engineSha256: 'c'.repeat(64), imageDigest: `sha256:${'d'.repeat(64)}` } } };
}
test('receipt verifies actual raw WAV, IDs, NAR dimensions and matched model pins', async t => { const f = await fixture(t), result = await verifyWaveformResult(f.job, f.result); assert.equal(result.measured.sampleCount, 47936); assert.notEqual(result.measured.sampleCount, 48000); });
for (const [name, change] of [
  ['request hash', r => { r.requestSha256 = 'e'.repeat(64); }],
  ['original source range', r => { r.sourceOriginal.region.startSample++; }],
  ['v9 NAR pairing', r => { r.runtime.modelFiles['yue2-realaudio-nar-v9-v1.0-F16-LoRA.gguf'].sha256 = 'e'.repeat(64); }],
  ['runtime patch', r => { delete r.runtime.patches['runtime-input-lifetime.patch']; }],
  ['silent CPU fallback request', r => { r.runtime.requestedDevices.flow = 'cpu'; }],
  ['failed flow', r => { r.runtime.stages.flow.exitCode = 1; }],
  ['missing latent sidecar', r => { delete r.artifacts.latent; }],
  ['wrong output frames', r => { r.output.sampleCount++; }],
  ['wrong token count', r => { r.tokens.count++; }],
  ['source container substitution', r => { r.source.sha256 = 'e'.repeat(64); }]
]) test(`receipt rejects ${name}`, async t => { const f = await fixture(t); change(f.receipt); await f.save(); await assert.rejects(verifyWaveformResult(f.job, f.result)); });
test('corrupt saved ID bytes are rejected even when metadata is unchanged', async t => { const f = await fixture(t); await writeFile(path.join(f.root, 'output/semantic.i32'), Buffer.alloc(100, 255)); await assert.rejects(verifyWaveformResult(f.job, f.result), /hash changed/); });
test('finite raw output is preserved without clipping and NaN is rejected', () => { const bytes = wav(2); bytes.writeFloatLE(1.5, 44); assert.equal(inspectWaveformWav(bytes).overFullscaleCount, 1); bytes.writeFloatLE(NaN, 48); assert.throws(() => inspectWaveformWav(bytes), /Non-finite/); });
test('artifact traversal and symlink escapes are rejected', async t => { const f = await fixture(t); await assert.rejects(readVerifiedWaveformArtifact(f.root, { path: '../other', sha256: 'a'.repeat(64), byteCount: 1 })); await symlink('/etc/hostname', path.join(f.root, 'output/escape')); await assert.rejects(readVerifiedWaveformArtifact(f.root, { path: 'output/escape', sha256: 'a'.repeat(64), byteCount: 1 }), /escapes/); });
test('verified artifacts become an actual Take with no ABC score and immutable source receipt', async t => {
  const f = await fixture(t), saved = [];
  const retained = await retainWaveformResult(f.job, f.result, { persistAsset: async input => { saved.push(input); return { asset: { id: stableUuid(sha256Hex(input.bytes)), sha256: sha256Hex(input.bytes), byteCount: input.bytes.length } }; } });
  assert.ok(saved.find(x => x.metadata.fileName === 'semantic.i32')); assert.ok(saved.find(x => x.metadata.fileName === 'noise.f32')); assert.equal(retained.receipt.serviceRoad.sourcePreserved, true);
  const storedAudio = saved.find(x => x.metadata.kind === 'waveform_reconstruction');
  assert.equal(storedAudio.metadata.role, 'generated_audio');
  assert.equal(exactDecodedAudioSampleCount(storedAudio.metadata, 48000), retained.measured.sampleCount);
  let imported;
  const output = await finalizeWaveformResult(f.job, retained, { getAsset: async () => ({ sha256: f.job.source.sha256 }), getSongAudioSource: async () => ({}), importCompletedGeneration: async input => { imported = input; return { generationId: input.generationId }; },
    getGenerationResult: async () => ({ generation: { id: imported.generationId, songId: f.job.songId, status: 'succeeded', requestHash: imported.requestHash }, takes: [{ id: imported.takes[0].takeId, audio: { id: retained.audioAssetId, sha256: retained.outputSha256, byteCount: retained.measured.byteCount }, receipt: { id: retained.receiptAssetId, sha256: retained.receiptSha256 }, score: null }] }) });
  assert.equal(imported.takes[0].scoreAssetId, null); assert.equal(imported.submittedAbcSha256, null); assert.equal(imported.renderer.backend, 'cuda'); assert.equal(output.contentType, 'audio/wav'); assert.equal(output.takeId, stableUuid(`waveform-take:${f.job.id}`)); assert.match(output.contentUrl, /^\/control\/v1\/assets\//);
  assert.equal(imported.takes[0].createdAtSource, 'source_completed');
  const schema = await readFile(new URL('../sql/001_initial.sql', import.meta.url), 'utf8');
  const allowed = schema.match(/CK_Takes_CreatedAtSource CHECK \(CreatedAtSource IN \(([^)]+)\)\)/)?.[1].match(/'[^']+'/g)?.map(x => x.slice(1, -1));
  assert.ok(allowed?.includes(imported.takes[0].createdAtSource), 'Take timestamp provenance must satisfy the existing SQL constraint without a migration');
});

// Independent adversarial review regressions.
test('independent: request byte mutation rejected', async t=>{const f=await fixture(t); const p=path.join(f.root,'request.json'); await writeFile(p,(await readFile(p)).toString()+' '); await assert.rejects(verifyWaveformResult(f.job,f.result), /request bytes/);});
test('independent: ledger source change rejected', async t=>{const f=await fixture(t); f.job.source={...f.job.source,sha256:'f'.repeat(64)}; await assert.rejects(verifyWaveformResult(f.job,f.result), /admitted original/);});
test('independent: actual canonical WAV mutation rejected', async t=>{const f=await fixture(t); const p=path.join(f.root,'input/source.wav'), b=await readFile(p); b.writeFloatLE(.5,44); await writeFile(p,b); await assert.rejects(verifyWaveformResult(f.job,f.result), /canonical WAV hash/);});
test('independent: metadata claiming CUDA cannot override actual CPU log', async t=>{const f=await fixture(t), stage=f.receipt.runtime.stages.flow, p=path.join(f.root,stage.logPath); const b=Buffer.from('[yue2] backend: CPU\n'); await writeFile(p,b); stage.logSha256=sha256Hex(b); await f.save(); await assert.rejects(verifyWaveformResult(f.job,f.result), /observed CUDA/);});
test('independent: partial tokenizer coverage rejected', async t=>{const f=await fixture(t), stage=f.receipt.runtime.stages.tokenize, p=path.join(f.root,stage.logPath); const b=Buffer.from('QUAL_AUDIO_COVERAGE_TOTAL original_samples=24000 covered_samples=12000 dropped_samples=12000 padded_samples=0\n'); await writeFile(p,b); stage.logSha256=sha256Hex(b); await f.save(); await assert.rejects(verifyWaveformResult(f.job,f.result), /complete selected waveform/);});
test('independent: asset persistence cannot substitute a new hash', async t=>{const f=await fixture(t); await assert.rejects(retainWaveformResult(f.job,f.result,{persistAsset:async x=>({asset:{id:stableUuid('bad'),sha256:'f'.repeat(64),byteCount:x.bytes.length}})}), /Saved engine artifact identity/);});
test('independent: import acknowledgement cannot substitute another generation', async t=>{const f=await fixture(t); const retained=await retainWaveformResult(f.job,f.result,{persistAsset:async x=>({asset:{id:stableUuid(sha256Hex(x.bytes)),sha256:sha256Hex(x.bytes),byteCount:x.bytes.length}})}); await assert.rejects(finalizeWaveformResult(f.job,retained,{getAsset:async()=>({sha256:f.job.source.sha256}),getSongAudioSource:async()=>({}),importCompletedGeneration:async()=>({generationId:stableUuid('wrong-generation')}),getGenerationResult:async()=>null}), /imported generation/);});
test('independent: unverified Take readback cannot mark complete', async t=>{const f=await fixture(t); const retained=await retainWaveformResult(f.job,f.result,{persistAsset:async x=>({asset:{id:stableUuid(sha256Hex(x.bytes)),sha256:sha256Hex(x.bytes),byteCount:x.bytes.length}})}); await assert.rejects(finalizeWaveformResult(f.job,retained,{getAsset:async()=>({sha256:f.job.source.sha256}),getSongAudioSource:async()=>({}),importCompletedGeneration:async x=>({generationId:x.generationId}),getGenerationResult:async()=>null}), /readback/);});
