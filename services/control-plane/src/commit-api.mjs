import {listMusicReferences,getPlanReviewState} from './phase-a-repository.mjs';
import { persistWithQueueWake } from './queue-wake.mjs';
import { assertProviderDispatchEnabled, providerDispatchEnabled } from './provider-dispatch.mjs';
import { downloadBlob } from './blob.mjs';
import { config, requireBlobConfig } from './config.mjs';
import { compileSongCommit, validateCommitEnvelope, evaluationSchema } from './commit.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, validateGenerationInput } from './domain.mjs';
import { getAsset, getSong, isSongAssetLinked } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';

const sameUuid = (left, right) => String(left || '').toLowerCase() === String(right || '').toLowerCase();

async function readAssetBytes(asset, assetId, songId, repository) {
  if (!asset) return null;
  if (repository.readAbcAsset) return repository.readAbcAsset(asset, assetId, songId);
  const linked = await (repository.isSongAssetLinked || isSongAssetLinked)(songId, assetId);
  if (!linked) return null;
  if (!String(asset.contentType || '').toLowerCase().startsWith('text/x-abc')) return null;
  requireBlobConfig();
  const download = await (repository.downloadBlob || downloadBlob)(asset.blobName);
  if (!download?.readableStreamBody) throw new HttpError(502, 'asset_read_failed', `ABC asset ${assetId} did not return a content stream.`);
  const chunks = [];
  let size = 0;
  for await (const chunk of download.readableStreamBody) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new HttpError(422, 'abc_asset_too_large', 'An ABC asset must not exceed 1 MiB.');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('utf8');
  if (!bytes.length || !Buffer.from(text, 'utf8').equals(bytes)) throw new HttpError(422, 'abc_asset_invalid_utf8', `ABC asset ${assetId} must contain non-empty valid UTF-8 text.`);
  const sha256 = sha256Hex(bytes);
  if (asset.sha256 && asset.sha256 !== sha256) throw new HttpError(502, 'asset_hash_mismatch', `ABC asset ${assetId} does not match its stored SHA-256.`);
  return { assetId, sha256, text };
}

async function prepareSongCommit(songId, envelope, repository, runtimeConfig) {
  const song = await (repository.getSong || getSong)(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  const plan = await (repository.getSongPlan || getSongPlan)(songId);
  if (!plan) throw new HttpError(409, 'song_plan_not_created', 'Create a Song Plan before committing a full song.');
  if (plan.currentRevision?.id?.toLowerCase() !== envelope.planRevisionId) {
    throw new HttpError(409, 'stale_plan_revision', 'The selected PlanRevision is no longer current. Reload the Song Plan before committing.', { currentRevisionId: plan.currentRevision?.id || null });
  }
  const previewSets = repository.listPreviewSets ? await repository.listPreviewSets(songId) : [];
  const previewSetIds = [...new Set((plan.currentRevision.document.previewDirections || []).map(direction => direction.previewSetId.toLowerCase()))];
  const knownPreviewSetIds = new Set(previewSets.map(preview => String(preview.id).toLowerCase()));
  const externalPreviewSetIds = previewSetIds.filter(id => !knownPreviewSetIds.has(id));
  if (externalPreviewSetIds.length && repository.getPreviewSet) {
    const externalPreviewSets = await Promise.all(externalPreviewSetIds.map(id => repository.getPreviewSet(id)));
    previewSets.push(...externalPreviewSets.filter(Boolean));
  }
  const audioWorkbench = repository.listAudioWorkbench ? await repository.listAudioWorkbench(songId) : { assets: [], regions: [] };
  const abcIds = envelope.settings.useCompositionProjection ? [] : [...new Set((plan.currentRevision.document.sectionDefinitions || [])
    .map(definition => definition.abc?.assetId)
    .filter(Boolean))];
  const abcAssets = [];
  for (const assetId of abcIds) {
    const asset = await (repository.getAsset || getAsset)(assetId);
    const saved = await readAssetBytes(asset, assetId, songId, repository);
    if (saved) abcAssets.push(saved);
  }
  const configured = Boolean(runtimeConfig.rendererUrl && runtimeConfig.rendererRevision && runtimeConfig.rendererImageDigest);
  const renderer = {
    name: 'Accepted Service Road T4 YuE2 renderer',
    modelId: runtimeConfig.rendererModelId || 'yue2-q4',
    backend: 'cuda',
    revision: runtimeConfig.rendererRevision || '',
    imageDigest: runtimeConfig.rendererImageDigest || '',
    configured,
    configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true }
  };
  const productionReferences = plan.currentRevision.document.production ? await (repository.listMusicReferences || listMusicReferences)(songId) : [];
  const productionPlanReview = plan.currentRevision.document.production ? (await (repository.getPlanReviewState || getPlanReviewState)(songId)).review : null;
  const compiled = compileSongCommit({ song, plan, envelope, renderer, abcAssets, previewSets, audioWorkbench, productionReferences, productionPlanReview });
  return { song, plan, compiled, renderer };
}

