import {assertSourceReviewHistory} from './audio-plan-source-review.mjs';
import {validateSourceSampleMapping} from './source-sample-profile.mjs';
import {HttpError,sha256Hex,stableJson,stableUuid} from './domain.mjs';
// This module also supplies the store's pure receipt validator. Keep SQL,
// action-schema and asset services outside its module-initialization graph:
// the worker discovers coproducer records before the action compiler is loaded.
const lazy=(module,name)=>(...args)=>import(module).then(value=>value[name](...args));
const recordCoproducerNotice=lazy('./coproducer-repository.mjs','recordCoproducerNotice');
const listMusicReferences=lazy('./phase-a-repository.mjs','listMusicReferences');
const listAudioWorkbench=lazy('./audio-repository.mjs','listAudioWorkbench');
const retainAudioPlanSource=lazy('./audio-plan-source.mjs','retainAudioPlanSource');
const prepareSourceSampleProfile=lazy('./source-sample-profile-service.mjs','prepareSourceSampleProfile');
const readSourceSampleDefinition=lazy('./source-sample-profile-service.mjs','readSourceSampleDefinition');
const hash=x=>sha256Hex(stableJson(x)),copy=x=>structuredClone(x),same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message,notAdmitted=false)=>{throw new HttpError(409,code,message,notAdmitted?{notAdmitted:true}:undefined);};
const GATED_POLICY='pitched-gated-source-event-v2';
function profilePolicyMatches(c,d){if(d.review)return false;return (c.currentEvaluation?.selectionPolicy??c.admission.selectionPolicy)===GATED_POLICY?d.sample?.selection?.algorithmVersion===GATED_POLICY:d.sample?.selection?.algorithmVersion!==GATED_POLICY;}
const active=new Map();
const unselectedReview=record=>{const p=record.sourceSoundPreviews?.at(-1);return Boolean(p&&p.authority.stepId===record.activeStepId&&!record.steps[record.activeStepId]?.sourceReviewSelection&&!record.steps[record.activeStepId]?.output);};
function canReevaluateCandidate(record,c){return Boolean(c&&c.status==='unsupported'&&c.child&&c.output&&c.sourceBinding?.sourceKind==='generated_audio'&&c.sourceBinding.takeId&&!c.sourceBinding.regionId&&c.admission.mapping?.kind==='pitched'&&!c.profile&&!record.pendingSoundSelection&&!c.revisionBlocker&&(c.currentEvaluation?.selectionPolicy??c.admission.selectionPolicy)!==GATED_POLICY&&c.failure?.sourceSampleRecovery?.unsupportedReason==='no_quiet_bounded_single_event'&&c.failure.sourceSampleRecovery.selectionEvidenceAssetId&&c.failure.sourceSampleRecovery.selectionEvidenceSha256);}
const knownUnsuitable=error=>error?.code==='source_sample_selection_unsupported'||error?.code==='source_sample_profile_invalid'&&Boolean(error.sourceSampleRecovery?.analysisAssetId)&&!error.sourceSampleRecovery?.sourceProfileAssetId&&!error.sourceSampleRecovery?.pendingAsset;
const terminal=new Set(['ready','unsupported','failed','outcome_unknown']);
const current=r=>r.checkpoint?.plan?.currentRevision;
const canonical=r=>current(r)?.document?.audioPlan;
function untouched(saved,canonicalState,allowRejected=false){
 if(!saved||!canonicalState||canonicalState.status!=='planned'||canonicalState.materialResult||canonicalState.output||canonicalState.selection||canonicalState.acceptance||canonicalState.arrangementResult)return false;
 if(saved.output||saved.materialResult||saved.action||saved.mixRequest||saved.arrangementResult)return false;
 const m=saved.music;if(!m)return saved.status==='planned';
 return allowRejected&&!m.profile&&!m.qualification&&!m.preparedMaterial&&!m.performanceRequest&&!m.pendingPublication&&!Object.keys(m.attempts??{}).length;
}
export function sourceSoundRejection(record){
 const step=record.plan?.steps.find(s=>s.id===record.activeStepId),saved=record.steps?.[step?.id],error=record.error;
 if(!step||step.operation.kind!=='perform_composed_part'||!knownUnsuitable(error)||!error.sourceSampleRecovery||record.pendingKeep||record.pendingPublication||record.pendingSoundSelection)return null;
 const descriptor=step.operation.soundSource;if(descriptor.kind!=='step_output')return null;
 const producer=record.plan.steps.find(s=>s.id===descriptor.stepId),prior=record.steps[descriptor.stepId],state=canonical(record);
 if(producer?.operation.kind!=='generate_recording'||!prior?.output||!prior.selection||!prior.sourceBinding)return null;
 if(!untouched(saved,state?.stepStates.find(s=>s.stepId===step.id),true)){
  const preview=record.sourceSoundPreviews?.find(p=>p.authority.stepId===step.id&&p.admission.generationRejection),binding=current(record)?.document?.planAudio?.materialBindings?.find(b=>b.bindingId===saved.materialResult?.bindingId||b.id===saved.materialResult?.bindingId);
  if(!preview||record.sourceSoundPreviewChoices?.some(c=>c.previewAuthority?.stepId===step.id)||saved.output||saved.acceptance||!binding?.reviewPreview||binding.reviewPreview.authority?.authoritySha256!==preview.authority.authoritySha256||hash(preview.admission.originalError)!==hash(error))return null;
  return copy(preview.admission.generationRejection);
 }
 const source=saved.music?.sources?.soundSource,recovery=error.sourceSampleRecovery;
 if(!source||!same(source.assetId,recovery.source?.assetId)||source.sha256!==recovery.source?.sha256||hash(source)!==hash(state.stepStates.find(s=>s.stepId===step.id)?.soundSourceSelection?.candidateSource??prior.sourceBinding))return null;
 const scopeSteps=record.plan.steps.filter(s=>s.operation.kind==='perform_composed_part'&&hash(s.operation.soundSource)===hash(descriptor)&&untouched(record.steps[s.id],state.stepStates.find(x=>x.stepId===s.id),s.id===step.id)).map(s=>({id:s.id,label:s.label}));
 const proof={failedStepId:step.id,producerStepId:producer.id,source:copy(source),mapping:copy(step.operation.sampleIntent),error:copy(error),originalSoundSource:copy(descriptor)};
 return {...proof,rejectionSha256:hash(proof),scopeSteps};
}
export function sourceSoundProjection(record){
 const rejected=sourceSoundRejection(record),candidates=record.sourceSoundCandidates??[],latest=candidates.at(-1),candidate=latest&&latest.admission.rejectionSha256===rejected?.rejectionSha256?latest:null;
 const requests=candidates.map(c=>({requestId:c.admission.requestId,candidateId:c.id,baseRevisionId:c.admission.baseRevisionId,rejectionSha256:c.admission.rejectionSha256,failedStepId:c.admission.failedStepId}));
 const choices=(record.sourceSoundChoices??[]).map(c=>({candidateId:c.selection.candidateId,rejectionSha256:c.selection.authorization.rejectionSha256,baseRevisionId:c.selection.baseRevisionId,scopeStepIds:copy(c.selection.scopeStepIds),choiceSha256:c.selection.selectionSha256,publishedRevisionId:c.publishedRevisionId}));
 const recovery=rejected?{version:1,failedStepId:rejected.failedStepId,rejectionSha256:rejected.rejectionSha256,reason:rejected.error.sourceSampleRecovery.unsupportedReason??rejected.error.code,evidenceAssetId:rejected.error.sourceSampleRecovery.selectionEvidenceAssetId??null,evidenceSha256:rejected.error.sourceSampleRecovery.selectionEvidenceSha256??null,originalSource:Object.fromEntries(['assetId','sha256','startSample','endSample','sampleRateHz'].map(k=>[k,rejected.source[k]])),scopeSteps:rejected.scopeSteps,canGenerate:!record.pendingSoundSelection&&(!candidate||['unsupported','failed','ready'].includes(candidate.status)),candidate:candidate?{id:candidate.id,requestId:candidate.admission.requestId,baseRevisionId:candidate.admission.baseRevisionId,rejectionSha256:candidate.admission.rejectionSha256,status:candidate.status,canReevaluate:canReevaluateCandidate(record,candidate),...(candidate.currentEvaluation?{evaluationKind:'pitched_gate_recheck'}:{}),blocker:candidate.revisionBlocker??candidate.observationFailure?.message??candidate.failure?.message??null,output:candidate.output??null,canSelect:candidate.status==='ready'&&!candidate.revisionBlocker&&!record.pendingSoundSelection&&!unselectedReview(record)}:null}:null;
 const rechecks=candidates.flatMap(c=>(c.reevaluations??[]).map(a=>({requestId:a.requestId,candidateId:c.id,baseRevisionId:a.baseRevisionId,rejectionSha256:a.rejectionSha256,selectionPolicy:a.selectionPolicy})));
 return {sourceSoundRecovery:recovery,sourceSoundCandidateRequests:requests,sourceSoundChoices:choices,sourceSoundReevaluationRequests:rechecks};
}
export function assertSourceSoundHistory(record){
 assertSourceReviewHistory(record);
 for(const c of record.sourceSoundCandidates??[]){
  if(c.id!==stableUuid(`audio-plan-sound-candidate:${record.id}:${c.admission.requestId}`)||c.admissionSha256!==hash(c.admission)||c.admission.planId!==record.id||c.admission.planSha256!==record.planSha256||c.rejectionSha256!==hash(c.rejection))fail('audio_plan_sound_integrity','The retained source candidate authority changed.');
  for(const k of ['child','output','sourceBinding','profile','failure','profilePreparation','observationFailure'])if(c[k]&&c[`${k}Sha256`]!==hash(c[k]))fail('audio_plan_sound_integrity','A retained source candidate receipt changed.');
  for(const a of c.reevaluations??[]){const {authorizationSha256,...body}=a;if(hash(body)!==authorizationSha256||a.candidateId!==c.id||a.selectionPolicy!==GATED_POLICY||a.sourceBindingSha256!==c.sourceBindingSha256||a.planId!==record.id||a.ownerKey!==c.admission.ownerKey||a.mappingSha256!==hash(c.admission.mapping)||!same(a.baseRevisionId,c.admission.baseRevisionId)||a.sourceDocumentSha256!==c.admission.sourceDocumentSha256||!(c.preparationHistory??[]).some(h=>h.failureSha256===a.previousFailureSha256&&h.evidence?.selectionEvidence?.version==='quiet-bounded-source-event-v1'))fail('audio_plan_sound_integrity','The source re-evaluation authority changed.');}
  if(c.currentEvaluation&&!(c.reevaluations??[]).some(a=>hash(a)===hash(c.currentEvaluation)))fail('audio_plan_sound_integrity','The active source policy has no retained owner admission.');
  for(const h of c.preparationHistory??[]){const {sha256,...body}=h;if(hash(body)!==sha256)fail('audio_plan_sound_integrity','The original unsupported preparation changed.');}
 }
 for(const c of record.sourceSoundChoices??[]){const {sha256,...body}=c;if(sha256!==hash(body))fail('audio_plan_sound_integrity','The sound selection history changed.');}
 if(record.pendingSoundSelection){const {inputSha256,...body}=record.pendingSoundSelection;if(hash(body)!==inputSha256)fail('audio_plan_sound_integrity','The pending sound selection changed.');}
}
async function notice(record,c,options){
 const id=stableUuid(`audio-plan-sound-candidate-authority:${c.admissionSha256}`);
 const result=await (options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:id,content:'Generate one explicitly requested replacement sound candidate for the same saved Plan. Preserve the original recording and failed preparation.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSoundCandidate:c.admission}});
 if(!same(result?.message?.id,id))fail('audio_plan_sound_candidate_unconfirmed','The explicit source candidate authority receipt is not confirmed.');return id;
}
export async function wakeSourceSound(record,id,options){
 const result=await (options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,...(options.expectedParkedEpoch?{expectedParkedEpoch:options.expectedParkedEpoch}:{}),messageId:stableUuid(`audio-plan-sound-resume:${id}`),content:'Continue only the explicitly admitted source candidate or selected source binding in this same Plan.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,conversationAudioResume:{actionId:record.id,observedStatus:'blocked'},sourceSoundReceiptId:id}});
 if(!same(result?.message?.id,stableUuid(`audio-plan-sound-resume:${id}`)))fail('audio_plan_sound_wake_unconfirmed','The exact saved request awaits durable scheduling confirmation. Retry only this same request.');
 await options.notifyWorker?.();
}
export async function admitSourceSoundCandidate({action,record,input,store,verifyCurrent},options={}){
 const ownerKey=options.identity?.subject;if(!ownerKey||input.explicitNewCandidate!==true)fail('audio_plan_sound_candidate_invalid','Explicit authenticated replacement sound choice is required.',true);
 const prior=(record.sourceSoundCandidates??[]).find(c=>same(c.admission.requestId,input.requestId));
 if(prior){if(prior.admission.requestBodySha256!==hash(input)||prior.admission.ownerKey!==ownerKey)fail('audio_plan_sound_candidate_invalid','This candidate request ID has different inputs.',true);if(prior.id!==record.sourceSoundCandidates.at(-1)?.id||prior.admission.failedStepId!==record.activeStepId||['ready','unsupported','failed'].includes(prior.status)||prior.currentEvaluation)return record;await verifyCurrent(record);await notice(record,prior,options);await wakeSourceSound(record,prior.id,options);return record;}
 const rejection=sourceSoundRejection(record),revision=await verifyCurrent(record);
 if(!rejection||rejection.failedStepId!==input.failedStepId||rejection.rejectionSha256!==input.rejectionSha256||!same(revision.id,input.baseRevisionId))fail('audio_plan_sound_candidate_stale','The saved rejection or current Song changed. Refresh before requesting a replacement.',true);
 if(record.sourceSoundPreviews?.some(p=>!['ready','blocked'].includes(p.status))||record.pendingSourceReviewChoice)fail('audio_plan_sound_candidate_stale','Observe the exact admitted part preview before requesting a different recording.',true);
 const latest=record.sourceSoundCandidates?.at(-1);if(latest&&!['unsupported','failed','ready'].includes(latest.status))fail('audio_plan_sound_candidate_stale','The existing replacement must be observed or selected before admitting another.',true);
 const admission={version:'audio-plan-sound-candidate-admission-v1',planId:record.id,planSha256:record.planSha256,songId:record.songId,requestId:input.requestId,requestBodySha256:hash(input),ownerKey,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),failedStepId:input.failedStepId,producerStepId:rejection.producerStepId,rejectionSha256:rejection.rejectionSha256,mapping:rejection.mapping,...(rejection.mapping.kind==='pitched'?{selectionPolicy:GATED_POLICY}:{}),originalSoundSource:rejection.originalSoundSource};
 const candidate={id:stableUuid(`audio-plan-sound-candidate:${record.id}:${input.requestId}`),admission,admissionSha256:hash(admission),rejection,rejectionSha256:hash(rejection),status:'prepared',createdAt:new Date().toISOString()};
 const expected=hash(record);record=await store.update(action,value=>{if(hash(value)!==expected)fail('audio_plan_sound_candidate_stale','The source candidate checkpoint advanced before admission.',true);(value.sourceSoundCandidates??=[]).push(copy(candidate));});
 await notice(record,candidate,options);await wakeSourceSound(record,candidate.id,options);return record;
}
export async function advanceSourceSoundCandidate({action,record,store,verifyCurrent},options={}){
 let c=record.sourceSoundCandidates?.at(-1);if(!c||['ready','unsupported','failed'].includes(c.status))return {record,pending:false};
 const save=async patch=>{const expected=hash(record);record=await store.update(action,value=>{if(hash(value)!==expected)fail('audio_plan_in_progress','The same sound candidate advanced concurrently.');const target=value.sourceSoundCandidates.at(-1);if(target.id!==c.id)fail('audio_plan_in_progress','Another sound candidate owns this checkpoint.');Object.assign(target,copy(patch));for(const k of ['child','output','sourceBinding','profile','failure','profilePreparation','observationFailure'])if(patch[k])target[`${k}Sha256`]=hash(patch[k]);});c=record.sourceSoundCandidates.at(-1);};
 let revision;try{revision=await verifyCurrent(record);if(!same(revision.id,c.admission.baseRevisionId)||hash(revision.document)!==c.admission.sourceDocumentSha256)fail('audio_plan_sound_candidate_stale','The Song changed after candidate admission.');}catch(error){if(!['audio_plan_stale','audio_plan_sound_candidate_stale','stale_plan_revision'].includes(error.code))throw error;if(!c.revisionBlocker)await save({revisionBlocker:'The Song changed after this sound candidate was admitted. Its exact job and original evidence remain saved; no new request will be sent.'});return {record,pending:false};}
 if(c.revisionBlocker)await save({revisionBlocker:null});
 if(c.currentEvaluation&&(!c.child||!c.output||!c.sourceBinding))fail('audio_plan_sound_integrity','Rechecking a saved sound requires its exact existing child and audio; generation is not authorized.');
 if(!c.child){
  const noticeId=await notice(record,c,options),producer=record.plan.steps.find(s=>s.id===c.admission.producerStepId),canonicalProducer=revision.document.audioPlan.stepStates.find(s=>s.stepId===producer.id);
  const [workbench,references]=await Promise.all([(options.listAudioWorkbench??listAudioWorkbench)(record.songId),(options.references??listMusicReferences)(record.songId)]);
  let child;try{const {compileConversationAudioAction,conversationAudioContext}=await import('./conversation-audio-contract.mjs');child=compileConversationAudioAction({raw:copy(producer.operation),song:record.immutable.song,revision,request:{...copy(record.immutable.request),baseRevisionId:revision.id,context:{kind:'song',id:record.songId},requestKey:`audio-plan-sound-candidate:${c.id}`},requestMessageId:c.id,audioContext:conversationAudioContext(workbench,revision.document,{kind:'song',id:record.songId},references,record.songId),references,
   audioPlanStepContext:{plan:record.plan,planId:record.id,stepId:producer.id,planSha256:record.planSha256,authoritySha256:record.immutable.admission.authority.authoritySha256,operationSha256:hash(producer.operation),originalRequest:copy(record.immutable.request),sourceCandidate:{version:'audio-plan-source-candidate-v1',candidateId:c.id,requestId:c.admission.requestId,planId:record.id,planSha256:record.planSha256,sourceStepId:producer.id,failedStepId:c.admission.failedStepId,rejectionSha256:c.admission.rejectionSha256,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),originalOutputSha256:hash(canonicalProducer.output),noticeId,authorizationSha256:c.admissionSha256}}});}catch(error){await save({status:'failed',failure:{code:error.code??'source_candidate_contract_invalid',message:String(error.message).slice(0,1200),notDispatched:true}});return {record,pending:false};}
  child.audioPlanParentId=record.id;child.audioPlanStepId=producer.id;delete child.contentSha256;child.contentSha256=hash(child);await save({child,status:'running',observationFailure:null,observationFailureSha256:null});
 }
 const api=await import('./conversation-audio-api.mjs');
 if(!c.output){
  let observed=await api.observeConversationAudioAction(c.child,options);
  if(observed.status==='prepared'&&c.status!=='outcome_unknown'){
   try{observed=await api.executeConversationAudioAction(c.child,options);}catch(error){await save({status:'outcome_unknown',failure:{code:error.code??'source_candidate_outcome_unknown',message:'The admitted candidate request has an unconfirmed outcome. Only its same saved child will be observed.'}});return {record,pending:false};}
  }
  if(!['succeeded','completed','kept'].includes(observed.status)||!observed.output){
   if(['blocked','failed','cancelled','outcome_unknown','interrupted','reconciliation_required'].includes(observed.status))await save({status:['outcome_unknown','interrupted','reconciliation_required'].includes(observed.status)?'outcome_unknown':'failed',failure:{code:observed.error?.code??'source_candidate_failed',message:observed.blocker??'The same candidate needs its retained job outcome checked.'}});
   return {record,pending:!terminal.has(c.status)};
  }
  const retained=await (options.retainAudioPlanSource??retainAudioPlanSource)({songId:record.songId,planId:record.id,output:{...observed.output,childActionId:c.child.id},step:record.plan.steps.find(s=>s.id===c.admission.producerStepId)});
  await save({output:{...observed.output,...retained.output,childActionId:c.child.id},sourceBinding:retained.resolvedSource,status:'running'});
 }
 if(!c.profile){
  if(c.status==='outcome_unknown'&&c.profilePreparation?.stage!=='profile_saved'&&!c.failure?.sourceSampleRecovery?.sourceProfileAssetId)return {record,pending:false};
  if(active.has(c.id)||c.profilePreparation?.stage!=='profile_saved'&&c.preparationDeadline&&Date.now()<Date.parse(c.preparationDeadline))return {record,pending:true};
  await save({preparationDeadline:new Date(Date.now()+10*60*1000).toISOString()});active.set(c.id,true);
  try{
   const s=c.sourceBinding,checkpoint=c.profilePreparation;
   const retainedProfileId=checkpoint?.stage==='profile_saved'?checkpoint.profileId:c.failure?.sourceSampleRecovery?.sourceProfileAssetId?`source.sample.${c.failure.sourceSampleRecovery.sourceProfileAssetId}`:null;
   const recovered=retainedProfileId?await readSourceSampleDefinition({songId:record.songId,profileId:retainedProfileId,...(checkpoint?.definitionSha256?{definitionSha256:checkpoint.definitionSha256}:{}),ownerKeySha256:sha256Hex(c.admission.ownerKey),signal:options.signal}):null;
   const profile=recovered?{profileId:retainedProfileId,definitionSha256:recovered.definition.definitionSha256,sourceProfileAssetId:recovered.sourceProfileAssetId,definition:recovered.definition,constraints:recovered.definition.constraints,states:recovered.definition.states}:await (options.prepareSourceSampleProfile??prepareSourceSampleProfile)({songId:record.songId,revisionId:revision.id,ownerKey:c.admission.ownerKey,requestKey:c.currentEvaluation?.requestKey??`audio-plan-sound-candidate:${c.id}:profile`,...((c.currentEvaluation?.selectionPolicy??c.admission.selectionPolicy)?{selectionPolicy:c.currentEvaluation?.selectionPolicy??c.admission.selectionPolicy}:{}),selection:{assetId:s.assetId,regionId:s.regionId,startSample:s.startSample,endSample:s.endSample,sampleRateHz:s.sampleRateHz,takeId:s.takeId??null},mapping:c.admission.mapping,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(600000)]):AbortSignal.timeout(600000),onCheckpoint:async receipt=>save({profilePreparation:receipt})});
   const definition=profile.definition;
   if(!profilePolicyMatches(c,definition)||!same(definition.source.assetId,s.assetId)||definition.source.sha256!==s.sha256||definition.source.startSample!==s.startSample||definition.source.endSample!==s.endSample||hash(definition.mapping)!==hash(validateSourceSampleMapping(c.admission.mapping)))fail('audio_plan_sound_integrity','The recovered profile differs from this exact candidate source and mapping.');
   await save({profile,status:'ready',preparationDeadline:null});
  }catch(error){await save({status:knownUnsuitable(error)?'unsupported':'outcome_unknown',preparationDeadline:null,failure:{code:error.code??'source_candidate_preparation_unconfirmed',message:String(error.message).slice(0,1200),...(error.sourceSampleRecovery?{sourceSampleRecovery:copy(error.sourceSampleRecovery)}:{})}});}
  finally{active.delete(c.id);}
 }
 return {record,pending:!terminal.has(c.status)};
}

