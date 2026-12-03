import test from 'node:test';
import assert from 'node:assert/strict';
import { productionDecisionResponseSchema, PRODUCTION_OPERATIONS } from '../src/production-decision.mjs';
import { createProductionHandleMap, productionHandleCatalog, encodeProductionHandleCandidate, expandProductionHandleCandidate } from '../src/production-handles.mjs';
import { productionFixture } from './fixtures/production-fixture.mjs';
import { createProductionWireProfile, productionWireSchema, inspectProductionWireSchema, preflightProductionWireSchema, prepareProductionProviderRequest, encodeProductionWireCandidate, expandProductionWireCandidate, assertProductionWireDeployment } from '../src/production-provider-wire.mjs';
import { invokePhaseALuna } from '../src/phase-a-provider.mjs';

const target = { endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1', deployment: 'serviceroad-coproducer-luna', model: 'gpt-6-luna', modelVersion: 'fixture-2026-10-07' };
const profile = createProductionWireProfile(target);
function fixture() {
  const f = productionFixture(), source = { ...f.source, attemptId: '01234567-89ab-4cde-8fab-0123456789ab' }, map = createProductionHandleMap(source);
  const candidate = structuredClone(f.decision); delete candidate.schemaVersion; delete candidate.binding; delete candidate.intent.ownerBriefReference;
  const handles = encodeProductionHandleCandidate(candidate, map), schema = productionDecisionResponseSchema({ handleCatalog: productionHandleCatalog(map) });
  return { source, map, handles, candidate, schema, profile };
}
const change = (value, edit) => { const copied = structuredClone(value); edit(copied); return copied; };

test('normalized producer schema fits pinned Azure limits including empty and large score contexts', () => {
  for (const compositionCatalog of [null, { partIds: [], eventIds: [] }, { partIds: ['vocal'], eventIds: Array.from({ length: 5000 }, (_, i) => `event-${i}`) }]) {
    const canonical = productionDecisionResponseSchema({ compositionCatalog }), before = JSON.stringify(canonical), schema = productionWireSchema(canonical), result = preflightProductionWireSchema(schema, profile);
    assert.ok(result.propertyCount <= 100); assert.ok(result.objectDepth <= 5); assert.deepEqual(result.unsupportedKeywords, []);
    assert.equal(JSON.stringify(canonical), before); assert.equal(result.liveDeploymentQualified, false);
    assert.deepEqual(schema.properties.operations.items.properties.kind.enum, PRODUCTION_OPERATIONS);
  }
});

test('complete canonical context is preserved while parameter tree expands losslessly before handle admission', () => {
  const f = fixture(), raw = encodeProductionWireCandidate(f.handles, f), serialized = JSON.stringify(raw), expanded = expandProductionWireCandidate(raw, f);
  assert.deepEqual(expanded, f.handles); assert.equal(JSON.stringify(raw), serialized);
  assert.deepEqual(expandProductionHandleCandidate(expanded, { ...f.source, map: f.map }), { ...f.candidate, operations: f.candidate.operations.map(op => ({ ...op, id: 'o1' })) });
  const input = { ownerBrief: 'Keep the supplied words', composition: f.source.document.composition }, prepared = prepareProductionProviderRequest({ instructions: 'Choose operations', input, schema: f.schema, profile });
  assert.deepEqual(prepared.input.composition, input.composition); assert.deepEqual(prepared.input.wireContract.canonicalSchema, f.schema); assert.equal(prepared.contractVersion, 3);
});

test('all operation families and empty parameter objects retain their typed shape, without stringifying commands', () => {
  const f = fixture();
  for (const kind of PRODUCTION_OPERATIONS) {
    const candidate = structuredClone(f.handles), op = candidate.operations[0]; op.kind = kind;
    op.parameters = kind === 'generate_from_score' ? { selectedPartIds: ['vocal'], purpose: 'vocal', projectionAcknowledged: true } : kind === 'edit_composition' ? { partIds: [], eventIds: [] } : ['arrange_existing_assets', 'place_original_audio'].includes(kind) ? { operations: [] } : kind === 'use_reference_traits' ? { traits: [], acknowledgedAdvisory: true } : {};
    const wire = encodeProductionWireCandidate(candidate, f); assert.deepEqual(expandProductionWireCandidate(wire, f), candidate);
    assert.equal(wire.parameterNodes[0].kind, 'object'); assert.equal(wire.parameterNodes[0].stringValue, null);
  }
});

test('schema preflight rejects excess properties, resolved depth, unsupported keywords and maximal oversized catalogs before dispatch', () => {
  const obj = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const wide = obj(Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['field' + i, { type: 'string' }])));
  assert.throws(() => preflightProductionWireSchema(wide, profile), { code: 'production_wire_schema_unsupported' });
  let deep = obj({ leaf: { type: 'string' } }); for (let i = 0; i < 5; i++) deep = obj({ child: deep });
  assert.throws(() => preflightProductionWireSchema(deep, profile), { code: 'production_wire_schema_unsupported' });
  const referenced = obj({ child: { $ref: '#/$defs/deep' } }); referenced.$defs = { deep };
  assert.equal(inspectProductionWireSchema(referenced).objectDepth, 7);
  assert.throws(() => preflightProductionWireSchema(obj({ field: { type: 'string', pattern: '^x' } }), profile), { code: 'production_wire_schema_unsupported' });
  assert.throws(() => preflightProductionWireSchema(obj({ field: { type: 'string', enum: Array.from({ length: 1001 }, (_, i) => `e${i}`) } }), profile), { code: 'production_wire_schema_unsupported' });
  const cyclic = obj({ value: { $ref: '#/$defs/again' } }); cyclic.$defs = { again: obj({ next: { $ref: '#/$defs/again' } }) };
  assert.throws(() => inspectProductionWireSchema(cyclic), /Recursive/);
});

