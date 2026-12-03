import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateCompositionUnitV3 } from '../src/composition-v3.mjs';

const beat = (n, d = 1) => ({ n, d });

function fixture() {
  const planDocument = {
    title: 'Boundary fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'fixture',
      brief: 'Two adjacent units with exact transition and ending references.',
      durationSeconds: 2,
      parts: [{ id: 'lead', name: 'Lead', role: 'Pitched line', kind: 'pitched', required: true }],
      occurrences: [
        { id: 'first', name: 'First', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['lead'], harmonicIntent: 'Open.', recurringIdeaIds: [], transitionIntent: 'Carry into the next unit.' },
        { id: 'last', name: 'Last', startBeat: beat(1), durationBeats: beat(1), requiredPartIds: ['lead'], harmonicIntent: 'Resolve.', recurringIdeaIds: [], transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      ending: { occurrenceId: 'last', intent: 'End cleanly.' },
      openChoices: []
    }
  };
  const planSha256 = sha256Hex(stableJson(planDocument));
  const metadata = { schemaVersion: 1, runId: 'run-1', planRevisionId: 'revision-1', planSha256 };
  const unit = (occurrenceId, events) => ({
    ...metadata,
    occurrenceId,
    voices: [{ id: `${occurrenceId}:voice:lead`, partId: 'lead', name: 'Lead', kind: 'pitched' }],
    events: events.map(({ id, startBeat, durationBeats, kind = 'note' }) => ({
      id: `${occurrenceId}:${id}`,
      partId: 'lead',
      voiceId: `${occurrenceId}:voice:lead`,
      startBeat,
      durationBeats,
      kind,
      ...(kind === 'note' ? { midi: 60 } : {})
    })),
    harmony: [],
    motifs: [],
    grooveMap: []
  });
  const first = unit('first', [{ id: 'entry', startBeat: beat(0), durationBeats: beat(1) }]);
  first.transition = { toOccurrenceId: 'last', eventIds: ['first:entry', 'last:entry'] };
  const last = unit('last', [{ id: 'entry', startBeat: beat(0), durationBeats: beat(1) }]);
  last.ending = { intent: 'End cleanly.', eventIds: ['last:entry'] };
  return { planDocument, planRevisionId: 'revision-1', planSha256, runId: 'run-1', first, last };
}

function validate(input, unit, occurrenceId) {
  return validateCompositionUnitV3(unit, {
    planDocument: input.planDocument,
    planRevisionId: input.planRevisionId,
    planSha256: input.planSha256,
    runId: input.runId,
    occurrenceId
  });
}

test('accepts exact local terminal and pending next-entry references, plus an ending at the final unit boundary', () => {
  const input = fixture();
  assert.deepEqual(validate(input, input.first, 'first').transition.eventIds, ['first:entry', 'last:entry']);
  assert.deepEqual(validate(input, input.last, 'last').ending.eventIds, ['last:entry']);
});

test('requires the exact next occurrence entry and rejects arbitrary or unresolved transition IDs', () => {
  const input = fixture();
  const missingEntry = structuredClone(input.first);
  missingEntry.transition.eventIds = ['first:entry', 'first:other'];
  assert.throws(() => validate(input, missingEntry, 'first'), /must include the next occurrence entry last:entry/);

  const unresolvedLocal = structuredClone(input.first);
  unresolvedLocal.transition.eventIds = ['first:entry', 'first:missing', 'last:entry'];
  assert.throws(() => validate(input, unresolvedLocal, 'first'), /must resolve to authored events in this occurrence/);

  const unresolvedNext = structuredClone(input.first);
  unresolvedNext.transition.eventIds = ['first:entry', 'last:entry', 'last:other'];
  assert.throws(() => validate(input, unresolvedNext, 'first'), /must resolve to authored events in this occurrence/);

  const duplicate = structuredClone(input.first);
  duplicate.transition.eventIds = ['first:entry', 'last:entry', 'last:entry'];
  assert.throws(() => validate(input, duplicate, 'first'), /must not contain duplicate event IDs/);
});

test('requires a local transition event to reach the exact outgoing boundary', () => {
  const input = fixture();
  const unit = structuredClone(input.first);
  unit.events = [
    { ...unit.events[0], durationBeats: beat(1, 2) },
    { ...unit.events[0], id: 'first:tail', startBeat: beat(1, 2), durationBeats: beat(1, 2), kind: 'rest', midi: undefined }
  ];
  unit.transition.eventIds = ['first:entry', 'last:entry'];
  assert.throws(() => validate(input, unit, 'first'), /must include an authored event from this occurrence that reaches its exact boundary/);
});

test('ending references must be owned by the final unit and reach its exact boundary', () => {
  const input = fixture();
  const unit = structuredClone(input.last);
  unit.events = [
    { ...unit.events[0], durationBeats: beat(1, 2) },
    { ...unit.events[0], id: 'last:tail', startBeat: beat(1, 2), durationBeats: beat(1, 2), kind: 'rest', midi: undefined }
  ];
  unit.ending.eventIds = ['last:entry'];
  assert.throws(() => validate(input, unit, 'last'), /must include an authored final-occurrence event that reaches its exact boundary/);

  const foreign = structuredClone(input.last);
  foreign.ending.eventIds = ['first:entry'];
  assert.throws(() => validate(input, foreign, 'last'), /must be namespaced with last:/);
});
