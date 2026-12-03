import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {validateCompositionUnitMotifHistoryV3} from '../src/composition-v3.mjs';
import {applyCompositionMotifCoverageRepair,buildCompositionMotifCoverageRepairRequest} from '../src/composition-motif-coverage-repair.mjs';

const beat=(n,d=1)=>({n,d});

function fixture(){
  const planDocument={
    schemaVersion:2,
    musicalPlan:{
      style:'Melodic chamber pop',brief:'A complete two-section song with one recurring melodic idea.',durationSeconds:6,
      parts:[{id:'lead',name:'Lead line',role:'Carry the recurring four-note figure.',kind:'pitched',required:true}],
      occurrences:[
        {id:'intro',name:'Intro',role:'Establish the figure.',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['lead'],harmonicIntent:'Establish the home note.',recurringIdeaIds:['theme'],transitionIntent:''},
        {id:'chorus',name:'Chorus',role:'Repeat the figure twice.',startBeat:beat(4),durationBeats:beat(8),requiredPartIds:['lead'],harmonicIntent:'Return to the home note.',recurringIdeaIds:['theme'],transitionIntent:''}
      ],
      tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
      motifs:[{id:'theme',description:'A four-note rising and falling line.'}],lyrics:[],referenceUses:[],protectedMaterial:[],
      ending:{occurrenceId:'chorus',intent:'Hold the final note and stop cleanly.'},openChoices:[]
    }
  };
  const planSha256=sha256Hex(stableJson(planDocument)),runId='run-coverage-001',planRevisionId='revision-coverage-001';
  const unit=(occurrenceId,events,motifs,ending=null)=>({
    schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId,
    voices:[{id:`${occurrenceId}:voice`,partId:'lead',name:'Lead line',kind:'pitched'}],
    events,harmony:[],motifs,grooveMap:[],...(ending?{ending}:{})
  });
  const intro=unit('intro',[
    {id:'intro:entry',partId:'lead',voiceId:'intro:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60,motifId:'theme'},
    {id:'intro:rest',partId:'lead',voiceId:'intro:voice',startBeat:beat(1),durationBeats:beat(3),kind:'rest'}
  ],[{motifId:'theme',startBeat:beat(0),durationBeats:beat(1),relation:'introduce',eventIds:['intro:entry']}]);
  const chorus=unit('chorus',[
    {id:'chorus:entry',partId:'lead',voiceId:'chorus:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60,motifId:'theme'},
    {id:'chorus:rest-1',partId:'lead',voiceId:'chorus:voice',startBeat:beat(1),durationBeats:beat(1),kind:'rest'},
    {id:'chorus:phrase-a-1',partId:'lead',voiceId:'chorus:voice',startBeat:beat(2),durationBeats:beat(1),kind:'note',midi:62,motifId:'theme'},
    {id:'chorus:phrase-a-2',partId:'lead',voiceId:'chorus:voice',startBeat:beat(3),durationBeats:beat(1),kind:'note',midi:64,motifId:'theme'},
    {id:'chorus:rest-2',partId:'lead',voiceId:'chorus:voice',startBeat:beat(4),durationBeats:beat(2),kind:'rest'},
    {id:'chorus:phrase-b-1',partId:'lead',voiceId:'chorus:voice',startBeat:beat(6),durationBeats:beat(1),kind:'note',midi:67,motifId:'theme'},
    {id:'chorus:phrase-b-2',partId:'lead',voiceId:'chorus:voice',startBeat:beat(7),durationBeats:beat(1),kind:'note',midi:65,motifId:'theme'}
  ],[{motifId:'theme',startBeat:beat(0),durationBeats:beat(1),relation:'repeat',eventIds:['chorus:entry']}],{
    intent:planDocument.musicalPlan.ending.intent,eventIds:['chorus:phrase-b-2']
  });
  return{planDocument,units:[intro,chorus],palette:{motifs:[{id:'theme',description:'Four-note theme',pitchesMidi:[60,62,64,65],rhythmBeats:[beat(1),beat(1),beat(1),beat(1)]}],developmentStrategy:'Introduce once, then repeat the figure in distinct phrases.'}};
}

const reason='These existing notes form a separate statement of the same four-note motif.';
function responseFor(input,additions){return{originalUnitsSha256:input.originalUnitsSha256,planDocumentSha256:input.planDocumentSha256,additions};}
function addition(startBeat,eventIds,relation='repeat',extra={}){
  const [n,d]=startBeat;
  return{occurrenceId:'chorus',motifId:'theme',startBeat:beat(n,d),durationBeats:beat(2),relation,eventIds,reason,...extra};
}

test('request pins full run identity and sends only orphan-tagged events plus relevant actual note history',()=>{
  const {planDocument,units,palette}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units,palette});
  assert.equal(request.input.originalUnitsSha256,sha256Hex(stableJson(units)));
  assert.equal(request.input.planDocumentSha256,sha256Hex(stableJson(planDocument)));
  assert.deepEqual(request.input.compositionIdentity,{runId:units[0].runId,planRevisionId:units[0].planRevisionId,planSha256:units[0].planSha256});
  assert.deepEqual(request.input.unrepresentedGroups,[{occurrenceId:'chorus',motifId:'theme',voiceLanes:[{
    partId:'lead',voiceId:'chorus:voice',events:[
      {eventId:'chorus:phrase-a-1',kind:'note',localStartBeat:beat(2),durationBeats:beat(1),midi:62},
      {eventId:'chorus:phrase-a-2',kind:'note',localStartBeat:beat(3),durationBeats:beat(1),midi:64},
      {eventId:'chorus:phrase-b-1',kind:'note',localStartBeat:beat(6),durationBeats:beat(1),midi:67},
      {eventId:'chorus:phrase-b-2',kind:'note',localStartBeat:beat(7),durationBeats:beat(1),midi:65}
    ]
  }]}]);
  assert.deepEqual(request.input.existingMotifHistory.map(receipt=>receipt.occurrenceId),['intro','chorus']);
  assert.equal(request.input.existingMotifHistory[0].linkedEvents[0].midi,60);
  assert.equal(request.input.unrepresentedGroups[0].voiceLanes[0].events[0].midi,62);
  assert.equal(request.input.palette.motifs[0].id,'theme');
  assert.equal('units' in request.input,false);
  assert.equal('events' in request.input,false);
  assert.equal(request.schema.additionalProperties,false);
  assert.deepEqual(request.schema.required,['originalUnitsSha256','planDocumentSha256','additions']);
});

