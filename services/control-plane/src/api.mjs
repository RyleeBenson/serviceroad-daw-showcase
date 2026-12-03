import { persistWithQueueWake } from './queue-wake.mjs';
import { createWorkerNotifier } from './worker-notifier.mjs';
import { assertProviderDispatchEnabled, providerDispatchEnabled, composerDispatchEnabled } from './provider-dispatch.mjs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createRequestAuthorizer } from './access-auth.mjs';
import { config, requireBlobConfig } from './config.mjs';
import { HttpError, localImportRequestHash, newId, rendererRequest, resolveImportSourceGenerationId, sha256Hex, stableJson, stableUuid, validateGenerationInput, requireName, requireUuid, optionalExternalKey } from './domain.mjs';
import { downloadBlob } from './blob.mjs';
import { persistFileAsset } from './asset-store.mjs';
import { createGeneration, createProject, createSong, renameSong, getAsset, getGenerationById, getGenerationResult, getJob, getJobForGeneration, getSong, importCompletedGeneration, isSongAssetLinked, linkSongAsset, listAllSongs, listProjects, listSongScores, listSongTakes, listSongs } from './repository.mjs';
import { wavMetadataFromFile } from './wav.mjs';
import { dispatchSongPlanRoute } from './song-plan-api.mjs';
import { dispatchPhaseARoute } from './phase-a-api.mjs';
import { dispatchProductionRoute } from './production-api.mjs';
import { dispatchProductionCompositionRoute } from './production-composition-api.mjs';
import { dispatchRecordingCaptureRoute } from './recording-capture-api.mjs';
import {dispatchAudioTransformRoute} from './audio-transform-api.mjs';
import {dispatchSongProtectionRoute} from './song-protection-api.mjs';
import {dispatchVocalAlignmentRoute} from './vocal-alignment-api.mjs';
import { dispatchProductionStageRoute } from './production-stage-api.mjs';
import { dispatchAudioPerceptionRoute } from './audio-perception-api.mjs';
import { dispatchExternalAudioPerceptionRoute } from './audio-perception-external-api.mjs';
import { dispatchAudioTranscriptionRoute } from './audio-transcription-api.mjs';
import { partListFromRequest } from './part-list.mjs';
import { dispatchWaveformRoute } from './waveform-api.mjs';
import { dispatchContinuationRoute } from './continuation-api.mjs';
import { dispatchSongPlanMidiRoute } from './song-plan-midi-api.mjs';
import { dispatchSongExportRoute } from './song-export-api.mjs';
import { appendSongPlanRevision, createSongPlan, getSongPlan } from './song-plan-repository.mjs';
import { dispatchCoproducerRoute } from './coproducer-api.mjs';
import * as coproducerRepository from './coproducer-repository.mjs';
import { dispatchAudioApi } from './audio-api.mjs';
import { dispatchArrangementApi } from './arrangement-api.mjs';
import { dispatchStemApi } from './stem-api.mjs';
import { dispatchPreviewRoute } from './preview-api.mjs';
import * as previewRepository from './preview-repository.mjs';
import { dispatchCommitRoute } from './commit-api.mjs';
import * as commitRepository from './commit-repository.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { assessRendererCapabilities } from './renderer-snapshot.mjs';
import { getQueueReadiness } from './repository.mjs';
import {dispatchPartPerformanceRoute} from './part-performance-api.mjs';
import {loadPerformanceCatalog} from './performance-catalog.mjs';
import * as partPerformanceRepository from './part-performance-repository.mjs';

const authorizeRequest = createRequestAuthorizer(config);

const jsonLimit = 1024 * 1024;
const tempRoot = path.join(tmpdir(), 'service-road-control-plane-uploads');

function json(response, status, value, headers = {}) {
  const serializationStartedAt = performance.now();
  const payload = Buffer.from(JSON.stringify(value));
  const serializationMs = Math.max(0, Math.round((performance.now() - serializationStartedAt) * 10) / 10);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    'server-timing': `app-serialize;dur=${serializationMs}`,
    'x-content-type-options': 'nosniff',
    ...headers
  });
  response.end(payload);
}

async function readJson(request,limit=jsonLimit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, 'body_too_large', `JSON request body exceeds ${limit/(1024*1024)} MiB.`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must contain valid JSON.');
  }
}

function publicAsset(asset) {
  if (!asset) return null;
  const { blobName, container, ...visible } = asset;
  return { ...visible, contentUrl: `/control/v1/assets/${asset.id}/content` };
}

const workerNotifier = createWorkerNotifier({ host: config.workerHost, port: config.workerPort,
  enabled: () => providerDispatchEnabled() || composerDispatchEnabled(), maxDelayMs: config.workerRetryMaxMs });
async function notifyWorker() { return workerNotifier.kick(); }
const performanceNotifier=createWorkerNotifier({host:'127.0.0.1',port:Number(process.env.CONTROL_PERFORMANCE_WORKER_PORT??8032),enabled:()=>process.env.CONTROL_PERFORMANCE_DISPATCH_ENABLED==='true'});

