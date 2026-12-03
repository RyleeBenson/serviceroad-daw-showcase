import test from 'node:test';import assert from 'node:assert/strict';import {musicalPlanResponseSchema} from '../src/musical-plan-response-schema.mjs';
test('new planning responses require occurrence timing and the entire reviewable Plan shape',()=>{
 const s=musicalPlanResponseSchema(),plan=s.properties.musicalPlan;
 assert.deepEqual(plan.properties.occurrences.items.required,['id','name','startBeat','durationBeats','requiredPartIds','harmonicIntent','recurringIdeaIds','transitionIntent','sectionDefinitionId','sectionOverrides']);
 assert.equal(plan.required.length,17);assert.deepEqual(s.required,['musicalPlan','draftLyrics']);
 assert.deepEqual(plan.properties.occurrences.items.properties.startBeat,{$ref:'#/$defs/beat'});
});
test('the provider schema has required closed objects, bounded nesting, and fewer than 100 object properties',()=>{
 const s=musicalPlanResponseSchema();let properties=0,maxDepth=0;
 function walk(node,depth=0){if(!node||typeof node!=='object')return;if(node.type==='object'){depth++;maxDepth=Math.max(maxDepth,depth);assert.equal(node.additionalProperties,false);assert.deepEqual(node.required,Object.keys(node.properties));properties+=node.required.length;for(const v of Object.values(node.properties))walk(v,depth);}if(node.items)walk(node.items,depth);if(node.$ref)walk(s.$defs[node.$ref.split('/').at(-1)],depth);}
 // Count each schema definition once, while resolving references only for depth.
 function count(node){if(!node||typeof node!=='object')return 0;return (node.properties?Object.keys(node.properties).length+Object.values(node.properties).reduce((n,v)=>n+count(v),0):0)+(node.items?count(node.items):0);}
 walk(s);assert.ok(maxDepth<=5,`object nesting ${maxDepth}`);assert.ok(count(s)+count(s.$defs.beat)<=100);
});
test('free-text styles and exact lyrics stay open; unrequested original lyrics may remain null',()=>{
 const s=musicalPlanResponseSchema();assert.deepEqual(s.properties.musicalPlan.properties.style,{type:'string'});assert.deepEqual(s.properties.draftLyrics,{type:['string','null']});assert.deepEqual(s.properties.musicalPlan.properties.lyrics.items.properties.text,{type:'string'});
 const a=s;a.properties.musicalPlan.required.length=0;assert.equal(musicalPlanResponseSchema().properties.musicalPlan.required.length,17);
});
