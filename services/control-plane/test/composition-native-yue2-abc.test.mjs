import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { projectNativeYue2Abc } from '../src/composition-native-yue2-abc.mjs';
const beat = (n, d = 1) => ({ n, d });
function composition(edit = () => {}) {
  const f = rationalFixture(); edit(f);
  f.planSha256 = sha256Hex(stableJson(f.planDocument));
  for (const u of f.units) u.planSha256 = f.planSha256;
  return assembleCompositionV3(f);
}
function request(c = composition()) {
  return { composition: c, planRevisionId: c.sourcePlanRevisionId, compositionSha256: sha256Hex(stableJson(c)), occurrenceId: 'verse-a', range: { startBeat: beat(0), endBeat: beat(4) }, purpose: 'vocal', melody: { voiceId: 'verse-a:voice:vocal', eventIds: ['verse-a:vocal-note', 'verse-a:vocal-rest'] }, harmony: { mode: 'none', eventIds: [], approvalId: 'review:no-harmony' } };
}
const run = changes => { const r = request(); changes(r); return projectNativeYue2Abc(r); };
function prepared(r) { assert.equal(r.readiness.status, 'prepared_with_losses', JSON.stringify(r.unsupported)); assert.equal(r.readiness.productionReady, false); }
function blocked(r, code) { assert.equal(r.readiness.status, 'blocked'); assert.equal(r.abc, null); assert.ok(r.unsupported.some(x => x.code === code), JSON.stringify(r.unsupported)); }

