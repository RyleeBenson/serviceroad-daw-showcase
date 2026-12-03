import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { exportCompositionMidi } from '../src/composition-midi.mjs';

const gcd = (a, b) => b ? gcd(b, a % b) : Math.abs(a);
const beat = (n, d = 1) => {
  const divisor = gcd(n, d) || 1;
  return { n: n / divisor, d: d / divisor };
};

function durationDifference(left, right) {
  return beat(left.n * right.d - right.n * left.d, left.d * right.d);
}

function decodeMidi(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'MThd');
  const trackCount = buffer.readUInt16BE(10);
  const tracks = [];
  let offset = 8 + buffer.readUInt32BE(4);

  function readVlq(end) {
    let value = 0;
    while (offset < end) {
      const byte = buffer[offset++];
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error('Unexpected end of MIDI variable-length quantity.');
  }

  for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
    assert.equal(buffer.toString('ascii', offset, offset + 4), 'MTrk');
    const length = buffer.readUInt32BE(offset + 4);
    offset += 8;
    const end = offset + length;
    let tick = 0;
    let runningStatus = null;
    let name = null;
    const events = [];
    while (offset < end) {
      tick += readVlq(end);
      let status = buffer[offset++];
      if (status < 0x80) {
        offset -= 1;
        status = runningStatus;
      } else if (status < 0xf0) {
        runningStatus = status;
      }
      if (status === 0xff) {
        const type = buffer[offset++];
        const size = readVlq(end);
        const data = buffer.subarray(offset, offset + size);
        offset += size;
        if (type === 0x03) name = data.toString('utf8');
        if (type === 0x2f) break;
        continue;
      }
      const command = status & 0xf0;
      const channel = status & 0x0f;
      const dataLength = command === 0xc0 || command === 0xd0 ? 1 : 2;
      const first = buffer[offset++];
      const second = dataLength === 2 ? buffer[offset++] : null;
      if (command === 0x80 || command === 0x90) {
        events.push({
          tick,
          channel,
          midi: first,
          velocity: second,
          type: command === 0x90 && second !== 0 ? 'on' : 'off'
        });
      }
    }
    tracks.push({ name, events });
    offset = end;
  }
  return { division: buffer.readUInt16BE(12), tracks };
}

