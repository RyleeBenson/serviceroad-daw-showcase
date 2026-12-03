import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildCompositionInterruptionDecision, validateCompositionInterruptionDecision } from '../src/composition-interruption-recovery.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const id = () => randomUUID();
const hash = value => sha256Hex(stableJson(value));

function fixture({ status = 'review_required', extraAttempts = [], units = null, decisions = undefined } = {}) {
  const runId = id(), songId = id(), reviewId = id(), planRevisionId = id(), attemptId = id();
  const planDocument = {
    schemaVersion: 1,
    musicalPlan: { occurrences: [{ id: 'opening' }, { id: 'final_chorus' }, { id: 'outro' }] }
  };
  const references = [];
  const error = { code: 23, message: 'The operation was aborted due to timeout' };
  const startedPayload = {
    input: { runId, planRevisionId, planSha256: planContentHash(planDocument), occurrenceId: 'final_chorus' },
    instructions: 'Compose the approved final chorus.',
    leaseToken: 'original-lease-token'
  };
  const failedPayload = { error, evidence: null, output: null };
  const startedReceipt = {
    schemaVersion: 1, runId, attemptId, eventType: 'started', payload: startedPayload,
    payloadSha256: hash(startedPayload)
  };
  const failedReceipt = {
    schemaVersion: 1, runId, attemptId, eventType: 'failed', payload: failedPayload,
    payloadSha256: hash(failedPayload)
  };
  const attempt = {
    id: attemptId,
    stage: 'occurrence:final_chorus',
    attempt: 0,
    status: 'failed',
    error,
    evidence: null,
    evidenceRef: {
      runId, attemptId, store: 'composition-provider-evidence',
      localEvents: [
        { eventType: 'started', payloadSha256: startedReceipt.payloadSha256 },
        { eventType: 'failed', payloadSha256: failedReceipt.payloadSha256 }
      ],
      providerAttemptEventIds: ['sql-start-event', 'sql-failed-event']
    }
  };
  const state = {
    schemaVersion: 1,
    baseRevisionId: planRevisionId,
    planSha256: planContentHash(planDocument),
    referenceSetSha256: referenceSetHash(references),
    planDocument,
    references,
    units: units ?? [{ occurrenceId: 'opening', marker: 'saved-prefix' }],
    attempts: [...extraAttempts, attempt],
    failure: { stage: 'occurrence:final_chorus' },
    ...(decisions === undefined ? {} : { interruptionDecisions: structuredClone(decisions) })
  };
  return {
    run: { id: runId, songId, reviewId, status, state },
    attempt,
    startedReceipt,
    failedReceipt
  };
}

const build = f => buildCompositionInterruptionDecision({
  run: f.run,
  attemptId: f.attempt.id,
  startedReceipt: f.startedReceipt,
  failedReceipt: f.failedReceipt,
  reason: 'The timeout occurred at the admission boundary; review permits one deliberate retry.',
  engineeringDecision: true
});
const buildStreamFailure = f => buildCompositionInterruptionDecision({
  run: f.run,
  attemptId: f.attempt.id,
  startedReceipt: f.startedReceipt,
  failedReceipt: f.failedReceipt,
  reason: 'The dispatched Luna stream ended with an authenticated server error and no accepted output; I authorize one deliberate retry.',
  engineeringDecision: true
});

