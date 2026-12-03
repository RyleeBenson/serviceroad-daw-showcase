import test from 'node:test';
import assert from 'node:assert/strict';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import {
  attachCompletedUnknownStreamFixtureRetry,
  makeCompositionUnknownStreamRecoveryFixture,
  unknownStreamFixtureHash as hash,
  persistAndClaimUnknownStreamFixtureDecision
} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

const fixture = makeCompositionUnknownStreamRecoveryFixture;

function optionsFor(fx, { invoke, checkpoints = [], validateRunState = null } = {}) {
  const validUnit = occurrenceId => ({ occurrenceId, voices: [], events: [], harmony: [], motifs: [], grooveMap: [] });
  return { checkpoints, options: {
    evidenceStore: fx.evidenceStore,
    invoke,
    validateUnit: value => value,
    assemble: ({ units }) => ({ schemaVersion: 3, units: structuredClone(units), events: [] }),
    reviewPlanConformance: async () => ({ contractVersion: 1, status: 'pass', planSha256: fx.run.state.planSha256,
      compositionSha256: 'score-test-sha', assessment: { issues: [] }, failedOccurrenceIds: [] }),
    repo: {
      async checkpointCompositionRun(input) { checkpoints.push(structuredClone(input)); return true; },
      async recordCompositionProviderAttempt() { return null; },
      ...validateRunState
    },
    async begin() { return { thread: { id: 'thread' }, message: { id: 'message' } }; },
    async save() { return { proposal: { id: 'proposal' } }; },
    _validUnit: validUnit
  } };
}

const persistAndClaim = persistAndClaimUnknownStreamFixtureDecision;

test('the exact persisted decision attaches before dispatch, retries once, and preserves the original unknown attempt', async () => {
  const fx = fixture(), decision = persistAndClaim(fx), originalAttempt = structuredClone(fx.attempt);
  const checkpoints = []; let providerCalls = 0, originalStageValue;
  const setup = optionsFor(fx, { checkpoints, invoke: async ({ beforeDispatch }) => {
    const snapshot = checkpoints.at(-1).state;
    const attachment = snapshot.unknownStreamAttachments?.[0];
    assert(attachment, 'the one-use authorization must be durable before provider dispatch');
    assert.equal(attachment.decisionId, decision.id);
    assert.equal(attachment.decisionSha256, decision.decisionSha256);
    assert.equal(attachment.sourceAttemptId, fx.attempt.id);
    assert.equal(attachment.retryAttemptNumber, 1);
    assert.equal(hash({
      schemaVersion: attachment.schemaVersion, decisionId: attachment.decisionId, decisionSha256: attachment.decisionSha256,
      sourceAttemptId: attachment.sourceAttemptId, retryAttemptId: attachment.retryAttemptId, stage: attachment.stage,
      occurrenceId: attachment.occurrenceId, retryAttemptNumber: attachment.retryAttemptNumber, attachedAt: attachment.attachedAt
    }), attachment.attachmentSha256);
    originalStageValue = structuredClone(snapshot.attempts[0]);
    assert.deepEqual(originalStageValue, originalAttempt);
    await beforeDispatch();
    providerCalls += 1;
    return { value: { occurrenceId: 'ending', voices: [], events: [], harmony: [], motifs: [], grooveMap: [] }, evidence: { status: 'completed', outcome: 'completed', providerRequestId: 'fresh-retry' } };
  } });
  const result = await executeCompositionRun(fx.run, setup.options);
  assert.equal(result.proposal.id, 'proposal', JSON.stringify(result.failure));
  assert.equal(providerCalls, 1);
  const final = checkpoints.at(-1).state;
  assert.equal(final.attempts[0].status, 'outcome_unknown');
  assert.deepEqual(final.attempts[0], originalAttempt, 'the source attempt remains byte-for-byte unchanged');
  assert.deepEqual(final.unknownStreamAttachments[0], checkpoints.find(point => point.state.unknownStreamAttachments?.length)?.state.unknownStreamAttachments[0]);
  assert.equal(final.units.at(-1).occurrenceId, 'ending');
});

