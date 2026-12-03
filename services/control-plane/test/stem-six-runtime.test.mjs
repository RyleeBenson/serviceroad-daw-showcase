import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateStemSourceRegion } from '../src/stem-region.mjs';
import { createStemJobs } from '../src/stem-jobs.mjs';
import { stemCapability, stemCapabilities, separateLocalStems, runStemTool } from '../src/stem-runtime.mjs';
import { STEM_SIX_MODEL, STEM_NAMES, stemModelSpec, normalizeStemModelName, exactStemNames } from '../src/stem-models.mjs';
import { wavMetadata } from '../src/wav.mjs';

// This file runs actual synthetic FFmpeg work. Isolate only its process's lock
// from parallel test files (notably their deliberate 30 ms timeout fixture).
const capacityDirectory = await mkdtemp(path.join(tmpdir(), 'sr-stem-six-capacity-'));
process.env.CONTROL_LOCAL_AUDIO_CAPACITY_DIRECTORY = capacityDirectory;
after(() => rm(capacityDirectory, { recursive: true, force: true }));

const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const region = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
const input = { songId, sourceAssetId, sourceSha256: 'a'.repeat(64), idempotencyKey: 'range-stem-test-key' };
async function root(t) { const dir = await mkdtemp(path.join(tmpdir(), 'sr-stem-six-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
function wav(frames, rate, channels, float, sample = () => 0.25) {
  const width = float ? 4 : 2, bytes = Buffer.alloc(44 + frames * channels * width);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(float ? 3 : 1, 20); bytes.writeUInt16LE(channels, 22); bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * width, 28); bytes.writeUInt16LE(channels * width, 32); bytes.writeUInt16LE(width * 8, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < frames * channels; i++) {
    const value = sample(Math.floor(i / channels), i % channels);
    if (float) bytes.writeFloatLE(value, 44 + i * width); else bytes.writeInt16LE(Math.round(value * 32768), 44 + i * width);
  }
  return bytes;
}
function pcmData(bytes) {
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    if (bytes.toString('ascii', offset, offset + 4) === 'data') return bytes.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size & 1);
  }
  throw new Error('No PCM data');
}
async function fixture(t, { seconds = 2, rate = 48000, sample, names = stemModelSpec('htdemucs_6s').names, frameDelta = 0, nonfinite = false } = {}) {
  const dir = await root(t), inputPath = path.join(dir, 'original.wav'), configPath = path.join(dir, 'runtime.json');
  const bytes = wav(Math.round(seconds * rate), rate, 1, false, sample);
  await writeFile(inputPath, bytes);
  const runtime = { ffmpegPath: '/usr/bin/ffmpeg', ffprobePath: '/usr/bin/ffprobe', cliPath: '/synthetic/no-native-executable', modelPath: '/synthetic/no-model', backend: 'cpu' };
  await writeFile(configPath, JSON.stringify(runtime));
  let nativeCalls = 0; const calls = [];
  const run = async (binary, args, options) => {
    calls.push({ binary, args });
    if (binary !== runtime.cliPath) return runStemTool(binary, args, options);
    nativeCalls++;
    const normalized = await readFile(args[args.indexOf('--audio') + 1]), data = pcmData(normalized);
    const frames = data.length / 4;
    for (const name of names) await writeFile(path.join(args[args.indexOf('--out-dir') + 1], `${name}.wav`),
      wav(frames + frameDelta, 44100, 2, true, (i, channel) => nonfinite && name === 'guitar' ? NaN : data.readInt16LE(i * 4 + channel * 2) / 32768 / 6));
    return { stdout: '', stderr: 'Synthetic sixth-signal outputs, not HTDemucs inference.' };
  };
  return { args: { modelName: 'htdemucs_6s', inputPath, workDir: path.join(dir, 'work'), sourceSha256: sha256Hex(bytes), configPath },
    deps: { run, capability: async () => ({ available: true, runtime: { synthetic: true } }) }, calls, nativeCalls: () => nativeCalls };
}

test('six runtime gate is explicit, legacy default stays four, unsupported model cannot select arbitrary targets', async () => {
  assert.equal(normalizeStemModelName('htdemucs'), undefined);
  assert.equal(exactStemNames(stemModelSpec('htdemucs_6s').names.map(name => [name]), 'htdemucs_6s'), false);
  for (const value of [null, 'guitar', 'htdemucs_6stems', '', {}, ['htdemucs_6s']]) assert.throws(() => normalizeStemModelName(value), error => error.code === 'invalid_stem_model');
  const disabled = await stemCapability({ modelName: 'htdemucs_6s', sixEnabled: false, configPath: '/absent/not-read.json' });
  assert.equal(disabled.available, false); assert.equal(disabled.state, 'disabled'); assert.deepEqual(disabled.stemNames, stemModelSpec('htdemucs_6s').names);
  const missing = await stemCapability({ modelName: 'htdemucs_6s', sixEnabled: true, configPath: '/absent/not-read.json' });
  assert.equal(missing.state, 'unavailable'); assert.equal(missing.model.sha256, STEM_SIX_MODEL.sha256);
  const variants = await stemCapabilities();
  assert.deepEqual(variants.stemNames, STEM_NAMES);
  assert.deepEqual(variants.variants.map(item => item.modelName), ['htdemucs', 'htdemucs_6s', 'bs_roformer_sw']);
  assert.equal(variants.variants[2].execution, 'remote_t4'); assert.equal(variants.variants[2].available, false);
});

