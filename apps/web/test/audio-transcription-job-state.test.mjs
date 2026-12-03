import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';

// Synthetic action/state coverage of the production component, with no cloud,
// provider, hydrated-browser or musical-accuracy claim.
const component=readFileSync(new URL('../src/lib/workspace/AudioTranscription.svelte',import.meta.url),'utf8');
const source=component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast=ts.createSourceFile('AudioTranscription.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const reactive=ast.statements.filter(node=>ts.isLabeledStatement(node)&&node.label.text==='$').map(node=>node.statement.getText(ast));
const declarations=ast.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isLabeledStatement(node)&&!node.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.ExportKeyword)).map(node=>node.getText(ast));
const js=ts.transpileModule(`let identity='',corrected=false;\n${declarations.join('\n')}\nfunction refresh(){${reactive.join('\n')}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const storageKey='service-road:audio-transcription:song-1:ref-1';
const reference=()=>({id:'ref-1',contentHash:'a'.repeat(64)});
const attempt=(status='queued',requestId='original-request',extra={})=>({status,identity:{songId:'song-1',refId:'ref-1',referenceSha256:'a'.repeat(64),baseRevisionId:'revision-1',requestId,sourceSha256:'b'.repeat(64)},...extra});
const page=(attempts=[],cursor=null)=>({attempts,cursor,capabilities:{configured:true,dispatchEnabled:true}});
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function harness(overrides={},storage=new Map()){
  let destroy;const calls=[];
  const ctx=vm.createContext({songId:'song-1',baseRevisionId:'revision-1',reference:reference(),disabled:false,onSaved:async()=>{},Error,
    onDestroy:fn=>{destroy=fn;},crypto:{randomUUID:()=> 'original-request'},localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    listAudioTranscriptions:async()=>page(),readAudioTranscription:async()=>({attempt:attempt()}),
    startAudioTranscription:async(...args)=>{calls.push(['start',...args]);return {attempt:attempt()};},
    recoverAudioTranscription:async(...args)=>{calls.push(['recover',...args]);return {attempt:attempt('completed')};},
    cancelAudioTranscription:async(...args)=>{calls.push(['cancel',...args]);return {attempt:attempt('running','original-request',{execution:{cancelRequested:true,status:'Running'}})};},
    attachAudioTranscription:async()=>({reference:reference()}),correctAudioTranscription:async()=>({reference:reference()}),confirmAudioTranscription:async()=>({reference:reference()}),...overrides});
  vm.runInContext(js,ctx);ctx.refresh();const evaluate=expression=>vm.runInContext(expression,ctx);
  const startDisabled=()=>!!evaluate(component.match(/<button disabled=\{([^}]+)\} onclick=\{\(\)=>void start\(\)\}>/)[1]);
  return {ctx,storage,calls,evaluate,startDisabled,destroy:()=>destroy()};
}

test('job markup compiles and distinguishes queued, running, retained response, cancellation and failure',()=>{
  compile(component,{filename:'AudioTranscription.svelte',generate:false});
  for(const text of ['Recover saved response','Request cancellation','Closing this panel or browser does not cancel','Cancellation is not confirmed','selected.failure'])assert.ok(component.includes(text),text);
  assert.doesNotMatch(source,/setInterval|setTimeout|AbortController|beforeunload|sendBeacon/,'manual status checks cannot start polling or cancel on exit');
});

for(const status of ['queued','running','outcome_unknown','response_available'])test(`${status} keeps one start UUID and prevents another inference`,async()=>{
  const h=harness({startAudioTranscription:async(...args)=>{h.calls.push(['start',...args]);return {attempt:attempt(status)};}});
  await h.ctx.load();await h.ctx.start();await h.ctx.start();
  assert.equal(h.calls.length,1);assert.equal(h.calls[0][0],'start');assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.startDisabled(),true);assert.equal(h.evaluate('selected.status'),status);
});

for(const status of ['queued','running','outcome_unknown','response_available'])test(`${status} in a later inventory page blocks start without a local UUID`,async()=>{
  const h=harness({listAudioTranscriptions:async(song,cursor)=>cursor?page([attempt(status)]):page([],'second')});
  await h.ctx.load();assert.equal(h.startDisabled(),true);await h.ctx.load(true);assert.equal(h.startDisabled(),true);await h.ctx.start();assert.equal(h.calls.length,0);
});

test('saved status checks update stale list entries and clear only an observed terminal pending attempt',async()=>{
  let saved=attempt('running');let reads=0;
  const h=harness({listAudioTranscriptions:async()=>page([attempt('running')]),readAudioTranscription:async()=>{reads++;return {attempt:saved};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.startDisabled(),true);saved=attempt('completed');await h.ctx.read(saved);
  assert.equal(h.evaluate('attempts[0].status'),'completed');assert.equal(h.storage.size,0);assert.equal(h.startDisabled(),false);assert.equal(reads,2);assert.equal(h.calls.length,0);
});

for(const status of ['cancelled','failed','completed'])test(`observed ${status} resolves the retained UUID even with an old cancel-request flag`,async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt(status,'original-request',{execution:{cancelRequested:true,terminalVerified:true}})})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.storage.size,0);assert.equal(h.startDisabled(),false);assert.equal(h.calls.length,0);
});

test('a retained response offers explicit import, never imports during GET, and clears pending only after completion',async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt('response_available','original-request',{hasRawResponse:true})})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canRecover(selected)'),true);assert.equal(h.calls.length,0);assert.equal(h.storage.size,1);
  await h.ctx.recover();assert.deepEqual(h.calls,[['recover','song-1','original-request']]);assert.equal(h.storage.size,0);assert.equal(h.evaluate('selected.status'),'completed');
});

for(const status of ['queued','running','outcome_unknown'])test(`explicit cancellation of ${status} remains unresolved until stopped state is observed`,async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt(status)})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),true);await h.ctx.cancel();
  assert.deepEqual(h.calls,[['cancel','song-1','original-request']]);assert.equal(h.evaluate('selected.status'),'running');assert.equal(h.evaluate('selected.execution.cancelRequested'),true);assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.startDisabled(),true);assert.match(h.evaluate('notice'),/not confirmed|does not prove/i);
  await h.ctx.cancel();assert.equal(h.calls.length,1,'an accepted outstanding cancel is not automatically resent');
});

for(const status of ['completed','cancelled','failed','response_available','not_found'])test(`cancel action refuses ${status}`,async()=>{
  const h=harness();h.evaluate(`selected=${JSON.stringify(attempt(status))}`);await h.ctx.cancel();assert.equal(h.calls.length,0);
});

test('lost cancellation response retains unresolved request across remount instead of claiming it stopped',async()=>{
  const storage=new Map();let cancellations=0;
  const h=harness({cancelAudioTranscription:async()=>{cancellations++;throw new Error('The transcription connection was interrupted. Check saved attempts.');}},storage);
  h.evaluate(`selected=${JSON.stringify(attempt('running'))}`);await h.ctx.cancel();
  assert.equal(cancellations,1);assert.equal(storage.get(storageKey),'original-request');assert.equal(h.evaluate('selected.status'),'running');assert.equal(h.evaluate('selected.execution.cancelRequested'),true);assert.match(h.evaluate('error'),/Check saved attempts/);
  const remounted=harness({readAudioTranscription:async()=>({attempt:attempt('outcome_unknown','original-request',{execution:{cancelRequested:true}})})},storage);
  await remounted.ctx.load();await remounted.ctx.start();assert.equal(remounted.calls.length,0);assert.equal(remounted.startDisabled(),true);
});

test('closing the panel or destroying the component never requests server cancellation',async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt('running')})},new Map([[storageKey,'original-request']]));
  await h.ctx.open();await h.ctx.open();h.destroy();assert.equal(h.calls.length,0);assert.equal(h.storage.get(storageKey),'original-request');
});

for(const operation of ['start','read','recover','cancel'])for(const change of ['song','reference','revision','destroy'])test(`late ${operation} after ${change} cannot replace current state or erase retained request`,async()=>{
  const gate=deferred(),storage=new Map([[storageKey,'original-request']]);
  let entered=0;const pendingCall=()=>{entered++;return gate.promise;};
  const h=harness({startAudioTranscription:pendingCall,readAudioTranscription:pendingCall,recoverAudioTranscription:pendingCall,cancelAudioTranscription:pendingCall},storage);
  const status=operation==='recover'?'response_available':'running';h.evaluate(`checked=true;configured=true;selected=${JSON.stringify(attempt(status,'original-request',{hasRawResponse:true}))};`);
  if(operation==='start')h.evaluate("pendingRequestId='original-request';pendingNotFound=true");
  const pending=operation==='read'?h.ctx.read(attempt('running')):h.ctx[operation]();
  assert.equal(entered,1,'the asynchronous operation must actually begin before its result is made stale');
  if(change==='song')h.ctx.songId='song-2';if(change==='reference')h.ctx.reference={id:'ref-2',contentHash:'c'.repeat(64)};if(change==='revision')h.ctx.baseRevisionId='revision-2';
  if(change==='destroy')h.destroy();else h.ctx.refresh();
  gate.resolve({attempt:attempt('completed')});await pending;
  assert.notEqual(h.evaluate('selected?.status'),'completed');assert.equal(storage.get(storageKey),'original-request');
});

test('recovering a different retained response never erases the unresolved start request',async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt('running')}),recoverAudioTranscription:async()=>({attempt:attempt('completed','older-request')})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();h.evaluate(`selected=${JSON.stringify(attempt('response_available','older-request',{hasRawResponse:true}))}`);await h.ctx.recover();
  assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.evaluate('pendingRequestId'),'original-request');assert.equal(h.startDisabled(),true);
});

test('failed saved-response import preserves evidence and never submits new inference',async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt('response_available','original-request',{hasRawResponse:true})}),recoverAudioTranscription:async()=>{throw new Error('Saved response could not be imported');}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();await h.ctx.recover();await h.ctx.start();assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.calls.length,0);assert.equal(h.evaluate('selected.status'),'response_available');assert.match(h.evaluate('error'),/could not be imported/);
});

for(const status of ['queued','running','outcome_unknown','response_available'])test(`another recording's ${status} attempt blocks a fresh start in the same Song`,async()=>{
  const other={...attempt(status),identity:{...attempt(status).identity,refId:'another-reference'}};
  const h=harness({listAudioTranscriptions:async()=>page([other])});await h.ctx.load();
  assert.equal(h.evaluate('attempts.length'),0,'the selected reference list remains scoped');assert.equal(h.evaluate('inventory.length'),1);assert.equal(h.startDisabled(),true);
  await h.ctx.start();assert.equal(h.calls.length,0);assert.match(component,/Check another recording's attempt/);
});

