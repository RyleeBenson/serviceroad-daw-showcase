import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import {
  assembleCompositionV3,
  validateCompositionUnitMotifHistoryV3,
  validateCompositionUnitV3
} from './composition-v3.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';
import { referenceSetHash, validateMusicalPlan } from './musical-plan.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256=/^[a-f0-9]{64}$/;
const clone=value=>structuredClone(value);
const hash=value=>sha256Hex(stableJson(value));
const same=(left,right)=>stableJson(left)===stableJson(right);

function invalid(message){throw new HttpError(409,'composition_held_draft_source_invalid',message);}
function object(value,label){if(!value||typeof value!=='object'||Array.isArray(value))invalid(`${label} must be a saved object.`);return value;}
function id(value,label){if(typeof value!=='string'||!UUID.test(value))invalid(`${label} must be a saved UUID.`);return value.toLowerCase();}
function digest(value,label){if(typeof value!=='string'||!SHA256.test(value))invalid(`${label} must be a lowercase SHA-256 digest.`);return value;}
function canonicalReferences(references){
  if(!Array.isArray(references))invalid('The held draft references must be an array.');
  return references.map((reference,index)=>{
    object(reference,`references[${index}]`);
    const copy=clone(reference);delete copy.createdAt;
    id(copy.id,`references[${index}].id`);digest(copy.contentHash,`references[${index}].contentHash`);
    return copy;
  }).sort((a,b)=>a.id.toLowerCase().localeCompare(b.id.toLowerCase()));
}
function scoreMaterial(composition){
  return {durationBeats:composition.durationBeats,durationSeconds:composition.durationSeconds,voices:composition.voices,events:composition.events,
    harmony:composition.harmony,motifPlacements:composition.motifPlacements,grooveMap:composition.grooveMap,
    transitions:composition.transitions.map(item=>({fromOccurrenceId:item.fromOccurrenceId,toOccurrenceId:item.toOccurrenceId,eventIds:item.eventIds})),
    endingEventIds:composition.ending.eventIds};
}
function withoutCompositionAndMusicalPlan(document){const copy=clone(document);delete copy.schemaVersion;delete copy.composition;delete copy.musicalPlan;return copy;}
function compatibilityShape(plan){
  return {parts:plan.parts.map(part=>({id:part.id,kind:part.kind,required:part.required})),
    occurrences:plan.occurrences.map(occurrence=>({id:occurrence.id,startBeat:occurrence.startBeat,durationBeats:occurrence.durationBeats,
      requiredPartIds:occurrence.requiredPartIds,recurringIdeaIds:occurrence.recurringIdeaIds,hasTransition:Boolean(occurrence.transitionIntent.trim())})),
    tempoMap:plan.tempoMap,meterMap:plan.meterMap,motifIds:(plan.motifs||[]).map(motif=>motif.id),lyrics:plan.lyrics,
    referenceUses:plan.referenceUses,protectedMaterial:plan.protectedMaterial,endingOccurrenceId:plan.ending.occurrenceId};
}
function assertCompatible(sourceDocument,targetDocument,references){
  const source=object(sourceDocument?.musicalPlan,'source Plan musicalPlan'),target=object(targetDocument?.musicalPlan,'target Plan musicalPlan');
  try{validateMusicalPlan(target,{references,forApproval:true});}
  catch(error){invalid(`The target must be a currently approved complete Plan: ${error.message}`);}
  if(!same(withoutCompositionAndMusicalPlan(sourceDocument),withoutCompositionAndMusicalPlan(targetDocument)))
    invalid('A held draft can continue only into a Plan revision that changes musical decisions, not other Song content.');
  if(!same(compatibilityShape(source),compatibilityShape(target)))
    invalid('The new Plan changes the held draft’s form, required parts, maps, lyrics, exact source placements, motif membership, or ending identity.');
  if(!same(source.ending,{...target.ending,intent:source.ending.intent}))invalid('The new Plan changes the ending identity or adds unsupported ending fields.');
  const targetById=new Map(target.occurrences.map(item=>[item.id,item]));
  for(const occurrence of source.occurrences){
    if(Boolean(occurrence.transitionIntent.trim())!==Boolean(targetById.get(occurrence.id)?.transitionIntent.trim()))
      invalid(`The new Plan changes whether ${occurrence.id} has a boundary transition.`);
  }
  return {source,target,targetById};
}

