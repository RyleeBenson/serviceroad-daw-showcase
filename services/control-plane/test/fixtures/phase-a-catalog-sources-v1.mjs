import { createHash } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');

export const phaseAKnownLyrics = 'Hold the lantern\nMark the time\nThrough the doorway\nWe arrive';

export const phaseAKnownAbc = [
  'X:1',
  'T:Four Bars in C',
  'M:4/4',
  'L:1/4',
  'K:C',
  'C D E G | G E D C | E F G A | G2 C2 |',
  ''
].join('\n');

export const phaseAKnownMidiEvents = Object.freeze([
  { startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 60, velocity: 90 },
  { startBeat: { n: 1, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 62, velocity: 90 },
  { startBeat: { n: 2, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 64, velocity: 90 },
  { startBeat: { n: 3, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 67, velocity: 90 },
  { startBeat: { n: 4, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 67, velocity: 90 },
  { startBeat: { n: 5, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 64, velocity: 90 },
  { startBeat: { n: 6, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 62, velocity: 90 },
  { startBeat: { n: 7, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 60, velocity: 90 },
  { startBeat: { n: 8, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 64, velocity: 90 },
  { startBeat: { n: 9, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 65, velocity: 90 },
  { startBeat: { n: 10, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 67, velocity: 90 },
  { startBeat: { n: 11, d: 1 }, durationBeats: { n: 1, d: 1 }, midi: 69, velocity: 90 },
  { startBeat: { n: 12, d: 1 }, durationBeats: { n: 2, d: 1 }, midi: 67, velocity: 90 },
  { startBeat: { n: 14, d: 1 }, durationBeats: { n: 2, d: 1 }, midi: 60, velocity: 90 }
]);

function variableLength(value) {
  let buffer = value & 0x7f;
  const bytes = [];
  while ((value >>= 7) > 0) bytes.unshift((value & 0x7f) | 0x80);
  bytes.push(buffer);
  return bytes;
}

function uint32(value) {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function midiBytesFor(events) {
  const ppqn = 480;
  const edges = events.flatMap(event => [
    { tick: event.startBeat.n / event.startBeat.d * ppqn, status: 0x90, pitch: event.midi, velocity: event.velocity },
    { tick: (event.startBeat.n / event.startBeat.d + event.durationBeats.n / event.durationBeats.d) * ppqn, status: 0x80, pitch: event.midi, velocity: 0 }
  ]).sort((left, right) => left.tick - right.tick || left.status - right.status || left.pitch - right.pitch);
  const track = [];
  // Explicit source metadata: 120 BPM, 4/4, C major.
  track.push(0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20);
  track.push(0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08);
  track.push(0x00, 0xff, 0x59, 0x02, 0x00, 0x00);
  let previousTick = 0;
  for (const edge of edges) {
    track.push(...variableLength(edge.tick - previousTick), edge.status, edge.pitch, edge.velocity);
    previousTick = edge.tick;
  }
  track.push(...variableLength(0), 0xff, 0x2f, 0x00);
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (ppqn >> 8) & 0xff, ppqn & 0xff];
  const trackHeader = [0x4d, 0x54, 0x72, 0x6b, ...uint32(track.length)];
  return Uint8Array.from([...header, ...trackHeader, ...track]);
}

export const phaseAKnownMidiBytes = midiBytesFor(phaseAKnownMidiEvents);
const midiSha256 = sha256(Buffer.from(phaseAKnownMidiBytes));

export const phaseAKnownSourceFixtureSet = Object.freeze({
  fixtureSetId: 'phase-a-known-source-fixtures-v1',
  intendedUse: 'Engineering fixture for exact-reference lineage checks only. It is not a generated song or a musical-quality pass.',
  lyrics: Object.freeze({
    fixtureId: 'phase-a-known-lyrics-v1',
    kind: 'lyrics',
    origin: 'supplied',
    contentType: 'text/plain',
    text: phaseAKnownLyrics,
    sha256: sha256(phaseAKnownLyrics)
  }),
  abc: Object.freeze({
    fixtureId: 'phase-a-known-abc-v1',
    kind: 'abc',
    origin: 'supplied',
    contentType: 'text/vnd.abc',
    text: phaseAKnownAbc,
    sha256: sha256(phaseAKnownAbc),
    declaredMeter: '4/4',
    declaredKey: 'C major',
    declaredBars: 4
  }),
  midi: Object.freeze({
    fixtureId: 'phase-a-known-midi-v1',
    kind: 'midi',
    origin: 'supplied',
    contentType: 'audio/midi',
    bytes: phaseAKnownMidiBytes,
    sha256: midiSha256,
    declaredMeter: '4/4',
    declaredKey: 'C major',
    declaredBars: 4,
    tempoBpm: 120,
    ppqn: 480,
    events: phaseAKnownMidiEvents
  })
});

export function phaseAKnownReferenceMaterials(referenceIds) {
  return {
    lyrics: [{ referenceId: referenceIds.lyrics, text: phaseAKnownLyrics, sha256: phaseAKnownSourceFixtureSet.lyrics.sha256 }],
    abc: [{ referenceId: referenceIds.abc, text: phaseAKnownAbc, sha256: phaseAKnownSourceFixtureSet.abc.sha256 }],
    midi: [{ referenceId: referenceIds.midi, bytes: phaseAKnownMidiBytes, sha256: phaseAKnownSourceFixtureSet.midi.sha256 }]
  };
}