function validateEvaluation(body, { compositionSchemaVersion = 1 } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_evaluation', 'A JSON object is required.');
  const allowed = ['rating', 'worked', 'needsWork', 'note', 'sections'];
  const unknown = Object.keys(body).filter(key => !allowed.includes(key));
  if (unknown.length) throw new HttpError(400, 'invalid_evaluation', `Unknown field(s): ${unknown.join(', ')}.`);
  if (body.rating != null && !evaluationSchema.rating.has(body.rating)) throw new HttpError(400, 'invalid_evaluation', 'rating must be keep, maybe, reject, or null.');
  function traits(value, field) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > evaluationSchema.legacyTraits.size) throw new HttpError(400, 'invalid_evaluation', `${field} must be an array of supported legacy traits.`);
    const normalized = value.map(item => String(item).trim());
    if (normalized.some(item => !evaluationSchema.legacyTraits.has(item)) || new Set(normalized).size !== normalized.length) {
      throw new HttpError(400, 'invalid_evaluation', `${field} contains an unsupported or duplicate trait.`);
    }
    return normalized;
  }
  function plainNote(note, field) {
    if (note == null) return undefined;
    if (typeof note !== 'string' || note.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) {
      throw new HttpError(400, 'invalid_evaluation', `${field} must be plain text no longer than 2000 characters.`);
    }
    return note;
  }
  const result = {};
  if (Object.hasOwn(body, 'rating')) result.rating = body.rating;
  if (Object.hasOwn(body, 'worked')) result.worked = traits(body.worked, 'worked');
  if (Object.hasOwn(body, 'needsWork')) result.needsWork = traits(body.needsWork, 'needsWork');
  if (Object.hasOwn(body, 'note')) result.note = plainNote(body.note, 'note');
  if (Object.hasOwn(body, 'sections')) {
    if (!Array.isArray(body.sections) || body.sections.length > 512) throw new HttpError(400, 'invalid_evaluation', 'sections must be an array of at most 512 section reviews.');
    const seenSections = new Set();
    result.sections = body.sections.map((section, index) => {
      if (!section || typeof section !== 'object' || Array.isArray(section)) throw new HttpError(400, 'invalid_evaluation', `sections[${index}] must be an object.`);
      const keys = Object.keys(section);
      if (keys.some(key => !['sectionInstanceId', 'traits', 'note'].includes(key))) throw new HttpError(400, 'invalid_evaluation', `sections[${index}] contains an unknown field.`);
      const sectionInstanceId = typeof section.sectionInstanceId === 'string' ? (compositionSchemaVersion === 3 ? section.sectionInstanceId : section.sectionInstanceId.toLowerCase()) : '';
      const validId = compositionSchemaVersion === 3 ? /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(sectionInstanceId) : /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(sectionInstanceId);
      if (!validId) throw new HttpError(400, 'invalid_evaluation', `sections[${index}].sectionInstanceId must be a ${compositionSchemaVersion === 3 ? 'stable occurrence ID' : 'UUID'}.`);
      if (seenSections.has(sectionInstanceId)) throw new HttpError(400, 'invalid_evaluation', 'sections contains a duplicate sectionInstanceId.');
      seenSections.add(sectionInstanceId);
      if (!Array.isArray(section.traits) || section.traits.length > evaluationSchema.traits.size) throw new HttpError(400, 'invalid_evaluation', `sections[${index}].traits must be an array of supported trait reviews.`);
      const seenTraits = new Set();
      const normalizedTraits = section.traits.map((trait, traitIndex) => {
        if (!trait || typeof trait !== 'object' || Array.isArray(trait) || Object.keys(trait).some(key => !['trait', 'state', 'note'].includes(key))) throw new HttpError(400, 'invalid_evaluation', `sections[${index}].traits[${traitIndex}] is invalid.`);
        if (!evaluationSchema.traits.has(trait.trait) || !evaluationSchema.traitStates.has(trait.state) || seenTraits.has(trait.trait)) throw new HttpError(400, 'invalid_evaluation', `sections[${index}].traits[${traitIndex}] has an unsupported or duplicate trait/state.`);
        seenTraits.add(trait.trait);
        const normalized = { trait: trait.trait, state: trait.state };
        if (Object.hasOwn(trait, 'note')) normalized.note = plainNote(trait.note, `sections[${index}].traits[${traitIndex}].note`);
        return normalized;
      });
      const normalized = { sectionInstanceId, traits: normalizedTraits };
      if (Object.hasOwn(section, 'note')) normalized.note = plainNote(section.note, `sections[${index}].note`);
      return normalized;
    });
  }
  return result;
}

