import { findContinuationPlanSuffixPlacement } from './continuation-plan-placement.mjs';
import { assertPredecessorAuthoringReceipts } from './audio-plan-predecessor-listening.mjs';
import { delegatedTimingIntent } from './delegated-composition-contract.mjs';
import { validatePreparedPerformanceAudioExtent, validatePerformanceAudioExtent, validateSourcePerformanceEndingAuthorization } from './performance-audio-extent.mjs';
import { validateSourceReviewPreviewAuthority, validateSourceReviewPreviewChoice } from './source-review-authority.mjs';
import { validateSourceSampleMapping } from './source-sample-profile.mjs';
import { songPerformanceSource, partPerformanceCacheKey } from './song-performance-source.mjs';
import { arrangementGridFromComposition } from './arrangement-grid.mjs';
import { validateArrangementDocument, arrangementClipDurationFrames } from './arrangement.mjs';
import { renderedFrame, midiAdd, midiCmp, midiRational } from './composition-timing.mjs';
import { assertAudioPlanCompositionAuthoritySource } from './audio-plan-composition-authority.mjs';
import { assertAudioPlanMusicalContext } from './audio-plan-musical-context.mjs';
import { selectAudioPlanPerformanceTiming, validateAuthoredSoundBounds } from './audio-plan-musical-material.mjs';
import { validatePlanAudioState, validatePlanAudioMaterialBinding, bindPlanAuditionScope, linkKeptPlanAudition } from './plan-audition-state.mjs';
import { admitPartPerformance, validateSongPerformance } from './song-performance.mjs';
import { validateSourceSampleDefinition, validateSourceSampleSelection, sourceSampleProfileAssetId } from './source-sample-profile.mjs';
import { HttpError, requireUuid, stableJson, stableUuid } from './domain.mjs';
import { audioPlanHash as hash, bindAudioPlanOutput, createPlanAudioState, validatePlanAudioSteps, validateAudioPlanSoundSelection } from './plan-audio-steps.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import { compileAudioPlanArrangementStep } from './audio-plan-arrangement.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { withDb, sql } from './sql.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const sameSourceProfile = (a,b) => { try { return sourceSampleProfileAssetId(a) === sourceSampleProfileAssetId(b); } catch { return false; } };
const fail = (message, code = 'audio_plan_checkpoint_invalid') => { throw new HttpError(409, code, message); };
const lazy = (name) => async (...args) => (await import('./song-plan-repository.mjs'))[name](...args);
const samePerformanceRoot = (actual, expected) => {
  const { songId: actualSong, revisionId: actualRevision, ...actualContent } = actual ?? {};
  const { songId: expectedSong, revisionId: expectedRevision, ...expectedContent } = expected ?? {};
  return same(actualSong, expectedSong) && same(actualRevision, expectedRevision) && hash(actualContent) === hash(expectedContent);
};
const matchesMaterialPerformanceScope = (source, manifest, binding) => {
  const scope = source?.performanceScope;
  const timing = binding.material.sourceTiming, performedTiming = manifest?.sourceTiming ?? null;
  const timingMatches = timing === null ? performedTiming === null : Boolean(timing && performedTiming
    && performedTiming.mapSha256 === timing.mapSha256 && performedTiming.mode === timing.mode && performedTiming.timingBasis === timing.timingBasis
    && same(performedTiming.request?.referenceId, timing.referenceId) && performedTiming.request?.contentHash === timing.contentHash
    && hash(performedTiming.source) === hash(timing.map.source) && hash(performedTiming.anchor) === hash(timing.map.anchor));
  return scope?.version === 'part-occurrence-performance-scope-v1'
    && scope.partId === binding.material.partIds[0] && scope.occurrenceId === binding.material.occurrenceIds[0]
    && scope.sampleRateHz === binding.performance.sampleRateHz
    && hash(scope) === hash(source.root.performanceScope) && hash(scope) === hash(manifest?.performanceScope) && timingMatches;
};

function replayArrangement(state, stepId, revision, input) {
  const step = state.plan.steps.find(item => item.id === stepId);
  if (!step || step.operation.kind !== 'arrange_recording' || !input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['resolvedSource', 'resolvedTargetClipId'].includes(key))) fail('Use the saved typed arrangement step and its exact resolved inputs.');
  const source = input.resolvedSource ?? null;
  if (step.operation.command === 'place') {
    if (!source) fail('Placement requires its actual saved source.');
    if (step.source.kind === 'saved_audio') {
      if (!same(source.assetId, step.source.assetId) || (source.regionId ?? null)?.toLowerCase() !== (step.source.regionId ?? null)?.toLowerCase()) fail('Placement changed the declared saved source.');
      if (!source.regionId && (source.startSample !== 0 || source.endSample !== source.sampleCount)) fail('Undeclared source cropping must be an explicit editorial operation.');
    } else if (step.source.kind === 'step_output') {
      const prior = state.stepStates.find(item => item.stepId === step.source.stepId), output = prior?.output;
      if (!output || !prior.selection || !same(source.assetId, output.assetId) || source.sha256 !== output.sha256
          || source.sampleRateHz !== output.sampleRateHz || source.sampleCount !== output.decodedSampleCount
          || source.startSample !== (output.region?.startSample ?? 0) || source.endSample !== (output.region?.endSample ?? output.decodedSampleCount)
          || !same(source.regionId ?? '', output.region?.id ?? '')
          || (source.takeId != null && !output.takeIds.some(id => same(id, source.takeId)))
          || source.sourceKind !== output.sourceKind) fail('Placement differs from the selected predecessor sound.');
    } else fail('Placement cannot invent its source.');
  }
  if (step.operation.targetStepId) {
    const prior = state.stepStates.find(item => item.stepId === step.operation.targetStepId);
    if (!prior?.arrangementResult?.outputBinding.clipId || !same(input.resolvedTargetClipId, prior.arrangementResult.outputBinding.clipId)) fail('The target must be the exact single clip produced by that earlier step.');
  }
  return compileAudioPlanArrangementStep({ step, actionId: state.planId, revision, resolvedSource: source, resolvedTargetClipId: input.resolvedTargetClipId ?? null });
}

export async function readAudioPlanRevision(songId, revisionId, { database = withDb, Sql = sql } = {}) {
  songId = requireUuid(songId, 'songId'); revisionId = requireUuid(revisionId, 'revisionId');
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, revisionId)
      .query(`SELECT r.PlanRevisionId,r.DocumentJson,r.ParentRevisionId FROM dbo.PlanRevisions r
        JOIN dbo.SongPlans p ON p.PlanId=r.PlanId WHERE p.SongId=@song AND r.PlanRevisionId=@revision;`);
    const row = result.recordset[0];
    return row ? { id: row.PlanRevisionId, parentRevisionId: row.ParentRevisionId, document: JSON.parse(row.DocumentJson) } : null;
  });
}

/** Read-only adoption of the existing child-owned source-evidence attachment.
 * Its exact writer transformation is replayed, not a generic current-root
 * rebase. No transcription, planning, generation or source write occurs here. */
export async function adoptAudioPlanSourceTransition({ action, admission, previousTransition, expectedRevision, childAction, preparation }, overrides = {}) {
  const readPreparation = childAction.input?.type==='continuation'
    ? overrides.readConversationContinuationPreparation ?? (await import('./continuation-preparation.mjs')).readConversationContinuationPreparation
    : overrides.readConversationContextualPreparation ?? (await import('./conversation-contextual-preparation.mjs')).readConversationContextualPreparation;
  const readRevision = overrides.readAudioPlanRevision ?? readAudioPlanRevision;
  const readPlan = overrides.getSongPlan ?? lazy('getSongPlan');
  const { expectedAttachmentDocument } = await import('./conversation-source-preparation.mjs');
  const authority = validateAudioPlanAuthority(admission.authority);
  if (!same(action.id, authority.actionId) || !same(action.songId, authority.songId)
      || !same(childAction.songId, authority.songId) || !['contextual_part','continuation'].includes(childAction.input?.type) || childAction.input.preparation !== true
      || !same(childAction.baseRevisionId, previousTransition?.publishedRevisionId)
      || childAction.sourceDocumentSha256 !== previousTransition.publishedDocumentSha256) fail('Source evidence must belong to this exact child and predecessor checkpoint.');
  const observed = await readPreparation(childAction), transition = observed?.revisionTransition;
  if (hash(observed) !== hash(preparation) || observed.stage !== 'source_evidence_saved' || !transition
      || transition.purpose !== 'source_transcription_attachment' || transition.onlySourceEvidenceRebound !== true || transition.recordingsChanged !== false
      || !same(transition.beforeRevisionId, previousTransition.publishedRevisionId)
      || transition.beforeDocumentHash !== previousTransition.publishedDocumentSha256
      || !same(transition.afterRevisionId, expectedRevision?.id) || transition.afterDocumentHash !== hash(expectedRevision.document)
      || !same(transition.source?.assetId, childAction.input.sourceAssetId)
      || transition.source.sha256 !== childAction.input.expectedSourceSha256
      || (transition.source.regionId ?? null)?.toLowerCase() !== (childAction.input.sourceRegionId ?? null)?.toLowerCase()) fail('The retained child has no matching completed source-attachment receipt.');
  const before = await readRevision(authority.songId, transition.beforeRevisionId);
  const after = await readRevision(authority.songId, transition.afterRevisionId);
  const current = await readPlan(authority.songId);
  if (!before || !after || hash(before.document) !== transition.beforeDocumentHash || hash(after.document) !== transition.afterDocumentHash
      || !same(after.parentRevisionId, before.id) || !same(current?.currentRevision?.id, after.id)
      || hash(current.currentRevision.document) !== transition.afterDocumentHash) fail('The Song changed beyond the verified source attachment.', 'stale_plan_revision');
  const expected = expectedAttachmentDocument(before.document, transition.previousReferenceId, transition.referenceId, transition.beforeRevisionId);
  if (hash(expected) !== transition.afterDocumentHash || hash(before.document.audioPlan ?? null) !== hash(after.document.audioPlan ?? null)
      || hash(before.document.arrangement ?? null) !== hash(after.document.arrangement ?? null)
      || !same(after.document.audioPlan?.planId, action.id)) fail('Source adoption would change more than the exact retained evidence rebind.');
  return { ...structuredClone(previousTransition), version: 'audio-plan-source-transition-v1',
    previousRevisionId: before.id, previousDocumentSha256: transition.beforeDocumentHash,
    publishedRevisionId: after.id, publishedDocumentSha256: transition.afterDocumentHash,
    sourceTransition: structuredClone(transition), sourceTransitionSha256: hash(transition), sourceChildActionId: childAction.id };
}

/** Read-only adoption of one typed parent-step source attachment. The actual
 * retained transcription/timing receipt is re-read; no child request is invented. */
export async function adoptAudioPlanMusicalSourceTransition({ action, admission, previousTransition, expectedRevision,
  stepId, source, preparationActionId, preparation, purpose = null }, overrides = {}) {
  const readAttachment = overrides.readAudioPlanSourceMusicAttachment
    ?? (await import('./audio-plan-source-music-preparation.mjs')).readAudioPlanSourceMusicAttachment;
  const readRevision = overrides.readAudioPlanRevision ?? readAudioPlanRevision;
  const readPlan = overrides.getSongPlan ?? lazy('getSongPlan');
  const { expectedAttachmentDocument } = await import('./conversation-source-preparation.mjs');
  const authority = validateAudioPlanAuthority(admission.authority), state = preparation?.state ?? preparation;
  const retainedBinding = state?.binding;
  const preparationIds = [action.id, authority.actionId, requireUuid(action.id, 'action.id'), String(action.id).toUpperCase()]
    .map(id => stableUuid(`audio-plan-music-source:${id}:${stepId}:${hash(source)}`));
  if (!same(action.id, authority.actionId) || !same(action.songId, authority.songId)
    || !same(previousTransition?.actionId, action.id) || previousTransition.authoritySha256 !== authority.authoritySha256
    || !preparationIds.some(id => same(id, preparationActionId)) || !same(retainedBinding?.actionId, preparationActionId)
    || !same(retainedBinding.planId, action.id) || retainedBinding.stepId !== stepId
    || retainedBinding.authoritySha256 !== authority.authoritySha256
    || !same(retainedBinding.source?.assetId, source.assetId) || retainedBinding.source.sha256 !== source.sha256
    || (retainedBinding.source.regionId ?? null)?.toLowerCase() !== (source.regionId ?? null)?.toLowerCase()
    || (retainedBinding.source.takeId ?? null)?.toLowerCase() !== (source.takeId ?? null)?.toLowerCase()
    || ['startSample', 'endSample', 'sampleRateHz'].some(key => retainedBinding.source[key] !== source[key])) fail('The source attachment must belong to this exact saved parent step and source.');
  purpose ??= preparation?.revisionTransition?.purpose ?? state.revisionTransitions?.at(-1)?.purpose;
  const observed = await readAttachment({ songId: authority.songId, state, purpose }), transition = observed.transition;
  if (observed.bindingSha256 !== hash(retainedBinding) || hash(observed.binding) !== hash(retainedBinding)
    || !['source_transcription_attachment', 'source_timing_attachment'].includes(transition?.purpose)
    || transition.onlySourceEvidenceRebound !== true || transition.recordingsChanged !== false
    || !same(transition.beforeRevisionId, previousTransition.publishedRevisionId)
    || transition.beforeDocumentHash !== previousTransition.publishedDocumentSha256
    || !same(transition.afterRevisionId, expectedRevision?.id) || transition.afterDocumentHash !== hash(expectedRevision.document)
    || !same(transition.source.assetId, source.assetId) || transition.source.sha256 !== source.sha256
    || ['startSample', 'endSample', 'sampleRateHz'].some(key => transition.source[key] !== source[key])) fail('The saved source attachment differs from its exact checkpoint receipt.');
  const [before, after, current] = await Promise.all([readRevision(authority.songId, transition.beforeRevisionId),
    readRevision(authority.songId, transition.afterRevisionId), readPlan(authority.songId)]);
  if (!before || !after || hash(before.document) !== transition.beforeDocumentHash || hash(after.document) !== transition.afterDocumentHash
    || !same(current?.currentRevision?.id, after.id) || hash(current.currentRevision.document) !== transition.afterDocumentHash
    || !same(before.id, after.id) && !same(after.parentRevisionId, before.id)) fail('The Song changed beyond the exact source-evidence attachment.', 'stale_plan_revision');
  const parent = validatePlanAudioSteps(before.document.audioPlan), step = parent.plan.steps.find(item => item.id === stepId);
  if (!same(parent.planId, action.id) || hash(parent.authority) !== hash(authority) || step?.operation.kind !== 'perform_composed_part') fail('The source attachment has no matching active musical step.');
  const matches = descriptor => {
    if (descriptor.kind === 'saved_audio') return same(descriptor.assetId, source.assetId)
      && (descriptor.regionId ?? null)?.toLowerCase() === (source.regionId ?? null)?.toLowerCase();
    if (descriptor.kind !== 'step_output') return false;
    const prior = parent.stepStates.find(item => item.stepId === descriptor.stepId), output = prior?.output;
    return Boolean(output && prior.selection && same(output.assetId, source.assetId) && output.sha256 === source.sha256
      && output.sampleRateHz === source.sampleRateHz && output.decodedSampleCount === source.sampleCount
      && (output.region?.startSample ?? 0) === source.startSample && (output.region?.endSample ?? output.decodedSampleCount) === source.endSample
      && (output.region?.id ?? null)?.toLowerCase() === (source.regionId ?? null)?.toLowerCase());
  };
  if (![step.source, ...step.operation.musicalContextSources].some(matches)) fail('The attached recording is not a declared musical context source for this step.');
  const expected = expectedAttachmentDocument(before.document, transition.previousReferenceId, transition.referenceId, transition.beforeRevisionId);
  if (hash(expected) !== hash(after.document) || hash(before.document.audioPlan) !== hash(after.document.audioPlan)
    || hash(before.document.planAudio ?? null) !== hash(after.document.planAudio ?? null)
    || hash(before.document.arrangement ?? null) !== hash(after.document.arrangement ?? null)) fail('Source adoption would change more than the exact retained evidence rebind.');
  return { ...structuredClone(previousTransition), version: 'audio-plan-source-transition-v1',
    previousRevisionId: before.id, previousDocumentSha256: transition.beforeDocumentHash,
    publishedRevisionId: after.id, publishedDocumentSha256: transition.afterDocumentHash,
    sourceTransition: structuredClone(transition), sourceTransitionSha256: hash(transition),
    sourcePreparationActionId: preparationActionId, sourceStepId: stepId };
}

function verifyKeep(saved, output, previousTransition) {
  if (!output || !saved?.publishedRevision?.id || saved.publication?.status !== 'saved'
      || !same(saved.publication.baseRevisionId, previousTransition?.publishedRevisionId)) fail('Keep must continue this exact saved audio Plan checkpoint.');
  const clips = saved.publishedRevision.document.arrangement?.clips.filter(clip => same(clip.source.assetId, output.assetId)
    && clip.source.sha256 === output.sha256
    && (output.takeIds.length ? output.takeIds.some(id => same(id, clip.source.takeId)) : clip.source.takeId === undefined)
    && clip.source.sampleRateHz === output.sampleRateHz && clip.source.startSample === (output.region?.startSample ?? 0)
    && clip.source.endSample === (output.region?.endSample ?? output.decodedSampleCount)) ?? [];
  const previousClips = previousTransition.clipIds ?? [];
  let clip = clips.find(item => !previousClips.some(id => same(id, item.id)));
  if (!clip && saved.publication.purpose === 'conversation_continuation_keep') {
    const document=saved.publishedRevision.document,state=validatePlanAudioSteps(document.audioPlan);
    const sourceSteps=state.stepStates.filter(item=>item.output && same(item.output.childActionId,output.childActionId) && hash(item.output)===hash(output));
    if(sourceSteps.length!==1 || !same(state.planId,previousTransition.actionId)) fail('Continuation Keep requires its exact parent output binding.');
    const sourceStep=sourceSteps[0], placements=state.plan.steps.filter(step=>step.operation.kind==='arrange_recording'
      && step.operation.command==='place' && step.source.kind==='step_output' && step.source.stepId===sourceStep.stepId);
    const placed=placements.map(step=>state.stepStates.find(item=>item.stepId===step.id)?.arrangementResult?.outputBinding?.clipId).filter(Boolean);
    if(placed.length!==1) fail('Continuation Keep requires one exact previously published Plan placement.');
    const bound=clips.find(item=>same(item.id,placed[0]));
    if(!bound || !previousClips.some(id=>same(id,bound.id))) fail('The retained continuation clip is not part of the preceding checkpoint.');
    const existing=findContinuationPlanSuffixPlacement({document,parentPlanId:state.planId,stepId:sourceStep.stepId,output,timelineStartFrame:bound.timelineStartFrame});
    if(!existing || !same(existing.clip.id,bound.id)) fail('The retained continuation placement receipt changed.');
    clip=existing.clip;
  }
  if (!clip) fail('The Keep publication has no matching placed audio.');
  return { kind: 'placed_audio', publicationId: saved.publication.publicationId, revisionId: saved.publishedRevision.id,
    clipId: clip.id, actionId: saved.publication.operationId, originalChildActionId: output.childActionId,
    assetId: output.assetId, sha256: output.sha256 };
}

