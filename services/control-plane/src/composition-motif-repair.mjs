import {sha256Hex,stableJson} from './domain.mjs';
import * as compositionV3 from './composition-v3.mjs';

const motifRelations=Object.freeze(['introduce','repeat','return','variation','development']);

function repairError(message){throw Object.assign(new Error(message),{code:'invalid_motif_repair'});}
function isRecord(value){return Boolean(value)&&typeof value==='object'&&!Array.isArray(value);}
function assertExactKeys(value,keys,label){
  if(!isRecord(value))repairError(`${label} must be an object.`);
  const actual=Object.keys(value).sort(),expected=[...keys].sort();
  if(actual.length!==expected.length||actual.some((key,index)=>key!==expected[index]))repairError(`${label} must contain exactly: ${expected.join(', ')}.`);
}
function gcd(a,b){a=a<0n?-a:a;b=b<0n?-b:b;while(b)[a,b]=[b,a%b];return a||1n;}
function rational(value,label){
  assertExactKeys(value,['n','d'],label);
  if(!Number.isSafeInteger(value.n)||value.n<0||!Number.isSafeInteger(value.d)||value.d<1)repairError(`${label} must be a non-negative exact rational beat.`);
  const numerator=BigInt(value.n),denominator=BigInt(value.d),divisor=gcd(numerator,denominator);
  const n=numerator/divisor,d=denominator/divisor;
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))repairError(`${label} exceeds safe rational storage.`);
  return{n:Number(n),d:Number(d)};
}
function addBeats(left,right,label){
  const a=rational(left,`${label}.left`),b=rational(right,`${label}.right`);
  const numerator=BigInt(a.n)*BigInt(b.d)+BigInt(b.n)*BigInt(a.d),denominator=BigInt(a.d)*BigInt(b.d),divisor=gcd(numerator,denominator);
  const n=numerator/divisor,d=denominator/divisor;
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))repairError(`${label} exceeds safe rational storage.`);
  return{n:Number(n),d:Number(d)};
}
function compareBeats(left,right){
  const a=rational(left,'startBeat'),b=rational(right,'startBeat'),l=BigInt(a.n)*BigInt(b.d),r=BigInt(b.n)*BigInt(a.d);
  return l<r?-1:l>r?1:0;
}
function beatKey(value,label){const normalized=rational(value,label);return`${normalized.n}/${normalized.d}`;}
function planOf(planDocument){
  if(!isRecord(planDocument))repairError('A reviewed Plan document is required.');
  const plan=planDocument.musicalPlan??planDocument;
  if(!isRecord(plan)||!Array.isArray(plan.occurrences)||!Array.isArray(plan.parts))repairError('The reviewed Plan must include ordered occurrences and parts.');
  return plan;
}
function concisePalette(palette){
  if(palette==null)return null;
  if(!isRecord(palette))repairError('The shared palette must be an object when supplied.');
  const selected=(palette.motifs??[]).map(item=>({
    id:item.id,
    ...(typeof item.description==='string'?{description:item.description}:{}),
    ...(Array.isArray(item.pitchesMidi)?{pitchesMidi:[...item.pitchesMidi]}:{}),
    ...(Array.isArray(item.rhythmBeats)?{rhythmBeats:structuredClone(item.rhythmBeats)}:{})
  }));
  return{
    motifs:selected,
    ...(typeof palette.developmentStrategy==='string'?{developmentStrategy:palette.developmentStrategy}:{})
  };
}

function placementKey(occurrenceId,motifId,startBeat){return`${occurrenceId}\u0000${motifId}\u0000${beatKey(startBeat,'motif startBeat')}`;}
function chronologicalPlacements(placements){
  const ordered=[...placements].sort((a,b)=>compareBeats(a.globalStartBeat,b.globalStartBeat)||a.motifId.localeCompare(b.motifId));
  const earlierByMotif=new Map(),issues=[];
  for(const placement of ordered){
    const earlier=earlierByMotif.get(placement.motifId)??[];
    if(placement.relation==='introduce'&&earlier.length){
      issues.push({code:'repeated_introduction',message:`Motif ${placement.motifId} is introduced after its first placement.`,occurrenceId:placement.occurrenceId,motifId:placement.motifId,startBeat:placement.localStartBeat,globalStartBeat:placement.globalStartBeat,relation:placement.relation});
    }else if(placement.relation!=='introduce'&&!earlier.length){
      issues.push({code:'missing_introduction',message:`Motif ${placement.motifId} uses ${placement.relation} before an earlier placement.`,occurrenceId:placement.occurrenceId,motifId:placement.motifId,startBeat:placement.localStartBeat,globalStartBeat:placement.globalStartBeat,relation:placement.relation});
    }
    earlier.push(placement);earlierByMotif.set(placement.motifId,earlier);
  }
  return{ordered,issues};
}

