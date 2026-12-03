import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config, requireBlobConfig } from './config.mjs';
import { HttpError, newId, requireUuid } from './domain.mjs';
import { downloadBlob } from './blob.mjs';
import { persistAsset, persistFileAsset } from './asset-store.mjs';
import { getAsset, getSong, getSongTakeAudioSource } from './repository.mjs';
import { probeAndAnalyzeAudio, renderFlipSet } from './audio-dsp.mjs';
import {
  createFlipSet,
  decideFlipSet,
  getAudioRegion,
  getSongAudioRegionSource,
  getSongAudioSource,
  listAudioWorkbench,
  registerSourceAudio,
  saveAudioRegion
} from './audio-repository.mjs';

const jsonLimit = 1024 * 1024;
const tempRoot = path.join(tmpdir(), 'service-road-control-plane-audio');
const inspirationRoles = new Set([
  'groove', 'guitar_tone', 'riff_character', 'melody', 'harmony',
  'drums', 'vocal_phrasing', 'arrangement', 'general'
]);
const intentValues = new Set(['literal_sample', 'flip', 'inspiration']);
const sampleTypeValues = new Set(['one_shot', 'loop']);
const acceptedContentTypes = new Set([
  'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/x-mp3',
  'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/webm', 'audio/ogg'
]);
const extensionTypes = new Map([
  ['.wav', 'audio/wav'], ['.mp3', 'audio/mpeg'], ['.m4a', 'audio/mp4'], ['.webm', 'audio/webm'], ['.ogg', 'audio/ogg']
]);

function json(response, status, value) {
  const payload = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  response.end(payload);
}

async function readJson(request) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > jsonLimit) throw new HttpError(413, 'body_too_large', 'JSON request body exceeds 1 MiB.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected an object.');
    return body;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must contain a JSON object.');
  }
}

async function readOptionalJson(request) {
  const hasBody = Number(request.headers['content-length'] || 0) > 0 || Boolean(request.headers['transfer-encoding']);
  return hasBody ? readJson(request) : {};
}

function safeFileName(value) {
  const input = String(value || '').replaceAll('\\', '/');
  const base = path.posix.basename(input).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!base || base === '.' || base === '..') throw new HttpError(400, 'invalid_file_name', 'X-File-Name must include a file name.');
  return base.slice(0, 240);
}

function contentTypeFor(requestType, fileName) {
  const type = String(requestType || '').split(';')[0].trim().toLowerCase();
  const inferred = extensionTypes.get(path.extname(fileName).toLowerCase());
  const selected = acceptedContentTypes.has(type) ? type : ['application/octet-stream', 'binary/octet-stream', ''].includes(type) ? inferred : null;
  if (!selected) throw new HttpError(415, 'unsupported_audio_type', 'Upload a WAV, MP3, M4A, WebM, or Ogg audio file.');
  return selected;
}

function visibleAsset(asset) {
  if (!asset) return null;
  const { blobName, container, ...visible } = asset;
  return { ...visible, contentUrl: `/control/v1/assets/${asset.id}/content` };
}

function validateWaveformLevels(levels, { sampleCount, channels }) {
  if (!Array.isArray(levels) || levels.length < 1 || levels.length > 32) {
    throw new HttpError(422, 'audio_analysis_failed', 'Audio decoder returned no usable waveform levels.');
  }
  let previousWidth = 0;
  let totalBins = 0;
  for (const [levelIndex, level] of levels.entries()) {
    const samplesPerBin = Number(level?.samplesPerBin);
    const minMax = level?.minMax;
    const expectedBins = Math.ceil(sampleCount / samplesPerBin);
    if (!Number.isSafeInteger(samplesPerBin) || samplesPerBin < 1 || samplesPerBin <= previousWidth
        || !Array.isArray(minMax) || minMax.length !== expectedBins * channels * 2
        || minMax.length % 2 !== 0) {
      throw new HttpError(422, 'audio_analysis_failed', `Audio decoder returned an invalid waveform level ${levelIndex}.`);
    }
    for (let index = 0; index < minMax.length; index += 2) {
      const min = Number(minMax[index]);
      const max = Number(minMax[index + 1]);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min < -1_000_000 || max > 1_000_000 || min > max) {
        throw new HttpError(422, 'audio_analysis_failed', `Audio decoder returned invalid waveform values at level ${levelIndex}.`);
      }
    }
    previousWidth = samplesPerBin;
    totalBins += expectedBins;
  }
  if (totalBins > 200000) throw new HttpError(422, 'audio_analysis_failed', 'Audio waveform pyramid exceeds the workstation limit.');
  return levels.map(level => ({ samplesPerBin: Number(level.samplesPerBin), minMax: level.minMax.map(Number) }));
}

