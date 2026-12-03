import { randomUUID, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError, stableUuid, stableJson, requireUuid } from './domain.mjs';
import { CONTINUATION_ENGINE, CONTINUATION_LIMITS, continuationHash, continuationCapabilities } from './continuation-contract.mjs';
import { continuationJobEngineReadable, continuationJobUsesCurrentEngine } from './continuation-engine-history.mjs';
import { continuationRuntimeQualified, continuationDispatchAuthorized } from './continuation-worker-config.mjs';
import { createContinuationArchive, verifyContinuationArchive, continuationArchiveEligible, continuationArchiveKey } from './continuation-job-archive.mjs';

const terminal = new Set(['completed', 'failed', 'cancelled']);
const copy = value => structuredClone(value);
function publicJob(job, now) {
  if (!job) return null;
  const { ownerKey, request, requestHash, projectId, leaseToken, leaseUntil, workerId, retained, conditioning, ...visible } = copy(job);
  if (visible.status === 'running' && leaseUntil <= now) { visible.status = 'recovery_required'; visible.error = { code: 'continuation_worker_interrupted', message: 'The worker stopped reporting. Saved evidence is retained; inference will not be repeated automatically.' }; }
  return visible;
}

export function createContinuationJobs({ store, enabled = false, now = Date.now, limits = CONTINUATION_LIMITS, coordinatorReady = async () => true }) {
  async function ledger() {
    const state = await store.readVersioned();
    if (state && (state.value.version !== 1 || !Array.isArray(state.value.jobs) || state.value.jobs.length > 256 || state.value.cursorSecret !== undefined && !/^[a-f0-9]{64}$/.test(state.value.cursorSecret))) throw new Error('Invalid continuation ledger.');
    for (const job of state?.value.jobs ?? []) {
      if (!continuationJobEngineReadable(job) || job.requestHash !== continuationHash(job.request) || job.conditioningSha256 !== continuationHash(job.conditioning)) throw new Error('Continuation ledger input evidence changed.');
      const r = job.revalidation;
      if (r && (job.recoveryMode !== 'saved_result_only' || r.mode !== 'saved_result_only' || r.proofSha256 !== continuationHash(r.proof)
        || r.originalFailureSha256 !== continuationHash(r.originalFailure) || r.originalFailure?.status !== 'failed'
        || r.proof?.jobId !== job.id || r.proof.requestHash !== job.requestHash || r.proof.conditioningSha256 !== job.conditioningSha256 || r.proof.enginePin !== job.enginePin
        || !Number.isSafeInteger(r.attemptCount) || r.attemptCount < 1 || !r.latestAttempt || typeof r.latestAttempt.admittedAt !== 'string')) throw new Error('Continuation saved-result recovery evidence changed.');
    }
    return state ?? { value: { version: 1, jobs: [], worker: null }, etag: null };
  }
  async function change(fn) {
    for (let i = 0; i < 12; i++) {
      const state = await ledger(), next = copy(state.value), result = await fn(next);
      if (state.etag !== null && stableJson(next) === stableJson(state.value)) return result;
      if (await store.compareAndSwap(state.etag, next)) return result;
      await new Promise(resolve => setTimeout(resolve, 5 + i * 3));
    }
    throw new HttpError(503, 'continuation_store_busy', 'The job ledger is busy. Reconcile this same request key before retrying.');
  }
  async function archived(key) {
    const retained = await store.readArchive(key);
    return retained ? copy(verifyContinuationArchive(retained, key).job) : null;
  }
  async function find(rawKey) {
    const key = continuationArchiveKey(rawKey), hot = (await ledger()).value.jobs.find(job => job.id === key.jobId);
    if (hot) return hot.ownerKey === key.ownerKey && hot.songId === key.songId ? copy(hot) : null;
    return archived(key);
  }
  async function archive(rawKey) {
    const key = continuationArchiveKey(rawKey), job = await find(key);
    if (!job) throw new HttpError(404, 'not_found', 'Continuation job was not found for this Song.');
    if (!continuationArchiveEligible(job)) throw new HttpError(409, 'continuation_archive_blocked', 'Active, uncertain or unregistered continuation results must remain in the recovery ledger.');
    const envelope = createContinuationArchive(job);
    await store.writeArchive(key, envelope);
    // Never trust an upload acknowledgement alone. The immutable bytes are a
    // permanent same-key tombstone before the CAS can release hot capacity.
    const readback = await store.readArchive(key);
    if (!readback || stableJson(verifyContinuationArchive(readback, key)) !== stableJson(envelope)) throw new Error('Continuation archive readback differs from the retained job.');
    return change(state => {
      const index = state.jobs.findIndex(item => item.id === job.id);
      if (index >= 0) {
        if (continuationHash(state.jobs[index]) !== envelope.jobHash || !continuationArchiveEligible(state.jobs[index])) throw new HttpError(409, 'continuation_archive_changed', 'The continuation result changed before archival; its recovery state was retained.');
        state.jobs.splice(index, 1);
      }
      return publicJob(envelope.job, now());
    });
  }
  function active(job, token) {
    if (!continuationJobUsesCurrentEngine(job)) throw new HttpError(409, 'continuation_engine_mismatch', 'Historical continuation evidence cannot be processed by this worker.');
    if (job.status !== 'running' || job.leaseToken !== token || job.leaseUntil <= now()) throw new HttpError(409, 'continuation_lease_lost', 'This worker no longer owns the job.');
  }
  async function capabilities() {
    if (!enabled) return continuationCapabilities(false, { reason: 'Continuation dispatch is disabled.' });
    const { worker } = (await ledger()).value;
    const ready = worker?.ready === true && continuationDispatchAuthorized(worker.runtime) && worker.heartbeatAt > now() - limits.leaseMs && worker.enginePin === continuationHash(CONTINUATION_ENGINE) && await coordinatorReady(worker);
    return continuationCapabilities(ready, { reason: ready ? null : 'A qualified continuation worker is not reporting ready.', runtime: ready ? worker.runtime : null, qualification: { nativeRuntime: ready && continuationRuntimeQualified(worker.runtime), privateStudioAcceptance: ready && worker.runtime.executionMode === 'private_studio_acceptance', liveMusicalAcceptance: false, acousticSeam: false } });
  }
  async function start({ ownerKey, songId, projectId, request, source, conditioning, idempotencyKey, sourcePlanRevisionId = null }) {
    if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must contain 8 to 160 printable characters.');
    const id = stableUuid(`continuation:${ownerKey}:${songId}:${idempotencyKey}`), requestHash = continuationHash(request);
    const key = { ownerKey, songId, jobId: id }, existing = await find(key);
    if (existing) { if (existing.requestHash !== requestHash) throw new HttpError(409, 'idempotency_conflict', 'This continuation key is already bound to a different request.'); return { job: publicJob(existing, now()), reused: true }; }
    if (!(await capabilities()).enabled) throw new HttpError(503, 'continuation_unavailable', 'A qualified continuation worker must be ready before submission. Your original remains saved.');
    if (request?.mode !== 'continue_recording' || !source || !conditioning || continuationHash(conditioning.source) !== continuationHash(source)) throw new HttpError(409, 'continuation_admission_unbound', 'Continuation must retain its exact authenticated source and symbolic conditioning.');
    const inventory = (await ledger()).value.jobs;
    if (inventory.length >= limits.maxJobs) {
      const candidate = inventory.find(continuationArchiveEligible);
      if (candidate) await archive({ ownerKey: candidate.ownerKey, songId: candidate.songId, jobId: candidate.id });
    }
    return change(async state => {
      // Recheck the immutable tombstone in every CAS attempt: a concurrent
      // archive may remove the old hot record between the earlier read and CAS.
      const duplicate = state.jobs.find(j => j.id === id) ?? await archived(key);
      if (duplicate) { if (duplicate.requestHash !== requestHash) throw new HttpError(409, 'idempotency_conflict', 'This continuation key is already bound to a different request.'); return { job: publicJob(duplicate, now()), reused: true }; }
      if (state.jobs.filter(j => !terminal.has(j.status)).length >= limits.maxPending) throw new HttpError(429, 'continuation_queue_full', 'The bounded continuation queue is full.');
      if (state.jobs.length >= limits.maxJobs) throw new HttpError(503, 'continuation_history_full', 'The retained job ledger needs an explicit archive before admitting more work.');
      const timestamp = new Date(now()).toISOString();
      const job = { id, ownerKey, songId, projectId, idempotencyKey, request: copy(request), requestHash, source: copy(source), conditioning: copy(conditioning), conditioningSha256: continuationHash(conditioning), sourcePlanRevisionId,
        enginePin: continuationHash(CONTINUATION_ENGINE), mode: request.mode, status: 'queued', stage: 'queued', dispatchAttempted: false, cancelRequested: false,
        output: null, error: null, retained: null, createdAt: timestamp, updatedAt: timestamp };
      state.jobs.push(job); return { job: publicJob(job, now()), reused: false };
    });
  }
  async function list({ ownerKey, songId, idempotencyKey }) {
    if (idempotencyKey) {
      const job = await find({ ownerKey, songId, jobId: stableUuid(`continuation:${ownerKey}:${songId}:${idempotencyKey}`) });
      return job ? [publicJob(job, now())] : [];
    }
    return (await ledger()).value.jobs.filter(j => j.ownerKey === ownerKey && j.songId === songId && (!idempotencyKey || j.idempotencyKey === idempotencyKey)).slice().reverse().map(j => publicJob(j, now()));
  }
  async function get(key) { const job = await find(key); if (!job) throw new HttpError(404, 'not_found', 'Continuation job was not found for this Song.'); return publicJob(job, now()); }
  async function cancel(key) {
    return change(async state => {
      const hot = state.jobs.find(job => job.id === key.jobId && job.ownerKey === key.ownerKey && job.songId === key.songId);
      if (!hot) {
        const saved = await archived(key);
        if (!saved) throw new HttpError(404, 'not_found', 'Continuation job was not found for this Song.');
        return publicJob(saved, now());
      }
      const job = hot;
      if (!terminal.has(job.status) && !job.finalizationStarted) { job.cancelRequested = true; if (job.status === 'queued' || job.revalidation && job.status !== 'running') { job.status = 'cancelled'; job.stage = 'cancelled'; if (job.revalidation) job.revalidation.status = 'cancelled'; } job.updatedAt = new Date(now()).toISOString(); }
      if (job.finalizationStarted && !terminal.has(job.status)) job.cancellationUnavailable = 'The finished recording is being saved. It can be discarded after saving.';
      return publicJob(job, now());
    });
  }
  async function history({ ownerKey, songId, limit = 25, cursor = null }) {
    continuationArchiveKey({ ownerKey, songId });
    const invalid = () => { throw new HttpError(400, 'invalid_continuation_cursor', 'Use an unchanged history cursor for this owner, Song and page size.'); };
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new HttpError(400, 'invalid_continuation_history_limit', 'History page size must be between 1 and 50.');
    const secret = await change(state => { state.cursorSecret ??= randomBytes(32).toString('hex'); return state.cursorSecret; });
    const scope = { version: 1, namespace: 'continuation-history/v1', ownerKey, songId, limit };
    const sign = payload => createHmac('sha256', Buffer.from(secret, 'hex')).update(payload).digest('hex');
    let page;
    if (cursor !== null) {
      if (typeof cursor !== 'string' || cursor.length > 24576) invalid();
      const parts = cursor.split('.'); if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[a-f0-9]{64}$/.test(parts[1]) || !timingSafeEqual(Buffer.from(parts[1], 'hex'), Buffer.from(sign(parts[0]), 'hex'))) invalid();
      try { page = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { invalid(); }
      if (!page || Object.keys(scope).some(key => page[key] !== scope[key]) || !Array.isArray(page.hotIds) || page.hotIds.length > 256 || !Number.isSafeInteger(page.hotIndex) || page.hotIndex < 0 || page.hotIndex > page.hotIds.length || !['hot', 'archive'].includes(page.phase) || page.archiveCursor !== null && (typeof page.archiveCursor !== 'string' || page.archiveCursor.length > 8192)) invalid();
      try { page.hotIds.forEach(id => requireUuid(id, 'jobId')); } catch { invalid(); }
    } else {
      const hotIds = (await ledger()).value.jobs.filter(job => job.ownerKey === ownerKey && job.songId === songId).slice().reverse().map(job => job.id);
      page = { ...scope, hotIds, hotIndex: 0, phase: 'hot', archiveCursor: null };
    }
    const jobs = [];
    while (page.phase === 'hot' && page.hotIndex < page.hotIds.length && jobs.length < limit) {
      const job = await find({ ownerKey, songId, jobId: page.hotIds[page.hotIndex++] });
      if (!job) throw new Error('A retained continuation history identity is missing.');
      jobs.push(publicJob(job, now()));
    }
    if (page.hotIndex === page.hotIds.length) page.phase = 'archive';
    let more = true, reads = 0;
    while (page.phase === 'archive' && jobs.length < limit && reads++ < 4) {
      const result = await store.listArchives({ ownerKey, songId }, { limit: limit - jobs.length, cursor: page.archiveCursor });
      if (!Array.isArray(result.jobIds) || result.jobIds.length > limit - jobs.length || result.cursor !== null && (typeof result.cursor !== 'string' || result.cursor.length > 8192)) throw new Error('Continuation archive page exceeded its bound.');
      for (const id of result.jobIds) {
        // A crash between archive write and hot CAS is still one history item.
        if (page.hotIds.includes(id)) continue;
        const job = await archived({ ownerKey, songId, jobId: id });
        if (!job) throw new Error('A listed continuation archive is missing.');
        jobs.push(publicJob(job, now()));
      }
      if (result.cursor && result.cursor === page.archiveCursor) throw new Error('Continuation archive pagination did not advance.');
      page.archiveCursor = result.cursor;
      if (!result.cursor) { more = false; break; }
    }
    const payload = Buffer.from(stableJson(page)).toString('base64url');
    return { jobs, cursor: more ? `${payload}.${sign(payload)}` : null, partial: more && jobs.length < limit };
  }
  async function reportWorker({ workerId, runtime, ready }) {
    return change(state => { state.worker = { workerId, runtime: copy(runtime), ready: ready === true, enginePin: continuationHash(CONTINUATION_ENGINE), heartbeatAt: now() }; });
  }
  async function claim(workerId) {
    return change(state => {
      for (const j of state.jobs) if (continuationJobUsesCurrentEngine(j) && j.status === 'running' && j.leaseUntil <= now()) {
        j.updatedAt = new Date(now()).toISOString();
        if (!j.dispatchAttempted) { j.status = j.cancelRequested ? 'cancelled' : 'queued'; j.stage = j.status; j.leaseToken = null; j.leaseUntil = null; j.error = null; }
        else { j.status = 'recovery_required'; j.error = { code: 'continuation_worker_interrupted', message: 'Worker lease expired. Inference is not automatically repeated.' }; if (j.revalidation) { j.revalidation.status = 'paused'; j.revalidation.latestAttempt.outcome = { status: j.status, error: copy(j.error), at: j.updatedAt }; } }
      }
      // Unknown native execution keeps admission occupied, even after lease loss.
      // A saved complete result can be finalized without invoking the engine again.
      if (state.jobs.some(j => j.status === 'running' || (j.status === 'recovery_required' && !j.retained))) return null;
      const job = state.jobs.find(j => continuationJobUsesCurrentEngine(j) && !j.revalidation && j.status === 'recovery_required' && j.retained) || (enabled ? state.jobs.find(j => continuationJobUsesCurrentEngine(j) && j.status === 'queued') : null);
      if (!job) return null;
      job.status = 'running'; job.stage = job.retained ? 'persist' : 'prepare'; job.workerId = workerId; job.leaseToken = randomUUID(); job.leaseUntil = now() + limits.leaseMs;
      job.startedAt ??= new Date(now()).toISOString(); job.updatedAt = new Date(now()).toISOString(); job.error = null;
      return copy(job);
    });
  }
  async function update(jobId, token, operation) {
    return change(state => { const job = state.jobs.find(j => j.id === jobId); if (!job) throw new Error('Missing claimed job.'); active(job, token); operation(job); job.updatedAt = new Date(now()).toISOString(); return copy(job); });
  }
  async function claimRecovery(workerId) {
    return change(state => {
      if (state.jobs.some(j => j.status === 'running' && j.leaseUntil > now())) return null;
      const job = state.jobs.find(j => continuationJobUsesCurrentEngine(j) && !j.revalidation && j.status === 'recovery_required' && !j.retained && j.dispatchAttempted);
      if (!job) return null;
      job.status = 'running'; job.stage = 'recover'; job.recoveryOnly = true; job.workerId = workerId; job.leaseToken = randomUUID(); job.leaseUntil = now() + limits.leaseMs;
      return copy(job);
    });
  }
  // Only hot, exact current-engine jobs participate. Immutable historical
  // archives are readable tombstones, never migrated or silently reinterpreted.
  async function readRecoveryJob(key) {
    const job = (await ledger()).value.jobs.find(j => j.id === key.jobId && j.ownerKey === key.ownerKey && j.songId === key.songId);
    return job ? copy(job) : null;
  }
  async function admitSavedResultRecovery(key, { expectedJobSha256, proof, proofSha256 }) {
    if (continuationHash(proof) !== proofSha256 || proof?.mode !== 'saved_result_only') throw new HttpError(409, 'continuation_revalidation_changed', 'The saved-result recovery proof changed.');
    return change(state => {
      const job = state.jobs.find(j => j.id === key.jobId && j.ownerKey === key.ownerKey && j.songId === key.songId);
      if (!job || !continuationJobUsesCurrentEngine(job)) throw new HttpError(409, 'continuation_revalidation_unavailable', 'The exact current-engine continuation job is unavailable for recovery.');
      if (job.revalidation && job.revalidation.proofSha256 !== proofSha256) throw new HttpError(409, 'continuation_revalidation_changed', 'A different saved result already owns this recovery.');
      if (job.revalidation && ['queued', 'running', 'completed'].includes(job.revalidation.status)) return { job: publicJob(job, now()), reused: true };
      if (continuationHash(job) !== expectedJobSha256 || job.cancelRequested || !job.dispatchAttempted || job.status === 'running'
        || (job.revalidation ? job.status !== 'recovery_required' || job.revalidation.status !== 'paused' : job.status !== 'failed' || job.retained || job.output || job.finalizationStarted)
        || proof.jobId !== job.id || proof.requestHash !== job.requestHash || proof.conditioningSha256 !== job.conditioningSha256 || proof.enginePin !== job.enginePin
        || proof.executionStatus !== 'Succeeded') throw new HttpError(409, 'continuation_revalidation_changed', 'The failed continuation changed before saved-result recovery admission.');
      const timestamp = new Date(now()).toISOString();
      if (!job.revalidation) job.revalidation = { version: 1, mode: 'saved_result_only', proof: copy(proof), proofSha256,
        originalFailure: { jobSha256: expectedJobSha256, status: job.status, stage: job.stage, error: copy(job.error), updatedAt: job.updatedAt,
          dispatchAttempted: job.dispatchAttempted, retained: null, output: null, finalizationStarted: false }, attemptCount: 0 };
      job.revalidation.originalFailureSha256 ??= continuationHash(job.revalidation.originalFailure);
      job.revalidation.attemptCount++;
      job.revalidation.latestAttempt = { admittedAt: timestamp, priorStatus: job.status, priorError: copy(job.error) };
      job.revalidation.status = 'queued'; job.recoveryOnly = true; job.recoveryMode = 'saved_result_only';
      job.status = 'recovery_required'; job.stage = 'saved_result_queued'; job.error = null; job.updatedAt = timestamp;
      return { job: publicJob(job, now()), reused: false };
    });
  }
  async function claimSavedResultRecovery(workerId) {
    return change(state => {
      if (state.jobs.some(j => j.status === 'running')) return null;
      const job = state.jobs.find(j => continuationJobUsesCurrentEngine(j) && j.status === 'recovery_required' && j.revalidation?.status === 'queued'
        && j.recoveryMode === 'saved_result_only' && !j.cancelRequested);
      if (!job) return null;
      if (continuationHash(job.revalidation.proof) !== job.revalidation.proofSha256) throw new Error('Saved continuation recovery proof changed.');
      job.status = 'running'; job.stage = 'revalidating_saved_result'; job.revalidation.status = 'running';
      job.workerId = workerId; job.leaseToken = randomUUID(); job.leaseUntil = now() + limits.leaseMs; job.updatedAt = new Date(now()).toISOString();
      return copy(job);
    });
  }
  return { capabilities, start, list, history, get, cancel, archive, reportWorker, claim, claimRecovery, readRecoveryJob, admitSavedResultRecovery, claimSavedResultRecovery,
    heartbeat: (id, token) => update(id, token, j => { j.leaseUntil = now() + limits.leaseMs; }),
    stage: (id, token, stage) => update(id, token, j => { if (!['prepare', 'tokenize', 'generate', 'continue', 'flow', 'decode', 'continuing', 'persist'].includes(stage)) throw new Error('Invalid continuation stage.'); j.stage = stage; }),
    arm: (id, token) => update(id, token, j => { if (j.dispatchAttempted || j.cancelRequested) throw new HttpError(409, 'continuation_dispatch_blocked', 'Inference was already armed or cancelled.'); j.dispatchAttempted = true; j.stage = 'prepare'; }),
    beforeDispatch: (id, token) => update(id, token, j => { if (j.revalidation || !j.dispatchAttempted || j.cancelRequested || j.retained) throw new HttpError(409, 'continuation_dispatch_blocked', 'This dispatch is cancelled or no longer eligible.'); j.leaseUntil = now() + limits.leaseMs; }),
    beforeStop: (id, token) => update(id, token, j => { if (j.revalidation || !j.dispatchAttempted) throw new HttpError(409, 'continuation_stop_blocked', 'No inference was dispatched.'); }),
    retain: (id, token, retained) => update(id, token, j => { if (!j.dispatchAttempted || j.retained) throw new Error('Result retention conflicts.'); j.retained = copy(retained); j.stage = 'persist'; }),
    beginCommit: (id, token) => update(id, token, j => { if (!j.retained || j.cancelRequested) throw new HttpError(409, 'continuation_completion_blocked', 'The result is missing or cancellation was requested.'); j.finalizationStarted = true; }),
    complete: (id, token, output) => update(id, token, j => { if (!j.retained || j.cancelRequested) throw new HttpError(409, 'continuation_completion_blocked', 'Result is missing or cancellation was requested.'); j.output = copy(output); j.status = 'completed'; j.stage = 'completed'; j.completedAt = new Date(now()).toISOString(); if (j.revalidation) { j.revalidation.status = 'completed'; j.revalidation.completedAt = j.completedAt; j.revalidation.latestAttempt.outcome = { status: 'completed', at: j.completedAt }; } }),
    stop: (id, token, { cancelled = false, recovery = false, code = 'continuation_failed', message = 'Continuation continuation failed.' } = {}) => update(id, token, j => {
      j.status = j.revalidation && !cancelled ? 'recovery_required' : recovery ? 'recovery_required' : cancelled ? 'cancelled' : 'failed'; j.stage = j.status; j.error = cancelled ? null : { code, message: String(message).slice(0, 1000) }; if (j.revalidation) { j.revalidation.status = cancelled ? 'cancelled' : 'paused'; j.revalidation.latestAttempt.outcome = { status: j.status, error: copy(j.error), at: new Date(now()).toISOString() }; }
    }) };
}
