import test from 'node:test';import assert from 'node:assert/strict';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {compileRationalAlternatives,chooseRationalAlternative,validateStoredRationalAlternatives,rationalAlternativesResponseSchema} from '../src/rational-composition-alternatives.mjs';
import {compileCoproducerProposal} from '../src/coproducer.mjs';
import {dispatchCoproducerAndDrain as dispatchCoproducerRoute} from './helpers/coproducer-worker-fixture.mjs';
const revision='00000000-0000-4000-8000-000000000001',proposalId='00000000-0000-4000-8000-000000000002';
const selection={occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],alternatives:true};
function fixture(){const input=rationalFixture();delete input.planDocument.title;Object.assign(input.planDocument,{schemaVersion:1,sectionDefinitions:[],sectionInstances:[],notes:''});Object.assign(input.planDocument.musicalPlan,{schemaVersion:1,vocalTreatment:'Supplied vocal line',referenceUses:[],protectedMaterial:[]});input.planDocument.musicalPlan.occurrences[1].transitionIntent='Stop';input.planSha256=sha256Hex(stableJson(input.planDocument));for(const unit of input.units)unit.planSha256=input.planSha256;return {...input.planDocument,schemaVersion:2,composition:assembleCompositionV3(input)};}
function operation(){return {type:'rational_composition_alternatives',occurrenceId:selection.occurrenceId,partId:selection.partId,variants:['A','B','C'].map((slot,i)=>({slot,label:`Musical option ${slot}`,changes:[{eventId:'verse-a:entry',midi:49+i}]}))};}
const compile=(document,op=operation())=>compileRationalAlternatives({document,operation:op,selection,baseRevisionId:revision});
test('SQL UUID casing does not invalidate a saved sibling set or rewrite its integrity evidence',()=>{
 const document=fixture(),lower='ee8c3907-5ba3-4f40-9006-3d711d32157f';
 for(const storedId of [lower,lower.toUpperCase()]){
  const result=compileRationalAlternatives({document,operation:operation(),selection,baseRevisionId:storedId});
  const bundle={beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:storedId===lower?lower.toUpperCase():lower};
  const before=structuredClone(bundle);assert.equal(validateStoredRationalAlternatives(bundle),true);
  assert.equal(chooseRationalAlternative({...bundle,slot:'B'}).composition.events.find(e=>e.id==='verse-a:entry').midi,50);
  assert.deepEqual(bundle,before);
  assert.throws(()=>validateStoredRationalAlternatives({...bundle,baseRevisionId:proposalId}),/another Plan revision/);
  assert.throws(()=>validateStoredRationalAlternatives({...bundle,baseRevisionId:lower+' '}),/another Plan revision/);
  const changed=structuredClone(bundle);changed.operations[0].variants[0].changes[0].midi=64;
  assert.throws(()=>validateStoredRationalAlternatives(changed),/exact musical changes/);
 }
});
test('A/B/C are distinct siblings of one immutable source and compiling never selects or applies a candidate',()=>{
 const document=fixture(),original=structuredClone(document),result=compile(document);
 assert.deepEqual(document,original);assert.deepEqual(result.afterDocument,original);
 assert.deepEqual(result.operation.variants.map(v=>v.slot),['A','B','C']);assert.equal(new Set(result.operation.variants.map(v=>v.compositionSha256)).size,3);
 const bundle={beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision};
 assert.equal(validateStoredRationalAlternatives(bundle),true);
 const chosen=chooseRationalAlternative({...bundle,slot:'B'});assert.equal(chosen.composition.events.find(e=>e.id==='verse-a:entry').midi,50);
 for(const event of original.composition.events)if(event.id!=='verse-a:entry')assert.deepEqual(chosen.composition.events.find(e=>e.id===event.id),event);
 assert.deepEqual(bundle.operations[0].variants,result.operation.variants,'choosing leaves all siblings intact');
 assert.throws(()=>chooseRationalAlternative(bundle),/Choose A, B or C explicitly/);
});
test('incomplete, duplicated, out-of-scope and altered alternative sets fail closed',()=>{
 for(const mutate of [op=>op.variants.pop(),op=>op.variants[1].slot='A',op=>op.variants[1].changes=op.variants[0].changes,op=>op.variants[0].changes[0].eventId='verse-a:vocal-note',op=>op.variants[0].changes[0].velocity=100,op=>op.baseRevisionId=proposalId]){
 const op=operation();mutate(op);assert.throws(()=>compile(fixture(),op));
 }
 const document=fixture(),result=compile(document),bundle={beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision};
 bundle.operations[0].variants[0].compositionSha256='a'.repeat(64);assert.throws(()=>validateStoredRationalAlternatives(bundle),/exact musical changes/);
});
test('ordinary coproducer persistence stores an atomic alternative group without applying its first option',()=>{
 const document=fixture(),response={summary:'Three scoped variations',rationale:'Different note contours.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[operation()]};
 const result=compileCoproducerProposal({document,response,baseRevisionId:revision,idSeed:proposalId,context:{rationalSelection:selection},requestMode:'conversation'});
 assert.deepEqual(result.afterDocument,result.beforeDocument);assert.equal(result.operations[0].variants.length,3);
 assert.throws(()=>compileCoproducerProposal({document,response,baseRevisionId:revision,idSeed:proposalId,context:{rationalSelection:{...selection,alternatives:false}},requestMode:'conversation'}));
});
test('Apply accepts only an explicit A/B/C slot and forwards it with the original revision pin',async()=>{
 let input;const repository={applyCoproducerProposal:async value=>{input=value;return {proposal:{id:proposalId},plan:{},message:{}};}};
 await dispatchCoproducerRoute({method:'POST',pathname:`/v1/coproducer/proposals/${proposalId}/apply`,body:{baseRevisionId:revision,alternativeSlot:'C'}},repository);
 assert.deepEqual(input,{proposalId,baseRevisionId:revision,alternativeSlot:'C'});
 await assert.rejects(dispatchCoproducerRoute({method:'POST',pathname:`/v1/coproducer/proposals/${proposalId}/apply`,body:{baseRevisionId:revision,alternativeSlot:'D'}},repository));
});
test('the provider contract requests exactly three bounded alternatives in one response',()=>{
 const schema=rationalAlternativesResponseSchema(),variants=schema.properties.operations.items.properties.variants;
 assert.equal(schema.properties.operations.maxItems,1);assert.equal(variants.minItems,3);assert.equal(variants.maxItems,3);assert.deepEqual(variants.items.properties.slot.enum,['A','B','C']);
});
test('organizing unchanged occurrences into a shared identity does not force score regeneration',()=>{
 const document=fixture(),occurrence=document.musicalPlan.occurrences[0];
 document.musicalPlan.sectionDefinitions=[{id:'shared-verse',name:'Shared verse',harmonicIntent:occurrence.harmonicIntent,requiredPartIds:[...occurrence.requiredPartIds],recurringIdeaIds:[...occurrence.recurringIdeaIds]}];
 occurrence.sectionDefinitionId='shared-verse';occurrence.sectionOverrides=[];
 assert.equal(compile(document).operation.variants.length,3);
 occurrence.harmonicIntent='Different musical intent';occurrence.sectionOverrides=['harmonicIntent'];assert.throws(()=>compile(document),/current Plan differs/);
});
test('one provider response persists the whole alternative set and never auto-applies a candidate',async()=>{
 const songId='00000000-0000-4000-8000-000000000003',document=fixture();let providerCalls=0,saves=0;
 const context={kind:'song',id:songId,rationalSelection:selection};
 const repository={getSong:async()=>({id:songId}),beginCoproducerRequest:async()=>({thread:{id:'thread'},message:{id:proposalId},source:{plan:{currentRevision:{document}},context}}),saveCoproducerProposal:async({compiled})=>{saves++;assert.equal(compiled.operations[0].variants.length,3);assert.deepEqual(compiled.beforeDocument,compiled.afterDocument);return {proposal:{id:proposalId,...compiled},thread:{id:'thread'},message:{content:'Three score alternatives'}};},applyCoproducerProposal:async()=>{throw new Error('Must not select automatically');}};
 const response={summary:'Three variations',rationale:'Compare the same musical part.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[operation()]};
 const result=await dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${songId}/coproducer/proposals`,body:{baseRevisionId:revision,mode:'conversation',message:'Give me three melodic alternatives for this part.',context}},repository,{propose:async()=>{providerCalls++;return response;}});
 assert.equal(result.status,200);assert.equal(providerCalls,1);assert.equal(saves,1);assert.equal(result.body.proposal.operations[0].variants.length,3);
});
