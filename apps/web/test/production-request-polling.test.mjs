// Hydrated component, controlled timers and synthetic HTTP only. No paid dispatch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {songId,baseRevisionId,producedPlan} from './browser/producer-evidence-fixture/data.mjs';
const web=fileURLToPath(new URL('../',import.meta.url)),fixture=path.join(web,'test/browser/producer-evidence-fixture'),output=path.join(web,'node_modules/.cache/production-request-polling');
await build({configFile:false,envFile:false,root:fixture,logLevel:'error',esbuild:{tsconfigRaw:JSON.stringify({compilerOptions:{target:'ES2022',verbatimModuleSyntax:true}})},plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(fixture,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','File','Blob','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
let visibility='visible';Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
const setVisibility=value=>{visibility=value;document.dispatchEvent(new Event('visibilitychange'));};
Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
const nativeSetTimeout=globalThis.setTimeout,nativeClearTimeout=globalThis.clearTimeout,timers=new Map();let timerSequence=0;
globalThis.setTimeout=(fn,ms,...args)=>{if(ms!==3000)return nativeSetTimeout(fn,ms,...args);const id=++timerSequence;timers.set(id,()=>fn(...args));return id;};
globalThis.clearTimeout=id=>{if(timers.has(id))timers.delete(id);else nativeClearTimeout(id);};
const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.js')));
const settle=()=>new Promise(resolve=>nativeSetTimeout(resolve,15));
const wait=async(predicate,label)=>{const deadline=Date.now()+4000;while(!predicate()){if(Date.now()>deadline)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await settle();}};
const button=label=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===label);
const click=async label=>{await wait(()=>button(label)&&!button(label).disabled,label);button(label).click();await settle();};
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const pending=()=>JSON.parse(localStorage.getItem(`production-request:${songId}`));
let component,record,requests,post,postMode,readMode,readHold,recoveryMode;
const posts=()=>requests.filter(item=>item.method==='POST'&&!item.attemptId);
globalThis.fetch=async(url,init={})=>{
 if(String(url).endsWith('/production-decisions/history'))return Response.json({attempts:[],cursor:null,partial:false,activeAttemptId:null});
 const match=String(url).match(/^\/control\/v1\/songs\/([^/]+)\/production-decisions(?:\/([^/]+))?(?:\/(recover|cancel))?$/);assert.ok(match,`Unexpected route ${url}`);
 const request={url:String(url),method:init.method||'GET',songId:match[1],attemptId:match[2],action:match[3],key:init.headers?.['Idempotency-Key'],body:init.body,cache:init.cache};requests.push(request);
 if(request.method==='POST'&&!request.attemptId){assert.deepEqual(JSON.parse(request.body),{baseRevisionId});if(postMode==='gateway')return new Response('error code: 524',{status:524});await post.promise;return Response.json({status:'completed',plan:producedPlan});}
 if(request.action==='cancel'){record={status:'cancelled'};return Response.json(record);}
 if(request.action==='recover'){
  if(recoveryMode==='queue'){record={status:'queued',workflow:{status:'queued'},provider:{status:'not_dispatched'},publication:{status:'not_started'}};return Response.json(record,{status:202});}
  return Response.json({status:'completed',plan:producedPlan});
 }
 assert.equal(request.cache,'no-store');
 if(readMode==='gateway')return new Response('<html>gateway timeout</html>',{status:524});
 if(readMode==='held'){const snapshot=structuredClone(record);await readHold.promise;return Response.json(snapshot);}
 if(record.status==='not_found')return Response.json({error:{code:'not_found'}},{status:404});
 return Response.json(record);
};
const mount=async()=>{document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'));await settle();};
const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
const reset=async()=>{await unmount();localStorage.clear();timers.clear();visibility='visible';record={status:'running'};requests=[];post=deferred();readHold=deferred();postMode='held';readMode='normal';recoveryMode='complete';await mount();};
const poll=async()=>{assert.equal(timers.size,1,'one read-only polling timer');const [id,fn]=timers.entries().next().value;timers.delete(id);fn();await settle();};
const rejected=()=>({status:'validation_failed',savedResponse:true,validationFailure:{code:'invalid_production_decision',message:'Synthetic invalid candidate.'}});
test('long-running production request polling and transport recovery',async t=>{
 try{
  await t.test('retained admission stays pending throughout a held POST and accepts its later acknowledgement once',async()=>{
   await reset();record={status:'admission_pending',workflow:{status:'admission_pending'},provider:{status:'not_dispatched'},publication:{status:'not_started'}};
   await click('Ask the producer');const identity=pending();await poll();
   assert.match(document.body.textContent,/Saving your request/);assert.doesNotMatch(document.body.textContent,/No production request was admitted|Request stopped/);
   assert.deepEqual(pending(),identity);assert.equal(posts().length,1);assert.equal(button('Ask the producer'),undefined);assert.equal(button('Retry this request'),undefined);assert.equal(button('Continue saving this request').disabled,true);assert.equal(timers.size,1);
   await poll();assert.deepEqual(pending(),identity);assert.equal(posts().length,1);
   post.resolve();await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'original admission acknowledgement');assert.equal(pending(),null);assert.equal(timers.size,0);assert.equal(posts().length,1);
  });
  await t.test('lost admission acknowledgement and reopen preserve one identity until explicit recovery',async()=>{
   await reset();postMode='gateway';record={status:'admission_pending',workflow:{status:'admission_pending'},provider:{status:'not_dispatched'},publication:{status:'not_started'}};
   await click('Ask the producer');const identity=pending();assert.match(document.body.textContent,/Saving your request/);assert.equal(posts().length,1);assert.equal(button('Retry this request'),undefined);
   await unmount();await mount();await wait(()=>button('Continue saving this request'),'reopened pending admission');assert.deepEqual(pending(),identity);assert.equal(posts().length,1);
   await poll();assert.equal(requests.at(-1).method,'GET');assert.equal(requests.at(-1).attemptId,identity.attemptId);assert.equal(posts().length,1);
   await click('Continue saving this request');assert.equal(requests.at(-1).action,'recover');assert.equal(requests.at(-1).attemptId,identity.attemptId);assert.equal(posts().length,1);assert.match(document.body.textContent,/Saved callbacks: 1/);assert.equal(pending(),null);
  });
  await t.test('explicit admission recovery can queue the same request and continue read-only worker progress',async()=>{
   await reset();postMode='gateway';recoveryMode='queue';record={status:'admission_pending',workflow:{status:'admission_pending'}};
   await click('Ask the producer');const identity=pending();await click('Continue saving this request');
   assert.match(document.body.textContent,/Your request is saved in the queue/);assert.deepEqual(pending(),identity);assert.equal(timers.size,1);assert.equal(posts().length,1);assert.match(document.body.textContent,/Saved callbacks: 0/);
   record={status:'running',workflow:{status:'active'}};await poll();assert.match(document.body.textContent,/producer is working/);assert.deepEqual(pending(),identity);
   record={status:'completed',publication:{status:'saved'},plan:producedPlan};await poll();assert.equal(pending(),null);assert.equal(timers.size,0);assert.equal(posts().length,1);assert.equal(requests.filter(item=>item.action==='recover').length,1);assert.match(document.body.textContent,/Saved callbacks: 1/);
  });
  await t.test('polls live status during the original POST, then settles terminal truth and ignores late ACK',async()=>{
   await reset();button('Ask the producer').click();button('Ask the producer')?.click();await wait(()=>posts().length===1,'initial dispatch');const identity=pending();await poll();assert.match(document.body.textContent,/producer is working/);assert.deepEqual(pending(),identity);assert.equal(posts().length,1);
   await click('Check progress');assert.equal(posts().length,1);
   record=rejected();await poll();assert.match(document.body.textContent,/The suggestion could not be saved because it did not pass the Song checks/);assert.equal(timers.size,0);assert.equal(button('Check progress').disabled,false);
   post.resolve();await settle();assert.deepEqual(pending(),identity);assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(posts().length,1);
  });
  await t.test('plain-text 524 reconciles by GET and polling finds terminal failure with no retry',async()=>{
   await reset();postMode='gateway';await click('Ask the producer');await wait(()=>requests.some(item=>item.method==='GET'),'gateway reconciliation');const identity=pending();assert.doesNotMatch(document.body.textContent,/Unexpected token|not valid JSON|SyntaxError/);assert.match(document.body.textContent,/producer is working/);
   record=rejected();await poll();assert.match(document.body.textContent,/The suggestion could not be saved because it did not pass the Song checks/);assert.doesNotMatch(document.body.textContent,/unreadable response/);assert.deepEqual(pending(),identity);assert.equal(posts().length,1);assert.equal(timers.size,0);
  });
  await t.test('durable unknown provider failure stops polling and retains details through manual checks and reopen',async()=>{
   await reset();postMode='gateway';record={status:'outcome_unknown',failure:{code:'provider_failed',message:'Synthetic provider connection timed out.'},savedResponse:false};await click('Ask the producer');const identity=pending();
   assert.match(document.body.textContent,/This request ended without a confirmed producer result/);assert.match(document.body.textContent,/Synthetic provider connection timed out.*provider_failed/);assert.doesNotMatch(document.body.textContent,/may still be working|unreadable response/);assert.equal(timers.size,0);assert.equal(button('Open saved suggestion').disabled,true);assert.equal(button('Retry this request'),undefined);assert.equal(posts().length,1);
   const checks=requests.length;await click('Check progress');assert.equal(requests.length,checks+1);assert.equal(requests.at(-1).method,'GET');assert.equal(requests.at(-1).attemptId,identity.attemptId);assert.equal(timers.size,0);assert.match(document.body.textContent,/Synthetic provider connection timed out/);
   setVisibility('hidden');setVisibility('visible');await settle();assert.equal(requests.length,checks+1);
   await unmount();await mount();assert.equal(requests.length,checks+2);assert.equal(requests.at(-1).method,'GET');assert.equal(timers.size,0);assert.deepEqual(pending(),identity);assert.equal(posts().length,1);assert.match(document.body.textContent,/Synthetic provider connection timed out/);
  });
  await t.test('replica-local unknown status continues polling until a durable failure settles the open transport',async()=>{
   await reset();await click('Ask the producer');const identity=pending();record={status:'outcome_unknown'};await poll();assert.match(document.body.textContent,/may still be working/);assert.equal(timers.size,1);
   record={status:'outcome_unknown',failure:{code:'provider_failed',message:'Synthetic durable provider failure.'}};await poll();assert.equal(timers.size,0);assert.equal(button('Check progress').disabled,false);assert.match(document.body.textContent,/Synthetic durable provider failure/);assert.doesNotMatch(document.body.textContent,/Working on your producer request/);
   post.resolve();await settle();assert.deepEqual(pending(),identity);assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(posts().length,1);
  });
  await t.test('unavailable reads retain identity and resume with GET without a second POST',async()=>{
   await reset();postMode='gateway';readMode='gateway';await click('Ask the producer');const identity=pending();await poll();assert.match(document.body.textContent,/Progress could not be checked just now/);assert.doesNotMatch(document.body.textContent,/Unexpected token|<html>|SyntaxError/);assert.equal(posts().length,1);
   readMode='normal';record=rejected();await poll();assert.deepEqual(pending(),identity);assert.match(document.body.textContent,/The suggestion could not be saved because it did not pass the Song checks/);assert.equal(posts().length,1);
  });
  await t.test('closing stops local reads and reopening restores the original request with GET first',async()=>{
   await reset();await click('Ask the producer');const identity=pending();await unmount();assert.equal(timers.size,0);const count=requests.length;post.resolve();await settle();assert.equal(requests.length,count);assert.deepEqual(pending(),identity);
   await mount();await wait(()=>requests.length>count,'reopen GET');assert.equal(requests[count].method,'GET');assert.equal(requests[count].attemptId,identity.attemptId);assert.match(document.body.textContent,/producer is working/);assert.equal(posts().length,1);
   record=rejected();await poll();assert.equal(timers.size,0);
  });
  await t.test('not-found during open dispatch never offers a retry; known absent result only permits explicit same-key retry',async()=>{
   await reset();record={status:'not_found'};await click('Ask the producer');await poll();assert.equal(button('Retry this request'),undefined);assert.equal(posts().length,1);
   await unmount();post.resolve();await settle();postMode='gateway';await mount();await wait(()=>button('Retry this request'),'explicit retry after reopening');assert.equal(posts().length,1);assert.equal(timers.size,0);
  });
  await t.test('hidden tabs pause read polling and visible resume checks the same identity without dispatch',async()=>{
   await reset();await click('Ask the producer');await poll();const identity=pending();setVisibility('hidden');assert.equal(timers.size,0);const count=requests.length;await settle();assert.equal(requests.length,count);record=rejected();setVisibility('visible');await wait(()=>requests.length>count,'visible resume');assert.equal(requests[count].method,'GET');assert.equal(requests[count].attemptId,identity.attemptId);assert.equal(posts().length,1);assert.equal(timers.size,0);post.resolve();await settle();
  });
  await t.test('a late running GET cannot restore a request after the original response saved the plan',async()=>{
   await reset();await click('Ask the producer');readMode='held';await poll();post.resolve();await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'POST saved plan');assert.equal(pending(),null);readHold.resolve();await settle();assert.equal(pending(),null);assert.equal(timers.size,0);assert.match(document.body.textContent,/Saved callbacks: 1/);assert.equal(posts().length,1);
  });
  await t.test('navigation invalidates a stale polling read and resumes the exact original identity',async()=>{
   await reset();await click('Ask the producer');const identity=pending();readMode='held';await poll();await click('Switch Song');assert.equal(timers.size,0);readHold.resolve();await settle();assert.doesNotMatch(document.body.textContent,/producer is working/);assert.deepEqual(pending(),identity);
   readMode='normal';await click('Switch Song');await wait(()=>document.body.textContent.includes('producer is working'),'return to original request');assert.deepEqual(pending(),identity);assert.equal(posts().length,1);record=rejected();await poll();post.resolve();await settle();assert.equal(timers.size,0);
  });
  await t.test('cancellation supersedes an older polling read and late POST without another dispatch',async()=>{
   await reset();await click('Ask the producer');readMode='held';await poll();await click('Stop this request');assert.equal(pending(),null);assert.equal(timers.size,0);readHold.resolve();post.resolve();await settle();assert.equal(pending(),null);assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(posts().length,1);
  });
 }finally{await unmount();globalThis.setTimeout=nativeSetTimeout;globalThis.clearTimeout=nativeClearTimeout;win.happyDOM.abort();}
});