function rendererStatus(compiled) {
  return {
    model: compiled.renderer.modelId,
    backend: compiled.renderer.backend,
    revision: compiled.renderer.revision || null,
    imageDigest: compiled.renderer.imageDigest || null,
    configured: compiled.renderer.configured,
    readinessProbed: false,
    gpuAction: 'A commit queues generation and may wake the T4; preflight sent no renderer traffic.'
  };
}

export async function dispatchCommitRoute({ method, pathname, body, idempotencyKey }, repository, notifyWorker = async () => {}, runtimeConfig = config) {
  const preflightMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/commits\/preflight$/);
  if (preflightMatch) {
    if (method !== 'POST') return null;
    const songId = requireUuid(preflightMatch[1], 'songId');
    const envelope = validateCommitEnvelope(body);
    if (!idempotencyKey || idempotencyKey !== envelope.idempotencyKey) throw new HttpError(400, 'idempotency_key_mismatch', 'The Idempotency-Key header must match the body idempotencyKey.');
    const { compiled } = await prepareSongCommit(songId, envelope, repository, runtimeConfig);
    return {
      status: 200,
      body: {
        preflight: {
          commitId: envelope.commitId,
          generationId: envelope.clientGenerationId,
          planId: compiled.manifest.planId,
          planRevisionId: compiled.manifest.planRevisionId,
          revisionNumber: compiled.manifest.planRevisionNumber,
          manifest: compiled.manifest,
          manifestSha256: compiled.manifestSha256,
          rendererRequest: compiled.rendererRequest,
          compositionProjection: compiled.compositionProjection,
          requestHash: compiled.requestHash,
          readiness: compiled.readiness,
          renderer: rendererStatus(compiled),
          expectedDurationMs: compiled.approxExpectedDurationMs
        }
      }
    };
  }

  const songCommitsMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/commits$/);
  if (songCommitsMatch) {
    const songId = requireUuid(songCommitsMatch[1], 'songId');
    if (method === 'GET') {
      if (!await (repository.getSong || getSong)(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
      return { status: 200, body: { commits: await repository.listSongCommits(songId) } };
    }
    if (method !== 'POST') return null;
    assertProviderDispatchEnabled(runtimeConfig);
    const envelope = validateCommitEnvelope(body, { requireManifestHash: true });
    if (!idempotencyKey || idempotencyKey !== envelope.idempotencyKey) throw new HttpError(400, 'idempotency_key_mismatch', 'The Idempotency-Key header must match the body idempotencyKey.');
    const existing = await repository.findSongCommitByIdempotencyKey(envelope.idempotencyKey);
    if (existing) {
      if (!sameUuid(existing.id, envelope.commitId) || !sameUuid(existing.songId, songId) || !sameUuid(existing.generationId, envelope.clientGenerationId) || existing.manifestSha256 !== envelope.manifestSha256) {
        throw new HttpError(409, 'commit_idempotency_conflict', 'This Idempotency-Key is already bound to another Commit manifest.');
      }
      const recovered = await repository.getSongCommit(existing.id);
      if (!recovered) throw new HttpError(500, 'commit_recovery_failed', 'The existing Commit could not be loaded for recovery.');
      const workerWake = providerDispatchEnabled(runtimeConfig) && recovered.generation?.status === 'queued' ? await notifyWorker() : undefined;
      return { status: 200, body: { ...recovered, ...(workerWake ? { workerWake } : {}), reused: true, statusUrl: `/control/v1/commits/${existing.id}`, resultUrl: `/control/v1/commits/${existing.id}/result` } };
    }
    const { song, plan, compiled, renderer } = await prepareSongCommit(songId, envelope, repository, runtimeConfig);
    if (!compiled.readiness.ready) {
      throw new HttpError(409, 'commit_blocked', 'Resolve the blocking items in the Commit preflight before sending this song to YuE2.', { readiness: compiled.readiness.items });
    }
    if (!renderer.configured) throw new HttpError(503, 'renderer_not_configured', 'Pin the accepted T4 renderer URL, revision, and image digest before accepting Commit requests.');
    if (compiled.manifestSha256 !== envelope.manifestSha256) {
      throw new HttpError(409, 'commit_preflight_changed', 'The current Plan, references, renderer snapshot, or compiled request changed after preflight. Review the new preflight before committing.', {
        expectedManifestSha256: envelope.manifestSha256,
        currentManifestSha256: compiled.manifestSha256
      });
    }
    const input = validateGenerationInput({
      projectId: song.projectId,
      songId,
      clientGenerationId: envelope.clientGenerationId,
      request: compiled.request
    }, envelope.idempotencyKey, {stylePolicy:compiled.requestStylePolicy});
    const submittedSettings = {
      ...compiled.rendererRequest,
      commit_id: envelope.commitId,
      commit_manifest_sha256: compiled.manifestSha256,
      plan_id: plan.songPlanId,
      plan_revision_id: plan.currentRevision.id,
      plan_revision_number: plan.currentRevision.revisionNumber,
      compiler_version: compiled.manifest.compilerVersion,
      ...(compiled.productionCompilation ? {production_compilation_sha256:compiled.productionCompilation.contentHash,
        production_binding:compiled.productionCompilation.binding} : {})
    };
    const { result: saved, workerWake } = await persistWithQueueWake(() => repository.createSongCommit({
      songId,
      planId: plan.songPlanId,
      planRevisionId: plan.currentRevision.id,
      input,
      generationId: envelope.clientGenerationId,
      commitId: envelope.commitId,
      manifest: compiled.manifest,
      manifestSha256: compiled.manifestSha256,
      renderer,
      submittedSettings,
      submittedRequestSha256: compiled.rendererRequest.submitted_request_sha256,
      submittedAbcSha256: compiled.rendererRequest.submitted_abc_sha256 || null
    }), notifyWorker, runtimeConfig);
    if (saved.conflict) throw new HttpError(409, 'commit_idempotency_conflict', 'This Commit ID or Idempotency-Key is already bound to different content.');
    if (saved.missingSong) throw new HttpError(404, 'not_found', 'Song does not belong to the selected project.');
    if (saved.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'Create a Song Plan explicitly before committing.');
    if (saved.stale) throw new HttpError(409, 'stale_plan_revision', 'The Song Plan changed during preflight. Reload the Song and preflight again.', { currentRevisionId: saved.currentRevisionId });
    if (saved.invalidPlanAsset) throw new HttpError(409, 'commit_source_changed', 'A referenced Plan asset or arrangement source changed or is no longer valid for this Song.', saved.invalidPlanAsset);
    if (saved.invalidPlanContext) throw new HttpError(409, 'commit_source_changed', 'A Preview or Inspiration reference changed or is no longer valid for this Song.', saved.invalidPlanContext);
    const committed = await repository.getSongCommit(envelope.commitId);
    if (!committed) throw new HttpError(500, 'commit_recovery_failed', 'The new Commit was saved but could not be loaded.');
    return {
      status: saved.reused ? 200 : 202,
      body: {
        ...committed,
        reused: Boolean(saved.reused),
        ...(workerWake ? { workerWake } : {}),
        statusUrl: `/control/v1/commits/${envelope.commitId}`,
        resultUrl: `/control/v1/commits/${envelope.commitId}/result`
      }
    };
  }

  const commitResultMatch = pathname.match(/^\/v1\/commits\/([^/]+)\/result$/);
  if (commitResultMatch) {
    if (method !== 'GET') return null;
    const commitId = requireUuid(commitResultMatch[1], 'commitId');
    const saved = await repository.getSongCommit(commitId);
    if (!saved) throw new HttpError(404, 'not_found', 'Commit was not found.');
    if (providerDispatchEnabled(runtimeConfig) && saved.generation.status === 'queued') void notifyWorker();
    if (!['succeeded', 'failed'].includes(saved.generation.status)) {
      throw new HttpError(409, 'generation_pending', 'Commit generation has not completed yet.', { status: saved.generation.status, generationId: saved.generation.id });
    }
    const result = await repository.getSongCommitResult(commitId);
    return { status: 200, body: { commit: result.commit, result: result.result } };
  }

  const commitMatch = pathname.match(/^\/v1\/commits\/([^/]+)$/);
  if (commitMatch) {
    if (method !== 'GET') return null;
    const commitId = requireUuid(commitMatch[1], 'commitId');
    const saved = await repository.getSongCommit(commitId);
    if (!saved) throw new HttpError(404, 'not_found', 'Commit was not found.');
    if (providerDispatchEnabled(runtimeConfig) && saved.generation.status === 'queued') void notifyWorker();
    return { status: 200, body: saved };
  }

  const evaluationMatch = pathname.match(/^\/v1\/takes\/([^/]+)\/evaluation$/);
  if (evaluationMatch) {
    const takeId = requireUuid(evaluationMatch[1], 'takeId');
    if (method === 'GET') {
      const evaluation = await repository.getTakeEvaluation(takeId);
      if (!evaluation) return { status: 200, body: { evaluation: null } };
      return { status: 200, body: { evaluation } };
    }
    if (method === 'PUT') {
      const source = await repository.getTakeReviewSource(takeId);
      if (!source) throw new HttpError(404, 'not_found', 'Take was not found.');
      const evaluation = validateEvaluation(body, source);
      if (evaluation.sections) {
        const validIds = new Set((source.sections || []).map(section => source.compositionSchemaVersion === 3 ? String(section.sectionInstanceId) : String(section.sectionInstanceId).toLowerCase()));
        const invalid = evaluation.sections.find(section => !validIds.has(section.sectionInstanceId));
        if (invalid) throw new HttpError(400, 'invalid_evaluation', `sectionInstanceId ${invalid.sectionInstanceId} does not belong to this Take's source PlanSnapshot.`);
      }
      const result = await repository.saveTakeEvaluation({ takeId, ...evaluation });
      if (!result) throw new HttpError(404, 'not_found', 'Take was not found.');
      return { status: 200, body: { evaluation: result } };
    }
  }

  return null;
}

export { prepareSongCommit, validateEvaluation };
