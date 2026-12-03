// Synthetic integration regressions. No provider, database, Blob or renderer calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import {materializeProductionArrangement,compileExistingArrangementProduction} from '../src/production-compiler.mjs';
import {createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {stableUuid} from '../src/domain.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {productionFixture,encodeAdmittedProductionFixture,observedReference,confirmObservedReference,addAdvisory,ids,operation} from './fixtures/production-fixture.mjs';

async function harness(t,{composition=false,targets=[],largeScore=false,cleanup=false,transcriptionDisposition=null,misattributeCleanup=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'production-source-targets-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const reference=confirmObservedReference(await observedReference('mouth-guitar')),f=productionFixture([reference]);
 if(!composition){delete f.source.document.composition;f.source.document.schemaVersion=1;}
 const references=[reference];
 if(largeScore){
  const score=f.source.document.composition,rest=score.events.find(e=>e.id==='verse-a:drum-rest');
  const q=(n,d)=>{let a=n,b=d;while(b)[a,b]=[b,a%b];return {n:n/a,d:d/a};};
  score.events=score.events.filter(e=>e.id!==rest.id).concat(Array.from({length:1024},(_,i)=>({...rest,id:i?`verse-a:fragment-${i}`:rest.id,startBeat:q(i,256),durationBeats:{n:1,d:256}}))).sort((a,b)=>a.startBeat.n/a.startBeat.d-b.startBeat.n/b.startBeat.d);
 }
 const materialId=addAdvisory(f,reference),trackId=stableUuid('independent-source-target-track'),clipId=stableUuid('independent-source-target-clip');
 f.decision.operations=[operation('arrange_existing_assets',{id:'source_sequence',materialIds:[materialId],compositionTargets:targets,sourceRanges:[{referenceId:reference.id,originalSha256:reference.sha256,startSample:2000,endSample:4000,sampleRateHz:reference.sampleRateHz}],parameters:{operations:[
  {id:stableUuid('independent-source-target-add'),type:'add_track',track:{id:trackId,name:'Recorded phrase',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}},
  {id:stableUuid('independent-source-target-place'),type:'place_clip',clip:{id:clipId,trackId,source:{assetId:reference.assetId,sha256:reference.sha256,sampleRateHz:reference.sampleRateHz,startSample:2000,endSample:4000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:-6,pan:0,fadeInFrames:16,fadeOutFrames:16,locks:[]}},
  {id:stableUuid('independent-source-target-repeat'),type:'duplicate_clip',clipId,newClipId:stableUuid('independent-source-target-repeat-clip'),timelineStartFrame:16000}
 ]},requiredCapabilities:['original_clip_arrangement'],evidenceIds:[`${reference.id}:gesture`]})];
 if(transcriptionDisposition!==null){
  const snapshot={kind:'confirmed_transcription',songId:ids.song,reviewState:'confirmed',intendedRole:'Optional historical notation guidance.',text:'Retain as separate editable notation.'};
  const transcription={...snapshot,id:stableUuid('independent-selected-transcription'),contentHash:productionHash(snapshot)};references.push(transcription);
  if(transcriptionDisposition!=='missing'){
   f.decision.materials.push({id:'historical_notation',sourceReferences:[{referenceId:transcription.id,contentHash:transcription.contentHash}],observationIds:[],roleProposal:'Separate notation context.',intentOrigin:'inference',preserveDimensions:[],changeDimensions:[],uncertainDimensions:[],omittedReason:transcriptionDisposition==='omitted'?'This audition uses the original recording directly; do not consume historical notation.':null});
   if(transcriptionDisposition==='guidance')f.decision.operations[0].materialIds.push('historical_notation');
  }
 }
 if(cleanup){
  const oldTrack=stableUuid('independent-cleanup-track'),oldClip=stableUuid('independent-cleanup-clip');
  f.source.document.arrangement={schemaVersion:1,id:stableUuid('independent-initial-arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:oldTrack,name:'Prior workflow check',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:oldClip,trackId:oldTrack,source:{assetId:reference.assetId,sha256:reference.sha256,sampleRateHz:reference.sampleRateHz,startSample:2000,endSample:4000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
  f.decision.operations[0].dependencies=['cleanup'];
  f.decision.operations.unshift(operation('arrange_existing_assets',{id:'cleanup',materialIds:misattributeCleanup?[materialId]:[],parameters:{operations:[{id:stableUuid('independent-cleanup-remove'),type:'remove_clip',clipId:oldClip},{id:stableUuid('independent-cleanup-rename'),type:'set_track',trackId:oldTrack,patch:{name:'Original retained, test clip removed'}}]},requiredCapabilities:['original_clip_arrangement']}));
 }
 f.source.references=references;validateSongPlanDocument(f.source.document);
 f.decision.binding=createProductionBinding(f.source);
 const {schemaVersion,binding,...candidate}=structuredClone(f.decision);delete candidate.intent.ownerBriefReference;
 const store=createCompositionEvidenceStore({namespace:'production-provider-evidence',rootDirectory:path.join(root,'producer'),production:false,historicalReader:null});
 const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});
 await ownerEvidence.attest(ids.song,f.source.document.musicalPlan.ownerInput);
 const key='independent-source-target-integration',attemptId=stableUuid(`production-decision:${ids.song}:${key}`),scope={runId:ids.song,attemptId};
 let providerInput;
 let current={songId:ids.song,currentRevision:{id:ids.base,document:structuredClone(f.source.document)}},calls=0,saves=0,raw,schema;
 const deps={store,ownerEvidence,song:async()=>({id:ids.song}),references:async()=>references,plan:async()=>structuredClone(current),runtimeConfig:{composerDispatchEnabled:true},invoke:async request=>{
  calls++;await request.beforeDispatch();schema=request.schema;providerInput=request.input;raw=await encodeAdmittedProductionFixture(candidate,request.input,store);return {value:raw,evidence:{source:'synthetic_offline_fixture'}};
 },append:async request=>{saves++;current={songId:ids.song,currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:request.document}};return current;}};
 const post=()=>dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions`,body:{baseRevisionId:ids.base},idempotencyKey:key},deps);
 const recover=()=>dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions/${attemptId}/recover`},deps);
 return {f,reference,post,recover,store,scope,get calls(){return calls;},get saves(){return saves;},get raw(){return raw;},get schema(){return schema;},get providerInput(){return providerInput;},get current(){return current;}};
}

