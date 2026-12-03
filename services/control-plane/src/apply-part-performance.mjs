import {bindSourceTimedPerformance} from './source-timed-performance.mjs';
import {HttpError,requireUuid,stableUuid,stableJson} from './domain.mjs';
import {songPerformanceSource,partPerformanceCacheKey} from './song-performance-source.mjs';
import {arrangementGridFromComposition} from './arrangement-grid.mjs';
import {assertArrangementRevisionLocks,validateArrangementDocument} from './arrangement.mjs';
import {dispatchSongPlanRoute} from './song-plan-api.mjs';

/** Apply a verified dry recording through the same complete revision-save path.
 * New-track placement is explicit; replacement preserves mix settings and other
 * parts, and refuses edited/trimmed recordings or locked source properties. */
export async function applyPartPerformance({songId,performanceId,input,repository}){
 songId=requireUuid(songId,'songId');performanceId=requireUuid(performanceId,'performanceId');
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['revisionId','mode','clipId'].includes(k))||!['add_track','replace_clip'].includes(input.mode))throw new HttpError(400,'invalid_performance_apply','Choose an explicit recording placement.');
 const revisionId=requireUuid(input.revisionId,'revisionId');
 const targetId=input.mode==='replace_clip'?requireUuid(input.clipId,'clipId'):null;
 if(input.mode==='add_track'&&input.clipId!==undefined)throw new HttpError(400,'invalid_performance_apply','New-track placement does not replace an existing clip.');
 const recorded=await repository.getCompletedPartPerformance(songId,performanceId);
 if(!recorded)throw new HttpError(404,'performance_not_completed','A completed recording from this Song is required.');
 const plan=await repository.getSongPlan(songId);
 if(!plan?.currentRevision)throw new HttpError(409,'song_plan_not_created','The Song Plan is unavailable.');
 const before=plan.currentRevision.document;
 const clipId=targetId??stableUuid(`performance-clip:${songId}:${performanceId}`);
 const already=before.arrangement?.clips.find(c=>c.id.toLowerCase()===clipId);
 // Recover a prior successful Apply without overwriting subsequent user edits.
 if(already?.source.performanceJobId===performanceId)return {plan,reused:true};
 if(plan.currentRevision.id.toLowerCase()!==revisionId)throw new HttpError(409,'stale_plan_revision','The Song changed before recording placement.');
 const source=songPerformanceSource({songId,revision:plan.currentRevision});
 let part=source.parts.find(p=>p.partId===recorded.partId);
 if(part&&recorded.manifest.sourceTiming){
  const mapped=await bindSourceTimedPerformance({songId,revision:plan.currentRevision,source,part,input:recorded.manifest.sourceTiming.request,repository});
  if(stableJson(mapped.sourceTiming)!==stableJson(recorded.manifest.sourceTiming))throw new HttpError(409,'performance_source_changed','The recording no longer matches its retained source timing and authored part.');
  part=mapped.part;
  const target=targetId?before.arrangement?.clips.find(clip=>clip.id.toLowerCase()===targetId):null;
  if(target?.source.assetId.toLowerCase()===mapped.sourceTiming.source.assetId.toLowerCase())throw new HttpError(409,'source_timed_original_protected','Add this performance separately; its original source recording cannot be replaced by its accompaniment.');
 }
 if(!part?.binding||partPerformanceCacheKey(part,part.binding)!==recorded.manifest.drySourceKey||source.root.songEndFrame!==recorded.sampleCount||source.sampleRateHz!==recorded.sampleRateHz)throw new HttpError(409,'performance_source_changed','This recording does not match the current part, performer or Song duration. Keep it in history or render the current part.');
 const document=structuredClone(before);
 const arrangement=document.arrangement??{schemaVersion:1,id:stableUuid(`performance-arrangement:${songId}`),renderSampleRateHz:source.sampleRateHz,grid:arrangementGridFromComposition(document.composition,revisionId),tracks:[],clips:[]};
 if(arrangement.renderSampleRateHz!==recorded.sampleRateHz)throw new HttpError(409,'performance_rate_mismatch','The recording and arrangement sample rates must match for this exact-frame placement.');
 const replacement={assetId:recorded.audioAssetId,sha256:recorded.sha256,sampleRateHz:recorded.sampleRateHz,startSample:0,endSample:recorded.sampleCount,performanceJobId:performanceId};
 if(targetId){
  const clip=arrangement.clips.find(c=>c.id.toLowerCase()===targetId);
  if(!clip?.source.performanceJobId)throw new HttpError(409,'audio_authoritative_clip','This clip is not an unedited score recording. Add the new recording separately.');
  const previous=await repository.getCompletedPartPerformance(songId,clip.source.performanceJobId);
  if(!previous||previous.partId!==recorded.partId||clip.source.assetId!==previous.audioAssetId||clip.source.sha256!==previous.sha256||clip.source.startSample!==0||clip.source.endSample!==previous.sampleCount||clip.timelineStartFrame!==0)throw new HttpError(409,'audio_authoritative_clip','The existing recording was edited or belongs to another part; its audio placement is preserved.');
  clip.source=replacement;
 }else{
  const trackId=stableUuid(`performance-track:${songId}:${performanceId}`);
  if(arrangement.tracks.some(t=>t.id===trackId)||arrangement.clips.some(c=>c.id===clipId))throw new HttpError(409,'performance_placement_conflict','This recording placement was already edited. Choose an existing clip explicitly.');
  arrangement.tracks.push({id:trackId,name:part.part.name,kind:'native_track',role:part.part.role??null,muted:false,solo:false,gainDb:0,pan:0,locks:[]});
  arrangement.clips.push({id:clipId,trackId,source:replacement,timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]});
 }
 document.arrangement=validateArrangementDocument(arrangement);
 assertArrangementRevisionLocks(before,document);
 const saved=await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${songId}/plan/revisions`,body:{baseRevisionId:revisionId,document,origin:'user_edit',summary:targetId?'Replaced an unedited part recording':'Added a recorded part to the arrangement'}},repository);
 return {plan:saved.body.plan,reused:false};
}
