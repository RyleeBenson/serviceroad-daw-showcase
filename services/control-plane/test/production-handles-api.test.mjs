import {audioPerceptionFixture} from './fixtures/audio-perception-fixtures.mjs';
// Synthetic protocol regressions. These are not fresh model or musical-success evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {validateProductionCandidateForAdmission} from '../src/production-api.mjs';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import {compileExistingArrangementProduction,materializeProductionArrangement} from '../src/production-compiler.mjs';
import {productionFixture,encodeAdmittedProductionFixture,observedReference,confirmObservedReference,addAdvisory,ids,operation} from './fixtures/production-fixture.mjs';
import {stableUuid,stableJson,sha256Hex} from '../src/domain.mjs';
const digest=v=>sha256Hex(stableJson(v));
async function fixture(t,mutate=x=>x){
 const root=await mkdtemp(path.join(tmpdir(),'production-handles-api-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const ref=confirmObservedReference(await observedReference('mouth-guitar')),f=productionFixture([ref]),material=addAdvisory(f,ref),trackId=stableUuid('handle-new-track'),clipId=stableUuid('handle-new-clip');
 const track={id:trackId,name:'Recorded articulation',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]};
 const clip={id:clipId,trackId,source:{assetId:ref.assetId,sha256:ref.sha256,sampleRateHz:ref.sampleRateHz,startSample:2000,endSample:4000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:-6,pan:0,fadeInFrames:16,fadeOutFrames:16,locks:[]};
 const edits=[{id:stableUuid('handle-edit-add'),type:'add_track',track},{id:stableUuid('handle-edit-place'),type:'place_clip',clip},{id:stableUuid('handle-edit-repeat'),type:'duplicate_clip',clipId,newClipId:stableUuid('handle-new-repeat'),timelineStartFrame:18000}];
 f.decision.operations=[operation('arrange_existing_assets',{id:'arrange',materialIds:[material],sourceRanges:[{referenceId:ref.id,originalSha256:ref.sha256,startSample:2000,endSample:4000,sampleRateHz:ref.sampleRateHz}],parameters:{operations:edits},evidenceIds:[`${ref.id}:gesture`],requiredCapabilities:['original_clip_arrangement']})];
 f.decision.intent.hardRequirements=[{id:'retain_source',capability:'original_clip_arrangement',description:`"${f.source.document.musicalPlan.brief}"`}];
 f.decision.intent.softGoals=['Find a useful groove; aesthetic fit needs listening review.'];
 f.decision.alternatives=[{musicalQuestion:'Would more space improve the repeated articulation?',changedDecisions:['arrange'],retainedDecisions:[material]}];
 f.decision.openIssues=[{id:'optional_grid',kind:'uncertainty',message:'Advisory: grid labels remain unchanged; exact frame placement is available.',operationIds:['arrange']}];
 const {schemaVersion,binding,...candidate}=structuredClone(f.decision);delete candidate.intent.ownerBriefReference;
 const store=createCompositionEvidenceStore({namespace:'production-provider-evidence',rootDirectory:path.join(root,'response'),production:false,historicalReader:null}),ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});await ownerEvidence.attest(ids.song,f.source.document.musicalPlan.ownerInput);
 const key='new-handle-contract',attemptId=stableUuid(`production-decision:${ids.song}:${key}`),scope={runId:ids.song,attemptId};let current={songId:ids.song,currentRevision:{id:ids.base,document:f.source.document}},calls=0,saves=0,request,raw;
 const deps={song:async()=>({id:ids.song}),plan:async()=>structuredClone(current),references:async()=>[ref],store,ownerEvidence,runtimeConfig:{composerDispatchEnabled:true},invoke:async value=>{calls++;request=value;await value.beforeDispatch();raw=mutate(await encodeAdmittedProductionFixture(candidate,value.input,store));return {value:raw,evidence:{synthetic:true,rawResponseText:JSON.stringify(raw)}};},append:async input=>{saves++;current={songId:ids.song,currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:input.document}};return current;}};
 const post=()=>dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions`,body:{baseRevisionId:ids.base},idempotencyKey:key},deps);
 const recover=()=>dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions/${attemptId}/recover`},deps);
 return {f,ref,post,recover,store,scope,deps,get request(){return request;},get raw(){return raw;},get current(){return current;},get calls(){return calls;},get saves(){return saves;}};
}
test('constrained handle response retains raw and expanded forms then validates edits without applying them',async t=>{
 const h=await fixture(t),result=await h.post();assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);
 const start=(await h.store.readEvent({...h.scope,eventType:'started'})).payload,raw=(await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload,expanded=(await h.store.readEvent({...h.scope,eventType:'expanded_candidate'})).payload,completed=(await h.store.readEvent({...h.scope,eventType:'completed'})).payload;
 assert.equal(start.providerContractVersion,2);assert.equal(digest(start.providerInput),start.inputHash);assert.equal(start.providerInput.handleCatalog.mapHash,start.handleMap.contentHash);assert.equal(digest(h.request.schema),start.responseSchemaHash);
 if(process.env.PRODUCTION_SCHEMA_TEST_CAPTURE)await writeFile(process.env.PRODUCTION_SCHEMA_TEST_CAPTURE,JSON.stringify({schema:h.request.schema,value:raw.value}));
 assert.deepEqual(raw.value,h.raw);assert.equal(raw.value.materials[0].sourceReferences[0].sourceHandle,'s1');assert.equal(raw.value.operations[0].parameters.operations[1].clip.source.sha256,undefined);assert.equal(raw.value.operations[0].parameters.operations[1].clip.source.sampleRateHz,undefined);
 assert.equal(expanded.candidate.materials[0].sourceReferences[0].referenceId,h.ref.id);assert.equal(expanded.candidate.operations[0].parameters.operations[1].clip.source.sha256,h.ref.sha256);assert.equal(expanded.expansion.rawCandidateHash,digest(raw.value));
 assert.equal((await h.store.readEvent({...h.scope,eventType:'candidate_validation'})).payload.sourceEditValidation.applied,false);assert.equal((await h.store.readEvent({...h.scope,eventType:'candidate_validation'})).payload.sourceEditValidation.mode,'pure_materialization_only');assert.equal(h.current.currentRevision.document.arrangement,undefined,'Prepare must not perform Keep');
 assert.equal(completed.decision.operations[0].parameters.operations.length,3);assert.deepEqual(completed.decision.alternatives[0].changedDecisions,['o1']);assert.deepEqual(completed.decision.alternatives[0].retainedDecisions,['m1']);
 const schema=h.request.schema,place=schema.properties.operations.items.anyOf.find(o=>o.properties.kind.enum[0]==='arrange_existing_assets').properties.parameters.properties.operations.items.anyOf.find(e=>e.properties.type.enum[0]==='place_clip');
 assert.deepEqual(Object.keys(place.properties.clip.properties.source.properties).sort(),['endSample','sourceHandle','startSample']);assert.deepEqual(schema.$defs.sourceAssetHandle.enum,['s1']);assert.ok(schema.$defs.capabilityId.enum.includes('original_clip_arrangement'));assert.ok(!schema.$defs.capabilityId.enum.includes('source_based_arrangement'));assert.equal(schema.properties.alternatives.items.properties.changedDecisions.items.anyOf[0].$ref,'#/$defs/materialHandle');
 assert.equal((await h.recover()).body.reused,true);assert.equal(h.calls,1);assert.equal(h.saves,1);assert.deepEqual((await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload,raw);
});
test('known handles with an impossible edit sequence fail pure materialization before admission',async t=>{
 const h=await fixture(t,value=>{value.operations[0].parameters.operations.splice(2,0,{id:'e4',type:'remove_clip',clipId:'nc1'});return value;});
 await assert.rejects(h.post(),/clip|Clip/);assert.equal(h.saves,0);assert.ok(await h.store.readEvent({...h.scope,eventType:'raw_response'}));assert.ok(await h.store.readEvent({...h.scope,eventType:'expanded_candidate'}));assert.equal(await h.store.readEvent({...h.scope,eventType:'completed'}),null);assert.equal(await h.store.readEvent({...h.scope,eventType:'admission'}),null);
 await assert.rejects(h.recover(),/clip|Clip/);assert.equal(h.calls,1);assert.equal(h.saves,0);
});
test('invented capabilities and prose alternative references are rejected without rewriting the model response',async t=>{
 for(const [name,mutate,expected] of [['capability',v=>{v.intent.hardRequirements[0].capability='sample_based_arrangement';return v;},'invalid_production_capability'],['alternatives',v=>{v.alternatives[0].changedDecisions=['Change the groove.'];return v;},'invalid_production_handles'],['unknown_track',v=>{v.operations[0].parameters.operations[1].clip.trackId=stableUuid('unrecognized-existing-track-fixture');return v;},'invalid_production_handles']])await t.test(name,async t=>{
  const h=await fixture(t,mutate);await assert.rejects(h.post(),e=>e.code===expected);assert.equal(h.saves,0);assert.deepEqual((await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload.value,h.raw);assert.equal(await h.store.readEvent({...h.scope,eventType:'completed'}),null);
 });
});
test('optional grid notes remain advisory while genuinely required unavailable execution remains blocked',async t=>{
 const h=await fixture(t),result=await h.post(),decision=result.body.decision;
 const source={...h.f.source,document:h.f.source.document},applied=materializeProductionArrangement({decision,source});source.document=applied.afterDocument;
 const validatedArrangementSource={songId:ids.song,planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:h.ref.assetId,sha256:h.ref.sha256,byteCount:audioPerceptionFixture('mouth-guitar',{flat:true,songId:ids.song}).bytes.length,sampleRateHz:h.ref.sampleRateHz}]};
 const advisory=compileExistingArrangementProduction({source,validatedArrangementSource});assert.equal(advisory.status,'executable',JSON.stringify(advisory.unsatisfiedRequirements));
 const required=structuredClone(source);required.document.production.openIssues=[{id:'required_time_stretch',kind:'capability',message:'The requested audible timing needs unsupported independent time stretch.',operationIds:['o1']}];
 const blocked=compileExistingArrangementProduction({source:required,validatedArrangementSource});assert.equal(blocked.status,'capability_blocked');assert.ok(blocked.unsatisfiedRequirements.some(x=>x.missingCapability==='required_time_stretch'));
});
test('audible interval coverage and explicit source omission are checked before the proposal is saved',async t=>{
 for(const [name,mutate,missing] of [['coverage',v=>{v.operations[0].sourceRanges[0].startSample=1600;v.operations[0].sourceRanges[0].endSample=14400;return v;},'source_range_not_placed'],['omission',v=>{v.materials[0].omittedReason='Exclude this source from this audition.';v.operations[0].materialIds=[];return v;},'excluded_source_used']])await t.test(name,async t=>{
  const h=await fixture(t,mutate);await assert.rejects(h.post(),e=>e.code==='production_operation_source_mismatch'||e.code==='invalid_production_decision'&&/sourceRanges/.test(e.message)||e.code==='production_arrangement_graph_invalid'&&e.details.issues.some(issue=>issue.missingCapability===missing));assert.equal(h.saves,0);assert.ok(await h.store.readEvent({...h.scope,eventType:'expanded_candidate'}));assert.equal(await h.store.readEvent({...h.scope,eventType:'completed'}),null);assert.equal(await h.store.readEvent({...h.scope,eventType:'admission'}),null);
 });
});

test('mixed handle proposal is saved intact for review without partial Keep or provider retry',async t=>{
 const h=await fixture(t,value=>{value.operations.push(operation('generate_from_score',{id:'o2'}));return value;});
 const result=await h.post();assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);
 assert.deepEqual(result.body.decision.operations.map(op=>op.kind),['arrange_existing_assets','generate_from_score']);
 assert.equal(h.current.currentRevision.document.arrangement,undefined);assert.equal(result.body.decision.application,undefined);
 const validation=(await h.store.readEvent({...h.scope,eventType:'candidate_validation'})).payload.sourceEditValidation;
 assert.equal(validation.applied,false);assert.deepEqual(validation.validatedOperationIds,['o1']);assert.deepEqual(validation.deferredOperationIds,['o2']);
 assert.deepEqual((await h.store.readEvent({...h.scope,eventType:'raw_response'})).payload.value,h.raw);
 assert.throws(()=>materializeProductionArrangement({decision:result.body.decision,source:h.f.source}),e=>e.code==='production_source_batch_required');
 assert.equal((await h.recover()).body.reused,true);assert.equal(h.calls,1);assert.equal(h.saves,1);
});
