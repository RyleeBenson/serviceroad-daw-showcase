import {sha256Hex,stableJson} from './domain.mjs';
import {sdSameUuid} from './source-development-runtime.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=sdSameUuid;
const time=value=>value instanceof Date?value.getTime():typeof value==='string'?Date.parse(value):NaN;
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const present=value=>value!=null&&value!==false&&(!Array.isArray(value)||value.length>0);
const pending=value=>Object.entries(value??{}).some(([key,item])=>present(item)&&/^(?:pending|worker|executionLease|ownerLease|continuation)|Lease$/.test(key));
const unfinished=attempts=>Object.values(attempts??{}).some(attempt=>!attempt||!['completed','failed','cancelled','blocked'].includes(attempt.status));

// A saved outcome must fence the latest owner/wake epoch, not merely an old
// terminal-looking parent. The original action and SQL rows are never changed.
function parkedEpoch(action,records,updatedAt,terminalAccounting=false){
 if(!Array.isArray(records)||!Number.isFinite(time(updatedAt)))return null;
 const notices=records.filter(row=>row.role==='assistant'&&row.kind==='notice');
 const originals=notices.filter(row=>same(row.context?.audioAction?.id,action.id));
 if(originals.length!==1||hash(originals[0].context.audioAction)!==hash(action))return null;
 const original=originals[0],bound=row=>same(row.threadId,original.threadId)&&same(row.context?.requestMessageId,action.requestMessageId);
 const resumes=notices.filter(row=>bound(row)&&same(row.context?.conversationAudioResume?.actionId,action.id)),owner=resumes.at(-1)??original;
 const wake=notices.filter(row=>bound(row)&&same(row.context?.conversationAudioObservation?.actionId,action.id)
  &&same(row.context.conversationAudioObservation.ownerOutcomeEpoch,owner.id)&&row.context.conversationAudioObservation.wake===true).at(-1);
 const epoch=wake??owner,outcome=notices.filter(row=>bound(row)&&same(row.context?.conversationAudioOutcome?.actionId,action.id)).at(-1),saved=outcome?.context.conversationAudioOutcome;
 return saved?.status==='outcome_unknown'&&saved.canContinue===false&&saved.error?.code==='aggregate_budget_paused'&&!saved.output
  &&(same(saved.outcomeEpoch,epoch.id)||saved.outcomeEpoch==null&&!wake&&!resumes.length)
  &&Number.isFinite(time(outcome.createdAt))&&Number.isFinite(time(epoch.createdAt))&&time(outcome.createdAt)>=time(epoch.createdAt)
  &&(terminalAccounting||time(outcome.createdAt)>=time(updatedAt))?epoch.id:null;
}

function retainedContext({action,record,state,ownerSubject,records,continuation,locallyActive}){
 if(locallyActive!==false||typeof ownerSubject!=='string'||!ownerSubject||record?.immutable?.executionIdentity?.subject!==ownerSubject
  ||action?.kind!=='audio_plan'||action.input?.type!=='audio_plan'||record?.kind!=='audio_plan'||record.version!==1
  ||record.id!==action.id||record.songId!==action.songId||record.actionSha256!==hash(action)||record.actionSha256!==hash(record.action)
  ||record.immutableSha256!==hash(record.immutable)||record.planSha256!==hash(record.plan)||record.phase!=='generating_step'
  ||record.plan?.steps?.length!==1||Object.keys(record.steps??{}).length!==1||state.steps?.length!==1
  ||record.error?.status!=='outcome_unknown'||record.error.code!=='aggregate_budget_paused'||record.error.canContinue!==false
  ||state?.status!=='outcome_unknown'||state.error?.code!==record.error.code||state.canContinue!==false||state.activeStepId!==record.activeStepId
  ||state.output||state.outputs?.length||state.childExecution||state.transcriptionObservation||state.children?.length||state.sourceSoundReview||state.sourceSoundRecovery
  ||pending(record)||unfinished(record.attempts)||unfinished(record.attemptHistory)||record.sourceSoundPreviews?.length||record.sourceSoundCandidates?.length||continuation&&continuation.status!=='settled')return null;
 const step=record.plan?.steps.find(x=>x.id===record.activeStepId),saved=record.steps?.[record.activeStepId],work=saved?.music?.sourceDevelopment,visible=state.steps?.filter(x=>x.id===record.activeStepId);
 if(step?.operation.kind!=='source_developed_recording'||saved?.status!=='running'||saved.output||saved.acceptance||!saved.action||saved.actionSha256!==hash(saved.action)
  ||saved.action.input?.type!=='source_development'||saved.action.audioPlanParentId!==action.id||saved.action.audioPlanStepId!==step.id||saved.action.songId!==action.songId
  ||pending(saved)||pending(saved.music)||unfinished(saved.music.attempts)||saved.music.sourceDevelopmentSha256!==hash(work)||!['dispatch_armed','terminal'].includes(work?.nativeAttempt?.status)||work.stepSha256!==hash(step)
  ||visible?.length!==1||visible[0].status!=='running'||visible[0].actionId!==saved.action.id||visible[0].output||visible[0].accepted)return null;
 // Cleanup may only update the retained terminal-accounting checkpoint after
 // the parked SQL outcome. Its exact evidence is independently verified below;
 // it does not create a new owner/wake epoch or authorize work.
 const epoch=parkedEpoch(action,records,record.updatedAt,work.nativeAttempt.status==='terminal');
 return epoch?{step,saved,work,epoch}:null;
}

