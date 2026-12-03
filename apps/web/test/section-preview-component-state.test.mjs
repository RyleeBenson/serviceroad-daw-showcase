// Executes the production component script with explicit state updates, no DOM or live endpoints.
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';import {readFile} from 'node:fs/promises';
import * as recovery from '../src/lib/section-preview-recovery.ts';
const component=await readFile(new URL('../src/lib/workspace/SectionPreviewPanel.svelte',import.meta.url),'utf8');
const source=component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^\s*import[\s\S]*?from\s*['"][^'"]+['"];?/gm,'').replace(/\bexport /g,'');
const compiled=stripTypeScriptTypes(source,{mode:'transform'});
const pending={version:1,songId:'song-a',key:'request-key-original',input:{planRevisionId:'revision-a',sectionDefinitionId:'definition-a',sectionInstanceId:'instance-a',context:{},constraints:{},candidates:[]}};
const receipt={id:'preview-a',songId:pending.songId,idempotencyKey:pending.key,sourcePlanRevisionId:pending.input.planRevisionId,sectionDefinitionId:pending.input.sectionDefinitionId,sectionInstanceId:pending.input.sectionInstanceId,createdAt:'2026-10-16',candidates:[],decision:null};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
function harness(overrides={}){
 const data=new Map(),calls={posts:0,planChanges:0};
 const context=vm.createContext({...recovery,crypto:globalThis.crypto,structuredClone,setTimeout:()=>1,clearTimeout:()=>{},onMount:()=>{},onDestroy:()=>{},
 isPollingVisible:()=>true,watchPollingVisibility:()=>()=>{},previewRequestBlockers:()=>[],buildPreviewCandidateMutations:()=>({}),defaultPreviewTreatments:()=>({}),defaultPreviewSummary:()=>'',
 ControlApiError:class extends Error{constructor(message,code){super(message);this.code=code;}},localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},
 observePlanChanged:async()=>{calls.planChanges++;},savePreviewDecision:async()=>{throw new Error('lost decision ACK');},applyPreviewSet:async()=>({previewSet:receipt,planRevision:{id:'new-revision',revisionNumber:2}}),createPreviewSet:async()=>{calls.posts++;return {previewSet:receipt};},listPreviewSets:async()=>({previewSets:[]}),getPreviewSet:async()=>({previewSet:receipt}),...overrides});
 vm.runInContext(`${compiled}\n globalThis.api={submitPendingPreview,retryPendingPreview,loadPreviewSets,restorePendingPreview,persistDecision,applyDirection,prepareDecision(value){activePreviewSet=value;selectedPreviewSetId=value.id;selectedNone=true;closestCandidateId=null;keepTraits=[];changeTraits=[];decisionNote="new note";candidatesRunning=false;plan={currentRevision:{id:"revision-a"}};applyIsStale=false;previewTargetMismatch=false;onPlanChanged=observePlanChanged;},selectOther(){selectedPreviewSetId="other-set";activePreviewSet={id:"other-set",songId};},initialize(p){songId=p.songId;pendingOwner=songId;planState='ready';section={definitionId:p.input.sectionDefinitionId,instanceId:p.input.sectionInstanceId};pendingPreview=p;localStorage.setItem(sectionPreviewStorageKey(songId),JSON.stringify(p));},changeSection(){targetKey='another-section';section={definitionId:'other-definition',instanceId:'other-instance'};},navigate(){songId='song-b';requestSequence++;pendingPreview=null;creating=false;},state(){return {activePreviewSet,pendingPreview,errorMessage,creating,notice,savingDecision,applying};}};`,context);
 context.api.initialize(structuredClone(pending));return {api:context.api,data,calls};
}
test('lost ACK recovers exact saved set through GET without repeat POST',async()=>{
 let posts=0;const h=harness({createPreviewSet:async()=>{posts++;throw new Error('lost ACK');},listPreviewSets:async()=>({previewSets:[receipt]})});
 await h.api.submitPendingPreview(pending);assert.equal(posts,1);assert.equal(h.api.state().activePreviewSet.id,receipt.id);assert.equal(h.data.size,0);
});
test('nearby other request cannot resolve unknown outcome or clear retained body',async()=>{
 const wrong={...receipt,idempotencyKey:'other-request'};
 const h=harness({createPreviewSet:async()=>{throw new Error('lost ACK');},listPreviewSets:async()=>({previewSets:[wrong]})});
 await h.api.submitPendingPreview(pending);assert.equal(h.api.state().activePreviewSet,null);assert.equal(h.data.size,1);assert.ok(h.api.state().pendingPreview);
});
test('late receipt after navigation never populates the new Song',async()=>{
 const d=deferred(),h=harness({createPreviewSet:()=>d.promise});const submit=h.api.submitPendingPreview(pending);h.api.navigate();d.resolve({previewSet:receipt});await submit;
 assert.equal(h.api.state().activePreviewSet,null);assert.equal(h.api.state().pendingPreview,null);assert.equal(h.api.state().creating,false);
});
test('explicit retry uses original body and key after a reload-like restoration',async()=>{
 let sent;const h=harness({createPreviewSet:async(song,input,key)=>{sent={song,input,key};return {previewSet:receipt};}});
 h.api.restorePendingPreview(pending.songId);await h.api.retryPendingPreview();assert.equal(sent.key,pending.key);assert.equal(sent.song,pending.songId);assert.deepEqual(JSON.parse(JSON.stringify(sent.input)),pending.input);
});
test('newer cross-tab request survives old ACK and remains visible as pending',async()=>{
 const d=deferred(),h=harness({createPreviewSet:()=>d.promise});const submit=h.api.submitPendingPreview(pending),next={...pending,key:'newer-request-key'};
 h.data.set(recovery.sectionPreviewStorageKey(pending.songId),JSON.stringify(next));d.resolve({previewSet:receipt});await submit;
 assert.equal(h.api.state().pendingPreview.key,next.key);assert.equal(JSON.parse([...h.data.values()][0]).key,next.key);
});

