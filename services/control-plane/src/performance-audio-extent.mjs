import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';

export const EXACT_PERFORMANCE_ENDING='exact_length_truncate_v1';
export const PRESERVE_SOURCE_RELEASE_ENDING='preserve_source_release_v1';
export const PERFORMANCE_AUDIO_EXTENT_VERSION='part-performance-audio-extent-v1';
const hash=value=>sha256Hex(stableJson(value));
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const sameId=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=message=>{throw new HttpError(409,'performance_audio_extent_changed',message);};
const integer=(value,minimum=0)=>Number.isSafeInteger(value)&&value>=minimum;

/** This receipt grants only the retained preview a different output ending.
 * It does not change source-review, score, pitch, source EOF or artist acceptance. */
export function validateSourcePerformanceEndingAuthorization(value){
 const keys=['version','endingPolicy','actionId','stepId','previewId','requestId','baseRevisionId','sourceDocumentSha256','materialBindingId','materialBindingSha256','profileId','definitionSha256','sourceSha256','authoritySha256'];
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||Object.keys(value).some(key=>!keys.includes(key))
  ||value.version!=='source-performance-ending-authority-v1'||value.endingPolicy!==PRESERVE_SOURCE_RELEASE_ENDING
  ||typeof value.stepId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value.stepId)
  ||typeof value.profileId!=='string'||!value.profileId.startsWith('source.sample.'))fail('Use the exact explicit source-ending authorization.');
 for(const key of ['actionId','previewId','requestId','baseRevisionId','materialBindingId'])requireUuid(value[key],`endingAuthorization.${key}`);
 requireUuid(value.profileId.slice('source.sample.'.length),'endingAuthorization.profileId');
 for(const key of ['sourceDocumentSha256','materialBindingSha256','definitionSha256','sourceSha256','authoritySha256'])if(!digest(value[key]))fail('The source-ending authorization needs exact identity hashes.');
 const {authoritySha256,...body}=value;
 if(hash(body)!==authoritySha256)fail('The explicit source-ending authorization changed.');
 return structuredClone(value);
}

export const validateSourcePerformanceEndingAuthority=validateSourcePerformanceEndingAuthorization;

function checkedScope(sourceRoot,performanceScope){
 const scope=performanceScope??sourceRoot?.performanceScope;
 const {scopeSha256,...unsigned}=scope??{};
 if(scope?.version!=='part-occurrence-performance-scope-v1'||!digest(scopeSha256)||scopeSha256!==hash(unsigned)
  ||stableJson(scope)!==stableJson(sourceRoot?.performanceScope)||sourceRoot?.songEndFrame!==scope.endFrame
  ||!integer(scope.startFrame)||!integer(scope.endFrame,scope.startFrame+1)||!integer(scope.sampleRateHz,8000)||scope.sampleRateHz>192000)
  fail('The audio ending must bind the unchanged exact part-occurrence score scope.');
 return scope;
}
function checkedSchedule(schedule,scope){
 const {commandsSha256,...body}=schedule??{};
 if(!digest(commandsSha256)||commandsSha256!==hash(body)||schedule.partId!==scope.partId||schedule.sampleRateHz!==scope.sampleRateHz
  ||!Array.isArray(schedule.lanes)||schedule.lanes.length>8||schedule.lanes.some(lane=>!Array.isArray(lane.events)||lane.events.some(event=>!integer(event.frame,scope.startFrame)||event.frame>scope.endFrame||!['note_on','note_off'].includes(event.type))))
  fail('The rendered commands must remain inside the unchanged written scope.');
 return schedule.lanes.flatMap(lane=>lane.events);
}

/** Validate serialized boundaries separately from score identity. The caller
 * supplies independent profile/definition bindings when they are available. */
