const scopedBoundaryFailure=e=>e?.code==='invalid_plan'&&/^units\[[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}\]\.ending\.eventIds\[\d+\]: must resolve to an authored event in the final occurrence\.$/.test(e.message??'');
import { validateSourceReviewPreviewAuthority, validateSourceReviewPreviewChoice } from './source-review-authority.mjs';
import { validateSourceSampleMapping } from './source-sample-profile.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { configuredAudioPlanStore } from './audio-plan-store.mjs';
import { performanceRequestHash } from './performance-request.mjs';
import { readConversationContextualPreparationReceipt } from './conversation-contextual-preparation.mjs';
import { listParkedConversationAudioChildren, recordCoproducerNotice, conversationAudioObservationSignature } from './coproducer-repository.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'conversation_child_observation_changed', message); };
const defaults = { list: listParkedConversationAudioChildren, record: recordCoproducerNotice,
  readPreparation: readConversationContextualPreparationReceipt,
  readMusicalPublication: async parent => (await import('./audio-plan-composed-part.mjs')).observeAudioPlanMusicalPublication(parent),
  readMusicalSourceTransition: async parent => (await import('./audio-plan-composed-part.mjs')).observeAudioPlanMusicalSourceTransition(parent),
  findPerformance: async (songId, key) => (await import('./part-performance-repository.mjs')).findPartPerformanceByKey(songId, key),
  readPerformanceRecovery: async (songId, id) => (await import('./part-performance-repository.mjs')).getPartPerformanceRecoveryStatus(songId, id),
  observeParent: async action => (await import('./audio-plan-worker.mjs')).observeAudioPlan(action), now: Date.now };
const fallbackDeadline = item => Date.parse(item.ownerEpochCreatedAt) + 17 * 60 * 1000;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

/** Read the worker's same-job recovery proof, never its execution path. Exact
 * transcription/job validation has one authority in the parent projection. */
