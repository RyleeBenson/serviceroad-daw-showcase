import test from 'node:test';
import {readFileSync} from 'node:fs';
import {sha256Hex} from '../src/domain.mjs';
import assert from 'node:assert/strict';
import {preparePartPerformance} from '../src/prepare-part-performance.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
const songId='11111111-1111-4111-8111-111111111111',revisionId='22222222-2222-4222-8222-222222222222';
function fixture(){
 const composition=assembleCompositionV3(rationalFixture());
 const partId=composition.parts.find(p=>p.kind==='pitched').id;
 const binding={partId,profileId:'guitar',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3',parameters:{}};
 const runtimeIdentity={librarySha256:'c'.repeat(64),instrumentSha256:'d'.repeat(64),adapterSha256:sha256Hex(readFileSync(new URL('../tools/sfizz-render.py',import.meta.url))),compilerSha256:sha256Hex(readFileSync(new URL('../src/part-performance-commands.mjs',import.meta.url)))};
 const profile={id:'guitar',...binding,available:true,sampleRates:[48000],qualification:{state:'passed',maxIsolatedLanes:2,...binding},soundingMidiRange:[0,127],inputMidiOffset:0,runtimeIdentity,runtime:{librarySha256:runtimeIdentity.librarySha256,instrumentSha256:runtimeIdentity.instrumentSha256,libraryPath:'/trusted/libsfizz.so',instrumentPath:'/trusted/guitar.sfz',sampleRoot:'/trusted/samples',sampleManifestPath:'/trusted/manifest.json'}};
 const document={schemaVersion:2,composition,performance:{schemaVersion:1,sampleRateHz:48000,partBindings:[binding]}};
 const repository={getSong:async()=>({id:songId}),getSongPlan:async()=>({currentRevision:{id:revisionId,document}})};
 return {songId,input:{revisionId,partId,endingPolicy:'exact_length_truncate_v1'},repository,profiles:[profile]};
}
test('server compiles saved Song notes and pins the complete worker request',async()=>{
 const f=fixture();const result=await preparePartPerformance(f);
 assert.equal(result.job.sourceRoot.songId,songId);assert.equal(result.job.sourceRoot.revisionId,revisionId);
 assert.equal(result.job.schedule.outputFrames,result.job.sourceRoot.songEndFrame);
 assert.ok(result.job.schedule.lanes.flatMap(l=>l.events).some(e=>e.type==='note_on'));
 assert.match(result.manifest.artifactKey,/^[a-f0-9]{64}$/);assert.match(result.manifest.jobSha256,/^[a-f0-9]{64}$/);
});
test('client cannot substitute raw commands, source identity or paths',async()=>{
 for(const field of ['schedule','sourceRoot','libraryPath','profile']){
  const f=fixture();f.input[field]={};await assert.rejects(preparePartPerformance(f),e=>e.code==='invalid_performance_request');
 }
});
test('missing Song, stale revision and foreign part fail before dispatch',async()=>{
 let f=fixture();f.repository.getSong=async()=>null;await assert.rejects(preparePartPerformance(f),e=>e.code==='not_found');
 f=fixture();f.input.revisionId=songId;await assert.rejects(preparePartPerformance(f),e=>e.code==='stale_plan_revision');
 f=fixture();f.input.partId='foreign';await assert.rejects(preparePartPerformance(f),e=>e.code==='performance_part_not_found');
 f=fixture();f.profiles[0].runtime.librarySha256='9'.repeat(64);await assert.rejects(preparePartPerformance(f),e=>e.code==='performer_runtime_unqualified');
});

test('unqualified sampler capacity is rejected before a job can be queued',async()=>{
 const f=fixture();delete f.profiles[0].qualification.maxIsolatedLanes;
 await assert.rejects(preparePartPerformance(f),e=>e.code==='performer_resources_unqualified');
});
test('measured sampler capacity cannot silently drop overlapping notes',async()=>{
 const {admitPerformanceLanes}=await import('../src/song-performance.mjs');
 const profile={qualification:{maxIsolatedLanes:2}};
 assert.deepEqual(admitPerformanceLanes(profile,{lanes:[{},{}]}),{maxIsolatedLanes:2,usedIsolatedLanes:2});
 assert.throws(()=>admitPerformanceLanes(profile,{lanes:[{},{},{}]}),e=>e.code==='performer_resource_limit');
 for(const maximum of [0,9,1.5,null])assert.throws(()=>admitPerformanceLanes({qualification:{maxIsolatedLanes:maximum}},{lanes:[]}),e=>e.code==='performer_resources_unqualified');
});

test('queued work is rechecked against the currently installed profile and capacity',async()=>{
 const {admitQueuedPerformance}=await import('../src/song-performance.mjs');const f=fixture(),prepared=await preparePartPerformance(f);
 assert.ok(admitQueuedPerformance(prepared,f.profiles).usedIsolatedLanes<=2);
 f.profiles[0].available=false;assert.throws(()=>admitQueuedPerformance(prepared,f.profiles),e=>e.code==='performer_runtime_unqualified');
});
