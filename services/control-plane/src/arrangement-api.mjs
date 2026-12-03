import { createHash } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HttpError, requireUuid, stableJson, sha256Hex } from './domain.mjs';
import { downloadBlob } from './blob.mjs';
import { persistFileAsset } from './asset-store.mjs';
import { assertProductionArrangementApplicationInTransaction, retainArrangementProductionCandidate, findArrangementRender, getValidatedArrangementSource, listArrangementRenders, registerArrangementRender } from './arrangement-repository.mjs';
import { ARRANGEMENT_HEADROOM_POLICY, compileArrangementRender, renderArrangementToFile } from './arrangement-renderer.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { assertSavedRecordingProof, prepareProtectedRecordingProof, recordingProtectionCapabilities, verifyProtectedRecordingProof } from './arrangement-recording-protection.mjs';

import { getSongPlan, appendSongPlanRevision } from './song-plan-repository.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { productionHash } from './production-decision.mjs';
import { compileExistingArrangementProduction, materializeProductionArrangement } from './production-compiler.mjs';

const tempRoot = path.join(tmpdir(), 'service-road-arrangement-renders');
const maxRequestBytes = 16 * 1024;
const maxOutputBytes = 1024 * 1024 * 1024;
const maxInputBytes = 2 * 1024 * 1024 * 1024;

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

async function readRenderRequest(request, { apply = false } = {}) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxRequestBytes) throw new HttpError(413, 'body_too_large', 'Arrangement render request exceeds the size limit.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'invalid_json', 'Request body must be a JSON object.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['planRevisionId', ...(apply ? ['productionDecisionHash'] : [])].includes(key))) {
    throw new HttpError(400, 'invalid_arrangement_render', 'Provide only planRevisionId for the saved arrangement render.');
  }
  if (apply && !/^[a-f0-9]{64}$/.test(body.productionDecisionHash ?? '')) throw new HttpError(400, 'invalid_production_apply', 'Keep requires the exact saved production decision hash.');
  return { planRevisionId: requireUuid(body.planRevisionId, 'planRevisionId'), ...(apply ? { productionDecisionHash: body.productionDecisionHash } : {}) };
}

async function hashFile(pathname) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(pathname)) hash.update(chunk);
  return { sha256: hash.digest('hex'), byteCount: Number((await stat(pathname)).size) };
}

function exactByteCountGuard(expectedBytes) {
  let receivedBytes = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      receivedBytes += chunk.length;
      if (receivedBytes > expectedBytes || receivedBytes > maxInputBytes) {
        callback(new HttpError(502, 'arrangement_source_size_mismatch', 'A downloaded arrangement source exceeded its saved byte count.'));
        return;
      }
      callback(null, chunk);
    },
    flush(callback) {
      if (receivedBytes !== expectedBytes) callback(new HttpError(502, 'arrangement_source_size_mismatch', 'A downloaded arrangement source did not match its saved byte count.'));
      else callback();
    }
  });
}

function renderSourceError(result) {
  if (result?.missingRevision) return new HttpError(404, 'not_found', 'Plan revision was not found for this Song.');
  if (result?.arrangementMissing) return new HttpError(409, 'arrangement_not_saved', 'Save an arrangement in this Plan revision before rendering it.');
  if (result?.invalidPlanAsset) return new HttpError(409, 'arrangement_source_changed', 'A saved arrangement source no longer matches its Song, hash, decoded frames, or lineage.', result.invalidPlanAsset);
  if (result?.invalidPlan) return new HttpError(409, 'arrangement_plan_invalid', 'The selected Plan revision is not structurally valid.');
  return null;
}

