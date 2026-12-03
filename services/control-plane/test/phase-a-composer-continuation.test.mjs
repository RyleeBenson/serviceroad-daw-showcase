import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import {
  buildCompositionContinuationRecoveryAttachment,
  buildCompositionContinuationRecoveryCandidate,
  buildCompositionContinuationRecoveryProposal,
  validateAcceptedCompositionContinuationRecovery
} from '../src/composition-continuation-recovery.mjs';
import { buildCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const uuid = () => randomUUID();

function fixture() {
  const songId=uuid(),sourceRunId=uuid(),sourceReviewId=uuid(),sourceRevisionId=uuid(),sourceProposalId=uuid();
  const runId=uuid(),reviewId=uuid(),revisionId=uuid();
  const sourcePlan={schemaVersion:1,title:'Original title',notes:'Keep the original arrangement.',sectionDefinitions:[],sectionInstances:[],musicalPlan:{
    schemaVersion:1,style:'Rock',brief:'A short instrumental riff.',vocalTreatment:'Instrumental.',durationSeconds:2,
    parts:[{id:'keys',name:'Guitar',role:'Play the riff.',kind:'pitched',required:true}],
    occurrences:[
      {id:'intro',name:'Intro',startBeat:beat(0),durationBeats:beat(2),requiredPartIds:['keys'],recurringIdeaIds:[],harmonicIntent:'Establish C.',transitionIntent:'Carry the last note into the ending.'},
      {id:'ending',name:'Ending',startBeat:beat(2),durationBeats:beat(2),requiredPartIds:['keys'],recurringIdeaIds:[],harmonicIntent:'Resolve to C.',transitionIntent:'Finish the arrangement.'}
    ],
    tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],
    ending:{occurrenceId:'ending',intent:'End on a held C.'},openChoices:[]
  }};
  const sourcePlanSha=hash(sourcePlan),references=[],refsSha=referenceSetHash(references);
  const rawUnits=[
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha,occurrenceId:'intro',
      voices:[{id:'intro:guitar',partId:'keys',name:'Guitar',kind:'pitched'}],
      events:[{id:'intro:entry',partId:'keys',voiceId:'intro:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],
      transition:{fromOccurrenceId:'intro',toOccurrenceId:'ending',intent:'Carry the last note into the ending.',eventIds:['intro:entry','ending:entry']}},
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha,occurrenceId:'ending',
      voices:[{id:'ending:guitar',partId:'keys',name:'Guitar',kind:'pitched'}],
      events:[{id:'ending:entry',partId:'keys',voiceId:'ending:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:64}],harmony:[],motifs:[],grooveMap:[],
      ending:{occurrenceId:'ending',intent:'End on a held C.',eventIds:['ending:entry']}}
  ];
  const sourceUnits=rawUnits.map(unit=>validateCompositionUnitV3(unit,{planDocument:sourcePlan,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha,runId:sourceRunId,occurrenceId:unit.occurrenceId}));
  const sourceComposition=assembleCompositionV3({planDocument:sourcePlan,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha,runId:sourceRunId,
    planReviewId:sourceReviewId,referenceSetSha256:refsSha,units:sourceUnits,title:'Original title'});
  const sourceRun={id:sourceRunId,songId,reviewId:sourceReviewId,proposalId:sourceProposalId,status:'completed',state:{
    baseRevisionId:sourceRevisionId,planSha256:sourcePlanSha,planDocument:clone(sourcePlan),referenceSetSha256:refsSha,references,
    palette:{motifs:[],harmonicVocabulary:['open fifth'],partVocabulary:[],developmentStrategy:'Keep the riff direct.'},units:clone(sourceUnits),
    attempts:sourceUnits.map(unit=>({id:uuid(),stage:`occurrence:${unit.occurrenceId}`,status:'completed',outputSha256:hash(unit)})),
    composition:sourceComposition,compositionSha256:hash(sourceComposition),requiresPlanConformance:false
  }};
  const sourceProposal={id:sourceProposalId,songId,baseRevisionId:sourceRevisionId,status:'stale',appliedRevisionId:null,
    operations:[{type:'compose_reviewed_plan',runId:sourceRunId,reviewId:sourceReviewId,planSha256:sourcePlanSha,referenceSetSha256:refsSha,
      composition:clone(sourceComposition),compositionSha256:hash(sourceComposition)}],beforeDocument:clone(sourcePlan),
    afterDocument:{...clone(sourcePlan),schemaVersion:2,composition:clone(sourceComposition)}};
  const targetPlan=clone(sourcePlan);targetPlan.musicalPlan.style='Alternative rock';targetPlan.musicalPlan.brief='Keep the riff and clarify the ending.';
  targetPlan.musicalPlan.parts[0].role='Keep the riff clear.';targetPlan.musicalPlan.occurrences[1].harmonicIntent='Resolve with a held C chord.';
  targetPlan.musicalPlan.ending.intent='End on a held C chord.';
  const targetSha=hash(targetPlan);
  const seed=buildCompositionContinuationSeed({sourceRun,sourceProposal,newRunId:runId,planDocument:targetPlan,planRevisionId:revisionId,
    planSha256:targetSha,planReviewId:reviewId,referenceSetSha256:refsSha,references});
  const composition=assembleCompositionV3({planDocument:targetPlan,planRevisionId:revisionId,planSha256:targetSha,runId,planReviewId:reviewId,
    referenceSetSha256:refsSha,units:seed.units,title:sourceComposition.title,reviewState:'review_required'});
  const planConformance={contractVersion:1,status:'review_required',planSha256:targetSha,compositionSha256:hash(composition),
    assessment:{issues:['The ending needs the approved held C chord.']},failedOccurrenceIds:['ending']};
  const run={id:runId,songId,reviewId,status:'review_required',leaseToken:uuid(),state:{schemaVersion:1,requiresPlanConformance:true,
    baseRevisionId:revisionId,planSha256:targetSha,referenceSetSha256:refsSha,planDocument:targetPlan,references,compositionTitle:composition.title,
    seedSource:seed.seedSource,seededUnits:clone(seed.units),seededPalette:clone(seed.palette),palette:clone(seed.palette),units:clone(seed.units),
    attempts:[],composition,compositionSha256:hash(composition),planConformance,failure:null}};
  const candidate=buildCompositionContinuationRecoveryCandidate({run,sourceRun,sourceProposal,occurrenceId:'ending'});
  const correctedUnit=clone(candidate.baselineUnit);correctedUnit.events[0].midi=60;
  const pending=buildCompositionContinuationRecoveryProposal({run,candidate,sourceRun,sourceProposal,correctedUnit,
    reason:'Match the approved held C ending.'});
  pending.status='kept';pending.reviewedAt=new Date().toISOString();
  run.state.unitRecoveryDecisions=[pending];
  const checked=validateAcceptedCompositionContinuationRecovery({run,decision:pending,sourceRun,sourceProposal});
  assert.equal(checked.attached,false);
  return {run,sourceRun,sourceProposal,decision:pending,sourceUnits:clone(seed.units),checked};
}

test('claimed continuation attaches the kept imported correction, rebuilds the full score, and never dispatches or reads a new receipt',async()=>{
  const fx=fixture(),checkpoints=[];
  const originalUnits=clone(fx.run.state.seededUnits);
  const counters={sourceReads:0,receiptReads:0,eventReads:0,providerCalls:0,saves:0};
  let latestState=clone(fx.run.state);
  const repo={
    getCompositionContinuationSource:async()=>{counters.sourceReads+=1;return{sourceRun:clone(fx.sourceRun),sourceProposal:clone(fx.sourceProposal),sourceAppliedPlan:null};},
    checkpointCompositionRun:async input=>{checkpoints.push(clone(input));latestState=clone(input.state);return true;},
    recordCompositionProviderAttempt:async()=>{throw new Error('No provider attempt should be created for an imported correction.');}
  };
  const evidenceStore={
    append:async()=>{throw new Error('No provider evidence should be written.');},
    recover:async()=>null,
    readCompleted:async()=>{counters.receiptReads+=1;throw new Error('Continuation sources are not provider attempts.');},
    readEvent:async()=>{counters.eventReads+=1;throw new Error('Continuation corrections do not read provider attempt events.');}
  };
  const result=await executeCompositionRun({...fx.run,status:'running'}, {
    repo,evidenceStore,invoke:async()=>{counters.providerCalls+=1;throw new Error('All continuation sections are already present.');},
    begin:async()=>({thread:{id:uuid()},message:{id:uuid()}}),
    save:async()=>{counters.saves+=1;return{proposal:{id:uuid()}};},
    reviewPlanConformance:async({request,composition})=>({contractVersion:1,status:'pass',planSha256:request.planSha256,compositionSha256:hash(composition),
      assessment:{issues:[]},failedOccurrenceIds:[]})
  });

  assert.equal(result.failure,undefined,JSON.stringify(result));
  assert.ok(result.proposal);assert.equal(counters.saves,1);
  assert.equal(counters.sourceReads>=1,true);
  assert.equal(counters.receiptReads+counters.eventReads+counters.providerCalls,0);
  assert.equal(latestState.units.length,2);
  assert.deepEqual(latestState.units[0],originalUnits[0],'the uncorrected imported occurrence remains exact');
  assert.equal(latestState.units[1].events[0].midi,60,'the kept replacement is attached at its saved target index');
  assert.deepEqual(latestState.seededUnits,originalUnits,'the immutable imported source snapshot is retained');
  assert.deepEqual(latestState.attempts,[],'the imported correction does not invent provider attempts');
  assert.equal(latestState.unitRecoveryAttachments.length,1);
  assert.equal(latestState.unitRecoveryAttachments[0].decisionId,fx.decision.id);
  assert.equal(latestState.unitRecoveryAttachments[0].sourceSeedSha256,fx.run.state.seedSource.seedSourceSha256);
  assert.equal(latestState.unitRecoveryAttachments[0].correctedUnitSha256,fx.decision.correctedUnitSha256);
  const assembled=assembleCompositionV3({planDocument:latestState.planDocument,planRevisionId:latestState.baseRevisionId,
    planSha256:latestState.planSha256,runId:fx.run.id,planReviewId:fx.run.reviewId,referenceSetSha256:latestState.referenceSetSha256,
    units:latestState.units,title:latestState.compositionTitle,reviewState:latestState.composition.reviewState});
  assert.deepEqual(latestState.composition,assembled,'attachment checkpoint contains a composition rebuilt from its exact current units');
  assert.equal(latestState.compositionSha256,hash(assembled));
  assert.equal(latestState.planConformance.status,'pass');
  assert.equal(latestState.planConformance.compositionSha256,latestState.compositionSha256);
  assert.ok(checkpoints.some(item=>item.state.unitRecoveryAttachments?.some(attachment=>attachment.decisionId===fx.decision.id)
    && item.state.compositionSha256===hash(item.state.composition)), 'the correction and reassembled score are checkpointed together');
});

test('composer refuses a kept continuation correction when its authenticated source changes',async()=>{
  const fx=fixture();let checkpoints=0,dispatches=0;
  const source=clone(fx.sourceRun);source.state.compositionSha256='0'.repeat(64);
  const result=await executeCompositionRun({...fx.run,status:'running'}, {
    repo:{getCompositionContinuationSource:async()=>({sourceRun:source,sourceProposal:clone(fx.sourceProposal),sourceAppliedPlan:null}),
      checkpointCompositionRun:async()=>{checkpoints+=1;return true;}},
    evidenceStore:{append:async()=>{},recover:async()=>null,readCompleted:async()=>null,readEvent:async()=>null},
    invoke:async()=>{dispatches+=1;throw new Error('Must not dispatch.');}
  });
  assert.equal(dispatches,0);
  assert.equal(result.failure?.code,'composition_continuation_source_invalid');
  assert.equal(checkpoints,1,'the failed run is released for review through its lease-bound checkpoint');
});

test('injected continuation review must pin the exact current Plan and score before proposal',async()=>{
  for(const wrong of ['plan','score']){
    const fx=fixture();let saves=0,calls=0;
    const result=await executeCompositionRun({...fx.run,status:'running'},{
      repo:{getCompositionContinuationSource:async()=>({sourceRun:clone(fx.sourceRun),sourceProposal:clone(fx.sourceProposal),sourceAppliedPlan:null}),checkpointCompositionRun:async()=>true},
      evidenceStore:{recover:async()=>null,readCompleted:async()=>{throw Error('No new receipt is authorized.');}},
      invoke:async()=>{calls++;throw Error('No new provider call is authorized.');},begin:async()=>({thread:{id:uuid()},message:{id:uuid()}}),save:async()=>{saves++;return{proposal:{id:uuid()}};},
      reviewPlanConformance:async({request,composition})=>({contractVersion:1,status:'pass',planSha256:wrong==='plan'?'0'.repeat(64):request.planSha256,compositionSha256:wrong==='score'?'0'.repeat(64):hash(composition),assessment:{issues:[]},failedOccurrenceIds:[]})
    });
    assert.equal(result.failure.code,'composition_plan_conformance_required');assert.equal(saves,0);assert.equal(calls,0);
  }
});