/** Replay an exact owner sound choice without changing the typed Plan, original
 * output, context recordings, material or any previously started performer. */
function compileAudioPlanSoundSelection({ action, admission, plan, expectedRevision, previousTransition, selection }) {
  const authority = validateAudioPlanAuthority(admission?.authority), before = expectedRevision?.document;
  const baseRevisionId = requireUuid(expectedRevision?.id, 'expectedRevision.id');
  selection = validateAudioPlanSoundSelection(selection);
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)
    || !previousTransition || !same(previousTransition.actionId, action.id)
    || previousTransition.authoritySha256 !== authority.authoritySha256
    || !same(previousTransition.publishedRevisionId, baseRevisionId)
    || previousTransition.publishedDocumentSha256 !== hash(before)
    || !same(selection.baseRevisionId, baseRevisionId) || selection.sourceDocumentSha256 !== hash(before)) fail('Choose the sound against this exact current parent checkpoint.', 'stale_plan_revision');
  const state = validatePlanAudioSteps(before.audioPlan);
  if (!same(state.planId, action.id) || hash(state.authority) !== hash(authority) || state.planSha256 !== hash(plan)
    || !same(selection.planId, action.id) || !same(selection.parentActionId, action.id)
    || !same(selection.songId, authority.songId) || selection.authoritySha256 !== authority.authoritySha256
    || selection.authorization.planSha256 !== state.planSha256) fail('The sound choice must retain the admitted parent and unchanged typed Plan.');
  const selected = state.plan.steps.filter(step => selection.scopeStepIds.includes(step.id));
  if (hash(selected.map(step => step.id)) !== hash(selection.scopeStepIds)) fail('Choose exact pending steps in their saved Plan order.');
  for (const step of selected) {
    const prior = state.stepStates.find(item => item.stepId === step.id);
    if (step.operation.kind !== 'perform_composed_part' || hash(step.operation.soundSource) !== hash(selection.originalSoundSource)
      || prior.status !== 'planned' || prior.output !== null || prior.selection !== null || prior.acceptance !== null
      || prior.materialResult !== undefined || prior.arrangementResult !== undefined || prior.sourceReviewSelection !== undefined) fail('Only unstarted dependent steps using the exact original sound can select this candidate.');
    if (step.operation.soundSource.kind === 'step_output') {
      const original = state.stepStates.find(item => item.stepId === step.operation.soundSource.stepId);
      if (!original?.output || !original.selection) fail('Retain and select the actual original producer output before choosing a replacement performer sound.');
    }
    if (prior.soundSourceSelection) prior.soundSourceSelectionHistory = [...(prior.soundSourceSelectionHistory ?? []), structuredClone(prior.soundSourceSelection)];
    prior.soundSourceSelection = structuredClone(selection);
  }
  const document = structuredClone(before);
  document.audioPlan = validatePlanAudioSteps(state);
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  assertSongRevisionPreservation(before, document);
  return { document, selection, authority };
}

/** The existing canonical writer owns revision CAS and transactional evidence.
 * A retained input recovers the same publication after a lost acknowledgement. */
export async function publishAudioPlanSoundSelection(input, overrides = {}) {
  input = structuredClone(input);
  const deps = { appendSongPlanRevision: lazy('appendSongPlanRevision'), getSongPlanPublication: lazy('getSongPlanPublication'), ...overrides };
  const { action, expectedRevision } = input;
  const { document, selection, authority } = compileAudioPlanSoundSelection(input);
  const { validateSongPlanDocument } = await import('./song-plan.mjs');
  validateSongPlanDocument(document);
  const beforeHash = hash(expectedRevision.document), documentSha256 = hash(document);
  const publication = createSongPlanPublication({ songId: authority.songId, operationId: action.id, baseRevisionId: expectedRevision.id,
    candidateManifestHash: hash({ authoritySha256: authority.authoritySha256, selectionSha256: selection.selectionSha256,
      previousDocumentSha256: beforeHash, documentSha256 }), purpose: 'audio_plan_sound_selection' });
  const confirmed = saved => {
    if (!saved?.publishedRevision?.id || saved.publication?.publicationId !== publication.publicationId
      || saved.publication.status !== 'saved' || hash(saved.publishedRevision.document) !== documentSha256) fail('The selected sound checkpoint publication is not confirmed.', 'audio_plan_checkpoint_unconfirmed');
    return { plan: saved, publishedRevisionId: saved.publishedRevision.id, publication: saved.publication, selection,
      transition: { version: 'audio-plan-checkpoint-v1', actionId: action.id, planId: action.id, authoritySha256: authority.authoritySha256,
        previousRevisionId: expectedRevision.id, previousDocumentSha256: beforeHash, publishedRevisionId: saved.publishedRevision.id,
        publishedDocumentSha256: documentSha256, publicationId: publication.publicationId,
        soundSelectionSha256: selection.selectionSha256, soundSelectionStepIds: [...selection.scopeStepIds],
        clipIds: (document.arrangement?.clips ?? []).map(clip => clip.id) },
      currentMatchesCheckpoint: same(saved.currentRevision?.id, saved.publishedRevision.id) && hash(saved.currentRevision?.document) === documentSha256 };
  };
  const recovered = await deps.getSongPlanPublication({ songId: authority.songId, publication });
  if (recovered) return confirmed(recovered);
  const saved = await deps.appendSongPlanRevision({ songId: authority.songId, baseRevisionId: expectedRevision.id, document,
    origin: 'user_edit', restoreFromRevisionId: null, summary: 'Selected generated performer sound for pending Plan steps' },
  { publication, audioPlanCheckpoint: { authoritySha256: authority.authoritySha256, beforeDocumentSha256: beforeHash,
    documentSha256, soundSelectionPublication: input } });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId: authority.songId, publication });
    if (won) return confirmed(won);
    fail('The Song changed before sound selection. The candidate remains saved; no binding was rebased.', 'stale_plan_revision');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('The generated candidate or its original source changed before selection.');
  return confirmed(saved);
}

/** Durable parent journals retain a profile reference rather than copying raw
 * analysis observations into every pending publication. Rehydrate only the
 * immutable same-Song receipt; observation/recovery uses this same read path. */
async function hydrateAudioPlanPublicationProfile(input, overrides) {
  const profile = input.profile, reference = profile?.sourceSampleDefinitionRef;
  if (reference === undefined) {
    if (!profile?.sourceSampleDefinition) fail('The publication requires its saved source definition or exact immutable reference.');
    return;
  }
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)
    || Object.keys(reference).length !== 3 || Object.keys(reference).some(key => !['profileId', 'definitionSha256', 'ownerKeySha256'].includes(key))
    || reference.profileId !== profile.id || reference.definitionSha256 !== profile.sourceSampleDefinitionSha256
    || reference.definitionSha256 !== profile.sourceProfile?.definitionSha256
    || reference.ownerKeySha256 !== profile.sourceProfile?.ownerKeySha256
    || !/^[a-f0-9]{64}$/.test(reference.definitionSha256 ?? '') || !/^[a-f0-9]{64}$/.test(reference.ownerKeySha256 ?? ''))
    fail('The compact source profile reference changed before publication.');
  const profileAssetId = sourceSampleProfileAssetId(reference.profileId);
  if (!same(profileAssetId, profile.sourceProfileAssetId) || !same(profileAssetId, profile.sourceProfile.sourceProfileAssetId))
    fail('The compact source reference must retain its exact profile asset.');
  if (profile.sourceSampleDefinition === undefined || profile.sourceSampleDefinition === null) {
    const read = overrides.readSourceSampleDefinition ?? (await import('./source-sample-profile-service.mjs')).readSourceSampleDefinition;
    const saved = await read({ songId: input.action.songId, profileId: reference.profileId,
      definitionSha256: reference.definitionSha256, ownerKeySha256: reference.ownerKeySha256, signal: overrides.signal });
    if (!saved || !same(saved.sourceProfileAssetId, profileAssetId)
      || saved.receiptSha256 !== profile.sourceProfileReceiptSha256)
      fail('The referenced source definition has no exact immutable same-Song receipt.');
    profile.sourceSampleDefinition = structuredClone(saved.definition);
  }
  const definition = validateSourceSampleDefinition(profile.sourceSampleDefinition);
  if (!same(definition.songId, input.action.songId) || definition.definitionSha256 !== reference.definitionSha256
    || definition.ownerKeySha256 !== reference.ownerKeySha256 || hash(definition) !== profile.sourceProfileReceiptSha256
    || hash(definition) !== profile.sourceProfile.sourceProfileReceiptSha256)
    fail('The rehydrated source definition differs from the retained profile reference.');
}

/** Compile one server-authored musical checkpoint into the existing Song root.
 * Authored units, source profile assignment and parent step state commit together.
 * The private payload is replayed inside the canonical writer's transaction. */