test('an unknown attempt without its exact persisted decision is never automatically resent', async () => {
  const fx = fixture(); fx.run.status = 'running'; fx.run.leaseToken = 'lease';
  const checkpoints = []; let providerCalls = 0;
  const setup = optionsFor(fx, { checkpoints, invoke: async () => { providerCalls += 1; throw new Error('Must not send.'); } });
  const result = await executeCompositionRun(fx.run, setup.options);
  assert.equal(result.failure.code, 'composition_outcome_unknown');
  assert.equal(providerCalls, 0);
  assert.equal(checkpoints.at(-1).state.attempts[0].status, 'outcome_unknown');
  assert.equal(checkpoints.at(-1).state.unknownStreamAttachments, undefined);
});

test('a mismatched local unknown receipt rejects before provider work', async () => {
  const fx = fixture(); persistAndClaim(fx);
  const original = fx.evidenceStore.readEvent.bind(fx.evidenceStore);
  fx.evidenceStore.readEvent = async request => {
    const receipt = await original(request);
    if (request.eventType === 'outcome_unknown') receipt.payloadSha256 = '0'.repeat(64);
    return receipt;
  };
  let providerCalls = 0; const checkpoints = [];
  const setup = optionsFor(fx, { checkpoints, invoke: async () => { providerCalls += 1; throw new Error('No provider call expected.'); } });
  const result = await executeCompositionRun(fx.run, setup.options);
  assert.match(result.failure.message, /integrity/i);
  assert.equal(providerCalls, 0);
  assert.equal(checkpoints.at(-1).status, 'review_required');
  assert.equal(checkpoints.at(-1).state.attempts.length, 1);
  assert.equal(checkpoints.at(-1).state.attempts[0].status, 'outcome_unknown');
});

test('a dispatched retry with an attachment but no completed section cannot be sent a third time', async () => {
  const fx = fixture(), decision = persistAndClaim(fx);
  const { retry } = attachCompletedUnknownStreamFixtureRetry(fx, decision, { status: 'outcome_unknown', includeUnit: false });
  retry.error = { code: 'composer_stream_interrupted', message: 'Another uncertain stream.' };
  fx.run.status = 'running'; fx.run.leaseToken = 'next-lease';
  let providerCalls = 0; const checkpoints = [];
  const setup = optionsFor(fx, { checkpoints, invoke: async () => { providerCalls += 1; throw new Error('Third attempt is forbidden.'); } });
  const result = await executeCompositionRun(fx.run, setup.options);
  assert.equal(providerCalls, 0);
  assert(result.failure?.code === 'composition_outcome_unknown' || result.failure?.code === 'composition_attempt_budget_exhausted');
  assert.equal(checkpoints.at(-1).state.unknownStreamAttachments.length, 1);
  assert.equal(checkpoints.at(-1).state.attempts[0].status, 'outcome_unknown');
});

test('a consumed completed attachment is recognized without changing the original unknown evidence', async () => {
  const fx = fixture(), decision = persistAndClaim(fx);
  attachCompletedUnknownStreamFixtureRetry(fx, decision);
  fx.run.status = 'running'; fx.run.leaseToken = 'resume-lease';
  const originalAttempt = structuredClone(fx.run.state.attempts[0]);
  let providerCalls = 0; const checkpoints = [];
  const setup = optionsFor(fx, { checkpoints, invoke: async () => { providerCalls += 1; throw new Error('Consumed retry must be reused.'); } });
  const result = await executeCompositionRun(fx.run, setup.options);
  assert.equal(result.proposal.id, 'proposal');
  assert.equal(providerCalls, 0);
  assert.deepEqual(checkpoints.at(-1).state.attempts[0], originalAttempt);
});
