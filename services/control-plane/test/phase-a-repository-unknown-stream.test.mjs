import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimCompositionRun,
  recordCompositionUnknownStreamDecision
} from '../src/phase-a-repository.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {
  attachCompletedUnknownStreamFixtureRetry,
  buildUnknownStreamFixtureDecision,
  makeCompositionUnknownStreamRecoveryFixture
} from './helpers/composition-unknown-stream-recovery-fixture.mjs';
import {
  fakeSqlOriginalState,
  fakeSqlRunStateRow,
  fakeSqlStoredState
} from './helpers/composition-run-state-sql.mjs';

const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));

function repositoryFixture({ status = 'review_required' } = {}) {
  const provider = makeCompositionUnknownStreamRecoveryFixture({ status });
  const run = provider.run;
  const state = {
    run: {
      RunId: run.id,
      SongId: run.songId,
      ReviewId: run.reviewId,
      Status: status,
      LeaseToken: null,
      LeaseExpiresAt: null,
      ProposalId: null,
      CreatedAt: new Date('2026-09-30T08:43:00.000Z'),
      UpdatedAt: new Date('2026-09-30T08:44:00.000Z'),
      StateJson: stableJson(run.state)
    },
    planId: provider.currentPlan.songPlanId,
    currentRevisionId: provider.currentPlan.id,
    currentDocument: clone(provider.currentPlan.document),
    activeReferences: [],
    review: {
      ReviewId: provider.review.id,
      SongId: provider.review.songId,
      PlanId: provider.currentPlan.songPlanId,
      PlanRevisionId: provider.review.planRevisionId,
      PlanSha256: provider.review.planSha256,
      ReferenceSetSha256: provider.review.referenceSetSha256,
      IsEngineeringDecision: provider.review.engineeringDecision,
      CreatedAt: new Date(provider.review.createdAt)
    },
    statements: [],
    stateUpdates: [],
    claimUpdates: []
  };

  class Connection {
    async query(statement, inputs = {}) {
      const normalized = statement.replace(/\s+/g, ' ').trim();
      state.statements.push({ statement: normalized, inputs });
      if (normalized.startsWith('SELECT RunId,SongId,ReviewId')) {
        return { recordset: [fakeSqlRunStateRow(state.run)] };
      }
      if (normalized.startsWith('SELECT p.PlanId,p.SongId')) {
        return { recordset: [{ PlanId: state.planId, SongId: state.run.SongId, SongName: 'Unknown stream fixture',
          PlanCreatedAt: new Date('2026-09-30T08:43:00.000Z'), PlanUpdatedAt: new Date('2026-09-30T08:44:00.000Z'),
          CurrentRevisionId: state.currentRevisionId, DocumentJson: stableJson(state.currentDocument), VersionNumber: 1,
          ParentRevisionId: null, SchemaVersion: 1, Origin: 'user_edit', Summary: 'Approved stream fixture',
          RestoreFromRevisionId: null, RevisionCreatedAt: new Date('2026-09-30T08:43:00.000Z') }] };
      }
      if (normalized.startsWith('SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson')) {
        return { recordset: state.activeReferences };
      }
      if (normalized.startsWith('SELECT * FROM dbo.MusicalPlanReviews WITH')) {
        return { recordset: inputs.review?.toLowerCase() === state.review.ReviewId.toLowerCase() ? [state.review] : [] };
      }
      if (normalized.startsWith('UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=')) {
        state.stateUpdates.push({ statement: normalized, inputs });
        state.lastStateUpdateOriginal = fakeSqlOriginalState(inputs.originalGzip);
        state.run.StateJson = fakeSqlStoredState(inputs.stateGzip);
        return { recordset: [{ Updated: 1 }] };
      }
      if (normalized.startsWith("UPDATE dbo.CompositionRuns SET Status='running'")) {
        state.claimUpdates.push({ statement: normalized, inputs });
        state.run.Status = 'running';
        state.run.LeaseToken = inputs.token;
        state.run.LeaseExpiresAt = new Date('2026-09-30T09:14:00.000Z');
        state.run.StateJson = fakeSqlStoredState(inputs.stateGzip);
        return { recordset: [] };
      }
      throw new Error(`Unexpected SQL in unknown-stream repository test: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    async begin(level) { state.beginLevel = level; }
    async commit() { state.committed = true; }
    async rollback() { state.rolledBack = true; }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    query(statement) { return this.connection.query(statement, this.inputs); }
  }
  const Sql = { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' }, UniqueIdentifier: 'uuid',
    VarBinary: n => `varbinary(${n})`, VarChar: n => `varchar(${n})`, NVarChar: n => `nvarchar(${n})`, DateTime2: n => `datetime2(${n})`,
    Int: 'int', SmallInt: 'smallint', Bit: 'bit', MAX: 'max' };
  const pool = new Connection();
  const database = operation => operation(pool);
  const options = { database, Sql };
  const recordInput = (expectedStateSha256 = hash(run.state)) => ({
    songId: run.songId,
    id: run.id,
    expectedStateSha256,
    attemptId: provider.attempt.id,
    startedReceipt: provider.startedReceipt,
    unknownReceipt: provider.unknownReceipt,
    reason: 'The output-free stream ended without a terminal result; authorize one retry for the missing section.',
    engineeringDecision: true,
    baseRevisionId: run.state.baseRevisionId,
    reviewId: run.reviewId
  });
  return { provider, state, Sql, database, options, recordInput };
}

async function recordDecision(fx) {
  return recordCompositionUnknownStreamDecision(fx.recordInput(), fx.options);
}

test('unknown-stream decision appends by CAS while preserving status, prefix, attempts, and all other run state', async () => {
  const fx = repositoryFixture();
  const before = clone(fx.provider.run.state);
  const result = await recordDecision(fx);
  const stored = JSON.parse(fx.state.run.StateJson);

  assert.equal(fx.state.beginLevel, 'SERIALIZABLE');
  assert.equal(fx.state.committed, true);
  assert.equal(result.status, 'review_required');
  assert.equal(fx.state.run.Status, 'review_required');
  assert.equal(stored.unknownStreamDecisions.length, 1);
  assert.equal(stored.unknownStreamDecisions[0].currentStateSha256, hash(before));
  assert.deepEqual(stored.unknownStreamDecisions[0].prefixUnitIds, ['opening']);
  assert.deepEqual(stored.attempts, before.attempts, 'the uncertain attempt remains unchanged');
  const withoutDecision = clone(stored); delete withoutDecision.unknownStreamDecisions;
  assert.deepEqual(withoutDecision, before, 'only the append-only decision history changes');
  assert.deepEqual(JSON.parse(fx.state.lastStateUpdateOriginal), before, 'the UPDATE CAS is pinned to the exact original StateJson');
  assert.equal(fx.state.stateUpdates.length, 1);
  assert.ok(fx.state.statements.some(item => item.statement.includes('WITH(UPDLOCK,HOLDLOCK)')));
  const update = fx.state.stateUpdates[0].statement;
  assert.match(update, /Status IN \('review_required','cancelled'\)/);
  assert.match(update, /StateJson=CAST\(DECOMPRESS\(@originalGzip\) AS NVARCHAR\(MAX\)\)/);
  assert.doesNotMatch(update, /SET Status=|LeaseToken=|LeaseExpiresAt=/);
});

test('recording the exact unknown-stream decision again reuses it without a second write', async () => {
  const fx = repositoryFixture();
  const first = await recordDecision(fx);
  const second = await recordCompositionUnknownStreamDecision(fx.recordInput(first.stateSha256), fx.options);

  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.deepEqual(second.decision, first.decision);
  assert.deepEqual(second.state, first.state);
  assert.equal(fx.state.stateUpdates.length, 1);
  assert.equal(fx.state.run.Status, 'review_required');
});

test('unknown-stream decision recording rejects changed state, active runs, and changed current Plans without writes', async () => {
  for (const scenario of ['stale-state', 'active-run', 'changed-revision', 'changed-document']) {
    const fx = repositoryFixture();
    const input = fx.recordInput(scenario === 'stale-state' ? '0'.repeat(64) : undefined);
    if (scenario === 'active-run') fx.state.run.Status = 'running';
    if (scenario === 'changed-revision') fx.state.currentRevisionId = 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5';
    if (scenario === 'changed-document') fx.state.currentDocument.notes = 'Changed after review.';
    const expectedCode = {
      'stale-state': 'stale_composition_recovery',
      'active-run': 'composition_unknown_stream_unavailable',
      'changed-revision': 'plan_review_required',
      'changed-document': 'plan_review_required'
    }[scenario];
    await assert.rejects(recordCompositionUnknownStreamDecision(input, fx.options), error => error.code === expectedCode);
    assert.equal(fx.state.stateUpdates.length, 0, `${scenario} must not append a decision`);
    assert.equal(fx.state.rolledBack, true);
  }
});

test('claim requires the exact persisted decision and both immutable stream receipts', async () => {
  const fx = repositoryFixture();
  const saved = await recordDecision(fx);
  const originalAttempt = clone(fx.provider.attempt);
  const claimed = await claimCompositionRun({
    songId: fx.provider.run.songId,
    id: fx.provider.run.id,
    resume: true,
    acknowledgeUnknownOutcome: true,
    recoveryStateSha256: saved.stateSha256,
    unknownStreamDecisionId: saved.decision.id,
    unknownStreamStartedReceipt: fx.provider.startedReceipt,
    unknownStreamUnknownReceipt: fx.provider.unknownReceipt
  }, fx.options);

  assert.equal(claimed.status, 'running');
  assert.equal(fx.state.run.Status, 'running');
  assert.ok(claimed.leaseToken);
  assert.deepEqual(claimed.state.unknownStreamDecisions, [saved.decision]);
  assert.deepEqual(claimed.state.attempts[0], originalAttempt);
  assert.deepEqual(JSON.parse(fakeSqlStoredState(fx.state.claimUpdates[0].inputs.stateGzip)), claimed.state);
  assert.match(fx.state.claimUpdates[0].statement, /SET Status='running'/);
  assert.equal(fx.state.committed, true);
});

test('the legacy generic unknown-outcome acknowledgement cannot substitute for its persisted decision', async () => {
  const fx = repositoryFixture();
  await recordDecision(fx);

  await assert.rejects(claimCompositionRun({ songId: fx.provider.run.songId, id: fx.provider.run.id,
    resume: true, acknowledgeUnknownOutcome: true }, fx.options),
  error => error.code === 'composition_unknown_acknowledgment_required');
  assert.equal(fx.state.claimUpdates.length, 0);
  assert.equal(fx.state.rolledBack, true);
});

test('only a consumed completed attachment bypasses the original unknown attempt acknowledgement', async () => {
  const fx = repositoryFixture();
  const decision = buildUnknownStreamFixtureDecision(fx.provider);
  fx.provider.run.state.unknownStreamDecisions = [decision];
  const { attachment } = attachCompletedUnknownStreamFixtureRetry(fx.provider, decision);
  const before = clone(fx.provider.run.state);
  fx.state.run.StateJson = stableJson(before);

  const claimed = await claimCompositionRun({ songId: fx.provider.run.songId, id: fx.provider.run.id, resume: true }, fx.options);
  assert.equal(claimed.status, 'running');
  assert.deepEqual(claimed.state.unknownStreamAttachments, [attachment]);
  assert.deepEqual(claimed.state.attempts, before.attempts);
  assert.equal(claimed.state.attempts[0].status, 'outcome_unknown');
  assert.deepEqual(JSON.parse(fakeSqlStoredState(fx.state.claimUpdates[0].inputs.stateGzip)), before);
});

test('an unconsumed attachment and a later third attempt remain blocked', async () => {
  {
    const fx = repositoryFixture();
    const decision = buildUnknownStreamFixtureDecision(fx.provider);
    fx.provider.run.state.unknownStreamDecisions = [decision];
    attachCompletedUnknownStreamFixtureRetry(fx.provider, decision, { status: 'outcome_unknown', includeUnit: false });
    fx.state.run.StateJson = stableJson(fx.provider.run.state);
    await assert.rejects(claimCompositionRun({ songId: fx.provider.run.songId, id: fx.provider.run.id, resume: true }, fx.options),
      error => error.code === 'composition_unknown_acknowledgment_required');
    assert.equal(fx.state.claimUpdates.length, 0);
    assert.equal(fx.state.rolledBack, true);
  }
  {
    const fx = repositoryFixture();
    const decision = buildUnknownStreamFixtureDecision(fx.provider);
    fx.provider.run.state.unknownStreamDecisions = [decision];
    attachCompletedUnknownStreamFixtureRetry(fx.provider, decision);
    fx.provider.run.state.attempts.push({ id: 'e9c5cac0-f8a3-4a16-b2b6-191721739821',
      stage: decision.stage, attempt: 2, status: 'outcome_unknown', error: { code: 'composer_stream_interrupted' } });
    fx.state.run.StateJson = stableJson(fx.provider.run.state);
    await assert.rejects(claimCompositionRun({ songId: fx.provider.run.songId, id: fx.provider.run.id, resume: true }, fx.options),
      error => error.code === 'composition_unknown_acknowledgment_required');
    assert.equal(fx.state.claimUpdates.length, 0);
    assert.equal(fx.state.rolledBack, true);
  }
});
