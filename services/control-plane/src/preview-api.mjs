import { persistWithQueueWake } from './queue-wake.mjs';
import { assertProviderDispatchEnabled, providerDispatchEnabled } from './provider-dispatch.mjs';
import { downloadBlob } from './blob.mjs';
import { config, requireBlobConfig } from './config.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { getAsset, getSong, isSongAssetLinked } from './repository.mjs';
import { compilePreviewCandidates, previewSectionFromDocument, previewSectionSnapshot, validatePreviewDecision, validatePreviewSetInput } from './preview.mjs';
import { compileCanonicalPreview, validateCanonicalPreviewInput } from './canonical-preview.mjs';

async function readAbcAsset(assetId, songId) {
  const asset = await getAsset(assetId);
  if (!asset) throw new HttpError(400, 'invalid_plan_abc_asset', 'The section ABC asset does not exist.', { assetId, reason: 'asset_not_found' });
  if (!await isSongAssetLinked(songId, assetId)) {
    throw new HttpError(400, 'invalid_plan_abc_asset', 'The section ABC asset must already be linked to this Song.', { assetId, reason: 'asset_not_linked_to_song' });
  }
  if (typeof asset.contentType !== 'string' || !asset.contentType.toLowerCase().startsWith('text/x-abc')) {
    throw new HttpError(400, 'invalid_plan_abc_asset', 'The referenced asset must have a content type beginning with text/x-abc.', { assetId, reason: 'asset_not_abc_content' });
  }
  requireBlobConfig();
  const result = await downloadBlob(asset.blobName);
  if (!result.readableStreamBody) throw new HttpError(502, 'storage_error', 'The referenced ABC asset did not return a content stream.');
  const chunks = [];
  let size = 0;
  for await (const chunk of result.readableStreamBody) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new HttpError(400, 'invalid_plan_abc_asset', 'A section ABC asset must not exceed 1 MiB.', { assetId, reason: 'asset_too_large' });
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('utf8');
  if (!bytes.length || !Buffer.from(text, 'utf8').equals(bytes)) {
    throw new HttpError(400, 'invalid_plan_abc_asset', 'The referenced ABC asset must contain non-empty valid UTF-8 text.', { assetId, reason: 'invalid_utf8' });
  }
  const sha256 = sha256Hex(bytes);
  if (asset.sha256 && asset.sha256 !== sha256) throw new HttpError(502, 'asset_hash_mismatch', 'The referenced ABC asset bytes do not match their stored SHA-256.');
  return { source: 'plan_asset', assetId, sha256, text };
}

function validateApplyBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_preview_apply', 'A JSON object is required.');
  const unknown = Object.keys(body).filter(key => !['baseRevisionId', 'useCandidateAbcAsSectionDraft'].includes(key));
  if (unknown.length) throw new HttpError(400, 'invalid_preview_apply', `Unknown field(s): ${unknown.join(', ')}.`);
  const baseRevisionId = requireUuid(body.baseRevisionId, 'baseRevisionId');
  const useCandidateAbcAsSectionDraft = body.useCandidateAbcAsSectionDraft ?? false;
  if (typeof useCandidateAbcAsSectionDraft !== 'boolean') throw new HttpError(400, 'invalid_preview_apply', 'useCandidateAbcAsSectionDraft must be a boolean.');
  return { baseRevisionId, useCandidateAbcAsSectionDraft };
}

function staleError(currentRevision, message) {
  return new HttpError(409, 'stale_plan_revision', message, { currentRevision });
}

