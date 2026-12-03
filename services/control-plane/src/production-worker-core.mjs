import { PRODUCTION_JOB_LIMITS } from './production-jobs.mjs';

/** Persistent callers claim through CAS; never run this as a detached POST promise. */
export async function runProductionJob({ jobs, claim, loadRequest, preflight, dispatch, retainResponse, processResponse, retainFailure, signal, limits = PRODUCTION_JOB_LIMITS }) {
  const id = claim.attemptId, token = claim.leaseToken, controller = new AbortController();
  let current = claim, request, phase = 'load', pulsePending = Promise.resolve(), leaseLost = false;
  const abort = () => controller.abort(signal.reason ?? new Error('Producer worker interrupted.'));
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const pulse = () => { pulsePending = pulsePending.then(async () => { if (leaseLost) return; try { current = await jobs.heartbeat(id, token); } catch (error) { leaseLost = true; controller.abort(error); } }); return pulsePending; };
  const timer = setInterval(() => void pulse(), Math.max(10, Math.floor(limits.leaseMs / 3))); timer.unref?.();
  const deadline = setTimeout(() => controller.abort(Object.assign(new Error('The producer deadline expired; external outcome requires reconciliation.'), { code: 'production_deadline' })), limits.timeoutMs); deadline.unref?.();
  const fence = async () => { if (controller.signal.aborted) throw controller.signal.reason; return jobs.assertFence(id, token); };
  try {
    request = await loadRequest(current);
    // An immutable raw receipt may outlive a lost ledger acknowledgement. Read it
    // before interpreting a reservation as unknown, and never repeat inference.
    let raw = await request.readResponse();
    if (!raw) {
      phase = 'preflight'; await fence(); await preflight(current, request);
      current = await jobs.reserve(id, token, { requestHash: request.requestHash, profileHash: request.profileHash ?? null });
      phase = 'dispatch';
      const result = await dispatch(current, request, { signal: controller.signal, beforeDispatch: async () => { await fence(); await preflight(current, request); } });
      // A late provider return still belongs to this immutable attempt. Persist
      // it before checking lease/publication authority; recovery must not infer.
      phase = 'response_retention'; raw = await retainResponse(current, result, request);
    }
    phase = 'process';
    await fence();
    current = await jobs.record(id, token, { provider: { status: 'response_retained', responseHash: raw.payloadSha256, correlationId: raw.payload.providerEvidence?.correlationId ?? null }, evidence: { ...current.evidence, rawResponse: true } });
    const outcome = await processResponse(current, request, raw, { fence });
    await fence();
    await jobs.finish(id, token, outcome.workflow ?? 'settled', outcome);
    return { status: outcome.publication?.status === 'saved' ? 'completed' : outcome.workflow ?? 'settled', outcome };
  } catch (error) {
    try {
      const patch = await retainFailure(current, error, { request, phase });
      if (leaseLost) return { status: 'reconciliation_required', error };
      current = await jobs.assertFence(id, token);
      await jobs.finish(id, token, patch.workflow ?? 'failed', patch);
      return { status: patch.workflow ?? 'failed', error };
    } catch (failure) { return { status: 'reconciliation_required', error, retentionError: failure }; }
  } finally { clearInterval(timer); clearTimeout(deadline); signal?.removeEventListener('abort', abort); await pulsePending; }
}
