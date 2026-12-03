import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getQueueReadiness } from '../src/repository.mjs';
import { queueReadinessObservation, queueReadinessDetailLimit } from '../src/queue-readiness.mjs';

const now = '2026-10-02T04:00:00.000Z';
const uuid = number => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
function job(overrides = {}) {
  return { JobId: uuid(1), GenerationId: uuid(2), Status: 'queued', AttemptCount: 0, RecordedAttempts: 0,
    QueuedAt: now, WorkerAssigned: 0, JobTokenPresent: 0, WorkerOwnerMatchesLease: 0, ...overrides };
}
function row(jobs = [], overrides = {}) {
  return { ObservedAt: now, RelevantJobCount: jobs.length,
    ActiveJobCount: jobs.filter(job => job.Status !== 'outcome_unknown').length,
    QueuedJobCount: jobs.filter(job => job.Status === 'queued').length,
    StartingJobCount: jobs.filter(job => job.Status === 'starting_renderer').length,
    RunningJobCount: jobs.filter(job => job.Status === 'running').length,
    UnknownJobCount: jobs.filter(job => job.Status === 'outcome_unknown').length,
    WorkerLeasePresent: 0, WorkerLeaseActive: 0, WorkerLeaseTokenPresent: 0,
    JobsJson: JSON.stringify(jobs), ...overrides };
}
const lease = active => ({ WorkerLeasePresent: 1, WorkerLeaseTokenPresent: 1, WorkerLeaseActive: Number(active),
  WorkerLeaseExpiresAt: active ? '2026-10-02T04:01:00Z' : '2026-10-02T03:59:00Z', WorkerLeaseUpdatedAt: '2026-10-02T03:58:00Z' });