function compileAudioPlanMusicalPublication({ action, admission, plan, expectedRevision, previousTransition, stepId, prepared, profile, reviewPreviewAuthority = null }) {
  const authority = validateAudioPlanAuthority(admission?.authority), before = expectedRevision?.document;
  const baseRevisionId = requireUuid(expectedRevision?.id, 'expectedRevision.id');
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)
    || !previousTransition || !same(previousTransition.actionId, action.id) || previousTransition.authoritySha256 !== authority.authoritySha256
    || !same(previousTransition.publishedRevisionId, baseRevisionId) || previousTransition.publishedDocumentSha256 !== hash(before)) fail('The musical checkpoint must continue this exact saved parent Plan.', 'stale_plan_revision');
  const state = validatePlanAudioSteps(before.audioPlan), index = state.stepStates.findIndex(item => item.stepId === stepId);
  if (!same(state.planId, action.id) || hash(state.authority) !== hash(authority) || state.planSha256 !== hash(plan)
    || index < 0 || state.plan.steps[index].operation.kind !== 'perform_composed_part') fail('Use the admitted composed-performance step.');
  const prior = state.stepStates[index];
  if (reviewPreviewAuthority) {
    if (prior.sourceReviewSelection) fail('A selected review sound requires its existing exact grant; start a separate explicit change to choose another.');
    reviewPreviewAuthority = validateSourceReviewPreviewAuthority(reviewPreviewAuthority);
    if (!same(reviewPreviewAuthority.actionId, action.id) || reviewPreviewAuthority.stepId !== stepId
      || !same(reviewPreviewAuthority.baseRevisionId, baseRevisionId) || reviewPreviewAuthority.sourceDocumentSha256 !== hash(before)
      || reviewPreviewAuthority.mappingSha256 !== hash(validateSourceSampleMapping(state.plan.steps[index].operation.sampleIntent)))
      fail('Review material must be written only for the exact explicitly requested preview.');
  }
  if (prior.status !== 'planned' || prior.materialResult) fail('This step already has saved material; recover its exact publication rather than authoring another.');
  for (const id of state.plan.steps[index].dependsOn) if (state.stepStates.find(item => item.stepId === id)?.status === 'planned') fail('Save the actual predecessor sound before its dependent music.');
  const musicalAuthority = prepared?.admission?.authority;
  assertAudioPlanCompositionAuthoritySource(musicalAuthority, { songId: authority.songId, revision: expectedRevision, stepId });
  const replayedTiming = delegatedTimingIntent(authority.requestText, musicalAuthority.scope, before.musicalPlan);
  if (['durationScope', 'requestedDurationSeconds', 'maximumDurationSeconds'].some(key =>
    prepared.admission.timingIntent?.[key] !== replayedTiming[key] || musicalAuthority.timingIntent[key] !== replayedTiming[key]))
    fail('The musical material must retain the exact requested duration scope and limits from its original owner request.');
  assertAudioPlanMusicalContext(prepared.context, { revision: expectedRevision, stepId, references: prepared.admission.references });
  assertPredecessorAuthoringReceipts(prepared.context, prepared.authoringReceipts);
  const sourceSelection = { musicalContextSha256: prepared.context.contextSha256, sourceBindings: prepared.context.sourceBindings,
    sourceTimingSha256: hash(prepared.context.sourceTiming), soundSource: state.plan.steps[index].operation.soundSource,
    performerConstraintsSha256: hash(prepared.performerConstraints),
    ...(prior.soundSourceSelection ? { soundSourceSelectionSha256: prior.soundSourceSelection.selectionSha256 } : {}),
    ...(reviewPreviewAuthority ? { reviewPreviewAuthoritySha256: reviewPreviewAuthority.authoritySha256 } : {}) };
  if (hash(sourceSelection) !== musicalAuthority.sourceSelectionSha256 || hash(prepared.admission.sourceSelection) !== hash(sourceSelection)
    || hash(prepared.context.protections) !== musicalAuthority.protectionSha256
    || hash(prepared.admission.protections) !== musicalAuthority.protectionSha256) fail('The musical authority lost its exact selected sound, source context or protection scope.');
  const material = prepared.material, { materialSha256, ...materialBody } = material ?? {};
  const retained = material?.version === 'audio-plan-retained-material-v1';
  if (!['delegated-composition-material-v1', 'audio-plan-retained-material-v1'].includes(material?.version) || materialSha256 !== hash(materialBody)
    || material.documentSha256 !== hash(material.document) || material.sourceBinding.authoritySha256 !== musicalAuthority.authoritySha256
    || !same(prepared.action?.id, musicalAuthority.actionId) || !same(prepared.action.songId, authority.songId)
    || !same(prepared.action.baseRevisionId, baseRevisionId) || hash(prepared.admission.sourceDocument) !== hash(before)
    || hash(material.document.audioPlan) !== hash(before.audioPlan) || hash(material.document.planAudio ?? null) !== hash(before.planAudio ?? null)
    || hash(material.document.performance ?? null) !== hash(before.performance ?? null)
    || hash(material.document.arrangement ?? null) !== hash(before.arrangement ?? null)
    || retained && (hash(material.document) !== hash(before) || musicalAuthority.scope.kind !== 'perform_written_part'
      || material.sourceBinding.compositionSha256 !== hash(before.composition)
      || material.sourceBinding.occurrenceId !== musicalAuthority.scope.occurrenceIds[0]
      || material.sourceBinding.partId !== musicalAuthority.scope.partIds[0]
      || !same(material.sourceBinding.actionId, musicalAuthority.actionId) || !same(material.sourceBinding.songId, authority.songId)
      || !same(material.sourceBinding.baseRevisionId, baseRevisionId) || material.sourceBinding.baseDocumentSha256 !== hash(before))) fail('The musical material must retain this exact parent, original recordings and existing assignments.');
  const materialBinding = prepared.binding, { bindingSha256: materialBindingSha256, ...materialBindingBody } = materialBinding ?? {};
  if (materialBinding?.version !== 'audio-plan-musical-material-v1' || materialBindingSha256 !== hash(materialBindingBody)
    || !same(materialBinding.planId, action.id) || materialBinding.stepId !== stepId
    || !same(materialBinding.sourceRevisionId, baseRevisionId) || materialBinding.sourceDocumentSha256 !== hash(before)
    || materialBinding.materialSha256 !== materialSha256
    || materialBinding.materialMode !== (retained ? 'retained_written_part' : 'authored_part')
    || hash(materialBinding.authoredPartIds) !== hash(retained ? [] : material.sourceBinding.extensionProof?.authorPartIds ?? materialBinding.partIds)
    || materialBinding.contextSha256 !== prepared.context.contextSha256
    || hash(materialBinding.sourceBindings) !== hash(prepared.context.sourceBindings)
    || hash(materialBinding.sourceTiming) !== hash(selectAudioPlanPerformanceTiming({ context: prepared.context, document: before, scope: musicalAuthority.scope }))
    || hash(materialBinding.authoringReceipts) !== hash(prepared.authoringReceipts)
    || materialBinding.performerConstraintsSha256 !== hash(prepared.performerConstraints)
    || materialBinding.existingRecordingsUnchanged !== true || materialBinding.artistAccepted !== false) fail('The musical relationship differs from its exact retained context and authoring results.');
  if (!Array.isArray(materialBinding.partIds) || materialBinding.partIds.length !== 1 || !Array.isArray(materialBinding.occurrenceIds)
    || materialBinding.occurrenceIds.length !== 1) fail('Publish one requested independent part and passage.');
  const partId = materialBinding.partIds[0], score = material.document.composition ?? null;
  if ((score ? hash(score) : null) !== materialBinding.compositionSha256 || (material.partialMaterialId ?? null) !== materialBinding.partialMaterialId) fail('The shared score identity changed after authoring.');
  const events = score ? score.events.filter(event => materialBinding.occurrenceIds.includes(event.occurrenceId) && event.partId === partId)
    : (material.document.compositionDraftMaterial?.entries.find(entry => same(entry.id, material.partialMaterialId))?.units ?? [])
      .filter(unit => materialBinding.occurrenceIds.includes(unit.occurrenceId)).flatMap(unit => unit.events.filter(event => event.partId === partId));
  const clock = score ?? material.document.musicalPlan;
  if (hash(events) !== materialBinding.eventScopeSha256 || retained && material.sourceBinding.eventScopeSha256 !== hash(events)
    || hash({ tempoMap: clock?.tempoMap, meterMap: clock?.meterMap, grooveMap: clock?.grooveMap ?? [] }) !== materialBinding.clockSha256) fail('The saved event scope or musical clock changed.');
  const definition = validateSourceSampleDefinition(profile?.sourceSampleDefinition), sourceProfile = profile.sourceProfile;
  if (!same(definition.songId, authority.songId) || profile.id !== sourceProfile?.profileId
    || !same(sourceProfile.songId, authority.songId) || profile.sourceSampleDefinitionSha256 !== definition.definitionSha256
    || sourceProfile.definitionSha256 !== definition.definitionSha256 || sourceProfile.ownerKeySha256 !== definition.ownerKeySha256
    || hash(sourceProfile.source) !== hash(definition.source) || hash(sourceProfile.sample) !== hash(definition.sample)
    || hash(sourceProfile.analysisAsset) !== hash(definition.analysisAsset) || hash(sourceProfile.constraints) !== hash(definition.constraints)
    || hash(definition.constraints) !== materialBinding.performerConstraintsSha256
    || profile.sampleManifestSha256 !== hash(definition.sampleManifest)
    || !same(profile.sourceProfileAssetId, sourceSampleProfileAssetId(profile.id))
    || !same(sourceProfile.sourceProfileAssetId, profile.sourceProfileAssetId)
    || profile.sourceProfileReceiptSha256 !== hash(definition) || sourceProfile.sourceProfileReceiptSha256 !== profile.sourceProfileReceiptSha256
    || hash(profile.resourceLimits) !== hash(sourceProfile.resourceLimits)) fail('Use the actual same-Song source instrument and its immutable receipt.');
  if(materialBinding.soundBounds?.kind==='source_prepared_body_gate_unadmitted_v1'){
    const bounds=materialBinding.soundBounds;
    if(reviewPreviewAuthority||prior.sourceReviewSelection||definition.review||definition.version!=='source-sample-profile-v3'
      ||definition.renderPreparationPolicy!=='source-render-preparation-v1'||bounds.preparationSha256!==definition.constraints.renderPreparation?.preparationSha256)
      fail('Only a newly prepared ordinary source may retain this measured body-gate rejection.');
    let rejection=null;
    try{validateAuthoredSoundBounds(events,clock,definition.constraints,materialBinding.sourceTiming,clock.occurrences.find(item=>item.id===materialBinding.occurrenceIds[0]),materialBinding.soundBounds.renderSampleRateHz);}
    catch(error){rejection={code:error.code,message:String(error.message)};}
    if(hash(rejection)!==hash(bounds.rejection))fail('The exact prepared-source body-gate rejection no longer matches the saved notes.');
  }
  const step = state.plan.steps[index], sound = step.operation.soundSource;
  if (reviewPreviewAuthority) {
    if (reviewPreviewAuthority.sourceSha256 !== hash(definition.source)
      || reviewPreviewAuthority.ownerKeySha256 !== definition.ownerKeySha256
      || hash(sourceProfile.review?.authority ?? null) !== hash(reviewPreviewAuthority)) fail('The provisional sound must match this exact retained source review.');
  } else if (prior.sourceReviewSelection) {
    const grant = prior.sourceReviewSelection;
    const selected = before.planAudio?.materialBindings?.find(item => same(item.id, grant.bindingId));
    if (!selected?.reviewSelection || selected.reviewSelection.selectionSha256 !== grant.selectionSha256
      || selected.reviewPreview.authority.authoritySha256 !== grant.previewAuthoritySha256
      || selected.sourceProfile.profileId !== profile.id || selected.sourceProfile.definitionSha256 !== definition.definitionSha256
      || hash(grant.source) !== hash(definition.source) || !grant.scopeStepIds.includes(stepId)
      || selected.reviewPreview.authority.mappingSha256 !== hash(validateSourceSampleMapping(step.operation.sampleIntent)))
      fail('The selected review sound must retain its exact canonical part scope and mapping.');
    if (materialBinding.soundBounds?.kind === 'review_only_sound_bounds_unadmitted'
      && (materialBinding.soundBounds.rejection?.code !== 'audio_plan_musical_sound_tail'
        || selected.output?.audioExtent?.endingPolicy !== 'preserve_source_release_v1'))
      fail('Only the exact selected source’s authorized release may defer this dependent tail admission.');
  } else if (prior.soundSourceSelection) {
    const choice = validateAudioPlanSoundSelection(prior.soundSourceSelection), source = choice.candidateSource;
    if (!same(source.assetId, definition.source.assetId) || source.sha256 !== definition.source.sha256
      || source.sourceKind !== definition.source.sourceKind || choice.candidateOutput.channels !== definition.source.channels
      || choice.candidateOutput.byteCount !== definition.source.byteCount
      || source.sampleRateHz !== definition.source.sampleRateHz || source.sampleCount !== definition.source.sampleCount
      || source.startSample !== definition.source.startSample || source.endSample !== definition.source.endSample
      || (source.regionId ?? null)?.toLowerCase() !== (definition.source.regionId ?? null)?.toLowerCase()
      || !same(source.takeId, definition.source.takeId)) fail('The performer must consume the exact canonically selected generated replacement sound.');
  } else if (sound.kind === 'saved_audio') {
    if (!same(sound.assetId, definition.source.assetId) || (sound.regionId ?? null)?.toLowerCase() !== (definition.source.regionId ?? null)?.toLowerCase()) fail('The source instrument changed the selected sound.');
  } else if (sound.kind === 'step_output') {
    const sourceState = state.stepStates.find(item => item.stepId === sound.stepId), output = sourceState?.output;
    if (!output || !sourceState.selection || !same(output.assetId, definition.source.assetId) || output.sha256 !== definition.source.sha256
      || output.sampleRateHz !== definition.source.sampleRateHz || output.decodedSampleCount !== definition.source.sampleCount
      || (output.region?.startSample ?? 0) !== definition.source.startSample || (output.region?.endSample ?? output.decodedSampleCount) !== definition.source.endSample
      || (output.region?.id ?? null)?.toLowerCase() !== (definition.source.regionId ?? null)?.toLowerCase()) fail('The performer must consume the exact selected predecessor sound.');
  } else fail('The source instrument requires a real saved sound.');
  const assignment = { partId, profileId: profile.id, profileSha256: profile.profileSha256,
    sampleManifestSha256: profile.sampleManifestSha256, engineId: profile.engineId, engineVersion: profile.engineVersion, parameters: {} };
  const sampleRateHz = before.performance?.sampleRateHz ?? before.arrangement?.renderSampleRateHz ?? 48000;
  if (before.performance && before.arrangement && before.performance.sampleRateHz !== before.arrangement.renderSampleRateHz
    || materialBinding.sourceTiming && materialBinding.sourceTiming.map?.anchor?.renderSampleRateHz !== sampleRateHz
    || materialBinding.soundBounds?.renderSampleRateHz !== sampleRateHz) fail('The saved arrangement, source timing and written sound bounds must use one common Song render clock.');
  admitPartPerformance({ performance: { schemaVersion: 1, sampleRateHz, partBindings: [assignment] }, partId, profiles: [profile] });
  const document = structuredClone(material.document);
  if (score && !reviewPreviewAuthority) {
    if (!score.parts.some(part => part.id === partId)) fail('The saved composition does not contain this written part.');
    const previousAssignment = document.performance?.partBindings.find(binding => binding.partId === partId);
    if (previousAssignment && hash(previousAssignment) !== hash(assignment)
      && !['append_occurrence', 'add_occurrence_parts', 'perform_written_part'].includes(musicalAuthority.scope.kind)) fail('A new passage cannot change an existing part instrument implicitly.');
    document.performance = { schemaVersion: 1, sampleRateHz,
      partBindings: [...(document.performance?.partBindings.filter(binding => binding.partId !== partId) ?? []), assignment] };
    validateSongPerformance(document.performance, document.composition);
  }
  const id = stableUuid(`audio-plan-musical-binding:${requireUuid(action.id, 'action.id')}:${stepId}:${materialSha256}`);
  const bindingBody = { version: 'audio-plan-part-material-binding-v1', id, requestMessageId: authority.requestMessageId,
    material: structuredClone(materialBinding), performance: { sampleRateHz, binding: assignment },
    sourceProfile: structuredClone(sourceProfile), sourceProfileAssetSha256: profile.sourceProfileReceiptSha256,
    ...(reviewPreviewAuthority ? { reviewPreview: { authority: structuredClone(reviewPreviewAuthority), originBindingId: null } }
      : prior.sourceReviewSelection ? { reviewSourceGrant: structuredClone(prior.sourceReviewSelection) } : {}) };
  const binding = validatePlanAudioMaterialBinding({ ...bindingBody, bindingSha256: hash(bindingBody), output: null });
  const priorPlanAudio = document.planAudio ?? { schemaVersion: 1, bindings: [], checkpoint: null };
  document.planAudio = validatePlanAudioState({ ...priorPlanAudio, schemaVersion: 2,
    materialBindings: [...(priorPlanAudio.materialBindings ?? []), binding] });
  const materialResult = { bindingId: id, bindingSha256: binding.bindingSha256, materialSha256,
    compositionSha256: materialBinding.compositionSha256, partId, occurrenceIds: [...materialBinding.occurrenceIds],
    contextSha256: materialBinding.contextSha256, profileId: profile.id, profileSha256: profile.profileSha256,
    sampleManifestSha256: profile.sampleManifestSha256 };
  state.stepStates[index] = { ...prior, materialResult };
  document.audioPlan = validatePlanAudioSteps(state);
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  assertSongRevisionPreservation(before, document, { allowMusicalMaterialChange: true });
  return { document, materialResult, binding, material, musicalAuthority };
}

/** Publish music + chosen-source performer + parent progress as one immutable
 * Song revision. Lost ACK recovery always observes the same publication tuple. */
export async function publishAudioPlanMusicalMaterial(input, overrides = {}) {
  input = structuredClone(input);
  await hydrateAudioPlanPublicationProfile(input, overrides);
  const deps = { appendSongPlanRevision: lazy('appendSongPlanRevision'), getSongPlanPublication: lazy('getSongPlanPublication'), ...overrides };
  const { action, admission, expectedRevision, stepId, prepared } = input;
  const compiled = compileAudioPlanMusicalPublication(input), { document, materialResult, material, musicalAuthority } = compiled;
  const { validateSongPlanDocument } = await import('./song-plan.mjs');
  validateSongPlanDocument(document);
  const authority = admission.authority, beforeHash = hash(expectedRevision.document), documentSha256 = hash(document);
  const publication = createSongPlanPublication({ songId: authority.songId, operationId: action.id, baseRevisionId: expectedRevision.id,
    candidateManifestHash: hash({ materialSha256: material.materialSha256, bindingSha256: compiled.binding.bindingSha256,
      parentAuthoritySha256: authority.authoritySha256, documentSha256 }), purpose: 'audio_plan_musical_material' });
  const confirmed = saved => {
    if (!saved?.publishedRevision?.id || saved.publication?.publicationId !== publication.publicationId
      || saved.publication.status !== 'saved' || hash(saved.publishedRevision.document) !== documentSha256) fail('The musical checkpoint publication is not confirmed.', 'audio_plan_checkpoint_unconfirmed');
    return { plan: saved, publishedRevisionId: saved.publishedRevision.id, publication: saved.publication, materialResult,
      transition: { version: 'audio-plan-checkpoint-v1', actionId: action.id, planId: action.id, authoritySha256: authority.authoritySha256,
        previousRevisionId: expectedRevision.id, previousDocumentSha256: beforeHash, publishedRevisionId: saved.publishedRevision.id,
        publishedDocumentSha256: documentSha256, publicationId: publication.publicationId, stepId,
        clipIds: (document.arrangement?.clips ?? []).map(clip => clip.id) },
      currentMatchesCheckpoint: same(saved.currentRevision?.id, saved.publishedRevision.id) && hash(saved.currentRevision?.document) === documentSha256 };
  };
  const recovered = await deps.getSongPlanPublication({ songId: authority.songId, publication });
  if (recovered) return confirmed(recovered);
  const saved = await deps.appendSongPlanRevision({ songId: authority.songId, baseRevisionId: expectedRevision.id, document, origin: 'user_edit', restoreFromRevisionId: null,
    summary: `Saved shared musical part: ${document.audioPlan.plan.steps.find(step => step.id === stepId).label}` },
  { publication, delegatedCompositionCheckpoint: { authoritySha256: musicalAuthority.authoritySha256, materialSha256: material.materialSha256,
      documentSha256, admittedReferences: prepared.admission.references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })),
      derivedReferenceReceipts: material.sourceBinding.derivedReferenceReceipts ?? [] },
    audioPlanCheckpoint: { authoritySha256: authority.authoritySha256, beforeDocumentSha256: beforeHash, documentSha256,
      stepId, musicalPublication: input } });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId: authority.songId, publication });
    if (won) return confirmed(won);
    fail('The Song changed before saving this musical part. Its authored material remains retained without rebasing or regenerating.', 'stale_plan_revision');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('The musical source or reference changed before publication.');
  return confirmed(saved);
}

/** Read-only replay of all ordinary append guards under their existing
 * SERIALIZABLE transaction. The mandatory beforeWrite veto rolls it back before
 * the first INSERT; it cannot create a revision or reach a provider. A previously
 * committed publication follows the ordinary observation-only lost-ACK path. */
export async function inspectAudioPlanMusicalPublicationRetry(input, overrides = {}) {
  const stop = new Error('publication_replay_observed');
  let proof = null;
  try {
    await publishAudioPlanMusicalMaterial(input, { ...overrides, appendSongPlanRevision: async (request, options) => {
      const append = lazy('appendSongPlanRevision');
      return append(request, { ...options, database: overrides.database ?? withDb, Sql: overrides.Sql ?? sql,
        beforeWrite: async ({ currentPlan, document }) => {
          if (!same(currentPlan.currentRevision.id, input.expectedRevision.id)
            || hash(currentPlan.currentRevision.document) !== hash(input.expectedRevision.document)
            || hash(document) !== hash(request.document)
            || hash(document) !== options.delegatedCompositionCheckpoint.documentSha256
            || hash(document) !== options.audioPlanCheckpoint.documentSha256) fail('The retained publication root or candidate changed.');
          proof = { version: 'audio-plan-content-addressed-publication-replay-v1', inputSha256: hash(input),
            baseRevisionId: request.baseRevisionId, beforeDocumentSha256: hash(currentPlan.currentRevision.document),
            documentSha256: hash(document), publicationId: options.publication.publicationId,
            providerDispatchAllowed: false };
          throw stop;
        } });
    } });
  } catch (error) { if (error !== stop) throw error; }
  return proof;
}

/** One explicit choice adopts the already-heard performance. It never writes
 * notes, replaces an earlier lineage, dispatches a renderer or implies Keep. */
