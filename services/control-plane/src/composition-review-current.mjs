import {validateCompositionCitationRepairRecovery,validateCompositionCitationRecoveryDecisionHistory} from './composition-citation-repair-recovery.mjs';
import {HttpError,requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {assembleCompositionV3,validateCompositionUnitMotifHistoryV3,validateCompositionV3} from './composition-v3.mjs';
import {validateCompositionSourceLocks} from './composition-source-locks.mjs';
import {planContentHash,referenceSetHash,validateMusicalPlan} from './musical-plan.mjs';

const SHA256=/^[a-f0-9]{64}$/;
const VALID_SOURCE_STATUSES=new Set(['review_required','cancelled']);
const NORMAL_STAGE_PREFIX='plan_conformance:';
const V5_STAGE_PREFIX='plan_conformance_review_v5:';

function invalid(code,message){throw new HttpError(409,code,message);}
const hash=value=>sha256Hex(stableJson(value));
const uuidIdentity=(value,label)=>{
  try{return requireUuid(value,label);}
  catch{invalid('composition_current_review_invalid',`The saved ${label} is not a valid UUID.`);}
};
const sameUuid=(left,right,label)=>uuidIdentity(left,label)===uuidIdentity(right,label);
const assertSha=(value,label)=>{if(!SHA256.test(value||''))invalid('composition_current_review_invalid',`The saved ${label} is not a SHA-256 digest.`);return value;};

export function compositionCurrentReviewStage(scoreSha256){
  assertSha(scoreSha256,'composition score');
  return `${V5_STAGE_PREFIX}${scoreSha256}`;
}

const decisionFields=[
  'schemaVersion','mode','decisionId','selectedAt','reason','sourceStateSha256','runId','reviewId','baseRevisionId',
  'planSha256','referenceSetSha256','sourceCompositionSha256','unitSha256s','paletteSha256','stage','auditSha256'
];
const factualSourceFields=['sourceAssessmentAttemptId','sourceCitationRepairAttemptId','sourceReportSha256','sourceCitationDecisionId'];

function validateFactualReviewSource(source,report,{compositionSha256,planSha256}={}){
  if(!source||typeof source!=='object'||Array.isArray(source)
    ||Object.keys(source).length!==factualSourceFields.length||Object.keys(source).some(key=>!factualSourceFields.includes(key)))
    invalid('composition_factual_review_unavailable','Select the exact original assessment, completed citation repair, report hash, and citation decision.');
  for(const key of ['sourceAssessmentAttemptId','sourceCitationRepairAttemptId','sourceCitationDecisionId'])uuidIdentity(source[key],key);
  assertSha(source.sourceReportSha256,'factual review source report');
  if(!report||report.contractVersion!==1||report.status!=='review_required'||report.assessment?.status!=='review_required'
    ||report.compositionSha256!==compositionSha256||report.planSha256!==planSha256
    ||report.citationRepair?.citationRepairPromptVersion!==2
    ||report.providerAttemptId!==source.sourceAssessmentAttemptId||report.citationRepairAttemptId!==source.sourceCitationRepairAttemptId
    ||hash(report)!==source.sourceReportSha256)
    invalid('composition_factual_review_unavailable','The factual review must preserve its exact original negative V2 citation report.');
  return source;
}

function decisionCore(decision){
  const core={...decision};
  delete core.auditSha256;
  return core;
}

function decisionIdentityCore(decision){
  const core=decisionCore(decision);
  delete core.decisionId;
  return core;
}

function validateSelectionDecision(decision){
  const factual=decision&&Object.hasOwn(decision,'factualReviewSource');
  const fields=factual?[...decisionFields,'factualReviewSource','sourcePlanConformance']:decisionFields;
  if(!decision||typeof decision!=='object'||Array.isArray(decision)
    ||Object.keys(decision).length!==fields.length||Object.keys(decision).some(key=>!fields.includes(key))
    ||decision.schemaVersion!==1||decision.mode!=='review_current'
    ||typeof decision.selectedAt!=='string'||!Number.isFinite(Date.parse(decision.selectedAt))
    ||new Date(decision.selectedAt).toISOString()!==decision.selectedAt
    ||typeof decision.reason!=='string'||!decision.reason.trim()||decision.reason.length>2000
    ||!Array.isArray(decision.unitSha256s)||!decision.unitSha256s.length
    ||decision.unitSha256s.some(value=>!SHA256.test(value||''))){
    invalid('composition_current_review_history_invalid','A saved review-current selection is malformed.');
  }
  uuidIdentity(decision.decisionId,'review-current decision ID');
  uuidIdentity(decision.runId,'review-current run ID');
  uuidIdentity(decision.reviewId,'review-current Plan review ID');
  uuidIdentity(decision.baseRevisionId,'review-current base revision ID');
  assertSha(decision.sourceStateSha256,'review-current source state');
  assertSha(decision.planSha256,'review-current Plan');
  assertSha(decision.referenceSetSha256,'review-current reference set');
  assertSha(decision.sourceCompositionSha256,'review-current source composition');
  assertSha(decision.paletteSha256,'review-current palette');
  if(factual)validateFactualReviewSource(decision.factualReviewSource,decision.sourcePlanConformance,{
    compositionSha256:decision.sourceCompositionSha256,planSha256:decision.planSha256});
  if(decision.decisionId!==stableUuid(stableJson(decisionIdentityCore(decision)))
    ||decision.stage!==compositionCurrentReviewStage(decision.sourceCompositionSha256)
    ||decision.auditSha256!==hash(decisionCore(decision))){
    invalid('composition_current_review_history_invalid','A saved review-current selection failed its stage or immutable audit hash.');
  }
  return decision;
}

/** Routing only; the active selection and its SQL source receipts still require authentication. */
export function isCompositionFactualReviewSelection(runOrDecision){
  const decision=runOrDecision?.state?runOrDecision.state.reviewCurrentMode:runOrDecision;
  try{return !!validateSelectionDecision(decision).factualReviewSource;}catch{return false;}
}

export function compositionCurrentReviewPromptEncodingVersion(runOrDecision){
  return isCompositionFactualReviewSelection(runOrDecision)?6:5;
}

function validateDecisionHistory(state){
  const decisions=state?.reviewCurrentDecisions??[];
  if(!Array.isArray(decisions))invalid('composition_current_review_history_invalid','Saved review-current decision history must be an array.');
  const ids=new Set();
  for(const decision of decisions){
    validateSelectionDecision(decision);
    const id=uuidIdentity(decision.decisionId,'review-current decision ID');
    if(ids.has(id))invalid('composition_current_review_history_invalid','A review-current selection is recorded more than once.');
    ids.add(id);
    if(decision.factualReviewSource&&decisions.filter(item=>item?.sourceCompositionSha256===decision.sourceCompositionSha256).length!==1)
      invalid('composition_current_review_history_invalid','A factual review may use only one previously unused current-score review stage.');
  }
  return decisions;
}

export function validateCompositionCurrentReviewDecisionHistory({run}={}){
  return structuredClone(validateDecisionHistory(run?.state));
}

/** Pure advisory eligibility. The locked claim authenticates the complete held chain and SQL receipts. */
export function compositionFactualReviewCandidate(run){
  try{
    const state=run?.state;
    if(run?.status!=='review_required'||run.proposalId!=null||state?.seedSource?.kind!=='held_complete_draft_continuation'
      ||state.reviewCurrentMode!=null||state.requiresPlanConformance!==true)return null;
    const history=validateDecisionHistory(state),pins=buildCurrentMusicalPins(run);
    assertNoUnattachedCorrections(state);
    const stage=compositionCurrentReviewStage(pins.sourceCompositionSha256);
    if(history.some(item=>item.sourceCompositionSha256===pins.sourceCompositionSha256)
      ||!Array.isArray(state.attempts)||state.attempts.some(attempt=>[
        stage,`plan_conformance_review_v5_citation_repair:${pins.sourceCompositionSha256}`,
        `plan_conformance_review_v5_citation_repair_v2:${pins.sourceCompositionSha256}`
      ].includes(attempt.stage)))return null;
    const {decision,sourceAttempt,sourcePayload,attempt}=validateCompositionCitationRepairRecovery({run});
    if(decision.compositionSha256!==pins.sourceCompositionSha256
      ||sourceAttempt.stage!==`${NORMAL_STAGE_PREFIX}${pins.sourceCompositionSha256}`
      ||sourcePayload.output.status!=='review_required'||attempt?.status!=='completed'
      ||attempt.evidenceDurablyReconciled!==true||attempt.validationFailed===true)return null;
    const source={sourceAssessmentAttemptId:decision.sourceAttemptId,sourceCitationRepairAttemptId:decision.recoveryAttemptId,
      sourceReportSha256:hash(state.planConformance),sourceCitationDecisionId:decision.id};
    validateFactualReviewSource(source,state.planConformance,{compositionSha256:pins.sourceCompositionSha256,planSha256:pins.planSha256});
    return source;
  }catch{return null;}
}

export function assertNoUnattachedCorrections(state){
  const decisions=state.unitRecoveryDecisions??[];
  const attachments=state.unitRecoveryAttachments??[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments))
    invalid('composition_current_review_corrections_pending','Saved section correction history is malformed.');
  if(decisions.some(item=>item?.status==='pending'))
    invalid('composition_current_review_corrections_pending','Keep or dismiss pending section corrections before reviewing the saved arrangement.');
  const decisionIds=new Set();
  for(const decision of decisions){
    if(!decision||typeof decision.id!=='string'||decisionIds.has(decision.id)
      ||!['pending','kept','dismissed'].includes(decision.status))
      invalid('composition_current_review_corrections_pending','Saved section correction identities are ambiguous.');
    decisionIds.add(decision.id);
  }
  const counts=new Map();
  for(const attachment of attachments){
    if(!attachment||typeof attachment.decisionId!=='string'||!decisionIds.has(attachment.decisionId))
      invalid('composition_current_review_corrections_pending','A saved section correction attachment has no matching decision.');
    if(!decisions.some(decision=>decision.id===attachment.decisionId&&decision.status==='kept'))
      invalid('composition_current_review_corrections_pending','Only a kept section correction can have a saved attachment.');
    counts.set(attachment.decisionId,(counts.get(attachment.decisionId)||0)+1);
  }
  if(decisions.some(item=>item.status==='kept'&&counts.get(item.id)!==1)
    ||[...counts.values()].some(count=>count!==1))
    invalid('composition_current_review_corrections_pending','Attach every kept section correction before reviewing the saved arrangement.');
}

