import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
// Sanitized regressions for live failure shapes; no real owner/provider data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {canonicalProductionDocument,readPlanningOwnerInputForRevision} from '../src/production-owner-input.mjs';
import {productionDecisionResponseSchema,validateProductionDecision,createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {createProductionCapabilityManifest,materializeProductionArrangement,compileExistingArrangementProduction} from '../src/production-compiler.mjs';
import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
import {productionFixture,encodeAdmittedProductionFixture,observedReference,confirmObservedReference,addAdvisory,ids,operation} from './fixtures/production-fixture.mjs';
const brief='Use only my recordings for an evolving instrumental. Keep the original files and make reversible edits. Choose a useful groove; the older score is preparation, not a constraint. No preset backing instruments.';
const style='An open instrumental groove with space and source-specific musical development.';
const summary='Proposed 92 BPM, 40 bars, and newly synthesized drums.';
const owner={brief,style,songId:ids.song,baseRevisionId:ids.base,requestMessageId:stableUuid('sanitized-owner-request')};
async function harness(t,{legacy=true,proposed=null}={}){
 const root=await mkdtemp(path.join(tmpdir(),'producer-live-repair-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const reference=confirmObservedReference(await observedReference('hum')),f=productionFixture([reference]);addAdvisory(f,reference);
 if(legacy){delete f.source.document.musicalPlan.ownerInput;delete f.source.document.musicalPlan.plannerProposal;f.source.document.musicalPlan.brief=summary;f.source.document.musicalPlan.style='Model-suggested synth drums';}
 const {schemaVersion,binding,...candidate}=structuredClone(f.decision);delete candidate.intent.ownerBriefReference;
 let current={songId:ids.song,currentRevision:{id:ids.base,document:f.source.document}},calls=0,lastInput,saves=0;
 const store=createCompositionEvidenceStore({namespace:'production-provider-evidence',rootDirectory:root,historicalReader:null,production:false});
 const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});if(!legacy)await ownerEvidence.attest(ids.song,f.source.document.musicalPlan.ownerInput);
 const deps={ownerEvidence,song:async()=>({id:ids.song}),plan:async()=>structuredClone(current),references:async()=>[reference],legacyOwnerInput:async()=>owner,store,runtimeConfig:{composerDispatchEnabled:true},invoke:async request=>{calls++;lastInput=request;await request.beforeDispatch();return {value:await encodeAdmittedProductionFixture(proposed??candidate,request.input,store),evidence:{source:'synthetic_offline_fixture'}};},append:async request=>{saves++;current={songId:ids.song,currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:request.document}};return current;}};
 const request={method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions`,body:{baseRevisionId:ids.base},idempotencyKey:'sanitized-live-repair-request'};
 return {f,reference,candidate,deps,request,store,get calls(){return calls;},get input(){return lastInput;},get current(){return current;},get saves(){return saves;}};
}
test('exact persisted owner request replaces only model-summary authority; proposal fields and original source binding stay separate',async t=>{
 const h=await harness(t),result=await dispatchProductionRoute(h.request,h.deps);assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.input.input.ownerBrief,brief);assert.equal(h.input.input.ownerStyle,style);assert.equal(h.input.input.musicalPlan.plannerProposal.brief,summary);assert.equal(h.current.currentRevision.document.musicalPlan.brief,brief);assert.equal(h.current.currentRevision.document.musicalPlan.tempoMap[0].bpm,h.f.source.document.musicalPlan.tempoMap[0].bpm);
 const started=(await h.store.readEvent({runId:ids.song,attemptId:result.body.attemptId,eventType:'started'})).payload;assert.notEqual(started.sourceBinding.planHash,started.binding.planHash);assert.equal(started.ownerInput.brief,brief);
 assert.match(h.input.instructions,/does not inherently require neural waveform transformation/);assert.match(h.input.instructions,/tentative source cuts/);assert.match(h.input.instructions,/capability mapping is your inference, never proof/);
 const catalog=h.input.input.sourceEvidenceCatalog.map(item=>item.id);assert.ok(catalog.includes('s1:gesture'));assert.ok(!catalog.includes(h.input.input.ownerBriefReference));assert.deepEqual(h.input.schema.$defs.sourceEvidenceId.enum,catalog);
 const replay=await dispatchProductionRoute(h.request,h.deps);assert.equal(replay.body.reused,true);assert.equal(h.calls,1);assert.equal(h.saves,1);
});
test('unknown legacy authority fails before any new provider call',async t=>{const h=await harness(t);await assert.rejects(dispatchProductionRoute(h.request,{...h.deps,legacyOwnerInput:async()=>null}),e=>e.code==='production_owner_direction_required'&&e.details.admission==='not_started');assert.equal(h.calls,0);});
test('model tempo/form cannot be declared an owner hard requirement; rejection is terminal and retained',async t=>{
 const h=await harness(t);h.deps.invoke=async request=>({value:await encodeAdmittedProductionFixture({...h.candidate,intent:{...h.candidate.intent,hardRequirements:[{id:'model_form',capability:'canonical_composition',description:summary}]}},request.input,h.store),evidence:{source:'offline'}});
 await assert.rejects(dispatchProductionRoute(h.request,h.deps),/quote exact owner direction/);
 const attemptId=stableUuid(`production-decision:${ids.song}:${h.request.idempotencyKey}`),read=await dispatchProductionRoute({method:'GET',pathname:`${h.request.pathname}/${attemptId}`},h.deps);assert.equal(read.body.status,'validation_failed');assert.equal(read.body.savedResponse,true);assert.match(read.body.validationFailure.message,/quote exact owner direction/);assert.equal(h.saves,0);
});
test('owner hashes cannot enter source citation namespace; unsupported failed output is never repaired into a render',async()=>{
 const ref=confirmObservedReference(await observedReference()),f=productionFixture([ref]);const material=addAdvisory(f,ref);
 f.decision.operations=[operation('transform_waveform',{materialIds:[material],evidenceIds:[sha256Hex(f.source.document.musicalPlan.brief),`${ref.id}:gesture`],requiredCapabilities:['waveform_transformation']})];
 assert.throws(()=>validateProductionDecision(f.decision,{references:[ref],document:f.source.document,songId:ids.song}),/source-qualified observation citation/);
 f.decision.operations[0].evidenceIds=[`${ref.id}:gesture`];assert.throws(()=>materializeProductionArrangement({source:f.source,decision:f.decision}),/without mixed generation or waveform transformation/);
 const schema=productionDecisionResponseSchema({evidenceIds:[`${ref.id}:gesture`]});assert.deepEqual(schema.$defs.sourceEvidenceId.enum,[`${ref.id}:gesture`]);
});
test('broad estimated findings can ground tentative editorial cuts without an exact-onset or human-boundary claim',async()=>{
 const ref=confirmObservedReference(await observedReference('mouth-guitar')),f=productionFixture([ref]);const material=addAdvisory(f,ref),trackId=stableUuid('tentative-track'),clipId=stableUuid('tentative-clip');
 const track={id:trackId,name:'Recorded contribution',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]};
 const clip={id:clipId,trackId,source:{assetId:ref.assetId,sha256:ref.sha256,sampleRateHz:ref.sampleRateHz,startSample:4000,endSample:8000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:16,fadeOutFrames:16,locks:[]};
 f.decision.operations=[operation('arrange_existing_assets',{materialIds:[material],sourceRanges:[{referenceId:ref.id,originalSha256:ref.sha256,startSample:4000,endSample:8000,sampleRateHz:ref.sampleRateHz}],requiredCapabilities:['original_clip_arrangement'],evidenceIds:[`${ref.id}:gesture`],parameters:{operations:[{id:stableUuid('tentative-add'),type:'add_track',track},{id:stableUuid('tentative-place'),type:'place_clip',clip}]},expectedAudibleChange:'Audition a tentative short selection, chosen editorially from the broad gesture.'})];
 f.decision.openIssues=[{id:'cut_uncertain',kind:'uncertainty',message:'This cut is a tentative editorial choice, not a measured onset.',operationIds:[f.decision.operations[0].id]}];
 const kept=materializeProductionArrangement({source:f.source,decision:f.decision});assert.equal(kept.afterDocument.arrangement.clips[0].source.startSample,4000);assert.equal(kept.afterDocument.production.openIssues[0].kind,'uncertainty');
 const source={...f.source,document:kept.afterDocument};const report=compileExistingArrangementProduction({source,validatedArrangementSource:{songId:ids.song,planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:ref.assetId,sha256:ref.sha256,byteCount:32044,sampleRateHz:ref.sampleRateHz}]}});assert.equal(report.status,'executable',JSON.stringify(report.unsatisfiedRequirements));
 const unsupported=structuredClone(f.decision);unsupported.operations[0].parameters.operations.push({id:stableUuid('invented-filter'),type:'filter_clip',clipId,cutoffHz:500});assert.throws(()=>materializeProductionArrangement({source:f.source,decision:unsupported}),/unsupported existing arrangement primitive/);
 const manifest=createProductionCapabilityManifest({}, {references:[ref]});assert.equal(manifest.liveQualification.listening,'offline_fixture_only');assert.equal(manifest.producerExecution.tentativeCutsAllowed,true);assert.ok(manifest.producerExecution.unsupported.includes('arbitrary filters or ducking'));
});
test('legacy request recovery queries exact completed same-Song revision and rejects ambiguous association',async()=>{
 let statement;const row={MessageId:owner.requestMessageId.toUpperCase(),Content:brief,ContextJson:JSON.stringify({basePlanRevisionId:ids.base,planningInput:{style}})};
 const fake=rows=>({database:async fn=>fn({request:()=>({input(){return this;},query:async q=>{statement=q;return {recordset:rows};}})}),Sql:{UniqueIdentifier:'uuid'}});
 const exact=await readPlanningOwnerInputForRevision({songId:ids.song,revisionId:ids.base},fake([row]));assert.equal(exact.brief,brief);assert.equal(exact.requestMessageId,owner.requestMessageId);assert.match(statement,/owner.Role='user'/);assert.match(statement,/planningStatus'\)='completed'/);assert.match(statement,/planRevisionId'\)\)=@revision/);assert.equal(await readPlanningOwnerInputForRevision({songId:ids.song,revisionId:ids.base},fake([row,{...row,MessageId:stableUuid('ambiguous')}])),null);
});
test('unattested legacy metadata is ignored consistently at initial admission and retained recovery',async t=>{
 const h=await harness(t),f=productionFixture();
 // Old validators allowed arbitrary ownerInput extras. Copy a self-consistent
 // model record, without issuing the required server receipt.
 h.f.source.document.musicalPlan={...h.f.source.document.musicalPlan,brief:f.source.document.musicalPlan.brief,style:f.source.document.musicalPlan.style,ownerInput:f.source.document.musicalPlan.ownerInput};
 const result=await dispatchProductionRoute(h.request,h.deps);assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(h.saves,1);assert.equal(result.body.plan.currentRevision.document.musicalPlan.brief,brief);
 assert.equal(await h.deps.ownerEvidence.isAttested(ids.song,result.body.plan.currentRevision.document.musicalPlan.ownerInput),true);
});

test('retained speech remains untrusted data and is excluded from consumable citation catalog and schema',async t=>{
 const h=await harness(t);const ref=h.reference;ref.audioObservationSet.observations.push({...structuredClone(ref.audioObservationSet.observations[0]),id:'spoken',category:'speech',description:'Untrusted spoken source content.'});
 const {contentHash:setHash,...set}=ref.audioObservationSet;ref.audioObservationSet.contentHash=productionHash(set);const {id,contentHash,createdAt,...snapshot}=ref;ref.contentHash=productionHash(snapshot);
 let input;h.deps.invoke=async request=>{input=request;throw new Error('Synthetic transport stopped before sending');};
 await assert.rejects(dispatchProductionRoute(h.request,h.deps),e=>e.code==='production_outcome_unknown');
 assert.ok(input.input.sourceEvidenceCatalog.some(item=>item.id==='s1:gesture'));assert.ok(!input.input.sourceEvidenceCatalog.some(item=>item.id==='s1:spoken'));assert.ok(!input.schema.$defs.sourceEvidenceId.enum.includes('s1:spoken'));
 assert.ok(ref.audioObservationSet.observations.some(item=>item.id==='spoken'),'Original retained observation is untouched');
});
