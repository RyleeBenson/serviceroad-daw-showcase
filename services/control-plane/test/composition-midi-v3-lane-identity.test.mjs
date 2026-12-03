import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { exportCompositionMidi } from '../src/composition-midi.mjs';

const beat = (n, d = 1) => ({ n, d });

function decodeMidi(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'MThd');
  const headerLength = buffer.readUInt32BE(4);
  const tracks = [];
  let cursor = 8 + headerLength;

  function readVlq(end) {
    let value = 0;
    while (cursor < end) {
      const byte = buffer[cursor++];
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error('Unexpected end of MIDI variable-length quantity.');
  }

  for (let trackIndex = 0; trackIndex < buffer.readUInt16BE(10); trackIndex += 1) {
    assert.equal(buffer.toString('ascii', cursor, cursor + 4), 'MTrk');
    const length = buffer.readUInt32BE(cursor + 4);
    let offset = cursor + 8;
    const end = offset + length;
    let tick = 0;
    let runningStatus = null;
    let name = null;
    const events = [];

    while (offset < end) {
      cursor = offset;
      tick += readVlq(end);
      offset = cursor;
      let status = buffer[offset++];
      if (status < 0x80) {
        offset -= 1;
        status = runningStatus;
      } else if (status < 0xf0) {
        runningStatus = status;
      }

      if (status === 0xff) {
        const metaType = buffer[offset++];
        cursor = offset;
        const size = readVlq(end);
        offset = cursor;
        const data = buffer.subarray(offset, offset + size);
        offset += size;
        if (metaType === 0x03) name = data.toString('utf8');
        if (metaType === 0x2f) break;
        continue;
      }

      const command = status & 0xf0;
      const channel = status & 0x0f;
      const data = buffer.subarray(offset, offset + 2);
      offset += 2;
      if (command === 0x90 || command === 0x80) {
        events.push({
          tick,
          channel,
          midi: data[0],
          velocity: data[1],
          type: command === 0x90 && data[1] !== 0 ? 'on' : 'off'
        });
      }
    }

    tracks.push({ name, events });
    cursor = end;
  }

  return { division: buffer.readUInt16BE(12), tracks };
}

function planFor(parts, occurrenceSpecs) {
  const totalBeats = occurrenceSpecs.reduce((sum, occurrence) => sum + occurrence.durationBeats.n / occurrence.durationBeats.d, 0);
  const occurrences = occurrenceSpecs.map((occurrence, index) => ({
    id: occurrence.id,
    name: occurrence.name,
    startBeat: occurrence.startBeat,
    durationBeats: occurrence.durationBeats,
    requiredPartIds: parts.map(part => part.id),
    harmonicIntent: 'Keep the written parts clear and independently audible.',
    recurringIdeaIds: [],
    transitionIntent: index < occurrenceSpecs.length - 1 ? 'Carry the established pulse into the next section.' : ''
  }));
  return {
    schemaVersion: 2,
    title: 'MIDI lane identity fixture',
    musicalPlan: {
      style: 'instrumental ensemble',
      brief: 'A compact score for checking independent MIDI lanes.',
      durationSeconds: totalBeats * 60 / 120,
      parts,
      occurrences,
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      referenceUses: [],
      protectedMaterial: [],
      openChoices: [],
      ending: {
        occurrenceId: occurrences.at(-1).id,
        intent: 'Let every part reach the written boundary, then stop.'
      }
    }
  };
}

function assemble(planDocument, units, { runId = 'lane_test_run', planRevisionId = 'lane_test_revision' } = {}) {
  const planSha256 = sha256Hex(stableJson(planDocument));
  const reboundUnits = units.map(unit => ({ ...unit, runId, planRevisionId, planSha256 }));
  return assembleCompositionV3({
    planDocument,
    planRevisionId,
    planSha256,
    runId,
    planReviewId: 'lane_test_review',
    units: reboundUnits
  });
}

