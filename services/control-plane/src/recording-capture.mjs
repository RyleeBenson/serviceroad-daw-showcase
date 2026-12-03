import { createHash } from 'node:crypto';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const RECORDING_CAPTURE_MAX_BYTES = 256 * 1024 * 1024;
export const RECORDING_CAPTURE_MAX_CHUNKS = 1200;
export const RECORDING_MANIFEST_CONTENT_TYPE = 'application/vnd.serviceroad.recording+json';
const fail = message => { throw new HttpError(400, 'invalid_recording_capture', message); };
const mismatch = message => { throw new HttpError(409, 'recording_capture_identity_mismatch', message); };
const object = (value, keys, label) => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${label} contains unsupported fields.`); };
const integer = (value, min, max, label) => { if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${label} is outside its exact bound.`); return value; };
const text = (value, max, label) => { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail(`${label} must be bounded plain text.`); return value; };
const digest = value => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('Recording hashes must be lowercase SHA-256.'); return value; };
const observation = (value, label) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) fail(`${label} must be a finite nonnegative observation.`); return value; };
const timestamp = value => { text(value, 64, 'Capture timestamp'); if (!Number.isFinite(Date.parse(value))) fail('Capture timestamps must be parseable observations.'); return value; };

/** This validates declared encoder observations; it does not establish microphone
 * authenticity, dropout-free capture, measured latency, or musical timing. */
export function validateRecordingCapture(value, songId) {
  songId = requireUuid(songId, 'songId');
  object(value, ['schemaVersion', 'kind', 'session', 'sourceAssetId', 'encodedSha256', 'completeCapture', 'chunkObservations', 'decoded', 'timingQualification'], 'Recording capture');
  if (value.schemaVersion !== 1 || value.kind !== 'recording_capture' || value.timingQualification !== 'input_latency_and_timeline_placement_unqualified') fail('Use the recording capture v1 observation contract.');
  const session = value.session;
  object(session, ['schemaVersion', 'id', 'songId', 'baseRevisionId', 'label', 'state', 'createdAt', 'endedAt', 'mimeType', 'chunkCount', 'byteCount', 'completeCapture', 'clockOriginMs', 'clock', 'input', 'placement', 'dropoutMeasurement', 'failure', 'recoveredFromSessionId'], 'Capture session');
  if (session.schemaVersion !== 1 || !['stopped', 'interrupted'].includes(session.state)) fail('Only a stopped or explicitly partial capture can be registered.');
  if (requireUuid(session.songId, 'session.songId') !== songId) fail('The capture belongs to a different Song.');
  const captureId = requireUuid(session.id, 'captureId'), baseRevisionId = requireUuid(session.baseRevisionId, 'baseRevisionId');
  text(session.label, 120, 'Capture label'); timestamp(session.createdAt); if (session.endedAt !== undefined) timestamp(session.endedAt);
  if (!/^audio\/(?:webm|mp4|ogg)(?:;[a-zA-Z0-9=.,_ -]{1,100})?$/.test(session.mimeType)) fail('The original encoded recording format is unsupported.');
  integer(session.chunkCount, 1, RECORDING_CAPTURE_MAX_CHUNKS, 'Chunk count'); integer(session.byteCount, 1, RECORDING_CAPTURE_MAX_BYTES, 'Encoded byte count');
  if (session.completeCapture !== undefined && typeof session.completeCapture !== 'boolean') fail('Capture completion must be explicitly boolean.');
  if (typeof value.completeCapture !== 'boolean' || value.completeCapture !== (session.state === 'stopped') || (session.completeCapture !== undefined && session.completeCapture !== value.completeCapture)) fail('Partial capture cannot claim a completed encoder stop.');
  if (session.clock !== 'performance_now_observation_only' || session.placement !== 'source_only_not_timeline_aligned' || session.dropoutMeasurement !== 'unqualified') fail('Input latency, placement and dropout measurements have not been qualified.');
  observation(session.clockOriginMs, 'Clock origin');
  if (session.failure !== undefined) text(session.failure, 2000, 'Capture failure');
  if (session.recoveredFromSessionId !== undefined) requireUuid(session.recoveredFromSessionId, 'recoveredFromSessionId');
  object(session.input, ['sampleRateHz', 'channels', 'reportedLatencySeconds', 'measuredLatencySeconds', 'echoCancellation', 'noiseSuppression', 'autoGainControl'], 'Input observations');
  if (session.input.measuredLatencySeconds !== null) fail('Measured input latency is not established by this capture route.');
  for (const [key, min, max] of [['sampleRateHz', 1, 768000], ['channels', 1, 64]]) if (session.input[key] !== null) integer(session.input[key], min, max, key);
  if (session.input.reportedLatencySeconds !== null) observation(session.input.reportedLatencySeconds, 'Reported latency');
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) if (session.input[key] !== null && typeof session.input[key] !== 'boolean') fail('Input processing settings are nullable boolean observations.');
  const sourceAssetId = requireUuid(value.sourceAssetId, 'sourceAssetId'); digest(value.encodedSha256);
  object(value.decoded, ['sampleRateHz', 'sampleCount', 'channels'], 'Decoded source identity');
  integer(value.decoded.sampleRateHz, 1, 768000, 'Decoded sample rate'); integer(value.decoded.sampleCount, 1, Number.MAX_SAFE_INTEGER, 'Decoded sample count'); integer(value.decoded.channels, 1, 64, 'Decoded channel count');
  if (!Array.isArray(value.chunkObservations) || value.chunkObservations.length !== session.chunkCount) fail('The complete retained chunk sequence is required.');
  let bytes = 0, observedAtMs = session.clockOriginMs;
  for (let i = 0; i < value.chunkObservations.length; i++) {
    const chunk = value.chunkObservations[i];
    object(chunk, ['sessionId', 'sequence', 'sha256', 'byteCount', 'observedAtMs', 'timecodeMs'], 'Chunk observation');
    if (requireUuid(chunk.sessionId, 'chunk.sessionId') !== captureId || chunk.sequence !== i) fail('Chunk identity and order must match the exact capture.');
    digest(chunk.sha256); bytes += integer(chunk.byteCount, 1, RECORDING_CAPTURE_MAX_BYTES, 'Chunk byte count');
    if (bytes > RECORDING_CAPTURE_MAX_BYTES) fail('The recording exceeds its encoded size bound.');
    observation(chunk.observedAtMs, 'Chunk delivery observation'); if (chunk.observedAtMs < observedAtMs) fail('Chunk delivery observations must remain in their recorded order.'); observedAtMs = chunk.observedAtMs;
    if (chunk.timecodeMs !== null) observation(chunk.timecodeMs, 'Encoder timecode observation');
  }
  if (bytes !== session.byteCount) fail('The declared chunk lengths do not equal the encoded original length.');
  const normalized = structuredClone(value);
  Object.assign(normalized.session, { id: captureId, songId, baseRevisionId }); normalized.sourceAssetId = sourceAssetId;
  normalized.chunkObservations.forEach(chunk => { chunk.sessionId = captureId; });
  if (normalized.session.recoveredFromSessionId) normalized.session.recoveredFromSessionId = normalized.session.recoveredFromSessionId.toLowerCase();
  if (Buffer.byteLength(stableJson(normalized)) > 1024 * 1024) fail('Capture observations exceed the manifest bound.');
  return normalized;
}

