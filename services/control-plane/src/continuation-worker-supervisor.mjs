import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadContinuationWorkerConfig } from './continuation-worker-config.mjs';

/** One optional child inside the existing control-worker container. The parent
 * never performs GPU inference; restart recovery follows the durable job ledger. */
export function createContinuationWorkerSupervisor({ env = process.env, spawnImpl = spawn, loadConfig = loadContinuationWorkerConfig, now = Date.now,
  schedule = setTimeout, unschedule = clearTimeout, log = text => process.stderr.write(`${text}\n`), shutdownMs = 20000 } = {}) {
  const flag = env.CONTROL_CONTINUATION_COORDINATOR_ENABLED;
  if (flag !== undefined && !['true', 'false'].includes(flag)) throw new Error('CONTROL_CONTINUATION_COORDINATOR_ENABLED must be true or false.');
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
    try { await loadConfig(env); }
    catch { launching = false; state = { ...state, state: 'configuration_error', ready: false }; log('continuation_coordinator_configuration_error=1'); return; }
    if (stopping) { launching = false; return; }
    let process;
    try {
      process = spawnImpl(globalThis.process.execPath, [fileURLToPath(new URL('./continuation-worker.mjs', import.meta.url))], { env: { ...env }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      child = process; startedAt = now(); launching = false;
    } catch { launching = false; log('continuation_coordinator_spawn_error=1'); relaunch(); return; }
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
      if (message?.type === 'continuation-ready' && typeof message.workerId === 'string' && message.workerId.length <= 160) state = { ...state, state: 'running', ready: true, workerId: message.workerId };
      if (message?.type === 'continuation-not-ready') state = { ...state, state: 'starting', ready: false, workerId: null };
    });
    process.once('error', end); process.once('exit', end);
  }
  async function stop() {
    stopping = true; if (restart) unschedule(restart); restart = null;
    state = { ...state, state: child ? 'stopping' : 'stopped', ready: false, workerId: null };
    const active = child; if (!active) return;
    await new Promise(resolve => {
      let timer;
      const done = () => { if (timer) unschedule(timer); active.removeListener('exit', done); resolve(); };
      active.once('exit', done);
      timer = schedule(() => { try { active.kill('SIGKILL'); } catch {} done(); }, shutdownMs);
      try { active.kill('SIGTERM'); } catch { done(); }
    });
    state = { ...state, state: 'stopped', ready: false, workerId: null };
  }
  return { start: launch, stop, status };
}

export async function continuationCoordinatorReady({ host, port, workerId, fetchImpl = fetch }) {
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !workerId) return false;
  try {
    const hostname = host === '::1' ? '[::1]' : host;
    const response = await fetchImpl(`http://${hostname}:${port}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const chunks = []; let length = 0;
    if (response.body) for await (const chunk of response.body) { length += chunk.length; if (length > 8192) return false; chunks.push(Buffer.from(chunk)); }
    const state = JSON.parse(Buffer.concat(chunks)).continuationCoordinator;
    return state?.enabled === true && state.ready === true && state.state === 'running' && state.workerId === workerId;
  } catch { return false; }
}
