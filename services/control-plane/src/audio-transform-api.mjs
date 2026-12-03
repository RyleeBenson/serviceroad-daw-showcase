import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { HttpError, requireUuid, sha256Hex, stableUuid } from './domain.mjs';
import { getAsset, getSong, importCompletedGeneration, getGenerationResult } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { persistAsset, persistFileAsset } from './asset-store.mjs';
import { downloadBlob } from './blob.mjs';
import { createStemJobs } from './stem-jobs.mjs';
import { stemAppRoot } from './stem-runtime.mjs';
import { AUDIO_TRANSFORM_VERSION, AUDIO_TRANSFORM_LIMITS, audioTransformHash, validateAudioTransformRequest, assertTransformSourceSnapshot } from './audio-transform-contract.mjs';
import { audioTransformCapability, renderAudioTransform, inspectTransformWav } from './audio-transform-runtime.mjs';

async function currentContext(songId, request, deps) {
  const plan = await deps.getSongPlan(songId), revision = plan?.currentRevision;
  if (!revision || revision.id?.toLowerCase() !== request.baseRevisionId) throw new HttpError(409, 'audio_transform_stale', 'The Song changed. Review the transform against its current revision.');
  const snapshots = await Promise.all(request.sources.map(async selected => ({ asset: await deps.getAsset(selected.assetId), source: await deps.getSongAudioRegionSource(songId, selected.assetId) })));
  return { revision, snapshots, sourceSnapshots: assertTransformSourceSnapshot(request, snapshots, revision.document), documentSha256: audioTransformHash(revision.document) };
}
async function verifyCurrent(job, deps) {
  const current = await currentContext(job.songId, job.request, deps);
  if (current.documentSha256 !== job.context.documentSha256 || audioTransformHash(current.sourceSnapshots) !== audioTransformHash(job.context.sourceSnapshots)) throw new HttpError(409, 'audio_transform_stale', 'The admitted Song or source evidence changed; the retained derivative was not published.');
  return current;
}

export async function finalizeAudioTransform(job, retained, deps) {
  if (retained.requestSha256 !== audioTransformHash(job.request) || retained.receipt?.outputs?.length !== job.request.sources.length || retained.outputs?.length !== job.request.sources.length) throw new Error('Retained transform evidence does not describe the complete admitted source group.');
  // Reconcile a lost importer acknowledgement first. It may have committed at
  // the original revision before the artist subsequently edited the Song.
  const generationId = stableUuid(`audio-transform-generation:${job.id}`);
  const existing = await deps.getGenerationResult(generationId);
  if (!existing) await verifyCurrent(job, deps);
  const requestHash = audioTransformHash({ request: job.request, context: job.context, receiptSha256: retained.receiptSha256, outputs: retained.outputs });
  const now = new Date(retained.completedAt), durationMs = retained.outputs[0].sampleCount * 1000 / retained.outputs[0].sampleRateHz;
  const takes = retained.outputs.map((output, index) => ({ takeId: stableUuid(`audio-transform-take:${job.id}:${index}`), takeName: `Transformed audio ${index + 1}`, audioAssetId: output.assetId, scoreAssetId: null, receiptAssetId: retained.receiptAssetId, createdAt: now, createdAtSource: 'source_completed' }));
  if (!existing) await deps.importCompletedGeneration({ generationId, projectId: job.context.projectId, songId: job.songId, idempotencyKey: `audio-transform:${job.id}`, requestHash,
    requestJson: { request: job.request, context: job.context }, submittedRequestSha256: retained.requestSha256, submittedAbcSha256: null, submittedSettings: { mode: 'deterministic_dsp', processor: AUDIO_TRANSFORM_VERSION },
    renderer: { name: 'FFmpeg Rubber Band deterministic audio transformation', modelId: AUDIO_TRANSFORM_VERSION, backend: 'cpu', revision: retained.receipt.runtime.binarySha256, imageDigest: job.context.deploymentIdentity, configuration: retained.receipt.runtime },
    receipt: retained.receipt, evidenceClass: 'local_dsp_transform_receipt', submittedAt: new Date(job.createdAt), startedAt: new Date(job.createdAt), completedAt: now, wallMs: retained.receipt.wallMs, audioDurationMs: durationMs, rtf: retained.receipt.wallMs / durationMs,
    expectedSongPlan: { revisionId: job.request.baseRevisionId, documentSha256: job.context.documentSha256 }, expectedSourceAssets: job.context.sourceSnapshots.map(source => ({ assetId: source.assetId, sha256: source.sha256, decodeSampleRateHz: source.sampleRateHz, sampleCount: source.decodedFrameCount })),
    takes, otherAssetIds: [] });
  const readback = existing ?? await deps.getGenerationResult(generationId);
  if (readback?.generation?.songId?.toLowerCase() !== job.songId || readback.generation.requestHash !== requestHash || readback.generation.status !== 'succeeded' || readback.takes?.length !== takes.length
      || takes.some((take, index) => { const saved = readback.takes.find(value => value.id?.toLowerCase() === take.takeId); return !saved || saved.audio?.id?.toLowerCase() !== take.audioAssetId || saved.audio.sha256 !== retained.outputs[index].sha256 || saved.audio.byteCount !== retained.outputs[index].byteCount || saved.receipt?.id?.toLowerCase() !== retained.receiptAssetId || saved.receipt.sha256 !== retained.receiptSha256; })) throw new Error('Transform Take registration readback did not match every saved output and receipt.');
  return { generationId, takeIds: takes.map(take => take.takeId), sourcePlanRevisionId: job.request.baseRevisionId, currentSongRetargeted: false };
}

