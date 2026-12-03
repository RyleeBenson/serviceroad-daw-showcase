import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { confirmMusicReferenceSnapshot } from '../src/music-reference.mjs';
import { importMusicReferenceAbc, parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import { validateCompositionSourceLocks } from '../src/composition-source-locks.mjs';

const score = ({ key, body, meter = '4/4', unit = '1/4', extraHeaders = '' }) => Buffer.from(
  `X:1\nM:${meter}\nL:${unit}\n${extraHeaders}K:${key}\n${body}\n`,
  'utf8'
);

const pitches = parsed => parsed.tracks.flatMap(track => track.events.filter(event => event.kind === 'note').map(event => event.midi));

test('multi-measure rests use meter rather than unit length and do not add a spare bar', () => {
  for (const symbol of ['Z', 'X']) {
    const parsed = parseMusicReferenceAbc(score({ key: 'C', meter: '3/4', unit: '1/16', body: `${symbol}3| C12 |` }));
    const [rest, note] = parsed.tracks[0].events;
    assert.equal(rest.restSymbol, symbol); assert.equal(rest.measureCount, 3);
    assert.deepEqual(rest.durationQuarterNotes, { numerator: '9', denominator: '1' });
    assert.deepEqual(note.startQuarterNotes, { numerator: '9', denominator: '1' });
    assert.equal(note.sourceLocation.measure, 4); assert.deepEqual(parsed.warnings, []);
  }
  const final = parseMusicReferenceAbc(score({ key: 'C', body: 'Z2' }));
  assert.deepEqual(final.tracks[0].events[0].durationQuarterNotes, { numerator: '8', denominator: '1' });
  assert.deepEqual(final.warnings, []);
});

test('invalid compressed rests remain rejected without rounding or silently dropping notes', () => {
  for (const body of ['Z0|', 'Z1/2|', 'Z2-|', 'Z1.5|', 'C Z|', 'Z C|', 'Z9007199254740992|']) {
    assert.throws(() => parseMusicReferenceAbc(score({ key: 'C', body })), TypeError, body);
  }
});

test('quoted chord symbols retain exact position without inventing voicings or durations', () => {
  const parsed = parseMusicReferenceAbc(score({ key: 'D', unit: '1/16', body: 'Z|"Dmaj7"z8 "F#7"f8 |' }));
  assert.deepEqual(pitches(parsed), [78]);
  assert.deepEqual(parsed.annotations.map(a => [a.kind, a.text, a.startQuarterNotes]), [
    ['chord_symbol', 'Dmaj7', { numerator: '4', denominator: '1' }],
    ['chord_symbol', 'F#7', { numerator: '6', denominator: '1' }]
  ]);
  assert.ok(parsed.annotations.every(a => a.claims.pitchedVoicingInferred === false && a.claims.durationInferred === false));
  assert.equal(parsed.annotations[0].exactToken, '"Dmaj7"');
  assert.equal(parsed.parserVersion, 'service-road-abc-reference-v2');
  assert.throws(() => parseMusicReferenceAbc(score({ key: 'C', body: '"C C4|' })), /unclosed quoted/);
});

test('annotation text is retained with an explicit uninterpreted warning', () => {
  const parsed = parseMusicReferenceAbc(score({ key: 'C', body: '"^softly"C4|' }));
  assert.equal(parsed.annotations[0].kind, 'text');
  assert.equal(parsed.annotations[0].text, '^softly');
  assert.equal(parsed.warnings[0].code, 'uninterpreted_abc_annotation');
});

test('inline voice switches keep independent measure and annotation clocks', () => {
  const parsed = parseMusicReferenceAbc(score({ key: 'C', body: '[V:A]Z2|"C"C4| [V:B]Z|"G"G4|' }));
  assert.deepEqual(parsed.annotations.map(a => [a.sourceLocation.voice, a.startQuarterNotes.numerator]), [['A', '8'], ['B', '4']]);
  assert.deepEqual(parsed.tracks.filter(t => t.events.length).map(t => [t.id, t.events.at(-1).startQuarterNotes.numerator]), [['A', '8'], ['B', '4']]);
});

test('ABC standard modal spellings derive their exact relative-major key signatures', () => {
  const cases = [
    { key: 'D dorian', relativeMajor: 'C', mode: 'dorian', notes: 'D E F G | A B c d |', expected: [62, 64, 65, 67, 69, 71, 72, 74] },
    { key: 'Gmix', relativeMajor: 'C', mode: 'mixolydian', notes: 'G A B c | d e f g |', expected: [67, 69, 71, 72, 74, 76, 77, 79] },
    { key: 'Ephr', relativeMajor: 'C', mode: 'phrygian', notes: 'E F G A | B c d e |', expected: [64, 65, 67, 69, 71, 72, 74, 76] },
    { key: 'Flyd', relativeMajor: 'C', mode: 'lydian', notes: 'F G A B | c d e f |', expected: [65, 67, 69, 71, 72, 74, 76, 77] },
    { key: 'Bloc', relativeMajor: 'C', mode: 'locrian', notes: 'B c d e | f g a b |', expected: [71, 72, 74, 76, 77, 79, 81, 83] },
    { key: 'A aeolian', relativeMajor: 'C', mode: 'aeolian', notes: 'A B c d | e f g a |', expected: [69, 71, 72, 74, 76, 77, 79, 81] },
    { key: 'C ionian', relativeMajor: 'C', mode: 'ionian', notes: 'C D E F | G A B c |', expected: [60, 62, 64, 65, 67, 69, 71, 72] }
  ];
  for (const item of cases) {
    const parsed = parseMusicReferenceAbc(score({ key: item.key, body: item.notes }));
    assert.equal(parsed.keySignature.relativeMajor, item.relativeMajor, item.key);
    assert.equal(parsed.keySignature.mode, item.mode, item.key);
    assert.deepEqual(pitches(parsed), item.expected, item.key);
  }
});

test('ABC modal signatures honor sharp and flat parent keys and retain clef metadata', () => {
  const dorian = parseMusicReferenceAbc(score({ key: 'ADor clef=bass', body: 'A B c d | e f g a |' }));
  assert.equal(dorian.keySignature.relativeMajor, 'G');
  assert.equal(dorian.keySignature.clef, 'bass');
  assert.deepEqual(pitches(dorian), [69, 71, 72, 74, 76, 78, 79, 81]);

  const mixolydian = parseMusicReferenceAbc(score({ key: 'C mixolydian', body: 'C D E F | G A B c |' }));
  assert.equal(mixolydian.keySignature.relativeMajor, 'F');
  assert.deepEqual(pitches(mixolydian), [60, 62, 64, 65, 67, 69, 70, 72]);

  const lydian = parseMusicReferenceAbc(score({ key: 'F# lydian clef=bass', body: 'F G A B | c d e f |' }));
  assert.equal(lydian.keySignature.relativeMajor, 'C#');
  assert.equal(lydian.keySignature.clef, 'bass');
  assert.deepEqual(pitches(lydian), [66, 68, 70, 72, 73, 75, 77, 78]);
});

test('ABC clef-only K fields retain the clef without inventing a key signature', () => {
  const parsed = parseMusicReferenceAbc(score({ key: 'clef=bass', body: 'C D E F |' }));
  assert.equal(parsed.key, 'none');
  assert.equal(parsed.keySignature.mode, 'none');
  assert.equal(parsed.keySignature.clef, 'bass');
  assert.deepEqual(parsed.keySignature.accidentals, {});
  assert.deepEqual(pitches(parsed), [60, 62, 64, 65]);
});

test('ABC legacy major/minor spellings and an empty K field remain valid', () => {
  for (const key of ['Am', 'A minor', 'Amin']) {
    const parsed = parseMusicReferenceAbc(score({ key, body: 'A B c d |' }));
    assert.equal(parsed.key, 'Am');
    assert.equal(parsed.keySignature.mode, 'aeolian');
    assert.equal(parsed.keySignature.relativeMajor, 'C');
  }
  const empty = parseMusicReferenceAbc(score({ key: '', body: 'C D E F |' }));
  assert.equal(empty.key, 'none');
  assert.equal(empty.keySignature.mode, 'none');
  assert.deepEqual(empty.keySignature.accidentals, {});
});

test('ABC Q tempo conversion handles spacing, written beat units, legacy L units, and grouped values exactly', () => {
  const quarter = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:1/4 = 120\n' }));
  assert.deepEqual(quarter.tempo.quarterBpm, { numerator: '120', denominator: '1' });

  const eighth = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:1/8 = 120\n' }));
  assert.deepEqual(eighth.tempo.quarterBpm, { numerator: '60', denominator: '1' });

  const half = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:1/2=60\n' }));
  assert.deepEqual(half.tempo.quarterBpm, { numerator: '120', denominator: '1' });

  const legacy = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F G A B c |', unit: '1/8', extraHeaders: 'Q:120\n' }));
  assert.deepEqual(legacy.tempo.quarterBpm, { numerator: '60', denominator: '1' });

  const grouped = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:1/4 3/8 1/4 3/8 = 40\n' }));
  assert.deepEqual(grouped.tempo.beatLengthWholeNotes, { numerator: '5', denominator: '4' });
  assert.deepEqual(grouped.tempo.quarterBpm, { numerator: '200', denominator: '1' });
});

test('ABC tempo quote strings are preserved without inventing numeric BPM', () => {
  const textual = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:"Andante"\n' }));
  assert.equal(textual.tempo.textBefore, 'Andante');
  assert.equal(textual.tempo.quarterBpm, null);

  const annotated = parseMusicReferenceAbc(score({ key: 'C', body: 'C D E F |', extraHeaders: 'Q:"Allegro" 1/4=120 "brisk"\n' }));
  assert.equal(annotated.tempo.textBefore, 'Allegro');
  assert.equal(annotated.tempo.textAfter, 'brisk');
  assert.deepEqual(annotated.tempo.quarterBpm, { numerator: '120', denominator: '1' });
});

test('ABC note ties become exact sustained events with original segment provenance', () => {
  const bytes = score({
    key: 'C',
    body: 'C1/3-C1/3 D1/3 E1/3 F1/3 G1/3 A1/3 B1/3 c1/3 |',
    unit: '1/4'
  });
  const sourceHash = createHash('sha256').update(bytes).digest('hex');
  const parsed = parseMusicReferenceAbc(bytes);
  const sustained = parsed.tracks[0].events[0];

  assert.equal(sustained.kind, 'note');
  assert.equal(sustained.midi, 60);
  assert.equal(sustained.tieToNext, false);
  assert.deepEqual(sustained.startQuarterNotes, { numerator: '0', denominator: '1' });
  assert.deepEqual(sustained.durationQuarterNotes, { numerator: '2', denominator: '3' });
  assert.deepEqual(sustained.durationWholeNotes, { numerator: '1', denominator: '6' });
  assert.deepEqual(sustained.sourceSegments.map(segment => segment.durationQuarterNotes), [
    { numerator: '1', denominator: '3' }, { numerator: '1', denominator: '3' }
  ]);
  assert.deepEqual(sustained.sourceSegments.map(segment => segment.sourceLocation.column), [1, 6]);
  assert.deepEqual(sustained.sourceSegments.map(segment => segment.tieToNext), [true, false]);
  assert.deepEqual(parsed.tracks[0].events[1].startQuarterNotes, { numerator: '2', denominator: '3' });
  assert.equal(parsed.sha256, sourceHash);
  assert.equal(parsed.exactSourceText, bytes.toString('utf8'));

  const snapshot = importMusicReferenceAbc(bytes, {
    source: {
      songId: '9ecbf29f-5a07-4d4a-bac0-ec266e473fdc',
      assetId: '135c832c-3f72-49aa-a466-c4396c80d246',
      sha256: sourceHash,
      contentType: 'text/x-abc',
      fileName: 'tied.abc'
    }
  });
  assert.equal(snapshot.sourceAsset.sha256, sourceHash);
  assert.equal(snapshot.imported.exactSourceText, bytes.toString('utf8'));
  const confirmed = confirmMusicReferenceSnapshot(snapshot, {
    reviewerId: 'test-owner', reviewedAt: '2026-09-29T12:00:00Z', reviewNote: 'Tie duration checked.'
  });
  assert.equal(validateCompositionSourceLocks({ events: [{
    id: 'held-c', occurrenceId: 'occ-a', partId: 'lead', kind: 'note', midi: 60,
    startBeat: { n: 4, d: 1 }, durationBeats: { n: 2, d: 3 }
  }] }, {
    referenceUses: [{
      referenceId: confirmed.id, exact: true,
      placements: [{ occurrenceId: 'occ-a', partId: 'lead', sourceStartBeat: { n: 0, d: 1 },
        sourceEndBeat: { n: 2, d: 3 }, startBeat: { n: 4, d: 1 } }]
    }]
  }, [confirmed]), true);
});

test('ABC chord ties compare exact pitch multisets and sum rational durations', () => {
  const tied = parseMusicReferenceAbc(score({
    key: 'C', body: '[GEC]1/3-[CEG]1/3 [DFA]1/3 |', unit: '1/4'
  }));
  assert.equal(tied.tracks[0].events.length, 2);
  assert.equal(tied.tracks[0].events[0].kind, 'chord_notes');
  assert.deepEqual(tied.tracks[0].events[0].midiPitches, [67, 64, 60]);
  assert.deepEqual(tied.tracks[0].events[0].durationQuarterNotes, { numerator: '2', denominator: '3' });
  assert.equal(tied.tracks[0].events[0].sourceSegments.length, 2);
});

test('ABC rejects dangling, rest, changing-pitch, and nonadjacent ties', () => {
  const prefix = 'X:1\nM:4/4\nL:1/4\nK:C\n';
  for (const body of ['C-', 'C-z D', 'z-C D E', 'C-D E', 'C-| C D E F|', '[CEG]-[C_EG]']) {
    assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}${body}`, 'utf8')), /tie/i, body);
  }
});

test('ABC ties across a barline sustain continuously; independent voices remain separate', () => {
  const acrossBar = parseMusicReferenceAbc(score({
    key: 'C', body: 'D E F G- | G A B c |', unit: '1/4'
  }));
  const tiedG = acrossBar.tracks[0].events.find(event => event.midi === 67);
  assert.deepEqual(tiedG.startQuarterNotes, { numerator: '3', denominator: '1' });
  assert.deepEqual(tiedG.durationQuarterNotes, { numerator: '2', denominator: '1' });
  assert.deepEqual(tiedG.sourceSegments.map(segment => segment.sourceLocation.measure), [1, 2]);

  const voices = parseMusicReferenceAbc(Buffer.from('X:1\nM:4/4\nL:1/4\nK:C\nV:lead name="Lead"\nC D E F |\nV:bass clef=bass\nC, D, E, F, |\n', 'utf8'));
  assert.deepEqual(voices.tracks.map(track => track.id), ['lead', 'bass']);
  assert.deepEqual(voices.tracks.map(track => track.events[0].startQuarterNotes), [
    { numerator: '0', denominator: '1' }, { numerator: '0', denominator: '1' }
  ]);
  assert.equal(voices.tracks[1].declaration, 'bass clef=bass');

  const prefix = 'X:1\nM:4/4\nL:1/8\nK:C\n';
  assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}(3ABC|`, 'utf8')), /notation token/);
  assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}C>D E F|`, 'utf8')), /notation token/);
  for (const field of ['M:3/4', 'L:1/16', 'Q:1/8=80', 'K:G']) {
    assert.throws(() => parseMusicReferenceAbc(Buffer.from(`${prefix}C D [${field}] E F |`, 'utf8')), /inline .*not projected/);
  }
  assert.throws(() => parseMusicReferenceAbc(score({ key: 'D Phr ^f', body: 'D E F G |' })), /key modifier.*unsupported/);
});

test('ABC tied accidentals carry across a barline without changing the new bar accidental state', () => {
  const parsed = parseMusicReferenceAbc(score({
    key: 'C', meter: '1/2', unit: '1/4', body: 'D ^C-|C C|'
  }));
  const events = parsed.tracks[0].events;
  const sustainedSharpC = events[1];
  assert.equal(sustainedSharpC.midi, 61);
  assert.deepEqual(sustainedSharpC.durationQuarterNotes, { numerator: '2', denominator: '1' });
  assert.deepEqual(sustainedSharpC.sourceSegments.map(segment => segment.midi), [61, 60]);
  assert.deepEqual(sustainedSharpC.sourceSegments.map(segment => segment.pitch.spelling), ['^C', 'C']);
  assert.equal(events[2].midi, 60);
  assert.equal(events[2].pitch.accidentalExplicit, false);
});

test('ABC tied chord accidentals carry by spelled tone and explicit conflicts remain invalid', () => {
  const tied = parseMusicReferenceAbc(score({
    key: 'C', meter: '1/4', unit: '1/4', body: '[^CEG]-|[CEG]'
  }));
  const chord = tied.tracks[0].events[0];
  assert.deepEqual(chord.midiPitches, [61, 64, 67]);
  assert.deepEqual(chord.durationQuarterNotes, { numerator: '2', denominator: '1' });
  assert.deepEqual(chord.sourceSegments[1].midiPitches, [60, 64, 67]);
  assert.deepEqual(chord.sourceSegments[1].pitchDetails.map(detail => detail.spelling), ['C', 'E', 'G']);

  assert.throws(() => parseMusicReferenceAbc(score({
    key: 'C', meter: '1/4', unit: '1/4', body: '^C-|=C'
  })), /same exact pitched payload/);
  assert.throws(() => parseMusicReferenceAbc(score({
    key: 'C', meter: '1/4', unit: '1/4', body: '[^CEG]-|[=CEG]'
  })), /same exact pitched payload/);
});
