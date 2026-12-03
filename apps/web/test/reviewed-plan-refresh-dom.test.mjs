// Actual ReviewedPlan Svelte component and API client with simulated DOM/API.
// This is not Chromium, live persistence, inference, or musical qualification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';

const songId='11111111-1111-4111-8111-111111111111';
const r1='11111111-2222-4333-8444-555555555555';
const r2='22222222-2222-4222-8222-222222222222';
const r3='33333333-3333-4333-8333-333333333333';
const plan=id=>({songId,currentRevision:{id,revisionNumber:id===r1?1:id===r2?2:3,document:{schemaVersion:2,notes:'Saved root'}}});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

await test('ReviewedPlan keeps refresh reads bound to their captured Song root',async t=>{
  const web=fileURLToPath(new URL('../',import.meta.url));
  const root=path.join(web,'test/browser/reviewed-plan-refresh-fixture');
  const output=await mkdtemp(path.join(tmpdir(),'reviewed-plan-refresh-dom-'));
  await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
  const win=new Window({url:'http://localhost/'});
  for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLTextAreaElement','Event','CustomEvent','MouseEvent','MutationObserver','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
  globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
  Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
  const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.mjs')));
  let component,remote=plan(r1),held=null,holdNext=false,readFailure=false,conflictNext=false;
  const requests=[];
  const wait=async(predicate,label)=>{const end=Date.now()+5000;while(!predicate()){if(Date.now()>end)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await new Promise(done=>setTimeout(done,5));}};
  const button=name=>[...document.querySelectorAll('button')].find(value=>value.textContent.trim()===name);
  const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await new Promise(done=>setTimeout(done,0));};
  const value=id=>document.querySelector(`[data-testid="${id}"]`)?.textContent;
  const marker=id=>`Fresh references for ${id}`;
  const settled=async id=>wait(()=>document.body.textContent.includes(marker(id)),`review of ${id}`);
  globalThis.fetch=async(url,init={})=>{
    const method=init.method||'GET',route=String(url);requests.push({method,url:route});
    assert.match(route,/^\/control\/v1\/songs\/[a-f0-9-]+\//,'No external fetch is allowed.');
    if(method==='POST'&&route.endsWith('/musical-plan')&&conflictNext){conflictNext=false;remote=plan(r2);return Response.json({error:{code:'stale_revision',message:'The Song changed before planning.'}},{status:409});}
    assert.equal(method,'GET',`Unexpected mutation ${route}`);
    if(route.endsWith('/references'))return Response.json({references:[{id:'reference',kind:'notes',intendedRole:'Refresh marker',reviewState:'confirmed',text:marker(remote.currentRevision.id),observations:''}]});
    if(route.endsWith('/plan-review'))return Response.json({baseRevisionId:remote.currentRevision.id,review:null});
    if(route.endsWith('/composition-runs'))return Response.json({runs:[]});
    if(route.endsWith('/coproducer/history'))return Response.json({proposals:[],messages:[]});
    if(route.endsWith('/plan')){
      const snapshot=structuredClone(remote);
      if(holdNext){holdNext=false;held=deferred();await held.promise;if(readFailure)throw new Error('Obsolete current-plan read failed.');}
      return Response.json({plan:snapshot});
    }
    throw new Error(`Unmocked route ${route}`);
  };
  const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
  const reset=async(props={})=>{held?.resolve();await unmount();remote=plan(r1);held=null;holdNext=false;readFailure=false;conflictNext=false;requests.length=0;document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),{initialPlan:plan(r1),...props});await settled(r1);};
  const beginHeldRead=async()=>{remote=plan(r2);holdNext=true;await click('Check progress');await wait(()=>held,'held stale current-plan GET');};
  try{
    await t.test('normal refresh renders current references without adopting or rereading the Plan',async()=>{
      await reset();await click('Check progress');await settled(r1);assert.equal(value('revision'),r1);assert.equal(value('saved-count'),'0');assert.equal(requests.filter(item=>item.url.endsWith('/plan')).length,0);
    });
    await t.test('unchanged local root still adopts a current Plan after a review mismatch',async()=>{
      await reset();remote=plan(r2);await click('Check progress');await settled(r2);assert.equal(value('revision'),r2);assert.equal(value('saved-count'),'1');
    });
    await t.test('delayed R2 read cannot roll back locally adopted R3 and queued refresh reaches R3',async()=>{
      await reset();await beginHeldRead();remote=plan(r3);await click('Adopt newer root');held.resolve();await settled(r3);assert.equal(value('revision'),r3);assert.equal(value('notes'),'Newer local root');assert.equal(value('saved-count'),'0');
    });
    await t.test('replacement root with the same revision invalidates the delayed read',async()=>{
      await reset();await beginHeldRead();remote=plan(r1);await click('Replace same revision');held.resolve();await wait(()=>requests.filter(item=>item.url.endsWith('/plan-review')).length>=3,'replacement-root queued refresh');await new Promise(done=>setTimeout(done,10));assert.equal(value('revision'),r1);assert.equal(value('notes'),'Replacement root with same revision');assert.equal(value('saved-count'),'0');
    });
    await t.test('root epoch prevents R1 to R3 to the same original R1 object from accepting an older read',async()=>{
      await reset();await beginHeldRead();remote=plan(r1);await click('Adopt newer root');await click('Restore original root');held.resolve();await wait(()=>requests.filter(item=>item.url.endsWith('/plan-review')).length>=3,'restored-root refresh');await new Promise(done=>setTimeout(done,10));assert.equal(value('revision'),r1);assert.equal(value('saved-count'),'0');
    });
    await t.test('same-instance Song A to B to A navigation invalidates the delayed read',async()=>{
      await reset();await beginHeldRead();remote=plan(r1);await click('Switch Song');assert.notEqual(value('song'),songId);await click('Switch Song');assert.equal(value('song'),songId);held.resolve();await wait(()=>requests.filter(item=>item.url.endsWith('/plan-review')).length>=3,'returned-Song refresh');await new Promise(done=>setTimeout(done,10));assert.equal(value('revision'),r1);assert.equal(value('saved-count'),'0');
    });
    await t.test('closing and reopening the same Song drops the old component read',async()=>{
      await reset();await beginHeldRead();remote=plan(r1);await click('Close reviewed plan');await click('Reopen reviewed plan');await settled(r1);held.resolve();await new Promise(done=>setTimeout(done,20));assert.equal(value('revision'),r1);assert.equal(value('saved-count'),'0');
    });
    await t.test('production keyed Song A to B navigation starts B refresh while the old read remains pending',async()=>{
      const workspace=await readFile(path.join(web,'src/lib/workspace/SongWorkspace.svelte'),'utf8');
      assert.match(workspace,/\{#key openedSong\.id\}\s*<ReviewedPlan[\s\S]*?\{\/key\}/,'Production Song navigation must recreate ReviewedPlan.');
      await reset({keyBySong:true});await beginHeldRead();remote={...plan(r3),songId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};await click('Navigate to next Song');await settled(r3);
      assert.equal(value('song'),remote.songId);assert.equal(value('revision'),r3);assert.ok(requests.some(item=>item.url===`/control/v1/songs/${remote.songId}/plan-review`));
      held.resolve();await new Promise(done=>setTimeout(done,20));assert.equal(value('revision'),r3);assert.equal(value('notes'),'Next Song root');assert.equal(value('saved-count'),'0');
    });
    await t.test('obsolete read failures do not overwrite the newer root or strand its queued refresh',async()=>{
      await reset();await beginHeldRead();remote=plan(r3);readFailure=true;await click('Adopt newer root');held.resolve();await settled(r3);assert.equal(value('revision'),r3);assert.equal(value('saved-count'),'0');assert.doesNotMatch(document.body.textContent,/Obsolete current-plan read failed/);
    });
    await t.test('409 planning conflict still refreshes the authoritative root without repeating the POST',async()=>{
      await reset();const brief=document.querySelector('textarea');brief.value='An original offline test brief';brief.dispatchEvent(new Event('input',{bubbles:true}));conflictNext=true;await click('Plan this song');await settled(r2);assert.equal(value('revision'),r2);assert.equal(value('saved-count'),'1');assert.equal(requests.filter(item=>item.method==='POST').length,1);assert.ok(requests.some(item=>item.method==='GET'&&item.url.endsWith('/plan')));
    });
  }finally{held?.resolve();await unmount();await win.happyDOM.close();await rm(output,{recursive:true,force:true});}
});
