// Hydrated production components, simulated DOM and API. No Chromium, audible playback, real persistence or inference proof.
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { songId, otherSongId, assetId, baseRevisionId, originalSha256, syntheticSourceBytes, producedPlan } from './browser/producer-evidence-fixture/data.mjs';
const web = fileURLToPath(new URL('../', import.meta.url)), root = path.join(web, 'test/browser/producer-evidence-fixture');
const output = path.join(web, 'node_modules/.cache/producer-evidence-dom'); await mkdir(output, {recursive:true});
await build({configFile:false,envFile:false,root,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win = new Window({url:'http://localhost/'});
for (const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','File','Blob','localStorage','getComputedStyle']) {
  const value = key === 'window' ? win : key === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[key]; Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
}
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
let holdDigest = null, objectCounter = 0; const blobs = new Map(), downloads = [];
Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>webcrypto.randomUUID(),subtle:{digest:async(...args)=>{if(holdDigest)await holdDigest.promise;return webcrypto.subtle.digest(...args);}}}});
URL.createObjectURL=blob=>{const id=`blob:fixture-${++objectCounter}`;blobs.set(id,blob);return id;};URL.revokeObjectURL=id=>blobs.delete(id);
win.HTMLAnchorElement.prototype.click=function(){if(this.download)downloads.push({name:this.download,blob:blobs.get(this.href)});};
const originalSetTimeout = globalThis.setTimeout; globalThis.setTimeout=(fn,ms,...args)=>{const timer=originalSetTimeout(fn,ms,...args);if(ms===10000)timer.unref?.();return timer;};
const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.js')));
let component, mode='complete', record=null, requests=[], delayed=null, assetMode='correct';const cases=[];
const wait=async(fn,label)=>{const end=Date.now()+5000;while(!fn()){if(Date.now()>end)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await new Promise(resolve=>setTimeout(resolve,5));}};
const button=name=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===name);
const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await new Promise(resolve=>setTimeout(resolve,0));};
const prepared=()=>requests.filter(item=>item.method==='POST'&&item.url.endsWith('/production-decisions'));
function deferred(){let resolve;const promise=new Promise(yes=>{resolve=yes;});return{promise,resolve};}
globalThis.fetch=async(url,init={})=>{
  if((!init.method||init.method==='GET')&&/^\/control\/v1\/songs\/[^/]+\/arrangement\/render-jobs$/.test(String(url)))return Response.json({jobs:[],cursor:null,partial:false});
  if(String(url).endsWith('/production-decisions/history'))return Response.json({attempts:[],cursor:null,partial:false,activeAttemptId:null});
  const method=init.method||'GET';requests.push({url:String(url),method,key:init.headers?.['Idempotency-Key'],body:init.body});
  if(String(url)===`/control/v1/assets/${assetId}/content`){const bytes=syntheticSourceBytes();if(assetMode==='corrupt')bytes[60]=1;if(assetMode==='delayed')await delayed.promise;return new Response(bytes,{headers:{'content-type':'audio/wav'}});}
  const match=String(url).match(/^\/control\/v1\/songs\/([^/]+)\/production-decisions(?:\/([^/]+))?(?:\/(cancel|recover))?$/);assert.ok(match,`Unmocked route ${url}`);
  if(method==='POST'&&!match[2]){
    const body=JSON.parse(init.body);assert.equal(body.baseRevisionId,baseRevisionId);assert.equal(match[1],songId);assert.ok(init.headers['Idempotency-Key']);
    if(mode==='paused')return Response.json({error:{code:'provider_dispatch_disabled',message:'Composer inference is disabled.'}},{status:503});
    if(mode==='lost-before-save')throw new Error('Lost before known admission');
    record={key:init.headers['Idempotency-Key'],status:'response_saved'};
    if(mode==='delayed')await delayed.promise;
    if(mode==='lost')throw new Error('Simulated lost response after retained request');
    return Response.json(mode==='complete'||mode==='delayed'?{status:'completed',plan:producedPlan}:{status:'response_saved'});
  }
  if(!record)return Response.json({error:{code:'not_found',message:'No saved attempt'}},{status:404});
  if(match[3]==='cancel'){
    if(mode==='cancel-unavailable')return Response.json({status:'completed',cancellationUnavailable:true});
    record.status='cancelled';return Response.json({status:'cancelled'});
  }
  if(match[3]==='recover')return Response.json(record.status==='cancelled'?{status:'cancelled'}:{status:'completed',plan:producedPlan});
  return Response.json({status:record.status});
};
const mount=async(props={})=>{document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),props);await wait(()=>button('Ask the producer')||button('Check progress')||button('Ask for a new suggestion'),'mount');await new Promise(resolve=>setTimeout(resolve,0));};
const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
const reset=async(next='complete')=>{await unmount();localStorage.clear();requests=[];record=null;mode=next;assetMode='correct';downloads.length=0;holdDigest=null;delayed=deferred();await mount();};
const snapshots=[];
const captureDom=async name=>{const file=`${name}.html`,css=await readFile(path.join(output,'web.css'),'utf8');await writeFile(path.join(output,file),`<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Hydrated component DOM snapshot, not a browser screenshot</title><style>${css}</style></head><body>${document.body.innerHTML}</body></html>`);snapshots.push(file);};
let status='failed',failure=null;
try {
  await reset();
  const text=document.body.textContent;
  const producer=document.querySelector('section[aria-label="Your producer"]');
  assert.ok(producer);assert.equal(button('Ask the producer').disabled,false);
  assert.match(producer.textContent,/saved brief and references/);
  assert.match(producer.textContent,/Review the suggestion here before applying edits or making audio/);
  assert.doesNotMatch(producer.textContent,/Prepare production choices|preflight|Commit/);
  assert.equal(button('Apply these edits'),undefined);assert.equal(button('Make audio'),undefined);assert.equal(prepared().length,0);
  cases.push('Producer action uses ordinary language and truthfully offers a reviewable suggestion without applying edits or claiming audio');
  assert.match(text,/Offline fixture, not live musical qualification/);assert.match(text,/frames 1600–14400 at 16000 Hz/);assert.match(text,/Confidence unknown/);assert.match(text,/possible roles: unknown · pitch unknown/);assert.match(text,/not interpreted/);assert.match(text,/Correct the guidance below/);assert.match(text,new RegExp(originalSha256));
  assert.equal(document.querySelector('audio[aria-label="Selected original source window"]').getAttribute('src'),`/control/v1/assets/${assetId}/content#t=0.1,0.9`);
  await captureDom('source-guidance');
  cases.push('Actual ReferenceFindings renders exact asset/range/hash, unknown pitch/roles, estimated timing, incomplete coverage and owner-correction guidance');
  await click('Download verified original WAV');await wait(()=>downloads.length===1,'verified source download');
  assert.equal(downloads[0].name,`original-${assetId}.wav`);assert.equal(createHash('sha256').update(Buffer.from(await downloads[0].blob.arrayBuffer())).digest('hex'),originalSha256);
  assetMode='corrupt';await click('Download verified original WAV');await wait(()=>document.querySelector('[role="alert"]'),'corrupt source refusal');assert.equal(downloads.length,1);assert.match(document.body.textContent,/SHA-256 does not match/);
  cases.push('Original WAV downloads only after byte-count/SHA verification; corrupt source bytes cannot trigger another download');
  await reset();const prepare=button('Ask the producer');prepare.click();prepare.click();await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'saved result');assert.equal(prepared().length,1);
  assert.match(document.body.textContent,/Direct waveform groove transformation is unavailable/);assert.match(document.body.textContent,/No audio was rendered/);assert.match(document.body.textContent,/Uncertain: pitch contour/);assert.equal(localStorage.getItem(`production-request:${songId}`),null);
  await captureDom('capability-gap');
  cases.push('Repeated prepare click invokes one request bound to the current revision; returned capability gap and uncertainty render without generation claims');
  await reset('lost');await click('Ask the producer');await wait(()=>document.body.textContent.includes('Recover it without repeating'),'retained response after lost acknowledgement');const saved=JSON.parse(localStorage.getItem(`production-request:${songId}`));assert.ok(saved.key&&saved.attemptId);assert.equal(saved.baseRevisionId,baseRevisionId);assert.equal(prepared().length,1);
  await click('Close workspace');await click('Reopen workspace');await wait(()=>button('Check progress'),'reopened request');await click('Check progress');assert.match(document.body.textContent,/Recover it without repeating/);
  await click('Open saved suggestion');await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'recovered');assert.equal(prepared().length,1);assert.ok(requests.some(item=>item.url.endsWith(`/${saved.attemptId}/recover`)));
  cases.push('Lost response survives component close/reopen with the original identity; read/recover do not repeat prepare');
  await reset('delayed');await click('Ask the producer');await wait(()=>prepared().length===1,'delayed request');await click('Stop this request');await wait(()=>document.body.textContent.includes('Cancellation saved'),'cancelled');delayed.resolve();await new Promise(resolve=>setTimeout(resolve,30));assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(localStorage.getItem(`production-request:${songId}`),null);
  cases.push('Cancellation invalidates a late completed response, clears only its saved request and never applies the late plan');
  await reset('cancel-unavailable');await click('Ask the producer');await wait(()=>button('Stop this request')&&!button('Check progress').disabled,'saved request');await click('Stop this request');assert.match(document.body.textContent,/already being saved/);assert.ok(localStorage.getItem(`production-request:${songId}`));assert.ok(!document.body.textContent.includes('Cancellation saved'));
  cases.push('Cancellation refusal stays pending and explains normal Song Undo instead of claiming the request stopped');
  await reset('delayed');await click('Ask the producer');await wait(()=>prepared().length===1,'delayed navigation');const pending=JSON.parse(localStorage.getItem(`production-request:${songId}`));await click('Switch Song');assert.match(document.querySelector('[data-testid="current-song"]').textContent,new RegExp(otherSongId));delayed.resolve();await new Promise(resolve=>setTimeout(resolve,30));assert.match(document.body.textContent,/Saved callbacks: 0/);assert.equal(localStorage.getItem(`production-request:${otherSongId}`),null);
  await click('Switch Song');await wait(()=>button('Check progress'),'return original Song');assert.equal(JSON.parse(localStorage.getItem(`production-request:${songId}`)).attemptId,pending.attemptId);assert.equal(prepared().length,1);
  cases.push('Navigation during transport prevents cross-Song application and restores the original pending request when returning');
  await reset();holdDigest=deferred();button('Ask the producer').click();await click('Switch Song');holdDigest.resolve();holdDigest=null;await new Promise(resolve=>setTimeout(resolve,30));assert.equal(prepared().length,0);assert.equal(localStorage.getItem(`production-request:${songId}`),null);assert.equal(localStorage.getItem(`production-request:${otherSongId}`),null);
  cases.push('Navigation during asynchronous request hashing prevents dispatch and prevents mixing the next Song revision into the abandoned request');
  await reset();assetMode='delayed';await click('Download verified original WAV');await click('Switch Song');delayed.resolve();await new Promise(resolve=>setTimeout(resolve,30));assert.equal(downloads.length,0);
  cases.push('Source download completing after leaving its reference cannot trigger a stale download');
  await reset('paused');await click('Ask the producer');await wait(()=>button('Ask the producer')&&!button('Ask the producer').disabled,'authoritative pre-admission rejection');assert.equal(localStorage.getItem(`production-request:${songId}`),null);assert.match(document.body.textContent,/No production request was admitted/);
  cases.push('Authoritative paused-composer rejection clears only the unadmitted pending request and does not trap recovery controls');
  await reset('lost-before-save');await click('Ask the producer');await wait(()=>document.querySelector('[role="alert"]'),'unadmitted unknown transport');const requestBefore=prepared()[0];await click('Check progress');await wait(()=>button('Retry this request'),'explicit same-key retry');mode='complete';await click('Retry this request');await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'same key recovered');assert.equal(prepared()[1].key,requestBefore.key);assert.equal(prepared()[1].body,requestBefore.body);
  cases.push('Verified absent attempt after uncertain transport permits only explicit byte-identical same-key retry');
  await reset('lost');await unmount();await mount({uppercaseSong:true});await click('Ask the producer');await wait(()=>document.body.textContent.includes('Recover it without repeating'),'uppercase retained response');const upper=JSON.parse(localStorage.getItem(`production-request:${songId}`));const digest=createHash('sha256').update(`production-decision:${songId}:${upper.key}`).digest();digest[6]=(digest[6]&15)|80;digest[8]=(digest[8]&63)|128;const hex=digest.subarray(0,16).toString('hex'),expected=`${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;assert.equal(upper.attemptId,expected);assert.equal(localStorage.getItem(`production-request:${songId.toUpperCase()}`),null);await click('Open saved suggestion');await wait(()=>document.body.textContent.includes('Saved callbacks: 1'),'uppercase recovery');
  cases.push('SQL-style uppercase Song UUID derives the same server attempt identity and canonical local recovery key');
  await reset();await unmount();await mount({inferenceEnabled:false});assert.ok(button('Ask the producer').disabled);assert.equal(prepared().length,0);
  cases.push('Paused composer disables new inference without hiding saved-request recovery');
  await reset();await unmount();const mixedPlan=structuredClone(producedPlan);mixedPlan.currentRevision.document.production.operations=[{id:'source',kind:'arrange_existing_assets',expectedAudibleChange:'Reposition the retained source.',requiredCapabilities:['original_clip_arrangement'],unresolvedAssumptions:[],parameters:{operations:[{type:'move_clip'}]}},{id:'score',kind:'generate_from_score',expectedAudibleChange:'Propose a new score performance.',requiredCapabilities:['score_guidance'],unresolvedAssumptions:[],parameters:{}}];await mount({startingPlan:mixedPlan});
  assert.match(document.body.textContent,/Review a complete edit draft/);assert.match(document.body.textContent,/Every required change must pass before Keep updates your Song/);assert.ok(button('Prepare edit draft'));assert.equal(button('Keep this edit draft'),undefined);assert.equal(button('Apply these edits'),undefined);assert.equal(button('Make audio'),undefined);assert.match(document.body.textContent,/Suggested tool: waveform transformation/);assert.match(document.body.textContent,/producer’s interpretation/);assert.ok(!document.body.textContent.includes('Required:'));assert.equal(prepared().length,0);
  cases.push('Mixed proposals expose whole-draft preparation with no immediate Keep/render; historical quote-to-capability mappings are labelled producer interpretations');
  status='passed';console.log(`PASS ${cases.length} producer evidence simulated-DOM scenarios`);
} catch(error){failure=String(error);throw error;} finally {
  await unmount();await writeFile(path.join(output,'verification.json'),JSON.stringify({scope:'Hydrated actual Svelte components with happy-dom; mocked API; synthetic silence; NOT real browser, audible playback, live persistence or inference',status,failure,cases,snapshots,requests},null,2));win.happyDOM.abort();
}