function compileAudioPlanReviewSelection({ action, admission, plan, expectedRevision, previousTransition, stepId,
  reviewAuthority, explicitChoice, profile, output, materialBindingId, recorded }) {
  const authority = validateAudioPlanAuthority(admission?.authority), before = expectedRevision?.document;
  reviewAuthority = validateSourceReviewPreviewAuthority(reviewAuthority);
  explicitChoice = validateSourceReviewPreviewChoice(explicitChoice);
  output = bindAudioPlanOutput(output);
  const revisionId = requireUuid(expectedRevision?.id, 'expectedRevision.id');
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)
    || !same(previousTransition?.actionId, action.id) || previousTransition.authoritySha256 !== authority.authoritySha256
    || !same(previousTransition.publishedRevisionId, revisionId) || previousTransition.publishedDocumentSha256 !== hash(before)
    || !same(explicitChoice.actionId, action.id) || explicitChoice.stepId !== stepId
    || !same(explicitChoice.baseRevisionId, revisionId) || explicitChoice.sourceDocumentSha256 !== hash(before))
    fail('Select this preview against the exact current parent checkpoint.', 'stale_plan_revision');
  const state = validatePlanAudioSteps(before.audioPlan), index = state.stepStates.findIndex(item => item.stepId === stepId);
  if (!same(state.planId, action.id) || hash(state.authority) !== hash(authority) || state.planSha256 !== hash(plan)
    || index < 0 || state.plan.steps[index].operation.kind !== 'perform_composed_part') fail('The preview must retain its admitted Plan and step.');
  const prior = state.stepStates[index], step = state.plan.steps[index];
  const original = before.planAudio?.materialBindings?.find(item => same(item.id, materialBindingId));
  const ordinaryBlockedOrigin=original&&!original.reviewPreview&&!original.reviewSourceGrant&&original.material.soundBounds?.kind==='source_prepared_body_gate_unadmitted_v1'&&original.material.soundBounds.rejection?.code==='source_sample_gate_inaudible';
  if (!original || !same(prior.materialResult?.bindingId, original.id) || prior.materialResult.bindingSha256 !== original.bindingSha256
    || !ordinaryBlockedOrigin&&(!original.reviewPreview||original.reviewPreview.originBindingId!==null) || original.reviewSelection || original.output || original.placement
    || prior.status !== 'planned' || prior.output !== null || prior.selection !== null || prior.acceptance !== null
    || prior.arrangementResult !== undefined || prior.sourceReviewSelection !== undefined)
    fail('Only the unchanged unselected material preview may be adopted; accepted or completed steps remain immutable.');
  const definition = validateSourceSampleDefinition(profile?.sourceSampleDefinition), sourceProfile = profile.sourceProfile;
  if (!same(definition.songId, authority.songId) || profile.id !== sourceProfile?.profileId
    || !same(sourceProfile.songId, authority.songId) || profile.sourceSampleDefinitionSha256 !== definition.definitionSha256
    || sourceProfile.definitionSha256 !== definition.definitionSha256 || sourceProfile.ownerKeySha256 !== definition.ownerKeySha256
    || hash(sourceProfile.source) !== hash(definition.source) || hash(sourceProfile.sample) !== hash(definition.sample)
    || hash(sourceProfile.analysisAsset) !== hash(definition.analysisAsset) || hash(sourceProfile.constraints) !== hash(definition.constraints)
    || profile.sampleManifestSha256 !== hash(definition.sampleManifest)
    || !same(profile.sourceProfileAssetId, sourceSampleProfileAssetId(profile.id))
    || !same(sourceProfile.sourceProfileAssetId, profile.sourceProfileAssetId)
    || profile.sourceProfileReceiptSha256 !== hash(definition) || sourceProfile.sourceProfileReceiptSha256 !== profile.sourceProfileReceiptSha256
    || hash(profile.resourceLimits) !== hash(sourceProfile.resourceLimits)) fail('Select the exact immutable source profile used by this preview.');
  if (!same(reviewAuthority.actionId, action.id) || reviewAuthority.stepId !== stepId
    || reviewAuthority.sourceSha256 !== hash(definition.source) || reviewAuthority.ownerKeySha256 !== definition.ownerKeySha256
    || reviewAuthority.mappingSha256 !== hash(validateSourceSampleMapping(step.operation.sampleIntent))
    || reviewAuthority.mappingSha256 !== hash(definition.mapping)
    || hash(sourceProfile.review?.authority ?? null) !== hash(reviewAuthority)
    || !same(explicitChoice.previewId, reviewAuthority.previewId)
    || explicitChoice.previewAuthoritySha256 !== reviewAuthority.authoritySha256
    || explicitChoice.ownerKeySha256 !== reviewAuthority.ownerKeySha256 || !sameSourceProfile(explicitChoice.profileId, profile.id)
    || explicitChoice.definitionSha256 !== definition.definitionSha256 || explicitChoice.outputSha256 !== hash(output)
    || !same(explicitChoice.materialBindingId, materialBindingId)) fail('The explicit choice differs from its exact saved preview, source, mapping or owner.');
  const selected = state.plan.steps.filter(item => explicitChoice.scopeStepIds.includes(item.id));
  if (hash(selected.map(item => item.id)) !== hash(explicitChoice.scopeStepIds)) fail('Select the exact saved ordered dependent scope.');
  for (const intent of selected) {
    const current = state.stepStates.find(item => item.stepId === intent.id);
    if (intent.operation.kind !== 'perform_composed_part' || hash(intent.operation.soundSource) !== hash(step.operation.soundSource)
      || hash(validateSourceSampleMapping(intent.operation.sampleIntent)) !== reviewAuthority.mappingSha256
      || current.status !== 'planned' || current.output !== null || current.selection !== null || current.acceptance !== null
      || current.arrangementResult !== undefined || current.sourceReviewSelection !== undefined
      || intent.id !== stepId && current.materialResult !== undefined) fail('Choose only untouched dependent parts with the identical original source and previewed note mapping.');
  }
  const manifestReview = recorded?.manifest?.reviewPreview;
  if (!manifestReview || hash(manifestReview.authority) !== hash(reviewAuthority)
    || manifestReview.profileId !== profile.id || manifestReview.definitionSha256 !== definition.definitionSha256
    || !same(manifestReview.materialBindingId, original.id) || output.sourceKind !== 'performed_audio'
    || !same(recorded.revisionId, output.performance.planRevisionId)
    || !same(recorded.sourceRevision?.id, recorded.revisionId)
    || recorded.manifest.sourceRoot.documentSha256 !== hash(recorded.sourceRevision.document))
    fail('The selected recording has no exact completed review performance receipt.');
  const historicalBinding = recorded.sourceRevision.document.planAudio?.materialBindings?.find(item => same(item.id, original.id));
  if (!historicalBinding || hash(historicalBinding) !== hash(original)) fail('This preview was not performed against the exact retained original material binding.');
  const assignment = { partId: original.material.partIds[0], profileId: profile.id, profileSha256: profile.profileSha256,
    sampleManifestSha256: profile.sampleManifestSha256, engineId: profile.engineId, engineVersion: profile.engineVersion, parameters: {} };
  const sampleRateHz = original.performance.sampleRateHz;
  admitPartPerformance({ performance: { schemaVersion: 1, sampleRateHz, partBindings: [assignment] }, partId: assignment.partId, profiles: [profile] });
  const id = stableUuid(`audio-plan-review-selected-binding:${requireUuid(action.id, 'action.id')}:${stepId}:${explicitChoice.choiceSha256}`);
  const reviewSelection = { previewId: reviewAuthority.previewId, previewAuthoritySha256: reviewAuthority.authoritySha256,
    selectionSha256: explicitChoice.choiceSha256, scopeStepIds: [...explicitChoice.scopeStepIds], sourceAssetId: sourceProfile.source.assetId,
    sourceSha256: sourceProfile.source.sha256 };
  const body = { version: 'audio-plan-part-material-binding-v1', id, requestMessageId: authority.requestMessageId,
    material: structuredClone(original.material), performance: { sampleRateHz, binding: assignment }, sourceProfile: structuredClone(sourceProfile),
    sourceProfileAssetSha256: profile.sourceProfileReceiptSha256,
    reviewPreview: { authority: structuredClone(reviewAuthority), originBindingId: original.id }, reviewSelection };
  const binding = validatePlanAudioMaterialBinding({ ...body, bindingSha256: hash(body), output });
  const materialResult = { bindingId: id, bindingSha256: binding.bindingSha256, materialSha256: binding.material.materialSha256,
    compositionSha256: binding.material.compositionSha256, partId: assignment.partId, occurrenceIds: [...binding.material.occurrenceIds],
    contextSha256: binding.material.contextSha256, profileId: profile.id, profileSha256: profile.profileSha256,
    sampleManifestSha256: profile.sampleManifestSha256 };
  const grant = { bindingId: id, selectionSha256: explicitChoice.choiceSha256, source: structuredClone(sourceProfile.source),
    previewAuthoritySha256: reviewAuthority.authoritySha256, profileId: profile.id, definitionSha256: definition.definitionSha256,
    scopeStepIds: [...explicitChoice.scopeStepIds], originStepId: stepId };
  const noticeId = stableUuid(`audio-plan-source-preview-choice:${explicitChoice.choiceSha256}`);
  for (const intent of selected) state.stepStates.find(item => item.stepId === intent.id).sourceReviewSelection = structuredClone(grant);
  state.stepStates[index] = { ...state.stepStates[index], materialResult, status: 'draft_saved', output,
    selection: { selectedBy: 'owner_choice', requestMessageId: noticeId }, acceptance: null };
  const document = structuredClone(before);
  document.audioPlan = validatePlanAudioSteps(state);
  document.planAudio.materialBindings.push(binding);
  if (document.composition) {
    document.performance = { schemaVersion: 1, sampleRateHz,
      partBindings: [...(document.performance?.partBindings.filter(item => item.partId !== assignment.partId) ?? []), assignment] };
    validateSongPerformance(document.performance, document.composition);
  }
  const placed = compileAudioPlanPerformancePlacement({ revision: expectedRevision, songId: authority.songId,
    binding, output, recorded, reviewSelection: true });
  document.arrangement = placed.document.arrangement; binding.placement = placed.placement;
  document.planAudio = validatePlanAudioState(document.planAudio);
  supersedeAppliedProduction(before, document, { baseRevisionId: revisionId });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  assertSongRevisionPreservation(before, document, { allowMusicalMaterialChange: true });
  return { document, binding, materialResult, output, reviewSelection: grant, authority, explicitChoice, reviewAuthority };
}

export async function publishAudioPlanReviewSelection(input, overrides = {}) {
  input = structuredClone(input);
  await hydrateAudioPlanPublicationProfile(input, overrides);
  const deps = { appendSongPlanRevision: lazy('appendSongPlanRevision'), getSongPlanPublication: lazy('getSongPlanPublication'), readAudioPlanPartPerformance, ...overrides };
  input.recorded = await deps.readAudioPlanPartPerformance(input.action.songId, input.output?.performance?.id);
  const compiled = compileAudioPlanReviewSelection(input), { document, binding, materialResult, output, reviewSelection, authority } = compiled;
  const { action, expectedRevision, stepId } = input;
  const { validateSongPlanDocument } = await import('./song-plan.mjs');
  validateSongPlanDocument(document);
  const beforeHash = hash(expectedRevision.document), documentSha256 = hash(document);
  const publication = createSongPlanPublication({ songId: authority.songId, operationId: action.id, baseRevisionId: expectedRevision.id,
    candidateManifestHash: hash({ choiceSha256: compiled.explicitChoice.choiceSha256, bindingSha256: binding.bindingSha256,
      outputSha256: hash(output), previousDocumentSha256: beforeHash, documentSha256 }), purpose: 'audio_plan_source_review_selection' });
  const confirmed = saved => {
    if (!saved?.publishedRevision?.id || saved.publication?.publicationId !== publication.publicationId
      || saved.publication.status !== 'saved' || hash(saved.publishedRevision.document) !== documentSha256)
      fail('The selected source preview publication is not confirmed.', 'audio_plan_checkpoint_unconfirmed');
    return { plan: saved, publishedRevisionId: saved.publishedRevision.id, publication: saved.publication, materialResult, output, reviewSelection,
      transition: { version: 'audio-plan-checkpoint-v1', actionId: action.id, planId: action.id, authoritySha256: authority.authoritySha256,
        previousRevisionId: expectedRevision.id, previousDocumentSha256: beforeHash, publishedRevisionId: saved.publishedRevision.id,
        publishedDocumentSha256: documentSha256, publicationId: publication.publicationId, stepId,
        clipIds: (document.arrangement?.clips ?? []).map(clip => clip.id) },
      currentMatchesCheckpoint: same(saved.currentRevision?.id, saved.publishedRevision.id) && hash(saved.currentRevision?.document) === documentSha256 };
  };
  const recovered = await deps.getSongPlanPublication({ songId: authority.songId, publication });
  if (recovered) return confirmed(recovered);
  const saved = await deps.appendSongPlanRevision({ songId: authority.songId, baseRevisionId: expectedRevision.id, document,
    origin: 'user_edit', restoreFromRevisionId: null, summary: 'Selected the saved source preview for the written part' },
  { publication, audioPlanCheckpoint: { authoritySha256: authority.authoritySha256, beforeDocumentSha256: beforeHash,
    documentSha256, stepId, reviewSelectionPublication: input, performancePlacement: { bindingId: binding.id, recorded: input.recorded } } });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId: authority.songId, publication }); if (won) return confirmed(won);
    fail('The Song changed before selecting this preview. Its exact notes and recording remain saved.', 'stale_plan_revision');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('The selected source preview changed before publication.');
  return confirmed(saved);
}

export async function readAudioPlanPartPerformance(songId, performanceId, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, requireUuid(songId, 'songId'))
      .input('performance', Sql.UniqueIdentifier, requireUuid(performanceId, 'performanceId'))
      .query(`SELECT p.PartPerformanceId,p.AudioAssetId,p.PlanRevisionId,p.PartId,p.SampleRateHz,p.SampleCount,p.Channels,
        p.ManifestJson,p.JobJson,CONVERT(varchar(64),p.ArtifactKey,2) AS ArtifactKey,r.DocumentJson
        FROM dbo.SongPartPerformances p JOIN dbo.PlanRevisions r ON r.PlanRevisionId=p.PlanRevisionId
        JOIN dbo.SongPlans sp ON sp.PlanId=r.PlanId AND sp.SongId=p.SongId WHERE p.SongId=@song AND p.PartPerformanceId=@performance AND p.Status='completed';`);
    const row = result.recordset[0];
    return row ? { id: row.PartPerformanceId, audioAssetId: row.AudioAssetId, revisionId: row.PlanRevisionId, partId: row.PartId,
      sampleRateHz: Number(row.SampleRateHz), sampleCount: Number(row.SampleCount), channels: Number(row.Channels),
      sourceRevision: { id: row.PlanRevisionId, document: JSON.parse(row.DocumentJson) },
      manifest: JSON.parse(row.ManifestJson), job: JSON.parse(row.JobJson), artifactKey: String(row.ArtifactKey).toLowerCase() } : null;
  });
}

/** A newly appended occurrence may add clock points after an earlier performance
 * without changing that performance. Recover the exact retained clock hash from
 * the current prefix, never infer preservation from matching outer endpoints.
 * Unrecoverable histories remain blocked rather than weakening clock identity. */
function retainedSourceTailClock(clock, clockSha256, scope) {
  if (hash(clock) === clockSha256) return clock;
  const endBeat = midiAdd(midiRational(scope.startBeat), midiRational(scope.durationBeats));
  const prefix = Object.fromEntries(['tempoMap', 'meterMap', 'grooveMap'].map(key => [key,
    clock[key].filter(point => midiCmp(midiRational(point.atBeat), endBeat) < 0)]));
  return hash(prefix) === clockSha256 ? prefix : null;
}

/** A physical release may overlap another occurrence's PCM only when both
 * score scopes are disjoint and the saved canonical lineage proves that all
 * overlap comes from the earlier recording's explicitly preserved release. */
function isAuthorizedSourceTailOverlap({ revision, songId, partId, scope, audioExtent, material, clip }) {
  if (clip.recordingProtection || !clip.source.performanceJobId) return false;
  const document = revision.document, candidates = (document.planAudio?.materialBindings ?? []).filter(item =>
    same(item.placement?.clipId, clip.id) && same(item.output?.performance?.id, clip.source.performanceJobId)
      && item.material?.partIds?.length === 1 && item.material.partIds[0] === partId);
  if (candidates.length !== 1) return false;
  const previous = candidates[0];
  try { validatePlanAudioMaterialBinding(previous); } catch { return false; }
  const output = previous.output, placement = previous.placement, oldScope = output?.performanceScope;
  if (!output || !oldScope || oldScope.partId !== partId || oldScope.sampleRateHz !== scope.sampleRateHz
    || oldScope.occurrenceId === scope.occurrenceId || !(oldScope.endFrame <= scope.startFrame || scope.endFrame <= oldScope.startFrame)
    || !same(clip.trackId, placement.trackId) || !same(clip.source.assetId, output.assetId) || clip.source.sha256 !== output.sha256
    || clip.source.sampleRateHz !== output.sampleRateHz || clip.playbackRate !== 1
    || clip.timelineStartFrame !== placement.startFrame || clip.source.startSample !== placement.startFrame
    || clip.source.endSample !== placement.endFrame || output.decodedSampleCount !== placement.endFrame)
    return false;
  const score = document.composition ?? document.musicalPlan;
  const clock = { tempoMap: score.tempoMap, meterMap: score.meterMap, grooveMap: score.grooveMap ?? [] };
  if (material?.clockSha256 !== hash(clock)
    || hash(previous.material.sourceTiming) !== hash(material.sourceTiming)) return false;
  let current;
  try {
    const retainedClock = retainedSourceTailClock(clock, previous.material.clockSha256, oldScope);
    if (!retainedClock) return false;
    current = songPerformanceSource({ songId, revision, partId, occurrenceId: oldScope.occurrenceId,
      materialId: document.composition ? null : previous.material.partialMaterialId });
    if (hash(current.performanceScope) !== hash(oldScope)) return false;
    if (retainedClock !== clock) {
      const endBeat = midiAdd(midiRational(oldScope.startBeat), midiRational(oldScope.durationBeats));
      const part = current.parts.find(item => item.partId === partId);
      if (!part || renderedFrame(retainedClock, oldScope.startBeat, scope.sampleRateHz) !== oldScope.startFrame
        || renderedFrame(retainedClock, endBeat, scope.sampleRateHz) !== oldScope.endFrame
        || part.events.some(entry => renderedFrame(retainedClock, entry.event.startBeat, scope.sampleRateHz) !== entry.startFrame
          || renderedFrame(retainedClock, midiAdd(midiRational(entry.event.startBeat), midiRational(entry.event.durationBeats)),
            scope.sampleRateHz) !== entry.endFrame)) return false;
    }
  } catch { return false; }
  const earlier = oldScope.endFrame <= scope.startFrame
    ? { scope: oldScope, extent: output.audioExtent, laterStart: scope.startFrame }
    : { scope, extent: audioExtent, laterStart: oldScope.startFrame };
  return earlier.extent?.endingPolicy === 'preserve_source_release_v1' && earlier.extent.tailFrames > 0
    && earlier.extent.scoreEndFrame === earlier.scope.endFrame && earlier.extent.outputEndFrame > earlier.laterStart;
}

function assertPerformancePlacementOverlap({ revision, songId, partId, scope, audioExtent = null, material, endFrame, trackId }) {
  const document = revision.document, arrangement = document.arrangement;
  if (!arrangement) return [];
  const track = arrangement.tracks.find(item => same(item.id, trackId));
  if (track && track.kind !== 'native_track') fail('This part’s canonical track no longer supports its exact performance placement.');
  const samePartPerformanceIds = new Set((document.planAudio?.materialBindings ?? [])
    .filter(item => item.material?.partIds?.includes(partId) && item.output?.performance?.id)
    .map(item => item.output.performance.id.toLowerCase()));
  const allowed = [];
  for (const clip of arrangement.clips) {
    const samePart = same(clip.trackId, trackId) || samePartPerformanceIds.has(clip.source.performanceJobId?.toLowerCase());
    const overlaps = clip.timelineStartFrame < endFrame
      && clip.timelineStartFrame + arrangementClipDurationFrames(clip, scope.sampleRateHz) > scope.startFrame;
    if (!samePart || !overlaps) continue;
    if (!isAuthorizedSourceTailOverlap({ revision, songId, partId, scope, audioExtent, material, clip }))
      fail('This part already has an overlapping recording. Only proven release tails between unchanged, disjoint written occurrences may overlap.');
    allowed.push(clip.id);
  }
  return allowed;
}

