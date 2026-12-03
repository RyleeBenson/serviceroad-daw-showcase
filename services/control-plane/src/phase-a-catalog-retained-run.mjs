import { referenceSetHash } from './musical-plan.mjs';
import { musicalReferenceContext } from './music-reference-context.mjs';
import { sha256Hex, stableJson } from './domain.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const same = (left, right) => stableJson(left) === stableJson(right);

function reject(message) {
  const error = new Error(message);
  error.code = 'catalog_retained_run_reconciliation_invalid';
  throw error;
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) reject(`${label} must be a saved object.`);
  return value;
}

function uuid(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    reject(`${label} must be a saved UUID.`);
  }
  return value.toLowerCase();
}

function normalizedReferences(references) {
  if (!Array.isArray(references)) reject('Reference snapshots are unavailable.');
  return references.map(reference => {
    object(reference, 'reference');
    const result = clone(reference);
    delete result.createdAt;
    return result;
  }).sort((left, right) => String(left.id).localeCompare(String(right.id)));
}

function eventById(composition, eventId, label) {
  const events = composition?.events;
  if (!Array.isArray(events)) reject(`${label} has no event array.`);
  const matches = events.filter(event => event?.id === eventId);
  if (matches.length !== 1) reject(`${label} must contain exactly one event ${eventId}.`);
  return matches[0];
}

function assertPitch(event, expected, label) {
  if (!Number.isInteger(event?.midi) || event.midi !== expected) reject(`${label} does not match the exact recorded MIDI pitch.`);
}

/**
 * Prove a completed catalog run is still the exact saved score after an Apply,
 * one reversible edit, Undo, and reopen. This validates provenance only; it
 * neither approves a new Plan nor writes to the Song.
 */
