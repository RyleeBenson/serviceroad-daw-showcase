import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const source = await readFile(new URL('../src/lib/parity/archive-import.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { importBrowserTracks, generationGroupKey, BROWSER_IMPORT_PROJECT_KEY } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const track = (id, generation = 'original-generation') => ({ id, title: 'Original title', style: 'metal', lyrics: 'Exact\nlyrics', modelId: 'yue2', createdAt: '2026-01-02T03:04:05Z', audio: new Blob(['original-wav']), metadata: { clientGenerationId: generation, seed: 14, outputArtifacts: [{ id: 'score', kind: 'custom', payloadBase64: btoa('X:1\nK:C\nC4|'), meta: { format: 'abc', mime: 'text/x-abc' } }], generationReceipt: { original: true } } });
function fakeApi(fail = false) {
  const calls = { projects: [], songs: [], assets: [], imports: [] };
  return { calls, api: {
    async createProject(...args) { calls.projects.push(args); return { project: { id: 'project' } }; },
    async createSong(...args) { calls.songs.push(args); return { song: { id: `song-${args[2]}`, name: args[1], projectId: args[0] } }; },
    async uploadAsset(...args) { calls.assets.push(args); if (fail) throw new Error('offline'); return { asset: { id: `asset-${calls.assets.length}` } }; },
    async importLocalGeneration(payload) { calls.imports.push(payload); return { reused: false, takeCount: payload.tracks.length }; }
  } };
}
test('grouped historical outputs retain exact provenance, ABC, receipt and source time', async () => {
  const { api, calls } = fakeApi(); const tracks = [track('a'), track('b')];
  const before = JSON.stringify(tracks);
  const result = await importBrowserTracks(tracks, api);
  assert.equal(result.importedTrackCount, 2); assert.equal(result.songs.length, 1);
  assert.deepEqual(calls.projects[0], ['Imported browser Library', BROWSER_IMPORT_PROJECT_KEY]);
  assert.equal(calls.imports.length, 1);
  assert.equal(calls.imports[0].sourceGenerationId, 'original-generation');
  assert.equal(calls.imports[0].tracks[0].createdAt, tracks[0].createdAt);
  assert.equal(calls.imports[0].tracks[0].sourceLyrics, tracks[0].lyrics);
  assert.equal(calls.imports[0].tracks[0].submittedRequestObserved, false);
  assert.equal(await calls.assets.find(call => call[1] === 'legacy_score')[2].text(), 'X:1\nK:C\nC4|');
  assert.deepEqual(JSON.parse(await calls.assets.find(call => call[1] === 'legacy_receipt')[2].text()), { original: true });
  assert.equal(JSON.stringify(tracks), before);
  assert.ok(!JSON.stringify(calls.imports).includes('commitId'));
});
test('retry preserves deterministic Song external keys and uses given existing project', async () => {
  const { api, calls } = fakeApi();
  await importBrowserTracks([track('a')], api, { projectId: 'existing' });
  await importBrowserTracks([track('a')], api, { projectId: 'existing' });
  assert.equal(calls.projects.length, 0);
  assert.deepEqual(calls.songs[0], calls.songs[1]);
  assert.match(calls.songs[0][2], /^browser-idb:service-road-library:v2:generation:[a-f0-9]{64}$/);
});
test('failed upload cannot admit a generation or alter local tracks', async () => {
  const { api, calls } = fakeApi(true); const item = track('a'); const before = JSON.stringify(item);
  await assert.rejects(importBrowserTracks([item], api), /offline/);
  assert.equal(calls.imports.length, 0); assert.equal(JSON.stringify(item), before);
  assert.doesNotMatch(source, /\b(indexedDB|localStorage|deleteTrack|saveTrack|deleteLyrics)\b/);
});
test('unknown source identity remains per-track and empty selection does nothing', async () => {
  const { api, calls } = fakeApi(); assert.equal(generationGroupKey(track('x', null)), 'track:x');
  assert.equal((await importBrowserTracks([], api)).importedTrackCount, 0);
  assert.equal(calls.projects.length, 0);
});
