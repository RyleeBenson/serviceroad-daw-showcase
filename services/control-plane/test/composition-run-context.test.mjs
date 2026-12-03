import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {appendCompositionEvidence,recoverCompositionEvidence,readCompletedCompositionEvidence} from '../src/composition-evidence-store.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {expandCompositionPatterns} from '../src/composition-patterns.mjs';
import {validateCompositionUnitV3,assembleCompositionV3} from '../src/composition-v3.mjs';
import {loadCompositionUnitPromptContext,loadCompositionScorePromptContext} from '../src/composition-run-context.mjs';
import {decodeCompositionEventTable} from '../src/composition-event-table.mjs';

const beat=(n,d=1)=>({n,d}),hash=value=>sha256Hex(stableJson(value));
function fixture({id='run-context',attemptId='retained-attempt'}={}){
  const planDocument={schemaVersion:2,musicalPlan:{
    style:'unpitched acoustic percussion',brief:'A written eight-beat signal.',
    parts:[{id:'drums',name:'Drums',role:'Signal',kind:'percussion',required:true}],
    occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['drums'],recurringIdeaIds:[],harmonicIntent:'',transitionIntent:''}],
    tempoMap:[{atBeat:beat(0),bpm:116}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
    motifs:[],lyrics:[],ending:{occurrenceId:'ending',intent:'Stop cleanly.'},openChoices:[]
  }};
  const baseRevisionId='revision-context',planSha256=hash(planDocument),voiceId='ending:kit';
  const event={partId:'drums',voiceId,kind:'percussion',hitName:'kick',durationBeats:beat(1)};
  const raw={schemaVersion:1,runId:id,planRevisionId:baseRevisionId,planSha256,occurrenceId:'ending',
    voices:[{id:voiceId,partId:'drums',name:'Kit',kind:'percussion'}],
    events:[{...event,id:'ending:entry',startBeat:beat(0)}],
    patterns:[{id:'ending:loop',repeatEveryBeats:beat(1),repetitions:7,events:[{...event,id:'hit',startBeat:beat(1)}]}],
    harmony:[],motifs:[],grooveMap:[],ending:{intent:'Stop cleanly.',eventIds:['ending:loop:r6:hit']}
  };
  const context={planDocument,planRevisionId:baseRevisionId,planSha256,runId:id,occurrenceId:'ending'};
  const unit=validateCompositionUnitV3(expandCompositionPatterns(raw),context),reviewId='review-context',referenceSetSha256=hash([]);
  const composition=assembleCompositionV3({...context,planReviewId:reviewId,referenceSetSha256,units:[unit]});
  const run={id,reviewId,state:{planDocument,baseRevisionId,planSha256,referenceSetSha256,units:[unit],composition,compositionSha256:hash(composition),attempts:[
    {id:attemptId,stage:'occurrence:ending',status:'completed',validationFailed:true,revalidatedRetainedOutput:true,outputSha256:hash(raw)}
  ]}};
  return {run,unit,raw,evidenceStore:{recover:async()=>({output:structuredClone(raw),evidence:{status:'completed'}})}};
}

test('verified completion receipts provide exact patterned context even after a retained validation tombstone',async()=>{
  const input=fixture(),before=structuredClone(input.run);
  const result=await loadCompositionUnitPromptContext(input);
  assert.equal(result.proof.encoding,'provider_patterns');
  assert.equal(result.proof.attemptId,'retained-attempt');
  assert.equal(result.proof.rawCanonicalSha256,hash(input.unit));
  assert.deepEqual(input.run,before);
});

test('missing, corrupt or output-hash-mismatched receipts retain the complete expanded music',async()=>{
  for(const recover of [async()=>null,async()=>{throw Object.assign(new Error('corrupt'),{code:'receipt_corrupt'});},async()=>({output:{...fixture().raw,events:[]}})]){
    const input=fixture(),result=await loadCompositionUnitPromptContext({...input,evidenceStore:{recover}});
    assert.equal(result.proof.encoding,'retained_expanded');
    assert.deepEqual(result.unit,input.unit);
  }
});

