// Synthetic regressions for planning admission, not provider or musical acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {stableUuid} from '../src/domain.mjs';
import {validateProductionCandidateForAdmission} from '../src/production-api.mjs';
import {compileProductionDecision,compileExistingArrangementProduction,materializeProductionArrangement,previewProductionSourceEdits} from '../src/production-compiler.mjs';
import {createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {productionFixture,observedReference,confirmObservedReference,addAdvisory,operation,ids,runtime} from './fixtures/production-fixture.mjs';

async function fixture(kinds=[]){
 const audio=confirmObservedReference(await observedReference('mouth-guitar'));
 const other=kinds.map(kind=>{const snapshot={kind,songId:ids.song,reviewState:'confirmed',text:'Use a sparse response after the gesture.',intendedRole:'Phrase and space guidance'};return {...snapshot,id:stableUuid(`boundary-${kind}`),contentHash:productionHash(snapshot)};});
 const f=productionFixture([audio,...other]),audioMaterial=addAdvisory(f,audio),advisory=f.decision.operations[1],score=f.decision.operations[0];
 const trackId=stableUuid('boundary-track'),clipId=stableUuid('boundary-clip');
 const track={id:trackId,name:'Original source',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]};
 const clip={id:clipId,trackId,source:{assetId:audio.assetId,sha256:audio.sha256,sampleRateHz:audio.sampleRateHz,startSample:2000,endSample:4000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:-6,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]};
 const sourceOp=operation('arrange_existing_assets',{id:'source_edit',materialIds:[audioMaterial],sourceRanges:[{referenceId:audio.id,originalSha256:audio.sha256,startSample:2000,endSample:4000,sampleRateHz:audio.sampleRateHz}],parameters:{operations:[{id:stableUuid('boundary-add'),type:'add_track',track},{id:stableUuid('boundary-place'),type:'place_clip',clip}]},evidenceIds:[`${audio.id}:gesture`],requiredCapabilities:['original_clip_arrangement']});
 f.decision.operations=[sourceOp];
 for(const ref of other){const id=`material_${ref.kind}`;f.decision.materials.push({id,sourceReferences:[{referenceId:ref.id,contentHash:ref.contentHash}],observationIds:[],roleProposal:'Guide editorial phrasing without becoming a waveform input.',intentOrigin:'inference',preserveDimensions:[],changeDimensions:[],uncertainDimensions:[]});sourceOp.materialIds.push(id);}
 return {f,audio,other,sourceOp,advisory,score,admit:()=>validateProductionCandidateForAdmission({candidate:f.decision,source:f.source,ownerInput:f.source.document.musicalPlan.ownerInput})};
}

test('mixed source, advisory and score proposals dry-run only source edits and preserve all other operations',async()=>{
 const h=await fixture();h.sourceOp.dependencies=[h.advisory.id];h.f.decision.operations=[h.score,h.sourceOp,h.advisory];
 const original=structuredClone({source:h.f.source,decision:h.f.decision}),{decision,sourceEditValidation}=h.admit();
 assert.deepEqual({source:h.f.source,decision:h.f.decision},original);assert.deepEqual(decision.operations,h.f.decision.operations);
 assert.deepEqual(sourceEditValidation.validatedOperationIds,['source_edit']);assert.deepEqual(sourceEditValidation.deferredOperationIds,[h.score.id,h.advisory.id]);assert.equal(sourceEditValidation.applied,false);
 assert.equal(h.f.source.document.arrangement,undefined);assert.equal(decision.application,undefined);
 assert.throws(()=>materializeProductionArrangement({decision,source:h.f.source}),e=>e.code==='production_source_batch_required','Keep cannot execute a mixed plan');
 const compiled=compileProductionDecision({decision,source:h.f.source,runtime,compiledCommit:h.f.commit()});
 assert.equal(compiled.status,'capability_blocked');assert.ok(compiled.unsatisfiedRequirements.some(x=>x.missingCapability==='arrangement_adapter_required'));
});

