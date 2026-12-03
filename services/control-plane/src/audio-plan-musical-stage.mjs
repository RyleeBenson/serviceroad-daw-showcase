import { prepareAggregateComposerStage, settleAggregateComposerCompletion } from './aggregate-stage-budget.mjs';
import { assertSemanticSourceAuthoringAdmission } from './audio-plan-source-listening.mjs';
import { assertPredecessorAuthoringAdmission, needsPredecessorListening } from './audio-plan-predecessor-listening.mjs';
import {randomUUID} from 'node:crypto';
import {HttpError,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {invokePhaseALuna,inspectAudioPlanRequestBudgetRecovery} from './phase-a-provider.mjs';
import {assertComposerDispatchEnabled} from './provider-dispatch.mjs';
import { authorizedAudioPlanAuthoringSuccessor } from './audio-plan-authoring-rate-limit-recovery.mjs';
import { musicalAttemptFailureStatus, composerOutputLimitDisplay } from './phase-a-terminal-outcome.mjs';
const hash=value=>sha256Hex(stableJson(value));
const fail=(code,message)=>{throw new HttpError(409,code,message);};
// Match the provider's twenty-minute request window plus the existing planner
// observation margin. Stored older deadlines are never rewritten or reopened.
const OBSERVATION_MS=21*60*1000;
function budgetAuthorization(record,stepId,stage,prior){
 const music=record.steps[stepId]?.music,preview=music?.reviewPreviewAuthority?record.sourceSoundPreviews?.find(p=>p.id===music.reviewPreviewAuthority.previewId):null;
 const proof=preview?.requestBudgetRecovery?.receipt??record.musicalRecoveries?.findLast(r=>r.proof?.stepId===stepId&&r.proof?.receipt?.version==='audio-plan-request-budget-recovery-v1')?.proof.receipt;
 if(!proof||proof.version!=='audio-plan-request-budget-recovery-v1'||proof.stepId!==stepId||proof.stage!==stage||proof.priorAttemptSha256!==hash(prior)||proof.requestSha256!==prior.requestSha256
   ||proof.sourceSha256!==hash(music.sources)||proof.profileSha256!==music.profileSha256||proof.qualificationSha256!==music.qualificationSha256
   ||proof.budgetProofSha256!==hash(proof.budgetProof)||prior.status!=='not_dispatched'||prior.dispatchedAt||prior.completion)return null;
 const current=inspectAudioPlanRequestBudgetRecovery({request:prior.request,failure:prior.failure});
 if(!current||hash(current)!==proof.budgetProofSha256)return null;
 for(const a of proof.completedAttempts??[]){const saved=music.attempts[a.stage];if(!saved||saved.status!=='completed'||saved.attemptId!==a.attemptId||saved.requestSha256!==a.requestSha256||saved.completionSha256!==a.completionSha256)return null;}
 return proof;
}

/** One provider stage in the existing parent journal. Observation and expiry
 * never authorize another dispatch. Completed bytes are retained before any
 * musical validation, and each write rechecks exact step ownership. */
export async function runAudioPlanMusicalStage({action,stepId,stage,request,store,verifyCurrent,invoke=invokePhaseALuna,signal,listenerOptions={}}){
 if(typeof stage!=='string'||!stage||stage.length>192)fail('audio_plan_music_stage_invalid','Use an exact bounded musical stage identity.');
 let record=(await store.read(action)).value;
 const step=record.plan?.steps.find(item=>item.id===stepId);
 if(!['perform_composed_part','reinterpret_recording'].includes(step?.operation.kind)||record.activeStepId!==stepId)fail('audio_plan_music_stage_changed','The saved musical step is no longer active.');
 const requestSha256=hash(request),prior=record.steps[stepId]?.music?.attempts?.[stage];
 if(stage.startsWith('reinterpret-authoring-recovery:')&&!authorizedAudioPlanAuthoringSuccessor(record,stepId,stage,request))
  fail('audio_plan_authoring_recovery_changed','The exact rate-limit successor has no saved explicit Continue authority.');
 let correction=null;
 if(prior){
  // A larger allowance applies only to never-admitted stages. An older stage
  // may match the new profile only when every other request field is identical.
  const retainedBudgetOnly=prior.request?.outputBudgetProfile==='audio-plan-v1'
   &&request.outputBudgetProfile==='audio-plan-authoring-v2'
   &&prior.requestSha256===hash({...request,outputBudgetProfile:'audio-plan-v1'});
  if(prior.requestSha256!==hash(prior.request)||prior.requestSha256!==requestSha256&&!retainedBudgetOnly)fail('audio_plan_music_stage_changed','The retained musical request has different inputs.');
  if(prior.status==='completed'){await settleAggregateComposerCompletion({record,receipt:prior.financialReservation,completion:prior.completion},listenerOptions);return structuredClone(prior);}
  if(['armed','dispatched'].includes(prior.status)&&Date.now()<Date.parse(prior.observationDeadline))fail('audio_plan_in_progress','The saved musical request is still being observed.');
  correction=requestSha256===prior.requestSha256?budgetAuthorization(record,stepId,stage,prior):null;
  if(!correction){
   const retainedFailure={code:prior.failure?.code,details:{evidence:prior.failure?.evidence}};
   if(prior.status==='failed'&&composerOutputLimitDisplay(retainedFailure))throw new HttpError(502,prior.failure.code,prior.failure.message,{evidence:structuredClone(prior.failure.evidence)});
   if(prior.status==='not_dispatched'&&prior.failure?.code==='composer_request_budget_exceeded')throw new HttpError(409,prior.failure.code,prior.failure.message,{evidence:structuredClone(prior.failure.evidence)});
   fail('audio_plan_music_outcome_unknown','This musical attempt has no reusable completion. Its saved request was not repeated.');
  }
 }
 const checkListening = async (value, revision) => {
  const semantic=step.operation.kind==='reinterpret_recording'&&step.operation.semanticSourceUses?.length>0;
  if(!needsPredecessorListening(step)&&!semantic)return;
  const references = await (listenerOptions.references ?? (await import('./phase-a-repository.mjs')).listMusicReferences)(action.songId);
  if(semantic)await assertSemanticSourceAuthoringAdmission({ record:value,step,revision,request,references },listenerOptions);
  else await assertPredecessorAuthoringAdmission({ record: value, step, revision, request, references }, listenerOptions);
 };
 const revision=await verifyCurrent(record);await checkListening(record,revision);if(correction&&(revision.id.toLowerCase()!==correction.revisionId.toLowerCase()||hash(revision.document)!==correction.documentSha256))fail('audio_plan_music_stage_changed','The saved budget recovery belongs to another Song checkpoint.');assertComposerDispatchEnabled();
 const owner=randomUUID(),attemptId=correction?stableUuid(`audio-plan-musical-budget-successor:v1:${action.id}:${stepId}:${stage}:${requestSha256}:${hash(correction)}`):stableUuid(`audio-plan-musical-stage:v1:${action.id}:${stepId}:${stage}:${requestSha256}`),startedAt=new Date().toISOString();
 const financial=await prepareAggregateComposerStage({record,stage,request,attemptId,owner},listenerOptions);
 const planSha256=record.planSha256,expected=hash(record);
 record=await store.update(action,value=>{
  if(hash(value)!==expected||value.activeStepId!==stepId||value.planSha256!==planSha256)fail('audio_plan_in_progress','The musical checkpoint advanced concurrently.');
  const music=value.steps[stepId].music??={version:'audio-plan-musical-work-v1',planId:action.id,stepId,attempts:{}};
  if(correction?hash(music.attempts[stage])!==correction.priorAttemptSha256:music.attempts[stage])fail('audio_plan_in_progress','Another worker owns this musical request.');
  music.attempts[stage]={...(correction?{budgetPredecessor:structuredClone(prior),budgetPredecessorSha256:hash(prior),budgetRecovery:structuredClone(correction),budgetRecoverySha256:hash(correction)}:{}),stage,attemptId,owner,status:'armed',...(financial?{financialReservation:structuredClone(financial.receipt)}:{}),request:structuredClone(request),requestSha256,startedAt,observationDeadline:new Date(Date.parse(startedAt)+OBSERVATION_MS).toISOString()};
 });
 const owns=value=>value.planSha256===planSha256&&value.activeStepId===stepId&&value.steps[stepId]?.music?.attempts?.[stage]?.owner===owner;
 let completion;
 try{
  completion=await invoke({...request,signal,beforeDispatch:async observed=>{
   const current=(await store.read(action)).value;if(!owns(current))fail('audio_plan_music_owner_changed','The musical request lost its owner.');
   const revision=await verifyCurrent(current);await checkListening(current,revision);
   if(financial)await financial.beforeDispatch(observed);
   await store.update(action,value=>{if(!owns(value)||value.steps[stepId].music.attempts[stage].status!=='armed')fail('audio_plan_music_owner_changed','The musical request cannot dispatch after ownership changed.');const a=value.steps[stepId].music.attempts[stage];a.status='dispatched';a.dispatchedAt=new Date().toISOString();});
  }});
 }catch(error){
  await store.update(action,value=>{if(!owns(value))return false;const a=value.steps[stepId].music.attempts[stage];if(a.status==='completed')return false;
   const evidence=error.details?.evidence??null;a.status=musicalAttemptFailureStatus(error);
   a.failure={code:error.code??'music_authoring_failed',message:String(error.message).slice(0,1200),evidence};a.failureSha256=hash(a.failure);
  });throw error;
 }
 record=await store.update(action,value=>{if(!owns(value))fail('audio_plan_music_owner_changed','The musical response belongs to a superseded owner.');const a=value.steps[stepId].music.attempts[stage];if(!['armed','dispatched'].includes(a.status))fail('audio_plan_music_stage_changed','This response cannot replace another retained outcome.');a.completion=structuredClone(completion);a.completionSha256=hash(completion);a.status='completed';a.completedAt=new Date().toISOString();});
 if(financial)await financial.settle(completion);
 return structuredClone(record.steps[stepId].music.attempts[stage]);
}

export function assertAudioPlanMusicalWork(step){
 const music=step.music;if(!music)return;
 if(music.version!=='audio-plan-musical-work-v1'||!music.attempts||typeof music.attempts!=='object')fail('audio_plan_music_integrity','The musical work journal is invalid.');
 if(music.profilePolicy&&(Object.keys(music.profilePolicy).length!==1||music.profilePolicy.selectionPolicy!=='pitched-gated-source-event-v2'))fail('audio_plan_music_integrity','The selected source preparation policy changed.');
 if(music.renderPreparationPolicy&&(Object.keys(music.renderPreparationPolicy).length!==2||music.renderPreparationPolicy.version!=='audio-plan-source-render-preparation-v1'||music.renderPreparationPolicy.policy!=='source-render-preparation-v1'))fail('audio_plan_music_integrity','The saved source render preparation policy changed.');
 const lease=music.profileLease;if(lease&&(lease.version!=='audio-plan-profile-observation-v1'||lease.planId!==music.planId||lease.stepId!==music.stepId||lease.sourceSha256!==hash(music.sources?.soundSource)||lease.status!=='active'||!Number.isFinite(Date.parse(lease.acquiredAt))||Date.parse(lease.deadline)-Date.parse(lease.acquiredAt)!==600000))fail('audio_plan_music_integrity','The bounded profile observation identity changed.');
 for(const [stage,a]of Object.entries(music.attempts)){
  if(a.stage!==stage||a.requestSha256!==hash(a.request)||a.attemptId!==(a.budgetRecovery?stableUuid(`audio-plan-musical-budget-successor:v1:${music.planId}:${music.stepId}:${stage}:${a.requestSha256}:${hash(a.budgetRecovery)}`):stableUuid(`audio-plan-musical-stage:v1:${music.planId}:${music.stepId}:${stage}:${a.requestSha256}`)))fail('audio_plan_music_integrity','A retained musical request changed.');
  if(a.budgetRecovery&&(a.budgetRecoverySha256!==hash(a.budgetRecovery)||a.budgetPredecessorSha256!==hash(a.budgetPredecessor)||a.budgetRecovery.priorAttemptSha256!==a.budgetPredecessorSha256||a.budgetRecovery.requestSha256!==a.requestSha256||a.budgetPredecessor.requestSha256!==hash(a.budgetPredecessor.request)||a.budgetPredecessor.requestSha256!==a.requestSha256||a.budgetPredecessor.attemptId!==stableUuid(`audio-plan-musical-stage:v1:${music.planId}:${music.stepId}:${stage}:${a.requestSha256}`)||a.budgetPredecessor.stage!==stage||a.budgetPredecessor.status!=='not_dispatched'||a.budgetPredecessor.dispatchedAt||a.budgetPredecessor.completion||a.budgetPredecessor.failureSha256!==hash(a.budgetPredecessor.failure)))fail('audio_plan_music_integrity','The retained budget predecessor or explicit correction changed.');
  if(a.completion&&a.completionSha256!==hash(a.completion)||a.failure&&a.failureSha256!==hash(a.failure)||a.status==='completed'&&!a.completion)fail('audio_plan_music_integrity','A retained musical outcome changed.');
 }
 for(const key of ['admissionReferences','sourcePreparation','sourceListeningGate','sourceListening','semanticSourceListening','sourceListeningSelection','semanticComparison','semanticOutputListening','predecessorListening','canonicalPerformances','sources','profile','preparedMaterial','performanceRequest','performanceRecovery','performanceOutput','sourceContext','sourcePreparations','profilePreparation','reviewPreviewAuthority','profilePolicy','renderPreparationPolicy','profileLease','qualification','qualificationRetry','qualificationPreparation','pendingPublication','sourceDevelopment'])if(music[key]&&music[`${key}Sha256`]!==hash(music[key]))fail('audio_plan_music_integrity','A saved musical dependency changed.');
}
