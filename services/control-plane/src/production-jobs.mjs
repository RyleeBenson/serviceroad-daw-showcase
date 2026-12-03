import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const PRODUCTION_JOB_LIMITS = Object.freeze({ maxJobs: 256, maxPending: 8, concurrency: 1, leaseMs: 90_000, timeoutMs: 25 * 60_000 });
const copy = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const fail = (status, code, message, details) => { throw new HttpError(status, code, message, details); };
const stamp = now => new Date(now()).toISOString();
const occupies = j => !['settled', 'failed', 'cancelled'].includes(j.workflow.status) || ['unknown', 'reservation_pending'].includes(j.provider.status) || ['pending', 'committed_readback_pending', 'reconciliation_required'].includes(j.publication.status);
const scope = job => ({ runId: job.songId, attemptId: job.attemptId });

// Receipt retention is independent of a worker's lease. The immutable request,
// rather than a current lease token, is the authority for attaching returned data.
export function productionResponseBinding(job) {
  return { schemaVersion: 1, songId: job.songId, attemptId: job.attemptId, baseRevisionId: job.baseRevisionId,
    requestHash: job.requestHash, requestReceiptHash: job.requestReceiptHash };
}
export function verifyProductionResponseReceipt(job, started, receipt) {
  if (!started || started.payloadSha256 !== job.requestReceiptHash || hash(started.payload) !== job.requestHash ||
      started.payload.baseRevisionId !== job.baseRevisionId || (started.payload.ownerKey && started.payload.ownerKey !== job.ownerKey) ||
      (started.payload.songId && started.payload.songId !== job.songId)) throw new Error('Producer response request binding failed verification.');
  if (started.payload.responseEvidenceVersion !== undefined && started.payload.responseEvidenceVersion !== 1) throw new Error('Unsupported producer response evidence version.');
  if (!receipt) return null;
  if ((started.payload.responseEvidenceVersion === 1 || receipt.payload.responseBinding !== undefined) &&
      stableJson(receipt.payload.responseBinding) !== stableJson(productionResponseBinding(job))) throw new Error('Producer response evidence binding failed verification.');
  return receipt;
}
export function productionTerminalFailureStatus(payload) {
  // Historical failure events have no attempt-bound returned-failure proof and
  // cannot clear an ambiguous dispatch reservation during crash recovery.
  if (!payload?.responseBinding || payload.phase !== 'dispatch' || !payload.providerEvidence || payload.providerEvidence.outcome === 'unknown') return null;
  if (payload.providerEvidence.outcome === 'not_dispatched') return 'not_dispatched';
  return ({ composer_provider_rejected: 'rejected', composer_incomplete: 'incomplete', composer_invalid_json: 'response_retained' })[payload.failure?.code] ?? null;
}

export function publicProductionJob(value, now = Date.now()) {
  if (!value) return null;
  const job = copy(value);
  if (job.workflow.status === 'active' && job.leaseUntil <= now) {
    job.workflow.status = job.provider.status === 'not_dispatched' ? 'queued' : 'reconciliation_required';
    if (job.provider.status === 'reservation_pending') job.provider.status = 'unknown';
  }
  const status = job.publication.status === 'saved' ? 'completed' : job.cancelRequested && job.arbitration !== 'apply' ? 'cancelled' :
    job.workflow.status === 'active' ? 'running' : job.workflow.status === 'queued' ? 'queued' :
    job.workflow.status === 'reconciliation_required' ? 'outcome_unknown' : job.candidate.status === 'validation_failed' ? 'validation_failed' :
    job.provider.status === 'response_retained' ? 'response_saved' : job.provider.status === 'unknown' ? 'outcome_unknown' : job.provider.status;
  const { ownerKey, requestHash, requestReceiptHash, leaseToken, leaseUntil, workerId, fence, arbitration, ...visible } = job;
  return { ...visible, status, savedResponse: job.evidence.rawResponse === true, admissionStarted: arbitration === 'apply',
    ...(job.cancellationUnavailable ? { cancellationUnavailable: true, message: `Cancellation is unavailable because publication is ${job.publication.status}. A saved proposal uses normal Undo.` } : {}) };
}

