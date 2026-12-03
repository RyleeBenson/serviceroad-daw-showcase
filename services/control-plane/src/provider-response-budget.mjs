import { createHash } from 'node:crypto';
import { HttpError, stableJson, sha256Hex } from './domain.mjs';

// Independent transport/resource bounds, never conversions from output tokens.
export const LUNA_RESPONSE_JSON_MAX_BYTES = 16 * 1024 * 1024;
export const LUNA_RESPONSE_STREAM_MAX_BYTES = 64 * 1024 * 1024;
export const LUNA_TERMINAL_ARTIFACT_MAX_BYTES = 96 * 1024 * 1024;
export const LUNA_TERMINAL_RESPONSE_RESERVE_BYTES = 66 * 1024 * 1024;

// Same deterministic calculation is used before journal arming and in provider
// completion/failure guards. The 66 MiB covers an 8 MiB prefix with worst-case
// JSON escaping (48 MiB), a failed terminal response (16 MiB), bounded error
// records and metadata. Success terminal + parsed value uses at most 32 MiB.
// These are serialization bounds, never token conversions.
export function lunaTerminalArtifactReserveBytes(request) {
  const evidenceInputs = { input: request?.input ?? null, instructions: request?.instructions ?? null,
    schema: request?.schema ?? null, content: request?.content ?? null };
  return Math.min(LUNA_TERMINAL_ARTIFACT_MAX_BYTES, Buffer.byteLength(stableJson(evidenceInputs), 'utf8') + LUNA_TERMINAL_RESPONSE_RESERVE_BYTES);
}
const partialLimit = 8 * 1024 * 1024;

/** Read the body once with a byte bound BEFORE JSON/text buffering. A bounded
 * prefix on failure is diagnostics only and never a complete response receipt. */
export async function readLunaResponseText(response) {
  const reader = response?.body?.getReader?.();
  const iterator = !reader ? response?.body?.[Symbol.asyncIterator]?.() : null;
  if (!reader && !iterator) throw new HttpError(502, 'provider_response_unreadable', 'The provider did not return a readable response body.');
  const chunks = [], prefix = [], hash = createHash('sha256');
  let length = 0, prefixLength = 0, finished = false;
  const fail = (code, message, cause) => {
    const observation = { complete: false, receivedBytes: length, maximumBytes: LUNA_RESPONSE_JSON_MAX_BYTES,
      partialTruncated: length > prefixLength, observedBytesSha256: hash.copy().digest('hex') };
    const error = new HttpError(502, code, message, { providerResponseRead: observation });
    error.privateProviderResponseRead = { ...observation, partialText: Buffer.concat(prefix, prefixLength).toString('utf8') };
    if (cause) error.cause = cause;
    return error;
  };
  try {
    for (;;) {
      let next;
      try { next = reader ? await reader.read() : await iterator.next(); }
      catch (cause) { throw fail('provider_response_interrupted', 'The provider response could not be read completely. Its outcome remains unconfirmed.', cause); }
      if (next.done) { finished = true; break; }
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) throw fail('provider_response_unreadable', 'The provider response contained invalid byte data.');
      length += chunk.byteLength; hash.update(chunk);
      const keep = Math.min(partialLimit - prefixLength, chunk.byteLength);
      if (keep > 0) { prefix.push(Buffer.from(chunk.subarray(0, keep))); prefixLength += keep; }
      if (length > LUNA_RESPONSE_JSON_MAX_BYTES) throw fail('provider_response_resource_limit', 'The provider response exceeded its independent byte retention bound. Its complete outcome is unconfirmed; no automatic retry was started.');
      chunks.push(Buffer.from(chunk));
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)); }
    catch (cause) { throw fail('provider_response_invalid_utf8', 'The provider response contained invalid UTF-8 data.', cause); }
  } finally {
    if (!finished) {
      if (reader) { try { await reader.cancel(); } catch {} }
      else { try { await iterator.return?.(); } catch {} }
    }
    reader?.releaseLock?.();
  }
}

/** A fully read but unparseable/unretainable JSON body is not a confirmed model
 * completion. Preserve a bounded original prefix and full-body digest. */
export function lunaResponseFailureObservation(text) {
  const bytes = Buffer.from(text, 'utf8'), prefix = bytes.subarray(0, partialLimit);
  return { complete: false, transportBodyComplete: true, receivedBytes: bytes.length,
    maximumBytes: LUNA_RESPONSE_JSON_MAX_BYTES, partialTruncated: bytes.length > prefix.length,
    observedBytesSha256: sha256Hex(text), partialText: prefix.toString('utf8') };
}

/** Canonical serialization can grow relative to raw JSON (for example exponent
 * notation). Bound retained semantic objects as well as transport bytes. */
export function assertLunaResponseValue(value) {
  if (Buffer.byteLength(stableJson(value), 'utf8') > LUNA_RESPONSE_JSON_MAX_BYTES)
    throw new HttpError(502, 'provider_response_resource_limit', 'The canonical provider response exceeds its independent retention bound. Original bounded transport evidence is retained where available.');
  return value;
}

/** Final defense for the storage reservation invariant. Ordinary bounded wires
 * cannot reach this limit. If a future evidence field violates it, retain an
 * explicitly incomplete digest receipt rather than report a saved completion. */
export function assertLunaTerminalArtifact(artifact, { maximumBytes = LUNA_TERMINAL_ARTIFACT_MAX_BYTES } = {}) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < LUNA_TERMINAL_RESPONSE_RESERVE_BYTES || maximumBytes > LUNA_TERMINAL_ARTIFACT_MAX_BYTES) throw new Error('Invalid terminal artifact reservation.');
  const serialized = stableJson(artifact), length = Buffer.byteLength(serialized, 'utf8');
  if (length <= maximumBytes) return artifact;
  const source = artifact.evidence ?? {}, evidence = { outcome: source.dispatchedAt ? 'unknown' : 'not_dispatched',
    status: source.dispatchedAt ? null : 'not_dispatched', terminalArtifactRetention: 'resource_limit_exceeded',
    originalArtifactSha256: sha256Hex(serialized), originalArtifactBytes: length, maximumBytes };
  for (const key of ['correlationId','requestSha256','dispatchedAt','completedAt'])
    if (typeof source[key] === 'string' && source[key].length <= 128) evidence[key] = source[key];
  throw new HttpError(502, 'composer_terminal_artifact_resource_limit',
    'The provider artifact exceeded its retained-evidence bound. Its complete outcome is unconfirmed; the request was not repeated.', { evidence });
}
