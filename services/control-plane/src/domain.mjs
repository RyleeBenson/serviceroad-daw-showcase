import {RAW_STYLE_POLICY,stylePolicyLimit} from './request-style-policy.mjs';
import { createHash, randomUUID } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const newId = () => randomUUID();
export const sha256Hex = value => createHash('sha256').update(value).digest('hex');
export function stableUuid(seed) {
  const bytes = createHash('sha256').update(String(seed)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function localImportRequestHash(evidence) {
  return sha256Hex(stableJson({
    projectId: evidence.projectId,
    songId: evidence.songId,
    sourceGenerationId: evidence.sourceGenerationId,
    requestJson: evidence.requestJson,
    submittedRequestSha256: evidence.submittedRequestSha256,
    receiptClaimHash: evidence.receiptClaimHash,
    sourceTimestamps: evidence.sourceTimestamps,
    timingEvidence: evidence.timingEvidence,
    sourceTrackClaims: evidence.sourceTrackClaims,
    takes: evidence.takes
  }));
}

export function requireUuid(value, field) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'invalid_request', `${field} must be a UUID.`);
  }
  return value.toLowerCase();
}

export function resolveImportSourceGenerationId(requestedId, trackSourceIds) {
  let resolved = String(requestedId || '').trim();
  if (resolved.length > 200) throw new HttpError(400, 'invalid_import', 'sourceGenerationId is too long.');
  for (const value of trackSourceIds) {
    const candidate = String(value || '').trim();
    if (candidate.length > 200) throw new HttpError(400, 'invalid_import', 'sourceGenerationId is too long.');
    if (!candidate) continue;
    if (resolved && candidate !== resolved) {
      throw new HttpError(400, 'mixed_generations', 'All imported Tracks must belong to the same source generation.');
    }
    resolved ||= candidate;
  }
  return resolved || null;
}

export function requireName(value, field = 'name') {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw new HttpError(400, 'invalid_request', `${field} must contain 1 to 200 characters.`);
  }
  return value.trim();
}

export function optionalExternalKey(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 240 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, 'invalid_request', 'externalKey must be at most 240 printable characters.');
  }
  return value;
}

const supportedOptions = new Set([
  'style', 'cot', 'guidance_scale', 'num_inference_steps',
  'semantic_min_tokens', 'semantic_max_tokens', 'abc'
]);

export function validateGenerationInput(body, idempotencyHeader, {stylePolicy=RAW_STYLE_POLICY}={}) {
  const maxStyleLength=stylePolicyLimit(stylePolicy);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', 'A JSON object is required.');
  }
  const projectId = requireUuid(body.projectId, 'projectId');
  const songId = requireUuid(body.songId, 'songId');
  const generationId = body.clientGenerationId == null ? null : requireUuid(body.clientGenerationId, 'clientGenerationId');
  const idempotencyKey = String(idempotencyHeader || body.idempotencyKey || '').trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    throw new HttpError(400, 'invalid_request', 'Idempotency-Key must contain 8 to 200 characters.');
  }
  const request = body.request;
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new HttpError(400, 'invalid_request', 'request must be an object.');
  }
  if (typeof request.lyrics !== 'string' || request.lyrics.trim().length === 0 || request.lyrics.length > 40000) {
    throw new HttpError(400, 'invalid_request', 'request.lyrics must contain 1 to 40000 characters.');
  }
  if (!Number.isSafeInteger(Number(request.seed)) || Number(request.seed) < 0 || Number(request.seed) >= 2 ** 63) {
    throw new HttpError(400, 'invalid_request', 'request.seed must be an integer in [0, 2^63).');
  }
  const options = request.options;
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new HttpError(400, 'invalid_request', 'request.options must be an object.');
  }
  const unknown = Object.keys(options).filter(key => !supportedOptions.has(key));
  if (unknown.length) {
    throw new HttpError(400, 'unsupported_option', 'Unknown YuE2 request option.', { options: unknown });
  }
  if (typeof options.style !== 'string' || options.style.trim().length === 0 || options.style.length > maxStyleLength) {
    throw new HttpError(400, 'invalid_request', `request.options.style must contain 1 to ${maxStyleLength} UTF-16 code units under Service Road request policy${stylePolicy===RAW_STYLE_POLICY?'':` (${stylePolicy})`}.`);
  }
  if (!['off', 'melody', 'full'].includes(options.cot)) {
    throw new HttpError(400, 'invalid_request', 'request.options.cot must be off, melody, or full.');
  }
  const guidance = Number(options.guidance_scale);
  const steps = Number(options.num_inference_steps);
  const minTokens = Number(options.semantic_min_tokens);
  const maxTokens = Number(options.semantic_max_tokens);
  if (!Number.isFinite(guidance) || guidance < 0 || guidance > 20) {
    throw new HttpError(400, 'invalid_request', 'guidance_scale must be in [0, 20].');
  }
  if (!Number.isInteger(steps) || steps < 1 || steps > 128) {
    throw new HttpError(400, 'invalid_request', 'num_inference_steps must be an integer in [1, 128].');
  }
  if (!Number.isInteger(minTokens) || !Number.isInteger(maxTokens) || minTokens < 0 || maxTokens < minTokens || maxTokens > 32768) {
    throw new HttpError(400, 'invalid_request', 'semantic token bounds must be ordered integers in [0, 32768].');
  }
  if (options.abc !== undefined && typeof options.abc !== 'string') {
    throw new HttpError(400, 'invalid_request', 'request.options.abc must be text when provided.');
  }
  if (options.abc !== undefined && !options.abc.trim()) {
    throw new HttpError(400, 'invalid_request', 'request.options.abc must not be empty when provided.');
  }
  if (options.abc !== undefined && options.cot === 'off') {
    throw new HttpError(400, 'invalid_request', 'request.options.abc requires cot to be melody or full.');
  }

  const normalizedRequest = {
    lyrics: request.lyrics,
    seed: Number(request.seed),
    options: {
      style: options.style,
      cot: options.cot,
      guidance_scale: guidance,
      num_inference_steps: steps,
      semantic_min_tokens: minTokens,
      semantic_max_tokens: maxTokens,
      ...(options.abc === undefined ? {} : { abc: options.abc })
    }
  };
  const requestHash = sha256Hex(stableJson({ projectId, songId, model: 'yue2-q4', request: normalizedRequest }));
  return { projectId, songId, generationId, idempotencyKey, request: normalizedRequest, requestHash };
}

