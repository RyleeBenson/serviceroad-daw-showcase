import {assembleCompositionV3,validateCompositionUnitV3} from '../src/composition-v3.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const songId = 'e7e94142-1c1c-497e-96b5-103afc1c440d';
const planRevisionId = 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5';
const runId = '88d34579-a68a-4b09-bffd-6fa4bfb1e6b3';
const reviewId = '539251ff-3c5c-4984-b207-0901542fbfe9';
const beat = n => ({ n, d: 1 });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const uuid = () => randomUUID();

function fixture({ engineeringFixture = false } = {}) {
  const planDocument = {
    schemaVersion: 2,
    title: 'Recovery API fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental guitar',
      brief: 'A compact two-section instrumental.',
      durationSeconds: 4.8,
      parts: [{ id: 'guitar', name: 'Guitar', role: 'Lead guitar', kind: 'pitched', required: true }],
      occurrences: [
        { id: 'verse', name: 'Verse', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['guitar'], harmonicIntent: 'Open fifths.', recurringIdeaIds: [], transitionIntent: 'Carry the last note into the refrain.' },
        { id: 'refrain', name: 'Refrain', startBeat: beat(4), durationBeats: beat(4), requiredPartIds: ['guitar'], harmonicIntent: 'Resolve cleanly.', recurringIdeaIds: [], transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 100 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      referenceUses: [],
      ending: { occurrenceId: 'refrain', intent: 'Land and stop.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const makeSourceUnit = midi => ({
    schemaVersion: 1,
    runId,
    planRevisionId,
    planSha256,
    occurrenceId: 'verse',
    voices: [{ id: 'verse:guitar', partId: 'guitar', name: 'Electric guitar', kind: 'pitched' }],
    events: [{ id: 'verse:entry', partId: 'guitar', voiceId: 'verse:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi }],
    harmony: [], motifs: [], grooveMap: [],
    transition: { fromOccurrenceId: 'verse', toOccurrenceId: 'refrain', intent: 'Carry the last note into the refrain.', eventIds: [] }
  });
  const sourceUnits = [makeSourceUnit(50), makeSourceUnit(52)];
  const attempts = sourceUnits.map((output, index) => ({
    id: index === 0 ? 'c13959c7-33b4-460e-aef0-6a625a469587' : 'dca89bbc-5876-41db-bafa-6a3997fa8e12',
    stage: 'occurrence:verse', attempt: index, status: 'failed', validationFailed: true,
    output: clone(output), outputSha256: hash(output),
    evidenceSummary: { providerOutputSha256: hash([{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(output) }] }]) }
  }));
  const receipts = new Map();
  for (let index = 0; index < attempts.length; index += 1) {
    const output = sourceUnits[index];
    const responseText = JSON.stringify(output);
    const evidence = {
      status: 'completed', httpStatus: 200, requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', reasoningEffort: 'max',
      output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: responseText }] }]
    };
    receipts.set(attempts[index].id, { output: clone(output), evidence });
  }
  const correctedUnit = {
    ...clone(sourceUnits[1]),
    events: [
      clone(sourceUnits[1].events[0]),
      { id: 'verse:tail', partId: 'guitar', voiceId: 'verse:guitar', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
    ],
    transition: {
      fromOccurrenceId: 'verse', toOccurrenceId: 'refrain',
      intent: 'Carry the last note into the refrain.', eventIds: ['verse:tail', 'refrain:entry']
    }
  };
  const refrainUnit = {
    schemaVersion: 1, runId, planRevisionId, planSha256, occurrenceId: 'refrain',
    voices: [{ id: 'refrain:guitar', partId: 'guitar', name: 'Electric guitar', kind: 'pitched' }],
    events: [{ id: 'refrain:entry', partId: 'guitar', voiceId: 'refrain:guitar', startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi: 59 }],
    harmony: [], motifs: [], grooveMap: [],
    ending: { occurrenceId: 'refrain', intent: 'Land and stop.', eventIds: ['refrain:entry'] }
  };
  const run = {
    id: runId, songId, reviewId, status: 'review_required', leaseToken: null, leaseExpiresAt: null,
    state: {
      schemaVersion: 1, baseRevisionId: planRevisionId, planSha256,
      referenceSetSha256: referenceSetHash([]), planDocument, compositionTitle: planDocument.title,
      references: [], palette: { motifs: [], harmonicVocabulary: [], partVocabulary: [], developmentStrategy: 'Resolve the refrain.' },
      units: [], attempts, failure: null
    }
  };
  return { run, planDocument, sourceUnits, correctedUnit, refrainUnit, attempts, receipts, engineeringFixture };
}

