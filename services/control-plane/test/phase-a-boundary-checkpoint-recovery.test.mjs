import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const beat = n => ({ n, d: 1 });

function fixture() {
  const runId = randomUUID();
  const planRevisionId = randomUUID();
  const planDocument = {
    title: 'Boundary checkpoint fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'percussion',
      brief: 'Two percussion sections carry one signal forward, then stop.',
      durationSeconds: 4,
      parts: [{ id: 'drums', name: 'Drums', role: 'Dry, unpitched signal', kind: 'percussion', required: true }],
      occurrences: [
        { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['drums'], recurringIdeaIds: ['signal'], harmonicIntent: 'No pitched harmony.', transitionIntent: 'Carry the signal into the answer.' },
        { id: 'answer', name: 'Answer', startBeat: beat(4), durationBeats: beat(4), requiredPartIds: ['drums'], recurringIdeaIds: ['signal'], harmonicIntent: 'No pitched harmony.', transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: 'signal', description: 'A short unpitched signal followed by a rest.' }],
      lyrics: [],
      referenceUses: [],
      protectedMaterial: [],
      ending: { occurrenceId: 'answer', intent: 'Stop together after the written rest.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const units = ['opening', 'answer'].map((occurrenceId, index) => {
    const relation = index === 0 ? 'introduce' : 'repeat';
    return {
      schemaVersion: 1,
      runId,
      planRevisionId,
      planSha256,
      occurrenceId,
      voices: [{ id: `${occurrenceId}:kit`, partId: 'drums', name: 'Kit', kind: 'percussion' }],
      events: [
        { id: `${occurrenceId}:entry`, partId: 'drums', voiceId: `${occurrenceId}:kit`, startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'tom', motifId: 'signal' },
        { id: `${occurrenceId}:rest`, partId: 'drums', voiceId: `${occurrenceId}:kit`, startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
      ],
      harmony: [],
      motifs: [{ motifId: 'signal', startBeat: beat(0), durationBeats: beat(1), relation, eventIds: [`${occurrenceId}:entry`] }],
      grooveMap: [],
      ...(occurrenceId === 'opening'
        ? { transition: { toOccurrenceId: 'answer', eventIds: ['opening:entry', 'answer:entry'] } }
        : { ending: { intent: 'Stop together after the written rest.', eventIds: ['answer:entry'] } })
    };
  });
  return {
    run: {
      id: runId,
      songId: randomUUID(),
      reviewId: randomUUID(),
      leaseToken: randomUUID(),
      state: {
        schemaVersion: 1,
        baseRevisionId: planRevisionId,
        planSha256,
        referenceSetSha256: hash([]),
        planDocument,
        references: [],
        palette: { motifs: [], harmonicVocabulary: [], partVocabulary: [], developmentStrategy: 'Return the signal.' },
        units,
        attempts: [],
        failure: null
      }
    },
    units
  };
}

function harness({ failBoundaryCheckpoint = false } = {}) {
  const checkpoints = [];
  const boundaryCheckpoints = [];
  const saved = [];
  let providerCalls = 0;
  const repo = {
    checkpointCompositionRun: async input => {
      const snapshot = structuredClone(input);
      checkpoints.push(snapshot);
      if (snapshot.state.boundaryReceiptCompilations?.length && !snapshot.state.composition) {
        boundaryCheckpoints.push(snapshot);
        if (failBoundaryCheckpoint) return false;
      }
      return true;
    }
  };
  return {
    checkpoints,
    boundaryCheckpoints,
    saved,
    get providerCalls() { return providerCalls; },
    options: {
      repo,
      invoke: async () => {
        providerCalls += 1;
        throw new Error('A complete retained run must not call a composition provider.');
      },
      evidenceStore: { append: async () => {}, recover: async () => null },
      begin: async () => ({ thread: { id: 'thread' }, message: { id: 'message' } }),
      save: async input => {
        saved.push(structuredClone(input));
        return { proposal: { id: 'proposal' } };
      }
    }
  };
}

test('resume recompiles retained boundary receipts after the compile checkpoint fails without changing events or publishing partial work', async () => {
  const { run, units } = fixture();
  const originalUnits = structuredClone(units);
  const originalEvents = originalUnits.map(unit => unit.events);
  const originalTransitionIds = [...originalUnits[0].transition.eventIds];
  const originalEndingIds = [...originalUnits[1].ending.eventIds];
  const first = harness({ failBoundaryCheckpoint: true });

  const interrupted = await executeCompositionRun(run, first.options);
  assert.equal(interrupted.failure?.code, 'composition_cancelled');
  assert.equal(first.saved.length, 0, 'a rejected checkpoint cannot publish a proposal');
  assert.equal(first.providerCalls, 0);
  assert.deepEqual(run.state.units, originalUnits, 'compilation does not mutate the caller-owned pre-compile snapshot');
  assert.equal(first.boundaryCheckpoints.length, 2, 'the failed compile checkpoint and failure checkpoint both carry the deterministic compiled snapshot');
  const rejectedCompileState = first.boundaryCheckpoints[0].state;
  assert.deepEqual(rejectedCompileState.units[0].transition.eventIds, [
    ...originalTransitionIds, 'opening:rest'
  ]);
  assert.deepEqual(rejectedCompileState.units[1].ending.eventIds, [
    ...originalEndingIds, 'answer:rest'
  ]);
  assert.deepEqual(rejectedCompileState.boundaryReceiptCompilations[0].originalUnits, originalUnits);
  assert.deepEqual(rejectedCompileState.units.map(unit => unit.events), originalEvents);

  // Both the compile checkpoint and failure checkpoint were rejected. Resume
  // from the exact retained snapshot that preceded compilation and let the
  // pure compiler rebuild the same append-only receipts.
  const durableBeforeCompile = structuredClone(run.state);
  const resumed = { ...run, leaseToken: randomUUID(), state: durableBeforeCompile };
  const second = harness();
  const completed = await executeCompositionRun(resumed, second.options);

  assert.equal(completed.failure, undefined, JSON.stringify(completed.failure));
  assert.equal(completed.proposal.id, 'proposal');
  assert.equal(second.saved.length, 1, 'only the complete resumed composition is offered');
  assert.equal(second.providerCalls, 0, 'resuming fully retained work does not call the composition provider again');
  assert.equal(second.boundaryCheckpoints.length, 1, 'resume persists one boundary compilation');
  const finalState = second.checkpoints.at(-1).state;
  assert.deepEqual(finalState.units.map(unit => unit.events), originalEvents, 'recompilation leaves every authored event unchanged');
  assert.deepEqual(finalState.units[0].transition.eventIds, [...originalTransitionIds, 'opening:rest']);
  assert.deepEqual(finalState.units[1].ending.eventIds, [...originalEndingIds, 'answer:rest']);
  assert.equal(finalState.boundaryReceiptCompilations.length, 1, 'resume does not duplicate the compilation audit');
  assert.deepEqual(finalState.boundaryReceiptCompilations[0].originalUnits, originalUnits);
  assert.equal(
    finalState.boundaryReceiptCompilations[0].compiledUnitsSha256,
    rejectedCompileState.boundaryReceiptCompilations[0].compiledUnitsSha256,
    'the deterministic retry produces the same compiled unit hash'
  );
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});
