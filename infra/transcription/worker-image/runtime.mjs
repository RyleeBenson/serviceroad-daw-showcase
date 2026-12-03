import { AUTHOR_MULTIWINDOW_PROTOCOL, AUTHOR_MULTIWINDOW_MAX_SECONDS, isAuthorTranscriptionProtocol } from '../../../services/control-plane/src/audio-transcription-policy.mjs';
/** One execution; no listener outside the unmodified author adapter's loopback. */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createWorkerBlobStore, MANIFEST_NAME } from './blob-store.mjs';
import { runTranscriptionJob, validateTranscriptionJobManifest } from '../../../services/control-plane/src/audio-transcription-job-worker.mjs';
import { createAudioTranscriptionProvider } from '../../../services/control-plane/src/audio-transcription-provider.mjs';
import { stableJson } from '../../../services/control-plane/src/domain.mjs';

const ORIGIN = 'http://127.0.0.1:8791';
const PROTOCOL = 'service-road-sheetsage2-author-v1';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => Object.assign(new Error('Private transcription worker failed.'), { code });
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function integer(env, name, fallback, min, max) {
  const value = env[name] ?? String(fallback);
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) throw fail('WORKER_CONFIG');
  return Number(value);
}
export function readWorkerConfig(env) {
  const manifestName = env.TRANSCRIPTION_MANIFEST_NAME, manifestSha256 = env.TRANSCRIPTION_MANIFEST_SHA256;
  const jobResourceId = env.TRANSCRIPTION_JOB_RESOURCE_ID, jobName = env.CONTAINER_APP_JOB_NAME, executionName = env.CONTAINER_APP_JOB_EXECUTION_NAME;
  if (!MANIFEST_NAME.test(manifestName || '') || !/^[a-f0-9]{64}$/.test(manifestSha256 || '') ||
      !/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/jobs\/[a-z][a-z0-9-]{0,62}$/.test(jobResourceId || '') ||
      !UUID.test(jobResourceId.split('/')[2]) || jobName !== jobResourceId.split('/').at(-1) ||
      !/^[a-z0-9][a-z0-9-]{0,199}$/.test(executionName || '') || !executionName.startsWith(`${jobName}-`) ||
      !/^sha256:[a-f0-9]{64}$/.test(env.TRANSCRIPTION_IMAGE_DIGEST || '') || !/^[a-f0-9]{40}$/.test(env.TRANSCRIPTION_RUNTIME_COMMIT || '') ||
      !/^[a-z0-9]{3,24}$/.test(env.TRANSCRIPTION_STORAGE_ACCOUNT || '') || !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(env.TRANSCRIPTION_STORAGE_CONTAINER || '') ||
      env.TRANSCRIPTION_STORAGE_CONTAINER.includes('--') || !UUID.test(env.TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID || '')) throw fail('WORKER_CONFIG');
  const hardMs = integer(env, 'TRANSCRIPTION_HARD_TIMEOUT_SECONDS', 600, 60, 1800) * 1000;
  const retentionMs = integer(env, 'TRANSCRIPTION_RETENTION_GRACE_SECONDS', 75, 15, 120) * 1000;
  const startupMs = integer(env, 'TRANSCRIPTION_STARTUP_TIMEOUT_SECONDS', 180, 1, 300) * 1000;
  const storageTimeoutMs = integer(env, 'TRANSCRIPTION_STORAGE_TIMEOUT_MS', 10000, 100, 10000);
  const protocol = env.TRANSCRIPTION_PROTOCOL ?? PROTOCOL;
  if (!isAuthorTranscriptionProtocol(protocol)) throw fail('WORKER_CONFIG');
  const maxSelectedSeconds = integer(env, 'TRANSCRIPTION_MAX_SELECTED_SECONDS', 30, 1, protocol === AUTHOR_MULTIWINDOW_PROTOCOL ? AUTHOR_MULTIWINDOW_MAX_SECONDS : 300);
  if (retentionMs < 6 * storageTimeoutMs + 5000 || hardMs <= retentionMs + 1000 || startupMs > hardMs - retentionMs) throw fail('WORKER_CONFIG');
  return Object.freeze({ manifestName, manifestSha256, jobResourceId, executionName, imageDigest: env.TRANSCRIPTION_IMAGE_DIGEST,
    runtimeCommit: env.TRANSCRIPTION_RUNTIME_COMMIT, storageAccount: env.TRANSCRIPTION_STORAGE_ACCOUNT,
    storageContainer: env.TRANSCRIPTION_STORAGE_CONTAINER, clientId: env.TRANSCRIPTION_MANAGED_IDENTITY_CLIENT_ID,
    hardMs, retentionMs, startupMs, storageTimeoutMs, maxSelectedSeconds, protocol });
}
/** Keep at most 1 KiB of an output line; discard all model output, never log it. */
export function readyMarker(onReady, protocol = PROTOCOL) {
  let line = '', overflow = false;
  return chunk => {
    for (const byte of Buffer.from(chunk)) {
      if (byte === 10) {
        if (!overflow) {
          try { const value = JSON.parse(line); if (Object.keys(value).sort().join(',') === 'listening,privateQualificationOnly,protocol' &&
            value.protocol === protocol && value.listening === ORIGIN && value.privateQualificationOnly === true) onReady(); } catch {}
        }
        line = ''; overflow = false;
      } else if (!overflow) { if (line.length >= 1024) { line = ''; overflow = true; } else line += String.fromCharCode(byte); }
    }
  };
}
export async function nonInferenceProbe({ signal, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(`${ORIGIN}/__service_road_readiness__`, { method: 'HEAD', redirect: 'error', signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(1000)]) });
  await response.body?.cancel();
  // BaseHTTPRequestHandler does not implement HEAD. It never calls runner.
  if (response.status !== 501 || !/^BaseHTTP\//.test(response.headers.get('server') || '')) throw fail('WORKER_READINESS');
}
function authorEnvironment(env) {
  const allowed = ['PATH', 'HOME', 'TMPDIR', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES', 'NVIDIA_DRIVER_CAPABILITIES', 'LANG', 'LC_ALL'];
  return { ...Object.fromEntries(allowed.filter(k => typeof env[k] === 'string').map(k => [k, env[k]])),
    PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_HUB_DISABLE_TELEMETRY: '1', TOKENIZERS_PARALLELISM: 'false' };
}
export async function startAuthor({ config, signal, env = process.env, spawnImpl = spawn, probe = nonInferenceProbe, workRoot = '/tmp/service-road-worker' }) {
  signal?.throwIfAborted();
  await mkdir(workRoot, { recursive: true, mode: 0o700 });
  const output = await mkdtemp(`${workRoot}/author-`);
  const child = spawnImpl('/opt/author/bin/python', ['-s', '/opt/service-road/infra/transcription/author_adapter.py', 'serve',
    '--host', '127.0.0.1', '--port', '8791', '--output', output, '--cache-dir', '/opt/author-cache', '--initialize-model', ...(config.protocol === AUTHOR_MULTIWINDOW_PROTOCOL ? ['--multiwindow'] : [])],
    { shell: false, detached: false, stdio: ['ignore', 'pipe', 'ignore'], env: authorEnvironment(env) });
  // Child remains in the supervisor-owned session/group, including descendants.
  let expectedExit = false, stopPromise;
  const exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
  function stop() {
    if (stopPromise) return stopPromise;
    expectedExit = true;
    stopPromise = (async () => {
      try {
        child.kill('SIGTERM');
        await Promise.race([exited, delay(1000)]);
        // kill() after exit is harmless; group cleanup is also enforced by PID 1.
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await Promise.race([exited, delay(1000)]);
      } finally {
        // An author descendant may inherit stdout. Close our pipe so Node can
        // exit, allowing PID 1 to clean the whole owned process group.
        child.stdout.destroy();
      }
    })();
    return stopPromise;
  }
  let removeAbort = () => {};
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(fail('WORKER_STARTUP_TIMEOUT')), config.startupMs);
      const onExit = () => finish(fail('WORKER_AUTHOR_EXIT'));
      const onAbort = () => finish(fail('WORKER_ABORTED'));
      const finish = error => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); child.removeListener('exit', onExit); child.removeListener('error', onExit); error ? reject(error) : resolve(); };
      child.once('exit', onExit); child.once('error', onExit);
      child.stdout.on('data', readyMarker(() => finish(), config.protocol ?? PROTOCOL));
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    await probe({ signal });
    signal?.throwIfAborted();
    if (child.exitCode !== null || child.signalCode !== null) throw fail('WORKER_AUTHOR_EXIT');
    const abort = () => { void stop(); };
    signal?.addEventListener('abort', abort, { once: true });
    removeAbort = () => signal?.removeEventListener('abort', abort);
    return { child, stop: async () => { removeAbort(); await stop(); }, exited,
      get expectedExit() { return expectedExit; } };
  } catch (error) { removeAbort(); await stop(); throw error; }
}
/** A provider timeout must not orphan its in-flight raw persistence callback.
 * Close the callback gate at settlement, then drain the whole callback (including
 * immutable-create readback) before runTranscriptionJob may write terminal. */