function appFor(value) {
  const calls = { updates: 0, receiptReads: 0, planAppends: 0, apiProviderCalls: 0 };
  const options = {
    song: async id => ({ id, engineeringFixture: value.engineeringFixture }),
    repo: {
      getCompositionRun: async (id, requestedRunId) => id === songId && requestedRunId === runId ? clone(value.run) : null,
      updateCompositionRunRecovery: async ({ songId: requestedSongId, id, expectedStateSha256, transform }) => {
        calls.updates += 1;
        if (requestedSongId !== songId || id !== runId) throw Object.assign(new Error('wrong run'), { code: 'not_found' });
        if (hash(value.run.state) !== expectedStateSha256) throw Object.assign(new Error('stale run state'), { code: 'stale_composition_recovery' });
        if (!['review_required', 'cancelled'].includes(value.run.status)) throw Object.assign(new Error('run is active'), { code: 'composition_recovery_unavailable' });
        const next = await transform(clone(value.run));
        value.run = { ...value.run, state: clone(next), status: 'review_required', leaseToken: null, leaseExpiresAt: null };
        return clone(value.run);
      }
    },
    compositionEvidence: {
      readCompleted: async ({ runId: requestedRunId, attemptId }) => {
        calls.receiptReads += 1;
        assert.equal(requestedRunId, runId);
        return clone(value.receipts.get(attemptId) || null);
      }
    },
    append: async () => { calls.planAppends += 1; throw new Error('Recovery must not append a Plan revision.'); },
    invoke: async () => { calls.apiProviderCalls += 1; throw new Error('Recovery must not invoke a provider.'); }
  };
  const path = action => `/v1/songs/${songId}/composition-runs/${runId}/${action}`;
  return { calls, options, path };
}

async function propose(fx, app) {
  const read = await dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction') }, app.options);
  const candidate = read.body.candidate;
  const response = await dispatchPhaseARoute({
    method: 'POST', pathname: app.path('correction'),
    body: {
      attemptId: candidate.source.attemptId,
      candidateSha256: candidate.candidateSha256,
      expectedStateSha256: candidate.runStateSha256,
      correctedUnit: fx.correctedUnit,
      reason: 'Restore the missing tail and preserve the planned transition.'
    }
  }, app.options);
  return { candidate, proposal: response.body.proposal, runStateSha256: response.body.runStateSha256 };
}

async function proposeAttempt(fx, app, attemptId) {
  const read = await dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction'), query: { attemptId } }, app.options);
  const candidate = read.body.candidate;
  const response = await dispatchPhaseARoute({
    method: 'POST', pathname: app.path('correction'),
    body: {
      attemptId,
      candidateSha256: candidate.candidateSha256,
      expectedStateSha256: candidate.runStateSha256,
      correctedUnit: fx.correctedUnit,
      reason: 'Restore the missing tail and preserve the planned transition.'
    }
  }, app.options);
  return { candidate, proposal: response.body.proposal, runStateSha256: response.body.runStateSha256 };
}

function rehashProposal(decision) {
  const { proposalSha256: _proposalSha256, status: _status, reviewedAt: _reviewedAt, ...content } = decision;
  return { ...decision, proposalSha256: hash(content) };
}

