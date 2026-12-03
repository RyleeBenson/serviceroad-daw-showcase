// Pure evidence checks only. Callers retain live request-authority verification,
// repository publication reads and an exact-parent CAS; no rebase or dispatch
// permission can be obtained from a digest or this helper alone.
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import { bindAudioPlanOutput, validatePlanAudioSteps } from './plan-audio-steps.mjs';
import { createSongPlanPublication, validateSongPlanPublication } from './song-plan-publication.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = () => { throw new HttpError(409, 'audio_plan_integrity_changed', 'The exact saved checkpoint reconciliation evidence changed.'); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const staleCodes = new Set(['audio_plan_stale', 'audio_plan_checkpoint_stale', 'stale_plan_revision']);
const staleError = value => object(value) && staleCodes.has(value.code) && value.status === 'blocked' && value.canContinue === false;
const publicationKeys = ['schemaVersion', 'publicationId', 'songId', 'operationId', 'baseRevisionId', 'candidateManifestHash', 'purpose'];
const proofVersion = 'audio-plan-current-checkpoint-reconciliation-v1';
const historyVersion = 'audio-plan-checkpoint-reconciliation-history-v1';
const proofKeys = ['version', 'actionId', 'songId', 'actionSha256', 'immutableSha256', 'planSha256', 'authoritySha256',
  'sourceBaseRevisionId', 'sourceDocumentSha256', 'recordSha256', 'priorErrorSha256', 'checkpointSha256',
  'transitionSha256', 'publicationSha256', 'stepStatesSha256', 'currentRevisionId', 'currentDocumentSha256', 'activeStepId'];

