import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import {
  assembleCompositionV3,
  validateCompositionUnitMotifHistoryV3,
  validateCompositionUnitV3
} from './composition-v3.mjs';
import {
  buildLegacyMotifOccurrenceNormalizationProof,
  normalizeLegacyMotifOccurrenceIds
} from './composition-continuation-legacy-motif-normalization.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';
import { referenceSetHash, validateMusicalPlan } from './musical-plan.mjs';
import { validateAcceptedCompositionUnitRecovery } from './composition-unit-recovery.mjs';
import { validateHeldCompositionDraftSeed } from './composition-held-draft-source.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const same = (left, right) => stableJson(left) === stableJson(right);

function invalid(message) {
  throw new HttpError(409, 'composition_continuation_source_invalid', message);
}

function id(value, label) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(`${label} must be a saved UUID.`);
  return value.toLowerCase();
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be a saved object.`);
  return value;
}

function validHash(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) invalid(`${label} must be a lowercase SHA-256 digest.`);
  return value;
}

function referenceSnapshot(reference) {
  const snapshot = clone(reference);
  delete snapshot.createdAt;
  return snapshot;
}

function canonicalReferences(references) {
  if (!Array.isArray(references)) invalid('The approved source references must be an array.');
  return references.map((reference, index) => {
    object(reference, `references[${index}]`);
    id(reference.id, `references[${index}].id`);
    validHash(reference.contentHash, `references[${index}].contentHash`);
    return referenceSnapshot(reference);
  }).sort((left, right) => left.id.localeCompare(right.id));
}

function assertSqlAttestedScore(sourceRun){
  const state=sourceRun.state,attestation=sourceRun.sqlAttestedScore;
  if(!attestation||attestation.schemaVersion!==1||attestation.sourceRunId?.toLowerCase()!==sourceRun.id?.toLowerCase()
    ||attestation.sourceRunStateSha256!==hash(state)||attestation.compositionSha256!==state.compositionSha256
    ||attestation.unitsSha256!==hash(state.units)||attestation.planSha256!==state.planSha256
    ||attestation.referenceSetSha256!==state.referenceSetSha256){
    invalid('A continuation source run must be replayed from its authoritative SQL completion and correction receipts before reuse.');
  }
  const canonicalUnits=sourceRun.continuationCanonicalUnits;
  const normalization=sourceRun.continuationUnitNormalization;
  const hasCanonicalization=canonicalUnits!==undefined||normalization!==undefined;
  if(hasCanonicalization){
    if(!Array.isArray(canonicalUnits)||!normalization||typeof normalization!=='object'||Array.isArray(normalization)
      ||normalization.schemaVersion!==1||normalization.kind!=='legacy_motif_placement_occurrence_id_backfill'
      ||normalization.sourceRunId?.toLowerCase()!==sourceRun.id?.toLowerCase()
      ||normalization.sourceRunStateSha256!==hash(state)||normalization.rawUnitsSha256!==hash(state.units)
      ||normalization.canonicalUnitsSha256!==hash(canonicalUnits)
      ||normalization.units?.length!==state.units?.length||attestation.canonicalUnitsSha256!==hash(canonicalUnits)
      ||attestation.unitNormalizationSha256!==normalization.proofSha256){
      invalid('The legacy source-unit normalization is not bound to the unchanged SQL source state.');
    }
    const proofBody=clone(normalization);delete proofBody.proofSha256;
    if(hash(proofBody)!==normalization.proofSha256){
      invalid('The legacy source-unit normalization proof hash is invalid.');
    }
  }else if(attestation.canonicalUnitsSha256!==undefined||attestation.unitNormalizationSha256!==undefined){
    invalid('The SQL source score attestation declares a missing legacy unit-normalization sidecar.');
  }
  return attestation;
}

function validateSavedContinuationSeed(sourceRun){
  const state=sourceRun.state;
  if(!state.seedSource)return null;
  const attestation=assertSqlAttestedScore(sourceRun);
  const lineage=sourceRun.continuationSourceLineage;
  const bundle=Array.isArray(lineage)&&lineage.find(item=>item?.sourceRun?.id?.toLowerCase()===state.seedSource.sourceRunId?.toLowerCase());
  if(!bundle)invalid('The saved continuation unit origin is missing its recursively authenticated source run.');
  try{
    const heldSeed=state.seedSource.kind==='held_complete_draft_continuation';
    const validateSeed=heldSeed?validateHeldCompositionDraftSeed:validateCompositionContinuationSeed;
    validateSeed({...bundle,seedSource:state.seedSource,units:state.seededUnits,palette:state.seededPalette,
      ...(heldSeed?{composition:state.seededComposition,compositionSha256:state.seededCompositionSha256}:{}),
      planDocument:state.planDocument,references:state.references});
  }catch(error){invalid(`The saved continuation unit origin could not be rebuilt from its source chain: ${error.message}`);}
  return {seedSourceSha256:state.seedSource.seedSourceSha256,sourceRunStateSha256:attestation.sourceRunStateSha256,
    sourceCompositionSha256:attestation.compositionSha256,sourceUnitsSha256:attestation.unitsSha256,scoreAttestationSha256:hash(attestation)};
}

function sourceAttemptFor(sourceRun, occurrenceId, occurrenceIndex, sourceUnit, savedSeedProof = null) {
  const state=sourceRun.state;
  const attachments=state.unitRecoveryAttachments??[],decisions=state.unitRecoveryDecisions??[];
  const attached=attachments.filter(item=>item?.targetUnitIndex===occurrenceIndex||item?.occurrenceId===occurrenceId)
    .map(attachment=>({attachment,decision:decisions.find(item=>item?.id===attachment.decisionId)}))
    .filter(item=>item.decision?.status==='kept')
    .at(-1);
  if(attached){
    const {decision,attachment}=attached;
    if(decision.source?.occurrenceId!==occurrenceId||hash(decision.correctedUnit)!==hash(sourceUnit)
      ||attachment.correctedUnitSha256!==hash(sourceUnit)||attachment.proposalSha256!==decision.proposalSha256){
      invalid(`The latest saved correction for ${occurrenceId} does not match the retained source unit.`);
    }
    if(decision.source?.mode==='continuation_source'){
      const attestation=assertSqlAttestedScore(sourceRun);
      if(!savedSeedProof||decision.source.sourceRunId?.toLowerCase()!==state.seedSource?.sourceRunId?.toLowerCase()){
        invalid(`The imported correction for ${occurrenceId} is not attached to this authenticated continuation seed.`);
      }
      return {attemptId:null,outputSha256:null,status:'completed',source:'saved_continuation_recovery',
        recoveryDecisionId:decision.id.toLowerCase(),recoveryProposalSha256:decision.proposalSha256,recoveryAttachmentSha256:hash(attachment),
        sourceSeedSourceSha256:savedSeedProof.seedSourceSha256,sourceRunStateSha256:attestation.sourceRunStateSha256,
        sourceCompositionSha256:attestation.compositionSha256,sourceScoreAttestationSha256:hash(attestation)};
    }
    const attemptId=id(decision.source.attemptId,`recovered source attempt for ${occurrenceId}`);
    const receipt=sourceRun.manualRecoveryReceipts?.find(item=>item?.attemptId?.toLowerCase()===attemptId)?.receipt;
    if(receipt){
      try{validateAcceptedCompositionUnitRecovery({run:sourceRun,decision,receipt,alreadyAttached:true});}
      catch(error){invalid(`The attached saved correction for ${occurrenceId} is invalid: ${error.message}`);}
      const attempt=state.attempts?.find(item=>item?.id?.toLowerCase()===attemptId);
      return {attemptId,outputSha256:decision.source.parsedOutputSha256??attempt?.outputSha256,status:attempt?.status??'completed',source:'kept_manual_recovery',
        recoveryDecisionId:decision.id.toLowerCase(),recoveryProposalSha256:decision.proposalSha256,recoveryAttachmentSha256:hash(attachment),
        providerOutputSha256:decision.source.providerOutputSha256,providerEvidenceSha256:decision.source.providerEvidenceSha256};
    }
  }
  const attempt = [...(state.attempts ?? [])].reverse().find(item =>
    item?.stage === `occurrence:${occurrenceId}` && item.status === 'completed'
  );
  if (attempt) {
    const attemptId = id(attempt.id, `source attempt for ${occurrenceId}`);
    const outputSha256 = validHash(attempt.outputSha256, `source attempt ${attemptId} outputSha256`);
    return { attemptId, outputSha256, status: attempt.status, source: 'completed_provider_attempt' };
  }

  if(savedSeedProof){
    const attestation=assertSqlAttestedScore(sourceRun);
    return {attemptId:null,outputSha256:null,status:'completed',source:'saved_continuation_unit',
      sourceSeedSourceSha256:savedSeedProof.seedSourceSha256,sourceRunStateSha256:attestation.sourceRunStateSha256,
      sourceCompositionSha256:attestation.compositionSha256,sourceScoreAttestationSha256:hash(attestation),sourceUnitSha256:hash(sourceUnit),
      ...(state.semanticRepairs?.find(audit=>audit?.occurrenceId===occurrenceId)?{semanticRepairAuditSha256:state.semanticRepairs.find(audit=>audit.occurrenceId===occurrenceId).auditSha256}: {})};
  }

  const recoveryDecisions=state.unitRecoveryDecisions??[],recoveryAttachments=state.unitRecoveryAttachments??[];
  if(!Array.isArray(recoveryDecisions)||!Array.isArray(recoveryAttachments))invalid(`The source run recovery history for ${occurrenceId} is malformed.`);
  const matching=recoveryAttachments.flatMap(attachment=>{
    const decision=recoveryDecisions.find(item=>item?.id===attachment?.decisionId);
    return decision?.status==='kept'&&decision.source?.occurrenceId===occurrenceId?[{attachment,decision}]:[];
  });
  if(matching.length!==1)invalid(`The source run has no unique, attached kept correction for its failed ${occurrenceId} section.`);
  const {attachment,decision}=matching[0],source=decision.source;
  const content=clone(decision);delete content.proposalSha256;delete content.status;delete content.reviewedAt;
  const attemptId=id(source.attemptId,`recovered source attempt for ${occurrenceId}`);
  const failedAttempt=state.attempts?.find(item=>item?.id===attemptId);
  const correctedUnitSha256=validHash(decision.correctedUnitSha256,`kept correction ${decision.id} correctedUnitSha256`);
  if(decision.runId?.toLowerCase()!==sourceRun.id.toLowerCase()||decision.songId?.toLowerCase()!==sourceRun.songId.toLowerCase()
    ||decision.proposalSha256!==hash(content)||source.reviewId?.toLowerCase()!==sourceRun.reviewId.toLowerCase()
    ||source.baseRevisionId?.toLowerCase()!==state.baseRevisionId.toLowerCase()||source.planSha256!==state.planSha256
    ||source.referenceSetSha256!==state.referenceSetSha256||source.occurrenceId!==occurrenceId
    ||source.parsedOutputSha256!==failedAttempt?.outputSha256||failedAttempt?.status!=='failed'||failedAttempt?.validationFailed!==true
    ||failedAttempt.stage!==`occurrence:${occurrenceId}`||hash(decision.correctedUnit)!==correctedUnitSha256
    ||hash(sourceUnit)!==correctedUnitSha256||attachment.decisionId!==decision.id
    ||attachment.proposalSha256!==decision.proposalSha256||attachment.occurrenceId!==occurrenceId
    ||attachment.sourceAttemptId!==attemptId||attachment.parsedOutputSha256!==source.parsedOutputSha256
    ||attachment.correctedUnitSha256!==correctedUnitSha256
    ||(attachment.targetUnitIndex!==undefined&&attachment.targetUnitIndex!==occurrenceIndex)
    ||attachment.replacesExistingUnit===true||typeof attachment.attachedAt!=='string'||!Number.isFinite(Date.parse(attachment.attachedAt))){
    invalid(`The kept correction attached to ${occurrenceId} does not authenticate its saved unit, failed attempt, and Plan pins.`);
  }
  const prefix=state.units.slice(0,occurrenceIndex);
  if(!Array.isArray(source.prefixUnitSha256s)||source.prefixUnitSha256s.length!==occurrenceIndex
    ||!same(source.prefixUnitSha256s,prefix.map(unit=>hash(unit)))||source.prefixUnitsSha256!==hash(prefix)){
    invalid(`The kept ${occurrenceId} correction no longer matches its exact saved prefix.`);
  }
  const rows=sourceRun.providerAttemptEvents;
  if(!Array.isArray(rows))invalid(`The kept ${occurrenceId} correction lacks its immutable SQL provider receipt attestation.`);
  const attemptEvents=rows.filter(item=>item?.attemptId?.toLowerCase()===attemptId);
  const completed=attemptEvents.find(item=>item.eventType==='completed'),validationFailed=attemptEvents.find(item=>item.eventType==='validation_failed');
  const completedPayload=completed?.payload,failedPayload=validationFailed?.payload;
  const evidence=completedPayload?.evidence,output=completedPayload?.output;
  const outputText=Array.isArray(evidence?.output)?evidence.output.flatMap(item=>Array.isArray(item?.content)?item.content:[])
    .filter(item=>item?.type==='output_text'&&typeof item.text==='string').map(item=>item.text).join(''):null;
  let parsedText;
  try{parsedText=outputText===null?null:JSON.parse(outputText);}catch{parsedText=null;}
  const eventIds=failedAttempt.evidenceRef?.providerAttemptEventIds??[];
  if(!completed||!validationFailed||!eventIds.includes(completed.id)||!eventIds.includes(validationFailed.id)
    ||completed.stage!==failedAttempt.stage||validationFailed.stage!==failedAttempt.stage
    ||Number(completed.attemptNumber)!==Number(failedAttempt.attempt)||Number(validationFailed.attemptNumber)!==Number(failedAttempt.attempt)
    ||!output||!same(output,failedPayload?.output)||!same(evidence,failedPayload?.evidence)
    ||hash(output)!==source.parsedOutputSha256||hash(output)!==failedAttempt.outputSha256
    ||!same(parsedText,output)||sha256Hex(outputText??'')!==source.rawTextSha256
    ||hash(evidence.output)!==source.providerOutputSha256||hash(evidence)!==source.providerEvidenceSha256
    ||failedAttempt.evidenceSummary?.providerOutputSha256!==source.providerOutputSha256
    ||evidence.status!=='completed'||evidence.requestedModel!=='gpt-6-luna'||evidence.resolvedModel!=='gpt-6-luna'||evidence.reasoningEffort!=='max'){
    invalid(`The immutable SQL provider receipt for the kept ${occurrenceId} correction does not match its original failed attempt.`);
  }
  return {
    attemptId,outputSha256:failedAttempt.outputSha256,status:failedAttempt.status,source:'kept_validation_recovery',
    recoveryDecisionId:decision.id.toLowerCase(),recoveryProposalSha256:decision.proposalSha256,
    recoveryAttachmentSha256:hash(attachment),providerOutputSha256:source.providerOutputSha256,providerEvidenceSha256:source.providerEvidenceSha256
  };
}

function sourceProposalContent(proposal) {
  return {
    id: proposal.id,
    songId: proposal.songId,
    baseRevisionId: proposal.baseRevisionId,
    operations: proposal.operations,
    beforeDocument: proposal.beforeDocument,
    afterDocument: proposal.afterDocument
  };
}

function assertProposalStatusTransition(seedStatus, currentProposal) {
  const currentStatus = currentProposal.status;
  const allowed = {
    proposed: new Set(['proposed', 'stale', 'applied']),
    stale: new Set(['stale', 'applied']),
    applied: new Set(['applied'])
  };
  if (!allowed[seedStatus]?.has(currentStatus)) {
    invalid(`The source proposal status changed from ${seedStatus} to an unsupported ${currentStatus} state.`);
  }
  if (currentStatus === 'applied') id(currentProposal.appliedRevisionId, 'sourceProposal.appliedRevisionId');
  return currentStatus;
}

function assertOptionalAppliedPlan(sourceProposal, sourceAppliedPlan, sourceRun) {
  if (sourceProposal.status === 'applied' && !sourceProposal.appliedRevisionId) {
    invalid('An applied source proposal must retain its exact applied Plan revision ID.');
  }
  if (sourceProposal.status !== 'applied' && sourceAppliedPlan != null) {
    invalid('An applied Plan receipt is valid only for an applied source proposal.');
  }
  if (sourceAppliedPlan == null) return null;

  const receipt = object(sourceAppliedPlan, 'sourceAppliedPlan');
  const songId = id(receipt.songId, 'sourceAppliedPlan.songId');
  const songPlanId = id(receipt.songPlanId, 'sourceAppliedPlan.songPlanId');
  const revision = object(receipt.currentRevision ?? receipt.revision ?? receipt, 'sourceAppliedPlan revision');
  const revisionId = id(revision.id ?? revision.revisionId, 'sourceAppliedPlan revision ID');
  const parentRevisionId = id(revision.parentRevisionId, 'sourceAppliedPlan parentRevisionId');
  const document = object(revision.document, 'sourceAppliedPlan document');
  if (songId !== id(sourceRun.songId, 'sourceRun.songId')
    || (sourceProposal.songPlanId != null && songPlanId !== id(sourceProposal.songPlanId, 'sourceProposal.songPlanId'))
    || revisionId !== id(sourceProposal.appliedRevisionId, 'sourceProposal.appliedRevisionId')
    || parentRevisionId !== id(sourceProposal.baseRevisionId, 'sourceProposal.baseRevisionId')
    || !same(document, sourceProposal.afterDocument)) {
    invalid('The applied source Plan revision does not match the exact saved source proposal.');
  }
  return { revisionId, parentRevisionId, documentSha256: hash(document) };
}

function assertProposalSource(sourceRun, state, composition, sourceProposal, sourceAppliedPlan) {
  object(sourceProposal, 'sourceProposal');
  const proposalId = id(sourceProposal.id, 'sourceProposal.id');
  if (proposalId !== id(sourceRun.proposalId, 'sourceRun.proposalId')
    || id(sourceProposal.songId, 'sourceProposal.songId') !== id(sourceRun.songId, 'sourceRun.songId')
    || id(sourceProposal.baseRevisionId, 'sourceProposal.baseRevisionId') !== id(state.baseRevisionId, 'sourceRun.state.baseRevisionId')) {
    invalid('The source proposal is not the exact proposal linked to this completed run and approved revision.');
  }
  if (!['proposed', 'stale', 'applied'].includes(sourceProposal.status)) {
    invalid('Only a proposed, stale, or applied source proposal can seed a continuation.');
  }
  if (sourceProposal.status !== 'applied' && sourceProposal.appliedRevisionId != null) {
    invalid('An unapplied source proposal cannot carry an applied Plan revision ID.');
  }
  const operationList = sourceProposal.operations;
  if (!Array.isArray(operationList) || operationList.length !== 1) invalid('The source proposal must contain exactly one whole-composition operation.');
  const operation = object(operationList[0], 'sourceProposal.operations[0]');
  if (operation.type !== 'compose_reviewed_plan'
    || id(operation.runId, 'source proposal runId') !== id(sourceRun.id, 'sourceRun.id')
    || id(operation.reviewId, 'source proposal reviewId') !== id(sourceRun.reviewId, 'sourceRun.reviewId')
    || operation.planSha256 !== state.planSha256
    || operation.referenceSetSha256 !== state.referenceSetSha256
    || operation.compositionSha256 !== state.compositionSha256
    || !same(operation.composition, composition)) {
    invalid('The source proposal operation does not match the exact completed run result.');
  }
  if (!same(sourceProposal.beforeDocument, state.planDocument)) {
    invalid('The source proposal does not preserve the exact Plan document captured by its run.');
  }
  const expectedAfter = { ...clone(state.planDocument), schemaVersion: 2, composition: clone(composition) };
  if (!same(sourceProposal.afterDocument, expectedAfter)) {
    invalid('The source proposal after-document does not equal its exact source Plan plus completed composition.');
  }
  const appliedPlanProof = assertOptionalAppliedPlan(sourceProposal, sourceAppliedPlan, sourceRun);
  return {
    proposalId,
    status: sourceProposal.status,
    appliedRevisionId: sourceProposal.appliedRevisionId == null ? null : id(sourceProposal.appliedRevisionId, 'sourceProposal.appliedRevisionId'),
    contentSha256: hash(sourceProposalContent(sourceProposal)),
    appliedPlanProof
  };
}

function withoutCompositionAndMusicalPlan(planDocument) {
  const copy = clone(planDocument);
  delete copy.schemaVersion;
  delete copy.composition;
  delete copy.musicalPlan;
  return copy;
}

function compatibilityShape(plan) {
  return {
    parts: plan.parts.map(part => ({ id: part.id, kind: part.kind, required: part.required })),
    occurrences: plan.occurrences.map(occurrence => ({
      id: occurrence.id,
      startBeat: occurrence.startBeat,
      durationBeats: occurrence.durationBeats,
      requiredPartIds: occurrence.requiredPartIds,
      recurringIdeaIds: occurrence.recurringIdeaIds,
      hasTransition: Boolean(occurrence.transitionIntent.trim())
    })),
    tempoMap: plan.tempoMap,
    meterMap: plan.meterMap,
    motifIds: plan.motifs.map(motif => motif.id),
    lyrics: plan.lyrics,
    referenceUses: plan.referenceUses,
    protectedMaterial: plan.protectedMaterial,
    endingOccurrenceId: plan.ending.occurrenceId
  };
}

function assertPlanCompatible(sourcePlanDocument, targetPlanDocument, references) {
  const sourcePlan = object(sourcePlanDocument?.musicalPlan, 'source Plan musicalPlan');
  const targetPlan = object(targetPlanDocument?.musicalPlan, 'target Plan musicalPlan');
  try {
    validateMusicalPlan(targetPlan, { references, forApproval: true });
  } catch (error) {
    invalid(`The continuation target must be a valid approved Plan: ${error.message}`);
  }
  if (!same(withoutCompositionAndMusicalPlan(sourcePlanDocument), withoutCompositionAndMusicalPlan(targetPlanDocument))) {
    invalid('A continuation may clarify the musical Plan only; other Song Plan content must stay unchanged.');
  }
  if (!same(compatibilityShape(sourcePlan), compatibilityShape(targetPlan))) {
    invalid('The clarified Plan changes occurrence structure, required parts, musical maps, lyrics, source placements, motif membership, or ending identity.');
  }
  if (!same(sourcePlan.ending, { ...targetPlan.ending, intent: sourcePlan.ending.intent })) {
    invalid('The clarified Plan changes the ending occurrence identity or adds unsupported ending fields.');
  }
  const targetById = new Map(targetPlan.occurrences.map(occurrence => [occurrence.id, occurrence]));
  for (const occurrence of sourcePlan.occurrences) {
    if (Boolean(occurrence.transitionIntent.trim()) !== Boolean(targetById.get(occurrence.id).transitionIntent.trim())) {
      invalid(`The clarified Plan changes whether ${occurrence.id} has a transition receipt.`);
    }
  }
  return { sourcePlan, targetPlan, targetById };
}

function assertReferences(sourceReferences, targetReferences, sourceReferenceSetSha256, targetReferenceSetSha256) {
  validHash(sourceReferenceSetSha256, 'source referenceSetSha256');
  validHash(targetReferenceSetSha256, 'target referenceSetSha256');
  if (!Array.isArray(sourceReferences) || !Array.isArray(targetReferences)) invalid('The approved source references must be arrays.');
  if (referenceSetHash(sourceReferences) !== sourceReferenceSetSha256
    || referenceSetHash(targetReferences) !== targetReferenceSetSha256
    || sourceReferenceSetSha256 !== targetReferenceSetSha256
    || !same(canonicalReferences(sourceReferences), canonicalReferences(targetReferences))) {
    invalid('The continuation changes the approved reference snapshots or exact reference-set pins.');
  }
}

function unitMusicalFields(unit) {
  const copy = clone(unit);
  delete copy.runId;
  delete copy.planRevisionId;
  delete copy.planSha256;
  if (copy.transition) delete copy.transition.intent;
  if (copy.ending) delete copy.ending.intent;
  return copy;
}

function scoreMaterial(composition) {
  return {
    durationBeats: composition.durationBeats,
    durationSeconds: composition.durationSeconds,
    voices: composition.voices,
    events: composition.events,
    harmony: composition.harmony,
    motifPlacements: composition.motifPlacements,
    grooveMap: composition.grooveMap,
    transitions: composition.transitions.map(item => ({ fromOccurrenceId: item.fromOccurrenceId, toOccurrenceId: item.toOccurrenceId, eventIds: item.eventIds })),
    endingEventIds: composition.ending.eventIds
  };
}

/**
 * Prepare a new approved-Plan run from an authenticated completed composition.
 * Source musical events stay byte-for-byte intact; only run/Plan envelopes and
 * Plan-bound transition/ending intent receipts are rebound.
 */
export function buildCompositionContinuationSeed({
  sourceRun,
  sourceProposal,
  sourceAppliedPlan = null,
  newRunId,
  planDocument,
  planRevisionId,
  planSha256,
  planReviewId,
  referenceSetSha256: targetReferenceSetSha256,
  references
} = {}) {
  object(sourceRun, 'sourceRun');
  const sourceRunId = id(sourceRun.id, 'sourceRun.id');
  const songId = id(sourceRun.songId, 'sourceRun.songId');
  const sourceReviewId = id(sourceRun.reviewId, 'sourceRun.reviewId');
  const sourceProposalId = id(sourceRun.proposalId, 'sourceRun.proposalId');
  if (sourceRun.status !== 'completed') invalid('Only a completed source composition run can seed a continuation.');

  const state = object(sourceRun.state, 'sourceRun.state');
  const canonicalSourceUnits = sourceRun.continuationCanonicalUnits;
  const sourceUnitNormalization = sourceRun.continuationUnitNormalization;
  const hasSourceUnitNormalization = canonicalSourceUnits !== undefined || sourceUnitNormalization !== undefined;
  if ((canonicalSourceUnits === undefined) !== (sourceUnitNormalization === undefined)) {
    invalid('The legacy source-unit normalization is missing either its canonical units or its proof.');
  }
  if (sourceRun.sqlAttestedScore || hasSourceUnitNormalization) assertSqlAttestedScore(sourceRun);
  const sourceRevisionId = id(state.baseRevisionId, 'sourceRun.state.baseRevisionId');
  const sourcePlanDocument = object(state.planDocument, 'sourceRun.state.planDocument');
  const sourcePlanSha256 = validHash(state.planSha256, 'sourceRun.state.planSha256');
  if (sourcePlanSha256 !== hash(sourcePlanDocument)) invalid('The source run Plan hash does not match its retained Plan document.');
  const sourceReferenceSetSha256 = validHash(state.referenceSetSha256, 'sourceRun.state.referenceSetSha256');
  const sourceReferences = state.references;
  const composition = object(state.composition, 'sourceRun.state.composition');
  const sourceCompositionSha256 = validHash(state.compositionSha256, 'sourceRun.state.compositionSha256');
  if (sourceCompositionSha256 !== hash(composition)) invalid('The source composition hash does not match its retained complete score.');
  try {
    if (composition.schemaVersion !== 3) invalid('The source is not a complete schema-v3 composition.');
    if (composition.sourcePlanRevisionId?.toLowerCase() !== sourceRevisionId
      || composition.sourceIntegrity?.planRevisionId?.toLowerCase() !== sourceRevisionId
      || composition.sourceIntegrity?.canonicalDocumentSha256 !== sourcePlanSha256
      || composition.provenance?.runId?.toLowerCase() !== sourceRunId
      || composition.provenance?.planReviewId?.toLowerCase() !== sourceReviewId
      || composition.provenance?.referenceSetSha256 !== sourceReferenceSetSha256
      || !same(composition.provenance?.approvedPlanDocument, sourcePlanDocument)) {
      invalid('The source composition provenance does not match its completed run and approved Plan.');
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    invalid(`The source composition provenance is invalid: ${error.message}`);
  }

  const seedRunId = id(newRunId, 'newRunId');
  const targetRevisionId = id(planRevisionId, 'planRevisionId');
  const targetReviewId = id(planReviewId, 'planReviewId');
  if (seedRunId === sourceRunId) invalid('A continuation needs a new run identity.');
  object(planDocument, 'planDocument');
  const targetPlanSha256 = validHash(planSha256, 'planSha256');
  if (targetPlanSha256 !== hash(planDocument)) invalid('The target Plan hash does not match its exact document.');
  const referencesForProof = Array.isArray(references) ? references : null;
  if (!referencesForProof) invalid('The target approved references must be an array.');
  assertReferences(sourceReferences, referencesForProof, sourceReferenceSetSha256, targetReferenceSetSha256);
  if (targetReviewId === sourceReviewId
    && (targetRevisionId !== sourceRevisionId || targetPlanSha256 !== sourcePlanSha256 || targetReferenceSetSha256 !== sourceReferenceSetSha256)) {
    invalid('An existing Plan approval can be reused only for the exact same Plan revision and reference set.');
  }

  const proposalProof = assertProposalSource(sourceRun, state, composition, sourceProposal, sourceAppliedPlan);
  const savedSeedProof=validateSavedContinuationSeed(sourceRun);
  if (state.requiresPlanConformance === true && state.planConformance?.status !== 'pass') {
    invalid('A source run that requires Plan conformance must retain its passing approval.');
  }
  if (planDocument.composition != null && !same(planDocument.composition, composition)) {
    invalid('The target Plan carries a different existing composition; continuation source identity is ambiguous.');
  }
  const { sourcePlan, targetPlan, targetById } = assertPlanCompatible(sourcePlanDocument, planDocument, referencesForProof);
  try {
    validateMusicalPlan(sourcePlan, { references: sourceReferences, forApproval: true });
  } catch (error) {
    invalid(`The source run Plan is not a valid approved Plan: ${error.message}`);
  }

  if (!Array.isArray(state.units) || state.units.length !== sourcePlan.occurrences.length) {
    invalid('The source run must retain one complete canonical unit for every source occurrence.');
  }
  const sourceUnits = [];
  const sourceUnitRefs = [];
  const sourceAttemptIds = new Set();
  const normalizationResults = [];
  for (const [index, occurrence] of sourcePlan.occurrences.entries()) {
    const raw = object(state.units[index], `sourceRun.state.units[${index}]`);
    if (raw.occurrenceId !== occurrence.id) invalid('Source units must remain in exact approved occurrence order.');
    let validated;
    try {
      validated = validateCompositionUnitV3(raw, {
        planDocument: sourcePlanDocument,
        planRevisionId: sourceRevisionId,
        planSha256: sourcePlanSha256,
        runId: sourceRunId,
        occurrenceId: occurrence.id
      });
    } catch (error) {
      invalid(`The retained source unit ${occurrence.id} is invalid: ${error.message}`);
    }
    let normalization;
    try {
      normalization = normalizeLegacyMotifOccurrenceIds({ rawUnit: raw, canonicalUnit: validated, occurrenceId: occurrence.id });
    } catch (error) {
      invalid(`The source unit ${occurrence.id} is not in canonical saved form: ${error.message}`);
    }
    if (!hasSourceUnitNormalization && normalization.changed) {
      invalid(`The source unit ${occurrence.id} is not in canonical saved form.`);
    }
    if (hasSourceUnitNormalization && !same(canonicalSourceUnits[index], normalization.unit)) {
      invalid(`The canonical unit sidecar for ${occurrence.id} differs from its narrowly normalized SQL source unit.`);
    }
    normalizationResults.push(normalization);
    const sourceUnit = normalization.unit;
    const attempt = sourceAttemptFor(sourceRun, occurrence.id, index, sourceUnit,savedSeedProof);
    if(attempt.attemptId){
      if (sourceAttemptIds.has(attempt.attemptId)) invalid('Each provider-backed source occurrence must reference its own distinct completed attempt.');
      sourceAttemptIds.add(attempt.attemptId);
    }
    sourceUnits.push(sourceUnit);
    sourceUnitRefs.push({
      occurrenceId: occurrence.id,
      sourceUnitOrigin: attempt.source,
      sourceAttemptId: attempt.attemptId ?? null,
      ...(attempt.attemptId?{sourceAttemptOutputSha256:attempt.outputSha256,sourceAttemptStatus:attempt.status}:{}),
      ...(attempt.recoveryDecisionId?{recoveryDecisionId:attempt.recoveryDecisionId,recoveryProposalSha256:attempt.recoveryProposalSha256,
        recoveryAttachmentSha256:attempt.recoveryAttachmentSha256,providerOutputSha256:attempt.providerOutputSha256,providerEvidenceSha256:attempt.providerEvidenceSha256}:{}),
      ...(attempt.sourceSeedSourceSha256?{sourceSeedSourceSha256:attempt.sourceSeedSourceSha256,sourceRunStateSha256:attempt.sourceRunStateSha256,
        sourceCompositionSha256:attempt.sourceCompositionSha256,sourceScoreAttestationSha256:attempt.sourceScoreAttestationSha256}:{}),
      ...(attempt.sourceUnitSha256?{sourceUnitSha256:attempt.sourceUnitSha256}:{}),
      ...(attempt.semanticRepairAuditSha256?{semanticRepairAuditSha256:attempt.semanticRepairAuditSha256}:{}),
      sourceUnitSha256: hash(sourceUnit)
    });
  }
  const expectedNormalization = buildLegacyMotifOccurrenceNormalizationProof({
    sourceRunId,
    sourceRunStateSha256: hash(state),
    rawUnits: state.units,
    normalizationResults
  });
  if (hasSourceUnitNormalization) {
    if (!expectedNormalization || !same(expectedNormalization, sourceUnitNormalization)) {
      invalid('The legacy source-unit normalization proof does not match the exact raw and canonical source units.');
    }
  } else if (expectedNormalization) {
    invalid('The source unit normalization sidecar is required for this non-canonical legacy source.');
  }
  try {
    validateCompositionUnitMotifHistoryV3({ planDocument: sourcePlanDocument, units: sourceUnits });
  } catch (error) {
    invalid(`The source units do not retain a valid complete motif history: ${error.message}`);
  }
  let assembledSource;
  try {
    assembledSource = assembleCompositionV3({
      planDocument: sourcePlanDocument,
      planRevisionId: sourceRevisionId,
      planSha256: sourcePlanSha256,
      runId: sourceRunId,
      planReviewId: sourceReviewId,
      referenceSetSha256: sourceReferenceSetSha256,
      units: sourceUnits,
      title: composition.title,
      reviewState: composition.reviewState
    });
  } catch (error) {
    invalid(`The source composition cannot be rebuilt from its retained units: ${error.message}`);
  }
  if (!same(assembledSource, composition)) invalid('The retained source units do not assemble to the exact completed score.');
  try {
    validateCompositionSourceLocks(composition, sourcePlan, sourceReferences);
  } catch (error) {
    invalid(`The source score no longer matches its reviewed exact-source locks: ${error.message}`);
  }

  const units = sourceUnits.map(sourceUnit => {
    const targetOccurrence = targetById.get(sourceUnit.occurrenceId);
    const rebound = {
      ...clone(sourceUnit),
      runId: seedRunId,
      planRevisionId: targetRevisionId,
      planSha256: targetPlanSha256
    };
    if (rebound.transition) rebound.transition.intent = targetOccurrence.transitionIntent;
    if (rebound.ending) rebound.ending.intent = targetPlan.ending.intent;
    const normalized = validateCompositionUnitV3(rebound, {
      planDocument,
      planRevisionId: targetRevisionId,
      planSha256: targetPlanSha256,
      runId: seedRunId,
      occurrenceId: sourceUnit.occurrenceId
    });
    if (!same(unitMusicalFields(sourceUnit), unitMusicalFields(normalized))) {
      invalid(`Rebinding ${sourceUnit.occurrenceId} changed authored musical fields beyond the approved Plan-bound intents.`);
    }
    return normalized;
  });
  try {
    validateCompositionUnitMotifHistoryV3({ planDocument, units });
  } catch (error) {
    invalid(`The source motif history is incompatible with the new approved Plan: ${error.message}`);
  }
  let targetComposition;
  try {
    targetComposition = assembleCompositionV3({
      planDocument,
      planRevisionId: targetRevisionId,
      planSha256: targetPlanSha256,
      runId: seedRunId,
      planReviewId: targetReviewId,
      referenceSetSha256: targetReferenceSetSha256,
      units,
      title: composition.title,
      reviewState: 'review_required'
    });
    validateCompositionSourceLocks(targetComposition, targetPlan, referencesForProof);
  } catch (error) {
    invalid(`The seeded score is not valid against the newly approved Plan: ${error.message}`);
  }
  const sourceMusicSha256 = hash(scoreMaterial(composition));
  const targetMusicSha256 = hash(scoreMaterial(targetComposition));
  if (sourceMusicSha256 !== targetMusicSha256) invalid('The continuation changed authored score events, timing, voicings, motif placements, grooves, or boundary event identities.');

  const sourceUnitSha256s = sourceUnits.map(unit => hash(unit));
  const reboundUnitSha256s = units.map(hash);
  for (let index = 0; index < sourceUnitRefs.length; index += 1) {
    sourceUnitRefs[index].reboundUnitSha256 = reboundUnitSha256s[index];
  }
  const palette = object(state.palette, 'sourceRun.state.palette');
  const seedSource = {
    schemaVersion: 1,
    kind: 'completed_composition_continuation',
    sourceRunId,
    sourceRunStateSha256: hash(state),
    sourceSongId: songId,
    sourceReviewId,
    sourceBaseRevisionId: sourceRevisionId,
    sourcePlanSha256,
    sourceReferenceSetSha256,
    sourceCompositionSha256,
    sourceProposalId,
    sourceProposalStatus: proposalProof.status,
    sourceProposalSha256: proposalProof.contentSha256,
    ...(sourceUnitNormalization ? { sourceUnitNormalization: clone(sourceUnitNormalization) } : {}),
    ...(proposalProof.appliedRevisionId ? { sourceAppliedRevisionId: proposalProof.appliedRevisionId } : {}),
    ...(proposalProof.appliedPlanProof ? { sourceAppliedPlanProof: proposalProof.appliedPlanProof } : {}),
    targetRunId: seedRunId,
    targetPlanRevisionId: targetRevisionId,
    targetPlanSha256,
    targetPlanReviewId: targetReviewId,
    targetReferenceSetSha256,
    paletteSha256: hash(palette),
    sourceUnitRefs,
    sourceUnitSetSha256: hash(sourceUnitSha256s),
    reboundUnitSetSha256: hash(reboundUnitSha256s),
    sourceMusicSha256,
    targetMusicSha256,
    transitionIntentRebindings: sourceUnits.flatMap(unit => {
      if (!unit.transition) return [];
      const targetIntent = targetById.get(unit.occurrenceId).transitionIntent;
      return unit.transition.intent === targetIntent ? [] : [{ occurrenceId: unit.occurrenceId, from: unit.transition.intent, to: targetIntent, eventIds: [...unit.transition.eventIds] }];
    }),
    endingIntentRebinding: composition.ending.intent === targetPlan.ending.intent
      ? null
      : { occurrenceId: composition.ending.occurrenceId, from: composition.ending.intent, to: targetPlan.ending.intent, eventIds: [...composition.ending.eventIds] }
  };
  seedSource.seedSourceSha256 = hash(seedSource);
  return { units, palette: clone(palette), seedSource };
}

/**
 * Rebuild and authenticate a persisted continuation seed from its genuine
 * source run/proposal and the exact approved target Plan. This is intended for
 * restart/recovery paths: the stored seed proof and units are checked against
 * the source records, not trusted because their own hashes happen to match.
 */
export function validateCompositionContinuationSeed({
  sourceRun,
  sourceProposal,
  sourceAppliedPlan = null,
  seedSource,
  units,
  palette,
  planDocument,
  references
} = {}) {
  object(seedSource, 'seedSource');
  if (seedSource.schemaVersion !== 1 || seedSource.kind !== 'completed_composition_continuation') {
    invalid('The saved seedSource must identify a supported completed-composition continuation.');
  }
  const proofHash = validHash(seedSource.seedSourceSha256, 'seedSource.seedSourceSha256');
  const proofWithoutHash = clone(seedSource);
  delete proofWithoutHash.seedSourceSha256;
  if (hash(proofWithoutHash) !== proofHash) invalid('The saved continuation seed proof hash is invalid.');

  const recordedStatus = seedSource.sourceProposalStatus;
  assertProposalStatusTransition(recordedStatus, object(sourceProposal, 'sourceProposal'));
  const recordedAppliedRevisionId = seedSource.sourceAppliedRevisionId ?? null;
  if (recordedStatus === 'applied') {
    if (!recordedAppliedRevisionId
      || id(recordedAppliedRevisionId, 'seedSource.sourceAppliedRevisionId') !== id(sourceProposal.appliedRevisionId, 'sourceProposal.appliedRevisionId')) {
      invalid('The saved continuation proof does not match its applied source proposal revision.');
    }
  } else if (recordedAppliedRevisionId != null || seedSource.sourceAppliedPlanProof != null) {
    invalid('A source proposal that was not applied when seeded cannot carry an applied revision proof.');
  }

  const rebuilt = buildCompositionContinuationSeed({
    sourceRun,
    sourceProposal,
    sourceAppliedPlan,
    newRunId: seedSource.targetRunId,
    planDocument,
    planRevisionId: seedSource.targetPlanRevisionId,
    planSha256: seedSource.targetPlanSha256,
    planReviewId: seedSource.targetPlanReviewId,
    referenceSetSha256: seedSource.targetReferenceSetSha256,
    references
  });

  // Proposal state may legitimately advance after the seed was created. Keep
  // the creation-time audit fields while independently authenticating current
  // immutable proposal content and validating the allowed status transition.
  const currentAppliedPlanProof = rebuilt.seedSource.sourceAppliedPlanProof ?? null;
  rebuilt.seedSource.sourceProposalStatus = recordedStatus;
  delete rebuilt.seedSource.sourceAppliedRevisionId;
  delete rebuilt.seedSource.sourceAppliedPlanProof;
  if (recordedAppliedRevisionId != null) {
    rebuilt.seedSource.sourceAppliedRevisionId = id(recordedAppliedRevisionId, 'seedSource.sourceAppliedRevisionId');
  }
  if (seedSource.sourceAppliedPlanProof != null) {
    if (sourceAppliedPlan == null || !same(currentAppliedPlanProof, seedSource.sourceAppliedPlanProof)) {
      invalid('The saved applied source Plan proof could not be rebuilt from its actual revision receipt.');
    }
    rebuilt.seedSource.sourceAppliedPlanProof = clone(seedSource.sourceAppliedPlanProof);
  }
  rebuilt.seedSource.seedSourceSha256 = hash(Object.fromEntries(
    Object.entries(rebuilt.seedSource).filter(([key]) => key !== 'seedSourceSha256')
  ));

  if (!same(rebuilt.seedSource, seedSource)) invalid('The saved continuation proof does not match the recomputed source and target evidence.');
  if (!Array.isArray(units) || !same(rebuilt.units, units)) invalid('The saved continuation units do not match the authenticated source units and approved target Plan.');
  if (!same(rebuilt.palette, palette)) invalid('The saved continuation palette does not match the authenticated source palette.');
  return rebuilt;
}
