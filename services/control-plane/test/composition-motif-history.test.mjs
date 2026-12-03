import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateCompositionUnitV3, validateCompositionUnitMotifHistoryV3 } from '../src/composition-v3.mjs';

const beat = (n, d = 1) => ({ n, d });
const runId = 'run-motif-history';
const planRevisionId = 'revision-motif-history';

function planFor(occurrenceIds = ['theme-a', 'theme-b']) {
  let start = 0;
  const occurrences = occurrenceIds.map((id, index) => {
    const occurrence = {
      id,
      name: id,
      startBeat: beat(start),
      durationBeats: beat(4),
      requiredPartIds: ['percussion'],
      recurringIdeaIds: [],
      harmonicIntent: '',
      transitionIntent: ''
    };
    start += 4;
    return occurrence;
  });
  return {
    title: 'Motif history fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'percussion',
      brief: 'A short arrangement with a motif that returns.',
      parts: [{ id: 'percussion', name: 'Percussion', role: 'Pattern', kind: 'percussion', required: true }],
      occurrences,
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: 'shaker_322', description: 'A short shaker rhythm.' }],
      lyrics: [],
      ending: { occurrenceId: occurrenceIds.at(-1), intent: 'End cleanly.' },
      openChoices: []
    }
  };
}

function unitFor(planDocument, occurrenceId, motifs = []) {
  const planSha256 = sha256Hex(stableJson(planDocument));
  const occurrence = planDocument.musicalPlan.occurrences.find(item => item.id === occurrenceId);
  const voiceId = `${occurrenceId}:voice:hits`;
  const fillVoiceId = `${occurrenceId}:voice:fill`;
  const events = [
    { id: `${occurrenceId}:entry`, partId: 'percussion', voiceId, startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'low-tom' },
    { id: `${occurrenceId}:cover-rest`, partId: 'percussion', voiceId: fillVoiceId, startBeat: beat(0), durationBeats: beat(4), kind: 'rest' }
  ];
  const unitMotifs = motifs.map((motif, index) => {
    const eventId = `${occurrenceId}:motif-${index}`;
    events.push({
      id: eventId,
      partId: 'percussion',
      voiceId,
      startBeat: motif.startBeat,
      durationBeats: motif.durationBeats ?? beat(1, 3),
      kind: 'percussion',
      hitName: 'shaker',
      motifId: motif.motifId
    });
    return {
      motifId: motif.motifId,
      startBeat: motif.startBeat,
      durationBeats: motif.durationBeats ?? beat(1, 3),
      relation: motif.relation,
      eventIds: [eventId]
    };
  });
  const raw = {
    schemaVersion: 1,
    runId,
    planRevisionId,
    planSha256,
    occurrenceId,
    voices: [
      { id: voiceId, partId: 'percussion', name: 'Hits', kind: 'percussion' },
      { id: fillVoiceId, partId: 'percussion', name: 'Coverage', kind: 'percussion' }
    ],
    events,
    harmony: [],
    motifs: unitMotifs,
    grooveMap: []
  };
  if (occurrence.id === planDocument.musicalPlan.occurrences.at(-1).id) {
    raw.ending = { intent: 'End cleanly.', eventIds: [`${occurrenceId}:cover-rest`] };
  }
  return validateCompositionUnitV3(raw, {
    planDocument,
    planRevisionId,
    planSha256,
    runId,
    occurrenceId
  });
}

test('rejects a later introduce relation before the complete score is assembled', () => {
  const planDocument = planFor();
  const units = [
    unitFor(planDocument, 'theme-a', [{ motifId: 'shaker_322', relation: 'introduce', startBeat: beat(0) }]),
    unitFor(planDocument, 'theme-b', [{ motifId: 'shaker_322', relation: 'introduce', startBeat: beat(0) }])
  ];

  assert.throws(
    () => validateCompositionUnitMotifHistoryV3({ planDocument, units }),
    /motif shaker_322 cannot be introduced after its first placement/
  );
});

test('accepts a later repeat and returns the established motif identity without changing units', () => {
  const planDocument = planFor();
  const units = [
    unitFor(planDocument, 'theme-a', [{ motifId: 'shaker_322', relation: 'introduce', startBeat: beat(0) }]),
    unitFor(planDocument, 'theme-b', [{ motifId: 'shaker_322', relation: 'repeat', startBeat: beat(1, 2) }])
  ];
  const before = structuredClone(units);

  assert.deepEqual(validateCompositionUnitMotifHistoryV3({ planDocument, units }), ['shaker_322']);
  assert.deepEqual(units, before);
});

test('orders unsorted placements by exact rational global beat before applying motif history', () => {
  const planDocument = planFor(['theme-a']);
  const unit = unitFor(planDocument, 'theme-a', [
    { motifId: 'shaker_322', relation: 'repeat', startBeat: beat(2, 3) },
    { motifId: 'shaker_322', relation: 'introduce', startBeat: beat(1, 3) }
  ]);

  assert.deepEqual(validateCompositionUnitMotifHistoryV3({ planDocument, units: [unit] }), ['shaker_322']);
});

test('rejects an unestablished relation and a non-prefix or duplicate occurrence list', () => {
  const planDocument = planFor(['theme-a', 'theme-b', 'theme-c']);
  const first = unitFor(planDocument, 'theme-a', []);
  const second = unitFor(planDocument, 'theme-b', [{ motifId: 'shaker_322', relation: 'return', startBeat: beat(0) }]);
  assert.throws(
    () => validateCompositionUnitMotifHistoryV3({ planDocument, units: [first, second] }),
    /must have an earlier placement before return/
  );

  const third = unitFor(planDocument, 'theme-c', []);
  assert.throws(
    () => validateCompositionUnitMotifHistoryV3({ planDocument, units: [first, third] }),
    /must identify the next reviewed Plan occurrence theme-b in prefix order/
  );
  assert.throws(
    () => validateCompositionUnitMotifHistoryV3({ planDocument, units: [first, first] }),
    /must identify the next reviewed Plan occurrence theme-b in prefix order/
  );
});
