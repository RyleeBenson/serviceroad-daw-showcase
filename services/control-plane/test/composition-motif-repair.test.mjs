import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {validateCompositionUnitMotifHistoryV3} from '../src/composition-v3.mjs';
import {applyCompositionMotifRepair,buildCompositionMotifRepairRequest,rebaseCompositionMotifRepair} from '../src/composition-motif-repair.mjs';

const beat=(n,d=1)=>({n,d});

function fixture({openingRelation='introduce',middleRelation='introduce',endingRelation='return'}={}){
  const planDocument={
    title:'Motif history repair fixture',
    schemaVersion:2,
    musicalPlan:{
      style:'Percussion-led chamber groove',
      brief:'A short three-part composition with a recurring low motif.',
      durationSeconds:7.2,
      parts:[{id:'low',name:'Low strings',role:'Carry the recurring low figure.',kind:'pitched',required:true}],
      occurrences:[
        {id:'opening',name:'Opening',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['low'],harmonicIntent:'Establish the tonal center.',recurringIdeaIds:['theme','color'],transitionIntent:'Carry the low figure into the middle.'},
        {id:'middle',name:'Middle',startBeat:beat(4),durationBeats:beat(4),requiredPartIds:['low'],harmonicIntent:'Open the harmony.',recurringIdeaIds:['theme'],transitionIntent:'Turn toward the final return.'},
        {id:'ending',name:'Ending',startBeat:beat(8),durationBeats:beat(4),requiredPartIds:['low'],harmonicIntent:'Resolve the low figure.',recurringIdeaIds:['theme'],transitionIntent:''}
      ],
      tempoMap:[{atBeat:beat(0),bpm:100}],
      meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
      motifs:[{id:'theme',description:'A two-note low descent with a long final note.'},{id:'color',description:'A short answering upper tone.'}],
      lyrics:[],
      protectedMaterial:[{referenceId:'locked-source-1',sha256:'a'.repeat(64),kind:'midi',lock:'exact-onsets-and-pitches'}],
      ending:{occurrenceId:'ending',intent:'Resolve the low figure and stop cleanly.'},
      openChoices:[]
    }
  };
  const planSha256=sha256Hex(stableJson(planDocument)),runId='run-motif-001',planRevisionId='revision-motif-001';
  const occurrenceSpecs=[
    {id:'opening',themeRelation:openingRelation,extraMotifs:[{motifId:'color',startBeat:beat(1),durationBeats:beat(1),relation:'introduce',eventIds:['opening:answer']}]},
    {id:'middle',themeRelation:middleRelation,extraMotifs:[]},
    {id:'ending',themeRelation:endingRelation,extraMotifs:[]}
  ];
  const units=occurrenceSpecs.map((spec,index)=>{
    const next=occurrenceSpecs[index+1];
    return{
      schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId:spec.id,
      voices:[{id:`${spec.id}:voice`,partId:'low',name:'Low strings',kind:'pitched'}],
      events:[
        {id:`${spec.id}:entry`,partId:'low',voiceId:`${spec.id}:voice`,startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:index===1?58:60},
        {id:`${spec.id}:answer`,partId:'low',voiceId:`${spec.id}:voice`,startBeat:beat(1),durationBeats:beat(1),kind:'note',midi:62},
        {id:`${spec.id}:rest`,partId:'low',voiceId:`${spec.id}:voice`,startBeat:beat(2),durationBeats:beat(2),kind:'rest'}
      ],
      harmony:[],
      motifs:[{motifId:'theme',startBeat:beat(0),durationBeats:beat(1),relation:spec.themeRelation,eventIds:[`${spec.id}:entry`]},...spec.extraMotifs],
      grooveMap:[],
      ...(next?{transition:{toOccurrenceId:next.id,eventIds:[`${spec.id}:rest`,`${next.id}:entry`]}}:{ending:{intent:planDocument.musicalPlan.ending.intent,eventIds:[`${spec.id}:rest`]}})
    };
  });
  return{planDocument,units,palette:{motifs:[{id:'theme',description:'Descending two-note shape',pitchesMidi:[60,58],rhythmBeats:[beat(1,2),beat(1,2)]},{id:'color',description:'Upper answering tone',pitchesMidi:[74],rhythmBeats:[beat(1)]}],developmentStrategy:'Introduce the low cell, alter its contour in the middle, and return with a resolved ending.'}};
}

function responseFor(input,corrections){return{originalUnitsSha256:input.originalUnitsSha256,corrections};}
function correction(occurrenceId,fromRelation,toRelation,startBeat=beat(0),extra={}){
  return{occurrenceId,motifId:'theme',startBeat,fromRelation,toRelation,reason:'The linked notes preserve the low cell while this section changes its role.',...extra};
}

