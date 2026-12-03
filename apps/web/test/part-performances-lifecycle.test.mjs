import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';
const panel=await readFile(new URL('../src/lib/workspace/PartPerformances.svelte',import.meta.url),'utf8');
const parent=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
const script=panel.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('PartPerformances.ts',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const fn=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='apply');
const executable=ts.transpileModule(fn.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function fixture(){
 let finish;const pending=new Promise(resolve=>finish=resolve),received=[];
 const state={disabled:false,busy:false,error:'',disposed:false,songId:'song-a',plan:{currentRevision:{id:'revision-a'}},applyPartRecording:async()=>pending,onApplied:value=>received.push(value)};
 const context=vm.createContext(state);vm.runInContext(executable+';globalThis.invoke=apply;',context);
 return {context,finish,received};
}
test('late recording Apply cannot overwrite a new Song or a newer revision',async()=>{
 for(const change of [c=>c.disposed=true,c=>c.songId='song-b',c=>c.plan.currentRevision.id='newer-revision']){
  const f=fixture(),operation=f.context.invoke({id:'job'});assert.equal(f.context.busy,true);change(f.context);
  f.finish({plan:{songId:'song-a',currentRevision:{id:'saved-a'}}});await operation;assert.equal(f.received.length,0);assert.equal(f.context.busy,false);
 }
});
test('a still-owned Apply result is delivered once',async()=>{
 const f=fixture(),operation=f.context.invoke({id:'job'});f.finish({plan:{songId:'song-a'}});await operation;assert.equal(f.received.length,1);
});
test('performer mutations exclude navigation and score edits while pending',()=>{
 for(const [name,source] of [['PartPerformances',panel],['ReviewedPlan',parent]])compile(source,{filename:name+'.svelte',generate:false});
 assert.match(panel,/\$: working=busy/);assert.match(parent,/bind:working=\{performerWorking\}/);
 assert.match(parent,/actionBusy=externalBusy\|\|citationRepairWorking\|\|!!busy\|\|preparingInitialPlan\|\|performerWorking/);
 assert.match(parent,/readonly=\{citationRepairWorking\|\|performerWorking\|\|listeningWorking\|\|productionWorking\|\|protectionWorking\|\|transcriptionWorking\}/);assert.match(parent,/disabled=\{actionBusy\|\|active\|\|hasUnsavedChanges\|\|scoreUsesEarlierPlan\|\|performerBlocked\}/);
 assert.match(workspace,/if\(saved\.songId\.toLowerCase\(\)!==openedSong\?\.id\.toLowerCase\(\)\)return;durablePlan=saved/);
});

test('an ordinary uncertain retry retains its key; explicit new terminal attempt gets a fresh key',async()=>{
 const declaration=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='render');
 const timing=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='sourceTimingRequest');
 const code=ts.transpileModule(timing.getText(ast)+'\n'+declaration.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const stored=new Map();
 const keys=[],state={timingChoices:[],timingSelections:{},occurrenceSelections:{},localStorage:{getItem:key=>stored.get(key),setItem:(key,value)=>stored.set(key,value)},disabled:false,busy:false,error:'',songId:'song',plan:{currentRevision:{id:'revision'}},jobs:[],requestKeys:new Map(),canRender:()=>true,crypto:{randomUUID:()=>`key-${keys.length}`},createPartPerformance:async(song,input,key)=>{keys.push(key);throw Error('lost response');}};
 const c=vm.createContext(state);vm.runInContext(code,c);
 await c.render('guitar');await c.render('guitar');await c.render('guitar',true);
 assert.deepEqual(keys,['key-0','key-0','key-2']);
 assert.match(panel,/job.status==='failed'\|\|job.status==='cancelled'/);assert.match(panel,/job.status==='interrupted'/);
});
test('render controls require the selected exact available profile',()=>{
 const declaration=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='canRender');
 const code=ts.transpileModule(declaration.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const state={timingSelections:{},timingChoices:[],timingRevision:'revision',occurrences:[],occurrenceSelections:{},enabled:true,jobs:[],plan:{currentRevision:{id:'revision'}},performance:{sampleRateHz:48000,partBindings:[{partId:'guitar',profileId:'profile',profileSha256:'hash'}]},choices:{guitar:'profile'},profiles:[{id:'profile',profileSha256:'hash',available:false,sampleRates:[48000]}]};
 const c=vm.createContext(state);vm.runInContext(code,c);assert.equal(c.canRender('guitar'),false);c.profiles[0].available=true;assert.equal(c.canRender('guitar'),true);c.jobs=[{partId:'guitar',revisionId:'revision',status:'interrupted'}];assert.equal(c.canRender('guitar'),false);c.jobs=[];c.profiles[0].profileSha256='changed';assert.equal(c.canRender('guitar'),false);
});

test('instrument choices have explicit accessible names and stable part identity',()=>{
 assert.match(panel,/data-part-id=\{part.id\}/);
 assert.match(panel,/aria-label=\{`Instrument for \$\{part.name\}`\}/);
});

// Execute the real timing guard: stale revision, unavailable reference or foreign occurrence
// cannot use an otherwise valid performer binding.
test('source timing must belong to the current revision and an available selected occurrence',()=>{
 const declarations=['sourceTimingRequest','canRender'].map(name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(ast)).join('\n');
 const code=ts.transpileModule(declarations,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const state={timingSelections:{guitar:'ref'},timingChoices:[{referenceId:'ref',available:true,contentHash:'source-hash',mapSha256:'map-hash'}],timingRevision:'revision',occurrences:[{id:'section'}],occurrenceSelections:{guitar:'section'},enabled:true,jobs:[],plan:{currentRevision:{id:'revision'}},performance:{sampleRateHz:48000,partBindings:[{partId:'guitar',profileId:'profile',profileSha256:'hash'}]},choices:{guitar:'profile'},profiles:[{id:'profile',profileSha256:'hash',available:true,sampleRates:[48000]}]};
 const c=vm.createContext(state);vm.runInContext(code,c);assert.equal(c.canRender('guitar'),true);
 assert.deepEqual(JSON.parse(JSON.stringify(c.sourceTimingRequest('guitar'))),{referenceId:'ref',contentHash:'source-hash',mapSha256:'map-hash',occurrenceId:'section'});
 c.timingRevision='stale';assert.equal(c.canRender('guitar'),false);c.timingRevision='revision';
 c.timingChoices[0].available=false;assert.equal(c.canRender('guitar'),false);c.timingChoices[0].available=true;
 c.occurrenceSelections.guitar='foreign';assert.equal(c.canRender('guitar'),false);c.occurrenceSelections.guitar='section';
 c.timingSelections.guitar='foreign';assert.equal(c.canRender('guitar'),false);assert.equal(c.sourceTimingRequest('guitar'),undefined);
 c.timingSelections={};assert.equal(c.canRender('guitar'),true,'ordinary performance remains available without source timing');
});
