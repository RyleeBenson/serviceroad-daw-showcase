// Production component functions and API client, with synthetic boundaries only.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {preflightSongCommit,createSongCommit} from '../src/lib/control-api.ts';
const component=await readFile(new URL('../src/lib/workspace/CommitPanel.svelte',import.meta.url),'utf8');
const ast=ts.createSourceFile('CommitPanel.ts',component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const names=['sameUuid','isValidStoredSettings','parseEnvelope','createEnvelope','preflightRequestFor','settingsSignature','setHarmonyMode','setHarmonySelected','selectAllHarmony','setProjectionEnabled','setFullScoreProjection','initializeSong','runPreflight'];
const js=ts.transpileModule(names.map(name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const base=()=>({seed:1,cot:'full',guidance_scale:1,num_inference_steps:8,semantic_min_tokens:0,semantic_max_tokens:2048,unresolvedAsInstrumental:false,useCompositionProjection:true,compositionProjectionMode:'selected_parts',compositionProjectionPartIds:['Vocal:Main']});
const choices=()=>[{id:'Verse:Chord.A',symbol:'Am',occurrenceId:'verse',startBeat:{n:0,d:1},durationBeats:{n:4,d:1}},{id:'Ending:Chord.B',symbol:'Fmaj7',occurrenceId:'ending',startBeat:{n:4,d:1},durationBeats:{n:4,d:1}}];
const plain=value=>JSON.parse(JSON.stringify(value));
function harness(overrides={}){
 const storage=new Map(),calls=[];
 const ctx=vm.createContext({disabled:false,commitPanelSemanticMaxTokens:32768,settings:base(),songId:'song-a',currentRevision:{id:'revision-a'},currentComposition:{schemaVersion:3,parts:[{id:'Vocal:Main'}],harmony:choices(),occurrences:[]},harmonyChoices:choices(),fullScoreProjection:false,pending:null,commitBusy:false,preflightBusy:false,reviewBusy:false,loadSequence:0,preflight:null,preflightInput:null,activeStatus:null,activeResult:null,statusMessage:'',errorMessage:'',notice:'',selectedTakeId:'',reviewForTakeId:'',reviewLoading:false,takeEvaluations:{},commits:[],commitListError:'',Date,makeId:()=>`id-${calls.length}`,storageKey:id=>id,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},stopPolling:()=>{},refreshCommitList:async()=>{},recoverPending:async()=>calls.push('read-status'),safeError:String,persistEnvelope:value=>{ctx.pending=value;storage.set(value.songId,JSON.stringify(value));return true;},preflightSongCommit:async(song,input)=>{calls.push(['preflight',song,plain(input)]);return {preflight:{manifestSha256:'a'.repeat(64),readiness:{ready:true}}};},...overrides});
 vm.runInContext(js,ctx);vm.runInContext(ts.transpileModule(ast.statements.find(node=>ts.isLabeledStatement(node)&&node.statement.getText(ast).startsWith('validSettings =')).statement.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ctx);return {ctx,storage,calls};
}
test('optional harmony UI compiles with exact saved events, plain omission, and no automatic chord replacement',()=>{
 compile(component,{filename:'CommitPanel.svelte',generate:false});
 for(const text of ['Harmony conditioning (optional)','Keep melody-only input unchanged','Include selected saved chord symbols','Omit native chord symbols deliberately','Select all saved harmony','Support details · harmony','no longer in this Song revision'])assert.ok(component.includes(text),text);
 assert.ok(component.includes('JSON.stringify({selection:projection.harmonySelection,lineage:projection.harmonyLineage??[]}'));
 assert.match(component,/block gaps, overlaps, and unsupported symbols rather than extend or replace a chord/);
 assert.match(component,/settings\.cot!=='full'/);assert.doesNotMatch(component,/settings\.cot\s*=/);
});
test('omitted harmony preserves the historical settings signature and adds no default field to requests',()=>{
 const h=harness();assert.equal(h.ctx.settingsSignature(base()),JSON.stringify(base()));
 const envelope=h.ctx.createEnvelope();assert.equal(Object.hasOwn(envelope.settings,'compositionProjectionHarmony'),false);
 assert.equal(Object.hasOwn(h.ctx.preflightRequestFor(envelope).settings,'compositionProjectionHarmony'),false);
 const reopened=h.ctx.parseEnvelope(JSON.stringify(envelope),'song-a');assert.equal(Object.hasOwn(reopened.settings,'compositionProjectionHarmony'),false);
});
test('include mode requires explicit event selection, preserves exact case-sensitive IDs, and never changes the Song',()=>{
 const h=harness(),before=plain(h.ctx.currentComposition);h.ctx.setHarmonyMode('canonical');assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony),{mode:'canonical',eventIds:[]});
 h.ctx.setHarmonySelected('Verse:Chord.A',true);h.ctx.setHarmonySelected('Verse:Chord.A',true);h.ctx.setHarmonySelected('verse:chord.a',true);assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Verse:Chord.A']);
 h.ctx.selectAllHarmony();assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Verse:Chord.A','Ending:Chord.B']);
 h.ctx.setHarmonySelected('Verse:Chord.A',false);assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Ending:Chord.B']);assert.deepEqual(plain(h.ctx.currentComposition),before);
});
test('deliberate omission is distinct from no choice, and reverting to unchanged removes only the optional field',()=>{
 const h=harness(),original=h.ctx.settingsSignature(h.ctx.settings);h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();const included=h.ctx.settingsSignature(h.ctx.settings);
 h.ctx.setHarmonyMode('none');assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony),{mode:'none',eventIds:[]});assert.notEqual(h.ctx.settingsSignature(h.ctx.settings),original);assert.notEqual(h.ctx.settingsSignature(h.ctx.settings),included);
 h.ctx.setHarmonyMode('');assert.equal(Object.hasOwn(h.ctx.settings,'compositionProjectionHarmony'),false);assert.equal(h.ctx.settingsSignature(h.ctx.settings),original);
});
test('changing harmony IDs invalidates preflight signature and saved envelopes own independent array copies',()=>{
 const h=harness();h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();const signature=h.ctx.settingsSignature(h.ctx.settings),envelope=h.ctx.createEnvelope(),request=h.ctx.preflightRequestFor(envelope),reopened=h.ctx.parseEnvelope(JSON.stringify(envelope),'song-a');
 h.ctx.settings.compositionProjectionHarmony.eventIds.pop();assert.notEqual(h.ctx.settingsSignature(h.ctx.settings),signature);assert.equal(envelope.settings.compositionProjectionHarmony.eventIds.length,2);
 request.settings.compositionProjectionHarmony.eventIds.pop();assert.equal(envelope.settings.compositionProjectionHarmony.eventIds.length,2);assert.equal(reopened.settings.compositionProjectionHarmony.eventIds.length,2);
});
for(const state of [{pending:{phase:'commit_submitted'}},{commitBusy:true},{preflightBusy:true},{fullScoreProjection:true},{currentComposition:{schemaVersion:2}},{settings:{...base(),useCompositionProjection:false}}])test(`blocked state cannot alter harmony choices: ${JSON.stringify(state)}`,()=>{
 const h=harness(state),before=plain(h.ctx.settings);h.ctx.setHarmonyMode('canonical');h.ctx.setHarmonySelected('Verse:Chord.A',true);h.ctx.selectAllHarmony();assert.deepEqual(plain(h.ctx.settings),before);
});
test('projection-off and export-only changes clear explicit harmony only from the new local settings',()=>{
 for(const method of ['setProjectionEnabled','setFullScoreProjection']){const h=harness();h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();const saved=h.ctx.createEnvelope();h.ctx[method](method==='setFullScoreProjection');assert.equal(Object.hasOwn(h.ctx.settings,'compositionProjectionHarmony'),false);assert.equal(saved.settings.compositionProjectionHarmony.eventIds.length,2);}
});
test('stale IDs remain visible until deliberately removed; new revision events are never silently substituted',()=>{
 const h=harness();h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();h.ctx.harmonyChoices=[{...choices()[0],id:'replacement'}];
 assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Verse:Chord.A','Ending:Chord.B']);h.ctx.setHarmonySelected('Verse:Chord.A',false);assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Ending:Chord.B']);h.ctx.setHarmonySelected('replacement',true);assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony.eventIds),['Ending:Chord.B','replacement']);
});
test('stored harmony selection rejects corruption, incompatible modes and oversized lists without normalizing IDs',()=>{
 const h=harness(),valid={...base(),compositionProjectionHarmony:{mode:'canonical',eventIds:['Harmony:A','harmony:a']}};assert.equal(h.ctx.isValidStoredSettings(valid),true);assert.equal(h.ctx.isValidStoredSettings({...base(),compositionProjectionHarmony:{mode:'none',eventIds:[]}}),true);
 for(const selection of [null,[],{mode:'invented',eventIds:[]},{mode:'canonical',eventIds:['bad id']},{mode:'canonical',eventIds:['A'.repeat(193)]},{mode:'canonical',eventIds:['duplicate','duplicate']},{mode:'none',eventIds:['unexpected']},{mode:'canonical',eventIds:[],extra:true},{mode:'canonical',eventIds:Array.from({length:100001},(_,i)=>`h${i}`)}])assert.equal(h.ctx.isValidStoredSettings({...base(),compositionProjectionHarmony:selection}),false);
 for(const patch of [{cot:'melody'},{useCompositionProjection:false},{compositionProjectionMode:'complete_score_experimental'}])assert.equal(h.ctx.isValidStoredSettings({...valid,...patch}),false);
});
test('canonical harmony never changes generation mode automatically or persists preflight while Full mode is missing',async()=>{
 const h=harness({settings:{...base(),cot:'melody'}});h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();await h.ctx.runPreflight();assert.equal(h.ctx.settings.cot,'melody');assert.equal(h.calls.length,0);assert.equal(h.storage.size,0);assert.match(h.ctx.errorMessage,/requires Chain of thought set to Full/);
});
test('new Song initialization does not inherit harmony IDs; exact submitted envelopes reopen with status reads only',async()=>{
 const h=harness();h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();const saved={...plain(h.ctx.createEnvelope()),phase:'commit_submitted'};h.storage.set('song-a',JSON.stringify(saved));h.ctx.songId='song-b';await h.ctx.initializeSong('song-b');assert.equal(Object.hasOwn(h.ctx.settings,'compositionProjectionHarmony'),false);assert.deepEqual(h.calls,[]);
 h.ctx.songId='song-a';await h.ctx.initializeSong('song-a');assert.deepEqual(plain(h.ctx.settings.compositionProjectionHarmony),saved.settings.compositionProjectionHarmony);assert.deepEqual(h.calls,['read-status']);assert.deepEqual(JSON.parse(h.storage.get('song-a')),saved);
});
test('production API client sends the same explicit harmony choice in preflight and Commit with no inferred IDs',async()=>{
 const h=harness();h.ctx.setHarmonyMode('canonical');h.ctx.selectAllHarmony();const envelope=h.ctx.createEnvelope(),request=h.ctx.preflightRequestFor(envelope),calls=[],previous=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {ok:true,status:200,json:async()=>({preflight:{}})};};
 try{await preflightSongCommit('song-a',request);await createSongCommit('song-a',{...request,manifestSha256:'a'.repeat(64)});}finally{globalThis.fetch=previous;}
 assert.equal(calls.length,2);for(const call of calls)assert.deepEqual(call.body.settings.compositionProjectionHarmony,{mode:'canonical',eventIds:['Verse:Chord.A','Ending:Chord.B']});assert.deepEqual(calls[0].body.settings,calls[1].body.settings);
});

test('disabled Commit blocks preflight and admission without persisting or dispatching',async()=>{const h=harness({disabled:true});await h.ctx.runPreflight();assert.equal(h.storage.size,0);assert.equal(h.calls.length,0); });
