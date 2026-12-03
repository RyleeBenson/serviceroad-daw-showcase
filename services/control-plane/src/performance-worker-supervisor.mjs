import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** One bounded child in the existing control-worker allocation. Its global SQL
 * lease serializes source performances. Restart reconciles retained receipts;
 * no extra container, sample bank, provider call or automatic rerender is added. */
export function createPerformanceWorkerSupervisor({ env = process.env, spawnImpl = spawn, now = Date.now,
  schedule = setTimeout, unschedule = clearTimeout, log = text => process.stderr.write(`${text}\n`), shutdownMs = 20000 } = {}) {
  const flag = env.CONTROL_PERFORMANCE_DISPATCH_ENABLED;
  if (flag !== undefined && !['true', 'false'].includes(flag)) throw new Error('CONTROL_PERFORMANCE_DISPATCH_ENABLED must be true or false.');
  const enabled = flag === 'true';
  let child, restart, stopping = false, launching = false, attempt = 0, startedAt = 0;
  let state = { enabled, state: enabled ? 'stopped' : 'disabled', ready: false, workerId: null, restartDelayMs: null };
  const status = () => ({ ...state });
  function relaunch() {
    if (stopping || !enabled || restart) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(attempt++, 5));
    state = { ...state, state: 'backoff', ready: false, workerId: null, restartDelayMs: delay };
    restart = schedule(() => { restart = null; void launch(); }, delay);
    restart.unref?.();
  }
  async function launch() {
    if (!enabled || stopping || child || launching) return;
    launching = true; state = { ...state, state: 'starting', ready: false, workerId: null, restartDelayMs: null };
    try { if(enabled&&env.CONTROL_PERFORMANCE_WORKER_MODE!=='supervised_single_flight_v1')throw new Error('Source performance requires its bounded existing-container mode.'); }
    catch { launching = false; state = { ...state, state: 'configuration_error', ready: false }; log('source_performance_coordinator_configuration_error=1'); return; }
    if (stopping) { launching = false; return; }
    let process;
    try {
      process = spawnImpl(globalThis.process.execPath, [fileURLToPath(new URL('./performance-worker.mjs', import.meta.url))], { env: { ...env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      child = process; startedAt = now(); launching = false;
    } catch { launching = false; log('source_performance_coordinator_spawn_error=1'); relaunch(); return; }
    let ended = false;
    function end() {
      if (ended) return; ended = true;
      if (child === process) child = null;
      state = { ...state, state: stopping ? 'stopped' : 'exited', ready: false, workerId: null };
      if (now() - startedAt >= 60000) attempt = 0;
      if (!stopping) relaunch();
    }
    process.on('message', message => {
      if (child !== process || stopping) return;
      if (message?.type === 'performance-ready' && typeof message.workerId === 'string' && message.workerId.length <= 160) state = { ...state, state: 'running', ready: true, workerId: message.workerId, sourceRuntime: message.sourceRuntime };
      if (message?.type === 'performance-not-ready') state = { ...state, state: 'starting', ready: false, workerId: null };
    });
    process.once('error', () => { log('source_performance_coordinator_process_error=1'); });
    process.once('exit', end); process.once('close', end);
  }
  async function stop() {
    stopping = true; if (restart) unschedule(restart); restart = null;
    state = { ...state, state: child ? 'stopping' : 'stopped', ready: false, workerId: null };
    const active = child; if (!active) return;
    const confirmed = await new Promise(resolve => {
      let timer, fence, settled=false;
      const done = confirmed => { if(settled)return;settled=true;if(timer)unschedule(timer);if(fence)unschedule(fence);active.removeListener('exit', exited);active.removeListener('close', exited);resolve(confirmed); };
      const exited=()=>done(true);
      active.once('exit', exited);active.once('close', exited);
      if(active.exitCode!==null&&active.exitCode!==undefined||active.signalCode){done(true);return;}
      timer = schedule(() => {
        try { active.kill('SIGKILL'); } catch {}
        // A successful kill request is not proof the process stopped.
        fence=schedule(()=>done(false),2000);
      }, shutdownMs);
      try { active.kill('SIGTERM'); } catch {}
    });
    state = { ...state, state: confirmed?'stopped':'outcome_unknown', ready: false, workerId: null };
    if(!confirmed)log('source_performance_coordinator_stop_unconfirmed=1');
    return {stopped:confirmed};
  }
  return { start: launch, stop, status };
}
