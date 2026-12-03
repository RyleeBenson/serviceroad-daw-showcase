import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSongPlan, validateSongPlanDocument } from '../src/song-plan.mjs';
import { stableJson, stableUuid } from '../src/domain.mjs';
import { buildSongRootDependencies, rebindSongRootDependencies, validateSongRootDependencies, songRootContentBindings, assertSongRootDependencyClosure } from '../src/song-root-dependencies.mjs';

const songScope = { kind: 'song', id: null };
const pin = (id, kind, scope = songScope, requires = []) => ({ id, kind, scope, state: 'pinned',
  identity: { id: `fixture.${id}`, version: '1', sha256: 'a'.repeat(64) }, requires, reason: null });
const basePins = () => [pin('compiler', 'timeline_compiler'), pin('export', 'export_policy'), pin('processing', 'processing_graph')];
const scoreDocument = () => ({ ...blankSongPlan(), composition: { schemaVersion: 3, durationBeats: { n: 4, d: 1 }, tempoMap: [{ atBeat: { n: 0, d: 1 }, bpm: 120 }], parts: [{ id: 'guitar' }, { id: 'bass' }] } });
const authorities = () => ['guitar', 'bass'].map(id => ({ target: { kind: 'part', id }, mode: 'score_authoritative', bounds: null }));
function rootDocument(document, args = {}) { return { ...document, rootDependencies: buildSongRootDependencies({ document, ...args }) }; }

test('root binding hashes saved dependencies independently from its own manifest', () => {
  const document = { ...blankSongPlan(), notes: 'Owner direction', production: { fixture: true }, sourceSelectionManifest: { schemaVersion: 1, selections: [] } };
  const original = songRootContentBindings(document), withRoot = rootDocument(document);
  assert.deepEqual(songRootContentBindings(withRoot), original);
  assert.deepEqual(songRootContentBindings({ ...withRoot, rootDependencies: { unrelated: true } }), original);
  for (const field of ['notes', 'composition', 'performance', 'arrangement', 'production', 'protections', 'sourceSelectionManifest', 'futureVersionedField']) {
    const changed = { ...withRoot, [field]: { changed: true } };
    assert.notDeepEqual(songRootContentBindings(changed), original);
    assert.throws(() => validateSongRootDependencies(withRoot.rootDependencies, changed), { code: 'song_root_dependencies_changed' });
  }
});

test('legacy Plan remains accepted; explicit complete-output admission rejects absent or unresolved root', () => {
  const legacy = blankSongPlan(); assert.deepEqual(validateSongPlanDocument(legacy), legacy);
  assert.throws(() => assertSongRootDependencyClosure(legacy, { completeOutput: true }), { code: 'song_root_dependencies_missing' });
  const draft = rootDocument(legacy);
  assert.deepEqual(draft.rootDependencies.dependencies.map(item => item.kind).sort(), ['export_policy', 'processing_graph', 'timeline_compiler']);
  assert.ok(draft.rootDependencies.dependencies.every(item => item.state === 'unresolved'));
  assert.throws(() => assertSongRootDependencyClosure(draft, { completeOutput: true }), error => error.code === 'song_root_dependencies_unresolved' && error.details.unresolved.length === 3);
});

test('partial output closes its explicit dependency subset while unrelated instrument remains unresolved', () => {
  const document = scoreDocument(), args = { authorities: authorities(), dependencies: [...basePins(),
    pin('guitar_samples', 'sample', { kind: 'part', id: 'guitar' }),
    pin('guitar_performer', 'instrument', { kind: 'part', id: 'guitar' }, ['guitar_samples', 'compiler', 'processing'])] };
  const draft = rootDocument(document, args);
  const closure = assertSongRootDependencyClosure(draft, { dependencyIds: ['guitar_performer', 'required:authority:part:guitar'] });
  assert.equal(closure.scope, 'declared_partial'); assert.equal(closure.runtimeQualification, 'not_established');
  assert.deepEqual(closure.dependencyIds, ['compiler', 'guitar_performer', 'guitar_samples', 'processing', 'required:authority:part:guitar']);
  assert.throws(() => assertSongRootDependencyClosure(draft, { completeOutput: true }), error => error.details.unresolved.some(item => item.id === 'required:performer:bass'));
  assert.throws(() => assertSongRootDependencyClosure(draft), /partial output/);
  assert.throws(() => assertSongRootDependencyClosure(draft, { dependencyIds: ['unknown'] }), /unknown dependency/);
});

test('explicit pinned complete dependency closure survives JSON reopen without claiming runtime or artistic acceptance', () => {
  const document = scoreDocument();
  const complete = rootDocument(document, { authorities: authorities(), dependencies: [...basePins(),
    pin('guitar_model', 'model', { kind: 'part', id: 'guitar' }), pin('bass_model', 'model', { kind: 'part', id: 'bass' })] });
  const expected = assertSongRootDependencyClosure(complete, { completeOutput: true });
  const reopened = JSON.parse(stableJson(complete));
  assert.deepEqual(assertSongRootDependencyClosure(reopened, { completeOutput: true }), expected);
  assert.equal(expected.runtimeQualification, 'not_established');
  assert.equal(Object.hasOwn(expected, 'ownerAccepted'), false);
});

