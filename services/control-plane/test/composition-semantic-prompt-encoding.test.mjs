import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decodeCompositionEventTable } from '../src/composition-event-table.mjs';
import { encodeCompositionSemanticRepairPrompt } from '../src/composition-semantic-prompt-encoding.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const retainedStartedPath = fileURLToPath(new URL(
  '../work/composition-provider-evidence/95d13fb8-659d-4df0-8e7e-48ef4954c199/5421f69d-a385-495a-9d4f-d1f85269f29d/started.json',
  import.meta.url
));

function rational(n, d = 1) {
  const gcd = (a, b) => b ? gcd(b, a % b) : Math.abs(a) || 1;
  const div = gcd(n, d);
  return { n: n / div, d: d / div };
}

function add(left, right) {
  return rational(left.n * right.d + right.n * left.d, left.d * right.d);
}

function subtract(left, right) {
  return add(left, { n: -right.n, d: right.d });
}

function decodeWholeScoreEvents(input) {
  if (input.wholeScore.eventTable) return decodeCompositionEventTable(input.wholeScore.eventTable);
  return input.wholeScore.events;
}

function reconstructUnit(compactUnit, sourceEvents) {
  const { eventsRef, ...metadata } = compactUnit;
  assert.ok(eventsRef);
  const events = eventsRef.eventIndices.map(index => {
    const event = structuredClone(sourceEvents[index]);
    assert.equal(event.occurrenceId, eventsRef.occurrenceId);
    event.startBeat = subtract(event.startBeat, eventsRef.occurrenceOffset.startBeat);
    return event;
  });
  return { ...metadata, events };
}

async function loadRetainedInput(t) {
  let raw;
  try { raw = JSON.parse(await readFile(retainedStartedPath, 'utf8')); }
  catch { t.skip('the retained provider started receipt is unavailable in this checkout'); return null; }
  assert.equal(raw.eventType, 'started');
  assert.equal(raw.payloadSha256, hash(raw.payload));
  return raw.payload.input;
}

