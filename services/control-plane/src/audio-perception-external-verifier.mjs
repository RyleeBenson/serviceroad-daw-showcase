import { requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { normalizeAudioPerceptionSnapshot } from './audio-perception-input.mjs';
import { createAudioObservationSet } from './audio-perception-contract.mjs';

export const qualificationFiles = Object.freeze(['call-receipt.json', 'preparation.json', 'provider-request.json', 'provider-response.raw.json', 'deployment-verification.json', 'budget.json', 'dispatch-lock.json']);
export const qualificationProvider = Object.freeze({ provider: 'azure-openai', deployment: 'serviceroad-audio-perception', model: 'gpt-audio-1.5', modelVersion: '2026-02-23', api: 'openai-v1-chat-completions', endpoint: 'https://sr-serviceroad-perception-eus2.openai.azure.com/openai/v1/chat/completions', managedIdentityClientId: 'c58a6559-4c79-44ae-8f28-604310c00b49', deploymentId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.CognitiveServices/accounts/sr-serviceroad-perception-eus2/deployments/serviceroad-audio-perception' });
const digest = value => sha256Hex(stableJson(value));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const fail = message => { throw new TypeError(`External perception receipt: ${message}`); };
const assert = (condition, message) => { if (!condition) fail(message); };
const equal = (a, b, message) => assert(stableJson(a) === stableJson(b), message);
const sha = value => assert(/^[a-f0-9]{64}$/.test(value ?? ''), 'invalid SHA-256.');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const object = (value, keys, message) => assert(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key)), message);
export const qualificationManifestHash = digest;
export function qualificationImportId(songId, manifest) { return stableUuid(`external-audio-qualification-import:${requireUuid(songId, 'songId')}:${manifest.externalAttemptId}:${manifest.files['call-receipt.json'].sha256}`); }
export function qualificationBlobName(attemptId, name) {
  assert(qualificationFiles.includes(name), 'unsupported private evidence file.');
  return `perception-provider-evidence/v1/qualification/${requireUuid(attemptId, 'externalAttemptId')}/${name}`;
}

/** Called only on server-owned reviewed registry entries, not on HTTP bodies. */
export function validateQualificationManifest(value) {
  object(value, ['schemaVersion', 'externalAttemptId', 'evidenceClass', 'source', 'files', 'usageSha256'], 'invalid trust manifest.');
  assert(value.schemaVersion === 1 && ['reviewed_real_provider', 'synthetic_fixture'].includes(value.evidenceClass), 'invalid manifest boundary.');
  requireUuid(value.externalAttemptId, 'externalAttemptId'); sha(value.usageSha256);
  const source = value.source;
  object(source, ['songId', 'assetId', 'regionId', 'sha256', 'byteCount', 'sampleCount', 'sampleRateHz', 'channels', 'startSample', 'endSample', 'savedRegionStartSample', 'savedRegionEndSample', 'preparedSha256'], 'invalid manifest source.');
  for (const key of ['songId', 'assetId', 'regionId']) requireUuid(source[key], key);
  sha(source.sha256); sha(source.preparedSha256);
  assert([source.byteCount, source.sampleCount, source.startSample, source.endSample, source.savedRegionStartSample, source.savedRegionEndSample].every(Number.isSafeInteger), 'source coordinates must be exact integers.');
  assert(source.channels === 2 && source.sampleRateHz === 48000 && source.sampleCount > 0 && source.sampleCount <= 16 * 1024 ** 2 && source.byteCount === 44 + source.sampleCount * 4, 'unsupported original PCM shape.');
  assert(source.savedRegionStartSample >= 0 && source.startSample >= source.savedRegionStartSample && source.endSample <= source.savedRegionEndSample && source.savedRegionEndSample <= source.sampleCount && source.endSample > source.startSample && source.endSample - source.startSample <= 240000, 'selection exceeds the five-second qualification bound.');
  object(value.files, qualificationFiles, 'invalid trust file map.');
  equal(Object.keys(value.files).sort(), [...qualificationFiles].sort(), 'complete package pins are required.');
  for (const name of qualificationFiles) {
    const file = value.files[name]; object(file, ['sha256', 'byteCount'], 'invalid file pin.'); sha(file.sha256);
    assert(Number.isSafeInteger(file.byteCount) && file.byteCount > 0 && file.byteCount <= (name === 'provider-request.json' ? 2 * 1024 ** 2 : 1024 ** 2), 'evidence file exceeds its bound.');
  }
  return JSON.parse(stableJson(value));
}

/** Verify exact retained bytes before parsing or interpreting any model content. */
export function verifyQualificationFileBytes(manifest, files) {
  for (const name of qualificationFiles) {
    const bytes = files[name], pin = manifest.files[name];
    assert(bytes instanceof Uint8Array && bytes.length === pin.byteCount && sha256Hex(bytes) === pin.sha256, `retained ${name} differs from the server-reviewed pin.`);
    // Reject replacement-decoded bytes; later private retention is byte-for-byte.
    utf8.decode(bytes);
  }
}

function canonicalCrop(original, source) {
  assert(original instanceof Uint8Array && original.length === source.byteCount && sha256Hex(original) === source.sha256, 'original byte hash/count differs.');
  const b = Buffer.from(original), frameBytes = source.channels * 2;
  assert(b.length >= 44 && b.toString('ascii', 0, 4) === 'RIFF' && b.readUInt32LE(4) + 8 === b.length && b.toString('ascii', 8, 16) === 'WAVEfmt ' && b.readUInt32LE(16) === 16 && b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === source.channels && b.readUInt32LE(24) === source.sampleRateHz && b.readUInt32LE(28) === source.sampleRateHz * frameBytes && b.readUInt16LE(32) === frameBytes && b.readUInt16LE(34) === 16 && b.toString('ascii', 36, 40) === 'data' && b.readUInt32LE(40) === source.sampleCount * frameBytes, 'original is not the exact bounded canonical PCM16 WAV.');
  const crop = Buffer.concat([b.subarray(0, 44), b.subarray(44 + source.startSample * frameBytes, 44 + source.endSample * frameBytes)]);
  crop.writeUInt32LE(crop.length - 8, 4); crop.writeUInt32LE(crop.length - 44, 40);
  assert(sha256Hex(crop) === source.preparedSha256, 'recomputed crop differs from trusted prepared bytes.');
  return crop;
}

/** Pure bounded validator. Its caller authenticates the manifest and privately
 * retains the raw package BEFORE calling this parser. No HTTP/provider dispatch. */
export function verifyExternalQualification({ manifest, files, originalBytes, snapshot, baseRevisionId, importedAt }) {
  manifest = validateQualificationManifest(manifest); verifyQualificationFileBytes(manifest, files);
  snapshot = normalizeAudioPerceptionSnapshot(snapshot);
  const source = manifest.source, provider = qualificationProvider, sourceReferenceId = requireUuid(snapshot.id, 'sourceReferenceId');
  requireUuid(baseRevisionId, 'baseRevisionId'); sha(snapshot.contentHash);
  assert(snapshot.kind === 'audio' && same(snapshot.sourceAsset?.songId, source.songId) && same(snapshot.sourceAsset?.assetId, source.assetId) && snapshot.sourceAsset?.sha256 === source.sha256, 'Song/reference/original identity differs.');
  equal(snapshot.selection, { startSample: String(source.startSample), endSample: String(source.endSample), sampleRateHz: source.sampleRateHz }, 'reference does not select the exact submitted crop.');
  if (snapshot.byteCount != null) assert(Number(snapshot.byteCount) === source.byteCount, 'saved source byte count differs.');
  if (snapshot.sampleCount != null) assert(Number(snapshot.sampleCount) === source.sampleCount, 'saved source frame count differs.');
  const crop = canonicalCrop(originalBytes, source), count = source.endSample - source.startSample, duration = count / source.sampleRateHz;
  const parse = name => JSON.parse(utf8.decode(files[name]));
  const call = parse('call-receipt.json'), prep = parse('preparation.json'), deployment = parse('deployment-verification.json'), lock = parse('dispatch-lock.json'), budget = parse('budget.json');
  const sourceClaim = { songId: source.songId, assetId: source.assetId, regionId: source.regionId, sha256: source.sha256, startSample: source.startSample, endSample: source.endSample, savedRegionStartSample: source.savedRegionStartSample, savedRegionEndSample: source.savedRegionEndSample, sampleRateHz: source.sampleRateHz, channels: source.channels };
  // Preserve the qualifier's original case/identity; compare UUIDs separately.
  const checkSource = value => { for (const key of ['songId', 'assetId', 'regionId']) assert(same(value?.[key], sourceClaim[key]), 'external source identity differs.'); equal({ ...value, songId: source.songId, assetId: source.assetId, regionId: source.regionId }, sourceClaim, 'external source mapping differs.'); };
  checkSource(call.source); checkSource(prep.source);
  assert(call.schemaVersion === 1 && call.attemptId === manifest.externalAttemptId && call.provider === provider.provider && call.status === 200 && call.requestUrl === provider.endpoint && call.deploymentId === provider.deploymentId && call.managedIdentityClientId === provider.managedIdentityClientId && call.tokenScope === 'https://cognitiveservices.azure.com/.default' && call.sourceReferencePersisted === false, 'call/provider identity differs or did not succeed.');
  assert(call.requestSha256 === manifest.files['provider-request.json'].sha256 && call.responseSha256 === manifest.files['provider-response.raw.json'].sha256, 'call hashes differ.');
  const started = Date.parse(call.startedAt), finished = Date.parse(call.finishedAt), imported = Date.parse(importedAt);
  assert([started, finished, imported].every(Number.isFinite) && finished >= started && imported >= finished, 'external/import timestamps are inconsistent.');
  for (const name of qualificationFiles.filter(name => name !== 'call-receipt.json')) equal(call.savedEvidence?.[name], { blobName: qualificationBlobName(manifest.externalAttemptId, name), ...manifest.files[name] }, 'external retained-file hash/count/location differs.');
  assert(lock.attemptId === manifest.externalAttemptId && lock.startedAt === call.startedAt && lock.requestSha256 === call.requestSha256 && lock.sourceSha256 === source.sha256 && lock.state === 'reserved-once-never-automatically-retry', 'one-call reservation differs.');
  assert(deployment.id?.toLowerCase() === provider.deploymentId.toLowerCase() && deployment.properties?.provisioningState === 'Succeeded' && deployment.properties?.model?.format === 'OpenAI' && deployment.properties.model.name === provider.model && deployment.properties.model.version === provider.modelVersion && deployment.properties.versionUpgradeOption === 'NoAutoUpgrade' && !deployment.properties.spilloverDeploymentName && deployment.sku?.name === 'GlobalStandard' && deployment.sku.capacity === 100, 'retained deployment readback differs.');
  assert(budget.currency === 'USD' && budget.totalTestCeiling === 5 && budget.maximumInitialCalls === 1 && budget.automaticRetries === 0 && budget.maxTextOutputTokens === 1000 && budget.contextBoundTokens === 128000 && budget.totalReserve === 4.9272 && lock.budgetReserveUsd === budget.totalReserve, 'bounded initial test reservation differs.');
  for (const [key, value] of Object.entries(budget)) equal(call.budget?.[key], value, 'call budget differs from retained reservation.');
  assert(prep.schemaVersion === 1 && prep.kind === 'live_audio_perception_qualification_input' && prep.sourceReferenceId === null && prep.sourceReferencePersisted === false && prep.originalPreserved === true && prep.originalSha256 === source.sha256 && prep.originalByteCount === source.byteCount, 'external preparation/original identity differs.');
  equal(prep.prepared, { sha256: source.preparedSha256, byteCount: crop.length, sampleRateHz: source.sampleRateHz, channels: source.channels, sampleCount: count, format: 'wav-pcm-s16le' }, 'preparation shape differs.');
  equal(prep.selectionMapping, { originalStartSample: source.startSample, originalEndSample: source.endSample, preparedStartSample: 0, preparedEndSample: count, timeOrigin: 'selected-source-window', durationSeconds: duration }, 'preparation coordinates differ.');
  const omitted = []; if (source.startSample > 0) omitted.push({ startSample: 0, endSample: source.startSample, sampleRateHz: source.sampleRateHz }); if (source.endSample < source.sampleCount) omitted.push({ startSample: source.endSample, endSample: source.sampleCount, sampleRateHz: source.sampleRateHz });
  equal(prep.unsubmittedSourceRanges, omitted, 'unsubmitted original ranges differ.');
  equal(prep.conversions, [{ operation: 'exact-pcm-frame-crop', startSample: source.startSample, endSample: source.endSample, sampleRateHz: source.sampleRateHz }], 'unsupported preparation conversion.'); equal(prep.losses, [], 'unexpected conversion losses.');
  assert(same(prep.assetReadback?.id, source.assetId) && prep.assetReadback.sha256 === source.sha256 && prep.assetReadback.byteCount === source.byteCount && prep.assetReadback.sampleRateHz === source.sampleRateHz && prep.assetReadback.channels === source.channels && typeof prep.sourceBlobName === 'string' && prep.sourceBlobName.startsWith('assets/') && prep.assetReadback.blobName === prep.sourceBlobName, 'external original asset readback differs.');
  assert(same(prep.regionReadback?.id, source.regionId) && same(prep.regionReadback.songId, source.songId) && same(prep.regionReadback.sourceAssetId, source.assetId) && prep.regionReadback.startSample === source.savedRegionStartSample && prep.regionReadback.endSample === source.savedRegionEndSample && prep.regionReadback.sampleRateHz === source.sampleRateHz, 'saved region readback differs from submitted crop lineage.');
  const request = parse('provider-request.json');
  object(request, ['model', 'modalities', 'max_completion_tokens', 'n', 'stream', 'messages'], 'unsupported native request fields.');
  assert(request.model === provider.deployment && request.n === 1 && request.stream === false && request.max_completion_tokens === 1000, 'native request bounds differ.'); equal(request.modalities, ['text'], 'request must have text-only output.');
  assert(request.messages?.length === 2, 'request is not a single source-isolated audio window.');
  const [system, user] = request.messages; object(system, ['role', 'content'], 'invalid system message.'); object(user, ['role', 'content'], 'invalid user message.');
  assert(system.role === 'system' && typeof system.content === 'string' && system.content.length > 0 && system.content.length <= 10000 && user.role === 'user' && user.content?.length === 2, 'request messages are invalid.');
  // The exact system prompt is authenticated by its whole-request pin. The only
  // user text is fixed and source-free; the only media is a native input_audio.
  equal(user.content[0], { type: 'text', text: `Describe this single audio window of ${duration} seconds using the required JSON contract. No source labels or owner destination roles are provided.` }, 'source labels or unsupported user text entered the listening request.');
  equal(user.content[1], { type: 'input_audio', input_audio: { data: crop.toString('base64'), format: 'wav' } }, 'native input_audio is not the exact recomputed crop.');
  const envelope = parse('provider-response.raw.json');
  assert(['gpt-audio-1.5', 'gpt-audio-1.5-2026-02-23'].includes(envelope.model) && call.model === envelope.model, 'response model differs.');
  const choice = envelope.choices?.[0]; assert(envelope.choices?.length === 1 && choice.finish_reason === 'stop' && choice.message?.role === 'assistant' && !choice.message.refusal && !choice.message.tool_calls && !choice.message.audio && typeof choice.message.content === 'string', 'response is incomplete, refused, tool-directed or malformed.');
  const usage = envelope.usage; equal(call.usage, usage, 'usage differs from the raw response.'); assert(digest(usage) === manifest.usageSha256, 'usage differs from the trusted hash.');
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) assert(Number.isSafeInteger(usage?.[key]) && usage[key] >= 0, 'usage is missing or invalid.');
  assert(usage.prompt_tokens <= 128000 && usage.completion_tokens <= 1000 && usage.total_tokens === usage.prompt_tokens + usage.completion_tokens, 'usage exceeded the initial test bound.');
  const detail = usage.prompt_tokens_details;
  assert(Number.isSafeInteger(detail?.audio_tokens) && detail.audio_tokens > 0 && Number.isSafeInteger(detail.text_tokens) && detail.text_tokens >= 0 && detail.audio_tokens + detail.text_tokens === usage.prompt_tokens, 'native audio/text usage is absent or inconsistent.');
  const output = JSON.parse(choice.message.content); assert(Array.isArray(output.observations) && output.observations.length <= 4 && Array.isArray(output.components) && output.components.length <= 3, 'response exceeds qualification output bounds.');
  const receiptId = qualificationImportId(source.songId, manifest);
  const receipt = { schemaVersion: 2, kind: 'external_native_audio_perception_input', sourceReferenceId, sourceReferenceContentHash: snapshot.contentHash,
    source: { songId: requireUuid(source.songId, 'songId'), originalAssetId: requireUuid(source.assetId, 'assetId'), originalSha256: source.sha256, originalByteCount: String(source.byteCount), selectedSamples: { startSample: String(source.startSample), endSample: String(source.endSample) }, sampleRateHz: source.sampleRateHz },
    sourceCrop: { sha256: source.preparedSha256, pcmSha256: sha256Hex(crop.subarray(44)), byteCount: String(crop.length), sampleCount: String(count), sampleRateHz: source.sampleRateHz, channels: source.channels, format: 'wav-pcm-s16le' },
    prepared: { sha256: source.preparedSha256, byteCount: String(crop.length), sampleCount: String(count), sampleRateHz: source.sampleRateHz, channels: source.channels, format: 'wav-pcm-s16le', contentType: 'audio/wav' },
    conversions: prep.conversions, losses: [], originalPreserved: true, externalPreparationHash: manifest.files['preparation.json'].sha256, unsubmittedSourceRanges: omitted, savedRegion: prep.regionReadback };
  receipt.contentHash = digest(receipt);
  const real = manifest.evidenceClass === 'reviewed_real_provider';
  const execution = { schemaVersion: 2, origin: 'external_qualification', evidenceClass: manifest.evidenceClass, transport: real ? 'external-azure-native-input-audio' : 'external-native-input-audio-fixture', attemptId: manifest.externalAttemptId, baseRevisionId: null, provider: provider.provider, deployment: provider.deployment, modelVersion: provider.modelVersion, model: envelope.model, endpoint: provider.endpoint, api: provider.api, startedAt: call.startedAt, finishedAt: call.finishedAt, requestHash: call.requestSha256, responseHash: call.responseSha256, usage, usageHash: manifest.usageSha256, externalPreparationHash: manifest.files['preparation.json'].sha256, callReceiptHash: manifest.files['call-receipt.json'].sha256,
    rawEvidenceRef: { namespace: 'perception-provider-evidence', songId: receipt.source.songId, attemptId: receiptId, eventType: 'raw_response' },
    importAssociation: { receiptId, importedAt, baseRevisionId, sourceReferenceId, sourceReferenceContentHash: snapshot.contentHash, trustedManifestHash: digest(manifest), providerDispatchOccurred: false } };
  return { receipt, observationSet: createAudioObservationSet({ providerOutput: output, receipt, execution, observationSetId: stableUuid(`external-audio-observations:${receiptId}`) }) };
}
