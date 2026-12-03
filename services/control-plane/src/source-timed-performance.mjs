import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { midiRational as R, midiNormalize as q, midiSub as sub, midiAdd as add, renderedFrame } from './composition-timing.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { buildConversationSourceContext } from './conversation-source-context.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { buildSourceTimingMap, lowerSourceFollowingEvents } from './source-timing-map.mjs';
import { validateSourceTimedPerformanceRequest } from './performance-request.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const publicQ=value=>({n:value.n.toString(),d:value.d.toString()});
async function context(songId,revision,repository,preferredReferenceId=null){
 const [references,workbench]=await Promise.all([
  (repository.listMusicReferences??listMusicReferences)(songId),
  (repository.listAudioWorkbench??listAudioWorkbench)(songId)
 ]);
 const ordered=preferredReferenceId?[...references].sort((a,b)=>Number(same(b.id,preferredReferenceId))-Number(same(a.id,preferredReferenceId))):references;
 return {references,workbench,audioContext:buildConversationSourceContext({songId,document:revision.document,workbench,references:ordered})};
}

/** Current retained choices for the existing instruments UI. No runtime probe,
 * source understanding, inference, or musical mutation is performed. */
export async function sourceTimedPerformanceChoices({songId,revision,repository}){
 const {references,workbench}=await context(songId,revision,repository);
 return references.filter(reference=>reference.sourceTimingInterpretation).map(reference=>{
  const view=buildConversationSourceContext({songId,document:revision.document,workbench,references:[reference]}).references[0],timing=view?.timingInterpretation,saved=reference.sourceTimingInterpretation;
  const available=timing?.active===true&&timing.sourceAndClockStillCurrent===true&&view.originalAvailable===true;
  return {referenceId:reference.id,contentHash:reference.contentHash,mapSha256:saved.mapSha256,
   label:reference.intendedRole||'Saved source timing',mode:saved.choice?.mode,timingBasis:saved.choice?.timingBasis,
   requestedTempoBpm:saved.choice?.requestedTempoBpm,available,
   reason:available?null:timing?.reason??view?.unavailableReason??'This retained timing choice needs a current source/placement/clock review.'};
 });
}

/** Project one independently authored canonical part occurrence into the chosen
 * source clock. Written pitches/hits/voices/ties and the immutable Song remain
 * untouched. Only this candidate's performance endpoints change. All events
 * outside the selected occurrence retain their original commands and frames. */
