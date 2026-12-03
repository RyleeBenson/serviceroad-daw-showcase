import { advancePredecessorListening, needsPredecessorListening, validatePredecessorListeningReceipt, observePredecessorListeningRecovery } from './audio-plan-predecessor-listening.mjs';
import { compileExtensionPlanningProposal, extensionPlanningVersion, extensionPlanningReceipt } from './composition-extension-planning.mjs';
import {compactSourceReviewPublicationProfile,compactSourceReviewProfileCheckpoint} from './source-review-authority.mjs';
import {randomUUID} from 'node:crypto';
function matchesProfilePolicy(music,definition){if(definition.review||(definition.renderPreparationPolicy??null)!==(music.renderPreparationPolicy?.policy??null))return false;return music.profilePolicy?.selectionPolicy==='pitched-gated-source-event-v2'?definition.sample?.selection?.algorithmVersion==='pitched-gated-source-event-v2':definition.sample?.selection?.algorithmVersion!=='pitched-gated-source-event-v2';}
import {HttpError,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {createWorkerNotifier} from './worker-notifier.mjs';
import {runAudioPlanMusicalStage} from './audio-plan-musical-stage.mjs';
import {inspectAudioPlanRequestBudgetRecovery} from './phase-a-provider.mjs';
import {prepareSourceSampleProfile,readSourceSampleDefinition} from './source-sample-profile-service.mjs';
import {resolveSourceSamplePerformanceProfile} from './performance-source-profile-runtime.mjs';
import {loadPerformanceCatalog} from './performance-catalog.mjs';
import {prepareAudioPlanMusicalMaterial} from './audio-plan-musical-material.mjs';
import {isCompositionMotifMetadataFailure} from './composition-motif-repair.mjs';
import {publishAudioPlanMusicalMaterial} from './plan-audio-step-publication.mjs';
import {songPerformanceSource,partPerformanceCacheKey} from './song-performance-source.mjs';
import {performanceRequestHash} from './performance-request.mjs';
import {preparePartPerformance} from './prepare-part-performance.mjs';
import {enqueuePartPerformance,findPartPerformanceByKey,getPartPerformance,getCompletedPartPerformance,getPartPerformanceRecoveryStatus,requestPartPerformanceRecovery} from './part-performance-repository.mjs';
import {getSong} from './repository.mjs';
import {getSongPlan} from './song-plan-repository.mjs';
import {listMusicReferences} from './phase-a-repository.mjs';
import {listAudioWorkbench} from './audio-repository.mjs';
import {buildConversationSourceContext} from './conversation-source-context.mjs';
const activeProfilePreparations=new Map();
const performanceNotifier=createWorkerNotifier({host:'127.0.0.1',port:Number(process.env.CONTROL_PERFORMANCE_WORKER_PORT??8032),enabled:()=>process.env.CONTROL_PERFORMANCE_DISPATCH_ENABLED==='true'});
const hash=value=>sha256Hex(stableJson(value));
const copy=value=>structuredClone(value);
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const motifMetadataFailure=error=>isCompositionMotifMetadataFailure(error)||error?.code==='audio_plan_motif_metadata_continue_required';
const motifMetadataVersion='audio-plan-motif-metadata-recovery-v1';
const motifStage=(unit)=>`${unit.stage.replace(':unit:',':motif_receipts:')}:${hash(unit.completion.value).slice(0,16)}`;

// This check is repeated by the existing stage lease immediately before dispatch.
// Old completed authoring needs the exact owner Continue receipt. A newly admitted
// v3 unit may use its one bounded metadata request under the original step scope.
function assertMotifMetadataStageAuthority(record,stepId,stage,request,revision){
 const saved=record.steps[stepId],music=saved?.music,attempts=Object.values(music?.attempts??{});
 const units=attempts.filter(a=>a.stage.includes(':unit:')),unit=units.length===1?units[0]:null;
 const originals=attempts.filter(a=>a.stage!==stage);
 if(!unit||unit.status!=='completed'||stage!==motifStage(unit)||request.input?.repairKind!=='motif_receipts_v1'
   ||![2,3].includes(originals.length)||originals.filter(a=>a.stage.endsWith(':palette')).length!==1
   ||originals.filter(a=>a.stage.endsWith(':planning')).length!==originals.length-2||originals.some(a=>a.status!=='completed'||a.requestSha256!==hash(a.request)||a.completionSha256!==hash(a.completion))
   ||saved.materialResult||saved.output||saved.acceptance||music.preparedMaterial||music.pendingPublication||music.performanceRequest||music.performanceOutput
   ||record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice
   ||record.sourceSoundCandidates?.some(c=>!['ready','unsupported','failed'].includes(c.status)))fail('audio_plan_motif_metadata_changed','The exact unfinished motif metadata scope changed; retain its original music.');
 const preview=music.reviewPreviewAuthority?record.sourceSoundPreviews?.find(p=>p.id===music.reviewPreviewAuthority.previewId):null;
 const entry=preview?.motifMetadataRecovery??record.musicalRecoveries?.findLast(r=>r.proof?.stepId===stepId&&r.proof?.receipt?.version===motifMetadataVersion);
 const receipt=preview?entry?.receipt:entry?.proof?.receipt;
 if(!receipt){
  if(unit.request.input?.authoringContractVersion!==3)fail('audio_plan_motif_metadata_continue_required','The written music is saved. Continue to request one bounded motif metadata correction using its existing notes.');
  return;
 }
 if(entry.authorization!=='explicit_continue'||receipt.version!==motifMetadataVersion||receipt.stepId!==stepId||receipt.planSha256!==record.planSha256
   ||!same(receipt.revisionId,revision.id)||receipt.documentSha256!==hash(revision.document)
   ||receipt.sourceSha256!==hash(music.sources)||receipt.profileSha256!==music.profileSha256||receipt.qualificationSha256!==music.qualificationSha256
   ||receipt.reviewPreviewAuthoritySha256!==hash(music.reviewPreviewAuthority??null)
   ||receipt.nextUnadmittedStage?.stage!==stage||receipt.nextUnadmittedStage.requestSha256!==hash(request)
   ||receipt.rawUnitSha256!==hash(unit.completion.value)||receipt.attempts?.length!==originals.length
   ||receipt.attempts.some(a=>{const retained=music.attempts[a.stage];return !retained||retained.status!=='completed'||a.attemptSha256!==hash(retained);})
   ||preview&&(entry.authoritySha256!==preview.authority.authoritySha256||entry.receiptSha256!==hash(receipt)||preview.motifMetadataRecoverySha256!==hash(entry))
   ||!preview&&(entry.proof.receiptSha256!==hash(receipt)||entry.proof.providerDispatchAllowed!==false))fail('audio_plan_motif_metadata_changed','The saved Continue no longer matches this one metadata correction request.');
}

/** Shared owner journal for one composed performance. Every remote operation
 * is bound before dispatch; an observed result never starts a replacement. */
export async function advanceAudioPlanComposedPart({action,record,step,store,verifyCurrent,resolveSource},options={}){
 const reviewAuthority=options.sourceReviewPreview??null;
 const selectedReview=record.steps[step.id].sourceReviewSelection?{bindingId:record.steps[step.id].sourceReviewSelection.bindingId,selectionSha256:record.steps[step.id].sourceReviewSelection.selectionSha256,stepId:step.id}:null;
 const read=async()=>{record=(await store.read(action)).value;return record;};
 const assertActive=value=>{if(value.planSha256!==record.planSha256||value.activeStepId!==step.id||hash(value.plan.steps.find(s=>s.id===step.id))!==hash(step))fail('audio_plan_in_progress','The musical step advanced concurrently.');};
 const save=async(key,value)=>{const expected=hash(record);record=await store.update(action,next=>{assertActive(next);if(hash(next)!==expected)fail('audio_plan_in_progress','Another observer updated this musical step.');const music=next.steps[step.id].music??={version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,attempts:{}};music[key]=copy(value);music[`${key}Sha256`]=hash(value);});return value;};
 const progress=async(stage)=>{const rank={linking_music:0,preparing_sound:1,writing_part:2,performing_part:3,saved:4},prior=record.steps[step.id].music?.stage;if(prior!==stage&&(rank[prior]??-1)<rank[stage])await save('stage',stage);};
 const pending=blocker=>({record,state:{status:'running',canContinue:false,blocker,output:null}});
 let music=record.steps[step.id].music;
 if(!music?.sources){
  await verifyCurrent(record);
  const descriptors=[step.source,...step.operation.musicalContextSources].filter(s=>s.kind!=='none');
  const unique=[...new Map(descriptors.map(s=>[hash(s),s])).values()];
  const musicalSources=[];for(const source of unique)musicalSources.push(await resolveSource(record,{...step,source},options));
  const soundSource=record.steps[step.id].sourceReviewSelection?.source?copy(record.steps[step.id].sourceReviewSelection.source):record.steps[step.id].soundSourceSelection?.candidateSource?copy(record.steps[step.id].soundSourceSelection.candidateSource):await resolveSource(record,{...step,source:step.operation.soundSource},options);
  await save('sources',{musicalSources,soundSource});
 }
 music=record.steps[step.id].music;
 const sources=music.sources;
 await progress('linking_music');
 // Source evidence is prepared once per exact admitted recording. The helper
 // observes the same durable transcription and retains its original outcome.
 if(sources.musicalSources.length&&!music.preparedMaterial&&!music.sourceContext){
  const revision=await verifyCurrent(record),proofs=[];
  for(const source of sources.musicalSources){
   const binding=revision.document.planAudio?.materialBindings?.find(item=>same(item.output?.assetId,source.assetId)&&item.output.sha256===source.sha256);
   if(!binding)continue;
   const output=binding.output,done=await (options.getCompletedPartPerformance??getCompletedPartPerformance)(action.songId,output.performance.id);
   if(!done||done.sha256!==source.sha256||!same(done.audioAssetId,source.assetId))continue;
   const {readAudioPlanRevision}=await import('./plan-audio-step-publication.mjs');
   const historical=await (options.readAudioPlanRevision??readAudioPlanRevision)(action.songId,done.revisionId);
   if(!historical||hash(historical.document)!==done.manifest.sourceRoot.documentSha256)continue;
   const original=songPerformanceSource({songId:action.songId,revision:historical,partId:done.partId,materialId:done.manifest.scopedMaterial?.materialId??null,...(done.manifest.performanceScope?{occurrenceId:done.manifest.performanceScope.occurrenceId}:{})});
   const originalPart=original.parts.find(item=>item.partId===done.partId);
   const reviewBinding=done.manifest.reviewPreview&&binding.reviewSelection&&hash(done.manifest.reviewPreview.authority)===hash(binding.reviewPreview?.authority)&&binding.performance?.binding.profileId===done.manifest.profileId&&binding.performance.binding.profileSha256===done.manifest.profileSha256?binding.performance.binding:null;
   const originalBinding=reviewBinding??originalPart?.binding;
   if(!originalPart||!originalBinding||!(partPerformanceCacheKey(originalPart,originalBinding)===done.manifest.drySourceKey||done.manifest.sourceTiming?.authoredPartSha256===originalPart.dryScoreSha256))continue;
   const current=songPerformanceSource({songId:action.songId,revision,partId:done.partId,materialId:revision.document.composition?null:done.manifest.scopedMaterial?.materialId??null,...(done.manifest.performanceScope?{occurrenceId:done.manifest.performanceScope.occurrenceId}:{})});
   const part=current.parts.find(item=>item.partId===done.partId),scope=binding.material.occurrenceIds;
   const scoped=p=>p.events.filter(e=>scope.includes(e.event.occurrenceId)).map(e=>({event:e.event,startFrame:e.startFrame,endFrame:e.endFrame}));
   if(!part||hash(scoped(part))!==hash(scoped(originalPart)))continue;
   if(done.manifest.sourceTiming&&!sources.musicalSources.some(s=>same(s.assetId,done.manifest.sourceTiming.source.assetId)&&s.sha256===done.manifest.sourceTiming.source.sha256))continue;
   proofs.push({assetId:source.assetId,sha256:source.sha256,performanceId:done.id,drySourceKey:done.manifest.drySourceKey,materialBindingSha256:binding.bindingSha256,...(done.manifest.sourceTiming?{sourceTiming:{mapSha256:done.manifest.sourceTiming.mapSha256,source:done.manifest.sourceTiming.source}}:{})});
  }
  await save('canonicalPerformances',proofs);
  if(proofs.length===sources.musicalSources.length)await save('sourceContext',{sourceTiming:null,canonicalPerformances:proofs});
  music=record.steps[step.id].music;
 }
 if(sources.musicalSources.length&&!music.preparedMaterial&&!music.sourceContext){
  const {prepareAudioPlanSourceMusic}=await import('./audio-plan-source-music-preparation.mjs');
  const preparations=copy(music.sourcePreparations??{});let sourceTiming=null;
  const unresolvedSources=sources.musicalSources.filter(source=>!(record.steps[step.id].music.canonicalPerformances??[]).some(proof=>same(proof.assetId,source.assetId)&&proof.sha256===source.sha256));
  if(unresolvedSources.length>1)fail('audio_plan_music_multiple_clocks','This dependent step needs one original backing clock or already linked canonical performances. Several independent recordings need a shared clock relationship before source analysis can start.');
  for(const source of unresolvedSources){
   const key=hash(source),revision=await verifyCurrent(record);
   // An unchanged, already admitted source map remains musical evidence after
   // later canonical sections extend the Song clock. Timing policy is selected
   // separately by the material compiler; this never relocates a source map.
   const retainedMaps=(revision.document.planAudio?.materialBindings??[]).map(item=>item.material?.sourceTiming).filter(t=>t?.map&&same(t.map.source.assetId,source.assetId)&&t.map.source.sha256===source.sha256&&t.map.source.startSample===source.startSample&&t.map.source.endSample===source.endSample&&t.map.source.sampleRateHz===source.sampleRateHz&&hash(t.map)===t.mapSha256);
   const references=retainedMaps.length?await (options.references??listMusicReferences)(action.songId):[];
   const retainedTiming=retainedMaps.find(t=>references.some(ref=>same(ref.id,t.referenceId)&&ref.contentHash===t.contentHash&&ref.sourceTimingInterpretation?.mapSha256===t.mapSha256&&hash(ref.sourceTimingInterpretation.map)===t.mapSha256));
   if(retainedTiming){sourceTiming=copy(retainedTiming);continue;}
   const result=await prepareAudioPlanSourceMusic({songId:action.songId,actionId:stableUuid(`audio-plan-music-source:${action.id}:${step.id}:${key}`),baseRevisionId:preparations[key]?.binding?.baseRevisionId??revision.id,adoptedRevisionId:revision.id,source,
    renderSampleRateHz:revision.document.performance?.sampleRateHz??revision.document.arrangement?.renderSampleRateHz??48000,requestedTempoBpm:step.operation.tempoBpm,ownerRequest:record.immutable.request,authority:record.immutable.admission.authority,planId:action.id,stepId:step.id,state:preparations[key]??null},
   {...options,persistState:async state=>{preparations[key]=copy(state);await save('sourcePreparations',preparations);}});
   if(result.currentRevision&&!same(result.currentRevision.id,revision.id)){const prior=record;record=await adoptAudioPlanMusicalSource({action,record,store},options);if(hash(record)===hash(prior))fail('audio_plan_music_source_transition_pending','The exact source attachment needs retained checkpoint reconciliation.');return pending('The existing source interpretation is saved; continuing the same musical step.');}
   if(result.status!=='ready')return result.status==='pending'?pending('Preparing the existing recording and its retained timing.'): {record,state:{status:'blocked',canContinue:false,blocker:result.blocker?.message??result.blocker??'The source timing needs attention.',error:{code:result.blocker?.code??'audio_plan_musical_evidence_required'},output:null}};
   if(result.currentRevision&&!same(result.currentRevision.id,revision.id))fail('audio_plan_music_source_transition_pending','The exact source attachment changed the checkpoint; reconcile its retained transition before authoring.');
   if(result.sourceTiming){if(sourceTiming&&sourceTiming.mapSha256!==result.sourceTiming.mapSha256)fail('audio_plan_music_multiple_clocks','The selected recordings have different source clocks. Choose their musical relationship before performing.');sourceTiming=result.sourceTiming;}
  }
  const canonicalPerformances=record.steps[step.id].music.canonicalPerformances??[];
  if(canonicalPerformances.some(proof=>proof.sourceTiming&&proof.sourceTiming.mapSha256!==sourceTiming?.mapSha256))fail('audio_plan_music_multiple_clocks','The retained performance and backing recording must use the same saved source clock.');
  await save('sourceContext',{sourceTiming,canonicalPerformances});
 }
 music=record.steps[step.id].music;
 // Forward-only gate: an admitted historical musical attempt keeps its exact
 // original request and recovery. Already written material is never recomposed.
 // New source-dependent authoring, including verified canonical performances,
 // needs native audio observations separately from its exact retained score.
 if(needsPredecessorListening(step)&&!music.preparedMaterial
   &&(music.predecessorListening||!Object.keys(music.attempts??{}).length)){
  const revision=await verifyCurrent(record);
  await advancePredecessorListening({action,record,step,revision,state:music.predecessorListening??null,
   persistState:async state=>{await save('predecessorListening',state);},verifyCurrent,resolveSource,readRecord:read},options);
  music=record.steps[step.id].music;
 }
 await progress('preparing_sound');
 if(!music.profile&&selectedReview){const grant=record.steps[step.id].sourceReviewSelection;const recovered=await readSourceSampleDefinition({songId:action.songId,profileId:grant.profileId,definitionSha256:grant.definitionSha256,ownerKeySha256:sha256Hex(record.immutable.executionIdentity?.subject??'')});await save('profile',compactSourceReviewProfileCheckpoint({profileId:grant.profileId,definitionSha256:recovered.definition.definitionSha256,sourceProfileAssetId:recovered.sourceProfileAssetId,definition:recovered.definition,constraints:recovered.definition.constraints,states:recovered.definition.states}));music=record.steps[step.id].music;}
 if(!music.profile){
  const revision=await verifyCurrent(record);
  if(!record.steps[step.id].music.profilePolicy&&!record.steps[step.id].music.profilePreparation&&!record.steps[step.id].music.profileLease&&sources.soundSource.sourceKind==='generated_audio'&&sources.soundSource.takeId&&!sources.soundSource.regionId&&step.operation.sampleIntent.kind==='pitched')await save('profilePolicy',{selectionPolicy:'pitched-gated-source-event-v2'});
  const untouched=record.steps[step.id].music;
  if(!reviewAuthority&&!selectedReview&&!untouched.renderPreparationPolicy&&!untouched.profilePreparation&&!untouched.profileLease&&!untouched.qualification&&!untouched.qualificationPreparation&&!untouched.preparedMaterial&&!Object.keys(untouched.attempts??{}).length)await save('renderPreparationPolicy',{version:'audio-plan-source-render-preparation-v1',policy:'source-render-preparation-v1'});
  const renderPreparationPolicy=record.steps[step.id].music.renderPreparationPolicy;
  const profilePolicy=record.steps[step.id].music.profilePolicy;
  const policyIdentity={...(profilePolicy??{}),...(renderPreparationPolicy?{renderPreparationPolicy:renderPreparationPolicy.policy}:{})};
  const originalProfileKey=`audio-plan:${action.id}:${step.id}:sound${record.steps[step.id].soundSourceSelection?':'+record.steps[step.id].soundSourceSelection.selectionSha256:''}`;
  const checkpoint=record.steps[step.id].music.profilePreparation;
  const recovered=checkpoint?.stage==='profile_saved'&&checkpoint.profileId?await readSourceSampleDefinition({songId:action.songId,profileId:checkpoint.profileId,definitionSha256:checkpoint.definitionSha256,ownerKeySha256:sha256Hex(record.immutable.executionIdentity?.subject??''),signal:options.signal}):null;
  const prepareProfile=async input=>{
   const key=`${action.id}:${step.id}`,lease=record.steps[step.id].music.profileLease;
   if(activeProfilePreparations.has(key)||lease?.status==='active'&&Date.now()<Date.parse(lease.deadline))fail('audio_plan_in_progress','The same bounded source sound preparation is still running.');
   const owner=randomUUID(),acquiredAt=new Date().toISOString(),deadline=new Date(Date.parse(acquiredAt)+10*60*1000).toISOString();
   await save('profileLease',{version:'audio-plan-profile-observation-v1',planId:action.id,stepId:step.id,sourceSha256:hash(sources.soundSource),mappingSha256:hash(step.operation.sampleIntent),owner,acquiredAt,deadline,status:'active',prior:lease??null});
   activeProfilePreparations.set(key,owner);
   try{return await (options.prepareSourceSampleProfile??prepareSourceSampleProfile)({...input,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(10*60*1000)]):AbortSignal.timeout(10*60*1000)});}
   finally{if(activeProfilePreparations.get(key)===owner)activeProfilePreparations.delete(key);}
  };
  const profile=recovered?{profileId:checkpoint.profileId,definitionSha256:recovered.definition.definitionSha256,sourceProfileAssetId:recovered.sourceProfileAssetId,definition:recovered.definition,constraints:recovered.definition.constraints,states:recovered.definition.states}:await prepareProfile({songId:action.songId,revisionId:revision.id,ownerKey:record.immutable.executionIdentity?.subject,
   requestKey:profilePolicy||renderPreparationPolicy?`audio-plan-source-policy:${hash({requestKey:originalProfileKey,...policyIdentity})}`:originalProfileKey,...(profilePolicy?{selectionPolicy:profilePolicy.selectionPolicy}:{}),...(renderPreparationPolicy?{renderPreparationPolicy:renderPreparationPolicy.policy}:{}),selection:{assetId:sources.soundSource.assetId,regionId:sources.soundSource.regionId,startSample:sources.soundSource.startSample,endSample:sources.soundSource.endSample,sampleRateHz:sources.soundSource.sampleRateHz,takeId:sources.soundSource.takeId??null,...(sources.soundSource.performanceJobId?{performanceJobId:sources.soundSource.performanceJobId}:{})},mapping:step.operation.sampleIntent,signal:options.signal,
   onCheckpoint:async receipt=>{await save('profilePreparation',receipt);}});
  if(!matchesProfilePolicy(record.steps[step.id].music,profile.definition)||profile.definition?.source?.sha256!==sources.soundSource.sha256||!same(profile.definition?.source?.assetId,sources.soundSource.assetId))fail('audio_plan_sound_source_changed','The prepared sound does not match the retained source waveform.');
  await save('profile',profile);
 }
 const catalog=await (options.loadPerformanceCatalog??loadPerformanceCatalog)();
 if(!record.steps[step.id].music.qualification){
  const {qualifySourceSoundProfile,recoverSourceSoundQualification,inspectSourceSoundQualificationRecovery}=await import('./source-sample-qualification.mjs');
  const preparedProfile=record.steps[step.id].music.profile;
  const qState=record.steps[step.id].music.qualificationPreparation;
  const qArgs={songId:action.songId,profileId:preparedProfile.profileId,definitionSha256:preparedProfile.definitionSha256,ownerKeySha256:preparedProfile.definition.ownerKeySha256,renderSampleRateHz:record.checkpoint.plan.currentRevision.document.performance?.sampleRateHz??record.checkpoint.plan.currentRevision.document.arrangement?.renderSampleRateHz??48000,catalog,signal:options.signal,...(reviewAuthority?{reviewAuthority}:{}),...(selectedReview?{selectedReview}:{})};
  const recovery=options.explicitContinue?await inspectSourceSoundQualificationRecovery({...qArgs,...(qState?.stage==='source_audition_receipt_saved'?{qualificationAssetId:qState.qualificationAssetId,qualificationSha256:qState.sha256}:{})}):null;
  const priorRetry=record.steps[step.id].music.qualificationRetry;
  const retryStopped=Boolean(recovery?.kind==='stopped_no_output'&&(!priorRetry||priorRetry.terminalSha256===recovery.terminalSha256));
  if(retryStopped&&!priorRetry)await save('qualificationRetry',{...recovery,authorization:'explicit_continue'});
  if(recovery?.kind==='stopped_no_output'&&!retryStopped)fail('source_qualification_retry_exhausted','The one admitted source audition retry ended without usable audio. Its complete history is retained; this request cannot repeat it again.');
  const recoveredReceipt=recovery?.kind==='receipt'?recovery:null;
  const qualify=recoveredReceipt||qState?.stage==='source_audition_receipt_saved'&&qState.qualificationAssetId&&qState.sha256?recoverSourceSoundQualification:(options.qualifySourceSoundProfile??qualifySourceSoundProfile);
  const qualification=await qualify({...(retryStopped?{retryStoppedAttempt:true}:{}),...(recoveredReceipt?{qualificationAssetId:recoveredReceipt.qualificationAssetId,qualificationSha256:recoveredReceipt.qualificationSha256}:{}),...(qState?.stage==='source_audition_receipt_saved'?{qualificationAssetId:qState.qualificationAssetId,qualificationSha256:qState.sha256}:{}),songId:action.songId,profileId:preparedProfile.profileId,definitionSha256:preparedProfile.definitionSha256,ownerKeySha256:preparedProfile.definition.ownerKeySha256,renderSampleRateHz:record.checkpoint.plan.currentRevision.document.performance?.sampleRateHz??record.checkpoint.plan.currentRevision.document.arrangement?.renderSampleRateHz??48000,catalog,signal:options.signal,...(reviewAuthority?{reviewAuthority}:{}),...(selectedReview?{selectedReview}:{}),authority:{requestKey:reviewAuthority?`audio-plan-source-preview:${reviewAuthority.previewId}`:record.steps[step.id].soundSourceSelection?`audio-plan-selected-sound:${hash({requestKey:record.immutable.admission.authority.requestKey,selectionSha256:record.steps[step.id].soundSourceSelection.selectionSha256})}`:record.immutable.admission.authority.requestKey,stepId:step.id,audioPlanId:action.id},onCheckpoint:async receipt=>{await save('qualificationPreparation',receipt);}});
  await save('qualification',qualification);
 }
 const endingAuthorization=reviewAuthority?options.sourceReviewEnding??null:null;
 const selectedEnding=selectedReview?(record.checkpoint.plan.currentRevision.document.planAudio?.materialBindings??[]).find(x=>same(x.id,selectedReview.bindingId))?.output?.audioExtent?.endingPolicy:null;
 const endingPolicy=endingAuthorization||selectedEnding==='preserve_source_release_v1'?'preserve_source_release_v1':'exact_length_truncate_v1';
 const profile=await (options.resolveSourceSamplePerformanceProfile??resolveSourceSamplePerformanceProfile)({songId:action.songId,profileId:record.steps[step.id].music.profile.profileId,renderSampleRateHz:record.checkpoint.plan.currentRevision.document.performance?.sampleRateHz??record.checkpoint.plan.currentRevision.document.arrangement?.renderSampleRateHz??48000,catalog,signal:options.signal,...(reviewAuthority?{reviewAuthority}:{}),...(selectedReview?{selectedReview}:{})});
 if(profile.sourceProfile?.definitionSha256!==record.steps[step.id].music.profile.definitionSha256)fail('audio_plan_sound_profile_changed','The resolved performer differs from the retained actual sound definition.');
 await progress(step.operation.scope==='perform_written_part'?'linking_music':'writing_part');
 if(!record.steps[step.id].music.preparedMaterial){
  const revision=await verifyCurrent(record),references=await (options.references??listMusicReferences)(action.songId),workbench=await (options.listAudioWorkbench??listAudioWorkbench)(action.songId);
  const audioContext=buildConversationSourceContext({songId:action.songId,document:revision.document,workbench,references});
  const prepared=await (options.prepareAudioPlanMusicalMaterial??prepareAudioPlanMusicalMaterial)({action,admission:record.immutable.admission,revision,stepId:step.id,references,audioContext,retainedStageRequest:stage=>copy(record.steps[step.id].music.attempts?.[stage]?.request??null),
   musicalSources:sources.musicalSources,predecessorListening:record.steps[step.id].music.predecessorListening?.receipt??null,canonicalPerformances:record.steps[step.id].music.sourceContext?.canonicalPerformances??[],sourceTiming:record.steps[step.id].music.sourceContext?.sourceTiming??null,performerConstraints:record.steps[step.id].music.profile.constraints,deferPreparedBodyFailure:!reviewAuthority&&!selectedReview&&record.steps[step.id].music.renderPreparationPolicy?.policy==='source-render-preparation-v1',...(selectedEnding==='preserve_source_release_v1'?{preserveSourceRelease:true}:{}),...(reviewAuthority?{reviewPreviewAuthority:reviewAuthority}:{}),
   runStage:async({stage,request})=>{
    const metadata=request.input?.repairKind==='motif_receipts_v1';
    const verifyStageCurrent=async value=>{const current=await verifyCurrent(value);const listening=value.steps[step.id].music?.predecessorListening;if(listening){if(listening.status!=='ready')fail('audio_plan_listening_receipt_required','Complete predecessor listening before new musical authoring.');validatePredecessorListeningReceipt(listening.receipt,{songId:action.songId,step,revision:current,musicalSources:value.steps[step.id].music.sources.musicalSources,references:await(options.references??listMusicReferences)(action.songId)});}if(metadata)assertMotifMetadataStageAuthority(value,step.id,stage,request,current);return current;};
    if(metadata)await verifyStageCurrent(record);
    const result=await runAudioPlanMusicalStage({action,stepId:step.id,stage,request,store,verifyCurrent:verifyStageCurrent,invoke:options.invoke,signal:options.signal,listenerOptions:options});await read();return result;}});
  const recovery=reviewAuthority?record.sourceSoundPreviews?.find(p=>p.id===reviewAuthority.previewId)?.scopeBoundaryRecovery??record.sourceSoundPreviews?.find(p=>p.id===reviewAuthority.previewId)?.boundaryRecovery:record.musicalRecoveries?.findLast(r=>r.proof?.stepId===step.id&&['audio-plan-added-part-boundary-recovery-v1','audio-plan-added-part-scope-boundary-recovery-v1'].includes(r.proof?.receipt?.version))?.proof.receipt;
  if(recovery&&recovery.preparedMaterialSha256!==hash(prepared))fail('audio_plan_musical_recovery_changed','The exact retained unit recompiles to different material; its original response remains saved.');
  await save('preparedMaterial',prepared);
 }
 if(!record.steps[step.id].materialResult){
  const revision=await verifyCurrent(record),input={action,admission:record.immutable.admission,plan:record.plan,expectedRevision:revision,previousTransition:record.checkpoint?.transition??null,stepId:step.id,prepared:record.steps[step.id].music.preparedMaterial,profile:compactSourceReviewPublicationProfile(profile),...(reviewAuthority?{reviewPreviewAuthority:reviewAuthority}:{})};
  if(!record.steps[step.id].music.pendingPublication)await save('pendingPublication',input);
  const publication=await (options.publishAudioPlanMusicalMaterial??publishAudioPlanMusicalMaterial)(record.steps[step.id].music.pendingPublication,options);
  if(publication.currentMatchesCheckpoint!==true)fail('audio_plan_checkpoint_stale','The material publication is retained but the current Song has advanced; no historical checkpoint was adopted.');
  const expected=hash(record);record=await store.update(action,value=>{assertActive(value);if(hash(value)!==expected)fail('audio_plan_in_progress','Musical publication is retained for exact adoption.');value.checkpoint=copy(publication);value.publications.push(copy(publication.publication));value.steps[step.id].materialResult=copy(publication.materialResult);delete value.steps[step.id].music.pendingPublication;delete value.steps[step.id].music.pendingPublicationSha256;});
 }
 await progress('performing_part');
 music=record.steps[step.id].music;
 const repository={getSong,getSongPlan,listMusicReferences,listAudioWorkbench,...options.performanceRepository};
 if(!music.performanceRequest){
  const revision=await verifyCurrent(record),partId=record.steps[step.id].materialResult.partId;
  const input={revisionId:revision.id,partId,...(reviewAuthority?{sourcePreview:{previewId:reviewAuthority.previewId,previewAuthoritySha256:reviewAuthority.authoritySha256,...(endingAuthorization?{endingAuthorizationSha256:endingAuthorization.authoritySha256}:{}),profileId:profile.id,definitionSha256:record.steps[step.id].music.profile.definitionSha256,profileSha256:profile.profileSha256,materialBindingId:record.steps[step.id].materialResult.bindingId}}:{}),occurrenceId:record.steps[step.id].materialResult.occurrenceIds[0],endingPolicy,...(music.preparedMaterial.binding.partialMaterialId?{materialId:music.preparedMaterial.binding.partialMaterialId}:{})};
  const timing=music.preparedMaterial.binding.sourceTiming;
  if(timing)input.sourceTiming={referenceId:timing.referenceId,contentHash:timing.contentHash,mapSha256:timing.mapSha256,occurrenceId:record.steps[step.id].materialResult.occurrenceIds[0]};
  const prepared=await (options.preparePartPerformance??preparePartPerformance)({songId:action.songId,input,repository,catalog,signal:options.signal,...(reviewAuthority?{reviewProfile:{profile,reviewAuthority},...(endingAuthorization?{endingAuthorization}:{})}:{}),...(selectedReview?{selectedReview}:{})});
  if(prepared.manifest.audioExtent){
   if(endingAuthorization&&hash(prepared.manifest.audioExtent)!==hash(options.sourceReviewEndingExtent))fail('source_preview_tail_changed','The explicitly authorized release extent or runtime profile changed; retain the notes and reconcile this exact request.');
   const extent=prepared.manifest.audioExtent,timing=music.preparedMaterial.admission.timingIntent;
   const seconds=(timing?.durationScope==='whole_song'?extent.outputEndFrame:extent.outputEndFrame-prepared.manifest.performanceScope.startFrame)/extent.sampleRateHz;
   const limits=[timing?.maximumDurationSeconds,...(timing?.durationProvenance==='explicit_owner_seconds'?[timing.requestedDurationSeconds]:[])].filter(x=>typeof x==='number'&&Number.isFinite(x));
   if(limits.some(limit=>seconds>limit))fail('source_preview_tail_duration_limit','The sound release exceeds this part’s retained explicit duration limit. Preserve the notes and deliberately revise ending articulation or rest.');
   const {assertSourceTailPlacementEligibility}=await import('./plan-audio-step-publication.mjs');
   assertSourceTailPlacementEligibility({revision,partId,occurrenceId:input.occurrenceId,audioExtent:extent});
  }
  const admissionRecovery=reviewAuthority?record.sourceSoundPreviews?.find(p=>p.id===reviewAuthority.previewId)?.performanceAdmissionRecovery?.receipt
   :record.musicalRecoveries?.findLast(r=>r.proof?.kind==='performance_admission'&&r.proof.stepId===step.id)?.proof.receipt;
  if(admissionRecovery&&(admissionRecovery.version!=='audio-plan-performance-admission-recovery-v1'
   ||!same(admissionRecovery.revisionId,revision.id)||admissionRecovery.documentSha256!==hash(revision.document)
   ||admissionRecovery.preparedMaterialSha256!==hash(music.preparedMaterial)||admissionRecovery.attemptsSha256!==hash(music.attempts)
   ||admissionRecovery.sourceSha256!==hash(music.sources)||admissionRecovery.profileSha256!==hash(music.profile)||admissionRecovery.qualificationSha256!==hash(music.qualification)
   ||admissionRecovery.materialBindingId!==record.steps[step.id].materialResult.bindingId||admissionRecovery.materialBindingSha256!==record.steps[step.id].materialResult.bindingSha256
   ||admissionRecovery.performanceProfileId!==prepared.manifest.profileId||admissionRecovery.performanceProfileSha256!==prepared.manifest.profileSha256
   ||admissionRecovery.definitionSha256!==prepared.manifest.sourceSampleProfile?.definitionSha256
   ||admissionRecovery.performanceScopeSha256!==hash(prepared.manifest.performanceScope)||admissionRecovery.audioExtentSha256!==hash(prepared.manifest.audioExtent)
   ||admissionRecovery.endingPolicy!==endingPolicy||admissionRecovery.selectedReviewSha256!==hash(selectedReview)
   ||admissionRecovery.previewAuthoritySha256!==hash(reviewAuthority)
   ||admissionRecovery.idempotencyKey!==(reviewAuthority?`audio-plan-source-preview:${reviewAuthority.previewId}`:`audio-plan-performance:${action.id}:${step.id}`)))
   fail('audio_plan_performance_admission_changed','The saved first-performance recovery no longer matches these exact notes, source and output bounds.');
  await save('performanceRequest',{prepared,idempotencyKey:reviewAuthority?`audio-plan-source-preview:${reviewAuthority.previewId}`:`audio-plan-performance:${action.id}:${step.id}`,input});
 }
 const request=record.steps[step.id].music.performanceRequest;
 let found=await (options.findPartPerformanceByKey??findPartPerformanceByKey)(action.songId,request.idempotencyKey);
 if(found&&found.publicRequestSha256!==performanceRequestHash(action.songId,request.input))fail('audio_plan_performance_changed','The saved performance key belongs to a different request.');
 if(!found){await verifyCurrent(record);found=await (options.enqueuePartPerformance??enqueuePartPerformance)({prepared:request.prepared,idempotencyKey:request.idempotencyKey});}
 const job=found.job;(options.notifyPerformanceWorker??(()=>performanceNotifier.kick()))();
 if(['interrupted','failed'].includes(job.status)){
  const recovery=await (options.getPartPerformanceRecoveryStatus??getPartPerformanceRecoveryStatus)(action.songId,job.id);
  const admitted=record.steps[step.id].music.performanceRecovery;
  if(recovery?.pending)return pending('Reconciling the retained performance artifact from the same job.');
  if(recovery&&!recovery.processed&&(options.explicitContinue||admitted)&&(!admitted||same(admitted.attemptId,recovery.attemptId))){
   await verifyCurrent(record);
   if(!admitted)await save('performanceRecovery',{jobId:job.id,attemptId:recovery.attemptId,originalJournalSha256:recovery.journalSha256,authorization:'explicit_continue'});
   await (options.requestPartPerformanceRecovery??requestPartPerformanceRecovery)(action.songId,job.id);
   (options.notifyPerformanceWorker??(()=>performanceNotifier.kick()))();
   return pending('Reconciling the retained performance artifact from the same job.');
  }
 }
 if(job.status!=='completed'){
  const terminal=['failed','cancelled','interrupted'].includes(job.status);
  return {record,state:{status:job.status==='interrupted'?'outcome_unknown':terminal?'blocked':'running',canContinue:false,blocker:terminal?'The saved performance needs reconciliation; its audio was not regenerated.':null,error:terminal?{code:job.failureCode??'audio_plan_performance_pending'}:undefined,output:null}};
 }
 const completed=await (options.getCompletedPartPerformance??getCompletedPartPerformance)(action.songId,job.id);
 if(!completed)fail('audio_plan_performance_unconfirmed','The completed performance receipt is unavailable.');
 const manifest=request.prepared.manifest;
 if(hash(completed.manifest)!==hash(manifest))fail('audio_plan_performance_changed','The completed performance differs from the admitted schedule and source.');
 const output={childActionId:stableUuid(reviewAuthority?`audio-plan-source-preview-child:${reviewAuthority.previewId}`:`audio-plan-performance-child:${action.id}:${step.id}`),assetId:completed.audioAssetId,sha256:completed.sha256,contentUrl:`/control/v1/assets/${completed.audioAssetId}/content`,takeIds:[],sampleRateHz:completed.sampleRateHz,channels:completed.channels,decodedSampleCount:completed.sampleCount,byteCount:completed.audio.byteCount,sourceKind:'performed_audio',performanceScope:copy(manifest.performanceScope),...(manifest.audioExtent?{audioExtent:copy(manifest.audioExtent)}:{}),
  performance:{id:completed.id,planRevisionId:completed.revisionId,compositionSha256:manifest.sourceRoot.compositionSha256,...(manifest.sourceRoot.scopedMaterialSha256?{scoreSourceKind:'scoped_material',scoreSourceSha256:manifest.sourceRoot.scoreSourceSha256,scopedMaterialSha256:manifest.sourceRoot.scopedMaterialSha256}:{}),partId:completed.partId,profileId:manifest.profileId,profileSha256:manifest.profileSha256,sampleManifestSha256:manifest.sampleManifestSha256,commandsSha256:manifest.commandsSha256,artifactKey:manifest.artifactKey}};
 await save('performanceOutput',output);await progress('saved');
 return {record,state:{status:'succeeded',output}};
}