async function readMusicalObservation(parent, action, deps) {
  const stepId = parent.activeStepId, saved = parent.steps?.[stepId], music = saved?.music;
  const step = parent.plan?.steps.find(item => item.id === stepId);
  if (step?.operation.kind !== 'perform_composed_part' || music?.version !== 'audio-plan-musical-work-v1'
      || !same(music.planId, action.id) || music.stepId !== stepId) fail('The musical work no longer belongs to this exact parent step.');
  const projected = await deps.observeParent(action), recovery = projected?.musicalRecovery;
  if (recovery) {
    if (!['source_attempt', 'source_profile', 'source_qualification', 'performance_receipt', 'performance_admission', 'retained_authoring'].includes(recovery.kind)
        || recovery.stepId !== stepId || recovery.recordSha256 !== hash(parent)
        || !recovery.receipt || !digest(recovery.receiptSha256) || hash(recovery.receipt) !== recovery.receiptSha256
        || recovery.kind === 'performance_admission' && (recovery.receipt.version !== 'audio-plan-performance-admission-recovery-v1' || recovery.receipt.newPerformanceRequestCount !== 1 || recovery.receipt.newComposerRequestCount !== 0 || recovery.receipt.requiresExplicitContinue !== true)
        || recovery.kind === 'source_qualification' && !['receipt', 'stopped_no_output'].includes(recovery.receipt.kind)
        || recovery.providerDispatchAllowed !== false || projected.status !== 'blocked' || projected.canContinue !== true) {
      fail('The musical recovery is not a read-only proof for this exact saved parent.');
    }
    const pending = recovery.kind === 'performance_receipt' ? recovery.receipt.status !== 'completed'
      : recovery.kind === 'source_attempt' ? !['completed', 'failed', 'cancelled'].includes(recovery.receipt.status)
        || recovery.receipt.slotReconciled !== true : false;
    return { projected, pending, receipt: { version: 'audio-plan-musical-child-observation-v1',
      kind: recovery.kind, stepId, recordSha256: recovery.recordSha256, musicSha256: hash(music),
      receiptSha256: recovery.receiptSha256, providerDispatchAllowed: false } };
  }
  // A processed failed recovery has no new Continue authority. Close only the
  // exact admitted attempt after its durable terminal journal is read back.
  const request = music.performanceRequest, admitted = music.performanceRecovery;
  if (!saved.output && parent.error && request && admitted && projected.canContinue === false
      && ['blocked', 'failed', 'outcome_unknown'].includes(projected.status)) {
    const found = await deps.findPerformance(parent.songId, request.idempotencyKey), manifest = request.prepared?.manifest;
    if (found && found.publicRequestSha256 === performanceRequestHash(parent.songId, request.input)
        && same(found.job.songId, parent.songId) && same(found.job.revisionId, manifest?.sourceRoot?.revisionId)
        && found.job.partId === manifest?.partId && found.job.artifactKey === manifest?.artifactKey
        && same(found.job.id, stableUuid(`part-performance:${parent.songId.toLowerCase()}:${request.idempotencyKey}`))
        && same(admitted.jobId, found.job.id) && admitted.authorization === 'explicit_continue'
        && digest(admitted.originalJournalSha256) && ['failed', 'interrupted'].includes(found.job.status)) {
      const terminal = await deps.readPerformanceRecovery(parent.songId, found.job.id);
      if (terminal?.processed === true && terminal.pending === false && terminal.status === found.job.status
          && same(terminal.performanceId, found.job.id) && same(terminal.attemptId, admitted.attemptId)
          && same(terminal.recoveryRequestId, terminal.recoveryProcessedRequestId) && digest(terminal.journalSha256)) {
        requireUuid(terminal.attemptId, 'performance recovery attempt');
        requireUuid(terminal.recoveryRequestId, 'performance recovery request');
        const proof = { jobId: found.job.id, requestSha256: hash(request), publicRequestSha256: found.publicRequestSha256,
          admittedRecoverySha256: hash(admitted), terminal };
        return { projected, pending: false, receipt: { version: 'audio-plan-musical-child-observation-v1',
          kind: 'performance_settled', stepId, recordSha256: hash(parent), musicSha256: hash(music),
          jobId: found.job.id, attemptId: terminal.attemptId, recoveryRequestId: terminal.recoveryRequestId, terminalJournalSha256: terminal.journalSha256,
          receiptSha256: hash(proof), providerDispatchAllowed: false } };
      }
    }
  }
  if (music.sourcePreparations) {
    const transition = await deps.readMusicalSourceTransition(parent);
    if (transition) {
      if (transition.recordSha256 !== hash(parent) || transition.stepId !== stepId
          || !music.sourcePreparations[transition.sourceKey]
          || transition.stateSha256 !== hash(music.sourcePreparations[transition.sourceKey])
          || !same(transition.publishedRevisionId, transition.transition?.publishedRevisionId)
          || !same(projected?.materialRevisionId, transition.publishedRevisionId)
          || projected.status !== 'blocked' || projected.canContinue !== true) {
        fail('The retained musical-source checkpoint changed before its parent could adopt it.');
      }
      return { projected, pending: false, receipt: { version: 'audio-plan-musical-child-observation-v1',
        kind: 'musical_source_checkpoint', stepId, recordSha256: hash(parent), musicSha256: hash(music),
        receiptSha256: hash(transition), providerDispatchAllowed: false } };
    }
  }
  if (music.pendingPublication) {
    const publication = await deps.readMusicalPublication(parent);
    if (publication) {
      if (publication.recordSha256 !== hash(parent) || publication.stepId !== stepId
          || publication.inputSha256 !== hash(music.pendingPublication)
          || music.pendingPublicationSha256 !== publication.inputSha256
          || !same(projected?.materialRevisionId, publication.publication?.publishedRevisionId)
          || projected.status !== 'blocked' || projected.canContinue !== true) {
        fail('The musical publication observation changed before its parent could adopt it.');
      }
      return { projected, pending: false, receipt: { version: 'audio-plan-musical-child-observation-v1',
        kind: 'musical_publication', stepId, recordSha256: hash(parent), musicSha256: hash(music),
        receiptSha256: hash(publication), providerDispatchAllowed: false } };
    }
  }
  if (projected?.stage === 'checkpoint_reconciliation') {
    const revisionId = requireUuid(projected.materialRevisionId, 'musical checkpoint revision');
    if (projected.status !== 'blocked' || projected.canContinue !== true || projected.activeStepId !== stepId
        || !same(projected.audioPlanId, action.id) || !same(revisionId, projected.keepBaseRevisionId)) {
      fail('The saved audio checkpoint projection no longer matches this musical step.');
    }
    const signature = conversationAudioObservationSignature(projected, saved.action?.id ?? null);
    const exact = { stage: projected.stage, publishedRevisionId: revisionId, projectedOutcomeSha256: signature };
    return { projected, pending: false, receipt: { version: 'audio-plan-musical-child-observation-v1',
      kind: 'parent_checkpoint', stepId, recordSha256: hash(parent), musicSha256: hash(music),
      ...exact, receiptSha256: hash(exact), providerDispatchAllowed: false } };
  }
  // A retained output is already playable. Only an unresolved publication can
  // keep its checkpoint watch open; a settled audition is not pending music.
  if (saved.output) return { projected, pending: Boolean(parent.pendingPublication), receipt: null };
  // A missing or unchanged result cannot close a watch for an already admitted
  // attempt. Its original identity remains parked until evidence or owner/step
  // state changes. In particular, do not emit no_contextual_preparation here.
  const pendingProfile = !music.profile && parent.error?.code !== 'source_sample_selection_unsupported'
    && Boolean(parent.error?.sourceSampleRecovery?.sourceProfileAssetId || music.profilePreparation?.sourceProfileAssetId);
  const pendingQualification = !music.qualification && parent.error?.code !== 'source_qualification_retry_exhausted'
    && ['source_audition_intent', 'source_audition_rendered', 'source_audition_upload_intent', 'source_audition_audio_saved', 'source_audition_receipt_saved'].includes(music.qualificationPreparation?.stage);
  const pending = Boolean(pendingProfile || pendingQualification || music.performanceRequest && parent.error?.code !== 'owner_cancelled' || music.pendingPublication
    || Object.values(music.sourcePreparations ?? {}).some(value => value?.sourcePreparation?.requestId)
    || Object.values(music.attempts ?? {}).some(value => ['armed', 'dispatched', 'outcome_unknown'].includes(value.status)));
  return { projected, pending, receipt: null };
}