test('adds exact non-overlapping receipts, preserves all authored material, and locally validates every unit',()=>{
  const {planDocument,units}=fixture(),before=structuredClone(units),beforeHash=sha256Hex(stableJson(units));
  const request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const result=applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[
    addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']),
    addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2'])
  ])});
  assert.equal(stableJson(units),stableJson(before));
  assert.equal(result.correctedUnits[0].motifs.length,units[0].motifs.length);
  assert.deepEqual(result.correctedUnits[1].motifs.slice(0,units[1].motifs.length),units[1].motifs);
  assert.deepEqual(result.correctedUnits[1].motifs.slice(-2).map(motif=>motif.occurrenceId),['chorus','chorus']);
  assert.deepEqual(result.correctedUnits[1].motifs.slice(-2).map(motif=>({startBeat:motif.startBeat,durationBeats:motif.durationBeats,relation:motif.relation,eventIds:motif.eventIds})),[
    {startBeat:beat(2),durationBeats:beat(2),relation:'repeat',eventIds:['chorus:phrase-a-1','chorus:phrase-a-2']},
    {startBeat:beat(6),durationBeats:beat(2),relation:'repeat',eventIds:['chorus:phrase-b-1','chorus:phrase-b-2']}
  ]);
  assert.deepEqual(result.correctedUnits.map(unit=>unit.events),before.map(unit=>unit.events));
  assert.deepEqual(validateCompositionUnitMotifHistoryV3({planDocument,units:result.correctedUnits}),['theme']);
  assert.equal(result.audit.originalUnitsSha256,beforeHash);
  assert.equal(result.audit.correctedUnitsSha256,sha256Hex(stableJson(result.correctedUnits)));
  assert.equal(result.audit.localUnitsValidated,true);
  assert.equal(result.audit.wholeHistoryValidated,false);
  assert.deepEqual(result.audit.coveredEventIds.map(item=>item.eventId),['chorus:phrase-a-1','chorus:phrase-a-2','chorus:phrase-b-1','chorus:phrase-b-2']);
});

test('rejects stale identities, extra fields, empty additions, and omitted orphan events',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const additions=[addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']),addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2'])];
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:{...responseFor(request.input,additions),originalUnitsSha256:'0'.repeat(64)}}),/exact original units hash/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:{...responseFor(request.input,additions),planDocumentSha256:'0'.repeat(64)}}),/exact reviewed Plan hash/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:{...responseFor(request.input,additions),unexpected:true}}),/exactly/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[])}),/at least one/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[additions[0]])}),/omitted 2/);
});

test('rejects represented, unrelated, cross-occurrence, and duplicate event targets',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const first=addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']);
  const second=addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2']);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,eventIds:['chorus:entry']},second])}),/only currently unrepresented/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,eventIds:['chorus:rest-1']},second])}),/only currently unrepresented/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,occurrenceId:'intro'},second])}),/only currently unrepresented/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[first,{...second,eventIds:['chorus:phrase-a-1','chorus:phrase-b-2']}])}),/already assigned/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,eventIds:['chorus:phrase-a-1','chorus:phrase-a-1','chorus:phrase-a-2']},second])}),/unique event IDs/);
});

test('requires exact phrase bounds, unique receipt keys, non-overlap, and valid relations',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const first=addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']);
  const second=addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2']);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,startBeat:beat(1)},second])}),/exact onset/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,durationBeats:beat(3)},second])}),/exact earliest linked-event onset/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,startBeat:beat(0),eventIds:['chorus:phrase-a-1','chorus:phrase-a-2']},second])}),/exact onset/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,relation:'instrumental'},second])}),/non-whitelisted/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,reason:' '},second])}),/reason must be/);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[{...first,reason:'x'.repeat(4001)},second])}),/4000 characters/);
});

