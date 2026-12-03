import test from 'node:test';
import assert from 'node:assert/strict';
import { musicalPlanResponseSchema } from '../src/musical-plan-response-schema.mjs';
import {
  SEMANTIC_SOURCE_MAPPING_VERSION,
  WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION,
  semanticWholeSourceMappingInstructions
} from '../src/semantic-source-mapping.mjs';

const mappingSchema = version => musicalPlanResponseSchema({ semanticSourceMappingContext: {
  version, sources: [], sourceGroups: [{ sourceKey: 'original' }]
} }).properties.musicalPlan.properties.semanticSourceMapping;

test('whole-source authoring describes concrete numeric targets at the structured output fields', () => {
  const mapping = mappingSchema(WHOLE_SEMANTIC_SOURCE_MAPPING_VERSION);
  const targets = mapping.properties.stages.items.properties.targets.properties;
  for (const dimension of ['rhythm', 'tempo', 'articulation', 'intensity']) {
    const range = targets[dimension];
    assert.equal(typeof range.description, 'string');
    assert.match(range.description, /Concrete/);
    assert.equal(range.properties.minimum.type, 'number');
    assert.equal(range.properties.maximum.type, 'number');
    assert.equal(range.properties.intent.type, 'string');
    // Numeric min/max JSON Schema keywords are unsupported by Azure strict mode.
    assert.equal(Object.hasOwn(range.properties.minimum, 'minimum'), false);
    assert.equal(Object.hasOwn(range.properties.maximum, 'maximum'), false);
  }
  assert.match(targets.tempo.description, /tempoMap/);
  assert.match(targets.tempo.description, /never zero/);
  assert.match(targets.intensity.description, /written silence/);
  assert.match(semanticWholeSourceMappingInstructions, /EVERY stage/);
  assert.match(semanticWholeSourceMappingInstructions, /Never output all four target ranges as 0–0/);
  assert.match(semanticWholeSourceMappingInstructions, /destination beat ranges/);
  assert.match(semanticWholeSourceMappingInstructions, /development directions/);
});

test('historical per-window schema does not acquire a new target contract', () => {
  const mapping = mappingSchema(SEMANTIC_SOURCE_MAPPING_VERSION);
  const targets = mapping.properties.stages.items.properties.targets.properties;
  for (const range of Object.values(targets)) assert.equal(Object.hasOwn(range, 'description'), false);
});