function collectPlacements({plan,originalUnits}){
  const occurrenceById=new Map();
  for(const [index,occurrence]of plan.occurrences.entries()){
    if(!isRecord(occurrence)||typeof occurrence.id!=='string'||occurrenceById.has(occurrence.id))repairError('Plan occurrences must have unique IDs.');
    occurrenceById.set(occurrence.id,{...occurrence,index});
  }
  const plannedMotifs=new Map((plan.motifs??[]).map(motif=>[motif.id,motif]));
  const seenOccurrences=new Set(),placements=[];
  for(const unit of originalUnits){
    if(!isRecord(unit)||typeof unit.occurrenceId!=='string'||seenOccurrences.has(unit.occurrenceId))repairError('Original units must have unique occurrence IDs.');
    const occurrence=occurrenceById.get(unit.occurrenceId);
    if(!occurrence)repairError(`Unit ${unit.occurrenceId} is not in the reviewed Plan.`);
    if(!Array.isArray(unit.motifs)||!Array.isArray(unit.events))repairError(`Unit ${unit.occurrenceId} must include motif receipts and authored events.`);
    seenOccurrences.add(unit.occurrenceId);
    const eventsById=new Map(unit.events.map(event=>[event?.id,event]));
    const seenKeys=new Set();
    for(const motif of unit.motifs){
      if(!isRecord(motif)||typeof motif.motifId!=='string'||!Array.isArray(motif.eventIds))repairError(`Unit ${unit.occurrenceId} contains an incomplete motif receipt.`);
      const planned=plannedMotifs.get(motif.motifId);
      if(!planned)repairError(`Motif ${motif.motifId} is not declared in the reviewed Plan.`);
      const localStartBeat=rational(motif.startBeat,`motif ${motif.motifId} startBeat`);
      const key=placementKey(unit.occurrenceId,motif.motifId,localStartBeat);
      if(seenKeys.has(key))repairError(`Unit ${unit.occurrenceId} contains a duplicate exact motif placement key.`);
      seenKeys.add(key);
      const linkedEvents=motif.eventIds.map(eventId=>{
        const event=eventsById.get(eventId);
        if(!event)repairError(`Motif ${motif.motifId} references missing event ${eventId}.`);
        return{
          eventId:event.id,partId:event.partId,voiceId:event.voiceId,kind:event.kind,
          localStartBeat:rational(event.startBeat,`event ${event.id} startBeat`),
          globalStartBeat:addBeats(occurrence.startBeat,event.startBeat,`event ${event.id} global start`),
          durationBeats:rational(event.durationBeats,`event ${event.id} durationBeats`),
          ...(event.kind==='note'?{midi:event.midi}:{}),
          ...(event.kind==='chord'?{pitchesMidi:[...event.pitchesMidi]}:{}),
          ...(event.kind==='percussion'?{...(event.hitName?{hitName:event.hitName}:{}),...(event.hitMidi!=null?{hitMidi:event.hitMidi}:{})}:{})
        };
      });
      placements.push({
        occurrenceId:occurrence.id,occurrenceName:occurrence.name,occurrenceIndex:occurrence.index,
        occurrenceStartBeat:rational(occurrence.startBeat,`occurrence ${occurrence.id} startBeat`),
        occurrenceDurationBeats:rational(occurrence.durationBeats,`occurrence ${occurrence.id} durationBeats`),
        motifId:motif.motifId,motifDescription:typeof planned.description==='string'?planned.description:'',
        localStartBeat,globalStartBeat:addBeats(occurrence.startBeat,localStartBeat,`motif ${motif.motifId} global start`),
        durationBeats:rational(motif.durationBeats,`motif ${motif.motifId} durationBeats`),relation:motif.relation,
        recurringIdeaDeclared:(occurrence.recurringIdeaIds??[]).includes(motif.motifId),linkedEvents
      });
    }
  }
  return placements;
}

const correctionSchema={
  type:'object',
  properties:{
    originalUnitsSha256:{type:'string'},
    corrections:{
      type:'array',
      items:{
        type:'object',
        properties:{
          occurrenceId:{type:'string'},
          motifId:{type:'string'},
          startBeat:{type:'object',properties:{n:{type:'integer',minimum:0},d:{type:'integer',minimum:1}},required:['n','d'],additionalProperties:false},
          fromRelation:{type:'string',enum:motifRelations},
          toRelation:{type:'string',enum:motifRelations},
          reason:{type:'string',maxLength:4000}
        },
        required:['occurrenceId','motifId','startBeat','fromRelation','toRelation','reason'],
        additionalProperties:false
      }
    }
  },
  required:['originalUnitsSha256','corrections'],
  additionalProperties:false
};

