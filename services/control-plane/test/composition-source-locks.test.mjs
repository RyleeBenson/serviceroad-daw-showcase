import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCompositionSourceLocks, validateReferenceSourceRanges } from '../src/composition-source-locks.mjs';
import { parseMusicReferenceMidi } from '../src/music-reference-midi.mjs';
import { phaseAKnownMidiBytes } from './fixtures/phase-a-catalog-sources-v1.mjs';

const beat = (n, d = 1) => ({ n, d });
const importedBeat = (numerator, denominator = 1) => ({ numerator: String(numerator), denominator: String(denominator) });

function setup(reference, sourceStart = beat(0), sourceEnd = beat(2), targetStart = beat(4)) {
  return {
    plan: {
      referenceUses: [{
        referenceId: reference.id,
        role: 'Exact source material',
        exact: true,
        placements: [{ occurrenceId: 'occ-a', partId: 'lead', sourceStartBeat: sourceStart, sourceEndBeat: sourceEnd, startBeat: targetStart }]
      }]
    },
    reference: { reviewState: 'confirmed', ...reference },
    composition: { events: [] },
    at(n, d = 1) { return { n: n + 4, d }; }
  };
}

function destinationEvent(id, kind, startBeat, durationBeats, extra = {}) {
  return { id, occurrenceId: 'occ-a', partId: 'lead', kind, startBeat, durationBeats, ...extra };
}

function assertLockRejects(value) {
  assert.throws(() => validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), error => {
    assert.equal(error.code, 'composition_source_changed');
    return true;
  });
}

test('preserves MIDI notes at exact rational onsets and durations', () => {
  const value = setup({ id: 'midi-1', kind: 'midi', symbolic: { tracks: [{ events: [
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(1, 3), durationQuarterNotes: importedBeat(1, 2) }
  ] }] } });
  value.plan.referenceUses[0].placements[0].sourceEndBeat = beat(1);
  value.composition.events = [destinationEvent('n1', 'note', beat(13, 3), beat(1, 2), { midi: 60 })];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
});

test('maps imported MIDI channel 10 notes to exact percussion hitMidi events', () => {
  const value = setup({ id: 'midi-drums', kind: 'midi', symbolic: { events: [
    { kind: 'note', sourceChannel: 9, midi: 38, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1, 4) }
  ] } });
  value.composition.events = [destinationEvent('snare', 'percussion', beat(4), beat(1, 4), { hitName: 'snare', hitMidi: 38 })];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
  value.composition.events[0].velocity = 95;
  assertLockRejects(value);

  value.composition.events = [destinationEvent('pitched-note', 'note', beat(4), beat(1, 4), { midi: 38 })];
  assertLockRejects(value);
});