/** Read-only recovery of a committed material checkpoint. No append, authoring,
 * profile preparation or performance admission is reachable from this proof. */
export async function observeAudioPlanMusicalPublication(record,options={}){
 try{
  const stepId=record.activeStepId,music=record.steps?.[stepId]?.music,input=music?.pendingPublication;
  if(!input||music.pendingPublicationSha256!==hash(input)||input.stepId!==stepId||!same(input.action.id,record.id)||hash(input.plan)!==record.planSha256)return null;
  const result=await (options.publishAudioPlanMusicalMaterial??publishAudioPlanMusicalMaterial)(input,{...options,appendSongPlanRevision:async()=>{fail('audio_plan_music_publication_unconfirmed','The exact material publication has not committed.');}});
  const current=await (options.getSongPlan??getSongPlan)(record.songId);
  if(!result.currentMatchesCheckpoint||!same(current?.currentRevision?.id,result.publishedRevisionId)||hash(current.currentRevision.document)!==result.transition.publishedDocumentSha256)return null;
  return {recordSha256:hash(record),stepId,inputSha256:hash(input),publication:result};
 }catch{return null;}
}
export async function adoptAudioPlanMusicalPublication({action,record,store},options={}){
 const proof=await observeAudioPlanMusicalPublication(record,options);if(!proof)return record;
 return store.update(action,value=>{
  if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','Another worker adopted the musical checkpoint.');
  const priorError=value.error;
  if(priorError){const body={version:'audio-plan-musical-publication-recovery-v1',stepId:proof.stepId,inputSha256:proof.inputSha256,priorError,publication:proof.publication.publication,authorization:'committed_publication_observation'};(value.musicalPublicationRecoveries??=[]).push({...body,sha256:hash(body)});}
  value.checkpoint=copy(proof.publication);value.publications.push(copy(proof.publication.publication));value.steps[proof.stepId].materialResult=copy(proof.publication.materialResult);
  delete value.steps[proof.stepId].music.pendingPublication;delete value.steps[proof.stepId].music.pendingPublicationSha256;
  if(!priorError||['audio_plan_stale','audio_plan_checkpoint_stale','stale_plan_revision','audio_plan_music_publication_unconfirmed'].includes(priorError.code))value.error=null;
 });
}