const correctionInstructions=`Repair motif-history labels in an already-authored composition. Use musical context to choose an accurate relation for a motif placement, considering its earlier linked notes, the shared palette, the planned motif description, and ordered sections. Return only exact corrections to existing motif placements. Do not change any event, note, rhythm, duration, lyric, part, voice, reference, source lock, harmony, Plan, or ending. Do not invent placements. For each correction, copy the original relation into fromRelation and supply the exact existing occurrenceId, motifId, and local startBeat. Choose only introduce, repeat, return, variation, or development for toRelation. A corrected history must have one justified introduction and later relations with plausible musical meaning. Do not return an empty correction list; when no safe relation repair is supported by the linked musical material, the caller should retain the original run for review. Echo originalUnitsSha256 exactly.`;

/** Build a small, exact-evidence request without exposing or rewriting full occurrence units. */
export function buildCompositionMotifRepairRequest({planDocument,originalUnits,palette=null}={}){
  const plan=planOf(planDocument);
  if(!Array.isArray(originalUnits)||!originalUnits.length)repairError('Original composition units are required.');
  const planDocumentSha256=sha256Hex(stableJson(planDocument));
  const identity={runId:originalUnits[0]?.runId,planRevisionId:originalUnits[0]?.planRevisionId,planSha256:originalUnits[0]?.planSha256};
  if(typeof identity.runId!=='string'||typeof identity.planRevisionId!=='string'||identity.planSha256!==planDocumentSha256)repairError('Original units must pin one run, Plan revision, and exact reviewed Plan hash.');
  if(originalUnits.some(unit=>unit?.runId!==identity.runId||unit?.planRevisionId!==identity.planRevisionId||unit?.planSha256!==identity.planSha256))repairError('Original units must share the same run and reviewed Plan identity.');
  const placements=collectPlacements({plan,originalUnits});
  const {ordered,issues}=chronologicalPlacements(placements);
  if(!issues.length)repairError('No disputed motif-history placements require a repair.');
  const disputedKeys=issues.map(issue=>({occurrenceId:issue.occurrenceId,motifId:issue.motifId,startBeat:issue.startBeat,relation:issue.relation,code:issue.code}));
  const disputedMotifs=new Set(issues.map(issue=>issue.motifId));
  const input={
    originalUnitsSha256:sha256Hex(stableJson(originalUnits)),
    compositionIdentity:identity,
    planDocumentSha256,
    planContext:{
      style:typeof plan.style==='string'?plan.style:'',
      brief:typeof plan.brief==='string'?plan.brief:'',
      parts:plan.parts.map(part=>({id:part.id,name:part.name,kind:part.kind,role:part.role})),
      motifs:(plan.motifs??[]).map(motif=>({id:motif.id,description:typeof motif.description==='string'?motif.description:''})),
      tempoMap:structuredClone(plan.tempoMap??[]),
      meterMap:structuredClone(plan.meterMap??[]),
      ending:structuredClone(plan.ending??null)
    },
    palette:concisePalette(palette),
    orderedOccurrences:plan.occurrences.map((occurrence,index)=>({
      index,id:occurrence.id,name:occurrence.name,startBeat:occurrence.startBeat,durationBeats:occurrence.durationBeats,
      recurringIdeaIds:occurrence.recurringIdeaIds??[],harmonicIntent:occurrence.harmonicIntent??'',transitionIntent:occurrence.transitionIntent??''
    })),
    disputedKeys,
    historyError:issues.map(issue=>issue.message).join(' '),
    contestedMotifHistory:ordered.filter(placement=>disputedMotifs.has(placement.motifId))
  };
  return{instructions:correctionInstructions,input,schema:structuredClone(correctionSchema)};
}

function relationProjection(units){
  return units.map(unit=>{
    const copy=structuredClone(unit);
    for(const motif of copy.motifs??[])delete motif.relation;
    return copy;
  });
}

