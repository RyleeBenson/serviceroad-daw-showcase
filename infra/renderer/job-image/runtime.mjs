/** One immutable renderer request, one owned engine, one POST, no replay. */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createRendererBlobStore, MANIFEST_NAME, STORAGE_ACCOUNT, STORAGE_CONTAINER, WORKER_CLIENT_ID } from './blob-store.mjs';
import { engineLaunch, verifyLaunchFiles } from './engine-launch.mjs';
import { PROTOCOL, RAW_LIMIT, JSON_LIMIT, META_LIMIT, ENGINE_DIGEST, validateJobResourceId, jobNameOf, canonicalBytes, hashBytes,
  hashJson, decodeJson, pathsFor, validateManifest, evidenceBinding } from '../../../services/control-plane/src/renderer-job-protocol.mjs';

export const ORIGIN = 'http://127.0.0.1:8080';
export const REQUEST_PATH = '/v1/tasks/run';
const fail = code => Object.assign(new Error('Private renderer worker failed.'), { code });
const typedCodes = new Set(['RENDERER_ENGINE_UNVERIFIED','RENDERER_ENGINE_CONFIG','RENDERER_ENGINE_EXIT','RENDERER_STARTUP_TIMEOUT',
  'RENDERER_STORAGE','RENDERER_BINDING','RENDERER_JOB_INTEGRITY','RENDERER_JOB_UNCONFIGURED','RENDERER_RESPONSE_LIMIT',
  'RENDERER_RESPONSE_INVALID','RENDERER_RESPONSE_HTTP','RENDERER_METADATA_LIMIT','RENDERER_CANCEL_INVALID','RENDERER_RETENTION',
  'RENDERER_CLEANUP','RENDERER_DUPLICATE_CLAIM','RENDERER_CLAIM_UNKNOWN','RENDERER_MODEL_ACCESS_UNQUALIFIED',
  'RENDERER_FILE_CONFIG','RENDERER_FILE_CHANGED','RENDERER_FILE_HASH','RENDERER_FILE_UNAVAILABLE','RENDERER_FILE_LIMIT','RENDERER_MODEL_MOUNT']);
