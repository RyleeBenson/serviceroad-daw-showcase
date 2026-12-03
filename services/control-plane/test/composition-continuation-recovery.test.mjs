import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import { selectCompositionRecoveryMode } from '../src/composition-manual-recovery.mjs';
import {
  buildCompositionContinuationRecoveryAttachment,
  buildCompositionContinuationRecoveryCandidate,
  buildCompositionContinuationRecoveryProposal,
  restoreCompositionContinuationRecoverySourceFrame,
  restoreCompositionManualSelectionSourceFrame,
  validateAcceptedCompositionContinuationRecovery
} from '../src/composition-continuation-recovery.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {
  buildLegacyManualContinuationRecoveryFixture,
  buildRepeatedManualContinuationRecoveryFixture
} from './helpers/legacy-manual-continuation-recovery-fixture.mjs';

const beat = n => ({ n, d: 1 });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const uuid = () => randomUUID();

function sourcePlan() {
  return {
    schemaVersion: 1,
    title: 'Source composition',
    notes: 'Preserve the complete arrangement.',
    sectionDefinitions: [],
    sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Rock',
      brief: 'A compact riff returns in the ending.',
      vocalTreatment: 'Instrumental.',
      durationSeconds: 2,
      parts: [{ id: 'keys', name: 'Guitar', role: 'Play the riff.', kind: 'pitched', required: true }],
      occurrences: [
        { id: 'intro', name: 'Intro', startBeat: beat(0), durationBeats: beat(2), requiredPartIds: ['keys'], recurringIdeaIds: ['riff'], harmonicIntent: 'Establish C.', transitionIntent: 'Carry the riff into the ending.' },
        { id: 'ending', name: 'Ending', startBeat: beat(2), durationBeats: beat(2), requiredPartIds: ['keys'], recurringIdeaIds: ['riff'], harmonicIntent: 'Resolve to C.', transitionIntent: 'Finish with no following section.' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: 'riff', description: 'A short rising guitar riff.' }],
      lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'ending', intent: 'End on a held C.' },
      openChoices: []
    }
  };
}