export function buildCurrentMusicalPins(run){
  const state=run?.state;
  const composition=state?.composition;
  if(!state||typeof state!=='object'||!composition||typeof composition!=='object'||Array.isArray(composition)
    ||!Array.isArray(state.units)||!state.units.length||!Array.isArray(state.references)
    ||!state.palette||typeof state.palette!=='object'||Array.isArray(state.palette))
    invalid('composition_current_review_incomplete','A complete saved arrangement, section list, palette, and references are required.');
  if(!state.planDocument||typeof state.planDocument!=='object'||Array.isArray(state.planDocument)
    ||!Array.isArray(state.planDocument.musicalPlan?.occurrences))
    invalid('composition_current_review_incomplete','The saved approved Plan is incomplete.');
  const planSha256=assertSha(state.planSha256,'approved Plan');
  if(planContentHash(state.planDocument)!==planSha256)
    invalid('composition_current_review_stale','The saved Plan no longer matches its approved Plan hash.');
  const computedReferenceSetSha256=referenceSetHash(state.references);
  const referenceSetSha256=assertSha(state.referenceSetSha256,'reference set');
  if(computedReferenceSetSha256!==referenceSetSha256)
    invalid('composition_current_review_stale','The saved reference snapshots no longer match their approved reference-set hash.');
  let plan;
  try{plan=validateMusicalPlan(state.planDocument.musicalPlan,{references:state.references,forApproval:true});}
  catch(error){invalid('composition_current_review_invalid',`The approved Plan is no longer valid: ${error.message}`);}
  if(state.units.length!==plan.occurrences.length
    ||state.units.some((unit,index)=>unit?.occurrenceId!==plan.occurrences[index]?.id))
    invalid('composition_current_review_incomplete','The saved units must contain every Plan occurrence in its exact order.');
  try{
    validateCompositionUnitMotifHistoryV3({planDocument:state.planDocument,units:state.units});
    validateCompositionV3(composition);
  }catch(error){invalid('composition_current_review_invalid',`The saved arrangement failed strict musical validation: ${error.message}`);}
  if(composition.reviewState!=='draft'&&composition.reviewState!=='review_required')
    invalid('composition_current_review_invalid','Only a saved draft or review-required arrangement can be re-reviewed.');
  const runId=uuidIdentity(run.id,'composition run ID');
  const reviewId=uuidIdentity(run.reviewId,'composition Plan review ID');
  const baseRevisionId=uuidIdentity(state.baseRevisionId,'composition base revision ID');
  if(!sameUuid(composition.provenance?.runId,runId,'composition provenance run ID')
    ||!sameUuid(composition.provenance?.planReviewId,reviewId,'composition provenance Plan review ID')
    ||!sameUuid(composition.sourcePlanRevisionId,baseRevisionId,'composition source revision ID')
    ||!sameUuid(composition.sourceIntegrity?.planRevisionId,baseRevisionId,'composition integrity revision ID')
    ||composition.provenance?.referenceSetSha256!==referenceSetSha256
    ||stableJson(composition.provenance?.approvedPlanDocument)!==stableJson(state.planDocument))
    invalid('composition_current_review_stale','The saved score no longer matches this run’s approved Plan, review, or reference pins.');
  const compositionSha256=assertSha(state.compositionSha256,'saved composition');
  if(hash(composition)!==compositionSha256
    ||composition.sourceIntegrity?.canonicalDocumentSha256!==planSha256)
    invalid('composition_current_review_stale','The saved composition hash or approved Plan integrity pin is inconsistent.');
  try{
    validateCompositionSourceLocks(composition,plan,state.references);
  }catch(error){invalid('composition_current_review_source_changed',`The saved arrangement no longer satisfies its exact source locks: ${error.message}`);}
  let reassembled;
  try{
    reassembled=assembleCompositionV3({
      planDocument:state.planDocument,
      // Use the saved envelope spelling after validating UUID equivalence.
      planRevisionId:composition.sourcePlanRevisionId,
      planSha256,
      runId:composition.provenance.runId,
      planReviewId:composition.provenance.planReviewId,
      referenceSetSha256:composition.provenance.referenceSetSha256,
      units:state.units,
      title:state.compositionTitle,
      reviewState:composition.reviewState
    });
  }catch(error){invalid('composition_current_review_invalid',`The saved sections do not assemble as a complete score: ${error.message}`);}
  if(stableJson(reassembled)!==stableJson(composition)||hash(reassembled)!==compositionSha256)
    invalid('composition_current_review_stale','The saved sections and palette do not reconstruct the exact current composition.');
  const unitSha256s=state.units.map(unit=>hash(unit));
  return{
    runId:run.id,
    reviewId:run.reviewId,
    baseRevisionId:state.baseRevisionId,
    planSha256,
    referenceSetSha256,
    sourceCompositionSha256:compositionSha256,
    unitSha256s,
    paletteSha256:hash(state.palette)
  };
}