test('lyrics, notes, MIDI and score may inform literal source edits without being required as audio clips',async()=>{
 const h=await fixture(['lyrics','notes','midi','score']),{decision}=h.admit();
 const applied=materializeProductionArrangement({decision,source:h.f.source}),source={...h.f.source,document:applied.afterDocument};
 const report=compileExistingArrangementProduction({source,validatedArrangementSource:{planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:h.audio.assetId,sha256:h.audio.sha256,byteCount:100,sampleRateHz:h.audio.sampleRateHz}]}});
 assert.equal(report.status,'executable',JSON.stringify(report.unsatisfiedRequirements));assert.equal(report.operations[0].consumedSourceHashes.length,1);
 assert.equal(report.operations[0].consumedSourceHashes[0].assetId,h.audio.assetId);
 for(const ref of h.other)assert.ok(decision.materials.some(m=>m.sourceReferences.some(r=>r.referenceId===ref.id)));
});

test('an audio reference used only as advisory input is not falsely required as a literal clip',async()=>{
 const h=await fixture(),second=confirmObservedReference(await observedReference('hum'));
 h.f.source.references.push(second);const secondMaterial=addAdvisory(h.f,second);
 h.f.decision.binding=createProductionBinding(h.f.source);
 const {decision,sourceEditValidation}=h.admit();assert.equal(sourceEditValidation.deferredOperationIds.length,1);
 const preview=previewProductionSourceEdits({decision,source:h.f.source});assert.equal(preview.afterDocument.arrangement.clips.length,1);
 assert.ok(decision.operations.find(op=>op.kind==='use_reference_traits').materialIds.includes(secondMaterial));
});

test('mixed validation retains literal coverage, exclusion and unsupported execution guards',async()=>{
 const h=await fixture();h.f.decision.operations.push(operation('transform_waveform',{id:'unavailable',requiredCapabilities:['waveform_transformation']}));
 const valid=h.admit();assert.equal(valid.sourceEditValidation.deferredOperationIds[0],'unavailable');
 const blocked=compileProductionDecision({decision:valid.decision,source:h.f.source,runtime});assert.equal(blocked.status,'capability_blocked');assert.ok(blocked.unsatisfiedRequirements.some(x=>x.missingCapability==='waveform_transformation'));
 assert.throws(()=>materializeProductionArrangement({decision:valid.decision,source:h.f.source}),e=>e.code==='production_source_batch_required');
 h.sourceOp.sourceRanges[0].endSample=5000;assert.throws(h.admit,e=>e.code==='production_operation_source_mismatch');
 h.sourceOp.sourceRanges[0].endSample=4000;h.f.decision.materials[0].omittedReason='Exclude this audio.';assert.throws(h.admit,e=>e.code==='production_arrangement_graph_invalid');
});

test('exact or explicitly negated owner excerpts never authenticate the producer capability mapping',()=>{
 for(const description of ['A two-part arrangement with a returning low motif.','Do not require separate stems.']){
  const f=productionFixture();if(description.startsWith('Do not')){f.source.document.musicalPlan.brief=description;f.source.document.musicalPlan.ownerInput={...f.source.document.musicalPlan.ownerInput,brief:description};}
  f.decision.intent.hardRequirements=[{id:'proposed_stems',capability:'independent_stems',description:`"${description}"`}];
  const raw=structuredClone(f.decision),{decision}=validateProductionCandidateForAdmission({candidate:f.decision,source:f.source,ownerInput:f.source.document.musicalPlan.ownerInput});
  assert.deepEqual(f.decision,raw);assert.deepEqual(decision.intent.hardRequirements,raw.intent.hardRequirements);
  const report=compileProductionDecision({decision,source:f.source,runtime,compiledCommit:f.commit()});
  assert.equal(report.requirementInterpretations[0].quoteMatch,'exact_saved_text');assert.equal(report.requirementInterpretations[0].capabilityAuthority,'producer_inference');assert.equal(report.requirementInterpretations[0].ownerRequiredCapability,false);
  assert.equal(report.status,'capability_blocked','An unavailable proposed dependency is not silently dropped');
  const missing=report.unsatisfiedRequirements.find(x=>x.requirementId==='proposed_stems');assert.equal(missing.capabilityAuthority,'producer_inference');assert.match(missing.reason,/producer proposed/);
 }
});