export function createAudioTransformPerformer(deps) {
  return async ({ job, workDir, signal, persistEvidence, persistProgress = async () => {} }) => {
    const current = await verifyCurrent(job, deps), config = await deps.configuration();
    if (audioTransformHash(config.qualification) !== job.context.qualificationSha256 || config.deploymentIdentity !== job.context.deploymentIdentity) throw new HttpError(409, 'audio_transform_runtime_changed', 'The transform runtime qualification changed after admission.');
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    const sources = [];
    for (let i = 0; i < current.snapshots.length; i++) {
      const asset = current.snapshots[i].asset, file = path.join(workDir, `source-${i + 1}.audio`), blob = await deps.downloadBlob(asset.blobName); let count = 0;
      if (!blob.readableStreamBody) throw new Error('Saved transform source bytes were not readable.');
      await pipeline(blob.readableStreamBody, new Transform({ transform(chunk, encoding, callback) { count += chunk.length; callback(count > AUDIO_TRANSFORM_LIMITS.maxInputBytes ? new Error('Transform source exceeds its byte limit.') : null, chunk); } }), createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
      if (count !== asset.byteCount) throw new Error('Downloaded transform source byte count changed.');
      sources.push({ ...job.context.sourceSnapshots[i], path: file });
    }
    const result = await deps.renderAudioTransform({ request: job.request, sources, workDir, ...config, signal });
    if (signal?.aborted) throw signal.reason;
    if (result.outputs.length !== sources.length || result.receipt.outputs.length !== sources.length) throw new Error('A partial linked transform cannot be registered.');
    const outputs = [];
    const progress = { requestSha256: audioTransformHash(job.request), outputs, registration: 'not_started', phase: 'saving_audio' };
    // Write intent before an external save and its assigned identity before upload.
    // A crash/lost acknowledgment is retained as uncertainty, never cancellation success.
    const retainProgress = () => persistProgress(structuredClone(progress));
    const save = async (kind, descriptor, operation) => {
      progress.phase = kind; progress.savingAsset = { ...descriptor, state: 'save_outcome_unconfirmed' };
      await retainProgress();
      try {
        const saved = await operation({ beforeUpload: async identity => {
          progress.savingAsset = { ...descriptor, ...identity, state: 'upload_or_registration_unconfirmed' };
          await retainProgress();
        } });
        progress.savingAsset = { ...progress.savingAsset, assetId: saved.asset.id, savedSha256: saved.asset.sha256, state: 'save_acknowledged' };
        await retainProgress();
        return saved;
      } catch (error) {
        if (error.assetRecovery) progress.savingAsset = { ...progress.savingAsset, ...error.assetRecovery };
        await retainProgress();
        throw error;
      }
    };
    for (const output of result.outputs) {
      const bytes = await readFile(output.path), measured = inspectTransformWav(bytes);
      if (sha256Hex(bytes) !== output.sha256 || measured.sampleCount !== output.sampleCount || measured.sampleRateHz !== output.sampleRateHz || measured.channels !== output.channels || bytes.length !== output.byteCount) throw new Error('Actual transform output bytes differ from their receipt.');
      const saved = await save('saving_audio', { sourceAssetId: output.sourceAssetId, sha256: output.sha256, byteCount: output.byteCount }, hooks => deps.persistFileAsset({ path: output.path, sha256: output.sha256, byteCount: output.byteCount, contentType: 'audio/wav', durationMs: output.sampleCount * 1000 / output.sampleRateHz, sampleRateHz: output.sampleRateHz, channels: output.channels,
        metadata: { role: 'generated_audio', kind: 'deterministic_dsp_derivative', decodedSampleCount: output.sampleCount, decodeEvidence: { decoder: 'service-road-float32-wav-inspector', version: '1', sampleRateHz: output.sampleRateHz, channels: output.channels, sampleCount: output.sampleCount } },
        provenance: { source: AUDIO_TRANSFORM_VERSION, songId: job.songId, jobId: job.id, sourceAssetId: output.sourceAssetId, sourcePlanRevisionId: job.request.baseRevisionId } }, undefined, hooks));
      if (saved.asset.sha256 !== output.sha256 || saved.asset.byteCount !== output.byteCount) throw new Error('Saved transform asset identity changed.');
      const { path: ignored, ...visible } = output; outputs.push({ ...visible, assetId: saved.asset.id });
      delete progress.savingAsset; await retainProgress();
      if (signal?.aborted && outputs.length < result.outputs.length) throw signal.reason;
    }
    const receipt = { ...result.receipt, songId: job.songId, jobId: job.id, sourcePlanRevisionId: job.request.baseRevisionId, assetManifest: outputs };
    const bytes = Buffer.from(JSON.stringify(receipt, null, 2)), saved = await save('saving_receipt', { sha256: sha256Hex(bytes), byteCount: bytes.length }, hooks => deps.persistAsset({ bytes, contentType: 'application/json', metadata: { kind: 'audio_transform_receipt' }, provenance: { source: AUDIO_TRANSFORM_VERSION, songId: job.songId, jobId: job.id } }, undefined, hooks));
    if (saved.asset.sha256 !== sha256Hex(bytes) || saved.asset.byteCount !== bytes.length) throw new Error('Saved transform receipt identity changed.');
    const retained = { requestSha256: audioTransformHash(job.request), outputs, receipt, receiptAssetId: saved.asset.id, receiptSha256: saved.asset.sha256, completedAt: new Date().toISOString() };
    await persistEvidence(retained);
    delete progress.savingAsset; progress.receiptAssetId = saved.asset.id; progress.phase = 'retained'; await retainProgress();
    if (signal?.aborted) throw signal.reason;
    progress.registration = 'outcome_unknown'; progress.phase = 'registering_take'; await retainProgress();
    const output = await finalizeAudioTransform(job, retained, deps);
    progress.registration = 'confirmed'; progress.phase = 'complete'; await retainProgress();
    return { outputs, receipt, output };
  };
}

let configured;
export function configuredAudioTransforms() {
  if (configured) return configured;
  const deps = { getAsset, getSong, getSongPlan, getSongAudioRegionSource, importCompletedGeneration, getGenerationResult, persistAsset, persistFileAsset, downloadBlob, renderAudioTransform };
  deps.configuration = async () => {
    const enabled = process.env.CONTROL_AUDIO_TRANSFORM_ENABLED === 'true', deploymentIdentity = process.env.CONTROL_AUDIO_TRANSFORM_IMAGE_DIGEST; let qualification;
    if (enabled) { const file = process.env.CONTROL_AUDIO_TRANSFORM_QUALIFICATION; if (!file || (await stat(file)).size > 1024 * 1024) throw new HttpError(503, 'audio_transform_unavailable', 'Configure a bounded measured transform qualification receipt.'); qualification = JSON.parse(await readFile(file, 'utf8')); }
    return { enabled, qualification, deploymentIdentity };
  };
  deps.capability = async () => { try { return await audioTransformCapability(await deps.configuration()); } catch (error) { return { available: false, diagnostic: error.message }; } };
  deps.jobs = createStemJobs({ root: process.env.CONTROL_AUDIO_TRANSFORM_SPOOL || path.join(stemAppRoot, 'transform-jobs'), jobKind: 'audio_transform', capability: deps.capability, perform: createAudioTransformPerformer(deps) });
  configured = deps; return deps;
}

export async function dispatchAudioTransformRoute({ method, pathname, body, idempotencyKey }, deps) {
  const match = pathname.match(/^\/v1\/songs\/([^/]+)\/audio-transforms(?:\/([^/]+))?(?:\/(cancel|reconcile))?$/);
  if (pathname !== '/v1/audio-transform-capability' && !match) return null;
  deps ??= configuredAudioTransforms();
  if (pathname === '/v1/audio-transform-capability') return method === 'GET' ? { status: 200, body: await deps.capability() } : null;
  const songId = requireUuid(match[1], 'songId'), id = match[2] ? requireUuid(match[2], 'jobId') : null;
  const song = await deps.getSong(songId); if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  if (method === 'GET' && !match[3]) { const result = id ? await deps.jobs.get(songId, id, { readOnly: true }) : await deps.jobs.list(songId, { readOnly: true }); if (id && !result) throw new HttpError(404, 'not_found', 'Transform job was not found.'); return { status: 200, body: id ? { job: result } : { jobs: result } }; }
  if (method !== 'POST') return null;
  if (id && match[3]) { if (body && Object.keys(body).length) throw new HttpError(400, 'invalid_audio_transform', 'Recovery and cancellation do not accept new transform inputs.'); return { status: 200, body: { job: match[3] === 'cancel' ? await deps.jobs.cancel(songId, id) : await deps.jobs.reconcile(songId, id, (job, retained) => finalizeAudioTransform(job, retained, deps)) } }; }
  if (id) return null;
  const request = validateAudioTransformRequest(body);
  if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) throw new HttpError(400, 'invalid_idempotency_key', 'Provide an 8–160 character Idempotency-Key.');
  const prior = await deps.jobs.get(songId, stableUuid(`audio_transform:${songId}:${idempotencyKey}`));
  if (prior) { if (prior.requestSha256 !== audioTransformHash(request)) throw new HttpError(409, 'idempotency_conflict', 'This transform key belongs to different inputs.'); return { status: 200, body: { job: prior, reused: true } }; }
  const current = await currentContext(songId, request, deps), config = await deps.configuration();
  const capability = await deps.capability(); if (!capability.available) throw new HttpError(503, 'audio_transform_unavailable', capability.diagnostic);
  const result = await deps.jobs.start({ songId, sourceAssetId: request.sources[0].assetId, sourceSha256: request.sources[0].sha256, idempotencyKey, request,
    context: { projectId: song.projectId, documentSha256: current.documentSha256, sourceSnapshots: current.sourceSnapshots, qualificationSha256: audioTransformHash(config.qualification), deploymentIdentity: config.deploymentIdentity } });
  return { status: result.reused ? 200 : 202, body: { ...result, statusUrl: `/control/v1/songs/${songId}/audio-transforms/${result.job.id}` } };
}
