import { randomUUID } from 'node:crypto';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';

const MAX = 128 * 1024, schemaVersion = 1;
const terminalStates = new Set(['Succeeded', 'Failed', 'Stopped']);
const resourcePattern = /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i;
const conditional = e => (e?.statusCode === 409 && e?.code === 'BlobAlreadyExists') || (e?.statusCode === 412 && e?.code === 'ConditionNotMet');
const bytes = value => Buffer.from(stableJson(value));
const same = (a, b) => stableJson(a) === stableJson(b);
function fail(message) { throw Object.assign(new Error(message), { code: 'shared_gpu_slot_integrity' }); }
export function sharedGpuSlotPath(resource) {
  if (!resourcePattern.test(resource ?? '')) fail('Invalid shared GPU ARM resource.');
  return `gpu-job-slots/v1/${sha256Hex(resource.toLowerCase())}/admission.json`;
}

/** Blob ETag CAS, deliberately independent of either lane's job ledger. No
 * local fallback, TTL, lease expiry or output receipt can free an armed slot. */
export function createSharedGpuSlotStore(container) {
  function blob(name) {
    if (!/^gpu-job-slots\/v1\/[a-f0-9]{64}\/(admission\.json|releases\/[a-f0-9-]{36}\.json)$/.test(name)) fail('Invalid shared GPU slot path.');
    return container.getBlockBlobClient(name);
  }
  async function readVersioned(name) {
    let response; try { response = await blob(name).download(0, MAX + 1); } catch (e) { if (e.statusCode === 404 && e.code === 'BlobNotFound') return null; throw e; }
    const stream = response.readableStreamBody, chunks = []; let size = 0, total;
    try {
      if (!stream || typeof response.etag !== 'string' || !response.etag) fail('Incomplete shared GPU Blob response.');
      if (response.contentLength !== undefined && (!Number.isSafeInteger(response.contentLength) || response.contentLength < 1 || response.contentLength > MAX)) fail('Shared GPU Blob exceeds its bound.');
      if (response.contentRange !== undefined) { const m = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange); if (!m || Number(m[1]) + 1 !== Number(m[2]) || Number(m[2]) > MAX) fail('Incomplete shared GPU Blob range.'); total = Number(m[2]); }
      for await (const chunk of stream) { size += chunk.length; if (size > MAX) fail('Shared GPU Blob exceeds its bound.'); chunks.push(Buffer.from(chunk)); }
      if (!size || (response.contentLength !== undefined && size !== response.contentLength) || (total !== undefined && size !== total)) fail('Incomplete shared GPU Blob body.');
      return { bytes: Buffer.concat(chunks), etag: response.etag };
    } finally { stream?.destroy?.(); }
  }
  async function compareAndSwap(name, etag, value) {
    if (!name.endsWith('/admission.json') || (etag !== null && (typeof etag !== 'string' || !etag)) || !Buffer.isBuffer(value) || !value.length || value.length > MAX) fail('Invalid shared GPU CAS.');
    try { const result = await blob(name).uploadData(value, { conditions: etag === null ? { ifNoneMatch: '*' } : { ifMatch: etag }, blobHTTPHeaders: { blobContentType: 'application/json' } }); return { swapped: true, etag: result.etag }; }
    catch (e) { if (conditional(e)) return { swapped: false }; throw e; }
  }
  async function create(name, value) {
    if (!name.includes('/releases/') || !Buffer.isBuffer(value) || !value.length || value.length > MAX) fail('Invalid shared GPU release receipt.');
    try { await blob(name).uploadData(value, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: 'application/json' } }); }
    catch (e) { if (!conditional(e)) throw e; const existing = await readVersioned(name); if (!existing?.bytes.equals(value)) fail('Shared GPU release receipt conflicts.'); }
  }
  return { readVersioned, compareAndSwap, create };
}