/** Replay the existing parser against retained canonical owner text. Material
 * bindings predate a duration receipt; source-release approval never relaxes an
 * explicit total/scoped duration maximum from that exact parent request. */
function assertSourceTailDurationIntent({ document, material, scope, audioExtent }) {
  const authority = document.audioPlan?.authority;
  if (!authority || !material || !same(authority.actionId, material.planId)
    || !document.audioPlan.plan.steps.some(step => step.id === material.stepId))
    fail('The preserved source release needs its exact retained parent timing request.');
  const intent = delegatedTimingIntent(authority.requestText, { kind: 'occurrence_parts' }, document.musicalPlan);
  const limit = intent.maximumDurationSeconds
    ?? (intent.durationProvenance === 'explicit_owner_seconds' ? intent.requestedDurationSeconds : null);
  if (limit === null) return;
  const frames = intent.durationScope === 'whole_song' ? audioExtent.outputEndFrame : audioExtent.outputEndFrame - scope.startFrame;
  if (frames > Math.floor(limit * scope.sampleRateHz))
    fail('The complete source release would exceed the explicit requested audio duration. Choose a different ending or duration without silently cutting or moving the written notes.', 'source_tail_duration_conflict');
}

/** Read-only admission check for a separately authorized source release. The
 * written scope and all existing recordings retain their exact boundaries. */
export function assertSourceTailPlacementEligibility({ revision, partId, occurrenceId, audioExtent,
  songId = revision?.document?.audioPlan?.authority?.songId }) {
  const document = revision?.document;
  songId = requireUuid(songId, 'songId');
  const material = document?.planAudio?.materialBindings?.find(item => item.material?.partIds?.[0] === partId
    && item.material.occurrenceIds?.[0] === occurrenceId)?.material;
  const source = songPerformanceSource({ songId, revision, partId, occurrenceId,
    materialId: document.composition ? null : material?.partialMaterialId ?? null });
  const scope = source.performanceScope;
  validatePerformanceAudioExtent({ audioExtent, endingPolicy: audioExtent?.endingPolicy,
    sourceRoot: source.root, performanceScope: scope, profileId: audioExtent?.profileId,
    profileSha256: audioExtent?.profileSha256, definitionSha256: audioExtent?.definitionSha256 });
  if (!audioExtent || audioExtent.endingPolicy !== 'preserve_source_release_v1') fail('A source tail needs its explicit bounded ending policy.');
  assertSourceTailDurationIntent({ document, material, scope, audioExtent });
  const startFrame = scope.startFrame, endFrame = audioExtent.outputEndFrame, sampleRateHz = scope.sampleRateHz;
  const trackId = stableUuid(`audio-plan-part-track:${songId}:${partId}`), arrangement = document.arrangement;
  if (endFrame > sampleRateHz * 1800) fail('This source tail exceeds the complete arrangement renderer’s supported endpoint.');
  if (arrangement) {
    validateArrangementDocument(arrangement);
    if (arrangement.renderSampleRateHz !== sampleRateHz) fail('Exact placement requires the saved arrangement and performer sample rates to match.');
    const track = arrangement.tracks.find(item => same(item.id, trackId));
    assertPerformancePlacementOverlap({ revision, songId, partId, scope, audioExtent, material, endFrame, trackId });
    const overlap = clip => clip.timelineStartFrame < endFrame
      && clip.timelineStartFrame + arrangementClipDurationFrames(clip, sampleRateHz) > startFrame;
    const soloMode = arrangement.tracks.some(item => item.solo);
    const candidateAudible = !track?.muted && (!soloMode || track?.solo === true);
    if (candidateAudible && arrangement.clips.some(clip => clip.recordingProtection === 'exact_master_pcm' && overlap(clip)))
      fail('This source release would overlap an exactly protected master recording. Preserve that recording or explicitly change its protection first.', 'arrangement_recording_protection_conflict');
  }
  return { startFrame, scoreEndFrame: scope.endFrame, endFrame, sampleRateHz, trackId };
}

function assertPerformanceEndingBinding(recorded) {
  if (!recorded.manifest.audioExtent || !recorded.manifest.reviewPreview) return;
  const authorization = validateSourcePerformanceEndingAuthorization(recorded.manifest.endingAuthorization);
  const root = recorded.manifest.sourceRoot;
  const original = recorded.sourceRevision?.document?.planAudio?.materialBindings?.find(item => same(item.id, authorization.materialBindingId));
  if (!same(authorization.baseRevisionId, root.revisionId) || authorization.sourceDocumentSha256 !== root.documentSha256
    || !original || original.bindingSha256 !== authorization.materialBindingSha256
    || !same(original.material.planId, authorization.actionId) || original.material.stepId !== authorization.stepId)
    fail('The source ending must retain its exact authorized Song root and saved written material.');
}

function compileAudioPlanPerformancePlacement({ revision, songId, binding, output, recorded, reviewSelection = false }) {
  if (!recorded || !same(recorded.id, output.performance?.id) || !same(recorded.audioAssetId, output.assetId)
    || !same(recorded.revisionId, output.performance.planRevisionId) || recorded.partId !== binding.performance.binding.partId
    || recorded.sampleRateHz !== output.sampleRateHz || recorded.sampleCount !== output.decodedSampleCount
    || recorded.channels !== output.channels || recorded.artifactKey !== output.performance.artifactKey
    || recorded.manifest.jobSha256 !== hash(recorded.job) || recorded.manifest.commandsSha256 !== output.performance.commandsSha256
    || recorded.job.schedule.commandsSha256 !== output.performance.commandsSha256
    || hash(recorded.manifest.sourceSampleProfile) !== hash(binding.sourceProfile)
    || hash(recorded.manifest.performanceScope) !== hash(output.performanceScope)
    || hash(recorded.manifest.audioExtent ?? null) !== hash(output.audioExtent ?? null)
    || recorded.manifest.sourceRoot.documentSha256 !== hash(recorded.sourceRevision?.document)) fail('Placement needs this exact current saved part performance.');
  const outputEndFrame = validatePreparedPerformanceAudioExtent({ manifest: recorded.manifest, job: recorded.job });
  if (outputEndFrame !== output.decodedSampleCount) fail('The completed recording differs from its exact authorized PCM extent.');
  assertPerformanceEndingBinding(recorded);
  if (output.audioExtent) assertSourceTailPlacementEligibility({ revision, songId,
    partId: binding.material.partIds[0], occurrenceId: binding.material.occurrenceIds[0], audioExtent: output.audioExtent });
  const requestedMaterial = { partId: binding.material.partIds[0], materialId: binding.material.partialMaterialId,
    occurrenceId: binding.material.occurrenceIds[0] };
  const historical = songPerformanceSource({ songId, revision: recorded.sourceRevision, ...requestedMaterial });
  const source = songPerformanceSource({ songId, revision, ...requestedMaterial }), part = source.parts.find(part => part.partId === recorded.partId);
  if (reviewSelection && part) {
    if (!binding.reviewSelection || !binding.reviewPreview?.originBindingId) fail('A review placement needs its exact retained explicit choice.');
    part.binding = structuredClone(binding.performance.binding);
  }
  if (!part || !samePerformanceRoot(historical.root, recorded.manifest.sourceRoot)
    || !matchesMaterialPerformanceScope(historical, recorded.manifest, binding)
    || !matchesMaterialPerformanceScope(source, recorded.manifest, binding)
    || source.root.compositionSha256 !== historical.root.compositionSha256
    || (source.root.scopedMaterialSha256 ?? null) !== (historical.root.scopedMaterialSha256 ?? null) || source.root.songEndFrame !== output.performanceScope.endFrame
    || hash(part.binding) !== hash(binding.performance.binding)) fail('The current part, clock or chosen instrument differs from this completed performance.');
  const occurrenceId = binding.material.occurrenceIds[0], clock = revision.document.composition ?? revision.document.musicalPlan;
  const occurrence = clock?.occurrences.find(item => item.id === occurrenceId);
  if (!occurrence) fail('The requested musical passage is unavailable for exact placement.');
  const startFrame = renderedFrame(clock, occurrence.startBeat, output.sampleRateHz);
  const scoreEndFrame = renderedFrame(clock, midiAdd(midiRational(occurrence.startBeat), midiRational(occurrence.durationBeats)), output.sampleRateHz);
  const endFrame = outputEndFrame;
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(scoreEndFrame) || startFrame < 0 || scoreEndFrame <= startFrame
    || scoreEndFrame !== output.performanceScope.endFrame || startFrame !== output.performanceScope.startFrame
    || scoreEndFrame > endFrame) fail('The exact requested passage exceeds the saved performance.');
  const selected = part.events.filter(entry => entry.event.occurrenceId === occurrenceId && entry.event.kind !== 'rest');
  const selectedIds = new Set(selected.map(entry => entry.event.id));
  if (!selected.length) fail('The written part has no sounding material in this passage.');
  const timing = recorded.manifest.sourceTiming;
  if (timing && (timing.occurrenceId !== occurrenceId || timing.authoredPartSha256 !== part.dryScoreSha256
    || timing.scopeStartFrame !== startFrame || timing.scopeEndFrame !== scoreEndFrame)) fail('The exact mapped source-clock scope changed.');
  if (!timing && partPerformanceCacheKey(part, part.binding) !== recorded.manifest.drySourceKey) fail('The completed sound differs from this exact authored part.');
  const schedule = recorded.job.schedule, commands = schedule.lanes.flatMap(lane => lane.events);
  const scopeCommands = commands.filter(command => command.sourceEventIds?.some(id => selectedIds.has(id)));
  if (!scopeCommands.length || scopeCommands.some(command => !command.sourceEventIds.every(id => selectedIds.has(id))
    || command.frame < startFrame || command.frame > scoreEndFrame)) fail('A tied or mapped event crosses the requested passage; no recording was cut.');
  const c = binding.sourceProfile.constraints, sample = binding.sourceProfile.sample;
  for (const lane of schedule.lanes) for (const command of lane.events.filter(command => command.type === 'note_on')) {
    // Source PCM and rendered commands have distinct frame domains. Preserve
    // the saved sample bytes while bounding their resampled audible tail.
    const naturalFrames = Math.ceil(sample.sampleCount * output.sampleRateHz / sample.sampleRateHz
      / (c.kind === 'one_shot' ? 1 : 2 ** ((command.canonicalMidi - c.rootMidi + c.tuneCents / 100) / 12)));
    const release = lane.events.find(item => item.type === 'note_off' && item.eventId === command.eventId);
    const soundingEnd = c.kind === 'one_shot' ? command.frame + naturalFrames
      : Math.min(command.frame + naturalFrames, (release?.frame ?? scoreEndFrame) + Math.ceil(output.sampleRateHz * (c.releaseSeconds ?? 0.005)));
    const inScope = command.sourceEventIds.some(id => selectedIds.has(id));
    if (inScope && soundingEnd > endFrame) fail('The source sound extends beyond this recording’s authorized PCM extent. Its full recording is saved; placement cannot silently cut it.');
    if (!inScope && command.frame < endFrame && soundingEnd > startFrame) fail('A neighboring note or hit tail crosses this passage. Keep the full recording; no prior part was doubled or cut.');
  }
  // Commands outside this authored occurrence must not bleed into its slice.
  const unselected = part.events.filter(entry => entry.event.kind !== 'rest' && !selectedIds.has(entry.event.id));
  if (unselected.some(entry => entry.startFrame < endFrame && entry.endFrame > startFrame)) fail('Other written material overlaps this requested slice; preserve it rather than doubling or cutting the recording.');
  const document = structuredClone(revision.document), trackId = stableUuid(`audio-plan-part-track:${requireUuid(songId, 'songId')}:${part.partId}`);
  const clipId = stableUuid(`audio-plan-part-clip:${requireUuid(songId, 'songId')}:${requireUuid(recorded.id, 'performanceId')}:${occurrenceId}`);
  const arrangement = document.arrangement ?? { schemaVersion: 1, id: stableUuid(`performance-arrangement:${requireUuid(songId, 'songId')}`),
    renderSampleRateHz: output.sampleRateHz, tracks: [], clips: [] };
  if (arrangement.renderSampleRateHz !== output.sampleRateHz) fail('Exact placement requires the saved arrangement and performer sample rates to match.');
  arrangement.grid = arrangementGridFromComposition({ ...clock, schemaVersion: 3 }, requireUuid(revision.id, 'revision.id'));
  if (arrangement.clips.some(clip => same(clip.id, clipId))) fail('This performance placement already exists; recover its checkpoint without duplicating it.');
  const track = arrangement.tracks.find(track => same(track.id, trackId));
  assertPerformancePlacementOverlap({ revision, songId, partId: part.partId, scope: output.performanceScope,
    audioExtent: output.audioExtent ?? null, material: binding.material, endFrame, trackId });
  if (!track) arrangement.tracks.push({ id: trackId, name: part.part.name, kind: 'native_track', role: part.part.role ?? null,
    muted: false, solo: false, gainDb: 0, pan: 0, locks: [] });
  arrangement.clips.push({ id: clipId, trackId, source: { assetId: output.assetId, sha256: output.sha256,
    sampleRateHz: output.sampleRateHz, startSample: startFrame, endSample: endFrame, performanceJobId: recorded.id },
    timelineStartFrame: startFrame, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] });
  document.arrangement = validateArrangementDocument(arrangement);
  const body = { version: 'audio-plan-part-placement-v1', clipId, trackId, performanceId: output.performance.id,
    sourceRevisionId: requireUuid(revision.id, 'revision.id'), sourceDocumentSha256: hash(revision.document), occurrenceId, partId: part.partId,
    startFrame, endFrame, ...(output.audioExtent ? { scoreEndFrame, audioExtentSha256: output.audioExtent.extentSha256 } : {}),
    sampleRateHz: output.sampleRateHz, commandsSha256: schedule.commandsSha256,
    scopeEventsSha256: hash(selected.map(entry => entry.event)), originalRecordingsUnchanged: true,
    musicalTimingVerified: false, acousticAttackAlignmentVerified: false };
  return { document, placement: { ...body, placementSha256: hash(body) } };
}

/** A checkpoint changes only the typed Plan's state and optional existing pure
 * arrangement commands. Save before dispatching a dependent child; a stale root
 * keeps all candidate assets without silently rebasing or replaying a provider. */
