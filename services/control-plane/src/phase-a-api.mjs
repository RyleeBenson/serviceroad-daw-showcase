import { planInstructions } from './composition-planning-instructions.mjs';
import {compileRetainedPartialPlanning} from './planning-partial-recovery.mjs';
import {ownerInputEvidence,readOwnerInputVerification} from './owner-input-evidence.mjs';
import {validateCompositionV3} from './composition-v3.mjs';
import {config} from './config.mjs';
import {productionCapabilityManifest} from './production-compiler.mjs';
import {bindPlanningOwnerInput} from './musical-plan-owner-input.mjs';
import { assertComposerDispatchEnabled, composerDispatchEnabled } from './provider-dispatch.mjs';
import {musicalReferenceContext} from './music-reference-context.mjs';
import {planningEvidenceStore as localPlanningEvidence} from './planning-evidence-store.mjs';
import {musicalPlanResponseSchema} from './musical-plan-response-schema.mjs';
import {resolvePlanLyricPlacements} from './musical-plan-lyrics.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateMusicalPlan, referenceSetHash } from './musical-plan.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { getSong, getAsset, isSongAssetLinked } from './repository.mjs';
import { getSongPlan, appendSongPlanRevision } from './song-plan-repository.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { downloadBlob } from './blob.mjs';
import * as storage from './phase-a-repository.mjs';
import { invokePhaseALuna } from './phase-a-provider.mjs';
import { startCompositionRun } from './phase-a-composer.mjs';
import { beginCoproducerRequest, recordCoproducerNotice, getPlanningRequestRecovery } from './coproducer-repository.mjs';
import { compositionEvidenceStore } from './composition-evidence-store.mjs';
import { buildCompositionInterruptionDecision, validateCompositionInterruptionDecision } from './composition-interruption-recovery.mjs';
import {compositionFactualReviewCandidate} from './composition-review-current.mjs';
import {compositionAssessmentReceiptRecoveryCandidate} from './composition-assessment-receipt-recovery.mjs';

const pattern=/^\/v1\/songs\/([^/]+)\/(references|plan-review|musical-plan|composition-runs)(?:\/([^/]+))?(?:\/(score|confirm|analyze|cancel|resume|review|repair-citations|reconcile-citations|correction|keep-correction|dismiss-correction|restore-correction-proof|restore-selection-proof|retry-unknown-section|recover-saved-section-response|recover-saved-review))?$/;
const needText=(v,label,max=40000)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw new HttpError(400,'invalid_request',`${label} needs 1–${max} characters.`);return v;};
function validatePendingRecoveryProposal({run,decision,candidate,receipt,recovery}){
  const decisions=run.state.unitRecoveryDecisions||[];
  const indexes=decisions.map((item,index)=>item?.id===decision?.id?index:-1).filter(index=>index>=0);
  if(indexes.length!==1)throw new HttpError(409,'composition_recovery_decision_corrupt','The pending correction identity is missing or ambiguous.');
  const remainingDecisions=decisions.filter((_item,index)=>index!==indexes[0]);
  const priorWithDecisionArray={...run.state,unitRecoveryDecisions:remainingDecisions};
  const possiblePriorStates=[priorWithDecisionArray];
  if(remainingDecisions.length===0){const priorWithoutDecisionArray={...priorWithDecisionArray};delete priorWithoutDecisionArray.unitRecoveryDecisions;possiblePriorStates.push(priorWithoutDecisionArray);}
  const priorState=typeof decision.runStateSha256==='string'
    ?possiblePriorStates.find(state=>sha256Hex(stableJson(state))===decision.runStateSha256):null;
  if(!priorState){
    throw new HttpError(409,'stale_composition_recovery','The run state no longer matches the exact state that produced this pending correction.');
  }
  const priorRun={...run,state:priorState};
  const priorCandidate=recovery.buildCompositionUnitRecoveryCandidate({run:priorRun,attemptId:decision.source?.attemptId,receipt,...(decision.source?.mode==='semantic_conformance'?{occurrenceId:decision.source?.occurrenceId}:{})});
  const pinnedSource=structuredClone(decision.source||{}),pinnedCandidateSha256=pinnedSource.candidateSha256;
  delete pinnedSource.candidateSha256;
  if(pinnedCandidateSha256!==priorCandidate.candidateSha256||stableJson(pinnedSource)!==stableJson(priorCandidate.source)
    ||stableJson(decision.baselineUnit)!==stableJson(priorCandidate.baselineUnit)
    ||stableJson(decision.baselineCompilationDiagnostics)!==stableJson(priorCandidate.baselineCompilationDiagnostics)
    ||candidate.candidateSha256!==priorCandidate.candidateSha256||stableJson(candidate.source)!==stableJson(priorCandidate.source)
    ||stableJson(candidate.baselineUnit)!==stableJson(priorCandidate.baselineUnit)
    ||stableJson(candidate.baselineCompilationDiagnostics)!==stableJson(priorCandidate.baselineCompilationDiagnostics)){
    throw new HttpError(409,'composition_recovery_candidate_mismatch','The pending correction does not match the exact source candidate being reopened.');
  }
  const keptView={...decision,status:'kept'};
  const keptRun={...run,state:{...run.state,unitRecoveryDecisions:decisions.map((item,index)=>index===indexes[0]?keptView:item)}};
  recovery.validateAcceptedCompositionUnitRecovery({run:keptRun,decision:keptView,receipt,alreadyAttached:false});
}
async function interruptionRecoverySummary(run, evidenceStore) {
  const plan=run?.state?.planDocument?.musicalPlan,units=run?.state?.units;
  if(!plan||!Array.isArray(plan.occurrences)||!Array.isArray(units)||units.length>=plan.occurrences.length
      ||!['review_required','cancelled'].includes(run.status)||typeof evidenceStore?.readEvent!=='function')return null;
  const occurrence=plan.occurrences[units.length];
  if(!occurrence?.id)return null;
  const stage=`occurrence:${occurrence.id}`;
  const attempt=[...(run.state.attempts||[])].reverse().find(item=>item?.stage===stage);
  if(!attempt||attempt.status!=='failed')return null;
  try{
    const [startedReceipt,failedReceipt]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:attempt.id,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:attempt.id,eventType:'failed'})
    ]);
    if(!startedReceipt||!failedReceipt)return null;
    const savedDecision=[...(run.state.interruptionDecisions||[])].reverse().find(item=>item?.attemptId===attempt.id);
    if(savedDecision)validateCompositionInterruptionDecision({run,decision:savedDecision,startedReceipt,failedReceipt,requirePersisted:true});
    else buildCompositionInterruptionDecision({run,attemptId:attempt.id,startedReceipt,failedReceipt,reason:'Eligibility check only.',engineeringDecision:false});
    return {attemptId:attempt.id,stage,occurrenceId:occurrence.id};
  }catch{return null;}
}

async function unknownStreamRecoverySummary(run,evidenceStore){
  const plan=run?.state?.planDocument?.musicalPlan,units=run?.state?.units;
  if(!plan||!Array.isArray(plan.occurrences)||!Array.isArray(units)||units.length>=plan.occurrences.length
    ||!['review_required','cancelled'].includes(run.status)||typeof evidenceStore?.readEvent!=='function')return null;
  const occurrence=plan.occurrences[units.length],stage=`occurrence:${occurrence.id}`;
  const attempt=[...(run.state.attempts||[])].reverse().find(item=>item?.stage===stage);
  if(!attempt||attempt.status!=='outcome_unknown')return null;
  try{
    const [startedReceipt,unknownReceipt]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:attempt.id,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:attempt.id,eventType:'outcome_unknown'})
    ]);
    if(!startedReceipt||!unknownReceipt)return null;
    const recovery=await import('./composition-unknown-stream-recovery.mjs');
    const saved=(run.state.unknownStreamDecisions||[]).find(item=>item?.attemptId===attempt.id);
    if(saved)recovery.validateCompositionUnknownStreamDecision({run,decision:saved,startedReceipt,unknownReceipt,requirePersisted:true});
    else recovery.buildCompositionUnknownStreamDecision({run,attemptId:attempt.id,startedReceipt,unknownReceipt,reason:'Eligibility check only.',engineeringDecision:false});
    return {attemptId:attempt.id,stage,occurrenceId:occurrence.id,previousRequestMayHaveCompleted:true};
  }catch{return null;}
}
async function savedResponseRecoverySummary(run,evidenceStore){
  if(!['review_required','cancelled'].includes(run?.status)||typeof evidenceStore?.readEvent!=='function')return null;
  try{
    const plan=run.state.planDocument.musicalPlan,occurrence=plan.occurrences[run.state.units.length];
    if(!occurrence)return null;
    const stage=`occurrence:${occurrence.id}`,retry=[...run.state.attempts].reverse().find(item=>item.stage===stage);
    if(!retry||!['started','completed'].includes(retry.status))return null;
    const attachment=(run.state.unknownStreamAttachments||[]).find(item=>item.retryAttemptId===retry.id);
    if(!attachment)return null;
    const [startedReceipt,unknownReceipt,retryStartedReceipt,completedReceipt]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:attachment.sourceAttemptId,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:attachment.sourceAttemptId,eventType:'outcome_unknown'}),
      evidenceStore.readEvent({runId:run.id,attemptId:retry.id,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:retry.id,eventType:'completed'})
    ]);
    if(!completedReceipt)return null;
    const recovery=await import('./composition-unknown-stream-recovery.mjs');
    recovery.validateCompositionUnknownStreamCompletedReceipt({run,attachment,sourceStartedReceipt:startedReceipt,sourceUnknownReceipt:unknownReceipt,retryStartedReceipt,completedReceipt});
    return {attemptId:retry.id,stage,occurrenceId:occurrence.id};
  }catch{return null;}
}
const citationRepairSelected=run=>run?.state?.citationRepairRecoveryMode!=null||Object.hasOwn(run?.state||{},'citationRepairRecoveryDecisions');
const publicFields=(value,fields)=>Object.fromEntries(fields.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));
const publicRunMetadata=run=>publicFields(run,['id','songId','reviewId','status','proposalId','createdAt','updatedAt','leaseExpiresAt']);
const safeDiagnosticText=(value,max=640)=>typeof value==='string'?value.slice(0,max)
  .replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [redacted]')
  .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b/g,'[redacted]')
  .replace(/((?:api[_-]?key|access[_-]?token|authorization|password|client[_-]?secret|sig)\s*[:=]\s*)[^\s,;&]+/gi,'$1[redacted]'):undefined;
