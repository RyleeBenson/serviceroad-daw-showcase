import {sha256Hex,stableJson} from './domain.mjs';
import {validateCompositionUnitV3} from './composition-v3.mjs';

const relations=Object.freeze(['introduce','repeat','return','variation','development']);

function coverageError(message){throw Object.assign(new Error(message),{code:'invalid_motif_coverage_repair'});}
function isRecord(value){return Boolean(value)&&typeof value==='object'&&!Array.isArray(value);}
function assertExactKeys(value,keys,label){
  if(!isRecord(value))coverageError(`${label} must be an object.`);
  const actual=Object.keys(value).sort(),expected=[...keys].sort();
  if(actual.length!==expected.length||actual.some((key,index)=>key!==expected[index]))coverageError(`${label} must contain exactly: ${expected.join(', ')}.`);
}
function gcd(a,b){a=a<0n?-a:a;b=b<0n?-b:b;while(b)[a,b]=[b,a%b];return a||1n;}
function rational(value,label,{positive=false}={}){
  assertExactKeys(value,['n','d'],label);
  if(!Number.isSafeInteger(value.n)||value.n<0||!Number.isSafeInteger(value.d)||value.d<1||(positive&&value.n===0))coverageError(`${label} must be a ${positive?'positive':'non-negative'} exact rational beat.`);
  const numerator=BigInt(value.n),denominator=BigInt(value.d),divisor=gcd(numerator,denominator);
  const n=numerator/divisor,d=denominator/divisor;
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))coverageError(`${label} exceeds safe rational storage.`);
  return{n:Number(n),d:Number(d)};
}
function add(left,right,label){
  const a=rational(left,`${label}.left`),b=rational(right,`${label}.right`);
  const numerator=BigInt(a.n)*BigInt(b.d)+BigInt(b.n)*BigInt(a.d),denominator=BigInt(a.d)*BigInt(b.d),divisor=gcd(numerator,denominator);
  const n=numerator/divisor,d=denominator/divisor;
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))coverageError(`${label} exceeds safe rational storage.`);
  return{n:Number(n),d:Number(d)};
}
function subtract(larger,smaller,label){
  const a=rational(larger,`${label}.larger`),b=rational(smaller,`${label}.smaller`);
  const numerator=BigInt(a.n)*BigInt(b.d)-BigInt(b.n)*BigInt(a.d),denominator=BigInt(a.d)*BigInt(b.d);
  if(numerator<0n)coverageError(`${label} cannot be negative.`);
  const divisor=gcd(numerator,denominator),n=numerator/divisor,d=denominator/divisor;
  if(n>BigInt(Number.MAX_SAFE_INTEGER)||d>BigInt(Number.MAX_SAFE_INTEGER))coverageError(`${label} exceeds safe rational storage.`);
  return{n:Number(n),d:Number(d)};
}
function compare(left,right){
  const a=rational(left,'beat'),b=rational(right,'beat'),l=BigInt(a.n)*BigInt(b.d),r=BigInt(b.n)*BigInt(a.d);
  return l<r?-1:l>r?1:0;
}
function beatKey(value,label){const normalized=rational(value,label);return`${normalized.n}/${normalized.d}`;}
function placementKey(occurrenceId,motifId,startBeat){return`${occurrenceId}\u0000${motifId}\u0000${beatKey(startBeat,'motif startBeat')}`;}
function placementIntervalOverlaps(aStart,aDuration,bStart,bDuration){
  const aEnd=add(aStart,aDuration,'first motif end'),bEnd=add(bStart,bDuration,'second motif end');
  return compare(aStart,bEnd)<0&&compare(bStart,aEnd)<0;
}
function planOf(planDocument){
  if(!isRecord(planDocument))coverageError('A reviewed Plan document is required.');
  const plan=planDocument.musicalPlan??planDocument;
  if(!isRecord(plan)||!Array.isArray(plan.occurrences)||!Array.isArray(plan.parts)||!Array.isArray(plan.motifs))coverageError('The reviewed Plan must include ordered occurrences, parts, and motifs.');
  return plan;
}
function beatSorted(items,beatSelector,idSelector){
  return [...items].sort((a,b)=>compare(beatSelector(a),beatSelector(b))||String(idSelector(a)).localeCompare(String(idSelector(b))));
}
function eventEvidence(event){
  return{
    eventId:event.id,kind:event.kind,
    localStartBeat:rational(event.startBeat,`event ${event.id} startBeat`),
    durationBeats:rational(event.durationBeats,`event ${event.id} durationBeats`),
    ...(event.kind==='note'?{midi:event.midi}:{}),
    ...(event.kind==='chord'?{pitchesMidi:[...(event.pitchesMidi??[])]}:{}),
    ...(event.kind==='percussion'?{...(event.hitName?{hitName:event.hitName}:{}),...(event.hitMidi!=null?{hitMidi:event.hitMidi}:{})}:{})
  };
}
function eventDescription(event,occurrence){return{occurrenceId:occurrence.id,motifId:event.motifId,partId:event.partId,voiceId:event.voiceId,...eventEvidence(event)};}
function collectCoverage({plan,originalUnits,planDocumentSha256}){
  if(!Array.isArray(originalUnits)||!originalUnits.length||originalUnits.length>plan.occurrences.length)coverageError('A non-empty ordered prefix of reviewed Plan occurrence units is required.');
  const identity={runId:originalUnits[0]?.runId,planRevisionId:originalUnits[0]?.planRevisionId,planSha256:originalUnits[0]?.planSha256};
  if(typeof identity.runId!=='string'||typeof identity.planRevisionId!=='string'||identity.planSha256!==planDocumentSha256)coverageError('Original units must pin one run, Plan revision, and exact reviewed Plan hash.');
  const motifById=new Map(plan.motifs.map(motif=>[motif.id,motif]));
  if(motifById.size!==plan.motifs.length)coverageError('The reviewed Plan contains duplicate motif IDs.');
  const represented=new Set(),existingReceipts=[],existingKeys=new Set(),orphanedEvents=[],unitByOccurrence=new Map(),eventByOccurrence=new Map();
  for(const [index,unit]of originalUnits.entries()){
    const occurrence=plan.occurrences[index];
    if(!isRecord(unit)||unit.occurrenceId!==occurrence.id)coverageError(`Original units must be in reviewed Plan order; expected ${occurrence.id} at index ${index}.`);
    if(unit.runId!==identity.runId||unit.planRevisionId!==identity.planRevisionId||unit.planSha256!==identity.planSha256)coverageError('Original units must share the same run and reviewed Plan identity.');
    if(!Array.isArray(unit.events)||!Array.isArray(unit.motifs))coverageError(`Unit ${occurrence.id} must include events and existing motif receipts.`);
    unitByOccurrence.set(occurrence.id,unit);
    const eventMap=new Map();
    for(const event of unit.events){
      if(!isRecord(event)||typeof event.id!=='string'||!event.id||eventMap.has(event.id))coverageError(`Unit ${occurrence.id} must have uniquely identified authored events.`);
      eventMap.set(event.id,event);
    }
    eventByOccurrence.set(occurrence.id,eventMap);
    for(const receipt of unit.motifs){
      if(!isRecord(receipt)||typeof receipt.motifId!=='string'||!Array.isArray(receipt.eventIds))coverageError(`Unit ${occurrence.id} contains an incomplete existing motif receipt.`);
      if(!motifById.has(receipt.motifId))coverageError(`Existing motif ${receipt.motifId} is not declared in the reviewed Plan.`);
      if(receipt.occurrenceId!=null&&receipt.occurrenceId!==occurrence.id)coverageError(`Existing motif receipt ${receipt.motifId} has a mismatched occurrence ID.`);
      const startBeat=rational(receipt.startBeat,`existing motif ${receipt.motifId} startBeat`),durationBeats=rational(receipt.durationBeats,`existing motif ${receipt.motifId} durationBeats`,{positive:true});
      const key=placementKey(occurrence.id,receipt.motifId,startBeat);
      if(existingKeys.has(key))coverageError(`Unit ${occurrence.id} contains a duplicate exact motif receipt key.`);
      existingKeys.add(key);
      const linked=new Set();
      for(const eventId of receipt.eventIds){
        if(typeof eventId!=='string'||!eventMap.has(eventId)||linked.has(eventId))coverageError(`Existing motif receipt ${receipt.motifId} must reference unique events in ${occurrence.id}.`);
        linked.add(eventId);represented.add(`${occurrence.id}\u0000${receipt.motifId}\u0000${eventId}`);
      }
      existingReceipts.push({
        occurrenceId:occurrence.id,motifId:receipt.motifId,startBeat,durationBeats,
        relation:receipt.relation,eventIds:[...receipt.eventIds],
        linkedEvents:beatSorted(receipt.eventIds.map(eventId=>{const event=eventMap.get(eventId);return{...eventEvidence(event),partId:event.partId,voiceId:event.voiceId};}),item=>item.localStartBeat,item=>item.eventId)
      });
    }
  }
  const occurrenceMap=new Map(plan.occurrences.map(occurrence=>[occurrence.id,occurrence]));
  for(const unit of originalUnits){
    const occurrence=occurrenceMap.get(unit.occurrenceId),eventMap=eventByOccurrence.get(unit.occurrenceId);
    for(const event of unit.events){
      if(!event.motifId||represented.has(`${unit.occurrenceId}\u0000${event.motifId}\u0000${event.id}`))continue;
      if(!motifById.has(event.motifId))coverageError(`Orphan event ${event.id} uses motif ${event.motifId}, which is not declared in the reviewed Plan.`);
      orphanedEvents.push(eventDescription(event,occurrence));
    }
  }
  if(!orphanedEvents.length)coverageError('The original units contain no unrepresented tagged events.');
  const affectedMotifIds=new Set(orphanedEvents.map(event=>event.motifId));
  const relevantHistory=existingReceipts.filter(receipt=>affectedMotifIds.has(receipt.motifId));
  const groups=new Map();
  for(const event of orphanedEvents){
    const key=`${event.occurrenceId}\u0000${event.motifId}`;
    if(!groups.has(key))groups.set(key,{occurrenceId:event.occurrenceId,motifId:event.motifId,eventIds:[]});
    groups.get(key).eventIds.push(event.eventId);
  }
  const unrepresentedGroups=[...groups.values()].map(group=>{
    const occurrence=occurrenceMap.get(group.occurrenceId),eventMap=eventByOccurrence.get(group.occurrenceId),lanes=new Map();
    for(const eventId of group.eventIds){
      const event=eventMap.get(eventId),laneKey=`${event.partId}\u0000${event.voiceId}`;
      if(!lanes.has(laneKey))lanes.set(laneKey,{partId:event.partId,voiceId:event.voiceId,events:[]});
      lanes.get(laneKey).events.push(eventEvidence(event));
    }
    return{
      occurrenceId:group.occurrenceId,motifId:group.motifId,
      voiceLanes:[...lanes.values()].map(lane=>({...lane,events:beatSorted(lane.events,item=>item.localStartBeat,item=>item.eventId)}))
    };
  });
  return{identity,motifById,existingKeys,existingReceipts,orphanedEvents,relevantHistory,unrepresentedGroups,unitByOccurrence,eventByOccurrence,occurrenceMap};
}