test('request is hash-pinned and exposes ordered disputed motif history with only its linked notes',()=>{
  const {planDocument,units,palette}=fixture();
  const request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units,palette});
  assert.equal(request.input.originalUnitsSha256,sha256Hex(stableJson(units)));
  assert.equal(request.input.planDocumentSha256,sha256Hex(stableJson(planDocument)));
  assert.deepEqual(request.input.compositionIdentity,{runId:units[0].runId,planRevisionId:units[0].planRevisionId,planSha256:units[0].planSha256});
  assert.equal(request.input.historyError,'Motif theme is introduced after its first placement.');
  assert.deepEqual(request.input.disputedKeys,[{occurrenceId:'middle',motifId:'theme',startBeat:beat(0),relation:'introduce',code:'repeated_introduction'}]);
  assert.deepEqual(request.input.contestedMotifHistory.map(item=>item.occurrenceId),['opening','middle','ending']);
  assert.ok(request.input.contestedMotifHistory.every(item=>item.motifId==='theme'));
  assert.equal(request.input.contestedMotifHistory[1].globalStartBeat.n,4);
  assert.equal(request.input.contestedMotifHistory[1].linkedEvents[0].midi,58);
  assert.deepEqual(request.input.planContext.motifs.map(item=>item.id),['theme','color']);
  assert.deepEqual(request.input.palette.motifs.map(item=>item.id),['theme','color']);
  assert.equal(request.input.orderedOccurrences.length,3);
  assert.equal('events' in request.input.contestedMotifHistory[0],false);
  assert.equal('units' in request.input,false);
  assert.equal(request.schema.additionalProperties,false);
  assert.deepEqual(request.schema.required,['originalUnitsSha256','corrections']);
  assert.equal(request.schema.properties.corrections.items.properties.reason.maxLength,4000);
});

test('applies exact relation-only correction and verifies whole-history chronology',()=>{
  const {planDocument,units}=fixture(),before=structuredClone(units),beforeHash=sha256Hex(stableJson(units));
  const request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units});
  const result=applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[correction('middle','introduce','variation')])});
  assert.equal(stableJson(units),stableJson(before));
  assert.equal(result.correctedUnits[1].motifs[0].relation,'variation');
  assert.equal(result.audit.originalUnitsSha256,beforeHash);
  assert.equal(result.audit.correctedUnitsSha256,sha256Hex(stableJson(result.correctedUnits)));
  assert.deepEqual(result.correctedUnits.map(unit=>unit.events),units.map(unit=>unit.events));
  assert.deepEqual(result.correctedUnits.map(unit=>unit.ending??unit.transition),units.map(unit=>unit.ending??unit.transition));
  assert.deepEqual(result.audit.corrections,[correction('middle','introduce','variation')]);
  assert.deepEqual(validateCompositionUnitMotifHistoryV3({planDocument,units:result.correctedUnits}),['theme','color']);
});

test('repairs only disputed placements, including a missing first introduction',()=>{
  const {planDocument,units}=fixture({openingRelation:'development',middleRelation:'introduce'});
  const request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units});
  assert.deepEqual(request.input.disputedKeys.map(key=>key.occurrenceId),['opening','middle']);
  const result=applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[
    correction('opening','development','introduce'),
    correction('middle','introduce','repeat')
  ])});
  assert.deepEqual(result.correctedUnits.map(unit=>unit.motifs[0].relation),['introduce','repeat','return']);
  assert.deepEqual(validateCompositionUnitMotifHistoryV3({planDocument,units:result.correctedUnits}),['theme','color']);
});

test('refuses to modify an already-valid motif placement',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units});
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[correction('ending','return','variation')])}),/not target a currently disputed/);
});

test('rejects missing, stale, extra, duplicate-key, no-op, and non-whitelisted corrections',()=>{
  const {planDocument,units}=fixture({endingRelation:'introduce'}),request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units});
  const middle=correction('middle','introduce','repeat');
  const ending=correction('ending','introduce','variation');
  assert.equal(request.input.disputedKeys.length,2);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:{corrections:[middle,ending]}}),/exactly/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{occurrenceId:'middle'}])}),/exactly/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:{originalUnitsSha256:request.input.originalUnitsSha256,corrections:[middle]}}),/omitted 1 disputed/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:{originalUnitsSha256:'0'.repeat(64),corrections:[middle,ending]}}),/does not match/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:{...responseFor(request.input,[middle,ending]),unexpected:true}}),/exactly/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[middle,{...ending,extra:true}])}),/exactly/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[middle,{...middle,startBeat:beat(0,2)},ending])}),/duplicates an exact/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[correction('middle','introduce','introduce'),ending])}),/no-op/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[middle,correction('ending','introduce','instrumental')])}),/non-whitelisted/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[middle,{...ending,fromRelation:'return'}])}),/stale/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[middle,correction('ending','introduce','variation',beat(1))])}),/not target a currently disputed/);
});

test('runs the whole-history validator and rejects corrections that leave chronology invalid',()=>{
  const {planDocument,units}=fixture({openingRelation:'development',middleRelation:'introduce'}),request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units});
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[
    correction('opening','development','return'),
    correction('middle','introduce','variation')
  ])}),/must have an earlier placement/);
  assert.equal(units[0].motifs[0].relation,'development');
});

