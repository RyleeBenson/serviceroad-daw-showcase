import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {continueHeldCompositionDraft} from '../src/lib/phase-a-api.ts';

const component=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const eligibility=component.match(/\$: heldDraftSources=runs\.filter\(run=>\{([\s\S]*?)\n  \}\);/);
assert.ok(eligibility,'test must exercise the actual component eligibility expression');
const eligible=new Function('runs',`return runs.filter(run=>{${eligibility[1]}});`);
const clone=value=>structuredClone(value);
function source(){
  const occurrences=Array.from({length:6},(_,index)=>({id:`section-${index}`}));
  return {id:'source-run',status:'review_required',proposalId:null,stateSha256:'a'.repeat(64),state:{requiresPlanConformance:true,
    compositionSha256:'b'.repeat(64),planSha256:'c'.repeat(64),planDocument:{musicalPlan:{occurrences}},
    units:occurrences.map(item=>({occurrenceId:item.id})),planConformance:{status:'review_required',compositionSha256:'b'.repeat(64),planSha256:'c'.repeat(64)},
    unitRecoveryDecisions:[],unitRecoveryAttachments:[]}};
}

test('held-source UI requires the exact complete ordered negative-review snapshot',()=>{
  compile(component,{filename:'ReviewedPlan.svelte',generate:false});
  assert.equal(eligible([source()]).length,1);
  for(const mutate of [
    run=>{run.status='completed';},run=>{run.state.requiresPlanConformance=false;},run=>{run.stateSha256='invalid';},
    run=>{run.state.units.pop();},run=>{run.state.units.reverse();},run=>{run.state.compositionSha256=null;},
    run=>{run.state.planConformance=null;},run=>{run.state.planConformance.status='pass';},
    run=>{run.state.planConformance.planSha256='d'.repeat(64);},run=>{run.state.planConformance.compositionSha256='d'.repeat(64);},
    run=>{run.state.unitRecoveryDecisions=[{id:'correction',status:'pending'}];},
    run=>{run.state.unitRecoveryDecisions=[{id:'correction',status:'kept'}];}
  ]){const run=source();mutate(run);assert.equal(eligible([run]).length,0);}
  const attached=source();attached.state.unitRecoveryDecisions=[{id:'correction',status:'kept'}];
  attached.state.unitRecoveryAttachments=[{decisionId:'correction'}];assert.equal(eligible([attached]).length,1);
  assert.match(component,/continuationAvailable&&heldDraftSources\.length/);
  assert.match(component,/Start from a complete held draft/);
  assert.match(component,/<option value=\{source\.id\}>\{source\.state\.planDocument\.musicalPlan\.style\} · \{source\.state\.units\.length\} sections/);
  assert.match(component,/disabled=\{composerPaused\|\|!loaded\|\|actionBusy\|\|active\|\|!!pending\|\|planDirty\|\|!review\?\.review\|\|!heldDraftSourceId\}/);
});

test('held-source UI submits current approval with the distinct source run and both exact hashes',async()=>{
  const prior=globalThis.fetch;let captured;
  globalThis.fetch=async(url,options)=>{captured={url,options};return{ok:true,json:async()=>({run:{id:'new-run'}})};};
  try{
    await continueHeldCompositionDraft('song',{baseRevisionId:'new-plan',review:{id:'new-approval'}},source(),'new-idempotency');
    assert.equal(captured.url,'/control/v1/songs/song/composition-runs');assert.equal(captured.options.method,'POST');
    assert.deepEqual(JSON.parse(captured.options.body),{baseRevisionId:'new-plan',reviewId:'new-approval',sourceMode:'held_complete_draft',
      sourceRunId:'source-run',sourceCompositionSha256:'b'.repeat(64),sourceStateSha256:'a'.repeat(64),idempotencyKey:'new-idempotency'});
  }finally{globalThis.fetch=prior;}
});
