import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {canRecoverSavedCompositionResponse,recoverSavedCompositionResponse} from '../src/lib/phase-a-api.ts';
const component=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
function fixture(){
 const review={baseRevisionId:'revision',contentHash:'b'.repeat(64),referenceSetSha256:'c'.repeat(64),review:{id:'review',planRevisionId:'revision',planSha256:'b'.repeat(64),referenceSetSha256:'c'.repeat(64)}};
 const run={id:'run',reviewId:'review',status:'review_required',stateSha256:'a'.repeat(64),state:{baseRevisionId:review.baseRevisionId,planSha256:review.contentHash,referenceSetSha256:review.referenceSetSha256,units:[{occurrenceId:'opening'}],planDocument:{musicalPlan:{occurrences:[{id:'opening'},{id:'ending'}]}},savedResponseRecovery:{attemptId:'attempt',stage:'occurrence:ending',occurrenceId:'ending'}}};
 return {run,review};
}
test('saved recovery compiles, precedes retry/resume and uses busy, stale-review, correction and dirty-plan guards',()=>{
 compile(component,{filename:'ReviewedPlan.svelte',generate:false});
 assert(component.indexOf('{:else if latest.state.savedResponseRecovery}')<component.indexOf("{:else if !citationRecoveryRun&&(latest.status==='review_required'||latest.status==='cancelled'||interrupted)}"));
 assert.match(component,/actionBusy\|\|pendingSectionCorrection\|\|planDirty\|\|review\?\.baseRevisionId!==plan.currentRevision.id\|\|!canRecoverSavedCompositionResponse/);
 assert.match(component,/act\('Recovering saved response'/);assert.match(component,/async function act[^\n]+if\(externalBusy\|\|citationRepairWorking\|\|busy\|\|initialPlanPending\)return/);
 assert.match(component,/Recovery accepted\. Checking saved progress to confirm the section was recovered\./);
});
test('saved response request sends only the exact state and approval pins, with no retry acknowledgement',async()=>{
 const {run,review}=fixture();const prior=globalThis.fetch;let observed;
 globalThis.fetch=async(url,options)=>{observed={url,options};return{ok:true,json:async()=>({run})};};
 try{
  assert(canRecoverSavedCompositionResponse(run,review));await recoverSavedCompositionResponse('song',run,review);
  assert.equal(observed.url,'/control/v1/songs/song/composition-runs/run/recover-saved-section-response');
  assert.deepEqual(JSON.parse(observed.options.body),{attemptId:'attempt',expectedStateSha256:'a'.repeat(64),baseRevisionId:'revision',reviewId:'review'});
 }finally{globalThis.fetch=prior;}
});
test('missing or stale state, review, source pins, target and pending corrections never fetch',async()=>{
 const mutations=[f=>delete f.run.stateSha256,f=>f.run.stateSha256='bad',f=>f.review.review=null,f=>{delete f.review.contentHash;delete f.review.review.planSha256;delete f.run.state.planSha256;},f=>{delete f.review.referenceSetSha256;delete f.review.review.referenceSetSha256;delete f.run.state.referenceSetSha256;},f=>f.run.reviewId='old',f=>f.review.baseRevisionId='new',f=>f.review.review.planRevisionId='old',f=>f.run.state.planSha256='old',f=>f.run.state.referenceSetSha256='old',f=>f.run.state.savedResponseRecovery=null,f=>f.run.state.savedResponseRecovery.attemptId='',f=>f.run.state.savedResponseRecovery.occurrenceId='outro',f=>f.run.state.unitRecoveryDecisions=[{status:'pending'}],f=>f.run.status='running'];
 const prior=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Must not fetch');};
 try{for(const mutate of mutations){const f=fixture();mutate(f);assert.equal(canRecoverSavedCompositionResponse(f.run,f.review),false);await assert.rejects(recoverSavedCompositionResponse('song',f.run,f.review),/Refresh/);}assert.equal(calls,0);}finally{globalThis.fetch=prior;}
});