function fixture() {
  const songId = uuid(), sourceRunId = uuid(), sourceReviewId = uuid(), sourceRevisionId = uuid();
  const sourceProposalId = uuid(), newRunId = uuid(), newReviewId = uuid(), newRevisionId = uuid();
  const sourceDocument = sourcePlan(), sourcePlanSha256 = hash(sourceDocument), references = [];
  const referenceSha256 = referenceSetHash(references);
  const rawSourceUnits = [
    {
      schemaVersion: 1, runId: sourceRunId, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256, occurrenceId: 'intro',
      voices: [{ id: 'intro:guitar', partId: 'keys', name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'intro:entry', partId: 'keys', voiceId: 'intro:guitar', startBeat: beat(0), durationBeats: beat(2), kind: 'note', midi: 60, motifId: 'riff' }],
      harmony: [], motifs: [{ motifId: 'riff', startBeat: beat(0), durationBeats: beat(2), relation: 'introduce', eventIds: ['intro:entry'] }], grooveMap: [],
      transition: { fromOccurrenceId: 'intro', toOccurrenceId: 'ending', intent: 'Carry the riff into the ending.', eventIds: ['intro:entry', 'ending:entry'] }
    },
    {
      schemaVersion: 1, runId: sourceRunId, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256, occurrenceId: 'ending',
      voices: [{ id: 'ending:guitar', partId: 'keys', name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'ending:entry', partId: 'keys', voiceId: 'ending:guitar', startBeat: beat(0), durationBeats: beat(2), kind: 'note', midi: 64, motifId: 'riff' }],
      harmony: [], motifs: [{ motifId: 'riff', startBeat: beat(0), durationBeats: beat(2), relation: 'repeat', eventIds: ['ending:entry'] }], grooveMap: [],
      ending: { occurrenceId: 'ending', intent: 'End on a held C.', eventIds: ['ending:entry'] }
    }
  ];
  const sourceUnits = rawSourceUnits.map(unit => validateCompositionUnitV3(unit, {
    planDocument: sourceDocument, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256,
    runId: sourceRunId, occurrenceId: unit.occurrenceId
  }));
  const sourceComposition = assembleCompositionV3({ planDocument: sourceDocument, planRevisionId: sourceRevisionId, planSha256: sourcePlanSha256,
    runId: sourceRunId, planReviewId: sourceReviewId, referenceSetSha256: referenceSha256, units: sourceUnits, title: 'Source composition' });
  const sourceState = {
    baseRevisionId: sourceRevisionId, planSha256: sourcePlanSha256, planDocument: clone(sourceDocument), references,
    referenceSetSha256: referenceSha256, palette: { motifs: [{ id: 'riff', description: 'A short rising guitar riff.' }], developmentStrategy: 'Introduce and repeat.' },
    units: clone(sourceUnits), attempts: sourceUnits.map((unit, index) => ({ id: uuid(), stage: `occurrence:${unit.occurrenceId}`, status: 'completed', outputSha256: hash(unit), attempt: index })),
    composition: sourceComposition, compositionSha256: hash(sourceComposition), requiresPlanConformance: false
  };
  const sourceRun = { id: sourceRunId, songId, reviewId: sourceReviewId, proposalId: sourceProposalId, status: 'completed', state: sourceState };
  const afterDocument = { ...clone(sourceDocument), schemaVersion: 2, composition: clone(sourceComposition) };
  const sourceProposal = {
    id: sourceProposalId, songId, baseRevisionId: sourceRevisionId, status: 'stale', appliedRevisionId: null,
    operations: [{ type: 'compose_reviewed_plan', runId: sourceRunId, reviewId: sourceReviewId, planSha256: sourcePlanSha256,
      referenceSetSha256: referenceSha256, composition: clone(sourceComposition), compositionSha256: hash(sourceComposition) }],
    beforeDocument: clone(sourceDocument), afterDocument
  };
  const targetDocument = clone(sourceDocument);
  targetDocument.musicalPlan.style = 'Alternative rock';
  targetDocument.musicalPlan.brief = 'Keep the complete riff and clarify the ending.';
  targetDocument.musicalPlan.parts[0].role = 'Keep the guitar riff clear.';
  targetDocument.musicalPlan.occurrences[1].harmonicIntent = 'Resolve firmly to C.';
  targetDocument.musicalPlan.occurrences[0].transitionIntent = 'Carry the rising riff into the ending.';
  targetDocument.musicalPlan.ending.intent = 'End on a held C chord.';
  const targetPlanSha256 = hash(targetDocument), newRevisionId2 = newRevisionId;
  const targetSeedInput = { sourceRun, sourceProposal, newRunId, planDocument: targetDocument, planRevisionId: newRevisionId2,
    planSha256: targetPlanSha256, planReviewId: newReviewId, referenceSetSha256: referenceSha256, references };
  const seed = buildCompositionContinuationSeed(targetSeedInput);
  const composition = assembleCompositionV3({ planDocument: targetDocument, planRevisionId: newRevisionId2, planSha256: targetPlanSha256,
    runId: newRunId, planReviewId: newReviewId, referenceSetSha256: referenceSha256, units: seed.units, title: sourceComposition.title,
    reviewState: 'review_required' });
  const planConformance = { contractVersion: 1, status: 'review_required', planSha256: targetPlanSha256, compositionSha256: hash(composition),
    assessment: { issues: ['The ending needs the clarified held C chord.'] }, failedOccurrenceIds: ['ending'] };
  const state = {
    schemaVersion: 1, requiresPlanConformance: true, baseRevisionId: newRevisionId2, planSha256: targetPlanSha256,
    referenceSetSha256: referenceSha256, planDocument: targetDocument, references, compositionTitle: composition.title,
    seedSource: seed.seedSource, seededUnits: clone(seed.units), seededPalette: clone(seed.palette), palette: clone(seed.palette),
    units: clone(seed.units), attempts: [], composition, compositionSha256: hash(composition), planConformance, failure: null
  };
  const run = { id: newRunId, songId, reviewId: newReviewId, status: 'review_required', state };
  return { run, sourceRun, sourceProposal, sourceAppliedPlan: null, seed, targetIndex: 1 };
}

function rebuildComposition(run, units = run.state.units) {
  const state = run.state;
  return assembleCompositionV3({ planDocument: state.planDocument, planRevisionId: state.baseRevisionId, planSha256: state.planSha256,
    runId: run.id, planReviewId: run.reviewId, referenceSetSha256: state.referenceSetSha256, units,
    title: state.compositionTitle, reviewState: state.composition.reviewState });
}

function propose(fx, note = 67) {
  const candidate = buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, occurrenceId: 'ending' });
  const correctedUnit = clone(candidate.baselineUnit);
  correctedUnit.events[0].midi = note;
  const decision = buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, correctedUnit, reason: 'Match the approved ending harmony.', engineeringDecision: false });
  return { candidate, correctedUnit, decision };
}

function keep(fx, decision) {
  fx.run.state.unitRecoveryDecisions = [...(fx.run.state.unitRecoveryDecisions ?? []), { ...decision, status: 'kept', reviewedAt: new Date().toISOString() }];
  return fx.run.state.unitRecoveryDecisions.at(-1);
}

function selectManualOnly(fx, decision, selectedAt = '2026-09-30T07:54:59.382Z') {
  const selection = { mode: 'manual_only', selectedAt, sourceStateSha256: hash(fx.run.state), decisionId: decision.id };
  fx.run.state.manualRecoveryMode = selection;
  fx.run.state.manualRecoveryDecisions = [...(fx.run.state.manualRecoveryDecisions ?? []), clone(selection)];
  return selection;
}

