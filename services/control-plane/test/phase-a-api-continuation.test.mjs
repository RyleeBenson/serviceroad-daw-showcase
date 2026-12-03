import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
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
  const sourceAfter={...clone(sourcePlan),schemaVersion:2,composition:clone(sourceComposition)};
  const sourceProposal={id:sourceProposalId,songId,baseRevisionId:sourceRevisionId,status:'stale',appliedRevisionId:null,
    operations:[{type:'compose_reviewed_plan',runId:sourceRunId,reviewId:sourceReviewId,planSha256:sourcePlanSha,referenceSetSha256:refsSha,
      composition:clone(sourceComposition),compositionSha256:hash(sourceComposition)}],beforeDocument:clone(sourcePlan),afterDocument:sourceAfter};
  const targetPlan=clone(sourcePlan);targetPlan.musicalPlan.style='Alternative rock';targetPlan.musicalPlan.brief='Keep the riff and clarify the ending.';
  targetPlan.musicalPlan.parts[0].role='Keep the riff clear.';targetPlan.musicalPlan.occurrences[1].harmonicIntent='Resolve with a held C chord.';
  targetPlan.musicalPlan.ending.intent='End on a held C chord.';
  const targetSha=hash(targetPlan);
  const seedInput={sourceRun,sourceProposal,newRunId:runId,planDocument:targetPlan,planRevisionId:revisionId,planSha256:targetSha,planReviewId:reviewId,
    referenceSetSha256:refsSha,references};
  const seed=buildCompositionContinuationSeed(seedInput);
  const composition=assembleCompositionV3({planDocument:targetPlan,planRevisionId:revisionId,planSha256:targetSha,runId,planReviewId:reviewId,
    referenceSetSha256:refsSha,units:seed.units,title:sourceComposition.title,reviewState:'review_required'});
  const planConformance={contractVersion:1,status:'review_required',planSha256:targetSha,compositionSha256:hash(composition),
    assessment:{issues:['The ending needs the approved held C chord.']},failedOccurrenceIds:['ending']};
  const run={id:runId,songId,reviewId,status:'review_required',state:{schemaVersion:1,requiresPlanConformance:true,baseRevisionId:revisionId,planSha256:targetSha,
    referenceSetSha256:refsSha,planDocument:targetPlan,references,compositionTitle:composition.title,seedSource:seed.seedSource,
    seededUnits:clone(seed.units),seededPalette:clone(seed.palette),palette:clone(seed.palette),units:clone(seed.units),attempts:[],composition,
    compositionSha256:hash(composition),planConformance,failure:null}};
  return {run,sourceRun,sourceProposal,sourceAppliedPlan:null,songId,runId,seed,refsSha};
}

function appFor(fx,{engineeringFixture=false,sourceOverride=null}={}) {
  const calls={sourceReads:0,sourceReadsDuringUpdate:0,updates:0,receiptReads:0,completedReads:0,providerCalls:0,planWrites:0};
  const source=sourceOverride??{sourceRun:clone(fx.sourceRun),sourceProposal:clone(fx.sourceProposal),sourceAppliedPlan:fx.sourceAppliedPlan};
  let updateTransformActive=false;
  const route=`/v1/songs/${fx.songId}/composition-runs/${fx.runId}`;
  const options={
    song:async id=>({id,engineeringFixture}),
    repo:{
      getCompositionRun:async(songId,runId)=>songId===fx.songId&&runId===fx.runId?clone(fx.run):null,
      getCompositionContinuationSource:async(songId,sourceRunId)=>{
        calls.sourceReads+=1;
        if(updateTransformActive)calls.sourceReadsDuringUpdate+=1;
        assert.equal(songId,fx.songId);assert.equal(sourceRunId,fx.run.state.seedSource.sourceRunId);
        return clone(source);
      },
      updateCompositionRunRecovery:async({songId,id,expectedStateSha256,transform})=>{
        calls.updates+=1;
        assert.equal(songId,fx.songId);assert.equal(id,fx.runId);
        if(hash(fx.run.state)!==expectedStateSha256)throw Object.assign(new Error('stale state'),{code:'stale_composition_recovery'});
        let next;
        updateTransformActive=true;
        try{next=await transform(clone(fx.run));}finally{updateTransformActive=false;}
        fx.run={...fx.run,state:clone(next),status:'review_required',leaseToken:null,leaseExpiresAt:null};
        return clone(fx.run);
      }
    },
    compositionEvidence:{
      readCompleted:async()=>{calls.completedReads+=1;throw new Error('Imported sections do not have new provider receipts.');},
      readEvent:async()=>{calls.receiptReads+=1;throw new Error('Continuation correction must not read provider attempt events.');}
    },
    invoke:async()=>{calls.providerCalls+=1;throw new Error('Continuation review must not invoke a provider.');},
    append:async()=>{calls.planWrites+=1;throw new Error('Section correction must not write a Plan revision.');}
  };
  return {calls,options,route};
}

