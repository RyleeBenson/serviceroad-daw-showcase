import test from 'node:test';import assert from 'node:assert/strict';
import {validateMusicalSectionDefinitions,reviseSharedSection,linkSharedSection,overrideSharedSectionField,inheritSharedSectionField} from '../src/musical-plan-sections.mjs';
function fixture(){const shared={harmonicIntent:'Minor with an open fifth',requiredPartIds:['guitar','bass'],recurringIdeaIds:['hook']};return {parts:[{id:'guitar'},{id:'bass'}],motifs:[{id:'hook'}],sectionDefinitions:[{id:'chorus',name:'Main chorus',...shared}],occurrences:[{id:'chorus-1',name:'First chorus',sectionDefinitionId:'chorus',sectionOverrides:[],...structuredClone(shared),startBeat:{n:0,d:1},durationBeats:{n:16,d:1},transitionIntent:'Carry into verse'},{id:'chorus-2',name:'Second chorus',sectionDefinitionId:'chorus',sectionOverrides:['harmonicIntent'],...structuredClone(shared),harmonicIntent:'Major lift',startBeat:{n:16,d:1},durationBeats:{n:24,d:1},transitionIntent:'Stop for bridge'}]};}
test('shared section revisions preview affected occurrences and preserve local overrides and exact timing',()=>{
 const original=fixture(),result=reviseSharedSection(original,'chorus',{harmonicIntent:'Minor ninth',requiredPartIds:['guitar']});
 assert.deepEqual(result.affectedOccurrenceIds,['chorus-1','chorus-2']);assert.deepEqual(result.preservedOverrideIds,['chorus-2']);
 assert.equal(result.plan.occurrences[0].harmonicIntent,'Minor ninth');assert.equal(result.plan.occurrences[1].harmonicIntent,'Major lift');
 assert.deepEqual(result.plan.occurrences.map(o=>[o.startBeat,o.durationBeats,o.transitionIntent]),original.occurrences.map(o=>[o.startBeat,o.durationBeats,o.transitionIntent]));
 assert.equal(original.sectionDefinitions[0].harmonicIntent,'Minor with an open fifth');
});
test('linking never replaces existing local musical decisions',()=>{
 const original=fixture();delete original.occurrences[1].sectionDefinitionId;delete original.occurrences[1].sectionOverrides;
 const linked=linkSharedSection(original,'chorus-2','chorus');assert.equal(linked.occurrences[1].harmonicIntent,'Major lift');assert.deepEqual(linked.occurrences[1].sectionOverrides,['harmonicIntent']);
});
test('local edit marks its override and explicit inheritance removes only that override',()=>{
 const changed=overrideSharedSectionField(fixture(),'chorus-1','requiredPartIds',['bass']);assert.deepEqual(changed.occurrences[0].sectionOverrides,['requiredPartIds']);
 assert.deepEqual(changed.occurrences[1].requiredPartIds,['guitar','bass']);
 const inherited=inheritSharedSectionField(changed,'chorus-1','requiredPartIds');assert.deepEqual(inherited.occurrences[0].requiredPartIds,['guitar','bass']);assert.deepEqual(inherited.occurrences[0].sectionOverrides,[]);
});
test('dangling identities, hidden inherited divergence and malformed overrides fail closed; legacy plans remain valid',()=>{
 for(const mutate of [p=>p.occurrences[0].sectionDefinitionId='missing',p=>p.occurrences[0].harmonicIntent='Hidden change',p=>p.occurrences[0].sectionOverrides=['tempoMap'],p=>p.sectionDefinitions.push(p.sectionDefinitions[0]),p=>p.sectionDefinitions[0].requiredPartIds=['unknown']]){const p=fixture();mutate(p);assert.throws(()=>validateMusicalSectionDefinitions(p));}
 const legacy=fixture();delete legacy.sectionDefinitions;for(const occurrence of legacy.occurrences){delete occurrence.sectionDefinitionId;delete occurrence.sectionOverrides;}assert.equal(validateMusicalSectionDefinitions(legacy),legacy);
});
