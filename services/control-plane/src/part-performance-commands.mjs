import {HttpError,sha256Hex,stableJson} from './domain.mjs';
import {midiCmp,midiRational} from './composition-timing.mjs';
const blocked=message=>{throw new HttpError(409,'performance_control_unsupported',message);};

/** Lower already validated canonical part inputs without MIDI-file quantization.
 * Profile key translation is explicit and never alters canonical sounding pitch. */
export function compilePartPerformanceCommands({part,profile,outputFrames}){
 if(Object.keys(part.binding?.parameters??{}).length)blocked('This initial performer does not yet execute saved instrument parameters.');
 if(!Number.isSafeInteger(outputFrames)||outputFrames<1||outputFrames>part.sampleRateHz*1800)blocked('Performance duration exceeds the bounded offline render.');
 if(part.part.kind==='vocal')blocked('This instrument adapter cannot synthesize composed lyrics.');
 const kit=part.part.kind==='percussion';
 if(kit&&profile.percussionReleasePolicy!=='one_shot')blocked('A qualified one-shot percussion release policy is required.');
 const groups=new Map(),notes=[];
 for(const entry of part.events){
  if(entry.event.kind==='rest')continue;
  if(!Number.isSafeInteger(entry.startFrame)||!Number.isSafeInteger(entry.endFrame)||entry.startFrame<0||entry.endFrame<entry.startFrame||entry.endFrame>outputFrames)blocked('An event has invalid performance endpoints.');
  const key=entry.event.tieGroupId?`tie:${entry.event.tieGroupId}`:`event:${entry.event.id}`;
  const group=groups.get(key)??[];group.push(entry);groups.set(key,group);
 }
 for(const members of groups.values()){
  // Distinct rational tie segments can round to the same frame. Order their
  // authored boundaries before merging, never by lexical event identity or by
  // their quantized onset alone (which can put a continuation before its attack).
  members.sort((a,b)=>a.event.startBeat&&b.event.startBeat
   ?midiCmp(midiRational(a.event.startBeat),midiRational(b.event.startBeat))
   :a.startFrame-b.startFrame||a.endFrame-b.endFrame);
  const first=members[0],event=first.event;
  if(members.at(-1).endFrame<=first.startFrame)blocked('A complete note has no playable sample-frame duration.');
  let pitches;
  if(event.kind==='percussion'){
   const mapped=event.hitName!=null?profile.percussionMap?.[event.hitName]:profile.percussionMidiMap?.[event.hitMidi];
   if(!Number.isInteger(mapped))blocked(`No qualified kit mapping for ${event.hitName??event.hitMidi}.`);
   pitches=[{canonicalMidi:null,inputMidi:mapped}];
  }else if(event.kind==='note'||event.kind==='chord'){
   const values=event.kind==='note'?[event.midi]:event.pitchesMidi;
   pitches=values.map(pitch=>{
    if(!Number.isInteger(pitch)||!Array.isArray(profile.soundingMidiRange)||pitch<profile.soundingMidiRange[0]||pitch>profile.soundingMidiRange[1]||!Number.isInteger(profile.inputMidiOffset))blocked(`Sounding pitch ${pitch} is outside the qualified performer range.`);
    return {canonicalMidi:pitch,inputMidi:pitch+profile.inputMidiOffset};
   });
  }else blocked(`Event kind ${event.kind} is not supported by this adapter.`);
  for(const pitch of pitches){
   if(pitch.inputMidi<0||pitch.inputMidi>127)blocked('Sampler input key is outside MIDI bounds.');
   const velocity=event.velocity??(event.kind==='chord'?82:96);
   if(!Number.isInteger(velocity)||velocity<1||velocity>127)blocked('Invalid instrument velocity.');
   notes.push({...pitch,eventId:event.id,sourceEventIds:members.map(m=>m.event.id),sourceVoiceIds:[...new Set(members.map(m=>m.event.voiceId))],voiceId:kit?'shared-kit':'shared-instrument',startFrame:first.startFrame,endFrame:members.at(-1).endFrame,velocity});
  }
 }
 // Separate overlapping instances of the same key. A note-off must never kill
 // another independently authored note. Display names do not allocate synths.
 // Per-voice expression is not implemented by this initial adapter.
 const lanes=[];
 for(const note of notes.sort((a,b)=>a.startFrame-b.startFrame||a.eventId.localeCompare(b.eventId)||a.inputMidi-b.inputMidi)){
  // Kit voices share one sampler so hi-hat/pedal choke groups stay connected.
  // Qualified one-shot hits are triggered without synthetic note-offs.
  let lane=lanes.find(l=>l.voiceId===note.voiceId&&(kit||!l.notes.some(n=>n.inputMidi===note.inputMidi&&n.endFrame>note.startFrame)));
  if(!lane){if(lanes.length>=8)blocked('This render exceeds eight independently isolated voice lanes.');lane={id:`lane-${lanes.length+1}`,voiceId:note.voiceId,notes:[]};lanes.push(lane);}
  lane.notes.push(note);
 }
 const commands=lanes.map(lane=>({id:lane.id,voiceId:lane.voiceId,events:lane.notes.flatMap(n=>[
  {frame:n.startFrame,type:'note_on',key:n.inputMidi,canonicalMidi:n.canonicalMidi,velocity:n.velocity,eventId:n.eventId,sourceEventIds:n.sourceEventIds,sourceVoiceIds:n.sourceVoiceIds},
  ...(!kit?[{frame:n.endFrame,type:'note_off',key:n.inputMidi,eventId:n.eventId,sourceEventIds:n.sourceEventIds,sourceVoiceIds:n.sourceVoiceIds}]:[])
 ]).sort((a,b)=>a.frame-b.frame||(a.type==='note_off'?0:1)-(b.type==='note_off'?0:1)||a.key-b.key||a.eventId.localeCompare(b.eventId))}));
 const schedule={schemaVersion:1,sampleRateHz:part.sampleRateHz,outputFrames,partId:part.partId,profileId:profile.id,lanes:commands};
 return {...schedule,commandsSha256:sha256Hex(stableJson(schedule))};
}
