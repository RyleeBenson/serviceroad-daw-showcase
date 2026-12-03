import { HttpError, requireUuid, stableUuid } from './domain.mjs';
import { continuationHash } from './continuation-contract.mjs';
import { continuationJobEngineReadable } from './continuation-engine-history.mjs';

export const CONTINUATION_ARCHIVE_MAX_BYTES = 8 * 1024 * 1024;
const terminal = new Set(['completed', 'failed', 'cancelled']);
export function continuationArchiveEligible(job) {
  if (!job || !terminal.has(job.status)) return false;
  if (job.status === 'completed') return job.finalizationStarted === true && Boolean(job.output && job.retained && job.completedAt) && !job.cancelRequested;
  // A retained result or acquired commit latch still needs registration/recovery.
  return !job.retained && !job.finalizationStarted;
}
function invalid() { throw new HttpError(503, 'continuation_archive_integrity', 'Retained continuation history could not be verified. No inference was restarted.'); }
export function continuationArchiveKey({ ownerKey, songId, jobId }) {
  if (typeof ownerKey !== 'string' || !ownerKey || ownerKey.length > 256) invalid();
  return { ownerKey, songId: requireUuid(songId, 'songId'), ...(jobId ? { jobId: requireUuid(jobId, 'jobId') } : {}) };
}
export function createContinuationArchive(job) {
  const value = { schemaVersion: 1, kind: 'continuation_job_archive', job: structuredClone(job), jobHash: continuationHash(job),
    requestHash: job.requestHash, retainedHash: continuationHash(job.retained ?? null), outputHash: continuationHash(job.output ?? null) };
  return verifyContinuationArchive(value, { ownerKey: job.ownerKey, songId: job.songId, jobId: job.id });
}
export function verifyContinuationArchive(value, rawKey) {
  const key = continuationArchiveKey(rawKey), job = value?.job;
  if (!job || !continuationJobEngineReadable(job) || value.schemaVersion !== 1 || value.kind !== 'continuation_job_archive' || !continuationArchiveEligible(job)
    || job.ownerKey !== key.ownerKey || job.songId !== key.songId || job.id !== key.jobId
    || typeof job.idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(job.idempotencyKey)
    || job.id !== stableUuid(`continuation:${job.ownerKey}:${job.songId}:${job.idempotencyKey}`)
    || value.jobHash !== continuationHash(job) || job.requestHash !== continuationHash(job.request)
    || job.conditioningSha256 !== continuationHash(job.conditioning)
    || value.requestHash !== job.requestHash || value.retainedHash !== continuationHash(job.retained ?? null)
    || value.outputHash !== continuationHash(job.output ?? null)) invalid();
  return value;
}
