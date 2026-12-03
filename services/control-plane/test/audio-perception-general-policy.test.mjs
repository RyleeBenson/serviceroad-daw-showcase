import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {audioPerceptionPilot,audioPerceptionSettings} from '../src/audio-perception-settings.mjs';
import {createNativeAudioPerceptionAttempts} from '../src/audio-perception-native.mjs';
import {validateGeneralAudioPerceptionPolicy,createGeneralAudioPerceptionBudget} from '../src/audio-perception-general-policy.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {audioPerceptionFixture} from './fixtures/audio-perception-fixtures.mjs';
import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
import {dispatchAudioPerceptionRoute} from '../src/audio-perception-api.mjs';

const id=name=>stableUuid(`general-listening:${name}`),hash=value=>sha256Hex(stableJson(value));
function policy(overrides={}){return {schemaVersion:1,id:'offline-general-v1',authorizationId:'offline-fixture-authorization',authorizationEvidenceSha256:'f'.repeat(64),expiresAt:'2099-01-01T00:00:00.000Z',maxWindowSeconds:2,maxWindowsPerAttempt:1,maximumRequests:2,ceilingNanoUsd:9878400000,priorSettledNanoUsd:0,reservationNanoUsd:4939200000,...overrides};}
function env(value=policy(),enabled=true){return {CONTROL_AUDIO_PERCEPTION_ENABLED:String(enabled),CONTROL_AUDIO_PERCEPTION_POLICY_MODE:'general_sources_v1',CONTROL_AUDIO_PERCEPTION_GENERAL_POLICY:JSON.stringify(value),CONTROL_AUDIO_PERCEPTION_ENDPOINT:audioPerceptionPilot.endpoint,CONTROL_AUDIO_PERCEPTION_DEPLOYMENT:audioPerceptionPilot.deployment,CONTROL_AUDIO_PERCEPTION_MODEL_VERSION:audioPerceptionPilot.modelVersion};}
async function setup(t,{value=policy(),fetchImpl}={}){
 const directory=await mkdtemp(join(tmpdir(),'general-perception-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const settings={...audioPerceptionSettings(env(value)),production:false},store=createCompositionEvidenceStore({rootDirectory:directory,namespace:'perception-provider-evidence',production:false,historicalReader:null});
 const fixture=audioPerceptionFixture('hum',{flat:true,songId:id('fresh-song')});let calls=0,tokens=0;
 const response=()=>({model:'gpt-audio-1.5',choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(fixture.providerOutput)}}],usage:{prompt_tokens:30,completion_tokens:50,total_tokens:80,prompt_tokens_details:{audio_tokens:10,text_tokens:20},completion_tokens_details:{audio_tokens:0,text_tokens:50}}});
 const credential={getToken:async()=>{tokens++;return {token:'fixture-token',expiresOnTimestamp:Date.now()+60000};}},verify=async()=>({model:'gpt-audio-1.5',modelVersion:audioPerceptionPilot.modelVersion});
 const transport=async(...args)=>{calls++;return fetchImpl?fetchImpl(...args):new Response(JSON.stringify(response()),{status:200});};
 const create=overrides=>createNativeAudioPerceptionAttempts({settings,store,credential,verify,fetchImpl:transport,...overrides});
 const args={snapshot:fixture.snapshot,bytes:fixture.bytes,sourceReferenceId:fixture.sourceReferenceId,attemptId:id(t.name),baseRevisionId:id('base'),beforeDispatch:async()=>{}};
 return {settings,store,fixture,args,create,get calls(){return calls;},get tokens(){return tokens;},budget:()=>createGeneralAudioPerceptionBudget({store,policy:settings.audioPerceptionGeneralPolicy})};
}