function immutable(record) {
  const action = record?.action, admission = record?.immutable?.admission;
  if (!record || record.version !== 1 || record.kind !== 'audio_plan' || action?.input?.type !== 'audio_plan'
    || !same(record.id, action.id) || !same(record.songId, action.songId)
    || record.actionSha256 !== hash(action) || record.immutableSha256 !== hash(record.immutable)
    || !record.plan || record.planSha256 !== hash(record.plan)
    || action.input.admissionSha256 !== hash(admission)) fail();
  const { contentSha256, ...content } = action;
  if (contentSha256 !== hash(content)) fail();
  const authority = validateAudioPlanAuthority(admission.authority);
  if (!same(authority.actionId, action.id) || !same(authority.songId, action.songId)
    || !same(admission.actionId, action.id) || !same(action.baseRevisionId, authority.baseRevisionId)
    || !same(action.requestMessageId, authority.requestMessageId) || action.sourceDocumentSha256 !== authority.baseDocumentSha256
    || !same(record.immutable.baseRevision?.id, authority.baseRevisionId)
    || hash(record.immutable.baseRevision.document) !== authority.baseDocumentSha256) fail();
  return { action, authority };
}
function transitionPublication(record, authority, transition) {
  const allowed = ['version', 'actionId', 'planId', 'authoritySha256', 'previousRevisionId', 'previousDocumentSha256',
    'publishedRevisionId', 'publishedDocumentSha256', 'publicationId', 'clipIds', 'stepId'];
  if (!object(transition) || Object.keys(transition).some(key => !allowed.includes(key))
    || transition.version !== 'audio-plan-checkpoint-v1' || !same(transition.actionId, record.id)
    || !same(transition.planId, record.id) || transition.authoritySha256 !== authority.authoritySha256
    || !digest(transition.previousDocumentSha256) || !digest(transition.publishedDocumentSha256)
    || !Array.isArray(transition.clipIds)
    || transition.stepId !== undefined && !record.plan.steps.some(step => step.id === transition.stepId)) fail();
  const clipIds = transition.clipIds.map(id => requireUuid(id, 'checkpoint.clipId'));
  if (new Set(clipIds).size !== clipIds.length) fail();
  requireUuid(transition.publishedRevisionId, 'checkpoint.publishedRevisionId');
  const baseRevisionId = requireUuid(transition.previousRevisionId, 'checkpoint.previousRevisionId');
  const candidateManifestHash = hash({ authoritySha256: authority.authoritySha256, previousRevisionId: baseRevisionId,
    previousDocumentSha256: transition.previousDocumentSha256, documentSha256: transition.publishedDocumentSha256,
    stepId: transition.stepId ?? null });
  const publication = createSongPlanPublication({ songId: record.songId, operationId: record.id, baseRevisionId,
    candidateManifestHash, purpose: 'audio_plan_checkpoint' });
  if (!same(transition.publicationId, publication.publicationId)) fail();
  return publication;
}
function publicationSnapshot(value, expected, transition) {
  if (!object(value) || value.status !== 'saved' || value.documentHash !== transition.publishedDocumentSha256
    || !same(value.planRevisionId, transition.publishedRevisionId)) fail();
  const tuple = validateSongPlanPublication(Object.fromEntries(publicationKeys.map(key => [key, value[key]])));
  if (hash(tuple) !== hash(expected)) fail();
  return { ...tuple, status: 'saved', planRevisionId: requireUuid(value.planRevisionId, 'publication.planRevisionId'),
    documentHash: value.documentHash };
}
function sameRevision(revision, transition) {
  return same(revision?.id, transition.publishedRevisionId)
    && hash(revision.document) === transition.publishedDocumentSha256
    && same(revision.parentRevisionId, transition.previousRevisionId);
}
function canonicalState(record, authority, document) {
  const state = validatePlanAudioSteps(document.audioPlan);
  if (!same(state.planId, record.id) || hash(state.authority) !== hash(authority)
    || state.planSha256 !== record.planSha256 || hash(state.plan) !== record.planSha256) fail();
  for (const canonical of state.stepStates) {
    const saved = record.steps?.[canonical.stepId];
    if (!saved) fail();
    if (saved.output && saved.outputSha256 !== hash(saved.output)) fail();
    if (canonical.status === 'planned') {
      // Unpublished child evidence may already exist. It is never declared
      // published or rewritten by this reconciliation, and the full parent CAS
      // protects it. A durable completed claim must agree with the checkpoint.
      if (['draft_saved', 'kept'].includes(saved.status)) fail();
    } else {
      if (saved.status !== canonical.status) fail();
      // Publication intentionally narrows a retained response (which also has
      // content URLs and timing/receipt metadata). Compare its exact existing
      // canonical projection, while retaining the full-output digest above.
      if (hash(saved.output ? bindAudioPlanOutput(saved.output) : null) !== hash(canonical.output)) fail();
      for (const key of ['selection', 'acceptance', 'arrangementResult'])
        if (hash(saved[key] ?? null) !== hash(canonical[key] ?? null)) fail();
    }
  }
  return state;
}
function candidate(record) {
  const { action, authority } = immutable(record), checkpoint = record.checkpoint, transition = checkpoint?.transition;
  if (!staleError(record.error) || record.pendingKeep || record.pendingPublication || record.phase === 'completed'
    || !checkpoint || !same(checkpoint.publishedRevisionId, transition?.publishedRevisionId)) fail();
  const publication = transitionPublication(record, authority, transition);
  const last = record.publications?.at(-1);
  if (!last || !same(last.publishedRevisionId, transition.publishedRevisionId)
    || hash(last.transition) !== hash(transition)) fail();
  if (!sameRevision(checkpoint.plan?.currentRevision, transition) || !sameRevision(checkpoint.plan?.publishedRevision, transition)) fail();
  const snapshot = publicationSnapshot(checkpoint.publication, publication, transition);
  const document = checkpoint.plan.currentRevision.document, canonical = canonicalState(record, authority, document);
  if (transition.stepId !== undefined && canonical.stepStates.find(step => step.stepId === transition.stepId)?.status === 'planned') fail();
  if (hash(transition.clipIds.map(id => requireUuid(id, 'transition.clipId')))
    !== hash((document.arrangement?.clips ?? []).map(clip => requireUuid(clip.id, 'arrangement.clipId')))) fail();
  return { action, authority, checkpoint, transition, publication, snapshot, canonical };
}
function proofFor(record, evidence) {
  return { version: proofVersion, actionId: requireUuid(record.id, 'actionId'), songId: requireUuid(record.songId, 'songId'),
    actionSha256: record.actionSha256, immutableSha256: record.immutableSha256, planSha256: record.planSha256,
    authoritySha256: evidence.authority.authoritySha256,
    sourceBaseRevisionId: requireUuid(evidence.authority.baseRevisionId, 'baseRevisionId'), sourceDocumentSha256: evidence.authority.baseDocumentSha256,
    recordSha256: hash(record), priorErrorSha256: hash(record.error), checkpointSha256: hash(evidence.checkpoint),
    transitionSha256: hash(evidence.transition), publicationSha256: hash(evidence.snapshot), stepStatesSha256: hash(evidence.canonical.stepStates),
    currentRevisionId: requireUuid(evidence.transition.publishedRevisionId, 'currentRevisionId'),
    currentDocumentSha256: evidence.transition.publishedDocumentSha256, activeStepId: record.activeStepId ?? null };
}

/** Exact lookup tuple only; null never means permission to publish or retry. */
export function checkpointReconciliationPublication(record) {
  try { return candidate(record).publication; } catch { return null; }
}

/** publicationReceipt must come from the existing verified same-Song repository
 * read, not cached currentMatchesCheckpoint or caller-supplied public JSON. */