test('same-Song section navigation does not activate the previous section result',async()=>{
 const d=deferred(),h=harness({createPreviewSet:()=>d.promise});const submit=h.api.submitPendingPreview(pending);h.api.changeSection();d.resolve({previewSet:receipt});await submit;
 assert.equal(h.api.state().activePreviewSet,null);assert.equal(h.api.state().creating,false);assert.equal(h.api.state().pendingPreview,null);
});

test('an old decision is not confirmation of a new lost-ACK save',async()=>{
 const old={...receipt,decision:{closestCandidateId:null,keepTraits:[],changeTraits:[],note:'old note'}};
 const h=harness({getPreviewSet:async()=>({previewSet:old})});h.api.prepareDecision(old);await h.api.persistDecision();
 assert.match(h.api.state().errorMessage,/Decision save failed/);assert.doesNotMatch(h.api.state().notice,/Reconnected/);
});
test('decision navigation cannot read or install a different selected set',async()=>{
 const d=deferred(),reads=[];const old={...receipt,decision:{closestCandidateId:null,keepTraits:[],changeTraits:[],note:'old note'}};
 const h=harness({savePreviewDecision:()=>d.promise,getPreviewSet:async id=>{reads.push(id);return {previewSet:old};}});h.api.prepareDecision(old);const saving=h.api.persistDecision();h.api.selectOther();d.reject(new Error('lost ACK'));await saving;
 assert.deepEqual(reads,[]);assert.equal(h.api.state().activePreviewSet.id,'other-set');assert.equal(h.api.state().savingDecision,false);
});
test('late direction application cannot refresh another selected Song',async()=>{
 const d=deferred(),old={...receipt,decision:{closestCandidateId:null,keepTraits:[],changeTraits:[],note:'old note'}};
 const h=harness({applyPreviewSet:()=>d.promise});h.api.prepareDecision(old);const applying=h.api.applyDirection();h.api.navigate();d.resolve({previewSet:old,planRevision:{id:'next',revisionNumber:2}});await applying;assert.equal(h.calls.planChanges,0);
});

test('retrying an old section request while viewing another section does not activate its preview',async()=>{
 const h=harness();h.api.changeSection();await h.api.retryPendingPreview();assert.equal(h.api.state().activePreviewSet,null);assert.equal(h.api.state().pendingPreview,null);assert.match(h.api.state().notice,/another section/);
});