test('malformed parameter graphs cannot overwrite, pollute, hide nodes or weaken canonical typed validation', () => {
  const f = fixture(), wire = encodeProductionWireCandidate(f.handles, f);
  const edits = [
    x => x.parameterNodes.push(structuredClone(x.parameterNodes[0])),
    x => { x.parameterNodes[1].operationId = 'invented'; },
    x => { x.parameterNodes[1].path = ['__proto__']; },
    x => { x.parameterNodes.reverse(); },
    x => { x.parameterNodes[0].kind = 'string'; x.parameterNodes[0].stringValue = '{}'; },
    x => { x.parameterNodes[0].numberValue = 1; },
    x => { x.parameterNodes = []; },
    x => { x.operations[0].parameters = {}; },
    x => { x.parameterNodes.find(n => n.path.join('/') === 'purpose').stringValue = 'arbitrary'; },
    x => { x.parameterNodes.find(n => n.path.join('/') === 'selectedPartIds/0').path[1] = '10000000'; }
  ];
  for (const edit of edits) assert.throws(() => expandProductionWireCandidate(change(wire, edit), f), { code: 'production_wire_invalid' });
  assert.equal({}.polluted, undefined);
});

test('unsupported empty-catalog keywords removed from wire still enforce exact empty catalogs after expansion', () => {
  const f = fixture(), schema = productionDecisionResponseSchema({ compositionCatalog: { partIds: [], eventIds: [] } });
  const candidate = structuredClone(f.candidate); candidate.operations[0].parameters.selectedPartIds = [];
  const wire = encodeProductionWireCandidate(candidate, { schema, profile });
  wire.operations[0].compositionTargets = ['invented-event'];
  assert.throws(() => expandProductionWireCandidate(wire, { schema, profile }), /canonical/);
});

test('wire profile changes cannot inherit the deployment version or silently accept a different endpoint', () => {
  assert.throws(() => createProductionWireProfile({ ...target, modelVersion: '' }), { code: 'production_wire_profile_required' });
  assert.throws(() => createProductionWireProfile({ ...target, endpoint: 'https://other.invalid/openai/v1' }), { code: 'production_wire_profile_required' });
  assert.throws(() => assertProductionWireDeployment(profile, { ...target, version: 'different' }), { code: 'production_wire_profile_required' });
  assert.throws(() => preflightProductionWireSchema(productionWireSchema(fixture().schema), { ...profile, compiler: 'different' }), { code: 'production_wire_profile_required' });
});

test('final provider verification refuses changed exact model version without inference and retains no-dispatch evidence', async () => {
  let fetched = 0, released = 0;
  await assert.rejects(invokePhaseALuna({ ...prepareProductionProviderRequest({ instructions: 'Fixture only', input: {}, schema: fixture().schema, profile }), wireProfile: profile }, {
    ...target, credential: { getToken: async () => ({ token: 'fixture-token' }) }, verifyDeployment: async () => ({ model: target.model, version: 'changed', checkedAt: Date.now() }), acquireSlot: async () => async () => { released++; }, fetchImpl: async () => { fetched++; throw new Error('must not dispatch'); }
  }), error => error.code === 'production_wire_profile_required' && error.details.evidence.outcome === 'not_dispatched');
  assert.equal(fetched, 0); assert.equal(released, 1);
});
