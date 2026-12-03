import {HttpError,sha256Hex,stableJson,requireUuid} from './domain.mjs';
import {EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING,validatePerformanceAudioExtent} from './performance-audio-extent.mjs';
import {validateCompositionV3} from './composition-v3.mjs';
import {validateSongPerformance} from './song-performance.mjs';
import {renderedSeconds,renderedFrame,midiRational,midiAdd} from './composition-timing.mjs';
import {compileScoreEventTiming,assertSupportedGrooveTransitions} from './song-effective-schedule.mjs';
import {validateSongProtections} from './song-protections.mjs';
import {buildPartOccurrencePerformanceScope} from './performance-occurrence-scope.mjs';
import {scopedDraftPerformanceSource} from './scoped-draft-performance-source.mjs';
/** A source review deliberately leaves the accepted instrument assignment alone.
 * Its exact canonical material binding still pins the render clock; reconstruct
 * that clock without fabricating a performance field or changing the root hash. */
function unassignedMaterialSampleRate(document, partId, occurrenceId) {
 if(partId===null||occurrenceId===null)return 48000;
 const hash=value=>sha256Hex(stableJson(value));
 const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
 const candidates=(document.planAudio?.materialBindings??[]).filter(item=>item.material?.compositionSha256===hash(document.composition)
  &&item.material.partIds.length===1&&item.material.partIds[0]===partId
  &&item.material.occurrenceIds.length===1&&item.material.occurrenceIds[0]===occurrenceId);
 if(!candidates.length)return 48000;
 const results=(document.audioPlan?.stepStates??[]).map(item=>item.materialResult).filter(item=>item?.partId===partId&&item.occurrenceIds.includes(occurrenceId));
 const active=candidates.filter(item=>results.some(result=>same(result.bindingId,item.id)&&result.bindingSha256===item.bindingSha256));
 const superseded=new Set(candidates.filter(item=>item.reviewSelection).map(item=>item.reviewPreview?.originBindingId?.toLowerCase()));
 const retained=candidates.filter(item=>!superseded.has(item.id.toLowerCase()));
 const chosen=active.length===1?active:active.length?[]:retained;
 if(chosen.length!==1)throw new HttpError(409,'performance_material_clock_ambiguous','The selected part needs its one exact current material clock.');
 const binding=chosen[0],{bindingSha256,output,placement,...body}=binding;
 if(hash(body)!==bindingSha256||binding.performance?.binding?.partId!==partId
  ||![44100,48000,88200,96000].includes(binding.performance.sampleRateHz))
  throw new HttpError(409,'performance_material_clock_changed','The saved material no longer identifies its exact render clock.');
 return binding.performance.sampleRateHz;
}
/** Read-only bridge from one immutable Song revision to separately cacheable dry parts.
 * This is authored input, not a render receipt or instrument qualification. */
