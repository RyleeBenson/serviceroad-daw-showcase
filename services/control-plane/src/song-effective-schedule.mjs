import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { validateArrangementDocument } from './arrangement.mjs';
import { midiAdd, midiRational, midiCmp, swingBeat, renderedSeconds, renderedFrame, convertAbsoluteFrame } from './composition-timing.mjs';

export const effectiveScheduleCompiler = Object.freeze({ id: 'canonical-rational-schedule', version: 1, rounding: 'absolute_endpoint_nearest_ties_up' });

export function assertSupportedGrooveTransitions(score) {
 const prior=[];
 for(const point of [...(score.grooveMap??[])].sort((a,b)=>midiCmp(midiRational(a.atBeat),midiRational(b.atBeat)))){
  const beat=midiRational(point.atBeat);
  if(midiCmp(swingBeat(beat,prior),beat)!==0)throw new HttpError(409,'effective_groove_transition_unsupported','A groove change inside a warped pair needs an explicit continuous transition policy before performance. The saved score remains available.');
  prior.push(point);
 }
 return true;
}

/** Authored note/rest boundaries, not a claim about an instrument's audible tail. */
export function compileScoreEventTiming(score, event, sampleRateHz) {
 const end=midiAdd(midiRational(event.startBeat),midiRational(event.durationBeats));
 const startFrame=renderedFrame(score,event.startBeat,sampleRateHz),endFrame=renderedFrame(score,end,sampleRateHz);
 return {event:structuredClone(event),startSeconds:renderedSeconds(score,event.startBeat),endSeconds:renderedSeconds(score,end),startFrame,endFrame};
}

/** One read-only schedule for saved score and absolute-frame audio placement.
 * Missing renderer tail/state evidence is explicit and cannot qualify an ending. */
export function compileSongEffectiveSchedule({songId,revision,scope='combined'}) {
 requireUuid(songId,'songId');requireUuid(revision?.id,'revisionId');
 if(!['combined','arrangement_only'].includes(scope))throw new HttpError(400,'invalid_effective_schedule_scope','Choose combined or arrangement_only schedule scope.');
 const document=revision.document,score=scope==='combined'?document?.composition:null,arrangement=document?.arrangement;
 if(scope==='arrangement_only'&&!arrangement)throw new HttpError(409,'effective_schedule_unavailable','The selected schedule scope requires a saved audio arrangement.');
 if(score&&score.schemaVersion!==3)throw new HttpError(409,'rational_score_required','Effective score timing requires canonical rational composition v3.');
 if(!score&&!arrangement)throw new HttpError(409,'effective_schedule_unavailable','Save a rational score or an audio arrangement before requesting its schedule.');
 if(score){validateCompositionV3(score);assertSupportedGrooveTransitions(score);}
 if(arrangement)validateArrangementDocument(arrangement);
 const sampleRateHz=arrangement?.renderSampleRateHz??document.performance?.sampleRateHz??48000;
 // The current canonical performance clock is qualified structurally at 8–192 kHz.
 if(score&&(sampleRateHz<8000||sampleRateHz>192000))throw new HttpError(409,'effective_schedule_rate_unsupported','This score schedule supports 8–192 kHz.');
 const events=(score?.events??[]).map(event=>{
  const timing=compileScoreEventTiming(score,event,sampleRateHz);
  return {...timing,eventId:event.id,occurrenceId:event.occurrenceId,partId:event.partId,voiceId:event.voiceId,
   endpoints:{scoreOnsetFrame:timing.startFrame,scoreReleaseFrame:timing.endFrame,noteOnFrame:event.kind==='rest'?null:timing.startFrame,noteOffFrame:['rest','percussion'].includes(event.kind)?null:timing.endFrame,audibleReleaseFrame:null,chokeFrame:null}};
 }).sort((a,b)=>a.startFrame-b.startFrame||a.eventId.localeCompare(b.eventId));
 // Tied segments share one note trigger/release; retain every score-event boundary.
 const ties=new Map();
 for(const entry of events)if(entry.event.tieGroupId){const key=`${entry.partId}\0${entry.event.tieGroupId}`;const members=ties.get(key)??[];members.push(entry);ties.set(key,members);}
 for(const members of ties.values()){
  members.sort((a,b)=>midiCmp(midiRational(a.event.startBeat),midiRational(b.event.startBeat))||a.eventId.localeCompare(b.eventId));
  for(const [index,entry]of members.entries()){
   if(index>0)entry.endpoints.noteOnFrame=null;
   if(index<members.length-1)entry.endpoints.noteOffFrame=null;
  }
 }
 const tracks=new Map((arrangement?.tracks??[]).map(track=>[track.id.toLowerCase(),track]));
 const anySolo=Boolean(arrangement?.tracks.some(track=>track.solo));
 const sourcePlacements=(arrangement?.clips??[]).map(clip=>{
  const sourceStartFrame=convertAbsoluteFrame(clip.source.startSample,clip.source.sampleRateHz,sampleRateHz);
  const sourceEndFrame=convertAbsoluteFrame(clip.source.endSample,clip.source.sampleRateHz,sampleRateHz);
  const track=tracks.get(clip.trackId.toLowerCase()),active=!clip.muted&&!track.muted&&(!anySolo||track.solo);
  return {clipId:clip.id,trackId:clip.trackId,active,source:structuredClone(clip.source),sourceSampleRateHz:clip.source.sampleRateHz,
   convertedSourceStartFrame:sourceStartFrame,convertedSourceEndFrame:sourceEndFrame,
   timelineStartFrame:clip.timelineStartFrame,timelineEndFrame:clip.timelineStartFrame+sourceEndFrame-sourceStartFrame,
   anchorPolicy:'absolute_timeline_frame',musicalAnchor:structuredClone(clip.musicalAnchor??null),playbackRate:1};
 }).sort((a,b)=>a.timelineStartFrame-b.timelineStartFrame||a.clipId.localeCompare(b.clipId));
 const scoreEndFrame=score?renderedFrame(score,score.durationBeats,sampleRateHz):null;
 const placementEndFrame=Math.max(0,...sourcePlacements.filter(item=>item.active).map(item=>item.timelineEndFrame));
 const unsigned={schemaVersion:1,compiler:effectiveScheduleCompiler,sampleRateHz,...(scope==='arrangement_only'?{scope,excludedMaterial:'authored_score_not_rendered_in_this_arrangement_export'}:{}),
  root:{songId,revisionId:revision.id,documentSha256:sha256Hex(stableJson(document)),compositionSha256:document.composition?sha256Hex(stableJson(document.composition)):null},
  maps:score?{tempoMap:structuredClone(score.tempoMap),meterMap:structuredClone(score.meterMap),grooveMap:structuredClone(score.grooveMap??[])}:null,
  occurrences:structuredClone(score?.occurrences??[]),events,sourcePlacements,
  endpoints:{scoreEndFrame,placementEndFrame,exportEndFrame:Math.max(scoreEndFrame??0,placementEndFrame),audibleReleaseEndFrame:null,fullBandSilenceFrame:null,effectTailEndFrame:null},
  ending:{policy:'authored_extent_only',performedEndingQualified:false},
  transport:{stateRestoration:'unqualified',seekLoopAndRegionParity:'unqualified'},qualificationState:'authored_schedule_only'};
 return {...unsigned,scheduleSha256:sha256Hex(stableJson(unsigned))};
}
