import { extensionPlanningVersion, extensionPlanningInstructions, extensionPlanningResponseSchema, extensionPlanningReceipt } from './composition-extension-planning.mjs';
import { isScoreOnlyCompositionAuthority } from './composition-authority.mjs';
import { canonicalScoreOutlineContext, canonicalScoreOutlineInstructions, validateCanonicalScoreOutline } from './canonical-score-outline.mjs';
import { compositionAuthoringContractVersion, compositionScopedPlanningInstructionsV2 } from './composition-prompt-contract.mjs';
import { NATIVE_SCORE_AUTHORING_GUIDANCE } from './native-score-projection.mjs';
import { assertRetainedDelegatedAttempt, projectDelegatedMetadataCorrection, validateDelegatedMetadataProjectionReceipt, assertDelegatedCorrectionEditPermission, retainedStageRequest, inspectDelegatedCompletion, delegatedValidationReceipt, validateDelegatedValidationReceipt, delegatedCorrectionStage, compositionCorrectionRequest } from './delegated-composition-validation.mjs';
import { compileRetainedCompositionExtension, mergeRetainedCompositionExtensionUnit } from './composition-retained-extension.mjs';
import { randomUUID } from 'node:crypto';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { config } from './config.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { configuredDelegatedCompositionStore, delegatedScoreCompletionReceipt } from './delegated-composition-store.mjs';
import { assertDelegatedCompositionAuthorityBinding } from './composition-authority.mjs';
import { invokePhaseALuna } from './phase-a-provider.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { listConversationAudioRecords } from './coproducer-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { conversationAudioContext, compileConversationAudioAction } from './conversation-audio-contract.mjs';
import { keepConversationAudioCandidate } from './conversation-audio-keep.mjs';
import { planInstructions } from './composition-planning-instructions.mjs';
import { musicalPlanResponseSchema } from './musical-plan-response-schema.mjs';
import { musicalReferenceContext } from './music-reference-context.mjs';
import { validateMusicalPlan, referenceSetHash } from './musical-plan.mjs';
import { bindPlanningOwnerInput } from './musical-plan-owner-input.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { productionCapabilityManifest } from './production-compiler.mjs';
import { compositionPaletteRequest, compositionUnitRequest, validateCompositionPalette, compileAuthoredCompositionUnit, isCompositionMotifWireFailure } from './composition-authoring-engine.mjs';
import { isCompositionMotifMetadataFailure, buildCompositionMotifReceiptRepairRequest, applyCompositionMotifReceiptRepair } from './composition-motif-repair.mjs';
import { assembleCompositionV3 } from './composition-v3.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';
import { renderedSeconds, midiRational, midiAdd, midiSub, midiBeatNumber } from './composition-timing.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const inflight = new Map();
const providerObservationMs = 21 * 60 * 1000;

export function delegatedCompositionAction({ song, started, request, admission }) {
  const scoreOnly = isScoreOnlyCompositionAuthority(admission.authority);
  const value = { schemaVersion: 1, id: admission.actionId, songId: song.id, requestMessageId: started.message.id,
    idempotencyKey: admission.authority.requestKey, baseRevisionId: admission.authority.baseRevisionId,
    sourceDocumentSha256: admission.authority.baseDocumentSha256, kind: 'delegated_composition', ...(scoreOnly ? {executionIntent: 'score_only'} : {}),
    label: admission.scope.kind === 'append_occurrence' ? 'Compose the next section' : admission.scope.kind === 'add_occurrence_parts' ? 'Compose the added part' : admission.scope.kind === 'new_passage' ? 'Compose the requested passage' : admission.scope.kind === 'occurrence_parts' ? 'Compose the selected musical material' : 'Compose this Song',
    plan: scoreOnly ? ['Retain the requested musical plan and authored parts.', 'Save an editable score in this Song.'] : ['Retain the musical plan and authored parts.', 'Save an editable draft in this Song.', 'Create the requested recording where the exact saved score supports it.'],
    requestedRole: 'requested musical scope', tempoBpm: null, timelineStartSeconds: 0,
    status: 'prepared', accepted: false, createdAt: new Date(started.message.createdAt).toISOString(),
    limitations: scoreOnly ? ['This request saves editable written music. It does not create a recording or establish heard musical quality.'] : ['Written composition, submitted score controls and heard performance are separate. The candidate remains unaccepted until listening.'],
    input: { type: 'delegated_composition', runId: admission.actionId, admissionSha256: hash(admission) } };
  return { ...value, contentSha256: hash(value) };
}

export async function admitDelegatedComposition({ action, admission, song, started, request, audioContext, identity = null }, options = {}) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  return store.create(action, { admission, song, request, thread: started.thread, message: started.message,
    baseRevision: started.source.plan.currentRevision, audioContext,
    executionIdentity: identity?.subject ? { subject: String(identity.subject) } : null });
}

function planningStageRequest(record) {
  const admission = record.immutable.admission, original = record.immutable.baseRevision;
  const extending = ['append_occurrence', 'add_occurrence_parts'].includes(admission.scope.kind);
  const capabilityManifest = productionCapabilityManifest({ modelId: config.rendererModelId || 'yue2-q4', backend: 'cuda', revision: config.rendererRevision || '', imageDigest: config.rendererImageDigest || '', configured: Boolean(config.rendererUrl && config.rendererRevision && config.rendererImageDigest) }, { references: record.references });
  const planningContractVersion = compositionAuthoringContractVersion(record.attempts.planning?.request);
  const sourceOutline = canonicalScoreOutlineContext(admission);
  const request = { instructions: planInstructions + (planningContractVersion >= 2 ? `\n${compositionScopedPlanningInstructionsV2}` : '') + (sourceOutline ? `\n${canonicalScoreOutlineInstructions}` : '') + (extending ? '\nExtend only the admitted append_occurrence or add_occurrence_parts scope. Return the complete extended Plan preserving the current Plan brief, style, every existing note-bearing section, roster entry, timing map and lyric placement byte for byte except the exact permitted extension delta. Do not replace or summarize prior music. Appending authorizes an explicit boundary transition from the former final section and a new ending; adding one part preserves the existing ending and all other parts. Source composition is context, never permission to rewrite it.' : ''), schema: musicalPlanResponseSchema(),
    input: { ...(planningContractVersion >= 2 ? { authoringContractVersion: planningContractVersion } : {}), ...(sourceOutline ? {sourceOutline} : {}), brief: admission.requestedMaterial.message, style: admission.requestedMaterial.message,
      writeOriginalLyrics: admission.lyricIntent.writeOriginalLyrics === true, authoringScope: admission.scope,
      timingIntent: admission.timingIntent, capabilityManifest, references: musicalReferenceContext(record.references), currentPlan: extending ? admission.sourcePlan : null,
      ...(extending ? { sourceComposition: original.document.composition } : {}) } };
  const version = extending ? extensionPlanningVersion(record.attempts.planning?.request ?? null) : null;
  if (version) {
    request.input.extensionPlanningVersion = version;
    request.schema = extensionPlanningResponseSchema(admission.scope);
    request.instructions = extensionPlanningInstructions + (sourceOutline ? `\n${canonicalScoreOutlineInstructions}` : '');
  }
  return { request, sourceOutline, extensionVersion: version };
}