function prepareLegacyRepeatedManualSelection() {
  const fx = fixture();
  const sourceState = clone(fx.run.state);
  const { decision } = propose(fx, 67);
  delete decision.source.replayStateProjectionSha256;
  delete decision.source.manualRecoveryBaseline;
  decision.source.candidateSha256 = legacyCandidateSha(decision);
  decision.proposalSha256 = hash(withoutProposalHashForTest(decision));
  const kept = keep(fx, decision);
  selectManualOnly(fx, kept, '2026-09-30T07:54:59.382Z');
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'First manual-only resume failed.' };
  const restored = restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: kept.id,
    expectedStateSha256: hash(fx.run.state), sourceState });
  fx.run.state = restored.state;

  const sourceBeforeRepeatedSelection = clone(fx.run.state);
  const repeatedSelection = {
    mode: 'manual_only',
    selectedAt: '2026-09-30T09:00:58.292Z',
    sourceStateSha256: hash(sourceBeforeRepeatedSelection),
    decisionId: kept.id
  };
  fx.run.state.manualRecoveryMode = repeatedSelection;
  fx.run.state.manualRecoveryDecisions = [...fx.run.state.manualRecoveryDecisions, clone(repeatedSelection)];
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'Repeated manual-only resume failed later.' };
  return { ...fx, decision: kept, originalSourceState: sourceState, repeatedSelectionSourceState: sourceBeforeRepeatedSelection };
}

function legacyCandidateSha(decision) {
  const { candidateSha256: _candidate, ...source } = decision.source;
  return hash({
    schemaVersion: decision.schemaVersion,
    runId: decision.runId,
    songId: decision.songId ?? null,
    runStateSha256: decision.source.runStateSha256,
    seedSourceSha256: decision.source.seedSourceSha256,
    source,
    baselineUnit: decision.baselineUnit
  });
}

function withoutProposalHashForTest(decision) {
  const { proposalSha256: _proposal, status: _status, reviewedAt: _reviewedAt, ...content } = decision;
  return content;
}

function withoutSourceFrameHashForTest(frame) {
  const { sourceFrameSha256: _sourceFrame, ...content } = frame;
  return content;
}

function attach(fx, decision) {
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  const attachment = buildCompositionContinuationRecoveryAttachment({ decision });
  fx.run.state.unitRecoveryAttachments = [...(fx.run.state.unitRecoveryAttachments ?? []), attachment];
  fx.run.state.units[accepted.targetUnitIndex] = clone(accepted.correctedUnit);
  fx.run.state.composition = rebuildComposition(fx.run);
  fx.run.state.compositionSha256 = hash(fx.run.state.composition);
  fx.run.state.planConformance = { ...fx.run.state.planConformance, status: 'review_required', compositionSha256: fx.run.state.compositionSha256,
    assessment: { issues: ['The ending needs another conformance review.'] } };
  return attachment;
}

test('proposal and accepted imported-unit replacement are source-pinned, explicit, and recoverable after attach', () => {
  const fx = fixture();
  const { candidate, decision: proposed } = propose(fx);
  assert.equal(candidate.source.mode, 'continuation_source');
  assert.equal(candidate.source.occurrenceId, 'ending');
  assert.equal(candidate.source.targetUnitIndex, 1);
  assert.equal(candidate.source.replacesExistingUnit, true);
  assert.equal(Object.hasOwn(candidate.source, 'attemptId'), false);
  assert.equal(proposed.status, 'pending');
  assert(proposed.changes.some(change => change.path === '/events/0/midi'));
  assert.equal(fx.run.state.units[1].events[0].midi, 64, 'proposing a correction leaves the saved run unchanged');

  const decision = keep(fx, proposed);
  fx.run.status = 'running'; fx.run.leaseToken = uuid();
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.attached, false);
  assert.equal(accepted.targetUnitIndex, 1);
  assert.equal(accepted.correctedUnit.events[0].midi, 67);

  attach(fx, decision);
  fx.run.status = 'completed';
  const recovered = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, alreadyAttached: true });
  assert.equal(recovered.attached, true);
  assert.equal(recovered.correctedUnitSha256, hash(fx.run.state.units[1]));
  assert.equal(fx.run.state.seededUnits[1].events[0].midi, 64, 'the immutable seed snapshot remains untouched');
  assert.equal(fx.run.state.attempts.length, 0, 'an imported section does not invent a new provider attempt');
});

test('manual-only replay tolerates only its recorded recovery bookkeeping while preserving every score pin', () => {
  const fx = fixture();
  const { decision: proposal } = propose(fx, 67);
  const decision = keep(fx, proposal);
  selectManualOnly(fx, decision);
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'A prior recovery checkpoint was interrupted.' };
  const unchanged = {
    stateSha256: hash(fx.run.state),
    decisionSha256: hash(decision),
    compositionSha256: hash(fx.run.state.composition),
    eventsSha256: hash(fx.run.state.composition.events),
    unitsSha256: hash(fx.run.state.units)
  };

  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.attached, false);
  assert.equal(accepted.correctedUnit.events[0].midi, 67);
  assert.deepEqual({
    stateSha256: hash(fx.run.state),
    decisionSha256: hash(decision),
    compositionSha256: hash(fx.run.state.composition),
    eventsSha256: hash(fx.run.state.composition.events),
    unitsSha256: hash(fx.run.state.units)
  }, unchanged, 'pure replay does not rewrite the saved run, correction, or musical material');

  const changedPalette = clone(fx.run);
  changedPalette.state.palette.developmentStrategy += ' altered after review';
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: changedPalette,
    decision: changedPalette.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);

  const changedAttempts = clone(fx.run);
  changedAttempts.state.attempts.push({ id: uuid(), stage: 'unexpected', status: 'completed' });
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: changedAttempts,
    decision: changedAttempts.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);

  const changedSelection = clone(fx.run);
  changedSelection.state.manualRecoveryMode.decisionId = uuid();
  changedSelection.state.manualRecoveryDecisions[0] = clone(changedSelection.state.manualRecoveryMode);
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: changedSelection,
    decision: changedSelection.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i,
  'replay permits a recorded selection for this exact correction, not arbitrary recovery bookkeeping changes');
});

