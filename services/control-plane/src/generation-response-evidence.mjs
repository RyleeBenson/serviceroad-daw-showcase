import { requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const GENERATION_RESPONSE_MAX_BYTES = 64 * 1024 * 1024;
const defaults = {
  putBuffer: async (...args) => (await import('./blob.mjs')).putBuffer(...args),
  downloadBlob: async (...args) => (await import('./blob.mjs')).downloadBlob(...args)
};
const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => stableJson(a) === stableJson(b);
export function generationResponseBinding(claim) {
  const renderer = claim.generation.rendererConfiguration;
  const binding = { schemaVersion: 1, songId: requireUuid(claim.generation.songId, 'songId'),
    projectId: requireUuid(claim.generation.projectId, 'projectId'), generationId: requireUuid(claim.generation.id, 'generationId'),
    attemptId: requireUuid(claim.attemptId, 'attemptId'), submittedRequestSha256: claim.generation.submittedRequestHash,
    renderer: { modelId: renderer?.modelId, backend: renderer?.backend, revision: renderer?.revision, imageDigest: renderer?.imageDigest } };
  if (!/^[a-f0-9]{64}$/.test(binding.submittedRequestSha256 ?? '') || Object.entries({ modelId: 120, backend: 40, revision: 200, imageDigest: 160 }).some(([key, limit]) => typeof binding.renderer[key] !== 'string' || !binding.renderer[key] || binding.renderer[key].length > limit || /[\u0000-\u001f\u007f]/.test(binding.renderer[key]))) throw new Error('Invalid generation response evidence binding.');
  return binding;
}
function paths(binding) {
  const expected = generationResponseBinding({ attemptId: binding.attemptId, generation: { id: binding.generationId, songId: binding.songId, projectId: binding.projectId, submittedRequestHash: binding.submittedRequestSha256, rendererConfiguration: binding.renderer } });
  if (!same(expected, binding)) throw new Error('Invalid generation response evidence binding.');
  const root = `generation-response-evidence/${requireUuid(binding.generationId, 'generationId')}/${requireUuid(binding.attemptId, 'attemptId')}`;
  return { started: `${root}/started.json`, body: `${root}/response.bin`, receipt: `${root}/response.json` };
}

/** Original response bytes, not parsed provider claims. Incomplete bytes are
 * evidence only and can never enter the JSON/result parser. */
export async function collectGenerationResponse(response, maxBytes = GENERATION_RESPONSE_MAX_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > GENERATION_RESPONSE_MAX_BYTES) throw new Error('Invalid generation response byte limit.');
  const chunks = []; let count = 0, complete = true, failureCode = null;
  try {
    if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') throw new Error('Missing response stream');
    for await (const chunk of response.body) {
      if (!(chunk instanceof Uint8Array)) throw new Error('Non-binary response stream');
      const remaining = maxBytes - count;
      if (chunk.byteLength > remaining) {
        if (remaining) chunks.push(Buffer.from(chunk.subarray(0, remaining)));
        count = maxBytes; complete = false; failureCode = 'response_byte_limit'; break;
      }
      chunks.push(Buffer.from(chunk)); count += chunk.byteLength;
    }
  } catch { complete = false; failureCode = 'response_stream_incomplete'; }
  return { bytes: Buffer.concat(chunks, count), complete, failureCode };
}

/** Uses the existing configured private Blob container, never a local fallback.
 * SQL GenerationAttempts already names this attempt before start. started.json
 * fixes both deterministic byte/receipt paths before any provider POST. */
