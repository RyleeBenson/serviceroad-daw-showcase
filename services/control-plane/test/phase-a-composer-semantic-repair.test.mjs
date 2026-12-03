import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import {
  buildCompositionContinuationRecoveryCandidate,
  buildCompositionContinuationRecoveryProposal
} from '../src/composition-continuation-recovery.mjs';
import { buildCompositionPlanConformanceRequest } from '../src/composition-plan-conformance.mjs';
import { decodeCompositionEventTable } from '../src/composition-event-table.mjs';
import { buildCompositionSemanticRepairRequest, validateCompositionSemanticRepairHistory } from '../src/composition-semantic-repair.mjs';
import { buildCompositionUnitRecoveryCandidate, buildCompositionUnitRecoveryProposal } from '../src/composition-unit-recovery.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const uuid = () => randomUUID();

function expandSemanticTargetUnit(request, compactValue = request.input.target.baselineUnit) {
  const unit = clone(compactValue);
  const ref = unit.eventsRef;
  if (!ref) return unit;
  const events = ref.source === 'wholeScore.eventTable'
    ? decodeCompositionEventTable(request.input.wholeScore.eventTable)
    : clone(request.input.wholeScore.events);
  const occurrence = request.input.wholeScore.occurrences.find(item => item.id === ref.occurrenceId);
  assert.ok(occurrence);
  const offset = occurrence.startBeat;
  unit.events = ref.eventIndices.map(index => {
    const event = clone(events[index]);
    const n = BigInt(event.startBeat.n) * BigInt(offset.d) - BigInt(offset.n) * BigInt(event.startBeat.d);
    const d = BigInt(event.startBeat.d) * BigInt(offset.d);
    let left = n < 0n ? -n : n, right = d;
    while (right) [left, right] = [right, left % right];
    const divisor = left || 1n;
    event.startBeat = { n: Number(n / divisor), d: Number(d / divisor) };
    return event;
  });
  delete unit.eventsRef;
  assert.equal(hash(unit), ref.unitSha256, 'the event indices and offset must reconstruct the exact saved unit');
  return unit;
}

function fixtureRun() {
  const planDocument = {
    schemaVersion: 2,
    title: 'Semantic Repair Fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental guitar',
      brief: 'Carry a compact C idea into a clear G ending.',
      vocalTreatment: 'Instrumental.',
      durationSeconds: 4,
      parts: [{ id: 'guitar', name: 'Guitar', role: 'Carry the written guitar phrase.', kind: 'pitched', required: true }],
      occurrences: [
        { id: 'intro', name: 'Intro', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['guitar'],
          harmonicIntent: 'Establish C.', recurringIdeaIds: [], transitionIntent: 'Carry the last note into the ending.' },
        { id: 'ending', name: 'Ending', startBeat: beat(4), durationBeats: beat(4), requiredPartIds: ['guitar'],
          harmonicIntent: 'Resolve to G.', recurringIdeaIds: [], transitionIntent: 'Finish the arrangement.' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'End on the written G note.' },
      openChoices: []
    }
  };
  const run = {
    id: uuid(), songId: uuid(), reviewId: uuid(), leaseToken: uuid(), status: 'running',
    state: {
      schemaVersion: 1,
      baseRevisionId: uuid(),
      planDocument,
      planSha256: hash(planDocument),
      referenceSetSha256: hash([]),
      references: [],
      compositionTitle: planDocument.title,
      palette: { motifs: [], harmonicVocabulary: ['C', 'G'], partVocabulary: [], developmentStrategy: 'Keep the phrase direct.' },
      attempts: [],
      units: [],
      failure: null,
      requiresPlanConformance: true
    }
  };
  const unit = (occurrenceId, midi) => {
    const value = {
      schemaVersion: 1, runId: run.id, planRevisionId: run.state.baseRevisionId,
      planSha256: run.state.planSha256, occurrenceId,
      voices: [{ id: occurrenceId + ':guitar', partId: 'guitar', name: 'Guitar', kind: 'pitched' }],
      events: [{ id: occurrenceId + ':entry', partId: 'guitar', voiceId: occurrenceId + ':guitar',
        startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi }],
      harmony: [], motifs: [], grooveMap: []
    };
    if (occurrenceId === 'intro') {
      value.transition = { fromOccurrenceId: 'intro', toOccurrenceId: 'ending',
        intent: 'Carry the last note into the ending.', eventIds: ['intro:entry', 'ending:entry'] };
    } else {
      value.ending = { occurrenceId: 'ending', intent: 'End on the written G note.', eventIds: ['ending:entry'] };
    }
    return validateCompositionUnitV3(value, {
      planDocument, planRevisionId: run.state.baseRevisionId, planSha256: run.state.planSha256,
      runId: run.id, occurrenceId
    });
  };
  run.state.units = [unit('intro', 60), unit('ending', 67)];
  run.state.composition = assembleCompositionV3({
    planDocument, planRevisionId: run.state.baseRevisionId, planSha256: run.state.planSha256,
    runId: run.id, planReviewId: run.reviewId, referenceSetSha256: run.state.referenceSetSha256,
    units: run.state.units, title: run.state.compositionTitle
  });
  run.state.compositionSha256 = hash(run.state.composition);
  return run;
}

