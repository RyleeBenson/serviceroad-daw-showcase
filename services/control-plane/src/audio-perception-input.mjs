import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMusicReferenceSnapshot } from './music-reference.mjs';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';

const defaults = { maxSourceBytes: 64 * 1024 ** 2, maxDecodedBytes: 256 * 1024 ** 2, maxPreparedBytes: 32 * 1024 ** 2, maxDurationSeconds: 120, timeoutMs: 120000 };
const formats = 'wav,mp3,mov,ogg,flac,aac,aiff,matroska,webm';
const hash = value => sha256Hex(stableJson(value));
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function run(binary, args, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const command = localAudioCommand(binary, args, { timeoutMs });
    const child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = []; let size = 0; let failure;
    const stop = message => { failure ||= new Error(message); child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop('Audio perception preparation timed out.'), timeoutMs);
    child.stdout.on('data', bytes => { size += bytes.length; if (size > maxBytes) stop('Audio perception preparation exceeded its byte limit.'); else chunks.push(bytes); });
    // Do not reflect untrusted media metadata, filenames or codec diagnostics into model context.
    child.stderr.resume(); child.on('error', error => { failure = error; });
    child.on('close', code => { clearTimeout(timer); if (failure || code !== 0) reject(failure || localAudioExitError(code, { binary }) || new Error('Audio perception preparation tool failed.')); else resolve(Buffer.concat(chunks)); });
  });
}
function wav(pcm, rate, channels, width, format) {
  const bytes = Buffer.alloc(44 + pcm.length);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(format, 20); bytes.writeUInt16LE(channels, 22); bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * width, 28); bytes.writeUInt16LE(channels * width, 32); bytes.writeUInt16LE(width * 8, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(pcm.length, 40); pcm.copy(bytes, 44); return bytes;
}
export function normalizeAudioPerceptionSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') throw new TypeError('A source snapshot is required.');
  return { ...snapshot,
    sourceAsset: snapshot.sourceAsset ?? { songId: snapshot.songId, assetId: snapshot.assetId, sha256: snapshot.sha256, contentType: snapshot.contentType, ...(snapshot.fileName ? { fileName: snapshot.fileName } : {}) },
    selection: snapshot.selection ?? { startSample: String(snapshot.startSample), endSample: String(snapshot.endSample), sampleRateHz: snapshot.sampleRateHz }
  };
}
/** Trusted local worker preparation. No URL, client decode metadata, or model-reported timing is accepted as source proof. */
export async function prepareAudioPerceptionInput({ snapshot, bytes, sourceReferenceId = snapshot?.id }, deps = {}) {
  snapshot = normalizeAudioPerceptionSnapshot(snapshot);
  const bounds = { ...defaults, ...deps.limits };
  for (const [key, value] of Object.entries(bounds)) if (!Number.isSafeInteger(value) || value < 1 || !(key in defaults)) throw new TypeError(`Invalid audio perception limit ${key}.`);
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > bounds.maxSourceBytes) throw new TypeError('Missing original audio bytes or source byte limit exceeded.');
  const original = Buffer.from(bytes);
  if (snapshot?.kind !== 'audio') throw new TypeError('Audio perception requires an audio reference.');
  const checked = createMusicReferenceSnapshot({ kind: 'audio', source: snapshot.sourceAsset, originalBytes: original, selection: snapshot.selection });
  if (!checked.selection || !checked.sourceAsset.contentType.startsWith('audio/')) throw new TypeError('Audio perception requires audio and an explicit selected sample range.');
  const referenceId = requireUuid(sourceReferenceId, 'sourceReferenceId');
  const { startSample, endSample, sampleRateHz } = checked.selection;
  if (BigInt(endSample) > BigInt(Number.MAX_SAFE_INTEGER) || Number(BigInt(endSample) - BigInt(startSample)) / sampleRateHz > bounds.maxDurationSeconds) throw new TypeError('Selected audio range exceeds the bounded perception limit.');
  const ffmpeg = deps.ffmpegBinary ?? 'ffmpeg', ffprobe = deps.ffprobeBinary ?? 'ffprobe';
  const dir = await mkdtemp(join(tmpdir(), 'service-road-perception-'));
  try {
    const sourcePath = join(dir, 'source'); await writeFile(sourcePath, original, { mode: 0o600 });
    const probe = JSON.parse((await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', formats, '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'json', sourcePath], 65536, bounds.timeoutMs)).toString('utf8'));
    const rate = Number(probe.streams?.[0]?.sample_rate), channels = Number(probe.streams?.[0]?.channels);
    if (rate !== sampleRateHz) throw new TypeError('Selection sample rate does not match measured audio stream.');
    // Deliberately bounded initial adapter: preserve channels/rate rather than silently inheriting a transcription frontend downmix.
    if (!Number.isSafeInteger(channels) || channels < 1 || channels > 2 || rate < 8000 || rate > 48000) throw new TypeError('Initial perception preparation supports mono/stereo audio at 8–48 kHz; another conversion policy requires qualification.');
    const pcm = await run(ffmpeg, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', formats, '-i', sourcePath, '-map', '0:a:0', '-vn', '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1'], bounds.maxDecodedBytes, bounds.timeoutMs);
    const frameBytes = channels * 4, frames = pcm.length / frameBytes;
    if (!Number.isSafeInteger(frames) || BigInt(endSample) > BigInt(frames)) throw new TypeError('Selected range exceeds actual measured decoded audio frames.');
    const cropPcm = Buffer.from(pcm.subarray(Number(startSample) * frameBytes, Number(endSample) * frameBytes));
    const pcm16 = Buffer.alloc(cropPcm.length / 2); let clippedSamples = 0;
    if (pcm16.length + 44 > bounds.maxPreparedBytes) throw new TypeError('Prepared audio exceeds byte limit.');
    for (let i = 0; i < cropPcm.length / 4; i++) {
      const sample = cropPcm.readFloatLE(i * 4);
      if (!Number.isFinite(sample)) throw new TypeError('Decoded audio contains non-finite samples.');
      if (sample < -1 || sample > 1) clippedSamples++;
      pcm16.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), i * 2);
    }
    const cropBytes = wav(cropPcm, rate, channels, 4, 3), preparedBytes = wav(pcm16, rate, channels, 2, 1);
    const count = String(Number(endSample) - Number(startSample));
    const receipt = {
      schemaVersion: 1, kind: 'native_audio_perception_input', sourceReferenceId: referenceId, sourceReferenceContentHash: snapshot.contentHash ?? null,
      source: { songId: checked.sourceAsset.songId, originalAssetId: checked.sourceAsset.assetId, originalSha256: sha256Hex(original), originalByteCount: String(original.length), selectedSamples: { startSample, endSample }, sampleRateHz: rate },
      decoded: { sampleRateHz: rate, channels, sampleCount: String(frames), pcmFormat: 'f32le', sha256: sha256Hex(pcm) },
      sourceCrop: { sha256: sha256Hex(cropBytes), pcmSha256: sha256Hex(cropPcm), byteCount: String(cropBytes.length), sampleCount: count, sampleRateHz: rate, channels, format: 'wav-f32le' },
      prepared: { sha256: sha256Hex(preparedBytes), byteCount: String(preparedBytes.length), sampleCount: count, sampleRateHz: rate, channels, format: 'wav-pcm-s16le', contentType: 'audio/wav' },
      conversions: [{ operation: 'exact-decoded-frame-crop', startSample, endSample }, { operation: 'quantize', from: 'float32', to: 'signed-pcm16', clippedSamples }],
      losses: ['PCM16 quantization may discard low-level detail.', ...(clippedSamples ? ['Out-of-range decoded amplitudes were clipped for PCM16; original bytes remain preserved.'] : [])],
      originalPreserved: true, timeOrigin: 'source-frame-coordinates', tool: { name: 'ffmpeg', version: (await run(ffmpeg, ['-version'], 65536, bounds.timeoutMs)).toString('utf8').split('\n')[0] }
    };
    receipt.contentHash = hash(receipt);
    return { receipt: freeze(receipt), preparedBytes, cropBytes };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function validateAudioPerceptionPreparedInput(input, { snapshot, bytes, sourceReferenceId = snapshot?.provenance?.perceptionSourceReferenceId ?? snapshot?.audioObservationSet?.identity?.sourceReferenceId ?? snapshot?.id } = {}) {
  const receipt = input?.receipt, prepared = input?.preparedBytes, crop = input?.cropBytes;
  if (!receipt || receipt.schemaVersion !== 1 || receipt.kind !== 'native_audio_perception_input') throw new TypeError('Missing server-prepared audio receipt.');
  const unsigned = { ...receipt }; delete unsigned.contentHash;
  if (receipt.contentHash !== hash(unsigned)) throw new TypeError('Audio preparation receipt hash mismatch.');
  // Validate identity without changing the saved receipt or its content hash.
  requireUuid(receipt.source?.songId, 'songId');
  requireUuid(receipt.source?.originalAssetId, 'originalAssetId');
  requireUuid(receipt.sourceReferenceId, 'sourceReferenceId');
  if (!(prepared instanceof Uint8Array) || sha256Hex(prepared) !== receipt.prepared.sha256 || String(prepared.length) !== receipt.prepared.byteCount || !(crop instanceof Uint8Array) || sha256Hex(crop) !== receipt.sourceCrop.sha256) throw new TypeError('Prepared/crop audio byte hash mismatch.');
  const frameCount = Number(receipt.prepared.sampleCount), rate = receipt.prepared.sampleRateHz, channels = receipt.prepared.channels;
  const preparedBuffer = Buffer.from(prepared), cropBuffer = Buffer.from(crop);
  if (!Number.isSafeInteger(frameCount) || frameCount < 1 || ![1, 2].includes(channels) || rate !== receipt.source.sampleRateHz || prepared.length !== 44 + frameCount * channels * 2 || crop.length !== 44 + frameCount * channels * 4 || preparedBuffer.readUInt32LE(24) !== rate || preparedBuffer.readUInt16LE(22) !== channels || preparedBuffer.readUInt16LE(20) !== 1 || preparedBuffer.readUInt16LE(34) !== 16 || sha256Hex(cropBuffer.subarray(44)) !== receipt.sourceCrop.pcmSha256) throw new TypeError('Prepared audio frames do not match measured receipt.');
  if (snapshot) {
    snapshot = normalizeAudioPerceptionSnapshot(snapshot);
    const source = snapshot.sourceAsset;
    if (requireUuid(source?.songId, 'songId') !== requireUuid(receipt.source.songId, 'songId') || requireUuid(source.assetId, 'assetId') !== requireUuid(receipt.source.originalAssetId, 'assetId') || source.sha256 !== receipt.source.originalSha256 || (sourceReferenceId && requireUuid(sourceReferenceId, 'sourceReferenceId') !== requireUuid(receipt.sourceReferenceId, 'sourceReferenceId')) || stableJson(snapshot.selection) !== stableJson({ ...receipt.source.selectedSamples, sampleRateHz: receipt.source.sampleRateHz })) throw new TypeError('Audio preparation source hash/range/reference mismatch.');
  }
  if (bytes && sha256Hex(bytes) !== receipt.source.originalSha256) throw new TypeError('Original audio hash mismatch.');
  return receipt;
}
