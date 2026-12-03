import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { buildDevelopedQualificationSource } from '../src/phase-a-qualification-source.mjs';

const beat = (n, d = 1) => ({ n, d });
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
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
    title: 'Engineering piano fixture',
    notes: '',
    sectionDefinitions: [],
    sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Piano',
      brief: 'A complete one-bar piano ending.',
      durationSeconds: 0.5,
      parts: [{ id: 'keys', name: 'Piano', role: 'Hold the final C chord.', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Hold a C chord through the cutoff.', recurringIdeaIds: [], transitionIntent: ''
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
  const composition = assembleCompositionV3({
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
      referenceSetSha256, composition: clone(composition), compositionSha256: hash(composition)
    }
  };
  const beforeDocument = { ...clone(planDocument), schemaVersion: 2, composition: clone(composition) };
  const beforePlan = {
    songPlanId: ids.songPlan, songId: ids.song,
    currentRevision: { id: ids.appliedRevision, parentRevisionId: ids.baseRevision, revisionNumber: 2, document: beforeDocument }
  };
  const developedComposition = clone(composition);
  developedComposition.events[0].pitchesMidi = [62, 65, 69];
  const savedDocument = { ...clone(beforeDocument), composition: developedComposition };
  const savedPlan = {
    songPlanId: ids.songPlan, songId: ids.song,
    currentRevision: { id: ids.savedRevision, parentRevisionId: ids.appliedRevision, revisionNumber: 3, document: savedDocument }
  };
  const reopenedPlan = clone(savedPlan);
  return { planDocument, composition, run, beforePlan, savedPlan, reopenedPlan };
}

test('builds truthful qualification context for an immutable developed revision', () => {
  const input = fixture();
  const originalRun = clone(input.run);
  const result = buildDevelopedQualificationSource(input);

  assert.deepEqual(result.qualificationContext.originalRun, originalRun);
  assert.notEqual(result.qualificationContext.originalRun.state.composition, result.qualificationContext.currentComposition);
  assert.deepEqual(result.qualificationContext.currentComposition, input.savedPlan.currentRevision.document.composition);
  assert.equal(result.qualificationContext.currentCompositionSha256, hash(input.savedPlan.currentRevision.document.composition));
  assert.equal(result.sourceProof.kind, 'developed_saved_revision');
  assert.equal(result.sourceProof.sourceRunId, ids.run);
  assert.equal(result.sourceProof.sourceRunStateSha256, hash(input.run.state));
  assert.equal(result.sourceProof.sourceRunCompositionSha256, input.run.state.compositionSha256);
  assert.equal(result.sourceProof.sourceProposalId, ids.proposal);
  assert.equal(result.sourceProof.songId, ids.song);
  assert.equal(result.sourceProof.songPlanId, ids.songPlan);
  assert.equal(result.sourceProof.baseRevisionId, ids.baseRevision);
  assert.equal(result.sourceProof.appliedRevisionId, ids.appliedRevision);
  assert.equal(result.sourceProof.revisionId, ids.savedRevision);
  assert.equal(result.sourceProof.parentRevisionId, ids.appliedRevision);
  assert.equal(result.sourceProof.compositionSha256, hash(input.savedPlan.currentRevision.document.composition));
  assert.equal(result.savedRecoveryProof.schemaVersion, 2);
  assert.equal(result.savedRecoveryProof.kind, 'saved_revision');
  assert.deepEqual(result.savedRecoveryProof.savedRevision.plan, input.savedPlan);
  assert.deepEqual(result.savedRecoveryProof.reopenedRevision.plan, input.reopenedPlan);
  assert.equal(result.savedRecoveryProof.savedRevision.documentSha256, hash(input.savedPlan.currentRevision.document));
  assert.equal(result.savedRecoveryProof.reopenedRevision.documentSha256, hash(input.reopenedPlan.currentRevision.document));
  assert.deepEqual(input.run, originalRun, 'the source run remains untouched');
});

test('rejects stale or mismatched reopened revision receipts', () => {
  const input = fixture();
  input.reopenedPlan.currentRevision.id = ids.appliedRevision;
  assert.throws(() => buildDevelopedQualificationSource(input), /reopened Plan does not match/);

  const wrongSong = fixture();
  wrongSong.reopenedPlan.songId = '4f875c0f-7347-4224-a6ee-46c6e4c1100a';
  assert.throws(() => buildDevelopedQualificationSource(wrongSong), /different Song/);

  const changedReopen = fixture();
  changedReopen.reopenedPlan.currentRevision.document.composition.events[0].pitchesMidi = [63, 67, 70];
  assert.throws(() => buildDevelopedQualificationSource(changedReopen), /reopened Plan does not match/);
});

test('rejects changes outside the saved composition or changes to its approved source snapshot', () => {
  const changedPlan = fixture();
  changedPlan.savedPlan.currentRevision.document.musicalPlan.brief = 'A different brief.';
  changedPlan.reopenedPlan = clone(changedPlan.savedPlan);
  assert.throws(() => buildDevelopedQualificationSource(changedPlan), /differ from the pre-edit Plan only inside its composition/);

  const changedSourceSnapshot = fixture();
  changedSourceSnapshot.savedPlan.currentRevision.document.composition.provenance.approvedPlanDocument.musicalPlan.brief = 'Changed source.';
  changedSourceSnapshot.reopenedPlan = clone(changedSourceSnapshot.savedPlan);
  assert.throws(() => buildDevelopedQualificationSource(changedSourceSnapshot), /not a valid score|original approved Plan snapshot/);
});

test('rejects unknown parentage and a mutated or incomplete source run', () => {
  const unknownParent = fixture();
  unknownParent.savedPlan.currentRevision.parentRevisionId = '9948bb7e-0f42-4f86-bdf0-80c12051ea6a';
  unknownParent.reopenedPlan = clone(unknownParent.savedPlan);
  assert.throws(() => buildDevelopedQualificationSource(unknownParent), /new child of the supplied pre-edit revision/);

  for (const mutate of [
    run => { run.status = 'review_required'; },
    run => { run.proposalId = null; },
    run => { run.state.compositionSha256 = '0'.repeat(64); },
    run => { run.state.composition.provenance.runId = ids.proposal; }
  ]) {
    const changed = fixture();
    mutate(changed.run);
    assert.throws(() => buildDevelopedQualificationSource(changed));
  }
});

test('rejects a new revision that does not contain a composition development', () => {
  const unchanged = fixture();
  unchanged.savedPlan.currentRevision.document.composition = clone(unchanged.composition);
  unchanged.reopenedPlan = clone(unchanged.savedPlan);
  assert.throws(() => buildDevelopedQualificationSource(unchanged), /no developed composition change/);
});
