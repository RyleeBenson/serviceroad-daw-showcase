// Mounted production SongAudioActions and AudioPlanSteps, synthetic saved receipts only.
// No browser, provider, persistence, audio decode, or listening acceptance is asserted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';

const songId='22222222-2222-4222-8222-222222222222';
const revision='11111111-1111-4111-8111-111111111111';
const output=()=>({assetId:'suffix',sha256:'a'.repeat(64),takeIds:['suffix-take'],sampleRateHz:48000,decodedSampleCount:479936,byteCount:3839532,channels:2,
  fullOutput:{assetId:'full',sha256:'b'.repeat(64),generationId:'full-generation',takeId:'full-take',sampleRateHz:48000,sampleCount:575936,byteCount:4607532,channels:2},
  continuation:{mode:'continue_recording',sourcePreserved:true,acousticSeamVerified:false,fullOutputSha256:'b'.repeat(64),suffixSha256:'a'.repeat(64)}});
const standalone=()=>({id:'extension-action',songId,kind:'continue_recording',label:'Guitar extension',status:'succeeded',baseRevisionId:revision,plan:[],limitations:[],output:output()});
const plan=()=>({id:'plan-action',songId,kind:'audio_plan',label:'Song extension',status:'succeeded',stage:'completed',executionPolicy:'collaborative',baseRevisionId:revision,plan:[],limitations:[],activeStepId:'extend',steps:[{id:'extend',label:'Guitar extension',status:'audition_ready',actionId:'extension-action',output:output()}]});