export function assertRecordingSourceIdentity(manifest, source) {
  const asset = source?.asset;
  if (!asset || String(asset.id).toLowerCase() !== manifest.sourceAssetId || source.role !== 'source') mismatch('The encoded original is not a source registered to this Song.');
  if (asset.sha256 !== manifest.encodedSha256 || asset.byteCount !== manifest.session.byteCount) mismatch('The source byte identity differs from the retained capture.');
  if (source.decodeSampleRateHz !== manifest.decoded.sampleRateHz || source.sampleCount !== manifest.decoded.sampleCount || asset.channels !== manifest.decoded.channels) mismatch('Decoded source identity differs from the registered original.');
  if (String(asset.contentType).split(';')[0].toLowerCase() !== manifest.session.mimeType.split(';')[0]) mismatch('The source container differs from the captured original format.');
  return true;
}

/** Bounded streaming check against actual encoded Blob bytes. Stream boundaries
 * need not coincide with encoder chunks. No decoded/re-encoded substitute passes. */
export async function verifyRecordingEncodedStream(manifest, stream) {
  if (!stream?.[Symbol.asyncIterator]) throw new HttpError(503, 'recording_capture_readback_pending', 'The original recording bytes are not available for verification.');
  const full = createHash('sha256'); let part = createHash('sha256'), index = 0, partBytes = 0, total = 0;
  for await (const input of stream) {
    if (!(input instanceof Uint8Array)) mismatch('The original stream did not provide encoded bytes.');
    const buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    total += buffer.length; if (total > manifest.session.byteCount || total > RECORDING_CAPTURE_MAX_BYTES) mismatch('The original stream exceeds its exact captured byte count.');
    full.update(buffer);
    let offset = 0;
    while (offset < buffer.length) {
      const chunk = manifest.chunkObservations[index]; if (!chunk) mismatch('The original contains bytes outside the retained chunk sequence.');
      const end = Math.min(buffer.length, offset + chunk.byteCount - partBytes);
      part.update(buffer.subarray(offset, end)); partBytes += end - offset; offset = end;
      if (partBytes === chunk.byteCount) {
        if (part.digest('hex') !== chunk.sha256) mismatch('An original encoded chunk differs from its retained SHA-256.');
        index++; partBytes = 0; part = createHash('sha256');
      }
    }
  }
  if (total !== manifest.session.byteCount || index !== manifest.chunkObservations.length || partBytes || full.digest('hex') !== manifest.encodedSha256) mismatch('The complete original bytes do not match the captured sequence.');
  return { encodedBytes: 'verified', chunkSequence: 'verified', decodedIdentity: 'matches_registered_source', completion: 'client_encoder_claim_only', timing: 'unqualified' };
}

export const recordingManifestBytes = manifest => Buffer.from(stableJson(manifest));
export const recordingManifestHash = manifest => sha256Hex(recordingManifestBytes(manifest));
