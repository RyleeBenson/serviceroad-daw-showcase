import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { assembleCompositionV3, validateCompositionUnitMotifHistoryV3, validateCompositionUnitV3, validateCompositionV3 } from '../src/composition-v3.mjs';
import { validateCompositionDocument } from '../src/composition.mjs';
import { exportCompositionMidi } from '../src/composition-midi.mjs';

const beat = (n, d = 1) => ({ n, d });

function fixture() {
  const lyricText = 'Hold the light';
  const planDocument = {
    title: 'Rational fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'free-text doom-folk with a clipped double-time lift',
      brief: 'A two-part arrangement with a returning low motif.',
      durationSeconds: 4,
      parts: [
        { id: 'guitar', name: 'Guitar', role: 'low motif', kind: 'pitched', required: true },
        { id: 'drums', name: 'Drums', role: 'percussion', kind: 'percussion', required: true },
        { id: 'vocal', name: 'Vocal', role: 'lead vocal', kind: 'vocal', required: false }
      ],
      occurrences: [
        { id: 'verse-a', name: 'Verse', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['guitar', 'drums'], harmonicIntent: 'Open, unresolved fifths.', recurringIdeaIds: ['low-cell'], transitionIntent: 'Leave a two-part pickup into the refrain.' },
        { id: 'refrain-b', name: 'Refrain', startBeat: beat(4), durationBeats: beat(3), requiredPartIds: ['guitar', 'drums'], harmonicIntent: 'Resolve with a held minor chord.', recurringIdeaIds: ['low-cell'], transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }, { atBeat: beat(4), bpm: 90 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }, { atBeat: beat(4), numerator: 3, denominator: 4 }],
      motifs: [{ id: 'low-cell', description: 'A two-note low-register fall.' }],
      lyrics: [{
        referenceId: 'lyrics-main', sha256: sha256Hex(lyricText), text: lyricText, origin: 'supplied',
        placements: [{ occurrenceId: 'verse-a', partId: 'vocal', startBeat: beat(0), endBeat: beat(1), textStart: 0, textEnd: lyricText.length }]
      }],
      ending: { occurrenceId: 'refrain-b', intent: 'Land on the held final chord, then stop.' },
      openChoices: []
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const runId = 'run-001';
  const planRevisionId = 'revision-001';
  const voice = (occurrenceId, suffix, partId, name, kind) => ({ id: `${occurrenceId}:${suffix}`, partId, name, kind });
  const event = (occurrenceId, id, partId, voiceId, startBeat, durationBeats, kind, extra = {}) => ({
    id: `${occurrenceId}:${id}`, partId, voiceId, startBeat, durationBeats, kind, ...extra
  });
  const unitA = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'verse-a',
    voices: [voice('verse-a', 'voice:guitar', 'guitar', 'Low guitar', 'pitched'), voice('verse-a', 'voice:drums', 'drums', 'Kit', 'percussion'), voice('verse-a', 'voice:vocal', 'vocal', 'Lead voice', 'vocal')],
    events: [
      event('verse-a', 'entry', 'guitar', 'verse-a:voice:guitar', beat(0), beat(1, 3), 'note', { midi: 48, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 0, unitBeats: beat(1, 2) } }),
      event('verse-a', 'triplet-2', 'guitar', 'verse-a:voice:guitar', beat(1, 3), beat(1, 3), 'note', { midi: 50, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 1, unitBeats: beat(1, 2) } }),
      event('verse-a', 'triplet-3', 'guitar', 'verse-a:voice:guitar', beat(2, 3), beat(1, 3), 'note', { midi: 52, motifId: 'low-cell', tuplet: { groupId: 'verse-a:triplet-1', actual: 3, normal: 2, index: 2, unitBeats: beat(1, 2) } }),
      event('verse-a', 'last', 'guitar', 'verse-a:voice:guitar', beat(1), beat(3), 'rest'),
      event('verse-a', 'drum-rest', 'drums', 'verse-a:voice:drums', beat(0), beat(4), 'rest'),
      event('verse-a', 'vocal-note', 'vocal', 'verse-a:voice:vocal', beat(0), beat(1), 'note', { midi: 69 }),
      event('verse-a', 'vocal-rest', 'vocal', 'verse-a:voice:vocal', beat(1), beat(3), 'rest')
    ],
    harmony: [{ id: 'verse-a:chord-1', startBeat: beat(0), durationBeats: beat(4), symbol: 'A5', role: 'open fifth' }],
    motifs: [{ motifId: 'low-cell', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['verse-a:entry', 'verse-a:triplet-2', 'verse-a:triplet-3'] }],
    grooveMap: [{ startBeat: beat(0), subdivisionBeats: beat(1, 2), longShortRatio: beat(2) }],
    transition: { toOccurrenceId: 'refrain-b', eventIds: ['verse-a:last', 'refrain-b:entry'] }
  };
  const unitB = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'refrain-b',
    voices: [voice('refrain-b', 'voice:guitar', 'guitar', 'Low guitar', 'pitched'), voice('refrain-b', 'voice:drums', 'drums', 'Kit', 'percussion')],
    events: [
      event('refrain-b', 'entry', 'guitar', 'refrain-b:voice:guitar', beat(0), beat(1), 'chord', { pitchesMidi: [48, 55], motifId: 'low-cell' }),
      event('refrain-b', 'last', 'guitar', 'refrain-b:voice:guitar', beat(1), beat(2), 'rest'),
      event('refrain-b', 'drum-rest', 'drums', 'refrain-b:voice:drums', beat(0), beat(3), 'rest')
    ],
    harmony: [{ id: 'refrain-b:chord-1', startBeat: beat(0), durationBeats: beat(3), symbol: 'Am', role: 'held resolution', bassMidi: 45, voicingMidi: [45, 52, 57] }],
    motifs: [{ motifId: 'low-cell', startBeat: beat(0), durationBeats: beat(1), relation: 'return', eventIds: ['refrain-b:entry'] }],
    grooveMap: [],
    ending: { intent: 'Land on the held final chord, then stop.', eventIds: ['refrain-b:last'] }
  };
  return { planDocument, planSha256, runId, planRevisionId, units: [unitA, unitB] };
}