async function selectionNotice(record,selection,options){
 const {noticeId,...authority}=selection.authorization;
 const result=await (options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:noticeId,content:'Use this saved replacement sound only for the explicitly selected pending musical steps. Preserve every original recording and prior sound choice.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSoundSelection:authority}});
 if(!same(result?.message?.id,noticeId))fail('audio_plan_sound_choice_unconfirmed','The exact sound choice authority is not yet confirmed.');
}
export async function commitSourceSoundChoice({action,record,store},options={},readOnly=false){
 const pending=record.pendingSoundSelection;if(!pending)return record;
 const {publishAudioPlanSoundSelection}=await import('./plan-audio-step-publication.mjs');
 if(!readOnly)await selectionNotice(record,pending.selection,options);
 const overrides={...(options.soundSelectionPublicationOverrides??{}),...(readOnly?{appendSongPlanRevision:async()=>fail('audio_plan_sound_choice_pending','The admitted sound selection has not yet published.')}:{})};
 const publication=await (options.publishAudioPlanSoundSelection??publishAudioPlanSoundSelection)({action,admission:record.immutable.admission,plan:record.plan,expectedRevision:pending.expectedRevision,previousTransition:pending.previousTransition,selection:pending.selection},overrides);
 if(publication.currentMatchesCheckpoint!==true)fail('audio_plan_sound_choice_stale','The selected sound checkpoint is in history. A newer Song revision is preserved.');
 if(!readOnly)await wakeSourceSound(record,pending.selection.selectionSha256,options);
 const expected=hash(record),selection=pending.selection,candidate=record.sourceSoundCandidates.find(c=>c.id===selection.candidateId);
 return store.update(action,value=>{
  if(hash(value)!==expected||value.pendingSoundSelection?.inputSha256!==pending.inputSha256)fail('audio_plan_in_progress','The same sound choice advanced concurrently.');
  const archived={selection:copy(selection),publishedRevisionId:publication.publishedRevisionId,priorError:copy(value.error),priorSteps:Object.fromEntries(selection.scopeStepIds.map(id=>[id,copy(value.steps[id])]))};
  (value.sourceSoundChoices??=[]).push({...archived,sha256:hash(archived)});
  for(const id of selection.scopeStepIds){
   const saved=value.steps[id],canonicalState=publication.plan.publishedRevision.document.audioPlan.stepStates.find(s=>s.stepId===id);
   saved.soundSourceSelection=copy(canonicalState.soundSourceSelection);if(canonicalState.soundSourceSelectionHistory)saved.soundSourceSelectionHistory=copy(canonicalState.soundSourceSelectionHistory);
   if(saved.music){
    // Retain completed backing-source preparation; only the rejected performer
    // preparation is superseded, and its full prior journal is archived above.
    const music=saved.music,next={version:music.version,planId:music.planId,stepId:music.stepId,attempts:{}};
    for(const key of ['sourcePreparations','sourceContext','canonicalPerformances'])if(music[key]!==undefined){next[key]=copy(music[key]);next[`${key}Sha256`]=hash(next[key]);}
    if(music.sources){next.sources={...copy(music.sources),soundSource:copy(selection.candidateSource)};next.sourcesSha256=hash(next.sources);}
    if(id===candidate.admission.failedStepId&&hash(value.plan.steps.find(s=>s.id===id).operation.sampleIntent)===hash(candidate.admission.mapping)){next.profile=copy(candidate.profile);next.profileSha256=hash(next.profile);}
    saved.music=next;
   }
   saved.status='planned';saved.blocker=null;
  }
  value.publications.push({publishedRevisionId:publication.publishedRevisionId,transition:copy(publication.transition)});value.checkpoint=copy(publication);
  if(value.error&&hash(value.error)===hash(candidate.rejection.error))value.error=null;
  value.phase='generating_step';delete value.pendingSoundSelection;
 });
}
export async function admitSourceSoundChoice({action,record,input,store,verifyCurrent},options={}){
 if(unselectedReview(record))fail('audio_plan_sound_choice_stale','Choose the exact part preview through its separate review choice; ordinary source selection cannot bypass it.',true);
 const ownerKey=options.identity?.subject;if(!ownerKey||input.explicitChoice!==true)fail('audio_plan_sound_choice_invalid','Explicit authenticated sound selection is required.',true);
 const prior=(record.sourceSoundChoices??[]).find(c=>c.selection.candidateId===input.candidateId&&same(c.selection.baseRevisionId,input.baseRevisionId)&&c.selection.authorization.rejectionSha256===input.rejectionSha256&&hash(c.selection.scopeStepIds)===hash(input.scopeStepIds));
 if(prior){if(prior.selection.authorization.ownerKey!==ownerKey)fail('audio_plan_sound_choice_invalid','This choice belongs to another owner.',true);const w=await readSourceSoundWake(record,prior.selection.selectionSha256,options);if(!w.wakeConfirmed&&w.parked&&record.sourceSoundChoices.at(-1)===prior&&record.activeStepId===prior.selection.authorization.failedStepId&&record.steps[record.activeStepId]?.soundSourceSelection?.selectionSha256===prior.selection.selectionSha256&&!record.sourceSoundPreviews?.some(p=>!['ready','blocked'].includes(p.status))&&!record.pendingKeep&&!record.pendingSoundSelection&&!record.pendingSourceReviewChoice&&!record.sourceSoundCandidates?.some(c=>!['ready','unsupported','failed'].includes(c.status))){const revision=await verifyCurrent(record);if(same(revision.id,prior.publishedRevisionId))await wakeSourceSound(record,prior.selection.selectionSha256,{...options,expectedParkedEpoch:w.parked});}return record;}
 if(record.pendingSoundSelection){
  if(record.pendingSoundSelection.requestSha256!==hash(input)||record.pendingSoundSelection.selection.authorization.ownerKey!==ownerKey)fail('audio_plan_sound_choice_stale','Another sound choice is already admitted.',true);
  record=await commitSourceSoundChoice({action,record,store},options);return record;
 }
 const rejection=sourceSoundRejection(record),revision=await verifyCurrent(record),candidate=record.sourceSoundCandidates?.find(c=>same(c.id,input.candidateId));
 if(!rejection||rejection.rejectionSha256!==input.rejectionSha256||!same(revision.id,input.baseRevisionId)||candidate?.status!=='ready'||candidate.id!==record.sourceSoundCandidates.at(-1)?.id||candidate.admission.rejectionSha256!==input.rejectionSha256||candidate.admission.ownerKey!==ownerKey||!same(candidate.admission.baseRevisionId,revision.id)||candidate.admission.sourceDocumentSha256!==hash(revision.document))fail('audio_plan_sound_choice_stale','The candidate, failed sound or current Song changed. Refresh before choosing.',true);
 const scope=rejection.scopeSteps.filter(s=>input.scopeStepIds.includes(s.id)).map(s=>s.id);
 if(!scope.includes(rejection.failedStepId)||hash(scope)!==hash(input.scopeStepIds))fail('audio_plan_sound_choice_invalid','Choose the failed step and only the listed untouched dependent steps in Plan order.',true);
 const {bindAudioPlanOutput}=await import('./plan-audio-steps.mjs');
 const output=bindAudioPlanOutput(candidate.output),source=copy(candidate.sourceBinding);
 const tuple={parentActionId:record.id,planSha256:record.planSha256,failedStepId:rejection.failedStepId,rejectionSha256:input.rejectionSha256,candidateId:candidate.id,candidateGenerationId:stableUuid(`conversation-audio-generation:${candidate.child.id}`),baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),originalSoundSource:copy(rejection.originalSoundSource),scopeStepIds:scope,candidateOutputSha256:hash(output),candidateSourceSha256:hash(source),ownerKey};
 const authorization={...tuple,noticeId:stableUuid(`audio-plan-sound-selection-authority:${hash(tuple)}`)};
 const body={version:'audio-plan-sound-source-selection-v1',planId:record.id,parentActionId:record.id,songId:record.songId,authoritySha256:record.immutable.admission.authority.authoritySha256,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),originalSoundSource:copy(rejection.originalSoundSource),scopeStepIds:scope,candidateId:candidate.id,candidateGenerationId:tuple.candidateGenerationId,candidateOutput:output,candidateSource:source,authorization};
 const selection={...body,selectionSha256:hash(body)},pending={selection,expectedRevision:copy(revision),previousTransition:copy(record.checkpoint.transition),requestSha256:hash(input)},expected=hash(record);
 record=await store.update(action,value=>{if(hash(value)!==expected)fail('audio_plan_sound_choice_stale','The pending steps changed before sound choice admission.',true);value.pendingSoundSelection={...pending,inputSha256:hash(pending)};});
 record=await commitSourceSoundChoice({action,record,store},options);await wakeSourceSound(record,selection.selectionSha256,options);return record;
}

