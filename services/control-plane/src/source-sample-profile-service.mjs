import { SOURCE_RENDER_PREPARATION_POLICY } from './source-render-preparation.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { getAsset, getSong, getSongTakeAudioSource, isSongAssetLinked, linkSongAsset } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { getAudioRegion, getSongAudioRegionSource, saveAudioRegion } from './audio-repository.mjs';
import { getCompletedPartPerformance } from './part-performance-repository.mjs';
import { persistAsset, persistFileAsset } from './asset-store.mjs';
import { downloadBlob, putBuffer } from './blob.mjs';
import { probeAudioFormat, probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { runPerformanceProcess } from './performance-runtime.mjs';
import { SOURCE_SAMPLE_PROFILE_PREFIX, compileSourceSampleDefinition, sourceSampleProfileAssetId,
  validateSourceSampleDefinition, validateSourceSampleMapping, LEGACY_SOURCE_SELECTION_VERSION,
  PITCHED_SOURCE_SELECTION_VERSION, SOURCE_SAMPLE_REVIEW_POLICY, validateSourceSampleReviewAuthority } from './source-sample-profile.mjs';

const PROFILE_TYPE = 'application/vnd.serviceroad.source-sample-profile+json';
const ANALYSIS_TYPE = 'application/vnd.serviceroad.source-sample-analysis+json';
const SELECTION_TYPE = 'application/vnd.serviceroad.source-sample-selection+json';
const SELECTION_VERSION = LEGACY_SOURCE_SELECTION_VERSION;
const REVIEW_ANALYSIS_PREPARATION_VERSION = 'source-sample-review-analysis-preparation-v1';
const maxReceiptBytes = 8 * 1024 * 1024;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const hash = value => sha256Hex(stableJson(value));
const fail = (code, message) => { throw new HttpError(409, code, message); };
const baseDependencies = { getAsset, getSong, getSongPlan, getAudioRegion, getSongAudioRegionSource, saveAudioRegion, getSongTakeAudioSource,
  getCompletedPartPerformance, isSongAssetLinked, linkSongAsset, persistAsset, persistFileAsset, downloadBlob, putBuffer,
  probeAudioFormat, probeAndAnalyzeAudio, runProcess: runPerformanceProcess };

async function fileIdentity(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return { sha256: digest.digest('hex'), byteCount: (await stat(file)).size };
}

async function downloadExact(asset, target, deps, signal) {
  signal?.throwIfAborted();
  if (!asset?.blobName || !/^[a-f0-9]{64}$/.test(asset.sha256 ?? '') || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > 1024 ** 3) fail('source_sample_asset_invalid', 'The source has no bounded immutable storage identity.');
  const response = await deps.downloadBlob(asset.blobName, undefined, undefined, { abortSignal: signal });
  if (!response.readableStreamBody) fail('source_sample_download_unavailable', 'The saved source returned no bytes.');
  let size = 0;
  const bounded = new Transform({ transform(chunk, encoding, callback) {
    size += chunk.length; callback(size > asset.byteCount ? new Error('Source bytes exceeded the saved bound.') : null, chunk);
  } });
  await pipeline(response.readableStreamBody, bounded, createWriteStream(target, { flags: 'wx', mode: 0o600 }), ...(signal ? [{ signal }] : []));
  const identity = await fileIdentity(target);
  if (identity.sha256 !== asset.sha256 || identity.byteCount !== asset.byteCount) fail('source_sample_asset_changed', 'Downloaded source bytes differ from the immutable Asset.');
  return identity;
}

async function readReceiptAsset(asset, deps, signal) {
  if (!asset || asset.byteCount > maxReceiptBytes || asset.byteCount < 1) fail('source_sample_receipt_invalid', 'The saved source-sample receipt exceeds its bound.');
  const response = await deps.downloadBlob(asset.blobName, undefined, undefined, { abortSignal: signal });
  const stream = response.readableStreamBody;
  if (!stream) fail('source_sample_receipt_unavailable', 'The saved source-sample receipt returned no bytes.');
  let size = 0; const chunks = [];
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted(); size += chunk.length;
      if (size > asset.byteCount || size > maxReceiptBytes) fail('source_sample_receipt_invalid', 'The source-sample receipt exceeded its exact saved size.');
      chunks.push(chunk);
    }
  } finally { stream.destroy?.(); }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== asset.byteCount || sha256Hex(bytes) !== asset.sha256) fail('source_sample_receipt_changed', 'The source-sample receipt differs from its retained hash.');
  try { return JSON.parse(bytes); } catch { fail('source_sample_receipt_invalid', 'The source-sample receipt is not valid JSON.'); }
}

async function linkAndVerify(songId, asset, role, deps) {
  if (!asset?.id || !await deps.linkSongAsset({ songId, assetId: asset.id, role }) || !await deps.isSongAssetLinked(songId, asset.id)) fail('source_sample_link_unconfirmed', 'The source-sample asset has no confirmed same-Song link. Retain its bytes for reconciliation.');
  const readback = await deps.getAsset(asset.id);
  if (!readback || readback.sha256 !== asset.sha256 || readback.byteCount !== asset.byteCount || readback.contentType !== asset.contentType) fail('source_sample_asset_unconfirmed', 'The persisted source-sample asset has no matching readback.');
  return readback;
}

async function readPreparation(name, requestSha256, deps, signal, version = 'source-sample-preparation-v1') {
  let response;
  try { response = await deps.downloadBlob(name, 0, 32769, { abortSignal: signal }); }
  catch (error) { if (error?.statusCode === 404 && (!error.code || error.code === 'BlobNotFound')) return null; throw error; }
  const stream = response.readableStreamBody;
  if (!stream) fail('source_sample_preparation_unavailable', 'The retained source preparation returned no bytes.');
  let size = 0; const chunks = [];
  try { for await (const chunk of stream) { size += chunk.length; if (size > 32768) fail('source_sample_preparation_invalid', 'The source preparation receipt exceeds its bound.'); chunks.push(chunk); } }
  finally { stream.destroy?.(); }
  let receipt;
  try { receipt = JSON.parse(Buffer.concat(chunks)); } catch { fail('source_sample_preparation_invalid', 'The retained source preparation is not valid JSON.'); }
  const { receiptSha256, ...body } = receipt;
  if (receipt.version !== version || receiptSha256 !== hash(body)) fail('source_sample_preparation_changed', 'The retained source preparation receipt changed.');
  if (receipt.requestSha256 !== requestSha256) fail('source_sample_request_conflict', 'This source-preparation key already belongs to different exact source, mapping or revision inputs.');
  return receipt;
}

