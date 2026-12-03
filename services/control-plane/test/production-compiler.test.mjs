import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { rendererRequest, sha256Hex, stableUuid } from '../src/domain.mjs';
import { assertProductionCompilationCurrent, compareProductionInfluence, compileProductionDecision, createProductionCapabilityManifest, productionAdvisoryLines } from '../src/production-compiler.mjs';
import { createProductionBinding, productionHash } from '../src/production-decision.mjs';
import { audioObservationSetHash } from '../src/audio-perception-contract.mjs';
import { ids, runtime, operation, productionFixture, observedReference, addAdvisory, confirmObservedReference } from './fixtures/production-fixture.mjs';
const compile = (fixture, options = {}) => compileProductionDecision({ decision: fixture.decision, source: fixture.source, runtime, compiledCommit: fixture.commit(), ...options });

test('offline score compilation reuses exact existing request bytes deterministically without dispatch', () => {
  const fixture = productionFixture(), existing = fixture.commit(), before = structuredClone(fixture.source);
  const result = compile(fixture);
  assert.equal(result.status, 'executable', JSON.stringify(result.unsatisfiedRequirements)); assert.deepEqual(result, compile(fixture)); assert.deepEqual(fixture.source, before);
  assert.equal(result.exactEffectiveInput, JSON.stringify(existing.rendererRequest)); assert.equal(result.exactEffectiveInputHash, sha256Hex(result.exactEffectiveInput));
  assert.equal(result.submittedRequestHash, existing.rendererRequest.submitted_request_sha256);
  assert.equal(result.operations[0].projection.candidateAbcSha256, sha256Hex(existing.request.options.abc));
  assert.ok(result.operations[0].conversionLosses.some(x => /omitted/.test(x))); assert.ok(Object.isFrozen(result));
  assert.equal(result.execution.dispatched, false); assert.equal(result.execution.dispatchAuthorized, false);
  assert.equal(result.qualification.runtime, 'unprobed'); assert.equal(result.qualification.musicalQuality, 'unqualified');
  assert.equal(assertProductionCompilationCurrent({ compilation: result, decision: fixture.decision, source: fixture.source, runtime }), true);
});
test('normal Commit includes bounded evidence in exact renderer text, not merely a metadata hash', async () => {
  const references = await Promise.all(['mixed', 'hum', 'mouth-guitar'].map(async kind => confirmObservedReference(await observedReference(kind)))), fixture = productionFixture(references);
  references.forEach((r, i) => addAdvisory(fixture, r, [`Use overlapping sustained shapes with an open destination role.`, `Develop the long rising hummed gesture without automatically introducing vocals.`, `Retain the clipped mouth articulation while leaving pitch uncertain.`][i]));
  const existing = fixture.commit(fixture.decision), report = existing.productionCompilation;
  assert.equal(report.status, 'executable', JSON.stringify(report.unsatisfiedRequirements));
  for (const line of productionAdvisoryLines(fixture.decision)) assert.ok(existing.request.options.style.includes(line));
  assert.equal(report.operations.filter(op => op.kind === 'use_reference_traits').length, 3);
  assert.ok(report.operations.filter(op => op.kind === 'use_reference_traits').every(op => op.consumedSourceHashes.length === 1 && op.conditioningKind === 'text_advisory'));
  assert.equal(JSON.parse(report.exactEffectiveInput).request.options.audio_input, undefined);
  const absent = compile(fixture); assert.equal(absent.status, 'capability_blocked'); assert.ok(absent.unsatisfiedRequirements.some(x => x.missingCapability === 'advisory_input_missing'));
});
for (const capability of ['waveform_transformation', 'multi_source_role_conditioning', 'waveform_masks', 'remix_strength', 'exact_polyphonic_rendering', 'exact_pcm_preservation', 'exact_score_adherence', 'independent_stems']) test(`${capability} blocks the whole result without substituting another renderer`, () => {
  const fixture = productionFixture(); fixture.decision.intent.hardRequirements.push({ id: 'hard', capability, description: 'This property is essential.' });
  const report = compile(fixture); assert.equal(report.status, 'capability_blocked'); assert.ok(report.unsatisfiedRequirements.some(x => x.missingCapability === capability));
  assert.equal(report.operations[0].selectedExistingAdapter, 'existing_yue2_score'); assert.equal(report.execution.dispatched, false);
});
test('waveform transform, continuation, reconstruction and separate stems keep distinct missing adapters', () => {
  for (const kind of ['transform_waveform', 'continue_waveform', 'reconstruct_waveform', 'separate_estimated_stems']) {
    const fixture = productionFixture(); fixture.decision.operations.push(operation(kind)); const report = compile(fixture);
    assert.equal(report.status, 'capability_blocked'); assert.equal(report.operations.at(-1).status, 'capability_blocked');
    assert.ok(report.unsatisfiedRequirements.some(x => x.operationId === `op:${kind}`));
  }
  const manifest = createProductionCapabilityManifest(runtime); assert.equal(manifest.sourceInspection.waveform.modes.reconstruction.supported, true); assert.equal(manifest.sourceInspection.waveform.modes.continuation.supported, false);
});
test('original clip operations name existing arrangement primitives and separate admission gap', () => {
  const fixture = productionFixture(); fixture.decision.operations.push(operation('place_original_audio'));
  const report = compile(fixture); assert.equal(report.status, 'capability_blocked');
  assert.equal(report.operations.at(-1).selectedExistingAdapter, 'existing_arrangement');
  assert.ok(report.unsatisfiedRequirements.some(x => x.missingCapability === 'arrangement_adapter_required'));
  const capability = report.capabilityManifest.capabilities.find(x => x.id === 'original_clip_arrangement'); assert.ok(capability.primitives.includes('split_clip')); assert.equal(capability.contractSupported, true);
});
test('stale revision, plan, composition, protection, references and capability identity are rejected', async () => {
  const fixture = productionFixture(), base = compile(fixture);
  for (const change of [s => { s.baseRevisionId = ids.saved; }, s => { s.document.notes = 'changed'; }, s => { s.document.composition.title = 'changed'; }, s => { s.document.compositionConstraints = [{ kind: 'new-protection' }]; }]) {
    const source = structuredClone(fixture.source); change(source); const result = compile(fixture, { source }); assert.equal(result.status, 'stale');
    assert.throws(() => assertProductionCompilationCurrent({ compilation: base, decision: fixture.decision, source, runtime }), /changed before admission/);
  }
  const reference = await observedReference(); const changedRefs = compile(fixture, { source: { ...fixture.source, references: [reference] } }); assert.equal(changedRefs.status, 'stale');
  const changedRuntime = { ...runtime, revision: 'different' };
  assert.equal(compile(fixture, { runtime: changedRuntime, expectedCapabilityManifestHash: base.binding.capabilityManifestHash }).status, 'stale');
  assert.throws(() => assertProductionCompilationCurrent({ compilation: base, decision: fixture.decision, source: fixture.source, runtime: changedRuntime }), /changed before admission/);
});
test('one explicitly linked decision-only child revision is legal, unrelated later revision is stale', () => {
  const fixture = productionFixture(); const source = { ...fixture.source, baseRevisionId: ids.saved, reviewedBaseRevisionId: ids.base, document: { ...fixture.source.document, production: fixture.decision } };
  const result = compile(fixture, { source }); assert.equal(result.status, 'executable'); assert.equal(result.binding.currentRevisionId, ids.saved); assert.equal(result.binding.decisionBaseRevisionId, ids.base);
  source.reviewedBaseRevisionId = stableUuid('unrelated'); assert.equal(compile(fixture, { source }).status, 'stale');
});
test('missing projection, omitted rich-polyphonic selection and mismatched envelope fail closed', () => {
  const fixture = productionFixture(); fixture.decision.operations[0].parameters.selectedPartIds = ['guitar']; assert.equal(compile(fixture).status, 'capability_blocked');
  fixture.decision.operations[0].parameters.selectedPartIds = ['vocal']; const existing = fixture.commit(); existing.request.options.abc += '\n'; assert.equal(compile(fixture, { compiledCommit: existing }).status, 'capability_blocked');
  const forged = fixture.commit(); forged.rendererRequest.submitted_request_sha256 = 'a'.repeat(64); assert.equal(compile(fixture, { compiledCommit: forged }).status, 'capability_blocked');
  fixture.decision.operations[0].compositionTargets = ['refrain-b:entry']; assert.ok(compile(fixture).unsatisfiedRequirements.some(x => x.missingCapability === 'composition_target_omitted'));
});
test('unreviewed projection, unresolved assumptions, missing runtime and inadequate duration are honest', () => {
  const fixture = productionFixture(); fixture.decision.operations[0].parameters.projectionAcknowledged = false; assert.equal(compile(fixture).status, 'review_required');
  fixture.decision.operations[0].parameters.projectionAcknowledged = true; fixture.decision.operations[0].unresolvedAssumptions = ['Which articulation should win?']; assert.equal(compile(fixture).status, 'review_required');
  fixture.decision.operations[0].unresolvedAssumptions = []; assert.equal(compile(fixture, { runtime: { modelId: runtime.modelId } }).status, 'review_required');
  const compiledCommit = fixture.commit(); compiledCommit.request.options.semantic_max_tokens = 1; compiledCommit.rendererRequest = rendererRequest(ids.generation, compiledCommit.request, runtime.modelId);
  assert.ok(compile(fixture, { compiledCommit }).unsatisfiedRequirements.some(x => x.missingCapability === 'duration_exceeds_output_allowance'));
});
test('an unused source cannot be claimed consumed; deliberately excluded material stays traceable', async () => {
  const reference = confirmObservedReference(await observedReference()), fixture = productionFixture([reference]); addAdvisory(fixture, reference); fixture.decision.operations.pop();
  assert.ok(compile(fixture).unsatisfiedRequirements.some(x => x.missingCapability === 'evidence_not_effective'));
  fixture.decision.materials[0].omittedReason = 'The gesture is retained for later; this audition deliberately excludes it.'; assert.equal(compile(fixture).status, 'executable');
});
test('changed evidence/request/seed hashes without changed musical inputs do not pass source influence', async () => {
  const reference = confirmObservedReference(await observedReference()), fixture = productionFixture([reference]); addAdvisory(fixture, reference);
  const baseline = fixture.commit(fixture.decision).productionCompilation;
  const same = structuredClone(fixture.source.references[0]); same.audioObservationSet.observations[0].description += ' Uncertainty remains.'; same.audioObservationSet.contentHash = audioObservationSetHash(same.audioObservationSet);
  const { id, contentHash, ...snapshot } = same; same.contentHash = productionHash(snapshot);
  fixture.source.references = [same]; fixture.decision.binding = createProductionBinding(fixture.source); fixture.decision.materials[0].sourceReferences[0].contentHash = same.contentHash;
  const compiledCommit = fixture.commit(fixture.decision);
  const candidate = compile(fixture, { compiledCommit, previousCompilation: baseline });
  assert.equal(candidate.status, 'capability_blocked'); assert.equal(candidate.influenceComparison.effectiveInputChanged, false);
  fixture.decision.operations[1].parameters.traits[0].description = 'Use a contrasting long held articulation with no invented exact pitches.';
  const changed = compile(fixture, { compiledCommit: fixture.commit(fixture.decision), previousCompilation: baseline }); assert.equal(changed.status, 'executable'); assert.equal(compareProductionInfluence(baseline, changed).effectiveInputChanged, true);
  const seeded = structuredClone(compiledCommit); seeded.request.seed = 123; seeded.rendererRequest = rendererRequest(ids.generation, seeded.request, runtime.modelId);
  const seededResult = compile(fixture, { compiledCommit: seeded }); assert.equal(compareProductionInfluence(baseline, seededResult).effectiveInputChanged, false); // Neither seed nor an unencoded proposed trait changes the effective musical input.
});