export async function observeSourceSoundChoice(record,options={}){
 const p=record.pendingSoundSelection;if(!p)return null;
 try{const {publishAudioPlanSoundSelection}=await import('./plan-audio-step-publication.mjs');
 const result=await publishAudioPlanSoundSelection({action:record.action,admission:record.immutable.admission,plan:record.plan,expectedRevision:p.expectedRevision,previousTransition:p.previousTransition,selection:p.selection},{...(options.soundSelectionPublicationOverrides??{}),appendSongPlanRevision:async()=>fail('audio_plan_sound_choice_pending','The exact sound choice is not yet saved.')});
 return result;}catch{return null;}
}

export async function observeSourceSoundCandidateRecovery(record,options={}){
 const c=record.sourceSoundCandidates?.at(-1);if(c?.status!=='outcome_unknown'||c.revisionBlocker)return null;
 try{
  if(options.verifyCurrent){const revision=await options.verifyCurrent(record);if(!same(revision.id,c.admission.baseRevisionId)||hash(revision.document)!==c.admission.sourceDocumentSha256)return null;}
  let kind,receipt;
  if(!c.output&&c.child){
   const api=await import('./conversation-audio-api.mjs'),observed=await api.observeConversationAudioAction(c.child,options);
   if(!['succeeded','completed','kept','failed','cancelled'].includes(observed.status))return null;
   if(['succeeded','completed','kept'].includes(observed.status)&&!observed.output)return null;
   kind='child_terminal';receipt={childSha256:c.childSha256,status:observed.status,output:observed.output??null,error:observed.error??null};
  }else{
   const p=c.profilePreparation,id=p?.stage==='profile_saved'?p.profileId:c.failure?.sourceSampleRecovery?.sourceProfileAssetId?`source.sample.${c.failure.sourceSampleRecovery.sourceProfileAssetId}`:null;if(!id)return null;
   const loaded=await readSourceSampleDefinition({songId:record.songId,profileId:id,ownerKeySha256:sha256Hex(c.admission.ownerKey),...(p?.definitionSha256?{definitionSha256:p.definitionSha256}:{})}),d=loaded.definition,s=c.sourceBinding;
   if(!s||!profilePolicyMatches(c,d)||!same(d.source.assetId,s.assetId)||d.source.sha256!==s.sha256||d.source.startSample!==s.startSample||d.source.endSample!==s.endSample||hash(d.mapping)!==hash(validateSourceSampleMapping(c.admission.mapping)))return null;
   kind='profile_receipt';receipt={profileId:id,definitionSha256:d.definitionSha256,sourceProfileAssetId:loaded.sourceProfileAssetId};
  }
  return {candidateId:c.id,receiptSha256:hash(receipt),recordSha256:hash(record),kind,providerDispatchAllowed:false};
 }catch{return null;}
}