/**
 * Build a repository-only attestation after SQL has authenticated the source
 * review, negative conformance receipt, provider history, corrections, units,
 * and exact score. The caller must create this only after those checks succeed.
 */
export function buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256}={}){
  object(sourceRun,'sourceRun');const state=object(sourceRun.state,'sourceRun.state');
  const report=object(state.planConformance,'sourceRun.state.planConformance');
  const correctionLineage=assertSqlCorrectionLineage(sourceRun,state);
  const sourceUnits=sourceRun.continuationCanonicalUnits??state.units;
  const normalization=sourceRun.continuationUnitNormalization??null;
  const core={schemaVersion:1,sourceRunId:id(sourceRun.id,'sourceRun.id'),sourceRunStatus:sourceRun.status,
    sourceReviewId:id(sourceRun.reviewId,'sourceRun.reviewId'),sourceRunStateSha256:hash(state),sourceCompositionSha256:digest(state.compositionSha256,'source composition hash'),
    sourceUnitsSha256:hash(state.units),sourceCanonicalUnitsSha256:hash(sourceUnits),...(normalization?{sourceUnitNormalizationSha256:digest(normalization.proofSha256,'unit normalization proof hash')}:{}),
    sourcePlanSha256:digest(state.planSha256,'source Plan hash'),
    sourceReferenceSetSha256:digest(state.referenceSetSha256,'source reference-set hash'),
    sourceConformanceReportSha256:hash(report),unitOriginProofSha256:digest(unitOriginProofSha256,'unit-origin proof hash'),
    ...(correctionLineage?{sourceReviewedCompositionSha256:correctionLineage.sourceReviewedCompositionSha256,
      sourceCorrectionLineageSha256:correctionLineage.proofSha256}:{})};
  return {...core,attestationSha256:hash(core)};
}

/** A stale assessment is evidence only for its original score, never the corrected score. */
function assertSqlCorrectionLineage(sourceRun,state){
  const proof=sourceRun.sqlAttestedHeldCorrectionLineage,report=state.planConformance;
  if(report?.compositionSha256===state.compositionSha256){
    if(proof!==undefined)invalid('An unchanged reviewed score cannot claim a stale-review correction lineage.');
    return null;
  }
  object(proof,'SQL-authenticated held correction lineage');
  const {proofSha256,...core}=proof;
  const decisions=state.unitRecoveryDecisions??[],attachments=state.unitRecoveryAttachments??[];
  if(proof.schemaVersion!==1||proof.kind!=='held_manual_correction_lineage'||proofSha256!==hash(core)
    ||state.seedSource?.kind!=='held_complete_draft_continuation'||report?.status!=='review_required'
    ||report.planSha256!==state.planSha256||proof.sourceRunId!==id(sourceRun.id,'sourceRun.id')
    ||proof.sourceRunStateSha256!==hash(state)||proof.sourceSeedSourceSha256!==hash(state.seedSource)
    ||proof.sourceCompositionSha256!==state.compositionSha256||proof.sourceUnitsSha256!==hash(state.units)
    ||proof.sourceReviewedCompositionSha256!==report.compositionSha256||proof.sourceConformanceReportSha256!==hash(report)
    ||proof.sourceCorrectionDecisionsSha256!==hash(decisions)||proof.sourceCorrectionAttachmentsSha256!==hash(attachments)
    ||!Array.isArray(decisions)||!Array.isArray(attachments)||!attachments.length
    ||decisions.some(decision=>decision?.status==='pending'||decision?.source?.mode!=='continuation_source')
    ||(state.semanticRepairs??[]).length||(state.semanticRepairIntents??[]).length||(state.semanticRepairFailures??[]).length)
    invalid('The stale negative review is not bound to this exact SQL-authenticated manual correction chain.');
  for(const field of ['sourceReviewedCompositionSha256','sourceReviewedUnitsSha256','sourceReviewFrameSha256',
    'sourceCorrectionHistorySha256','sourceAssessmentFramesSha256','sourceCitationRecoveryHistorySha256'])digest(proof[field],`correction lineage ${field}`);
  return proof;
}

