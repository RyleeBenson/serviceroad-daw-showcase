import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256Hex } from './domain.mjs';

const MAX_BYTES = 4 * 1024 * 1024;
const conditionFailed = e => (e?.statusCode === 412 && e?.code === 'ConditionNotMet') || (e?.statusCode === 409 && e?.code === 'BlobAlreadyExists');

// One bounded CAS ledger is sufficient for the private Studio. No new
// queue service or SQL schema. Production never falls back to local persistence.
export function createProductionJobStore({ production = true, rootDirectory, containerClient, storageAccount, storageContainer, credential, namespace = 'production-jobs' } = {}) {
  if (!['production-jobs', 'arrangement-render-jobs'].includes(namespace)) throw new Error('Unsupported durable job namespace.');
  const blobName = `${namespace}/v1/ledger.json`;
  let client = containerClient;
  async function blob() {
    if (!client) {
      if (!/^[a-z0-9]{3,24}$/.test(storageAccount ?? '') || !storageContainer || !credential) throw new Error('Private producer Blob configuration is required.');
      const { BlobServiceClient } = await import('@azure/storage-blob');
      client = new BlobServiceClient(`https://${storageAccount}.blob.core.windows.net`, credential).getContainerClient(storageContainer);
    }
    return client.getBlockBlobClient(blobName);
  }
  const file = () => { if (!rootDirectory || !path.isAbsolute(rootDirectory)) throw new Error('An absolute local producer spool is required.'); return path.join(rootDirectory, 'ledger.json'); };
  async function readVersioned() {
    if (!production) { try { const bytes = await readFile(file()); if (bytes.length > MAX_BYTES) throw new Error('Producer ledger exceeds its limit.'); return { value: JSON.parse(bytes), etag: sha256Hex(bytes) }; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
    let response;
    try { response = await (await blob()).download(0, MAX_BYTES + 1); } catch (e) { if (e.statusCode === 404 && e.code === 'BlobNotFound') return null; throw e; }
    const chunks = []; let length = 0;
    try {
      if (!response.etag || !response.readableStreamBody) throw new Error('Incomplete producer ledger response.');
      if (response.contentRange) { const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange); if (!range || +range[1] + 1 !== +range[2] || +range[2] > MAX_BYTES) throw new Error('Incomplete producer ledger range.'); }
      for await (const chunk of response.readableStreamBody) { length += chunk.length; if (length > MAX_BYTES) throw new Error('Producer ledger exceeds its limit.'); chunks.push(chunk); }
      if (response.contentLength !== undefined && length !== response.contentLength) throw new Error('Incomplete producer ledger body.');
      return { value: JSON.parse(Buffer.concat(chunks)), etag: response.etag };
    } finally { response.readableStreamBody?.destroy?.(); }
  }
  async function compareAndSwap(expectedEtag, value) {
    const bytes = Buffer.from(JSON.stringify(value));
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('Producer ledger exceeds its limit.');
    if (production) { try { await (await blob()).uploadData(bytes, { conditions: expectedEtag === null ? { ifNoneMatch: '*' } : { ifMatch: expectedEtag }, blobHTTPHeaders: { blobContentType: 'application/json' } }); return true; } catch (e) { if (conditionFailed(e)) return false; throw e; } }
    const target = file(); await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const lock = `${target}.lock`;
    try { await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const old = await readVersioned(); if ((old?.etag ?? null) !== expectedEtag) return false;
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true }); await rename(temporary, target); return true;
    } finally { await unlink(temporary).catch(() => {}); await unlink(lock); }
  }
  return { readVersioned, compareAndSwap };
}