export async function publishAudioPlanCheckpoint({ action, admission, plan, expectedRevision, stepUpdate = null, previousTransition = null, sourceUseResolution=null }, overrides = {}) {
  const deps = { appendSongPlanRevision: lazy('appendSongPlanRevision'), getSongPlanPublication: lazy('getSongPlanPublication'), readAudioPlanPartPerformance, ...overrides };
  action = structuredClone(action); admission = structuredClone(admission); expectedRevision = structuredClone(expectedRevision);
  stepUpdate = stepUpdate ? structuredClone(stepUpdate) : null;
  const authority = validateAudioPlanAuthority(admission.authority), baseRevisionId = requireUuid(expectedRevision?.id, 'expectedRevision.id');
  if (!same(action.id, authority.actionId) || !same(action.songId, authority.songId)) fail('The checkpoint must belong to this original owner request.');
  const before = expectedRevision.document, beforeHash = hash(before);
  let acceptance = null, performancePlacement = null;
  if (stepUpdate?.keepPublication) {
    const saved = await deps.getSongPlanPublication({ songId: authority.songId, publication: stepUpdate.keepPublication });
    const existingOutput = before.audioPlan?.stepStates.find(state => state.stepId === stepUpdate.stepId)?.output;
    acceptance = verifyKeep(saved, existingOutput, previousTransition);
    if (!same(saved.publishedRevision.id, baseRevisionId) || hash(saved.publishedRevision.document) !== beforeHash) fail('The expected revision is not the exact Keep publication.');
  } else if (previousTransition) {
    if (!same(previousTransition.actionId, action.id) || previousTransition.authoritySha256 !== authority.authoritySha256
        || !same(previousTransition.publishedRevisionId, baseRevisionId) || previousTransition.publishedDocumentSha256 !== beforeHash) fail('The Song changed outside this saved checkpoint chain.', 'stale_plan_revision');
  } else if (!same(baseRevisionId, authority.baseRevisionId) || beforeHash !== authority.baseDocumentSha256) {
    fail('The first Plan checkpoint must use its exact admitted Song revision.', 'stale_plan_revision');
  }
  const { validateSongPlanDocument } = await import('./song-plan.mjs');
  const document = structuredClone(before);
  if (!previousTransition) {
    if (stepUpdate) fail('Save the exact typed Plan before attaching its first output.');
    document.audioPlan = createPlanAudioState({ action, admission, plan, sourceUseResolution });
  } else {
    const state = validatePlanAudioSteps(document.audioPlan);
    if (!same(state.planId, action.id) || hash(state.authority) !== hash(authority) || state.planSha256 !== hash(plan)) fail('The saved active Plan differs from this admitted workflow.');
    if (!stepUpdate || !['draft_saved', 'kept'].includes(stepUpdate.status)) fail('A continuation must identify one saved step update.');
    const index = state.stepStates.findIndex(item => item.stepId === stepUpdate.stepId);
    if (index < 0) fail('The step is not in the saved Plan.');
    const prior = state.stepStates[index], intent = state.plan.steps[index];
    if (prior.status === 'kept') fail('A kept step is immutable; start an explicit new revision request.');
    const output = stepUpdate.output ? bindAudioPlanOutput(stepUpdate.output) : prior.output;
    if (prior.output && hash(prior.output) !== hash(output)) fail('A saved step output cannot be replaced implicitly.');
    let arrangementResult = prior.arrangementResult;
    if (stepUpdate.arrangementOperations) {
      if (intent.operation.kind !== 'arrange_recording' || prior.status !== 'planned') fail('Only the planned arrangement step may apply these commands.');
      const replay = replayArrangement(state, stepUpdate.stepId, expectedRevision, stepUpdate.arrangementInput);
      if (hash(replay.operations) !== hash(stepUpdate.arrangementOperations)) fail('Arrangement commands differ from the exact saved step and source.');
      document.arrangement = replay.document.arrangement;
      arrangementResult = { operationsSha256: hash(replay.operations), arrangementSha256: hash(document.arrangement), outputBinding: replay.outputBinding };
      supersedeAppliedProduction(before, document, { baseRevisionId });
    }
    if (stepUpdate.status === 'kept') {
      const permission = stepUpdate.keepAuthorization;
      if (!permission || !permission.noticeId || !same(permission.planId, action.id) || permission.stepId !== stepUpdate.stepId
          || !same(permission.baseRevisionId, previousTransition.publishedRevisionId)
          || permission.sourceDocumentSha256 !== previousTransition.publishedDocumentSha256
          || permission.outputSha256 !== hash(prior.output) || typeof permission.ownerKey !== 'string' || !permission.ownerKey.trim()) fail('Keep needs the exact retained authenticated owner decision.');
      requireUuid(permission.noticeId, 'keep.noticeId');
      if (output?.sourceKind === 'performed_audio') {
        const binding = document.planAudio?.materialBindings?.find(item => same(item.id, prior.materialResult?.bindingId));
        const placement = binding?.placement, clip = document.arrangement?.clips.find(item => same(item.id, placement?.clipId));
        if (acceptance || !prior.selection || !placement || !clip || binding.bindingSha256 !== prior.materialResult.bindingSha256
          || !same(clip.trackId, placement.trackId) || !same(clip.source.assetId, output.assetId) || clip.source.sha256 !== output.sha256
          || !same(clip.source.performanceJobId, output.performance.id) || clip.source.startSample !== placement.startFrame
          || clip.source.endSample !== placement.endFrame || clip.timelineStartFrame !== placement.startFrame
          || clip.source.sampleRateHz !== placement.sampleRateHz || clip.playbackRate !== 1) fail('Select and place this exact saved performance before Keep; its clip is not duplicated.');
        if (!clip.locks.includes('source')) clip.locks.push('source');
        const planScope = bindPlanAuditionScope(document, binding.material.occurrenceIds[0]);
        linkKeptPlanAudition(document, { id: output.childActionId, baseRevisionId, planScope }, clip);
        acceptance = { kind: 'protected_performance', revisionId: baseRevisionId, clipId: clip.id, actionId: action.id,
          originalChildActionId: output.childActionId, assetId: output.assetId, sha256: output.sha256,
          placementSha256: placement.placementSha256 };
      }
      if (output?.sourceKind === 'arrangement_mix') {
        if (acceptance || hash(document.arrangement ?? null) !== output.render.arrangementSha256) fail('Keep this exact rendered arrangement without overlaying its mix on itself.');
        acceptance = { kind: 'arrangement_mix', actionId: action.id, originalChildActionId: output.childActionId,
          assetId: output.assetId, sha256: output.sha256, arrangementSha256: output.render.arrangementSha256 };
      }
      if (!acceptance) fail('A kept recording requires its verified explicit Keep publication.');
      acceptance.noticeId = permission.noticeId;
    }
    if (stepUpdate.status !== 'kept' && acceptance) fail('A Keep publication must be represented as kept.');
    state.stepStates[index] = { stepId: prior.stepId, status: stepUpdate.status, output,
      selection: stepUpdate.selection ?? prior.selection, acceptance,
      ...(arrangementResult ? { arrangementResult } : {}),
      ...(prior.materialResult ? { materialResult: prior.materialResult } : {}),
      ...(prior.reinterpretationResult ? { reinterpretationResult: structuredClone(prior.reinterpretationResult) } : {}),
      ...(prior.soundSourceSelection ? { soundSourceSelection: structuredClone(prior.soundSourceSelection) } : {}),
      ...(prior.soundSourceSelectionHistory ? { soundSourceSelectionHistory: structuredClone(prior.soundSourceSelectionHistory) } : {}),
      ...(prior.sourceReviewSelection ? { sourceReviewSelection: structuredClone(prior.sourceReviewSelection) } : {}) };
    if (prior.materialResult && output) {
      const binding = document.planAudio?.materialBindings?.find(item => same(item.id, prior.materialResult.bindingId));
      if (!binding || binding.bindingSha256 !== prior.materialResult.bindingSha256) fail('The saved part/source relationship is unavailable.');
      if (binding.reviewPreview && !binding.reviewSelection) fail('An unselected source review preview cannot complete a Plan step; explicitly select its saved output first.');
      if (binding.output && hash(binding.output) !== hash(output)) fail('The saved performance for this material cannot be replaced implicitly.');
      binding.output = structuredClone(output);
      if (output.sourceKind === 'performed_audio' && (stepUpdate.selection ?? prior.selection) && !binding.placement) {
        const recorded = await deps.readAudioPlanPartPerformance(authority.songId, output.performance.id);
        const placed = compileAudioPlanPerformancePlacement({ revision: expectedRevision, songId: authority.songId, binding, output, recorded });
        document.arrangement = placed.document.arrangement;
        binding.placement = placed.placement;
        performancePlacement = { bindingId: binding.id, recorded };
        supersedeAppliedProduction(before, document, { baseRevisionId });
      }
      validatePlanAudioMaterialBinding(binding);
    }
    document.audioPlan = validatePlanAudioSteps(state);
  }
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  validateSongPlanDocument(document); assertSongRevisionPreservation(before, document, { allowMusicalMaterialChange: true });
  const documentSha256 = hash(document), checkpointHash = hash({ authoritySha256: authority.authoritySha256,
    previousRevisionId: baseRevisionId, previousDocumentSha256: beforeHash, documentSha256, stepId: stepUpdate?.stepId ?? null });
  const publication = createSongPlanPublication({ songId: authority.songId, operationId: action.id, baseRevisionId,
    candidateManifestHash: checkpointHash, purpose: 'audio_plan_checkpoint' });
  const confirmed = saved => {
    if (!saved?.publishedRevision?.id || saved.publication?.publicationId !== publication.publicationId
        || saved.publication.status !== 'saved' || hash(saved.publishedRevision.document) !== documentSha256) fail('The Plan checkpoint publication is not confirmed.', 'audio_plan_checkpoint_unconfirmed');
    return { plan: saved, publishedRevisionId: saved.publishedRevision.id, publication: saved.publication,
      transition: { version: 'audio-plan-checkpoint-v1', actionId: action.id, planId: action.id, authoritySha256: authority.authoritySha256,
        previousRevisionId: baseRevisionId, previousDocumentSha256: beforeHash, publishedRevisionId: saved.publishedRevision.id,
        publishedDocumentSha256: documentSha256, publicationId: publication.publicationId,
        clipIds: (document.arrangement?.clips ?? []).map(clip => clip.id), ...(stepUpdate ? { stepId: stepUpdate.stepId } : {}) },
      currentMatchesCheckpoint: same(saved.currentRevision?.id, saved.publishedRevision.id) && hash(saved.currentRevision?.document) === documentSha256 };
  };
  const recovered = await deps.getSongPlanPublication({ songId: authority.songId, publication });
  if (recovered) return confirmed(recovered);
  const saved = await deps.appendSongPlanRevision({ songId: authority.songId, baseRevisionId, document, origin: 'user_edit', restoreFromRevisionId: null,
    summary: stepUpdate ? `Saved audio Plan step: ${document.audioPlan.plan.steps.find(step => step.id === stepUpdate.stepId).label}` : `Saved audio Plan: ${document.audioPlan.plan.title}` },
  { publication, audioPlanCheckpoint: { authoritySha256: authority.authoritySha256, beforeDocumentSha256: beforeHash,
    documentSha256, stepId: stepUpdate?.stepId ?? null, keepAuthorization: stepUpdate?.keepAuthorization ?? null,
    arrangementInput: stepUpdate?.arrangementInput ?? null, performancePlacement } });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId: authority.songId, publication }); if (won) return confirmed(won);
    fail('The Song changed before this checkpoint. Saved audio remains available; nothing was rebased or regenerated.', 'stale_plan_revision');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('A saved source identity or range changed before publication.');
  return confirmed(saved);
}

export async function assertMusicalSourceInTransaction({ tx, Sql, songId, source }) {
  const rows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, source.assetId)
    .query(`SELECT a.AssetId,CONVERT(varchar(64),a.Sha256,2) AS Sha256,a.ByteCount,a.Channels,a.ContentType,a.MetadataJson,
      s.Role,s.SampleCount,s.DecodeSampleRateHz FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song
      JOIN dbo.SongAudioAssets s WITH(UPDLOCK,HOLDLOCK) ON s.AssetId=a.AssetId AND s.SongId=@song WHERE a.AssetId=@asset;`);
  const asset = rows.recordset[0];
  if (!asset || !String(asset.ContentType).startsWith('audio/') || String(asset.Sha256).toLowerCase() !== source.sha256
    || Number(asset.DecodeSampleRateHz) !== source.sampleRateHz || source.startSample < 0 || source.endSample > Number(asset.SampleCount)
    || source.endSample <= source.startSample || source.sampleCount !== undefined && source.sampleCount !== Number(asset.SampleCount)
    || source.channels !== undefined && source.channels !== Number(asset.Channels)
    || source.byteCount !== undefined && source.byteCount !== Number(asset.ByteCount)) fail('A musical or performer source changed before its canonical checkpoint.');
  if (source.regionId) {
    const rows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('region', Sql.UniqueIdentifier, source.regionId)
      .query('SELECT SourceAssetId,StartSample,EndSample,SampleRateHz FROM dbo.AudioRegions WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
    const region = rows.recordset[0];
    if (!region || !same(region.SourceAssetId, source.assetId) || Number(region.StartSample) !== source.startSample
      || Number(region.EndSample) !== source.endSample || Number(region.SampleRateHz) !== source.sampleRateHz) fail('The selected musical/source-instrument region changed.');
  }
  if (source.takeId) {
    const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('take', Sql.UniqueIdentifier, source.takeId)
      .input('asset', Sql.UniqueIdentifier, source.assetId).input('generation', Sql.UniqueIdentifier, source.generationId ?? null).query(`SELECT t.TakeId FROM dbo.Takes t WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.Generations g WITH(UPDLOCK,HOLDLOCK) ON g.GenerationId=t.GenerationId
        WHERE t.SongId=@song AND g.SongId=@song AND t.TakeId=@take AND t.AudioAssetId=@asset AND g.Status='succeeded' AND (@generation IS NULL OR g.GenerationId=@generation) AND (@nativeReceipt IS NULL OR t.ReceiptAssetId=@nativeReceipt);`);
    if (!result.recordset.length) fail('The chosen sound lost its exact saved Take lineage.');
  }
  if (source.performanceJobId) {
    const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('performance', Sql.UniqueIdentifier, source.performanceJobId)
      .input('asset', Sql.UniqueIdentifier, source.assetId).query(`SELECT PartPerformanceId FROM dbo.SongPartPerformances WITH(UPDLOCK,HOLDLOCK)
        WHERE SongId=@song AND PartPerformanceId=@performance AND AudioAssetId=@asset AND Status='completed';`);
    if (!result.recordset.length) fail('The chosen sound lost its exact completed performance lineage.');
  }
}

/** Receipt additions and explicit reselections replay under the locked Song
 * root. Prior choices remain unchanged in append-only per-step history. */
async function assertAudioPlanSoundSelectionInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint }) {
  const before = currentPlan.currentRevision.document.audioPlan, after = document.audioPlan;
  const samePlan = same(before?.planId, after?.planId), added = [];
  if (samePlan) for (const prior of before.stepStates) {
    const next = after.stepStates.find(item => item.stepId === prior.stepId);
    const priorHistory = prior.soundSourceSelectionHistory ?? [], nextHistory = next?.soundSourceSelectionHistory ?? [];
    if (hash(nextHistory.slice(0, priorHistory.length)) !== hash(priorHistory)) fail('Preserve every prior sound choice in its exact append-only order.');
    if (!prior.soundSourceSelection) {
      if (nextHistory.length) fail('Historical sound choices cannot be invented without a previous current selection.');
      continue;
    }
    if (!next?.soundSourceSelection) fail('A selected performer sound cannot disappear from its exact Plan step.');
    if (hash(next.soundSourceSelection) === hash(prior.soundSourceSelection)) {
      if (hash(nextHistory) !== hash(priorHistory)) fail('Sound history changes only when an explicit new sound choice is published.');
    } else if (hash(nextHistory) !== hash([...priorHistory, prior.soundSourceSelection])) fail('A replacement must append the unchanged prior sound choice to its history.');
  }
  for (const next of after?.stepStates ?? []) {
    const prior = samePlan ? before.stepStates.find(item => item.stepId === next.stepId) : null;
    if (next.soundSourceSelection && hash(next.soundSourceSelection) !== hash(prior?.soundSourceSelection ?? null)) added.push(next);
  }
  if (!added.length) {
    if (checkpoint?.soundSelectionPublication) fail('Sound selection requires its exact new pending-step bindings.');
    return;
  }
  const input = checkpoint?.soundSelectionPublication;
  if (!input || checkpoint.beforeDocumentSha256 !== hash(currentPlan.currentRevision.document)
    || checkpoint.documentSha256 !== hash(document) || !same(input.expectedRevision?.id, currentPlan.currentRevision.id)
    || hash(input.expectedRevision.document) !== hash(currentPlan.currentRevision.document)) fail('Sound selection requires its exact server-owned checkpoint.');
  const replay = compileAudioPlanSoundSelection({ ...input, expectedRevision: currentPlan.currentRevision });
  const { selection, authority } = replay;
  if (!same(authority.songId, songId) || hash(replay.document) !== hash(document)
    || hash(added.map(step => step.stepId)) !== hash(selection.scopeStepIds)) fail('The selected sound differs from exact replay under the current Song root.');
  const { noticeId, ...expected } = selection.authorization;
  const notices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('notice', Sql.UniqueIdentifier, noticeId)
    .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@notice;');
  const notice = notices.recordset[0], context = notice?.ContextJson ? JSON.parse(notice.ContextJson) : null;
  if (notice?.Role !== 'assistant' || notice.Kind !== 'notice' || !same(notice.ThreadId, authority.threadId)
    || !same(context?.requestMessageId, authority.requestMessageId) || hash(context?.audioPlanSoundSelection ?? null) !== hash(expected)) fail('The generated sound choice has no matching retained authenticated owner notice.');
  const output = selection.candidateOutput;
  await assertMusicalSourceInTransaction({ tx, Sql, songId,
    source: { ...selection.candidateSource, channels: output.channels, byteCount: output.byteCount } });
  const assets = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, output.assetId)
    .query(`SELECT a.MetadataJson,s.Role FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song
      JOIN dbo.SongAudioAssets s WITH(UPDLOCK,HOLDLOCK) ON s.AssetId=a.AssetId AND s.SongId=@song WHERE a.AssetId=@asset;`);
  const asset = assets.recordset[0], metadata = asset?.MetadataJson ? JSON.parse(asset.MetadataJson) : null;
  if (!asset || metadata?.role !== 'generated_audio' || metadata.estimated === true || asset.Role === 'estimated_stem') fail('The sound candidate must retain its actual generated audio category.');
  for (const takeId of output.takeIds) {
    const takes = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, output.assetId)
      .input('take', Sql.UniqueIdentifier, takeId).input('generation', Sql.UniqueIdentifier, selection.candidateGenerationId)
      .input('key', Sql.NVarChar(200), `conversation-audio:${requireUuid(output.childActionId, 'childActionId')}`)
      .query(`SELECT t.TakeId FROM dbo.Takes t WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.Generations g WITH(UPDLOCK,HOLDLOCK) ON g.GenerationId=t.GenerationId
        WHERE t.SongId=@song AND g.SongId=@song AND t.TakeId=@take AND t.AudioAssetId=@asset
          AND g.GenerationId=@generation AND g.IdempotencyKey=@key AND g.Status='succeeded';`);
    if (!takes.recordset.length) fail('The selected candidate needs its exact completed same-Song child generation and saved Take.');
  }
}

async function assertReviewPreviewNotice({ tx, Sql, songId, authority, reviewAuthority }) {
  reviewAuthority = validateSourceReviewPreviewAuthority(reviewAuthority);
  const noticeId = stableUuid(`audio-plan-source-preview-authority:${reviewAuthority.authoritySha256}`);
  const notices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('notice', Sql.UniqueIdentifier, noticeId)
    .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@notice;');
  const notice = notices.recordset[0], context = notice?.ContextJson ? JSON.parse(notice.ContextJson) : null;
  if (notice?.Role !== 'assistant' || notice.Kind !== 'notice' || !same(notice.ThreadId, authority.threadId)
    || !same(context?.requestMessageId, authority.requestMessageId) || hash(context?.audioPlanSourcePreview ?? null) !== hash(reviewAuthority))
    fail('The source review has no matching retained authenticated owner preview request.');
  const roots = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, reviewAuthority.baseRevisionId)
    .query('SELECT r.DocumentJson FROM dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongPlans p WITH(UPDLOCK,HOLDLOCK) ON p.PlanId=r.PlanId WHERE p.SongId=@song AND r.PlanRevisionId=@revision;');
  if (!roots.recordset[0] || hash(JSON.parse(roots.recordset[0].DocumentJson)) !== reviewAuthority.sourceDocumentSha256)
    fail('The source preview request lost its exact saved Song root.');
}

async function assertSourceEndingNotice({ tx, Sql, songId, authority, manifest }) {
  if (!manifest.audioExtent || !manifest.reviewPreview) return;
  const authorization = validateSourcePerformanceEndingAuthorization(manifest.endingAuthorization);
  if (!same(authorization.actionId, authority.actionId)) fail('The release authorization belongs to a different parent request.');
  const noticeId = stableUuid(`audio-plan-source-preview-ending:${authorization.authoritySha256}`);
  const notices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('notice', Sql.UniqueIdentifier, noticeId)
    .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@notice;');
  const notice = notices.recordset[0], context = notice?.ContextJson ? JSON.parse(notice.ContextJson) : null;
  if (notice?.Role !== 'assistant' || notice.Kind !== 'notice' || !same(notice.ThreadId, authority.threadId)
    || !same(context?.requestMessageId, authority.requestMessageId)
    || hash(context?.audioPlanSourcePreviewEnding ?? null) !== hash(authorization))
    fail('The source release has no exact retained authenticated owner authorization.');
}