test('source-only production without a score reaches review and exact source materialization',async t=>{
 const h=await harness(t),before=structuredClone(h.f.source),result=await h.post();
 assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);
 assert.equal(result.body.decision.binding.compositionHash,null);assert.deepEqual(result.body.decision.operations[0].compositionTargets,[]);
 assert.equal(h.current.currentRevision.document.arrangement,undefined,'Prepare must not perform Keep');
 assert.equal(h.current.currentRevision.document.composition,undefined,'No canonical score may be invented for source assembly');
 const applied=materializeProductionArrangement({decision:result.body.decision,source:h.f.source});
 assert.deepEqual(h.f.source,before);assert.equal(applied.afterDocument.arrangement.clips.length,2);assert.equal(applied.afterDocument.composition,undefined);
 const source={...h.f.source,document:applied.afterDocument};
 const report=compileExistingArrangementProduction({source,validatedArrangementSource:{songId:ids.song,planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:h.reference.assetId,sha256:h.reference.sha256,byteCount:32044,sampleRateHz:h.reference.sampleRateHz}]}});
 assert.equal(report.status,'executable',JSON.stringify(report.unsatisfiedRequirements));
 assert.equal(report.operations[0].conditioningKind,'literal_audio_assembly');
 assert.equal((await h.recover()).body.reused,true);assert.equal(h.calls,1);assert.equal(h.saves,1);
});

test('source arrangement keeps an unrelated existing score intact and does not need score targets',async t=>{
 const h=await harness(t,{composition:true}),composition=structuredClone(h.f.source.document.composition),result=await h.post();
 assert.equal(result.status,201);assert.deepEqual(h.current.currentRevision.document.composition,composition);
 const applied=materializeProductionArrangement({decision:result.body.decision,source:h.f.source});
 assert.deepEqual(applied.afterDocument.composition,composition);assert.deepEqual(applied.afterDocument.production.operations[0].compositionTargets,[]);
 assert.equal(applied.afterDocument.production.application.originalDecisionHash,productionHash(result.body.decision));
});