function sequentialFixture({
  labels,
  sectionDuration = beat(5, 4),
  noteDuration = beat(1),
  includeDrums = false,
  swingRatio = null
}) {
  const occurrences = labels.map((_, index) => ({
    id: `section_${String(index + 1).padStart(2, '0')}`,
    name: `Section ${index + 1}`,
    startBeat: beat(index * sectionDuration.n, sectionDuration.d),
    durationBeats: sectionDuration,
    requiredPartIds: includeDrums ? ['keys', 'drums'] : ['keys'],
    harmonicIntent: 'Continue the written pitch line.',
    recurringIdeaIds: [],
    transitionIntent: index < labels.length - 1 ? 'Carry the line into the next section.' : ''
  }));
  const totalBeats = beat(labels.length * sectionDuration.n, sectionDuration.d);
  const endingIntent = 'End after the final written note and rest.';
  const parts = [{ id: 'keys', name: 'Keys', role: 'Sequential pitched line', kind: 'pitched', required: true }];
  if (includeDrums) parts.push({ id: 'drums', name: 'Drums', role: 'Closed hi-hat pulse', kind: 'percussion', required: true });
  const planDocument = {
    schemaVersion: 2,
    title: 'Temporal MIDI channel reuse fixture',
    musicalPlan: {
      style: 'test',
      brief: 'Sequential authored lanes with exact written rests.',
      durationSeconds: Number(totalBeats.n) / totalBeats.d * 0.5,
      parts,
      occurrences,
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [], openChoices: [],
      ending: { occurrenceId: occurrences.at(-1).id, intent: endingIntent }
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const units = occurrences.map((occurrence, index) => {
    const voiceId = `${occurrence.id}:voice`;
    const events = [{
      id: `${occurrence.id}:entry`, partId: 'keys', voiceId,
      startBeat: beat(0), durationBeats: noteDuration, kind: 'note', midi: 60
    }];
    let terminalId = `${occurrence.id}:entry`;
    const remainder = durationDifference(sectionDuration, noteDuration);
    if (remainder.n > 0) {
      terminalId = `${occurrence.id}:tail_rest`;
      events.push({
        id: terminalId, partId: 'keys', voiceId,
        startBeat: noteDuration, durationBeats: remainder, kind: 'rest'
      });
    }
    const voices = [{ id: voiceId, partId: 'keys', name: labels[index], kind: 'pitched' }];
    let drumTerminalId = null;
    if (includeDrums) {
      const drumVoiceId = `${occurrence.id}:kit`;
      drumTerminalId = `${occurrence.id}:drum_rest`;
      voices.push({ id: drumVoiceId, partId: 'drums', name: 'Kit', kind: 'percussion' });
      events.push({
        id: `${occurrence.id}:hat`, partId: 'drums', voiceId: drumVoiceId,
        startBeat: beat(0), durationBeats: noteDuration, kind: 'percussion', hitName: 'closed_hi_hat', hitMidi: 42
      });
      if (remainder.n > 0) events.push({
        id: drumTerminalId, partId: 'drums', voiceId: drumVoiceId,
        startBeat: noteDuration, durationBeats: remainder, kind: 'rest'
      });
      else drumTerminalId = `${occurrence.id}:hat`;
    }
    const unit = {
      schemaVersion: 1,
      occurrenceId: occurrence.id,
      voices,
      events,
      harmony: [],
      motifs: [],
      grooveMap: swingRatio == null ? [] : [{
        startBeat: beat(0), subdivisionBeats: beat(1, 2), longShortRatio: swingRatio
      }]
    };
    if (index < occurrences.length - 1) {
      unit.transition = {
        toOccurrenceId: occurrences[index + 1].id,
        eventIds: [terminalId, `${occurrences[index + 1].id}:entry`]
      };
    } else {
      unit.ending = {
        intent: endingIntent,
        eventIds: [terminalId, ...(drumTerminalId ? [drumTerminalId] : [])]
      };
    }
    return unit;
  });
  const runId = 'temporal_reuse_run';
  const planRevisionId = 'temporal_reuse_plan';
  const composition = assembleCompositionV3({ planDocument, planRevisionId, planSha256, runId, units: units.map(unit => ({
    ...unit, runId, planRevisionId, planSha256
  })) });
  return { planDocument, units, composition };
}

function simultaneousFixture(count) {
  const occurrence = {
    id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(4),
    requiredPartIds: ['keys'], harmonicIntent: 'Hold the written chord tones.', recurringIdeaIds: [], transitionIntent: ''
  };
  const planDocument = {
    schemaVersion: 2,
    title: 'Simultaneous MIDI channel limit fixture',
    musicalPlan: {
      style: 'test', brief: 'Simultaneous independent lines.', durationSeconds: 2,
      parts: [{ id: 'keys', name: 'Keys', role: 'Simultaneous lines', kind: 'pitched', required: true }],
      occurrences: [occurrence],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [], openChoices: [],
      ending: { occurrenceId: 'ending', intent: 'Stop after all simultaneous lines end.' }
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const runId = 'overlap_reuse_run';
  const planRevisionId = 'overlap_reuse_plan';
  const voices = [];
  const events = [];
  for (let index = 0; index < count; index += 1) {
    const voiceId = `ending:voice_${String(index + 1).padStart(2, '0')}`;
    const eventId = index === 0 ? 'ending:entry' : `ending:note_${String(index + 1).padStart(2, '0')}`;
    voices.push({ id: voiceId, partId: 'keys', name: `Line ${String(index + 1).padStart(2, '0')}`, kind: 'pitched' });
    events.push({ id: eventId, partId: 'keys', voiceId, startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi: 60 + index % 12 });
  }
  const unit = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'ending', voices, events,
    harmony: [], motifs: [], grooveMap: [], ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: events.map(event => event.id) }
  };
  return assembleCompositionV3({ planDocument, planRevisionId, planSha256, runId, units: [unit] });
}

function tiedOverlapFixture() {
  const occurrence = {
    id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(32),
    requiredPartIds: ['keys'], harmonicIntent: 'Hold the authored line.', recurringIdeaIds: [], transitionIntent: ''
  };
  const planDocument = {
    schemaVersion: 2,
    title: 'Tied MIDI lane interval fixture',
    musicalPlan: {
      style: 'test', brief: 'A tied note overlaps a short independent part.', durationSeconds: 16,
      parts: [{ id: 'keys', name: 'Keys', role: 'Independent written lines', kind: 'pitched', required: true }],
      occurrences: [occurrence],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [], openChoices: [],
      ending: { occurrenceId: 'ending', intent: 'End after the final independent line.' }
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const runId = 'tied_overlap_run';
  const planRevisionId = 'tied_overlap_plan';
  const voices = [];
  const events = [];
  for (let index = 0; index < 16; index += 1) {
    const voiceId = `ending:voice_${String(index + 1).padStart(2, '0')}`;
    voices.push({ id: voiceId, partId: 'keys', name: `Line ${String(index + 1).padStart(2, '0')}`, kind: 'pitched' });
    if (index === 0) {
      events.push(
        { id: 'ending:entry', partId: 'keys', voiceId, startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, tieGroupId: 'ending:held_note' },
        { id: 'ending:held_note_2', partId: 'keys', voiceId, startBeat: beat(1), durationBeats: beat(1), kind: 'note', midi: 60, tieGroupId: 'ending:held_note' },
        { id: 'ending:full_rest', partId: 'keys', voiceId, startBeat: beat(2), durationBeats: beat(30), kind: 'rest' }
      );
    } else if (index === 1) {
      events.push({ id: 'ending:overlap_note', partId: 'keys', voiceId, startBeat: beat(5, 4), durationBeats: beat(1, 2), kind: 'note', midi: 64 });
    } else {
      events.push({ id: `ending:line_${index + 1}_note`, partId: 'keys', voiceId, startBeat: beat(4 + (index - 2) * 2), durationBeats: beat(1), kind: 'note', midi: 60 + index });
    }
  }
  const unit = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'ending', voices, events,
    harmony: [], motifs: [], grooveMap: [], ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['ending:full_rest'] }
  };
  return assembleCompositionV3({ planDocument, planRevisionId, planSha256, runId, units: [unit] });
}

test('16 sequential distinct-name lanes reuse a channel while retaining every independent MIDI track', () => {
  const labels = Array.from({ length: 16 }, (_, index) => `Line ${String(index + 1).padStart(2, '0')}`);
  const { composition } = sequentialFixture({ labels, includeDrums: true });
  const midiBytes = exportCompositionMidi(composition);
  const midi = decodeMidi(midiBytes);
  const keyTracks = midi.tracks.filter(track => track.name?.startsWith('Keys — Line '));
  assert.equal(keyTracks.length, 16);
  assert.equal(new Set(keyTracks.map(track => track.name)).size, 16);
  for (const [index, track] of keyTracks.entries()) {
    assert.deepEqual(track.events.map(event => [event.type, event.tick, event.channel, event.midi]), [
      ['on', index * 5, 0, 60],
      ['off', index * 5 + 4, 0, 60]
    ]);
  }
  for (let index = 1; index < keyTracks.length; index += 1) {
    assert(keyTracks[index - 1].events[1].tick < keyTracks[index].events[0].tick, 'a shared channel has a positive MIDI tick between note-off and next note-on');
  }
  const drumTrack = midi.tracks.find(track => track.name === 'Drums — Kit');
  assert(drumTrack);
  assert(drumTrack.events.length > 0);
  assert(drumTrack.events.every(event => event.channel === 9), 'percussion remains fixed to MIDI channel 10 (index 9)');
  assert.equal(midi.tracks.length, 18, 'conductor, 16 named pitched tracks, and one named percussion track');
  assert.deepEqual(exportCompositionMidi(composition), midiBytes, 'channel selection and track ordering are deterministic');
});

test('tracks ending and starting at the same tick do not share a MIDI channel', () => {
  const labels = Array.from({ length: 16 }, (_, index) => `Line ${String(index + 1).padStart(2, '0')}`);
  const { composition } = sequentialFixture({ labels, sectionDuration: beat(1), noteDuration: beat(1) });
  const midi = decodeMidi(exportCompositionMidi(composition));
  const first = midi.tracks.find(track => track.name === 'Keys — Line 01');
  const second = midi.tracks.find(track => track.name === 'Keys — Line 02');
  assert(first && second);
  assert.equal(first.events.find(event => event.type === 'off').tick, second.events.find(event => event.type === 'on').tick);
  assert.notEqual(first.events[0].channel, second.events[0].channel, 'same-tick cross-track event ordering is not assumed');
});

test('temporal channel reuse follows post-swing note endpoints and keeps a strict tick gap', () => {
  const labels = Array.from({ length: 16 }, (_, index) => `Line ${String(index + 1).padStart(2, '0')}`);
  const { composition } = sequentialFixture({ labels, noteDuration: beat(1, 2), swingRatio: beat(2) });
  const midi = decodeMidi(exportCompositionMidi(composition));
  const keyTracks = midi.tracks.filter(track => track.name?.startsWith('Keys — Line '));
  assert.equal(midi.division, 12, 'exact PPQN represents swung triplet endpoints and quarter-beat section offsets');
  assert.equal(keyTracks.length, 16);
  for (const [index, track] of keyTracks.entries()) {
    assert.deepEqual(track.events.map(event => [event.type, event.tick, event.channel]), [
      ['on', index * 15, 0],
      ['off', index * 15 + 8, 0]
    ]);
    if (index > 0) assert(keyTracks[index - 1].events[1].tick < track.events[0].tick);
  }
});

test('separated phrases in one track are checked as intervals, not one broad envelope', () => {
  const labels = ['Line 01', 'Line 02', 'Line 01', ...Array.from({ length: 14 }, (_, index) => `Line ${String(index + 3).padStart(2, '0')}`)];
  const { composition } = sequentialFixture({ labels });
  const midi = decodeMidi(exportCompositionMidi(composition));
  const firstLane = midi.tracks.find(track => track.name === 'Keys — Line 01');
  const secondLane = midi.tracks.find(track => track.name === 'Keys — Line 02');
  assert(firstLane && secondLane);
  const firstNotes = firstLane.events.filter(event => event.midi === 60);
  const secondNotes = secondLane.events.filter(event => event.midi === 60);
  assert.deepEqual(firstNotes.map(event => [event.type, event.tick]), [['on', 0], ['off', 4], ['on', 10], ['off', 14]]);
  assert.deepEqual(secondNotes.map(event => [event.type, event.tick]), [['on', 5], ['off', 9]]);
  assert.equal(firstNotes[0].channel, secondNotes[0].channel, 'the separated note intervals safely reuse one channel despite overlapping first-to-last envelopes');
});

test('16 simultaneous pitched lanes fail with a channel-conflict error', () => {
  const composition = simultaneousFixture(16);
  assert.throws(() => exportCompositionMidi(composition), /more than 15 pitched lanes require overlapping MIDI channels/);
});

test('channel conflict intervals include the full duration of tied notes', () => {
  const composition = tiedOverlapFixture();
  const midi = decodeMidi(exportCompositionMidi(composition));
  const tiedTrack = midi.tracks.find(track => track.name === 'Keys — Line 01');
  const overlappingTrack = midi.tracks.find(track => track.name === 'Keys — Line 02');
  assert(tiedTrack && overlappingTrack);
  assert.deepEqual(tiedTrack.events.map(event => [event.type, event.tick]), [['on', 0], ['off', 8]]);
  assert.deepEqual(overlappingTrack.events.map(event => [event.type, event.tick]), [['on', 5], ['off', 7]]);
  assert.notEqual(tiedTrack.events[0].channel, overlappingTrack.events[0].channel, 'the tied interval occupies the channel through the final tied segment');
});

test('legacy v3 MIDI bytes remain pinned for a composition already below the channel limit', () => {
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
  const planSha256 = sha256Hex(stableJson(planDocument));
  const runId = 'lane_byte_run';
  const planRevisionId = 'lane_byte_revision';
  const units = [{
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'ending',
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
  const composition = assembleCompositionV3({ planDocument, planRevisionId, planSha256, runId, units });
  const midi = exportCompositionMidi(composition);
  assert.equal(sha256Hex(midi), '1ce1e310d9185856db32a79c32fa0e0ae37df2048cdde8c225f06eb674d6521a');
  assert.equal(midi.length, 286);
});
