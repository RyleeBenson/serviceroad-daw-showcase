import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {compile} from 'svelte/compiler';
import {previewSharedSection,linkMusicalOccurrence,inheritMusicalField} from '../src/lib/musical-plan-sections.ts';
import {reviseSharedSection,linkSharedSection,inheritSharedSectionField} from '../../../services/control-plane/src/musical-plan-sections.mjs';
function fixture(){const fields={harmonicIntent:'Minor ninth',requiredPartIds:['bass'],recurringIdeaIds:['hook']};return {parts:[{id:'bass',name:'Bass'}],motifs:[{id:'hook',description:'Returning cell'}],sectionDefinitions:[{id:'chorus',name:'Chorus',...fields}],occurrences:[{id:'c1',name:'First chorus',...structuredClone(fields),sectionDefinitionId:'chorus',sectionOverrides:[]},{id:'c2',name:'Second chorus',...structuredClone(fields),harmonicIntent:'Major lift',sectionDefinitionId:'chorus',sectionOverrides:['harmonicIntent']}]};}
test('browser shared preview matches authoritative server transformation and preserves overrides',()=>{
 const plan=fixture(),definition={...plan.sectionDefinitions[0],harmonicIntent:'Open fifth'};
 const client=previewSharedSection(plan,definition),{id,...patch}=definition;
 assert.deepEqual(client,reviseSharedSection(plan,id,patch));assert.deepEqual(client.affectedOccurrenceIds,['c1']);assert.deepEqual(client.preservedOverrideIds,['c2']);
});
test('browser linking and explicit inheritance match server semantics',()=>{
 const plan=fixture();delete plan.occurrences[1].sectionDefinitionId;delete plan.occurrences[1].sectionOverrides;
 const linked=linkMusicalOccurrence(plan,'c2','chorus');assert.deepEqual(linked,linkSharedSection(plan,'c2','chorus'));
 assert.deepEqual(inheritMusicalField(linked,'c2','harmonicIntent'),inheritSharedSectionField(linked,'c2','harmonicIntent'));
 const unlinked=linkMusicalOccurrence(linked,'c2','');assert.equal(unlinked.occurrences[1].harmonicIntent,'Major lift');assert.equal(unlinked.occurrences[1].sectionDefinitionId,undefined);
});
test('shared editing previews its scope, guards stale edits and reports unsaved draft state',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/SharedSectionEditor.svelte',import.meta.url),'utf8');compile(source,{generate:false});
 assert.match(source,/Occurrences changing:/);assert.match(source,/Local overrides preserved:/);assert.match(source,/previewBase!==JSON.stringify\(musicalPlan\)/);assert.match(source,/editingStale/);assert.match(source,/export let dirty=false/);
 const parent=await readFile(new URL('../src/lib/workspace/MusicalPlanDetails.svelte',import.meta.url),'utf8');compile(parent,{generate:false});assert.match(parent,/SharedSectionEditor.*bind:dirty/);assert.match(parent,/occurrence.sectionOverrides=\[\.\.\.new Set/);
});
