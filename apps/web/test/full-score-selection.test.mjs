import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';
const source=await readFile(new URL('../src/lib/workspace/CommitPanel.svelte',import.meta.url),'utf8');
const script=source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('commit.ts',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const names=['setFullScoreProjection','setProjectionEnabled','isValidStoredSettings','settingsSignature','setProjectionPartSelected'];
const js=ts.transpileModule(names.map(name=>ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const settings={seed:1,cot:'full',guidance_scale:1,num_inference_steps:8,semantic_min_tokens:0,semantic_max_tokens:2048,unresolvedAsInstrumental:false,useCompositionProjection:true,compositionProjectionPartIds:[]};
function context(extra={}){const c=vm.createContext({settings:structuredClone(settings),currentComposition:{schemaVersion:3,parts:[{id:'guitar'},{id:'bass'},{id:'drums'}]},pending:null,commitBusy:false,preflightBusy:false,fullScoreProjection:false,disabled:false,...extra});vm.runInContext(js,c);return c;}
test('explicit full-score selection includes every current part; disabling clears mode and selection',()=>{
 const c=context();c.setFullScoreProjection(true);assert.equal(c.settings.compositionProjectionMode,'complete_score_experimental');assert.deepEqual(Array.from(c.settings.compositionProjectionPartIds),['guitar','bass','drums']);
 c.setProjectionEnabled(false);assert.equal(c.settings.useCompositionProjection,false);assert.equal(c.settings.compositionProjectionMode,'selected_parts');assert.equal(c.settings.compositionProjectionPartIds.length,0);
});
test('submitted or busy requests cannot switch mode; full selection cannot drop individual parts',()=>{
 for(const patch of [{pending:{phase:'commit_submitted'}},{commitBusy:true},{preflightBusy:true},{currentComposition:{schemaVersion:2}}]){const c=context(patch);c.setFullScoreProjection(true);assert.equal(c.settings.compositionProjectionMode,undefined);}
 const c=context({fullScoreProjection:true});c.setProjectionPartSelected('guitar',false);assert.equal(c.settings.compositionProjectionPartIds.length,0);
});
test('saved envelopes require valid mode and bounded IDs; mode changes invalidate preflight settings',()=>{
 const c=context();const full={...settings,compositionProjectionMode:'complete_score_experimental',compositionProjectionPartIds:['guitar','bass','drums']};
 assert.equal(c.isValidStoredSettings(full),true);assert.equal(c.isValidStoredSettings({...full,compositionProjectionMode:'selected_parts'}),false);assert.equal(c.isValidStoredSettings({...full,compositionProjectionMode:'invented'}),false);assert.equal(c.isValidStoredSettings({...full,compositionProjectionPartIds:Array.from({length:65},(_,i)=>String(i))}),false);
 assert.notEqual(c.settingsSignature({...full,compositionProjectionPartIds:['guitar']}),c.settingsSignature({...full,compositionProjectionMode:'selected_parts',compositionProjectionPartIds:['guitar']}));
});
test('native selection allows one Vocal and one Ins and never assigns two parts to the same native lane',()=>{
 const choices=[{id:'lead',eligible:true,nativeLane:'Vocal'},{id:'choir',eligible:true,nativeLane:'Vocal'},{id:'guitar',eligible:true,nativeLane:'Ins'},{id:'bass',eligible:true,nativeLane:'Ins'}];
 const c=context({selectedProjectionPartIds:[],projectionPartChoices:choices});
 const select=id=>{c.selectedProjectionPartIds=c.settings.compositionProjectionPartIds;c.setProjectionPartSelected(id,true);};
 select('lead');select('choir');assert.deepEqual(Array.from(c.settings.compositionProjectionPartIds),['lead']);
 select('guitar');select('bass');assert.deepEqual(Array.from(c.settings.compositionProjectionPartIds),['lead','guitar']);
 c.selectedProjectionPartIds=c.settings.compositionProjectionPartIds;c.setProjectionPartSelected('lead',false);select('choir');assert.deepEqual(Array.from(c.settings.compositionProjectionPartIds),['guitar','choir']);
});
test('v2 selections without native lane metadata retain their existing two-part behavior',()=>{
 const c=context({currentComposition:{schemaVersion:2},selectedProjectionPartIds:[],projectionPartChoices:[{id:'one',eligible:true},{id:'two',eligible:true}]});
 c.setProjectionPartSelected('one',true);c.selectedProjectionPartIds=c.settings.compositionProjectionPartIds;c.setProjectionPartSelected('two',true);assert.deepEqual(Array.from(c.settings.compositionProjectionPartIds),['one','two']);
});
test('non-native export notation cannot submit even if an older server reports ready or a saved envelope is retried',async()=>{
 const submit=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='submitCommit').getText(ast);
 const code=ts.transpileModule(submit,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const c=vm.createContext({commitBusy:false,disabled:false,errorMessage:'',persistEnvelope:()=>assert.fail('export must not persist admission'),createSongCommit:()=>assert.fail('export must not create a provider job')});vm.runInContext(code,c);
 for(const phase of ['preflight','commit_submitted'])await c.submitCommit({phase,manifestSha256:'a'.repeat(64),settings:{compositionProjectionMode:'complete_score_experimental'}});
 assert.match(c.errorMessage,/non-native full-score export/);assert.match(source,/settings\.compositionProjectionMode !== 'complete_score_experimental'/);
});
test('UI compiles with explicit experimental warning, exact coverage and percussion mapping disclosures',()=>{
 compile(source,{filename:'CommitPanel.svelte',generate:false});assert.match(source,/Inspect complete-score export \(not for generation\)/);assert.match(source,/does not prove that it follows those notes/);assert.match(source,/Complete ABC lane and source-voice mapping/);assert.match(source,/Exact percussion mappings/);
});
test('render workspace displays canonical score sections instead of falsely claiming the Plan is empty',async()=>{
 const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');compile(workspace,{filename:'SongWorkspace.svelte',generate:false});assert.match(workspace,/composition\?\.schemaVersion === 3/);assert.match(workspace,/aria-label="Canonical composition sequence"/);assert.match(workspace,/score\.occurrences as occurrence,index/);
});

test('disabled parent prevents selection changes and submission independently of markup',async()=>{
 const c=context({disabled:true,selectedProjectionPartIds:[],projectionPartChoices:[{id:'guitar',eligible:true}]});
 c.setProjectionPartSelected('guitar',true);assert.equal(c.settings.compositionProjectionPartIds.length,0);
 const submit=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='submitCommit').getText(ast);
 const ui=vm.createContext({disabled:true,commitBusy:false,errorMessage:'unchanged',persistEnvelope:()=>assert.fail('busy parent must not persist'),createSongCommit:()=>assert.fail('busy parent must not dispatch')});
 vm.runInContext(ts.transpileModule(submit,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ui);
 await ui.submitCommit({settings:{compositionProjectionMode:'complete_score_experimental'}});assert.equal(ui.errorMessage,'unchanged');
});
