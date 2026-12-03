import { randomUUID } from 'node:crypto';
import { composerDispatchEnabled } from './provider-dispatch.mjs';

/** The existing long-lived CPU worker owns this pump; disabled startup is inert. */
export function createProductionWorkerSupervisor({ enabled = composerDispatchEnabled(), serviceFactory = async () => (await import('./production-api.mjs')).createProductionService(), intervalMs = 2000, shutdownMs = 25000, onError = () => {} } = {}) {
  let service, timer, pending, stopping = false, started = false, lastError = null;
  const controller = new AbortController(), workerId = `producer:${process.pid}:${randomUUID()}`;
  async function pump() {
    if (!enabled || stopping || pending) return;
    pending = (async () => {
      try { service ??= await serviceFactory(); await service.runNext({ workerId, signal: controller.signal }); lastError = null; }
      catch (error) { lastError = error.code ?? 'production_worker_failed'; onError(error); }
      finally { pending = null; }
    })();
    await pending;
  }
  return {
    start() { if (started || !enabled) return; started = true; timer = setInterval(() => void pump(), intervalMs); timer.unref?.(); void pump(); },
    async stop() { stopping = true; clearInterval(timer); controller.abort(new Error('Producer worker shutting down.')); if (pending) { let timeout; await Promise.race([pending, new Promise(resolve => { timeout = setTimeout(resolve, shutdownMs); timeout.unref?.(); })]); clearTimeout(timeout); } },
    status: () => ({ enabled, started, stopping, active: Boolean(pending), lastError }),
    pump
  };
}
