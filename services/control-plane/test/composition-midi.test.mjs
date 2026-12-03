import test from 'node:test';
import assert from 'node:assert/strict';
import { exportCompositionMidi } from '../src/composition-midi.mjs';

const ID = 'event-0001';
function composition({ meter = { numerator: 4, denominator: 4, unit: 'quarter-note' }, ticksPerBar = 16, events = [], tempoMap = [{ bar: 1, bpm: 120 }], tracks } = {}) {
  const scoreTracks = tracks ?? [
    { id: 'keys', partId: 'part-keys', name: 'Keys', role: 'piano' },
    { id: 'drums', partId: 'part-drums', name: 'Drums', role: 'drums' },
    { id: 'harmony', partId: 'part-harmony', name: 'Harmony', role: 'harmony' }
  ];
  return {
    schemaVersion: 2, title: 'Fixture', meter, barCount: 3,
    sections: [{ name: 'Intro', firstBar: 1, sectionInstanceId: 'section-a' }],
    tempoMap,
    score: { format: 'service-road-event-grid-v2', barCount: 3, ticksPerBar, tracks: scoreTracks, events }
  };
}

function vlqAt(buffer, cursor) {
  let value = 0;
  while (true) {
    const byte = buffer[cursor++];
    value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) return [value, cursor];
  }
}

function decode(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'MThd');
  const headerLength = buffer.readUInt32BE(4);
  const format = buffer.readUInt16BE(8);
  const count = buffer.readUInt16BE(10);
  const division = buffer.readUInt16BE(12);
  const tracks = [];
  let cursor = 8 + headerLength;
  for (let t = 0; t < count; t += 1) {
    assert.equal(buffer.toString('ascii', cursor, cursor + 4), 'MTrk');
    const length = buffer.readUInt32BE(cursor + 4);
    let offset = cursor + 8;
    const end = offset + length;
    const events = [];
    let tick = 0;
    let runningStatus = null;
    while (offset < end) {
      let delta;
      [delta, offset] = vlqAt(buffer, offset);
      tick += delta;
      let status = buffer[offset++];
      if (status < 0x80) { offset -= 1; status = runningStatus; }
      else if (status < 0xf0) runningStatus = status;
      if (status === 0xff) {
        const type = buffer[offset++];
        let size;
        [size, offset] = vlqAt(buffer, offset);
        const data = buffer.subarray(offset, offset + size);
        offset += size;
        events.push({ tick, type: 'meta', metaType: type, data });
        if (type === 0x2f) break;
      } else {
        const command = status & 0xf0;
        const channel = status & 0x0f;
        const data = buffer.subarray(offset, offset + 2);
        offset += 2;
        events.push({ tick, type: command === 0x90 && data[1] !== 0 ? 'on' : command === 0x80 || command === 0x90 ? 'off' : 'other', channel, midi: data[0], velocity: data[1] });
      }
    }
    tracks.push(events);
    cursor = end;
  }
  return { format, count, division, tracks };
}

const note = (overrides = {}) => ({
  eventId: ID, sectionInstanceId: 'section-a', partId: 'part-keys', bar: 1,
  start16th: 0, duration16ths: 4, kind: 'note', midi: 60, drumName: null, ...overrides
});

test('writes a format-1 header, conductor metadata, and separate named part tracks', () => {
  const file = decode(exportCompositionMidi(composition({ events: [note()] })));
  assert.equal(file.format, 1);
  assert.equal(file.count, 4);
  assert.equal(file.division, 960);
  assert.equal(file.tracks[0].find(item => item.metaType === 0x58).data.toJSON().data.slice(0, 2).join(','), '4,2');
  assert.equal(file.tracks[1].find(item => item.metaType === 0x03).data.toString(), 'Keys');
  assert.equal(file.tracks[2].find(item => item.metaType === 0x03).data.toString(), 'Drums');
});