function assertSqlAttestation(sourceRun,state,sourceCompositionSha256){
  const attestation=object(sourceRun.sqlAttestedHeldDraft,'SQL-authenticated held-draft source proof');
  const correctionLineage=assertSqlCorrectionLineage(sourceRun,state);
  const {attestationSha256,...core}=attestation;
  const rawScore=sourceRun.sqlAttestedScore,canonicalUnits=sourceRun.continuationCanonicalUnits??state.units;
  if(!rawScore||rawScore.schemaVersion!==1||rawScore.sourceRunStateSha256!==hash(state)||rawScore.compositionSha256!==sourceCompositionSha256
    ||rawScore.unitsSha256!==hash(state.units)||rawScore.planSha256!==state.planSha256||rawScore.referenceSetSha256!==state.referenceSetSha256
    ||rawScore.canonicalUnitsSha256!==undefined&&rawScore.canonicalUnitsSha256!==hash(canonicalUnits)
    ||rawScore.unitNormalizationSha256!==(sourceRun.continuationUnitNormalization?.proofSha256??undefined)){
    invalid('The held draft score is missing its raw-state and canonical-unit SQL attestation.');
  }
  if(attestation.schemaVersion!==1||attestationSha256!==hash(core)||attestation.sourceRunId?.toLowerCase()!==sourceRun.id?.toLowerCase()
    ||attestation.sourceRunStatus!=='review_required'||sourceRun.status!=='review_required'||sourceRun.proposalId!=null
    ||attestation.sourceReviewId?.toLowerCase()!==sourceRun.reviewId?.toLowerCase()
    ||attestation.sourceRunStateSha256!==hash(state)||attestation.sourceCompositionSha256!==sourceCompositionSha256
    ||attestation.sourceUnitsSha256!==hash(state.units)||attestation.sourceCanonicalUnitsSha256!==hash(canonicalUnits)
    ||attestation.sourceUnitNormalizationSha256!==(sourceRun.continuationUnitNormalization?.proofSha256??undefined)||attestation.sourcePlanSha256!==state.planSha256
    ||attestation.sourceReferenceSetSha256!==state.referenceSetSha256
    ||attestation.sourceConformanceReportSha256!==hash(state.planConformance)
    ||attestation.sourceReviewedCompositionSha256!==(correctionLineage?.sourceReviewedCompositionSha256??undefined)
    ||attestation.sourceCorrectionLineageSha256!==(correctionLineage?.proofSha256??undefined)){
    invalid('The held draft is not the exact SQL-authenticated complete negative-review snapshot.');
  }
  return attestation;
}

