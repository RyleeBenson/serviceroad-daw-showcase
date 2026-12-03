import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { nativeSongFixture } from './fixtures/native-song-commit-fixture.mjs';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { renderNativeSongAbc, NATIVE_SONG_ABC_VERSION } from '../src/composition-native-song-abc.mjs';
import { compileCompositionProjection } from '../src/composition-projection.mjs';
import { compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { NATIVE_SONG_STYLE_POLICY, FULL_SCORE_STYLE_POLICY, stylePolicyLimit } from '../src/request-style-policy.mjs';

const id = '295f266f-9921-4dd6-a294-9d5d49b65fd5';
const options = { selected: true, cot: 'full', selectedPartIds: ['guitar', 'vocal'] };
const renderer = { configured: true, modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}` };
const runtime = { rendererUrl: 'https://renderer.example.invalid', rendererRevision: renderer.revision, rendererImageDigest: renderer.imageDigest, rendererModelId: renderer.modelId };
function input() {
  const data = nativeSongFixture(), composition = assembleCompositionV3(data);
  const body = { planRevisionId: id, commitId: id, clientGenerationId: id, idempotencyKey: 'native-song-regression', createdAt: '2026-10-05T00:00:00Z',
    settings: { seed: 1, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0, semantic_max_tokens: 2048,
      unresolvedAsInstrumental: true, useCompositionProjection: true, compositionProjectionMode: 'selected_parts', compositionProjectionPartIds: ['guitar', 'vocal'] } };
  const plan = { songPlanId: id, currentRevision: { id, revisionNumber: 1, document: { ...data.planDocument, composition } } };
  return { data, composition, body, plan };
}
function compile(fixture = input()) {
  return compileSongCommit({ song: { id, projectId: id }, plan: fixture.plan, envelope: validateCommitEnvelope(fixture.body), renderer });
}

test('native selected-part projection covers ten bars, both melodies, repeated sections, changed meter and the authored final silence', () => {
  const { composition } = input(), before = stableJson(composition);
  const result = compileCompositionProjection(composition, id, options), { report, candidateAbc } = result;
  assert.equal(report.status, 'ready', report.reason);
  assert.equal(report.version, NATIVE_SONG_ABC_VERSION);
  assert.equal(report.barCount, 10);
  assert.equal(stableJson(composition), before);
  assert.deepEqual(result, compileCompositionProjection(composition, id, { ...options, selectedPartIds: ['vocal', 'guitar'] }));
  assert.match(candidateAbc, /^X:1\nT:\nM:4\/4\nL:1\/32\nQ:1\/4=120\n/);
  assert.equal((candidateAbc.match(/^V: Vocal$/gm) || []).length, 10);
  assert.equal((candidateAbc.match(/^V: Ins$/gm) || []).length, 10);
  assert.equal((candidateAbc.match(/^M:3\/4$/gm) || []).length, 2);
  assert.match(candidateAbc, /% Verse \(verse-a\)/); assert.match(candidateAbc, /% Verse \(verse-return\)/);
  assert.doesNotMatch(candidateAbc, /V:P|V:F|\[Q:|\[M:|%%MIDI|\|\]/);
  assert.ok(candidateAbc.endsWith('V: Vocal\nz24 |\nV: Ins\nz24 |\n'));
  for (const event of composition.events.filter(event => ['guitar', 'vocal'].includes(event.partId))) {
    const segments = report.eventLineage.filter(segment => segment.sourceEventId === event.id);
    assert.deepEqual(segments[0].startBeat, event.startBeat);
    assert.equal(segments.reduce((n, segment) => n + segment.durationBeats.n / segment.durationBeats.d, 0), event.durationBeats.n / event.durationBeats.d);
  }
  assert.equal(report.eventLineage.filter(segment => segment.trackId === 'Vocal').reduce((n, segment) => n + segment.durationBeats.n / segment.durationBeats.d, 0), 38);
  assert.deepEqual(report.nativeAssignments, [{ partId: 'guitar', nativeVoice: 'Ins' }, { partId: 'vocal', nativeVoice: 'Vocal' }]);
  assert.deepEqual(report.timeline.ending, composition.ending);
});

test('single-header tempo and omitted harmony are explicit advisory losses, distinct from the full Song timing and duration', () => {
  const fixture = input(), result = compile(fixture), report = result.compositionProjection;
  assert.equal(result.readiness.ready, true, JSON.stringify(result.readiness.items));
  assert.equal(result.manifest.compilerVersion, 10);
  assert.equal(result.requestStylePolicy, NATIVE_SONG_STYLE_POLICY);
  assert.deepEqual(result.manifest.planSnapshot.composition, fixture.composition);
  assert.deepEqual(report.nativeCompatibility.tempo.omittedChanges, fixture.composition.tempoMap.slice(1));
  assert.deepEqual(report.nativeCompatibility.tempo.canonicalDurationSeconds, { n: 65, d: 3 });
  assert.deepEqual(report.nativeCompatibility.tempo.nativeNominalDurationSeconds, { n: 19, d: 1 });
  assert.equal(report.nativeCompatibility.exactScoreEnforcement, false);
  assert.equal(report.nativeCompatibility.generatedAudioChecked, false);
  assert.deepEqual(report.nativeCompatibility.harmony.omittedEventIds, fixture.composition.harmony.map(harmony => harmony.id));
  assert.match(result.request.options.style, /16\/1=90 BPM; 32\/1=120 BPM/);
  assert.match(result.request.options.style, /keep the final three beats silent/);
  assert.ok(report.dropped.some(text => /90 BPM is advisory text only/.test(text)));
  assert.equal(result.manifest.submittedAbcSha256, sha256Hex(result.request.options.abc));
});

test('instrumental-only selection leaves Vocal silent throughout the same full timeline', () => {
  const { composition } = input(), result = renderNativeSongAbc(composition, ['guitar']);
  assert.equal(result.lineage.filter(segment => segment.trackId === 'Vocal').every(segment => segment.padding), true);
  assert.equal(result.lineage.filter(segment => segment.trackId === 'Ins' && !segment.padding).length > 0, true);
  assert.equal(result.nativeCompatibility.sectionComments.length, 3);
});

test('tempo-map loss cannot hide a native nominal duration longer than the output allowance', () => {
  const fixture = input(), data = nativeSongFixture();
  data.planDocument.musicalPlan.tempoMap = [{ atBeat: { n: 0, d: 1 }, bpm: 90 }, { atBeat: { n: 16, d: 1 }, bpm: 180 }, { atBeat: { n: 32, d: 1 }, bpm: 90 }];
  data.planDocument.musicalPlan.durationSeconds = 20;
  data.planSha256 = sha256Hex(stableJson(data.planDocument)); for (const unit of data.units) unit.planSha256 = data.planSha256;
  fixture.plan.currentRevision.document = { ...data.planDocument, composition: assembleCompositionV3(data) };
  fixture.body.settings.semantic_max_tokens = 600;
  const result = compile(fixture);
  assert.equal(result.manifest.rendererCapabilities.outputBudget.targetDurationSeconds, 20);
  assert.equal(result.manifest.rendererCapabilities.outputBudget.nominalAllowanceCoversTarget, true);
  assert.equal(result.manifest.rendererCapabilities.nativeConditioningOutputBudget.requiredSemanticTokensForTarget, 634);
  assert.equal(result.readiness.ready, false);
  assert.ok(result.readiness.items.some(item => item.label === 'Native conditioning duration exceeds semantic output allowance'));
  fixture.body.settings.semantic_max_tokens = 634;
  assert.equal(compile(fixture).readiness.ready, true);
});

test('unsupported chords, exact thirds, percussion, ambiguous native roles and incomplete bars fail without truncation', () => {
  const data = rationalFixture();
  let composition = assembleCompositionV3(data), original = stableJson(composition);
  assert.throws(() => renderNativeSongAbc(composition, ['guitar']), /chords are never flattened/);
  assert.equal(stableJson(composition), original);
  const final = data.units[1].events.find(event => event.kind === 'chord'); delete final.pitchesMidi; final.kind = 'note'; final.midi = 48;
  composition = assembleCompositionV3(data);
  assert.throws(() => renderNativeSongAbc(composition, ['guitar']), /never rounded/);
  assert.throws(() => renderNativeSongAbc(composition, ['drums']), /percussion/);
  assert.throws(() => renderNativeSongAbc(composition, ['missing']), /missing/);
  const sameRole = nativeSongFixture(); sameRole.planDocument.musicalPlan.parts.find(part => part.id === 'vocal').kind = 'pitched';
  sameRole.planSha256 = sha256Hex(stableJson(sameRole.planDocument));
  for (const unit of sameRole.units) { unit.planSha256 = sameRole.planSha256; unit.voices.find(voice => voice.partId === 'vocal').kind = 'pitched'; }
  assert.throws(() => renderNativeSongAbc(assembleCompositionV3(sameRole), ['guitar', 'vocal']), /both map to Ins/);
  const partial = nativeSongFixture(); partial.planDocument.musicalPlan.meterMap[1].numerator = 4;
  partial.planSha256 = sha256Hex(stableJson(partial.planDocument)); for (const unit of partial.units) unit.planSha256 = partial.planSha256;
  assert.throws(() => renderNativeSongAbc(assembleCompositionV3(partial), ['vocal']), /no partial bar is padded or cropped/);
});

test('fresh incompatible full-score Commit is blocked before persistence or renderer wake; complete export remains available', async () => {
  const fixture = input(); fixture.body.settings.compositionProjectionMode = 'complete_score_experimental';
  fixture.body.settings.compositionProjectionPartIds = fixture.composition.parts.map(part => part.id);
  const result = compile(fixture);
  assert.equal(result.readiness.ready, false);
  assert.equal(result.request.options.abc, undefined);
  assert.equal(result.compositionProjection.nativeCompatibility.supported, false);
  const exported = compileCompositionProjection(fixture.composition, id, { ...options, mode: 'complete_score_experimental', selectedPartIds: fixture.body.settings.compositionProjectionPartIds });
  assert.ok(exported.candidateAbc); assert.equal(exported.report.candidateAbcSha256, sha256Hex(exported.candidateAbc));
  const { dispatchCommitRoute } = await import('../src/commit-api.mjs');
  const repository = { getSong: async () => ({ id, projectId: id }), getSongPlan: async () => fixture.plan,
    findSongCommitByIdempotencyKey: async () => null, createSongCommit: async () => assert.fail('must not persist an incompatible native request') };
  await assert.rejects(dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${id}/commits`, body: { ...fixture.body, manifestSha256: result.manifestSha256 }, idempotencyKey: fixture.body.idempotencyKey }, repository,
    async () => assert.fail('must not wake the renderer'), runtime), error => error.code === 'commit_blocked');
});

