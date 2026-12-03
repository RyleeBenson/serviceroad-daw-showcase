import test from 'node:test';
import assert from 'node:assert/strict';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { buildCompositionPlanConformanceRequest } from '../src/composition-plan-conformance.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));
const BASE_TIME = '2026-09-29T16:00:00.000Z';

function fixture({ drumPart = true } = {}) {
  const planDocument = {
    schemaVersion: 2,
    title: 'Citation Recovery Fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental piano with light percussion',
      brief: 'A single sustained piano cadence with a restrained kick color.',
      durationSeconds: 0.5,
      parts: [
        { id: 'keys', name: 'Piano', role: 'Sustain the clear final pitch.', kind: 'pitched', required: true },
        ...(drumPart ? [{ id: 'drums', name: 'Drums', role: 'Use a quiet kick accent.', kind: 'percussion', required: false }] : [])
      ],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Settle on C.', recurringIdeaIds: [], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'Hold the final C through the exact bar boundary.' },
      openChoices: []
    }
  };
  const run = {
    id: 'citation_recovery_run', songId: 'citation_recovery_song', reviewId: 'citation_recovery_plan_review', leaseToken: 'lease-1',
    state: {
      baseRevisionId: 'citation_recovery_revision',
      planSha256: hash(planDocument),
      referenceSetSha256: hash([]),
      planDocument,
      references: [],
      compositionTitle: 'Citation Recovery Fixture',
      palette: { motifs: [], harmonicVocabulary: ['C'], partVocabulary: [], developmentStrategy: 'Hold the final pitch.' },
      attempts: [],
      failure: null,
      units: [{
        schemaVersion: 1,
        runId: 'citation_recovery_run',
        planRevisionId: 'citation_recovery_revision',
        planSha256: hash(planDocument),
        occurrenceId: 'ending',
        voices: [
          { id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' },
          ...(drumPart ? [{ id: 'ending:drums', partId: 'drums', name: 'Drums', kind: 'percussion' }] : [])
        ],
        events: [
          { id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60 },
          ...(drumPart ? [{ id: 'ending:drum-hit', partId: 'drums', voiceId: 'ending:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'kick' }] : [])
        ],
        harmony: [], motifs: [], grooveMap: [],
        ending: { intent: 'Hold the final C through the exact bar boundary.', eventIds: ['ending:entry'] }
      }]
    }
  };
  return run;
}

function assembled(run) {
  return assembleCompositionV3({
    planDocument: run.state.planDocument,
    planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256,
    runId: run.id,
    planReviewId: run.reviewId,
    referenceSetSha256: run.state.referenceSetSha256,
    units: run.state.units,
    title: run.state.compositionTitle
  });
}

function assessmentFor(request, { allKeysCitationsWrong = false, negativeEnding = false, unknownKeysId = null } = {}) {
  const requirementAssessments = request.requirements.map(requirement => {
    let status = 'pass';
    let eventIds;
    let reason = `The cited written event fulfills ${requirement.intent}.`;
    if (requirement.kind === 'part_role' && requirement.partId === 'keys') {
      eventIds = unknownKeysId ? ['ending:entry', 'ending:drum-hit', unknownKeysId]
        : allKeysCitationsWrong ? ['ending:drum-hit']
          : ['ending:entry', 'ending:drum-hit'];
    } else if (requirement.kind === 'part_role' && requirement.partId === 'drums') {
      eventIds = ['ending:drum-hit'];
    } else if (requirement.kind === 'ending_realization' && negativeEnding) {
      status = 'fail'; eventIds = ['ending:entry']; reason = 'The source reviewer retained an unresolved cadence finding.';
    } else {
      eventIds = ['ending:entry'];
    }
    return { requirementId: requirement.requirementId, status, eventIds, reason };
  });
  const hasNegative = requirementAssessments.some(item => item.status !== 'pass');
  return {
    status: hasNegative ? 'review_required' : 'pass',
    requirementAssessments,
    issues: negativeEnding ? ['The source review found the ending unresolved.'] : []
  };
}

function providerEvidence({ input, instructions, schema, value }) {
  const responseFormat = { type: 'json_schema', name: 'phase_a_music', schema, strict: true };
  const payload = {
    model: 'serviceroad-coproducer-luna',
    instructions: `${instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: 128000,
    store: false,
    stream: true,
    text: { format: responseFormat }
  };
  return {
    requestSha256: hash(payload),
    requestedModel: 'gpt-6-luna', model: 'gpt-6-luna-2026-09-22', resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 128000,
    responseStream: true, responseFormat, input, instructions,
    startedAt: BASE_TIME, dispatchedAt: '2026-09-29T16:00:01.000Z', completedAt: '2026-09-29T16:00:02.000Z',
    responseId: `resp-${hash(value).slice(0, 12)}`, httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function makeHarness({ run, rawValue, repairValueFactory = null, providerBehavior = null } = {}) {
  const composition = assembled(run);
  const sourceRequest = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition });
  const sourceEvidence = providerEvidence({ input: sourceRequest.input, instructions: sourceRequest.instructions, schema: sourceRequest.schema, value: rawValue });
  const sourceAttemptId = 'a7713c5f-20ed-4b07-b1f4-204312d00001';
  const sourceAttempt = {
    id: sourceAttemptId, stage: `plan_conformance:${hash(composition)}`, attempt: 0, status: 'completed',
    startedAt: BASE_TIME, completedAt: '2026-09-29T16:00:02.000Z', outputSha256: hash(rawValue)
  };
  run.state.attempts = [sourceAttempt];
  const receipts = new Map([[sourceAttemptId, { output: structuredClone(rawValue), evidence: structuredClone(sourceEvidence) }]]);
  const snapshots = [], providerCalls = [], saves = [], receiptEvents = [];
  const evidenceStore = {
    async append(event) {
      receiptEvents.push(structuredClone(event));
      if (event.eventType === 'completed') {
        const prior = receipts.get(event.attemptId);
        if (prior && stableJson(prior) !== stableJson(event.payload)) throw new Error('Attempt completion receipt is immutable.');
        receipts.set(event.attemptId, structuredClone(event.payload));
      }
    },
    async recover({ attemptId }) { return receipts.get(attemptId) ?? null; },
    async readCompleted({ attemptId }) { return receipts.get(attemptId) ?? null; }
  };
  const options = {
    evidenceStore,
    repo: {
      async checkpointCompositionRun({ state, status = 'running' }) {
        snapshots.push({ state: structuredClone(state), status });
        return true;
      },
      async recordCompositionProviderAttempt() { return { id: `sql-event-${receiptEvents.length + 1}` }; }
    },
    async begin() { return { thread: { id: 'thread-1' }, message: { id: 'message-1' } }; },
    async save(request) { saves.push(structuredClone(request)); return { proposal: { id: 'proposal-1' } }; },
    async invoke(request) {
      providerCalls.push(structuredClone({ input: request.input, instructions: request.instructions, schema: request.schema }));
      if (providerBehavior) return providerBehavior(request, { receipts, composition, sourceRequest, rawValue });
      const value = repairValueFactory?.(request);
      if (!value) throw new Error('No mock response was configured for a provider call.');
      return { value, evidence: providerEvidence({ input: request.input, instructions: request.instructions, schema: request.schema, value }) };
    }
  };
  return { options, receipts, snapshots, providerCalls, saves, receiptEvents, composition, sourceRequest, sourceAttemptId, rawValue, sourceEvidence };
}

function repairAnswer(request) {
  const reqId = request.input.missingPassingCoverage[0].requirementId;
  const eventId = (request.input.citationRepairPromptVersion===2?request.input.missingPassingCoverage[0].scopedEventRecords[0].id:request.input.missingPassingCoverage[0].candidateEventIds[0]);
  return {
    planSha256: request.input.planSha256,
    compositionSha256: request.input.compositionSha256,
    sourceRequestSha256: request.input.sourceRequestSha256,
    sourceEvidenceSha256: request.input.sourceEvidenceSha256,
    sourceOutputTextSha256: request.input.sourceOutputTextSha256,
    sourceAssessmentSha256: request.input.sourceAssessmentSha256,
    citationSanitizationSha256: request.input.citationSanitizationSha256,
    baseAssessmentSha256: request.input.baseAssessmentSha256,
    additions: [{ requirementId: reqId, addEventIds: [eventId] }]
  };
}

function latestState(harness) { return harness.snapshots.at(-1)?.state; }

test('retained completed Luna Max negative review cleans a wrong-part citation without another provider call', async () => {
  const run = fixture();
  const prepared = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition: assembled(run) });
  const rawValue = assessmentFor(prepared, { negativeEnding: true });
  const originalRaw = structuredClone(rawValue);
  const h = makeHarness({ run, rawValue });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure.code, 'composition_plan_conformance_required');
  assert.equal(h.providerCalls.length, 0);
  assert.equal(h.saves.length, 0);
  const state = latestState(h);
  assert.equal(state.planConformance.status, 'review_required');
  assert.equal(state.planConformance.providerAttemptId, h.sourceAttemptId);
  assert.equal(state.planConformance.citationRepair, undefined);
  assert.deepEqual(state.planConformance.assessment.issues, originalRaw.issues);
  assert.deepEqual(state.planConformance.assessment.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })),
    originalRaw.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })));
  assert.deepEqual(state.planConformance.citationSanitization.removed.map(item => item.eventId), ['ending:drum-hit']);
  assert.deepEqual(h.receipts.get(h.sourceAttemptId).output, originalRaw);
  assert.equal(h.receipts.get(h.sourceAttemptId).evidence.output[0].content[0].text, JSON.stringify(originalRaw));
});

test('all-out-of-scope IDs are sanitized, then exactly one citation repair is retained before proposal', async () => {
  const run = fixture();
  const prepared = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition: assembled(run) });
  const rawValue = assessmentFor(prepared, { allKeysCitationsWrong: true });
  const h = makeHarness({ run, rawValue, repairValueFactory: request => repairAnswer(request) });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure, undefined, JSON.stringify(result));
  assert.equal(h.providerCalls.length, 1);
  assert.equal(h.saves.length, 1);
  assert.ok(h.providerCalls[0].input.citationSanitizationSha256);
  assert.deepEqual(h.providerCalls[0].input.sanitizedBaseAssessment.requirementAssessments[0].eventIds, []);
  const state = latestState(h);
  assert.equal(state.planConformance.status, 'pass');
  assert.equal(state.planConformance.providerAttemptId, h.sourceAttemptId);
  assert.equal(typeof state.planConformance.citationRepairAttemptId, 'string');
  assert.deepEqual(state.planConformance.assessment.requirementAssessments[0].eventIds, ['ending:entry']);
  assert.deepEqual(h.receipts.get(h.sourceAttemptId).output, rawValue);
  assert.equal(state.attempts.filter(attempt => attempt.stage.startsWith('plan_conformance_citation_repair:')).length, 1);
});

test('unknown source event IDs fail closed without invoking citation repair', async () => {
  const run = fixture();
  const prepared = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition: assembled(run) });
  const rawValue = assessmentFor(prepared, { unknownKeysId: 'not-in-the-score' });
  const h = makeHarness({ run, rawValue, providerBehavior: async () => { throw new Error('Unknown IDs must not be repaired by the provider.'); } });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure.code, 'composition_conformance_citation_sanitization_invalid');
  assert.equal(h.providerCalls.length, 0);
  assert.equal(h.saves.length, 0);
  assert.equal(latestState(h).planConformance, undefined);
  assert.equal(latestState(h).attempts.filter(attempt => attempt.stage.startsWith('plan_conformance_citation_repair:')).length, 0);
});

test('negative source review can remove an unknown citation while preserving valid IDs and every negative finding', async () => {
  const run = fixture();
  const prepared = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition: assembled(run) });
  const rawValue = assessmentFor(prepared, { unknownKeysId: 'verse_2:b09-app1', negativeEnding: true });
  const sourceBefore = structuredClone(rawValue);
  const h = makeHarness({ run, rawValue });
  const result = await executeCompositionRun(run, h.options);
  assert.equal(result.failure.code, 'composition_plan_conformance_required');
  assert.equal(h.providerCalls.length, 0);
  const state = latestState(h);
  assert.equal(state.planConformance.status, 'review_required');
  assert.deepEqual(state.planConformance.assessment.issues, sourceBefore.issues);
  assert.deepEqual(state.planConformance.assessment.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })),
    sourceBefore.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })));
  assert.deepEqual(state.planConformance.assessment.requirementAssessments[0].eventIds, ['ending:entry']);
  assert.deepEqual(state.planConformance.citationSanitization.removed.map(item => [item.eventId, item.reason]), [
    ['ending:drum-hit', 'event_part_id_mismatch'], ['verse_2:b09-app1', 'score_event_not_found']
  ]);
  assert.deepEqual(h.receipts.get(h.sourceAttemptId).output, sourceBefore);
});

test('restart reuses both retained receipts and keeps the source negative verdict after citation repair', async () => {
  const initialRun = fixture();
  const prepared = buildCompositionPlanConformanceRequest({ planDocument: initialRun.state.planDocument, composition: assembled(initialRun) });
  const rawValue = assessmentFor(prepared, { allKeysCitationsWrong: true, negativeEnding: true });
  const h = makeHarness({ run: initialRun, rawValue, repairValueFactory: request => repairAnswer(request) });
  const first = await executeCompositionRun(initialRun, h.options);
  assert.equal(first.failure.code, 'composition_plan_conformance_required');
  assert.equal(h.providerCalls.length, 1);
  const retainedRun = { ...initialRun, leaseToken: 'lease-2', state: structuredClone(latestState(h)) };
  const before = structuredClone(h.receipts);
  const resumed = await executeCompositionRun(retainedRun, {
    ...h.options,
    invoke: async () => { throw new Error('Retained source and repair receipts must be reused after restart.'); }
  });
  assert.equal(resumed.failure.code, 'composition_plan_conformance_required');
  assert.equal(h.providerCalls.length, 1);
  assert.equal(h.saves.length, 0);
  const finalState = latestState(h);
  assert.equal(finalState.planConformance.status, 'review_required');
  assert.deepEqual(finalState.planConformance.assessment.issues, rawValue.issues);
  assert.equal(finalState.planConformance.assessment.requirementAssessments.find(item => item.requirementId === '/musicalPlan/ending/intent').status, 'fail');
  assert.ok(finalState.planConformance.citationRepair);
  assert.equal(finalState.planConformance.citationRepair.status, 'review_required');
  assert.deepEqual(finalState.planConformance.citationRepair.assessment.issues, rawValue.issues);
  assert.equal(h.receipts.get(h.sourceAttemptId).output.requirementAssessments.find(item => item.requirementId === '/musicalPlan/parts/0/role').eventIds.includes('ending:drum-hit'), true);
  assert.deepEqual([...h.receipts.keys()], [...before.keys()]);
});

test('V2 citation successor cannot cite an existing event outside its exact part scope',async()=>{
  const run=fixture(),prepared=buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition:assembled(run)});
  const rawValue=assessmentFor(prepared,{allKeysCitationsWrong:true});
  const h=makeHarness({run,rawValue,repairValueFactory:request=>{
    assert.equal(request.input.citationRepairPromptVersion,2);
    assert(!request.input.missingPassingCoverage[0].scopedEventRecords.some(event=>event.id==='ending:drum-hit'));
    const answer=repairAnswer(request);answer.additions[0].addEventIds=['ending:drum-hit'];return answer;
  }});
  const result=await executeCompositionRun(run,h.options);assert(result.failure);assert.equal(h.providerCalls.length,1);assert.equal(h.saves.length,0);
  assert.deepEqual(h.receipts.get(h.sourceAttemptId).output,rawValue);
});