export async function bindSourceTimedPerformance({songId,revision,source,part,input,repository}){
 const request=validateSourceTimedPerformanceRequest(input),score=revision.document.composition??source.effectiveScore;
 if(score?.schemaVersion!==3&&!(source.scopedMaterial&&score?.scoreSourceKind==='scoped_material'&&source.root.scoreSourceKind==='scoped_material'&&source.root.scopedMaterialSha256===source.root.scoreSourceSha256))fail('source_timed_part_required','Compose and save an independent rational part before using source-timed performance. A source recording alone is not a composed accompaniment.');
 if(part.part.kind==='vocal')fail('source_timed_vocal_unsupported','This instrument route cannot perform composed lyrics or vocals.');
 const occurrence=score.occurrences.find(item=>item.id===request.occurrenceId);
 if(!occurrence)fail('source_timed_occurrence_changed','Choose an existing authored occurrence of this part.');
 const selected=part.events.filter(entry=>entry.event.occurrenceId===occurrence.id&&entry.event.kind!=='rest');
 if(!selected.length)fail('source_timed_notes_required','This part has no independently authored sounding notes in the selected occurrence. No accompaniment is invented by timing mapping.');
 const selectedIds=new Set(selected.map(entry=>entry.event.id));
 const tieIds=new Set(selected.map(entry=>entry.event.tieGroupId).filter(Boolean));
 if(part.events.some(entry=>!selectedIds.has(entry.event.id)&&tieIds.has(entry.event.tieGroupId)))fail('source_timed_tie_scope','A tie crosses this timing scope. Preserve it or choose a complete independently authored scope.');
 const {references,audioContext}=await context(songId,revision,repository,request.referenceId);
 const reference=references.find(item=>same(item.id,request.referenceId)),view=audioContext.references.find(item=>same(item.id,request.referenceId));
 if(!reference||reference.contentHash!==request.contentHash||!view?.originalAvailable
   ||view.timingInterpretation?.active!==true||view.timingInterpretation.sourceAndClockStillCurrent!==true
   ||view.timingInterpretation.mapSha256!==request.mapSha256)fail('source_timed_choice_changed','The saved timing choice, original source, notation, placement or Song clock changed. Review its current timing before rendering.');
 const saved=reference.sourceTimingInterpretation,map=saved.map,choice=saved.choice;
 // A self-consistent reference/map hash is not provider evidence. Reconstruct
 // the map from the immutable completed response before creating commands.
 const attempts=repository.transcriptionAttempts??createAudioTranscriptionAttempts();
 const attempt=await attempts.read({songId,requestId:map.transcriptionRequestId,observeExecution:false});
 let mapRevision=revision;
 if(map.anchor.kind!=='source_selection'&&map.baseRevisionId.toLowerCase()!==revision.id.toLowerCase()){
  const linked=revision.document.planAudio?.materialBindings?.find(b=>b.material.partIds.includes(part.partId)&&b.material.occurrenceIds.includes(occurrence.id)&&b.material.sourceTiming?.mapSha256===request.mapSha256);
  if(linked){const readRevision=repository.readAudioPlanRevision??(await import('./plan-audio-step-publication.mjs')).readAudioPlanRevision;const old=await readRevision(songId,map.baseRevisionId);if(!old)fail('source_timed_evidence_changed','The original source-clock revision is unavailable.');mapRevision=old;}
 }
 const rebuilt=buildSourceTimingMap({songId,revision:mapRevision,reference,attempt,clipId:map.anchor.clipId,targetTempoBpm:map.requestedTempoBpm,sourceRelative:map.anchor.kind==='source_selection',renderSampleRateHz:map.anchor.renderSampleRateHz});
 const semanticMap=value=>{const copy=structuredClone(value);for(const key of ['referenceId','referenceContentHash','baseRevisionId','transcriptionRecordHash'])delete copy[key];return copy;};
 if(rebuilt.status!=='mapped'||stableJson(semanticMap(rebuilt.map))!==stableJson(semanticMap(map)))fail('source_timed_evidence_changed','The retained timing choice does not reproduce from its original transcription and current source clock. No performance was queued.');
 if(map.anchor.renderSampleRateHz!==part.sampleRateHz)fail('source_timed_rate_mismatch','The retained source map and selected performer need the same sample rate for exact-frame scheduling.');
 const authored=selected.map(({event})=>({...structuredClone(event),startBeat:publicQ(sub(R(event.startBeat),R(occurrence.startBeat)))}));
 let lowered=lowerSourceFollowingEvents({map,mapSha256:request.mapSha256,mode:choice.mode,timingBasis:choice.timingBasis,events:authored});
 const scopeStart=renderedFrame(score,occurrence.startBeat,part.sampleRateHz),scopeEnd=renderedFrame(score,publicQ(add(R(occurrence.startBeat),R(occurrence.durationBeats))),part.sampleRateHz);
 if(map.anchor.kind==='source_selection'){const events=lowered.events.map(entry=>({...entry,startFrame:entry.startFrame+scopeStart,endFrame:entry.endFrame+scopeStart}));lowered={...lowered,events,scheduleSha256:hash(events)};}
 if(lowered.events.some(entry=>entry.startFrame<scopeStart||entry.endFrame>scopeEnd||entry.endFrame>source.root.songEndFrame))fail('source_timed_scope_exceeded','The mapped notes extend beyond the selected occurrence or saved Song ending. Adjust the authored scope deliberately; no notes are trimmed, stretched or moved across section boundaries automatically.');
 const mappedById=new Map(lowered.events.map(entry=>[entry.event.id,entry]));
 const events=part.events.map(entry=>{
  const mapped=mappedById.get(entry.event.id);
  return mapped?{...structuredClone(entry),authoredTiming:{startSeconds:entry.startSeconds,endSeconds:entry.endSeconds,startFrame:entry.startFrame,endFrame:entry.endFrame},
   startSeconds:publicQ(q(BigInt(mapped.startFrame),BigInt(part.sampleRateHz))),endSeconds:publicQ(q(BigInt(mapped.endFrame),BigInt(part.sampleRateHz))),
   startFrame:mapped.startFrame,endFrame:mapped.endFrame,timingEvidence:mapped.timingEvidence}:structuredClone(entry);
 });
 const timing={schemaVersion:1,request,choiceId:choice.id,mode:choice.mode,timingBasis:choice.timingBasis,
  requestedTempoBpm:choice.requestedTempoBpm,mapSha256:request.mapSha256,source:structuredClone(map.source),anchor:structuredClone(map.anchor),
  occurrenceId:occurrence.id,authoredOriginBeat:structuredClone(occurrence.startBeat),scopeStartFrame:scopeStart,scopeEndFrame:scopeEnd,
  authoredPartSha256:part.dryScoreSha256,mappedEventsSha256:lowered.scheduleSha256,
  events:lowered.events.map(entry=>({eventId:entry.event.id,startFrame:entry.startFrame,endFrame:entry.endFrame,timingEvidence:entry.timingEvidence})),
  originalRecordingUnchanged:true,canonicalScoreUnchanged:true,unselectedPerformanceTimingUnchanged:true,
  musicalTimingVerified:false,acousticAttackAlignmentVerified:false,
  claims:{kind:'sampled_performance_of_authored_part',newComposition:false,nativeWaveformConditioning:false,
   percussionDurationPolicy:part.part.kind==='percussion'?'qualified_one_shot_not_note_off_duration':null}};
 const {partId,dryScoreSha256,binding,...dryScore}=part;
 const mappedScore={...structuredClone(dryScore),events,timingPolicy:'source-bound-authored-part-v1',sourceTiming:timing};
 return {part:{partId,...mappedScore,dryScoreSha256:hash(mappedScore),binding:structuredClone(binding)},sourceTiming:timing};
}