function streamFailureFixture() {
  const f = fixture();
  const responseId = 'resp_stream_failure_fixture';
  const providerError = {
    type: 'server_error', code: 'server_error', param: null,
    headers: { 'skip-error-remapping': 'true' },
    message: 'The provider returned a terminal server error.'
  };
  const events = [
    { type: 'response.created', sequence_number: 0, response: { id: responseId, status: 'in_progress' } },
    { type: 'response.in_progress', sequence_number: 1, response: { id: responseId, status: 'in_progress' } },
    { type: 'error', sequence_number: 2, error: providerError }
  ];
  const partialText = events.map((event, index) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const partialBytes = Buffer.from(partialText, 'utf8');
  const partialSha256 = sha256Hex(partialBytes);
  const startedInput = f.startedReceipt.payload.input;
  const startedInstructions = f.startedReceipt.payload.instructions;
  const evidence = {
    outcome: 'failed', requestedModel: 'gpt-6-luna', resolvedModel: null, reasoningEffort: 'max',
    httpStatus: 200, maxOutputTokens: 128000, requestSha256: 'a'.repeat(64),
    providerRequestId: 'provider-request-fixture', responseId, responseStream: true,
    streamEventCount: events.length, startedAt: '2026-09-30T07:08:29.058Z',
    dispatchedAt: '2026-09-30T07:08:30.000Z', completedAt: '2026-09-30T07:08:31.000Z',
    deployment: 'serviceroad-coproducer-luna', input: structuredClone(startedInput),
    instructions: startedInstructions, providerError,
    stream: {
      responseId, eventCount: events.length, terminalEventType: null,
      byteCount: partialBytes.byteLength, sha256: partialSha256,
      partialText, partialTruncated: false, partialSha256, partialByteCount: partialBytes.byteLength
    }
  };
  const error = { code: 'composer_stream_failed', message: 'The composer provider reported an unrecoverable streaming error.' };
  const failedPayload = { error, evidence, output: null };
  f.failedReceipt.payload = failedPayload;
  f.failedReceipt.payloadSha256 = hash(failedPayload);
  f.attempt.error = structuredClone(error);
  f.attempt.evidenceSummary = {
    outcome: evidence.outcome, requestedModel: evidence.requestedModel, reasoningEffort: evidence.reasoningEffort,
    responseStream: evidence.responseStream, streamEventCount: evidence.streamEventCount,
    maxOutputTokens: evidence.maxOutputTokens, startedAt: evidence.startedAt, dispatchedAt: evidence.dispatchedAt,
    completedAt: evidence.completedAt, httpStatus: evidence.httpStatus, providerRequestId: evidence.providerRequestId,
    responseId: evidence.responseId, deployment: evidence.deployment, requestSha256: evidence.requestSha256,
    providerError: { code: providerError.code, message: providerError.message }
  };
  f.attempt.evidenceRef.localEvents[1].payloadSha256 = f.failedReceipt.payloadSha256;
  return f;
}

function refreshFailedEvidence(f) {
  f.failedReceipt.payloadSha256 = hash(f.failedReceipt.payload);
  f.attempt.evidenceRef.localEvents[1].payloadSha256 = f.failedReceipt.payloadSha256;
}

function replaceStreamFrames(f, events) {
  const partialText = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const bytes = Buffer.from(partialText, 'utf8');
  const evidence = f.failedReceipt.payload.evidence;
  evidence.stream.partialText = partialText;
  evidence.stream.byteCount = bytes.byteLength;
  evidence.stream.partialByteCount = bytes.byteLength;
  evidence.stream.sha256 = sha256Hex(bytes);
  evidence.stream.partialSha256 = sha256Hex(bytes);
  evidence.stream.eventCount = events.length;
  evidence.streamEventCount = events.length;
  refreshFailedEvidence(f);
}

test('builds and validates an explicit unknown-outcome decision for the first missing section', () => {
  const f = fixture();
  const decision = build(f);
  assert.equal(decision.disposition, 'acknowledged_unknown_outcome');
  assert.equal(decision.intent, 'retry_missing_stage_once');
  assert.equal(decision.stage, 'occurrence:final_chorus');
  assert.equal(decision.occurrenceId, 'final_chorus');
  assert.equal(decision.prefixUnitIds.join(','), 'opening');
  assert.equal(decision.prefixUnitSha256s[0], hash(f.run.state.units[0]));
  assert.equal(decision.prefixUnitsSha256, hash(decision.prefixUnitSha256s));
  assert.equal(decision.attemptSha256, hash(f.attempt));
  assert.equal(decision.startedReceiptSha256, hash(f.startedReceipt));
  assert.equal(decision.failedReceiptSha256, hash(f.failedReceipt));
  assert.equal(decision.engineeringDecision, true);
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt
  }).persisted, false);
});

test('validates an appended decision only when removing it restores the exact reviewed run state', () => {
  const f = fixture();
  const decision = build(f);
  f.run.state.interruptionDecisions = [decision];
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }).persisted, true);
  f.run.state.units[0].marker = 'changed after review';
  assert.throws(() => validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }), /run changed after the interruption decision was reviewed/i);
});

