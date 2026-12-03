import { CONTINUATION_LIMITS, CONTINUATION_ENGINE, continuationHash } from './continuation-contract.mjs';

/** Worker lifecycle is independent of HTTP request lifetime. The engine is only
 * invoked after durable arming, and never again for a recovered saved result. */
export async function runContinuationJob({ jobs, claim, execute, restoreSavedResult, retainResult, finalize, signal, heartbeatMs = 20000, timeoutMs = CONTINUATION_LIMITS.executionTimeoutMs }) {
  const controller = new AbortController();
  let current = claim, cancelled = claim.cancelRequested, leaseLost = false, engineStopped = !claim.dispatchAttempted, hadResult = Boolean(claim.retained), heartbeat;
  const abort = () => controller.abort(signal?.reason ?? new Error('Worker stopping.'));
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('Continuation execution deadline exceeded.'), { code: 'continuation_execution_deadline' })), timeoutMs);
  async function pulse() {
    try {
      current = await jobs.heartbeat(claim.id, claim.leaseToken);
      cancelled = current.cancelRequested;
      if (cancelled) controller.abort(Object.assign(new Error('Owner requested cancellation.'), { code: 'continuation_cancel_requested' }));
    } catch (error) { leaseLost = true; controller.abort(Object.assign(new Error('Continuation lease ownership is unverified.', { cause: error }), { code: 'continuation_lease_lost' })); }
  }
  heartbeat = setInterval(() => { if (!pulse.pending) pulse.pending = pulse().finally(() => { pulse.pending = null; }); }, heartbeatMs);
  try {
    if (claim.enginePin !== continuationHash(CONTINUATION_ENGINE)) throw new Error('Saved continuation engine pins differ from this worker. Restore the matching reviewed runtime.');
    await pulse();
    if (controller.signal.aborted && !current.recoveryOnly) throw controller.signal.reason;
    let retained = current.retained;
    if (!retained) {
      // Source materialization and validation occur in execute. Arming first is
      // conservative: an interruption never silently starts a second inference.
      if (current.recoveryMode === 'saved_result_only' && (!current.recoveryOnly || !current.revalidation || typeof restoreSavedResult !== 'function')) throw new Error('Saved-result recovery requires its dedicated read-only loader.');
      if (!current.recoveryOnly) current = await jobs.arm(claim.id, claim.leaseToken);
      else if (!current.dispatchAttempted) throw new Error('Recovery requires an already-armed request.');
      if (controller.signal.aborted && !current.recoveryOnly) throw controller.signal.reason;
      engineStopped = false;
      const result = current.recoveryMode === 'saved_result_only'
        ? await restoreSavedResult(current, current.revalidation.proofSha256)
        : await execute(current, { signal: controller.signal, onStage: stage => jobs.stage(claim.id, claim.leaseToken, stage), beforeDispatch: () => jobs.beforeDispatch(claim.id, claim.leaseToken), beforeStop: () => jobs.beforeStop(claim.id, claim.leaseToken) });
      engineStopped = true;
      hadResult = true;
      try {
        if (controller.signal.aborted) throw controller.signal.reason;
        retained = await retainResult(current, result);
        current = await jobs.retain(claim.id, claim.leaseToken, retained);
      } finally { if (current.recoveryMode === 'saved_result_only') await result.cleanup?.(); }
    }
    await pulse();
    if (controller.signal.aborted) throw controller.signal.reason;
    current = await jobs.beginCommit(claim.id, claim.leaseToken);
    // This idempotent operation must not be aborted halfway through a SQL commit.
    // A lost acknowledgement is recovered from the exact retained evidence.
    const output = await finalize(current, retained);
    await jobs.complete(claim.id, claim.leaseToken, output);
    return { status: 'completed', output };
  } catch (error) {
    const stopped = engineStopped || error.executionStopped === true;
    const recovery = (!cancelled && current.recoveryMode === 'saved_result_only') || current.finalizationStarted === true || (!cancelled && hadResult && !error.invalidResult) || (!stopped && current.dispatchAttempted === true);
    if (!leaseLost) {
      try { await jobs.stop(claim.id, claim.leaseToken, {
        cancelled: cancelled && stopped && !current.finalizationStarted,
        recovery,
        code: error.code || (controller.signal.aborted ? 'continuation_interrupted' : 'continuation_failed'),
        message: current.finalizationStarted ? 'The result is saved but final registration needs reconciliation. Inference will not be repeated.' : error.message
      }); } catch { leaseLost = true; }
    }
    return { status: leaseLost || recovery ? 'recovery_required' : cancelled && stopped ? 'cancelled' : 'failed', error };
  } finally {
    clearInterval(heartbeat); clearTimeout(timer); signal?.removeEventListener('abort', abort); await pulse.pending;
  }
}