function semanticRequestSha256({ input, instructions, schema }) {
  return hash({
    model: 'serviceroad-coproducer-luna',
    instructions: instructions + '\nReturn one JSON object only.',
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Return JSON for this musical task.\n' + stableJson(input) }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: 128000,
    store: false,
    stream: true,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema, strict: true } }
  });
}

function evidenceFor({ input, instructions, schema, value, requestSha256 }) {
  return {
    requestedModel: 'gpt-6-luna',
    model: 'gpt-6-luna-2026-09-22',
    resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna',
    reasoningEffort: 'max',
    maxOutputTokens: 128000,
    responseStream: true,
    httpStatus: 200,
    status: 'completed',
    responseId: uuid(),
    completedAt: '2026-09-29T18:30:00.000Z',
    requestSha256,
    instructions,
    input: clone(input),
    responseFormat: { type: 'json_schema', name: 'phase_a_music', schema: clone(schema), strict: true },
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function assessmentFor(request, negative) {
  const eventIds = requirement => {
    if (requirement.kind === 'occurrence_transition') return ['intro:entry', 'ending:entry'];
    if (requirement.kind === 'ending_realization' || requirement.kind === 'final_tail_intent') return ['ending:entry'];
    if (requirement.kind === 'occurrence_harmony') return [requirement.occurrenceId + ':entry'];
    if (requirement.kind === 'motif_realization') return requirement.occurrenceIds.map(id => id + ':entry');
    return ['intro:entry', 'ending:entry'];
  };
  const requirementAssessments = request.requirements.map(requirement => {
    const failed = negative && ['occurrence_transition', 'ending_realization'].includes(requirement.kind);
    return {
      requirementId: requirement.requirementId,
      status: failed ? 'fail' : 'pass',
      eventIds: eventIds(requirement),
      reason: failed ? 'The reviewed ending relationship needs a local correction.' : 'The exact saved score fulfills this approved commitment.'
    };
  });
  return {
    status: negative ? 'review_required' : 'pass',
    requirementAssessments,
    issues: negative ? ['Correct the reviewed ending relationship.'] : []
  };
}

function harness({ finalReview = 'pass', invalidTarget = null, failFirstRepairCheckpoint = false, sourceBundle = null } = {}) {
  const snapshots = [], calls = [], saves = [], receipts = new Map(), eventReceipts = new Map();
  let latestState = null;
  let reviewCount = 0;
  let rejectedRepairCheckpoint = false;
  const options = {
    repo: {
      async checkpointCompositionRun(input) {
        const state = clone(input.state);
        const hasEndingAttempt = state.attempts.some(attempt => attempt.stage.endsWith(':ending') && attempt.stage.startsWith('semantic_repair:'));
        if (failFirstRepairCheckpoint && !rejectedRepairCheckpoint && state.semanticRepairs?.length === 1 && !hasEndingAttempt) {
          rejectedRepairCheckpoint = true;
          return false;
        }
        latestState = state;
        snapshots.push({ ...clone(input), state });
        return true;
      },
      async recordCompositionProviderAttempt() { return { id: uuid() }; },
      async getCompositionContinuationSource(_songId, sourceRunId) {
        if (sourceBundle && sourceBundle.sourceRun.id === sourceRunId) return clone(sourceBundle);
        throw new Error('This fixture has no matching imported continuation source.');
      }
    },
    evidenceStore: {
      async append(event) {
        if (event.eventType === 'completed') receipts.set(event.attemptId, clone(event.payload));
        eventReceipts.set(event.attemptId + ':' + event.eventType, clone(event.payload));
      },
      async recover({ attemptId }) { return receipts.get(attemptId) ?? null; },
      async readCompleted({ attemptId }) { return receipts.get(attemptId) ?? null; },
      async readEvent({ attemptId, eventType }) {
        const payload = eventReceipts.get(attemptId + ':' + eventType);
        return payload ? { payload: clone(payload) } : null;
      }
    },
    begin: async () => ({ thread: { id: 'thread' }, message: { id: 'message' } }),
    save: async request => { saves.push(clone(request)); return { proposal: { id: 'proposal-' + saves.length }, compositionRunCompleted: true }; },
    invoke: async request => {
      const { beforeDispatch: _beforeDispatch, ...recordedRequest } = request;
      calls.push(clone(recordedRequest));
      if (request.input?.target?.occurrenceId) {
        const targetId = request.input.target.occurrenceId;
        const unit = expandSemanticTargetUnit(request);
        if (targetId === invalidTarget) unit.occurrenceId = 'wrong-occurrence';
        else unit.events[0].midi = targetId === 'intro' ? 62 : 69;
        const evidence = evidenceFor({ ...request, value: unit, requestSha256: semanticRequestSha256(request) });
        return { value: unit, evidence };
      }

      const prepared = buildCompositionPlanConformanceRequest({ planDocument: latestState.planDocument, composition: latestState.composition, promptEncodingVersion: request.input.promptEncodingVersion ?? 1 });
      assert.equal(prepared.compositionSha256, request.input.compositionSha256, 'review input must bind the saved score');
      const negative = reviewCount++ === 0 || finalReview === 'negative';
      const value = assessmentFor(prepared, negative);
      return { value, evidence: evidenceFor({ ...prepared, value, requestSha256: prepared.providerRequestSha256 }) };
    }
  };
  return {
    options, snapshots, calls, saves, receipts,
    get latestState() { return latestState; },
    semanticCalls: () => calls.filter(request => request.input?.target?.occurrenceId),
    get repairCheckpointRejected() { return rejectedRepairCheckpoint; }
  };
}

function manualOnlyFixture(){
  const run=fixtureRun();run.status='review_required';
  const conformance=buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition:run.state.composition,promptEncodingVersion:4});
  const assessment=assessmentFor(conformance,true),failed=new Set();
  for(const item of assessment.requirementAssessments){
    if(item.status!=='pass'){
      const requirement=conformance.requirements.find(candidate=>candidate.requirementId===item.requirementId);
      for(const occurrenceId of requirement?.occurrenceIds||[])failed.add(occurrenceId);
    }
  }
  run.state.planConformance={contractVersion:1,status:'review_required',planSha256:run.state.planSha256,
    compositionSha256:run.state.compositionSha256,evidenceSha256:'b'.repeat(64),requirements:clone(conformance.requirements),assessment,
    failedOccurrenceIds:run.state.planDocument.musicalPlan.occurrences.map(item=>item.id).filter(id=>failed.has(id)),providerAttemptId:uuid()};
  const staleRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'intro'});
  assert.ok(staleRequest);
  run.state.semanticRepairIntents=[clone(staleRequest.intent)];
  const oldSemanticAttempt={id:uuid(),stage:staleRequest.stage,attempt:0,status:'failed',
    error:{code:'provider_rate_limit_exceeded',message:'The earlier request did not return a completed unit.'}};
  run.state.attempts.push(oldSemanticAttempt);

  const sourceUnit=clone(run.state.units[0]);
  const providerEvidence={requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna-2026-09-22',reasoningEffort:'max',
    httpStatus:200,status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(sourceUnit)}]}]};
  const sourceAttempt={id:uuid(),stage:'occurrence:intro',attempt:0,status:'completed',outputSha256:hash(sourceUnit),
    evidenceSummary:{providerOutputSha256:hash(providerEvidence.output)}};
  run.state.attempts.push(sourceAttempt);
  const receipt={output:sourceUnit,evidence:providerEvidence};
  const candidate=buildCompositionUnitRecoveryCandidate({run,attemptId:sourceAttempt.id,occurrenceId:'intro',receipt});
  const correctedUnit=clone(candidate.baselineUnit);correctedUnit.events[0].midi=65;
  const proposal=buildCompositionUnitRecoveryProposal({run,candidate,receipt,correctedUnit,
    reason:'Keep the reviewed correction and assess its complete arrangement.'});
  proposal.status='kept';proposal.reviewedAt='2026-09-29T19:00:00.000Z';
  run.state.unitRecoveryDecisions=[proposal];
  const selection={mode:'manual_only',decisionId:proposal.id,selectedAt:'2026-09-29T19:01:00.000Z',sourceStateSha256:hash(run.state)};
  run.state.manualRecoveryMode=selection;run.state.manualRecoveryDecisions=[clone(selection)];
  return {run,proposal,receipt,sourceAttempt,oldSemanticAttempt,selection,staleIntent:staleRequest.intent};
}