/** One bounded shared CAS ledger. Requests/responses live in verified immutable envelopes. */
export function createProductionJobs({ store, evidence, now = Date.now, limits = PRODUCTION_JOB_LIMITS }) {
  async function ledger() {
    const state = await store.readVersioned();
    if (state && (state.value.version !== 1 || !Array.isArray(state.value.jobs) || !/^[a-f0-9]{64}$/.test(state.value.cursorSecret ?? ''))) throw new Error('Invalid producer job ledger.');
    return state ?? { value: { version: 1, jobs: [], cursorSecret: randomBytes(32).toString('hex') }, etag: null };
  }
  async function change(fn) {
    for (let i = 0; i < 12; i++) {
      const state = await ledger(), next = copy(state.value), result = await fn(next);
      if (state.etag !== null && stableJson(next) === stableJson(state.value)) return result;
      if (await store.compareAndSwap(state.etag, next)) return result;
      await new Promise(resolve => setTimeout(resolve, 5 + i * 3));
    }
    fail(503, 'production_store_busy', 'The producer ledger is busy. Reconcile the same request key before retrying.');
  }
  function checkOwner(job, key) { return job && job.songId === key.songId && job.ownerKey === key.ownerKey; }
  async function find(key) {
    const job = (await ledger()).value.jobs.find(j => j.attemptId === key.attemptId);
    if (job) return checkOwner(job, key) ? copy(job) : null;
    const archive = await evidence.readEvent({ runId: key.songId, attemptId: key.attemptId, eventType: 'job_archive' });
    return checkOwner(archive?.payload?.job, key) ? copy(archive.payload.job) : null;
  }
  function active(job, token) {
    if (!job || job.workflow.status !== 'active' || job.leaseToken !== token || job.leaseUntil <= now()) fail(409, 'production_lease_lost', 'This producer worker no longer owns the request.');
  }
  const touch = job => { job.updatedAt = stamp(now); job.workflow.updatedAt = job.updatedAt; };
  async function update(id, token, operation) {
    return change(state => { const job = state.jobs.find(j => j.attemptId === id); active(job, token); operation(job); touch(job); return copy(job); });
  }
  function expire(state) {
    for (const job of state.jobs) if (job.workflow.status === 'active' && job.leaseUntil <= now()) {
      job.workflow.status = job.provider.status === 'not_dispatched' ? (job.cancelRequested ? 'cancelled' : 'queued') : 'reconciliation_required';
      if (job.provider.status === 'reservation_pending') job.provider.status = 'unknown';
      job.leaseToken = null; job.leaseUntil = null; touch(job);
    }
  }
  async function admit({ ownerKey, songId, attemptId, baseRevisionId, requestHash, requestReceiptHash, requiredWorkerKind = null }) {
    const prior = await find({ ownerKey, songId, attemptId });
    if (prior) { if (prior.requestHash !== requestHash || prior.baseRevisionId !== baseRevisionId) fail(409, 'production_idempotency_conflict', 'This key is bound to a different request.'); return { job: publicProductionJob(prior, now()), reused: true }; }
    const inventory = (await ledger()).value.jobs;
    if (inventory.length >= limits.maxJobs) {
      const terminal = inventory.find(j => !occupies(j));
      if (terminal) await archive({ ownerKey: terminal.ownerKey, songId: terminal.songId, attemptId: terminal.attemptId });
    }
    const cancelled = (await evidence.readEvent({ runId: songId, attemptId, eventType: 'admission' }))?.payload?.action === 'cancel';
    return change(async state => {
      expire(state);
      // A concurrent same-key admission can settle and archive while this caller
      // is awaiting I/O. Recheck the immutable tombstone on every CAS attempt,
      // just as the waveform ledger does; a terminal identity is never requeued.
      const existing = state.jobs.find(j => j.attemptId === attemptId)
        ?? (await evidence.readEvent({ runId: songId, attemptId, eventType: 'job_archive' }))?.payload?.job;
      if (existing) { if (!checkOwner(existing, { ownerKey, songId }) || existing.requestHash !== requestHash || existing.baseRevisionId !== baseRevisionId) fail(409, 'production_idempotency_conflict', 'This key is bound to a different request.'); return { job: publicProductionJob(existing, now()), reused: true }; }
      if (requiredWorkerKind && !workerReady(state, requiredWorkerKind)) fail(503, 'production_worker_unavailable', 'The required durable CPU worker is not reporting ready.');
      const other = state.jobs.find(j => j.songId === songId && occupies(j));
      if (other) fail(409, 'production_active_request', 'A producer request is already active or requires reconciliation for this Song.', { attemptId: other.attemptId, statusUrl: `/control/v1/songs/${songId}/production-decisions/${other.attemptId}` });
      if (state.jobs.filter(occupies).length >= limits.maxPending) fail(429, 'production_queue_full', 'The bounded producer queue is full.');
      if (state.jobs.length >= limits.maxJobs) fail(503, 'production_history_full', 'The retained producer ledger requires verified archival before accepting more work.');
      const at = stamp(now), job = { attemptId, songId, ownerKey, baseRevisionId, requestHash, requestReceiptHash, createdAt: at, updatedAt: at,
        workflow: { status: cancelled ? 'cancelled' : 'queued', updatedAt: at }, provider: { status: 'not_dispatched' }, candidate: { status: 'absent' }, publication: { status: 'not_started' }, application: { status: 'proposal_only' },
        evidence: { request: true, rawResponse: false, expandedCandidate: false, validation: false }, cancelRequested: cancelled, arbitration: cancelled ? 'cancel' : null, fence: 0, leaseToken: null, leaseUntil: null, error: null };
      state.jobs.push(job); return { job: publicProductionJob(job, now()), reused: false };
    });
  }
  function workerReady(state, kind) {
    const worker = state.worker;
    return worker?.kind === kind && worker.protocolVersion === 1 && worker.ready === true && Number.isFinite(worker.heartbeatAt) && worker.heartbeatAt <= now() && worker.heartbeatAt > now() - limits.leaseMs;
  }
  async function reportWorker({ workerId, kind, ready }) {
    if (typeof workerId !== 'string' || !workerId || workerId.length > 200 || kind !== 'cpu_arrangement') throw new Error('Invalid durable worker identity.');
    return change(state => {
      // A departing old process must not clear a newer coordinator heartbeat.
      if (!ready && state.worker?.workerId !== workerId) return false;
      state.worker = { workerId, kind, protocolVersion: 1, ready: ready === true, heartbeatAt: now() }; return true;
    });
  }
  async function claim(workerId, { enabled = true, recoveryOnly = false, attemptId = null, reconcile = null } = {}) {
    // Reconcile the response-write/ledger-ACK crash gap before claim selection.
    // Only a verified complete immutable response makes ambiguous work eligible;
    // missing evidence never clears its reservation or repeats the provider call.
    const recoverable = (await ledger()).value.jobs.filter(j => (!attemptId || j.attemptId === attemptId) && !j.evidence.rawResponse && (j.workflow.status === 'reconciliation_required' || (j.workflow.status === 'active' && j.leaseUntil <= now()))).slice(0, limits.maxPending);
    for (const job of recoverable) { if (reconcile) await reconcile(copy(job)); await reconcileResponse({ ownerKey: job.ownerKey, songId: job.songId, attemptId: job.attemptId }); }
    return change(state => {
      expire(state);
      if (state.jobs.filter(j => j.workflow.status === 'active').length >= limits.concurrency) return null;
      // Unknown execution occupies the bounded provider lane until reconciled.
      const ambiguous = state.jobs.some(j => ['unknown', 'reservation_pending'].includes(j.provider.status));
      const job = state.jobs.find(j => (!attemptId || j.attemptId === attemptId) && (!recoveryOnly || j.evidence.rawResponse) && (j.workflow.status === 'queued' || (j.workflow.status === 'reconciliation_required' && j.evidence.rawResponse)) && j.candidate.status !== 'validation_failed' && !['saved', 'stale', 'rejected'].includes(j.publication.status) && (!j.cancelRequested || j.arbitration === 'apply') && (j.evidence.rawResponse || (enabled && !recoveryOnly && !ambiguous && j.provider.status === 'not_dispatched')));
      if (!job) return null;
      job.workflow.status = 'active'; job.workerId = workerId; job.leaseToken = randomUUID(); job.leaseUntil = now() + limits.leaseMs; job.fence++; touch(job); return copy(job);
    });
  }
  async function requestRecovery(key) {
    return change(state => {
      expire(state); const job = state.jobs.find(j => j.attemptId === key.attemptId && checkOwner(j, key));
      if (!job) return null;
      if (job.workflow.status !== 'active' && job.evidence.rawResponse && !['saved', 'stale', 'rejected'].includes(job.publication.status) && (!job.cancelRequested || job.arbitration === 'apply')) { job.workflow.status = 'queued'; if (job.candidate.status === 'validation_failed') job.candidate = { status: 'absent' }; touch(job); }
      return publicProductionJob(job, now());
    });
  }
  async function reconcileResponse(key) {
    const existing = await find(key); if (!existing) return null;
    const started = await evidence.readEvent({ ...scope(existing), eventType: 'started' });
    const raw = verifyProductionResponseReceipt(existing, started, await evidence.readEvent({ ...scope(existing), eventType: 'raw_response' }));
    const failure = raw ? null : verifyProductionResponseReceipt(existing, started,
      await evidence.readEvent({ ...scope(existing), eventType: 'provider_failure' }) ?? await evidence.readEvent({ ...scope(existing), eventType: 'failed' }));
    const failedStatus = productionTerminalFailureStatus(failure?.payload);
    if (!raw && !failedStatus) return null;
    const cancelled = (await evidence.readEvent({ ...scope(existing), eventType: 'admission' }))?.payload?.action === 'cancel';
    return change(state => {
      expire(state);
      const job = state.jobs.find(j => j.attemptId === key.attemptId && checkOwner(j, key));
      if (!job || job.workflow.status === 'active') return null;
      if (raw) {
        job.provider = { ...job.provider, status: 'response_retained', responseHash: raw.payloadSha256 };
        job.evidence.rawResponse = true;
      } else {
        job.provider = { ...job.provider, status: failedStatus, failureEvidence: true, failureHash: failure.payloadSha256 };
        job.workflow.status = cancelled ? 'cancelled' : 'failed';
        if (failedStatus === 'response_retained') job.candidate = { status: 'validation_failed' };
        job.error = copy(failure.payload.failure);
      }
      if (cancelled && job.arbitration !== 'apply') { job.cancelRequested = true; job.arbitration = 'cancel'; job.workflow.status = 'cancelled'; }
      touch(job); return copy(job);
    });
  }
  async function cancel(key) {
    const existing = await find(key); if (!existing) fail(404, 'not_found', 'The producer request was not found.');
    let gate = await evidence.readEvent({ ...scope(existing), eventType: 'admission' });
    if (!gate) {
      try { await evidence.append({ ...scope(existing), eventType: 'admission', payload: { action: 'cancel' } }); }
      catch (error) { gate = await evidence.readEvent({ ...scope(existing), eventType: 'admission' }); if (!gate) throw error; }
      gate ??= await evidence.readEvent({ ...scope(existing), eventType: 'admission' });
    }
    return change(state => {
      const job = state.jobs.find(j => j.attemptId === key.attemptId && checkOwner(j, key));
      if (!job) return publicProductionJob(existing, now());
      job.arbitration = gate.payload.action;
      if (gate.payload.action === 'apply') job.cancellationUnavailable = true;
      else { job.cancelRequested = true; if (job.workflow.status !== 'active') job.workflow.status = ['not_dispatched', 'response_retained', 'rejected', 'incomplete'].includes(job.provider.status) ? 'cancelled' : 'reconciliation_required'; }
      touch(job); return publicProductionJob(job, now());
    });
  }
  async function beginPublication(id, token, publication) {
    const current = await assertFence(id, token);
    try { await evidence.append({ ...scope(current), eventType: 'admission', payload: { action: 'apply' } }); }
    catch (error) { const gate = await evidence.readEvent({ ...scope(current), eventType: 'admission' }); if (gate?.payload?.action === 'cancel') fail(409, 'production_cancelled', 'Cancellation won before publication.'); throw error; }
    return update(id, token, j => { j.arbitration = 'apply'; j.publication = { ...publication, status: 'pending' }; });
  }
  async function assertFence(id, token) { const job = (await ledger()).value.jobs.find(j => j.attemptId === id); active(job, token); return copy(job); }
  async function cursor(value, binding) {
    let state = await ledger(); if (state.etag === null) { await change(() => null); state = await ledger(); }
    const secret = state.value.cursorSecret;
    if (typeof value === 'string') {
      if (value.length > 16_384) fail(400, 'invalid_production_cursor', 'Invalid producer history cursor.');
      const parts = value.split('.'); let payload, signature;
      try { payload = Buffer.from(parts[0], 'base64url'); signature = Buffer.from(parts[1] ?? '', 'base64url'); } catch { fail(400, 'invalid_production_cursor', 'Invalid producer history cursor.'); }
      const expected = createHmac('sha256', secret).update(payload).digest();
      if (parts.length !== 2 || signature.length !== expected.length || !timingSafeEqual(signature, expected)) fail(400, 'invalid_production_cursor', 'Invalid producer history cursor.');
      let parsed; try { parsed = JSON.parse(payload); } catch { fail(400, 'invalid_production_cursor', 'Invalid producer history cursor.'); }
      if (parsed.version !== 1 || stableJson(parsed.binding) !== stableJson(binding)) fail(400, 'invalid_production_cursor', 'The history cursor belongs to another scope.');
      return parsed.position;
    }
    const payload = Buffer.from(stableJson({ version: 1, binding, position: value }));
    return `${payload.toString('base64url')}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
  }
  async function archive(key) {
    const job = await find(key); if (!job || occupies(job) || job.workflow.status === 'active') fail(409, 'production_archive_blocked', 'Only settled requests without pending publication or recovery dependencies can be archived.');
    const started = await evidence.readEvent({ ...scope(job), eventType: 'started' });
    if (!started || started.payloadSha256 !== job.requestReceiptHash) throw new Error('Producer archive request receipt failed verification.');
    const payload = { schemaVersion: 1, job, jobHash: hash(job), discovery: { namespace: 'production-provider-evidence', eventType: 'started', payloadSha256: started.payloadSha256 } };
    await evidence.append({ ...scope(job), eventType: 'job_archive', payload });
    const retained = await evidence.readEvent({ ...scope(job), eventType: 'job_archive' });
    if (!retained || hash(retained.payload) !== hash(payload)) throw new Error('Producer archive readback failed.');
    return change(state => { const index = state.jobs.findIndex(j => j.attemptId === job.attemptId); if (index < 0) return false; if (hash(state.jobs[index]) !== hash(job) || occupies(state.jobs[index])) fail(409, 'production_archive_changed', 'The request changed during archival.'); state.jobs.splice(index, 1); return true; });
  }
  return { admit, find, claim, cancel, requestRecovery, reconcileResponse, assertFence, beginPublication, cursor, archive, reportWorker,
    coordinatorReady: async kind => workerReady((await ledger()).value, kind),
    get: async key => publicProductionJob(await find(key), now()),
    active: async ({ ownerKey, songId }) => (await ledger()).value.jobs.filter(j => checkOwner(j, { ownerKey, songId }) && occupies(j)).map(j => publicProductionJob(j, now())),
    heartbeat: (id, token) => update(id, token, j => { j.leaseUntil = now() + limits.leaseMs; }),
    reserve: (id, token, reservation) => update(id, token, j => { if (j.cancelRequested || j.provider.status !== 'not_dispatched') fail(409, 'production_dispatch_blocked', 'The producer request is cancelled or already reserved.'); j.provider = { status: 'reservation_pending', reservation: copy(reservation), reservedAt: stamp(now) }; }),
    record: (id, token, patch) => update(id, token, j => { for (const field of ['provider', 'candidate', 'publication', 'application', 'evidence', 'error']) if (Object.hasOwn(patch, field)) j[field] = copy(patch[field]); }),
    finish: (id, token, status, patch = {}) => update(id, token, j => { if (!['settled', 'failed', 'cancelled', 'reconciliation_required'].includes(status)) throw new Error('Invalid producer terminal status.'); for (const field of ['provider', 'candidate', 'publication', 'application', 'evidence', 'error']) if (Object.hasOwn(patch, field)) j[field] = copy(patch[field]); j.workflow.status = status; j.leaseUntil = null; j.leaseToken = null; }) };
}
