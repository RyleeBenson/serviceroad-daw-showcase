// Actual hydrated Svelte and capture controller; injected recorder, storage and
// HTTP responses. This is deliberately not browser/device/audio qualification.
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/browser/recording-fixture'),out=path.join(web,'node_modules/.cache/recording-dom');
await mkdir(out,{recursive:true});
const real=path.join(web,'src/lib/workspace/recording-session.js');
await build({configFile:false,envFile:false,root,plugins:[{
 name:'capture-dependencies',enforce:'pre',
 resolveId(source,importer){if(source==='./recording-session.js'&&importer?.endsWith('RecordingCapture.svelte'))return '\0capture-dependencies';},
 load(id){if(id!=='\0capture-dependencies')return;return `import {assembleRecording,createRecordingController as actual} from ${JSON.stringify(real)};
 export {assembleRecording}; export const createRecordingStore=()=>globalThis.__capture.store;
 export const recordingCapability=()=>({available:true,mimeType:'audio/webm;codecs=opus'});
 export const createRecordingController=options=>actual({...options,getUserMedia:()=>globalThis.__capture.acquire(),Recorder:globalThis.__capture.Recorder,schedule:()=>1,unschedule:()=>{}});`;}
},svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:out,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key]});
Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
const {recordingHash}=await import(pathToFileURL(real));
const {attach,detach}=await import(pathToFileURL(path.join(out,'fixture.js')));
const song='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',other='cccccccc-cccc-4ccc-8ccc-cccccccccccc',assetId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const delay=()=>new Promise(resolve=>setTimeout(resolve,5));
const wait=async(predicate,label)=>{const until=Date.now()+5000;while(!predicate()){if(Date.now()>until)throw new Error(`${label}: ${document.body.textContent}`);await delay();}};
const button=name=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===name);
const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await delay();};
let component,h,requests=[],heldUpload=null,failManifest=false;
function harness(){
 const sessions=new Map(),chunks=new Map(),state={acquisitions:0,released:0,recorder:null,permission:null};
 const store={
  async create(session){sessions.set(session.id,structuredClone(session));chunks.set(session.id,[]);},
  async list(id){return [...sessions.values()].filter(row=>row.songId===id).map(row=>structuredClone(row));},
  async read(id){return sessions.has(id)?{session:structuredClone(sessions.get(id)),chunks:structuredClone(chunks.get(id))}:null;},
  async append(id,sequence,blob,observation){const row=sessions.get(id);assert.equal(sequence,row.chunkCount);chunks.get(id).push({sessionId:id,sequence,blob,sha256:await recordingHash(blob),byteCount:blob.size,...observation});row.byteCount+=blob.size;row.chunkCount++;},
  async settle(id,status,receipt={}){const row=sessions.get(id);const complete=status==='saved'?row.completeCapture:status==='stopped';Object.assign(row,receipt,{state:status,completeCapture:complete});},
  async recoverSnapshot(){throw new Error('Not used in this UI fixture');}
 };
 class Recorder{constructor(){state.recorder=this;this.state='inactive';this.mimeType='audio/webm;codecs=opus';}start(){this.state='recording';}stop(){if(this.state==='inactive')return;this.state='inactive';this.ondataavailable({data:new Blob(['encoded capture']),timecode:0});queueMicrotask(()=>this.onstop());}}
 const track={stop(){state.released++;},getSettings(){return {sampleRate:48000,channelCount:1};},addEventListener(){}};
 return {...state,sessions,chunks,store,Recorder,state,async acquire(){state.acquisitions++;if(state.permission)await state.permission.promise;return {getTracks:()=>[track],getAudioTracks:()=>[track]};}};
}
globalThis.fetch=async(url,init={})=>{
 const pathname=String(url),method=init.method||'GET';requests.push({pathname,method,body:init.body});
 if(method==='GET'&&/\/recordings(?:\?|$)/.test(pathname))return Response.json({recordings:[],cursor:null});
 const owner=pathname.match(/\/songs\/([^/]+)\//)?.[1];assert.ok([song,other].includes(owner));
 if(method==='POST'&&pathname.endsWith('/audio-sources')){if(heldUpload)await heldUpload.promise;const sha256=await recordingHash(init.body);return Response.json({asset:{asset:{id:assetId,sha256,channels:1},sampleCount:48000,decodeSampleRateHz:48000},deduplicated:false},{status:201});}
 if(method==='POST'&&pathname.endsWith('/recordings')){if(failManifest)return Response.json({error:{code:'recording_publication_unconfirmed',message:'Recording receipt could not be confirmed; original source retained.'}},{status:503});const body=JSON.parse(init.body);return Response.json({recording:{songId:owner,captureId:body.session.id,sourceAssetId:body.sourceAssetId,encodedSha256:body.encodedSha256,encodedByteCount:body.session.byteCount,baseRevisionId:body.session.baseRevisionId,completeCapture:body.completeCapture,verification:{encodedBytes:'verified',chunkSequence:'verified',decodedIdentity:'matches_registered_source',completion:'client_encoder_claim_only',timing:'unqualified'},manifestAsset:{id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}},reused:false},{status:201});}
 throw new Error(`Unexpected request ${method} ${pathname}`);
};
const reset=async()=>{if(component)await detach(component);requests=[];heldUpload=null;failManifest=false;h=harness();globalThis.__capture=h;document.body.innerHTML='<main id="target"></main>';component=attach(document.querySelector('#target'));await wait(()=>button('Record microphone'),'mount');await delay();};
const cases=[];let status='failed';
try{
 await reset();assert.equal(requests.filter(r=>r.method==='POST').length,0);cases.push('Opening discovers saved captures with GET only');
 h.state.permission=deferred();button('Record microphone').click();button('Record microphone').click();await delay();assert.equal(h.state.acquisitions,1);h.state.permission.resolve();await wait(()=>button('Stop recording')&&!button('Stop recording').disabled,'one recorder');await click('Stop recording');await wait(()=>button('Save recording'),'stopped');assert.equal(h.sessions.size,1);assert.equal(h.state.released,1);cases.push('Two immediate Record clicks acquire one stream and preserve one ordered capture');
 heldUpload=deferred();await click('Save recording');await wait(()=>requests.some(r=>r.pathname.endsWith('/audio-sources')),'upload');await click('Switch Song');heldUpload.resolve();await wait(()=>requests.some(r=>r.method==='POST'&&r.pathname.endsWith('/recordings')),'manifest');await wait(()=>document.body.textContent.includes(`Saved owners: ${song}`),'original owner callback');assert.ok(requests.filter(r=>r.method==='POST').every(r=>r.pathname.includes(song)));assert.ok(!document.body.textContent.includes('Recording saved as an original source'));cases.push('Pending save finishes under original Song and cannot mark the newly selected Song saved');
 await reset();h.state.permission=deferred();await click('Record microphone');await click('Switch Song');h.state.permission.resolve();await delay();await delay();assert.equal(h.sessions.size,0);assert.equal(h.state.released,1);assert.equal(requests.filter(r=>r.method==='POST').length,0);cases.push('Navigation during permission closes eventual input and persists no retargeted recording');
 await reset();await click('Record microphone');await click('Stop recording');await wait(()=>button('Save recording'),'saveable');failManifest=true;await click('Save recording');await wait(()=>document.querySelector('[role="alert"]'),'failed typed receipt');assert.equal([...h.sessions.values()][0].state,'stopped');assert.ok(!document.body.textContent.includes(`Saved owners: ${song}`));failManifest=false;await click('Save recording');await wait(()=>[...h.sessions.values()][0].state==='saved','same capture retry');const manifests=requests.filter(r=>r.method==='POST'&&r.pathname.endsWith('/recordings'));assert.equal(manifests.length,2);assert.equal(manifests[0].body,manifests[1].body);cases.push('Unconfirmed typed receipt retains local material and retries exact capture manifest');
 status='passed';console.log(`PASS ${cases.length} simulated recording UI scenarios`);
}finally{if(component)await detach(component);await writeFile(path.join(out,'verification.json'),JSON.stringify({status,scope:'Actual Svelte/controller; injected MediaRecorder, memory storage and HTTP, no browser/device qualification',cases},null,2));win.happyDOM.abort();}
