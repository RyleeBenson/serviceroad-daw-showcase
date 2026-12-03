import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { HttpError, requireUuid, sha256Hex, stableUuid } from './domain.mjs';
import { getAsset, getSong } from './repository.mjs';
import { getSongAudioSource, registerEstimatedStemOutputs } from './audio-repository.mjs';
import { persistAsset, persistFileAsset } from './asset-store.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { downloadBlob } from './blob.mjs';
import { normalizeStemModelName } from './stem-models.mjs';
import { validateStemSourceRegion, sameStemSourceRegion } from './stem-region.mjs';
import { createStemJobs } from './stem-jobs.mjs';
import { separateLocalStems, stemCapability, stemCapabilities, STEM_LIMITS } from './stem-runtime.mjs';
import { admitStemSeparation, getDurableStemSeparation, listDurableStemSeparations } from './stem-stage-jobs.mjs';

const allowedTypes = new Set(['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a']);
async function perform({ job, workDir }) {
  const source = await getAsset(job.sourceAssetId);
  const owned = source && await getSongAudioSource(job.songId, source.id);
  if (!source || source.sha256 !== job.sourceSha256 || !owned) throw new HttpError(409, 'stem_source_changed', 'Saved Song audio source identity or ownership changed.');
  const modelName = normalizeStemModelName(job.modelName);
  // Name and provenance follow the model that actually produced the stems.
  const engine = modelName === 'bs_roformer_sw' ? { label: 'BS-RoFormer SW', source: 'remote_t4_bs_roformer_sw' } : { label: 'HTDemucs', source: 'local_htdemucs' };
  const sourceRegion = validateStemSourceRegion(job.sourceRegion, { sampleCount: owned.sampleCount, sampleRateHz: owned.decodeSampleRateHz });
  const inputPath = path.join(workDir, 'source.audio');
  const blob = await downloadBlob(source.blobName);
  if (!blob.readableStreamBody) throw new HttpError(502, 'stem_source_unavailable', 'Saved audio could not be read.');
  let count = 0;
  await pipeline(blob.readableStreamBody, new Transform({ transform(chunk, encoding, callback) {
    count += chunk.length;
    callback(count > STEM_LIMITS.maxInputBytes ? new HttpError(413, 'stem_source_too_large', 'Stem source exceeds the local input limit.') : null, chunk);
  } }), createWriteStream(inputPath, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.timeout(120000) });
  const result = await separateLocalStems({ inputPath, workDir, sourceSha256: source.sha256, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}) });
  const stems = [];
  const outputs = [];
  for (const stem of result.stems) {
    const decoded = await probeAndAnalyzeAudio(stem.path, { maxBins: 65536 });
    if (decoded.sampleRateHz !== stem.sampleRateHz || decoded.channels !== stem.channels || decoded.sampleCount !== stem.sampleCount) {
      throw new HttpError(422, 'stem_decode_mismatch', 'Decoded stem evidence does not match the native separator output.');
    }
    const waveform = Buffer.from(JSON.stringify({ schemaVersion: 1, sampleRateHz: decoded.sampleRateHz, channels: decoded.channels,
      sampleCount: decoded.sampleCount, waveformLevels: decoded.waveformLevels, ffmpegVersion: decoded.ffmpegVersion }));
    if (waveform.length > 32 * 1024 * 1024) throw new HttpError(422, 'stem_waveform_too_large', 'Estimated stem waveform data exceeds the workstation sidecar limit.');
    const saved = await persistFileAsset({ path: stem.path, sha256: stem.sha256, byteCount: stem.byteCount, contentType: 'audio/wav',
      durationMs: decoded.durationMs, sampleRateHz: decoded.sampleRateHz, channels: decoded.channels,
      metadata: { role: 'estimated_stem', stemName: stem.name, estimated: true,
        decodeEvidence: { decoder: 'ffmpeg', decoderVersion: decoded.ffmpegVersion, sampleRateHz: decoded.sampleRateHz, channels: decoded.channels, sampleCount: decoded.sampleCount },
        decodedSampleCount: decoded.sampleCount },
      provenance: { source: engine.source, songId: job.songId, sourceAssetId: source.id, sourceSha256: source.sha256, jobId: job.id, ...result.receipt } });
    const peaks = await persistAsset({ bytes: waveform, contentType: 'application/vnd.serviceroad.waveform+json',
      metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
      provenance: { source: 'workstation_audio_analysis', audioAssetId: saved.asset.id } });
    const fileName = `${engine.label} - ${stem.label}.wav`.slice(0, 240);
    outputs.push({ name: stem.name, assetId: saved.asset.id, peaksAssetId: peaks.asset.id, fileName,
      decodeSampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount, sha256: saved.asset.sha256,
      decoder: 'ffmpeg', decoderVersion: decoded.ffmpegVersion });
    const { path: ignored, ...visible } = stem;
    stems.push({ ...visible, assetId: saved.asset.id, fileName, contentUrl: `/control/v1/assets/${saved.asset.id}/content` });
  }
  const receipt = { ...result.receipt, songId: job.songId, jobId: job.id, sourceAssetId: source.id, assetManifest: outputs.map(output => ({ name: output.name, assetId: output.assetId, sha256: output.sha256, sampleRateHz: output.decodeSampleRateHz, sampleCount: output.sampleCount, category: 'estimated_separated_source', ...(sourceRegion ? { sourceRegion, alignment: result.receipt.separationManifest.alignment } : {}) })) };
  const receiptBytes = Buffer.from(JSON.stringify(receipt, null, 2));
  const savedReceipt = await persistAsset({ bytes: receiptBytes, contentType: 'application/json', metadata: { kind: 'separation_manifest', estimated: true }, provenance: { source: engine.source, songId: job.songId, sourceAssetId: source.id, sourceSha256: source.sha256, jobId: job.id, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}) } });
  if (savedReceipt.asset.sha256 !== sha256Hex(receiptBytes) || savedReceipt.asset.byteCount !== receiptBytes.length) throw new Error('Saved separation receipt identity changed.');
  const registered = await registerEstimatedStemOutputs({ songId: job.songId, sourceAssetId: source.id, jobId: job.id,
    modelRevision: result.receipt.model.revision, sourceSha256: source.sha256, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), outputs, receiptAssetId: savedReceipt.asset.id, receiptSha256: savedReceipt.asset.sha256 });
  if (!registered) throw new HttpError(409, 'stem_source_changed', 'Saved Song audio source was removed before estimated stems could be linked.');
  return { stems, receipt: { ...receipt, receiptAssetId: savedReceipt.asset.id, receiptSha256: savedReceipt.asset.sha256 } };
}

