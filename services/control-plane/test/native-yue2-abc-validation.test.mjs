import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateNativeYue2Abc } from '../src/native-yue2-abc-validation.mjs';
import { sha256Hex } from '../src/domain.mjs';

const header = 'X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=120\nV: Vocal clef=treble name="Vocal Melody" snm="Vocal"\nV: Ins clef=treble name="Ins Melody" snm="Inst."\nK:C\n';
const score = (vocal = '=C32 |', ins = 'Z |') => `${header}V: Vocal\n${vocal}\nV: Ins\n${ins}\n`;
const valid = [
  score(), score('"Am" =A16- "D7/F#" =A16 |'), score('Z4|', '=C32 | =D32 | =E32 | =F32 |'),
  score('^F32- | F8 =F24 |', 'Z2|'),
  score('=C16 [K:D] F16 |', 'z16 [K:D] z16 |'),
  `${score()}% Return\nV: Vocal\nM:3/4\n=C24 |\nV: Ins\nM:3/4\nz24 |\n`,
  score('=C,,,,,16 =G\'\'\'\'\'16 |')
];
const invalid = [
  [score().replace('T:\n', 'T:Legacy title\n'), /blank T:/],
  [score().replace('V: Vocal clef', 'V: P1 clef'), /Vocal and Ins/],
  [score().replace('L:1/32', 'L:1/24'), /power-of-two/],
  [score().replace('Q:1/4=120', 'Q:1/4=120.5'), /integer/],
  [score().replace('M:4/4', 'M:4/3'), /power-of-two/],
  [score().replace('K:C', 'K:Ddor'), /Unsupported native key/],
  [score('[=C=E=G]32 |'), /unsupported token/],
  [score('=C10 =C22 |'), /duration/],
  [score('=C1/3 z31 |'), /unsupported token/],
  [score('=C32 |]'), /plain barline/],
  [score('=C32 ||'), /empty measure/],
  [score('=C16 |'), /duration does not match/],
  [score('=C48 |'), /exceeds its full measure/],
  [score('=C32- |'), /unresolved tie/],
  [score('=C16- =D16 |'), /changes sounding pitch/],
  [score('=C16- z16 |'), /unfinished tie/],
  [score('=C32- | Z |', 'Z2|'), /tie cannot enter/],
  [score('Z |', '"Am" =C32 |'), /chord symbols/],
  [score('"Cmaj9" =C32 |'), /documented vocabulary/],
  [score('[Q:1/4=90] =C32 |'), /unsupported token/],
  [score('=C16 [K:D] F16 |'), /key-change timelines/],
  [score('=C32 |', 'Z2|'), /measure counts/],
  [`${score()}% dangling\n`, /no following music/],
  [score("=C,'32 |"), /mixed octave/],
  [score('=C,,,,,,32 |'), /MIDI range/],
  [score('Z4 | Z |', 'Z4 | Z |'), /1–4/]
];

test('bounded native admission validates documented chords, accidentals, ties, meter/key changes and long paired timelines', () => {
  for (const text of valid) {
    const result = validateNativeYue2Abc(text);
    assert.equal(result.status, 'validated', `${text}\n${result.reason}`);
    assert.equal(result.abcSha256, sha256Hex(text));
    assert.equal(result.exactScoreEnforcement, false);
    assert.equal(result.upstreamHelperExecuted, false);
    assert.equal(result.generatedAudioChecked, false);
    assert.deepEqual(result, validateNativeYue2Abc(text));
  }
  const result = validateNativeYue2Abc(valid[3]);
  assert.equal(result.voices.Vocal.soundingNotes, 2);
  assert.deepEqual(result.durationBeats, { n: 8, d: 1 });
});

test('incompatible native syntax and timing fail closed with specific actionable reasons', () => {
  for (const [text, reason] of invalid) {
    const result = validateNativeYue2Abc(text);
    assert.equal(result.status, 'blocked', text); assert.match(result.reason, reason);
    assert.equal(result.abcSha256, sha256Hex(text));
  }
});

test('native admission validator agrees with pinned official oracle on accepted and rejected fixtures', { skip: !process.env.YUE2_ABC_TOOLS }, () => {
  const path = process.env.YUE2_ABC_TOOLS;
  assert.equal(sha256Hex(readFileSync(path)), 'ea04b922dacebec7ad257a2f8d83bdb5dfecb7a23110c1a3121c5c41c313930e');
  const dir = mkdtempSync(join(tmpdir(), 'native-admission-'));
  try {
    for (const [index, text] of [...valid, ...invalid.map(([text]) => text)].entries()) {
      const file = join(dir, `${index}.abc`); writeFileSync(file, text);
      const original = spawnSync('python3', [path, 'inspect', file], { encoding: 'utf8' });
      const result = validateNativeYue2Abc(text);
      assert.equal(result.status === 'validated', original.status === 0, `${index}: ${result.reason}\n${original.stderr}`);
      if (original.status === 0) {
        const parsed = JSON.parse(original.stdout);
        assert.equal(result.barCount, parsed.voices.Vocal.measures);
        assert.equal(result.voices.Vocal.soundingNotes, parsed.voices.Vocal.sounding_notes);
        assert.equal(result.voices.Ins.soundingNotes, parsed.voices.Ins.sounding_notes);
        assert.equal(result.voices.Vocal.chordCount, parsed.voices.Vocal.chords.length);
        assert.equal(result.nominalDurationSeconds.n / result.nominalDurationSeconds.d, parsed.nominal_duration_seconds);
      }
    }
  } finally { rmSync(dir, { recursive: true }); }
});
