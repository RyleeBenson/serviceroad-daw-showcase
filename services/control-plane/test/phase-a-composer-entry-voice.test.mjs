import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const uuid = () => randomUUID();
const completedEvidence = { status: 'completed', outcome: 'completed', providerRequestId: 'entry-voice-test' };

function fixture() {
  const planDocument = {
    schemaVersion: 2,
    title: 'Entry voice regression',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental piano',
      brief: 'One held final piano note.',
      durationSeconds: 0.5,
      parts: [{ id: 'keys', name: 'Piano', role: 'Piano', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1),
        requiredPartIds: ['keys'], harmonicIntent: 'C major', recurringIdeaIds: [], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [],
      lyrics: [],
      referenceUses: [],
      ending: { occurrenceId: 'ending', intent: 'End on a held note.' },
      openChoices: []
    }
  };
  const run = {
    id: uuid(), songId: uuid(), reviewId: uuid(), leaseToken: uuid(),
    state: {
      baseRevisionId: uuid(),
      planSha256: sha256Hex(stableJson(planDocument)),
      referenceSetSha256: sha256Hex(''),
      planDocument,
      references: [],
      palette: { motifs: [], harmonicVocabulary: [], partVocabulary: [], developmentStrategy: 'Hold the final note.' },
      units: [],
      attempts: [],
      failure: null
    }
  };
  return run;
}

function unitFor(run, { entryVoiceFirst = true, midi = 60 } = {}) {
  const lead = { id: 'ending:voice:lead', partId: 'keys', name: 'Lead piano', kind: 'pitched' };
  const secondary = { id: 'ending:voice:secondary', partId: 'keys', name: 'Secondary piano', kind: 'pitched' };
  const entryVoiceId = lead.id;
  return {
    schemaVersion: 1,
    runId: run.id,
    planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256,
    occurrenceId: 'ending',
    voices: entryVoiceFirst ? [lead, secondary] : [secondary, lead],
    events: [
      { id: 'ending:entry', partId: 'keys', voiceId: entryVoiceId, startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi },
      { id: 'ending:secondary-rest', partId: 'keys', voiceId: secondary.id, startBeat: beat(0), durationBeats: beat(1), kind: 'rest' }
    ],
    harmony: [],
    motifs: [],
    grooveMap: [],
    ending: { occurrenceId: 'ending', intent: 'End on a held note.', eventIds: ['ending:entry'] }
  };
}

test('retained unreferenced event ID collisions preserve every event and require no provider retry', async()=>{
  const run=fixture(),unit=unitFor(run),attemptId=uuid();
  unit.events.splice(1,1,
    {id:'ending:rest',partId:'keys',voiceId:'ending:voice:secondary',startBeat:{n:0,d:1},durationBeats:{n:1,d:2},kind:'rest'},
    {id:'ending:rest',partId:'keys',voiceId:'ending:voice:secondary',startBeat:{n:1,d:2},durationBeats:{n:1,d:2},kind:'rest'});
  const rawBefore=stableJson(unit);
  run.state.attempts=[{id:attemptId,stage:'occurrence:ending',attempt:0,status:'failed',validationFailed:true,output:unit,evidence:completedEvidence}];
  let calls=0;
  const setup=executionOptions({invoke:async()=>{calls++;throw Error('The retained candidate must be reused.');}});
  const result=await executeCompositionRun(run,setup.options);
  assert.equal(result.proposal?.id,'proposal',JSON.stringify(result));
  assert.equal(calls,0);
  const state=setup.checkpoints.at(-1).state;
  assert.equal(state.units[0].events.length,3);
  const identities=state.eventIdentityCompilations;
  assert.equal(identities.length,1);
  assert.equal(identities[0].providerAttemptId,attemptId);
  assert.equal(identities[0].renames.length,1);
  assert.equal(identities[0].renames[0].originalId,'ending:rest');
  assert.equal(stableJson(unit),rawBefore,'The original response remains exact.');
  const retained=await setup.evidenceStore.readCompleted({runId:run.id,attemptId});
  assert.equal(stableJson(retained.output),rawBefore,'Compaction retains the exact raw response in its immutable receipt.');
  const withoutIds=events=>events.map(({id,...event})=>event);
  assert.deepEqual(withoutIds(state.units[0].events).map(({occurrenceId,...e})=>e),withoutIds(unit.events));
});

function memoryEvidenceStore() {
  const entries = new Map();
  const key = ({ runId, attemptId, eventType }) => `${runId}:${attemptId}:${eventType}`;
  const store = {
    async append(event) {
      const index = key(event), serialized = stableJson(event.payload), existing = entries.get(index);
      if (existing && existing.serialized !== serialized) throw new Error(`Conflicting test evidence at ${event.eventType}.`);
      entries.set(index, { serialized, payload: structuredClone(event.payload) });
    },
    async recover(identity) {
      if (entries.has(key({ ...identity, eventType: 'validation_failed' }))) return null;
      return store.readCompleted(identity);
    },
    async readCompleted(identity) {
      const event = entries.get(key({ ...identity, eventType: 'completed' }));
      return event ? structuredClone(event.payload) : null;
    }
  };
  return store;
}

