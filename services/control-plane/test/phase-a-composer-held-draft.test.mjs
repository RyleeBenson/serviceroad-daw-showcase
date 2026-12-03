import test from 'node:test';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {HttpError} from '../src/domain.mjs';
import {buildCompositionPlanConformanceRequest} from '../src/composition-plan-conformance.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {buildHeldCompositionDraftSeed,buildHeldCompositionDraftSqlAttestation,validateHeldCompositionDraftSeed} from '../src/composition-held-draft-source.mjs';
import {assembleCompositionV3,validateCompositionUnitV3} from '../src/composition-v3.mjs';
import {referenceSetHash} from '../src/musical-plan.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const beat=n=>({n,d:1}),clone=value=>structuredClone(value),hash=value=>sha256Hex(stableJson(value)),uuid=()=>randomUUID();

function refreshSqlProof(sourceRun,unitOriginProofSha256){
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId:sourceRun.id,sourceRunStateSha256:hash(sourceRun.state),
    compositionSha256:sourceRun.state.compositionSha256,unitsSha256:hash(sourceRun.state.units),planSha256:sourceRun.state.planSha256,
    referenceSetSha256:sourceRun.state.referenceSetSha256};
  sourceRun.sqlAttestedHeldDraft=buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256});
  return sourceRun;
}

function uppercaseSavedEnvelope(fx){
  const state=fx.sourceRun.state;
  const sourceRunId=fx.sourceRun.id.toUpperCase(),sourceReviewId=fx.sourceRun.reviewId.toUpperCase(),sourceRevisionId=state.baseRevisionId.toUpperCase();
  fx.sourceRun.id=sourceRunId;fx.sourceRun.reviewId=sourceReviewId;
  state.baseRevisionId=sourceRevisionId;
  for(const unit of state.units){unit.runId=sourceRunId;unit.planRevisionId=sourceRevisionId;}
  const composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:sourceRevisionId,planSha256:state.planSha256,
    runId:sourceRunId,planReviewId:sourceReviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:state.composition.title,
    reviewState:state.composition.reviewState});
  state.composition=composition;state.compositionSha256=hash(composition);state.planConformance.compositionSha256=state.compositionSha256;
  const unitOriginProofSha256=hash(state.units.map(unit=>({occurrenceId:unit.occurrenceId,sourceUnitSha256:hash(unit),source:'provider_receipt_or_reviewed_recovery'})));
  refreshSqlProof(fx.sourceRun,unitOriginProofSha256);
  fx.args.sourceStateSha256=hash(state);fx.args.sourceCompositionSha256=state.compositionSha256;
  fx.args.planDocument=clone(fx.sourcePlan);fx.args.planRevisionId=sourceRevisionId;fx.args.planSha256=state.planSha256;
  fx.args.planReviewId=sourceReviewId;
}