export function songPerformanceSource({songId,revision,partId=null,materialId=null,occurrenceId=null}) {
 requireUuid(songId,'songId');requireUuid(revision.id,'revisionId');
 const document=revision.document,score=document?.composition;
 if(!score&&materialId!==null)return scopedDraftPerformanceSource({songId,revision,partId,materialId,occurrenceId});
 if(score?.schemaVersion!==3)throw new HttpError(409,'rational_score_required','A complete rational score is required for part performance.');
 validateCompositionV3(score);
 assertSupportedGrooveTransitions(score);
 validateSongProtections(document);
 if(document.performance!==undefined)validateSongPerformance(document.performance,score);
 const sampleRateHz=document.performance?.sampleRateHz??unassignedMaterialSampleRate(document,partId,occurrenceId);
 const root={songId,revisionId:revision.id,documentSha256:sha256Hex(stableJson(document)),compositionSha256:sha256Hex(stableJson(score)),songEndSeconds:renderedSeconds(score,score.durationBeats),songEndFrame:renderedFrame(score,score.durationBeats,sampleRateHz)};
 const occurrence=occurrenceId===null?null:score.occurrences.find(item=>item.id===occurrenceId);
 if(occurrenceId!==null&&(!occurrence||typeof partId!=='string'||!score.parts.some(part=>part.id===partId)))throw new HttpError(409,'performance_occurrence_scope_invalid','Choose one saved part and its exact authored occurrence.');
 if(occurrence){
  const ties=new Set(score.events.filter(event=>event.partId===partId&&event.occurrenceId===occurrenceId).map(event=>event.tieGroupId).filter(Boolean));
  if(score.events.some(event=>event.partId===partId&&event.occurrenceId!==occurrenceId&&ties.has(event.tieGroupId)))throw new HttpError(409,'performance_occurrence_tie_scope','A tie crosses the selected occurrence; it cannot be silently cut for this performance.');
 }
 const parts=score.parts.filter(part=>!occurrence||part.id===partId).map(part=>{

  const events=score.events.filter(e=>e.partId===part.id&&(!occurrence||e.occurrenceId===occurrence.id)).map(event=>compileScoreEventTiming(score,event,sampleRateHz)).sort((a,b)=>a.event.id.localeCompare(b.event.id));
  const voices=score.voices.filter(v=>v.partId===part.id&&(!occurrence||v.occurrenceId===occurrence.id)).map(v=>structuredClone(v)).sort((a,b)=>a.id.localeCompare(b.id));
  const lyrics=score.lyrics.filter(lyric=>lyric.placements.some(p=>p.partId===part.id&&(!occurrence||p.occurrenceId===occurrence.id))).map(lyric=>({...structuredClone(lyric),placements:structuredClone(lyric.placements.filter(p=>p.partId===part.id&&(!occurrence||p.occurrenceId===occurrence.id)))}));
  const performanceScope=occurrence?buildPartOccurrencePerformanceScope({partId:part.id,occurrence,clock:score,events:events.map(entry=>entry.event),voices,lyrics,sampleRateHz}):null;
  const dryScore={part:structuredClone(part),voices,events,lyrics,timingPolicy:'canonical-rational-v1',sampleRateHz,...(performanceScope?{performanceScope}:{})};
  return {partId:part.id,dryScoreSha256:sha256Hex(stableJson(dryScore)),...dryScore,binding:structuredClone(document.performance?.partBindings.find(b=>b.partId===part.id)??null)};
 });
 if(occurrence){
  root.fullSongEndSeconds=root.songEndSeconds;root.fullSongEndFrame=root.songEndFrame;
  root.performanceScope=structuredClone(parts[0].performanceScope);root.songEndFrame=root.performanceScope.endFrame;
  root.songEndSeconds=renderedSeconds(score,midiAdd(midiRational(occurrence.startBeat),midiRational(occurrence.durationBeats)));
  root.outputExtentPolicy='selected_occurrence_end_with_global_origin';
 }
 return {schemaVersion:1,root,parts,...(occurrence?{performanceScope:structuredClone(root.performanceScope)}:{}),timingPolicy:'canonical-rational-v1',sampleRateHz,qualificationState:'authored_input_only'};
}
/** Keep root lineage on every request but cache dry audio independently of unrelated root edits. */
export function partPerformanceCacheKey(part,{profileSha256,sampleManifestSha256,engineId,engineVersion,parameters={}}) {
 if(!/^[a-f0-9]{64}$/.test(part?.dryScoreSha256??''))throw new TypeError('A valid dry score SHA-256 digest is required.');
 for(const hash of [profileSha256,sampleManifestSha256])if(!/^[a-f0-9]{64}$/.test(hash||''))throw new TypeError('Pinned profile and sample manifest SHA-256 digests are required.');
 for(const value of [engineId,engineVersion])if(typeof value!=='string'||!value.trim())throw new TypeError('Pinned performer engine identity and version are required.');
 return sha256Hex(stableJson({schemaVersion:1,dryScoreSha256:part.dryScoreSha256,profileSha256,sampleManifestSha256,engineId,engineVersion,parameters}));
}

/** Artifact reuse additionally binds the lowered commands and output duration.
 * An unchanged source part is not proof that a differently sized WAV is reusable. */
