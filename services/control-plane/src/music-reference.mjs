import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
const kinds = new Set(['lyrics', 'notes', 'audio', 'midi', 'abc', 'score', 'confirmed_transcription']);
const reviewStates = new Set(['confirmed', 'needs_review']);

function fail(path, message) { throw new TypeError(`${path}: ${message}`); }

function normalizeUuid(value, path) {
  if (typeof value !== 'string' || !UUID.test(value)) fail(path, 'must be a UUID.');
  return value.toLowerCase();
}

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function cloneJson(value, path, maxBytes = 32_768) {
  let serialized;
  try { serialized = JSON.stringify(value ?? {}); }
  catch { fail(path, 'must be JSON serializable.'); }
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) fail(path, `must not exceed ${maxBytes} bytes.`);
  try { return JSON.parse(serialized); }
  catch { fail(path, 'must be JSON serializable.'); }
}

function freezeTree(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeTree(child);
  return value;
}

function sourceSnapshot(source, kind, originalBytes) {
  if ((kind === 'lyrics' || kind === 'notes') && source == null && originalBytes == null) return { linked: null, bytes: null };
  if (!source || typeof source !== 'object' || Array.isArray(source)) fail('source', 'must be an object containing the linked asset identity.');
  if (!Buffer.isBuffer(originalBytes) && !(originalBytes instanceof Uint8Array)) {
    fail('originalBytes', 'must be the bytes read from the linked source asset.');
  }
  const bytes = Buffer.from(originalBytes);
  const actualSha = sha256(bytes);
  if (source.sha256 !== undefined && (typeof source.sha256 !== 'string' || !SHA256.test(source.sha256) || source.sha256.toLowerCase() !== actualSha)) {
    fail('source.sha256', 'does not match the linked source asset bytes.');
  }
  const contentType = String(source.contentType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  if (!contentType || contentType.length > 160) fail('source.contentType', 'must be a valid content type.');
  const fileName = source.fileName == null ? null : String(source.fileName);
  if (fileName !== null && (!fileName || fileName.length > 240 || /[\u0000-\u001f\u007f]/.test(fileName))) fail('source.fileName', 'must contain 1 to 240 printable characters.');
  const linked = {
    songId: normalizeUuid(source.songId, 'source.songId'),
    assetId: normalizeUuid(source.assetId, 'source.assetId'),
    sha256: actualSha,
    byteCount: String(bytes.length),
    contentType,
    ...(fileName ? { fileName } : {})
  };
  if (kind === 'abc' && !contentType.startsWith('text/x-abc')) fail('source.contentType', 'ABC references require text/x-abc content.');
  if (kind === 'midi' && !['audio/midi', 'audio/x-midi', 'application/x-midi', 'application/vnd.midi'].includes(contentType)) {
    fail('source.contentType', 'MIDI references require a MIDI content type.');
  }
  return { linked, bytes };
}

function normalizeSelection(selection) {
  if (selection == null) return null;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) fail('selection', 'must be an object.');
  const canonicalInteger = (value, path) => {
    const text = String(value);
    if (!/^(?:0|[1-9]\d*)$/.test(text)) fail(path, 'must be a non-negative exact integer.');
    return text;
  };
  const startSample = canonicalInteger(selection.startSample, 'selection.startSample');
  const endSample = canonicalInteger(selection.endSample, 'selection.endSample');
  if (BigInt(endSample) <= BigInt(startSample)) fail('selection.endSample', 'must be greater than startSample.');
  if (!Number.isSafeInteger(selection.sampleRateHz) || selection.sampleRateHz < 1 || selection.sampleRateHz > 768_000) {
    fail('selection.sampleRateHz', 'must be an integer in [1, 768000].');
  }
  return { startSample, endSample, sampleRateHz: selection.sampleRateHz };
}

function exactText(value, path) {
  if (typeof value !== 'string' || !value.length) fail(path, 'must be a non-empty exact source string.');
  if (Buffer.byteLength(value, 'utf8') > 200_000) fail(path, 'must not exceed 200000 UTF-8 bytes.');
  return value;
}

/**
 * Build a source-bound immutable reference record. The caller must supply the actual
 * linked asset bytes, rather than a JSON hash claim, so the identity check is local.
 * Text is kept exactly as provided; no trimming or normalization is performed.
 */