function executionOptions({ invoke, evidenceStore = memoryEvidenceStore() }) {
  const checkpoints = [];
  const saved = [];
  return {
    checkpoints,
    saved,
    evidenceStore,
    options: {
      invoke,
      evidenceStore,
      repo: {
        checkpointCompositionRun: async input => { checkpoints.push(structuredClone(input)); return true; },
        recordCompositionProviderAttempt: async input => ({ id: `provider-event-${input.eventType}-${input.attemptNumber}` })
      },
      begin: async () => ({ thread: { id: 'thread' }, message: { id: 'message' } }),
      save: async input => { saved.push(input); return { proposal: { id: 'proposal' } }; }
    }
  };
}

test('an invalid reordered candidate cannot leave an entry voice audit on a fresh canonical retry', async () => {
  const run = fixture();
  const invalidReordered = unitFor(run, { entryVoiceFirst: false, midi: 200 });
  const validCanonical = unitFor(run, { entryVoiceFirst: true, midi: 60 });
  // New responses use the current wire contract; retained legacy fixtures stay byte-exact.
  invalidReordered.requiredMotifPlacements = {};
  validCanonical.requiredMotifPlacements = {};
  let providerCalls = 0;
  const setup = executionOptions({ invoke: async request => {
    assert.match(request.instructions, /Direct event IDs must be unique/);
    assert.match(request.instructions, /absolute occurrence-local quarter-note beat/);
    assert.match(request.instructions, /onset\[i\+1\] = onset\[i\] \+ rhythmBeats\[i\]/);
    assert.doesNotMatch(request.instructions, /local pattern offsets/);
    providerCalls += 1;
    return { value: providerCalls === 1 ? invalidReordered : validCanonical, evidence: { ...completedEvidence, providerRequestId: `response-${providerCalls}` } };
  } });

  const result = await executeCompositionRun(run, setup.options);

  assert.equal(result.proposal?.id, 'proposal', JSON.stringify(result));
  assert.equal(providerCalls, 2, 'one invalid output gets exactly one bounded repair request');
  assert.equal(setup.checkpoints.at(-1).state.units.length, 1);
  assert.deepEqual(setup.checkpoints.at(-1).state.units[0].voices.map(voice => voice.id), [
    'ending:voice:lead', 'ending:voice:secondary'
  ]);
  assert.equal(setup.checkpoints.at(-1).state.entryVoiceCompilations, undefined,
    'the invalid reordered candidate is not retained, and a valid already-leading retry needs no reorder audit');
  assert.equal(setup.saved.length, 1);
});

test('a skipped older reordered receipt cannot publish audit after the newer receipt fails', async () => {
  const run = fixture();
  const olderReordered = unitFor(run, { entryVoiceFirst: false });
  const newerInvalid = unitFor(run, { entryVoiceFirst: false, midi: 200 });
  run.state.attempts = [
    { id: uuid(), stage: 'occurrence:ending', attempt: 0, status: 'completed', output: olderReordered, evidence: completedEvidence },
    { id: uuid(), stage: 'occurrence:ending', attempt: 1, status: 'failed', validationFailed: true, output: newerInvalid, evidence: completedEvidence }
  ];
  let providerCalls = 0;
  const setup = executionOptions({ invoke: async () => {
    providerCalls += 1;
    return { value: unitFor(run), evidence: completedEvidence };
  } });

  const result = await executeCompositionRun(run, setup.options);

  assert.equal(result.failure.code, 'composition_attempt_budget_exhausted');
  assert.equal(providerCalls, 0, 'the two persisted attempts exhaust the bounded stage budget');
  const finalState = setup.checkpoints.at(-1).state;
  assert.deepEqual(finalState.units, [], 'the older valid receipt is skipped after the newer receipt fails');
  assert.equal(finalState.entryVoiceCompilations, undefined, 'a skipped unit cannot publish its local reorder audit');
  assert.equal(setup.saved.length, 0);
});

test('a valid retained reordered receipt is reused without a provider call and keeps its exact audit', async () => {
  const run = fixture();
  const reordered = unitFor(run, { entryVoiceFirst: false });
  const attempt = { id: uuid(), stage: 'occurrence:ending', attempt: 0, status: 'started' };
  run.state.attempts = [attempt];
  const evidenceStore = memoryEvidenceStore();
  await evidenceStore.append({ runId: run.id, attemptId: attempt.id, eventType: 'completed', payload: { output: reordered, evidence: completedEvidence } });
  let providerCalls = 0;
  const setup = executionOptions({ evidenceStore, invoke: async () => {
    providerCalls += 1;
    throw new Error('The retained completed receipt must be validated and reused.');
  } });

  const result = await executeCompositionRun(run, setup.options);

  assert.equal(result.proposal?.id, 'proposal', JSON.stringify(result));
  assert.equal(providerCalls, 0);
  const finalState = setup.checkpoints.at(-1).state;
  assert.deepEqual(finalState.units[0].voices.map(voice => voice.id), [
    'ending:voice:lead', 'ending:voice:secondary'
  ]);
  assert.equal(finalState.entryVoiceCompilations.length, 1);
  assert.equal(finalState.entryVoiceCompilations[0].changed, true);
  assert.equal(finalState.entryVoiceCompilations[0].occurrenceId, 'ending');
  assert.equal(finalState.entryVoiceCompilations[0].entryEventId, 'ending:entry');
  assert.equal(finalState.entryVoiceCompilations[0].leadingVoiceId, 'ending:voice:lead');
  assert.equal(finalState.entryVoiceCompilations[0].providerAttemptId, attempt.id);
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});