function paletteAuthoringStage(record) {
  const request = compositionPaletteRequest({ planDocument: record.planDocument, references: record.references, authorityKind: 'owner_request_draft', contractVersion: compositionAuthoringContractVersion(record.attempts.palette?.request) });
  if (record.extension) Object.assign(request.input, { retainedUnits: record.units, retainedTargetUnit: record.extension.retainedTargetUnit ?? null, authorScope: record.extension.authorScope, extensionProof: record.extension.extensionProof });
  return { stage: 'palette', request, validate: validateCompositionPalette };
}
function unitAuthoringStage(record, occurrence) {
  const admission = record.immutable.admission, original = record.immutable.baseRevision, plan = record.planDocument.musicalPlan;
  const partAddition = admission.scope.kind === 'add_occurrence_parts';
  const authorDocument = partAddition ? record.extension.authoringPlanDocument : record.planDocument;
  const authorPlanSha256 = hash(authorDocument);
  const authorOccurrence = authorDocument.musicalPlan.occurrences.find(item => item.id === occurrence.id);
  const earlier = new Set(plan.occurrences.slice(0, plan.occurrences.findIndex(item => item.id === occurrence.id)).map(item => item.id));
  const priorUnits = partAddition ? [] : record.units.filter(item => earlier.has(item.occurrenceId));
  const request = compositionUnitRequest({ runId: record.id, planRevisionId: original.id, planSha256: authorPlanSha256,
    planDocument: authorDocument, references: record.references, palette: record.palette, units: priorUnits, occurrence: authorOccurrence, authorityKind: 'owner_request_draft', contractVersion: compositionAuthoringContractVersion(record.attempts[`unit:${occurrence.id}`]?.request) });
  if (record.extension?.extensionProof.boundaryChange) request.input.retainedBoundaryRequirement = record.extension.extensionProof.boundaryChange;
  if (partAddition) {
    request.input.retainedTargetUnit = record.extension.retainedTargetUnit;
    request.instructions += '\nAuthor only the newly requested part in this scoped view. Retained source music is immutable context. Return empty harmony and grooveMap; do not duplicate or replace the existing shared harmony or groove. Use the canonical scoped occurrence:entry for your new part; the server will allocate distinct new identities while keeping the retained entry unchanged. Retained motif receipts are immutable: omit unnecessary motif annotations or use the new declared motif IDs, and never duplicate a retained motifId at its existing beat.';
  }
  const compileUnit = (raw, contractVersion = request.input.authoringContractVersion ?? 1) => {
    const result = compileAuthoredCompositionUnit(raw, { contractVersion, planDocument: authorDocument, planRevisionId: original.id,
      planSha256: authorPlanSha256, runId: record.id, occurrenceId: occurrence.id, priorUnits, references: record.references, compile: !partAddition,
      ...(partAddition ? { compileBoundaryReceipts: true, compileAddedPartMetadata: true, retainedBoundaryContext: { unit: record.extension.retainedTargetUnit, extensionProof: record.extension.extensionProof } } : {}) });
    if (partAddition) result.unit = mergeRetainedCompositionExtensionUnit({ sourceDocument: original.document,
      planDocument: record.planDocument, scope: admission.scope, planRevisionId: original.id, runId: record.id,
      extensionProof: record.extension.extensionProof, unit: result.unit });
    if (result.boundaryCompilation) result.boundaryCompilation = { ...result.boundaryCompilation,
      mergedUnitSha256: hash(result.unit), extensionProofSha256: hash(record.extension.extensionProof) };
    return result;
  };
  const stage = `unit:${occurrence.id}`;
  return { stage, request, validate: compileUnit, motifRepair: source => {
    assertRetainedDelegatedAttempt(source);
    let candidate;
    try { compileUnit(source.completion.value); return null; }
    catch (error) { if (!isCompositionMotifMetadataFailure(error) || !error.compositionMotifCandidate) return null; candidate = error.compositionMotifCandidate; }
    const originalUnits = [...structuredClone(priorUnits), structuredClone(candidate)];
    const repair = buildCompositionMotifReceiptRepairRequest({ planDocument: authorDocument, originalUnits, palette: record.palette, targetOccurrenceId: occurrence.id });
    if (!repair) return null;
    repair.input.motifRepairBinding = { sourceStage: stage, sourceAttemptId: source.attemptId,
      sourceRequestSha256: source.requestSha256, sourceCompletionSha256: source.completionSha256,
      actionSha256: record.actionSha256, immutableSha256: record.immutableSha256,
      referencesSha256: hash(record.references ?? []), scopeSha256: hash(admission.scope), extensionProofSha256: record.extension ? hash(record.extension.extensionProof) : null };
    return { stage: `${stage}:motif_receipts:${hash(source.completion.value).slice(0,16)}`, request: repair, validate: response => {
      const fixed = applyCompositionMotifReceiptRepair({ planDocument: authorDocument, originalUnits, targetOccurrenceId: occurrence.id, response });
      const result = compileUnit(fixed.unit, 1);
      result.motifReceiptCorrection = { ...fixed.audit, rawUnitSha256: hash(source.completion.value),
        sourceAttemptId: source.attemptId, sourceRequestSha256: source.requestSha256, sourceCompletionSha256: source.completionSha256,
        correctionRequestSha256: hash(repair), validatedUnitSha256: hash(result.unit) };
      return result;
    } };
  } };
}
function pendingAuthoringStage(record) {
  if (!record.planDocument || record.material || record.publication || record.downstreamAction) return null;
  if (!record.palette) return paletteAuthoringStage(record);
  const occurrence = record.planDocument.musicalPlan.occurrences.find(item => !record.units.some(unit => unit.occurrenceId === item.id));
  return occurrence ? unitAuthoringStage(record, occurrence) : null;
}

function publicProgress(record) {
  const active = Object.values(record.attempts).find(item => ['armed', 'dispatched'].includes(item.status));
  const expired = active && Date.now() > Date.parse(active.startedAt) + providerObservationMs;
  const stopped = record.error;
  const scoreOnly = isScoreOnlyCompositionAuthority(record.immutable.admission.authority);
  const status = stopped ? stopped.status : scoreOnly && record.scoreCompletion ? 'succeeded' : expired ? 'outcome_unknown' : record.phase === 'admitted' ? 'prepared' : 'running';
  const coverage = record.material?.coverage;
  const newlyAuthored = record.material?.authoringCoverage?.newlyAuthored ?? coverage?.authored ?? [];
  const publishedRevisionId = record.publication?.publishedRevisionId;
  const blocker = stopped?.message ?? 'The admitted composer request has no confirmed completion. Its saved attempt is retained and will not be repeated automatically.';
  const savedDraftBlocker = publishedRevisionId && stopped?.status === 'blocked'
    ? `The editable ${coverage?.complete ? 'composition' : 'musical draft'} is saved in this Song. ${scoreOnly ? 'Its checkpoint needs attention' : 'Its recording could not proceed'}: ${blocker}` : blocker;
  return { runId: record.id, status, stage: scoreOnly && record.scoreCompletion && !stopped ? 'score_saved' : record.phase, ...(scoreOnly ? {executionIntent: 'score_only', draftSaved: Boolean(record.publication), ...(record.scoreCompletion ? {scoreMaterialReceipt: structuredClone(record.scoreCompletion)} : {})} : {}), completedOccurrences: record.extension ? record.units.filter(unit => record.extension.authorOccurrenceIds.includes(unit.occurrenceId)).length : record.units.length,
    totalOccurrences: record.extension?.authorOccurrenceIds.length ?? record.planDocument?.musicalPlan?.occurrences?.length ?? null,
    canContinue: Boolean(stopped?.canContinue || record.phase === 'admitted'),
    ...(stopped || expired ? { blocker: savedDraftBlocker } : {}),
    ...(publishedRevisionId ? { materialRevisionId: publishedRevisionId, keepBaseRevisionId: publishedRevisionId,
      draftMaterial: { kind: coverage?.complete ? 'complete_composition' : 'partial_composition',
        publishedRevisionId, occurrenceIds: newlyAuthored.map(item => item.occurrenceId),
        partIds: [...new Set(newlyAuthored.flatMap(item => item.partIds))],
        unresolvedOccurrenceIds: coverage?.missing?.map(item => item.occurrenceId) ?? [] } } : {}),
    ...(record.authoringAudits?.some(item => item.sourceKind === 'validated_metadata_patch_projection')
      ? { authoringRepairSummary: 'Repaired chord metadata; original music preserved.' } : {}),
    ...(record.downstreamAction ? { downstreamActionId: record.downstreamAction.id } : {}) };
}

