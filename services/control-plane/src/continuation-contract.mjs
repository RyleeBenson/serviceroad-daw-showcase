import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { WAVEFORM_ENGINE } from './waveform-contract.mjs';

// This is a separate capability identity. Reconstruction's limits and verifier
// deliberately remain unchanged. Source duration is constrained by the actual
// tokenizer/context and explicit operator resource policy, not a borrowed 60s cap.
export const CONTINUATION_ENGINE = Object.freeze({ ...WAVEFORM_ENGINE,
  protocol: 'service-road-yue2-continuation-v1', mode: 'continue_recording',
  patches: Object.freeze({ ...WAVEFORM_ENGINE.patches, continuationPrefixBudget: '717f6dbc0ec6348cc17f6c59923ac6f2cad1c0a800e8393a838ba85594f9d6c3' }),
  semanticBudgetBasis: 'abc-prefix-added-bars-final-clock-v1',
  nativeRequest: 'serviceroad.continuation.native.request.v1', nativeResult: 'serviceroad.continuation.native.result.v1',
  contextLength: 24576, semanticFrameRateHz: 25, decoderFramesPerSemantic: 1920, decoderEndDeficit: 64 });
export const CONTINUATION_LIMITS = Object.freeze({ maxSourceBytes: 1024 ** 3, maxArtifactBytes: 24576 * 1920 * 2 * 4 + 44, maxPending: 4, maxJobs: 100, leaseMs: 120000, executionTimeoutMs: 2700000 });
export const continuationHash = value => sha256Hex(stableJson(value));
const fail = (message, code = 'invalid_continuation_request') => { throw new HttpError(400, code, message); };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const digest = (value, name) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) fail(`${name} requires its saved SHA-256.`); return value.toLowerCase(); };
function text(value, label, { optional = false } = {}) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail(`${label} must be nonempty text without NUL bytes.`);
  return value;
}
export function continuationCapabilities(enabled = false, detail = {}) {
  return { engine: 'yue2-continuation-v1', enabled, mode: 'continue_recording', sourcePreserved: true,
    audioConditioning: 'waveform-derived-semantic-prefix', symbolicConditioning: 'authenticated-source-transcription',
    generatedResult: 'separate-full-and-forward-suffix', accompaniment: false, sourceRewrite: false,
    qualification: { nativeRuntime: false, liveMusicalAcceptance: false, acousticSeam: false }, ...detail };
}
export function validateContinuationRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('A continuation request is required.');
  const allowed = ['mode', 'sourceAssetId', 'sourceSha256', 'sourceRegion', 'sourceTakeId', 'transcriptionReferenceId', 'transcriptionContentHash', 'transcriptionRequestId', 'style', 'lyrics', 'seed', 'conditioning', 'extension', 'generation'];
  if (Object.keys(body).some(key => !allowed.includes(key))) fail('Unknown continuation request field.');
  if (body.mode !== 'continue_recording') fail('Forward continuation is a separate operation from accompaniment, remix and reconstruction.');
  const sourceAssetId = requireUuid(body.sourceAssetId, 'sourceAssetId'), r = body.sourceRegion;
  if (!r || Object.keys(r).sort().join(',') !== 'endSample,sampleRateHz,startSample' || ![r.startSample, r.endSample, r.sampleRateHz].every(Number.isSafeInteger)
      || r.startSample < 0 || r.endSample <= r.startSample || r.sampleRateHz < 1) fail('Use an exact nonempty half-open source frame interval and its original sample rate.');
  const seed = body.seed ?? 831006;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647) fail('seed must be a nonnegative 31-bit integer.');
  const conditioning = body.conditioning ?? { mode: 'abc_prefix' };
  if (!conditioning || !['abc_prefix', 'complete_abc'].includes(conditioning.mode)) fail('Choose source ABC prefix or complete total-score ABC.');
  if (conditioning.mode === 'abc_prefix' && Object.keys(conditioning).some(key => key !== 'mode')) fail('Prefix ABC must come from authenticated source transcription, never request text.');
  if (conditioning.mode === 'complete_abc') {
    if (Object.keys(conditioning).some(key => !['mode', 'abc', 'totalScoreConfirmed'].includes(key)) || conditioning.totalScoreConfirmed !== true) fail('Complete ABC must explicitly describe the total source-plus-extension score.');
    text(conditioning.abc, 'Complete total-score ABC');
  }
  const extension = structuredClone(body.extension ?? {}), generation = structuredClone(body.generation ?? {});
  if (!extension || Array.isArray(extension) || typeof extension !== 'object' || !generation || Array.isArray(generation) || typeof generation !== 'object') fail('Extension and generation settings must be objects.');
  // Controls are validated against native option ranges at the native boundary;
  // unknown controls are never dropped or interpreted as a duration guarantee.
  validateContinuationControls({ extension, generation });
  const result = { mode: 'continue_recording', sourceAssetId, sourceSha256: digest(body.sourceSha256, 'sourceSha256'),
    sourceRegion: { ...r }, sourceTakeId: body.sourceTakeId == null ? null : requireUuid(body.sourceTakeId, 'sourceTakeId'),
    transcriptionReferenceId: requireUuid(body.transcriptionReferenceId, 'transcriptionReferenceId'),
    transcriptionContentHash: digest(body.transcriptionContentHash, 'transcriptionContentHash'),
    transcriptionRequestId: requireUuid(body.transcriptionRequestId, 'transcriptionRequestId'),
    style: text(body.style, 'style'), lyrics: body.lyrics == null ? '[instrumental]' : text(body.lyrics, 'lyrics'), seed,
    conditioning: structuredClone(conditioning), extension, generation };
  return result;
}