async function ingestAsset(request, response, url) {
  requireBlobConfig();
  const songId = requireUuid(url.searchParams.get('songId'), 'songId');
  const role = url.searchParams.get('role') || 'source';
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(role)) throw new HttpError(400, 'invalid_request', 'role must be a short lowercase identifier.');
  const song = await getSong(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  const contentType = String(request.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const expectedLength = Number(request.headers['content-length'] || 0);
  if (expectedLength > config.maxAssetBytes) throw new HttpError(413, 'asset_too_large', `Asset exceeds the ${config.maxAssetBytes} byte limit.`);
  const fileName = String(request.headers['x-file-name'] || '').slice(0, 240);
  let suppliedMetadata = {};
  if (request.headers['x-asset-metadata']) {
    try { suppliedMetadata = JSON.parse(String(request.headers['x-asset-metadata'])); }
    catch { throw new HttpError(400, 'invalid_metadata', 'X-Asset-Metadata must be JSON.'); }
    if (!suppliedMetadata || typeof suppliedMetadata !== 'object' || Array.isArray(suppliedMetadata)) throw new HttpError(400, 'invalid_metadata', 'X-Asset-Metadata must be an object.');
  }
  await mkdir(tempRoot, { recursive: true, mode: 0o700 });
  const tempPath = path.join(tempRoot, `${newId()}.upload`);
  const digest = createHash('sha256');
  let byteCount = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      byteCount += chunk.length;
      if (byteCount > config.maxAssetBytes) return callback(new HttpError(413, 'asset_too_large', `Asset exceeds the ${config.maxAssetBytes} byte limit.`));
      digest.update(chunk);
      callback(null, chunk);
    }
  });
  try {
    await pipeline(request, meter, createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }));
    if (!byteCount) throw new HttpError(400, 'empty_asset', 'Asset content cannot be empty.');
    const sha256 = digest.digest('hex');
    const metadata = { ...suppliedMetadata, ...(fileName ? { fileName } : {}), role };
    let audio = null;
    if (contentType === 'audio/wav' || contentType === 'audio/x-wav') audio = await wavMetadataFromFile(tempPath);
    const durationMs = metadata.durationMs != null && Number.isFinite(Number(metadata.durationMs)) && Number(metadata.durationMs) >= 0
      ? Number(metadata.durationMs)
      : audio?.durationMs ?? null;
    const sampleRateHz = Number.isInteger(Number(metadata.sampleRateHz)) && Number(metadata.sampleRateHz) > 0 ? Number(metadata.sampleRateHz) : audio?.sampleRateHz ?? null;
    const channels = Number.isInteger(Number(metadata.channels)) && Number(metadata.channels) > 0 ? Number(metadata.channels) : audio?.channels ?? null;
    const saved = await persistFileAsset({
      path: tempPath,
      sha256,
      byteCount,
      contentType,
      durationMs,
      sampleRateHz,
      channels,
      metadata,
      provenance: { source: 'workstation_upload', uploadedAt: new Date().toISOString(), projectId: song.projectId, songId, role }
    });
    const linked = await linkSongAsset({ songId, assetId: saved.asset.id, role });
    if (!linked) throw new HttpError(404, 'not_found', 'Song was not found.');
    json(response, 201, { asset: publicAsset(saved.asset), deduplicated: !saved.inserted });
  } finally {
    await rm(tempPath, { force: true }).catch(() => {});
  }
}

