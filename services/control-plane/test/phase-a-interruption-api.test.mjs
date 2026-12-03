import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { recordCompositionInterruptionDecision } from '../src/phase-a-repository.mjs';
import { buildCompositionInterruptionDecision } from '../src/composition-interruption-recovery.mjs';
import { HttpError, sha256Hex, stableJson } from '../src/domain.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { fakeSqlOriginalState, fakeSqlRunStateRow, fakeSqlStoredState } from './helpers/composition-run-state-sql.mjs';

const ids = {
  song: 'e7e94142-1c1c-497e-96b5-103afc1c440d',
  revision: 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5',
  review: '539251ff-3c5c-4984-b207-0901542fbfe9',
  run: '88d34579-a68a-4b09-bffd-6fa4bfb1e6b3',
  attempt: '5e8a13a9-cb08-4f54-86a4-36a4d77b0a82',
  lease: '38fc8158-85fd-45af-b554-7908c1c25a16'
};
const hash = value => sha256Hex(stableJson(value));
const beat = n => ({ n, d: 1 });

function musicalPlan() {
  return {
    schemaVersion: 1,
    brief: 'A complete short percussion composition.',
    style: 'Open hand percussion',
    durationSeconds: 8,
    parts: [{ id: 'drums', name: 'Hand drums', role: 'Interlocking pulse', kind: 'percussion', required: true }],
    occurrences: [
      { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched dialogue', recurringIdeaIds: [], transitionIntent: 'Carry the pulse.' },
      { id: 'ending', name: 'Ending', startBeat: beat(8), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched dialogue', recurringIdeaIds: [], transitionIntent: 'Stop together.' }
    ],
    tempoMap: [{ atBeat: beat(0), bpm: 120 }], meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
    motifs: [], vocalTreatment: 'Instrumental', lyrics: [], referenceUses: [], protectedMaterial: [],
    ending: { occurrenceId: 'ending', intent: 'Coordinated final hit.' }, openChoices: []
  };
}

function runFixture({ status = 'review_required', summary = null, attempts = null } = {}) {
  const planDocument = { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '', musicalPlan: musicalPlan() };
  const planSha256 = planContentHash(planDocument), references = [], referenceSha256 = referenceSetHash(references);
  const error = { code: 'composer_transport_failed', message: 'The request ended before a terminal response.' };
  const startedPayload = {
    input: { runId: ids.run, planRevisionId: ids.revision, planSha256, occurrenceId: 'ending' },
    instructions: 'Compose the approved ending.', leaseToken: ids.lease
  };
  const failedPayload = { error, evidence: null, output: null };
  const startedReceipt = { schemaVersion: 1, runId: ids.run, attemptId: ids.attempt, eventType: 'started', payload: startedPayload, payloadSha256: hash(startedPayload) };
  const failedReceipt = { schemaVersion: 1, runId: ids.run, attemptId: ids.attempt, eventType: 'failed', payload: failedPayload, payloadSha256: hash(failedPayload) };
  const attempt = {
    id: ids.attempt, stage: 'occurrence:ending', attempt: 0, status: 'failed', error,
    evidence: null, evidenceSummary: summary,
    evidenceRef: {
      runId: ids.run, attemptId: ids.attempt, store: 'composition-provider-evidence',
      localEvents: [
        { eventType: 'started', payloadSha256: startedReceipt.payloadSha256 },
        { eventType: 'failed', payloadSha256: failedReceipt.payloadSha256 }
      ], providerAttemptEventIds: []
    }
  };
  const state = {
    schemaVersion: 1, baseRevisionId: ids.revision, planSha256, referenceSetSha256: referenceSha256,
    planDocument, references, units: [{ occurrenceId: 'opening', marker: 'retained' }],
    attempts: attempts ?? [attempt], failure: { stage: 'occurrence:ending' }
  };
  const run = { id: ids.run, songId: ids.song, reviewId: ids.review, status, state, proposalId: null };
  const eventStore = {
    readEvent: async ({ eventType }) => eventType === 'started' ? structuredClone(startedReceipt) : structuredClone(failedReceipt),
    readCompleted: async () => null
  };
  return { run, attempt, startedReceipt, failedReceipt, eventStore, planDocument, planSha256, referenceSha256 };
}

function routeOptions(fixture, overrides = {}) {
  const order = [];
  const repo = {
    getCompositionRun: async () => fixture.run,
    listCompositionProviderAttempts: async () => [],
    ...overrides.repo
  };
  return {
    order,
    options: {
      song: async () => ({ id: ids.song, engineeringFixture: false }),
      repo, compositionEvidence: fixture.eventStore,
      start: async () => { order.push('start'); },
      ...overrides.options
    }
  };
}

function fakeSql(fixture) {
  const state = {
    runRow: {
      RunId: ids.run, SongId: ids.song, ReviewId: ids.review, Status: fixture.run.status,
      StateJson: stableJson(fixture.run.state), ProposalId: null
    },
    updates: 0, statements: [], committed: false, rolledBack: false
  };
  class Connection {
    async query(text, values = {}) {
      const statement = text.replace(/\s+/g, ' ').trim();
      state.statements.push(statement);
      if (statement.startsWith('SELECT p.PlanId')) return { recordset: [{
        PlanId: ids.song, SongId: ids.song, SongName: 'Engineering: Interruption fixture',
        CurrentRevisionId: ids.revision, VersionNumber: 1, DocumentJson: stableJson(fixture.planDocument),
        CreatedAt: new Date('2026-09-01T00:00:00Z'), UpdatedAt: new Date('2026-09-01T00:00:00Z'),
        SchemaVersion: 1, Origin: 'user_edit', Summary: 'Test', RevisionCreatedAt: new Date('2026-09-01T00:00:00Z')
      }] };
      if (statement.startsWith('SELECT r.ReferenceId')) return { recordset: [] };
      if (statement.startsWith('SELECT * FROM dbo.MusicalPlanReviews')) return { recordset: [{
        ReviewId: ids.review, SongId: ids.song, PlanRevisionId: ids.revision, PlanSha256: fixture.planSha256,
        ReferenceSetSha256: fixture.referenceSha256, IsEngineeringDecision: false, CreatedAt: new Date('2026-09-02T00:00:00Z')
      }] };
      if (statement.includes('FROM dbo.CompositionRuns') && statement.includes('StateJsonGzip')) return { recordset: [fakeSqlRunStateRow(state.runRow)] };
      if (statement.startsWith('UPDATE dbo.CompositionRuns SET StateJson=')) {
        if (state.runRow.StateJson !== fakeSqlOriginalState(values.originalGzip)) return { recordset: [{ Updated: 0 }] };
        state.runRow.StateJson = fakeSqlStoredState(values.stateGzip); state.updates += 1;
        return { recordset: [{ Updated: 1 }] };
      }
      throw new Error(`Unexpected query in interruption repository test: ${statement}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool) { super(); this.pool = pool; }
    async begin() {}
    async commit() { state.committed = true; }
    async rollback() { state.rolledBack = true; }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    query(statement) { return this.connection.query(statement, this.values); }
  }
  const Sql = {
    Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' }, UniqueIdentifier: 'uuid',
    VarBinary: n => `varbinary(${n})`, VarChar: n => `varchar(${n})`, NVarChar: n => `nvarchar(${n})`, DateTime2: n => `datetime2(${n})`, MAX: 'max'
  };
  const pool = new Connection();
  const database = operation => operation(pool);
  return { state, Sql, database };
}

test('GET exposes exact run-state hash and only a receipt-verified interruption target', async () => {
  const fixture = runFixture();
  const { options } = routeOptions(fixture);
  const pathname = `/v1/songs/${ids.song}/composition-runs/${ids.run}`;
  const response = await dispatchPhaseARoute({ method: 'GET', pathname }, options);
  const stateSha256 = hash(fixture.run.state);
  assert.equal(response.body.stateSha256, stateSha256);
  assert.equal(response.body.run.stateSha256, stateSha256);
  assert.deepEqual(response.body.run.state.interruptionRecovery, {
    attemptId: ids.attempt, stage: 'occurrence:ending', occurrenceId: 'ending'
  });
  assert.deepEqual(fixture.run.state.interruptionDecisions, undefined, 'eligibility polling is read-only');

  const ordinary = runFixture({ status: 'running' });
  const ordinaryOptions = routeOptions(ordinary).options;
  const ordinaryResponse = await dispatchPhaseARoute({ method: 'GET', pathname }, ordinaryOptions);
  assert.equal(ordinaryResponse.body.stateSha256, hash(ordinary.run.state));
  assert.deepEqual(ordinaryResponse.body.run, ordinary.run, 'ordinary reads keep the saved run object unchanged');
});

test('resume records an explicit decision before claim and preserves the original failed attempt', async () => {
  const fixture = runFixture();
  const originalAttempt = structuredClone(fixture.attempt), stateSha256 = hash(fixture.run.state);
  const { options, order } = routeOptions(fixture, { repo: {
    recordCompositionInterruptionDecision: async input => {
      order.push('record');
      assert.equal(input.expectedStateSha256, stateSha256);
      assert.equal(input.engineeringDecision, false);
      const decision = buildCompositionInterruptionDecision({ ...input, run: fixture.run });
      fixture.run.state.interruptionDecisions = [decision];
      return { decision, stateSha256: hash(fixture.run.state), reused: false };
    },
    claimCompositionRun: async () => {
      order.push('claim');
      assert.equal(fixture.run.state.interruptionDecisions?.length, 1, 'decision is durable before claim');
      fixture.run.status = 'running'; fixture.run.leaseToken = ids.lease;
      return fixture.run;
    }
  } });
  const response = await dispatchPhaseARoute({
    method: 'POST', pathname: `/v1/songs/${ids.song}/composition-runs/${ids.run}/resume`,
    body: { acknowledgeUnknownOutcome: true, interruptionAttemptId: ids.attempt, expectedStateSha256: stateSha256, reason: 'Reviewed the uncertain interruption.' }
  }, options);
  assert.equal(response.status, 202);
  assert.deepEqual(order.slice(0, 2), ['record', 'claim']);
  assert.equal(response.body.interruptionDecision.disposition, 'acknowledged_unknown_outcome');
  assert.deepEqual(fixture.run.state.attempts[0], originalAttempt, 'the old attempt remains immutable');
});

test('combined interruption acknowledgment and manual-only recovery uses the post-decision state hash', async () => {
  const pathname = `/v1/songs/${ids.song}/composition-runs/${ids.run}/resume`;
  const fixture = runFixture();
  const initialStateSha256 = hash(fixture.run.state);
  let claimInput, recordCalls = 0;
  const { options } = routeOptions(fixture, { repo: {
    recordCompositionInterruptionDecision: async input => {
      recordCalls += 1;
      assert.equal(input.expectedStateSha256, initialStateSha256);
      const decision = buildCompositionInterruptionDecision({ ...input, run: fixture.run });
      fixture.run.state.interruptionDecisions = [decision];
      return { decision, stateSha256: hash(fixture.run.state), reused: false };
    },
    claimCompositionRun: async input => { claimInput = input; return fixture.run; }
  } });
  const response = await dispatchPhaseARoute({ method: 'POST', pathname, body: {
    acknowledgeUnknownOutcome: true,
    interruptionAttemptId: ids.attempt,
    expectedStateSha256: initialStateSha256,
    reason: 'Reviewed the uncertain interruption.',
    manualRecoveryOnly: true,
    recoveryStateSha256: initialStateSha256
  } }, options);

  assert.equal(response.status, 202);
  assert.equal(recordCalls, 1);
  assert.equal(claimInput.manualRecoveryOnly, true);
  assert.equal(claimInput.recoveryStateSha256, hash(fixture.run.state), 'claim validates manual recovery against the state after the durable interruption decision');

  const stale = runFixture();
  const staleHash = hash(stale.run.state);
  let staleRecords = 0, staleClaims = 0;
  const staleOptions = routeOptions(stale, { repo: {
    recordCompositionInterruptionDecision: async () => { staleRecords += 1; return {}; },
    claimCompositionRun: async () => { staleClaims += 1; return stale.run; }
  } }).options;
  await assert.rejects(dispatchPhaseARoute({ method: 'POST', pathname, body: {
    acknowledgeUnknownOutcome: true,
    interruptionAttemptId: ids.attempt,
    expectedStateSha256: staleHash,
    reason: 'Reviewed the uncertain interruption.',
    manualRecoveryOnly: true,
    recoveryStateSha256: '0'.repeat(64)
  } }, staleOptions), error => error.code === 'stale_composition_recovery');
  assert.equal(staleRecords, 0, 'mismatched source pins are rejected before persisting an interruption decision');
  assert.equal(staleClaims, 0, 'mismatched source pins are rejected before claiming the run');
});

test('resume rejects stale state, missing receipts, unacknowledged outcomes, and real-Song test labels before claim', async () => {
  for (const variant of ['stale', 'missing', 'unacknowledged', 'engineering']) {
    const fixture = runFixture(); let claims = 0, records = 0;
    const evidence = {
      ...fixture.eventStore,
      readEvent: async input => variant === 'missing' && input.eventType === 'failed' ? null : fixture.eventStore.readEvent(input)
    };
    const options = {
      song: async () => ({ id: ids.song, engineeringFixture: false }), compositionEvidence: evidence,
      start: async () => {},
      repo: {
        recordCompositionInterruptionDecision: async input => {
          records += 1;
          if (variant === 'stale' || input.expectedStateSha256 !== hash(fixture.run.state)) throw new HttpError(409, 'stale_composition_interruption', 'stale');
          return {};
        },
        claimCompositionRun: async () => { claims += 1; return fixture.run; },
        getCompositionRun: async () => fixture.run
      }
    };
    const body = {
      acknowledgeUnknownOutcome: variant !== 'unacknowledged', interruptionAttemptId: ids.attempt,
      expectedStateSha256: variant === 'stale' ? '0'.repeat(64) : hash(fixture.run.state),
      reason: 'Reviewed the uncertain interruption.',
      ...(variant === 'engineering' ? { engineeringDecision: true } : {})
    };
    await assert.rejects(dispatchPhaseARoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/composition-runs/${ids.run}/resume`, body }, options));
    assert.equal(claims, 0, `${variant} must not claim the run`);
    if (variant === 'stale') assert.equal(records, 1, 'the durable CAS rejects the stale request');
    if (variant === 'unacknowledged' || variant === 'engineering') assert.equal(records, 0);
  }
});