/** Prove a completed planning response can pass the corrected additive-motif
 * contract. The normal pure material compiler is replayed only up to the next
 * unadmitted palette request, or reuses the completed added-part unit through
 * pure boundary compilation. No model, publication or performer is called. */
async function retainedLocalAuthoringRecovery(record,revision,options){
 const scopedBoundary=record.error?.code==='invalid_plan'&&/^units\[[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}\]\.ending\.eventIds\[\d+\]: must resolve to an authored event in the final occurrence\.$/.test(record.error.message??'');
 const boundary=scopedBoundary||record.error?.code==='invalid_plan'&&record.error.message==='compositionUnit.ending.eventIds: must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.';
 const metadata=motifMetadataFailure(record.error);
 const budget=['composer_request_budget_exceeded','audio_plan_music_outcome_unknown'].includes(record.error?.code);
 const motif=record.error?.code==='retained_composition_extension_invalid'&&record.error.message==='A new part cannot change its existing section’s timing, harmony, motifs or transitions.';
 const projection=record.error?.code==='retained_composition_extension_invalid'&&!motif;
 const stepId=record.activeStepId,saved=record.steps[stepId],music=saved.music,step=record.plan.steps.find(s=>s.id===stepId);
 const declared=[step.source,...step.operation.musicalContextSources].filter(s=>s.kind!=='none');
 const emptyContext=declared.length===0&&Array.isArray(music.sources?.musicalSources)&&music.sources.musicalSources.length===0;
 if(!boundary&&!motif&&!budget&&!projection&&!metadata
   ||saved.materialResult||saved.output||music.preparedMaterial||music.pendingPublication||music.performanceRequest||music.performanceOutput||saved.acceptance
   ||record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice
   ||record.sourceSoundCandidates?.some(c=>!['ready','unsupported','failed'].includes(c.status))
   ||!music.profile||music.profileSha256!==hash(music.profile)||!music.qualification||music.qualificationSha256!==hash(music.qualification)
   ||music.sourcesSha256!==hash(music.sources)||(!music.sourceContext?!emptyContext:music.sourceContextSha256!==hash(music.sourceContext)))return null;
 const attempts=Object.values(music.attempts??{}),a=attempts.find(x=>x.stage.endsWith(':planning'));
 const rejected=budget?attempts.filter(x=>x.status!=='completed'):[];
 const budgetProof=budget&&rejected.length===1&&rejected[0].status==='not_dispatched'&&!rejected[0].dispatchedAt&&!rejected[0].completion
   &&rejected[0].requestSha256===hash(rejected[0].request)&&rejected[0].failureSha256===hash(rejected[0].failure)
   ?inspectAudioPlanRequestBudgetRecovery({request:rejected[0].request,failure:rejected[0].failure}):null;
 if(budget&&!budgetProof||!attempts.length||attempts.some(x=>x.requestSha256!==hash(x.request)||x.status==='completed'&&x.completionSha256!==hash(x.completion)))return null;
 let occurrenceId=null,additions=null,projected=null;
 if(metadata){
  const units=attempts.filter(x=>x.stage.includes(':unit:')),unit=units.length===1?units[0]:null;
  if(![2,3].includes(attempts.length)||!unit||attempts.filter(x=>x.stage.endsWith(':palette')).length!==1
    ||attempts.filter(x=>x.stage.endsWith(':planning')).length!==attempts.length-2
    ||attempts.some(x=>x.status!=='completed'||x.requestSha256!==hash(x.request)||x.completionSha256!==hash(x.completion))
    ||unit.request.input.musicalContext?.documentSha256!==hash(revision.document)
    ||!same(unit.request.input.musicalContext?.revisionId,revision.id)
    ||a&&(hash(a.request.input.currentPlan??null)!==hash(revision.document.musicalPlan??null)
      ||a.request.input.musicalContext?.documentSha256!==hash(revision.document)||!same(a.request.input.musicalContext?.revisionId,revision.id)))return null;
  occurrenceId=unit.request.input.occurrenceId;
  if(typeof occurrenceId!=='string'||!occurrenceId)return null;
 }else if(!budget){
 if(!a||((motif||projection)?attempts.length!==1:attempts.length!==3||attempts.filter(x=>x.stage.endsWith(':palette')).length!==1||attempts.filter(x=>x.stage.includes(':unit:')).length!==1)
   ||attempts.some(x=>x.status!=='completed'||x.requestSha256!==hash(x.request)||x.completionSha256!==hash(x.completion))
   ||a.requestSha256!==hash(a.request)||a.completionSha256!==hash(a.completion)
   ||!(projection?['append_occurrence','add_occurrence_parts']:['add_occurrence_parts']).includes(a.request.input.authoringScope?.kind)
   ||hash(a.request.input.currentPlan)!==hash(revision.document.musicalPlan)
   ||a.request.input.musicalContext?.documentSha256!==hash(revision.document)
   ||!same(a.request.input.musicalContext?.revisionId,revision.id))return null;
 const before=a.request.input.currentPlan,after=a.completion.value?.musicalPlan;
 occurrenceId=a.request.input.authoringScope.occurrenceIds[0];
 if(projection){
  projected=compileExtensionPlanningProposal({sourceDocument:revision.document,scope:a.request.input.authoringScope,plannerResponse:a.completion.value,contractVersion:extensionPlanningVersion(a.request)});
  if(!projected.audit)return null;
  occurrenceId=a.request.input.authoringScope.kind==='append_occurrence'?projected.musicalPlan.occurrences.at(-1).id:occurrenceId;
 }else{
  const old=before.occurrences.find(x=>x.id===occurrenceId),next=after?.occurrences?.find(x=>x.id===occurrenceId);
  additions=next?.recurringIdeaIds?.slice(old?.recurringIdeaIds?.length??0);
  if(!old||!next||motif&&!additions?.length)return null;
 }
 }
 const references=await(options.references??listMusicReferences)(record.songId),workbench=await(options.listAudioWorkbench??listAudioWorkbench)(record.songId);
 const audioContext=buildConversationSourceContext({songId:record.songId,document:revision.document,workbench,references});
 const selected=saved.sourceReviewSelection,selectedBinding=selected?(revision.document.planAudio?.materialBindings??[]).find(x=>same(x.id,selected.bindingId)):null;
 const catalog=await(options.loadPerformanceCatalog??loadPerformanceCatalog)();
 const loaded=await readSourceSampleDefinition({songId:record.songId,profileId:music.profile.profileId,definitionSha256:music.profile.definitionSha256,ownerKeySha256:music.profile.definition.ownerKeySha256,signal:options.signal});
 if(loaded.definition.source.sha256!==music.sources.soundSource.sha256||!same(loaded.definition.source.assetId,music.sources.soundSource.assetId)
   ||hash(loaded.definition.constraints)!==hash(music.profile.constraints)||hash(loaded.definition.review?.authority??null)!==hash(music.reviewPreviewAuthority??selectedBinding?.reviewPreview?.authority??null))return null;
 const {inspectSourceSoundQualificationRecovery}=await import('./source-sample-qualification.mjs');
 const qualification=await inspectSourceSoundQualificationRecovery({songId:record.songId,profileId:music.profile.profileId,definitionSha256:music.profile.definitionSha256,ownerKeySha256:music.profile.definition.ownerKeySha256,catalog,
   renderSampleRateHz:revision.document.performance?.sampleRateHz??revision.document.arrangement?.renderSampleRateHz??48000,qualificationAssetId:music.qualification.assetId,qualificationSha256:music.qualification.sha256,signal:options.signal});
 if(qualification?.kind!=='receipt'||qualification.qualificationSha256!==music.qualification.sha256)return null;
 const stop={},requests=[];let palette=null,prepared=null,metadataRequest=null;
 try{prepared=await prepareAudioPlanMusicalMaterial({action:record.action,admission:record.immutable.admission,revision,stepId,references,audioContext,retainedStageRequest:stage=>copy(music.attempts?.[stage]?.request??null),
   musicalSources:music.sources.musicalSources,predecessorListening:music.predecessorListening?.receipt??null,canonicalPerformances:music.sourceContext?.canonicalPerformances??[],sourceTiming:music.sourceContext?.sourceTiming??null,
   performerConstraints:music.profile.constraints,deferPreparedBodyFailure:!music.reviewPreviewAuthority&&!selectedBinding&&music.renderPreparationPolicy?.policy==='source-render-preparation-v1',...(music.reviewPreviewAuthority?{reviewPreviewAuthority:music.reviewPreviewAuthority}:{}),
   ...(selectedBinding?.output?.audioExtent?.endingPolicy==='preserve_source_release_v1'?{preserveSourceRelease:true}:{}),
   runStage:async({stage,request})=>{if(requests.includes(stage))throw Error('duplicate_stage');requests.push(stage);if(metadata){const retained=attempts.find(x=>x.stage===stage);if(retained){if(hash({...request,outputBudgetProfile:retained.request.outputBudgetProfile})!==retained.requestSha256)throw Error('retained_request_changed');return copy(retained);}const unit=attempts.find(x=>x.stage.includes(':unit:'));if(requests.length!==attempts.length+1||stage!==motifStage(unit)||request.input?.repairKind!=='motif_receipts_v1')throw Error('unexpected_stage');metadataRequest={stage,requestSha256:hash(request),originalUnitsSha256:request.input.originalUnitsSha256,planDocumentSha256:request.input.planDocumentSha256};throw stop;}if(budget){const retained=attempts.find(x=>x.stage===stage);if(!retained||hash(request)!==retained.requestSha256)throw Error('retained_request_changed');if(retained===rejected[0])throw stop;if(retained.status!=='completed')throw Error('unexpected_stage');return copy(retained);}if(boundary){const retained=attempts.find(x=>x.stage===stage);if(!retained||hash({...request,outputBudgetProfile:retained.request.outputBudgetProfile})!==retained.requestSha256)throw Error('retained_request_changed');return copy(retained);}if(requests.length===1&&stage===a.stage){if(hash({...request,outputBudgetProfile:a.request.outputBudgetProfile})!==a.requestSha256)throw Error('retained_request_changed');return copy(a);}if(requests.length===2&&stage.endsWith(':palette')){palette={stage,requestSha256:hash(request)};throw stop;}throw Error('unexpected_stage');}});
 }catch(error){if(error!==stop)return null;}
 if(metadata){
  if(prepared||!metadataRequest||requests.length!==attempts.length+1||!['originalUnitsSha256','planDocumentSha256'].every(k=>/^[a-f0-9]{64}$/.test(metadataRequest[k]??'')))return null;
  const unit=attempts.find(x=>x.stage.includes(':unit:'));
  return {version:motifMetadataVersion,stepId,occurrenceId,planSha256:record.planSha256,revisionId:revision.id,documentSha256:hash(revision.document),
   sourceSha256:hash(music.sources),profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,reviewPreviewAuthoritySha256:hash(music.reviewPreviewAuthority??null),
   attempts:attempts.map(x=>({stage:x.stage,attemptId:x.attemptId,requestSha256:x.requestSha256,completionSha256:x.completionSha256,attemptSha256:hash(x)})),
   rawUnitSha256:hash(unit.completion.value),nextUnadmittedStage:metadataRequest,priorFailureSha256:hash(record.error),
   metadataOnly:true,newProviderRequestCount:1,requiresExplicitContinue:true,completedAuthoringRedispatchAllowed:false};
 }
 if(budget){if(prepared||requests.at(-1)!==rejected[0].stage||requests.length!==attempts.length)return null;return {version:'audio-plan-request-budget-recovery-v1',stepId,revisionId:revision.id,documentSha256:hash(revision.document),sourceSha256:hash(music.sources),profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,stage:rejected[0].stage,priorAttemptSha256:hash(rejected[0]),requestSha256:rejected[0].requestSha256,budgetProof:copy(budgetProof),budgetProofSha256:hash(budgetProof),completedAttempts:attempts.filter(x=>x.status==='completed').map(x=>({stage:x.stage,attemptId:x.attemptId,requestSha256:x.requestSha256,completionSha256:x.completionSha256})),priorFailureSha256:hash(record.error),completedAuthoringRedispatchAllowed:false};}
 if(boundary){
  if(!prepared||requests.length!==attempts.length)return null;
  // The corrected compiler must retain an actual changed boundary-reference audit.
  const audits=prepared.authoringReceipts.filter(x=>x.stage.includes(':unit:')&&x.boundaryCompilation),audit=audits.length===1?audits[0].boundaryCompilation:null;
  const unitAttempt=attempts.find(x=>x.stage.includes(':unit:'));
  if(!audit||audit.version!==(scopedBoundary?'authored-composition-boundary-compilation-v2':'authored-composition-boundary-compilation-v1')||audit.occurrenceId!==occurrenceId
    ||audit.rawUnitSha256!==hash(unitAttempt.completion.value)||audit.extensionProofSha256!==hash(prepared.material.sourceBinding.extensionProof)
    ||audit.audit?.schemaVersion!==1||!scopedBoundary&&audit.audit.originalUnitsSha256===audit.audit.compiledUnitsSha256
    ||!audit.audit.units?.length||audit.audit.units.some(x=>x.originalPayloadSha256!==x.compiledPayloadSha256))return null;
  if(scopedBoundary){const a=audit.scopeResolution;if(!a||a.version!=='added-part-ending-reference-resolution-v1'||a.occurrenceId!==occurrenceId||a.extensionProofSha256!==audit.extensionProofSha256||a.originalUnitSha256!==audit.normalizedUnitSha256||!a.inheritedEventIds?.length||a.originalPayloadSha256!==a.resolvedPayloadSha256||!prepared.material.sourceBinding.extensionProof.inheritedUnitHashes.some(x=>x.occurrenceId===occurrenceId&&x.sha256===a.retainedUnitSha256))return null;}
  return {version:scopedBoundary?'audio-plan-added-part-scope-boundary-recovery-v1':'audio-plan-added-part-boundary-recovery-v1',stepId,occurrenceId,revisionId:revision.id,documentSha256:hash(revision.document),
    sourceSha256:hash(music.sources),profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,
    attempts:attempts.map(x=>({stage:x.stage,attemptId:x.attemptId,requestSha256:x.requestSha256,completionSha256:x.completionSha256})),
    preparedMaterialSha256:hash(prepared),boundaryCompilationSha256:hash(audit),priorFailureSha256:hash(record.error),authoringRedispatchAllowed:false};
 }
 if(!palette)return null;
 if(projection){
  const compiled=extensionPlanningReceipt({sourceDocument:revision.document,scope:a.request.input.authoringScope,plannerResponse:a.completion.value,musicalPlan:projected.musicalPlan,audit:projected.audit});
  return {version:'audio-plan-scoped-planning-recovery-v1',stepId,occurrenceId,revisionId:revision.id,documentSha256:hash(revision.document),
   sourceSha256:hash(music.sources),profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,
   attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256,projection:compiled,nextUnadmittedStage:palette,
   priorFailureSha256:hash(record.error),planningRedispatchAllowed:false};
 }
 return {version:'audio-plan-additive-motif-planning-recovery-v1',stepId,occurrenceId,addedMotifIds:additions,
   revisionId:revision.id,documentSha256:hash(revision.document),sourceSha256:hash(music.sources),profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,
   attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256,rawPlanSha256:hash(a.completion.value.musicalPlan),nextUnadmittedStage:palette,
   priorFailureSha256:hash(record.error),planningRedispatchAllowed:false};
}