test('bounds rationale and preserves original units when a rejected response changes nothing',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifRepairRequest({planDocument,originalUnits:units}),before=stableJson(units);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[correction('middle','introduce','variation',beat(0),{reason:'x'.repeat(4001)})])}),/4000 characters/);
  assert.throws(()=>applyCompositionMotifRepair({planDocument,originalUnits:units,response:responseFor(request.input,[])}),/at least one/);
  assert.equal(stableJson(units),before);
});

test('rebases a saved response only across appended receipts and transition/ending references',()=>{
  const {planDocument,units}=fixture({openingRelation:'development',middleRelation:'introduce'}),sourceUnits=structuredClone(units);
  const request=buildCompositionMotifRepairRequest({planDocument,originalUnits:sourceUnits});
  const response=responseFor(request.input,[
    correction('opening','development','introduce'),
    correction('middle','introduce','repeat')
  ]);
  const rawResponseBefore=stableJson(response),sourceBefore=stableJson(sourceUnits),currentUnits=structuredClone(sourceUnits);
  currentUnits[0].motifs.push({motifId:'theme',startBeat:beat(1),durationBeats:beat(1),relation:'repeat',eventIds:['opening:answer']});
  currentUnits[0].transition.eventIds.push('opening:entry');
  currentUnits[2].ending.eventIds.push('ending:answer');
  const currentBefore=stableJson(currentUnits),sourceHash=sha256Hex(stableJson(sourceUnits)),currentHash=sha256Hex(stableJson(currentUnits));
  const result=rebaseCompositionMotifRepair({planDocument,sourceUnits,currentUnits,response});
  assert.equal(stableJson(response),rawResponseBefore);
  assert.equal(stableJson(sourceUnits),sourceBefore);
  assert.equal(stableJson(currentUnits),currentBefore);
  assert.deepEqual(result.correctedUnits.map(unit=>unit.motifs[0].relation),['introduce','repeat','return']);
  assert.equal(result.correctedUnits[0].motifs[2].relation,'repeat');
  assert.deepEqual(validateCompositionUnitMotifHistoryV3({planDocument,units:result.correctedUnits}),['theme','color']);
  assert.deepEqual(result.audit.corrections,response.corrections);
  assert.deepEqual(result.audit.rebaseProof,{
    sourceUnitsSha256:sourceHash,currentUnitsSha256:currentHash,rawResponseSha256:sha256Hex(rawResponseBefore),
    rebasedResponseUnitsSha256:currentHash,originalCorrectionsSha256:sha256Hex(stableJson(response.corrections)),
    appendedMotifCount:1,appendedTransitionReferenceCount:1,appendedEndingReferenceCount:1,
    sourceProjectionSha256:sourceHash,currentProjectionMatchesSource:true
  });
});

test('refuses to rebase over edits to notes, beats, harmony, voices, original receipts, identity, or reference intent',()=>{
  const {planDocument,units}=fixture({openingRelation:'development',middleRelation:'introduce'}),sourceUnits=structuredClone(units);
  const request=buildCompositionMotifRepairRequest({planDocument,originalUnits:sourceUnits});
  const response=responseFor(request.input,[correction('opening','development','introduce'),correction('middle','introduce','repeat')]);
  const currentWithAllowedMetadata=()=>{
    const current=structuredClone(sourceUnits);
    current[0].motifs.push({motifId:'theme',startBeat:beat(1),durationBeats:beat(1),relation:'repeat',eventIds:['opening:answer']});
    current[0].transition.eventIds.push('opening:entry');
    current[2].ending.eventIds.push('ending:answer');
    return current;
  };
  const cases=[
    current=>{current[0].events[0].midi+=1;},
    current=>{current[0].events[0].startBeat=beat(1);},
    current=>{current[0].harmony.push({id:'opening:harmony-new'});},
    current=>{current[0].voices[0].name='Changed voice';},
    current=>{current[0].motifs[0].relation='repeat';},
    current=>{current[0].transition.eventIds.shift();},
    current=>{current[2].ending.intent='Changed ending';},
    current=>{current[0].transition.intent='Changed transition';},
    current=>{current[1].planRevisionId='different-revision';},
    current=>{current[0].motifs.unshift(current[0].motifs.pop());}
  ];
  for(const mutate of cases){
    const current=currentWithAllowedMetadata();mutate(current);
    assert.throws(()=>rebaseCompositionMotifRepair({planDocument,sourceUnits,currentUnits:current,response}),/preserve|append|properties|beyond appended/);
  }
  assert.throws(()=>rebaseCompositionMotifRepair({planDocument,sourceUnits,currentUnits:currentWithAllowedMetadata(),response:{...response,originalUnitsSha256:'0'.repeat(64)}}),/source units hash/);
});
