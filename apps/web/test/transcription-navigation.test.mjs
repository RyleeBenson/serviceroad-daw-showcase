// Connected production-script state assertions, with explicit reactive flushes.
// No DOM, cloud execution, or musical-accuracy claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
const parent=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
const parse=value=>ts.createSourceFile('component.ts',value.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const parentAst=parse(parent),workspaceAst=parse(workspace);
const names=['referenceNotesDirty','transcriptionWorking','transcriptionDirty','actionBusy','working','openChoiceResolutionDirty','otherUnsavedChanges','hasUnsavedChanges'];
const reactive=parentAst.statements.filter(node=>ts.isLabeledStatement(node)&&node.label.text==='$'&&names.some(name=>node.statement.getText(parentAst).startsWith(name+'='))).map(node=>node.statement.getText(parentAst));
assert.equal(reactive.length,names.length);
const guard=workspaceAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='canLeaveSong').getText(workspaceAst);
const act=parentAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='act').getText(parentAst);
const js=ts.transpileModule(`function flush(){${reactive.join('\n')}reviewedPlanDirty=hasUnsavedChanges;reviewedPlanWorking=working;}\n${guard}\n${act}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function harness(overrides={}){
 let confirms=0,alerts=0;
 const ctx=vm.createContext({externalBusy:false,outlineRecoveryRefreshing:false,audioCreateWorking:false,references:[{id:'source-a'},{id:'source-b'}],referenceObservations:{},choiceResolutions:{},transcriptionWorkingByReference:{},transcriptionDirtyByReference:{},busy:'',citationRepairWorking:false,initialPlanPending:false,preparingInitialPlan:false,performerWorking:false,productionWorking:false,protectionWorking:false,listeningWorking:false,generatedPreviewWorking:false,archivedPreviewWorking:false,compositionDirty:false,compositionRequestDirty:false,planDetailsDirty:false,planDirty:false,audioPending:null,referenceText:'',writeLyricsEdited:false,briefEdited:false,styleEdited:false,plan:{currentRevision:{document:{}}},coproducerAction:'',planSaving:false,humanArrangementDirty:false,legacyArrangementDirty:false,coproducerUnsavedPlanEdits:false,coproducerMessage:'',conversationLyrics:'',conversationStyle:'',conversationReferences:'',window:{confirm:()=>{confirms++;return false;},alert:()=>alerts++},...overrides});
 vm.runInContext(js,ctx);ctx.flush();return {ctx,counts:()=>({confirms,alerts})};
}
test('reviewed-reference child bindings compile and exclude their own correction from disabling the editor',()=>{
 compile(parent,{filename:'ReviewedPlan.svelte',generate:false});
 const tag=parent.match(/<AudioTranscription[\s\S]+?\/>/)[0];
 assert.match(tag,/bind:working=\{transcriptionWorkingByReference\[r.id\]\}/);
 assert.match(tag,/bind:hasUnsavedChanges=\{transcriptionDirtyByReference\[r.id\]\}/);
 assert.match(tag,/other\.id!==r\.id/);
 assert.doesNotMatch(tag,/disabled=\{actionBusy\|\|hasUnsavedChanges\}/);
});
test('unsaved ABC correction reaches real Song navigation confirmation without pretending a save is running',async()=>{
 const h=harness({transcriptionDirtyByReference:{'source-a':true}});
 assert.equal(h.ctx.hasUnsavedChanges,true);assert.equal(h.ctx.working,false);assert.equal(h.ctx.actionBusy,true);
 assert.equal(h.ctx.canLeaveSong(),false);assert.deepEqual(h.counts(),{confirms:1,alerts:0});
 await h.ctx.act('Planning your Song',async()=>assert.fail('another mutation cannot discard unsaved ABC'));
 h.ctx.window.confirm=()=>true;assert.equal(h.ctx.canLeaveSong(),true);
 h.ctx.transcriptionDirtyByReference={};h.ctx.flush();assert.equal(h.ctx.canLeaveSong(),true);assert.equal(h.ctx.actionBusy,false);
});
test('in-flight transcription save blocks navigation and competing parent mutations until settled',async()=>{
 const h=harness({transcriptionWorkingByReference:{'source-b':true}});
 assert.equal(h.ctx.working,true);assert.equal(h.ctx.canLeaveSong(),false);assert.deepEqual(h.counts(),{confirms:0,alerts:1});
 await h.ctx.act('Planning your Song',async()=>assert.fail('competing mutation must not start'));
 h.ctx.transcriptionWorkingByReference={};h.ctx.flush();assert.equal(h.ctx.canLeaveSong(),true);
});
test('replaced reference bindings cannot leave the Song permanently dirty or busy',()=>{
 const h=harness({transcriptionWorkingByReference:{'retired-reference':true},transcriptionDirtyByReference:{'retired-reference':true}});
 assert.equal(h.ctx.working,false);assert.equal(h.ctx.hasUnsavedChanges,false);assert.equal(h.ctx.canLeaveSong(),true);
});
test('an uploaded original with an unsaved selected range is protected by the same navigation guard',()=>{
 const h=harness({audioPending:{asset:{id:'retained-original'}}});
 assert.equal(h.ctx.hasUnsavedChanges,true);assert.equal(h.ctx.working,false);assert.equal(h.ctx.canLeaveSong(),false);
 assert.match(parent,/Discard reference selection/);assert.match(parent,/original recording remains saved/);
});

test('planning cannot silently omit an unsaved text reference or uploaded audio selection',async()=>{
 const prepare=parentAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='prepare').getText(parentAst);
 const code=ts.transpileModule(prepare,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const input of [{audioPending:{asset:{id:'original'}},referenceText:''},{audioPending:null,referenceText:'unsaved reference'}]){
   const ctx=vm.createContext({initialPlanPending:false,referenceNotesDirty:false,...input,act:()=>assert.fail('unsaved source must be resolved before planning')});
   vm.runInContext(code,ctx);await assert.doesNotReject(ctx.prepare());
 }
});

// Execute the real ReviewedPlan parent callback. Reference replacement can
// return a lowercase route UUID while SongDTO retains SQL's uppercase UUID.
const reviewedPlanTag=workspace.match(/<ReviewedPlan[\s\S]+?\/>/)[0];
const reviewedPlanSaved=reviewedPlanTag.match(/onSaved=\{(saved=>\{[^}]+\})\}/)[1];
test('reviewed transcription plan saves reach the current SQL-cased Song and reject another Song or closed workspace',()=>{
 const id='ab765142-41f6-42b6-8276-a2608f63011f';
 for(const savedId of [id,id.toUpperCase()])for(const openedId of [id,id.toUpperCase()]){
  const saved={songId:savedId,currentRevision:{id:'new-reference-bound-revision'}};const choices=[],refreshes=[];
  const ctx=vm.createContext({openedSong:{id:openedId},saved,durablePlan:{currentRevision:{id:'old-revision'}},planStatus:'ready',choosePlanSelection:value=>choices.push(value),refreshSongAudio:value=>refreshes.push(value)});
  vm.runInContext(`(${reviewedPlanSaved})(saved)`,ctx);
  assert.equal(ctx.durablePlan,saved);assert.deepEqual(choices,[saved]);assert.deepEqual(refreshes,[savedId]);
 }
 for(const openedSong of [{id:'cb765142-41f6-42b6-8276-a2608f63011f'},null]){
  const original={currentRevision:{id:'retained-revision'}};
  const ctx=vm.createContext({openedSong,saved:{songId:id},durablePlan:original,planStatus:'loading',refreshSongAudio:()=>assert.fail('stale Song callback must not refresh audio'),choosePlanSelection:()=>assert.fail('stale Song callback must be ignored')});
  vm.runInContext(`(${reviewedPlanSaved})(saved)`,ctx);assert.equal(ctx.durablePlan,original);assert.equal(ctx.planStatus,'loading');
 }
});

test('source-aware production preparation blocks competing mutations and navigation until settled',async()=>{
 const h=harness({productionWorking:true});assert.equal(h.ctx.working,true);assert.equal(h.ctx.actionBusy,true);assert.equal(h.ctx.canLeaveSong(),false);
 await h.ctx.act('Planning your Song',async()=>assert.fail('production preparation owns this source revision'));
 h.ctx.productionWorking=false;h.ctx.flush();assert.equal(h.ctx.canLeaveSong(),true);
});

test('active listening participates in the same Plan mutation/navigation guard',()=>{const h=harness({listeningWorking:true});assert.equal(h.ctx.actionBusy,true);assert.equal(h.ctx.working,true);assert.equal(h.ctx.canLeaveSong(),false);h.ctx.listeningWorking=false;h.ctx.flush();assert.equal(h.ctx.canLeaveSong(),true);});

test('unsaved owner source notes remain dirty and guard navigation/listening until saved or discarded',()=>{const h=harness({referenceObservations:{'source-a':'Use my low contour'}});assert.equal(h.ctx.referenceNotesDirty,true);assert.equal(h.ctx.otherUnsavedChanges,true);assert.equal(h.ctx.hasUnsavedChanges,true);assert.equal(h.ctx.canLeaveSong(),false);h.ctx.referenceObservations={};h.ctx.flush();assert.equal(h.ctx.hasUnsavedChanges,false);});

test('saved-protection changes block competing parent mutations and navigation until the current revision is settled',async()=>{
 const h=harness({protectionWorking:true});assert.equal(h.ctx.working,true);assert.equal(h.ctx.actionBusy,true);assert.equal(h.ctx.canLeaveSong(),false);
 await h.ctx.act('Planning your Song',async()=>assert.fail('protection save owns the exact current root'));
 h.ctx.protectionWorking=false;h.ctx.flush();assert.equal(h.ctx.canLeaveSong(),true);
});


test('citation-only selection blocks navigation and competing mutations until its saved status is settled',async()=>{
 const h=harness({citationRepairWorking:true});
 assert.equal(h.ctx.working,true);assert.equal(h.ctx.actionBusy,true);assert.equal(h.ctx.hasUnsavedChanges,false);
 assert.equal(h.ctx.canLeaveSong(),false);assert.deepEqual(h.counts(),{confirms:0,alerts:1});
 await h.ctx.act('Planning your Song',async()=>assert.fail('citation selection owns this saved run'));
 h.ctx.citationRepairWorking=false;h.ctx.flush();assert.equal(h.ctx.working,false);assert.equal(h.ctx.actionBusy,false);assert.equal(h.ctx.canLeaveSong(),true);
});

test('external busy state prevents competing parent mutations without inventing unsaved edits',async()=>{const h=harness({externalBusy:true});assert.equal(h.ctx.actionBusy,true);assert.equal(h.ctx.hasUnsavedChanges,false);await h.ctx.act('Planning your Song',async()=>assert.fail('external action owns the source revision'));});