test('legacy kept continuation decision replays after exact manual-only selection and mutable failure changes', () => {
  const fx = fixture();
  const sourceState = clone(fx.run.state);
  const { decision } = propose(fx, 67);
  delete decision.source.replayStateProjectionSha256;
  delete decision.source.manualRecoveryBaseline;
  decision.source.candidateSha256 = legacyCandidateSha(decision);
  decision.proposalSha256 = hash(withoutProposalHashForTest(decision));
  const kept = keep(fx, decision);
  selectManualOnly(fx, kept);
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'Resume failed after the selection was saved.' };

  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: kept,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i,
  'a legacy decision cannot replay until its exact historical state frame is restored');
  const restored = restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: kept.id,
    expectedStateSha256: hash(fx.run.state), sourceState });
  assert.equal(restored.reused, false);
  fx.run.state = restored.state;

  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: kept,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.attached, false);
  assert.equal(accepted.correctedUnit.events[0].midi, 67);

  const replayed = restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: kept.id,
    expectedStateSha256: hash(fx.run.state), sourceState });
  assert.equal(replayed.reused, true, 'restoring an identical source frame is idempotent');
  assert.equal(hash(replayed.state), hash(fx.run.state));

  const wrongSelection = clone(fx.run);
  wrongSelection.state.manualRecoveryMode.decisionId = uuid();
  wrongSelection.state.manualRecoveryDecisions[0] = clone(wrongSelection.state.manualRecoveryMode);
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: wrongSelection,
    decision: wrongSelection.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);

  const changedAttempts = clone(fx.run);
  changedAttempts.state.attempts.push({ id: uuid(), stage: 'unreviewed-progress', status: 'completed' });
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: changedAttempts,
    decision: changedAttempts.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i,
  'legacy replay rejects unrelated progress changes even when music pins still match');

  const changedPalette = clone(fx.run);
  changedPalette.state.palette.developmentStrategy += ' altered after selection';
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: changedPalette,
    decision: changedPalette.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);

  const badFrame = clone(fx.run);
  badFrame.state.continuationRecoverySourceFrames[0].sourceState.attempts.push({ id: uuid(), stage: 'tampered', status: 'completed' });
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: badFrame,
    decision: badFrame.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);
});

test('restoring a legacy source frame refuses altered source hashes and preselection progress', () => {
  const fx = fixture();
  const sourceState = clone(fx.run.state);
  const { decision } = propose(fx, 67);
  delete decision.source.replayStateProjectionSha256;
  delete decision.source.manualRecoveryBaseline;
  decision.source.candidateSha256 = legacyCandidateSha(decision);
  decision.proposalSha256 = hash(withoutProposalHashForTest(decision));
  const kept = keep(fx, decision);
  selectManualOnly(fx, kept);
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'The retry failed before the frame restore.' };

  const changedSource = clone(sourceState);
  changedSource.palette.developmentStrategy += ' changed before the correction';
  assert.throws(() => restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: kept.id,
    expectedStateSha256: hash(fx.run.state), sourceState: changedSource }), /pre-proposal run-state hash/i);

  const changedCurrent = clone(fx.run);
  changedCurrent.state.attempts.push({ id: uuid(), stage: 'unreviewed-progress', status: 'completed' });
  assert.throws(() => restoreCompositionContinuationRecoverySourceFrame({ run: changedCurrent, decisionId: kept.id,
    expectedStateSha256: hash(changedCurrent.state), sourceState }), /exact recovery chain/i);

  const tamperedSelection = clone(fx.run);
  tamperedSelection.state.manualRecoveryMode.sourceStateSha256 = '0'.repeat(64);
  tamperedSelection.state.manualRecoveryDecisions[0] = clone(tamperedSelection.state.manualRecoveryMode);
  assert.throws(() => restoreCompositionContinuationRecoverySourceFrame({ run: tamperedSelection, decisionId: kept.id,
    expectedStateSha256: hash(tamperedSelection.state), sourceState }), /exact recovery chain/i);
});

