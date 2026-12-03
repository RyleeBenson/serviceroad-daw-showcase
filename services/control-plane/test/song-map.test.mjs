import test from 'node:test';
import assert from 'node:assert/strict';
import { songMapFromAbc } from '../src/song-map.mjs';

// SheetSage2 output for the Pantera cover, 00:50–01:05 (live, 2026-10-30).
const pantera = `X:1
T:
M:4/4
L:1/16
Q:1/4=151
V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
V: Ins clef=treble name="Ins Melody" snm="Inst."
K:D#m
% intro
V: Vocal
Z2|
V: Ins
z12^^c2c2|^B2z4^^F2E2z6|
% verse
V: Vocal
"D#"z16|"D#"z16|"D#"z16|"D#"z16|
V: Ins
D2D2D2D2D2D2D2D2|D2D2d4z6d2|d2d2f4z8|^^f2f2f4f2f2f4|
V: Vocal
"D#"z16|"D#"z16|"D#"z16|"D#"z16|
V: Ins
z4^^f4f4f4|^^f4f4f4f4|^^f4f4f4f4|^^f2f2f2f2f2f2f4|
V: Vocal
"D#"z3z12z|
V: Ins
Z|
`;

test('reads tempo, meter, key and sections off the Pantera riff score', () => {
  assert.deepEqual(songMapFromAbc(pantera), {
    version: 1, source: 'transcription', tempoBpm: 151, meter: '4/4', key: 'D#m', totalBars: 11, durationSeconds: 17.5,
    sections: [
      { name: 'intro', bars: 2, chords: [], startBar: 1 },
      { name: 'verse', bars: 9, chords: ['D#'], startBar: 3 }
    ]
  });
});

test('missing facts stay null and unmarked music becomes one section', () => {
  const map = songMapFromAbc('X:1\nL:1/8\nK:Zz\nabcd efga|"Am"abcd efga|\n');
  assert.equal(map.tempoBpm, null); assert.equal(map.meter, null); assert.equal(map.key, null); assert.equal(map.durationSeconds, null);
  assert.deepEqual(map.sections, [{ name: 'Section 1', bars: 2, chords: ['Am'], startBar: 1 }]);
});

test('rejects an empty score', () => assert.throws(() => songMapFromAbc('  '), TypeError));
