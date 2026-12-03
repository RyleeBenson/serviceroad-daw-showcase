import {buildFreshCompositionMotifRepair,authenticateFreshCompositionMotifCorrection} from './composition-fresh-motif-repair.mjs';
import { compositionAuthoringContractVersion } from './composition-prompt-contract.mjs';
import { compositionPaletteInstructions, compositionUnitInstructions, validateCompositionPalette, compileAuthoredCompositionUnit, compositionMotifAuthoringContext, isCompositionMotifWireFailure } from './composition-authoring-engine.mjs';
import { musicalIntentInstructions, compositionAuthoringMusicalPlanningContext } from './musical-planning-context.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import {buildCompositionPlanConformanceRequest,deriveCompositionPlanConformanceRequirements,validateCompositionPlanConformanceAssessment,validateCompositionPlanConformanceResponse} from './composition-plan-conformance.mjs';
import {compileCompositionEventIdentities} from './composition-event-identities.mjs';
import {compositionIdentityAndRhythmContract,compositionPatternTimingContract} from './composition-authoring-contract.mjs';
import {validateUnitSourceLocks} from './composition-unit-source-locks.mjs';
import {musicalReferenceContext} from './music-reference-context.mjs';
import {loadCompositionUnitPromptContext} from './composition-run-context.mjs';
import {compositionUnitResponseSchema} from './composition-response-schema.mjs';
import {compositionEvidenceStore} from './composition-evidence-store.mjs';
import { HttpError, newId, sha256Hex, stableJson } from './domain.mjs';
import { invokePhaseALuna } from './phase-a-provider.mjs';
import * as repository from './phase-a-repository.mjs';
import { beginCoproducerRequest, saveCoproducerProposal } from './coproducer-repository.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';
import { expandCompositionPatterns, normalizeCompositionUnitRationals } from './composition-patterns.mjs';
import {buildCompositionMotifRepairRequest,applyCompositionMotifRepair,rebaseCompositionMotifRepair,isCompositionMotifMetadataFailure} from './composition-motif-repair.mjs';
import {buildCompositionMotifCoverageRepairRequest,applyCompositionMotifCoverageRepair} from './composition-motif-coverage-repair.mjs';
import {compileCompositionBoundaryReceipts} from './composition-boundary-receipts.mjs';
import {reorderCompositionUnitEntryVoiceV3} from './composition-entry-voice.mjs';
import {validateCompositionInterruptionDecision} from './composition-interruption-recovery.mjs';
import {compositionUnknownStreamAttachmentDigest,compositionUnknownStreamDecisionDigest,validateCompositionUnknownStreamAttachment,validateCompositionUnknownStreamDecision,validateCompositionUnknownStreamCompletedReceipt} from './composition-unknown-stream-recovery.mjs';
import {compositionCurrentReviewStage,validateCompositionCurrentReviewSelection,resolveCompositionPlanConformanceStages,isCompositionFactualReviewSelection,compositionCurrentReviewPromptEncodingVersion} from './composition-review-current.mjs';
import {materializeReviewedCompositionRoot} from './composition-reviewed-root.mjs';
import {getCompositionContinuationRecoverySourceOptions,validateCompositionContinuationRecoveryHistory} from './composition-continuation-recovery.mjs';



function evidenceSummary(evidence){
  if(!evidence||typeof evidence!=='object')return null;
  const summary={};
  for(const key of ['correlationId','requestSha256','requestedModel','deployment','reasoningEffort','responseStream','streamEventCount','terminalSequenceNumber','maxOutputTokens','startedAt','dispatchedAt','completedAt','httpStatus','providerRequestId','responseId','model','resolvedModel','resolvedModelVersion','deploymentVerifiedAt','status','outcome']){
    const value=evidence[key];if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')summary[key]=value;
  }
  const usage=evidence.usage;
  if(usage&&typeof usage==='object'){
    const compact={};
    for(const [target,...aliases] of [['inputTokens','input_tokens','inputTokens'],['outputTokens','output_tokens','outputTokens'],['totalTokens','total_tokens','totalTokens'],['cachedInputTokens','cached_input_tokens','cachedInputTokens'],['reasoningTokens','reasoning_tokens','reasoningTokens']]){
      const value=aliases.map(key=>usage[key]).find(item=>Number.isFinite(item));if(value!==undefined)compact[target]=value;
    }
    const inputDetails=usage.input_tokens_details||usage.inputTokensDetails,outputDetails=usage.output_tokens_details||usage.outputTokensDetails;
    if(compact.cachedInputTokens===undefined&&Number.isFinite(inputDetails?.cached_tokens??inputDetails?.cachedTokens))compact.cachedInputTokens=inputDetails.cached_tokens??inputDetails.cachedTokens;
    if(compact.reasoningTokens===undefined&&Number.isFinite(outputDetails?.reasoning_tokens??outputDetails?.reasoningTokens))compact.reasoningTokens=outputDetails.reasoning_tokens??outputDetails.reasoningTokens;
    if(Object.keys(compact).length)summary.usage=compact;
  }
  const incomplete=evidence.incompleteDetails;
  if(incomplete&&typeof incomplete==='object'&&typeof incomplete.reason==='string')summary.incompleteReason=incomplete.reason.slice(0,240);
  const providerError=evidence.providerError;
  if(providerError&&typeof providerError==='object'){
    summary.providerError={};
    if(typeof providerError.code==='string')summary.providerError.code=providerError.code.slice(0,160);
    if(typeof providerError.message==='string')summary.providerError.message=providerError.message.slice(0,640);
  }
  if(evidence.output!==undefined)summary.providerOutputSha256=sha256Hex(stableJson(evidence.output));
  return summary;
}
function evidenceReference(runId,attemptId){return {runId,attemptId,store:'composition-provider-evidence',localEvents:[],providerAttemptEventIds:[]};}
function compactAttempt(attempt,{retainOutput=false,resolvedByAttemptId=null}={}){
  if(attempt.evidence!==undefined){attempt.evidenceSummary=evidenceSummary(attempt.evidence);delete attempt.evidence;}
  if(attempt.output!==undefined){attempt.outputSha256=sha256Hex(stableJson(attempt.output));if(resolvedByAttemptId)attempt.resolvedByAttemptId=resolvedByAttemptId;if(!retainOutput)delete attempt.output;}
}
function providerAttemptUsage(attempt){
  return {attemptId:attempt.id,stage:attempt.stage,attempt:attempt.attempt,status:attempt.status,...(attempt.completedAt?{completedAt:attempt.completedAt}:{}),...(attempt.validationFailed?{validationFailed:true}:{}),...(attempt.recoveredFromLocalReceipt?{recoveredFromLocalReceipt:true}:{}),...(attempt.revalidatedRetainedOutput?{revalidatedRetainedOutput:true}:{}),...(attempt.outputSha256?{outputSha256:attempt.outputSha256}:{}),...(attempt.error?{error:{code:attempt.error.code,message:String(attempt.error.message||'').slice(0,640)}}:{}),...(attempt.evidenceSummary?{evidence:attempt.evidenceSummary}:{}),...(attempt.evidenceRef?{evidenceRef:attempt.evidenceRef}:{})};
}
const inflight = new Map();
export function observeCompositionRunEvent(event) {
  process.stderr.write(`composition_run_event=${JSON.stringify(event)}\n`);
}
function runObserver(run,observe=observeCompositionRunEvent){
  return (event,details={})=>{try{Promise.resolve(observe({at:new Date().toISOString(),runId:run.id,songId:run.songId,event,...details})).catch(()=>{});}catch{/* Diagnostics must not change saved work or provider behavior. */}};
}

function resolveManualRecoveryMode(state){
  const selection=state.manualRecoveryMode;
  if(selection==null)return false;
  if(!selection||typeof selection!=='object'||Array.isArray(selection)
    ||!['manual_only','automatic'].includes(selection.mode)
    ||typeof selection.selectedAt!=='string'||!Number.isFinite(Date.parse(selection.selectedAt))
    ||new Date(selection.selectedAt).toISOString()!==selection.selectedAt
    ||typeof selection.sourceStateSha256!=='string'||!/^[0-9a-f]{64}$/.test(selection.sourceStateSha256)){
    throw new HttpError(409,'composition_manual_recovery_unavailable','The saved section-recovery mode is malformed.');
  }
  const history=state.manualRecoveryDecisions;
  if(!Array.isArray(history)||!history.length||stableJson(history.at(-1))!==stableJson(selection)){
    throw new HttpError(409,'composition_manual_recovery_unavailable','The saved section-recovery mode has no matching immutable decision record.');
  }
  if(selection.mode==='automatic')return false;
  if(typeof selection.decisionId!=='string'||!selection.decisionId){
    throw new HttpError(409,'composition_manual_recovery_unavailable','The manual-only review does not select one kept correction.');
  }
  const decisions=state.unitRecoveryDecisions||[];
  const attachments=state.unitRecoveryAttachments||[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments)){
    throw new HttpError(409,'composition_manual_recovery_unavailable','Saved section-correction history is malformed.');
  }
  const selected=decisions.find(item=>item?.id===selection.decisionId);
  if(!selected||selected.status!=='kept'||selected.source?.replacesExistingUnit!==true){
    throw new HttpError(409,'composition_manual_recovery_unavailable','The manual-only review no longer identifies one kept replacement.');
  }
  const attachedIds=new Set(attachments.map(item=>item?.decisionId).filter(id=>typeof id==='string'));
  const keptUnattached=decisions.filter(item=>item?.status==='kept'&&!attachedIds.has(item.id));
  const selectedAttached=attachedIds.has(selection.decisionId);
  if(selectedAttached ? keptUnattached.length!==0
    : keptUnattached.length!==1||keptUnattached[0]?.id!==selection.decisionId){
    throw new HttpError(409,'composition_manual_recovery_unavailable','Manual-only review requires exactly its selected kept correction to remain unattached.');
  }
  return true;
}

function interruptionAttachmentDigest(attachment){
  const {attachmentSha256:_ignored,...core}=attachment;
  return sha256Hex(stableJson(core));
}

function interruptionDecisionDigest(decision){
  const {decisionSha256:_ignored,...core}=decision;
  return sha256Hex(stableJson(core));
}