const responseSchema={
  type:'object',
  properties:{
    originalUnitsSha256:{type:'string'},
    planDocumentSha256:{type:'string'},
    additions:{
      type:'array',
      items:{
        type:'object',
        properties:{
          occurrenceId:{type:'string'},motifId:{type:'string'},
          startBeat:{type:'object',properties:{n:{type:'integer',minimum:0},d:{type:'integer',minimum:1}},required:['n','d'],additionalProperties:false},
          durationBeats:{type:'object',properties:{n:{type:'integer',minimum:1},d:{type:'integer',minimum:1}},required:['n','d'],additionalProperties:false},
          relation:{type:'string',enum:relations},eventIds:{type:'array',items:{type:'string'}},reason:{type:'string',maxLength:4000}
        },
        required:['occurrenceId','motifId','startBeat','durationBeats','relation','eventIds','reason'],additionalProperties:false
      }
    }
  },
  required:['originalUnitsSha256','planDocumentSha256','additions'],additionalProperties:false
};

const repairInstructions=`Add motif receipts for authored events that already declare a motif ID but are not yet linked from any receipt. This is a metadata-only repair to a complete reviewed arrangement. Do not change or regenerate events, notes, pitches, rhythms, durations, lyrics, existing motif receipts, parts, voices, harmony, groove, transitions, ending, references, source locks, or the Plan. Return only new motif placements in additions. Each addition must stay within one occurrence and one declared motif; use only eventIds in the supplied unrepresentedGroups, cover every supplied event exactly once across all additions, and do not include any already represented event. Group notes into musically coherent motif phrases/repetitions, using the exact existing event times. Set startBeat to the earliest target event onset and durationBeats to the exact span through the latest target event end. Do not bridge a long gap to combine separate recurrences; emit separate placements. Never add a placement that overlaps an existing receipt or another addition for the same motif in the same occurrence. Choose introduce/repeat/return/variation/development from the supplied earlier actual note history and motif description; a palette definition alone is not a prior placement. If the history does not support a safe relation, retain the material and let the caller keep the run for review. Provide a short reason, echo originalUnitsSha256 and planDocumentSha256 exactly, and add no extra fields.`;