export function rendererRequest(generationId, request, modelId = 'yue2-q4') {
  const identity = { model: modelId, client_generation_id: requireUuid(String(generationId), 'clientGenerationId'), request };
  const submittedRequestSha256 = sha256Hex(JSON.stringify(identity));
  return {
    ...identity,
    submitted_request_sha256: submittedRequestSha256,
    ...(request.options.abc ? { submitted_abc_sha256: sha256Hex(request.options.abc) } : {})
  };
}

function requireNumericSetting(actual, expected, label) {
  if (!Number.isFinite(Number(actual)) || Number(actual) !== Number(expected)) {
    throw new Error(`Renderer receipt ${label} differs from the submitted request.`);
  }
}

function assertReceiptSettings(receipt, request) {
  if (!request || typeof request !== 'object' || !request.options) return;
  const parsed = receipt.server_parsed_values;
  const effective = receipt.effective_yue2_settings;
  const options = request.options;
  for (const [key, expected] of [
    ['seed', request.seed],
    ['guidance_scale', options.guidance_scale],
    ['num_inference_steps', options.num_inference_steps],
    ['semantic_min_tokens', options.semantic_min_tokens],
    ['semantic_max_tokens', options.semantic_max_tokens]
  ]) {
    requireNumericSetting(parsed[key], expected, `server_parsed_values.${key}`);
    requireNumericSetting(effective[key], expected, `effective_yue2_settings.${key}`);
  }
  if (parsed.cot_mode !== options.cot || effective.cot_mode !== options.cot) {
    throw new Error('Renderer receipt COT mode differs from the submitted request.');
  }
  requireNumericSetting(effective.semantic_sampling?.min_tokens, options.semantic_min_tokens, 'effective_yue2_settings.semantic_sampling.min_tokens');
  requireNumericSetting(effective.semantic_sampling?.max_tokens, options.semantic_max_tokens, 'effective_yue2_settings.semantic_sampling.max_tokens');
  const abc = typeof options.abc === 'string' ? options.abc : '';
  const abcPresent = abc.length > 0;
  if (parsed.abc_present !== abcPresent || effective.abc_present !== abcPresent) {
    throw new Error('Renderer receipt ABC presence differs from the submitted request.');
  }
  const abcLength = Buffer.byteLength(abc, 'utf8');
  requireNumericSetting(parsed.abc_byte_length, abcLength, 'server_parsed_values.abc_byte_length');
  requireNumericSetting(effective.abc_byte_length, abcLength, 'effective_yue2_settings.abc_byte_length');
  const abcHash = abcPresent ? sha256Hex(abc) : null;
  if (abcHash && receipt.submitted_abc_sha256 !== abcHash) {
    throw new Error('Renderer receipt submitted ABC hash differs from the submitted ABC.');
  }
  if (!abcHash && receipt.submitted_abc_sha256) {
    throw new Error('Renderer receipt reports ABC input that was not submitted.');
  }
}

