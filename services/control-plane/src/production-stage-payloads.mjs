import { createHash } from 'node:crypto';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { lunaTerminalArtifactReserveBytes } from './provider-response-budget.mjs';

// These are storage byte bounds, never token allowances. The head keeps the
// existing 16 MiB limit; a logical journal can span bounded immutable payloads.
export const STAGE_PAYLOAD_FORMAT = 'production-stage-json-chunks-v1';
export const STAGE_PAYLOAD_MAX_HEAD_BYTES = 16 * 1024 * 1024;
export const STAGE_PAYLOAD_INLINE_BYTES = STAGE_PAYLOAD_MAX_HEAD_BYTES;
export const STAGE_PAYLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
export const STAGE_PAYLOAD_MAX_LOGICAL_BYTES = 128 * 1024 * 1024;
export const STAGE_PAYLOAD_MAX_CHUNKS = STAGE_PAYLOAD_MAX_LOGICAL_BYTES / STAGE_PAYLOAD_CHUNK_BYTES;
export const STAGE_PAYLOAD_NAMESPACES = Object.freeze(['audio-plan-stages', 'delegated-composition-stages', 'coproducer-proposal-stages']);
const terminalMetadataBytes = 64 * 1024;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const fail = () => { throw new Error('The retained stage payload is missing, incomplete, or does not match its exact journal.'); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function scope({ namespace, songId, candidateId }) {
  if (!STAGE_PAYLOAD_NAMESPACES.includes(namespace)) fail();
  return { namespace, songId: requireUuid(songId, 'songId'), candidateId: requireUuid(candidateId, 'candidateId') };
}

/** Reserve the provider's proven serialized terminal-artifact bound while an
 * attempt is armed/dispatched. Checking every CAS (not just a stale preflight)
 * prevents concurrent journal updates from spending that terminal headroom.
 * Historical snapshots/predecessors are actual bytes, not active reservations.
 * A terminal save replaces the reservation with its exact serialized artifact.
 * No admission, recovery, request hash or logical proof field is modified. */
export function assertStageTerminalHeadroom(identity, value, logicalByteCount) {
  scope(identity);
  if (!Number.isSafeInteger(logicalByteCount) || logicalByteCount < 1 || logicalByteCount > STAGE_PAYLOAD_MAX_LOGICAL_BYTES) {
    throw new HttpError(413, 'composer_journal_capacity_exceeded', 'This saved Plan exceeds its bounded retained-history capacity. Its existing music and exact evidence remain saved.');
  }
  const live = [];
  const needsReservation = attempt => ['armed', 'dispatched'].includes(attempt?.status)
    || identity.namespace === 'coproducer-proposal-stages' && attempt?.status === 'received'
    || attempt?.status === 'outcome_unknown' && !object(attempt.failure);
  for (const attempt of Object.values(value.attempts ?? {})) if (needsReservation(attempt)) live.push(attempt);
  if (identity.namespace === 'audio-plan-stages') {
    for (const step of Object.values(value.steps ?? {})) {
      for (const attempt of Object.values(step?.music?.attempts ?? {})) if (needsReservation(attempt)) live.push(attempt);
    }
  }
  const reservedByteCount = live.reduce((total, attempt) => {
    const retainedArtifactBytes = identity.namespace === 'coproducer-proposal-stages' && attempt.wire
      ? Buffer.byteLength(stableJson({ wire: attempt.wire }), 'utf8') : 0;
    return total + Math.max(0, lunaTerminalArtifactReserveBytes(attempt.request) - retainedArtifactBytes) + terminalMetadataBytes;
  }, 0);
  if (logicalByteCount + reservedByteCount > STAGE_PAYLOAD_MAX_LOGICAL_BYTES) {
    throw new HttpError(413, 'composer_journal_capacity_exceeded', 'This saved Plan has reached the safe retained-history capacity for another model response. Its existing music and exact evidence remain saved.', {
      journalCapacity: { version: 'stage-terminal-reservation-v1', logicalByteCount, reservedByteCount,
        activeAttemptCount: live.length, maxLogicalByteCount: STAGE_PAYLOAD_MAX_LOGICAL_BYTES }
    });
  }
}

/** Names are always derived from a validated local scope and digest. A stored
 * manifest cannot supply a URL, container, path or different authority. The
 * sibling prefix intentionally stays outside existing journal list prefixes. */
export function stagePayloadName(identity, sha256) {
  const binding = scope(identity);
  if (!digest(sha256)) fail();
  return `${binding.namespace}-payloads/v1/${binding.songId}/${binding.candidateId}/${sha256}.bin`;
}

/** The caller writes the returned head only after every immutable put and its
 * exact-byte verification succeeds. A lost/raced head CAS leaves harmless
 * immutable payloads, never a head pointing at partially published content. */
export async function encodeStagePayloadHead(identity, logicalBytes, putImmutable) {
  const binding = scope(identity);
  if (!Buffer.isBuffer(logicalBytes) || !logicalBytes.length || logicalBytes.length > STAGE_PAYLOAD_MAX_LOGICAL_BYTES) {
    throw new Error('Stage journal exceeds its bounded logical storage limit.');
  }
  if (logicalBytes.length <= STAGE_PAYLOAD_INLINE_BYTES) return logicalBytes;
  const chunks = [], published = new Set();
  for (let offset = 0; offset < logicalBytes.length; offset += STAGE_PAYLOAD_CHUNK_BYTES) {
    const bytes = logicalBytes.subarray(offset, offset + STAGE_PAYLOAD_CHUNK_BYTES);
    const chunk = { index: chunks.length, byteCount: bytes.length, sha256: sha256Hex(bytes) };
    if (!published.has(chunk.sha256)) {
      await putImmutable(stagePayloadName(binding, chunk.sha256), bytes);
      published.add(chunk.sha256);
    }
    chunks.push(chunk);
  }
  return Buffer.from(stableJson({ storageFormat: STAGE_PAYLOAD_FORMAT, ...binding,
    logicalByteCount: logicalBytes.length, logicalSha256: sha256Hex(logicalBytes), chunks }));
}

/** Read-only hydration entry point for application and diagnostic readers.
 * getBytes must read the supplied derived name with the supplied maximum byte
 * count. No writes, provider calls, missing-part fallback or partial value are
 * permitted. The caller retains the original head ETag for compare-and-swap. */
export async function hydrateStagePayloadHead(identity, headBytes, getBytes) {
  if (!(headBytes instanceof Uint8Array) || !headBytes.length || headBytes.length > STAGE_PAYLOAD_MAX_HEAD_BYTES) fail();
  let head;
  try { head = JSON.parse(utf8.decode(headBytes)); } catch { fail(); }
  // Old inline logical v1/v2 (and their historical hashes) are unchanged. Any
  // unknown physical format fails closed instead of masquerading as a journal.
  if (!object(head) || !Object.hasOwn(head, 'storageFormat')) return head;
  const binding = scope(identity);
  if (!exactKeys(head, ['storageFormat', 'namespace', 'songId', 'candidateId', 'logicalByteCount', 'logicalSha256', 'chunks'])
      || head.storageFormat !== STAGE_PAYLOAD_FORMAT || head.namespace !== binding.namespace
      || head.songId !== binding.songId || head.candidateId !== binding.candidateId
      || !Number.isSafeInteger(head.logicalByteCount) || head.logicalByteCount < 1
      || head.logicalByteCount > STAGE_PAYLOAD_MAX_LOGICAL_BYTES || !digest(head.logicalSha256)
      || !Array.isArray(head.chunks) || head.chunks.length !== Math.ceil(head.logicalByteCount / STAGE_PAYLOAD_CHUNK_BYTES)
      || head.chunks.length > STAGE_PAYLOAD_MAX_CHUNKS) fail();
  // Validate all descriptors and the aggregate bound before allocating or
  // downloading any payload. Equal chunks are allowed at different positions;
  // index/size/order and the whole-journal digest authenticate that repetition.
  for (let index = 0; index < head.chunks.length; index++) {
    const chunk = head.chunks[index];
    if (!exactKeys(chunk, ['index', 'byteCount', 'sha256']) || chunk.index !== index || !digest(chunk.sha256)
        || chunk.byteCount !== Math.min(STAGE_PAYLOAD_CHUNK_BYTES, head.logicalByteCount - index * STAGE_PAYLOAD_CHUNK_BYTES)) fail();
  }
  const logicalBytes = Buffer.allocUnsafe(head.logicalByteCount), logicalHash = createHash('sha256');
  let offset = 0;
  for (const chunk of head.chunks) {
    const bytes = await getBytes(stagePayloadName(binding, chunk.sha256), chunk.byteCount);
    if (!Buffer.isBuffer(bytes) || bytes.length !== chunk.byteCount || sha256Hex(bytes) !== chunk.sha256) fail();
    bytes.copy(logicalBytes, offset); offset += bytes.length; logicalHash.update(bytes);
  }
  if (offset !== head.logicalByteCount || logicalHash.digest('hex') !== head.logicalSha256) fail();
  try { return JSON.parse(utf8.decode(logicalBytes)); } catch { fail(); }
}