test('shared legacy manual-only fixture restores an exact frame for repository CAS tests', () => {
  const fx = buildLegacyManualContinuationRecoveryFixture();
  const restored = restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: fx.decisionId,
    expectedStateSha256: fx.expectedStateSha256, sourceState: fx.sourceState });
  assert.equal(restored.reused, false);
  assert.equal(restored.sourceFrame.sourceRunStateSha256, hash(fx.sourceState));
  assert.equal(restored.sourceFrame.sourceFrameSha256, hash(withoutSourceFrameHashForTest(restored.sourceFrame)));
  assert.equal(restored.state.continuationRecoverySourceFrames.length, 1);

  const cancelled = buildLegacyManualContinuationRecoveryFixture();
  cancelled.run.status = 'cancelled';
  const cancelledRestore = restoreCompositionContinuationRecoverySourceFrame({ run: cancelled.run, decisionId: cancelled.decisionId,
    expectedStateSha256: cancelled.expectedStateSha256, sourceState: cancelled.sourceState });
  assert.equal(cancelled.run.status, 'cancelled', 'restoring proof does not reopen or otherwise mutate the run status');
  assert.equal(cancelledRestore.state.continuationRecoverySourceFrames.length, 1);

  for (const status of ['queued', 'running', 'completed']) {
    const unavailable = buildLegacyManualContinuationRecoveryFixture();
    unavailable.run.status = status;
    assert.throws(() => restoreCompositionContinuationRecoverySourceFrame({ run: unavailable.run, decisionId: unavailable.decisionId,
      expectedStateSha256: unavailable.expectedStateSha256, sourceState: unavailable.sourceState }), /stopped run awaiting review/i);
  }
});

test('repeated legacy manual-only selection restores an authenticated full preselection frame without deleting history', () => {
  const fx = prepareLegacyRepeatedManualSelection();
  assert.equal(fx.run.state.manualRecoveryDecisions.length, 2);
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: fx.decision,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i,
  'the second persisted selection remains untrusted until its exact preselection frame is saved');

  const before = clone(fx.run.state);
  const restored = restoreCompositionManualSelectionSourceFrame({ run: fx.run, decisionId: fx.decision.id,
    expectedStateSha256: hash(before), sourceState: fx.repeatedSelectionSourceState });
  assert.equal(restored.reused, false);
  assert.equal(restored.sourceFrame.selectionHistoryIndex, 1);
  assert.equal(restored.sourceFrame.sourceStateSha256, hash(fx.repeatedSelectionSourceState));
  assert.equal(restored.state.manualRecoveryDecisions.length, 2, 'both original selection records are preserved');
  assert.deepEqual(restored.state.manualRecoveryDecisions, before.manualRecoveryDecisions);
  assert.equal(restored.state.manualRecoveryMode.selectedAt, '2026-09-30T09:00:58.292Z');
  assert.equal(restored.state.continuationRecoverySelectionSourceFrames.length, 1);
  assert.equal(restored.state.compositionSha256, before.compositionSha256);
  assert.equal(hash(restored.state.units), hash(before.units));
  assert.equal(hash(restored.state.palette), hash(before.palette));
  fx.run.state = restored.state;

  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: fx.decision,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.attached, false);
  assert.equal(accepted.correctedUnit.events[0].midi, 67);

  const alteredSelectionFrame = clone(fx.run);
  alteredSelectionFrame.state.continuationRecoverySelectionSourceFrames[0].sourceState.palette.developmentStrategy += ' tampered';
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: alteredSelectionFrame,
    decision: alteredSelectionFrame.state.unitRecoveryDecisions[0], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal }), /current full arrangement/i);

  const replayed = restoreCompositionManualSelectionSourceFrame({ run: fx.run, decisionId: fx.decision.id,
    expectedStateSha256: hash(fx.run.state), sourceState: fx.repeatedSelectionSourceState });
  assert.equal(replayed.reused, true);
  assert.deepEqual(replayed.state, fx.run.state);
});

test('repeated-selection frame rejects altered source/current score state and bad history while allowing only a later failure change', () => {
  const fx = prepareLegacyRepeatedManualSelection();
  const changedPalette = clone(fx.repeatedSelectionSourceState);
  changedPalette.palette.developmentStrategy += ' tampered';
  assert.throws(() => restoreCompositionManualSelectionSourceFrame({ run: fx.run, decisionId: fx.decision.id,
    expectedStateSha256: hash(fx.run.state), sourceState: changedPalette }), /selection chain/i);

  const changedSourceFailure = clone(fx.repeatedSelectionSourceState);
  changedSourceFailure.failure.message = 'not the selection-time failure';
  assert.throws(() => restoreCompositionManualSelectionSourceFrame({ run: fx.run, decisionId: fx.decision.id,
    expectedStateSha256: hash(fx.run.state), sourceState: changedSourceFailure }), /selection chain/i,
  'the persisted selection hash authenticates the source failure value too');

  const changedAttempts = clone(fx.run);
  changedAttempts.state.attempts.push({ id: uuid(), stage: 'unreviewed', status: 'completed' });
  assert.throws(() => restoreCompositionManualSelectionSourceFrame({ run: changedAttempts, decisionId: fx.decision.id,
    expectedStateSha256: hash(changedAttempts.state), sourceState: fx.repeatedSelectionSourceState }), /selection chain/i);

  const changedHistory = clone(fx.run);
  changedHistory.state.manualRecoveryDecisions[0].selectedAt = '2026-09-30T06:00:00.000Z';
  assert.throws(() => restoreCompositionManualSelectionSourceFrame({ run: changedHistory, decisionId: fx.decision.id,
    expectedStateSha256: hash(changedHistory.state), sourceState: fx.repeatedSelectionSourceState }), /selection chain/i);

  const changedOriginalFrame = clone(fx.run);
  changedOriginalFrame.state.continuationRecoverySourceFrames[0].sourceState.palette.developmentStrategy += ' tampered';
  assert.throws(() => restoreCompositionManualSelectionSourceFrame({ run: changedOriginalFrame, decisionId: fx.decision.id,
    expectedStateSha256: hash(changedOriginalFrame.state), sourceState: fx.repeatedSelectionSourceState }), /original authenticated/i);

  const changedLaterFailure = clone(fx.run);
  changedLaterFailure.state.failure = { code: 'ETIMEOUT', message: 'Only the mutable failure changed after selection.' };
  const acceptedFailureUpdate = restoreCompositionManualSelectionSourceFrame({ run: changedLaterFailure, decisionId: fx.decision.id,
    expectedStateSha256: hash(changedLaterFailure.state), sourceState: fx.repeatedSelectionSourceState });
  assert.equal(acceptedFailureUpdate.reused, false);
  assert.deepEqual(acceptedFailureUpdate.state.failure, changedLaterFailure.state.failure);
});