function validateDecodedAudio(decoded) {
  const sampleRateHz = Number(decoded?.sampleRateHz);
  const channels = Number(decoded?.channels);
  const sampleCount = Number(decoded?.sampleCount);
  if (!Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768000
      || !Number.isSafeInteger(channels) || channels < 1 || channels > 32
      || !Number.isSafeInteger(sampleCount) || sampleCount < 1) {
    throw new HttpError(422, 'audio_analysis_failed', 'Audio decoder returned invalid sample metadata.');
  }
  const durationMs = Number(decoded.durationMs);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new HttpError(422, 'audio_analysis_failed', 'Audio decoder returned an invalid duration.');
  }
  const waveformLevels = validateWaveformLevels(decoded.waveformLevels, { sampleCount, channels });
  return { sampleRateHz, channels, sampleCount, durationMs, waveformLevels, ffmpegVersion: String(decoded.ffmpegVersion || 'unknown') };
}

async function analyzeAudio(pathname) {
  try {
    return validateDecodedAudio(await probeAndAnalyzeAudio(pathname, { maxBins: 65536 }));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error?.cause?.code === 'ENOENT') throw new HttpError(503, 'audio_tools_unavailable', 'The local FFmpeg and FFprobe tools are not available to the workstation API.');
    if (error?.code === 'AUDIO_TOOL_TIMEOUT') throw new HttpError(504, 'audio_analysis_timeout', 'Audio analysis exceeded the workstation processing limit.');
    throw new HttpError(422, 'invalid_audio', 'The selected file could not be decoded as supported audio.');
  }
}

function waveformBytes(decoded) {
  const bytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    sampleRateHz: decoded.sampleRateHz,
    channels: decoded.channels,
    sampleCount: decoded.sampleCount,
    waveformLevels: decoded.waveformLevels,
    ffmpegVersion: decoded.ffmpegVersion
  }));
  if (bytes.length > 32 * 1024 * 1024) throw new HttpError(422, 'audio_analysis_failed', 'The decoded waveform pyramid exceeds the 32 MiB sidecar limit.');
  return bytes;
}

async function readWaveformPeaks(peaksAssetId) {
  const asset = await getAsset(peaksAssetId);
  if (!asset) throw new HttpError(502, 'waveform_asset_missing', 'A saved waveform asset is unavailable.');
  const downloaded = await downloadBlob(asset.blobName);
  if (!downloaded.readableStreamBody) throw new HttpError(502, 'storage_error', 'Waveform download did not return a content stream.');
  const chunks = [];
  for await (const chunk of downloaded.readableStreamBody) chunks.push(Buffer.from(chunk));
  try {
    const document = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return Array.isArray(document.waveformLevels) ? document.waveformLevels : [];
  } catch {
    throw new HttpError(502, 'invalid_waveform_asset', 'Saved waveform data could not be read.');
  }
}

async function readWorkbench(songId, { includeWaveforms = true } = {}) {
  const result = await listAudioWorkbench(songId);
  if (!includeWaveforms) {
    return {
      assets: result.assets.map(({ _peaksAssetId, ...visible }) => ({ ...visible, waveformLevels: [] })),
      regions: result.regions
    };
  }
  const assets = await Promise.all(result.assets.map(async entry => {
    const { _peaksAssetId, ...visible } = entry;
    return { ...visible, waveformLevels: await readWaveformPeaks(_peaksAssetId) };
  }));
  return { assets, regions: result.regions };
}