const publicError=error=>error?Object.fromEntries(['code','message','at'].flatMap(key=>{
  const value=safeDiagnosticText(error[key],key==='message'?1000:160);return value===undefined?[]:[[key,value]];
})):error;
function publicProviderDiagnostic(evidence,{source='saved_summary',receiptEventType,receiptSha256,readError}={}){
  if(!evidence||typeof evidence!=='object')evidence={};
  const diagnostic={source},stream=evidence.stream&&typeof evidence.stream==='object'?evidence.stream:evidence;
  for(const key of ['providerRequestId','responseId','correlationId','status','outcome','startedAt','dispatchedAt','completedAt']){
    const value=safeDiagnosticText(evidence[key],200);if(value!==undefined)diagnostic[key]=value;
  }
  if(Number.isInteger(evidence.httpStatus)&&evidence.httpStatus>=100&&evidence.httpStatus<=599)diagnostic.httpStatus=evidence.httpStatus;
  for(const [target,value] of [['streamEventCount',evidence.streamEventCount??stream.eventCount],['streamByteCount',evidence.streamByteCount??stream.byteCount]])
    if(Number.isSafeInteger(value)&&value>=0)diagnostic[target]=value;
  const terminal=safeDiagnosticText(evidence.terminalEventType??stream.terminalEventType,120);if(terminal!==undefined)diagnostic.terminalEventType=terminal;
  const digest=evidence.streamSha256??stream.sha256;if(/^[a-f0-9]{64}$/.test(digest??''))diagnostic.streamSha256=digest;
  const truncated=evidence.partialTruncated??stream.partialTruncated;if(typeof truncated==='boolean')diagnostic.partialTruncated=truncated;
  if(evidence.providerError&&typeof evidence.providerError==='object'){
    diagnostic.providerError={};
    for(const key of ['type','code','message','param']){
      const value=evidence.providerError[key];
      if(value===null)diagnostic.providerError[key]=null;
      else{const safe=safeDiagnosticText(value,key==='message'?1000:160);if(safe!==undefined)diagnostic.providerError[key]=safe;}
    }
  }
  if(evidence.transportError&&typeof evidence.transportError==='object'){
    diagnostic.transportError={};
    for(const key of ['name','code','causeName','causeCode']){
      const value=safeDiagnosticText(evidence.transportError[key],120);if(value!==undefined)diagnostic.transportError[key]=value;
    }
  }
  const event=receiptEventType??evidence.receiptEventType;
  if(['completed','failed','outcome_unknown','validation_failed','started'].includes(event))diagnostic.receiptEventType=event;
  const receiptHash=receiptSha256??evidence.receiptSha256;
  if(/^[a-f0-9]{64}$/.test(receiptHash??''))diagnostic.receiptSha256=receiptHash;
  const unavailable=safeDiagnosticText(readError??evidence.readError,240);if(unavailable!==undefined)diagnostic.readError=unavailable;
  return diagnostic;
}
function savedAttemptDiagnostic(attempt){
  // Preserve only this whitelist across repeated public DTO projections.
  const saved=attempt.diagnostic??attempt.evidenceSummary??attempt.evidence;
  return publicProviderDiagnostic(saved,{source:attempt.diagnostic?.source==='immutable_receipt'?'immutable_receipt':'saved_summary'});
}
async function compositionRunDiagnostics(run,evidenceStore){
  const visible=compositionProgress(run),expectedHash=sha256Hex(stableJson(run.state));
  for(let index=0;index<run.state.attempts.length;index++){
    const attempt=run.state.attempts[index],summary=savedAttemptDiagnostic(attempt);
    let diagnostic=summary;
    const eventType=attempt.validationFailed?'validation_failed':attempt.status==='outcome_unknown'?'outcome_unknown'
      :attempt.status==='failed'?'failed':attempt.status==='completed'?'completed':attempt.status==='started'?'started':null;
    if(eventType&&typeof evidenceStore?.readEventReadOnly==='function'){
      try{
        // The owner-scoped Song/run read above supplies the attempt identity.
        // This validates immutable storage only; it never hydrates, retries or dispatches.
        const receipt=await evidenceStore.readEventReadOnly({runId:run.id,attemptId:attempt.id,eventType});
        if(receipt){
          diagnostic=publicProviderDiagnostic({...summary,...receipt.payload?.evidence},{source:'immutable_receipt',receiptEventType:eventType,receiptSha256:receipt.payloadSha256});
        }else diagnostic={...summary,readError:'No matching immutable receipt was available. Saved summary shown.'};
      }catch{diagnostic={...summary,readError:'The immutable receipt could not be authenticated. Saved summary shown.'};}
    }else if(eventType)diagnostic={...summary,readError:'Read-only receipt access is unavailable. Saved summary shown.'};
    visible.state.attempts[index].diagnostic=diagnostic;
  }
  return{run:visible,stateSha256:expectedHash};
}
const publicCitationMode=run=>publicFields(run.state.citationRepairRecoveryMode??run.state.citationRepairRecoveryDecisions?.[0]??{},['mode','id','sourceAttemptId','failedRepairAttemptId','recoveryAttemptId','stage','compositionSha256']);
/** Canonical evidence stays server-side; selected citation runs expose progress on every route. */
function compositionProgress(run, interruptionRecovery=null,unknownStreamRecovery=null,savedResponseRecovery=null) {
  const selected=citationRepairSelected(run);
  const factualReviewSource=compositionFactualReviewCandidate(run);
  const assessmentReceiptRecovery=compositionAssessmentReceiptRecoveryCandidate(run);
  return {...(selected?publicRunMetadata(run):run),state:{
    ...(factualReviewSource?{factualReviewSource}:{}),
    ...(assessmentReceiptRecovery?{assessmentReceiptRecovery}:{}),
    ...(selected?{citationRepairRecoveryMode:publicCitationMode(run)}:{}),
    ...(run.state.seedSource?{seedSource:{kind:run.state.seedSource.kind}}:{}),
    baseRevisionId:run.state.baseRevisionId,
    requiresPlanConformance:run.state.requiresPlanConformance===true,
    planSha256:run.state.planSha256||null,
    referenceSetSha256:run.state.referenceSetSha256||null,
    compositionSha256:run.state.compositionSha256||null,
    planDocument:{musicalPlan:run.state.planDocument.musicalPlan},
    units:run.state.units.map(unit=>({occurrenceId:unit.occurrenceId})),
    attempts:run.state.attempts.map(attempt=>({id:attempt.id,stage:attempt.stage,status:attempt.status,validationFailed:attempt.validationFailed===true,startedAt:attempt.startedAt,completedAt:attempt.completedAt,error:publicError(attempt.error),diagnostic:savedAttemptDiagnostic(attempt)})),
    planConformance:run.state.planConformance?{status:run.state.planConformance.status,planSha256:run.state.planConformance.planSha256,
      compositionSha256:run.state.planConformance.compositionSha256,referenceSetSha256:run.state.planConformance.referenceSetSha256,
      evidenceSha256:run.state.planConformance.evidenceSha256,failedOccurrenceIds:run.state.planConformance.failedOccurrenceIds,
      assessment:run.state.planConformance.assessment}:null,
    unitRecoveryDecisions:(run.state.unitRecoveryDecisions||[]).map(decision=>({id:decision.id,status:decision.status,source:selected?publicFields(decision.source,['mode','replacesExistingUnit','occurrenceId','attemptId']):decision.source,reason:decision.reason})),
    unitRecoveryAttachments:(run.state.unitRecoveryAttachments||[]).map(attachment=>({decisionId:attachment.decisionId})),
    manualRecoveryMode:run.state.manualRecoveryMode?(selected?publicFields(run.state.manualRecoveryMode,['mode','decisionId']):run.state.manualRecoveryMode):null,
    reviewCurrentSelected:!!run.state.reviewCurrentMode,
    interruptionRecovery,
    unknownStreamRecovery,
    savedResponseRecovery,
    failure:publicError(run.state.failure)||null
  },stateSha256:sha256Hex(stableJson(run.state))};
}
async function citationRepairEligibility(run,{repo,evidenceStore,observationOnly=false}){
  const recovery=await import('./composition-citation-repair-recovery.mjs');
  const unavailable=(code,message,details={})=>({status:'unavailable',candidate:null,reason:{code,message,...(details.missingFields?.length?{missingFields:details.missingFields}:{})},...(details.failureShape?{failureShape:details.failureShape}:{})});
  let proof=null;
  try{
    const selection=recovery.resolveCompositionCitationSourceSelection({run});
    const citationDecisions=recovery.validateCompositionCitationRecoveryDecisionHistory({run});
    if(!Array.isArray(run.state.attempts))return unavailable('composition_citation_recovery_unavailable','Saved provider attempts are unavailable.');
    const source=run.state.attempts.filter(attempt=>attempt.stage===selection.sourceStage);
    const failed=run.state.attempts.filter(attempt=>attempt.stage===selection.repairStage);
    if(source.length!==1||failed.length!==1)return unavailable('composition_citation_recovery_unavailable','This action needs exactly one saved completed assessment and its matching failed citation repair.');
    const sourceAttemptId=requireUuid(source[0].id,'sourceAttemptId'),failedRepairAttemptId=requireUuid(failed[0].id,'failedRepairAttemptId');
    const selectedDecision=citationDecisions.find(decision=>decision.compositionSha256===run.state.compositionSha256
      &&decision.sourceAttemptId===sourceAttemptId&&decision.failedRepairAttemptId===failedRepairAttemptId);
    const selected=Boolean(selectedDecision);
    if(selected&&run.state.citationRepairRecoveryMode?.id!==selectedDecision.id)
      return unavailable('composition_citation_recovery_selected','This exact assessment already consumed its citation recovery. An earlier decision cannot be reactivated.');
    // GET observes the saved selection, not provider dispatch or completion. Do
    // not compete with its active worker by replaying receipts/ancestry here.
    const leaseExpiresAt=Date.parse(run.leaseExpiresAt??'');
    if(observationOnly&&selected&&run.status==='running'&&(!Number.isFinite(leaseExpiresAt)||leaseExpiresAt>Date.now()))
      return unavailable('composition_running','The saved run records an active citation-recovery selection. This status does not establish provider dispatch or completion. Check saved progress while the run is active.');
    if(typeof evidenceStore?.readEventReadOnly!=='function')return unavailable('composition_receipt_unavailable','Read-only authentication of saved citation receipts is unavailable.');
    let events;
    try{events=await Promise.all([
      evidenceStore.readEventReadOnly({runId:run.id,attemptId:sourceAttemptId,eventType:'completed'}),
      evidenceStore.readEventReadOnly({runId:run.id,attemptId:failedRepairAttemptId,eventType:'started'}),
      evidenceStore.readEventReadOnly({runId:run.id,attemptId:failedRepairAttemptId,eventType:'failed'}),
      evidenceStore.readEventReadOnly({runId:run.id,attemptId:failedRepairAttemptId,eventType:'completed'}),
      ...['validation_failed','failed','outcome_unknown'].map(eventType=>evidenceStore.readEventReadOnly({runId:run.id,attemptId:sourceAttemptId,eventType})),
      ...['validation_failed','outcome_unknown'].map(eventType=>evidenceStore.readEventReadOnly({runId:run.id,attemptId:failedRepairAttemptId,eventType}))
    ]);}catch{return unavailable('composition_receipt_unavailable','The saved citation receipts could not be authenticated without changing storage.');}
    const [sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,...tombstones]=events;
    proof={sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,sourceTombstones:tombstones.slice(0,3),failedTombstones:tombstones.slice(3)};
    const missingFields=['source.completedReceipt','legacyRepair.startedReceipt','legacyRepair.failedReceipt'].filter((_name,index)=>!events[index]);
    const failureShape=recovery.describeCompositionCitationFailure({failedReceipt});
    if(missingFields.length)return unavailable('composition_receipt_unavailable',`Saved citation evidence is missing: ${missingFields.join(', ')}.`,{missingFields,failureShape});
    if(failedCompletedReceipt||tombstones.some(Boolean))return unavailable('composition_citation_recovery_unavailable','Conflicting completion, failure, unknown-outcome or validation records prevent this citation-only recovery.',{failureShape});
    // Reads only: a live approval change must make the candidate unavailable.
    if(typeof repo.getPlanReviewState!=='function')return unavailable('plan_review_required','The current Plan approval could not be checked.');
    const approval=await repo.getPlanReviewState(run.songId);
    const sameIdentity=(left,right)=>{try{return requireUuid(left,'approval identity')===requireUuid(right,'saved identity');}catch{return false;}};
    if(!sameIdentity(approval?.baseRevisionId,run.state.baseRevisionId)||!sameIdentity(approval?.review?.id,run.reviewId)
      ||approval?.contentHash!==run.state.planSha256||approval?.referenceSetSha256!==run.state.referenceSetSha256)
      return unavailable('plan_review_required','The current Plan or reference approval changed. Reload the approved Plan before repairing citations.');
    // Observation may offer an exact-state candidate, but only the existing
    // POST/worker/commit boundaries authorize it with full locked source proof.
    if(!observationOnly&&citationDecisions.length&&run.state.seedSource?.kind==='held_complete_draft_continuation'){
      await repo.authenticateHeldCompositionCorrectionHistory(run.songId,run.id,sha256Hex(stableJson(run.state)),{
        requireNegative:false,requireAssessment:false,allowPendingCitationRecovery:true
      });
    }
    if(selected){
      recovery.validateCompositionCitationRepairRecovery({run,...proof});
      if(run.status==='running'&&Number.isFinite(leaseExpiresAt)&&leaseExpiresAt<=Date.now()
        &&!run.state.attempts.some(attempt=>attempt.id===selectedDecision.recoveryAttemptId||attempt.stage===selectedDecision.stage)){
        const unstartedProof=await recovery.readCompositionCitationUnstartedSelectionProof({run,evidenceStore,sourceProof:proof});
        const candidate=recovery.compositionCitationUnstartedSelectionCandidate(run);
        recovery.validateCompositionCitationUnstartedSelection({run,...candidate,...unstartedProof});
        return{status:'eligible',candidate,reason:{code:'composition_citation_selection_unstarted',
          message:'The saved citation selection has no retained attempt and its lease has expired. Resume it explicitly to use its original one-request budget. SQL rechecks the unchanged selection, expired lease and absence of provider evidence before dispatch.'},failureShape};
      }
      const candidate=recovery.compositionCitationReconciliationCandidate(run);
      const completedProof=await recovery.readCompositionCitationReconciliationProof({run,evidenceStore});
      const checked=recovery.validateCompositionCitationReceiptReconciliation({run,...candidate,...completedProof});
      if(checked.attached&&checked.report.status==='pass'&&!run.proposalId&&run.status!=='completed')
        return{status:'reconcilable',candidate,reason:{code:'composition_citation_completion_saved',message:observationOnly
          ?'The saved run records a passing assessment and repaired citations. Recovering its proposal rechecks full source proof without another provider request.'
          :'The genuine passing assessment and repaired citations are saved. Finish its composition proposal without another provider request.'},failureShape};
      if(checked.attached)return{status:'used',candidate:null,reason:{code:'composition_citation_recovery_selected',message:observationOnly
        ?'The saved run records its citation result as attached with the original musical findings. This observation does not authorize adoption; full source proof is checked at action boundaries.'
        :'The completed citation result is already saved with its original musical findings.'},failureShape};
      return{status:'reconcilable',candidate,reason:{code:'composition_citation_completion_saved',message:observationOnly
        ?'Saved citation receipts are available for recovery. Recovery rechecks full source proof before attaching or finalizing, without another provider request.'
        :'A completed citation result is saved. Recover it without making another provider request.'},failureShape};
    }
    const candidate={expectedStateSha256:sha256Hex(stableJson(run.state)),baseRevisionId:run.state.baseRevisionId,reviewId:run.reviewId,sourceAttemptId,failedRepairAttemptId};
    // Pure validation reuses the POST selector but discards its in-memory result.
    // No state, lease, decision, evidence event or provider request is persisted.
    recovery.selectCompositionCitationRepairRecovery({run,...candidate,...proof,reason:'Read-only eligibility check for the saved citation repair.'});
    return{status:'eligible',candidate,reason:null,failureShape};
  }catch(error){
    const failureShape=error.details?.failureShape??(proof?recovery.describeCompositionCitationFailure(proof):null);
    const missingFields=failureShape?.missingFields??[];
    const unsupportedFields=failureShape?.unsupportedFields??[];
    const safeMessage=error instanceof HttpError?error.message:'The saved citation recovery could not be authenticated.';
    const detail=missingFields.length?` Missing: ${missingFields.join(', ')}.`:unsupportedFields.length?` Unsupported: ${unsupportedFields.join(', ')}.`:'';
    return unavailable(error instanceof HttpError?error.code:'composition_citation_recovery_unavailable',safeMessage+detail,{missingFields,failureShape});
  }
}
function safeCitationRepairRun(run,stateSha256){
  return {...compositionProgress(run,run.state.interruptionRecovery??null,run.state.unknownStreamRecovery??null,run.state.savedResponseRecovery??null),...(stateSha256?{stateSha256}:{})};
}
function publicCompositionResponse(result){
  if(!result?.body)return result;
  const body=result.body,selected=citationRepairSelected(body.run);
  if(!selected)return result;
  return {...result,body:{...body,
    ...(selected?{run:safeCitationRepairRun(body.run,body.stateSha256??body.runStateSha256)}:{}),
    ...(selected&&body.providerAttempts?{providerAttempts:body.providerAttempts.map(attempt=>publicFields(attempt,['id','songId','runId','attemptId','stage','attemptNumber','eventType','createdAt','payloadSha256']))}:{})
  }};
}
/** Serialize all run-returning actions at one boundary, including future recovery actions. */
export async function dispatchPhaseARoute(request,options){
  return publicCompositionResponse(await dispatchPhaseARouteInternal(request,options));
}
async function sourceBytes(asset) {
  const download=await downloadBlob(asset.blobName),chunks=[]; for await(const c of download.readableStreamBody) chunks.push(c);
  const bytes=Buffer.concat(chunks); if(sha256Hex(bytes)!==asset.sha256)throw new HttpError(409,'reference_source_changed','The stored reference bytes do not match their original hash.'); return bytes;
}


