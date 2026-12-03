import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { freezeProduction, productionHash } from './production-decision.mjs';

const fail = message => { throw new HttpError(400, 'invalid_production_review', message); };
const digest = (value, label) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(`${label} requires an exact SHA-256.`); return value; };
const text = (value, label, max = 2000) => { if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${label} requires bounded text.`); return value; };
function object(value, keys, label) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) fail(`${label} has unsupported fields.`); }
function validateCompilation(compilation) {
  if (!compilation || compilation.schemaVersion !== 1 || !['executable', 'review_required'].includes(compilation.status)) fail('Review needs a retained nonblocked input compilation.');
  const { contentHash, ...body } = compilation;
  if (productionHash(body) !== contentHash || !compilation.exactEffectiveInput || sha256Hex(compilation.exactEffectiveInput) !== compilation.exactEffectiveInputHash) fail('Compilation or exact effective input hash differs.');
}

/** Immutable comparison receipt; technical success never accepts taste or replaces a take. */
export function createProductionReview({ compilation, outputs, technicalChecks = [], ownerFeedback = null }) {
  validateCompilation(compilation);
  if (!Array.isArray(outputs) || !outputs.length || outputs.length > 32) fail('Review needs 1–32 returned output assets.');
  const seen = new Set();
  const assets = outputs.map(output => {
    object(output, ['assetId', 'sha256', 'byteCount', 'bytes', 'contentType'], 'output');
    const assetId = requireUuid(output.assetId, 'output.assetId'); if (seen.has(assetId)) fail('Output asset IDs must be distinct.'); seen.add(assetId);
    digest(output.sha256, 'output.sha256');
    if (output.contentType !== undefined) text(output.contentType, 'output.contentType', 160);
    if (!Number.isSafeInteger(output.byteCount) || output.byteCount < 1) fail('Output byte count must be positive.');
    const hasBytes = Buffer.isBuffer(output.bytes) || output.bytes instanceof Uint8Array;
    if (output.bytes !== undefined && !hasBytes) fail('Output bytes must be bytes, not a filename or URL.');
    if (hasBytes && (output.bytes.length !== output.byteCount || sha256Hex(output.bytes) !== output.sha256)) fail('Returned output bytes do not match their exact retained asset hash.');
    return { assetId, sha256: output.sha256, byteCount: output.byteCount, contentType: output.contentType ?? 'audio/wav', identityEvidence: hasBytes ? 'verified_output_bytes' : 'server_saved_asset_hash', bytesVerifiedHere: hasBytes };
  }).sort((a, b) => a.assetId.localeCompare(b.assetId));
  if (!Array.isArray(technicalChecks) || technicalChecks.length > 64) fail('Technical checks must be bounded.');
  const checks = technicalChecks.map(check => {
    object(check, ['id', 'status', 'detail', 'evidenceHash'], 'technical check');
    text(check.id, 'check.id', 100); text(check.detail, 'check.detail'); digest(check.evidenceHash, 'check.evidenceHash');
    if (!['passed', 'failed', 'unknown'].includes(check.status)) fail('Technical status must distinguish passed, failed and unknown.');
    return structuredClone(check);
  });
  if (new Set(checks.map(check => check.id)).size !== checks.length) fail('Technical check IDs must be distinct.');
  if (ownerFeedback !== null) {
    object(ownerFeedback, ['reviewerId', 'rating', 'note', 'listenedAssetHashes'], 'owner feedback');
    text(ownerFeedback.reviewerId, 'reviewerId', 160); text(ownerFeedback.note, 'listening note');
    if (!['keep', 'maybe', 'reject'].includes(ownerFeedback.rating) || !Array.isArray(ownerFeedback.listenedAssetHashes) || !ownerFeedback.listenedAssetHashes.length
      || ownerFeedback.listenedAssetHashes.some(hash => !assets.some(asset => asset.sha256 === hash))) fail('Listening feedback must name its exact returned assets and explicit owner rating.');
  }
  const value = { schemaVersion: 1, kind: 'production_review',
    binding: { songId: compilation.binding.songId, currentRevisionId: compilation.binding.currentRevisionId, decisionHash: compilation.binding.decisionHash,
      compilationHash: compilation.contentHash, exactEffectiveInputHash: compilation.exactEffectiveInputHash, submittedRequestHash: compilation.submittedRequestHash,
      sourceSetHash: compilation.binding.sourceSetHash, observationSetHashes: [...compilation.binding.observationSetHashes], protectionHash: compilation.binding.protectionHash,
      outputAssetSetHash: productionHash(assets.map(({ assetId, sha256, byteCount }) => ({ assetId, sha256, byteCount }))) },
    outputs: assets, technical: { status: checks.some(x => x.status === 'failed') ? 'failed' : checks.length && checks.every(x => x.status === 'passed') ? 'checks_passed' : 'unqualified', checks },
    sourceInfluence: { status: 'unqualified', evidence: 'Exact retained inputs and outputs permit comparison; no acoustic source-influence result is inferred.' },
    adherence: { status: 'unqualified' }, preservation: { status: 'unqualified', exactPcmProof: false }, unwantedChanges: { status: 'unqualified' },
    productionQuality: { status: 'unqualified' }, uncertainty: ['Technical validity does not establish audible adherence or musical usefulness.', 'Machine listening is fallible evidence and cannot approve taste.'],
    ownerListening: ownerFeedback ? { status: 'owner_reported', ...structuredClone(ownerFeedback) } : { status: 'not_performed' },
    repairCategories: ['interpretation', 'composition', 'compilation_render_adherence', 'production_quality'],
    acceptance: { automaticallyAccepted: false, acceptedAssetChanged: false, requiresSameSongKeep: true } };
  return freezeProduction({ ...value, contentHash: productionHash(value) });
}

export function validateProductionReview(value, { compilation, outputs } = {}) {
  if (!value || value.schemaVersion !== 1 || value.kind !== 'production_review') fail('Unsupported review version.');
  object(value, ['schemaVersion', 'kind', 'binding', 'outputs', 'technical', 'sourceInfluence', 'adherence', 'preservation', 'unwantedChanges', 'productionQuality', 'uncertainty', 'ownerListening', 'repairCategories', 'acceptance', 'contentHash'], 'review');
  const { contentHash, ...body } = value;
  if (productionHash(body) !== contentHash) fail('Immutable review hash mismatch.');
  if (stableJson(value.acceptance) !== stableJson({ automaticallyAccepted: false, acceptedAssetChanged: false, requiresSameSongKeep: true })) fail('A review cannot automatically accept taste or replace a recording.');
  for (const key of ['adherence', 'unwantedChanges', 'productionQuality']) if (stableJson(value[key]) !== stableJson({ status: 'unqualified' })) fail('A retained identity receipt cannot promote unqualified musical evidence to a pass.');
  if (stableJson(value.preservation) !== stableJson({ status: 'unqualified', exactPcmProof: false }) || value.sourceInfluence?.status !== 'unqualified') fail('A retained identity receipt cannot establish source influence or exact preservation.');
  const expectedRepairs = ['interpretation', 'composition', 'compilation_render_adherence', 'production_quality'];
  if (stableJson(value.repairCategories) !== stableJson(expectedRepairs)) fail('Review repair categories differ from the supported contract.');
  object(value.binding, ['songId', 'currentRevisionId', 'decisionHash', 'compilationHash', 'exactEffectiveInputHash', 'submittedRequestHash', 'sourceSetHash', 'observationSetHashes', 'protectionHash', 'outputAssetSetHash'], 'review binding');
  requireUuid(value.binding.songId, 'review.songId'); requireUuid(value.binding.currentRevisionId, 'review.currentRevisionId');
  for (const key of ['decisionHash', 'compilationHash', 'exactEffectiveInputHash', 'submittedRequestHash', 'sourceSetHash', 'protectionHash', 'outputAssetSetHash']) digest(value.binding[key], key);
  if (!Array.isArray(value.binding.observationSetHashes) || value.binding.observationSetHashes.length > 512) fail('Observation bindings must be bounded.');
  value.binding.observationSetHashes.forEach(hash => digest(hash, 'observation hash'));
  if (!Array.isArray(value.outputs) || !value.outputs.length || value.outputs.length > 32) fail('Review outputs must be bounded.');
  const savedOutputs = value.outputs.map(asset => {
    object(asset, ['assetId', 'sha256', 'byteCount', 'contentType', 'identityEvidence', 'bytesVerifiedHere'], 'saved output');
    requireUuid(asset.assetId, 'output.assetId'); digest(asset.sha256, 'output.sha256'); text(asset.contentType, 'output.contentType', 160);
    if (!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || typeof asset.bytesVerifiedHere !== 'boolean' || asset.identityEvidence !== (asset.bytesVerifiedHere ? 'verified_output_bytes' : 'server_saved_asset_hash')) fail('Invalid saved output identity evidence.');
    return { assetId: asset.assetId, sha256: asset.sha256, byteCount: asset.byteCount };
  }).sort((a, b) => a.assetId.localeCompare(b.assetId));
  if (new Set(savedOutputs.map(x => x.assetId)).size !== savedOutputs.length || productionHash(savedOutputs) !== value.binding.outputAssetSetHash) fail('Saved output asset set hash differs.');
  object(value.technical, ['status', 'checks'], 'technical');
  if (!Array.isArray(value.technical.checks) || value.technical.checks.length > 64) fail('Technical checks must be bounded.');
  for (const check of value.technical.checks) {
    object(check, ['id', 'status', 'detail', 'evidenceHash'], 'technical check');
    text(check.id, 'check.id', 100); text(check.detail, 'check.detail'); digest(check.evidenceHash, 'check.evidenceHash');
    if (!['passed', 'failed', 'unknown'].includes(check.status)) fail('Invalid technical check status.');
  }
  const checks = value.technical.checks;
  const technicalStatus = checks.some(x => x.status === 'failed') ? 'failed' : checks.length && checks.every(x => x.status === 'passed') ? 'checks_passed' : 'unqualified';
  if (new Set(checks.map(x => x.id)).size !== checks.length || value.technical.status !== technicalStatus) fail('Technical result does not match exact recorded checks.');
  if (value.ownerListening?.status === 'owner_reported') {
    object(value.ownerListening, ['status', 'reviewerId', 'rating', 'note', 'listenedAssetHashes'], 'owner listening');
    text(value.ownerListening.reviewerId, 'reviewerId', 160); text(value.ownerListening.note, 'listening note');
    if (!['keep', 'maybe', 'reject'].includes(value.ownerListening.rating) || !Array.isArray(value.ownerListening.listenedAssetHashes) || !value.ownerListening.listenedAssetHashes.length || value.ownerListening.listenedAssetHashes.some(hash => !savedOutputs.some(asset => asset.sha256 === hash))) fail('Listening feedback must identify exact returned assets.');
  } else if (stableJson(value.ownerListening) !== stableJson({ status: 'not_performed' })) fail('Unsupported listening qualification.');
  if (compilation) {
    validateCompilation(compilation);
    const expected = { songId: compilation.binding.songId, currentRevisionId: compilation.binding.currentRevisionId, decisionHash: compilation.binding.decisionHash,
      compilationHash: compilation.contentHash, exactEffectiveInputHash: compilation.exactEffectiveInputHash, submittedRequestHash: compilation.submittedRequestHash,
      sourceSetHash: compilation.binding.sourceSetHash, observationSetHashes: compilation.binding.observationSetHashes, protectionHash: compilation.binding.protectionHash, outputAssetSetHash: value.binding.outputAssetSetHash };
    if (stableJson(value.binding) !== stableJson(expected)) fail('Review does not bind this exact compilation.');
  }
  if (outputs) {
    const set = outputs.map(({ assetId, sha256, byteCount, bytes }) => {
      if (bytes !== undefined && (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) || bytes.length !== byteCount || sha256Hex(bytes) !== sha256)) fail('Returned output bytes differ from reviewed asset identities.');
      return { assetId: requireUuid(assetId, 'assetId'), sha256, byteCount };
    }).sort((a, b) => a.assetId.localeCompare(b.assetId));
    if (productionHash(set) !== value.binding.outputAssetSetHash) fail('Returned output asset identities changed after review.');
  }
  return freezeProduction(JSON.parse(stableJson(value)));
}