/** Apply only relation-field corrections, pinning the exact original units and rechecking chronology. */
export function applyCompositionMotifRepair({planDocument,originalUnits,response}={}){
  if(!Array.isArray(originalUnits)||!originalUnits.length)repairError('Original composition units are required.');
  const actualOriginalHash=sha256Hex(stableJson(originalUnits));
  assertExactKeys(response,['originalUnitsSha256','corrections'],'motif repair response');
  if(response.originalUnitsSha256!==actualOriginalHash)repairError('The motif repair response does not match the exact original units hash.');
  if(!Array.isArray(response.corrections)||response.corrections.length===0)repairError('A motif repair must contain at least one exact correction.');
  const plan=planOf(planDocument),placements=collectPlacements({plan,originalUnits}),{issues}=chronologicalPlacements(placements);
  if(!issues.length)repairError('The original units contain no disputed motif-history placements.');
  const disputedKeys=new Set(issues.map(issue=>placementKey(issue.occurrenceId,issue.motifId,issue.startBeat)));
  const allowed=new Set(motifRelations),seenCorrectionKeys=new Set(),targets=[];
  for(const [index,correction]of response.corrections.entries()){
    const label=`corrections[${index}]`;
    assertExactKeys(correction,['occurrenceId','motifId','startBeat','fromRelation','toRelation','reason'],label);
    if(typeof correction.occurrenceId!=='string'||!correction.occurrenceId||typeof correction.motifId!=='string'||!correction.motifId)repairError(`${label} requires an occurrenceId and motifId.`);
    const startBeat=rational(correction.startBeat,`${label}.startBeat`);
    if(!allowed.has(correction.fromRelation)||!allowed.has(correction.toRelation))repairError(`${label} contains a non-whitelisted motif relation.`);
    if(correction.fromRelation===correction.toRelation)repairError(`${label} is a no-op relation correction.`);
    if(typeof correction.reason!=='string'||!correction.reason.trim()||correction.reason.length>4000)repairError(`${label}.reason must be a non-empty explanation no longer than 4000 characters.`);
    const key=placementKey(correction.occurrenceId,correction.motifId,startBeat);
    if(seenCorrectionKeys.has(key))repairError(`${label} duplicates an exact occurrence/motif/startBeat correction key.`);
    if(!disputedKeys.has(key))repairError(`${label} does not target a currently disputed motif-history placement.`);
    seenCorrectionKeys.add(key);
    const matches=[];
    originalUnits.forEach((unit,unitIndex)=>{
      if(unit.occurrenceId!==correction.occurrenceId)return;
      (unit.motifs??[]).forEach((motif,motifIndex)=>{
        if(motif.motifId===correction.motifId&&beatKey(motif.startBeat,`${label} target startBeat`)===beatKey(startBeat,label))matches.push({unitIndex,motifIndex,motif});
      });
    });
    if(matches.length!==1)repairError(`${label} must target exactly one existing motif placement; found ${matches.length}.`);
    const target=matches[0];
    if(target.motif.relation!==correction.fromRelation)repairError(`${label}.fromRelation is stale; the original relation is ${target.motif.relation}.`);
    targets.push({unitIndex:target.unitIndex,motifIndex:target.motifIndex,startBeat,correction:structuredClone(correction)});
  }
  const missing=[...disputedKeys].filter(key=>!seenCorrectionKeys.has(key));
  if(missing.length)repairError(`The motif repair omitted ${missing.length} disputed placement(s).`);
  const correctedUnits=structuredClone(originalUnits);
  for(const target of targets)correctedUnits[target.unitIndex].motifs[target.motifIndex].relation=target.correction.toRelation;
  if(stableJson(relationProjection(correctedUnits))!==stableJson(relationProjection(originalUnits)))repairError('A motif repair may change only existing motif relation fields.');
  const validateHistory=compositionV3.validateCompositionUnitMotifHistoryV3;
  if(typeof validateHistory!=='function')repairError('The whole-history motif validator is not available.');
  const history=validateHistory({planDocument,units:correctedUnits});
  const correctedUnitsSha256=sha256Hex(stableJson(correctedUnits));
  const corrections=targets.map(target=>({
    ...target.correction,
    startBeat:target.startBeat
  }));
  return{
    correctedUnits,
    audit:{
      schemaVersion:1,
      originalUnitsSha256:actualOriginalHash,
      correctedUnitsSha256,
      planDocumentSha256:sha256Hex(stableJson(planDocument)),
      corrections,
      historyIssues:issues,
      establishedMotifIds:Array.isArray(history)?history:[...(history?.establishedMotifIds??[])]
    }
  };
}

function compareAppendOnlyReferences(sourceUnit,currentUnit,key,label){
  const sourceHas=Object.prototype.hasOwnProperty.call(sourceUnit,key),currentHas=Object.prototype.hasOwnProperty.call(currentUnit,key);
  if(sourceHas!==currentHas)repairError(`${label}.${key} cannot be added or removed while rebasing a saved response.`);
  if(!sourceHas)return{appended:0};
  const source=sourceUnit[key],current=currentUnit[key];
  if(source===null||current===null){
    if(source!==current)repairError(`${label}.${key} cannot change null state while rebasing a saved response.`);
    return{appended:0};
  }
  if(!isRecord(source)||!isRecord(current)||!Array.isArray(source.eventIds)||!Array.isArray(current.eventIds))repairError(`${label}.${key} must retain its original object and eventIds array.`);
  const sourceShape=structuredClone(source),currentShape=structuredClone(current);
  delete sourceShape.eventIds;delete currentShape.eventIds;
  if(stableJson(sourceShape)!==stableJson(currentShape))repairError(`${label}.${key} properties and intent must remain unchanged.`);
  if(current.eventIds.length<source.eventIds.length||source.eventIds.some((eventId,index)=>current.eventIds[index]!==eventId))repairError(`${label}.${key}.eventIds may only append references after the exact original sequence.`);
  return{appended:current.eventIds.length-source.eventIds.length};
}

