// Actual hydrated Svelte component in happy-dom with synthetic API responses.
// No real browser, provider inference, private input, cloud persistence or musical acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {songId,otherSongId,baseRevisionId,producedPlan} from './browser/producer-evidence-fixture/data.mjs';

const web=fileURLToPath(new URL('../',import.meta.url));
const fixture=path.join(web,'test/browser/producer-evidence-fixture');
const output=path.join(web,'node_modules/.cache/production-terminal-dom');
await build({configFile:false,envFile:false,root:fixture,logLevel:'error',esbuild:{tsconfigRaw:JSON.stringify({compilerOptions:{target:'ES2022',verbatimModuleSyntax:true}})},plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(fixture,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','File','Blob','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.js')));
const failure={code:'invalid_production_decision',message:'Production materials[0] contains unsupported properties: speculativeRole.'};
const retained=()=>({status:'validation_failed',savedResponse:true,validationFailure:failure});
let component,record,requests,prepareMode,recoverMode,readFails,cancelMode,held;
const wait=async(predicate,label)=>{const deadline=Date.now()+4000;while(!predicate()){if(Date.now()>deadline)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await new Promise(resolve=>setTimeout(resolve,5));}};
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
const button=label=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===label);
const click=async label=>{await wait(()=>button(label)&&!button(label).disabled,label);button(label).click();await new Promise(resolve=>setTimeout(resolve,0));};
const preparations=()=>requests.filter(item=>item.method==='POST'&&!item.attemptId);
const pending=()=>JSON.parse(localStorage.getItem(`production-request:${songId}`));
const rejection=()=>Response.json({error:failure},{status:400});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
globalThis.fetch=async(url,init={})=>{
  if((!init.method||init.method==='GET')&&/^\/control\/v1\/songs\/[^/]+\/arrangement\/render-jobs$/.test(String(url)))return Response.json({jobs:[],cursor:null,partial:false});
  if(String(url).endsWith('/production-decisions/history'))return Response.json({attempts:[],cursor:null,partial:false,activeAttemptId:null});
  const match=String(url).match(/^\/control\/v1\/songs\/([^/]+)\/production-decisions(?:\/([^/]+))?(?:\/(recover|cancel))?$/);
  assert.ok(match,`Unexpected request ${url}`);
  const call={url:String(url),method:init.method||'GET',songId:match[1],attemptId:match[2],action:match[3],key:init.headers?.['Idempotency-Key'],body:init.body};requests.push(call);
  if(call.method==='POST'&&!call.attemptId){
    assert.equal(call.songId,songId);assert.deepEqual(JSON.parse(call.body),{baseRevisionId});assert.ok(call.key);
    if(prepareMode==='delayed'){await held.promise;return Response.json({status:'completed',plan:producedPlan});}
    if(prepareMode==='lost')throw new Error('Synthetic lost acknowledgement');
    return rejection();
  }
  assert.equal(call.songId,songId);
  if(call.action==='cancel'){
    if(cancelMode==='lost'){record={status:'cancelled',savedResponse:true};throw new Error('Synthetic lost cancellation acknowledgement');}
    record={status:'cancelled',savedResponse:true};return Response.json(record);
  }
  if(call.action==='recover'){
    if(recoverMode==='delayed'){await held.promise;return Response.json({status:'completed',plan:producedPlan});}
    if(recoverMode==='fixed')return Response.json({status:'completed',plan:producedPlan});
    if(recoverMode==='owner_blocked')return Response.json({error:{code:'production_owner_direction_required',message:'This retained candidate predates authenticated owner-input binding. It remains unaccepted; no inference was repeated.'}},{status:409});
    return rejection();
  }
  if(readFails)throw new Error('Synthetic status read unavailable');
  return Response.json(record);
};
const mount=async()=>{document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'));await wait(()=>button('Ask the producer')||button('Check progress'),'mount');await settle();};
const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
const reset=async()=>{await unmount();localStorage.clear();requests=[];record=retained();prepareMode='rejected';recoverMode='invalid';readFails=false;cancelMode='normal';held=deferred();await mount();};
const rejectInitial=async()=>{await click('Ask the producer');await wait(()=>document.body.textContent.includes('The suggestion could not be saved because it did not pass the Song checks.')&&!button('Check progress').disabled,'terminal rejection');};
const assertHeld=()=>{assert.ok(pending());assert.equal(preparations().length,1);assert.equal(button('Ask the producer'),undefined);assert.equal(button('Retry this request'),undefined);assert.match(document.body.textContent,/Saved callbacks: 0/);};

test('hydrated producer terminal-state and same-request recovery journeys',async t=>{
  try{
    await t.test('initial schema rejection is reconciled by GET and shows retained unaccepted response',async()=>{
      await reset();await rejectInitial();assertHeld();
      assert.match(document.body.textContent,/original response is kept for recovery/);
      assert.match(document.body.textContent,/unsupported properties: speculativeRole/);
      const support=[...document.querySelectorAll('details')].find(item=>item.querySelector('summary')?.textContent==='Support details · producer');
      assert.ok(support,'retained failure remains available in the production support disclosure');assert.equal(support.open,false,'support diagnostics stay collapsed by default');
      support.querySelector('summary').click();await settle();assert.equal(support.open,true);assert.ok(support.textContent.includes(failure.message));
      assert.match(document.body.textContent,/without asking the producer again/);
      assert.doesNotMatch(document.body.textContent,/original request is unresolved|result is not confirmed yet/);
      assert.equal(requests.length,2);assert.equal(requests[1].method,'GET');assert.equal(requests[1].attemptId,pending().attemptId);
      assert.equal(pending().key,preparations()[0].key);assert.equal(pending().baseRevisionId,baseRevisionId);
    });
    await t.test('reload checks the original saved identity and restores terminal truth without another POST',async()=>{
      await reset();await rejectInitial();const identity=pending();const posts=requests.filter(item=>item.method==='POST').length;
      await unmount();await mount();await wait(()=>document.body.textContent.includes('The suggestion could not be saved because it did not pass the Song checks.'),'reopen reconciliation');
      assertHeld();assert.deepEqual(pending(),identity);assert.equal(requests.filter(item=>item.method==='POST').length,posts);
      assert.equal(requests.at(-1).method,'GET');assert.equal(requests.at(-1).attemptId,identity.attemptId);
    });
    await t.test('lost prepare ACK reveals schema rejection and corrected validation recovers the same response',async()=>{
      await reset();prepareMode='lost';await rejectInitial();const identity=pending();assertHeld();
      recoverMode='fixed';await click('Recheck saved suggestion');await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'validated response saved');
      assert.equal(preparations().length,1);assert.equal(pending(),null);
      assert.equal(requests.filter(item=>item.method==='POST'&&item.action==='recover').length,1);
      assert.equal(requests.find(item=>item.action==='recover').attemptId,identity.attemptId);
      assert.match(document.body.textContent,/Production choices saved for review. No audio was rendered/);
    });
    await t.test('failed revalidation retains identity and terminal failure with no new planner dispatch',async()=>{
      await reset();await rejectInitial();const identity=pending();await click('Recheck saved suggestion');await wait(()=>!button('Check progress').disabled,'revalidation complete');
      assertHeld();assert.equal(pending().key,identity.key);assert.equal(pending().attemptId,identity.attemptId);assert.equal(pending().baseRevisionId,identity.baseRevisionId);assert.equal(requests.at(-1).method,'GET');assert.equal(requests.at(-1).attemptId,identity.attemptId);
      assert.match(document.body.textContent,/The suggestion could not be saved/);assert.match(document.body.textContent,/The saved suggestion could not be recovered/);
    });
    await t.test('permanent recovery rejection remains visible after unchanged GET and reload without another dispatch',async()=>{
      await reset();await rejectInitial();const identity=pending();recoverMode='owner_blocked';
      await click('Recheck saved suggestion');await wait(()=>!button('Check progress').disabled,'blocked recovery complete');
      assertHeld();assert.equal(pending().key,identity.key);assert.equal(pending().attemptId,identity.attemptId);
      assert.equal(requests.at(-1).method,'GET');assert.match(document.body.textContent,/The saved suggestion could not be recovered: This retained candidate predates authenticated owner-input binding/);
      assert.equal(button('Recheck saved suggestion').disabled,true);
      assert.doesNotMatch(document.body.textContent,/After the problem is fixed, recheck this saved suggestion/);
      await click('Check progress');assert.match(document.body.textContent,/predates authenticated owner-input binding/);
      await unmount();await mount();await wait(()=>document.body.textContent.includes('The suggestion could not be saved because it did not pass the Song checks.'),'blocked recovery reopened');
      assert.match(document.body.textContent,/predates authenticated owner-input binding/);assert.equal(button('Recheck saved suggestion').disabled,true);
      assert.equal(requests.filter(item=>item.action==='recover').length,1);assert.equal(preparations().length,1);
      assert.equal(pending().key,identity.key);assert.equal(pending().attemptId,identity.attemptId);
    });
    await t.test('provider failure outcomes remain distinct from unknown dispatch and absent candidates cannot be revalidated',async()=>{
      for(const [status,summary] of [['rejected','producer could not complete this request'],['incomplete','producer returned an incomplete suggestion'],['not_dispatched','stopped before reaching the producer']]){
        await reset();record={status,savedResponse:false,failure:{code:`synthetic_${status}`,message:'Synthetic provider failure.'},providerEvidenceRetained:status!=='not_dispatched'};
        await click('Ask the producer');await wait(()=>document.body.textContent.includes(summary),'terminal provider state');assertHeld();
        assert.ok(button('Recheck saved suggestion').disabled);
        assert.doesNotMatch(document.body.textContent,/original request is unresolved|result is not confirmed yet|original response is kept for recovery/);
        assert.match(document.body.textContent,status==='not_dispatched'?/No saved suggestion/:/retained as failure evidence/);
      }
      await reset();record={status:'outcome_unknown',savedResponse:false};prepareMode='lost';await click('Ask the producer');await wait(()=>document.body.textContent.includes('result is not confirmed yet'),'unknown provider outcome');assertHeld();
      assert.match(document.body.textContent,/producer may still be working/);assert.doesNotMatch(document.body.textContent,/The suggestion could not be saved|original response is kept for recovery/);
    });
    await t.test('unreadable outcome keeps the identity until a later read establishes rejection',async()=>{
      await reset();prepareMode='lost';readFails=true;await click('Ask the producer');await wait(()=>document.body.textContent.includes('Synthetic lost acknowledgement'),'lost transport');const identity=pending();assertHeld();
      assert.doesNotMatch(document.body.textContent,/The suggestion could not be saved|original response is kept for recovery/);
      readFails=false;await click('Check progress');await wait(()=>document.body.textContent.includes('The suggestion could not be saved'),'later read');assert.deepEqual(pending(),identity);assertHeld();
    });
    await t.test('cancellation invalidates a late recovery response and preserves normal cancellation semantics',async()=>{
      await reset();await rejectInitial();recoverMode='delayed';await click('Recheck saved suggestion');await click('Cancel request');await wait(()=>document.body.textContent.includes('Cancellation saved'),'cancellation');
      held.resolve();await settle();assert.equal(pending(),null);assert.equal(preparations().length,1);assert.match(document.body.textContent,/Saved callbacks: 0/);
    });
    await t.test('lost cancellation acknowledgement is reconciled with GET instead of another POST',async()=>{
      await reset();await rejectInitial();cancelMode='lost';await click('Cancel request');await wait(()=>document.body.textContent.includes('Cancellation saved'),'recovered cancellation');
      assert.equal(pending(),null);assert.equal(Boolean(document.querySelector('[role="alert"]')),false,document.querySelector('[role="alert"]')?.textContent);assert.equal(requests.filter(item=>item.action==='cancel').length,1);assert.equal(requests.at(-1).method,'GET');assert.equal(preparations().length,1);
    });
    await t.test('navigation during recovery cannot apply a late result to another Song',async()=>{
      await reset();await rejectInitial();const identity=pending();recoverMode='delayed';await click('Recheck saved suggestion');await click('Switch Song');
      assert.match(document.querySelector('[data-testid="current-song"]').textContent,new RegExp(otherSongId));held.resolve();await settle();assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(localStorage.getItem(`production-request:${otherSongId}`),null);
      await click('Switch Song');await wait(()=>document.body.textContent.includes('The suggestion could not be saved'),'return original Song');assert.deepEqual(pending(),identity);assertHeld();
    });
    await t.test('cancellation during initial transport ignores a late accepted plan',async()=>{
      await reset();prepareMode='delayed';await click('Ask the producer');await click('Stop this request');await wait(()=>document.body.textContent.includes('Cancellation saved'),'cancel in flight');held.resolve();await settle();
      assert.equal(pending(),null);assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(preparations().length,1);
    });
  }finally{await unmount();win.happyDOM.abort();}
});