function parseByteRange(rangeHeader, size, etag, ifRangeHeader) {
  if (!rangeHeader || (ifRangeHeader && ifRangeHeader !== etag)) return null;
  if (!/^bytes=/i.test(rangeHeader) || rangeHeader.includes(',')) return null;
  const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || (!match[1] && !match[2]) || size < 1) return { unsatisfiable: true };

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength < 1) return { unsatisfiable: true };
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) {
      return { unsatisfiable: true };
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

async function serveAssetContent(request, response, assetId) {
  const asset = await getAsset(assetId);
  if (!asset) throw new HttpError(404, 'not_found', 'Asset was not found.');
  const etag = `"${asset.sha256}"`;
  const range = parseByteRange(request.headers.range, asset.byteCount, etag, request.headers['if-range']);
  if (range?.unsatisfiable) {
    response.writeHead(416, {
      'accept-ranges': 'bytes',
      'content-range': `bytes */${asset.byteCount}`,
      'content-length': '0',
      'etag': etag,
      'cache-control': 'private, max-age=60',
      'x-content-type-options': 'nosniff'
    });
    response.end();
    return;
  }
  const count = range ? range.end - range.start + 1 : undefined;
  const result = await downloadBlob(asset.blobName, range?.start, count);
  if (!result.readableStreamBody) throw new HttpError(502, 'storage_error', 'Blob download did not return a content stream.');
  response.writeHead(range ? 206 : 200, {
    'content-type': asset.contentType,
    'content-length': String(range ? count : asset.byteCount),
    'accept-ranges': 'bytes',
    ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${asset.byteCount}` } : {}),
    'etag': etag,
    'cache-control': 'private, max-age=60',
    'x-content-type-options': 'nosniff'
  });
  await pipeline(result.readableStreamBody, response);
}

async function importBrowserTracks(body) {
  const projectId = requireUuid(body?.projectId, 'projectId');
  const songId = requireUuid(body?.songId, 'songId');
  const tracks = Array.isArray(body?.tracks) ? body.tracks : [body];
  if (!tracks.length || tracks.length > 32) throw new HttpError(400, 'invalid_import', 'Import one to 32 local tracks at a time.');
  const song = await getSong(songId);
  if (!song || song.projectId !== projectId) throw new HttpError(404, 'not_found', 'Song does not belong to the selected project.');
  const sourceGenerationId = resolveImportSourceGenerationId(body?.sourceGenerationId, tracks.flatMap(track => [
    track?.sourceGenerationId,
    track?.submittedRequest?.client_generation_id
  ]));

  const takeInputs = [];
  const uploadedAssets = new Map();
  for (const [index, track] of tracks.entries()) {
    const trackId = String(track?.externalTrackId || '').trim();
    if (!trackId || trackId.length > 200) throw new HttpError(400, 'invalid_import', `tracks[${index}].externalTrackId must contain 1 to 200 characters.`);
    const title = requireName(track?.title || 'Imported local take');
    const createdAt = new Date(track?.createdAt);
    if (!Number.isFinite(createdAt.getTime())) throw new HttpError(400, 'invalid_import', `tracks[${index}].createdAt must be a valid timestamp.`);
    const audioAssetId = requireUuid(track?.audioAssetId, `tracks[${index}].audioAssetId`);
    const scoreAssetId = track?.scoreAssetId ? requireUuid(track.scoreAssetId, `tracks[${index}].scoreAssetId`) : null;
    const receiptAssetId = requireUuid(track?.receiptAssetId, `tracks[${index}].receiptAssetId`);
    const otherAssetIds = Array.isArray(track?.otherAssetIds) ? track.otherAssetIds.map((value, assetIndex) => requireUuid(value, `tracks[${index}].otherAssetIds[${assetIndex}]`)) : [];
    for (const assetId of [audioAssetId, ...(scoreAssetId ? [scoreAssetId] : []), receiptAssetId, ...otherAssetIds]) {
      let asset = uploadedAssets.get(assetId);
      if (!asset) {
        asset = await getAsset(assetId);
        if (!asset || !await isSongAssetLinked(songId, assetId)) throw new HttpError(400, 'asset_not_linked', 'Every imported asset must exist and be attached to this song.');
        uploadedAssets.set(assetId, asset);
      }
    }
    const audio = uploadedAssets.get(audioAssetId);
    if (!audio.contentType.startsWith('audio/')) throw new HttpError(400, 'invalid_audio_asset', 'Imported take audio must use an audio content type.');
    takeInputs.push({ track, trackId, title, createdAt, audioAssetId, audio, scoreAssetId, receiptAssetId, otherAssetIds });
  }

  const first = takeInputs[0];
  const observed = takeInputs.map(({ track }) => track.submittedRequestObserved === true && track.submittedRequest && typeof track.submittedRequest === 'object' && !Array.isArray(track.submittedRequest));
  const sameObservedRequest = observed.every(Boolean)
    && first.track.submittedRequest.request && typeof first.track.submittedRequest.request === 'object'
    && takeInputs.every(({ track }) => track.submittedRequest.request && typeof track.submittedRequest.request === 'object'
      && stableJson(track.submittedRequest.request) === stableJson(first.track.submittedRequest.request)
      && track.submittedRequest.model === first.track.submittedRequest.model);
  const request = sameObservedRequest ? first.track.submittedRequest.request : null;
  let submittedRequestSha256 = null;
  let submittedAbcSha256 = null;
  let requestHashClaimMatched = false;
  if (sameObservedRequest && request) {
    const requestModel = String(first.track.submittedRequest.model || first.track.modelId || 'unknown');
    const computed = rendererRequest(sourceGenerationId, request, requestModel);
    const requestHashClaims = [];
    for (const { track, trackId } of takeInputs) {
      const claimed = String(track.submittedRequestSha256 || track.submittedRequest.submitted_request_sha256 || '').toLowerCase();
      if (claimed && claimed !== computed.submitted_request_sha256) throw new HttpError(400, 'request_hash_mismatch', `Track ${trackId} request hash does not match its preserved submitted request.`);
      requestHashClaims.push(claimed);
      const claimedAbc = String(track.submittedAbcSha256 || track.submittedRequest.submitted_abc_sha256 || '').toLowerCase();
      if (claimedAbc && claimedAbc !== (computed.submitted_abc_sha256 || '')) throw new HttpError(400, 'abc_hash_mismatch', `Track ${trackId} ABC hash does not match its preserved submitted request.`);
    }
    requestHashClaimMatched = requestHashClaims.every(Boolean);
    submittedRequestSha256 = computed.submitted_request_sha256;
    submittedAbcSha256 = computed.submitted_abc_sha256 || null;
  }

  const optionalSourceTime = (track, names) => {
    const candidates = names.flatMap(name => [
      track?.[name],
      track?.metadataSnapshot?.[name],
      track?.metadataSnapshot?.metadata?.[name],
      track?.submittedRequest?.[name],
      track?.generationReceiptClaim?.[name]
    ])
      .filter(value => value != null && value !== '');
    if (!candidates.length) return null;
    const dates = candidates.map(value => new Date(value));
    if (dates.some(date => !Number.isFinite(date.getTime()))) throw new HttpError(400, 'invalid_import', 'A preserved generation timestamp is invalid.');
    if (new Set(dates.map(date => date.getTime())).size > 1) throw new HttpError(400, 'conflicting_import_timestamps', 'Preserved generation timestamps disagree within an imported Track.');
    return dates[0];
  };
  const commonSourceTime = names => {
    const dates = takeInputs.map(({ track }) => optionalSourceTime(track, names)).filter(Boolean);
    if (new Set(dates.map(date => date.getTime())).size > 1) throw new HttpError(400, 'conflicting_import_timestamps', 'Preserved generation timestamps disagree within the imported source generation.');
    return dates[0] || null;
  };
  const submittedAt = commonSourceTime(['submittedAt', 'submitted_at', 'generationSubmittedAt', 'generation_submitted_at']);
  const completedAt = commonSourceTime(['completedAt', 'completed_at', 'generationCompletedAt', 'generation_completed_at']);
  const receiptClaims = takeInputs.map(({ track }) => track.generationReceiptClaim).filter(value => value && typeof value === 'object');
  const uniqueReceiptClaims = new Set(receiptClaims.map(stableJson));
  if (uniqueReceiptClaims.size > 1) throw new HttpError(400, 'mixed_receipts', 'Tracks in one source generation contain different browser receipt claims.');
  const browserReceiptClaim = receiptClaims[0] || null;
  const receiptClaimHash = sha256Hex(stableJson(receiptClaims));
  const idempotencySource = sourceGenerationId || takeInputs.map(({ trackId }) => trackId).sort().join('|');
  const idempotencyKey = `local-library:${sha256Hex(`${projectId}:${songId}:${idempotencySource}`).slice(0, 48)}`;
  const generationId = stableUuid(`service-road:${idempotencyKey}`);
  const metadataSnapshots = takeInputs.map(({ track, trackId }) => ({ trackId, snapshot: track.metadataSnapshot || {} }));
  const sourceTrackClaims = takeInputs.map(({ track, trackId }) => ({
    trackId,
    trust: track.submittedRequestObserved === true ? 'browser_reported_request_claim' : 'browser_local_track_metadata',
    submittedRequestObserved: track.submittedRequestObserved === true,
    submittedRequestClaim: track.submittedRequest && typeof track.submittedRequest === 'object' && !Array.isArray(track.submittedRequest) ? track.submittedRequest : null,
    sourceLyrics: typeof track.sourceLyrics === 'string' ? track.sourceLyrics : null,
    sourceOptions: track.sourceOptions && typeof track.sourceOptions === 'object' && !Array.isArray(track.sourceOptions) ? track.sourceOptions : null,
    sourceSeed: track.sourceSeed ?? null,
    sourceModelId: typeof track.sourceModelId === 'string' ? track.sourceModelId : track.modelId || null
  }));
  const requestJson = request || { source: 'browser_indexeddb_track', exactSubmittedRequestAvailable: false };
  const timingEvidence = takeInputs.map(({ trackId, track }) => ({ trackId, timing: track.timing && typeof track.timing === 'object' ? track.timing : {} }));
  const firstTiming = first.track.timing && typeof first.track.timing === 'object' ? first.track.timing : {};
  const wallMs = Number(firstTiming.wall_ms);
  const rtf = Number(firstTiming.rtf);
  const requestHash = localImportRequestHash({
    projectId, songId, sourceGenerationId, requestJson, submittedRequestSha256,
    receiptClaimHash,
    sourceTimestamps: { submittedAt: submittedAt?.toISOString() || null, completedAt: completedAt?.toISOString() || null },
    timingEvidence,
    sourceTrackClaims,
    takes: takeInputs.map(({ trackId, title, createdAt, track, audio, scoreAssetId, receiptAssetId, otherAssetIds }) => ({
      trackId, title, createdAt: createdAt.toISOString(), modelId: track.modelId || null,
      audioSha256: audio.sha256, scoreAssetId, receiptAssetId, otherAssetIds,
      metadataSnapshot: track.metadataSnapshot || {}
    }))
  });
  const takes = takeInputs.map(({ trackId, title, createdAt, audioAssetId, scoreAssetId, receiptAssetId }) => ({
    takeId: stableUuid(`service-road:${idempotencyKey}:take:${trackId}`),
    takeName: title,
    createdAt,
    createdAtSource: 'browser_track_created',
    audioAssetId,
    scoreAssetId,
    receiptAssetId
  }));
  let imported;
  try {
    imported = await importCompletedGeneration({
    generationId,
    projectId,
    songId,
    idempotencyKey,
    requestHash,
    requestJson,
    submittedSettings: {
      source: { kind: 'browser_indexeddb_tracks', database: 'service-road-library', version: 2, sourceGenerationId: sourceGenerationId || null, trackIds: takeInputs.map(({ trackId }) => trackId), originalTrackCreatedAt: takeInputs.map(({ createdAt }) => createdAt.toISOString()), generationTimestamps: { submittedAt: submittedAt?.toISOString() || null, startedAt: null, completedAt: completedAt?.toISOString() || null }, generationTimestampTrust: 'browser-reported; not engine-verified' },
      requestFidelity: !sameObservedRequest
        ? observed.some(Boolean) ? 'browser-request-claims-conflicting-or-incomplete' : 'exact-submitted-request-not-available'
        : requestHashClaimMatched ? 'browser-reported-request-hash-claim-matched'
          : 'browser-reported-request-rehashed-during-import',
      submittedRequest: sameObservedRequest ? first.track.submittedRequest : null,
      sourceTrackClaims,
      browserReceiptClaim: browserReceiptClaim,
      receiptTrust: 'unverified-browser-import',
      receiptClaimHash,
      metadataSnapshots
    },
    submittedRequestSha256,
    submittedAbcSha256,
    renderer: {
      name: 'Unverified browser-library renderer provenance',
      modelId: 'unknown',
      backend: 'unknown',
      revision: 'unknown',
      imageDigest: 'unknown',
      configuration: { imported: true, source: 'browser_indexeddb_tracks', receiptTrust: 'unverified-browser-import' }
    },
    receipt: null,
    evidenceClass: 'unverified_browser_import',
    submittedAt,
    completedAt,
    wallMs: Number.isFinite(wallMs) && wallMs > 0 ? wallMs : null,
    audioDurationMs: first.audio.durationMs,
    rtf: Number.isFinite(rtf) && rtf > 0 ? rtf : null,
    takes,
      otherAssetIds: [...new Set(takeInputs.flatMap(({ otherAssetIds }) => otherAssetIds))]
    });
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'Acceptance import key already exists with different evidence.') {
      throw new HttpError(409, 'import_conflict', 'This source-generation import key is already bound to a different selected Track set.');
    }
    throw cause;
  }
  return { generationId: imported.generationId, reused: imported.reused, statusUrl: `/control/v1/generations/${imported.generationId}`, resultUrl: `/control/v1/generations/${imported.generationId}/result`, takeCount: takes.length };
}

async function route(request, response) {
  const url = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
  await authorizeRequest(request);

  if (url.pathname === '/v1/waveform-capabilities' || /^\/v1\/songs\/[^/]+\/waveform-jobs(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 32 * 1024) : undefined;
    const result = await dispatchWaveformRoute({ method: request.method, pathname: url.pathname, body, query: Object.fromEntries(url.searchParams), idempotencyKey: request.headers['idempotency-key'], identity: request.identity });
    if (result) return json(response, result.status, result.body);
  }

  if (url.pathname === '/v1/continuation-capabilities' || /^\/v1\/songs\/[^/]+\/continuation-jobs(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 1024 * 1024) : undefined;
    const result = await dispatchContinuationRoute({ method: request.method, pathname: url.pathname, body, query: Object.fromEntries(url.searchParams), idempotencyKey: request.headers['idempotency-key'], identity: request.identity });
    if (result) return json(response, result.status, result.body);
  }

  // Owner-authorized observation, including while dispatch is disabled. Keep
  // before route dispatchers and never notify the worker from this read.
  if (request.method === 'GET' && url.pathname === '/v1/operations/queue-readiness') {
    if (url.search) throw new HttpError(400, 'invalid_request', 'Queue readiness is an unfiltered bounded inventory; query parameters are not supported.');
    return json(response, 200, await getQueueReadiness({ dispatchEnabled: providerDispatchEnabled() }));
  }

  if (/^\/v1\/songs\/[^/]+\/production-decisions(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16 * 1024) : undefined;
    const result = await dispatchProductionRoute({method:request.method,pathname:url.pathname,body,idempotencyKey:request.headers['idempotency-key'],query:Object.fromEntries(url.searchParams),identity:request.identity});
    if(result)return json(response,result.status,result.body,result.headers);
  }
  if (/^\/v1\/songs\/[^/]+\/production-composition(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16 * 1024) : undefined;
    const result = await dispatchProductionCompositionRoute({method:request.method,pathname:url.pathname,body});
    if(result)return json(response,result.status,result.body);
  }
  if (/^\/v1\/songs\/[^/]+\/recordings$/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 1024 * 1024) : undefined;
    const result = await dispatchRecordingCaptureRoute({method:request.method,pathname:url.pathname,body,query:Object.fromEntries(url.searchParams)});
    if(result)return json(response,result.status,result.body);
  }
  if (url.pathname==='/v1/audio-transform-capability'||/^\/v1\/songs\/[^/]+\/audio-transforms(?:\/|$)/.test(url.pathname)) {
    const body=request.method==='POST'?await readJson(request,16*1024):undefined;
    const result=await dispatchAudioTransformRoute({method:request.method,pathname:url.pathname,body,idempotencyKey:request.headers['idempotency-key']});
    if(result)return json(response,result.status,result.body);
  }
  if (/^\/v1\/songs\/[^/]+\/protections(?:\/edit)?$/.test(url.pathname)) {
    const body=request.method==='POST'?await readJson(request,16*1024):undefined;
    const result=await dispatchSongProtectionRoute({method:request.method,pathname:url.pathname,body});
    if(result){json(response,result.status,result.body);return;}
  }

  if (/^\/v1\/songs\/[^/]+\/vocal-alignment(?:\/|$)/.test(url.pathname)) {
    const body=request.method==='POST'?await readJson(request,1024*1024):undefined;
    const result=await dispatchVocalAlignmentRoute({method:request.method,pathname:url.pathname,body});
    if(result)return json(response,result.status,result.body);
  }
  if (/^\/v1\/songs\/[^/]+\/production-stages(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16 * 1024) : undefined;
    const result = await dispatchProductionStageRoute({method:request.method,pathname:url.pathname,body,idempotencyKey:request.headers['idempotency-key'],query:Object.fromEntries(url.searchParams)});
    if(result)return json(response,result.status,result.body);
  }
  if (/^\/v1\/songs\/[^/]+\/references\/[^/]+\/perception-imports(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16 * 1024) : undefined;
    const result = await dispatchExternalAudioPerceptionRoute({method:request.method,pathname:url.pathname,body});
    if(result)return json(response,result.status,result.body);
  }
  if (/^\/v1\/songs\/[^/]+\/references\/[^/]+\/perception(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16 * 1024) : undefined;
    const result = await dispatchAudioPerceptionRoute({method:request.method,pathname:url.pathname,body,idempotencyKey:request.headers['idempotency-key']});
    if(result)return json(response,result.status,result.body);
  }
  const partList = url.pathname.match(/^\/v1\/songs\/([^/]+)\/part-list$/);
  if (partList && request.method === 'POST') {
    if (!await getSong(requireUuid(partList[1], 'songId'))) throw new HttpError(404, 'not_found', 'Song was not found.');
    const body = await readJson(request, 64 * 1024);
    try { return json(response, 200, { partList: partListFromRequest(body ?? {}) }); }
    catch (error) { if (error instanceof TypeError) throw new HttpError(400, 'invalid_part_list_request', error.message); throw error; }
  }
  if (await dispatchStemApi({ request, response, url, notifyWorker })) return;
  // Transcriptions can start a notes-first YuE2 render, so they sit with the dispatching routes.
  if (/^\/v1\/songs\/[^/]+\/audio-transcriptions(?:\/|$)/.test(url.pathname)) {
    const body = request.method === 'POST' ? await readJson(request, 16*1024*1024) : undefined;
    const result = await dispatchAudioTranscriptionRoute({method:request.method,pathname:url.pathname,body,query:Object.fromEntries(url.searchParams)},{notifyWorker});
    if(result)return json(response,result.status,result.body);
  }
  if (await dispatchArrangementApi({ request, response, url })) return;
  if (await dispatchAudioApi({ request, response, url })) return;
  if (/^\/v1\/songs\/[^/]+\/(references|plan-review|musical-plan|composition-runs)(?:\/|$)/.test(url.pathname)) {
    const proofRestore=/^\/v1\/songs\/[^/]+\/composition-runs\/[^/]+\/(?:restore-correction-proof|restore-selection-proof)$/.test(url.pathname);
    const body = request.method === 'POST' ? await readJson(request,proofRestore?16*1024*1024:jsonLimit) : undefined;
    const result = await dispatchPhaseARoute({ method: request.method, pathname: url.pathname, query: Object.fromEntries(url.searchParams), body, idempotencyKey: request.headers['idempotency-key'] });
    if (result) return json(response, result.status, result.body);
  }
  if (url.pathname.includes('/coproducer/')) {
    const hasRequestBody = Number(request.headers['content-length'] || 0) > 0 || Boolean(request.headers['transfer-encoding']);
    const body = request.method === 'POST' && hasRequestBody ? await readJson(request) : undefined;
    const result = await dispatchCoproducerRoute({ method: request.method, pathname: url.pathname, body, query: Object.fromEntries(url.searchParams), idempotencyKey: request.headers['idempotency-key'], identity: request.identity }, {
      getSong,
      getSongPlan,
      beginCoproducerRequest: coproducerRepository.beginCoproducerRequest,
      recordCoproducerNotice: coproducerRepository.recordCoproducerNotice,
      saveCoproducerProposal: coproducerRepository.saveCoproducerProposal,
      getCoproducerHistory: coproducerRepository.getCoproducerHistory,
      listConversationAudioRecords: coproducerRepository.listConversationAudioRecords,
      applyCoproducerProposal: coproducerRepository.applyCoproducerProposal,
      dismissCoproducerProposal: coproducerRepository.dismissCoproducerProposal
    }, { notifyWorker });
    if (result) return json(response, result.status, result.body);
  }
  if (url.pathname.includes('/preview-sets') || url.pathname.includes('/canonical-preview-sets')) {
    const body = ['POST', 'PUT'].includes(request.method) ? await readJson(request) : undefined;
    const result = await dispatchPreviewRoute({
      method: request.method,
      pathname: url.pathname,
      body,
      idempotencyKey: request.headers['idempotency-key']
    }, previewRepository, notifyWorker);
    if (result) return json(response, result.status, result.body);
  }
  if (url.pathname.includes('/commits') || url.pathname.endsWith('/evaluation')) {
    const body = ['POST', 'PUT'].includes(request.method) ? await readJson(request) : undefined;
    const result = await dispatchCommitRoute({ method: request.method, pathname: url.pathname, query: Object.fromEntries(url.searchParams), body, idempotencyKey: request.headers['idempotency-key'] }, {
      getSong,
      getSongPlan,
      getAsset,
      isSongAssetLinked,
      listPreviewSets: previewRepository.listPreviewSets,
      getPreviewSet: previewRepository.getPreviewSet,
      listAudioWorkbench,
      ...commitRepository
    }, notifyWorker, config);
    if (result) return json(response, result.status, result.body);
  }

  if (request.method === 'GET' && url.pathname === '/healthz') {
    return json(response, 200, { status: 'ok', service: 'service-road-control-plane', rendererCalls: 0, dispatchDisabled: !providerDispatchEnabled(), composerDispatchDisabled: !composerDispatchEnabled(), workerWake: workerNotifier.status() });
  }
  if (request.method === 'GET' && url.pathname === '/v1/projects') {
    return json(response, 200, { projects: await listProjects() });
  }
  if (request.method === 'GET' && url.pathname === '/v1/songs') {
    return json(response, 200, { songs: await listAllSongs() });
  }
  const songByIdMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)$/);
  if (request.method === 'GET' && songByIdMatch) {
    const song = await getSong(requireUuid(songByIdMatch[1], 'songId'));
    if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
    return json(response, 200, { song });
  }
  const projectSongsMatch = url.pathname.match(/^\/v1\/projects\/([^/]+)\/songs$/);
  if (request.method === 'GET' && projectSongsMatch) {
    const projectId = requireUuid(projectSongsMatch[1], 'projectId');
    return json(response, 200, { songs: await listSongs(projectId) });
  }
  if (request.method === 'POST' && url.pathname === '/v1/projects') {
    const body = await readJson(request);
    const project = await createProject({ name: requireName(body?.name), externalKey: optionalExternalKey(body?.externalKey), description: typeof body?.description === 'string' ? body.description.slice(0, 2000) : null });
    return json(response, 201, { project });
  }
  const songMatch = url.pathname.match(/^\/v1\/projects\/([^/]+)\/songs$/);
  if (request.method === 'POST' && songMatch) {
    const projectId = requireUuid(songMatch[1], 'projectId');
    const body = await readJson(request);
    const song = await createSong({ projectId, name: requireName(body?.name), externalKey: optionalExternalKey(body?.externalKey), description: typeof body?.description === 'string' ? body.description.slice(0, 2000) : null });
    if (!song) throw new HttpError(404, 'not_found', 'Project was not found.');
    return json(response, 201, { song });
  }
  const songRenameMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)$/);
  if (request.method === 'PATCH' && songRenameMatch) {
    const song = await renameSong({ id: requireUuid(songRenameMatch[1], 'songId'), name: requireName((await readJson(request))?.name) });
    if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
    return json(response, 200, { song });
  }
  if (request.method === 'POST' && url.pathname === '/v1/assets') return ingestAsset(request, response, url);
  const assetContentMatch = url.pathname.match(/^\/v1\/assets\/([^/]+)\/content$/);
  if (request.method === 'GET' && assetContentMatch) return serveAssetContent(request, response, requireUuid(assetContentMatch[1], 'assetId'));
  const assetMatch = url.pathname.match(/^\/v1\/assets\/([^/]+)$/);
  if (request.method === 'GET' && assetMatch) {
    const asset = await getAsset(requireUuid(assetMatch[1], 'assetId'));
    if (!asset) throw new HttpError(404, 'not_found', 'Asset was not found.');
    return json(response, 200, { asset: publicAsset(asset) });
  }
  if (request.method === 'POST' && ['/v1/imports/local-track', '/v1/imports/local-generation'].includes(url.pathname)) {
    const body = await readJson(request);
    const result = await importBrowserTracks(body);
    return json(response, result.reused ? 200 : 201, result);
  }
  if (request.method === 'POST' && url.pathname === '/v1/generations') {
    assertProviderDispatchEnabled();
    if (!config.rendererUrl || !config.rendererRevision || !config.rendererImageDigest) {
      throw new HttpError(503, 'renderer_not_configured', 'Pin the accepted T4 renderer URL, revision, and image digest before accepting generation requests.');
    }
    const body = await readJson(request);
    const input = validateGenerationInput(body, request.headers['idempotency-key']);
    const rendererCapabilities = assessRendererCapabilities(input.request);
    const generationId = input.generationId || newId();
    const rendererPayload = rendererRequest(generationId, input.request, config.rendererModelId);
    const requestJson = input.request;
    const submittedSettings = {
      model: config.rendererModelId,
      client_generation_id: generationId,
      request: input.request,
      submitted_request_sha256: rendererPayload.submitted_request_sha256,
      ...(rendererPayload.submitted_abc_sha256 ? { submitted_abc_sha256: rendererPayload.submitted_abc_sha256 } : {})
    };
    const { result: saved, workerWake } = await persistWithQueueWake(() => createGeneration({
      input,
      generationId,
      requestJson,
      submittedSettings,
      renderer: {
        name: 'Accepted Service Road T4 YuE2 renderer',
        modelId: config.rendererModelId,
        backend: 'cuda',
        revision: config.rendererRevision,
        imageDigest: config.rendererImageDigest,
        configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true }
      },
      submittedRequestSha256: rendererPayload.submitted_request_sha256,
      submittedAbcSha256: rendererPayload.submitted_abc_sha256 || null
    }), notifyWorker);
    if (saved.conflict) throw new HttpError(409, 'idempotency_conflict', 'This Idempotency-Key is already bound to a different request.');
    if (saved.missingSong) throw new HttpError(404, 'not_found', 'Song does not belong to the selected project.');
    const job = await getJobForGeneration(saved.generation.id);
    return json(response, saved.reused ? 200 : 202, {
      generation: { ...saved.generation, request: undefined },
      job,
      reused: saved.reused,
      workerWake,
      rendererCapabilities,
      statusUrl: `/control/v1/generations/${saved.generation.id}`,
      resultUrl: `/control/v1/generations/${saved.generation.id}/result`
    });
  }
  if (request.method === 'POST' && url.pathname === '/v1/renderer/capabilities') {
    const body = await readJson(request);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !body.request || typeof body.request !== 'object' || Array.isArray(body.request)) {
      throw new HttpError(400, 'invalid_renderer_capability_request', 'Request must include a renderer request object.');
    }
    const targetDurationSeconds = body.targetDurationSeconds == null ? null : Number(body.targetDurationSeconds);
    if (targetDurationSeconds != null && (!Number.isFinite(targetDurationSeconds) || targetDurationSeconds <= 0)) {
      throw new HttpError(400, 'invalid_target_duration', 'targetDurationSeconds must be a positive finite number.');
    }
    return json(response, 200, {
      rendererCapabilities: assessRendererCapabilities(body.request, { targetDurationSeconds })
    });
  }
  const generationResultMatch = url.pathname.match(/^\/v1\/generations\/([^/]+)\/result$/);
  if (request.method === 'GET' && generationResultMatch) {
    const id = requireUuid(generationResultMatch[1], 'generationId');
    const result = await getGenerationResult(id);
    if (!result) throw new HttpError(404, 'not_found', 'Generation was not found.');
    if (result.generation.status === 'queued') void notifyWorker();
    if (!['succeeded', 'failed'].includes(result.generation.status)) throw new HttpError(409, 'generation_pending', 'Generation has not completed yet.', { status: result.generation.status });
    return json(response, 200, result);
  }
  const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)$/);
  if (request.method === 'GET' && jobMatch) {
    const job = await getJob(requireUuid(jobMatch[1], 'jobId'));
    if (!job) throw new HttpError(404, 'not_found', 'Job was not found.');
    return json(response, 200, { job });
  }
  const takesMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/takes$/);
  if (request.method === 'GET' && takesMatch) {
    const songId = requireUuid(takesMatch[1], 'songId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    return json(response, 200, { takes: await listSongTakes(songId) });
  }
  const scoresMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/scores$/);
  if (request.method === 'GET' && scoresMatch) {
    const songId = requireUuid(scoresMatch[1], 'songId');
    if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    return json(response, 200, { scores: await listSongScores(songId) });
  }
  if (request.method === 'POST' && /^\/v1\/songs\/[^/]+\/exports$/.test(url.pathname)) {
    const controller = new AbortController();
    const abort = () => { if (!response.writableEnded) controller.abort(new Error('Export client disconnected.')); };
    response.once('close', abort);
    try {
      const result = await dispatchSongExportRoute({ method: request.method, pathname: url.pathname, body: await readJson(request), signal: controller.signal });
      response.writeHead(result.status, result.headers); response.end(result.body);
    } finally { response.removeListener('close', abort); }
    return;
  }
  const songPlanMidiMatch = url.pathname.match(/^\/v1\/songs\/[^/]+\/plan\/midi$/);
  if (request.method === 'GET' && songPlanMidiMatch) {
    const result = await dispatchSongPlanMidiRoute({
      method: request.method,
      pathname: url.pathname,
      revisionId: url.searchParams.get('revisionId')
    }, { getSong, getSongPlan });
    if (result) {
      response.writeHead(result.status, result.headers);
      response.end(result.body);
      return;
    }
  }
  if(url.pathname==='/v1/performers'||/^\/v1\/songs\/[^/]+\/performer-assignments$/.test(url.pathname)||/^\/v1\/songs\/[^/]+\/performances(?:\/[^/]+(?:\/(?:cancel|apply|recover))?)?$/.test(url.pathname)){
    const hasBody=Number(request.headers['content-length']||0)>0||Boolean(request.headers['transfer-encoding']);
    const body=request.method==='POST'&&hasBody?await readJson(request):undefined;
    const needsCatalog=url.pathname==='/v1/performers'||(request.method==='POST'&&(url.pathname.endsWith('/performances')||url.pathname.endsWith('/recover')||url.pathname.endsWith('/performer-assignments')));
    const catalog=needsCatalog?()=>loadPerformanceCatalog():{enabled:false,profiles:[]};
    const result=await dispatchPartPerformanceRoute({method:request.method,pathname:url.pathname,body,idempotencyKey:request.headers['idempotency-key']},{getSong,getSongPlan,appendSongPlanRevision,...partPerformanceRepository},catalog,()=>performanceNotifier.kick());
    if(result)return json(response,result.status,result.body);
  }
  const songPlanMatch = url.pathname.match(/^\/v1\/songs\/[^/]+\/plan(?:\/(?:revisions|performance-source|effective-schedule|alternatives\/[^/]+\/edits))?$/);
  if (songPlanMatch) {
    const hasRequestBody = Number(request.headers['content-length'] || 0) > 0 || Boolean(request.headers['transfer-encoding']);
    const body = request.method === 'POST' && (url.pathname.endsWith('/revisions') || hasRequestBody) ? await readJson(request) : undefined;
    const result = await dispatchSongPlanRoute({ method: request.method, pathname: url.pathname, body, query: {revisionId: url.searchParams.get('revisionId')} }, {
      getSong,
      getSongPlan,
      createSongPlan,
      appendSongPlanRevision
    });
    if (result) return json(response, result.status, result.body);
  }
  const generationMatch = url.pathname.match(/^\/v1\/generations\/([^/]+)$/);
  if (request.method === 'GET' && generationMatch) {
    const generation = await getGenerationById(requireUuid(generationMatch[1], 'generationId'));
    if (!generation) throw new HttpError(404, 'not_found', 'Generation was not found.');
    if (generation.status === 'queued') void notifyWorker();
    const { request: submittedRequest, ...safe } = generation;
    return json(response, 200, { generation: safe });
  }
  throw new HttpError(404, 'not_found', 'Route was not found.');
}

const publicPathSegments = new Set([
  'healthz', 'v1', 'projects', 'songs', 'assets', 'content', 'imports', 'exports',
  'operations', 'queue-readiness',
  'local-track', 'local-generation', 'generations', 'result', 'jobs',
  'takes', 'scores', 'plan', 'revisions', 'performance-source', 'performers', 'performances', 'cancel', 'recover', 'midi', 'coproducer', 'proposals', 'history', 'audio-workbench', 'audio-sources',
  'audio-regions', 'flips', 'audio-flip-sets', 'decision', 'arrangement', 'render', 'renders', 'preview-sets', 'apply', 'commits', 'preflight', 'evaluation'
]);

function sanitizedRoute(urlValue) {
  let pathname = '/';
  try { pathname = new URL(urlValue || '/', 'http://127.0.0.1').pathname; } catch {}
  return pathname.split('/').map(segment => publicPathSegments.has(segment) ? segment : segment ? ':id' : '').join('/') || '/';
}

const server = createServer(async (request, response) => {
  const startedAt = performance.now();
  try { await route(request, response); }
  catch (error) {
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : undefined);
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    const code = error instanceof HttpError ? error.code : 'internal_error';
    const message = error instanceof HttpError ? error.message : 'Control-plane request failed.';
    if (!(error instanceof HttpError)) {
      const errorName = String(error?.code || error?.name || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
      process.stderr.write(`api_error=${errorName || 'unknown'}\n`);
    }
    json(response, status, { error: { code, message, ...(error instanceof HttpError && error.details ? { details: error.details } : {}) } });
  } finally {
    const durationMs = Math.max(0, Math.round((performance.now() - startedAt) * 10) / 10);
    process.stdout.write(`api_request method=${request.method || 'UNKNOWN'} route=${sanitizedRoute(request.url)} status=${response.statusCode || 500} duration_ms=${durationMs}\n`);
  }
});

server.listen(config.apiPort, config.apiHost, () => {
  process.stdout.write(`control_api_listening=${config.apiHost}:${config.apiPort}\n`);
  // Recovers a committed SQL enqueue if the previous API died before notifying.
  workerNotifier.kick();
  performanceNotifier.kick();
});

async function shutdown() {
  workerNotifier.stop();
  performanceNotifier.stop();
  server.close(() => process.exit(0));
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
