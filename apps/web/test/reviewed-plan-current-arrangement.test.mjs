import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {reviewSavedArrangement} from '../src/lib/phase-a-api.ts';

const component=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
test('saved arrangement review is capability-gated and requires a complete unedited reviewed source',()=>{
  compile(component,{filename:'ReviewedPlan.svelte',generate:false});
  assert.match(component,/reviewSavedArrangementAvailable=c\.capabilities\?\.reviewSavedArrangement===true/);
  assert.match(component,/canReviewSavedArrangement=.*latest\.state\.units\.length===latest\.state\.planDocument\.musicalPlan\.occurrences\.length/);
  assert.match(component,/!pendingSectionCorrection&&!keptSectionCorrections\.length/);
  assert.match(component,/!latest\?\.state\.reviewCurrentSelected&&!latest\?\.state\.reviewCurrentMode/);
  assert.match(component,/Review this saved arrangement/);
  assert.match(component,/actionBusy\|\|!recoveryAcknowledged\|\|!review\?\.review\|\|planDirty/);
});
test('native saved arrangement review binds current approval and state without authorizing repairs',async()=>{
  const prior=globalThis.fetch;let observed;
  globalThis.fetch=async(url,options)=>{observed={url,options};return {ok:true,json:async()=>({run:{id:'run'}})};};
  try{
    await reviewSavedArrangement('song',{id:'run',stateSha256:'a'.repeat(64)},{baseRevisionId:'revision',review:{id:'review'}});
    assert.equal(observed.url,'/control/v1/songs/song/composition-runs/run/review');
    assert.equal(observed.options.method,'POST');
    const body=JSON.parse(observed.options.body);
    assert.equal(body.baseRevisionId,'revision');assert.equal(body.reviewId,'review');assert.equal(body.expectedStateSha256,'a'.repeat(64));
    assert.equal(typeof body.reason,'string');assert.equal(Object.hasOwn(body,'acknowledgeUnknownOutcome'),false);assert.equal(Object.hasOwn(body,'manualRecoveryOnly'),false);
  }finally{globalThis.fetch=prior;}
});