test('missing authorities remain explicit draft dependencies and cannot be stripped or relabeled as resolved', () => {
  const document = scoreDocument(), draft = rootDocument(document, { dependencies: [...basePins(), pin('model', 'model')] });
  assert.equal(draft.rootDependencies.dependencies.filter(item => item.kind === 'authority' && item.state === 'unresolved').length, 2);
  for (const edit of [
    root => { root.dependencies = root.dependencies.filter(item => item.kind !== 'authority'); },
    root => { const item = root.dependencies.find(item => item.kind === 'authority'); Object.assign(item, { state: 'pinned', identity: { id: 'fake', version: '1', sha256: 'a'.repeat(64) }, reason: null }); }
  ]) {
    const invalid = structuredClone(draft.rootDependencies); edit(invalid);
    assert.throws(() => validateSongRootDependencies(invalid, document), { code: 'song_root_dependencies_changed' });
  }
});

test('dependency graph rejects cycles, absent edges, foreign targets, unversioned identity and reserved slots', () => {
  const document = scoreDocument();
  for (const dependencies of [
    [pin('a', 'model', songScope, ['b']), pin('b', 'sample', songScope, ['a'])],
    [pin('a', 'model', songScope, ['missing'])],
    [pin('a', 'instrument', { kind: 'part', id: 'not-this-song' })],
    [{ ...pin('a', 'model'), identity: { id: 'moving-latest', version: 'latest' } }],
    [pin('required:compiler', 'timeline_compiler')],
    [pin('a', 'model'), pin('a', 'model')]
  ]) assert.throws(() => buildSongRootDependencies({ document, dependencies }), { code: 'invalid_song_root_dependencies' });
});

test('hybrid authority requires exact explicit bounds and foreign or duplicate targets reject', () => {
  const document = scoreDocument(), guitar = authorities()[0];
  for (const value of [
    [{ ...guitar, mode: 'hybrid' }],
    [{ ...guitar, bounds: { startFrame: 100, endFrame: 99, sampleRateHz: 48000 } }],
    [guitar, guitar],
    [{ ...guitar, target: { kind: 'part', id: 'foreign' } }],
    [{ ...guitar, silentlyReplaceRecording: true }]
  ]) assert.throws(() => buildSongRootDependencies({ document, authorities: value }), { code: 'invalid_song_root_dependencies' });
  const bounded = { ...guitar, mode: 'hybrid', bounds: { startFrame: 0, endFrame: 48000, sampleRateHz: 48000 } };
  assert.deepEqual(buildSongRootDependencies({ document, authorities: [bounded] }).authorities, [bounded]);
});

test('recorded clips pin selected immutable recording and retain unresolved source declaration until supplied', () => {
  const clipId = stableUuid('root-clip'), assetId = stableUuid('root-asset');
  const document = { ...blankSongPlan(), arrangement: { clips: [{ id: clipId, source: { assetId, sha256: 'b'.repeat(64) } }] } };
  const authority = { target: { kind: 'clip', id: clipId }, mode: 'audio_authoritative', bounds: null };
  const draft = rootDocument(document, { authorities: [authority], dependencies: basePins() });
  const recording = draft.rootDependencies.dependencies.find(item => item.kind === 'recording');
  assert.equal(recording.identity.id, assetId); assert.equal(recording.identity.sha256, 'b'.repeat(64));
  assert.throws(() => assertSongRootDependencyClosure(draft, { completeOutput: true }), error => error.details.unresolved.some(item => item.kind === 'source_manifest'));
  assert.throws(() => buildSongRootDependencies({ document, authorities: [{ ...authority, mode: 'score_authoritative' }] }), /cannot be silently replaced/);
});

test('authority and manifest schema reject unknown fields and excessive sizes', () => {
  const document = blankSongPlan(), valid = buildSongRootDependencies({ document });
  assert.throws(() => validateSongRootDependencies({ ...valid, fullyAccepted: true }, document), /unknown or invalid/);
  assert.throws(() => validateSongRootDependencies({ ...valid, schemaVersion: 2 }, document), /Unsupported/);
  assert.throws(() => buildSongRootDependencies({ document, dependencies: [{ ...pin('x', 'model'), state: 'unresolved', identity: null, reason: '' }] }), /bounded plain text/);
});

test('audio authority without exact part-to-recording linkage cannot close complete output', () => {
  const document = scoreDocument();
  const draft = rootDocument(document, { authorities: authorities().map(item => ({ ...item, mode: 'audio_authoritative' })), dependencies: basePins() });
  assert.throws(() => assertSongRootDependencyClosure(draft, { completeOutput: true }), error => error.details.unresolved.every(item => item.id.startsWith('required:recording_authority:')));
});