test('whole-score encoding reassembles the exact saved hash and retains every source event',async()=>{
  const input=fixture(),result=await loadCompositionScorePromptContext(input);
  assert.equal(result.proof.compositionSha256,input.run.state.compositionSha256);
  assert(result.proof.savedBytes>0);
  const source=result.unitSources[0];
  const expanded=expandCompositionPatterns({occurrenceId:source.occurrenceId,events:source.events,patterns:source.patterns});
  assert.equal(expanded.events.length,input.run.state.composition.events.length);
  assert.deepEqual(source.globalStartBeat,beat(0));
  input.run.state.composition.events[0].hitName='changed';
  input.run.state.compositionSha256=hash(input.run.state.composition);
  await assert.rejects(loadCompositionScorePromptContext(input),/exact saved composition/);
});

test('legacy runs without retained source units keep the full score review path',async()=>{
  assert.equal(await loadCompositionScorePromptContext({run:{state:{}}}),null);
});

test('large complete scores choose an exact global event table when it is smaller than retained units',async()=>{
  const input=fixture(),raw=structuredClone(input.raw),state=input.run.state;
  raw.events[0].durationBeats=beat(1,8);
  raw.patterns[0].repeatEveryBeats=beat(1,8);raw.patterns[0].repetitions=63;
  raw.patterns[0].events[0].startBeat=beat(1,8);raw.patterns[0].events[0].durationBeats=beat(1,8);
  raw.ending.eventIds=['ending:loop:r62:hit'];
  const context={planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:input.run.id,occurrenceId:'ending'};
  state.units=[validateCompositionUnitV3(expandCompositionPatterns(raw),context)];
  state.composition=assembleCompositionV3({...context,planReviewId:input.run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units});
  state.compositionSha256=hash(state.composition);
  const result=await loadCompositionScorePromptContext({run:input.run,evidenceStore:{recover:async()=>null}});
  assert.equal(result.proof.encoding,'exact_event_table_v1');
  assert.equal(result.proof.compositionSha256,state.compositionSha256);
  assert.deepEqual(decodeCompositionEventTable(result.eventTable),state.composition.events);
});

test('real tombstoned receipts are readable only for explicitly revalidated accepted-unit packing',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'phase-a-accepted-context-'));
  t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const input=fixture({id:'00000000-0000-4000-8000-000000000011',attemptId:'00000000-0000-4000-8000-000000000012'});
  const identity={runId:input.run.id,attemptId:input.run.state.attempts[0].id,rootDirectory};
  await appendCompositionEvidence({...identity,eventType:'completed',payload:{output:input.raw,evidence:{status:'completed'}}});
  await appendCompositionEvidence({...identity,eventType:'validation_failed',payload:{message:'Historical validator rejected an equivalent fraction.'}});
  assert.equal(await recoverCompositionEvidence(identity),null,'ordinary failed-candidate recovery keeps the tombstone veto');
  const evidenceStore={recover:args=>recoverCompositionEvidence({...args,rootDirectory}),readCompleted:args=>readCompletedCompositionEvidence({...args,rootDirectory})};
  const packed=await loadCompositionUnitPromptContext({...input,evidenceStore});
  assert.equal(packed.proof.encoding,'provider_patterns');
  input.run.state.attempts[0].revalidatedRetainedOutput=false;
  const guarded=await loadCompositionUnitPromptContext({...input,evidenceStore});
  assert.equal(guarded.proof.encoding,'retained_expanded');
  assert.deepEqual(guarded.unit,input.unit);
  input.run.state.attempts[0].revalidatedRetainedOutput=true;
  delete input.run.state.attempts[0].outputSha256;
  const unbound=await loadCompositionUnitPromptContext({...input,evidenceStore});
  assert.equal(unbound.proof.encoding,'retained_expanded','a historical audit receipt also needs the saved output hash');
});