export function withRawPersistenceBarrier(provider) {
  return { ...provider, async transcribe(args) {
    let accepting = true;
    const pending = new Set();
    const onRawResponse = raw => {
      if (!accepting) return Promise.reject(fail('WORKER_PROVIDER_SETTLED'));
      const operation = Promise.resolve().then(() => args.onRawResponse(raw));
      pending.add(operation);
      operation.then(() => pending.delete(operation), () => pending.delete(operation));
      return operation;
    };
    let result, failure, failed = false;
    try { result = await provider.transcribe({ ...args, onRawResponse }); }
    catch (error) { failed = true; failure = error; }
    finally { accepting = false; await Promise.allSettled([...pending]); }
    if (failed) throw failure;
    // A deadline during raw persistence must go directly to cancelled terminal,
    // not begin a complete-terminal write followed by another failure write.
    args.signal?.throwIfAborted();
    return result;
  } };
}

/** All dependency injection below is import-only test plumbing; CLI has no modes. */
export async function executeWorker({ config, store = createWorkerBlobStore(config), signal, start = startAuthor,
  provider = createAudioTranscriptionProvider, work = runTranscriptionJob, env = process.env, now = () => performance.now(), budgetMs = config.hardMs - config.retentionMs } = {}) {
  const controller = new AbortController();
  let reason = 'completed', author, result, manifest, exitCode = 1;
  const begin = now(), deadline = begin + budgetMs;
  const abort = () => { reason = 'termination_requested'; controller.abort(); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => { reason = 'hard_deadline_reserve'; controller.abort(); }, Math.max(1, budgetMs));
  try {
    const manifestBytes = await store.read(config.manifestName, { maxBytes: 1024 ** 2 });
    manifest = validateTranscriptionJobManifest(manifestBytes, config.manifestSha256);
    if (config.manifestName !== `transcription-dispatch/${manifest.identity.songId}/${manifest.identity.requestId}/manifest.json` ||
        manifest.jobResourceId !== config.jobResourceId || manifest.imageDigest !== config.imageDigest || manifest.providerIdentity.protocol !== (config.protocol ?? PROTOCOL) ||
        manifest.providerIdentity.configured.endpointBaseUrl !== ORIGIN || manifest.providerIdentity.configured.runtimeCommit !== config.runtimeCommit ||
        Number(manifest.preparation.prepared.sampleCount) > config.maxSelectedSeconds * 24000) throw fail('WORKER_BINDING');
    store.bindPrepared(manifest.prepared.name);
    controller.signal.throwIfAborted();
    let claimOwned = false;
    const startedName = `transcription-job-evidence/${manifest.identity.songId}/${manifest.identity.requestId}/worker_started.json`;
    const workerStore = {
      async read(...args) {
        // Stop preclaim I/O promptly on deadline; retention after a confirmed
        // winning claim must keep its independent bounded storage allowance.
        if (!claimOwned) controller.signal.throwIfAborted();
        return store.read(...args);
      },
      async create(name, ...args) {
        if (!claimOwned) controller.signal.throwIfAborted();
        const created = await store.create(name, ...args);
        if (name === startedName && created?.created === true) claimOwned = true;
        return created;
      }
    };
    result = await work({ manifestBytes, manifestSha256: config.manifestSha256, executionName: config.executionName, store: workerStore, signal: controller.signal,
      providerFactory: async providerConfig => {
        // runTranscriptionJob has already won its durable claim and checked cancel.
        controller.signal.throwIfAborted();
        author = await start({ config: { ...config, startupMs: Math.min(config.startupMs, Math.max(1, deadline - now())) }, signal: controller.signal, env });
        author.exited.then(() => { if (!author.expectedExit) { reason = 'author_exit'; controller.abort(); } });
        controller.signal.throwIfAborted();
        return withRawPersistenceBarrier(provider({ ...providerConfig, limits: { timeoutMs: Math.max(1, Math.floor(deadline - now())) } }));
      } });
    exitCode = result.status === 'complete' ? 0 : 1;
    if (reason === 'completed' && exitCode !== 0) reason = 'worker_not_complete';
  } catch { if (reason === 'completed') reason = 'infrastructure_failure'; }
  finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
    try { await author?.stop(); } catch { exitCode = 1; reason = 'cleanup_failure'; }
    // No successful exit while a raw/terminal create remains pending.
    try { await store.drain?.(); } catch { exitCode = 1; reason = 'retention_failure'; }
  }
  if (manifest) {
    const record = { schemaVersion: 1, transport: manifest.transport, manifestSha256: config.manifestSha256, inputSha256: manifest.inputSha256,
      claimNonce: manifest.claimNonce, executionName: config.executionName, jobResourceId: config.jobResourceId, imageDigest: config.imageDigest,
      code: reason, workerStatus: result?.status ?? 'outcome_unknown', workerExecutionName: result?.executionName ?? null,
      recoveredWorkerEvidence: result?.recovered === true, exitCode, retryPermitted: false };
    const bytes = Buffer.from(stableJson(record));
    const name = `transcription-job-evidence/${manifest.identity.songId}/${manifest.identity.requestId}/runtime_${sha(config.executionName)}.json`;
    try {
      try { const saved = await store.create(name, bytes, 'application/json'); if (typeof saved?.created !== 'boolean') throw fail('WORKER_RETENTION'); }
      catch { const saved = await store.read(name, { maxBytes: 1024 ** 2 }); if (!saved?.equals(bytes)) throw fail('WORKER_RETENTION'); }
    } catch { exitCode = 1; reason = 'retention_failure'; }
  }
  return { exitCode, code: reason, workerStatus: result?.status ?? 'outcome_unknown' };
}
async function main() {
  process.umask(0o077);
  if (process.argv.length !== 3 || process.argv[2] !== '--supervised' || process.platform !== 'linux') throw fail('WORKER_SUPERVISOR_REQUIRED');
  const config = readWorkerConfig(process.env);
  const budgetMs = integer(process.env, 'TRANSCRIPTION_INTERNAL_BUDGET_MS', 0, 1, config.hardMs - config.retentionMs);
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGTERM', abort); process.once('SIGINT', abort);
  try { return (await executeWorker({ config, signal: controller.signal, budgetMs })).exitCode; }
  finally { process.removeListener('SIGTERM', abort); process.removeListener('SIGINT', abort); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(); } catch { process.exitCode = 1; }
}
