import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {ids,operation} from './fixtures/production-fixture.mjs';
import {productionStageFixture as fixture} from './fixtures/production-stage-fixture.mjs';
import {productionHash} from '../src/production-decision.mjs';
import {createProductionStageStore} from '../src/production-stage-store.mjs';
import {createProductionStages} from '../src/production-stage-core.mjs';
import {createProductionStageExecutors,finalizeProductionStages} from '../src/production-stage-adapters.mjs';
import {dispatchProductionStageRoute} from '../src/production-stage-api.mjs';
import {assertProductionStagesInTransaction,assertProductionStageAdmission} from '../src/production-stage-repository.mjs';
import {HttpError,stableUuid,stableJson} from '../src/domain.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

// State-machine unit harness. The revision writer/transaction connection is
// covered separately by production-stages-publication-integration.test.mjs.
async function harness(t,{registry,clock,storeWrapper}={}){
 const f=await fixture(),directory=await mkdtemp(path.join(tmpdir(),'durable-production-stage-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const physical=createProductionStageStore({production:false,rootDirectory:directory}),store=storeWrapper?storeWrapper(physical):physical,executors=registry?registry(createProductionStageExecutors()):createProductionStageExecutors();
 let current={id:ids.base,document:structuredClone(f.source.document)},appendCount=0,gateCount=0;
 const publications=new Map();
 const options={store,executors,finalize:finalizeProductionStages,...(clock?{now:clock}:{}),readPublication:async({publication})=>{const saved=publications.get(publication.publicationId);return saved?{publication:{...publication,status:'saved'},publishedRevision:structuredClone(saved),currentRevision:structuredClone(current)}:null;},assertInTransaction:async({source,document})=>{gateCount++;if(current.id!==source.baseRevisionId||productionHash(current.document)!==productionHash(source.document))throw new HttpError(409,'production_stage_stale','Source changed.');assert(document.production.application);},append:async(input,options)=>{
  const old=publications.get(options.publication.publicationId);if(old)return {publication:{...options.publication,status:'saved'},publishedRevision:structuredClone(old),currentRevision:structuredClone(current),reused:true};
  if(input.baseRevisionId!==current.id)return {stale:true};await options.beforeWrite({currentPlan:{currentRevision:current},document:input.document});
  current={id:stableUuid(`stage-save:${options.publication.publicationId}`),parentRevisionId:current.id,document:structuredClone(input.document)};publications.set(options.publication.publicationId,structuredClone(current));appendCount++;
  return {publication:{...options.publication,status:'saved'},publishedRevision:structuredClone(current),currentRevision:structuredClone(current)};
 }};
 const service=createProductionStages(options),created=await service.create({source:f.source,requestKey:'candidate-one'});
 return {f,directory,physical,store,executors,options,service,id:created.candidate.id,created,publications,get appendCount(){return appendCount;},get gateCount(){return gateCount;},get current(){return current;},set current(value){current=value;}};
}

test('real bounded source and score adapters persist one complete editable candidate, reopen, then deliberately Keep once',async t=>{
 const h=await harness(t),original=structuredClone(h.current);
 assert.equal(h.created.candidate.phase,'pending');assert.equal(h.appendCount,0);
 const ready=await h.service.run(ids.song,h.id);
 assert.equal(ready.phase,'editable_ready');assert.equal(ready.candidate.document.arrangement.clips[0].gainDb,-12);assert.equal(ready.candidate.document.composition.events.find(e=>e.id==='verse-a:entry').midi,49);assert.deepEqual(h.current,original);
 assert(ready.graph.nodes.every(node=>ready.nodes[node.operationId].status==='verified'));assert.equal(ready.candidate.document.production.application.kind,'production_staged_application');
 const reopened=createProductionStages({...h.options,store:createProductionStageStore({production:false,rootDirectory:h.directory})});
 assert.deepEqual(await reopened.get(ids.song,h.id),ready);
 const kept=await reopened.keep(ids.song,h.id);assert.equal(kept.candidate.phase,'saved');assert.equal(h.appendCount,1);assert.equal(h.gateCount,1);
 assert.deepEqual(h.publications.get(kept.plan.publication.publicationId),kept.plan.publishedRevision);assert.equal(h.publications.has(undefined),false);
 const published=kept.plan.publishedRevision;h.current={id:stableUuid('later-stage-edit'),document:{...h.current.document,notes:'Later accepted edit'}};
 const repeated=await reopened.keep(ids.song,h.id);assert.equal(repeated.reused,true);assert.deepEqual(repeated.plan.publishedRevision,published);assert.equal(repeated.plan.currentRevision.id,h.current.id);assert.equal(h.appendCount,1);
});

test('same candidate key recovers across instances and conflicting source inputs never replace it',async t=>{
 const h=await harness(t),second=createProductionStages(h.options);
 const results=await Promise.all([h.service.create({source:h.f.source,requestKey:'candidate-one'}),second.create({source:h.f.source,requestKey:'candidate-one'})]);assert(results.every(result=>result.reused&&result.candidate.id===h.id));
 const changed=structuredClone(h.f.source);changed.references[0].createdAt='different metadata';
 await assert.rejects(second.create({source:changed,requestKey:'candidate-one'}),error=>error.code==='production_stage_key_conflict');
 const page=await second.list(ids.song,{limit:1});assert.equal(page.candidates[0].id,h.id);assert.equal(page.cursor,null);
});

test('one unsupported mandatory generated node blocks the entire persisted graph before any execute',async t=>{
 let executions=0;const h=await harness(t,{registry:map=>new Map([...map].map(([kind,adapter])=>[kind,{...adapter,execute:context=>{executions++;return adapter.execute(context);}}]))});
 const source=structuredClone(h.f.source);source.document.production.operations.push(operation('generate_from_score',{dependencies:['score:pitch']}));
 const created=await h.service.create({source,requestKey:'unsupported'});assert.equal(created.candidate.phase,'blocked');
 assert.equal((await h.service.run(ids.song,created.candidate.id)).phase,'blocked');assert.equal(executions,0);assert.equal(h.appendCount,0);
 await assert.rejects(h.service.keep(ids.song,created.candidate.id),error=>error.code==='production_stage_not_ready');
});

test('complete preflight uses preceding planned state for dependent clip identity, then execution uses verified state',async t=>{
 const h=await harness(t),source=structuredClone(h.f.source),first=source.document.production.operations[0],oldId=source.document.arrangement.clips[0].id,newId=stableUuid('new-dependent-clip');
 first.parameters.operations=[{id:stableUuid('duplicate-first'),type:'duplicate_clip',clipId:oldId,newClipId:newId,timelineStartFrame:16000}];
 const next=structuredClone(first);next.id='source:new-gain';next.dependencies=[first.id];next.parameters.operations=[{id:stableUuid('dependent-gain'),type:'set_clip',clipId:newId,patch:{gainDb:-8}}];source.document.production.operations.splice(1,0,next);
 const created=await h.service.create({source,requestKey:'dependent-source'});assert.equal(created.candidate.phase,'pending',JSON.stringify(created.candidate.graph.blockers));
 const ready=await h.service.run(ids.song,created.candidate.id);assert.equal(ready.phase,'editable_ready');assert.equal(ready.candidate.document.arrangement.clips.find(c=>c.id===newId).gainDb,-8);
});

test('lost running-state write acknowledgement recovers exact child without initial or duplicate dispatch',async t=>{
 let injected=false,executions=0,recoveries=0;
 const h=await harness(t,{storeWrapper:store=>({...store,async compareAndSwap(...args){const value=args[3],result=await store.compareAndSwap(...args);if(!injected&&value.nodes?.['source:gain']?.status==='running'){injected=true;throw new Error('lost persisted-running ACK');}return result;}}),registry:map=>new Map([...map].map(([kind,adapter])=>[kind,{...adapter,execute:context=>{executions++;return adapter.execute(context);},recover:context=>{recoveries++;return adapter.recover(context);}}]))});
 await assert.rejects(h.service.run(ids.song,h.id),/lost persisted-running ACK/);assert.equal(executions,0);
 const ready=await createProductionStages(h.options).run(ids.song,h.id);assert.equal(ready.phase,'editable_ready');assert.equal(executions,1);assert.equal(recoveries,1);assert.equal(h.appendCount,0);
});

test('unknown outcome with no verified recovery blocks blind child redispatch and Keep',async t=>{
 let executions=0;const h=await harness(t,{registry:map=>{const old=map.get('arrange_existing_assets');map.set('arrange_existing_assets',{...old,execute(){executions++;throw new Error('outcome uncertain');},recover:async()=>null});return map;}});
 assert.equal((await h.service.run(ids.song,h.id)).phase,'outcome_unknown');assert.equal((await h.service.run(ids.song,h.id)).phase,'outcome_unknown');assert.equal(executions,1);
 await assert.rejects(h.service.keep(ids.song,h.id),error=>error.code==='production_stage_not_ready');
});

test('a later definitive stage failure retains prior verified output without acceptance',async t=>{
 const h=await harness(t,{registry:map=>{const old=map.get('edit_composition');map.set('edit_composition',{...old,execute(){throw Object.assign(new Error('bounded computation failed'),{definitiveFailure:true});}});return map;}});
 const failed=await h.service.run(ids.song,h.id);assert.equal(failed.phase,'failed');assert.equal(failed.nodes['source:gain'].status,'verified');assert.equal(failed.nodes['score:pitch'].status,'failed');assert.equal(h.current.id,ids.base);assert.equal(h.appendCount,0);
});

test('cancellation wins immutable arbitration while running and late output is quarantined',async t=>{
 const started=deferred(),release=deferred();const h=await harness(t,{registry:map=>{const old=map.get('arrange_existing_assets');map.set('arrange_existing_assets',{...old,async execute(context){started.resolve();await release.promise;return old.execute(context);}});return map;}});
 const run=h.service.run(ids.song,h.id);await started.promise;await h.service.cancel(ids.song,h.id);release.resolve();
 const cancelled=await run;assert.equal(cancelled.phase,'cancelled');assert.equal(cancelled.arbitration,'cancel');assert.equal(cancelled.nodes['source:gain'].status,'running');assert.equal(cancelled.lateOutputs.length,1);assert.equal(cancelled.lateOutputs[0].acceptance,'quarantined');assert.equal(h.appendCount,0);
 await assert.rejects(h.service.keep(ids.song,h.id),error=>['production_stage_not_ready','production_stage_cancelled'].includes(error.code));
});

test('expired lease recovery fences an old worker and reuses exact deterministic child result',async t=>{
 let now=1000000,executions=0,recoveries=0;const started=deferred(),release=deferred();
 const h=await harness(t,{clock:()=>now,registry:map=>{const old=map.get('arrange_existing_assets');map.set('arrange_existing_assets',{...old,async execute(context){executions++;started.resolve();await release.promise;return old.execute(context);},recover(context){recoveries++;return old.recover(context);}});return map;}});
 const oldRun=h.service.run(ids.song,h.id);await started.promise;await assert.rejects(h.service.run(ids.song,h.id),error=>error.code==='production_stage_busy');now+=61000;
 const recovered=await createProductionStages(h.options).run(ids.song,h.id);assert.equal(recovered.phase,'editable_ready');release.resolve();assert.equal((await oldRun).phase,'editable_ready');assert.equal(executions,1);assert.equal(recoveries,1);assert.equal(h.appendCount,0);
});

test('result alteration is rejected before readiness even when an injected verifier incorrectly returns true',async t=>{
 const h=await harness(t,{registry:map=>{const old=map.get('arrange_existing_assets');map.set('arrange_existing_assets',{...old,execute(context){const result=structuredClone(old.execute(context));result.document.notes='changed outside declared stage';return result;},verify:()=>true});return map;}});
 const failed=await h.service.run(ids.song,h.id);assert.equal(failed.phase,'failed');assert.equal(failed.nodes['source:gain'].error.code,'production_stage_integrity');assert.equal(h.appendCount,0);
});

test('recovery re-verifies retained hashes and adapter profile instead of trusting verified status',async t=>{
 const h=await harness(t);await h.service.run(ids.song,h.id);
 const stored=await h.physical.readVersioned(ids.song,h.id);stored.value.nodes['source:gain'].output.document.notes='corrupted';stored.value.nodes['source:gain'].outputHash=productionHash(stored.value.nodes['source:gain'].output);await h.physical.compareAndSwap(ids.song,h.id,stored.etag,stored.value);
 await assert.rejects(h.service.get(ids.song,h.id),error=>error.code==='production_stage_integrity');
});

test('stale Keep is rejected without rebase and immutable Keep cannot become cancellation',async t=>{
 const h=await harness(t);await h.service.run(ids.song,h.id);h.current={id:stableUuid('concurrent-before-stage-keep'),document:{...h.current.document,notes:'Concurrent owner edit'}};
 await assert.rejects(h.service.keep(ids.song,h.id),error=>error.code==='production_stage_stale');const stale=await h.service.get(ids.song,h.id);assert.equal(stale.phase,'stale');assert.equal(stale.publication.status,'rejected');assert.equal(h.appendCount,0);
 await assert.rejects(h.service.cancel(ids.song,h.id),error=>error.code==='production_stage_keep_won');
});

test('concurrent Keep transient failure cannot downgrade another request’s verified saved readback',async t=>{
 const h=await harness(t);await h.service.run(ids.song,h.id);const entered=deferred(),release=deferred();let calls=0;
 const service=createProductionStages({...h.options,async append(...args){calls++;if(calls===1){entered.resolve();await release.promise;throw new Error('first transport failed');}return h.options.append(...args);}});
 const first=service.keep(ids.song,h.id);await entered.promise;const second=await service.keep(ids.song,h.id);assert.equal(second.candidate.phase,'saved');release.resolve();await assert.rejects(first,/first transport failed/);
 const saved=await service.get(ids.song,h.id);assert.equal(saved.phase,'saved');assert.equal(saved.publication.status,'saved');assert.equal(h.appendCount,1);
});

test('committed publication with lost acknowledgement recovers exact saved root after later edits',async t=>{
 const h=await harness(t);await h.service.run(ids.song,h.id);
 const service=createProductionStages({...h.options,async append(...args){await h.options.append(...args);throw new Error('lost final publication ACK');}});
 await assert.rejects(service.keep(ids.song,h.id),/lost final publication ACK/);
 const persisted=await h.physical.readVersioned(ids.song,h.id);assert.equal(persisted.value.phase,'publication_pending');assert.equal(persisted.value.publication.status,'reconciliation_required');
 const accepted=structuredClone(h.current),projected=await service.get(ids.song,h.id);
 assert.equal(projected.phase,'saved');assert.equal(projected.publication.status,'saved');assert.equal(projected.publication.revisionId,accepted.id);assert.deepEqual(projected.candidate.document,accepted.document);
 assert.deepEqual(await h.physical.readVersioned(ids.song,h.id),persisted,'Verified GET projects readback without claiming its pending store state was updated.');assert.equal(h.appendCount,1);
 h.current={id:stableUuid('later-after-unknown-stage'),document:{...h.current.document,notes:'Later'}};
 const recovered=await service.keep(ids.song,h.id);assert.equal(recovered.reused,true);assert.deepEqual(recovered.plan.publishedRevision,accepted);assert.equal(recovered.plan.currentRevision.id,h.current.id);assert.equal(h.appendCount,1);
});

test('registered routes expose persisted progress, reject stale sources and accept no client graph or executor',async t=>{
 const h=await harness(t),dependencies={stages:h.service,song:async()=>({id:ids.song}),plan:async()=>({currentRevision:{id:ids.base,document:h.f.source.document}}),references:async()=>h.f.source.references},base=`/v1/songs/${ids.song}/production-stages`;
 const created=await dispatchProductionStageRoute({method:'POST',pathname:base,body:{planRevisionId:ids.base,productionDecisionHash:productionHash(h.f.source.document.production)},idempotencyKey:'api-candidate'},dependencies);assert.equal(created.status,201);assert.equal(created.body.candidate.audioProduced,false);
 const candidateId=created.body.candidate.id,run=await dispatchProductionStageRoute({method:'POST',pathname:`${base}/${candidateId}/run`,body:{}},dependencies);assert.equal(run.body.candidate.status,'editable_ready');
 const list=await dispatchProductionStageRoute({method:'GET',pathname:base,query:{limit:'5'}},dependencies);assert.equal(list.body.candidates.length,2);assert(!Object.hasOwn(list.body.candidates[0],'document'));
 const replay=await dispatchProductionStageRoute({method:'POST',pathname:base,body:{planRevisionId:ids.base,productionDecisionHash:productionHash(h.f.source.document.production)},idempotencyKey:'api-candidate'},{...dependencies,plan:async()=>{throw new Error('Mutable current source must not be read on exact key replay.');}});assert.equal(replay.status,200);assert.equal(replay.body.reused,true);
 await assert.rejects(dispatchProductionStageRoute({method:'POST',pathname:base,body:{planRevisionId:ids.base,productionDecisionHash:productionHash(h.f.source.document.production),graph:{}},idempotencyKey:'client-graph'},dependencies),error=>error.code==='invalid_production_stage_request');
 await assert.rejects(dispatchProductionStageRoute({method:'POST',pathname:base,body:{planRevisionId:stableUuid('stale-api'),productionDecisionHash:productionHash(h.f.source.document.production)},idempotencyKey:'stale'},dependencies),error=>error.code==='production_stage_stale');
 assert.equal(await dispatchProductionStageRoute({method:'GET',pathname:'/unrelated'}),null);
});

test('private Blob store distinguishes confirmed absence from outage and rejects truncated bodies',async()=>{
 const key=stableUuid('blob-stage'),song=ids.song;
 for(const error of [Object.assign(new Error('permission'),{statusCode:403}),Object.assign(new Error('container missing'),{statusCode:404,code:'ContainerNotFound'}),new Error('outage')]){
  const store=createProductionStageStore({containerClient:{getBlockBlobClient(){return {download:async()=>{throw error;}};}}});await assert.rejects(store.readVersioned(song,key),value=>value===error);
 }
 const absent=createProductionStageStore({containerClient:{getBlockBlobClient(){return {download:async()=>{throw Object.assign(new Error('absent'),{statusCode:404,code:'BlobNotFound'});}};}}});assert.equal(await absent.readVersioned(song,key),null);
 const truncated=createProductionStageStore({containerClient:{getBlockBlobClient(){return {download:async()=>({etag:'x',contentLength:3,readableStreamBody:Readable.from([Buffer.from('{}')])})};}}});await assert.rejects(truncated.readVersioned(song,key),/Incomplete/);
});

test('production Blob conditional writes admit one creator and one updater for an exact etag',async()=>{
 const blobs=new Map();let version=0;
 const store=createProductionStageStore({containerClient:{getBlockBlobClient(name){return {
  async uploadData(bytes,{conditions}){const old=blobs.get(name);if(conditions.ifNoneMatch==='*'?Boolean(old):old?.etag!==conditions.ifMatch)throw Object.assign(new Error('CAS conflict'),{statusCode:412,code:'ConditionNotMet'});blobs.set(name,{bytes:Buffer.from(bytes),etag:`v${++version}`});},
  async download(){const saved=blobs.get(name);if(!saved)throw Object.assign(new Error('absent'),{statusCode:404,code:'BlobNotFound'});return {etag:saved.etag,contentLength:saved.bytes.length,readableStreamBody:Readable.from([saved.bytes])};}
 };}}});
 const id=stableUuid('blob-cas-candidate'),created=await Promise.all([store.compareAndSwap(ids.song,id,null,{version:1}),store.compareAndSwap(ids.song,id,null,{version:2})]);assert.deepEqual(created,[true,false]);
 const before=await store.readVersioned(ids.song,id);assert.deepEqual(before.value,{version:1});assert(await store.compareAndSwap(ids.song,id,before.etag,{version:3}));assert.equal(await store.compareAndSwap(ids.song,id,before.etag,{version:4}),false);assert.deepEqual((await store.readVersioned(ids.song,id)).value,{version:3});
});

test('configured source preflight checks actual same-Song source rows in a serializable transaction',async()=>{
 const f=await fixture(),reference=f.source.references[0];let committed=0,rolledBack=0,linked=true;
 class Transaction{async begin(level){assert.equal(level,'serializable');}async commit(){committed++;}async rollback(){rolledBack++;}}
 class Request{input(){return this;}async query(statement){
  if(statement.startsWith('SELECT p.CurrentRevisionId'))return {recordset:[{CurrentRevisionId:ids.base,DocumentJson:stableJson(f.source.document)}]};
  if(statement.startsWith('SELECT r.ReferenceId')){const {id,contentHash,createdAt,...snapshot}=reference;return {recordset:[{ReferenceId:id,ContentHash:contentHash,SnapshotJson:stableJson(snapshot),CreatedAt:createdAt}]};}
  if(statement.includes('OPENJSON(@sources)'))return {recordset:[{ReferenceId:reference.id,AssetId:reference.assetId,IsLinked:linked,AssetSha256:reference.sha256,ByteCount:reference.byteCount,ContentType:'audio/wav',DecodedSampleRateHz:reference.sampleRateHz,DecodedSampleCount:Number(reference.endSample)}]};
  throw new Error(`Unexpected admission SQL: ${statement}`);
 }}
 const options={database:async fn=>fn({}),Sql:{Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'',NVarChar:()=>'',MAX:-1}};
 assert.equal(await assertProductionStageAdmission({source:f.source},options),true);assert.equal(committed,1);
 linked=false;await assert.rejects(assertProductionStageAdmission({source:f.source},options),error=>error.code==='production_source_changed');assert.equal(committed,1);assert.equal(rolledBack,1);
});

test('transaction gate pins exact source revision, corrected reference set and candidate document',async t=>{
 const h=await harness(t),ready=await h.service.run(ids.song,h.id),references=h.f.source.references;
 class Request{input(){return this;}async query(sql){assert(sql.includes('UPDLOCK,HOLDLOCK'));return {recordset:references.map(({id,contentHash,createdAt,...snapshot})=>({ReferenceId:id,ContentHash:contentHash,SnapshotJson:stableJson(snapshot),CreatedAt:createdAt}))};}}
 // No claims in this focused query test; source ownership is covered by the
 // repository publication suite and source adapter integration tests.
 const source={...h.f.source,references:[]},graph={...ready.graph},candidateManifest=ready.candidate;
 await assert.rejects(assertProductionStagesInTransaction({tx:{},Sql:{Request,UniqueIdentifier:''},currentPlan:{currentRevision:h.current},document:candidateManifest.document,songId:ids.song,source,graph,candidateManifest}),error=>error.code==='production_stage_stale');
 await assert.rejects(assertProductionStagesInTransaction({tx:{},Sql:{Request,UniqueIdentifier:''},currentPlan:{currentRevision:{...h.current,id:stableUuid('different-root')}},document:candidateManifest.document,songId:ids.song,source:h.f.source,graph,candidateManifest}),error=>error.code==='production_stage_stale');
});