function fixture(){
  const songId=uuid(),sourceRunId=uuid(),sourceReviewId=uuid(),sourceRevisionId=uuid(),targetRevisionId=uuid(),targetReviewId=uuid();
  const sourcePlan={schemaVersion:1,title:'Song',notes:'Keep the original Song notes.',sectionDefinitions:[],sectionInstances:[],musicalPlan:{
    schemaVersion:1,style:'Rock',brief:'A short held draft.',vocalTreatment:'Instrumental.',durationSeconds:2,
    parts:[{id:'guitar',name:'Guitar',role:'Play a direct riff.',kind:'pitched',required:true}],
    occurrences:[
      {id:'intro',name:'Intro',startBeat:beat(0),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Establish C.',transitionIntent:'Carry into the ending.'},
      {id:'ending',name:'Ending',startBeat:beat(2),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Resolve to C.',transitionIntent:'Finish clearly.'}
    ],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],
    ending:{occurrenceId:'ending',intent:'End on a held C.'},openChoices:[]
  }};
  const sourcePlanSha256=hash(sourcePlan),references=[],sourceReferenceSetSha256=referenceSetHash(references);
  const rawUnits=[
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,occurrenceId:'intro',
      voices:[{id:'intro:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'intro:entry',partId:'guitar',voiceId:'intro:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],
      transition:{fromOccurrenceId:'intro',toOccurrenceId:'ending',intent:'Carry into the ending.',eventIds:['intro:entry','ending:entry']}},
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,occurrenceId:'ending',
      voices:[{id:'ending:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'ending:entry',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:64}],harmony:[],motifs:[],grooveMap:[],
      ending:{occurrenceId:'ending',intent:'End on a held C.',eventIds:['ending:entry']}}
  ];
  const units=rawUnits.map(unit=>validateCompositionUnitV3(unit,{planDocument:sourcePlan,planRevisionId:sourceRevisionId,
    planSha256:sourcePlanSha256,runId:sourceRunId,occurrenceId:unit.occurrenceId}));
  const composition=assembleCompositionV3({planDocument:sourcePlan,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,runId:sourceRunId,
    planReviewId:sourceReviewId,referenceSetSha256:sourceReferenceSetSha256,units,title:'Song',reviewState:'review_required'});
  const state={schemaVersion:1,requiresPlanConformance:true,baseRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,planDocument:clone(sourcePlan),
    referenceSetSha256:sourceReferenceSetSha256,references,palette:{motifs:[],harmonicVocabulary:['C major'],partVocabulary:[],developmentStrategy:'Keep it direct.'},
    units:clone(units),attempts:[],composition,compositionSha256:hash(composition),planConformance:{contractVersion:1,status:'review_required',
      planSha256:sourcePlanSha256,compositionSha256:hash(composition),evidenceSha256:'e'.repeat(64),providerAttemptId:uuid(),requirements:[{requirementId:'x'}],
      assessment:{status:'review_required',issues:['The ending needs attention.']},failedOccurrenceIds:['ending']},unitRecoveryDecisions:[],unitRecoveryAttachments:[]};
  const sourceRun={id:sourceRunId,songId,reviewId:sourceReviewId,proposalId:null,status:'review_required',state};
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId,sourceRunStateSha256:hash(state),compositionSha256:state.compositionSha256,
    unitsSha256:hash(state.units),planSha256:state.planSha256,referenceSetSha256:state.referenceSetSha256};
  const unitOriginProofSha256=hash(units.map(unit=>({occurrenceId:unit.occurrenceId,sourceUnitSha256:hash(unit),source:'provider_receipt_or_reviewed_recovery'})));
  sourceRun.sqlAttestedHeldDraft=buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256});
  const targetPlan=clone(sourcePlan);targetPlan.musicalPlan.style='Rock, resolved riff';targetPlan.musicalPlan.brief='Retain the riff and clarify its ending.';
  targetPlan.musicalPlan.parts[0].role='Play the riff directly and close together.';
  targetPlan.musicalPlan.occurrences[1].harmonicIntent='Resolve on a held C chord.';
  targetPlan.musicalPlan.ending.intent='End together on a held C chord.';
  const args={sourceRun,sourceStateSha256:hash(state),sourceCompositionSha256:hash(composition),newRunId:uuid(),planDocument:targetPlan,
    planRevisionId:targetRevisionId,planSha256:hash(targetPlan),planReviewId:targetReviewId,referenceSetSha256:sourceReferenceSetSha256,references};
  return {args,sourceRun,sourcePlan,targetPlan,units,composition,state};
}


