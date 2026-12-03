import { AUTHOR_MULTIWINDOW_PROTOCOL, AUTHOR_MULTIWINDOW_MAX_SECONDS, WHOLE_SOURCE_TRANSCRIPTION_POLICY, isAuthorTranscriptionProtocol } from './audio-transcription-policy.mjs';
import { audioTranscriptionAttemptIdentity } from './audio-transcription-identity.mjs';
import { AUTHOR_TRANSCRIPTION_PROTOCOL } from './audio-transcription-author-response.mjs';
import { createAudioTranscriptionProvider } from './audio-transcription-provider.mjs';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const TRANSCRIPTION_JOB_TRANSPORT = 'azure-containerapps-job-blob-v1';
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PREPARED_BYTES = 32 * 1024 ** 2;
const MAX_RESPONSE_BYTES = 16 * 1024 ** 2;
const MAX_RECORD_BYTES = 60 * 1024 ** 2;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => sha256Hex(stableJson(value));
const invalid = () => Object.assign(new Error('Transcription job input or retained evidence failed validation.'), { code: 'TRANSCRIPTION_JOB_INVALID' });
const failure = code => Object.assign(new Error('Transcription job could not retain its execution evidence.'), { code });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => stableJson(a) === stableJson(b);
function check(value, depth = 0, seen = new Set()) {
  if (depth > 64) throw invalid();
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return;
  if (typeof value !== 'object' || seen.has(value) || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) throw invalid();
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw invalid();
    check(value[key], depth + 1, seen);
  }
  seen.delete(value);
}
function bytesFor(value, maxBytes = MAX_RECORD_BYTES) {
  check(value);
  const bytes = Buffer.from(stableJson(value));
  if (bytes.length > maxBytes) throw invalid();
  return bytes;
}
function readJson(bytes, maxBytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) throw invalid();
  let parsed;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalid(); }
  if (!object(parsed) || !bytes.equals(bytesFor(parsed, maxBytes))) throw invalid();
  return parsed;
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function uuid(value) { try { if (requireUuid(value, 'identity') !== value) throw invalid(); } catch { throw invalid(); } }
function exactKeys(value, keys) { if (!object(value) || !same(Object.keys(value).sort(), [...keys].sort())) throw invalid(); }
function integerString(value) { return typeof value === 'string' && /^(0|[1-9]\d{0,15})$/.test(value); }

/** The manifest is server-authored, hash-addressed and canonical. It is never a
 * client-selected file/URL, a new provider configuration, or source decode proof. */
