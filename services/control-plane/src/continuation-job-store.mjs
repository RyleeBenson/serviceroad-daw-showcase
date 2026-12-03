import { mkdir, readFile, writeFile, rename, unlink, link, opendir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256Hex, stableJson, requireUuid } from './domain.mjs';
import { CONTINUATION_ARCHIVE_MAX_BYTES, continuationArchiveKey, verifyContinuationArchive } from './continuation-job-archive.mjs';

const MAX_BYTES = 16 * 1024 * 1024;
const blobName = 'continuation-jobs/v1/ledger.json';
const conditionFailed = e => (e?.statusCode === 412 && e?.code === 'ConditionNotMet') || (e?.statusCode === 409 && e?.code === 'BlobAlreadyExists');

// One bounded CAS ledger is sufficient for the private, one-GPU Studio. No new
// queue service or SQL schema. Production never falls back to local persistence.
export function createContinuationJobStore({ production = true, rootDirectory, containerClient, storageAccount, storageContainer, credential } = {}) {
  let client = containerClient;
  async function container() {
    if (!client) {
      if (!/^[a-z0-9]{3,24}$/.test(storageAccount ?? '') || !storageContainer || !credential) throw new Error('Private continuation Blob configuration is required.');
      const { BlobServiceClient } = await import('@azure/storage-blob');
      client = new BlobServiceClient(`https://${storageAccount}.blob.core.windows.net`, credential).getContainerClient(storageContainer);
    }
    return client;
  }
  const blob = async () => (await container()).getBlockBlobClient(blobName);
  const file = () => { if (!rootDirectory || !path.isAbsolute(rootDirectory)) throw new Error('An absolute local continuation spool is required.'); return path.join(rootDirectory, 'ledger.json'); };
  async function readVersioned() {
    if (!production) { try { const bytes = await readFile(file()); if (bytes.length > MAX_BYTES) throw new Error('Continuation ledger exceeds its limit.'); return { value: JSON.parse(bytes), etag: sha256Hex(bytes) }; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
    let response;
    try { response = await (await blob()).download(0, MAX_BYTES + 1); } catch (e) { if (e.statusCode === 404 && e.code === 'BlobNotFound') return null; throw e; }
    const chunks = []; let length = 0;
    try {
      if (!response.etag || !response.readableStreamBody) throw new Error('Incomplete continuation ledger response.');
      if (response.contentRange) { const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange); if (!range || +range[1] + 1 !== +range[2] || +range[2] > MAX_BYTES) throw new Error('Incomplete continuation ledger range.'); }
      for await (const chunk of response.readableStreamBody) { length += chunk.length; if (length > MAX_BYTES) throw new Error('Continuation ledger exceeds its limit.'); chunks.push(chunk); }
      if (response.contentLength !== undefined && length !== response.contentLength) throw new Error('Incomplete continuation ledger body.');
      return { value: JSON.parse(Buffer.concat(chunks)), etag: response.etag };
    } finally { response.readableStreamBody?.destroy?.(); }
  }
  async function compareAndSwap(expectedEtag, value) {
    const bytes = Buffer.from(JSON.stringify(value));
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('Continuation ledger exceeds its limit.');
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
  function archivePrefix(rawKey) {
    const key = continuationArchiveKey(rawKey);
    return `continuation-jobs/v1/archive/${sha256Hex(key.ownerKey)}/${key.songId}/`;
  }
  function archiveName(key) { return `${archivePrefix(key)}${requireUuid(key.jobId, 'jobId')}.json`; }
  function archiveFile(key) { return path.join(path.dirname(file()), archiveName(key)); }
  async function readArchive(key) {
    const name = archiveName(key);
    let bytes;
    if (!production) {
      try { bytes = await readFile(archiveFile(key)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    } else {
      let response;
      try { response = await (await container()).getBlockBlobClient(name).download(0, CONTINUATION_ARCHIVE_MAX_BYTES + 1); }
      catch (error) { if (error.statusCode === 404 && error.code === 'BlobNotFound') return null; throw error; }
      const stream = response.readableStreamBody;
      try {
        if (!stream || !response.etag) throw new Error('Incomplete continuation archive response.');
        let total;
        if (response.contentRange !== undefined) {
          const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);
          if (!range || +range[1] + 1 !== +range[2] || +range[2] > CONTINUATION_ARCHIVE_MAX_BYTES) throw new Error('Incomplete continuation archive range.');
          total = +range[2];
        }
        const chunks = []; let size = 0;
        for await (const chunk of stream) {
          if (!(chunk instanceof Uint8Array)) throw new Error('Invalid continuation archive bytes.');
          size += chunk.length; if (size > CONTINUATION_ARCHIVE_MAX_BYTES) throw new Error('Continuation archive exceeds its bound.'); chunks.push(chunk);
        }
        if (!size || response.contentLength !== undefined && size !== response.contentLength || total !== undefined && size !== total) throw new Error('Incomplete continuation archive body.');
        bytes = Buffer.concat(chunks);
      } finally { stream?.destroy?.(); }
    }
    if (!bytes.length || bytes.length > CONTINUATION_ARCHIVE_MAX_BYTES) throw new Error('Continuation archive exceeds its bound.');
    return verifyContinuationArchive(JSON.parse(bytes), key);
  }
  async function writeArchive(key, value) {
    verifyContinuationArchive(value, key);
    const bytes = Buffer.from(stableJson(value)), name = archiveName(key);
    if (bytes.length > CONTINUATION_ARCHIVE_MAX_BYTES) throw new Error('Continuation archive exceeds its bound.');
    if (production) {
      try { await (await container()).getBlockBlobClient(name).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: 'application/json' } }); }
      catch (error) { if (!conditionFailed(error)) throw error; }
    } else {
      const target = archiveFile(key), temporary = `${target}.${randomUUID()}.tmp`;
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
        try { await link(temporary, target); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      } finally { await unlink(temporary).catch(() => {}); }
    }
    const retained = await readArchive(key);
    if (!retained || stableJson(retained) !== stableJson(value)) throw new Error('Immutable continuation archive conflicts or readback is missing.');
    return retained;
  }
  async function listArchives(key, { limit = 25, cursor = null } = {}) {
    const prefix = archivePrefix(key);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || cursor !== null && (typeof cursor !== 'string' || cursor.length > 8192)) throw new Error('Invalid continuation archive page.');
    if (production) {
      const pages = (await container()).listBlobsFlat({ prefix }).byPage({ maxPageSize: limit, ...(cursor ? { continuationToken: cursor } : {}) });
      const { value, done } = await pages.next(); if (done) return { jobIds: [], cursor: null };
      const jobIds = (value.segment?.blobItems ?? []).map(item => {
        if (!item.name.startsWith(prefix) || !item.name.endsWith('.json')) throw new Error('Continuation archive listing escaped its owner/Song.');
        return requireUuid(item.name.slice(prefix.length, -5), 'jobId');
      });
      if (jobIds.length > limit || value.continuationToken?.length > 8192) throw new Error('Continuation archive listing exceeded its bound.');
      return { jobIds, cursor: value.continuationToken || null };
    }
    if (cursor) requireUuid(cursor, 'cursor');
    let directory;
    try { directory = await opendir(path.dirname(archiveFile({ ...key, jobId: '00000000-0000-4000-8000-000000000000' }))); }
    catch (error) { if (error.code === 'ENOENT') return { jobIds: [], cursor: null }; throw error; }
    // Explicit development backend: bounded memory and scan budget. Production
    // uses provider pagination and does not enumerate the full archive.
    const ids = []; let scanned = 0;
    for await (const entry of directory) {
      if (++scanned > 10000) throw new Error('Local continuation archive scan exceeded its bound. Use the production paged backend.');
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
      const id = requireUuid(entry.name.slice(0, -5), 'jobId'); if (cursor && id <= cursor) continue;
      ids.push(id); ids.sort(); if (ids.length > limit + 1) ids.pop();
    }
    return { jobIds: ids.slice(0, limit), cursor: ids.length > limit ? ids[limit - 1] : null };
  }
  return { readVersioned, compareAndSwap, readArchive, writeArchive, listArchives };
}
