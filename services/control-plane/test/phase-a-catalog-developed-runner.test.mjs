import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { buildCompositionPlanConformanceRequest } from '../src/composition-plan-conformance.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {
  classifyCompletedCatalogRevision,
  markDevelopedCatalogResult,
  qualifyPassedManifestRevision,
  qualifyDevelopedExistingRun
} from '../scripts/run-phase-a-catalog.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const BASE_TIME = '2026-09-29T20:15:00.000Z';

function fixture() {
  const ids = {
    song: randomUUID(), songPlan: randomUUID(), baseRevision: randomUUID(),
    appliedRevision: randomUUID(), savedRevision: randomUUID(), run: randomUUID(),
    review: randomUUID(), proposal: randomUUID()
  };
  const planDocument = {
    schemaVersion: 2,
    title: 'Developed catalog runner fixture',
    notes: '', sectionDefinitions: [], sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Piano',
      brief: 'A complete one-bar piano ending with a saved voicing edit.',
      vocalTreatment: 'Instrumental.',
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
  const makeComposition = pitchesMidi => assembleCompositionV3({
    planDocument, planRevisionId: ids.baseRevision, planSha256, runId: ids.run,
    planReviewId: ids.review, referenceSetSha256, title: planDocument.title,
    units: [{
      schemaVersion: 1, runId: ids.run, planRevisionId: ids.baseRevision, planSha256, occurrenceId: 'ending',
      voices: [{ id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' }],
      events: [{ id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'chord', pitchesMidi }],
      harmony: [], motifs: [], grooveMap: [],
      ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['ending:entry'] }
    }]
  });
  const originalComposition = makeComposition([60, 64, 67]);
  const run = {
    id: ids.run, songId: ids.song, reviewId: ids.review, status: 'completed', proposalId: ids.proposal,
    state: {
      baseRevisionId: ids.baseRevision, planSha256, planDocument: clone(planDocument),
      referenceSetSha256, references: [], composition: clone(originalComposition),
      compositionSha256: hash(originalComposition), attempts: []
    }
  };
  const beforeDocument = { ...clone(planDocument), schemaVersion: 2, composition: clone(originalComposition) };
  const beforeRevision = {
    id: ids.appliedRevision, songPlanId: ids.songPlan, revisionNumber: 2,
    parentRevisionId: ids.baseRevision, schemaVersion: 2, document: beforeDocument,
    origin: 'future_ai_proposal', summary: 'Original generated composition applied'
  };
  const developedComposition = makeComposition([62, 65, 69]);
  const savedDocument = { ...clone(beforeDocument), composition: developedComposition };
  const currentRevision = {
    id: ids.savedRevision, songPlanId: ids.songPlan, revisionNumber: 3,
    parentRevisionId: ids.appliedRevision, schemaVersion: 2, document: savedDocument,
    origin: 'future_ai_proposal', summary: 'Normal Apply: develop the piano voicing'
  };
  const savedPlan = {
    songPlanId: ids.songPlan, songId: ids.song, currentRevision, undoTarget: beforeRevision
  };
  const reopenedPlan = clone(savedPlan);
  const testCase = {
    caseId: 'developed-runner-fixture',
    caseKind: 'named-style',
    requestedStyle: 'Piano',
    brief: 'Review the current saved piano ending and its final voicing.',
    distinguishingCriteria: [{ id: 'clear-cadence', description: 'The ending has a clear piano cadence.' }],
    objectiveCriteria: {
      sectionPlan: [{ section: 'Ending', firstBar: 1, bars: 1 }],
      tempoMap: [{ firstBar: 1, bpm: 120 }],
      meterMap: [{ firstBar: 1, meter: '1/4' }],
      requiredParts: [{ id: 'keys', name: 'Piano' }],
      lyricsMode: 'instrumental'
    }
  };
  return { ids, planDocument, run, originalComposition, developedComposition, beforeRevision, savedPlan, reopenedPlan, testCase };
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
    startedAt: BASE_TIME, dispatchedAt: '2026-09-29T20:15:01.000Z', completedAt: '2026-09-29T20:15:02.000Z',
    responseId: `resp-${hash(value).slice(0, 16)}`, httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function conformanceValue(request) {
  return {
    status: 'pass',
    requirementAssessments: request.requirements.map(requirement => ({
      requirementId: requirement.requirementId,
      status: 'pass',
      eventIds: ['ending:entry'],
      reason: `The developed score supports ${requirement.intent}.`
    })),
    issues: []
  };
}

function reviewValue(request) {
  return {
    overall: 'meets',
    criteriaAssessments: request.input.distinguishingCriteria.map((criterion, criterionIndex) => ({
      criterionIndex, verdict: 'pass', evidence: ['ending:entry'],
      reasoning: `The current saved score supports ${criterion.description}.`
    })),
    musicalFindings: ['The current saved voicing is clear.'],
    limitations: ['This is a symbolic score review; no audio was heard.']
  };
}

function durableReviewMock(calls) {
  return async ({ request }) => {
    calls.push(clone(request));
    const value = request.input.caseId ? reviewValue(request) : conformanceValue(request);
    return { value, evidence: providerEvidence(request, value) };
  };
}

async function withTempFolder(callback) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'phase-a-developed-runner-'));
  try { await callback(folder); }
  finally { await rm(folder, { recursive: true, force: true }); }
}

