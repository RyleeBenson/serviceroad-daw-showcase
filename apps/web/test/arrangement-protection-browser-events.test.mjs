import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {arrangement,ids} from './fixtures/arrangement-recording-protection.mjs';
import {recordingProtectionLayoutIssues} from '../src/lib/workspace/arrangement-recording-protection.ts';
const fixture=await readFile(new URL('./browser/arrangement-protection.mjs',import.meta.url),'utf8');
const panel=await readFile(new URL('../src/lib/workspace/ArrangementPanel.svelte',import.meta.url),'utf8');
const browserTree=ts.createSourceFile('browser.mjs',fixture,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const panelTree=ts.createSourceFile('panel.ts',panel.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const helper=browserTree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='fillCommittedNumber');
assert.ok(helper,'the browser fixture exposes its real numeric interaction helper');
const saveHelper=browserTree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='saveArrangementAndWait');
assert.ok(saveHelper,'browser saves wait for the matching response and committed UI revision');
const functions=['replaceDraft','clipPropertyLocked','trackPropertyLocked','updateClipSourceSample','updateTrack','reconcileArrangementRevision'];
const code=functions.map(name=>panelTree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(panelTree)).join('\n');
const sourceCommit=/Source start sample<input[^>]*onchange=\{\(event\) => updateClipSourceSample\(clip.id, 'startSample', event.currentTarget.value\)\}/;
const gainCommit=/Gain dB<input[^>]*onchange=\{\(event\) => updateTrack\(track.id, \{ gainDb: Number\(event.currentTarget.value\) \}\)\}/;
function editor(){
 const ui=vm.createContext({structuredClone,arrangementDraft:arrangement(),arrangementBase:arrangement(),disabled:false,hasUndo:false,undoDraft:null,selectedTrackId:ids.track,arrangementConflict:false,initializedPlanRevisionId:ids.revision});
 vm.runInContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,ui);
 vm.runInContext(helper.getText(browserTree),ui);return ui;
}
// Modeled native event boundary only; no DOM/Chromium claim. The helper is the
// actual browser-fixture code, and event callbacks run actual component handlers.
function changeBasedField(onChange){
 const element=new EventTarget(),events=[];element.value='';
 element.addEventListener('input',()=>events.push('input'));
 element.addEventListener('change',event=>{events.push('change');onChange(event.currentTarget.value);});
 return {events,async fill(value){element.value=value;element.dispatchEvent(new Event('input'));},async press(key){assert.equal(key,'Tab');events.push('Tab');element.dispatchEvent(new Event('change'));}};
}
test('source fill alone reproduces clean draft; real Tab commit stages the exact edited sample',async()=>{
 assert.match(panel,sourceCommit);const ui=editor(),saved=structuredClone(ui.arrangementDraft);
 const field=changeBasedField(value=>ui.updateClipSourceSample(ids.clip,'startSample',value));
 await field.fill('174');assert.deepEqual(ui.arrangementDraft,saved,'input alone does not run production onchange; Save stays disabled');
 assert.equal(ui.hasUndo,false);await ui.fillCommittedNumber(field,'174');
 assert.deepEqual(field.events,['input','input','Tab','change']);assert.equal(ui.arrangementDraft.clips[0].source.startSample,174);
 assert.notDeepEqual(ui.arrangementDraft,saved);assert.equal(ui.hasUndo,true);
 assert.equal(ui.arrangementDraft.clips[0].recordingProtection,undefined,'committing an unlocked number does not reenable protection');
});
test('both gain edits commit before protection eligibility is inspected',async()=>{
 assert.match(panel,gainCommit);const ui=editor(),field=changeBasedField(value=>ui.updateTrack(ids.track,{gainDb:Number(value)}));
 await ui.fillCommittedNumber(field,'-3');assert.equal(ui.arrangementDraft.tracks[0].gainDb,-3);assert.ok(recordingProtectionLayoutIssues(ui.arrangementDraft,ids.clip).some(message=>message.includes('gain/pan')));
 await ui.fillCommittedNumber(field,'0');assert.equal(ui.arrangementDraft.tracks[0].gainDb,0);assert.deepEqual(recordingProtectionLayoutIssues(ui.arrangementDraft,ids.clip),[]);
 assert.deepEqual(field.events,['input','Tab','change','input','Tab','change']);
});
test('all three affected browser inputs use the committed interaction without bypassing actionability or assertions',()=>{
 const calls=[];const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(browserTree)==='fillCommittedNumber')calls.push(node.arguments.map(arg=>arg.getText(browserTree)));ts.forEachChild(node,visit);};visit(browserTree);
 assert.deepEqual(calls,[["page.getByLabel('Source start sample',{exact:true})","'174'"],["page.getByLabel('Gain dB',{exact:true}).first()","'-3'"],["page.getByLabel('Gain dB',{exact:true}).first()","'0'"]]);
 assert.match(fixture,/assert.equal\(saved.currentRevision.document.arrangement.clips\[0\].source.startSample,174\)/);
 assert.match(fixture,/assert.equal\(await control\(\).isDisabled\(\),true\)/);
 assert.doesNotMatch(fixture,/force\s*:\s*true|removeAttribute\(['"]disabled|dispatchEvent\(/);
});


test('editing before save reconciliation reproduces the real conflict guard; settled save preserves normal edits',()=>{
 for(const editBeforeResponse of [true,false]){
  const ui=editor();ui.updateClipSourceSample(ids.clip,'startSample','174');
  const submitted=structuredClone(ui.arrangementDraft),next={currentRevision:{id:'saved-revision-13',document:{arrangement:submitted}}};
  if(editBeforeResponse)ui.updateTrack(ids.track,{gainDb:-3});
  ui.reconcileArrangementRevision(next);
  if(!editBeforeResponse)ui.updateTrack(ids.track,{gainDb:-3});
  assert.equal(ui.arrangementConflict,editBeforeResponse,'the conflict is a real safety guard, not a checkbox timing workaround');
  ui.updateTrack(ids.track,{gainDb:0});
  assert.equal(ui.arrangementConflict,editBeforeResponse);
  assert.equal(ui.arrangementDraft.clips[0].source.startSample,174);
  assert.equal(ui.arrangementDraft.tracks[0].gainDb,0);
 }
});

test('browser save barrier awaits response, displayed revision and completion before permitting the next edit',async()=>{
 const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
 const response=deferred(),revision=deferred(),completion=deferred(),clicked=deferred(),revisionWait=deferred(),completionWait=deferred();
 const events=[];let finished=false;
 const page={
  waitForResponse(predicate){
   const matches=(method,url)=>predicate({request:()=>({method:()=>method}),url:()=>url});
   assert.equal(matches('POST','http://localhost/control/v1/songs/id/plan/revisions'),true);
   assert.equal(matches('GET','http://localhost/control/v1/songs/id/plan/revisions'),false);
   assert.equal(matches('POST','http://localhost/control/v1/songs/id/arrangement/render'),false);
   events.push('response-listener');return response.promise;
  },
  getByRole(role,options){assert.equal(role,'button');assert.equal(options.name,'Save arrangement to Plan');assert.equal(options.exact,true);return {async click(){events.push('click');clicked.resolve();}};},
  getByText(text,options){
   assert.equal(options.exact,true);
   if(text==='Plan revision 13')return {waitFor(){events.push('revision');revisionWait.resolve();return revision.promise;}};
   assert.equal(text,'Arrangement saved as a new immutable Song Plan revision.');
   return {waitFor(){events.push('completion');completionWait.resolve();return completion.promise;}};
  }
 };
 const ui=vm.createContext({assert,URL});vm.runInContext(saveHelper.getText(browserTree),ui);
 const saving=ui.saveArrangementAndWait(page).then(()=>finished=true);
 await clicked.promise;assert.equal(finished,false,'mock saved state changing on click cannot release the next edit');
 response.resolve({status:()=>201,json:async()=>({plan:{currentRevision:{revisionNumber:13}}})});
 await revisionWait.promise;assert.equal(finished,false,'HTTP receipt is not yet component reconciliation');
 revision.resolve();await completionWait.promise;assert.equal(finished,false,'revision rendering must be followed by completed save status');
 completion.resolve();await saving;assert.equal(finished,true);
 assert.deepEqual(events,['response-listener','click','revision','completion']);
});

test('every arrangement fixture save uses the settled-revision barrier without disabling safety checks',()=>{
 const calls=[];const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(browserTree)==='saveArrangementAndWait')calls.push(node);ts.forEachChild(node,visit);};visit(browserTree);
 assert.equal(calls.length,4);
 assert.ok(calls.every(node=>node.arguments.length===1&&node.arguments[0].getText(browserTree)==='page'));
 assert.doesNotMatch(fixture,/await button\('Save arrangement to Plan'\)\.click/);
 assert.doesNotMatch(fixture,/force\s*:\s*true|removeAttribute\(['"]disabled|dispatchEvent\(/);
});
