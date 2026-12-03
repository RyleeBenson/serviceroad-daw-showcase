import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {productionFixture,ids,operation,observedReference,confirmObservedReference} from './fixtures/production-fixture.mjs';
import {productionHash,createProductionBinding} from '../src/production-decision.mjs';
import {materializeProductionStageOperation,finalizeProductionStages} from '../src/production-compiler.mjs';
import {createProductionStageStore} from '../src/production-stage-store.mjs';
import {createProductionStages} from '../src/production-stage-core.mjs';
import {createProductionStageExecutors} from '../src/production-stage-adapters.mjs';
import {stableUuid} from '../src/domain.mjs';

const clone=structuredClone;
const requirement=capability=>({id:`require:${capability}`,capability,description:`Keep the requested ${capability} result.`});
function finishFixture(f,requirements=[]){
 f.decision.intent.hardRequirements=requirements.map(requirement);
 f.source.document.production=clone(f.decision);
 return f;
}
function scoreOperation(f){return operation('edit_composition',{id:'score:pitch',compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}});}
function scoreFixture(requirements=['canonical_composition']){
 const f=productionFixture();f.decision.operations=[scoreOperation(f)];return finishFixture(f,requirements);
}
async function sourceFixture({mixed=false,placement=false,requirements=[]}={}){
 const reference=confirmObservedReference(await observedReference('hum')),f=productionFixture([reference]);
 const trackId=stableUuid('capability-track'),clipId=stableUuid('capability-original-clip'),placedId=stableUuid('capability-new-clip');
 f.source.document.arrangement={schemaVersion:1,id:stableUuid('capability-arrangement'),renderSampleRateHz:reference.sampleRateHz,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:trackId,name:'Recorded layer',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:clipId,trackId,source:{assetId:reference.assetId,sha256:reference.sha256,sampleRateHz:reference.sampleRateHz,startSample:Number(reference.startSample),endSample:Number(reference.endSample)},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
 f.decision.binding=createProductionBinding(f.source);
 f.decision.materials=[{id:'source',sourceReferences:[{referenceId:reference.id,contentHash:reference.contentHash}],observationIds:[`${reference.id}:gesture`],roleProposal:'Retain the exact original source.',intentOrigin:'inference',preserveDimensions:['performance_identity'],changeDimensions:[],uncertainDimensions:['pitch_contour']}];
 f.decision.operations=[operation(placement?'place_original_audio':'arrange_existing_assets',{id:'source:edit',materialIds:['source'],requiredCapabilities:[placement?'original_audio_placement':'original_clip_arrangement'],parameters:{operations:[placement?{id:stableUuid('capability-place-command'),type:'duplicate_clip',clipId,newClipId:placedId,timelineStartFrame:16000}:{id:stableUuid('capability-gain-command'),type:'set_clip',clipId,patch:{gainDb:-12}}]},sourceRanges:[{referenceId:reference.id,originalSha256:reference.sha256,startSample:Number(reference.startSample),endSample:Number(reference.endSample),sampleRateHz:reference.sampleRateHz}],evidenceIds:[`${reference.id}:gesture`]})];
 if(mixed)f.decision.operations.push({...scoreOperation(f),dependencies:['source:edit']});
 return {...finishFixture(f,requirements),clipId,placedId,trackId};
}
async function harness(t,f,{registry}={}){
 const directory=await mkdtemp(path.join(tmpdir(),'stage-capabilities-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=createProductionStageStore({production:false,rootDirectory:directory});
 let executions=0;
 const actual=createProductionStageExecutors(),executors=registry?registry(actual):actual;
 const counted=new Map([...executors].map(([kind,adapter])=>[kind,{...adapter,execute(context){executions++;return adapter.execute(context);}}]));
 const options={store,executors:counted,finalize:finalizeProductionStages};
 const service=createProductionStages(options),created=await service.create({source:f.source,requestKey:'bounded-capabilities'});
 return {store,service,options,id:created.candidate.id,created,get executions(){return executions;}};
}
async function alter(h,mutate){const saved=await h.store.readVersioned(ids.song,h.id);mutate(saved.value);assert(await h.store.compareAndSwap(ids.song,h.id,saved.etag,saved.value));}

test('composition-only cannot satisfy original placement, and source-only cannot satisfy canonical composition',async t=>{
 for(const f of [scoreFixture(['canonical_composition','original_audio_placement']),await sourceFixture({requirements:['original_clip_arrangement','canonical_composition']})]){
  const original=clone(f.source.document),h=await harness(t,f);
  assert.equal(h.created.candidate.phase,'blocked');
  assert(h.created.candidate.graph.blockers.some(blocker=>blocker.code==='capability_unavailable'));
  assert.equal((await h.service.run(ids.song,h.id)).phase,'blocked');assert.equal(h.executions,0);assert.deepEqual(f.source.document,original);
  assert.throws(()=>materializeProductionStageOperation({source:f.source,decision:f.decision,operationId:f.decision.operations[0].id,stagedDocument:f.source.document}),error=>error.code==='production_stage_unsupported');
 }
});

test('supported mixed graph covers all requirements with exact command proofs and verified result hashes',async t=>{
 const f=await sourceFixture({mixed:true,placement:true,requirements:['canonical_composition','original_audio_placement','original_clip_arrangement']}),h=await harness(t,f);
 assert.equal(h.created.candidate.phase,'pending',JSON.stringify(h.created.candidate.graph.blockers));
 assert.equal(h.created.candidate.graph.schemaVersion,2);
 const score=h.created.candidate.graph.nodes.find(node=>node.kind==='edit_composition');
 assert.deepEqual(score.adapter.capabilities,['canonical_composition']);
 assert.deepEqual(score.capabilityProof.capabilities,['canonical_composition']);
 const ready=await h.service.run(ids.song,h.id);
 assert.equal(ready.phase,'editable_ready');assert.equal(h.executions,2);
 assert.equal(ready.candidate.document.arrangement.clips.length,2);
 for(const covered of ready.candidate.outputManifest.capabilityCoverage){
  assert(covered.operations.length);
  for(const proof of covered.operations){const node=ready.graph.nodes.find(node=>node.operationId===proof.operationId);assert.equal(proof.proofHash,productionHash(node.capabilityProof));assert.equal(proof.resultHash,ready.nodes[node.operationId].outputHash);}
 }
 assert.deepEqual(await createProductionStages(h.options).get(ids.song,h.id),ready);
});

test('gain, relocation, rename, removal and unchanged clips never establish a new placement',async t=>{
 for(const kind of ['gain','move','rename','remove','unchanged']){
  const f=await sourceFixture({requirements:['original_audio_placement']}),op=f.decision.operations[0];
  op.kind='place_original_audio';op.requiredCapabilities=[];
  const command={id:stableUuid(`capability-${kind}`),...({gain:{type:'set_clip',clipId:f.clipId,patch:{gainDb:-10}},move:{type:'move_clip',clipId:f.clipId,timelineStartFrame:100},rename:{type:'set_track',trackId:f.trackId,patch:{name:'Renamed'}},remove:{type:'remove_clip',clipId:f.clipId},unchanged:{type:'set_clip',clipId:f.clipId,patch:{gainDb:0}}}[kind])};
  op.parameters.operations=[command];if(['rename','remove'].includes(kind)){op.materialIds=[];op.sourceRanges=[];}
  finishFixture(f,['original_audio_placement']);const h=await harness(t,f);
  assert.equal(h.created.candidate.phase,'blocked',kind);assert.equal((await h.service.run(ids.song,h.id)).phase,'blocked');assert.equal(h.executions,0);
 }
});

test('placement commands must introduce an audible original clip that survives subsequent stages',async t=>{
 for(const laterStage of [false,true]){
  const f=await sourceFixture({placement:true,requirements:['original_audio_placement']}),op=f.decision.operations[0];
  const remove={id:stableUuid('capability-remove-new'),type:'remove_clip',clipId:f.placedId};
  if(laterStage)f.decision.operations.push(operation('arrange_existing_assets',{id:'source:erase',dependencies:[op.id],requiredCapabilities:['original_clip_arrangement'],parameters:{operations:[remove]}}));
  else op.parameters.operations.push(remove);
  finishFixture(f,['original_audio_placement']);const h=await harness(t,f);
  assert.equal(h.created.candidate.phase,'blocked');assert.equal(h.executions,0);
 }
 const f=await sourceFixture({placement:true,requirements:['original_audio_placement']});
 f.decision.operations[0].parameters.operations.push({id:stableUuid('capability-mute-new'),type:'set_clip',clipId:f.placedId,patch:{muted:true}});finishFixture(f,['original_audio_placement']);
 assert.equal((await harness(t,f)).created.candidate.phase,'blocked');
});

test('unchanged score commands do not establish canonical composition',async t=>{
 const f=scoreFixture(),target=f.source.document.composition.events.find(event=>event.id==='verse-a:entry');
 f.decision.operations[0].parameters.commands[0].changes[0].midi=target.midi;finishFixture(f,['canonical_composition']);
 const h=await harness(t,f);assert.equal(h.created.candidate.phase,'blocked');assert.equal(h.executions,0);
});

test('a changed note restored by a later stage cannot cover canonical composition against the original root',async t=>{
 const f=scoreFixture(),first=f.decision.operations[0],restore=clone(first);
 restore.id='score:restore';restore.dependencies=[first.id];restore.parameters.commands[0].changes[0].midi=f.source.document.composition.events.find(event=>event.id==='verse-a:entry').midi;
 f.decision.operations.push(restore);finishFixture(f,['canonical_composition']);
 const h=await harness(t,f);assert.equal(h.created.candidate.phase,'blocked');assert(h.created.candidate.graph.blockers.some(blocker=>blocker.code==='capability_unavailable'));assert.equal((await h.service.run(ids.song,h.id)).phase,'blocked');assert.equal(h.executions,0);
 let stagedDocument=f.source.document;const outputs=[];
 for(const op of f.decision.operations){const result=materializeProductionStageOperation({source:f.source,decision:f.decision,operationId:op.id,stagedDocument});stagedDocument=result.afterDocument;outputs.push({operationId:op.id,kind:op.kind,outputHash:productionHash(stagedDocument)});}
 assert.throws(()=>finalizeProductionStages({source:f.source,decision:f.decision,stagedDocument,graphHash:'a'.repeat(64),manifestHash:'b'.repeat(64),outputs}),error=>error.code==='production_stage_capability_unproven');
});

test('removing then restoring an original clip identity proves neither new placement nor a net arrangement edit',async t=>{
 for(const capability of ['original_audio_placement','original_clip_arrangement']){
  const f=await sourceFixture({requirements:[capability]}),original=clone(f.source.document.arrangement.clips[0]),restore=clone(f.decision.operations[0]);
  f.decision.operations[0]=operation('arrange_existing_assets',{id:'source:remove',parameters:{operations:[{id:stableUuid('remove-original-before-restoration'),type:'remove_clip',clipId:f.clipId}]},requiredCapabilities:['original_clip_arrangement']});
  restore.id='source:restore';restore.kind='place_original_audio';restore.dependencies=['source:remove'];restore.requiredCapabilities=['original_audio_placement'];restore.parameters.operations=[{id:stableUuid('restore-original-id'),type:'add_clip',clip:original}];
  f.decision.operations.push(restore);finishFixture(f,[capability]);
  const h=await harness(t,f);assert.equal(h.created.candidate.phase,'blocked',capability);assert.equal((await h.service.run(ids.song,h.id)).phase,'blocked');assert.equal(h.executions,0);
  let stagedDocument=f.source.document;const outputs=[];
  for(const op of f.decision.operations){const result=materializeProductionStageOperation({source:f.source,decision:f.decision,operationId:op.id,stagedDocument});stagedDocument=result.afterDocument;outputs.push({operationId:op.id,kind:op.kind,outputHash:productionHash(stagedDocument)});}
  assert.deepEqual(stagedDocument.arrangement,f.source.document.arrangement);
  assert.throws(()=>finalizeProductionStages({source:f.source,decision:f.decision,stagedDocument,graphHash:'a'.repeat(64),manifestHash:'b'.repeat(64),outputs}),error=>error.code==='production_stage_capability_unproven');
 }
});

test('arrangement UUID matching is case insensitive without rewriting retained source or command hashes',async t=>{
 const f=await sourceFixture({requirements:['original_clip_arrangement']});
 f.source.document.arrangement.tracks[0].id=f.trackId.toUpperCase();f.source.document.arrangement.clips[0].id=f.clipId.toUpperCase();f.source.document.arrangement.clips[0].trackId=f.trackId.toUpperCase();
 f.decision.binding=createProductionBinding(f.source);finishFixture(f,['original_clip_arrangement']);const original=clone(f.source.document),h=await harness(t,f);
 assert.equal(h.created.candidate.phase,'pending',JSON.stringify(h.created.candidate.graph.blockers));
 const ready=await h.service.run(ids.song,h.id);assert.equal(ready.phase,'editable_ready');assert.equal(ready.candidate.document.arrangement.clips[0].gainDb,-12);assert.equal(ready.candidate.document.arrangement.clips[0].id,f.clipId.toUpperCase());assert.deepEqual(f.source.document,original);
 const proof=ready.graph.nodes[0].capabilityProof;assert.equal(proof.operationHash,productionHash(f.decision.operations[0]));assert.equal(proof.inputDocumentHash,productionHash(original));assert.equal(proof.effects[0].targetId,f.clipId);
 const placed=await sourceFixture({placement:true,requirements:['original_audio_placement']});placed.decision.operations[0].parameters.operations[0].newClipId=placed.placedId.toUpperCase();finishFixture(placed,['original_audio_placement']);
 const second=await harness(t,placed);assert.equal(second.created.candidate.phase,'pending');const result=await second.service.run(ids.song,second.id);assert.equal(result.phase,'editable_ready');assert(result.candidate.document.arrangement.clips.some(clip=>clip.id===placed.placedId.toUpperCase()));
});

test('a preflight capability declaration cannot substitute for a result-derived proof',async t=>{
 const f=scoreFixture(),h=await harness(t,f,{registry:map=>{
  const actual=map.get('edit_composition');map.set('edit_composition',{...actual,capabilities:[...actual.capabilities,'original_audio_placement'],preflight(context){const result=clone(actual.preflight(context));result.capabilityProof.capabilities.push('original_audio_placement');return result;}});return map;
 }});
 assert.equal(h.created.candidate.phase,'blocked');assert(h.created.candidate.graph.blockers.some(blocker=>blocker.code==='production_stage_integrity'));assert.equal(h.executions,0);
});

test('execution rejects fabricated result capabilities even when an injected verifier says true',async t=>{
 const h=await harness(t,scoreFixture(),{registry:map=>{const actual=map.get('edit_composition');map.set('edit_composition',{...actual,execute(context){const result=clone(actual.execute(context));result.receipt.capabilityProof.capabilities.push('original_audio_placement');return result;},verify:()=>true});return map;}});
 const failed=await h.service.run(ids.song,h.id);assert.equal(failed.phase,'failed');assert.equal(failed.nodes['score:pitch'].error.code,'production_stage_integrity');assert.equal(failed.candidate,null);
});

test('retained proof and coverage tampering fails despite recomputed container hashes',async t=>{
 for(const change of ['proof','coverage']){
  const h=await harness(t,scoreFixture());
  await alter(h,record=>{
   if(change==='proof')record.graph.nodes[0].capabilityProof.effects[0].afterHash='0'.repeat(64);
   else record.graph.requirementCoverage[0].operations=[];
   if(change==='proof')record.graph.requirementCoverage[0].operations[0].proofHash=productionHash(record.graph.nodes[0].capabilityProof);
   record.graphHash=productionHash(record.graph);
  });
  await assert.rejects(h.service.get(ids.song,h.id),error=>error.code==='production_stage_integrity');assert.equal(h.executions,0);
 }
});

test('retained output capability tampering cannot be recovered as verified',async t=>{
 const h=await harness(t,scoreFixture());await h.service.run(ids.song,h.id);
 await alter(h,record=>{const state=record.nodes['score:pitch'];state.output.receipt.capabilityProof.effects[0].afterHash='0'.repeat(64);state.outputHash=productionHash(state.output);record.candidate=null;record.phase='pending';});
 await assert.rejects(h.service.get(ids.song,h.id),error=>error.code==='production_stage_integrity');
});

test('retained v1 profiles and graphs cannot execute under current capability admission',async t=>{
 for(const legacyGraph of [false,true]){
  const h=await harness(t,scoreFixture());
  await alter(h,record=>{record.graph.nodes[0].adapter.version='1';if(legacyGraph){record.graph.schemaVersion=1;delete record.graph.capabilityProofVersion;delete record.graph.requirementCoverage;delete record.graph.nodes[0].capabilityProof;delete record.graph.nodes[0].adapter.capabilities;}record.graphHash=productionHash(record.graph);});
  await assert.rejects(h.service.run(ids.song,h.id),error=>error.code==='production_stage_adapter_changed');assert.equal(h.executions,0);
 }
});

test('exact already-published readback survives registry change without claiming fresh execution',async t=>{
 const h=await harness(t,scoreFixture()),ready=await h.service.run(ids.song,h.id);let reads=0;
 const executors=new Map([...h.options.executors].map(([kind,adapter])=>[kind,{...adapter,version:'future',preflight(){throw new Error('Historical publication must not be requalified.');},execute(){throw new Error('Historical publication must not execute again.');}}]));
 const publishedRevision={id:stableUuid('capability-historical-publication'),document:ready.candidate.document};
 const service=createProductionStages({...h.options,executors,append(){throw new Error('Already published.');},assertInTransaction(){throw new Error('Already published.');},async readPublication({publication}){reads++;return {publication:{...publication,status:'saved'},publishedRevision,currentRevision:{id:stableUuid('capability-later-edit'),document:{notes:'Later current revision'}}};}});
 const opened=await service.get(ids.song,h.id);assert.equal(opened.phase,'saved');assert.equal(opened.publication.capabilityQualification,'historical_unrequalified');assert.deepEqual(opened.candidate.document,publishedRevision.document);
 const result=await service.keep(ids.song,h.id);assert.equal(result.reused,true);assert.deepEqual(result.plan.publishedRevision,publishedRevision);assert.equal(result.candidate.publication.capabilityQualification,'historical_unrequalified');assert.equal(reads,2);assert.equal(h.executions,1);
});

// Reconstruct the previous stored shape, including its old execution and
// manifest hashes. This exercises history recovery, not a graph-version flag
// pasted onto a current candidate whose internal identities no longer match.
function historicalRecord(record){
 const node=record.graph.nodes[0],state=record.nodes[node.operationId];
 record.graph.schemaVersion=1;delete record.graph.capabilityProofVersion;delete record.graph.requirementCoverage;delete node.capabilityProof;delete node.adapter.capabilities;node.adapter.version='1';
 record.graphHash=productionHash(record.graph);
 const input={schemaVersion:1,graphHash:record.graphHash,operationId:node.operationId,childOperationId:state.output.execution.childOperationId,adapter:node.adapter,sourceHash:record.graph.sourceHash,decisionHash:record.graph.decisionHash,inputDocumentHash:productionHash(record.source.document),parents:[],effectiveRequest:node.effectiveRequest};
 state.inputHash=productionHash(input);state.output.execution={childOperationId:input.childOperationId,inputHash:state.inputHash,adapter:clone(node.adapter)};delete state.output.receipt.capabilityProof;state.outputHash=productionHash(state.output);
 const outputManifest={schemaVersion:1,graphHash:record.graphHash,sourceHash:record.graph.sourceHash,decisionHash:record.graph.decisionHash,outputs:[{operationId:node.operationId,kind:node.kind,outputHash:productionHash(state.output.document)}],verifiedResults:[{operationId:node.operationId,resultHash:state.outputHash}],costAction:'none',audioProduced:false};
 const outputManifestHash=productionHash(outputManifest),document=record.candidate.document;
 document.production.application.graphHash=record.graphHash;document.production.application.manifestHash=outputManifestHash;
 const documentHash=productionHash(document);record.candidate={document,documentHash,outputManifest,outputManifestHash,candidateManifestHash:productionHash({outputManifestHash,documentHash})};
 record.phase='publication_pending';record.arbitration='keep';record.publication={status:'reconciliation_required',revisionId:null};
 return record;
}
test('historical graph GET opens only exact committed publication and permits explicit same-candidate confirmation',async t=>{
 const h=await harness(t,scoreFixture());await h.service.run(ids.song,h.id);await alter(h,historicalRecord);
 const retained=(await h.store.readVersioned(ids.song,h.id)).value;
 const publishedRevision={id:stableUuid('legacy-capability-publication'),document:retained.candidate.document};let reads=0;
 const executors=new Map([...h.options.executors].map(([kind,adapter])=>[kind,{...adapter,preflight(){throw new Error('Do not replay historical adapters.');}}]));
 const service=createProductionStages({...h.options,executors,append(){throw new Error('Do not republish.');},assertInTransaction(){throw new Error('Do not republish.');},async readPublication(){reads++;return {publishedRevision,currentRevision:{id:stableUuid('legacy-later-root'),document:{notes:'Later'}}};}});
 const opened=await service.get(ids.song,h.id);assert.equal(opened.phase,'saved');assert.equal(opened.publication.capabilityQualification,'historical_unrequalified');assert.deepEqual(opened.candidate.document,publishedRevision.document);
 const recovered=await service.keep(ids.song,h.id);assert.equal(recovered.reused,true);assert.deepEqual(recovered.plan.publishedRevision,publishedRevision);assert.equal(reads,2);assert.equal(h.executions,1);
});
test('historical GET cannot promote absent, failed or mismatched publication readback',async t=>{
 const h=await harness(t,scoreFixture());await h.service.run(ids.song,h.id);await alter(h,historicalRecord);
 for(const readPublication of [async()=>null,async()=>{throw new Error('Publication store unavailable.');},async()=>({publishedRevision:{id:stableUuid('wrong-publication'),document:{notes:'Different'}}})]){
  const service=createProductionStages({...h.options,readPublication});
  await assert.rejects(service.get(ids.song,h.id),error=>['production_stage_adapter_changed','production_stage_integrity'].includes(error.code)||error.message==='Publication store unavailable.');
 }
 assert.equal((await h.store.readVersioned(ids.song,h.id)).value.phase,'publication_pending');assert.equal(h.executions,1);
});