test('a one-step normal-Apply child is qualified and reopened without replacing the completed source run', async () => {
  await withTempFolder(async folder => {
    const data = fixture();
    const originalRun = clone(data.run), originalPlan = clone(data.savedPlan);
    const calls = [];
    const loadPlan = async () => clone(data.reopenedPlan);
    const result = await qualifyDevelopedExistingRun({
      folder, testCase: data.testCase, run: data.run, savedPlan: data.savedPlan, loadPlan,
      durableReview: durableReviewMock(calls), invoke: async () => { throw new Error('The injected durable review should be used.'); }
    });
    assert.equal(result.digest, hash(data.developedComposition));
    assert.notEqual(result.digest, data.run.state.compositionSha256);
    assert.equal(result.objective.evidenceType, 'developed_saved_revision');
    assert.equal(result.planConformance.status, 'pass');
    assert.equal(result.assessment.review.compositionSha256, hash(data.developedComposition));
    assert.equal(result.assessment.review.qualificationSource.kind, 'developed_saved_revision');
    assert.equal(result.revisionId, data.savedPlan.currentRevision.id);
    assert.equal(result.parentRevisionId, data.beforeRevision.id);
    assert.ok(calls.some(request => request.input.composition?.events?.some(event => event.id === 'ending:entry'))
      || calls.some(request => request.input.composition?.eventTable), 'the review dossier must contain the current developed score');
    assert.deepEqual(data.run, originalRun, 'the completed source run remains immutable');
    assert.deepEqual(data.savedPlan, originalPlan, 'qualification does not rewrite the current normal-Apply revision');
  });
});

test('a previously passed manifest classifies a changed current score for developed requalification, while exact source scores retain the original path', () => {
  const data = fixture();
  assert.equal(classifyCompletedCatalogRevision(data.run, data.savedPlan), 'developed_saved_revision');
  const originalCurrentPlan = clone(data.savedPlan);
  originalCurrentPlan.currentRevision.document.composition = clone(data.originalComposition);
  assert.equal(classifyCompletedCatalogRevision(data.run, originalCurrentPlan), 'original_run_composition');
  assert.equal(classifyCompletedCatalogRevision({ ...data.run, status: 'review_required' }, data.savedPlan), 'not_completed');

  const manifest = { stage: 'passed', runId: data.run.id, revisionId: data.beforeRevision.id };
  const developedResult = {
    planConformance: { status: 'pass', compositionSha256: hash(data.developedComposition) },
    sourceProof: { schemaVersion: 1, kind: 'developed_saved_revision', compositionSha256: hash(data.developedComposition) },
    digest: hash(data.developedComposition), objective: { objectiveStatus: 'objective_passed' },
    revisionId: data.savedPlan.currentRevision.id, parentRevisionId: data.beforeRevision.id
  };
  markDevelopedCatalogResult(manifest, developedResult);
  assert.equal(manifest.stage, 'passed');
  assert.equal(manifest.developedComposition, true);
  assert.equal(manifest.developedCompositionSha256, hash(data.developedComposition));
  assert.equal(manifest.revisionId, data.savedPlan.currentRevision.id);
  assert.equal(manifest.parentRevisionId, data.beforeRevision.id);
  assert.equal(manifest.runId, data.run.id, 'the original completed run remains the source identity');
});

