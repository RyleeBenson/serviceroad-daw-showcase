import { HttpError, sha256Hex, stableJson } from './domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const terminal = new Set(['succeeded', 'failed', 'cancelled']);
const parked = new Set(['blocked', 'outcome_unknown']);
// A bounded UI observation window, not an execution timeout or retry permission.
export const AUDIO_PLAN_CONTINUATION_OBSERVATION_MS = 10 * 60 * 1000;

/** Read-only scheduling evidence. Never changes execution status/authority, wakes
 * a worker, or treats a changed musical checkpoint as execution settlement.
 * records retain SQL's CreatedAt, uniqueidentifier order; do not re-sort UUIDs. */
export function audioPlanContinuationObservation({ action, records, ownerSubject, now = Date.now() }) {
  const notices = records.filter(item => item.role === 'assistant' && item.kind === 'notice');
  const original = notices.find(item => same(item.context?.audioAction?.id, action.id)
    && same(item.context.audioAction.songId, action.songId)
    && same(item.context.audioAction.requestMessageId, action.requestMessageId));
  if (!original) return null;
  const bound = item => same(item.threadId, original.threadId)
    && same(item.context?.requestMessageId, action.requestMessageId);
  const resumes = notices.filter(item => bound(item) && same(item.context?.conversationAudioResume?.actionId, action.id));
  const latest = resumes.at(-1);
  const admitted = resumes.findLast(item => item.context?.audioPlanOwnerContinuation);
  if (!admitted) return null;
  const grant = admitted.context.audioPlanOwnerContinuation;
  const { continuationSha256, ...body } = grant;
  const target = grant.target, selection = grant.selection;
  if (grant.version !== 'audio-plan-owner-continuation-v1' || !same(grant.actionId, action.id)
      || !uuid(admitted.id) || !digest(grant.ownerKeySha256) || !digest(continuationSha256)
      || hash(body) !== continuationSha256 || ownerSubject && sha256Hex(ownerSubject) !== grant.ownerKeySha256
      || !target || !uuid(target.baseRevisionId) || !digest(target.recoverySha256)
      || target.previewId !== null && !uuid(target.previewId) || target.candidateId !== null && !uuid(target.candidateId)
      || selection !== null && (!selection || selection.stepId !== target.activeStepId || !uuid(selection.actionId))
      || !Number.isFinite(new Date(admitted.createdAt).getTime())) {
    throw new HttpError(409, 'audio_plan_continue_receipt_invalid', 'The saved continuation receipt could not be verified. Refresh its saved progress before another request.');
  }
  const createdAt = new Date(admitted.createdAt).toISOString();
  const observationDeadline = new Date(Date.parse(createdAt) + AUDIO_PLAN_CONTINUATION_OBSERVATION_MS).toISOString();
  const receipt = { version: 'audio-plan-continuation-observation-v1', resumeId: admitted.id,
    continuationSha256, targetSha256: hash(target), baseRevisionId: target.baseRevisionId,
    activeStepId: target.activeStepId, previewId: target.previewId, selection,
    createdAt, observationDeadline, observationOnly: true };
  // Source/timing decisions have their own exact receipts. A newer resume wins
  // even when it is not an owner Continue grant; never resurrect an older grant.
  if (latest !== admitted) return { ...receipt, status: 'settled', outcomeStatus: 'superseded', outcomeEpoch: latest.id };
  const wake = notices.filter(item => bound(item) && same(item.context?.conversationAudioObservation?.actionId, action.id)
    && same(item.context.conversationAudioObservation.ownerOutcomeEpoch, admitted.id)
    && item.context.conversationAudioObservation.wake === true).at(-1);
  const outcomeEpoch = wake?.id ?? admitted.id;
  const outcomes = notices.filter(item => bound(item) && same(item.context?.conversationAudioOutcome?.actionId, action.id));
  // These terminal states are action-global in the SQL unfinished-action
  // inventory. Preserve that existing rule without attributing an old terminal
  // receipt to a newer continuation's epoch. Parked outcomes remain epoch-local.
  const outcome = outcomes.findLast(item => terminal.has(item.context.conversationAudioOutcome.status)
    || same(item.context.conversationAudioOutcome.outcomeEpoch, outcomeEpoch)
      && parked.has(item.context.conversationAudioOutcome.status));
  if (outcome) return { ...receipt, status: 'settled', outcomeEpoch: outcome.context.conversationAudioOutcome.outcomeEpoch ?? null,
    effectiveOutcomeEpoch: outcomeEpoch, outcomeId: outcome.id,
    outcomeStatus: outcome.context.conversationAudioOutcome.status };
  return { ...receipt, status: now < Date.parse(observationDeadline) ? 'pending' : 'unconfirmed', outcomeEpoch };
}