test('restores a prior decision history when verifying a newly appended decision', () => {
  const earlier = { id: id(), disposition: 'older-history-record' };
  const f = fixture({ decisions: [earlier] });
  const decision = build(f);
  f.run.state.interruptionDecisions.push(decision);
  assert.equal(decision.hadInterruptionDecisions, true);
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }).valid, true);
});

test('validates a persisted decision on a claimed running lease only with the explicit claimed-run option', () => {
  const f = fixture();
  const decision = build(f);
  f.run.state.interruptionDecisions = [decision];
  f.run.status = 'running';
  f.run.leaseToken = 'claimed-lease-token';
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt,
    requirePersisted: true, allowClaimedRun: true
  }).persisted, true);
  assert.throws(() => validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt,
    requirePersisted: true
  }), /stop the run/i);
});

test('rejects claimed-run validation when the running lease token is empty or absent', () => {
  for (const leaseToken of [undefined, '  ']) {
    const f = fixture();
    const decision = build(f);
    f.run.state.interruptionDecisions = [decision];
    f.run.status = 'running';
    f.run.leaseToken = leaseToken;
    assert.throws(() => validateCompositionInterruptionDecision({
      run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt,
      requirePersisted: true, allowClaimedRun: true
    }), /stop the run/i);
  }
});

test('rejects active, completed, stale, and queued runs', () => {
  for (const status of ['running', 'completed', 'stale', 'queued']) {
    const f = fixture({ status });
    assert.throws(() => build(f), /stop the run/i, status);
  }
});

test('requires the target to be the first missing occurrence and an exact saved prefix', () => {
  const later = fixture({ units: [{ occurrenceId: 'opening' }, { occurrenceId: 'outro' }] });
  assert.throws(() => build(later), /exact prefix/i);
  const wrongStage = fixture();
  wrongStage.attempt.stage = 'occurrence:outro';
  assert.throws(() => build(wrongStage), /latest failed, output-free attempt/i);
});

test('requires the selected attempt to be the latest failed attempt for the first missing section', () => {
  const f = fixture();
  const olderAttempt = structuredClone(f.attempt);
  olderAttempt.id = id();
  olderAttempt.status = 'not_dispatched';
  f.run.state.attempts.unshift(olderAttempt);
  assert.throws(() => build({ ...f, attempt: olderAttempt }), /latest failed/i);

  const latestStarted = structuredClone(f.attempt);
  latestStarted.id = id();
  latestStarted.status = 'started';
  f.run.state.attempts.push(latestStarted);
  assert.throws(() => build(f), /latest failed/i);
});

test('allows one remaining bounded retry, excluding an explicitly not-dispatched attempt', () => {
  const f = fixture();
  const admission = { ...structuredClone(f.attempt), id: id(), status: 'not_dispatched' };
  f.run.state.attempts.unshift(admission);
  assert.equal(build(f).intent, 'retry_missing_stage_once');

  const exhausted = fixture();
  const priorPossibleDispatch = { ...structuredClone(exhausted.attempt), id: id(), attempt: 0 };
  exhausted.run.state.attempts.unshift(priorPossibleDispatch);
  assert.throws(() => build(exhausted), /no bounded retry remaining/i);
});

test('rejects validation failures, saved output, evidence, and completion markers', () => {
  for (const mutate of [
    attempt => { attempt.validationFailed = true; },
    attempt => { attempt.output = { candidate: true }; },
    attempt => { attempt.evidence = { outcome: 'unknown' }; },
    attempt => { attempt.completedAt = new Date().toISOString(); },
    attempt => { attempt.outputSha256 = 'a'.repeat(64); },
    attempt => { attempt.evidenceSummary = { status: 'completed' }; },
    attempt => { attempt.evidenceRef.localEvents.push({ eventType: 'completed', payloadSha256: 'b'.repeat(64) }); }
  ]) {
    const f = fixture();
    mutate(f.attempt);
    assert.throws(() => build(f));
  }
});

test('accepts an explicit null compact evidence summary as absence of completion evidence', () => {
  const f = fixture();
  f.attempt.evidenceSummary = null;
  assert.equal(build(f).disposition, 'acknowledged_unknown_outcome');

  f.attempt.evidenceSummary = { status: 'completed' };
  assert.throws(() => build(f), /completion evidence/i);
});

