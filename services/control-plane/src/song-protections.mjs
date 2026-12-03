import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { renderedFrame, midiAdd, midiRational } from './composition-timing.mjs';
import { assertSupportedGrooveTransitions } from './song-effective-schedule.mjs';

export const songProtectionCapabilities=Object.freeze({schemaVersion:1,classes:[
 {class:'symbolic',supported:true,scope:'one occurrence and part; notes, rests, voices, motif relationships and occurrence boundaries',tolerance:'exact'},
 {class:'effective_timing',supported:true,scope:'scheduled onset and score release frames at the declared sample rate, including upstream tempo and groove',tolerance:'zero_frames',limitation:'Instrument release, choke, effect tails and real-time transport require separate qualified evidence.'},
 {class:'dry_recording',supported:false,reason:'A decoded selected-part PCM baseline and verified output proof are not connected to this contract.'},
 {class:'processed_track',supported:false,reason:'A qualified processing, automation, latency and tail dependency graph is required.'},
 {class:'final_contribution',supported:false,reason:'Shared bus and sidechain dependencies require a frozen downstream path or a verified compatible change.'}
],existingExactMasterPcm:'The separately implemented arrangement exact_master_pcm contract retains its existing stereo PCM16, neutral-processing and no-audible-overlap bounds.'});

const invalid=message=>{throw new HttpError(400,'invalid_song_protection',message);};
const locked=message=>{throw new HttpError(409,'song_protection_conflict',message);};
function object(value,keys,label){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))invalid(`${label} contains invalid or unknown fields.`);}
function selectedSnapshot(document,entry){
 const score=document.composition,scope=entry.scope;
 if(score?.schemaVersion!==3)invalid('This protection requires canonical rational composition v3.');
 const occurrence=score.occurrences.find(item=>item.id===scope.occurrenceId),part=score.parts.find(item=>item.id===scope.partId);
 if(!occurrence||!part)invalid('The protected occurrence and part must exist.');
 const events=score.events.filter(event=>event.occurrenceId===scope.occurrenceId&&event.partId===scope.partId).sort((a,b)=>a.id.localeCompare(b.id));
 const eventIds=new Set(events.map(event=>event.id));
 if(entry.class==='symbolic')return {occurrence,part,events,voices:score.voices.filter(voice=>voice.occurrenceId===scope.occurrenceId&&voice.partId===scope.partId).sort((a,b)=>a.id.localeCompare(b.id)),motifPlacements:score.motifPlacements.filter(motif=>motif.occurrenceId===scope.occurrenceId&&motif.eventIds.some(id=>eventIds.has(id))).sort((a,b)=>stableJson(a).localeCompare(stableJson(b)))};
 assertSupportedGrooveTransitions(score);
 const end=event=>midiAdd(midiRational(event.startBeat),midiRational(event.durationBeats));
 return {sampleRateHz:entry.sampleRateHz,occurrence:{id:occurrence.id,startFrame:renderedFrame(score,occurrence.startBeat,entry.sampleRateHz),endFrame:renderedFrame(score,end(occurrence),entry.sampleRateHz)},
  events:events.map(event=>({id:event.id,voiceId:event.voiceId,kind:event.kind,startFrame:renderedFrame(score,event.startBeat,entry.sampleRateHz),releaseFrame:renderedFrame(score,end(event),entry.sampleRateHz),tieGroupId:event.tieGroupId??null}))};
}
function snapshotHash(document,entry){return sha256Hex(stableJson(selectedSnapshot(document,entry)));}

export function validateSongProtections(document){
 if(document.protections===undefined)return undefined;
 const value=document.protections;object(value,['schemaVersion','entries'],'protections');
 if(value.schemaVersion!==1||!Array.isArray(value.entries)||value.entries.length>1024)invalid('Protections require version 1 and at most 1024 entries.');
 const ids=new Set();
 for(const entry of value.entries){
  object(entry,['id','class','scope','baselineSha256','tolerance','sampleRateHz'],'protection');
  try{requireUuid(entry.id,'protection.id');}catch{invalid('Protection id must be a UUID.');}
  if(ids.has(entry.id.toLowerCase()))invalid('Protection IDs must be unique.');ids.add(entry.id.toLowerCase());
  const capability=songProtectionCapabilities.classes.find(item=>item.class===entry.class);
  if(!capability)invalid('Unknown protection class.');
  if(!capability.supported)throw new HttpError(409,'song_protection_unsupported',capability.reason,{class:entry.class});
  object(entry.scope,['occurrenceId','partId'],'scope');
  if(typeof entry.scope.occurrenceId!=='string'||typeof entry.scope.partId!=='string')invalid('Scope requires an occurrence and part.');
  object(entry.tolerance,['unit','maximum'],'tolerance');
  if(entry.tolerance.maximum!==0||entry.tolerance.unit!==(entry.class==='symbolic'?'exact_symbolic':'sample_frames'))invalid('The current protection contract permits only exact symbolic identity or zero frame difference.');
  if(entry.class==='effective_timing'){
   if(!Number.isSafeInteger(entry.sampleRateHz)||entry.sampleRateHz<8000||entry.sampleRateHz>192000)invalid('Effective timing requires an 8–192 kHz sample rate.');
  }else if(entry.sampleRateHz!==undefined)invalid('Symbolic protection has no sample rate.');
  if(!/^[a-f0-9]{64}$/.test(entry.baselineSha256??'')||entry.baselineSha256!==snapshotHash(document,entry))invalid('Protection baseline does not match the saved selected material.');
 }
 return structuredClone(value);
}

/** Create an inspectable baseline from saved state. Saving uses normal revision
 * CAS and guards; this helper grants no authority or audio qualification. */
export function createSongProtection(document,{id,class:protectionClass,scope,sampleRateHz}){
 const entry={id,class:protectionClass,scope:structuredClone(scope),tolerance:{unit:protectionClass==='symbolic'?'exact_symbolic':'sample_frames',maximum:0},...(sampleRateHz===undefined?{}:{sampleRateHz})};
 const capability=songProtectionCapabilities.classes.find(item=>item.class===protectionClass);
 if(!capability?.supported)throw new HttpError(409,'song_protection_unsupported',capability?.reason??'Unknown protection class.');
 entry.baselineSha256=snapshotHash(document,entry);
 validateSongProtections({...document,protections:{schemaVersion:1,entries:[entry]}});
 return entry;
}

/** Previously saved promises remain authoritative even if a request removes or
 * rebaselines them. Save an explicit unlock first, or use attested historical Undo. */
export function assertSongProtections(before,after){
 const protections=validateSongProtections(before);
 for(const entry of protections?.entries??[]){
  let hash;try{hash=snapshotHash(after,entry);}catch{locked(`Protected ${entry.class} material is missing or invalid. Save an explicit unlock first.`);}
  if(hash!==entry.baselineSha256)locked(`Protected ${entry.class} material changed in ${entry.scope.occurrenceId} / ${entry.scope.partId}. Save an explicit unlock first.`);
 }
 return true;
}