const jobs = createStemJobs({ capability: stemCapability, perform });
// Internal contextual-stage coordinator waits on its owned process only. HTTP
// GET remains observation and cannot launch or adopt native work.
export async function waitForStemSeparation(jobId) { await jobs.wait(jobId); }
const dependencies = { getSong, getAsset, getSongAudioSource, capability: stemCapability, capabilities: stemCapabilities, jobs };

export async function dispatchStemRoute({ method, pathname, body, idempotencyKey }, deps = dependencies) {
  if (pathname === '/v1/stem-separation/capability' && method === 'GET') return { status: 200, body: await (deps.capabilities ?? deps.capability)() };
  const match = pathname.match(/^\/v1\/songs\/([^/]+)\/stem-separations(?:\/([^/]+))?$/);
  if (!match || !['GET', 'POST'].includes(method)) return null;
  const songId = requireUuid(match[1], 'songId');
  if (!await deps.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  if (method === 'GET') {
    if (!match[2]) return { status: 200, body: { jobs: await deps.jobs.list(songId, { readOnly: true }) } };
    const job = await deps.jobs.get(songId, requireUuid(match[2], 'jobId'), { readOnly: true });
    if (!job) throw new HttpError(404, 'not_found', 'Stem separation was not found for this Song.');
    return { status: 200, body: { job } };
  }
  if (match[2]) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['sourceAssetId', 'sourceRegion', 'modelName'].includes(key))) throw new HttpError(400, 'invalid_stem_request', 'Provide sourceAssetId, an optional exact sourceRegion and an optional installed modelName.');
  const sourceAssetId = requireUuid(body.sourceAssetId, 'sourceAssetId');
  const owned = await deps.getSongAudioSource(songId, sourceAssetId);
  if (!owned) throw new HttpError(404, 'not_found', 'Select a saved audio source from this Song.');
  const source = await deps.getAsset(sourceAssetId);
  if (!source || !allowedTypes.has(source.contentType?.split(';')[0])) throw new HttpError(415, 'unsupported_audio_type', 'Select a saved WAV, MP3, or M4A audio asset.');
  if (source.byteCount > STEM_LIMITS.maxInputBytes || source.durationMs > STEM_LIMITS.maxDurationSeconds * 1000) throw new HttpError(413, 'stem_source_too_large', 'Source exceeds the local stem-separation limit.');
  const modelName = normalizeStemModelName(body.modelName);
  const sourceRegion = validateStemSourceRegion(body.sourceRegion, { sampleCount: owned.sampleCount, sampleRateHz: owned.decodeSampleRateHz });
  const result = await deps.jobs.start({ songId, sourceAssetId, sourceSha256: source.sha256, idempotencyKey, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}) });
  return { status: result.reused ? 200 : 202, body: { ...result, statusUrl: `/control/v1/songs/${songId}/stem-separations/${result.job.id}` } };
}

