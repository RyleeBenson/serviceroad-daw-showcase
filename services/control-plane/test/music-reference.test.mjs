import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  confirmMusicReferenceSnapshot,
  confirmMusicReferenceTranscriptionSnapshot,
  createMusicReferenceSnapshot
} from '../src/music-reference.mjs';
import { importMusicReferenceAbc, parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import { importMusicReferenceMidi, parseMusicReferenceMidi } from '../src/music-reference-midi.mjs';
import { addRational, rational } from '../src/music-reference-rational.mjs';

const songId = '9ecbf29f-5a07-4d4a-bac0-ec266e473fdc';
const assetId = '135c832c-3f72-49aa-a466-c4396c80d246';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceFor = (bytes, contentType, overrides = {}) => ({ songId, assetId, sha256: sha(bytes), contentType, fileName: 'reference', ...overrides });

function vlq(number) {
  let value = number;
  const out = [value & 0x7f];
  while ((value >>= 7)) out.unshift((value & 0x7f) | 0x80);
  return out;
}

function chunk(name, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([Buffer.from(name), size, data]);
}

function midiFixture({ smpte = false, openNote = false } = {}) {
  const track = Buffer.from([
    0x00, 0xff, 0x03, 0x04, ...Buffer.from('Lead'),
    0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08,
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
    0x00, 0x90, 0x3c, 0x64,
    ...vlq(240), 0xb0, 0x40, 0x7f,
    ...(openNote ? [] : [...vlq(240), 0x80, 0x3c, 0x20]),
    0x00, 0xff, 0x2f, 0x00
  ]);
  const header = Buffer.alloc(6);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(1, 2);
  header.writeUInt16BE(smpte ? 0xe728 : 480, 4);
  return Buffer.concat([chunk('MThd', header), chunk('MTrk', track)]);
}

test('rational arithmetic reduces values and preserves exact fractions', () => {
  assert.deepEqual(rational(6, 8), { numerator: '3', denominator: '4' });
  assert.deepEqual(addRational(rational(1, 3), rational(1, 6)), rational(1, 2));
});

test('lyrics and notes remain exact and requested-draft lyrics require explicit owner intent', () => {
  const lyrics = '  Keep this\r\nexact.  ';
  const snapshot = createMusicReferenceSnapshot({ kind: 'lyrics', text: lyrics, provenance: { source: 'conversation' } });
  assert.equal(snapshot.text, lyrics);
  assert.equal(snapshot.sha256, sha(Buffer.from(lyrics, 'utf8')));
  assert.equal(snapshot.reviewState, 'confirmed');
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.provenance), true);
  assert.throws(() => createMusicReferenceSnapshot({ kind: 'lyrics', text: 'Draft me', origin: 'requested_draft' }), /must be true/);
  const requested = createMusicReferenceSnapshot({ kind: 'lyrics', text: 'Draft me', origin: 'requested_draft', lyricsWritingExplicitlyRequested: true });
  assert.equal(requested.origin, 'requested_draft');
  assert.equal(requested.reviewState, 'needs_review');
});

test('audio reference source bounds require canonical exact sample indices', () => {
  const bytes = Buffer.from('immutable audio bytes');
  assert.throws(() => createMusicReferenceSnapshot({
    kind: 'audio', source: sourceFor(bytes, 'audio/wav'), originalBytes: bytes,
    selection: { startSample: '000', endSample: '1200', sampleRateHz: 48000 }
  }), /non-negative exact integer/);
  const snapshot = createMusicReferenceSnapshot({
    kind: 'audio', source: sourceFor(bytes, 'audio/wav'), originalBytes: bytes,
    selection: { startSample: '0', endSample: '1200', sampleRateHz: 48000 },
    intendedRole: 'low tuned guitar feel; keep the noisy pick attack'
  });
  assert.deepEqual(snapshot.selection, { startSample: '0', endSample: '1200', sampleRateHz: 48000 });
  assert.equal(snapshot.intendedRole, 'low tuned guitar feel; keep the noisy pick attack');
  assert.throws(() => createMusicReferenceSnapshot({ kind: 'audio', source: sourceFor(bytes, 'audio/wav'), originalBytes: Buffer.from('changed') }), /does not match/);
});

test('MIDI import retains exact PPQN event timing, metadata, locations, and source hash', () => {
  const bytes = midiFixture();
  const parsed = parseMusicReferenceMidi(bytes);
  assert.equal(parsed.ppqn, 480);
  assert.equal(parsed.tracks[0].name, 'Lead');
  assert.deepEqual(parsed.timeSignatures[0], {
    tick: '0', numerator: 4, denominator: 4,
    metronomeClickClocks: 24, thirtySecondsPerQuarter: 8,
    sourceLocation: { trackIndex: 0, eventOrdinal: 1, tick: 0 }
  });
  assert.deepEqual(parsed.events[0].startQuarterNotes, { numerator: '0', denominator: '1' });
  assert.deepEqual(parsed.events[0].durationQuarterNotes, { numerator: '1', denominator: '1' });
  assert.deepEqual(parsed.editableGrid, { status: 'exact_grid_candidate', sixteenthsPerBar: 16 });
  assert.equal(parsed.unprojectedEvents[0].type, 'control_change');
  assert.deepEqual(parsed.unprojectedEvents[0].quarterNotePosition, { numerator: '1', denominator: '2' });
  assert.equal(parsed.importReadiness, 'needs_review_source_extras');
  const snapshot = importMusicReferenceMidi(bytes, { source: sourceFor(bytes, 'audio/midi'), intendedRole: 'riff source' });
  assert.equal(snapshot.sha256, sha(bytes));
  assert.equal(snapshot.imported.sha256, sha(bytes));
  assert.equal(snapshot.reviewState, 'needs_review');
  assert.equal(snapshot.imported.events[0].sourceLocation.trackIndex, 0);
});