function selectionAuditSha256(selection){
  return hash(Object.fromEntries(Object.entries(selection).filter(([key])=>key!=='auditSha256')));
}

function makeSelection({pins,sourceStateSha256,reason,selectedAt,factualReviewSource,sourcePlanConformance}){
  const core={
    schemaVersion:1,
    mode:'review_current',
    selectedAt,
    reason:reason.trim(),
    sourceStateSha256,
    ...pins,
    stage:compositionCurrentReviewStage(pins.sourceCompositionSha256),
    ...(factualReviewSource?{factualReviewSource:structuredClone(factualReviewSource),sourcePlanConformance:structuredClone(sourcePlanConformance)}:{})
  };
  core.decisionId=stableUuid(stableJson(core));
  const decision={...core,auditSha256:selectionAuditSha256(core)};
  return validateSelectionDecision(decision);
}

/**
 * Select a complete saved arrangement for a fresh whole-score review without
 * changing its Plan, references, palette, units, or current composition.
 */
export function selectCompositionCurrentReview({run,expectedStateSha256,reason,selectedAt,factualReviewSource}={}){
  if(!run||typeof run!=='object'||!run.state||typeof run.state!=='object')
    invalid('composition_current_review_unavailable','A saved composition run is required.');
  if(!VALID_SOURCE_STATUSES.has(run.status)||run.proposalId!=null)
    invalid('composition_current_review_unavailable','Only an unpublished review-required or cancelled run can select its saved arrangement for review.');
  const actualStateSha256=hash(run.state);
  if(!SHA256.test(expectedStateSha256||'')||expectedStateSha256!==actualStateSha256)
    invalid('stale_composition_recovery','The saved composition changed. Reload it before selecting its current arrangement for review.');
  if(run.state.reviewCurrentMode!=null)
    invalid('composition_current_review_already_selected','The saved arrangement already has an active current-review selection; resume or clear that mode first.');
  if(typeof reason!=='string'||!reason.trim()||reason.length>2000)
    invalid('invalid_composition_current_review','A review reason of up to 2000 characters is required for selecting the saved arrangement.');
  if(typeof selectedAt!=='string'||!Number.isFinite(Date.parse(selectedAt))||new Date(selectedAt).toISOString()!==selectedAt)
    invalid('invalid_composition_current_review','The selection timestamp must be an exact ISO timestamp.');
  validateDecisionHistory(run.state);
  assertNoUnattachedCorrections(run.state);
  const pins=buildCurrentMusicalPins(run);
  if(factualReviewSource!==undefined){
    const candidate=compositionFactualReviewCandidate(run);
    if(!candidate||stableJson(candidate)!==stableJson(factualReviewSource))
      invalid('composition_factual_review_unavailable','The unchanged held score no longer matches its unused factual-review source pins.');
  }
  const sourceStateSha256=actualStateSha256;
  const decision=makeSelection({pins,sourceStateSha256,reason,selectedAt,factualReviewSource,sourcePlanConformance:run.state.planConformance});
  const prior=run.state.reviewCurrentDecisions??[];
  if(prior.some(item=>item.decisionId===decision.decisionId
    ||item.factualReviewSource&&item.sourceCompositionSha256===decision.sourceCompositionSha256))
    invalid('composition_current_review_history_invalid','This review-current selection already exists in the saved history.');
  const state=structuredClone(run.state);
  state.reviewCurrentMode=structuredClone(decision);
  state.reviewCurrentDecisions=[...structuredClone(prior),structuredClone(decision)];
  return state;
}

