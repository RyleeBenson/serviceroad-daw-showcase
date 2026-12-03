// Synthetic schema/identity regressions, not provider or musical acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PRODUCTION_IDENTIFIER_PATTERN,productionCompositionCatalog,productionDecisionResponseSchema,validateProductionCompositionTargets,validateProductionDecision} from '../src/production-decision.mjs';
import {productionFixture,operation} from './fixtures/production-fixture.mjs';

const branch=(schema,kind)=>schema.properties.operations.items.anyOf.find(item=>item.properties.kind.enum[0]===kind).properties;
const member=(schema,value,node)=>{
 if(node.$ref)return member(schema,value,schema.$defs[node.$ref.split('/').at(-1)]);
 if(node.anyOf)return node.anyOf.some(item=>member(schema,value,item));
 if(node.type==='array')return Array.isArray(value)&&(node.maxItems===undefined||value.length<=node.maxItems)&&value.every(item=>member(schema,item,node.items));
 if(node.type==='string')return typeof value==='string'&&(!node.pattern||new RegExp(node.pattern).test(value))&&(!node.enum||node.enum.includes(value));
 throw new Error('Unexpected schema node in exact-target contract test.');
};

test('composition target schema exposes exact event and part namespaces from the unchanged score',()=>{
 const f=productionFixture(),before=structuredClone(f.source.document),catalog=productionCompositionCatalog(f.source.document),schema=productionDecisionResponseSchema({compositionCatalog:catalog});
 assert.deepEqual(catalog.eventIds,f.source.document.composition.events.map(item=>item.id));assert.deepEqual(catalog.partIds,f.source.document.composition.parts.map(item=>item.id));
 assert.deepEqual(f.source.document,before);assert.ok(Object.isFrozen(catalog.eventIds));
 const eventId=catalog.eventIds[0],partId=catalog.partIds[0],occurrenceId=f.source.document.composition.occurrences[0].id;
 for(const kind of ['generate_from_score','edit_composition','arrange_existing_assets','place_original_audio']){
  const target=branch(schema,kind).compositionTargets;assert.ok(member(schema,[eventId],target));assert.ok(member(schema,[],target));
  for(const targetId of ['Remove the historical clip before arranging.',partId,occurrenceId,'t1','c1','invented_event',`${eventId} `])assert.equal(member(schema,[targetId],target),false,`${kind}: ${targetId}`);
 }
 assert.ok(member(schema,[partId],branch(schema,'generate_from_score').parameters.properties.selectedPartIds));
 assert.equal(member(schema,[eventId],branch(schema,'generate_from_score').parameters.properties.selectedPartIds),false);
 const [legacy,executable]=branch(schema,'edit_composition').parameters.anyOf;
 assert.ok(member(schema,[eventId],legacy.properties.eventIds));
 assert.ok(member(schema,[partId],legacy.properties.partIds));
 assert.equal(member(schema,[partId],legacy.properties.eventIds),false);
 assert.ok(member(schema,partId,executable.properties.commands.items.properties.partId));
 assert.ok(member(schema,eventId,executable.properties.commands.items.properties.changes.items.properties.eventId));
 assert.equal(member(schema,partId,executable.properties.commands.items.properties.changes.items.properties.eventId),false);
});

test('source-only context requires empty score identity arrays without inventing a composition',()=>{
 const document={notes:'Arrange a recording.'},catalog=productionCompositionCatalog(document),schema=productionDecisionResponseSchema({compositionCatalog:catalog});
 assert.deepEqual(catalog,{schemaVersion:1,partIds:[],eventIds:[]});assert.equal(document.composition,undefined);
 for(const op of schema.properties.operations.items.anyOf){assert.equal(member(schema,[],op.properties.compositionTargets),true);assert.equal(member(schema,['invented'],op.properties.compositionTargets),false);}
 for(const [kind,key] of [['generate_from_score','selectedPartIds'],['edit_composition','partIds'],['edit_composition','eventIds']]){
  const parameters=branch(schema,kind).parameters,fields=(parameters.anyOf?.[0]??parameters).properties;
  assert.equal(member(schema,[],fields[key]),true);assert.equal(member(schema,['invented'],fields[key]),false);
 }
});