/** Candidate recovery comes only from the worker's read-only projection, which
 * verifies the current canonical checkpoint and exact saved child/profile. An
 * unresolved candidate takes precedence over its original rejected music step. */
async function readSourceSoundObservation(parent, action, deps) {
  const candidate = parent.sourceSoundCandidates?.at(-1);
  if (!candidate || !['prepared', 'running', 'outcome_unknown'].includes(candidate.status)
      || !same(candidate.admission?.planId, action.id) || candidate.admission.failedStepId !== parent.activeStepId
      || candidate.admission.planSha256 !== parent.planSha256 || candidate.admissionSha256 !== hash(candidate.admission)
      || !same(candidate.id, stableUuid(`audio-plan-sound-candidate:${parent.id}:${candidate.admission.requestId}`))
      || candidate.child && candidate.childSha256 !== hash(candidate.child)) {
    fail('The unresolved sound candidate no longer belongs to this exact saved Plan.');
  }
  const projected = await deps.observeParent(action), recovery = projected?.sourceSoundCandidateRecovery;
  if (!recovery) return { projected, pending: true, receipt: null };
  if (candidate.status !== 'outcome_unknown' || !['child_terminal', 'profile_receipt'].includes(recovery.kind)
      || !same(recovery.candidateId, candidate.id) || recovery.recordSha256 !== hash(parent) || !digest(recovery.receiptSha256)
      || recovery.providerDispatchAllowed !== false || projected.status !== 'blocked' || projected.canContinue !== true
      || !same(projected.audioPlanId, action.id) || projected.activeStepId !== parent.activeStepId
      || !same(projected.sourceSoundRecovery?.candidate?.id, candidate.id)) {
    fail('The sound recovery is not a read-only proof for this exact saved candidate.');
  }
  return { projected, pending: false, receipt: { version: 'audio-plan-source-sound-observation-v1',
    kind: recovery.kind, candidateId: requireUuid(candidate.id, 'candidateId'), stepId: parent.activeStepId,
    candidateSha256: hash(candidate), recordSha256: recovery.recordSha256, receiptSha256: recovery.receiptSha256,
    providerDispatchAllowed: false } };
}

