import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {stableUuid,sha256Hex} from '../src/domain.mjs';
// Isolate only the handler's default service adapters. Every exercised adapter
// is explicitly injected below; this suite does not qualify SQL or map algebra.
const forbidden='(){throw new Error("Uninjected source timing service adapter")}';
const adapters={
 './song-plan-repository.mjs':['getSongPlan'],
 './phase-a-repository.mjs':['listMusicReferences','replaceMusicReferenceAndRebindPlan'],
 './audio-transcription-attempts.mjs':['createAudioTranscriptionAttempts'],
 './audio-repository.mjs':['getSongAudioRegionSource'],
 './source-timing-map.mjs':['buildSourceTimingMap'],
 './performance-catalog.mjs':['loadPerformanceCatalog','publicPerformanceCatalog']
};
const hooks=registerHooks({resolve(specifier,context,next){if(context.parentURL?.endsWith('/source-timing-api.mjs')&&adapters[specifier])return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(adapters[specifier].map(name=>`export function ${name}${forbidden}`).join(';'))};return next(specifier,context);}});
let dispatch;try{({dispatchSourceTimingAction:dispatch}=await import('../src/source-timing-api.mjs'));}finally{hooks.deregister();}
const id=stableUuid,sha=sha256Hex;
function fixture(){
 const ids={song:id('song'),request:id('request'),revision:id('revision'),reference:id('reference'),asset:id('asset'),choice:id('choice')};
 const reference={id:ids.reference,contentHash:sha('ref'),sourceAsset:{assetId:ids.asset,sha256:sha('audio')},selection:{sampleRateHz:48000,endSample:96000},provenance:{transcriptionRequestId:ids.request}};
 const plan={currentRevision:{id:ids.revision}};const calls={reads:[],saves:[]};
 const mapped={status:'mapped',mapSha256:sha('map'),map:{requestedTempoBpm:90,alternatives:['source','half','double'].map(mode=>({mode,nominalNotationBpm:90,nativeConditioningReady:false}))}};
 const refs=[reference];const deps={getSongPlan:async()=>plan,listMusicReferences:async()=>refs,getSongAudioRegionSource:async()=>({asset:{sha256:sha('audio')},decodeSampleRateHz:48000,sampleCount:96000}),attempts:{read:async input=>{calls.reads.push(input);return {state:'completed'};}},buildSourceTimingMap:()=>mapped,loadPerformanceCatalog:async()=>({enabled:false,reason:'fixture',profiles:[]}),publicPerformanceCatalog:x=>x,replaceMusicReferenceAndRebindPlan:async input=>{calls.saves.push(input);const saved={...input.snapshot,id:id('new'),contentHash:sha('new')};refs.push(saved);return {reference:saved,plan};}};
 const query={baseRevisionId:ids.revision,referenceId:ids.reference,contentHash:reference.contentHash};
 const choice={...query,mapSha256:mapped.mapSha256,mode:'source',timingBasis:'follow_source',choiceId:ids.choice,explicitChoice:true};
 const run=(action='timing-map',input=query)=>dispatch({method:action==='timing-map'?'GET':'POST',action,songId:ids.song,requestId:ids.request,query:input,body:input},deps);
 return {ids,reference,plan,calls,mapped,refs,deps,query,choice,run};
}
test('inspection reads retained attempt without observation and never saves',async()=>{const f=fixture();assert.equal((await f.run()).status,200);assert.deepEqual(f.calls.reads,[{songId:f.ids.song,requestId:f.ids.request,observeExecution:false}]);assert.equal(f.calls.saves.length,0);f.deps.loadPerformanceCatalog=async()=>{throw Error('configuration');};assert.equal((await f.run()).body.deterministicPerformer.enabled,false);});
test('explicit choice saves immutable evidence once and exact retry reuses after revision moves',async()=>{const f=fixture();const before=structuredClone(f.reference);const first=await f.run('timing-choice',f.choice);assert.equal(first.status,201);const saved=f.calls.saves[0];assert.equal(saved.expectedReferenceContentHash,f.reference.contentHash);assert.equal(saved.snapshot.sourceTimingInterpretation.sourceAudioModified,false);assert.equal(saved.snapshot.sourceTimingInterpretation.newPerformanceStarted,false);assert.deepEqual(f.reference,before);f.plan.currentRevision.id=id('later');const retry=await f.run('timing-choice',f.choice);assert.equal(retry.body.reused,true);assert.equal(f.calls.saves.length,1);assert.equal(f.calls.reads.length,1);await assert.rejects(f.run('timing-choice',{...f.choice,mode:'double'}),{code:'source_timing_choice_conflict'});});
test('changed revision, reference, source and preview block save',async()=>{for(const [mutate,code] of [[f=>f.plan.currentRevision.id=id('later'),'stale_plan_revision'],[f=>f.reference.contentHash=sha('changed'),'source_timing_reference_changed'],[f=>f.deps.getSongAudioRegionSource=async()=>null,'source_timing_source_changed'],[f=>f.mapped.mapSha256=sha('changed'),'source_timing_map_changed']]){const f=fixture();mutate(f);await assert.rejects(f.run('timing-choice',f.choice),{code});assert.equal(f.calls.saves.length,0);}});
test('missing explicit consent and unknown fields reject before retained read or save',async()=>{for(const mutation of [{explicitChoice:false},{unexpected:true},{mode:'unknown'}]){const f=fixture();await assert.rejects(f.run('timing-choice',{...f.choice,...mutation}),e=>e.status===400);assert.equal(f.calls.reads.length,0);assert.equal(f.calls.saves.length,0);}});
test('concurrent revision failure at publication reports stale and never starts performance',async()=>{const f=fixture();f.deps.replaceMusicReferenceAndRebindPlan=async input=>{f.calls.saves.push(input);return {stale:true};};await assert.rejects(f.run('timing-choice',f.choice),{code:'stale_plan_revision'});assert.equal(f.calls.saves.length,1);assert.equal(f.calls.saves[0].snapshot.sourceTimingInterpretation.newPerformanceStarted,false);});