test('actual retained semantic input compacts losslessly by more than 25 percent', async t => {
  const input = await loadRetainedInput(t);
  if (!input) return;
  const original = structuredClone(input);
  const compact = encodeCompositionSemanticRepairPrompt(input);
  const events = decodeWholeScoreEvents(input);
  const beforeBytes = Buffer.byteLength(stableJson(input));
  const afterBytes = Buffer.byteLength(stableJson(compact));

  assert.equal(compact.promptEncodingVersion, 2);
  assert.ok((beforeBytes - afterBytes) / beforeBytes > 0.25, `${beforeBytes} -> ${afterBytes} bytes`);
  assert.equal(stableJson(input), stableJson(original), 'encoding must not mutate the retained request input');
  assert.equal(stableJson(encodeCompositionSemanticRepairPrompt(input)), stableJson(compact), 'encoding is deterministic');
  assert.throws(() => encodeCompositionSemanticRepairPrompt(compact), error => error.code === 'composition_semantic_prompt_invalid', 'already-encoded input must go through its version-aware validator');

  for (const key of [
    'approvedPlan', 'planSha256', 'referenceSetSha256', 'exactSourceLocks', 'authenticatedSourceProofs',
    'musicalReferenceContext', 'run', 'sourceCompositionSha256', 'sourcePlanConformanceSha256',
    'fullUnitSetSha256', 'wholeScore', 'wholeScoreEncoding', 'failedRequirements'
  ]) assert.equal(stableJson(compact[key]), stableJson(input[key]), `${key} stays exact`);

  const targetUnits = [
    ['baselineUnit', input.target.baselineUnit],
    ['previousUnit', input.target.previousUnit],
    ['nextUnit', input.target.nextUnit]
  ];
  for (const [key, originalUnit] of targetUnits) {
    if (!originalUnit) continue;
    const compactUnit = compact.target[key];
    assert.equal('events' in compactUnit, false, `${key} does not repeat event bodies`);
    assert.equal(compactUnit.eventsRef.source, input.wholeScore.eventTable ? 'wholeScore.eventTable' : 'wholeScore.events');
    assert.equal(compactUnit.eventsRef.unitSha256, hash(originalUnit));
    assert.equal(compactUnit.eventsRef.unitEventsSha256, hash(originalUnit.events));
    assert.equal(compactUnit.eventsRef.eventCount, originalUnit.events.length);
    assert.equal(compactUnit.eventsRef.occurrenceId, originalUnit.occurrenceId);
    const { events: _events, ...originalMetadata } = originalUnit;
    const { eventsRef: _eventsRef, ...compactMetadata } = compactUnit;
    assert.equal(stableJson(compactMetadata), stableJson(originalMetadata), `${key} keeps every non-event unit field`);
    assert.equal(stableJson(reconstructUnit(compactUnit, events)), stableJson(originalUnit), `${key} reconstructs the exact authored unit`);
  }
  assert.equal(compact.target.baselineUnitSha256, input.target.baselineUnitSha256, 'the retained baseline SHA remains exact');

  const originalRows = input.wholePlanConformance.assessment.requirementAssessments;
  const compactRows = compact.wholePlanConformance.assessment.requirementAssessments;
  assert.deepEqual(compactRows.filter(row => row.status !== 'pass'), originalRows.filter(row => row.status !== 'pass'), 'negative rows remain untouched');
  for (let index = 0; index < originalRows.length; index++) {
    const originalRow = originalRows[index], compactRow = compactRows[index];
    if (originalRow.status !== 'pass') continue;
    const { eventIds, ...originalMetadata } = originalRow;
    const { eventIdsRef, ...compactMetadata } = compactRow;
    assert.equal(stableJson(compactMetadata), stableJson(originalMetadata), `passing row ${index} retains verdict and reason`);
    assert.ok(eventIdsRef);
    assert.deepEqual(eventIdsRef.eventIndices.map(eventIndex => events[eventIndex].id), eventIds);
    assert.equal(eventIdsRef.eventIdsSha256, hash(eventIds));
  }

  assert.equal(stableJson(compact.motifVocabulary.planMotifs), stableJson(input.motifVocabulary.planMotifs));
  assert.equal(stableJson(compact.motifVocabulary.sharedPaletteMotifs), stableJson(input.motifVocabulary.sharedPaletteMotifs));
  const scorePlacements = input.wholeScore.motifPlacements;
  let refs = 0;
  for (const [index, placement] of compact.motifVocabulary.establishedPlacements.entries()) {
    const reference = placement.motifPlacementRef;
    if (!reference) {
      assert.equal(stableJson(placement), stableJson(input.motifVocabulary.establishedPlacements[index]));
      continue;
    }
    refs++;
    const source = scorePlacements[reference.index];
    assert.equal(reference.source, 'wholeScore.motifPlacements');
    const local = structuredClone(source);
    local.startBeat = subtract(local.startBeat, reference.occurrenceOffset.startBeat);
    assert.equal(stableJson(local), stableJson(input.motifVocabulary.establishedPlacements[index]));
    assert.equal(reference.placementSha256, hash(local));
  }
  assert.ok(refs > 0, 'authored motif placement bodies already present in the score are referenced');
});

test('stale event bodies and unknown passing citations fail closed', async t => {
  const input = await loadRetainedInput(t);
  if (!input) return;
  const alteredUnit = structuredClone(input);
  alteredUnit.target.baselineUnit.events[0].midi++;
  assert.throws(() => encodeCompositionSemanticRepairPrompt(alteredUnit), error => error.code === 'composition_semantic_prompt_invalid');

  const alteredCitation = structuredClone(input);
  const passing = alteredCitation.wholePlanConformance.assessment.requirementAssessments.find(row => row.status === 'pass');
  passing.eventIds[0] = 'invented:event';
  assert.throws(() => encodeCompositionSemanticRepairPrompt(alteredCitation), error => error.code === 'composition_semantic_prompt_invalid');
});