export function createMusicReferenceSnapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('input', 'must be an object.');
  const kind = input.kind;
  if (!kinds.has(kind)) fail('kind', `must be one of ${[...kinds].join(', ')}.`);
  const { linked, bytes } = sourceSnapshot(input.source, kind, input.originalBytes);
  const intendedRole = input.intendedRole == null ? null : String(input.intendedRole);
  if (intendedRole !== null && (!intendedRole.trim() || intendedRole.length > 160 || /[\u0000-\u001f\u007f]/.test(intendedRole))) {
    fail('intendedRole', 'must contain 1 to 160 printable characters.');
  }
  const selection = normalizeSelection(input.selection);
  if (selection && kind !== 'audio') fail('selection', 'sample bounds are supported only for audio references.');
  const provenance = cloneJson(input.provenance, 'provenance');
  const snapshot = {
    schemaVersion: 1,
    kind,
    sha256: linked?.sha256 || null,
    ...(linked ? { sourceAsset: linked } : {}),
    ...(selection ? { selection } : {}),
    ...(intendedRole ? { intendedRole } : {}),
    origin: 'supplied',
    reviewState: 'needs_review',
    provenance
  };

  if (kind === 'lyrics' || kind === 'notes') {
    snapshot.text = exactText(input.text, 'text');
    snapshot.sha256 = sha256(Buffer.from(snapshot.text, 'utf8'));
    snapshot.origin = kind === 'lyrics' ? (input.origin || 'supplied') : 'supplied';
    if (kind === 'lyrics' && !['supplied', 'requested_draft'].includes(snapshot.origin)) fail('origin', 'lyrics origin must be supplied or requested_draft.');
    if (kind === 'lyrics' && snapshot.origin === 'requested_draft' && input.lyricsWritingExplicitlyRequested !== true) {
      fail('lyricsWritingExplicitlyRequested', 'must be true before a requested-draft lyric source can be created.');
    }
    snapshot.reviewState = snapshot.origin === 'supplied' ? 'confirmed' : 'needs_review';
  } else if (kind === 'audio') {
    if (input.text !== undefined) snapshot.text = exactText(input.text, 'text');
  } else {
    const imported = cloneJson(input.imported, 'imported', 4 * 1024 * 1024);
    if (!imported || typeof imported !== 'object' || Array.isArray(imported)) fail('imported', 'must contain the deterministic symbolic import.');
    snapshot.imported = imported;
    snapshot.reviewState = 'needs_review';
  }

  if (input.reviewState !== undefined) {
    if (!reviewStates.has(input.reviewState)) fail('reviewState', 'must be confirmed or needs_review.');
    if (snapshot.reviewState === 'needs_review' && input.reviewState === 'confirmed') {
      fail('reviewState', 'derived references must be confirmed by creating a new reviewed snapshot.');
    }
    snapshot.reviewState = input.reviewState;
  }
  snapshot.contentHash = sha256(Buffer.from(stableJson(snapshot), 'utf8'));
  return freezeTree(snapshot);
}

/** Return a new immutable confirmed snapshot while preserving the original snapshot. */
export function confirmMusicReferenceSnapshot(snapshot, { reviewerId, reviewedAt, reviewNote = '' } = {}) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.schemaVersion !== 1) fail('snapshot', 'must be a version-1 reference snapshot.');
  if (snapshot.kind === 'score') fail('snapshot.kind', 'an image-score extraction can only become confirmed_transcription after musical events are explicitly reviewed.');
  if (typeof reviewerId !== 'string' || !reviewerId.trim() || reviewerId.length > 160) fail('reviewerId', 'must identify the human reviewer.');
  if (typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt))) fail('reviewedAt', 'must be a valid date-time string.');
  if (typeof reviewNote !== 'string') fail('reviewNote', 'must be a string.');
  const note = reviewNote;
  if (note.length > 2000) fail('reviewNote', 'must not exceed 2000 characters.');
  if (reviewerId !== undefined && (typeof reviewerId !== 'string' || !reviewerId.trim() || reviewerId.length > 160)) fail('reviewerId', 'must be a non-empty identifier.');
  if (reviewedAt !== undefined && (typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt)))) fail('reviewedAt', 'must be a valid date-time string.');
  const next = JSON.parse(JSON.stringify(snapshot));
  next.reviewState = 'confirmed';
  next.review = {
    reviewedFromContentHash: snapshot.contentHash || sha256(Buffer.from(stableJson(snapshot), 'utf8')),
    ...(reviewerId ? { reviewerId } : {}),
    ...(reviewedAt ? { reviewedAt } : {}),
    reviewNote: note
  };
  delete next.contentHash;
  next.contentHash = sha256(Buffer.from(stableJson(next), 'utf8'));
  return freezeTree(next);
}

