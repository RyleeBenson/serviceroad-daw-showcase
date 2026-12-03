/** Worker-only Blob boundary. No keys, SAS, CLI or DefaultAzureCredential. */
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../services/control-plane/package.json', import.meta.url));
const MAX = 64 * 1024 ** 2;
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
export const MANIFEST_NAME = new RegExp(`^transcription-dispatch/${UUID}/${UUID}/manifest\\.json$`);
const error = () => Object.assign(new Error('Private worker storage operation failed.'), { code: 'WORKER_STORAGE' });
const missing = e => e?.statusCode === 404 && e?.code === 'BlobNotFound';
// Called only after this store's fixed If-None-Match:* block-blob create.
// Add-only Azure identities can receive the exact 403 below instead of a
// precondition-conflict response for an existing blob. It is NOT generic permission recovery:
// bounded exact existing-byte readback is still mandatory, and this path can
// return only created:false (never ownership of a worker/inference claim).
const createMayAlreadyExist = e => (e?.statusCode === 409 && e?.code === 'BlobAlreadyExists') ||
  (e?.statusCode === 412 && e?.code === 'ConditionNotMet') ||
  (e?.statusCode === 403 && e?.code === 'UnauthorizedBlobOverwrite');
export function createWorkerBlobStore(config, dependencies = {}) {
  if (!/^[a-z0-9]{3,24}$/.test(config.storageAccount || '') || !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(config.storageContainer || '') || config.storageContainer.includes('--') ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.clientId || '') || !MANIFEST_NAME.test(config.manifestName || '')) throw error();
  const operationTimeoutMs = config.storageTimeoutMs ?? 10000;
  if (!Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 30000) throw error();
  const { ManagedIdentityCredential } = dependencies.identity ?? require('@azure/identity');
  const { BlobServiceClient } = dependencies.blob ?? require('@azure/storage-blob');
  const credential = new ManagedIdentityCredential({ clientId: config.clientId, retryOptions: { maxRetries: 0 } });
  const container = new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`, credential,
    { retryOptions: { maxTries: 1, tryTimeoutInMs: operationTimeoutMs } }).getContainerClient(config.storageContainer);
  const [ , song, request ] = config.manifestName.split('/');
  const dispatch = `transcription-dispatch/${song}/${request}`;
  const evidence = `transcription-job-evidence/${song}/${request}`;
  let preparedName = null;
  const writes = new Set();
  function permitted(name, write) {
    const leaf = typeof name === 'string' && name.startsWith(evidence + '/') ? name.slice(evidence.length + 1) : '';
    const evidenceAllowed = /^(?:worker_started|raw_response|terminal|runtime_[a-f0-9]{64})\.json$/.test(leaf);
    if (!(evidenceAllowed || (!write && (name === config.manifestName || name === `${dispatch}/cancel_requested.json` || (preparedName && name === preparedName))))) throw error();
  }
  async function bounded(operation) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(error()); }, operationTimeoutMs); });
    try { return await Promise.race([operation(controller.signal), timeout]); } finally { clearTimeout(timer); }
  }
  async function read(name, { maxBytes = MAX } = {}) {
    permitted(name, false);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX) throw error();
    return bounded(async abortSignal => {
      let response;
      try { response = await container.getBlockBlobClient(name).download(0, maxBytes + 1, { abortSignal, maxRetryRequests: 0 }); }
      catch (e) { if (missing(e)) return null; throw error(); }
      const stream = response.readableStreamBody;
      const abort = () => stream?.destroy?.(error());
      abortSignal.addEventListener('abort', abort, { once: true });
      try {
        if (abortSignal.aborted) throw error();
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function' || !Number.isSafeInteger(response.contentLength) || response.contentLength < 1 || response.contentLength > maxBytes) throw error();
        let total = response.contentLength;
        if (response.contentRange !== undefined) {
          const match = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);
          if (!match || Number(match[1]) + 1 !== Number(match[2]) || Number(match[2]) !== total) throw error();
        }
        const chunks = []; let size = 0;
        for await (const chunk of stream) { size += chunk.length; if (size > maxBytes) throw error(); chunks.push(Buffer.from(chunk)); }
        if (size !== total || abortSignal.aborted) throw error();
        return Buffer.concat(chunks);
      } finally { abortSignal.removeEventListener('abort', abort); stream?.destroy?.(); }
    });
  }
  async function create(name, bytes, contentType = 'application/json') {
    permitted(name, true);
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX || contentType !== 'application/json') throw error();
    const operation = bounded(async abortSignal => {
      try {
        await container.getBlockBlobClient(name).uploadData(bytes, { abortSignal, conditions: { ifNoneMatch: '*' },
          blobHTTPHeaders: { blobContentType: contentType }, maxSingleShotSize: MAX, concurrency: 1 });
        return { created: true };
      } catch (e) { if (!createMayAlreadyExist(e)) throw error(); }
      const previous = await read(name, { maxBytes: MAX });
      if (!previous?.equals(bytes)) throw error();
      return { created: false };
    });
    writes.add(operation);
    try { return await operation; } finally { writes.delete(operation); }
  }
  return Object.freeze({ read, create,
    bindPrepared(name) {
      const expected = new RegExp(`^transcription-inputs/${song}/${request}/prepared-[a-f0-9]{64}\\.wav$`);
      if (preparedName !== null || !expected.test(name)) throw error();
      preparedName = name;
    },
    async drain() { await Promise.allSettled([...writes]); }
  });
}
