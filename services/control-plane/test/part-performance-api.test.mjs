import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchPartPerformanceRoute} from '../src/part-performance-api.mjs';
import {performanceRequestHash} from '../src/performance-request.mjs';
import {performanceProfileIdentity,publicPerformanceCatalog} from '../src/performance-catalog.mjs';
const song='11111111-1111-4111-8111-111111111111',job='22222222-2222-4222-8222-222222222222';
const repo={findPartPerformanceByKey:async()=>null,getSong:async()=>({id:song}),listPartPerformances:async()=>[{id:job,status:'completed'}],getPartPerformance:async()=>({id:job,status:'completed'}),cancelPartPerformance:async()=>({id:job,status:'cancelled'})};
const catalog={enabled:false,profiles:[]};
test('dispatch disabled blocks new work while history and cancellation stay available',async()=>{
 const pathname=`/v1/songs/${song}/performances`;
 await assert.rejects(dispatchPartPerformanceRoute({method:'POST',pathname,body:{revisionId:job,partId:'guitar',endingPolicy:'exact_length_truncate_v1'},idempotencyKey:'audition-1'},repo,catalog),e=>e.code==='performer_dispatch_disabled');
 assert.equal((await dispatchPartPerformanceRoute({method:'GET',pathname},repo,catalog)).body.performances[0].id,job);
 assert.equal((await dispatchPartPerformanceRoute({method:'POST',pathname:pathname+'/'+job+'/cancel',body:{}},repo,catalog)).body.performance.status,'cancelled');
});
test('public profile views exclude worker paths and do not claim owner approval',()=>{
 const profile={id:'guitar',runtime:{libraryPath:'/private/library'},runtimeIdentity:{librarySha256:'a'.repeat(64)},profileSha256:'b'.repeat(64),available:true,qualification:{state:'passed'}};
 const view=publicPerformanceCatalog({enabled:true,profiles:[profile]});assert.equal(view.profiles[0].ownerReview,'unreviewed');assert.equal(view.profiles[0].available,false);assert.equal(view.profiles[0].runtime,undefined);assert.ok(!JSON.stringify(view).includes('/private'));
 assert.notEqual(performanceProfileIdentity({...profile,inputMidiOffset:0}),performanceProfileIdentity({...profile,inputMidiOffset:12}));
});

test('lost enqueue acknowledgement resolves before changed Song or broken catalog admission',async()=>{
 const body={revisionId:job,partId:'guitar',endingPolicy:'exact_length_truncate_v1'};
 const repository={...repo,findPartPerformanceByKey:async()=>({job:{id:job,status:'queued'},publicRequestSha256:performanceRequestHash(song,body)}),getSongPlan:async()=>{throw Error('must not reprepare');}};
 const catalog=async()=>{throw Error('catalog changed');};
 const result=await dispatchPartPerformanceRoute({method:'POST',pathname:`/v1/songs/${song}/performances`,body,idempotencyKey:'audition-1'},repository,catalog);
 assert.equal(result.status,200);assert.equal(result.body.reused,true);
 await assert.rejects(dispatchPartPerformanceRoute({method:'POST',pathname:`/v1/songs/${song}/performances`,body:{...body,partId:'bass'},idempotencyKey:'audition-1'},repository,catalog),e=>e.code==='idempotency_conflict');
});

test('catalog availability requires exact qualified identities and measured sampler capacity',()=>{
 const profile={id:'guitar',available:true,profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineVersion:'1.2.3'};
 profile.qualification={state:'passed',profileSha256:profile.profileSha256,sampleManifestSha256:profile.sampleManifestSha256,engineVersion:profile.engineVersion,maxIsolatedLanes:2};
 const view=()=>publicPerformanceCatalog({enabled:true,profiles:[profile]}).profiles[0];
 assert.equal(view().available,true);assert.equal(view().maxIsolatedLanes,2);
 profile.qualification.profileSha256='c'.repeat(64);assert.equal(view().available,false);
});

test('recovery only wakes retained jobs and never enqueues another render',async()=>{
 let wakes=0;const repository={...repo,getPartPerformance:async()=>({id:job,status:'interrupted'}),requestPartPerformanceRecovery:async(s,id)=>{assert.equal(s,song);assert.equal(id,job);return{job:{id,status:'interrupted'},requested:true};},enqueuePartPerformance:async()=>{throw Error('Recovery must not enqueue');}};
 const request={method:'POST',pathname:`/v1/songs/${song}/performances/${job}/recover`,body:{}};
 const result=await dispatchPartPerformanceRoute(request,repository,{enabled:true,profiles:[]},()=>{wakes++;return true;});assert.equal(result.status,202);assert.equal(wakes,1);assert.equal(result.body.performance.status,'interrupted');
 await assert.rejects(dispatchPartPerformanceRoute(request,repository,catalog),e=>e.code==='performer_dispatch_disabled');
 await assert.rejects(dispatchPartPerformanceRoute({...request,body:{rerender:true}},repository,{enabled:true}),e=>e.code==='invalid_performance_request');
 assert.equal((await dispatchPartPerformanceRoute(request,repo,catalog)).status,200);
 for(const status of ['running','queued','cancelled'])await assert.rejects(dispatchPartPerformanceRoute(request,{...repository,getPartPerformance:async()=>({id:job,status})},{enabled:true}),e=>e.code==='performance_recovery_ineligible');
});
