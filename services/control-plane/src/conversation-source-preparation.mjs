import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateAudioTranscriptionDuration } from './audio-transcription-input.mjs';
import { createConfiguredAudioTranscriptionRuntime } from './audio-transcription-runtime.mjs';
import { productionReferenceIndex } from './production-decision.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { reconcileVocalAlignment } from './vocal-alignment.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { buildConversationSourceContext, resolveConversationAudioSource, selectConversationTranscription, inspectConversationTranscriptionOutcome } from './conversation-source-context.mjs';
import { findRetainedAuthorProjectionCandidate, assertRetainedProjectionReference } from './audio-transcription-reference-adoption.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const conflict = (code, message) => { throw new HttpError(409, code, message); };
const lazy = (path, name) => async (...args) => (await import(path))[name](...args);
const defaults = {
  getSongPlan: lazy('./song-plan-repository.mjs', 'getSongPlan'),
  getAsset: lazy('./repository.mjs', 'getAsset'),
  isSongAssetLinked: lazy('./repository.mjs', 'isSongAssetLinked'),
  getSongTakeAudioSource: lazy('./repository.mjs', 'getSongTakeAudioSource'),
  listAudioWorkbench: lazy('./audio-repository.mjs', 'listAudioWorkbench'),
  addSavedTakeAudioSource: lazy('./audio-api.mjs', 'addSavedTakeAudioSource'),
  listMusicReferences: lazy('./phase-a-repository.mjs', 'listMusicReferences'),
  saveMusicReference: lazy('./phase-a-repository.mjs', 'saveMusicReference'),
  dispatchAudioTranscriptionRoute: lazy('./audio-transcription-api.mjs', 'dispatchAudioTranscriptionRoute')
};
function original(reference) { return reference.sourceAsset ?? reference; }
function referenceRange(reference) {
  const range = reference.selection ?? reference;
  return { startSample: Number(range.startSample), endSample: Number(range.endSample), sampleRateHz: Number(range.sampleRateHz) };
}
function matchesReference(reference, source) {
  const asset = original(reference), range = referenceRange(reference);
  return same(asset.assetId, source.assetId) && asset.sha256 === source.sha256
    && range.startSample === source.startSample && range.endSample === source.endSample && range.sampleRateHz === source.sampleRateHz;
}
export function expectedAttachmentDocument(before, previousId, nextId, baseRevisionId) {
  const after = structuredClone(before);
  let rebinds = 0;
  if (after.musicalPlan) for (const key of ['referenceUses', 'protectedMaterial', 'lyrics']) {
    for (const item of after.musicalPlan[key] ?? []) if (same(item.referenceId, previousId)) { item.referenceId = nextId; rebinds++; }
  }
  if (after.production) rebinds++;
  if (!rebinds) return after;
  if (before.vocalAlignment) after.vocalAlignment = reconcileVocalAlignment(before, after);
  supersedeAppliedProduction(before, after, { baseRevisionId });
  if (before.rootDependencies) after.rootDependencies = rebindSongRootDependencies(before, after);
  return validateSongPlanDocument(after);
}

/** The caller owns the existing durable action lease, cancellation and worker.
 * persistState must verify that lease and save before returning. This function
 * never runs a timer, holds a SQL transaction across inference, confirms a
 * transcription, or launches a second attempt after an uncertain outcome. */
