import { HttpError, stableUuid } from './domain.mjs';
import { applyArrangementOperations, assertArrangementRevisionLocks } from './arrangement.mjs';

const fail = message => { throw new HttpError(409,'audio_plan_arrangement_invalid',message); };
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
/** Editorial seconds are mapped only against verified decoded metadata. This
 * makes no onset, beat alignment, isolation or perceptual-loop claim. */
export function compileAudioPlanArrangementStep({step,actionId,revision,resolvedSource=null,resolvedTargetClipId=null}) {
  const op=step?.operation;if(op?.kind!=='arrange_recording')fail('This step is not an arrangement command.');
  const document=structuredClone(revision.document);
  const uuid=suffix=>stableUuid(`audio-plan:${actionId}:${step.id}:${suffix}`);
  const arrangement=document.arrangement??{schemaVersion:1,id:uuid('arrangement'),renderSampleRateHz:48000,
    grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[],clips:[]};
  const frame=seconds=>{if(!Number.isFinite(seconds)||seconds<0||seconds>86400)fail('Invalid requested timeline position.');const n=Math.round(seconds*arrangement.renderSampleRateHz);if(!Number.isSafeInteger(n))fail('Timeline position exceeds exact bounds.');return n;};
  const operations=[];let clipIds=[];
  if(op.command==='place') {
    const s=resolvedSource;if(!s||!Number.isSafeInteger(s.sampleCount)||s.sampleCount<1||!Number.isSafeInteger(s.sampleRateHz)||s.sampleRateHz<1)fail('Placement needs verified saved audio metadata.');
    const start=op.sourceStartSeconds===null?s.startSample:Math.round(op.sourceStartSeconds*s.sampleRateHz);
    const end=op.sourceEndSeconds===null?s.endSample:Math.round(op.sourceEndSeconds*s.sampleRateHz);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<s.startSample||end>s.endSample||end>s.sampleCount||end<=start)fail('Editorial range exceeds the exact selected saved source; nothing was padded or repeated.');
    const trackId=uuid('track'),clipId=uuid('clip');
    operations.push({id:uuid('add-track'),type:'add_track',track:{id:trackId,name:op.trackName,kind:s.sourceKind==='estimated_stem'?'estimated_stem':'sample',role:op.role,muted:false,solo:false,gainDb:0,pan:0,locks:[]}});
    operations.push({id:uuid('place'),type:'place_clip',clip:{id:clipId,trackId,source:{assetId:s.assetId,sha256:s.sha256,sampleRateHz:s.sampleRateHz,startSample:start,endSample:end,...(s.takeId?{takeId:s.takeId}:{}),...(s.regionId?{audioRegionId:s.regionId}:{})},timelineStartFrame:frame(op.timelineStartSeconds),muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,playbackRate:1,locks:[]}});clipIds=[clipId];
  } else {
    const target=resolvedTargetClipId??op.targetClipId;
    if(op.targetClipId&&!same(target,op.targetClipId))fail('The resolved target changed.');
    const clip=arrangement.clips.find(c=>same(c.id,target));if(!clip)fail('The exact target clip is absent on the latest bound revision.');
    if(op.command==='duplicate') {const newClipId=uuid('duplicate-clip');operations.push({id:uuid('duplicate'),type:'duplicate_clip',clipId:clip.id,newClipId,timelineStartFrame:frame(op.timelineStartSeconds)});clipIds=[newClipId];}
    else if(op.command==='trim') {
      const start=Math.round(op.sourceStartSeconds*clip.source.sampleRateHz),end=Math.round(op.sourceEndSeconds*clip.source.sampleRateHz);
      if(start<clip.source.startSample||end>clip.source.endSample||end<=start)fail('Trim must stay inside the selected clip source interval.');
      operations.push({id:uuid('trim'),type:'trim_clip',clipId:clip.id,startSample:start,endSample:end,...(op.timelineStartSeconds!==null?{timelineStartFrame:frame(op.timelineStartSeconds)}:{})});clipIds=[clip.id];
    } else if(op.command==='split') {
      const splitSample=clip.source.startSample+Math.round(op.splitOffsetSeconds*clip.source.sampleRateHz);
      const leftClipId=uuid('split-left'),rightClipId=uuid('split-right');operations.push({id:uuid('split'),type:'split_clip',clipId:clip.id,splitSample,leftClipId,rightClipId});clipIds=[leftClipId,rightClipId];
    } else fail('Unsupported arrangement command.');
  }
  document.arrangement=applyArrangementOperations(arrangement,operations);
  assertArrangementRevisionLocks(revision.document,document);
  return {document,operations,outputBinding:{clipIds,clipId:clipIds.length===1?clipIds[0]:null,editorialRange:true,measuredAlignment:false}};
}
