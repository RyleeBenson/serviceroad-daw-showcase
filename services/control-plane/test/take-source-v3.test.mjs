import test from 'node:test';
import assert from 'node:assert/strict';
import { getGenerationResult, listSongTakes, takeSourceSections } from '../src/repository.mjs';
import { takeReviewSource } from '../src/commit-repository.mjs';
const snapshot = { sectionInstances: [{ id: 'legacy-stale' }], composition: { schemaVersion: 3, occurrences: [{ id: 'Verse:A', name: 'Verse', startBeat: { n: 0, d: 1 }, durationBeats: { n: 7, d: 3 } }] } };
const manifest = { planRevisionNumber: 4, planSnapshot: snapshot };
const row = { TakeId: 'take', CommitId: 'commit', CommitPlanRevisionId: 'revision', CommitManifestSha256: 'a'.repeat(64), CommitManifestJson: JSON.stringify(manifest), AudioBytes: 1, ReceiptBytes: 1 };
const generation = { GenerationId: 'generation', CommitId: 'commit', Status: 'succeeded', RequestJson: '{}', SubmittedSettingsJson: '{}' };
const database = async callback => callback({ request() { return { input() { return this; }, async query(query) { return { recordset: query.includes('SELECT * FROM dbo.Generations') ? [generation] : [row] }; } }; } });
test('Song Library and Generation result return the same immutable v3 occurrence list used for Take evaluation', async () => {
  const takes = await listSongTakes('song', { database });
  const result = await getGenerationResult('generation', { database });
  const review = takeReviewSource({ CommitId: 'commit', ManifestJson: JSON.stringify(manifest) });
  assert.deepEqual(takes[0].sourcePlan.sections, review.sections);
  assert.deepEqual(result.takes[0].sourcePlan.sections, review.sections);
  assert.equal(takes[0].sourcePlan.sections[0].sectionInstanceId, 'Verse:A');
  assert.deepEqual(result.takes[0].sourcePlan.sections[0].durationBeats, { n: 7, d: 3 });
  assert.equal(takes[0].sourcePlan.revisionNumber, 4);
  assert.equal(result.takes[0].commit.manifestSha256, 'a'.repeat(64));
});
test('legacy Take section mapping preserves shared definitions and ordered instances', () => {
  assert.deepEqual(takeSourceSections({ sectionDefinitions: [{ id: 'ABC', name: 'Chorus', kind: 'chorus' }], sectionInstances: [{ id: 'instance', sectionDefinitionId: 'abc', occurrence: 2, order: 1 }] }), [{ sectionInstanceId: 'instance', sectionDefinitionId: 'abc', name: 'Chorus', kind: 'chorus', occurrence: 2, order: 1 }]);
});
