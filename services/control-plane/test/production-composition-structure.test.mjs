import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture,ids,operation} from './fixtures/production-fixture.mjs';
import {productionHash,createProductionBinding,validateProductionCompositionBatch,productionCompositionParametersSchema} from '../src/production-decision.mjs';
import {materializeProductionComposition,compileProductionDecision} from '../src/production-compiler.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {buildSongRootDependencies,rebindSongRootDependencies,validateSongRootDependencies} from '../src/song-root-dependencies.mjs';
import {assertProductionCompositionApplicationInTransaction} from '../src/production-composition-repository.mjs';
import {compileRationalStructureEdit} from '../src/rational-composition-structure.mjs';
import {dispatchProductionCompositionRoute} from '../src/production-composition-api.mjs';
import {stableUuid} from '../src/domain.mjs';

const command=(action,patch={})=>({type:'edit_rational_structure',action,sourceOccurrenceId:['insert','replace'].includes(action)?'verse-a':null,targetOccurrenceId:action==='reorder'?null:action==='extend'?'verse-a':'refrain-b',newOccurrenceId:action==='insert'?'verse-copy':null,occurrenceOrder:action==='reorder'?['refrain-b','verse-a']:[],repeatCount:action==='extend'?2:1,transitionIntent:'Continue the written material into the next section.',endingIntent:'Finish the written unit and stop.',...patch});
function fixture(action='insert',patch={}){
  const f=productionFixture();f.decision.operations=[operation('edit_composition',{parameters:{schemaVersion:3,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[command(action,patch)]},requiredCapabilities:['canonical_composition']})];return f;
}
function rebind(f){f.decision.binding=createProductionBinding(f.source);Object.assign(f.decision.operations[0].parameters,{planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash});}
const apply=f=>materializeProductionComposition({source:f.source,decision:f.decision});

for(const action of ['insert','replace','extend'])test(`source-free ${action} materializes actual score, lyric placement, maps and fresh Plan provenance`,()=>{
  const f=fixture(action),before=structuredClone(f.source.document),result=apply(f),after=result.afterDocument;
  assert.deepEqual(f.source.document,before);assert.deepEqual(apply(f),result);
  assert.deepEqual(validateSongPlanDocument(after),after);
  assert.notEqual(after.composition.sourceIntegrity.canonicalDocumentSha256,before.composition.sourceIntegrity.canonicalDocumentSha256);
  assert.equal(after.composition.sourceIntegrity.canonicalDocumentSha256,productionHash(after.composition.provenance.approvedPlanDocument));
  assert.deepEqual(after.composition.provenance.approvedPlanDocument.musicalPlan,after.musicalPlan);
  assert.equal(after.composition.reviewState,'review_required');assert.equal(after.composition.provenance.planReviewId,undefined);
  assert.equal(after.composition.lyrics[0].text,before.composition.lyrics[0].text);
  assert.equal(after.musicalPlan.lyrics[0].sha256,before.musicalPlan.lyrics[0].sha256);
  assert.equal(after.musicalPlan.lyrics[0].placements.length,2);
  assert.equal(result.application.reconciliation.eventLineage.length,after.composition.events.length);
  for(const event of after.composition.events){const lineage=result.application.reconciliation.eventLineage.find(item=>item.eventId===event.id);assert(lineage);const original=before.composition.events.find(item=>item.id===lineage.sourceEventId);assert(original);for(const key of ['kind','midi','pitchesMidi','velocity','durationBeats'])assert.deepEqual(event[key],original[key]);}
  assert.equal(after.composition.events.length,action==='replace'?14:17);
  assert.deepEqual(after.composition.durationBeats,{n:action==='replace'?8:11,d:1});
  assert.equal(after.musicalPlan.durationSeconds,action==='replace'?4:6);
  assert.equal(compileProductionDecision({source:f.source,decision:f.decision}).status,'executable');
});

