import { renderArrangementDurably } from './arrangement-render-api.ts';
import type { SongPlanRead, OwnerInputVerification } from './control-api';
export type Beat = {n:number;d:number};
export type MusicalPlan = {
  schemaVersion:1;brief:string;style:string;durationSeconds:number;
  ownerInput?:{schemaVersion:1;brief:string|null;style:string|null;provenance:{origin:'owner_planning_request'|'owner_plan_edit';songId:string;baseRevisionId:string;requestMessageId?:string};contentHash:string};
  plannerProposal?:{brief:string;style:string};
  deferredLyrics?:{choice:string;occurrenceIds:string[]}[];
  parts:{id:string;name:string;role:string;kind:'pitched'|'percussion'|'vocal';required:boolean}[];
  sectionDefinitions?:{id:string;name:string;harmonicIntent:string;requiredPartIds:string[];recurringIdeaIds:string[]}[];
  occurrences:{sectionDefinitionId?:string|null;sectionOverrides?:string[];id:string;name:string;startBeat:Beat;durationBeats:Beat;requiredPartIds:string[];harmonicIntent:string;recurringIdeaIds:string[];transitionIntent:string}[];
  tempoMap:{atBeat:Beat;bpm:number}[];meterMap:{atBeat:Beat;numerator:number;denominator:number}[];
  motifs:{id:string;description:string}[];vocalTreatment:string;
  lyrics:{referenceId:string;sha256:string;text:string;origin:'supplied'|'requested_draft';placements:{occurrenceId:string;partId:string;startBeat:Beat;endBeat:Beat;textStart:number;textEnd:number}[]}[];
  referenceUses:{referenceId:string;role:string;exact:boolean;placements?:{occurrenceId:string;partId:string;startBeat:Beat;sourceStartBeat:Beat;sourceEndBeat:Beat}[]}[];protectedMaterial:{referenceId:string;description:string}[];ending:{occurrenceId:string;intent:string};openChoices:string[];
};
export type AudioObservationSet = {schemaVersion:1|2|3;execution?:{origin?:string;attemptId:string;startedAt?:string;finishedAt?:string;importAssociation?:{receiptId:string;importedAt:string;providerDispatchOccurred:false}};contentHash:string;identity:{observationSetId:string;sourceReferenceId:string;songId:string};source:{originalAssetId:string;originalSha256:string;selectedSamples:{startSample:string;endSample:string};sampleRateHz:number};preparation:{preparedSha256:string;sourceCropSha256:string};coverage:{uncoveredWindows:unknown[];truncation:boolean};qualification:string;observations:{id:string;category:string;description:string;sourceTimeEstimate:{startSeconds:number;endSeconds:number};timingToleranceMs:number;confidence:{value:number|null;calibrated:false};alternatives:string[]}[];components:{id:string;observedSound:string;possibleRoles:string[];pitchStatus:string;uncertainty:string[]}[]};
export type ProductionDecision = {schemaVersion:1;binding:{baseRevisionId:string;planHash:string;referenceSetHash:string;[key:string]:unknown};intent:{requestedOutcome:string;hardRequirements:{id:string;capability:string;description:string}[];softGoals:string[]};materials:{id:string;roleProposal:string;intentOrigin:string;sourceReferences:{referenceId:string;contentHash:string}[];preserveDimensions:string[];changeDimensions:string[];uncertainDimensions:string[];omittedReason?:string}[];operations:{id:string;kind:string;expectedAudibleChange:string;requiredCapabilities:string[];unresolvedAssumptions:string[];parameters?:{operations?:unknown[];[key:string]:unknown}}[];application?:{originalDecisionHash:string;batchHash:string;appliedFromRevisionId:string;beforeArrangementHash:string;afterArrangementHash:string;operations:unknown[]};openIssues:{id:string;kind:string;message:string}[]};
export type MusicReference={id:string;contentHash:string;kind:string;intendedRole:string;reviewState:'confirmed'|'needs_review';byteCount?:number|string;contentType?:string;fileName?:string;audioObservationSet?:AudioObservationSet;observations?:string;text?:string;origin?:string;assetId?:string;startSample?:number;endSample?:number;sampleRateHz?:number;analysis?:unknown;importFailure?:{code:string;message:string};symbolic?:unknown;provenance?:{transcriptionRequestId?:string};transcription?:{rawAbc:string;rawAbcSha256:string;currentAbc:string;currentAbcSha256:string;selectionHash:string;status:string;importStatus:string;uncertainty:unknown;parserWarnings?:unknown[];claims:{humanMusicalReviewRecorded:boolean;perfectTranscription:boolean}}};
export type PlanReview={id:string;planRevisionId:string;planSha256:string;referenceSetSha256:string;engineeringDecision:boolean};
export type ReviewState={ownerInputVerification?:OwnerInputVerification;engineeringFixture?:boolean;baseRevisionId:string;contentHash:string;referenceSetSha256:string;review:PlanReview|null};
/** Allowlisted saved metadata only. Provider payloads, prompts and headers stay server-side. */
export type CompositionAttemptDiagnostic={
  source:'saved_summary'|'immutable_receipt';receiptEventType?:string;receiptSha256?:string;
  providerError?:{type?:string|null;code?:string|null;message?:string|null;param?:string|null};
  transportError?:{name?:string;code?:string;causeName?:string;causeCode?:string};
  httpStatus?:number;providerRequestId?:string;responseId?:string;correlationId?:string;
  status?:string;outcome?:string;startedAt?:string;dispatchedAt?:string;completedAt?:string;
  terminalEventType?:string|null;streamEventCount?:number;streamByteCount?:number;partialTruncated?:boolean;streamSha256?:string;readError?:string;
};
export type CompositionAttempt={id?:string;stage:string;status:string;validationFailed?:boolean;startedAt?:string;completedAt?:string;error?:{code?:string;message?:string;at?:string}|null;diagnostic?:CompositionAttemptDiagnostic};
export type FactualReviewSource={sourceAssessmentAttemptId:string;sourceCitationRepairAttemptId:string;sourceReportSha256:string;sourceCitationDecisionId:string};
export type CompositionRun={id:string;reviewId?:string;createdAt?:string;status:'queued'|'running'|'review_required'|'cancelled'|'completed'|'stale';proposalId:string|null;leaseExpiresAt?:string;stateSha256?:string;state:{assessmentReceiptRecovery?:{sourceAttemptId:string;stage:string;compositionSha256:string};factualReviewSource?:FactualReviewSource;seedSource?:{kind:string};citationRepairRecoveryMode?:{mode:'citation_repair_only_v2';id:string;compositionSha256?:string}|null;citationRepairRecoveryDecisions?:{id:string}[];requiresPlanConformance?:boolean;reviewCurrentSelected?:boolean;reviewCurrentMode?:{decisionId:string}|null;manualRecoveryMode?:{mode:'manual_only'|'automatic';decisionId?:string}|null;unitRecoveryAttachments?:{decisionId:string}[];compositionSha256?:string|null;savedResponseRecovery?:{attemptId:string;stage:string;occurrenceId:string}|null;unknownStreamRecovery?:{attemptId:string;stage:string;occurrenceId:string;previousRequestMayHaveCompleted:true}|null;interruptionRecovery?:{attemptId:string;stage:string;occurrenceId:string}|null;baseRevisionId?:string;planSha256?:string;referenceSetSha256?:string;units:{occurrenceId:string}[];attempts:CompositionAttempt[];planConformance?:{status:string;planSha256?:string;compositionSha256?:string;referenceSetSha256?:string;evidenceSha256?:string;failedOccurrenceIds:string[];assessment:{issues:string[];requirementAssessments:{requirementId:string;status:string;reason:string}[]}}|null;unitRecoveryDecisions?:{id:string;status:string;source:{mode?:'validation_failed'|'semantic_conformance'|'continuation_source';replacesExistingUnit?:boolean;occurrenceId:string;attemptId?:string};reason:string}[];composition?:unknown;failure?:{message:string;code:string;at?:string}|null;planDocument:{musicalPlan:MusicalPlan}}};
async function call<T>(songId:string,resource:string,body?:unknown,options:RequestInit={}):Promise<T> {
  const r=await fetch(`/control/v1/songs/${encodeURIComponent(songId)}/${resource}`,body===undefined ? options:{...options,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  let value;
  try { value=await r.json(); }
  catch { throw new Error(`The Song service returned an unreadable response (HTTP ${r.status}). Saved work may still exist; refresh saved work before retrying.`); }
  if(!r.ok)throw Object.assign(new Error(value?.error?.message || 'The Song action failed.'),{code:value?.error?.code,status:r.status});return value;
}
export const listMusicReferences=(id:string)=>call<{references:MusicReference[]}>(id,'references');
export const addMusicReference=(id:string,input:unknown)=>call<{reference:MusicReference}>(id,'references',input);
export const reviewMusicReference=(id:string,reference:MusicReference,reviewedEvents?:unknown[],observations?:string)=>call<{reference:MusicReference;plan?:SongPlanRead}>(id,`references/${reference.id}/confirm`,{contentHash:reference.contentHash,...(reviewedEvents?{reviewedEvents}:{}),...(observations!==undefined?{observations}:{})});
export const analyzeMusicReference=(id:string,reference:MusicReference,reviewedEvents?:unknown[],observations?:string)=>call<{reference:MusicReference;plan?:SongPlanRead}>(id,`references/${reference.id}/analyze`,{});
export const readPlanReview=(id:string)=>call<ReviewState>(id,'plan-review');
export const approvePlan=(id:string,state:ReviewState)=>call<{review:PlanReview}>(id,'plan-review',{baseRevisionId:state.baseRevisionId,contentHash:state.contentHash});
export const prepareMusicalPlan=(id:string,input:{baseRevisionId:string;brief:string;style:string;writeOriginalLyrics:boolean})=>call<{plan:SongPlanRead}>(id,'musical-plan',input);
export const recoverMusicalPlan=(id:string,input:{baseRevisionId:string;recoverRequestId:string;acknowledgeUnfinishedPlanning:true})=>call<{plan:SongPlanRead;planningDisposition?:'partial_draft';partialRecovery?:{schemaVersion:1;sourceRequestId:string;sourceCandidateSha256:string;referenceSetSha256:string;draftSha256:string;compiler:string;sourceOccurrenceBindings:{sourceOccurrenceId:string;sectionInstanceId:string}[];unresolvedTiming:true;audioProduced:false;modelReplayed:false}}>(id,'musical-plan',input);
export const listCompositionRuns=(id:string)=>call<{runs:CompositionRun[];capabilities?:{composerInferenceEnabled?:boolean;compositionContinuation?:boolean;reviewSavedArrangement?:boolean;reviewUnknownResponse?:boolean;savedCompositionScore?:boolean}}>(id,'composition-runs');
/** Explicit read-only lookup of existing evidence; never selects a review or provider retry. */
export async function readCompositionRunDiagnostics(songId:string,runId:string,signal?:AbortSignal):Promise<{run:CompositionRun;stateSha256:string}> {
  const value=await call<{run:CompositionRun;stateSha256:string}>(songId,`composition-runs/${encodeURIComponent(runId)}?diagnostics=1`,undefined,{cache:'no-store',...(signal?{signal}:{})});
  if(!value?.run||value.run.id!==runId||!Array.isArray(value.run.state?.attempts)
    ||typeof value.stateSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.stateSha256)||value.run.stateSha256!==value.stateSha256)
    throw new Error('Saved provider details are incomplete. Refresh saved work before reading them again.');
  return value;
}
export const reviewSavedArrangement=(id:string,run:CompositionRun,review:ReviewState)=>call<{run:CompositionRun;stateSha256:string}>(id,`composition-runs/${run.id}/review`,{baseRevisionId:review.baseRevisionId,reviewId:review.review?.id,expectedStateSha256:run.stateSha256,reason:'Review this exact saved arrangement against my approved plan while preserving all completed musical parts.'});
/** Explicit one-shot re-review of unchanged music; prior assessment remains saved. */
export function reviewFactualArrangement(id:string,run:CompositionRun,review:ReviewState){
  const source=run.state.factualReviewSource;
  if(!source||run.status!=='review_required'||!run.stateSha256||!review.review
    ||!['sourceAssessmentAttemptId','sourceCitationRepairAttemptId','sourceCitationDecisionId'].every(key=>typeof source[key as keyof FactualReviewSource]==='string'&&source[key as keyof FactualReviewSource].trim())
    ||!/^[a-f0-9]{64}$/.test(source.sourceReportSha256))
    throw new Error('Refresh the saved assessment and current Plan approval before reviewing this unchanged arrangement again.');
  return call<{run:CompositionRun;stateSha256:string}>(id,`composition-runs/${run.id}/review`,{
    baseRevisionId:review.baseRevisionId,reviewId:review.review.id,expectedStateSha256:run.stateSha256,
    factualReviewOnly:true,factualReviewSource:{...source},
    reason:'Reassess this exact unchanged saved arrangement using explicit current event kinds and rational timing after an apparent factual interpretation error. Preserve the original assessment and receipts. Make one fresh assessment without regenerating music or assuming a pass.'
  });
}
/** Saved-result cleanup only; the server never dispatches a model from this action. */
export function recoverSavedCompositionReview(id:string,run:CompositionRun,review:ReviewState){
  const recovery=run.state.assessmentReceiptRecovery;
  if(run.status!=='review_required'||run.proposalId||!recovery
    ||!recovery.sourceAttemptId||recovery.compositionSha256!==run.state.compositionSha256
    ||!/^[a-f0-9]{64}$/.test(run.stateSha256||'')||!review.review
    ||run.reviewId!==review.review.id||run.state.baseRevisionId?.toLowerCase()!==review.baseRevisionId.toLowerCase()
    ||run.state.planSha256!==review.contentHash||run.state.referenceSetSha256!==review.referenceSetSha256
    ||run.state.unitRecoveryDecisions?.some(item=>item.status==='pending'))
    throw new Error('Refresh the saved review and current plan approval before using this result.');
  return call<{run:CompositionRun;stateSha256:string}>(id,`composition-runs/${run.id}/recover-saved-review`,{
    expectedStateSha256:run.stateSha256,baseRevisionId:review.baseRevisionId,reviewId:review.review.id,
    sourceAttemptId:recovery.sourceAttemptId
  });
}
export type CitationRepairCandidate={baseRevisionId:string;reviewId:string;expectedStateSha256:string;sourceAttemptId:string;failedRepairAttemptId:string;resumeSelection?:{decisionId:string;decisionSha256:string;recoveryAttemptId:string}};
export type CitationReconciliationCandidate=CitationRepairCandidate&{decisionId:string;recoveryAttemptId:string;decisionSha256:string};
type CitationRepairReason={code:string;message:string;missingFields?:string[]};
export type CitationRepairStatus=
  |{status:'eligible';candidate:CitationRepairCandidate;reason:CitationRepairReason|null}
  |{status:'reconcilable';candidate:CitationReconciliationCandidate;reason:CitationRepairReason|null}
  |{status:'unavailable'|'used';candidate:null;reason:CitationRepairReason};
const citationCandidateFields=['baseRevisionId','reviewId','expectedStateSha256','sourceAttemptId','failedRepairAttemptId'] as const;
function validCitationCandidate(candidate:unknown):candidate is CitationRepairCandidate {
  if(!candidate||typeof candidate!=='object')return false;
  const value=candidate as Record<string,unknown>;
  return citationCandidateFields.every(field=>typeof value[field]==='string'&&(value[field] as string).trim().length>0)
    &&/^[a-f0-9]{64}$/.test(value.expectedStateSha256 as string)
    &&(value.resumeSelection===undefined||validCitationResumeSelection(value.resumeSelection));
}
function validCitationResumeSelection(selection:unknown):selection is NonNullable<CitationRepairCandidate['resumeSelection']> {
  if(!selection||typeof selection!=='object'||Array.isArray(selection))return false;
  const value=selection as Record<string,unknown>,fields=['decisionId','decisionSha256','recoveryAttemptId'];
  return Object.keys(value).length===fields.length
    &&fields.every(field=>Object.hasOwn(value,field)&&typeof value[field]==='string'&&(value[field] as string).trim().length>0)
    &&/^[a-f0-9]{64}$/.test(value.decisionSha256 as string);
}
function validCitationReconciliationCandidate(candidate:unknown):candidate is CitationReconciliationCandidate {
  if(!validCitationCandidate(candidate))return false;
  const value=candidate as CitationReconciliationCandidate;
  return (['decisionId','recoveryAttemptId'] as const).every(field=>typeof value[field]==='string'&&value[field].trim().length>0)
    &&typeof value.decisionSha256==='string'&&/^[a-f0-9]{64}$/.test(value.decisionSha256);
}
/** Display routing only: eligibility and all recovery pins come from authenticated server state. */
export function hasCurrentReviewCitationRecovery(run:CompositionRun):boolean {
  if(run.status==='completed')return false;
  const citationStage=/^plan_conformance(?:_review_v5)?_citation_repair(?:_v2)?:([a-f0-9]{64})$/;
  // Display only: the server authenticates the consumed recovery and every edit.
  if(run.state.seedSource?.kind==='held_complete_draft_continuation'
    &&run.state.unitRecoveryAttachments?.length&&run.state.citationRepairRecoveryMode?.compositionSha256
    &&run.state.compositionSha256!==run.state.citationRepairRecoveryMode.compositionSha256){
    // A consumed recovery belongs to its earlier score. A distinct completed
    // assessment with its own failed citation stage exposes fresh eligibility.
    return !!run.state.compositionSha256&&run.state.attempts.some(attempt=>citationStage.exec(attempt.stage)?.[1]===run.state.compositionSha256);
  }
  return !!run.state.citationRepairRecoveryMode||!!run.state.citationRepairRecoveryDecisions?.length
    ||run.state.attempts.some(attempt=>{
      const score=citationStage.exec(attempt.stage)?.[1];
      return !!score&&(!run.state.compositionSha256||score===run.state.compositionSha256);
    });
}
export async function readCitationRepairStatus(songId:string,runId:string,signal?:AbortSignal):Promise<CitationRepairStatus> {
  const value=await call<CitationRepairStatus>(songId,`composition-runs/${encodeURIComponent(runId)}/repair-citations`,undefined,{cache:'no-store',...(signal?{signal}:{})});
  const validReason=value?.reason&&typeof value.reason.code==='string'&&typeof value.reason.message==='string'&&value.reason.message.trim()
    &&(value.reason.missingFields===undefined||Array.isArray(value.reason.missingFields)&&value.reason.missingFields.every(field=>typeof field==='string'));
  if(!value||!['eligible','reconcilable','unavailable','used'].includes(value.status)
    ||(value.status==='eligible'?(!validCitationCandidate(value.candidate)||(value.reason!==null&&!validReason))
      :value.status==='reconcilable'?(!validCitationReconciliationCandidate(value.candidate)||(value.reason!==null&&!validReason))
        :(value.candidate!==null||!validReason)))
    throw new Error('Citation repair status is incomplete. Check saved citation repair status before selecting this action.');
  return value;
}
export function repairSavedReviewCitations(songId:string,runId:string,candidate:CitationRepairCandidate) {
  if(!validCitationCandidate(candidate))throw new Error('Check saved citation repair status before selecting this action.');
  return call<{run:CompositionRun;stateSha256:string}>(songId,`composition-runs/${encodeURIComponent(runId)}/repair-citations`,{
    baseRevisionId:candidate.baseRevisionId,reviewId:candidate.reviewId,expectedStateSha256:candidate.expectedStateSha256,
    sourceAttemptId:candidate.sourceAttemptId,failedRepairAttemptId:candidate.failedRepairAttemptId,
    ...(candidate.resumeSelection?{resumeSelection:{decisionId:candidate.resumeSelection.decisionId,decisionSha256:candidate.resumeSelection.decisionSha256,recoveryAttemptId:candidate.resumeSelection.recoveryAttemptId}}:{}),
    reason:candidate.resumeSelection
      ?'Resume this exact saved citation-only selection using its one unused original request after authoritative lock proof. Do not create a new selection or reset its budget. Preserve its musical findings, verdicts, and saved notes; keep a negative review held for attention.'
      :'Repair only the missing event citations in this retained review once. Preserve its musical findings, verdicts, and saved notes; keep a negative review held for attention.'
  });
}
/** Attach the authenticated completed receipt only; this endpoint never requests inference. */
export function reconcileSavedReviewCitations(songId:string,runId:string,candidate:CitationReconciliationCandidate) {
  if(!validCitationReconciliationCandidate(candidate))throw new Error('Check saved citation repair status before recovering the saved result.');
  return call<{run:CompositionRun;stateSha256:string}>(songId,`composition-runs/${encodeURIComponent(runId)}/reconcile-citations`,{
    baseRevisionId:candidate.baseRevisionId,reviewId:candidate.reviewId,expectedStateSha256:candidate.expectedStateSha256,
    sourceAttemptId:candidate.sourceAttemptId,failedRepairAttemptId:candidate.failedRepairAttemptId,
    decisionId:candidate.decisionId,recoveryAttemptId:candidate.recoveryAttemptId,decisionSha256:candidate.decisionSha256
  });
}
export const composePlan=(id:string,state:ReviewState,idempotencyKey:string)=>call<{run:CompositionRun}>(id,'composition-runs',{baseRevisionId:state.baseRevisionId,reviewId:state.review?.id,idempotencyKey});
export const continueReviewedComposition=(id:string,state:ReviewState,source:CompositionRun,idempotencyKey:string)=>call<{run:CompositionRun}>(id,'composition-runs',{baseRevisionId:state.baseRevisionId,reviewId:state.review?.id,sourceRunId:source.id,sourceCompositionSha256:source.state.compositionSha256,idempotencyKey});
export const continueHeldCompositionDraft=(id:string,state:ReviewState,source:CompositionRun,idempotencyKey:string)=>call<{run:CompositionRun}>(id,'composition-runs',{baseRevisionId:state.baseRevisionId,reviewId:state.review?.id,sourceMode:'held_complete_draft',sourceRunId:source.id,sourceCompositionSha256:source.state.compositionSha256,sourceStateSha256:source.stateSha256,idempotencyKey});
export const cancelComposition=(id:string,run:CompositionRun)=>call<{run:CompositionRun}>(id,`composition-runs/${run.id}/cancel`,{});
export const retryUnknownCompositionSection=(id:string,run:CompositionRun,review:ReviewState,acknowledgeUnknownOutcome:boolean)=>call<{run:CompositionRun;stateSha256:string}>(id,`composition-runs/${run.id}/retry-unknown-section`,{attemptId:run.state.unknownStreamRecovery?.attemptId,expectedStateSha256:run.stateSha256,baseRevisionId:review.baseRevisionId,reviewId:review.review?.id,acknowledgeUnknownOutcome,reason:'I understand the previous request may have completed unseen and want to retry this exact missing section once while preserving the saved sections.'});
/** Only server-advertised, current-plan recovery may consume a retained response. */
export function canRecoverSavedCompositionResponse(run:CompositionRun,review:ReviewState|null):boolean {
  const recovery=run.state.savedResponseRecovery;
  return ['review_required','cancelled'].includes(run.status)&&!!recovery
    &&typeof recovery.attemptId==='string'&&recovery.attemptId.length>0
    &&recovery.stage===`occurrence:${recovery.occurrenceId}`
    &&run.state.planDocument?.musicalPlan?.occurrences?.[run.state.units.length]?.id===recovery.occurrenceId
    &&/^[a-f0-9]{64}$/.test(run.stateSha256||'')&&!!review?.review?.id
    &&typeof review.baseRevisionId==='string'&&review.baseRevisionId.length>0
    &&/^[a-f0-9]{64}$/.test(review.contentHash||'')&&/^[a-f0-9]{64}$/.test(review.referenceSetSha256||'')
    &&run.reviewId===review.review.id&&run.state.baseRevisionId===review.baseRevisionId&&review.review.planRevisionId===review.baseRevisionId
    &&run.state.planSha256===review.contentHash&&review.review.planSha256===review.contentHash
    &&run.state.referenceSetSha256===review.referenceSetSha256&&review.review.referenceSetSha256===review.referenceSetSha256
    &&!run.state.unitRecoveryDecisions?.some(item=>item.status==='pending');
}
export const recoverSavedCompositionResponse=async(id:string,run:CompositionRun,review:ReviewState)=>{
  if(!canRecoverSavedCompositionResponse(run,review))throw new Error('Refresh the saved response and current plan approval before recovering it.');
  return call<{run:CompositionRun;stateSha256:string}>(id,`composition-runs/${run.id}/recover-saved-section-response`,{
    attemptId:run.state.savedResponseRecovery!.attemptId,expectedStateSha256:run.stateSha256,
    baseRevisionId:review.baseRevisionId,reviewId:review.review!.id
  });
};
export const resumeComposition=(id:string,run:CompositionRun,acknowledgeUnknownOutcome:boolean,manualRecoveryOnly?:boolean)=>call<{run:CompositionRun}>(id,`composition-runs/${run.id}/resume`,{acknowledgeUnknownOutcome,...(manualRecoveryOnly!==undefined?{manualRecoveryOnly,recoveryStateSha256:run.stateSha256}:{}),...(acknowledgeUnknownOutcome&&run.state.interruptionRecovery?{interruptionAttemptId:run.state.interruptionRecovery.attemptId,expectedStateSha256:run.stateSha256,reason:'I reviewed the retained sections and acknowledge that the interrupted request may have reached the composer; retry this missing section once.'}:{})});

export type RecoveryUnit={schemaVersion:number;occurrenceId:string;voices:{id:string;partId:string;name:string;kind:'pitched'|'percussion'|'vocal';[key:string]:unknown}[];events:{id:string;partId:string;voiceId:string;startBeat:Beat;durationBeats:Beat;kind:'note'|'chord'|'percussion'|'rest';midi?:number;pitchesMidi?:number[];hitName?:string;hitMidi?:number;[key:string]:unknown}[];[key:string]:unknown};
export type UnitRecoveryCandidate={runId:string;runStateSha256:string;candidateSha256:string;baselineUnit:RecoveryUnit;source:{mode?:'validation_failed'|'semantic_conformance'|'continuation_source';targetUnitIndex?:number;replacesExistingUnit?:boolean;occurrenceId:string;attemptId?:string}};
export type UnitRecoveryProposal={id:string;status:string;correctedUnit:RecoveryUnit;correctedUnitSha256:string;proposalSha256:string;changes:unknown;reason:string};
export const readUnitCorrection=async(songId:string,runId:string,occurrenceId?:string,attemptId?:string)=>{
  const query=new URLSearchParams();if(occurrenceId)query.set('occurrenceId',occurrenceId);if(attemptId)query.set('attemptId',attemptId);
  const result=await call<{candidate:UnitRecoveryCandidate;proposal:UnitRecoveryProposal|null}>(songId,`composition-runs/${runId}/correction${query.size?`?${query}`:''}`);
  if(attemptId&&result.candidate.source.attemptId?.toLowerCase()!==attemptId.toLowerCase())throw new Error('The composer response changed. Refresh saved work before opening it.');
  return result;
};
export const proposeUnitCorrection=(songId:string,candidate:UnitRecoveryCandidate,correctedUnit:RecoveryUnit,reason:string,engineeringDecision:boolean)=>call<{run:CompositionRun;proposal:UnitRecoveryProposal;runStateSha256:string}>(songId,`composition-runs/${candidate.runId}/correction`,{attemptId:candidate.source.attemptId,...(candidate.source.mode==='semantic_conformance'||candidate.source.mode==='continuation_source'?{occurrenceId:candidate.source.occurrenceId}:{}),expectedStateSha256:candidate.runStateSha256,candidateSha256:candidate.candidateSha256,correctedUnit,reason,engineeringDecision});
export const reviewUnitCorrection=(songId:string,runId:string,proposal:UnitRecoveryProposal,expectedStateSha256:string,keep:boolean)=>call<{run:CompositionRun;runStateSha256:string}>(songId,`composition-runs/${runId}/${keep?'keep':'dismiss'}-correction`,{proposalId:proposal.id,proposalSha256:proposal.proposalSha256,expectedStateSha256});

export const readSavedCompositionScore=(songId:string,runId:string)=>call<{runId:string;status:string;baseRevisionId:string;compositionSha256:string;stateSha256:string;composition:import('./composition-v3').CompositionV3}>(songId,`composition-runs/${encodeURIComponent(runId)}/score`);

export type ProductionDecisionReceipt={plan?:SongPlanRead;publishedRevision?:SongPlanRead['currentRevision'];attemptId?:string;baseRevisionId?:string;createdAt?:string;updatedAt?:string;status:string;message?:string;savedResponse?:boolean;validationFailure?:{code:string;message:string};failure?:{code:string;message:string};providerEvidenceRetained?:boolean;cancellationUnavailable?:boolean;requiresReview?:boolean;decision?:ProductionDecision;
  workflow?:{status:string;updatedAt?:string};provider?:{status:string};candidate?:{status:string};publication?:{status:string;revisionId?:string;planRevisionId?:string};application?:{status:string};evidence?:{request?:boolean;rawResponse?:boolean;expandedCandidate?:boolean;validation?:boolean}};
export type ProductionHistoryPage={attempts:ProductionDecisionReceipt[];cursor:string|null;partial:boolean;activeAttemptId:string|null};
async function productionResponse(response:Response) {
  try { return await response.json(); }
  catch { throw Object.assign(new Error(`The Song service returned an unreadable response (HTTP ${response.status}). This request may still be running. Its saved status will be checked without starting another request.`),{code:'production_response_unreadable',status:response.status}); }
}
export async function prepareProductionDecision(songId:string,baseRevisionId:string,idempotencyKey:string):Promise<ProductionDecisionReceipt> {
  const response=await fetch(`/control/v1/songs/${encodeURIComponent(songId)}/production-decisions`,{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':idempotencyKey},body:JSON.stringify({baseRevisionId})});
  const value=await productionResponse(response);if(!response.ok){if(value?.error?.code==='provider_dispatch_disabled'||value?.error?.details?.admission==='not_started')return{attemptId:'',status:'not_admitted',message:value.error.message};throw Object.assign(new Error(value?.error?.message||'Production choices could not be prepared.'),{code:value?.error?.code,details:value?.error?.details,status:response.status});}return value;
}
export async function listProductionDecisionHistory(id:string,cursor:string|null=null):Promise<ProductionHistoryPage>{
  const suffix=cursor?`?cursor=${encodeURIComponent(cursor)}`:'';
  const response=await fetch(`/control/v1/songs/${encodeURIComponent(id)}/production-decisions/history${suffix}`,{cache:'no-store'});
  const value=await productionResponse(response);
  if(!response.ok)throw Object.assign(new Error(value?.error?.message||'Saved producer history could not be checked.'),{code:value?.error?.code,status:response.status});
  if(!Array.isArray(value?.attempts)||!(value.cursor===null||typeof value.cursor==='string')||typeof value.partial!=='boolean'||!(value.activeAttemptId===null||typeof value.activeAttemptId==='string'))throw new Error('The Song service returned incomplete producer history. Refresh saved work before asking again.');
  return value;
}
export async function readProductionDecision(id:string,attemptId:string):Promise<ProductionDecisionReceipt>{
  const response=await fetch(`/control/v1/songs/${encodeURIComponent(id)}/production-decisions/${encodeURIComponent(attemptId)}`,{cache:'no-store'});const value=await productionResponse(response);
  if(response.status===404&&value?.error?.code==='not_found')return {status:'not_found'};
  if(!response.ok)throw Object.assign(new Error(value?.error?.message||'Saved production work could not be checked.'),{code:value?.error?.code,status:response.status});return value;
}
export const cancelProductionDecision=(id:string,attemptId:string)=>call<ProductionDecisionReceipt>(id,`production-decisions/${attemptId}/cancel`,{});
export const recoverProductionDecision=(id:string,attemptId:string)=>call<ProductionDecisionReceipt>(id,`production-decisions/${attemptId}/recover`,{});

export const applyProductionArrangement=(id:string,planRevisionId:string,productionDecisionHash:string)=>call<{applied:true;reused:boolean;plan:SongPlanRead}>(id,'arrangement/production/apply',{planRevisionId,productionDecisionHash});
export type ProductionCompositionPreflight={planRevisionId:string;productionDecisionHash:string;compilation:{status:'executable'|'capability_blocked'|'stale';execution?:{adapter:string;producesAudio:false;requiresDeliberateApply:true};operations:unknown[];unsatisfiedRequirements?:{reason:string}[]}};
export const preflightProductionComposition=(id:string)=>call<ProductionCompositionPreflight>(id,'production-composition');
export const applyProductionComposition=(id:string,planRevisionId:string,productionDecisionHash:string)=>call<{applied:true;reused:boolean;audioProduced:false;plan:SongPlanRead;application:unknown}>(id,'production-composition/apply',{planRevisionId,productionDecisionHash});

export type ProductionArrangementPreflight={status:'executable'|'review_required'|'capability_blocked'|'stale';contentHash:string;binding:{currentRevisionId:string};unsatisfiedRequirements:{missingCapability:string;reason:string}[];operations:{kind:string;conversionLosses:string[]}[]};
export const preflightProductionArrangement=(id:string,planRevisionId:string)=>call<{preflight:ProductionArrangementPreflight}>(id,'arrangement/preflight',{planRevisionId});
export async function renderProductionArrangement(id:string,planRevisionId:string,compilationHash:string,signal?:AbortSignal):Promise<{render:import('./control-api').ArrangementRenderReceipt}>{
 return renderArrangementDurably(id, planRevisionId, { compilationHash, retryFailed: true, signal });
}
