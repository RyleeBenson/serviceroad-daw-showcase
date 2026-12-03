// Offline fixtures and real local FFmpeg only. No SQL, Blob, provider or hosted runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { fullScoreFixture } from './fixtures/full-score-fixture.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { bridgeConnectedSongToComposition } from '../src/connected-song-composition-bridge.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { compileSongEffectiveSchedule } from '../src/song-effective-schedule.mjs';
import { createSongExportService, loadSongExportSnapshot, dispatchSongExportRoute } from '../src/song-export-api.mjs';
import { openSongExportBundle, exportHash, inspectMidiArtifact, inspectPcm16WavArtifact, validateSongExportRequest } from '../src/song-export.mjs';
import { compileSongAudioExports } from '../src/song-export-audio.mjs';
import { proxyControl } from '../../../apps/web/functions/control/[[path]].js';
import { verifySongExportResponse } from '../../../apps/web/src/lib/workspace/song-export.js';

const id = name => stableUuid(`song-export-test:${name}`);
function wav(amplitude, frames = 2400, rate = 48000) {
  const bytes = Buffer.alloc(44 + frames * 4);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8); bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22); bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 4, 28); bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(frames * 4, 40);
  for (let frame = 0; frame < frames; frame++) { bytes.writeInt16LE(amplitude, 44 + frame * 4); bytes.writeInt16LE(-amplitude, 46 + frame * 4); }
  return bytes;
}
function fixture() {
  const originals = [wav(1000), wav(2000)];
  const assets = originals.map((bytes, index) => ({ id: id(`asset${index}`), sha256: sha256Hex(bytes), byteCount: bytes.length, contentType: 'audio/wav', sampleRateHz: 48000, channels: 2, blobName: `fixture${index}` }));
  const tracks = assets.map((_, index) => ({ id: id(`track${index}`), name: `Track ${index}`, kind: index ? 'estimated_stem' : 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: index ? 0.5 : 0, locks: [] }));
  const arrangement = { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 120 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' }, tracks,
    clips: assets.map((asset, index) => ({ id: id(`clip${index}`), trackId: tracks[index].id, source: { assetId: asset.id, sha256: asset.sha256, sampleRateHz: 48000, startSample: 0, endSample: 2400 }, timelineStartFrame: index * 1200, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] })) };
  const snapshot = { songId: id('song'), revision: { id: id('revision'), parentRevisionId: null, revisionNumber: 4, document: { schemaVersion: 2, sectionDefinitions: [], sectionInstances: [], notes: '', composition: fullScoreFixture(), arrangement } }, references: [], assets,
    sources: assets.map(({ blobName, ...asset }) => asset) };
  for (const event of snapshot.revision.document.composition.events) if (event.kind === 'percussion') event.hitMidi = 36;
  const service = createSongExportService({ load: async () => structuredClone(snapshot), download: async name => ({ readableStreamBody: Readable.from([originals[Number(name.at(-1))]]) }) });
  return { snapshot, originals, service, request: families => ({ songId: snapshot.songId, body: { revisionId: snapshot.revision.id, families } }) };
}
function open(result) {
  assert.equal(result.headers['content-length'], String(result.body.length));
  return openSongExportBundle(result.body, { expectedSha256: result.headers['x-content-sha256'] });
}
function decode(bytes) {
  const result = spawnSync(process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'], { input: bytes, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr.toString()); return result.stdout;
}
function resign(value) { value.manifestSha256 = exportHash(value.manifest); return Buffer.from(stableJson(value)); }

test('pinned project, actual MIDI and complete-score ABC survive exact artifact readback', async () => {
  const { snapshot, service, request } = fixture(), before = structuredClone(snapshot);
  const result = await service(request(['project', 'midi', 'score'])), saved = open(result);
  assert.deepEqual(saved.document, snapshot.revision.document); assert.deepEqual(snapshot, before);
  assert.equal(saved.applied, false); assert.equal(saved.manifest.portability.complete, false);
  assert.equal(saved.manifest.portability.historyScope, 'selected_revision_only');
  const midi = saved.files.get('composition.mid'); assert.deepEqual(inspectMidiArtifact(midi), saved.manifest.files.find(file => file.role === 'midi').metadata.header);
  const abc = saved.files.get('composition.abc').toString();
  assert.match(abc, /^X:1\nT:/); assert.match(abc, /V:F1 /); assert.match(abc, /Q:1\/4=120/);
  const lineage = saved.manifest.files.find(file => file.role === 'score').metadata.lineage;
  assert.equal(new Set(lineage.map(entry => entry.sourceEventId).filter(Boolean)).size, snapshot.revision.document.composition.events.length);
  assert.equal(saved.manifest.dependencies.length, 2); assert.ok(saved.manifest.dependencies.every(dep => dep.bundled === false));
});

test('SQL UUID casing preserves the selected Song and revision through server and browser readback', async () => {
  const { snapshot, service, request } = fixture();
  snapshot.songId = snapshot.songId.toUpperCase(); snapshot.revision.id = snapshot.revision.id.toUpperCase();
  const result = await service(request(['project'])), saved = open(result);
  assert.equal(saved.manifest.binding.songId, snapshot.songId.toLowerCase());
  assert.equal(saved.manifest.binding.revisionId, snapshot.revision.id.toLowerCase());
  const response = new Response(result.body, { headers: { ...result.headers, 'x-plan-revision-id': snapshot.revision.id } });
  const checked = await verifySongExportResponse(response, { songId: snapshot.songId, revisionId: snapshot.revision.id });
  assert.equal(checked.files.length, 1);
  assert.deepEqual(saved.document, snapshot.revision.document);
});

test('saved audio exports retain the full root while unrelated legacy or unsupported score timing remains unrendered', () => {
  const legacy = connectedSongFixture(), { definitions, instances } = planSectionsFromDraft(legacy.document.conversationDraft);
  legacy.document.sectionDefinitions = definitions; legacy.document.sectionInstances = instances;
  const connectedSong = compileConnectedSong(legacy.song, { draft: legacy.document.conversationDraft, availableIdeas: legacy.availableIdeas });
  legacy.document.conversationDraft.connectedSong = connectedSong;
  const oldDocument = { ...legacy.document, schemaVersion: 2, composition: bridgeConnectedSongToComposition({ document: legacy.document, planRevisionId: id('legacy'), connectedSong }) };
  const grooveDocument = { schemaVersion: 2, sectionDefinitions: [], sectionInstances: [], notes: '', composition: assembleCompositionV3(rationalFixture()) };
  grooveDocument.composition.grooveMap.push({ ...structuredClone(grooveDocument.composition.grooveMap[0]), atBeat: { n: 1, d: 2 }, longShortRatio: { n: 1, d: 1 } });
  for (const document of [oldDocument, grooveDocument]) {
    const { snapshot, request } = fixture(); document.arrangement = snapshot.revision.document.arrangement; snapshot.revision.document = document;
    validateSongPlanDocument(document);
    assert.throws(() => compileSongEffectiveSchedule({ songId: snapshot.songId, revision: snapshot.revision }));
    const schedule = compileSongEffectiveSchedule({ songId: snapshot.songId, revision: snapshot.revision, scope: 'arrangement_only' });
    assert.equal(schedule.root.documentSha256, exportHash(document)); assert.deepEqual(schedule.events, []);
    const compiled = compileSongAudioExports(snapshot, validateSongExportRequest(request(['master', 'stems']).body));
    assert.equal(compiled.graph.scheduleSha256, schedule.scheduleSha256); assert.equal(compiled.nodes.length, 3);
  }
});

test('local FFmpeg master and every aligned post-fader track share exact origin/range, preserve labels and measured balance', async () => {
  const { snapshot, originals, service, request } = fixture(), originalHashes = originals.map(sha256Hex);
  // SQL/document UUID casing may differ; preserve all audible tracks and exact source bytes.
  snapshot.revision.document.arrangement.tracks[0].id = snapshot.revision.document.arrangement.tracks[0].id.toUpperCase();
  snapshot.revision.document.arrangement.clips[1].trackId = snapshot.revision.document.arrangement.clips[1].trackId.toUpperCase();
  snapshot.revision.document.arrangement.clips[0].source.sha256 = snapshot.revision.document.arrangement.clips[0].source.sha256.toUpperCase();
  snapshot.assets[1].sha256 = snapshot.assets[1].sha256.toUpperCase();
  const result = await service(request(['master', 'stems'])), saved = open(result);
  const audio = saved.manifest.files.filter(file => file.contentType === 'audio/wav');
  assert.equal(audio.length, 3); assert.equal(saved.manifest.graph.endFrame, 3600);
  assert.deepEqual(saved.manifest.graph.omittedTracks, []);
  for (const file of audio) { assert.equal(file.metadata.startFrame, 0); assert.equal(file.metadata.endFrame, 3600); assert.equal(decode(saved.files.get(file.path)).length, 3600 * 4); }
  const master = decode(saved.files.get('arrangement-master.wav')), left = decode(saved.files.get('track-01.wav')), right = decode(saved.files.get('track-02.wav'));
  for (let offset = 0; offset < master.length; offset += 2) assert.ok(Math.abs(master.readInt16LE(offset) - left.readInt16LE(offset) - right.readInt16LE(offset)) <= 2);
  assert.equal(master.readInt16LE(1500 * 4), 2000); assert.equal(master.readInt16LE(1500 * 4 + 2), -3000);
  assert.equal(audio.find(file => file.path === 'track-02.wav').metadata.track.kind, 'estimated_stem');
  assert.equal(saved.manifest.graph.policies.stemReconstructsMasterExactly, false);
  const partial = JSON.parse(result.body); partial.files.pop(); partial.manifest.files.pop();
  assert.throws(() => openSongExportBundle(resign(partial)), /incomplete/);
  const range = request(['master', 'stems']); range.body.range = { startFrame: 300, endFrame: 1200, sampleRateHz: 24000 };
  const cropped = open(await service(range));
  assert.equal(cropped.manifest.graph.startFrame, 600); assert.equal(cropped.manifest.graph.endFrame, 2400);
  for (const file of audio) assert.deepEqual(decode(cropped.files.get(file.path)), decode(saved.files.get(file.path)).subarray(600 * 4, 2400 * 4));
  assert.deepEqual(originals.map(sha256Hex), originalHashes); assert.equal(snapshot.revision.document.arrangement.clips.length, 2);
});

test('readback rejects byte/hash/path/root corruption, fabricated portability and incomplete MIDI', async () => {
  const { service, request } = fixture(), result = await service(request(['project', 'midi']));
  assert.throws(() => openSongExportBundle(result.body, { expectedSha256: '0'.repeat(64) }), /digest/);
  for (const mutate of [
    value => { value.files[0].base64 += 'AA=='; },
    value => { value.files[0].path = '../project.json'; value.manifest.files[0].path = '../project.json'; },
    value => { value.manifest.binding.documentSha256 = '0'.repeat(64); },
    value => { value.manifest.portability.complete = true; },
    value => { value.files[1].base64 = value.files[1].base64.slice(0, -4); }
  ]) { const value = JSON.parse(result.body); mutate(value); assert.throws(() => openSongExportBundle(resign(value))); }
  assert.throws(() => inspectMidiArtifact(Buffer.from('MThd')));
  assert.throws(() => inspectPcm16WavArtifact(wav(1).subarray(0, -1)));
});

test('same-revision document/source drift and cancellation prevent delivery after work', async () => {
  for (const change of [snapshot => { snapshot.revision.document.notes = 'changed'; }, snapshot => { snapshot.sources[0].sha256 = '0'.repeat(64); }]) {
    const { snapshot, request } = fixture(); let reads = 0;
    const service = createSongExportService({ load: async () => { const copy = structuredClone(snapshot); if (++reads > 1) change(copy); return copy; } });
    await assert.rejects(service(request(['project'])), { code: 'song_export_stale' });
  }
  const { service, request } = fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(service({ ...request(['project']), signal: controller.signal }), { name: 'AbortError' });
});

test('changed source bytes, unsupported processing and missing output reject the entire requested export', async () => {
  const { snapshot, request } = fixture();
  const badSource = createSongExportService({ load: async () => snapshot, download: async () => ({ readableStreamBody: Readable.from([Buffer.from('wrong')]) }) });
  await assert.rejects(badSource(request(['master', 'stems'])), { code: 'song_export_source_changed' });
  const changed = structuredClone(snapshot); changed.revision.document.arrangement.clips[0].recordingProtection = 'exact_master_pcm';
  assert.throws(() => compileSongAudioExports(changed, validateSongExportRequest(request(['stems']).body)), { code: 'song_export_protection_scope_unsupported' });
  const unknown = request(['project']); unknown.body.families.push('native_plugin');
  await assert.rejects(createSongExportService({ load: async () => snapshot })(unknown), { code: 'invalid_song_export' });
  const effect = structuredClone(snapshot); effect.revision.document.rootDependencies = { dependencies: [{ kind: 'effect' }] };
  assert.throws(() => compileSongAudioExports(effect, validateSongExportRequest(request(['master']).body)), { code: 'song_export_processing_unavailable' });
});

test('interrupted or missing required output creates no package and releases local admission for a deliberate retry', async () => {
  const { snapshot, originals, request } = fixture();
  for (const renderAudio of [async () => { throw new Error('fixture output interruption'); }, async () => []]) {
    const service = createSongExportService({ load: async () => snapshot, download: async name => ({ readableStreamBody: Readable.from([originals[Number(name.at(-1))]]) }), renderAudio });
    await assert.rejects(service(request(['master', 'stems'])));
    const recovered = open(await service(request(['project'])));
    assert.deepEqual(recovered.document, snapshot.revision.document);
  }
});

test('source loader verifies same-Song Asset ownership and route does not accept arbitrary methods', async () => {
  const { snapshot } = fixture();
  const deps = { song: async () => ({}), plan: async () => ({ currentRevision: snapshot.revision }), references: async () => [], asset: async value => snapshot.assets.find(asset => asset.id === value), linked: async () => false };
  await assert.rejects(loadSongExportSnapshot(snapshot.songId, deps), { code: 'song_export_source_unavailable' });
  await assert.rejects(loadSongExportSnapshot(snapshot.songId, { ...deps, linked: async () => true, asset: async value => ({ ...snapshot.assets.find(asset => asset.id === value), sha256: 'a'.repeat(64) }) }), { code: 'song_export_source_unavailable' });
  snapshot.revision.document.arrangement.clips[0].source.sha256 = snapshot.revision.document.arrangement.clips[0].source.sha256.toUpperCase();
  const compatible = await loadSongExportSnapshot(snapshot.songId, { ...deps, linked: async () => true, asset: async value => ({ ...snapshot.assets.find(asset => asset.id === value), sha256: snapshot.assets.find(asset => asset.id === value).sha256.toUpperCase() }) });
  assert.equal(compatible.sources[0].sha256, snapshot.assets.find(asset => asset.id === compatible.sources[0].id).sha256.toLowerCase());
  assert.equal(await dispatchSongExportRoute({ method: 'GET', pathname: `/v1/songs/${snapshot.songId}/exports` }), null);
  let called = false;
  await dispatchSongExportRoute({ method: 'POST', pathname: `/v1/songs/${snapshot.songId}/exports`, body: {} }, { exportSong: async ({ songId }) => { called = true; assert.equal(songId, snapshot.songId); } });
  assert.equal(called, true);
});

test('real export bytes traverse the same-origin proxy and browser receipt verifier without private headers', async () => {
  const { snapshot, service, request } = fixture(), result = await service(request(['project', 'midi', 'score']));
  const expected = { songId: snapshot.songId, revisionId: snapshot.revision.id };
  const incoming = new Request(`https://studio.example.test/control/v1/songs/${snapshot.songId}/exports`, { method: 'POST', headers: { origin: 'https://studio.example.test', 'content-type': 'application/json', 'cf-access-jwt-assertion': 'fixture-only' }, body: JSON.stringify(request(['project']).body) });
  const response = await proxyControl(incoming, { CONTROL_API_ORIGIN: 'https://fixture.azurecontainerapps.io', CONTROL_PUBLIC_ORIGIN: 'https://studio.example.test' }, async () => new Response(result.body, { headers: { ...result.headers, 'x-private-secret': 'must-not-cross' } }));
  assert.equal(response.headers.get('x-private-secret'), null);
  const checked = await verifySongExportResponse(response, expected);
  assert.equal(checked.files.length, 3); assert.equal(checked.sha256, result.headers['x-content-sha256']);
  await assert.rejects(verifySongExportResponse(new Response(result.body, { headers: result.headers }), { ...expected, revisionId: id('other') }), /different saved Song/);
  const bytes = Buffer.from(result.body); bytes[10] ^= 1;
  await assert.rejects(verifySongExportResponse(new Response(bytes, { headers: result.headers }), expected), /bytes do not match/);
});

// Selection repair: these checks exercise actual service output, readers and local PCM.
for (const families of [['midi'], ['score'], ['master'], ['stems'], ['master', 'stems'], ['project', 'master', 'stems']]) {
  test(`v2 exports exactly selected families: ${families.join(', ')}`, async () => {
    const { snapshot, service, request } = fixture(), result = await service(request(families)), saved = open(result);
    assert.equal(saved.manifest.format, 'service-road-song-export-v2');
    assert.equal(saved.files.has('project.json'), families.includes('project'));
    assert.equal(saved.document === null, !families.includes('project'));
    const checked = await verifySongExportResponse(new Response(result.body, { headers: result.headers }), { songId: snapshot.songId, revisionId: snapshot.revision.id, families, range: null });
    assert.deepEqual(checked.files.map(file => file.role), saved.manifest.files.map(file => file.role));
    assert.equal(saved.applied, false);
  });
}
function responseFor(value, result) {
  const bytes = resign(value);
  return new Response(bytes, { headers: { ...result.headers, 'content-length': String(bytes.length), 'x-content-sha256': sha256Hex(bytes), 'x-export-manifest-sha256': exportHash(value.manifest) } });
}
test('v1 retains readable historical implicit snapshots but new deselected-snapshot requests reject old service output', async () => {
  const { snapshot, service, request } = fixture(), result = await service(request(['project', 'midi']));
  const value = JSON.parse(result.body);
  value.format = value.manifest.format = 'service-road-song-export-v1';
  value.manifest.request.families = ['midi'];
  assert.deepEqual(openSongExportBundle(resign(value)).document, snapshot.revision.document);
  const expected = { songId: snapshot.songId, revisionId: snapshot.revision.id };
  assert.equal((await verifySongExportResponse(responseFor(value, result), expected)).files.length, 2);
  await assert.rejects(verifySongExportResponse(responseFor(value, result), { ...expected, families: ['midi'], range: null }), /unrequested/);
});
test('v2 server and browser refuse missing or unsolicited snapshot, MIDI, mix and incomplete stems', async () => {
  const { snapshot, service, request } = fixture(), result = await service(request(['project', 'midi', 'master', 'stems']));
  const expected = { songId: snapshot.songId, revisionId: snapshot.revision.id, families: ['project', 'midi', 'master', 'stems'] };
  for (const role of ['project', 'midi', 'arrangement_master', 'post_fader_track']) {
    const value = JSON.parse(result.body), index = value.manifest.files.findIndex(file => file.role === role);
    value.files.splice(index, 1); value.manifest.files.splice(index, 1);
    assert.throws(() => openSongExportBundle(resign(value)));
    await assert.rejects(verifySongExportResponse(responseFor(value, result), expected));
  }
  const unsolicited = JSON.parse(result.body); unsolicited.manifest.request.families = ['master', 'midi', 'stems'];
  assert.throws(() => openSongExportBundle(resign(unsolicited)), /snapshot selection/);
  await assert.rejects(verifySongExportResponse(responseFor(unsolicited, result), { ...expected, families: ['master', 'midi', 'stems'] }), /unrequested/);
  await assert.rejects(verifySongExportResponse(new Response(result.body, { headers: result.headers }), { ...expected, families: ['project'] }), /requested files/);
  await assert.rejects(verifySongExportResponse(new Response(result.body, { headers: result.headers }), { ...expected, range: { startFrame: 1, endFrame: 10, sampleRateHz: 48000 } }), /frame range/);
});
test('non-snapshot range export remains complete and rejects rehashed range or track-catalog mismatches', async () => {
  const { service, request } = fixture(), input = request(['stems']); input.body.range = { startFrame: 300, endFrame: 1200, sampleRateHz: 24000 };
  const result = await service(input), saved = open(result);
  assert.equal(saved.document, null); assert.equal(saved.manifest.graph.startFrame, 600); assert.equal(saved.manifest.graph.endFrame, 2400);
  for (const change of [value => { value.manifest.request.range.startFrame = 301; }, value => { value.manifest.graph.audibleTrackIds.pop(); }]) {
    const value = JSON.parse(result.body); change(value);
    for (const file of value.manifest.files) file.metadata.graphSha256 = exportHash(value.manifest.graph);
    assert.throws(() => openSongExportBundle(resign(value)), /range|incomplete/);
  }
});
