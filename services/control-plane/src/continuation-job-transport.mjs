import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createSharedGpuExecutionSlot } from './shared-gpu-execution-slot.mjs';
import path from 'node:path';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { prepareContinuationInput } from './continuation-native-adapter.mjs';
import { assertContinuationQualification, continuationRuntimeQualified } from './continuation-worker-config.mjs';
import { CONTINUATION_ENGINE, CONTINUATION_LIMITS, continuationHash } from './continuation-contract.mjs';

const apiVersion = '2025-07-01', armOrigin = 'https://management.azure.com';
const terminal = new Set(['Succeeded', 'Failed', 'Stopped']);
const inputFiles = ['request.json', 'source-conversion.json', 'conditioning-evidence.json', 'input/selected.wav', 'input/conditioning.abc'];
const inputLimit = name => name === 'input/selected.wav' ? CONTINUATION_LIMITS.maxSourceBytes : 1024 * 1024;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export const continuationBlobPaths = id => {
  id = requireUuid(id, 'jobId');
  return { request: `continuation-jobs/v1/requests/${id}/`, output: `continuation-jobs/v1/outputs/${id}/` };
};
function relativeFile(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || value.includes('\\') || path.isAbsolute(value) || value.split('/').some(x => !x || x === '..' || x === '.')) throw new Error('Invalid continuation artifact path.');
  return value;
}
export function createContinuationTransferStore(container) {
  function checked(name) { if (!/^continuation-jobs\/v1\/(requests|outputs)\/[a-f0-9-]{36}\//.test(name)) throw new Error('Invalid continuation transport namespace.'); relativeFile(name); return container.getBlockBlobClient(name); }
  async function read(name, maxBytes = CONTINUATION_LIMITS.maxArtifactBytes) {
    let response; try { response = await checked(name).download(0, maxBytes + 1); } catch (e) { if (e.statusCode === 404 && e.code === 'BlobNotFound') return null; throw e; }
    const chunks = []; let n = 0;
    try { if (!response.readableStreamBody) throw new Error('Incomplete continuation Blob response.'); for await (const chunk of response.readableStreamBody) { n += chunk.length; if (n > maxBytes) throw new Error('Continuation transport object exceeds its bound.'); chunks.push(chunk); } if (response.contentLength !== undefined && n !== response.contentLength) throw new Error('Incomplete continuation Blob body.'); return Buffer.concat(chunks); } finally { response.readableStreamBody?.destroy?.(); }
  }
  async function create(name, bytes) {
    if (!name.startsWith('continuation-jobs/v1/requests/')) throw new Error('Control dispatch cannot write GPU output evidence.');
    if (!Buffer.isBuffer(bytes) || bytes.length > (name.endsWith('/input/selected.wav') ? CONTINUATION_LIMITS.maxSourceBytes : 1024 * 1024)) throw new Error('Invalid continuation upload size.');
    try { await checked(name).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: name.endsWith('.wav') ? 'audio/wav' : 'application/json' } }); return true; }
    catch (e) { if (!(e.statusCode === 409 && e.code === 'BlobAlreadyExists') && !(e.statusCode === 412 && e.code === 'ConditionNotMet')) throw e; }
    const existing = await read(name, bytes.length); if (!existing?.equals(bytes)) throw new Error('Immutable continuation dispatch object conflicts.'); return false;
  }
  return { read, create };
}
function normalizeTemplate(value) {
  const copy = structuredClone(value);
  if (copy.initContainers?.length || copy.volumes?.length || !Array.isArray(copy.containers) || copy.containers.length !== 1) throw new Error('Continuation job must have exactly one reviewed container and no extra mounts.');
  delete copy.initContainers; delete copy.volumes;
  const c = copy.containers[0]; delete c.imageType;
  if (c.resources?.ephemeralStorage === '') delete c.resources.ephemeralStorage;
  if (!c.args?.length) delete c.args;
  c.env = [...(c.env ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return copy;
}
export function createContinuationJobTransport(config, { store, slotStore, credential, fetchImpl = fetch, sleep = wait, prepare = prepareContinuationInput, sourceDependencies }) {
  assertContinuationQualification(config);
  const resource = config.jobResourceId;
  if (!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i.test(resource ?? '') || !/^sha256:[a-f0-9]{64}$/.test(config.imageDigest ?? '')) throw new Error('An explicitly qualified, pinned existing continuation job is required.');
  const template = normalizeTemplate(config.jobTemplate), container = template.containers[0];
  if (!container.image?.endsWith(`@${config.imageDigest}`) || !Array.isArray(container.command) || !container.command.length || container.env.some(e => e.name.startsWith('CONTINUATION_REQUEST_') || e.name === 'CONTINUATION_OUTPUT_PREFIX')) throw new Error('Continuation execution template is not fixed or has reserved dispatch variables.');
  // Reuse the reviewed existing GPU job without changing its persistent
  // reconstruction image/command. ARM /start accepts an execution-only template.
  // Only image, command, args and environment may differ; allocation/mounts and
  // the container identity stay exactly those of the reviewed persistent job.
  const baseTemplate = normalizeTemplate(config.baseJobTemplate ?? config.jobTemplate);
  if (config.baseJobTemplate) {
    const base = baseTemplate.containers[0], shape = structuredClone(template);
    if (!/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(base.image ?? '') || !Array.isArray(base.command) || !base.command.length) throw new Error('Continuation base job requires an immutable reviewed image and explicit command.');
    for (const key of ['image', 'command', 'args', 'env']) {
      if (Object.hasOwn(base, key)) shape.containers[0][key] = base[key];
      else delete shape.containers[0][key];
    }
    if (stableJson(shape) !== stableJson(baseTemplate)) throw new Error('Continuation execution override cannot change the existing job allocation, container identity or mounts.');
  }
  async function arm(method, target, body) {
    const url = new URL(target, armOrigin), pathname = url.pathname;
    if (url.origin !== armOrigin || url.username || url.password || url.hash || (pathname !== resource && pathname !== `${resource}/start` && !(method === 'GET' && pathname === `${resource}/executions`) && !pathname.startsWith(`${resource}/executions/`))) throw new Error('ARM target escapes the configured continuation job.');
    if ([...url.searchParams.keys()].some(key => !['api-version', '$skiptoken'].includes(key.toLowerCase())) || (url.searchParams.has('api-version') && url.searchParams.get('api-version') !== apiVersion)) throw new Error('Unreviewed ARM pagination query.');
    url.searchParams.set('api-version', apiVersion);
    const signal = AbortSignal.timeout(30000), token = await credential.getToken(`${armOrigin}/.default`, { abortSignal: signal });
    if (!token?.token) throw new Error('No existing ARM identity is available.');
    const response = await fetchImpl(url.href, { method, headers: { authorization: `Bearer ${token.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal });
    if (!response.ok || (response.url && new URL(response.url).origin !== armOrigin)) throw new Error('Continuation ARM outcome is unverified.');
    const chunks = []; let size = 0;
    if (response.body) for await (const chunk of response.body) { size += chunk.length; if (size > 1024 * 1024) throw new Error('Continuation ARM response exceeds its bound.'); chunks.push(Buffer.from(chunk)); }
    const text = Buffer.concat(chunks).toString('utf8'); return text ? JSON.parse(text) : null;
  }
  const executionSlot = createSharedGpuExecutionSlot({ store: slotStore, jobResourceId: resource, arm, normalizeTemplate });
  async function qualify() {
    const current = await arm('GET', resource), c = current?.properties?.configuration;
    if (current?.id?.toLowerCase() !== resource.toLowerCase() || stableJson(normalizeTemplate(current.properties.template)) !== stableJson(baseTemplate) || c.triggerType !== 'Manual' || c.replicaRetryLimit !== 0 || c.manualTriggerConfig?.parallelism !== 1 || c.manualTriggerConfig?.replicaCompletionCount !== 1 || !Number.isInteger(c.replicaTimeout) || c.replicaTimeout < 60 || c.replicaTimeout > CONTINUATION_LIMITS.executionTimeoutMs / 1000) throw new Error('Deployed continuation job differs from its reviewed image, command or single-attempt bounds.');
    return { backend: 'cuda', device: config.device, protocol: config.protocol, enginePin: config.enginePin, imageDigest: config.imageDigest,
      engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, qualification: structuredClone(config.qualification), qualified: continuationRuntimeQualified(config),
      artifactReviewed: config.artifactReviewed === true, executionMode: config.executionMode ?? 'runtime_qualified' };
  }
  async function execute(job, options) {
    const locations = continuationBlobPaths(job.id), requestName = `${locations.request}request.json`;
    let armed = await store.read(`${locations.request}dispatch-armed.json`, 16384);
    const suppressed = await store.read(`${locations.request}dispatch-suppressed.json`, 16384);
    if (suppressed) {
      const proof = JSON.parse(suppressed), intent = armed && JSON.parse(armed);
      if (proof.jobId !== job.id || !intent || proof.requestSha256 !== intent.requestSha256) throw new Error('Saved GPU suppression does not match its dispatch intent.');
      if (proof.slotToken) await executionSlot.suppress({ token: requireUuid(proof.slotToken, 'slotToken') });
    }
    const reservedSuppressed = job.recoveryOnly && await executionSlot.suppressReserved({ lane: 'continuation', jobId: job.id });
    const savedIntent = armed && JSON.parse(armed);
    const retainedSuppression = job.recoveryOnly && savedIntent?.slotToken && await executionSlot.wasSuppressed({ lane: 'continuation', jobId: job.id, requestSha256: savedIntent.requestSha256, token: savedIntent.slotToken });
    if (suppressed || reservedSuppressed || retainedSuppression || (job.recoveryOnly && !armed)) { const error = new Error('This job was interrupted before GPU dispatch. No inference was started.'); error.executionStopped = true; throw error; }
    let dispatch;
    if (armed) {
      dispatch = JSON.parse(armed);
      if (dispatch.jobId !== job.id || dispatch.imageDigest !== config.imageDigest || dispatch.engineSha256 !== config.engineSha256 || dispatch.runnerSha256 !== config.runnerSha256) throw new Error('Saved GPU dispatch pins differ from the current runtime. Restore its reviewed runtime to recover this job.');
    }
    let prepared, ack;
    if (job.recoveryOnly) {
      const bytes = await store.read(requestName, 1024 * 1024); if (!bytes) throw new Error('Recovery request is not yet available; no new dispatch was attempted.');
      const request = JSON.parse(bytes), workDir = path.join(config.workRoot, job.id);
      await mkdir(path.join(workDir, 'input'), { recursive: true, mode: 0o700 });
      for (const name of inputFiles) { const retained = await store.read(`${locations.request}${name}`, inputLimit(name)); if (!retained) throw new Error('Retained continuation preparation is incomplete.'); await writeFile(path.join(workDir, name), retained, { mode: 0o600 }); }
      prepared = { workDir, request, requestSha256: sha256Hex(bytes), runtime: config };
    } else {
      try {
        prepared = await prepare(job, options, config, sourceDependencies);
        for (const name of inputFiles) {
          const bytes = await readFile(path.join(prepared.workDir, name));
          if (bytes.length > inputLimit(name)) throw new Error('Prepared continuation input exceeds its reviewed worker bound.');
          await store.create(`${locations.request}${name}`, bytes);
        }
      } catch (error) { if (!armed) error.executionStopped = true; throw error; }
    }
    if (dispatch && dispatch.requestSha256 !== prepared.requestSha256) throw new Error('Saved dispatch request hash changed.');
    const savedAck = await store.read(`${locations.request}dispatch-ack.json`, 16384); if (savedAck) ack = JSON.parse(savedAck);
    const executionTemplate = structuredClone(template);
    executionTemplate.containers[0].env.push({ name: 'CONTINUATION_REQUEST_BLOB', value: requestName }, { name: 'CONTINUATION_REQUEST_SHA256', value: prepared.requestSha256 }, { name: 'CONTINUATION_OUTPUT_PREFIX', value: locations.output });
    if (!armed && !job.recoveryOnly && !options.signal.aborted) {
      try { await qualify(); options.signal.throwIfAborted(); } catch (error) { error.executionStopped = true; throw error; }
      let slotTicket;
      try {
        while (!(slotTicket = await executionSlot.claim({ lane: 'continuation', jobId: job.id, requestSha256: prepared.requestSha256, executionTemplate }))) {
          options.signal.throwIfAborted(); await sleep(config.pollMs ?? 5000);
        }
        options.signal.throwIfAborted();
      } catch (error) { if (slotTicket) await executionSlot.suppress(slotTicket); error.executionStopped = error.reservationUncertain !== true; throw error; }
      const first = await store.create(`${locations.request}dispatch-armed.json`, Buffer.from(JSON.stringify({ jobId: job.id, requestSha256: prepared.requestSha256, imageDigest: config.imageDigest, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, slotToken: slotTicket.token })));
      armed = true;
      if (first) {
        try {
          if (!await executionSlot.armStart(slotTicket)) throw new Error('Shared GPU dispatch reservation was fenced before start.');
          if (typeof options.beforeDispatch !== 'function') throw new Error('A fresh durable dispatch fence is required.');
          await options.onStage('continuing'); await options.beforeDispatch(); options.signal.throwIfAborted();
        } catch (error) {
          try { await store.create(`${locations.request}dispatch-suppressed.json`, Buffer.from(JSON.stringify({ jobId: job.id, requestSha256: prepared.requestSha256, slotToken: slotTicket.token, reason: 'dispatch_fence_or_cancellation' }))); }
          finally { await executionSlot.suppress(slotTicket); }
          error.executionStopped = true; throw error;
        }
        // A timeout here must never produce another POST /start.
        try { const response = await arm('POST', `${resource}/start`, executionTemplate); if (!response?.id?.startsWith(`${resource}/executions/`) || !/^[A-Za-z0-9_.()-]+$/.test(response.name ?? '') || response.id !== `${resource}/executions/${response.name}`) throw new Error('Invalid continuation execution identity.'); ack = { id: response.id, name: response.name, requestSha256: prepared.requestSha256 }; await store.create(`${locations.request}dispatch-ack.json`, Buffer.from(JSON.stringify(ack))); await executionSlot.acknowledge(slotTicket, ack); }
        catch { /* Read immutable GPU evidence before deciding; never retry start. */ }
      } else await executionSlot.suppress(slotTicket);
    }
    if (!ack && armed && !await store.read(`${locations.output}result.json`, 1024 * 1024)) {
      // A start response may have been lost. Bind a read-only execution lookup
      // to the complete pinned template plus exact request hash, never its name alone.
      const matches = []; let next = `${resource}/executions`, pages = 0;
      while (next) {
        if (++pages > 20) throw new Error('Execution history exceeds the bounded lookup. Manual recovery is required; no dispatch was repeated.');
        const page = await arm('GET', next); if (!Array.isArray(page?.value)) throw new Error('Incomplete execution history response.');
        for (const execution of page.value) { try { if (stableJson(normalizeTemplate(execution.properties?.template)) === stableJson(normalizeTemplate(executionTemplate))) matches.push(execution); } catch {} }
        if (matches.length > 1) throw new Error('Multiple executions match this request; manual reconciliation is required.');
        next = page.nextLink ?? null;
        if (next && new URL(next, armOrigin).pathname !== `${resource}/executions`) throw new Error('Execution history pagination escaped the configured job.');
      }
      if (matches.length > 1) throw new Error('Multiple executions match this request; manual reconciliation is required.');
      if (matches.length === 1) { const found = matches[0]; if (found.id !== `${resource}/executions/${found.name}` || !/^[A-Za-z0-9_.()-]+$/.test(found.name ?? '')) throw new Error('Invalid recovered execution identity.'); ack = { id: found.id, name: found.name, requestSha256: prepared.requestSha256 }; await store.create(`${locations.request}dispatch-ack.json`, Buffer.from(JSON.stringify(ack))); }
    }
    if (ack && (ack.requestSha256 !== prepared.requestSha256 || ack.id !== `${resource}/executions/${ack.name}` || !/^[A-Za-z0-9_.()-]+$/.test(ack.name))) throw new Error('Continuation execution acknowledgement changed.');
    let stopped = false, terminalReceipt = null;
    for (;;) {
      const receiptBytes = terminalReceipt ?? await store.read(`${locations.output}result.json`, 1024 * 1024);
      if (receiptBytes) {
        const receipt = JSON.parse(receiptBytes);
        if (receipt.jobId !== job.id || receipt.requestSha256 !== prepared.requestSha256) throw new Error('GPU result does not match the prepared request.');
        if (receipt.status !== 'completed') { const e = new Error(`GPU continuation ${receipt.status}.`); e.executionStopped = ['failed', 'cancelled'].includes(receipt.status); throw e; }
        const descriptors = Object.values(receipt.artifacts ?? {});
        if (!receipt.artifacts?.full || !receipt.artifacts?.suffix || descriptors.length > 16 || descriptors.length < 2) throw new Error('GPU full/suffix artifact manifest exceeds its bound or is incomplete.');
        const artifactPaths = new Set();
        for (const descriptor of descriptors) {
          const relative = relativeFile(descriptor?.path);
          if (artifactPaths.has(relative) || !Number.isSafeInteger(descriptor.byteCount) || descriptor.byteCount < 1 || descriptor.byteCount > CONTINUATION_LIMITS.maxArtifactBytes || !/^[a-f0-9]{64}$/.test(descriptor.sha256 ?? '')) throw new Error('Invalid or conflicting GPU artifact identity.');
          artifactPaths.add(relative);
          if (!/^(output|logs)\//.test(relative)) throw new Error('GPU output cannot replace the prepared input or request.');
          const bytes = await store.read(`${locations.output}${relative}`);
          if (!bytes || bytes.length !== descriptor.byteCount || sha256Hex(bytes) !== descriptor.sha256) throw new Error('GPU result artifact is missing or corrupt.');
          const destination = path.join(prepared.workDir, relative); await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 }); await writeFile(destination, bytes, { mode: 0o600 });
        }
        const stages = receipt.runtime?.stages;
        if (!Array.isArray(stages) || stages.length !== 1 || stages[0]?.stage !== 'continue' || stages[0].exitCode !== 0) throw new Error('Missing successful native continuation stage evidence.');
        for (const stage of stages) {
          const logPath = relativeFile(stage.logPath);
          if (!logPath.startsWith('logs/') || !/^[a-f0-9]{64}$/.test(stage.logSha256 ?? '')) throw new Error('Missing GPU stage log identity.');
          const bytes = await store.read(`${locations.output}${logPath}`, 1024 * 1024);
          if (!bytes || sha256Hex(bytes) !== stage.logSha256) throw new Error('GPU stage log hash changed.');
          await mkdir(path.dirname(path.join(prepared.workDir, logPath)), { recursive: true, mode: 0o700 });
          await writeFile(path.join(prepared.workDir, logPath), bytes, { mode: 0o600 });
        }
        await writeFile(path.join(prepared.workDir, 'result.json'), receiptBytes, { mode: 0o600 });
        await options.onStage('persist'); return prepared;
      }
      if (ack) {
        const execution = await arm('GET', ack.id);
        if (execution?.id !== ack.id) throw new Error('GPU execution identity changed.');
        if (terminal.has(execution.properties?.status)) {
          // The worker may publish result.json between our first Blob read and
          // this terminal ARM observation. Re-read after exact execution proof
          // and run the unchanged verifier over those bytes before failing.
          // A read error stays uncertain/recovery-only; it cannot authorize start.
          terminalReceipt = await store.read(`${locations.output}result.json`, 1024 * 1024);
          if (terminalReceipt) continue;
          const error = new Error('GPU execution ended without a complete verified result receipt.');
          error.code = 'continuation_terminal_receipt_missing'; error.executionStopped = true; throw error;
        }
        if (options.signal.aborted && !stopped && ['continuation_cancel_requested', 'continuation_execution_deadline'].includes(options.signal.reason?.code)) {
          if (typeof options.beforeStop !== 'function') throw new Error('A fresh durable stop fence is required.');
          await options.beforeStop();
          const first = await store.create(`${locations.request}stop-armed.json`, Buffer.from(JSON.stringify({ executionId: ack.id })));
          stopped = true; if (first) await arm('POST', `${ack.id}/stop`);
          // Stop acknowledgement is not terminal proof. Read exact execution again.
          await sleep(1000); continue;
        }
      }
      if (options.signal.aborted || job.recoveryOnly) { const error = new Error('GPU outcome remains unverified. Saved job evidence will be reconciled without repeating inference.'); if (!armed) error.executionStopped = true; throw error; }
      await sleep(config.pollMs ?? 5000);
    }
  }
  /** Deliberately read-only recovery transport. No execution-slot operation,
   * preparation, start, stop, acknowledgement write or native fallback exists
   * in this path. Metadata polling never downloads the audio artifacts. */
  async function inspectSavedResult(job) {
    if (job.enginePin !== continuationHash(CONTINUATION_ENGINE)) throw new Error('Historical continuation evidence cannot be recovered under this engine.');
    const locations = continuationBlobPaths(job.id), requestName = `${locations.request}request.json`;
    const [armedBytes, suppressed, requestBytes, receiptBytes, ackBytes] = await Promise.all([
      store.read(`${locations.request}dispatch-armed.json`, 16384), store.read(`${locations.request}dispatch-suppressed.json`, 16384),
      store.read(requestName, 1024 * 1024), store.read(`${locations.output}result.json`, 1024 * 1024),
      store.read(`${locations.request}dispatch-ack.json`, 16384)
    ]);
    if (!armedBytes || suppressed || !requestBytes || !receiptBytes) throw new Error('A complete, unsuppressed saved continuation result is required. No inference will be started.');
    const dispatch = JSON.parse(armedBytes), request = JSON.parse(requestBytes), receipt = JSON.parse(receiptBytes), requestSha256 = sha256Hex(requestBytes);
    if (dispatch.jobId !== job.id || dispatch.requestSha256 !== requestSha256 || dispatch.imageDigest !== config.imageDigest
      || dispatch.engineSha256 !== config.engineSha256 || dispatch.runnerSha256 !== config.runnerSha256) throw new Error('Saved continuation dispatch identities differ from the matching reviewed runtime.');
    if (request.jobId !== job.id || receipt.jobId !== job.id || receipt.requestSha256 !== requestSha256 || receipt.status !== 'completed'
      || stableJson(receipt.request) !== stableJson(request)) throw new Error('Saved continuation request and completed result do not match.');
    const executionTemplate = structuredClone(template);
    executionTemplate.containers[0].env.push({ name: 'CONTINUATION_REQUEST_BLOB', value: requestName }, { name: 'CONTINUATION_REQUEST_SHA256', value: requestSha256 }, { name: 'CONTINUATION_OUTPUT_PREFIX', value: locations.output });
    let ack = ackBytes ? JSON.parse(ackBytes) : null;
    if (!ack) {
      const matches = []; let next = `${resource}/executions`, pages = 0;
      while (next) {
        if (++pages > 20) throw new Error('Saved execution lookup exceeds its bound. No recovery or dispatch was admitted.');
        const page = await arm('GET', next);
        if (!Array.isArray(page?.value)) throw new Error('Incomplete saved execution history.');
        for (const execution of page.value) {
          try { if (stableJson(normalizeTemplate(execution.properties?.template)) === stableJson(normalizeTemplate(executionTemplate))) matches.push(execution); } catch {}
        }
        if (matches.length > 1) throw new Error('Saved continuation execution is ambiguous.');
        next = page.nextLink ?? null;
        if (next && new URL(next, armOrigin).pathname !== `${resource}/executions`) throw new Error('Saved execution lookup escaped the configured job.');
      }
      if (matches.length !== 1) throw new Error('One exact completed continuation execution is required.');
      ack = { id: matches[0].id, name: matches[0].name, requestSha256 };
    }
    if (ack.requestSha256 !== requestSha256 || !/^[A-Za-z0-9_.()-]+$/.test(ack.name ?? '') || ack.id !== `${resource}/executions/${ack.name}`) throw new Error('Saved continuation execution acknowledgement changed.');
    const execution = await arm('GET', ack.id);
    if (execution?.id !== ack.id || execution.properties?.status !== 'Succeeded'
      || stableJson(normalizeTemplate(execution.properties?.template)) !== stableJson(normalizeTemplate(executionTemplate))) throw new Error('The exact saved native execution is not proven successfully stopped.');
    const failure = job.revalidation?.originalFailure ?? job;
    const failureSha256 = continuationHash({ status: failure.status, stage: failure.stage, error: failure.error, updatedAt: failure.updatedAt });
    const proof = { version: 1, failureSha256, mode: 'saved_result_only', jobId: job.id, requestHash: job.requestHash, conditioningSha256: job.conditioningSha256,
      enginePin: job.enginePin, requestSha256, resultSha256: sha256Hex(receiptBytes), dispatchSha256: sha256Hex(armedBytes),
      imageDigest: config.imageDigest, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256,
      executionId: ack.id, executionTemplateSha256: sha256Hex(Buffer.from(stableJson(normalizeTemplate(execution.properties.template)))),
      executionStatus: 'Succeeded' };
    return { proof, proofSha256: continuationHash(proof), request, requestBytes, receipt, receiptBytes, locations };
  }
  async function loadSavedResult(job, expectedProofSha256) {
    const evidence = await inspectSavedResult(job);
    if (evidence.proofSha256 !== expectedProofSha256) throw new Error('The saved continuation result identity changed before revalidation.');
    const { request, requestBytes, receipt, receiptBytes, locations } = evidence;
    // Isolated directories prevent concurrent read-only checks from replacing
    // one another's local evidence before the full verifier consumes it.
    await mkdir(config.workRoot, { recursive: true, mode: 0o700 });
    const workDir = await (await import('node:fs/promises')).mkdtemp(path.join(config.workRoot, `revalidate-${job.id}-`));
    try {
      for (const name of inputFiles) {
        const bytes = name === 'request.json' ? requestBytes : await store.read(`${locations.request}${name}`, inputLimit(name));
        if (!bytes) throw new Error('Saved continuation preparation is incomplete.');
        const destination = path.join(workDir, name); await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 }); await writeFile(destination, bytes, { mode: 0o600 });
      }
      const descriptors = Object.values(receipt.artifacts ?? {}), seen = new Set();
      if (descriptors.length < 2 || descriptors.length > 16 || !receipt.artifacts?.full || !receipt.artifacts?.suffix) throw new Error('Saved continuation artifact set is incomplete.');
      for (const descriptor of descriptors) {
        const relative = relativeFile(descriptor?.path);
        if (!/^(output|logs)\//.test(relative) || seen.has(relative) || !Number.isSafeInteger(descriptor.byteCount) || descriptor.byteCount < 1
          || descriptor.byteCount > CONTINUATION_LIMITS.maxArtifactBytes || !/^[a-f0-9]{64}$/.test(descriptor.sha256 ?? '')) throw new Error('Invalid saved continuation artifact identity.');
        seen.add(relative);
        const bytes = await store.read(`${locations.output}${relative}`, descriptor.byteCount);
        if (!bytes || bytes.length !== descriptor.byteCount || sha256Hex(bytes) !== descriptor.sha256) throw new Error('Saved continuation artifact is missing or changed.');
        const destination = path.join(workDir, relative); await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 }); await writeFile(destination, bytes, { mode: 0o600 });
      }
      await writeFile(path.join(workDir, 'result.json'), receiptBytes, { mode: 0o600 });
      return { workDir, request, requestSha256: evidence.proof.requestSha256, runtime: config, savedResultProof: evidence.proof,
        savedResultProofSha256: evidence.proofSha256, cleanup: () => import('node:fs/promises').then(fs => fs.rm(workDir, { recursive: true, force: true })) };
    } catch (error) { await (await import('node:fs/promises')).rm(workDir, { recursive: true, force: true }); throw error; }
  }
  return { qualify, execute, inspectSavedResult, loadSavedResult, reconcileGpuSlot: executionSlot.reconcile };
}
