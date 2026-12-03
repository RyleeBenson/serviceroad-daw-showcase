import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../src/domain.mjs';
import {
  validateCompositionUnknownStreamAttachment,
  validateCompositionUnknownStreamDecision
} from '../src/composition-unknown-stream-recovery.mjs';
import {
  buildUnknownStreamFixtureDecision as build,
  makeCompositionUnknownStreamRecoveryFixture as fixture,
  makeUnknownStreamFixtureAttachment as attachmentFor,
  unknownStreamFixtureId as id,
  unknownStreamFixtureHash as hash
} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

function frame(type, sequence_number, extra = {}) { return { type, sequence_number, ...extra }; }

test('builds an explicit reasoning-only unknown-outcome decision pinned to the first missing section', () => {
  const f = fixture();
  assert.equal(f.currentPlan.contentHash, f.planSha256);
  assert.equal(f.review.planRevisionId, f.currentPlan.id);
  assert.equal(f.review.referenceSetSha256, f.referenceSetSha256);
  const decision = build(f);
  assert.equal(decision.disposition, 'acknowledged_unknown_outcome');
  assert.equal(decision.intent, 'retry_missing_stage_once');
  assert.equal(decision.stage, 'occurrence:ending');
  assert.equal(decision.occurrenceId, 'ending');
  assert.deepEqual(decision.prefixUnitIds, ['opening']);
  assert.equal(decision.prefixUnitSha256s[0], hash(f.run.state.units[0]));
  assert.equal(decision.prefixUnitsSha256, hash(decision.prefixUnitSha256s));
  assert.equal(decision.attemptSha256, hash(f.attempt));
  assert.equal(decision.startedReceiptSha256, hash(f.startedReceipt));
  assert.equal(decision.unknownReceiptSha256, hash(f.unknownReceipt));
  assert.equal(decision.streamByteCount, Buffer.byteLength(f.unknownReceipt.payload.evidence.stream.partialText));
  assert.equal(decision.streamEventCount, f.frames.length);
  assert.equal(decision.engineeringDecision, true);
  assert.equal(validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt }).persisted, false);
  assert.equal(f.attempt.status, 'outcome_unknown', 'building a decision never rewrites the uncertain attempt');
});

test('accepts the decision after append and claimed-run validation only with a live lease', () => {
  const f = fixture();
  const decision = build(f);
  f.run.state.unknownStreamDecisions = [decision];
  f.run.status = 'running';
  f.run.leaseToken = 'claimed-lease';
  const valid = validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true, allowClaimedRun: true });
  assert.equal(valid.persisted, true);
  assert.equal(valid.currentStateSha256, decision.currentStateSha256);
  assert.equal(f.run.state.attempts[0].status, 'outcome_unknown');
  assert.throws(() => validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true }), /stop the run/i);
  f.run.leaseToken = '  ';
  assert.throws(() => validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true, allowClaimedRun: true }), /stop the run/i);
});

test('preserves prior append-only decision history when adding a later-stage decision', () => {
  const prior = { id: id(), marker: 'older acknowledged stream decision' };
  const f = fixture({ decisions: [prior] });
  const decision = build(f);
  assert.equal(decision.hadUnknownStreamDecisions, true);
  f.run.state.unknownStreamDecisions.push(decision);
  assert.equal(validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true }).persisted, true);
  assert.deepEqual(f.run.state.unknownStreamDecisions[0], prior);
});

test('requires the exact latest unknown attempt and leaves no third dispatch available', () => {
  const wrong = fixture();
  wrong.attempt.status = 'failed';
  assert.throws(() => build(wrong), /latest unknown/i);
  const later = fixture();
  later.run.state.units.push({ occurrenceId: 'ending' });
  assert.throws(() => build(later), /exact prefix/i);
  const exhausted = fixture();
  exhausted.run.state.attempts.unshift({ id: id(), stage: 'occurrence:ending', attempt: 0, status: 'failed' });
  exhausted.attempt.attempt = 1;
  assert.throws(() => build(exhausted), /latest unknown/i);
});

test('rejects active, completed, stale, or queued runs and requires an explicit reason', () => {
  for (const status of ['running', 'completed', 'stale', 'queued']) {
    assert.throws(() => build(fixture({ status })), /stop the run/i, status);
  }
  const f = fixture();
  assert.throws(() => build(f, { reason: '  ' }), /reason/i);
});

test('accepts an output-free stream EOF when the transport library exposes no safe error fields', () => {
  const f = fixture({ omitTransportError: true });
  assert.equal(build(f).disposition, 'acknowledged_unknown_outcome');
  const nullable = fixture({ transportError: null });
  assert.equal(build(nullable).disposition, 'acknowledged_unknown_outcome');
});