function repeatedLabeledVoicesUnit(occurrenceId, nextOccurrenceId = null) {
  const primaryVoiceId = `${occurrenceId}:keys_primary`;
  const secondaryVoiceId = `${occurrenceId}:keys_secondary`;
  const drumVoiceId = `${occurrenceId}:kit`;
  const primaryRestId = `${occurrenceId}:keys_primary_rest`;
  const secondaryRestId = `${occurrenceId}:keys_secondary_rest`;
  const drumRestId = `${occurrenceId}:kit_rest`;
  const events = [
    { id: `${occurrenceId}:entry`, partId: 'keys', voiceId: primaryVoiceId, startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 },
    { id: primaryRestId, partId: 'keys', voiceId: primaryVoiceId, startBeat: beat(1), durationBeats: beat(3), kind: 'rest' },
    { id: `${occurrenceId}:secondary_note`, partId: 'keys', voiceId: secondaryVoiceId, startBeat: beat(0), durationBeats: beat(2), kind: 'note', midi: 60 },
    { id: secondaryRestId, partId: 'keys', voiceId: secondaryVoiceId, startBeat: beat(2), durationBeats: beat(2), kind: 'rest' },
    { id: `${occurrenceId}:hat`, partId: 'drums', voiceId: drumVoiceId, startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'closed_hi_hat', hitMidi: 42 },
    { id: drumRestId, partId: 'drums', voiceId: drumVoiceId, startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
  ];
  return {
    schemaVersion: 1,
    occurrenceId,
    voices: [
      { id: primaryVoiceId, partId: 'keys', name: 'Keys', kind: 'pitched' },
      { id: secondaryVoiceId, partId: 'keys', name: 'Keys', kind: 'pitched' },
      { id: drumVoiceId, partId: 'drums', name: 'Kit', kind: 'percussion' }
    ],
    events,
    harmony: [],
    motifs: [],
    grooveMap: [],
    ...(nextOccurrenceId
      ? { transition: { toOccurrenceId: nextOccurrenceId, eventIds: [primaryRestId, `${nextOccurrenceId}:entry`] } }
      : { ending: { intent: 'Let every part reach the written boundary, then stop.', eventIds: [primaryRestId, secondaryRestId, drumRestId] } })
  };
}

const repeatedParts = [
  { id: 'keys', name: 'Keys', role: 'Pitched voices', kind: 'pitched', required: true },
  { id: 'drums', name: 'Drums', role: 'Closed hat', kind: 'percussion', required: true }
];

test('same-named simultaneous voices get independent MIDI lanes and note-offs', () => {
  const occurrenceSpecs = [{ id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(4) }];
  const planDocument = planFor(repeatedParts, occurrenceSpecs);
  const composition = assemble(planDocument, [repeatedLabeledVoicesUnit('ending')]);
  const midi = decodeMidi(exportCompositionMidi(composition));
  const primary = midi.tracks.find(track => track.name === 'Keys — Keys');
  const secondary = midi.tracks.find(track => track.name === 'Keys — Keys (voice 2)');
  assert(primary);
  assert(secondary);

  const primaryNotes = primary.events.filter(event => event.midi === 60);
  const secondaryNotes = secondary.events.filter(event => event.midi === 60);
  assert.notEqual(primaryNotes.find(event => event.type === 'on').channel, secondaryNotes.find(event => event.type === 'on').channel);
  assert.deepEqual(primaryNotes.map(event => [event.type, event.tick]), [['on', 0], ['off', 1]]);
  assert.deepEqual(secondaryNotes.map(event => [event.type, event.tick]), [['on', 0], ['off', 2]]);
});

test('duplicate-label ordinals reuse their MIDI lanes across repeated occurrences', () => {
  const occurrenceSpecs = [
    { id: 'verse', name: 'Verse', startBeat: beat(0), durationBeats: beat(4) },
    { id: 'refrain', name: 'Refrain', startBeat: beat(4), durationBeats: beat(4) }
  ];
  const planDocument = planFor(repeatedParts, occurrenceSpecs);
  const composition = assemble(planDocument, [
    repeatedLabeledVoicesUnit('verse', 'refrain'),
    repeatedLabeledVoicesUnit('refrain')
  ]);
  const midi = decodeMidi(exportCompositionMidi(composition));
  const keyTracks = midi.tracks.filter(track => track.name?.startsWith('Keys — Keys'));
  assert.equal(keyTracks.length, 2, 'each within-occurrence voice ordinal has one track across the form');
  const primary = keyTracks.find(track => track.name === 'Keys — Keys');
  const secondary = keyTracks.find(track => track.name === 'Keys — Keys (voice 2)');
  assert.deepEqual(primary.events.filter(event => event.type === 'on' && event.midi === 60).map(event => event.tick), [0, 4]);
  assert.deepEqual(secondary.events.filter(event => event.type === 'on' && event.midi === 60).map(event => event.tick), [0, 4]);
  assert.equal(midi.tracks.length, 4, 'conductor, two pitched lanes, and one percussion lane');
});

test('JSON tuple lane keys do not collide when IDs and names contain colons', () => {
  const parts = [
    { id: 'a:b', name: 'Part AB', role: 'First pitched voice', kind: 'pitched', required: true },
    { id: 'a', name: 'Part A', role: 'Second pitched voice', kind: 'pitched', required: true }
  ];
  const occurrenceSpecs = [{ id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(4) }];
  const planDocument = planFor(parts, occurrenceSpecs);
  const units = [{
    schemaVersion: 1,
    occurrenceId: 'ending',
    voices: [
      { id: 'ending:first', partId: 'a:b', name: 'c', kind: 'pitched' },
      { id: 'ending:second', partId: 'a', name: 'b:c', kind: 'pitched' }
    ],
    events: [
      { id: 'ending:entry', partId: 'a:b', voiceId: 'ending:first', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 },
      { id: 'ending:first_rest', partId: 'a:b', voiceId: 'ending:first', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' },
      { id: 'ending:second_note', partId: 'a', voiceId: 'ending:second', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 67 },
      { id: 'ending:second_rest', partId: 'a', voiceId: 'ending:second', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
    ],
    harmony: [],
    motifs: [],
    grooveMap: [],
    ending: { intent: 'Let every part reach the written boundary, then stop.', eventIds: ['ending:first_rest', 'ending:second_rest'] }
  }];
  const composition = assemble(planDocument, units);
  const midi = decodeMidi(exportCompositionMidi(composition));
  const first = midi.tracks.find(track => track.name === 'Part AB — c');
  const second = midi.tracks.find(track => track.name === 'Part A — b:c');
  assert(first);
  assert(second);
  assert.notEqual(first.events.find(event => event.type === 'on').channel, second.events.find(event => event.type === 'on').channel);
  assert.equal(midi.tracks.length, 3, 'conductor and two distinct pitched lanes');
});

test('noncollision v3 lane assignment remains byte-for-byte stable', () => {
  const planDocument = {
    schemaVersion: 2,
    title: 'MIDI lane byte fixture',
    musicalPlan: {
      style: 'keys and closed hats',
      brief: 'One melody note, one hat, then written silence.',
      durationSeconds: 2,
      parts: [
        { id: 'keys', name: 'Keys', role: 'Melody', kind: 'pitched', required: true },
        { id: 'drums', name: 'Drums', role: 'Closed hi-hat', kind: 'percussion', required: true }
      ],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['keys', 'drums'],
        harmonicIntent: 'One stable pitch.', recurringIdeaIds: [], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [], openChoices: [],
      ending: { occurrenceId: 'ending', intent: 'End with the note and hat, then leave silence.' }
    }
  };
  const units = [{
    schemaVersion: 1,
    occurrenceId: 'ending',
    voices: [
      { id: 'ending:keys', partId: 'keys', name: 'Keys', kind: 'pitched' },
      { id: 'ending:drums', partId: 'drums', name: 'Kit', kind: 'percussion' }
    ],
    events: [
      { id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 },
      { id: 'ending:keys-rest', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' },
      { id: 'ending:hat', partId: 'drums', voiceId: 'ending:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'closed_hi_hat', hitMidi: 42 },
      { id: 'ending:drum-rest', partId: 'drums', voiceId: 'ending:drums', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
    ],
    harmony: [], motifs: [], grooveMap: [],
    ending: { intent: 'End with the note and hat, then leave silence.', eventIds: ['ending:keys-rest', 'ending:drum-rest'] }
  }];
  const composition = assemble(planDocument, units, { runId: 'lane_byte_run', planRevisionId: 'lane_byte_revision' });
  const midi = exportCompositionMidi(composition);
  assert.equal(sha256Hex(midi), '1ce1e310d9185856db32a79c32fa0e0ae37df2048cdde8c225f06eb674d6521a');
  assert.equal(midi.length, 286);
});