function validateHeldSource(sourceRun,expectedStateSha256,expectedCompositionSha256){
  object(sourceRun,'sourceRun');const state=object(sourceRun.state,'sourceRun.state');
  const runId=id(sourceRun.id,'sourceRun.id'),songId=id(sourceRun.songId,'sourceRun.songId'),reviewId=id(sourceRun.reviewId,'sourceRun.reviewId');
  if(sourceRun.status!=='review_required'||sourceRun.proposalId!=null)invalid('Only a complete held draft without a published proposal can be continued in this mode.');
  if(hash(state)!==digest(expectedStateSha256,'sourceStateSha256'))invalid('The held draft run state changed. Reload the exact saved draft before continuing it.');
  const planDocument=object(state.planDocument,'sourceRun.state.planDocument'),planSha256=digest(state.planSha256,'sourceRun.state.planSha256');
  if(hash(planDocument)!==planSha256)invalid('The held draft’s saved Plan hash does not match its Plan document.');
  const references=state.references;
  if(!Array.isArray(references)||referenceSetHash(references)!==state.referenceSetSha256)invalid('The held draft’s saved references do not match their reference-set hash.');
  const composition=object(state.composition,'sourceRun.state.composition'),compositionSha256=digest(state.compositionSha256,'sourceCompositionSha256');
  if(compositionSha256!==digest(expectedCompositionSha256,'sourceCompositionSha256')||hash(composition)!==compositionSha256)
    invalid('The held draft score changed. Reload the exact saved score before continuing it.');
  if(state.requiresPlanConformance!==true)invalid('This source run does not require the saved full-score Plan review.');
  const report=object(state.planConformance,'sourceRun.state.planConformance');
  if(report.status!=='review_required'||report.planSha256!==planSha256
    ||!report.providerAttemptId||!Array.isArray(report.requirements)||!report.assessment||report.assessment.status!=='review_required')
    invalid('The source does not retain an authentic negative full-score review for its saved Plan and reviewed composition.');
  const decisions=state.unitRecoveryDecisions??[],attachments=state.unitRecoveryAttachments??[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments)||decisions.some(item=>item?.status==='pending'))
    invalid('Resolve pending section corrections before continuing a held draft.');
  const attached=new Set(attachments.map(item=>item?.decisionId));
  if(decisions.some(item=>item?.status==='kept'&&!attached.has(item.id))
    ||attachments.some(item=>!decisions.some(decision=>decision?.id===item?.decisionId&&decision.status==='kept')))
    invalid('Every kept section correction must already be attached to the held draft.');
  const plan=planDocument.musicalPlan;
  const sourceUnits=sourceRun.continuationCanonicalUnits??state.units;
  if((sourceRun.continuationCanonicalUnits===undefined)!==(sourceRun.continuationUnitNormalization===undefined))
    invalid('The held source legacy-normalization sidecar is incomplete.');
  if(!Array.isArray(plan?.occurrences)||!Array.isArray(sourceUnits)||sourceUnits.length!==plan.occurrences.length)
    invalid('The held draft must contain one complete canonical section for every approved occurrence.');
  const savedCompositionRunId=id(composition.provenance?.runId,'composition.provenance.runId');
  const savedCompositionReviewId=id(composition.provenance?.planReviewId,'composition.provenance.planReviewId');
  const savedCompositionRevisionId=id(composition.sourcePlanRevisionId,'composition.sourcePlanRevisionId');
  const savedIntegrityRevisionId=id(composition.sourceIntegrity?.planRevisionId,'composition.sourceIntegrity.planRevisionId');
  if(composition.schemaVersion!==3||savedCompositionRevisionId!==id(state.baseRevisionId,'sourceRun.state.baseRevisionId')
    ||savedIntegrityRevisionId!==savedCompositionRevisionId||composition.sourceIntegrity?.canonicalDocumentSha256!==planSha256
    ||savedCompositionRunId!==runId||savedCompositionReviewId!==reviewId
    ||composition.provenance?.referenceSetSha256!==state.referenceSetSha256
    ||!same(composition.provenance?.approvedPlanDocument,planDocument))invalid('The saved full score provenance does not match its exact source run, Plan approval, and references.');
  try{
    validateMusicalPlan(plan,{references,forApproval:true});
    for(const [index,occurrence] of plan.occurrences.entries()){
      const raw=object(sourceUnits[index],`sourceRun.state.units[${index}]`);
      if(raw.occurrenceId!==occurrence.id)invalid('Held draft units must follow the exact approved occurrence order.');
      const canonical=validateCompositionUnitV3(raw,{planDocument,planRevisionId:composition.sourcePlanRevisionId,planSha256,
        runId:composition.provenance.runId,occurrenceId:occurrence.id});
      if(!same(canonical,raw))invalid(`The held section ${occurrence.id} is not in canonical saved form.`);
    }
    validateCompositionUnitMotifHistoryV3({planDocument,units:sourceUnits});
    const rebuilt=assembleCompositionV3({planDocument,planRevisionId:composition.sourcePlanRevisionId,planSha256,
      runId:composition.provenance.runId,planReviewId:composition.provenance.planReviewId,
      referenceSetSha256:state.referenceSetSha256,units:sourceUnits,title:composition.title,reviewState:composition.reviewState});
    if(!same(rebuilt,composition))invalid('The complete held units do not rebuild the exact saved composition.');
    validateCompositionSourceLocks(composition,plan,references);
  }catch(error){if(error instanceof HttpError)throw error;invalid(`The held score failed complete structural and source-lock validation: ${error.message}`);}
  const attestation=assertSqlAttestation(sourceRun,state,compositionSha256);
  return {runId,songId,reviewId,state,sourceUnits,planDocument,planSha256,references,composition,compositionSha256,attestation};
}