export function validateRegionInput(body) {
  const sourceAssetId = requireUuid(body?.sourceAssetId, 'sourceAssetId');
  const startSample = Number(body?.startSample);
  const endSample = Number(body?.endSample);
  const sampleRateHz = Number(body?.sampleRateHz);
  if (!Number.isSafeInteger(startSample) || startSample < 0
      || !Number.isSafeInteger(endSample) || endSample <= startSample
      || !Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768000) {
    throw new HttpError(400, 'invalid_sample_range', 'Use an increasing half-open sample range and a valid sample rate.');
  }
  const intent = body?.intent;
  if (!intentValues.has(intent)) throw new HttpError(400, 'invalid_region_intent', 'intent must be literal_sample, flip, or inspiration.');
  const inspirationRole = body?.inspirationRole == null || body.inspirationRole === '' ? null : String(body.inspirationRole);
  if (intent === 'inspiration' && !inspirationRoles.has(inspirationRole)) {
    throw new HttpError(400, 'invalid_inspiration_role', 'Choose a supported inspiration role.');
  }
  if (intent !== 'inspiration' && inspirationRole !== null) {
    throw new HttpError(400, 'invalid_inspiration_role', 'inspirationRole is only valid for an inspiration region.');
  }
  let sampleType = body?.sampleType == null || body.sampleType === '' ? null : body.sampleType;
  if (sampleType !== null && (typeof sampleType !== 'string' || !sampleTypeValues.has(sampleType))) {
    throw new HttpError(400, 'invalid_sample_type', 'sampleType must be one_shot or loop.');
  }
  let tempoBpm = body?.tempoBpm == null || body.tempoBpm === '' ? null : body.tempoBpm;
  if (tempoBpm !== null && (typeof tempoBpm !== 'number' || !Number.isFinite(tempoBpm)
      || tempoBpm < 1 || tempoBpm > 999.99 || Math.abs(tempoBpm * 100 - Math.round(tempoBpm * 100)) > 1e-6)) {
    throw new HttpError(400, 'invalid_sample_tempo', 'tempoBpm must be a number from 1 to 999.99 with at most two decimal places.');
  }
  let musicalKey = body?.musicalKey == null ? null : body.musicalKey;
  if (musicalKey !== null) {
    if (typeof musicalKey !== 'string') throw new HttpError(400, 'invalid_sample_key', 'musicalKey must be a short owner-entered label.');
    musicalKey = musicalKey.trim() || null;
    if (musicalKey !== null && (musicalKey.length > 32 || /[\u0000-\u001f\u007f]/.test(musicalKey))) {
      throw new HttpError(400, 'invalid_sample_key', 'musicalKey must be at most 32 characters without control characters.');
    }
  }
  if (intent !== 'literal_sample' && (sampleType !== null || tempoBpm !== null || musicalKey !== null)) {
    throw new HttpError(400, 'invalid_sample_metadata', 'Sample type, BPM, and key are only valid for a literal sample.');
  }
  let label = body?.label == null || body.label === '' ? null : body.label;
  if (label !== null && (typeof label !== 'string' || label.length > 200)) {
    throw new HttpError(400, 'invalid_region_label', 'label must be at most 200 characters.');
  }
  const planRevisionId = body?.planRevisionId ? requireUuid(body.planRevisionId, 'planRevisionId') : null;
  if (body?.sectionId && body?.sectionInstanceId && String(body.sectionId).toLowerCase() !== String(body.sectionInstanceId).toLowerCase()) {
    throw new HttpError(400, 'invalid_plan_section', 'sectionId and sectionInstanceId cannot disagree.');
  }
  let sectionInstanceId = body?.sectionInstanceId ?? body?.sectionId ?? null;
  sectionInstanceId = sectionInstanceId == null || sectionInstanceId === '' ? null : String(sectionInstanceId);
  if (sectionInstanceId !== null) sectionInstanceId = requireUuid(sectionInstanceId, 'sectionInstanceId');
  if (Boolean(planRevisionId) !== Boolean(sectionInstanceId)) {
    throw new HttpError(400, 'invalid_plan_section', 'planRevisionId and sectionId must be provided together.');
  }
  return { sourceAssetId, startSample, endSample, sampleRateHz, label, intent, inspirationRole,
    sampleType, tempoBpm, musicalKey, planRevisionId, sectionInstanceId };
}

