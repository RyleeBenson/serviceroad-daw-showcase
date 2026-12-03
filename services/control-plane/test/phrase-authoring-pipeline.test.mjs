import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture,ids,operation} from './fixtures/production-fixture.mjs';
import {rationalCompositionContext} from '../src/rational-composition-proposal.mjs';
import {compileRationalAlternatives,chooseRationalAlternative,validateStoredRationalAlternatives,rationalAlternativesResponseSchema} from '../src/rational-composition-alternatives.mjs';
import {productionHash,productionCompositionCatalog,validateProductionCompositionBatch,validateProductionCompositionTargets,productionCompositionParametersSchema} from '../src/production-decision.mjs';
import {materializeProductionComposition,compileProductionDecision} from '../src/production-compiler.mjs';
import {compileCanonicalPreview} from '../src/canonical-preview.mjs';
const beat=n=>({n,d:1});
const selection={occurrenceId:'verse-a',partId:'vocal',voiceId:'verse-a:voice:vocal',startBeat:beat(0),endBeat:beat(4)};
function setup(){
 const f=productionFixture(),context=rationalCompositionContext(f.source.document,selection);
 const command={type:'replace_rational_phrase',occurrenceId:selection.occurrenceId,partId:selection.partId,...context.phrase,baseCompositionSha256:context.baseCompositionSha256,events:[{kind:'note',midi:70,startBeat:beat(0),durationBeats:beat(2)},{kind:'rest',startBeat:beat(2),durationBeats:beat(2)}]};
 return {...f,command};
}
function producer(){const f=setup();f.decision.operations=[operation('edit_composition',{compositionTargets:f.command.eventIds,parameters:{schemaVersion:4,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[f.command]},requiredCapabilities:['canonical_composition']})];return f;}
test('producer v4 validates, compiles and applies new phrase with complete receipt and no audio',()=>{
 const f=producer(),before=structuredClone(f.source.document);
 validateProductionCompositionBatch(f.decision.operations[0].parameters);validateProductionCompositionTargets(f.decision,f.source.document);
 const result=materializeProductionComposition({source:f.source,decision:f.decision});
 assert.deepEqual(f.source.document,before);assert.equal(result.application.operations[0].type,'replace_rational_phrase');
 assert.equal(result.application.reconciliation.eventLineage.length,result.afterDocument.composition.events.length);
 assert.deepEqual(result.afterDocument.composition.lyrics,before.composition.lyrics);
 assert.equal(result.afterDocument.production.operations[0].parameters.eventIds.length,2);
 const report=compileProductionDecision({source:f.source,decision:f.decision});assert.equal(report.status,'executable');assert.equal(report.execution.producesAudio,false);
 assert.ok(productionCompositionCatalog(f.source.document).phraseTargets.some(target=>target.voiceId===selection.voiceId));
 assert.equal(productionCompositionParametersSchema({schemaVersion:4}).properties.commands.items.properties.type.enum[0],'replace_rational_phrase');
});
test('producer phrase rejects stale source, incomplete targets, mixed command and locked content',()=>{
 for(const mutate of [f=>f.command.basePhraseSha256='0'.repeat(64),f=>f.decision.operations[0].compositionTargets=f.command.eventIds.slice(1),f=>f.decision.operations[0].parameters.commands.push(structuredClone(f.command)),f=>f.source.document.compositionConstraints=[{occurrenceId:'verse-a',partId:'vocal',state:'hard_lock',timingBasis:'beat_relative',allowedChanges:[]}]]){
  const f=producer();mutate(f);assert.throws(()=>materializeProductionComposition({source:f.source,decision:f.decision}));
 }
});
function alternatives(){const f=setup();f.source.document.composition.harmony.forEach(item=>item.symbol='Am');f.command.baseCompositionSha256=productionHash(f.source.document.composition);const {type,events,...scope}=f.command;const op={type:'rational_composition_alternatives',...scope,variants:['A','B','C'].map((slot,index)=>({slot,label:`Phrase ${slot}`,events:events.map(event=>event.kind==='note'?{...event,midi:70+index}:event)}))};const saved=compileRationalAlternatives({document:f.source.document,baseRevisionId:ids.base,selection:{...selection,alternatives:true},operation:op});return {...f,saved,bundle:{beforeDocument:f.source.document,afterDocument:saved.afterDocument,baseRevisionId:ids.base,operations:[saved.operation]}};}
test('three coherent phrases replay from one unchanged source and reject stored candidate tampering',()=>{
 const f=alternatives();assert.deepEqual(f.saved.afterDocument,f.source.document);assert.equal(validateStoredRationalAlternatives(f.bundle),true);
 for(const variant of f.saved.operation.variants){const chosen=chooseRationalAlternative({...f.bundle,slot:variant.slot});assert.equal(productionHash(chosen.composition),variant.compositionSha256);assert.deepEqual(chosen.composition,variant.composition);}
 const changed=structuredClone(f.bundle);changed.operations[0].variants[0].composition.events[0].velocity=12;assert.throws(()=>validateStoredRationalAlternatives(changed));
 assert.ok(rationalAlternativesResponseSchema(selection).properties.operations.items.properties.variants.items.properties.events);
});
test('canonical A/B/C preview derives candidate melody IDs from each saved phrase, never deleted source IDs',()=>{
 const f=alternatives();const source={songId:ids.song,projectId:ids.project,currentRevision:{id:ids.base,document:f.source.document},proposal:{id:ids.saved,songId:ids.song,baseRevisionId:ids.base,status:'proposed',beforeDocument:f.bundle.beforeDocument,afterDocument:f.bundle.afterDocument,operations:f.bundle.operations}};
 const input={version:1,intent:'generated_interpretation_preview',planRevisionId:ids.base,compositionSha256:productionHash(f.source.document.composition),proposalId:ids.saved,occurrenceId:selection.occurrenceId,range:{startBeat:beat(0),endBeat:beat(4)},melody:{voiceId:selection.voiceId,eventIds:f.command.eventIds},harmony:{mode:'none',eventIds:[],acknowledged:true},purpose:'vocal',settings:{style:'Warm layered folk, clear melody.',cot:'melody',guidance_scale:3,num_inference_steps:16,semantic_min_tokens:0,semantic_max_tokens:512},seeds:{A:11,B:12,C:13}};
 const result=compileCanonicalPreview({source,input});assert.equal(result.status,'prepared_with_losses',JSON.stringify(result.findings));assert.equal(result.preparedRequests.length,3);
 assert.equal(new Set(result.candidates.map(c=>c.effectiveMusicalConditioningSha256)).size,3);
 for(const candidate of result.candidates){assert.ok(candidate.projection.abc);assert.ok(!candidate.projection.unsupported.some(item=>item.code==='melody_selection_mismatch'));}
 const canonical=structuredClone(input);canonical.harmony={mode:'canonical',eventIds:f.source.document.composition.harmony.filter(item=>item.occurrenceId===selection.occurrenceId).map(item=>item.id),acknowledged:true};const withHarmony=compileCanonicalPreview({source,input:canonical});assert.equal(withHarmony.status,'prepared_with_losses',JSON.stringify(withHarmony.findings));assert.equal(withHarmony.preparedRequests.length,3);
 const bad=structuredClone(input);bad.melody.eventIds=bad.melody.eventIds.slice(1);const blocked=compileCanonicalPreview({source,input:bad});assert.equal(blocked.status,'blocked');assert.equal(blocked.preparedRequests.length,0);
});