/** Preview recovery observes the latest explicitly admitted source review or
 * the exact preview named by a retained explicit choice publication.
 * It cannot advance preparation, author notes, enqueue audio or choose a sound.
 * Missing evidence keeps the exact existing owner epoch parked. */
async function readSourceReviewObservation(parent, action, deps) {
  const pendingChoice = parent.pendingSourceReviewChoice, stepId = parent.activeStepId;
  const preview = pendingChoice ? parent.sourceSoundPreviews?.find(item => same(item.id, pendingChoice.explicitChoice?.previewId))
    : parent.sourceSoundPreviews?.at(-1);
  const step = parent.plan?.steps.find(item => item.id === stepId);
  if (!preview || !(pendingChoice ? preview.status === 'ready' : (['prepared', 'running', 'outcome_unknown'].includes(preview.status) || preview.status === 'blocked' && (preview.failure?.code === 'audio_plan_checkpoint_invalid' && preview.failure?.message === 'This part already has an overlapping recording. Only proven release tails between unchanged, disjoint written occurrences may overlap.' || preview.failure?.code === 'source_sample_profile_invalid' && preview.failure?.message === 'Source preview identities must be canonical UUIDs.' || (['composer_request_budget_exceeded','retained_composition_extension_invalid'].includes(preview.failure?.code) || scopedBoundaryFailure(preview.failure) || preview.failure?.code === 'invalid_plan' && preview.failure?.message === 'compositionUnit.ending.eventIds: must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.'))))
    || !same(parent.id, action.id) || !same(parent.songId, action.songId)
    || step?.operation.kind !== 'perform_composed_part' || parent.planSha256 !== hash(parent.plan)
    || parent.sourceSoundPreviewChoices?.some(item => same(item.receipt?.previewId, preview.id)))
    fail('The unresolved source review no longer belongs to this exact current Plan step.');
  const authority = validateSourceReviewPreviewAuthority(preview.authority), admission = preview.admission;
  if (!same(authority.actionId, action.id) || authority.stepId !== stepId || !same(authority.previewId, preview.id)
    || !same(authority.requestId, preview.requestId)
    || !same(preview.id, stableUuid(`audio-plan-source-preview:${parent.id}:${preview.requestId}`))
    || preview.admissionSha256 !== hash(admission) || admission?.failedStepId !== stepId
    || !same(authority.baseRevisionId, admission.baseRevisionId) || authority.sourceDocumentSha256 !== admission.sourceDocumentSha256
    || authority.sourceSha256 !== hash(preview.source) || authority.mappingSha256 !== hash(admission.mapping)
    || authority.mappingSha256 !== hash(validateSourceSampleMapping(step.operation.sampleIntent))
    || typeof parent.immutable.executionIdentity?.subject !== 'string' || !parent.immutable.executionIdentity.subject
    || authority.ownerKeySha256 !== sha256Hex(parent.immutable.executionIdentity.subject)
    || !digest(admission.requestSha256) || !digest(admission.rejectionSha256))
    fail('The retained source review admission, owner, source or mapping changed.');
  for (const key of ['eligibility', 'priorMusic', 'profile', 'profilePreparation', 'music', 'output', 'contractRecovery', 'publicationRecovery', 'planningRecovery', 'boundaryRecovery', 'scopeBoundaryRecovery', 'requestBudgetRecovery', 'performanceAdmissionRecovery', 'endingAuthorization', 'endingAdmission', 'endingRecoveries', 'failure']) {
    if (preview[key] && preview[`${key}Sha256`] !== hash(preview[key])) fail('A retained source preview receipt changed.');
  }
  let explicitChoice = null;
  if (pendingChoice) {
    explicitChoice = validateSourceReviewPreviewChoice(pendingChoice.explicitChoice);
    const { sha256, ...body } = pendingChoice, input = pendingChoice.input;
    if (sha256 !== hash(body) || !digest(pendingChoice.requestSha256)
      || hash(input?.action) !== hash(action) || hash(input?.plan) !== parent.planSha256
      || hash(input?.admission) !== hash(parent.immutable.admission)
      || hash(input?.explicitChoice) !== hash(explicitChoice) || hash(input?.reviewAuthority) !== hash(authority)
      || !same(explicitChoice.actionId, action.id) || explicitChoice.stepId !== stepId || !same(explicitChoice.previewId, preview.id)
      || explicitChoice.previewAuthoritySha256 !== authority.authoritySha256 || explicitChoice.ownerKeySha256 !== authority.ownerKeySha256
      || !same(explicitChoice.baseRevisionId, input.expectedRevision?.id)
      || explicitChoice.sourceDocumentSha256 !== hash(input.expectedRevision?.document)
      || explicitChoice.outputSha256 !== hash(input.output) || !same(explicitChoice.materialBindingId, input.materialBindingId))
      fail('The retained source preview choice changed before read-only publication observation.');
  }
  const projected = await deps.observeParent(action), recovery = projected?.sourceReviewPreviewRecovery;
  if (!recovery) return { projected, pending: true, receipt: null };
  const projectedPreview = projected.sourceSoundPreviewRequests?.at(-1);
  const supportedRecovery = pendingChoice ? recovery.kind === 'choice_publication'
    : ['running','outcome_unknown'].includes(preview.status) && recovery.kind === 'ending_wake' ? true
    : preview.status === 'blocked' ? recovery.kind === 'preparation_contract' || recovery.kind === 'performance_admission' && recovery.newPerformanceRequestCount === 1 && recovery.newComposerRequestCount === 0 || recovery.kind === 'retained_authoring' && (['composer_request_budget_exceeded','retained_composition_extension_invalid'].includes(preview.failure?.code) || scopedBoundaryFailure(preview.failure) || preview.failure?.code === 'invalid_plan' && preview.failure?.message === 'compositionUnit.ending.eventIds: must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.')
    : preview.status === 'outcome_unknown' && ['source_analysis', 'source_profile', 'profile_admitted', 'material_publication', 'material_publication_retry', 'ending_authorized',
      'source_qualification', 'performance_receipt', 'performance_admission', 'retained_authoring', 'source_attempt'].includes(recovery.kind);
  if (!supportedRecovery)
    fail('The source preview recovery kind does not match its exact pending work.');
  if (!same(recovery.previewId, preview.id) || recovery.recordSha256 !== hash(parent) || !digest(recovery.receiptSha256)
    || recovery.providerDispatchAllowed !== false || projected.status !== 'blocked' || projected.canContinue !== true
    || !same(projected.audioPlanId, action.id) || projected.activeStepId !== stepId
    || !pendingChoice && (!same(projectedPreview?.previewId, preview.id) || !same(projectedPreview.requestId, preview.requestId)
      || !same(projectedPreview.baseRevisionId, admission.baseRevisionId) || projectedPreview.rejectionSha256 !== admission.rejectionSha256
      || (projectedPreview.candidateId ?? null)?.toLowerCase() !== (admission.candidateId ?? null)?.toLowerCase()
      || projected.sourceSoundReview?.preview && !same(projected.sourceSoundReview.preview.id, preview.id)))
    fail('The source review recovery is not a read-only proof for this exact saved preview and parent.');
  if (pendingChoice) {
    const selected = projected.sourceSoundPreviewChoices?.find(item => same(item.requestId, explicitChoice.requestId));
    if (!selected || !same(selected.previewId, preview.id) || selected.choiceSha256 !== explicitChoice.choiceSha256
      || !same(selected.baseRevisionId, explicitChoice.baseRevisionId) || hash(selected.scopeStepIds) !== hash(explicitChoice.scopeStepIds)
      || !same(selected.publishedRevisionId, projected.materialRevisionId) || !same(selected.publishedRevisionId, projected.keepBaseRevisionId))
      fail('The observed choice publication differs from this exact retained explicit selection.');
  }
  return { projected, pending: false, receipt: { version: 'audio-plan-source-review-observation-v1',
    previewId: requireUuid(preview.id, 'previewId'), stepId, kind: recovery.kind, previewSha256: hash(preview),
    admissionSha256: preview.admissionSha256, previewAuthoritySha256: authority.authoritySha256,
    ...(pendingChoice ? { pendingChoiceSha256: hash(pendingChoice), choiceSha256: explicitChoice.choiceSha256 } : {}),
    recordSha256: recovery.recordSha256, receiptSha256: recovery.receiptSha256, providerDispatchAllowed: false } };
}

