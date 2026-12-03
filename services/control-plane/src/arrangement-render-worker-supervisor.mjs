import { createProductionWorkerSupervisor } from './production-worker-supervisor.mjs';
import { arrangementRenderEnabled } from './arrangement-render-runtime.mjs';

// The existing persistent CPU worker owns this pump. No detached HTTP promises,
// external queue, provider dispatch or new process is introduced.
export function createArrangementRenderWorkerSupervisor(options = {}) {
  let service;
  const supervisor = createProductionWorkerSupervisor({ enabled: arrangementRenderEnabled(),
    onError: error => process.stderr.write(`arrangement_worker_error=${String(error?.code || 'arrangement_worker_failed')}\n`), ...options,
    serviceFactory: async () => service ??= await (options.serviceFactory ? options.serviceFactory() : import('./arrangement-render-jobs.mjs').then(module => module.createArrangementRenderService())) });
  return { ...supervisor, async stop() { await supervisor.stop(); await service?.reportCoordinator?.({ ready: false }); } };
}
