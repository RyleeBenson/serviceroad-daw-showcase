import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { compileCompositionBoundaryReceipts } from '../src/composition-boundary-receipts.mjs';

const beat = (n, d = 1) => ({ n, d });

function fixture() {
  const planDocument = {
    schemaVersion: 2,
    musicalPlan: {
      parts: [
        { id: 'piano', name: 'Piano', role: 'harmony and melody', kind: 'pitched', required: true },
        { id: 'bass', name: 'Bass', role: 'low line', kind: 'pitched', required: true }
      ],
      occurrences: [
        { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(5, 2), requiredPartIds: ['piano', 'bass'], transitionIntent: 'Carry the piano pickup into the answer.' },
        { id: 'answer', name: 'Answer', startBeat: beat(5, 2), durationBeats: beat(3, 2), requiredPartIds: ['piano', 'bass'], transitionIntent: '' }
      ],
      ending: { occurrenceId: 'answer', intent: 'Resolve and release together.' }
    }
  };
  const unit = (occurrenceId, events, extra) => ({ schemaVersion: 1, occurrenceId, voices: [], events, harmony: [], motifs: [], grooveMap: [], ...extra });
  const event = (occurrenceId, suffix, partId, startBeat, durationBeats, kind = 'rest') => ({
    id: `${occurrenceId}:${suffix}`, occurrenceId, partId, voiceId: `${occurrenceId}:${partId}:voice`, startBeat, durationBeats, kind,
    ...(kind === 'note' ? { midi: 60 } : {})
  });
  const opening = unit('opening', [
    event('opening', 'entry', 'piano', beat(0), beat(1, 2), 'note'),
    event('opening', 'piano-end', 'piano', beat(1, 2), beat(2)),
    event('opening', 'bass-end', 'bass', beat(0), beat(5, 2), 'note')
  ], { transition: { toOccurrenceId: 'answer', intent: 'Carry the piano pickup into the answer.', eventIds: [] } });
  const answer = unit('answer', [
    event('answer', 'entry', 'piano', beat(0), beat(1, 2), 'note'),
    event('answer', 'piano-end', 'piano', beat(1, 2), beat(1)),
    event('answer', 'bass-end', 'bass', beat(0), beat(3, 2), 'note')
  ], { ending: { occurrenceId: 'answer', intent: 'Resolve and release together.', eventIds: [] } });
  return { planDocument, units: [opening, answer] };
}

function stripReceiptIds(unit) {
  return {
    ...unit,
    ...(unit.transition ? { transition: { ...unit.transition, eventIds: [] } } : {}),
    ...(unit.ending ? { ending: { ...unit.ending, eventIds: [] } } : {})
  };
}

test('compiles exact source-end and known next-entry receipts without changing authored unit payloads', () => {
  const input = fixture();
  const before = structuredClone(input.units);
  const result = compileCompositionBoundaryReceipts(input);

  assert.deepEqual(input.units, before, 'the caller-owned units remain unchanged');
  assert.deepEqual(result.compiledUnits[0].transition.eventIds, [
    'opening:piano-end', 'opening:bass-end', 'answer:entry'
  ]);
  assert.deepEqual(result.compiledUnits[1].ending.eventIds, ['answer:piano-end', 'answer:bass-end']);
  assert.deepEqual(stripReceiptIds(result.compiledUnits[0]), stripReceiptIds(before[0]));
  assert.deepEqual(stripReceiptIds(result.compiledUnits[1]), stripReceiptIds(before[1]));
  assert.deepEqual(result.audit.transitions[0].sourceBoundary, {
    localBeat: beat(5, 2), globalBeat: beat(5, 2)
  });
  assert.deepEqual(result.audit.transitions[0].sourceTerminalEventIds, ['opening:piano-end', 'opening:bass-end']);
  assert.deepEqual(result.audit.transitions[0].addedEventIds, ['opening:piano-end', 'opening:bass-end', 'answer:entry']);
  assert.deepEqual(result.audit.transitions[0].nextEntry, {
    eventId: 'answer:entry', expectedLocalBeat: beat(0), status: 'resolved', authoredLocalBeat: beat(0)
  });
  assert.deepEqual(result.audit.endings[0].sourceBoundary, {
    localBeat: beat(3, 2), globalBeat: beat(4)
  });
  assert.deepEqual(result.audit.endings[0].addedEventIds, ['answer:piano-end', 'answer:bass-end']);
  assert.equal(result.audit.originalUnitsSha256, sha256Hex(stableJson(before)));
  assert.equal(result.audit.compiledUnitsSha256, sha256Hex(stableJson(result.compiledUnits)));
  assert.equal(result.audit.units[0].originalPayloadSha256, result.audit.units[0].compiledPayloadSha256);
  assert.equal(result.audit.units[1].originalPayloadSha256, result.audit.units[1].compiledPayloadSha256);
});