/** This is an observation outbox reconstructed from existing durable journals.
 * It never invokes execute, changes a Song, claims a provider, or emits an owner
 * Continue notice. Completion can therefore survive process death before wake.
 */
async function observeOne(item, deps) {
  const action = item.action;
  if (action?.input?.type !== 'audio_plan') fail('Only an existing saved audio Plan can be observed.');
  const ownerOutcomeEpoch = requireUuid(item.ownerOutcomeEpoch, 'ownerOutcomeEpoch');
  const parkedOutcomeId = requireUuid(item.parkedOutcomeId, 'parkedOutcomeId');
  const parent = await deps.store.find(action.songId, action.id);
  if (!parent || parent.actionSha256 !== hash(action) || !same(parent.immutable.thread.id, item.threadId)) fail('The parked parent action or thread changed.');
  const saved = parent.steps?.[parent.activeStepId], child = saved?.action;
  const base = { version: 'conversation-child-observation-v1', actionId: requireUuid(action.id, 'actionId'),
    ownerOutcomeEpoch, parkedOutcomeId, stepId: parent.activeStepId ?? null,
    childId: child ? requireUuid(child.id, 'childId') : null, childActionSha256: child ? hash(child) : null };
  let disposition = 'no_contextual_preparation', wake = false, retained = null, deadline = null, musical = null, sourceSound = null, sourceReview = null;
  const unresolvedMusicalCheckpoint = Boolean(parent.pendingPublication
    || ['audio_plan_stale', 'audio_plan_checkpoint_stale', 'stale_plan_revision'].includes(parent.error?.code));
  const candidate = parent.sourceSoundCandidates?.at(-1), preview = parent.sourceSoundPreviews?.at(-1);
  if (parent.phase !== 'completed' && (parent.pendingSourceReviewChoice
      || preview && (['prepared', 'running', 'outcome_unknown'].includes(preview.status) || preview.status === 'blocked' && !parent.pendingKeep && !parent.pendingSoundSelection && (!candidate || ['ready', 'unsupported', 'failed'].includes(candidate.status)) && (preview.failure?.code === 'audio_plan_checkpoint_invalid' && preview.failure?.message === 'This part already has an overlapping recording. Only proven release tails between unchanged, disjoint written occurrences may overlap.' || preview.failure?.code === 'source_sample_profile_invalid' && preview.failure?.message === 'Source preview identities must be canonical UUIDs.' || (['composer_request_budget_exceeded','retained_composition_extension_invalid'].includes(preview.failure?.code) || scopedBoundaryFailure(preview.failure) || preview.failure?.code === 'invalid_plan' && preview.failure?.message === 'compositionUnit.ending.eventIds: must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.')))
        && !parent.sourceSoundPreviewChoices?.some(item => same(item.receipt?.previewId, preview.id)))) {
    sourceReview = await readSourceReviewObservation(parent, action, deps);
    if (!sourceReview.receipt) return { pending: true, woke: false };
    disposition = 'retained_source_review_outcome'; wake = sourceReview.receipt.kind !== 'ending_wake';
  } else if (parent.phase !== 'completed' && candidate && ['prepared', 'running', 'outcome_unknown'].includes(candidate.status)) {
    sourceSound = await readSourceSoundObservation(parent, action, deps);
    if (!sourceSound.receipt) return { pending: true, woke: false };
    disposition = 'retained_source_sound_outcome'; wake = true;
  } else if (['source_developed_recording', 'reinterpret_recording'].includes(
    parent.plan?.steps.find(item => item.id === parent.activeStepId)?.operation.kind)) {
    if (saved?.music && (saved.music.version !== 'audio-plan-musical-work-v1' || !same(saved.music.planId, action.id)
        || saved.music.stepId !== parent.activeStepId)) fail('The musical work no longer belongs to this exact parent step.');
    // These operations share the music journal, not the composed-performance
    // observer. Their own recovery/cleanup paths retain the admitted work.
    // Do not manufacture a settled observation, child wake or owner Continue.
    return { pending: false, woke: false };
  } else if (parent.phase !== 'completed' && saved?.music && (!saved.output || unresolvedMusicalCheckpoint)) {
    musical = await readMusicalObservation(parent, action, deps);
    if (!musical.receipt && musical.pending) return { pending: true, woke: false };
    disposition = musical.receipt ? 'retained_musical_outcome' : 'no_pending_musical_receipt';
    wake = Boolean(musical.receipt);
  } else if (parent.phase !== 'completed' && child?.input?.type === 'contextual_part' && child.input.preparation === true && !saved.output) {
    if (saved.actionSha256 !== hash(child) || !same(child.audioPlanParentId, action.id)
        || child.audioPlanStepId !== parent.activeStepId || !same(child.songId, action.songId)) fail('The exact current child no longer belongs to this parent step.');
    retained = await deps.readPreparation(child);
    // Receipt reads validate action/content and acquisition-lease hashes. An
    // active local lease is separate from the immutable external-job deadline.
    const lease = retained?.localOwnerObservation;
    if (lease) {
      if (lease.version !== 'contextual-local-owner-observation-v1' || lease.ownerId !== retained.ownerId
          || !same(lease.actionId, child.id) || lease.bindingSha256 !== retained.bindingSha256
          || retained.localOwnerObservationSha256 !== hash(lease)
          || !Number.isFinite(Date.parse(lease.deadline))) fail('The saved local observation lease changed.');
      deadline = lease.deadline;
    } else {
      // Legacy owners have no local lease. A finite window anchored to the real
      // owner-resume receipt cannot be extended by polling or internal notices.
      const external = Date.parse(retained?.deadline), started = Date.parse(retained?.createdAt);
      const validExternal = Number.isFinite(external) && Number.isFinite(started) && external >= started && external - started <= 45 * 60 * 1000;
      deadline = new Date(Math.max(fallbackDeadline(item), validExternal ? external : 0)).toISOString();
    }
    if (retained?.result && Number.isFinite(Date.parse(retained.completedAt))) {
      disposition = 'completed_child_receipt'; wake = true;
    } else if (deps.now() <= Date.parse(deadline)) {
      return { pending: true, woke: false };
    } else {
      disposition = 'observation_window_elapsed'; wake = true;
    }
  }
  // A late observation is harmless, but never describe an old child as current.
  // The original owner epoch is checked again by SQL discovery, so a concurrent
  // real timing approval or Continue always supersedes this internal receipt.
  const unchanged = async () => {
    const current = await deps.store.find(action.songId, action.id);
    // Stored records contain no GET clocks: compare the entire saved parent so
    // concurrent Keep, publication, timing choice, or error cannot be missed.
    if (!current || hash(current) !== hash(parent)) return false;
    if (sourceReview) {
      const reread = await readSourceReviewObservation(current, action, deps);
      return hash(reread.receipt) === hash(sourceReview.receipt) && reread.pending === sourceReview.pending
        && conversationAudioObservationSignature(reread.projected, base.childId)
          === conversationAudioObservationSignature(sourceReview.projected, base.childId);
    }
    if (sourceSound) {
      const reread = await readSourceSoundObservation(current, action, deps);
      return hash(reread.receipt) === hash(sourceSound.receipt) && reread.pending === sourceSound.pending
        && conversationAudioObservationSignature(reread.projected, base.childId)
          === conversationAudioObservationSignature(sourceSound.projected, base.childId);
    }
    if (musical) {
      const reread = await readMusicalObservation(current, action, deps);
      return hash(reread.receipt) === hash(musical.receipt) && reread.pending === musical.pending
        && conversationAudioObservationSignature(reread.projected, base.childId)
          === conversationAudioObservationSignature(musical.projected, base.childId);
    }
    return !retained || hash(await deps.readPreparation(child)) === hash(retained);
  };
  if (!(await unchanged())) return { pending: true, woke: false };
  let projectedOutcomeSha256 = null;
  if (wake) {
    const projected = sourceReview?.projected ?? sourceSound?.projected ?? musical?.projected ?? await deps.observeParent(action);
    projectedOutcomeSha256 = conversationAudioObservationSignature(projected, base.childId);
    if (projectedOutcomeSha256 === conversationAudioObservationSignature(item.parkedOutcome, base.childId)) {
      // An interrupted job or saved response can still gain a terminal receipt.
      // Do not permanently exclude that same parked epoch before it arrives.
      if (sourceReview?.pending || sourceSound?.pending || musical?.pending) return { pending: true, woke: false };
      wake = false; disposition = 'current_outcome_already_observed';
    }
  }
  // Parent projection awaits other receipts too; fence that interval before
  // describing its result as the outcome of this exact retained child.
  if (!(await unchanged())) return { pending: true, woke: false };
  const observation = { ...base, disposition, wake, observationDeadline: deadline, projectedOutcomeSha256,
    ...(musical?.receipt ? { musicalReceipt: musical.receipt } : {}),
    ...(sourceSound?.receipt ? { sourceSoundReceipt: sourceSound.receipt } : {}),
    ...(sourceReview?.receipt ? { sourceReviewReceipt: sourceReview.receipt } : {}),
    preparationSha256: retained ? hash(retained) : null, resultSha256: retained?.result ? hash(retained.result) : null,
    childCompletedAt: retained?.completedAt ?? null, explicitContinue: false, providerDispatchAllowed: false };
  const noticeId = stableUuid(`conversation-child-observation:v1:${hash(observation)}`);
  const notice = await deps.record({ songId: action.songId, threadId: item.threadId, messageId: noticeId,
    content: musical?.receipt?.kind === 'performance_admission' || sourceReview?.receipt?.kind === 'performance_admission' ? 'The written part is saved. Continue starts its first recording with the chosen sound and uses rendering resources; completed writing and earlier recordings stay saved.'
      : disposition === 'completed_child_receipt' ? 'The saved source-analysis outcome is available for this sound step.'
      : disposition === 'retained_source_review_outcome' && sourceReview?.receipt?.kind === 'choice_publication' ? 'The selected source preview is saved. Continue reconciles that exact choice without reauthoring or rerendering.'
      : disposition === 'retained_source_review_outcome' ? 'A saved outcome is available for this source preview. Continue reconciles the same admitted work without choosing or keeping the sound.'
      : disposition === 'retained_source_sound_outcome' ? 'A saved outcome is available for the replacement sound. Continue recovers this same candidate.'
      : disposition === 'retained_musical_outcome' && musical?.receipt?.kind === 'performance_settled' ? 'The existing performance recovery finished without a saved recording. Earlier recordings remain available.'
      : disposition === 'retained_musical_outcome' ? 'A saved outcome is available for this musical step. Continue reconciles that original work.'
      : disposition === 'observation_window_elapsed' ? 'The saved source-analysis observation window ended. Its original work remains retained.'
        : 'The saved sound-step observation is settled.',
    context: { conversationAudio: true, requestMessageId: requireUuid(action.requestMessageId, 'requestMessageId'), conversationAudioObservation: observation } });
  if (!same(notice?.message?.id, noticeId)) fail('The exact child observation has no durable notice readback.');
  return { pending: false, woke: wake };
}

/** One page per existing supervisor turn. Settled watches are excluded by SQL;
 * only a still-live exact child keeps read-only observation scheduled. */
export async function observeParkedConversationAudioChildren({ cursor = null, limit = 16 } = {}, dependencies = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16) throw new TypeError('Child observation is bounded to 16 existing parents per page.');
  const deps = { ...defaults, ...dependencies, store: dependencies.store ?? configuredAudioPlanStore() };
  const page = await deps.list({ cursor, limit });
  if (!Array.isArray(page?.items) || page.items.length > limit) fail('The child-observation page exceeded its bound.');
  let pending = false, woke = false; const errors = [];
  for (const item of page.items) {
    try {
      const state = await observeOne(item, deps);
      pending ||= state.pending; woke ||= state.woke;
    } catch (error) {
      // An unavailable or corrupt receipt never closes its watch or starves the
      // rest of this bounded page. No execution or replacement is authorized.
      pending = true;
      errors.push({ code: typeof error?.code === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(error.code) ? error.code : 'conversation_child_observation_unavailable',
        songId: item.action?.songId ?? null, actionId: item.action?.id ?? null });
    }
  }
  return { cursor: page.nextCursor ?? null, pending, woke, errors };
}