for(const status of ['cancelled','failed'])test(`${status} without raw response can be explicitly reconciled but never inferred again by recovery`,async()=>{
  const h=harness({readAudioTranscription:async()=>({attempt:attempt(status)}),recoverAudioTranscription:async(...args)=>{h.calls.push(['recover',...args]);return {attempt:attempt(status)};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canRecover(selected)'),false);assert.equal(h.evaluate('canReconcile(selected)'),true);assert.equal(h.evaluate('reconciledTerminalIds.size'),0);
  await h.ctx.recover();assert.deepEqual(h.calls,[['recover','song-1','original-request']]);assert.equal(h.evaluate("reconciledTerminalIds.has('original-request')"),true);assert.match(h.evaluate('notice'),/stopped attempt was reconciled/);
});

for(const executionStatus of ['Running','unverified','response_available'])test(`a completed import with ${executionStatus} execution remains blocked until execution termination is observed`,async()=>{
  let saved=attempt('completed','original-request',{execution:{status:executionStatus,cancelRequested:true}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),recoverAudioTranscription:async()=>({attempt:saved})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.startDisabled(),true);assert.equal(h.storage.size,1);assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.evaluate('canReconcile(selected)'),true);
  await h.ctx.recover();assert.equal(h.evaluate('reconciledTerminalIds.size'),0);assert.match(h.evaluate('notice'),/not been observed stopped/);
  saved=attempt('completed','original-request',{execution:{status:'Succeeded',terminalVerified:true,cancelRequested:true}});
  await h.ctx.read(saved);assert.equal(h.storage.size,0);assert.equal(h.startDisabled(),false);await h.ctx.recover();assert.equal(h.evaluate('reconciledTerminalIds.size'),1);
});

test('refreshing inventory summaries does not discard an already opened completed result',async()=>{
  const h=harness({listAudioTranscriptions:async()=>page([attempt('completed')])});
  h.evaluate(`selected=${JSON.stringify(attempt('completed','original-request',{result:{rawAbc:'original ABC',uncertainty:[]}}))}`);
  await h.ctx.load();assert.equal(h.evaluate('selected.result.rawAbc'),'original ABC');
});

test('a request saved after inventory load is reconciled instead of overwritten by a new start',async()=>{
  const h=harness();await h.ctx.load();h.storage.set(storageKey,'another-tab-request');await h.ctx.start();
  assert.equal(h.calls.length,0);assert.equal(h.storage.get(storageKey),'another-tab-request');assert.equal(h.evaluate('pendingRequestId'),'another-tab-request');assert.equal(h.startDisabled(),true);
});

test('cancellation never overwrites a different retained original start UUID',async()=>{
  const h=harness({},new Map([[storageKey,'another-tab-request']]));h.evaluate(`selected=${JSON.stringify(attempt('running'))}`);await h.ctx.cancel();
  assert.deepEqual(h.calls,[['cancel','song-1','original-request']]);assert.equal(h.storage.get(storageKey),'another-tab-request');assert.equal(h.evaluate('pendingRequestId'),'another-tab-request');
});

test('verified terminal execution without a usable response can reconcile outcome_unknown without inventing a result',async()=>{
  const saved=attempt('outcome_unknown','original-request',{hasRawResponse:false,execution:{status:'Succeeded',terminalVerified:true}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),recoverAudioTranscription:async(...args)=>{h.calls.push(['recover',...args]);return {attempt:saved};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canRecover(selected)'),false);assert.equal(h.evaluate('canReconcile(selected)'),true);assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.startDisabled(),true);
  await h.ctx.recover();assert.deepEqual(h.calls,[['recover','song-1','original-request']]);assert.equal(h.evaluate('selected.status'),'outcome_unknown');assert.equal(h.evaluate('selected.result'),undefined);assert.equal(h.storage.size,0);assert.equal(h.startDisabled(),false);assert.match(h.evaluate('notice'),/No usable saved result was imported/);
});

for(const status of ['failed','cancelled'])for(const executionStatus of ['Running','Pending','unverified'])test(`${status} with ${executionStatus} execution preserves its UUID and offers explicit cancellation`,async()=>{
  const saved=attempt(status,'original-request',{hasRawResponse:status==='failed',execution:{status:executionStatus,terminalVerified:false,cancelRequested:false}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),cancelAudioTranscription:async(...args)=>{h.calls.push(['cancel',...args]);return {attempt:{...saved,execution:{...saved.execution,cancelRequested:true}}};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),true);assert.equal(h.storage.size,1);assert.equal(h.startDisabled(),true);
  await h.ctx.cancel();assert.deepEqual(h.calls,[['cancel','song-1','original-request']]);assert.equal(h.evaluate('selected.status'),status);assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.startDisabled(),true);assert.match(h.evaluate('notice'),/Cancellation is not confirmed/);assert.equal(h.evaluate('canCancel(selected)'),false);
});

test('malformed raw response still exposes terminal reconciliation and preserves the server parsing error',async()=>{
  const saved=attempt('failed','original-request',{hasRawResponse:true,execution:{status:'Succeeded',terminalVerified:true},failure:{code:'validation_failed',message:'Saved response failed validation.'}});
  let imports=0;
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),recoverAudioTranscription:async()=>{imports++;throw new Error('Saved response failed validation. The verified terminal slot was released.');}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canRecover(selected)'),true);assert.equal(h.evaluate('canReconcile(selected)'),true);assert.equal(h.evaluate('canCancel(selected)'),false);
  await h.ctx.recover();assert.equal(imports,1);assert.equal(h.evaluate('selected.status'),'failed');assert.equal(h.evaluate('selected.hasRawResponse'),true);assert.equal(h.evaluate('selected.result'),undefined);assert.match(h.evaluate('error'),/Saved response failed validation/);assert.equal(h.evaluate('notice'),'');assert.equal(h.calls.length,0);
});

test('failed response validation with nonterminal execution stays blocked after unsuccessful recovery',async()=>{
  const saved=attempt('failed','original-request',{hasRawResponse:true,execution:{status:'Running',terminalVerified:false},failure:{code:'validation_failed',message:'Saved response failed validation.'}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),recoverAudioTranscription:async()=>{throw new Error('Saved response failed validation.');}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();await h.ctx.recover();assert.equal(h.evaluate('canCancel(selected)'),true);assert.equal(h.storage.size,1);assert.equal(h.startDisabled(),true);assert.equal(h.evaluate('selected.result'),undefined);assert.match(h.evaluate('error'),/failed validation/);
});

test('a pre-dispatch failure says not dispatched and never offers execution cancellation or terminal reconciliation',async()=>{
  const saved=attempt('failed','original-request',{inferenceStarted:false,hasRawResponse:false,failure:{code:'transcription_job_busy',message:'Another transcription owns the execution slot.'}});
  const h=harness({startAudioTranscription:async(...args)=>{h.calls.push(['start',...args]);return {attempt:saved};}});
  await h.ctx.load();await h.ctx.start();assert.equal(h.calls.length,1);assert.match(h.evaluate('notice'),/not dispatched/);assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.evaluate('canReconcile(selected)'),false);assert.equal(h.evaluate('selected.failure.message'),'Another transcription owns the execution slot.');assert.equal(h.storage.size,0);
});

test('durable-only completed list summaries cannot erase previously observed running execution state',async()=>{
  const saved=attempt('completed','original-request',{execution:{status:'Running',terminalVerified:false},result:{rawAbc:'original ABC',uncertainty:[]}});
  const h=harness({listAudioTranscriptions:async()=>page([attempt('completed')]),readAudioTranscription:async()=>({attempt:saved})});
  await h.ctx.load();await h.ctx.read(saved);assert.equal(h.startDisabled(),true);assert.equal(h.storage.size,0);
  await h.ctx.load();assert.equal(h.startDisabled(),true);assert.equal(h.evaluate('inventory[0].execution.status'),'Running');assert.equal(h.evaluate('selected.result.rawAbc'),'original ABC');
});

test('response_available with rejected evidence and a still-running execution offers explicit cancellation',async()=>{
  const saved=attempt('response_available','original-request',{hasRawResponse:true,execution:{status:'Running',terminalVerified:false},failure:{code:'validation_failed',message:'The retained evidence failed validation.'}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canRecover(selected)'),true);assert.equal(h.evaluate('canCancel(selected)'),true);assert.equal(h.startDisabled(),true);await h.ctx.cancel();assert.deepEqual(h.calls,[['cancel','song-1','original-request']]);
});

test('a saved cancel intent with stopArmed false permits one explicit Finish cancellation',async()=>{
  const saved=attempt('outcome_unknown','original-request',{execution:{status:'unverified',cancelRequested:true,stopArmed:false}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),cancelAudioTranscription:async(...args)=>{h.calls.push(['cancel',...args]);return {attempt:attempt('running','original-request',{execution:{status:'Running',cancelRequested:true,stopArmed:true}})};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),true);assert.equal(h.calls.length,0,'a fresh read never sends Stop');assert.match(component,/Finish cancellation/);
  await h.ctx.cancel();await h.ctx.cancel();assert.deepEqual(h.calls,[['cancel','song-1','original-request']]);assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.storage.get(storageKey),'original-request');assert.equal(h.startDisabled(),true);
});

for(const stopArmed of [true,undefined])test(`cancel intent with stopArmed ${stopArmed} never repeats an ambiguous Stop`,async()=>{
  const saved=attempt('running','original-request',{execution:{status:'Running',cancelRequested:true,...(stopArmed===undefined?{}:{stopArmed})}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),false);await h.ctx.cancel();assert.equal(h.calls.length,0);assert.equal(h.startDisabled(),true);
});

test('lost Finish cancellation response clears stale stopArmed false and forbids repetition until another read',async()=>{
  const saved=attempt('running','original-request',{execution:{status:'Running',cancelRequested:true,stopArmed:false}});let stops=0;
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),cancelAudioTranscription:async()=>{stops++;throw new Error('Cancellation response was lost. Check saved attempts.');}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();await h.ctx.cancel();await h.ctx.cancel();assert.equal(stops,1);assert.equal(h.evaluate('selected.execution.stopArmed'),undefined);assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.storage.size,1);assert.match(h.evaluate('error'),/response was lost/);
  await h.ctx.read(saved);assert.equal(h.evaluate('canCancel(selected)'),true,'only new server evidence that Stop remains unarmed enables another explicit action');assert.equal(stops,1);
});

test('durable-only list summaries cannot erase a known cancellation intent',async()=>{
  const saved=attempt('running','original-request',{execution:{status:'Running',cancelRequested:true,stopArmed:true}});
  const h=harness({listAudioTranscriptions:async()=>page([attempt('outcome_unknown')]),readAudioTranscription:async()=>({attempt:saved})});
  await h.ctx.load();await h.ctx.read(saved);assert.equal(h.evaluate('canCancel(selected)'),false);await h.ctx.load();assert.equal(h.evaluate('selected.execution.cancelRequested'),true);assert.equal(h.evaluate('canCancel(selected)'),false);await h.ctx.cancel();assert.equal(h.calls.length,0);
});

test('an unavailable execution read preserves known cancel intent but cannot invent stopArmed false',async()=>{
  let saved=attempt('running','original-request',{execution:{status:'Running',cancelRequested:true,stopArmed:false}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved})},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),true);
  saved=attempt('outcome_unknown','original-request',{execution:{status:'unverified',terminalVerified:false}});await h.ctx.read(saved);
  assert.equal(h.evaluate('selected.execution.cancelRequested'),true);assert.equal(h.evaluate('selected.execution.stopArmed'),undefined);assert.equal(h.evaluate('canCancel(selected)'),false);await h.ctx.cancel();assert.equal(h.calls.length,0);
});