test('phrase alternatives pass the ordinary coproducer persistence boundary without applying a sibling',async()=>{
 const {compileCoproducerProposal}=await import('../src/coproducer.mjs');const f=alternatives();
 const raw=structuredClone(f.saved.operation);delete raw.baseRevisionId;delete raw.allowedChanges;raw.variants=raw.variants.map(({slot,label,events})=>({slot,label,events}));
 const result=compileCoproducerProposal({document:f.source.document,baseRevisionId:ids.base,idSeed:ids.saved,context:{rationalSelection:{...selection,alternatives:true}},requestMode:'conversation',response:{summary:'Three authored phrases',rationale:'Compare coherent melody and rhythm choices.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[raw]}});
 assert.deepEqual(result.beforeDocument,result.afterDocument);assert.equal(result.operations[0].variants.length,3);assert.ok(result.operations[0].variants.every(item=>item.composition));
});
test('producer v4 survives server-owned handle binding without provider-authored revision pins',async()=>{
 const {createProductionHandleMap,encodeProductionHandleCandidate,expandProductionHandleCandidate}=await import('../src/production-handles.mjs');
 const f=producer(),source={...f.source,attemptId:ids.saved},map=createProductionHandleMap(source),candidate=structuredClone(f.decision);delete candidate.schemaVersion;delete candidate.binding;delete candidate.intent.ownerBriefReference;
 const handles=encodeProductionHandleCandidate(candidate,map);assert.equal(handles.operations[0].parameters.baseRevisionId,undefined);assert.equal(handles.operations[0].parameters.planHash,undefined);
 const expanded=expandProductionHandleCandidate(handles,{...source,map});assert.deepEqual(expanded.operations[0].parameters,candidate.operations[0].parameters);
});