async function verifyOriginalSource(record, options = {}, { requireCurrent = true } = {}) {
  const readPlan = options.readPlan ?? options.getSongPlan ?? getSongPlan;
  const records = options.records ?? listConversationAudioRecords, references = options.references ?? listMusicReferences;
  const { admission, baseRevision, thread } = record.immutable, authority = admission.authority;
  const messages = await records(record.songId), message = messages.find(item => same(item.id, authority.requestMessageId));
  const binding = { songId: record.songId, actionId: record.id,
    admittedRequest: { thread, message }, baseRevision, scope: admission.scope, timingIntent: admission.timingIntent, lyricIntent: admission.lyricIntent,
    referenceSetSha256: authority.referenceSetSha256, sourceSelectionSha256: hash(admission.sourceSelection), protectionSha256: hash(admission.protections) };
  assertDelegatedCompositionAuthorityBinding(authority, binding);
  // Read-only exact-ID reconciliation closes a SQL reference ACK / Blob receipt
  // gap without treating an unrelated reference as authority or repeating writes.
  const planning = record.attempts.planning;
  const recovered = await (await import('./delegated-composition-lyrics.mjs')).reconcileDelegatedLyricReferences({
    action: record.action, admission, references: admission.references,
    ...(planning?.status === 'completed' ? {
      planningReceipt: { kind: 'provider_planning', attemptId: planning.attemptId, requestSha256: planning.requestSha256, responseSha256: hash(planning.completion.value) },
      plannerResponse: planning.completion.value } : {}) });
  const currentReferences = await references(record.songId);
  const derived = new Map([...(record.derivedReferenceReceipts ?? []), ...(recovered.derivedReferenceReceipts ?? [])].map(item => [item.referenceId, item.contentHash]));
  if ([...derived].some(([id, contentHash]) => !currentReferences.some(item => item.id === id && item.contentHash === contentHash))) fail('delegated_references_changed', 'A retained derived lyric reference is no longer present unchanged.');
  const originalReferences = currentReferences.filter(item => !derived.has(item.id));
  if (currentReferences.some(item => derived.has(item.id) && derived.get(item.id) !== item.contentHash)) fail('delegated_references_changed', 'An exact derived lyric reference changed after retention.');
  assertDelegatedCompositionAuthorityBinding(authority, { ...binding, referenceSetSha256: referenceSetHash(originalReferences) });
  if (requireCurrent) {
    const current = await readPlan(record.songId);
    if (!same(current?.currentRevision?.id, authority.baseRevisionId) || hash(current.currentRevision.document) !== authority.baseDocumentSha256) fail('delegated_composition_stale', 'The Song changed after this request. Authored material remains retained; no work was rebased or overwritten.');
  }
  return currentReferences;
}

function assertCorrectionContext(record, request) {
  const motifBinding = request.input?.motifRepairBinding;
  if (motifBinding) {
    const source = record.attempts[motifBinding.sourceStage];
    const occurrence = record.planDocument?.musicalPlan?.occurrences.find(item => `unit:${item.id}` === motifBinding.sourceStage);
    if (!occurrence || !source) fail('delegated_validation_source_changed', 'The motif correction lost its exact completed source.');
    const expected = unitAuthoringStage(record, occurrence).motifRepair(source);
    if (!expected || hash(expected.request) !== hash(request)) fail('delegated_validation_source_changed', 'The motif correction changed its source, Plan, prefix or evidence.');
  }
  const binding = request.input?.repair?.binding;
  if (!binding) return;
  validateDelegatedValidationReceipt(binding, record);
  const retained = record.validationReceipts?.[binding.stage];
  const current = delegatedValidationReceipt(record, binding.stage, record.attempts[binding.stage], binding.validation, binding.editPermission);
  if (!retained || retained.sha256 !== binding.sha256 || current.sha256 !== binding.sha256) fail('delegated_validation_source_changed', 'The bounded correction lost its exact retained validation, Plan, palette, source or preceding units.');
}

// No lease expiry or status GET can authorize inference. An immutable request
// is saved before dispatch; completed raw output is saved before validation.
async function providerStage(action, stage, request, options) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  let record = (await store.read(action)).value, prior = record.attempts[stage];
  if (!prior && !request.input?.repair && !request.input?.motifRepairBinding && !isScoreOnlyCompositionAuthority(record.immutable.admission.authority) && (stage === 'palette' || stage.startsWith('unit:'))) {
    request = { ...request, instructions: `${request.instructions}\n${NATIVE_SCORE_AUTHORING_GUIDANCE}` };
  }
  if (prior) {
    if (prior.requestSha256 !== hash(request)) fail('delegated_stage_changed', 'The retained provider stage has different exact inputs; it cannot be replayed.');
    if (prior.status === 'completed') return prior;
    if (['armed', 'dispatched'].includes(prior.status) && Date.now() <= Date.parse(prior.startedAt) + providerObservationMs) fail('delegated_provider_in_progress', 'The exact saved provider attempt is still awaiting its completion receipt.');
    if (prior.status !== 'not_dispatched' || options.explicitContinue !== true) fail('delegated_provider_outcome_unknown', 'This exact provider stage was already admitted without a usable completion. Its request was not repeated.');
    record = await store.update(action, value => {
      if (value.attempts[stage]?.attemptId !== prior.attemptId || value.attempts[stage].status !== 'not_dispatched') fail('delegated_stage_changed', 'The retained unsent attempt changed before explicit continuation.');
      value.attemptHistory.push(structuredClone(value.attempts[stage])); delete value.attempts[stage]; value.error = null;
    });
  }
  assertCorrectionContext(record, request);
  await verifyOriginalSource(record, options); assertComposerDispatchEnabled();
  const owner = randomUUID(), ordinal = record.attemptHistory.filter(item => item.stage === stage).length;
  const attemptId = stableUuid(`delegated-composer-attempt:${action.id}:${stage}:${ordinal}`);
  record = await store.update(action, value => {
    if (value.attempts[stage]) return false;
    assertCorrectionContext(value, request);
    value.phase = stage === 'planning' ? 'planning' : ['palette', 'correction:palette:1'].includes(stage) ? 'palette' : 'units';
    value.attempts[stage] = { stage, attemptId, owner, status: 'armed', request: structuredClone(request), requestSha256: hash(request), startedAt: new Date().toISOString() };
  });
  if (record.attempts[stage].owner !== owner) fail('delegated_stage_owned', 'Another worker owns this retained provider stage. No request was repeated.');
  let generated;
  try {
    generated = await (options.invoke ?? invokePhaseALuna)({ ...request, beforeDispatch: async () => {
      const current = (await store.read(action)).value;
      assertCorrectionContext(current, request);
      await verifyOriginalSource(current, options);
      await store.update(action, value => {
        assertCorrectionContext(value, request);
        const attempt = value.attempts[stage];
        if (attempt.owner !== owner || attempt.status !== 'armed') fail('delegated_stage_fence_lost', 'The exact provider attempt no longer owns dispatch.');
        attempt.status = 'dispatched'; attempt.dispatchedAt = new Date().toISOString();
      });
    } });
  } catch (error) {
    const evidence = error.details?.evidence ?? null;
    const notDispatched = evidence?.outcome === 'not_dispatched' || evidence?.status === 'not_dispatched';
    await store.update(action, value => {
      const attempt = value.attempts[stage];
      if (attempt.owner !== owner || attempt.status === 'completed') return false;
      attempt.status = notDispatched ? 'not_dispatched' : 'outcome_unknown';
      attempt.failure = { code: error.code ?? 'composer_failed', message: String(error.message).slice(0, 1000), evidence };
      value.error = { status: notDispatched ? 'blocked' : 'outcome_unknown', canContinue: notDispatched && error.code !== 'composer_journal_capacity_exceeded',
        code: attempt.failure.code, message: error.code === 'composer_journal_capacity_exceeded' && notDispatched ? 'The exact request exceeded durable journal capacity before provider dispatch. Nothing was sent; this stage remains blocked until storage capacity is corrected.' : notDispatched ? 'The composer confirmed this attempt was not sent. Continue explicitly to admit a new attempt of the same retained request.' : 'The composer attempt has no confirmed usable completion. Its evidence is retained; no inference was repeated.' };
    });
    throw error;
  }
  record = await store.update(action, value => {
    const attempt = value.attempts[stage];
    if (attempt.owner !== owner || !['armed', 'dispatched'].includes(attempt.status)) fail('delegated_stage_fence_lost', 'The provider completion cannot replace another attempt.');
    attempt.completion = structuredClone(generated); attempt.completionSha256 = hash(generated);
    attempt.status = 'completed'; attempt.completedAt = new Date().toISOString();
  });
  return record.attempts[stage];
}