test('refuses ambiguous overlap with an immutable existing motif receipt',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const originalReceipt=units[1].motifs[0];
  originalReceipt.durationBeats=beat(3);
  const updatedRequest=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  assert.notEqual(request.input.originalUnitsSha256,updatedRequest.input.originalUnitsSha256);
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(updatedRequest.input,[
    addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']),
    addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2'])
  ])}),/overlaps an immutable existing receipt/);
});

test('rejects a new placement key that collides with an immutable existing receipt',()=>{
  const {planDocument,units}=fixture();
  const chorus=units[1];
  chorus.voices.push({id:'chorus:second-voice',partId:'lead',name:'Second line',kind:'pitched'});
  chorus.events.push({id:'chorus:existing-voice-theme',partId:'lead',voiceId:'chorus:second-voice',startBeat:beat(2),durationBeats:beat(2),kind:'note',midi:59,motifId:'theme'});
  chorus.motifs.push({motifId:'theme',startBeat:beat(2),durationBeats:beat(2),relation:'repeat',eventIds:['chorus:existing-voice-theme']});
  const request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  assert.throws(()=>applyCompositionMotifCoverageRepair({planDocument,originalUnits:units,response:responseFor(request.input,[
    addition([2,1],['chorus:phrase-a-1','chorus:phrase-a-2']),
    addition([6,1],['chorus:phrase-b-1','chorus:phrase-b-2'])
  ])}),/duplicates an existing or new exact motif receipt key/);
});

test('rejects a response when no orphan targets remain or the Plan no longer matches unit pins',()=>{
  const {planDocument,units}=fixture(),request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:units});
  const covered=structuredClone(units);
  covered[1].motifs.push({motifId:'theme',startBeat:beat(2),durationBeats:beat(2),relation:'repeat',eventIds:['chorus:phrase-a-1','chorus:phrase-a-2']});
  covered[1].motifs.push({motifId:'theme',startBeat:beat(6),durationBeats:beat(2),relation:'repeat',eventIds:['chorus:phrase-b-1','chorus:phrase-b-2']});
  assert.throws(()=>buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:covered}),/no unrepresented tagged events/);
  const changedPlan=structuredClone(planDocument);changedPlan.musicalPlan.brief+=' changed';
  assert.throws(()=>buildCompositionMotifCoverageRepairRequest({planDocument:changedPlan,originalUnits:units}),/exact reviewed Plan hash/);
  assert.equal(request.input.unrepresentedGroups[0].voiceLanes[0].events.length,4);
});

test('builds and applies coverage repair for a non-empty Plan-ordered prefix before later units exist',()=>{
  const {planDocument,units}=fixture(),prefix=structuredClone(units.slice(0,1));
  prefix[0].events=[
    prefix[0].events[0],
    {id:'intro:tagged-repeat',partId:'lead',voiceId:'intro:voice',startBeat:beat(1),durationBeats:beat(1),kind:'note',midi:62,motifId:'theme'},
    {id:'intro:rest',partId:'lead',voiceId:'intro:voice',startBeat:beat(2),durationBeats:beat(2),kind:'rest'}
  ];
  const request=buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:prefix});
  assert.equal(request.input.compositionIdentity.runId,prefix[0].runId);
  assert.deepEqual(request.input.orderedOccurrences.map(item=>item.id),['intro','chorus']);
  assert.equal(request.input.unrepresentedGroups[0].occurrenceId,'intro');
  assert.equal(request.input.unrepresentedGroups[0].voiceLanes[0].events.length,1);
  const result=applyCompositionMotifCoverageRepair({planDocument,originalUnits:prefix,response:responseFor(request.input,[{
    occurrenceId:'intro',motifId:'theme',startBeat:beat(1),durationBeats:beat(1),relation:'repeat',eventIds:['intro:tagged-repeat'],reason
  }])});
  assert.equal(result.correctedUnits.length,1);
  assert.equal(result.correctedUnits[0].occurrenceId,'intro');
  assert.equal(result.correctedUnits[0].motifs.at(-1).eventIds[0],'intro:tagged-repeat');
  assert.equal(result.audit.localUnitsValidated,true);
  assert.deepEqual(validateCompositionUnitMotifHistoryV3({planDocument,units:result.correctedUnits}),['theme']);
});

test('rejects empty and out-of-order unit prefixes',()=>{
  const {planDocument,units}=fixture();
  assert.throws(()=>buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:[]}),/non-empty ordered prefix/);
  assert.throws(()=>buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:[units[1]]}),/in reviewed Plan order/);
  assert.throws(()=>buildCompositionMotifCoverageRepairRequest({planDocument,originalUnits:[...units].reverse()}),/in reviewed Plan order/);
});
