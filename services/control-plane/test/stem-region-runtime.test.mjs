import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateStemSourceRegion } from '../src/stem-region.mjs';
import { createStemJobs } from '../src/stem-jobs.mjs';
import { separateLocalStems, runStemTool, STEM_NAMES } from '../src/stem-runtime.mjs';
import { wavMetadata } from '../src/wav.mjs';

// This file runs actual synthetic FFmpeg work. Isolate only its process's lock
// from parallel test files (notably their deliberate 30 ms timeout fixture).
const capacityDirectory = await mkdtemp(path.join(tmpdir(), 'sr-stem-region-capacity-'));
process.env.CONTROL_LOCAL_AUDIO_CAPACITY_DIRECTORY = capacityDirectory;
after(() => rm(capacityDirectory, { recursive: true, force: true }));

const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const region = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
const input = { songId, sourceAssetId, sourceSha256: 'a'.repeat(64), idempotencyKey: 'range-stem-test-key' };
async function root(t) { const dir = await mkdtemp(path.join(tmpdir(), 'sr-stem-region-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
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
async function fixture(t, { seconds = 2, rate = 48000, sample } = {}) {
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
    for (const name of STEM_NAMES) await writeFile(path.join(args[args.indexOf('--out-dir') + 1], `${name}.wav`),
      wav(frames, 44100, 2, true, (i, channel) => data.readInt16LE(i * 4 + channel * 2) / 32768 / 4));
    return { stdout: '', stderr: 'Synthetic quarter-signal outputs, not HTDemucs inference.' };
  };
  return { args: { inputPath, workDir: path.join(dir, 'work'), sourceSha256: sha256Hex(bytes), configPath },
    deps: { run, capability: async () => ({ available: true, runtime: { synthetic: true } }) }, calls, nativeCalls: () => nativeCalls };
}

test('region validator rejects malformed, fractional, reversed and mismatched decoded coordinates', () => {
  assert.equal(validateStemSourceRegion(undefined), undefined);
  assert.deepEqual(validateStemSourceRegion(region, { sampleCount: 11356800, sampleRateHz: 48000 }), region);
  for (const value of [null, {}, [], { ...region, extra: true }, { ...region, startSample: -1 }, { ...region, startSample: 0.5 }, { ...region, endSample: region.startSample }, { ...region, sampleRateHz: '48000' }]) {
    assert.throws(() => validateStemSourceRegion(value), error => error.code === 'invalid_stem_source_region');
  }
  for (const source of [{ sampleCount: 100, sampleRateHz: 48000 }, { sampleCount: 11356800, sampleRateHz: 44100 }]) {
    assert.throws(() => validateStemSourceRegion(region, source), error => error.code === 'stem_source_region_out_of_bounds');
  }
});

test('legacy spool identity is byte-identical and explicit range is immutable across restart', async t => {
  const dir = await root(t); let calls = 0;
  const service = createStemJobs({ root: dir, capability: async () => ({ available: true }), perform: async ({ job }) => { calls++; return { stems: [], receipt: { sourceRegion: job.sourceRegion } }; } });
  const whole = await service.start(input); await service.wait(whole.job.id);
  const saved = JSON.parse(await readFile(path.join(dir, whole.job.id, 'job.json')));
  assert.equal(saved.requestIdentity, stableJson({ songId, sourceAssetId, sourceSha256: input.sourceSha256 }));
  assert.equal(Object.hasOwn(saved, 'sourceRegion'), false);
  await assert.rejects(() => service.start({ ...input, sourceRegion: region }), error => error.code === 'idempotency_conflict');
  const ranged = { ...input, idempotencyKey: 'explicit-region-stem-key', sourceRegion: region };
  const accepted = await service.start(ranged); await service.wait(accepted.job.id);
  assert.deepEqual((await service.get(songId, accepted.job.id)).sourceRegion, region);
  const reopened = createStemJobs({ root: dir, capability: async () => assert.fail('replay must not probe runtime'), perform: async () => assert.fail('replay must not infer') });
  assert.equal((await reopened.start(ranged)).reused, true);
  assert.equal(calls, 2);
  await assert.rejects(() => reopened.start({ ...ranged, sourceRegion: { ...region, endSample: region.endSample + 1 } }), error => error.code === 'idempotency_conflict');
  await assert.rejects(() => reopened.start({ ...ranged, sourceRegion: undefined }), error => error.code === 'idempotency_conflict');
});

test('synthetic 236.6 s parent: exactly 50–65 s is cropped before unchanged native call, with original hash and zero mapping', async t => {
  const f = await fixture(t, { seconds: 236.6, sample: frame => frame >= region.startSample && frame < region.endSample ? 0.5 : 0.125 });
  const before = await readFile(f.args.inputPath);
  const result = await separateLocalStems({ ...f.args, sourceRegion: region }, f.deps);
  assert.equal(f.nativeCalls(), 1);
  assert.equal(sha256Hex(await readFile(f.args.inputPath)), sha256Hex(before));
  const crop = await readFile(path.join(f.args.workDir, 'source-region.wav'));
  assert.equal(wavMetadata(crop).sampleRateHz, 48000);
  assert.equal(pcmData(crop).length / 4, 720000);
  assert.equal(pcmData(crop).readFloatLE(0), 0.5);
  assert.equal(pcmData(crop).readFloatLE(pcmData(crop).length - 4), 0.5);
  const normalized = await readFile(path.join(f.args.workDir, 'input-44100.wav'));
  assert.equal(pcmData(normalized).length / 4, 661500);
  const { receipt } = result;
  assert.equal(receipt.sourceSha256, f.args.sourceSha256);
  assert.deepEqual(receipt.sourceRegion, region);
  assert.deepEqual(receipt.separationManifest.sourceRegion, region);
  assert.deepEqual(receipt.separationManifest.alignment.originalSourceRegion, region);
  assert.equal(receipt.separationManifest.alignment.destinationStartFrame, 0);
  assert.equal(receipt.processing.regionEvidence.sampleCount, 720000);
  assert.equal(receipt.separationManifest.reconstruction.frames, 661500);
  assert.equal(receipt.separationManifest.reconstruction.reference, 'actual_normalized_pcm16_source_region');
  assert.equal(receipt.separationManifest.reconstruction.rmsError, 0);
  assert.equal(receipt.separationManifest.reconstruction.acceptedMusically, false);
  assert.deepEqual(result.stems.map(stem => stem.name), STEM_NAMES);
  for (const stem of result.stems) { assert.equal(stem.sampleCount, 661500); assert.deepEqual(stem.sourceRegion, region); }
  const cropCall = f.calls.find(call => call.args.includes('-af'));
  assert.equal(cropCall.args[cropCall.args.indexOf('-af') + 1], 'atrim=start_sample=2400000:end_sample=3120000,asetpts=PTS-STARTPTS');
  assert.equal(f.calls.some(call => call.args.includes('-ss')), false);
});

test('no-range native path keeps whole source and legacy receipt shape', async t => {
  const f = await fixture(t);
  const result = await separateLocalStems(f.args, f.deps);
  assert.equal(f.nativeCalls(), 1);
  assert.equal(result.stems[0].sampleCount, 88200);
  assert.equal(Object.hasOwn(result.receipt, 'sourceRegion'), false);
  assert.equal(Object.hasOwn(result.receipt.separationManifest, 'sourceRegion'), false);
  assert.equal(Object.hasOwn(result.receipt.processing, 'regionEvidence'), false);
  assert.equal(result.receipt.separationManifest.alignment.policy, 'shared_normalized_source_frame_zero');
  assert.equal(f.calls.some(call => call.args.includes('-af')), false);
});

test('wrong original hash and absent hash fail before any decode/crop/native command', async t => {
  for (const sourceSha256 of ['f'.repeat(64), undefined]) {
    const f = await fixture(t);
    await assert.rejects(() => separateLocalStems({ ...f.args, sourceSha256, sourceRegion: { startSample: 0, endSample: 48000, sampleRateHz: 48000 } }, f.deps),
      error => ['stem_source_hash_mismatch', 'invalid_source_hash'].includes(error.code));
    assert.equal(f.calls.length, 0);
  }
});

test('mismatched source clock and truncated original crop never fall back to whole native inference', async t => {
  for (const sourceRegion of [{ startSample: 0, endSample: 44100, sampleRateHz: 44100 }, { startSample: 48000, endSample: 144000, sampleRateHz: 48000 }]) {
    const f = await fixture(t);
    await assert.rejects(() => separateLocalStems({ ...f.args, sourceRegion }, f.deps), error => error.code === 'stem_source_region_out_of_bounds');
    assert.equal(f.nativeCalls(), 0);
  }
});
