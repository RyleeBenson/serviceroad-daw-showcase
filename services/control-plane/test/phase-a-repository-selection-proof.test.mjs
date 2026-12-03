import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreCompositionRunManualSelectionProof } from '../src/phase-a-repository.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { fakeSqlRunStateRow, fakeSqlStoredState } from './helpers/composition-run-state-sql.mjs';
import { buildRepeatedManualContinuationRecoveryFixture } from './helpers/legacy-manual-continuation-recovery-fixture.mjs';

const clone = value => structuredClone(value);

function fixture({ status = 'review_required' } = {}) {
  const repeated = buildRepeatedManualContinuationRecoveryFixture();
  const run = repeated.run;
  const state = {
    run: {
      RunId: run.id,
      SongId: run.songId,
      ReviewId: run.reviewId,
      Status: status,
      LeaseToken: null,
      LeaseExpiresAt: null,
      ProposalId: null,
      CreatedAt: new Date('2026-09-30T00:00:00.000Z'),
      UpdatedAt: new Date('2026-09-30T00:01:00.000Z'),
      StateJson: stableJson(run.state)
    },
    planId: run.songId,
    currentRevisionId: run.state.baseRevisionId,
    currentDocument: clone(run.state.planDocument),
    activeReferences: [],
    review: {
      ReviewId: run.reviewId,
      SongId: run.songId,
      PlanId: run.songId,
      PlanRevisionId: run.state.baseRevisionId,
      PlanSha256: run.state.planSha256,
      ReferenceSetSha256: run.state.referenceSetSha256,
      IsEngineeringDecision: true,
      CreatedAt: new Date('2026-09-30T00:00:00.000Z')
    },
    statements: [],
    updates: []
  };

  class Connection {
    async query(statement, inputs = {}) {
      const normalized = statement.replace(/\s+/g, ' ').trim();
      state.statements.push({ statement: normalized, inputs });
      if (normalized.startsWith('SELECT RunId,SongId,ReviewId')) {
        return { recordset: [fakeSqlRunStateRow(state.run)] };
      }
      if (normalized.startsWith('SELECT p.PlanId,p.SongId')) {
        return { recordset: [{ PlanId: state.planId, SongId: state.run.SongId, SongName: 'Fixture Song',
          PlanCreatedAt: new Date('2026-09-30T00:00:00.000Z'), PlanUpdatedAt: new Date('2026-09-30T00:00:00.000Z'),
          CurrentRevisionId: state.currentRevisionId, DocumentJson: stableJson(state.currentDocument), VersionNumber: 1,
          ParentRevisionId: null, SchemaVersion: 1, Origin: 'user_edit', Summary: 'Reviewed fixture Plan',
          RestoreFromRevisionId: null, RevisionCreatedAt: new Date('2026-09-30T00:00:00.000Z') }] };
      }
      if (normalized.startsWith('SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson')) return { recordset: state.activeReferences };
      if (normalized.startsWith('SELECT * FROM dbo.MusicalPlanReviews WITH')) {
        return { recordset: inputs.review === state.review.ReviewId ? [state.review] : [] };
      }
      if (normalized.startsWith('UPDATE dbo.CompositionRuns SET StateJson=CAST(DECOMPRESS(@stateGzip) AS NVARCHAR(MAX)),UpdatedAt=')) {
        state.updates.push(inputs);
        state.run.StateJson = fakeSqlStoredState(inputs.stateGzip);
        return { recordset: [] };
      }
      throw new Error(`Unexpected SQL in selection-proof repository test: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool) { super(); this.state = pool.state; }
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
  const pool = new Connection(); pool.state = state;
  const database = operation => operation(pool);
  const input = { songId: run.songId, id: run.id, decisionId: repeated.decisionId,
    expectedStateSha256: repeated.expectedStateSha256, sourceState: repeated.sourceState };
  return { repeated, state, Sql, database, input };
}

test('manual selection source proof persists only its append-only frame under serializable CAS', async () => {
  const fx = fixture(), before = JSON.parse(fx.state.run.StateJson);
  const result = await restoreCompositionRunManualSelectionProof(fx.input, { database: fx.database, Sql: fx.Sql });
  const after = JSON.parse(fx.state.run.StateJson);

  assert.equal(fx.state.beginLevel, 'SERIALIZABLE');
  assert.equal(fx.state.committed, true);
  assert.equal(result.status, 'review_required');
  assert.equal(after.continuationRecoverySelectionSourceFrames.length, 1);
  assert.deepEqual(after.manualRecoveryDecisions, before.manualRecoveryDecisions, 'selection history is preserved exactly');
  const withoutFrame = clone(after); delete withoutFrame.continuationRecoverySelectionSourceFrames;
  assert.deepEqual(withoutFrame, before, 'the write adds no score, palette, attempt, decision, Plan, or failure edits');
  assert.equal(sha256Hex(stableJson(result.state)), sha256Hex(stableJson(after)));
  assert.equal(fx.state.updates.length, 1);
  assert.ok(fx.state.statements.some(item => item.statement.includes('WITH(UPDLOCK,HOLDLOCK)')));
  assert.ok(fx.state.statements.some(item => item.statement.startsWith('SELECT * FROM dbo.MusicalPlanReviews WITH')));
  assert.equal(fx.state.statements.filter(item => item.statement.startsWith('UPDATE dbo.CompositionRuns')).length, 1);
  assert.match(fx.state.statements.at(-1).statement, /StateJson=CAST\(DECOMPRESS\(@stateGzip\) AS NVARCHAR\(MAX\)\)/);
  assert.doesNotMatch(fx.state.statements.at(-1).statement, /Status=|LeaseToken=|LeaseExpiresAt=/);
});

test('manual selection source proof is idempotent after the exact frame was persisted', async () => {
  const fx = fixture();
  const first = await restoreCompositionRunManualSelectionProof(fx.input, { database: fx.database, Sql: fx.Sql });
  const secondInput = { ...fx.input, expectedStateSha256: sha256Hex(stableJson(first.state)) };
  const second = await restoreCompositionRunManualSelectionProof(secondInput, { database: fx.database, Sql: fx.Sql });
  assert.deepEqual(second.state, first.state);
  assert.equal(fx.state.updates.length, 1, 'replay verifies the existing frame without a second write');
  assert.equal(fx.state.committed, true);
});

test('manual selection source proof rejects stale hashes, active runs, and a no-longer-current Plan without writes', async () => {
  for (const scenario of ['stale-hash', 'active-run', 'changed-revision', 'changed-plan']) {
    const fx = fixture();
    if (scenario === 'stale-hash') fx.input.expectedStateSha256 = '0'.repeat(64);
    if (scenario === 'active-run') fx.state.run.Status = 'running';
    if (scenario === 'changed-revision') fx.state.currentRevisionId = 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5';
    if (scenario === 'changed-plan') fx.state.currentDocument.notes = 'Changed after approval.';
    const code = {
      'stale-hash': 'stale_composition_recovery',
      'active-run': 'composition_recovery_unavailable',
      'changed-revision': 'plan_review_required',
      'changed-plan': 'plan_review_required'
    }[scenario];
    await assert.rejects(restoreCompositionRunManualSelectionProof(fx.input, { database: fx.database, Sql: fx.Sql }), error => error.code === code);
    assert.equal(fx.state.updates.length, 0, `${scenario} must not write the state`);
    assert.equal(fx.state.rolledBack, true);
  }
});