/** A corrected local overlap check can admit the first performance of already
 * published notes. This observer reads immutable receipts and lowers no new
 * authoring, publishes nothing, materializes no runtime and enqueues no job. */
export async function retainedPerformanceAdmissionRecovery(record,revision,options={}){
 const stepId=record.activeStepId,saved=record.steps?.[stepId],music=saved?.music,mr=saved?.materialResult;
 if(record.error?.code!=='audio_plan_checkpoint_invalid'||record.error.message!=='This part already has an overlapping recording. Only proven release tails between unchanged, disjoint written occurrences may overlap.'
  ||!mr||!music?.preparedMaterial||music.preparedMaterialSha256!==hash(music.preparedMaterial)
  ||saved.output||saved.acceptance||saved.selection||music.performanceRequest||music.performanceOutput||music.pendingPublication
  ||record.pendingKeep||record.pendingPublication||record.pendingSoundSelection||record.pendingSourceReviewChoice
  ||record.sourceSoundCandidates?.some(c=>!['ready','unsupported','failed'].includes(c.status))
  ||!music.profile||music.profileSha256!==hash(music.profile)||!music.qualification||music.qualificationSha256!==hash(music.qualification)
  ||!music.sources||music.sourcesSha256!==hash(music.sources)||music.sourceContext&&music.sourceContextSha256!==hash(music.sourceContext)
  ||!same(record.checkpoint?.publishedRevisionId,revision.id)||record.checkpoint.currentMatchesCheckpoint!==true
  ||record.checkpoint.publication?.status!=='saved'||record.checkpoint.publication.purpose!=='audio_plan_musical_material'
  ||!same(record.checkpoint.publication.planRevisionId,revision.id)||record.checkpoint.publication.documentHash!==hash(revision.document)
  ||record.checkpoint.transition?.stepId!==stepId||record.checkpoint.transition.publishedDocumentSha256!==hash(revision.document))return null;
 const attempts=Object.values(music.attempts??{});
 if(attempts.some(a=>a.status!=='completed'||a.requestSha256!==hash(a.request)||!a.completion||a.completionSha256!==hash(a.completion)))return null;
 const document=revision.document,state=document.audioPlan?.stepStates?.find(s=>s.stepId===stepId);
 const binding=document.planAudio?.materialBindings?.find(b=>same(b.id,mr.bindingId));
 if(!state||state.output||state.acceptance||state.selection||hash(state.materialResult)!==hash(mr)
  ||!binding||binding.output||binding.placement||binding.bindingSha256!==mr.bindingSha256
  ||hash(binding.material)!==hash(music.preparedMaterial.binding)||!same(binding.material.planId,record.id)||binding.material.stepId!==stepId
  ||binding.material.partIds?.length!==1||binding.material.partIds[0]!==mr.partId
  ||binding.material.occurrenceIds?.length!==1||hash(binding.material.occurrenceIds)!==hash(mr.occurrenceIds)
  ||binding.material.compositionSha256!==mr.compositionSha256||binding.material.materialSha256!==mr.materialSha256
  ||binding.performance?.binding?.profileId!==mr.profileId||binding.performance.binding.profileSha256!==mr.profileSha256
  ||!music.reviewPreviewAuthority&&binding.sourceProfile?.definitionSha256!==music.profile.definitionSha256)return null;
 const {validatePlanAudioMaterialBinding}=await import('./plan-audition-state.mjs');validatePlanAudioMaterialBinding(binding);
 const preview=music.reviewPreviewAuthority?record.sourceSoundPreviews?.at(-1):null;
 const selectedReview=saved.sourceReviewSelection?{bindingId:saved.sourceReviewSelection.bindingId,selectionSha256:saved.sourceReviewSelection.selectionSha256,stepId}:null;
 if(Boolean(preview)===Boolean(selectedReview)||hash(state.sourceReviewSelection??null)!==hash(saved.sourceReviewSelection??null))return null;
 const endingPolicy='preserve_source_release_v1';
 const performanceProfileId=preview?.endingAdmission?.audioExtent?.profileId??mr.profileId;
 const performanceProfileSha256=preview?.endingAdmission?.audioExtent?.profileSha256??mr.profileSha256;
 if(performanceProfileId!==music.profile.profileId)return null;
 if(preview){
  const {validateSourcePerformanceEndingAuthorization}=await import('./performance-audio-extent.mjs');
  const grant=validateSourcePerformanceEndingAuthorization(preview.endingAuthorization);
  if(preview.authority.stepId!==stepId||hash(preview.authority)!==hash(music.reviewPreviewAuthority)||preview.output
   ||!['blocked','outcome_unknown'].includes(preview.status)||hash(preview.failure)!==hash(record.error)
   ||preview.musicSha256!==hash(music)||hash(preview.music)!==hash(music)
   ||!same(grant.actionId,record.id)||grant.stepId!==stepId||!same(grant.previewId,preview.id)
   ||!same(grant.baseRevisionId,revision.id)||grant.sourceDocumentSha256!==hash(document)
   ||!same(grant.materialBindingId,binding.id)||grant.materialBindingSha256!==binding.bindingSha256
   ||grant.profileId!==performanceProfileId||grant.definitionSha256!==music.profile.definitionSha256
   ||grant.sourceSha256!==preview.authority.sourceSha256)return null;
 }
 const loaded=await (options.readSourceSampleDefinition??readSourceSampleDefinition)({songId:record.songId,profileId:performanceProfileId,
  definitionSha256:music.profile.definitionSha256,ownerKeySha256:sha256Hex(record.immutable.executionIdentity.subject),signal:options.signal});
 const definition=loaded.definition;
 if(hash(definition.source)!==hash(music.sources.soundSource)||!preview&&hash(definition.source)!==hash(binding.sourceProfile.source)
  ||hash(definition.constraints)!==hash(music.profile.constraints))return null;
 const {verifySourceSampleReviewAccess}=await import('./performance-source-profile-runtime.mjs');
 await verifySourceSampleReviewAccess({songId:record.songId,definition,reviewAuthority:preview?.authority??null,selectedReview,endingPolicy,signal:options.signal},
  {getSongPlan:async()=>({currentRevision:revision})});
 const source=songPerformanceSource({songId:record.songId,revision,partId:mr.partId,occurrenceId:mr.occurrenceIds[0],materialId:binding.material.partialMaterialId});
 let part=source.parts.find(p=>p.partId===mr.partId);
 if(binding.material.sourceTiming){
  const timing=binding.material.sourceTiming,{bindSourceTimedPerformance}=await import('./source-timed-performance.mjs');
  part=(await bindSourceTimedPerformance({songId:record.songId,revision,source,part,input:{referenceId:timing.referenceId,contentHash:timing.contentHash,mapSha256:timing.mapSha256,occurrenceId:mr.occurrenceIds[0]},
   repository:{getSong,getSongPlan,listMusicReferences,listAudioWorkbench,...options.performanceRepository}})).part;
 }
 const {derivePerformanceAudioExtent}=await import('./performance-audio-extent.mjs');
 const audioExtent=derivePerformanceAudioExtent({endingPolicy,sourceRoot:source.root,performanceScope:source.performanceScope,part,
  profile:{id:performanceProfileId,profileSha256:performanceProfileSha256,sourceSampleDefinition:definition,sourceSampleDefinitionSha256:definition.definitionSha256}});
 if(preview&&hash(audioExtent)!==hash(preview.endingAdmission?.audioExtent))return null;
 const timing=music.preparedMaterial.admission.timingIntent,seconds=(timing?.durationScope==='whole_song'?audioExtent.outputEndFrame:audioExtent.outputEndFrame-source.performanceScope.startFrame)/audioExtent.sampleRateHz;
 const limits=[timing?.maximumDurationSeconds,...(timing?.durationProvenance==='explicit_owner_seconds'?[timing.requestedDurationSeconds]:[])].filter(n=>typeof n==='number'&&Number.isFinite(n));
 if(limits.some(limit=>seconds>limit))return null;
 const {admitSourceSampleEvents}=await import('./source-sample-profile.mjs');admitSourceSampleEvents({definition,part,outputEndFrame:audioExtent.outputEndFrame,endingPolicy,audioExtent});
 const {assertSourceTailPlacementEligibility}=await import('./plan-audio-step-publication.mjs');
 const placement=assertSourceTailPlacementEligibility({revision,songId:record.songId,partId:mr.partId,occurrenceId:mr.occurrenceIds[0],audioExtent});
 const idempotencyKey=preview?`audio-plan-source-preview:${preview.id}`:`audio-plan-performance:${record.id}:${stepId}`;
 if(await (options.findPartPerformanceByKey??findPartPerformanceByKey)(record.songId,idempotencyKey))return null;
 return {version:'audio-plan-performance-admission-recovery-v1',stepId,revisionId:revision.id,documentSha256:hash(document),
  materialBindingId:binding.id,materialBindingSha256:binding.bindingSha256,preparedMaterialSha256:music.preparedMaterialSha256,
  sourceSha256:music.sourcesSha256,profileSha256:music.profileSha256,qualificationSha256:music.qualificationSha256,
  performanceProfileId,performanceProfileSha256,definitionSha256:definition.definitionSha256,
  performanceScopeSha256:hash(source.performanceScope),audioExtentSha256:hash(audioExtent),placementSha256:hash(placement),
  selectedReviewSha256:hash(selectedReview),previewAuthoritySha256:hash(preview?.authority??null),endingPolicy,idempotencyKey,
  attemptsSha256:hash(music.attempts),priorFailureSha256:hash(record.error),requiresExplicitContinue:true,
  completedAuthoringRedispatchAllowed:false,materialRepublishAllowed:false,newComposerRequestCount:0,newPerformanceRequestCount:1};
}