async function executeHeld(fx,{negative=false,sourceMutation=null,runMutation=null,nativeReview=false,restart=false}={}) {
  const seed=buildHeldCompositionDraftSeed(fx.args);
  const run={id:fx.args.newRunId,songId:fx.sourceRun.songId,reviewId:fx.args.planReviewId,status:'running',leaseToken:uuid(),state:{
    schemaVersion:1,requiresPlanConformance:true,baseRevisionId:fx.args.planRevisionId,planSha256:fx.args.planSha256,
    referenceSetSha256:fx.args.referenceSetSha256,planDocument:clone(fx.targetPlan),references:[],compositionTitle:seed.composition.title,
    seedSource:clone(seed.seedSource),seededUnits:clone(seed.units),seededPalette:clone(seed.palette),
    seededComposition:clone(seed.composition),seededCompositionSha256:seed.compositionSha256,
    units:clone(seed.units),palette:clone(seed.palette),composition:clone(seed.composition),compositionSha256:seed.compositionSha256,
    attempts:[],failure:null}};
  runMutation?.(run);
  const calls={source:[],provider:0,reviews:0,saves:0},checkpoints=[],receipts=new Map();
  const originalSource=clone(fx.sourceRun);
  const repo={
    getCompositionContinuationSource:async(songId,sourceRunId,options={})=>{
      calls.source.push(clone(options));
      assert.equal(songId,fx.sourceRun.songId);assert.equal(sourceRunId,fx.sourceRun.id);
      if(options.sourceMode!=='held_complete_draft')throw new HttpError(409,'composition_continuation_source_invalid','Only a completed composition with its linked saved proposal can be continued.');
      assert.equal(options.expectedStateSha256,seed.seedSource.sourceRunStateSha256);
      assert.equal(options.expectedCompositionSha256,seed.seedSource.sourceCompositionSha256);
      const source=clone(fx.sourceRun);sourceMutation?.(source);
      return {sourceRun:source,sourceProposal:null,sourceAppliedPlan:null};
    },
    checkpointCompositionRun:async value=>{checkpoints.push(clone(value));return true;},
    recordCompositionProviderAttempt:async()=>({id:uuid()})
  };
  const options={repo,observe:()=>{},
    invoke:async request=>{
      calls.provider++;
      assert.equal(nativeReview,true,'no external provider is available to this test');
      assert.equal(request.input.compositionSha256,checkpoints.at(-1).state.compositionSha256,'only the exact complete-score review may dispatch');
      const composition=checkpoints.at(-1).state.composition;
      const prepared=buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition,promptEncodingVersion:request.input.promptEncodingVersion});
      const value={status:negative?'review_required':'pass',requirementAssessments:prepared.requirements.map((requirement,index)=>({
        requirementId:requirement.requirementId,status:negative&&index===0?'fail':'pass',eventIds:composition.events.map(event=>event.id),
        reason:negative&&index===0?'This exact saved requirement remains unmet.':'The cited saved score events satisfy this requirement.'
      })),issues:negative?['The corrected Plan still has a genuine unmet requirement.']:[]};
      return {value,evidence:{requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',
        deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,
        status:'completed',responseId:uuid(),completedAt:new Date().toISOString(),requestSha256:prepared.providerRequestSha256,
        instructions:request.instructions,input:request.input,responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},
        output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]}};
    },
    evidenceStore:{append:async event=>{if(event.eventType==='completed')receipts.set(event.attemptId,clone(event.payload));},
      recover:async({attemptId})=>receipts.get(attemptId)||null,readCompleted:async({attemptId})=>receipts.get(attemptId)||null,readEvent:async()=>null},
    begin:async()=>({thread:{id:uuid()},message:{id:uuid()}}),
    save:async()=>{calls.saves++;return {proposal:{id:uuid()}};},
    ...(nativeReview?{}:{reviewPlanConformance:async({composition,planDocument})=>{calls.reviews++;return {
      contractVersion:1,status:negative?'review_required':'pass',planSha256:hash(planDocument),compositionSha256:hash(composition),
      assessment:{issues:negative?['The corrected Plan still has a genuine unmet requirement.']:[]},failedOccurrenceIds:negative?['ending']:[]};}})
  };
  const result=await executeCompositionRun(run,options);
  const restartResult=restart?await executeCompositionRun({...run,state:clone(checkpoints.at(-1).state)},options):null;
  assert.deepEqual(fx.sourceRun,originalSource,'source negative review and score stay immutable');
  return {result,restartResult,calls,checkpoints,seed,run};
}