test('keeps any available transport diagnostic inside the provider safe-field allowlist', () => {
  for (const transportError of [
    { message: 'raw error text with endpoint details' },
    { code: 'UNRECOGNIZED_PRIVATE_CODE' },
    { name: 'TypeError', message: 'raw detail' }
  ]) assert.throws(() => build(fixture({ transportError })), /output-free stream interruption/i);
});

test('rejects truncated, oversized, unhashed, stale, or out-of-order stream evidence', () => {
  const mutations = [
    evidence => { evidence.stream.partialTruncated = true; },
    evidence => { evidence.stream.byteCount += 1; },
    evidence => { evidence.streamEventCount += 1; },
    evidence => { evidence.requestSha256 = 'bad'; },
    evidence => { evidence.instructions = 'different'; },
    evidence => { evidence.stream.partialText += 'event: response.completed\\ndata: {}\\n\\n'; },
    evidence => { evidence.stream.partialText = evidence.stream.partialText.replace('"sequence_number":2', '"sequence_number":9'); }
  ];
  for (const mutate of mutations) {
    const f = fixture();
    mutate(f.unknownReceipt.payload.evidence);
    // The envelope remains authentic as an envelope; validation must still reject bad stream pins/content.
    f.unknownReceipt.payloadSha256 = hash(f.unknownReceipt.payload);
    f.attempt.evidenceSummary = {
      requestSha256: f.unknownReceipt.payload.evidence.requestSha256,
      requestedModel: 'gpt-6-luna', reasoningEffort: 'max', responseStream: true,
      streamEventCount: f.unknownReceipt.payload.evidence.streamEventCount,
      maxOutputTokens: 128000, startedAt: f.unknownReceipt.payload.evidence.startedAt,
      dispatchedAt: f.unknownReceipt.payload.evidence.dispatchedAt, completedAt: f.unknownReceipt.payload.evidence.completedAt,
      httpStatus: 200, providerRequestId: 'provider-request-fixture', responseId: 'resp_unknown_fixture_123', outcome: 'unknown'
    };
    const event = f.attempt.evidenceRef.localEvents.find(item => item.eventType === 'outcome_unknown');
    event.payloadSha256 = f.unknownReceipt.payloadSha256;
    assert.throws(() => build(f));
  }
  const tooLarge = fixture();
  const evidence = tooLarge.unknownReceipt.payload.evidence;
  evidence.stream.partialText += `:${'x'.repeat(8 * 1024 * 1024)}\n`;
  const oversizedBytes = Buffer.from(evidence.stream.partialText, 'utf8');
  evidence.stream.byteCount = oversizedBytes.byteLength;
  evidence.stream.partialByteCount = oversizedBytes.byteLength;
  evidence.stream.sha256 = sha256Hex(oversizedBytes);
  evidence.stream.partialSha256 = evidence.stream.sha256;
  tooLarge.unknownReceipt.payloadSha256 = hash(tooLarge.unknownReceipt.payload);
  tooLarge.attempt.evidenceRef.localEvents.find(event => event.eventType === 'outcome_unknown').payloadSha256 = tooLarge.unknownReceipt.payloadSha256;
  assert.throws(() => build(tooLarge), /bounded/i);
});

test('rejects text, non-reasoning content, and every terminal event without downgrading them to unknown', () => {
  for (const badFrame of [
    frame('response.output_text.delta', 5, { delta: 'a candidate' }),
    frame('response.output_item.added', 5, { item: { id: 'msg_1', type: 'message', content: [] } }),
    frame('response.output_item.added', 5, { item: { id: 'fc_1', type: 'function_call', name: 'tool' } }),
    frame('response.completed', 5, { response: { id: 'resp_unknown_fixture_123', status: 'completed', output: [] } }),
    frame('error', 5, { error: { code: 'server_error' } })
  ]) {
    const f = fixture();
    const frames = [...f.frames, badFrame];
    const text = frames.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
    const bytes = Buffer.from(text);
    const evidence = f.unknownReceipt.payload.evidence;
    evidence.stream.partialText = text;
    evidence.stream.byteCount = bytes.byteLength;
    evidence.stream.partialByteCount = bytes.byteLength;
    evidence.stream.sha256 = sha256Hex(bytes);
    evidence.stream.partialSha256 = sha256Hex(bytes);
    evidence.stream.eventCount = frames.length;
    evidence.streamEventCount = frames.length;
    f.unknownReceipt.payloadSha256 = hash(f.unknownReceipt.payload);
    f.attempt.evidenceSummary.streamEventCount = frames.length;
    f.attempt.evidenceRef.localEvents[1].payloadSha256 = f.unknownReceipt.payloadSha256;
    assert.throws(() => build(f));
  }
});

