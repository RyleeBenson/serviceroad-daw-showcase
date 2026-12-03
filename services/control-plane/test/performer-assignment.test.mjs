import test from 'node:test';
import assert from 'node:assert/strict';
import {assignPartPerformer,compilePerformerAssignments,validateStoredPerformerAssignments} from '../src/performer-assignment.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';
import {stableUuid} from '../src/domain.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
const baseRevisionId=stableUuid('assignment-revision');
const profile=(id='guitar')=>({id,profileSha256:(id==='guitar'?'a':'c').repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3',available:true,sampleRates:[48000],parameterSchema:{gain:{type:'number',min:0,max:1}},qualification:{state:'passed',maxIsolatedLanes:2,profileSha256:(id==='guitar'?'a':'c').repeat(64),sampleManifestSha256:'b'.repeat(64),engineVersion:'1.2.3'}});
const op=(partId='guitar',profileId=partId)=>({type:'assign_part_performer',partId,profileId,profileSha256:profile(profileId).profileSha256,explanation:'Use this qualified instrument for the saved part.'});
const document=()=>({...blankSongPlan(),schemaVersion:2,composition:assembleCompositionV3(rationalFixture())});
const profiles=[profile(),profile('drums')];
const compile=(before=document(),operations=[op()])=>compilePerformerAssignments({document:before,operations,profiles,baseRevisionId});
const verify=(before,result,extra={})=>validateStoredPerformerAssignments({beforeDocument:before,afterDocument:result.afterDocument,operations:result.operations,baseRevisionId,profiles,...extra});
test('one server-resolved assignment preserves the complete Song and pins assets, engine and revision',()=>{
 const before=document(),frozen=structuredClone(before),result=compile(before);
 assert.deepEqual(before,frozen);assert.deepEqual(result.afterDocument.composition,before.composition);
 assert.equal(result.afterDocument.performance.sampleRateHz,48000);
 assert.equal(result.operations[0].baseRevisionId,baseRevisionId);
 assert.equal(result.operations[0].binding.sampleManifestSha256,'b'.repeat(64));
 assert.equal(verify(before,result),true);
});
test('atomic multiple assignments preserve other bindings and same-profile controls',()=>{
 const before=compile(document(),[op(),op('drums')]).afterDocument;
 before.performance.partBindings[0].parameters={gain:0.5};
 const result=compile(before);assert.deepEqual(result.afterDocument,before);assert.equal(verify(before,result),true);
 const replacement=compile(before,[op('guitar','drums')]);
 assert.deepEqual(replacement.afterDocument.performance.partBindings[0].parameters,{});
 assert.deepEqual(replacement.afterDocument.performance.partBindings[1],before.performance.partBindings[1]);
 assert.equal(verify(before,replacement),true);
});
test('unknown or unqualified instruments and unsupported rates fail without editing the score',()=>{
 const before=document(),frozen=structuredClone(before);
 for(const mutation of [p=>p.available=false,p=>p.qualification.state='unqualified',p=>p.sampleRates=[44100],p=>p.profileSha256='d'.repeat(64)]){
  const p=profile();mutation(p);assert.throws(()=>assignPartPerformer(before,op(),[p]));assert.deepEqual(before,frozen);
 }
 assert.throws(()=>compile(before,[op('missing')]));
 assert.throws(()=>compile(before,[op(),op()]));
 assert.throws(()=>compile(before,[{...op(),parameters:{gain:1}}]));
 assert.throws(()=>compile(before,[{...op(),type:'change_notes'}]));
});
test('Apply rejects changed catalog identities, foreign revisions, injected score or hidden binding edits',()=>{
 const before=document();
 for(const mutate of [
  r=>r.afterDocument.notes='Smuggled note',
  r=>r.afterDocument.composition.events[0].velocity=12,
  r=>r.operations[0].baseRevisionId=stableUuid('other'),
  r=>r.operations[0].sampleRateHz=44100,
  r=>r.operations[0].binding.parameters={gain:0.5},
  r=>r.operations[0].binding.engineVersion='invented',
  r=>r.operations[0].extra=true,
  r=>r.operations.push({...op(),type:'edit_notes'})
 ]){const result=compile(before);mutate(result);assert.throws(()=>verify(before,result));}
 const changed=profile();changed.sampleManifestSha256='e'.repeat(64);
 assert.throws(()=>verify(before,compile(before),{profiles:[changed]}));
 assert.throws(()=>validateStoredPerformerAssignments({beforeDocument:before,afterDocument:compile(before).afterDocument,operations:[],baseRevisionId}));
});
test('existing score hard locks remain score locks and assignment does not alter musical decisions',()=>{
 const before=document();before.compositionConstraints=[{occurrenceId:before.composition.occurrences[0].id,partId:'guitar',state:'hard_lock',allowedChanges:[]}];
 const result=compile(before);assert.equal(verify(before,result),true);
 assert.deepEqual(result.afterDocument.compositionConstraints,before.compositionConstraints);
 assert.deepEqual(result.afterDocument.composition,before.composition);
});

test('the real co-producer compiler resolves whole-Song assignment before generic music-edit routing',async()=>{
 const {compileCoproducerProposal}=await import('../src/coproducer.mjs');
 const before=document(),response={summary:'Choose instruments',rationale:'Use the qualified ordinary instrument.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[op()]};
 const input={document:before,response,idSeed:stableUuid('message'),baseRevisionId,context:{kind:'song'},requestMode:'conversation',requestMessage:'Change the guitar instrument',performerProfiles:profiles};
 const result=compileCoproducerProposal(input);assert.equal(verify(before,result),true);
 for(const context of [{kind:'section_instance'},{kind:'song',rationalSelection:{partId:'guitar'}},{kind:'take'}])assert.throws(()=>compileCoproducerProposal({...input,context}),/whole Song/);
 assert.throws(()=>compileCoproducerProposal({...input,performerProfiles:[]}),/catalog changed/);
});
test('manual assignment and co-producer share exact binding changes with dispatch disabled and no worker wake',async()=>{
 const {dispatchPartPerformanceRoute}=await import('../src/part-performance-api.mjs');
 const before=document(),songId=stableUuid('assignment-song');let saved=null,wakes=0;
 const repo={getSong:async()=>({id:songId}),getSongPlan:async()=>({currentRevision:{id:baseRevisionId,document:before}}),appendSongPlanRevision:async input=>{saved=input;return {currentRevision:{id:stableUuid('new'),document:input.document}};}};
 const result=await dispatchPartPerformanceRoute({method:'POST',pathname:`/v1/songs/${songId}/performer-assignments`,body:{revisionId:baseRevisionId,partId:'guitar',profileId:'guitar',profileSha256:'a'.repeat(64)}},repo,{enabled:false,profiles},()=>{wakes++;});
 assert.equal(result.status,200);assert.equal(wakes,0);assert.deepEqual(saved.document,compile(before).afterDocument);
 assert.equal(saved.baseRevisionId,baseRevisionId);
 await assert.rejects(()=>dispatchPartPerformanceRoute({method:'POST',pathname:`/v1/songs/${songId}/performer-assignments`,body:{revisionId:stableUuid('stale'),partId:'guitar',profileId:'guitar',profileSha256:'a'.repeat(64)}},repo,{enabled:false,profiles}),e=>e.code==='stale_plan_revision');
});

test('public catalog distinguishes qualified assignment from disabled render dispatch and excludes runtime paths',async()=>{
 const {publicPerformanceCatalog}=await import('../src/performance-catalog.mjs');
 const p=profile();p.runtime={instrumentPath:'/private/instrument'};
 const catalog=publicPerformanceCatalog({enabled:false,profiles:[p]});
 assert.equal(catalog.profiles[0].assignable,true);assert.equal(catalog.profiles[0].available,false);
 assert.equal(JSON.stringify(catalog).includes('/private'),false);
 p.qualification.maxIsolatedLanes=0;assert.equal(publicPerformanceCatalog({enabled:true,profiles:[p]}).profiles[0].assignable,false);
 assert.throws(()=>assignPartPerformer(document(),op(),[p]),e=>e.code==='performer_resources_unqualified');
});
test('proposal API sends only a public catalog, compiles assignment, and never autosaves it',async()=>{
 const {dispatchCoproducerAndDrain:dispatchCoproducerRoute}=await import('./helpers/coproducer-worker-fixture.mjs');
 const songId=stableUuid('assignment-api-song'),messageId=stableUuid('assignment-message');let saved,applies=0,received;
 const source={song:{id:songId},plan:{currentRevision:{id:baseRevisionId,document:document()}},context:{kind:'song',id:songId}};
 const repository={getSong:async()=>({id:songId}),beginCoproducerRequest:async()=>({thread:{id:messageId},message:{id:messageId},source}),recordCoproducerNotice:async()=>{},saveCoproducerProposal:async({compiled})=>{saved=compiled;return {thread:{id:messageId},message:{id:messageId},proposal:{id:messageId,...compiled}};},applyCoproducerProposal:async()=>{applies++;}};
 const p=profile();p.runtime={instrumentPath:'/private/instrument'};
 const result=await dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${songId}/coproducer/proposals`,body:{baseRevisionId,message:'Choose the guitar instrument.',mode:'conversation',context:{kind:'song',id:songId}}},repository,{loadCatalog:async()=>({enabled:false,profiles:[p]}),propose:async({source})=>{received=source;return {summary:'Choose the guitar',rationale:'A qualified instrument.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[op()]};}});
 assert.equal(result.status,200);assert.equal(applies,0);assert.equal(verify(source.plan.currentRevision.document,saved),true);
 assert.equal(received.performerCatalog.profiles[0].assignable,true);assert.equal(JSON.stringify(received).includes('/private/instrument'),false);
});
test('catalog outage cannot block unrelated rational score editing or whole-Song planning',async()=>{
 const {dispatchCoproducerAndDrain:dispatchCoproducerRoute}=await import('./helpers/coproducer-worker-fixture.mjs');
 const songId=stableUuid('catalog-outage-song'),messageId=stableUuid('catalog-outage-message');
 for(const selected of [false,true]){
  let loads=0,received;
  const source={song:{id:songId},plan:{currentRevision:{id:baseRevisionId,document:document()}},context:{kind:'song',id:songId,...(selected?{rationalSelection:{}}:{})}};
  const repository={getSong:async()=>({id:songId}),beginCoproducerRequest:async()=>({thread:{id:messageId},message:{id:messageId},source}),recordCoproducerNotice:async()=>{},saveCoproducerProposal:async({compiled})=>({thread:{id:messageId},message:{id:messageId},proposal:{id:messageId,...compiled}})};
  const result=await dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${songId}/coproducer/proposals`,body:{baseRevisionId,message:'Keep the existing music.',context:{kind:'song',id:songId}}},repository,{loadCatalog:async()=>{loads++;throw Error('/private/config detail');},propose:async({source})=>{received=source;return {summary:'Keep music',rationale:'Preserve the saved score.',assumptions:[],questions:[],warnings:[],operations:[]};}});
  assert.equal(result.status,200);assert.equal(loads,selected?0:1);assert.deepEqual(received.performerCatalog.profiles,[]);assert.equal(JSON.stringify(received).includes('/private/config'),false);
 }
});
