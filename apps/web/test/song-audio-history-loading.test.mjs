// Execute the actual unchanged workspace loader/resume handlers with deferred
// synthetic HTTP ports. No browser, application POST or cloud data is accessed.
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {readFile} from 'node:fs/promises';import {stripTypeScriptTypes} from 'node:module';
import {blocksSiblingSongAudioContinuation} from '../src/lib/workspace/song-fresh-request-policy.ts';
import {continuationOutstanding} from '../src/lib/workspace/audio-plan-continuation-observation.ts';
const source=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
const section=(start,end)=>stripTypeScriptTypes(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))));
const loader=section('  async function refreshSongAudio(', '  async function reconcileDurableProposalRequests(');
const resume=section('  async function resumeSongAudio(', '  function setConversationMode(');
const gate='canResumeSongAudio = '+source.match(/\$:\s+canResumeSongAudio = ([\s\S]*?);/)[1]+';';
const songId='22222222-2222-4222-8222-222222222222',actionId='11111111-1111-4111-8111-111111111111',revisionId='33333333-3333-4333-8333-333333333333';
function deferred(){let resolve,reject;return {promise:new Promise((yes,no)=>{resolve=yes;reject=no;}),resolve,reject};}
function fixture(){
 const list=deferred(),detail=deferred(),selected={id:actionId,songId,kind:'audio_plan',status:'blocked',canContinue:true,keepBaseRevisionId:revisionId,baseRevisionId:revisionId,createdAt:'2026-01-01T00:00:00Z',activeStepId:'retained-native',steps:[{id:'retained-native',status:'running'}]},calls={list:0,detail:0,schedule:0,posts:0,remember:0};
 const state=vm.createContext({openedSong:{id:songId},songAudioEpoch:1,songAudioBusy:false,songAudioLoading:false,songAudioError:'',songAudioTimer:null,
  songAudioActions:[selected],songAudioAction:selected,songAudioReadFailures:0,songAudioReadRetryStartedAt:0,songAudioReadRetryable:false,songAudioReadBlocked:false,songAudioReadPending:true,
  songAudioLoadedOwner:'',songAudioUncertain:false,pendingSongAudio:null,serverPendingSongAudioKeys:[],durablePlan:{currentRevision:{id:revisionId,document:{}}},
  invalidProposalRevisions:[],invalidProposalRevisionInFlight:false,durableProposalRequests:[],coproducerHistory:null,coproducerHistoryState:'loading',coproducerHistoryError:'',
  planAuditions:null,planAudioFinalizationPending:false,planStatus:'ready',planError:'',planSaving:false,reviewedPlanWorking:false,audioCreateWorking:false,coproducerAction:'',songAudioLocalEdits:false,
  outlineRecoveryUncertain:false,outlineRecoveryRefreshing:false,loadedMaterialCheckpointKeys:new Set(),loadedSongAudioOutputKeys:new Set(),
  localStorage:{getItem:()=>null,removeItem:()=>assert.fail('No finalization marker exists')},clearTimeout,Date,
  readPendingSongAudio:()=>null,captureContinuationReadbacks:()=>new Map(),listSongConversationActions:()=>{calls.list++;return list.promise;},
  getCoproducerHistory:async()=>({thread:{songId},messages:[],proposals:[]}),getSongConversationAction:()=>{calls.detail++;return detail.promise;},
  reconcileTerminalSongAudioRequests:()=>{},reconcileDurableProposalRequests:async()=>{},reconcileInvalidProposalRevisions:()=>{},reconcileOutlineRecovery:()=>{},
  reconcileContinuationReadback:x=>x,savedSongAudio:()=>[],handleSourceCatalogChanged:()=>{},scheduleSongAudioRefresh:()=>{calls.schedule++;},
  retryableSongAudioReadFailure:()=>false,errorText:e=>e.message,sameAudioId:(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase(),
  continuationOutstanding,blocksSiblingSongAudioContinuation,beginContinuationReadback:()=> 'synthetic-local-readback',
  rememberSongAudio:(action,owner,select)=>{calls.remember++;if(select)state.songAudioAction=action;state.songAudioActions=state.songAudioActions.map(a=>a.id===action.id?action:a);},
  resumeSongConversationAction:async()=>{calls.posts++;return {action:{...selected,audioPlanContinuation:{status:'pending'}}};},loadDurablePlan:async()=>{},refreshDurableTakes:async()=>{},ControlApiError:class extends Error{}});
 vm.runInContext(loader+'\n'+resume,state);
 const evaluate=()=>{state.songAudioReadPending=state.songAudioLoadedOwner.toLowerCase()!==state.openedSong.id.toLowerCase();vm.runInContext(gate,state);return state.canResumeSongAudio;};
 const result={actions:[selected],pendingRequests:[],terminalRequests:[],proposalRequests:[],planAuditions:null};
 return {state,calls,list,detail,selected,result,evaluate};
}
test('loading remains closed through full list and fresh selected detail, with no duplicate refresh or implicit Continue',async()=>{
 const f=fixture(),loading=f.state.refreshSongAudio();assert.equal(f.state.songAudioLoading,true);assert.equal(f.evaluate(),false);await f.state.resumeSongAudio();await f.state.refreshSongAudio();assert.equal(f.calls.posts,0);assert.equal(f.calls.list,1);
 f.list.resolve(f.result);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.detail,1);assert.equal(f.state.songAudioLoading,true);assert.equal(f.evaluate(),false);assert.equal(f.calls.posts,0);
 f.detail.resolve({action:f.selected});await loading;assert.equal(f.state.songAudioLoading,false);assert.equal(f.evaluate(),true);assert.equal(f.calls.posts,0);assert.equal(f.calls.schedule,1);
 await f.state.resumeSongAudio();assert.equal(f.calls.posts,1);assert.equal(f.evaluate(),false,'the admitted local/server continuation cannot gain a second Continue');
});
test('failed collection and failed selected read never clear admission-blocking errors or mark partial history loaded',async()=>{
 for(const at of ['list','detail']){const f=fixture(),loading=f.state.refreshSongAudio();
  if(at==='list')f.list.reject(Error('524 collection read failed'));else{f.list.resolve(f.result);await new Promise(resolve=>setImmediate(resolve));f.detail.reject(Error('selected detail read failed'));}
  await loading;assert.match(f.state.songAudioError,/read failed/);assert.equal(f.state.songAudioLoadedOwner,'');assert.equal(f.state.songAudioReadFailures,1);assert.equal(f.state.songAudioLoading,false);assert.equal(f.evaluate(),false);await f.state.resumeSongAudio();assert.equal(f.calls.posts,0);
 }
});
test('late collection success or failure cannot overwrite a newer Song/epoch or clear its loading gate',async()=>{
 for(const outcome of ['success','failure']){const f=fixture(),loading=f.state.refreshSongAudio();f.state.songAudioEpoch++;f.state.openedSong={id:revisionId};f.state.songAudioError='newer workspace error';f.state.songAudioLoading=true;
  if(outcome==='success')f.list.resolve(f.result);else f.list.reject(Error('late 524'));await loading;
  assert.equal(f.state.songAudioError,'newer workspace error');assert.equal(f.state.songAudioLoading,true);assert.equal(f.calls.detail,0);assert.equal(f.calls.remember,0);assert.equal(f.calls.schedule,0);assert.equal(f.calls.posts,0);
 }
});
test('late selected-detail success cannot replace a newer selection epoch',async()=>{
 const f=fixture(),loading=f.state.refreshSongAudio();f.list.resolve(f.result);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.detail,1);
 f.state.songAudioEpoch++;f.state.songAudioAction={id:revisionId};f.state.songAudioLoading=true;f.detail.resolve({action:f.selected});await loading;
 assert.equal(f.state.songAudioAction.id,revisionId);assert.equal(f.state.songAudioLoading,true);assert.equal(f.calls.remember,0);assert.equal(f.calls.posts,0);
});