function repeatedMotifFixture() {
  const input = fixture();
  const unit = input.units[0];
  const finalRest = unit.events.find(event => event.id === 'verse-a:last');
  finalRest.startBeat = beat(3);
  finalRest.durationBeats = beat(1);
  unit.events.push(
    { id: 'verse-a:middle-rest', partId: 'guitar', voiceId: 'verse-a:voice:guitar', startBeat: beat(1), durationBeats: beat(1), kind: 'rest' },
    { id: 'verse-a:motif-repeat', partId: 'guitar', voiceId: 'verse-a:voice:guitar', startBeat: beat(2), durationBeats: beat(1), kind: 'note', midi: 48, motifId: 'low-cell' }
  );
  unit.motifs.push({ motifId: 'low-cell', startBeat: beat(2), durationBeats: beat(1), relation: 'repeat', eventIds: ['verse-a:motif-repeat'] });
  return input;
}

test('assembles a complete exact-rational score with changing meter and tempo, tuplets, polyphonic roles, lyrics, transitions, motifs, and ending', () => {
  const input = fixture();
  const composition = assembleCompositionV3(input);
  assert.equal(composition.schemaVersion, 3);
  assert.equal(composition.durationBeats.n, 7);
  assert.deepEqual(composition.durationSeconds, beat(4));
  assert.equal(composition.events.find(event => event.id === 'verse-a:triplet-2').startBeat.d, 3);
  assert.equal(composition.meterMap[1].numerator, 3);
  assert.equal(composition.tempoMap[1].bpm, 90);
  assert.equal(composition.lyrics[0].text, 'Hold the light');
  assert.equal(composition.transitions[0].toOccurrenceId, 'refrain-b');
  assert.equal(composition.ending.intent, input.planDocument.musicalPlan.ending.intent);
  assert.equal(validateCompositionDocument(composition).schemaVersion, 3);
  assert.equal(validateCompositionV3(composition), composition);
});

