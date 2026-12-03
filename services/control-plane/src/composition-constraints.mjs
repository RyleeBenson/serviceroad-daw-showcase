import {renderedSeconds} from './composition-timing.mjs';
import {HttpError,stableJson} from './domain.mjs';
const reject=message=>{throw new HttpError(409,'composition_locked',message);};
export function validateCompositionConstraints(document){
 const constraints=document.compositionConstraints??[];
 if(!Array.isArray(constraints)||constraints.length>1024)reject('Composition constraints must be a bounded list.');
 const seen=new Set(),score=document.composition;
 for(const constraint of constraints){
  if(!constraint||typeof constraint!=='object'||Array.isArray(constraint)||Object.keys(constraint).some(k=>!['occurrenceId','partId','state','allowedChanges','timingBasis'].includes(k)))reject('Invalid musical constraint.');
  if(score?.schemaVersion!==3||!score.occurrences.some(o=>o.id===constraint.occurrenceId)||!score.parts.some(p=>p.id===constraint.partId))reject('A musical constraint must identify an existing section occurrence and part.');
  if(constraint.timingBasis!==undefined&&!['beat_relative','rendered_time'].includes(constraint.timingBasis))reject('Timing basis must be beat_relative or rendered_time.');
  const key=`${constraint.occurrenceId}\0${constraint.partId}`;
  if(seen.has(key))reject('A section part can have only one preservation rule.');seen.add(key);
  if(!['hard_lock','soft_lock','open'].includes(constraint.state)||!Array.isArray(constraint.allowedChanges)||new Set(constraint.allowedChanges).size!==constraint.allowedChanges.length||constraint.allowedChanges.some(a=>!['pitch','timing','dynamics'].includes(a)))reject('Choose Hard, Soft or Open and valid musical variation axes.');
  if(constraint.state==='hard_lock'&&constraint.allowedChanges.length)reject('A hard-locked part cannot have allowed changes.');
  if(constraint.state==='soft_lock'&&!constraint.allowedChanges.length)reject('A soft-locked part needs at least one permitted musical variation.');
 }
 return constraints;
}
const compareBeat=(a,b)=>BigInt(a.n)*BigInt(b.d)-BigInt(b.n)*BigInt(a.d);
function protectedSnapshot(score,constraint){
 if(!score)return null;
 const occurrence=score.occurrences.find(item=>item.id===constraint.occurrenceId);
 if(!occurrence)return null;
 const start=occurrence.startBeat,length=occurrence.durationBeats;
 const end={n:BigInt(start.n)*BigInt(length.d)+BigInt(length.n)*BigInt(start.d),d:BigInt(start.d)*BigInt(length.d)};
 const timingMap=map=>[...map.filter(point=>compareBeat(point.atBeat,start)<=0n).slice(-1),...map.filter(point=>compareBeat(point.atBeat,start)>0n&&compareBeat(point.atBeat,end)<0n)];
 const selected=score.events.filter(e=>e.occurrenceId===constraint.occurrenceId&&e.partId===constraint.partId);
 const selectedIds=new Set(selected.map(e=>e.id));
 const ignored=new Set(constraint.state==='soft_lock'?constraint.allowedChanges.flatMap(a=>a==='pitch'?['midi','pitchesMidi']:a==='timing'?['startBeat','durationBeats']:['velocity']):[]);
 const rendered=constraint.timingBasis==='rendered_time'?{start:renderedSeconds(score,start),end:renderedSeconds(score,end),events:constraint.state==='soft_lock'&&constraint.allowedChanges.includes('timing')?null:selected.map(event=>({id:event.id,start:renderedSeconds(score,event.startBeat),end:renderedSeconds(score,{n:BigInt(event.startBeat.n)*BigInt(event.durationBeats.d)+BigInt(event.durationBeats.n)*BigInt(event.startBeat.d),d:BigInt(event.startBeat.d)*BigInt(event.durationBeats.d)})})).sort((a,b)=>a.id.localeCompare(b.id))}:null;
 return {timing:{startBeat:start,durationBeats:length,tempo:timingMap(score.tempoMap),meter:timingMap(score.meterMap),groove:timingMap(score.grooveMap??[]),rendered},events:selected.map(event=>Object.fromEntries(Object.entries(event).filter(([key])=>!ignored.has(key)))).sort((a,b)=>a.id.localeCompare(b.id)),
 voices:score.voices.filter(v=>v.occurrenceId===constraint.occurrenceId&&v.partId===constraint.partId),
 motifs:score.motifPlacements.filter(m=>m.occurrenceId===constraint.occurrenceId&&m.eventIds.some(id=>selectedIds.has(id)))};
}
/** Constraints are enforced from the previously saved revision, so unlock and musical edits cannot be smuggled together. */
export function assertCompositionConstraints(before,after){
 const constraints=validateCompositionConstraints(before);
 for(const constraint of constraints){
  if(constraint.state==='open')continue;
  if(stableJson(protectedSnapshot(before.composition,constraint))!==stableJson(protectedSnapshot(after.composition,constraint)))reject(`${constraint.state==='hard_lock'?'Hard':'Soft'}-locked musical material changed in ${constraint.occurrenceId} / ${constraint.partId}. Save an explicit constraint change first.`);
 }
 return true;
}