test('rejects changed run pins, attempt summary, local receipt pointers, or decision history', () => {
  for (const mutate of [
    f => { f.run.state.planSha256 = 'f'.repeat(64); },
    f => { f.run.state.referenceSetSha256 = 'e'.repeat(64); },
    f => { f.attempt.evidenceSummary.streamEventCount += 1; },
    f => { f.attempt.evidenceRef.localEvents[1].payloadSha256 = 'f'.repeat(64); },
    f => { f.run.state.unknownStreamDecisions = [{ id: id(), attemptId: f.attempt.id }]; }
  ]) {
    const f = fixture(); mutate(f);
    assert.throws(() => build(f));
  }
});

test('requires persisted exact decision before claim and rejects tampering, duplication, or stale state', () => {
  const f = fixture();
  const decision = build(f);
  assert.throws(() => validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true }), /persist/i);
  f.run.state.unknownStreamDecisions = [decision, structuredClone(decision)];
  assert.throws(() => validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true }), /duplicated/i);
  f.run.state.unknownStreamDecisions = [decision];
  f.run.state.units[0].marker = 'changed';
  assert.throws(() => validateCompositionUnknownStreamDecision({ run: f.run, decision,
    startedReceipt: f.startedReceipt, unknownReceipt: f.unknownReceipt, requirePersisted: true }), /changed after/i);
});

test('a one-use attachment only excludes the original unknown after the retry completes and enters the prefix', () => {
  const f = fixture();
  const decision = build(f);
  const retryId = id();
  const attachment = attachmentFor(decision, retryId);
  f.run.state.unknownStreamDecisions = [decision];
  f.run.state.unknownStreamAttachments = [attachment];
  f.run.state.attempts.push({ id: retryId, stage: decision.stage, attempt: 1, status: 'started' });
  assert.equal(validateCompositionUnknownStreamAttachment({ run: f.run, attachment }).consumed, false);
  f.run.state.attempts.at(-1).status = 'completed';
  f.run.state.attempts.at(-1).completedAt = '2026-09-30T09:01:00.000Z';
  f.run.state.attempts.at(-1).outputSha256 = 'b'.repeat(64);
  f.run.state.units.push({ occurrenceId: 'ending', marker: 'verified-retry-unit' });
  assert.equal(validateCompositionUnknownStreamAttachment({ run: f.run, attachment }).consumed, true);
  assert.equal(f.run.state.attempts[0].status, 'outcome_unknown');
});

test('rejects forged, duplicated, stale-prefix, and source-mutated retry attachments', () => {
  const f = fixture();
  const decision = build(f), retryId = id(), attachment = attachmentFor(decision, retryId);
  f.run.state.unknownStreamDecisions = [decision];
  f.run.state.unknownStreamAttachments = [attachment];
  f.run.state.attempts.push({ id: retryId, stage: decision.stage, attempt: 1, status: 'completed',
    completedAt: '2026-09-30T09:01:00.000Z', outputSha256: 'b'.repeat(64) });
  f.run.state.units.push({ occurrenceId: 'ending' });
  f.run.state.unknownStreamAttachments.push(structuredClone(attachment));
  assert.throws(() => validateCompositionUnknownStreamAttachment({ run: f.run, attachment }), /duplicated/i);
  f.run.state.unknownStreamAttachments.pop();
  f.run.state.attempts[0].error.message = 'rewritten source attempt';
  assert.throws(() => validateCompositionUnknownStreamAttachment({ run: f.run, attachment }), /source and retry/i);
});

test('an attached retry remains invalid if the saved Plan or references no longer match their pins', () => {
  for (const mutate of [
    run => { run.state.planDocument.musicalPlan.brief = 'Changed after approval.'; },
    run => { run.state.references.push({ id: id(), contentHash: 'c'.repeat(64) }); }
  ]) {
    const f = fixture(), decision = build(f), attachment = attachmentFor(decision, id());
    f.run.state.unknownStreamDecisions = [decision];
    f.run.state.unknownStreamAttachments = [attachment];
    f.run.state.attempts.push({ id: attachment.retryAttemptId, stage: decision.stage, attempt: 1, status: 'started' });
    mutate(f.run);
    assert.throws(() => validateCompositionUnknownStreamAttachment({ run: f.run, attachment }), /Plan and reference/i);
  }
});