test('imported-source correction GET and POST use the verified source without provider receipts or calls',async()=>{
  const fx=fixture(),app=appFor(fx);
  const get=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  assert.equal(get.status,200);assert.equal(get.body.candidate.source.mode,'continuation_source');
  assert.equal(get.body.candidate.source.occurrenceId,'ending');assert.equal(get.body.candidate.source.targetUnitIndex,1);
  assert.equal(Object.hasOwn(get.body.candidate.source,'attemptId'),false);
  assert.equal(get.body.proposal,null);
  const corrected=clone(get.body.candidate.baselineUnit);corrected.events[0].midi=67;
  const post=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{
    candidateSha256:get.body.candidate.candidateSha256,expectedStateSha256:get.body.candidate.runStateSha256,
    correctedUnit:corrected,reason:'Match the approved ending intent.'
  }},app.options);
  assert.equal(post.status,201);assert.equal(post.body.proposal.status,'pending');
  assert.equal(post.body.proposal.source.mode,'continuation_source');assert.equal(Object.hasOwn(post.body.proposal.source,'attemptId'),false);
  assert.equal(fx.run.state.units[1].events[0].midi,64,'proposal does not partially publish a corrected unit');
  assert.deepEqual(fx.run.state.attempts,[],'the imported run does not receive a fictitious provider attempt');
  assert.equal(app.calls.receiptReads+app.calls.completedReads+app.calls.providerCalls+app.calls.planWrites,0);
  assert.equal(app.calls.updates,1);
});

test('Keep validates the exact imported replacement and source tampering is rejected',async()=>{
  const fx=fixture(),app=appFor(fx);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  const corrected=clone(read.body.candidate.baselineUnit);corrected.events[0].midi=67;
  const post=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:read.body.candidate.runStateSha256,correctedUnit:corrected,reason:'Use the reviewed ending pitch.'}},app.options);
  const kept=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/keep-correction`,body:{proposalId:post.body.proposal.id,
    proposalSha256:post.body.proposal.proposalSha256,expectedStateSha256:post.body.runStateSha256}},app.options);
  assert.equal(kept.status,200);assert.equal(kept.body.run.state.unitRecoveryDecisions[0].status,'kept');
  assert.equal(kept.body.run.state.units[1].events[0].midi,64,'Keep records approval; the composer performs attachment later');
  assert.deepEqual(kept.body.run.state.attempts,[]);
  assert.equal(app.calls.receiptReads+app.calls.completedReads+app.calls.providerCalls,0);

  const forged=fixture();
  const source=clone(forged.sourceRun);source.state.compositionSha256='0'.repeat(64);
  const tamperedApp=appFor(forged,{sourceOverride:{sourceRun:source,sourceProposal:clone(forged.sourceProposal),sourceAppliedPlan:null}});
  await assert.rejects(dispatchPhaseARoute({method:'GET',pathname:`${tamperedApp.route}/correction`},tamperedApp.options),error=>error.code==='continuation_recovery_seed_invalid');
  assert.equal(tamperedApp.calls.updates,0);assert.equal(tamperedApp.calls.providerCalls,0);
});

test('continuation Keep authenticates its source before the run transaction and revalidates under the run CAS',async()=>{
  const fx=fixture(),app=appFor(fx);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  const corrected=clone(read.body.candidate.baselineUnit);corrected.events[0].midi=67;
  const post=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:read.body.candidate.runStateSha256,correctedUnit:corrected,reason:'Use the reviewed ending pitch.'}},app.options);
  const kept=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/keep-correction`,body:{proposalId:post.body.proposal.id,
    proposalSha256:post.body.proposal.proposalSha256,expectedStateSha256:post.body.runStateSha256}},app.options);
  assert.equal(kept.status,200);
  assert.equal(app.calls.sourceReads,3,'candidate, proposal, and Keep each authenticate their source snapshot');
  assert.equal(app.calls.sourceReadsDuringUpdate,0,'no source query is nested in a run transaction callback');

  const stale=fixture(),staleApp=appFor(stale);
  const staleRead=await dispatchPhaseARoute({method:'GET',pathname:`${staleApp.route}/correction`},staleApp.options);
  const staleCorrected=clone(staleRead.body.candidate.baselineUnit);staleCorrected.events[0].midi=67;
  const stalePost=await dispatchPhaseARoute({method:'POST',pathname:`${staleApp.route}/correction`,body:{candidateSha256:staleRead.body.candidate.candidateSha256,
    expectedStateSha256:staleRead.body.candidate.runStateSha256,correctedUnit:staleCorrected,reason:'Use the reviewed ending pitch.'}},staleApp.options);
  const originalRead=staleApp.options.repo.getCompositionContinuationSource;
  staleApp.options.repo.getCompositionContinuationSource=async(...args)=>{
    const authenticated=await originalRead(...args);
    stale.run.state.seedSource.targetPlanSha256='0'.repeat(64);
    return authenticated;
  };
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`${staleApp.route}/keep-correction`,body:{proposalId:stalePost.body.proposal.id,
    proposalSha256:stalePost.body.proposal.proposalSha256,expectedStateSha256:stalePost.body.runStateSha256}},staleApp.options),
    error=>error.code==='stale_composition_recovery');
  assert.equal(stale.run.state.unitRecoveryDecisions[0].status,'pending','a run changed after it was read cannot record Keep');
  assert.equal(staleApp.calls.sourceReadsDuringUpdate,0);
});

