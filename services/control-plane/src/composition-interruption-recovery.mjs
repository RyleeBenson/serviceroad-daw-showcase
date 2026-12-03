import { HttpError, newId, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { planContentHash, referenceSetHash } from './musical-plan.mjs';

const HASH = /^[a-f0-9]{64}$/;
const STREAM_EVIDENCE_MAX_BYTES = 8 * 1024 * 1024;
const DECISION_FIELDS = [
  'schemaVersion', 'id', 'createdAt', 'disposition', 'intent', 'runId', 'songId', 'reviewId',
  'planRevisionId', 'planSha256', 'referenceSetSha256', 'currentStateSha256',
  'hadInterruptionDecisions', 'stage', 'occurrenceId', 'attemptId', 'attemptSha256',
  'prefixUnitIds', 'prefixUnitSha256s', 'prefixUnitsSha256', 'startedReceiptSha256',
  'failedReceiptSha256', 'reason', 'engineeringDecision', 'decisionSha256'
];

function reject(message, code = 'composition_interruption_unavailable') {
  throw new HttpError(409, code, message);
}

function sha(value) {
  return sha256Hex(stableJson(value));
}

function assertHash(value, label) {
  if (typeof value !== 'string' || !HASH.test(value)) reject(`${label} must be a lowercase SHA-256 digest.`);
}

function sameUuid(left, right) {
  try { return requireUuid(left, 'identity') === requireUuid(right, 'identity'); } catch { return false; }
}

function assertExactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== keys.length
      || Object.keys(value).some(key => !keys.includes(key))) {
    reject(`${label} has an unsupported shape.`, 'invalid_composition_interruption_decision');
  }
}

function cleanReason(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 2000) {
    reject('A short reason is required to acknowledge the interrupted section.');
  }
  return value.trim();
}

function authenticatedReceipt(receipt, { runId, attemptId, eventType }) {
  assertExactKeys(receipt, ['schemaVersion', 'runId', 'attemptId', 'eventType', 'payload', 'payloadSha256'], `${eventType} receipt`);
  if (receipt.schemaVersion !== 1 || receipt.runId !== runId || receipt.attemptId !== attemptId || receipt.eventType !== eventType) {
    reject(`The saved ${eventType} receipt does not belong to this exact composition attempt.`);
  }
  if (!receipt.payload || typeof receipt.payload !== 'object' || Array.isArray(receipt.payload)
      || receipt.payloadSha256 !== sha(receipt.payload)) {
    reject(`The saved ${eventType} receipt failed its payload integrity check.`);
  }
  return { receiptSha256: sha(receipt), payload: receipt.payload };
}

function normalizedInputIdentity(input, label) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject(`${label} is malformed.`);
  let runId, planRevisionId;
  try {
    runId = requireUuid(input.runId, `${label}.runId`);
    planRevisionId = requireUuid(input.planRevisionId, `${label}.planRevisionId`);
  } catch {
    reject(`${label} has invalid run or plan identity.`);
  }
  return { ...input, runId, planRevisionId };
}