/** Only server-owned same-Song reads may be supplied here. Client metadata is
 * never proof of membership, Take identity, decoded extent or retained bytes. */
export function validateContinuationSource({ songId, request, asset, source, take = null }) {
  songId = requireUuid(songId, 'songId');
  const linked = source?.asset ?? asset;
  if (!source || !asset || !same(asset.id, request.sourceAssetId) || !same(linked?.id, request.sourceAssetId)
      || asset.sha256 !== request.sourceSha256 || linked.sha256 !== request.sourceSha256
      || source.songId && !same(source.songId, songId)) fail('The exact source is not registered in this Song.', 'continuation_source_changed');
  if (!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || !Number.isSafeInteger(source.sampleCount)
      || source.decodeSampleRateHz !== request.sourceRegion.sampleRateHz || source.sampleCount < request.sourceRegion.endSample) fail('The saved decoded source extent changed.', 'continuation_source_changed');
  if (request.sourceTakeId && (!take || !same(take.id ?? take.takeId, request.sourceTakeId) || !same(take.asset?.id ?? take.audio?.id, request.sourceAssetId)
      || (take.asset?.sha256 ?? take.audio?.sha256) !== request.sourceSha256 || take.songId && !same(take.songId, songId))) fail('The selected Take is not this exact same-Song source.', 'continuation_source_changed');
  return { songId, assetId: request.sourceAssetId, takeId: request.sourceTakeId ?? null, sha256: request.sourceSha256,
    byteCount: asset.byteCount, region: { ...request.sourceRegion }, decodedSampleCount: source.sampleCount,
    channels: Number(asset.channels ?? linked.channels) || null };
}

export function validateContinuationControls({ extension = {}, generation = {} } = {}) {
  const object = (value, keys, label) => {
    if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).some(key => !keys.includes(key))) fail(`Unsupported ${label} control.`);
  };
  const number = (value, label, minimum, integer = false) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || integer && (!Number.isSafeInteger(value) || value > 4294967295)) fail(`Invalid native ${label}.`); };
  object(extension, ['durationSeconds', 'naturalMaxSeconds', 'targetBars', 'endingMode', 'outroBars', 'planningOverrun', 'planningLoopBars'], 'extension');
  if (extension.durationSeconds !== undefined && extension.naturalMaxSeconds !== undefined) fail('Use one extension duration meaning, not two competing ceilings.');
  for (const key of ['durationSeconds', 'naturalMaxSeconds']) if (extension[key] !== undefined) { number(extension[key], key, 0); if (extension[key] === 0) fail('Requested new extension duration must be positive.'); }
  if (extension.planningOverrun !== undefined) number(extension.planningOverrun, 'planningOverrun', 0);
  for (const key of ['targetBars', 'outroBars', 'planningLoopBars']) if (extension[key] !== undefined) number(extension[key], key, 0, true);
  if (extension.endingMode !== undefined && !['natural', 'outro'].includes(extension.endingMode)) fail('Unknown native ending mode.');
  if (extension.targetBars > 0 && extension.endingMode !== 'outro') fail('An explicit total bar target requires native outro planning.');
  object(generation, ['abc', 'semantic', 'semanticBudgetExplicit', 'guidanceScale'], 'generation');
  if (generation.semanticBudgetExplicit !== undefined && typeof generation.semanticBudgetExplicit !== 'boolean') fail('semanticBudgetExplicit must be boolean.');
  if (generation.guidanceScale !== undefined) { number(generation.guidanceScale, 'guidanceScale', 0); if (generation.guidanceScale > 20) fail('Native guidanceScale must be at most 20.'); }
  for (const lane of ['abc', 'semantic']) if (generation[lane] !== undefined) {
    const value = generation[lane]; object(value, ['temperature', 'topP', 'topK', 'repetitionPenalty', 'penaltyWindow', 'minTokens', 'maxTokens'], lane);
    for (const key of ['temperature', 'topP', 'repetitionPenalty']) if (value[key] !== undefined) number(value[key], key, 0);
    if (value.temperature > 5 || value.topP === 0 || value.topP > 1 || value.repetitionPenalty === 0 || ['temperature', 'topP', 'repetitionPenalty'].some(key => value[key] !== undefined && !Number.isFinite(Math.fround(value[key])))) fail('Invalid native sampling probability or repetition penalty.');
    for (const key of ['topK', 'penaltyWindow', 'minTokens', 'maxTokens']) if (value[key] !== undefined) number(value[key], key, 0, true);
    if (value.topK === 0 || value.penaltyWindow === 0 || value.penaltyWindow > 100) fail('Native topK must be positive and penaltyWindow must be 1–100.');
    if (value.maxTokens === 0 || value.minTokens !== undefined && value.maxTokens !== undefined && value.minTokens > value.maxTokens) fail('Native token budget is empty or inverted.');
  }
}