export async function observeAudioPlanComposedRecovery(record,{verifyCurrent,...options}={}){
 try{
  const stepId=record.activeStepId,step=record.plan?.steps.find(item=>item.id===stepId),saved=record.steps?.[stepId],music=saved?.music;
  if(!record.error||step?.operation.kind!=='perform_composed_part'||!music||saved.output||record.pendingKeep)return null;
  const recoveryRevision=verifyCurrent?await verifyCurrent(record):null;
  const finish=(kind,receipt)=>({kind,stepId,recordSha256:hash(record),receipt:copy(receipt),receiptSha256:hash(receipt),providerDispatchAllowed:false});
  if(recoveryRevision){const receipt=await observePredecessorListeningRecovery(record,recoveryRevision,options);if(receipt)return finish(receipt.firstDispatchOnContinue?'predecessor_preparation':'predecessor_listening',receipt);}
  if(recoveryRevision){const receipt=await retainedPerformanceAdmissionRecovery(record,recoveryRevision,options);if(receipt)return finish('performance_admission',receipt);}
  if(recoveryRevision){const receipt=await retainedLocalAuthoringRecovery(record,recoveryRevision,options);if(receipt)return finish('retained_authoring',receipt);}
  const retainedProfile=record.error.sourceSampleRecovery?.sourceProfileAssetId??(music.profilePreparation?.stage==='profile_saved'?music.profilePreparation.sourceProfileAssetId:null);
  if(!music.profile&&retainedProfile&&record.error.code!=='source_sample_selection_unsupported'){
   const profileId=`source.sample.${retainedProfile.toLowerCase()}`,ownerKeySha256=sha256Hex(record.immutable.executionIdentity?.subject??'');
   const loaded=await readSourceSampleDefinition({songId:record.songId,profileId,ownerKeySha256}),definition=loaded.definition,source=music.sources?.soundSource;
   const {validateSourceSampleMapping}=await import('./source-sample-profile.mjs');
   if(source&&matchesProfilePolicy(music,definition)&&same(definition.source.assetId,source.assetId)&&definition.source.sha256===source.sha256&&(definition.source.regionId??null)===(source.regionId??null)&&['startSample','endSample','sampleRateHz'].every(key=>definition.source[key]===source[key])&&hash(definition.mapping)===hash(validateSourceSampleMapping(step.operation.sampleIntent)))return finish('source_profile',{profileId,definitionSha256:definition.definitionSha256,sourceProfileAssetId:loaded.sourceProfileAssetId,ownerKeySha256,sourceSha256:hash(source),mappingSha256:hash(definition.mapping)});
  }
  if(music.profile&&!music.qualification){
   const {inspectSourceSoundQualificationRecovery}=await import('./source-sample-qualification.mjs'),profile=music.profile,qState=music.qualificationPreparation;
   const catalog=await (options.loadPerformanceCatalog??loadPerformanceCatalog)(),document=record.checkpoint.plan.currentRevision.document;
   const proof=await inspectSourceSoundQualificationRecovery({...(music.reviewPreviewAuthority?{reviewAuthority:music.reviewPreviewAuthority}:{}),...(saved.sourceReviewSelection?{selectedReview:{bindingId:saved.sourceReviewSelection.bindingId,selectionSha256:saved.sourceReviewSelection.selectionSha256,stepId}}:{}),songId:record.songId,profileId:profile.profileId,definitionSha256:profile.definitionSha256,ownerKeySha256:profile.definition.ownerKeySha256,catalog,renderSampleRateHz:document.performance?.sampleRateHz??document.arrangement?.renderSampleRateHz??48000,...(qState?.stage==='source_audition_receipt_saved'?{qualificationAssetId:qState.qualificationAssetId,qualificationSha256:qState.sha256}:{})});
   if(proof&&(proof.kind==='receipt'||proof.kind==='stopped_no_output'&&(!music.qualificationRetry||music.qualificationRetry.terminalSha256===proof.terminalSha256)))return finish('source_qualification',proof);
  }
  if(music.performanceRequest){
   const req=music.performanceRequest,found=await (options.findPartPerformanceByKey??findPartPerformanceByKey)(record.songId,req.idempotencyKey);
   if(found&&found.publicRequestSha256===performanceRequestHash(record.songId,req.input)&&same(found.job.songId,record.songId)&&same(found.job.revisionId,req.prepared.manifest.sourceRoot.revisionId)&&found.job.partId===req.prepared.manifest.partId&&found.job.artifactKey===req.prepared.manifest.artifactKey&&same(found.job.id,stableUuid(`part-performance:${record.songId.toLowerCase()}:${req.idempotencyKey}`))&&['completed','interrupted','failed'].includes(found.job.status)){
    const recovery=found.job.status==='completed'?null:await (options.getPartPerformanceRecoveryStatus??getPartPerformanceRecoveryStatus)(record.songId,found.job.id);
    if(found.job.status==='completed'||recovery&&!recovery.processed)return finish('performance_receipt',{jobId:found.job.id,status:found.job.status,requestSha256:hash(req),publicRequestSha256:found.publicRequestSha256,recovery});
   }
  }
  if(record.error.code==='audio_plan_music_outcome_unknown'&&Object.keys(music.attempts).length&&Object.values(music.attempts).every(a=>a.status==='completed'))return finish('retained_authoring',{attempts:Object.values(music.attempts).map(a=>({attemptId:a.attemptId,requestSha256:a.requestSha256,completionSha256:a.completionSha256}))});
  if(/^source_music_(outcome_unknown|recovery_required|failed|cancelled)$/.test(record.error.code)){
   const {createAudioTranscriptionAttempts}=await import('./audio-transcription-attempts.mjs'),attempts=options.transcriptionAttempts??createAudioTranscriptionAttempts();
   for(const [sourceKey,wrapper] of Object.entries(music.sourcePreparations??{})){
    const p=wrapper.sourcePreparation,source=music.sources.musicalSources.find(s=>hash(s)===sourceKey),binding=wrapper.binding;
    if(!source||!p?.requestId||!p.referenceId||!p.source||wrapper.bindingSha256!==hash(binding)||!same(binding.planId,record.id)||binding.stepId!==stepId||binding.authoritySha256!==record.immutable.admission.authority.authoritySha256||!same(binding.actionId,stableUuid(`audio-plan-music-source:${record.id}:${stepId}:${sourceKey}`))||binding.source.sha256!==source.sha256||!same(binding.source.assetId,source.assetId)||['startSample','endSample','sampleRateHz'].some(k=>binding.source[k]!==source[k]))continue;
    if(!same(p.source.assetId,binding.source.assetId)||p.source.sha256!==binding.source.sha256||['startSample','endSample','sampleRateHz'].some(k=>p.source[k]!==binding.source[k]))continue;
    const preparationId=stableUuid(`conversation-source-preparation:v1:${record.songId.toLowerCase()}:${binding.actionId.toLowerCase()}`);
    if(!same(p.preparationId,preparationId)||!same(p.actionId,binding.actionId)||!same(p.baseRevisionId,binding.baseRevisionId)||!same(p.requestId,stableUuid(`conversation-source-transcription:v1:${preparationId}:${hash(p.source)}`)))continue;
    const attempt=await attempts.read({songId:record.songId,requestId:p.requestId,observeExecution:false}),i=attempt?.identity;
    if(!i||!same(i.songId,record.songId)||!same(i.requestId,p.requestId)||!same(i.refId,p.referenceId)||!same(i.baseRevisionId,binding.baseRevisionId)||i.sourceSha256!==p.source.sha256||i.referenceSha256!==p.referenceContentHash||['startSample','endSample','sampleRateHz'].some(k=>{const v=i.selection?.[k];return !(typeof v==='number'&&Number.isSafeInteger(v)&&v>=0||typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)&&Number.isSafeInteger(Number(v)))||Number(v)!==p.source[k];}))continue;
    if(['completed','response_available','failed','cancelled'].includes(attempt.status))return finish('source_attempt',{requestId:p.requestId,identitySha256:hash(i),status:attempt.status,slotReconciled:attempt.slotReconciled===true});
   }
  }
  return null;
 }catch{return null;}
}

