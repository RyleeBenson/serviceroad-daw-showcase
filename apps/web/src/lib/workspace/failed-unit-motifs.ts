import {addRationalBeatsV3,parseRationalBeat,type RationalBeat} from '../composition-v3.ts';
type Event={id:string;startBeat:RationalBeat;durationBeats:RationalBeat};
type Unit={occurrenceId:string;events:Event[];[key:string]:unknown};
const compare=(a:RationalBeat,b:RationalBeat)=>BigInt(a.n)*BigInt(b.d)-BigInt(b.n)*BigInt(a.d);
export const motifRelations=['introduce','repeat','return','variation','development'] as const;
export function addFailedUnitMotif<T extends Unit>(unit:T,input:{motifId:string;relation:string;startBeat:string;durationBeats:string;eventIds:string[]},options:{motifs:{id:string}[];duration:RationalBeat}):T{
  if(!options.motifs.some(m=>m.id===input.motifId))throw new Error('Choose a recurring idea from the approved Plan.');
  if(!motifRelations.some(r=>r===input.relation))throw new Error('Choose how this placement relates to earlier music.');
  const startBeat=parseRationalBeat(input.startBeat),durationBeats=parseRationalBeat(input.durationBeats);
  if(startBeat.n<0||durationBeats.n<=0)throw new Error('Use a nonnegative start and positive duration.');
  const end=addRationalBeatsV3(startBeat,durationBeats);
  if(compare(end,options.duration)>0n)throw new Error('The motif placement extends beyond this section.');
  if(!input.eventIds.length||new Set(input.eventIds).size!==input.eventIds.length)throw new Error('Choose unique written events that realize this idea.');
  for(const id of input.eventIds){
    const event=unit.events.find(e=>e.id===id);
    if(!event||!id.startsWith(`${unit.occurrenceId}:`))throw new Error('Every selected event must belong to this section.');
    if(compare(event.startBeat,startBeat)<0n||compare(addRationalBeatsV3(event.startBeat,event.durationBeats),end)>0n)throw new Error('Every selected event must fit inside the placement range.');
  }
  if(unit.motifs!==undefined&&!Array.isArray(unit.motifs))throw new Error('The saved motif list is malformed; it has not been replaced.');
  const prior=(unit.motifs??[]) as {motifId?:string;startBeat?:RationalBeat}[];
  if(prior.some(m=>m.motifId===input.motifId&&m.startBeat&&compare(m.startBeat,startBeat)===0n))throw new Error('This idea already has a placement at that exact beat.');
  return {...structuredClone(unit),motifs:[...structuredClone(prior),{occurrenceId:unit.occurrenceId,motifId:input.motifId,startBeat,durationBeats,relation:input.relation,eventIds:[...input.eventIds]}]};
}
export function removeFailedUnitMotif<T extends Unit>(unit:T,index:number):T{
  if(!Array.isArray(unit.motifs)||!Number.isSafeInteger(index)||index<0||index>=unit.motifs.length)throw new Error('Choose an existing placement.');
  return {...structuredClone(unit),motifs:unit.motifs.filter((_,i)=>i!==index).map(m=>structuredClone(m))};
}
