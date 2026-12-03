import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSongPerformance,admitPartPerformance} from '../src/song-performance.mjs';
import {assertSongRevisionPreservation} from '../src/song-revision-guards.mjs';
const binding=()=>({partId:'guitar',profileId:'guitar.clean.v1',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'fixture',engineVersion:'1.0',parameters:{gain:0.5}});
const state=()=>({schemaVersion:1,sampleRateHz:48000,partBindings:[binding()]});
const score={schemaVersion:3,parts:[{id:'guitar'}]};
const profile=()=>({id:'guitar.clean.v1',...binding(),available:true,sampleRates:[48000],parameterSchema:{gain:{type:'number',min:0,max:1}},qualification:{state:'passed',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineVersion:'1.0'}});
test('versioned bindings validate references, unique parts, pinned assets and finite bounded parameters',()=>{
 const s=state();assert.deepEqual(validateSongPerformance(s,score),s);
 for(const mutate of [s=>s.partBindings.push(binding()),s=>s.partBindings[0].partId='missing',s=>s.partBindings[0].profileSha256='latest',s=>s.partBindings[0].parameters.gain=NaN,s=>s.sampleRateHz=0,s=>s.qualified=true]){
  const invalid=state();mutate(invalid);assert.throws(()=>validateSongPerformance(invalid,score),e=>e.code==='invalid_performance');
 }
 assert.throws(()=>validateSongPerformance(s,{schemaVersion:2}),/rational/);
 assert.deepEqual(validateSongPerformance({...s,partBindings:[]},score).partBindings,[]);
});
test('render admission blocks absent, unavailable, changed and unqualified profiles',()=>{
 const performance=state();const admit=p=>admitPartPerformance({performance,partId:'guitar',profiles:p});
 assert.throws(()=>admit([]),e=>e.code==='performer_unavailable');
 for(const [mutate,code] of [[p=>p.available=false,'performer_unavailable'],[p=>p.engineVersion='2','performer_identity_changed'],[p=>p.qualification.state='not_run','performer_unqualified'],[p=>p.qualification.sampleManifestSha256='c'.repeat(64),'performer_unqualified'],[p=>p.sampleRates=[44100],'performer_rate_unsupported']]){
  const p=profile();mutate(p);assert.throws(()=>admit([p]),e=>e.code===code);
 }
 assert.equal(admit([profile()]).binding.profileId,'guitar.clean.v1');
 const unsupported=profile();delete unsupported.parameterSchema.gain;assert.throws(()=>admit([unsupported]),e=>e.code==='performer_parameter_unsupported');
 performance.partBindings[0].parameters.gain=2;assert.throws(()=>admit([profile()]),e=>e.code==='performer_parameter_unsupported');performance.partBindings[0].parameters.gain=0.5;
 assert.throws(()=>admitPartPerformance({performance,partId:'bass',profiles:[profile()]}),e=>e.code==='performer_unassigned');
});
test('ordinary writes cannot silently discard saved performer state',()=>{
 const before={performance:state()};
 assert.throws(()=>assertSongRevisionPreservation(before,{}),e=>e.code==='performance_state_lost');
 assert.equal(assertSongRevisionPreservation(before,{performance:{...state(),partBindings:[]}}),true);
});
