import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { realizationFixture, realizationSongId, realizationRevisionId } from './fixtures/realization-conformance-fixture.mjs';
import { songPerformanceSource } from '../src/song-performance-source.mjs';
import { compilePartPerformanceCommands } from '../src/part-performance-commands.mjs';
import { renderNativeSongAbc } from '../src/composition-native-song-abc.mjs';
import { stableJson, sha256Hex } from '../src/domain.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { compileSongEffectiveSchedule } from '../src/song-effective-schedule.mjs';

const source = fixture => songPerformanceSource({ songId: realizationSongId,
  revision: { id: realizationRevisionId, document: fixture.document } });
const profiles = {
  guitar: { id: 'fixture-guitar', soundingMidiRange: [40, 86], inputMidiOffset: 0 },
  bass: { id: 'fixture-bass', soundingMidiRange: [23, 64], inputMidiOffset: 12 },
  drums: { id: 'fixture-kit', percussionReleasePolicy: 'one_shot', percussionMap: { kick: 36 } }
};
const commands = (compiled, partId) => compilePartPerformanceCommands({
  part: compiled.parts.find(part => part.partId === partId), profile: profiles[partId], outputFrames: compiled.root.songEndFrame
});

// These tables are hand calculated, not obtained from renderedFrame or another
// compiler. At 120 BPM swung thirds occur at 0, 2/9, 7/18, 1/2 seconds;
// the offbeat is 1/3 second. After beat four (2 seconds), 90 BPM gives
// beat 4.5 at 22/9 seconds and beat six at 10/3 seconds. Round once, ties up.
const expected = {
  48000: { end: 192000, entry: [0, 10667], second: [10667, 18667], third: [18667, 24000],
    chord: [16000, 40000], tie: [96000, 160000], bass: [[16000, 24000], [117333, 128000]] },
  44100: { end: 176400, entry: [0, 9800], second: [9800, 17150], third: [17150, 22050],
    chord: [14700, 36750], tie: [88200, 147000], bass: [[14700, 22050], [107800, 117600]] }
};
const noteRows = schedule => schedule.lanes.flatMap(lane => lane.events.filter(event => event.type === 'note_on').map(event => ({
  id: event.eventId, key: event.key, canonicalMidi: event.canonicalMidi, velocity: event.velocity,
  start: event.frame, end: lane.events.find(off => off.type === 'note_off' && off.eventId === event.eventId && off.key === event.key)?.frame,
  sources: event.sourceEventIds
}))).sort((a, b) => a.id.localeCompare(b.id) || a.key - b.key);

for (const rate of [48000, 44100]) test(`independent ${rate} Hz oracle covers swing, tuplets, tempo/meter changes, overlapping chords and tied release`, () => {
  const fixture = realizationFixture({ sampleRateHz: rate }), before = stableJson(fixture.document), compiled = source(fixture), frames = expected[rate];
  assert.equal(compiled.root.songEndFrame, frames.end);
  const guitar = commands(compiled, 'guitar');
  assert.equal(guitar.lanes.length, 2, 'same-key overlap needs isolation');
  const row = (id, key, span, velocity = 96, sources = [id]) => ({ id, key, canonicalMidi: key, velocity, start: span[0], end: span[1], sources });
  assert.deepEqual(noteRows(guitar), [
    row('refrain-b:entry', 48, frames.tie, 96, ['refrain-b:entry', 'refrain-b:continuation']),
    row('verse-a:entry', 48, frames.entry),
    ...[50, 55, 60].map(key => row('verse-a:overlap', key, frames.chord, 82)),
    row('verse-a:triplet-2', 50, frames.second), row('verse-a:triplet-3', 52, frames.third)
  ]);
  assert.deepEqual(noteRows(commands(compiled, 'bass')), [
    { id: 'refrain-b:bass-note', key: 55, canonicalMidi: 43, velocity: 80, start: frames.bass[1][0], end: frames.bass[1][1], sources: ['refrain-b:bass-note'] },
    { id: 'verse-a:bass-note', key: 52, canonicalMidi: 40, velocity: 80, start: frames.bass[0][0], end: frames.bass[0][1], sources: ['verse-a:bass-note'] }
  ]);
  const kit = commands(compiled, 'drums');
  assert.equal(kit.lanes.length, 1);
  assert.deepEqual(kit.lanes[0].events.map(event => [event.type, event.frame, event.key]), [['note_on', 0, 36], ['note_on', frames.tie[0], 36]]);
  assert.equal(stableJson(fixture.document), before, 'realization leaves canonical score and source identities intact');
});