test('held draft reaches a fresh whole-score review without recomposing its saved sections',async()=>{
  const fx=fixture(),out=await executeHeld(fx);
  assert.equal(out.result.failure,undefined,JSON.stringify(out.result));
  assert.equal(out.calls.reviews,1);assert.equal(out.calls.saves,1);assert.equal(out.calls.provider,0);
  assert.deepEqual(out.checkpoints.at(-1).state.units,out.seed.units);
  assert.deepEqual(out.checkpoints.at(-1).state.seededComposition,out.seed.composition);
  assert.equal(out.checkpoints.at(-1).state.planConformance.status,'pass');
});

test('held draft negative fresh review remains held with the exact saved notes',async()=>{
  const out=await executeHeld(fixture(),{negative:true});
  assert.equal(out.result.failure?.code,'composition_plan_conformance_required',JSON.stringify(out.result));
  assert.equal(out.calls.reviews,1);assert.equal(out.calls.saves,0);assert.equal(out.calls.provider,0);
  assert.deepEqual(out.checkpoints.at(-1).state.units,out.seed.units);
  assert.equal(out.checkpoints.at(-1).state.planConformance.status,'review_required');
});

test('held draft rejects stale source evidence before fresh review',async()=>{
  const out=await executeHeld(fixture(),{sourceMutation:source=>{source.state.units[0].events[0].midi=61;}});
  assert.ok(out.result.failure);assert.equal(out.calls.reviews,0);assert.equal(out.calls.saves,0);assert.equal(out.calls.provider,0);
});

test('held draft rejects altered immutable imported notes before fresh review',async()=>{
  const out=await executeHeld(fixture(),{runMutation:run=>{run.state.seededUnits[0].events[0].midi=61;}});
  assert.ok(out.result.failure);assert.equal(out.calls.reviews,0);assert.equal(out.calls.saves,0);assert.equal(out.calls.provider,0);
});


test('held import requires a genuine freshly validated conformance receipt before a proposal',async()=>{
  const out=await executeHeld(fixture(),{nativeReview:true});
  assert.equal(out.result.failure,undefined,JSON.stringify(out.result));
  assert.equal(out.calls.provider,1);assert.equal(out.calls.reviews,0);assert.equal(out.calls.saves,1);
  const saved=out.checkpoints.at(-1).state;
  assert.equal(saved.planConformance.status,'pass');assert.equal(saved.planConformance.promptEncodingVersion,5);
  assert.equal(saved.planConformance.compositionSha256,saved.compositionSha256);
  assert.ok(saved.planConformance.providerAttemptId);assert.deepEqual(saved.units,out.seed.units);
  assert.equal(saved.attempts.length,1);assert.match(saved.attempts[0].stage,/^plan_conformance:/);
});

test('negative real conformance receipt cannot publish, rewrite sections, or repeat on restart',async()=>{
  const out=await executeHeld(fixture(),{nativeReview:true,negative:true,restart:true});
  assert.equal(out.result.failure?.code,'composition_plan_conformance_required',JSON.stringify(out.result));
  assert.equal(out.restartResult.failure?.code,'composition_plan_conformance_required',JSON.stringify(out.restartResult));
  assert.equal(out.calls.provider,1);assert.equal(out.calls.saves,0);
  const saved=out.checkpoints.at(-1).state;
  assert.equal(saved.planConformance.status,'review_required');assert.ok(saved.planConformance.providerAttemptId);
  assert.deepEqual(saved.units,out.seed.units);assert.deepEqual(saved.palette,out.seed.palette);
  assert.equal(saved.semanticRepairIntents,undefined);assert.equal(saved.semanticRepairs,undefined);
});

