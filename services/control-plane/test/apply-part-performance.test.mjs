import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPartPerformance} from '../src/apply-part-performance.mjs';
import {songPerformanceSource,partPerformanceCacheKey} from '../src/song-performance-source.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';
import {stableUuid,stableJson} from '../src/domain.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
const id=name=>stableUuid('apply-performer:'+name),songId=id('song');
function fixture(){
 const composition=assembleCompositionV3(rationalFixture());
 const bindings=['guitar','drums'].map(partId=>({partId,profileId:partId,profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3',parameters:{}}));
 let plan={currentRevision:{id:id('revision-0'),document:{...blankSongPlan(),schemaVersion:2,composition,performance:{schemaVersion:1,sampleRateHz:48000,partBindings:bindings}}}},saves=0;
 const recordings=new Map();
 function record(partId,name){
  const source=songPerformanceSource({songId,revision:plan.currentRevision}),part=source.parts.find(p=>p.partId===partId);
  const item={id:id(name),partId,audioAssetId:id('audio-'+name),sampleRateHz:48000,sampleCount:source.root.songEndFrame,sha256:'c'.repeat(64),manifest:{drySourceKey:partPerformanceCacheKey(part,part.binding)}};recordings.set(item.id,item);return item;
 }
 const repository={getSong:async()=>({id:songId}),getSongPlan:async()=>plan,getCompletedPartPerformance:async(song,performanceId)=>song===songId?recordings.get(performanceId):null,
 appendSongPlanRevision:async input=>{assert.equal(input.baseRevisionId,plan.currentRevision.id);plan={...plan,undoTarget:structuredClone(plan.currentRevision),currentRevision:{id:id('revision-'+(++saves)),document:input.document}};return plan;}};
 const apply=(item,mode='add_track',clipId,revisionId=plan.currentRevision.id)=>applyPartPerformance({songId,performanceId:item.id,input:{revisionId,mode,...(clipId?{clipId}:{})},repository});
 return {record,apply,repository,get plan(){return plan;},get saves(){return saves;}};
}
test('recorded parts enter the existing arrangement, preserve each other, and recover duplicate Apply',async()=>{
 const f=fixture(),guitar=f.record('guitar','guitar-v1'),drums=f.record('drums','drums-v1'),first=f.plan.currentRevision.id;
 await f.apply(guitar);const preserved=structuredClone(f.plan.currentRevision.document.arrangement.clips[0]);
 await f.apply(drums);const arrangement=f.plan.currentRevision.document.arrangement;
 assert.equal(arrangement.clips.length,2);assert.deepEqual(arrangement.clips[0],preserved);assert.equal(arrangement.grid.tempoMap.length,2);
 const recovered=await f.apply(guitar,'add_track',undefined,first);assert.equal(recovered.reused,true);assert.equal(f.saves,2);
});
test('scoped replacement preserves the other recording and target mix settings',async()=>{
 const f=fixture();await f.apply(f.record('guitar','guitar-v1'));await f.apply(f.record('drums','drums-v1'));
 const arrangement=f.plan.currentRevision.document.arrangement,guitarClip=arrangement.clips[0];guitarClip.gainDb=-3;guitarClip.pan=-0.2;
 const drums=stableJson(arrangement.clips[1]);
 f.plan.currentRevision.document.composition.events.find(e=>e.partId==='guitar'&&e.kind==='note').midi++;
 const revised=f.record('guitar','guitar-v2');await f.apply(revised,'replace_clip',guitarClip.id);
 assert.equal(stableJson(f.plan.currentRevision.document.arrangement.clips[1]),drums);
 const updated=f.plan.currentRevision.document.arrangement.clips[0];assert.equal(updated.gainDb,-3);assert.equal(updated.pan,-0.2);assert.equal(updated.source.performanceJobId,revised.id);
});
test('trimmed or locked audio is not silently replaced',async()=>{
 for(const kind of ['trim','lock']){
  const f=fixture();await f.apply(f.record('guitar','v1'));const clip=f.plan.currentRevision.document.arrangement.clips[0];
  if(kind==='trim')clip.source.startSample=1;else clip.locks=['source'];
  const next=f.record('guitar','v2');const before=stableJson(f.plan);
  await assert.rejects(f.apply(next,'replace_clip',clip.id),e=>['audio_authoritative_clip','arrangement_lock_violation'].includes(e.code));assert.equal(stableJson(f.plan),before);
 }
});
test('stale score recordings are refused without erasing source history',async()=>{
 const f=fixture(),old=f.record('guitar','old');f.plan.currentRevision.document.composition.events.find(e=>e.partId==='guitar'&&e.kind==='note').midi++;
 await assert.rejects(f.apply(old),e=>e.code==='performance_source_changed');assert.equal(f.saves,0);assert.ok(await f.repository.getCompletedPartPerformance(songId,old.id));
});
