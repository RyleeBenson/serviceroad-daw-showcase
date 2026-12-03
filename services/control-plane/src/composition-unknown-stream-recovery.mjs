import { HttpError, newId, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { planContentHash, referenceSetHash } from './musical-plan.mjs';

const HASH = /^[a-f0-9]{64}$/;
const STREAM_EVIDENCE_MAX_BYTES = 8 * 1024 * 1024;
const DECISION_FIELDS = [
  'schemaVersion', 'id', 'createdAt', 'disposition', 'intent', 'runId', 'songId', 'reviewId',
  'planRevisionId', 'planSha256', 'referenceSetSha256', 'currentStateSha256',
  'hadUnknownStreamDecisions', 'stage', 'occurrenceId', 'attemptId', 'attemptSha256',
  'prefixUnitIds', 'prefixUnitSha256s', 'prefixUnitsSha256', 'startedReceiptSha256',
  'unknownReceiptSha256', 'requestSha256', 'responseId', 'streamSha256', 'streamByteCount',
  'streamEventCount', 'reason', 'engineeringDecision', 'decisionSha256'
];
const ATTACHMENT_FIELDS = [
  'schemaVersion', 'decisionId', 'decisionSha256', 'sourceAttemptId', 'retryAttemptId',
  'stage', 'occurrenceId', 'retryAttemptNumber', 'attachedAt', 'attachmentSha256'
];
const UNKNOWN_EVIDENCE_FIELDS = new Set([
  'outcome', 'requestedModel', 'resolvedModel', 'reasoningEffort', 'httpStatus', 'responseStream',
  'maxOutputTokens', 'requestSha256', 'providerRequestId', 'responseId', 'streamEventCount',
  'startedAt', 'dispatchedAt', 'completedAt', 'input', 'instructions', 'stream', 'transportError',
  'correlationId', 'deployment', 'rateLimitHeaders', 'responseFormat', 'retryAfter', 'model',
  'resolvedModelVersion', 'deploymentVerifiedAt', 'status', 'usage', 'incompleteDetails'
]);
const STREAM_FIELDS = new Set([
  'responseId', 'eventCount', 'terminalEventType', 'byteCount', 'sha256',
  'partialText', 'partialTruncated', 'partialSha256', 'partialByteCount'
]);
const SAFE_TRANSPORT_NAMES = new Set(['Error', 'TypeError', 'AbortError', 'TimeoutError', 'SocketError', 'FetchError',
  'ConnectTimeoutError', 'HeadersTimeoutError', 'BodyTimeoutError', 'RequestAbortedError', 'DOMException']);
const SAFE_TRANSPORT_CODES = new Set(['ABORT_ERR', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EPIPE',
  'ETIMEDOUT', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_ABORTED', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET']);

function reject(message, code = 'composition_unknown_stream_unavailable') {
  throw new HttpError(409, code, message);
}

function sha(value) { return sha256Hex(stableJson(value)); }

function assertHash(value, label) {
  if (typeof value !== 'string' || !HASH.test(value)) reject(`${label} must be a lowercase SHA-256 digest.`);
}

function sameUuid(left, right) {
  try { return requireUuid(left, 'identity') === requireUuid(right, 'identity'); } catch { return false; }
}

function assertExactKeys(value, keys, label, code = 'invalid_composition_unknown_stream_decision') {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) {
    reject(`${label} has an unsupported shape.`, code);
  }
}

