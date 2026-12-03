import test from 'node:test';
import assert from 'node:assert/strict';
import { reinterpretationFixture } from './source-derived-stage-fixture.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { readFileSync } from 'node:fs';
import { stableJson, sha256Hex } from '../src/domain.mjs';
const legacy=JSON.parse(readFileSync(new URL('./fixtures/source-derived-v4-retained.json',import.meta.url),'utf8'));

test('fresh source-derived pipeline specializes stages and preserves full source and previous-unit continuity',async()=>{
 const f=reinterpretationFixture(),original=stableJson(f.revision.document);
 const result=await prepareAudioPlanReinterpretationMaterial(f);
 assert.equal(stableJson(f.revision.document),original);
 const additive=structuredClone(result.material.document);delete additive.compositionDraftMaterial;
 assert.equal(stableJson(additive),original);
 const attempts=[...f.attempts.values()];
 const planning=attempts.find(a=>a.request.input.writeOriginalLyrics!==undefined);
 assert.equal(planning.request.input.sourceDerivedStageContractVersion,2);
 assert.equal(planning.request.outputBudgetProfile,'audio-plan-authoring-v2');
 const palette=attempts.find(a=>a.request.input.musicalPlanningContext?.stage==='shared_palette');
 assert.equal(palette.request.outputBudgetProfile,'audio-plan-authoring-v2');
 assert.doesNotMatch(palette.request.instructions,/bind them through the returned draftLyrics\/new_lyrics contract/);
 const units=attempts.filter(a=>a.request.input.musicalPlanningContext?.stage==='occurrence_authoring');
 assert.equal(units.length,2);
 assert.equal(units[0].request.outputBudgetProfile,'audio-plan-unit-v3');
 assert.equal(units[1].request.input.previousUnit.occurrenceId,units[0].completion.value.occurrenceId);
 for(const a of [palette,...units]){
  assert.deepEqual(a.request.input.references,planning.request.input.references);
  assert.deepEqual(a.request.input.musicalContext,planning.request.input.musicalContext);
  assert.doesNotMatch(a.request.instructions,/bind them through the returned draftLyrics\/new_lyrics contract/);
 }
});
test('retained historical source-derived requests replay byte-identically under new code with no new authoring',async()=>{
 const f=reinterpretationFixture(),attempts=new Map(structuredClone(legacy.attempts));let reused=0;
 const replay=await prepareAudioPlanReinterpretationMaterial({...f,
  retainedStageRequest:stage=>attempts.get(stage)?.request??null,
  runStage:async({stage,request})=>{
   const saved=attempts.get(stage);assert.ok(saved,'No additional stage may be dispatched');
   assert.equal(stableJson(request),stableJson(saved.request),'Historical wire must remain byte-equivalent');
   reused++;return structuredClone(saved);
  }
 });
 assert.equal(reused,4);assert.equal(f.calls,0);
 assert.equal(sha256Hex(stableJson(replay)),legacy.resultSha256);
 assert.equal(sha256Hex(stableJson(f.revision.document)),legacy.sourceDocumentSha256);
 assert.deepEqual([...attempts],legacy.attempts);
 for(const a of attempts.values())assert.equal(a.request.outputBudgetProfile,'audio-plan-authoring-v2');
});