function validateInterruptionAttachments(run){
  const state=run?.state||{};
  const attachments=state.interruptionAttachments??[];
  const decisions=state.interruptionDecisions??[];
  if(!Array.isArray(attachments)||!Array.isArray(decisions))throw new HttpError(409,'composition_interruption_unavailable','Saved interruption history is malformed.');
  const seenDecisions=new Set(),seenRetries=new Set();
  for(const attachment of attachments){
    const fields=['schemaVersion','decisionId','decisionSha256','sourceAttemptId','retryAttemptId','stage','occurrenceId','retryAttemptNumber','attachedAt','attachmentSha256'];
    if(!attachment||typeof attachment!=='object'||Array.isArray(attachment)||Object.keys(attachment).length!==fields.length||Object.keys(attachment).some(key=>!fields.includes(key))
      ||attachment.schemaVersion!==1||typeof attachment.decisionId!=='string'||typeof attachment.decisionSha256!=='string'
      ||typeof attachment.sourceAttemptId!=='string'||typeof attachment.retryAttemptId!=='string'||typeof attachment.stage!=='string'
      ||typeof attachment.occurrenceId!=='string'||!Number.isSafeInteger(attachment.retryAttemptNumber)||attachment.retryAttemptNumber<0
      ||typeof attachment.attachedAt!=='string'||!Number.isFinite(Date.parse(attachment.attachedAt))||new Date(attachment.attachedAt).toISOString()!==attachment.attachedAt
      ||typeof attachment.attachmentSha256!=='string'||attachment.attachmentSha256!==interruptionAttachmentDigest(attachment)){
      throw new HttpError(409,'composition_interruption_unavailable','A saved interruption retry attachment failed its immutable integrity check.');
    }
    if(seenDecisions.has(attachment.decisionId)||seenRetries.has(attachment.retryAttemptId))throw new HttpError(409,'composition_interruption_unavailable','A saved interruption decision or retry attempt was attached more than once.');
    seenDecisions.add(attachment.decisionId);seenRetries.add(attachment.retryAttemptId);
    const decision=decisions.find(item=>item?.id===attachment.decisionId);
    const sourceAttempt=state.attempts?.find(item=>item?.id===attachment.sourceAttemptId);
    const retryAttempt=state.attempts?.find(item=>item?.id===attachment.retryAttemptId);
    if(decision&&decision.decisionSha256!==interruptionDecisionDigest(decision))throw new HttpError(409,'composition_interruption_unavailable','A saved interruption decision failed its immutable integrity check.');
    if(!decision||decision.decisionSha256!==attachment.decisionSha256||decision.attemptId!==attachment.sourceAttemptId
      ||decision.stage!==attachment.stage||decision.occurrenceId!==attachment.occurrenceId
      ||!sourceAttempt||sha256Hex(stableJson(sourceAttempt))!==decision.attemptSha256
      ||!retryAttempt||retryAttempt.id===sourceAttempt.id||retryAttempt.stage!==attachment.stage||retryAttempt.attempt!==attachment.retryAttemptNumber){
      throw new HttpError(409,'composition_interruption_unavailable','A saved interruption retry attachment no longer matches its immutable decision and attempts.');
    }
  }
  return {attachments,decisions};
}

async function authenticatePendingInterruption(run,evidenceStore){
  const {attachments,decisions}=validateInterruptionAttachments(run);
  if(!decisions.length)return null;
  const unconsumed=decisions.filter(decision=>!attachments.some(attachment=>attachment.decisionId===decision?.id));
  if(!unconsumed.length)return null;
  const decision=unconsumed.at(-1);
  if(decision!==decisions.at(-1))throw new HttpError(409,'composition_interruption_unavailable','Only the last unconsumed interruption decision can authorize a retry.');
  if(typeof evidenceStore?.readEvent!=='function')throw new HttpError(409,'composition_interruption_receipt_unavailable','Authenticated local interruption receipts are unavailable.');
  let startedReceipt,failedReceipt;
  try{
    [startedReceipt,failedReceipt]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:decision.attemptId,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:decision.attemptId,eventType:'failed'})
    ]);
  }catch(error){throw new HttpError(409,'composition_interruption_receipt_unavailable',`The saved interruption receipts could not be verified: ${error.message}`);}
  if(!startedReceipt||!failedReceipt)throw new HttpError(409,'composition_interruption_receipt_unavailable','Both exact local started and failed receipts are required before retrying an interrupted section.');
  try{
    validateCompositionInterruptionDecision({run,decision,startedReceipt,failedReceipt,requirePersisted:true,allowClaimedRun:true});
  }catch(error){
    if(error instanceof HttpError)throw error;
    throw new HttpError(409,'composition_interruption_unavailable',`The persisted interruption decision is no longer valid: ${error.message}`);
  }
  return {decision,startedReceipt,failedReceipt};
}

async function authenticatePendingUnknownStream(run,evidenceStore){
  const state=run?.state||{};
  const decisions=state.unknownStreamDecisions??[];
  const attachments=state.unknownStreamAttachments??[];
  if(!Array.isArray(decisions)||!Array.isArray(attachments))throw new HttpError(409,'composition_unknown_stream_unavailable','Saved unknown-stream recovery history is malformed.');
  const seen=new Set();
  for(const attachment of attachments){
    const checked=validateCompositionUnknownStreamAttachment({run,attachment});
    if(seen.has(attachment.decisionId))throw new HttpError(409,'composition_unknown_stream_attachment_invalid','An unknown-stream decision was attached more than once.');
    seen.add(attachment.decisionId);
    if(!checked.valid)throw new HttpError(409,'composition_unknown_stream_attachment_invalid','A saved unknown-stream retry attachment is invalid.');
  }
  for(const decision of decisions){
    if(!decision||typeof decision.id!=='string'||seen.has(decision.id))continue;
    if(decision.decisionSha256!==compositionUnknownStreamDecisionDigest(decision))throw new HttpError(409,'composition_unknown_stream_unavailable','A saved unknown-stream decision failed its integrity check.');
  }
  const unconsumed=decisions.filter(decision=>!attachments.some(attachment=>attachment?.decisionId===decision?.id));
  if(!unconsumed.length)return null;
  const decision=unconsumed.at(-1);
  if(decision!==decisions.at(-1))throw new HttpError(409,'composition_unknown_stream_unavailable','Only the last unconsumed unknown-stream decision can authorize a retry.');
  if(typeof evidenceStore?.readEvent!=='function')throw new HttpError(409,'composition_unknown_stream_receipt_unavailable','Authenticated local unknown-stream receipts are unavailable.');
  let startedReceipt,unknownReceipt;
  try{
    [startedReceipt,unknownReceipt]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:decision.attemptId,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:decision.attemptId,eventType:'outcome_unknown'})
    ]);
  }catch(error){throw new HttpError(409,'composition_unknown_stream_receipt_unavailable',`The saved unknown-stream receipts could not be verified: ${error.message}`);}
  if(!startedReceipt||!unknownReceipt)throw new HttpError(409,'composition_unknown_stream_receipt_unavailable','Both exact local started and unknown-outcome receipts are required before retrying this section.');
  try{
    validateCompositionUnknownStreamDecision({run,decision,startedReceipt,unknownReceipt,requirePersisted:true,allowClaimedRun:true});
  }catch(error){
    if(error instanceof HttpError)throw error;
    throw new HttpError(409,'composition_unknown_stream_unavailable',`The persisted unknown-stream decision is no longer valid: ${error.message}`);
  }
  return {decision,startedReceipt,unknownReceipt};
}

export function startCompositionRun(run, options={}) {
  const observed=runObserver(run,options.observe);
  const pending=inflight.get(run.id);
  if(pending&&pending.leaseToken===run.leaseToken){observed('start_deduplicated');return pending.promise;}
  const blockedByPriorExecution=!!pending&&!options.citationReceiptReconciliation;
  observed('start');
  // Claim is already durable. Even a synchronous dispatch assertion or a later
  // import/clone failure must reach the same lease-bound terminal handler.
  const promise=Promise.resolve().then(()=>{
    if(blockedByPriorExecution)throw new HttpError(409,'composition_prior_execution_unresolved',
      'This new claim was not started because an earlier local execution for this run under another lease has not settled. Its provider outcome may be unresolved. No new inference was dispatched; review saved evidence before any recovery.');
    if(!options.savedResponseRecovery&&!options.citationReceiptReconciliation&&!options.assessmentReceiptRecovery)assertComposerDispatchEnabled();
    return executeCompositionRun(run,options);
  }).then(result=>{
    observed('execution_returned',{outcome:result?.failure?'failure':'completed',code:result?.failure?.code||null});
    return result;
  }).catch(async error=>{
    // executeCompositionRun checkpoints failures itself. If that checkpoint also
    // fails, read the newest SQL state under the same lease rather than writing
    // this stale input snapshot over attempts, units, or durable receipt pointers.
    const failure={code:typeof error?.code==='string'?error.code.slice(0,160):'composition_start_failed',
      message:typeof error?.message==='string'?error.message.slice(0,640):'The local composition executor ended unexpectedly. Saved provider evidence must be checked before recovery.',
      at:new Date().toISOString()};
    observed('execution_rejected',{code:failure.code});
    try{
      const failureRepo=options.repo??repository;
      if(typeof failureRepo.recordCompositionExecutionFailure!=='function')throw new Error('Lease-bound execution failure persistence is unavailable.');
      const saved=await failureRepo.recordCompositionExecutionFailure({songId:run.songId,id:run.id,leaseToken:run.leaseToken,failure});
      observed(saved?.recorded?'execution_failure_persisted':'execution_failure_not_current',{code:failure.code,...(saved?.reason?{reason:saved.reason}:{})});
      return{failure,failurePersisted:saved?.recorded===true};
    }catch(persistenceError){
      observed('execution_failure_persistence_failed',{code:failure.code,persistenceCode:persistenceError?.code||persistenceError?.name||'unknown'});
      return{failure,failurePersisted:false,failurePersistenceUncertain:true};
    }
  }).finally(()=>{if(inflight.get(run.id)?.promise===promise)inflight.delete(run.id);observed('finished');});
  // An unstarted claim must not displace or stop the older live executor. The
  // existing explicitly zero-call reconciliation path remains distinct.
  if(!blockedByPriorExecution)inflight.set(run.id,{leaseToken:run.leaseToken,promise});
  return promise;
}

/** Publish the already reviewed score through the existing lease-bound proposal transaction. */
async function finalizeReviewedCompositionProposal(run,{repo,begin,save,checkpoint=null}){
  const state=run.state,completedComposition=state.composition;
  if(!completedComposition||sha256Hex(stableJson(completedComposition))!==state.compositionSha256
    ||state.compositionTitle!==undefined&&completedComposition.title!==state.compositionTitle)
    throw new HttpError(409,'composition_title_mismatch','The reviewed complete composition no longer matches its saved score and title.');
  if(state.requiresPlanConformance&&(state.planConformance?.status!=='pass'
    ||state.planConformance.compositionSha256!==state.compositionSha256||state.planConformance.planSha256!==state.planSha256))
    throw new HttpError(409,'composition_plan_conformance_required','The exact current complete score needs a passing saved Plan-to-score review.');
  validateCompositionSourceLocks(completedComposition,state.planDocument.musicalPlan,state.references);
  const before=state.planDocument,after=materializeReviewedCompositionRoot({beforeDocument:before,composition:completedComposition,baseRevisionId:state.baseRevisionId});
  const request=await begin({songId:run.songId,baseRevisionId:state.baseRevisionId,message:'Compose the complete arrangement of my approved plan.',context:{kind:'song',id:run.songId}});
  if(!request?.thread||request.stale)throw new HttpError(409,'stale_plan_revision','The plan changed during composition. Completed work is saved for review.');
  const operation={type:'compose_reviewed_plan',runId:run.id,reviewId:run.reviewId,planSha256:state.planSha256,referenceSetSha256:state.referenceSetSha256,composition:completedComposition,compositionSha256:state.compositionSha256};
  const result=await save({songId:run.songId,threadId:request.thread.id,userMessageId:request.message.id,baseRevisionId:state.baseRevisionId,compiled:{summary:'Complete arrangement from the approved plan',rationale:'Every reviewed occurrence and required part is present; review the composition before keeping it.',assumptions:[],questions:[],warnings:[],operations:[operation],beforeDocument:before,afterDocument:after},assistantContent:'The full composition is ready to review. Keep it to make it your current music.',providerUsage:{attempts:state.attempts.map(providerAttemptUsage)},providerDeployment:'serviceroad-coproducer-luna',compositionRunLeaseToken:run.leaseToken});
  if(!result?.proposal)throw new HttpError(409,'stale_plan_revision','The plan changed before the composition could be offered. Your completed work is saved.');
  if(!result.compositionRunCompleted){
    if(checkpoint)await checkpoint('completed',result.proposal.id);
    else if(!await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status:'completed',proposalId:result.proposal.id}))
      throw new HttpError(409,'composition_cancelled','The reviewed composition no longer owns its run lease.');
  }
  return{composition:completedComposition,proposal:result.proposal};
}

