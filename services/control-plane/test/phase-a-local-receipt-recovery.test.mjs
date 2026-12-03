import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { appendCompositionEvidence, recoverCompositionEvidence } from '../src/composition-evidence-store.mjs';

const beat = n => ({ n, d: 1 });
const uuid = () => crypto.randomUUID();

function fixture() {
  const musicalPlan = {
    referenceUses: [],
    parts: [{id:'piano',kind:'pitched'}], motifs: [], ending: {intent:'Final cadence'},
    occurrences: [{ id: 'a', startBeat: beat(0),transitionIntent:'Continue' }, { id: 'b', startBeat: beat(4),transitionIntent:'' }]
  };
  return {
    id: uuid(), songId: uuid(), reviewId: uuid(), leaseToken: 'lease-token',
    state: {
      baseRevisionId: uuid(), planSha256: 'plan-hash', referenceSetSha256: 'references-hash',
      planDocument: { musicalPlan }, references: [], palette: { saved: true },
      units: [{ occurrenceId: 'a' }], attempts: [], failure: null
    }
  };
}

function composerOptions(rootDirectory, overrides = {}) {
  const saves = [];
  const evidenceStore = {
    append: input => appendCompositionEvidence({ ...input, rootDirectory }),
    recover: input => recoverCompositionEvidence({ ...input, rootDirectory })
  };
  return {
    saves, evidenceStore,
    repo: { checkpointCompositionRun: async () => true },
    invoke: async () => ({ value: { occurrenceId: 'b' }, evidence: { model: 'gpt-6-luna', status: 'completed' } }),
    validateUnit: value => value,
    assemble: ({ units }) => ({ schemaVersion: 3, events: [], units }),
    begin: async () => ({ thread: { id: 'thread' }, message: { id: 'message' } }),
    save: async input => { saves.push(input); return { proposal: { id: 'proposal' } }; },
    ...overrides,
    invoke:async request=>{const response=await (overrides.invoke??(async()=>({value:{occurrenceId:'b'},evidence:{model:'gpt-6-luna',status:'completed'}})))(request);return request.input?.occurrenceId?{...response,value:{...response.value,motifs:response.value.motifs??[],requiredMotifPlacements:{}}}:response;}
  };
}

test('completed local provider output is reused on explicit resume after its SQL checkpoint fails', async t => {
  const rootDirectory = await mkdtemp(path.join(os.tmpdir(), 'sr-phase-a-receipt-'));
  t.after(() => rm(rootDirectory, { recursive: true, force: true }));
  const run = fixture(), snapshots = [];
  let failCompletedCheckpoint = true, providerCalls = 0;
  const options = composerOptions(rootDirectory, {
    repo: { checkpointCompositionRun: async input => {
      if (input.state.attempts.some(attempt => attempt.status === 'started')) snapshots.push(structuredClone(input.state));
      if (failCompletedCheckpoint && input.state.attempts.some(attempt => attempt.status === 'completed')) {
        failCompletedCheckpoint = false;
        return false;
      }
      return true;
    } },
    invoke: async () => {
      providerCalls += 1;
      if (providerCalls > 1) {
        const error = new Error('A second provider request must not be made.');
        error.details = { evidence: { outcome: 'unknown' } };
        throw error;
      }
      return { value: { occurrenceId: 'b' }, evidence: { model: 'gpt-6-luna', status: 'completed' } };
    }
  });

  await executeCompositionRun(run, options);
  assert.equal(providerCalls, 1, 'a known local completion must not trigger a same-run provider retry');
  assert.ok(snapshots.length > 0, 'the started attempt checkpoint is available as the persisted resume state');
  const persistedBeforeFailedCheckpoint = snapshots.at(-1);
  const attemptId = persistedBeforeFailedCheckpoint.attempts.at(-1).id;
  assert.deepEqual(await options.evidenceStore.recover({ runId: run.id, attemptId }), {
    output: { occurrenceId: 'b', motifs:[], requiredMotifPlacements:{} },
    evidence: { model: 'gpt-6-luna', status: 'completed' }
  });

  const resumed = { ...run, leaseToken: 'resumed-lease-token', state: persistedBeforeFailedCheckpoint };
  const result = await executeCompositionRun(resumed, options);
  assert.equal(result.proposal.id, 'proposal');
  assert.equal(providerCalls, 1, 'explicit resume should validate and reuse the immutable receipt');
  assert.equal(options.saves.length, 1);
  assert.equal(options.saves[0].compiled.operations[0].composition.units.at(-1).occurrenceId, 'b');
});

