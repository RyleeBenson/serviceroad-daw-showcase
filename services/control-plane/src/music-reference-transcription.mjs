import { AUTHOR_MULTIWINDOW_PROTOCOL } from './audio-transcription-policy.mjs';
import { createHash } from 'node:crypto';
import { createMusicReferenceSnapshot } from './music-reference.mjs';
import { ABC_REFERENCE_PARSER_VERSION, parseMusicReferenceAbc } from './music-reference-abc.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const stableJson = value => Array.isArray(value) ? `[${value.map(stableJson).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}` : JSON.stringify(value);
const hash = value => sha256(Buffer.from(stableJson(value), 'utf8'));
const fail = message => { throw new TypeError(message); };
const clone = value => JSON.parse(JSON.stringify(value));
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function seal(value) { delete value.contentHash; value.contentHash = hash(value); return freeze(value); }
function unsignedRecord(record) { const copy = clone(record); delete copy.recordHash; return copy; }
function sealRecord(record) { record.recordHash = hash(unsignedRecord(record)); return record; }
function integer(value, label) {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) || !/^(0|[1-9]\d*)$/.test(String(value))) fail(`${label} must be an exact non-negative integer.`);
  return String(value);
}
function reviewFacts({ reviewerId, reviewedAt, reviewNote = '', humanReviewed = false }) {
  if (typeof reviewerId !== 'string' || !reviewerId.trim() || reviewerId.length > 160) fail('reviewerId must identify the human reviewer.');
  if (typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt))) fail('reviewedAt must be a valid date-time.');
  if (typeof reviewNote !== 'string' || reviewNote.length > 2000) fail('reviewNote must be text of at most 2000 characters.');
  if (typeof humanReviewed !== 'boolean') fail('humanReviewed must be an explicit boolean review attestation.');
  return { reviewerId, reviewedAt, reviewNote, humanReviewed };
}
function exactAbc(value) {
  // Empty, oversized and unsupported provider output is retained, then fails import.
  if (typeof value !== 'string') fail('rawAbc must be the actual provider text, including empty output.');
  return value;
}

/** Validates against trusted decoded metadata, never against metadata sent by the client. */
export function musicReferenceAudioTranscriptionIdentity({ snapshot, originalBytes, decodedSource }) {
  if (!snapshot || !['audio', 'confirmed_transcription'].includes(snapshot.kind)) fail('An audio reference snapshot is required.');
  const source = snapshot.sourceAsset || {
    songId: snapshot.songId, assetId: snapshot.assetId, sha256: snapshot.sha256,
    contentType: snapshot.contentType, fileName: snapshot.fileName
  };
  if (typeof source.sha256 !== 'string') fail('The source must have a pinned SHA-256.');
  const selection = snapshot.selection || { startSample: snapshot.startSample, endSample: snapshot.endSample, sampleRateHz: snapshot.sampleRateHz };
  const checked = createMusicReferenceSnapshot({ kind: 'audio', source, originalBytes, selection });
  if (!checked.sourceAsset.contentType.startsWith('audio/')) fail('The pinned source must be audio.');
  if (!checked.selection || !decodedSource) fail('Exact selected sample bounds and trusted decodedSource are required.');
  if (!Number.isSafeInteger(decodedSource.sampleRateHz) || decodedSource.sampleRateHz !== checked.selection.sampleRateHz) fail('Selection sample rate does not match decodedSource.');
  const sampleCount = integer(decodedSource.sampleCount, 'decodedSource.sampleCount');
  if (BigInt(checked.selection.endSample) > BigInt(sampleCount)) fail('Selection extends beyond the decoded source.');
  const decoded = { sampleRateHz: decodedSource.sampleRateHz, sampleCount };
  if (decodedSource.channels !== undefined) {
    if (!Number.isSafeInteger(decodedSource.channels) || decodedSource.channels < 1) fail('decodedSource.channels must be positive.');
    decoded.channels = decodedSource.channels;
  }
  if (decodedSource.sha256 !== undefined) {
    if (!/^[a-f0-9]{64}$/i.test(decodedSource.sha256)) fail('decodedSource.sha256 must be SHA-256.');
    decoded.sha256 = decodedSource.sha256.toLowerCase();
  }
  const identity = { sourceAsset: checked.sourceAsset, sourceSha256: checked.sha256, selection: checked.selection, decodedSource: decoded };
  return freeze({ ...identity, selectionHash: hash(identity) });
}

function importText(next, record) {
  delete next.imported; delete next.symbolic; delete next.importFailure;
  delete record.parserWarnings;
  try {
    if (record.provider?.protocol === AUTHOR_MULTIWINDOW_PROTOCOL && record.currentAbcSha256 === record.rawAbcSha256 && record.evidence?.outcome?.usable === false) {
      const error = new Error('The native whole-source result is incomplete or unusable; raw notation and original evidence are retained without admitting it as complete musical authority.');
      error.code = 'insufficient_evidence'; throw error;
    }
    const parsed = parseMusicReferenceAbc(Buffer.from(record.currentAbc, 'utf8'));
    if (!parsed.tracks.some(track => track.events.some(event => ['note', 'chord', 'chord_notes'].includes(event.kind)))) {
      const error = new Error('No pitched musical events were returned; empty or all-rest output requires correction.');
      error.code = 'insufficient_evidence'; throw error;
    }
    parsed.claims = { ...parsed.claims, transcribedFromAudio: true, humanMusicalReviewRecorded: false, perfectTranscription: false };
    record.parserVersion = parsed.parserVersion;
    next.imported = parsed;
    next.symbolic = clone(parsed); // Existing durable composer reads symbolic; library snapshots read imported.
    record.importStatus = 'parsed';
    record.parserWarnings = clone(parsed.warnings || []);
  } catch (error) {
    record.importStatus = error.code === 'insufficient_evidence' ? 'insufficient_evidence' : 'import_failed';
    next.importFailure = { code: error.code || 'symbolic_import_failed', message: error.message };
  }
  record.status = 'needs_review';
  next.reviewState = 'needs_review';
  next.transcription = sealRecord(record);
  return next;
}
function editable(snapshot) { const next = clone(snapshot); delete next.id; delete next.createdAt; delete next.review; return next; }
function checkedRecord(snapshot, expectedContentHash) {
  if (!expectedContentHash || snapshot?.contentHash !== expectedContentHash) fail('Stale transcription contentHash; review the current reference.');
  const record = snapshot.transcription;
  if (!record || record.kind !== 'audio_transcription' || record.recordHash !== hash(unsignedRecord(record))) fail('Transcription evidence has changed.');
  if (sha256(Buffer.from(record.rawAbc, 'utf8')) !== record.rawAbcSha256 || sha256(Buffer.from(record.currentAbc, 'utf8')) !== record.currentAbcSha256) fail('Transcription text hash has changed.');
  return clone(record);
}

