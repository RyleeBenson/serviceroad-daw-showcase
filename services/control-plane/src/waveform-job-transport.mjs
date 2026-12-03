import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createSharedGpuExecutionSlot, sharedGpuSlotPath } from './shared-gpu-execution-slot.mjs';
import path from 'node:path';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { prepareWaveformInput } from './waveform-native-adapter.mjs';
import { WAVEFORM_LIMITS } from './waveform-contract.mjs';

const apiVersion = '2025-07-01', armOrigin = 'https://management.azure.com';
const terminal = new Set(['Succeeded', 'Failed', 'Stopped']);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export const waveformBlobPaths = id => {
  id = requireUuid(id, 'jobId');
  return { request: `waveform-jobs/v1/requests/${id}/`, output: `waveform-jobs/v1/outputs/${id}/` };
};
function relativeFile(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || value.includes('\\') || path.isAbsolute(value) || value.split('/').some(x => !x || x === '..' || x === '.')) throw new Error('Invalid waveform artifact path.');
  return value;
}
export function createWaveformTransferStore(container) {
  function checked(name) { if (!/^waveform-jobs\/v1\/(requests|outputs)\/[a-f0-9-]{36}\//.test(name)) throw new Error('Invalid waveform transport namespace.'); relativeFile(name); return container.getBlockBlobClient(name); }
  async function read(name, maxBytes = 32 * 1024 * 1024) {
    let response; try { response = await checked(name).download(0, maxBytes + 1); } catch (e) { if (e.statusCode === 404 && e.code === 'BlobNotFound') return null; throw e; }
    const chunks = []; let n = 0;
    try { if (!response.readableStreamBody) throw new Error('Incomplete waveform Blob response.'); for await (const chunk of response.readableStreamBody) { n += chunk.length; if (n > maxBytes) throw new Error('Waveform transport object exceeds its bound.'); chunks.push(chunk); } if (response.contentLength !== undefined && n !== response.contentLength) throw new Error('Incomplete waveform Blob body.'); return Buffer.concat(chunks); } finally { response.readableStreamBody?.destroy?.(); }
  }
  async function create(name, bytes) {
    if (!name.startsWith('waveform-jobs/v1/requests/')) throw new Error('Control dispatch cannot write GPU output evidence.');
    if (!Buffer.isBuffer(bytes) || bytes.length > 32 * 1024 * 1024) throw new Error('Invalid waveform upload size.');
    try { await checked(name).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: name.endsWith('.wav') ? 'audio/wav' : 'application/json' } }); return true; }
    catch (e) { if (!(e.statusCode === 409 && e.code === 'BlobAlreadyExists') && !(e.statusCode === 412 && e.code === 'ConditionNotMet')) throw e; }
    const existing = await read(name); if (!existing?.equals(bytes)) throw new Error('Immutable waveform dispatch object conflicts.'); return false;
  }
  return { read, create };
}
function normalizeTemplate(value) {
  const copy = structuredClone(value);
  if (copy.initContainers?.length || copy.volumes?.length || !Array.isArray(copy.containers) || copy.containers.length !== 1) throw new Error('Waveform job must have exactly one reviewed container and no extra mounts.');
  delete copy.initContainers; delete copy.volumes;
  const c = copy.containers[0]; delete c.imageType;
  if (c.resources?.ephemeralStorage === '') delete c.resources.ephemeralStorage;
  if (!c.args?.length) delete c.args;
  c.env = [...(c.env ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return copy;
}
export function createWaveformJobTransport(config, { store, slotStore, credential, fetchImpl = fetch, sleep = wait, prepare = prepareWaveformInput, sourceDependencies, financialBudget }) {
  const resource = config.jobResourceId;
  if (!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i.test(resource ?? '') || !/^sha256:[a-f0-9]{64}$/.test(config.imageDigest ?? '') || config.qualified !== true) throw new Error('An explicitly qualified, pinned existing waveform job is required.');
  const template = normalizeTemplate(config.jobTemplate), container = template.containers[0];
  if (!container.image?.endsWith(`@${config.imageDigest}`) || !Array.isArray(container.command) || !container.command.length || container.env.some(e => e.name.startsWith('WAVEFORM_REQUEST_') || e.name === 'WAVEFORM_OUTPUT_PREFIX')) throw new Error('Waveform execution template is not fixed or has reserved dispatch variables.');
  async function arm(method, target, body) {
    const url = new URL(target, armOrigin), pathname = url.pathname;
    if (url.origin !== armOrigin || url.username || url.password || url.hash || (pathname !== resource && pathname !== `${resource}/start` && !(method === 'GET' && pathname === `${resource}/executions`) && !pathname.startsWith(`${resource}/executions/`))) throw new Error('ARM target escapes the configured waveform job.');
    if ([...url.searchParams.keys()].some(key => !['api-version', '$skiptoken'].includes(key.toLowerCase())) || (url.searchParams.has('api-version') && url.searchParams.get('api-version') !== apiVersion)) throw new Error('Unreviewed ARM pagination query.');
    url.searchParams.set('api-version', apiVersion);
    const signal = AbortSignal.timeout(30000), token = await credential.getToken(`${armOrigin}/.default`, { abortSignal: signal });
    if (!token?.token) throw new Error('No existing ARM identity is available.');
    const response = await fetchImpl(url.href, { method, headers: { authorization: `Bearer ${token.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal });
    if (!response.ok || (response.url && new URL(response.url).origin !== armOrigin)) throw new Error('Waveform ARM outcome is unverified.');
    const chunks = []; let size = 0;
    if (response.body) for await (const chunk of response.body) { size += chunk.length; if (size > 1024 * 1024) throw new Error('Waveform ARM response exceeds its bound.'); chunks.push(Buffer.from(chunk)); }
    const text = Buffer.concat(chunks).toString('utf8'); return text ? JSON.parse(text) : null;
  }
  const executionSlot = createSharedGpuExecutionSlot({ store: slotStore, jobResourceId: resource, arm, normalizeTemplate });
  async function qualify() {
    const current = await arm('GET', resource), c = current?.properties?.configuration;
    if (current?.id?.toLowerCase() !== resource.toLowerCase() || stableJson(normalizeTemplate(current.properties.template)) !== stableJson(template) || c.triggerType !== 'Manual' || c.replicaRetryLimit !== 0 || c.manualTriggerConfig?.parallelism !== 1 || c.manualTriggerConfig?.replicaCompletionCount !== 1 || !Number.isInteger(c.replicaTimeout) || c.replicaTimeout < 60 || c.replicaTimeout > WAVEFORM_LIMITS.executionTimeoutMs / 1000) throw new Error('Deployed waveform job differs from its reviewed image, command or single-attempt bounds.');
    return { backend: 'cuda', imageDigest: config.imageDigest, qualified: true, hardJobTimeoutSeconds: c.replicaTimeout, jobTemplateSha256: sha256Hex(stableJson(template)) };
  }
  async function execute(job, options) {
    if (!job.recoveryOnly) {
      try {
        if (typeof financialBudget?.assertBound !== 'function') throw Object.assign(new Error('A server-owned reconstruction integrity guard is required before new inference.'), { code: 'waveform_integrity_unavailable' });
        financialBudget.assertBound(job);
      } catch (error) { error.executionStopped = true; throw error; }
    }
    const locations = waveformBlobPaths(job.id), requestName = `${locations.request}request.json`;
    let armed = await store.read(`${locations.request}dispatch-armed.json`, 16384);
    const suppressed = await store.read(`${locations.request}dispatch-suppressed.json`, 16384);
    if (suppressed) {
      const proof = JSON.parse(suppressed), intent = armed && JSON.parse(armed);
      if (proof.jobId !== job.id || !intent || proof.requestSha256 !== intent.requestSha256) throw new Error('Saved GPU suppression does not match its dispatch intent.');
      if (proof.slotToken) await executionSlot.suppress({ token: requireUuid(proof.slotToken, 'slotToken') });
    }
    const reservedSuppressed = job.recoveryOnly && await executionSlot.suppressReserved({ lane: 'waveform', jobId: job.id });
    const savedIntent = armed && JSON.parse(armed);
    const retainedSuppression = job.recoveryOnly && savedIntent?.slotToken && await executionSlot.wasSuppressed({ lane: 'waveform', jobId: job.id, requestSha256: savedIntent.requestSha256, token: savedIntent.slotToken });
    if (suppressed || reservedSuppressed || retainedSuppression || (job.recoveryOnly && !armed)) { const error = new Error('This job was interrupted before GPU dispatch. No inference was started.'); error.executionStopped = true; throw error; }
    let dispatch;
    if (armed) {
      dispatch = JSON.parse(armed);
      if (dispatch.jobId !== job.id || dispatch.imageDigest !== config.imageDigest || dispatch.engineSha256 !== config.engineSha256 || dispatch.runnerSha256 !== config.runnerSha256) throw new Error('Saved GPU dispatch pins differ from the current runtime. Restore its reviewed runtime to recover this job.');
    }
    let prepared, ack;
    if (job.recoveryOnly) {
      const bytes = await store.read(requestName, 32768); if (!bytes) throw new Error('Recovery request is not yet available; no new dispatch was attempted.');
      const request = JSON.parse(bytes), workDir = path.join(config.workRoot, job.id);
      await mkdir(path.join(workDir, 'input'), { recursive: true, mode: 0o700 });
      for (const name of ['request.json', 'source-conversion.json', 'input/source.wav']) { const retained = await store.read(`${locations.request}${name}`); if (!retained) throw new Error('Retained waveform preparation is incomplete.'); await writeFile(path.join(workDir, name), retained, { mode: 0o600 }); }
      prepared = { workDir, request, requestSha256: sha256Hex(bytes), runtime: config };
    } else {
      prepared = await prepare(job, options, config, sourceDependencies);
      for (const name of ['input/source.wav', 'source-conversion.json', 'request.json']) await store.create(`${locations.request}${name}`, await readFile(path.join(prepared.workDir, name)));
    }
    if (dispatch && dispatch.requestSha256 !== prepared.requestSha256) throw new Error('Saved dispatch request hash changed.');
    const savedAck = await store.read(`${locations.request}dispatch-ack.json`, 16384); if (savedAck) ack = JSON.parse(savedAck);
    const executionTemplate = structuredClone(template);
    executionTemplate.containers[0].env.push({ name: 'WAVEFORM_REQUEST_BLOB', value: requestName }, { name: 'WAVEFORM_REQUEST_SHA256', value: prepared.requestSha256 }, { name: 'WAVEFORM_OUTPUT_PREFIX', value: locations.output });
    if (!armed && !job.recoveryOnly && !options.signal.aborted) {
      let qualified;
      try { qualified = await qualify(); options.signal.throwIfAborted(); } catch (error) { error.executionStopped = true; throw error; }
      let slotTicket, financial;
      try {
        while (!(slotTicket = await executionSlot.claim({ lane: 'waveform', jobId: job.id, requestSha256: prepared.requestSha256, executionTemplate }))) {
          options.signal.throwIfAborted(); await sleep(config.pollMs ?? 5000);
        }
        options.signal.throwIfAborted();
      } catch (error) { if (slotTicket) await executionSlot.suppress(slotTicket); error.executionStopped = error.reservationUncertain !== true; throw error; }
      try {
        // Waiting for the shared allocation can outlive the first readback.
        // Recheck actual timeout/retry/template immediately before dispatch.
        qualified = await qualify(); options.signal.throwIfAborted();
        financial = await financialBudget.reserve({ job, prepared, requestBytes: await store.read(requestName, 32768), sourceBytes: await store.read(`${locations.request}input/source.wav`), runtime: config, qualified, executionTemplate: normalizeTemplate(executionTemplate), slotToken: slotTicket.token });
        await store.create(`${locations.request}financial-reservation.json`, Buffer.from(JSON.stringify(financial.receipt)));
      } catch (error) { await executionSlot.suppress(slotTicket); error.executionStopped = true; throw error; }
      const first = await store.create(`${locations.request}dispatch-armed.json`, Buffer.from(JSON.stringify({ jobId: job.id, requestSha256: prepared.requestSha256, imageDigest: config.imageDigest, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, slotToken: slotTicket.token, financialReceiptSha256: financial.receipt.receiptSha256 })));
      armed = true;
      if (first) {
        try {
          if (!await executionSlot.armStart(slotTicket)) throw new Error('Shared GPU dispatch reservation was fenced before start.');
          if (typeof options.beforeDispatch !== 'function') throw new Error('A fresh durable dispatch fence is required.');
          await options.onStage('reconstructing'); await options.beforeDispatch(); options.signal.throwIfAborted();
          await financial.beforeDispatch(); options.signal.throwIfAborted();
        } catch (error) {
          try { await store.create(`${locations.request}dispatch-suppressed.json`, Buffer.from(JSON.stringify({ jobId: job.id, requestSha256: prepared.requestSha256, slotToken: slotTicket.token, reason: 'dispatch_fence_or_cancellation' }))); }
          finally { await executionSlot.suppress(slotTicket); }
          error.executionStopped = true; throw error;
        }
        // A timeout here must never produce another POST /start.
        try { const response = await arm('POST', `${resource}/start`, executionTemplate); if (!response?.id?.startsWith(`${resource}/executions/`) || !/^[A-Za-z0-9_.()-]+$/.test(response.name ?? '') || response.id !== `${resource}/executions/${response.name}`) throw new Error('Invalid waveform execution identity.'); ack = { id: response.id, name: response.name, requestSha256: prepared.requestSha256 }; await store.create(`${locations.request}dispatch-ack.json`, Buffer.from(JSON.stringify(ack))); await executionSlot.acknowledge(slotTicket, ack); }
        catch { /* Read immutable GPU evidence before deciding; never retry start. */ }
      } else await executionSlot.suppress(slotTicket);
    }
    if (!ack && armed && !await store.read(`${locations.output}receipt.json`, 1024 * 1024)) {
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
    if (ack && (ack.requestSha256 !== prepared.requestSha256 || ack.id !== `${resource}/executions/${ack.name}` || !/^[A-Za-z0-9_.()-]+$/.test(ack.name))) throw new Error('Waveform execution acknowledgement changed.');
    let stopped = false;
    for (;;) {
      const receiptBytes = await store.read(`${locations.output}receipt.json`, 1024 * 1024);
      if (receiptBytes) {
        const receipt = JSON.parse(receiptBytes);
        if (receipt.jobId !== job.id || receipt.requestSha256 !== prepared.requestSha256) throw new Error('GPU result does not match the prepared request.');
        if (receipt.status !== 'completed') { const e = new Error(`GPU reconstruction ${receipt.status}.`); e.executionStopped = ['failed', 'cancelled'].includes(receipt.status); throw e; }
        const descriptors = [...Object.values(receipt.artifacts ?? {}), receipt.output];
        if (descriptors.length > 33) throw new Error('GPU artifact manifest exceeds its bound.');
        for (const descriptor of descriptors) {
          const relative = relativeFile(descriptor.path);
          if (!/^(output|logs)\//.test(relative)) throw new Error('GPU output cannot replace the prepared input or request.');
          const bytes = await store.read(`${locations.output}${relative}`);
          if (!bytes || bytes.length !== descriptor.byteCount || sha256Hex(bytes) !== descriptor.sha256) throw new Error('GPU result artifact is missing or corrupt.');
          const destination = path.join(prepared.workDir, relative); await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 }); await writeFile(destination, bytes, { mode: 0o600 });
        }
        for (const name of ['tokenize', 'flow', 'decode']) {
          const stage = receipt.runtime?.stages?.[name];
          if (!stage || stage.logPath !== `logs/${name}.log`) throw new Error('Missing GPU stage log identity.');
          const bytes = await store.read(`${locations.output}${stage.logPath}`, 1024 * 1024);
          if (!bytes || sha256Hex(bytes) !== stage.logSha256) throw new Error('GPU stage log hash changed.');
          await mkdir(path.join(prepared.workDir, 'logs'), { recursive: true, mode: 0o700 }); await writeFile(path.join(prepared.workDir, stage.logPath), bytes, { mode: 0o600 });
        }
        await writeFile(path.join(prepared.workDir, 'receipt.json'), receiptBytes, { mode: 0o600 });
        await options.onStage('persist'); return prepared;
      }
      if (ack) {
        const execution = await arm('GET', ack.id);
        if (execution?.id !== ack.id) throw new Error('GPU execution identity changed.');
        if (terminal.has(execution.properties?.status)) { const error = new Error('GPU execution ended without a complete verified result receipt.'); error.executionStopped = true; throw error; }
        if (options.signal.aborted && !stopped && ['waveform_cancel_requested', 'waveform_execution_deadline'].includes(options.signal.reason?.code)) {
          if (typeof options.beforeStop !== 'function') throw new Error('A fresh durable stop fence is required.');
          await options.beforeStop();
          const first = await store.create(`${locations.request}stop-armed.json`, Buffer.from(JSON.stringify({ executionId: ack.id })));
          stopped = true; if (first) await arm('POST', `${ack.id}/stop`);
          // Stop acknowledgement is not terminal proof. Read exact execution again.
          await sleep(1000); continue;
        }
      }
      if (options.signal.aborted || job.recoveryOnly) throw new Error('GPU outcome remains unverified. Saved job evidence will be reconciled without repeating inference.');
      await sleep(config.pollMs ?? 5000);
    }
  }
  async function reconcileGpuSlot() {
    const result = await executionSlot.reconcile();
    // Completion of the WAV is not completion of the paid allocation. The
    // worker keeps reconciling even after the Take is saved. Another lane may
    // have released this shared slot; its immutable exact-ARM proof remains.
    if (typeof financialBudget?.pendingJob === 'function') {
      const job = await financialBudget.pendingJob();
      if (job) {
        const bytes = await store.read(`${waveformBlobPaths(job.id).request}financial-reservation.json`, 32768);
        if (bytes) {
          const receipt = JSON.parse(bytes), token = requireUuid(receipt.slotToken, 'slotToken');
          const released = await slotStore.readVersioned(sharedGpuSlotPath(resource).replace('admission.json', `releases/${token}.json`));
          if (released) {
            const proof = JSON.parse(released.bytes);
            if (proof.proof?.basis === 'exact_arm_terminal') await financialBudget.settle(job, receipt, proof);
          }
        }
      }
    }
    return result;
  }
  return { qualify, execute, reconcileGpuSlot };
}