test('historical accepted Commit recovery returns its exact saved compiler, notation and hash without re-projection', async () => {
  const fixture = input(), { dispatchCommitRoute } = await import('../src/commit-api.mjs');
  const manifest = { compilerVersion: 9, requestStylePolicy: FULL_SCORE_STYLE_POLICY,
    compiledRequest: { options: { abc: 'X:1\nT:Historical\nV:F1\n=C4|\n' } } };
  const manifestSha256 = sha256Hex(stableJson(manifest));
  const saved = { commit: { id, songId: id, generationId: id, manifest, manifestSha256 }, generation: { status: 'succeeded' } };
  const before = stableJson(saved);
  const repository = { findSongCommitByIdempotencyKey: async () => saved.commit, getSongCommit: async () => saved,
    getSongPlan: async () => assert.fail('recovery must not compile the current Plan') };
  const response = await dispatchCommitRoute({ method: 'POST', pathname: `/v1/songs/${id}/commits`, body: { ...fixture.body, manifestSha256 }, idempotencyKey: fixture.body.idempotencyKey }, repository,
    async () => assert.fail('completed recovery must not enqueue'), runtime);
  assert.equal(response.body.reused, true); assert.equal(stableJson(saved), before);
  assert.equal(response.body.commit.manifest.compilerVersion, 9);
  assert.equal(stylePolicyLimit(FULL_SCORE_STYLE_POLICY), 16000);
});

