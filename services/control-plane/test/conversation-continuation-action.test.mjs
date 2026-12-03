import test from 'node:test';
import assert from 'node:assert/strict';
import {compileConversationAudioAction,conversationAudioActionSchema,conversationAudioActionSchemaV1,conversationAudioInstructionsV1} from '../src/conversation-audio-contract.mjs';
import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
const id=stableUuid,hash=x=>sha256Hex(stableJson(x));
function fixture({placed=true}={}){
 const song={id:id('cc-song')},assetId=id('cc-asset'),regionId=id('cc-region'),revision={id:id('cc-revision'),document:{}};
 if(placed)revision.document.arrangement={schemaVersion:1,renderSampleRateHz:48000,tracks:[{id:id('cc-track'),muted:false}],clips:[{id:id('cc-clip'),trackId:id('cc-track'),source:{assetId,sha256:'a'.repeat(64),startSample:24000,endSample:120000,sampleRateHz:48000,audioRegionId:regionId},timelineStartFrame:480000,playbackRate:1,muted:false}]};
 const audioContext={songId:song.id,sources:[{id:assetId,sha256:'a'.repeat(64),role:'source',sampleRateHz:48000,sampleCount:240000}],regions:[{id:regionId,sourceAssetId:assetId,startSample:24000,endSample:120000,sampleRateHz:48000}],selectedContext:{kind:'audio_region',id:regionId},references:[],keptRecordings:[]};
 const raw={kind:'continue_recording',label:'Continue recording',plan:['Continue from the selected sound'],requestedRole:'continuation',style:'Develop this heavy guitar phrase',tempoBpm:null,durationSeconds:12,sourceAssetId:assetId,sourceRegionId:regionId,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:0,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null};
 return{song,revision,audioContext,raw,request:{requestKey:'continue-cc-request',context:audioContext.selectedContext,materials:null},requestMessageId:id('cc-message')};
}
test('fresh action supports actual-source continuation without mutating historical operation enum',()=>{
 assert(!conversationAudioActionSchemaV1.anyOf[1].properties.kind.enum.includes('continue_recording'));
 assert(conversationAudioActionSchema.anyOf[1].properties.kind.enum.includes('continue_recording'));
 assert(conversationAudioActionSchema.anyOf[2].items.properties.kind.enum.includes('continue_recording'));
 assert(!conversationAudioInstructionsV1.includes('continue_recording'));
});
test('compiler uses exact selected recording endpoint rather than model placement or section default',()=>{
 const f=fixture(),before=hash(f.revision.document),a=compileConversationAudioAction(f);
 assert.equal(a.input.type,'continuation');assert.equal(a.input.preparation,true);assert.equal(a.timelineStartSeconds,12);
 assert.equal(a.source.startSample,24000);assert.equal(a.source.endSample,120000);assert.equal(a.input.raw.durationSeconds,12);
 assert.equal(a.input.expectedSourceSha256,'a'.repeat(64));assert.equal(a.maximumDurationSeconds,undefined);
 assert.equal(hash(f.revision.document),before);assert.equal(a.input.raw.lyrics,'[instrumental]');
});
test('unplaced original remains eligible for generation with explicit companion-placement proof',()=>{
 const f=fixture({placed:false}),a=compileConversationAudioAction(f);assert.equal(a.continuationPlacement.status,'anchor_required');
 assert.equal(a.timelineStartSeconds,2);assert.equal(a.input.preparation,true);assert.deepEqual(f.revision.document,{});
});
test('new extension does not inherit text-only 300second ceiling or silently shrink intent',()=>{
 const f=fixture();f.raw.durationSeconds=400;const a=compileConversationAudioAction(f);assert.equal(a.input.raw.durationSeconds,400);assert.equal(a.maximumDurationSeconds,undefined);
});
for(const value of [0,-1,NaN,Infinity])test(`invalid extension duration ${String(value)} is rejected before preparation`,()=>{
 const f=fixture();f.raw.durationSeconds=value;assert.throws(()=>compileConversationAudioAction(f),e=>e.code==='invalid_continuation_duration');
});
for(const field of ['targetAbc','targetTempoBpm','pitchSemitones'])test(`unsupported ${field} is not silently dropped or relabeled continuation`,()=>{
 const f=fixture();f.raw[field]=field==='targetAbc'?'invented score':2;assert.throws(()=>compileConversationAudioAction(f),e=>e.code==='continuation_control_unavailable');
});
test('ambiguous duplicate source placement is not arbitrarily selected',()=>{
 const f=fixture();f.revision.document.arrangement.clips.push({...structuredClone(f.revision.document.arrangement.clips[0]),id:id('second'),timelineStartFrame:960000});
 assert.throws(()=>compileConversationAudioAction(f),e=>e.code==='continuation_anchor_ambiguous');
});
test('selected source and Song cannot be substituted',()=>{
 const f=fixture();f.audioContext.songId=id('other-song');assert.throws(()=>compileConversationAudioAction(f),e=>e.code==='continuation_source_song_changed');
 const g=fixture();g.audioContext.selectedContext.id=id('other-region');assert.throws(()=>compileConversationAudioAction(g),e=>e.code==='conversation_source_selection_changed');
});
test('saved generated Take absent from source catalog retains exact cropped clip for registration',()=>{
 const f=fixture(),clip=f.revision.document.arrangement.clips[0];clip.source.takeId=id('kept-take');f.audioContext.sources=[];f.audioContext.regions=[];f.raw.sourceRegionId=null;f.audioContext.selectedContext={kind:'audio_asset',id:f.raw.sourceAssetId};
 f.audioContext.keptRecordings=[{clipId:clip.id,takeId:clip.source.takeId,assetId:clip.source.assetId,sha256:clip.source.sha256,startSample:clip.source.startSample,endSample:clip.source.endSample,sampleRateHz:clip.source.sampleRateHz}];
 const a=compileConversationAudioAction(f);assert.equal(a.input.takeId,clip.source.takeId);assert.equal(a.source.startSample,24000);assert.equal(a.source.endSample,120000);
 assert.equal(a.input.keptSourceSelection.clipSha256,hash(clip));assert.equal(a.input.sourceRegionId,a.source.regionId);assert.equal(a.timelineStartSeconds,12);
 assert.equal(f.audioContext.sources.length,0,'compilation cannot register or generate');
});