async function reevaluationNotice(record,a,options){
 const id=stableUuid(`audio-plan-source-recheck-authority:${a.authorizationSha256}`);
 const result=await (options.recordCoproducerNotice??recordCoproducerNotice)({songId:record.songId,threadId:record.immutable.thread.id,messageId:id,content:'Check the same saved pitched sound under the supported bounded note-gate policy. Preserve its original unsupported analysis and audio; do not generate another recording.',context:{conversationAudio:true,requestMessageId:record.action.requestMessageId,audioPlanSoundReevaluation:a}});
 if(!same(result?.message?.id,id))fail('audio_plan_sound_recheck_unconfirmed','The saved sound re-evaluation authority is not yet confirmed.');
}
export async function admitSourceSoundReevaluation({action,record,input,store,verifyCurrent},options={}){
 if(unselectedReview(record))fail('audio_plan_sound_recheck_stale','Observe or choose the admitted part preview before changing its source analysis.',true);
 const ownerKey=options.identity?.subject;if(!ownerKey||input.explicitReevaluation!==true)fail('audio_plan_sound_recheck_invalid','Explicit authenticated re-evaluation of this saved sound is required.',true);
 for(const c of record.sourceSoundCandidates??[]){const prior=c.reevaluations?.find(a=>same(a.requestId,input.requestId));if(prior){if(prior.requestSha256!==hash(input)||prior.ownerKey!==ownerKey)fail('audio_plan_sound_recheck_invalid','This re-evaluation request ID has different inputs.',true);if(c.id!==record.sourceSoundCandidates.at(-1)?.id||c.currentEvaluation?.authorizationSha256!==prior.authorizationSha256||['ready','unsupported','failed'].includes(c.status)||c.admission.failedStepId!==record.activeStepId)return record;await verifyCurrent(record);await reevaluationNotice(record,prior,options);await wakeSourceSound(record,prior.authorizationSha256,options);return record;}}
 const c=record.sourceSoundCandidates?.at(-1),rejection=sourceSoundRejection(record),revision=await verifyCurrent(record);
 if(!canReevaluateCandidate(record,c)||!same(c.id,input.candidateId)||!same(revision.id,input.baseRevisionId)||c.admission.ownerKey!==ownerKey||!rejection||rejection.rejectionSha256!==input.rejectionSha256||c.admission.rejectionSha256!==input.rejectionSha256||!same(c.admission.baseRevisionId,revision.id)||c.admission.sourceDocumentSha256!==hash(revision.document))fail('audio_plan_sound_recheck_stale','This saved sound, rejection or Song revision changed. Refresh before checking it again.',true);
 const recovery=c.failure.sourceSampleRecovery;
 const {readSourceSampleSelectionEvidence}=await import('./source-sample-profile-service.mjs');
 const evidence=await readSourceSampleSelectionEvidence({songId:record.songId,assetId:recovery.selectionEvidenceAssetId,sha256:recovery.selectionEvidenceSha256,ownerKeySha256:sha256Hex(ownerKey),source:c.sourceBinding,mapping:c.admission.mapping});
 if(evidence.selectionEvidence?.version!=='quiet-bounded-source-event-v1'||evidence.selectionEvidence.reason!=='no_quiet_bounded_single_event'||evidence.selectionEvidence.incompleteFinalEvent!==true||evidence.selectionEvidence.completeEventCount!==0)fail('audio_plan_sound_recheck_invalid','The retained analysis does not prove this supported policy re-evaluation case.',true);
 const body={version:'audio-plan-source-reevaluation-v1',requestId:input.requestId,requestSha256:hash(input),candidateId:c.id,planId:record.id,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),rejectionSha256:input.rejectionSha256,previousFailureSha256:c.failureSha256,sourceBindingSha256:c.sourceBindingSha256,mappingSha256:hash(c.admission.mapping),selectionEvidenceAssetId:recovery.selectionEvidenceAssetId,selectionEvidenceSha256:recovery.selectionEvidenceSha256,selectionPolicy:GATED_POLICY,ownerKey};
 const requestKey=`audio-plan-source-recheck:${hash(body)}`,authority={...body,requestKey},a={...authority,authorizationSha256:hash(authority)},expected=hash(record);
 record=await store.update(action,value=>{
  if(hash(value)!==expected)fail('audio_plan_sound_recheck_stale','The saved sound advanced before re-evaluation admission.',true);
  const candidate=value.sourceSoundCandidates.at(-1),prior={status:candidate.status,failure:copy(candidate.failure),failureSha256:candidate.failureSha256,profilePreparation:copy(candidate.profilePreparation??null),profilePreparationSha256:candidate.profilePreparationSha256??null,preparationDeadline:candidate.preparationDeadline??null,selectionPolicy:candidate.currentEvaluation?.selectionPolicy??candidate.admission.selectionPolicy??'quiet-bounded-source-event-v1',evidence:copy(evidence)};
  (candidate.preparationHistory??=[]).push({...prior,sha256:hash(prior)});(candidate.reevaluations??=[]).push(copy(a));candidate.currentEvaluation=copy(a);
  candidate.status='running';candidate.failure=null;candidate.failureSha256=null;candidate.profilePreparation=null;candidate.profilePreparationSha256=null;candidate.preparationDeadline=null;candidate.observationFailure=null;candidate.observationFailureSha256=null;
 });
 await reevaluationNotice(record,a,options);await wakeSourceSound(record,a.authorizationSha256,options);return record;
}

