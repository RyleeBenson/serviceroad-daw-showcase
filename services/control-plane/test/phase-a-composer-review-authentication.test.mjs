import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionPlanConformanceRequest, validateCompositionPlanConformanceResponse } from '../src/composition-plan-conformance.mjs';
import {
  buildCompositionPlanConformanceCitationRepairRequest,
  buildCompositionPlanConformanceCitationRepairReport,
  sanitizeCompositionPlanConformanceCitations
} from '../src/composition-plan-conformance-citation-repair.mjs';
import { buildCompositionSemanticRepairRequest } from '../src/composition-semantic-repair.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const BASE_TIME = '2026-09-29T18:45:00.000Z';

function baseRun() {
  const planDocument = {
    schemaVersion: 2,
    title: 'Review Receipt Authentication Fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental piano with a quiet kick',
      brief: 'A short phrase with a reviewed final-cadence correction.',
      vocalTreatment: 'Instrumental.',
      durationSeconds: 2,
      parts: [
        { id: 'keys', name: 'Piano', role: 'Carry the stated cadence.', kind: 'pitched', required: true },
        { id: 'drums', name: 'Drums', role: 'Add one quiet kick.', kind: 'percussion', required: false }
      ],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['keys'],
        harmonicIntent: 'Resolve clearly to G.', recurringIdeaIds: [], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'Finish on a clear G cadence.' },
      openChoices: []
    }
  };
  const run = {
    id: randomUUID(), songId: randomUUID(), reviewId: randomUUID(), leaseToken: randomUUID(), status: 'running',
    state: {
      schemaVersion: 1,
      baseRevisionId: randomUUID(),
      planDocument,
      planSha256: hash(planDocument),
      referenceSetSha256: hash([]),
      references: [],
      compositionTitle: planDocument.title,
      palette: { motifs: [], harmonicVocabulary: ['C', 'G'], partVocabulary: [], developmentStrategy: 'Resolve the phrase.' },
      attempts: [],
      failure: null,
      requiresPlanConformance: true,
      units: []
    }
  };
  const unit = validateCompositionUnitV3({
    schemaVersion: 1,
    runId: run.id,
    planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256,
    occurrenceId: 'ending',
    voices: [
      { id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' },
      { id: 'ending:drums', partId: 'drums', name: 'Drums', kind: 'percussion' }
    ],
    events: [
      { id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi: 60 },
      { id: 'ending:drum', partId: 'drums', voiceId: 'ending:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'kick' }
    ],
    harmony: [], motifs: [], grooveMap: [],
    ending: { occurrenceId: 'ending', intent: run.state.planDocument.musicalPlan.ending.intent, eventIds: ['ending:entry'] }
  }, {
    planDocument,
    planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256,
    runId: run.id,
    occurrenceId: 'ending'
  });
  run.state.units = [unit];
  run.state.composition = assembleCompositionV3({
    planDocument,
    planRevisionId: run.state.baseRevisionId,
    planSha256: run.state.planSha256,
    runId: run.id,
    planReviewId: run.reviewId,
    referenceSetSha256: run.state.referenceSetSha256,
    units: run.state.units,
    title: run.state.compositionTitle
  });
  run.state.compositionSha256 = hash(run.state.composition);
  return run;
}

function providerEvidence(request, value) {
  const responseFormat = { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true };
  const payload = {
    model: 'serviceroad-coproducer-luna',
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' }, max_output_tokens: 128000, store: false, stream: true,
    text: { format: responseFormat }
  };
  return {
    requestSha256: hash(payload),
    requestedModel: 'gpt-6-luna', model: 'gpt-6-luna-2026-09-22', resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 128000,
    responseStream: true, responseFormat, input: clone(request.input), instructions: request.instructions,
    startedAt: BASE_TIME, dispatchedAt: '2026-09-29T18:45:01.000Z', completedAt: '2026-09-29T18:45:02.000Z',
    responseId: `resp-${hash(value).slice(0, 16)}`, httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function negativeAssessment(request, { missingKeyCitation = false } = {}) {
  const requirementAssessments = request.requirements.map(requirement => {
    let status = 'pass';
    let eventIds;
    let reason = `The written score supports ${requirement.intent}.`;
    if (requirement.kind === 'part_role' && requirement.partId === 'keys') {
      eventIds = missingKeyCitation ? ['ending:drum'] : ['ending:entry'];
    } else if (requirement.kind === 'part_role' && requirement.partId === 'drums') eventIds = ['ending:drum'];
    else if (requirement.kind === 'ending_realization') {
      status = 'fail'; eventIds = ['ending:entry']; reason = 'The cadence still needs its reviewed correction.';
    } else eventIds = ['ending:entry'];
    return { requirementId: requirement.requirementId, status, eventIds, reason };
  });
  return {
    status: 'review_required', requirementAssessments,
    issues: ['The final cadence remains unresolved.']
  };
}

function prepareRun({ withCitationRepair = false } = {}) {
  const run = baseRun();
  const composition = run.state.composition;
  const compositionSha256 = hash(composition);
  const conformanceRequest = buildCompositionPlanConformanceRequest({ planDocument: run.state.planDocument, composition });
  const sourceValue = negativeAssessment(conformanceRequest, { missingKeyCitation: withCitationRepair });
  const sourceEvidence = providerEvidence(conformanceRequest, sourceValue);
  const sourceAttemptId = 'a7713c5f-20ed-4b07-b1f4-204312d00002';
  const sourceAttempt = {
    id: sourceAttemptId,
    stage: `plan_conformance:${compositionSha256}`,
    attempt: 0,
    status: 'completed',
    completedAt: '2026-09-29T18:45:02.000Z',
    outputSha256: hash(sourceValue)
  };
  let report;
  const receipts = new Map([[sourceAttemptId, { output: clone(sourceValue), evidence: clone(sourceEvidence) }]]);
  run.state.attempts.push(sourceAttempt);

  let repairAttemptId = null;
  if (withCitationRepair) {
    const sanitization = sanitizeCompositionPlanConformanceCitations({
      request: conformanceRequest, planDocument: run.state.planDocument, composition,
      value: sourceValue, evidence: sourceEvidence
    });
    const repairRequest = buildCompositionPlanConformanceCitationRepairRequest({
      request: conformanceRequest, planDocument: run.state.planDocument, composition,
      value: sourceValue, evidence: sourceEvidence,
      baseAssessment: sanitization.assessment, sanitization: sanitization.audit
    });
    const coverage = repairRequest.missingPassingCoverage[0];
    const repairValue = {
      planSha256: repairRequest.input.planSha256,
      compositionSha256: repairRequest.input.compositionSha256,
      sourceRequestSha256: repairRequest.input.sourceRequestSha256,
      sourceEvidenceSha256: repairRequest.input.sourceEvidenceSha256,
      sourceOutputTextSha256: repairRequest.input.sourceOutputTextSha256,
      sourceAssessmentSha256: repairRequest.input.sourceAssessmentSha256,
      citationSanitizationSha256: repairRequest.input.citationSanitizationSha256,
      baseAssessmentSha256: repairRequest.input.baseAssessmentSha256,
      additions: [{ requirementId: coverage.requirementId, addEventIds: coverage.candidateEventIds }]
    };
    const repairEvidence = providerEvidence(repairRequest, repairValue);
    repairAttemptId = 'a7713c5f-20ed-4b07-b1f4-204312d00003';
    const repairStage = `plan_conformance_citation_repair:${compositionSha256}`;
    const repairAttempt = { id: repairAttemptId, stage: repairStage, attempt: 0, status: 'completed', completedAt: '2026-09-29T18:45:03.000Z', outputSha256: hash(repairValue) };
    report = buildCompositionPlanConformanceCitationRepairReport({
      request: conformanceRequest,
      planDocument: run.state.planDocument,
      composition,
      sourceValue,
      sourceEvidence,
      repairRequest,
      repairValue,
      repairEvidence,
      baseAssessment: sanitization.assessment,
      sanitization: sanitization.audit
    });
    report = { ...report, providerAttemptId: sourceAttemptId, citationRepairAttemptId: repairAttemptId };
    run.state.attempts.push(repairAttempt);
    receipts.set(repairAttemptId, { output: clone(repairValue), evidence: clone(repairEvidence) });
  } else {
    report = validateCompositionPlanConformanceResponse({
      request: conformanceRequest,
      planDocument: run.state.planDocument,
      composition,
      value: sourceValue,
      evidence: sourceEvidence
    });
    report = { ...report, providerAttemptId: sourceAttemptId };
  }

  run.state.planConformance = report;
  const semantic = buildCompositionSemanticRepairRequest({ run, occurrenceId: 'ending' });
  assert.ok(semantic?.intent, 'fixture must prepare one exact negative-review repair intent');
  run.state.semanticRepairIntents = [semantic.intent];
  return { run, receipts, sourceAttemptId, repairAttemptId, report, sourceValue };
}

function harness(run, receipts) {
  const calls = [], proposals = [], begins = [], checkpoints = [];
  const evidenceStore = {
    async append() {},
    async recover({ attemptId }) { return receipts.get(attemptId) ?? null; },
    async readCompleted({ attemptId }) { return receipts.get(attemptId) ?? null; }
  };
  return {
    calls, proposals, begins, checkpoints,
    options: {
      evidenceStore,
      repo: {
        async checkpointCompositionRun({ state, status = 'running' }) { checkpoints.push({ state: clone(state), status }); return true; },
        async recordCompositionProviderAttempt() { return { id: `sql-attempt-event-${checkpoints.length}` }; }
      },
      async invoke(request) {
        const { beforeDispatch: _beforeDispatch, ...recorded } = request;
        calls.push(clone(recorded));
        throw new Error('Invalid review receipts must block semantic dispatch.');
      },
      async begin(request) { begins.push(clone(request)); return { thread: { id: 'thread' }, message: { id: 'message' } }; },
      async save(request) { proposals.push(clone(request)); return { proposal: { id: 'unexpected-proposal' } }; }
    }
  };
}

async function assertRejectedBeforeDispatch(t, { name, withCitationRepair = false, mutate }) {
  await t.test(name, async () => {
    const prepared = prepareRun({ withCitationRepair });
    if (mutate) mutate(prepared);
    const h = harness(prepared.run, prepared.receipts);
    const result = await executeCompositionRun(prepared.run, h.options);
    assert.ok(result.failure, 'an invalid or absent saved receipt must stop the run');
    assert.equal(h.calls.length, 0, 'the semantic correction provider must not be called');
    assert.equal(h.begins.length, 0, 'no proposal thread may be opened');
    assert.equal(h.proposals.length, 0, 'no composition proposal may be saved');
    assert.equal(h.checkpoints.at(-1)?.state.semanticRepairs?.length ?? 0, 0, 'no correction may be attached to state');
    assert.equal(h.checkpoints.at(-1)?.state.planConformance?.providerAttemptId, prepared.sourceAttemptId);
    if (withCitationRepair) assert.equal(h.checkpoints.at(-1)?.state.planConformance?.citationRepairAttemptId, prepared.repairAttemptId);
  });
}

test('semantic correction authenticates the exact completed negative review and citation-repair receipts first', async t => {
  await assertRejectedBeforeDispatch(t, {
    name: 'missing original completed receipt',
    mutate: ({ receipts, sourceAttemptId }) => receipts.delete(sourceAttemptId)
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'tampered original assessment differs from its retained provider output',
    mutate: ({ receipts, sourceAttemptId }) => { receipts.get(sourceAttemptId).output.issues[0] = 'Changed after completion.'; }
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'stale original evidence request pin',
    mutate: ({ receipts, sourceAttemptId }) => { receipts.get(sourceAttemptId).evidence.requestSha256 = 'f'.repeat(64); }
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'original attempt is no longer marked completed',
    mutate: ({ run, sourceAttemptId }) => { run.state.attempts.find(attempt => attempt.id === sourceAttemptId).status = 'failed'; }
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'missing completed citation-repair receipt',
    withCitationRepair: true,
    mutate: ({ receipts, repairAttemptId }) => receipts.delete(repairAttemptId)
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'tampered citation-repair output differs from its retained provider output',
    withCitationRepair: true,
    mutate: ({ receipts, repairAttemptId }) => { receipts.get(repairAttemptId).output.additions[0].addEventIds = ['ending:drum']; }
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'stale citation-repair evidence request pin',
    withCitationRepair: true,
    mutate: ({ receipts, repairAttemptId }) => { receipts.get(repairAttemptId).evidence.requestSha256 = 'e'.repeat(64); }
  });
  await assertRejectedBeforeDispatch(t, {
    name: 'citation-repair attempt is no longer marked completed',
    withCitationRepair: true,
    mutate: ({ run, repairAttemptId }) => { run.state.attempts.find(attempt => attempt.id === repairAttemptId).status = 'failed'; }
  });
});

test('a legacy completed attempt with a validation-failed marker is revalidated from its exact immutable receipt', async () => {
  const prepared = prepareRun();
  prepared.run.state.attempts.find(attempt => attempt.id === prepared.sourceAttemptId).validationFailed = true;
  const h = harness(prepared.run, prepared.receipts);
  const result = await executeCompositionRun(prepared.run, h.options);
  assert.ok(result.failure, JSON.stringify(result));
  assert.equal(h.calls.length, 1, `a stale validation-failed marker does not override a completed, authentic receipt: ${JSON.stringify(result.failure)}`);
  assert.equal(h.calls[0].input?.target?.occurrenceId, 'ending');
  assert.equal(h.begins.length, 0, 'the intentionally failed mock dispatch cannot create a proposal');
  assert.equal(h.proposals.length, 0);
});
