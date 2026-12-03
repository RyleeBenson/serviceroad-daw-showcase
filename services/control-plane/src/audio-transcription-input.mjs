import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { musicReferenceAudioTranscriptionIdentity } from './music-reference-transcription.mjs';
import { HttpError } from './domain.mjs';
import { WHOLE_SOURCE_TRANSCRIPTION_POLICY, AUTHOR_MULTIWINDOW_MAX_SECONDS } from './audio-transcription-policy.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const inputFormats = 'wav,mp3,mov,ogg,flac,aac,aiff,matroska,webm';
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
// The whole saved file is read before the selection is cropped, so the byte bound must fit
// separator outputs: a full song stem is float32 stereo (236.6 s = 79.6 MiB). 128 MiB matches
// the route's own original-read cap (about 6 minutes of stem); only the crop is sent on.
const defaults = { maxSourceBytes: 128 * 1024 ** 2, maxDecodedBytes: 256 * 1024 ** 2, maxPreparedBytes: 32 * 1024 ** 2, maxDurationSeconds: 300, timeoutMs: 120000 };
function run(binary, args, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const command = localAudioCommand(binary, args, { timeoutMs });
    const child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let size = 0; let failure; let stderr = '';
    const stop = message => { failure ||= new Error(message); child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop('Transcription input tool timeout.'), timeoutMs);
    child.stdout.on('data', bytes => { size += bytes.length; if (size > maxBytes) stop('Transcription decoded/output byte limit exceeded.'); else chunks.push(bytes); });
    child.stderr.on('data', bytes => { stderr = (stderr + bytes.toString()).slice(0, 4096); });
    child.on('error', error => { failure = error; });
    child.on('close', code => { clearTimeout(timer); if (failure || code !== 0) reject(failure || localAudioExitError(code, { binary, diagnostic: stderr }) || new Error(`Transcription input tool failed (${code}): ${stderr}`)); else resolve(Buffer.concat(chunks)); });
  });
}
function wav(pcm, sampleRate, channels, float = false) {
  const bytes = Buffer.alloc(44 + pcm.length); const width = float ? 4 : 2;
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(float ? 3 : 1, 20); bytes.writeUInt16LE(channels, 22); bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * channels * width, 28); bytes.writeUInt16LE(channels * width, 32); bytes.writeUInt16LE(width * 8, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(pcm.length, 40); pcm.copy(bytes, 44); return bytes;
}
export function validateAudioTranscriptionDuration({ selection, sourceSha256, sourcePreparationPolicy }, maximumSeconds) {
  if (sourcePreparationPolicy != null && sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY) throw new TypeError('Unknown source preparation policy.');
  if (!Number.isSafeInteger(maximumSeconds) || maximumSeconds < 1 || maximumSeconds > (sourcePreparationPolicy === WHOLE_SOURCE_TRANSCRIPTION_POLICY ? AUTHOR_MULTIWINDOW_MAX_SECONDS : 300)) throw new TypeError('Invalid transcription duration policy.');
  const duration = Number(BigInt(selection.endSample) - BigInt(selection.startSample)) / selection.sampleRateHz;
  if (duration > maximumSeconds || duration * 24000 <= 2048) {
    const error = new HttpError(422, 'transcription_source_duration_unsupported',
      `The exact selected audio is ${duration.toFixed(6)} seconds; source understanding currently supports more than ${(2048 / 24000).toFixed(6)} and at most ${maximumSeconds} seconds. The original recording is unchanged and transcription was not started.`);
    error.details = { predispatch: true, stage: 'input_duration_validation', sourceSha256: sourceSha256,
      selection: selection, selectedSeconds: duration, maximumSeconds: maximumSeconds, minimumExclusivePreparedSamples: 2048 };
    throw error;
  }
  return duration;
}
/** Trusted worker only: never accepts a client path, URL, or client-declared decode as proof. */
export async function prepareAudioTranscriptionInput({ snapshot, originalBytes, decodedSource, sourcePreparationPolicy, limits = {}, ffmpegBinary = process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg', ffprobeBinary = process.env.SERVICE_ROAD_FFPROBE || 'ffprobe' }) {
  const bounds = { ...defaults, ...limits };
  for (const [key, value] of Object.entries(bounds)) if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`Invalid input limit ${key}.`);
  if (!Buffer.isBuffer(originalBytes) || originalBytes.length > bounds.maxSourceBytes) throw new Error('Source audio byte limit exceeded or missing bytes.');
  const identity = musicReferenceAudioTranscriptionIdentity({ snapshot, originalBytes, decodedSource });
  validateAudioTranscriptionDuration({ selection: identity.selection, sourceSha256: sha256(originalBytes), sourcePreparationPolicy }, bounds.maxDurationSeconds);
  const dir = await mkdtemp(join(tmpdir(), 'service-road-transcription-'));
  try {
    const sourcePath = join(dir, 'source'); await writeFile(sourcePath, originalBytes, { mode: 0o600 });
    const probe = JSON.parse((await run(ffprobeBinary, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', inputFormats, '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'json', sourcePath], 65536, bounds.timeoutMs)).toString('utf8'));
    const stream = probe.streams?.[0]; const rate = Number(stream?.sample_rate); const channels = Number(stream?.channels);
    if (!Number.isSafeInteger(channels) || channels < 1 || channels > 8 || rate !== decodedSource.sampleRateHz || (decodedSource.channels !== undefined && channels !== decodedSource.channels)) throw new Error('Trusted decoded metadata does not match the actual audio stream.');
    const pcm = await run(ffmpegBinary, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', inputFormats, '-i', sourcePath, '-map', '0:a:0', '-vn', '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1'], bounds.maxDecodedBytes, bounds.timeoutMs);
    const frameBytes = channels * 4; const sampleCount = pcm.length / frameBytes;
    if (!Number.isSafeInteger(sampleCount) || BigInt(sampleCount) !== BigInt(decodedSource.sampleCount)) throw new Error('Trusted decoded sample count does not match actual decoded frames.');
    const crop = Buffer.from(pcm.subarray(Number(identity.selection.startSample) * frameBytes, Number(identity.selection.endSample) * frameBytes));
    // No denoising, gain normalization, tempo or pitch change. Equal coefficients include every channel.
    const cropWavBytes = wav(crop, rate, channels, true); const cropPath = join(dir, 'crop.wav'); await writeFile(cropPath, cropWavBytes, { mode: 0o600 });
    const monoPolicy = `pan=mono|c0=${Array.from({ length: channels }, (_, index) => `${1 / channels}*c${index}`).join('+')}`;
    const preparedPcm = await run(ffmpegBinary, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', cropPath, '-af', `${monoPolicy},aresample=24000`, '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'], bounds.maxPreparedBytes - 44, bounds.timeoutMs);
    if (preparedPcm.length % 2 || preparedPcm.length / 2 <= 2048) throw new Error('Prepared audio is incomplete or too short.');
    const wavBytes = wav(preparedPcm, 24000, 1);
    const version = (await run(ffmpegBinary, ['-version'], 65536, bounds.timeoutMs)).toString('utf8').split('\n')[0];
    return { wavBytes, cropWavBytes, receipt: freeze({
      schemaVersion: 1, ...identity, ...(sourcePreparationPolicy ? { sourcePreparationPolicy } : {}), decodedEvidence: { sampleRateHz: rate, channels, sampleCount: String(sampleCount), pcmFormat: 'f32le', decodedPcmSha256: sha256(pcm) },
      sourceCrop: { sha256: sha256(cropWavBytes), pcmSha256: sha256(crop), bytes: cropWavBytes.length, sampleRateHz: rate, channels, sampleCount: String(crop.length / frameBytes), format: 'wav-f32le' },
      prepared: { sha256: sha256(wavBytes), bytes: wavBytes.length, contentType: 'audio/wav', sampleRateHz: 24000, channels: 1, sampleCount: String(preparedPcm.length / 2), format: 'wav-pcm-s16le' },
      transformations: [{ operation: 'exact-decoded-frame-crop', ...identity.selection }, { operation: 'equal-weight-all-channel-mono', coefficients: Array(channels).fill(1 / channels), filter: monoPolicy }, { operation: 'resample', fromHz: rate, toHz: 24000 }, { operation: 'quantize', from: 'float32', to: 'signed-pcm16' }],
      tool: { version }, timeOrigin: 'relative-to-exact-source-selection', originalPreserved: true,
      losses: ['Channel separation is lost by equal-weight mono mixing; anti-phase content may cancel.', 'Resampling and PCM16 quantization may discard detail.']
    }) };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