test('validation-failed output and canceled completion receipts never publish a proposal', async t => {
  const rootDirectory = await mkdtemp(path.join(os.tmpdir(), 'sr-phase-a-receipt-'));
  t.after(() => rm(rootDirectory, { recursive: true, force: true }));

  const invalidRun = fixture();
  let invalidCalls = 0;
  const invalidSnapshots = [];
  const invalidOptions = composerOptions(rootDirectory, {
    repo: { checkpointCompositionRun: async input => { invalidSnapshots.push(structuredClone(input)); return true; } },
    invoke: async () => {
      invalidCalls += 1;
      return { value: { occurrenceId: 'b', invalid: true }, evidence: { model: 'gpt-6-luna' } };
    },
    validateUnit: () => { throw new Error('The unit is invalid.'); }
  });
  await executeCompositionRun(invalidRun, invalidOptions);
  assert.equal(invalidCalls, 2, 'invalid output may receive the bounded targeted repair');
  assert.equal(invalidOptions.saves.length, 0);
  for (const attempt of invalidSnapshots.at(-1).state.attempts) {
    assert.equal(await invalidOptions.evidenceStore.recover({ runId: invalidRun.id, attemptId: attempt.id }), null);
  }

  const canceledRun = fixture();
  const canceledOptions = composerOptions(rootDirectory, {
    repo: { checkpointCompositionRun: async input => !input.state.attempts.some(attempt => attempt.status === 'completed') },
    invoke: async () => {
      return { value: { occurrenceId: 'b' }, evidence: { model: 'gpt-6-luna', status: 'completed' } };
    }
  });
  await executeCompositionRun(canceledRun, canceledOptions);
  assert.equal(canceledOptions.saves.length, 0, 'a canceled run cannot publish its local completion automatically');
});

test('explicit revalidation survives a failed completed-stage checkpoint and reuses output despite its validation_failed tombstone', async t => {
  const rootDirectory = await mkdtemp(path.join(os.tmpdir(), 'sr-phase-a-receipt-'));
  t.after(() => rm(rootDirectory, { recursive: true, force: true }));
  const run = fixture(), attemptId = uuid(), output = { occurrenceId: 'b' };
  run.state.attempts = [{ id: attemptId, stage: 'occurrence:b', attempt: 0, status: 'failed', validationFailed: true, output, evidence: { model: 'gpt-6-luna' } }];
  const evidenceStore = {
    append: input => appendCompositionEvidence({ ...input, rootDirectory }),
    recover: input => recoverCompositionEvidence({ ...input, rootDirectory })
  };
  await evidenceStore.append({ runId: run.id, attemptId, eventType: 'completed', payload: { output, evidence: { model: 'gpt-6-luna' } } });
  await evidenceStore.append({ runId: run.id, attemptId, eventType: 'validation_failed', payload: { error: 'Rejected by the earlier engine contract.' } });
  assert.equal(await evidenceStore.recover({ runId: run.id, attemptId }), null, 'ordinary receipt recovery must continue to reject validation_failed output');

  let failRevalidatedCheckpoint = true, providerCalls = 0, validationCalls = 0, persistedState = null;
  const options = composerOptions(rootDirectory, {
    evidenceStore,
    repo: { checkpointCompositionRun: async input => {
      const attempt = input.state.attempts.find(item => item.id === attemptId);
      if (failRevalidatedCheckpoint && attempt?.revalidatedRetainedOutput) {
        failRevalidatedCheckpoint = false;
        throw new Error('Simulated transient SQL checkpoint failure.');
      }
      persistedState = structuredClone(input.state);
      return true;
    } },
    validateUnit: value => {
      validationCalls += 1;
      if (value?.occurrenceId !== 'b') throw new Error('The retained unit failed current semantic validation.');
      return value;
    },
    invoke: async () => { providerCalls += 1; throw new Error('Explicit recovery must reuse the retained output.'); }
  });

  const first = await executeCompositionRun(run, options);
  assert.equal(first.failure.code, 'composition_failed');
  assert.match(first.failure.message, /transient SQL checkpoint failure/);
  assert.ok(persistedState, 'the outer review_required checkpoint can persist the completed retained attempt');
  assert.equal(persistedState.attempts.find(item => item.id === attemptId).status, 'completed');
  assert.equal(persistedState.units.some(unit => unit.occurrenceId === 'b'), false, 'the fault precedes stage-result persistence');
  assert.equal(providerCalls, 0);

  const resumed = { ...run, leaseToken: 'revalidated-resume-lease', state: persistedState };
  const result = await executeCompositionRun(resumed, options);
  assert.equal(result.proposal.id, 'proposal');
  assert.equal(providerCalls, 0, 'completed retained output is revalidated rather than regenerated');
  assert.equal(validationCalls, 2, 'the retained output passes the full current stage validator on each resume');
  assert.equal(options.saves.length, 1);
  assert.equal(options.saves[0].compiled.operations[0].composition.units.at(-1).occurrenceId, 'b');
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});
