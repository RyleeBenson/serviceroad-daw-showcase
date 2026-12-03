import { validateReinterpretationAuthority } from './audio-plan-reinterpretation-authority.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateAudioPlanCompositionAuthority } from './audio-plan-composition-authority.mjs';

export const DELEGATED_COMPOSITION_AUTHORITY_VERSION = 'owner-request-composition-draft-v1';
export const SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION = 'owner-request-composition-draft-v2';
export const isScoreOnlyCompositionAuthority = value => value?.version === SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION && value.executionIntent === 'score_only';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'composition_draft_authority_invalid', message); };
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const digest = (value, name) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(`${name} must retain an exact SHA-256 binding.`); return value; };
function object(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${name} has an unsupported shape.`);
  return value;
}
function ids(value, name) {
  if (!Array.isArray(value) || value.length > 128 || new Set(value).size !== value.length
    || value.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(id))) fail(`${name} requires bounded exact identifiers.`);
  return [...value];
}
export function validateDelegatedCompositionScope(value) {
  object(value, ['kind', 'occurrenceIds', 'partIds'], 'Draft scope');
  if (!['whole_song', 'new_passage', 'occurrence_parts', 'append_occurrence', 'add_occurrence_parts'].includes(value.kind)) fail('Choose a whole Song, new passage, explicit occurrence/part, or retained-score extension scope.');
  const occurrenceIds = ids(value.occurrenceIds, 'Occurrence scope'), partIds = ids(value.partIds, 'Part scope');
  if (value.kind === 'occurrence_parts' && !occurrenceIds.length) fail('Existing material requires an exact occurrence scope.');
  if (value.kind === 'add_occurrence_parts' && (occurrenceIds.length !== 1 || partIds.length > 1)) fail('A written-part extension needs one exact occurrence and at most one existing global part; new part IDs are not invented at admission.');
  if (!['occurrence_parts', 'add_occurrence_parts'].includes(value.kind) && (occurrenceIds.length || partIds.length)) fail('New-material authority cannot invent existing target identifiers.');
  return { kind: value.kind, occurrenceIds, partIds };
}
export function validateDelegatedTimingIntent(value) {
  object(value, ['ownerText', 'durationScope', 'requestedDurationSeconds', 'maximumDurationSeconds', 'proposedDurationSeconds', 'durationProvenance', 'evidence'], 'Timing intent');
  if (!['whole_song', 'requested_material'].includes(value.durationScope)) fail('Timing must identify whole-Song versus requested-material extent.');
  if (typeof value.ownerText !== 'string' || value.ownerText.length > 12000) fail('Retain the exact bounded owner timing text.');
  if (!['explicit_owner_seconds', 'explicit_owner_maximum', 'owner_text_unresolved', 'proposed_default', 'saved_plan'].includes(value.durationProvenance)) fail('Timing requires truthful owner/default provenance.');
  for (const key of ['requestedDurationSeconds', 'maximumDurationSeconds', 'proposedDurationSeconds']) {
    if (value[key] !== null && (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] <= 0 || value[key] > 7200)) fail(`${key} must be null or a positive bounded duration; nothing is truncated.`);
  }
  if (!Array.isArray(value.evidence) || value.evidence.length > 16 || value.evidence.some(item => typeof item !== 'string' || !value.ownerText.includes(item))) fail('Explicit timing evidence must be an exact span of the owner request.');
  if (value.durationProvenance.startsWith('explicit_owner') && !value.evidence.length) fail('An explicit owner duration requires its original textual evidence.');
  if (value.durationProvenance === 'proposed_default' && (value.requestedDurationSeconds !== null || value.maximumDurationSeconds !== null)) fail('A proposed default cannot become an explicit owner duration.');
  if (value.requestedDurationSeconds !== null && value.maximumDurationSeconds !== null && value.requestedDurationSeconds > value.maximumDurationSeconds) fail('The duration target exceeds the owner maximum.');
  return structuredClone(value);
}

/** Structural consistency only. A digest is not authentication. The admitted
 * conversation repository must supply the real owner request to create or
 * re-attest this authority; never accept this object from model/client JSON. */
export function validateDelegatedCompositionAuthority(value) {
  if (value?.kind === 'audio_plan_reinterpretation_draft') return validateReinterpretationAuthority(value);
  if (value?.kind === 'audio_plan_step_draft') return validateAudioPlanCompositionAuthority(value);
  object(value, ['version', 'kind', 'songId', 'actionId', 'requestMessageId', 'threadId', 'requestKey', 'requestSha256', 'requestContentSha256',
    'baseRevisionId', 'baseDocumentSha256', 'referenceSetSha256', 'sourceSelectionSha256', 'protectionSha256', 'scope', 'timingIntent', 'lyricIntent', 'authoritySha256', ...(value?.version === SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION ? ['executionIntent', 'audioExecution'] : [])], 'Draft authority');
  if (![DELEGATED_COMPOSITION_AUTHORITY_VERSION, SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION].includes(value.version) || value.kind !== 'owner_request_draft' || value.version === SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION && (value.executionIntent !== 'score_only' || value.audioExecution !== false)) fail('A real delegated draft authority is required.');
  for (const key of ['songId', 'actionId', 'requestMessageId', 'threadId', 'baseRevisionId']) requireUuid(value[key], key);
  if (typeof value.requestKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(value.requestKey)) fail('Draft authority requires the original idempotency key.');
  for (const key of ['requestSha256', 'requestContentSha256', 'baseDocumentSha256', 'referenceSetSha256', 'sourceSelectionSha256', 'protectionSha256']) digest(value[key], key);
  validateDelegatedCompositionScope(value.scope); validateDelegatedTimingIntent(value.timingIntent);
  object(value.lyricIntent, ['writeOriginalLyrics', 'suppliedLyricsSha256'], 'Lyric intent');
  if (typeof value.lyricIntent.writeOriginalLyrics !== 'boolean') fail('Lyric authoring permission must come from the owner request.');
  if (value.lyricIntent.suppliedLyricsSha256 !== null) digest(value.lyricIntent.suppliedLyricsSha256, 'Supplied lyric hash');
  const { authoritySha256, ...body } = value;
  if (digest(authoritySha256, 'Authority hash') !== hash(body)) fail('The draft authority changed after admission.');
  return value;
}

/** Inputs must come from the authenticated repository admission/readback, not
 * from a provider response. This function cannot authenticate a forged row. */
export function createDelegatedCompositionAuthority({ songId, actionId, admittedRequest, baseRevision, scope, timingIntent, lyricIntent,
  referenceSetSha256, sourceSelectionSha256, protectionSha256 }) {
  const { thread, message } = admittedRequest ?? {};
  const scoreOnly = message?.context?.compositionExecution === 'score_only';
  if (!thread || !message || !sameId(thread.songId, songId) || !sameId(message.threadId, thread.id)
    || message.role !== 'user' || message.kind !== 'request' || typeof message.content !== 'string'
    || !message.context?.conversationMode || (scoreOnly ? message.context.audioExecution !== false : message.context.audioExecution !== true)
    || !sameId(message.context.baseRevisionId, baseRevision?.id)) fail('Draft creation needs its exact persisted owner conversation request and source revision.');
  if (timingIntent.ownerText !== message.content) fail('Timing intent must retain this exact owner request, not a planner summary.');
  const body = { version: scoreOnly ? SCORE_ONLY_COMPOSITION_AUTHORITY_VERSION : DELEGATED_COMPOSITION_AUTHORITY_VERSION, kind: 'owner_request_draft',
    ...(scoreOnly ? { executionIntent: 'score_only', audioExecution: false } : {}),
    songId: requireUuid(songId, 'songId'), actionId: requireUuid(actionId, 'actionId'), requestMessageId: requireUuid(message.id, 'requestMessageId'),
    threadId: requireUuid(thread.id, 'threadId'), requestKey: message.context.requestKey, requestSha256: message.context.requestSha256,
    requestContentSha256: hash({ content: message.content, context: message.context }), baseRevisionId: requireUuid(baseRevision.id, 'baseRevisionId'),
    baseDocumentSha256: hash(baseRevision.document), referenceSetSha256, sourceSelectionSha256, protectionSha256,
    scope: validateDelegatedCompositionScope(scope), timingIntent: validateDelegatedTimingIntent(timingIntent), lyricIntent: structuredClone(lyricIntent) };
  return validateDelegatedCompositionAuthority({ ...body, authoritySha256: hash(body) });
}
export function assertDelegatedCompositionAuthorityBinding(authority, input) {
  validateDelegatedCompositionAuthority(authority);
  const expected = createDelegatedCompositionAuthority(input);
  if (stableJson(expected) !== stableJson(authority)) fail('The persisted request, source revision, references, protection or requested scope changed.');
  return authority;
}

export function validateDelegatedPlanningReceipt(value) {
  if (value?.kind === 'saved_plan_scope') {
    object(value, ['kind', 'sourcePlanSha256', 'scopeProofSha256'], 'Saved Plan selection receipt');
    digest(value.sourcePlanSha256, 'Source Plan hash'); digest(value.scopeProofSha256, 'Scope proof hash');
  } else {
    object(value, ['kind', 'attemptId', 'requestSha256', 'responseSha256', 'extensionPlanning'], 'Planning receipt');
    if (value.kind !== 'provider_planning') fail('Planning provenance must distinguish provider authoring from saved Plan selection.');
    requireUuid(value.attemptId, 'planning attemptId'); digest(value.requestSha256, 'Planning request hash'); digest(value.responseSha256, 'Planning response hash');
    if (value.extensionPlanning) { const { sha256, ...body } = value.extensionPlanning; if (sha256 !== hash(body) || body.version !== 'scoped-extension-planning-projection-v1' || body.rawResponseSha256 !== value.responseSha256) fail('The scoped planning projection lost its exact raw response binding.'); }
  }
  return value;
}

export function validateCompositionSourceDerivation(value, authority) {
  object(value, ['kind', 'baseRevisionId', 'sourceCompositionSha256', 'sourcePlanSha256', 'command', 'commandSha256',
    'resultPlanSha256', 'sourceAuthoritySha256', 'priorDerivationSha256', 'sha256'], 'Composition derivation');
  if (value.kind !== 'validated_rational_structure' || value.command?.type !== 'edit_rational_structure'
    || !['insert', 'replace', 'extend', 'reorder'].includes(value.command?.action)) fail('Only an explicitly replayable structural command can derive this Plan.');
  requireUuid(value.baseRevisionId, 'derivation baseRevisionId');
  for (const field of ['sourceCompositionSha256', 'sourcePlanSha256', 'commandSha256', 'resultPlanSha256', 'sourceAuthoritySha256']) digest(value[field], field);
  if (value.priorDerivationSha256 !== null) digest(value.priorDerivationSha256, 'Prior derivation');
  if (value.commandSha256 !== hash(value.command) || value.sourceAuthoritySha256 !== authority.authoritySha256) fail('The source command or original request authority changed.');
  const { sha256, ...body } = value;
  if (sha256 !== hash(body)) fail('The source derivation receipt changed.');
  return value;
}
export function validateCompositionExtensionProof(value, authority, planDocument) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !['canonical-retained-extension-v1', 'canonical-retained-extension-v2'].includes(value.version)) fail('Retained score extension requires its explicit versioned proof.');
  for (const field of ['sourceDocumentSha256', 'sourceCompositionSha256', 'sourcePlanSha256', 'planDocumentSha256']) digest(value[field], field);
  if (!['append_occurrence', 'add_occurrence_parts'].includes(authority.scope.kind)
    || stableJson(value.scope) !== stableJson(authority.scope)
    || value.sourceDocumentSha256 !== authority.baseDocumentSha256
    || value.runId?.toLowerCase() !== authority.actionId.toLowerCase()
    || value.planRevisionId?.toLowerCase() !== authority.baseRevisionId.toLowerCase()
    || planDocument !== null && value.planDocumentSha256 !== hash(planDocument)) fail('The extension differs from the exact requested source, scope or resulting Plan.');
  if (value.version === 'canonical-retained-extension-v2') {
    const occurrences = ids(value.authorOccurrenceIds, 'Extension occurrence scope'), parts = ids(value.authorPartIds, 'Extension part scope');
    if (authority.scope.kind !== 'add_occurrence_parts' || occurrences.length !== 1 || parts.length !== 1
      || stableJson(occurrences) !== stableJson(authority.scope.occurrenceIds)
      || authority.scope.partIds.length && stableJson(parts) !== stableJson(authority.scope.partIds)
      || !Array.isArray(value.motifBindings) || value.motifBindings.length < 1 || value.motifBindings.length > 128) fail('New-part motifs require one exact admitted section and authored part.');
    const seen = new Set(), plan = planDocument?.musicalPlan ?? planDocument;
    for (const binding of value.motifBindings) {
      object(binding, ['motifId', 'occurrenceId', 'partIds'], 'New-part motif binding');
      ids([binding.motifId], 'New motif identity');
      if (seen.has(binding.motifId) || binding.occurrenceId !== occurrences[0]
        || stableJson(ids(binding.partIds, 'New motif part scope')) !== stableJson(parts)) fail('New motifs must bind distinct identities to the exact authored section and part.');
      seen.add(binding.motifId);
      if (plan && (!plan.motifs?.some(motif => motif.id === binding.motifId)
        || !plan.occurrences?.some(occurrence => occurrence.id === binding.occurrenceId
          && occurrence.recurringIdeaIds?.includes(binding.motifId) && parts.every(id => occurrence.requiredPartIds.includes(id)))
        || !parts.every(id => plan.parts?.some(part => part.id === id)))) fail('The new motif binding differs from its exact staged Plan.');
    }
  } else if (Object.hasOwn(value, 'motifBindings')) fail('A legacy extension cannot claim new-part motif authority.');
  const { sha256, ...body } = value;
  if (sha256 !== hash(body)) fail('The retained extension proof changed.');
  return value;
}
/** Pure replay evidence, never fresh owner authority. The ordinary writer
 * must replay the command against its locked current source before accepting
 * changed provenance; a matching digest alone is insufficient. */
export function createCompositionSourceDerivation({ sourceComposition, baseRevisionId, command, planDocument }) {
  const sourcePlan = compositionSourcePlan(sourceComposition), authority = validateDelegatedCompositionAuthority(sourceComposition.provenance.draftAuthority);
  const body = { kind: 'validated_rational_structure', baseRevisionId: requireUuid(baseRevisionId, 'baseRevisionId'),
    sourceCompositionSha256: hash(sourceComposition), sourcePlanSha256: hash(sourcePlan), command: structuredClone(command),
    commandSha256: hash(command), resultPlanSha256: hash(planDocument), sourceAuthoritySha256: authority.authoritySha256,
    priorDerivationSha256: sourceComposition.provenance.sourceDerivation?.sha256 ?? null };
  return validateCompositionSourceDerivation({ ...body, sha256: hash(body) }, authority);
}

/** Read the immutable musical source without reclassifying draft authority as
 * reviewed authority. Review-only callers must use requireReviewed below. */
export function compositionSourcePlan(composition) {
  const provenance = composition?.provenance;
  if (!provenance) fail('The composition has no retained source Plan.');
  if (provenance.draftAuthority !== undefined || provenance.sourcePlanDocument !== undefined || provenance.snapshotOrigin !== undefined) {
    if (!['staged_plan_from_owner_request', 'derived_plan_from_owner_command'].includes(provenance.snapshotOrigin) || provenance.approvedPlanDocument !== undefined || provenance.planReviewId !== undefined) fail('Delegated material cannot claim an approved Plan or review identity.');
    const authority = validateDelegatedCompositionAuthority(provenance.draftAuthority);
    validateDelegatedPlanningReceipt(provenance.planningReceipt);
    if (provenance.sourceDerivation !== undefined) {
      const derivation = validateCompositionSourceDerivation(provenance.sourceDerivation, authority);
      if (provenance.snapshotOrigin !== 'derived_plan_from_owner_command' || !sameId(derivation.baseRevisionId, composition.sourcePlanRevisionId)
        || derivation.resultPlanSha256 !== hash(provenance.sourcePlanDocument)) fail('The source derivation does not identify this exact changed Plan and saved base.');
    } else if (provenance.snapshotOrigin !== 'staged_plan_from_owner_request' || !sameId(authority.baseRevisionId, composition.sourcePlanRevisionId)) fail('The delegated source revision must remain its real saved base anchor.');
    if (provenance.referenceSetSha256 !== authority.referenceSetSha256) fail('The draft source reference identity changed.');
    if (!provenance.sourcePlanDocument || typeof provenance.sourcePlanDocument !== 'object' || Array.isArray(provenance.sourcePlanDocument)) fail('Retain the exact staged source Plan snapshot.');
    if (provenance.extensionProof !== undefined) validateCompositionExtensionProof(provenance.extensionProof, authority, provenance.sourceDerivation ? null : provenance.sourcePlanDocument);
    else if (['append_occurrence', 'add_occurrence_parts'].includes(authority.scope.kind)) fail('A retained-score extension cannot drop its original-material proof.');
    return provenance.sourcePlanDocument;
  }
  if (!provenance.approvedPlanDocument || typeof provenance.approvedPlanDocument !== 'object') fail('The composition has no retained reviewed source Plan.');
  return provenance.approvedPlanDocument;
}
export function compositionAuthorityKind(composition) {
  compositionSourcePlan(composition);
  return composition.provenance.draftAuthority ? 'owner_request_draft' : 'reviewed_plan';
}
export function requireReviewedCompositionAuthority(composition) {
  if (compositionAuthorityKind(composition) !== 'reviewed_plan') fail('This operation requires its real reviewed Plan authority; a delegated draft cannot replace it.');
  return composition.provenance;
}
