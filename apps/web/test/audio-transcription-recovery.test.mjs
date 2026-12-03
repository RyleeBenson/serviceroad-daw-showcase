import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {compile} from 'svelte/compiler';

// Offline action/state tests follow the repository's existing component VM pattern.
// Template guard checks do not claim hydrated-browser or live-provider acceptance.
const component = readFileSync(new URL('../src/lib/workspace/AudioTranscription.svelte', import.meta.url), 'utf8');
const source = component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('AudioTranscription.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const reactive = ast.statements.filter(node => ts.isLabeledStatement(node) && node.label.text === '$').map(node => node.statement.getText(ast));
const declarations = ast.statements.filter(node => !ts.isImportDeclaration(node) && !ts.isLabeledStatement(node) && !node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).map(node => node.getText(ast));
const js = ts.transpileModule(`let identity='',corrected=false;\n${declarations.join('\n')}\nfunction refresh(){${reactive.join('\n')}}`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const reference = () => ({id:'ref-1',contentHash:'a'.repeat(64)});
const attempt = (status='completed', requestId='saved-request') => ({status,identity:{songId:'song-1',refId:'ref-1',referenceSha256:'a'.repeat(64),baseRevisionId:'revision-1',requestId,sourceSha256:'b'.repeat(64)},...(status==='completed'?{result:{rawAbc:'X:1\nK:C\nC D E F|',uncertainty:{warnings:['mixed_audio'],confidence:null}}}:{})});
const page = (attempts=[],cursor=null) => ({attempts,cursor,capabilities:{configured:true,dispatchEnabled:true}});
const deferred = () => {let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function harness(overrides={},storage=new Map()) {
  let destroy;
  const ctx=vm.createContext({songId:'song-1',baseRevisionId:'revision-1',reference:reference(),disabled:false,onSaved:async()=>{},Error,
    onDestroy:fn=>{destroy=fn;},crypto:{randomUUID:()=> 'one-stable-uuid'},localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    listAudioTranscriptions:async()=>page(),readAudioTranscription:async()=>({attempt:attempt()}),startAudioTranscription:async()=>({attempt:attempt()}),attachAudioTranscription:async()=>({reference:reference()}),correctAudioTranscription:async()=>({reference:reference()}),confirmAudioTranscription:async()=>({reference:reference()}),...overrides});
  vm.runInContext(js,ctx);ctx.refresh();
  const evaluate=expression=>vm.runInContext(expression,ctx);
  const startDisabled=()=>{const expression=component.match(/<button disabled=\{([^}]+)\} onclick=\{\(\)=>void start\(\)\}>/)[1];return !!evaluate(expression);};
  const attachDisabled=()=>!!evaluate(component.match(/<button disabled=\{([^}]+)\} onclick=\{\(\)=>void attach\(\)\}>/)[1]);
  return {ctx,storage,evaluate,startDisabled,attachDisabled,destroy:()=>destroy()};
}

test('component compiles and exposes uncertainty and correction warnings in visible markup',()=>{
  compile(component,{filename:'AudioTranscription.svelte',generate:false});
  assert.match(component,/warningText\(selected\.result\.uncertainty\)/);
  assert.match(component,/warningText\(reference\.transcription\.uncertainty\)/);
  assert.match(component,/warningText\(reference\.transcription\.parserWarnings\)/);
  assert.match(component,/class="warning">\{warning\.replaceAll/);
  assert.match(component,/role="alert">\{reference\.importFailure\.message\}/);
  const h=harness();
  assert.deepEqual(Array.from(h.evaluate("warningText({warnings:['mixed_audio'],coverage:'partial',confidence:null})")),['mixed_audio','Coverage: partial','Confidence has not been calibrated.']);
});

test('lost start response retains request UUID and blocks another dispatch until reconciled',async()=>{
  const submissions=[];
  const h=harness({startAudioTranscription:async(...args)=>{submissions.push(args);throw new Error('The transcription response could not be read. Check saved attempts.');}});
  await h.ctx.load();assert.equal(h.startDisabled(),false);
  await h.ctx.start();
  assert.equal(submissions.length,1);assert.equal(submissions[0][3],'one-stable-uuid');
  assert.equal(h.storage.get('service-road:audio-transcription:song-1:ref-1'),'one-stable-uuid');
  assert.equal(h.evaluate('pendingRequestId'),'one-stable-uuid');assert.equal(h.startDisabled(),true);
  assert.match(h.evaluate('error'),/Check saved attempts/);
});

test('a remounted component reads the retained request without dispatching and clears only a completed attempt',async()=>{
  const storage=new Map([['service-road:audio-transcription:song-1:ref-1','original-request']]);
  let status='outcome_unknown';const reads=[];
  const h=harness({readAudioTranscription:async(...args)=>{reads.push(args);return {attempt:attempt(status,'original-request')};},startAudioTranscription:async()=>{assert.fail('recovery must never dispatch');}},storage);
  await h.ctx.open();assert.equal(h.evaluate('selected.status'),'outcome_unknown');assert.equal(h.startDisabled(),true);
  assert.equal(storage.size,1);
  status='completed';await h.ctx.load();
  assert.equal(h.evaluate('selected.identity.requestId'),'original-request');assert.equal(storage.size,0);
  assert.deepEqual(reads,[['song-1','original-request'],['song-1','original-request']]);
});

test('not-found recovery preserves the submitted UUID and continues blocking dispatch',async()=>{
  const storage=new Map([['service-road:audio-transcription:song-1:ref-1','missing-request']]);
  const h=harness({readAudioTranscription:async()=>({attempt:attempt('not_found','missing-request')})},storage);
  await h.ctx.load();assert.equal(h.startDisabled(),true);assert.equal(storage.size,1);
});

test('all inventory pages must load before a fresh dispatch; unresolved later pages keep it blocked',async()=>{
  for(const unresolved of [false,true]) {
    const calls=[];
    const h=harness({listAudioTranscriptions:async(song,cursor)=>{calls.push([song,cursor]);return cursor?page(unresolved?[attempt('outcome_unknown')]:[]):page([], 'page-two');}});
    await h.ctx.load();assert.equal(h.startDisabled(),true);
    await h.ctx.load(true);assert.equal(h.evaluate('cursor'),null);assert.equal(h.startDisabled(),unresolved);
    assert.deepEqual(calls,[['song-1',undefined],['song-1','page-two']]);
  }
});

for(const operation of ['attach','saveCorrection','confirm']) for(const change of ['song','reference','revision','destroy']) test(`${operation} suppresses stale onSaved after ${change} changes`,async()=>{
  const gate=deferred();let saved=0;
  const h=harness({attachAudioTranscription:()=>gate.promise,correctAudioTranscription:()=>gate.promise,confirmAudioTranscription:()=>gate.promise,onSaved:async()=>{saved++;}});
  h.evaluate(`selected=${JSON.stringify(attempt())};accepted=true;`);
  const pending=h.ctx[operation]();
  if(change==='song')h.ctx.songId='song-2';
  if(change==='reference')h.ctx.reference={id:'ref-2',contentHash:'c'.repeat(64)};
  if(change==='revision')h.ctx.baseRevisionId='revision-2';
  if(change==='destroy')h.destroy();else h.ctx.refresh();
  gate.resolve({reference:reference()});await pending;assert.equal(saved,0);
});

test('old inventory cannot replace the currently selected Song state',async()=>{
  const gate=deferred();const h=harness({listAudioTranscriptions:()=>gate.promise});
  const loading=h.ctx.load();h.ctx.songId='song-2';h.ctx.refresh();gate.resolve(page([attempt()]));await loading;
  assert.equal(h.evaluate('attempts.length'),0);assert.equal(h.evaluate('checked'),false);assert.equal(h.evaluate('busy'),false);
});

test('a verified not-found response retries only the original UUID, and an unreadable retry stays blocked',async()=>{
  const storage=new Map([['service-road:audio-transcription:song-1:ref-1','original-request']]);const submissions=[];
  const h=harness({readAudioTranscription:async()=>{throw Object.assign(new Error('No attempt found'),{code:'not_found'});},startAudioTranscription:async(...args)=>{submissions.push(args);throw new Error('Check saved attempts');}},storage);
  await h.ctx.load();assert.equal(h.evaluate('pendingNotFound'),true);assert.equal(h.startDisabled(),true,'fresh start stays disabled; a separate explicit retry control is required');
  assert.match(component,/Retry the same saved request/);
  await h.ctx.start();await h.ctx.start();
  assert.equal(submissions.length,1);assert.equal(submissions[0][3],'original-request');assert.equal(h.evaluate('pendingNotFound'),false);assert.equal(storage.values().next().value,'original-request');
});

test('start action independently refuses incomplete inventory, unavailable provider and unresolved attempts',async()=>{
  for(const state of ["checked=false;configured=true", "checked=true;configured=false", "checked=true;configured=true;cursor='later'", "checked=true;configured=true;pendingRequestId='unresolved'",`checked=true;configured=true;attempts=[${JSON.stringify(attempt('outcome_unknown'))}]`]) {
    const h=harness({startAudioTranscription:async()=>assert.fail('unsafe start must not reach network')});h.evaluate(state);await h.ctx.start();assert.equal(h.storage.size,0);
  }
});

test('review requires fresh acknowledgement after draft or revision changes',async()=>{
  let saved=0;const h=harness({onSaved:async()=>saved++});
  h.evaluate('accepted=false');await h.ctx.confirm();assert.equal(saved,0);
  h.evaluate("accepted=true;draft='unsaved correction'");h.ctx.refresh();await h.ctx.confirm();assert.equal(saved,0);
  h.evaluate("draft='';accepted=true");h.ctx.baseRevisionId='revision-2';h.ctx.refresh();await h.ctx.confirm();assert.equal(saved,0);assert.equal(h.evaluate('accepted'),false);
  assert.match(component,/oninput=\{\(\)=>accepted=false\}/);
});

test('corrected notation is submitted unchanged and a current successful save calls onSaved once',async()=>{
  let saved=0;let input;const h=harness({correctAudioTranscription:async(...args)=>{input=args;return {reference:reference()};},onSaved:async()=>saved++});
  h.evaluate("draft='X:1\\nK:C\\nC D E F|' ");h.ctx.refresh();await h.ctx.saveCorrection();
  assert.equal(input[0],'song-1');assert.equal(input[1],h.ctx.reference);assert.equal(input[2],'revision-1');assert.equal(input[3],'X:1\nK:C\nC D E F|');assert.equal(saved,1);
});

test('ABC draft and in-flight save expose separate navigation states and failed saves retain the correction',async()=>{
  const gate=deferred();let saves=0;
  const h=harness({correctAudioTranscription:async()=>{saves++;await gate.promise;throw new Error('Save interrupted');}});
  h.ctx.reference={...reference(),contentHash:'d'.repeat(64),transcription:{currentAbc:'saved ABC'}};h.ctx.refresh();
  assert.equal(h.evaluate('hasUnsavedChanges'),false);assert.equal(h.evaluate('working'),false);
  h.evaluate("draft='corrected ABC';accepted=true");h.ctx.refresh();
  assert.equal(h.evaluate('hasUnsavedChanges'),true);
  const saving=h.ctx.saveCorrection();h.ctx.refresh();
  assert.equal(h.evaluate('working'),true);await h.ctx.saveCorrection();assert.equal(saves,1);
  gate.resolve();await saving;h.ctx.refresh();
  assert.equal(h.evaluate('working'),false);assert.equal(h.evaluate('hasUnsavedChanges'),true);assert.equal(h.evaluate('draft'),'corrected ABC');
  h.ctx.discardCorrection();h.ctx.refresh();
  assert.equal(h.evaluate('draft'),'saved ABC');assert.equal(h.evaluate('hasUnsavedChanges'),false);assert.equal(h.evaluate('accepted'),false);assert.equal(saves,1);
});

test('an unsaved correction remains dirty when its panel is closed and clears on teardown',async()=>{
  const h=harness();h.ctx.reference={...reference(),contentHash:'d'.repeat(64),transcription:{currentAbc:'saved ABC'}};h.ctx.refresh();
  h.evaluate("opened=true;draft='unsaved ABC'");h.ctx.refresh();await h.ctx.open();h.ctx.refresh();
  assert.equal(h.evaluate('opened'),false);assert.equal(h.evaluate('hasUnsavedChanges'),true);
  h.destroy();assert.equal(h.evaluate('hasUnsavedChanges'),false);assert.equal(h.evaluate('working'),false);
});

test('attachment verifies current Song, reference, content identity, and completed usable notation independently of markup',async()=>{
  let saves=0;const h=harness({attachAudioTranscription:async()=>{saves++;return {reference:reference()};}});
  const good=attempt();
  for(const value of [
    {...good,status:'response_available'},
    {...good,identity:{...good.identity,songId:'different-song'}},
    {...good,identity:{...good.identity,refId:'different-reference'}},
    {...good,identity:{...good.identity,referenceSha256:'c'.repeat(64)}},
    {...good,result:{rawAbc:null}},
    {...good,result:{rawAbc:''}}
  ]){h.evaluate(`selected=${JSON.stringify(value)}`);await h.ctx.attach();}
  assert.equal(saves,0);h.evaluate(`selected=${JSON.stringify(good)}`);await h.ctx.attach();assert.equal(saves,1);
  h.ctx.reference={...reference(),transcription:{currentAbc:'already retained'}};await h.ctx.attach();assert.equal(saves,1);
});

// SQL-backed Song/reference UUIDs can be uppercase while retained attempt UUIDs
// are normalized lowercase by the API. Exercise production markup and handler.
const uuidSong='ab765142-41f6-42b6-8276-a2608f63011f';
const uuidRef='bb765142-41f6-42b6-8276-a2608f63011f';
const uuidRequest='5f18223a-7a19-4f31-9bd7-b37e387dbf6e';
const uuidAttempt=()=>({...attempt(),identity:{...attempt().identity,songId:uuidSong,refId:uuidRef,requestId:uuidRequest}});

for(const upperReference of [false,true]) test(`SQL uppercase Song UUID enables saved review and handler (uppercase reference: ${upperReference})`,async()=>{
  const calls=[];let saves=0;
  const selected=uuidAttempt();
  const h=harness({songId:uuidSong.toUpperCase(),reference:{...reference(),id:upperReference?uuidRef.toUpperCase():uuidRef},
    listAudioTranscriptions:async()=>page([selected]),readAudioTranscription:async()=>({attempt:selected}),
    attachAudioTranscription:async(...args)=>{calls.push(args);return {reference:reference()};},onSaved:async()=>saves++,
    startAudioTranscription:async()=>assert.fail('reviewing a retained result must not repeat inference')});
  await h.ctx.load();assert.equal(h.evaluate('attempts.length'),1,'saved result remains matched to the source');
  await h.ctx.read(selected);assert.equal(h.evaluate('busy'),false);assert.equal(h.attachDisabled(),false);
  await h.ctx.attach();assert.equal(calls.length,1);assert.equal(saves,1);
  assert.equal(calls[0][0],uuidSong.toUpperCase());assert.equal(calls[0][1],h.ctx.reference);
  assert.equal(calls[0][2],'revision-1');assert.equal(calls[0][3],uuidRequest);
});

test('matching recognizes case-only provenance request UUID differences after reference replacement',async()=>{
  const selected=uuidAttempt();
  const h=harness({songId:uuidSong.toUpperCase(),reference:{...reference(),id:'replacement-reference',provenance:{transcriptionRequestId:uuidRequest.toUpperCase()}},listAudioTranscriptions:async()=>page([selected])});
  await h.ctx.load();assert.equal(h.evaluate('attempts.length'),1);
  await h.ctx.read(selected);assert.equal(h.attachDisabled(),true,'provenance match does not authorize attaching an old source');
});

test('UUID case handling does not relax Song/reference binding, exact hashes, busy state, or stale revision checks',async()=>{
  const good=uuidAttempt();let calls=0;
  const h=harness({songId:uuidSong.toUpperCase(),reference:{...reference(),id:uuidRef.toUpperCase()},attachAudioTranscription:async()=>{calls++;return {reference:reference()};}});
  for(const identity of [
    {...good.identity,songId:'cb765142-41f6-42b6-8276-a2608f63011f'},
    {...good.identity,refId:'db765142-41f6-42b6-8276-a2608f63011f'},
    {...good.identity,referenceSha256:good.identity.referenceSha256.toUpperCase()},
    {...good.identity,referenceSha256:'b'.repeat(64)}
  ]){h.evaluate(`selected=${JSON.stringify({...good,identity})}`);assert.equal(h.attachDisabled(),true);await h.ctx.attach();}
  h.evaluate(`selected=${JSON.stringify(good)};busy=true`);assert.equal(h.attachDisabled(),true);await h.ctx.attach();
  h.evaluate('busy=false');h.ctx.disabled=true;assert.equal(h.attachDisabled(),true);await h.ctx.attach();assert.equal(calls,0);
  const gate=deferred();let saves=0;
  const stale=harness({songId:uuidSong.toUpperCase(),reference:{...reference(),id:uuidRef.toUpperCase()},attachAudioTranscription:()=>gate.promise,onSaved:async()=>saves++});
  stale.evaluate(`selected=${JSON.stringify(good)}`);const saving=stale.ctx.attach();
  stale.ctx.baseRevisionId='changed-revision';stale.ctx.refresh();gate.resolve({reference:reference()});await saving;assert.equal(saves,0);
});