test('native vocal fixture has exact required headers, named voices and absolute source lineage without modifying Song', () => {
  const r = request(), before = stableJson(r.composition), out = projectNativeYue2Abc(r);
  prepared(out); assert.equal(stableJson(r.composition), before); assert.deepEqual(out, projectNativeYue2Abc(r));
  assert.equal(out.abc, 'X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=120\nV: Vocal clef=treble name="Vocal Melody" snm="Vocal"\nV: Ins clef=treble name="Ins Melody" snm="Inst."\nK:C\nV: Vocal\n=A8 z24 |\nV: Ins\nz8 z24 |\n');
  assert.equal(out.abcSha256, sha256Hex(out.abc)); assert.equal(out.selectionSha256, sha256Hex(stableJson(out.source)));
  assert.equal(out.validation.upstreamHelperExecuted, false);
  assert.deepEqual(out.lineage[0], { nativeVoice: 'Vocal', sourceEventId: 'verse-a:vocal-note', sourceVoiceId: 'verse-a:voice:vocal', occurrenceId: 'verse-a', startBeat: beat(0), relativeStartBeat: beat(0), durationBeats: beat(1), padding: false });
  assert.equal(out.omitted.filter(x => x.sourceEventId).length, r.composition.events.length - 2);
  assert.ok(out.omitted.some(x => x.control === 'lyrics')); assert.ok(out.unsupported.some(x => x.code === 'audio_adherence'));
});
test('instrumental purpose moves only the explicitly selected melody to Ins and leaves Vocal resting', () => {
  const out = run(r => { r.purpose = 'instrumental'; }); prepared(out);
  assert.match(out.abc, /V: Vocal\nz8 z24 \|\nV: Ins\n=A8 z24 \|/);
  assert.equal(out.retained[0].targetVoice, 'Ins');
});
test('pins revision, hash, occurrence, purpose, explicit event selection, and approved harmony omission', () => {
  for (const [change, code] of [
    [r => { r.planRevisionId = 'stale'; }, 'stale_source'],
    [r => { r.compositionSha256 = '0'.repeat(64); }, 'stale_source'],
    [r => { r.occurrenceId = 'missing'; }, 'invalid_occurrence'],
    [r => { delete r.purpose; }, 'missing_purpose'],
    [r => { r.melody.eventIds.pop(); }, 'incomplete_selection'],
    [r => { r.melody.eventIds.push(r.melody.eventIds[0]); }, 'invalid_selection'],
    [r => { r.melody.voiceId = 'verse-a:voice:drums'; }, 'invalid_voice'],
    [r => { delete r.harmony.approvalId; }, 'unapproved_harmony'],
    [r => { r.harmony.eventIds = ['verse-a:chord-1']; }, 'invalid_harmony']
  ]) blocked(run(change), code);
});
test('tuplets remain a native mapping gap and the canonical rational source is unchanged', () => {
  const r = request(); r.melody = { voiceId: 'verse-a:voice:guitar', eventIds: r.composition.events.filter(e => e.voiceId === 'verse-a:voice:guitar').map(e => e.id) };
  const before = stableJson(r.composition); blocked(projectNativeYue2Abc(r), 'tuplet'); assert.equal(stableJson(r.composition), before);
});
test('never clips a crossing selected note or accepts partial-bar padding', () => {
  blocked(run(r => { r.range.startBeat = beat(1, 2); }), 'boundary_crossing');
  blocked(run(r => { r.range.endBeat = beat(3); }), 'boundary_crossing');
  blocked(run(r => { r.range.endBeat = beat(0); }), 'invalid_range');
});
function harmonyFixture() {
  return composition(f => {
    const u = f.units[0];
    u.events.find(e => e.id === 'verse-a:vocal-note').durationBeats = beat(4);
    u.events = u.events.filter(e => e.id !== 'verse-a:vocal-rest');
    u.harmony = [{ id: 'verse-a:h1', startBeat: beat(0), durationBeats: beat(5, 4), symbol: 'Am', role: 'root', voicingMidi: [45, 52, 57] }, { id: 'verse-a:h2', startBeat: beat(5, 4), durationBeats: beat(11, 4), symbol: 'D7/F#', role: 'turn' }];
  });
}
function harmonicRequest() {
  const r = request(harmonyFixture()); r.melody.eventIds = ['verse-a:vocal-note'];
  r.harmony = { mode: 'canonical', eventIds: ['verse-a:h1', 'verse-a:h2'], approvalId: 'review:harmony-42' }; return r;
}
test('quoted approved harmony cuts a held note into tied native supported lengths; voicing losses are explicit', () => {
  const r = harmonicRequest(), out = projectNativeYue2Abc(r); prepared(out);
  assert.match(out.abc, /"Am" =A8- =A2- "D7\/F#" =A16- =A6 \|/);
  assert.ok(out.omitted.some(x => x.control === 'voicingMidi' && x.sourceHarmonyId === 'verse-a:h1'));
  assert.deepEqual(out.lineage.filter(x => x.sourceEventId).map(x => x.durationBeats), [beat(1), beat(1, 4), beat(2), beat(3, 4)]);
  r.purpose = 'instrumental'; const ins = projectNativeYue2Abc(r); prepared(ins);
  assert.match(ins.abc, /V: Vocal\n"Am" z8 z2 "D7\/F#" z16 z6 \|/);
  assert.doesNotMatch(ins.abc.split('V: Ins\n')[1], /"/);
});
test('unsupported chord vocabulary and incomplete harmony coverage never produce invented replacements', () => {
  blocked(run(r => { r.harmony = { mode: 'canonical', eventIds: ['verse-a:chord-1'], approvalId: 'review:A5' }; }), 'unsupported_harmony');
  const r = harmonicRequest(); r.harmony.eventIds.pop(); blocked(projectNativeYue2Abc(r), 'harmony_coverage');
});
test('finer dyadic grid stays exact and event performance controls remain identified losses', () => {
  const c = composition(f => { const n = f.units[0].events.find(e => e.id === 'verse-a:vocal-note'), rest = f.units[0].events.find(e => e.id === 'verse-a:vocal-rest'); n.durationBeats = beat(1, 16); n.velocity = 75; rest.startBeat = beat(1, 16); rest.durationBeats = beat(63, 16); });
  const out = projectNativeYue2Abc(request(c)); prepared(out); assert.match(out.abc, /L:1\/64/); assert.match(out.abc, /=A1 /); assert.ok(out.omitted.some(x => x.control === 'velocity' && x.value === 75));
});
test('invalid canonical inputs cannot bypass validation by updating the digest', () => {
  const r = request(); r.composition.events.find(e => e.id === 'verse-a:vocal-note').midi = 128; r.compositionSha256 = sha256Hex(stableJson(r.composition)); blocked(projectNativeYue2Abc(r), 'invalid_canonical_source');
});

// Optional executable oracle: no network, install, model load, or helper vendoring.
// Set YUE2_ABC_TOOLS to the inspected official abc_tools.py; see documentation.
test('official Python helper executes and verifies pitches, exact timing, harmony and instrumental silence', { skip: !process.env.YUE2_ABC_TOOLS }, () => {
  const path = process.env.YUE2_ABC_TOOLS;
  assert.equal(sha256Hex(readFileSync(path)), 'ea04b922dacebec7ad257a2f8d83bdb5dfecb7a23110c1a3121c5c41c313930e');
  const dir = mkdtempSync(join(tmpdir(), 'native-yue2-'));
  try {
    for (const purpose of ['vocal', 'instrumental']) {
      const r = harmonicRequest(); r.purpose = purpose; const out = projectNativeYue2Abc(r); prepared(out);
      const file = join(dir, `${purpose}.abc`); writeFileSync(file, out.abc);
      const executed = spawnSync('python3', [path, 'inspect', file], { encoding: 'utf8' });
      assert.equal(executed.status, 0, executed.stderr); const report = JSON.parse(executed.stdout);
      const target = purpose === 'vocal' ? 'Vocal' : 'Ins', silent = purpose === 'vocal' ? 'Ins' : 'Vocal';
      assert.deepEqual(report.voices[target].notes, [{ onset_quarters: '0', midi_pitch: 69, duration_quarters: '4' }]);
      assert.equal(report.voices[silent].sounding_notes, 0);
      assert.deepEqual(report.voices.Vocal.chords, [['0', 'Am'], ['5/4', 'D7/F#']]);
      assert.deepEqual(report.voices.Ins.chords, []); assert.equal(report.duration_quarters, '4');
    }
    const r = request(twoBarComposition()); r.range.endBeat = beat(8);
    const out = projectNativeYue2Abc(r); prepared(out);
    const file = join(dir, 'cross-bar.abc'); writeFileSync(file, out.abc);
    const executed = spawnSync('python3', [path, 'inspect', file], { encoding: 'utf8' });
    assert.equal(executed.status, 0, executed.stderr); const report = JSON.parse(executed.stdout);
    assert.deepEqual(report.voices.Vocal.notes, [{ onset_quarters: '0', midi_pitch: 69, duration_quarters: '5' }]);
    assert.equal(report.voices.Vocal.measures, 2); assert.equal(report.duration_quarters, '8');
  } finally { rmSync(dir, { recursive: true }); }
});

function twoBarComposition() {
  return composition(f => {
    const p = f.planDocument.musicalPlan, u = f.units[0];
    p.occurrences[0].durationBeats = beat(8); p.occurrences[1].startBeat = beat(8);
    p.tempoMap[1].atBeat = beat(8); p.meterMap[1].atBeat = beat(8);
    u.events.find(e => e.id === 'verse-a:last').durationBeats = beat(7);
    u.events.find(e => e.id === 'verse-a:drum-rest').durationBeats = beat(8);
    u.events.find(e => e.id === 'verse-a:vocal-note').durationBeats = beat(5);
    const rest = u.events.find(e => e.id === 'verse-a:vocal-rest'); rest.startBeat = beat(5); rest.durationBeats = beat(3);
    u.harmony[0].durationBeats = beat(8);
  });
}
test('cross-bar note retains its attack through a tie and two-bar groups use plain native barlines', () => {
  const r = request(twoBarComposition()); r.range.endBeat = beat(8);
  const out = projectNativeYue2Abc(r); prepared(out); assert.match(out.abc, /=A32- \| =A8 z24 \|/);
  assert.equal(out.lineage.filter(x => x.sourceEventId === 'verse-a:vocal-note').reduce((n, x) => n + x.durationBeats.n / x.durationBeats.d, 0), 5);
});
test('pure chord selection fails rather than silently choosing the highest note', () => {
  const r = request(); r.occurrenceId = 'refrain-b'; r.range = { startBeat: beat(4), endBeat: beat(7) };
  r.melody = { voiceId: 'refrain-b:voice:guitar', eventIds: ['refrain-b:entry', 'refrain-b:last'] };
  blocked(projectNativeYue2Abc(r), 'polyphonic_event');
});
test('later occurrence uses source absolute positions and selected relative zero without losing identity', () => {
  const c = composition(f => { const e = f.units[1].events[0]; e.kind = 'note'; e.midi = 60; delete e.pitchesMidi; });
  const r = request(c); r.occurrenceId = 'refrain-b'; r.range = { startBeat: beat(4), endBeat: beat(7) }; r.purpose = 'instrumental';
  r.melody = { voiceId: 'refrain-b:voice:guitar', eventIds: ['refrain-b:entry', 'refrain-b:last'] }; r.harmony = { mode: 'canonical', eventIds: ['refrain-b:chord-1'], approvalId: 'review:refrain-harmony' };
  const out = projectNativeYue2Abc(r); prepared(out);
  assert.match(out.abc, /M:3\/4/); assert.match(out.abc, /Q:1\/4=90/);
  const n = out.lineage.find(x => x.sourceEventId); assert.deepEqual(n.startBeat, beat(4)); assert.deepEqual(n.relativeStartBeat, beat(0));
  assert.deepEqual(out.harmonyLineage[0].startBeat, beat(4)); assert.deepEqual(out.harmonyLineage[0].relativeStartBeat, beat(0));
});
test('selection/source receipt and harmony lineage cannot mutate the canonical source', () => {
  const r = harmonicRequest(), before = stableJson(r.composition), out = projectNativeYue2Abc(r); prepared(out);
  out.harmonyLineage[0].startBeat.n = 99; out.source.melody.eventIds[0] = 'mutated';
  assert.equal(stableJson(r.composition), before); assert.equal(r.melody.eventIds[0], 'verse-a:vocal-note');
});

test('non-dyadic timing and overly fine dyadic timing are blocked even without a tuplet label', () => {
  for (const denominator of [3, 512]) {
    const c = composition(f => { const n = f.units[0].events.find(e => e.id === 'verse-a:vocal-note'), rest = f.units[0].events.find(e => e.id === 'verse-a:vocal-rest'); n.durationBeats = beat(1, denominator); rest.startBeat = beat(1, denominator); rest.durationBeats = beat(4 * denominator - 1, denominator); });
    blocked(projectNativeYue2Abc(request(c)), 'rhythmic_grid');
  }
});
test('authored tie groups remain explicitly unsupported instead of creating new attacks', () => {
  const c = composition(f => {
    const u = f.units[0], n = u.events.find(e => e.id === 'verse-a:vocal-note'), rest = u.events.find(e => e.id === 'verse-a:vocal-rest');
    n.tieGroupId = 'verse-a:tie-vocal'; rest.startBeat = beat(2); rest.durationBeats = beat(2);
    u.events.push({ ...n, id: 'verse-a:vocal-tie-end', startBeat: beat(1) });
  });
  const r = request(c); r.melody.eventIds.push('verse-a:vocal-tie-end'); blocked(projectNativeYue2Abc(r), 'source_tie_group');
});
