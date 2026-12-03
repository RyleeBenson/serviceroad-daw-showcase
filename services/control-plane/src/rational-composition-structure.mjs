import { compositionSourcePlan, createCompositionSourceDerivation } from './composition-authority.mjs';
import {HttpError,sha256Hex,stableJson} from './domain.mjs';
import {assembleCompositionV3,unitFromComposition,validateCompositionV3} from './composition-v3.mjs';
import {effectiveMusicalPlan} from './musical-plan-sections.mjs';
import {validateMusicalPlan} from './musical-plan.mjs';
import {validateCompositionSourceLocks} from './composition-source-locks.mjs';
import {compileCompositionBoundaryReceipts} from './composition-boundary-receipts.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {reconcileVocalAlignment} from './vocal-alignment.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {midiRational,midiAdd,midiSub,midiMul,midiDiv,midiCmp} from './composition-timing.mjs';

const fail=message=>{throw new HttpError(409,'invalid_rational_structure',message);};
const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value);
const rational=value=>midiRational(value);
const pub=value=>{const n=Number(value.n),d=Number(value.d);if(!Number.isSafeInteger(n)||!Number.isSafeInteger(d))fail('Structural timing exceeds exact safe rational storage.');return {n,d};};
const add=(a,b)=>pub(midiAdd(rational(a),rational(b)));
const sub=(a,b)=>pub(midiSub(rational(a),rational(b)));
const mul=(a,n)=>pub(midiMul(rational(a),{n:BigInt(n),d:1n}));
const cmp=(a,b)=>midiCmp(rational(a),rational(b));
const zero={n:0,d:1};
const fields=['type','action','sourceOccurrenceId','targetOccurrenceId','newOccurrenceId','occurrenceOrder','repeatCount','transitionIntent','endingIntent'];

