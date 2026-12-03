import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { validateRetainedRunAfterUndo } from '../src/phase-a-catalog-retained-run.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const beat = n => ({ n, d: 1 });

function fixture() {
  const ids = Object.fromEntries(['song','songPlan','base','applied','edited','current','run','review','proposal','attempt']
    .map(key => [key, randomUUID()]));
  const testCase = {
    caseId: 'retained-run-proof-fixture',
    distinguishingCriteria: [{ id: 'ending', description: 'The piano resolves cleanly.' }]
  };
  const planDocument = {
    schemaVersion: 1, title: 'Retained run fixture', notes: '', sectionDefinitions: [], sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1, style: 'Piano', brief: 'One bar with a clear C-major ending.', durationSeconds: 0.5,
      vocalTreatment: 'Instrumental.',
      parts: [{ id: 'keys', name: 'Piano', role: 'Resolve on C major.', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Resolve on C major.', recurringIdeaIds: [], transitionIntent: 'End cleanly.'
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }], meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'End cleanly.' }, openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const references = [];
  const referenceSha256 = referenceSetHash(references);
  const composition = midi => assembleCompositionV3({
    planDocument, planRevisionId: ids.base, planSha256, runId: ids.run, planReviewId: ids.review,
    referenceSetSha256: referenceSha256, title: planDocument.title,
    units: [{
      schemaVersion: 1, runId: ids.run, planRevisionId: ids.base, planSha256, occurrenceId: 'ending',
      voices: [{ id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' }],
      events: [{ id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi }],
      harmony: [], motifs: [], grooveMap: [], ending: { intent: 'End cleanly.', eventIds: ['ending:entry'] }
    }]
  });
  const source = composition(60);
  const edited = composition(61);
  const sourceSha256 = hash(source);
  const approvedPlanReviewEvidence = { input: { planDocument: clone(planDocument) } };
  const manifest = {
    caseId: testCase.caseId, songId: ids.song, runId: ids.run, reviewId: ids.review,
    planReview: { approved: true, issues: [], documentSha256: planSha256, evidence: approvedPlanReviewEvidence }
  };
  const run = {
    id: ids.run, songId: ids.song, reviewId: ids.review, status: 'completed', proposalId: ids.proposal,
    state: {
      baseRevisionId: ids.base, planSha256, planDocument: clone(planDocument), referenceSetSha256: referenceSha256,
      references, composition: clone(source), compositionSha256: sourceSha256,
      attempts: [{ id: ids.attempt, status: 'completed', stage: `plan_conformance_review_v5:${sourceSha256}` }]
    }
  };
  const planDocumentWithComposition = { ...clone(planDocument), schemaVersion: 2, composition: clone(source) };
  const editedDocument = { ...clone(planDocument), schemaVersion: 2, composition: clone(edited) };
  const priorRevision = {
    id: ids.applied, songPlanId: ids.songPlan, revisionNumber: 4, parentRevisionId: ids.base,
    document: clone(planDocumentWithComposition), documentSha256: hash(planDocumentWithComposition),
    compositionSha256: sourceSha256, matchesCompletedRun: true
  };
  const undoTarget = {
    id: ids.edited, parentRevisionId: ids.applied, revisionNumber: 5, document: clone(editedDocument)
  };
  const currentRevision = {
    id: ids.current, songPlanId: ids.songPlan, revisionNumber: 6, parentRevisionId: ids.edited,
    restoreFromRevisionId: ids.applied, origin: 'restore', summary: 'Undo composition edit',
    document: clone(planDocumentWithComposition)
  };
  const currentPlan = {
    songId: ids.song, songPlanId: ids.songPlan, currentRevision, undoTarget
  };
  const reopenedPlan = clone(currentPlan);
  const nativeUndoProof = {
    songId: ids.song, runId: ids.run, engineeringDecision: true, compositionSha256: sourceSha256,
    journey: { appliedRevision: 4, editedRevision: 5, undoRevision: 6, changedEventId: 'ending:entry', pitchBefore: 60, pitchAfterEdit: 61, pitchAfterUndo: 60 },
    revision: {
      id: ids.current, songPlanId: ids.songPlan, revisionNumber: 6,
      document: clone(planDocumentWithComposition)
    }
  };
  const priorAppliedProof = {
    songId: ids.song, runId: ids.run, runStateSha256: hash(run.state), completedCompositionSha256: sourceSha256,
    readOnlyQualificationProof: true, manifestUpdated: false, songUpdated: false, newCompositionRunCreated: false,
    reopenedAfterReview: { unchanged: true, currentPlanDocumentSha256: hash(priorRevision.document) },
    currentRevision: clone(priorRevision)
  };
  const midiAuditionProof = {
    compositionSha256: sourceSha256, sha256: 'a'.repeat(64), bytes: 1234, events: 5,
    fullArrangementAudition: { started: true, stopped: true }
  };
  const objectiveReport = {
    evidenceType: 'generated-composition', objectiveOnly: true, objectiveStatus: 'objective_passed', compositionSha256: sourceSha256,
    checks: [{ id: 'duration', status: 'passed' }]
  };
  const compositionReview = {
    evidence: { requestSha256: 'b'.repeat(64) },
    review: {
      caseId: testCase.caseId, runId: ids.run, proposalId: ids.proposal, compositionSha256: sourceSha256,
      overall: 'meets', reviewer: 'GPT-6 Luna Max', reviewType: 'independent-symbolic-composition-review',
      audioHeard: false, humanArtisticApproval: 'pending', criteriaAssessments: [{ verdict: 'pass' }]
    }
  };
  const planConformance = {
    promptEncodingVersion: 5, status: 'pass', planSha256, compositionSha256: sourceSha256, providerAttemptId: ids.attempt
  };
  const midiFile = { sha256: midiAuditionProof.sha256, bytes: midiAuditionProof.bytes };
  return {
    testCase, manifest, run, currentPlan, reopenedPlan, currentReferences: references,
    nativeUndoProof, priorAppliedProof, midiAuditionProof, midiFile, planConformance, objectiveReport, compositionReview,
    expectedCompositionSha256: sourceSha256
  };
}

test('retained-run reconciliation accepts the exact reopened score and reversible edit lineage', () => {
  const data = fixture();
  const proof = validateRetainedRunAfterUndo(data);
  assert.equal(proof.kind, 'retained_completed_run_after_apply_edit_undo_reopen');
  assert.equal(proof.compositionSha256, data.expectedCompositionSha256);
  assert.equal(proof.currentRevision.revisionNumber, 6);
  assert.equal(proof.undo.pitchBefore, proof.undo.pitchAfterUndo);
});

test('retained-run reconciliation rejects a changed current Plan or reference set', () => {
  const changedPlan = fixture();
  changedPlan.currentPlan.currentRevision.document.musicalPlan.brief = 'Changed after the reviewed source run.';
  assert.throws(() => validateRetainedRunAfterUndo(changedPlan), /not exactly the original approved Plan/);

  const changedReferences = fixture();
  changedReferences.currentReferences = [{ id: randomUUID(), contentHash: 'c'.repeat(64) }];
  assert.throws(() => validateRetainedRunAfterUndo(changedReferences), /reference set differs/);
});

test('retained-run reconciliation rejects an altered event or unauthenticated score-review stage', () => {
  const changedScore = fixture();
  changedScore.currentPlan.currentRevision.document.composition.events[0].midi = 61;
  assert.throws(() => validateRetainedRunAfterUndo(changedScore), /exactly the original approved Plan/);

  const staleReview = fixture();
  staleReview.planConformance.providerAttemptId = randomUUID();
  assert.throws(() => validateRetainedRunAfterUndo(staleReview), /authenticated passing Plan-to-score review receipt/);
});