async function retainPreparation(name, receipt, deps, signal) {
  const body = { ...receipt, receiptSha256: hash(receipt) };
  try { await deps.putBuffer(name, Buffer.from(stableJson(body)), 'application/json', { abortSignal: signal }); }
  catch (error) {
    // A create-only conflict or lost acknowledgement may already contain this
    // exact result. Never replace another preparation or discard saved assets.
    let existing;
    try { existing = await readPreparation(name, receipt.requestSha256, deps, signal); } catch (readError) { readError.sourcePreparationWriteError = error.code ?? 'unconfirmed'; throw readError; }
    if (!existing || existing.profileId !== receipt.profileId || existing.definitionSha256 !== receipt.definitionSha256
        || existing.selectionEvidenceSha256 !== receipt.selectionEvidenceSha256 || existing.status !== receipt.status) throw error;
    return existing;
  }
  const readback = await readPreparation(name, receipt.requestSha256, deps, signal);
  if (!readback || readback.profileId !== receipt.profileId || readback.definitionSha256 !== receipt.definitionSha256
      || readback.selectionEvidenceSha256 !== receipt.selectionEvidenceSha256 || readback.status !== receipt.status) fail('source_sample_preparation_unconfirmed', 'The source preparation has no matching durable readback.');
  return readback;
}

// A small immutable request-bound receipt preserves expensive observations across
// a worker interruption. Asset rows are content-deduplicated: their provenance
// alone cannot identify the request which admitted this measurement.
async function retainReviewAnalysisPreparation(name, receipt, deps, signal) {
  const body = { ...receipt, receiptSha256: hash(receipt) };
  try { await deps.putBuffer(name, Buffer.from(stableJson(body)), 'application/json', { abortSignal: signal }); }
  catch (error) {
    const existing = await readPreparation(name, receipt.requestSha256, deps, signal, REVIEW_ANALYSIS_PREPARATION_VERSION);
    if (!existing || existing.receiptSha256 !== body.receiptSha256) throw error;
    return existing;
  }
  const existing = await readPreparation(name, receipt.requestSha256, deps, signal, REVIEW_ANALYSIS_PREPARATION_VERSION);
  if (!existing || existing.receiptSha256 !== body.receiptSha256)
    fail('source_sample_preparation_unconfirmed', 'The saved review observations have no matching immutable preparation receipt.');
  return existing;
}

async function readReviewAnalysisAssets(receipt, expected, deps, signal) {
  for (const key of ['songId', 'revisionId', 'documentSha256', 'ownerKeySha256', 'selectionPolicy', 'reviewAuthority', 'source', 'mapping'])
    if (stableJson(receipt[key]) !== stableJson(expected[key]))
      fail('source_sample_request_conflict', 'The saved review observations belong to another exact source, mapping or preview authority.');
  const sample = receipt.sample, reference = receipt.analysisAsset;
  if (!sample || !reference) fail('source_sample_preparation_invalid', 'The saved review observations have no exact sample or analysis identity.');
  requireUuid(sample.id, 'sample.id'); requireUuid(reference.id, 'analysisAsset.id');
  if (!Number.isSafeInteger(sample.byteCount) || sample.byteCount < 1 || sample.byteCount > 32 * 1024 * 1024
      || sample.sampleRateHz !== expected.source.sampleRateHz || sample.channels !== expected.source.channels
      || sample.sampleCount !== expected.source.endSample - expected.source.startSample)
    fail('source_sample_preparation_changed', 'The retained sample bounds differ from the complete admitted source interval.');
  for (const digest of [sample.sha256, reference.sha256, receipt.algorithmSha256])
    if (!/^[a-f0-9]{64}$/.test(digest ?? '')) fail('source_sample_preparation_invalid', 'The saved review observation hash is invalid.');
  const sampleAsset = await deps.getAsset(sample.id), analysisAsset = await deps.getAsset(reference.id);
  if (!sampleAsset || sampleAsset.contentType !== 'audio/wav' || sampleAsset.sha256 !== sample.sha256
      || sampleAsset.byteCount !== sample.byteCount || sampleAsset.sampleRateHz !== sample.sampleRateHz || Number(sampleAsset.channels) !== sample.channels
      || !analysisAsset || analysisAsset.contentType !== ANALYSIS_TYPE || analysisAsset.sha256 !== reference.sha256
      || !await deps.isSongAssetLinked(expected.songId, sample.id) || !await deps.isSongAssetLinked(expected.songId, reference.id))
    fail('source_sample_lineage_changed', 'The saved review sample or observations no longer match their immutable same-Song assets.');
  const analysis = await readReceiptAsset(analysisAsset, deps, signal);
  const tool = fileURLToPath(new URL('../tools/source-sample-review-analysis.py', import.meta.url));
  if (analysis.algorithmSha256 !== receipt.algorithmSha256 || (await fileIdentity(tool)).sha256 !== receipt.algorithmSha256)
    fail('source_sample_analysis_changed', 'The retained review observations use a different analyzer; do not silently run a replacement.');
  return { sampleAsset, analysisAsset, sample, analysis };
}

function unsupportedSelection(recovery) {
  const error = new HttpError(409, 'source_sample_selection_unsupported',
    recovery.selectionPolicy === PITCHED_SOURCE_SELECTION_VERSION
      ? 'This recording did not provide a sufficiently stable single-note interval for note-gated playing. The original sound and measured reasons are retained. Choose another single-note sound.'
      : 'This generated recording has no complete, sufficiently stable single-note or one-shot region within the bounded selector. The original sound and measured reasons are retained. Request an isolated note or hit for this sound.');
  error.sourceSampleRecovery = { ...recovery, state: 'source_sample_selection_unsupported' };
  throw error;
}

function validateSelection(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['assetId', 'regionId', 'startSample', 'endSample', 'sampleRateHz', 'takeId', 'performanceJobId'].includes(key))) fail('source_sample_selection_invalid', 'Select an existing sound and its exact region.');
  const selection = { assetId: requireUuid(input.assetId, 'selection.assetId'), regionId: input.regionId == null ? null : requireUuid(input.regionId, 'selection.regionId'),
    startSample: input.startSample, endSample: input.endSample, sampleRateHz: input.sampleRateHz,
    takeId: input.takeId == null ? null : requireUuid(input.takeId, 'selection.takeId'),
    performanceJobId: input.performanceJobId == null ? null : requireUuid(input.performanceJobId, 'selection.performanceJobId') };
  if (![selection.startSample, selection.endSample, selection.sampleRateHz].every(Number.isSafeInteger)
      || selection.startSample < 0 || selection.endSample <= selection.startSample || selection.sampleRateHz < 8000 || selection.sampleRateHz > 96000
      || selection.endSample - selection.startSample > 30 * selection.sampleRateHz) fail('source_sample_selection_invalid', 'Use exact source-frame bounds within the 30-second source-sample limit.');
  if (selection.takeId && selection.performanceJobId) fail('source_sample_selection_invalid', 'A sound cannot simultaneously claim a generated Take and a sampled-performance identity.');
  return selection;
}