test('pinned official Python oracle confirms both full-song melodies, merged attacks, meters and final silence', { skip: !process.env.YUE2_ABC_TOOLS }, () => {
  const path = process.env.YUE2_ABC_TOOLS;
  assert.equal(sha256Hex(readFileSync(path)), 'ea04b922dacebec7ad257a2f8d83bdb5dfecb7a23110c1a3121c5c41c313930e');
  const { composition } = input(), result = renderNativeSongAbc(composition, ['vocal', 'guitar']);
  const dir = mkdtempSync(join(tmpdir(), 'native-song-'));
  try {
    const file = join(dir, 'full-song.abc'); writeFileSync(file, result.text);
    const executed = spawnSync('python3', [path, 'inspect', file], { encoding: 'utf8' });
    assert.equal(executed.status, 0, executed.stderr);
    const parsed = JSON.parse(executed.stdout);
    assert.equal(parsed.duration_quarters, '38'); assert.equal(parsed.nominal_duration_seconds, 19);
    assert.equal(parsed.voices.Vocal.measures, 10); assert.equal(parsed.voices.Ins.measures, 10);
    assert.deepEqual(parsed.voices.Ins.notes, [{ onset_quarters: '0', midi_pitch: 48, duration_quarters: '6' }, { onset_quarters: '16', midi_pitch: 48, duration_quarters: '6' }, { onset_quarters: '32', midi_pitch: 48, duration_quarters: '3' }]);
    assert.deepEqual(parsed.voices.Vocal.notes, [{ onset_quarters: '0', midi_pitch: 69, duration_quarters: '1' }, { onset_quarters: '16', midi_pitch: 69, duration_quarters: '1' }, { onset_quarters: '32', midi_pitch: 69, duration_quarters: '3' }]);
    assert.deepEqual(parsed.voices.Vocal.chords, []); assert.deepEqual(parsed.voices.Ins.chords, []);
  } finally { rmSync(dir, { recursive: true }); }
});