await test('mounted continuation choices preserve suffix Keep and listening-only full output',async t=>{
  const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/continuation-presentation-fixture');
  const built=await mkdtemp(path.join(tmpdir(),'continuation-presentation-dom-'));
  await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:built,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
  const win=new Window({url:'http://localhost/'});
  for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key]});
  globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
  const {attachFixture,detachFixture,settleFixture}=await import(pathToFileURL(path.join(built,'fixture.mjs')));
  let component,kept,keptSteps,usedSteps,resumed,requests,paused;
  const originalPause=win.HTMLMediaElement.prototype.pause;
  win.HTMLMediaElement.prototype.pause=function(){paused.push(this.getAttribute('src'));return originalPause.call(this);};
  globalThis.fetch=async(url)=>{requests.push(String(url));throw Error(`Unexpected request: ${url}`);};
  const settle=async()=>{settleFixture();await new Promise(resolve=>setTimeout(resolve,0));settleFixture();};
  const text=()=>document.body.textContent;
  const button=name=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===name);
  const player=()=>document.querySelector('audio');
  const choose=async value=>{const select=document.querySelector('select');assert.ok(select);select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));await settle();};
  const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
  const mount=async(action=standalone(),props={})=>{await unmount();kept=0;keptSteps=[];usedSteps=[];resumed=0;requests=[];paused=[];document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),{selected:action,actions:[action],currentRevisionId:revision,canKeep:true,canKeepAudioPlan:true,onKeep:()=>kept++,onKeepAudioPlan:step=>keptSteps.push(step),onUseAudioPlanSource:step=>usedSteps.push(step),onResume:()=>resumed++,...props});await settle();};
  try{
    await t.test('standalone mounts suffix as primary, shows truthful limits, and Keeps only on explicit click',async()=>{
      await mount();assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(player().getAttribute('preload'),'none');assert.equal(document.querySelector('select').value,'extension-action');
      assert.equal(document.querySelectorAll('option').length,2);assert.match(text(),/Your original is unchanged/);assert.match(text(),/Extension length is approximate/);assert.match(text(),/Listen to the join/);
      assert.equal(button('Keep extension').disabled,false);assert.equal(kept,0);button('Keep extension').click();await settle();assert.equal(kept,1);assert.deepEqual(requests,[]);
    });
    await t.test('full alternate changes exact audio, pauses old player, and cannot Keep',async()=>{
      await mount();await choose('continuation-full:extension-action');assert.equal(player().getAttribute('src'),'/control/v1/assets/full/content');assert.match(player().getAttribute('aria-label'),/full generated version \(listening only\)/);assert.match(text(),/regenerated beginning/);assert.ok(paused.includes('/control/v1/assets/suffix/content'));
      assert.equal(button('Keep extension').disabled,true);button('Keep extension').click();await settle();assert.equal(kept,0);assert.deepEqual(requests,[]);
      await choose('extension-action');assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(button('Keep extension').disabled,false);button('Keep extension').click();assert.equal(kept,1);
    });
    await t.test('actual reopen restores suffix primary without silently accepting either recording',async()=>{
      await mount();await choose('continuation-full:extension-action');await mount();assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(button('Keep extension').disabled,false);assert.equal(kept,0);assert.deepEqual(requests,[]);
    });
    await t.test('Plan full alternate blocks step Keep and Review recording restores exact suffix',async()=>{
      await mount(plan(),{requestMode:'plan'});assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(button('Keep this recording').disabled,false);assert.equal(document.querySelector('.recording-download').getAttribute('href'),'/control/v1/assets/suffix/content');
      await choose('continuation-full:extend');assert.equal(player().getAttribute('src'),'/control/v1/assets/full/content');assert.equal(document.querySelector('.recording-download').getAttribute('href'),'/control/v1/assets/full/content');assert.equal(button('Keep this recording').disabled,true);button('Keep this recording').click();assert.deepEqual(keptSteps,[]);
      button('Review recording').click();await settle();assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(button('Keep this recording').disabled,false);button('Keep this recording').click();assert.deepEqual(keptSteps,['extend']);assert.deepEqual(requests,[]);
    });
    await t.test('Plan source-use remains bound to primary step even while full alternate is displayed',async()=>{
      await mount(plan());await choose('continuation-full:extend');button('Use as audio source').click();assert.deepEqual(usedSteps,['extend']);assert.deepEqual(keptSteps,[]);assert.deepEqual(requests,[]);
    });
    await t.test('busy and parent-ineligible state stay disabled after returning to suffix',async()=>{
      for(const props of [{busy:true},{canKeep:false}]){await mount(standalone(),props);await choose('continuation-full:extension-action');await choose('extension-action');const keep=button(props.busy?'Saving…':'Keep extension');assert.equal(keep.disabled,true);keep.click();assert.equal(kept,0);}
      for(const props of [{busy:true},{canKeepAudioPlan:false}]){await mount(plan(),props);await choose('continuation-full:extend');await choose('extend');assert.equal(button('Keep this recording').disabled,true);button('Keep this recording').click();assert.deepEqual(keptSteps,[]);}
    });
    await t.test('malformed full receipt exposes no alternate while retained suffix remains available',async()=>{
      const action=standalone();action.output.fullOutput.sha256='c'.repeat(64);await mount(action);assert.equal(document.querySelector('select'),null);assert.equal(player().getAttribute('src'),'/control/v1/assets/suffix/content');assert.equal(button('Keep extension').disabled,false);assert.doesNotMatch(text(),/regenerated beginning/);
    });
    await t.test('ordinary recording keeps one player and its existing Keep label',async()=>{
      const action=standalone();action.kind='generate_recording';delete action.output.continuation;delete action.output.fullOutput;await mount(action);assert.equal(document.querySelector('select'),null);assert.equal(button('Keep this take').disabled,false);assert.equal(button('Keep extension'),undefined);assert.doesNotMatch(text(),/regenerated beginning|Extension length is approximate/);
    });
    await t.test('saved-request resume stays explicit and distinct from audio extension creation',async()=>{
      const action=plan();action.status='blocked';action.stage='blocked';action.audioPlanContinuation={status:'unconfirmed'};await mount(action,{canResume:true});assert.match(text(),/resumed request has not reported an outcome/);assert.equal(resumed,0);assert.deepEqual(requests,[]);button('Check and resume saved request').click();assert.equal(resumed,1);assert.deepEqual(requests,[]);
    });
  }finally{await unmount();await win.happyDOM.close();await rm(built,{recursive:true,force:true});}
});
