import { HttpError } from './domain.mjs';

export const queueReadinessDetailLimit = 100;
const relevantStatuses = ['queued', 'starting_renderer', 'running', 'outcome_unknown'];
const attemptStatuses = ['starting_renderer', 'running', 'succeeded', 'failed', 'outcome_unknown'];
const unavailable = () => new HttpError(503, 'queue_readiness_unavailable', 'A complete queue observation could not be read. Keep provider dispatch disabled.');
const count = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) throw unavailable();
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw unavailable();
  return result;
};
const flag = value => {
  if (![0, 1, false, true].includes(value)) throw unavailable();
  return value === 1 || value === true;
};
const timestamp = value => {
  if (!(value instanceof Date) && !(typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value))) throw unavailable();
  // SQL FOR JSON emits UTC datetime2 without a timezone suffix.
  const input = typeof value === 'string' && !/(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? `${value}Z` : value;
  const date = input instanceof Date ? input : new Date(input);
  if (value == null || !Number.isFinite(date.getTime())) throw unavailable();
  return date.toISOString();
};
const id = value => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw unavailable();
  return value;
};

/** Observational only: no locking, reservation, mutation, or permission to dispatch. */
export function queueReadinessObservation(row, { dispatchEnabled = false } = {}) {
  if (!row) throw unavailable();
  const observedAt = timestamp(row.ObservedAt);
  const totals = {
    relevant: count(row.RelevantJobCount), active: count(row.ActiveJobCount), queued: count(row.QueuedJobCount),
    startingRenderer: count(row.StartingJobCount), running: count(row.RunningJobCount), outcomeUnknown: count(row.UnknownJobCount)
  };
  const leasePresent = flag(row.WorkerLeasePresent);
  const leaseActive = flag(row.WorkerLeaseActive);
  const workerLease = {
    status: !leasePresent ? 'missing' : leaseActive ? 'active' : 'expired',
    tokenPresent: flag(row.WorkerLeaseTokenPresent),
    expiresAt: leasePresent ? timestamp(row.WorkerLeaseExpiresAt) : null,
    updatedAt: leasePresent ? timestamp(row.WorkerLeaseUpdatedAt) : null
  };
  if ((leasePresent && !workerLease.tokenPresent) || (!leasePresent &&
    (workerLease.tokenPresent || leaseActive || row.WorkerLeaseExpiresAt != null || row.WorkerLeaseUpdatedAt != null))) throw unavailable();
  if (leasePresent && leaseActive !== (Date.parse(workerLease.expiresAt) > Date.parse(observedAt))) throw unavailable();
  let details;
  try { details = JSON.parse(row.JobsJson); } catch { throw unavailable(); }
  if (!Array.isArray(details) || details.length > queueReadinessDetailLimit) throw unavailable();
  const jobs = details.map(job => {
    if (!job || typeof job !== 'object' || Array.isArray(job)) throw unavailable();
    const status = job.Status;
    if (!relevantStatuses.includes(status)) throw unavailable();
    const attemptCount = count(job.AttemptCount);
    const recordedAttempts = count(job.RecordedAttempts);
    // Independent aggregate/latest reads can disagree during concurrent writes.
    // Never erase a visible armed/unknown attempt by trusting a zero count.
    if (recordedAttempts === 0 && [job.LatestAttemptId, job.LatestAttemptNumber, job.LatestAttemptStatus].some(value => value != null)) throw unavailable();
    const latestAttempt = recordedAttempts ? {
      id: id(job.LatestAttemptId), number: count(job.LatestAttemptNumber), status: job.LatestAttemptStatus
    } : null;
    if (latestAttempt && (!attemptStatuses.includes(latestAttempt.status) || latestAttempt.number < 1)) throw unavailable();
    const fencing = {
      jobTokenPresent: flag(job.JobTokenPresent), workerAssigned: flag(job.WorkerAssigned),
      workerOwnerMatchesLease: flag(job.WorkerOwnerMatchesLease)
    };
    const outcomeUnknown = status === 'outcome_unknown' || latestAttempt?.status === 'outcome_unknown';
    const preDispatch = status === 'starting_renderer' && attemptCount === 0 && recordedAttempts === 0;
    const dispatchArmedOrAmbiguous = outcomeUnknown || status === 'running' || attemptCount > 0 || recordedAttempts > 0;
    const inconsistentState = attemptCount > 1 || recordedAttempts !== attemptCount ||
      (latestAttempt !== null && latestAttempt.number !== 1) ||
      (['starting_renderer', 'running'].includes(status) && latestAttempt !== null && ['succeeded', 'failed', 'outcome_unknown'].includes(latestAttempt.status)) ||
      (status === 'queued' && (dispatchArmedOrAmbiguous || fencing.workerAssigned || fencing.jobTokenPresent)) ||
      (['starting_renderer', 'running'].includes(status) && (!fencing.workerAssigned || !fencing.jobTokenPresent || !fencing.workerOwnerMatchesLease)) ||
      (status === 'running' && (!latestAttempt || latestAttempt.status !== 'running')) ||
      (status === 'outcome_unknown' && (!latestAttempt || latestAttempt.status !== 'outcome_unknown'));
    return {
      id: id(job.JobId), generationId: id(job.GenerationId), status,
      queuedAt: timestamp(job.QueuedAt), startedAt: job.StartedAt == null ? null : timestamp(job.StartedAt),
      attemptCount, recordedAttempts, latestAttempt, fencing,
      assessment: { preDispatch, dispatchArmedOrAmbiguous, outcomeUnknown, inconsistentState }
    };
  });
  const truncated = totals.relevant > queueReadinessDetailLimit;
  const complete = !truncated && totals.relevant === jobs.length && totals.relevant === totals.active + totals.outcomeUnknown &&
    totals.active === totals.queued + totals.startingRenderer + totals.running &&
    totals.queued === jobs.filter(job => job.status === 'queued').length &&
    totals.startingRenderer === jobs.filter(job => job.status === 'starting_renderer').length &&
    totals.running === jobs.filter(job => job.status === 'running').length &&
    totals.outcomeUnknown === jobs.filter(job => job.status === 'outcome_unknown').length &&
    new Set(jobs.map(job => job.id.toLowerCase())).size === jobs.length &&
    new Set(jobs.map(job => job.generationId.toLowerCase())).size === jobs.length;
  const blockers = [];
  if (!complete) blockers.push('incomplete_observation');
  if (dispatchEnabled) blockers.push('control_api_dispatch_enabled');
  if (totals.active > 0 || jobs.some(job => job.status !== 'outcome_unknown')) blockers.push('active_jobs_present');
  if (totals.outcomeUnknown > 0 || jobs.some(job => job.assessment.outcomeUnknown)) blockers.push('outcome_unknown_jobs_present');
  if (workerLease.status === 'active') blockers.push('worker_lease_active');
  if (jobs.some(job => job.assessment.preDispatch)) blockers.push('pre_dispatch_jobs_present');
  if (jobs.some(job => job.assessment.dispatchArmedOrAmbiguous)) blockers.push('dispatch_armed_or_ambiguous_jobs_present');
  if (jobs.some(job => job.assessment.inconsistentState)) blockers.push('inconsistent_job_state');
  return {
    observedAt, observationOnly: true, scope: 'renderer_jobs_only',
    controlApiProviderDispatchEnabled: dispatchEnabled,
    readiness: {
      status: !complete ? 'incomplete' : blockers.length ? 'blocked' : 'clear', blockers,
      activationAuthorized: false, singleJobGuarantee: false, automaticRetryPermitted: false
    },
    inventory: { complete, truncated, detailLimit: queueReadinessDetailLimit, returned: jobs.length, totals },
    workerLease, jobs
  };
}
