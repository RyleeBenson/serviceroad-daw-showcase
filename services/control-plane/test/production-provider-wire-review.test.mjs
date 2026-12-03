// Independent adversarial fixtures; no credentials, provider calls or real audio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { productionFixture } from './fixtures/production-fixture.mjs';
import { productionDecisionResponseSchema } from '../src/production-decision.mjs';
import { createProductionHandleMap, productionHandleCatalog, encodeProductionHandleCandidate, expandProductionHandleCandidate } from '../src/production-handles.mjs';
import { createProductionWireProfile, inspectProductionWireSchema, preflightProductionWireSchema, prepareProductionProviderRequest, encodeProductionWireCandidate, expandProductionWireCandidate } from '../src/production-provider-wire.mjs';
import { invokePhaseALuna } from '../src/phase-a-provider.mjs';

const target = { endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1', deployment: 'serviceroad-coproducer-luna', model: 'gpt-6-luna', modelVersion: '2026-09-22' };
const profile = createProductionWireProfile(target);
const object = properties => ({ type: 'object', properties, additionalProperties: false, required: Object.keys(properties) });

test('unknown keywords and constraints hidden beside references/unions block before provider admission', () => {
  assert.throws(() => preflightProductionWireSchema(object({ field: { type: 'string', customConstraint: true } }), profile), { code: 'production_wire_schema_unsupported' });
  for (const constrained of [
    { $ref: '#/$defs/text', const: 'required-value' },
    { anyOf: [{ type: 'string' }, { type: 'null' }], maxLength: 3 },
    { anyOf: [{ type: 'string' }], unknownConstraint: true }
  ]) {
    const schema = productionDecisionResponseSchema();
    schema.$defs = { ...(schema.$defs ?? {}), text: { type: 'string' } };
    schema.properties.intent.properties.requestedOutcome = constrained;
    assert.throws(() => prepareProductionProviderRequest({ instructions: 'Fixture', input: {}, schema, profile }), { code: 'production_wire_invalid' });
  }
  const schema = productionDecisionResponseSchema();
  schema.properties.operations.items.anyOf[0].properties.parameters.unknownConstraint = true;
  assert.throws(() => prepareProductionProviderRequest({ instructions: 'Fixture', input: {}, schema, profile }), /Unsupported canonical schema keyword/);
});

test('nullable objects count toward the resolved depth and retain strict required/additional fields', () => {
  let child = { type: 'string' };
  for (let i = 0; i < 5; i++) child = { ...object({ child }), type: ['object', 'null'] };
  const schema = object({ child });
  assert.equal(inspectProductionWireSchema(schema).objectDepth, 6);
  assert.throws(() => preflightProductionWireSchema(schema, profile), { code: 'production_wire_schema_unsupported' });
  const loose = object({ child: { type: ['object', 'null'], properties: { value: { type: 'string' } }, required: [], additionalProperties: false } });
  assert.throws(() => inspectProductionWireSchema(loose), /exactly its required/);
});

test('v2 executable composition parameters roundtrip with exact server root binding and nullable note patches', () => {
  const fixture = productionFixture(), source = { ...fixture.source, attemptId: '01234567-89ab-4cde-8fab-0123456789ab' };
  const map = createProductionHandleMap(source), candidate = structuredClone(fixture.decision);
  delete candidate.schemaVersion; delete candidate.binding; delete candidate.intent.ownerBriefReference;
  const event = source.document.composition.events[0];
  candidate.operations[0].kind = 'edit_composition';
  candidate.operations[0].parameters = { schemaVersion: 2, baseRevisionId: map.binding.baseRevisionId,
    planHash: map.binding.planHash, compositionHash: map.binding.compositionHash,
    commands: [{ type: 'edit_rational_composition', occurrenceId: event.occurrenceId, partId: event.partId,
      allowedChanges: ['dynamics'], changes: [{ eventId: event.id, midi: null, pitchesMidi: null, startBeat: null, durationBeats: null, velocity: 72 }] }] };
  const handles = encodeProductionHandleCandidate(candidate, map), schema = productionDecisionResponseSchema({ handleCatalog: productionHandleCatalog(map) });
  for (const key of ['baseRevisionId', 'planHash', 'compositionHash']) assert.equal(Object.hasOwn(handles.operations[0].parameters, key), false);
  const raw = encodeProductionWireCandidate(handles, { schema, profile });
  const expanded = expandProductionWireCandidate(raw, { schema, profile });
  const canonical = expandProductionHandleCandidate(expanded, { ...source, map });
  assert.deepEqual(canonical.operations[0].parameters, candidate.operations[0].parameters);
  for (const key of ['baseRevisionId', 'planHash', 'compositionHash']) {
    const forged = structuredClone(expanded);
    forged.operations[0].parameters[key] = map.binding[key];
    assert.throws(() => expandProductionHandleCandidate(forged, { ...source, map }), /server-owned/);
  }
});

test('wire limits account for emitted enums/string and byte budgets independently', () => {
  for (const schema of [
    object({ value: { type: 'string', enum: Array.from({ length: 251 }, (_, i) => `${i}-` + 'x'.repeat(60)) } }),
    object({ value: { type: 'string', const: 'x'.repeat(120001) } }),
    { ...object({ value: { type: 'string' } }), description: 'x'.repeat(262145) }
  ]) assert.throws(() => preflightProductionWireSchema(schema, profile), { code: 'production_wire_schema_unsupported' });
});

test('external cancellation during final deployment verification prevents inference and retains no-dispatch evidence', async () => {
  const controller = new AbortController();
  let fetched = 0, released = 0;
  const schema = productionDecisionResponseSchema();
  const prepared = prepareProductionProviderRequest({ instructions: 'Fixture', input: {}, schema, profile });
  await assert.rejects(invokePhaseALuna({ ...prepared, wireProfile: profile, signal: controller.signal }, {
    ...target, credential: { getToken: async () => ({ token: 'fixture' }) },
    acquireSlot: async () => async () => { released++; },
    verifyDeployment: async () => { controller.abort(); return { model: target.model, version: target.modelVersion, checkedAt: Date.now() }; },
    fetchImpl: async () => { fetched++; throw new Error('must not fetch'); }
  }), error => error.name === 'AbortError' && error.details.evidence.outcome === 'not_dispatched');
  assert.equal(fetched, 0); assert.equal(released, 1);
});
