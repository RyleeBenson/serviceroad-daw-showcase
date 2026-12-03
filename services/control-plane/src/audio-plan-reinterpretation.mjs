import { assertAggregateRendererCheckpoint } from './aggregate-stage-budget.mjs';
import { assertAudioPlanSourceUseAdmission, bindSourceUseDispatch } from './source-use-obligations.mjs';
import { needsAudioPlanSourceListening, observeAudioPlanSourceListeningRecovery, advanceAudioPlanSourceListening, prepareAudioPlanObservedPhrase, retainAudioPlanObservedPhrase, validateAudioPlanSourceListening, assertSemanticPrimarySelection } from './audio-plan-source-listening.mjs';
import { SOURCE_PRESERVATION_RECOVERY_KIND } from './audio-plan-source-preservation.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { advanceConversationSourcePreparation, readConversationSourceAttachment, expectedAttachmentDocument } from './conversation-source-preparation.mjs';
import { prepareAudioPlanReinterpretationMaterial } from './audio-plan-reinterpretation-material.mjs';
import { publishAudioPlanReinterpretationMaterial } from './audio-plan-reinterpretation-publication.mjs';
import { compileReinterpretationRecording } from './conversation-reinterpretation-recording.mjs';
import { buildConversationSourceContext, selectConversationTranscription } from './conversation-source-context.mjs';
import { buildAudioPlanChildRequest } from './audio-plan-contract.mjs';
import { runAudioPlanMusicalStage } from './audio-plan-musical-stage.mjs';
import { AUTHORING_RATE_LIMIT_RECOVERY_KIND, AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND } from './audio-plan-authoring-rate-limit-recovery.mjs';
import { audioPlanSourcePreparationPolicy } from './audio-plan-planning-input.mjs';
import { validateAudioTranscriptionDuration } from './audio-transcription-input.mjs';

const hash=value=>sha256Hex(stableJson(value));
const clone=value=>structuredClone(value);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const lazy=(file,name)=>async(...args)=>(await import(file))[name](...args);
const getPlan=lazy('./song-plan-repository.mjs','getSongPlan');
const listReferences=lazy('./phase-a-repository.mjs','listMusicReferences');
const listWorkbench=lazy('./audio-repository.mjs','listAudioWorkbench');
const revisionFor=record=>record.checkpoint?.plan?.currentRevision??record.immutable.baseRevision;
function sourceInput(record,step,music) {
 const source=music.sourceListeningSelection?.source??music.sources;
 return {songId:record.songId,actionId:stableUuid(`audio-plan-reinterpretation-source:v1:${record.id}:${record.planSha256}:${step.id}`),
  baseRevisionId:music.sourcePreparation?.baseRevisionId??revisionFor(record).id,sourceAssetId:source.assetId,
  sourceRegionId:source.regionId,takeId:source.takeId,contextReferenceId:needsAudioPlanSourceListening(step)?null:step.operation.contextReferenceId,
  expectedSourceSha256:source.sha256,requestedRole:step.operation.requestedRole,state:music.sourcePreparation??null,
  ...(audioPlanSourcePreparationPolicy(record)==='full-source-preparation-v1'?{sourcePreparationPolicy:'whole-source-transcription-v1'}:{})};
}

/** Observe only the same exact committed publication/attachment. This function
 * cannot start a provider, write a Song or rewrite a retained request. */
