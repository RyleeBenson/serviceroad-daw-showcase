import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { assembleCompositionV3, validateCompositionPlanV3 } from '../src/composition-v3.mjs';

const beat = (n, d = 1) => ({ n, d });

function onePartPlan(bpm, { partId = 'kit', occurrenceId = 'final', partName = 'Kit', occurrenceName = 'Final section' } = {}) {
  return {
    schemaVersion: 2,
    musicalPlan: {
      brief: 'A complete percussion composition.',
      style: 'Open free-text style.',
      durationSeconds: 4 * 60 / bpm,
      parts: [{ id: partId, name: partName, role: 'Carry the final pulse.', kind: 'percussion', required: true }],
      occurrences: [{
        id: occurrenceId,
        name: occurrenceName,
        startBeat: beat(0),
        durationBeats: beat(4),
        requiredPartIds: [partId],
        harmonicIntent: 'No pitched harmony.',
        recurringIdeaIds: [],
        transitionIntent: 'Stop together.'
      }],
      tempoMap: [{ atBeat: beat(0), bpm }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      ending: { occurrenceId, intent: 'End on the final beat.' },
      openChoices: []
    }
  };
}

function assembleAtTempo(bpm, ids = {}) {
  const planDocument = onePartPlan(bpm, ids);
  const planSha256 = sha256Hex(stableJson(planDocument));
  const occurrenceId = planDocument.musicalPlan.occurrences[0].id;
  const partId = planDocument.musicalPlan.parts[0].id;
  return assembleCompositionV3({
    planDocument,
    planRevisionId: 'revision-1',
    planSha256,
    runId: 'run-1',
    units: [{
      schemaVersion: 1,
      runId: 'run-1',
      planRevisionId: 'revision-1',
      planSha256,
      occurrenceId,
      voices: [{ id: `${occurrenceId}:voice:kit`, partId, name: 'Kit', kind: 'percussion' }],
      events: [{ id: `${occurrenceId}:entry`, partId, voiceId: `${occurrenceId}:voice:kit`, startBeat: beat(0), durationBeats: beat(4), kind: 'rest' }],
      harmony: [],
      motifs: [],
      grooveMap: [],
      ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: [`${occurrenceId}:entry`] }
    }]
  });
}

test('accepts dotted stable IDs while preserving the 160-character part and occurrence name contract', () => {
  const ids = { partId: 'kit.drums', occurrenceId: 'ending.1' };
  const plan = onePartPlan(120, ids);
  validateCompositionPlanV3(plan);
  const composition = assembleAtTempo(120, ids);
  assert.equal(composition.parts[0].id, 'kit.drums');
  assert.equal(composition.occurrences[0].id, 'ending.1');
  assert.equal(validateCompositionPlanV3(onePartPlan(120, { partName: 'p'.repeat(160), occurrenceName: 'o'.repeat(160) })), true);
  assert.throws(() => validateCompositionPlanV3(onePartPlan(120, { partName: 'p'.repeat(161) })), /text no longer than 160/);
  assert.throws(() => validateCompositionPlanV3(onePartPlan(120, { occurrenceName: 'o'.repeat(161) })), /text no longer than 160/);
});

test('accepts the full 10–600 BPM numeric range', () => {
  for (const bpm of [10, 10.25, 120, 120.5, 600]) {
    assert.equal(validateCompositionPlanV3(onePartPlan(bpm)), true);
  }
  for (const bpm of [9.99, 600.01, '120.5', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => validateCompositionPlanV3(onePartPlan(bpm)), /BPM value/);
  }
});

test('derives exact duration from decimal BPM without integer or floating-point rounding', () => {
  const composition = assembleAtTempo(120.5);
  assert.equal(composition.tempoMap[0].bpm, 120.5);
  assert.deepEqual(composition.durationSeconds, beat(480, 241));

  const higherPrecision = assembleAtTempo(123.456);
  assert.deepEqual(higherPrecision.durationSeconds, beat(1250, 643));
});