/** Reuse an already-saved relation response only across exact append-only metadata repairs. */
export function rebaseCompositionMotifRepair({planDocument,sourceUnits,currentUnits,response}={}){
  const plan=planOf(planDocument);
  if(!Array.isArray(sourceUnits)||!Array.isArray(currentUnits)||sourceUnits.length!==plan.occurrences.length||currentUnits.length!==sourceUnits.length)repairError('Source and current units must each contain every reviewed Plan occurrence.');
  assertExactKeys(response,['originalUnitsSha256','corrections'],'saved motif repair response');
  const sourceUnitsSha256=sha256Hex(stableJson(sourceUnits)),currentUnitsSha256=sha256Hex(stableJson(currentUnits));
  if(response.originalUnitsSha256!==sourceUnitsSha256)repairError('The saved motif repair response does not match the exact source units hash.');
  if(!Array.isArray(response.corrections))repairError('The saved motif repair response must include its original correction list.');
  const planDocumentSha256=sha256Hex(stableJson(planDocument));
  const sourceIdentity={runId:sourceUnits[0]?.runId,planRevisionId:sourceUnits[0]?.planRevisionId,planSha256:sourceUnits[0]?.planSha256};
  const currentIdentity={runId:currentUnits[0]?.runId,planRevisionId:currentUnits[0]?.planRevisionId,planSha256:currentUnits[0]?.planSha256};
  if(typeof sourceIdentity.runId!=='string'||typeof sourceIdentity.planRevisionId!=='string'||sourceIdentity.planSha256!==planDocumentSha256)repairError('Source units must pin one exact run, Plan revision, and reviewed Plan hash.');
  if(stableJson(currentIdentity)!==stableJson(sourceIdentity))repairError('Current units must preserve the exact source run and reviewed Plan identity.');
  let appendedMotifCount=0,appendedTransitionReferenceCount=0,appendedEndingReferenceCount=0;
  const projected=structuredClone(currentUnits);
  for(const [index,source]of sourceUnits.entries()){
    const current=currentUnits[index],occurrenceId=plan.occurrences[index]?.id,label=`units[${index}]`;
    if(!isRecord(source)||!isRecord(current)||source.occurrenceId!==occurrenceId||current.occurrenceId!==occurrenceId)repairError(`${label}.occurrenceId must stay in reviewed Plan order.`);
    if(source.runId!==sourceIdentity.runId||source.planRevisionId!==sourceIdentity.planRevisionId||source.planSha256!==sourceIdentity.planSha256
      ||current.runId!==source.runId||current.planRevisionId!==source.planRevisionId||current.planSha256!==source.planSha256)repairError(`${label} must preserve the pinned run, Plan revision, and Plan hash.`);
    if(!Array.isArray(source.motifs)||!Array.isArray(current.motifs)||current.motifs.length<source.motifs.length)repairError(`${label}.motifs may only append new receipts after the complete original sequence.`);
    if(stableJson(current.motifs.slice(0,source.motifs.length))!==stableJson(source.motifs))repairError(`${label}.motifs must preserve every original receipt exactly and in order.`);
    appendedMotifCount+=current.motifs.length-source.motifs.length;
    const transition=compareAppendOnlyReferences(source,current,'transition',label),ending=compareAppendOnlyReferences(source,current,'ending',label);
    appendedTransitionReferenceCount+=transition.appended;appendedEndingReferenceCount+=ending.appended;
    projected[index].motifs=structuredClone(source.motifs);
    for(const key of ['transition','ending']){
      if(Object.prototype.hasOwnProperty.call(source,key))projected[index][key]=structuredClone(source[key]);
      else delete projected[index][key];
    }
  }
  if(stableJson(projected)!==stableJson(sourceUnits))repairError('Source and current units differ beyond appended motif receipts and append-only transition/ending event references.');
  const rebasedResponse={...structuredClone(response),originalUnitsSha256:currentUnitsSha256};
  const repaired=applyCompositionMotifRepair({planDocument,originalUnits:currentUnits,response:rebasedResponse});
  return{
    correctedUnits:repaired.correctedUnits,
    audit:{
      ...repaired.audit,
      rebaseProof:{
        sourceUnitsSha256,currentUnitsSha256,rawResponseSha256:sha256Hex(stableJson(response)),
        rebasedResponseUnitsSha256:rebasedResponse.originalUnitsSha256,
        originalCorrectionsSha256:sha256Hex(stableJson(response.corrections)),
        appendedMotifCount,appendedTransitionReferenceCount,appendedEndingReferenceCount,
        sourceProjectionSha256:sha256Hex(stableJson(projected)),
        currentProjectionMatchesSource:true
      }
    }
  };
}

