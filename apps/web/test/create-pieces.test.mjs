import test from 'node:test';
import assert from 'node:assert/strict';
import { HOWS, PARTS, TAKES, fitChoices, howsFor, takesFor, stemDefaults, useFor, transcribes, summary, peaksFromLevels, selectionProblem } from '../src/lib/create/pieces.ts';

test('choices make sense for the part: no riff from drums, no recreation of vocals', () => {
  assert.deepEqual(takesFor('drums'), ['groove', 'tone', 'vibe']);
  assert.ok(!takesFor('vocals').includes('riff'));
  assert.ok(takesFor('guitar').includes('riff') && takesFor('guitar').includes('tone'));
  assert.ok(!howsFor('vocals').includes('recreate'));
  assert.ok(!howsFor('drums').includes('recreate'), 'no drum notation to recreate from');
  assert.ok(howsFor('guitar').includes('recreate'));
  for (const part of [...PARTS, '']) assert.ok(takesFor(part).length && howsFor(part).length, part);
});

test('changing the part keeps choices valid instead of leaving nonsense selected', () => {
  assert.deepEqual(fitChoices({ part: 'drums', how: 'reference', take: 'riff' }), { part: 'drums', how: 'reference', take: 'groove' });
  assert.deepEqual(fitChoices({ part: 'vocals', how: 'recreate', take: 'melody' }), { part: 'vocals', how: 'reference', take: 'melody' });
  assert.deepEqual(fitChoices({ part: 'drums', how: 'recreate', take: 'groove' }), { part: 'drums', how: 'reference', take: 'groove' });
  assert.deepEqual(fitChoices({ part: 'guitar', how: 'flip', take: 'tone' }), { part: 'guitar', how: 'flip', take: 'tone' });
});

test('each stem opens pointed at its own part with a sensible default', () => {
  assert.deepEqual(stemDefaults('guitar'), { part: 'guitar', how: 'reference', take: 'riff' });
  assert.deepEqual(stemDefaults('drums'), { part: 'drums', how: 'reference', take: 'groove' });
  assert.deepEqual(stemDefaults('piano'), { part: 'keys', how: 'reference', take: 'harmony' });
  for (const stem of ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano']) {
    const choice = stemDefaults(stem);
    assert.ok(takesFor(choice.part).includes(choice.take), stem);
  }
});

test('how + take map onto the existing request fields; recreate sends nothing itself', () => {
  assert.deepEqual(useFor({ how: 'exact', take: 'riff' }), { key: 'sample', label: 'exact sample', intent: 'literal_sample', inspirationRole: null, role: 'musical_material', progression: false });
  assert.equal(useFor({ how: 'flip', take: 'tone' }).intent, 'flip');
  assert.equal(useFor({ how: 'recreate', take: 'riff' }), null);
  const riff = useFor({ how: 'reference', take: 'riff' });
  assert.deepEqual([riff.intent, riff.inspirationRole, riff.role], ['inspiration', 'riff_character', 'musical_material']);
  assert.equal(transcribes(riff), true);
  const tone = useFor({ how: 'reference', take: 'tone' });
  assert.deepEqual([tone.role, transcribes(tone)], ['sonic_reference', false]);
  assert.equal(useFor({ how: 'reference', take: 'harmony' }).progression, true);
  assert.equal(transcribes(useFor({ how: 'exact', take: 'riff' })), false);
  // Every reference choice resolves; keys stay the part-list "use" values.
  for (const take of TAKES) assert.equal(useFor({ how: 'reference', take: take.key }).key, take.key);
  assert.deepEqual(HOWS.map(item => item.key), ['reference', 'exact', 'flip', 'recreate']);
});

test('the card says in one sentence what will happen', () => {
  const base = { start: 50, end: 65, include: true };
  assert.equal(summary({ ...base, how: 'reference', take: 'riff', part: 'guitar' }), 'Guitar part: build it from this riff (0:50.0–1:05.0).');
  assert.equal(summary({ ...base, how: 'exact', take: 'riff', part: '' }), 'Use 0:50.0–1:05.0 exactly as it is.');
  assert.equal(summary({ ...base, how: 'recreate', take: 'riff', part: 'guitar' }), 'Guitar part: transcribe 0:50.0–1:05.0 into notes (SheetSage2), then play those exact notes with YuE2 as a new take.');
  assert.match(summary({ ...base, include: false, how: 'reference', take: 'riff', part: 'guitar' }), /^Not used in the song/);
});

test('server waveform levels become 400 normalized peaks', () => {
  const pairs = 2000, minMax = [];
  for (let i = 0; i < pairs; i++) minMax.push(-(i % 100) / 100, (i % 50) / 100);
  const peaks = peaksFromLevels([{ samplesPerBin: 4096, minMax: minMax.slice(0, 200) }, { samplesPerBin: 256, minMax }]);
  assert.equal(peaks.length, 400);
  assert.equal(Math.max(...peaks), 1);
  assert.ok(peaks.every(value => value >= 0 && value <= 1));
  // A short stem whose finest level has fewer bins still fills the strip.
  assert.equal(peaksFromLevels([{ samplesPerBin: 256, minMax: [0, 0.5, -1, 0.2] }]).length, 400);
  assert.deepEqual(peaksFromLevels([]), []);
});

test('transcribed uses are held to the 60 s transcription limit; others and splitting are not', () => {
  const long = { start: 0, end: 236.6, include: true };
  assert.match(selectionProblem({ ...long, how: 'reference', take: 'riff' }), /60 seconds or less/);
  assert.match(selectionProblem({ ...long, how: 'recreate', take: 'riff' }), /60 seconds or less/);
  assert.equal(selectionProblem({ ...long, how: 'reference', take: 'tone' }), null);
  assert.equal(selectionProblem({ ...long, how: 'exact', take: 'riff' }), null);
  assert.equal(selectionProblem({ ...long, include: false, how: 'reference', take: 'riff' }), null);
  assert.equal(selectionProblem({ start: 50, end: 65, include: true, how: 'reference', take: 'riff' }), null);
});
