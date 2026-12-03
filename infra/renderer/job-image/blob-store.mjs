/** Renderer-only add/read boundary. No keys, SAS, CLI, listing, or source audio. */
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../services/control-plane/package.json', import.meta.url));
export const RAW_LIMIT = 96 * 1024 ** 2;
export const JSON_LIMIT = 1024 ** 2;
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
export const MANIFEST_NAME = new RegExp(`^transcription-dispatch/${UUID}/${UUID}/manifest\\.json$`);
export const STORAGE_ACCOUNT = '<storage-account>';
export const STORAGE_CONTAINER = 'service-road-assets';
export const WORKER_CLIENT_ID = '10eb8cc4-577b-49ea-a89e-823183d3122a';
const error = (outcome = 'failed') => Object.assign(new Error('Private renderer storage operation failed.'), { code: 'RENDERER_STORAGE', outcome });
const missing = e => e?.statusCode === 404 && e?.code === 'BlobNotFound';
// These exact responses follow only our fixed conditional Put Blob. A duplicate
// returns created:false after complete byte readback, never claim ownership.
const conflict = e => (e?.statusCode === 409 && e?.code === 'BlobAlreadyExists') ||
  (e?.statusCode === 412 && e?.code === 'ConditionNotMet') ||
  (e?.statusCode === 403 && e?.code === 'UnauthorizedBlobOverwrite');
const disposition = e => [401, 403].includes(e?.statusCode) ? 'denied' :
  Number.isInteger(e?.statusCode) && e.statusCode >= 400 && e.statusCode < 500 ? 'failed' : 'unknown';

export function createRendererBlobStore(config, dependencies = {}) {
  if (config.storageAccount !== STORAGE_ACCOUNT || config.storageContainer !== STORAGE_CONTAINER ||
      config.clientId !== WORKER_CLIENT_ID || !MANIFEST_NAME.test(config.manifestName || '')) throw error();
  const operationTimeoutMs = config.storageTimeoutMs ?? 10000;
  if (!Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 10000) throw error();
  const { ManagedIdentityCredential } = dependencies.identity ?? require('@azure/identity');
  const { BlobServiceClient } = dependencies.blob ?? require('@azure/storage-blob');
  const credential = new ManagedIdentityCredential({ clientId: config.clientId, retryOptions: { maxRetries: 0 } });
  const container = new BlobServiceClient(`https://${STORAGE_ACCOUNT}.blob.core.windows.net`, credential,
    { retryOptions: { maxTries: 1, tryTimeoutInMs: operationTimeoutMs } }).getContainerClient(STORAGE_CONTAINER);
  const [, song, request] = config.manifestName.split('/');
  const dispatch = `transcription-dispatch/${song}/${request}`;
  const evidence = `transcription-job-evidence/${song}/${request}`;
  const writes = new Set();
  function permitted(name, write) {
    const leaf = typeof name === 'string' && name.startsWith(evidence + '/') ? name.slice(evidence.length + 1) : '';
    const evidenceAllowed = /^(?:worker_started|raw_response|terminal|runtime_[a-f0-9]{64})\.json$/.test(leaf);
    if (!(evidenceAllowed || (!write && (name === config.manifestName || name === `${dispatch}/cancel_requested.json`)))) throw error();
    return leaf === 'raw_response.json' ? RAW_LIMIT : JSON_LIMIT;
  }
  async function bounded(operation) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(error('unknown')); }, operationTimeoutMs); });
    try { return await Promise.race([operation(controller.signal), timeout]); } finally { clearTimeout(timer); }
  }
  async function read(name, { maxBytes = permitted(name, false) } = {}) {
    const limit = permitted(name, false);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > limit) throw error();
    return bounded(async abortSignal => {
      let response;
      try { response = await container.getBlockBlobClient(name).download(0, maxBytes + 1, { abortSignal, maxRetryRequests: 0 }); }
      catch (e) { if (missing(e)) return null; throw error(disposition(e)); }
      const stream = response.readableStreamBody;
      const abort = () => stream?.destroy?.(error('unknown'));
      abortSignal.addEventListener('abort', abort, { once: true });
      try {
        if (abortSignal.aborted || !stream || typeof stream[Symbol.asyncIterator] !== 'function' ||
            !Number.isSafeInteger(response.contentLength) || response.contentLength < 1 || response.contentLength > maxBytes) throw error();
        const total = response.contentLength;
        if (response.contentRange !== undefined) {
          const match = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);
          if (!match || Number(match[1]) + 1 !== Number(match[2]) || Number(match[2]) !== total) throw error();
        }
        const chunks = []; let size = 0;
        for await (const chunk of stream) {
          if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) throw error();
          size += chunk.length; if (size > maxBytes) throw error(); chunks.push(Buffer.from(chunk));
        }
        if (size !== total || abortSignal.aborted) throw error();
        return Buffer.concat(chunks, size);
      } catch (e) { throw e?.code === 'RENDERER_STORAGE' ? e : error(); }
      finally { abortSignal.removeEventListener('abort', abort); stream?.destroy?.(); }
    });
  }
  async function create(name, bytes, contentType = 'application/json') {
    const limit = permitted(name, true);
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > limit || contentType !== 'application/json') throw error();
    // Own immutable bytes before the first await; caller mutation cannot change
    // the object authorized by this single conditional Put Blob operation.
    const ownedBytes = Buffer.from(bytes);
    const operation = (async () => {
      const result = await bounded(async abortSignal => {
        try {
          // upload(length) is one Put Blob. Deliberately never use uploadData,
          // stageBlock, commitBlockList, or a multipart/multi-block helper.
          await container.getBlockBlobClient(name).upload(ownedBytes, ownedBytes.length, { abortSignal,
            conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: contentType } });
          return { created: true };
        } catch (e) { if (!conflict(e)) throw error(disposition(e)); return { created: false }; }
      });
      if (result.created) return result;
      const previous = await read(name, { maxBytes: limit });
      if (!previous?.equals(ownedBytes)) throw error();
      return { created: false };
    })();
    writes.add(operation);
    try { return await operation; } finally { writes.delete(operation); }
  }
  return Object.freeze({ read, create, async drain() { await Promise.allSettled([...writes]); } });
}
