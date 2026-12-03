import { composerDispatchEnabled } from './provider-dispatch.mjs';

/** This process-local scheduler discovers durable SQL requests. Blob CAS owns
 * attempts; shutdown/another replica cannot cause an armed request to resend. */
export function createCoproducerProposalSupervisor({
  enabled = composerDispatchEnabled,
  serviceFactory = async () => {
    const journal = await import('./coproducer-repository.mjs');
    const songs = await import('./repository.mjs');
    const plans = await import('./song-plan-repository.mjs');
    const worker = await import('./coproducer-proposal-worker.mjs');
    const repository = { ...songs, ...plans, ...journal };
    return { list: journal.listUnfinishedCoproducerProposals,
      advance: (item, options) => worker.advanceCoproducerProposal(item, { ...options, repository }) };
  },
  notifyWorker = async () => ({ state: 'not_configured' }), intervalMs = 3000, maxDelayMs = 30000,
  shutdownMs = 25000, onError = () => {}
} = {}) {
  let started = false, stopping = false, service, timer, pending, cursor = null, wakeVersion = 0;
  let sweepPending = false, unfinishedObserved = false, lastError = null, delay = intervalMs, activeRequest = null;
  let observedAt = null;
  const lifetime = new AbortController();
  const isEnabled = () => typeof enabled === 'function' ? enabled() : Boolean(enabled);
  function schedule(ms) {
    if (timer || !started || stopping || !isEnabled()) return;
    timer = setTimeout(() => { timer = undefined; void pump(); }, ms); timer.unref?.();
  }
  async function pump() {
    if (!started || stopping || !isEnabled() || pending) return pending;
    const version = wakeVersion;
    pending = (async () => {
      try {
        service ??= await serviceFactory();
        const page = await service.list({ limit: 16, cursor });
        if (!page || !Array.isArray(page.items)) throw new Error('coproducer_invalid_queue_page');
        for (const item of page.items) {
          if (stopping || !isEnabled()) break;
          activeRequest = { songId: item.songId, requestMessageId: item.requestMessageId };
          try {
            const state = await service.advance(item, { signal: lifetime.signal, notifyWorker });
            sweepPending ||= state.pending === true;
          } catch (error) {
            sweepPending = true; lastError = String(error?.code || 'coproducer_worker_failed'); onError(error, item);
          } finally { activeRequest = null; observedAt = new Date().toISOString(); }
        }
        const restarted = version !== wakeVersion;
        cursor = restarted ? null : page.nextCursor ?? null;
        unfinishedObserved = restarted || Boolean(cursor) || sweepPending;
        if (!cursor) sweepPending = false;
        delay = intervalMs;
        if (unfinishedObserved) schedule(intervalMs);
        else lastError = null;
      } catch (error) {
        unfinishedObserved = true; lastError = String(error?.code || 'coproducer_discovery_failed'); onError(error);
        schedule(delay); delay = Math.min(maxDelayMs, delay * 2);
      } finally {
        pending = undefined; observedAt = new Date().toISOString();
        if (version !== wakeVersion && !stopping) schedule(0);
      }
    })();
    return pending;
  }
  function wake() {
    if (stopping || !started) return;
    wakeVersion += 1; cursor = null; unfinishedObserved = true;
    if (timer) clearTimeout(timer); timer = undefined;
    void pump();
  }
  return {
    start() { if (started) return; started = true; if (isEnabled()) wake(); }, wake, pump,
    status: () => ({ enabled: isEnabled(), started, stopping, active: Boolean(pending), pending: Boolean(timer),
      unfinishedObserved, retryPending: Boolean(timer), activeRequest, observedAt, lastError }),
    async stop() {
      stopping = true; if (timer) clearTimeout(timer); timer = undefined;
      lifetime.abort(new Error('The planner worker is stopping. Remote admission remains subject to its retained evidence.'));
      if (pending) { let deadline;
        await Promise.race([pending, new Promise(resolve => { deadline = setTimeout(resolve, shutdownMs); deadline.unref?.(); })]);
        clearTimeout(deadline);
      }
    }
  };
}
