import { createHash } from 'node:crypto';
import { wavMetadata } from './wav.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL, parseAuthorTranscriptionResponse } from './audio-transcription-author-response.mjs';
import { AUTHOR_MULTIWINDOW_PROTOCOL, WHOLE_SOURCE_TRANSCRIPTION_POLICY, isAuthorTranscriptionProtocol } from './audio-transcription-policy.mjs';
export const AUDIO_TRANSCRIPTION_PROTOCOL = 'audio-cpp-sheetsage2-task-run-v1';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
const utf8 = bytes => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { if (error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') fail('Retained response is not valid UTF-8.'); throw error; }
};
const parseJson = text => {
  try { return JSON.parse(text); }
  catch (error) { if (error instanceof SyntaxError) fail('Retained response contains malformed JSON.'); throw error; }
};
function fail(message, code = 'TRANSCRIPTION_PROVIDER_INVALID') { const error = new Error(message); error.code = code; throw error; }
function decode(payload, maxBytes) {
  if (typeof payload !== 'string' || payload.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload)) fail('Artifact is not strict bounded base64.');
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== payload) fail('Artifact base64 is noncanonical or oversized.');
  return utf8(bytes);
}
function finiteTree(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) fail('Provider evidence contains non-finite numbers.');
  if (value && typeof value === 'object') for (const child of Object.values(value)) finiteTree(child);
}
export function parseAudioTranscriptionResponse(raw, { identity, preparedInput, maxTokens = 5120, maxArtifactBytes } = {}) {
  if (isAuthorTranscriptionProtocol(identity?.protocol)) return parseAuthorTranscriptionResponse(raw, { identity, preparedInput, maxArtifactBytes: maxArtifactBytes??12*1024**2 });
  maxArtifactBytes??=8*1024**2;
  if (!raw.complete || raw.status < 200 || raw.status >= 300) fail(`Transcription provider HTTP ${raw.status}; response retained.`, 'TRANSCRIPTION_PROVIDER_HTTP');
  const bytes = Buffer.from(raw.bodyBase64, 'base64');
  if (bytes.length !== raw.bytes || hash(bytes) !== raw.bodySha256) fail('Retained response integrity mismatch.');
  const result = parseJson(utf8(bytes)); finiteTree(result);
  if (!result || typeof result !== 'object' || Array.isArray(result) || result.language !== 'abc' || typeof result.text !== 'string' || !Array.isArray(result.artifacts)) fail('Provider response must declare ABC text and artifacts.');
  const score = result.artifacts.filter(a => a?.id === 'score'); const events = result.artifacts.filter(a => a?.id === 'events');
  if (score.length !== 1 || events.length !== 1) fail('Exactly one score and one events artifact are required.');
  const read = (artifact, format, mime, extension) => {
    if (artifact.kind !== 'custom' || artifact.meta?.format !== format || artifact.meta?.mime !== mime || artifact.meta?.extension !== extension) fail('Unsupported or contradictory artifact declaration.');
    return decode(artifact.payload, maxArtifactBytes);
  };
  const rawAbc = read(score[0], 'abc', 'text/vnd.abc', 'abc');
  if (rawAbc !== result.text) fail('ABC score artifact contradicts response text.');
  const timed = parseJson(read(events[0], 'sheetsage2-events-json', 'application/json', 'json')); finiteTree(timed);
  if (!timed || !Array.isArray(timed.events)) fail('Timed evidence must contain an events array.');
  for (const event of timed.events) {
    if (!event || typeof event !== 'object' || !Number.isFinite(event.time) || event.time < 0 || !Array.isArray(event.notes)) fail('Malformed timed event.');
    for (const note of event.notes) if (!note || !Number.isFinite(note.pitch) || !Number.isFinite(note.duration_steps) || note.duration_steps < 0 || (note.end_time !== undefined && !Number.isFinite(note.end_time))) fail('Malformed timed note.');
  }
  const warnings = [...(preparedInput?.receipt?.losses || []), 'human_review_required', 'confidence_not_calibrated', 'coverage_not_verified', 'native_serializer_parity_not_qualified'];
  if (!rawAbc.trim()) warnings.push('empty_abc');
  if (!timed.events.length) warnings.push('empty_timed_evidence');
  if (!timed.events.some(event => event.notes.length)) warnings.push('no_pitched_event_evidence');
  const body = rawAbc.split('\n').filter(line => !/^\s*(?:[A-Za-z]:|%)/.test(line)).join('\n').replace(/"[^"]*"|![^!]*!|\[[A-Za-z]:[^\]]*\]/g, '');
  if (!/[A-Ga-g]/.test(body)) warnings.push('all_rest_or_uninformative_abc');
  if (Number(score[0].meta.tokens) >= maxTokens || result.truncated === true || result.finish_reason === 'length') warnings.push('possible_token_truncation');
  return { rawAbc, provider: identity, usage: { reportedUsage: result.usage ?? null, reportedTiming: result.timing ?? null, lastWindowTokens: score[0].meta.tokens ?? null, lastWindowMemorySteps: score[0].meta.memory_steps ?? null, windows: score[0].meta.windows ?? null, tokenAccounting: 'last-window metadata is not total usage' },
    evidence: { schemaVersion: 1, protocol: AUDIO_TRANSCRIPTION_PROTOCOL, rawResponse: raw, response: result, timedEvents: timed, preparation: preparedInput?.receipt ?? null, observed: { language: result.language, artifactFormats: result.artifacts.map(a => a?.meta?.format ?? null), model: result.model ?? null }, claims: { binaryMidiProduced: false, waveformConditioning: false } },
    uncertainty: { confidence: null, reviewRequired: true, warnings, timeOrigin: 'seconds relative to selected crop', coverage: 'unknown' } };
}
/** Server-owned config only. This factory performs no health probe or model management. */
export function createAudioTranscriptionProvider(config = {}, { fetchImpl = globalThis.fetch } = {}) {
  if (config.enabled !== true) return { configured: false, identity: null, async transcribe() { fail('Audio transcription provider is disabled or unconfigured.', 'TRANSCRIPTION_PROVIDER_UNCONFIGURED'); } };
  if (![AUDIO_TRANSCRIPTION_PROTOCOL, AUTHOR_TRANSCRIPTION_PROTOCOL, AUTHOR_MULTIWINDOW_PROTOCOL].includes(config.protocol) || config.inlineWavQualified !== true || config.licenseStatus !== 'cleared-for-intended-use') fail('Provider protocol, inline-WAV qualification and intended-use license clearance must be explicitly configured.');
  if (isAuthorTranscriptionProtocol(config.protocol) && (config.modelId !== AUTHOR_TRANSCRIPTION_MODEL.repository || config.modelRepository !== AUTHOR_TRANSCRIPTION_MODEL.repository || config.modelRevision !== AUTHOR_TRANSCRIPTION_MODEL.revision || config.modelSha256 !== AUTHOR_TRANSCRIPTION_MODEL.sha256)) fail('Original-author protocol requires its qualified pinned model identity.');
  const endpoint = new URL(config.endpointBaseUrl);
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || (endpoint.pathname !== '/' && endpoint.pathname !== '')) fail('Provider endpoint must be an explicitly trusted HTTP(S) origin without credentials, query or path.');
  const configured = { endpointBaseUrl: endpoint.origin };
  for (const key of ['modelId', 'runtimeCommit', 'deploymentDigest', 'modelRepository', 'modelRevision', 'modelSha256', 'inlineWavQualified', 'licenseStatus']) {
    if (config[key] === undefined || config[key] === '') fail(`Missing pinned provider configuration: ${key}.`);
    if (!['inlineWavQualified'].includes(key) && (typeof config[key] !== 'string' || config[key].length > 512)) fail(`Invalid provider identity ${key}.`);
    configured[key] = config[key];
  }
  if (!/^[a-f0-9]{40}$/i.test(config.runtimeCommit) || !/^[a-f0-9]{40}$/i.test(config.modelRevision) || !/^sha256:[a-f0-9]{64}$/i.test(config.deploymentDigest) || !/^[a-f0-9]{64}$/i.test(config.modelSha256)) fail('Runtime commit, deployment digest and model references must be pinned.');
  const identity = freeze({ kind: isAuthorTranscriptionProtocol(config.protocol) ? 'sheetsage2_original_author' : 'audio_cpp_sheetsage2', protocol: config.protocol, configured, claims: { runtimeIdentityIndependentlyVerified: false, modelIdentityIndependentlyVerified: false, liveMusicalQualification: false } });
  const bounds = { maxPreparedBytes: 32 * 1024 ** 2, maxRequestBytes: 48 * 1024 ** 2, maxResponseBytes: 16 * 1024 ** 2, timeoutMs: 120000, maxTokens: 5120, ...config.limits };
  for (const [key, value] of Object.entries(bounds)) if (!Number.isSafeInteger(value) || value < 1) fail(`Invalid provider bound ${key}.`);
  if (bounds.maxTokens > 5120) fail('maxTokens exceeds the candidate embedded decoder context.');
  if (isAuthorTranscriptionProtocol(config.protocol) && bounds.maxTokens !== 5120) fail('Original-author protocol uses its pinned 5120-token limit; it does not accept inference parameter overrides.');
  return { configured: true, identity, async transcribe({ preparedInput, signal, onRawResponse } = {}) {
    const wav = preparedInput?.wavBytes; const receipt = preparedInput?.receipt;
    if (!Buffer.isBuffer(wav) || wav.length > bounds.maxPreparedBytes || hash(wav) !== receipt?.prepared?.sha256 || wav.length !== receipt.prepared.bytes) fail('Prepared WAV identity or byte bound mismatch.');
    if (identity.protocol === AUTHOR_MULTIWINDOW_PROTOCOL && receipt.sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY) fail('Whole-source protocol requires its exact prepared-input policy.');
    const metadata = wavMetadata(wav);
    if (metadata.channels !== 1 || metadata.sampleRateHz !== 24000 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(34) !== 16) fail('Prepared WAV must be PCM16 mono at 24 kHz.');
    const body = JSON.stringify({ model: identity.configured.modelId, request: { audio_base64: wav.toString('base64'), max_tokens: bounds.maxTokens } });
    if (Buffer.byteLength(body) > bounds.maxRequestBytes) fail('Transcription request byte limit exceeded.');
    const controller = new AbortController(); const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    let timer; const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); const error = new Error('Transcription provider timeout; remote execution may still be running.'); error.code = 'TRANSCRIPTION_PROVIDER_TIMEOUT'; reject(error); }, bounds.timeoutMs); });
    const operation = async () => {
      const response = await fetchImpl(new URL('/v1/tasks/run', endpoint), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body, signal: controller.signal, redirect: 'error' });
      const chunks = []; let count = 0; let exceeded = false;
      if (!response.body) fail('Provider response has no readable body.');
      const reader = response.body.getReader();
      try {
        while (true) { const { done, value } = await reader.read(); if (done) break;
          const chunk = Buffer.from(value); const room = bounds.maxResponseBytes - count;
          chunks.push(chunk.subarray(0, Math.max(0, room))); count += Math.min(chunk.length, Math.max(0, room));
          if (chunk.length > room) { exceeded = true; await reader.cancel(); break; }
        }
      } finally { reader.releaseLock(); }
      const bytes = Buffer.concat(chunks); const raw = { schemaVersion: 1, protocol: identity.protocol, status: response.status, contentType: response.headers.get('content-type'), bodyBase64: bytes.toString('base64'), bodySha256: hash(bytes), bytes: bytes.length, receivedAt: new Date().toISOString(), complete: !exceeded, truncated: exceeded };
      await onRawResponse?.(raw);
      if (exceeded) fail('Provider response exceeded byte bound; bounded prefix retained.', 'TRANSCRIPTION_PROVIDER_OVERSIZE');
      return parseAudioTranscriptionResponse(raw, { identity, preparedInput, maxTokens: bounds.maxTokens });
    };
    try { return await Promise.race([operation(), timeout]); } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  } };
}