export function assertRendererReceipt(receipt, submittedRequestSha256, modelId, expectedRevision, expectedDigest, expectedRequest = null, expectedGenerationId = null) {
  if (!receipt || receipt.submitted_request_sha256 !== submittedRequestSha256) {
    throw new Error('Renderer receipt does not match the submitted request hash.');
  }
  if (receipt.model !== modelId || receipt.backend !== 'cuda') {
    throw new Error('Renderer receipt does not identify the expected CUDA YuE2 model.');
  }
  if (expectedRevision && receipt.renderer_revision !== expectedRevision) {
    throw new Error('Renderer revision differs from the pinned acceptance revision.');
  }
  if (expectedDigest && receipt.image_digest !== expectedDigest) {
    throw new Error('Renderer image digest differs from the pinned acceptance image.');
  }
  if (expectedGenerationId && requireUuid(String(receipt.client_generation_id || ''), 'Renderer receipt client generation ID') !== requireUuid(String(expectedGenerationId), 'Admitted generation ID')) {
    throw new Error('Renderer receipt client generation ID differs from the admitted generation.');
  }
  const parsed = receipt.server_parsed_values;
  const effective = receipt.effective_yue2_settings;
  if (!parsed || !effective) throw new Error('Renderer receipt is missing parsed/effective settings.');
  assertReceiptSettings(receipt, expectedRequest);
  return receipt;
}

function decodeBase64(value, label) {
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new Error(`Renderer ${label} has invalid base64.`);
  }
  return bytes;
}

function verifyClaimedBytes(bytes, descriptor, label) {
  if (!descriptor || typeof descriptor !== 'object') return;
  const claimedHash = descriptor.sha256 || descriptor.meta?.sha256 || null;
  if (claimedHash && (!/^[0-9a-f]{64}$/i.test(String(claimedHash)) || sha256Hex(bytes) !== String(claimedHash).toLowerCase())) {
    throw new Error(`Renderer ${label} SHA-256 claim does not match its bytes.`);
  }
  const claimedBytes = descriptor.bytes ?? descriptor.byte_count ?? descriptor.meta?.bytes ?? null;
  if (claimedBytes != null && (!Number.isSafeInteger(Number(claimedBytes)) || Number(claimedBytes) !== bytes.length)) {
    throw new Error(`Renderer ${label} byte-count claim does not match its bytes.`);
  }
}

export function parseRendererResponse(payload, expected = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Renderer returned a non-object JSON result.');
  }
  const artifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
  const decoded = artifacts.map(artifact => {
    if (!artifact || typeof artifact.payload !== 'string') return { artifact, bytes: null };
    const bytes = decodeBase64(artifact.payload, `artifact ${artifact.id || '(unknown)'}`);
    verifyClaimedBytes(bytes, artifact, `artifact ${artifact.id || '(unknown)'}`);
    return { artifact, bytes };
  });
  const receiptEntry = decoded.find(({ artifact }) => artifact?.id === 'generation_receipt' || artifact?.meta?.format === 'service-road-generation-receipt+json');
  const scoreEntry = decoded.find(({ artifact }) => artifact?.id === 'score' || artifact?.meta?.format === 'abc');
  const scoreTruncatedValue = scoreEntry?.artifact?.meta?.truncated;
  const generatedAbcTruncated = scoreTruncatedValue === true || scoreTruncatedValue === 'true'
    ? true
    : scoreTruncatedValue === false || scoreTruncatedValue === 'false' ? false : null;
  if (!receiptEntry?.bytes) throw new Error('Renderer did not return the server generation receipt artifact.');
  let receipt;
  try { receipt = JSON.parse(receiptEntry.bytes.toString('utf8')); }
  catch { throw new Error('Renderer receipt artifact is not valid JSON.'); }
  assertRendererReceipt(receipt, expected.submittedRequestSha256, expected.modelId, expected.revision, expected.digest, expected.request, expected.generationId);

  const audioOutputs = [];
  if (typeof payload.audio === 'string') {
    const audio = decodeBase64(payload.audio, 'audio');
    verifyClaimedBytes(audio, { sha256: payload.audio_sha256, bytes: payload.audio_bytes }, 'audio output');
    audioOutputs.push({ id: 'main', bytes: audio, sampleRate: Number(payload.sample_rate || 0), channels: Number(payload.channels || 0) });
  }
  for (const [index, output] of (Array.isArray(payload.named_audio_outputs) ? payload.named_audio_outputs : []).entries()) {
    if (!output || typeof output.audio !== 'string') throw new Error(`Renderer named audio output ${index} is malformed.`);
    const audio = decodeBase64(output.audio, `named audio output ${index}`);
    verifyClaimedBytes(audio, output, `named audio output ${index}`);
    audioOutputs.push({ id: String(output.id || `output-${index + 1}`), bytes: audio, sampleRate: Number(output.sample_rate || 0), channels: Number(output.channels || 0) });
  }
  if (!audioOutputs.length) throw new Error('Renderer returned no WAV audio.');
  return {
    receipt,
    receiptBytes: receiptEntry.bytes,
    scoreBytes: scoreEntry?.bytes || null,
    generatedAbcTruncated,
    audioOutputs,
    timing: payload.timing || payload.runtime || null
  };
}