test('general listening stays disabled by default and requires explicit bounded server configuration',()=>{
 assert.equal(audioPerceptionSettings({}).audioPerceptionEnabled,false);
 assert.equal(audioPerceptionSettings(env(policy(),false)).audioPerceptionEnabled,false);
 for(const change of [{maximumRequests:3},{reservationNanoUsd:1},{maxWindowSeconds:121},{maxWindowsPerAttempt:2},{authorizationEvidenceSha256:null},{id:audioPerceptionPilot.id},{arbitraryProvider:'elsewhere'}])assert.throws(()=>validateGeneralAudioPerceptionPolicy({...policy(),...change},audioPerceptionPilot),/Invalid general/);
 assert.throws(()=>audioPerceptionSettings({...env(),CONTROL_AUDIO_PERCEPTION_ENDPOINT:'https://elsewhere.invalid'}),/exact reviewed/);
 assert.throws(()=>audioPerceptionSettings({...env(),CONTROL_AUDIO_PERCEPTION_GENERAL_POLICY:''}),/explicit bounded/);
});

test('unfamiliar hum uses existing native route without G06 identity or required tempo/key and retains analyzed coverage',async t=>{
 const f=await setup(t),attempts=f.create();assert.equal((await attempts.capability(f.fixture.snapshot)).canStart,true);
 const before=structuredClone(f.fixture.snapshot),result=await attempts.start(f.args);
 assert.equal(result.status,'completed');assert.equal(f.calls,1);assert.deepEqual(f.fixture.snapshot,before);
 assert.notEqual(result.identity.songId,audioPerceptionPilot.songId);assert.notEqual(result.identity.originalSha256,audioPerceptionPilot.sourceSha256);
 assert.equal(result.identity.analysisContract.perceptionQualified,false);
 assert.deepEqual(result.identity.analysisContract.coverage.originalUnanalyzedRanges,[{startFrame:0,endFrame:1600},{startFrame:14400,endFrame:16000}]);
 assert.equal(result.identity.analysisContract.coverage.windows[0].sourceStartFrame,1600);
 assert.equal(result.result.observationSet.qualification,'app_native_fixture_unqualified');
 assert.deepEqual(result.result.observationSet.observations[0].confidence,{value:null,calibrated:false});
 assert.equal((await f.budget().read()).slots.filter(slot=>slot.reservation).length,1);
});

test('changed role/reference wrapper reuses exact evidence without rewriting immutable observation identity',async t=>{
 const f=await setup(t),first=await f.create().start(f.args);
 const revised={...structuredClone(f.fixture.snapshot),id:id('corrected-wrapper'),contentHash:hash('reviewed wrapper'),intendedRole:'Possible bass contour'};
 const reused=await f.create().start({...f.args,snapshot:revised,sourceReferenceId:revised.id,attemptId:id('new-key'),baseRevisionId:id('new-base')});
 assert.equal(reused.reusedCompatibleEvidence,true);assert.equal(reused.identity.attemptId,first.identity.attemptId);assert.equal(reused.identity.sourceReferenceId,f.fixture.sourceReferenceId);assert.deepEqual(reused.result,first.result);assert.equal(f.calls,1);
});

test('different selected window invalidates evidence dependency and consumes its own bounded slot',async t=>{
 const f=await setup(t);await f.create().start(f.args);
 const changed=structuredClone(f.fixture.snapshot);changed.startSample='3200';changed.contentHash=hash('different range');
 const second=await f.create().start({...f.args,snapshot:changed,attemptId:id('second-window')});
 assert.equal(f.calls,2);assert.equal(second.identity.selection.startSample,'3200');
 assert.equal((await f.budget().read()).available,false);
 const third=structuredClone(changed);third.startSample='4800';third.contentHash=hash('third range');
 await assert.rejects(f.create().start({...f.args,snapshot:third,attemptId:id('third-window')}),error=>error.code==='perception_budget_reserved');assert.equal(f.calls,2);
});