test('repository persists one append-only decision under state-hash CAS and is idempotent', async () => {
  const fixture = runFixture({ summary: null }), fake = fakeSql(fixture), original = structuredClone(fixture.run.state);
  const input = {
    songId: ids.song, id: ids.run, expectedStateSha256: hash(original), attemptId: ids.attempt,
    startedReceipt: fixture.startedReceipt, failedReceipt: fixture.failedReceipt, reason: 'Reviewed the uncertain interruption.'
  };
  const first = await recordCompositionInterruptionDecision(input, { database: fake.database, Sql: fake.Sql });
  const afterFirst = JSON.parse(fake.state.runRow.StateJson);
  assert.equal(fake.state.updates, 1);
  assert.equal(fake.state.committed, true);
  assert.equal(afterFirst.interruptionDecisions.length, 1);
  assert.deepEqual(afterFirst.attempts, original.attempts);
  assert.deepEqual(afterFirst.units, original.units);
  assert.equal(first.decision.disposition, 'acknowledged_unknown_outcome');

  const reused = await recordCompositionInterruptionDecision(input, { database: fake.database, Sql: fake.Sql });
  assert.equal(reused.reused, true);
  assert.equal(reused.decision.id, first.decision.id);
  assert.equal(fake.state.updates, 1, 'replay must not append a duplicate decision');
});