function summarizeEvidence(evidence) {
  const summary = {};
  for (const key of ['correlationId', 'requestSha256', 'requestedModel', 'deployment', 'reasoningEffort', 'responseStream', 'streamEventCount', 'terminalSequenceNumber', 'maxOutputTokens', 'startedAt', 'dispatchedAt', 'completedAt', 'httpStatus', 'providerRequestId', 'responseId', 'model', 'resolvedModel', 'resolvedModelVersion', 'deploymentVerifiedAt', 'status', 'outcome']) {
    const value = evidence[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') summary[key] = value;
  }
  const usage = evidence.usage;
  if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
    const compact = {};
    for (const [target, ...aliases] of [['inputTokens', 'input_tokens', 'inputTokens'], ['outputTokens', 'output_tokens', 'outputTokens'], ['totalTokens', 'total_tokens', 'totalTokens'], ['cachedInputTokens', 'cached_input_tokens', 'cachedInputTokens'], ['reasoningTokens', 'reasoning_tokens', 'reasoningTokens']]) {
      const value = aliases.map(key => usage[key]).find(item => Number.isFinite(item));
      if (value !== undefined) compact[target] = value;
    }
    const inputDetails = usage.input_tokens_details || usage.inputTokensDetails;
    const outputDetails = usage.output_tokens_details || usage.outputTokensDetails;
    if (compact.cachedInputTokens === undefined && Number.isFinite(inputDetails?.cached_tokens ?? inputDetails?.cachedTokens)) compact.cachedInputTokens = inputDetails.cached_tokens ?? inputDetails.cachedTokens;
    if (compact.reasoningTokens === undefined && Number.isFinite(outputDetails?.reasoning_tokens ?? outputDetails?.reasoningTokens)) compact.reasoningTokens = outputDetails.reasoning_tokens ?? outputDetails.reasoningTokens;
    if (Object.keys(compact).length) summary.usage = compact;
  }
  const incomplete = evidence.incompleteDetails;
  if (incomplete && typeof incomplete === 'object' && typeof incomplete.reason === 'string') summary.incompleteReason = incomplete.reason.slice(0, 240);
  const providerError = evidence.providerError;
  if (providerError && typeof providerError === 'object') {
    summary.providerError = {};
    if (typeof providerError.code === 'string') summary.providerError.code = providerError.code.slice(0, 160);
    if (typeof providerError.message === 'string') summary.providerError.message = providerError.message.slice(0, 640);
  }
  if (evidence.output !== undefined) summary.providerOutputSha256 = sha(evidence.output);
  return summary;
}

function parseStreamFrames(text) {
  const frames = [];
  let eventName = null;
  let sawEventName = false;
  let dataLines = [];
  let lastSequenceNumber = -1;
  const flush = () => {
    if (!dataLines.length) {
      eventName = null;
      sawEventName = false;
      return;
    }
    let payload;
    try { payload = JSON.parse(dataLines.join('\n')); } catch { reject('The saved provider stream is not valid SSE evidence.'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.type !== 'string'
        || !payload.type || (sawEventName && eventName !== payload.type)
        || !Number.isSafeInteger(payload.sequence_number) || payload.sequence_number < 0) {
      reject('The saved provider stream has an invalid or mismatched event.');
    }
    if (payload.sequence_number <= lastSequenceNumber) {
      reject('The saved provider stream events are not in strictly increasing sequence order.');
    }
    lastSequenceNumber = payload.sequence_number;
    frames.push(payload);
    eventName = null;
    sawEventName = false;
    dataLines = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine;
    if (line === '') { flush(); continue; }
    if (line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      if (sawEventName && eventName !== value) reject('The saved provider stream has conflicting event names.');
      eventName = value;
      sawEventName = true;
    } else if (field === 'data') dataLines.push(value);
  }
  if (dataLines.length || sawEventName) reject('The saved provider stream ends with an incomplete event.');
  return frames;
}

function hasNonemptyOutputText(value) {
  if (Array.isArray(value)) return value.some(hasNonemptyOutputText);
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (['text', 'delta', 'refusal', 'transcript'].includes(key)
        && typeof child === 'string' && child.length > 0) return true;
    if (key === 'content' && typeof child === 'string' && child.length > 0) return true;
    if (child && typeof child === 'object' && hasNonemptyOutputText(child)) return true;
  }
  return false;
}

