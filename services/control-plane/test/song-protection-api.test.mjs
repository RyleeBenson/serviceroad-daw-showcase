import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture} from './fixtures/production-fixture.mjs';
import {createSongPlanTransactionTransport} from './fixtures/song-plan-transaction-transport.mjs';
import {dispatchSongProtectionRoute} from '../src/song-protection-api.mjs';
import {appendSongPlanRevision,getSongPlanPublication} from '../src/song-plan-repository.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {assertSongRevisionPreservation} from '../src/song-revision-guards.mjs';
import {buildSongRootDependencies} from '../src/song-root-dependencies.mjs';
import {stableUuid} from '../src/domain.mjs';
const id=name=>stableUuid(`protection-api:${name}`);
function harness(){
 const f=productionFixture();f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document});
 const transport=createSongPlanTransactionTransport(f.source),{readPlan,dependencies}=transport;
 const append=(input,options={})=>appendSongPlanRevision(input,{...dependencies,...options});
 const options={song:async()=>({id:f.source.songId}),plan:async()=>readPlan(),append,publication:input=>getSongPlanPublication(input,dependencies)};
 const route=(body,method='POST')=>dispatchSongProtectionRoute({method,pathname:`/v1/songs/${f.source.songId}/protections${method==='POST'?'/edit':''}`,body},options);
 const save=body=>dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${f.source.songId}/plan/revisions`,body},{getSong:options.song,getSongPlan:options.plan,appendSongPlanRevision:append},{ownerEvidence:{isAttested:async()=>true}});
 const request=(kind='symbolic')=>({baseRevisionId:readPlan().currentRevision.id,editId:id(`edit:${kind}`),command:{action:'add',id:id(`lock:${kind}`),class:kind,scope:{occurrenceId:'verse-a',partId:'guitar'},...(kind==='effective_timing'?{sampleRateHz:48000}:{})}});
 return {f,...transport,route,request,save,options};
}
for(const kind of ['symbolic','effective_timing'])test(`ordinary protection API creates server baseline and explicit separate unlock using real revision publication: ${kind}`,async()=>{
 const h=harness(),before=h.readPlan(),request=h.request(kind),capabilities=await h.route(undefined,'GET');
 assert.equal(capabilities.body.capabilities.classes.filter(value=>value.supported).length,2);
 const result=await h.route(request),saved=result.body.plan.currentRevision;assert.equal(result.status,201);assert.deepEqual(saved.document.composition,before.currentRevision.document.composition);assert.equal(saved.document.protections.entries.length,1);assert.equal(h.pool.state.publications.length,1);
 const changed=structuredClone(saved.document);if(kind==='symbolic')changed.composition.events.find(event=>event.id==='verse-a:entry').midi=49;else changed.composition.grooveMap[0].longShortRatio={n:3,d:1};
 changed.protections.entries=[];assert.throws(()=>assertSongRevisionPreservation(saved.document,changed),{code:'song_protection_conflict'});
 const unlock=await h.route({baseRevisionId:saved.id,editId:id('unlock'),command:{action:'remove',id:request.command.id}});assert.equal(unlock.status,201);assert.deepEqual(unlock.body.plan.currentRevision.document.composition,before.currentRevision.document.composition);
 const ordinary=structuredClone(unlock.body.plan.currentRevision.document);ordinary.composition.events.find(event=>event.id==='verse-a:entry').midi=49;
 assert.equal((await h.save({baseRevisionId:unlock.body.plan.currentRevision.id,document:ordinary,origin:'user_edit'})).status,201);
 assert.equal(h.pool.state.revisions.length,4);
 const undo=await h.save({baseRevisionId:h.readPlan().currentRevision.id,origin:'restore',restoreFromRevisionId:saved.id,document:saved.document});assert.equal(undo.status,201);assert.deepEqual(h.readPlan().currentRevision.document,saved.document);
});
test('lost publication readback recovers exact protection identity after later edits, without root rollback or extra append',async()=>{
 const h=harness(),request=h.request();h.pool.failures.publicationReadbackAfterCommit=true;
 await assert.rejects(h.route(request),{code:'song_publication_readback_pending'});const committed=h.readPlan().currentRevision;
 h.pool.failures.publicationReadbackAfterCommit=false;
 const document=structuredClone(committed.document);document.notes='Later ordinary edit';await h.save({baseRevisionId:committed.id,document,origin:'user_edit'});
 const later=h.readPlan().currentRevision,recovered=await h.route(request);assert.equal(recovered.body.reused,true);assert.equal(recovered.body.plan.publishedRevision.id,committed.id);assert.equal(recovered.body.plan.currentRevision.id,later.id);assert.equal(h.pool.state.revisions.length,3);assert.equal(h.pool.state.publications.length,1);
});
test('unsupported audio promises, fabricated baselines, combined music edits and stale requests do not write',async()=>{
 const h=harness();
 for(const command of [{...h.request().command,class:'dry_recording'},{...h.request().command,baselineSha256:'a'.repeat(64)},{...h.request().command,composition:{}},{action:'remove',id:id('missing')}])await assert.rejects(h.route({...h.request(),command}));
 await assert.rejects(h.route({...h.request(),baseRevisionId:id('stale')}),{code:'stale_plan_revision'});assert.equal(h.pool.state.revisions.length,1);assert.equal(h.pool.state.publications.length,0);
});
test('transaction replays exact baseline and rejects substituted content before append',async()=>{
 const h=harness(),before=h.readPlan();
 const append=h.options.append;h.options.append=async(input,options)=>{const changed=structuredClone(input);changed.document.notes='Injected competing mutation';changed.document.rootDependencies=buildSongRootDependencies({document:changed.document});return append(changed,options);};
 await assert.rejects(h.route(h.request()),{code:'song_protection_edit_changed'});assert.deepEqual(h.readPlan(),before);assert.equal(h.pool.transactions.at(-1).rolledBack,true);
});