/** Retain provider evidence before attempting any symbolic import. No provider is invoked here. */
export function createMusicReferenceAudioTranscription({ snapshot, originalBytes, decodedSource, rawAbc, provider, usage = null, evidence = null, uncertainty = null }) {
  const identity = musicReferenceAudioTranscriptionIdentity({ snapshot, originalBytes, decodedSource });
  exactAbc(rawAbc);
  if (!provider || typeof provider !== 'object' || Array.isArray(provider) || !Object.keys(provider).length) fail('provider must contain the actual provider identity.');
  const record = {
    schemaVersion: 1, kind: 'audio_transcription', ...clone(identity),
    parserVersion: ABC_REFERENCE_PARSER_VERSION,
    parserLimitations: ['Only the supported deterministic ABC dialect can be imported.', 'Parsed notation does not establish audio-transcription accuracy.'],
    sourceReferenceContentHash: snapshot.contentHash || null,
    rawAbc, rawAbcSha256: sha256(Buffer.from(rawAbc, 'utf8')),
    currentAbc: rawAbc, currentAbcSha256: sha256(Buffer.from(rawAbc, 'utf8')),
    provider: clone(provider), usage: clone(usage), evidence: clone(evidence), uncertainty: clone(uncertainty), corrections: [],
    claims: { perfectTranscription: false, humanMusicalReviewRecorded: false, waveformConditioning: false }
  };
  record.extractionHash = hash(record); // Stable identity of the original provider result, before parsing or correction.
  const next = editable(snapshot);
  Object.assign(next, { schemaVersion: 1, kind: 'audio', sourceAsset: identity.sourceAsset, selection: identity.selection });
  return seal(importText(next, record));
}

/** An explicit correction makes a new snapshot and keeps the original provider output verbatim. */
export function correctMusicReferenceAudioTranscription(snapshot, options = {}) {
  const record = checkedRecord(snapshot, options.expectedContentHash);
  const correctedAbc = exactAbc(options.correctedAbc);
  const review = reviewFacts(options);
  record.corrections.push({ ...review, previousAbc: record.currentAbc, previousAbcSha256: record.currentAbcSha256,
    correctedAbc, correctedAbcSha256: sha256(Buffer.from(correctedAbc, 'utf8')),
    correctedFromContentHash: snapshot.contentHash, correctedFromRecordHash: record.recordHash,
    ...(record.review ? { previousReview: clone(record.review) } : {}) });
  delete record.review;
  record.currentAbc = correctedAbc;
  record.currentAbcSha256 = sha256(Buffer.from(correctedAbc, 'utf8'));
  record.claims.humanMusicalReviewRecorded = false;
  const next = editable(snapshot); next.kind = 'audio';
  return seal(importText(next, record));
}

/** Only a freshly verified, parsed, explicitly human-reviewed interpretation becomes exact material. */
export function confirmMusicReferenceAudioTranscription(snapshot, options = {}) {
  const record = checkedRecord(snapshot, options.expectedContentHash);
  if (options.expectedRawAbcSha256 !== record.rawAbcSha256) fail('Stale raw ABC hash.');
  if (options.expectedSelectionHash !== record.selectionHash) fail('Stale selected audio hash.');
  const identity = musicReferenceAudioTranscriptionIdentity({ snapshot, originalBytes: options.originalBytes, decodedSource: options.decodedSource });
  if (identity.selectionHash !== record.selectionHash) fail('Source or decoded selection identity changed.');
  const review = { ...reviewFacts(options), reviewedFromContentHash: snapshot.contentHash,
    reviewedFromRecordHash: record.recordHash, reviewedAbcSha256: record.currentAbcSha256, rawAbcSha256: record.rawAbcSha256, selectionHash: record.selectionHash };
  const next = importText(editable(snapshot), record);
  if (next.importFailure) fail(`Cannot confirm transcription: ${next.importFailure.message}`);
  next.kind = 'confirmed_transcription'; next.reviewState = 'confirmed'; next.review = review;
  record.status = 'confirmed'; record.review = review; record.claims.humanMusicalReviewRecorded = review.humanReviewed;
  next.transcription = sealRecord(record);
  for (const imported of [next.imported, next.symbolic]) {
    imported.reviewState = 'confirmed';
    imported.claims = { ...imported.claims, transcribedFromAudio: true, humanMusicalReviewRecorded: review.humanReviewed, perfectTranscription: false };
  }
  next.provenance = { ...(next.provenance || {}), reviewedFromSnapshotHash: snapshot.contentHash,
    transcriptionRecordHash: record.recordHash, sourceAudioSha256: record.sourceSha256, selectionHash: record.selectionHash };
  return seal(next);
}
