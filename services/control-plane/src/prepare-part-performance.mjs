import {bindSourceTimedPerformance} from './source-timed-performance.mjs';
import {HttpError,requireUuid,stableJson,sha256Hex} from './domain.mjs';
import {songPerformanceSource,partPerformanceArtifactKey,partPerformanceCacheKey} from './song-performance-source.mjs';
import {admitPartPerformance,admitPerformanceLanes} from './song-performance.mjs';
import {compilePartPerformanceCommands} from './part-performance-commands.mjs';
import {resolveSourceSamplePerformanceProfile,isSourceSampleProfile} from './performance-source-profile-runtime.mjs';
import {validateSourcePreviewPerformanceRequest} from './performance-request.mjs';
import {admitSourceSampleEvents,validateSourceSampleReviewAuthority} from './source-sample-profile.mjs';
import {EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING,derivePerformanceAudioExtent,validatePerformanceAudioExtent,validatePreparedPerformanceAudioExtent,validateSourcePerformanceEndingAuthorization} from './performance-audio-extent.mjs';
import {readFile} from 'node:fs/promises';

/** Build worker inputs from the saved Song and server-owned registry only.
 * Does not dispatch, publish, mutate the Song, or accept client-authored audio commands. */
export async function preparePartPerformance({songId,input,repository,profiles=[],catalog,signal,reviewProfile=null,selectedReview=null,endingAuthorization=null}){
 songId=requireUuid(songId,'songId');
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['revisionId','partId','materialId','occurrenceId','endingPolicy','sourceTiming','sourcePreview'].includes(k)))throw new HttpError(400,'invalid_performance_request','Choose a saved revision and part; raw render commands are not accepted.');
 const expected=requireUuid(input.revisionId,'revisionId');
 const preview=input.sourcePreview===undefined?null:validateSourcePreviewPerformanceRequest(input.sourcePreview);
 if(Boolean(preview)!==Boolean(reviewProfile)||reviewProfile&&selectedReview)throw new HttpError(409,'source_preview_authority_required','A source preview requires its explicit server-owned authority; a public profile override is not accepted.');
 const reviewAuthority=reviewProfile?validateSourceSampleReviewAuthority(reviewProfile.reviewAuthority):null;
 if(typeof input.partId!=='string'||!input.partId)throw new HttpError(400,'invalid_performance_request','A composition part is required.');
 const preserveRelease=input.endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING;
 if(![EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING].includes(input.endingPolicy))throw new HttpError(409,'performance_ending_unsupported','Choose an explicit supported output ending.');
 if(preserveRelease&&(!input.occurrenceId||!preview&&!selectedReview)||!preserveRelease&&endingAuthorization||selectedReview&&endingAuthorization)
  throw new HttpError(409,'performance_ending_authority_required','Preserving a source release requires its explicit server-owned preview authorization or exact chosen-source grant.');
 const endingGrant=endingAuthorization?validateSourcePerformanceEndingAuthorization(endingAuthorization):null;
 if(preview&&(preserveRelease?(!endingGrant||preview.endingAuthorizationSha256!==endingGrant.authoritySha256):preview.endingAuthorizationSha256!==undefined))
  throw new HttpError(409,'performance_ending_authority_required','The preview ending differs from its exact explicit authorization.');
 if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
 const plan=await repository.getSongPlan(songId);
 if(!plan?.currentRevision)throw new HttpError(409,'song_plan_not_created','Create the Song Plan before rendering a part.');
 if(plan.currentRevision.id.toLowerCase()!==expected)throw new HttpError(409,'stale_plan_revision','The saved Song revision has changed.');
 if(selectedReview){
  const document=plan.currentRevision.document,state=document.audioPlan?.stepStates?.find(item=>item.stepId===selectedReview.stepId);
  const material=document.planAudio?.materialBindings?.find(item=>item.id===state?.materialResult?.bindingId);
  if(preserveRelease){
   const chosen=document.planAudio?.materialBindings?.find(item=>item.id.toLowerCase()===selectedReview.bindingId?.toLowerCase());
   if(!chosen?.reviewSelection||chosen.reviewSelection.selectionSha256!==selectedReview.selectionSha256||!chosen.reviewSelection.scopeStepIds?.includes(selectedReview.stepId)
     ||chosen.output?.audioExtent?.endingPolicy!==PRESERVE_SOURCE_RELEASE_ENDING)throw new HttpError(409,'performance_ending_authority_required','The current selected-source grant does not include preserving this source release.');
   validatePerformanceAudioExtent({audioExtent:chosen.output.audioExtent,endingPolicy:PRESERVE_SOURCE_RELEASE_ENDING,
    sourceRoot:{songEndFrame:chosen.output.performanceScope?.endFrame,performanceScope:chosen.output.performanceScope},performanceScope:chosen.output.performanceScope,
    profileId:chosen.performance?.binding?.profileId,profileSha256:chosen.performance?.binding?.profileSha256,definitionSha256:chosen.sourceProfile?.definitionSha256,sampleCount:chosen.output.decodedSampleCount});
  }
  if(!material||!material.material?.partIds?.includes(input.partId)||!material.material.occurrenceIds?.includes(input.occurrenceId)
    ||(material.material.partialMaterialId??null)!==(input.materialId??null))throw new HttpError(409,'source_review_choice_scope_changed','The chosen source grant applies only to its exact saved part and occurrence.');
 }
 let reviewMaterial=null;
 if(preview){
  const document=plan.currentRevision.document,state=document.audioPlan?.stepStates?.find(item=>item.stepId===reviewAuthority.stepId);
  reviewMaterial=document.planAudio?.materialBindings?.find(item=>item.id===preview.materialBindingId);
  const {bindingSha256,output,placement,...bindingBody}=reviewMaterial??{};
  const originalAuthority=reviewMaterial?.reviewPreview?.authority;
  const original=stableJson(originalAuthority)===stableJson(reviewAuthority);
  const fresh=requireUuid(reviewAuthority.baseRevisionId,'reviewAuthority.baseRevisionId')===expected&&reviewAuthority.sourceDocumentSha256===sha256Hex(stableJson(document));
  if(endingGrant&&(requireUuid(endingGrant.actionId,'endingAuthorization.actionId')!==requireUuid(reviewAuthority.actionId,'reviewAuthority.actionId')||endingGrant.stepId!==reviewAuthority.stepId
   ||requireUuid(endingGrant.previewId,'endingAuthorization.previewId')!==requireUuid(reviewAuthority.previewId,'reviewAuthority.previewId')
   ||requireUuid(endingGrant.baseRevisionId,'endingAuthorization.baseRevisionId')!==expected||endingGrant.sourceDocumentSha256!==sha256Hex(stableJson(document))
   ||requireUuid(endingGrant.materialBindingId,'endingAuthorization.materialBindingId')!==requireUuid(preview.materialBindingId,'sourcePreview.materialBindingId')
   ||endingGrant.materialBindingSha256!==bindingSha256||endingGrant.profileId!==preview.profileId||endingGrant.definitionSha256!==preview.definitionSha256
   ||endingGrant.sourceSha256!==reviewAuthority.sourceSha256))throw new HttpError(409,'performance_ending_authority_changed','The explicit release authorization no longer matches the current saved material and source preview.');
  if(!reviewMaterial||bindingSha256!==sha256Hex(stableJson(bindingBody))||!original&&!fresh||state?.materialResult?.bindingId!==preview.materialBindingId
    ||requireUuid(reviewMaterial.material?.planId,'material.planId')!==requireUuid(reviewAuthority.actionId,'reviewAuthority.actionId')||reviewMaterial.material?.stepId!==reviewAuthority.stepId
    ||!reviewMaterial.material.partIds?.includes(input.partId)||!reviewMaterial.material.occurrenceIds?.includes(input.occurrenceId)
    ||(reviewMaterial.material.partialMaterialId??null)!==(input.materialId??null)
    ||requireUuid(preview.previewId,'preview.previewId')!==requireUuid(reviewAuthority.previewId,'reviewAuthority.previewId')||preview.previewAuthoritySha256!==reviewAuthority.authoritySha256
    ||reviewProfile.profile?.id!==preview.profileId||reviewProfile.profile?.profileSha256!==preview.profileSha256
    ||reviewProfile.profile?.sourceSampleDefinitionSha256!==preview.definitionSha256)throw new HttpError(409,'source_preview_scope_changed','The preview must reuse the exact current canonical part and its server-admitted source hypothesis.');
 }
 const source=songPerformanceSource({songId,revision:plan.currentRevision,partId:input.partId,materialId:input.materialId,occurrenceId:input.occurrenceId});
 let part=source.parts.find(p=>p.partId===input.partId);
 if(!part)throw new HttpError(404,'performance_part_not_found','The part does not belong to this saved Song revision.');
 const performanceScope=source.performanceScope;
 if(input.occurrenceId!==undefined){
  const {scopeSha256,...unsigned}=performanceScope??{};
  if(performanceScope?.version!=='part-occurrence-performance-scope-v1'||performanceScope.partId!==part.partId||performanceScope.occurrenceId!==input.occurrenceId
   ||scopeSha256!==sha256Hex(stableJson(unsigned))||stableJson(performanceScope)!==stableJson(source.root.performanceScope)
   ||performanceScope.sampleRateHz!==part.sampleRateHz||performanceScope.endFrame!==source.root.songEndFrame
   ||performanceScope.scopeEventsSha256!==sha256Hex(stableJson(part.events.map(entry=>entry.event)))
   ||performanceScope.scopeVoicesSha256!==sha256Hex(stableJson(part.voices))||performanceScope.scopeLyricsSha256!==sha256Hex(stableJson(part.lyrics)))throw new HttpError(409,'performance_scope_changed','The selected part occurrence does not match its saved musical scope.');
  if(input.sourceTiming!==undefined&&input.sourceTiming?.occurrenceId!==performanceScope.occurrenceId)throw new HttpError(409,'performance_scope_changed','The selected source timing belongs to a different part occurrence.');
 }
 let performance=source.scopedMaterial?{schemaVersion:1,sampleRateHz:source.sampleRateHz,partBindings:source.parts.map(p=>p.binding).filter(Boolean)}:plan.currentRevision.document.performance;
 if(preview){
  if(source.sampleRateHz!==reviewMaterial.performance.sampleRateHz)throw new HttpError(409,'source_preview_rate_changed','The source preview and canonical material must have exactly the same frame clock.');
  performance=performance??{schemaVersion:1,sampleRateHz:source.sampleRateHz,partBindings:[]};
  const dynamic=await resolveSourceSamplePerformanceProfile({songId,profileId:preview.profileId,profileSha256:preview.profileSha256,renderSampleRateHz:performance.sampleRateHz,catalog,signal,reviewAuthority});
  if(dynamic.sourceSampleDefinitionSha256!==preview.definitionSha256)throw new HttpError(409,'source_preview_profile_changed','The preview source definition changed.');
  const override={partId:part.partId,profileId:dynamic.id,profileSha256:dynamic.profileSha256,sampleManifestSha256:dynamic.sampleManifestSha256,engineId:dynamic.engineId,engineVersion:dynamic.engineVersion,parameters:{}};
  performance={...performance,partBindings:[...performance.partBindings.filter(item=>item.partId!==part.partId),override]};
  profiles=[...profiles.filter(item=>item.id!==dynamic.id),dynamic];
 }
 if(!performance)throw new HttpError(409,'performer_unassigned','Assign the saved part to an instrument before rendering.');
 const savedBinding=performance.partBindings.find(p=>p.partId===part.partId);
 if(!preview&&isSourceSampleProfile(savedBinding?.profileId)){
  if(!catalog)throw new HttpError(409,'source_performer_runtime_unqualified','Resolve this saved source sound through the authenticated Song runtime.');
  const dynamic=await resolveSourceSamplePerformanceProfile({songId,profileId:savedBinding.profileId,profileSha256:savedBinding.profileSha256,renderSampleRateHz:performance.sampleRateHz,catalog,signal,selectedReview,endingPolicy:input.endingPolicy});
  profiles=[...profiles.filter(p=>p.id!==dynamic.id),dynamic];
 }
 const {binding,profile}=admitPartPerformance({performance,partId:part.partId,profiles});
 const runtime=profile.runtime;
 if(!runtime||runtime.librarySha256!==profile.runtimeIdentity?.librarySha256||runtime.instrumentSha256!==profile.runtimeIdentity?.instrumentSha256)throw new HttpError(409,'performer_runtime_unqualified','The installed runtime does not match its qualified instrument identity.');
 const [adapter,compiler]=await Promise.all([readFile(new URL('../tools/sfizz-render.py',import.meta.url)),readFile(new URL('./part-performance-commands.mjs',import.meta.url))]);
 if(sha256Hex(adapter)!==profile.runtimeIdentity.adapterSha256||sha256Hex(compiler)!==profile.runtimeIdentity.compilerSha256)throw new HttpError(409,'performer_runtime_unqualified','The performer implementation changed and requires qualification.');
 let sourceTiming=null;
 if(input.sourceTiming!==undefined){const mapped=await bindSourceTimedPerformance({songId,revision:plan.currentRevision,source,part,input:input.sourceTiming,repository});part=mapped.part;sourceTiming=mapped.sourceTiming;}
 const scoreSchedule=compilePartPerformanceCommands({part,profile,outputFrames:source.root.songEndFrame});
 const audioExtent=derivePerformanceAudioExtent({endingPolicy:input.endingPolicy,sourceRoot:source.root,performanceScope,schedule:scoreSchedule,profile});
 const outputEndFrame=audioExtent?.outputEndFrame??source.root.songEndFrame;
 const sourceSampleAdmission=profile.sourceSampleDefinition?admitSourceSampleEvents({definition:profile.sourceSampleDefinition,part,outputEndFrame,endingPolicy:input.endingPolicy,audioExtent}):null;
 const schedule=audioExtent?compilePartPerformanceCommands({part,profile,outputFrames:outputEndFrame}):scoreSchedule;
 if(performanceScope&&schedule.lanes.some(lane=>lane.events.some(event=>event.frame<performanceScope.startFrame||event.frame>performanceScope.endFrame)))throw new HttpError(409,'performance_scope_changed','The prepared commands extend outside the selected part occurrence.');
 const resourceAdmission=admitPerformanceLanes(profile,schedule);
 if(profile.resourceLimits&&schedule.outputFrames>schedule.sampleRateHz*profile.resourceLimits.maxOutputSeconds)throw new HttpError(409,'source_performer_duration_limit','This source performer is bounded to five minutes. Preserve the score and split the performance explicitly.');
 const artifactKey=partPerformanceArtifactKey(part,binding,schedule,{endingPolicy:input.endingPolicy,runtimeIdentity:profile.runtimeIdentity,...(audioExtent?{audioExtent}:{})});
 const job={schemaVersion:1,...(audioExtent?{audioExtent}:{}),...(profile.resourceLimits?{sourceResourceLimits:profile.resourceLimits}:{}),adapterSha256:profile.runtimeIdentity.adapterSha256,compilerSha256:profile.runtimeIdentity.compilerSha256,libraryPath:runtime.libraryPath,librarySha256:runtime.librarySha256,instrumentPath:runtime.instrumentPath,instrumentSha256:runtime.instrumentSha256,sampleRoot:runtime.sampleRoot,sampleManifestPath:runtime.sampleManifestPath,sampleManifestSha256:binding.sampleManifestSha256,sourceRoot:source.root,schedule};
 // Pin the complete prepared request for the future durable job/lease boundary.
 const manifest={schemaVersion:1,...(audioExtent?{audioExtent}:{}),...(endingGrant?{endingAuthorization:endingGrant}:{}),...(preview?{reviewPreview:{authority:reviewAuthority,profileId:preview.profileId,definitionSha256:preview.definitionSha256,materialBindingId:preview.materialBindingId}}:{}),...(selectedReview?{selectedSourceReview:structuredClone(selectedReview)}:{}),...(source.scopedMaterial?{scopedMaterial:structuredClone(source.root.scopedMaterial)}:{}),...(performanceScope?{performanceScope:structuredClone(performanceScope)}:{}),...(profile.sourceProfile?{sourceSampleProfile:structuredClone(profile.sourceProfile),sourceSampleAdmission}:{}),...(sourceTiming?{sourceTiming}:{}),resourceAdmission,sourceRoot:source.root,partId:part.partId,profileId:binding.profileId,profileSha256:binding.profileSha256,sampleManifestSha256:binding.sampleManifestSha256,drySourceKey:partPerformanceCacheKey(part,binding),artifactKey,commandsSha256:schedule.commandsSha256,runtimeIdentity:profile.runtimeIdentity,endingPolicy:input.endingPolicy,jobSha256:sha256Hex(stableJson(job))};
 validatePreparedPerformanceAudioExtent({job,manifest});
 return {job,manifest};
}
