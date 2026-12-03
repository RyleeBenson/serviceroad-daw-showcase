import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMusicReferenceSnapshot } from '../src/music-reference.mjs';
import { createMusicReferenceAudioTranscription as create, correctMusicReferenceAudioTranscription as correct,
  confirmMusicReferenceAudioTranscription as confirm } from '../src/music-reference-transcription.mjs';
import { validateReferenceSourceRanges } from '../src/composition-source-locks.mjs';
const sha = value => createHash('sha256').update(value).digest('hex');
const originalBytes = Buffer.from('trusted original audio fixture bytes; decoder supplied separately');
const source = { songId: '11111111-1111-4111-8111-111111111111', assetId: '22222222-2222-4222-8222-222222222222', sha256: sha(originalBytes), contentType: 'audio/wav' };
const selection = { startSample: '12', endSample: '400', sampleRateHz: 48000 };
const decodedSource = { sampleRateHz: 48000, sampleCount: '48000', channels: 2 };
const snapshot = createMusicReferenceSnapshot({ kind: 'audio', source, originalBytes, selection });
const abc = 'X:1\nT:未完の音 🎵 e\u0301\r\nM:4/4\nL:1/4\nK:C\nC D E F |\n';
const review = { humanReviewed: true, reviewerId: 'song-owner', reviewedAt: '2026-10-04T21:00:00Z', reviewNote: 'Timing reviewed; timbre remains uncertain.' };
const make = overrides => create({ snapshot, originalBytes, decodedSource, rawAbc: abc, provider: { name: 'fixture-transcriber', model: 'test-only' }, usage: { calls: 1 }, evidence: { fixture: true }, uncertainty: ['Review rhythm'], ...overrides });
const acceptance = record => ({ ...review, originalBytes, decodedSource, expectedContentHash: record.contentHash,
  expectedRawAbcSha256: record.transcription.rawAbcSha256, expectedSelectionHash: record.transcription.selectionHash });

test('a chord-only transcription contains pitched evidence without requiring an invented solo note', () => {
  const rawAbc = 'X:1\nM:4/4\nL:1/4\nK:C\n[CEG]4 |';
  const candidate = make({ rawAbc });
  assert.equal(candidate.transcription.importStatus, 'parsed');
  assert.equal(candidate.importFailure, undefined);
  assert.equal(candidate.symbolic.tracks[0].events[0].kind, 'chord_notes');
  assert.deepEqual(candidate.symbolic.tracks[0].events[0].midiPitches, [60, 64, 67]);
  assert.equal(candidate.transcription.rawAbc, rawAbc);
  assert.equal(candidate.reviewState, 'needs_review');
});

test('retains exact Unicode/raw text and provider evidence in an immutable review candidate', () => {
  const candidate = make();
  assert.equal(candidate.kind, 'audio'); assert.equal(candidate.reviewState, 'needs_review');
  assert.equal(candidate.transcription.rawAbc, abc);
  assert.equal(candidate.transcription.rawAbcSha256, sha(Buffer.from(abc)));
  assert.equal(candidate.transcription.importStatus, 'parsed');
  assert.deepEqual(candidate.transcription.usage, { calls: 1 });
  assert.deepEqual(candidate.transcription.uncertainty, ['Review rhythm']);
  assert.equal(candidate.imported.claims.transcribedFromAudio, true);
  assert.equal(candidate.imported.claims.humanMusicalReviewRecorded, false);
  assert.ok(Object.isFrozen(candidate.transcription.provider));
  assert.throws(() => { candidate.transcription.rawAbc = ''; }, TypeError);
});

