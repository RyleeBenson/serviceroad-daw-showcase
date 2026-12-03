import { randomUUID, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError, stableUuid, stableJson, requireUuid } from './domain.mjs';
import { WAVEFORM_ENGINE, WAVEFORM_LIMITS, waveformHash, waveformCapabilities } from './waveform-contract.mjs';
import { createWaveformArchive, verifyWaveformArchive, waveformArchiveEligible, waveformArchiveKey } from './waveform-job-archive.mjs';
import { createWaveformDispatchGuard } from './waveform-dispatch-guard.mjs';

const terminal = new Set(['completed', 'failed', 'cancelled']);
const copy = value => structuredClone(value);
function publicJob(job, now) {
  if (!job) return null;
  const { ownerKey, request, requestHash, projectId, leaseToken, leaseUntil, workerId, retained, financialBudget, ...visible } = copy(job);
  if (visible.status === 'running' && leaseUntil <= now) { visible.status = 'recovery_required'; visible.error = { code: 'waveform_worker_interrupted', message: 'The worker stopped reporting. Saved evidence is retained; inference will not be repeated automatically.' }; }
  return visible;
}

export function createWaveformJobs({ store, enabled = false, now = Date.now, limits = WAVEFORM_LIMITS, coordinatorReady = async () => true, financialBudget = createWaveformDispatchGuard() }) {
  async function ledger() {
    const state = await store.readVersioned();
    if (state && (state.value.version !== 1 || !Array.isArray(state.value.jobs) || state.value.jobs.length > 256 || state.value.cursorSecret !== undefined && !/^[a-f0-9]{64}$/.test(state.value.cursorSecret))) throw new Error('Invalid waveform ledger.');
    return state ?? { value: { version: 1, jobs: [], worker: null }, etag: null };
  }
  async function change(fn) {
    for (let i = 0; i < 12; i++) {
      const state = await ledger(), next = copy(state.value), result = await fn(next);
      if (state.etag !== null && stableJson(next) === stableJson(state.value)) return result;
      if (await store.compareAndSwap(state.etag, next)) return result;
      await new Promise(resolve => setTimeout(resolve, 5 + i * 3));
    }
    throw new HttpError(503, 'waveform_store_busy', 'The job ledger is busy. Reconcile this same request key before retrying.');
  }
  async function archived(key) {
    const retained = await store.readArchive(key);
    return retained ? copy(verifyWaveformArchive(retained, key).job) : null;
  }
  async function find(rawKey) {
    const key = waveformArchiveKey(rawKey), hot = (await ledger()).value.jobs.find(job => job.id === key.jobId);
    if (hot) return hot.ownerKey === key.ownerKey && hot.songId === key.songId ? copy(hot) : null;
    return archived(key);
  }
  async function archive(rawKey) {
    const key = waveformArchiveKey(rawKey), job = await find(key);
    if (!job) throw new HttpError(404, 'not_found', 'Waveform job was not found for this Song.');
    if (!waveformArchiveEligible(job)) throw new HttpError(409, 'waveform_archive_blocked', 'Active, uncertain or unregistered waveform results must remain in the recovery ledger.');
    const envelope = createWaveformArchive(job);
    await store.writeArchive(key, envelope);
    // Never trust an upload acknowledgement alone. The immutable bytes are a
    // permanent same-key tombstone before the CAS can release hot capacity.
    const readback = await store.readArchive(key);
    if (!readback || stableJson(verifyWaveformArchive(readback, key)) !== stableJson(envelope)) throw new Error('Waveform archive readback differs from the retained job.');
    return change(state => {
      const index = state.jobs.findIndex(item => item.id === job.id);
      if (index >= 0) {
        if (waveformHash(state.jobs[index]) !== envelope.jobHash || !waveformArchiveEligible(state.jobs[index])) throw new HttpError(409, 'waveform_archive_changed', 'The waveform result changed before archival; its recovery state was retained.');
        state.jobs.splice(index, 1);
      }
      return publicJob(envelope.job, now());
    });
  }
  function active(job, token) {
    if (job.status !== 'running' || job.leaseToken !== token || job.leaseUntil <= now()) throw new HttpError(409, 'waveform_lease_lost', 'This worker no longer owns the job.');
  }
  async function capabilities() {
    if (!enabled) return waveformCapabilities(false, { reason: 'Waveform reconstruction dispatch is disabled.' });
    const { worker } = (await ledger()).value;
    const ready = worker?.ready === true && worker.heartbeatAt > now() - limits.leaseMs && worker.enginePin === waveformHash(WAVEFORM_ENGINE) && await coordinatorReady(worker);
    return waveformCapabilities(ready, { reason: ready ? null : 'A qualified waveform worker is not reporting ready.', runtime: ready ? worker.runtime : null });
  }
  async function start({ ownerKey, songId, projectId, request, source, idempotencyKey, sourcePlanRevisionId = null }) {
    if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must contain 8 to 160 printable characters.');
    const id = stableUuid(`waveform:${ownerKey}:${songId}:${idempotencyKey}`), requestHash = waveformHash(request);
    const key = { ownerKey, songId, jobId: id }, existing = await find(key);
    if (existing) { if (existing.requestHash !== requestHash) throw new HttpError(409, 'idempotency_conflict', 'This waveform key is already bound to a different request.'); return { job: publicJob(existing, now()), reused: true }; }
    if (!(await capabilities()).enabled) throw new HttpError(503, 'waveform_unavailable', 'A qualified waveform worker must be ready before submission. Your original remains saved.');
    const inventory = (await ledger()).value.jobs;
    if (inventory.length >= limits.maxJobs) {
      const candidate = inventory.find(waveformArchiveEligible);
      if (candidate) await archive({ ownerKey: candidate.ownerKey, songId: candidate.songId, jobId: candidate.id });
    }
    return change(async state => {
      // Recheck the immutable tombstone in every CAS attempt: a concurrent
      // archive may remove the old hot record between the earlier read and CAS.
      const duplicate = state.jobs.find(j => j.id === id) ?? await archived(key);
      if (duplicate) { if (duplicate.requestHash !== requestHash) throw new HttpError(409, 'idempotency_conflict', 'This waveform key is already bound to a different request.'); return { job: publicJob(duplicate, now()), reused: true }; }
      if (state.jobs.filter(j => !terminal.has(j.status)).length >= limits.maxPending) throw new HttpError(429, 'waveform_queue_full', 'The bounded reconstruction queue is full.');
      if (state.jobs.length >= limits.maxJobs) throw new HttpError(503, 'waveform_history_full', 'The retained job ledger needs an explicit archive before admitting more work.');
      const timestamp = new Date(now()).toISOString();
      const job = { id, ownerKey, songId, projectId, idempotencyKey, request: copy(request), requestHash, source: copy(source), sourcePlanRevisionId,
        enginePin: waveformHash(WAVEFORM_ENGINE), mode: request.mode, status: 'queued', stage: 'queued', dispatchAttempted: false, cancelRequested: false,
        output: null, error: null, retained: null, createdAt: timestamp, updatedAt: timestamp };
      // Existing same-key/history returns above deliberately need no new policy.
      // This binding is server-owned and becomes immutable with the queued job.
      const binding = await financialBudget.bind(job);
      if (binding) job.financialBudget = copy(binding);
      state.jobs.push(job); return { job: publicJob(job, now()), reused: false };
    });
  }
  async function list({ ownerKey, songId, idempotencyKey }) {
    if (idempotencyKey) {
      const job = await find({ ownerKey, songId, jobId: stableUuid(`waveform:${ownerKey}:${songId}:${idempotencyKey}`) });
      return job ? [publicJob(job, now())] : [];
    }
    return (await ledger()).value.jobs.filter(j => j.ownerKey === ownerKey && j.songId === songId && (!idempotencyKey || j.idempotencyKey === idempotencyKey)).slice().reverse().map(j => publicJob(j, now()));
  }
  async function get(key) { const job = await find(key); if (!job) throw new HttpError(404, 'not_found', 'Waveform job was not found for this Song.'); return publicJob(job, now()); }
  async function cancel(key) {
    return change(async state => {
      const hot = state.jobs.find(job => job.id === key.jobId && job.ownerKey === key.ownerKey && job.songId === key.songId);
      if (!hot) {
        const saved = await archived(key);
        if (!saved) throw new HttpError(404, 'not_found', 'Waveform job was not found for this Song.');
        return publicJob(saved, now());
      }
      const job = hot;
      if (!terminal.has(job.status) && !job.finalizationStarted) { job.cancelRequested = true; if (job.status === 'queued') { job.status = 'cancelled'; job.stage = 'cancelled'; } job.updatedAt = new Date(now()).toISOString(); }
      if (job.finalizationStarted && !terminal.has(job.status)) job.cancellationUnavailable = 'The finished recording is being saved. It can be discarded after saving.';
      return publicJob(job, now());
    });
  }
  async function history({ ownerKey, songId, limit = 25, cursor = null }) {
    waveformArchiveKey({ ownerKey, songId });
    const invalid = () => { throw new HttpError(400, 'invalid_waveform_cursor', 'Use an unchanged history cursor for this owner, Song and page size.'); };
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new HttpError(400, 'invalid_waveform_history_limit', 'History page size must be between 1 and 50.');
    const secret = await change(state => { state.cursorSecret ??= randomBytes(32).toString('hex'); return state.cursorSecret; });
    const scope = { version: 1, namespace: 'waveform-history/v1', ownerKey, songId, limit };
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
      if (!job) throw new Error('A retained waveform history identity is missing.');
      jobs.push(publicJob(job, now()));
    }
    if (page.hotIndex === page.hotIds.length) page.phase = 'archive';
    let more = true, reads = 0;
    while (page.phase === 'archive' && jobs.length < limit && reads++ < 4) {
      const result = await store.listArchives({ ownerKey, songId }, { limit: limit - jobs.length, cursor: page.archiveCursor });
      if (!Array.isArray(result.jobIds) || result.jobIds.length > limit - jobs.length || result.cursor !== null && (typeof result.cursor !== 'string' || result.cursor.length > 8192)) throw new Error('Waveform archive page exceeded its bound.');
      for (const id of result.jobIds) {
        // A crash between archive write and hot CAS is still one history item.
        if (page.hotIds.includes(id)) continue;
        const job = await archived({ ownerKey, songId, jobId: id });
        if (!job) throw new Error('A listed waveform archive is missing.');
        jobs.push(publicJob(job, now()));
      }
      if (result.cursor && result.cursor === page.archiveCursor) throw new Error('Waveform archive pagination did not advance.');
      page.archiveCursor = result.cursor;
      if (!result.cursor) { more = false; break; }
    }
    const payload = Buffer.from(stableJson(page)).toString('base64url');
    return { jobs, cursor: more ? `${payload}.${sign(payload)}` : null, partial: more && jobs.length < limit };
  }
  async function reportWorker({ workerId, runtime, ready }) {
    return change(state => { state.worker = { workerId, runtime: copy(runtime), ready: ready === true, enginePin: waveformHash(WAVEFORM_ENGINE), heartbeatAt: now() }; });
  }
  async function claim(workerId) {
    return change(state => {
      for (const j of state.jobs) if (j.status === 'running' && j.leaseUntil <= now()) {
        j.updatedAt = new Date(now()).toISOString();
        if (!j.dispatchAttempted) { j.status = j.cancelRequested ? 'cancelled' : 'queued'; j.stage = j.status; j.leaseToken = null; j.leaseUntil = null; j.error = null; }
        else { j.status = 'recovery_required'; j.error = { code: 'waveform_worker_interrupted', message: 'Worker lease expired. Inference is not automatically repeated.' }; }
      }
      // Unknown native execution keeps admission occupied, even after lease loss.
      // A saved complete result can be finalized without invoking the engine again.
      if (state.jobs.some(j => j.status === 'running' || (j.status === 'recovery_required' && !j.retained))) return null;
      const job = state.jobs.find(j => j.status === 'recovery_required' && j.retained) || (enabled ? state.jobs.find(j => j.status === 'queued') : null);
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
      const job = state.jobs.find(j => j.status === 'recovery_required' && !j.retained && j.dispatchAttempted);
      if (!job) return null;
      job.status = 'running'; job.stage = 'recover'; job.recoveryOnly = true; job.workerId = workerId; job.leaseToken = randomUUID(); job.leaseUntil = now() + limits.leaseMs;
      return copy(job);
    });
  }
  return { capabilities, start, list, history, get, cancel, archive, reportWorker, claim, claimRecovery, readFinancialJob: find,
    heartbeat: (id, token) => update(id, token, j => { j.leaseUntil = now() + limits.leaseMs; }),
    stage: (id, token, stage) => update(id, token, j => { if (!['prepare', 'tokenize', 'flow', 'decode', 'reconstructing', 'persist'].includes(stage)) throw new Error('Invalid waveform stage.'); j.stage = stage; }),
    arm: (id, token) => update(id, token, j => { if (j.dispatchAttempted || j.cancelRequested) throw new HttpError(409, 'waveform_dispatch_blocked', 'Inference was already armed or cancelled.'); j.dispatchAttempted = true; j.stage = 'prepare'; }),
    beforeDispatch: (id, token) => update(id, token, j => { if (!j.dispatchAttempted || j.cancelRequested || j.retained) throw new HttpError(409, 'waveform_dispatch_blocked', 'This dispatch is cancelled or no longer eligible.'); j.leaseUntil = now() + limits.leaseMs; }),
    beforeStop: (id, token) => update(id, token, j => { if (!j.dispatchAttempted) throw new HttpError(409, 'waveform_stop_blocked', 'No inference was dispatched.'); }),
    retain: (id, token, retained) => update(id, token, j => { if (!j.dispatchAttempted || j.retained) throw new Error('Result retention conflicts.'); j.retained = copy(retained); j.stage = 'persist'; }),
    beginCommit: (id, token) => update(id, token, j => { if (!j.retained || j.cancelRequested) throw new HttpError(409, 'waveform_completion_blocked', 'The result is missing or cancellation was requested.'); j.finalizationStarted = true; }),
    complete: (id, token, output) => update(id, token, j => { if (!j.retained || j.cancelRequested) throw new HttpError(409, 'waveform_completion_blocked', 'Result is missing or cancellation was requested.'); j.output = copy(output); j.status = 'completed'; j.stage = 'completed'; j.completedAt = new Date(now()).toISOString(); }),
    stop: (id, token, { cancelled = false, recovery = false, code = 'waveform_failed', message = 'Waveform reconstruction failed.' } = {}) => update(id, token, j => {
      j.status = recovery ? 'recovery_required' : cancelled ? 'cancelled' : 'failed'; j.stage = j.status; j.error = cancelled ? null : { code, message: String(message).slice(0, 1000) };
    }) };
}

