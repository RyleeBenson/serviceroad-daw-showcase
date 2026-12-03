import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { wavMetadata } from './wav.mjs';

/** Decode renderer WAV bytes before they can be persisted as a Take. */
export async function inspectRenderedWav(bytes, { sampleRateClaim = 0, channelsClaim = 0 } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('Renderer WAV output is empty or malformed.');
  const header = wavMetadata(bytes);
  if (sampleRateClaim && sampleRateClaim !== header.sampleRateHz) throw new Error('Renderer sample_rate does not match its WAV header.');
  if (channelsClaim && channelsClaim !== header.channels) throw new Error('Renderer channels do not match its WAV header.');

  const directory = await mkdtemp(path.join(os.tmpdir(), 'service-road-rendered-audio-'));
  const pathname = path.join(directory, 'render.wav');
  try {
    await writeFile(pathname, bytes, { flag: 'wx', mode: 0o600 });
    const decoded = await probeAndAnalyzeAudio(pathname, { maxBins: 1 });
    if (decoded.sampleRateHz !== header.sampleRateHz || decoded.channels !== header.channels) {
      throw new Error('Decoded WAV format differs from its declared RIFF/WAVE metadata.');
    }
    if (!Number.isSafeInteger(decoded.sampleCount) || decoded.sampleCount < 1
        || !Number.isFinite(decoded.durationMs) || decoded.durationMs <= 0) {
      throw new Error('Renderer WAV did not decode to a valid sample count and duration.');
    }
    const oneSampleMs = 1000 / decoded.sampleRateHz;
    if (Math.abs(header.durationMs - decoded.durationMs) > oneSampleMs + 0.001) {
      throw new Error('Decoded WAV duration differs from its RIFF/WAVE frame metadata.');
    }
    return {
      sampleRateHz: decoded.sampleRateHz,
      channels: decoded.channels,
      sampleCount: decoded.sampleCount,
      durationMs: decoded.durationMs,
      headerDurationMs: header.durationMs,
      decoder: 'ffmpeg',
      decoderVersion: decoded.ffmpegVersion
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