test('repairs only missing receipts and marks an absent next unit as a pending exact entry', () => {
  const input = fixture();
  input.units[0].transition.eventIds = ['opening:piano-end'];
  const result = compileCompositionBoundaryReceipts({ planDocument: input.planDocument, units: input.units.slice(0, 1) });
  assert.deepEqual(result.compiledUnits[0].transition.eventIds, ['opening:piano-end', 'answer:entry']);
  assert.deepEqual(result.audit.transitions[0].addedEventIds, ['answer:entry']);
  assert.equal(result.audit.transitions[0].nextEntry.status, 'pending-prefix');
  assert.equal(result.audit.endings.length, 0);

  const repeated = compileCompositionBoundaryReceipts({ planDocument: input.planDocument, units: result.compiledUnits });
  assert.deepEqual(repeated.compiledUnits, result.compiledUnits, 'compilation is idempotent once the exact pointers exist');
  assert.deepEqual(repeated.audit.transitions[0].addedEventIds, []);

  const complete = fixture();
  const fullCompilation = compileCompositionBoundaryReceipts(complete);
  const fullRepeat = compileCompositionBoundaryReceipts({ planDocument: complete.planDocument, units: fullCompilation.compiledUnits });
  assert.deepEqual(fullRepeat.compiledUnits, fullCompilation.compiledUnits);
  assert.deepEqual(fullRepeat.audit.endings[0].addedEventIds, []);
});

test('rejects unknown, duplicate, and wrong-occurrence transition references', () => {
  const bad = [
    unit => { unit.transition.eventIds = ['opening:missing']; },
    unit => { unit.transition.eventIds = ['opening:piano-end', 'opening:piano-end']; },
    unit => { unit.transition.eventIds = ['answer:bass-end']; }
  ];
  for (const change of bad) {
    const input = fixture();
    change(input.units[0]);
    assert.throws(() => compileCompositionBoundaryReceipts(input), error => error.code === 'invalid_plan');
  }
});

test('preserves valid nonterminal context pointers and adds exact terminal pointers', () => {
  const input = fixture();
  input.units[0].transition.eventIds = ['opening:entry'];
  const result = compileCompositionBoundaryReceipts(input);
  assert.deepEqual(result.compiledUnits[0].transition.eventIds, [
    'opening:entry', 'opening:piano-end', 'opening:bass-end', 'answer:entry'
  ]);
  assert.deepEqual(result.audit.transitions[0].originalEventIds, ['opening:entry']);
  assert.deepEqual(result.audit.transitions[0].addedEventIds, ['opening:piano-end', 'opening:bass-end', 'answer:entry']);
});

test('rejects a known next entry that does not begin at local beat zero and a missing required-part terminal', () => {
  const wrongEntry = fixture();
  wrongEntry.units[1].events[0].startBeat = beat(1, 2);
  assert.throws(() => compileCompositionBoundaryReceipts(wrongEntry), error => error.code === 'invalid_plan');

  const missingTerminal = fixture();
  missingTerminal.units[0].events = missingTerminal.units[0].events.filter(event => event.id !== 'opening:bass-end');
  assert.throws(() => compileCompositionBoundaryReceipts(missingTerminal), error => error.code === 'invalid_plan');

  const missingKnownEntry = fixture();
  missingKnownEntry.units[1].events[0].id = 'answer:lead-in';
  assert.throws(() => compileCompositionBoundaryReceipts(missingKnownEntry), error => error.code === 'invalid_plan');
});

test('rejects out-of-order units and mismatched transition or ending identities', () => {
  const outOfOrder = fixture();
  assert.throws(() => compileCompositionBoundaryReceipts({ planDocument: outOfOrder.planDocument, units: [...outOfOrder.units].reverse() }), error => error.code === 'invalid_plan');

  const wrongTransition = fixture();
  wrongTransition.units[0].transition.toOccurrenceId = 'not-the-answer';
  assert.throws(() => compileCompositionBoundaryReceipts(wrongTransition), error => error.code === 'invalid_plan');

  const wrongEnding = fixture();
  wrongEnding.units[1].ending.eventIds = ['opening:piano-end'];
  assert.throws(() => compileCompositionBoundaryReceipts(wrongEnding), error => error.code === 'invalid_plan');
});