export function validateRetainedRunAfterUndo({
  testCase, manifest, run, currentPlan, reopenedPlan, currentReferences,
  nativeUndoProof, priorAppliedProof, midiAuditionProof,
  midiFile, planConformance, objectiveReport, compositionReview
} = {}) {
  object(testCase, 'testCase');
  object(manifest, 'manifest');
  object(run, 'run');
  object(currentPlan, 'currentPlan');
  object(reopenedPlan, 'reopenedPlan');
  object(nativeUndoProof, 'nativeUndoProof');
  object(priorAppliedProof, 'priorAppliedProof');
  object(midiAuditionProof, 'midiAuditionProof');
  object(midiFile, 'midiFile');
  object(planConformance, 'planConformance');
  object(objectiveReport, 'objectiveReport');
  object(compositionReview, 'compositionReview');

  if (manifest.caseId !== testCase.caseId || run.status !== 'completed') reject('The retained run is not the completed run for this catalog case.');
  const runId = uuid(run.id, 'run.id');
  const songId = uuid(run.songId, 'run.songId');
  const reviewId = uuid(run.reviewId, 'run.reviewId');
  const manifestSongId = uuid(manifest.songId, 'manifest.songId');
  const manifestRunId = uuid(manifest.runId, 'manifest.runId');
  const manifestReviewId = uuid(manifest.reviewId, 'manifest.reviewId');
  if (songId !== manifestSongId || runId !== manifestRunId || reviewId !== manifestReviewId) {
    reject('The manifest, original composition run, and original Plan review do not share one identity.');
  }

  const state = object(run.state, 'run.state');
  const planDocument = object(state.planDocument, 'run.state.planDocument');
  const composition = object(state.composition, 'run.state.composition');
  const planSha256 = hash(planDocument);
  const compositionSha256 = hash(composition);
  if (!SHA256.test(state.planSha256 ?? '') || state.planSha256 !== planSha256
    || !SHA256.test(state.compositionSha256 ?? '') || state.compositionSha256 !== compositionSha256
    || !SHA256.test(state.referenceSetSha256 ?? '')
    || manifest.planReview?.documentSha256 !== planSha256 || manifest.planReview?.approved !== true
    || manifest.planReview?.issues?.length !== 0) {
    reject('The retained run no longer matches its exact approved Plan and complete score hashes.');
  }

  const plan = object(currentPlan.currentRevision, 'currentPlan.currentRevision');
  const reopened = object(reopenedPlan.currentRevision, 'reopenedPlan.currentRevision');
  if (uuid(currentPlan.songId, 'currentPlan.songId') !== songId
    || uuid(reopenedPlan.songId, 'reopenedPlan.songId') !== songId
    || uuid(currentPlan.songPlanId, 'currentPlan.songPlanId') !== uuid(reopenedPlan.songPlanId, 'reopenedPlan.songPlanId')) {
    reject('The current and reopened revision belong to a different Song or Song Plan.');
  }
  const currentDocument = object(plan.document, 'currentPlan.currentRevision.document');
  const reopenedDocument = object(reopened.document, 'reopenedPlan.currentRevision.document');
  const expectedDocument = { ...clone(planDocument), schemaVersion: 2, composition: clone(composition) };
  const currentDocumentSha256 = hash(currentDocument);
  if (!same(currentDocument, expectedDocument) || !same(reopenedDocument, currentDocument)
    || hash(reopenedDocument) !== currentDocumentSha256
    || hash(currentDocument.composition) !== compositionSha256) {
    reject('The reopened current Plan is not exactly the original approved Plan plus the original completed score.');
  }
  if (planConformance.promptEncodingVersion !== 5 || planConformance.status !== 'pass' || planConformance.planSha256 !== planSha256
    || planConformance.compositionSha256 !== compositionSha256
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(planConformance.providerAttemptId ?? '')
    || !state.attempts?.some(attempt => typeof attempt?.id === 'string'
      && attempt.id.toLowerCase() === planConformance.providerAttemptId.toLowerCase()
      && attempt.status === 'completed'
      && [`plan_conformance:${compositionSha256}`, `plan_conformance_review_v5:${compositionSha256}`].includes(attempt.stage))) {
    reject('The exact current score lacks its authenticated passing Plan-to-score review receipt.');
  }

  const references = Array.isArray(currentReferences) ? currentReferences : null;
  if (!references || referenceSetHash(references) !== state.referenceSetSha256
    || !Array.isArray(state.references)
    || !same(normalizedReferences(references), normalizedReferences(state.references))) {
    reject('The current reference set differs from the completed run’s immutable source references.');
  }

  const approvalEvidence = object(manifest.planReview?.evidence, 'manifest.planReview.evidence');
  const approvalInput = object(approvalEvidence.input, 'manifest.planReview.evidence.input');
  const approvedPlanInEvidence = approvalInput.planDocument ?? approvalInput.plan;
  if (!same(approvedPlanInEvidence, planDocument)
    || (approvalInput.caseId !== undefined && approvalInput.caseId !== testCase.caseId)
    || (approvalInput.testCase !== undefined && !same(approvalInput.testCase, testCase))
    || (approvalInput.references !== undefined
      && !same(normalizedReferences(approvalInput.references), normalizedReferences(musicalReferenceContext(references))))) {
    reject('The retained Plan-review receipt does not prove approval of this exact original Plan and reference set.');
  }
  if (composition.provenance?.runId?.toLowerCase() !== runId
    || composition.provenance?.planReviewId?.toLowerCase() !== reviewId
    || composition.provenance?.referenceSetSha256 !== state.referenceSetSha256
    || composition.sourceIntegrity?.canonicalDocumentSha256 !== planSha256
    || !same(composition.provenance?.approvedPlanDocument, planDocument)) {
    reject('The original score’s embedded provenance does not match the retained approved run.');
  }

  const priorRevision = object(priorAppliedProof.currentRevision, 'priorAppliedProof.currentRevision');
  if (uuid(priorAppliedProof.songId, 'priorAppliedProof.songId') !== songId
    || uuid(priorAppliedProof.runId, 'priorAppliedProof.runId') !== runId
    || priorAppliedProof.runStateSha256 !== hash(state)
    || priorAppliedProof.completedCompositionSha256 !== compositionSha256
    || priorAppliedProof.readOnlyQualificationProof !== true
    || priorAppliedProof.manifestUpdated !== false
    || priorAppliedProof.songUpdated !== false
    || priorAppliedProof.newCompositionRunCreated !== false
    || priorAppliedProof.reopenedAfterReview?.unchanged !== true
    || priorAppliedProof.reopenedAfterReview?.currentPlanDocumentSha256 !== priorRevision.documentSha256
    || priorRevision.compositionSha256 !== compositionSha256
    || priorRevision.matchesCompletedRun !== true) {
    reject('The historical Apply proof is stale or belongs to a different completed run.');
  }

  const undoTarget = object(currentPlan.undoTarget, 'currentPlan.undoTarget');
  const journey = object(nativeUndoProof.journey, 'nativeUndoProof.journey');
  const revisionProof = object(nativeUndoProof.revision, 'nativeUndoProof.revision');
  const revisionId = uuid(plan.id, 'currentPlan.currentRevision.id');
  const priorRevisionId = uuid(priorRevision.id, 'priorAppliedProof.currentRevision.id');
  const undoTargetId = uuid(undoTarget.id, 'currentPlan.undoTarget.id');
  if (uuid(nativeUndoProof.songId, 'nativeUndoProof.songId') !== songId
    || uuid(nativeUndoProof.runId, 'nativeUndoProof.runId') !== runId
    || nativeUndoProof.engineeringDecision !== true
    || nativeUndoProof.compositionSha256 !== compositionSha256
    || uuid(revisionProof.id, 'nativeUndoProof.revision.id') !== revisionId
    || uuid(revisionProof.songPlanId, 'nativeUndoProof.revision.songPlanId') !== uuid(currentPlan.songPlanId, 'currentPlan.songPlanId')
    || !same(revisionProof.document, currentDocument)
    || revisionProof.revisionNumber !== plan.revisionNumber
    || plan.origin !== 'restore' || !/undo/i.test(String(plan.summary ?? ''))
    || uuid(plan.restoreFromRevisionId, 'currentPlan.currentRevision.restoreFromRevisionId') !== priorRevisionId
    || uuid(plan.parentRevisionId, 'currentPlan.currentRevision.parentRevisionId') !== undoTargetId
    || uuid(undoTarget.parentRevisionId, 'currentPlan.undoTarget.parentRevisionId') !== priorRevisionId
    || undoTarget.revisionNumber !== journey.editedRevision
    || plan.revisionNumber !== journey.undoRevision
    || (priorRevision.revisionNumber !== undefined && priorRevision.revisionNumber !== journey.appliedRevision)
    || journey.editedRevision !== journey.appliedRevision + 1
    || journey.undoRevision !== journey.editedRevision + 1
    || uuid(priorRevisionId, 'prior applied revision') !== uuid(plan.restoreFromRevisionId, 'restored revision')) {
    reject('The Apply/edit/Undo proof does not match the current saved revision lineage.');
  }
  const eventId = journey.changedEventId;
  if (typeof eventId !== 'string' || !eventId) reject('The native Undo proof has no exact edited event identity.');
  const sourceEvent = eventById(composition, eventId, 'completed source composition');
  const editedEvent = eventById(undoTarget.document?.composition, eventId, 'undo target composition');
  const restoredEvent = eventById(currentDocument.composition, eventId, 'restored composition');
  assertPitch(sourceEvent, journey.pitchBefore, 'The source event');
  assertPitch(editedEvent, journey.pitchAfterEdit, 'The edited event');
  assertPitch(restoredEvent, journey.pitchAfterUndo, 'The restored event');
  if (journey.pitchAfterUndo !== journey.pitchBefore) reject('Undo did not restore the original event pitch.');

  if (midiAuditionProof.compositionSha256 !== compositionSha256
    || !SHA256.test(midiAuditionProof.sha256 ?? '')
    || !Number.isInteger(midiAuditionProof.bytes) || midiAuditionProof.bytes <= 0
    || !Number.isInteger(midiAuditionProof.events) || midiAuditionProof.events <= 0
    || midiAuditionProof.fullArrangementAudition?.started !== true
    || midiAuditionProof.fullArrangementAudition?.stopped !== true
    || midiFile.sha256 !== midiAuditionProof.sha256
    || midiFile.bytes !== midiAuditionProof.bytes) {
    reject('The saved MIDI audition evidence does not match the exact completed score.');
  }
  if (objectiveReport.evidenceType !== 'generated-composition' || objectiveReport.objectiveOnly !== true
    || objectiveReport.objectiveStatus !== 'objective_passed'
    || objectiveReport.compositionSha256 !== compositionSha256
    || objectiveReport.checks?.some(check => ['failed', 'not_evaluated'].includes(check.status))) {
    reject('The exact completed score does not pass its deterministic case checks.');
  }
  const review = compositionReview.review;
  object(compositionReview.evidence, 'compositionReview.evidence');
  if (review?.caseId !== testCase.caseId || uuid(review.runId, 'compositionReview.review.runId') !== runId
    || uuid(review.proposalId, 'compositionReview.review.proposalId') !== uuid(run.proposalId, 'run.proposalId')
    || review.compositionSha256 !== compositionSha256 || review.overall !== 'meets'
    || review.reviewer !== 'GPT-6 Luna Max'
    || review.reviewType !== 'independent-symbolic-composition-review'
    || review.audioHeard !== false || review.humanArtisticApproval !== 'pending'
    || !Array.isArray(review.criteriaAssessments) || review.criteriaAssessments.length !== testCase.distinguishingCriteria.length
    || review.criteriaAssessments.some(item => item.verdict !== 'pass')) {
    reject('The retained independent symbolic review is not a positive review of this exact completed score.');
  }

  return {
    schemaVersion: 1,
    kind: 'retained_completed_run_after_apply_edit_undo_reopen',
    caseId: testCase.caseId,
    songId,
    songPlanId: uuid(currentPlan.songPlanId, 'currentPlan.songPlanId'),
    runId,
    reviewId,
    sourceRunStateSha256: hash(state),
    approvedPlanSha256: planSha256,
    referenceSetSha256: state.referenceSetSha256,
    compositionSha256,
    objectiveReportSha256: hash(objectiveReport),
    compositionReviewSha256: hash(compositionReview),
    planConformanceSha256: hash(planConformance),
    nativeUndoProofSha256: hash(nativeUndoProof),
    priorAppliedProofSha256: hash(priorAppliedProof),
    midiAuditionProofSha256: hash(midiAuditionProof),
    midiFileSha256: midiFile.sha256,
    midiFileBytes: midiFile.bytes,
    currentRevision: {
      id: revisionId,
      revisionNumber: plan.revisionNumber,
      parentRevisionId: undoTargetId,
      restoreFromRevisionId: priorRevisionId,
      documentSha256: currentDocumentSha256
    },
    reopenedRevision: {
      id: uuid(reopened.id, 'reopenedPlan.currentRevision.id'),
      revisionNumber: reopened.revisionNumber,
      documentSha256: hash(reopenedDocument)
    },
    undo: {
      changedEventId: eventId,
      pitchBefore: journey.pitchBefore,
      pitchAfterEdit: journey.pitchAfterEdit,
      pitchAfterUndo: journey.pitchAfterUndo
    }
  };
}