async function dispatchPhaseARouteInternal({method,pathname,query={},body,idempotencyKey}, {repo=storage,song=getSong,plan=getSongPlan,append=appendSongPlanRevision,invoke=invokePhaseALuna,start=startCompositionRun,asset=getAsset,linked=isSongAssetLinked,workbench=listAudioWorkbench,readSource=sourceBytes,beginPlan=beginCoproducerRequest,notice=recordCoproducerNotice,planningRecovery=getPlanningRequestRecovery,planningEvidenceStore=localPlanningEvidence,compositionEvidence=compositionEvidenceStore,runtimeConfig=config,ownerEvidence=ownerInputEvidence}={}) {
  const match=pathname.match(pattern);if(!match)return null;
  const songId=requireUuid(match[1],'songId'),resource=match[2],id=match[3] ? requireUuid(match[3],'resourceId'):null,action=match[4];
  if(method==='POST'&&resource==='composition-runs'&&(!id||['retry-unknown-section','review','repair-citations','resume'].includes(action)))assertComposerDispatchEnabled();
  if(method==='POST'&&resource==='musical-plan'&&!body?.recoverRequestId)assertComposerDispatchEnabled();
  const currentSong=await song(songId);
  const engineeringFixture=currentSong?.engineeringFixture===true;
  if(!currentSong)throw new HttpError(404,'not_found','Song was not found.');
  if(resource==='references') {
    if(method==='GET'&&!id)return {status:200,body:{references:await repo.listMusicReferences(songId)}};
    if(method==='POST'&&!id) {
      if(!body||!['lyrics','notes','audio','midi','abc','score'].includes(body.kind))throw new HttpError(400,'invalid_reference','Choose lyrics, notes, audio, MIDI, ABC, or score.');
      const role=needText(body.intendedRole || 'general','Reference role',2000);
      let input={schemaVersion:1,songId,kind:body.kind,intendedRole:role,provenance:{source:'owner_intake'},reviewState:'confirmed'};
      if(['lyrics','notes'].includes(body.kind)) {
        if(body.origin==='requested_draft')throw new HttpError(400,'invalid_reference','Original lyric drafts are created only through the explicitly requested planning action.');
        const text=needText(body.text,'Reference text');input={...input,text,sha256:sha256Hex(text),origin:'supplied'};
      } else {
        const a=await asset(requireUuid(body.assetId,'assetId'));
        if(!a||!await linked(songId,a.id))throw new HttpError(400,'invalid_reference','Use an original asset attached to this Song.');
        const allowed={audio:/^audio\//,midi:/^(audio\/(midi|x-midi)|application\/(x-midi|octet-stream))/,abc:/^text\//,score:/^(application\/pdf|image\/(png|jpeg|webp))/};
        if(!allowed[body.kind].test(a.contentType))throw new HttpError(400,'invalid_reference','The reference type does not match its original file.');
        input={...input,assetId:a.id.toLowerCase(),sha256:a.sha256,contentType:a.contentType,byteCount:a.byteCount,provenance:a.provenance,reviewState:'needs_review'};
        if(body.kind==='audio') {
          const w=await workbench(songId),region=body.audioRegionId ? w.regions.find(r=>r.id.toLowerCase()===requireUuid(body.audioRegionId,'audioRegionId')) : null;
          if(body.audioRegionId&&!region)throw new HttpError(400,'invalid_reference','Audio region does not belong to this Song.');
          if(region && region.sourceAssetId.toLowerCase()!==input.assetId)throw new HttpError(400,'invalid_reference','Choose the audio region’s original asset.');
          const metadata=w.assets.find(x=>x.asset.id.toLowerCase()===input.assetId);
          const startSample=region?.startSample ?? body.startSample ?? 0,endSample=region?.endSample ?? body.endSample ?? metadata?.sampleCount;
          if(!metadata||!Number.isSafeInteger(startSample)||!Number.isSafeInteger(endSample)||startSample<0||endSample<=startSample||endSample>metadata.sampleCount)throw new HttpError(400,'invalid_reference','Reference bounds must lie within exact decoded audio frames.');
          input={...input,startSample,endSample,sampleRateHz:metadata.decodeSampleRateHz,sampleCount:metadata.sampleCount,audioRegionId:region?.id.toLowerCase() || null,observations:typeof body.observations==='string'?body.observations:''};
        }
        if(['midi','abc'].includes(body.kind)) {
          const bytes=await readSource(a);
          try {input.symbolic=body.kind==='midi'?(await import('./music-reference-midi.mjs')).parseMusicReferenceMidi(bytes):(await import('./music-reference-abc.mjs')).parseMusicReferenceAbc(bytes);}
          catch(error){input.importFailure={code:error.code || 'symbolic_import_failed',message:error.message};}
        }
      }
      return {status:201,body:{reference:await repo.saveMusicReference({songId,snapshot:input})}};
    }
    if(method==='POST'&&id&&['confirm','analyze'].includes(action)) {
      const referencePlan=await plan(songId);
      const source=(await repo.listMusicReferences(songId)).find(r=>r.id===id);if(!source)throw new HttpError(404,'not_found','The active reference was not found.');
      if(source.transcription)throw new HttpError(409,'transcription_review_route','Use the saved audio transcription review to preserve its source and correction history.');
      const {id:oldId,contentHash,createdAt,...snapshot}=source;
      if(action==='confirm') {
        if(body?.contentHash!==contentHash)throw new HttpError(409,'stale_reference','Review the current reference before confirming it.');
        if(body?.observations!==undefined){if(typeof body.observations!=='string'||body.observations.length>12000)throw new HttpError(400,'invalid_reference','Reference observations need text of at most 12000 characters.');snapshot.observations=body.observations;}
        const hasGuidance=source.kind==='score'?source.analysis?.pages?.some(page=>page.extraction?.measures?.some(measure=>measure.events?.length)):!!source.analysis||!!source.audioObservationSet;
        if(['audio','score'].includes(source.kind)&&!hasGuidance&&!snapshot.observations?.trim()&&!body.reviewedEvents)throw new HttpError(400,'reference_needs_analysis','Analyze this reference or provide your musical observations before confirming its guidance.');
        if(source.importFailure)throw new HttpError(400,'reference_import_failed','The original is saved, but its musical notation could not be imported. Review the import error and supply a corrected reference.',{importFailure:source.importFailure});
        snapshot.reviewState='confirmed';snapshot.provenance={...snapshot.provenance,reviewedReferenceId:oldId,reviewedAt:new Date().toISOString(),engineeringDecision:(engineeringFixture||body?.engineeringDecision===true)};
        if(source.kind==='score'&&body.reviewedEvents) {
          const a=await asset(source.assetId);
          const helpers=await import('./music-reference.mjs');
          let confirmed;
          try {confirmed=helpers.confirmMusicReferenceTranscriptionSnapshot({...source,sourceAsset:{songId,assetId:source.assetId,sha256:source.sha256,contentType:source.contentType}}, {originalBytes:await readSource(a),events:body.reviewedEvents,reviewerId:body.engineeringDecision===true?'engineering-fixture':'song-owner',reviewedAt:new Date().toISOString(),reviewNote:body.reviewNote || ''});}
          catch(error){throw new HttpError(400,'invalid_transcription_review',error.message);}
          snapshot.kind='confirmed_transcription';snapshot.symbolic=confirmed.imported;snapshot.provenance=confirmed.provenance;
        }
      } else {
        if(source.kind==='score')assertComposerDispatchEnabled();
        const a=source.assetId ? await asset(source.assetId):null;if(!a)throw new HttpError(400,'invalid_reference','Analysis needs the saved original file.');
        const helpers=await import('./music-reference-analysis.mjs');
        const analysis=await helpers.analyzeMusicReference({snapshot:source,bytes:await readSource(a)},{invokeLuna:invoke});
        snapshot.analysis=analysis.analysis || analysis;
        const symbolic=analysis.symbolic || source.symbolic;
        // Audio feature guidance has no notation; never serialize an absent value.
        if(symbolic===undefined)delete snapshot.symbolic;else snapshot.symbolic=symbolic;
        snapshot.reviewState='needs_review';
      }
      const replacement=await repo.replaceMusicReferenceAndRebindPlan({songId,baseRevisionId:referencePlan.currentRevision.id,snapshot,supersedesReferenceId:id});
      if(replacement.stale)throw new HttpError(409,'stale_plan_revision','The Song changed while reviewing this reference. Reopen it before saving these findings.',{referenceCandidate:snapshot});
      return {status:201,body:{reference:replacement.reference,...(replacement.plan?{plan:replacement.plan}:{})}};
    }
  }
  if(resource==='plan-review'&&!id) {
    if(method==='GET'){const state=await repo.getPlanReviewState(songId),current=await plan(songId);return {status:200,body:{...state,engineeringFixture,ownerInputVerification:await readOwnerInputVerification(songId,current?.currentRevision,ownerEvidence)}};}
    if(method==='POST')return {status:201,body:{review:await repo.approveMusicalPlan({songId,baseRevisionId:requireUuid(body?.baseRevisionId,'baseRevisionId'),contentHash:needText(body?.contentHash,'Plan hash',64),engineeringDecision:(engineeringFixture||body?.engineeringDecision===true)})}};
  }
  if(resource==='musical-plan'&&!id&&method==='POST') {
    const p=await plan(songId),base=requireUuid(body?.baseRevisionId,'baseRevisionId');
    if(!p||p.currentRevision.id.toLowerCase()!==base)throw new HttpError(409,'stale_plan_revision','Reopen the current plan before planning.');
    const refs=await repo.listMusicReferences(songId);
    let recovery=null;
    if(body.recoverRequestId){
      if(body.acknowledgeUnfinishedPlanning!==true)throw new HttpError(409,'planning_recovery_review_required','Review the unfinished planning attempt before continuing.');
      recovery=await planningRecovery({songId,requestId:requireUuid(body.recoverRequestId,'recoverRequestId')});
      if(!recovery?.request)throw new HttpError(404,'not_found','The saved planning request was not found.');
      const input=recovery.request.context?.planningInput;
      if(!input||typeof input.style!=='string'||typeof input.writeOriginalLyrics!=='boolean'||!input.referenceSetSha256)throw new HttpError(409,'planning_inputs_need_review','The saved attempt does not contain all planning choices. Review the brief, style and lyric choice before starting a new plan.');
      if(recovery.request.context.basePlanRevisionId?.toLowerCase()!==base)throw new HttpError(409,'stale_plan_revision','The plan changed after that request. Review the current plan before continuing.');
      const lyricOwner=input.lyricDraftRequestId||recovery.request.id;
      if(referenceSetHash(refs.filter(r=>r.provenance?.planningRequestId!==lyricOwner))!==input.referenceSetSha256)throw new HttpError(409,'planning_references_changed','The references changed after that planning request. Review them before starting a new plan.');
      if(!recovery.candidateNotice?.context?.plannerResponse){
        const retained=await planningEvidenceStore.recover({songId,request:recovery.request});
        if(retained)recovery={...recovery,candidateNotice:{context:retained}};
      }
    }
    const previousInput=recovery?.request.context.planningInput;
    const writeOriginalLyrics=previousInput?previousInput.writeOriginalLyrics:body.writeOriginalLyrics===true;
    const brief=needText(recovery?.request.content||body.brief,'Brief',12000),style=needText(previousInput?.style||body.style||body.brief,'Style',12000);
    const retainedCandidate=recovery?.candidateNotice?.context?.plannerResponse;
    const lyricDraftRequestId=retainedCandidate?(previousInput.lyricDraftRequestId||recovery.request.id):null;
    const planningReferences=lyricDraftRequestId?refs.filter(r=>r.provenance?.planningRequestId!==lyricDraftRequestId):refs;
    const capabilityManifest=productionCapabilityManifest({modelId:runtimeConfig.rendererModelId||'yue2-q4',backend:'cuda',revision:runtimeConfig.rendererRevision||'',imageDigest:runtimeConfig.rendererImageDigest||'',configured:Boolean(runtimeConfig.rendererUrl&&runtimeConfig.rendererRevision&&runtimeConfig.rendererImageDigest)}, {references:planningReferences});
    const planningInput={brief,style,writeOriginalLyrics,capabilityManifest,referenceIdentities:planningReferences.map(r=>({id:r.id,contentHash:r.contentHash})),referenceSetSha256:referenceSetHash(planningReferences),...(recovery?{recoveredFromRequestId:recovery.request.id}:{}),...(lyricDraftRequestId?{lyricDraftRequestId}:{})};
    if(!retainedCandidate)assertComposerDispatchEnabled();
    const request=await beginPlan({songId,baseRevisionId:base,message:brief,context:{kind:'song',id:songId},mode:'phase_a_planning',planningInput});
    if(!request?.thread)throw new HttpError(409,'stale_plan_revision','The plan changed before planning started.');
    // Production must prove the durable receipt store is writable before a
    // new provider request. Retained candidates still use the SQL/history path.
    if(!retainedCandidate)await planningEvidenceStore.start?.({songId,requestId:request.message.id,baseRevisionId:base,brief,planningInput});
    let generated;
    try {generated=retainedCandidate?{value:structuredClone(retainedCandidate),evidence:recovery.candidateNotice.context.providerEvidence}:await invoke({instructions:planInstructions,schema:musicalPlanResponseSchema(),input:{brief,style,writeOriginalLyrics,capabilityManifest,references:musicalReferenceContext(planningReferences),currentPlan:p.currentRevision.document.musicalPlan || null}});}
    catch(error){await notice({songId,threadId:request.thread.id,content:'Planning stopped. Your brief and references are saved for review.',context:{phaseAPlanning:true,requestMessageId:request.message?.id,planningStatus:'failed',providerEvidence:error.details?.evidence || null,failure:{code:error.code || 'planning_failed',message:error.message}}});throw error;}
    let receiptError=null;
    try {await planningEvidenceStore.append({songId,requestId:request.message.id,baseRevisionId:base,brief,planningInput,plannerResponse:generated.value,providerEvidence:generated.evidence});}
    catch(error){receiptError=error;}
    try {await notice({songId,threadId:request.thread.id,content:'The planner returned a candidate. Its musical content and provider record are saved for review.',context:{phaseAPlanning:true,requestMessageId:request.message?.id,planningStatus:'candidate_received',providerEvidence:generated.evidence,plannerResponse:generated.value,musicalPlan:generated.value?.musicalPlan}});}
    catch(error){
      if(receiptError)throw new HttpError(503,'planning_candidate_persistence_failed','The planner finished, but neither recovery store could save its response. The returned candidate needs to be retained before another attempt.',{plannerResponse:generated.value,providerEvidence:generated.evidence,persistenceFailures:{receipt:receiptError.message,shared:error.message}});
      throw error;
    }
    let saved,partialRecovery=null;
    try {
    let musical=bindPlanningOwnerInput(generated.value?.musicalPlan,{brief,style,songId,baseRevisionId:base,requestMessageId:recovery?.request.id||request.message.id});
    if(generated.value?.draftLyrics) {
      if(!writeOriginalLyrics)throw new HttpError(502,'unrequested_lyrics','The planner drafted lyrics without your request.');
      const lyrics=needText(generated.value.draftLyrics,'Draft lyrics'),sha256=sha256Hex(lyrics);
      const owner=lyricDraftRequestId||request.message.id;
      const existing=refs.find(r=>r.kind==='lyrics'&&r.origin==='requested_draft'&&r.provenance?.planningRequestId===owner&&r.sha256===sha256&&r.text===lyrics);
      const r=existing||await repo.saveMusicReference({songId,snapshot:{schemaVersion:1,songId,kind:'lyrics',origin:'requested_draft',text:lyrics,sha256,intendedRole:'vocal lyrics',reviewState:'needs_review',provenance:{source:'requested_original_lyrics',requestedExplicitly:true,planningRequestId:owner,providerEvidence:generated.evidence}}});
      if(!existing)refs.push(r);for(const l of musical?.lyrics || [])if(l.referenceId==='new_lyrics'){l.referenceId=r.id;l.text=lyrics;l.sha256=sha256;l.origin='requested_draft';}
    }
    musical=resolvePlanLyricPlacements(musical);
    try {validateMusicalPlan(musical,{references:refs});}
    catch(error){
      // A retained deliberately untimed response uses the same canonical
      // outline compiler as a fresh partial Plan request. Never call a model,
      // invent a meter, or weaken complete MusicalPlan validation to recover it.
      if(retainedCandidate)partialRecovery=compileRetainedPartialPlanning({document:p.currentRevision.document,
        plannerResponse:retainedCandidate,requestId:lyricDraftRequestId||recovery.request.id,brief,
        referenceSetSha256:previousInput.referenceSetSha256,validationError:error});
      if(!partialRecovery)throw error;
    }
    const document=partialRecovery?.document??validateSongPlanDocument({...p.currentRevision.document,musicalPlan:musical});
    if(!partialRecovery)await ownerEvidence.attest(songId,musical.ownerInput);
    saved=await append({songId,baseRevisionId:base,document,origin:'user_edit',summary:partialRecovery?'Retained planning choices recovered as an open draft':'Musical plan prepared for review',planningRequestId:request.message.id});
    if(saved?.stale)throw new HttpError(409,'stale_plan_revision','The Song changed during planning. Reopen it before saving this plan.',{musicalPlan:musical,providerEvidence:generated.evidence});
    } catch(error) {
      await notice({songId,threadId:request.thread.id,content:'The returned plan needs attention. Your brief, references and candidate are saved.',context:{phaseAPlanning:true,requestMessageId:request.message?.id,planningStatus:'failed',failure:{code:error.code || 'invalid_musical_plan',message:error.message}}});
      throw error;
    }
    // The saved revision is authoritative even if its supplementary notice cannot be written.
    let noticeWarning=null;
    try {await notice({songId,threadId:request.thread.id,content:partialRecovery?'Your retained choices are saved as a reversible draft. Timing and the remaining musical decisions stay open. No audio was generated.':'Your complete musical plan is saved. Review it before composing.',context:{phaseAPlanning:true,requestMessageId:request.message?.id,planningStatus:'completed',planRevisionId:saved.currentRevision.id,...(partialRecovery?{planningDisposition:'partial_draft',partialRecovery:partialRecovery.recovery}:{})}});}
    catch {noticeWarning='The plan is saved, but its conversation notice could not be saved.';}
    return {status:201,body:{plan:partialRecovery?saved:{...saved,ownerInputVerification:{planRevisionId:String(saved.currentRevision.id).toLowerCase(),ownerInputHash:saved.currentRevision.document.musicalPlan.ownerInput.contentHash,verified:true}},...(partialRecovery?{planningDisposition:'partial_draft',partialRecovery:partialRecovery.recovery}:{}),providerEvidence:generated.evidence,...(noticeWarning?{noticeWarning}:{})}};
  }
  if(resource==='composition-runs') {
    if(id&&['restore-correction-proof','restore-selection-proof'].includes(action)&&method==='POST'){
      const decisionId=requireUuid(body?.decisionId,'decisionId');
      if(!/^[a-f0-9]{64}$/.test(body?.expectedStateSha256||''))throw new HttpError(400,'invalid_correction_source_frame','Use the exact saved run hash before restoring its correction proof.');
      if(!body?.sourceState||typeof body.sourceState!=='object'||Array.isArray(body.sourceState))throw new HttpError(400,'invalid_correction_source_frame','The complete original saved state is required.');
      const restore=action==='restore-selection-proof'?repo.restoreCompositionRunManualSelectionProof:repo.restoreCompositionRunCorrectionProof;
      const updated=await restore({songId,id,decisionId,
        expectedStateSha256:body.expectedStateSha256,sourceState:body.sourceState});
      return {status:201,body:{run:updated,runStateSha256:sha256Hex(stableJson(updated.state))}};
    }
    if(id&&['correction','keep-correction','dismiss-correction'].includes(action)){
      const recovery=await import('./composition-unit-recovery.mjs');
      const run=await repo.getCompositionRun(songId,id);
      if(!run)throw new HttpError(404,'not_found','Composition run was not found.');
      const heldRun=run.state.seedSource?.kind==='held_complete_draft_continuation';
      // Candidate preparation is read-only. Held Keep instead authenticates
      // once under updateCompositionRunRecovery's existing state/approval lock.
      const heldCorrectionSupport=heldRun&&action==='correction'
        ?await repo.authenticateHeldCompositionCorrectionHistory(songId,id,sha256Hex(stableJson(run.state))):null;
      const continuationSourceFor=async current=>{
        const seed=current.state.seedSource;
        if(!seed?.sourceRunId)return null;
        if(heldCorrectionSupport&&sha256Hex(stableJson(current.state))===heldCorrectionSupport.runStateSha256)
          return heldCorrectionSupport.continuationSource;
        return repo.getCompositionContinuationSource(songId,seed.sourceRunId,seed.kind==='held_complete_draft_continuation'
          ?{sourceMode:'held_complete_draft',expectedStateSha256:seed.sourceRunStateSha256,expectedCompositionSha256:seed.sourceCompositionSha256}:{});
      };
      const semanticRecoveryFor=async current=>{
        if(!(current.state.semanticRepairs||[]).length)return {};
        if(typeof repo.getCompositionSemanticRecoveryHistory!=='function')throw new HttpError(503,'composition_recovery_unavailable','Authenticated mixed correction history is unavailable.');
        const currentSha256=sha256Hex(stableJson(current.state));
        const verified=await repo.getCompositionSemanticRecoveryHistory(songId,id,currentSha256);
        if(verified.runStateSha256!==currentSha256)throw new HttpError(409,'stale_composition_recovery','The saved score changed while reviewing its correction history.');
        return {semanticRepairHistory:verified.semanticRepairHistory};
      };
      const receiptFor=async attemptId=>{
        const receipt=await compositionEvidence.readCompleted({runId:id,attemptId});
        if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The completed section response is unavailable. Its original evidence is required before making a correction.');
        return receipt;
      };
      if(action==='correction'&&['GET','POST'].includes(method)){
        const requestedOccurrenceId=body?.occurrenceId||query.occurrenceId||null;
        const requestedSemanticAudit=requestedOccurrenceId?[...(run.state.semanticRepairs||[])].reverse().find(audit=>audit.occurrenceId===requestedOccurrenceId):null;
        if(run.state.seedSource&&!requestedSemanticAudit){
          const continuation=await import('./composition-continuation-recovery.mjs');
          const source={...await continuationSourceFor(run),...await semanticRecoveryFor(run)};
          const occurrenceId=requestedOccurrenceId||run.state.planConformance?.failedOccurrenceIds?.[0];
          const candidate=continuation.buildCompositionContinuationRecoveryCandidate({run,...source,occurrenceId});
          if(method==='GET')return {status:200,body:{candidate,proposal:[...(run.state.unitRecoveryDecisions||[])].reverse().find(decision=>decision.status==='pending')||null}};
          if(body?.candidateSha256!==candidate.candidateSha256||body?.expectedStateSha256!==candidate.runStateSha256)throw new HttpError(409,'stale_composition_recovery','The saved section changed. Reload it before reviewing its correction.');
          if(body?.engineeringDecision===true&&!engineeringFixture)throw new HttpError(400,'invalid_engineering_decision','Test decisions are available only on engineering Songs.');
          const proposal=continuation.buildCompositionContinuationRecoveryProposal({run,candidate,...source,correctedUnit:body.correctedUnit,reason:body.reason,engineeringDecision:engineeringFixture});
          const updated=await repo.updateCompositionRunRecovery({songId,id,expectedStateSha256:body.expectedStateSha256,transform:current=>{
            if(current.state.unitRecoveryDecisions?.some(decision=>decision.status==='pending'))throw new HttpError(409,'composition_recovery_pending','Keep or dismiss the current correction before proposing another.');
            return {...current.state,unitRecoveryDecisions:[...(current.state.unitRecoveryDecisions||[]),proposal]};
          }});
          return {status:201,body:{run:updated,proposal,runStateSha256:sha256Hex(stableJson(updated.state))}};
        }
        const pendingDecision=[...(run.state.unitRecoveryDecisions||[])].reverse().find(decision=>decision?.status==='pending')||null;
        const queryAttemptProvided=method==='GET'&&query.attemptId!==undefined&&query.attemptId!==null;
        const requestedAttemptId=method==='GET'
          ?(queryAttemptProvided?requireUuid(query.attemptId,'attemptId'):null)
          :(body?.attemptId?requireUuid(body.attemptId,'attemptId'):null);
        const pendingValidationAttemptId=method==='GET'&&pendingDecision?.source?.mode==='validation_failed'
          ?pendingDecision.source.attemptId:null;
        if(method==='GET'&&queryAttemptProvided&&pendingDecision?.source?.attemptId
          &&pendingDecision.source.attemptId!==requestedAttemptId){
          throw new HttpError(409,'composition_recovery_pending','Review the correction already pending for this run before opening a different source attempt.');
        }
        const pendingTargetOccurrenceId=method==='GET'&&!requestedOccurrenceId&&!queryAttemptProvided&&pendingValidationAttemptId
          ?pendingDecision.source.occurrenceId:null;
        const targetOccurrenceId=requestedOccurrenceId||pendingTargetOccurrenceId;
        const occurrence=targetOccurrenceId?run.state.planDocument.musicalPlan.occurrences.find(item=>item.id===targetOccurrenceId):run.state.planDocument.musicalPlan.occurrences.find(item=>!run.state.units.some(unit=>unit.occurrenceId===item.id));
        const semanticAudit=requestedOccurrenceId?[...(run.state.semanticRepairs||[])].reverse().find(audit=>audit.occurrenceId===occurrence?.id):null;
        let retained=semanticAudit?[...run.state.attempts].reverse().find(attempt=>attempt.stage===semanticAudit.stage&&attempt.status==='completed'):null;
        retained||=[...run.state.attempts].reverse().find(attempt=>attempt.stage===`occurrence:${occurrence?.id}`&&(requestedOccurrenceId?attempt.status==='completed':attempt.validationFailed===true));
        if(requestedOccurrenceId&&!retained&&occurrence){
          const targetIndex=run.state.planDocument.musicalPlan.occurrences.findIndex(item=>item.id===occurrence.id);
          const attachments=Array.isArray(run.state.unitRecoveryAttachments)?run.state.unitRecoveryAttachments:[];
          const decisions=Array.isArray(run.state.unitRecoveryDecisions)?run.state.unitRecoveryDecisions:[];
          for(const attachment of [...attachments].reverse()){
            const attachmentMatches=(attachment?.targetUnitIndex===targetIndex||(attachment?.targetUnitIndex===undefined&&attachment?.occurrenceId===occurrence.id))
              &&attachment?.occurrenceId===occurrence.id;
            if(!attachmentMatches||attachment.replacesExistingUnit===true)continue;
            const decision=decisions.find(item=>item?.id===attachment.decisionId);
            const source=decision?.source;
            if(decision?.status!=='kept'||!source||source.mode==='semantic_conformance'
                ||source.occurrenceId!==occurrence.id||source.attemptId!==attachment.sourceAttemptId)continue;
            const attempt=run.state.attempts.find(item=>item?.id===attachment.sourceAttemptId);
            if(attempt?.stage===`occurrence:${occurrence.id}`&&attempt.status==='failed'&&attempt.validationFailed===true){retained=attempt;break;}
          }
        }
        const attemptId=requestedAttemptId||pendingValidationAttemptId||retained?.id;
        if(!attemptId)throw new HttpError(409,'composition_recovery_unavailable','There is no completed failed section to edit. Review the saved interruption before continuing.');
        const receipt=await receiptFor(attemptId);
        const candidate=recovery.buildCompositionUnitRecoveryCandidate({run,attemptId,receipt,...(requestedOccurrenceId?{occurrenceId:requestedOccurrenceId}:{})});
        if(method==='GET'){
          if(pendingDecision&&pendingDecision.source?.attemptId!==candidate.source.attemptId){
            throw new HttpError(409,'composition_recovery_pending','Review the correction already pending for this run before opening a different source attempt.');
          }
          if(pendingDecision)validatePendingRecoveryProposal({run,decision:pendingDecision,candidate,receipt,recovery});
          return {status:200,body:{candidate,proposal:pendingDecision}};
        }
        if(body?.candidateSha256!==candidate.candidateSha256||body?.expectedStateSha256!==candidate.runStateSha256)throw new HttpError(409,'stale_composition_recovery','The section changed. Reload it before reviewing a correction.');
        if(body?.engineeringDecision===true&&!engineeringFixture)throw new HttpError(400,'invalid_engineering_decision','Test decisions are available only on engineering Songs.');
        const proposal=recovery.buildCompositionUnitRecoveryProposal({run,candidate,receipt:await receiptFor(attemptId),correctedUnit:body.correctedUnit,reason:body.reason,engineeringDecision:body.engineeringDecision===true});
        const updated=await repo.updateCompositionRunRecovery({songId,id,expectedStateSha256:body.expectedStateSha256,transform:current=>{
          if(current.state.unitRecoveryDecisions?.some(decision=>decision.status==='pending'))throw new HttpError(409,'composition_recovery_pending','Keep or dismiss the current correction before proposing another.');
          return {...current.state,unitRecoveryDecisions:[...(current.state.unitRecoveryDecisions||[]),proposal]};
        }});
        return {status:201,body:{run:updated,proposal,runStateSha256:sha256Hex(stableJson(updated.state))}};
      }
      if(method==='POST'&&['keep-correction','dismiss-correction'].includes(action)){
        const proposalId=requireUuid(body?.proposalId,'proposalId');
        const pending=run.state.unitRecoveryDecisions?.find(decision=>decision.id===proposalId);
        const continuationKeep=pending?.source?.mode==='continuation_source'&&pending.status==='pending'&&action==='keep-correction';
        // Held Keep obtains all source and receipt proof inside the single
        // locked transaction below. Preserve the existing preflight for other
        // continuation kinds, whose mixed recovery contract is unchanged.
        const continuationSource=continuationKeep&&!heldRun
          ?await continuationSourceFor(run):null;
        const semanticRecovery=continuationKeep&&!heldRun?await semanticRecoveryFor(run):{};
        const continuation=continuationKeep?await import('./composition-continuation-recovery.mjs'):null;
        const continuationDecision=continuationKeep?{...pending,status:'kept',reviewedAt:new Date().toISOString()}:null;
        if(continuationKeep&&!heldRun){
          const decisions=run.state.unitRecoveryDecisions||[];
          const nextState={...run.state,unitRecoveryDecisions:decisions.map(item=>item.id===proposalId?continuationDecision:item)};
          continuation.validateAcceptedCompositionContinuationRecovery({run:{...run,state:nextState},decision:continuationDecision,...continuationSource,...semanticRecovery});
        }
        const verifiedPriorSha256=sha256Hex(stableJson(run.state));
        const updated=await repo.updateCompositionRunRecovery({songId,id,expectedStateSha256:body?.expectedStateSha256,transform:async(current,lockedSupport)=>{
          if((continuationKeep||semanticRecovery.semanticRepairHistory)&&sha256Hex(stableJson(current.state))!==verifiedPriorSha256)throw new HttpError(409,'stale_composition_recovery','The score changed after authenticating its correction source.');
          const decisions=current.state.unitRecoveryDecisions||[],proposal=decisions.find(decision=>decision.id===proposalId);
          if(!proposal||proposal.proposalSha256!==body?.proposalSha256)throw new HttpError(409,'stale_composition_recovery','Review the exact saved correction before keeping or dismissing it.');
          const status=action==='keep-correction'?'kept':'dismissed';
          if(proposal.status===status)return current.state;
          if(proposal.status!=='pending')throw new HttpError(409,'composition_recovery_already_reviewed','This correction already has a review decision.');
          const decision=continuationKeep?continuationDecision:{...proposal,status,reviewedAt:new Date().toISOString()};
          const nextState={...current.state,unitRecoveryDecisions:decisions.map(item=>item.id===proposalId?decision:item)};
          if(status==='kept'){
            if(proposal.source.mode==='continuation_source'){
              const held=nextState.seedSource?.kind==='held_complete_draft_continuation';
              if(held&&!lockedSupport?.continuationSource)throw new HttpError(409,'composition_recovery_source_invalid','The held correction requires its authenticated source and receipt history under the current state lock.');
              const keptSource=held?lockedSupport.continuationSource:continuationSource;
              if(!keptSource)throw new HttpError(409,'composition_recovery_source_invalid','The authenticated continuation source is unavailable. Reload the correction before keeping it.');
              const checked=continuation.validateAcceptedCompositionContinuationRecovery({run:{...current,state:nextState},decision,...keptSource,...semanticRecovery});
              if(held){
                // Keep applies exactly this reviewed section under the same state
                // lock. Preserve the original assessment; it is now historical
                // until the owner explicitly reviews the final corrected score.
                nextState.units=structuredClone(nextState.units);
                nextState.units[checked.targetUnitIndex]=checked.correctedUnit;
                nextState.unitRecoveryAttachments=[...(nextState.unitRecoveryAttachments||[]),
                  continuation.buildCompositionContinuationRecoveryAttachment({decision})];
                const replay=continuation.validateCompositionContinuationRecoveryHistory({run:{...current,state:nextState},
                  ...keptSource,semanticRepairHistory:null,verifyCurrentComposition:false});
                nextState.composition=replay.current.composition;
                nextState.compositionSha256=replay.current.compositionSha256;
                // This active selection names the old score. Its immutable
                // decision history and the correction's pinned baseline remain.
                delete nextState.reviewCurrentMode;
              }
            }else recovery.validateAcceptedCompositionUnitRecovery({run:{...current,state:nextState},decision,receipt:await receiptFor(proposal.source.attemptId)});
          }
          return nextState;
        }});
        return {status:200,body:{run:updated,runStateSha256:sha256Hex(stableJson(updated.state))}};
      }
      throw new HttpError(405,'method_not_allowed','This section-correction action is not available.');
    }
    if(method==='GET') {
      if(!id){
        const runs=await repo.listCompositionRuns(songId);
        return {status:200,body:{capabilities:{composerInferenceEnabled:composerDispatchEnabled(),compositionContinuation:true,reviewSavedArrangement:true,reviewUnknownResponse:true,savedCompositionScore:true},runs:await Promise.all(runs.map(async run=>{
          const [interruption,unknown,saved]=await Promise.all([interruptionRecoverySummary(run,compositionEvidence),unknownStreamRecoverySummary(run,compositionEvidence),savedResponseRecoverySummary(run,compositionEvidence)]);
          return compositionProgress(run,interruption,unknown,saved);
        }))}};
      }
      const run=await repo.getCompositionRun(songId,id);if(!run)throw new HttpError(404,'not_found','Composition run was not found.');
      if(!action&&query.diagnostics==='1')return{status:200,body:await compositionRunDiagnostics(run,compositionEvidence)};
      if(action==='repair-citations')return{status:200,body:await citationRepairEligibility(run,{repo,evidenceStore:compositionEvidence,observationOnly:true})};
      if(action==='score'){
        const composition=run.state.composition;
        if(composition?.schemaVersion!==3||!run.state.compositionSha256)throw new HttpError(409,'composition_score_unavailable','This run has no complete retained score to audition yet.');
        validateCompositionV3(composition);
        if(sha256Hex(stableJson(composition))!==run.state.compositionSha256)throw new HttpError(409,'composition_score_integrity','The saved score does not match its retained identity.');
        return {status:200,body:{runId:run.id,status:run.status,baseRevisionId:run.state.baseRevisionId,compositionSha256:run.state.compositionSha256,stateSha256:sha256Hex(stableJson(run.state)),composition}};
      }
      const [interruptionRecovery,unknownStreamRecovery,savedResponseRecovery]=await Promise.all([interruptionRecoverySummary(run,compositionEvidence),unknownStreamRecoverySummary(run,compositionEvidence),savedResponseRecoverySummary(run,compositionEvidence)]);
      const stateSha256=sha256Hex(stableJson(run.state));
      const visibleRun=interruptionRecovery||unknownStreamRecovery||savedResponseRecovery
        ?{...run,state:{...run.state,...(interruptionRecovery?{interruptionRecovery}:{}),...(unknownStreamRecovery?{unknownStreamRecovery}:{}),...(savedResponseRecovery?{savedResponseRecovery}:{})},stateSha256}
        :run;
      return {status:200,body:{run:visibleRun,stateSha256,providerAttempts:await repo.listCompositionProviderAttempts({songId,runId:id})}};
    }
    if(method==='POST'&&!id) {
      const key=needText(idempotencyKey || body?.idempotencyKey,'Submission identity',200);if(key.length<8)throw new HttpError(400,'invalid_request','Submission identity needs at least eight characters.');
      const continuation=body?.sourceRunId!==undefined||body?.sourceCompositionSha256!==undefined||body?.sourceStateSha256!==undefined||body?.sourceMode!==undefined;
      const heldDraft=body?.sourceMode==='held_complete_draft';
      if(body?.sourceMode!==undefined&&!heldDraft)throw new HttpError(400,'invalid_composition_continuation','Choose a supported saved-score source mode.');
      if(continuation&&!/^[a-f0-9]{64}$/.test(body?.sourceCompositionSha256||''))throw new HttpError(400,'invalid_composition_continuation','Choose the exact saved composition before continuing it.');
      if(heldDraft&&!/^[a-f0-9]{64}$/.test(body?.sourceStateSha256||''))throw new HttpError(400,'invalid_composition_continuation','Choose the exact saved run state before continuing this held draft.');
      if(!heldDraft&&body?.sourceStateSha256!==undefined)throw new HttpError(400,'invalid_composition_continuation','Run-state hashes are accepted only for a held complete draft.');
      const result=await repo.createCompositionRun({songId,baseRevisionId:requireUuid(body?.baseRevisionId,'baseRevisionId'),reviewId:requireUuid(body?.reviewId,'reviewId'),idempotencyKey:key,
        ...(continuation?{sourceRunId:requireUuid(body.sourceRunId,'sourceRunId'),sourceCompositionSha256:body.sourceCompositionSha256}:{}),
        ...(heldDraft?{sourceMode:'held_complete_draft',sourceStateSha256:body.sourceStateSha256}:{})});
      if(!result.reused) {const claimed=await repo.claimCompositionRun({songId,id:result.run.id}); if(claimed)void start(claimed).catch(()=>{});}
      return {status:result.reused?200:202,body:result};
    }
    if(method==='POST'&&id&&action==='cancel') {const run=await repo.cancelCompositionRun(songId,id);if(!run)throw new HttpError(404,'not_found','Composition run was not found.');return {status:200,body:{run,providerAttempts:await repo.listCompositionProviderAttempts({songId,runId:id})}};}
    if(method==='POST'&&id&&action==='recover-saved-section-response'){
      if(['acknowledgeUnknownOutcome','manualRecoveryOnly','interruptionAttemptId','reviewCurrentOnly'].some(key=>Object.hasOwn(body||{},key)))throw new HttpError(400,'invalid_composition_unknown_stream','Recover saved output separately from a new request.');
      const attemptId=requireUuid(body?.attemptId,'attemptId'),baseRevisionId=requireUuid(body?.baseRevisionId,'baseRevisionId'),reviewId=requireUuid(body?.reviewId,'reviewId');
      if(!/^[a-f0-9]{64}$/.test(body?.expectedStateSha256||''))throw new HttpError(400,'invalid_composition_unknown_stream','Use the exact saved state to recover this response.');
      if(typeof compositionEvidence?.readEvent!=='function')throw new HttpError(503,'composition_receipt_unavailable','Authenticated section receipts are unavailable.');
      const retained=await repo.getCompositionRun(songId,id);if(!retained)throw new HttpError(404,'not_found','Composition run was not found.');
      const attachment=(retained.state.unknownStreamAttachments||[]).find(item=>item.retryAttemptId===attemptId);
      if(!attachment)throw new HttpError(409,'composition_unknown_stream_unavailable','The saved response does not belong to this section recovery.');
      let startedReceipt,unknownReceipt,retryStartedReceipt,completedReceipt;
      try{[startedReceipt,unknownReceipt,retryStartedReceipt,completedReceipt]=await Promise.all([
        compositionEvidence.readEvent({runId:id,attemptId:attachment.sourceAttemptId,eventType:'started'}),
        compositionEvidence.readEvent({runId:id,attemptId:attachment.sourceAttemptId,eventType:'outcome_unknown'}),
        compositionEvidence.readEvent({runId:id,attemptId,eventType:'started'}),
        compositionEvidence.readEvent({runId:id,attemptId,eventType:'completed'})
      ]);}catch{throw new HttpError(409,'composition_receipt_unavailable','The completed response could not be authenticated.');}
      if(!startedReceipt||!unknownReceipt||!retryStartedReceipt||!completedReceipt)throw new HttpError(409,'composition_receipt_unavailable','The exact source and completed response receipts are unavailable.');
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,baseRevisionId,reviewId,recoveryStateSha256:body.expectedStateSha256,
        unknownStreamRecoveryAttemptId:attemptId,unknownStreamStartedReceipt:startedReceipt,unknownStreamUnknownReceipt:unknownReceipt,unknownStreamRetryStartedReceipt:retryStartedReceipt,unknownStreamCompletedReceipt:completedReceipt});
      if(!claimed)throw new HttpError(409,'composition_unknown_stream_unavailable','This saved response cannot be recovered in the current state.');
      void start(claimed,{savedResponseRecovery:{attemptId:attachment.retryAttemptId,stage:attachment.stage,occurrenceId:attachment.occurrenceId,attachmentSha256:attachment.attachmentSha256}}).catch(()=>{});
      return {status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state))}};
    }
    if(method==='POST'&&id&&action==='retry-unknown-section'){
      if(body?.acknowledgeUnknownOutcome!==true)throw new HttpError(409,'composition_unknown_acknowledgment_required','Acknowledge that the earlier request may have completed unseen before retrying this section once.');
      if(['manualRecoveryOnly','interruptionAttemptId','reviewCurrentOnly'].some(key=>Object.hasOwn(body||{},key)))throw new HttpError(400,'invalid_composition_unknown_stream','Review one unknown section response at a time.');
      const attemptId=requireUuid(body?.attemptId,'attemptId'),baseRevisionId=requireUuid(body?.baseRevisionId,'baseRevisionId'),reviewId=requireUuid(body?.reviewId,'reviewId');
      const reason=needText(body?.reason,'Retry reason',2000),expectedStateSha256=body?.expectedStateSha256;
      if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||''))throw new HttpError(400,'invalid_composition_unknown_stream','Use the exact saved run state for this retry decision.');
      if(typeof compositionEvidence?.readEvent!=='function')throw new HttpError(503,'composition_receipt_unavailable','Authenticated section receipts are unavailable.');
      let startedReceipt,unknownReceipt;
      try{[startedReceipt,unknownReceipt]=await Promise.all([
        compositionEvidence.readEvent({runId:id,attemptId,eventType:'started'}),
        compositionEvidence.readEvent({runId:id,attemptId,eventType:'outcome_unknown'})
      ]);}catch{throw new HttpError(409,'composition_receipt_unavailable','The saved request receipts could not be authenticated.');}
      if(!startedReceipt||!unknownReceipt)throw new HttpError(409,'composition_receipt_unavailable','Both the saved start and unknown-response receipts are required.');
      const recorded=await repo.recordCompositionUnknownStreamDecision({songId,id,attemptId,baseRevisionId,reviewId,
        expectedStateSha256,startedReceipt,unknownReceipt,reason,engineeringDecision:engineeringFixture});
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,acknowledgeUnknownOutcome:true,
        recoveryStateSha256:recorded.stateSha256,unknownStreamDecisionId:recorded.decision.id,
        unknownStreamStartedReceipt:startedReceipt,unknownStreamUnknownReceipt:unknownReceipt});
      if(!claimed)throw new HttpError(409,'composition_unknown_stream_unavailable','The saved section cannot be retried in its current state.');
      void start(claimed,{unknownSectionRetry:{decisionId:recorded.decision.id,decisionSha256:recorded.decision.decisionSha256,sourceAttemptId:recorded.decision.attemptId,stage:recorded.decision.stage,occurrenceId:recorded.decision.occurrenceId}}).catch(()=>{});
      return {status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state)),decision:recorded.decision}};
    }
    if(method==='POST'&&id&&action==='reconcile-citations') {
      const fields=['expectedStateSha256','baseRevisionId','reviewId','sourceAttemptId','failedRepairAttemptId','decisionId','decisionSha256','recoveryAttemptId'];
      if(!body||Object.keys(body).length!==fields.length||Object.keys(body).some(key=>!fields.includes(key))
        ||!['expectedStateSha256','decisionSha256'].every(key=>/^[a-f0-9]{64}$/.test(body[key]||'')))
        throw new HttpError(400,'invalid_composition_citation_recovery','Use the exact saved citation result and its separate zero-call recovery action.');
      for(const key of fields.filter(key=>!key.endsWith('Sha256')))requireUuid(body[key],key);
      const retained=await repo.getCompositionRun(songId,id);if(!retained)throw new HttpError(404,'not_found','Composition run was not found.');
      const eligibility=await citationRepairEligibility(retained,{repo,evidenceStore:compositionEvidence});
      if(eligibility.status!=='reconcilable')throw new HttpError(409,eligibility.reason?.code||'composition_citation_recovery_unavailable',eligibility.reason?.message||'An authenticated completed citation result is required.');
      if(stableJson(body)!==stableJson(eligibility.candidate))throw new HttpError(409,'stale_composition_recovery','The saved citation result or its decision changed. Reload before recovering it.');
      const recovery=await import('./composition-citation-repair-recovery.mjs');
      const proof=await recovery.readCompositionCitationReconciliationProof({run:retained,evidenceStore:compositionEvidence});
      recovery.validateCompositionCitationReceiptReconciliation({run:retained,...body,...proof});
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,recoveryStateSha256:body.expectedStateSha256,
        baseRevisionId:body.baseRevisionId,reviewId:body.reviewId,citationReceiptReconciliation:{...body,...proof}});
      if(!claimed)throw new HttpError(409,'composition_citation_recovery_unavailable','The saved citation result cannot be recovered in this state.');
      void start(claimed,{citationReceiptReconciliation:{...body}}).catch(()=>{});
      return{status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state))}};
    }
    if(method==='POST'&&id&&action==='repair-citations') {
      const allowed=['expectedStateSha256','baseRevisionId','reviewId','sourceAttemptId','failedRepairAttemptId','reason','resumeSelection'];
      if(Object.keys(body||{}).some(key=>!allowed.includes(key))||!/^[a-f0-9]{64}$/.test(body?.expectedStateSha256||''))
        throw new HttpError(400,'invalid_composition_citation_recovery','Use the exact saved review and separate citation-only action.');
      const baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId'),reviewId=requireUuid(body.reviewId,'reviewId');
      const sourceAttemptId=requireUuid(body.sourceAttemptId,'sourceAttemptId'),failedRepairAttemptId=requireUuid(body.failedRepairAttemptId,'failedRepairAttemptId');
      const reason=needText(body.reason,'Citation repair reason',2000);
      if(typeof compositionEvidence?.readEventReadOnly!=='function')throw new HttpError(503,'composition_receipt_unavailable','Authenticated citation receipts are unavailable.');
      if(body.resumeSelection!==undefined){
        const selection=body.resumeSelection;
        if(!selection||typeof selection!=='object'||Array.isArray(selection)
          ||Object.keys(selection).length!==3||Object.keys(selection).some(key=>!['decisionId','decisionSha256','recoveryAttemptId'].includes(key))
          ||!/^[a-f0-9]{64}$/.test(selection.decisionSha256||''))
          throw new HttpError(400,'invalid_composition_citation_recovery','Resume only the exact saved unstarted citation selection.');
        const resumeSelection={decisionId:requireUuid(selection.decisionId,'decisionId'),decisionSha256:selection.decisionSha256,
          recoveryAttemptId:requireUuid(selection.recoveryAttemptId,'recoveryAttemptId')};
        const retained=await repo.getCompositionRun(songId,id);if(!retained)throw new HttpError(404,'not_found','Composition run was not found.');
        const recovery=await import('./composition-citation-repair-recovery.mjs');
        const candidate={expectedStateSha256:body.expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,resumeSelection};
        const proof=await recovery.readCompositionCitationUnstartedSelectionProof({run:retained,evidenceStore:compositionEvidence});
        recovery.validateCompositionCitationUnstartedSelection({run:retained,...candidate,...proof});
        const claimed=await repo.claimUnstartedCompositionCitationRecovery({songId,id,...candidate,proof});
        if(!claimed)throw new HttpError(409,'composition_citation_recovery_unavailable','The saved citation selection is not an expired, authenticated unstarted request.');
        void start(claimed).catch(()=>{});
        return{status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state))}};
      }
      const [sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,...tombstones]=await Promise.all([
        compositionEvidence.readEventReadOnly({runId:id,attemptId:sourceAttemptId,eventType:'completed'}),
        compositionEvidence.readEventReadOnly({runId:id,attemptId:failedRepairAttemptId,eventType:'started'}),
        compositionEvidence.readEventReadOnly({runId:id,attemptId:failedRepairAttemptId,eventType:'failed'}),
        compositionEvidence.readEventReadOnly({runId:id,attemptId:failedRepairAttemptId,eventType:'completed'}),
        ...['validation_failed','failed','outcome_unknown'].map(eventType=>compositionEvidence.readEventReadOnly({runId:id,attemptId:sourceAttemptId,eventType})),
        ...['validation_failed','outcome_unknown'].map(eventType=>compositionEvidence.readEventReadOnly({runId:id,attemptId:failedRepairAttemptId,eventType}))
      ]);
      if(!sourceReceipt||!failedStartedReceipt||!failedReceipt||failedCompletedReceipt||tombstones.some(Boolean))
        throw new HttpError(409,'composition_receipt_unavailable','The exact completed review and output-free failed citation receipts are required.');
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,citationRepairOnly:true,recoveryStateSha256:body.expectedStateSha256,
        baseRevisionId,reviewId,citationRepairSelection:{sourceAttemptId,failedRepairAttemptId,reason,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,sourceTombstones:tombstones.slice(0,3),failedTombstones:tombstones.slice(3)}});
      if(!claimed)throw new HttpError(409,'composition_citation_recovery_unavailable','The saved citations cannot be repaired in this state.');
      void start(claimed).catch(()=>{});
      return{status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state))}};
    }
    if(method==='POST'&&id&&action==='recover-saved-review') {
      const fields=['expectedStateSha256','baseRevisionId','reviewId','sourceAttemptId'];
      if(!body||Object.keys(body).length!==fields.length||Object.keys(body).some(key=>!fields.includes(key))
        ||!/^[a-f0-9]{64}$/.test(body.expectedStateSha256||''))
        throw new HttpError(400,'invalid_composition_assessment_recovery','Use the exact saved review and current approved Plan.');
      const sourceAttemptId=requireUuid(body.sourceAttemptId,'sourceAttemptId');
      // SQL reconstructs the completed response under the current Song/run lock.
      // No inference executor is entered, even if deterministic cleanup fails.
      const recovered=await repo.recoverCompositionAssessmentReceipt({songId,id,expectedStateSha256:body.expectedStateSha256,
        baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),reviewId:requireUuid(body.reviewId,'reviewId'),sourceAttemptId});
      if(recovered.status==='running')void start(recovered,{assessmentReceiptRecovery:{sourceAttemptId,compositionSha256:recovered.state.compositionSha256}}).catch(()=>{});
      return{status:recovered.status==='running'?202:200,body:{run:compositionProgress(recovered),stateSha256:sha256Hex(stableJson(recovered.state))}};
    }
    if(method==='POST'&&id&&action==='review') {
      if(!/^[a-f0-9]{64}$/.test(body?.expectedStateSha256||''))throw new HttpError(400,'invalid_composition_review','Review the exact saved arrangement before continuing.');
      if(['manualRecoveryOnly','interruptionAttemptId','acknowledgeUnknownOutcome'].some(key=>Object.hasOwn(body||{},key)))throw new HttpError(400,'invalid_composition_review','Saved-arrangement review cannot authorize a section retry or automatic correction.');
      if(body.factualReviewOnly!==undefined&&body.factualReviewOnly!==true
        ||(body.factualReviewOnly===true)!==Object.hasOwn(body,'factualReviewSource'))
        throw new HttpError(400,'invalid_composition_review','Factual re-review requires its explicit unchanged-score source selection.');
      let factualReviewSource;
      if(body.factualReviewOnly===true){
        const source=body.factualReviewSource,fields=['sourceAssessmentAttemptId','sourceCitationRepairAttemptId','sourceReportSha256','sourceCitationDecisionId'];
        if(!source||typeof source!=='object'||Array.isArray(source)||Object.keys(source).length!==fields.length
          ||Object.keys(source).some(key=>!fields.includes(key))||!/^[a-f0-9]{64}$/.test(source.sourceReportSha256||''))
          throw new HttpError(400,'invalid_composition_review','Re-review only the exact saved assessment and unchanged score.');
        factualReviewSource={sourceAssessmentAttemptId:requireUuid(source.sourceAssessmentAttemptId,'sourceAssessmentAttemptId'),
          sourceCitationRepairAttemptId:requireUuid(source.sourceCitationRepairAttemptId,'sourceCitationRepairAttemptId'),
          sourceReportSha256:source.sourceReportSha256,sourceCitationDecisionId:requireUuid(source.sourceCitationDecisionId,'sourceCitationDecisionId')};
      }
      const baseRevisionId=requireUuid(body?.baseRevisionId,'baseRevisionId'),reviewId=requireUuid(body?.reviewId,'reviewId');
      const reason=needText(body?.reason,'Review reason',2000);
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,reviewCurrentOnly:true,recoveryStateSha256:body.expectedStateSha256,reviewReason:reason,baseRevisionId,reviewId,...(factualReviewSource?{factualReviewSource}:{})});
      if(!claimed)throw new HttpError(409,'composition_review_unavailable','The saved arrangement cannot be reviewed in its current state.');
      void start(claimed).catch(()=>{});
      return {status:202,body:{run:claimed,stateSha256:sha256Hex(stableJson(claimed.state))}};
    }
    if(method==='POST'&&id&&action==='resume') {
      if(body?.manualRecoveryOnly!==undefined&&typeof body.manualRecoveryOnly!=='boolean')throw new HttpError(400,'invalid_composition_recovery_mode','Choose a valid composition recovery mode.');
      const acknowledgeUnknownOutcome=body?.acknowledgeUnknownOutcome===true;
      const hasInterruptionAttempt=body?.interruptionAttemptId!==undefined&&body?.interruptionAttemptId!==null;
      const hasInterruptionDetails=['expectedStateSha256','currentStateSha256','reason','engineeringDecision'].some(key=>Object.hasOwn(body||{},key));
      let interruptionDecision=null;
      if(hasInterruptionAttempt){
        if(!acknowledgeUnknownOutcome)throw new HttpError(409,'composition_interruption_acknowledgment_required','Confirm the unknown outcome before retrying this interrupted section.');
        if(body.expectedStateSha256!==undefined&&body.currentStateSha256!==undefined&&body.expectedStateSha256!==body.currentStateSha256)throw new HttpError(400,'invalid_composition_interruption_decision','Use one exact saved run-state hash.');
        if(body.engineeringDecision!==undefined&&typeof body.engineeringDecision!=='boolean')throw new HttpError(400,'invalid_composition_interruption_decision','engineeringDecision must be boolean.');
        if(body.engineeringDecision===true&&!engineeringFixture)throw new HttpError(400,'invalid_engineering_decision','Test decisions are available only on engineering Songs.');
        if(typeof repo.recordCompositionInterruptionDecision!=='function')throw new HttpError(503,'composition_interruption_unavailable','The interruption decision service is unavailable.');
        const attemptId=requireUuid(body.interruptionAttemptId,'interruptionAttemptId');
        const expectedStateSha256=body.expectedStateSha256??body.currentStateSha256;
        if(body.manualRecoveryOnly!==undefined&&body.recoveryStateSha256!==expectedStateSha256)throw new HttpError(409,'stale_composition_recovery','The interruption and recovery mode must identify the same saved run state.');
        if(typeof compositionEvidence?.readEvent!=='function')throw new HttpError(503,'composition_receipt_unavailable','Authenticated local interruption receipts are unavailable.');
        let startedReceipt,failedReceipt;
        try{
          [startedReceipt,failedReceipt]=await Promise.all([
            compositionEvidence.readEvent({runId:id,attemptId,eventType:'started'}),
            compositionEvidence.readEvent({runId:id,attemptId,eventType:'failed'})
          ]);
        }catch{throw new HttpError(409,'composition_receipt_unavailable','The saved start or failure receipt could not be authenticated.');}
        if(!startedReceipt||!failedReceipt)throw new HttpError(409,'composition_receipt_unavailable','Both authenticated local interruption receipts are required.');
        interruptionDecision=await repo.recordCompositionInterruptionDecision({
          songId,id,expectedStateSha256,attemptId,startedReceipt,failedReceipt,
          reason:body.reason,engineeringDecision:engineeringFixture||body.engineeringDecision===true
        });
      }else if(hasInterruptionDetails){
        throw new HttpError(400,'invalid_composition_interruption_decision','Supply interruptionAttemptId with the exact run-state hash and deliberate acknowledgment.');
      }
      const claimed=await repo.claimCompositionRun({songId,id,resume:true,acknowledgeUnknownOutcome,...(body?.manualRecoveryOnly!==undefined?{manualRecoveryOnly:body.manualRecoveryOnly,recoveryStateSha256:interruptionDecision?.stateSha256??body.recoveryStateSha256}:{})});
      if(claimed)void start(claimed).catch(()=>{});
      const savedRun=claimed||await repo.getCompositionRun(songId,id);
      const stateSha256=savedRun?.state?sha256Hex(stableJson(savedRun.state)):null;
      return {status:202,body:{run:savedRun,...(stateSha256?{stateSha256}:{}),...(interruptionDecision?{interruptionDecision:interruptionDecision.decision}: {})}};
    }
  }
  throw new HttpError(405,'method_not_allowed','This action is not available for this resource.');
}