export function validatePerformanceAudioExtent({audioExtent,endingPolicy,sourceRoot,performanceScope,profileId,profileSha256,definitionSha256,schedule,sampleCount}){
 if(endingPolicy===EXACT_PERFORMANCE_ENDING){
  if(audioExtent!==undefined&&audioExtent!==null)fail('Legacy exact-length requests cannot acquire an implicit render tail.');
  if(!integer(sourceRoot?.songEndFrame,1)||schedule&&schedule.outputFrames!==sourceRoot.songEndFrame||sampleCount!==undefined&&sampleCount!==sourceRoot.songEndFrame)
   fail('The exact-length output differs from its pinned score ending.');
  return null;
 }
 if(endingPolicy!==PRESERVE_SOURCE_RELEASE_ENDING)fail('Choose an explicit supported performance ending policy.');
 const keys=['version','endingPolicy','sampleRateHz','scoreEndFrame','outputEndFrame','tailFrames','scopeSha256','profileId','profileSha256','definitionSha256','extentSha256'];
 if(!audioExtent||typeof audioExtent!=='object'||Array.isArray(audioExtent)||Object.keys(audioExtent).length!==keys.length||Object.keys(audioExtent).some(key=>!keys.includes(key)))fail('The source release needs its complete separate audio-extent contract.');
 const scope=checkedScope(sourceRoot,performanceScope),{extentSha256,...body}=audioExtent;
 if(audioExtent.version!==PERFORMANCE_AUDIO_EXTENT_VERSION||audioExtent.endingPolicy!==endingPolicy||extentSha256!==hash(body)
  ||audioExtent.sampleRateHz!==scope.sampleRateHz||audioExtent.scoreEndFrame!==scope.endFrame||audioExtent.scopeSha256!==scope.scopeSha256
  ||!integer(audioExtent.outputEndFrame,scope.endFrame)||!integer(audioExtent.tailFrames)||audioExtent.tailFrames!==audioExtent.outputEndFrame-audioExtent.scoreEndFrame
  ||audioExtent.tailFrames>30*scope.sampleRateHz||audioExtent.outputEndFrame>300*scope.sampleRateHz
  ||typeof profileId!=='string'||!profileId.startsWith('source.sample.')||audioExtent.profileId!==profileId
  ||!digest(profileSha256)||audioExtent.profileSha256!==profileSha256||!digest(definitionSha256)||audioExtent.definitionSha256!==definitionSha256)
  fail('The source audio ending differs from its exact score, profile, definition or bounded output.');
 if(schedule){checkedSchedule(schedule,scope);if(schedule.outputFrames!==audioExtent.outputEndFrame||schedule.profileId!==profileId)fail('The schedule has a different pinned output extent.');}
 if(sampleCount!==undefined&&sampleCount!==audioExtent.outputEndFrame)fail('The decoded audio does not contain exactly the approved release extent.');
 return structuredClone(audioExtent);
}

/** Compute only the minimum necessary finite tail from already lowered events.
 * No arbitrary padding, rewritten note-off or source-sustain extension is allowed. */
