import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instrumentalSource } from '../src/contextual-part-realization.mjs';
import { validateNativeYue2Abc } from '../src/native-yue2-abc-validation.mjs';
import { parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import { sha256Hex } from '../src/domain.mjs';

const actual = readFileSync(new URL('./fixtures/native-generated-multiline.abc', import.meta.url), 'utf8');
const header = actual.split('\n').slice(0, 8).join('\n').replace('K:Fm', 'K:C') + '\n';
const source = `${header}% intro
V: Vocal
"C"^F32-|"C"F8 =F24|"Dm"=D32|"G"=G32|
"F"=F16 [K:D] F16|"D"F32|
V: Ins
Z3|
z32|z16 [K:D] z16|Z|
% return
V: Vocal
M:3/4
K:G
"G"F24-|
F24|
V: Ins
M:3/4
K:G
Z2|
`;
const checked = text => {
  const result = validateNativeYue2Abc(text);
  assert.equal(result.status, 'validated', result.reason);
  return result;
};
const notes = (parsed, lane) => parsed.tracks.find(track => track.id === lane).events.filter(event => event.kind === 'note').map(event => ({
  midi: event.midi, start: event.startQuarterNotes, duration: event.durationQuarterNotes
}));
const harmony = parsed => parsed.annotations.filter(mark => mark.kind === 'chord_symbol').map(mark => ({
  text: mark.text, start: mark.startQuarterNotes, voice: mark.sourceLocation.voice
}));

const laneLines = (text, selected) => {
  let lane = null;
  return text.split('\n').slice(8).filter(line => {
    if (line.startsWith('V: ')) { lane = line.slice(3); return false; }
    return lane === selected && line && !line.startsWith('% ');
  });
};

test('sole Vocal melody mapping preserves complete multiline blocks across unequal wrapping, ties, key and meter changes', () => {
  const sourceHash = sha256Hex(source), before = checked(source);
  const result = instrumentalSource(source), after = checked(result.abc);
  assert.equal(result.mapping, 'sole_source_Vocal_melody_moved_to_Ins_all_pitches_and_durations_retained');
  assert.equal(sha256Hex(source), sourceHash);
  assert.notEqual(result.abc, source);
  assert.equal(after.groupCount, before.groupCount);
  assert.equal(after.barCount, 8);
  assert.deepEqual(after.durationBeats, before.durationBeats);
  assert.deepEqual(after.nominalDurationSeconds, before.nominalDurationSeconds);
  assert.deepEqual(laneLines(result.abc, 'Ins'), laneLines(source, 'Vocal').map(line => line.replace(/"[^"\n]*"/g, '')));
  assert.equal(after.voices.Vocal.soundingNotes, 0);
  assert.deepEqual(laneLines(result.abc, 'Vocal').flatMap(line => line.match(/"[^"\n]*"/g) ?? []), laneLines(source, 'Vocal').flatMap(line => line.match(/"[^"\n]*"/g) ?? []));
  assert.equal(after.voices.Ins.soundingNotes, before.voices.Vocal.soundingNotes);
  assert.equal(after.voices.Vocal.chordCount, before.voices.Vocal.chordCount);
  for (const directive of ['M:3/4', 'K:G', '[K:D]']) assert.equal(result.abc.split(directive).length, source.split(directive).length);
  assert.deepEqual(result.abc.split('\n').filter(line => line.startsWith('% ')), ['% intro', '% return']);
});

test('equivalent key directives are transferred by complete Vocal block, not corresponding line indices', () => {
  const input = `${header}V: Vocal\nK:D\n"D"F32|\nF32|\nV: Ins\n[K:D]z32|z32|\n`;
  checked(input);
  const result = instrumentalSource(input);
  checked(result.abc);
  assert.deepEqual(laneLines(result.abc, 'Ins'), laneLines(input, 'Vocal').map(line => line.replace(/"[^"\n]*"/g, '')));
  assert.match(result.abc, /V: Ins\nK:D\nF32\|\nF32\|/);
});

test('independent note parser confirms unchanged multiline pitches, attacks, tied lengths and harmony positions', () => {
  const input = `${header}V: Vocal\n"C"^F32-|"C"F8 =F24|"Dm"=D32|"G"=G32|\n"F"=F32|"C"=C32|\nV: Ins\nZ3|\nZ3|\n`;
  const original = parseMusicReferenceAbc(Buffer.from(input)), result = instrumentalSource(input);
  const mapped = parseMusicReferenceAbc(Buffer.from(result.abc));
  checked(result.abc);
  assert.deepEqual(notes(mapped, 'Ins'), notes(original, 'Vocal'));
  assert.deepEqual(notes(mapped, 'Vocal'), []);
  assert.deepEqual(harmony(mapped), harmony(original));
});

test('existing single-line mapping is byte-stable, two sounding lanes still reject, and actual instrumental output passes unchanged', () => {
  const single = `${header}V: Vocal\n"C"=C16- =C16|\nV: Ins\nZ|\n`;
  const expected = `${header}V: Vocal\n"C"z16 z16|\nV: Ins\n=C16- =C16|\n`;
  assert.equal(instrumentalSource(single).abc, expected);
  const polyphonic = source.replace('Z3|', '=C32|Z2|');
  checked(polyphonic);
  const originalHash = sha256Hex(polyphonic);
  assert.throws(() => instrumentalSource(polyphonic), error => error.code === 'contextual_part_source_polyphony');
  assert.equal(sha256Hex(polyphonic), originalHash);
  assert.deepEqual(instrumentalSource(actual), { abc: actual, mapping: 'unchanged' });
  assert.equal(sha256Hex(actual), 'b71b9ab03e87553cc43bc3310cc220862da35a9aaf56b75b40fe1c16b9c7b799');
});


test('CRLF is normalized only for an explicit derived mapping, with raw and passthrough bytes retained', () => {
  const crlf = source.replace(/\n/g, '\r\n'), sourceHash = sha256Hex(crlf);
  checked(crlf);
  const mapped = instrumentalSource(crlf);
  assert.equal(mapped.abc, instrumentalSource(source).abc);
  assert.equal(mapped.mapping, 'sole_source_Vocal_melody_moved_to_Ins_all_pitches_and_durations_retained');
  assert.equal(sha256Hex(crlf), sourceHash);
  assert.equal(crlf.includes('\r\n'), true);
  const passthrough = actual.replace(/\n/g, '\r\n');
  assert.deepEqual(instrumentalSource(passthrough), { abc: passthrough, mapping: 'unchanged' });
});