test('repository rejects stale CAS, missing receipts, and an exhausted stage without updating state', async () => {
  const staleFixture = runFixture(), staleFake = fakeSql(staleFixture);
  await assert.rejects(recordCompositionInterruptionDecision({
    songId: ids.song, id: ids.run, expectedStateSha256: '0'.repeat(64), attemptId: ids.attempt,
    startedReceipt: staleFixture.startedReceipt, failedReceipt: staleFixture.failedReceipt, reason: 'Reviewed.'
  }, { database: staleFake.database, Sql: staleFake.Sql }), error => error.code === 'stale_composition_interruption');
  assert.equal(staleFake.state.updates, 0);

  const missingFixture = runFixture(), missingFake = fakeSql(missingFixture);
  await assert.rejects(recordCompositionInterruptionDecision({
    songId: ids.song, id: ids.run, expectedStateSha256: hash(missingFixture.run.state), attemptId: ids.attempt,
    startedReceipt: missingFixture.startedReceipt, failedReceipt: null, reason: 'Reviewed.'
  }, { database: missingFake.database, Sql: missingFake.Sql }));
  assert.equal(missingFake.state.updates, 0);

  const exhaustedFixture = runFixture(), exhaustedFake = fakeSql(exhaustedFixture);
  exhaustedFixture.run.state.attempts.unshift({ ...structuredClone(exhaustedFixture.attempt), id: 'older-dispatch', attempt: 0 });
  exhaustedFake.state.runRow.StateJson = stableJson(exhaustedFixture.run.state);
  await assert.rejects(recordCompositionInterruptionDecision({
    songId: ids.song, id: ids.run, expectedStateSha256: hash(exhaustedFixture.run.state), attemptId: ids.attempt,
    startedReceipt: exhaustedFixture.startedReceipt, failedReceipt: exhaustedFixture.failedReceipt, reason: 'Reviewed.'
  }, { database: exhaustedFake.database, Sql: exhaustedFake.Sql }), /bounded retry/i);
  assert.equal(exhaustedFake.state.updates, 0);
});