export async function observeAudioPlanMusicalSourceTransition(record,options={}){
 try{
  const stepId=record.activeStepId,music=record.steps?.[stepId]?.music;
  if(record.plan?.steps.find(s=>s.id===stepId)?.operation.kind!=='perform_composed_part'||!music?.sourcePreparations||!record.checkpoint)return null;
  const current=await (options.getSongPlan??getSongPlan)(record.songId);
  if(same(current?.currentRevision?.id,record.checkpoint.plan.currentRevision.id))return null;
  const {adoptAudioPlanMusicalSourceTransition}=await import('./plan-audio-step-publication.mjs');
  for(const [key,state]of Object.entries(music.sourcePreparations)){
   const source=music.sources.musicalSources.find(s=>hash(s)===key);if(!source)continue;
   const t=state.revisionTransitions?.find(t=>same(t.beforeRevisionId,record.checkpoint.transition.publishedRevisionId)&&same(t.afterRevisionId,current.currentRevision.id));
   const purposes=t?[t.purpose]:[...(state.timingAttachment?['source_timing_attachment']:[]),...(state.sourcePreparation?['source_transcription_attachment']:[])];
   for(const purpose of purposes){
    try{
     const transition=await (options.adoptAudioPlanMusicalSourceTransition??adoptAudioPlanMusicalSourceTransition)({action:record.action,admission:record.immutable.admission,previousTransition:record.checkpoint.transition,expectedRevision:current.currentRevision,stepId,source,preparationActionId:state.binding.actionId,preparation:state,purpose},options);
     return {recordSha256:hash(record),stepId,sourceKey:key,stateSha256:hash(state),transition,plan:current,publishedRevisionId:current.currentRevision.id};
    }catch{}
   }
  }
 }catch{}
 return null;
}
export async function adoptAudioPlanMusicalSource({action,record,store},options={}){
 const proof=await observeAudioPlanMusicalSourceTransition(record,options);if(!proof)return record;
 return store.update(action,value=>{
  if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','The exact source checkpoint advanced concurrently.');
  const body={version:'audio-plan-musical-source-adoption-v1',stepId:proof.stepId,sourceKey:proof.sourceKey,stateSha256:proof.stateSha256,transition:proof.transition,priorError:value.error??null};
  (value.musicalSourceAdoptions??=[]).push({...body,sha256:hash(body)});
  value.checkpoint={...value.checkpoint,plan:copy(proof.plan),publishedRevisionId:proof.publishedRevisionId,transition:copy(proof.transition),currentMatchesCheckpoint:true};
  if(['audio_plan_stale','stale_plan_revision','audio_plan_music_source_transition_pending'].includes(value.error?.code)||proof.transition.sourceTransition?.purpose==='source_timing_attachment'&&value.error?.code==='source_music_timing_attachment_unconfirmed'||proof.transition.sourceTransition?.purpose==='source_transcription_attachment'&&value.error?.code==='source_music_attachment_unconfirmed')value.error=null;
 });
}