test('unknown provider outcome holds the slot and identical new-key request resolves to the same uncertain attempt',async t=>{
 const f=await setup(t,{fetchImpl:async()=>{throw Error('Synthetic response lost');}});
 const first=await f.create().start(f.args);assert.equal(first.status,'outcome_unknown');
 const second=await f.create().start({...f.args,attemptId:id('after-unknown')});assert.equal(second.identity.attemptId,first.identity.attemptId);assert.equal(second.reusedCompatibleEvidence,false);assert.equal(second.retainedCompatibleAttempt,true);assert.equal(second.eligibleForAdmission,false);assert.equal(f.calls,1);
 const budget=await f.budget().read();assert.equal(budget.slots[0].settlement,null);assert.equal(budget.chargedOrReservedNanoUsd,4939200000);
});

test('concurrent identical source claims send at most once and immutable reservations survive lost acknowledgement',async t=>{
 const f=await setup(t);await Promise.allSettled([f.create().start(f.args),f.create().start({...f.args,attemptId:id('concurrent')})]);assert.equal(f.calls,1);
 const g=await setup(t);const store={...g.store,append:async request=>{await g.store.append(request);if(request.payload.reservationNanoUsd)throw Error('Synthetic lost reservation ACK');}};
 const result=await g.create({store}).start(g.args);assert.equal(result.status,'outcome_unknown');assert.equal(g.calls,0);
 const retained=await g.create().start({...g.args,attemptId:id('after-ack-loss')});assert.equal(retained.reusedCompatibleEvidence,false);assert.equal(retained.retainedCompatibleAttempt,true);assert.equal(g.calls,0);
});

test('expired authority, oversized windows and disabled general dispatch fail before any credential or provider request',async t=>{
 const f=await setup(t,{value:policy({expiresAt:'2000-01-01T00:00:00Z'})});await assert.rejects(f.create().start(f.args),error=>error.code==='audio_perception_authorization_expired');assert.equal(f.tokens,0);assert.equal(f.calls,0);
 const g=await setup(t,{value:policy({maxWindowSeconds:1})}),long=audioPerceptionFixture('hum',{flat:true,songId:id('fresh-song'),seconds:3});
 await assert.rejects(g.create().start({...g.args,snapshot:long.snapshot,bytes:long.bytes}),/bounded perception limit/);assert.equal(g.tokens,0);
 await assert.rejects(g.create({settings:{...g.settings,audioPerceptionEnabled:false}}).start(g.args),/disabled/);assert.equal(g.calls,0);
});

test('expiry at the final admission barrier prevents send and retains reserved cost uncertainty',async t=>{
 const f=await setup(t),now=Date.now;let checks=0;
 try{
  const result=await f.create().start({...f.args,beforeDispatch:async()=>{if(++checks===2)Date.now=()=>Date.parse('2100-01-01T00:00:00Z');}});
  assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.ok((await f.budget().read()).slots[0].reservation);
 }finally{Date.now=now;}
});

test('changed source at actual final admission retains original candidate and blocks new source dispatch',async t=>{
 const f=await setup(t);
 const result=await f.create().start({...f.args,beforeDispatch:async()=>{throw Error('Source revision changed');}});
 assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await f.budget().read()).slots.filter(slot=>slot.reservation).length,0);
});