/** A receipt failure never authorizes changing the musical payload. */
export function isCompositionMotifMetadataFailure(error) {
  return error?.code === 'invalid_plan' && (
    /^compositionUnit\.motifs: must realize reviewed recurring idea [A-Za-z0-9][A-Za-z0-9:_.-]{0,191}\.$/.test(error.message ?? '')
    || /^document\.composition\.motifPlacements: motif [A-Za-z0-9][A-Za-z0-9:_.-]{0,191} (?:cannot be introduced after its first placement|must have an earlier placement before (?:repeat|return|variation|development))\.$/.test(error.message ?? ''));
}
function receiptError(message, code = 'invalid_motif_receipt_repair') {
  throw Object.assign(new Error(message), { code });
}
function receiptAssert(condition, message) { if (!condition) receiptError(message); }
const receiptHash = value => sha256Hex(stableJson(value));
const receiptObject = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const receiptText = { type: 'string' };
const receiptBeat = receiptObject({ n: { type: 'integer' }, d: { type: 'integer' } });
const receiptRelations = { type: 'string', enum: motifRelations };
const receiptSource = { anyOf: [receiptObject({ occurrenceId: receiptText, motifId: receiptText, startBeat: receiptBeat, placementSha256: receiptText }), { type: 'null' }] };
const receiptRepairSchema = receiptObject({
  originalUnitsSha256: receiptText, planDocumentSha256: receiptText,
  decision: { type: 'string', enum: ['supported', 'unsupported'] }, explanation: receiptText,
  additions: { type: 'array', items: receiptObject({ motifId: receiptText, startBeat: receiptBeat, durationBeats: receiptBeat, relation: receiptRelations, eventIds: { type: 'array', items: receiptText }, sourcePlacement: receiptSource, reason: receiptText }) },
  corrections: { type: 'array', items: receiptObject({ motifId: receiptText, startBeat: receiptBeat, fromRelation: receiptRelations, toRelation: receiptRelations, sourcePlacement: receiptSource, reason: receiptText }) }
});
function receiptRepairContext({ planDocument, originalUnits, targetOccurrenceId }) {
  const plan = planOf(planDocument), planDocumentSha256 = receiptHash(planDocument);
  receiptAssert(Array.isArray(originalUnits) && originalUnits.length > 0, 'An exact authored prefix is required.');
  const target = originalUnits.at(-1), occurrence = plan.occurrences[originalUnits.length - 1];
  receiptAssert(target?.occurrenceId === targetOccurrenceId && occurrence?.id === targetOccurrenceId, 'Only the last authored unit in Plan order may receive motif metadata.');
  const identity = { runId: target.runId, planRevisionId: target.planRevisionId, planSha256: target.planSha256 };
  receiptAssert(typeof identity.runId === 'string' && typeof identity.planRevisionId === 'string' && identity.planSha256 === planDocumentSha256, 'The original unit must match its exact Plan identity.');
  receiptAssert(originalUnits.every((unit, index) => unit?.occurrenceId === plan.occurrences[index]?.id && Object.entries(identity).every(([key,value]) => unit[key] === value)), 'The prefix must retain one exact run, Plan and occurrence order.');
  if (originalUnits.length > 1) compositionV3.validateCompositionUnitMotifHistoryV3({ planDocument, units: originalUnits.slice(0, -1) });
  receiptAssert(Array.isArray(target.motifs) && Array.isArray(target.events), 'The failed unit must retain its authored events and motif receipts.');
  const placements = collectPlacements({ plan, originalUnits }), { issues } = chronologicalPlacements(placements);
  receiptAssert(issues.every(issue => issue.occurrenceId === targetOccurrenceId), 'A correction cannot alter prior motif history.');
  const missing = (occurrence.recurringIdeaIds ?? []).filter(id => !target.motifs.some(motif => motif.motifId === id));
  if (!missing.length && !issues.length) return null;
  const events = new Map();
  for (const event of target.events) {
    receiptAssert(typeof event.id === 'string' && event.id.startsWith(`${targetOccurrenceId}:`) && !events.has(event.id), 'The target must contain unique local authored event identities.');
    events.set(event.id, event);
  }
  const sources = [];
  for (const unit of originalUnits) for (const placement of unit.motifs) {
    const sourceOccurrence = plan.occurrences.find(item => item.id === unit.occurrenceId);
    sources.push({ occurrenceId: unit.occurrenceId, motifId: placement.motifId, startBeat: rational(placement.startBeat, 'source placement start'), placementSha256: receiptHash(placement), globalStartBeat: addBeats(sourceOccurrence.startBeat, placement.startBeat, 'source global start'), placement: structuredClone(placement) });
  }
  return { plan, occurrence, target, identity, missing, issues, events, sources, placements, planDocumentSha256, originalUnitsSha256: receiptHash(originalUnits) };
}