test('the sampled pair changes one pitch, preserves its timing, and reuses unrelated dry part identities and commands', () => {
  const a = source(realizationFixture()), b = source(realizationFixture({ paired: true }));
  assert.notEqual(a.root.compositionSha256, b.root.compositionSha256);
  const rowsA = noteRows(commands(a, 'guitar')), rowsB = noteRows(commands(b, 'guitar'));
  const changed = rowsA.find(row => row.id === 'verse-a:triplet-3');
  changed.key = 53; changed.canonicalMidi = 53;
  assert.deepEqual(rowsA, rowsB);
  for (const id of ['bass', 'drums']) {
    assert.equal(a.parts.find(part => part.partId === id).dryScoreSha256, b.parts.find(part => part.partId === id).dryScoreSha256);
    assert.deepEqual(commands(a, id), commands(b, id));
  }
});

test('subframe tie segments keep musical order when continuation IDs sort before the attack', () => {
  const fixture = realizationFixture({ native: true }), unit = fixture.units[0];
  const entry = unit.events.find(event => event.id === 'verse-a:entry');
  const first = { ...entry, durationBeats: { n: 1, d: 100000 }, tieGroupId: 'verse-a:subframe-tie' };
  const continuation = { ...first, id: 'verse-a:a-continuation', startBeat: { n: 1, d: 100000 }, durationBeats: { n: 99999, d: 100000 } };
  const rest = { ...unit.events.find(event => event.id === 'verse-a:rest'), startBeat: { n: 1, d: 1 }, durationBeats: { n: 3, d: 1 } };
  unit.events = [first, continuation, rest, ...unit.events.filter(event => event.partId !== 'guitar')];
  fixture.document.composition = assembleCompositionV3(fixture);
  const part = commands(source(fixture), 'guitar');
  assert.deepEqual(noteRows(part).find(row => row.id === 'verse-a:entry'), {
    id: 'verse-a:entry', key: 60, canonicalMidi: 60, velocity: 96, start: 0, end: 24000,
    sources: ['verse-a:entry', 'verse-a:a-continuation']
  });
  const schedule = compileSongEffectiveSchedule({ songId: realizationSongId, revision: { id: realizationRevisionId, document: fixture.document } });
  assert.equal(schedule.events.find(event => event.eventId === first.id).endpoints.noteOnFrame, 0);
  assert.equal(schedule.events.find(event => event.eventId === first.id).endpoints.noteOffFrame, null);
  assert.equal(schedule.events.find(event => event.eventId === continuation.id).endpoints.noteOnFrame, null);
  assert.equal(schedule.events.find(event => event.eventId === continuation.id).endpoints.noteOffFrame, 24000);
});

test('actual Python adapter admits the independently checked schedule without native loading', () => {
  const compiled = source(realizationFixture()), schedule = commands(compiled, 'guitar');
  const tool = fileURLToPath(new URL('../tools/sfizz-render.py', import.meta.url));
  const job = { schemaVersion: 1, sourceRoot: compiled.root, schedule,
    librarySha256: 'a'.repeat(64), instrumentSha256: 'b'.repeat(64), sampleManifestSha256: 'c'.repeat(64),
    adapterSha256: sha256Hex(readFileSync(tool)), compilerSha256: sha256Hex(readFileSync(new URL('../src/part-performance-commands.mjs', import.meta.url))) };
  const result = spawnSync('python3', ['-c', "import importlib.util,json,sys; s=importlib.util.spec_from_file_location('adapter',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.validate_job(json.load(sys.stdin))", tool],
    { input: JSON.stringify(job), encoding: 'utf8', timeout: 10000, maxBuffer: 65536 });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr);
});