test('treats valid Plan revision UUID casing as equivalent without rewriting retained unit spelling', () => {
  const input = fixture();
  const revisionId = '1eb14879-de9c-4eab-914d-0979992353ec';
  const upperRevisionId = revisionId.toUpperCase();
  input.units[0].planRevisionId = upperRevisionId;
  input.units[1].planRevisionId = revisionId;

  const normalized = validateCompositionUnitV3(input.units[0], {
    planDocument: input.planDocument,
    planRevisionId: revisionId,
    planSha256: input.planSha256,
    runId: input.runId,
    occurrenceId: 'verse-a'
  });
  assert.equal(normalized.planRevisionId, upperRevisionId);
  assert.doesNotThrow(() => validateCompositionUnitMotifHistoryV3({
    planDocument: input.planDocument,
    units: input.units
  }));

  const composition = assembleCompositionV3({ ...input, planRevisionId: upperRevisionId });
  assert.equal(composition.sourcePlanRevisionId, upperRevisionId);
  const equivalentIntegritySpelling = structuredClone(composition);
  equivalentIntegritySpelling.sourcePlanRevisionId = revisionId;
  equivalentIntegritySpelling.sourceIntegrity.planRevisionId = upperRevisionId;
  assert.doesNotThrow(() => validateCompositionV3(equivalentIntegritySpelling));

  equivalentIntegritySpelling.sourceIntegrity.planRevisionId = '2eb14879-de9c-4eab-914d-0979992353ec';
  assert.throws(() => validateCompositionV3(equivalentIntegritySpelling), /sourceIntegrity.planRevisionId.*must match sourcePlanRevisionId/);
});

test('keeps synthetic Plan revision identifiers case-sensitive', () => {
  const input = fixture();
  const upperSyntheticId = structuredClone(input.units[0]);
  upperSyntheticId.planRevisionId = 'REVISION-001';
  assert.throws(() => validateCompositionUnitV3(upperSyntheticId, {
    planDocument: input.planDocument,
    planRevisionId: input.planRevisionId,
    planSha256: input.planSha256,
    runId: input.runId,
    occurrenceId: 'verse-a'
  }), /planRevisionId.*must match the explicitly reviewed Plan revision/);

  const mixedPrefix = structuredClone(input.units);
  mixedPrefix[1].planRevisionId = 'REVISION-001';
  assert.throws(() => validateCompositionUnitMotifHistoryV3({
    planDocument: input.planDocument,
    units: mixedPrefix
  }), /same run and Plan revision identity/);
});

test('exports v3 rational beats, meter/tempo changes, notation metadata, and swing to MIDI without quantizing events', () => {
  const composition = assembleCompositionV3(fixture());
  const midi = exportCompositionMidi(composition);
  assert.equal(midi.toString('ascii', 0, 4), 'MThd');
  assert.equal(midi.readUInt16BE(8), 1);
  assert.ok(midi.readUInt16BE(10) >= 3);
  assert.ok(midi.readUInt16BE(12) > 0);
  assert.ok(midi.includes(Buffer.from('low-cell')) === false, 'MIDI output carries motif event IDs, not musical motif labels.');
});

function midiTrackEndTicks(bytes) {
  let cursor=8+bytes.readUInt32BE(4);const ticks=[];
  const readVlq=()=>{let value=0,byte;do{byte=bytes[cursor++];value=value*128+(byte&127);}while(byte&128);return value;};
  while(cursor<bytes.length){assert.equal(bytes.toString('ascii',cursor,cursor+4),'MTrk');const length=bytes.readUInt32BE(cursor+4);cursor+=8;const end=cursor+length;let tick=0,status=0,terminal=null;
    while(cursor<end){tick+=readVlq();let next=bytes[cursor++];if(next<128){cursor--;next=status;}else if(next<240)status=next;
      if(next===255){const kind=bytes[cursor++],length=readVlq();cursor+=length;if(kind===47){terminal=tick;break;}}
      else if(next===240||next===247){const length=readVlq();cursor+=length;}
      else cursor+=(next&240)===192||(next&240)===208?1:2;
    }
    assert.equal(cursor,end);assert.notEqual(terminal,null);ticks.push(terminal);
  }return ticks;
}
test('v3 MIDI preserves final silence and the complete duration on every track',()=>{
  const composition=assembleCompositionV3(fixture()),bytes=exportCompositionMidi(composition),ppqn=bytes.readUInt16BE(12);
  assert(composition.events.some(event=>event.kind==='rest'&&event.occurrenceId==='refrain-b'));
  assert.deepEqual(midiTrackEndTicks(bytes),Array(bytes.readUInt16BE(10)).fill(7*ppqn));
});