export async function executeCompositionRun(run, {repo=repository,invoke=invokePhaseALuna,begin=beginCoproducerRequest,save=saveCoproducerProposal,validateUnit=null,assemble=null,evidenceStore=compositionEvidenceStore,reviewPlanConformance=null,observe=observeCompositionRunEvent,savedResponseRecovery=null,unknownSectionRetry=null,citationReceiptReconciliation=null,assessmentReceiptRecovery=null}={}) {
  const finalizeReviewedComposition=({run:reviewedRun})=>finalizeReviewedCompositionProposal(reviewedRun,{repo,begin,save});
  if(assessmentReceiptRecovery){
    const scope=assessmentReceiptRecovery,report=run.state?.planConformance;
    if(savedResponseRecovery||unknownSectionRetry||citationReceiptReconciliation||reviewPlanConformance
      ||run.status!=='running'||!run.leaseToken||run.proposalId
      ||report?.providerAttemptId!==scope.sourceAttemptId||report.compositionSha256!==scope.compositionSha256
      ||run.state.compositionSha256!==scope.compositionSha256||report.status!=='pass'
      ||!(report.citationNormalization?.contractVersion===1
        ||report.citationSanitization?.deduplicated?.length>0&&report.citationSanitization.removed?.length===0))
      throw new HttpError(409,'composition_assessment_recovery_invalid','The saved review no longer matches its authenticated cleanup and finalization claim.');
    // The locked recovery transaction already attached the exact completed
    // assessment. Finalization authenticates that report again at proposal save.
    // This branch cannot reach call(), invoke(), or a musical repair stage.
    return finalizeReviewedCompositionProposal(run,{repo,begin,save});
  }

  if(citationReceiptReconciliation){
    const {executeCompositionCitationReceiptReconciliation}=await import('./composition-citation-repair-recovery.mjs');
    return executeCompositionCitationReceiptReconciliation(run,{repo,evidenceStore,scope:citationReceiptReconciliation,finalizeReviewedComposition});
  }
  const completedCitationReviewTransition=run.state?.seedSource?.kind==='held_complete_draft_continuation'
    &&run.state?.citationRepairRecoveryMode&&run.state.reviewCurrentMode
    &&(run.state.compositionSha256!==run.state.citationRepairRecoveryMode.compositionSha256
      ||isCompositionFactualReviewSelection(run)&&run.state.reviewCurrentMode.factualReviewSource.sourceCitationDecisionId===run.state.citationRepairRecoveryMode.id);
  if((run.state?.citationRepairRecoveryMode||run.state?.citationRepairRecoveryDecisions!==undefined)&&!completedCitationReviewTransition){
    const {executeCompositionCitationRepairRecovery}=await import('./composition-citation-repair-recovery.mjs');
    return executeCompositionCitationRepairRecovery(run,{repo,invoke,evidenceStore,finalizeReviewedComposition});
  }
  if(!savedResponseRecovery)assertComposerDispatchEnabled();
  const observed=runObserver(run,observe);
  observed('preparing');
  const sectionOnlyScope=savedResponseRecovery||unknownSectionRetry;
  let scopedDispatches=0;
  // Verify the durable authorization and both local receipts against the
  // claimed run before cloning or mutating any run state.
  let interruptionAuthorization,unknownStreamAuthorization,savedResponseReceipt;
  try{
    interruptionAuthorization=await authenticatePendingInterruption(run,evidenceStore);
    unknownStreamAuthorization=await authenticatePendingUnknownStream(run,evidenceStore);
    if(unknownSectionRetry){
      const scope=unknownSectionRetry,decision=unknownStreamAuthorization?.decision;
      if(savedResponseRecovery||interruptionAuthorization||!decision||scope.decisionId!==decision.id
        ||scope.decisionSha256!==decision.decisionSha256||scope.sourceAttemptId!==decision.attemptId
        ||scope.stage!==decision.stage||scope.occurrenceId!==decision.occurrenceId)
        throw new HttpError(409,'composition_unknown_section_scope_invalid','The exact one-section retry authorization is no longer available.');
    }
    // This internal scope grants receipt consumption only. Re-authenticate it
    // against durable history so a restarted worker cannot reinterpret it as
    // permission for another section or a conformance/provider request.
    if(savedResponseRecovery){
      const scope=savedResponseRecovery;
      const attachment=run.state.unknownStreamAttachments?.find(item=>item.retryAttemptId===scope.attemptId);
      if(!attachment||attachment.stage!==scope.stage||attachment.occurrenceId!==scope.occurrenceId
        ||attachment.attachmentSha256!==scope.attachmentSha256||interruptionAuthorization||unknownStreamAuthorization)
        throw new HttpError(409,'composition_saved_response_scope_invalid','The exact saved response recovery scope is no longer available.');
      const [sourceStartedReceipt,sourceUnknownReceipt,retryStartedReceipt,completedReceipt]=await Promise.all([
        evidenceStore.readEvent({runId:run.id,attemptId:attachment.sourceAttemptId,eventType:'started'}),
        evidenceStore.readEvent({runId:run.id,attemptId:attachment.sourceAttemptId,eventType:'outcome_unknown'}),
        evidenceStore.readEvent({runId:run.id,attemptId:scope.attemptId,eventType:'started'}),
        evidenceStore.readEvent({runId:run.id,attemptId:scope.attemptId,eventType:'completed'})
      ]);
      validateCompositionUnknownStreamCompletedReceipt({run,attachment,sourceStartedReceipt,sourceUnknownReceipt,retryStartedReceipt,completedReceipt});
      savedResponseReceipt=completedReceipt.payload;
    }
    if(interruptionAuthorization&&unknownStreamAuthorization)throw new HttpError(409,'composition_interruption_unavailable','A run cannot mix failed-request and unknown-stream retry decisions.');
  }
  catch(error){
    const failure={code:error.code||'composition_interruption_unavailable',message:error.message,at:new Date().toISOString()};
    const state=structuredClone(run.state);state.failure=failure;
    try{
      const checkpointed=await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status:'review_required'});
      if(!checkpointed)return {failure:{code:'composition_cancelled',message:'Interruption recovery was rejected after the run lease changed; no newer run state was overwritten.',at:new Date().toISOString()}};
    }catch(checkpointError){
      return {failure:{...failure,checkpointError:String(checkpointError?.message||checkpointError).slice(0,640)}};
    }
    return {failure};
  }
  const module = validateUnit && assemble ? null : await import('./composition-v3.mjs');
  validateUnit ||= module.validateCompositionUnitV3; assemble ||= module.assembleCompositionV3;
  const state=structuredClone(run.state), plan=state.planDocument.musicalPlan;
  const manualRecoveryReceipts=[],continuationSources=[];
  const musicalReferences=musicalReferenceContext(state.references);
  let manualOnly=false,reviewCurrentOnly=false;
  const getContinuationSource=seedSource=>repo.getCompositionContinuationSource(run.songId,seedSource.sourceRunId,
    getCompositionContinuationRecoverySourceOptions(seedSource));
  const validateHeldDraftHistory=(source,allowUnattachedDecisionId=null)=>{
    // A just-attached correction still retains its preceding review until the
    // exact new score is reviewed. Authenticate all musical state separately
    // from that deliberately stale conformance snapshot.
    const history=validateCompositionContinuationRecoveryHistory({run:{...run,state},...source,
      allowUnattachedDecisionId,verifyCurrentComposition:false});
    if(stableJson(history.units)!==stableJson(state.units)
      ||stableJson(history.current.composition)!==stableJson(state.composition)
      ||history.current.compositionSha256!==state.compositionSha256
      ||sha256Hex(stableJson(state.composition))!==state.compositionSha256){
      throw new HttpError(409,'composition_held_draft_review_changed','The held draft must match its authenticated imported score and exact kept-correction history.');
    }
    return history;
  };
  const checkpoint=async(status='running',proposalId=null)=>{
    const details={status,units:state.units.length,stage:state.attempts.at(-1)?.stage||null};
    observed('checkpoint_started',details);
    let saved;
    try{saved=await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status,proposalId});}
    catch(error){observed('checkpoint_failed',{...details,code:error.code||error.name||'checkpoint_failed'});throw error;}
    observed(saved?'checkpoint_saved':'checkpoint_rejected',details);
    if(!saved)throw new HttpError(409,'composition_cancelled','Composition was cancelled or claimed by another worker.');
  };
  const recordAttemptEvent=async(entry,attemptNumber,eventType,payload)=>{
    try{await evidenceStore.append({runId:run.id,attemptId:entry.id,eventType,payload});}
    catch(receiptError){
      // A started receipt must succeed before dispatch. Once a response exists,
      // preserve that exact completion in the established SQL event store even
      // if Blob persistence fails; then hold instead of doing any further work.
      if(eventType!=='completed')throw receiptError;
      let stored,sqlError;
      try{
        stored=await repo.recordCompositionProviderAttempt?.({songId:run.songId,runId:run.id,attemptId:entry.id,stage:entry.stage,attemptNumber,eventType,payload});
        if(!stored?.id)throw new Error('SQL did not confirm the completed provider event.');
      }catch(error){sqlError=error;}
      entry.evidenceRef||=evidenceReference(run.id,entry.id);
      if(stored?.id){entry.evidenceRef.providerAttemptEventIds||=[];if(!entry.evidenceRef.providerAttemptEventIds.includes(stored.id))entry.evidenceRef.providerAttemptEventIds.push(stored.id);}
      // Do not claim a Blob hash/reference, validation result, or compaction
      // safety for a receipt that could not be persisted. Keep the full output
      // in the failure checkpoint as well, including when both stores failed.
      entry.output=payload.output;entry.evidence=payload.evidence;entry.evidenceDurablyReconciled=false;
      entry.status='failed';
      entry.error={code:'composition_completion_persistence_failed',message:sqlError
        ?'The provider finished, but neither receipt store confirmed its response. Composition is paused; the exact response needs to be saved before any new request.'
        :'The provider response is saved in SQL, but its durable Blob receipt could not be saved. Composition is paused for receipt recovery.'};
      throw new HttpError(503,entry.error.code,entry.error.message,{output:payload.output,evidence:payload.evidence,retainedInSql:!sqlError,persistenceFailures:{receipt:receiptError.message,...(sqlError?{shared:sqlError.message}:{})}});
    }
    entry.evidenceRef||=evidenceReference(run.id,entry.id);
    const payloadSha256=sha256Hex(stableJson(payload));
    entry.evidenceRef.localEvents||=[];
    if(!entry.evidenceRef.localEvents.some(event=>event.eventType===eventType&&event.payloadSha256===payloadSha256))entry.evidenceRef.localEvents.push({eventType,payloadSha256});
    const stored=await repo.recordCompositionProviderAttempt?.({songId:run.songId,runId:run.id,attemptId:entry.id,stage:entry.stage,attemptNumber,eventType,payload});
    if(stored?.id){entry.evidenceRef.providerAttemptEventIds||=[];if(!entry.evidenceRef.providerAttemptEventIds.includes(stored.id))entry.evidenceRef.providerAttemptEventIds.push(stored.id);}
    if(eventType==='completed')entry.evidenceDurablyReconciled=true;
    return stored;
  };
  const attachStage=stage=>{
    const attempts=state.attempts.filter(attempt=>attempt.stage===stage);
    const completed=[...attempts].reverse().find(attempt=>attempt.status==='completed');
    if(!completed)return;
    for(const attempt of attempts){
      if(attempt===completed&&attempt.evidenceDurablyReconciled)compactAttempt(attempt);
      else if(attempt.validationFailed&&attempt.evidenceDurablyReconciled)compactAttempt(attempt,{resolvedByAttemptId:completed.id});
    }
  };
  const compactPreviouslyAttachedStages=async()=>{
    const attached=attempt=>attempt.stage==='shared_palette'?!!state.palette:attempt.stage.startsWith('occurrence:')&&state.units.some(unit=>unit.occurrenceId===attempt.stage.slice('occurrence:'.length));
    for(const attempt of state.attempts){
      if(!attached(attempt)||attempt.status!=='completed'||attempt.validationFailed||attempt.output===undefined||attempt.evidence===undefined)continue;
      const payload={evidence:attempt.evidence,output:attempt.output};
      try{
        let retained=await evidenceStore.recover({runId:run.id,attemptId:attempt.id});
        if(!retained){await evidenceStore.append({runId:run.id,attemptId:attempt.id,eventType:'completed',payload});retained=await evidenceStore.recover({runId:run.id,attemptId:attempt.id});}
        if(!retained||stableJson(retained)!==stableJson(payload)){attempt.evidenceCompactionBlocked='local_receipt_mismatch';continue;}
        const stored=await repo.recordCompositionProviderAttempt?.({songId:run.songId,runId:run.id,attemptId:attempt.id,stage:attempt.stage,attemptNumber:Number.isSafeInteger(attempt.attempt)?attempt.attempt:0,eventType:'completed',payload});
        attempt.evidenceRef||=evidenceReference(run.id,attempt.id);
        const payloadSha256=sha256Hex(stableJson(payload));attempt.evidenceRef.localEvents||=[];
        if(!attempt.evidenceRef.localEvents.some(event=>event.eventType==='completed'&&event.payloadSha256===payloadSha256))attempt.evidenceRef.localEvents.push({eventType:'completed',payloadSha256});
        if(stored?.id){attempt.evidenceRef.providerAttemptEventIds||=[];if(!attempt.evidenceRef.providerAttemptEventIds.includes(stored.id))attempt.evidenceRef.providerAttemptEventIds.push(stored.id);}
        attempt.evidenceDurablyReconciled=true;delete attempt.evidenceCompactionBlocked;compactAttempt(attempt);
      }catch(error){attempt.evidenceCompactionBlocked=error?.code==='composition_attempt_conflict'?'provider_receipt_conflict':'receipt_reconciliation_failed';}
    }
  };
  const call=async(stage,input,instructions,validate,schema=null,{maxAttempts=2}={})=>{
    if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1)throw new TypeError('maxAttempts must be a positive integer.');
    if(sectionOnlyScope&&stage!==sectionOnlyScope.stage)throw new HttpError(409,'composition_section_dispatch_forbidden','This recovery cannot request another section.');
    const stageAttempts=state.attempts.filter(attempt=>attempt.stage===stage&&attempt.id&&(!savedResponseRecovery||attempt.id===savedResponseRecovery.attemptId));
    const interruption=interruptionAuthorization?.decision.stage===stage?interruptionAuthorization.decision:null;
    const unknownStreamDecision=unknownStreamAuthorization?.decision.stage===stage?unknownStreamAuthorization.decision:null;
    let failure=null,hasUnacknowledgedOutcome=false,completedWithoutRecoverableOutput=false,newerCandidateWasInvalid=false;
    const noteValidationFailure=(attempt,error,output,evidence)=>{
      attempt.output=output;
      if(evidence&&typeof evidence==='object')attempt.evidence=evidence;
      attempt.validationFailed=true;
      attempt.error={code:error?.code||'invalid_unit',message:String(error?.message||'The saved provider response failed validation.')};
      attempt.revalidation={at:new Date().toISOString(),message:attempt.error.message};
      attempt.status='failed';
      attempt.evidenceRef||=evidenceReference(run.id,attempt.id);
      compactAttempt(attempt,{retainOutput:true});
      // A revalidated receipt belongs to an earlier persisted attempt. Its
      // immutable completion event is enough evidence; do not rewrite an
      // existing validation_failed tombstone with a new validator message.
      failure||={message:attempt.error.message,output};
    };
    for(const previous of [...stageAttempts].reverse()){
      let output;
      if((previous.status==='completed'||previous.validationFailed||previous.status==='failed')&&previous.output!==undefined&&previous.output!==null)output=previous.output;
      let evidence=previous.evidence;
      if(savedResponseRecovery){output=savedResponseReceipt.output;evidence=savedResponseReceipt.evidence;}
      let recoveredFromReceipt=Boolean(savedResponseRecovery);
      if(output===undefined){
        let retained=null;
        try{retained=await evidenceStore.recover({runId:run.id,attemptId:previous.id});}catch(error){throw new HttpError(409,'composition_receipt_unavailable',`The saved ${stage} provider receipt could not be verified: ${error.message}`);}
        // recover() intentionally hides outputs with a validation_failed
        // tombstone. readCompleted() verifies the same immutable response but
        // leaves the current caller responsible for running validation again.
        if(!retained&&typeof evidenceStore.readCompleted==='function')try{retained=await evidenceStore.readCompleted({runId:run.id,attemptId:previous.id});}catch(error){throw new HttpError(409,'composition_receipt_unavailable',`The saved ${stage} provider receipt could not be verified: ${error.message}`);}
        if(retained){output=retained.output;evidence=retained.evidence;recoveredFromReceipt=true;}
      }
      if(output!==undefined){
        let value,error,validationFailed=false;
        try{value=validate(output);}catch(caught){error=caught;validationFailed=true;}
        if(!validationFailed){
          if(newerCandidateWasInvalid)continue;
          if(evidence&&typeof evidence==='object')await recordAttemptEvent(previous,Number.isSafeInteger(previous.attempt)?previous.attempt:0,'completed',{evidence,output});
          previous.output=output;if(evidence&&typeof evidence==='object')previous.evidence=evidence;
          previous.status='completed';previous.revalidatedRetainedOutput=true;
          if(savedResponseRecovery)previous.completedAt||=Number.isFinite(Date.parse(evidence?.completedAt))?evidence.completedAt:new Date().toISOString();
          if(recoveredFromReceipt)previous.recoveredFromLocalReceipt=true;
          previous.evidenceRef||=evidenceReference(run.id,previous.id);
          compactAttempt(previous,{retainOutput:true});
          if(previous.validationFailed||recoveredFromReceipt)await checkpoint();
          return value;
        }
        noteValidationFailure(previous,error,output,evidence);
        newerCandidateWasInvalid=true;
        if(recoveredFromReceipt){previous.recoveredFromLocalReceipt=true;if(evidence&&typeof evidence==='object')await recordAttemptEvent(previous,Number.isSafeInteger(previous.attempt)?previous.attempt:0,'completed',{evidence,output});}
        // Save the invalid response and its repair context before any new
        // dispatch. This also closes the receipt-complete/run-checkpoint gap.
        await checkpoint();
        // Motif metadata does not authorize rewriting already authored music.
        // Direct Phase A keeps the exact receipt for reviewed recovery here.
        if(!savedResponseRecovery&&stage.startsWith('occurrence:')&&(isCompositionMotifMetadataFailure(error)||isCompositionMotifWireFailure(error)))throw error;
      }else if(previous.status==='completed'){
        completedWithoutRecoverableOutput=true;
      }
      if(['started','outcome_unknown'].includes(previous.status)
        &&!(unknownStreamDecision?.attemptId===previous.id&&previous.status==='outcome_unknown'))hasUnacknowledgedOutcome=true;
    }
    // Fail closed before constructing any new attempt or invoking a provider.
    if(savedResponseRecovery)throw new HttpError(409,'composition_saved_response_validation_failed','The saved response could not be validated. Its receipt is retained for review; no new composer request was made.');
    if(hasUnacknowledgedOutcome)throw new HttpError(409,'composition_outcome_unknown','A previous request may have reached the provider. Deliberately acknowledge that interruption before retrying this stage.');
    if(completedWithoutRecoverableOutput&&!failure)throw new HttpError(409,'composition_attempt_output_unavailable',`The completed ${stage} response is unavailable, so it cannot be safely regenerated in this run.`);
    if(interruption){
      const sourceAttempt=stageAttempts.find(attempt=>attempt.id===interruption.attemptId);
      const prefixUnitIds=state.units.map(unit=>unit.occurrenceId);
      const prefixUnitSha256s=state.units.map(unit=>sha256Hex(stableJson(unit)));
      if(!sourceAttempt||sourceAttempt.status!=='failed'||sourceAttempt.validationFailed===true
        ||sourceAttempt.output!=null||sourceAttempt.evidence!=null
        ||sha256Hex(stableJson(sourceAttempt))!==interruption.attemptSha256
        ||stableJson(prefixUnitIds)!==stableJson(interruption.prefixUnitIds)
        ||stableJson(prefixUnitSha256s)!==stableJson(interruption.prefixUnitSha256s)
        ||sha256Hex(stableJson(prefixUnitSha256s))!==interruption.prefixUnitsSha256
        ||state.interruptionAttachments?.some(attachment=>attachment.decisionId===interruption.id)){
        throw new HttpError(409,'composition_interruption_unavailable','The interrupted source attempt changed or this decision has already authorized a retry.');
      }
    }
    if(unknownStreamDecision){
      const sourceAttempt=stageAttempts.find(attempt=>attempt.id===unknownStreamDecision.attemptId);
      const prefixUnitIds=state.units.map(unit=>unit.occurrenceId);
      const prefixUnitSha256s=state.units.map(unit=>sha256Hex(stableJson(unit)));
      if(!sourceAttempt||sourceAttempt.status!=='outcome_unknown'||sourceAttempt.error?.code!=='composer_stream_interrupted'
        ||sha256Hex(stableJson(sourceAttempt))!==unknownStreamDecision.attemptSha256
        ||stableJson(prefixUnitIds)!==stableJson(unknownStreamDecision.prefixUnitIds)
        ||stableJson(prefixUnitSha256s)!==stableJson(unknownStreamDecision.prefixUnitSha256s)
        ||sha256Hex(stableJson(prefixUnitSha256s))!==unknownStreamDecision.prefixUnitsSha256
        ||state.unknownStreamAttachments?.some(attachment=>attachment.decisionId===unknownStreamDecision.id)){
        throw new HttpError(409,'composition_unknown_stream_unavailable','The unknown-stream source attempt changed or this decision has already authorized a retry.');
      }
    }
    const acknowledgedInterruption=stageAttempts.some(attempt=>attempt.status==='acknowledged_interruption'||attempt.status==='not_dispatched')||Boolean(interruption)||Boolean(unknownStreamDecision);
    const dispatchedAttempts=stageAttempts.filter(attempt=>attempt.status!=='not_dispatched');
    if(stageAttempts.length>0&&!failure&&!acknowledgedInterruption)throw new HttpError(409,'composition_attempt_failed',`The previous ${stage} attempt has no validated output to repair. Start a new approved composition run to try this stage again.`);
    if(dispatchedAttempts.length>=maxAttempts)throw new HttpError(409,'composition_attempt_budget_exhausted',`The ${stage} stage has used its complete bounded attempt budget. Review the saved result or start a new approved composition run.`);

    let attemptNumber=dispatchedAttempts.length;
    while(attemptNumber<maxAttempts){
      if(unknownSectionRetry){
        if(stage!==unknownSectionRetry.stage||scopedDispatches>=1)throw new HttpError(409,'composition_section_dispatch_forbidden','The selected section has used its one authorized retry request.');
        scopedDispatches++;
      }
      const repair=failure?{error:failure.message,previousOutput:failure.output}:null;
      // A scoped retry repeats the exact authenticated request. Rebuilding its
      // prompt would break the receipt chain needed for zero-call recovery.
      const providerInput=unknownSectionRetry?structuredClone(unknownStreamAuthorization.startedReceipt.payload.input):{...input,...(repair?{repair}:{})};
      const providerInstructions=unknownSectionRetry?unknownStreamAuthorization.startedReceipt.payload.instructions:instructions;
      assertComposerDispatchEnabled();
      const entry={id:newId(),stage,attempt:attemptNumber,status:'started',startedAt:new Date().toISOString(),...(providerInput.authoringContractVersion?{authoringContractVersion:providerInput.authoringContractVersion}:{})};entry.evidenceRef=evidenceReference(run.id,entry.id);state.attempts.push(entry);
      if(interruption){
        state.interruptionAttachments||=[];
        const attachment={schemaVersion:1,decisionId:interruption.id,decisionSha256:interruption.decisionSha256,sourceAttemptId:interruption.attemptId,
          retryAttemptId:entry.id,stage:interruption.stage,occurrenceId:interruption.occurrenceId,retryAttemptNumber:attemptNumber,attachedAt:new Date().toISOString()};
        attachment.attachmentSha256=interruptionAttachmentDigest(attachment);
        state.interruptionAttachments.push(attachment);
        // The retry attempt and its one-use authorization are durable before
        // the provider can receive this request.
      }
      if(unknownStreamDecision){
        state.unknownStreamAttachments||=[];
        const attachment={schemaVersion:1,decisionId:unknownStreamDecision.id,decisionSha256:unknownStreamDecision.decisionSha256,
          sourceAttemptId:unknownStreamDecision.attemptId,retryAttemptId:entry.id,stage:unknownStreamDecision.stage,
          occurrenceId:unknownStreamDecision.occurrenceId,retryAttemptNumber:attemptNumber,attachedAt:new Date().toISOString()};
        attachment.attachmentSha256=compositionUnknownStreamAttachmentDigest(attachment);
        state.unknownStreamAttachments.push(attachment);
        // The exact one-use authorization and retry identity are checkpointed
        // before the provider can receive the retry request.
      }
      await checkpoint();
      await recordAttemptEvent(entry,attemptNumber,'started',{input:providerInput,instructions:providerInstructions,leaseToken:run.leaseToken});
      try{
        assertComposerDispatchEnabled();
        const result=await invoke({instructions:providerInstructions,schema,beforeDispatch:async()=>{await checkpoint();},input:providerInput});
        entry.evidence=result.evidence;entry.output=result.value;
        await recordAttemptEvent(entry,attemptNumber,'completed',{evidence:entry.evidence,output:entry.output});
        let value;try{value=validate(result.value);}catch(error){entry.validationFailed=true;throw error;}
        entry.status='completed';entry.completedAt=new Date().toISOString();entry.evidenceSummary=evidenceSummary(entry.evidence);entry.outputSha256=sha256Hex(stableJson(entry.output));return value;
      }catch(error){
        // Persistence trouble is not a musical rejection. Do not replace its
        // exact response with a failed/tombstone write or start a repair call.
        if(error.code==='composition_completion_persistence_failed')throw error;
        entry.evidence||=error.details?.evidence||null;entry.error={code:error.code||'invalid_unit',message:error.message};
        const unknown=entry.evidence?.outcome==='unknown';entry.status=unknown?'outcome_unknown':entry.evidence?.outcome==='not_dispatched'?'not_dispatched':'failed';
        await recordAttemptEvent(entry,attemptNumber,unknown?'outcome_unknown':entry.validationFailed?'validation_failed':'failed',{evidence:entry.evidence,error:entry.error,output:entry.output??null});
        compactAttempt(entry,{retainOutput:entry.validationFailed&&entry.output!==undefined});await checkpoint();
        if(stage.startsWith('occurrence:')&&(isCompositionMotifMetadataFailure(error)||isCompositionMotifWireFailure(error)))throw error;
        if(unknown||!entry.validationFailed||entry.output===undefined||attemptNumber+1>=maxAttempts)throw error;
        failure={message:error.message,output:entry.output};attemptNumber+=1;
      }
    }
  };
  const compileRetainedBoundaryReceipts=async()=>{
    if(!module||!state.units.length)return;
    const originalUnits=structuredClone(state.units);
    const compiled=compileCompositionBoundaryReceipts({planDocument:state.planDocument,units:originalUnits});
    if(compiled.audit.originalUnitsSha256===compiled.audit.compiledUnitsSha256)return;
    state.boundaryReceiptCompilations||=[];
    state.boundaryReceiptCompilations.push({...compiled.audit,originalUnits,source:'retained_authored_event_bounds'});
    state.units=compiled.compiledUnits;await checkpoint();
  };
  const ensureRetainedMotifCoverage=async()=>{
    if(!module||!state.units.some(unit=>unit.events.some(event=>event.motifId&&!unit.motifs.some(motif=>motif.motifId===event.motifId&&motif.eventIds.includes(event.id)))))return;
    const originalUnits=structuredClone(state.units);
    const request=buildCompositionMotifCoverageRepairRequest({planDocument:state.planDocument,originalUnits,palette:state.palette});
    const repaired=await call('motif_coverage_repair',{
      ...request.input,runId:run.id,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
      planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256
    },request.instructions,response=>applyCompositionMotifCoverageRepair({planDocument:state.planDocument,originalUnits,response}),request.schema,{maxAttempts:1});
    state.motifCoverageRepair={...repaired.audit,originalUnits};
    state.units=repaired.correctedUnits;state.failure=null;
    attachStage('motif_coverage_repair');await checkpoint();
  };
  const ensureRetainedMotifHistory=async()=>{
    if(!module||!state.units.length)return;
    let historyError;
    try{module.validateCompositionUnitMotifHistoryV3({planDocument:state.planDocument,units:state.units});return;}
    catch(error){historyError=error;}
    const originalUnits=structuredClone(state.units);
    const request=buildCompositionMotifRepairRequest({planDocument:state.planDocument,originalUnits,palette:state.palette});
    const repaired=await call('motif_history_repair',{
      ...request.input,runId:run.id,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
      planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,validationError:historyError.message
    },request.instructions,response=>{
      if(response.originalUnitsSha256===request.input.originalUnitsSha256)
        return applyCompositionMotifRepair({planDocument:state.planDocument,originalUnits,response});
      const sources=[state.motifCoverageRepair?.originalUnits,...(state.boundaryReceiptCompilations||[]).map(audit=>audit.originalUnits)].filter(Array.isArray);
      const sourceUnits=sources.find(units=>sha256Hex(stableJson(units))===response.originalUnitsSha256);
      if(!sourceUnits)throw new HttpError(409,'invalid_motif_repair','The saved motif repair has no exact retained source for metadata reconciliation.');
      return rebaseCompositionMotifRepair({planDocument:state.planDocument,sourceUnits,currentUnits:originalUnits,response});
    },request.schema,{maxAttempts:1});
    state.motifHistoryRepair={...repaired.audit,originalUnits};
    state.units=repaired.correctedUnits;
    state.failure=null;attachStage('motif_history_repair');await checkpoint();
  };
  const reviewCompletedScore=async composition=>{
    if(module){
      state.requiresPlanConformance=true;
      const sourceStage=reviewCurrentOnly?compositionCurrentReviewStage(state.compositionSha256):`plan_conformance:${state.compositionSha256}`;
      const savedReviewAttempt=[...state.attempts].reverse().find(item=>item.stage===sourceStage&&item.status==='completed');
      const savedReviewReceipt=savedReviewAttempt&&!reviewPlanConformance
        ?await evidenceStore.readCompleted({runId:run.id,attemptId:savedReviewAttempt.id}):null;
      const promptEncodingVersion=reviewCurrentOnly?compositionCurrentReviewPromptEncodingVersion({state}):savedReviewReceipt?.evidence?.input?.promptEncodingVersion
        ??(savedReviewReceipt?1:5);
      const conformanceRequest=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition,promptEncodingVersion});
      if(reviewPlanConformance){
        // Internal dependency injection for isolated composer kernel tests; no HTTP request accepts this option.
        state.planConformance=await reviewPlanConformance({request:conformanceRequest,planDocument:state.planDocument,composition});
      }else{
        const stage=sourceStage;
        const value=await call(stage,conformanceRequest.input,conformanceRequest.instructions,
          value=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'invalid_composition_conformance','The retained Plan-to-score assessment must be an object.');return value;},conformanceRequest.schema,{maxAttempts:1});
        const attempt=[...state.attempts].reverse().find(item=>item.stage===stage&&item.status==='completed');
        const receipt=await evidenceStore.readCompleted({runId:run.id,attemptId:attempt.id});
        if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The saved Plan-to-score review receipt is required.');
        let report;
        try{
          report=validateCompositionPlanConformanceResponse({request:conformanceRequest,planDocument:state.planDocument,composition,value,evidence:receipt.evidence});
          state.planConformance={...report,providerAttemptId:attempt.id};
        }catch(sourceError){
          const repairStage=reviewCurrentOnly?`plan_conformance_review_v5_citation_repair:${state.compositionSha256}`:`plan_conformance_citation_repair:${state.compositionSha256}`;
          const hasRetainedRepair=state.attempts.some(item=>item.stage===repairStage&&item.status!=='not_dispatched');
          const attachedReport=state.planConformance?.providerAttemptId===attempt.id?state.planConformance:null;
          if(sourceError.code==='composition_conformance_assessment_invalid'&&!hasRetainedRepair
            &&(!attachedReport||attachedReport.citationNormalization?.contractVersion===1)){
            const {buildCompositionPlanConformanceCitationNormalizationReport}=await import('./composition-plan-conformance-citation-normalization.mjs');
            try{
              report=buildCompositionPlanConformanceCitationNormalizationReport({request:conformanceRequest,planDocument:state.planDocument,composition,value,evidence:receipt.evidence});
              state.planConformance={...report,providerAttemptId:attempt.id};
            }catch(error){
              if(!['composition_conformance_citation_normalization_invalid','composition_conformance_citation_normalization_not_needed','composition_conformance_assessment_invalid'].includes(error.code))throw error;
              // Other defects retain the original bounded repair path. A stored
              // report always replays its own explicit normalization version.
            }
          }
          if(!report){
          const citationRepair=await import('./composition-plan-conformance-citation-repair.mjs');
          const sanitized=citationRepair.sanitizeCompositionPlanConformanceCitations({request:conformanceRequest,planDocument:state.planDocument,composition,value,evidence:receipt.evidence});
          let cleanupOnly=false;
          if(sanitized.changed){
            try{
              report=citationRepair.buildCompositionPlanConformanceCitationSanitizationReport({request:conformanceRequest,planDocument:state.planDocument,composition,value,evidence:receipt.evidence,sanitization:sanitized});
              state.planConformance={...report,providerAttemptId:attempt.id};
              cleanupOnly=true;
            }catch(error){
              if(error.code!=='composition_conformance_assessment_invalid')throw error;
              // Incomplete passing coverage needs the one citation repair below.
            }
          }
          if(!cleanupOnly){
          const sanitizedPins=sanitized.changed?{baseAssessment:sanitized.assessment,sanitization:sanitized.audit}:{};
          // Eligibility reauthenticates the original response and allows only
          // missing citations. It never changes its musical verdict or score.
          const repairStage=reviewCurrentOnly?`plan_conformance_review_v5_citation_repair:${state.compositionSha256}`:`plan_conformance_citation_repair:${state.compositionSha256}`;
          // New automatic repairs use the existing portable V2 wire contract.
          // A retained attempt keeps its original request version: changing the
          // default must never rewrite V1 evidence or reset a spent stage.
          const retainedRepairs=state.attempts.filter(item=>item.stage===repairStage&&item.status!=='not_dispatched');
          const retainedVersions=new Set();
          for(const retained of retainedRepairs){
            let retainedInput=null;
            if(typeof evidenceStore.readEvent==='function'){
              const started=await evidenceStore.readEvent({runId:run.id,attemptId:retained.id,eventType:'started'});
              retainedInput=started?.payload?.input??null;
            }
            if(!retainedInput){
              const completed=await evidenceStore.readCompleted({runId:run.id,attemptId:retained.id});
              retainedInput=completed?.evidence?.input??null;
            }
            if(!retainedInput)throw new HttpError(409,'composition_receipt_unavailable','The retained citation attempt needs its original request receipt before replay; no new request was made.');
            retainedVersions.add(citationRepair.citationRepairPromptVersionFromInput(retainedInput));
          }
          if(retainedVersions.size>1)throw new HttpError(409,'composition_conformance_receipt_invalid','The saved citation stage contains conflicting request versions.');
          const citationRepairPromptVersion=retainedVersions.size?[...retainedVersions][0]:2;
          const repairRequest=citationRepair.buildCompositionPlanConformanceCitationRepairRequest({request:conformanceRequest,planDocument:state.planDocument,composition,value,evidence:receipt.evidence,...sanitizedPins,citationRepairPromptVersion});
          const repairValue=await call(repairStage,repairRequest.input,repairRequest.instructions,
            value=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new HttpError(400,'invalid_composition_conformance','The citation response must be an object.');return value;},repairRequest.schema,{maxAttempts:1});
          const repairAttempt=[...state.attempts].reverse().find(item=>item.stage===repairStage&&item.status==='completed');
          const repairReceipt=await evidenceStore.readCompleted({runId:run.id,attemptId:repairAttempt.id});
          if(!repairReceipt)throw new HttpError(409,'composition_receipt_unavailable','The completed citation repair receipt is required.');
          report=citationRepair.buildCompositionPlanConformanceCitationRepairReport({request:conformanceRequest,planDocument:state.planDocument,composition,sourceValue:value,sourceEvidence:receipt.evidence,repairRequest,repairValue,repairEvidence:repairReceipt.evidence,...sanitizedPins});
          state.planConformance={...report,providerAttemptId:attempt.id,citationRepairAttemptId:repairAttempt.id};
          attachStage(repairStage);
          }
          }
        }
        attachStage(stage);
      }
      await checkpoint();
      return state.planConformance;
    }
  };
  const semanticSources=async()=>{
    const sources=[],seen=new Set([run.id]);let child={...run,state};
    while(child.state.seedSource){
      const id=child.state.seedSource.sourceRunId;
      if(seen.has(id)||sources.length>=32)throw new HttpError(409,'composition_semantic_repair_source_invalid','The saved composition source lineage is cyclic or too deep.');
      seen.add(id);const source=await getContinuationSource(child.state.seedSource);sources.push(source);child=source.sourceRun;
    }
    return sources;
  };
  const attestSemanticReview=async({planDocument,composition,report})=>{
    const {attestSavedCompositionPlanConformanceReport}=await import('./composition-plan-conformance-receipt.mjs');
    const scoreSha256=sha256Hex(stableJson(composition));
    const read=async(id,stage)=>{
      const matches=state.attempts.filter(attempt=>attempt.id===id&&attempt.stage===stage);
      if(matches.length!==1||matches[0].status!=='completed')throw new HttpError(409,'composition_conformance_receipt_invalid','The section correction needs its exact saved whole-score review attempt.');
      const receipt=await evidenceStore.readCompleted({runId:run.id,attemptId:id});
      if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The section correction needs its completed whole-score review receipt.');
      return receipt;
    };
    const stages=resolveCompositionPlanConformanceStages({run:{...run,state},compositionSha256:scoreSha256,providerAttemptId:report?.providerAttemptId,citationRepairAttemptId:report?.citationRepairAttemptId??null,citationRepairPromptVersion:report?.citationRepair?.citationRepairPromptVersion??1});
    const sourceReceipt=await read(report?.providerAttemptId,stages.sourceStage);
    const repairReceipt=report?.citationRepairAttemptId?await read(report.citationRepairAttemptId,stages.repairStage):null;
    return attestSavedCompositionPlanConformanceReport({planDocument,composition,report,sourceReceipt,repairReceipt});
  };
  const repairReviewedSections=async()=>{
    if(!module||reviewPlanConformance)return false;
    const repairs=await import('./composition-semantic-repair.mjs'),sourceRuns=await semanticSources();
    if(state.semanticRepairs?.length)repairs.validateCompositionSemanticRepairHistory({run:{...run,state},sourceRuns,manualRecoveryReceipts,continuationSources});
    if(!state.semanticRepairIntents?.length){
      if(state.planConformance?.status!=='review_required')return false;
      await attestSemanticReview({planDocument:state.planDocument,composition:state.composition,report:state.planConformance});
      // Prepare every target against the same unchanged negative-score snapshot.
      const requests=(state.planConformance.failedOccurrenceIds||[]).map(occurrenceId=>repairs.buildCompositionSemanticRepairRequest({run:{...run,state},occurrenceId,sourceRuns,manualRecoveryReceipts,continuationSources})).filter(Boolean);
      if(!requests.length)return false;
      state.semanticRepairIntents=requests.map(request=>request.intent);await checkpoint();
    }
    let changed=false;
    for(const intent of state.semanticRepairIntents){
      if(state.planConformance?.compositionSha256===state.compositionSha256
        &&state.planConformance.status==='review_required'
        &&!state.planConformance.failedOccurrenceIds?.includes(intent.occurrenceId))continue;
      if(state.semanticRepairs?.some(audit=>audit.intentSha256===intent.intentSha256))continue;
      const failures=(state.semanticRepairFailures||[]).filter(failure=>failure.intentSha256===intent.intentSha256);
      if(failures.length){
        const failure=failures[0],{failureSha256,...core}=failure;
        const attempt=state.attempts.find(item=>item.id===failure.attemptId&&item.stage===intent.stage);
        const receipt=attempt&&await evidenceStore.readCompleted({runId:run.id,attemptId:attempt.id});
        const rejected=attempt&&await evidenceStore.readEvent?.({runId:run.id,attemptId:attempt.id,eventType:'validation_failed'});
        if(failures.length!==1||failureSha256!==sha256Hex(stableJson(core))||failure.stage!==intent.stage||failure.occurrenceId!==intent.occurrenceId
          ||!receipt||!rejected||failure.outputSha256!==sha256Hex(stableJson(receipt.output))||failure.evidenceSha256!==sha256Hex(stableJson(receipt.evidence))
          ||stableJson(rejected.payload)!==stableJson({evidence:receipt.evidence,output:receipt.output,error:failure.error})){
          throw new HttpError(409,'composition_semantic_repair_history_invalid','The saved rejected section correction needs its exact completed response and rejection receipt.');
        }
        continue;
      }
      await attestSemanticReview({planDocument:intent.planDocument,composition:intent.baselineComposition,report:intent.planConformance});
      const request=repairs.buildCompositionSemanticRepairRequest({run:{...run,state},occurrenceId:intent.occurrenceId,sourceRuns,manualRecoveryReceipts,continuationSources});
      if(!request)continue;
      if(!request.dispatchAllowed&&!request.recoveryOnly)continue;
      const value=await call(request.stage,request.input,request.instructions,
        value=>value,request.schema,{maxAttempts:1});
      const attempt=[...state.attempts].reverse().find(item=>item.stage===request.stage&&item.status==='completed');
      const receipt=attempt&&await evidenceStore.readCompleted({runId:run.id,attemptId:attempt.id});
      if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The completed section correction receipt is required.');
      let checked;
      try{
        checked=repairs.validateCompositionSemanticRepairResponse({run:{...run,state},repairRequest:request,unit:value,evidence:receipt.evidence,sourceRuns,manualRecoveryReceipts,continuationSources,currentUnits:state.units});
      }catch(error){
        const localFailures=new Set(['composition_semantic_repair_invalid_unit','composition_semantic_repair_unchanged','composition_semantic_repair_neighbor_changed']);
        if(!localFailures.has(error.code))throw error;
        // The completed provider response remains immutable. This section keeps
        // its prior notes while independent prepared targets can still proceed.
        const failure={schemaVersion:1,intentSha256:intent.intentSha256,stage:request.stage,occurrenceId:intent.occurrenceId,
          attemptId:attempt.id,outputSha256:sha256Hex(stableJson(receipt.output)),evidenceSha256:sha256Hex(stableJson(receipt.evidence)),
          unchangedCompositionSha256:state.compositionSha256,error:{code:error.code,message:error.message},failedAt:new Date().toISOString()};
        failure.failureSha256=sha256Hex(stableJson(failure));
        await recordAttemptEvent(attempt,attempt.attempt,'validation_failed',{evidence:receipt.evidence,output:receipt.output,error:failure.error});
        attempt.status='failed';attempt.validationFailed=true;attempt.error=failure.error;
        compactAttempt(attempt,{retainOutput:true});
        state.semanticRepairFailures||=[];state.semanticRepairFailures.push(failure);await checkpoint();
        continue;
      }
      state.units=checked.correctedUnits;state.composition=checked.composition;state.compositionSha256=checked.compositionSha256;
      state.semanticRepairs||=[];state.semanticRepairs.push(checked.audit);state.failure=null;changed=true;
      attachStage(request.stage);await checkpoint();
    }
    return changed;
  };
  try {
    module?.validateCompositionPlanV3(state.planDocument);
    if(sectionOnlyScope&&(state.reviewCurrentMode||state.manualRecoveryMode?.mode==='manual_only'
      ||!state.palette||state.unitRecoveryDecisions?.some(decision=>decision.status==='pending'
        ||decision.status==='kept'&&!state.unitRecoveryAttachments?.some(item=>item.decisionId===decision.id))))
      throw new HttpError(409,'composition_section_scope_invalid','Resolve the pending review before recovering this exact section.');
    reviewCurrentOnly=Boolean(state.reviewCurrentMode);
    if(reviewCurrentOnly)validateCompositionCurrentReviewSelection({run:{...run,state}});
    const heldDraftReviewOnly=state.seedSource?.kind==='held_complete_draft_continuation';
    const manualRecoveryOnly=resolveManualRecoveryMode(state);
    manualOnly=heldDraftReviewOnly||reviewCurrentOnly||manualRecoveryOnly;
    let heldDraftSource=null;
    if(manualOnly){
      if(!state.palette||state.units.length!==plan.occurrences.length
        ||state.units.some((unit,index)=>unit?.occurrenceId!==plan.occurrences[index]?.id)){
        throw new HttpError(409,'composition_manual_recovery_unavailable','Manual-only review requires every approved section and the shared palette to be saved already.');
      }
    }
    if(state.seedSource){
      if(heldDraftReviewOnly){
        // A held import authenticates its negative source review and complete
        // immutable seed before replaying any exact owner-kept corrections.
        // It never authorizes section generation or automatic musical repairs.
        const proof=state.seedSource;
        if(proof.targetRunId?.toLowerCase()!==run.id?.toLowerCase()
          ||proof.targetPlanRevisionId?.toLowerCase()!==state.baseRevisionId?.toLowerCase()
          ||proof.targetPlanReviewId?.toLowerCase()!==run.reviewId?.toLowerCase()
          ||proof.targetPlanSha256!==state.planSha256||proof.targetReferenceSetSha256!==state.referenceSetSha256){
          throw new HttpError(409,'composition_continuation_seed_invalid','The held-draft seed is bound to a different executing run, Plan, approval, or references.');
        }
        const {validateHeldCompositionDraftSeed}=await import('./composition-held-draft-source.mjs');
        const source=await getContinuationSource(state.seedSource);
        heldDraftSource=source;
        validateHeldCompositionDraftSeed({sourceRun:source.sourceRun,seedSource:state.seedSource,units:state.seededUnits,
          palette:state.seededPalette,composition:state.seededComposition,compositionSha256:state.seededCompositionSha256,
          planDocument:state.planDocument,references:state.references});
        const decisions=state.unitRecoveryDecisions??[],attachments=state.unitRecoveryAttachments??[];
        if(stableJson(state.palette)!==stableJson(state.seededPalette)
          ||!Array.isArray(decisions)||!Array.isArray(attachments)
          ||decisions.some(decision=>decision?.source?.mode!=='continuation_source')
          ||attachments.some(attachment=>!decisions.some(decision=>decision.id===attachment?.decisionId&&decision.status==='kept'))
          ||['semanticRepairs','semanticRepairIntents','semanticRepairFailures'].some(key=>
            state[key]!==undefined&&(!Array.isArray(state[key])||state[key].length))){
          throw new HttpError(409,'composition_held_draft_review_changed','Held-draft review preserves the imported palette and allows only exact kept continuation-section corrections.');
        }
        const unattached=decisions.filter(decision=>decision.status==='kept'&&!attachments.some(item=>item.decisionId===decision.id));
        if(unattached.length>1)throw new HttpError(409,'composition_manual_recovery_unavailable','Review one exact kept held-draft section correction at a time.');
        validateHeldDraftHistory(source,unattached[0]?.id??null);
        if(completedCitationReviewTransition){
          // A later immutable current-review selection is only a request to
          // transition. SQL must prove that the old one-use citation response
          // completed and was attached to its original negative assessment.
          await repo.authenticateHeldCompositionCorrectionHistory(run.songId,run.id,sha256Hex(stableJson(state)),{requireNegative:false});
        }
      }else{
        const {validateCompositionContinuationSeed}=await import('./composition-continuation-source.mjs');
        const source=await getContinuationSource(state.seedSource);
        validateCompositionContinuationSeed({...source,seedSource:state.seedSource,units:state.seededUnits,palette:state.seededPalette,planDocument:state.planDocument,references:state.references});
      }
    }
    if(state.unitRecoveryDecisions?.some(decision=>decision.status==='pending'))throw new HttpError(409,'composition_recovery_pending','Keep or dismiss the pending section correction before continuing.');
    const keptCorrections=(sectionOnlyScope?[]:state.unitRecoveryDecisions||[]).filter(decision=>decision.status==='kept');
    if(keptCorrections.length){
      const {validateAcceptedCompositionUnitRecovery}=await import('./composition-unit-recovery.mjs');
      if(state.semanticRepairs?.length){
        for(const saved of keptCorrections){
          if(!(state.unitRecoveryAttachments||[]).some(item=>item.decisionId===saved.id))continue;
          if(saved.source.mode==='continuation_source')continuationSources.push({decisionId:saved.id,...await getContinuationSource(state.seedSource)});
          else{
            const receipt=await evidenceStore.readCompleted({runId:run.id,attemptId:saved.source.attemptId});
            if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The attached manual correction requires its original receipt.');
            manualRecoveryReceipts.push({attemptId:saved.source.attemptId,receipt});
          }
        }
      }
      for(const decision of keptCorrections){
        if(decision.source.mode==='continuation_source'){
          const continuation=await import('./composition-continuation-recovery.mjs');
          const source=await getContinuationSource(state.seedSource);
          if(!continuationSources.some(item=>item.decisionId===decision.id))continuationSources.push({decisionId:decision.id,...source});
          const alreadyAttached=(state.unitRecoveryAttachments||[]).some(item=>item.decisionId===decision.id);
          // The complete held history was authenticated above, including all
          // superseded corrections. A restart after attaching the latest one
          // must not require its fresh conformance receipt before reviewing it.
          if(heldDraftReviewOnly&&alreadyAttached)continue;
          let semanticRepairHistory=null;
          if(state.semanticRepairs?.length){
            const repairs=await import('./composition-semantic-repair.mjs');
            const priorState={...state,unitRecoveryDecisions:(state.unitRecoveryDecisions||[]).map(item=>
              item.status==='kept'&&!(state.unitRecoveryAttachments||[]).some(attachment=>attachment.decisionId===item.id)
                ?{...item,status:'pending'}:item)};
            semanticRepairHistory=repairs.validateCompositionSemanticRepairHistory({run:{...run,state:priorState},sourceRuns:await semanticSources(),manualRecoveryReceipts,continuationSources});
          }
          const decisionState={...state,unitRecoveryDecisions:(state.unitRecoveryDecisions||[]).map(item=>
            item.id!==decision.id&&item.status==='kept'&&!(state.unitRecoveryAttachments||[]).some(attachment=>attachment.decisionId===item.id)
              ?{...item,status:'pending'}:item)};
          const checked=continuation.validateAcceptedCompositionContinuationRecovery({run:{...run,state:decisionState},decision,...source,semanticRepairHistory,alreadyAttached});
          if(!alreadyAttached){
            state.units[checked.targetUnitIndex]=checked.correctedUnit;
            state.unitRecoveryAttachments||=[];
            state.unitRecoveryAttachments.push(continuation.buildCompositionContinuationRecoveryAttachment({decision}));
            // Replay uses the authenticated saved score envelope verbatim,
            // including UUID spelling and title, while replacing only the
            // selected section. SQL identity normalization is not a score edit.
            state.composition=heldDraftReviewOnly
              ?validateCompositionContinuationRecoveryHistory({run:{...run,state},...source,verifyCurrentComposition:false}).current.composition
              :assemble({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,...(state.compositionTitle!==undefined?{title:state.compositionTitle}:{})});
            state.compositionSha256=sha256Hex(stableJson(state.composition));
            if(heldDraftReviewOnly)validateHeldDraftHistory(source);
            await checkpoint();
          }
          continue;
        }
        const receipt=await evidenceStore.readCompleted({runId:run.id,attemptId:decision.source.attemptId});
        if(!receipt)throw new HttpError(409,'composition_receipt_unavailable','The original failed section receipt is required before continuing its reviewed correction.');
        if(!manualRecoveryReceipts.some(item=>item.attemptId===decision.source.attemptId))manualRecoveryReceipts.push({attemptId:decision.source.attemptId,receipt});
        const alreadyAttached=(state.unitRecoveryAttachments||[]).some(item=>item.decisionId===decision.id);
        const checked=validateAcceptedCompositionUnitRecovery({run:{...run,state},decision,receipt,alreadyAttached});
        if(!alreadyAttached){
          if(checked.replacesExistingUnit)state.units[checked.targetUnitIndex]=checked.correctedUnit;
          else if(!state.units.some(unit=>unit.occurrenceId===decision.source.occurrenceId))state.units.push(checked.correctedUnit);
          else throw new HttpError(409,'composition_recovery_stale','The section is already saved without this reviewed correction attachment.');
          state.unitRecoveryAttachments||=[];
          state.unitRecoveryAttachments.push({decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId:decision.source.occurrenceId,
            targetUnitIndex:checked.targetUnitIndex,replacesExistingUnit:checked.replacesExistingUnit,
            ...(checked.replacesExistingUnit?{beforeUnitSha256:decision.source.beforeUnitSha256,sourceAuditSha256:decision.source.sourceAuditSha256}:{}),
            sourceAttemptId:decision.source.attemptId,parsedOutputSha256:decision.source.parsedOutputSha256,correctedUnitSha256:checked.correctedUnitSha256,attachedAt:new Date().toISOString()});
          if(checked.replacesExistingUnit&&state.units.length===plan.occurrences.length){
            state.composition=assemble({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,...(state.compositionTitle!==undefined?{title:state.compositionTitle}:{})});
            state.compositionSha256=sha256Hex(stableJson(state.composition));
          }
          await checkpoint();
        }
      }
    }
    const authoringVersion = stage => {
      const retained = state.attempts.findLast(attempt => attempt.stage === stage);
      return compositionAuthoringContractVersion(retained ? { input: { ...(retained.authoringContractVersion ? { authoringContractVersion: retained.authoringContractVersion } : {}) } } : null);
    };
    if (!state.palette&&!manualOnly) {
      const contractVersion = authoringVersion('shared_palette');
      state.palette=await call('shared_palette',{...(contractVersion >= 2 ? {authoringContractVersion:contractVersion} : {}),plan,musicalPlanningContext:compositionAuthoringMusicalPlanningContext(plan,'shared_palette'),references:musicalReferences,...(state.planDocument.production?{productionDecisions:state.planDocument.production}:{})},compositionPaletteInstructions('reviewed_plan',contractVersion),validateCompositionPalette);attachStage('shared_palette');await checkpoint();
    }
    if(!manualOnly&&!sectionOnlyScope){
      await compileRetainedBoundaryReceipts();
      await ensureRetainedMotifCoverage();
      await ensureRetainedMotifHistory();
    }
    for (let i=0;!manualOnly&&i<plan.occurrences.length;i++) {
      const occurrence=plan.occurrences[i]; if (state.units.some(u=>u.occurrenceId===occurrence.id)) continue;
      if(sectionOnlyScope&&occurrence.id!==sectionOnlyScope.occurrenceId)throw new HttpError(409,'composition_saved_response_scope_invalid','The saved response is no longer the next missing section.');
      const previous=state.units.at(-1);
      const previousContext=previous&&module&&!sectionOnlyScope
        ?await loadCompositionUnitPromptContext({run:{...run,state},unit:previous,evidenceStore})
        :null;
      const occurrenceRequirements=module
        ?deriveCompositionPlanConformanceRequirements({planDocument:state.planDocument}).filter(requirement=>requirement.occurrenceIds?.includes(occurrence.id))
        :[];
      const incomingTransitionRequirement=occurrenceRequirements.find(requirement=>requirement.kind==='occurrence_transition'&&requirement.toOccurrenceId===occurrence.id)||null;
      const requiredPartRoles=occurrenceRequirements.filter(requirement=>requirement.kind==='part_role');
      const motifRequirements=occurrenceRequirements.filter(requirement=>requirement.kind==='motif_realization');
      const contractVersion=authoringVersion(`occurrence:${occurrence.id}`);
      const input={...(contractVersion>=2?{authoringContractVersion:contractVersion}:{}),runId:run.id,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,occurrenceId:occurrence.id,plan,musicalPlanningContext:compositionAuthoringMusicalPlanningContext(plan,'occurrence_authoring'),
        occurrenceRequirements,incomingTransitionRequirement,requiredPartRoles,motifRequirements,
        ...(contractVersion===3?compositionMotifAuthoringContext({plan,occurrenceId:occurrence.id,priorUnits:state.units}):{}),
        palette:state.palette,references:musicalReferences,...(state.planDocument.production?{productionDecisions:state.planDocument.production}:{}),previousUnit:previousContext?.unit || previous || null,previousUnitEncoding:previousContext?.proof || null,nextOccurrence:plan.occurrences[i+1] || null,establishedMotifs:state.units.flatMap(u=>u.motifs || [])};
      let unitBoundaryCompilation=null,unitEntryVoiceCompilation=null,unitEventIdentityCompilation=null,unitSourceAttemptId=null;
      let unit;
      try{
        unit=await call(`occurrence:${occurrence.id}`,input,compositionUnitInstructions('reviewed_plan',contractVersion),v=>{const result=compileAuthoredCompositionUnit(v,{planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,occurrenceId:occurrence.id,priorUnits:state.units,references:state.references,validateUnit,compile:!!module,contractVersion,allowMotifRelationRepair:!!module&&!sectionOnlyScope});unitBoundaryCompilation=result.boundaryAudit;unitEntryVoiceCompilation=result.entryVoiceAudit;unitEventIdentityCompilation=result.eventIdentityAudit;return result.unit;},compositionUnitResponseSchema({runId:run.id,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,occurrenceId:occurrence.id,plan,contractVersion,priorUnits:state.units}));
      }catch(error){
        // Only ordinary authoring may spend the existing single metadata
        // successor. Scoped recovery retains its zero/one-call authority.
        if(!module||sectionOnlyScope||!isCompositionMotifMetadataFailure(error)||!error.compositionMotifCandidate)throw error;
        const sourceAttempt=state.attempts.findLast(attempt=>attempt.stage===`occurrence:${occurrence.id}`);
        const read=async(attempt,eventType)=>{
          const receipt=await evidenceStore.readEvent?.({runId:run.id,attemptId:attempt.id,eventType});
          if(!receipt?.payload)throw new HttpError(409,'composition_receipt_unavailable','Fresh metadata correction requires the original immutable start and completion receipts.');
          return receipt.payload;
        };
        const started=await read(sourceAttempt,'started'),completion=await read(sourceAttempt,'completed');
        const repair=buildFreshCompositionMotifRepair({run:{...run,state},sourceAttempt,started,completion,priorUnits:state.units});
        const priorCorrections=state.attempts.filter(attempt=>attempt.stage.startsWith(`${sourceAttempt.stage}:motif_receipts:`));
        if(priorCorrections.length>1||priorCorrections.some(attempt=>attempt.stage!==repair.stage))throw new HttpError(409,'composition_motif_receipt_origin_invalid','This section already owns a different metadata successor.');
        if(priorCorrections.length){
          const correctionStart=await read(priorCorrections[0],'started');
          if(stableJson(correctionStart.input)!==stableJson(repair.request.input)||correctionStart.instructions!==repair.request.instructions)
            throw new HttpError(409,'composition_motif_receipt_origin_invalid','The retained metadata successor belongs to a different authoring receipt or authority.');
        }
        await call(repair.stage,repair.request.input,repair.request.instructions,response=>repair.validate(response),repair.request.schema,{maxAttempts:1});
        const correctionAttempt=state.attempts.findLast(attempt=>attempt.stage===repair.stage);
        const result=authenticateFreshCompositionMotifCorrection({repair,attempt:correctionAttempt,
          started:await read(correctionAttempt,'started'),completion:await read(correctionAttempt,'completed')});
        unit=result.unit;unitBoundaryCompilation=result.boundaryAudit;unitEntryVoiceCompilation=result.entryVoiceAudit;unitEventIdentityCompilation=result.eventIdentityAudit;unitSourceAttemptId=sourceAttempt.id;
        state.motifReceiptCorrections||=[];
        if(state.motifReceiptCorrections.some(item=>item.targetOccurrenceId===occurrence.id))throw new HttpError(409,'composition_motif_receipt_origin_invalid','A section may attach only one metadata successor.');
        state.motifReceiptCorrections.push(result.motifReceiptCorrection);
        compactAttempt(sourceAttempt,{resolvedByAttemptId:correctionAttempt.id});
        attachStage(repair.stage);
      }
      state.units.push(unit);if(unitEventIdentityCompilation){state.eventIdentityCompilations||=[];state.eventIdentityCompilations.push({...unitEventIdentityCompilation,occurrenceId:occurrence.id,source:"provider_event_id_disambiguation",providerAttemptId:unitSourceAttemptId||[...state.attempts].reverse().find(attempt=>attempt.stage===`occurrence:${occurrence.id}`&&attempt.status==="completed")?.id||null});}if(unitEntryVoiceCompilation){state.entryVoiceCompilations||=[];state.entryVoiceCompilations.push({...unitEntryVoiceCompilation,source:"provider_authored_entry_voice",providerAttemptId:unitSourceAttemptId||[...state.attempts].reverse().find(attempt=>attempt.stage===`occurrence:${occurrence.id}`&&attempt.status==="completed")?.id||null});}if(unitBoundaryCompilation){state.boundaryReceiptCompilations||=[];state.boundaryReceiptCompilations.push({...unitBoundaryCompilation,source:"provider_authored_event_bounds",occurrenceId:occurrence.id,providerAttemptId:unitSourceAttemptId||[...state.attempts].reverse().find(attempt=>attempt.stage===`occurrence:${occurrence.id}`&&attempt.status==="completed")?.id||null});}state.failure=null;attachStage(`occurrence:${occurrence.id}`);
      if(sectionOnlyScope){
        if(state.units.length===plan.occurrences.length){
          state.composition=assemble({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,...(state.compositionTitle!==undefined?{title:state.compositionTitle}:{})});
          if(state.compositionTitle!==undefined&&state.composition.title!==state.compositionTitle)throw new HttpError(409,'composition_title_mismatch','The recovered arrangement title does not match the Song title captured when this run started.');
          validateCompositionSourceLocks(state.composition,plan,state.references);
          state.compositionSha256=sha256Hex(stableJson(state.composition));
        }
        await checkpoint('review_required');
        return {...(savedResponseRecovery?{recoveredOccurrenceId:occurrence.id}:{retriedOccurrenceId:occurrence.id}),status:'review_required'};
      }
      await checkpoint();
    }
    if(sectionOnlyScope)throw new HttpError(409,'composition_section_scope_invalid','No matching section was recovered.');
    await compactPreviouslyAttachedStages();
    state.failure=null;
    const composition=heldDraftReviewOnly?validateHeldDraftHistory(heldDraftSource).current.composition
      :assemble({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,...(state.compositionTitle!==undefined?{title:state.compositionTitle}:{})});
    if(state.compositionTitle!==undefined&&composition.title!==state.compositionTitle)throw new HttpError(409,'composition_title_mismatch','The completed composition title does not match the Song title captured when this run started.');
    validateCompositionSourceLocks(composition,plan,state.references);
    state.compositionSha256=sha256Hex(stableJson(composition)); state.composition=composition; await checkpoint();
    if(manualOnly){
      if(reviewCurrentOnly)validateCompositionCurrentReviewSelection({run:{...run,state}});
      // Review the exact retained arrangement, including any separately kept
      // correction, without dispatching saved automatic correction intents.
      await reviewCompletedScore(composition);
    }else if(state.semanticRepairIntents?.length&&!reviewPlanConformance){
      const manuallyChanged=(state.unitRecoveryAttachments||[]).length
        &&state.compositionSha256!==state.semanticRepairIntents[0].sourceCompositionSha256;
      if(manuallyChanged)await reviewCompletedScore(state.composition);
      if(state.planConformance?.status!=='pass'){
        const changed=await repairReviewedSections();
        if(changed||!manuallyChanged)await reviewCompletedScore(state.composition);
      }
    }else{
      await reviewCompletedScore(composition);
      if(await repairReviewedSections())await reviewCompletedScore(state.composition);
    }
    if(module&&state.planConformance?.status!=='pass')throw new HttpError(409,'composition_plan_conformance_required',
      `The complete score needs a correction to match its approved plan: ${(state.planConformance?.assessment?.issues||[]).join('; ')||'Review the saved requirement assessments.'}`);
    if(heldDraftReviewOnly){
      validateHeldDraftHistory(heldDraftSource);
      if(state.planConformance?.status!=='pass'||state.planConformance?.compositionSha256!==state.compositionSha256
        ||state.planConformance?.planSha256!==state.planSha256){
        throw new HttpError(409,'composition_plan_conformance_required','The corrected held draft needs a passing full-score review of its exact current Plan and composition.');
      }
    }
    return await finalizeReviewedCompositionProposal({...run,state},{repo,begin,save,checkpoint});
  } catch(error) {
    state.failure={code:error.code || 'composition_failed',message:error.message,at:new Date().toISOString()};
    await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status:error.code==='stale_plan_revision' ? 'stale':'review_required'});
    return {failure:state.failure};
  }
}