async function decide(app, proposal, runStateSha256, action) {
  return dispatchPhaseARoute({
    method: 'POST', pathname: app.path(action),
    body: { proposalId: proposal.id, proposalSha256: proposal.proposalSha256, expectedStateSha256: runStateSha256 }
  }, app.options);
}

test('correction GET reconstructs a candidate from the exact latest failed receipt without writes', async () => {
  const fx = fixture();
  const app = appFor(fx);
  const result = await dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction') }, app.options);
  assert.equal(result.status, 200);
  assert.equal(result.body.candidate.source.attemptId, fx.attempts[1].id);
  assert.equal(result.body.candidate.source.parsedOutputSha256, fx.attempts[1].outputSha256);
  assert.equal(result.body.proposal, null);
  assert.equal(app.calls.updates, 0);
  assert.equal(app.calls.planAppends, 0);
  assert.equal(app.calls.apiProviderCalls, 0);
});

test('correction GET can select an earlier failed attempt by query without changing saved run state', async () => {
  const fx = fixture();
  const app = appFor(fx);
  const before = clone(fx.run.state);
  const result = await dispatchPhaseARoute({
    method: 'GET', pathname: app.path('correction'), query: { attemptId: fx.attempts[0].id }
  }, app.options);
  assert.equal(result.status, 200);
  assert.equal(result.body.candidate.source.attemptId, fx.attempts[0].id);
  assert.equal(result.body.candidate.source.parsedOutputSha256, fx.attempts[0].outputSha256);
  assert.equal(result.body.proposal, null);
  assert.deepEqual(fx.run.state, before, 'candidate lookup must not mutate the saved run');
  assert.equal(app.calls.updates, 0);
  assert.equal(app.calls.planAppends, 0);
  assert.equal(app.calls.apiProviderCalls, 0);
});

test('correction GET reopens the source pinned by a pending validation correction and rejects a different attempt', async () => {
  const fx = fixture();
  const app = appFor(fx);
  const initial = await dispatchPhaseARoute({
    method: 'GET', pathname: app.path('correction'), query: { attemptId: fx.attempts[0].id }
  }, app.options);
  const saved = await dispatchPhaseARoute({
    method: 'POST', pathname: app.path('correction'),
    body: {
      attemptId: fx.attempts[0].id,
      candidateSha256: initial.body.candidate.candidateSha256,
      expectedStateSha256: initial.body.candidate.runStateSha256,
      correctedUnit: fx.correctedUnit,
      reason: 'Restore the missing tail for the earlier retained response.'
    }
  }, app.options);
  const proposal = saved.body.proposal;
  const before = clone(fx.run.state);
  const result = await dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction') }, app.options);
  assert.equal(result.status, 200);
  assert.equal(result.body.candidate.source.attemptId, fx.attempts[0].id);
  assert.equal(result.body.proposal.id, proposal.id);
  assert.deepEqual(fx.run.state, before, 'reopening the pending candidate is read-only');
  await assert.rejects(dispatchPhaseARoute({
    method: 'GET', pathname: app.path('correction'), query: { attemptId: fx.attempts[1].id }
  }, app.options), error => error.code === 'composition_recovery_pending');
  assert.deepEqual(fx.run.state, before);
  assert.equal(app.calls.updates, 1, 'only the setup POST may write the pending proposal');
  assert.equal(app.calls.planAppends, 0);
  assert.equal(app.calls.apiProviderCalls, 0);
});

