import test from 'node:test';
import assert from 'node:assert/strict';
import {addFailedUnitMotif,removeFailedUnitMotif} from '../src/lib/workspace/failed-unit-motifs.ts';
const beat=(n,d=1)=>({n,d});
const fixture=()=>({occurrenceId:'contrast',voices:[{id:'guitar'}],events:[{id:'contrast:first',startBeat:beat(0),durationBeats:beat(1),midi:36},{id:'contrast:answer',startBeat:beat(3,2),durationBeats:beat(1,2),midi:37}],motifs:[{motifId:'sparse',startBeat:beat(0),durationBeats:beat(4),eventIds:['contrast:first']}],sourceLocks:{untouched:true}});
const options={motifs:[{id:'main'},{id:'sparse'}],duration:beat(4)};
const input={motifId:'main',relation:'variation',startBeat:'0',durationBeats:'4',eventIds:['contrast:first','contrast:answer']};
test('parent variation adds only reviewed metadata and preserves all written events and source locks',()=>{
 const unit=fixture(),before=structuredClone(unit),result=addFailedUnitMotif(unit,input,options);
 assert.deepEqual(unit,before);assert.deepEqual(result.events,before.events);assert.deepEqual(result.voices,before.voices);assert.deepEqual(result.sourceLocks,before.sourceLocks);
 assert.equal(result.motifs.length,2);assert.deepEqual(result.motifs[0],before.motifs[0]);assert.deepEqual(result.motifs[1],{occurrenceId:'contrast',motifId:'main',relation:'variation',startBeat:beat(0),durationBeats:beat(4),eventIds:input.eventIds});
 result.events[0].midi=99;result.motifs[1].eventIds.pop();assert.deepEqual(unit,before);assert.equal(input.eventIds.length,2);
});
test('unknown ideas, relations, invalid exact ranges and out-of-range events are rejected',()=>{
 for(const patch of [{motifId:'invented'},{relation:'guessed'},{startBeat:'-1'},{durationBeats:'0'},{durationBeats:'5'},{startBeat:'1/2',durationBeats:'3'},{durationBeats:'3/2'},{startBeat:'NaN'}])assert.throws(()=>addFailedUnitMotif(fixture(),{...input,...patch},options));
});
test('event evidence must be nonempty, unique, existent and belong to this occurrence',()=>{
 for(const eventIds of [[],['contrast:first','contrast:first'],['missing'],['other:first']])assert.throws(()=>addFailedUnitMotif(fixture(),{...input,eventIds},options));
 const unit=fixture();unit.events.push({id:'other:first',startBeat:beat(0),durationBeats:beat(1)});assert.throws(()=>addFailedUnitMotif(unit,{...input,eventIds:['other:first']},options));
});
test('fraction-equivalent duplicate occurrence is rejected and malformed saved list is preserved',()=>{
 const unit=fixture();unit.motifs.push({motifId:'main',startBeat:beat(0,2)});assert.throws(()=>addFailedUnitMotif(unit,input,options),/already/);
 const malformed={...fixture(),motifs:{invalid:true}};assert.throws(()=>addFailedUnitMotif(malformed,input,options),/malformed/);assert.deepEqual(malformed.motifs,{invalid:true});
});
test('remove changes one placement without changing notes; stale and noninteger indexes reject',()=>{
 const unit=addFailedUnitMotif(fixture(),input,options),before=structuredClone(unit),result=removeFailedUnitMotif(unit,1);
 assert.deepEqual(result,fixture());assert.deepEqual(unit,before);
 for(const index of [-1,2,0.5,NaN])assert.throws(()=>removeFailedUnitMotif(unit,index));
});
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const component=await readFile(new URL('../src/lib/workspace/FailedCompositionUnit.svelte',import.meta.url),'utf8');
const script=component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('component.ts',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const functions=['submitCorrection','addMotifPlacement','removeMotifPlacement'].map(name=>ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast)).join('\n');
const js=ts.transpileModule(functions,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function context(extra={}){const c=vm.createContext({structuredClone,busy:false,localBusy:false,proposal:null,changedCount:0,motifsChanged:true,reason:'Link sparse variation to the reviewed parent idea',draftUnit:fixture(),error:'',status:'',onPropose:async()=>{},...extra});vm.runInContext(js,c);return c;}
test('actual component submits metadata-only corrections for review, never directly keeps them',async()=>{
 let requests=[];const c=context({onPropose:async x=>requests.push(x)});await c.submitCorrection();assert.equal(requests.length,1);assert.deepEqual(requests[0].correctedUnit,fixture());assert.equal(c.localBusy,false);assert.match(c.status,/Nothing has been kept/);
 for(const patch of [{busy:true},{localBusy:true},{proposal:{}},{motifsChanged:false},{reason:' '}]){requests=[];await context({...patch,onPropose:async x=>requests.push(x)}).submitCorrection();assert.equal(requests.length,0);}
});
test('actual motif handlers respect pending proposals and unavailable section duration',()=>{
 let calls=0;for(const patch of [{busy:true},{localBusy:true},{proposal:{}}]){const c=context({...patch,addFailedUnitMotif:()=>calls++,removeFailedUnitMotif:()=>calls++});c.addMotifPlacement();c.removeMotifPlacement(0);}assert.equal(calls,0);
 const c=context({effectiveOccurrenceDuration:undefined});c.addMotifPlacement();assert.match(c.error,/duration is unavailable/);assert.deepEqual(c.draftUnit,fixture());
 assert.match(component,/motifId='';motifRelation='variation';motifStart='0';motifDuration='';motifEvents=\[\]/);
});
