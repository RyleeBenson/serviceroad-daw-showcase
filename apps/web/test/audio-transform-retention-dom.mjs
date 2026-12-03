// Actual hydrated component; simulated DOM and API. No live provider/audio acceptance.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/browser/audio-transform-fixture'),output=path.join(web,'node_modules/.cache/audio-transform-retention-dom');await mkdir(output,{recursive:true});
await build({configFile:false,envFile:false,root,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','File','Blob','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key]});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
const {attach,detach}=await import(pathToFileURL(path.join(output,'fixture.js')));
const songId='22222222-2222-4222-8222-222222222222',id='66666666-6666-4666-8666-666666666666',assetId='77777777-7777-4777-8777-777777777777';
const request={schemaVersion:1,baseRevisionId:'44444444-4444-4444-8444-444444444444',sources:[{assetId:'33333333-3333-4333-8333-333333333333'}]};
let component,job,posts=[];const cases=[];
const wait=async(fn)=>{const end=Date.now()+4000;while(!fn()){if(Date.now()>end)throw Error(document.body.textContent);await new Promise(r=>setTimeout(r,5));}};
const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
globalThis.fetch=async(url,init={})=>{if(init.method==='POST'){posts.push(String(url));assert.ok(String(url).endsWith('/reconcile'));job={...job,status:'succeeded',outputs:[{assetId}]};return Response.json({job});}if(String(url).endsWith('/audio-transform-capability'))return Response.json({available:true});if(String(url).endsWith('/audio-transforms'))return Response.json({jobs:[job]});return Response.json({job});};
async function reset(value){if(component)await detach(component);document.body.innerHTML='';localStorage.clear();posts=[];job={id,songId,status:'recovery_required',request,...value};localStorage.setItem(`audio-transform:${songId}`,JSON.stringify({songId,id,key:'retained-fixture-key',request}));component=attach(document.body);await wait(()=>button('Check saved transform')&&!document.body.textContent.includes('Checking local audio processing'));}
try{
 await reset({partialEvidence:{outputs:[{assetId}],registration:'not_started'}});assert.match(document.body.textContent,/complete transform is not verified/);assert.equal(button('Recover saved transformed Take'),undefined);assert.equal(button('Prepare another transform'),undefined);assert.ok(document.querySelector(`audio[src="/control/v1/assets/${assetId}/content"]`));cases.push('Partial saved group exposes retained audio but cannot claim complete recovery or replace pending job');
 await reset({partialEvidence:{outputs:[],savingAsset:{id:assetId,sha256:'a'.repeat(64),state:'insert_outcome_unconfirmed_bytes_retained'},registration:'not_started'}});assert.match(document.body.textContent,/insert_outcome_unconfirmed_bytes_retained/);assert.equal(document.querySelector('audio'),null);assert.equal(button('Recover saved transformed Take'),undefined);cases.push('Unconfirmed asset identity remains visible without presenting an unverified playable asset');
 await reset({retained:{},partialEvidence:{outputs:[{assetId}],registration:'outcome_unknown'}});assert.match(document.body.textContent,/Take registration may have committed/);assert.ok(button('Recover saved transformed Take'));button('Recover saved transformed Take').click();await wait(()=>document.body.textContent.includes('Saved Takes: 1'));assert.equal(posts.length,1);assert.ok(posts[0].endsWith('/reconcile'));assert.doesNotMatch(document.body.textContent,/Take registration may have committed/);cases.push('Unknown registration recovers saved result once without re-render dispatch and clears uncertainty after success');
 console.log(`PASS ${cases.length} transform retention simulated-DOM scenarios`);await writeFile(path.join(output,'verification.json'),JSON.stringify({scope:'Actual Svelte; simulated DOM/API only',cases},null,2));
}finally{if(component)await detach(component);win.happyDOM.abort();}
