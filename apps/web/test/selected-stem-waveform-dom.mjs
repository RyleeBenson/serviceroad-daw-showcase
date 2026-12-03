// Hydrated interaction against synthetic HTTP state. Not real-browser/audio acceptance.
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const web=fileURLToPath(new URL('../',import.meta.url)), work=path.join(web,'node_modules/.cache/selected-stem-dom');
await mkdir(work,{recursive:true});
const entry=path.join(work,'entry.js');
await writeFile(entry,`import {createClassComponent} from 'svelte/legacy';import Component from ${JSON.stringify(path.join(web,'src/lib/workspace/WaveformReconstruction.svelte'))};export const attach=(target,props)=>createClassComponent({component:Component,target,props});`);
await build({configFile:false,envFile:false,root:web,esbuild:{tsconfigRaw:JSON.stringify({compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'bundler'}})},plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:path.join(work,'build'),emptyOutDir:true,lib:{entry,formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','localStorage','getComputedStyle']){
 Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
}
Object.defineProperty(navigator,'locks',{value:{request:(_name,_options,fn)=>fn()},configurable:true});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
const {attach}=await import(pathToFileURL(path.join(work,'build/fixture.js')));
const source={songId:'song',role:'estimated_stem',stemRole:'guitar',fileName:'HTDemucs - Guitar (estimated).wav',decodeSampleRateHz:44100,sampleCount:661500,sourceAssetId:'original',asset:{id:'stem',sha256:'a'.repeat(64),byteCount:5292044,contentType:'audio/wav'}};
const region={startSample:0,endSample:661500,sampleRateHz:44100};
let jobs=[],posts=[],saved=0,opened=null,rejectNext=false;
globalThis.fetch=async(url,init={})=>{
 if(url.endsWith('/waveform-capabilities'))return Response.json({engine:'yue2-waveform-v1',enabled:true,maxSourceSeconds:60,modes:{reconstruction:{supported:true}}});
 if(url.includes('/waveform-jobs')&&(!init.method||init.method==='GET')){
  if(url.endsWith('/saved-job'))return Response.json({job:jobs[0]});
  return Response.json({jobs:url.includes('idempotencyKey=')?jobs.filter(job=>job.idempotencyKey===decodeURIComponent(url.split('idempotencyKey=')[1])):jobs});
 }
 if(url.endsWith('/waveform-jobs')&&init.method==='POST'){
  const input=JSON.parse(init.body);posts.push({input,key:init.headers['Idempotency-Key']});
  if(rejectNext){rejectNext=false;return Response.json({error:{code:'waveform_source_provenance_changed',message:'The selected stem lineage changed.'}},{status:409});}
  const job={id:'saved-job',songId:'song',idempotencyKey:init.headers['Idempotency-Key'],source:{assetId:input.sourceAssetId,sha256:input.sourceSha256,region:input.sourceRegion,sourceRole:'estimated_stem',sourceStemRole:input.sourceStemRole},status:'completed',stage:'completed',mode:'reconstruction',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),output:{assetId:'new-audio',takeId:'new-take',receiptAssetId:'receipt',sha256:'b'.repeat(64),contentUrl:'/control/v1/assets/new-audio/content',receiptContentUrl:'/control/v1/assets/receipt/content',durationMs:15000}};
  jobs=[job];return Response.json({job});
 }
 throw new Error(`Unmocked ${init.method||'GET'} ${url}`);
};
const until=async(predicate,label)=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw new Error(`Timeout ${label}: ${document.body.textContent}`);await new Promise(resolve=>setTimeout(resolve,10));}};
const button=text=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===text);
document.body.innerHTML='<main></main>';
const component=attach(document.querySelector('main'),{songId:'song',source,region,onSaved:()=>saved++,onSelectSource:(...args)=>opened=args});
try{
 await until(()=>button('Check saved reconstructions')&&!button('Check saved reconstructions').disabled,'ready');
 assert.match(document.body.textContent,/only the selected guitar estimate/);
 assert.match(document.body.textContent,/full mix is not substituted/);
 const textarea=document.querySelector('textarea');textarea.value='Preserve the isolated guitar performance';textarea.dispatchEvent(new Event('input',{bubbles:true}));
 await until(()=>button('Reconstruct selected audio')&&!button('Reconstruct selected audio').disabled,'enabled');button('Reconstruct selected audio').click();
 await until(()=>button('Download verified reconstruction'),'saved');
 assert.equal(posts.length,1);assert.equal(posts[0].input.sourceAssetId,'stem');assert.equal(posts[0].input.sourceStemRole,'guitar');assert.deepEqual(posts[0].input.sourceRegion,region);assert.equal(saved,1);
 assert.equal(document.querySelector('audio').getAttribute('src'),'/control/v1/assets/new-audio/content');
 component.$set({source:{...source,stemRole:'piano',fileName:'Piano (same audio bytes).wav'}});
 await until(()=>document.body.textContent.includes('only the selected piano estimate'),'alias switched');
 assert.equal(button('Download verified reconstruction'),undefined);assert.equal(document.querySelector('audio'),null);assert.equal(document.querySelector('textarea').value,'');
 const history=[...document.querySelectorAll('details button')].find(item=>item.textContent.includes('Saved reconstruction'));
 assert.ok(history);history.click();await until(()=>opened!==null,'history source callback');
 assert.deepEqual(opened,['stem',region,'guitar']);assert.equal(posts.length,1);
 // A controlled pre-admission rejection can be corrected only after an exact-key read confirms absence.
 rejectNext=true;
 const correctedStyle=document.querySelector('textarea');correctedStyle.value='Preserve the selected piano estimate';correctedStyle.dispatchEvent(new Event('input',{bubbles:true}));
 await until(()=>!button('Reconstruct selected audio').disabled,'corrected input enabled');button('Reconstruct selected audio').click();
 await until(()=>document.body.textContent.includes('The selected stem lineage changed.'),'controlled rejection');
 assert.equal(posts.length,2);assert.equal(posts[1].input.sourceStemRole,'piano');
 assert.equal(button('Discard rejected request and edit inputs'),undefined);
 button('Check saved reconstructions').click();
 await until(()=>button('Discard rejected request and edit inputs'),'confirmed absent');button('Discard rejected request and edit inputs').click();
 await until(()=>!button('Reconstruct selected audio').disabled,'discarded safe rejection');
 button('Reconstruct selected audio').click();await until(()=>button('Download verified reconstruction'),'corrected saved');
 assert.equal(posts.length,3);assert.notEqual(posts[1].key,posts[2].key);assert.equal(posts[2].input.sourceStemRole,'piano');
 console.log(JSON.stringify({passed:5,syntheticHttp:true,hydratedSvelte:true,browserExecuted:false,audioAudition:false,cases:['exact named guitar asset/range dispatch','separate saved output without full-mix substitution','same-byte alias navigation hides stale output and resets style','history reopen retains original stem role without inference','rejected stem admission requires absent-job read before discard and fresh corrected request']},null,2));
}finally{component.$destroy();await win.happyDOM.close();await rm(path.join(work,'build'),{recursive:true,force:true});}