export function partPerformanceArtifactKey(part,binding,schedule,{endingPolicy,runtimeIdentity,audioExtent}={}) {
 if(![EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING].includes(endingPolicy))throw new TypeError('An explicit supported render ending policy is required.');
 for(const key of ['librarySha256','instrumentSha256','adapterSha256','compilerSha256'])if(!/^[a-f0-9]{64}$/.test(runtimeIdentity?.[key]??''))throw new TypeError('Exact runtime and compiler digests are required for artifact reuse.');
 const {commandsSha256,...unsigned}=schedule;
 if(commandsSha256!==sha256Hex(stableJson(unsigned))||schedule.partId!==part.partId||schedule.sampleRateHz!==part.sampleRateHz||!Number.isSafeInteger(schedule.outputFrames)||schedule.outputFrames<1)throw new TypeError('A matching verified command schedule is required.');
 if(endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING)validatePerformanceAudioExtent({audioExtent,endingPolicy,sourceRoot:{songEndFrame:part.performanceScope?.endFrame,performanceScope:part.performanceScope},performanceScope:part.performanceScope,
  profileId:binding.profileId,profileSha256:binding.profileSha256,definitionSha256:audioExtent?.definitionSha256,schedule});
 else if(audioExtent!==undefined&&audioExtent!==null)throw new TypeError('Legacy exact-length artifacts cannot acquire a release extent.');
 return sha256Hex(stableJson({schemaVersion:1,drySourceKey:partPerformanceCacheKey(part,binding),commandsSha256,outputFrames:schedule.outputFrames,endingPolicy,runtimeIdentity,...(audioExtent?{audioExtent}:{})}));
}

/** Stage identities describe cache dependency closure, not a processing engine.
 * Sidechain inputs must be included as upstream dependencies. Root/revision
 * lineage stays on the request; unrelated root edits do not change this key. */
export function audioStageCacheIdentity(input) {
 const fields=['stage','scopeId','scheduleSha256','assetSha256s','runtimeSha256','upstream','parameters','randomState','sampleRateHz','startFrame','endFrame','latencyFrames','tailFrames'];
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(input,key)))throw new TypeError('A complete bounded stage dependency contract is required.');
 if(!['dry_performance','track_processing','bus','master'].includes(input.stage)||typeof input.scopeId!=='string'||!input.scopeId.trim()||input.scopeId.length>160)throw new TypeError('Stage and scoped identity are required.');
 const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
 if(!digest(input.scheduleSha256)||!digest(input.runtimeSha256)||!Array.isArray(input.assetSha256s)||input.assetSha256s.length>256||input.assetSha256s.some(value=>!digest(value)))throw new TypeError('Exact schedule, runtime and asset digests are required.');
 if(!Array.isArray(input.upstream)||input.upstream.length>256||input.upstream.some(item=>!item||Object.keys(item).some(key=>!['role','cacheKey'].includes(key))||!['audio','sidechain','control'].includes(item.role)||!digest(item.cacheKey)))throw new TypeError('Exact typed upstream dependencies are required.');
 if(input.stage==='dry_performance'&&input.upstream.length)throw new TypeError('Dry performance must not depend on downstream processing.');
 for(const key of ['sampleRateHz','startFrame','endFrame','latencyFrames','tailFrames'])if(!Number.isSafeInteger(input[key])||input[key]<0)throw new TypeError('Stage frame coordinates must be nonnegative safe integers.');
 if(input.sampleRateHz<1||input.sampleRateHz>768000||input.endFrame<=input.startFrame)throw new TypeError('A supported sample rate and positive stage interval are required.');
 for(const key of ['parameters','randomState']){
  if(!input[key]||typeof input[key]!=='object'||Array.isArray(input[key]))throw new TypeError('Parameters and scoped random state must be explicit JSON objects.');
  const bytes=JSON.stringify(input[key],(_key,value)=>{
   if(value===undefined||typeof value==='function'||typeof value==='symbol'||typeof value==='bigint'||(typeof value==='number'&&!Number.isFinite(value)))throw new TypeError('Stage state must contain finite plain JSON values.');
   return value;
  });
  if(bytes.length>65536||stableJson(JSON.parse(bytes))!==stableJson(input[key]))throw new TypeError('Stage state must be bounded plain JSON.');
 }
 const contract={schemaVersion:1,...structuredClone(input)};
 return {contract,cacheKey:sha256Hex(stableJson(contract)),qualificationState:'dependency_identity_only'};
}