test('correction GET rejects invalid attempt IDs and valid IDs from the wrong occurrence', async () => {
  {
    const fx = fixture();
    const app = appFor(fx);
    await assert.rejects(dispatchPhaseARoute({
      method: 'GET', pathname: app.path('correction'), query: { attemptId: 'not-a-uuid' }
    }, app.options), error => error.code === 'invalid_request');
    assert.equal(app.calls.receiptReads, 0);
    assert.equal(app.calls.updates, 0);
  }
  {
    const fx = fixture();
    const app = appFor(fx);
    await assert.rejects(dispatchPhaseARoute({
      method: 'GET', pathname: app.path('correction'),
      query: { attemptId: fx.attempts[0].id, occurrenceId: 'refrain' }
    }, app.options), error => ['composition_recovery_stale', 'invalid_composition_recovery'].includes(error.code));
    assert.equal(app.calls.updates, 0);
    assert.equal(app.calls.planAppends, 0);
    assert.equal(app.calls.apiProviderCalls, 0);
  }
});

test('correction GET rejects a pending proposal with a corrupt hash or source pins without mutating it', async () => {
  for (const corruption of ['proposal_hash', 'source_pin']) {
    const fx = fixture();
    const app = appFor(fx);
    const { proposal } = await proposeAttempt(fx, app, fx.attempts[0].id);
    const decisions = fx.run.state.unitRecoveryDecisions;
    const index = decisions.findIndex(item => item.id === proposal.id);
    if (corruption === 'proposal_hash') {
      decisions[index] = { ...decisions[index], proposalSha256: '0'.repeat(64) };
    } else {
      decisions[index] = rehashProposal({
        ...decisions[index],
        source: { ...decisions[index].source, planSha256: 'a'.repeat(64) }
      });
    }
    const before = clone(fx.run.state);
    await assert.rejects(dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction') }, app.options), error =>
      corruption === 'proposal_hash'
        ? error.code === 'composition_recovery_decision_corrupt'
        : error.code === 'composition_recovery_candidate_mismatch');
    assert.deepEqual(fx.run.state, before, 'invalid pending source material is not repaired or rewritten by GET');
    assert.equal(app.calls.updates, 1, 'only proposal setup may write');
    assert.equal(app.calls.planAppends, 0);
    assert.equal(app.calls.apiProviderCalls, 0);
  }
});

test('correction POST rejects stale candidate pins, pending conflicts, and engineering flags on normal Songs', async () => {
  {
    const fx = fixture();
    const app = appFor(fx);
    const { candidate } = await proposeCandidateOnly(fx, app);
    fx.run.state.failure = { code: 'changed-after-review' };
    await assert.rejects(dispatchPhaseARoute({
      method: 'POST', pathname: app.path('correction'),
      body: { candidateSha256: candidate.candidateSha256, expectedStateSha256: candidate.runStateSha256, correctedUnit: fx.correctedUnit, reason: 'A valid correction.' }
    }, app.options), error => error.code === 'stale_composition_recovery');
    assert.equal(app.calls.updates, 0);
  }
  {
    const fx = fixture();
    const app = appFor(fx);
    await propose(fx, app);
    const { candidate } = await proposeCandidateOnly(fx, app);
    await assert.rejects(dispatchPhaseARoute({
      method: 'POST', pathname: app.path('correction'),
      body: { candidateSha256: candidate.candidateSha256, expectedStateSha256: candidate.runStateSha256, correctedUnit: fx.correctedUnit, reason: 'A valid correction.' }
    }, app.options), error => ['composition_recovery_pending', 'composition_recovery_already_decided'].includes(error.code));
    assert.equal(fx.run.state.unitRecoveryDecisions.length, 1, 'a pending proposal cannot be replaced or dropped');
  }
  {
    const fx = fixture({ engineeringFixture: false });
    const app = appFor(fx);
    const { candidate } = await proposeCandidateOnly(fx, app);
    await assert.rejects(dispatchPhaseARoute({
      method: 'POST', pathname: app.path('correction'),
      body: { candidateSha256: candidate.candidateSha256, expectedStateSha256: candidate.runStateSha256, correctedUnit: fx.correctedUnit, reason: 'A valid correction.', engineeringDecision: true }
    }, app.options), error => error.code === 'invalid_engineering_decision');
    assert.equal(app.calls.updates, 0);
  }
});

