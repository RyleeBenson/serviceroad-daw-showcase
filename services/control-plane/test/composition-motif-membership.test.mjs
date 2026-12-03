import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateCompositionUnitV3 } from '../src/composition-v3.mjs';

const beat = (n, d = 1) => ({ n, d });

function fixture({ placementEventIds = ['chorus_1:lead-b3-hook-1'], placementStartBeat = beat(0) } = {}) {
  const planDocument = {
    schemaVersion: 2,
    title: 'Motif membership fixture',
    musicalPlan: {
      style: 'heavy rock',
      brief: 'A lead motif with a clear ending.',
      parts: [{ id: 'lead', name: 'Lead', role: 'Lead guitar', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'chorus_1', name: 'Chorus', startBeat: beat(0), durationBeats: beat(4),
        requiredPartIds: ['lead'], recurringIdeaIds: [], harmonicIntent: '', transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: 'signal_hook', description: 'A short descending hook.' }],
      lyrics: [],
      ending: { occurrenceId: 'chorus_1', intent: 'End together.' },
      openChoices: []
    }
  };
  const planRevisionId = 'revision-membership';
  const runId = 'run-membership';
  const planSha256 = sha256Hex(stableJson(planDocument));
  const unit = {
    schemaVersion: 1,
    runId,
    planRevisionId,
    planSha256,
    occurrenceId: 'chorus_1',
    voices: [{ id: 'chorus_1:lead', partId: 'lead', name: 'Lead', kind: 'pitched' }],
    events: [
      { id: 'chorus_1:entry', partId: 'lead', voiceId: 'chorus_1:lead', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 },
      { id: 'chorus_1:lead-b3-hook-1', partId: 'lead', voiceId: 'chorus_1:lead', startBeat: beat(1), durationBeats: beat(1), kind: 'note', midi: 64, motifId: 'signal_hook' },
      { id: 'chorus_1:rest', partId: 'lead', voiceId: 'chorus_1:lead', startBeat: beat(2), durationBeats: beat(2), kind: 'rest' }
    ],
    harmony: [],
    motifs: placementEventIds === null ? [] : [{
      motifId: 'signal_hook', startBeat: placementStartBeat, durationBeats: beat(1),
      relation: 'introduce', eventIds: placementEventIds
    }],
    grooveMap: [],
    ending: { intent: 'End together.', eventIds: ['chorus_1:rest'] }
  };
  const context = { planDocument, planRevisionId, planSha256, runId, occurrenceId: 'chorus_1' };
  return { unit, context };
}

test('rejects an event motif ID with no motif placement before a unit can be retained', () => {
  const input = fixture({ placementEventIds: null });
  const before = structuredClone(input.unit);

  assert.throws(
    () => validateCompositionUnitV3(input.unit, input.context),
    /event chorus_1:lead-b3-hook-1 declares motif signal_hook without a matching motif placement/
  );
  assert.deepEqual(input.unit, before);
});

test('rejects a same-motif placement that does not link the declaring event', () => {
  const input = fixture({ placementEventIds: ['chorus_1:entry'] });

  assert.throws(
    () => validateCompositionUnitV3(input.unit, input.context),
    /event chorus_1:lead-b3-hook-1 declares motif signal_hook without a matching motif placement/
  );
});

test('accepts an event when a matching motif placement names that exact event', () => {
  const input = fixture({ placementStartBeat: beat(1) });
  const unit = validateCompositionUnitV3(input.unit, input.context);

  assert.equal(unit.events.find(event => event.id === 'chorus_1:lead-b3-hook-1').motifId, 'signal_hook');
  assert.deepEqual(unit.motifs[0].eventIds, ['chorus_1:lead-b3-hook-1']);
});