/** One explicit model decision can add missing required receipts and fix only disputed labels. */
function buildCompositionMotifReceiptRepairRequestInternal({ planDocument, originalUnits, palette = null, targetOccurrenceId } = {}) {
  const context = receiptRepairContext({ planDocument, originalUnits, targetOccurrenceId });
  if (!context) return null;
  const { plan, occurrence, target, identity, missing, issues, placements, sources, originalUnitsSha256, planDocumentSha256 } = context;
  return {
    instructions: 'Correct only recurring-idea metadata for the supplied already-authored final unit. Return the exact response schema. Decide supported only if the existing written events support every missing required idea and every disputed history label; otherwise return unsupported, explain why, and leave both edit arrays empty. Do not infer ancestry from motif IDs, names, similar spelling or prose that merely names another motif. Compare the exact planned musical requirements with actual current events and earlier linked written material. Do not change, create, remove or retag any event, note, rest, rhythm, timing, pitch, voice, part, harmony, groove, transition, ending, Plan or source. An addition may cover only actual current-unit eventIds and only a supplied missingRequiredMotifId. Different declared ideas may share current events only when those events genuinely realize both; explain the specific rhythmic, pitch, contour or textural evidence. Event motifId is one tag and does not prohibit a second explicit receipt for the same events. A new motif identity is introduced on its first actual placement even if it develops another idea; express parent development with a separate parent receipt, never pretend the new child identity has earlier history. Each addition must use the exact earliest referenced event onset and span to the latest referenced event end. Choose introduce for first actual use, or repeat/return/variation/development for a justified later use. For non-introduce relations copy one exact earlier SAME-motif sourcePlacement key and placementSha256 from sourcePlacements; introduce uses sourcePlacement:null. Source references are comparison evidence only: never copy their eventIds into current additions. Corrections may change only relation fields on exact disputed keys, preserving their event references and bounds. Echo both hashes exactly. No correction may change a prior unit. This is written-evidence interpretation, not listening, source isolation, waveform conditioning, performance or artist approval.',
    schema: structuredClone(receiptRepairSchema),
    input: {
      repairKind: 'motif_receipts_v1', originalUnitsSha256, planDocumentSha256, compositionIdentity: identity, targetOccurrenceId,
      missingRequiredMotifIds: missing, disputedKeys: issues,
      planContext: { brief: plan.brief ?? '', style: plan.style ?? '', parts: structuredClone(plan.parts), motifs: structuredClone(plan.motifs ?? []), occurrence: structuredClone(occurrence) },
      palette: concisePalette(palette), currentEvents: structuredClone(target.events), currentMotifs: structuredClone(target.motifs),
      sourcePlacements: sources.map(({ occurrenceId, motifId, startBeat, placementSha256, globalStartBeat, placement }) => ({ occurrenceId, motifId, startBeat, placementSha256, globalStartBeat, eventIds: placement.eventIds })),
      writtenMotifHistory: placements
    }
  };
}