test('normal manual-only UI selection remains idempotent after continuation source-frame restore', () => {
  const fx = fixture();
  const sourceState = clone(fx.run.state);
  const { decision } = propose(fx, 67);
  delete decision.source.replayStateProjectionSha256;
  delete decision.source.manualRecoveryBaseline;
  decision.source.candidateSha256 = legacyCandidateSha(decision);
  decision.proposalSha256 = hash(withoutProposalHashForTest(decision));
  const kept = keep(fx, decision);

  fx.run.state = selectCompositionRecoveryMode({ run: fx.run, manualRecoveryOnly: true,
    recoveryStateSha256: hash(fx.run.state), selectedAt: '2026-09-30T07:54:59.382Z' });
  fx.run.state.failure = { code: 'continuation_recovery_stale', message: 'The first resume attempt failed.' };
  const restored = restoreCompositionContinuationRecoverySourceFrame({ run: fx.run, decisionId: kept.id,
    expectedStateSha256: hash(fx.run.state), sourceState });
  fx.run.state = restored.state;
  const afterRestore = clone(fx.run.state);

  fx.run.state = selectCompositionRecoveryMode({ run: fx.run, manualRecoveryOnly: true,
    recoveryStateSha256: hash(fx.run.state), selectedAt: '2026-09-30T09:00:58.292Z' });
  assert.deepEqual(fx.run.state, afterRestore);
  assert.equal(fx.run.state.manualRecoveryDecisions.length, 1);
  assert.equal(fx.run.state.continuationRecoverySourceFrames.length, 1);
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: kept,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.attached, false);
});

test('shared repeated-selection fixture can append exactly one source frame for repository/API tests', () => {
  const fx = buildRepeatedManualContinuationRecoveryFixture();
  assert.equal(fx.run.state.manualRecoveryDecisions.length, 2);
  assert.equal(hash(fx.sourceState), fx.run.state.manualRecoveryMode.sourceStateSha256);
  const restored = restoreCompositionManualSelectionSourceFrame({ run: fx.run, decisionId: fx.decisionId,
    expectedStateSha256: fx.expectedStateSha256, sourceState: fx.sourceState });
  assert.equal(restored.reused, false);
  assert.equal(restored.state.continuationRecoverySelectionSourceFrames.length, 1);
  assert.equal(restored.state.manualRecoveryDecisions.length, 2);
  assert.deepEqual(restored.state.manualRecoveryDecisions, fx.run.state.manualRecoveryDecisions);
});

test('target must be a saved conformance failure and source proof must rebuild from source records', () => {
  const fx = fixture();
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'intro' }), /explicitly named|failed conformance/i);
  const forged = clone(fx.run);
  forged.state.seedSource.sourceRunStateSha256 = '0'.repeat(64);
  forged.state.seedSource.seedSourceSha256 = hash(Object.fromEntries(Object.entries(forged.state.seedSource).filter(([key]) => key !== 'seedSourceSha256')));
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: forged, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' }), /proof|source|hash/i);
  const falseFailure = clone(fx.run);
  falseFailure.state.planConformance.failedOccurrenceIds = ['missing-occurrence'];
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: falseFailure, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' }), /invalid failed occurrence/i);
});

