import test from 'node:test';
import assert from 'node:assert/strict';
import { compileExistingArrangementProduction, compileProductionDecision } from '../src/production-compiler.mjs';
import { createProductionBinding } from '../src/production-decision.mjs';
import { compileArrangementRender } from '../src/arrangement-renderer.mjs';
import { applyArrangementOperations } from '../src/arrangement.mjs';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { productionFixture, observedReference, confirmObservedReference, ids, operation } from './fixtures/production-fixture.mjs';
const id = stableUuid;
async function fixture() {
  const reference = confirmObservedReference(await observedReference('mouth-guitar')), fixture = productionFixture([reference]);
  const trackId = id('production-audio-track'), clipId = id('production-audio-clip');
  fixture.source.document.arrangement = { schemaVersion: 1, id: id('production-arrangement'), renderSampleRateHz: reference.sampleRateHz,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 100 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' },
    tracks: [{ id: trackId, name: 'Original gesture', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [{ id: clipId, trackId, source: { assetId: reference.assetId, sha256: reference.sha256, sampleRateHz: reference.sampleRateHz, startSample: Number(reference.startSample), endSample: Number(reference.endSample) }, timelineStartFrame: 3200,
      playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] }] };
  fixture.decision.binding = createProductionBinding(fixture.source);
  fixture.decision.materials = [{ id: 'original', sourceReferences: [{ referenceId: reference.id, contentHash: reference.contentHash }], observationIds: [], roleProposal: fixture.source.document.musicalPlan.brief, intentOrigin: 'owner', preserveDimensions: ['performance_identity'], changeDimensions: ['structure'], uncertainDimensions: [] }];
  fixture.decision.operations = [operation('place_original_audio', { materialIds: ['original'], requiredCapabilities: ['original_audio_placement'], sourceRanges: [{ referenceId: reference.id, originalSha256: reference.sha256, startSample: Number(reference.startSample), endSample: Number(reference.endSample), sampleRateHz: reference.sampleRateHz }] })];
  const validatedArrangementSource = { planRevisionId: ids.base, arrangement: fixture.source.document.arrangement, assets: [{ id: reference.assetId, sha256: reference.sha256, byteCount: 32044, sampleRateHz: reference.sampleRateHz }] };
  return { ...fixture, reference, validatedArrangementSource };
}
test('explicit saved original placement uses the exact existing arrangement graph without generative substitution', async () => {
  const f = await fixture(), before = stableJson(f.source.document), report = compileExistingArrangementProduction(f), existing = compileArrangementRender(f.source.document.arrangement);
  assert.equal(report.status, 'executable', JSON.stringify(report.unsatisfiedRequirements)); assert.equal(report.execution.dispatched, false);
  assert.equal(report.operations[0].conditioningKind, 'literal_audio_assembly'); assert.equal(report.operations[0].selectedExistingAdapter, 'existing_arrangement');
  assert.deepEqual(report.admissionRequest, { planRevisionId: ids.base }); assert.equal(report.submittedRequestHash, sha256Hex(JSON.stringify(report.admissionRequest)));
  const actual = JSON.parse(report.exactEffectiveInput); assert.equal(actual.filterGraph, existing.filterGraph); assert.deepEqual(actual.inputAssetIds, existing.inputAssetIds);
  assert.equal(actual.sourceAssets[0].originalSha256, f.reference.sha256); assert.equal(stableJson(f.source.document), before);
  assert.deepEqual(report, compileExistingArrangementProduction(f));
});
test('existing typed trim/split/duplicate/gain operations materialize before compilation and original remains unchanged', async () => {
  const f = await fixture(), original = structuredClone(f.source.document.arrangement), clip = original.clips[0];
  const edited = applyArrangementOperations(original, [
    { id: id('split'), type: 'split_clip', clipId: clip.id, splitSample: 8000, leftClipId: id('left'), rightClipId: id('right') },
    { id: id('dup'), type: 'duplicate_clip', clipId: id('right'), newClipId: id('copy'), timelineStartFrame: 20000 },
    { id: id('gain'), type: 'set_clip', clipId: id('copy'), patch: { gainDb: -6 } }
  ]);
  f.source.document.arrangement = edited; f.validatedArrangementSource.arrangement = edited; f.decision.binding = createProductionBinding(f.source);
  const report = compileExistingArrangementProduction(f); assert.equal(report.status, 'executable'); assert.ok(JSON.parse(report.exactEffectiveInput).filterGraph.includes('volume=-6dB'));
  assert.deepEqual(original, { ...original, clips: [clip] }); assert.equal(original.clips.length, 1); assert.equal(edited.clips.length, 3);
});
test('wrong source transaction/hash/rate and unsupported exact guarantee fail closed', async () => {
  const f = await fixture();
  for (const change of [x => { x.validatedArrangementSource.planRevisionId = ids.saved; }, x => { x.validatedArrangementSource.assets[0].sha256 = 'a'.repeat(64); }, x => { x.validatedArrangementSource.assets[0].sampleRateHz = 48000; }]) {
    const changed = structuredClone({ source: f.source, decision: f.decision, validatedArrangementSource: f.validatedArrangementSource }); change(changed);
    assert.equal(compileExistingArrangementProduction(changed).status, 'capability_blocked');
  }
  f.decision.intent.hardRequirements = [{ id: 'pcm', capability: 'exact_pcm_preservation', description: 'Guarantee exact final PCM samples.' }];
  assert.equal(compileExistingArrangementProduction(f).status, 'capability_blocked');
});
test('muted source intervals cannot count as audible coverage, and no assembly fallback answers a transform request', async () => {
  const f = await fixture(), clip = f.source.document.arrangement.clips[0];
  f.source.document.arrangement.clips.push({ ...structuredClone(clip), id: id('muted-copy'), muted: true }); clip.source.endSample = 8000;
  f.validatedArrangementSource.arrangement = f.source.document.arrangement; f.decision.binding = createProductionBinding(f.source);
  assert.ok(compileExistingArrangementProduction(f).unsatisfiedRequirements.some(x => x.missingCapability === 'source_range_not_placed'));
  f.decision.operations.push(operation('transform_waveform'));
  assert.ok(compileExistingArrangementProduction(f).unsatisfiedRequirements.some(x => x.missingCapability === 'explicit_arrangement_scope'));
  assert.equal(compileProductionDecision({ ...f, compiledCommit: f.commit() }).status, 'capability_blocked');
});