test('source observations require explicit wrapper review before executable compilation', async () => {
  const reference = await observedReference(), fixture = productionFixture([reference]); addAdvisory(fixture, reference);
  const report = fixture.commit(fixture.decision).productionCompilation;
  assert.equal(report.status, 'review_required'); assert.ok(report.operations.some(op => op.validationChecks.some(check => check.check === 'source_findings_review' && check.passed === false)));
  const confirmed = confirmObservedReference(reference), reviewed = productionFixture([confirmed]); addAdvisory(reviewed, confirmed);
  assert.equal(reviewed.commit(reviewed.decision).productionCompilation.status, 'executable'); assert.equal(reference.reviewState, 'needs_review');
});

test('reviewed source composition must reach real projected notes, and metadata-only approval cannot pass ablation', async () => {
  const baseline = compile(productionFixture());
  const reference = confirmObservedReference(await observedReference()), fixture = productionFixture([reference]);
  const materialId = addAdvisory(fixture, reference); fixture.decision.operations.pop();
  const op = fixture.decision.operations[0]; op.materialIds = [materialId]; op.evidenceIds = [`${reference.id}:gesture`]; op.compositionTargets = ['verse-a:vocal-note'];
  fixture.data.planDocument.musicalPlan.referenceUses = [{ referenceId: reference.id, role: 'Use the reviewed gesture as editable melodic phrasing guidance.', exact: false }];
  const assemble = () => {
    fixture.data.planSha256 = productionHash(fixture.data.planDocument); fixture.data.units.forEach(unit => { unit.planSha256 = fixture.data.planSha256; });
    fixture.source.document = { ...fixture.data.planDocument, schemaVersion: 2, composition: assembleCompositionV3({ ...fixture.data, planReviewId: stableUuid('reviewed-source-plan'), referenceSetSha256: referenceSetHash([reference]) }) };
    fixture.decision.binding = createProductionBinding(fixture.source);
  };
  assemble();
  const metadataOnly = compile(fixture, { previousCompilation: baseline }); assert.equal(metadataOnly.status, 'capability_blocked'); assert.equal(metadataOnly.influenceComparison.effectiveInputChanged, false);
  fixture.data.units[0].events.find(e => e.id === 'verse-a:vocal-note').midi += 2; assemble();
  const changedNotes = compile(fixture, { previousCompilation: baseline }); assert.equal(changedNotes.status, 'executable', JSON.stringify(changedNotes.unsatisfiedRequirements));
  assert.equal(changedNotes.operations[0].consumedSourceHashes[0].originalSha256, reference.sha256); assert.equal(changedNotes.influenceComparison.effectiveInputChanged, true);
});
test('recorded performance identity cannot silently become symbolic regeneration', async () => {
  const reference = confirmObservedReference(await observedReference()), fixture = productionFixture([reference]), materialId = addAdvisory(fixture, reference);
  fixture.decision.materials[0].preserveDimensions.push('performance_identity'); // Advisory-only contribution must not bypass recorded-identity protection.
  const report = fixture.commit(fixture.decision).productionCompilation;
  assert.equal(report.status, 'capability_blocked'); assert.ok(report.unsatisfiedRequirements.some(x => x.missingCapability === 'performance_identity_preservation'));
});
test('model-authored runtime capabilities never expand the server-owned manifest', () => {
  const fixture = productionFixture(); fixture.decision.intent.hardRequirements.push({ id: 'identity', capability: 'waveform_transformation', description: 'Transform the selected waveform.' });
  const report = compile(fixture, { runtime: { ...runtime, capabilities: { waveform_transformation: true }, qualified: true, sourceAudioConditioning: true } });
  assert.equal(report.status, 'capability_blocked'); assert.equal(report.capabilityManifest.liveQualification.status, 'unqualified');
});