function cleanReason(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 2000) {
    reject('A short reason is required to acknowledge the uncertain provider outcome.');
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
  const flush = () => {
    if (!dataLines.length) {
      if (sawEventName) reject('The saved provider stream contains an event name without event data.');
      eventName = null;
      sawEventName = false;
      return;
    }
    let payload;
    try { payload = JSON.parse(dataLines.join('\n')); } catch { reject('The saved provider stream is not valid SSE evidence.'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.type !== 'string'
        || !payload.type || !sawEventName || eventName !== payload.type
        || !Number.isSafeInteger(payload.sequence_number) || payload.sequence_number < 0) {
      reject('The saved provider stream has an invalid or mismatched event.');
    }
    if (payload.sequence_number !== frames.length) reject('The saved provider stream events are incomplete or out of sequence.');
    frames.push(payload);
    eventName = null;
    sawEventName = false;
    dataLines = [];
  };
  for (const line of text.split(/\r?\n/)) {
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
    else if (field !== 'id' && field !== 'retry') reject('The saved provider stream uses an unsupported SSE field.');
  }
  if (dataLines.length || sawEventName) reject('The saved provider stream ends with an incomplete event.');
  return frames;
}

function assertReasoningOnlyFrame(frame, index, responseId, itemLedger) {
  if (frame.type === 'response.created' || frame.type === 'response.in_progress') {
    if (index !== (frame.type === 'response.created' ? 0 : 1)) reject('The saved provider stream lifecycle is not in its expected order.');
    const response = frame.response;
    if (!response || typeof response !== 'object' || Array.isArray(response) || response.id !== responseId || response.status !== 'in_progress') {
      reject('The saved provider stream does not identify the exact in-progress response.');
    }
    if (response.output !== undefined && (!Array.isArray(response.output) || response.output.length !== 0)) {
      reject('The saved provider stream contains returned response output.');
    }
    if (response.output_text !== undefined && response.output_text !== null && response.output_text !== '') {
      reject('The saved provider stream contains returned response text.');
    }
    if (response.error !== undefined && response.error !== null) reject('The saved provider stream contains a terminal provider error.');
    return;
  }
  if (frame.type !== 'response.output_item.added' && frame.type !== 'response.output_item.done') {
    reject('The saved provider stream contains an unsupported event or a terminal event.');
  }
  if (index < 2) reject('Provider output items appeared before response initialization.');
  const item = frame.item;
  if (!item || typeof item !== 'object' || Array.isArray(item) || item.type !== 'reasoning'
      || typeof item.id !== 'string' || !item.id
      || Object.keys(item).some(key => !['id', 'type', 'content', 'encrypted_content', 'summary'].includes(key))
      || (item.content !== undefined && item.content !== null && (!Array.isArray(item.content) || item.content.length !== 0))
      || (item.summary !== undefined && item.summary !== null && (!Array.isArray(item.summary) || item.summary.length !== 0))
      || (item.encrypted_content !== undefined && typeof item.encrypted_content !== 'string')) {
    reject('The saved provider stream contains a non-reasoning or text-bearing output item.');
  }
  if (frame.type === 'response.output_item.added') {
    if (itemLedger.has(item.id)) reject('The saved provider stream duplicates a reasoning item identity.');
    itemLedger.set(item.id, false);
  } else {
    if (!itemLedger.has(item.id) || itemLedger.get(item.id)) reject('The saved provider stream has an unmatched reasoning completion event.');
    itemLedger.set(item.id, true);
  }
}

function assertInterruptedStream(evidence, { startedInput, startedInstructions }) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
      || evidence.outcome !== 'unknown' || evidence.requestedModel !== 'gpt-6-luna'
      || evidence.reasoningEffort !== 'max' || evidence.httpStatus !== 200
      || evidence.responseStream !== true || !Number.isSafeInteger(evidence.maxOutputTokens) || evidence.maxOutputTokens <= 0
      || (evidence.resolvedModel !== undefined && evidence.resolvedModel !== null && evidence.resolvedModel !== 'gpt-6-luna')
      || (evidence.status !== undefined && evidence.status !== null)
      || evidence.terminalSequenceNumber !== undefined || Object.hasOwn(evidence, 'output')
      || typeof evidence.requestSha256 !== 'string' || !HASH.test(evidence.requestSha256)
      || typeof evidence.providerRequestId !== 'string' || !evidence.providerRequestId.trim()) {
    reject('Only an authenticated Luna max streaming request with an unknown outcome can use this recovery path.');
  }
  const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
  const startedAt = timestamp(evidence.startedAt);
  const dispatchedAt = timestamp(evidence.dispatchedAt);
  const completedAt = timestamp(evidence.completedAt);
  if (![startedAt, dispatchedAt, completedAt].every(Number.isFinite) || dispatchedAt < startedAt || completedAt < dispatchedAt) {
    reject('The interrupted provider response has invalid request timing evidence.');
  }
  let normalizedStarted, normalizedEvidence;
  try {
    normalizedStarted = normalizedInputIdentity(startedInput, 'The started request input');
    normalizedEvidence = normalizedInputIdentity(evidence.input, 'The interrupted request input');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    reject('The interrupted request input is malformed.');
  }
  if (stableJson(normalizedEvidence) !== stableJson(normalizedStarted)
      || typeof startedInstructions !== 'string' || !startedInstructions.trim()
      || evidence.instructions !== startedInstructions) {
    reject('The interrupted provider response does not match the exact started input and instructions.');
  }
  const transportError = evidence.transportError;
  if (evidence.providerError !== undefined
      || (transportError !== undefined && transportError !== null && (
        typeof transportError !== 'object' || Array.isArray(transportError)
        || Object.keys(transportError).length === 0
        || Object.keys(transportError).some(key => !['name', 'code', 'causeName', 'causeCode'].includes(key))
        || Object.entries(transportError).some(([key, value]) => typeof value !== 'string' || !value.trim()
          || (['name', 'causeName'].includes(key) ? !SAFE_TRANSPORT_NAMES.has(value) : !SAFE_TRANSPORT_CODES.has(value)))
      ))
      || Object.keys(evidence).some(key => !UNKNOWN_EVIDENCE_FIELDS.has(key))) {
    reject('The saved response is not an output-free stream interruption.');
  }
  const stream = evidence.stream;
  if (!stream || typeof stream !== 'object' || Array.isArray(stream)
      || Object.keys(stream).length !== STREAM_FIELDS.size || Object.keys(stream).some(key => !STREAM_FIELDS.has(key))
      || stream.terminalEventType !== null || stream.partialTruncated !== false
      || typeof stream.partialText !== 'string' || !stream.partialText.length
      || !Number.isSafeInteger(evidence.streamEventCount) || evidence.streamEventCount < 3
      || stream.eventCount !== evidence.streamEventCount
      || typeof evidence.responseId !== 'string' || !evidence.responseId.trim()
      || stream.responseId !== evidence.responseId) {
    reject('The saved provider response does not contain a complete bounded nonterminal stream trace.');
  }
  const partialBytes = Buffer.from(stream.partialText, 'utf8');
  const partialHash = sha256Hex(partialBytes);
  if (partialBytes.byteLength > STREAM_EVIDENCE_MAX_BYTES) {
    reject('The saved provider stream exceeds the bounded evidence size.');
  }
  if (stream.byteCount !== partialBytes.byteLength || stream.partialByteCount !== partialBytes.byteLength
      || stream.sha256 !== partialHash || stream.partialSha256 !== partialHash) {
    reject('The saved provider stream bytes do not match their size and digest.');
  }
  const frames = parseStreamFrames(stream.partialText);
  if (frames.length !== evidence.streamEventCount || frames[0]?.type !== 'response.created'
      || frames.filter(frame => frame.type === 'response.created').length !== 1
      || frames.filter(frame => frame.type === 'response.in_progress').length !== 1
      || frames.at(-1)?.type === 'error'
      || frames.some(frame => ['response.completed', 'response.failed', 'response.incomplete'].includes(frame.type))) {
    reject('The saved provider stream is incomplete, terminal, or does not establish a response lifecycle.');
  }
  const ids = new Set();
  const itemLedger = new Map();
  for (const [index, frame] of frames.entries()) {
    if (frame.response && typeof frame.response.id === 'string') ids.add(frame.response.id);
    assertReasoningOnlyFrame(frame, index, evidence.responseId, itemLedger);
  }
  if (ids.size !== 1 || !ids.has(evidence.responseId)) reject('The saved provider stream references a different response identity.');
}

