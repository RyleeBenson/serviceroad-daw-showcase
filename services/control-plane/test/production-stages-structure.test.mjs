import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {productionStageFixture} from './fixtures/production-stage-fixture.mjs';
import {createSongPlanTransactionTransport} from './fixtures/song-plan-transaction-transport.mjs';
import {operation} from './fixtures/production-fixture.mjs';
import {stableUuid} from '../src/domain.mjs';
import {productionHash,createProductionBinding} from '../src/production-decision.mjs';
import {createProductionStageStore} from '../src/production-stage-store.mjs';
import {createProductionStages} from '../src/production-stage-core.mjs';
import {createProductionStageExecutors,finalizeProductionStages} from '../src/production-stage-adapters.mjs';
import {assertProductionStageAdmission,assertProductionStagesInTransaction} from '../src/production-stage-repository.mjs';
import {appendSongPlanRevision,getSongPlanPublication} from '../src/song-plan-repository.mjs';
import {buildSongRootDependencies} from '../src/song-root-dependencies.mjs';
import {createSongProtection} from '../src/song-protections.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';

const structuralCommand={type:'edit_rational_structure',action:'insert',sourceOccurrenceId:'verse-a',targetOccurrenceId:'refrain-b',newOccurrenceId:'verse-copy',occurrenceOrder:[],repeatCount:1,transitionIntent:'Continue the written material.',endingIntent:'Finish and stop.'};
async function fixture({anchors=false,locked=false,reverse=false,eventEdit=false}={}){
 const f=await productionStageFixture(),arrangement=structuredClone(f.source.document.arrangement);
 delete f.source.document.production;if(!anchors)delete f.source.document.arrangement;
 if(locked)f.source.document.protections={schemaVersion:1,entries:[createSongProtection(f.source.document,{id:stableUuid('stage-structure-lock'),class:'effective_timing',scope:{occurrenceId:'refrain-b',partId:'guitar'},sampleRateHz:48000})]};
 f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document,authorities:f.source.document.composition.parts.map(part=>({target:{kind:'part',id:part.id},mode:'score_authoritative',bounds:null}))});
 f.decision.binding=createProductionBinding(f.source);const binding=f.decision.binding;
 f.decision.intent.hardRequirements=[{id:'form',capability:'canonical_composition',description:'Insert the written verse.'},{id:'recording',capability:'original_audio_placement',description:'Place the original afterward.'}];
 const sourceOperation=f.decision.operations[0];
 f.decision.operations=[operation('edit_composition',{id:'score:structure',requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:3,baseRevisionId:f.source.baseRevisionId,planHash:binding.planHash,compositionHash:binding.compositionHash,commands:[structuredClone(structuralCommand)]}}),
  {...sourceOperation,id:'source:place',dependencies:['score:structure'],kind:'place_original_audio',requiredCapabilities:['original_audio_placement'],parameters:{operations:[{id:stableUuid('structure-add-track'),type:'add_track',track:arrangement.tracks[0]},{id:stableUuid('structure-add-clip'),type:'place_clip',clip:{...arrangement.clips[0],timelineStartFrame:24000}}]}}];
 if(eventEdit){const pitch=operation('edit_composition',{id:'score:pitch',dependencies:['score:structure'],compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:f.source.baseRevisionId,planHash:binding.planHash,compositionHash:binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}});f.decision.operations[1].dependencies=[pitch.id];f.decision.operations.splice(1,0,pitch);}
 if(reverse){f.decision.operations[1].dependencies=[];f.decision.operations[0].dependencies=[f.decision.operations[1].id];}
 f.source.document.production=structuredClone(f.decision);f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document,authorities:f.source.document.rootDependencies.authorities});
 return f;
}
async function harness(t,options={}){
 const f=await fixture(options),transport=createSongPlanTransactionTransport(f.source),directory=await mkdtemp(path.join(tmpdir(),'stage-structure-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const executors=createProductionStageExecutors();let executions=0;
 for(const [kind,adapter]of executors)executors.set(kind,{...adapter,execute:context=>{executions++;if(options.failSource&&kind==='place_original_audio')throw new Error('Injected mandatory source failure');return adapter.execute(context);}});
 const make=()=>createProductionStages({store:createProductionStageStore({production:false,rootDirectory:directory}),executors,finalize:finalizeProductionStages,append:(input,options)=>appendSongPlanRevision(input,{...transport.dependencies,...options}),readPublication:input=>getSongPlanPublication(input,transport.dependencies),assertInTransaction:assertProductionStagesInTransaction,admitSource:input=>assertProductionStageAdmission(input,transport.dependencies)});
 return {f,...transport,make,service:make(),get executions(){return executions;}};
}

test('structural then source placement stages reconcile one full root and Keep through the real revision writer',async t=>{
 const h=await harness(t),original=structuredClone(h.f.source.document),created=await h.service.create({source:h.f.source,requestKey:'mixed-structural'});
 assert.equal(created.candidate.phase,'pending',JSON.stringify(created.candidate.graph.blockers));
 const graph=created.candidate.graph;assert.deepEqual(graph.nodes[1].dependencies,['score:structure']);
 assert.equal(graph.nodes[0].capabilityProof.effects[0].targetKind,'structure');
 const ready=await h.service.run(h.f.source.songId,created.candidate.id);assert.equal(ready.phase,'editable_ready');
 assert.deepEqual(h.readPlan().currentRevision.document,original);assert.equal(h.pool.state.revisions.length,1);
 assert.equal(ready.nodes['score:structure'].output.receipt.reconciliation.eventLineage.length,17);
 const candidate=ready.candidate.document;assert.equal(candidate.musicalPlan.occurrences.length,3);assert.equal(candidate.arrangement.clips[0].timelineStartFrame,24000);assert.deepEqual(validateSongPlanDocument(candidate),candidate);
 assert.equal(candidate.composition.lyrics[0].text,original.composition.lyrics[0].text);
 const kept=await h.make().keep(h.f.source.songId,ready.id);assert.equal(kept.candidate.phase,'saved');assert.equal(h.pool.state.revisions.length,2);assert.equal(h.pool.state.publications.length,1);
 assert.deepEqual(kept.plan.publishedRevision.document,candidate);assert.equal((await h.make().keep(h.f.source.songId,ready.id)).reused,true);assert.equal(h.executions,2);
});
for(const options of [{anchors:true},{locked:true}])test(`structural mixed graph rejects unsupported anchors or a saved timing promise: ${JSON.stringify(options)}`,async t=>{
 const h=await harness(t,options),before=productionHash(h.readPlan()),created=await h.service.create({source:h.f.source,requestKey:'blocked'});
 assert.equal(created.candidate.phase,'blocked');assert(created.candidate.graph.blockers.some(item=>/anchor|protected|protection/i.test(item.message)));
 assert.equal((await h.service.run(h.f.source.songId,created.candidate.id)).phase,'blocked');assert.equal(h.executions,0);assert.equal(productionHash(h.readPlan()),before);
});
test('mandatory source failure retains structural output without partially publishing it',async t=>{
 const h=await harness(t,{failSource:true}),created=await h.service.create({source:h.f.source,requestKey:'failed-source'}),ready=await h.service.run(h.f.source.songId,created.candidate.id);
 assert.equal(ready.phase,'outcome_unknown');assert.equal(ready.nodes['score:structure'].status,'verified');assert.equal(ready.candidate,null);assert.equal(h.pool.state.revisions.length,1);assert.equal(h.pool.state.publications.length,0);
 await assert.rejects(h.service.keep(h.f.source.songId,ready.id));assert.equal(h.pool.state.revisions.length,1);
});
test('placing audio before a structural node blocks the entire graph before execution',async t=>{
 const h=await harness(t,{reverse:true});
 const created=await h.service.create({source:h.f.source,requestKey:'bad-order'});assert.equal(created.candidate.phase,'blocked');assert(created.candidate.graph.blockers.some(item=>/anchor policy/.test(item.message)));assert.equal(h.executions,0);
});

test('structural proof survives a subsequent scoped pitch change on the reconciled score before source placement',async t=>{
 const h=await harness(t,{eventEdit:true}),created=await h.service.create({source:h.f.source,requestKey:'structure-pitch-source'});assert.equal(created.candidate.phase,'pending',JSON.stringify(created.candidate.graph.blockers));const ready=await h.service.run(h.f.source.songId,created.candidate.id);assert.equal(ready.phase,'editable_ready');assert.equal(ready.candidate.document.composition.events.find(event=>event.id==='verse-a:entry').midi,49);assert.equal(ready.candidate.document.musicalPlan.occurrences.length,3);const coverage=ready.candidate.outputManifest.capabilityCoverage.find(value=>value.capability==='canonical_composition');assert(coverage.operations.some(value=>value.operationId==='score:structure'));assert(coverage.operations.some(value=>value.operationId==='score:pitch'));assert.equal((await h.service.keep(h.f.source.songId,ready.id)).candidate.phase,'saved');assert.equal(h.pool.state.revisions.length,2);
});

test('395-event structural source retains its complete >64 KiB lineage and executes within the shared structural receipt budget',async t=>{
 const {productionFixture}=await import('./fixtures/production-fixture.mjs');
 const {compileRationalStructureEdit}=await import('../src/rational-composition-structure.mjs');
 const {stableJson}=await import('../src/domain.mjs');
 const f=productionFixture();let document=f.source.document;
 const extend={...structuralCommand,action:'extend',sourceOccurrenceId:null,targetOccurrenceId:'verse-a',newOccurrenceId:null,repeatCount:8};
 document=compileRationalStructureEdit({document,command:extend,baseRevisionId:f.source.baseRevisionId}).afterDocument;
 for(let index=0;index<6;index++)document=compileRationalStructureEdit({document,command:{...structuralCommand,newOccurrenceId:`verse-copy-${index}`},baseRevisionId:f.source.baseRevisionId}).afterDocument;
 assert.equal(document.composition.events.length,395);f.source.document=document;f.decision.binding=createProductionBinding(f.source);
 f.decision.operations=[operation('edit_composition',{id:'structure:medium',requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:3,baseRevisionId:f.source.baseRevisionId,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{...structuralCommand,newOccurrenceId:'verse-copy-final'}]}})];f.source.document.production=structuredClone(f.decision);
 const directory=await mkdtemp(path.join(tmpdir(),'stage-structure-medium-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const service=createProductionStages({store:createProductionStageStore({production:false,rootDirectory:directory}),executors:createProductionStageExecutors(),finalize:finalizeProductionStages});
 const created=await service.create({source:f.source,requestKey:'medium-lineage'});assert.equal(created.candidate.phase,'pending',JSON.stringify(created.candidate.graph.blockers));
 const ready=await service.run(f.source.songId,created.candidate.id);assert.equal(ready.phase,'editable_ready',JSON.stringify(ready.nodes));
 const output=ready.nodes['structure:medium'].output,bytes=Buffer.byteLength(stableJson(output.receipt),'utf8');assert(bytes>64*1024);assert(bytes<=512*1024);assert.equal(output.receipt.reconciliation.eventLineage.length,output.document.composition.events.length);assert(Buffer.byteLength(stableJson(output.document),'utf8')<=512*1024);
 const reopened=createProductionStages({store:createProductionStageStore({production:false,rootDirectory:directory}),executors:createProductionStageExecutors(),finalize:finalizeProductionStages});assert.deepEqual(await reopened.get(f.source.songId,ready.id),ready);
});

test('receipt byte boundaries are deterministic UTF-8, exact at 512 KiB, and preflight rejects an oversized required node before execution',async t=>{
 const {assertProductionStageReceiptBound,PRODUCTION_STAGE_STRUCTURAL_RECEIPT_BYTES:limit}=await import('../src/production-stage-limits.mjs');
 const {stableJson}=await import('../src/domain.mjs');
 const op=operation('edit_composition',{parameters:{schemaVersion:3}}),header=Buffer.byteLength(stableJson({detail:''}),'utf8'),receipt={detail:'x'.repeat(limit-header)};
 assert.equal(assertProductionStageReceiptBound(op,receipt),limit);
 assert.throws(()=>assertProductionStageReceiptBound(op,{detail:receipt.detail+'é'}),error=>error.code==='production_stage_receipt_bound'&&error.details.bytes===limit+2);
 assert.throws(()=>assertProductionStageReceiptBound({...op,parameters:{schemaVersion:2}},receipt),{code:'production_stage_receipt_bound'});
 const h=await harness(t),executors=createProductionStageExecutors(),adapter=executors.get('edit_composition');let executions=0;
 executors.set('edit_composition',{...adapter,preflight(context){const preview=adapter.preflight(context);assertProductionStageReceiptBound(context.operation,{detail:receipt.detail+'x'});return preview;},execute(context){executions++;return adapter.execute(context);}});
 const directory=await mkdtemp(path.join(tmpdir(),'stage-structure-oversize-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const service=createProductionStages({store:createProductionStageStore({production:false,rootDirectory:directory}),executors,finalize:finalizeProductionStages});
 const created=await service.create({source:h.f.source,requestKey:'oversize-receipt'});assert.equal(created.candidate.phase,'blocked');assert(created.candidate.graph.blockers.some(blocker=>blocker.code==='production_stage_receipt_bound'));assert.equal((await service.run(h.f.source.songId,created.candidate.id)).phase,'blocked');assert.equal(executions,0);
});

test('a near-limit source is admitted only as a blocked graph when its structural output would exceed the unchanged 512 KiB document bound',async t=>{
 const {productionFixture}=await import('./fixtures/production-fixture.mjs'),{compileRationalStructureEdit}=await import('../src/rational-composition-structure.mjs'),{stableJson}=await import('../src/domain.mjs');
 const f=productionFixture();let document=compileRationalStructureEdit({document:f.source.document,command:{...structuralCommand,action:'extend',sourceOccurrenceId:null,targetOccurrenceId:'verse-a',newOccurrenceId:null,repeatCount:8},baseRevisionId:f.source.baseRevisionId}).afterDocument;
 for(let index=0;index<21;index++)document=compileRationalStructureEdit({document,command:{...structuralCommand,newOccurrenceId:`verse-copy-${index}`},baseRevisionId:f.source.baseRevisionId}).afterDocument;
 f.source.document=document;f.decision.binding=createProductionBinding(f.source);f.decision.operations=[operation('edit_composition',{id:'structure:too-large',requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:3,baseRevisionId:f.source.baseRevisionId,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{...structuralCommand,newOccurrenceId:'verse-copy-final'}]}})];f.source.document.production=structuredClone(f.decision);
 const sourceBytes=Buffer.byteLength(stableJson(f.source.document),'utf8');assert(sourceBytes>500*1024);assert(sourceBytes<512*1024);
 const directory=await mkdtemp(path.join(tmpdir(),'stage-structure-document-bound-'));t.after(()=>rm(directory,{recursive:true,force:true}));const executors=createProductionStageExecutors(),adapter=executors.get('edit_composition');let executions=0;executors.set('edit_composition',{...adapter,execute(context){executions++;return adapter.execute(context);}});
 const service=createProductionStages({store:createProductionStageStore({production:false,rootDirectory:directory}),executors,finalize:finalizeProductionStages});const created=await service.create({source:f.source,requestKey:'document-bound'});assert.equal(created.candidate.phase,'blocked');assert(created.candidate.graph.blockers.some(value=>value.code==='production_stage_bound'));assert.equal((await service.run(f.source.songId,created.candidate.id)).phase,'blocked');assert.equal(executions,0);
});