function withTwoIntroCalls(run) {
  for (let index = 0; index < 2; index += 1) {
    run.state.attempts.push({ id: uuid(), stage: 'occurrence:intro', attempt: index, status: 'completed', outputSha256: 'a'.repeat(64) });
  }
  return run;
}

function importedRunWithTwoPriorIntroCalls() {
  const run = fixtureRun();
  const sourceRunId = uuid(), sourceReviewId = uuid(), sourceRevisionId = uuid(), sourceProposalId = uuid();
  const sourcePlan = clone(run.state.planDocument), sourcePlanSha256 = hash(sourcePlan);
  const sourceReferenceSetSha256 = referenceSetHash([]);
  const sourceUnits = run.state.units.map(unit => validateCompositionUnitV3({
    ...clone(unit), runId: sourceRunId, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256
  }, { planDocument: sourcePlan, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256, runId: sourceRunId, occurrenceId: unit.occurrenceId }));
  const sourceComposition = assembleCompositionV3({
    planDocument: sourcePlan, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256,
    runId: sourceRunId, planReviewId: sourceReviewId, referenceSetSha256: sourceReferenceSetSha256,
    units: sourceUnits, title: run.state.compositionTitle
  });
  const sourceRun = {
    id: sourceRunId, songId: run.songId, reviewId: sourceReviewId, proposalId: sourceProposalId, status: 'completed',
    state: {
      baseRevisionId: sourceRevisionId, planDocument: sourcePlan, planSha256: sourcePlanSha256,
      references: [], referenceSetSha256: sourceReferenceSetSha256,
      palette: clone(run.state.palette), units: sourceUnits,
      attempts: [
        { id: uuid(), stage: 'occurrence:intro', attempt: 0, status: 'completed', outputSha256: hash(sourceUnits[0]) },
        { id: uuid(), stage: 'occurrence:intro', attempt: 1, status: 'completed', outputSha256: hash(sourceUnits[0]) },
        { id: uuid(), stage: 'occurrence:ending', attempt: 0, status: 'completed', outputSha256: hash(sourceUnits[1]) }
      ],
      composition: sourceComposition, compositionSha256: hash(sourceComposition), requiresPlanConformance: false
    }
  };
  const sourceProposal = {
    id: sourceProposalId, songId: run.songId, baseRevisionId: sourceRevisionId, status: 'stale', appliedRevisionId: null,
    operations: [{ type: 'compose_reviewed_plan', runId: sourceRunId, reviewId: sourceReviewId,
      planSha256: sourcePlanSha256, referenceSetSha256: sourceReferenceSetSha256,
      composition: sourceComposition, compositionSha256: hash(sourceComposition) }],
    beforeDocument: sourcePlan,
    afterDocument: { ...clone(sourcePlan), schemaVersion: 2, composition: clone(sourceComposition) }
  };
  const seed = buildCompositionContinuationSeed({
    sourceRun, sourceProposal, newRunId: run.id, planDocument: run.state.planDocument,
    planRevisionId: run.state.baseRevisionId, planSha256: run.state.planSha256,
    planReviewId: run.reviewId, referenceSetSha256: run.state.referenceSetSha256, references: []
  });
  run.state.seedSource = seed.seedSource;
  run.state.seededUnits = clone(seed.units);
  run.state.seededPalette = clone(seed.palette);
  run.state.palette = clone(seed.palette);
  run.state.units = clone(seed.units);
  run.state.composition = assembleCompositionV3({
    planDocument: run.state.planDocument, planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256, runId: run.id, planReviewId: run.reviewId,
    referenceSetSha256: run.state.referenceSetSha256, units: run.state.units,
    title: run.state.compositionTitle
  });
  run.state.compositionSha256 = hash(run.state.composition);
  return { run, sourceBundle: { sourceRun, sourceProposal, sourceAppliedPlan: null } };
}