test('server validation rejects unknown namespaces and keeps valid score targets without mutation',()=>{
 const f=productionFixture(),eventId=f.source.document.composition.events[0].id,partId=f.source.document.composition.parts[0].id;
 f.decision.operations[0].compositionTargets=[eventId];const before=structuredClone(f.decision);
 assert.equal(validateProductionCompositionTargets(f.decision,f.source.document),f.decision);assert.deepEqual(f.decision,before);
 for(const target of [partId,'invented_event',f.source.document.composition.occurrences[0].id]){
  const decision=structuredClone(before);decision.operations[0].compositionTargets=[target];assert.throws(()=>validateProductionCompositionTargets(decision,f.source.document),/exact existing composition event/);
 }
 for(const kind of ['generate_from_score','edit_composition']){
  const decision=structuredClone(before);decision.operations=[operation(kind,{parameters:kind==='generate_from_score'?{selectedPartIds:[eventId],purpose:'vocal',projectionAcknowledged:true}:{compositionHash:f.decision.binding.compositionHash,partIds:[partId],eventIds:[partId]}})];
  assert.throws(()=>validateProductionCompositionTargets(decision,f.source.document),/exact existing composition/);
 }
});

test('generic and stored target schemas share the unchanged bounded identifier validator',async()=>{
 const schema=productionDecisionResponseSchema(),stored=JSON.parse(await readFile(new URL('../production-decision.schema.json',import.meta.url),'utf8'));
 for(const source of [schema,stored])for(const op of source.properties.operations.items.anyOf){
  assert.equal(op.properties.compositionTargets.items.pattern,PRODUCTION_IDENTIFIER_PATTERN);
  for(const target of ['Write a new phrase.','a'.repeat(193),'_event','event\n'])assert.equal(member(source,[target],op.properties.compositionTargets),false);
  for(const target of ['event:1','part.section-note_2','a'.repeat(192)])assert.equal(member(source,[target],op.properties.compositionTargets),true);
 }
 const f=productionFixture();f.decision.operations[0].compositionTargets=['Unchanged invalid target prose.'];const raw=structuredClone(f.decision);
 assert.throws(()=>validateProductionDecision(f.decision),/stable bounded identifier/);assert.deepEqual(f.decision,raw);
 assert.ok(stored.properties.binding);assert.ok(stored.properties.application);assert.ok(stored.required.includes('schemaVersion'));
});

test('large existing scores retain the full exact catalog without exhausting the provider enum budget',()=>{
 const document={composition:{schemaVersion:3,parts:[{id:'arbitrary_sound'}],events:Array.from({length:1200},(_,i)=>({id:`custom:event_${i}`}))}};
 const before=structuredClone(document),catalog=productionCompositionCatalog(document),schema=productionDecisionResponseSchema({compositionCatalog:catalog});
 assert.equal(catalog.eventIds.length,1200);assert.deepEqual(document,before);
 assert.equal(schema.$defs?.compositionEventId,undefined);
 for(const op of schema.properties.operations.items.anyOf){assert.equal(op.properties.compositionTargets.items.pattern,PRODUCTION_IDENTIFIER_PATTERN);assert.equal(member(schema,['Arrange a better song.'],op.properties.compositionTargets),false);}
 const decision={operations:[operation('arrange_existing_assets',{compositionTargets:['custom:event_1199']})]};
 assert.doesNotThrow(()=>validateProductionCompositionTargets(decision,document));
 decision.operations[0].compositionTargets=['custom:event_1200'];assert.throws(()=>validateProductionCompositionTargets(decision,document),/exact existing composition event/);
 decision.operations[0].compositionTargets=[];assert.doesNotThrow(()=>validateProductionCompositionTargets(decision,document));
});

test('long event identities use strict pattern fallback before the per-enum string limit is exceeded',()=>{
 const document={composition:{schemaVersion:3,parts:[{id:'part'}],events:Array.from({length:251},(_,i)=>({id:`event_${'long_'.repeat(15)}${i}`}))}};
 const catalog=productionCompositionCatalog(document),schema=productionDecisionResponseSchema({compositionCatalog:catalog});
 assert.equal(schema.$defs?.compositionEventId,undefined);assert.equal(branch(schema,'arrange_existing_assets').compositionTargets.items.pattern,PRODUCTION_IDENTIFIER_PATTERN);
 assert.equal(catalog.eventIds.length,251);assert.equal(member(schema,['Describe a track.'],branch(schema,'arrange_existing_assets').compositionTargets),false);
});

test('provider schema distinguishes reference disposition and cleanup provenance from audible source use',()=>{
 const schema=productionDecisionResponseSchema(),source=branch(schema,'arrange_existing_assets');
 assert.match(schema.properties.materials.description,/Every retained hasReference source/);
 assert.match(source.materialIds.description,/provenance citations belong in evidenceIds/);
 assert.match(source.sourceRanges.description,/Cleanup with no audible source contribution uses \[\]/);
});