function assertNoReturnedOutput(frames) {
  for (const frame of frames) {
    if (frame.type.startsWith('response.output_text.') || frame.type.startsWith('response.refusal.')) {
      if (frame.type === 'response.output_text.delta' && typeof frame.delta !== 'string') {
        reject('The failed provider stream contains a malformed partial text event.');
      }
      if (frame.type === 'response.output_text.done' && typeof frame.text !== 'string') {
        reject('The failed provider stream contains a malformed completed text item.');
      }
      if (hasNonemptyOutputText(frame)) {
        reject('The failed provider stream contains partial returned text and needs deliberate output recovery.');
      }
    }
    if (frame.type === 'response.output_item.added' || frame.type === 'response.output_item.done') {
      const item = frame.item;
      if (!item || typeof item !== 'object' || Array.isArray(item)
          || !['reasoning', 'message'].includes(item.type)) {
        reject('The failed provider stream contains an unsupported output item.');
      }
      if (item.type === 'message') {
        if (item.content !== undefined && item.content !== null
            && !Array.isArray(item.content) && typeof item.content !== 'string') {
          reject('The failed provider stream contains malformed returned message content.');
        }
        if ((typeof item.content === 'string' && item.content.length > 0)
            || hasNonemptyOutputText(item.content)) {
          reject('The failed provider stream contains partial returned message text and needs deliberate output recovery.');
        }
      }
    }
    if ((frame.type === 'response.content_part.added' || frame.type === 'response.content_part.done')
        && frame.part && typeof frame.part === 'object'
        && !['reasoning', 'summary_text'].includes(frame.part.type)
        && hasNonemptyOutputText(frame.part)) {
      reject('The failed provider stream contains partial returned content and needs deliberate output recovery.');
    }
  }
}

function assertTerminalStreamFailure(evidence, { startedInput, startedInstructions }) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
      || evidence.outcome !== 'failed' || evidence.requestedModel !== 'gpt-6-luna'
      || evidence.reasoningEffort !== 'max' || evidence.httpStatus !== 200
      || evidence.responseStream !== true || !Number.isSafeInteger(evidence.maxOutputTokens) || evidence.maxOutputTokens <= 0
      || (evidence.resolvedModel !== undefined && evidence.resolvedModel !== null && evidence.resolvedModel !== 'gpt-6-luna')
      || (evidence.status !== undefined && evidence.status !== null)
      || evidence.terminalSequenceNumber !== undefined
      || Object.hasOwn(evidence, 'output')
      || typeof evidence.requestSha256 !== 'string' || !HASH.test(evidence.requestSha256)
      || typeof evidence.providerRequestId !== 'string' || !evidence.providerRequestId.trim()) {
    reject('Only a failed Luna max streaming response with authenticated request metadata can use this recovery path.');
  }
  const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
  const evidenceStartedAt = timestamp(evidence.startedAt);
  const dispatchedAt = timestamp(evidence.dispatchedAt);
  const completedAt = timestamp(evidence.completedAt);
  if (![evidenceStartedAt, dispatchedAt, completedAt].every(Number.isFinite)
      || dispatchedAt < evidenceStartedAt || completedAt < dispatchedAt) {
    reject('The failed provider response has invalid request timing evidence.');
  }
  let normalizedStarted, normalizedEvidence;
  try {
    normalizedStarted = normalizedInputIdentity(startedInput, 'The started request input');
    normalizedEvidence = normalizedInputIdentity(evidence.input, 'The failed request input');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    reject('The failed request input is malformed.');
  }
  if (stableJson(normalizedEvidence) !== stableJson(normalizedStarted)
      || typeof startedInstructions !== 'string' || !startedInstructions.trim()
      || evidence.instructions !== startedInstructions) {
    reject('The failed provider response does not match the exact started input and instructions.');
  }

  const providerError = evidence.providerError;
  const stream = evidence.stream;
  if (!providerError || typeof providerError !== 'object' || Array.isArray(providerError)
      || providerError.type !== 'server_error' || providerError.code !== 'server_error'
      || typeof providerError.message !== 'string' || !providerError.message.trim()
      || providerError.param !== null
      || !stream || typeof stream !== 'object' || Array.isArray(stream)
      || stream.terminalEventType !== null || stream.partialTruncated !== false
      || typeof stream.partialText !== 'string' || !stream.partialText.length
      || stream.partialText.length > STREAM_EVIDENCE_MAX_BYTES
      || typeof evidence.responseId !== 'string' || !evidence.responseId.trim()
      || stream.responseId !== evidence.responseId
      || !Number.isSafeInteger(evidence.streamEventCount) || evidence.streamEventCount < 2
      || stream.eventCount !== evidence.streamEventCount) {
    reject('The failed provider response is not a complete, bounded terminal stream-error receipt.');
  }
  const partialBytes = Buffer.from(stream.partialText, 'utf8');
  const partialHash = sha256Hex(partialBytes);
  if (partialBytes.byteLength > STREAM_EVIDENCE_MAX_BYTES
      || stream.byteCount !== partialBytes.byteLength || stream.partialByteCount !== partialBytes.byteLength
      || stream.sha256 !== partialHash || stream.partialSha256 !== partialHash) {
    reject('The failed provider stream bytes do not match their saved size and digest.');
  }
  const frames = parseStreamFrames(stream.partialText);
  if (frames.length !== evidence.streamEventCount || frames.at(-1)?.type !== 'error') {
    reject('The failed provider stream does not end with its saved error event.');
  }
  assertNoReturnedOutput(frames);
  if (frames.some(frame => ['error', 'response.completed', 'response.failed', 'response.incomplete'].includes(frame.type) && frame !== frames.at(-1))) {
    reject('The failed provider stream contains an earlier terminal event.');
  }
  const responseIds = new Set();
  for (const frame of frames) {
    if (frame.response && typeof frame.response.id === 'string') responseIds.add(frame.response.id);
  }
  if (responseIds.size !== 1 || !responseIds.has(evidence.responseId)
      || !frames.some(frame => frame.type === 'response.created' && frame.response?.id === evidence.responseId)) {
    reject('The failed provider stream does not identify the exact response in its request evidence.');
  }
  const terminal = frames.at(-1);
  if (stableJson(terminal.error) !== stableJson(providerError)) {
    reject('The failed provider error differs from its final stream event.');
  }
}

