import test from 'node:test';
import assert from 'node:assert/strict';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { compileRationalAlternatives } from '../src/rational-composition-alternatives.mjs';
import { dispatchPreviewRoute } from '../src/preview-api.mjs';
const songId = '00000000-0000-4000-8000-000000000001';
const proposalId = '00000000-0000-4000-8000-000000000002';
const revisionId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
function fixture() {
  const f = rationalFixture(); delete f.planDocument.title;
  Object.assign(f.planDocument, { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' });
  Object.assign(f.planDocument.musicalPlan, { schemaVersion: 1, vocalTreatment: 'Supplied vocal line', referenceUses: [], protectedMaterial: [] });
  f.planDocument.musicalPlan.occurrences[1].transitionIntent = 'Stop';
  f.planSha256 = sha256Hex(stableJson(f.planDocument));
  for (const unit of f.units) unit.planSha256 = f.planSha256;
  const document = { ...f.planDocument, schemaVersion: 2, composition: assembleCompositionV3(f) };
  const operation = { type: 'rational_composition_alternatives', occurrenceId: 'verse-a', partId: 'vocal', variants: ['A', 'B', 'C'].map((slot, i) => ({ slot, label: `Vocal choice ${slot}`, changes: [{ eventId: 'verse-a:vocal-note', midi: 70 + i }] })) };
  const compiled = compileRationalAlternatives({ document, operation, baseRevisionId: revisionId, selection: { occurrenceId: 'verse-a', partId: 'vocal', allowedChanges: ['pitch'] } });
  return {
    source: { songId, projectId, currentRevision: { id: revisionId, document }, proposal: { id: proposalId, songId, baseRevisionId: revisionId, status: 'proposed', beforeDocument: document, afterDocument: compiled.afterDocument, operations: [compiled.operation] } },
    input: { version: 1, intent: 'generated_interpretation_preview', planRevisionId: revisionId, compositionSha256: sha256Hex(stableJson(document.composition)), proposalId,
      occurrenceId: 'verse-a', range: { startBeat: { n: 0, d: 1 }, endBeat: { n: 4, d: 1 } },
      melody: { voiceId: 'verse-a:voice:vocal', eventIds: ['verse-a:vocal-note', 'verse-a:vocal-rest'] }, harmony: { mode: 'none', eventIds: [], acknowledged: true }, purpose: 'vocal',
      settings: { style: 'Warm acoustic vocal', cot: 'full', guidance_scale: 1.5, num_inference_steps: 10, semantic_min_tokens: 0, semantic_max_tokens: 128 }, seeds: { A: 1, B: 1, C: 1 } }
  };
}
const route = input => ({ method: 'POST', pathname: `/v1/songs/${songId}/preview-sets/preflight`, body: input });
test('canonical preflight prepares saved A/B/C with dispatch disabled and cannot enqueue or wake a provider', async () => {
  const { source, input } = fixture(), before = stableJson(source); let reads = 0;
  const repo = { async getCanonicalPreviewSource(song, proposal) { reads++; assert.equal(song, songId); assert.equal(proposal, proposalId); return source; }, async createPreviewSet() { assert.fail('Preflight must not enqueue'); } };
  const result = await dispatchPreviewRoute(route(input), repo, async () => assert.fail('Preflight must not wake a worker'), { providerDispatchEnabled: false });
  assert.equal(reads, 1); assert.equal(result.status, 200);
  assert.equal(result.body.preparation.status, 'prepared_with_losses', JSON.stringify(result.body.preparation.findings));
  assert.equal(result.body.preparation.preparedRequests.length, 3);
  assert.deepEqual(result.body.execution, { providerContacted: false, jobsCreated: 0, rendererConfigured: false, dispatchEnabled: false, productionReady: false });
  assert.equal(stableJson(source), before);
});
test('canonical route rejects malformed input before storage and distinguishes source lookup failures', async () => {
  await assert.rejects(dispatchPreviewRoute(route({}), { getCanonicalPreviewSource: () => assert.fail('No storage on malformed input') }), error => error.status === 400);
  for (const [flag, status] of [['missingSong', 404], ['missingPlan', 409], ['missingProposal', 404]]) {
    const { input } = fixture();
    await assert.rejects(dispatchPreviewRoute(route(input), { getCanonicalPreviewSource: async () => ({ [flag]: true }) }), error => error.status === status);
  }
});
test('canonical route checks URL Song and saved revision before preparing another Song or stale proposal', async () => {
  const { input, source } = fixture();
  await assert.rejects(dispatchPreviewRoute(route(input), { getCanonicalPreviewSource: async () => ({ ...source, songId: projectId }) }), error => error.code === 'preview_source_mismatch');
  await assert.rejects(dispatchPreviewRoute(route({ ...input, planRevisionId: projectId }), { getCanonicalPreviewSource: async () => source }), error => error.code === 'canonical_preview_stale_source');
});
