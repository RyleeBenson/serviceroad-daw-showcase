import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture,ids,operation} from './fixtures/production-fixture.mjs';
import {productionHash,createProductionBinding,validateProductionCompositionBatch,validateProductionDecision,validateProductionCompositionTargets,productionCompositionParametersSchema} from '../src/production-decision.mjs';
import {materializeProductionComposition,previewProductionCompositionEdits,compileProductionDecision} from '../src/production-compiler.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {dispatchProductionCompositionRoute} from '../src/production-composition-api.mjs';
import {assertProductionCompositionApplicationInTransaction} from '../src/production-composition-repository.mjs';
import {stableUuid} from '../src/domain.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {compileRationalCompositionEdit,compileRationalCompositionBatch} from '../src/rational-composition-proposal.mjs';
import {createSongProtection} from '../src/song-protections.mjs';

function fixture(){
  const f=productionFixture();
  f.decision.operations=[operation('edit_composition',{compositionTargets:['verse-a:entry'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]},requiredCapabilities:['canonical_composition']})];
  return f;
}
const apply=f=>materializeProductionComposition({source:f.source,decision:f.decision});
function rebind(f){f.decision.binding=createProductionBinding(f.source);for(const op of f.decision.operations.filter(op=>op.parameters.schemaVersion===2))Object.assign(op.parameters,{baseRevisionId:f.source.baseRevisionId,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash});}
test('source-free producer executes explicit existing-event changes while preserving the complete unselected Song',()=>{
  const f=fixture(),before=structuredClone(f.source.document),result=apply(f);
  assert.deepEqual(f.source.document,before);
  assert.equal(result.afterDocument.composition.events.find(e=>e.id==='verse-a:entry').midi,49);
  for(const event of before.composition.events.filter(e=>e.id!=='verse-a:entry'))assert.deepEqual(result.afterDocument.composition.events.find(e=>e.id===event.id),event);
  assert.deepEqual(result.afterDocument.musicalPlan,before.musicalPlan);
  assert.deepEqual(result.afterDocument.composition.lyrics,before.composition.lyrics);
  assert.equal(result.application.kind,'production_composition_application');
  assert.equal(result.application.batchHash,productionHash(f.decision.operations[0].parameters.commands));
  assert.equal(result.afterDocument.production.operations[0].parameters.schemaVersion,undefined);
  assert.deepEqual(validateSongPlanDocument(result.afterDocument),result.afterDocument);
  const report=compileProductionDecision({source:f.source,decision:f.decision});
  assert.equal(report.status,'executable');assert.equal(report.execution.producesAudio,false);assert.equal(report.execution.dispatched,false);
  assert.match(report.exactEffectiveInput,/edit_rational_composition/);
});
test('pure batch applies different part commands from the same original base and validates total targets',()=>{
  const f=fixture(),op=f.decision.operations[0];
  op.parameters.commands.push({type:'edit_rational_composition',occurrenceId:'verse-a',partId:'vocal',allowedChanges:['dynamics'],changes:[{eventId:'verse-a:vocal-note',velocity:90}]});op.compositionTargets.push('verse-a:vocal-note');
  const result=apply(f);
  assert.equal(result.afterDocument.composition.events.find(e=>e.id==='verse-a:vocal-note').velocity,90);
  const invalid=structuredClone(f.decision);invalid.operations[0].compositionTargets.pop();
  assert.throws(()=>validateProductionCompositionTargets(invalid,f.source.document),/complete executable/);
  op.parameters.commands[1].changes=[{eventId:'verse-a:entry',velocity:90}];
  assert.throws(()=>apply(f),/disjoint/);
});
test('individually valid same-base timing edits cannot combine into a coverage or transition hole',()=>{
  const f=fixture(),unit=f.data.units[0];
  unit.voices.push({id:'verse-a:shadow-voice',partId:'guitar',name:'Overlapping held response',kind:'pitched'});
  unit.events.push({id:'verse-a:shadow-note',partId:'guitar',voiceId:'verse-a:shadow-voice',startBeat:{n:0,d:1},durationBeats:{n:4,d:1},kind:'note',midi:60});
  unit.transition.eventIds.push('verse-a:shadow-note');
  f.source.document.composition=assembleCompositionV3(f.data);rebind(f);
  const commands=[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['timing'],changes:[{eventId:'verse-a:last',durationBeats:{n:1,d:1}}]},
    {type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['timing'],changes:[{eventId:'verse-a:shadow-note',durationBeats:{n:2,d:1}}]}];
  for(const command of commands)assert.doesNotThrow(()=>compileRationalCompositionEdit({document:f.source.document,operation:command,baseRevisionId:ids.base,selection:{occurrenceId:command.occurrenceId,partId:command.partId,allowedChanges:command.allowedChanges}}));
  f.decision.operations[0].parameters.commands=commands;f.decision.operations[0].compositionTargets=commands.flatMap(command=>command.changes.map(change=>change.eventId));
  assert.throws(()=>apply(f),/cover the full occurrence|exact boundary|full occurrence/);
});
test('exact source placement stays protected through executable producer admission',()=>{
  const f=fixture(),use={referenceId:'source',role:'Exact melody',exact:true,placements:[{occurrenceId:'verse-a',partId:'guitar',startBeat:{n:0,d:1},sourceStartBeat:{n:0,d:1},sourceEndBeat:{n:1,d:1}}]};
  f.source.document.musicalPlan.referenceUses=[use];
  const approved=f.source.document.composition.provenance.approvedPlanDocument;approved.musicalPlan.referenceUses=structuredClone([use]);
  f.source.document.composition.sourceIntegrity.canonicalDocumentSha256=productionHash(approved);rebind(f);
  assert.throws(()=>apply(f),/exact source placement/);
});
test('strict executable payload rejects unsupported commands, malformed changes and deceptive target-only v2',()=>{
  for(const change of [p=>p.commands[0].type='insert_occurrence',p=>p.commands[0].changes[0].articulation='palm_mute',p=>p.commands[0].changes[0].midi=128,p=>p.commands[0].changes[0].midi=null,p=>p.commands[0].allowedChanges=['timing'],p=>p.commands[0].changes[0].startBeat={n:1,d:0},p=>p.commands=[],p=>p.extra='tool',p=>p.schemaVersion=3,p=>{delete p.commands;p.partIds=['guitar'];p.eventIds=['verse-a:entry'];}]){
    const p=fixture().decision.operations[0].parameters;change(p);assert.throws(()=>validateProductionCompositionBatch(p));
  }
  const schema=productionCompositionParametersSchema({omitBinding:true});
  assert.deepEqual(schema.required,['schemaVersion','commands']);assert.equal(schema.additionalProperties,false);
});
test('revision, full root, score, protections and precise membership cannot drift',()=>{
  for(const mutate of [f=>f.decision.operations[0].parameters.baseRevisionId=ids.saved,f=>f.decision.operations[0].parameters.planHash='0'.repeat(64),f=>f.decision.operations[0].parameters.compositionHash='0'.repeat(64),f=>f.source.document.notes='changed',f=>f.source.document.compositionConstraints=[{occurrenceId:'verse-a',partId:'guitar',state:'hard_lock',allowedChanges:[]}],f=>f.decision.operations[0].parameters.commands[0].occurrenceId='refrain-b',f=>f.decision.operations[0].parameters.commands[0].partId='vocal']){
    const f=fixture();mutate(f);assert.throws(()=>apply(f));
  }
  const f=fixture();f.source.document.compositionConstraints=[{occurrenceId:'verse-a',partId:'guitar',state:'soft_lock',allowedChanges:['dynamics']}];rebind(f);assert.throws(()=>apply(f),/soft lock/);
});
test('canonical proposal and batch admission enforce saved symbolic and effective timing protections',()=>{
  const f=fixture(),document=f.source.document,command=f.decision.operations[0].parameters.commands[0];
  const compile=()=>compileRationalCompositionEdit({document,operation:command,selection:{occurrenceId:command.occurrenceId,partId:command.partId,allowedChanges:command.allowedChanges},baseRevisionId:ids.base});
  document.protections={schemaVersion:1,entries:[createSongProtection(document,{id:stableUuid('symbolic-proposal-lock'),class:'symbolic',scope:{occurrenceId:'verse-a',partId:'guitar'}})]};
  assert.throws(compile,/Protected symbolic/);
  assert.throws(()=>compileRationalCompositionBatch({document,commands:[command],baseRevisionId:ids.base}),/Protected symbolic/);
  document.protections={schemaVersion:1,entries:[createSongProtection(document,{id:stableUuid('timing-proposal-lock'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'guitar'},sampleRateHz:48000})]};
  assert.doesNotThrow(compile);
  document.protections={schemaVersion:1,entries:[createSongProtection(document,{id:stableUuid('vocal-timing-proposal-lock'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'vocal'},sampleRateHz:48000})]};
  command.partId='vocal';command.allowedChanges=['timing'];command.changes=[{eventId:'verse-a:vocal-note',durationBeats:{n:3,d:2}},{eventId:'verse-a:vocal-rest',startBeat:{n:3,d:2},durationBeats:{n:5,d:2}}];
  assert.throws(compile,/Protected effective_timing/);
});
test('legacy target-only proposals remain readable and mixed graphs cannot pretend the score edit already happened',()=>{
  const f=fixture();f.decision.operations[0].parameters={compositionHash:f.decision.binding.compositionHash,partIds:['guitar'],eventIds:['verse-a:entry']};
  assert.doesNotThrow(()=>validateProductionDecision(f.decision));assert.throws(()=>apply(f),/Legacy target-only/);
  const mixed=fixture();mixed.decision.operations.push(operation());
  assert.doesNotThrow(()=>previewProductionCompositionEdits({source:mixed.source,decision:mixed.decision}));
  assert.throws(()=>apply(mixed),/mixed source/);
  const report=compileProductionDecision({source:mixed.source,decision:mixed.decision});
  assert.equal(report.status,'capability_blocked');assert(report.unsatisfiedRequirements.some(item=>item.missingCapability==='composition_edits_not_applied'));
});
test('saved proposal revision can apply its parent-bound commands and retains an exact receipt',()=>{
  const f=fixture();f.source.document.production=structuredClone(f.decision);f.source.reviewedBaseRevisionId=ids.base;f.source.baseRevisionId=ids.saved;
  const result=apply(f);assert.equal(result.application.appliedFromRevisionId,ids.saved);
  assert.equal(result.afterDocument.production.binding.baseRevisionId,ids.saved);
  assert.throws(()=>materializeProductionComposition({source:{...f.source,document:result.afterDocument}}),/pending explicit/);
  const invalid=structuredClone(result.afterDocument);invalid.production.application.operations[0].changes[0].midi=55;
  assert.throws(()=>validateProductionDecision(invalid.production,{document:invalid}),/batch hash differs/);
});
test('Apply route publishes once, reports symbolic state, then reuses the exact publication after a newer edit',async()=>{
  const f=fixture();f.source.document.production=structuredClone(f.decision);
  let current={currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:f.source.document}},retained=null,appends=0;
  const request={method:'POST',pathname:`/v1/songs/${ids.song}/production-composition/apply`,body:{planRevisionId:ids.saved,productionDecisionHash:productionHash(f.decision)}};
  const options={song:async()=>({id:ids.song}),plan:async()=>current,references:async()=>[],publication:async()=>retained,assertInTransaction:async()=>true,append:async(input,opts)=>{
    appends++;await opts.beforeWrite({currentPlan:current,document:input.document});
    const publishedRevision={id:stableUuid('composition-applied'),parentRevisionId:ids.saved,document:input.document};
    current={currentRevision:publishedRevision};retained={...current,publishedRevision,publication:{...opts.publication,status:'saved'}};return retained;
  }};
  const first=await dispatchProductionCompositionRoute(request,options);assert.equal(first.status,201);assert.equal(first.body.audioProduced,false);
  const published=retained.publishedRevision;
  current={currentRevision:{...published,id:stableUuid('composition-later-edit')}};retained={...retained,...current};
  const replay=await dispatchProductionCompositionRoute(request,options);assert.equal(appends,1);assert.equal(replay.body.reused,true);
  assert.equal(replay.body.plan.publishedRevision.id,published.id);assert.equal(replay.body.plan.currentRevision.id,current.currentRevision.id);
});
test('Apply blocks stale/mismatched input and retains unknown publication outcomes without blind append',async()=>{
  const f=fixture(),request={method:'POST',pathname:`/v1/songs/${ids.song}/production-composition/apply`,body:{planRevisionId:ids.saved,productionDecisionHash:productionHash(f.decision)}};
  const options={song:async()=>({id:ids.song}),plan:async()=>({currentRevision:{id:ids.base,parentRevisionId:null,document:f.source.document}}),publication:async()=>null,append:async()=>assert.fail('must not append')};
  await assert.rejects(dispatchProductionCompositionRoute(request,options),/Song changed/);
  await assert.rejects(dispatchProductionCompositionRoute(request,{...options,publication:async()=>{throw new Error('readback unavailable');}}),/readback unavailable/);
  await assert.rejects(dispatchProductionCompositionRoute({...request,body:{...request.body,commands:[]}},options),/saved revision/);
});
test('SQL beforeWrite replays the same commands and rejects tampered documents and changed references',async()=>{
  const f=fixture();f.source.document.production=structuredClone(f.decision);f.source.reviewedBaseRevisionId=ids.base;f.source.baseRevisionId=ids.saved;
  const expected=apply(f).afterDocument;
  const Sql={UniqueIdentifier:'uuid',Request:class{input(){return this;}async query(){return {recordset:[]};}}};
  const input={tx:{},Sql,songId:ids.song,currentPlan:{currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:f.source.document}},document:expected,productionDecisionHash:productionHash(f.decision)};
  assert.equal(await assertProductionCompositionApplicationInTransaction(input),true);
  const altered=structuredClone(expected);altered.composition.events.find(e=>e.id==='verse-a:entry').midi=50;
  await assert.rejects(assertProductionCompositionApplicationInTransaction({...input,document:altered}),/command batch/);
  const changed=structuredClone(input.currentPlan);changed.currentRevision.document.notes='changed root';
  await assert.rejects(assertProductionCompositionApplicationInTransaction({...input,currentPlan:changed}),/differs from the current Song/);
});