async function retainValidationReceipt(action, stage, attempt, error, options, editPermission = null) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  const current = (await store.read(action)).value;
  const receipt = delegatedValidationReceipt(current, stage, attempt, error, editPermission);
  const record = await store.update(action, value => {
    const exact = delegatedValidationReceipt(value, stage, value.attempts[stage], error, editPermission);
    if (exact.sha256 !== receipt.sha256) fail('delegated_validation_source_changed', 'The validation source changed before its correction was retained.');
    const previous = value.validationReceipts?.[stage];
    if (previous) {
      validateDelegatedValidationReceipt(previous, value);
      if (previous.sha256 !== receipt.sha256) fail('delegated_validation_source_changed', 'A different validation receipt already binds this source stage.');
      return false;
    }
    value.validationReceipts ??= {}; value.validationReceipts[stage] = receipt;
  });
  return { record, receipt: record.validationReceipts[stage] };
}

function inspectCorrection(original, successor, binding, validate) {
  let projectionReceipt = null;
  const checked = inspectDelegatedCompletion(successor, raw => {
    if (binding.editPermission) {
      const projected = projectDelegatedMetadataCorrection(original, successor, binding);
      const value = validate(projected.value);
      projectionReceipt = projected.projectionReceipt;
      return value;
    }
    assertDelegatedCorrectionEditPermission(original.completion.value, raw, binding.editPermission);
    return validate(raw);
  });
  return { ...checked, projectionReceipt };
}
async function retainMetadataProjection(action, receipt, binding, options) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  await verifyOriginalSource((await store.read(action)).value, options);
  return store.update(action, value => {
    assertCorrectionContext(value, { input: { repair: { binding } } });
    validateDelegatedMetadataProjectionReceipt(receipt, value);
    const previous = value.metadataProjectionReceipts?.[binding.stage];
    if (previous && hash(previous) !== hash(receipt)) fail('delegated_validation_source_changed', 'A different metadata projection already binds this musical stage.');
    if (previous) return false;
    value.metadataProjectionReceipts ??= {}; value.metadataProjectionReceipts[binding.stage] = receipt;
  });
}

// One known-completed invalid result may have one separately identified
// correction. Nothing here retries an ambiguous/missing provider completion.
function motifContinuationProof(record, original, motif) {
  return { version: 'delegated-motif-metadata-continuation-v1', sourceStage: original.stage,
    sourceAttemptId: original.attemptId, sourceRequestSha256: original.requestSha256, sourceCompletionSha256: original.completionSha256,
    correctionStage: motif.stage, correctionRequestSha256: hash(motif.request), actionSha256: record.actionSha256, immutableSha256: record.immutableSha256 };
}
function hasMotifContinuation(record, original, motif) {
  const entry = record.motifMetadataRecoveryReceipts?.[original.stage];
  if (!entry) return false;
  const { sha256, ...body } = entry;
  if (sha256 !== hash(body) || body.authorization !== 'explicit_continue' || hash(body.proof) !== hash(motifContinuationProof(record, original, motif))) fail('delegated_validation_source_changed', 'The saved Continue no longer matches this exact motif correction.');
  return true;
}

async function validatedProviderStage(action, specification, options) {
  const { stage, request, validate } = specification;
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  let record = (await store.read(action)).value;
  const exactRequest = retainedStageRequest(record, stage, request);
  const original = await providerStage(action, stage, exactRequest, options);
  const first = inspectDelegatedCompletion(original, validate);
  const correctionStage = delegatedCorrectionStage(stage);
  record = (await store.read(action)).value;
  if (first.valid) {
    if (record.attempts[correctionStage] || Object.keys(record.attempts).some(key => key.startsWith(`${stage}:motif_receipts:`))) fail('delegated_validation_changed', 'An existing correction cannot be silently discarded because a later validator accepts its predecessor.');
    return { attempt: original, value: first.value };
  }
  if (isCompositionMotifWireFailure(first.error)) throw new HttpError(409, first.error.code, first.error.message);
  const motif = specification.motifRepair?.(original);
  if (motif && !record.attempts[correctionStage]) {
    if ((request.input.authoringContractVersion ?? 1) < 3 && !options.explicitContinue && !hasMotifContinuation(record, original, motif) && !record.attempts[motif.stage]) {
      fail('delegated_motif_metadata_continue_required', 'The saved notes need one explicit recurring-idea metadata correction. Continue to preserve the notes and request only those links.');
    }
    const attempt = await providerStage(action, motif.stage, motif.request, options);
    assertRetainedDelegatedAttempt(attempt);
    const value = motif.validate(attempt.completion.value);
    value.motifReceiptCorrection.correctionAttemptId = attempt.attemptId;
    value.motifReceiptCorrection.correctionCompletionSha256 = attempt.completionSha256;
    return { attempt, value };
  }
  if (isCompositionMotifMetadataFailure(first.error) && !record.attempts[correctionStage]) throw new HttpError(409, first.error.code, first.error.message);
  const retained = await retainValidationReceipt(action, stage, original, first.error, options, first.editPermission);
  record = retained.record;
  const correction = compositionCorrectionRequest(request, original, retained.receipt);
  // A successor already admitted under an earlier contract retains its exact
  // request bytes. Only a never-admitted successor uses the latest schema.
  const exactCorrection = retainedStageRequest(record, correctionStage, correction);
  const attempt = await providerStage(action, correctionStage, exactCorrection, options);
  const checked = inspectCorrection(original, attempt, retained.receipt, validate);
  if (checked.valid) {
    if (checked.projectionReceipt) await retainMetadataProjection(action, checked.projectionReceipt, retained.receipt, options);
    return { attempt, value: checked.value, projectionReceipt: checked.projectionReceipt };
  }
  await retainValidationReceipt(action, correctionStage, attempt, checked.error, options, checked.editPermission);
  throw new HttpError(409, 'delegated_validation_correction_exhausted',
    `The saved ${stage} response and its one correction both failed validation. ${checked.error.message} Earlier musical work and both complete responses remain retained; no further composer call was made.`);
}

