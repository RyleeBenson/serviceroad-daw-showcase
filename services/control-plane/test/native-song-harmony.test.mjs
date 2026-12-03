import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { nativeSongFixture } from './fixtures/native-song-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';
import { compileCompositionProjection } from '../src/composition-projection.mjs';
import { renderNativeSongAbc } from '../src/composition-native-song-abc.mjs';
import { validateNativeYue2Abc } from '../src/native-yue2-abc-validation.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const legacy = JSON.parse(readFileSync(new URL('./fixtures/native-harmony-legacy-v10-snapshot.json', import.meta.url), 'utf8'));
const id = legacy.body.planRevisionId, beat = (n, d = 1) => ({ n, d });
const renderer = { configured: true, modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}` };
function harmonicFixture() {
  const data = nativeSongFixture(), first = data.units[0];
  first.events.find(e => e.id === 'verse-a:vocal:note').durationBeats = beat(6);
  const rest = first.events.find(e => e.id === 'verse-a:vocal:rest'); rest.startBeat = beat(6); rest.durationBeats = beat(10);
  first.harmony = [
    { id: 'verse-a:am', startBeat: beat(0), durationBeats: beat(5, 4), symbol: 'Am', role: 'opening tonic', bassMidi: 45, voicingMidi: [45, 52, 57] },
    { id: 'verse-a:dominant', startBeat: beat(5, 4), durationBeats: beat(59, 4), symbol: 'D7/F#', role: 'dominant color', bassMidi: 42, voicingMidi: [48, 54, 57] }
  ];
  data.units[1].harmony[0].symbol = 'Bbmaj7';
  data.units[2].harmony = [
    { id: 'verse-return:suspension', startBeat: beat(0), durationBeats: beat(3), symbol: 'Fsus4', role: 'suspension' },
    { id: 'verse-return:resolution', startBeat: beat(3), durationBeats: beat(3), symbol: 'C', role: 'resolution through written silence' }
  ];
  return data;
}
function input(data = harmonicFixture(), harmony = undefined) {
  const composition = assembleCompositionV3(data), body = structuredClone(legacy.body);
  if (harmony !== undefined) body.settings.compositionProjectionHarmony = harmony === 'all'
    ? { mode: 'canonical', eventIds: composition.harmony.map(event => event.id) } : harmony;
  const plan = { songPlanId: id, currentRevision: { id, revisionNumber: 1, document: { ...data.planDocument, composition } } };
  return { composition, body, plan };
}
const compile = fixture => compileSongCommit({ song: { id, projectId: id }, plan: fixture.plan, envelope: validateCommitEnvelope(fixture.body), renderer });

test('absent harmony selection reproduces the exact frozen compiler10 manifest, request and projection hashes', () => {
  const result = compile(input(nativeSongFixture()));
  assert.equal(result.manifest.compilerVersion, 10);
  assert.equal(result.compositionProjection.version, 'rational-composition-to-native-yue2-abc-v2');
  assert.equal(result.manifestSha256, legacy.expected.manifestSha256);
  assert.equal(result.requestHash, legacy.expected.requestHash);
  assert.deepEqual(result.request, legacy.expected.request);
  assert.equal(sha256Hex(stableJson(result.compositionProjection)), legacy.expected.projectionSha256);
});

test('explicit canonical harmony spans the whole Song with exact lineage and retained voicing losses, without changing source events', () => {
  const fixture = input(undefined, 'all'), before = stableJson(fixture.plan), result = compile(fixture), report = result.compositionProjection;
  assert.equal(result.readiness.ready, true, JSON.stringify(result.readiness.items));
  assert.equal(result.manifest.compilerVersion, 11);
  assert.equal(report.version, 'rational-composition-to-native-yue2-abc-v3');
  assert.equal(report.nativeCompatibility.harmony.encoding, 'canonical_symbols');
  assert.deepEqual(report.nativeCompatibility.harmony.omittedEventIds, []);
  assert.deepEqual(report.harmonyLineage.map(h => [h.sourceHarmonyId, h.symbol, h.startBeat, h.durationBeats]), fixture.composition.harmony.map(h => [h.id, h.symbol, h.startBeat, h.durationBeats]));
  assert.ok(report.nativeCompatibility.harmony.losses.some(loss => loss.sourceHarmonyId === 'verse-a:am' && loss.control === 'voicingMidi' && stableJson(loss.value) === stableJson([45, 52, 57])));
  assert.ok(report.nativeCompatibility.harmony.losses.some(loss => loss.control === 'bassMidi'));
  assert.match(result.request.options.abc, /"Am" =A8- =A2- "D7\/F#" =A16- =A6- \|/);
  assert.match(result.request.options.abc, /"C" z24 \|/);
  assert.equal((result.request.options.abc.match(/^V: Vocal$/gm) || []).length, 10);
  assert.equal(result.manifest.abcValidation.status, 'validated');
  assert.equal(result.manifest.abcValidation.voices.Vocal.chordCount, fixture.composition.harmony.length);
  assert.equal(result.manifest.submittedAbcSha256, sha256Hex(result.request.options.abc));
  assert.equal(stableJson(fixture.plan), before);
  assert.equal(report.nativeCompatibility.exactScoreEnforcement, false);
  assert.ok(report.dropped.some(loss => /not encoded as exact native performance controls/.test(loss)));
});

test('harmony selection order is canonicalized only in projection, while the caller’s explicit envelope is retained', () => {
  const a = input(undefined, 'all'), b = structuredClone(a);
  b.body.settings.compositionProjectionHarmony.eventIds.reverse();
  const first = compile(a), second = compile(b);
  assert.equal(first.request.options.abc, second.request.options.abc);
  assert.equal(first.compositionProjection.harmonySelection.selectionSha256, second.compositionProjection.harmonySelection.selectionSha256);
  assert.deepEqual(second.manifest.settings.compositionProjectionHarmony.eventIds, b.body.settings.compositionProjectionHarmony.eventIds);
  assert.notEqual(first.manifestSha256, second.manifestSha256);
});

test('explicit none keeps native melody bytes and preserves omitted harmony IDs without silently choosing chords', () => {
  const baseline = compile(input()), result = compile(input(undefined, { mode: 'none', eventIds: [] }));
  assert.equal(result.readiness.ready, true);
  assert.equal(result.manifest.compilerVersion, 11);
  assert.equal(result.request.options.abc, baseline.request.options.abc);
  assert.equal(result.compositionProjection.nativeCompatibility.harmony.encoding, 'explicitly_omitted');
  assert.deepEqual(result.compositionProjection.harmonyLineage, []);
  assert.deepEqual(result.compositionProjection.nativeCompatibility.harmony.omittedEventIds, input().composition.harmony.map(event => event.id));
  const melody = input(undefined, { mode: 'none', eventIds: [] }); melody.body.settings.cot = 'melody';
  assert.equal(compile(melody).readiness.ready, true);
});

test('instrumental-only selection puts explicit harmony on Vocal rests and never changes the selected Ins melody', () => {
  const fixture = input(undefined, 'all'); fixture.body.settings.compositionProjectionPartIds = ['guitar'];
  const result = compile(fixture), report = result.compositionProjection;
  assert.equal(result.readiness.ready, true);
  assert.equal(result.manifest.abcValidation.voices.Vocal.soundingNotes, 0);
  assert.equal(result.manifest.abcValidation.voices.Vocal.chordCount, 5);
  assert.equal(result.manifest.abcValidation.voices.Ins.chordCount, 0);
  assert.ok(report.eventLineage.filter(segment => segment.nativeVoice === 'Vocal').every(segment => segment.padding));
  assert.ok(report.dropped.some(loss => /Part Vocal.*omitted/.test(loss)));
  const without = renderNativeSongAbc(fixture.composition, ['guitar']);
  assert.deepEqual(report.eventLineage.filter(segment => segment.nativeVoice === 'Ins'), without.lineage.filter(segment => segment.nativeVoice === 'Ins'));
});

test('harmony envelope validates explicit mode, IDs, Full conditioning and applicable source without ignored fields', () => {
  for (const value of [null, {}, { mode: 'canonical', eventIds: [] }, { mode: 'none', eventIds: ['x'] },
    { mode: 'canonical', eventIds: ['x', 'x'] }, { mode: 'canonical', eventIds: ['not a stable id'] },
    { mode: 'canonical', eventIds: ['x'], replacement: 'C' }]) {
    const fixture = input(undefined, value);
    assert.throws(() => validateCommitEnvelope(fixture.body), error => error.code === 'invalid_commit');
  }
  for (const settings of [{ cot: 'melody' }, { cot: 'off' }, { useCompositionProjection: false }, { compositionProjectionMode: 'complete_score_experimental' }]) {
    const fixture = input(undefined, 'all'); Object.assign(fixture.body.settings, settings);
    assert.throws(() => validateCommitEnvelope(fixture.body), error => error.code === 'invalid_commit');
  }
});

test('unsupported vocabulary, missing IDs, timeline gaps and non-dyadic harmony never cause substitutions, extension or rounding', () => {
  const cases = [
    [fixture => { fixture.body.settings.compositionProjectionHarmony.eventIds[0] = 'missing:id'; }, /missing/],
    [fixture => { fixture.body.settings.compositionProjectionHarmony.eventIds.shift(); }, /contiguously/],
    [fixture => { fixture.body.settings.compositionProjectionHarmony.eventIds.pop(); }, /whole Song exactly/]
  ];
  for (const [change, reason] of cases) {
    const fixture = input(undefined, 'all'), before = stableJson(fixture.composition); change(fixture);
    const result = compile(fixture);
    assert.equal(result.readiness.ready, false); assert.match(result.compositionProjection.reason, reason);
    assert.equal(result.request.options.abc, undefined); assert.equal(stableJson(fixture.composition), before);
  }
  for (const symbol of ['A5', 'Cmaj9', 'A7alt', 'N.C.', 'C" z32']) {
    const data = harmonicFixture(); data.units[0].harmony[0].symbol = symbol;
    const result = compile(input(data, 'all'));
    assert.equal(result.readiness.ready, false); assert.match(result.compositionProjection.reason, /outside the native chord vocabulary/);
  }
  const data = harmonicFixture(); data.units[0].harmony[0].durationBeats = beat(1, 3);
  data.units[0].harmony[1].startBeat = beat(1, 3); data.units[0].harmony[1].durationBeats = beat(47, 3);
  const result = compile(input(data, 'all'));
  assert.equal(result.readiness.ready, false); assert.match(result.compositionProjection.reason, /never rounded/);
});

test('preflight binds exact native chords into one idempotent normal Commit and stale selection cannot reuse approval', async () => {
  const fixture = input(undefined, 'all'), { dispatchCommitRoute } = await import('../src/commit-api.mjs');
  let saved, admissions = 0, notifications = 0;
  const runtime = { rendererUrl: 'https://renderer.example.invalid', rendererRevision: renderer.revision, rendererImageDigest: renderer.imageDigest, rendererModelId: renderer.modelId };
  const repository = { getSong: async () => ({ id, projectId: id }), getSongPlan: async () => fixture.plan,
    findSongCommitByIdempotencyKey: async () => saved?.commit || null,
    createSongCommit: async request => {
      admissions++; assert.equal(request.manifest.compilerVersion, 11);
      assert.equal(request.submittedAbcSha256, sha256Hex(request.input.request.options.abc));
      assert.equal(request.manifest.abcValidation.voices.Vocal.chordCount, 5);
      saved = { commit: { id, songId: id, generationId: id, manifest: request.manifest, manifestSha256: request.manifestSha256 }, generation: { status: 'queued' } }; return { reused: false };
    }, getSongCommit: async () => saved };
  const invoke = (path, body) => dispatchCommitRoute({ method: 'POST', pathname: path, body, idempotencyKey: body.idempotencyKey }, repository, async () => { notifications++; }, runtime);
  const preflight = await invoke(`/v1/songs/${id}/commits/preflight`, fixture.body);
  assert.equal(preflight.body.preflight.readiness.ready, true); assert.equal(admissions, 0); assert.equal(notifications, 0);
  const submitted = { ...fixture.body, manifestSha256: preflight.body.preflight.manifestSha256 };
  const stale = structuredClone(submitted); stale.settings.compositionProjectionHarmony = { mode: 'none', eventIds: [] };
  await assert.rejects(invoke(`/v1/songs/${id}/commits`, stale), error => error.code === 'commit_preflight_changed');
  assert.equal(admissions, 0); assert.equal(notifications, 0);
  assert.equal((await invoke(`/v1/songs/${id}/commits`, submitted)).status, 202);
  assert.equal((await invoke(`/v1/songs/${id}/commits`, submitted)).body.reused, true);
  assert.equal(admissions, 1); assert.equal(notifications, 2);
});

test('native linked-input path remains independent and is never silently rewritten by canonical harmony selection', () => {
  const source = input(), original = compile(source).request.options.abc;
  const linked = structuredClone(source);
  linked.body.settings.useCompositionProjection = false; delete linked.body.settings.compositionProjectionPartIds;
  linked.plan.currentRevision.document = { schemaVersion: 1, notes: 'Quiet acoustic instrumental.',
    sectionDefinitions: [{ id, name: 'Instrumental', kind: 'Verse', status: 'approved', lyricsState: 'unresolved', abc: { state: 'approved', assetId: id } }],
    sectionInstances: [{ id, sectionDefinitionId: id, order: 1, occurrence: 1 }] };
  const args = { song: { id, projectId: id }, plan: linked.plan, renderer, abcAssets: [{ assetId: id, sha256: sha256Hex(original), text: original }] };
  const result = compileSongCommit({ ...args, envelope: validateCommitEnvelope(linked.body) });
  assert.equal(result.readiness.ready, true, JSON.stringify(result.readiness.items));
  assert.equal(result.manifest.compilerVersion, 10); assert.equal(result.request.options.abc, original);
  linked.body.settings.useCompositionProjection = true;
  linked.body.settings.compositionProjectionHarmony = { mode: 'canonical', eventIds: ['verse-a:am'] };
  const blocked = compileSongCommit({ ...args, envelope: validateCommitEnvelope(linked.body) });
  assert.equal(blocked.readiness.ready, false);
  assert.ok(blocked.readiness.items.some(item => item.label === 'Native harmony source'));
});

test('official native parser verifies every whole-Song chord onset while both melodies and final silence remain unchanged', { skip: !process.env.YUE2_ABC_TOOLS }, () => {
  const path = process.env.YUE2_ABC_TOOLS;
  assert.equal(sha256Hex(readFileSync(path)), 'ea04b922dacebec7ad257a2f8d83bdb5dfecb7a23110c1a3121c5c41c313930e');
  const fixture = input(undefined, 'all'), withHarmony = compile(fixture), melodyOnly = compile(input());
  const dir = mkdtempSync(join(tmpdir(), 'native-song-harmony-'));
  try {
    const inspect = (name, text) => {
      const file = join(dir, name); writeFileSync(file, text);
      const child = spawnSync('python3', [path, 'inspect', file], { encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr); return JSON.parse(child.stdout);
    };
    const a = inspect('chords.abc', withHarmony.request.options.abc), b = inspect('melody.abc', melodyOnly.request.options.abc);
    assert.deepEqual(a.voices.Vocal.notes, b.voices.Vocal.notes); assert.deepEqual(a.voices.Ins.notes, b.voices.Ins.notes);
    assert.equal(a.duration_quarters, '38'); assert.equal(a.voices.Vocal.measures, 10);
    assert.deepEqual(a.voices.Vocal.chords, [['0', 'Am'], ['5/4', 'D7/F#'], ['16', 'Bbmaj7'], ['32', 'Fsus4'], ['35', 'C']]);
    assert.deepEqual(a.voices.Ins.chords, []);
    assert.equal(a.voices.Vocal.notes.at(-1).onset_quarters, '32'); assert.equal(a.voices.Vocal.notes.at(-1).duration_quarters, '3');
    assert.equal(validateNativeYue2Abc(withHarmony.request.options.abc).status, 'validated');
  } finally { rmSync(dir, { recursive: true }); }
});
