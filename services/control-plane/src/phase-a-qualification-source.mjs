import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const same = (left, right) => stableJson(left) === stableJson(right);

function invalid(message) {
  throw new HttpError(409, 'developed_qualification_source_invalid', message);
}

function id(value, label) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(`${label} must be a saved UUID.`);
  return value.toLowerCase();
}

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be a saved object.`);
  return value;
}

function planShape(value, label) {
  record(value, label);
  const revision = record(value.currentRevision, `${label}.currentRevision`);
  id(value.songId, `${label}.songId`);
  id(value.songPlanId, `${label}.songPlanId`);
  id(revision.id, `${label}.currentRevision.id`);
  record(revision.document, `${label}.currentRevision.document`);
  return { revision, document: revision.document };
}

function withComposition(planDocument, composition) {
  return { ...clone(planDocument), schemaVersion: 2, composition: clone(composition) };
}

function withoutComposition(document) {
  const copy = clone(document);
  delete copy.composition;
  return copy;
}

function assertRunSource(run) {
  record(run, 'run');
  const runId = id(run.id, 'run.id');
  const songId = id(run.songId, 'run.songId');
  const reviewId = id(run.reviewId, 'run.reviewId');
  const proposalId = id(run.proposalId, 'run.proposalId');
  if (run.status !== 'completed') invalid('The source composition run is not completed.');

  const state = record(run.state, 'run.state');
  const baseRevisionId = id(state.baseRevisionId, 'run.state.baseRevisionId');
  const planDocument = record(state.planDocument, 'run.state.planDocument');
  const composition = record(state.composition, 'run.state.composition');
  if (!SHA256.test(state.planSha256 ?? '') || state.planSha256 !== hash(planDocument)) {
    invalid('The source run does not retain the exact approved Plan hash.');
  }
  if (!SHA256.test(state.compositionSha256 ?? '') || state.compositionSha256 !== hash(composition)) {
    invalid('The source run composition hash does not match its retained composition.');
  }
  try {
    validateCompositionV3(composition);
  } catch (error) {
    invalid(`The original run composition is not a valid saved score: ${error.message}`);
  }
  if (composition.sourcePlanRevisionId?.toLowerCase() !== baseRevisionId
    || composition.sourceIntegrity?.planRevisionId?.toLowerCase() !== baseRevisionId
    || composition.sourceIntegrity?.canonicalDocumentSha256 !== state.planSha256
    || !same(composition.provenance?.approvedPlanDocument, planDocument)
    || composition.provenance?.runId?.toLowerCase() !== runId
    || composition.provenance?.planReviewId?.toLowerCase() !== reviewId
    || !SHA256.test(state.referenceSetSha256 ?? '')
    || composition.provenance?.referenceSetSha256 !== state.referenceSetSha256) {
    invalid('The source composition provenance does not match its completed approved run.');
  }
  return { runId, songId, reviewId, proposalId, state, baseRevisionId, planDocument, composition };
}

/**
 * Establishes that a current composition is an ordinary saved Plan revision
 * developed from an already completed and applied engineering run. It keeps
 * the original run intact and never fabricates a replacement run record.
 */
export function buildDevelopedQualificationSource({ run, beforePlan, savedPlan, reopenedPlan } = {}) {
  const source = assertRunSource(run);
  const before = planShape(beforePlan, 'beforePlan');
  const saved = planShape(savedPlan, 'savedPlan');
  const reopened = planShape(reopenedPlan, 'reopenedPlan');

  for (const [label, plan] of [['beforePlan', beforePlan], ['savedPlan', savedPlan], ['reopenedPlan', reopenedPlan]]) {
    if (id(plan.songId, `${label}.songId`) !== source.songId) invalid(`${label} belongs to a different Song.`);
    if (id(plan.songPlanId, `${label}.songPlanId`) !== id(beforePlan.songPlanId, 'beforePlan.songPlanId')) {
      invalid(`${label} belongs to a different Song Plan.`);
    }
  }

  const beforeRevisionId = id(before.revision.id, 'beforePlan.currentRevision.id');
  const savedRevisionId = id(saved.revision.id, 'savedPlan.currentRevision.id');
  const reopenedRevisionId = id(reopened.revision.id, 'reopenedPlan.currentRevision.id');
  if (beforeRevisionId === id(source.baseRevisionId, 'run.state.baseRevisionId')) {
    invalid('The pre-edit applied revision must be distinct from the approved source revision.');
  }
  if (id(before.revision.parentRevisionId, 'beforePlan.currentRevision.parentRevisionId') !== source.baseRevisionId) {
    invalid('The pre-edit composition revision is not the direct saved result of the source run’s approved revision.');
  }

  const expectedBeforeDocument = withComposition(source.planDocument, source.composition);
  if (!same(before.document, expectedBeforeDocument)) {
    invalid('The pre-edit Plan is not exactly the approved Plan plus the source run’s completed composition.');
  }
  if (savedRevisionId === beforeRevisionId
    || id(saved.revision.parentRevisionId, 'savedPlan.currentRevision.parentRevisionId') !== beforeRevisionId) {
    invalid('The developed Plan revision must be a new child of the supplied pre-edit revision.');
  }
  if (reopenedRevisionId !== savedRevisionId
    || id(reopened.revision.parentRevisionId, 'reopenedPlan.currentRevision.parentRevisionId') !== beforeRevisionId
    || !same(reopened.document, saved.document)) {
    invalid('The reopened Plan does not match the exact saved developed revision.');
  }
  if (saved.document.schemaVersion !== 2 || !saved.document.composition
    || !same(withoutComposition(saved.document), withoutComposition(before.document))) {
    invalid('The saved revision must differ from the pre-edit Plan only inside its composition.');
  }

  const currentComposition = record(saved.document.composition, 'savedPlan.currentRevision.document.composition');
  try {
    validateCompositionV3(currentComposition);
  } catch (error) {
    invalid(`The developed saved composition is not a valid score: ${error.message}`);
  }
  if (same(currentComposition, source.composition)) invalid('The saved revision contains no developed composition change.');
  if (!same(currentComposition.provenance, source.composition.provenance)
    || !same(currentComposition.sourceIntegrity, source.composition.sourceIntegrity)
    || currentComposition.sourcePlanRevisionId !== source.composition.sourcePlanRevisionId
    || !same(currentComposition.provenance?.approvedPlanDocument, source.planDocument)) {
    invalid('The developed score changed its original approved Plan snapshot or source provenance.');
  }

  const compositionSha256 = hash(currentComposition);
  const beforeDocumentSha256 = hash(before.document);
  const savedDocumentSha256 = hash(saved.document);
  const reopenedDocumentSha256 = hash(reopened.document);
  if (savedDocumentSha256 !== reopenedDocumentSha256) invalid('The saved and reopened revision hashes differ.');

  const sourceProof = {
    schemaVersion: 1,
    kind: 'developed_saved_revision',
    sourceRunId: source.runId,
    sourceRunStateSha256: hash(run.state),
    sourceRunCompositionSha256: run.state.compositionSha256,
    sourceProposalId: source.proposalId,
    songId: source.songId,
    songPlanId: id(beforePlan.songPlanId, 'beforePlan.songPlanId'),
    baseRevisionId: source.baseRevisionId,
    appliedRevisionId: beforeRevisionId,
    revisionId: savedRevisionId,
    parentRevisionId: beforeRevisionId,
    compositionSha256,
    beforeDocumentSha256,
    savedDocumentSha256,
    reopenedDocumentSha256
  };
  const savedRecoveryProof = {
    schemaVersion: 2,
    kind: 'saved_revision',
    savedRevision: {
      plan: clone(savedPlan),
      revisionId: savedRevisionId,
      parentRevisionId: beforeRevisionId,
      documentSha256: savedDocumentSha256
    },
    reopenedRevision: {
      plan: clone(reopenedPlan),
      revisionId: reopenedRevisionId,
      parentRevisionId: beforeRevisionId,
      documentSha256: reopenedDocumentSha256
    }
  };
  const qualificationContext = {
    kind: 'developed_saved_revision',
    originalRun: clone(run),
    currentComposition: clone(currentComposition),
    currentCompositionSha256: compositionSha256,
    sourceProof: clone(sourceProof)
  };
  return { qualificationContext, sourceProof, savedRecoveryProof };
}
