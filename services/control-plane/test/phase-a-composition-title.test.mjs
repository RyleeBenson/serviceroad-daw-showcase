import test from 'node:test';
import assert from 'node:assert/strict';
import {executeCompositionRun as executeCompositionRunWithConformance} from '../src/phase-a-composer.mjs';
import {validateCompositionUnitV3,assembleCompositionV3} from '../src/composition-v3.mjs';
import {loadCompositionScorePromptContext} from '../src/composition-run-context.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const title='Engineering: Fictional Fixture';

function runWithTitle({includeTitle=true}={}){
  const state={
    baseRevisionId:'00000000-0000-4000-8000-000000000101',
    planSha256:'a'.repeat(64),
    referenceSetSha256:'b'.repeat(64),
    planDocument:{schemaVersion:2,musicalPlan:{referenceUses:[],occurrences:[{id:'ending'}]}},
    ...(includeTitle?{compositionTitle:title}:{}),
    references:[],palette:{ready:true},units:[{occurrenceId:'ending',events:[],motifs:[]}],attempts:[],failure:null
  };
  return {
    id:'00000000-0000-4000-8000-000000000102',
    songId:'00000000-0000-4000-8000-000000000103',
    reviewId:'00000000-0000-4000-8000-000000000104',
    leaseToken:'00000000-0000-4000-8000-000000000105',
    state
  };
}

async function runToProposal(run,assembledTitle){
  const observed={assemblyArgs:null,beginCount:0,saveArgs:null,checkpoints:[]};
  const repo={checkpointCompositionRun:async args=>{observed.checkpoints.push({status:args.status,state:structuredClone(args.state)});return true;}};
  const result=await executeCompositionRun(run,{
    repo,
    validateUnit:()=>{},
    assemble:args=>{observed.assemblyArgs=args;return{title:assembledTitle,events:[]};},
    begin:async()=>{observed.beginCount++;return{thread:{id:'thread'},message:{id:'message'}};},
    save:async args=>{observed.saveArgs=args;return{proposal:{id:'proposal'},compositionRunCompleted:true};},
    invoke:async()=>{throw new Error('The complete retained fixture should not call a provider.');}
  });
  return{result,observed};
}

test('new composition assembly uses the exact Song title snapshot and publishes it unchanged',async()=>{
  const {result,observed}=await runToProposal(runWithTitle(),title);
  assert.equal(observed.assemblyArgs.title,title);
  assert.equal(result.composition.title,title);
  assert.equal(observed.saveArgs.compiled.operations[0].composition.title,title);
  assert.equal(observed.saveArgs.compiled.afterDocument.composition.title,title);
  assert.equal(observed.beginCount,1);
});

test('a title mismatch in the assembled result blocks proposal publication',async()=>{
  const {result,observed}=await runToProposal(runWithTitle(), 'Different title');
  assert.equal(observed.assemblyArgs.title,title);
  assert.equal(result.failure.code,'composition_title_mismatch');
  assert.equal(observed.beginCount,0);
  assert.equal(observed.saveArgs,null);
  assert.equal(observed.checkpoints.at(-1).status,'review_required');
});

test('legacy runs without a title snapshot retain the assembler fallback',async()=>{
  const run=runWithTitle({includeTitle:false});
  const {result,observed}=await runToProposal(run,'Untitled composition');
  assert.equal(Object.hasOwn(observed.assemblyArgs,'title'),false);
  assert.equal(result.composition.title,'Untitled composition');
  assert.ok(observed.saveArgs,'legacy run remains eligible for proposal publication');
});

function scoreRun({includeTitle=true}={}){
  const beat=(n,d=1)=>({n,d}),id='00000000-0000-4000-8000-000000000201';
  const planDocument={schemaVersion:2,musicalPlan:{
    style:'unpitched acoustic percussion',brief:'A written eight-beat signal.',durationSeconds:4,
    parts:[{id:'drums',name:'Drums',role:'Signal',kind:'percussion',required:true}],
    occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['drums'],recurringIdeaIds:[],harmonicIntent:'',transitionIntent:''}],
    tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
    motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],openChoices:[],ending:{occurrenceId:'ending',intent:'Stop cleanly.'}
  }};
  const planRevisionId='00000000-0000-4000-8000-000000000202',planSha256=sha256Hex(stableJson(planDocument)),voiceId='ending:kit';
  const raw={schemaVersion:1,runId:id,planRevisionId,planSha256,occurrenceId:'ending',
    voices:[{id:voiceId,partId:'drums',name:'Kit',kind:'percussion'}],
    events:Array.from({length:8},(_,index)=>({id:index===0?'ending:entry':`ending:hit${index}`,partId:'drums',voiceId,kind:'percussion',hitName:'kick',startBeat:beat(index),durationBeats:beat(1)})),
    harmony:[],motifs:[],grooveMap:[],ending:{intent:'Stop cleanly.',eventIds:['ending:hit7']}
  };
  const unit=validateCompositionUnitV3(raw,{planDocument,planRevisionId,planSha256,runId:id,occurrenceId:'ending'});
  const reviewId='00000000-0000-4000-8000-000000000203',referenceSetSha256=sha256Hex(stableJson([]));
  const composition=assembleCompositionV3({planDocument,planRevisionId,planSha256,runId:id,planReviewId:reviewId,referenceSetSha256,units:[unit],...(includeTitle?{title}:{})});
  const state={planDocument,baseRevisionId:planRevisionId,planSha256,referenceSetSha256,units:[unit],composition,compositionSha256:sha256Hex(stableJson(composition)),attempts:[],...(includeTitle?{compositionTitle:title}:{})};
  return{run:{id,reviewId,state}};
}

test('whole-score reassembly uses the title snapshot and keeps untitled legacy runs valid',async()=>{
  const named=scoreRun();
  assert.equal(named.run.state.composition.title,title);
  const namedContext=await loadCompositionScorePromptContext(named);
  assert.equal(namedContext.proof.compositionSha256,named.run.state.compositionSha256);

  const legacy=scoreRun({includeTitle:false});
  assert.equal(Object.hasOwn(legacy.run.state,'compositionTitle'),false);
  assert.equal(legacy.run.state.composition.title,'Untitled composition');
  const legacyContext=await loadCompositionScorePromptContext(legacy);
  assert.equal(legacyContext.proof.compositionSha256,legacy.run.state.compositionSha256);
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});
