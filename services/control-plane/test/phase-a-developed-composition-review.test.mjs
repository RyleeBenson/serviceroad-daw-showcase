import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { decodeCompositionEventTable } from '../src/composition-event-table.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {
  buildPhaseAReviewRequest,
  reviewPhaseACompositionWithLuna,
  validatePhaseASavedCompositionReview,
  validatePhaseACompositionForCase
} from '../scripts/qualify-phase-a-catalog.mjs';
import { buildDevelopedQualificationSource } from '../src/phase-a-qualification-source.mjs';

const beat = (n, d = 1) => ({ n, d });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const ids = {
  song: '28f4110a-44da-4736-bbb3-d7173d28e375',
  songPlan: 'b51e0113-cb32-4533-9150-f32019c60452',
  baseRevision: 'b5988219-2a2d-4eb0-ac1e-55621e3bff53',
  appliedRevision: '5bbf8fa1-5ee5-45fd-a20c-4d89455d9873',
  savedRevision: '8441f69b-545a-49c2-a1d5-c53e38eb7ec1',
  run: 'ebae7e1d-4164-4163-b94c-5457d1250017',
  review: 'e1bafabe-33c5-41c0-b375-e333e7df5a48',
  proposal: '71052ea9-6fe6-4831-ae04-7f36051282a4'
};