test('exact MIDI source locks preserve the authored note-on velocity and use declared event defaults', () => {
  const value = setup({ id: 'midi-velocity', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 90, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  value.composition.events = [destinationEvent('velocity-match', 'note', beat(4), beat(1), { midi: 60, velocity: 90 })];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
  value.composition.events[0].velocity = 89;
  assertLockRejects(value);
  delete value.composition.events[0].velocity;
  assertLockRejects(value);

  const chord = setup({ id: 'midi-velocity-chord', kind: 'midi', symbolic: { events: [
    { kind: 'chord_notes', midiPitches: [60, 64, 67], velocity: 82, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  chord.composition.events = [destinationEvent('velocity-default-chord', 'chord', beat(4), beat(1), { pitchesMidi: [60, 64, 67] })];
  assert.equal(validateCompositionSourceLocks(chord.composition, chord.plan, [chord.reference]), true);
  chord.composition.events[0].velocity = 81;
  assertLockRejects(chord);
});

test('MIDI import note-on velocity remains exact through source-reference locks', () => {
  const imported = parseMusicReferenceMidi(Buffer.from(phaseAKnownMidiBytes));
  const source = imported.events[0];
  assert.equal(source.velocity, 90);
  const value = setup({ id: 'parsed-midi-velocity', kind: 'midi', symbolic: imported });
  value.plan.referenceUses[0].placements[0].sourceEndBeat = beat(1);
  value.composition.events = [destinationEvent('imported-velocity-match', 'note', beat(4), beat(1), { midi: source.midi, velocity: source.velocity })];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
  value.composition.events[0].velocity = 96;
  assertLockRejects(value);
});

test('matches an ABC chord to simultaneous note events with the same pitch multiset', () => {
  const value = setup({ id: 'abc-1', kind: 'abc', symbolic: { tracks: [{ events: [
    { kind: 'chord_notes', midiPitches: [60, 64, 67], startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] }] } });
  value.composition.events = [
    destinationEvent('c1', 'note', beat(4), beat(1), { midi: 60 }),
    destinationEvent('c2', 'note', beat(4), beat(1), { midi: 64 }),
    destinationEvent('c3', 'note', beat(4), beat(1), { midi: 67 })
  ];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
});

test('reads confirmed-transcription midiPitches and accepts the equivalent destination chord', () => {
  const value = setup({ id: 'transcription-1', kind: 'confirmed_transcription', imported: { events: [
    { kind: 'chord', midiPitches: [48, 55, 60], startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(2) }
  ] } });
  value.composition.events = [destinationEvent('ch1', 'chord', beat(4), beat(2), { pitchesMidi: [48, 55, 60] })];
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
});

test('preserves meaningful percussion hit identity and explicit rests', () => {
  const percussion = setup({ id: 'drum-abc', kind: 'abc', symbolic: { events: [
    { kind: 'percussion', hitName: 'closed-hat', hitMidi: 42, startBeat: beat(0), durationBeats: beat(1, 4) }
  ] } });
  percussion.composition.events = [destinationEvent('p1', 'percussion', beat(4), beat(1, 4), { hitName: 'closed-hat', hitMidi: 42 })];
  assert.equal(validateCompositionSourceLocks(percussion.composition, percussion.plan, [percussion.reference]), true);

  const rests = setup({ id: 'abc-rest', kind: 'abc', symbolic: { events: [
    { kind: 'rest', startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  rests.composition.events = [destinationEvent('r1', 'rest', beat(4), beat(1))];
  assert.equal(validateCompositionSourceLocks(rests.composition, rests.plan, [rests.reference]), true);
});

test('rejects added chord tones, missing pitches, and an unpitched percussion source replaced by a rest', () => {
  const extraTone = setup({ id: 'midi-extra', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 82, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  extraTone.composition.events = [destinationEvent('x1', 'chord', beat(4), beat(1), { pitchesMidi: [60, 64] })];
  assertLockRejects(extraTone);

  const missingIdentity = setup({ id: 'bad-transcription', kind: 'confirmed_transcription', imported: { events: [
    { kind: 'note', pitchName: 'C4', startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  missingIdentity.composition.events = [destinationEvent('x2', 'rest', beat(4), beat(1))];
  assertLockRejects(missingIdentity);

  const percussionAsRest = setup({ id: 'percussion-source', kind: 'midi', symbolic: { events: [
    { kind: 'percussion', hitName: 'snare', velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  percussionAsRest.composition.events = [destinationEvent('x3', 'rest', beat(4), beat(1))];
  assertLockRejects(percussionAsRest);
});

test('rejects source events crossing the selected range and added events inside a locked destination range', () => {
  const crossing = setup({ id: 'midi-crossing', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 62, velocity: 96, startQuarterNotes: importedBeat(3, 2), durationQuarterNotes: importedBeat(1) }
  ] } }, beat(1), beat(2), beat(4));
  crossing.composition.events = [destinationEvent('n1', 'note', beat(9, 2), beat(1), { midi: 62 })];
  assertLockRejects(crossing);

  const extra = setup({ id: 'midi-range-extra', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  extra.composition.events = [
    destinationEvent('n1', 'note', beat(4), beat(1), { midi: 60 }),
    destinationEvent('n2', 'note', beat(5), beat(1), { midi: 65 })
  ];
  assertLockRejects(extra);
});

test('preserves multiplicity for duplicate unison notes', () => {
  const value = setup({ id: 'midi-unison', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) },
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  value.composition.events = [destinationEvent('u1', 'note', beat(4), beat(1), { midi: 60 })];
  assertLockRejects(value);
  value.composition.events.push(destinationEvent('u2', 'note', beat(4), beat(1), { midi: 60 }));
  assert.equal(validateCompositionSourceLocks(value.composition, value.plan, [value.reference]), true);
});

test('pre-approval source range validation accepts MIDI, ABC, confirmed transcription, and channel-10 percussion identities', () => {
  const cases = [
    setup({ id: 'pre-midi', kind: 'midi', symbolic: { events: [
      { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
    ] } }),
    setup({ id: 'pre-abc', kind: 'abc', symbolic: { tracks: [{ events: [
      { kind: 'chord_notes', midiPitches: [60, 64, 67], startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
    ] }] } }),
    setup({ id: 'pre-transcription', kind: 'confirmed_transcription', imported: { events: [
      { kind: 'note', pitchesMidi: [48], startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
    ] } }),
    setup({ id: 'pre-channel10', kind: 'midi', symbolic: { events: [
      { kind: 'note', sourceChannel: 9, midi: 38, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
    ] } })
  ];
  for (const value of cases) assert.equal(validateReferenceSourceRanges(value.plan, [value.reference]), true);
});

test('pre-approval rejects missing source events, boundary crossings, and unresolved musical identities', () => {
  const emptyRange = setup({ id: 'pre-empty', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } }, beat(3), beat(4));
  assertLockRejectsApproval(emptyRange);

  const crossing = setup({ id: 'pre-crossing', kind: 'midi', symbolic: { events: [
    { kind: 'note', midi: 60, velocity: 96, startQuarterNotes: importedBeat(1), durationQuarterNotes: importedBeat(2) }
  ] } }, beat(2), beat(3));
  assertLockRejectsApproval(crossing);

  const unresolvedPitch = setup({ id: 'pre-unresolved', kind: 'confirmed_transcription', imported: { events: [
    { kind: 'note', pitchName: 'C4', startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  assertLockRejectsApproval(unresolvedPitch);

  const unresolvedPercussion = setup({ id: 'pre-percussion-unresolved', kind: 'abc', symbolic: { events: [
    { kind: 'percussion', startQuarterNotes: importedBeat(0), durationQuarterNotes: importedBeat(1) }
  ] } });
  assertLockRejectsApproval(unresolvedPercussion);
});

function assertLockRejectsApproval(value) {
  assert.throws(() => validateReferenceSourceRanges(value.plan, [value.reference]), error => {
    assert.equal(error.code, 'invalid_musical_plan');
    return true;
  });
}