export function validateTranscriptionJobManifest(manifestBytes, manifestSha256) {
  if (!digest(manifestSha256) || !Buffer.isBuffer(manifestBytes) || manifestBytes.length > MAX_MANIFEST_BYTES || sha256Hex(manifestBytes) !== manifestSha256) throw invalid();
  const manifest = readJson(manifestBytes, MAX_MANIFEST_BYTES);
  exactKeys(manifest, ['schemaVersion', 'transport', 'identity', 'inputSha256', 'claimNonce', 'prepared', 'providerIdentity', 'preparation', 'jobResourceId', 'imageDigest']);
  if (manifest.schemaVersion !== 1 || manifest.transport !== TRANSCRIPTION_JOB_TRANSPORT) throw invalid();
  let identity;
  try { identity = audioTranscriptionAttemptIdentity(manifest.identity); } catch { throw invalid(); }
  if (!same(identity, manifest.identity) || !digest(manifest.inputSha256) || hash(identity) !== manifest.inputSha256) throw invalid();
  uuid(manifest.claimNonce);
  if (typeof manifest.jobResourceId !== 'string' || !/^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/jobs\/[a-z][a-z0-9-]{0,62}$/.test(manifest.jobResourceId)) throw invalid();
  uuid(manifest.jobResourceId.split('/')[2]);
  if (typeof manifest.imageDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(manifest.imageDigest)) throw invalid();
  const provider = manifest.providerIdentity, preparation = manifest.preparation;
  if (!object(provider) || !isAuthorTranscriptionProtocol(provider.protocol) || identity.options.transport !== TRANSCRIPTION_JOB_TRANSPORT || !object(provider.configured) || !object(preparation) || preparation.schemaVersion !== 1 ||
      hash(provider) !== identity.providerConfigSha256 || !same(provider, identity.options.providerIdentity) ||
      identity.options.protocol !== provider.protocol || !same(preparation, identity.options.preparation) ||
      hash(preparation) !== identity.options.inputReceiptSha256 || provider.configured.deploymentDigest !== manifest.imageDigest) throw invalid();
  const wholeSource = provider.protocol === AUTHOR_MULTIWINDOW_PROTOCOL;
  if (wholeSource && (identity.options.sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY || preparation.sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY)) throw invalid();
  let endpoint;
  try { endpoint = new URL(provider.configured.endpointBaseUrl); } catch { throw invalid(); }
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' ||
      endpoint.origin !== provider.configured.endpointBaseUrl) throw invalid();
  // Validate all existing provider pins and qualifications without making a request.
  let checkedProvider;
  try { checkedProvider = createAudioTranscriptionProvider({ ...provider.configured, enabled: true, protocol: provider.protocol }); } catch { throw invalid(); }
  if (!same(checkedProvider.identity, provider)) throw invalid();
  const { selection, decodedAudio } = identity;
  if (!integerString(selection.startSample) || !integerString(selection.endSample) || !integerString(decodedAudio.sampleCount) ||
      !Number.isSafeInteger(selection.sampleRateHz) || selection.sampleRateHz < 1 || selection.sampleRateHz !== decodedAudio.sampleRateHz ||
      BigInt(selection.startSample) >= BigInt(selection.endSample) || BigInt(selection.endSample) > BigInt(decodedAudio.sampleCount) ||
      (decodedAudio.channels !== undefined && (!Number.isSafeInteger(decodedAudio.channels) || decodedAudio.channels < 1 || decodedAudio.channels > 8))) throw invalid();
  const duration = Number(BigInt(selection.endSample) - BigInt(selection.startSample)) / selection.sampleRateHz;
  if (duration > (wholeSource ? AUTHOR_MULTIWINDOW_MAX_SECONDS : 300) || duration * 24000 <= 2048 || preparation.sourceSha256 !== identity.sourceSha256 ||
      preparation.sourceAsset?.sha256 !== identity.sourceSha256 || preparation.sourceAsset?.songId !== identity.songId ||
      !same(preparation.selection, selection) || !same(preparation.decodedSource, decodedAudio) ||
      preparation.originalPreserved !== true || preparation.timeOrigin !== 'relative-to-exact-source-selection') throw invalid();
  if (preparation.selectionHash !== hash({ sourceAsset: preparation.sourceAsset, sourceSha256: preparation.sourceSha256, selection, decodedSource: decodedAudio })) throw invalid();
  exactKeys(manifest.prepared, ['name', 'sha256', 'byteCount']);
  const prepared = manifest.prepared, receipt = preparation.prepared;
  if (!digest(prepared.sha256) || !Number.isSafeInteger(prepared.byteCount) || prepared.byteCount < 44 || prepared.byteCount > MAX_PREPARED_BYTES ||
      prepared.name !== `transcription-inputs/${identity.songId}/${identity.requestId}/prepared-${prepared.sha256}.wav` ||
      !object(receipt) || receipt.sha256 !== prepared.sha256 || receipt.bytes !== prepared.byteCount ||
      receipt.sampleRateHz !== 24000 || receipt.channels !== 1 || receipt.contentType !== 'audio/wav' || receipt.format !== 'wav-pcm-s16le' ||
      !integerString(receipt.sampleCount) || Number(receipt.sampleCount) <= 2048 || Number(receipt.sampleCount) > (wholeSource ? AUTHOR_MULTIWINDOW_MAX_SECONDS * 24000 : 7200000) ||
      Number(receipt.sampleCount) * 2 + 44 !== prepared.byteCount) throw invalid();
  const retained = preparation.retainedArtifacts?.prepared;
  if (!object(retained) || retained.name !== prepared.name || retained.sha256 !== prepared.sha256 || retained.byteCount !== prepared.byteCount || retained.contentType !== 'audio/wav') throw invalid();
  return freeze(manifest);
}
function checkedWav(bytes, manifest) {
  const receipt = manifest.preparation.prepared;
  // Preparation produces exactly the canonical 44-byte PCM header. Accept no
  // alternate chunk layout, hidden trailing bytes, or mismatched declared data.
  if (!Buffer.isBuffer(bytes) || bytes.length !== manifest.prepared.byteCount || sha256Hex(bytes) !== manifest.prepared.sha256 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      bytes.readUInt32LE(16) !== 16 || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== 24000 ||
      bytes.readUInt32LE(28) !== 48000 || bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16 || bytes.toString('ascii', 36, 40) !== 'data' ||
      bytes.readUInt32LE(40) !== bytes.length - 44 || (bytes.length - 44) / 2 !== Number(receipt.sampleCount)) throw invalid();
  return Buffer.from(bytes);
}
function checkedRaw(raw, protocol) {
  const bytes = bytesFor(raw);
  if (!object(raw) || raw.schemaVersion !== 1 || raw.protocol !== protocol || !Number.isSafeInteger(raw.status) || raw.status < 100 || raw.status > 599 ||
      !(raw.contentType === null || (typeof raw.contentType === 'string' && raw.contentType.length <= 1024)) ||
      !Number.isSafeInteger(raw.bytes) || raw.bytes < 0 || raw.bytes > MAX_RESPONSE_BYTES || !digest(raw.bodySha256) ||
      typeof raw.bodyBase64 !== 'string' || raw.bodyBase64.length > Math.ceil(MAX_RESPONSE_BYTES / 3) * 4 ||
      typeof raw.complete !== 'boolean' || typeof raw.truncated !== 'boolean' || raw.complete === raw.truncated ||
      typeof raw.receivedAt !== 'string' || !Number.isFinite(Date.parse(raw.receivedAt))) throw invalid();
  const body = Buffer.from(raw.bodyBase64, 'base64');
  if (body.toString('base64') !== raw.bodyBase64 || body.length !== raw.bytes || sha256Hex(body) !== raw.bodySha256) throw invalid();
  return JSON.parse(bytes.toString('utf8'));
}