test('continuation Keep rejects a changed authenticated source before opening the run transaction',async()=>{
  const fx=fixture(),app=appFor(fx);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  const corrected=clone(read.body.candidate.baselineUnit);corrected.events[0].midi=67;
  const post=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:read.body.candidate.runStateSha256,correctedUnit:corrected,reason:'Use the reviewed ending pitch.'}},app.options);
  const originalRead=app.options.repo.getCompositionContinuationSource;
  app.options.repo.getCompositionContinuationSource=async(...args)=>{
    const authenticated=await originalRead(...args);
    authenticated.sourceRun.state.compositionSha256='0'.repeat(64);
    return authenticated;
  };
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`${app.route}/keep-correction`,body:{proposalId:post.body.proposal.id,
    proposalSha256:post.body.proposal.proposalSha256,expectedStateSha256:post.body.runStateSha256}},app.options),
    error=>error.code==='continuation_recovery_seed_invalid');
  assert.equal(app.calls.updates,1,'the existing update is only the pending proposal write; invalid source blocks Keep');
  assert.equal(app.calls.sourceReadsDuringUpdate,0);
  assert.equal(fx.run.state.unitRecoveryDecisions[0].status,'pending');
});

test('continuation Keep rejects a newer run state even when the caller presents its matching hash',async()=>{
  const fx=fixture(),app=appFor(fx);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  const corrected=clone(read.body.candidate.baselineUnit);corrected.events[0].midi=67;
  const post=await dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:read.body.candidate.runStateSha256,correctedUnit:corrected,reason:'Use the reviewed ending pitch.'}},app.options);
  const newerState={...clone(fx.run.state),failure:{code:'concurrent_change',message:'A different writer updated this run.'}};
  const newerStateSha256=hash(newerState);
  const originalRead=app.options.repo.getCompositionContinuationSource;
  app.options.repo.getCompositionContinuationSource=async(...args)=>{
    const authenticated=await originalRead(...args);
    fx.run={...fx.run,state:clone(newerState)};
    return authenticated;
  };
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`${app.route}/keep-correction`,body:{proposalId:post.body.proposal.id,
    proposalSha256:post.body.proposal.proposalSha256,expectedStateSha256:newerStateSha256}},app.options),
    error=>error.code==='stale_composition_recovery');
  assert.equal(fx.run.state.unitRecoveryDecisions[0].status,'pending','the newer run state remains untouched by Keep');
  assert.equal(app.calls.sourceReadsDuringUpdate,0);
});

test('API rejects stale pins and engineering labels on ordinary Songs before recording a correction',async()=>{
  const fx=fixture(),app=appFor(fx);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`${app.route}/correction`},app.options);
  const corrected=clone(read.body.candidate.baselineUnit);corrected.events[0].midi=67;
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:'0'.repeat(64),correctedUnit:corrected,reason:'Stale correction.'}},app.options),error=>error.code==='stale_composition_recovery');
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`${app.route}/correction`,body:{candidateSha256:read.body.candidate.candidateSha256,
    expectedStateSha256:read.body.candidate.runStateSha256,correctedUnit:corrected,reason:'Do not label this as engineering.',engineeringDecision:true}},app.options),
    error=>error.code==='invalid_engineering_decision');
  assert.equal(app.calls.updates,0);assert.equal(app.calls.providerCalls,0);assert.equal(app.calls.planWrites,0);
});