test('empty complete inventory is observational only and does not grant dispatch or retry authority', () => {
  const result = queueReadinessObservation(row());
  assert.equal(result.readiness.status, 'clear');
  assert.equal(result.inventory.complete, true);
  assert.equal(result.workerLease.status, 'missing');
  assert.equal(result.readiness.activationAuthorized, false);
  assert.equal(result.readiness.singleJobGuarantee, false);
  assert.equal(result.readiness.automaticRetryPermitted, false);
  assert.equal(result.controlApiProviderDispatchEnabled, false);
  assert.equal(result.observationOnly, true);
});
test('expired lease does not imply active ownership; nonexpired lease blocks a clear observation', () => {
  const expired = queueReadinessObservation(row([], lease(false)));
  assert.equal(expired.workerLease.status, 'expired'); assert.equal(expired.readiness.status, 'clear');
  const active = queueReadinessObservation(row([], lease(true)));
  assert.equal(active.workerLease.status, 'active'); assert.equal(active.readiness.status, 'blocked');
  assert.deepEqual(active.readiness.blockers, ['worker_lease_active']);
});
test('queued job is visible with no fabricated attempt, and prevents activation from being called clear', () => {
  const result = queueReadinessObservation(row([job()]));
  assert.equal(result.readiness.status, 'blocked'); assert.equal(result.jobs[0].latestAttempt, null);
  assert.deepEqual(result.jobs[0].assessment, { preDispatch: false, dispatchArmedOrAmbiguous: false, outcomeUnknown: false, inconsistentState: false });
  assert.deepEqual(result.inventory.totals, { relevant: 1, active: 1, queued: 1, startingRenderer: 0, running: 0, outcomeUnknown: 0 });
});
test('pre-dispatch claim with expired owner is described, never requeued', () => {
  const input = row([job({ Status: 'starting_renderer', StartedAt: now, WorkerAssigned: 1, JobTokenPresent: 1, WorkerOwnerMatchesLease: 1 })], lease(false));
  const before = structuredClone(input); const result = queueReadinessObservation(input);
  assert.deepEqual(input, before); assert.equal(result.jobs[0].assessment.preDispatch, true);
  assert.equal(result.jobs[0].assessment.dispatchArmedOrAmbiguous, false);
  assert.equal(result.jobs[0].status, 'starting_renderer'); assert.equal(result.workerLease.status, 'expired');
  assert.ok(result.readiness.blockers.includes('pre_dispatch_jobs_present'));
});
for (const status of ['starting_renderer', 'running', 'outcome_unknown']) {
  test(`${status} attempt is dispatch-armed or ambiguous; terminal unknown is never queued/retryable`, () => {
    const result = queueReadinessObservation(row([job({ Status: status, AttemptCount: 1, RecordedAttempts: 1,
      LatestAttemptId: uuid(3), LatestAttemptNumber: 1, LatestAttemptStatus: status,
      WorkerAssigned: 1, JobTokenPresent: 1, WorkerOwnerMatchesLease: 1 })], lease(false)));
    assert.equal(result.readiness.status, 'blocked'); assert.equal(result.jobs[0].assessment.dispatchArmedOrAmbiguous, true);
    assert.equal(result.jobs[0].status, status); assert.equal(result.readiness.automaticRetryPermitted, false);
    if (status === 'outcome_unknown') {
      assert.equal(result.inventory.totals.active, 0); assert.equal(result.inventory.totals.outcomeUnknown, 1);
      assert.equal(result.jobs[0].assessment.outcomeUnknown, true);
      assert.ok(result.readiness.blockers.includes('outcome_unknown_jobs_present'));
    }
  });
}
test('queued attempted work, missing fences and mismatched attempt counts fail closed', () => {
  for (const change of [
    { AttemptCount: 1, RecordedAttempts: 0 },
    { Status: 'running', AttemptCount: 0, RecordedAttempts: 0 },
    { Status: 'starting_renderer', WorkerAssigned: 1, JobTokenPresent: 0 },
    { Status: 'starting_renderer', WorkerAssigned: 1, JobTokenPresent: 1, WorkerOwnerMatchesLease: 0 },
    { RecordedAttempts: 1, LatestAttemptId: uuid(3), LatestAttemptNumber: 1, LatestAttemptStatus: 'outcome_unknown' }
  ]) {
    const result = queueReadinessObservation(row([job(change)]));
    assert.equal(result.readiness.status, 'blocked'); assert.equal(result.jobs[0].assessment.inconsistentState, true);
  }
});
test('truncation, missing rows, status-count skew and duplicate IDs never report clear', () => {
  const capped = Array.from({ length: queueReadinessDetailLimit }, (_, n) => job({ JobId: uuid(n * 2 + 1), GenerationId: uuid(n * 2 + 2) }));
  for (const input of [row(capped, { RelevantJobCount: 101, ActiveJobCount: 101, QueuedJobCount: 101 }),
    row([], { RelevantJobCount: 1, ActiveJobCount: 1, QueuedJobCount: 1 }), row([job()], { RunningJobCount: 1 }), row([job(), job()])]) {
    const result = queueReadinessObservation(input); assert.equal(result.inventory.complete, false);
    assert.equal(result.readiness.status, 'incomplete'); assert.ok(result.readiness.blockers.includes('incomplete_observation'));
  }
  assert.equal(queueReadinessObservation(row(capped, { RelevantJobCount: 101, ActiveJobCount: 101, QueuedJobCount: 101 })).inventory.truncated, true);
});
test('malformed/incomplete SQL result and unsafe counts fail closed with a sanitized error', () => {
  for (const input of [null, row([], { JobsJson: 'secret-broken-json' }), row([], { ActiveJobCount: undefined }),
    row([], { RelevantJobCount: '9007199254740993' }), row([], { WorkerLeasePresent: null }), row([], { ObservedAt: null }),
    row([job({ RecordedAttempts: 1, LatestAttemptId: 'secret-invalid' })])]) {
    assert.throws(() => queueReadinessObservation(input), error => error.code === 'queue_readiness_unavailable' && !error.message.includes('secret'));
  }
});
test('contradictory attempt and lease reads fail closed instead of losing unknown outcomes', () => {
  for (const input of [
    row([job({ Status: 'starting_renderer', LatestAttemptId: uuid(3), LatestAttemptNumber: 1, LatestAttemptStatus: 'outcome_unknown' })]),
    row([job({ LatestAttemptStatus: 'running' })]),
    row([], { WorkerLeaseActive: undefined }), row([], { WorkerLeaseActive: 1 }),
    row([], { WorkerLeaseExpiresAt: now }), row([], { WorkerLeaseUpdatedAt: now }),
    row([], { ...lease(true), WorkerLeaseActive: 0 }), row([], { ...lease(false), WorkerLeaseActive: 1 }),
    row([], { JobsJson: '[null]' })
  ]) {
    assert.throws(() => queueReadinessObservation(input), { code: 'queue_readiness_unavailable' });
  }
  const boundary = queueReadinessObservation(row([], { ...lease(false), WorkerLeaseExpiresAt: now }));
  assert.equal(boundary.workerLease.status, 'expired');
});
test('malformed counter/time types never become a clear zero-count observation', () => {
  for (const value of [false, [], {}, ' ', '0x0', null]) {
    assert.throws(() => queueReadinessObservation(row([], { ActiveJobCount: value })), { code: 'queue_readiness_unavailable' });
    assert.throws(() => queueReadinessObservation(row([], { ObservedAt: value })), { code: 'queue_readiness_unavailable' });
  }
  assert.equal(queueReadinessObservation(row([], { ActiveJobCount: '0' })).inventory.complete, true);
});
test('invalid attempt numbering or terminal attempt on a nonterminal job is inconsistent', () => {
  for (const change of [ { LatestAttemptNumber: 2 }, { Status: 'starting_renderer', LatestAttemptStatus: 'succeeded' },
    { Status: 'starting_renderer', LatestAttemptStatus: 'failed' }, { Status: 'starting_renderer', LatestAttemptStatus: 'outcome_unknown' } ]) {
    const result = queueReadinessObservation(row([job({ Status: 'running', AttemptCount: 1, RecordedAttempts: 1,
      LatestAttemptId: uuid(3), LatestAttemptNumber: 1, LatestAttemptStatus: 'running',
      WorkerAssigned: 1, JobTokenPresent: 1, WorkerOwnerMatchesLease: 1, ...change })], lease(true)));
    assert.equal(result.jobs[0].assessment.inconsistentState, true);
    assert.equal(result.readiness.status, 'blocked');
  }
});
test('allowlisted result omits raw worker/job tokens, prompt, errors, worker IDs and receipt data', () => {
  const secret = 'do-not-expose';
  const result = queueReadinessObservation(row([job({ LeaseToken: secret, WorkerId: secret, RequestJson: secret, ErrorMessage: secret, ReceiptJson: secret })], { LeaseToken: secret, WorkerId: secret }));
  assert.ok(!JSON.stringify(result).includes(secret));
});
test('provider-enabled configuration itself prevents a clear activation observation', () => {
  const result = queueReadinessObservation(row(), { dispatchEnabled: true });
  assert.equal(result.readiness.status, 'blocked'); assert.ok(result.readiness.blockers.includes('control_api_dispatch_enabled'));
});
test('repository uses exactly one parameterized SELECT, existing tables, database expiry and bounded details', async () => {
  const statements = [], inputs = {};
  const database = async fn => fn({ request() { return { input(name, type, value) { inputs[name] = value; return this; }, async query(statement) { statements.push(statement); return { recordset: [row()] }; } }; } });
  const result = await getQueueReadiness({ database });
  assert.equal(result.readiness.status, 'clear'); assert.equal(statements.length, 1);
  assert.deepEqual(inputs, { leaseName: 'service-road-renderer-worker', detailLimit: 100 });
  const statement = statements[0];
  assert.doesNotMatch(statement, /\b(?:INSERT|UPDATE|DELETE|MERGE|EXEC|CREATE|ALTER|DROP|UPDLOCK|HOLDLOCK|READPAST|NOLOCK)\b/i);
  assert.deepEqual([...new Set([...statement.matchAll(/dbo\.(\w+)/g)].map(match => match[1]))].sort(), ['GenerationAttempts', 'Jobs', 'WorkerLeases']);
  assert.match(statement, /DECLARE @observedAt datetime2\(3\)=SYSUTCDATETIME\(\)/);
  assert.match(statement, /lease\.ExpiresAt>@observedAt/);
  assert.match(statement, /TOP \(@detailLimit\)/); assert.match(statement, /COUNT_BIG\(\*\)/);
  assert.match(statement, /ORDER BY j\.QueuedAt,j\.JobId FOR JSON PATH/);
  assert.doesNotMatch(statement, /RequestJson|ReceiptJson|ErrorMessage|LastError/);
});
test('API observation is immediately behind existing auth, before any dispatch/wake path', async () => {
  const source = await readFile(new URL('../src/api.mjs', import.meta.url), 'utf8');
  const branch = source.slice(source.indexOf('await authorizeRequest(request);'), source.indexOf('if (await dispatchStemApi'));
  assert.match(branch, /\/v1\/operations\/queue-readiness/); assert.match(branch, /getQueueReadiness/);
  assert.doesNotMatch(branch, /notifyWorker|\.kick\(|assertProviderDispatchEnabled|claim|repair|requeue/);
});
