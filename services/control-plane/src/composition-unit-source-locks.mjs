import { validateCompositionSourceLocks } from './composition-source-locks.mjs';

export function validateUnitSourceLocks(unit,plan,references,occurrence){
  const uses=plan.referenceUses.filter(use=>use.exact&&use.placements?.some(p=>p.occurrenceId===occurrence.id)).map(use=>({...use,placements:use.placements.filter(p=>p.occurrenceId===occurrence.id)}));
  if(!uses.length)return unit;
  const addBeat=(a,b)=>{let n=BigInt(a.n)*BigInt(b.d)+BigInt(b.n)*BigInt(a.d),d=BigInt(a.d)*BigInt(b.d);let x=n,y=d;while(y){[x,y]=[y,x%y];}n/=x;d/=x;if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Source placement exceeds exact beat limits.');return {n:Number(n),d:Number(d)};};
  validateCompositionSourceLocks({events:unit.events.map(event=>({...event,occurrenceId:occurrence.id,startBeat:addBeat(occurrence.startBeat,event.startBeat)}))},{referenceUses:uses},references);
  return unit;
}