test('reorder preserves every occurrence and reconciles absolute score, lyric and tempo positions',()=>{
  const f=fixture('reorder');
  f.data.planDocument.musicalPlan.motifs=[];
  for(const occurrence of f.data.planDocument.musicalPlan.occurrences)occurrence.recurringIdeaIds=[];
  f.data.planSha256=productionHash(f.data.planDocument);
  for(const unit of f.data.units){unit.motifs=[];unit.planSha256=f.data.planSha256;for(const event of unit.events)delete event.motifId;}
  f.source.document={...f.data.planDocument,schemaVersion:2,composition:assembleCompositionV3(f.data)};rebind(f);
  const after=apply(f).afterDocument;
  assert.deepEqual(after.composition.occurrences.map(item=>item.id),['refrain-b','verse-a']);
  assert.deepEqual(after.composition.events.find(item=>item.id==='verse-a:entry').startBeat,{n:3,d:1});
  assert.deepEqual(after.musicalPlan.lyrics[0].placements[0].startBeat,{n:3,d:1});
  assert.deepEqual(after.musicalPlan.tempoMap,[{atBeat:{n:0,d:1},bpm:90},{atBeat:{n:3,d:1},bpm:120}]);
  assert.equal(after.composition.ending.occurrenceId,'verse-a');assert.deepEqual(validateSongPlanDocument(after),after);
});

test('motif histories, protected timing, exact sources and unqualified audio anchors reject before mutation',()=>{
  const motif=fixture('reorder');assert.throws(()=>apply(motif),/earlier placement/);
  for(const mutate of [
    f=>{f.source.document.compositionConstraints=[{occurrenceId:'refrain-b',partId:'guitar',state:'hard_lock',allowedChanges:[]}];},
    f=>{f.source.document.arrangement={clips:[{id:'retained-recording'}]};},
    f=>{f.source.document.sectionInstances=[{id:'linked-grid'}];},
    f=>{f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document,authorities:[{target:{kind:'part',id:'guitar'},mode:'audio_authoritative',bounds:null}]});}
  ]){const f=fixture();mutate(f);rebind(f);const before=structuredClone(f.source.document);assert.throws(()=>apply(f));assert.deepEqual(f.source.document,before);}
  const exact=fixture();exact.source.document.musicalPlan.referenceUses=[{referenceId:'protected-source',role:'Exact melody',exact:true,placements:[{occurrenceId:'verse-a',partId:'guitar',startBeat:{n:0,d:1},sourceStartBeat:{n:0,d:1},sourceEndBeat:{n:1,d:1}}]}];
  exact.source.document.composition.provenance.approvedPlanDocument.musicalPlan.referenceUses=structuredClone(exact.source.document.musicalPlan.referenceUses);exact.source.document.composition.sourceIntegrity.canonicalDocumentSha256=productionHash(exact.source.document.composition.provenance.approvedPlanDocument);rebind(exact);assert.throws(()=>apply(exact),/source|reference/i);
});

test('structural schema is strict and aggregate execution refuses unsafely combined scope',()=>{
  for(const patch of [{action:'delete'},{occurrenceOrder:['verse-a']},{newOccurrenceId:'verse-a'},{repeatCount:3},{sourceOccurrenceId:null},{unknown:true}]){const f=fixture('insert',patch);assert.throws(()=>apply(f));}
  const f=fixture(),second=structuredClone(f.decision.operations[0]);second.id='second';f.decision.operations.push(second);assert.throws(()=>apply(f),/one explicit structural/);
  const parameters=fixture().decision.operations[0].parameters;parameters.commands.push(command('extend'));assert.throws(()=>validateProductionCompositionBatch(parameters),/one atomic command/);
  const schema=productionCompositionParametersSchema({omitBinding:true,schemaVersion:3});assert.deepEqual(schema.required,['schemaVersion','commands']);assert.equal(schema.properties.commands.maxItems,1);
});

test('copied exact symbolic source placements preserve reviewed notes and selected source intervals',()=>{
  const f=fixture(),document=f.source.document;
  document.musicalPlan.referenceUses=[{referenceId:'source',role:'Exact melody',exact:true,placements:[{occurrenceId:'verse-a',partId:'guitar',startBeat:{n:0,d:1},sourceStartBeat:{n:0,d:1},sourceEndBeat:{n:1,d:3}}]}];
  document.composition.provenance.approvedPlanDocument.musicalPlan.referenceUses=structuredClone(document.musicalPlan.referenceUses);document.composition.sourceIntegrity.canonicalDocumentSha256=productionHash(document.composition.provenance.approvedPlanDocument);
  const references=[{id:'source',kind:'midi',reviewState:'confirmed',symbolic:{events:[{kind:'note',midi:48,velocity:96,startBeat:{n:0,d:1},durationBeats:{n:1,d:3}}]}}];
  const before=structuredClone(document),result=compileRationalStructureEdit({document,references,baseRevisionId:ids.base,command:command('insert')});
  assert.deepEqual(document,before);
  const placements=result.afterDocument.musicalPlan.referenceUses[0].placements;
  assert.equal(placements.length,2);assert.deepEqual(placements[0],before.musicalPlan.referenceUses[0].placements[0]);
  assert.deepEqual(placements[1],{...placements[0],occurrenceId:'verse-copy',startBeat:{n:4,d:1}});
  const altered=structuredClone(references);altered[0].symbolic.events[0].midi=49;
  assert.throws(()=>compileRationalStructureEdit({document,references:altered,baseRevisionId:ids.base,command:command('insert')}),/exact|source/i);
});