/** Build a bounded, hash-pinned request using only orphan tags and relevant motif history. */
export function buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits,palette=null}={}){
  const plan=planOf(planDocument),planDocumentSha256=sha256Hex(stableJson(planDocument));
  const coverage=collectCoverage({plan,originalUnits,planDocumentSha256});
  const affectedMotifIds=new Set(coverage.orphanedEvents.map(event=>event.motifId));
  if(palette!=null&&!isRecord(palette))coverageError('The shared palette must be an object when supplied.');
  const occurrenceContext=plan.occurrences.map((occurrence,index)=>({
    index,id:occurrence.id,name:occurrence.name,role:occurrence.role??'',startBeat:occurrence.startBeat,durationBeats:occurrence.durationBeats,
    recurringIdeaIds:occurrence.recurringIdeaIds??[],harmonicIntent:occurrence.harmonicIntent??'',transitionIntent:occurrence.transitionIntent??''
  }));
  const input={
    originalUnitsSha256:sha256Hex(stableJson(originalUnits)),planDocumentSha256,
    compositionIdentity:coverage.identity,
    planContext:{style:plan.style??'',brief:plan.brief??'',parts:plan.parts.map(part=>({id:part.id,name:part.name,kind:part.kind,role:part.role??''})),motifs:plan.motifs.filter(motif=>affectedMotifIds.has(motif.id)).map(motif=>({id:motif.id,description:motif.description??''}))},
    ...(palette?{palette:{
      motifs:(palette.motifs??[]).filter(motif=>affectedMotifIds.has(motif.id)).map(motif=>({id:motif.id,description:motif.description??'',...(Array.isArray(motif.pitchesMidi)?{pitchesMidi:[...motif.pitchesMidi]}:{}),...(Array.isArray(motif.rhythmBeats)?{rhythmBeats:structuredClone(motif.rhythmBeats)}:{})})),
      ...(typeof palette.developmentStrategy==='string'?{developmentStrategy:palette.developmentStrategy}:{})
    }}:{}),
    orderedOccurrences:occurrenceContext,
    unrepresentedGroups:coverage.unrepresentedGroups,
    existingMotifHistory:coverage.relevantHistory
  };
  return{instructions:repairInstructions,input,schema:structuredClone(responseSchema)};
}

