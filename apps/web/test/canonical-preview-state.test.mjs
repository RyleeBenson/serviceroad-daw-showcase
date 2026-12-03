// Executed production component script in a VM. Reactive flush is explicit; no DOM/browser claim.
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import ts from 'typescript';import {readFile} from 'node:fs/promises';
import * as helpers from '../src/lib/canonical-preview.ts';import {ControlApiError} from '../src/lib/control-api.ts';
const source=JSON.parse(await readFile(new URL('./browser/canonical-preview-fixture/source.json',import.meta.url),'utf8'));
const component=await readFile(new URL('../src/lib/workspace/CanonicalGeneratedPreview.svelte',import.meta.url),'utf8');
const ast=ts.createSourceFile('panel.ts',component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1],ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const text=ast.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isLabeledStatement(node)).map(node=>node.getText(ast).replace(/^export /,'')).join('\n');
const compiled=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
function harness(overrides={}){
 const storage=new Map(),calls={creates:0,lists:0,prepares:0},set={id:'set-a',songId:source.songId,scopeKind:'canonical_occurrence_v1',idempotencyKey:'key',scope:{proposalId:source.proposal.id,preparationSha256:'a'.repeat(64)},createdAt:'2026-10-04',candidates:[],decision:null};
 let dispose;
 const context=vm.createContext({...helpers,ControlApiError,crypto:globalThis.crypto,structuredClone,setTimeout:()=>1,clearTimeout:()=>{},onMount:()=>{},onDestroy:fn=>dispose=fn,isPollingVisible:()=>true,watchPollingVisibility:()=>()=>{},
 localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
 prepareCanonicalPreview:async()=>{calls.prepares++;return {preparation:{status:'prepared_with_losses',reportSha256:'a'.repeat(64)}};},
 listCanonicalPreviewSets:async()=>{calls.lists++;return {previewSets:[]};},getCanonicalPreviewSet:async()=>({previewSet:set}),createCanonicalPreviewSet:async()=>{calls.creates++;return {previewSet:set,reused:false};},saveCanonicalPreviewDecision:async()=>({previewSet:set}),...overrides});
 vm.runInContext(`let composition,operation,voices,sourceCurrent,signature,selectionSummary,feedbackReady;${compiled}
 function flush(){sourceCurrent=proposal.status==='proposed'&&sameId(proposal.baseRevisionId,currentRevisionId);signature=JSON.stringify({form,currentRevisionId,status:proposal.status,disabled});if(prepared&&signature!==preparedSignature){prepared=null;preparedInput=null;lossesAcknowledged=false;}working=preparing||submitting||savingFeedback;feedbackReady=!!active&&active.candidates.length===3&&active.candidates.every(c=>['succeeded','failed','outcome_unknown','cancelled'].includes(c.status));}
 globalThis.api={initialize(p){songId=p.songId;proposal=p.proposal;currentRevisionId=p.currentRevision.id;resetOwner(songId+':'+proposal.id);form.voiceId='verse-a:voice:vocal';form.purpose='vocal';form.harmonyMode='none';form.harmonyAcknowledged=true;flush();},flush,prepare,submit,loadSets,readSet,restorePending,saveFeedback,resetOwner,acceptSet,
 setPrepared(input){preparedInput=input;prepared={preparation:{status:'prepared_with_losses',reportSha256:'a'.repeat(64)}};preparedSignature=signature;lossesAcknowledged=true;},advance(){currentRevisionId='new-revision';flush();},navigate(){songId='other-song';proposal={...proposal,id:'other-proposal'};resetOwner(songId+':'+proposal.id);flush();},state(){return {active,prepared,pending,error,notice,preparing,submitting,selectedSetId,working,form};}};`,context);
 context.api.initialize(structuredClone(source));return {api:context.api,storage,calls,set,dispose:()=>dispose(),context};
}
async function input(){return helpers.buildCanonicalPreviewInput(source.proposal,source.currentRevision.id,{voiceId:'verse-a:voice:vocal',startBeat:'0',endBeat:'4',purpose:'vocal',harmonyMode:'none',harmonyAcknowledged:true,settings:{style:'test direction',cot:'full',guidance_scale:1.5,num_inference_steps:50,semantic_min_tokens:0,semantic_max_tokens:512},seeds:{A:1,B:2,C:3}});}
async function until(check){for(let i=0;i<100&&!check();i++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(check());}
test('late preflight result is rejected after revision changes, and duplicate prepare starts are ignored',async()=>{
 const delayed=deferred();let started=0;const h=harness({prepareCanonicalPreview:async()=>{started++;return delayed.promise;}});
 const first=h.api.prepare();const duplicate=h.api.prepare();await until(()=>started===1);h.api.advance();delayed.resolve({preparation:{status:'prepared_with_losses',reportSha256:'a'.repeat(64)}});await Promise.all([first,duplicate]);assert.equal(started,1);assert.equal(h.api.state().prepared,null);assert.equal(h.api.state().preparing,false);
});
test('pending key/body is persisted before the sole POST; late response cannot enter a different Song',async()=>{
 const delayed=deferred();let starts=0;const h=harness({createCanonicalPreviewSet:async(_song,body,key)=>{starts++;assert.equal(h.storage.size,1);const pending=JSON.parse([...h.storage.values()][0]);assert.equal(pending.key,key);assert.deepEqual(pending.input,JSON.parse(JSON.stringify(body)));return delayed.promise;}});
 h.api.setPrepared(await input());const first=h.api.submit();await h.api.submit();assert.equal(starts,1);h.api.navigate();delayed.resolve({previewSet:h.set,reused:false});await first;assert.equal(h.api.state().active,null);assert.equal(h.storage.size,1);assert.equal(h.api.state().pending,null);
});
test('lost acknowledgment reconciles exact saved receipt with GET only, including restored local request',async()=>{
 let saved,posts=0;const h=harness({createCanonicalPreviewSet:async(_song,body,key)=>{posts++;saved={...h.set,idempotencyKey:key,scope:{...h.set.scope,preparationSha256:body.preparationSha256}};throw new Error('lost acknowledgment');},listCanonicalPreviewSets:async()=>({previewSets:saved?[saved]:[]})});
 h.api.setPrepared(await input());await h.api.submit();assert.equal(posts,1);assert.equal(h.api.state().active.id,'set-a');assert.equal(h.storage.size,0);assert.match(h.api.state().notice,/Recovered/);
 const pending={version:1,songId:source.songId,key:saved.idempotencyKey,input:{...await input(),preparationSha256:'a'.repeat(64)}};h.storage.set(helpers.canonicalPreviewStorageKey(source.songId,source.proposal.id),JSON.stringify(pending));h.api.restorePending();await h.api.submit(true);assert.equal(posts,1);assert.equal(h.storage.size,0);
});
test('out-of-order saved-set reads never replace the newly selected set',async()=>{
 const older=deferred(),newer=deferred(),h=harness({getCanonicalPreviewSet:id=>id==='set-a'?older.promise:newer.promise});
 const a=h.api.readSet('set-a'),b=h.api.readSet('set-b');newer.resolve({previewSet:{...h.set,id:'set-b'}});await b;older.resolve({previewSet:h.set});await a;assert.equal(h.api.state().active.id,'set-b');assert.equal(h.api.state().selectedSetId,'set-b');
});
test('known no-admission rejection unfreezes form; unknown response preserves request across close',async()=>{
 for(const code of ['provider_dispatch_disabled','canonical_preview_preparation_changed']){const h=harness({createCanonicalPreviewSet:async()=>{throw new ControlApiError('not admitted',503,code);}});h.api.setPrepared(await input());await h.api.submit();assert.equal(h.storage.size,0);assert.equal(h.api.state().pending,null);assert.match(h.api.state().error,/rejected before new jobs/);}
 const h=harness({createCanonicalPreviewSet:async()=>{throw new ControlApiError('uncertain',500,'preview_recovery_failed');}});h.api.setPrepared(await input());await h.api.submit();assert.equal(h.storage.size,1);assert.ok(h.api.state().pending);h.dispose();assert.equal(h.storage.size,1);
});
test('unavailable recovery storage prevents all generation POSTs',async()=>{
 let posts=0;const h=harness({localStorage:{setItem:()=>{throw new Error('storage denied');},getItem:()=>null,removeItem:()=>{}},createCanonicalPreviewSet:async()=>{posts++;}});h.api.setPrepared(await input());await h.api.submit();assert.equal(posts,0);assert.equal(h.api.state().pending,null);assert.match(h.api.state().error,/storage denied/);
});
test('an older index response cannot erase the newly acknowledged set',async()=>{
 const list=deferred(),h=harness({listCanonicalPreviewSets:()=>list.promise});const reading=h.api.loadSets();h.api.setPrepared(await input());await h.api.submit();list.resolve({previewSets:[]});await reading;assert.equal(h.api.state().active.id,'set-a');assert.equal(h.api.state().pending,null);
});
test('a newer cross-tab recovery record survives acknowledgment of an older request',async()=>{
 const response=deferred(),h=harness({createCanonicalPreviewSet:()=>response.promise});h.api.setPrepared(await input());const saving=h.api.submit();const key=[...h.storage.keys()][0],newer={...JSON.parse(h.storage.get(key)),key:'newer-tab-request'};h.storage.set(key,JSON.stringify(newer));response.resolve({previewSet:h.set,reused:false});await saving;assert.equal(JSON.parse(h.storage.get(key)).key,'newer-tab-request');
});