export async function observeAudioPlanReinterpretationRecovery(record,options={}) {
 const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps[step.id],music=saved?.music;
 if(step?.operation.kind!=='reinterpret_recording'||!music||saved.output)return null;
 // A source checkpoint cannot cure an unrelated authoring failure. In
 // particular, a terminal provider response must retain its failed attempt.
 const errorCode=record.error?.code;
 if(errorCode&&!['audio_plan_reinterpretation_source_pending','audio_plan_stale','audio_plan_checkpoint_unconfirmed','audio_plan_checkpoint_stale'].includes(errorCode))return null;
 try {
  if(music.pendingPublication) {
   if(errorCode&& !['audio_plan_stale','audio_plan_checkpoint_unconfirmed','audio_plan_checkpoint_stale'].includes(errorCode))return null;
   const publication=await publishAudioPlanReinterpretationMaterial(music.pendingPublication,{...options,appendSongPlanRevision:async()=>fail('audio_plan_checkpoint_unconfirmed','The exact alternative publication has not committed yet.')});
   const current=await (options.getSongPlan??getPlan)(record.songId);
   if(!publication.currentMatchesCheckpoint||!same(current.currentRevision.id,publication.publishedRevisionId)||hash(current.currentRevision.document)!==publication.transition.publishedDocumentSha256)return null;
   return {kind:'publication',recordSha256:hash(record),stepId:step.id,publication};
  }
  if(music.sourceListeningGate&&!music.sourceListening){
   const current=await (options.getSongPlan??getPlan)(record.songId);
   const listening=await observeAudioPlanSourceListeningRecovery({record,step,revision:current.currentRevision},options);
   if(listening)return {kind:'source_listening',recordSha256:hash(record),stepId:step.id,listening};
  }
  if(!music.sourcePreparation?.attachment||saved.reinterpretationResult)return null;
  if(errorCode&&!['audio_plan_reinterpretation_source_pending','audio_plan_stale'].includes(errorCode))return null;
  const observed=await (options.readConversationSourceAttachment??readConversationSourceAttachment)(sourceInput(record,step,music),options);
  const transition=observed.revisionTransition,before=revisionFor(record),after=observed.currentRevision,previous=record.checkpoint?.transition;
  if(observed.status==='ready'&&observed.state?.retainedProjection&&!transition&&same(before.id,after.id)&&hash(before.document)===hash(after.document)){
   if(record.error||record.phase!=='generating_step'||saved.blocker||saved.action||music.preparedMaterial||music.pendingPublication
     ||music.sourceContext||Object.keys(music.attempts??{}).length||!same(observed.state.attachment?.beforeRevisionId,before.id)
     ||hash(observed.state.attachment.beforeDocument)!==hash(before.document))return null;
   return {kind:'source_reference_projection',recordSha256:hash(record),stepId:step.id,sourcePreparation:clone(observed.state)};
  }
  if(observed.state?.retainedProjection)return null;
  if(!transition||same(before.id,after.id))return null;
  if(!previous||transition.purpose!=='source_transcription_attachment'||!transition.onlySourceEvidenceRebound||transition.recordingsChanged!==false
   ||!same(transition.beforeRevisionId,before.id)||transition.beforeDocumentHash!==hash(before.document)
   ||!same(transition.afterRevisionId,after.id)||transition.afterDocumentHash!==hash(after.document)
   ||hash(expectedAttachmentDocument(before.document,transition.previousReferenceId,transition.referenceId,before.id))!==hash(after.document)
   ||hash(before.document.audioPlan)!==hash(after.document.audioPlan))return null;
  const source=music.sourceListeningSelection?.source??music.sources;
  if(!same(transition.source.assetId,source.assetId)||transition.source.sha256!==source.sha256
   ||['startSample','endSample','sampleRateHz'].some(key=>transition.source[key]!==source[key]))return null;
  const current=await (options.getSongPlan??getPlan)(record.songId);
  if(!same(current.currentRevision.id,after.id)||hash(current.currentRevision.document)!==hash(after.document))return null;
  return {kind:'source_attachment',recordSha256:hash(record),stepId:step.id,checkpoint:{plan:{...current,publishedRevision:clone(after)},publishedRevisionId:after.id,currentMatchesCheckpoint:true,
   transition:{...clone(previous),version:'audio-plan-source-transition-v1',previousRevisionId:before.id,previousDocumentSha256:hash(before.document),publishedRevisionId:after.id,publishedDocumentSha256:hash(after.document),sourceTransition:clone(transition),sourceTransitionSha256:hash(transition),sourcePreparationActionId:sourceInput(record,step,music).actionId,sourceStepId:step.id}}};
 }catch{return null;}
}

