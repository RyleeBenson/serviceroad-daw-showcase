import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';

export const AUDIO_PLAN_COMPOSITION_AUTHORITY_VERSION = 'audio-plan-step-composition-authority-v1';
const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'audio_plan_composition_authority_invalid', message); };
const digest = value => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('Retain the exact musical authority digest.'); };
const keys = (value, allowed) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(value, key))) fail('The musical step authority has missing or unknown fields.');
};
const scopeKinds = new Set(['new_passage', 'occurrence_parts', 'append_occurrence', 'add_occurrence_parts', 'perform_written_part']);
const referenceSetHash = references => hash(references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })).sort((a, b) => a.id.localeCompare(b.id)));

const scopeFail = (code, message) => { throw new HttpError(409, code, message); };

export function resolveAudioPlanMusicalOperation(operation, document) {
  const resolved = structuredClone(operation);
  for (const [dependency, field, value] of [
    ['targetMusicalStepId', 'occurrenceId', result => result.occurrenceIds?.length === 1 ? result.occurrenceIds[0] : null],
    ['partSourceStepId', 'partId', result => result.partId ?? null]
  ]) if (operation[dependency] != null) {
    const result = document.audioPlan?.stepStates?.find(item => item.stepId === operation[dependency])?.materialResult;
    if (!result || !value(result) || operation[field] !== null) scopeFail('audio_plan_musical_scope_pending', 'The earlier musical step must save its exact part and occurrence identities before this dependent scope is prepared.');
    resolved[field] = value(result);
  }
  return resolved;
}
export function audioPlanCompositionScope(rawOperation, document) {
  const operation = resolveAudioPlanMusicalOperation(rawOperation, document);
  const score = document.composition, plan = document.musicalPlan;
  const resolvedOccurrenceId = operation.occurrenceId;
  if (operation.scope === 'perform_written_part') {
    const part = score?.parts?.find(item => item.id === operation.partId);
    if (score?.schemaVersion !== 3 || !part || part.kind !== operation.partKind || !resolvedOccurrenceId
        || !score.events.some(event => event.occurrenceId === resolvedOccurrenceId && event.partId === part.id && event.kind !== 'rest')) scopeFail('audio_plan_written_part_required', 'Use the exact retained written part and occurrence; this realization never invents or rewrites notes.');
    return { kind: 'perform_written_part', occurrenceIds: [resolvedOccurrenceId], partIds: [part.id] };
  }
  if (operation.scope === 'append_occurrence') {
    if (score?.schemaVersion !== 3) scopeFail('audio_plan_musical_scope_required', 'Save the current musical passage before appending its next section. The first sound remains available.');
    if (operation.occurrenceId !== null) scopeFail('audio_plan_musical_scope_changed', 'Appending cannot replace a selected existing part or section.');
    return { kind: 'append_occurrence', occurrenceIds: [], partIds: [] };
  }
  if (score?.schemaVersion === 3) {
    if (!['add_part', 'current_passage'].includes(operation.scope) || operation.partId !== null && operation.scope !== 'add_part') scopeFail('audio_plan_musical_scope_changed', 'This step adds one independent part; existing notes use their explicit edit operation.');
    const occurrenceId = resolvedOccurrenceId ?? (score.occurrences.length === 1 ? score.occurrences[0].id : null);
    if (!occurrenceId || !score.occurrences.some(item => item.id === occurrenceId)) scopeFail('audio_plan_musical_occurrence_required', 'Choose the existing section for the new part; no unrelated section is selected.');
    const part = operation.partId === null ? null : score.parts.find(item => item.id === operation.partId);
    if (operation.partId !== null && (!part || part.kind !== operation.partKind || score.occurrences.find(item => item.id === occurrenceId).requiredPartIds.includes(part.id)
        || score.events.some(event => event.occurrenceId === occurrenceId && event.partId === part.id))) scopeFail('audio_plan_musical_part_exists', 'Use perform_written_part for retained notes. Adding an existing global part is allowed only where that part is absent.');
    return { kind: 'add_occurrence_parts', occurrenceIds: [occurrenceId], partIds: part ? [part.id] : [] };
  }
  if (score) scopeFail('audio_plan_musical_score_version', 'The current legacy score needs its existing explicit conversion path before this rational performance.');
  if (plan) {
    const occurrenceId = resolvedOccurrenceId ?? (plan.occurrences.length === 1 ? plan.occurrences[0].id : null);
    const occurrence = plan.occurrences.find(item => item.id === occurrenceId);
    const part = operation.partId ? plan.parts.find(item => item.id === operation.partId) : null;
    if (!occurrence || !part || part.kind !== operation.partKind || !occurrence.requiredPartIds.includes(part.id)) {
      scopeFail('audio_plan_musical_scope_required', 'Select one declared unwritten part in the existing Plan; this request cannot replace or reinvent its roster.');
    }
    if ((document.compositionDraftMaterial?.entries ?? []).some(entry => entry.units?.some(unit => unit.occurrenceId === occurrence.id
      && unit.events.some(event => event.partId === part.id)))) scopeFail('audio_plan_musical_material_exists', 'That written part is already retained. Use its saved material or explicit edit rather than composing it again.');
    return { kind: 'occurrence_parts', occurrenceIds: [occurrence.id], partIds: [part.id] };
  }
  if (operation.scope !== 'current_passage' || operation.occurrenceId !== null || operation.partId !== null) {
    scopeFail('audio_plan_musical_scope_required', 'Create the current requested passage before targeting an existing musical part.');
  }
  return { kind: 'new_passage', occurrenceIds: [], partIds: [] };
}


