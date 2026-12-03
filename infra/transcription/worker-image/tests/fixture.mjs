import assert from 'node:assert/strict';
import { createAudioTranscriptionProvider } from '../../../../services/control-plane/src/audio-transcription-provider.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL } from '../../../../services/control-plane/src/audio-transcription-author-response.mjs';
import { TRANSCRIPTION_JOB_TRANSPORT } from '../../../../services/control-plane/src/audio-transcription-job-worker.mjs';
import { sha256Hex, stableJson } from '../../../../services/control-plane/src/domain.mjs';
const songId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const claimNonce = '33333333-3333-4333-8333-333333333333';
const hash = value => sha256Hex(stableJson(value));
const clone = value => JSON.parse(JSON.stringify(value));
function wav() {
  const bytes = Buffer.alloc(44 + 12000 * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}
const config = { enabled: true, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, endpointBaseUrl: 'http://127.0.0.1:8791', modelId: AUTHOR_TRANSCRIPTION_MODEL.repository,
  runtimeCommit: 'a'.repeat(40), deploymentDigest: `sha256:${'b'.repeat(64)}`, modelRepository: AUTHOR_TRANSCRIPTION_MODEL.repository,
  modelRevision: AUTHOR_TRANSCRIPTION_MODEL.revision, modelSha256: AUTHOR_TRANSCRIPTION_MODEL.sha256, inlineWavQualified: true, licenseStatus: 'cleared-for-intended-use' };
function fixture() {
  const wavBytes = wav(), preparedSha = sha256Hex(wavBytes);
  const providerIdentity = createAudioTranscriptionProvider(config).identity;
  const selection = { startSample: '12000', endSample: '36000', sampleRateHz: 48000 };
  const decodedSource = { sampleCount: '48000', sampleRateHz: 48000, channels: 2 };
  const sourceAsset = { songId, assetId: '44444444-4444-4444-8444-444444444444', sha256: 'e'.repeat(64), contentType: 'audio/wav' };
  const prepared = { name: `transcription-inputs/${songId}/${requestId}/prepared-${preparedSha}.wav`, sha256: preparedSha, byteCount: wavBytes.length };
  const preparation = { schemaVersion: 1, sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource,
    selectionHash: hash({ sourceAsset, sourceSha256: sourceAsset.sha256, selection, decodedSource }),
    prepared: { sha256: preparedSha, bytes: wavBytes.length, contentType: 'audio/wav', sampleRateHz: 24000, channels: 1, sampleCount: '12000', format: 'wav-pcm-s16le' },
    sourceCrop: { sha256: '9'.repeat(64), bytes: 192044, sampleCount: '24000', sampleRateHz: 48000, channels: 2, format: 'wav-f32le' },
    retainedArtifacts: { prepared: { ...prepared, contentType: 'audio/wav' } },
    originalPreserved: true, timeOrigin: 'relative-to-exact-source-selection', losses: ['Fixture channel mix.'] };
  const identity = { songId, requestId, refId: '55555555-5555-4555-8555-555555555555', baseRevisionId: '66666666-6666-4666-8666-666666666666',
    referenceSha256: 'f'.repeat(64), sourceSha256: sourceAsset.sha256, selection, decodedAudio: decodedSource, providerConfigSha256: hash(providerIdentity),
    options: { transport: TRANSCRIPTION_JOB_TRANSPORT, protocol: providerIdentity.protocol, providerIdentity, preparation, inputReceiptSha256: hash(preparation) } };
  const manifest = { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, identity, inputSha256: hash(identity), claimNonce, prepared, providerIdentity, preparation,
    jobResourceId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/rg-fixture/providers/Microsoft.App/jobs/transcription-fixture', imageDigest: config.deploymentDigest };
  const state = new Map([[prepared.name, wavBytes]]), reads = [], writes = [];
  const store = {
    async read(name, { maxBytes } = {}) { reads.push(name); const value = state.get(name); if (!value) return null; if (value.length > maxBytes) throw new Error('bounded read'); return Buffer.from(value); },
    async create(name, bytes, contentType) {
      writes.push(name); assert.equal(contentType, 'application/json');
      if (state.has(name)) { if (!state.get(name).equals(bytes)) throw new Error('immutable conflict'); return { created: false }; }
      state.set(name, Buffer.from(bytes)); return { created: true };
    }
  };
  const prefix = `transcription-job-evidence/${songId}/${requestId}`;
  function args(patch = {}) { const manifestBytes = Buffer.from(stableJson(manifest)); return { manifestBytes, manifestSha256: sha256Hex(manifestBytes), executionName: 'fixture-execution-1', store, ...patch }; }
  return { manifest, wavBytes, state, reads, writes, store, args, names: { started: `${prefix}/worker_started.json`, raw: `${prefix}/raw_response.json`, terminal: `${prefix}/terminal.json` } };
}
const raw = (body = '{"fixture":true}', patch = {}) => ({ schemaVersion: 1, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, status: 200, contentType: 'application/json',
  bodyBase64: Buffer.from(body).toString('base64'), bodySha256: sha256Hex(Buffer.from(body)), bytes: Buffer.byteLength(body), receivedAt: '2026-10-05T00:00:00.000Z', complete: true, truncated: false, ...patch });
function fake(f, invoke) { return async cfg => { assert.equal(cfg.endpointBaseUrl, config.endpointBaseUrl); return { configured: true, identity: f.manifest.providerIdentity, transcribe: invoke }; }; }
const saved = (f, name) => JSON.parse(f.state.get(name).toString());
function reseal(f) {
  f.manifest.identity.options.preparation = f.manifest.preparation;
  f.manifest.identity.options.providerIdentity = f.manifest.providerIdentity;
  f.manifest.identity.options.protocol = f.manifest.providerIdentity.protocol;
  f.manifest.identity.providerConfigSha256 = hash(f.manifest.providerIdentity);
  f.manifest.identity.options.inputReceiptSha256 = hash(f.manifest.preparation);
  f.manifest.inputSha256 = hash(f.manifest.identity);
}


export {fixture, config, raw, saved, reseal};