test('source bytes, decoded rate and exact selected bounds must agree', () => {
  assert.throws(() => make({ originalBytes: Buffer.from('changed') }), /match/);
  assert.throws(() => make({ decodedSource: { ...decodedSource, sampleRateHz: 44100 } }), /sample rate/);
  assert.throws(() => make({ decodedSource: { ...decodedSource, sampleCount: '399' } }), /beyond/);
  for (const bounds of [{ startSample: '400', endSample: '400' }, { startSample: -1 }, { startSample: 1.1 }, { endSample: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => make({ snapshot: { ...snapshot, selection: { ...selection, ...bounds } } }));
  }
  assert.throws(() => make({ snapshot: { ...snapshot, sourceAsset: { ...source, sha256: undefined } } }), /pinned/);
});

test('unsupported, ambiguous, empty and all-rest outputs retain source and actual provider text', () => {
  for (const rawAbc of ['', 'The likely notes are C or D.', 'X:1\nK:C\n{c}C |', 'X:1\nM:4/4\nL:1/4\nK:C\nz4 |', 'X:1\nK:C\n']) {
    const candidate = make({ rawAbc });
    assert.equal(candidate.transcription.rawAbc, rawAbc);
    assert.equal(candidate.sourceAsset.sha256, source.sha256);
    assert.equal(candidate.reviewState, 'needs_review');
    assert.ok(candidate.importFailure);
    assert.equal(candidate.symbolic, undefined);
    assert.throws(() => confirm(candidate, acceptance(candidate)), /Cannot confirm/);
  }
  assert.equal(make({ rawAbc: 'X:1\nM:4/4\nL:1/4\nK:C\nz4 |' }).transcription.importStatus, 'insufficient_evidence');
});

test('explicit corrections retain original and every previous text with reviewer linkage', () => {
  const original = make({ rawAbc: 'ambiguous 🎼' });
  const corrected = correct(original, { ...review, expectedContentHash: original.contentHash, correctedAbc: abc });
  assert.equal(original.transcription.currentAbc, 'ambiguous 🎼');
  assert.equal(corrected.transcription.rawAbc, 'ambiguous 🎼');
  assert.equal(corrected.transcription.rawAbcSha256, original.transcription.rawAbcSha256);
  assert.equal(corrected.transcription.extractionHash, original.transcription.extractionHash);
  assert.equal(corrected.transcription.corrections[0].previousAbc, 'ambiguous 🎼');
  assert.equal(corrected.transcription.corrections[0].correctedFromContentHash, original.contentHash);
  assert.equal(corrected.transcription.currentAbc, abc);
  assert.equal(corrected.importFailure, undefined);
  const second = correct(corrected, { ...review, expectedContentHash: corrected.contentHash, correctedAbc: 'still ambiguous' });
  assert.equal(second.transcription.corrections.length, 2);
  assert.equal(second.transcription.corrections[1].previousAbc, abc);
  assert.ok(second.importFailure);
});

test('confirmed audio transcription preserves sample identity and is usable by composer source locks', () => {
  const candidate = make(); const accepted = confirm(candidate, acceptance(candidate));
  assert.equal(accepted.kind, 'confirmed_transcription'); assert.equal(accepted.reviewState, 'confirmed');
  assert.deepEqual(accepted.selection, selection); assert.deepEqual(accepted.sourceAsset, candidate.sourceAsset);
  assert.equal(accepted.transcription.claims.perfectTranscription, false);
  assert.equal(accepted.symbolic.claims.humanMusicalReviewRecorded, true);
  assert.equal(accepted.transcription.review.reviewedAbcSha256, candidate.transcription.currentAbcSha256);
  const reference = { ...accepted, id: 'audio-reference' };
  assert.equal(validateReferenceSourceRanges({ referenceUses: [{ referenceId: reference.id, exact: true,
    placements: [{ sourceStartBeat: { n: 0, d: 1 }, sourceEndBeat: { n: 4, d: 1 } }] }] }, [reference]), true);
});

test('stale confirmation, changed selection, missing review and tampered evidence fail closed', () => {
  const candidate = make();
  for (const changes of [{ expectedContentHash: 'stale' }, { expectedRawAbcSha256: 'stale' }, { expectedSelectionHash: 'stale' },
    { reviewerId: '' }, { reviewedAt: 'invalid' }, { decodedSource: { ...decodedSource, channels: 1 } }]) {
    assert.throws(() => confirm(candidate, { ...acceptance(candidate), ...changes }));
  }
  assert.throws(() => confirm({ ...candidate, selection: { ...selection, endSample: '399' } }, acceptance(candidate)), /identity changed/);
  const changed = structuredClone(candidate); changed.transcription.rawAbc += 'C';
  assert.throws(() => confirm(changed, acceptance(candidate)), /evidence has changed/);
  assert.throws(() => correct(candidate, { ...review, correctedAbc: abc, expectedContentHash: 'stale' }), /Stale/);
});

test('flat stored snapshots use stored content hash as CAS while preserving a separate record hash', () => {
  const flat = { schemaVersion: 1, kind: 'audio', songId: source.songId, assetId: source.assetId, sha256: source.sha256,
    contentType: source.contentType, ...selection, contentHash: 'database-hash', id: source.assetId, createdAt: 'timestamp' };
  const candidate = make({ snapshot: flat });
  const stored = { ...candidate, contentHash: 'database-canonical-hash', id: source.assetId };
  const accepted = confirm(stored, acceptance(stored));
  assert.equal(accepted.review.reviewedFromContentHash, 'database-canonical-hash');
  assert.equal(accepted.id, undefined);
  assert.equal(accepted.transcription.sourceReferenceContentHash, 'database-hash');
});