test('rejects a changed or misidentified start receipt', () => {
  const f = fixture();
  const wrongRun = structuredClone(f.startedReceipt);
  wrongRun.runId = id();
  assert.throws(() => build({ ...f, startedReceipt: wrongRun }), /does not belong/i);

  const tampered = structuredClone(f.startedReceipt);
  tampered.payload.instructions = 'Changed after save';
  assert.throws(() => build({ ...f, startedReceipt: tampered }), /integrity check/i);

  const wrongOccurrence = structuredClone(f.startedReceipt);
  wrongOccurrence.payload.input.occurrenceId = 'outro';
  wrongOccurrence.payloadSha256 = hash(wrongOccurrence.payload);
  f.attempt.evidenceRef.localEvents[0].payloadSha256 = wrongOccurrence.payloadSha256;
  assert.throws(() => build({ ...f, startedReceipt: wrongOccurrence }), /does not identify/i);
});

test('rejects a changed or inconsistent failure receipt and local receipt pointers', () => {
  const f = fixture();
  const wrongError = structuredClone(f.failedReceipt);
  wrongError.payload.error.message = 'Different failure';
  wrongError.payloadSha256 = hash(wrongError.payload);
  assert.throws(() => build({ ...f, failedReceipt: wrongError }), /inconsistent/i);

  const badPointer = fixture();
  badPointer.attempt.evidenceRef.localEvents[1].payloadSha256 = 'c'.repeat(64);
  assert.throws(() => build(badPointer), /exact local interruption receipts/i);
});

test('rejects changed plan/reference pins and a changed saved attempt before a persisted decision is claimed', () => {
  const changedPlan = fixture();
  const decision = build(changedPlan);
  changedPlan.run.state.planDocument.musicalPlan.occurrences[1].id = 'renamed';
  assert.throws(() => validateCompositionInterruptionDecision({
    run: changedPlan.run, decision, startedReceipt: changedPlan.startedReceipt, failedReceipt: changedPlan.failedReceipt
  }), /plan or reference-set pin/i);

  const changedAttempt = fixture();
  const secondDecision = build(changedAttempt);
  const originalFailedReceipt = structuredClone(changedAttempt.failedReceipt);
  changedAttempt.attempt.error.message = 'Changed after decision';
  assert.throws(() => validateCompositionInterruptionDecision({
    run: changedAttempt.run, decision: secondDecision, startedReceipt: changedAttempt.startedReceipt, failedReceipt: originalFailedReceipt
  }), /failed receipt is inconsistent/i);
});

test('requires persistence on request and rejects a tampered decision digest or duplicate record', () => {
  const f = fixture();
  const decision = build(f);
  assert.throws(() => validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }), /persist the interruption decision/i);

  const tampered = { ...decision, reason: 'different' };
  assert.throws(() => validateCompositionInterruptionDecision({
    run: f.run, decision: tampered, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt
  }), /canonical digest/i);

  f.run.state.interruptionDecisions = [decision, decision];
  assert.throws(() => validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }), /duplicated/i);
});

test('requires a reason and a boolean engineering decision flag', () => {
  const f = fixture();
  assert.throws(() => buildCompositionInterruptionDecision({
    run: f.run, attemptId: f.attempt.id, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, reason: '  '
  }), /reason is required/i);
  assert.throws(() => buildCompositionInterruptionDecision({
    run: f.run, attemptId: f.attempt.id, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt,
    reason: 'Reviewed deliberately.', engineeringDecision: 'yes'
  }), /must be boolean/i);
});

test('accepts a terminal Luna max stream server error as an unknown outcome with one retry remaining', () => {
  const f = streamFailureFixture();
  const decision = buildStreamFailure(f);
  assert.equal(decision.disposition, 'acknowledged_unknown_outcome');
  assert.equal(decision.intent, 'retry_missing_stage_once');
  assert.equal(decision.stage, 'occurrence:final_chorus');
  assert.equal(decision.attemptSha256, hash(f.attempt));
  assert.equal(decision.startedReceiptSha256, hash(f.startedReceipt));
  assert.equal(decision.failedReceiptSha256, hash(f.failedReceipt));

  f.run.state.interruptionDecisions = [decision];
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt, requirePersisted: true
  }).persisted, true);
});