// HTTP uses shared retained authority; internal contextual/extraction executors
// retain dispatchStemRoute only while they already hold the same global CAS slot.
export async function dispatchDurableStemRoute({ method, pathname, body, idempotencyKey, notifyWorker }) {
  if (pathname === '/v1/stem-separation/capability' && method === 'GET') return { status: 200, body: await stemCapabilities() };
  const match = pathname.match(/^\/v1\/songs\/([^/]+)\/stem-separations(?:\/([^/]+))?$/);
  if (!match || !['GET', 'POST'].includes(method)) return null;
  const songId = requireUuid(match[1], 'songId');
  if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  if (method === 'GET') {
    if (match[2]) {
      const id = requireUuid(match[2], 'jobId');
      const job = await getDurableStemSeparation(songId, id) ?? await jobs.get(songId, id, { readOnly: true });
      if (!job) throw new HttpError(404, 'not_found', 'Stem separation was not found for this Song.');
      return { status: 200, body: { job } };
    }
    const durable = await listDurableStemSeparations(songId), ids = new Set(durable.map(job => job.id.toLowerCase()));
    const legacy = (await jobs.list(songId, { readOnly: true })).filter(job => !ids.has(job.id.toLowerCase()));
    return { status: 200, body: { jobs: [...durable, ...legacy].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) } };
  }
  if (match[2]) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['sourceAssetId', 'sourceRegion', 'modelName'].includes(key))) throw new HttpError(400, 'invalid_stem_request', 'Provide sourceAssetId, an optional exact sourceRegion and an optional installed modelName.');
  requireUuid(body.sourceAssetId, 'sourceAssetId');
  const modelName = normalizeStemModelName(body.modelName);
  const sourceRegion = validateStemSourceRegion(body.sourceRegion);
  if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must contain 8–160 printable characters.');
  // A retained local job from before this migration stays observable and is
  // never treated as an absent request. New jobs use shared admission exclusively.
  const legacyId = stableUuid(`stem:${songId}:${idempotencyKey}`);
  const durable = await getDurableStemSeparation(songId, legacyId);
  if (!durable) {
    const legacy = await jobs.get(songId, legacyId, { readOnly: true });
    if (legacy) {
      if (legacy.sourceAssetId.toLowerCase() !== String(body.sourceAssetId).toLowerCase() || !sameStemSourceRegion(legacy.sourceRegion, sourceRegion) || normalizeStemModelName(legacy.modelName) !== modelName) throw new HttpError(409, 'idempotency_conflict', 'This request key belongs to different source audio.');
      return { status: 200, body: { job: legacy, reused: true, statusUrl: `/control/v1/songs/${songId}/stem-separations/${legacy.id}` } };
    }
  }
  const result = await admitStemSeparation({ songId, sourceAssetId: body.sourceAssetId, idempotencyKey, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), notifyWorker });
  return { status: result.reused ? 200 : 202, body: { ...result, statusUrl: `/control/v1/songs/${songId}/stem-separations/${result.job.id}` } };
}

export async function dispatchStemApi({ request, response, url, notifyWorker }) {
  if (!url.pathname.startsWith('/v1/stem-separation/') && !/^\/v1\/songs\/[^/]+\/stem-separations(?:\/|$)/.test(url.pathname)) return false;
  let body;
  if (request.method === 'POST') {
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > 4096) throw new HttpError(413, 'body_too_large', 'Stem request exceeds 4 KiB.'); chunks.push(chunk); }
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'invalid_json', 'Provide a JSON object.'); }
  }
  const result = await dispatchDurableStemRoute({ method: request.method, pathname: url.pathname, body, idempotencyKey: request.headers['idempotency-key'], notifyWorker });
  if (!result) return false;
  const payload = Buffer.from(JSON.stringify(result.body));
  response.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8', 'content-length': payload.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(payload); return true;
}