function deriveContext({ run, attemptId, startedReceipt, failedReceipt, allowedPersistedDecisionId = null, allowClaimedRun = false }) {
  if (!run || typeof run !== 'object' || !run.state || typeof run.state !== 'object') reject('The composition run state is unavailable.');
  const claimedRun = run.status === 'running' && typeof run.leaseToken === 'string' && run.leaseToken.trim().length > 0;
  if (!['review_required', 'cancelled'].includes(run.status) && !(allowClaimedRun && claimedRun)) {
    reject('Stop the run before acknowledging an interrupted section.');
  }

  let runId, songId, reviewId, planRevisionId;
  try {
    runId = requireUuid(run.id, 'runId');
    songId = requireUuid(run.songId, 'songId');
    reviewId = requireUuid(run.reviewId, 'reviewId');
    planRevisionId = requireUuid(run.state.baseRevisionId, 'baseRevisionId');
    requireUuid(attemptId, 'attemptId');
  } catch {
    reject('The run, plan, or attempt identity is invalid.');
  }

  const state = run.state;
  const planSha256 = state.planSha256;
  const referenceSetSha256 = state.referenceSetSha256;
  assertHash(planSha256, 'The approved plan pin');
  assertHash(referenceSetSha256, 'The approved reference-set pin');
  if (!state.planDocument || planContentHash(state.planDocument) !== planSha256
      || !Array.isArray(state.references) || referenceSetHash(state.references) !== referenceSetSha256) {
    reject('The approved plan or reference-set pin no longer matches the saved run.');
  }

  const plan = state.planDocument.musicalPlan;
  if (!plan || !Array.isArray(plan.occurrences) || !Array.isArray(state.units) || !Array.isArray(state.attempts)) {
    reject('The run does not contain an ordered approved plan and saved section prefix.');
  }
  const decisions = state.interruptionDecisions ?? [];
  if (!Array.isArray(decisions)) reject('The saved interruption decisions are malformed.');
  if (decisions.some(decision => decision?.attemptId === attemptId && decision?.id !== allowedPersistedDecisionId)) {
    reject('This attempt already has an interruption decision.');
  }

  const occurrenceIds = plan.occurrences.map(occurrence => occurrence?.id);
  if (occurrenceIds.some(id => typeof id !== 'string' || !id)
      || new Set(occurrenceIds).size !== occurrenceIds.length
      || state.units.length >= occurrenceIds.length
      || state.units.some((unit, index) => unit?.occurrenceId !== occurrenceIds[index])) {
    reject('Saved sections are not an exact prefix of the approved plan.');
  }
  const occurrenceId = occurrenceIds[state.units.length];
  const stage = `occurrence:${occurrenceId}`;
  const stageAttempts = state.attempts.filter(attempt => attempt?.stage === stage);
  const attempt = stageAttempts.at(-1);
  if (!attempt || attempt.id !== attemptId || attempt.status !== 'failed' || attempt.validationFailed === true
      || (attempt.output !== undefined && attempt.output !== null)
      || (attempt.evidence !== undefined && attempt.evidence !== null)) {
    reject('Only the latest failed, output-free attempt for the first missing section can be acknowledged.');
  }
  const possibleDispatches = stageAttempts.filter(item => item.status !== 'not_dispatched').length;
  if (possibleDispatches >= 2) reject('This section has no bounded retry remaining.');

  if (attempt.completedAt !== undefined || attempt.outputSha256 !== undefined
      || attempt.evidenceDurablyReconciled === true || attempt.recoveredFromLocalReceipt === true
      || attempt.revalidatedRetainedOutput === true || attempt.resolvedByAttemptId !== undefined) {
    reject('The saved attempt contains completion or recovery evidence and cannot use interruption recovery.');
  }

  const started = authenticatedReceipt(startedReceipt, { runId, attemptId, eventType: 'started' });
  const failed = authenticatedReceipt(failedReceipt, { runId, attemptId, eventType: 'failed' });
  const startedInput = started.payload.input;
  if (!startedInput || typeof startedInput !== 'object' || Array.isArray(startedInput)
      || !sameUuid(startedInput.runId, runId)
      || !sameUuid(startedInput.planRevisionId, planRevisionId)
      || startedInput.planSha256 !== planSha256 || startedInput.occurrenceId !== occurrenceId
      || typeof started.payload.instructions !== 'string' || !started.payload.instructions.trim()
      || typeof started.payload.leaseToken !== 'string' || !started.payload.leaseToken) {
    reject('The started receipt does not identify the exact approved missing section.');
  }
  if (!failed.payload.error || typeof failed.payload.error !== 'object'
      || (failed.payload.evidence !== null && (typeof failed.payload.evidence !== 'object' || Array.isArray(failed.payload.evidence)))
      || (failed.payload.output !== undefined && failed.payload.output !== null)
      || stableJson(failed.payload.error) !== stableJson(attempt.error)) {
    reject('The failed receipt is inconsistent with the output-free failed attempt.');
  }

  const hasTerminalStreamFailure = failed.payload.evidence !== null;
  if (hasTerminalStreamFailure) {
    if (attempt.error?.code !== 'composer_stream_failed'
        || attempt.error.message !== 'The composer provider reported an unrecoverable streaming error.') {
      reject('The saved provider evidence is not the supported terminal stream failure.');
    }
    assertTerminalStreamFailure(failed.payload.evidence, {
      startedInput,
      startedInstructions: started.payload.instructions
    });
    if (attempt.evidenceSummary === undefined || attempt.evidenceSummary === null
        || stableJson(attempt.evidenceSummary) !== stableJson(summarizeEvidence(failed.payload.evidence))) {
      reject('The failed provider evidence does not match the compact summary saved on the attempt.');
    }
  } else if (attempt.evidenceSummary !== undefined && attempt.evidenceSummary !== null) {
    reject('The saved attempt contains completion evidence and cannot use interruption recovery.');
  }

  const localEvents = attempt.evidenceRef?.localEvents;
  if (attempt.evidenceRef?.runId !== runId || attempt.evidenceRef?.attemptId !== attemptId
      || attempt.evidenceRef?.store !== 'composition-provider-evidence'
      || !Array.isArray(localEvents) || localEvents.length !== 2
      || localEvents.some(event => !['started', 'failed'].includes(event?.eventType))
      || !localEvents.some(event => event?.eventType === 'started' && event.payloadSha256 === startedReceipt.payloadSha256)
      || !localEvents.some(event => event?.eventType === 'failed' && event.payloadSha256 === failedReceipt.payloadSha256)
      || !Array.isArray(attempt.evidenceRef.providerAttemptEventIds)
      || attempt.evidenceRef.providerAttemptEventIds.length > 2) {
    reject('The run does not point to both exact local interruption receipts.');
  }

  const prefixUnitIds = state.units.map(unit => unit.occurrenceId);
  const prefixUnitSha256s = state.units.map(unit => sha(unit));
  const prefixUnitsSha256 = sha(prefixUnitSha256s);
  return {
    runId, songId, reviewId, planRevisionId, planSha256, referenceSetSha256,
    currentStateSha256: sha(state), hadInterruptionDecisions: Object.hasOwn(state, 'interruptionDecisions'),
    stage, occurrenceId, attempt, attemptSha256: sha(attempt), prefixUnitIds, prefixUnitSha256s,
    prefixUnitsSha256, startedReceiptSha256: started.receiptSha256, failedReceiptSha256: failed.receiptSha256
  };
}