/** Single inference winner, including process restarts and lost create receipts.
 * The caller supplies a private immutable store and runs the author HTTP runtime
 * on loopback. This module has no Azure identity, listener, process or retry loop.
 * create() MUST atomically use if-none-match and distinguish the winning create.
 * A throw or created:false NEVER authorizes inference, even for identical bytes. */
export async function runTranscriptionJob({ manifestBytes, manifestSha256, executionName, store, providerFactory = createAudioTranscriptionProvider, signal } = {}) {
  const manifest = validateTranscriptionJobManifest(manifestBytes, manifestSha256);
  if (typeof executionName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}$/.test(executionName) ||
      typeof store?.read !== 'function' || typeof store?.create !== 'function' || typeof providerFactory !== 'function') throw invalid();
  async function read(name, options) {
    try { return await store.read(name, options); } catch { throw failure('TRANSCRIPTION_JOB_STORAGE_UNAVAILABLE'); }
  }
  const prefix = `transcription-job-evidence/${manifest.identity.songId}/${manifest.identity.requestId}`;
  const names = { started: `${prefix}/worker_started.json`, raw: `${prefix}/raw_response.json`, terminal: `${prefix}/terminal.json`,
    cancelled: `transcription-dispatch/${manifest.identity.songId}/${manifest.identity.requestId}/cancel_requested.json` };
  const binding = { schemaVersion: 1, transport: manifest.transport, identity: manifest.identity, inputSha256: manifest.inputSha256,
    claimNonce: manifest.claimNonce, manifestSha256, jobResourceId: manifest.jobResourceId, imageDigest: manifest.imageDigest };
  function checkedRecord(bytes, owner) {
    const record = readJson(bytes, MAX_RECORD_BYTES);
    for (const [key, value] of Object.entries(binding)) if (!same(record[key], value)) throw invalid();
    if (typeof record.executionName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}$/.test(record.executionName) || (owner && record.executionName !== owner)) throw invalid();
    return record;
  }
  async function existing() {
    let startedBytes = await read(names.started, { maxBytes: MAX_MANIFEST_BYTES });
    const terminalBytes = await read(names.terminal, { maxBytes: MAX_RECORD_BYTES });
    const rawBytes = await read(names.raw, { maxBytes: MAX_RECORD_BYTES });
    if (!startedBytes && (terminalBytes || rawBytes)) startedBytes = await read(names.started, { maxBytes: MAX_MANIFEST_BYTES });
    if (!startedBytes) { if (terminalBytes || rawBytes) throw invalid(); return null; }
    const started = checkedRecord(startedBytes);
    if (started.status !== 'worker_started') throw invalid();
    if (rawBytes) checkedRaw(checkedRecord(rawBytes, started.executionName).rawResponse, manifest.providerIdentity.protocol);
    if (terminalBytes) {
      const terminal = checkedRecord(terminalBytes, started.executionName);
      if (!['complete', 'failed', 'cancelled'].includes(terminal.status)) throw invalid();
      if (typeof terminal.hasRawResponse !== 'boolean' || typeof terminal.inferenceMayHaveRun !== 'boolean' ||
          (terminal.hasRawResponse && !rawBytes) || (terminal.status === 'complete' && (!terminal.hasRawResponse || !Object.hasOwn(terminal, 'outcome')))) throw invalid();
      return { ...terminal, recovered: true };
    }
    return { ...started, status: 'outcome_unknown', recovered: true };
  }
  async function cancellationRequested() {
    const bytes = await read(names.cancelled, { maxBytes: MAX_MANIFEST_BYTES });
    if (!bytes) return false;
    const record = readJson(bytes, MAX_MANIFEST_BYTES);
    for (const key of ['schemaVersion', 'transport', 'identity', 'inputSha256', 'claimNonce', 'manifestSha256']) {
      if (!same(record[key], binding[key])) throw invalid();
    }
    return true;
  }
  const previous = await existing();
  if (previous) return previous;
  const wavBytes = checkedWav(await read(manifest.prepared.name, { maxBytes: MAX_PREPARED_BYTES }), manifest);
  const cancelledBeforeClaim = await cancellationRequested();
  const started = { ...binding, executionName, status: 'worker_started' };
  let claim;
  try { claim = await store.create(names.started, bytesFor(started, MAX_MANIFEST_BYTES), 'application/json'); }
  catch {
    // Reading equal bytes after a thrown create cannot prove this invocation won.
    const saved = await existing();
    if (saved) return saved;
    throw failure('TRANSCRIPTION_JOB_CLAIM_UNCERTAIN');
  }
  if (claim?.created !== true) {
    const saved = await existing();
    if (saved) return saved;
    throw failure('TRANSCRIPTION_JOB_CLAIM_UNCERTAIN');
  }
  const owned = { ...binding, executionName };
  let rawResponseRetained = false, providerInvoked = false, acceptingRaw = true, phase = 'provider';
  async function retain(name, record) {
    const bytes = bytesFor(record);
    try {
      const result = await store.create(name, bytes, 'application/json');
      if (typeof result?.created !== 'boolean') throw failure('TRANSCRIPTION_JOB_RETENTION_UNCERTAIN');
    } catch {
      // For evidence writes only, an exact readback resolves lost acknowledgement.
      const saved = await read(name, { maxBytes: MAX_RECORD_BYTES });
      if (!Buffer.isBuffer(saved) || !saved.equals(bytes)) throw failure('TRANSCRIPTION_JOB_RETENTION_UNCERTAIN');
    }
  }
  async function terminal(fields) {
    const record = { ...owned, ...fields, hasRawResponse: rawResponseRetained, inferenceMayHaveRun: providerInvoked };
    await retain(names.terminal, record);
    return { ...record, recovered: false };
  }
  try {
    if (cancelledBeforeClaim || signal?.aborted || await cancellationRequested()) return await terminal({ status: 'cancelled', failure: { code: 'transcription_job_cancelled', phase: 'before_provider' } });
    const provider = await providerFactory({ ...manifest.providerIdentity.configured, enabled: true, protocol: manifest.providerIdentity.protocol });
    if (provider?.configured !== true || typeof provider.transcribe !== 'function' || !same(provider.identity, manifest.providerIdentity)) throw invalid();
    if (signal?.aborted || await cancellationRequested()) return await terminal({ status: 'cancelled', failure: { code: 'transcription_job_cancelled', phase: 'before_provider' } });
    providerInvoked = true;
    const result = await provider.transcribe({ preparedInput: { wavBytes, receipt: manifest.preparation }, signal,
      onRawResponse: async raw => {
        if (!acceptingRaw) throw failure('TRANSCRIPTION_JOB_ALREADY_SETTLED');
        phase = 'raw_retention';
        const rawResponse = checkedRaw(raw, manifest.providerIdentity.protocol);
        await retain(names.raw, { ...owned, rawResponse });
        rawResponseRetained = true;
        phase = 'provider';
      } });
    acceptingRaw = false;
    if (!rawResponseRetained) throw failure('TRANSCRIPTION_JOB_RAW_MISSING');
    // Known notation/inference failures are complete retained provider outcomes.
    // Their result.outcome still prevents importing unusable notation.
    phase = 'terminal_retention';
    const outcome = result?.outcome ? Object.fromEntries(['inference', 'notation', 'import', 'usable', 'originalAbcAvailable']
      .filter(key => Object.hasOwn(result.outcome, key)).map(key => [key, result.outcome[key]])) : null;
    if (outcome && ((!['complete', 'failed'].includes(outcome.inference)) || !['native', 'derived', 'failed'].includes(outcome.notation) ||
        typeof outcome.usable !== 'boolean' || (outcome.import !== undefined && !['parsed', 'unsupported', 'not_available'].includes(outcome.import)) ||
        (outcome.originalAbcAvailable !== undefined && typeof outcome.originalAbcAvailable !== 'boolean'))) throw invalid();
    return await terminal({ status: 'complete', outcome });
  } catch {
    acceptingRaw = false;
    // Never include exception messages, stack traces, paths or provider bodies.
    // AbortError is only cancellation when the supplied signal confirms it.
    const cancelled = signal?.aborted === true;
    const fields = { status: cancelled ? 'cancelled' : 'failed', failure: {
      code: cancelled ? 'transcription_job_cancelled' : 'transcription_job_failed', phase,
      retryPermitted: false } };
    try { return await terminal(fields); } catch { throw failure('TRANSCRIPTION_JOB_RETENTION_UNCERTAIN'); }
  }
}