/** No execution or accounting authority: an exact failed native execution may
 * be displayed as blocked even while its complete conservative hold is pending. */
export function inspectAudioPlanNativeTerminalStep(context){
 try{
  const retained=retainedContext(context),proof=context.nativeObservation;if(!retained)return null;
  const {step,saved,work,epoch}=retained;
  const complete=work.nativeAttempt.status==='terminal';
  if(proof?.version!=='source-development-terminal-failure-observation-v1'||proof.executionStatus!=='Failed'||proof.outstandingExecution!==false||proof.observationOnly!==true
   ||proof.accountingPending!==!complete||proof.accountingComplete!==complete||(complete?proof.terminalAccountingSha256!==hash(work.nativeAttempt.terminalAccounting):proof.terminalAccountingSha256!==undefined)
   ||proof.songId!==context.record.songId||proof.parentActionId!==context.action.id||proof.childActionId!==saved.action.id||proof.stepId!==step.id||proof.recordSha256!==hash(context.record)
   ||proof.jobId!==work.nativeAttempt.jobId||proof.attemptId!==work.nativeAttempt.attemptId||proof.nativeWireSha256!==work.nativeRequestSha256||proof.sourceUseDispatchSha256!==work.sourceUseDispatchSha256
   ||proof.runtimeTemplateSha256!==work.nativeRequest.runtime.templateSha256||proof.executionId!==`${proof.jobResourceId}/executions/${proof.executionName}`
   ||!['admissionSha256','executionTemplateSha256','armReadbackSha256','recordSha256'].every(key=>digest(proof[key])))return null;
  return {...proof,schedulerEpochId:epoch};
 }catch{return null;}
}

async function readNative(input,options){return (await import('./source-development-service.mjs')).observeSourceDevelopmentTerminalFailure(input,options);}
export async function observeAudioPlanNativeTerminalStep({action,state,ownerSubject,records,continuation,readRecord,readRecords,isLocallyActive,readNativeFailure=readNative,serviceOptions={}}){
 if(state?.status!=='outcome_unknown'||state.canContinue!==false||state.error?.code!=='aggregate_budget_paused')return null;
 try{
  const record=await readRecord(),context={action,state,ownerSubject,records,continuation,record,locallyActive:isLocallyActive()},retained=retainedContext(context);
  if(!retained)return null;
  const nativeObservation=await readNativeFailure({action:retained.saved.action,parentAction:action,stepId:retained.step.id},{...serviceOptions,identity:{subject:ownerSubject}});
  const currentRecords=await readRecords(),proof=inspectAudioPlanNativeTerminalStep({...context,records:currentRecords,nativeObservation,locallyActive:isLocallyActive()});
  if(!proof||proof.schedulerEpochId!==retained.epoch||hash(await readRecord())!==proof.recordSha256||isLocallyActive())return null;
  const blocker=proof.accountingComplete
   ?'The exact native execution failed. Its original accounting checkpoint is complete; saved work and conservative successor-budget carry remain unchanged. This attempt cannot be continued or replayed.'
   :'The exact native execution failed. Financial accounting remains pending; its full hold and saved work are retained. This attempt cannot be continued or replayed.';
  return {proof,state:{...state,status:'blocked',canContinue:false,blocker,error:{...state.error,status:'blocked',canContinue:false},accountingPending:proof.accountingPending,accountingComplete:proof.accountingComplete,
   nativeTerminalObservation:proof,steps:state.steps.map(step=>step.id===proof.stepId?{...step,status:'blocked',blocker}:step)}};
 }catch{return null;} // Unknown, raced or unavailable proof never enables a fresh request.
}