function retainedMaterialInputHash(record) {
  return hash({ actionSha256: record.actionSha256, immutableSha256: record.immutableSha256,
    planDocument: record.planDocument, planningReceipt: record.planningReceipt, palette: record.palette, units: record.units,
    references: record.references, derivedReferenceReceipts: record.derivedReferenceReceipts ?? [],
    scopeProof: record.scopeProof ?? null, extension: record.extension ?? null,
    attempts: record.attempts, validationReceipts: record.validationReceipts ?? {}, metadataProjectionReceipts: record.metadataProjectionReceipts ?? {}, ...(record.motifMetadataRecoveryReceipts ? { motifMetadataRecoveryReceipts: record.motifMetadataRecoveryReceipts } : {}), authoringAudits: record.authoringAudits ?? [] });
}
async function prepareRetainedDelegatedMaterial(record) {
  const { materializeDelegatedComposition } = await import('./delegated-composition-material.mjs');
  const admission = record.immutable.admission, original = record.immutable.baseRevision;
  const extending = ['append_occurrence', 'add_occurrence_parts'].includes(admission.scope.kind);
  let composition = null;
  if (admission.scope.kind !== 'occurrence_parts') {
    // The authority owns canonical UUID representation. Original provider units
    // and repository revision bytes remain unchanged; UUID identity is verified.
    composition = assembleCompositionV3({ planDocument: record.planDocument,
      planRevisionId: admission.authority.baseRevisionId, planSha256: hash(record.planDocument),
      runId: record.id, draftAuthority: admission.authority, planningReceipt: record.planningReceipt,
      extensionProof: record.extension?.extensionProof ?? null,
      referenceSetSha256: admission.authority.referenceSetSha256, units: record.units,
      title: extending ? original.document.composition.title : record.immutable.song.name });
    validateCompositionSourceLocks(composition, record.planDocument.musicalPlan, record.references);
  }
  return materializeDelegatedComposition({ action: record.action, admission,
    planDocument: admission.scope.kind === 'occurrence_parts' ? original.document : record.planDocument,
    planningReceipt: record.planningReceipt, units: record.units, composition,
    referenceSetSha256: admission.authority.referenceSetSha256, scopeProof: record.scopeProof,
    extensionProof: record.extension?.extensionProof, derivedReferenceReceipts: record.derivedReferenceReceipts ?? [], references: record.references });
}
function verifyRetainedUnitDerivations(record) {
  const occurrences = record.planDocument.musicalPlan.occurrences;
  if (record.units.length !== occurrences.length || new Set(record.units.map(unit => unit.occurrenceId)).size !== occurrences.length) fail('delegated_composition_material_changed', 'Complete checkpoint recovery requires every exact requested occurrence once.');
  for (const occurrence of occurrences) {
    if (record.extension && !record.extension.authorOccurrenceIds.includes(occurrence.id)) continue;
    const specification = unitAuthoringStage(record, occurrence), original = record.attempts[specification.stage];
    retainedStageRequest(record, specification.stage, specification.request);
    const first = inspectDelegatedCompletion(original, specification.validate);
    const successor = record.attempts[delegatedCorrectionStage(specification.stage)];
    let result = first, adoptedAttempt = successor ?? original;
    const motif = !first.valid && !successor ? specification.motifRepair?.(original) : null;
    const motifSuccessor = motif && record.attempts[motif.stage];
    if (motifSuccessor) {
      assertCorrectionContext(record, motif.request); assertRetainedDelegatedAttempt(motifSuccessor);
      if (motifSuccessor.requestSha256 !== hash(motif.request)) fail('delegated_validation_source_changed', 'The retained motif request differs from its exact evidence.');
      const value = motif.validate(motifSuccessor.completion.value);
      value.motifReceiptCorrection.correctionAttemptId = motifSuccessor.attemptId;
      value.motifReceiptCorrection.correctionCompletionSha256 = motifSuccessor.completionSha256;
      const audits = (record.authoringAudits ?? []).filter(item => item.occurrenceId === occurrence.id && item.motifReceiptCorrection);
      if (audits.length !== 1 || hash(audits[0].motifReceiptCorrection) !== hash(value.motifReceiptCorrection)) fail('delegated_validation_source_changed', 'The retained unit lost its exact recurring-idea correction provenance.');
      result = { valid: true, value }; adoptedAttempt = motifSuccessor;
    }
    if (successor) {
      if (first.valid) fail('delegated_validation_changed', 'An accepted unit cannot silently replace its retained correction.');
      const binding = delegatedValidationReceipt(record, specification.stage, original, first.error, first.editPermission);
      assertCorrectionContext(record, { input: { repair: { binding } } });
      retainedStageRequest(record, delegatedCorrectionStage(specification.stage), compositionCorrectionRequest(specification.request, original, binding));
      result = inspectCorrection(original, successor, binding, specification.validate);
      if (result.projectionReceipt && hash(record.metadataProjectionReceipts?.[specification.stage]) !== hash(result.projectionReceipt)) fail('delegated_validation_source_changed', 'The retained unit lost its exact metadata projection provenance.');
    }
    const unit = record.units.find(item => item.occurrenceId === occurrence.id);
    if (!result.valid || hash(result.value.unit) !== hash(unit)) fail('delegated_composition_material_changed', 'A retained unit differs from its exact completed authoring evidence. No unit was replaced.');
    const boundaryAudits = (record.authoringAudits ?? []).filter(item => item.occurrenceId === occurrence.id && Object.hasOwn(item, 'boundaryCompilation'));
    if (result.value.boundaryCompilation || boundaryAudits.length) {
      if (boundaryAudits.length !== 1 || boundaryAudits[0].attemptId !== adoptedAttempt.attemptId
          || hash(boundaryAudits[0].boundaryCompilation) !== hash(result.value.boundaryCompilation ?? null)) {
        fail('delegated_composition_material_changed', 'The retained boundary compilation differs from its exact completed source and scoped derivation.');
      }
    }
  }
}
async function retainedMaterialRecovery(record, options) {
  if (!['delegated_composition_material_changed', 'delegated_composition_extension_changed'].includes(record.error?.code) || record.material || record.publication || record.downstreamAction
      || !record.planDocument || !record.planningReceipt || !record.palette || pendingAuthoringStage(record)
      || !Object.values(record.attempts).length || Object.values(record.attempts).some(attempt => attempt.status !== 'completed')) return null;
  for (const attempt of Object.values(record.attempts)) assertRetainedDelegatedAttempt(attempt);
  await verifyOriginalSource(record, options);
  // This pure preparation checks the complete retained units, source locks,
  // authority, Plan and material hash. GET does not save or publish anything.
  verifyRetainedUnitDerivations(record);
  await prepareRetainedDelegatedMaterial(record);
  return { canContinue: true, recoveryKind: 'materialization_resume', recovery: 'All requested written sections are retained. Continue to save their validated composition checkpoint without repeating any composer request.' };
}

// A completed planning response may expose only its admitted delta. This read
// path proves exact source, original request and pure compilation; no provider,
// publication or lyric creation is permitted by a status observation.
async function retainedPlanningProjectionRecovery(record, options) {
  const admission = record.immutable.admission, original = record.immutable.baseRevision, a = record.attempts.planning;
  if (record.error?.code !== 'retained_composition_extension_invalid' || !['append_occurrence', 'add_occurrence_parts'].includes(admission.scope.kind)
    || record.planDocument || record.palette || record.units.length || record.material || record.publication || record.downstreamAction
    || Object.keys(record.attempts).length !== 1 || a?.status !== 'completed') return null;
  assertRetainedDelegatedAttempt(a);
  await verifyOriginalSource(record, options);
  const { request, sourceOutline, extensionVersion } = planningStageRequest(record);
  retainedStageRequest(record, 'planning', request);
  const planningReceipt = { kind: 'provider_planning', attemptId: a.attemptId, requestSha256: a.requestSha256, responseSha256: hash(a.completion.value) };
  const finalized = await (await import('./delegated-composition-lyrics.mjs')).finalizeDelegatedLyricReferences({ action: record.action, admission, planningReceipt,
    plannerResponse: a.completion.value, references: record.references, derivedReferenceReceipts: record.derivedReferenceReceipts ?? [],
    extensionPlanningVersion: extensionVersion, observeOnly: true });
  if (!finalized.extensionPlanningAudit) return null;
  const musicalPlan = validateMusicalPlan(finalized.musicalPlan, { references: finalized.references });
  validateCanonicalScoreOutline(musicalPlan, sourceOutline);
  const planDocument = { ...original.document, musicalPlan };
  const extension = compileRetainedCompositionExtension({ sourceDocument: original.document, planDocument, scope: admission.scope, planRevisionId: original.id, runId: record.id });
  if (admission.timingIntent.durationScope === 'whole_song') validateTiming(musicalPlan, admission.timingIntent);
  else {
    const target = musicalPlan.occurrences.find(item => item.id === extension.authorOccurrenceIds[0]);
    validateTiming({ durationSeconds: midiBeatNumber(midiSub(midiRational(renderedSeconds(musicalPlan, midiAdd(midiRational(target.startBeat), midiRational(target.durationBeats)))), midiRational(renderedSeconds(musicalPlan, target.startBeat)))) }, admission.timingIntent);
  }
  const projection = extensionPlanningReceipt({ sourceDocument: original.document, scope: admission.scope, plannerResponse: a.completion.value, musicalPlan, audit: finalized.extensionPlanningAudit, actionId: admission.authority.actionId, attemptId: a.attemptId });
  const next = paletteAuthoringStage({ ...record, planDocument, references: finalized.references, extension, units: extension.seedUnits });
  return { canContinue: true, recoveryKind: 'planning_projection',
    recovery: 'The saved proposal supplies a valid scoped extension while all inherited music stays exact. Continue to reuse that proposal without repeating planning.',
    receipt: { version: 'delegated-scoped-planning-recovery-v1', actionSha256: record.actionSha256, immutableSha256: record.immutableSha256,
      attemptId: a.attemptId, requestSha256: a.requestSha256, completionSha256: a.completionSha256, projection,
      extensionProofSha256: hash(extension.extensionProof), nextUnadmittedStage: { stage: next.stage, requestSha256: hash(next.request) }, planningRedispatchAllowed: false } };
}