function decisionCore(decision) {
  const { decisionSha256, ...core } = decision;
  return core;
}

function digestDecision(decision) {
  return sha(decisionCore(decision));
}

function buildDecision({ context, reason, engineeringDecision }) {
  const core = {
    schemaVersion: 1,
    id: newId(),
    createdAt: new Date().toISOString(),
    disposition: 'acknowledged_unknown_outcome',
    intent: 'retry_missing_stage_once',
    runId: context.runId,
    songId: context.songId,
    reviewId: context.reviewId,
    planRevisionId: context.planRevisionId,
    planSha256: context.planSha256,
    referenceSetSha256: context.referenceSetSha256,
    currentStateSha256: context.currentStateSha256,
    hadInterruptionDecisions: context.hadInterruptionDecisions,
    stage: context.stage,
    occurrenceId: context.occurrenceId,
    attemptId: context.attempt.id,
    attemptSha256: context.attemptSha256,
    prefixUnitIds: context.prefixUnitIds,
    prefixUnitSha256s: context.prefixUnitSha256s,
    prefixUnitsSha256: context.prefixUnitsSha256,
    startedReceiptSha256: context.startedReceiptSha256,
    failedReceiptSha256: context.failedReceiptSha256,
    reason: cleanReason(reason),
    engineeringDecision
  };
  const decision = { ...core, decisionSha256: sha(core) };
  return decision;
}