/** Seed a distinct run from an exact, complete held score after a new Plan is approved. */
export function buildHeldCompositionDraftSeed({sourceRun,sourceStateSha256,sourceCompositionSha256,newRunId,planDocument,planRevisionId,planSha256,
  planReviewId,referenceSetSha256:targetReferenceSetSha256,references}={}){
  const source=validateHeldSource(sourceRun,sourceStateSha256,sourceCompositionSha256);
  const targetRunId=id(newRunId,'newRunId'),targetRevisionId=id(planRevisionId,'planRevisionId'),targetReviewId=id(planReviewId,'planReviewId');
  if(targetRunId===source.runId)invalid('A held draft continuation needs a distinct new run identity.');
  object(planDocument,'target planDocument');const targetPlanSha256=digest(planSha256,'target planSha256');
  if(hash(planDocument)!==targetPlanSha256)invalid('The target Plan hash does not match its exact reviewed document.');
  digest(targetReferenceSetSha256,'target referenceSetSha256');
  if(referenceSetHash(references)!==targetReferenceSetSha256||referenceSetHash(source.references)!==source.state.referenceSetSha256
    ||targetReferenceSetSha256!==source.state.referenceSetSha256||!same(canonicalReferences(references),canonicalReferences(source.references)))
    invalid('The new approved Plan changes the exact source reference identities or snapshots.');
  if(!same(withoutCompositionAndMusicalPlan(source.planDocument),withoutCompositionAndMusicalPlan(planDocument)))
    invalid('A held draft can continue only into a revision with the same non-musical Song content.');
  const {source:sourcePlan,target:targetPlan,targetById}=assertCompatible(source.planDocument,planDocument,references);
  try{validateMusicalPlan(sourcePlan,{references:source.references,forApproval:true});}
  catch(error){invalid(`The original held draft Plan cannot be reconstructed: ${error.message}`);}
  if(targetReviewId===source.reviewId&&(targetRevisionId!==id(source.state.baseRevisionId,'sourceRun.state.baseRevisionId')||targetPlanSha256!==source.planSha256
    ||targetReferenceSetSha256!==source.state.referenceSetSha256))invalid('The source Plan approval can be reused only for its exact unchanged revision.');

  const units=source.sourceUnits.map(sourceUnit=>{
    const occurrence=targetById.get(sourceUnit.occurrenceId);
    const rebound={...clone(sourceUnit),runId:targetRunId,planRevisionId:targetRevisionId,planSha256:targetPlanSha256};
    if(rebound.transition)rebound.transition.intent=occurrence.transitionIntent;
    if(rebound.ending)rebound.ending.intent=targetPlan.ending.intent;
    let normalized;
    try{normalized=validateCompositionUnitV3(rebound,{planDocument,planRevisionId:targetRevisionId,planSha256:targetPlanSha256,
      runId:targetRunId,occurrenceId:sourceUnit.occurrenceId});}
    catch(error){invalid(`The held section ${sourceUnit.occurrenceId} is not valid against the newly approved Plan: ${error.message}`);}
    const sourceFields=clone(sourceUnit),targetFields=clone(normalized);
    for(const value of [sourceFields,targetFields]){delete value.runId;delete value.planRevisionId;delete value.planSha256;if(value.transition)delete value.transition.intent;if(value.ending)delete value.ending.intent;}
    if(!same(sourceFields,targetFields))invalid(`Rebinding ${sourceUnit.occurrenceId} changed held musical material beyond approved Plan-bound prose.`);
    return normalized;
  });
  try{validateCompositionUnitMotifHistoryV3({planDocument,units});}
  catch(error){invalid(`The held draft motif history is incompatible with the newly approved Plan: ${error.message}`);}
  let composition;
  try{
    composition=assembleCompositionV3({planDocument,planRevisionId:targetRevisionId,planSha256:targetPlanSha256,runId:targetRunId,
      planReviewId:targetReviewId,referenceSetSha256:targetReferenceSetSha256,units,title:source.composition.title,reviewState:'review_required'});
    validateCompositionSourceLocks(composition,targetPlan,references);
  }catch(error){invalid(`The held score is not valid against the newly approved Plan: ${error.message}`);}
  const sourceMusicSha256=hash(scoreMaterial(source.composition)),targetMusicSha256=hash(scoreMaterial(composition));
  if(sourceMusicSha256!==targetMusicSha256)invalid('The held continuation changed authored notes, events, timing, motifs, grooves, or boundary event identities.');
  const sourceUnitRefs=source.sourceUnits.map((unit,index)=>({occurrenceId:unit.occurrenceId,sourceUnitOrigin:'held_complete_draft',sourceAttemptId:null,
    sourceUnitSha256:hash(unit),reboundUnitSha256:hash(units[index])}));
  const palette=object(source.state.palette,'sourceRun.state.palette');
  const seedSource={schemaVersion:1,kind:'held_complete_draft_continuation',sourceRunId:source.runId,sourceRunStateSha256:hash(source.state),
    sourceSongId:source.songId,sourceReviewId:source.reviewId,sourceBaseRevisionId:id(source.state.baseRevisionId,'source base revision'),
    sourcePlanSha256:source.planSha256,sourceReferenceSetSha256:source.state.referenceSetSha256,sourceCompositionSha256:source.compositionSha256,
    sourceConformanceReportSha256:hash(source.state.planConformance),sourceSqlAttestationSha256:source.attestation.attestationSha256,
    ...(source.attestation.sourceCorrectionLineageSha256?{
      sourceReviewedCompositionSha256:source.attestation.sourceReviewedCompositionSha256,
      sourceCorrectionLineageSha256:source.attestation.sourceCorrectionLineageSha256}:{}),
    sourceUnitOriginProofSha256:source.attestation.unitOriginProofSha256,targetRunId,targetPlanRevisionId:targetRevisionId,targetPlanSha256,
    targetPlanReviewId:targetReviewId,targetReferenceSetSha256,paletteSha256:hash(palette),sourceUnitRefs,sourceMusicSha256,targetMusicSha256,
    transitionIntentRebindings:source.state.units.flatMap(unit=>unit.transition&&unit.transition.intent!==targetById.get(unit.occurrenceId).transitionIntent
      ?[{occurrenceId:unit.occurrenceId,from:unit.transition.intent,to:targetById.get(unit.occurrenceId).transitionIntent,eventIds:[...unit.transition.eventIds]}]:[]),
    endingIntentRebinding:source.composition.ending.intent===targetPlan.ending.intent?null:{occurrenceId:composition.ending.occurrenceId,
      from:source.composition.ending.intent,to:targetPlan.ending.intent,eventIds:[...composition.ending.eventIds]}};
  seedSource.seedSourceSha256=hash(seedSource);
  return {units,palette:clone(palette),composition,compositionSha256:hash(composition),seedSource};
}