test('MIDI import rejects SMPTE time and never invents a missing note end', () => {
  const smpte = midiFixture({ smpte: true });
  assert.throws(() => parseMusicReferenceMidi(smpte), /SMPTE/);
  const openNote = parseMusicReferenceMidi(midiFixture({ openNote: true }));
  assert.equal(openNote.events.length, 0);
  assert.ok(openNote.warnings.some(item => item.code === 'unmatched_note_on'));
  assert.equal(openNote.importReadiness, 'reference_only_unmatched_notes');
});

test('ABC import preserves exact text and exact rational score positions with measure locations', () => {
  const abc = 'X:1\nT:Small score\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:mel name="Melody"\n[V:mel] C2 D E F G A B | c8 |]\n';
  const bytes = Buffer.from(abc, 'utf8');
  const parsed = parseMusicReferenceAbc(bytes);
  assert.equal(parsed.exactSourceText, abc);
  assert.equal(parsed.tracks[0].id, 'mel');
  assert.equal(parsed.tracks[0].events[0].midi, 60);
  assert.deepEqual(parsed.tracks[0].events[0].startQuarterNotes, { numerator: '0', denominator: '1' });
  assert.deepEqual(parsed.tracks[0].events[0].durationQuarterNotes, { numerator: '1', denominator: '1' });
  assert.deepEqual(parsed.tracks[0].events[1].startQuarterNotes, { numerator: '1', denominator: '1' });
  assert.equal(parsed.tracks[0].events[7].sourceLocation.measure, 2);
  assert.equal(parsed.tempo.quarterBpm.numerator, '120');
  assert.equal(parsed.reviewState, 'needs_review');
  const snapshot = importMusicReferenceAbc(bytes, { source: sourceFor(bytes, 'text/x-abc; charset=utf-8') });
  assert.equal(snapshot.imported.exactSourceText, abc);
  assert.equal(snapshot.sourceAsset.contentType, 'text/x-abc');
});

test('ABC parser fails closed on repeat expansion and unsupported tuplets', () => {
  const prefix = 'X:1\nM:4/4\nL:1/8\nK:C\n';
  assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}C D E F G A B c |:`, 'utf8')), /repeat bars are not expanded/);
  assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}(3ABC|`, 'utf8')), /notation token/);
});

test('reviewing extracted score events creates a new confirmed-transcription snapshot', () => {
  const bytes = Buffer.from('score image bytes');
  const score = createMusicReferenceSnapshot({
    kind: 'score', source: sourceFor(bytes, 'image/png'), originalBytes: bytes,
    intendedRole: 'melody source', provenance: { source: 'luna_page_extraction' },
    imported: { analysisEvidenceSha256: 'a'.repeat(64), page: 1 }
  });
  assert.throws(() => confirmMusicReferenceSnapshot(score, { reviewerId: 'owner', reviewedAt: '2026-09-29T12:00:00Z' }), /confirmed_transcription/);
  const confirmed = confirmMusicReferenceTranscriptionSnapshot(score, {
    originalBytes: bytes,
    reviewerId: 'owner', reviewedAt: '2026-09-29T12:00:00Z', reviewNote: 'Corrected one accidental.',
    events: [{
      kind: 'note', midi: 60,
      startQuarterNotes: { numerator: '0', denominator: '1' },
      durationQuarterNotes: { numerator: '1', denominator: '2' },
      sourceLocation: { page: 1, measure: 1, staff: 'treble' }
    }]
  });
  assert.equal(score.reviewState, 'needs_review');
  assert.equal(confirmed.kind, 'confirmed_transcription');
  assert.equal(confirmed.reviewState, 'confirmed');
  assert.equal(confirmed.sha256, sha(bytes));
  assert.equal(confirmed.imported.events[0].midi, 60);
  assert.notEqual(confirmed.contentHash, score.contentHash);
  assert.throws(() => confirmMusicReferenceTranscriptionSnapshot(score, {
    originalBytes: Buffer.from('different'), reviewerId: 'owner', reviewedAt: '2026-09-29T12:00:00Z',
    events: [{ kind: 'note', midi: 60, startQuarterNotes: { numerator: '0', denominator: '1' }, durationQuarterNotes: { numerator: '1', denominator: '1' }, sourceLocation: { page: 1, measure: 1 } }]
  }), /do not match/);
});