/** Small independent reader for this fixture's emitted monophonic native dialect.
 * It imports no production ABC/timing/parser helpers. Unexpected tokens fail.
 * This is not the official native tokenizer or model serializer qualification.
 */
function inspectNative(text) {
  let unit, voice;
  const lanes = { Vocal: { at: 0, notes: [] }, Ins: { at: 0, notes: [] } };
  for (const line of text.trim().split('\n')) {
    if (/^L:/.test(line)) { unit = 4 / Number(line.split('/')[1]); continue; }
    if (/^V:/.test(line)) { voice = line.split(/\s+/)[1]; continue; }
    if (/^(?:[XTMQK]:|%)/.test(line)) continue;
    assert.ok(unit && lanes[voice], line);
    for (const token of line.split(/\s+/)) {
      if (token === '|') continue;
      const parsed = /^(z|[=^_][A-G][,']*)(\d+)(-?)$/.exec(token);
      assert.ok(parsed, `Unexpected native token: ${token}`);
      const lane = lanes[voice], duration = Number(parsed[2]) * unit;
      if (parsed[1] !== 'z') {
        const spelling = parsed[1], midi = 60 + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[spelling[1]])
          + ({ '=': 0, '^': 1, '_': -1 }[spelling[0]]) + 12 * ((spelling.match(/'/g) || []).length - (spelling.match(/,/g) || []).length);
        const previous = lane.notes.at(-1);
        if (previous?.tied) { assert.equal(previous.midi, midi); assert.equal(previous.start + previous.duration, lane.at); previous.duration += duration; previous.tied = Boolean(parsed[3]); }
        else lane.notes.push({ start: lane.at, duration, midi, tied: Boolean(parsed[3]) });
      } else assert.equal(lane.notes.at(-1)?.tied ?? false, false, 'a tie cannot continue into a rest');
      lane.at += duration;
    }
  }
  for (const lane of Object.values(lanes)) assert.equal(lane.notes.at(-1)?.tied ?? false, false);
  return lanes;
}

test('native pair retains exact melody attacks and final rest; one pitch changes without a hidden second musical change', () => {
  const a = realizationFixture({ native: true }), b = realizationFixture({ native: true, paired: true });
  const before = stableJson(a.composition), one = renderNativeSongAbc(a.composition, ['guitar']), two = renderNativeSongAbc(b.composition, ['guitar']);
  const parsedA = inspectNative(one.text), parsedB = inspectNative(two.text);
  const notes = [[0, .5, 60], [.5, .5, 62], [1, 1, 64], [2, 1, 65], [4, 2, 60]];
  assert.deepEqual(parsedA.Ins.notes.map(({ start, duration, midi }) => [start, duration, midi]), notes);
  notes[2][2] = 67;
  assert.deepEqual(parsedB.Ins.notes.map(({ start, duration, midi }) => [start, duration, midi]), notes);
  for (const parsed of [parsedA, parsedB]) {
    assert.equal(parsed.Ins.at, 7); assert.equal(parsed.Vocal.at, 7); assert.deepEqual(parsed.Vocal.notes, []);
    assert.equal(parsed.Ins.notes.at(-1).start + parsed.Ins.notes.at(-1).duration, 6);
  }
  assert.equal(one.nativeCompatibility.generatedAudioChecked, false);
  assert.equal(one.nativeCompatibility.exactScoreEnforcement, false);
  assert.equal(stableJson(a.composition), before);
  assert.throws(() => renderNativeSongAbc(realizationFixture().composition, ['guitar']), /chords are never flattened/);
});