test('claimed leased run prepares every failed occurrence from one negative snapshot and publishes only the newly reviewed merged score', async () => {
  const run = fixtureRun(), beforeUnits = clone(run.state.units), h = harness();
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure, undefined, JSON.stringify(result));
  assert.ok(result.proposal);
  const semantic = h.semanticCalls();
  assert.equal(semantic.length, 2);
  assert.deepEqual(semantic.map(request => request.input.target.occurrenceId), ['intro', 'ending']);
  assert.equal(new Set(semantic.map(request => request.input.sourceCompositionSha256)).size, 1);
  assert.equal(new Set(semantic.map(request => request.input.sourcePlanConformanceSha256)).size, 1);
  assert.ok(semantic.every(request => request.input.promptEncodingVersion === 3));
  assert.deepEqual(semantic.map(request => expandSemanticTargetUnit(request)), beforeUnits,
    'both requests are prepared against the same exact pre-repair units');
  const state = h.latestState;
  assert.deepEqual(state.semanticRepairIntents.map(intent => intent.occurrenceId), ['intro', 'ending']);
  assert.equal(state.semanticRepairs.length, 2);
  assert.equal(state.semanticRepairs[0].sourceCompositionSha256, state.semanticRepairs[1].sourceCompositionSha256);
  assert.equal(state.units[0].events[0].midi, 62);
  assert.equal(state.units[1].events[0].midi, 69);
  assert.equal(state.planConformance.status, 'pass');
  assert.equal(state.planConformance.compositionSha256, state.compositionSha256);
  assert.equal(state.composition.events.find(event => event.id === 'intro:entry').midi, 62);
  assert.equal(state.composition.events.find(event => event.id === 'ending:entry').midi, 69);
  assert.equal(h.calls.filter(request => request.input?.composition).length, 2,
    'the changed whole score receives a separate final Luna review');
  assert.equal(h.saves.length, 1);
  const saved = h.saves[0].compiled.operations[0];
  assert.equal(saved.compositionSha256, state.compositionSha256);
  assert.deepEqual(saved.composition, state.composition, 'publication uses the merged, newly reviewed score');
  const completedRun = { ...run, status: 'completed', state: clone(state) };
  const replayed = validateCompositionSemanticRepairHistory({ run: completedRun });
  assert.equal(replayed.compositionSha256, state.compositionSha256,
    'Apply-time attestation can replay the exact repair history after SQL marks the run completed');
  assert.equal(buildCompositionSemanticRepairRequest({ run: completedRun, occurrenceId: 'intro' }), null,
    'completed history is readable for attestation but cannot authorize a new repair');
});