test('a passed manifest routes its reopened child through requalification and leaves the original path for the exact source score', async t => {
  await t.test('developed current child', async () => {
    const data = fixture();
    const manifest = { stage: 'passed', songId: data.ids.song, runId: data.run.id, revisionId: data.beforeRevision.id };
    const originalRun = clone(data.run), originalPlan = clone(data.savedPlan);
    const calls = { run: 0, plan: 0, developed: 0, original: 0 };
    const result = await qualifyPassedManifestRevision({
      folder: '/unused/test-folder', testCase: data.testCase, manifest,
      loadRun: async (songId, runId) => { calls.run++; assert.equal(songId, data.ids.song); assert.equal(runId, data.run.id); return data.run; },
      loadPlan: async songId => { calls.plan++; assert.equal(songId, data.ids.song); return clone(data.savedPlan); },
      qualifyDeveloped: async input => {
        calls.developed++;
        assert.equal(input.run, data.run);
        assert.equal(input.savedPlan.currentRevision.id, data.savedPlan.currentRevision.id);
        assert.equal((await input.loadPlan()).currentRevision.id, data.savedPlan.currentRevision.id);
        return {
          planConformance: { status: 'pass', compositionSha256: hash(data.developedComposition) },
          sourceProof: { schemaVersion: 1, kind: 'developed_saved_revision', compositionSha256: hash(data.developedComposition) },
          digest: hash(data.developedComposition), objective: { objectiveStatus: 'objective_passed' },
          revisionId: data.savedPlan.currentRevision.id, parentRevisionId: data.beforeRevision.id
        };
      },
      qualifyOriginal: async () => { calls.original++; throw new Error('The original path must not handle a changed current score.'); }
    });
    assert.equal(result.route, 'developed_saved_revision');
    assert.equal(calls.run, 1);
    assert.equal(calls.plan, 2, 'the current Song Plan is loaded and explicitly reopened');
    assert.equal(calls.developed, 1);
    assert.equal(calls.original, 0);
    assert.equal(manifest.stage, 'passed');
    assert.equal(manifest.developedCompositionSha256, hash(data.developedComposition));
    assert.equal(manifest.runId, data.run.id);
    assert.deepEqual(data.run, originalRun, 'the source run/proposal remains untouched');
    assert.deepEqual(data.savedPlan, originalPlan, 'the already saved child remains untouched');
  });

  await t.test('exact original score', async () => {
    const data = fixture();
    const plan = clone(data.savedPlan);
    plan.currentRevision.document.composition = clone(data.originalComposition);
    const manifest = { stage: 'passed', songId: data.ids.song, runId: data.run.id };
    let developedCalls = 0, originalCalls = 0;
    const result = await qualifyPassedManifestRevision({
      folder: '/unused/test-folder', testCase: data.testCase, manifest,
      loadRun: async () => data.run, loadPlan: async () => clone(plan),
      qualifyDeveloped: async () => { developedCalls++; throw new Error('The original score must keep its existing path.'); },
      qualifyOriginal: async input => { originalCalls++; assert.equal(input.run, data.run); return { status: 'pass', compositionSha256: data.run.state.compositionSha256 }; }
    });
    assert.equal(result.route, 'original_run_composition');
    assert.equal(developedCalls, 0);
    assert.equal(originalCalls, 1);
    assert.equal(manifest.developedComposition, undefined);
    assert.equal(manifest.planConformance.compositionSha256, data.run.state.compositionSha256);
  });
});

test('a current Plan change during qualification fails the final reopen check', async () => {
  await withTempFolder(async folder => {
    const data = fixture();
    const changedAfterReview = clone(data.reopenedPlan);
    changedAfterReview.currentRevision.document.composition.events[0].pitchesMidi = [63, 67, 70];
    const loaded = [clone(data.reopenedPlan), changedAfterReview];
    const calls = [];
    await assert.rejects(qualifyDevelopedExistingRun({
      folder, testCase: data.testCase, run: data.run, savedPlan: data.savedPlan,
      loadPlan: async () => loaded.shift(), durableReview: durableReviewMock(calls),
      invoke: async () => { throw new Error('The injected durable review should be used.'); }
    }), /reopened Plan does not match the exact saved developed revision/);
    assert.equal(calls.length, 2, 'only the independent score and Plan-to-score reviews ran before the stale final reopen was detected');
  });
});

test('wrong parentage or changed source provenance is rejected before any qualification review', async t => {
  await t.test('wrong parentage', async () => {
    await withTempFolder(async folder => {
      const data = fixture();
      data.savedPlan.undoTarget.parentRevisionId = randomUUID();
      let reviewCalls = 0;
      await assert.rejects(qualifyDevelopedExistingRun({
        folder, testCase: data.testCase, run: data.run, savedPlan: data.savedPlan,
        loadPlan: async () => clone(data.reopenedPlan),
        durableReview: async () => { reviewCalls++; throw new Error('Wrong parentage must be rejected first.'); }
      }), /not the direct saved result/);
      assert.equal(reviewCalls, 0);
    });
  });
  await t.test('changed original approved-Plan provenance', async () => {
    await withTempFolder(async folder => {
      const data = fixture();
      data.savedPlan.currentRevision.document.composition.provenance.approvedPlanDocument.musicalPlan.brief = 'Different source Plan.';
      data.reopenedPlan = clone(data.savedPlan);
      let reviewCalls = 0;
      await assert.rejects(qualifyDevelopedExistingRun({
        folder, testCase: data.testCase, run: data.run, savedPlan: data.savedPlan,
        loadPlan: async () => clone(data.reopenedPlan),
        durableReview: async () => { reviewCalls++; throw new Error('Changed source provenance must be rejected first.'); }
      }), /not a valid score|original approved Plan snapshot/);
      assert.equal(reviewCalls, 0);
    });
  });
});
