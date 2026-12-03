// Production async component functions; isolated state/API boundaries, not browser/provider acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFile} from 'node:fs/promises';
const component=await readFile(new URL('../src/lib/workspace/CommitPanel.svelte',import.meta.url),'utf8');
const ast=ts.createSourceFile('CommitPanel.ts',component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const names=['sameUuid','runPreflight','submitCommit','recoverPending','pollCommitStatus','handleTerminal','inspectCommit','loadCommitResult','loadReview','saveReview'];
const js=ts.transpileModule(names.map(name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
const envelope=()=>({songId:'song-a',commitId:'commit-a',phase:'preflight',planRevisionId:'rev-a',manifestSha256:'a'.repeat(64),settings:{seed:1,guidance_scale:1,num_inference_steps:8,semantic_min_tokens:0,semantic_max_tokens:2048,compositionProjectionMode:'selected_parts'}});
const status=(state='running')=>({commit:{id:'commit-a',songId:'song-a'},generation:{status:state}});
function harness(overrides={}){
 const storage=new Map(),calls=[];
 const ctx=vm.createContext({disabled:false,commitPanelSemanticMaxTokens:32768,songId:'song-a',loadSequence:1,currentRevision:{id:'rev-a'},settings:envelope().settings,pending:envelope(),preflightBusy:false,commitBusy:false,preflight:null,preflightInput:null,activeStatus:null,activeResult:null,errorMessage:'',statusMessage:'',notice:'',pollingCommitId:'commit-a',pollTimer:null,selectedTakeId:'take-a',selectedTake:{id:'take-a'},successfulTakes:[{id:'take-a'}],takeEvaluations:{},canSaveReview:true,reviewBusy:false,reviewError:'',reviewNotice:'',reviewLoading:false,reviewRating:'keep',reviewWorked:[],reviewNeedsWork:[],reviewNote:'original note',Date,ControlApiError:class extends Error{},
 settingsSignature:JSON.stringify,createEnvelope:envelope,preflightRequestFor:value=>({commitId:value.commitId}),storageKey:id=>id,localStorage:{setItem:(key,value)=>storage.set(key,value)},persistEnvelope:value=>{storage.set(value.songId,structuredClone(value));ctx.pending=value;return true;},clearEnvelope:id=>storage.delete(id),safeError:String,isTerminal:value=>['succeeded','failed'].includes(value.generation.status),generationPhase:value=>value,isPollingVisible:()=>true,
 stopPolling:()=>{calls.push('stop');ctx.pollingCommitId='';},startPolling:id=>calls.push(['poll',id]),refreshCommitList:async id=>calls.push(['history',id]),onRefreshTakes:async()=>calls.push('takes'),resetReviewDraft:()=>{},getSongCommit:async()=>status(),getSongCommitResult:async()=>({result:{generation:{status:'succeeded'}}}),createSongCommit:async()=>status(),preflightSongCommit:async()=>({preflight:{manifestSha256:'a'.repeat(64),readiness:{ready:true}}}),getTakeEvaluation:async()=>({evaluation:{rating:'keep'}}),saveTakeEvaluation:async()=>({evaluation:{rating:'keep'}}),setTimeout:()=>1,...overrides});
 vm.runInContext(js,ctx);vm.runInContext(ts.transpileModule(ast.statements.find(node=>ts.isLabeledStatement(node)&&node.statement.getText(ast).startsWith('validSettings =')).statement.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,ctx);return {ctx,storage,calls,navigate:()=>{ctx.songId='song-b';ctx.loadSequence++;ctx.pending=null;ctx.activeStatus='current status';ctx.activeResult='current result';ctx.errorMessage='current error';ctx.statusMessage='current message';ctx.commitBusy=true;ctx.preflightBusy=true;ctx.pollingCommitId='new-poll';}};
}
for(const outcome of ['response','failure'])test(`late full-song admission ${outcome} cannot overwrite another Song or clear its busy state`,async()=>{
 const gate=deferred(),h=harness({createSongCommit:()=>gate.promise});const saving=h.ctx.submitCommit(envelope());
 assert.equal(h.storage.get('song-a').phase,'commit_submitted');h.navigate();outcome==='response'?gate.resolve(status()):gate.reject(new Error('old transport error'));await saving;
 assert.equal(h.ctx.activeStatus,'current status');assert.equal(h.ctx.statusMessage,'current message');assert.equal(h.ctx.errorMessage,'current error');assert.equal(h.ctx.commitBusy,true);assert.equal(h.storage.get('song-a').commitId,'commit-a');assert.deepEqual(h.calls,[]);
});
test('preflight rejection after leaving and returning to the same Song cannot clear newer work',async()=>{
 const gate=deferred(),h=harness({preflightSongCommit:()=>gate.promise});const reading=h.ctx.runPreflight();h.navigate();h.ctx.songId='song-a';h.ctx.pending=envelope();gate.reject(new Error('old failure'));await reading;assert.equal(h.ctx.preflight,null);assert.equal(h.ctx.errorMessage,'current error');assert.equal(h.ctx.preflightBusy,true);
});
for(const name of ['recoverPending','inspectCommit','loadCommitResult','handleTerminal'])test(`${name} ignores an old Song's delayed result and never refreshes current Takes`,async()=>{
 const gate=deferred(),h=harness({getSongCommit:()=>gate.promise,getSongCommitResult:()=>gate.promise});h.ctx.pending={...envelope(),phase:'commit_submitted'};
 const reading=name==='recoverPending'?h.ctx[name](true):h.ctx[name](name==='handleTerminal'?status('succeeded'):{id:'commit-a'});h.navigate();h.calls.length=0;gate.resolve(name==='recoverPending'||name==='inspectCommit'?status('succeeded'):{result:{generation:{status:'succeeded'}}});await reading;
 assert.equal(h.ctx.activeStatus,'current status');assert.equal(h.ctx.activeResult,'current result');assert.equal(h.ctx.statusMessage,'current message');assert.deepEqual(h.calls,[]);
});
test('old polling error cannot stop the new Song status watch',async()=>{
 const gate=deferred(),h=harness({getSongCommit:()=>gate.promise});const reading=h.ctx.pollCommitStatus('commit-a');h.navigate();gate.reject(new Error('old poll failure'));await reading;assert.equal(h.ctx.pollingCommitId,'new-poll');assert.equal(h.ctx.errorMessage,'current error');assert.deepEqual(h.calls,[]);
});
test('Take feedback stays attached to its original Take if selection changes while saving',async()=>{
 const gate=deferred(),h=harness({saveTakeEvaluation:async(id,input)=>{assert.equal(id,'take-a');assert.equal(input.note,'original note');return gate.promise;}});
 const saving=h.ctx.saveReview();h.ctx.selectedTakeId='take-b';h.ctx.selectedTake={id:'take-b'};gate.resolve({evaluation:{rating:'keep'}});await saving;
 assert.deepEqual(JSON.parse(JSON.stringify(h.ctx.takeEvaluations)),{'take-a':{rating:'keep'}});assert.equal(h.ctx.reviewNotice,'');assert.equal(h.ctx.reviewBusy,false);
});
for(const name of ['loadReview','saveReview'])test(`${name} cannot update feedback or clear newer busy state after Song navigation`,async()=>{
 const gate=deferred(),h=harness({getTakeEvaluation:()=>gate.promise,saveTakeEvaluation:()=>gate.promise});const pending=h.ctx[name]('take-a');h.navigate();h.ctx.reviewBusy=true;gate.resolve({evaluation:{rating:'keep'}});await pending;
 assert.deepEqual(h.ctx.takeEvaluations,{});assert.equal(h.ctx.reviewBusy,true);assert.deepEqual(h.calls,[]);
});

test('disabled Commit blocks preflight and admission without persisting or dispatching',async()=>{const h=harness({disabled:true});await h.ctx.runPreflight();assert.equal(h.storage.size,0);assert.equal(h.calls.length,0);await h.ctx.submitCommit(envelope());assert.equal(h.storage.size,0);assert.equal(h.calls.length,0); });
