import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectRenderedWav } from '../src/rendered-audio.mjs';

function pcm16Wav({ sampleRateHz = 48_000, channels = 2, sampleCount = 4096 } = {}) {
  const bytesPerSample = 2;
  const dataBytes = sampleCount * channels * bytesPerSample;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(36 + dataBytes, 4);
  bytes.write('WAVE', 8, 'ascii');
  bytes.write('fmt ', 12, 'ascii');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRateHz, 24);
  bytes.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  bytes.writeUInt16LE(channels * bytesPerSample, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36, 'ascii');
  bytes.writeUInt32LE(dataBytes, 40);
  for (let frame = 0; frame < sampleCount; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      bytes.writeInt16LE(Math.round(Math.sin(frame / (9 + channel)) * 20_000), 44 + (frame * channels + channel) * bytesPerSample);
    }
  }
  return bytes;
}

test('renderer audio is fully decoded and reports exact sample count before persistence', async () => {
  const sampleCount = 4096;
  const result = await inspectRenderedWav(pcm16Wav({ sampleCount }), { sampleRateClaim: 48_000, channelsClaim: 2 });
  assert.equal(result.sampleRateHz, 48_000);
  assert.equal(result.channels, 2);
  assert.equal(result.sampleCount, sampleCount);
  assert.equal(result.durationMs, Number((sampleCount * 1000 / 48_000).toFixed(3)));
  assert.equal(result.headerDurationMs, result.durationMs);
  assert.equal(result.decoder, 'ffmpeg');
  assert.match(result.decoderVersion, /ffmpeg version/i);
});

test('renderer audio rejects truncated WAV data and format claims before persistence', async () => {
  const bytes = pcm16Wav();
  await assert.rejects(inspectRenderedWav(bytes.subarray(0, bytes.length - 8)), /chunk exceeds the artifact length/);
  await assert.rejects(inspectRenderedWav(bytes, { sampleRateClaim: 44_100 }), /sample_rate does not match its WAV header/);
  await assert.rejects(inspectRenderedWav(bytes, { channelsClaim: 1 }), /channels do not match its WAV header/);
});