export function createGenerationResponseEvidence({ blobStore = defaults, maxBytes = GENERATION_RESPONSE_MAX_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > GENERATION_RESPONSE_MAX_BYTES) throw new Error('Invalid generation response byte limit.');
  async function readBytes(name, limit) {
    let response;
    // Azure rejects a byte range against an empty blob. A known-empty body uses
    // an ordinary stream download, still enforced against a zero-byte limit.
    try { response = limit === 0 ? await blobStore.downloadBlob(name) : await blobStore.downloadBlob(name, 0, limit + 1); }
    catch (error) { if (error?.statusCode === 404 && error?.code === 'BlobNotFound') return null; throw error; }
    const stream = response?.readableStreamBody;
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('Generation evidence has no readable body.');
    const chunks = []; let count = 0;
    try {
      if (response.contentLength !== undefined && (!Number.isSafeInteger(response.contentLength) || response.contentLength < 0 || response.contentLength > limit)) throw new Error('Generation evidence exceeds byte bound.');
      if (response.contentRange !== undefined) {
        const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);
        if (!range || Number(range[2]) > limit || Number(range[1]) + 1 !== Number(range[2])) throw new Error('Generation evidence range is incomplete.');
      }
      for await (const chunk of stream) {
        if (!(chunk instanceof Uint8Array)) throw new Error('Invalid generation evidence bytes.');
        count += chunk.byteLength;
        if (count > limit) throw new Error('Generation evidence exceeds byte bound.');
        chunks.push(Buffer.from(chunk));
      }
      if (response.contentLength !== undefined && response.contentLength !== count) throw new Error('Generation evidence read was incomplete.');
      return Buffer.concat(chunks, count);
    } finally { stream.destroy?.(); }
  }
  async function immutable(name, bytes, contentType, limit) {
    if (bytes.length > limit) throw new Error('Generation evidence exceeds byte bound.');
    let writeError;
    try { await blobStore.putBuffer(name, bytes, contentType); } catch (error) { writeError = error; }
    // Includes lost upload ACK and immutable already-exists outcomes. Missing or
    // unreadable readback never licenses deletion or another provider request.
    const retained = await readBytes(name, bytes.length === 0 ? 0 : limit);
    if (!retained || !retained.equals(bytes)) throw writeError ?? new Error('Generation evidence readback differs from the original bytes.');
  }
  const json = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  async function start(binding) {
    const names = paths(binding), value = { schemaVersion: 1, binding, bindingSha256: hash(binding), bodyPath: names.body, receiptPath: names.receipt };
    await immutable(names.started, Buffer.from(stableJson(value)), 'application/json', 16 * 1024);
    return names;
  }
  async function read(binding) {
    const names = paths(binding), startedBytes = await readBytes(names.started, 16 * 1024);
    if (!startedBytes) return null;
    const started = json(startedBytes);
    if (started.schemaVersion !== 1 || !same(started.binding, binding) || started.bindingSha256 !== hash(binding) || started.bodyPath !== names.body || started.receiptPath !== names.receipt) throw new Error('Generation evidence belongs to another immutable request.');
    const receiptBytes = await readBytes(names.receipt, 16 * 1024);
    if (!receiptBytes) return { status: 'response_unconfirmed', paths: names, binding };
    const receipt = json(receiptBytes);
    if (receipt.schemaVersion !== 1 || !Number.isInteger(receipt.httpStatus) || receipt.httpStatus < 100 || receipt.httpStatus > 599 || !/^[a-f0-9]{64}$/.test(receipt.sha256 ?? '') || (receipt.complete ? receipt.failureCode !== null : !['response_byte_limit', 'response_stream_incomplete'].includes(receipt.failureCode)) || !same(receipt.binding, binding) || receipt.bindingSha256 !== hash(binding) || receipt.bodyPath !== names.body || !Number.isSafeInteger(receipt.byteCount) || receipt.byteCount < 0 || receipt.byteCount > maxBytes || typeof receipt.complete !== 'boolean') throw new Error('Invalid generation response receipt.');
    const bytes = await readBytes(names.body, receipt.byteCount === 0 ? 0 : maxBytes);
    if (!bytes || bytes.length !== receipt.byteCount || sha256Hex(bytes) !== receipt.sha256) throw new Error('Generation response bytes failed integrity verification.');
    return { status: receipt.complete ? 'response_retained' : 'incomplete_response_retained', receipt, bytes, paths: names };
  }
  async function retain(response, binding) {
    const names = paths(binding);
    if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) throw new Error('Invalid renderer HTTP status.');
    const collected = await collectGenerationResponse(response, maxBytes);
    const receipt = { schemaVersion: 1, binding, bindingSha256: hash(binding), bodyPath: names.body,
      httpStatus: response.status, complete: collected.complete, failureCode: collected.failureCode,
      byteCount: collected.bytes.length, sha256: sha256Hex(collected.bytes) };
    await immutable(names.body, collected.bytes, 'application/octet-stream', maxBytes);
    await immutable(names.receipt, Buffer.from(stableJson(receipt)), 'application/json', 16 * 1024);
    const retained = await read(binding);
    if (!retained?.receipt || !same(retained.receipt, receipt)) throw new Error('Generation response manifest readback is unconfirmed.');
    return retained;
  }
  return { start, retain, read };
}

export async function retainAndParseGenerationResponse(response, binding, evidence) {
  const retained = await evidence.retain(response, binding);
  if (!retained.receipt.complete) throw new Error(`Renderer response is incomplete; retained evidence: ${retained.paths.receipt}`);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(retained.bytes)); }
  catch { throw new Error(`Renderer returned invalid JSON; retained evidence: ${retained.paths.receipt}`); }
}