test('continuation recovery treats UUID casing as identity while retaining exact state hashes', () => {
  const fx = fixture();
  const caseVariant = clone(fx.run);
  caseVariant.state.baseRevisionId = caseVariant.state.baseRevisionId.toUpperCase();
  caseVariant.state.composition = rebuildComposition(caseVariant);
  caseVariant.state.compositionSha256 = hash(caseVariant.state.composition);
  caseVariant.state.planConformance.compositionSha256 = caseVariant.state.compositionSha256;
  const stateSha256 = hash(caseVariant.state);

  const candidate = buildCompositionContinuationRecoveryCandidate({ run: caseVariant, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' });
  assert.equal(candidate.runId, caseVariant.id);
  assert.equal(candidate.source.baseRevisionId, caseVariant.state.baseRevisionId);
  assert.equal(caseVariant.state.composition.sourcePlanRevisionId, caseVariant.state.baseRevisionId);
  assert.equal(caseVariant.state.composition.sourceIntegrity.planRevisionId, caseVariant.state.baseRevisionId,
    'replaying the full score preserves the exact saved source-integrity spelling');
  assert.equal(hash(caseVariant.state), stateSha256, 'identity comparison does not rewrite or rehash saved JSON');

  const correctedUnit = clone(candidate.baselineUnit);
  correctedUnit.events[0].midi = 67;
  const proposal = buildCompositionContinuationRecoveryProposal({ run: caseVariant, candidate, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, correctedUnit, reason: 'Match the approved ending harmony.' });
  const decision = { ...proposal, status: 'kept', reviewedAt: new Date().toISOString() };
  caseVariant.state.unitRecoveryDecisions = [decision];

  const differentSqlCasing = clone(caseVariant);
  differentSqlCasing.id = differentSqlCasing.id.toUpperCase();
  differentSqlCasing.songId = differentSqlCasing.songId.toUpperCase();
  differentSqlCasing.reviewId = differentSqlCasing.reviewId.toUpperCase();
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: differentSqlCasing, decision,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  assert.equal(accepted.correctedUnit.events[0].midi, 67);

  const changedRunIdentity = clone(differentSqlCasing);
  changedRunIdentity.id = uuid();
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: changedRunIdentity,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, occurrenceId: 'ending' }), /identity differs|another continuation run/i);

  const changedRevision = clone(differentSqlCasing);
  changedRevision.state.baseRevisionId = uuid();
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: changedRevision,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, occurrenceId: 'ending' }), /identity differs/i);
});

test('proposal rejects stale candidates, malformed target edits, and changes that would rewrite neighboring units', () => {
  const fx = fixture();
  const candidate = buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' });
  const corrected = clone(candidate.baselineUnit); corrected.events[0].id = 'ending:new-entry';
  assert.throws(() => buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, correctedUnit: corrected, reason: 'Change the ending event identity.' }), /boundary|invalid|full|transition|entry voice/i);
  const stale = clone(candidate); stale.baselineUnit.events[0].midi = 77;
  assert.throws(() => buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate: stale, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, correctedUnit: corrected, reason: 'Attempt to submit a stale baseline.' }), /digest|candidate|exact/i);
  const tampered = clone(fx.run); tampered.state.seededUnits[0].events[0].midi = 65;
  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: tampered, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' }), /seeded units|authenticated|proof/i);
});

test('superseding corrections form an exact attachment chain and changed saved relationships are rejected', () => {
  const fx = fixture();
  const first = propose(fx, 67).decision;
  keep(fx, first); attach(fx, fx.run.state.unitRecoveryDecisions[0]);
  const secondCandidate = buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'ending' });
  assert.equal(secondCandidate.source.predecessor.decisionId, first.id);
  const secondCorrected = clone(secondCandidate.baselineUnit); secondCorrected.events[0].midi = 69;
  const second = buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate: secondCandidate, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, correctedUnit: secondCorrected, reason: 'Clarify the ending pitch.' });
  keep(fx, second); attach(fx, fx.run.state.unitRecoveryDecisions[1]);
  const latest = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision: fx.run.state.unitRecoveryDecisions[0],
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, alreadyAttached: true });
  assert.equal(latest.superseded, true);
  assert.equal(latest.latestAttachedDecisionId, second.id);
  assert.equal(latest.correctedUnit.events[0].midi, 69);

  const tampered = clone(fx.run);
  tampered.state.unitRecoveryAttachments[0].beforeUnitSha256 = '0'.repeat(64);
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: tampered,
    decision: tampered.state.unitRecoveryDecisions[1], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, alreadyAttached: true }), /attachment|integrity|chain|before/i);
  const relationTamper = clone(fx.run);
  relationTamper.state.units[1].motifs[0].relation = 'introduce';
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: relationTamper,
    decision: relationTamper.state.unitRecoveryDecisions[1], sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, alreadyAttached: true }), /composition|motif|unit|attachment/i);
});

