import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
const source=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');
const script=source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('ReviewedPlan.ts',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const names=['planningHistory','shouldObservePlanning','reconcilePlanningObservation','refreshPendingWork','refreshVisibleRecovery','act'];
const js=ts.transpileModule(names.map(name=>ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const now=Date.now();
const pending={requestMessageId:'request',status:'pending',createdAt:new Date(now-1000).toISOString(),baseRevisionId:'base',brief:'brief',style:'style',writeOriginalLyrics:false,candidateAvailable:false};
function setup(extra={}){
 const c=vm.createContext({Date,externalBusy:false,brief:'brief',style:'style',writeLyrics:false,songId:'song',plan:{currentRevision:{id:'base'}},busy:'',citationRepairWorking:false,mounted:true,initialPlanPending:false,productionWorking:false,protectionWorking:false,listeningWorking:false,transcriptionWorking:false,transcriptionDirty:false,refreshing:false,active:false,completedProposalMissing:false,planningSubmission:null,planningWatchedRequestId:'',planningError:false,observedPlanning:pending,planningClock:now,planningObservationStoppedId:'',editedPlanningInputs:false,planDirty:false,planDetailsDirty:false,compositionDirty:false,compositionRequestDirty:false,error:'',notice:'',isPollingVisible:()=>true,refresh:async()=>{},...extra});
 vm.runInContext(js,c);return c;
}
const observe=(c,h=pending,opts={})=>c.shouldObservePlanning(now,h,opts.label||'',opts.owner||'song',opts.submission||null,!!opts.edited,!!opts.dirty,opts.stoppedId||'');
test('planning parser retains source identity, timestamp and exact completed revision',()=>{
 const c=setup();const h=c.planningHistory([{id:'request',role:'user',kind:'request',content:'brief',createdAt:pending.createdAt,context:{phaseAPlanning:true,basePlanRevisionId:'base',planningInput:{style:'style',writeOriginalLyrics:false}}},{id:'notice',role:'assistant',kind:'notice',content:'saved',context:{phaseAPlanning:true,requestMessageId:'request',planningStatus:'completed',planRevisionId:'saved'}}]);
 assert.equal(h.createdAt,pending.createdAt);assert.equal(h.baseRevisionId,'base');assert.equal(h.planRevisionId,'saved');assert.equal(h.status,'completed');
});
test('only recent pending/candidate planning is observed; terminal or unbounded history is not',()=>{
 const c=setup();assert.equal(observe(c),true);assert.equal(observe(c,{...pending,status:'candidate_received'}),true);
 for(const status of ['completed','failed'])assert.equal(observe(c,{...pending,status}),false);
 for(const createdAt of [undefined,'invalid',new Date(now-25*60*1000-1).toISOString(),new Date(now+1).toISOString()])assert.equal(observe(c,{...pending,createdAt}),false);
});
test('dirty edits, changed inputs, another Song and explicit recovery review stop observation',()=>{
 const c=setup();assert.equal(observe(c,pending,{dirty:true}),false);assert.equal(observe(c,pending,{edited:true}),false);assert.equal(observe(c,pending,{stoppedId:'request'}),false);
 const submission={songId:'song',baseRevisionId:'base',brief:'brief',style:'style',writeOriginalLyrics:false,startedAt:now-1000};
 assert.equal(observe(c,pending,{submission,edited:true}),true);
 c.brief='new unsaved direction';assert.equal(observe(c,pending,{submission}),false);
 c.brief='brief';assert.equal(observe(c,pending,{submission,owner:'other'}),false);
});
test('gateway failure reconciles completed saved work with reads, without a second POST',async()=>{
 let posts=0,reads=0;const c=setup();
 c.refresh=async()=>{reads++;c.plan={currentRevision:{id:'saved'}};c.reconcilePlanningObservation({...pending,status:'completed',planRevisionId:'saved'});};
 await c.act('Planning your Song',async()=>{posts++;throw new Error('HTTP 524');});
 assert.equal(posts,1);assert.equal(reads,1);assert.equal(c.error,'');assert.match(c.notice,/without repeating/);assert.equal(c.busy,'');
});
test('pending timeout keeps checking saved status without another mutation and respects visibility',async()=>{
 let posts=0,reads=0;const c=setup();c.refresh=async()=>{reads++;c.reconcilePlanningObservation(pending);};
 await c.act('Planning your Song',async()=>{posts++;throw new Error('HTTP 524');});
 c.refreshPendingWork();c.refreshPendingWork();await Promise.resolve();assert.equal(posts,1);assert.equal(reads,3);
 c.isPollingVisible=()=>false;c.refreshPendingWork();c.refreshVisibleRecovery();assert.equal(reads,3);
 c.isPollingVisible=()=>true;c.planDetailsDirty=true;c.refreshPendingWork();assert.equal(reads,3);
});
test('unrelated request or revision cannot clear an error as a successful recovery',()=>{
 const c=setup({planningError:true,planningWatchedRequestId:'request',error:'saved error'});
 c.reconcilePlanningObservation({...pending,requestMessageId:'other',status:'completed',planRevisionId:'base'});assert.equal(c.error,'saved error');
 c.reconcilePlanningObservation({...pending,status:'completed',planRevisionId:'different'});assert.equal(c.error,'saved error');
});
test('active composition still polls, and the waiting control compiles',()=>{
 let reads=0;const c=setup({active:true,observedPlanning:null,refresh:async()=>{reads++;}});c.refreshPendingWork();assert.equal(reads,1);
 assert.doesNotThrow(()=>compile(source,{filename:'ReviewedPlan.svelte',generate:false}));
 assert.match(source,/disabled=\{actionBusy\|\|active\|\|observingPlanning\|\|!planningRecoveryAcknowledged\}/);
 assert.match(source,/<section aria-label="Planning status observation"><p role="status">\{observedPlanning\?\.status==='candidate_received'/);
 assert.match(source,/Checking the saved planning request/);
});
test('late planning failure cannot overwrite a different Song or leave the old action busy',async()=>{
 const c=setup();await c.act('Planning your Song',async()=>{c.songId='other';c.error='current Song notice';throw new Error('old failure');});
 assert.equal(c.error,'current Song notice');assert.equal(c.busy,'');
});

test('external work prevents planning submission and recovery reads',async()=>{
 const c=setup({externalBusy:true,refresh:()=>assert.fail('external busy must not reconcile a new action')});
 await c.act('Planning your Song',()=>assert.fail('external busy must not start planning'));assert.equal(c.busy,'');assert.equal(c.planningSubmission,null);
});
