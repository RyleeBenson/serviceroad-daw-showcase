import { HttpError } from './domain.mjs';
import { continuationHash } from './continuation-contract.mjs';
import { continuationJobUsesCurrentEngine } from './continuation-engine-history.mjs';
import { verifyContinuationResult } from './continuation-result.mjs';

const fail = message => { throw new HttpError(409, 'continuation_saved_result_unavailable', message); };
function eligible(job) {
  if (!job || !continuationJobUsesCurrentEngine(job) || !job.dispatchAttempted || job.cancelRequested) return false;
  if (job.revalidation) return job.recoveryMode === 'saved_result_only' && continuationHash(job.revalidation.proof) === job.revalidation.proofSha256;
  return job.status === 'failed' && !job.retained && !job.output && !job.finalizationStarted;
}
function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || !/^[a-f0-9]{64}$/.test(input.proofSha256 ?? '')) fail('Use the exact saved-result revalidation identity.');
}
function descriptor(proof, proofSha256, status) {
  return { mode: 'saved_result_only', jobId: proof.jobId, requestHash: proof.requestHash, resultSha256: proof.resultSha256,
    proofSha256, inferenceWillNotRepeat: true, ...(status ? { status } : {}) };
}
/** Explicit recovery of immutable published output. Observation loads metadata
 * only. Full validation precedes every admission write. No inference capability
 * is accepted by this service. */
export function createContinuationSavedResultRecovery({ jobs, inspectSavedResult, loadSavedResult, verify = verifyContinuationResult, getAsset, getSongAudioSource }) {
  async function observe(key) {
    const job = await jobs.readRecoveryJob(key);
    if (!eligible(job)) return null;
    if (job.revalidation) return descriptor(job.revalidation.proof, job.revalidation.proofSha256, job.revalidation.status);
    try {
      const evidence = await inspectSavedResult(job);
      return descriptor(evidence.proof, evidence.proofSha256);
    } catch { return null; }
  }
  async function preflight(key, input) {
    validateInput(input);
    const job = await jobs.readRecoveryJob(key);
    if (!eligible(job)) fail('This exact failed result is not eligible for saved-only recovery.');
    if (job.revalidation && job.revalidation.proofSha256 !== input.proofSha256) fail('The saved recovery identity changed.');
    const result = await loadSavedResult(job, input.proofSha256);
    try {
      if (result.savedResultProofSha256 !== input.proofSha256 || continuationHash(result.savedResultProof) !== input.proofSha256) fail('The loaded saved-result proof changed.');
      await verify(job, result);
      const [source, original] = await Promise.all([getSongAudioSource(job.songId, job.source.assetId), getAsset(job.source.assetId)]);
      if (!source || original?.sha256 !== job.source.sha256) fail('The unchanged original source must still be linked to this Song.');
      return { job, expectedJobSha256: continuationHash(job), proof: result.savedResultProof, proofSha256: result.savedResultProofSha256,
        recovery: descriptor(result.savedResultProof, result.savedResultProofSha256, job.revalidation?.status) };
    } finally { await result.cleanup?.(); }
  }
  async function check(key, input) { return { recovery: (await preflight(key, input)).recovery }; }
  async function recover(key, input) {
    validateInput(input);
    // Same-proof active/completed retries are pure observations. They must not
    // seize a worker lease or repeat even the persistence phase.
    const existing = await jobs.readRecoveryJob(key);
    if (eligible(existing) && existing.revalidation?.proofSha256 === input?.proofSha256
      && ['queued', 'running', 'completed'].includes(existing.revalidation.status)) {
      return { job: await jobs.get(key), reused: true };
    }
    const checked = await preflight(key, input);
    return jobs.admitSavedResultRecovery(key, checked);
  }
  return { observe, check, recover };
}
