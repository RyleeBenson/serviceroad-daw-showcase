import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {retryUnknownCompositionSection} from '../src/lib/phase-a-api.ts';
const component=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
test('unknown-response retry has its own clear acknowledgement and dirty-Plan guard',()=>{
  compile(component,{filename:'ReviewedPlan.svelte',generate:false});
  assert.match(component,/I understand the previous request may have completed unseen and want to retry this section once\./);
  assert.match(component,/latest\.state\.unknownStreamRecovery\?'Retry this section once'/);
  assert.match(component,/actionBusy\|\|pendingSectionCorrection\|\|!recoveryAcknowledged\|\|!review\?\.review\|\|planDirty/);
  assert.match(component,/if\(latest\.state\.unknownStreamRecovery&&review\)await retryUnknownCompositionSection/);
});
test('unknown-response request pins exact saved response, state and current approval',async()=>{
  const prior=globalThis.fetch;let observed;
  globalThis.fetch=async(url,options)=>{observed={url,options};return {ok:true,json:async()=>({run:{id:'run'}})};};
  try{
    await retryUnknownCompositionSection('song',{id:'run',stateSha256:'a'.repeat(64),state:{unknownStreamRecovery:{attemptId:'attempt'}}},{baseRevisionId:'revision',review:{id:'review'}},true);
    assert.equal(observed.url,'/control/v1/songs/song/composition-runs/run/retry-unknown-section');
    const body=JSON.parse(observed.options.body);
    assert.equal(body.attemptId,'attempt');assert.equal(body.expectedStateSha256,'a'.repeat(64));assert.equal(body.baseRevisionId,'revision');assert.equal(body.reviewId,'review');assert.equal(body.acknowledgeUnknownOutcome,true);
    assert.equal(Object.hasOwn(body,'manualRecoveryOnly'),false);assert.equal(Object.hasOwn(body,'interruptionAttemptId'),false);assert.match(body.reason,/completed unseen/);
  }finally{globalThis.fetch=prior;}
});