/** Integrity only. The canonical writer still authenticates the ORIGINAL user
 * message and replays this tuple against its locked current Song checkpoint.
 * A child action is not a new user message, and no digest grants permission. */
export function validateAudioPlanCompositionAuthority(value) {
  keys(value, ['version', 'kind', 'songId', 'actionId', 'requestMessageId', 'threadId', 'requestKey', 'requestSha256',
    'requestContentSha256', 'baseRevisionId', 'baseDocumentSha256', 'referenceSetSha256', 'sourceSelectionSha256',
    'protectionSha256', 'scope', 'timingIntent', 'lyricIntent', 'parentAudioPlan', 'authoritySha256']);
  if (value.version !== AUDIO_PLAN_COMPOSITION_AUTHORITY_VERSION || value.kind !== 'audio_plan_step_draft') fail('Unknown audio Plan musical authority.');
  for (const key of ['songId', 'actionId', 'requestMessageId', 'threadId', 'baseRevisionId']) requireUuid(value[key], key);
  for (const key of ['requestSha256', 'requestContentSha256', 'baseDocumentSha256', 'referenceSetSha256', 'sourceSelectionSha256', 'protectionSha256', 'authoritySha256']) digest(value[key]);
  if (typeof value.requestKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(value.requestKey)) fail('Retain the original owner request key.');
  keys(value.scope, ['kind', 'occurrenceIds', 'partIds']);
  if (!scopeKinds.has(value.scope.kind)) fail('Choose a bounded passage or retained occurrence/part scope.');
  for (const key of ['occurrenceIds', 'partIds']) {
    const ids = value.scope[key];
    if (!Array.isArray(ids) || ids.length > 128 || new Set(ids).size !== ids.length
        || ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(id))) fail('Musical scope needs exact bounded IDs.');
  }
  if (['new_passage', 'append_occurrence'].includes(value.scope.kind) && (value.scope.occurrenceIds.length || value.scope.partIds.length)
      || value.scope.kind === 'add_occurrence_parts' && (value.scope.occurrenceIds.length !== 1 || value.scope.partIds.length > 1)
      || value.scope.kind === 'perform_written_part' && (value.scope.occurrenceIds.length !== 1 || value.scope.partIds.length !== 1)
      || value.scope.kind === 'occurrence_parts' && value.scope.occurrenceIds.length !== 1) fail('The scope cannot invent or omit its exact musical destination.');
  keys(value.timingIntent, ['ownerText', 'durationScope', 'requestedDurationSeconds', 'maximumDurationSeconds', 'proposedDurationSeconds', 'durationProvenance', 'evidence']);
  if (typeof value.timingIntent.ownerText !== 'string' || !value.timingIntent.ownerText.trim() || value.timingIntent.ownerText.length > 12000
      || !['whole_song', 'requested_material'].includes(value.timingIntent.durationScope)
      || !['explicit_owner_seconds', 'explicit_owner_maximum', 'owner_text_unresolved', 'proposed_default', 'saved_plan'].includes(value.timingIntent.durationProvenance)
      || !Array.isArray(value.timingIntent.evidence) || value.timingIntent.evidence.some(span => typeof span !== 'string' || !value.timingIntent.ownerText.includes(span))) fail('Timing must retain the original owner text and truthful provenance.');
  for (const key of ['requestedDurationSeconds', 'maximumDurationSeconds', 'proposedDurationSeconds']) {
    const number = value.timingIntent[key];
    if (number !== null && (!Number.isFinite(number) || number <= 0 || number > 7200)) fail('The musical extent is outside the saved timing contract.');
  }
  keys(value.lyricIntent, ['writeOriginalLyrics', 'suppliedLyricsSha256']);
  if (value.lyricIntent.writeOriginalLyrics !== false || value.lyricIntent.suppliedLyricsSha256 !== null) fail('This source-instrument step authors no vocal lyrics.');
  const parent = value.parentAudioPlan;
  keys(parent, ['planId', 'planSha256', 'stepId', 'stepSha256', 'originalAuthoritySha256', 'originalBaseRevisionId', 'originalBaseDocumentSha256']);
  requireUuid(parent.planId, 'parent planId'); requireUuid(parent.originalBaseRevisionId, 'original baseRevisionId');
  for (const key of ['planSha256', 'stepSha256', 'originalAuthoritySha256', 'originalBaseDocumentSha256']) digest(parent[key]);
  if (typeof parent.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(parent.stepId)) fail('The original audio Plan step is required.');
  const { authoritySha256, ...body } = value;
  if (hash(body) !== authoritySha256) fail('The original owner or working musical checkpoint changed.');
  return structuredClone(value);
}