export function createSharedGpuExecutionSlot({ store, jobResourceId, arm, normalizeTemplate }) {
  const name = sharedGpuSlotPath(jobResourceId), resource = jobResourceId.toLowerCase();
  const releasePath = token => name.replace('admission.json', `releases/${token}.json`);
  const record = owner => ({ schemaVersion, jobResourceId: resource, owner });
  function binding(value) {
    if (!['waveform', 'continuation', 'source_development'].includes(value?.lane) || !/^[a-f0-9]{64}$/.test(value?.requestSha256 ?? '')) fail('Invalid shared GPU owner binding.');
    const result = { lane: value.lane, jobId: requireUuid(value.jobId, 'jobId'), requestSha256: value.requestSha256, executionTemplate: normalizeTemplate(value.executionTemplate) };
    if (bytes(result).length > MAX / 2) fail('Shared GPU execution template exceeds its bound.');
    return result;
  }
  function checkedOwner(value) {
    if (value === null) return null;
    const expected = binding(value);
    requireUuid(value.token, 'slotToken');
    if (!['reserved', 'armed', 'suppressed'].includes(value.phase) || !same(value, { ...expected, token: value.token, phase: value.phase, ...(value.execution ? { execution: value.execution } : {}) })) fail('Shared GPU slot owner changed.');
    if (value.execution) checkExecutionIdentity(value.execution);
    return value;
  }
  async function read() {
    if (!store?.readVersioned || !store?.compareAndSwap || !store?.create) fail('A durable shared GPU execution slot is required.');
    const current = await store.readVersioned(name);
    if (!current) return { current: null, owner: null };
    const value = JSON.parse(current.bytes);
    if (value.schemaVersion !== schemaVersion || value.jobResourceId !== resource || !Object.hasOwn(value, 'owner')) fail('Shared GPU slot resource binding changed.');
    return { current, owner: checkedOwner(value.owner) };
  }
  function checkExecutionIdentity(execution) {
    if (!/^[A-Za-z0-9_.()-]+$/.test(execution?.name ?? '') || execution.id?.toLowerCase() !== `${resource}/executions/${execution.name}`.toLowerCase()) fail('Shared GPU execution identity changed.');
  }
  function executionMatches(execution, owner) {
    checkExecutionIdentity(execution);
    return same(normalizeTemplate(execution.properties?.template), owner.executionTemplate);
  }
  async function release(view, proof) {
    const { owner, current } = view;
    // Retain the exact proof before clearing the slot. A lost CAS acknowledgement
    // is idempotently recoverable; no other owner's slot is ever cleared.
    await store.create(releasePath(owner.token), bytes({ ...record({ ...binding(owner), token: owner.token }), proof }));
    const result = await store.compareAndSwap(name, current.etag, bytes(record(null)));
    return { released: result?.swapped === true, proof };
  }
  async function reconcile() {
    const view = await read(), { owner } = view;
    if (!owner) return { released: false, occupied: false };
    const retained = await store.readVersioned(releasePath(owner.token));
    if (retained) {
      const receipt = JSON.parse(retained.bytes);
      if (!same(receipt.owner, { ...binding(owner), token: owner.token }) || receipt.jobResourceId !== resource || receipt.schemaVersion !== schemaVersion) fail('Shared GPU retained release proof changed.');
      const proof = receipt.proof;
      if (proof?.basis === 'exact_arm_terminal') {
        checkExecutionIdentity({ id: proof.executionId, name: proof.executionName });
        if (owner.phase !== 'armed' || !terminalStates.has(proof.executionStatus) || proof.templateSha256 !== sha256Hex(stableJson(owner.executionTemplate))) fail('Shared GPU retained terminal proof changed.');
      } else if (proof?.basis !== 'start_suppressed' || owner.phase !== 'suppressed') fail('Shared GPU retained suppression proof changed.');
      return release(view, proof);
    }
    if (owner.phase === 'suppressed') return release(view, { basis: 'start_suppressed' });
    if (owner.phase !== 'armed') return { released: false, occupied: true };
    let identity = owner.execution;
    if (!identity) {
      const matches = []; let next = `${jobResourceId}/executions`, pages = 0;
      while (next) {
        if (++pages > 20) fail('Shared GPU execution history exceeds its recovery bound.');
        const url = new URL(next, 'https://management.azure.com');
        if (url.origin !== 'https://management.azure.com' || url.pathname.toLowerCase() !== `${resource}/executions`) fail('Shared GPU execution pagination escapes its ARM resource.');
        const page = await arm('GET', next);
        if (!Array.isArray(page?.value)) fail('Incomplete shared GPU execution history.');
        for (const execution of page.value) {
          let matchesTemplate = false;
          try { matchesTemplate = same(normalizeTemplate(execution.properties?.template), owner.executionTemplate); } catch {}
          if (matchesTemplate) { checkExecutionIdentity(execution); matches.push(execution); }
        }
        if (matches.length > 1) fail('Multiple GPU executions match one armed request; manual reconciliation is required.');
        next = page.nextLink ?? null;
      }
      if (matches.length === 0) return { released: false, occupied: true, outcomeUnknown: true };
      identity = matches[0];
    }
    // A list row or worker result is not terminal authority. GET the exact
    // execution and verify its full per-start template, identity and status.
    const execution = await arm('GET', identity.id);
    if (!executionMatches(execution, owner) || execution.id.toLowerCase() !== identity.id.toLowerCase() || execution.name !== identity.name) fail('Shared GPU terminal execution binding changed.');
    if (!terminalStates.has(execution.properties?.status)) return { released: false, occupied: true };
    return release(view, { basis: 'exact_arm_terminal', executionId: execution.id, executionName: execution.name, executionStatus: execution.properties.status, templateSha256: sha256Hex(stableJson(owner.executionTemplate)) });
  }
  async function claim(value) {
    const desired = binding(value); let view = await read();
    if (view.owner) { await reconcile(); view = await read(); }
    if (view.owner) return null;
    const owner = { ...desired, token: randomUUID(), phase: 'reserved' };
    try {
      const result = await store.compareAndSwap(name, view.current?.etag ?? null, bytes(record(owner)));
      return result?.swapped === true ? owner : null;
    } catch (error) {
      // The reservation may have committed. Recover its exact token, never
      // report definite no-start and abandon an unobserved durable owner.
      try { const recovered = await read(); if (same(recovered.owner, owner)) return owner; } catch {}
      error.reservationUncertain = true; throw error;
    }
  }
  async function armStart(ticket) {
    const view = await read();
    if (!view.owner || !same(view.owner, ticket) || ticket.phase !== 'reserved') return false;
    return (await store.compareAndSwap(name, view.current.etag, bytes(record({ ...ticket, phase: 'armed' }))))?.swapped === true;
  }
  async function acknowledge(ticket, execution) {
    checkExecutionIdentity(execution);
    const view = await read();
    if (view.owner?.token !== ticket.token || view.owner.phase !== 'armed') return false;
    const identity = { id: execution.id, name: execution.name };
    if (view.owner.execution) { if (!same(view.owner.execution, identity)) fail('Shared GPU start acknowledgement changed.'); return true; }
    return (await store.compareAndSwap(name, view.current.etag, bytes(record({ ...view.owner, execution: identity }))))?.swapped === true;
  }
  // Only the invocation that has not called /start may invoke this operation.
  async function suppress(ticket) {
    const view = await read();
    if (view.owner?.token !== ticket.token) return false;
    if (view.owner.execution) fail('Acknowledged GPU execution cannot be suppressed.');
    const suppressed = { ...view.owner, phase: 'suppressed' };
    if (view.owner.phase !== 'suppressed' && (await store.compareAndSwap(name, view.current.etag, bytes(record(suppressed))))?.swapped !== true) return false;
    await reconcile(); return true;
  }
  // Recovery may fence a reservation which has never reached durable arming.
  // This CAS also prevents a stale live coordinator from subsequently starting.
  async function suppressReserved({ lane, jobId }) {
    const view = await read();
    if (view.owner?.lane !== lane || view.owner.jobId !== jobId || view.owner.phase !== 'reserved') return false;
    const suppressed = { ...view.owner, phase: 'suppressed' };
    if ((await store.compareAndSwap(name, view.current.etag, bytes(record(suppressed))))?.swapped !== true) return false;
    await reconcile(); return true;
  }
  async function wasSuppressed({ token, lane, jobId, requestSha256 }) {
    requireUuid(token, 'slotToken');
    const view = await read();
    if (view.owner?.token === token && view.owner.phase === 'suppressed') await reconcile();
    const retained = await store.readVersioned(releasePath(token));
    if (!retained) return false;
    const receipt = JSON.parse(retained.bytes);
    if (receipt.schemaVersion !== schemaVersion || receipt.jobResourceId !== resource || receipt.owner?.token !== token || receipt.owner?.lane !== lane || receipt.owner?.jobId !== jobId || receipt.owner?.requestSha256 !== requestSha256) fail('Shared GPU no-start receipt binding changed.');
    return receipt.proof?.basis === 'start_suppressed';
  }
  return Object.freeze({ claim, armStart, acknowledge, suppress, suppressReserved, wasSuppressed, reconcile });
}