async function proposeCandidateOnly(_fx, app) {
  const response = await dispatchPhaseARoute({ method: 'GET', pathname: app.path('correction') }, app.options);
  return { candidate: response.body.candidate };
}

test('Keep and Dismiss are explicit immutable decisions; Keep verifies the source receipt', async () => {
  for (const action of ['keep-correction', 'dismiss-correction']) {
    const fx = fixture();
    const app = appFor(fx);
    const { proposal, runStateSha256 } = await propose(fx, app);
    const before = clone(proposal);
    const result = await decide(app, proposal, runStateSha256, action);
    assert.equal(result.status, 200);
    const decision = result.body.run.state.unitRecoveryDecisions.find(item => item.id === proposal.id);
    assert.equal(decision.status, action === 'keep-correction' ? 'kept' : 'dismissed');
    assert.equal(typeof decision.reviewedAt, 'string');
    const { status: _beforeStatus, reviewedAt: _beforeReviewedAt, ...beforeContent } = before;
    const { status: _afterStatus, reviewedAt: _afterReviewedAt, ...afterContent } = decision;
    assert.deepEqual(afterContent, beforeContent, 'review may change status and timestamp only');
    assert.deepEqual(result.body.run.state.units, []);
    assert.equal(app.calls.planAppends, 0);
    assert.equal(app.calls.apiProviderCalls, 0);
  }
  {
    const fx = fixture();
    const app = appFor(fx);
    const { proposal, runStateSha256 } = await propose(fx, app);
    const original = clone(fx.run.state);
    const receipt = fx.receipts.get(proposal.source.attemptId);
    receipt.evidence.output[0].content[0].text += ' ';
    fx.receipts.set(proposal.source.attemptId, receipt);
    await assert.rejects(decide(app, proposal, runStateSha256, 'keep-correction'), error => /provider output|receipt|source/.test(error.message));
    assert.deepEqual(fx.run.state, original, 'a changed immutable source receipt cannot commit Keep');
    assert.equal(app.calls.planAppends, 0);
    assert.equal(app.calls.apiProviderCalls, 0);
  }
});

