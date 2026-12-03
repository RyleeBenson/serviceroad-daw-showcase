/** Bounded-memory, abortable local-file integrity. Never downloads missing files. */
import { open, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
const fail = code => Object.assign(new Error('Private renderer file qualification failed.'), { code });
const fields = ['dev','ino','size','mtimeNs','ctimeNs'];
const fingerprint = stat => Object.fromEntries(fields.map(k => [k, String(stat[k])]));
function sameStat(a, b) { return fields.every(k => String(a[k]) === String(b[k])); }
function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? fail('RENDERER_FILE_ABORTED'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
/** Import-only fs injection is for small offline fixtures, never CLI/config input. */
export async function hashVerifiedFile(path, expectedSha256, { signal, openImpl = open, lstatImpl = lstat } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0') || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '')) throw fail('RENDERER_FILE_CONFIG');
  signal?.throwIfAborted();
  const opening = openImpl(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let handle;
  try {
    handle = await abortable(opening, signal);
    const before = await abortable(handle.stat({ bigint: true }), signal);
    const pathBefore = await abortable(lstatImpl(path, { bigint: true }), signal);
    if (!before.isFile() || !pathBefore.isFile() || before.size <= 0n || !sameStat(before, pathBefore)) throw fail('RENDERER_FILE_CHANGED');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(128 * 1024);
    let position = 0;
    if (before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('RENDERER_FILE_CONFIG');
    const length = Number(before.size);
    while (position < length) {
      signal?.throwIfAborted();
      const want = Math.min(buffer.length, length - position);
      const result = await abortable(handle.read(buffer, 0, want, position), signal);
      if (!Number.isInteger(result.bytesRead) || result.bytesRead < 1 || result.bytesRead > want) throw fail('RENDERER_FILE_CHANGED');
      hash.update(buffer.subarray(0, result.bytesRead)); position += result.bytesRead;
    }
    const after = await abortable(handle.stat({ bigint: true }), signal);
    const pathAfter = await abortable(lstatImpl(path, { bigint: true }), signal);
    if (!after.isFile() || !pathAfter.isFile() || !sameStat(before, after) || !sameStat(before, pathAfter)) throw fail('RENDERER_FILE_CHANGED');
    signal?.throwIfAborted();
    const sha256 = hash.digest('hex');
    if (sha256 !== expectedSha256) throw fail('RENDERER_FILE_HASH');
    return Object.freeze({ path, sha256, bytes: position, stat: Object.freeze(fingerprint(after)) });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (/^RENDERER_FILE_/.test(error?.code ?? '')) throw error;
    throw fail('RENDERER_FILE_UNAVAILABLE');
  } finally {
    // Closing a stalled network filesystem handle must not defeat the deadline.
    // The supervisor still owns/kills this process if the kernel operation hangs.
    if (handle) {
      const closing = handle.close();
      if (signal?.aborted) void closing.catch(() => {});
      else await abortable(closing, signal);
    } else void Promise.resolve(opening).then(h => h.close()).catch(() => {});
  }
}
export async function assertFileUnchanged(record, { signal, lstatImpl = lstat } = {}) {
  signal?.throwIfAborted();
  let current;
  try { current = await abortable(lstatImpl(record.path, { bigint: true }), signal); }
  catch { if (signal?.aborted) throw signal.reason; throw fail('RENDERER_FILE_UNAVAILABLE'); }
  if (!current.isFile() || !sameStat(record.stat, current)) throw fail('RENDERER_FILE_CHANGED');
  signal?.throwIfAborted();
}
/** Proc metadata read without trusting stat size (procfs commonly reports zero). */
export async function readBoundedLocalFile(path, maxBytes, { signal, openImpl = open } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/') || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 ** 2) throw fail('RENDERER_FILE_CONFIG');
  signal?.throwIfAborted();
  const opening = openImpl(path, constants.O_RDONLY | constants.O_NOFOLLOW); let handle;
  try {
    handle = await abortable(opening, signal);
    const chunks = [], buffer = Buffer.allocUnsafe(Math.min(128 * 1024, maxBytes + 1)); let size = 0;
    for (;;) {
      signal?.throwIfAborted();
      const result = await abortable(handle.read(buffer, 0, Math.min(buffer.length, maxBytes + 1 - size), null), signal);
      if (!Number.isInteger(result.bytesRead) || result.bytesRead < 0 || result.bytesRead > buffer.length) throw fail('RENDERER_FILE_CHANGED');
      if (!result.bytesRead) break;
      size += result.bytesRead; if (size > maxBytes) throw fail('RENDERER_FILE_LIMIT');
      chunks.push(Buffer.from(buffer.subarray(0, result.bytesRead)));
    }
    return Buffer.concat(chunks, size);
  } catch (error) { if (signal?.aborted) throw signal.reason; if (/^RENDERER_FILE_/.test(error?.code ?? '')) throw error; throw fail('RENDERER_FILE_UNAVAILABLE'); }
  finally {
    if (handle) { const closing = handle.close(); if (signal?.aborted) void closing.catch(() => {}); else await abortable(closing, signal); }
    else void Promise.resolve(opening).then(h => h.close()).catch(() => {});
  }
}
