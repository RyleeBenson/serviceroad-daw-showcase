import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCompositionV3Edits } from '../src/lib/composition-v3.ts';

const beat = (n, d = 1) => ({ n, d });

function composition() {
  return {
    occurrences: [{ id: 'opening' }],
    events: [
      { id: 'opening:first', occurrenceId: 'opening', partId: 'percussion', voiceId: 'opening:kit', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'low_tom', motifId: 'call' },
      { id: 'opening:repeat', occurrenceId: 'opening', partId: 'percussion', voiceId: 'opening:kit', startBeat: beat(7, 2), durationBeats: beat(1), kind: 'percussion', hitName: 'low_tom', motifId: 'call' },
      { id: 'opening:new-hit', occurrenceId: 'opening', partId: 'percussion', voiceId: 'opening:kit', startBeat: beat(7, 2), durationBeats: beat(1), kind: 'percussion', hitName: 'frame_drum' }
    ],
    motifPlacements: [
      { motifId: 'call', occurrenceId: 'opening', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['opening:first'] },
      { motifId: 'call', occurrenceId: 'opening', startBeat: beat(7, 2), durationBeats: beat(1), relation: 'repeat', eventIds: ['opening:repeat'] }
    ],
    provenance: { approvedPlanDocument: { musicalPlan: { motifs: [{ id: 'call', description: 'Work signal' }] } } }
  };
}

test('motif placement edits use exact rational start beat and resolve equivalent fractions', () => {
  const edited = applyCompositionV3Edits(composition(), [{
    type: 'update_motif_placement', motifId: 'call', occurrenceId: 'opening', startBeat: beat(14, 4), patch: { relation: 'variation' }
  }]);
  assert.deepEqual(edited.motifPlacements.map(item => item.relation), ['introduce', 'variation']);
  assert.throws(() => applyCompositionV3Edits(composition(), [{
    type: 'update_motif_placement', motifId: 'call', occurrenceId: 'opening', patch: { relation: 'development' }
  }]), /ambiguous.*include its exact startBeat/);
});

test('event motif assignment preserves existing placement membership and selects the same-onset repeat', () => {
  const source = composition();
  const edited = applyCompositionV3Edits(source, [{ type: 'update', eventId: 'opening:new-hit', patch: { motifId: 'call' } }]);
  assert.deepEqual(edited.motifPlacements[0].eventIds, ['opening:first']);
  assert.deepEqual(edited.motifPlacements[1].eventIds, ['opening:repeat', 'opening:new-hit']);
  assert.equal(edited.events.find(item => item.id === 'opening:new-hit').motifId, 'call');
  assert.deepEqual(source.motifPlacements[1].eventIds, ['opening:repeat'], 'editing keeps the source composition immutable.');
});