export async function readSourceSoundWake(record,receiptId,options={}) {
 const {inspectSourceSoundWake}=await import('./coproducer-repository.mjs');
 return (options.inspectSourceSoundWake??inspectSourceSoundWake)({songId:record.songId,actionId:record.id,threadId:record.immutable.thread.id,requestMessageId:record.action.requestMessageId,receiptId});
}
export async function confirmSourceSoundWakeReceipts(record,projection,options={}) {
 const groups=[['sourceSoundCandidateRequests',x=>x.candidateId],['sourceSoundReevaluationRequests',x=>record.sourceSoundCandidates?.flatMap(c=>c.reevaluations??[]).find(a=>same(a.requestId,x.requestId))?.authorizationSha256],['sourceSoundChoices',x=>x.choiceSha256],['sourceSoundPreviewRequests',x=>`preview:${x.previewId}`],['sourceSoundTailRequests',x=>`preview-ending:${x.previewId}:${x.endingAuthorizationSha256}`],['sourceSoundPreviewChoices',x=>`preview-choice:${x.choiceSha256}`]];
 for(const [key,identity] of groups)for(const receipt of projection[key]??[]){receipt.wakeConfirmed=false;receipt.handoffSettled=sourceWakeHandoffSettled(record,key,receipt);const id=identity(receipt);if(id)try{receipt.wakeConfirmed=(await readSourceSoundWake(record,id,options)).wakeConfirmed===true;}catch{}}
 return projection;
}