/** Authenticate active review-current mode after the worker updates attempts or review reports. */
export function validateCompositionCurrentReviewSelection({run}={}){
  if(!run||typeof run!=='object'||!run.state||typeof run.state!=='object')
    invalid('composition_current_review_unavailable','A saved composition run is required.');
  const history=validateDecisionHistory(run.state);
  const mode=run.state.reviewCurrentMode;
  if(!mode)invalid('composition_current_review_unavailable','The run has no active current-review selection.');
  const latest=history.at(-1);
  if(!latest||stableJson(mode)!==stableJson(latest))
    invalid('composition_current_review_history_invalid','The active review-current mode is not the latest immutable selection.');
  const pins=buildCurrentMusicalPins(run);
  if(!sameUuid(latest.runId,run.id,'review-current run ID')
    ||!sameUuid(latest.reviewId,run.reviewId,'review-current Plan review ID')
    ||!sameUuid(latest.baseRevisionId,run.state.baseRevisionId,'review-current base revision ID')
    ||latest.planSha256!==pins.planSha256||latest.referenceSetSha256!==pins.referenceSetSha256
    ||latest.sourceCompositionSha256!==pins.sourceCompositionSha256
    ||stableJson(latest.unitSha256s)!==stableJson(pins.unitSha256s)||latest.paletteSha256!==pins.paletteSha256)
    invalid('composition_current_review_stale','The selected current arrangement or its approved pins have changed.');
  if(latest.factualReviewSource){
    const source=latest.factualReviewSource,decisions=validateCompositionCitationRecoveryDecisionHistory({run});
    const matches=decisions.filter(item=>item.id===source.sourceCitationDecisionId
      &&item.sourceAttemptId===source.sourceAssessmentAttemptId&&item.recoveryAttemptId===source.sourceCitationRepairAttemptId
      &&item.compositionSha256===latest.sourceCompositionSha256);
    const attempt=run.state.attempts.find(item=>item.id===source.sourceAssessmentAttemptId);
    const repair=run.state.attempts.find(item=>item.id===source.sourceCitationRepairAttemptId);
    if(run.state.seedSource?.kind!=='held_complete_draft_continuation'||matches.length!==1
      ||attempt?.stage!==`${NORMAL_STAGE_PREFIX}${latest.sourceCompositionSha256}`||attempt.status!=='completed'||attempt.validationFailed===true
      ||repair?.status!=='completed'||repair.evidenceDurablyReconciled!==true||repair.validationFailed===true)
      invalid('composition_current_review_history_invalid','The factual selection lost its exact completed initial assessment and original citation recovery.');
  }
  return structuredClone(latest);
}