/** Append only new receipts for exact orphan tags, then revalidate every complete local unit. */
export function applyCompositionMotifCoverageRepair({planDocument,originalUnits,response}={}){
  const plan=planOf(planDocument),planDocumentSha256=sha256Hex(stableJson(planDocument)),coverage=collectCoverage({plan,originalUnits,planDocumentSha256});
  const actualOriginalHash=sha256Hex(stableJson(originalUnits));
  assertExactKeys(response,['originalUnitsSha256','planDocumentSha256','additions'],'motif coverage repair response');
  if(response.originalUnitsSha256!==actualOriginalHash)coverageError('The coverage repair response does not match the exact original units hash.');
  if(response.planDocumentSha256!==planDocumentSha256)coverageError('The coverage repair response does not match the exact reviewed Plan hash.');
  if(!Array.isArray(response.additions)||!response.additions.length)coverageError('A coverage repair must add at least one exact motif receipt.');
  const orphanByKey=new Map(coverage.orphanedEvents.map(event=>[`${event.occurrenceId}\u0000${event.motifId}\u0000${event.eventId}`,event]));
  const coveredTargets=new Set(),newKeys=new Set(),additions=[];
  for(const [index,addition]of response.additions.entries()){
    const label=`additions[${index}]`;
    assertExactKeys(addition,['occurrenceId','motifId','startBeat','durationBeats','relation','eventIds','reason'],label);
    if(typeof addition.occurrenceId!=='string'||!addition.occurrenceId||typeof addition.motifId!=='string'||!addition.motifId)coverageError(`${label} requires an occurrenceId and motifId.`);
    const occurrence=coverage.occurrenceMap.get(addition.occurrenceId),unit=coverage.unitByOccurrence.get(addition.occurrenceId);
    if(!occurrence||!unit)coverageError(`${label} does not target a reviewed Plan occurrence.`);
    if(!coverage.motifById.has(addition.motifId))coverageError(`${label} does not target a declared Plan motif.`);
    const startBeat=rational(addition.startBeat,`${label}.startBeat`),durationBeats=rational(addition.durationBeats,`${label}.durationBeats`,{positive:true});
    const endBeat=add(startBeat,durationBeats,`${label} endBeat`);
    if(compare(endBeat,occurrence.durationBeats)>0)coverageError(`${label} extends beyond occurrence ${occurrence.id}.`);
    if(!relations.includes(addition.relation))coverageError(`${label} uses a non-whitelisted motif relation.`);
    if(typeof addition.reason!=='string'||!addition.reason.trim()||addition.reason.length>4000)coverageError(`${label}.reason must be a non-empty explanation no longer than 4000 characters.`);
    if(!Array.isArray(addition.eventIds)||!addition.eventIds.length)coverageError(`${label}.eventIds must contain at least one orphan tagged event.`);
    const eventMap=coverage.eventByOccurrence.get(occurrence.id),seenHere=new Set(),targets=[];
    for(const eventId of addition.eventIds){
      if(typeof eventId!=='string'||!eventId||seenHere.has(eventId))coverageError(`${label}.eventIds must contain unique event IDs.`);
      seenHere.add(eventId);
      const key=`${occurrence.id}\u0000${addition.motifId}\u0000${eventId}`,target=orphanByKey.get(key);
      if(!target)coverageError(`${label} may reference only currently unrepresented events tagged with ${addition.motifId}.`);
      if(coveredTargets.has(key))coverageError(`${label} repeats an orphan tagged event already assigned to another new receipt.`);
      const event=eventMap.get(eventId);
      if(compare(event.startBeat,startBeat)<0||compare(add(event.startBeat,event.durationBeats,`event ${eventId} end`),endBeat)>0)coverageError(`${label} must contain the exact onset and end of every linked event.`);
      coveredTargets.add(key);targets.push(event);
    }
    const sortedTargets=beatSorted(targets,event=>event.startBeat,event=>event.id);
    const exactStart=rational(sortedTargets[0].startBeat,`${label} earliest onset`);
    const exactEnd=sortedTargets.reduce((latest,event)=>{
      const eventEnd=add(event.startBeat,event.durationBeats,`${label} event end`);
      return compare(eventEnd,latest)>0?eventEnd:latest;
    },exactStart);
    const exactDuration=subtract(exactEnd,exactStart,`${label} exact phrase duration`);
    if(compare(startBeat,exactStart)!==0||compare(durationBeats,exactDuration)!==0)coverageError(`${label} must use the exact earliest linked-event onset and span through the latest linked-event end.`);
    const key=placementKey(occurrence.id,addition.motifId,startBeat);
    if(coverage.existingKeys.has(key)||newKeys.has(key))coverageError(`${label} duplicates an existing or new exact motif receipt key.`);
    for(const existing of coverage.existingReceipts){
      if(existing.occurrenceId===occurrence.id&&existing.motifId===addition.motifId&&placementIntervalOverlaps(startBeat,durationBeats,existing.startBeat,existing.durationBeats))coverageError(`${label} overlaps an immutable existing receipt; retain this run for review rather than extending the receipt.`);
    }
    for(const prior of additions){
      if(prior.occurrenceId===occurrence.id&&prior.motifId===addition.motifId&&placementIntervalOverlaps(startBeat,durationBeats,prior.startBeat,prior.durationBeats))coverageError(`${label} overlaps another new receipt for the same motif and occurrence.`);
    }
    newKeys.add(key);
    additions.push({occurrenceId:occurrence.id,motifId:addition.motifId,startBeat,durationBeats,relation:addition.relation,eventIds:sortedTargets.map(event=>event.id),reason:addition.reason.trim()});
  }
  const missing=[...orphanByKey.keys()].filter(key=>!coveredTargets.has(key));
  if(missing.length)coverageError(`The coverage repair omitted ${missing.length} unrepresented tagged event(s).`);
  const correctedUnits=structuredClone(originalUnits);
  for(const addition of additions){
    const unit=correctedUnits.find(item=>item.occurrenceId===addition.occurrenceId);
    unit.motifs.push({motifId:addition.motifId,occurrenceId:unit.occurrenceId,startBeat:addition.startBeat,durationBeats:addition.durationBeats,relation:addition.relation,eventIds:[...addition.eventIds]});
  }
  for(const unit of correctedUnits){
    validateCompositionUnitV3(unit,{planDocument,planRevisionId:coverage.identity.planRevisionId,planSha256:coverage.identity.planSha256,runId:coverage.identity.runId,occurrenceId:unit.occurrenceId});
  }
  const originalWithoutNewReceipts=structuredClone(correctedUnits);
  for(const addition of additions){
    const unit=originalWithoutNewReceipts.find(item=>item.occurrenceId===addition.occurrenceId);
    const index=unit.motifs.findIndex(motif=>motif.motifId===addition.motifId&&beatKey(motif.startBeat,'new motif startBeat')===beatKey(addition.startBeat,'added motif startBeat'));
    if(index<0)coverageError('Internal coverage repair projection lost a newly added motif receipt.');
    unit.motifs.splice(index,1);
  }
  if(stableJson(originalWithoutNewReceipts)!==stableJson(originalUnits))coverageError('Coverage repair may append motif receipts only; existing receipts and every event must remain unchanged.');
  return{
    correctedUnits,
    audit:{
      schemaVersion:1,originalUnitsSha256:actualOriginalHash,correctedUnitsSha256:sha256Hex(stableJson(correctedUnits)),
      planDocumentSha256,additions,coveredEventIds:additions.flatMap(addition=>addition.eventIds.map(eventId=>({occurrenceId:addition.occurrenceId,motifId:addition.motifId,eventId}))),
      localUnitsValidated:true,wholeHistoryValidated:false,nextValidation:'motif_history'
    }
  };
}