test('a target with two actual attempts is skipped while another failed target gets its one remaining repair', async () => {
  const run = withTwoIntroCalls(fixtureRun()), h = harness({ finalReview: 'negative' });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure?.code, 'composition_plan_conformance_required');
  assert.deepEqual(h.semanticCalls().map(request => request.input.target.occurrenceId), ['ending']);
  assert.equal(h.latestState.semanticRepairIntents.length, 1);
  assert.equal(h.latestState.semanticRepairIntents[0].occurrenceId, 'ending');
  assert.equal(h.latestState.semanticRepairs.length, 1);
  assert.equal(h.saves.length, 0, 'a still-negative whole score cannot be published');
});

test('two source-lineage dispatches exhaust an imported target while its sibling remains eligible', async () => {
  const { run, sourceBundle } = importedRunWithTwoPriorIntroCalls();
  const h = harness({ finalReview: 'negative', sourceBundle });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure?.code, 'composition_plan_conformance_required');
  assert.deepEqual(h.semanticCalls().map(request => request.input.target.occurrenceId), ['ending']);
  assert.equal(h.latestState.semanticRepairIntents.length, 1);
  assert.equal(h.latestState.semanticRepairIntents[0].occurrenceId, 'ending');
  assert.equal(h.latestState.semanticRepairIntents[0].dispatchCountBefore, 1,
    'the ending retains one actual attempt from its authenticated source run');
  assert.equal(h.latestState.semanticRepairs.length, 1);
  assert.equal(h.saves.length, 0);
});

test('composer attaches an imported correction after an automatic repair to a different occurrence and preserves both histories', async () => {
  const { run, sourceBundle } = importedRunWithTwoPriorIntroCalls();
  const h = harness({ finalReview: 'negative', sourceBundle });
  const first = await executeCompositionRun(run, h.options);
  assert.equal(first.failure?.code, 'composition_plan_conformance_required');
  assert.equal(h.latestState.semanticRepairs.length, 1);
  assert.equal(h.latestState.semanticRepairs[0].occurrenceId, 'ending');
  assert.equal(h.latestState.units[1].events[0].midi, 69, 'the ending keeps its completed automatic repair');

  const stoppedRun = { ...run, status: 'review_required', state: clone(h.latestState) };
  const history = validateCompositionSemanticRepairHistory({ run: stoppedRun, sourceRuns: [sourceBundle] });
  const candidate = buildCompositionContinuationRecoveryCandidate({ run: stoppedRun, ...sourceBundle,
    semanticRepairHistory: history, occurrenceId: 'intro' });
  assert.deepEqual(candidate.baselineUnit, stoppedRun.state.units[0], 'the correction starts from the saved current imported unit');
  assert.equal(candidate.source.compositionSha256, stoppedRun.state.compositionSha256,
    'the candidate pins the current score after the separate ending repair');
  const corrected = clone(candidate.baselineUnit); corrected.events[0].midi = 61;
  const proposal = buildCompositionContinuationRecoveryProposal({ run: stoppedRun, candidate, ...sourceBundle,
    semanticRepairHistory: history, correctedUnit: corrected, reason: 'Clarify the imported intro while retaining the repaired ending.' });
  stoppedRun.state.unitRecoveryDecisions = [{ ...proposal, status: 'kept', reviewedAt: '2026-09-30T05:00:00.000Z' }];

  const resumed = await executeCompositionRun({ ...stoppedRun, status: 'running', leaseToken: uuid() }, h.options);
  assert.equal(resumed.failure?.code, 'composition_plan_conformance_required', JSON.stringify(resumed));
  assert.equal(h.latestState.semanticRepairs.length, 1, 'the existing automatic audit remains unchanged');
  assert.equal(h.latestState.semanticRepairs[0].occurrenceId, 'ending');
  assert.equal(h.latestState.units[0].events[0].midi, 61, 'the kept imported correction is attached to its exact target');
  assert.equal(h.latestState.units[1].events[0].midi, 69, 'the neighboring automatic repair is preserved');
  assert.equal(h.latestState.unitRecoveryAttachments.length, 1);
  assert.equal(h.latestState.unitRecoveryAttachments[0].decisionId, proposal.id);
  assert.equal(h.semanticCalls().length, 1, 'recovery does not repeat the completed automatic provider request');
  assert.equal(h.saves.length, 0, 'the still-negative full-score review remains unpublished');

  // A second correction to the same imported occurrence must replay against
  // the first attachment as its exact predecessor, even though the semantic
  // audit and the first attachment were already persisted before this restart.
  const correctionRun = { ...stoppedRun, status: 'review_required', state: clone(h.latestState) };
  const firstSource = { decisionId: proposal.id, ...sourceBundle };
  const correctionHistory = validateCompositionSemanticRepairHistory({ run: correctionRun,
    sourceRuns: [sourceBundle], continuationSources: [firstSource] });
  const secondCandidate = buildCompositionContinuationRecoveryCandidate({ run: correctionRun, ...sourceBundle,
    semanticRepairHistory: correctionHistory, occurrenceId: 'intro' });
  assert.equal(secondCandidate.source.predecessor.decisionId, proposal.id,
    'the second proposal names the first correction in the same-target chain');
  const secondCorrected = clone(secondCandidate.baselineUnit); secondCorrected.events[0].midi = 60;
  const secondProposal = buildCompositionContinuationRecoveryProposal({ run: correctionRun, candidate: secondCandidate,
    ...sourceBundle, semanticRepairHistory: correctionHistory, correctedUnit: secondCorrected,
    reason: 'Make one final exact change to the imported intro.' });
  const savedSecondProposal = { ...secondProposal, status: 'kept', reviewedAt: '2026-09-30T05:01:00.000Z' };
  correctionRun.state.unitRecoveryDecisions.push(savedSecondProposal);

  const secondResume = await executeCompositionRun({ ...correctionRun, status: 'running', leaseToken: uuid() }, h.options);
  assert.equal(secondResume.failure?.code, 'composition_plan_conformance_required', JSON.stringify(secondResume));
  assert.deepEqual(h.latestState.unitRecoveryAttachments.map(item => item.decisionId), [proposal.id, secondProposal.id]);
  assert.equal(h.latestState.units[0].events[0].midi, 60, 'the second correction is the exact final imported unit');
  assert.equal(h.latestState.units[1].events[0].midi, 69, 'the automatic correction to the neighboring section remains intact');
  assert.equal(h.semanticCalls().length, 1, 'neither restart repeats the saved automatic repair');

  const replayed = validateCompositionSemanticRepairHistory({ run: { ...correctionRun, status: 'review_required', state: clone(h.latestState) },
    sourceRuns: [sourceBundle], continuationSources: [firstSource, { decisionId: secondProposal.id, ...sourceBundle }] });
  assert.deepEqual(replayed.units, h.latestState.units, 'the mixed automatic and repeated imported-correction history replays on restart');
  assert.equal(replayed.compositionSha256, h.latestState.compositionSha256);
});