test('global model labels cannot fulfill every part and actual performer assets are pinned independently', () => {
  const document = scoreDocument();
  document.performance = { schemaVersion: 1, sampleRateHz: 48000, partBindings: [{ partId: 'guitar', profileId: 'guitar.clean.v1',
    profileSha256: 'b'.repeat(64), sampleManifestSha256: 'c'.repeat(64), engineId: 'fixture', engineVersion: '1', parameters: {} }] };
  const draft = rootDocument(document, { authorities: authorities(), dependencies: [...basePins(), pin('generic_model', 'model')] });
  assert.throws(() => assertSongRootDependencyClosure(draft, { completeOutput: true }), error => error.details.unresolved.some(item => item.id === 'required:performer:guitar'));
  assert.equal(draft.rootDependencies.dependencies.find(item => item.id === 'required:profile:guitar').identity.sha256, 'b'.repeat(64));
  assert.equal(draft.rootDependencies.dependencies.find(item => item.id === 'required:samples:guitar').identity.sha256, 'c'.repeat(64));
});

test('authority bounds cannot extend outside exact target timeline and generated dependency edges remain checked', () => {
  const document = scoreDocument();
  assert.throws(() => buildSongRootDependencies({ document, authorities: [{ ...authorities()[0], mode: 'hybrid', bounds: { startFrame: 0, endFrame: 96001, sampleRateHz: 48000 } }] }), /within the selected/);
  const declared = pin('guitar_model', 'model', { kind: 'part', id: 'guitar' }, ['required:authority:part:guitar']);
  const draft = rootDocument(document, { authorities: authorities(), dependencies: [declared] });
  assert.deepEqual(assertSongRootDependencyClosure(draft, { dependencyIds: ['guitar_model'] }).dependencyIds, ['guitar_model', 'required:authority:part:guitar']);
  assert.throws(() => buildSongRootDependencies({ document, dependencies: [{ ...declared, requires: ['required:invented'] }] }), /must resolve/);
});

test('explicit edit rebinding preserves trusted runtime identities while ignoring a forged submitted root', () => {
  const before = rootDocument(scoreDocument(), { authorities: authorities(), dependencies: [...basePins(),
    pin('guitar', 'instrument', { kind: 'part', id: 'guitar' }), pin('bass', 'instrument', { kind: 'part', id: 'bass' })] });
  const edited = structuredClone(before); edited.notes = 'New owner direction'; edited.rootDependencies.dependencies = [];
  edited.rootDependencies = rebindSongRootDependencies(before, edited);
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'guitar').state, 'pinned');
  assert.equal(assertSongRootDependencyClosure(edited, { completeOutput: true }).runtimeQualification, 'not_established');
  assert.notDeepEqual(edited.rootDependencies.contentBindings, before.rootDependencies.contentBindings);
  assert.equal(rebindSongRootDependencies(blankSongPlan(), blankSongPlan()), undefined);
});

test('rebinding invalidates changed assignment and processing pins but preserves unrelated part identity', () => {
  const document = scoreDocument();
  document.performance = { partBindings: [{ partId: 'guitar', profileId: 'guitar.a', profileSha256: 'a'.repeat(64), sampleManifestSha256: 'b'.repeat(64), engineId: 'fixture', engineVersion: '1' }] };
  const before = rootDocument(document, { authorities: authorities(), dependencies: [...basePins(),
    pin('guitar', 'instrument', { kind: 'part', id: 'guitar' }), pin('bass', 'instrument', { kind: 'part', id: 'bass' })] });
  const edited = structuredClone(before); edited.performance.partBindings[0].profileSha256 = 'c'.repeat(64); edited.arrangement = { clips: [], tracks: [] };
  edited.rootDependencies = rebindSongRootDependencies(before, edited);
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'guitar').state, 'unresolved');
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'processing').state, 'unresolved');
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'bass').state, 'pinned');
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'required:profile:guitar').identity.sha256, 'c'.repeat(64));
});

test('removed target invalidates dependent declarations and refreshes bounded authority without losing retained work', () => {
  const before = rootDocument(scoreDocument(), { authorities: authorities(), dependencies: [
    ...basePins(), pin('guitar', 'instrument', { kind: 'part', id: 'guitar' }), pin('bass', 'instrument', { kind: 'part', id: 'bass' }),
    pin('bus', 'effect', songScope, ['bass'])] });
  const edited = structuredClone(before); edited.composition.parts = [{ id: 'guitar' }];
  edited.rootDependencies = rebindSongRootDependencies(before, edited);
  assert.equal(edited.rootDependencies.dependencies.some(item => item.id === 'bass'), false);
  assert.equal(edited.rootDependencies.dependencies.find(item => item.id === 'bus').state, 'unresolved');
  assert.deepEqual(edited.rootDependencies.dependencies.find(item => item.id === 'bus').requires, []);
  assert.equal(edited.rootDependencies.authorities.length, 1);
});