test('actual source API preserves source ownership and returns compatible retained evidence without attaching a rewritten set',async t=>{
 const f=await setup(t),first=await f.create().start(f.args);
 const snapshot={...structuredClone(f.fixture.snapshot),id:id('relabelled'),contentHash:hash('role changed'),intendedRole:'Unknown instrument idea'};
 const deps={attempts:f.create(),song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:f.args.baseRevisionId,document:{}}}),repo:{listMusicReferences:async()=>[snapshot],replaceMusicReferenceAndRebindPlan:async()=>assert.fail('Do not rewrite earlier observations')},asset:async()=>({id:snapshot.assetId,sha256:snapshot.sha256,byteCount:f.fixture.bytes.length}),linked:async()=>true,readSource:async()=>f.fixture.bytes};
 const request={method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${snapshot.id}/perception`,body:{baseRevisionId:f.args.baseRevisionId,contentHash:snapshot.contentHash},idempotencyKey:'compatible-relabelled-evidence'};
 const response=await dispatchAudioPerceptionRoute(request,deps);assert.equal(response.status,200);assert.equal(response.body.reused,true);assert.equal(response.body.attached,false);assert.equal(response.body.attempt.identity.attemptId,first.identity.attemptId);assert.equal(f.calls,1);
 await assert.rejects(dispatchAudioPerceptionRoute({...request,idempotencyKey:'foreign-asset-case'},{...deps,linked:async()=>false}),error=>error.code==='perception_source_changed');assert.equal(f.calls,1);
});

test('normal source route saves fresh hum findings as uncertain reviewed-input work without owner key or tempo',async t=>{
 const f=await setup(t);let references=[structuredClone(f.fixture.snapshot)],saved=0;
 const response=await dispatchAudioPerceptionRoute({method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`,body:{baseRevisionId:f.args.baseRevisionId,contentHash:f.fixture.snapshot.contentHash},idempotencyKey:'fresh-general-source'},
  {attempts:f.create(),song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:f.args.baseRevisionId,document:{}}}),asset:async()=>({id:f.fixture.snapshot.assetId,sha256:f.fixture.snapshot.sha256,byteCount:f.fixture.bytes.length}),linked:async()=>true,readSource:async()=>f.fixture.bytes,
   repo:{listMusicReferences:async()=>structuredClone(references),replaceMusicReferenceAndRebindPlan:async input=>{saved++;const reference={...input.snapshot,id:id('new-uncertain-reference'),contentHash:hash(input.snapshot)};references=[reference];return {reference};}}});
 assert.equal(response.status,201);assert.equal(saved,1);assert.equal(f.calls,1);
 assert.equal(response.body.reference.reviewState,'needs_review');assert.equal(response.body.reference.audioObservationSet.observations[0].confidence.value,null);
 assert.equal(response.body.reference.provenance.perceptionSourceReferenceId,f.fixture.sourceReferenceId);
 assert.equal(response.body.reference.audioObservationSet.qualification,'app_native_fixture_unqualified');
});

for (const state of ['outcome_unknown','validation_failed','cancelled']) test(`unaccepted ${state} general claim stays HTTP202 on another wrapper and never attaches or reuses completed evidence`,async t=>{
 const f=await setup(t,{fetchImpl:state==='outcome_unknown'?async()=>{throw Error('Synthetic lost response');}:state==='validation_failed'?async()=>new Response('{}',{status:200}):undefined});
 const attempts=f.create(),first=await attempts.start(f.args);
 if(state==='cancelled')await attempts.cancel({songId:f.fixture.songId,attemptId:first.identity.attemptId});
 const snapshot={...structuredClone(f.fixture.snapshot),id:id(`wrapper-${state}`),contentHash:hash(`wrapper-${state}`)};
 const deps={attempts:f.create(),song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:f.args.baseRevisionId,document:{}}}),repo:{listMusicReferences:async()=>[snapshot],replaceMusicReferenceAndRebindPlan:async()=>assert.fail('Unaccepted claim cannot attach')},asset:async()=>({id:snapshot.assetId,sha256:snapshot.sha256,byteCount:f.fixture.bytes.length}),linked:async()=>true,readSource:async()=>f.fixture.bytes};
 const response=await dispatchAudioPerceptionRoute({method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${snapshot.id}/perception`,body:{baseRevisionId:f.args.baseRevisionId,contentHash:snapshot.contentHash},idempotencyKey:`uncertain-wrapper-${state}`},deps);
 assert.equal(response.status,202);assert.equal(response.body.reused,false);assert.equal(response.body.retainedCompatibleAttempt,true);assert.equal(response.body.attached,false);assert.equal(response.body.attempt.status,state);assert.equal(response.body.attempt.reusedCompatibleEvidence,false);assert.equal(response.body.attempt.identity.attemptId,first.identity.attemptId);assert.equal(response.body.retainedSourceReferenceId,first.identity.sourceReferenceId);assert.equal(f.calls,1);
});
