/** Process-local delivery retry, not a durable queue. SQL remains authoritative.
 * Restart recovery kicks repair commit-before-notify and ACK-before-worker-death.
 * A permanently lost API writer with no restart requires an external wake source.
 */
export function createWorkerNotifier({ host, port, enabled, maxDelayMs = 30000 }, {
  fetchImpl = fetch, setTimer = setTimeout, clearTimer = clearTimeout,
  now = Date.now, log = message => process.stderr.write(`${message}\n`)
} = {}) {
  let requested = 0, acknowledged = 0, running = false, stopped = false;
  let timer, attempts = 0, nextRetryAt = null, lastError = null;
  let delay = 1000;
  const shutdown = new AbortController();
  const status = () => ({ state: !enabled() ? 'disabled' : stopped ? 'stopped' : requested > acknowledged ? lastError ? 'retrying' : 'pending' : 'acknowledged', pending: enabled() && requested > acknowledged, attempts, nextRetryAt, lastError });
  function retry() {
    if (timer || stopped || !enabled()) return;
    nextRetryAt = now() + delay;
    timer = setTimer(() => { timer = undefined; nextRetryAt = null; void deliver(); }, delay);
    timer.unref?.();
    delay = Math.min(maxDelayMs, delay * 2);
  }
  async function deliver() {
    if (stopped || !enabled() || running || requested === acknowledged) return;
    running = true;
    const through = requested;
    attempts += 1;
    try {
      const bracketed = host.includes(':') ? `[${host}]` : host;
      const response = await fetchImpl(`http://${bracketed}:${port}/notify`, {
        // Let fetch frame the empty body. Node 22's fetch with Undici 8 rejects
        // a manually supplied zero Content-Length before reaching the worker.
        method: 'POST', redirect: 'error',
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(1000)])
      });
      if (response.status !== 202) throw new Error(`http_${response.status}`);
      const acknowledgment = await response.json();
      if (acknowledgment?.accepted !== true) throw new Error('invalid_acknowledgment');
      acknowledged = through;
      lastError = null; delay = 1000;
    } catch (error) {
      if (!stopped) {
        lastError = /^http_\d{3}$/.test(error?.message || '') || error?.message === 'invalid_acknowledgment' ? error.message : 'notify_unavailable';
        log(`worker_wake_pending=1 reason=${lastError} attempt=${attempts}`);
      }
    } finally {
      running = false;
      if (!stopped && enabled() && requested > acknowledged) {
        if (lastError) retry();
        else void deliver(); // A commit arrived after the acknowledged request began.
      }
    }
  }
  return {
    kick() {
      if (stopped || !enabled()) return status();
      requested += 1;
      // A fresh commit need not wait behind the backoff of an earlier failed kick.
      if (timer) { clearTimer(timer); timer = undefined; nextRetryAt = null; }
      void deliver();
      return status();
    },
    status,
    stop() { stopped = true; if (timer) clearTimer(timer); timer = undefined; nextRetryAt = null; shutdown.abort(); }
  };
}