export function derivePerformanceAudioExtent({endingPolicy,sourceRoot,performanceScope,schedule,part,profile}){
 if(endingPolicy===EXACT_PERFORMANCE_ENDING)return validatePerformanceAudioExtent({endingPolicy,sourceRoot,schedule});
 const scope=checkedScope(sourceRoot,performanceScope),definition=profile?.sourceSampleDefinition,c=definition?.constraints;
 let events;
 if(schedule)events=checkedSchedule(schedule,scope);
 else{
  if(!part||part.partId!==scope.partId||part.sampleRateHz!==scope.sampleRateHz||!Array.isArray(part.events))fail('Derive the ending from the exact canonical part or compiled schedule.');
  const groups=new Map();
  for(const entry of part.events){
   const event=entry.event;
   if(event?.kind==='rest')continue;
   if(!event||!integer(entry.startFrame,scope.startFrame)||!integer(entry.endFrame,entry.startFrame+1)||entry.endFrame>scope.endFrame)fail('The source notes must remain inside their written scope.');
   const key=event.tieGroupId?`tie:${event.tieGroupId}`:`event:${event.id}`,prior=groups.get(key);
   groups.set(key,{startFrame:Math.min(entry.startFrame,prior?.startFrame??entry.startFrame),endFrame:Math.max(entry.endFrame,prior?.endFrame??entry.endFrame)});
  }
  events=[...groups.values()].flatMap(gate=>[{type:'note_on',frame:gate.startFrame},...(c?.kind==='pitched'?[{type:'note_off',frame:gate.endFrame}]:[])]);
 }
 if(endingPolicy!==PRESERVE_SOURCE_RELEASE_ENDING||!definition||profile.sourceSampleDefinitionSha256!==undefined&&definition.definitionSha256!==profile.sourceSampleDefinitionSha256||c?.noLoop!==true||!['pitched','one_shot'].includes(c.kind))
  fail('Preserving a release requires this exact bounded, no-loop source definition.');
 let outputEndFrame=scope.endFrame;
 if(c.kind==='pitched'){
  if(!Number.isFinite(c.releaseSeconds)||c.releaseSeconds<=0||c.releaseSeconds>30)fail('This source has no finite supported release.');
  const releaseFrames=Math.ceil(c.releaseSeconds*scope.sampleRateHz);
  for(const event of events)if(event.type==='note_off')outputEndFrame=Math.max(outputEndFrame,event.frame+releaseFrames);
 }else{
  if(!integer(definition.sample?.sampleCount,1)||!integer(definition.sample?.sampleRateHz,8000)||definition.sample.sampleRateHz>96000)fail('The complete captured hit has invalid PCM bounds.');
  const capturedFrames=Math.ceil(definition.sample.sampleCount*scope.sampleRateHz/definition.sample.sampleRateHz);
  if(!integer(capturedFrames,1)||capturedFrames>30*scope.sampleRateHz)fail('The complete captured hit exceeds the source range bound.');
  for(const event of events)if(event.type==='note_on')outputEndFrame=Math.max(outputEndFrame,event.frame+capturedFrames);
 }
 const body={version:PERFORMANCE_AUDIO_EXTENT_VERSION,endingPolicy,sampleRateHz:scope.sampleRateHz,scoreEndFrame:scope.endFrame,outputEndFrame,tailFrames:outputEndFrame-scope.endFrame,
  scopeSha256:scope.scopeSha256,profileId:profile.id,profileSha256:profile.profileSha256,definitionSha256:definition.definitionSha256};
 const audioExtent={...body,extentSha256:hash(body)};
 return validatePerformanceAudioExtent({audioExtent,endingPolicy,sourceRoot,performanceScope:scope,profileId:profile.id,profileSha256:profile.profileSha256,definitionSha256:definition.definitionSha256});
}

/** Shared admission, restart, receipt and publication identity check. */
export function validatePreparedPerformanceAudioExtent({manifest,job}){
 if(!manifest||!job||stableJson(job.sourceRoot)!==stableJson(manifest.sourceRoot)||stableJson(job.audioExtent??null)!==stableJson(manifest.audioExtent??null))fail('The queued and retained audio extents differ.');
 const extent=validatePerformanceAudioExtent({audioExtent:manifest.audioExtent,endingPolicy:manifest.endingPolicy,sourceRoot:manifest.sourceRoot,performanceScope:manifest.performanceScope,
  profileId:manifest.profileId,profileSha256:manifest.profileSha256,definitionSha256:manifest.sourceSampleProfile?.definitionSha256,schedule:job.schedule});
 if(extent){
  if(manifest.reviewPreview){
   const a=validateSourcePerformanceEndingAuthorization(manifest.endingAuthorization),review=manifest.reviewPreview;
   if(!sameId(a.actionId,review.authority.actionId)||a.stepId!==review.authority.stepId||!sameId(a.previewId,review.authority.previewId)
    ||!sameId(a.materialBindingId,review.materialBindingId)||a.profileId!==manifest.profileId||a.definitionSha256!==extent.definitionSha256
    ||a.sourceSha256!==review.authority.sourceSha256||a.sourceSha256!==hash(manifest.sourceSampleProfile.source))fail('The queued preview does not retain its exact explicit ending authorization.');
  }else if(!manifest.selectedSourceReview||manifest.endingAuthorization!==undefined)fail('The source release needs its exact preview authorization or verified selected-source grant.');
 }else if(manifest.endingAuthorization!==undefined)fail('Exact-length requests cannot retain an unrelated tail authorization.');
 return extent?.outputEndFrame??manifest.sourceRoot.songEndFrame;
}
