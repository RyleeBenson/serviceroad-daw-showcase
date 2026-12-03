import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {readUnitCorrection} from '../src/lib/phase-a-api.ts';

const component=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const attempt='168e32eb-f<container-env>';
test('failed section recovery exposes retained responses while pending decisions keep their own source',()=>{
  compile(component,{filename:'ReviewedPlan.svelte',generate:false});
  assert.match(component,/Saved composer response/);
  assert.match(component,/!pendingSectionCorrection&&failedSectionResponses.length>1/);
  assert.match(component,/pendingSectionCorrection\?undefined:correctionAttemptId\|\|undefined/);
  assert.match(component,/readUnitCorrection\(expectedSong,expectedRun,target,attemptId\)/);
});
test('native recovery request pins the selected saved response in a read-only query',async()=>{
  const prior=globalThis.fetch;let observed;
  globalThis.fetch=async(url,options)=>{observed={url,options};return {ok:true,json:async()=>({candidate:{source:{attemptId:attempt.toUpperCase()}},proposal:null})};};
  try{await readUnitCorrection('song','run',undefined,attempt);assert.equal(observed.url,`/control/v1/songs/song/composition-runs/run/correction?attemptId=${attempt}`);assert.deepEqual(observed.options,{});}finally{globalThis.fetch=prior;}
});
test('native recovery refuses an older API that ignores the selected response',async()=>{
  const prior=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>({candidate:{source:{attemptId:'0acd1702-de18-452b-b0f2-04bb719abd87'}},proposal:null})});
  try{await assert.rejects(readUnitCorrection('song','run',undefined,attempt),/composer response changed/);}finally{globalThis.fetch=prior;}
});