/** Rebuild a saved held-draft seed from its SQL-authenticated original source. */
export function validateHeldCompositionDraftSeed({sourceRun,seedSource,units,palette,composition,compositionSha256,planDocument,references}={}){
  object(seedSource,'seedSource');
  if(seedSource.schemaVersion!==1||seedSource.kind!=='held_complete_draft_continuation')invalid('The saved seed is not a held-complete-draft continuation.');
  const {seedSourceSha256,...proof}=seedSource;
  if(digest(seedSourceSha256,'seedSource.seedSourceSha256')!==hash(proof))invalid('The held-draft seed proof hash is invalid.');
  const rebuilt=buildHeldCompositionDraftSeed({sourceRun,sourceStateSha256:seedSource.sourceRunStateSha256,
    sourceCompositionSha256:seedSource.sourceCompositionSha256,newRunId:seedSource.targetRunId,planDocument,
    planRevisionId:seedSource.targetPlanRevisionId,planSha256:seedSource.targetPlanSha256,planReviewId:seedSource.targetPlanReviewId,
    referenceSetSha256:seedSource.targetReferenceSetSha256,references});
  if(!same(rebuilt.seedSource,seedSource)||!same(rebuilt.units,units)||!same(rebuilt.palette,palette)
    ||!same(rebuilt.composition,composition)||rebuilt.compositionSha256!==compositionSha256)
    invalid('The saved held-draft seed differs from its authenticated source and exact newly approved Plan.');
  return rebuilt;
}