/**
 * Build an append-only decision to deliberately retry the first missing section
 * after an output-free failure. It records uncertainty; it never reclassifies
 * the original attempt as not dispatched.
 */
export function buildCompositionInterruptionDecision({ run, attemptId, startedReceipt, failedReceipt, reason, engineeringDecision = false }) {
  if (typeof engineeringDecision !== 'boolean') reject('engineeringDecision must be boolean.');
  const context = deriveContext({ run, attemptId, startedReceipt, failedReceipt });
  return buildDecision({ context, reason, engineeringDecision });
}

/**
 * Verify a proposed or persisted decision against the current run and both
 * authenticated local receipts. With requirePersisted=true, the decision must
 * be the final appended interruptionDecisions entry.
 */
export function validateCompositionInterruptionDecision({ run, decision, startedReceipt, failedReceipt, requirePersisted = false, allowClaimedRun = false }) {
  if (typeof requirePersisted !== 'boolean') reject('requirePersisted must be boolean.', 'invalid_composition_interruption_decision');
  if (typeof allowClaimedRun !== 'boolean' || (allowClaimedRun && !requirePersisted)) {
    reject('Claimed-run validation requires a persisted interruption decision.', 'invalid_composition_interruption_decision');
  }
  assertExactKeys(decision, DECISION_FIELDS, 'Interruption decision');
  if (decision.schemaVersion !== 1 || decision.disposition !== 'acknowledged_unknown_outcome'
      || decision.intent !== 'retry_missing_stage_once' || typeof decision.engineeringDecision !== 'boolean') {
    reject('The interruption decision does not authorize exactly one deliberate unknown-outcome retry.', 'invalid_composition_interruption_decision');
  }
  try { requireUuid(decision.id, 'decisionId'); } catch { reject('The interruption decision ID is invalid.', 'invalid_composition_interruption_decision'); }
  if (typeof decision.createdAt !== 'string' || !Number.isFinite(Date.parse(decision.createdAt))
      || decision.createdAt !== new Date(decision.createdAt).toISOString()) {
    reject('The interruption decision timestamp is invalid.', 'invalid_composition_interruption_decision');
  }
  const reason = cleanReason(decision.reason);
  if (reason !== decision.reason || decision.decisionSha256 !== digestDecision(decision)) {
    reject('The interruption decision failed its canonical digest check.', 'invalid_composition_interruption_decision');
  }

  const state = run?.state;
  const savedDecisions = state?.interruptionDecisions;
  let persisted = false;
  if (savedDecisions !== undefined) {
    if (!Array.isArray(savedDecisions)) reject('Saved interruption decision history is malformed.');
    const positions = savedDecisions.map((item, index) => item?.id === decision.id ? index : -1).filter(index => index >= 0);
    if (positions.length > 1) reject('The interruption decision is duplicated in run history.');
    if (positions.length === 1) {
      if (positions[0] !== savedDecisions.length - 1 || stableJson(savedDecisions.at(-1)) !== stableJson(decision)) {
        reject('The interruption decision was changed or is not the last appended record.');
      }
      persisted = true;
    }
  }
  if (requirePersisted && !persisted) reject('Persist the interruption decision before claiming the run.');
  if (persisted) {
    const priorState = structuredClone(state);
    priorState.interruptionDecisions = priorState.interruptionDecisions.slice(0, -1);
    if (!decision.hadInterruptionDecisions && priorState.interruptionDecisions.length === 0) delete priorState.interruptionDecisions;
    if (sha(priorState) !== decision.currentStateSha256) reject('The run changed after the interruption decision was reviewed.');
  }

  const context = deriveContext({
    run, attemptId: decision.attemptId, startedReceipt, failedReceipt,
    allowedPersistedDecisionId: persisted ? decision.id : null,
    allowClaimedRun: allowClaimedRun && persisted
  });
  const expected = {
    runId: context.runId, songId: context.songId, reviewId: context.reviewId,
    planRevisionId: context.planRevisionId, planSha256: context.planSha256,
    referenceSetSha256: context.referenceSetSha256, currentStateSha256: decision.currentStateSha256,
    hadInterruptionDecisions: decision.hadInterruptionDecisions, stage: context.stage,
    occurrenceId: context.occurrenceId, attemptId: context.attempt.id, attemptSha256: context.attemptSha256,
    prefixUnitIds: context.prefixUnitIds, prefixUnitSha256s: context.prefixUnitSha256s,
    prefixUnitsSha256: context.prefixUnitsSha256, startedReceiptSha256: context.startedReceiptSha256,
    failedReceiptSha256: context.failedReceiptSha256
  };
  for (const [key, value] of Object.entries(expected)) {
    if (stableJson(decision[key]) !== stableJson(value)) reject(`The interruption decision no longer matches the saved ${key}.`);
  }
  if (!persisted && context.currentStateSha256 !== decision.currentStateSha256) reject('The run changed after the interruption decision was reviewed.');
  if (decision.decisionSha256 !== digestDecision(decision)) reject('The interruption decision digest is invalid.', 'invalid_composition_interruption_decision');
  return { valid: true, persisted, decisionSha256: decision.decisionSha256, runId: context.runId, attemptId: context.attempt.id, stage: context.stage };
}