test('restart accepts only the exact pre-attachment composition checkpoint gap', () => {
  const fx = fixture();
  const proposed = propose(fx, 67).decision;
  const decision = keep(fx, proposed);
  fx.run.status = 'running'; fx.run.leaseToken = uuid();
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal });
  const oldComposition = clone(fx.run.state.composition);
  const oldConformance = clone(fx.run.state.planConformance);
  const attachment = buildCompositionContinuationRecoveryAttachment({ decision });
  fx.run.state.units[accepted.targetUnitIndex] = clone(accepted.correctedUnit);
  fx.run.state.unitRecoveryAttachments = [attachment];

  const recovered = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, alreadyAttached: true });
  assert.equal(recovered.attached, true);
  assert.equal(recovered.correctedUnit.events[0].midi, 67);
  assert.deepEqual(fx.run.state.composition, oldComposition, 'the crash-window score is the exact preceding history snapshot');
  assert.deepEqual(fx.run.state.planConformance, oldConformance, 'the old negative assessment remains pinned to that score');

  const tampered = clone(fx.run);
  tampered.state.composition.events[0].midi = 72;
  tampered.state.compositionSha256 = hash(tampered.state.composition);
  tampered.state.planConformance.compositionSha256 = tampered.state.compositionSha256;
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: tampered, decision: tampered.state.unitRecoveryDecisions[0],
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, alreadyAttached: true }), /preceding replay|composition differs|conformance snapshot/i);
});

test('a continuation correction after semantic repair uses the authenticated current score and preserves prior imported corrections', () => {
  const fx = fixture();
  fx.run.state.planConformance.failedOccurrenceIds = ['intro', 'ending'];
  const firstCandidate = buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'intro' });
  const firstUnit = clone(firstCandidate.baselineUnit); firstUnit.events[0].midi = 62;
  const firstProposal = buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate: firstCandidate,
    sourceRun: fx.sourceRun, sourceProposal: fx.sourceProposal, correctedUnit: firstUnit, reason: 'Clarify the imported intro.' });
  const first = keep(fx, firstProposal); attach(fx, first);

  // Model one previously authenticated automatic repair to the other occurrence.
  fx.run.state.units[1].events[0].midi = 65;
  fx.run.state.composition = rebuildComposition(fx.run);
  fx.run.state.compositionSha256 = hash(fx.run.state.composition);
  fx.run.state.planConformance = { ...fx.run.state.planConformance, status: 'review_required',
    compositionSha256: fx.run.state.compositionSha256, failedOccurrenceIds: ['intro'],
    assessment: { issues: ['The imported intro still needs an approved change.'] } };
  fx.run.state.semanticRepairs = [{ auditSha256: hash({ occurrenceId: 'ending', midi: 65 }), occurrenceId: 'ending' }];
  const semanticRepairHistory = { audits: clone(fx.run.state.semanticRepairs), units: clone(fx.run.state.units),
    composition: clone(fx.run.state.composition), compositionSha256: fx.run.state.compositionSha256 };

  assert.throws(() => buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, occurrenceId: 'intro' }), /authenticated semantic-repair replay/i,
  'a seeded run with saved semantic audits cannot be edited using the seed-only replay');
  const candidate = buildCompositionContinuationRecoveryCandidate({ run: fx.run, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, semanticRepairHistory, occurrenceId: 'intro' });
  assert.deepEqual(candidate.baselineUnit, fx.run.state.units[0], 'the exact current imported unit is the correction baseline');
  assert.equal(candidate.source.beforeUnitSha256, hash(fx.run.state.units[0]));
  assert.equal(candidate.source.compositionSha256, hash(fx.run.state.composition));
  assert.equal(candidate.source.predecessor.decisionId, first.id, 'the earlier imported correction remains in the chain');

  const corrected = clone(candidate.baselineUnit); corrected.events[0].midi = 64;
  const proposal = buildCompositionContinuationRecoveryProposal({ run: fx.run, candidate, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, semanticRepairHistory, correctedUnit: corrected, reason: 'Resolve the imported intro.' });
  const decision = keep(fx, proposal);
  const accepted = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, semanticRepairHistory });
  assert.equal(accepted.attached, false);
  assert.equal(accepted.correctedUnit.events[0].midi, 64);

  const attachment = buildCompositionContinuationRecoveryAttachment({ decision });
  fx.run.state.unitRecoveryAttachments.push(attachment);
  fx.run.state.units[accepted.targetUnitIndex] = clone(accepted.correctedUnit);
  fx.run.state.composition = rebuildComposition(fx.run);
  fx.run.state.compositionSha256 = hash(fx.run.state.composition);
  fx.run.state.planConformance = { ...fx.run.state.planConformance, compositionSha256: fx.run.state.compositionSha256 };
  const attachedHistory = { audits: clone(fx.run.state.semanticRepairs), units: clone(fx.run.state.units),
    composition: clone(fx.run.state.composition), compositionSha256: fx.run.state.compositionSha256 };
  const replayed = validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, semanticRepairHistory: attachedHistory, alreadyAttached: true });
  assert.equal(replayed.attached, true);
  assert.equal(replayed.correctedUnit.events[0].midi, 64);
  assert.equal(fx.run.state.units[1].events[0].midi, 65, 'the neighboring semantic repair remains intact');

  const changed = clone(attachedHistory); changed.units[1].events[0].midi = 66;
  assert.throws(() => validateAcceptedCompositionContinuationRecovery({ run: fx.run, decision, sourceRun: fx.sourceRun,
    sourceProposal: fx.sourceProposal, semanticRepairHistory: changed, alreadyAttached: true }), /authenticated semantic-repair replay/i);
});
