import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validatePlanAudioSteps } from './plan-audio-steps.mjs';
import { compileAudioPlanArrangementStep } from './audio-plan-arrangement.mjs';
import { sameUuid, sameUuidMembers } from './uuid-identity.mjs';
const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=()=>{throw new HttpError(409,'continuation_plan_placement_changed','The saved Plan placement no longer matches this exact continuation output and endpoint. No duplicate recording was added.');};

/** Reuse only the exact published Plan operation, never an asset-name match.
 * Replaying its pure commands authenticates the stable track/clip IDs, source
 * interval, timeline and saved operation hash. No state is changed here. */
export function findContinuationPlanSuffixPlacement({document,parentPlanId,stepId,output,timelineStartFrame}){
  if(!parentPlanId||!stepId)return null;
  const state=validatePlanAudioSteps(document.audioPlan);
  if(!same(state.planId,parentPlanId))fail();
  const intent=state.plan.steps.find(step=>step.id===stepId),saved=state.stepStates.find(step=>step.stepId===stepId),bound=saved?.output;
  if(intent?.operation.kind!=='continue_recording'||!bound
    ||!same(bound.assetId,output.assetId)||bound.sha256!==output.sha256
    ||['sampleRateHz','decodedSampleCount','byteCount','channels'].some(key=>bound[key]!==output[key])
    ||!sameUuidMembers(bound.takeIds,output.takeIds)||bound.region)fail();
  const candidates=[];
  for(const step of state.plan.steps){
    if(step.operation.kind!=='arrange_recording'||step.operation.command!=='place'||step.source.kind!=='step_output'||step.source.stepId!==stepId)continue;
    const result=state.stepStates.find(item=>item.stepId===step.id);
    if(!result?.arrangementResult||!['draft_saved','kept'].includes(result.status))continue;
    if(!saved.selection)fail();
    const binding=result.arrangementResult.outputBinding,arrangement=document.arrangement;
    if(!arrangement||!binding.clipId||binding.clipIds.length!==1)fail();
    const clip=arrangement.clips.find(item=>same(item.id,binding.clipId)),track=clip&&arrangement.tracks.find(item=>same(item.id,clip.trackId));
    if(!clip||!track||clip.timelineStartFrame!==timelineStartFrame)fail();
    const before=structuredClone(document);
    before.arrangement.clips=before.arrangement.clips.filter(item=>!same(item.id,clip.id));
    if(before.arrangement.clips.some(item=>same(item.trackId,track.id)))fail();
    before.arrangement.tracks=before.arrangement.tracks.filter(item=>!same(item.id,track.id));
    const resolvedSource={assetId:bound.assetId,sha256:bound.sha256,sampleRateHz:bound.sampleRateHz,sampleCount:bound.decodedSampleCount,
      startSample:0,endSample:bound.decodedSampleCount,takeId:bound.takeIds[0]??null,regionId:null,sourceKind:bound.sourceKind};
    const replay=compileAudioPlanArrangementStep({step,actionId:state.planId,revision:{document:before},resolvedSource});
    const expectedClip=replay.document.arrangement.clips.find(item=>same(item.id,clip.id)),expectedTrack=replay.document.arrangement.tracks.find(item=>same(item.id,track.id));
    if(hash(replay.operations)!==result.arrangementResult.operationsSha256||!expectedClip||!expectedTrack
      ||hash(expectedClip)!==hash(clip)||hash(expectedTrack)!==hash(track)
      ||clip.source.startSample!==0||clip.source.endSample!==bound.decodedSampleCount)fail();
    candidates.push({clip:structuredClone(clip),track:structuredClone(track),binding:{version:'continuation-plan-placement-v1',parentPlanId:requireUuid(state.planId,'parentPlanId'),
      sourceStepId:stepId,placementStepId:step.id,outputSha256:hash(bound),operationSha256:hash(step.operation),arrangementReceiptSha256:hash(result.arrangementResult),
      clipId:clip.id,trackId:track.id,clipSha256:hash(clip),trackSha256:hash(track),timelineStartFrame}});
  }
  if(candidates.length>1)fail();
  return candidates[0]??null;
}

/** An original that was unplaced at generation may be placed by a later,
 * explicitly dependent operation in this same retained Plan. This authenticates
 * that exact operation, not a user edit or a matching-asset heuristic. */