test('compares started input UUID identities case-insensitively without changing receipt hashes', () => {
  const f = streamFailureFixture();
  const originalStartedHash = hash(f.startedReceipt);
  f.startedReceipt.payload.input.runId = f.startedReceipt.payload.input.runId.toUpperCase();
  f.startedReceipt.payload.input.planRevisionId = f.startedReceipt.payload.input.planRevisionId.toUpperCase();
  f.startedReceipt.payloadSha256 = hash(f.startedReceipt.payload);
  f.attempt.evidenceRef.localEvents[0].payloadSha256 = f.startedReceipt.payloadSha256;
  assert.notEqual(hash(f.startedReceipt), originalStartedHash);

  const decision = buildStreamFailure(f);
  assert.equal(decision.startedReceiptSha256, hash(f.startedReceipt));
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt
  }).valid, true);
});

test('refuses a stream failure without exact request, terminal error, and provider configuration evidence', () => {
  const mutations = [
    evidence => { evidence.outcome = 'unknown'; },
    evidence => { evidence.requestedModel = 'gpt-6-astra'; },
    evidence => { evidence.reasoningEffort = 'high'; },
    evidence => { evidence.httpStatus = 502; },
    evidence => { evidence.responseStream = false; },
    evidence => { evidence.status = 'completed'; },
    evidence => { evidence.terminalSequenceNumber = 2; },
    evidence => { evidence.input.planSha256 = 'b'.repeat(64); },
    evidence => { evidence.instructions = 'Different request instructions'; },
    evidence => { evidence.providerError.code = 'rate_limit_exceeded'; },
    evidence => { evidence.stream.partialTruncated = true; },
    evidence => { evidence.output = { partial: true }; }
  ];
  for (const mutate of mutations) {
    const f = streamFailureFixture();
    mutate(f.failedReceipt.payload.evidence);
    refreshFailedEvidence(f);
    assert.throws(() => build(f));
  }

  const wrongTerminal = streamFailureFixture();
  wrongTerminal.failedReceipt.payload.evidence.stream.partialText = wrongTerminal.failedReceipt.payload.evidence.stream.partialText.replace(
    '"type":"server_error"', '"type":"rate_limit_exceeded"'
  );
  const bytes = Buffer.from(wrongTerminal.failedReceipt.payload.evidence.stream.partialText, 'utf8');
  wrongTerminal.failedReceipt.payload.evidence.stream.byteCount = bytes.byteLength;
  wrongTerminal.failedReceipt.payload.evidence.stream.partialByteCount = bytes.byteLength;
  wrongTerminal.failedReceipt.payload.evidence.stream.sha256 = sha256Hex(bytes);
  wrongTerminal.failedReceipt.payload.evidence.stream.partialSha256 = sha256Hex(bytes);
  refreshFailedEvidence(wrongTerminal);
  assert.throws(() => build(wrongTerminal), /differs from its final stream event/i);
});