/** Select the provider stages for an exact saved Plan-to-score report receipt. */
export function resolveCompositionPlanConformanceStages({run,compositionSha256,providerAttemptId,citationRepairAttemptId=null,citationRepairPromptVersion}={}){
  assertSha(compositionSha256,'Plan-to-score source composition');
  if(!run||typeof run!=='object'||!run.state||typeof run.state!=='object'||!Array.isArray(run.state.attempts))
    invalid('composition_conformance_receipt_invalid','The saved provider-attempt history is unavailable.');
  const attemptId=uuidIdentity(providerAttemptId,'Plan-to-score provider attempt ID');
  const repairAttemptId=citationRepairAttemptId==null?null:uuidIdentity(citationRepairAttemptId,'citation-repair provider attempt ID');
  const currentReport=run.state.planConformance;
  const currentReportMatches=currentReport?.compositionSha256===compositionSha256
    &&currentReport.providerAttemptId?.toLowerCase()===attemptId
    &&(currentReport.citationRepairAttemptId?.toLowerCase()??null)===repairAttemptId;
  const reportVersion=currentReportMatches?(currentReport.citationRepair?.citationRepairPromptVersion??1):undefined;
  const repairVersion=citationRepairPromptVersion===undefined?(reportVersion??1):citationRepairPromptVersion;
  if(![1,2].includes(repairVersion)||reportVersion!==undefined&&repairVersion!==reportVersion
    ||repairVersion===2&&!repairAttemptId)
    invalid('composition_conformance_receipt_invalid','The citation-repair version must match its exact saved report and repair attempt.');
  const matchingAttempts=run.state.attempts.filter(attempt=>{
    try{return uuidIdentity(attempt?.id,'provider attempt ID')===attemptId;}catch{return false;}
  });
  if(matchingAttempts.length!==1||matchingAttempts[0]?.status!=='completed')
    invalid('composition_conformance_receipt_invalid','The Plan-to-score report must reference exactly one completed provider attempt.');
  const attempt=matchingAttempts[0];
  const normalStage=`${NORMAL_STAGE_PREFIX}${compositionSha256}`;
  const reviewStage=compositionCurrentReviewStage(compositionSha256);
  if(attempt.stage!==normalStage&&attempt.stage!==reviewStage)
    invalid('composition_conformance_receipt_invalid','The provider attempt stage does not match the reviewed composition hash.');
  if(attempt.stage===reviewStage){
    const runId=uuidIdentity(run.id,'composition run ID'),reviewId=uuidIdentity(run.reviewId,'composition Plan review ID');
    const baseRevisionId=uuidIdentity(run.state.baseRevisionId,'composition base revision ID');
    const selectionHistory=validateDecisionHistory(run.state);
    const matches=selectionHistory.filter(selection=>selection.sourceCompositionSha256===compositionSha256
      &&uuidIdentity(selection.runId,'review-current run ID')===runId
      &&uuidIdentity(selection.reviewId,'review-current Plan review ID')===reviewId
      &&uuidIdentity(selection.baseRevisionId,'review-current base revision ID')===baseRevisionId
      &&selection.planSha256===run.state.planSha256
      &&selection.referenceSetSha256===run.state.referenceSetSha256);
    if(matches.length!==1)
      invalid('composition_conformance_receipt_invalid','A V5 Plan-to-score attempt needs exactly one immutable current-arrangement selection with matching run and approval pins.');
  }
  const citationDecisions=validateCompositionCitationRecoveryDecisionHistory({run});
  const matchingDecisions=citationDecisions.filter(decision=>decision.compositionSha256===compositionSha256
    &&decision.sourceAttemptId===providerAttemptId&&decision.recoveryAttemptId===citationRepairAttemptId);
  if(matchingDecisions.length>1)
    invalid('composition_conformance_receipt_invalid','This assessment has ambiguous citation recovery decisions.');
  if(matchingDecisions.length===1){
    const selected=matchingDecisions[0];
    // Earlier reports must be reconstructed in their authenticated historical
    // frame. Never substitute an unrelated active decision for this report.
    if(run.state.citationRepairRecoveryMode?.id!==selected.id)
      invalid('composition_conformance_receipt_invalid','The report needs its exact historical citation-recovery frame.');
    const {decision,attempt:repair}=validateCompositionCitationRepairRecovery({run});
    if(repairVersion!==2||decision.id!==selected.id||!repair||repair.status!=='completed'||repair.id!==citationRepairAttemptId)
      invalid('composition_conformance_receipt_invalid','The V2 report must identify its exact assessment-bound completed recovery.');
    return{sourceStage:attempt.stage,repairStage:decision.stage,citationRepairPromptVersion:2,citationRecoveryDecisionId:decision.id};
  }
  if(citationDecisions.some(decision=>decision.recoveryAttemptId===citationRepairAttemptId
    ||decision.compositionSha256===compositionSha256&&decision.sourceAttemptId===providerAttemptId))
    invalid('composition_conformance_receipt_invalid','The report does not identify its exact selected citation recovery.');
  const repairStage=attempt.stage===normalStage
    ?`plan_conformance_citation_repair:${compositionSha256}`:`plan_conformance_review_v5_citation_repair:${compositionSha256}`;
  if(repairVersion===2){
    const repairAttempts=run.state.attempts.filter(item=>item.id.toLowerCase()===repairAttemptId);
    const repair=repairAttempts[0];
    if(repairAttempts.length!==1||repair.status!=='completed'||repair.stage!==repairStage
      ||repair.citationRepairRecoveryDecisionId!=null||attempt.validationFailed===true||repair.validationFailed===true)
      invalid('composition_conformance_receipt_invalid','An automatic V2 citation repair must retain its original stage and exact completed assessment and repair attempts.');
    return{sourceStage:attempt.stage,repairStage,citationRepairPromptVersion:2};
  }
  return{sourceStage:attempt.stage,repairStage};
}