test('a crash after a kept correction checkpoint resumes its partial prefix without retrying the failed section', async () => {
  const fx = fixture();
  const app = appFor(fx);
  const { proposal, runStateSha256 } = await propose(fx, app);
  const kept = await decide(app, proposal, runStateSha256, 'keep-correction');
  assert.equal(kept.body.run.state.unitRecoveryDecisions[0].status, 'kept');
  const originalAttempts = clone(fx.run.state.attempts);

  let persistedAfterAttachment = null;
  let attachmentCheckpointSeen = false;
  const crashRepo = {
    checkpointCompositionRun: async input => {
      if (input.state.unitRecoveryAttachments?.length && !attachmentCheckpointSeen) {
        attachmentCheckpointSeen = true;
        persistedAfterAttachment = clone(input.state);
        throw new Error('Simulated lost checkpoint acknowledgment after durable save.');
      }
      if (attachmentCheckpointSeen) throw new Error('Simulated process loss while recording the failed checkpoint.');
      return true;
    },
    recordCompositionProviderAttempt: async input => ({ id: `attempt-event-${input.eventType}-${input.attemptNumber}` })
  };
  const evidenceStore = {
    append: async () => {},
    recover: async () => null,
    readCompleted: async ({ attemptId }) => clone(fx.receipts.get(attemptId) || null)
  };
  const interruptedRun = { ...clone(fx.run), status: 'running', leaseToken: uuid() };
  await assert.rejects(executeCompositionRun(interruptedRun, {
    repo: crashRepo,
    evidenceStore,
    invoke: async () => assert.fail('The crash happens before the next occurrence is requested.'),
    begin: async () => assert.fail('The crash happens before proposal publication.'),
    save: async () => assert.fail('The crash happens before proposal publication.')
  }), error => /Simulated process loss/.test(error.message));
  assert.ok(persistedAfterAttachment);
  assert.equal(persistedAfterAttachment.units.length, 1);
  assert.equal(persistedAfterAttachment.units[0].occurrenceId, 'verse');
  assert.equal(persistedAfterAttachment.unitRecoveryAttachments.length, 1);
  assert.deepEqual(persistedAfterAttachment.attempts, originalAttempts, 'attachment preserves both failed provider receipts and their attempt status');

  const resumedRun = { ...clone(fx.run), state: persistedAfterAttachment, status: 'running', leaseToken: uuid() };
  const resumedCheckpoints = [];
  const providerOccurrences = [];
  const saved = [];
  const resumed = await executeCompositionRun(resumedRun, {
    repo: {
      checkpointCompositionRun: async input => { resumedCheckpoints.push(clone(input)); return true; },
      recordCompositionProviderAttempt: async input => ({ id: `resume-event-${input.eventType}-${input.attemptNumber}` })
    },
    evidenceStore,
    invoke: async ({ input }) => {
      providerOccurrences.push(input.occurrenceId);
      assert.equal(input.occurrenceId, 'refrain', 'only the later missing Plan occurrence needs a new request');
      return { value: { ...clone(fx.refrainUnit), requiredMotifPlacements: {} }, evidence: { status: 'completed', outcome: 'completed', providerRequestId: 'refrain-response' } };
    },
    begin: async () => ({ thread: { id: 'thread' }, message: { id: 'message' } }),
    save: async input => { saved.push(input); return { proposal: { id: 'complete-song-proposal' } }; }
  });

  assert.equal(resumed.failure,undefined,JSON.stringify(resumed));
  assert.equal(resumed.proposal.id, 'complete-song-proposal');
  assert.deepEqual(providerOccurrences, ['refrain'], 'resume does not issue a third request for the corrected failed stage');
  const finalState = resumedCheckpoints.at(-1).state;
  assert.deepEqual(finalState.units.map(unit => unit.occurrenceId), ['verse', 'refrain']);
  assert.equal(finalState.unitRecoveryAttachments.length, 1, 'resume does not duplicate the durable attachment receipt');
  assert.deepEqual(finalState.attempts.filter(attempt => attempt.stage === 'occurrence:verse'), originalAttempts);
  assert.equal(saved.length, 1);
  assert.equal(app.calls.planAppends, 0, 'composition recovery never writes a Plan revision');
  assert.equal(app.calls.apiProviderCalls, 0, 'the API correction and Keep/Dismiss actions never invoke a provider');
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});

