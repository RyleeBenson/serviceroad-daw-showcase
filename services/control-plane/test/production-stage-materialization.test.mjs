import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture,ids,operation,observedReference,confirmObservedReference} from './fixtures/production-fixture.mjs';
import {productionHash,createProductionBinding,validateProductionDecision} from '../src/production-decision.mjs';
import {materializeProductionStageOperation,finalizeProductionStages} from '../src/production-compiler.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {stableUuid} from '../src/domain.mjs';

async function fixture(){
  const reference=confirmObservedReference(await observedReference('hum')),f=productionFixture([reference]),trackId=stableUuid('stage-track'),clipId=stableUuid('stage-clip');
  f.source.document.arrangement={schemaVersion:1,id:stableUuid('stage-arrangement'),renderSampleRateHz:reference.sampleRateHz,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:trackId,name:'Reference layer',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:clipId,trackId,source:{assetId:reference.assetId,sha256:reference.sha256,sampleRateHz:reference.sampleRateHz,startSample:Number(reference.startSample),endSample:Number(reference.endSample)},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
  f.decision.binding=createProductionBinding(f.source);
  f.decision.materials=[{id:'source',sourceReferences:[{referenceId:reference.id,contentHash:reference.contentHash}],observationIds:[`${reference.id}:gesture`],roleProposal:'Retain the hummed source as a softer layer.',intentOrigin:'inference',preserveDimensions:['performance_identity'],changeDimensions:[],uncertainDimensions:['pitch_contour']}];
  f.decision.operations=[operation('arrange_existing_assets',{id:'source:gain',materialIds:['source'],parameters:{operations:[{id:stableUuid('stage-source-gain'),type:'set_clip',clipId,patch:{gainDb:-12}}]},sourceRanges:[{referenceId:reference.id,originalSha256:reference.sha256,startSample:Number(reference.startSample),endSample:Number(reference.endSample),sampleRateHz:reference.sampleRateHz}],evidenceIds:[`${reference.id}:gesture`],requiredCapabilities:['original_clip_arrangement']}),operation('edit_composition',{id:'score:pitch',dependencies:['source:gain'],compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}})];
  f.source.document.production=structuredClone(f.decision);return f;
}
function stage(f,operationId,stagedDocument=f.source.document){return materializeProductionStageOperation({source:f.source,decision:f.decision,operationId,stagedDocument});}
function sequence(f){const first=stage(f,'source:gain'),second=stage(f,'score:pitch',first.afterDocument);return {first,second,outputs:[first,second].map(result=>({operationId:result.receipt.operationId,kind:result.receipt.kind,outputHash:productionHash(result.afterDocument)}))};}
test('dependent source and score stages preserve original pins and finalize one applied mixed receipt',async()=>{
  const f=await fixture(),original=structuredClone(f.source.document),{first,second,outputs}=sequence(f);
  assert.deepEqual(f.source.document,original);assert.deepEqual(first.afterDocument.production,f.decision);assert.deepEqual(second.afterDocument.production,f.decision);
  assert.equal(second.afterDocument.arrangement.clips[0].gainDb,-12);assert.equal(second.afterDocument.composition.events.find(event=>event.id==='verse-a:entry').midi,49);
  assert.equal(second.receipt.inputPlanHash,first.receipt.outputPlanHash);assert.equal(second.receipt.originalDecisionHash,productionHash(f.decision));
  const result=finalizeProductionStages({source:f.source,decision:f.decision,stagedDocument:second.afterDocument,graphHash:'a'.repeat(64),manifestHash:'b'.repeat(64),outputs});
  assert.equal(result.application.kind,'production_staged_application');assert.deepEqual(result.application.operations,outputs);
  assert.deepEqual(validateSongPlanDocument(result.afterDocument),result.afterDocument);
  assert(!result.afterDocument.production.operations.some(op=>op.parameters.commands||op.parameters.operations));
  assert.throws(()=>stage({...f,decision:result.afterDocument.production},'score:pitch',result.afterDocument));
});
test('stages reject original pin drift, rewritten proposals, unsupported nodes and false source consumption before execution',async()=>{
  const f=await fixture();
  for(const mutate of [x=>x.decision.operations[1].parameters.planHash='0'.repeat(64),x=>x.decision.operations[0].requiredCapabilities=['waveform_transformation'],x=>x.decision.intent.hardRequirements=[{id:'need-render',description:'Render a new performance',capability:'score_guidance'}],x=>x.decision.operations[0].sourceRanges=[]]){
    const next=structuredClone({source:f.source,decision:f.decision});mutate(next);assert.throws(()=>stage(next,'source:gain'));
  }
  const changed=structuredClone(f.source.document);changed.production.operations[1].parameters.commands[0].changes[0].midi=51;assert.throws(()=>stage(f,'score:pitch',changed),/original proposal/);
});
test('mixed finalization rejects missing, duplicated, reversed and corrupted retained outputs',async()=>{
  const f=await fixture(),{second,outputs}=sequence(f),base={source:f.source,decision:f.decision,stagedDocument:second.afterDocument,graphHash:'a'.repeat(64),manifestHash:'b'.repeat(64)};
  for(const invalid of [[],[outputs[0],outputs[0]],[...outputs].reverse(),[outputs[0],{...outputs[1],outputHash:'0'.repeat(64)}]])assert.throws(()=>finalizeProductionStages({...base,outputs:invalid}));
  const result=finalizeProductionStages({...base,outputs}),altered=structuredClone(result.afterDocument);altered.notes='unpublished root';assert.throws(()=>validateProductionDecision(altered.production,{document:altered}),/final Song root/);
});
