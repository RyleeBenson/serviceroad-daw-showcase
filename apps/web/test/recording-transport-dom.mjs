// Actual hydrated production Svelte/controllers, with explicitly fake Web Audio,
// MediaRecorder, IndexedDB, media playback and HTTP. No browser/audio acceptance.
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/browser/recording-transport-fixture'),out=path.join(web,'node_modules/.cache/recording-transport-dom');
await mkdir(out,{recursive:true});
const sessionModule=path.join(web,'src/lib/workspace/recording-session.js');
await build({configFile:false,envFile:false,root,plugins:[{name:'fake-capture-boundary',enforce:'pre',resolveId(source,importer){if(source==='./recording-session.js'&&importer?.endsWith('RecordingCapture.svelte'))return '\0fake-capture';},load(id){if(id!=='\0fake-capture')return;return `import {assembleRecording,createRecordingController as actual} from ${JSON.stringify(sessionModule)};
 export {assembleRecording};export const createRecordingStore=()=>globalThis.__capture.store;
 export const recordingCapability=()=>({available:true,mimeType:'audio/webm;codecs=opus'});
 export const createRecordingController=options=>actual({...options,getUserMedia:()=>globalThis.__capture.acquire(),Recorder:globalThis.__capture.Recorder,schedule:()=>1,unschedule:()=>{}});`;}
},svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:out,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
// happy-DOM lacks :checked on option; emulate only native selected-option lookup.
const selectQuery=win.HTMLSelectElement.prototype.querySelector;
win.HTMLSelectElement.prototype.querySelector=function(selector){return selector===':checked'?[...this.options].find(option=>option.selected)??null:selectQuery.call(this,selector);};
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','ResizeObserver','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key]});
Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
let heldPlay=null,playCalls=0,heldFetch=null,heldResume=null,permission=null,denied=false,component;
const mediaState=new WeakMap(),mediaEnded=new WeakSet();
Object.defineProperty(HTMLMediaElement.prototype,'ended',{configurable:true,get(){return mediaEnded.has(this);}});
Object.defineProperty(HTMLMediaElement.prototype,'paused',{configurable:true,get(){return mediaState.get(this)!==false;}});
HTMLMediaElement.prototype.play=function(){playCalls++;mediaState.set(this,false);mediaEnded.delete(this);this.dispatchEvent(new Event('play'));return heldPlay?.promise??Promise.resolve();};
HTMLMediaElement.prototype.pause=function(){if(this.paused)return;mediaState.set(this,true);this.dispatchEvent(new Event('pause'));};
HTMLMediaElement.prototype.load=function(){};
const contexts=[];
const param=()=>({value:0,setValueAtTime(value){this.value=value;},setTargetAtTime(value){this.value=value;},cancelScheduledValues(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}});
class AudioNode {constructor(kind){this.kind=kind;this.connections=[];this.gain=param();this.frequency=param();this.playbackRate=param();this.stopped=0;this.disconnected=0;this.starts=[];}connect(node){this.connections.push(node);return node;}disconnect(){this.disconnected++;}start(...args){this.starts.push(args);}stop(){this.stopped++;}getFloatTimeDomainData(samples){samples.fill(.3);}}
class AudioContext {constructor(){this.currentTime=0;this.state='suspended';this.sampleRate=48000;this.destination={};this.nodes=[];this.closeCalls=0;contexts.push(this);}async resume(){if(heldResume)await heldResume.promise;if(this.state!=='closed')this.state='running';}async close(){this.closeCalls++;this.state='closed';}node(kind){const n=new AudioNode(kind);this.nodes.push(n);return n;}createMediaStreamSource(stream){this.inputStream=stream;return this.node('input');}createAnalyser(){return this.node('analyser');}createGain(){return this.node('gain');}createOscillator(){return this.node('oscillator');}createBufferSource(){return this.node('buffer');}createChannelSplitter(){return this.node('splitter');}createChannelMerger(){return this.node('merger');}async decodeAudioData(){return {sampleRate:48000,length:480000,numberOfChannels:1};}}
Object.defineProperty(globalThis,'AudioContext',{configurable:true,writable:true,value:AudioContext});Object.defineProperty(window,'AudioContext',{configurable:true,value:AudioContext});
const original=new Uint8Array([1,2,3,4]),sha=createHash('sha256').update(original).digest('hex'),asset='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const arrangement={schemaVersion:1,id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:'lane',name:'Original',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:'clip',trackId:'lane',source:{assetId:asset,sha256:sha,sampleRateHz:48000,startSample:0,endSample:480000},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
const assets={[asset]:{url:'/fixture.wav',sha256:sha,contentType:'audio/wav',sampleRateHz:48000,sampleCount:480000,byteCount:4,channels:1}};
globalThis.fetch=async(url)=>{if(String(url)==='/fixture.wav'){if(heldFetch)await heldFetch.promise;return new Response(original);}if(String(url).includes('/recordings'))return Response.json({recordings:[],cursor:null});throw new Error(`Unexpected fixture request: ${url}`);};
const {attach,detach,getAudioTransport}=await import(pathToFileURL(path.join(out,'fixture.js')));
const {recordingHash}=await import(pathToFileURL(sessionModule));
let h;
function harness(){
 const sessions=new Map(),chunks=new Map(),inputs=[];let acquisitions=0,recorders=0;
 const store={async create(session){sessions.set(session.id,structuredClone(session));chunks.set(session.id,[]);},async list(song){return [...sessions.values()].filter(row=>row.songId===song).map(row=>structuredClone(row));},async append(id,sequence,blob,observation){const row=sessions.get(id);chunks.get(id).push({sessionId:id,sequence,blob,sha256:await recordingHash(blob),byteCount:blob.size,...observation});row.chunkCount++;row.byteCount+=blob.size;},async settle(id,state,receipt={}){Object.assign(sessions.get(id),{state,completeCapture:state==='stopped'},receipt);}};
 class Recorder{constructor(stream){this.stream=stream;this.state='inactive';recorders++;}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable({data:new Blob(['encoded']),timecode:0});queueMicrotask(()=>this.onstop());}}
 return {store,sessions,inputs,Recorder,get acquisitions(){return acquisitions;},get recorders(){return recorders;},async acquire(){acquisitions++;if(permission)await permission.promise;if(denied)throw new Error('Microphone permission denied');const track={stopped:0,stop(){this.stopped++;},getSettings:()=>({sampleRate:48000,channelCount:1}),addEventListener(){}};inputs.push(track);return {getAudioTracks:()=>[track],getTracks:()=>[track]};}};
}
const delay=()=>new Promise(resolve=>setTimeout(resolve,5));
const wait=async(predicate,label)=>{const until=Date.now()+5000;while(!predicate()){if(Date.now()>until)throw new Error(`${label}: ${document.body.textContent}`);await delay();}};
const button=name=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===name);
const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await delay();};
const label=text=>[...document.querySelectorAll('label')].find(node=>node.textContent.trim().startsWith(text));
const select=async(text,value)=>{const node=label(text).querySelector('select');for(const option of node.options)option.selected=String(option.__value??option.value)===String(value);node.dispatchEvent(new Event('change',{bubbles:true}));await delay();};
const reset=async()=>{if(component)await detach(component);heldPlay=null;heldFetch=null;heldResume=null;permission=null;denied=false;contexts.length=0;playCalls=0;h=harness();globalThis.__capture=h;document.body.innerHTML='<div id="target"></div>';component=attach(document.querySelector('#target'),{arrangement,assets});await wait(()=>button('Record microphone'),'mount');await delay();};
const cases=[];let status='failed';
try{
 await reset();assert.equal(h.acquisitions,0);assert.equal(contexts.length,0);assert.equal(document.querySelector('input[type="checkbox"]').checked,false);
 await select('Count-in ',1);await wait(()=>document.body.textContent.includes('120 quarter-note BPM · 3/8'),'saved tempo');
 await click('Record microphone');await wait(()=>document.body.textContent.includes('Count-in 1 of 3'),'audio-clock count-in');
 assert.equal(h.sessions.size,0);assert.equal(h.recorders,0);const audio=contexts[0];assert.equal(audio.nodes.filter(n=>n.kind==='oscillator').length,3);
 assert.deepEqual(audio.nodes.filter(n=>n.kind==='oscillator').map(n=>n.starts[0][0]),[.08,.33,.58]);
 const input=audio.nodes.find(n=>n.kind==='input'),monitor=input.connections.find(n=>n.kind==='gain');assert.equal(monitor.gain.value,0);
 const checkbox=document.querySelector('input[type="checkbox"]');checkbox.click();await delay();assert.equal(monitor.gain.value,.5);assert.ok(document.body.textContent.includes('loud feedback'));
 await click('Play');assert.ok(document.body.textContent.includes('Stop or cancel the recording'));assert.equal(contexts.length,1);
 document.querySelector('button[aria-label="Play or pause"]').click();await delay();assert.equal(playCalls,0);
 const native=document.querySelector('audio[aria-label="Source preview"]');await native.play();assert.equal(native.paused,true);assert.equal(getAudioTransport().current.kind,'capture');
 audio.currentTime=.829;await new Promise(resolve=>setTimeout(resolve,35));assert.equal(h.recorders,0);audio.currentTime=.83;
 await wait(()=>button('Stop recording'),'capture after full count-in');assert.equal(h.recorders,1);assert.equal(h.sessions.size,1);assert.ok(document.querySelector('meter').value>0);
 await click('Stop recording');assert.equal(audio.closeCalls,1);assert.ok(h.inputs.every(track=>track.stopped===1));assert.equal(getAudioTransport().current,null);
 cases.push('Saved 3/8 opening count-in, audio-clock fence, meter and opt-in monitor graph, playback exclusion, unchanged encoder source and full cleanup');
 await reset();await select('Count-in ',2);await click('Record microphone');await wait(()=>button('Cancel recording'),'cancel ready');await click('Cancel recording');await wait(()=>button('Record microphone'),'cancel returned');assert.equal(h.recorders,0);assert.equal(h.sessions.size,0);assert.equal(contexts[0].closeCalls,1);assert.equal(h.inputs[0].stopped,1);assert.equal(getAudioTransport().current,null);
 cases.push('Cancel count-in creates no false capture and stops all input/context resources');
 await reset();await click('Play');await wait(()=>contexts[0]?.nodes.some(n=>n.kind==='buffer'&&n.starts.length),'arrangement scheduled');
 const source=contexts[0].nodes.find(n=>n.kind==='buffer');await click('Record microphone');await wait(()=>button('Stop recording'),'recording owns');assert.ok(source.stopped>0);assert.ok(source.disconnected>0);
 await click('Close arrangement');assert.equal(getAudioTransport().current.kind,'capture');await click('Stop recording');
 cases.push('Capture stops actual arrangement graph nodes; obsolete arrangement unmount cannot release new capture owner');
 await reset();heldFetch=deferred();await click('Play');await wait(()=>button('Loading audio…'),'pending decode');await click('Record microphone');await wait(()=>button('Stop recording'),'recording takes loading lease');heldFetch.resolve();await delay();await delay();assert.equal(contexts[0].nodes.filter(n=>n.kind==='buffer').length,0);await click('Stop recording');
 cases.push('Pending arrangement fetch cannot schedule after recording takes ownership');
 await reset();heldPlay=deferred();document.querySelector('button[aria-label="Play or pause"]').click();await wait(()=>playCalls===1,'pending global play');const oldPlay=heldPlay;await click('Record microphone');await wait(()=>button('Stop recording'),'recording before late play');oldPlay.resolve();await delay();assert.equal(document.querySelector('.player audio').paused,true);assert.equal(getAudioTransport().current.kind,'capture');await click('Stop recording');
 cases.push('Late global play promise is fenced without displacing microphone ownership');
 await reset();permission=deferred();await click('Record microphone');await click('Cancel recording');assert.equal(contexts[0].closeCalls,1);permission.resolve();await delay();await delay();assert.equal(h.sessions.size,0);assert.equal(h.inputs[0].stopped,1);assert.equal(getAudioTransport().current,null);
 cases.push('Cancelling the permission wait closes eventual stream without beginning capture');
 await reset();denied=true;await click('Record microphone');await wait(()=>document.querySelector('[role="alert"]'),'denial');assert.equal(h.sessions.size,0);assert.equal(contexts[0].closeCalls,1);assert.equal(getAudioTransport().current,null);
 cases.push('Permission denial releases transport and prepared audio context');
 await reset();await select('Count-in ',1);await click('Record microphone');await wait(()=>document.body.textContent.includes('Count-in 1 of 3'),'count before navigation');await click('Switch Song');assert.equal(h.recorders,0);assert.equal(h.inputs[0].stopped,1);assert.equal(contexts[0].closeCalls,1);assert.equal(getAudioTransport().current,null);
 cases.push('Song navigation during count-in closes input and never retargets a capture');
 await reset();await select('Count-in ',1);await select('Count-in timing','manual');assert.equal(button('Record microphone').disabled,true);const bpm=label('Quarter-note BPM').querySelector('input');bpm.value='90';bpm.dispatchEvent(new Event('input',{bubbles:true}));await delay();assert.equal(button('Record microphone').disabled,false);
 cases.push('Manual count-in has no invented BPM; explicit valid settings unlock recording');

 await reset();document.querySelector('input[type="checkbox"]').click();await delay();permission=deferred();await click('Record microphone');document.querySelector('input[type="checkbox"]').click();await delay();assert.equal(document.querySelector('input[type="checkbox"]').checked,false);permission.resolve();await wait(()=>button('Stop recording'),'capture after monitoring revoked during permission');const revokeContext=contexts[0],revokeInput=revokeContext.nodes.find(n=>n.kind==='input');assert.equal(revokeInput.connections.find(n=>n.kind==='gain').gain.value,0);await click('Stop recording');
 cases.push('Monitoring OFF during delayed microphone permission wins before any microphone output connects');
 await reset();document.querySelector('input[type="checkbox"]').click();await delay();heldResume=deferred();await click('Record microphone');document.querySelector('input[type="checkbox"]').click();await delay();heldResume.resolve();await wait(()=>button('Stop recording'),'capture after monitoring revoked during resume');const resumeInput=contexts[0].nodes.find(n=>n.kind==='input');assert.equal(resumeInput.connections.find(n=>n.kind==='gain').gain.value,0);await click('Stop recording');
 cases.push('Monitoring OFF during delayed audio-context resume stays silent before output connection');
 await reset();heldResume=deferred();const abandonedResume=heldResume;await click('Record microphone');await wait(()=>h.inputs.length===1,'microphone acquired before pending audio resume');await click('Cancel recording');await wait(()=>button('Record microphone')&&!button('Record microphone').disabled,'Cancel settles start without resolving native resume');
 assert.equal(h.sessions.size,0);assert.equal(h.recorders,0);assert.equal(h.inputs[0].stopped,1);assert.equal(contexts[0].closeCalls,1);assert.equal(getAudioTransport().current,null);
 heldResume=null;await click('Record microphone');await wait(()=>button('Stop recording'),'new user-owned capture after cancellation');assert.equal(h.recorders,1);assert.equal(h.sessions.size,1);abandonedResume.resolve();await delay();await delay();assert.equal(h.recorders,1);assert.equal(h.sessions.size,1);assert.equal(contexts[0].nodes.length,0);assert.equal(contexts[0].closeCalls,1);assert.equal(getAudioTransport().current.kind,'capture');await click('Stop recording');
 cases.push('Cancelling pending native audio resume immediately restores Record; late old resume cannot revive or steal a new capture');
 await reset();permission=deferred();await click('Record microphone');await click('Advance revision');permission.resolve();await wait(()=>button('Record microphone')&&!button('Record microphone').disabled,'revision change permission terminal state');assert.equal(h.sessions.size,0);assert.equal(h.inputs[0].stopped,1);assert.equal(getAudioTransport().current,null);
 cases.push('Same-Song revision change during permission rejects stale start and returns usable recording controls');
 await reset();await select('Count-in ',1);await click('Record microphone');await wait(()=>document.body.textContent.includes('Count-in 1 of 3'),'count-in before revision');await click('Advance revision');await wait(()=>button('Record microphone')&&!button('Record microphone').disabled,'count-in revision terminal state');assert.equal(h.sessions.size,0);assert.equal(h.inputs[0].stopped,1);
 cases.push('Same-Song revision change during count-in cancels without leaving active controls stuck');
 await reset();await click('Record microphone');await wait(()=>button('Stop recording'),'capture before revision');const captured=[...h.sessions.values()][0];await click('Advance revision');await click('Stop recording');await wait(()=>button('Save recording'),'old revision capture settled');assert.equal(captured.baseRevisionId,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');assert.equal(captured.state,'stopped');assert.equal(getAudioTransport().current,null);
 cases.push('Same-Song revision change during capture preserves original revision and still allows normal stop/retention');
 await reset();const stale=document.querySelector('audio[aria-label="Source preview"]');await stale.play();stale.pause();await click('Play');await wait(()=>getAudioTransport().current?.source.startsWith('arrangement-'),'arrangement owner after native pause');const currentOwner=getAudioTransport().current.source;stale.dispatchEvent(new Event('play'));assert.equal(getAudioTransport().current.source,currentOwner);assert.equal(button('Playing…').disabled,true);
 cases.push('A paused source stale queued play event cannot steal a newer arrangement owner');

 await reset();const globalButton=()=>document.querySelector('button[aria-label="Play or pause"]');globalButton().click();await wait(()=>playCalls===1,'global starts');const globalAudio=document.querySelector('.player audio');
 mediaEnded.add(globalAudio);mediaState.set(globalAudio,true);globalAudio.dispatchEvent(new Event('pause'));globalAudio.dispatchEvent(new Event('ended'));
 await wait(()=>playCalls===2&&document.querySelector('.player strong').textContent==='Retained take B','natural end advances next retained take');assert.equal(globalAudio.paused,false);
 const liveGlobalOwner=getAudioTransport().current.source;globalAudio.dispatchEvent(new Event('ended'));await delay();assert.equal(playCalls,2);assert.equal(getAudioTransport().current.source,liveGlobalOwner);
 const repeat=document.querySelector('button[aria-label="Repeat"]');repeat.click();await delay();repeat.click();await delay();assert.equal(repeat.textContent,'Repeat: one');
 mediaEnded.add(globalAudio);mediaState.set(globalAudio,true);globalAudio.dispatchEvent(new Event('pause'));globalAudio.dispatchEvent(new Event('ended'));
 await wait(()=>playCalls===3,'repeat one after genuine end');assert.equal(document.querySelector('.player strong').textContent,'Retained take B');
 await click('Record microphone');await wait(()=>button('Stop recording'),'capture preempts repeat');mediaEnded.add(globalAudio);globalAudio.dispatchEvent(new Event('ended'));await delay();assert.equal(playCalls,3);assert.equal(getAudioTransport().current.kind,'capture');await click('Stop recording');
 cases.push('Global natural EOF advances queue and repeat-one; stale or preempted ended never restarts audio or steals capture');

 await reset();const nativeLoop=document.querySelector('audio[aria-label="Source preview"]');await nativeLoop.play();const nativeOwner=getAudioTransport().current.source;assert.ok(nativeOwner.startsWith('media-'));
 let loopLease=null;nativeLoop.addEventListener('ended',()=>{if(!nativeLoop.ended||!getAudioTransport().ownsMedia(nativeLoop))return;loopLease=getAudioTransport().claim('source-preview-test-loop',{media:nativeLoop,stop:()=>nativeLoop.pause()});nativeLoop.currentTime=0;void nativeLoop.play();});
 mediaEnded.add(nativeLoop);mediaState.set(nativeLoop,true);nativeLoop.dispatchEvent(new Event('pause'));assert.equal(getAudioTransport().current.source,nativeOwner);nativeLoop.dispatchEvent(new Event('ended'));await delay();assert.equal(loopLease?.isCurrent(),true);assert.equal(nativeLoop.paused,false);loopLease.release();nativeLoop.pause();
 cases.push('Native-resumed source genuine EOF retains ownership through pause/ended so its fenced loop restart can claim; delayed cleanup cannot release the new lease');
 status='passed';console.log(`PASS ${cases.length} simulated transport and recording UI scenarios`);
}finally{if(component)await detach(component);await writeFile(path.join(out,'verification.json'),JSON.stringify({status,scope:'Actual Svelte/controller code; fake DOM, audio clock/nodes, microphone, encoder, storage, media and HTTP. No real-browser, hardware, listening or latency qualification.',cases},null,2));win.happyDOM.abort();}