async function resolveSelection(songId, selection, deps) {
  const registered = await deps.getSongAudioRegionSource(songId, selection.assetId);
  const asset = await deps.getAsset(selection.assetId);
  if (!registered || !asset || registered.asset.sha256 !== asset.sha256 || !await deps.isSongAssetLinked(songId, asset.id)) fail('source_sample_source_unavailable', 'The selected sound has no matching registered same-Song source.');
  if (registered.decodeSampleRateHz !== selection.sampleRateHz || registered.sampleCount < selection.endSample
      || ![1, 2].includes(Number(asset.channels))) fail('source_sample_source_changed', 'The selected sound’s decoded bounds or supported channel count changed.');
  if (selection.regionId) {
    const region = await deps.getAudioRegion(songId, selection.regionId);
    if (!region || !same(region.sourceAssetId, asset.id) || region.sampleRateHz !== selection.sampleRateHz
        || region.startSample !== selection.startSample || region.endSample !== selection.endSample) fail('source_sample_region_changed', 'The selected source region changed; no broader range was substituted.');
  }
  let sourceKind;
  if (registered.role === 'estimated_stem') {
    if (selection.takeId || selection.performanceJobId) fail('source_sample_origin_changed', 'An estimated stem cannot claim a generated Take or sampled-performance identity.');
    sourceKind = 'estimated_stem';
  }
  else if (selection.takeId) {
    const take = await deps.getSongTakeAudioSource(songId, selection.takeId);
    if (!take || !same(take.asset.id, asset.id) || take.asset.sha256 !== asset.sha256) fail('source_sample_take_changed', 'The declared Take does not contain this exact same-Song audio.');
    sourceKind = 'generated_audio';
  } else if (selection.performanceJobId) {
    const performed = await deps.getCompletedPartPerformance(songId, selection.performanceJobId);
    if (!performed || !same(performed.audioAssetId, asset.id) || performed.sha256 !== asset.sha256) fail('source_sample_performance_changed', 'The declared performance does not contain this exact completed sound.');
    sourceKind = 'performed_audio';
  } else if (asset.metadata?.role === 'generated_audio') fail('source_sample_take_required', 'Retain the actual saved Take identity when preparing a generated sound.');
  else if (asset.metadata?.role === 'sampled_part') fail('source_sample_performance_required', 'Retain the actual performance job when preparing its sound.');
  else if (asset.metadata?.role === 'arrangement_render') sourceKind = 'arrangement_mix';
  else if (asset.metadata?.kind === 'audio_flip_candidate') sourceKind = 'duration_bounded_derivative';
  else if (asset.provenance?.source === 'workstation_audio_upload') sourceKind = 'source';
  else fail('source_sample_origin_unresolved', 'The recording’s original or derived category cannot be verified; do not relabel it as an upload.');
  return { asset, source: { ...selection, sha256: asset.sha256, byteCount: asset.byteCount,
    sampleCount: registered.sampleCount, channels: Number(asset.channels), sourceKind } };
}

/** Read only: prove a retained selection against the same owner, actual source
 * registration and normalized mapping. This grants no new preparation. */
export async function readSourceSampleSelectionEvidence({ songId, assetId, sha256, ownerKeySha256, source, mapping, signal }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  songId = requireUuid(songId, 'songId'); assetId = requireUuid(assetId, 'selectionEvidenceAssetId');
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') || !/^[a-f0-9]{64}$/.test(ownerKeySha256 ?? '') || !source)
    fail('source_sample_selection_changed', 'The selection evidence needs its exact hash, owner and source.');
  const asset = await deps.getAsset(assetId);
  if (!asset || asset.sha256 !== sha256 || asset.contentType !== SELECTION_TYPE || !await deps.isSongAssetLinked(songId, assetId))
    fail('source_sample_selection_changed', 'The retained selection evidence is not linked to this exact Song and hash.');
  const chosen = validateSelection(Object.fromEntries(['assetId', 'regionId', 'startSample', 'endSample', 'sampleRateHz', 'takeId', 'performanceJobId'].map(key => [key, source[key]])));
  const resolved = await resolveSelection(songId, chosen, deps);
  if (resolved.source.sha256 !== source.sha256 || resolved.source.sourceKind !== source.sourceKind
      || source.sampleCount !== undefined && resolved.source.sampleCount !== source.sampleCount)
    fail('source_sample_selection_changed', 'The source recording differs from the requested evidence scope.');
  const evidence = await readReceiptAsset(asset, deps, signal);
  if (!same(evidence.songId, songId) || evidence.ownerKeySha256 !== ownerKeySha256
      || ![SELECTION_VERSION, PITCHED_SOURCE_SELECTION_VERSION].includes(evidence.version)
      || evidence.selectionEvidence?.version !== evidence.version || stableJson(evidence.source) !== stableJson(resolved.source)
      || stableJson(evidence.mapping) !== stableJson(validateSourceSampleMapping(mapping)))
    fail('source_sample_selection_changed', 'The retained selection evidence differs from this exact owner, source or mapping.');
  return evidence;
}

/** Read-only normalization for the server-authored preview authority. */
export async function resolveSourceSampleReviewSource({ songId, selection }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  return (await resolveSelection(requireUuid(songId, 'songId'), validateSelection(selection), deps)).source;
}

/** A heuristic rejection may justify a listening request, never a claimed pass.
 * Reads immutable evidence only; fresh PCM/native work belongs to explicit preview. */
export async function inspectSourceSampleReviewEligibility({ songId, ownerKeySha256, source, mapping, recovery, signal }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  const normalizedMapping = validateSourceSampleMapping(mapping);
  if (!recovery || !/^[a-f0-9]{64}$/.test(ownerKeySha256 ?? '')) return null;
  songId = requireUuid(songId, 'songId');
  const selection = Object.fromEntries(['assetId', 'regionId', 'startSample', 'endSample', 'sampleRateHz', 'takeId', 'performanceJobId'].map(key => [key, source?.[key]]));
  const resolved = (await resolveSelection(songId, validateSelection(selection), deps)).source;
  if (source.sha256 !== resolved.sha256 || source.startSample !== resolved.startSample || source.endSample !== resolved.endSample) return null;
  let evidenceAssetId, evidenceSha256;
  if (recovery.selectionEvidenceAssetId && recovery.selectionEvidenceSha256) {
    const evidence = await readSourceSampleSelectionEvidence({ songId, assetId: recovery.selectionEvidenceAssetId,
      sha256: recovery.selectionEvidenceSha256, ownerKeySha256, source: resolved, mapping: normalizedMapping, signal }, deps);
    const e = evidence.selectionEvidence;
    if (e?.status !== 'unsupported' || e.isolationVerified !== false || e.musicalAcceptance !== 'unreviewed') return null;
    const quietUncertain = e.reason === 'no_quiet_bounded_single_event' && e.incompleteFinalEvent === true;
    const pitchUncertain = normalizedMapping.kind === 'pitched' && ['no_stable_pitched_gate_interval', 'no_complete_stable_single_event'].includes(e.reason) && e.candidates?.some(candidate =>
      candidate.features?.peak > 0 && candidate.features?.rms >= .00001 && Array.isArray(candidate.reasons)
      && candidate.reasons.length > 0 && candidate.reasons.every(reason => ['not_one_measured_attack', 'pitch_not_consistently_stable', 'pitch_unavailable'].includes(reason)));
    const hitUncertain = normalizedMapping.kind === 'one_shot' && e.reason === 'no_complete_stable_single_event' && e.candidates?.some(candidate => candidate.features?.peak > 0
        && candidate.features?.rms >= .00001 && candidate.reasons?.length > 0
        && candidate.reasons.every(reason => ['not_one_measured_attack', 'no_early_single_hit_peak', 'changing_pitched_material_is_not_one_hit'].includes(reason)));
    if (!quietUncertain && !pitchUncertain && !hitUncertain) return null;
    evidenceAssetId = recovery.selectionEvidenceAssetId; evidenceSha256 = recovery.selectionEvidenceSha256;
  } else if (recovery.analysisAssetId) {
    const asset = await deps.getAsset(requireUuid(recovery.analysisAssetId, 'analysisAssetId'));
    if (!asset || asset.contentType !== ANALYSIS_TYPE || !await deps.isSongAssetLinked(songId, asset.id)
        || asset.provenance?.ownerKeySha256 !== ownerKeySha256
        || stableJson(asset.provenance?.sourceSelection) !== stableJson(resolved)) return null;
    const analysis = await readReceiptAsset(asset, deps, signal);
    if (analysis.version !== 'bounded-pcm-source-sample-v1' || analysis.isolationVerified !== false
        || analysis.musicalAcceptance !== 'unreviewed' || !(analysis.peak > 0) || !(analysis.rms >= .00001)
        || analysis.selectedFrameCount !== resolved.endSample - resolved.startSample) return null;
    evidenceAssetId = asset.id; evidenceSha256 = asset.sha256;
  } else return null;
  const body = { version: 'source-sample-review-eligibility-v1', eligible: true, kind: 'analysis_uncertain',
    evidenceAssetId, evidenceSha256, sourceSha256: hash(resolved), mappingSha256: hash(normalizedMapping), ownerKeySha256 };
  return { ...body, receiptSha256: hash(body) };
}