export function resolveAudioRegionPatch(current, patch) {
  const allowed = new Set(['sourceAssetId', 'startSample', 'endSample', 'sampleRateHz', 'label', 'intent', 'inspirationRole',
    'sampleType', 'tempoBpm', 'musicalKey', 'sectionId', 'sectionInstanceId', 'planRevisionId']);
  const unknown = Object.keys(patch).filter(key => !allowed.has(key));
  if (unknown.length) throw new HttpError(400, 'unsupported_option', 'Unknown audio region field.', { fields: unknown });
  const nextIntent = patch.intent ?? current.intent;
  const nextPlanRevision = patch.planRevisionId === undefined ? current.planRevisionId : patch.planRevisionId;
  if (patch.sectionId !== undefined && patch.sectionInstanceId !== undefined
      && String(patch.sectionId).toLowerCase() !== String(patch.sectionInstanceId).toLowerCase()) {
    throw new HttpError(400, 'invalid_plan_section', 'sectionId and sectionInstanceId cannot disagree.');
  }
  let nextSectionInstanceId = patch.sectionInstanceId !== undefined
    ? patch.sectionInstanceId
    : patch.sectionId !== undefined ? patch.sectionId : current.sectionInstanceId;
  if (patch.planRevisionId === null || patch.planRevisionId === '') nextSectionInstanceId = null;
  const nextInspirationRole = patch.inspirationRole === undefined
    ? (patch.intent !== undefined && nextIntent !== 'inspiration' ? null : current.inspirationRole)
    : patch.inspirationRole;
  const clearingSampleMetadata = patch.intent !== undefined && nextIntent !== 'literal_sample';
  return validateRegionInput({
    sourceAssetId: patch.sourceAssetId ?? current.sourceAssetId,
    startSample: patch.startSample ?? current.startSample,
    endSample: patch.endSample ?? current.endSample,
    sampleRateHz: patch.sampleRateHz ?? current.sampleRateHz,
    label: patch.label === undefined ? current.label : patch.label,
    intent: nextIntent,
    inspirationRole: nextInspirationRole,
    sampleType: patch.sampleType === undefined ? (clearingSampleMetadata ? null : current.sampleType) : patch.sampleType,
    tempoBpm: patch.tempoBpm === undefined ? (clearingSampleMetadata ? null : current.tempoBpm) : patch.tempoBpm,
    musicalKey: patch.musicalKey === undefined ? (clearingSampleMetadata ? null : current.musicalKey) : patch.musicalKey,
    sectionInstanceId: nextSectionInstanceId === undefined ? current.sectionInstanceId : nextSectionInstanceId,
    planRevisionId: nextPlanRevision
  });
}

async function ingestAudioSource(request, response, songId) {
  requireBlobConfig();
  const song = await getSong(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  const fileName = safeFileName(request.headers['x-file-name']);
  const contentType = contentTypeFor(request.headers['content-type'], fileName);
  const expectedLength = Number(request.headers['content-length'] || 0);
  if (expectedLength > config.maxAssetBytes) throw new HttpError(413, 'asset_too_large', `Audio exceeds the ${config.maxAssetBytes} byte limit.`);
  await mkdir(tempRoot, { recursive: true, mode: 0o700 });
  const tempPath = path.join(tempRoot, `${newId()}${path.extname(fileName).toLowerCase() || '.audio'}`);
  const digest = createHash('sha256');
  let byteCount = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      byteCount += chunk.length;
      if (byteCount > config.maxAssetBytes) return callback(new HttpError(413, 'asset_too_large', `Audio exceeds the ${config.maxAssetBytes} byte limit.`));
      digest.update(chunk);
      callback(null, chunk);
    }
  });
  try {
    await pipeline(request, meter, createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }));
    if (!byteCount) throw new HttpError(400, 'empty_audio', 'Audio content cannot be empty.');
    const decoded = await analyzeAudio(tempPath);
    const sha256 = digest.digest('hex');
    const source = await persistFileAsset({
      path: tempPath,
      sha256,
      byteCount,
      contentType,
      durationMs: decoded.durationMs,
      sampleRateHz: decoded.sampleRateHz,
      channels: decoded.channels,
      metadata: { kind: 'audio_source', format: contentType },
      provenance: { source: 'workstation_audio_upload', uploadedAt: new Date().toISOString(), projectId: song.projectId, songId }
    });
    const peaks = await persistAsset({
      bytes: waveformBytes(decoded),
      contentType: 'application/vnd.serviceroad.waveform+json',
      metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
      provenance: { source: 'workstation_audio_analysis', audioAssetId: source.asset.id }
    });
    const registered = await registerSourceAudio({
      songId,
      assetId: source.asset.id,
      peaksAssetId: peaks.asset.id,
      fileName,
      contentType,
      decodeSampleRateHz: decoded.sampleRateHz,
      sampleCount: decoded.sampleCount
    });
    json(response, 201, {
      asset: {
        songId,
        asset: visibleAsset(source.asset),
        fileName: registered?.fileName || fileName,
        role: 'source',
        waveformLevels: decoded.waveformLevels,
        decodeSampleRateHz: decoded.sampleRateHz,
        sampleCount: decoded.sampleCount,
        sourceAssetId: null,
        variant: null
      },
      deduplicated: !source.inserted
    });
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
}