/** Confirm human-reviewed score events as a new immutable transcription snapshot. */
export function confirmMusicReferenceTranscriptionSnapshot(snapshot, {
  originalBytes, events, reviewerId, reviewedAt, reviewNote = ''
} = {}) {
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.kind !== 'score' || !snapshot.sourceAsset) {
    fail('snapshot', 'must be a version-1 image-score reference with linked source identity.');
  }
  if (!Array.isArray(events) || events.length < 1 || events.length > 100_000) fail('events', 'must contain 1 to 100000 explicitly reviewed musical events.');
  const normalizedEvents = events.map((event, index) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) fail(`events[${index}]`, 'must be an object.');
    if (!['note', 'rest', 'chord'].includes(event.kind)) fail(`events[${index}].kind`, 'must be note, rest, or chord.');
    const startQuarterNotes = normalizeExactRational(event.startQuarterNotes, `events[${index}].startQuarterNotes`);
    const durationQuarterNotes = normalizeExactRational(event.durationQuarterNotes, `events[${index}].durationQuarterNotes`);
    if (BigInt(startQuarterNotes.numerator) < 0n) fail(`events[${index}].startQuarterNotes`, 'must be non-negative.');
    if (BigInt(durationQuarterNotes.numerator) <= 0n) fail(`events[${index}].durationQuarterNotes`, 'must be positive.');
    const location = event.sourceLocation;
    if (!location || !Number.isSafeInteger(location.page) || location.page < 1 || !Number.isSafeInteger(location.measure) || location.measure < 1) {
      fail(`events[${index}].sourceLocation`, 'must include positive page and measure numbers.');
    }
    if (event.kind === 'note' && !((Number.isInteger(event.midi) && event.midi >= 0 && event.midi <= 127)
      || (typeof event.pitchName === 'string' && event.pitchName.trim()))) {
      fail(`events[${index}]`, 'a reviewed note must have a MIDI pitch or pitch name.');
    }
    if (event.kind === 'chord' && !((Array.isArray(event.midiPitches) && event.midiPitches.length >= 2
      && event.midiPitches.every((pitch, pitchIndex, list) => Number.isInteger(pitch) && pitch >= 0 && pitch <= 127 && (!pitchIndex || pitch > list[pitchIndex - 1])))
      || (typeof event.chordSymbol === 'string' && event.chordSymbol.trim()))) {
      fail(`events[${index}]`, 'a reviewed chord must have ordered MIDI pitches or a chord symbol.');
    }
    return {
      ...cloneJson(event, `events[${index}]`, 4096),
      startQuarterNotes,
      durationQuarterNotes,
      sourceLocation: cloneJson(location, `events[${index}].sourceLocation`, 1024)
    };
  });
  if (typeof reviewerId !== 'string' || !reviewerId.trim() || reviewerId.length > 160) fail('reviewerId', 'must identify the human reviewer.');
  if (typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt))) fail('reviewedAt', 'must be a valid date-time string.');
  if (typeof reviewNote !== 'string' || reviewNote.length > 2000) fail('reviewNote', 'must be a string of at most 2000 characters.');
  if (!Buffer.isBuffer(originalBytes) && !(originalBytes instanceof Uint8Array)) fail('originalBytes', 'must be the linked original score bytes.');
  const bytes = Buffer.from(originalBytes);
  if (sha256(bytes) !== snapshot.sourceAsset.sha256) fail('originalBytes', 'do not match the linked score source asset.');
  const imported = {
    format: 'reviewed_score_transcription',
    parserVersion: 'service-road-confirmed-score-events-v1',
    sourceAnalysisContentHash: snapshot.contentHash,
    analysisEvidenceSha256: snapshot.analysisEvidenceSha256 || snapshot.imported?.analysisEvidenceSha256 || null,
    events: normalizedEvents,
    review: { reviewerId, reviewedAt, reviewNote }
  };
  const next = createMusicReferenceSnapshot({
    kind: 'confirmed_transcription',
    source: snapshot.sourceAsset,
    originalBytes: bytes,
    intendedRole: snapshot.intendedRole,
    provenance: { ...(snapshot.provenance || {}), reviewedFromSnapshotHash: snapshot.contentHash },
    imported
  });
  const confirmed = JSON.parse(JSON.stringify(next));
  confirmed.reviewState = 'confirmed';
  confirmed.review = { reviewerId, reviewedAt, reviewNote, sourceAnalysisContentHash: snapshot.contentHash };
  delete confirmed.contentHash;
  confirmed.contentHash = sha256(Buffer.from(stableJson(confirmed), 'utf8'));
  return freezeTree(confirmed);
}

function normalizeExactRational(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'must be an exact {numerator, denominator} pair.');
  const numerator = String(value.numerator);
  const denominator = String(value.denominator);
  if (!/^-?(?:0|[1-9]\d*)$/.test(numerator) || !/^[1-9]\d*$/.test(denominator)) fail(path, 'must contain integer strings and a positive denominator.');
  let top = BigInt(numerator);
  let bottom = BigInt(denominator);
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a || 1n; };
  const divisor = gcd(top < 0n ? -top : top, bottom);
  top /= divisor;
  bottom /= divisor;
  return { numerator: String(top), denominator: String(bottom) };
}

export const musicReferenceKinds = Object.freeze([...kinds]);
export const musicReferenceReviewStates = Object.freeze([...reviewStates]);
