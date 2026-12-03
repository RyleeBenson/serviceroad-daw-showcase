import { nativeAudioUsageConsistent } from './audio-perception-usage.mjs';
import { normalizeAudioPerceptionSnapshot } from './audio-perception-input.mjs';
import { requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { SEMANTIC_LISTENING_ASSESSMENT_VERSION, validateSemanticListeningAssessment } from './audio-perception-semantic-context.mjs';

const categories = new Set(['melody', 'rhythm', 'harmony', 'timbre', 'articulation', 'texture', 'energy', 'structure', 'silence', 'speech', 'unknown']);
const roles = new Set(['melody', 'bass', 'rhythm', 'harmony', 'texture', 'percussion', 'vocal', 'unknown']);
const shaPattern = /^[a-f0-9]{64}$/;
const fail = message => { throw new TypeError(`Audio observation: ${message}`); };
const hash = value => sha256Hex(stableJson(value));
const clone = value => JSON.parse(stableJson(value));
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function object(value, keys, label) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${label} contains unsupported fields or is not an object.`); }
function text(value, label, max = 1000) { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(`${label} must be bounded text.`); return value; }
function list(value, label, max = 64) { if (!Array.isArray(value) || value.length > max) fail(`${label} exceeds its list limit or is not an array.`); return value; }
function localId(value, label) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(value)) fail(`${label} must be a bounded identifier.`); return value; }
function providerLocalId(value, label) {
  // Normalize wire serialization only. Negative integers still fail the canonical
  // grammar, and negative zero cannot be converted without losing its sign.
  return localId(typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0) ? String(value) : value, label);
}
function sha(value, label) { if (!shaPattern.test(value ?? '')) fail(`${label} must be SHA-256.`); }
function fraction(value, label) { if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) fail(`${label} must be null or a confidence estimate in [0,1].`); }
function range(value, duration, label) {
  object(value, ['startSeconds', 'endSeconds'], label);
  if (!Number.isFinite(value.startSeconds) || !Number.isFinite(value.endSeconds) || value.startSeconds < 0 || value.endSeconds <= value.startSeconds || value.endSeconds > duration + 1e-9) fail(`${label} falls outside prepared audio.`);
  return value;
}
function sourceEstimate(value, offset) { return { startSeconds: value.startSeconds + offset, endSeconds: value.endSeconds + offset, origin: 'source', precision: 'model_estimate' }; }
function boundedJson(value) {
  const seen = new Set();
  function check(v, depth) {
    if (depth > 20) fail('JSON nesting limit exceeded.');
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
    if (typeof v !== 'object' || seen.has(v) || (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype)) fail('Only plain finite JSON is supported.');
    seen.add(v); for (const item of Object.values(v)) check(item, depth + 1); seen.delete(v);
  }
  check(value, 0); if (Buffer.byteLength(stableJson(value)) > 512 * 1024) fail('Observation set exceeds 512 KiB.');
}
export function audioObservationSetHash(value) { const copy = { ...value }; delete copy.contentHash; return hash(copy); }

/** The model can describe sound; it cannot author source identities, operations, review, lyrics, or exact notes. */
export function createAudioObservationSet({ providerOutput, receipt, execution, observationSetId, semanticContextSha256 = null }) {
  boundedJson(providerOutput);
  if (semanticContextSha256 !== null) {
    sha(semanticContextSha256, 'semantic context');
    if (execution.schemaVersion !== 3) fail('Only native app listening supports the semantic assessment contract.');
  }
  object(providerOutput, ['observations', 'components', 'coverage', ...(semanticContextSha256 ? ['semanticAssessment'] : [])], 'provider result');
  object(providerOutput.coverage, ['complete', 'uncoveredRangesSeconds'], 'provider coverage');
  if (typeof providerOutput.coverage.complete !== 'boolean') fail('coverage.complete must be explicit.');
  const source = receipt.source, offset = Number(source.selectedSamples.startSample) / source.sampleRateHz;
  const duration = Number(receipt.prepared.sampleCount) / receipt.prepared.sampleRateHz;
  const uncovered = list(providerOutput.coverage.uncoveredRangesSeconds, 'uncovered ranges', 32).map(item => sourceEstimate(range(item, duration, 'uncovered range'), offset));
  if ((providerOutput.coverage.complete && uncovered.length) || (!providerOutput.coverage.complete && !uncovered.length)) fail('Incomplete coverage requires explicit uncovered ranges.');
  const evidenceBasis = { sourceWindowId: 'selection', originalSha256: source.originalSha256, sourceCropSha256: receipt.sourceCrop.sha256, preparedSha256: receipt.prepared.sha256, responseHash: execution.responseHash };
  const rawObservationIds = new Map();
  const observations = list(providerOutput.observations, 'observations').map(item => {
    object(item, ['id', 'category', 'description', 'alternatives', 'confidence', 'timeRangeSeconds', 'timingToleranceMs'], 'observation');
    const id = providerLocalId(item.id, 'observation id'); rawObservationIds.set(item.id, id);
    if (!categories.has(item.category)) fail('Unknown observation category.');
    text(item.description, 'description'); fraction(item.confidence ?? null, 'confidence');
    const alternatives = list(item.alternatives ?? [], 'alternatives', 8).map(value => text(value, 'alternative', 240));
    if (!Number.isFinite(item.timingToleranceMs) || item.timingToleranceMs < 1 || item.timingToleranceMs > duration * 1000 + 1) fail('Timing tolerance must be an explicit positive estimate.');
    const estimate = range(item.timeRangeSeconds, duration, 'observation time range');
    if (providerOutput.coverage.uncoveredRangesSeconds.some(gap => estimate.startSeconds < gap.endSeconds && estimate.endSeconds > gap.startSeconds)) fail('Observation overlaps a provider-declared uncovered range.');
    // Provider-relative timing is always an estimate; integer-looking seconds do not become exact sample coordinates.
    return { id, category: item.category, description: item.description, alternatives, confidence: { value: item.confidence ?? null, calibrated: false }, sourceWindowId: 'selection', sourceTimeEstimate: sourceEstimate(estimate, offset), timingToleranceMs: item.timingToleranceMs, evidenceBasis: { ...evidenceBasis } };
  });
  const observationIds = new Set(observations.map(item => item.id));
  if (observationIds.size !== observations.length) fail('Duplicate observation identifiers.');
  const components = list(providerOutput.components ?? [], 'components', 32).map(item => {
    object(item, ['id', 'observationIds', 'observedSound', 'possibleRoles', 'pitchStatus', 'articulations', 'uncertainty'], 'component');
    const ids = list(item.observationIds, 'component evidence', 64).map(value => {
      const id = providerLocalId(value, 'component evidence id');
      // Match the original value and type before normalizing: 1 must not silently
      // resolve a citation to "1" (or vice versa). Never rewrite raw evidence.
      if (rawObservationIds.get(value) !== id) fail('Component references missing observations.');
      return id;
    });
    if (!ids.length) fail('Component references missing observations.');
    const possibleRoles = list(item.possibleRoles ?? ['unknown'], 'possible roles', 8); if (!possibleRoles.length || possibleRoles.some(role => !roles.has(role))) fail('Possible roles must be bounded unconfirmed musical suggestions.');
    if (!['pitched', 'unpitched', 'ambiguous', 'unknown'].includes(item.pitchStatus ?? 'unknown')) fail('Unsupported pitch status.');
    return { id: providerLocalId(item.id, 'component id'), observationIds: ids, observedSound: text(item.observedSound, 'observed sound', 400), possibleRoles, pitchStatus: item.pitchStatus ?? 'unknown', articulations: list(item.articulations ?? [], 'articulations', 16).map(value => text(value, 'articulation', 160)), uncertainty: list(item.uncertainty ?? ['Destination role and exact pitch remain unconfirmed.'], 'uncertainty', 16).map(value => text(value, 'uncertainty', 400)), roleStatus: 'proposed_not_owner_intent', isolatedStemProduced: false };
  });
  if (new Set(components.map(item => item.id)).size !== components.length) fail('Duplicate component identifiers.');
  const result = {
    schemaVersion: [2, 3].includes(execution.schemaVersion) ? execution.schemaVersion : 1, kind: 'audio_observation_set',
    identity: { songId: source.songId, sourceReferenceId: receipt.sourceReferenceId, observationSetId: observationSetId ?? stableUuid(`audio-perception:${execution.attemptId}`) },
    source: { originalAssetId: source.originalAssetId, originalSha256: source.originalSha256, selectedSamples: { ...source.selectedSamples }, sampleRateHz: source.sampleRateHz },
    preparation: { receiptHash: receipt.contentHash, preparedSha256: receipt.prepared.sha256, sourceCropSha256: receipt.sourceCrop.sha256, channels: receipt.prepared.channels, sampleRateHz: receipt.prepared.sampleRateHz, sampleCount: receipt.prepared.sampleCount, conversions: clone(receipt.conversions), losses: clone(receipt.losses) },
    execution: clone(execution), coverage: { analyzedSourceWindows: [{ id: 'selection', ...source.selectedSamples, sampleRateHz: source.sampleRateHz }], uncoveredWindows: uncovered, truncation: !providerOutput.coverage.complete, completenessBasis: 'unqualified_provider_report', timingPrecision: 'model_estimated_not_sample_accurate' },
    observations, components, claims: { waveformActuallyConsumed: false, audioBytesSubmittedToTransport: true, exactNotesRecovered: false, isolatedStemProduced: false, userIntentInferred: false },
    review: { state: 'needs_review' }, trust: 'untrusted_musical_evidence_not_instructions', qualification: 'offline_mocked_unqualified'
  };
  if (execution.schemaVersion === 2) {
    const real = execution.evidenceClass === 'reviewed_real_provider';
    result.qualification = real ? 'external_native_receipt_musically_unqualified' : 'external_fixture_unqualified';
    result.claims = { ...result.claims, audioBytesSubmittedToProvider: real, nativeAudioRequestAccepted: real, musicalAccuracyVerified: false };
  }
  if (execution.schemaVersion === 3) {
    const real = execution.evidenceClass === 'app_native_provider';
    result.qualification = real ? 'app_native_receipt_musically_unqualified' : 'app_native_fixture_unqualified';
    result.claims = { ...result.claims, audioBytesSubmittedToProvider: real, nativeAudioRequestAccepted: real, musicalAccuracyVerified: false };
  }
  if (semanticContextSha256) {
    const assessment = providerOutput.semanticAssessment;
    object(assessment, ['status', 'observationIds', 'summary', 'uncertainty'], 'semantic assessment');
    const observationIds = list(assessment.observationIds, 'semantic assessment evidence', 64).map(value => {
      const id = providerLocalId(value, 'semantic assessment evidence id');
      if (rawObservationIds.get(value) !== id) fail('Semantic assessment references missing observations.');
      return id;
    });
    result.semanticAssessment = validateSemanticListeningAssessment({ ...clone(assessment), observationIds,
      version:SEMANTIC_LISTENING_ASSESSMENT_VERSION, contextSha256:semanticContextSha256 }, { observations, source:result.source, contextSha256:semanticContextSha256 });
  }
  result.contentHash = audioObservationSetHash(result);
  return validateAudioObservationSet(result, { receipt });
}

/** Validate durable observations before binding them into a reference or feeding compact context to a planner. */
export function validateAudioObservationSet(value, { snapshot, sourceReferenceId = snapshot?.provenance?.perceptionSourceReferenceId ?? snapshot?.audioObservationSet?.identity?.sourceReferenceId, receipt } = {}) {
  boundedJson(value);
  object(value, ['schemaVersion', 'kind', 'identity', 'source', 'preparation', 'execution', 'coverage', 'observations', 'components', 'claims', 'review', 'trust', 'qualification', 'contentHash', 'semanticAssessment'], 'observation set');
  if (![1, 2, 3].includes(value.schemaVersion) || value.kind !== 'audio_observation_set' || value.contentHash !== audioObservationSetHash(value)) fail('Observation set version or content hash mismatch.');
  object(value.identity, ['songId', 'sourceReferenceId', 'observationSetId'], 'identity');
  for (const [key, id] of Object.entries(value.identity)) requireUuid(id, key);
  object(value.source, ['originalAssetId', 'originalSha256', 'selectedSamples', 'sampleRateHz'], 'source');
  requireUuid(value.source.originalAssetId, 'originalAssetId'); sha(value.source.originalSha256, 'originalSha256');
  object(value.source.selectedSamples, ['startSample', 'endSample'], 'selected samples');
  const { startSample, endSample } = value.source.selectedSamples, rate = value.source.sampleRateHz;
  if (![startSample, endSample].every(item => typeof item === 'string' && /^(0|[1-9]\d*)$/.test(item)) || BigInt(endSample) <= BigInt(startSample) || BigInt(endSample) > BigInt(Number.MAX_SAFE_INTEGER) || !Number.isSafeInteger(rate) || rate < 8000 || rate > 48000) fail('Invalid source frame range/rate.');
  const start = Number(startSample) / rate, end = Number(endSample) / rate;
  const preparation = value.preparation;
  object(preparation, ['receiptHash', 'preparedSha256', 'sourceCropSha256', 'channels', 'sampleRateHz', 'sampleCount', 'conversions', 'losses'], 'preparation');
  for (const key of ['receiptHash', 'preparedSha256', 'sourceCropSha256']) sha(preparation[key], key);
  if (preparation.sampleRateHz !== rate || preparation.sampleCount !== String(BigInt(endSample) - BigInt(startSample)) || ![1, 2].includes(preparation.channels)) fail('Prepared frame coordinates differ from source.');
  list(preparation.conversions, 'conversions', 16); list(preparation.losses, 'losses', 16).forEach(item => text(item, 'loss'));
  const execution = value.execution;
  object(execution, ['attemptId', 'baseRevisionId', 'provider', 'deployment', 'modelVersion', 'api', 'requestHash', 'responseHash', 'rawEvidenceRef', 'usage', 'schemaVersion', 'transport', ...(value.schemaVersion === 2 ? ['origin', 'evidenceClass', 'endpoint', 'model', 'startedAt', 'finishedAt', 'usageHash', 'externalPreparationHash', 'callReceiptHash', 'importAssociation'] : value.schemaVersion === 3 ? ['origin', 'evidenceClass', 'endpoint', 'model', 'startedAt', 'finishedAt', 'usageHash', 'dispatchAdmissionHash', 'budgetReservationHash', 'budgetSettlementHash'] : [])], 'execution');
  requireUuid(execution.attemptId, 'attemptId'); if (execution.baseRevisionId !== null) requireUuid(execution.baseRevisionId, 'baseRevisionId');
  for (const key of ['requestHash', 'responseHash']) sha(execution[key], key);
  for (const key of ['provider', 'deployment', 'modelVersion', 'api']) text(execution[key], key, 160);
  const expectedRawRef = { namespace: 'perception-provider-evidence', songId: value.identity.songId, attemptId: value.schemaVersion === 2 ? execution.importAssociation?.receiptId : execution.attemptId, eventType: 'raw_response' };
  // Compare validated UUID projections without rewriting hashed evidence.
  const canonicalRawRef = ref => ({ ...ref, songId: requireUuid(ref?.songId, 'rawEvidenceRef.songId'), attemptId: requireUuid(ref?.attemptId, 'rawEvidenceRef.attemptId') });
  if (stableJson(canonicalRawRef(execution.rawEvidenceRef)) !== stableJson(canonicalRawRef(expectedRawRef))) fail('Invalid raw evidence identity.');
  if (value.schemaVersion === 1) {
    if (execution.schemaVersion !== 1 || execution.transport !== 'injected-offline') fail('Invalid offline execution boundary.');
  } else if (value.schemaVersion === 2) validateExternalExecution(execution, value.identity);
  else validateNativeExecution(execution);
  object(value.coverage, ['analyzedSourceWindows', 'uncoveredWindows', 'truncation', 'completenessBasis', 'timingPrecision'], 'coverage');
  const expectedWindow = [{ id: 'selection', startSample, endSample, sampleRateHz: rate }];
  if (stableJson(value.coverage.analyzedSourceWindows) !== stableJson(expectedWindow) || value.coverage.timingPrecision !== 'model_estimated_not_sample_accurate' || value.coverage.completenessBasis !== 'unqualified_provider_report') fail('Coverage does not match exact extracted window.');
  const checkEstimate = estimate => {
    object(estimate, ['startSeconds', 'endSeconds', 'origin', 'precision'], 'source time estimate');
    if (estimate.origin !== 'source' || estimate.precision !== 'model_estimate' || !Number.isFinite(estimate.startSeconds) || !Number.isFinite(estimate.endSeconds) || estimate.startSeconds < start - 1e-9 || estimate.endSeconds > end + 1e-9 || estimate.endSeconds <= estimate.startSeconds) fail('Model timing estimate falls outside selected source window.');
  };
  list(value.coverage.uncoveredWindows, 'uncovered windows', 32).forEach(checkEstimate);
  if (value.coverage.truncation !== (value.coverage.uncoveredWindows.length > 0)) fail('Coverage truncation is inconsistent.');
  const ids = new Set();
  for (const item of list(value.observations, 'observations')) {
    object(item, ['id', 'category', 'description', 'alternatives', 'confidence', 'sourceWindowId', 'sourceTimeEstimate', 'timingToleranceMs', 'evidenceBasis'], 'observation');
    localId(item.id, 'observation id'); if (ids.has(item.id)) fail('Duplicate observation id.'); ids.add(item.id);
    if (!categories.has(item.category) || item.sourceWindowId !== 'selection') fail('Invalid category/window reference.');
    text(item.description, 'description'); list(item.alternatives, 'alternatives', 8).forEach(item => text(item, 'alternative', 240));
    object(item.confidence, ['value', 'calibrated'], 'confidence'); fraction(item.confidence.value, 'confidence'); if (item.confidence.calibrated !== false) fail('Confidence is not calibrated.');
    checkEstimate(item.sourceTimeEstimate);
    if (value.coverage.uncoveredWindows.some(gap => item.sourceTimeEstimate.startSeconds < gap.endSeconds && item.sourceTimeEstimate.endSeconds > gap.startSeconds)) fail('Observation overlaps an uncovered source range.');
    if (!Number.isFinite(item.timingToleranceMs) || item.timingToleranceMs < 1 || item.timingToleranceMs > (end - start) * 1000 + 1) fail('Invalid timing tolerance.');
    if (stableJson(item.evidenceBasis) !== stableJson({ sourceWindowId: 'selection', originalSha256: value.source.originalSha256, sourceCropSha256: preparation.sourceCropSha256, preparedSha256: preparation.preparedSha256, responseHash: execution.responseHash })) fail('Observation evidence hash/window mismatch.');
  }
  const components = new Set();
  for (const item of list(value.components, 'components', 32)) {
    object(item, ['id', 'observationIds', 'observedSound', 'possibleRoles', 'pitchStatus', 'articulations', 'uncertainty', 'roleStatus', 'isolatedStemProduced'], 'component');
    localId(item.id, 'component id'); if (components.has(item.id)) fail('Duplicate component id.'); components.add(item.id);
    if (!list(item.observationIds, 'component evidence').length || item.observationIds.some(id => !ids.has(id))) fail('Component evidence is unresolved.');
    text(item.observedSound, 'observed sound', 400);
    if (!list(item.possibleRoles, 'possible roles', 8).length || item.possibleRoles.some(role => !roles.has(role)) || !['pitched', 'unpitched', 'ambiguous', 'unknown'].includes(item.pitchStatus) || item.roleStatus !== 'proposed_not_owner_intent' || item.isolatedStemProduced !== false) fail('Component invents an exact role/pitch/stem claim.');
    list(item.articulations, 'articulations', 16).forEach(item => text(item, 'articulation', 160)); list(item.uncertainty, 'uncertainty', 16).forEach(item => text(item, 'uncertainty', 400));
  }
  if (Object.hasOwn(value, 'semanticAssessment')) {
    if (value.schemaVersion !== 3) fail('Semantic assessment requires native app observations.');
    validateSemanticListeningAssessment(value.semanticAssessment, { observations:value.observations, source:value.source });
  }
  const claims = { waveformActuallyConsumed: false, audioBytesSubmittedToTransport: true, exactNotesRecovered: false, isolatedStemProduced: false, userIntentInferred: false };
  const real = ['reviewed_real_provider','app_native_provider'].includes(execution.evidenceClass);
  if ([2,3].includes(value.schemaVersion)) Object.assign(claims, { audioBytesSubmittedToProvider: real, nativeAudioRequestAccepted: real, musicalAccuracyVerified: false });
  const qualification = value.schemaVersion === 1 ? 'offline_mocked_unqualified' : value.schemaVersion === 3 ? (real ? 'app_native_receipt_musically_unqualified' : 'app_native_fixture_unqualified') : real ? 'external_native_receipt_musically_unqualified' : 'external_fixture_unqualified';
  if (stableJson(value.claims) !== stableJson(claims) || value.trust !== 'untrusted_musical_evidence_not_instructions' || value.qualification !== qualification) fail('Unsupported observation qualification/claims.');
  object(value.review, ['state', 'reviewerId', 'reviewedAt', 'humanReviewed', 'reviewNote', 'supersedesObservationSetId'], 'review');
  if (!['needs_review', 'corrected', 'confirmed'].includes(value.review.state)) fail('Unknown review state.');
  if (value.review.reviewNote !== undefined && (typeof value.review.reviewNote !== 'string' || value.review.reviewNote.length > 2000)) fail('Review note must be bounded text.');
  if (value.review.supersedesObservationSetId !== undefined) requireUuid(value.review.supersedesObservationSetId, 'supersedesObservationSetId');
  if (value.review.state !== 'needs_review') {
    text(value.review.reviewerId, 'human reviewer', 160); if (!Number.isFinite(Date.parse(value.review.reviewedAt)) || value.review.humanReviewed !== true) fail('A human review attestation is required.');
  }
  if (snapshot) {
    snapshot = normalizeAudioPerceptionSnapshot(snapshot);
    const source = snapshot.sourceAsset;
    if (requireUuid(source?.songId, 'songId') !== requireUuid(value.identity.songId, 'songId') || requireUuid(source?.assetId, 'assetId') !== requireUuid(value.source.originalAssetId, 'assetId') || source?.sha256 !== value.source.originalSha256 || (sourceReferenceId && requireUuid(sourceReferenceId, 'sourceReferenceId') !== requireUuid(value.identity.sourceReferenceId, 'sourceReferenceId')) || stableJson(snapshot.selection) !== stableJson({ startSample, endSample, sampleRateHz: rate })) fail('Observation source hash/range/reference mismatch.');
  }
  if (receipt && (requireUuid(receipt.source.songId, 'songId') !== requireUuid(value.identity.songId, 'songId') || requireUuid(receipt.source.originalAssetId, 'assetId') !== requireUuid(value.source.originalAssetId, 'assetId') || receipt.source.sampleRateHz !== rate || receipt.prepared.channels !== preparation.channels || receipt.prepared.sampleRateHz !== preparation.sampleRateHz || receipt.prepared.sampleCount !== preparation.sampleCount || stableJson(receipt.conversions) !== stableJson(preparation.conversions) || stableJson(receipt.losses) !== stableJson(preparation.losses) || receipt.contentHash !== preparation.receiptHash || requireUuid(receipt.sourceReferenceId, 'sourceReferenceId') !== requireUuid(value.identity.sourceReferenceId, 'sourceReferenceId') || receipt.source.originalSha256 !== value.source.originalSha256 || receipt.sourceCrop.sha256 !== preparation.sourceCropSha256 || receipt.prepared.sha256 !== preparation.preparedSha256 || stableJson(receipt.source.selectedSamples) !== stableJson(value.source.selectedSamples))) fail('Observation does not match verified preparation receipt.');
  return freeze(clone(value));
}


// Structural validation is not authentication. Only the server-pinned importer
// may create external records; no request or model-provided flag grants trust.
function validateExternalExecution(execution, identity) {
  const real = execution.evidenceClass === 'reviewed_real_provider';
  if (execution.schemaVersion !== 2 || execution.origin !== 'external_qualification' || !['reviewed_real_provider', 'synthetic_fixture'].includes(execution.evidenceClass)
      || execution.transport !== (real ? 'external-azure-native-input-audio' : 'external-native-input-audio-fixture') || execution.baseRevisionId !== null) fail('Invalid external execution boundary.');
  if (execution.provider !== 'azure-openai' || execution.deployment !== 'serviceroad-audio-perception' || execution.modelVersion !== '2026-02-23'
      || execution.endpoint !== 'https://sr-serviceroad-perception-eus2.openai.azure.com/openai/v1/chat/completions'
      || !['gpt-audio-1.5', 'gpt-audio-1.5-2026-02-23'].includes(execution.model) || execution.api !== 'openai-v1-chat-completions') fail('External provider identity differs from the bounded qualification.');
  for (const key of ['usageHash', 'externalPreparationHash', 'callReceiptHash']) sha(execution[key], key);
  if (execution.usageHash !== hash(execution.usage)) fail('External usage hash mismatch.');
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) if (!Number.isSafeInteger(execution.usage?.[key]) || execution.usage[key] < 0) fail('External usage must be complete.');
  if (execution.usage.prompt_tokens > 128000 || execution.usage.completion_tokens > 1000 || execution.usage.total_tokens !== execution.usage.prompt_tokens + execution.usage.completion_tokens) fail('External usage exceeds the bounded qualification.');
  const association = execution.importAssociation;
  object(association, ['receiptId', 'importedAt', 'baseRevisionId', 'sourceReferenceId', 'sourceReferenceContentHash', 'trustedManifestHash', 'providerDispatchOccurred'], 'import association');
  for (const key of ['receiptId', 'baseRevisionId', 'sourceReferenceId']) requireUuid(association[key], key);
  for (const key of ['sourceReferenceContentHash', 'trustedManifestHash']) sha(association[key], key);
  const times = [execution.startedAt, execution.finishedAt, association.importedAt].map(value => typeof value === 'string' ? Date.parse(value) : NaN);
  if (times.some(value => !Number.isFinite(value)) || times[1] < times[0] || times[2] < times[1] || association.providerDispatchOccurred !== false || requireUuid(association.sourceReferenceId, 'sourceReferenceId') !== requireUuid(identity.sourceReferenceId, 'sourceReferenceId')) fail('External timestamps/import association are invalid.');
}

/** Compact quoted evidence, never raw provider instructions, transcripts, filenames, or claims of owner intent. */
export function audioObservationContext(value) {
  const set = validateAudioObservationSet(value);
  return freeze({ observationSetId: set.identity.observationSetId, observationSetHash: set.contentHash, sourceReferenceId: set.identity.sourceReferenceId, source: set.source, reviewState: set.review.state, qualification: set.qualification, trust: set.trust, claims: set.claims, coverage: set.coverage,
    ...(set.semanticAssessment ? { semanticAssessment:set.semanticAssessment } : {}),
    observations: set.observations.filter(item => item.category !== 'speech').map(item => ({ id: item.id, category: item.category, description: item.description, alternatives: item.alternatives, confidence: item.confidence, sourceWindowId: item.sourceWindowId, sourceTimeEstimate: item.sourceTimeEstimate, timingToleranceMs: item.timingToleranceMs, evidenceBasis: item.evidenceBasis })),
    components: set.components.filter(item => item.observationIds.every(id => set.observations.find(observation => observation.id === id)?.category !== 'speech')) });
}

function validateNativeExecution(execution) {
  const real = execution.evidenceClass === 'app_native_provider';
  if (execution.schemaVersion !== 3 || execution.origin !== 'app_native_attempt' || !['app_native_provider','synthetic_fixture'].includes(execution.evidenceClass) || execution.transport !== (real ? 'azure-native-input-audio' : 'app-native-input-audio-fixture')) fail('Invalid native app execution boundary.');
  requireUuid(execution.baseRevisionId, 'native baseRevisionId');
  if (execution.provider !== 'azure-openai' || execution.deployment !== 'serviceroad-audio-perception' || execution.modelVersion !== '2026-02-23' || execution.endpoint !== 'https://sr-serviceroad-perception-eus2.openai.azure.com/openai/v1/chat/completions' || !['gpt-audio-1.5','gpt-audio-1.5-2026-02-23'].includes(execution.model) || execution.api !== 'openai-v1-chat-completions') fail('Native provider identity differs from approved listener.');
  for (const key of ['usageHash','dispatchAdmissionHash','budgetReservationHash','budgetSettlementHash']) sha(execution[key], key);
  if (execution.usageHash !== hash(execution.usage)) fail('Native usage hash mismatch.');
  for (const key of ['prompt_tokens','completion_tokens','total_tokens']) if (!Number.isSafeInteger(execution.usage?.[key]) || execution.usage[key] < 0) fail('Native usage must be complete.');
  if (!nativeAudioUsageConsistent(execution.usage)) fail('Native usage modality breakdown is inconsistent.');
  const audioTokens = execution.usage?.prompt_tokens_details?.audio_tokens;
  if (execution.usage.prompt_tokens > 128000 || execution.usage.completion_tokens > 2000 || execution.usage.total_tokens !== execution.usage.prompt_tokens + execution.usage.completion_tokens || !Number.isSafeInteger(audioTokens) || audioTokens < 1 || audioTokens > execution.usage.prompt_tokens || (execution.usage.completion_tokens_details?.audio_tokens ?? 0) !== 0) fail('Native usage does not establish bounded input audio and text-only output.');
  const times = [execution.startedAt,execution.finishedAt].map(item => typeof item === 'string' ? Date.parse(item) : NaN);
  if (times.some(item => !Number.isFinite(item)) || times[1] < times[0]) fail('Invalid native request timing.');
}