async function downloadSourceToFile(sourceAsset, directory) {
  const filePath = path.join(directory, 'source.audio');
  const downloaded = await downloadBlob(sourceAsset.blobName);
  if (!downloaded.readableStreamBody) throw new HttpError(502, 'storage_error', 'Source download did not return a content stream.');
  await pipeline(downloaded.readableStreamBody, createWriteStream(filePath, { flags: 'wx', mode: 0o600 }));
  return filePath;
}

function candidateName(sourceName, slot) {
  const extension = path.extname(sourceName).toLowerCase();
  const base = path.basename(sourceName, extension) || 'audio';
  return `${base} - Flip ${slot}.wav`.slice(0, 240);
}

async function hashFile(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return { sha256: hash.digest('hex'), byteCount: Number((await stat(filePath)).size) };
}

export async function addSavedTakeAudioSource({ songId, takeId }, dependencies = {}) {
  const findTake = dependencies.getSongTakeAudioSource ?? getSongTakeAudioSource;
  const findSource = dependencies.getSongAudioSource ?? getSongAudioSource;
  const requireStorage = dependencies.requireBlobConfig ?? requireBlobConfig;
  const download = dependencies.downloadBlob ?? downloadBlob;
  const analyze = dependencies.analyzeAudio ?? analyzeAudio;
  const saveAsset = dependencies.persistAsset ?? persistAsset;
  const register = dependencies.registerSourceAudio ?? registerSourceAudio;
  const root = dependencies.tempRoot ?? tempRoot;
  const getTempDirectory = dependencies.mkdtemp ?? mkdtemp;
  const removeTemp = dependencies.rm ?? rm;

  const take = await findTake(songId, takeId);
  if (!take) throw new HttpError(404, 'not_found', 'Saved Take was not found in this Song.');
  const existing = await findSource(songId, take.asset.id);
  if (existing) return { source: existing, reused: true };
  if (!acceptedContentTypes.has(String(take.asset.contentType || '').toLowerCase())) {
    throw new HttpError(415, 'unsupported_audio_type', 'This saved Take is not a supported audio source.');
  }
  if (!Number.isSafeInteger(take.asset.byteCount) || take.asset.byteCount < 1 || take.asset.byteCount > config.maxAssetBytes) {
    throw new HttpError(413, 'asset_too_large', `Saved Take audio exceeds the ${config.maxAssetBytes} byte source limit.`);
  }

  requireStorage();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const workDirectory = await getTempDirectory(path.join(root, 'take-source-'));
  try {
    const filePath = path.join(workDirectory, 'take.audio');
    const downloaded = await download(take.asset.blobName);
    if (!downloaded.readableStreamBody) throw new HttpError(502, 'storage_error', 'Saved Take download did not return a content stream.');
    await pipeline(downloaded.readableStreamBody, createWriteStream(filePath, { flags: 'wx', mode: 0o600 }));
    const fileInfo = await hashFile(filePath);
    if (fileInfo.byteCount !== take.asset.byteCount || fileInfo.sha256.toLowerCase() !== take.asset.sha256.toLowerCase()) {
      throw new HttpError(502, 'take_audio_asset_mismatch', 'Saved Take bytes do not match their immutable Asset hash and byte count.');
    }
    const decoded = await analyze(filePath);
    const extension = path.extname(take.asset.metadata?.fileName || '').toLowerCase()
      || (['audio/mpeg', 'audio/mp3', 'audio/x-mp3'].includes(take.asset.contentType) ? '.mp3'
        : ['audio/mp4', 'audio/m4a', 'audio/x-m4a'].includes(take.asset.contentType) ? '.m4a' : '.wav');
    const fileName = safeFileName(`Take - ${take.name || 'Saved Take'} - ${String(take.takeId).slice(0, 8)}${extension}`);
    const peaks = await saveAsset({
      bytes: waveformBytes(decoded),
      contentType: 'application/vnd.serviceroad.waveform+json',
      metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
      provenance: { source: 'workstation_audio_analysis', audioAssetId: take.asset.id, takeId: take.takeId, songId }
    });
    const source = await register({
      songId,
      assetId: take.asset.id,
      peaksAssetId: peaks.asset.id,
      fileName,
      contentType: take.asset.contentType,
      decodeSampleRateHz: decoded.sampleRateHz,
      sampleCount: decoded.sampleCount
    });
    if (!source || source.decodeSampleRateHz !== decoded.sampleRateHz || source.sampleCount !== decoded.sampleCount) {
      throw new HttpError(502, 'take_audio_source_registration_mismatch', 'Saved Take audio source registration did not retain the exact decoded frame evidence.');
    }
    return { source, reused: false };
  } finally {
    await removeTemp(workDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

async function buildFlipSet(songId, regionId) {
  const region = await getAudioRegion(songId, regionId);
  if (!region) throw new HttpError(404, 'not_found', 'Audio region was not found.');
  if (region.intent !== 'flip') throw new HttpError(409, 'region_not_flip', 'Set this region intent to Flip before generating candidates.');
  const sourceEntry = await getSongAudioRegionSource(songId, region.sourceAssetId);
  if (!sourceEntry) throw new HttpError(404, 'audio_source_not_found', 'Source audio is no longer linked to this Song.');
  const sourceAsset = await getAsset(region.sourceAssetId);
  if (!sourceAsset) throw new HttpError(404, 'audio_source_not_found', 'Source audio is unavailable.');
  if (region.endSample - region.startSample < 8) {
    throw new HttpError(400, 'flip_region_too_short', 'Flip needs a selected region containing at least eight decoded samples.');
  }

  await mkdir(tempRoot, { recursive: true, mode: 0o700 });
  const workDirectory = await mkdtemp(path.join(tempRoot, 'flip-'));
  try {
    const sourcePath = await downloadSourceToFile(sourceAsset, workDirectory);
    const rendered = await renderFlipSet({
      sourcePath,
      startSample: region.startSample,
      endSample: region.endSample,
      sampleRateHz: region.sampleRateHz,
      outputDirectory: workDirectory
    });
    if (!Array.isArray(rendered) || rendered.length !== 3) {
      throw new HttpError(502, 'invalid_flip_result', 'The audio processor must return exactly three flip candidates.');
    }
    const currentRegion = await getAudioRegion(songId, regionId);
    if (!sameFlipSelection(currentRegion, region)) {
      throw new HttpError(409, 'audio_region_changed_during_flip', 'The selected audio region changed while Flip candidates were rendering. Select the current region and try again.');
    }
    const slots = new Set();
    const candidates = [];
    for (const renderedCandidate of rendered) {
      const slot = String(renderedCandidate?.slot || '');
      if (!['A', 'B', 'C'].includes(slot) || slots.has(slot)) throw new HttpError(502, 'invalid_flip_result', 'Flip candidates must contain one each of A, B, and C.');
      slots.add(slot);
      if (renderedCandidate.contentType !== 'audio/wav' || typeof renderedCandidate.path !== 'string') {
        throw new HttpError(502, 'invalid_flip_result', `Flip ${slot} must be a WAV file on disk.`);
      }
      const decoded = await analyzeAudio(renderedCandidate.path);
      const fileInfo = await hashFile(renderedCandidate.path);
      if (fileInfo.byteCount > config.maxAssetBytes) throw new HttpError(413, 'flip_candidate_too_large', `Flip ${slot} exceeds the configured asset limit.`);
      const savedAsset = await persistFileAsset({
        path: renderedCandidate.path,
        sha256: fileInfo.sha256,
        byteCount: fileInfo.byteCount,
        contentType: 'audio/wav',
        durationMs: decoded.durationMs,
        sampleRateHz: decoded.sampleRateHz,
        channels: decoded.channels,
        metadata: { kind: 'audio_flip_candidate', slot, recipe: renderedCandidate.recipe },
        provenance: { source: 'service_road_local_flip', songId, regionId, parentAssetId: sourceAsset.id }
      });
      const peaks = await persistAsset({
        bytes: waveformBytes(decoded),
        contentType: 'application/vnd.serviceroad.waveform+json',
        metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
        provenance: { source: 'workstation_audio_analysis', audioAssetId: savedAsset.asset.id }
      });
      candidates.push({
        id: newId(),
        slot,
        assetId: savedAsset.asset.id,
        peaksAssetId: peaks.asset.id,
        fileName: candidateName(sourceEntry.fileName, slot),
        sampleRateHz: decoded.sampleRateHz,
        sampleCount: decoded.sampleCount,
        recipe: renderedCandidate.recipe || {},
        asset: savedAsset.asset
      });
    }
    candidates.sort((left, right) => left.slot.localeCompare(right.slot));
    const flipSet = await createFlipSet({
      songId,
      regionId,
      expectedRegion: region,
      algorithmVersion: String(rendered.algorithmVersion || candidates[0]?.recipe?.algorithmVersion || 'service-road-local-flips-v1').slice(0, 120),
      preset: 'three-way-preview',
      candidates
    });
    if (!flipSet) throw new HttpError(404, 'not_found', 'Audio region was not found.');
    if (flipSet.invalidIntent) throw new HttpError(409, 'region_not_flip', 'This region no longer has Flip intent.');
    if (flipSet.regionChanged) {
      throw new HttpError(409, 'audio_region_changed_during_flip', 'The selected audio region changed while Flip candidates were being saved. Select the current region and try again.');
    }
    return flipSet;
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

function sameFlipSelection(current, expected) {
  return Boolean(current && expected && current.intent === 'flip' && expected.intent === 'flip'
    && String(current.sourceAssetId).toLowerCase() === String(expected.sourceAssetId).toLowerCase()
    && current.startSample === expected.startSample
    && current.endSample === expected.endSample
    && current.sampleRateHz === expected.sampleRateHz);
}

function regionValidationError(result) {
  if (result?.invalidSource) {
    const source = result.invalidSource;
    if (source.reason === 'source_not_linked_to_song') return new HttpError(400, 'invalid_audio_source', 'Choose audio already linked to this Song.');
    if (source.reason === 'sample_rate_mismatch') return new HttpError(400, 'sample_rate_mismatch', 'The region sample rate must match the decoded source.', source);
    return new HttpError(400, 'sample_range_out_of_bounds', 'The selected half-open sample range must fit inside the decoded source.', source);
  }
  if (result?.invalidPlan) {
    const reason = result.invalidPlan.reason;
    const message = reason === 'section_instance_not_in_revision'
      ? 'The selected section instance does not exist in this Plan revision.'
      : reason === 'plan_revision_not_in_song'
        ? 'The selected Plan revision does not belong to this Song.'
        : 'A Plan revision and section instance must be selected together.';
    return new HttpError(400, 'invalid_plan_section', message, result.invalidPlan);
  }
  return null;
}

export async function dispatchAudioApi({ request, response, url }) {
  const pathname = url.pathname;
  const takeSourceMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-sources\/takes\/([^/]+)$/);
  if (takeSourceMatch) {
    if (request.method !== 'POST') return false;
    const songId = requireUuid(takeSourceMatch[1], 'songId');
    const takeId = requireUuid(takeSourceMatch[2], 'takeId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    const result = await addSavedTakeAudioSource({ songId, takeId });
    json(response, result.reused ? 200 : 201, { source: result.source, reused: result.reused });
    return true;
  }

  const sourceMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-sources$/);
  if (sourceMatch) {
    if (request.method !== 'POST') return false;
    await ingestAudioSource(request, response, requireUuid(sourceMatch[1], 'songId'));
    return true;
  }

  const workbenchMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-workbench$/);
  if (workbenchMatch) {
    if (request.method !== 'GET') return false;
    const songId = requireUuid(workbenchMatch[1], 'songId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    json(response, 200, await readWorkbench(songId, { includeWaveforms: url.searchParams.get('includeWaveforms') !== 'false' }));
    return true;
  }

  const waveformMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-workbench\/([^/]+)\/waveform$/);
  if (waveformMatch) {
    if (request.method !== 'GET') return false;
    const songId = requireUuid(waveformMatch[1], 'songId');
    const assetId = requireUuid(waveformMatch[2], 'assetId');
    const source = await getSongAudioRegionSource(songId, assetId);
    if (!source) throw new HttpError(404, 'not_found', 'Audio source was not found with this Song.');
    const waveformLevels = await readWaveformPeaks(source.peaksAssetId);
    if (!waveformLevels.length) throw new HttpError(502, 'invalid_waveform_asset', 'Saved waveform data could not be read.');
    json(response, 200, { assetId, waveformLevels });
    return true;
  }

  const regionCollectionMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-regions$/);
  if (regionCollectionMatch) {
    if (request.method !== 'POST') return false;
    const songId = requireUuid(regionCollectionMatch[1], 'songId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    const input = validateRegionInput(await readJson(request));
    const region = await saveAudioRegion({ songId, ...input });
    const validationError = regionValidationError(region);
    if (validationError) throw validationError;
    if (!region) throw new HttpError(404, 'not_found', 'Song was not found.');
    json(response, 201, { region: { ...region, flipSets: [] } });
    return true;
  }

  const regionMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-regions\/([^/]+)$/);
  if (regionMatch) {
    if (request.method !== 'PATCH') return false;
    const songId = requireUuid(regionMatch[1], 'songId');
    const regionId = requireUuid(regionMatch[2], 'regionId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    const current = await getAudioRegion(songId, regionId);
    if (!current) throw new HttpError(404, 'not_found', 'Audio region was not found.');
    const patch = await readJson(request);
    const input = resolveAudioRegionPatch(current, patch);
    const region = await saveAudioRegion({ songId, regionId, ...input });
    const validationError = regionValidationError(region);
    if (validationError) throw validationError;
    if (!region) throw new HttpError(404, 'not_found', 'Audio region was not found.');
    json(response, 200, { region: { ...region, flipSets: [] } });
    return true;
  }

  const flipsMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-regions\/([^/]+)\/flips$/);
  if (flipsMatch) {
    if (request.method !== 'POST') return false;
    const songId = requireUuid(flipsMatch[1], 'songId');
    const regionId = requireUuid(flipsMatch[2], 'regionId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    const body = await readOptionalJson(request);
    const unknown = Object.keys(body);
    if (unknown.length) throw new HttpError(400, 'unsupported_option', 'Unknown flip request field.', { fields: unknown });
    const flipSet = await buildFlipSet(songId, regionId);
    json(response, 201, { flipSet });
    return true;
  }

  const decisionMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-flip-sets\/([^/]+)\/decision$/);
  if (decisionMatch) {
    if (request.method !== 'POST') return false;
    const songId = requireUuid(decisionMatch[1], 'songId');
    const flipSetId = requireUuid(decisionMatch[2], 'flipSetId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    const body = await readJson(request);
    const unknown = Object.keys(body).filter(key => !['choice', 'keep'].includes(key));
    if (unknown.length) throw new HttpError(400, 'unsupported_option', 'Unknown flip decision field.', { fields: unknown });
    if (!['A', 'B', 'C', 'none'].includes(body.choice)) throw new HttpError(400, 'invalid_flip_choice', 'choice must be A, B, C, or none.');
    if (body.keep != null && typeof body.keep !== 'boolean') throw new HttpError(400, 'invalid_flip_decision', 'keep must be a boolean.');
    if (body.choice === 'none' && body.keep === true) throw new HttpError(400, 'invalid_flip_decision', 'The None choice cannot be kept.');
    const flipSet = await decideFlipSet({ songId, flipSetId, choice: body.choice, keep: body.keep === true });
    if (flipSet?.invalidChoice) throw new HttpError(400, 'invalid_flip_choice', 'The selected candidate does not exist in this Flip set.');
    if (!flipSet) throw new HttpError(404, 'not_found', 'Flip set was not found.');
    json(response, 200, { flipSet });
    return true;
  }
  return false;
}