export async function advanceConversationSourcePreparation(input, dependencies = {}) {
  const deps = { ...defaults, ...dependencies };
  if (typeof deps.persistState !== 'function') throw new TypeError('Source preparation requires its action owner’s durable persistState callback.');
  const songId = requireUuid(input.songId, 'songId'), actionId = requireUuid(input.actionId, 'actionId');
  const baseRevisionId = requireUuid(input.baseRevisionId, 'baseRevisionId'), assetId = requireUuid(input.sourceAssetId, 'sourceAssetId');
  const sourceRegionId = input.sourceRegionId == null ? null : requireUuid(input.sourceRegionId, 'sourceRegionId');
  const contextReferenceId = input.contextReferenceId == null ? null : requireUuid(input.contextReferenceId, 'contextReferenceId');
  const requestedRole = input.requestedRole ?? 'musical context';
  if (typeof requestedRole !== 'string' || !requestedRole.trim() || requestedRole.length > 160 || /[\u0000-\u001f\u007f]/.test(requestedRole)) throw new HttpError(400, 'conversation_source_role_invalid', 'The source role must be bounded musical text.');
  const contextualOutcome = input.sourcePreparationPolicy === 'whole-source-transcription-v1';
  if (input.sourcePreparationPolicy != null && !contextualOutcome) conflict('conversation_source_preparation_changed', 'The source preparation policy is unknown.');
  const preparationVersion = contextualOutcome ? 2 : 1;
  const preparationId = stableUuid(`conversation-source-preparation:v${preparationVersion}:${songId}:${actionId}`);
  let state = input.state ? structuredClone(input.state) : { schemaVersion: preparationVersion, preparationId, songId, actionId, baseRevisionId,
    ...(contextualOutcome ? { sourcePreparationPolicy: input.sourcePreparationPolicy } : {}),
    sourceAssetId: assetId, sourceRegionId, contextReferenceId, stage: 'created', status: 'pending' };
  if (state.schemaVersion !== preparationVersion || (contextualOutcome && state.sourcePreparationPolicy !== input.sourcePreparationPolicy) || state.preparationId !== preparationId || !same(state.songId, songId) || !same(state.actionId, actionId)
    || !same(state.baseRevisionId, baseRevisionId) || !same(state.sourceAssetId, assetId)
    || state.sourceRegionId !== sourceRegionId || state.contextReferenceId !== contextReferenceId) conflict('conversation_source_preparation_changed', 'Source preparation does not match its saved action and selection.');
  if(input.observationOnly&&(!state.requestId||!state.referenceId||!state.source))conflict('conversation_transcription_observation_changed','Only an exact retained transcription attempt can be reconnected.');
  const originalRequestId=state.requestId;
  const save = async (stage, extra = {}) => {
    const next = { ...state, ...structuredClone(extra), stage, updatedAt: new Date().toISOString() };
    await deps.persistState(next); state = next; return next;
  };
  let plan = await deps.getSongPlan(songId);
  if (!plan?.currentRevision) conflict('conversation_source_plan_missing', 'The saved Song revision is unavailable.');
  if (plan.songId && !same(plan.songId, songId)) conflict('conversation_source_plan_changed', 'The loaded source Plan belongs to another Song.');
  let workbench = await deps.listAudioWorkbench(songId), references = await deps.listMusicReferences(songId);
  const selectedContext = sourceRegionId ? { kind: 'audio_region', id: sourceRegionId } : { kind: 'audio_asset', id: assetId };
  const context = () => buildConversationSourceContext({ songId, workbench, document: plan.currentRevision.document, selectedContext, references });
  const assertBase = () => {
    if (!same(plan.currentRevision.id, baseRevisionId)) conflict('stale_plan_revision', 'The Song changed while source understanding was prepared. The original and any completed transcription remain saved; replan against the current Song.');
  };
  const attachRetainedProjection=async()=>{
    if(input.observationOnly||input.attachmentReadbackOnly||!contextualOutcome||!state.retainedProjection)conflict('transcription_projection_read_only','Observation cannot create or attach a retained-note projection.');
    assertBase();
    await deps.dispatchAudioTranscriptionRoute({method:'POST',pathname:`/v1/songs/${songId}/audio-transcriptions/${state.retainedProjection.originalRequestId}/project-reference`,
      body:{baseRevisionId,referenceId:state.referenceId,contentHash:state.referenceContentHash,sourcePreparationPolicy:input.sourcePreparationPolicy}});
    return advanceConversationSourcePreparation({...input,state,attachmentReadbackOnly:true},deps);
  };

  // Reconcile an attach acknowledgement before checking the old base. The only
  // accepted change is the existing writer’s exact source-evidence rebind, or
  // an additive lossless projection with the exact original revision unchanged.
  if (state.attachment) {
    const retainedRequestId=state.retainedProjection?.originalRequestId??state.requestId;
    const attached = references.find(reference => reference.provenance?.transcriptionRequestId === retainedRequestId && matchesReference(reference, state.source)
      &&(!state.retainedProjection||reference.provenance?.transcriptionReferenceProjection?.originalIdentitySha256===state.retainedProjection.originalIdentitySha256));
    if (attached) {
      const expected = state.retainedProjection ? state.attachment.beforeDocument : expectedAttachmentDocument(state.attachment.beforeDocument, state.referenceId, attached.id, state.attachment.beforeRevisionId);
      if(state.retainedProjection&&!same(plan.currentRevision.id,state.attachment.beforeRevisionId))conflict('conversation_source_attachment_changed','The Song revision changed during additive conversion adoption.');
      if (hash(expected) !== hash(plan.currentRevision.document)) conflict('conversation_source_attachment_changed', 'The Song changed beyond this source-evidence attachment. Replan before generating accompaniment.');
      assertSongRevisionPreservation(state.attachment.beforeDocument, plan.currentRevision.document);
      const transition = state.retainedProjection ? null : { purpose: 'source_transcription_attachment', beforeRevisionId: state.attachment.beforeRevisionId,
        afterRevisionId: plan.currentRevision.id, beforeDocumentHash: hash(state.attachment.beforeDocument), afterDocumentHash: hash(expected),
        source: state.source, previousReferenceId: state.referenceId, referenceId: attached.id, referenceContentHash: attached.contentHash,
        onlySourceEvidenceRebound: true, recordingsChanged: false };
      const requestPath=`/v1/songs/${songId}/audio-transcriptions/${retainedRequestId}`;
      let attempt=(await deps.dispatchAudioTranscriptionRoute({method:'GET',pathname:requestPath})).body.attempt;
      const identity=attempt?.identity;
      if(!identity||identity.requestId!==retainedRequestId||!same(identity.songId,songId)||!same(identity.baseRevisionId,state.retainedProjection?.originalBaseRevisionId??baseRevisionId)
        ||!same(identity.refId,state.referenceId)||identity.referenceSha256!==state.referenceContentHash||identity.sourceSha256!==state.source.sha256
        ||!matchesReference({assetId,sha256:state.source.sha256,selection:identity.selection??{}},state.source))conflict('conversation_transcription_attempt_changed','Attachment reconciliation requires its exact original transcription.');
      if(contextualOutcome&&identity.options?.sourcePreparationPolicy!==input.sourcePreparationPolicy)conflict('conversation_transcription_attempt_changed','Attachment reconciliation changed the fresh preparation policy.');
      let retainedProjectionProof=null;
      if(state.retainedProjection){
        if(hash(identity)!==state.retainedProjection.originalIdentitySha256)conflict('transcription_projection_identity','The original attempt identity changed during conversion adoption.');
        const proof=(await deps.dispatchAudioTranscriptionRoute({method:'GET',pathname:`${requestPath}/project-reference`})).body.projection;
        if(proof.originalRequestId!==retainedRequestId||proof.originalIdentitySha256!==hash(identity))conflict('transcription_projection_identity','The attached conversion belongs to another retained attempt.');
        assertRetainedProjectionReference(attached,proof);
        retainedProjectionProof=proof;
      }
      let terminalReconciliationRequired=identity.options?.transport==='azure-containerapps-job-blob-v1'&&attempt.slotReconciled!==true;
      if(terminalReconciliationRequired&&!input.attachmentReadbackOnly){
        await save('reconciling_transcription_terminal',{attemptStatus:attempt.status});
        attempt=(await deps.dispatchAudioTranscriptionRoute({method:'POST',pathname:`${requestPath}/recover`,body:{}})).body.attempt;
        if(hash(attempt.identity)!==hash(identity))conflict('conversation_transcription_attempt_changed','Terminal reconciliation changed transcription identity.');
        terminalReconciliationRequired=attempt.slotReconciled!==true;
        if(terminalReconciliationRequired)return {status:'pending',state,currentRevision:plan.currentRevision,reference:attached,attemptStatus:attempt.status};
      }
      const audioContext = context();
      if (contextualOutcome) {
        const result = inspectConversationTranscriptionOutcome({ references, audioContext, sourceAssetId: assetId, sourceRegionId, contextReferenceId: attached.id });
        if (result.status === 'unusable') {
          if (attempt.status !== 'completed' || sha256Hex(attempt.result?.rawAbc ?? '') !== result.outcome.rawAbcSha256) conflict('conversation_transcription_attempt_changed', 'The attached unusable transcription does not match its completed provider result.');
          await save('transcription_unusable', { status: 'unusable', attachedReferenceId: attached.id, revisionTransition: transition, outcome: result.outcome, failure: result.failure });
          return { ...result, state, reference: attached, currentRevision: plan.currentRevision, revisionTransition: transition, audioContext, terminalReconciliationRequired, transcriptionRequestId: state.requestId };
        }
      }
      const transcription = selectConversationTranscription({ references, audioContext, sourceAssetId: assetId, sourceRegionId, contextReferenceId: attached.id });
      await save('ready', { status: 'ready', attachedReferenceId: attached.id, revisionTransition: transition,
        ...(retainedProjectionProof?{retainedProjection:{...state.retainedProjection,...retainedProjectionProof}}:{}) });
      return { status: 'ready', state, reference: attached, currentRevision: plan.currentRevision, revisionTransition: transition, audioContext, transcription,terminalReconciliationRequired,transcriptionRequestId:retainedRequestId };
    }
    if (input.attachmentReadbackOnly) conflict('conversation_source_attachment_unconfirmed', 'The attached transcription has not been read back. Reconcile this same preparation without starting new inference.');
    if(state.retainedProjection)return attachRetainedProjection();
  }
  assertBase();
  if (!workbench.assets.some(item => same(item.asset?.id, assetId))) {
    const takeId = input.takeId ?? plan.currentRevision.document.arrangement?.clips.find(clip => same(clip.source?.assetId, assetId))?.source.takeId;
    if (!takeId) conflict('conversation_source_take_required', 'This recording needs its existing saved Take before it can be used as a transcription source.');
    const take = await deps.getSongTakeAudioSource(songId, requireUuid(takeId, 'takeId'));
    if (!take || !same(take.asset?.id, assetId) || (input.expectedSourceSha256 && take.asset.sha256 !== input.expectedSourceSha256)) conflict('conversation_source_take_changed', 'The saved Take does not match this Song recording.');
    await save('registering_source', { takeId, sourceSha256: take.asset.sha256 });
    await deps.addSavedTakeAudioSource({ songId, takeId });
    workbench = await deps.listAudioWorkbench(songId);
  }
  const audioContext = context(), resolved = resolveConversationAudioSource({ audioContext, sourceAssetId: assetId, sourceRegionId });
  const source = resolved.sourceIdentity;
  if ((input.expectedSourceSha256 && input.expectedSourceSha256 !== source.sha256) || (state.sourceSha256 && state.sourceSha256 !== source.sha256)
    || (state.source && hash(state.source) !== hash(source))) conflict('conversation_source_changed', 'The recording or exact selection changed during preparation.');
  const requestId = stableUuid(`conversation-source-transcription:v1:${preparationId}:${hash(source)}`);
  if(input.observationOnly&&requestId!==originalRequestId)conflict('conversation_transcription_observation_changed','The retained transcription identity changed.');

  if(input.sourceReadyOnly){
    const transcription=selectConversationTranscription({references,audioContext,sourceAssetId:assetId,sourceRegionId,contextReferenceId:state.attachedReferenceId});
    if(hash(transcription.source)!==hash(state.source)||!input.readySourceProof||transcription.referenceId!==input.readySourceProof.referenceId||transcription.referenceContentHash!==input.readySourceProof.referenceContentHash||hash(transcription.source)!==input.readySourceProof.sourceSha256)conflict('conversation_source_changed','The exact ready source changed.');
    await save('ready',{status:'ready',attachedReferenceId:transcription.referenceId});
    return {status:'ready',state,reference:references.find(item=>same(item.id,transcription.referenceId)),currentRevision:plan.currentRevision,revisionTransition:null,audioContext,transcription};
  }
  await save('source_ready', { source, requestId, status: 'pending' });

  // Prefer retained useful notation. Referencing metadata alone never counts as
  // a completed understanding step, and a listening description is not notation.
  if(!input.observationOnly&&!(originalRequestId&&state.referenceId))try {
    const transcription = selectConversationTranscription({ references, audioContext, sourceAssetId: assetId, sourceRegionId, contextReferenceId });
    await save('ready', { status: 'ready', attachedReferenceId: transcription.referenceId });
    return { status: 'ready', state, reference: references.find(item => same(item.id, transcription.referenceId)), currentRevision: plan.currentRevision,
      revisionTransition: null, audioContext, transcription };
  } catch (error) { if (error.code !== 'conversation_transcription_required') throw error; }

  // A fresh request can select a range that already has a retained unusable
  // result. Reuse that exact attached evidence rather than repeat the input.
  if (contextualOutcome && !input.observationOnly && !(originalRequestId && state.referenceId)) {
    const unusable = references.filter(item => matchesReference(item, source) && item.transcription
      && (!contextReferenceId || same(item.id, contextReferenceId))
      && ['insufficient_evidence', 'import_failed'].includes(item.transcription.importStatus));
    if (new Set(unusable.map(item => item.transcription.currentAbcSha256)).size > 1) conflict('conversation_transcription_ambiguous', 'This exact range has conflicting saved unusable transcriptions; no new inference was started.');
    if (unusable.length) {
      const attached = unusable[0], result = inspectConversationTranscriptionOutcome({ references, audioContext, sourceAssetId: assetId, sourceRegionId, contextReferenceId: attached.id });
      const retainedPath = `/v1/songs/${songId}/audio-transcriptions/${result.outcome.transcriptionRequestId}`;
      let retained = (await deps.dispatchAudioTranscriptionRoute({ method: 'GET', pathname: retainedPath })).body.attempt;
      const identity = retained?.identity;
      const assertRetained = () => {
        if (retained?.status !== 'completed' || !identity || hash(retained.identity) !== hash(identity)
          || !same(identity.songId, songId) || identity.requestId !== result.outcome.transcriptionRequestId
          || identity.sourceSha256 !== source.sha256 || !matchesReference({ assetId, sha256: source.sha256, selection: identity.selection ?? {} }, source)
          || sha256Hex(retained.result?.rawAbc ?? '') !== result.outcome.rawAbcSha256) conflict('conversation_transcription_attempt_changed', 'The exact attached unusable result is not backed by its completed original attempt.');
      };
      assertRetained();
      if (identity.options?.transport === 'azure-containerapps-job-blob-v1' && retained.slotReconciled !== true) {
        await save('reconciling_retained_transcription_terminal', { status: 'pending', retainedUnusableOutcome: result.outcome });
        retained = (await deps.dispatchAudioTranscriptionRoute({ method: 'POST', pathname: `${retainedPath}/recover`, body: {} })).body.attempt;
        assertRetained();
        if (retained.slotReconciled !== true) return { status: 'pending', state, currentRevision: plan.currentRevision, reference: attached, attemptStatus: retained.status };
      }
      await save('transcription_unusable', { status: 'unusable', attachedReferenceId: attached.id, outcome: result.outcome, failure: result.failure, reusedAttachedResult: true });
      return { ...result, state, reference: attached, currentRevision: plan.currentRevision, revisionTransition: null, audioContext, terminalReconciliationRequired: false, transcriptionRequestId: result.outcome.transcriptionRequestId };
    }
  }

  // Resolve the actual saved selection before admission. A predicted duration
  // never licenses truncation or a source-understanding job outside its policy.
  const runtime = await (deps.createConfiguredAudioTranscriptionRuntime ?? createConfiguredAudioTranscriptionRuntime)(undefined, {}, contextualOutcome ? { sourcePreparationPolicy: input.sourcePreparationPolicy } : {});
  if (runtime.preparationLimits?.maxDurationSeconds) {
    await save('source_duration_validation');
    validateAudioTranscriptionDuration({ selection: source, sourceSha256: source.sha256, ...(contextualOutcome ? { sourcePreparationPolicy: input.sourcePreparationPolicy } : {}) }, runtime.preparationLimits.maxDurationSeconds);
  }

  // A new owner action may adopt a completed exact-source conversion, but never
  // relabel/replay the old request or reserve this action's new GPU request.
  if(contextualOutcome&&!input.observationOnly&&!(originalRequestId&&state.referenceId)){
    const candidate=await (deps.findRetainedAuthorProjectionCandidate??findRetainedAuthorProjectionCandidate)({songId,source,references,
      decodedAudio:{sampleRateHz:resolved.source.sampleRateHz,sampleCount:resolved.source.sampleCount,...(resolved.source.channels!=null?{channels:resolved.source.channels}:{})},providerIdentity:runtime.provider?.identity,
      contextReferenceId,dispatch:deps.dispatchAudioTranscriptionRoute});
    if(candidate){
      const identity=candidate.attempt.identity;
      plan=await deps.getSongPlan(songId);assertBase();
      await save('attaching_retained_reference_projection',{status:'pending',referenceId:candidate.reference.id,referenceContentHash:candidate.reference.contentHash,
        retainedProjection:{originalRequestId:identity.requestId,originalIdentitySha256:hash(identity),originalBaseRevisionId:identity.baseRevisionId},
        attachment:{beforeRevisionId:plan.currentRevision.id,beforeDocument:plan.currentRevision.document}});
      return attachRetainedProjection();
    }
  }

  let reference = state.referenceId ? references.find(item => same(item.id, state.referenceId)) : null;
  reference ??= references.find(item => item.provenance?.conversationSourcePreparation?.preparationId === preparationId && matchesReference(item, source));
  if (!reference && contextReferenceId) reference = references.find(item => same(item.id, contextReferenceId));
  if (reference && !matchesReference(reference, source)) conflict('conversation_source_reference_changed', 'The saved source reference no longer matches the exact recording selection.');
  if (!reference) {
    if(input.observationOnly)conflict('conversation_source_reference_missing','The retained transcription reference is missing; reconnect cannot create another.');
    if (state.referenceId || contextReferenceId) conflict('conversation_source_reference_missing', 'The selected reference was replaced or removed; reconcile its saved evidence before continuing.');
    const asset = await deps.getAsset(assetId);
    if (!asset || !same(asset.id, assetId) || asset.sha256 !== source.sha256 || !String(asset.contentType).startsWith('audio/') || !await deps.isSongAssetLinked(songId, assetId)) conflict('conversation_source_unavailable', 'The original recording is no longer linked with its saved content identity.');
    await save('creating_reference');
    reference = await deps.saveMusicReference({ songId, snapshot: {
      schemaVersion: 1, songId, kind: 'audio', assetId, sha256: asset.sha256, contentType: asset.contentType, byteCount: asset.byteCount,
      startSample: source.startSample, endSample: source.endSample, sampleRateHz: source.sampleRateHz, sampleCount: resolved.source.sampleCount,
      audioRegionId: sourceRegionId, intendedRole: requestedRole, observations: '', reviewState: 'needs_review',
      provenance: { ...(asset.provenance ?? {}), conversationSourcePreparation: { preparationId, actionId, roleOrigin: 'producer_inference',
        sourceTakeId: state.takeId ?? input.takeId ?? null, preservesOriginalAsset: true } }
    } });
    references = await deps.listMusicReferences(songId);
  }
  productionReferenceIndex([reference], songId);
  await save('reference_ready', { referenceId: reference.id, referenceContentHash: reference.contentHash });
  const route = `/v1/songs/${songId}/audio-transcriptions`, requestPath = `${route}/${requestId}`;
  let attempt;
  try { attempt = (await deps.dispatchAudioTranscriptionRoute({ method: 'GET', pathname: requestPath })).body.attempt; }
  catch (error) { if (error.status !== 404 || error.code !== 'not_found') throw error; }
  if (!attempt) {
    if(input.observationOnly)conflict('conversation_transcription_attempt_missing','The retained attempt is missing. Reconnection cannot start a new transcription.');
    await save('starting_transcription');
    const response = await deps.dispatchAudioTranscriptionRoute({ method: 'POST', pathname: route,
      body: { baseRevisionId, referenceId: reference.id, contentHash: reference.contentHash, requestId, ...(contextualOutcome ? { sourcePreparationPolicy: input.sourcePreparationPolicy } : {}) } });
    attempt = response.body.attempt;
  }
  const assertAttempt = () => {
    if (contextualOutcome && attempt?.identity?.options?.sourcePreparationPolicy !== input.sourcePreparationPolicy) conflict('conversation_transcription_attempt_changed', 'The retained attempt has a different source preparation policy.');
    if (!attempt || attempt.identity?.requestId !== requestId || !same(attempt.identity?.songId, songId)
      || !same(attempt.identity?.baseRevisionId, baseRevisionId) || attempt.identity?.sourceSha256 !== source.sha256 || !same(attempt.identity?.refId, reference.id)
      || attempt.identity?.referenceSha256 !== reference.contentHash || !matchesReference({ assetId, sha256: source.sha256, selection: attempt.identity?.selection ?? {} }, source)) {
      conflict('conversation_transcription_attempt_changed', 'The retained transcription attempt differs from this exact source preparation.');
    }
  };
  assertAttempt();
  const jobAttempt=attempt.identity.options?.transport==='azure-containerapps-job-blob-v1';
  if(jobAttempt&&attempt.slotReconciled!==true&&(attempt.execution?.terminalVerified===true||attempt.inferenceStarted===false&&['failed','cancelled'].includes(attempt.status))){
    await save('reconciling_transcription_terminal',{attemptStatus:attempt.status});
    attempt=(await deps.dispatchAudioTranscriptionRoute({method:'POST',pathname:`${requestPath}/recover`,body:{}})).body.attempt;
    assertAttempt();
  }
  if (attempt.status === 'response_available' || (!['completed','failed','cancelled'].includes(attempt.status) && attempt.hasRawResponse === true)) {
    await save('recovering_transcription', { attemptStatus: attempt.status });
    attempt = (await deps.dispatchAudioTranscriptionRoute({ method: 'POST', pathname: `${requestPath}/recover`, body: {} })).body.attempt;
    assertAttempt();
  }
  if(jobAttempt&&attempt.slotReconciled!==true&&['failed','cancelled'].includes(attempt.status)&&(attempt.execution?.terminalVerified===true||attempt.inferenceStarted===false)){
    await save('reconciling_transcription_terminal',{status:'pending',attemptStatus:attempt.status,failure:attempt.failure??null,execution:attempt.execution??null});
    return {status:'pending',state,currentRevision:plan.currentRevision,reference,attemptStatus:attempt.status};
  }
  if (attempt.status !== 'completed') {
    const status = attempt.status==='outcome_unknown'&&attempt.observationPending===true?'pending':['failed', 'cancelled', 'outcome_unknown', 'recovery_required'].includes(attempt.status) ? attempt.status : 'pending';
    await save('transcribing', { status, attemptStatus: attempt.status, failure: attempt.failure ?? null, observationPending:attempt.observationPending===true, execution:attempt.execution??null });
    return { status, state, currentRevision: plan.currentRevision, reference, attemptStatus: attempt.status, failure: attempt.failure ?? null };
  }
  if(jobAttempt&&attempt.slotReconciled!==true){
    await save('awaiting_transcription_terminal',{status:'pending',attemptStatus:attempt.status,execution:attempt.execution??null});
    return {status:'pending',state,currentRevision:plan.currentRevision,reference,attemptStatus:attempt.status};
  }
  if (typeof attempt.result?.rawAbc !== 'string' || !attempt.result.rawAbc.trim()) {
    await save('transcription_unusable', { status: 'failed', failure: { code: 'transcription_notation_unavailable', message: 'The retained transcription has no usable notation; preserve its evidence for correction.' } });
    return { status: 'failed', state, failure: state.failure, currentRevision: plan.currentRevision, reference };
  }
  plan = await deps.getSongPlan(songId); assertBase();
  await save('attaching_transcription', { attachment: { beforeRevisionId: plan.currentRevision.id, beforeDocument: plan.currentRevision.document }, status: 'pending' });
  await deps.dispatchAudioTranscriptionRoute({ method: 'POST', pathname: `${requestPath}/attach`,
    body: { baseRevisionId, referenceId: reference.id, contentHash: reference.contentHash } });
  // Readback uses the same reconciliation path after success or a lost ACK. It
  // cannot start a provider and verifies the exact permitted revision transition.
  return advanceConversationSourcePreparation({ ...input, state, attachmentReadbackOnly: true }, deps);
}

/** Pure attachment receipt readback: the guarded branch cannot create references,
 * start transcription or attach again; persistence is captured only in memory. */
export async function readConversationSourceAttachment(input,dependencies={}){
  if(!input.state?.attachment)throw new HttpError(409,'conversation_source_attachment_missing','No retained attachment is available to reconcile.');
  return advanceConversationSourcePreparation({...input,attachmentReadbackOnly:true,observationOnly:true},{...dependencies,persistState:async()=>{}});
}

