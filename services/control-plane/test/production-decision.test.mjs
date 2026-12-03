import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductionBinding, productionDecisionResponseSchema, productionHash, productionReferenceIndex, validateProductionDecision, validateProductionPlan } from '../src/production-decision.mjs';
import { audioObservationSetHash } from '../src/audio-perception-contract.mjs';
import { ids, operation, productionFixture, observedReference, addAdvisory } from './fixtures/production-fixture.mjs';

const rehashReference = reference => { const { id, createdAt, contentHash, ...body } = reference; reference.contentHash = productionHash(body); };
test('optional production decision is compact, detached, strict and non-circular', () => {
  const fixture = productionFixture(), before = structuredClone(fixture.decision);
  const validated = validateProductionPlan(fixture.decision); assert.deepEqual(validated, before); assert.notEqual(validated, fixture.decision);
  fixture.source.document.production = fixture.decision;
  assert.deepEqual(createProductionBinding(fixture.source), fixture.decision.binding);
  assert.throws(() => validateProductionPlan({ ...fixture.decision, schemaVersion: 2 }), /unsupported version/);
  const schema = productionDecisionResponseSchema(); assert.equal(schema.additionalProperties, false); assert.equal(schema.properties.binding, undefined); assert.equal(schema.properties.intent.properties.ownerBriefReference, undefined);
});
test('mixed, hum and mouth-guitar remain separate evidence with exact crop and source binding', async () => {
  const references = await Promise.all(['mixed', 'hum', 'mouth-guitar'].map(observedReference));
  const fixture = productionFixture(references); references.forEach(ref => addAdvisory(fixture, ref));
  const decision = validateProductionDecision(fixture.decision, fixture.source), index = productionReferenceIndex(references, ids.song);
  assert.equal(decision.materials.length, 3); assert.equal(index.observations.size, 3); assert.equal(index.sources.length, 3);
  assert.equal(new Set(index.sources.map(x => x.originalSha256)).size, 3);
  assert.equal(fixture.decision.binding.observationSetHashes.length, 3);
  assert.ok(decision.materials.every(x => x.uncertainDimensions.includes('pitch_contour')));
});
test('references, owner brief, observations, source windows and ownership cannot be spoofed', async () => {
  const reference = await observedReference(), fixture = productionFixture([reference]); addAdvisory(fixture, reference);
  const source = fixture.source;
  const changed = structuredClone(reference); changed.audioObservationSet.observations[0].description = 'Different gesture';
  assert.throws(() => productionReferenceIndex([changed], ids.song), /content hash/);
  const badBasis = structuredClone(reference); badBasis.audioObservationSet.observations[0].evidenceBasis.preparedSha256 = 'b'.repeat(64); badBasis.audioObservationSet.contentHash = audioObservationSetHash(badBasis.audioObservationSet); rehashReference(badBasis);
  assert.throws(() => productionReferenceIndex([badBasis], ids.song), /evidence hash/);
  const badRange = structuredClone(reference); badRange.endSample = '999999'; rehashReference(badRange); assert.throws(() => productionReferenceIndex([badRange], ids.song), /exact selected source range/);
  const badOwner = structuredClone(reference); badOwner.songId = ids.project; rehashReference(badOwner); assert.throws(() => productionReferenceIndex([badOwner], ids.song), /different Song/);
  const noCitation = structuredClone(fixture.decision); noCitation.materials[0].observationIds = ['invented']; assert.throws(() => validateProductionDecision(noCitation, source), /unresolved.*citation/);
  const badBrief = structuredClone(fixture.decision); badBrief.intent.ownerBriefReference = 'a'.repeat(64); assert.throws(() => validateProductionDecision(badBrief, source), /owner brief/);
});
test('model-authored endpoint, path, tool, command and flags are rejected at every operational boundary', () => {
  const fixture = productionFixture();
  for (const injected of [{ endpoint: 'https://evil.invalid' }, { path: '/tmp/secret' }, { tool: 'shell' }, { command: 'curl x' }, { flags: ['--unsafe'] }, { remixStrength: .8 }, { mask: [1, 0] }]) {
    const decision = structuredClone(fixture.decision); Object.assign(decision.operations[0].parameters, injected);
    assert.throws(() => validateProductionPlan(decision), /unsupported field/);
  }
  const decision = structuredClone(fixture.decision); decision.operations[0].kind = 'shell'; assert.throws(() => validateProductionPlan(decision), /allowed semantic operation/);
  const root = { ...fixture.decision, endpoint: 'https://evil.invalid' }; assert.throws(() => validateProductionPlan(root), /unsupported field/);
});
test('dependency cycles, invented materials and contradictory preservation are blocked', () => {
  const fixture = productionFixture(); fixture.decision.operations.push(operation('transform_waveform', { dependencies: [fixture.decision.operations[0].id] })); fixture.decision.operations[0].dependencies = [fixture.decision.operations[1].id];
  assert.throws(() => validateProductionPlan(fixture.decision), /dependency cycle/);
  const fixture2 = productionFixture(); fixture2.decision.operations[0].materialIds = ['invented']; assert.throws(() => validateProductionPlan(fixture2.decision), /unknown material/);
});