export function createArrangementOperations(overrides = {}) {
  const downloadAudio = overrides.downloadBlob ?? downloadBlob;
  const persistAudioAsset = overrides.persistFileAsset ?? persistFileAsset;
  const getSavedSource = overrides.getValidatedArrangementSource ?? getValidatedArrangementSource;
  const findSavedRender = overrides.findArrangementRender ?? findArrangementRender;
  const listSavedRenders = overrides.listArrangementRenders ?? listArrangementRenders;
  const registerSavedRender = overrides.registerArrangementRender ?? registerArrangementRender;
  const renderToFile = overrides.renderArrangementToFile ?? renderArrangementToFile;
  const renderTempRoot = overrides.tempRoot ?? tempRoot;
  const loadPlan = overrides.getSongPlan ?? getSongPlan;
  const appendPlan = overrides.appendSongPlanRevision ?? appendSongPlanRevision;
  const retainCandidate = overrides.retainArrangementProductionCandidate ?? retainArrangementProductionCandidate;
  const productionRuntime = overrides.productionRuntime ?? {};

  function producerCompilation(songId, saved) {
    if (!saved.document?.production || !saved.currentRevisionId) throw new HttpError(409, 'production_decision_missing', 'Save explicit production choices on the current Song before preparing an arrangement audition.');
    if (requireUuid(saved.currentRevisionId, 'currentRevisionId') !== requireUuid(saved.planRevisionId, 'planRevisionId')) throw new HttpError(409, 'production_compilation_stale', 'Producer arrangement work must use the current Song revision.');
    return compileExistingArrangementProduction({ source: { songId, baseRevisionId: saved.planRevisionId, reviewedBaseRevisionId: saved.parentRevisionId, document: saved.document, references: saved.references ?? [], planReview: saved.planReview ?? null }, validatedArrangementSource: saved, runtime: productionRuntime });
  }
  async function validateProducerAdmission(songId, planRevisionId, expectedHash) {
    const saved = await getSavedSource(songId, planRevisionId, { production: true }), error = renderSourceError(saved); if (error) throw error;
    const report = producerCompilation(songId, saved);
    if (report.contentHash !== expectedHash) throw new HttpError(409, 'production_compilation_changed', 'Source selections, Song revision, review or capability evidence changed since preflight.');
    if (report.status !== 'executable') throw new HttpError(409, 'production_compilation_blocked', 'Resolve the retained producer requirements before arrangement rendering.', { productionCompilation: report });
    return { saved, report };
  }
  async function applyProductionArrangement(request, response, songId) {
    const input = await readRenderRequest(request, { apply: true }), current = await loadPlan(songId);
    if (!current?.currentRevision) throw new HttpError(404, 'not_found', 'Song Plan was not found.');
    const revision = current.currentRevision, application = revision.document.production?.application;
    if (requireUuid(revision.id, 'revision.id') !== input.planRevisionId) {
      if (application?.originalDecisionHash === input.productionDecisionHash && requireUuid(application.appliedFromRevisionId, 'appliedFromRevisionId') === input.planRevisionId
        && revision.parentRevisionId && requireUuid(revision.parentRevisionId, 'parentRevisionId') === input.planRevisionId && application.afterArrangementHash === productionHash(revision.document.arrangement)) {
        json(response, 200, { applied: true, reused: true, plan: current, application }); return true;
      }
      throw new HttpError(409, 'stale_plan_revision', 'The Song changed before these source edits could be kept.');
    }
    if (!revision.document.production || productionHash(revision.document.production) !== input.productionDecisionHash) throw new HttpError(409, 'production_decision_changed', 'Review the exact currently saved source-edit decision before Keep.');
    const saved = await getSavedSource(songId, input.planRevisionId, { production: true, allowMissingArrangement: true });
    if (saved.missingRevision || saved.invalidPlan || saved.invalidPlanAsset || !saved.document || !saved.currentRevisionId) throw new HttpError(409, 'production_source_changed', 'The source transaction could not validate this exact Song and original assets.');
    if (requireUuid(saved.currentRevisionId, 'currentRevisionId') !== input.planRevisionId || stableJson(saved.document) !== stableJson(revision.document)) throw new HttpError(409, 'stale_plan_revision', 'The Song changed while validating the original source material.');
    const materialized = materializeProductionArrangement({ source: { songId, baseRevisionId: input.planRevisionId, reviewedBaseRevisionId: saved.parentRevisionId, document: saved.document, references: saved.references ?? [], planReview: saved.planReview ?? null } });
    const document = validateSongPlanDocument(materialized.afterDocument);
    const result = await appendPlan({ songId, baseRevisionId: input.planRevisionId, document, origin: 'user_edit', summary: 'Kept the reviewed production source edits' }, {
      beforeWrite: ({ tx, Sql, currentPlan, document }) => assertProductionArrangementApplicationInTransaction({ tx, Sql, currentPlan, document, songId, productionDecisionHash: input.productionDecisionHash })
    });
    if (result?.stale) throw new HttpError(409, 'stale_plan_revision', 'The Song changed before the source edits could be saved.');
    if (result?.invalidPlanAsset || result?.invalidPlanContext) throw new HttpError(409, 'production_source_changed', 'An original asset, source interval or Song reference changed before Keep.', result.invalidPlanAsset ?? result.invalidPlanContext);
    if (!result?.currentRevision?.id) throw new HttpError(500, 'production_apply_unconfirmed', 'The source edit did not return a confirmed saved Song revision.');
    json(response, 201, { applied: true, reused: false, plan: result, application: materialized.application }); return true;
  }

async function executeRender({ songId, planRevisionId, productionHashHeader, snapshot = null, signal, prepareOnly = false, onRendered, beforeUpload }) {
  let directory;
  try {
    signal?.throwIfAborted();
    if (productionHashHeader !== undefined && (typeof productionHashHeader !== 'string' || !/^[a-f0-9]{64}$/.test(productionHashHeader))) throw new HttpError(400, 'invalid_production_compilation_hash', 'Use the exact SHA-256 returned by arrangement preflight.');
    const admitted = productionHashHeader ? await validateProducerAdmission(songId, planRevisionId, productionHashHeader) : null;
    const productionCompilation = admitted?.report ?? null;
    const saved = snapshot ? structuredClone(snapshot) : admitted?.saved ?? await getSavedSource(songId, planRevisionId);
    const sourceError = renderSourceError(saved);
    if (sourceError) throw sourceError;
    // A saved pre-policy attempt keeps its exact historical renderer. New
    // requests pin the explicit policy in their admitted immutable snapshot.
    const headroomPolicy = snapshot ? saved.renderHeadroomPolicy ?? null : ARRANGEMENT_HEADROOM_POLICY;
    const compiled = compileArrangementRender(saved.arrangement, { headroomPolicy });
    const savedRender = await findSavedRender(songId, planRevisionId, saved.arrangement.id);
    // A new headroom request cannot be satisfied by an unmeasured old WAV,
    // and an old admitted linear request cannot borrow a newly attenuated mix.
    const existingRender = savedRender && (savedRender.headroom?.version ?? null) === headroomPolicy ? savedRender : null;
    if (existingRender) {
      assertSavedRecordingProof(saved.arrangement, existingRender);
      if (existingRender.productionDisposition) throw new HttpError(409, 'production_existing_candidate_unaccepted', 'This historical output remains an unaccepted candidate; prepare a current producer decision before another audition.', { candidate: existingRender });
      if (productionCompilation && (existingRender.sampleRateHz !== compiled.sampleRateHz || existingRender.decodedSampleCount !== compiled.totalFrames || !existingRender.asset?.id || !/^[a-f0-9]{64}$/i.test(existingRender.asset.sha256 ?? ''))) throw new HttpError(409, 'production_existing_render_mismatch', 'The historical arrangement receipt does not prove the exact compiled output identity.');
      if (prepareOnly) return { status: 200, body: { prepared: { ...existingRender, songId, sourceAssetIds: compiled.inputAssetIds, ...(productionCompilation ? { productionCompilation } : {}) } } };
      if (productionCompilation) {
        const registered = await registerSavedRender({ songId, planRevisionId, assetId: existingRender.asset.id, sourceAssetIds: compiled.inputAssetIds, arrangementId: saved.arrangement.id, sampleRateHz: existingRender.sampleRateHz, sampleCount: existingRender.decodedSampleCount, durationMs: existingRender.durationMs, channels: existingRender.channels, activeClipCount: compiled.activeClipCount, decoder: existingRender.decoder, decoderVersion: existingRender.decoderVersion, recordingProtection: existingRender.recordingProtection ?? null, headroom: existingRender.headroom ?? null, productionCompilation, productionRuntime });
        if (!registered?.registered || !registered.arrangementRenderId) throw new HttpError(500, 'production_render_registration_failed', 'The existing audio could not be bound to this exact producer receipt.');
      }
      return { status: 200, body: { render: { ...existingRender, ...(productionCompilation ? { productionCompilation } : {}) } } };
    }
    const requiredAssetIds = new Set(compiled.inputAssetIds.map(assetId => assetId.toLowerCase()));
    const activeAssets = saved.assets.filter(item => requiredAssetIds.has(String(item.id).toLowerCase()));
    const activeInputBytes = activeAssets.reduce((total, asset) => total + Number(asset.byteCount), 0);
    if (activeAssets.length !== requiredAssetIds.size || activeAssets.some(asset => !Number.isSafeInteger(Number(asset.byteCount)) || Number(asset.byteCount) < 1)
        || activeInputBytes > maxInputBytes) {
      throw new HttpError(413, 'arrangement_sources_too_large', 'The active arrangement audio sources exceed the 2 GiB local render input limit.');
    }
    await mkdir(renderTempRoot, { recursive: true, mode: 0o700 });
    directory = await mkdtemp(path.join(renderTempRoot, 'export-'));
    const assetPaths = new Map();
    for (const asset of saved.assets.filter(item => requiredAssetIds.has(String(item.id).toLowerCase()))) {
      signal?.throwIfAborted();
      const downloaded = await downloadAudio(asset.blobName);
      if (!downloaded.readableStreamBody) throw new HttpError(502, 'storage_error', 'A selected arrangement source returned no content stream.');
      const pathname = path.join(directory, `${asset.id}.source`);
      await pipeline(downloaded.readableStreamBody, exactByteCountGuard(Number(asset.byteCount)), createWriteStream(pathname, { flags: 'wx', mode: 0o600 }), ...(signal ? [{ signal }] : []));
      const actual = await hashFile(pathname);
      if (actual.sha256.toLowerCase() !== asset.sha256.toLowerCase() || actual.byteCount !== asset.byteCount) {
        throw new HttpError(502, 'arrangement_source_hash_mismatch', 'A downloaded audio source does not match its saved Asset hash and byte count.', { assetId: asset.id });
      }
      const decodedSource = await probeAndAnalyzeAudio(pathname, { maxBins: 1, signal });
      const sourceClaims = saved.arrangement.clips.filter(clip => clip.source.assetId.toLowerCase() === String(asset.id).toLowerCase());
      if (sourceClaims.some(clip => clip.source.sampleRateHz !== decodedSource.sampleRateHz || clip.source.endSample > decodedSource.sampleCount)) {
        throw new HttpError(409, 'arrangement_source_decode_mismatch', 'A downloaded source no longer decodes to the exact sample rate and frame bounds saved in this Plan.');
      }
      assetPaths.set(asset.id.toLowerCase(), pathname);
    }
    if (productionCompilation) await validateProducerAdmission(songId, planRevisionId, productionHashHeader);
    const protectionInput = await prepareProtectedRecordingProof({ arrangement: saved.arrangement, inputPathsByAssetId: assetPaths, signal });
    const outputPath = path.join(directory, 'arrangement.wav');
    const rendered = await renderToFile({ arrangement: saved.arrangement, compiled, inputPathsByAssetId: assetPaths, outputPath, maxOutputBytes, signal });
    const output = await hashFile(outputPath);
    if (!output.byteCount || output.byteCount > maxOutputBytes) {
      throw new HttpError(413, 'arrangement_render_too_large', 'The decoded arrangement WAV exceeds the 1 GiB saved-asset limit.');
    }
    const recordingProtection = await verifyProtectedRecordingProof({ proof: protectionInput, outputPath, outputSha256: output.sha256, signal });
    const decoded = rendered.decoded;
    const headroom = decoded.headroom ? { ...decoded.headroom, arrangementSha256: sha256Hex(stableJson(saved.arrangement)), outputSha256: output.sha256, sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount } : null;
    const prepared = { songId, planRevisionId: saved.planRevisionId, arrangementId: saved.arrangement.id,
      sourceAssetIds: rendered.inputAssetIds, activeClipCount: rendered.activeClipCount, timelineFrames: rendered.totalFrames,
      decodedSampleCount: decoded.sampleCount, durationMs: decoded.durationMs, sampleRateHz: decoded.sampleRateHz,
      channels: decoded.channels, decoder: 'ffmpeg', decoderVersion: decoded.ffmpegVersion,
      ...(headroom ? { headroom } : {}),
      ...(productionCompilation ? { productionCompilation } : {}), ...(recordingProtection ? { recordingProtection } : {}) };
    await onRendered?.({ ...prepared, output: { sha256: output.sha256, byteCount: output.byteCount, contentType: 'audio/wav' } });
    const stored = await persistAudioAsset({
      path: outputPath,
      sha256: output.sha256,
      byteCount: output.byteCount,
      contentType: 'audio/wav',
      durationMs: decoded.durationMs,
      sampleRateHz: decoded.sampleRateHz,
      channels: decoded.channels,
      metadata: {
        role: 'arrangement_render',
        ...(headroom ? { headroom } : {}),
        ...(productionCompilation ? { productionCompilation } : {}),
        ...(recordingProtection ? { recordingProtection } : {}),
        arrangementId: saved.arrangement.id,
        planRevisionId: saved.planRevisionId,
        activeClipCount: rendered.activeClipCount,
        decodedSampleCount: decoded.sampleCount,
        decodeEvidence: { decoder: 'ffmpeg', version: decoded.ffmpegVersion, sampleRateHz: decoded.sampleRateHz, channels: decoded.channels }
      },
      provenance: {
        source: 'service_road_arrangement_render',
        ...(productionCompilation ? { productionCompilation } : {}),
        songId,
        planRevisionId: saved.planRevisionId,
        arrangementId: saved.arrangement.id,
        sourceAssetIds: rendered.inputAssetIds
      }
    }, undefined, { beforeUpload });
    if (prepareOnly) return { status: 201, body: { prepared: { ...prepared, asset: { ...stored.asset, decodedSampleCount: decoded.sampleCount, contentUrl: `/control/v1/assets/${stored.asset.id}/content` } } } };
    let registration;
    try {
      registration = await registerSavedRender({
      songId,
      planRevisionId: saved.planRevisionId,
      assetId: stored.asset.id,
      sourceAssetIds: rendered.inputAssetIds,
      arrangementId: saved.arrangement.id,
      sampleRateHz: decoded.sampleRateHz,
      sampleCount: decoded.sampleCount,
      durationMs: decoded.durationMs,
      channels: decoded.channels,
      activeClipCount: rendered.activeClipCount,
      decoder: 'ffmpeg',
      decoderVersion: decoded.ffmpegVersion,
      recordingProtection, headroom,
      ...(productionCompilation ? { productionCompilation, productionRuntime } : {})
    });
    if (registration.missingRevision) throw new HttpError(409, 'arrangement_revision_changed', 'The source Plan revision is no longer available for this Song.');
    if (registration.missingAsset) throw new HttpError(502, 'arrangement_render_asset_missing', 'The rendered audio Asset could not be linked to this Song.');
    if (registration.registered !== true || !registration.arrangementRenderId) throw new HttpError(500, 'arrangement_render_registration_failed', 'The rendered WAV was created but its durable Song receipt could not be confirmed.');
    } catch (error) {
      if (!productionCompilation) throw error;
      let candidate;
      try { candidate = await retainCandidate({ songId, planRevisionId, assetId: stored.asset.id, sha256: output.sha256, byteCount: output.byteCount, productionCompilation, failureCode: error.code, sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount, durationMs: decoded.durationMs, channels: decoded.channels, activeClipCount: rendered.activeClipCount, decoderVersion: decoded.ffmpegVersion, sourceAssetIds: rendered.inputAssetIds, headroom }); }
      catch (retentionError) { throw new HttpError(500, 'production_candidate_retention_unconfirmed', 'The output was saved, but its original-revision candidate receipt could not be confirmed.', { assetId: stored.asset.id, sha256: output.sha256, planRevisionId, failureCode: error.code ?? 'registration_failed', retentionFailureCode: retentionError.code ?? 'retention_failed' }); }
      throw new HttpError(error.status ?? 409, error.code ?? 'production_registration_unconfirmed', 'The output remains an unaccepted candidate on its original Song revision; it was not applied or promoted to a successful producer render.', { candidate });
    }
    return { status: 201, body: {
      render: {
        id: registration.arrangementRenderId,
        ...(productionCompilation ? { productionCompilation } : {}),
        ...(recordingProtection ? { recordingProtection } : {}),
        arrangementId: saved.arrangement.id,
        planRevisionId: saved.planRevisionId,
        activeClipCount: rendered.activeClipCount,
        timelineFrames: rendered.totalFrames,
        ...(headroom ? { headroom } : {}),
        durationMs: decoded.durationMs,
        decodedSampleCount: decoded.sampleCount,
        sampleRateHz: decoded.sampleRateHz,
        channels: decoded.channels,
        decoder: 'ffmpeg',
        decoderVersion: decoded.ffmpegVersion,
        asset: {
          id: stored.asset.id,
          sha256: stored.asset.sha256,
          contentType: stored.asset.contentType,
          byteCount: stored.asset.byteCount,
          durationMs: stored.asset.durationMs,
          sampleRateHz: stored.asset.sampleRateHz,
          channels: stored.asset.channels,
          decodedSampleCount: decoded.sampleCount,
          contentUrl: `/control/v1/assets/${stored.asset.id}/content`
        }
      }
    } };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function dispatchArrangementApi({ request, response, url }) {
  const applyMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/production\/apply$/);
  if (applyMatch && request.method === 'POST') return applyProductionArrangement(request, response, requireUuid(applyMatch[1], 'songId'));
  const preflightMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/preflight$/);
  if (preflightMatch && request.method === 'POST') {
    const songId = requireUuid(preflightMatch[1], 'songId'), { planRevisionId } = await readRenderRequest(request);
    const saved = await getSavedSource(songId, planRevisionId, { production: true }), error = renderSourceError(saved); if (error) throw error;
    json(response, 200, { preflight: producerCompilation(songId, saved) }); return true;
  }
  const capabilitiesMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/capabilities$/);
  if (capabilitiesMatch && request.method === 'GET') {
    requireUuid(capabilitiesMatch[1], 'songId');
    json(response, 200, { recordingProtection: recordingProtectionCapabilities });
    return true;
  }
  const listMatch = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/renders$/);
  if (listMatch && request.method === 'GET') {
    const songId = requireUuid(listMatch[1], 'songId');
    const renders = await listSavedRenders(songId);
    if (renders === null) throw new HttpError(404, 'not_found', 'Song was not found.');
    json(response, 200, { renders });
    return true;
  }
  const match = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/render$/);
  if (!match) return false;
  const songId = requireUuid(match[1], 'songId');
  if (request.method !== 'POST') return false;
  const { planRevisionId } = await readRenderRequest(request);
  const result = await executeRender({ songId, planRevisionId, productionHashHeader: request.headers?.['x-production-compilation-sha256'] });
  json(response, result.status, result.body); return true;
}

  return { dispatch: dispatchArrangementApi, executeRender, getSavedSource, validateProducerAdmission };
}

// Internal low-level executor harness. The application export below never routes
// a production render POST through this synchronous execution operation.
export const createArrangementApi = overrides => createArrangementOperations(overrides).dispatch;

let durableDispatcher;
export async function dispatchArrangementApi(input) {
  durableDispatcher ??= (await import('./arrangement-render-jobs.mjs')).createDurableArrangementDispatcher({ operations: createArrangementOperations() });
  return durableDispatcher(input);
}