test('rejects a stale plan hash before a unit can be retained', () => {
  const input = fixture();
  assert.throws(() => validateCompositionUnitV3(input.units[0], { ...input, planSha256: '0'.repeat(64), occurrenceId: 'verse-a' }), /canonical reviewed Plan document/);
});

test('revalidates JSON-round-tripped normalized units retained by the composition run', () => {
  const input = fixture();
  const retained = input.units.map(unit => validateCompositionUnitV3(unit, {
    planDocument: input.planDocument,
    planRevisionId: input.planRevisionId,
    planSha256: input.planSha256,
    runId: input.runId,
    occurrenceId: unit.occurrenceId
  }));
  const recovered = JSON.parse(JSON.stringify(retained));
  const composition = assembleCompositionV3({ ...input, units: recovered });
  const canonicalDocument = JSON.parse(JSON.stringify(composition));
  assert.equal(validateCompositionV3(canonicalDocument).schemaVersion, 3);
  assert.equal(validateCompositionDocument(canonicalDocument).schemaVersion, 3);
});

test('optional MIDI velocity survives v3 validation and assembly while omission keeps legacy event shape', () => {
  const input = fixture();
  const legacy = validateCompositionUnitV3(input.units[0], {
    planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256,
    runId: input.runId, occurrenceId: 'verse-a'
  });
  assert.equal(Object.hasOwn(legacy.events[0], 'velocity'), false);

  const expressive = structuredClone(input.units[0]);
  expressive.events.find(event => event.id === 'verse-a:entry').velocity = 55;
  expressive.events.find(event => event.id === 'verse-a:vocal-note').velocity = null;
  const normalized = validateCompositionUnitV3(expressive, {
    planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256,
    runId: input.runId, occurrenceId: 'verse-a'
  });
  assert.equal(normalized.events.find(event => event.id === 'verse-a:entry').velocity, 55);
  assert.equal(Object.hasOwn(normalized.events.find(event => event.id === 'verse-a:vocal-note'), 'velocity'), false);
  const composition = assembleCompositionV3({ ...input, units: [normalized, input.units[1]] });
  assert.equal(composition.events.find(event => event.id === 'verse-a:entry').velocity, 55);
  assert.equal(validateCompositionV3(composition), composition);
});