function deriveContext({ run, attemptId, startedReceipt, unknownReceipt, allowedPersistedDecisionId = null, allowClaimedRun = false }) {
  if (!run || typeof run !== 'object' || !run.state || typeof run.state !== 'object') reject('The composition run state is unavailable.');
  const claimedRun = run.status === 'running' && typeof run.leaseToken === 'string' && run.leaseToken.trim().length > 0;
  if (!['review_required', 'cancelled'].includes(run.status) && !(allowClaimedRun && claimedRun)) {
    reject('Stop the run before acknowledging an uncertain provider outcome.');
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
  assertHash(state.planSha256, 'The approved plan pin');
  assertHash(state.referenceSetSha256, 'The approved reference-set pin');
  if (!state.planDocument || planContentHash(state.planDocument) !== state.planSha256
      || !Array.isArray(state.references) || referenceSetHash(state.references) !== state.referenceSetSha256) {
    reject('The approved plan or reference-set pin no longer matches the saved run.');
  }
  const plan = state.planDocument.musicalPlan;
  if (!plan || !Array.isArray(plan.occurrences) || !Array.isArray(state.units) || !Array.isArray(state.attempts)) {
    reject('The run does not contain an ordered approved plan and saved section prefix.');
  }
  const decisions = state.unknownStreamDecisions ?? [];
  if (!Array.isArray(decisions)) reject('The saved unknown-stream decision history is malformed.');
  if (decisions.some(decision => decision?.attemptId === attemptId && decision?.id !== allowedPersistedDecisionId)) {
    reject('This provider attempt already has an unknown-stream decision.');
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
  const possibleDispatches = stageAttempts.filter(item => item.status !== 'not_dispatched').length;
  if (!attempt || attempt.id !== attemptId || attempt.status !== 'outcome_unknown' || attempt.validationFailed === true
      || (attempt.output !== undefined && attempt.output !== null)
      || (attempt.evidence !== undefined && attempt.evidence !== null)
      || attempt.error?.code !== 'composer_stream_interrupted'
      || possibleDispatches !== (attempt.attempt ?? -1) + 1 || possibleDispatches >= 2) {
    reject('Only the latest unknown, output-free attempt for the first missing section with one retry remaining can be acknowledged.');
  }
  if (attempt.completedAt !== undefined || attempt.outputSha256 !== undefined
      || attempt.evidenceDurablyReconciled === true || attempt.recoveredFromLocalReceipt === true
      || attempt.revalidatedRetainedOutput === true || attempt.resolvedByAttemptId !== undefined) {
    reject('The saved attempt contains completion or recovery evidence and cannot use unknown-outcome recovery.');
  }
  const started = authenticatedReceipt(startedReceipt, { runId, attemptId, eventType: 'started' });
  const unknown = authenticatedReceipt(unknownReceipt, { runId, attemptId, eventType: 'outcome_unknown' });
  assertExactKeys(started.payload, ['input', 'instructions', 'leaseToken'], 'Started request payload');
  assertExactKeys(unknown.payload, ['error', 'evidence', 'output'], 'Unknown-outcome payload');
  const startedInput = started.payload.input;
  if (!startedInput || typeof startedInput !== 'object' || Array.isArray(startedInput)
      || !sameUuid(startedInput.runId, runId) || !sameUuid(startedInput.planRevisionId, planRevisionId)
      || startedInput.planSha256 !== state.planSha256 || startedInput.occurrenceId !== occurrenceId
      || typeof started.payload.instructions !== 'string' || !started.payload.instructions.trim()
      || typeof started.payload.leaseToken !== 'string' || !started.payload.leaseToken) {
    reject('The started receipt does not identify the exact approved missing section.');
  }
  const evidence = unknown.payload.evidence;
  if (!unknown.payload.error || typeof unknown.payload.error !== 'object' || Array.isArray(unknown.payload.error)
      || (unknown.payload.output !== undefined && unknown.payload.output !== null)
      || !evidence || typeof evidence !== 'object' || Array.isArray(evidence)
      || stableJson(unknown.payload.error) !== stableJson(attempt.error)) {
    reject('The unknown-outcome receipt is inconsistent with the saved output-free attempt.');
  }
  assertInterruptedStream(evidence, { startedInput, startedInstructions: started.payload.instructions });
  if (!attempt.evidenceSummary || stableJson(attempt.evidenceSummary) !== stableJson(summarizeEvidence(evidence))) {
    reject('The interrupted provider evidence does not match the compact summary saved on the attempt.');
  }
  const localEvents = attempt.evidenceRef?.localEvents;
  if (attempt.evidenceRef?.runId !== runId || attempt.evidenceRef?.attemptId !== attemptId
      || attempt.evidenceRef?.store !== 'composition-provider-evidence'
      || !Array.isArray(localEvents) || localEvents.length !== 2
      || localEvents.some(event => !['started', 'outcome_unknown'].includes(event?.eventType))
      || !localEvents.some(event => event?.eventType === 'started' && event.payloadSha256 === startedReceipt.payloadSha256)
      || !localEvents.some(event => event?.eventType === 'outcome_unknown' && event.payloadSha256 === unknownReceipt.payloadSha256)
      || !Array.isArray(attempt.evidenceRef.providerAttemptEventIds)
      || attempt.evidenceRef.providerAttemptEventIds.length > 2
      || attempt.evidenceRef.providerAttemptEventIds.some(id => typeof id !== 'string' || !id)) {
    reject('The run does not point to both exact local unknown-outcome receipts.');
  }
  const prefixUnitIds = state.units.map(unit => unit.occurrenceId);
  const prefixUnitSha256s = state.units.map(unit => sha(unit));
  return {
    runId, songId, reviewId, planRevisionId, planSha256: state.planSha256,
    referenceSetSha256: state.referenceSetSha256, currentStateSha256: sha(state),
    hadUnknownStreamDecisions: Object.hasOwn(state, 'unknownStreamDecisions'),
    stage, occurrenceId, attempt, attemptSha256: sha(attempt), prefixUnitIds,
    prefixUnitSha256s, prefixUnitsSha256: sha(prefixUnitSha256s),
    startedReceiptSha256: started.receiptSha256, unknownReceiptSha256: unknown.receiptSha256,
    requestSha256: evidence.requestSha256, responseId: evidence.responseId,
    streamSha256: evidence.stream.sha256, streamByteCount: evidence.stream.byteCount,
    streamEventCount: evidence.streamEventCount
  };
}

function decisionCore(decision) {
  const { decisionSha256: _ignored, ...core } = decision;
  return core;
}

function digestDecision(decision) { return sha(decisionCore(decision)); }

function assertDecisionShape(decision) {
  assertExactKeys(decision, DECISION_FIELDS, 'Unknown-stream decision');
  if (decision.schemaVersion !== 1 || decision.disposition !== 'acknowledged_unknown_outcome'
      || decision.intent !== 'retry_missing_stage_once' || typeof decision.engineeringDecision !== 'boolean') {
    reject('The unknown-stream decision does not authorize exactly one deliberate retry.', 'invalid_composition_unknown_stream_decision');
  }
  try { requireUuid(decision.id, 'decisionId'); } catch { reject('The unknown-stream decision ID is invalid.', 'invalid_composition_unknown_stream_decision'); }
  if (typeof decision.createdAt !== 'string' || !Number.isFinite(Date.parse(decision.createdAt))
      || decision.createdAt !== new Date(decision.createdAt).toISOString()) {
    reject('The unknown-stream decision timestamp is invalid.', 'invalid_composition_unknown_stream_decision');
  }
  if (typeof decision.reason !== 'string' || cleanReason(decision.reason) !== decision.reason
      || decision.decisionSha256 !== digestDecision(decision)) {
    reject('The unknown-stream decision failed its canonical digest check.', 'invalid_composition_unknown_stream_decision');
  }
  for (const key of ['planSha256', 'referenceSetSha256', 'currentStateSha256', 'attemptSha256', 'prefixUnitsSha256',
    'startedReceiptSha256', 'unknownReceiptSha256', 'requestSha256', 'streamSha256']) assertHash(decision[key], `Unknown-stream decision ${key}`);
  if (!Array.isArray(decision.prefixUnitIds) || !Array.isArray(decision.prefixUnitSha256s)
      || decision.prefixUnitIds.length !== decision.prefixUnitSha256s.length
      || decision.prefixUnitSha256s.some(value => !HASH.test(value))
      || sha(decision.prefixUnitSha256s) !== decision.prefixUnitsSha256
      || !Number.isSafeInteger(decision.streamByteCount) || decision.streamByteCount <= 0 || decision.streamByteCount > STREAM_EVIDENCE_MAX_BYTES
      || !Number.isSafeInteger(decision.streamEventCount) || decision.streamEventCount < 3
      || typeof decision.responseId !== 'string' || !decision.responseId.trim()
      || typeof decision.hadUnknownStreamDecisions !== 'boolean') {
    reject('The unknown-stream decision contains invalid prefix or stream pins.', 'invalid_composition_unknown_stream_decision');
  }
}

function decisionFromContext(context, reason, engineeringDecision) {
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
    hadUnknownStreamDecisions: context.hadUnknownStreamDecisions,
    stage: context.stage,
    occurrenceId: context.occurrenceId,
    attemptId: context.attempt.id,
    attemptSha256: context.attemptSha256,
    prefixUnitIds: context.prefixUnitIds,
    prefixUnitSha256s: context.prefixUnitSha256s,
    prefixUnitsSha256: context.prefixUnitsSha256,
    startedReceiptSha256: context.startedReceiptSha256,
    unknownReceiptSha256: context.unknownReceiptSha256,
    requestSha256: context.requestSha256,
    responseId: context.responseId,
    streamSha256: context.streamSha256,
    streamByteCount: context.streamByteCount,
    streamEventCount: context.streamEventCount,
    reason: cleanReason(reason),
    engineeringDecision
  };
  return { ...core, decisionSha256: sha(core) };
}

/** Build a deliberate acknowledgement for an output-free reasoning-only stream interruption. */
export function buildCompositionUnknownStreamDecision({ run, attemptId, startedReceipt, unknownReceipt, reason, engineeringDecision = false }) {
  if (typeof engineeringDecision !== 'boolean') reject('engineeringDecision must be boolean.');
  return decisionFromContext(deriveContext({ run, attemptId, startedReceipt, unknownReceipt }), reason, engineeringDecision);
}

function runWithLastDecisionRemoved(run, decision, persisted) {
  if (!persisted) return run;
  const prior = structuredClone(run);
  prior.state.unknownStreamDecisions = prior.state.unknownStreamDecisions.slice(0, -1);
  if (!decision.hadUnknownStreamDecisions && prior.state.unknownStreamDecisions.length === 0) delete prior.state.unknownStreamDecisions;
  return prior;
}

/** Verify a proposed or persisted decision against exact local receipts and the immutable run source. */
export function validateCompositionUnknownStreamDecision({ run, decision, startedReceipt, unknownReceipt, requirePersisted = false, allowClaimedRun = false }) {
  if (typeof requirePersisted !== 'boolean' || typeof allowClaimedRun !== 'boolean'
      || (allowClaimedRun && !requirePersisted)) {
    reject('Claimed-run validation requires a persisted unknown-stream decision.', 'invalid_composition_unknown_stream_decision');
  }
  assertDecisionShape(decision);
  const state = run?.state;
  const saved = state?.unknownStreamDecisions;
  let persisted = false;
  if (saved !== undefined) {
    if (!Array.isArray(saved)) reject('Saved unknown-stream decision history is malformed.');
    const positions = saved.map((item, index) => item?.id === decision.id ? index : -1).filter(index => index >= 0);
    if (positions.length > 1) reject('The unknown-stream decision is duplicated in run history.');
    if (positions.length === 1) {
      if (positions[0] !== saved.length - 1 || stableJson(saved.at(-1)) !== stableJson(decision)) {
        reject('The unknown-stream decision was changed or is not the last appended record.');
      }
      persisted = true;
    }
  }
  if (requirePersisted && !persisted) reject('Persist the unknown-stream decision before claiming the run.');
  if (persisted) {
    const priorRun = runWithLastDecisionRemoved(run, decision, true);
    if (sha(priorRun.state) !== decision.currentStateSha256) reject('The run changed after the unknown-stream decision was reviewed.');
  }
  const contextRun = runWithLastDecisionRemoved(run, decision, persisted);
  const context = deriveContext({
    run: contextRun, attemptId: decision.attemptId, startedReceipt, unknownReceipt,
    allowedPersistedDecisionId: persisted ? decision.id : null,
    allowClaimedRun: allowClaimedRun && persisted
  });
  const expected = {
    runId: context.runId, songId: context.songId, reviewId: context.reviewId,
    planRevisionId: context.planRevisionId, planSha256: context.planSha256,
    referenceSetSha256: context.referenceSetSha256, currentStateSha256: decision.currentStateSha256,
    hadUnknownStreamDecisions: decision.hadUnknownStreamDecisions,
    stage: context.stage, occurrenceId: context.occurrenceId, attemptId: context.attempt.id,
    attemptSha256: context.attemptSha256, prefixUnitIds: context.prefixUnitIds,
    prefixUnitSha256s: context.prefixUnitSha256s, prefixUnitsSha256: context.prefixUnitsSha256,
    startedReceiptSha256: context.startedReceiptSha256, unknownReceiptSha256: context.unknownReceiptSha256,
    requestSha256: context.requestSha256, responseId: context.responseId,
    streamSha256: context.streamSha256, streamByteCount: context.streamByteCount,
    streamEventCount: context.streamEventCount
  };
  for (const [key, value] of Object.entries(expected)) {
    if (stableJson(decision[key]) !== stableJson(value)) reject(`The unknown-stream decision no longer matches the saved ${key}.`);
  }
  if (!persisted && context.currentStateSha256 !== decision.currentStateSha256) reject('The run changed after the unknown-stream decision was reviewed.');
  return { valid: true, persisted, decisionSha256: decision.decisionSha256, runId: context.runId,
    attemptId: context.attempt.id, stage: context.stage, occurrenceId: context.occurrenceId,
    currentStateSha256: context.currentStateSha256 };
}

function attachmentCore(attachment) {
  const { attachmentSha256: _ignored, ...core } = attachment;
  return core;
}

function attachmentDigest(attachment) { return sha(attachmentCore(attachment)); }

/** Validate a consumed attachment without requiring the run to retain its pre-append state hash. */
export function validateCompositionUnknownStreamAttachment({ run, attachment }) {
  assertExactKeys(attachment, ATTACHMENT_FIELDS, 'Unknown-stream attachment', 'composition_unknown_stream_attachment_invalid');
  if (attachment.schemaVersion !== 1 || typeof attachment.decisionId !== 'string'
      || typeof attachment.decisionSha256 !== 'string' || typeof attachment.sourceAttemptId !== 'string'
      || typeof attachment.retryAttemptId !== 'string' || typeof attachment.stage !== 'string'
      || typeof attachment.occurrenceId !== 'string' || !Number.isSafeInteger(attachment.retryAttemptNumber)
      || attachment.retryAttemptNumber < 1 || typeof attachment.attachedAt !== 'string'
      || !Number.isFinite(Date.parse(attachment.attachedAt)) || new Date(attachment.attachedAt).toISOString() !== attachment.attachedAt
      || attachment.attachmentSha256 !== attachmentDigest(attachment)) {
    reject('The unknown-stream retry attachment failed its integrity check.', 'composition_unknown_stream_attachment_invalid');
  }
  const state = run?.state;
  if (!state || !Array.isArray(state.unknownStreamDecisions) || !Array.isArray(state.unknownStreamAttachments)
      || !Array.isArray(state.attempts) || !Array.isArray(state.units)) {
    reject('The saved unknown-stream retry history is unavailable.', 'composition_unknown_stream_attachment_invalid');
  }
  const matches = state.unknownStreamAttachments.filter(item => item?.decisionId === attachment.decisionId);
  if (matches.length !== 1 || stableJson(matches[0]) !== stableJson(attachment)) {
    reject('The unknown-stream retry attachment is missing, duplicated, or changed.', 'composition_unknown_stream_attachment_invalid');
  }
  const decision = state.unknownStreamDecisions.find(item => item?.id === attachment.decisionId);
  if (!decision || decision.decisionSha256 !== attachment.decisionSha256 || decision.decisionSha256 !== digestDecision(decision)) {
    reject('The unknown-stream retry attachment does not match its saved decision.', 'composition_unknown_stream_attachment_invalid');
  }
  assertDecisionShape(decision);
  if (state.unknownStreamDecisions.filter(item => item?.attemptId === decision.attemptId).length !== 1) {
    reject('An uncertain provider attempt can have only one acknowledged retry decision.', 'composition_unknown_stream_attachment_invalid');
  }
  if (!state.planDocument || planContentHash(state.planDocument) !== state.planSha256
      || !Array.isArray(state.references) || referenceSetHash(state.references) !== state.referenceSetSha256) {
    reject('The attached retry no longer matches the approved plan and reference material.', 'composition_unknown_stream_attachment_invalid');
  }
  if (state.unknownStreamDecisions.filter(item => item?.id === decision.id).length !== 1) {
    reject('The unknown-stream decision is duplicated in history.', 'composition_unknown_stream_attachment_invalid');
  }
  const source = state.attempts.find(item => item?.id === attachment.sourceAttemptId);
  const retry = state.attempts.find(item => item?.id === attachment.retryAttemptId);
  if (!source || source.status !== 'outcome_unknown' || sha(source) !== decision.attemptSha256
      || source.id !== decision.attemptId || source.attempt !== 0 || attachment.retryAttemptNumber !== 1
      || decision.stage !== attachment.stage || decision.occurrenceId !== attachment.occurrenceId
      || !sameUuid(decision.runId, run.id) || !sameUuid(decision.songId, run.songId) || !sameUuid(decision.reviewId, run.reviewId)
      || !sameUuid(decision.planRevisionId, state.baseRevisionId) || decision.planSha256 !== state.planSha256
      || decision.referenceSetSha256 !== state.referenceSetSha256
      || !retry || retry.id === source.id || retry.stage !== attachment.stage
      || retry.attempt !== attachment.retryAttemptNumber) {
    reject('The unknown-stream retry attachment no longer matches its source and retry attempts.', 'composition_unknown_stream_attachment_invalid');
  }
  const index = decision.prefixUnitIds.length;
  if (state.units.length <= index || state.units[index]?.occurrenceId !== decision.occurrenceId
      || stableJson(state.units.slice(0, index).map(unit => unit?.occurrenceId)) !== stableJson(decision.prefixUnitIds)
      || stableJson(state.units.slice(0, index).map(unit => sha(unit))) !== stableJson(decision.prefixUnitSha256s)) {
    return { valid: true, consumed: false, decisionId: decision.id, stage: decision.stage, occurrenceId: decision.occurrenceId };
  }
  const consumed = retry.status === 'completed' && retry.validationFailed !== true;
  if (!consumed) return { valid: true, consumed: false, decisionId: decision.id, stage: decision.stage, occurrenceId: decision.occurrenceId };
  if (typeof retry.outputSha256 !== 'string' || !HASH.test(retry.outputSha256)
      || typeof retry.completedAt !== 'string' || !Number.isFinite(Date.parse(retry.completedAt))) {
    reject('The attached retry is marked complete without a valid completion record.', 'composition_unknown_stream_attachment_invalid');
  }
  return { valid: true, consumed: true, decisionId: decision.id, stage: decision.stage, occurrenceId: decision.occurrenceId };
}

/**
 * Validate the stranded saved response for the recover-saved-section-response route.
 *
 * This is the read-only counterpart to retry-unknown-section: it never dispatches a new
 * provider request. It authenticates the four durable receipts (source started, source
 * unknown-outcome, retry started, retry completed), pins them to the exact acknowledged
 * unknown-stream decision and its one-use retry attachment, and binds the completed
 * response to the exact attempt, the exact retry dispatch, and the exact next unsaved
 * section. A crash between the provider's completed receipt and the section checkpoint
 * strands valid output; this validator is what lets the run resume and convert that
 * exact output into its section without a duplicate provider call.
 *
 * The returned provenance identifies the exact response (outputSha256) and the exact
 * resulting section (occurrenceId at the exact next unsaved plan position), so the
 * recovered section can never be confused with another dispatch or another section.
 */
export function validateCompositionUnknownStreamCompletedReceipt({ run, attachment, sourceStartedReceipt, sourceUnknownReceipt, retryStartedReceipt, completedReceipt }) {
  const checkedAttachment = validateCompositionUnknownStreamAttachment({ run, attachment });
  if (checkedAttachment.consumed) {
    reject('The retried section is already saved; there is no stranded saved response to recover.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  const decision = run.state.unknownStreamDecisions.find(item => item?.id === checkedAttachment.decisionId);
  const sourceStarted = authenticatedReceipt(sourceStartedReceipt,
    { runId: run.id, attemptId: attachment.sourceAttemptId, eventType: 'started' });
  const sourceUnknown = authenticatedReceipt(sourceUnknownReceipt,
    { runId: run.id, attemptId: attachment.sourceAttemptId, eventType: 'outcome_unknown' });
  const retryStarted = authenticatedReceipt(retryStartedReceipt,
    { runId: run.id, attemptId: attachment.retryAttemptId, eventType: 'started' });
  const completed = authenticatedReceipt(completedReceipt,
    { runId: run.id, attemptId: attachment.retryAttemptId, eventType: 'completed' });
  if (sourceStarted.receiptSha256 !== decision.startedReceiptSha256
      || sourceUnknown.receiptSha256 !== decision.unknownReceiptSha256) {
    reject('The supplied source receipts do not match the acknowledged unknown-outcome decision.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  // The retry must be a genuinely new dispatch for the identical section request: a fresh
  // lease token and byte-identical input and instructions to the acknowledged attempt.
  const retryLease = retryStarted.payload.leaseToken;
  if (typeof retryLease !== 'string' || !retryLease.trim()) {
    reject('The retry started receipt is missing its dispatch lease.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  if (retryLease === sourceStarted.payload.leaseToken) {
    reject('The retry started receipt reuses the source dispatch lease; it cannot identify a new provider request.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  if (stableJson(retryStarted.payload.input) !== stableJson(sourceStarted.payload.input)
      || stableJson(retryStarted.payload.instructions) !== stableJson(sourceStarted.payload.instructions)) {
    reject('The retry started receipt does not repeat the exact acknowledged section request.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  // The completed receipt must carry the stranded saved response.
  const completedPayload = completed.payload;
  if (!completedPayload || typeof completedPayload !== 'object' || Array.isArray(completedPayload)) {
    reject('The retry completed receipt has a malformed payload.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  const output = completedPayload.output;
  if (output === undefined || output === null) {
    reject('The retry completed receipt carries no saved response output to recover.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  const outputSha256 = sha(output);
  // Bind the completed response to the exact retry attempt record when the run retained one.
  const retry = run.state.attempts.find(item => item?.id === attachment.retryAttemptId);
  if (retry && typeof retry.outputSha256 === 'string' && retry.outputSha256 !== outputSha256) {
    reject('The retry completed receipt does not match the saved retry attempt record.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  // Bind the completed response to the exact resulting section: the retried occurrence must
  // be the exact next unsaved occurrence of the approved plan, and a response that names its
  // own occurrence must name that exact section.
  const occurrences = run.state.planDocument?.musicalPlan?.occurrences;
  const next = Array.isArray(occurrences) ? occurrences[run.state.units.length] : undefined;
  if (!next || next.id !== attachment.occurrenceId || next.id !== decision.occurrenceId) {
    reject('The retried section is not the exact next unsaved section of the approved plan.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  if (output && typeof output === 'object' && !Array.isArray(output)
      && output.occurrenceId !== undefined && output.occurrenceId !== attachment.occurrenceId) {
    reject('The saved response names a different section than the authorized retry.',
      'composition_unknown_stream_completed_receipt_invalid');
  }
  return {
    valid: true,
    sourceAttemptId: attachment.sourceAttemptId,
    retryAttemptId: attachment.retryAttemptId,
    decisionId: decision.id,
    stage: attachment.stage,
    occurrenceId: attachment.occurrenceId,
    outputSha256,
    completedReceiptSha256: completed.receiptSha256,
    retryStartedReceiptSha256: retryStarted.receiptSha256,
    consumed: false
  };
}

export const compositionUnknownStreamAttachmentDigest = attachmentDigest;
export const compositionUnknownStreamDecisionDigest = digestDecision;