const sanitized = error => typedCodes.has(error?.code) ? error.code : 'RENDERER_INFRASTRUCTURE';
function integer(env, name, fallback, min, max) {
  const value = env[name] ?? String(fallback);
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) throw fail('RENDERER_CONFIG');
  return Number(value);
}
export function readWorkerConfig(env) {
  const manifestName = env.RENDERER_MANIFEST_NAME, manifestSha256 = env.RENDERER_MANIFEST_SHA256;
  const executionName = env.CONTAINER_APP_JOB_EXECUTION_NAME;
  let jobResourceId, jobName;
  try { jobResourceId = validateJobResourceId(env.RENDERER_JOB_RESOURCE_ID); jobName = jobNameOf(jobResourceId); } catch { throw fail('RENDERER_CONFIG'); }
  if (env.RENDERER_PROTOCOL !== PROTOCOL || env.RENDERER_ENGINE_IMAGE_DIGEST !== ENGINE_DIGEST ||
      env.CONTAINER_APP_JOB_NAME !== jobName ||
      !(typeof executionName === 'string' && executionName.startsWith(`${jobName}-`) && /^[a-z0-9][a-z0-9-]{0,175}$/.test(executionName.slice(jobName.length + 1))) ||
      !MANIFEST_NAME.test(manifestName ?? '') || !/^[a-f0-9]{64}$/.test(manifestSha256 ?? '') ||
      !/^sha256:[a-f0-9]{64}$/.test(env.RENDERER_IMAGE_DIGEST ?? '') || env.RENDERER_IMAGE_DIGEST === ENGINE_DIGEST ||
      !/^[a-f0-9]{40}$/.test(env.RENDERER_RUNTIME_COMMIT ?? '') || env.RENDERER_STORAGE_ACCOUNT !== STORAGE_ACCOUNT ||
      env.RENDERER_STORAGE_CONTAINER !== STORAGE_CONTAINER || env.RENDERER_MANAGED_IDENTITY_CLIENT_ID !== WORKER_CLIENT_ID ||
      !/^[a-f0-9]{64}$/.test(env.RENDERER_MODEL_SHA256 ?? '') || !/^[a-f0-9]{64}$/.test(env.RENDERER_MODEL_ACCESS_SHA256 ?? '')) throw fail('RENDERER_CONFIG');
  const hardMs = integer(env, 'RENDERER_HARD_TIMEOUT_SECONDS', 1800, 1800, 1800) * 1000;
  const retentionMs = integer(env, 'RENDERER_RETENTION_GRACE_SECONDS', 75, 75, 75) * 1000;
  const startupMs = integer(env, 'RENDERER_STARTUP_TIMEOUT_SECONDS', 180, 180, 180) * 1000;
  return Object.freeze({ protocol: PROTOCOL, manifestName, manifestSha256, executionName, jobResourceId,
    imageDigest: env.RENDERER_IMAGE_DIGEST, engineImageDigest: ENGINE_DIGEST, runtimeCommit: env.RENDERER_RUNTIME_COMMIT,
    modelSha256: env.RENDERER_MODEL_SHA256, modelAccessSha256: env.RENDERER_MODEL_ACCESS_SHA256,
    storageAccount: STORAGE_ACCOUNT, storageContainer: STORAGE_CONTAINER, clientId: WORKER_CLIENT_ID,
    hardMs, retentionMs, startupMs, storageTimeoutMs: 10000 });
}
export function engineEnvironment(env) {
  const allowed = ['PATH','HOME','TMPDIR','LD_LIBRARY_PATH','CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','NVIDIA_DRIVER_CAPABILITIES','LANG','LC_ALL'];
  return { ...Object.fromEntries(allowed.filter(k => typeof env[k] === 'string').map(k => [k, env[k]])),
    SERVICE_ROAD_IMAGE_DIGEST: ENGINE_DIGEST };
  // CONTAINER_APP_REVISION is deliberately absent. Never spoof receipt0924.
}
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? fail('RENDERER_ABORTED'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
/** Compile-time launch module only. Injection is import-only offline test plumbing. */
export async function startEngine({ config, manifest, signal, env = process.env, spawnImpl = spawn,
  launch = engineLaunch, verifyFiles = verifyLaunchFiles, fetchImpl = globalThis.fetch,
  now = () => performance.now(), onSpawn = () => {}, onVerified = () => {} }) {
  signal?.throwIfAborted();
  const startup = new AbortController();
  const combined = signal ? AbortSignal.any([signal, startup.signal]) : startup.signal;
  const timer = setTimeout(() => startup.abort(fail('RENDERER_STARTUP_TIMEOUT')), config.startupMs);
  const started = now();
  let child, ended = false, expectedExit = false, stopPromise, exited, verified;
  const stop = () => {
    if (stopPromise) return stopPromise;
    expectedExit = true;
    stopPromise = (async () => {
      if (!child) return;
      child.kill('SIGTERM');
      await Promise.race([exited, delay(1000)]);
      if (!ended) child.kill('SIGKILL');
      await Promise.race([exited, delay(1000)]);
      if (!ended) throw fail('RENDERER_CLEANUP');
    })();
    return stopPromise;
  };
  const abort = () => { void stop().catch(() => {}); };
  try {
    const command = launch({ manifest, config });
    if (command?.qualified !== true || command.engineImageDigest !== ENGINE_DIGEST || command.origin !== ORIGIN ||
        command.requestPath !== REQUEST_PATH || !/^\/[A-Za-z0-9_./-]+$/.test(command.executable ?? '') ||
        command.cwd !== undefined && !/^\/[A-Za-z0-9_./-]+$/.test(command.cwd) ||
        !Array.isArray(command.argv) || command.argv.some(x => typeof x !== 'string' || x.includes('\0')) || typeof command.probe !== 'function') throw fail('RENDERER_ENGINE_CONFIG');
    // Model hashing is asynchronous and part of the same startup/total budget.
    verified = await abortable(verifyFiles(command, { signal: combined }), combined);
    combined.throwIfAborted(); onVerified(verified.fileIntegrity); combined.throwIfAborted();
    child = spawnImpl(command.executable, [...command.argv], { shell: false, detached: false, stdio: 'ignore',
      ...(command.cwd ? { cwd: command.cwd } : {}), env: engineEnvironment(env) });
    let spawnReported = false;
    const reportSpawn = () => { if (!spawnReported) { spawnReported = true; onSpawn(); } };
    if (Number.isInteger(child.pid) && child.pid > 0) reportSpawn(); else child.once('spawn', reportSpawn);
    exited = new Promise(resolve => { const finish = () => { ended = true; resolve(); }; child.once('exit', finish); child.once('error', finish); });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const probeFetch = (input, options = {}) => {
      let url; try { url = new URL(input); } catch { throw fail('RENDERER_ENGINE_CONFIG'); }
      const method = options.method ?? 'GET';
      if (url.origin !== ORIGIN || url.username || url.password || url.hash || url.pathname === REQUEST_PATH ||
          !['GET','HEAD'].includes(method) || options.body != null) throw fail('RENDERER_ENGINE_CONFIG');
      return fetchImpl(url.href, { ...options, method, redirect: 'error', signal: combined });
    };
    for (;;) {
      combined.throwIfAborted();
      if (ended) throw fail('RENDERER_ENGINE_EXIT');
      try { await abortable(command.probe({ fetchImpl: probeFetch, signal: combined }), combined); break; }
      catch (error) {
        combined.throwIfAborted();
        if (ended) throw fail('RENDERER_ENGINE_EXIT');
        if (error?.code !== 'RENDERER_NOT_READY') throw error;
        await delay(Math.min(200, Math.max(1, config.startupMs - (now() - started))), undefined, { signal: combined });
      }
    }
    await abortable(verified.verifyUnchanged({ signal: combined }), combined);
    combined.throwIfAborted();
    if (ended) throw fail('RENDERER_ENGINE_EXIT');
    return { child, exited, fileIntegrity: verified.fileIntegrity, verifyFiles: verified.verifyUnchanged,
      get expectedExit() { return expectedExit; }, async stop() { signal?.removeEventListener('abort', abort); await stop(); } };
  } catch (error) {
    signal?.removeEventListener('abort', abort); await stop(); throw combined.aborted ? combined.reason : error;
  } finally { clearTimeout(timer); }
}
/** Complete original bytes plus streaming hash, never a second base64 envelope. */
export async function boundedResponseBytes(response, { signal, maxBytes = RAW_LIMIT } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > RAW_LIMIT) throw fail('RENDERER_RESPONSE_LIMIT');
  const declared = response.headers?.get?.('content-length');
  if (declared != null && (!/^(0|[1-9]\d*)$/.test(declared) || !Number.isSafeInteger(Number(declared)) || Number(declared) > maxBytes)) {
    void response.body?.cancel?.().catch(() => {}); throw fail('RENDERER_RESPONSE_LIMIT');
  }
  if (!response.body?.getReader) throw fail('RENDERER_RESPONSE_INVALID');
  const reader = response.body.getReader(), chunks = [], digest = createHash('sha256');
  let bytes = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw fail('RENDERER_RESPONSE_INVALID');
      bytes += value.byteLength;
      if (bytes > maxBytes) throw fail('RENDERER_RESPONSE_LIMIT');
      const owned = Buffer.from(value); chunks.push(owned); digest.update(owned);
    }
    signal?.throwIfAborted();
    if (bytes < 1 || declared != null && Number(declared) !== bytes) throw fail('RENDERER_RESPONSE_INVALID');
    return { bytes: Buffer.concat(chunks, bytes), sha256: digest.digest('hex') };
  } finally {
    signal?.removeEventListener('abort', abort);
    // Do not let a broken stream's cancel promise hold up failure retention.
    void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch {}
  }
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); }
  return value;
}
/** Unknown writes may only be reconciled by exact bytes, never replayed. */
async function immutableCreate(store, name, bytes) {
  try {
    const result = await store.create(name, bytes, 'application/json');
    if (typeof result?.created !== 'boolean') throw fail('RENDERER_RETENTION');
    return result;
  } catch (error) {
    if (error?.outcome !== 'unknown') throw error;
    const previous = await store.read(name, { maxBytes: name.endsWith('/raw_response.json') ? RAW_LIMIT : JSON_LIMIT });
    if (!previous?.equals(bytes)) throw fail('RENDERER_RETENTION');
    // Even exact own bytes do not prove that a lost claim ACK was exclusive.
    return { created: false, reconciled: true };
  }
}
async function retain(store, name, bytes) {
  const result = await immutableCreate(store, name, bytes);
  const saved = await store.read(name, { maxBytes: name.endsWith('/raw_response.json') ? RAW_LIMIT : JSON_LIMIT });
  if (!saved?.equals(bytes)) throw fail('RENDERER_RETENTION');
  return result;
}
function validateCompleteResponse(raw, response) {
  if (response.status !== 200) throw fail('RENDERER_RESPONSE_HTTP');
  if (!/^application\/json(?:\s*;[^\r\n]*)?$/i.test(response.headers?.get?.('content-type') ?? '')) throw fail('RENDERER_RESPONSE_INVALID');
  let value;
  try { value = decodeJson(raw, RAW_LIMIT); } catch { throw fail('RENDERER_RESPONSE_INVALID'); }
  if (!value || Array.isArray(value) || typeof value.audio !== 'string' || value.audio.length < 1 || value.outputs !== undefined ||
      !Array.isArray(value.artifacts) || !value.artifacts.length) throw fail('RENDERER_RESPONSE_INVALID');
  const { audio, ...metadata } = value;
  if (canonicalBytes(metadata).length > META_LIMIT) throw fail('RENDERER_METADATA_LIMIT');
  // PCM, receipt/model/settings, final sample and score validation remains
  // mandatory in the controller before this retained response can become ready.
}
export async function executeWorker({ config, store = createRendererBlobStore(config), signal,
  start = startEngine, fetchImpl = globalThis.fetch, env = process.env, now = () => performance.now(),
  budgetMs = config.hardMs - config.retentionMs, cancelPollMs = 2000 } = {}) {
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > 1725000 || !Number.isSafeInteger(cancelPollMs) || cancelPollMs < 1) throw fail('RENDERER_CONFIG');
  const control = new AbortController(), watch = new AbortController();
  const begin = now(), deadline = begin + budgetMs;
  let manifest, binding, names, engine, fileIntegrity, claimOwned = false, rawResponse, watcher, stopped = false;
  let code = 'RENDERER_COMPLETED', outcome = 'failed', exitCode = 1, supervisorSignal = null, deadlineReason = null;
  const progress = { claimed: false, filesVerified: false, engineLaunchAttempted: false, engineStarted: false, engineReady: false, inferencePosted: false, responseReceived: false, responseRetained: false };
  const abort = reason => { if (!control.signal.aborted) { code = reason; control.abort(fail(reason)); } };
  const external = () => {
    supervisorSignal = signal?.reason?.supervisorSignal ?? null;
    if (signal?.reason?.code === 'RENDERER_DEADLINE') { deadlineReason = signal.reason.deadlineReason ?? 'supervisor_soft_deadline'; abort('RENDERER_DEADLINE'); }
    else abort('RENDERER_TERMINATION_REQUESTED');
  };
  signal?.addEventListener('abort', external, { once: true }); if (signal?.aborted) external();
  const timer = setTimeout(() => { if (!control.signal.aborted) { deadlineReason = 'worker_soft_deadline'; abort('RENDERER_DEADLINE'); } }, budgetMs);
  async function stopEngine() { if (engine && !stopped) { stopped = true; await engine.stop(); } }
  async function checkCancel() {
    control.signal.throwIfAborted();
    const bytes = await store.read(`${names.dispatch}/cancel_requested.json`, { maxBytes: JSON_LIMIT });
    control.signal.throwIfAborted();
    if (!bytes) return;
    const record = decodeJson(bytes);
    if (record.schemaVersion !== 1 || record.protocol !== PROTOCOL || record.manifestSha256 !== config.manifestSha256 ||
        record.claimNonce !== manifest.claimNonce || hashJson(record.identity) !== hashJson(manifest.identity) ||
        record.providerRequestSha256 !== manifest.providerRequestSha256 || record.jobResourceId !== manifest.jobResourceId ||
        record.imageDigest !== manifest.imageDigest || record.runtimeCommit !== manifest.runtimeCommit) throw fail('RENDERER_CANCEL_INVALID');
    abort('RENDERER_CANCELLED'); control.signal.throwIfAborted();
  }
  try {
    control.signal.throwIfAborted();
    const manifestBytes = await store.read(config.manifestName, { maxBytes: JSON_LIMIT });
    control.signal.throwIfAborted();
    manifest = deepFreeze(validateManifest(manifestBytes, config));
    names = pathsFor(manifest.identity); binding = evidenceBinding(manifest, config.manifestSha256, config.executionName);
    const claimBytes = canonicalBytes({ ...binding, status: 'claimed', retryPermitted: false });
    const claimed = await immutableCreate(store, `${names.evidence}/worker_started.json`, claimBytes);
    if (!claimed.created) throw fail(claimed.reconciled ? 'RENDERER_CLAIM_UNKNOWN' : 'RENDERER_DUPLICATE_CLAIM');
    claimOwned = true; progress.claimed = true;
    if (!(await store.read(`${names.evidence}/worker_started.json`, { maxBytes: JSON_LIMIT }))?.equals(claimBytes)) throw fail('RENDERER_RETENTION');
    await checkCancel();
    watcher = (async () => {
      try {
        while (!watch.signal.aborted && !control.signal.aborted) {
          await delay(cancelPollMs, undefined, { signal: watch.signal });
          if (!watch.signal.aborted) await checkCancel();
        }
      } catch (error) { if (!watch.signal.aborted && !control.signal.aborted) abort(sanitized(error)); }
    })();
    control.signal.throwIfAborted();
    progress.engineLaunchAttempted = true;
    engine = await start({ manifest, config: { ...config, startupMs: Math.max(1, Math.min(config.startupMs, Math.floor(deadline - now()))) }, signal: control.signal, env, fetchImpl, onSpawn: () => { progress.engineStarted = true; },
      onVerified: proof => { fileIntegrity = proof; progress.filesVerified = true; } });
    progress.engineStarted = true; progress.engineReady = true;
    engine.exited.then(() => { if (!engine.expectedExit) abort('RENDERER_ENGINE_EXIT'); });
    control.signal.throwIfAborted();
    // Set before fetch: a lost response is still an attempted, potentially billed
    // inference. No branch repeats this POST or changes its complete body.
    progress.inferencePosted = true;
    const response = await abortable(fetchImpl(ORIGIN + REQUEST_PATH, { method: 'POST', redirect: 'error', signal: control.signal,
      headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' }, body: manifest.providerRequestBody }), control.signal);
    const raw = await boundedResponseBytes(response, { signal: control.signal, maxBytes: RAW_LIMIT });
    progress.responseReceived = true;
    await stopEngine();
    await retain(store, `${names.evidence}/raw_response.json`, raw.bytes);
    progress.responseRetained = true;
    rawResponse = { sha256: raw.sha256, bytes: raw.bytes.length, httpStatus: response.status,
      contentType: response.headers?.get?.('content-type') ?? '', complete: true };
    await engine.verifyFiles?.({ signal: control.signal });
    validateCompleteResponse(raw.bytes, response);
    await checkCancel();
    control.signal.throwIfAborted();
    outcome = 'succeeded';
  } catch (error) {
    if (!control.signal.aborted) code = sanitized(error);
    outcome = code === 'RENDERER_DEADLINE' ? 'deadline_exceeded' :
      ['RENDERER_CANCELLED','RENDERER_TERMINATION_REQUESTED'].includes(code) ? 'cancelled' : 'failed';
  } finally {
    watch.abort(); await watcher;
    try { await stopEngine(); } catch { code = 'RENDERER_CLEANUP'; outcome = 'failed'; }
    try { await store.drain?.(); } catch { code = 'RENDERER_RETENTION'; outcome = 'failed'; }
    // Reserve clock is independent of persistence. A signal arriving between
    // response validation and final evidence must never become a success.
    if (control.signal.aborted && outcome === 'succeeded') {
      outcome = code === 'RENDERER_DEADLINE' ? 'deadline_exceeded' :
        ['RENDERER_CANCELLED','RENDERER_TERMINATION_REQUESTED'].includes(code) ? 'cancelled' : 'failed';
    }
    clearTimeout(timer); signal?.removeEventListener('abort', external);
  }
  if (claimOwned) {
    const terminal = { ...binding, outcome, code, progress, supervisorSignal, deadlineReason, ...(fileIntegrity ? { fileIntegrity } : {}), ...(rawResponse ? { rawResponse } : {}), retryPermitted: false };
    try {
      await retain(store, `${names.evidence}/terminal.json`, canonicalBytes(terminal));
      exitCode = outcome === 'succeeded' ? 0 : 1;
    } catch { code = 'RENDERER_RETENTION'; exitCode = 1; }
  }
  if (binding) {
    const record = { ...binding, code, outcome, progress, supervisorSignal, deadlineReason, ...(fileIntegrity ? { fileIntegrity } : {}), claimOwned, exitCode, retryPermitted: false,
      inferenceOutcome: progress.inferencePosted && !progress.responseReceived ? 'unknown' : progress.responseReceived ? 'response_received' : 'not_posted' };
    try { await retain(store, `${names.evidence}/runtime_${hashBytes(config.executionName)}.json`, canonicalBytes(record)); }
    catch { code = 'RENDERER_RETENTION'; exitCode = 1; }
  }
  return { exitCode, code, outcome, progress: { ...progress }, claimOwned };
}
/** Linux clock-basis qualification is covered by the Python/Node integration test. */
export function supervisorBudget(env, nowNs = process.hrtime.bigint()) {
  const inheritedMs = integer(env, 'RENDERER_INTERNAL_BUDGET_MS', 0, 1, 1725000);
  const text = env.RENDERER_INTERNAL_SOFT_DEADLINE_NS;
  if (typeof text !== 'string' || !/^[1-9]\d{1,24}$/.test(text)) throw fail('RENDERER_SUPERVISOR_REQUIRED');
  const deadlineNs = BigInt(text), remaining = deadlineNs - nowNs;
  if (remaining > 1725000000000n) throw fail('RENDERER_SUPERVISOR_REQUIRED');
  return { deadlineNs, expired: remaining <= 0n, budgetMs: Math.min(inheritedMs, Math.max(1, Number(remaining / 1000000n))) };
}
async function main() {
  process.umask(0o077);
  if (process.argv.length !== 3 || process.argv[2] !== '--supervised' || process.platform !== 'linux') throw fail('RENDERER_SUPERVISOR_REQUIRED');
  const config = readWorkerConfig(process.env);
  const { deadlineNs, expired, budgetMs } = supervisorBudget(process.env);
  const controller = new AbortController();
  const abort = supervisorSignal => {
    const deadline = process.hrtime.bigint() >= deadlineNs;
    controller.abort(Object.assign(fail(deadline ? 'RENDERER_DEADLINE' : 'RENDERER_TERMINATION_REQUESTED'),
      { supervisorSignal, ...(deadline ? { deadlineReason: 'supervisor_soft_deadline' } : {}) }));
  };
  const term = () => abort('SIGTERM'), interrupt = () => abort('SIGINT');
  process.once('SIGTERM', term); process.once('SIGINT', interrupt);
  if (expired) controller.abort(Object.assign(fail('RENDERER_DEADLINE'), { deadlineReason: 'supervisor_soft_deadline' }));
  try { return (await executeWorker({ config, signal: controller.signal, budgetMs })).exitCode; }
  finally { process.removeListener('SIGTERM', term); process.removeListener('SIGINT', interrupt); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(); } catch { process.exitCode = 1; }
}