/** Recheck the typed parent step against a server-loaded CURRENT revision.
 * Original message verification remains at the existing SQL writer boundary. */
export function assertAudioPlanCompositionAuthoritySource(authority, { songId, revision, stepId = authority?.parentAudioPlan?.stepId }) {
  validateAudioPlanCompositionAuthority(authority);
  const state = revision?.document?.audioPlan, parent = authority.parentAudioPlan;
  const original = validateAudioPlanAuthority(state?.authority);
  const step = state.plan?.steps?.find(item => item.id === stepId);
  if (!same(songId, authority.songId) || !same(revision.id, authority.baseRevisionId) || hash(revision.document) !== authority.baseDocumentSha256
      || !same(state.planId, parent.planId) || !same(original.actionId, parent.planId) || original.authoritySha256 !== parent.originalAuthoritySha256
      || state.planSha256 !== parent.planSha256 || hash(state.plan) !== state.planSha256
      || !step || step.id !== parent.stepId || hash(step) !== parent.stepSha256 || step.operation.kind !== 'perform_composed_part'
      || !same(original.baseRevisionId, parent.originalBaseRevisionId) || original.baseDocumentSha256 !== parent.originalBaseDocumentSha256
      || !same(original.requestMessageId, authority.requestMessageId) || !same(original.threadId, authority.threadId)
      || original.requestKey !== authority.requestKey || original.requestSha256 !== authority.requestSha256
      || original.requestContentSha256 !== authority.requestContentSha256 || original.requestText !== authority.timingIntent.ownerText) fail('The composed material no longer belongs to this exact saved parent step and owner request.');
  if (stableJson(authority.scope) !== stableJson(audioPlanCompositionScope(step.operation, revision.document))) fail('The material scope no longer matches the actual selected parent operation and retained score.');
  const status = state.stepStates?.find(item => item.stepId === stepId);
  if (!status || status.status === 'kept') fail('A kept step cannot be rewritten by a dependent material checkpoint.');
  return { authority: structuredClone(authority), step: structuredClone(step), originalAuthority: original };
}

export function createAudioPlanCompositionAuthority({ parentAuthority, revision, stepId, scope, timingIntent,
  sourceSelectionSha256, protectionSha256, references }) {
  const original = validateAudioPlanAuthority(parentAuthority), state = revision?.document?.audioPlan;
  const step = state?.plan?.steps?.find(item => item.id === stepId);
  if (!step || state.authority.authoritySha256 !== original.authoritySha256 || state.planSha256 !== hash(state.plan)) fail('Save the exact parent Plan before authoring its dependent music.');
  if (!Array.isArray(references) || references.length > 128) fail('Retain the complete bounded reference set.');
  for (const reference of references) { requireUuid(reference.id, 'referenceId'); digest(reference.contentHash); }
  const parentAudioPlan = { planId: original.actionId, planSha256: state.planSha256, stepId, stepSha256: hash(step),
    originalAuthoritySha256: original.authoritySha256, originalBaseRevisionId: original.baseRevisionId, originalBaseDocumentSha256: original.baseDocumentSha256 };
  const actionId = stableUuid(`audio-plan-musical-material:${parentAudioPlan.planId}:${parentAudioPlan.planSha256}:${stepId}:${String(revision.id).toLowerCase()}`);
  const body = { version: AUDIO_PLAN_COMPOSITION_AUTHORITY_VERSION, kind: 'audio_plan_step_draft', songId: original.songId,
    actionId, requestMessageId: original.requestMessageId, threadId: original.threadId, requestKey: original.requestKey,
    requestSha256: original.requestSha256, requestContentSha256: original.requestContentSha256,
    baseRevisionId: requireUuid(revision.id, 'working revision'), baseDocumentSha256: hash(revision.document),
    referenceSetSha256: referenceSetHash(references), sourceSelectionSha256, protectionSha256,
    scope: structuredClone(scope), timingIntent: structuredClone(timingIntent), lyricIntent: { writeOriginalLyrics: false, suppliedLyricsSha256: null }, parentAudioPlan };
  const authority = validateAudioPlanCompositionAuthority({ ...body, authoritySha256: hash(body) });
  assertAudioPlanCompositionAuthoritySource(authority, { songId: original.songId, revision, stepId });
  return authority;
}
