// Explicit experimental full-score conditioning. Serialization is lossless for
// written pitches/onsets/durations; model interpretation is NOT guaranteed.
import { validateCompositionV3 } from './composition-v3.mjs';
const gcd=(a,b)=>{while(b)[a,b]=[b,a%b];return a<0n?-a:a||1n;};
const q=(n,d=1n)=>{n=BigInt(n);d=BigInt(d);const g=gcd(n,d);return {n:n/g,d:d/g};};
const read=v=>q(v.n,v.d),add=(a,b)=>q(a.n*b.d+b.n*a.d,a.d*b.d),sub=(a,b)=>q(a.n*b.d-b.n*a.d,a.d*b.d);
const cmp=(a,b)=>a.n*b.d<b.n*a.d?-1:a.n*b.d>b.n*a.d?1:0;
const key=a=>`${a.n}/${a.d}`,length=a=>a.d===1n?`${a.n}`:`${a.n}/${a.d}`;
const publicQ=a=>{if(a.n>BigInt(Number.MAX_SAFE_INTEGER)||a.d>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('Exact score lineage exceeds safe JSON integers; no timing was rounded.');return {n:Number(a.n),d:Number(a.d)};};
const clean=v=>String(v).replace(/[\r\n\u0000-\u001f\u007f"\\]/g,' ');
const pitch=m=>['=C','^C','=D','^D','=E','=F','^F','=G','^G','=A','^A','=B'][m%12]+(m>=72?"'".repeat(Math.floor(m/12)-5):','.repeat(Math.max(0,5-Math.floor(m/12))));
// These are explicit application kit choices, not inferred original pitches.
// Unknown names fail closed. The report exposes every name-to-GM choice.
const kit={kick:36,bassdrum:36,acousticbassdrum:35,snare:38,acousticsnare:38,closedhat:42,closedhihat:42,openhat:46,openhihat:46,pedalhihat:44,tom:47,lowmidtom:47,racktom:48,highmidtom:48,hightom:50,lowtom:45,floortom:41,lowfloortom:41,highfloortom:43,crash:49,crashcymbal:49,crashcymbal1:49,crashcymbal2:57,ride:51,ridecymbal:51,ridecymbal1:51,ridebell:53};
export function fullScorePercussionPitch(event){
  if(event.hitMidi!=null){if(!Number.isInteger(event.hitMidi)||event.hitMidi<35||event.hitMidi>81)throw new Error(`Percussion event ${event.id} is outside the declared General MIDI kit range 35–81.`);return {midi:event.hitMidi,source:'explicit_hit_midi',name:event.hitName??null};}
  const name=String(event.hitName??'').toLowerCase().replace(/[\s_-]/g,'');
  if(!Object.hasOwn(kit,name))throw new Error(`Percussion event ${event.id} needs an explicit General MIDI hit; ${JSON.stringify(event.hitName)} has no declared kit mapping.`);
  return {midi:kit[name],source:'declared_general_midi_kit',name:event.hitName};
}
export function renderFullScoreAbc(composition,{harmonySymbols=false}={}){
  if(typeof harmonySymbols!=='boolean')throw new Error('harmonySymbols must be an explicit boolean.');
  validateCompositionV3(composition);
  if(composition.events.length>65536)throw new Error('Full-score ABC exceeds 65,536 source events; nothing was omitted.');
  const eventsByVoice=new Map();for(const event of composition.events){const list=eventsByVoice.get(event.voiceId)||[];list.push(event);eventsByVoice.set(event.voiceId,list);}
  const end=read(composition.durationBeats),zero=q(0),boundaries=new Map([[key(zero),zero],[key(end),end]]),bars=new Set();
  const meters=new Map(composition.meterMap.map(m=>[key(read(m.atBeat)),m])),tempos=new Map(composition.tempoMap.map(t=>[key(read(t.atBeat)),t]));
  for(const tempo of composition.tempoMap){if(!Number.isInteger(tempo.bpm))throw new Error('Full-score ABC qualification currently requires integer BPM; the original decimal tempo is not rounded.');boundaries.set(key(read(tempo.atBeat)),read(tempo.atBeat));}
  for(const [i,m] of composition.meterMap.entries()){
    const limit=read(composition.meterMap[i+1]?.atBeat||composition.durationBeats);let at=read(m.atBeat);boundaries.set(key(at),at);
    while(cmp(at,limit)<0){at=add(at,q(BigInt(m.numerator)*4n,m.denominator));if(cmp(at,limit)<=0){boundaries.set(key(at),at);bars.add(key(at));}if(boundaries.size>16384)throw new Error('Full-score ABC exceeds 16,384 boundaries; nothing was shortened.');}
  }
  // Opt-in only: split at exact harmony boundaries, retaining legacy bytes by default.
  const harmony=harmonySymbols?[...composition.harmony].sort((a,b)=>cmp(read(a.startBeat),read(b.startBeat))||a.id.localeCompare(b.id)):[];
  for(const h of harmony){
    if(/[\r\n\u0000-\u001f\u007f"\\]/.test(h.symbol))throw new Error(`Harmony ${h.id} cannot be quoted exactly in ABC; no symbol was replaced.`);
    const start=read(h.startBeat),stop=add(start,read(h.durationBeats));boundaries.set(key(start),start);boundaries.set(key(stop),stop);
  }
  if(boundaries.size>16384)throw new Error('Full-score ABC exceeds 16,384 boundaries; nothing was shortened.');
  const ordered=[...boundaries.values()].sort(cmp),lanes=[];
  const cutsBetween=(from,to)=>{let low=0,high=ordered.length;while(low<high){const mid=(low+high)>>>1;if(cmp(ordered[mid],from)<=0)low=mid+1;else high=mid;}const cuts=[];for(let i=low;i<ordered.length&&cmp(ordered[i],to)<0;i++)cuts.push(ordered[i]);cuts.push(to);return cuts;};
  for(const part of composition.parts){
    const groups=composition.voices.filter(v=>v.partId===part.id).map(voice=>{
      const events=[...(eventsByVoice.get(voice.id)||[])].sort((a,b)=>cmp(read(a.startBeat),read(b.startBeat))||a.id.localeCompare(b.id));
      if(!events.length)return null;
      let stop=read(events[0].startBeat);
      for(const e of events){if(cmp(read(e.startBeat),stop)<0)throw new Error(`Overlapping events in voice ${voice.id} cannot be serialized without an explicit voice split.`);stop=add(read(e.startBeat),read(e.durationBeats));}
      return {voice,events,start:read(events[0].startBeat),end:stop};
    }).filter(Boolean).sort((a,b)=>cmp(a.start,b.start)||a.voice.id.localeCompare(b.voice.id));
    const partLanes=[];
    for(const group of groups){
      let lane=partLanes.find(l=>cmp(l.end,group.start)<=0);
      if(!lane){lane={part,groups:[],events:[],end:zero};partLanes.push(lane);}
      lane.groups.push(group);lane.events.push(...group.events);lane.end=group.end;
    }
    lanes.push(...partLanes);
  }
  if(!lanes.length||lanes.length>64)throw new Error('Full-score ABC requires between one and 64 explicit non-overlapping lanes; no lane was dropped.');
  const first=composition.meterMap[0],lines=['X:1',`T:${clean(composition.title)} - complete score (experimental conditioning)`,`M:${first.numerator}/${first.denominator}`,'L:1/4',`Q:1/4=${composition.tempoMap[0].bpm}`,'K:C'];
  const lineage=[],percussionMappings=[],tracks=[],harmonyLineage=[];let harmonyIndex=0;
  for(const [index,lane] of lanes.entries()){
    const trackId=`F${index+1}`,percussion=lane.part.kind==='percussion',body=[];let cursor=zero,segmentIndex=0;
    lines.push(`V:${trackId} name="${clean(lane.part.name)} ${index+1}"${percussion?' clef=perc':''}`);
    lines.push(`[V:${trackId}]`);if(percussion)lines.push('%%MIDI channel 10');
    const emit=(from,to,event,tiedToNext=false)=>{
      let at=from;const cuts=cutsBetween(from,to);
      let pitches=[];
      if(event?.kind==='note')pitches=[event.midi];
      if(event?.kind==='chord')pitches=[...event.pitchesMidi];
      if(event?.kind==='percussion'){const mapping=fullScorePercussionPitch(event);pitches=[mapping.midi];percussionMappings.push({eventId:event.id,...mapping});}
      for(const cut of cuts){
        const k=key(at);if(cmp(at,zero)>0){if(bars.has(k))body.push('|');const m=meters.get(k);if(m)body.push(`[M:${m.numerator}/${m.denominator}]`);const t=tempos.get(k);if(t)body.push(`[Q:1/4=${t.bpm}]`);}
        const duration=sub(cut,at),symbol=!pitches.length?'z':pitches.length===1?pitch(pitches[0]):`[${pitches.map(pitch).join('')}]`;
        if(harmonySymbols&&index===0&&harmony.length){
          while(harmonyIndex<harmony.length&&cmp(at,add(read(harmony[harmonyIndex].startBeat),read(harmony[harmonyIndex].durationBeats)))>=0)harmonyIndex++;
          const candidate=harmony[harmonyIndex],h=candidate&&cmp(read(candidate.startBeat),at)<=0?candidate:null;
          // Explicit N.C. segments delimit genuine source gaps; they are not invented harmony.
          body.push(`"${h?h.symbol:'N.C.'}"`);
          harmonyLineage.push({trackId,segmentIndex,sourceHarmonyId:h?.id??null,occurrenceId:h?.occurrenceId??null,symbol:h?.symbol??null,notationSymbol:h?.symbol??'N.C.',startBeat:publicQ(at),durationBeats:publicQ(duration),sourceStartBeat:h?{...h.startBeat}:null,sourceDurationBeats:h?{...h.durationBeats}:null,syntheticNoChord:!h});
        }
        body.push(`${symbol}${length(duration)}${pitches.length&&(cmp(cut,to)<0||tiedToNext)?'-':''}`);
        lineage.push({trackId,partId:lane.part.id,segmentIndex:segmentIndex++,sourceEventId:event?.id??null,sourceVoiceId:event?.voiceId??null,occurrenceId:event?.occurrenceId??null,sourceKind:event?.kind??null,startBeat:publicQ(at),durationBeats:publicQ(duration),pitchesMidi:pitches,padding:!event});
        if(lineage.length>65536)throw new Error('Full-score ABC exceeds 65,536 exact notation segments.');at=cut;
      }
    };
    for(const [i,event] of lane.events.entries()){
      const start=read(event.startBeat),stop=add(start,read(event.durationBeats));if(cmp(start,cursor)>0)emit(cursor,start,null);
      const next=lane.events[i+1];emit(start,stop,event,Boolean(event.tieGroupId&&next?.tieGroupId===event.tieGroupId));cursor=stop;
    }
    if(cmp(cursor,end)<0)emit(cursor,end,null);lines.push(`${body.join(' ')} |]`);
    tracks.push({trackId,partId:lane.part.id,percussion,sourceVoiceIds:lane.groups.map(g=>g.voice.id),sourceEventIds:lane.events.map(e=>e.id)});
  }
  const represented=new Set(lineage.map(s=>s.sourceEventId).filter(Boolean));
  if(represented.size!==composition.events.length||composition.events.some(e=>!represented.has(e.id)))throw new Error('Full-score event coverage is incomplete; the projection was rejected.');
  const representedHarmony=new Set(harmonyLineage.map(segment=>segment.sourceHarmonyId).filter(Boolean));
  if(harmonySymbols&&harmony.some(h=>!representedHarmony.has(h.id)))throw new Error('Full-score harmony coverage is incomplete; no symbol was dropped.');
  return {text:`${lines.join('\n')}\n`,lineage,tracks,percussionMappings,barCount:bars.size,...(harmonySymbols?{harmonyLineage,harmonyPolicy:'exact_symbols_on_first_lane_with_explicit_no_chord_gaps'}:{})};
}