/** Review grants are not a general exemption for touched steps. Only one
 * replayed selection may introduce them, and later writers retain them exactly. */
async function assertAudioPlanReviewSelectionInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint }) {
  const before = currentPlan.currentRevision.document.audioPlan, after = document.audioPlan;
  const samePlan = same(before?.planId, after?.planId), added = [];
  if (samePlan) for (const prior of before.stepStates) {
    if (prior.sourceReviewSelection && hash(prior.sourceReviewSelection) !== hash(after.stepStates.find(item => item.stepId === prior.stepId)?.sourceReviewSelection ?? null))
      fail('Retain the exact selected review source and its bounded scope.');
  }
  for (const next of after?.stepStates ?? []) {
    const prior = samePlan ? before.stepStates.find(item => item.stepId === next.stepId) : null;
    if (next.sourceReviewSelection && !prior?.sourceReviewSelection) added.push(next);
  }
  if (!added.length) {
    if (checkpoint?.reviewSelectionPublication) fail('Review selection requires its exact new canonical grant.');
    return;
  }
  const input = checkpoint?.reviewSelectionPublication;
  if (!input || checkpoint.beforeDocumentSha256 !== hash(currentPlan.currentRevision.document)
    || checkpoint.documentSha256 !== hash(document) || !same(input.expectedRevision?.id, currentPlan.currentRevision.id)
    || hash(input.expectedRevision.document) !== hash(currentPlan.currentRevision.document)) fail('Review selection requires its exact server-owned Song checkpoint.');
  const replay = compileAudioPlanReviewSelection({ ...input, expectedRevision: currentPlan.currentRevision });
  if (!same(replay.authority.songId, songId) || hash(replay.document) !== hash(document)
    || hash(added.map(item => item.stepId)) !== hash(replay.explicitChoice.scopeStepIds)) fail('The review choice differs from replay under the current locked root.');
  await assertReviewPreviewNotice({ tx, Sql, songId, authority: replay.authority, reviewAuthority: replay.reviewAuthority });
  const choice = replay.explicitChoice, noticeId = stableUuid(`audio-plan-source-preview-choice:${choice.choiceSha256}`);
  const notices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('notice', Sql.UniqueIdentifier, noticeId)
    .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@notice;');
  const notice = notices.recordset[0], context = notice?.ContextJson ? JSON.parse(notice.ContextJson) : null;
  if (notice?.Role !== 'assistant' || notice.Kind !== 'notice' || !same(notice.ThreadId, replay.authority.threadId)
    || !same(context?.requestMessageId, replay.authority.requestMessageId)
    || hash(context?.audioPlanSourcePreviewChoice ?? null) !== hash(choice)) fail('The preview selection has no exact retained authenticated owner choice.');
}

/** Runs for every root write, including writes that do not alter audioPlan.
 * Old musical relationships cannot disappear when a new active Plan starts. */
async function assertAudioPlanMusicalBindingsInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint }) {
  const before = currentPlan.currentRevision.document.planAudio?.materialBindings ?? [];
  const after = document.planAudio?.materialBindings ?? [];
  if (hash(before) === hash(after)) {
    if (checkpoint?.musicalPublication || checkpoint?.reviewSelectionPublication) fail('A musical publication requires its exact new persistent relationship.');
    return;
  }
  if (!checkpoint || checkpoint.beforeDocumentSha256 !== hash(currentPlan.currentRevision.document)
    || checkpoint.documentSha256 !== hash(document)) fail('Musical lineage changes require the exact server-owned Song checkpoint.');
  for (const prior of before) {
    const next = after.find(item => same(item.id, prior.id));
    if (!next || prior.bindingSha256 !== next.bindingSha256) fail('Retain the immutable saved musical/source relationship.');
    const { output: priorOutput, placement: priorPlacement, ...priorBody } = prior, { output: nextOutput, placement: nextPlacement, ...nextBody } = next;
    if (hash(priorBody) !== hash(nextBody) || priorOutput && hash(priorOutput) !== hash(nextOutput)
      || priorPlacement && hash(priorPlacement) !== hash(nextPlacement)) fail('A saved source relationship or realized recording cannot be replaced.');
    if (hash(priorOutput) !== hash(nextOutput)) {
      const state = document.audioPlan?.stepStates.find(item => item.stepId === checkpoint.stepId);
      if (!state?.materialResult || !same(state.materialResult.bindingId, next.id) || state.materialResult.bindingSha256 !== next.bindingSha256
        || !same(document.audioPlan.planId, next.material.planId) || state.stepId !== next.material.stepId
        || hash(state.output) !== hash(nextOutput)) fail('Only the matching exact saved performance may complete its musical relationship.');
    }
    if (hash(priorPlacement ?? null) !== hash(nextPlacement ?? null)) {
      if (!checkpoint.performancePlacement || !same(checkpoint.performancePlacement.bindingId, next.id)) fail('Placement requires its exact saved performance checkpoint.');
      const replay = compileAudioPlanPerformancePlacement({ revision: currentPlan.currentRevision, songId, binding: prior,
        output: nextOutput, recorded: checkpoint.performancePlacement.recorded });
      if (hash(replay.placement) !== hash(nextPlacement) || hash(replay.document.arrangement) !== hash(document.arrangement)) fail('The placed performance differs from its exact canonical scope.');
    }
    validatePlanAudioMaterialBinding(next);
  }
  const added = after.filter(item => !before.some(prior => same(prior.id, item.id)));
  if (!added.length) return;
  if (added.length !== 1 || !checkpoint.musicalPublication && !checkpoint.reviewSelectionPublication) fail('New musical/source relationships require their server-authored material checkpoint.');
  const input = checkpoint.musicalPublication ?? checkpoint.reviewSelectionPublication;
  if (!same(input.expectedRevision?.id, currentPlan.currentRevision.id) || hash(input.expectedRevision.document) !== hash(currentPlan.currentRevision.document)) fail('The musical checkpoint no longer matches its locked Song root.');
  const replay = checkpoint.reviewSelectionPublication
    ? compileAudioPlanReviewSelection({ ...input, expectedRevision: currentPlan.currentRevision })
    : compileAudioPlanMusicalPublication({ ...input, expectedRevision: currentPlan.currentRevision });
  if (input.reviewPreviewAuthority) await assertReviewPreviewNotice({ tx, Sql, songId, authority: validateAudioPlanAuthority(input.admission.authority), reviewAuthority: input.reviewPreviewAuthority });
  if (hash(replay.document) !== hash(document) || hash(replay.binding) !== hash(added[0])) fail('The combined musical publication differs from exact replay under the current Song root.');
  const binding = added[0], sourceProfile = binding.sourceProfile;
  for (const source of [...binding.material.sourceBindings, sourceProfile.source]) await assertMusicalSourceInTransaction({ tx, Sql, songId, source });
  const selection = sourceProfile.sample.selection;
  if (selection !== undefined) {
    validateSourceSampleSelection(selection, sourceProfile.source);
    await assertMusicalSourceInTransaction({ tx, Sql, songId, source: { ...sourceProfile.source,
      regionId: selection.regionId, startSample: selection.startSample, endSample: selection.endSample } });
    const evidence = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, selection.evidenceAssetId)
      .query(`SELECT CONVERT(varchar(64),a.Sha256,2) AS Sha256 FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song WHERE a.AssetId=@asset;`);
    if (String(evidence.recordset[0]?.Sha256).toLowerCase() !== selection.evidenceSha256) fail('The selected source event has no exact same-Song evidence asset.');
  }
  const assets = [
    { id: sourceSampleProfileAssetId(sourceProfile.profileId), sha256: binding.sourceProfileAssetSha256,
      contentType: 'application/vnd.serviceroad.source-sample-profile+json', role: 'source_sample_profile' },
    { ...sourceProfile.sample, contentType: 'audio/wav', role: 'source_sample' },
    { ...sourceProfile.analysisAsset, contentType: 'application/vnd.serviceroad.source-sample-analysis+json', role: 'source_sample_analysis' }
  ];
  for (const expected of assets) {
    const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, expected.id).input('role', Sql.NVarChar(40), expected.role)
      .query(`SELECT a.AssetId,CONVERT(varchar(64),a.Sha256,2) AS Sha256,a.ContentType,a.ByteCount,a.SampleRateHz,a.Channels,a.MetadataJson,a.ProvenanceJson
        FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song AND sa.Role=@role WHERE a.AssetId=@asset;`);
    const row = result.recordset[0], metadata = row?.MetadataJson ? JSON.parse(row.MetadataJson) : null,
      provenance = row?.ProvenanceJson ? JSON.parse(row.ProvenanceJson) : null;
    // Assets are globally content-addressed: unchanged PCM may be the original
    // generated/uploaded asset, and identical analysis may have an earlier writer.
    // Their current derivation is bound by the exact validated profile JSON, not
    // by mutable/relabelled first-writer metadata. Keep the profile envelope's
    // owner/source provenance strict, and every dependency's typed same-Song link and byte identity.
    if (!row || String(row.Sha256).toLowerCase() !== expected.sha256 || row.ContentType !== expected.contentType
      || expected.byteCount !== undefined && Number(row.ByteCount) !== expected.byteCount
      || expected.sampleRateHz !== undefined && Number(row.SampleRateHz) !== expected.sampleRateHz
      || expected.channels !== undefined && Number(row.Channels) !== expected.channels) fail('The source instrument receipt or its actual saved dependencies changed before publication.');
    if (expected.role === 'source_sample_profile' && (metadata?.role !== expected.role
      || !same(provenance?.songId, songId) || provenance?.ownerKeySha256 !== sourceProfile.ownerKeySha256
      || !same(provenance?.parentAssetId, sourceProfile.source.assetId) || provenance?.parentSha256 !== sourceProfile.source.sha256
      || provenance?.definitionSha256 !== sourceProfile.definitionSha256)) fail('The source instrument definition differs from its saved receipt.');
  }
  const qualified = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, sourceProfile.qualificationAssetId)
    .query(`SELECT CONVERT(varchar(64),a.Sha256,2) AS Sha256,a.ContentType,a.MetadataJson,a.ProvenanceJson
      FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song WHERE a.AssetId=@asset;`);
  const qualification = qualified.recordset[0], qualificationMetadata = qualification?.MetadataJson ? JSON.parse(qualification.MetadataJson) : null,
    qualificationProvenance = qualification?.ProvenanceJson ? JSON.parse(qualification.ProvenanceJson) : null;
  if (!qualification || String(qualification.Sha256).toLowerCase() !== sourceProfile.runtimeQualificationSha256
    || qualification.ContentType !== 'application/json' || qualificationMetadata?.role !== 'source_sound_qualification'
    || !same(qualificationProvenance?.songId, songId) || !sameSourceProfile(qualificationProvenance.profileId, sourceProfile.profileId)
    || qualificationProvenance.definitionSha256 !== sourceProfile.definitionSha256) fail('The measured source performer needs its exact same-Song qualification receipt.');
}

/** All root writers call this guard. Client JSON cannot mint/replace step
 * completion or approval, even if it can calculate every structural digest. */
export async function assertAudioPlanCheckpointInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint = null, verifiedRestore = false }) {
  if (verifiedRestore) return;
  await assertAudioPlanReviewSelectionInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint });
  await assertAudioPlanSoundSelectionInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint });
  await assertAudioPlanMusicalBindingsInTransaction({ tx, Sql, songId, currentPlan, document, checkpoint });
  if (stableJson(currentPlan.currentRevision.document.audioPlan ?? null) === stableJson(document.audioPlan ?? null)) return;
  if (!checkpoint || checkpoint.beforeDocumentSha256 !== hash(currentPlan.currentRevision.document)
      || checkpoint.documentSha256 !== hash(document)) fail('Audio Plan state changes require their server-owned checkpoint.');
  const state = validatePlanAudioSteps(document.audioPlan), authority = state.authority;
  if (!same(authority.songId, songId) || authority.authoritySha256 !== checkpoint.authoritySha256) fail('The checkpoint owner binding changed.');
  const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('message', Sql.UniqueIdentifier, authority.requestMessageId)
    .query('SELECT MessageId,ThreadId,Role,Kind,Content,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@message;');
  const row = result.recordset[0], context = row?.ContextJson ? JSON.parse(row.ContextJson) : null;
  if (!row || row.Role !== 'user' || row.Kind !== 'request' || !same(row.ThreadId, authority.threadId)
      || context?.conversationMode !== true || context.audioExecution !== true || !same(context.baseRevisionId, authority.baseRevisionId)
      || context.requestKey !== authority.requestKey || context.requestSha256 !== authority.requestSha256
      || hash({ content: row.Content, context }) !== authority.requestContentSha256 || row.Content !== authority.requestText) fail('The Plan has no exact persisted same-Song owner request.');
  const original = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, authority.baseRevisionId)
    .query('SELECT r.DocumentJson FROM dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongPlans p WITH(UPDLOCK,HOLDLOCK) ON p.PlanId=r.PlanId WHERE p.SongId=@song AND r.PlanRevisionId=@revision;');
  if (!original.recordset[0] || hash(JSON.parse(original.recordset[0].DocumentJson)) !== authority.baseDocumentSha256) fail('The original admitted Song document is unavailable or changed.');
  const previous = currentPlan.currentRevision.document.audioPlan;
  if (checkpoint.reinterpretationPublication) {
    const { compileAudioPlanReinterpretationPublication } = await import('./audio-plan-reinterpretation-publication.mjs');
    const input = checkpoint.reinterpretationPublication;
    if (!same(input.expectedRevision?.id,currentPlan.currentRevision.id) || hash(input.expectedRevision.document)!==hash(currentPlan.currentRevision.document)) fail('The alternative publication lost its exact parent checkpoint.');
    const replay=compileAudioPlanReinterpretationPublication({...input,expectedRevision:currentPlan.currentRevision});
    if (hash(replay.document)!==hash(document)) fail('The alternative publication differs from replay under the current locked root.');
  }
  for (const item of state.stepStates) {
    const prior=same(previous?.planId,state.planId)?previous.stepStates.find(value=>value.stepId===item.stepId)?.reinterpretationResult:null;
    if (hash(item.reinterpretationResult??null)!==hash(prior??null) && !checkpoint.reinterpretationPublication) fail('Alternative linkage requires its exact server-owned publication.');
  }
  if (checkpoint.arrangementInput) {
    const replay = replayArrangement(previous, checkpoint.stepId, currentPlan.currentRevision, checkpoint.arrangementInput);
    const result = state.stepStates.find(item => item.stepId === checkpoint.stepId)?.arrangementResult;
    if (!result || result.operationsSha256 !== hash(replay.operations) || result.arrangementSha256 !== hash(replay.document.arrangement)
        || hash(result.outputBinding) !== hash(replay.outputBinding) || hash(document.arrangement) !== hash(replay.document.arrangement)) fail('Arrangement publication differs from deterministic replay under the locked Song root.');
    const source = checkpoint.arrangementInput.resolvedSource;
    if (source) {
      const rows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, source.assetId)
        .query(`SELECT s.Role,s.SampleCount,s.DecodeSampleRateHz,CONVERT(varchar(64),a.Sha256,2) AS Sha256
          FROM dbo.SongAudioAssets s WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Assets a WITH(UPDLOCK,HOLDLOCK) ON a.AssetId=s.AssetId WHERE s.SongId=@song AND s.AssetId=@asset;`);
      const saved = rows.recordset[0];
      if (!saved || String(saved.Sha256).toLowerCase() !== source.sha256 || Number(saved.SampleCount) !== source.sampleCount
          || Number(saved.DecodeSampleRateHz) !== source.sampleRateHz || (saved.Role === 'estimated_stem') !== (source.sourceKind === 'estimated_stem')) fail('The placed source is no longer registered with its exact category and decoded identity.');
      if (source.regionId) {
        const rows = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('region', Sql.UniqueIdentifier, source.regionId)
          .query('SELECT SourceAssetId,StartSample,EndSample,SampleRateHz FROM dbo.AudioRegions WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
        const region = rows.recordset[0];
        if (!region || !same(region.SourceAssetId, source.assetId) || Number(region.StartSample) !== source.startSample
            || Number(region.EndSample) !== source.endSample || Number(region.SampleRateHz) !== source.sampleRateHz) fail('The declared region changed before placement.');
      }
    }
  }
  const changed = state.stepStates.filter(item => item.output && (!previous || !same(previous.planId, state.planId)
    || hash(previous.stepStates.find(prior => prior.stepId === item.stepId) ?? null) !== hash(item)));
  for (const item of changed) {
    const output = item.output;
    const assets = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, output.assetId)
      .query(`SELECT a.AssetId,CONVERT(varchar(64),a.Sha256,2) AS Sha256,a.ContentType,a.ByteCount,a.Channels,a.MetadataJson,
        s.Role,s.DecodeSampleRateHz,s.SampleCount,
        COALESCE(s.DecodeSampleRateHz,ar.SampleRateHz,TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz'))) AS ExactRate,
        COALESCE(s.SampleCount,ar.SampleCount,TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount'))) AS ExactFrames
        FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song
        LEFT JOIN dbo.SongAudioAssets s WITH(UPDLOCK,HOLDLOCK) ON s.AssetId=a.AssetId AND s.SongId=@song
        OUTER APPLY (SELECT TOP(1) r.SampleRateHz,r.SampleCount FROM dbo.SongArrangementRenders r WITH(UPDLOCK,HOLDLOCK)
          WHERE r.SongId=@song AND r.AssetId=a.AssetId ORDER BY r.CreatedAt DESC) ar WHERE a.AssetId=@asset;`);
    const asset = assets.recordset[0], metadata = asset?.MetadataJson ? JSON.parse(asset.MetadataJson) : {};
    if (!asset || String(asset.Sha256).toLowerCase() !== output.sha256 || !String(asset.ContentType).startsWith('audio/')
        || Number(asset.ByteCount) !== output.byteCount || Number(asset.Channels) !== output.channels
        || Number(asset.ExactRate) !== output.sampleRateHz || Number(asset.ExactFrames) !== output.decodedSampleCount
        || (asset.Role === 'estimated_stem' || metadata.estimated === true || metadata.role === 'estimated_stem') !== (output.sourceKind === 'estimated_stem')
        || (output.sourceKind === 'generated_audio' && metadata.role !== 'generated_audio')
        || (output.sourceKind === 'performed_audio' && metadata.role !== 'sampled_part')) fail('The step output does not match its immutable same-Song audio and decoded bounds.');
    if(output.reinterpretation){
      const proof=output.reinterpretation;
      const {selectReinterpretationDraft}=await import('./composition-reinterpretation-draft.mjs');
      const selected=selectReinterpretationDraft(document,{draftId:proof.draftId,materialSha256:proof.materialSha256});
      if(hash(selected.document)!==proof.generationViewSha256||hash(selected.sourceTranscription)!==proof.sourceTranscriptionSha256||hash(selected.sourceTranscription.source)!==hash(proof.source)||hash(selected.document.composition)!==proof.compositionSha256)fail('The result no longer matches its retained source-derived alternative.');
      const generation=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('generation',Sql.UniqueIdentifier,proof.generationId)
        .query('SELECT CONVERT(varchar(64),RequestSha256,2) AS RequestHash,CONVERT(varchar(64),SubmittedAbcSha256,2) AS SubmittedAbcSha256,Status FROM dbo.Generations WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND GenerationId=@generation;');
      const actual=generation.recordset[0];
      if(!actual||actual.Status!=='succeeded'||String(actual.RequestHash).toLowerCase()!==proof.generationRequestSha256||String(actual.SubmittedAbcSha256).toLowerCase()!==proof.generationAbcSha256)fail('The derivative has no matching successful native request and exact notation receipt.');
      if(proof.outputDerivation){
        const derived=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('generation',Sql.UniqueIdentifier,proof.outputDerivation.generationId)
          .query('SELECT CONVERT(varchar(64),RequestSha256,2) AS RequestHash,RequestJson,Status FROM dbo.Generations WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND GenerationId=@generation;');
        const row=derived.recordset[0],receipt=row?.RequestJson?JSON.parse(row.RequestJson):null,{outputDerivation,...originalProof}=proof;
        if(!row||row.Status!=='succeeded'||String(row.RequestHash).toLowerCase()!==outputDerivation.boundaryRequestSha256||hash(receipt)!==outputDerivation.boundaryRequestSha256
          ||receipt?.processor!=='requested-duration-boundary-v1'||hash(receipt.musicalContext?.reinterpretation)!==hash(originalProof)||!same(receipt.parent?.originGenerationId,proof.generationId)
          ||receipt.boundary?.maximumFrames!==output.decodedSampleCount||receipt.boundary?.sampleRateHz!==output.sampleRateHz||!same(receipt.songId,songId))fail('The bounded derivative lost its exact original generation and source lineage.');
      }

    }
    if(output.sourceDevelopment){
      const proof=output.sourceDevelopment;
      const actual=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('generation',Sql.UniqueIdentifier,proof.generationId)
        .query('SELECT CONVERT(varchar(64),RequestSha256,2) AS RequestHash,RequestJson,Status FROM dbo.Generations WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND GenerationId=@generation;');
      const row=actual.recordset[0],origin=row?.RequestJson?JSON.parse(row.RequestJson):null;
      if(!row||row.Status!=='succeeded'||String(row.RequestHash).toLowerCase()!==hash({nativeWireSha256:proof.nativeWireSha256,nativeReceiptSha256:proof.nativeReceiptSha256,outputSha256:output.sha256})
        ||origin?.operation!=='source_developed_recording'||origin.qualification!=='experimental_unqualified'||origin.nativeWireSha256!==proof.nativeWireSha256
        ||origin.sourceUseDispatchSha256!==proof.sourceUseDispatchSha256||!same(origin.childActionId,output.childActionId)||!same(origin.parentActionId,state.planId)||origin.stepId!==item.stepId
        ||origin.originalsUnchanged!==true||origin.separateRecording!==true||origin.musicalAcceptance!==false)fail('The source-developed candidate has no matching exact native generation and source-use lineage.');
      const receipt=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('asset',Sql.UniqueIdentifier,proof.receiptAssetId)
        .query('SELECT CONVERT(varchar(64),a.Sha256,2) AS Sha256,a.ContentType FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK) JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song WHERE a.AssetId=@asset;');
      if(receipt.recordset.length!==1||String(receipt.recordset[0].Sha256).toLowerCase()!==proof.nativeReceiptSha256||receipt.recordset[0].ContentType!=='application/vnd.serviceroad.source-development+json')fail('The exact native source-development receipt is missing from this Song.');
    }
    for (const takeId of output.takeIds) {
      const takes = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('asset', Sql.UniqueIdentifier, output.assetId).input('take', Sql.UniqueIdentifier, takeId).input('generation', Sql.UniqueIdentifier, output.reinterpretation?.outputDerivation?.generationId??output.reinterpretation?.generationId??output.sourceDevelopment?.generationId??null).input('nativeReceipt',Sql.UniqueIdentifier,output.sourceDevelopment?.receiptAssetId??null)
        .query(`SELECT t.TakeId FROM dbo.Takes t WITH(UPDLOCK,HOLDLOCK) JOIN dbo.Generations g WITH(UPDLOCK,HOLDLOCK) ON g.GenerationId=t.GenerationId
          WHERE t.SongId=@song AND g.SongId=@song AND t.TakeId=@take AND t.AudioAssetId=@asset AND g.Status='succeeded' AND (@generation IS NULL OR g.GenerationId=@generation) AND (@nativeReceipt IS NULL OR t.ReceiptAssetId=@nativeReceipt);`);
      if (!takes.recordset.length) fail('The output Take is not a completed generation of this exact same-Song asset.');
    }
    if (output.region) {
      const regions = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('region', Sql.UniqueIdentifier, output.region.id)
        .query('SELECT SourceAssetId,StartSample,EndSample,SampleRateHz FROM dbo.AudioRegions WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
      const region = regions.recordset[0];
      if (!region || !same(region.SourceAssetId, output.assetId) || Number(region.StartSample) !== output.region.startSample
          || Number(region.EndSample) !== output.region.endSample || Number(region.SampleRateHz) !== output.region.sampleRateHz) fail('The step selected interval changed before publication.');
    }
    if (output.sourceKind === 'performed_audio') {
      const proof = output.performance;
      const result = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('performance', Sql.UniqueIdentifier, proof.id)
        .query(`SELECT p.AudioAssetId,p.PlanRevisionId,p.PartId,p.SampleRateHz,p.SampleCount,p.Channels,p.ManifestJson,p.JobJson,
          CONVERT(varchar(64),p.ArtifactKey,2) AS ArtifactKey,r.DocumentJson
          FROM dbo.SongPartPerformances p WITH(UPDLOCK,HOLDLOCK)
          JOIN dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) ON r.PlanRevisionId=p.PlanRevisionId
          JOIN dbo.SongPlans sp WITH(UPDLOCK,HOLDLOCK) ON sp.PlanId=r.PlanId AND sp.SongId=p.SongId
          WHERE p.SongId=@song AND p.PartPerformanceId=@performance AND p.Status='completed';`);
      const row = result.recordset[0], manifest = row?.ManifestJson ? JSON.parse(row.ManifestJson) : null,
        sourceDocument = row?.DocumentJson ? JSON.parse(row.DocumentJson) : null, job = row?.JobJson ? JSON.parse(row.JobJson) : null;
      const outputEndFrame = row && validatePreparedPerformanceAudioExtent({ manifest, job });
      const binding = document.planAudio?.materialBindings?.find(binding => same(binding.id, item.materialResult?.bindingId));
      const source = row && binding && songPerformanceSource({ songId, revision: { id: row.PlanRevisionId, document: sourceDocument },
        partId: binding.material.partIds[0], materialId: binding.material.partialMaterialId, occurrenceId: binding.material.occurrenceIds[0] });
      const placementReceipt = checkpoint.performancePlacement?.recorded;
      if (placementReceipt && (!same(placementReceipt.id, proof.id) || hash(placementReceipt.manifest) !== hash(manifest)
        || hash(placementReceipt.job) !== hash(JSON.parse(row.JobJson))
        || hash(placementReceipt.sourceRevision.document) !== hash(sourceDocument))) fail('Placement changed the retained completed performance or its exact source revision.');
      if (!row || !binding || !same(row.AudioAssetId, output.assetId) || !same(row.PlanRevisionId, proof.planRevisionId)
        || row.PartId !== proof.partId || Number(row.SampleRateHz) !== output.sampleRateHz || Number(row.SampleCount) !== output.decodedSampleCount
        || Number(row.Channels) !== output.channels || String(row.ArtifactKey).toLowerCase() !== proof.artifactKey
        || manifest?.partId !== proof.partId || manifest.profileId !== proof.profileId || manifest.profileSha256 !== proof.profileSha256
        || manifest.commandsSha256 !== proof.commandsSha256 || manifest.artifactKey !== proof.artifactKey
        || hash(manifest.performanceScope) !== hash(output.performanceScope)
        || hash(manifest.audioExtent ?? null) !== hash(output.audioExtent ?? null) || outputEndFrame !== output.decodedSampleCount
        || manifest.sourceRoot?.compositionSha256 !== proof.compositionSha256 || !same(manifest.sourceRoot.revisionId, proof.planRevisionId)
        || !same(manifest.sourceRoot.songId, songId) || manifest.sourceRoot.documentSha256 !== hash(sourceDocument)
        || source.root.compositionSha256 !== proof.compositionSha256 || !samePerformanceRoot(source.root, manifest.sourceRoot)
        || !matchesMaterialPerformanceScope(source, manifest, binding) || source.root.songEndFrame !== output.performanceScope.endFrame
        || (proof.scopedMaterialSha256 ?? null) !== (source.root.scopedMaterialSha256 ?? null)
        || (proof.scoreSourceSha256 ?? null) !== (source.root.scoreSourceSha256 ?? null)
        || hash(JSON.parse(row.JobJson)) !== manifest.jobSha256
        || hash(manifest.sourceSampleProfile) !== hash(binding.sourceProfile)
        || binding.bindingSha256 !== item.materialResult.bindingSha256 || binding.performance.binding.sampleManifestSha256 !== proof.sampleManifestSha256
        || hash(binding.output) !== hash(output)) fail('The output has no exact completed same-Song source-owned performance receipt.');
      assertPerformanceEndingBinding({ manifest, sourceRevision: { document: sourceDocument } });
      await assertSourceEndingNotice({ tx, Sql, songId, authority, manifest });
    }
    if (output.sourceKind === 'arrangement_mix') {
      const rendered = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('render', Sql.UniqueIdentifier, output.render.id)
        .query(`SELECT r.AssetId,r.PlanRevisionId,r.ArrangementId,p.DocumentJson FROM dbo.SongArrangementRenders r WITH(UPDLOCK,HOLDLOCK)
          JOIN dbo.PlanRevisions p WITH(UPDLOCK,HOLDLOCK) ON p.PlanRevisionId=r.PlanRevisionId WHERE r.SongId=@song AND r.ArrangementRenderId=@render;`);
      const proof = rendered.recordset[0];
      if (!proof || !same(proof.AssetId, output.assetId) || !same(proof.PlanRevisionId, output.render.planRevisionId)
          || !same(proof.ArrangementId, output.render.arrangementId)
          || hash(JSON.parse(proof.DocumentJson).arrangement ?? null) !== output.render.arrangementSha256) fail('The mix output has no exact same-Song arrangement render receipt.');
    }
    if (item.selection?.selectedBy === 'owner_choice' && !checkpoint?.reviewSelectionPublication && !same(item.selection.requestMessageId, item.acceptance?.noticeId) && hash(previous?.stepStates.find(prior => prior.stepId === item.stepId)?.selection ?? null) !== hash(item.selection)) {
      const choices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('message', Sql.UniqueIdentifier, item.selection.requestMessageId)
        .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@message;');
      const choice = choices.recordset[0], evidence = choice?.ContextJson ? JSON.parse(choice.ContextJson).audioPlanSelection : null;
      if (!evidence || choice.Role !== 'assistant' || choice.Kind !== 'notice' || !same(choice.ThreadId, authority.threadId)
          || !same(evidence.planId, state.planId) || evidence.stepId !== item.stepId
          || !same(evidence.baseRevisionId, currentPlan.currentRevision.id) || evidence.sourceDocumentSha256 !== hash(currentPlan.currentRevision.document)
          || evidence.outputSha256 !== hash(output) || typeof evidence.ownerKey !== 'string' || !evidence.ownerKey.trim()
          || stableUuid(`audio-plan-selection-authority:${hash(evidence)}`) !== requireUuid(item.selection.requestMessageId, 'selection.requestMessageId')) fail('The selected draft needs its exact retained authenticated owner choice.');
    }
    if (item.acceptance) {
      const permission = checkpoint.keepAuthorization;
      const notices = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('notice', Sql.UniqueIdentifier, item.acceptance.noticeId)
        .query('SELECT Role,Kind,ThreadId,ContextJson FROM dbo.CoproducerMessages WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND MessageId=@notice;');
      const notice = notices.recordset[0], evidence = notice?.ContextJson ? JSON.parse(notice.ContextJson).audioPlanKeep : null;
      const { noticeId, ...expected } = permission ?? {};
      if (!permission || !same(noticeId, item.acceptance.noticeId) || notice?.Role !== 'assistant' || notice.Kind !== 'notice'
          || !same(notice.ThreadId, authority.threadId) || hash(evidence) !== hash(expected)
          || !same(expected.planId, state.planId) || expected.stepId !== item.stepId || expected.outputSha256 !== hash(output)
          || stableUuid(`audio-plan-keep-authority:${hash(expected)}`) !== requireUuid(noticeId, 'keep.noticeId')) fail('The Keep has no matching retained explicit owner decision.');
      if (item.acceptance.kind === 'protected_performance') {
        const prior = currentPlan.currentRevision.document.audioPlan?.stepStates.find(prior => prior.stepId === item.stepId);
        const binding = currentPlan.currentRevision.document.planAudio?.materialBindings?.find(binding => same(binding.id, prior?.materialResult?.bindingId));
        const placement = binding?.placement, expectedArrangement = structuredClone(currentPlan.currentRevision.document.arrangement);
        const clip = expectedArrangement?.clips.find(clip => same(clip.id, placement?.clipId));
        if (!prior?.selection || output.sourceKind !== 'performed_audio' || !placement || !clip
          || item.acceptance.placementSha256 !== placement.placementSha256 || !same(item.acceptance.clipId, clip.id)
          || !same(item.acceptance.revisionId, currentPlan.currentRevision.id) || !same(item.acceptance.actionId, state.planId)
          || !same(expected.baseRevisionId, currentPlan.currentRevision.id) || expected.sourceDocumentSha256 !== hash(currentPlan.currentRevision.document)
          || !same(clip.source.assetId, output.assetId) || clip.source.sha256 !== output.sha256
          || !same(clip.source.performanceJobId, output.performance.id) || clip.source.startSample !== placement.startFrame
          || clip.source.endSample !== placement.endFrame || clip.timelineStartFrame !== placement.startFrame) fail('Keep has no matching exact current performance placement and owner decision.');
        if (!clip.locks.includes('source')) clip.locks.push('source');
        if (hash(expectedArrangement) !== hash(document.arrangement)) fail('Keep may protect only this exact placed source; it cannot move, replace or duplicate recordings.');
        const expectedDocument = structuredClone(currentPlan.currentRevision.document);
        expectedDocument.arrangement = expectedArrangement;
        linkKeptPlanAudition(expectedDocument, { id: output.childActionId, baseRevisionId: requireUuid(currentPlan.currentRevision.id, 'revisionId'),
          planScope: bindPlanAuditionScope(expectedDocument, binding.material.occurrenceIds[0]) }, clip);
        if (hash(expectedDocument.planAudio.bindings) !== hash(document.planAudio?.bindings)) fail('Keep must preserve its exact chosen occurrence/recording link.');
        continue;
      }
      if (item.acceptance.kind === 'arrangement_mix') {
        if (hash(document.arrangement ?? null) !== output.render.arrangementSha256
            || !same(expected.baseRevisionId, currentPlan.currentRevision.id)
            || expected.sourceDocumentSha256 !== hash(currentPlan.currentRevision.document)) fail('The accepted mix no longer represents this exact current arrangement.');
        continue;
      }
      const kept = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('publication', Sql.UniqueIdentifier, item.acceptance.publicationId)
        .query(`SELECT p.OperationId,p.PlanRevisionId,p.BaseRevisionId,r.DocumentJson,b.DocumentJson AS BaseDocumentJson FROM dbo.SongPlanPublications p WITH(UPDLOCK,HOLDLOCK)
          JOIN dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) ON r.PlanRevisionId=p.PlanRevisionId
          JOIN dbo.PlanRevisions b WITH(UPDLOCK,HOLDLOCK) ON b.PlanRevisionId=p.BaseRevisionId WHERE p.SongId=@song AND p.PublicationId=@publication;`);
      const proof = kept.recordset[0], clip = proof && JSON.parse(proof.DocumentJson).arrangement?.clips.find(c => same(c.id, item.acceptance.clipId));
      if (!proof || !same(proof.OperationId, item.acceptance.actionId) || !same(proof.PlanRevisionId, item.acceptance.revisionId)
          || !same(proof.BaseRevisionId, expected.baseRevisionId) || hash(JSON.parse(proof.BaseDocumentJson)) !== expected.sourceDocumentSha256
          || !clip || !same(clip.source.assetId, output.assetId) || clip.source.sha256 !== output.sha256) fail('The claimed Keep has no exact historical publication and clip.');
    }
  }
}