test('historical source-only requirements receive the same inferred-authority report without changing the decision',async()=>{
 const h=await fixture();h.f.decision.intent.hardRequirements=[{id:'proposed',capability:'original_clip_arrangement',description:'An older unverified description.'}];
 const applied=materializeProductionArrangement({decision:h.f.decision,source:h.f.source}),source={...h.f.source,document:applied.afterDocument};
 const before=structuredClone(source.document.production),report=compileExistingArrangementProduction({source,validatedArrangementSource:{planRevisionId:ids.base,arrangement:source.document.arrangement,assets:[{id:h.audio.assetId,sha256:h.audio.sha256,byteCount:100,sampleRateHz:h.audio.sampleRateHz}]}});
 assert.deepEqual(source.document.production,before);assert.equal(report.requirementInterpretations[0].quoteMatch,'unverified');assert.equal(report.requirementInterpretations[0].capabilityAuthority,'producer_inference');assert.equal(report.requirementInterpretations[0].ownerRequiredCapability,false);
});


test('non-audio contribution still needs an operation or an explicit omission',async()=>{
 const h=await fixture(['notes']);h.sourceOp.materialIds=h.sourceOp.materialIds.filter(id=>id!=='material_notes');
 assert.throws(h.admit,e=>e.code==='production_arrangement_graph_invalid'&&e.details.issues.some(issue=>issue.missingCapability==='material_not_used'));
 h.f.decision.materials.find(m=>m.id==='material_notes').omittedReason='Unused in this source audition.';assert.ok(h.admit().sourceEditValidation);
 h.sourceOp.materialIds.push('material_notes');assert.throws(h.admit,e=>e.code==='production_arrangement_graph_invalid'&&e.details.issues.some(issue=>issue.missingCapability==='excluded_source_used'));
});

test('a later co-producer context cannot treat retained capability mappings as owner instructions',async()=>{
 const {invokeFoundryCoproducer}=await import('../src/coproducer.mjs'),f=productionFixture();f.source.document.production=f.decision;
 f.decision.intent.hardRequirements=[{id:'proposed_stems',capability:'independent_stems',description:'A two-part arrangement with a returning low motif.'}];
 let sent;const before=structuredClone(f.source.document);
 await invokeFoundryCoproducer({request:{message:'Keep the groove spacious.'},source:{song:{id:ids.song},plan:{currentRevision:{id:ids.base,document:f.source.document}},context:{kind:'song',id:ids.song}}},{endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),acquireSlot:async()=>async()=>{},credential:{async getToken(){return {token:'offline-test'};}},fetchImpl:async(_url,options)=>{sent=JSON.parse(options.body);return new Response(JSON.stringify({id:'resp-owner-context-fixture',model:'gpt-6-luna-2026-09-22',status:'completed',output_text:JSON.stringify({summary:'Review the proposal.',rationale:'Retain owner authority.',assumptions:[],questions:[],warnings:[],operations:[]})}),{status:200,headers:{'content-type':'application/json'}});}});
 const input=JSON.parse(sent.input[0].content[0].text);assert.equal(input.productionInterpretationPolicy.capabilityAuthority,'producer_inference');assert.equal(input.productionInterpretationPolicy.ownerRequiredCapability,false);assert.match(sent.instructions,/never authenticated owner instructions/);assert.deepEqual(f.source.document,before);
});