function sourceWakeHandoffSettled(record,key,r){
 const candidates=record.sourceSoundCandidates??[],previews=record.sourceSoundPreviews??[];
 if(key==='sourceSoundChoices'){const c=record.sourceSoundChoices?.find(c=>c.selection.selectionSha256===r.choiceSha256);return Boolean(c&&(c!==record.sourceSoundChoices.at(-1)||!same(record.checkpoint?.publishedRevisionId,c.publishedRevisionId)||record.activeStepId!==c.selection.authorization.failedStepId||record.steps[record.activeStepId]?.output));}
 if(key==='sourceSoundPreviewChoices'){const c=record.sourceSoundPreviewChoices?.find(c=>c.receipt.choiceSha256===r.choiceSha256);return Boolean(c&&(c!==record.sourceSoundPreviewChoices.at(-1)||!same(record.checkpoint?.publishedRevisionId,c.receipt.publishedRevisionId)||record.activeStepId!==c.previewAuthority?.stepId));}
 if(key==='sourceSoundCandidateRequests'||key==='sourceSoundReevaluationRequests'){const c=candidates.find(c=>same(c.id,r.candidateId));return Boolean(c&&(c.id!==candidates.at(-1)?.id||c.admission.failedStepId!==record.activeStepId||['ready','unsupported','failed'].includes(c.status)||(key==='sourceSoundCandidateRequests'&&c.currentEvaluation)||(key==='sourceSoundReevaluationRequests'&&!same(c.currentEvaluation?.requestId,r.requestId))));}
 const p=previews.find(p=>same(p.id,r.previewId));if(!p)return false;
 return p.id!==previews.at(-1)?.id||p.authority.stepId!==record.activeStepId||Boolean(p.output||record.steps[p.authority.stepId]?.output||(key==='sourceSoundTailRequests'&&record.steps[p.authority.stepId]?.music?.reviewPreviewAuthority?.previewId===p.id&&record.steps[p.authority.stepId]?.music?.performanceRequest))||['ready','blocked'].includes(p.status)||(key==='sourceSoundPreviewRequests'&&Boolean(p.endingAuthorization));
}