for(const [label,mutation] of [
  ['target run identity',run=>{run.id=uuid();}],
  ['target review identity',run=>{run.reviewId=uuid();}],
  ['target revision identity',run=>{run.state.baseRevisionId=uuid();}],
  ['target Plan hash',run=>{run.state.planSha256='f'.repeat(64);}],
  ['target reference hash',run=>{run.state.referenceSetSha256='f'.repeat(64);}],
  ['current notes',run=>{run.state.units[0].events[0].midi=61;}],
  ['current composition',run=>{run.state.composition.events[0].midi=61;}],
  ['current composition hash',run=>{run.state.compositionSha256='f'.repeat(64);}],
  ['current palette',run=>{run.state.palette.developmentStrategy='Altered';}],
  ['source locks',run=>{run.state.planDocument.musicalPlan.protectedMaterial.push({referenceId:'not-a-source',description:'New exact notes'});}],
  ['target Plan geometry',run=>{run.state.planDocument.musicalPlan.occurrences[0].durationBeats=beat(3);}],
  ['pending section correction',run=>{run.state.unitRecoveryDecisions=[{status:'pending'}];}]
])test(`held import rejects altered ${label} without a review or proposal`,async()=>{
  const out=await executeHeld(fixture(),{runMutation:mutation,nativeReview:true});
  assert.ok(out.result.failure);assert.equal(out.calls.provider,0);assert.equal(out.calls.saves,0);
});


function sixSectionFixture(){
  const fx=fixture(),state=fx.sourceRun.state,source=state.planDocument;
  const ids=['intro','verse','chorus','bridge','reprise','ending'];
  source.musicalPlan.durationSeconds=6;
  source.musicalPlan.occurrences=ids.map((id,index)=>({
    ...clone(source.musicalPlan.occurrences[index===ids.length-1?1:0]),id,name:id,startBeat:beat(index*2)
  }));
  state.planSha256=hash(source);
  state.units=ids.map((occurrenceId,index)=>{
    const unit=clone(state.units[index===ids.length-1?1:0]);
    unit.occurrenceId=occurrenceId;unit.planSha256=state.planSha256;
    unit.voices[0].id=`${occurrenceId}:guitar`;unit.events[0].id=`${occurrenceId}:entry`;unit.events[0].occurrenceId=occurrenceId;unit.events[0].voiceId=unit.voices[0].id;
    if(unit.transition){unit.transition.fromOccurrenceId=occurrenceId;unit.transition.toOccurrenceId=ids[index+1];unit.transition.eventIds=[unit.events[0].id,`${ids[index+1]}:entry`];}
    if(unit.ending){unit.ending.occurrenceId=occurrenceId;unit.ending.eventIds=[unit.events[0].id];}
    return validateCompositionUnitV3(unit,{planDocument:source,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:fx.sourceRun.id,occurrenceId});
  });
  state.composition=assembleCompositionV3({planDocument:source,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:fx.sourceRun.id,planReviewId:fx.sourceRun.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:'Song',reviewState:'review_required'});
  state.compositionSha256=hash(state.composition);state.planConformance.planSha256=state.planSha256;state.planConformance.compositionSha256=state.compositionSha256;
  refreshSqlProof(fx.sourceRun,hash(state.units));
  fx.targetPlan=clone(source);fx.targetPlan.musicalPlan.occurrences[2].harmonicIntent='One complete pass of the harmony within the saved section length.';
  Object.assign(fx.args,{sourceStateSha256:hash(state),sourceCompositionSha256:state.compositionSha256,planDocument:fx.targetPlan,planSha256:hash(fx.targetPlan)});
  return fx;
}

test('all six saved sections survive a prose-only Plan correction and genuine fresh review',async()=>{
  const out=await executeHeld(sixSectionFixture(),{nativeReview:true});
  assert.equal(out.result.failure,undefined,JSON.stringify(out.result));assert.equal(out.calls.provider,1);assert.equal(out.calls.saves,1);
  const saved=out.checkpoints.at(-1).state;
  assert.equal(saved.units.length,6);assert.deepEqual(saved.units,out.seed.units);assert.deepEqual(saved.composition.events,out.seed.composition.events);
  assert.deepEqual(saved.composition.harmony,out.seed.composition.harmony);assert.deepEqual(saved.palette,out.seed.palette);
  assert.equal(saved.attempts.length,1);assert.match(saved.attempts[0].stage,/^plan_conformance:/);
});