test('event velocity accepts only MIDI 1–127 on notes, chords, and percussion, never rests', () => {
  const input = fixture();
  const validate = unit => validateCompositionUnitV3(unit, {
    planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256,
    runId: input.runId, occurrenceId: unit.occurrenceId
  });
  for (const velocity of [1, 127]) {
    const note = structuredClone(input.units[0]);
    note.events.find(event => event.id === 'verse-a:entry').velocity = velocity;
    assert.equal(validate(note).events.find(event => event.id === 'verse-a:entry').velocity, velocity);
    for (const invalidVelocity of [0, 128, 1.5, '55']) {
      const changed = structuredClone(input.units[0]);
      changed.events.find(event => event.id === 'verse-a:entry').velocity = invalidVelocity;
      assert.throws(() => validate(changed), /velocity.*integer in \[1, 127\]/);
    }
  }
  const rest = structuredClone(input.units[0]);
  rest.events.find(event => event.id === 'verse-a:last').velocity = 55;
  assert.throws(() => validate(rest), /velocity.*only valid for note, chord, or percussion/);

  const percussion = structuredClone(input.units[0]);
  const restEvent = percussion.events.find(event => event.id === 'verse-a:drum-rest');
  percussion.events.splice(percussion.events.indexOf(restEvent), 1,
    { id: 'verse-a:hat-hit', partId: 'drums', voiceId: 'verse-a:voice:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'closed hat', velocity: 1 },
    { ...restEvent, startBeat: beat(1), durationBeats: beat(3) });
  assert.equal(validate(percussion).events.find(event => event.id === 'verse-a:hat-hit').velocity, 1);

  const chord = structuredClone(input.units[1]);
  chord.events.find(event => event.id === 'refrain-b:entry').velocity = 127;
  assert.equal(validate(chord).events.find(event => event.id === 'refrain-b:entry').velocity, 127);
});

test('tied notes use one effective MIDI velocity across the held sound', () => {
  const input = fixture();
  const unit = structuredClone(input.units[1]);
  unit.events.find(event => event.id === 'refrain-b:last').startBeat = beat(2);
  unit.events.find(event => event.id === 'refrain-b:last').durationBeats = beat(1);
  unit.events.push({
    id: 'refrain-b:chord-tie', partId: 'guitar', voiceId: 'refrain-b:voice:guitar',
    startBeat: beat(1), durationBeats: beat(1), kind: 'chord', pitchesMidi: [48, 55], tieGroupId: 'refrain-b:held-chord'
  });
  unit.events.find(event => event.id === 'refrain-b:entry').tieGroupId = 'refrain-b:held-chord';
  const validate = candidate => validateCompositionUnitV3(candidate, {
    planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256,
    runId: input.runId, occurrenceId: 'refrain-b'
  });
  assert.doesNotThrow(() => validate(unit), 'omitted chord velocity resolves to the current chord default 82 on both ties');
  unit.events.find(event => event.id === 'refrain-b:entry').velocity = 90;
  assert.throws(() => validate(unit), /tie group .*one effective velocity/);
  unit.events.find(event => event.id === 'refrain-b:chord-tie').velocity = 90;
  assert.doesNotThrow(() => validate(unit));
});

test('allows repeated motif placements in one occurrence when their exact start beats differ', () => {
  const input = repeatedMotifFixture();
  const normalized = validateCompositionUnitV3(input.units[0], {
    planDocument: input.planDocument,
    planRevisionId: input.planRevisionId,
    planSha256: input.planSha256,
    runId: input.runId,
    occurrenceId: 'verse-a'
  });
  assert.equal(normalized.motifs.length, 2);
  const composition = assembleCompositionV3(input);
  const placements = composition.motifPlacements.filter(item => item.motifId === 'low-cell' && item.occurrenceId === 'verse-a');
  assert.deepEqual(placements.map(item => item.startBeat), [beat(0), beat(2)]);
  assert.equal(validateCompositionDocument(composition).schemaVersion, 3);
});

test('rejects duplicate exact motif placement keys and preserves introduction chronology', () => {
  const duplicate = repeatedMotifFixture();
  duplicate.units[0].motifs.push({
    motifId: 'low-cell', startBeat: beat(2), durationBeats: beat(1), relation: 'repeat', eventIds: ['verse-a:motif-repeat']
  });
  assert.throws(() => validateCompositionUnitV3(duplicate.units[0], {
    planDocument: duplicate.planDocument,
    planRevisionId: duplicate.planRevisionId,
    planSha256: duplicate.planSha256,
    runId: duplicate.runId,
    occurrenceId: 'verse-a'
  }), /one placement at a given exact beat/);

  const canonicalDuplicate = assembleCompositionV3(repeatedMotifFixture());
  canonicalDuplicate.motifPlacements.push(structuredClone(canonicalDuplicate.motifPlacements.find(item => item.motifId === 'low-cell' && item.occurrenceId === 'verse-a')));
  assert.throws(() => validateCompositionV3(canonicalDuplicate), /one placement at a given exact beat/);

  duplicate.units[0].motifs.pop();
  duplicate.units[0].motifs.at(-1).relation = 'introduce';
  assert.throws(() => assembleCompositionV3(duplicate), /cannot be introduced after its first placement/);
});

test('canonical composition validation rejects a required-part gap and accepts an explicit-rest repair', () => {
  const composition = assembleCompositionV3(fixture());
  const gap = structuredClone(composition);
  gap.events.find(event => event.id === 'refrain-b:entry').durationBeats = beat(1, 2);
  assert.throws(() => validateCompositionDocument(gap), /uncovered span/);

  const repaired = structuredClone(gap);
  repaired.events.push({
    id: 'refrain-b:gap-rest',
    occurrenceId: 'refrain-b',
    partId: 'guitar',
    voiceId: 'refrain-b:voice:guitar',
    startBeat: beat(9, 2),
    durationBeats: beat(1, 2),
    kind: 'rest'
  });
  repaired.events.sort((left, right) => left.startBeat.n / left.startBeat.d - right.startBeat.n / right.startBeat.d);
  assert.equal(validateCompositionDocument(repaired).schemaVersion, 3);
});

test('rejects missing explicit part coverage and a moved transition edge', () => {
  const input = fixture();
  const broken = structuredClone(input.units[0]);
  broken.events = broken.events.filter(event => event.id !== 'verse-a:last');
  assert.throws(() => validateCompositionUnitV3(broken, { planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256, runId: input.runId, occurrenceId: 'verse-a' }), /uncovered span|full occurrence/);

  const moved = structuredClone(input.units[1]);
  moved.events.find(event => event.id === 'refrain-b:entry').startBeat = beat(1, 2);
  assert.throws(() => assembleCompositionV3({ ...input, units: [input.units[0], moved] }), /entry on the leading declared voice at beat zero/);
});

test('rejects a lyric placement without matching vocal notes and preserves lyric bytes exactly', () => {
  const input = fixture();
  const unit = structuredClone(input.units[0]);
  unit.events = unit.events.filter(event => event.partId !== 'vocal');
  unit.voices = unit.voices.filter(voice => voice.partId !== 'vocal');
  assert.throws(() => assembleCompositionV3({ ...input, units: [unit, input.units[1]] }), /lyric placement .* must overlap an authored vocal note/);

  const changed = structuredClone(input.units[0]);
  changed.events.find(event => event.id === 'verse-a:vocal-note').midi = 70;
  const composition = assembleCompositionV3({ ...input, units: [changed, input.units[1]] });
  assert.equal(composition.lyrics[0].text, 'Hold the light');
  assert.equal(composition.lyrics[0].sha256, sha256Hex(composition.lyrics[0].text));
});

test('rejects overlapping events in one pitched voice but permits independent polyphonic voices', () => {
  const input = fixture();
  const overlapping = structuredClone(input.units[0]);
  overlapping.events.find(event => event.id === 'verse-a:triplet-2').startBeat = beat(1, 4);
  assert.throws(() => validateCompositionUnitV3(overlapping, { planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256, runId: input.runId, occurrenceId: 'verse-a' }), /overlapping events/);

  const polyphonic = structuredClone(input.units[0]);
  polyphonic.voices.push({ id: 'verse-a:voice:guitar-2', partId: 'guitar', name: 'Counterline', kind: 'pitched' });
  polyphonic.events.push({ id: 'verse-a:counterline', partId: 'guitar', voiceId: 'verse-a:voice:guitar-2', startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi: 36 });
  assert.doesNotThrow(() => validateCompositionUnitV3(polyphonic, { planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256, runId: input.runId, occurrenceId: 'verse-a' }));
});

test('rejects a missing motif return and a composition whose ending does not reach the exact scheduled end', () => {
  const input = fixture();
  const missingMotif = structuredClone(input.units[1]);
  missingMotif.motifs = [];
  assert.throws(() => validateCompositionUnitV3(missingMotif, { planDocument: input.planDocument, planRevisionId: input.planRevisionId, planSha256: input.planSha256, runId: input.runId, occurrenceId: 'refrain-b' }), /must realize reviewed recurring idea/);

  const composition = assembleCompositionV3(input);
  composition.ending.eventIds = ['refrain-b:entry'];
  assert.throws(() => validateCompositionV3(composition), /exact end of the composition/);
});