test('cancelled before dispatch still offers explicit reconciliation for its retained admission slot',async()=>{
  const saved=attempt('cancelled','original-request',{inferenceStarted:false,hasRawResponse:false,failure:{code:'start_suppressed',message:'Start was suppressed by cancellation.'}});
  const h=harness({readAudioTranscription:async()=>({attempt:saved}),recoverAudioTranscription:async(...args)=>{h.calls.push(['recover',...args]);return {attempt:{...saved,terminalReconciled:true}};}},new Map([[storageKey,'original-request']]));
  await h.ctx.load();assert.equal(h.evaluate('canCancel(selected)'),false);assert.equal(h.evaluate('canReconcile(selected)'),true);await h.ctx.recover();assert.deepEqual(h.calls,[['recover','song-1','original-request']]);assert.equal(h.evaluate('selected.result'),undefined);assert.equal(h.evaluate('selected.terminalReconciled'),true);assert.match(h.evaluate('notice'),/undispatched request was reconciled/);
});

test('durably reconciled terminal outcome_unknown stays resolved after reopening without manufacturing a result',async()=>{
  const saved=attempt('outcome_unknown','original-request',{hasRawResponse:false,terminalReconciled:true,execution:{status:'Succeeded',terminalVerified:true}});
  for(const storage of [new Map(),new Map([[storageKey,'original-request']])]){
    const h=harness({listAudioTranscriptions:async()=>page([saved]),readAudioTranscription:async()=>({attempt:saved})},storage);
    await h.ctx.load();assert.equal(h.evaluate('reconciledTerminalIds.size'),0,'resolution survives without a local acknowledgement');assert.equal(h.startDisabled(),false);assert.equal(h.storage.size,0);assert.equal(h.evaluate('inventory[0].result'),undefined);assert.equal(h.calls.length,0,'reopening does not submit any inference');
  }
});

test('terminalReconciled alone never resolves an outcome_unknown whose execution is still unverified',async()=>{
  const saved=attempt('outcome_unknown','original-request',{terminalReconciled:true,execution:{status:'unverified',terminalVerified:false}});
  const h=harness({listAudioTranscriptions:async()=>page([saved]),readAudioTranscription:async()=>({attempt:saved})},new Map([[storageKey,'original-request']]));await h.ctx.load();assert.equal(h.startDisabled(),true);assert.equal(h.storage.size,1);
});