test('uses ticksPerBar for 4/4, 3/4, and 6/8 positions', () => {
  for (const { meter, ticksPerBar, expected } of [
    { meter: { numerator: 4, denominator: 4, unit: 'quarter-note' }, ticksPerBar: 16, expected: 3840 },
    { meter: { numerator: 3, denominator: 4, unit: 'quarter-note' }, ticksPerBar: 12, expected: 2880 },
    { meter: { numerator: 6, denominator: 8, unit: 'quarter-note' }, ticksPerBar: 12, expected: 2880 }
  ]) {
    const file = decode(exportCompositionMidi(composition({ meter, ticksPerBar, events: [note({ bar: 2, start16th: 1 })] })));
    assert.equal(file.tracks[1].find(item => item.type === 'on').tick, (ticksPerBar + 1) * 240);
  }
});

test('preserves overlapping notes and emits full chord voicings as simultaneous tones', () => {
  const chord = note({
    eventId: 'chord-1', partId: 'part-harmony', bar: 1, start16th: 0, duration16ths: 8,
    kind: 'chord', midi: null, symbol: 'Cmaj7', voicingMidi: [48, 52, 55, 59]
  });
  const file = decode(exportCompositionMidi(composition({ events: [note({ duration16ths: 8 }), note({ eventId: 'event-2', start16th: 4, duration16ths: 4, midi: 64 }), chord] })));
  const keys = file.tracks[1];
  assert.deepEqual(keys.filter(item => item.type === 'on').map(item => [item.tick, item.midi]), [[0, 60], [960, 64]]);
  assert.ok(keys.find(item => item.type === 'off' && item.tick === 1920 && item.midi === 60));
  assert.deepEqual(file.tracks[3].filter(item => item.type === 'on').map(item => item.midi), [48, 52, 55, 59]);
});

test('routes drum hits to MIDI channel 10 while rests emit no notes', () => {
  const file = decode(exportCompositionMidi(composition({ events: [
    note({ kind: 'rest', midi: null, duration16ths: 2 }),
    note({ eventId: 'kick', partId: 'part-drums', bar: 1, start16th: 2, duration16ths: 1, kind: 'drum_hit', midi: 36, drumName: 'kick' })
  ] })));
  assert.equal(file.tracks[1].filter(item => item.type === 'on').length, 0);
  const hit = file.tracks[2].find(item => item.type === 'on');
  assert.deepEqual([hit.channel, hit.midi, hit.tick], [9, 36, 480]);
});

test('writes tempo changes at the exact bar boundary', () => {
  const file = decode(exportCompositionMidi(composition({ tempoMap: [{ bar: 1, bpm: 120 }, { bar: 2, bpm: 90 }] })));
  const tempos = file.tracks[0].filter(item => item.metaType === 0x51);
  assert.deepEqual(tempos.map(item => item.tick), [0, 3840]);
  assert.deepEqual(tempos.map(item => item.data.readUIntBE(0, 3)), [500000, 666667]);
});

test('rejects invalid meter, missing parts, unsupported events, and malformed pitches', () => {
  assert.throws(() => exportCompositionMidi(composition({ ticksPerBar: 12 })), /ticksPerBar/);
  assert.throws(() => exportCompositionMidi(composition({ events: [note({ partId: 'missing' })] })), /declared score track/);
  assert.throws(() => exportCompositionMidi(composition({ events: [note({ kind: 'automation' })] })), /unsupported event kind/);
  assert.throws(() => exportCompositionMidi(composition({ events: [note({ midi: 200 })] })), /midi/);
  assert.throws(() => exportCompositionMidi(composition({ events: [note({ start16th: 15, duration16ths: 2 })] })), /extends past its bar/);
});

test('is deterministic byte-for-byte and embeds source event and section identity', () => {
  const score = composition({ events: [note()] });
  const first = exportCompositionMidi(score);
  const second = exportCompositionMidi(score);
  assert.deepEqual(first, second);
  const text = decode(first).tracks[1].find(item => item.metaType === 0x01).data.toString();
  assert.deepEqual(JSON.parse(text), { eventId: ID, sectionInstanceId: 'section-a' });
});