export async function dispatchPreviewRoute({ method, pathname, body, idempotencyKey }, repository, notifyWorker = async () => {}, runtimeConfig = config) {
  const canonicalPreflight = pathname.match(/^\/v1\/songs\/([^/]+)\/preview-sets\/preflight$/);
  if (canonicalPreflight && method === 'POST') {
    const songId = requireUuid(canonicalPreflight[1], 'songId');
    const input = validateCanonicalPreviewInput(body);
    const source = await repository.getCanonicalPreviewSource(songId, input.proposalId);
    if (source.missingSong) throw new HttpError(404, 'not_found', 'Song was not found.');
    if (source.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'The Song needs a saved Plan revision.');
    if (source.missingProposal) throw new HttpError(404, 'preview_proposal_not_found', 'The saved musical alternatives were not found in this Song.');
    if (String(source.songId).toLowerCase() !== songId.toLowerCase()) throw new HttpError(409, 'preview_source_mismatch', 'The saved preview source belongs to another Song.');
    const preparation = compileCanonicalPreview({ source, input, modelId: runtimeConfig.rendererModelId || 'yue2-q4' });
    return { status: 200, body: {
      preparation,
      execution: {
        providerContacted: false, jobsCreated: 0,
        rendererConfigured: Boolean(runtimeConfig.rendererUrl && runtimeConfig.rendererRevision && runtimeConfig.rendererImageDigest),
        dispatchEnabled: providerDispatchEnabled(runtimeConfig),
        productionReady: false
      }
    } };
  }
  const canonicalCollection = pathname.match(/^\/v1\/songs\/([^/]+)\/canonical-preview-sets$/);
  if (canonicalCollection) {
    const songId = requireUuid(canonicalCollection[1], 'songId');
    if (method === 'GET') {
      if (!await (repository.getSong || getSong)(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
      return { status: 200, body: { previewSets: await repository.listCanonicalPreviewSets(songId) } };
    }
    if (method !== 'POST') return null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_canonical_preview', 'A JSON object is required.');
    const { preparationSha256, ...rawInput } = body;
    if (typeof preparationSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(preparationSha256)) throw new HttpError(400, 'invalid_canonical_preview', 'Supply the exact reviewed preparationSha256 from canonical preflight.');
    const input = validateCanonicalPreviewInput(rawInput);
    const normalizedKey = String(idempotencyKey || '').trim();
    if (normalizedKey.length < 8 || normalizedKey.length > 200) throw new HttpError(400, 'invalid_request', 'Idempotency-Key must contain 8 to 200 characters.');
    const requestHash = sha256Hex(stableJson({ compilerVersion: 2, songId, input, preparationSha256 }));
    // Recovery is a read of an already-authorized immutable comparison, even if
    // the Song moved or dispatch was subsequently disabled. It never reenqueues.
    const recoverPrior = async () => {
      const prior = await repository.findPreviewSetByIdempotencyKey(normalizedKey, requestHash);
      if (prior?.conflict) throw new HttpError(409, 'preview_idempotency_conflict', 'This Idempotency-Key is already bound to a different Preview request.');
      if (!prior) return null;
      const previewSet = await repository.getPreviewSet(prior.previewSetId, songId);
      if (!previewSet || previewSet.scopeKind !== 'canonical_occurrence_v1') throw new HttpError(500, 'preview_recovery_failed', 'The committed canonical Preview Set could not be loaded for recovery.');
      const workerWake = providerDispatchEnabled(runtimeConfig) && ['queued', 'running', 'partial'].includes(previewSet.status) ? await notifyWorker() : undefined;
      return { status: 200, body: { previewSet, reused: true, ...(workerWake ? { workerWake } : {}) } };
    };
    const recovered = await recoverPrior();
    if (recovered) return recovered;
    const modelId = runtimeConfig.rendererModelId || 'yue2-q4';
    try {
      assertProviderDispatchEnabled(runtimeConfig);
      if (!runtimeConfig.rendererUrl || !runtimeConfig.rendererRevision || !runtimeConfig.rendererImageDigest) throw new HttpError(503, 'renderer_not_configured', 'Pin the accepted renderer URL, revision and image digest before accepting generated auditions.');
      if (!runtimeConfig.storageAccount || !runtimeConfig.storageContainer) throw new HttpError(503, 'storage_not_configured', 'Configure private Blob Storage before accepting generated auditions.');
      const source = await repository.getCanonicalPreviewSource(songId, input.proposalId);
      if (source.missingSong) throw new HttpError(404, 'not_found', 'Song was not found.');
      if (source.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'The Song needs a saved Plan revision.');
      if (source.missingProposal) throw new HttpError(404, 'preview_proposal_not_found', 'The saved musical alternatives were not found in this Song.');
      if (String(source.songId).toLowerCase() !== songId) throw new HttpError(409, 'preview_source_mismatch', 'The saved preview source belongs to another Song.');
      const preparation = compileCanonicalPreview({ source, input, modelId });
      if (preparation.status !== 'prepared_with_losses') throw new HttpError(409, 'canonical_preview_blocked', 'Resolve the native musical projection blockers before generating.', { preparation });
      if (preparation.reportSha256 !== preparationSha256) throw new HttpError(409, 'canonical_preview_preparation_changed', 'Review the current exact preview preparation and losses before generating.', { preparation });
    } catch (error) {
      // A competing same-key transaction may have committed after the first
      // probe but before a newer Song revision made preflight stale. Recover it
      // before exposing a rejection that could invite a duplicate new request.
      const raced = await recoverPrior();
      if (raced) return raced;
      throw error;
    }
    const { result: saved, workerWake } = await persistWithQueueWake(() => repository.createCanonicalPreviewSet({
      songId, input, preparationSha256, idempotencyKey: normalizedKey, requestHash,
      renderer: { name: 'Accepted Service Road YuE2 renderer', modelId, backend: 'cuda', revision: runtimeConfig.rendererRevision, imageDigest: runtimeConfig.rendererImageDigest, configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true } }
    }), notifyWorker, runtimeConfig);
    if (saved.conflict) throw new HttpError(409, 'preview_idempotency_conflict', 'This Idempotency-Key is already bound to a different Preview request.');
    if (saved.missingSong) throw new HttpError(404, 'not_found', 'Song was not found.');
    if (saved.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'The Song needs a saved Plan revision.');
    if (saved.missingProposal) throw new HttpError(404, 'preview_proposal_not_found', 'The saved musical alternatives were not found in this Song.');
    if (saved.stale) throw staleError(saved.currentRevision, 'The Song changed during admission. No new audition jobs were created.');
    const previewSet = await repository.getPreviewSet(saved.previewSetId, songId);
    if (!previewSet) throw new HttpError(500, 'preview_recovery_failed', 'The saved generated audition could not be loaded. Retry with the same Idempotency-Key to recover it.');
    return { status: saved.reused ? 200 : 202, body: { previewSet, reused: saved.reused, ...(workerWake ? { workerWake } : {}) } };
  }
  const songCollectionMatch = pathname.match(/^\/v1\/songs\/([^/]+)\/preview-sets$/);
  if (songCollectionMatch) {
    const songId = requireUuid(songCollectionMatch[1], 'songId');
    if (method === 'GET') {
      if (!await getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
      return { status: 200, body: { previewSets: await repository.listPreviewSets(songId) } };
    }
    if (method !== 'POST') return null;
    assertProviderDispatchEnabled(runtimeConfig);
    const normalizedKey = String(idempotencyKey || '').trim();
    if (normalizedKey.length < 8 || normalizedKey.length > 200) {
      throw new HttpError(400, 'invalid_request', 'Idempotency-Key must contain 8 to 200 characters.');
    }
    const input = validatePreviewSetInput(body);
    // The idempotency identity is the canonical client request, not the current Plan/Blob
    // state. Check it before looking up the current revision so a committed request can be
    // recovered after a lost response even if the Plan has since advanced.
    const requestHash = sha256Hex(stableJson({ songId, input }));
    const prior = await repository.findPreviewSetByIdempotencyKey(normalizedKey, requestHash);
    if (prior?.conflict) throw new HttpError(409, 'preview_idempotency_conflict', 'This Idempotency-Key is already bound to a different Preview request.');
    if (prior) {
      const previewSet = await repository.getPreviewSet(prior.previewSetId, songId);
      if (!previewSet) throw new HttpError(500, 'preview_recovery_failed', 'The committed Preview Set could not be loaded for idempotent recovery.');
      const workerWake = providerDispatchEnabled(runtimeConfig) && ['queued', 'running', 'partial'].includes(previewSet.status) ? await notifyWorker() : undefined;
      return { status: 200, body: { previewSet, reused: true, ...(workerWake ? { workerWake } : {}) } };
    }
    if (!runtimeConfig.rendererUrl || !runtimeConfig.rendererRevision || !runtimeConfig.rendererImageDigest) {
      throw new HttpError(503, 'renderer_not_configured', 'Pin the accepted T4 renderer URL, revision, and image digest before accepting Preview requests.');
    }
    if (!runtimeConfig.storageAccount || !runtimeConfig.storageContainer) {
      throw new HttpError(503, 'storage_not_configured', 'Configure private Blob Storage before accepting Preview requests.');
    }
    const source = await repository.getPreviewSource(songId, input.planRevisionId);
    if (source.missingSong) throw new HttpError(404, 'not_found', 'Song was not found.');
    if (source.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'Create the Song Plan explicitly before creating a Preview Set.');
    const sourceRevision = source.stale ? source.requestedRevision : source.currentRevision;
    if (!sourceRevision) throw staleError(source.currentRevision, 'The selected PlanRevision is no longer available. Reload the Song Plan before creating this Preview.');
    const { definition, instance } = previewSectionFromDocument(sourceRevision.document, input);

    let abc = null;
    if (definition.abc.assetId) {
      if (input.context.abc !== undefined) throw new HttpError(400, 'preview_abc_source_conflict', 'This section references an ABC asset; omit inline context.abc to use the exact Plan asset.');
      abc = await readAbcAsset(definition.abc.assetId, songId);
    }
    const previewSetId = stableUuid(`service-road-preview-set:${normalizedKey}`);
    const candidates = compilePreviewCandidates({
      songId,
      projectId: source.projectId,
      previewSetId,
      sourcePlanRevisionId: input.planRevisionId,
      input,
      definition,
      instance,
      abc,
      modelId: runtimeConfig.rendererModelId
    });
    const sectionSnapshot = previewSectionSnapshot(definition, instance);
    const contextSnapshot = { requestContext: input.context, sectionSnapshot, abc };
    const { result: saved, workerWake } = await persistWithQueueWake(() => repository.createPreviewSet({
      songId,
      projectId: source.projectId,
      planId: source.planId,
      sourcePlanRevisionId: input.planRevisionId,
      input,
      contextSnapshot,
      candidates,
      idempotencyKey: normalizedKey,
      requestHash,
      renderer: {
        name: 'Accepted Service Road T4 YuE2 renderer',
        modelId: runtimeConfig.rendererModelId,
        backend: 'cuda',
        revision: runtimeConfig.rendererRevision,
        imageDigest: runtimeConfig.rendererImageDigest,
        configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true }
      },
      expectedSection: { definition, instance }
    }), notifyWorker, runtimeConfig);
    if (saved.conflict) throw new HttpError(409, 'preview_idempotency_conflict', 'This Idempotency-Key is already bound to a different Preview request.');
    if (saved.missingSong) throw new HttpError(404, 'not_found', 'Song was not found.');
    if (saved.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'Create the Song Plan explicitly before creating a Preview Set.');
    if (saved.stale) throw staleError(saved.currentRevision, 'The Song Plan changed while this Preview was being prepared. Reload the Song Plan and try again.');
    if (saved.sectionChanged) throw new HttpError(409, 'preview_section_changed', 'The selected section changed while this Preview was being prepared.');
    if (saved.invalidPlanAsset) {
      const { assetId, reason } = saved.invalidPlanAsset;
      if (saved.invalidPlanAsset.kind === 'arrangement_asset') {
        const message = reason === 'decoded_sample_count_unavailable'
          ? 'The Plan arrangement includes audio without an exact decoded sample count. Choose a supported source before creating Preview.'
          : 'The Plan arrangement audio source no longer matches its saved Song, hash, frame, or provenance evidence.';
        throw new HttpError(400, 'invalid_plan_arrangement_source', message, saved.invalidPlanAsset);
      }
      if (saved.invalidPlanAsset.kind === 'arrangement_grid') {
        throw new HttpError(400, 'invalid_plan_arrangement_reference', 'The arrangement grid does not reference a composition revision from this Song.', saved.invalidPlanAsset);
      }
      const message = reason === 'asset_not_found'
        ? 'The referenced ABC asset does not exist.'
        : reason === 'asset_not_linked_to_song'
          ? 'The referenced ABC asset must already be linked to this Song.'
          : 'The referenced asset must have a content type beginning with text/x-abc.';
      throw new HttpError(400, 'invalid_plan_abc_asset', message, { assetId, reason });
    }
    const previewSet = await repository.getPreviewSet(saved.previewSetId, songId);
    return { status: saved.reused ? 200 : 202, body: { previewSet, reused: saved.reused, ...(workerWake ? { workerWake } : {}) } };
  }

  const decisionMatch = pathname.match(/^\/v1\/preview-sets\/([^/]+)\/decision$/);
  if (decisionMatch && method === 'PUT') {
    const previewSetId = requireUuid(decisionMatch[1], 'previewSetId');
    const decision = validatePreviewDecision(body);
    if (decision.closestCandidateId) decision.closestCandidateId = requireUuid(decision.closestCandidateId, 'closestCandidateId');
    const saved = await repository.savePreviewDecision(previewSetId, decision);
    if (saved.notFound) throw new HttpError(404, 'not_found', 'Preview Set was not found.');
    if (saved.alreadyApplied) throw new HttpError(409, 'preview_already_applied', 'This Preview decision is already part of an immutable PlanRevision.');
    if (saved.invalidCandidate === 'not_in_preview_set') throw new HttpError(400, 'invalid_preview_candidate', 'closestCandidateId must identify a candidate in this Preview Set.');
    if (saved.invalidCandidate === 'candidate_not_ready') throw new HttpError(409, 'preview_candidate_not_ready', 'The selected candidate must have a successful generation before it can be chosen.');
    if (saved.previewPending) throw new HttpError(409, 'preview_candidates_pending', 'Wait for all A/B/C candidates to succeed or fail before saving a decision.');
    return { status: 200, body: { previewSet: await repository.getPreviewSet(previewSetId) } };
  }

  const applyMatch = pathname.match(/^\/v1\/preview-sets\/([^/]+)\/apply$/);
  if (applyMatch && method === 'POST') {
    const previewSetId = requireUuid(applyMatch[1], 'previewSetId');
    const { baseRevisionId, useCandidateAbcAsSectionDraft } = validateApplyBody(body);
    const applied = await repository.applyPreviewDecision({ previewSetId, baseRevisionId, useCandidateAbcAsSectionDraft });
    if (applied.notFound) throw new HttpError(404, 'not_found', 'Preview Set was not found.');
    if (applied.canonicalScoreApplyRequired) throw new HttpError(409, 'canonical_preview_score_apply_required', 'Keep a canonical score through its saved musical proposal and explicit A/B/C choice. Generated ABC is an output artifact; it cannot overwrite the canonical score.');
    if (applied.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'The Song Plan no longer exists.');
    if (applied.missingDecision) throw new HttpError(409, 'preview_decision_required', 'Save a closest-candidate decision before applying Preview direction.');
    if (applied.stale) throw staleError(applied.currentRevision, 'The Song Plan changed after this Apply was prepared. Reload the Song Plan and review the current revision.');
    if (applied.sectionChanged) throw new HttpError(409, 'preview_section_changed', 'The Preview section no longer exists in the current PlanRevision.');
    if (applied.candidateAbcUnavailable) throw new HttpError(400, 'preview_abc_unavailable', 'The selected candidate has no persisted ABC asset that can be added as a section draft.');
    if (applied.invalidPlanAsset) throw new HttpError(400, 'invalid_preview_abc_asset', 'The candidate ABC asset is not available to this Song.');
    if (applied.invalidPlanContext) throw new HttpError(400, 'invalid_plan_context_reference', 'A PreviewSet candidate or inspiration reference is no longer valid for this Song.', applied.invalidPlanContext);
    return { status: applied.alreadyApplied ? 200 : 201, body: {
      previewSet: await repository.getPreviewSet(previewSetId),
      planRevision: applied.revision,
      alreadyApplied: Boolean(applied.alreadyApplied),
      usedCandidateAbcAsSectionDraft: Boolean(applied.usedCandidateAbcAsSectionDraft)
    } };
  }

  const itemMatch = pathname.match(/^\/v1\/preview-sets\/([^/]+)$/);
  if (itemMatch && method === 'GET') {
    const previewSetId = requireUuid(itemMatch[1], 'previewSetId');
    const previewSet = await repository.getPreviewSet(previewSetId);
    if (!previewSet) throw new HttpError(404, 'not_found', 'Preview Set was not found.');
    const workerWake = providerDispatchEnabled(runtimeConfig) && ['queued', 'running', 'partial'].includes(previewSet.status) ? await notifyWorker() : undefined;
    return { status: 200, body: { previewSet, ...(workerWake ? { workerWake } : {}) } };
  }
  return null;
}