export async function adoptAudioPlanReinterpretationRecovery({action,record,store},options={}) {
 const proof=await observeAudioPlanReinterpretationRecovery(record,options);if(!proof)return record;
 return store.update(action,value=>{
  if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','The exact derivative checkpoint advanced concurrently.');
  const saved=value.steps[proof.stepId];
  if(value.plan?.steps.find(item=>item.id===proof.stepId)?.operation.kind!=='reinterpret_recording'
    ||proof.kind==='source_reference_projection'&&(value.error||saved.blocker||saved.action||saved.music?.sourceContext
      ||saved.music?.preparedMaterial||Object.keys(saved.music?.attempts??{}).length)
    ||value.error&&!(proof.kind==='source_attachment'&&['audio_plan_reinterpretation_source_pending','audio_plan_stale'].includes(value.error.code)
      ||proof.kind==='publication'&&['audio_plan_stale','audio_plan_checkpoint_unconfirmed','audio_plan_checkpoint_stale'].includes(value.error.code)))
    fail('audio_plan_reinterpretation_recovery_changed','The observed checkpoint does not match this blocked derivative step.');
  if(value.error){const entry={version:'audio-plan-reinterpretation-recovery-v1',stepId:proof.stepId,kind:proof.kind,authorization:'committed_checkpoint_observation',priorError:clone(value.error),priorErrorSha256:hash(value.error),proofSha256:hash(proof)};(value.reinterpretationRecoveries??=[]).push({...entry,sha256:hash(entry)});}
  if(proof.kind==='publication'){
   value.checkpoint=clone(proof.publication);value.publications.push(clone(proof.publication.publication));
   saved.reinterpretationResult=clone(proof.publication.reinterpretationResult);
   delete saved.music.pendingPublication;delete saved.music.pendingPublicationSha256;
  }else if(proof.kind==='source_attachment')value.checkpoint=clone(proof.checkpoint);
  else if(proof.kind==='source_reference_projection'){saved.music.sourcePreparation=clone(proof.sourcePreparation);saved.music.sourcePreparationSha256=hash(proof.sourcePreparation);}
  if(value.error)value.error=null;
  saved.status='running';saved.blocker=null;
 });
}

/** One parent-owned pipeline. Transcription, each authoring response, publication
 * and generation identity are durably fenced before dispatch and recovered in
 * place; a completed response is never requested again. */