/** Read only: a completed measurement can wake the same interrupted preview.
 * This proves saved evidence, not a prepared profile or permission to rerun it. */
export async function readSourceSampleReviewAnalysisPreparation({ songId, revisionId, ownerKeySha256, requestKey,
  selection, mapping, reviewAuthority, signal }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  songId = requireUuid(songId, 'songId'); revisionId = requireUuid(revisionId, 'revisionId');
  if (!/^[a-f0-9]{64}$/.test(ownerKeySha256 ?? '') || typeof requestKey !== 'string' || !requestKey || requestKey.length > 200)
    fail('source_sample_request_invalid', 'Read retained review observations under their exact owner and request key.');
  const authority = validateSourceSampleReviewAuthority(reviewAuthority), chosen = validateSelection(selection), selectedMapping = validateSourceSampleMapping(mapping);
  const current = await deps.getSongPlan(songId), documentSha256 = hash(current?.currentRevision?.document ?? null);
  const source = (await resolveSelection(songId, chosen, deps)).source;
  if (!same(current?.currentRevision?.id, revisionId) || !same(authority.baseRevisionId, revisionId)
      || authority.sourceDocumentSha256 !== documentSha256 || authority.ownerKeySha256 !== ownerKeySha256
      || authority.sourceSha256 !== hash(source) || authority.mappingSha256 !== hash(selectedMapping))
    fail('source_sample_request_conflict', 'The retained review observation request differs from the current Song, source, owner or mapping.');
  const selectionPolicy = SOURCE_SAMPLE_REVIEW_POLICY;
  const requestSha256 = hash({ songId, revisionId, documentSha256, ownerKeySha256, selection: chosen,
    mapping: selectedMapping, ...(authority.renderPreparationPolicy ? { renderPreparationPolicy: authority.renderPreparationPolicy } : {}), selectionPolicy, reviewAuthority: authority });
  const name = `source-sample-preparations/v1/${songId}/${hash({ ownerKeySha256, requestKey })}.review-analysis.json`;
  const receipt = await readPreparation(name, requestSha256, deps, signal, REVIEW_ANALYSIS_PREPARATION_VERSION);
  if (!receipt) return null;
  const loaded = await readReviewAnalysisAssets(receipt, { songId, revisionId, documentSha256, ownerKeySha256,
    selectionPolicy, reviewAuthority: authority, source, mapping: selectedMapping }, deps, signal);
  return { version: REVIEW_ANALYSIS_PREPARATION_VERSION, stage: 'analysis_saved', requestSha256, receiptSha256: receipt.receiptSha256,
    sampleAssetId: loaded.sample.id, sampleAssetSha256: loaded.sample.sha256,
    analysisAssetId: loaded.analysisAsset.id, analysisAssetSha256: loaded.analysisAsset.sha256,
    previewAuthoritySha256: authority.authoritySha256, providerDispatchAllowed: false };
}

/** Authenticated internal operation, not a public HTTP input handler. The caller
 * supplies the actual authenticated owner and current Song revision, then keeps
 * the returned receipt in its existing durable Plan checkpoint. No runtime
 * catalog, enable flag, score, or accepted recording is modified here. */