test('unqualified or wrong model/source descriptors never claim six readiness', async t => {
  const dir = await root(t), configPath = path.join(dir, 'runtime-six.json');
  for (const runtime of [
    { qualification: { syntheticOnly: true, allFourStemsValid: true } },
    { modelName: 'htdemucs', qualification: { state: 'packaged_provisional', policy: 'serviceroad-stem-provisional-v1' } },
    { modelName: 'htdemucs_6s', model: { ...STEM_SIX_MODEL, sha256: 'a'.repeat(64) }, qualification: { state: 'packaged_provisional', policy: 'serviceroad-stem-variants-provisional-v2' } }
  ]) {
    await writeFile(configPath, JSON.stringify(runtime));
    const capability = await stemCapability({ modelName: 'htdemucs_6s', sixEnabled: true, configPath });
    assert.equal(capability.available, false); assert.equal(capability.state, 'unavailable');
  }
});

test('six exact excerpt uses canonical native family and sums all six without relabeling other', async t => {
  const f = await fixture(t, { sample: () => 0.375 });
  const sourceRegion = { startSample: 24000, endSample: 72000, sampleRateHz: 48000 };
  const result = await separateLocalStems({ ...f.args, sourceRegion }, f.deps);
  assert.equal(f.nativeCalls(), 1);
  const native = f.calls.find(call => call.binary === '/synthetic/no-native-executable');
  assert.equal(native.args[native.args.indexOf('--family') + 1], 'htdemucs_6stems');
  assert.deepEqual(result.stems.map(stem => stem.name), stemModelSpec('htdemucs_6s').names);
  assert.equal(result.receipt.family, 'htdemucs_6stems'); assert.equal(result.receipt.modelName, 'htdemucs_6s');
  assert.deepEqual(result.receipt.model, STEM_SIX_MODEL);
  assert.deepEqual(result.receipt.sourceRegion, sourceRegion);
  assert.equal(result.receipt.separationManifest.alignment.destinationStartFrame, 0);
  const reconstruction = result.receipt.separationManifest.reconstruction;
  assert.equal(reconstruction.frames, 44100); assert.equal(reconstruction.rmsError, 0);
  assert.equal(reconstruction.sumPolicy, 'unity_sum_all_six_no_normalization');
  assert.equal(reconstruction.acceptedMusically, false);
  assert.ok(f.calls.some(call => call.args.some(value => value.includes('amix=inputs=6:normalize=0'))));
});

test('six whole source is explicit and exact; missing, extra, short or nonfinite estimates cannot complete', async t => {
  const f = await fixture(t); const result = await separateLocalStems(f.args, f.deps);
  assert.equal(result.stems.length, 6); assert.equal(result.stems[0].sampleCount, 88200);
  assert.equal(Object.hasOwn(result.receipt, 'sourceRegion'), false);
  const names = stemModelSpec('htdemucs_6s').names;
  for (const [label, config] of [['missing', { names: names.slice(0, 5) }], ['extra', { names: [...names, 'strings'] }], ['short', { frameDelta: -1 }], ['nonfinite', { nonfinite: true }]]) {
    await t.test(label, async t => {
      const invalid = await fixture(t, config);
      await assert.rejects(() => separateLocalStems(invalid.args, invalid.deps), error => {
        assert.equal(error.partialEvidence.completed, false); assert.equal(error.partialEvidence.modelName, 'htdemucs_6s');
        return label === 'nonfinite' ? /non-finite/.test(error.message) : error.code === 'stem_output_invalid';
      });
      assert.equal(invalid.nativeCalls(), 1);
    });
  }
});

test('six spool model identity conflicts with same-key four, survives restart and probes only selected capability', async t => {
  const dir = await root(t); let calls = 0; const probes = [];
  const service = createStemJobs({ root: dir, capability: async query => { probes.push(query); return { available: true }; }, perform: async () => { calls++; return { stems: [], receipt: {} }; } });
  const four = await service.start(input); await service.wait(four.job.id);
  const saved = JSON.parse(await readFile(path.join(dir, four.job.id, 'job.json')));
  assert.equal(saved.requestIdentity, stableJson({ songId, sourceAssetId, sourceSha256: input.sourceSha256 }));
  await assert.rejects(() => service.start({ ...input, modelName: 'htdemucs_6s' }), error => error.code === 'idempotency_conflict');
  const request = { ...input, idempotencyKey: 'six-distinct-spool-key', modelName: 'htdemucs_6s', sourceRegion: region };
  const six = await service.start(request); await service.wait(six.job.id);
  assert.equal(six.job.modelName, 'htdemucs_6s'); assert.deepEqual(probes, [undefined, { modelName: 'htdemucs_6s' }]);
  const reopened = createStemJobs({ root: dir, capability: async () => assert.fail('replay must not probe'), perform: async () => assert.fail('replay must not infer') });
  assert.equal((await reopened.start(request)).reused, true); assert.equal(calls, 2);
  await assert.rejects(() => reopened.start({ ...request, modelName: undefined }), error => error.code === 'idempotency_conflict');
});
