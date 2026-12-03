import { sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { buildPhaseARequest, phaseAAudioPlanRequestBudget } from './phase-a-request-budget.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
// SQL returns Date objects; JSON readbacks expose ISO strings. Normalize only
// scheduler-row timestamps, never retained provider evidence or saved records.
const sqlTime = value => value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const unsettled = new Set(['pending', 'prepared', 'queued', 'running', 'armed', 'dispatched', 'active', 'outcome_unknown', 'recovery_required', 'reconciliation_required', 'interrupted', 'cancel_requested']);

function pendingControl(value) {
  return Object.entries(value ?? {}).some(([key, item]) => item != null && item !== false
    && /^(?:pending|worker|executionLease|ownerLease|continuation)|Lease$/.test(key));
}
function unsettledSource(value) {
  if (!value || typeof value !== 'object') return false;
  if (unsettled.has(value.status) || pendingControl(value)) return true;
  return Object.entries(value).some(([key, item]) => !['request', 'evidence', 'completion', 'receipt', 'binding'].includes(key)
    && item && typeof item === 'object' && unsettledSource(item));
}

/** This signature was emitted only after the historical SSE reader consumed EOF,
 * validated its sole terminal response, and rejected trailing/partial frames.
 * It is intentionally NOT a replacement for isCompleteComposerOutputLimit, and
 * supplies neither retry authority nor a financial settlement classification. */
function retainedOutputLimit(attempt) {
  const evidence = attempt.failure?.evidence, request = attempt.request;
  if (attempt.status !== 'outcome_unknown' || attempt.failure?.code !== 'composer_incomplete'
      || attempt.completion != null || attempt.completionSha256 != null
      || attempt.failureSha256 !== hash(attempt.failure) || attempt.requestSha256 !== hash(request)
      || !time(attempt.startedAt) || !time(attempt.dispatchedAt)
      || !time(evidence?.startedAt) || !time(evidence?.dispatchedAt) || !time(evidence?.completedAt)
      || Date.parse(attempt.startedAt) > Date.parse(evidence.startedAt)
      || Date.parse(evidence.startedAt) > Date.parse(attempt.dispatchedAt)
      || Date.parse(attempt.dispatchedAt) > Date.parse(evidence.dispatchedAt)
      || Date.parse(evidence.dispatchedAt) > Date.parse(evidence.completedAt)
      || evidence.httpStatus !== 200 || evidence.status !== 'incomplete' || evidence.outcome !== 'incomplete'
      || evidence.incompleteDetails?.reason !== 'max_output_tokens' || evidence.providerError !== null
      || evidence.transportError != null || evidence.responseRead != null
      || evidence.responseStream !== true || request.stream === false || request.content != null
      || evidence.terminalResponseComplete !== undefined && evidence.terminalResponseComplete !== true
      || evidence.terminalFailureCode !== undefined && evidence.terminalFailureCode !== 'composer_output_limit'
      || !uuid(evidence.correlationId) || !uuid(evidence.providerRequestId)
      || evidence.deployment !== 'serviceroad-coproducer-luna' || evidence.requestedModel !== 'gpt-6-luna'
      || evidence.resolvedModel !== 'gpt-6-luna' || evidence.model !== evidence.deployment
      || evidence.reasoningEffort !== 'max' || evidence.outputBudgetProfile !== request.outputBudgetProfile
      || evidence.instructions !== request.instructions || hash(evidence.input) !== hash(request.input)
      || typeof evidence.responseId !== 'string' || !/^resp_[A-Za-z0-9_-]{1,123}$/.test(evidence.responseId)
      || !Array.isArray(evidence.output)) return null;
  const stream = evidence.stream;
  if (!exact(stream, ['responseId', 'eventCount', 'terminalEventType', 'byteCount', 'sha256'])
      || stream.responseId !== evidence.responseId || stream.terminalEventType !== 'response.incomplete'
      || !digest(stream.sha256) || !Number.isSafeInteger(stream.byteCount) || stream.byteCount <= 0
      || !Number.isSafeInteger(stream.eventCount) || stream.eventCount < 2
      || evidence.streamEventCount !== stream.eventCount || evidence.terminalSequenceNumber !== stream.eventCount - 1) return null;
  const wire = phaseAAudioPlanRequestBudget(request, { deployment: evidence.deployment });
  const expected = buildPhaseARequest({ ...request, content: null, stream: true, maxOutputTokens: wire.maxOutputTokens, reasoningEffort: 'max' }, evidence.deployment);
  if (wire.requestSha256 !== evidence.requestSha256 || wire.maxOutputTokens !== evidence.maxOutputTokens
      || hash(evidence.responseFormat) !== hash(expected.text.format)
      || evidence.requestBudget?.requestSha256 !== evidence.requestSha256
      || evidence.requestCapacity?.requestSha256 !== evidence.requestSha256
      || evidence.usage?.output_tokens !== evidence.maxOutputTokens
      || !Number.isSafeInteger(evidence.usage.input_tokens) || evidence.usage.input_tokens < 0
      || evidence.usage.total_tokens !== evidence.usage.input_tokens + evidence.usage.output_tokens) return null;
  return evidence;
}

/** A parked outcome must close the latest scheduler epoch. Elapsed observation
 * deadlines and old planning outcomes are never proof that a worker settled. */
export function hasParkedTerminalAuthoringEpoch(action, records, completedAt) {
  if (!Array.isArray(records)) return false;
  const notices = records.filter(item => item.role === 'assistant' && item.kind === 'notice');
  const originals = notices.filter(item => same(item.context?.audioAction?.id, action.id));
  if (originals.length !== 1 || hash(originals[0].context.audioAction) !== hash(action)) return false;
  const original = originals[0];
  const bound = item => same(item.threadId, original.threadId) && same(item.context?.requestMessageId, action.requestMessageId);
  const resumes = notices.filter(item => bound(item) && same(item.context?.conversationAudioResume?.actionId, action.id));
  const owner = resumes.at(-1) ?? original;
  const wake = notices.filter(item => bound(item) && same(item.context?.conversationAudioObservation?.actionId, action.id)
    && same(item.context.conversationAudioObservation.ownerOutcomeEpoch, owner.id)
    && item.context.conversationAudioObservation.wake === true).at(-1);
  const epoch = wake ?? owner;
  const outcome = notices.filter(item => bound(item) && same(item.context?.conversationAudioOutcome?.actionId, action.id)).at(-1);
  const saved = outcome?.context.conversationAudioOutcome;
  const outcomeAt = sqlTime(outcome?.createdAt), epochAt = sqlTime(epoch.createdAt);
  return Boolean(saved && saved.status === 'outcome_unknown' && saved.canContinue === false
    && saved.error?.code === 'composer_incomplete' && !saved.output
    && (same(saved.outcomeEpoch, epoch.id) || saved.outcomeEpoch == null && !wake && !resumes.length)
    && Number.isFinite(outcomeAt) && Number.isFinite(epochAt) && outcomeAt >= epochAt
    && outcomeAt >= Date.parse(completedAt));
}

/** Optional, authenticated, read-only fresh-request observation. The original
 * status, incomplete bytes, continuation prohibition, and reservation stay as-is.
 * Conservatively limited to pre-render reinterpretation unit authoring. */
export function inspectAudioPlanTerminalObservation({ action, record, state, ownerSubject, records, continuation, locallyActive }) {
  try {
    if (locallyActive !== false || typeof ownerSubject !== 'string' || !ownerSubject
        || record?.immutable?.executionIdentity?.subject !== ownerSubject
        || action?.kind !== 'audio_plan' || action.input?.type !== 'audio_plan'
        || record?.version !== 1 || record.kind !== 'audio_plan' || record.id !== action.id || record.songId !== action.songId
        || !uuid(action.id) || !uuid(action.songId) || !uuid(action.requestMessageId)
        || record.actionSha256 !== hash(action) || record.actionSha256 !== hash(record.action)
        || record.immutableSha256 !== hash(record.immutable) || record.planSha256 !== hash(record.plan)
        || record.phase !== 'generating_step' || record.error?.status !== 'outcome_unknown'
        || record.error.code !== 'composer_incomplete' || record.error.canContinue !== false
        || state?.status !== 'outcome_unknown' || state.canContinue !== false || state.error?.code !== 'composer_incomplete'
        || state.activeStepId !== record.activeStepId || state.output || state.outputs?.length || state.childExecution
        || continuation && continuation.status !== 'settled' || pendingControl(record)
        || record.sourceSoundPreviews?.length || record.sourceSoundCandidates?.length) return null;
    const step = record.plan?.steps?.find(item => item.id === record.activeStepId), saved = record.steps?.[record.activeStepId], music = saved?.music;
    if (step?.operation?.kind !== 'reinterpret_recording' || saved?.status !== 'planned'
        || music?.version !== 'audio-plan-musical-work-v1' || music.planId !== record.id || music.stepId !== step.id
        || music.stage !== 'writing_reinterpretation' || music.stageSha256 !== hash(music.stage)
        || music.preparedMaterial || music.pendingPublication || music.performanceRequest || music.performanceOutput
        || pendingControl(music) || !music.sourceContext || music.sourcePreparation?.status !== 'ready'
        || music.sourceListeningGate?.status !== 'ready' || !music.sourceListening
        || !object(music.sourceListeningGate.entries) && !Array.isArray(music.sourceListeningGate.entries)
        || !Object.values(music.sourceListeningGate.entries).length
        || Object.values(music.sourceListeningGate.entries).some(entry => entry?.status !== 'ready')
        || ['sourceContext', 'sourcePreparation', 'sourceListeningGate', 'sourceListening'].some(key => music[`${key}Sha256`] !== hash(music[key]))
        || unsettledSource(music.sourcePreparation) || unsettledSource(music.sourceListeningGate)) return null;
    for (const value of Object.values(record.steps)) {
      if (pendingControl(value) || value.action || value.childActionId || value.output || value.rawOutput || value.mixRequest
          || value.reinterpretationResult || value.materialResult || value.acceptance
          || !['planned', 'blocked'].includes(value.status)) return null;
      if (value !== saved && value.music) return null;
    }
    const attempts = Object.entries(music.attempts ?? {}), unknown = attempts.filter(([, item]) => item.status !== 'completed');
    if (unknown.length !== 1) return null;
    const [stage, attempt] = unknown[0];
    if (!stage.startsWith(`reinterpret:${step.id}:`) || !/:[a-f0-9]{16}:unit:[^:]+$/.test(stage)
        || attempt.stage !== stage || attempt.budgetRecovery || attempt.budgetPredecessor
        || attempt.attemptId !== stableUuid(`audio-plan-musical-stage:v1:${record.id}:${step.id}:${stage}:${attempt.requestSha256}`)
        || attempt.request?.input?.currentStep?.id !== step.id || hash(attempt.request.input.currentStep) !== hash(step)
        || stage.split(':unit:')[1] !== attempt.request.input.occurrenceId && stage.split(':unit:')[1] !== sha256Hex(attempt.request.input.occurrenceId)) return null;
    const evidence = retainedOutputLimit(attempt);
    if (!evidence || !hasParkedTerminalAuthoringEpoch(action, records, evidence.completedAt)) return null;
    // Every other retained request is positively complete and predates the failed
    // unit. Neither another unknown attempt nor a later successor can borrow it.
    for (const prior of [...Object.values(record.attempts ?? {}), ...(record.attemptHistory ?? []), ...attempts.map(([, value]) => value)]) {
      if (prior === attempt) continue;
      // The parent planning journal never wrote attempt.completedAt. Its exact
      // retained successful provider evidence supplies that timestamp instead;
      // this compatibility applies only to the current top-level planner.
      const legacyPlanning = prior === record.attempts?.planning && !Object.hasOwn(prior, 'completedAt');
      const completedEvidence = prior.completion?.evidence;
      if (legacyPlanning && (completedEvidence?.status !== 'completed' || completedEvidence.outcome === 'unknown'
          || completedEvidence.transportError != null || completedEvidence.responseRead != null
          || !time(completedEvidence.dispatchedAt) || !time(completedEvidence.completedAt)
          || Date.parse(completedEvidence.completedAt) < Date.parse(completedEvidence.dispatchedAt))) return null;
      const completedAt = legacyPlanning ? completedEvidence.completedAt : prior.completedAt;
      if (prior.status !== 'completed' || !prior.completion || prior.failure || prior.requestSha256 !== hash(prior.request)
          || prior.completionSha256 !== hash(prior.completion) || !time(completedAt)
          || Date.parse(completedAt) > Date.parse(attempt.startedAt)) return null;
    }
    return { version: 'song-authoring-terminal-observation-v1', kind: 'composer_output_limit_terminal',
      songId: action.songId, actionId: action.id, activeStepId: step.id, attemptId: attempt.attemptId,
      responseId: evidence.responseId, requestSha256: attempt.requestSha256, recordSha256: hash(record), evidenceSha256: hash(evidence),
      outstandingExecution: false, observationOnly: true };
  } catch { return null; }
}
