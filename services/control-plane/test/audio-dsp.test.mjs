import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { probeAndAnalyzeAudio, renderFlipSet } from '../src/audio-dsp.mjs';

const sampleRateHz = 48_000;
const channels = 2;
const sampleCount = sampleRateHz;

function makeFixtureWav() {
  const bytesPerSample = 2;
  const dataBytes = sampleCount * channels * bytesPerSample;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRateHz, 24);
  wav.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  wav.writeUInt16LE(channels * bytesPerSample, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);

  for (let frame = 0; frame < sampleCount; frame += 1) {
    const left = Math.round(Math.sin(2 * Math.PI * 220 * frame / sampleRateHz) * 21_000);
    const right = Math.round(Math.sin(2 * Math.PI * 331 * frame / sampleRateHz) * 17_000);
    const offset = 44 + frame * channels * bytesPerSample;
    wav.writeInt16LE(left, offset);
    wav.writeInt16LE(right, offset + bytesPerSample);
  }
  return wav;
}

async function sha256(filename) {
  return createHash('sha256').update(await readFile(filename)).digest('hex');
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'service-road-audio-dsp-'));
  const sourcePath = path.join(root, 'fixture.wav');
  await writeFile(sourcePath, makeFixtureWav(), { mode: 0o600 });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, sourcePath };
}

test('probeAndAnalyzeAudio reports decoded frames and bounded per-channel geometric peaks', async t => {
  const { sourcePath } = await fixture(t);
  const result = await probeAndAnalyzeAudio(sourcePath, { maxBins: 64 });

  assert.equal(result.sampleRateHz, sampleRateHz);
  assert.equal(result.channels, channels);
  assert.equal(result.sampleCount, sampleCount);
  assert.equal(result.durationMs, 1000);
  assert.match(result.ffmpegVersion, /ffmpeg version/i);
  assert.ok(result.waveformLevels.length > 1);

  let expectedWidth = result.waveformLevels[0].samplesPerBin;
  for (const level of result.waveformLevels) {
    assert.equal(level.samplesPerBin, expectedWidth);
    const binCount = Math.ceil(result.sampleCount / level.samplesPerBin);
    assert.ok(binCount <= 64);
    assert.equal(level.minMax.length, binCount * channels * 2);
    for (let index = 0; index < level.minMax.length; index += 2) {
      assert.ok(Number.isFinite(level.minMax[index]));
      assert.ok(Number.isFinite(level.minMax[index + 1]));
      assert.ok(level.minMax[index] <= level.minMax[index + 1]);
    }
    expectedWidth *= 2;
  }
});

test('renderFlipSet preserves exact A/C frame duration and repeats deterministic WAV outputs', async t => {
  const { root, sourcePath } = await fixture(t);
  const startSample = 1201;
  const endSample = 47_123;
  const regionDurationMs = (endSample - startSample) * 1000 / sampleRateHz;
  const firstDirectory = path.join(root, 'first');
  const secondDirectory = path.join(root, 'second');
  await mkdir(firstDirectory);
  await mkdir(secondDirectory);

  const first = await renderFlipSet({ sourcePath, startSample, endSample, sampleRateHz, outputDirectory: firstDirectory });
  const second = await renderFlipSet({ sourcePath, startSample, endSample, sampleRateHz, outputDirectory: secondDirectory });
  assert.deepEqual(first.map(output => output.slot), ['A', 'B', 'C']);
  assert.deepEqual(second.map(output => output.slot), ['A', 'B', 'C']);

  const hashes = [];
  for (let index = 0; index < first.length; index += 1) {
    const output = first[index];
    assert.equal(output.contentType, 'audio/wav');
    assert.equal(output.recipe.algorithmVersion, 'service-road-local-flips-v1');
    assert.equal(output.recipe.sourceRange.startSample, startSample);
    assert.equal(output.recipe.sourceRange.endSample, endSample);
    assert.match(output.recipe.ffmpegVersion, /ffmpeg version/i);
    assert.ok(output.recipe.filterGraph.includes(`start_sample=${startSample}:end_sample=${endSample}`));
    const durationToleranceMs = output.slot === 'B' ? 20 : 0.001;
    assert.ok(
      Math.abs(output.durationMs - regionDurationMs) < durationToleranceMs,
      `${output.slot} duration ${output.durationMs}ms should match the ${regionDurationMs}ms sample range`
    );

    const firstHash = await sha256(output.path);
    const secondHash = await sha256(second[index].path);
    assert.equal(firstHash, secondHash, `${output.slot} output should be byte-stable for the same inputs`);
    hashes.push(firstHash);
  }
  assert.equal(new Set(hashes).size, 3, 'the A/B/C recipes should produce distinct audio artifacts');
  assert.equal(first[0].recipe.operation, 'mild_chop_resequence');
  assert.equal(first[1].recipe.operation, 'pitch_up_with_tempo_compensation');
  assert.equal(first[2].recipe.operation, 'reverse_fragment_resequence');
});

test('renderFlipSet rejects ranges outside the decoded source before writing candidates', async t => {
  const { root, sourcePath } = await fixture(t);
  await assert.rejects(
    renderFlipSet({
      sourcePath,
      startSample: sampleCount - 100,
      endSample: sampleCount + 1,
      sampleRateHz,
      outputDirectory: path.join(root, 'invalid')
    }),
    /exceeds the decoded source frame count/
  );
});