// Pure provider-output inspection plus source reads only. Status observation
// never writes a validation receipt, creates a successor or invokes a model.
async function retainedAuthoringRecovery(record, options) {
  const specification = pendingAuthoringStage(record);
  if (!specification) return await retainedPlanningProjectionRecovery(record, options) ?? retainedMaterialRecovery(record, options);
  const { stage, request, validate } = specification, original = record.attempts[stage];
  if (original?.status !== 'completed') return null;
  retainedStageRequest(record, stage, request);
  const checked = inspectDelegatedCompletion(original, validate);
  const correctionStage = delegatedCorrectionStage(stage), successor = record.attempts[correctionStage];
  if (checked.valid) {
    if (successor || Object.keys(record.attempts).some(key => key.startsWith(`${stage}:motif_receipts:`))) return { canContinue: false, recovery: 'A saved successor already exists. Its state must be reconciled; the predecessor cannot replace it.' };
    await verifyOriginalSource(record, options);
    return { canContinue: true, recovery: 'The exact saved authoring response now validates. Continue to retain it without repeating that composer request.' };
  }
  if (isCompositionMotifWireFailure(checked.error)) return { canContinue: false, recovery: 'The saved response has invalid required recurring-idea metadata. Its notes remain saved; a whole-unit rewrite is not authorized by this metadata failure.' };
  const motif = specification.motifRepair?.(original);
  if (motif && !successor) {
    const saved = record.attempts[motif.stage];
    await verifyOriginalSource(record, options);
    if (!saved) return { canContinue: true, recoveryKind: 'motif_metadata', receipt: motifContinuationProof(record, original, motif), recovery: 'The notes are saved. Continue to request one bounded correction of their recurring-idea links, preserving every note and source.' };
    assertCorrectionContext(record, motif.request);
    if (saved.requestSha256 !== hash(motif.request)) fail('delegated_validation_source_changed', 'The saved motif correction request changed.');
    if (saved.status === 'completed') {
      try { assertRetainedDelegatedAttempt(saved); motif.validate(saved.completion.value); }
      catch (error) { return { canContinue: false, recoveryKind: 'motif_metadata', recovery: error.message }; }
      return { canContinue: true, recoveryKind: 'motif_metadata', recovery: 'The bounded recurring-idea correction is saved and validates. Continue to use those exact notes and links without another correction request.' };
    }
    return { canContinue: saved.status === 'not_dispatched', recoveryKind: 'motif_metadata', recovery: saved.status === 'not_dispatched' ? 'The one recurring-idea metadata correction was confirmed unsent. Continue to resume that exact request.' : 'The existing recurring-idea correction is awaiting a confirmed outcome; no second request will be sent.' };
  }
  if (isCompositionMotifMetadataFailure(checked.error) && !successor) return { canContinue: false, recovery: 'The saved recurring-idea metadata has no valid bounded correction target. The notes remain saved for review.' };
  const binding = delegatedValidationReceipt(record, stage, original, checked.error, checked.editPermission);
  const priorReceipt = record.validationReceipts?.[stage];
  if (priorReceipt && priorReceipt.sha256 !== binding.sha256) fail('delegated_validation_source_changed', 'The current pure validation result or musical source differs from its retained correction binding.');
  if (successor) {
    const correction = compositionCorrectionRequest(request, original, binding);
    retainedStageRequest(record, correctionStage, correction);
    if (successor.status === 'completed') {
      const corrected = inspectCorrection(original, successor, binding, validate);
      if (!corrected.valid) return { canContinue: false, recovery: 'The one completed correction supplies no valid permitted repair. Both outputs are retained; its correction budget is exhausted.' };
      await verifyOriginalSource(record, options);
      return { canContinue: true, recovery: corrected.projectionReceipt ? 'The saved correction supplies the permitted chord metadata repair. Continue to preserve the original music and adopt only that repair without another correction call.' : 'The exact completed correction is saved and valid. Continue to retain it; no correction request will be repeated.' };
    }
    if (successor.status !== 'not_dispatched') return { canContinue: false, recovery: 'The exact correction is pending or its outcome is unknown. It will not be dispatched again.' };
    await verifyOriginalSource(record, options);
    return { canContinue: true, recovery: 'The one bounded correction was confirmed not sent. Continue explicitly to resume that same correction stage.' };
  }
  await verifyOriginalSource(record, options);
  return { canContinue: true, recovery: `The completed ${stage} response failed validation. Continue to correct that exact saved stage once, preserving the Plan, shared ideas and earlier parts.` };
}

export async function observeDelegatedComposition(action, options = {}) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore(), found = await store.read(action);
  if (!found) fail('delegated_composition_missing', 'The admitted composer state is unavailable. The request has not been repeated.');
  const record = found.value, progress = publicProgress(record);
  if (!record.downstreamAction) {
    if (record.error) {
      try { const recovery = await retainedAuthoringRecovery(record, options); if (recovery) return { ...progress, ...recovery }; }
      catch (error) { return { ...progress, canContinue: false, blocker: error.message }; }
    }
    return progress;
  }
  const { observeConversationAudioAction } = await import('./conversation-audio-api.mjs');
  const child = await observeConversationAudioAction(record.downstreamAction, options);
  const { id, songId, baseRevisionId, requestMessageId, idempotencyKey, input, statusUrl, createdAt, label, kind, plan, requestedRole, ...state } = child;
  if (record.error && child.status === 'prepared') return { ...state, ...progress };
  return { ...state, ...progress, status: child.status,
    stage: ['succeeded', 'kept'].includes(child.status) ? 'candidate_saved' : child.status === 'prepared' ? 'audio_prepared' : 'audio_pending',
    canContinue: child.canContinue === true || child.status === 'prepared', blocker: child.blocker ?? null };
}

function validateTiming(plan, intent) {
  if (intent.maximumDurationSeconds !== null && plan.durationSeconds > intent.maximumDurationSeconds) fail('delegated_duration_changed', 'The authored Plan exceeds the owner maximum; no notation was cropped.');
  if (intent.requestedDurationSeconds !== null && Math.abs(plan.durationSeconds - intent.requestedDurationSeconds) > Math.max(1, intent.requestedDurationSeconds * .02)) fail('delegated_duration_changed', 'The authored Plan does not retain the requested duration. Its output is saved, not silently shortened or stretched.');
}

