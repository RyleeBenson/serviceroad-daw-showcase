// Actual Svelte client components and API/writer; simulated DOM and SQL transport.
// This is not Chromium/browser, live SQL/Blob or musical evidence.
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {productionFixture} from '../../../services/control-plane/test/fixtures/production-fixture.mjs';
import {createSongPlanTransactionTransport} from '../../../services/control-plane/test/fixtures/song-plan-transaction-transport.mjs';
import {dispatchSongProtectionRoute} from '../../../services/control-plane/src/song-protection-api.mjs';
import {appendSongPlanRevision,getSongPlanPublication} from '../../../services/control-plane/src/song-plan-repository.mjs';
import {createSongProtection} from '../../../services/control-plane/src/song-protections.mjs';
const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/browser/song-protections-fixture'),output=path.join(web,'node_modules/.cache/song-protections-dom'),evidence=process.env.SERVICE_ROAD_DOM_OUTPUT||output;await mkdir(output,{recursive:true});await mkdir(evidence,{recursive:true});
await build({configFile:false,envFile:false,root,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.js'},minify:false}});
const win=new Window({url:'http://localhost/'});
for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLOptionElement','Event','CustomEvent','MouseEvent','MutationObserver','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
// happy-dom does not implement :checked for <option>. Supply only that DOM
// selector behavior; the component's actual select binding/event handler runs.
const selectQuery=win.HTMLSelectElement.prototype.querySelector;
win.HTMLSelectElement.prototype.querySelector=function(selector){return selector===':checked'?[...this.options].find(option=>option.selected)??null:selectQuery.call(this,selector);};
const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.js')));
let component,source,transport,mode='normal',delayed,held=false;const requests=[],cases=[];
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const wait=async(fn,label)=>{const end=Date.now()+5000;while(!fn()){if(Date.now()>end)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await new Promise(resolve=>setTimeout(resolve,5));}};
const button=name=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===name),click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await new Promise(done=>setTimeout(done,0));};
const callbacks=()=>document.querySelector('[data-testid="saved-count"]')?.textContent;
const posts=()=>requests.filter(item=>item.method==='POST');
const select=(element,value)=>{for(const option of element.options){option.selected=String(option.__value??option.value)===value;option.toggleAttribute('selected',option.selected);}element.dispatchEvent(new Event('change',{bubbles:true}));};
globalThis.fetch=async(url,init={})=>{
 const method=init.method||'GET',body=init.body?JSON.parse(init.body):undefined;requests.push({url:String(url),method,body});
 assert(String(url).startsWith('/control/v1/songs/'),'No external fetch is allowed.');
 try{
  const deps=transport.dependencies;
  if(method==='GET'&&String(url).endsWith('/protections')&&mode==='read-failure'){mode='normal';return Response.json({error:{message:'Injected protection read failure'}},{status:503});}
  if(method==='GET'&&String(url).endsWith('/plan')){const plan=transport.readPlan();if(mode==='delayed-read'){held=true;await delayed.promise;}return Response.json({plan});}
  const result=await dispatchSongProtectionRoute({method,pathname:String(url).replace(/^\/control/,''),body},{song:async id=>id===source.songId?{id}:null,plan:async()=>transport.readPlan(),publication:input=>getSongPlanPublication(input,deps),append:(input,options)=>appendSongPlanRevision(input,{...deps,...options})});
  if(!result)return Response.json({error:{message:'Unexpected fixture route'}},{status:404});
  if(method==='POST'&&mode==='lost'){mode='normal';return new Response('{"applied":',{status:201,headers:{'content-type':'application/json'}});}
  if(method==='POST'&&mode==='delayed'){held=true;await delayed.promise;}
  if(method==='POST'&&mode==='bad-receipt'){mode='normal';result.body.plan.publication.candidateManifestHash='a'.repeat(64);}
  return Response.json(result.body,{status:result.status});
 }catch(error){return Response.json({error:{message:error.message,code:error.code}},{status:error.status||500});}
};
async function unmount(){if(component)await detachFixture(component);component=null;document.body.innerHTML='';}
async function mount({allowReadError=false}={}){document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),{initialPlan:transport.readPlan()});await wait(()=>button('Save protection')&&!button('Save protection').disabled||allowReadError&&button('Reload current Song'),'protection mount');}
async function reset(next='normal'){delayed?.resolve();await unmount();source=productionFixture().source;transport=createSongPlanTransactionTransport(source);mode=next;held=false;delayed=deferred();await mount({allowReadError:next==='read-failure'});}
let status='failed',failure=null;
try{
 await reset();const before=posts().length;button('Save protection').click();button('Save protection').click();await wait(()=>callbacks()==='Saved callbacks: 1','symbolic save');await wait(()=>button('Unlock separately')&&!button('Unlock separately').disabled,'saved entry');assert.equal(posts().length,before+1);
 const entry=transport.readPlan().currentRevision.document.protections.entries[0];assert.deepEqual(entry,createSongProtection(source.document,{id:entry.id,class:'symbolic',scope:entry.scope}));assert.equal(transport.pool.state.revisions.length,2);cases.push('Double-click saves one exact server-computed symbolic baseline through the real publication writer.');
 await click('Unlock separately');await wait(()=>callbacks()==='Saved callbacks: 2','unlock');assert.equal(transport.pool.state.revisions.length,3);assert.deepEqual(transport.readPlan().currentRevision.document.composition,source.document.composition);cases.push('Unlock is its own saved revision and leaves music unchanged.');
 await wait(()=>button('Save protection')&&!button('Save protection').disabled,'unlocked current root');
 const promise=document.querySelector('[aria-label="Protection promise"]');select(promise,'effective_timing');await wait(()=>document.querySelector('[aria-label="Protection sample rate"]'),'timing rate');const rate=document.querySelector('[aria-label="Protection sample rate"]');select(rate,'44100');await click('Save protection');await wait(()=>callbacks()==='Saved callbacks: 3','timing save');assert.equal(transport.readPlan().currentRevision.document.protections.entries[0].sampleRateHz,44100);
 await unmount();await mount();assert(document.body.textContent.includes('Effective timing'));assert(document.body.textContent.includes('Dry recording: unavailable.'));assert(document.body.textContent.includes('Processed track: unavailable.'));assert.equal(transport.pool.state.revisions.length,4);await writeFile(path.join(evidence,'protection-controls-dom.html'),document.documentElement.outerHTML);cases.push('Saved effective timing reopens at its explicit sample rate; unavailable dry/processed/final promises remain stated honestly.');
 for(const scenario of ['lost','bad-receipt']){
  await reset(scenario);await click('Save protection');await wait(()=>button('Recover protection save'),'same-edit recovery');const request=posts().at(-1).body;assert.equal(callbacks(),'Saved callbacks: 0');assert.equal(transport.pool.state.revisions.length,2);await click('Recover protection save');await wait(()=>callbacks()==='Saved callbacks: 1','recovered save');assert.deepEqual(posts().at(-1).body,request);assert.equal(transport.pool.state.revisions.length,2);
 }
 cases.push('Lost acknowledgment and mismatched receipt retain the same recoverable identity; exact recovery appends no duplicate.');
 await reset('lost');await click('Save protection');await wait(()=>button('Recover protection save'),'historical recovery');const savedProtection=transport.readPlan().currentRevision;const savedEntry=savedProtection.document.protections.entries[0];const unlocked=await dispatchSongProtectionRoute({method:'POST',pathname:`/v1/songs/${source.songId}/protections/edit`,body:{baseRevisionId:savedProtection.id,editId:webcrypto.randomUUID(),command:{action:'remove',id:savedEntry.id}}},{song:async()=>({id:source.songId}),plan:async()=>transport.readPlan(),publication:input=>getSongPlanPublication(input,transport.dependencies),append:(input,options)=>appendSongPlanRevision(input,{...transport.dependencies,...options})});assert.equal(unlocked.status,201);const unlockedId=transport.readPlan().currentRevision.id;await click('Recover protection save');await wait(()=>callbacks()==='Saved callbacks: 1','historical add recovery');assert.equal(document.querySelector('[data-testid="revision"]').textContent,unlockedId);assert(document.body.textContent.includes('saved protections may differ'));assert(!document.body.textContent.includes('Future conflicting edits will be blocked'));assert.equal(transport.readPlan().currentRevision.document.protections.entries.length,0);assert.equal(transport.pool.state.revisions.length,3);
 cases.push('Historical lost-ACK recovery adopts the newer explicitly unlocked root and does not claim the old protection is still active.');
 await reset('read-failure');assert.equal(button('Save protection').disabled,true);const recoveryReads=requests.length;await click('Reload current Song');await wait(()=>button('Save protection')&&!button('Save protection').disabled,'same-root snapshot recovery');assert(requests.slice(recoveryReads).some(request=>request.url.endsWith('/plan')));assert(requests.slice(recoveryReads).some(request=>request.url.endsWith('/protections')));assert.equal(transport.pool.state.revisions.length,1);
 cases.push('A transient protection GET failure recovers by reloading the same Plan revision and explicitly rereading its protection snapshot.');
 await reset();const beforeStale=transport.readPlan().currentRevision,edited=structuredClone(beforeStale.document);edited.notes='Concurrent saved arrangement direction';await appendSongPlanRevision({songId:source.songId,baseRevisionId:beforeStale.id,document:edited,origin:'user_edit'},transport.dependencies);const newer=transport.readPlan().currentRevision;
 await click('Save protection');await wait(()=>document.querySelector('[role="alert"]')?.textContent.includes('Song changed'),'stale save refusal');const stalePosts=posts().length;await click('Reload current Song');await wait(()=>document.querySelector('[data-testid="revision"]').textContent===newer.id,'current Song readback');assert.equal(posts().length,stalePosts);assert.equal(transport.pool.state.revisions.length,2);await click('Save protection');await wait(()=>callbacks()==='Saved callbacks: 2','new-root protection');assert.equal(transport.readPlan().currentRevision.document.notes,'Concurrent saved arrangement direction');assert.equal(posts().at(-1).body.baseRevisionId,newer.id);
 cases.push('Stale-save recovery fetches the current Plan with GET, preserves concurrent ordinary edits, and only a deliberate new save uses its new base.');
 await reset();const older=transport.readPlan().currentRevision,concurrent=structuredClone(older.document);concurrent.notes='Concurrent revision';await appendSongPlanRevision({songId:source.songId,baseRevisionId:older.id,document:concurrent,origin:'user_edit'},transport.dependencies);await click('Save protection');await wait(()=>button('Reload current Song'),'stale read prompt');mode='delayed-read';await click('Reload current Song');await wait(()=>held,'held Plan GET');await click('Advance local Song');delayed.resolve();await new Promise(done=>setTimeout(done,35));assert.equal(callbacks(),'Saved callbacks: 0');assert.equal(document.querySelector('[data-testid="revision"]').textContent,'99999999-9999-4999-8999-999999999999');
 cases.push('Late current-Plan reload cannot overwrite a newer locally adopted revision.');
 for(const action of ['Advance local Song','Switch Song','Close protection panel','leave-and-return']){
  await reset('delayed');await click('Save protection');await wait(()=>held,'held commit');if(action==='leave-and-return'){await click('Switch Song');await click('Switch Song');}else await click(action);delayed.resolve();await new Promise(done=>setTimeout(done,35));assert.equal(callbacks(),'Saved callbacks: 0');assert.equal(transport.pool.state.revisions.length,2);assert.equal(document.querySelector('[data-testid="working"]').textContent,'Working: false');
 }
 cases.push('Late completion cannot adopt after changed local revision, Song switch, leaving and returning, or close; parent busy state is released.');
 status='passed';console.log(`PASS ${cases.length} Svelte DOM protection scenarios. Simulated DOM and SQL; no Chromium, live storage, provider or musical qualification.`);
}catch(error){failure=String(error);throw error;}finally{
 delayed?.resolve();await writeFile(path.join(evidence,'song-protections-dom-verification.json'),JSON.stringify({status,failure,scope:'Actual Svelte client/protection API/revision writer with happy-dom and strict synthetic SQL',chromiumExecuted:false,liveStorageQualified:false,providerInvoked:false,musicalQualification:false,cases,requests},null,2));await unmount();await win.happyDOM.close();
}