export async function advanceAudioPlanReinterpretation({action,record,step,store,verifyCurrent,resolveSource},options={}) {
 assertAudioPlanSourceUseAdmission({record,step});
 const read=async()=>record=(await store.read(action)).value;
 const save=async(key,value)=>{const expected=hash(record);record=await store.update(action,next=>{
  if(hash(next)!==expected||next.activeStepId!==step.id||next.planSha256!==record.planSha256)fail('audio_plan_in_progress','Another observer advanced this derivative step.');
  const music=next.steps[step.id].music??={version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,attempts:{}};
  music[key]=clone(value);music[`${key}Sha256`]=hash(value);
 });return value;};
 const stage=async value=>{if(record.steps[step.id].music?.stage!==value)await save('stage',value);};
 if(!record.steps[step.id].music?.sources){await verifyCurrent(record);await save('sources',await resolveSource(record,step,options));}
 let music=record.steps[step.id].music;
 if(needsAudioPlanSourceListening(step)&&!music.preparedMaterial){
  await stage('listening_to_sources');
  if(!music.sourceListening){
   const revision=await verifyCurrent(record);
   if(audioPlanSourcePreparationPolicy(record)==='full-source-preparation-v1'){
    const primary=step.operation.semanticSourceUses.find(use=>use.transcription==='required');
    if(!primary)fail('audio_plan_semantic_source_changed','Complete-source transcription requires its admitted primary source.');
    let retainedTranscription=false;
    const primaryContext={...record.immutable.audioContext,selectedContext:primary.binding.sourceIdentity.regionId
      ?{kind:'audio_region',id:primary.binding.sourceIdentity.regionId}:{kind:'audio_asset',id:primary.binding.sourceIdentity.assetId}};
    try{selectConversationTranscription({references:record.immutable.admission.references,audioContext:primaryContext,
      sourceAssetId:primary.binding.sourceIdentity.assetId,sourceRegionId:primary.binding.sourceIdentity.regionId});retainedTranscription=true;}
    catch(error){if(error.code!=='conversation_transcription_required')throw error;}
    if(!retainedTranscription){
     const runtime=await (options.createConfiguredAudioTranscriptionRuntime??lazy('./audio-transcription-runtime.mjs','createConfiguredAudioTranscriptionRuntime'))(undefined,{}, {sourcePreparationPolicy:'whole-source-transcription-v1'});
     if(runtime.provider?.configured!==true||runtime.provider.identity?.protocol!=='service-road-sheetsage2-author-multiwindow-v1'||runtime.jobTransport?.enabled!==true)
       fail('audio_plan_whole_source_transcription_unavailable','The reviewed complete-source transcription runtime is unavailable. No additional source listening was started and no recording was shortened.');
     validateAudioTranscriptionDuration({selection:primary.binding.sourceIdentity,sourceSha256:primary.binding.sourceIdentity.sha256,sourcePreparationPolicy:'whole-source-transcription-v1'},runtime.preparationLimits.maxDurationSeconds);
    }
   }
   const receipt=await (options.advanceAudioPlanSourceListening??advanceAudioPlanSourceListening)({action,record,step,revision,
    state:record.steps[step.id].music.sourceListeningGate??null,persistState:async state=>save('sourceListeningGate',state),
    verifyCurrent,readRecord:read},options);
   await save('sourceListening',receipt);
  }
  music=record.steps[step.id].music;
  const references=await (options.references??listReferences)(record.songId);
  validateAudioPlanSourceListening(music.sourceListening,{step,references,songId:record.songId,record});
  if(!music.sourceListeningSelection){
   await stage(audioPlanSourcePreparationPolicy(record)==='full-source-preparation-v1'?'preparing_whole_source':'selecting_observed_phrase');
   await (options.prepareAudioPlanObservedPhrase??prepareAudioPlanObservedPhrase)({action,record,step,listening:music.sourceListening,references,
    persistSelection:async selection=>save('sourceListeningSelection',selection),verifyCurrent:async()=>verifyCurrent(record),
    runStage:async({stage,request})=>{const result=await runAudioPlanMusicalStage({action,stepId:step.id,stage,request,store,verifyCurrent,invoke:options.invoke,signal:options.signal,listenerOptions:options});await read();return result;}},options);
  }
  music=record.steps[step.id].music;
  if(!music.sourceContext){
   await verifyCurrent(record);
   await (options.retainAudioPlanObservedPhrase??retainAudioPlanObservedPhrase)(music.sourceListeningSelection,{step,listening:music.sourceListening},options);
  }
 }
 music=record.steps[step.id].music;
 if(!music.preparedMaterial){
  await stage('preparing_source');
  if(!music.sourceContext){
   await verifyCurrent(record);
   const result=await (options.advanceConversationSourcePreparation??advanceConversationSourcePreparation)(sourceInput(record,step,music),{
    ...options,getSongPlan:options.getSongPlan??getPlan,listMusicReferences:options.references??listReferences,listAudioWorkbench:options.listAudioWorkbench??listWorkbench,
    persistState:async state=>save('sourcePreparation',state)});
   if(result.revisionTransition&&!same(result.currentRevision.id,revisionFor(record).id)){
    const before=hash(record);record=await adoptAudioPlanReinterpretationRecovery({action,record,store},options);
    if(hash(record)===before)fail('audio_plan_reinterpretation_source_pending','The exact source attachment requires readback before authoring.');
   }
   if(result.status!=='ready')return {record,state:{status:result.status==='pending'?'running':result.status==='unusable'?'blocked':result.status,canContinue:false,output:null,blocker:result.failure?.message??'Preparing the selected recording and its retained musical interpretation.',error:result.failure??undefined}};
   await save('sourceContext',{transcription:result.transcription,audioContext:result.audioContext});
  }
  await stage('writing_reinterpretation');
  const revision=await verifyCurrent(record),references=await (options.references??listReferences)(record.songId),workbench=await (options.listAudioWorkbench??listWorkbench)(record.songId);
  music=record.steps[step.id].music;const source=music.sourceListeningSelection?.source??music.sources;
  const audioContext=buildConversationSourceContext({songId:record.songId,workbench,document:revision.document,references,selectedContext:source.regionId?{kind:'audio_region',id:source.regionId}:{kind:'audio_asset',id:source.assetId}});
  const transcription=selectConversationTranscription({references,audioContext,sourceAssetId:source.assetId,sourceRegionId:source.regionId,contextReferenceId:music.sourceContext.transcription.referenceId});
  if(needsAudioPlanSourceListening(step))assertSemanticPrimarySelection({step,transcription,semanticSourceListening:music.sourceListening,sourceListeningSelection:music.sourceListeningSelection,references});
  if(hash(transcription)!==hash(music.sourceContext.transcription))fail('reinterpretation_source_changed','The source interpretation changed after this exact step was admitted.');
  if(!music.admissionReferences)await save('admissionReferences',references);
  const prepared=await (options.prepareAudioPlanReinterpretationMaterial??prepareAudioPlanReinterpretationMaterial)({parentAction:action,revision,stepId:step.id,request:clone(record.immutable.request),references:clone(record.steps[step.id].music.admissionReferences),audioContext,transcription,...(needsAudioPlanSourceListening(step)?{semanticSourceListening:clone(music.sourceListening),sourceListeningSelection:clone(music.sourceListeningSelection)}:{}),
   retainedStageRequest:name=>record.steps[step.id].music.attempts[name]?.request??null,
    authoringRateLimitRecovery:record.authoringRateLimitRecoveries?.find(item=>[AUTHORING_RATE_LIMIT_RECOVERY_KIND,AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND].includes(item.proof?.kind)&&item.proof.stepId===step.id)?.proof??null,
   sourcePreservationRecovery:record.musicalRecoveries?.find(item=>item.proof?.kind===SOURCE_PRESERVATION_RECOVERY_KIND&&item.proof.stepId===step.id)?.proof??null,
   runStage:async({stage,request})=>{const result=await runAudioPlanMusicalStage({action,stepId:step.id,stage,request,store,verifyCurrent,invoke:options.invoke,signal:options.signal,listenerOptions:options});await read();return result;}});
  await save('preparedMaterial',prepared);
 }
 if(!record.steps[step.id].reinterpretationResult){
  await stage('saving_reinterpretation');
  if(!record.steps[step.id].music.pendingPublication){const revision=await verifyCurrent(record);await save('pendingPublication',{action,admission:record.immutable.admission,plan:record.plan,expectedRevision:revision,previousTransition:record.checkpoint.transition,stepId:step.id,prepared:record.steps[step.id].music.preparedMaterial});}
  const publication=await (options.publishAudioPlanReinterpretationMaterial??publishAudioPlanReinterpretationMaterial)(record.steps[step.id].music.pendingPublication,options);
  if(!publication.currentMatchesCheckpoint)fail('audio_plan_checkpoint_stale','The alternative was saved but the Song changed. No historical root was adopted.');
  const expected=hash(record);record=await store.update(action,value=>{
   if(hash(value)!==expected)fail('audio_plan_in_progress','The saved derivative requires exact checkpoint observation.');
   value.checkpoint=clone(publication);value.publications.push(clone(publication.publication));value.steps[step.id].reinterpretationResult=clone(publication.reinterpretationResult);
   delete value.steps[step.id].music.pendingPublication;delete value.steps[step.id].music.pendingPublicationSha256;
  });
 }
 await stage('generating_reinterpretation');
 if(!record.steps[step.id].action){
  await assertAggregateRendererCheckpoint(record,step,options);
  const revision=await verifyCurrent(record),selection=record.steps[step.id].reinterpretationResult;
  const childId=stableUuid(`audio-plan-reinterpretation-generation:v1:${action.id}:${record.planSha256}:${step.id}:${selection.materialSha256}:${revision.id.toLowerCase()}`);
  const request=buildAudioPlanChildRequest({step,request:record.immutable.request,source:record.steps[step.id].music.sources,songId:record.songId,baseRevisionId:revision.id,childId});
  const child=compileReinterpretationRecording({raw:step.operation,song:record.immutable.song,revision,request,requestMessageId:childId,selection:{draftId:selection.draftId,materialSha256:selection.materialSha256}});
  child.audioPlanParentId=action.id;child.audioPlanStepId=step.id;child.createdAt=action.createdAt;delete child.contentSha256;child.contentSha256=hash(child);
  bindSourceUseDispatch({record,step,action:child});
  const expected=hash(record);record=await store.update(action,value=>{
   if(hash(value)!==expected||value.steps[step.id].action)fail('audio_plan_in_progress','The exact derivative generation advanced concurrently.');
   const saved=value.steps[step.id];saved.action=child;saved.actionSha256=hash(child);saved.childActionId=child.id;saved.status='running';saved.inputSource=clone(saved.music.sources);saved.inputSourceSha256=hash(saved.inputSource);
  });
 }
 const api=await import('./conversation-audio-api.mjs'),child=record.steps[step.id].action;
 let state=await (options.observeConversationAudioAction??api.observeConversationAudioAction)(child,options);
 if(state.status==='prepared'||state.canContinue===true&&!['outcome_unknown','recovery_required','interrupted'].includes(state.status)){await assertAggregateRendererCheckpoint(record,step,options);state=await (options.executeConversationAudioAction??api.executeConversationAudioAction)(child,options);}
 if(['succeeded','kept'].includes(state.status)&&state.output)await stage('saved');
 return {record,state};
}