export function validateRationalStructureCommand(command){
  if(!command||typeof command!=='object'||Array.isArray(command)||Object.keys(command).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(command,key)))fail('Structural commands need the complete explicit typed scope.');
  if(command.type!=='edit_rational_structure'||!['insert','replace','extend','reorder'].includes(command.action))fail('Unsupported structural operation.');
  for(const key of ['sourceOccurrenceId','targetOccurrenceId','newOccurrenceId'])if(command[key]!==null&&!id(command[key]))fail('Structural targets must be stable exact occurrence IDs or null.');
  if(!Array.isArray(command.occurrenceOrder)||command.occurrenceOrder.length>128||command.occurrenceOrder.some(value=>!id(value))||new Set(command.occurrenceOrder).size!==command.occurrenceOrder.length)fail('Occurrence order must contain unique bounded identities.');
  if(!Number.isSafeInteger(command.repeatCount)||command.repeatCount<1||command.repeatCount>8)fail('Repeat count must be an integer from one through eight.');
  for(const key of ['transitionIntent','endingIntent'])if(typeof command[key]!=='string'||!command[key].trim()||command[key].length>2000)fail('Declare the intended new transitions and ending explicitly.');
  const {action,sourceOccurrenceId:source,targetOccurrenceId:target,newOccurrenceId:created,occurrenceOrder:order,repeatCount:count}=command;
  if(action==='reorder'&&(!order.length||source!==null||target!==null||created!==null||count!==1))fail('Reorder requires only the complete occurrence permutation.');
  if(action==='insert'&&(!source||!created||order.length||count!==1))fail('Insert explicitly copies one existing occurrence into a new identity.');
  if(action==='replace'&&(!source||!target||source===target||created!==null||order.length||count!==1))fail('Replace names distinct existing source and destination occurrences.');
  if(action==='extend'&&(!target||source!==null||created!==null||order.length||count<2))fail('Extend explicitly repeats the target occurrence two through eight times.');
  return clone(command);
}
export function rationalStructureCommandSchema(){
  const text={type:'string',minLength:1,maxLength:2000},identifier={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$'},nullableId={...identifier,type:['string','null']};
  const properties={type:{type:'string',enum:['edit_rational_structure']},action:{type:'string',enum:['insert','replace','extend','reorder']},sourceOccurrenceId:nullableId,targetOccurrenceId:nullableId,newOccurrenceId:nullableId,occurrenceOrder:{type:'array',items:identifier,maxItems:128},repeatCount:{type:'integer',minimum:1,maximum:8},transitionIntent:text,endingIntent:text};
  return {type:'object',additionalProperties:false,properties,required:Object.keys(properties)};
}
function assertSupportedAnchors(document){
  if(document.arrangement?.clips?.length)fail('Structural editing with recorded clips requires a qualified beat/frame anchor policy. The original arrangement is unchanged.');
  if(document.sectionInstances?.length||document.sectionDefinitions?.length)fail('This structural adapter requires a rational Song without linked legacy section-grid anchors.');
  if(document.rootDependencies?.authorities.some(authority=>authority.mode!=='score_authoritative'||authority.bounds!==null))fail('Audio or frame-bounded authority needs an explicit structural reconciliation policy.');
  if(document.rootDependencies?.dependencies.some(dependency=>!dependency.id.startsWith('required:')&&['processing_graph','effect','recording','export_policy'].includes(dependency.kind)))fail('Saved processing, automation, recording or export policies need a qualified structural anchor adapter.');
  if(document.musicalPlan.deferredLyrics?.length)fail('Resolve or separately reconcile deferred lyric section scopes before structural editing.');
}
function localMap(map,occurrence,{groove=false}={}){
  const start=occurrence.startBeat,end=add(start,occurrence.durationBeats);
  const inherited=map.filter(point=>cmp(point.atBeat,start)<=0).at(-1);
  if(groove&&inherited){
    const pair=midiMul(rational(inherited.subdivisionBeats),{n:2n,d:1n});
    if(midiDiv(rational(sub(start,inherited.atBeat)),pair).d!==1n)fail('Moving an occurrence across a partial swing pair requires explicit groove-phase reconciliation.');
  }
  const first=inherited?{...clone(inherited),atBeat:zero}:groove?{atBeat:zero,subdivisionBeats:{n:1,d:2},longShortRatio:{n:1,d:1}}:null;
  if(first)delete first.occurrenceId;
  return [...(first?[first]:[]),...map.filter(point=>cmp(point.atBeat,start)>0&&cmp(point.atBeat,end)<0).map(point=>{const next={...clone(point),atBeat:sub(point.atBeat,start)};delete next.occurrenceId;return next;})];
}
function renamedUnit(unit,destination,{copyIndex=0,replace=false,offset=zero}={}){
  const source=unit.occurrenceId,identity=value=>{
    if(typeof value!=='string'||!value.startsWith(`${source}:`))fail('Every copied event/voice/group must retain its source occurrence identity.');
    if(!copyIndex&&!replace&&source===destination)return value;
    if(value===`${source}:entry`&&!copyIndex)return `${destination}:entry`;
    const result=`${destination}:${replace?'replacement:':copyIndex?`repeat-${copyIndex}:`:''}${value.slice(source.length+1)}`;
    if(!id(result))fail('A copied event identity exceeds the canonical bound.');return result;
  };
  const voiceIdentity=value=>copyIndex?value:identity(value);
  return {...clone(unit),occurrenceId:destination,
    voices:unit.voices.map(voice=>({...clone(voice),id:voiceIdentity(voice.id)})),
    events:unit.events.map(event=>({...clone(event),id:identity(event.id),voiceId:voiceIdentity(event.voiceId),startBeat:add(offset,event.startBeat),...(event.tieGroupId?{tieGroupId:identity(event.tieGroupId)}:{}),...(event.tuplet?{tuplet:{...clone(event.tuplet),groupId:identity(event.tuplet.groupId)}}:{})})),
    harmony:unit.harmony.map(item=>({...clone(item),id:identity(item.id),startBeat:add(offset,item.startBeat)})),
    motifs:unit.motifs.map(item=>({...clone(item),startBeat:add(offset,item.startBeat),...(copyIndex?{relation:'repeat'}:{}),eventIds:item.eventIds.map(identity)})),
    grooveMap:unit.grooveMap.map(item=>({...clone(item),startBeat:add(offset,item.startBeat)}))};
}
/** A source-free score adapter for explicit copy/repeat structure. It never
 * invents musical events, stretches a recording, or changes supplied lyric text. */
export function compileRationalStructureEdit({document,command:raw,baseRevisionId,references=[]}){
  const command=validateRationalStructureCommand(raw),score=document?.composition;
  if(!baseRevisionId||score?.schemaVersion!==3)fail('Structural editing requires a saved canonical v3 Song.');
  validateCompositionV3(score);assertSupportedAnchors(document);
  if(stableJson(effectiveMusicalPlan(document.musicalPlan))!==stableJson(effectiveMusicalPlan(compositionSourcePlan(score).musicalPlan)))fail('Reconcile changed Plan intent with the current score before structural editing.');
  const original=clone(document.musicalPlan),byId=new Map(original.occurrences.map(occurrence=>[occurrence.id,occurrence]));
  for(const target of [command.sourceOccurrenceId,command.targetOccurrenceId].filter(Boolean))if(!byId.has(target))fail('A structural target is absent from the original composition.');
  let layout=original.occurrences.map(occurrence=>({id:occurrence.id,sourceId:occurrence.id,copies:1,replace:false}));
  if(command.action==='reorder'){
    if(command.occurrenceOrder.length!==layout.length||command.occurrenceOrder.some(value=>!byId.has(value)))fail('Reorder must preserve every existing occurrence exactly once.');
    if(stableJson(command.occurrenceOrder)===stableJson(layout.map(item=>item.id)))fail('Reorder does not change the Song.');
    layout=command.occurrenceOrder.map(id=>({id,sourceId:id,copies:1,replace:false}));
  }else if(command.action==='insert'){
    if(byId.has(command.newOccurrenceId))fail('The inserted occurrence identity already exists.');
    const position=command.targetOccurrenceId?layout.findIndex(item=>item.id===command.targetOccurrenceId):layout.length;
    layout.splice(position,0,{id:command.newOccurrenceId,sourceId:command.sourceOccurrenceId,copies:1,replace:false});
  }else if(command.action==='replace'){
    layout=layout.map(item=>item.id===command.targetOccurrenceId?{...item,sourceId:command.sourceOccurrenceId,replace:true}:item);
  }else layout.find(item=>item.id===command.targetOccurrenceId).copies=command.repeatCount;
  if(layout.length>128)fail('The structural result exceeds 128 occurrences.');
  const musical=clone(original),units=[],lineage=[],oldNext=new Map(original.occurrences.map((occurrence,i)=>[occurrence.id,original.occurrences[i+1]?.id??null]));
  musical.occurrences=[];musical.tempoMap=[];musical.meterMap=[];if(original.grooveMap)musical.grooveMap=[];
  let cursor=zero;
  for(const [index,item] of layout.entries()){
    const source=byId.get(item.sourceId),duration=mul(source.durationBeats,item.copies),following=layout[index+1]?.id??null;
    const occurrence={...clone(source),id:item.id,startBeat:cursor,durationBeats:duration};
    if(item.sourceId!==item.id||oldNext.get(item.id)!==following||item.copies>1)occurrence.transitionIntent=command.transitionIntent;
    musical.occurrences.push(occurrence);
    const sourceUnit=unitFromComposition(score,score.occurrences.find(value=>value.id===item.sourceId));
    sourceUnit.grooveMap=localMap(score.grooveMap,source,{groove:true}).map(({atBeat,...value})=>({...value,startBeat:atBeat}));
    let unit=renamedUnit(sourceUnit,item.id,{replace:item.replace});
    delete unit.transition;delete unit.ending;
    for(let copy=1;copy<item.copies;copy++){
      const extension=renamedUnit(sourceUnit,item.id,{copyIndex:copy,offset:mul(source.durationBeats,copy)});
      for(const key of ['events','harmony','motifs','grooveMap'])unit[key].push(...extension[key]);
    }
    for(let copy=0;copy<item.copies;copy++){
      const offset=add(cursor,mul(source.durationBeats,copy));
      for(const key of ['tempoMap','meterMap',...(original.grooveMap?['grooveMap']:[])])for(const point of localMap(original[key],source,{groove:key==='grooveMap'}))musical[key].push({...clone(point),atBeat:add(offset,point.atBeat)});
      const eventCopy=renamedUnit(sourceUnit,item.id,{replace:item.replace,copyIndex:copy,offset:mul(source.durationBeats,copy)});
      lineage.push(...eventCopy.events.map((event,eventIndex)=>({eventId:event.id,sourceEventId:sourceUnit.events[eventIndex].id,sourceOccurrenceId:item.sourceId,occurrenceId:item.id,copyIndex:copy})));
    }
    units.push(unit);cursor=add(cursor,duration);
  }
  // Remove redundant map resets so unchanged boundaries keep their exact timing context.
  for(const key of ['tempoMap','meterMap',...(musical.grooveMap?['grooveMap']:[])])musical[key]=musical[key].filter((point,index,map)=>index===0||stableJson(Object.fromEntries(Object.entries(point).filter(([key])=>key!=='atBeat')))!==stableJson(Object.fromEntries(Object.entries(map[index-1]).filter(([key])=>key!=='atBeat'))));
  const remapPlacements=placements=>layout.flatMap(item=>{
    const source=byId.get(item.sourceId),target=musical.occurrences.find(value=>value.id===item.id);
    return Array.from({length:item.copies},(_,copy)=>placements.filter(placement=>placement.occurrenceId===item.sourceId).map(placement=>{
      const delta=sub(add(target.startBeat,mul(source.durationBeats,copy)),source.startBeat);
      return {...clone(placement),occurrenceId:item.id,startBeat:add(placement.startBeat,delta),...(placement.endBeat?{endBeat:add(placement.endBeat,delta)}:{})};
    })).flat();
  });
  for(const lyric of musical.lyrics){lyric.placements=remapPlacements(lyric.placements);if(!lyric.placements.length)fail('This replacement removes all placements of supplied lyrics. Preserve or explicitly revise their placement first.');}
  for(const use of musical.referenceUses??[])if(use.placements){use.placements=remapPlacements(use.placements);if(use.exact&&!use.placements.length)fail('This replacement removes a protected exact source placement.');}
  const final=layout.at(-1),finalId=final.id;
  musical.ending={occurrenceId:finalId,intent:finalId===original.ending.occurrenceId&&final.sourceId===finalId&&final.copies===1&&!final.replace?original.ending.intent:command.endingIntent};
  for(const [index,unit] of units.entries()){
    const following=units[index+1];
    if(following)unit.transition={toOccurrenceId:following.occurrenceId,eventIds:[]};
    else unit.ending={intent:musical.ending.intent,eventIds:[]};
  }
  // A copied motif retains its actual written notes. Existing return/introduction
  // ordering is never relabelled to force a reordered score through validation.
  const introduced=new Set();
  for(const [index,unit] of units.entries())for(const placement of unit.motifs){
    const item=layout[index],copied=item.sourceId!==item.id||item.replace;
    if(copied&&placement.relation==='introduce'&&introduced.has(placement.motifId))placement.relation='repeat';
    introduced.add(placement.motifId);
  }
  musical.durationSeconds=musical.tempoMap.reduce((seconds,point,index)=>seconds+Number(sub(musical.tempoMap[index+1]?.atBeat??cursor,point.atBeat).n)/Number(sub(musical.tempoMap[index+1]?.atBeat??cursor,point.atBeat).d)*60/point.bpm,0);
  const planDocument={...clone(compositionSourcePlan(score)),musicalPlan:musical};
  delete planDocument.production;delete planDocument.composition;delete planDocument.rootDependencies;
  validateMusicalPlan(musical);
  const planSha256=hash(planDocument),runId=`structural:${hash({base:hash(score),command}).slice(0,32)}`;
  for(const unit of units)Object.assign(unit,{schemaVersion:1,runId,planRevisionId:baseRevisionId,planSha256});
  const bounded=compileCompositionBoundaryReceipts({planDocument,units});
  const sourceDerivation=score.provenance.draftAuthority?createCompositionSourceDerivation({sourceComposition:score,baseRevisionId,command,planDocument}):null;
  const composition=assembleCompositionV3({...(sourceDerivation?{draftAuthority:score.provenance.draftAuthority,planningReceipt:score.provenance.planningReceipt,sourceDerivation,...(score.provenance.extensionProof?{extensionProof:score.provenance.extensionProof}:{})}:{}),planDocument,planRevisionId:baseRevisionId,planSha256,runId,referenceSetSha256:score.provenance.referenceSetSha256??null,units:bounded.compiledUnits,title:score.title,reviewState:'review_required'});
  validateCompositionSourceLocks(composition,musical,references);
  const afterDocument={...clone(document),musicalPlan:musical,composition};
  if(document.vocalAlignment)afterDocument.vocalAlignment=reconcileVocalAlignment(document,afterDocument);
  supersedeAppliedProduction(document,afterDocument,{baseRevisionId});
  assertSongRevisionPreservation(document,afterDocument);
  return {afterDocument,command,lineage,reconciliation:{kind:'explicit_existing_material_structure',beforeCompositionHash:hash(score),afterCompositionHash:hash(composition),planSha256,boundaryAudit:bounded.audit}};
}