for(const target of ['Introductory recording, returning later as a response.','invented_event','vocal','verse-a'])test(`unresolved source composition target is retained without coercion: ${target}`,async t=>{
 const h=await harness(t,{composition:true,targets:[target]});
 await assert.rejects(h.post(),error=>/production/.test(error.code)&&/compositionTargets|composition target/i.test(error.message));
 assert.equal(h.saves,0);assert.equal(h.calls,1);
 const raw=(await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload.value;
 assert.deepEqual(raw,h.raw);assert.deepEqual(raw.operations[0].compositionTargets,[target]);
 for(const eventType of ['completed','candidate_validation','admission'])assert.equal(await h.store.readEvent({...h.scope,eventType}),null,eventType);
 await assert.rejects(h.recover(),error=>/production/.test(error.code)&&/compositionTargets|composition target/i.test(error.message));
 assert.equal(h.calls,1,'Recovery cannot purchase a replacement inference');assert.equal(h.saves,0);
 assert.deepEqual((await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload.value,raw);
});

for(const disposition of ['omitted','guidance'])test(`fresh source sequence combines cleanup and explicit transcription ${disposition}`,async t=>{
 const h=await harness(t,{cleanup:true,transcriptionDisposition:disposition}),before=structuredClone(h.f.source),result=await h.post();
 assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);
 assert.equal(result.body.decision.materials.length,2);assert.deepEqual(result.body.decision.operations[0].materialIds,[]);assert.deepEqual(result.body.decision.operations[0].sourceRanges,[]);
 const applied=materializeProductionArrangement({decision:result.body.decision,source:h.f.source});
 assert.deepEqual(h.f.source,before);assert.equal(applied.afterDocument.arrangement.clips.length,2);assert.equal(applied.afterDocument.arrangement.tracks[0].name,'Original retained, test clip removed');
 const source={...h.f.source,document:applied.afterDocument};
 const report=compileExistingArrangementProduction({source,validatedArrangementSource:{songId:ids.song,planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:h.reference.assetId,sha256:h.reference.sha256,byteCount:32044,sampleRateHz:h.reference.sampleRateHz}]}});
 assert.equal(report.status,'executable',JSON.stringify(report.unsatisfiedRequirements));
 assert.equal(report.operations[0].consumedSourceHashes.length,0,'Cleanup does not pretend to consume source audio');
 assert.equal(report.operations[1].consumedSourceHashes.length,1);
});

test('fresh cleanup cannot hide a missing selected transcription disposition',async t=>{
 const h=await harness(t,{cleanup:true,transcriptionDisposition:'missing'});
 await assert.rejects(h.post(),error=>error.code==='invalid_production_decision'&&/declared contribution or explicit omittedReason/.test(error.message));
 assert.equal(h.saves,0);assert.equal(await h.store.readEvent({...h.scope,eventType:'completed'}),null);
});

test('fresh cleanup cannot claim material consumption without an exact interval',async t=>{
 const h=await harness(t,{cleanup:true,transcriptionDisposition:'omitted',misattributeCleanup:true});
 await assert.rejects(h.post(),error=>error.code==='production_arrangement_graph_invalid'&&error.details.issues.some(i=>i.operationId==='o1'&&i.missingCapability==='explicit_source_range'));
 assert.equal(h.saves,0);assert.equal(await h.store.readEvent({...h.scope,eventType:'completed'}),null);
});

test('source-only admission retains over 1000 historical events without enum-budget rejection or truncation',async t=>{
 const h=await harness(t,{composition:true,largeScore:true}),before=structuredClone(h.f.source.document.composition),result=await h.post();
 assert.ok(before.events.length>1000);assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);
 assert.deepEqual(h.current.currentRevision.document.composition,before);assert.deepEqual(h.providerInput.composition,before);
 assert.deepEqual(new Set(h.providerInput.compositionCatalog.eventIds),new Set(before.events.map(e=>e.id)));
 const count=value=>value&&typeof value==='object'?(Array.isArray(value.enum)?value.enum.length:0)+Object.entries(value).filter(([k])=>k!=='enum').reduce((n,[,v])=>n+count(v),0):0;
 assert.ok(count(h.schema)<=1000);assert.equal(h.schema.$defs?.compositionEventId,undefined);
 const applied=materializeProductionArrangement({decision:result.body.decision,source:h.f.source});assert.deepEqual(applied.afterDocument.composition,before);
});