test('saved root roundtrips without circular production hashes and retains dependency declarations',()=>{
  for(const structural of [false,true]){
    const f=fixture();
    if(!structural)f.decision.operations=[operation('edit_composition',{compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}})];
    f.source.document.rootDependencies=buildSongRootDependencies({document:f.source.document,authorities:f.source.document.composition.parts.map(part=>({target:{kind:'part',id:part.id},mode:'score_authoritative',bounds:null}))});rebind(f);
    const before=structuredClone(f.source.document);f.source.document.production=structuredClone(f.decision);f.source.document.rootDependencies=rebindSongRootDependencies(before,f.source.document);
    assert.equal(createProductionBinding(f.source).planHash,f.decision.binding.planHash);
    const after=apply(f).afterDocument;assert.doesNotThrow(()=>validateSongRootDependencies(after.rootDependencies,after));assert.deepEqual(validateSongPlanDocument(after),after);
    assert.equal(createProductionBinding({...f.source,document:after}).planHash,after.production.binding.planHash);
    assert.deepEqual(after.rootDependencies.authorities,before.rootDependencies.authorities);
    const tampered=structuredClone(f.source.document);tampered.rootDependencies.authorities[0].mode='audio_authoritative';assert.throws(()=>materializeProductionComposition({source:{...f.source,document:tampered},decision:f.decision}),/differs from the current Song/);
  }
});

test('structural Apply uses the same transaction replay and rejects altered child lineage',async()=>{
  const f=fixture();f.source.document.production=structuredClone(f.decision);f.source.reviewedBaseRevisionId=ids.base;f.source.baseRevisionId=ids.saved;
  const result=apply(f),Sql={UniqueIdentifier:'uuid',Request:class{input(){return this;}async query(){return {recordset:[]};}}};
  const input={tx:{},Sql,songId:ids.song,currentPlan:{currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:f.source.document}},document:result.afterDocument,productionDecisionHash:productionHash(f.decision)};
  assert.equal(await assertProductionCompositionApplicationInTransaction(input),true);
  const altered=structuredClone(result.afterDocument);altered.production.application.reconciliation.eventLineage[0].sourceEventId='wrong:entry';
  await assert.rejects(assertProductionCompositionApplicationInTransaction({...input,document:altered}),/command batch/);
});

test('structural API preflight and deliberate Apply publish the exact reconciled revision once',async()=>{
  const f=fixture();f.source.document.production=structuredClone(f.decision);
  let saved={currentRevision:{id:ids.saved,parentRevisionId:ids.base,document:f.source.document}},publication=null,writes=0;
  const Sql={UniqueIdentifier:'uuid',Request:class{input(){return this;}async query(){return {recordset:[]};}}};
  const options={song:async()=>({id:ids.song}),plan:async()=>saved,references:async()=>[],publication:async()=>publication,append:async(input,settings)=>{
    await settings.beforeWrite({tx:{},Sql,currentPlan:saved,document:input.document});writes++;
    const publishedRevision={id:stableUuid('structural-api-saved'),parentRevisionId:ids.saved,document:input.document};saved={currentRevision:publishedRevision};
    publication={...saved,publishedRevision,publication:{...settings.publication,status:'saved'}};return publication;
  }};
  const pathname=`/v1/songs/${ids.song}/production-composition`,preflight=await dispatchProductionCompositionRoute({method:'GET',pathname},options);
  assert.equal(preflight.body.compilation.status,'executable');assert.equal(preflight.body.compilation.execution.producesAudio,false);
  const request={method:'POST',pathname:`${pathname}/apply`,body:{planRevisionId:preflight.body.planRevisionId,productionDecisionHash:preflight.body.productionDecisionHash}};
  const applied=await dispatchProductionCompositionRoute(request,options);assert.equal(applied.status,201);assert.equal(applied.body.audioProduced,false);
  assert.equal(applied.body.plan.currentRevision.document.musicalPlan.occurrences.length,3);
  assert.equal(applied.body.application.reconciliation.eventLineage.length,17);
  assert.equal((await dispatchProductionCompositionRoute(request,options)).body.reused,true);assert.equal(writes,1);
});