test('a passing review after a kept manual change skips a saved but unattempted semantic intent', async () => {
  const run = fixtureRun();
  run.status = 'review_required';
  const conformance = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition: run.state.composition, promptEncodingVersion: 4 });
  const assessment = assessmentFor(conformance, true);
  const failed = new Set();
  for (const item of assessment.requirementAssessments) {
    if (item.status !== 'pass') {
      const requirement = conformance.requirements.find(candidate => candidate.requirementId === item.requirementId);
      for (const occurrenceId of requirement?.occurrenceIds ?? []) failed.add(occurrenceId);
    }
  }
  run.state.planConformance = {
    contractVersion: 1, status: 'review_required', planSha256: run.state.planSha256,
    compositionSha256: run.state.compositionSha256, evidenceSha256: 'a'.repeat(64),
    requirements: clone(conformance.requirements), assessment,
    failedOccurrenceIds: run.state.planDocument.musicalPlan.occurrences.map(item => item.id).filter(id => failed.has(id)),
    providerAttemptId: uuid()
  };
  const pendingRequest = buildCompositionSemanticRepairRequest({ run, occurrenceId: 'intro' });
  assert.ok(pendingRequest);
  run.state.semanticRepairIntents = [clone(pendingRequest.intent)];

  const sourceUnit = clone(run.state.units[0]);
  const providerEvidence = {
    requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna-2026-09-22', reasoningEffort: 'max',
    httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(sourceUnit) }] }]
  };
  const sourceAttempt = { id: uuid(), stage: 'occurrence:intro', attempt: 0, status: 'completed',
    output: clone(sourceUnit), outputSha256: hash(sourceUnit), evidenceSummary: { providerOutputSha256: hash(providerEvidence.output) } };
  run.state.attempts = [sourceAttempt];
  const receipt = { output: clone(sourceUnit), evidence: providerEvidence };
  const candidate = buildCompositionUnitRecoveryCandidate({ run, attemptId: sourceAttempt.id, occurrenceId: 'intro', receipt });
  const correctedUnit = clone(candidate.baselineUnit);
  correctedUnit.events[0].midi = 65;
  const decision = buildCompositionUnitRecoveryProposal({ run, candidate, receipt, correctedUnit,
    reason: 'Keep the reviewed change that now satisfies the intro commitment.' });
  run.state.unitRecoveryDecisions = [{ ...decision, status: 'kept', reviewedAt: '2026-09-30T05:10:00.000Z' }];

  const h = harness();
  h.receipts.set(sourceAttempt.id, receipt);
  await h.options.repo.checkpointCompositionRun({ songId: run.songId, id: run.id, state: run.state, status: 'review_required' });
  h.options.invoke = async request => {
    if (request.input?.target?.occurrenceId) throw new Error('A stale saved intent must not dispatch after the passing review.');
    const prepared = buildCompositionPlanConformanceRequest({ planDocument: h.latestState.planDocument, composition: h.latestState.composition, promptEncodingVersion: request.input.promptEncodingVersion ?? 1 });
    assert.equal(prepared.compositionSha256, request.input.compositionSha256);
    const value = assessmentFor(prepared, false);
    return { value, evidence: evidenceFor({ ...prepared, value, requestSha256: prepared.providerRequestSha256 }) };
  };

  const result = await executeCompositionRun({ ...run, status: 'running', leaseToken: uuid() }, h.options);
  assert.equal(result.failure, undefined, JSON.stringify(result));
  assert.ok(result.proposal);
  assert.equal(h.semanticCalls().length, 0, 'the old negative-score intent is not retried after manual correction passes review');
  assert.equal(h.latestState.semanticRepairIntents.length, 1, 'the original prepared intent remains immutable history');
  assert.equal(h.latestState.attempts.some(attempt => attempt.stage === pendingRequest.stage), false,
    'no attempt is invented for the unattempted intent');
  assert.equal(h.latestState.units[0].events[0].midi, 65);
  assert.equal(h.latestState.planConformance.status, 'pass');
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].compiled.operations[0].compositionSha256, h.latestState.compositionSha256,
    'the saved proposal uses the manually corrected score that passed the new review');
});

