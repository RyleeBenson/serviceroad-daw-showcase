import { HttpError, requireUuid, stableUuid } from './domain.mjs';
import { waveformHash } from './waveform-contract.mjs';

export const WAVEFORM_ARCHIVE_MAX_BYTES = 1024 * 1024;
const terminal = new Set(['completed', 'failed', 'cancelled']);
export function waveformArchiveEligible(job) {
  if (!job || !terminal.has(job.status)) return false;
  if (job.status === 'completed') return job.finalizationStarted === true && Boolean(job.output && job.retained && job.completedAt) && !job.cancelRequested;
  // A retained result or acquired commit latch still needs registration/recovery.
  return !job.retained && !job.finalizationStarted;
}
function invalid() { throw new HttpError(503, 'waveform_archive_integrity', 'Retained waveform history could not be verified. No inference was restarted.'); }
export function waveformArchiveKey({ ownerKey, songId, jobId }) {
  if (typeof ownerKey !== 'string' || !ownerKey || ownerKey.length > 256) invalid();
  return { ownerKey, songId: requireUuid(songId, 'songId'), ...(jobId ? { jobId: requireUuid(jobId, 'jobId') } : {}) };
}
export function createWaveformArchive(job) {
  const value = { schemaVersion: 1, kind: 'waveform_job_archive', job: structuredClone(job), jobHash: waveformHash(job),
    requestHash: job.requestHash, retainedHash: waveformHash(job.retained ?? null), outputHash: waveformHash(job.output ?? null) };
  return verifyWaveformArchive(value, { ownerKey: job.ownerKey, songId: job.songId, jobId: job.id });
}
export function verifyWaveformArchive(value, rawKey) {
  const key = waveformArchiveKey(rawKey), job = value?.job;
  if (!job || value.schemaVersion !== 1 || value.kind !== 'waveform_job_archive' || !waveformArchiveEligible(job)
    || job.ownerKey !== key.ownerKey || job.songId !== key.songId || job.id !== key.jobId
    || typeof job.idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(job.idempotencyKey)
    || job.id !== stableUuid(`waveform:${job.ownerKey}:${job.songId}:${job.idempotencyKey}`)
    || value.jobHash !== waveformHash(job) || job.requestHash !== waveformHash(job.request)
    || value.requestHash !== job.requestHash || value.retainedHash !== waveformHash(job.retained ?? null)
    || value.outputHash !== waveformHash(job.output ?? null)) invalid();
  return value;
}