function applyCompositionMotifReceiptRepairInternal({ planDocument, originalUnits, targetOccurrenceId, response } = {}) {
  const context = receiptRepairContext({ planDocument, originalUnits, targetOccurrenceId });
  receiptAssert(context, 'No exact missing or disputed motif metadata remains.');
  assertExactKeys(response, ['originalUnitsSha256','planDocumentSha256','decision','explanation','additions','corrections'], 'motif receipt response');
  receiptAssert(response.originalUnitsSha256 === context.originalUnitsSha256 && response.planDocumentSha256 === context.planDocumentSha256, 'The correction must pin the exact raw candidate prefix and Plan.');
  receiptAssert(['supported','unsupported'].includes(response.decision) && typeof response.explanation === 'string' && response.explanation.trim() && response.explanation.length <= 4000 && Array.isArray(response.additions) && Array.isArray(response.corrections), 'The correction needs a bounded explicit evidence decision.');
  if (response.decision === 'unsupported') {
    receiptAssert(!response.additions.length && !response.corrections.length, 'Unsupported metadata must not contain edits.');
    receiptError(`The saved notes need musical review before their recurring-idea links can be completed: ${response.explanation}`, 'composition_motif_metadata_unsupported');
  }
  const correctedUnits = structuredClone(originalUnits), target = correctedUnits.at(-1), additions = [], corrections = [];
  const missing = new Set(context.missing), disputed = new Map(context.issues.map(issue => [placementKey(issue.occurrenceId, issue.motifId, issue.startBeat), issue]));
  const added = new Set(), changed = new Set();
  function evidence(edit, relation, startBeat) {
    receiptAssert(typeof edit.reason === 'string' && edit.reason.trim() && edit.reason.length <= 4000, 'Every metadata edit needs a bounded musical-evidence explanation.');
    receiptAssert(motifRelations.includes(relation), 'Use a supported chronological motif relation.');
    if (relation === 'introduce') { receiptAssert(edit.sourcePlacement === null, 'A first placement cannot claim earlier same-identity evidence.'); return; }
    assertExactKeys(edit.sourcePlacement, ['occurrenceId','motifId','startBeat','placementSha256'], 'source placement');
    const source = context.sources.find(item => item.occurrenceId === edit.sourcePlacement.occurrenceId && item.motifId === edit.motifId && item.motifId === edit.sourcePlacement.motifId && beatKey(item.startBeat,'source beat') === beatKey(edit.sourcePlacement.startBeat,'source beat') && item.placementSha256 === edit.sourcePlacement.placementSha256);
    const globalStart = addBeats(context.occurrence.startBeat, startBeat, 'target global start');
    receiptAssert(source && compareBeats(source.globalStartBeat, globalStart) < 0, 'Reuse evidence must identify an exact earlier actual placement of the same motif.');
  }
  for (const edit of response.additions) {
    assertExactKeys(edit, ['motifId','startBeat','durationBeats','relation','eventIds','sourcePlacement','reason'], 'motif addition');
    receiptAssert(missing.has(edit.motifId) && !added.has(edit.motifId), 'Add exactly one evidenced placement for each missing required motif.');
    const startBeat = rational(edit.startBeat,'addition start'), durationBeats = rational(edit.durationBeats,'addition duration');
    receiptAssert(durationBeats.n > 0 && Array.isArray(edit.eventIds) && edit.eventIds.length && new Set(edit.eventIds).size === edit.eventIds.length, 'An addition needs a positive span and unique authored event references.');
    const events = edit.eventIds.map(id => context.events.get(id));
    receiptAssert(events.every(Boolean), 'New receipts may reference only current-unit authored events.');
    let first = events[0].startBeat, end = addBeats(events[0].startBeat,events[0].durationBeats,'event end');
    for (const event of events) { if (compareBeats(event.startBeat,first) < 0) first = event.startBeat; const eventEnd = addBeats(event.startBeat,event.durationBeats,'event end'); if (compareBeats(eventEnd,end) > 0) end = eventEnd; }
    receiptAssert(compareBeats(startBeat,first) === 0 && compareBeats(addBeats(startBeat,durationBeats,'placement end'),end) === 0, 'New receipt bounds must match the exact linked-event span.');
    evidence(edit,edit.relation,startBeat);
    const placement = { occurrenceId: targetOccurrenceId, motifId: edit.motifId, startBeat, durationBeats, relation: edit.relation, eventIds: [...edit.eventIds] };
    target.motifs.push(placement); additions.push(structuredClone(edit)); added.add(edit.motifId);
  }
  for (const edit of response.corrections) {
    assertExactKeys(edit, ['motifId','startBeat','fromRelation','toRelation','sourcePlacement','reason'], 'motif relation correction');
    const key = placementKey(targetOccurrenceId,edit.motifId,edit.startBeat), issue = disputed.get(key);
    receiptAssert(issue && !changed.has(key) && edit.fromRelation === issue.relation && edit.toRelation !== edit.fromRelation, 'Correct only exact currently disputed relations once.');
    const placement = target.motifs.find(item => item.motifId === edit.motifId && beatKey(item.startBeat,'placement beat') === beatKey(edit.startBeat,'correction beat'));
    receiptAssert(placement && placement.relation === edit.fromRelation, 'The disputed placement changed before correction.');
    evidence(edit,edit.toRelation,edit.startBeat); placement.relation = edit.toRelation; changed.add(key); corrections.push(structuredClone(edit));
  }
  receiptAssert(added.size === missing.size && changed.size === disputed.size, 'The supported correction must resolve every missing receipt and disputed relation atomically.');
  const withoutMotifs = units => units.map(unit => { const value = structuredClone(unit); delete value.motifs; return value; });
  receiptAssert(stableJson(withoutMotifs(originalUnits)) === stableJson(withoutMotifs(correctedUnits)) && stableJson(originalUnits.slice(0,-1)) === stableJson(correctedUnits.slice(0,-1)), 'Motif metadata cannot change musical content or prior units.');
  compositionV3.validateCompositionUnitMotifHistoryV3({ planDocument, units: correctedUnits });
  return { correctedUnits, unit: correctedUnits.at(-1), audit: { version: 'composition-motif-receipt-repair-v1', originalUnitsSha256: context.originalUnitsSha256, correctedUnitsSha256: receiptHash(correctedUnits), planDocumentSha256: context.planDocumentSha256, targetOccurrenceId, responseSha256: receiptHash(response), originalUnitSha256: receiptHash(context.target), correctedUnitSha256: receiptHash(correctedUnits.at(-1)), musicalPayloadSha256: receiptHash(withoutMotifs(originalUnits)), explanation: response.explanation, additions, corrections } };
}

function boundedReceiptFailure(error) {
  if (error?.code === 'invalid_motif_repair') error.code = 'invalid_motif_receipt_repair';
  throw error;
}
export function buildCompositionMotifReceiptRepairRequest(input = {}) {
  try { return buildCompositionMotifReceiptRepairRequestInternal(input); } catch (error) { return boundedReceiptFailure(error); }
}
export function applyCompositionMotifReceiptRepair(input = {}) {
  try { return applyCompositionMotifReceiptRepairInternal(input); } catch (error) { return boundedReceiptFailure(error); }
}