export async function executeDelegatedComposition(action, options = {}) {
  if (inflight.has(action.id)) return inflight.get(action.id);
  const task = advance(action, options).finally(() => inflight.delete(action.id));
  inflight.set(action.id, task); return task;
}
async function advance(action, options) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore();
  let record = (await store.read(action))?.value;
  if (!record) fail('delegated_composition_missing', 'The admitted composer run is missing.');
  let resumeMaterialOnly = record.materializationRecoveryReceipt?.kind === 'materialization_resume';
  if (record.error) {
    if (options.explicitContinue !== true) return observeDelegatedComposition(action, options);
    const recovery = await retainedAuthoringRecovery(record, options);
    if (!(recovery ? recovery.canContinue : record.error.canContinue)) return observeDelegatedComposition(action, options);
    resumeMaterialOnly ||= recovery?.recoveryKind === 'materialization_resume';
    const retainedErrorSha256 = hash(record.error), retainedInputSha256 = retainedMaterialInputHash(record);
    const recoveryBody = resumeMaterialOnly && !record.materializationRecoveryReceipt ? { version: 'delegated-materialization-resume-v1', kind: 'materialization_resume',
      actionSha256: record.actionSha256, immutableSha256: record.immutableSha256, sourceInputSha256: retainedInputSha256,
      retainedUnitsSha256: hash(record.units), originalError: structuredClone(record.error),
      originalRevisionRepresentation: record.immutable.baseRevision.id, canonicalRevisionRepresentation: record.immutable.admission.authority.baseRevisionId,
      authoringProviderDispatch: false } : null;
    record = await store.update(action, value => {
      if (hash(value.error) !== retainedErrorSha256 || retainedMaterialInputHash(value) !== retainedInputSha256) fail('delegated_composition_stale', 'The saved recovery source changed before continuation. No work was restarted.');
      if (recoveryBody) {
        const receipt = { ...recoveryBody, sha256: hash(recoveryBody) };
        if (value.materializationRecoveryReceipt && hash(value.materializationRecoveryReceipt) !== hash(receipt)) fail('delegated_composition_material_changed', 'A different materialization recovery already binds this request.');
        value.materializationRecoveryReceipt = receipt;
      }
      if (recovery?.recoveryKind === 'motif_metadata' && recovery.receipt) {
        const body = { authorization: 'explicit_continue', proof: structuredClone(recovery.receipt), priorError: structuredClone(value.error) };
        const receipt = { ...body, sha256: hash(body) }, stage = recovery.receipt.sourceStage;
        value.motifMetadataRecoveryReceipts ??= {};
        const prior = value.motifMetadataRecoveryReceipts[stage];
        if (prior && hash(prior.proof) !== hash(receipt.proof)) fail('delegated_validation_source_changed', 'A different motif continuation already binds this exact source.');
        value.motifMetadataRecoveryReceipts[stage] ??= receipt;
      }
      if (recovery?.recoveryKind === 'planning_projection') {
        const body = { version: 'delegated-planning-projection-authorization-v1', authorization: 'explicit_continue',
          proof: structuredClone(recovery.receipt), priorError: structuredClone(value.error) };
        const receipt = { ...body, sha256: hash(body) };
        if (value.planningRecoveryReceipt && hash(value.planningRecoveryReceipt) !== hash(receipt)) fail('delegated_composition_stale', 'The saved planning recovery cannot be replaced.');
        value.planningRecoveryReceipt = receipt;
      }
      value.error = null;
    });
  }
  const materialTools = await import('./delegated-composition-material.mjs');
  const lyricTools = await import('./delegated-composition-lyrics.mjs');
  const admission = record.immutable.admission, original = record.immutable.baseRevision;
  const extending = ['append_occurrence', 'add_occurrence_parts'].includes(admission.scope.kind);
  try {
  if (isScoreOnlyCompositionAuthority(admission.authority) && record.downstreamAction) fail('score_only_audio_forbidden', 'A score-only request cannot execute a recording child.');
  if (record.downstreamAction) {
    const { executeConversationAudioAction } = await import('./conversation-audio-api.mjs');
    await executeConversationAudioAction(record.downstreamAction, options);
    return observeDelegatedComposition(action, options);
  }
    if (resumeMaterialOnly && !record.material) {
      for (const attempt of Object.values(record.attempts)) assertRetainedDelegatedAttempt(attempt);
      verifyRetainedUnitDerivations(record);
    }
    if (!resumeMaterialOnly) {
    if (!record.planDocument) {
      await verifyOriginalSource(record, options);
      if (admission.sourcePlan && !extending) {
        const { compileScopedCompositionPlan } = await import('./composition-scoped-plan.mjs');
        const selected = compileScopedCompositionPlan({ planDocument: original.document, scope: admission.scope });
        validateTiming(selected.planDocument.musicalPlan, admission.timingIntent);
        record = await store.update(action, value => {
          value.planDocument = selected.planDocument; value.scopeProof = selected.scopeProof;
          value.planningReceipt = { kind: 'saved_plan_scope', sourcePlanSha256: hash(original.document), scopeProofSha256: selected.scopeProof.sha256 };
          value.references = structuredClone(admission.references); value.phase = 'plan_retained';
        });
      } else {
        if (!record.references) {
          const prepared = await lyricTools.prepareDelegatedLyricReferences({ action, admission, references: admission.references });
          record = await store.update(action, value => { value.references = prepared.references; value.derivedReferenceReceipts = prepared.derivedReferenceReceipts ?? []; });
        }
        const { request: planningRequest, sourceOutline, extensionVersion } = planningStageRequest(record);
        const attempt = await providerStage(action, 'planning', planningRequest, options);
        const finalized = await lyricTools.finalizeDelegatedLyricReferences({ action, admission,
          planningReceipt: { kind: 'provider_planning', attemptId: attempt.attemptId, requestSha256: attempt.requestSha256, responseSha256: hash(attempt.completion.value) },
          plannerResponse: attempt.completion.value, references: record.references, derivedReferenceReceipts: record.derivedReferenceReceipts ?? [], extensionPlanningVersion: extensionVersion ?? 0 });
        const musical = validateMusicalPlan(extending ? finalized.musicalPlan : bindPlanningOwnerInput(finalized.musicalPlan, { brief: admission.requestedMaterial.message,
          style: admission.requestedMaterial.message, songId: action.songId, baseRevisionId: original.id, requestMessageId: action.requestMessageId }), { references: finalized.references });
        validateCanonicalScoreOutline(musical, sourceOutline);
        if (!extending) validateTiming(musical, admission.timingIntent);
        if (admission.scope.kind === 'new_passage' && musical.occurrences.length !== 1) fail('delegated_scope_expanded', 'A new passage request must remain its single requested musical passage, not an invented future Song.');
        let planDocument = { ...original.document, musicalPlan: musical }, extension = null;
        if (extending) {
          extension = (await import('./composition-retained-extension.mjs')).compileRetainedCompositionExtension({
            sourceDocument: original.document, planDocument, scope: admission.scope, planRevisionId: original.id, runId: action.id });
          planDocument = extension.planDocument;
          if (admission.timingIntent.durationScope === 'whole_song') validateTiming(planDocument.musicalPlan, admission.timingIntent);
          else {
            const target = planDocument.musicalPlan.occurrences.find(item => item.id === extension.authorOccurrenceIds[0]);
            const start = renderedSeconds(planDocument.musicalPlan, target.startBeat);
            const end = renderedSeconds(planDocument.musicalPlan, midiAdd(midiRational(target.startBeat), midiRational(target.durationBeats)));
            validateTiming({ durationSeconds: midiBeatNumber(midiSub(midiRational(end), midiRational(start))) }, admission.timingIntent);
          }
        } else planDocument = validateSongPlanDocument(planDocument);
        const projection = extending ? extensionPlanningReceipt({ sourceDocument: original.document, scope: admission.scope,
          plannerResponse: attempt.completion.value, musicalPlan: musical, audit: finalized.extensionPlanningAudit, actionId: admission.authority.actionId, attemptId: attempt.attemptId }) : null;
        if (record.planningRecoveryReceipt && hash(projection) !== hash(record.planningRecoveryReceipt.proof.projection)) fail('delegated_composition_stale', 'The compiled Plan differs from its explicitly resumed projection.');
        record = await store.update(action, value => {
          value.planDocument = planDocument; value.references = finalized.references;
          if (extension) { value.extension = extension; value.units = extension.seedUnits; }
          value.derivedReferenceReceipts = finalized.derivedReferenceReceipts ?? [];
          value.planningReceipt = { kind: 'provider_planning', attemptId: attempt.attemptId, requestSha256: attempt.requestSha256, responseSha256: hash(attempt.completion.value), ...(projection ? { extensionPlanning: projection } : {}) };
          value.phase = 'plan_retained';
        });
      }
    }
    const plan = record.planDocument.musicalPlan;
    if (!record.palette) {
      const { value: palette } = await validatedProviderStage(action, paletteAuthoringStage(record), options);
      record = await store.update(action, value => { value.palette = palette; value.phase = 'units'; });
    }
    for (const occurrence of plan.occurrences) {
      if (record.units.some(item => item.occurrenceId === occurrence.id)) continue;
      if (record.extension && !record.extension.authorOccurrenceIds.includes(occurrence.id)) fail('delegated_extension_missing_seed', 'Existing music is missing its exact retained unit proof; it cannot be regenerated.');
      const { attempt, value: result, projectionReceipt } = await validatedProviderStage(action, unitAuthoringStage(record, occurrence), options);
      const unit = result.unit;
      record = await store.update(action, value => {
        if (value.units.some(item => item.occurrenceId === occurrence.id)) return false;
        if (projectionReceipt) {
          const binding = value.validationReceipts?.[projectionReceipt.stage];
          assertCorrectionContext(value, { input: { repair: { binding } } });
          validateDelegatedMetadataProjectionReceipt(projectionReceipt, value);
          if (hash(value.metadataProjectionReceipts?.[projectionReceipt.stage]) !== hash(projectionReceipt)) fail('delegated_validation_source_changed', 'The derived unit lost its retained metadata projection before adoption.');
        }
        value.units.push(unit); value.units.sort((a, b) => plan.occurrences.findIndex(item => item.id === a.occurrenceId) - plan.occurrences.findIndex(item => item.id === b.occurrenceId));
        value.authoringAudits ??= []; value.authoringAudits.push({ occurrenceId: occurrence.id,
          attemptId: attempt.attemptId,
          ...(projectionReceipt ? { sourceKind: 'validated_metadata_patch_projection', metadataProjectionSha256: projectionReceipt.sha256, sourceOutputSha256: projectionReceipt.originalOutputSha256, projectedOutputSha256: projectionReceipt.projectedOutputSha256, summary: 'Repaired chord metadata; original music preserved.' } : { sourceKind: 'provider_response' }), boundary: result.boundaryAudit, entryVoice: result.entryVoiceAudit, eventIdentity: result.eventIdentityAudit,
          ...(result.boundaryCompilation ? { boundaryCompilation: result.boundaryCompilation } : {}),
          ...(result.motifReceiptCorrection ? { motifReceiptCorrection: result.motifReceiptCorrection, sourceKind: 'validated_motif_receipt_projection' } : {}) });
      });
    }
    }
    const plan = record.planDocument.musicalPlan;
    if (!record.material) {
      await verifyOriginalSource(record, options);
      const materialInputSha256 = retainedMaterialInputHash(record);
      const material = await prepareRetainedDelegatedMaterial(record);
      record = await store.update(action, value => {
        if (retainedMaterialInputHash(value) !== materialInputSha256) fail('delegated_composition_material_changed', 'The exact retained authoring source changed before its checkpoint was saved.');
        if (value.material) {
          if (hash(value.material) !== hash(material)) fail('delegated_composition_material_changed', 'A different checkpoint already exists for this retained authoring source.');
          return false;
        }
        value.material = material; value.phase = 'material_saved';
      });
    }
    if (!record.publication) {
      const publication = await materialTools.publishDelegatedCompositionMaterial({ action, admission, material: record.material });
      record = await store.update(action, value => {
        value.publication = publication;
        if (isScoreOnlyCompositionAuthority(admission.authority)) value.scoreCompletion = delegatedScoreCompletionReceipt(value);
        value.phase = isScoreOnlyCompositionAuthority(admission.authority) ? 'score_saved' : 'audio_prepared';
      });
    }
    if (isScoreOnlyCompositionAuthority(admission.authority)) {
      if (record.downstreamAction) fail('score_only_audio_forbidden', 'A score-only request cannot own a recording child. Its saved score remains retained.');
      if (!record.scoreCompletion) record = await store.update(action, value => { value.scoreCompletion = delegatedScoreCompletionReceipt(value); value.phase = 'score_saved'; });
      return observeDelegatedComposition(action, options);
    }
    if (!record.downstreamAction) {
      const currentPlan = await (options.getSongPlan ?? getSongPlan)(action.songId);
      const revision = currentPlan?.currentRevision;
      if (!same(revision?.id, record.publication.publishedRevisionId) || hash(revision.document) !== record.publication.transition.publishedDocumentSha256) fail('delegated_checkpoint_stale', 'The Song changed after its saved draft checkpoint. Audio was not started against a different revision.');
      const [workbench, references] = await Promise.all([(options.workbench ?? listAudioWorkbench)(action.songId), (options.references ?? listMusicReferences)(action.songId)]);
      const audioContext = conversationAudioContext(workbench, revision.document, record.immutable.request.context, references, action.songId);
      const audioOccurrenceId = record.extension?.authorOccurrenceIds[0] ?? (admission.scope.kind === 'occurrence_parts' ? admission.scope.occurrenceIds[0] : null);
      const audioOccurrences = audioOccurrenceId ? plan.occurrences.filter(item => item.id === audioOccurrenceId) : plan.occurrences;
      const audioPartIds = new Set(audioOccurrences.flatMap(item => item.requiredPartIds).filter(id => admission.scope.kind !== 'occurrence_parts' || !admission.scope.partIds.length || admission.scope.partIds.includes(id)));
      const addedPart = admission.scope.kind === 'add_occurrence_parts' ? plan.parts.find(part => record.extension.authorScope.partIds.includes(part.id)) : null;
      if (admission.scope.kind === 'add_occurrence_parts' && record.extension.authorScope.partIds.length !== 1) fail('delegated_added_part_selection', 'Choose one newly authored part for its standalone interpretation; no part was picked arbitrarily.');
      const raw = { kind: 'generate_score_recording', label: 'Recording of the saved composed draft', plan: ['Interpret the exact saved requested score scope.'],
        requestedRole: addedPart?.id ?? 'whole song', style: String(plan.style), tempoBpm: null, durationSeconds: null,
        sourceAssetId: null, sourceRegionId: null, targetTempoBpm: null, pitchSemitones: null, timelineStartSeconds: null,
        contextReferenceId: null, targetAbc: null, lyrics: null, passageReplacement: null, mixEdits: [],
        instrumental: addedPart ? addedPart.kind !== 'vocal' : !plan.parts.some(part => audioPartIds.has(part.id) && part.kind === 'vocal'), blocker: null };
      const childRequestId = stableUuid(`delegated-score-child:${action.id}:${record.material.materialSha256}`);
      const child = compileConversationAudioAction({ raw, song: record.immutable.song, revision,
        request: { ...record.immutable.request, baseRevisionId: revision.id, requestKey: `delegated-score:${childRequestId}`,
          ...(audioOccurrenceId ? { planOccurrenceId: audioOccurrenceId } : {}) },
        requestMessageId: childRequestId, audioContext, references,
        scoreRealizationContext: { delegatedAuthority: admission.authority, materialTransition: record.publication.transition,
          planningReceipt: record.planningReceipt, sourceDocument: admission.sourceDocument } });
      if (addedPart) child.limitations = [...(child.limitations ?? []), 'This is a standalone interpretation of the newly written part with saved chord context. It is not an isolated stem or a waveform-matched overdub of the earlier recording.'];
      child.createdAt = action.createdAt;
      delete child.contentSha256; child.contentSha256 = hash(child);
      record = await store.update(action, value => {
        if (value.downstreamAction) {
          if (hash(value.downstreamAction) !== hash(child)) fail('delegated_audio_identity_changed', 'The saved score child already has different inputs.');
          return false;
        }
        value.downstreamAction = child; value.phase = 'audio_prepared';
      });
    }
    const { executeConversationAudioAction } = await import('./conversation-audio-api.mjs');
    await executeConversationAudioAction(record.downstreamAction, options);
    return observeDelegatedComposition(action, options);
  } catch (error) {
    const current = (await store.read(action)).value;
    if (['delegated_provider_in_progress', 'delegated_stage_owned', 'delegated_composition_busy'].includes(error.code)) return observeDelegatedComposition(action, options);
    if (!current.error) await store.update(action, value => { value.error = {
      status: error.code === 'delegated_provider_outcome_unknown' || Object.values(value.attempts).some(item => ['armed', 'dispatched'].includes(item.status)) ? 'outcome_unknown' : 'blocked',
      canContinue: error.code !== 'composer_journal_capacity_exceeded' && Number(error.status ?? error.statusCode) >= 500 && Object.values(value.attempts).every(item => item.status === 'completed'),
      code: error.code ?? 'delegated_composition_validation', message: String(error.message).slice(0, 1000) }; });
    return observeDelegatedComposition(action, options);
  }
}

export async function keepDelegatedComposition(action, options = {}) {
  const store = options.delegatedStore ?? configuredDelegatedCompositionStore(), record = (await store.read(action))?.value;
  if (!record?.downstreamAction || !record.publication) fail('delegated_audio_not_saved', 'The requested recording is not saved; the editable draft alone is not completion.');
  const { observeConversationAudioAction } = await import('./conversation-audio-api.mjs');
  const child = await observeConversationAudioAction(record.downstreamAction, options);
  if (!child.output || !['succeeded', 'kept'].includes(child.status)) fail('delegated_audio_not_saved', 'The required recording must finish saving before Keep.');
  const saved = await (options.keepConversationAudioCandidate ?? keepConversationAudioCandidate)({ songId: action.songId,
    actionId: record.downstreamAction.id, baseRevisionId: record.downstreamAction.baseRevisionId,
    action: record.downstreamAction, output: child.output });
  return { plan: saved.plan, action: { ...await observeDelegatedComposition(action, options), status: 'kept',
    keptRevisionId: saved.keptRevisionId, presentInCurrentRevision: saved.presentInCurrentRevision } };
}