test('semantic correction lookup falls back only to the exact kept legacy attachment', async () => {
  for (const attached of [true, false]) {
    const fixture = runFixture();
    fixture.attempt.validationFailed = true;
    fixture.run.state.units = [{ occurrenceId: 'opening' }, { occurrenceId: 'ending' }];
    fixture.run.state.composition = { schemaVersion: 3}; fixture.run.state.compositionSha256 = hash(fixture.run.state.composition);
    fixture.run.state.planConformance = { status: 'review_required', contractVersion: 1, planSha256: fixture.run.state.planSha256, compositionSha256: fixture.run.state.compositionSha256, failedOccurrenceIds: ['ending'] };
    if (attached) {
      const decisionId = '5f8e9911-8a1b-4339-8c82-5c09ec334231';
      fixture.run.state.unitRecoveryDecisions = [{ id: decisionId, status: 'kept', source: { attemptId: ids.attempt, occurrenceId: 'ending', mode: 'validation_failed' } }];
      fixture.run.state.unitRecoveryAttachments = [{ decisionId, occurrenceId: 'ending', targetUnitIndex: 1, sourceAttemptId: ids.attempt, replacesExistingUnit: false }];
    }
    let requestedAttempt = null;
    const evidence = { ...fixture.eventStore, readCompleted: async ({ attemptId }) => { requestedAttempt = attemptId; return {}; } };
    const options = {
      song: async () => ({ id: ids.song, engineeringFixture: false }), compositionEvidence: evidence,
      repo: { getCompositionRun: async () => fixture.run },
      start: async () => {}
    };
    const action = dispatchPhaseARoute({ method: 'GET', pathname: `/v1/songs/${ids.song}/composition-runs/${ids.run}/correction`, query: { occurrenceId: 'ending' } }, options);
    if (attached) {
      await assert.rejects(action);
      assert.equal(requestedAttempt, ids.attempt, 'the exact attached legacy attempt receipt is consulted');
    } else {
      await assert.rejects(action, error => error.code === 'composition_recovery_unavailable');
      assert.equal(requestedAttempt, null, 'an unrelated failed attempt is never selected');
    }
  }
});
