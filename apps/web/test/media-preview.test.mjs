import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createMediaPreviewController,waitForMediaMetadata} from '../src/lib/workspace/media-preview.js';
import {createAudioTransport} from '../src/lib/workspace/audio-transport.js';
class Media extends EventTarget{constructor(){super();this.readyState=0;this.paused=true;this.ended=false;this.currentTime=10;this.plays=0;this.pauses=0;this.listeners=new Set();}play(){this.plays++;this.paused=false;return Promise.resolve();}pause(){this.pauses++;this.paused=true;}addEventListener(type,fn,options){super.addEventListener(type,fn,options);this.listeners.add(fn);}removeEventListener(type,fn){super.removeEventListener(type,fn);this.listeners.delete(fn);}}
test('source preview claims at user action, then metadata preemption cleans listeners and cannot restart over arrangement',async()=>{
 const transport=createAudioTransport(),preview=createMediaPreviewController('source',()=>transport),media=new Media();
 const playing=preview.play(media,signal=>waitForMediaMetadata(media,signal));
 assert.equal(transport.current.source,'source');assert.equal(media.listeners.size,2);
 let arrangementStops=0;const arrangement=transport.claim('arrangement',{stop:()=>arrangementStops++});
 assert.equal(media.listeners.size,0);media.dispatchEvent(new Event('loadedmetadata'));
 assert.equal(await playing,false);assert.equal(media.plays,0);assert.equal(arrangement.isCurrent(),true);assert.equal(arrangementStops,0);
 preview.stop();assert.equal(arrangement.isCurrent(),true);
});
test('same-element newer source playback survives old delayed play resolution',async()=>{
 const transport=createAudioTransport(),preview=createMediaPreviewController('source',()=>transport),media=new Media();let finish;
 media.play=function(){this.plays++;this.paused=false;return this.plays===1?new Promise(resolve=>finish=resolve):Promise.resolve();};
 const old=preview.play(media,async()=>{});await Promise.resolve();
 const fresh=preview.play(media,async()=>{});assert.equal(await fresh,true);finish();assert.equal(await old,false);
 assert.equal(media.paused,false);assert.equal(preview.owns(media),true);preview.stop();
});
test('metadata failure releases lease and reports an error rather than silently retaining ownership',async()=>{
 const transport=createAudioTransport(),preview=createMediaPreviewController('source',()=>transport),media=new Media();
 const result=preview.play(media,signal=>waitForMediaMetadata(media,signal));media.dispatchEvent(new Event('error'));
 await assert.rejects(result,/metadata/);assert.equal(transport.current,null);assert.equal(media.listeners.size,0);assert.equal(media.paused,true);
});
test('paused or preempted source timeupdate cannot restart a selected loop; running loop only seeks',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/DurableAudioWorkbench.svelte',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('  function onTimeUpdate()'),source.indexOf('  async function onPlaybackEnded()'));
 const factory=new Function('audioPlayer','selectedSource','previewAssetId','draftRange','selectedSampleRate','loopSelection','stopAtRangeEnd','getAudioTransport','previewTransport',body+'\nreturn onTimeUpdate;');
 const transport=createAudioTransport(),media=new Media(),preview=createMediaPreviewController('source',()=>transport);
 const update=factory(media,{asset:{id:'a'}},'a',{startSample:1,endSample:5},1,true,true,()=>transport,preview);
 const first=transport.claim('source',{media,stop:()=>media.pause()});media.paused=false;
 transport.claim('arrangement');update();assert.equal(media.plays,0);assert.equal(media.currentTime,10);assert.equal(first.isCurrent(),false);
 transport.claim('source',{media});media.paused=false;update();assert.equal(media.currentTime,1);assert.equal(media.plays,0);
});

test('genuine selected-source EOF loops only while owning transport, including whole-source ranges',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/DurableAudioWorkbench.svelte',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('  async function onPlaybackEnded()'),source.indexOf('  function syncRangeFromInputs()'));
 const factory=new Function('audioPlayer','songId','selectedSource','previewAssetId','draftRange','selectedSampleRate','loopSelection','getAudioTransport','previewTransport','errorText','let errorMessage;'+body+'\nreturn onPlaybackEnded;');
 const transport=createAudioTransport(),media=new Media(),preview=createMediaPreviewController('source-preview',()=>transport);
 const ended=factory(media,'song',{asset:{id:'a'}},'a',{startSample:0,endSample:10},1,true,()=>transport,preview,String);
 transport.claim('media-1',{media,stop:()=>media.pause()});media.ended=true;media.paused=true;
 await ended();assert.equal(media.plays,1);assert.equal(media.currentTime,0);assert.equal(preview.owns(media),true);
 const newer=transport.claim('arrangement',{stop:()=>{throw new Error('stale EOF must not stop arrangement');}});
 media.currentTime=10;media.ended=true;media.paused=true;await ended();assert.equal(media.plays,1);assert.equal(newer.isCurrent(),true);
 media.ended=false;await ended();assert.equal(media.plays,1);
});
test('queued pause while new metadata is loading does not abort the newly reserved source',async()=>{
 const transport=createAudioTransport(),preview=createMediaPreviewController('source',()=>transport),media=new Media();
 const pending=preview.play(media,signal=>waitForMediaMetadata(media,signal));preview.settled(media);
 assert.equal(transport.current.source,'source');assert.equal(media.listeners.size,2);
 media.readyState=1;media.dispatchEvent(new Event('loadedmetadata'));assert.equal(await pending,true);preview.stop();
});