test('manual-only recovery attaches one kept correction, reviews the whole score, and preserves failed automatic evidence on a negative result and restart',async()=>{
  const fx=manualOnlyFixture(),h=harness({finalReview:'negative'});
  h.receipts.set(fx.sourceAttempt.id,clone(fx.receipt));
  const oldAttemptBefore=clone(fx.oldSemanticAttempt),intentBefore=clone(fx.staleIntent);
  const first=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid()},h.options);
  assert.equal(first.failure?.code,'composition_plan_conformance_required',JSON.stringify(first));
  assert.equal(h.semanticCalls().length,0,'manual-only mode does not dispatch the saved automatic section intent');
  assert.equal(h.calls.filter(request=>request.input?.compositionSha256).length,1,'the updated complete score receives one review');
  assert.deepEqual(h.latestState.units[0],fx.proposal.correctedUnit,'only the selected kept section was attached');
  assert.deepEqual(h.latestState.semanticRepairIntents,[intentBefore],'the automatic intent remains unchanged');
  assert.deepEqual(h.latestState.attempts.find(item=>item.id===oldAttemptBefore.id),oldAttemptBefore,'the earlier failed provider evidence is unchanged');
  assert.equal(h.latestState.manualRecoveryMode.mode,'manual_only','a negative review preserves the manual-only mode across restarts');
  assert.equal(h.latestState.unitRecoveryAttachments.length,1);
  const callsBeforeRestart=h.calls.length;
  const resumed=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid(),state:clone(h.latestState)},h.options);
  assert.equal(resumed.failure?.code,'composition_plan_conformance_required',JSON.stringify(resumed));
  assert.equal(h.semanticCalls().length,0,'an ordinary resume inherits manual-only mode and still does not dispatch section repair');
  assert.equal(h.calls.length,callsBeforeRestart,'the exact already-completed review is reused after restart');
  assert.deepEqual(h.latestState.semanticRepairIntents,[intentBefore]);
  assert.deepEqual(h.latestState.attempts.find(item=>item.id===oldAttemptBefore.id),oldAttemptBefore);
});

test('manual-only recovery publishes only after the corrected complete score passes review',async()=>{
  const fx=manualOnlyFixture(),h=harness();
  h.receipts.set(fx.sourceAttempt.id,clone(fx.receipt));
  let reviewCount=0;
  h.options.reviewPlanConformance=async({request,composition})=>{
    reviewCount+=1;
    assert.equal(request.compositionSha256,hash(composition),'review binds the exact corrected full score');
    return {contractVersion:1,status:'pass',planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:assessmentFor(request,false),failedOccurrenceIds:[]};
  };
  h.options.invoke=async request=>{
    if(request.input?.target?.occurrenceId)throw new Error('manual-only recovery must not dispatch a section request');
    throw new Error('the injected whole-score review is the only allowed provider boundary in this test');
  };
  const result=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid()},h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result));
  assert.ok(result.proposal);
  assert.equal(reviewCount,1);
  assert.equal(h.latestState.planConformance.status,'pass');
  assert.equal(h.latestState.semanticRepairIntents.length,1,'the old intent remains immutable history after a pass');
  assert.equal(h.latestState.attempts.some(item=>item.stage===fx.staleIntent.stage),true,'the retained failed request is not erased');
  assert.equal(h.latestState.units[0].events[0].midi,65);
  assert.deepEqual(h.saves[0].compiled.operations[0].composition,h.latestState.composition);
  assert.equal(h.saves[0].compiled.operations[0].compositionSha256,h.latestState.compositionSha256);
});