export async function prepareSourceSampleProfile({ songId, revisionId, ownerKey, requestKey = null, selection, mapping,
  selectionPolicy = SELECTION_VERSION, reviewAuthority = null, resumeCheckpoint = null, renderPreparationPolicy = null, signal, onCheckpoint }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  if (renderPreparationPolicy !== null && renderPreparationPolicy !== SOURCE_RENDER_PREPARATION_POLICY) fail('source_render_preparation_invalid', 'Use an explicit supported playback preparation policy.');
  songId = requireUuid(songId, 'songId'); revisionId = requireUuid(revisionId, 'revisionId');
  if (typeof ownerKey !== 'string' || !ownerKey || ownerKey.length > 1024) fail('source_sample_owner_required', 'Source preparation needs the authenticated owner identity.');
  if (requestKey !== null && (typeof requestKey !== 'string' || !requestKey || requestKey.length > 200)) fail('source_sample_request_invalid', 'Use a bounded server-owned source preparation key.');
  const ownerKeySha256 = sha256Hex(ownerKey), chosen = validateSelection(selection), selectedMapping = validateSourceSampleMapping(mapping);
  if (!await deps.getSong(songId)) fail('source_sample_song_unavailable', 'The saved Song is unavailable.');
  const current = await deps.getSongPlan(songId);
  if (!same(current?.currentRevision?.id, revisionId)) fail('stale_plan_revision', 'The Song changed before preparing its selected source sound.');
  const documentSha256 = hash(current.currentRevision.document);
  const reviewSelection = selectionPolicy === SOURCE_SAMPLE_REVIEW_POLICY;
  if (resumeCheckpoint !== null && (!reviewSelection || typeof resumeCheckpoint !== 'object' || Array.isArray(resumeCheckpoint)))
    fail('source_sample_request_invalid', 'Saved observation reuse is available only for the same explicit review preparation.');
  if (reviewSelection) {
    reviewAuthority = validateSourceSampleReviewAuthority(reviewAuthority);
    if ((reviewAuthority.renderPreparationPolicy ?? null) !== renderPreparationPolicy) fail('source_sample_review_authority_invalid', 'Playback preparation must match this exact saved preview choice. Historical previews are not upgraded.');
  }
  else if (reviewAuthority !== null) fail('source_sample_review_authority_invalid', 'Preview authority cannot rewrite a historical preparation policy.');
  if (reviewSelection && (reviewAuthority.ownerKeySha256 !== ownerKeySha256
      || !same(reviewAuthority.baseRevisionId, revisionId) || reviewAuthority.sourceDocumentSha256 !== documentSha256
      || reviewAuthority.mappingSha256 !== hash(selectedMapping))) fail('source_sample_review_authority_invalid', 'The explicit preview differs from its saved owner, revision or mapping.');
  const reviewResolved = reviewSelection ? await resolveSelection(songId, chosen, deps) : null;
  if (reviewSelection && reviewAuthority.sourceSha256 !== hash(reviewResolved.source)) fail('source_sample_review_authority_invalid', 'The preview authority differs from the exact resolved source.');
  const automaticSelection = Boolean(chosen.takeId && !chosen.regionId && !reviewSelection);
  if (![SELECTION_VERSION, PITCHED_SOURCE_SELECTION_VERSION, SOURCE_SAMPLE_REVIEW_POLICY].includes(selectionPolicy)
      || selectionPolicy === PITCHED_SOURCE_SELECTION_VERSION && (!automaticSelection || selectedMapping.kind !== 'pitched'))
    fail('source_sample_selection_policy_invalid', 'The pitched-gated policy requires an unsliced generated pitched sound; explicit regions and hits retain their existing policy.');
  const gatedSelection = selectionPolicy === PITCHED_SOURCE_SELECTION_VERSION;
  const requestSha256 = hash({ songId, revisionId, documentSha256, ownerKeySha256, selection: chosen, mapping: selectedMapping,
    ...(automaticSelection ? { automaticSelectionVersion: selectionPolicy } : {}),
    ...(renderPreparationPolicy ? { renderPreparationPolicy } : {}),
    ...(reviewSelection ? { selectionPolicy, reviewAuthority } : {}) });
  const preparationName = `source-sample-preparations/v1/${songId}/${hash({ ownerKeySha256, requestKey: requestKey ?? requestSha256 })}.json`;
  const analysisPreparationName = preparationName.replace(/\.json$/, '.review-analysis.json');
  const prior = await readPreparation(preparationName, requestSha256, deps, signal);
  if (prior) {
    if (prior.status === 'unsupported') {
      const asset = await deps.getAsset(prior.selectionEvidenceAssetId);
      if (!asset || asset.sha256 !== prior.selectionEvidenceSha256 || asset.contentType !== SELECTION_TYPE
          || !await deps.isSongAssetLinked(songId, asset.id)) fail('source_sample_selection_changed', 'The retained unsupported selection evidence changed.');
      const evidence = await readReceiptAsset(asset, deps, signal);
      if (evidence.requestSha256 !== requestSha256 || evidence.version !== selectionPolicy || evidence.selectionEvidence?.version !== selectionPolicy || evidence.selectionEvidence?.status !== 'unsupported') fail('source_sample_selection_changed', 'The retained selection evidence belongs to different inputs.');
      await onCheckpoint?.({ stage: 'selection_unsupported', ...prior, reused: true });
      unsupportedSelection({ ...prior, reused: true });
    }
    const resolved = await readSourceSampleDefinition({ songId, profileId: prior.profileId, ownerKeySha256, definitionSha256: prior.definitionSha256, signal }, deps);
    if ((resolved.definition.renderPreparationPolicy ?? null) !== renderPreparationPolicy) fail('source_sample_request_conflict', 'The retained source preparation policy differs; use a new explicitly versioned preparation request.');
    if ((gatedSelection || reviewSelection) && resolved.definition.selectionPolicy !== selectionPolicy) fail('source_sample_request_conflict', 'The retained profile belongs to a different automatic selection policy.');
    if (reviewSelection && stableJson(resolved.definition.review?.authority) !== stableJson(reviewAuthority)) fail('source_sample_request_conflict', 'The retained review profile has different explicit authority.');
    await onCheckpoint?.({ stage: 'profile_saved', songId, revisionId, profileId: prior.profileId, definitionSha256: prior.definitionSha256,
      sourceProfileAssetId: resolved.sourceProfileAssetId, sampleAssetId: resolved.definition.sample.id, analysisAssetId: resolved.definition.analysisAsset.id,
      ...(resolved.definition.sample.selection ? { sampleSelection: resolved.definition.sample.selection,
        selectionEvidenceAssetId: resolved.definition.sample.selection.evidenceAssetId,
        selectionEvidenceSha256: resolved.definition.sample.selection.evidenceSha256 } : {}), reused: true });
    return { profileId: prior.profileId, definitionSha256: prior.definitionSha256, sourceProfileAssetId: resolved.sourceProfileAssetId,
      definition: resolved.definition, constraints: resolved.definition.constraints, states: resolved.definition.states,
      ...(reviewSelection ? { review: resolved.definition.review } : {}), reused: true };
  }
  const resolved = reviewResolved ?? await resolveSelection(songId, chosen, deps);
  if (gatedSelection && (resolved.source.startSample !== 0 || resolved.source.endSample !== resolved.source.sampleCount))
    fail('source_sample_selection_policy_invalid', 'The automatic pitched-gated policy requires the whole original generated source; existing chosen regions are not reinterpreted.');
  const checkpoint = async state => { signal?.throwIfAborted(); await onCheckpoint?.(state); };
  const provenance = { source: 'source_sample_profile', songId, revisionId, documentSha256, ownerKeySha256,
    parentAssetId: resolved.source.assetId, parentSha256: resolved.source.sha256, sourceSelection: resolved.source,
    ...((gatedSelection || reviewSelection) ? { selectionPolicy } : {}),
    ...(reviewSelection ? { reviewAuthority } : {}) };
  const saved = { songId, revisionId, ...(reviewSelection ? { requestSha256, sampleAssetSha256: null, analysisAssetSha256: null } : {}), source: resolved.source, sampleAssetId: null, analysisAssetId: null, sourceProfileAssetId: null,
    selectionEvidenceAssetId: null, selectionEvidenceSha256: null, sampleSelection: null,
    ...((gatedSelection || reviewSelection) ? { selectionPolicy } : {}),
    ...(reviewSelection ? { reviewAuthority } : {}) };
  const beforeUpload = async intent => checkpoint({ stage: 'asset_upload_intent', ...saved, intent });
  const finishProfile = async ({ sample, sampleAsset, analysisAsset, analysis }) => {
    const definition = compileSourceSampleDefinition({ songId, ownerKeySha256, source: resolved.source,
      sample,
      analysisAsset: { id: analysisAsset.id, sha256: analysisAsset.sha256 }, analysis, mapping: selectedMapping,
      ...(renderPreparationPolicy ? { renderPreparationPolicy } : {}),
      ...(reviewSelection ? { selectionPolicy, reviewAuthority } : {}) });
    const profileResult = await deps.persistAsset({ bytes: Buffer.from(stableJson(definition)), contentType: PROFILE_TYPE,
      metadata: { role: 'source_sample_profile', version: definition.version },
      provenance: { ...provenance, sampleAssetId: sampleAsset.id, analysisAssetId: analysisAsset.id, definitionSha256: definition.definitionSha256 } }, undefined, { beforeUpload });
    const profileAsset = await linkAndVerify(songId, profileResult.asset, 'source_sample_profile', deps);
    saved.sourceProfileAssetId = profileAsset.id;
    const profileId = SOURCE_SAMPLE_PROFILE_PREFIX + profileAsset.id.toLowerCase();
    const readback = await readSourceSampleDefinition({ songId, profileId, ownerKeySha256, definitionSha256: definition.definitionSha256, signal }, deps);
    await retainPreparation(preparationName, { version: 'source-sample-preparation-v1', requestSha256, songId, revisionId,
      profileId, definitionSha256: definition.definitionSha256, sourceProfileAssetId: profileAsset.id,
      ...((gatedSelection || reviewSelection) ? { selectionPolicy } : {}),
    ...(reviewSelection ? { reviewAuthority } : {}) }, deps, signal);
    await checkpoint({ stage: 'profile_saved', ...saved, profileId, definitionSha256: definition.definitionSha256 });
    const now = await deps.getSongPlan(songId);
    if (!same(now?.currentRevision?.id, revisionId) || hash(now.currentRevision.document) !== documentSha256) fail('stale_plan_revision', 'The source profile is retained, but the Song changed before it could be bound. Reuse this receipt against the new revision.');
    return { profileId, definitionSha256: definition.definitionSha256, sourceProfileAssetId: profileAsset.id,
      definition: readback.definition, constraints: definition.constraints, states: definition.states,
      ...(reviewSelection ? { review: definition.review } : {}) };
  };
  const directory = await mkdtemp(path.join(tmpdir(), 'source-sample-'));
  try {
    const original = path.join(directory, 'original.audio'), decoded = path.join(directory, 'selected.wav'), sampleFile = path.join(directory, 'sample.wav');
    if (reviewSelection) {
      const retained = await readPreparation(analysisPreparationName, requestSha256, deps, signal, REVIEW_ANALYSIS_PREPARATION_VERSION);
      if (retained) {
        const expected = { songId, revisionId, documentSha256, ownerKeySha256, selectionPolicy, reviewAuthority, source: resolved.source, mapping: selectedMapping };
        const loaded = await readReviewAnalysisAssets(retained, expected, deps, signal);
        if (resumeCheckpoint?.analysisAssetId && (resumeCheckpoint.requestSha256 !== requestSha256
            || resumeCheckpoint.sampleAssetId !== loaded.sample.id || resumeCheckpoint.sampleAssetSha256 !== loaded.sample.sha256
            || resumeCheckpoint.analysisAssetId !== loaded.analysisAsset.id || resumeCheckpoint.analysisAssetSha256 !== loaded.analysisAsset.sha256))
          fail('source_sample_preparation_changed', 'The parent checkpoint differs from the exact saved review observations.');
        Object.assign(saved, { sampleAssetId: loaded.sample.id, sampleAssetSha256: loaded.sample.sha256,
          analysisAssetId: loaded.analysisAsset.id, analysisAssetSha256: loaded.analysisAsset.sha256 });
        // Verify retained PCM bytes, but never decode or run an analyzer again.
        await downloadExact(loaded.sampleAsset, sampleFile, deps, signal);
        await checkpoint({ stage: 'analysis_saved', ...saved, reusedAnalysis: true });
        return await finishProfile(loaded);
      }
      if (resumeCheckpoint?.analysisAssetId)
        fail('source_sample_preparation_unconfirmed', 'The retained analysis checkpoint needs its original immutable receipt reconciled; another analysis was not started.');
    }
    await checkpoint({ stage: 'source_verified', ...saved });
    await downloadExact(resolved.asset, original, deps, signal);
    const actual = await deps.probeAudioFormat(original, { signal });
    if (actual.sampleRateHz !== resolved.source.sampleRateHz || actual.channels !== resolved.source.channels) fail('source_sample_decode_changed', 'The source decoder reports a different rate or channel layout.');
    await deps.runProcess(overrides.ffmpegBinary ?? process.env.SERVICE_ROAD_FFMPEG ?? 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror', '-err_detect', 'explode', '-threads', '1', '-i', original,
      '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1', '-filter_threads', '1',
      '-af', `atrim=start_sample=${chosen.startSample}:end_sample=${chosen.endSample},asetpts=PTS-STARTPTS`,
      '-ar', String(chosen.sampleRateHz), '-ac', String(resolved.source.channels), '-c:a', 'pcm_s16le',
      '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'wav', decoded
    ], { input: '', signal, timeoutMs: 60000, maxOutputBytes: 65536 });
    const decodedIdentity = await fileIdentity(decoded);
    if (decodedIdentity.byteCount > 32 * 1024 * 1024) fail('source_sample_decode_too_large', 'The selected PCM derivative exceeds its exact input bound.');
    const analysisTool = fileURLToPath(new URL(reviewSelection ? '../tools/source-sample-review-analysis.py' : '../tools/source-sample-analysis.py', import.meta.url));
    const analysisToolIdentity = await fileIdentity(analysisTool);
    const pythonPath = reviewSelection ? (overrides.reviewPythonPath ?? process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON ?? '/opt/reference-analysis/bin/python')
      : (overrides.pythonPath ?? process.env.CONTROL_SOURCE_SAMPLE_PYTHON ?? '/usr/local/bin/python3');
    const result = await deps.runProcess(pythonPath, [
      analysisTool, '--input', decoded, '--output', sampleFile,
      ...(reviewSelection ? ['--kind', selectedMapping.kind] : []),
      ...(automaticSelection ? ['--automatic-mapping', stableJson(selectedMapping)] : []),
      ...(gatedSelection ? ['--selection-policy', selectionPolicy] : [])
    ], { input: '', signal, timeoutMs: reviewSelection ? 310000 : 65000, maxOutputBytes: reviewSelection ? 8 * 1024 * 1024 : 128 * 1024 });
    let analysis;
    try { analysis = JSON.parse(result.stdout.trim()); } catch { fail('source_sample_analysis_invalid', 'The bounded PCM analysis returned no valid evidence.'); }
    if ((await fileIdentity(analysisTool)).sha256 !== analysisToolIdentity.sha256) fail('source_sample_analysis_changed', 'The PCM analysis implementation changed during preparation.');
    if (reviewSelection && analysis.algorithmSha256 !== analysisToolIdentity.sha256) fail('source_sample_analysis_changed', 'The review observations do not bind the exact installed analyzer.');
    if (analysis.decodedInputSha256 !== decodedIdentity.sha256 || analysis.selectedFrameCount !== chosen.endSample - chosen.startSample)
      fail('source_sample_analysis_changed', 'The selection analysis does not account for the exact original decoded input.');
    if (automaticSelection) {
      const e = analysis.selectionEvidence;
      if (e?.version !== selectionPolicy || !['selected', 'unsupported'].includes(e.status)
          || e.sourceFrameCount !== analysis.selectedFrameCount || e.sampleRateHz !== chosen.sampleRateHz
          || e.isolationVerified !== false || e.musicalAcceptance !== 'unreviewed') fail('source_sample_selection_invalid', 'The automatic region selector returned no bounded source evidence.');
      const evidence = { version: selectionPolicy, requestSha256, songId, ownerKeySha256, source: resolved.source,
        mapping: selectedMapping, decodedInputSha256: decodedIdentity.sha256,
        algorithmSha256: analysisToolIdentity.sha256, selectionEvidence: e };
      const retained = await deps.persistAsset({ bytes: Buffer.from(stableJson(evidence)), contentType: SELECTION_TYPE,
        metadata: { role: 'source_sample_selection', status: e.status }, provenance }, undefined, { beforeUpload });
      const evidenceAsset = await linkAndVerify(songId, retained.asset, 'source_sample_selection', deps);
      saved.selectionEvidenceAssetId = evidenceAsset.id; saved.selectionEvidenceSha256 = evidenceAsset.sha256;
      saved.unsupportedReason = e.reason ?? null;
      await checkpoint({ stage: 'selection_evidence_saved', ...saved, selectionStatus: e.status });
      if (e.status === 'unsupported') {
        await retainPreparation(preparationName, { version: 'source-sample-preparation-v1', status: 'unsupported',
          requestSha256, ...saved }, deps, signal);
        unsupportedSelection(saved);
      }
      const start = e.chosen?.startFrame, end = e.chosen?.endFrame;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > analysis.selectedFrameCount
          || analysis.cropStartFrame !== start || analysis.cropEndFrame !== end
          || !e.candidates?.some(c => c.eligible === true && c.startFrame === start && c.endFrame === end))
        fail('source_sample_selection_invalid', 'The chosen single-event region is not an actual admitted candidate.');
      const input = { sourceAssetId: resolved.source.assetId, startSample: chosen.startSample + start,
        endSample: chosen.startSample + end, sampleRateHz: chosen.sampleRateHz, label: 'Automatic source sound draft',
        intent: 'literal_sample', sampleType: selectedMapping.kind === 'one_shot' ? 'one_shot' : null };
      const regionId = stableUuid(`source-sample-selection:v1:${songId}:${evidenceAsset.sha256}`);
      const region = await deps.saveAudioRegion({ songId, ...input }, { createRegionId: regionId });
      if (!region || region.invalidSource || region.invalidPlan || !same(region.id, regionId)
          || !same(region.sourceAssetId, input.sourceAssetId) || region.startSample !== input.startSample
          || region.endSample !== input.endSample || region.sampleRateHz !== input.sampleRateHz)
        fail('source_sample_selection_unconfirmed', 'The exact automatically selected region has no matching durable readback.');
      saved.sampleSelection = { kind: gatedSelection ? 'automatic_generated_pitched_gate' : 'automatic_generated_single_event', regionId, sourceAssetId: resolved.source.assetId,
        sourceSha256: resolved.source.sha256, startSample: input.startSample, endSample: input.endSample,
        sampleRateHz: chosen.sampleRateHz, algorithmVersion: selectionPolicy,
        evidenceAssetId: evidenceAsset.id, evidenceSha256: evidenceAsset.sha256,
        ...(gatedSelection ? { endBoundary: e.chosen.endBoundary } : {}) };
      await checkpoint({ stage: 'selection_saved', ...saved });
    } else if (analysis.selectionEvidence !== undefined || analysis.cropStartFrame !== undefined || analysis.cropEndFrame !== undefined)
      fail('source_sample_explicit_region_changed', 'An explicit source region must not be automatically replaced.');
    const sampleIdentity = await fileIdentity(sampleFile), measured = await deps.probeAndAnalyzeAudio(sampleFile, { maxBins: 1, signal });
    if (analysis.decodedInputSha256 !== decodedIdentity.sha256 || analysis.analysisInputSha256 !== sampleIdentity.sha256
        || analysis.selectedFrameCount !== chosen.endSample - chosen.startSample || measured.sampleRateHz !== chosen.sampleRateHz
        || measured.sampleCount !== analysis.sampleCount || measured.channels !== analysis.channels || measured.channels !== resolved.source.channels) fail('source_sample_analysis_changed', 'The independently decoded sample does not match its exact measured evidence.');
    // Retain actual derivative and analysis identities before compiling. An
    // unsuitable pitch/hit estimate remains reviewable evidence; no fabricated
    // future Asset ID or qualified-profile promise is required to save it.
    const sampleResult = await deps.persistFileAsset({ path: sampleFile, ...sampleIdentity, contentType: 'audio/wav',
      durationMs: measured.durationMs, sampleRateHz: measured.sampleRateHz, channels: measured.channels,
      metadata: { role: 'source_sample', decodedSampleCount: measured.sampleCount, sourceKind: resolved.source.sourceKind,
        leadingTrimFrames: analysis.trimStartFrame, noSustainLoop: true,
        ...(saved.sampleSelection ? { sampleSelection: saved.sampleSelection } : {}) }, provenance }, undefined, { beforeUpload });
    const sampleAsset = await linkAndVerify(songId, sampleResult.asset, 'source_sample', deps);
    saved.sampleAssetId = sampleAsset.id;
    if (reviewSelection) saved.sampleAssetSha256 = sampleAsset.sha256;
    await checkpoint({ stage: 'sample_saved', ...saved });
    if (renderPreparationPolicy) {
      const tool = fileURLToPath(new URL('../tools/source-render-measurement.py', import.meta.url));
      const measuredPreparation = await deps.runProcess(pythonPath, [tool, '--input', sampleFile], { input: '', signal, timeoutMs: 60000, maxOutputBytes: 65536 });
      let measurement; try { measurement = JSON.parse(measuredPreparation.stdout.trim().split('\n').at(-1)); } catch { fail('source_render_preparation_invalid', 'Source playback preparation returned no valid measurement.'); }
      if (measurement.sourceSha256 !== sampleIdentity.sha256 || measurement.algorithmSha256 !== (await fileIdentity(tool)).sha256) fail('source_render_preparation_invalid', 'The source playback measurement differs from its exact sample and analyzer.');
      analysis.renderPreparationMeasurement = measurement;
    }
    const analysisResult = await deps.persistAsset({ bytes: Buffer.from(stableJson(analysis)), contentType: ANALYSIS_TYPE,
      metadata: { role: 'source_sample_analysis' }, provenance: { ...provenance, sampleAssetId: sampleAsset.id } }, undefined, { beforeUpload });
    const analysisAsset = await linkAndVerify(songId, analysisResult.asset, 'source_sample_analysis', deps);
    saved.analysisAssetId = analysisAsset.id;
    if (reviewSelection) {
      saved.analysisAssetSha256 = analysisAsset.sha256;
      await retainReviewAnalysisPreparation(analysisPreparationName, { version: REVIEW_ANALYSIS_PREPARATION_VERSION,
        requestSha256, songId, revisionId, documentSha256, ownerKeySha256, selectionPolicy, reviewAuthority,
        source: resolved.source, mapping: selectedMapping, algorithmSha256: analysisToolIdentity.sha256,
        sample: { id: sampleAsset.id, ...sampleIdentity, sampleRateHz: measured.sampleRateHz, sampleCount: measured.sampleCount, channels: measured.channels },
        analysisAsset: { id: analysisAsset.id, sha256: analysisAsset.sha256 } }, deps, signal);
    }
    await checkpoint({ stage: 'analysis_saved', ...saved });
    return await finishProfile({ sample: { id: sampleAsset.id, ...sampleIdentity, sampleRateHz: measured.sampleRateHz, sampleCount: measured.sampleCount, channels: measured.channels,
      ...(saved.sampleSelection ? { selection: saved.sampleSelection } : {}) }, sampleAsset, analysisAsset, analysis });
  } catch (error) {
    error.sourceSampleRecovery = { ...saved, state: 'retained_assets_require_same_request_reconciliation',
      ...(error.sourceSampleRecovery ?? {}), ...(error.assetRecovery ? { pendingAsset: error.assetRecovery } : {}) };
    throw error;
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

/** Resolve only immutable same-Song receipts. The authenticated API/worker owns
 * access to songId; a caller-provided owner hash never grants that access. */
export async function readSourceSampleDefinition({ songId, profileId, definitionSha256, ownerKeySha256, signal }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  songId = requireUuid(songId, 'songId'); const id = sourceSampleProfileAssetId(profileId);
  if (!await deps.isSongAssetLinked(songId, id)) fail('source_sample_profile_unavailable', 'The selected source profile is not linked to this Song.');
  const asset = await deps.getAsset(id);
  if (asset?.contentType !== PROFILE_TYPE || asset.metadata?.role !== 'source_sample_profile') fail('source_sample_profile_unavailable', 'The selected asset is not a server-created source profile.');
  const definition = validateSourceSampleDefinition(await readReceiptAsset(asset, deps, signal));
  if (!same(definition.songId, songId) || (definitionSha256 !== undefined && definition.definitionSha256 !== definitionSha256)
      || (ownerKeySha256 !== undefined && definition.ownerKeySha256 !== ownerKeySha256)) fail('source_sample_profile_changed', 'The exact source profile belongs to a different Song, owner or definition.');
  for (const entry of [definition.source, { assetId: definition.sample.id, ...definition.sample }, { assetId: definition.analysisAsset.id, ...definition.analysisAsset }]) {
    if (!await deps.isSongAssetLinked(songId, entry.assetId)) fail('source_sample_lineage_unavailable', 'A source-profile dependency is no longer linked to this Song.');
    const stored = await deps.getAsset(entry.assetId);
    if (!stored || stored.sha256 !== entry.sha256 || (entry.byteCount !== undefined && stored.byteCount !== entry.byteCount)) fail('source_sample_lineage_changed', 'A source-profile dependency differs from its exact immutable lineage.');
  }
  const analysisAsset = await deps.getAsset(definition.analysisAsset.id);
  if (analysisAsset.contentType !== ANALYSIS_TYPE || stableJson(await readReceiptAsset(analysisAsset, deps, signal)) !== stableJson(definition.analysis)) fail('source_sample_analysis_changed', 'The independent analysis receipt no longer matches the source profile.');
  if (definition.sample.selection) {
    const selected = definition.sample.selection, region = await deps.getAudioRegion(songId, selected.regionId);
    if (!region || !same(region.sourceAssetId, selected.sourceAssetId) || region.startSample !== selected.startSample
        || region.endSample !== selected.endSample || region.sampleRateHz !== selected.sampleRateHz)
      fail('source_sample_selection_changed', 'The automatically selected same-Song region changed.');
    const evidenceAsset = await deps.getAsset(selected.evidenceAssetId);
    if (!evidenceAsset || evidenceAsset.sha256 !== selected.evidenceSha256 || evidenceAsset.contentType !== SELECTION_TYPE
        || !await deps.isSongAssetLinked(songId, selected.evidenceAssetId)) fail('source_sample_selection_changed', 'The chosen source event has no matching durable evidence asset.');
    const evidence = await readReceiptAsset(evidenceAsset, deps, signal);
    if (evidence.version !== selected.algorithmVersion || !same(evidence.songId, songId) || evidence.ownerKeySha256 !== definition.ownerKeySha256
        || !/^[a-f0-9]{64}$/.test(evidence.algorithmSha256 ?? '')
        || stableJson(evidence.source) !== stableJson(definition.source) || stableJson(evidence.mapping) !== stableJson(definition.mapping)
        || evidence.decodedInputSha256 !== definition.analysis.decodedInputSha256
        || stableJson(evidence.selectionEvidence) !== stableJson(definition.analysis.selectionEvidence))
      fail('source_sample_selection_changed', 'The selected event evidence does not bind this exact original source and mapping.');
  }
  return { definition, sourceProfileAssetId: id, sourceProfileSha256: definition.definitionSha256, receiptSha256: asset.sha256 };
}

/** Materialize only the safe compiler's literal files beneath a caller-owned
 * runtime root. This does not copy/qualify a sampler engine or enable dispatch. */
export async function materializeSourceSampleProfile({ songId, ownerKeySha256, profileId, definitionSha256, assetRoot, signal }, overrides = {}) {
  const deps = { ...baseDependencies, ...overrides };
  if (typeof assetRoot !== 'string' || !path.isAbsolute(assetRoot)) fail('source_sample_runtime_invalid', 'Use a server-owned absolute runtime root.');
  const resolved = await readSourceSampleDefinition({ songId, profileId, definitionSha256, ownerKeySha256, signal }, deps), definition = resolved.definition;
  await mkdir(assetRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(assetRoot), parent = path.join(root, 'source-samples');
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (await realpath(parent) !== parent) fail('source_sample_runtime_invalid', 'The source-sample runtime directory must not be a symlink.');
  const target = path.join(parent, definition.definitionSha256), sampleRelative = definition.sampleManifest.files[0].path;
  const manifestBytes = Buffer.from(stableJson(definition.sampleManifest)), instrumentBytes = Buffer.from(definition.sfz);
  const verify = async () => {
    if (await realpath(target) !== target) fail('source_sample_runtime_invalid', 'The materialized source profile escaped its runtime root.');
    for (const [relative, expected] of [[sampleRelative, definition.sample], ['instrument.sfz', { sha256: sha256Hex(instrumentBytes), byteCount: instrumentBytes.length }], ['asset-manifest.json', { sha256: sha256Hex(manifestBytes), byteCount: manifestBytes.length }]]) {
      const file = path.join(target, relative);
      if (!(await lstat(file)).isFile() || await realpath(file) !== file) fail('source_sample_runtime_invalid', 'A source-profile dependency is not a contained regular file.');
      const found = await fileIdentity(file);
      if (found.sha256 !== expected.sha256 || found.byteCount !== expected.byteCount) fail('source_sample_runtime_changed', 'A materialized source profile differs from its pinned bytes.');
    }
  };
  let exists = false;
  try { await lstat(target); exists = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!exists) {
    const temporary = await mkdtemp(path.join(parent, '.source-sample-'));
    try {
      await mkdir(path.join(temporary, 'samples'), { mode: 0o700 });
      const asset = await deps.getAsset(definition.sample.id);
      await downloadExact(asset, path.join(temporary, sampleRelative), deps, signal);
      await writeFile(path.join(temporary, 'instrument.sfz'), instrumentBytes, { flag: 'wx', mode: 0o600 });
      await writeFile(path.join(temporary, 'asset-manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
      signal?.throwIfAborted();
      try { await rename(temporary, target); } catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    } finally { await rm(temporary, { recursive: true, force: true }).catch(() => {}); }
  }
  await verify();
  return { ...resolved, profileId, constraints: definition.constraints, sampleRoot: target,
    sampleManifestPath: path.join(target, 'asset-manifest.json'), sampleManifestSha256: sha256Hex(manifestBytes),
    instrumentPath: path.join(target, 'instrument.sfz'), instrumentSha256: sha256Hex(instrumentBytes) };
}