test('requires strictly increasing event sequence numbers and rejects partial returned text', () => {
  const outOfOrder = streamFailureFixture();
  const reordered = [
    { type: 'response.created', sequence_number: 0, response: { id: outOfOrder.failedReceipt.payload.evidence.responseId, status: 'in_progress' } },
    { type: 'response.in_progress', sequence_number: 3, response: { id: outOfOrder.failedReceipt.payload.evidence.responseId, status: 'in_progress' } },
    { type: 'response.in_progress', sequence_number: 2, response: { id: outOfOrder.failedReceipt.payload.evidence.responseId, status: 'in_progress' } },
    { type: 'error', sequence_number: 4, error: outOfOrder.failedReceipt.payload.evidence.providerError }
  ];
  replaceStreamFrames(outOfOrder, reordered);
  assert.throws(() => build(outOfOrder), /strictly increasing sequence order/i);

  const textDelta = streamFailureFixture();
  const responseId = textDelta.failedReceipt.payload.evidence.responseId;
  replaceStreamFrames(textDelta, [
    { type: 'response.created', sequence_number: 0, response: { id: responseId, status: 'in_progress' } },
    { type: 'response.output_text.delta', sequence_number: 1, response_id: responseId, item_id: 'msg_1', output_index: 0, content_index: 0, delta: '{"events":[' },
    { type: 'error', sequence_number: 2, error: textDelta.failedReceipt.payload.evidence.providerError }
  ]);
  assert.throws(() => build(textDelta), /partial returned text/i);

  const message = streamFailureFixture();
  const messageResponseId = message.failedReceipt.payload.evidence.responseId;
  replaceStreamFrames(message, [
    { type: 'response.created', sequence_number: 0, response: { id: messageResponseId, status: 'in_progress' } },
    { type: 'response.output_item.added', sequence_number: 1, response_id: messageResponseId, output_index: 0,
      item: { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"events":[' }] } },
    { type: 'error', sequence_number: 2, error: message.failedReceipt.payload.evidence.providerError }
  ]);
  assert.throws(() => build(message), /partial returned message text/i);

  const malformedTextEvent = streamFailureFixture();
  const malformedResponseId = malformedTextEvent.failedReceipt.payload.evidence.responseId;
  replaceStreamFrames(malformedTextEvent, [
    { type: 'response.created', sequence_number: 0, response: { id: malformedResponseId, status: 'in_progress' } },
    { type: 'response.output_text.delta', sequence_number: 1, response_id: malformedResponseId, item_id: 'msg_1', output_index: 0, content_index: 0, delta: null },
    { type: 'error', sequence_number: 2, error: malformedTextEvent.failedReceipt.payload.evidence.providerError }
  ]);
  assert.throws(() => build(malformedTextEvent), /malformed partial text event/i);

  const rawMessageContent = streamFailureFixture();
  const rawMessageResponseId = rawMessageContent.failedReceipt.payload.evidence.responseId;
  replaceStreamFrames(rawMessageContent, [
    { type: 'response.created', sequence_number: 0, response: { id: rawMessageResponseId, status: 'in_progress' } },
    { type: 'response.output_item.added', sequence_number: 1, response_id: rawMessageResponseId, output_index: 0,
      item: { id: 'msg_1', type: 'message', role: 'assistant', content: '{"events":[' } },
    { type: 'error', sequence_number: 2, error: rawMessageContent.failedReceipt.payload.evidence.providerError }
  ]);
  assert.throws(() => build(rawMessageContent), /partial returned message text/i);
});

test('refuses stream attempts with accepted output, validation tombstones, completion markers, or exhausted dispatch budget', () => {
  const output = streamFailureFixture();
  output.failedReceipt.payload.output = { events: [] };
  refreshFailedEvidence(output);
  assert.throws(() => build(output));

  const validationFailed = streamFailureFixture();
  validationFailed.attempt.validationFailed = true;
  assert.throws(() => build(validationFailed));

  const completed = streamFailureFixture();
  completed.attempt.completedAt = '2026-09-30T07:08:31.000Z';
  assert.throws(() => build(completed));

  const exhausted = streamFailureFixture();
  exhausted.run.state.attempts.unshift({
    ...structuredClone(exhausted.attempt), id: id(), attempt: 0,
    evidenceRef: { runId: exhausted.run.id, attemptId: id(), store: 'composition-provider-evidence', localEvents: [], providerAttemptEventIds: [] }
  });
  assert.throws(() => build(exhausted), /no bounded retry remaining/i);
});

test('leaves historical null-evidence decision contract unchanged', () => {
  const f = fixture();
  const decision = build(f);
  assert.deepEqual(Object.keys(decision).sort(), [
    'attemptId', 'attemptSha256', 'createdAt', 'currentStateSha256', 'decisionSha256', 'disposition',
    'engineeringDecision', 'failedReceiptSha256', 'hadInterruptionDecisions', 'id', 'intent', 'occurrenceId',
    'planRevisionId', 'planSha256', 'prefixUnitIds', 'prefixUnitsSha256', 'prefixUnitSha256s', 'reason',
    'referenceSetSha256', 'reviewId', 'runId', 'schemaVersion', 'songId', 'stage', 'startedReceiptSha256'
  ].sort());
  assert.equal(validateCompositionInterruptionDecision({
    run: f.run, decision, startedReceipt: f.startedReceipt, failedReceipt: f.failedReceipt
  }).valid, true);
});