test('manual-only recovery refuses more than one kept unattached correction',async()=>{
  const fx=manualOnlyFixture(),h=harness();
  fx.run.state.unitRecoveryDecisions.push({...clone(fx.proposal),id:uuid(),status:'kept'});
  const result=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid()},h.options);
  assert.equal(result.failure?.code,'composition_manual_recovery_unavailable');
  assert.equal(h.calls.length,0,'invalid manual-only authorization is rejected before any review or section request');
  assert.equal(h.latestState.unitRecoveryAttachments?.length??0,0,'no correction is partially attached');
});

test('an invalid target is retained, an independent prepared target can finish, and final review still controls publication', async () => {
  const run = fixtureRun(), beforeUnits = clone(run.state.units), h = harness({ invalidTarget: 'intro', finalReview: 'negative' });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure?.code, 'composition_plan_conformance_required');
  assert.deepEqual(h.semanticCalls().map(request => request.input.target.occurrenceId), ['intro', 'ending'],
    'the independent prepared target proceeds once despite the first target local failure');
  assert.equal(h.latestState.semanticRepairs.length, 1);
  assert.equal(h.latestState.semanticRepairs[0].occurrenceId, 'ending');
  assert.deepEqual(h.latestState.units[0], beforeUnits[0], 'the invalid result never partially replaces its target');
  assert.equal(h.latestState.units[1].events[0].midi, 69, 'the other target attaches its independently validated correction');
  assert.equal(h.latestState.semanticRepairFailures.length, 1);
  assert.equal(h.latestState.semanticRepairFailures[0].occurrenceId, 'intro');
  assert.equal(h.saves.length, 0);
  const failed = h.latestState.attempts.find(item => item.stage.endsWith(':intro') && item.stage.startsWith('semantic_repair:'));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.validationFailed, true);
  assert.ok(await h.options.evidenceStore.readCompleted({ runId: run.id, attemptId: failed.id }),
    'the original completed provider receipt remains readable after the validation-failed tombstone');

  const resumed = await executeCompositionRun({ ...run, status: 'running', leaseToken: uuid(), state: clone(h.latestState) }, h.options);
  assert.equal(resumed.failure?.code, 'composition_plan_conformance_required', JSON.stringify(resumed));
  assert.equal(h.semanticCalls().length, 2, 'restart does not spend a third request or repeat the failed target');
  assert.equal(h.saves.length, 0, 'the still-negative complete score remains unpublished');
});

test('resume after the first repaired target reuses its audit and dispatches only the unattempted target', async () => {
  const original = fixtureRun(), initialUnits = clone(original.state.units), h = harness({ failFirstRepairCheckpoint: true });
  const first = await executeCompositionRun(original, h.options);
  assert.equal(first.failure?.code, 'composition_cancelled');
  assert.equal(h.repairCheckpointRejected, true);
  const interrupted = h.latestState;
  assert.equal(interrupted.semanticRepairIntents.length, 2);
  assert.equal(interrupted.semanticRepairs.length, 1);
  assert.equal(interrupted.semanticRepairs[0].occurrenceId, 'intro');
  assert.equal(interrupted.units[0].events[0].midi, 62);
  assert.equal(interrupted.units[1].events[0].midi, initialUnits[1].events[0].midi);
  assert.equal(h.semanticCalls().length, 1, 'the ending request was not dispatched before interruption');

  const resumed = await executeCompositionRun({ ...original, status: 'running', leaseToken: uuid(), state: clone(interrupted) }, h.options);
  assert.equal(resumed.failure, undefined, JSON.stringify(resumed));
  assert.equal(h.semanticCalls().length, 2, 'resume does not request the already audited repair again');
  assert.deepEqual(h.semanticCalls().map(request => request.input.target.occurrenceId), ['intro', 'ending']);
  assert.equal(h.latestState.semanticRepairs.length, 2);
  assert.equal(h.latestState.planConformance.status, 'pass');
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].compiled.operations[0].compositionSha256, h.latestState.compositionSha256);
});

test('manual-only recovery refuses a passing report bound to another complete score',async()=>{
  const fx=manualOnlyFixture(),h=harness();h.receipts.set(fx.sourceAttempt.id,clone(fx.receipt));
  h.options.reviewPlanConformance=async({request})=>({contractVersion:1,status:'pass',planSha256:request.planSha256,compositionSha256:'0'.repeat(64),assessment:assessmentFor(request,false),failedOccurrenceIds:[]});
  h.options.invoke=async()=>assert.fail('Injected review is the only allowed provider boundary');
  const result=await executeCompositionRun({...fx.run,status:'running',leaseToken:uuid()},h.options);
  assert.equal(result.failure?.code,'composition_plan_conformance_required');assert.equal(h.saves.length,0);
});
