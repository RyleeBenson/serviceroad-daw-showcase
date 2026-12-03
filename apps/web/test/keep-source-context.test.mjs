// Actual Keep handler executed with in-memory boundaries; no browser/network claim.
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {stripTypeScriptTypes} from 'node:module';import {readFile} from 'node:fs/promises';
import {exactKeptRecordingClip} from '../src/lib/workspace/kept-recording-source.ts';
const source=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
const start=source.indexOf('  async function keepSongAudio('),end=source.indexOf('  async function submitConversation(',start);
const handler=stripTypeScriptTypes(source.slice(start,end),{mode:'transform'});
const output={assetId:'asset-a',sha256:'a'.repeat(64),takeIds:[]};
const clips=[{id:'prior-clip',source:{...output,audioRegionId:'prior-region'}},{id:'kept-clip',source:{...output,audioRegionId:'kept-region'}}];
async function run(keptClipId){
 const action={id:'action-a',kind:'generate_recording',label:'Recording',output,presentInCurrentRevision:true,...(keptClipId?{keptClipId}:{})};
 const context=vm.createContext({exactKeptRecordingClip,keepSongConversationAction:async()=>({action}),rememberSongAudio:()=>{},loadDurablePlan:async()=>{},refreshDurableTakes:async()=>{},loadCoproducerHistory:async()=>{},selectCreatedTake:()=>{},handleSourceCatalogChanged:()=>{},refreshSongAudio:async()=>{},errorText:e=>e.message});
 vm.runInContext(`let canKeepAudioPlan=true,canKeepSongAudio=true,songAudioAction=${JSON.stringify(action)},openedSong={id:'song-a'},durablePlan={currentRevision:{id:'revision-a',document:{arrangement:{clips:${JSON.stringify(clips)}}}}},coproducerAction='',songAudioBusy=false,songAudioError='',coproducerContext={kind:'audio_region',id:'old-unrelated',ownerSongId:'song-a'},coproducerContextChosenByUser=true,conversationScope='song',coproducerNotice='';${handler}\nglobalThis.api={keepSongAudio,state:()=>({coproducerContext,coproducerContextChosenByUser,coproducerNotice})};`,context);
 await context.api.keepSongAudio();return context.api.state();
}
test('Keep selects the actual kept region, not a prior crop of the same asset',async()=>{const result=await run('kept-clip');assert.equal(result.coproducerContext.id,'kept-region');assert.equal(result.coproducerContextChosenByUser,true);});
test('missing placement on older response clears prior source and asks for selection',async()=>{const result=await run();assert.equal(result.coproducerContext.kind,'song');assert.equal(result.coproducerContextChosenByUser,false);assert.match(result.coproducerNotice,/No recording is selected/);});
test('mismatched placement never leaves the old source selected',async()=>{const result=await run('unknown-clip');assert.equal(result.coproducerContext.kind,'song');assert.equal(result.coproducerContextChosenByUser,false);assert.match(result.coproducerNotice,/No recording is selected/);});
