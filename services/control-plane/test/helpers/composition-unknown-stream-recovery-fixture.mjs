import { randomUUID } from 'node:crypto';
import { buildCompositionUnknownStreamDecision, compositionUnknownStreamAttachmentDigest } from '../../src/composition-unknown-stream-recovery.mjs';
import { planContentHash, referenceSetHash, validateMusicalPlan } from '../../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../../src/domain.mjs';

export const unknownStreamFixtureId = () => randomUUID();
export const unknownStreamFixtureHash = value => sha256Hex(stableJson(value));
const beat = n => ({ n, d: 1 });

function makeReceipt({ runId, attemptId, eventType, payload }) {
  return { schemaVersion: 1, runId, attemptId, eventType, payload, payloadSha256: unknownStreamFixtureHash(payload) };
}

function reasoningFrame(type, sequence_number, responseId, item = undefined) {
  return { type, sequence_number, ...(item ? { item } : {}), ...(type.startsWith('response.created') || type === 'response.in_progress'
    ? { response: { id: responseId, status: 'in_progress', output: [] } } : {}) };
}

/**
 * Build reusable authenticated fixtures for unknown-output stream recovery tests.
 * This module intentionally imports no test runner and performs no test work on import.
 */
export function makeCompositionUnknownStreamRecoveryFixture({
  status = 'review_required', decisions,
  transportError = { name: 'TypeError', code: 'UND_ERR_SOCKET' },
  omitTransportError = false,
  frames: suppliedFrames,
  attemptNumber = 0,
  attempts: suppliedAttempts,
  units: suppliedUnits
} = {}) {
  const runId = unknownStreamFixtureId();
  const songId = unknownStreamFixtureId();
  const reviewId = unknownStreamFixtureId();
  const planRevisionId = unknownStreamFixtureId();
  const attemptId = unknownStreamFixtureId();
  const planDocument = { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '', musicalPlan: {
    schemaVersion: 1, style: 'Test', brief: 'Two short sections.', durationSeconds: 1,
    parts: [{ id: 'keys', name: 'Keys', role: 'A held note.', kind: 'pitched', required: true }],
    occurrences: [
      { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Hold tonic color.', recurringIdeaIds: [], transitionIntent: 'Carry the held note.' },
      { id: 'ending', name: 'Ending', startBeat: beat(1), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Resolve the phrase.', recurringIdeaIds: [], transitionIntent: 'Stop together.' }
    ],
    tempoMap: [{ atBeat: beat(0), bpm: 120 }],
    meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
    motifs: [], vocalTreatment: 'Instrumental', lyrics: [], referenceUses: [], protectedMaterial: [],
    ending: { occurrenceId: 'ending', intent: 'Stop together.' }, openChoices: []
  } };
  validateMusicalPlan(planDocument.musicalPlan, { references: [], forApproval: true });
  const planSha256 = planContentHash(planDocument);
  const references = [];
  const referenceSha = referenceSetHash(references);
  const responseId = 'resp_unknown_recovery_fixture';
  const input = { runId, planRevisionId, planSha256, occurrenceId: 'ending', promptMarker: 'source-pinned' };
  const instructions = 'Compose the approved ending section.';
  const frames = suppliedFrames ?? [
    reasoningFrame('response.created', 0, responseId),
    reasoningFrame('response.in_progress', 1, responseId),
    reasoningFrame('response.output_item.added', 2, responseId,
      { id: 'rs_reasoning_1', type: 'reasoning', content: [], encrypted_content: 'sealed-a', summary: [] }),
    reasoningFrame('response.output_item.done', 3, responseId,
      { id: 'rs_reasoning_1', type: 'reasoning', content: [], encrypted_content: 'sealed-b', summary: [] }),
    reasoningFrame('response.output_item.added', 4, responseId,
      { id: 'rs_reasoning_2', type: 'reasoning', content: [], encrypted_content: 'sealed-c', summary: [] })
  ];
  const partialText = frames.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const partialBytes = Buffer.from(partialText, 'utf8');
  const streamSha256 = sha256Hex(partialBytes);
  const evidence = {
    outcome: 'unknown', requestedModel: 'gpt-6-luna', resolvedModel: null, reasoningEffort: 'max',
    httpStatus: 200, responseStream: true, maxOutputTokens: 128000,
    requestSha256: 'a'.repeat(64), providerRequestId: 'provider-request-fixture', responseId,
    streamEventCount: frames.length, startedAt: '2026-09-30T08:45:15.896Z',
    dispatchedAt: '2026-09-30T08:45:18.415Z', completedAt: '2026-09-30T08:48:29.417Z',
    input: structuredClone(input), instructions,
    stream: { responseId, eventCount: frames.length, terminalEventType: null,
      byteCount: partialBytes.byteLength, sha256: streamSha256, partialText,
      partialTruncated: false, partialSha256: streamSha256, partialByteCount: partialBytes.byteLength }
  };
  if (!omitTransportError) evidence.transportError = transportError;
  const error = { code: 'composer_stream_interrupted', message: 'The composer connection ended before a terminal response event was received.' };
  const startedReceipt = makeReceipt({ runId, attemptId, eventType: 'started', payload: { input, instructions, leaseToken: 'original-provider-lease' } });
  const unknownReceipt = makeReceipt({ runId, attemptId, eventType: 'outcome_unknown', payload: { error, evidence, output: null } });
  const attempt = {
    id: attemptId, stage: 'occurrence:ending', attempt: attemptNumber, status: 'outcome_unknown', error: structuredClone(error),
    evidenceSummary: {
      requestSha256: evidence.requestSha256, requestedModel: evidence.requestedModel,
      reasoningEffort: evidence.reasoningEffort, responseStream: true,
      streamEventCount: evidence.streamEventCount, maxOutputTokens: evidence.maxOutputTokens,
      startedAt: evidence.startedAt, dispatchedAt: evidence.dispatchedAt, completedAt: evidence.completedAt,
      httpStatus: 200, providerRequestId: evidence.providerRequestId, responseId, outcome: 'unknown'
    },
    evidenceRef: { runId, attemptId, store: 'composition-provider-evidence', localEvents: [
      { eventType: 'started', payloadSha256: startedReceipt.payloadSha256 },
      { eventType: 'outcome_unknown', payloadSha256: unknownReceipt.payloadSha256 }
    ], providerAttemptEventIds: ['sql-start-event', 'sql-unknown-event'] }
  };
  const state = {
    schemaVersion: 1, baseRevisionId: planRevisionId, planSha256,
    referenceSetSha256: referenceSha, planDocument, references,
    palette: { motifs: [], harmonicVocabulary: [], partVocabulary: [], developmentStrategy: 'Carry the held note.' },
    units: suppliedUnits ?? [{ occurrenceId: 'opening', voices: [], events: [], harmony: [], motifs: [], grooveMap: [] }],
    attempts: suppliedAttempts ?? [structuredClone(attempt)], failure: { stage: 'occurrence:ending' },
    ...(decisions === undefined ? {} : { unknownStreamDecisions: structuredClone(decisions) })
  };
  const run = { id: runId, songId, reviewId, status, state };
  const currentPlan = { id: planRevisionId, songPlanId: songId, revisionNumber: 1, parentRevisionId: null,
    schemaVersion: planDocument.schemaVersion, origin: 'user_edit', summary: 'Current reviewed fixture plan',
    restoreFromRevisionId: null, contentHash: planSha256, document: structuredClone(planDocument),
    createdAt: '2026-09-30T08:43:00.000Z' };
  const review = { id: reviewId, songId, planRevisionId, planSha256, referenceSetSha256: referenceSha,
    engineeringDecision: true, createdAt: '2026-09-30T08:44:00.000Z' };
  const events = new Map([
    [`${attemptId}:started`, startedReceipt],
    [`${attemptId}:outcome_unknown`, unknownReceipt]
  ]);
  const evidenceStore = {
    events,
    async readEvent({ attemptId: requestedAttemptId, eventType }) {
      const receipt = events.get(`${requestedAttemptId}:${eventType}`);
      return receipt ? structuredClone(receipt) : null;
    },
    async recover() { return null; },
    async readCompleted() { return null; },
    async append({ runId: eventRunId, attemptId: eventAttemptId, eventType, payload }) {
      const receipt = makeReceipt({ runId: eventRunId, attemptId: eventAttemptId, eventType, payload });
      const key = `${eventAttemptId}:${eventType}`;
      const previous = events.get(key);
      if (previous && stableJson(previous) !== stableJson(receipt)) throw new Error('Conflicting immutable test receipt.');
      events.set(key, receipt);
    }
  };
  return { run, currentPlan, review, planDocument, references, planSha256, referenceSetSha256: referenceSha,
    attempt: state.attempts.find(item => item.id === attemptId), startedReceipt, unknownReceipt, evidenceStore, frames };
}

export function buildUnknownStreamFixtureDecision(fixture, {
  reason = 'The stream ended without a terminal result. I understand it may have completed unseen and authorize one new section request.',
  engineeringDecision = true
} = {}) {
  return buildCompositionUnknownStreamDecision({ run: fixture.run, attemptId: fixture.attempt.id,
    startedReceipt: fixture.startedReceipt, unknownReceipt: fixture.unknownReceipt, reason, engineeringDecision });
}

export function persistAndClaimUnknownStreamFixtureDecision(fixture, options = {}) {
  const decision = buildUnknownStreamFixtureDecision(fixture, options);
  fixture.run.state.unknownStreamDecisions ??= [];
  fixture.run.state.unknownStreamDecisions.push(decision);
  fixture.run.status = 'running';
  fixture.run.leaseToken = options.leaseToken ?? 'fresh-test-lease';
  return decision;
}

export function makeUnknownStreamFixtureAttachment(decision, retryAttemptId = unknownStreamFixtureId(), attachedAt = '2026-09-30T09:00:00.000Z') {
  const core = { schemaVersion: 1, decisionId: decision.id, decisionSha256: decision.decisionSha256,
    sourceAttemptId: decision.attemptId, retryAttemptId, stage: decision.stage,
    occurrenceId: decision.occurrenceId, retryAttemptNumber: 1, attachedAt };
  return { ...core, attachmentSha256: compositionUnknownStreamAttachmentDigest(core) };
}

/** Attach a durable retry and, by default, its completed section for recovery tests. */
export function attachCompletedUnknownStreamFixtureRetry(fixture, decision, {
  retryAttemptId = unknownStreamFixtureId(),
  attachedAt = '2026-09-30T09:00:00.000Z',
  completedAt = '2026-09-30T09:01:00.000Z',
  outputSha256 = 'b'.repeat(64),
  status = 'completed',
  includeUnit = true
} = {}) {
  const attachment = makeUnknownStreamFixtureAttachment(decision, retryAttemptId, attachedAt);
  fixture.run.state.unknownStreamAttachments ??= [];
  fixture.run.state.unknownStreamAttachments.push(attachment);
  const retry = { id: retryAttemptId, stage: decision.stage, attempt: 1, status,
    ...(status === 'completed' ? { completedAt, outputSha256, evidenceSummary: { outcome: 'completed' } } : {}) };
  fixture.run.state.attempts.push(retry);
  if (includeUnit) fixture.run.state.units.push({ occurrenceId: decision.occurrenceId, voices: [], events: [], harmony: [], motifs: [], grooveMap: [] });
  return { attachment, retry };
}