function fixture() {
  const planDocument = {
    schemaVersion: 2,
    title: 'Developed review fixture',
    notes: '',
    sectionDefinitions: [],
    sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Piano',
      brief: 'A complete one-bar piano ending.',
      vocalTreatment: 'Instrumental; no vocal part or lyric text.',
      durationSeconds: 0.5,
      parts: [{ id: 'keys', name: 'Piano', role: 'Hold the final C chord.', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Hold a C chord through the cutoff.', recurringIdeaIds: [], transitionIntent: 'End the piece cleanly.'
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'Hold the final C chord through the cutoff.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const referenceSetSha256 = hash([]);
  const originalComposition = assembleCompositionV3({
    planDocument, planRevisionId: ids.baseRevision, planSha256, runId: ids.run,
    planReviewId: ids.review, referenceSetSha256, title: planDocument.title,
    units: [{
      schemaVersion: 1, runId: ids.run, planRevisionId: ids.baseRevision, planSha256, occurrenceId: 'ending',
      voices: [{ id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' }],
      events: [{ id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'chord', pitchesMidi: [60, 64, 67] }],
      harmony: [], motifs: [], grooveMap: [],
      ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['ending:entry'] }
    }]
  });
  const run = {
    id: ids.run, songId: ids.song, reviewId: ids.review, status: 'completed', proposalId: ids.proposal,
    state: {
      baseRevisionId: ids.baseRevision, planSha256, planDocument: clone(planDocument),
      referenceSetSha256, composition: clone(originalComposition), compositionSha256: hash(originalComposition)
    }
  };
  const beforeDocument = { ...clone(planDocument), schemaVersion: 2, composition: clone(originalComposition) };
  const beforePlan = {
    songPlanId: ids.songPlan, songId: ids.song,
    currentRevision: { id: ids.appliedRevision, parentRevisionId: ids.baseRevision, revisionNumber: 2, document: beforeDocument }
  };
  const developedComposition = clone(originalComposition);
  developedComposition.events[0].pitchesMidi = [62, 65, 69];
  const savedDocument = { ...clone(beforeDocument), composition: developedComposition };
  const savedPlan = {
    songPlanId: ids.songPlan, songId: ids.song,
    currentRevision: { id: ids.savedRevision, parentRevisionId: ids.appliedRevision, revisionNumber: 3, document: savedDocument }
  };
  const reopenedPlan = clone(savedPlan);
  const developedSource = { beforePlan, savedPlan, reopenedPlan };
  const testCase = {
    caseId: 'developed-review-fixture',
    caseKind: 'named-style',
    requestedStyle: 'Piano',
    brief: 'Review this complete composition as a saved development of its original completed engineering run.',
    distinguishingCriteria: [
      { id: 'clear-voicing', description: 'The final chord has a clear and deliberate voicing.' },
      { id: 'resolved-ending', description: 'The ending resolves clearly.' },
      { id: 'complete-score', description: 'The current saved score is complete.' }
    ],
    objectiveCriteria: {
      sectionPlan: [{ section: 'Ending', firstBar: 1, bars: 1 }],
      tempoMap: [{ firstBar: 1, bpm: 120 }],
      meterMap: [{ firstBar: 1, meter: '1/4' }],
      requiredParts: [{ id: 'keys', name: 'Piano' }],
      lyricsMode: 'instrumental'
    }
  };
  const builtSource = buildDevelopedQualificationSource({ run, ...developedSource });
  const objectiveReport = validatePhaseACompositionForCase(testCase, developedComposition, {
    planDocument,
    savedRecoveryProof: builtSource.savedRecoveryProof,
    evidenceType: 'developed_saved_revision'
  });
  return { planDocument, originalComposition, developedComposition, run, developedSource, testCase, objectiveReport };
}

function reviewValue() {
  return {
    overall: 'meets',
    criteriaAssessments: [
      { criterionIndex: 0, verdict: 'pass', evidence: ['ending:entry'], reasoning: 'The compact chord voicing is clear.' },
      { criterionIndex: 1, verdict: 'pass', evidence: ['ending:entry'], reasoning: 'The final chord gives the one-bar phrase a stable close.' },
      { criterionIndex: 2, verdict: 'pass', evidence: ['ending:entry'], reasoning: 'The saved document contains a complete ending event.' }
    ],
    musicalFindings: ['The current chord has a clear closed voicing.'],
    limitations: ['No audio was heard.']
  };
}

function evidenceFor(request, value) {
  const payload = {
    model: 'serviceroad-coproducer-luna',
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' }, max_output_tokens: 128000, store: false, stream: request.stream,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true } }
  };
  return {
    requestSha256: hash(payload), responseStream: request.stream,
    requestedModel: 'gpt-6-luna', deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max',
    responseFormat: payload.text.format, maxOutputTokens: 128000, input: clone(request.input), instructions: request.instructions,
    startedAt: '2026-09-29T18:00:00.000Z', dispatchedAt: '2026-09-29T18:00:01.000Z', completedAt: '2026-09-29T18:00:02.000Z',
    httpStatus: 200, status: 'completed', model: 'serviceroad-coproducer-luna', resolvedModel: 'gpt-6-luna',
    resolvedModelVersion: '2026-09-22', deploymentVerifiedAt: '2026-09-29T18:00:00.500Z',
    output: [{ id: 'synthetic-review-output', type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

test('reviews the exact current developed score with its saved revision proof and lossless current events', async () => {
  const input = fixture(), originalRun = clone(input.run), value = reviewValue();
  let capturedRequest;
  const assessment = await reviewPhaseACompositionWithLuna({ ...input, developedSource: input.developedSource }, {
    invoke: async request => {
      capturedRequest = request;
      return { value, evidence: evidenceFor(request, value) };
    }
  });

  const sourceProof = assessment.qualificationSource.sourceProof;
  assert.equal(sourceProof.kind, 'developed_saved_revision');
  assert.equal(sourceProof.sourceRunId, ids.run);
  assert.equal(sourceProof.sourceProposalId, ids.proposal);
  assert.equal(sourceProof.revisionId, ids.savedRevision);
  assert.equal(sourceProof.compositionSha256, hash(input.developedComposition));
  assert.deepEqual(capturedRequest.input.qualificationSource, assessment.qualificationSource);
  assert.match(capturedRequest.instructions, /developed saved revision/);
  assert.equal(capturedRequest.input.composition.events, undefined);
  assert.deepEqual(decodeCompositionEventTable(capturedRequest.input.composition.eventTable), input.developedComposition.events);
  assert.notDeepEqual(decodeCompositionEventTable(capturedRequest.input.composition.eventTable), input.originalComposition.events);
  assert.deepEqual(input.run, originalRun, 'the genuine completed run remains unchanged');
  assert.equal(await validatePhaseASavedCompositionReview({ assessment, ...input, developedSource: input.developedSource }), true);
});

test('schema-2 developed recovery evidence binds the actual saved and reopened Plan revisions', () => {
  const input = fixture();
  assert.equal(input.objectiveReport.objectiveStatus, 'objective_passed', JSON.stringify(input.objectiveReport.checks));
  assert.equal(input.objectiveReport.checks.find(item => item.id === 'saved-recoverable-composition').status, 'passed');

  const built = buildDevelopedQualificationSource({ run: input.run, ...input.developedSource });
  const corruptions = [
    proof => { proof.reopenedRevision.plan.currentRevision.document.title = 'Other revision'; },
    proof => { proof.reopenedRevision.plan.songPlanId = ids.baseRevision; },
    proof => { proof.savedRevision.parentRevisionId = ids.baseRevision; },
    proof => { proof.savedRevision.documentSha256 = '0'.repeat(64); },
    proof => { proof.savedRevision.plan.currentRevision.document.composition.events[0].pitchesMidi = [64, 67, 71]; }
  ];
  for (const corrupt of corruptions) {
    const damagedProof = clone(built.savedRecoveryProof);
    corrupt(damagedProof);
    const damagedReport = validatePhaseACompositionForCase(input.testCase, input.developedComposition, {
      planDocument: input.planDocument,
      savedRecoveryProof: damagedProof,
      evidenceType: 'developed_saved_revision'
    });
    assert.equal(damagedReport.objectiveStatus, 'failed');
    assert.equal(damagedReport.checks.find(item => item.id === 'saved-recoverable-composition').status, 'failed');
  }

  const wrongCurrent = clone(input.developedComposition);
  wrongCurrent.events[0].pitchesMidi = [64, 67, 71];
  const currentMismatch = validatePhaseACompositionForCase(input.testCase, wrongCurrent, {
    planDocument: input.planDocument,
    savedRecoveryProof: built.savedRecoveryProof,
    evidenceType: 'developed_saved_revision'
  });
  assert.equal(currentMismatch.checks.find(item => item.id === 'saved-recoverable-composition').status, 'failed');
});

test('rejects stale reopened developed source before dispatch and rejects a saved proof changed after review', async () => {
  const input = fixture();
  const stale = clone(input.developedSource);
  stale.reopenedPlan.currentRevision.document.composition.events[0].pitchesMidi = [64, 67, 71];
  let calls = 0;
  await assert.rejects(reviewPhaseACompositionWithLuna({ ...input, developedSource: stale }, {
    invoke: async () => { calls += 1; throw new Error('must not dispatch'); }
  }), /reopened Plan does not match/);
  assert.equal(calls, 0);

  const assessment = await reviewPhaseACompositionWithLuna({ ...input, developedSource: input.developedSource }, {
    invoke: async request => ({ value: reviewValue(), evidence: evidenceFor(request, reviewValue()) })
  });
  const altered = clone(assessment);
  altered.qualificationSource.sourceProof.revisionId = ids.appliedRevision;
  await assert.rejects(validatePhaseASavedCompositionReview({ assessment: altered, ...input, developedSource: input.developedSource }), /developed-source proof is missing or stale/);
});

test('a review receipt from the original composition cannot be reused for the developed score', async () => {
  const input = fixture();
  const legacyObjective = {
    schemaVersion: 1, evidenceType: 'generated-composition', objectiveStatus: 'objective_passed',
    compositionSha256: hash(input.originalComposition), checks: [{ id: 'all-objective-checks', status: 'passed' }]
  };
  const legacyRequest = buildPhaseAReviewRequest({ testCase: input.testCase, composition: input.originalComposition, objectiveReport: legacyObjective });
  assert.equal(Object.hasOwn(legacyRequest.input, 'qualificationSource'), false);
  assert.doesNotMatch(legacyRequest.instructions, /developed saved revision|qualificationSource\.sourceProof/);
  const oldEvidence = evidenceFor(legacyRequest, reviewValue());
  let calls = 0;
  await assert.rejects(reviewPhaseACompositionWithLuna({ ...input, objectiveReport: input.objectiveReport,
    developedSource: input.developedSource, retainedReviewEvidence: oldEvidence
  }, { invoke: async () => { calls += 1; throw new Error('must not make a replacement review'); } }), /stale or does not match/);
  assert.equal(calls, 0);
});