export function buildAudioPlanCheckpointReconciliation({ record, currentRevision, publicationReceipt }) {
  try {
    const evidence = candidate(record), transition = evidence.transition;
    if (!sameRevision(currentRevision, transition) || !sameRevision(publicationReceipt?.currentRevision, transition)
      || !sameRevision(publicationReceipt?.publishedRevision, transition)
      || hash(publicationSnapshot(publicationReceipt.publication, evidence.publication, transition)) !== hash(evidence.snapshot)) return null;
    return proofFor(record, evidence);
  } catch { return null; }
}

export function createAudioPlanCheckpointReconciliationHistory({ record, proof, createdAt, authorization = 'explicit_continue' }) {
  const evidence = candidate(record);
  if (hash(proof) !== hash(proofFor(record, evidence))) fail();
  const body = { version: historyVersion, proof: clone(proof), proofSha256: hash(proof), priorError: clone(record.error),
    priorErrorSha256: hash(record.error), transition: clone(evidence.transition), publication: clone(evidence.snapshot),
    stepStates: clone(evidence.canonical.stepStates), authorization, createdAt };
  const entry = { ...body, sha256: hash(body) };
  assertAudioPlanCheckpointReconciliationHistory({ ...record, checkpointReconciliations: [entry] });
  return entry;
}

/** Historical proofs are checked against the immutable request/Plan and their
 * retained snapshots, never a later legitimate checkpoint or active step. */
export function assertAudioPlanCheckpointReconciliationHistory(record) {
  if (record.checkpointReconciliations === undefined) return;
  if (!Array.isArray(record.checkpointReconciliations)) fail();
  if (!record.checkpointReconciliations.length) return;
  const { authority } = immutable(record);
  for (const entry of record.checkpointReconciliations) {
    if (!exactKeys(entry, ['version', 'proof', 'proofSha256', 'priorError', 'priorErrorSha256', 'transition', 'publication',
      'stepStates', 'authorization', 'createdAt', 'sha256'])) fail();
    const { sha256, ...body } = entry, proof = entry.proof;
    if (entry.version !== historyVersion || sha256 !== hash(body) || !exactKeys(proof, proofKeys) || proof.version !== proofVersion
      || entry.proofSha256 !== hash(proof) || !staleError(entry.priorError) || entry.priorErrorSha256 !== hash(entry.priorError)
      || proof.priorErrorSha256 !== entry.priorErrorSha256 || !['explicit_continue', 'completed_publication_observation'].includes(entry.authorization)
      || typeof entry.createdAt !== 'string' || !Number.isFinite(Date.parse(entry.createdAt))) fail();
    if (!same(proof.actionId, record.id) || !same(proof.songId, record.songId) || proof.actionSha256 !== record.actionSha256
      || proof.immutableSha256 !== record.immutableSha256 || proof.planSha256 !== record.planSha256
      || proof.authoritySha256 !== authority.authoritySha256 || !same(proof.sourceBaseRevisionId, authority.baseRevisionId)
      || proof.sourceDocumentSha256 !== authority.baseDocumentSha256 || !digest(proof.recordSha256) || !digest(proof.checkpointSha256)
      || proof.activeStepId !== null && !record.plan.steps.some(step => step.id === proof.activeStepId)) fail();
    const publication = transitionPublication(record, authority, entry.transition);
    if (entry.authorization === 'completed_publication_observation') {
      const failure = entry.priorError.checkpointFailure;
      if (!exactKeys(failure, ['version', 'recordSha256', 'expectedRevisionId', 'expectedDocumentSha256', 'pendingPublicationSha256'])
        || failure.version !== 'audio-plan-checkpoint-failure-v1' || !digest(failure.recordSha256) || !digest(failure.pendingPublicationSha256)
        || !same(failure.expectedRevisionId, entry.transition.previousRevisionId)
        || failure.expectedDocumentSha256 !== entry.transition.previousDocumentSha256
        || proof.activeStepId !== (entry.transition.stepId ?? null)) fail();
    }
    if (hash(publicationSnapshot(entry.publication, publication, entry.transition)) !== proof.publicationSha256
      || hash(entry.transition) !== proof.transitionSha256 || !same(proof.currentRevisionId, entry.transition.publishedRevisionId)
      || proof.currentDocumentSha256 !== entry.transition.publishedDocumentSha256) fail();
    const canonical = validatePlanAudioSteps({ schemaVersion: 1, planId: record.id, authority, plan: record.plan,
      planSha256: record.planSha256, stepStates: entry.stepStates });
    if (hash(canonical.stepStates) !== proof.stepStatesSha256
      || entry.transition.stepId !== undefined && canonical.stepStates.find(step => step.stepId === entry.transition.stepId)?.status === 'planned') fail();
  }
}