test('a reviewed saved-section correction replaces only its target before a new whole-score review',async()=>{
  const fx=fixture({engineeringFixture:true}),app=appFor(fx),source=clone(fx.correctedUnit),attempt=fx.run.state.attempts.at(-1);
  attempt.status='completed';attempt.validationFailed=false;attempt.output=clone(source);attempt.outputSha256=hash(source);
  const evidence={status:'completed',httpStatus:200,requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(source)}]}]};
  attempt.evidenceSummary.providerOutputSha256=hash(evidence.output);fx.receipts.set(attempt.id,{output:source,evidence});
  fx.run.state.units=[source,fx.refrainUnit].map(unit=>validateCompositionUnitV3(unit,{planDocument:fx.planDocument,planRevisionId,planSha256:fx.run.state.planSha256,runId,occurrenceId:unit.occurrenceId}));
  const composition=assembleCompositionV3({planDocument:fx.planDocument,planRevisionId,planSha256:fx.run.state.planSha256,runId,planReviewId:reviewId,referenceSetSha256:fx.run.state.referenceSetSha256,units:fx.run.state.units,title:fx.run.state.compositionTitle});
  fx.run.state.requiresPlanConformance=true;fx.run.state.composition=composition;fx.run.state.compositionSha256=hash(composition);fx.run.state.planConformance={contractVersion:1,status:'review_required',planSha256:fx.run.state.planSha256,compositionSha256:hash(composition),failedOccurrenceIds:['verse'],assessment:{issues:['The opening needs its approved open fifth.']}};
  const originalReceipt=clone(fx.receipts.get(attempt.id)),originalUnits=clone(fx.run.state.units),originalAttempts=clone(fx.run.state.attempts);
  const loaded=await dispatchPhaseARoute({method:'GET',pathname:app.path('correction'),query:{occurrenceId:'verse'}},app.options),candidate=loaded.body.candidate;
  assert.equal(candidate.source.replacesExistingUnit,true);assert.equal(candidate.source.targetUnitIndex,0);
  const corrected=clone(candidate.baselineUnit);corrected.events[0].kind='chord';corrected.events[0].pitchesMidi=[52,59];delete corrected.events[0].midi;
  const proposed=await dispatchPhaseARoute({method:'POST',pathname:app.path('correction'),body:{occurrenceId:'verse',attemptId:attempt.id,expectedStateSha256:candidate.runStateSha256,candidateSha256:candidate.candidateSha256,correctedUnit:corrected,reason:'Write the approved opening fifth.',engineeringDecision:true}},app.options);
  const kept=await decide(app,proposed.body.proposal,proposed.body.runStateSha256,'keep-correction');assert.deepEqual(kept.body.run.state.units,originalUnits,'Keep records the decision; attaching it is a deliberate continuation.');
  const snapshots=[];let providerCalls=0;
  const options={repo:{checkpointCompositionRun:async input=>{snapshots.push(clone(input));return true;},recordCompositionProviderAttempt:async()=>({id:uuid()})},evidenceStore:{append:async()=>{},recover:async()=>null,readCompleted:async({attemptId})=>clone(fx.receipts.get(attemptId)||null)},invoke:async()=>{providerCalls++;assert.fail('Existing complete sections must not be generated again.');},begin:async()=>({thread:{id:'thread'},message:{id:'message'}}),save:async()=>({proposal:{id:'corrected-complete-proposal'}})};
  const result=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid()},options);
  assert.equal(result.failure,undefined,JSON.stringify(result));assert.equal(providerCalls,0);
  const state=snapshots.at(-1).state;assert.deepEqual(state.units[1],originalUnits[1]);assert.deepEqual(state.attempts,originalAttempts);assert.deepEqual(fx.receipts.get(attempt.id),originalReceipt);assert.equal(state.units[0].events[0].kind,'chord');assert.equal(state.unitRecoveryAttachments[0].targetUnitIndex,0);assert.equal(state.unitRecoveryAttachments[0].sourceAuditSha256,proposed.body.proposal.source.sourceAuditSha256);
  const resumed=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid(),state},options);assert.equal(resumed.failure,undefined,JSON.stringify(resumed));assert.equal(snapshots.at(-1).state.unitRecoveryAttachments.length,1);
});

test('a seeded occurrence with a semantic audit selects its exact repair receipt before imported-source recovery',async()=>{
  const fx=fixture(),app=appFor(fx),attemptId=uuid(),stage='semantic_repair:fixture:verse';
  fx.run.state.seedSource={kind:'completed_composition_continuation'};
  fx.run.state.semanticRepairs=[{occurrenceId:'verse',stage}];
  fx.run.state.attempts.push({id:attemptId,stage,status:'completed'});
  app.options.repo.getCompositionContinuationSource=async()=>{throw new Error('The repaired target must use its exact semantic receipt.');};
  app.options.compositionEvidence.readCompleted=async request=>{
    app.calls.receiptReads++;assert.equal(request.attemptId,attemptId);return null;
  };
  await assert.rejects(dispatchPhaseARoute({method:'GET',pathname:app.path('correction'),query:{occurrenceId:'verse'}},app.options),error=>error.code==='composition_receipt_unavailable');
  assert.equal(app.calls.receiptReads,1);assert.equal(app.calls.updates,0);
});