export function findContinuationPlanOriginalPlacement({document,parentPlanId,stepId,source}) {
  if(!parentPlanId||!stepId)return null;
  const state=validatePlanAudioSteps(document.audioPlan);
  const index=state.plan.steps.findIndex(step=>step.id===stepId),continuation=state.plan.steps[index];
  const continuationState=state.stepStates[index];
  if(!same(state.planId,parentPlanId)||continuation?.operation.kind!=='continue_recording'||!continuationState?.output)fail();
  const matchesDescriptor=descriptor=>{
    if(descriptor.kind==='saved_audio')return same(descriptor.assetId,source.assetId)&&(descriptor.regionId==null||sameUuid(descriptor.regionId,source.regionId));
    if(descriptor.kind!=='step_output')return false;
    const prior=state.stepStates.find(item=>item.stepId===descriptor.stepId),bound=prior?.output;
    return Boolean(prior?.selection&&bound&&same(bound.assetId,source.assetId)&&bound.sha256===source.sha256
      &&bound.sampleRateHz===source.sampleRateHz&&(bound.region?.startSample??0)===source.startSample
      &&(bound.region?.endSample??bound.decodedSampleCount)===source.endSample
      &&(!bound.region||sameUuid(bound.region.id,source.regionId))&&(!source.takeId||bound.takeIds.some(take=>same(take,source.takeId))));
  };
  if(!matchesDescriptor(continuation.source))fail();
  const candidates=[];
  for(const step of state.plan.steps.slice(index+1)) {
    if(step.operation.kind!=='arrange_recording'||step.operation.command!=='place'||!step.dependsOn.includes(stepId)||hash(step.source)!==hash(continuation.source)||!matchesDescriptor(step.source))continue;
    const result=state.stepStates.find(item=>item.stepId===step.id);
    if(!result?.arrangementResult||result.status!=='draft_saved')continue;
    if(!continuationState.selection)fail();
    const binding=result.arrangementResult.outputBinding,arrangement=document.arrangement;
    if(!arrangement||binding.clipIds.length!==1||!binding.clipId)fail();
    const clip=arrangement.clips.find(item=>same(item.id,binding.clipId)),track=clip&&arrangement.tracks.find(item=>same(item.id,clip.trackId));
    if(!clip||!track||!same(clip.source.assetId,source.assetId)||clip.source.sha256!==source.sha256
      ||['startSample','endSample','sampleRateHz'].some(key=>clip.source[key]!==source[key])
      ||(source.takeId&&!same(clip.source.takeId,source.takeId)))fail();
    const before=structuredClone(document);before.arrangement.clips=before.arrangement.clips.filter(item=>!same(item.id,clip.id));
    if(before.arrangement.clips.some(item=>same(item.trackId,track.id)))fail();
    before.arrangement.tracks=before.arrangement.tracks.filter(item=>!same(item.id,track.id));
    const resolvedSource={assetId:source.assetId,sha256:source.sha256,sampleRateHz:source.sampleRateHz,sampleCount:source.sampleCount??source.endSample,
      startSample:source.startSample,endSample:source.endSample,takeId:source.takeId??null,regionId:source.regionId??null,sourceKind:source.role??source.sourceKind};
    const replay=compileAudioPlanArrangementStep({step,actionId:state.planId,revision:{document:before},resolvedSource});
    const expectedClip=replay.document.arrangement.clips.find(item=>same(item.id,clip.id)),expectedTrack=replay.document.arrangement.tracks.find(item=>same(item.id,track.id));
    if(hash(replay.operations)!==result.arrangementResult.operationsSha256||!expectedClip||!expectedTrack||hash(clip)!==hash(expectedClip)||hash(track)!==hash(expectedTrack))fail();
    candidates.push({clip:structuredClone(clip),track:structuredClone(track),binding:{version:'continuation-plan-original-placement-v1',parentPlanId:state.planId,
      sourceStepId:stepId,placementStepId:step.id,sourceSelectionSha256:hash(source),sourceDescriptorSha256:hash(step.source),
      sourceOutputSha256:step.source.kind==='step_output'?hash(state.stepStates.find(item=>item.stepId===step.source.stepId).output):null,
      continuationOutputSha256:hash(continuationState.output),operationSha256:hash(step.operation),arrangementReceiptSha256:hash(result.arrangementResult),
      clipId:clip.id,trackId:track.id,clipSha256:hash(clip),trackSha256:hash(track)}});
  }
  if(candidates.length>1)fail();
  return candidates[0]??null;
}
