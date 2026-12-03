// Real Svelte editor and client with a simulated DOM/API. No live persistence or inference.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {rationalFixture} from '../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../../../services/control-plane/src/composition-v3.mjs';
import {sha256Hex,stableJson} from '../../../services/control-plane/src/domain.mjs';

const songId='11111111-1111-4111-8111-111111111111',hash='a'.repeat(64),nextHash='b'.repeat(64);
function fixture(){
  const source=rationalFixture(),composition=assembleCompositionV3(source);
  const alternative={version:'source-derived-canonical-alternative-v1',state:'alternative',id:'draft-a',title:'New musical direction',materialSha256:hash,sourcePlanDocument:source.planDocument,composition};
  return {songId,currentRevision:{id:'revision-a',document:{schemaVersion:2,notes:'Current',sectionDefinitions:[],sectionInstances:[],composition:{...structuredClone(composition),title:'Original active score'},arrangement:{clips:[{id:'accepted-recording'}]},compositionDraftMaterial:{schemaVersion:2,entries:[],alternatives:[alternative]}}}};
}
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};

await test('saved musical alternatives use the existing editor inside the same Song',async t=>{
  const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/browser/reinterpretation-drafts-fixture');
  const output=await mkdtemp(path.join(tmpdir(),'reinterpretation-dom-'));
  await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
  const win=new Window({url:'http://localhost/'}),priorFetch=globalThis.fetch;
  for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLTextAreaElement','HTMLMediaElement','Event','CustomEvent','MouseEvent','MutationObserver','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
  globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
  Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
  const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.mjs')));
  let component,remote,hold=null,loseAck=false,unrelated=false;const requests=[];
  const wait=async(predicate,label)=>{const end=Date.now()+5000;while(!predicate()){if(Date.now()>end)throw new Error(`Timed out: ${label}\n${document.body.textContent}`);await new Promise(done=>setTimeout(done,5));}};
  const button=name=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===name);
  const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await new Promise(done=>setTimeout(done,0));};
  const value=id=>document.querySelector(`[data-testid="${id}"]`)?.textContent;
  const select=async()=>{const control=document.querySelector('section[aria-label="Saved musical alternatives"] select');control.value='draft-a';control.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>button('Generate this alternative'),'selected editor');};
  const edit=async()=>{const input=document.querySelector('input[aria-label="MIDI pitch"]');input.value='51';input.dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>value('dirty')==='true','unsaved edit');};
  globalThis.fetch=async(url,init={})=>{
    const route=String(url),method=init.method||'GET';requests.push({route,method,body:init.body?JSON.parse(init.body):null});
    assert.ok(route.startsWith(`/control/v1/songs/${songId}/`),'Synthetic same-Song routes only.');
    if(method==='GET'&&route.endsWith('/plan'))return Response.json({plan:remote});
    assert.equal(method,'POST');assert.equal(route,`/control/v1/songs/${songId}/plan/alternatives/draft-a/edits`);
    const input=JSON.parse(init.body),next=structuredClone(remote),base=next.currentRevision.document.compositionDraftMaterial.alternatives[0];
    next.currentRevision.id='revision-b';next.currentRevision.document.compositionDraftMaterial.alternatives.push({...base,id:'draft-b',title:'Edited direction',version:'source-derived-canonical-alternative-edit-v1',materialSha256:nextHash,composition:input.composition,
      editSource:{draftId:unrelated?'unrelated-draft':'draft-a',materialSha256:input.materialSha256,baseCompositionSha256:input.baseCompositionSha256,submittedCompositionSha256:sha256Hex(stableJson(input.composition)),baseRevisionId:input.baseRevisionId}});remote=next;
    if(hold)await hold.promise;if(loseAck)throw new TypeError('Simulated lost acknowledgement');
    return Response.json({plan:remote,alternative:{draftId:'draft-b',materialSha256:nextHash}});
  };
  const reset=async(props={})=>{hold?.resolve();if(component)await detachFixture(component);document.body.innerHTML='<main id="target"></main>';remote=fixture();hold=null;loseAck=false;unrelated=false;requests.length=0;component=attachFixture(document.querySelector('#target'),{initialPlan:structuredClone(remote),...props});await wait(()=>document.querySelector('section[aria-label="Saved musical alternatives"]'),'alternatives');};
  try{
    await t.test('selection is explicit; note edits save a sibling and generate the selected successor',async()=>{
      await reset();assert.equal(button('Generate this alternative'),undefined);await select();assert.equal(value('active-score'),'Original active score');assert.equal(value('accepted-recording'),'accepted-recording');
      assert.match(document.body.textContent,/main producer chat keeps its own Song or recording selection until you choose a written edit/);
      await edit();assert.equal(button('Generate this alternative').disabled,true);await click('Save revision');await wait(()=>value('saves')==='1','saved successor');
      assert.equal(requests.filter(item=>item.method==='POST').length,1);assert.equal(requests[0].body.materialSha256,hash);assert.equal(requests[0].body.baseRevisionId,'revision-a');assert.equal(requests[0].body.composition.events.find(event=>event.id==='verse-a:entry').midi,51);
      assert.equal(value('active-score'),'Original active score');assert.equal(value('accepted-recording'),'accepted-recording');await click('Generate this alternative');
      const generated=JSON.parse(value('generated'));assert.deepEqual(generated[0].alternativeSelection,{draftId:'draft-b',materialSha256:nextHash});assert.equal(generated[0].baseRevisionId,'revision-b');assert.equal(generated[0].document,undefined);
      assert.equal(Object.hasOwn(generated[0],'alternativeAuditionMode'),false);
    });
    await t.test('written alternative chat requires explicit intent and locks an unsent message to its displayed target',async()=>{
      await reset({conversation:true});await select();
      assert.equal(button('Propose alternative edit'),undefined);assert.match(document.body.textContent,/Active Song/);
      assert.equal(JSON.parse(value('chat-requests')).length,0);const axis=document.querySelector('[aria-label="Allowed alternative written change"]');axis.value='timing';axis.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(done=>setTimeout(done,0));await click('Edit written music in chat');
      await wait(()=>button('Propose alternative edit'),'explicit written target');assert.match(document.querySelector('[aria-label="Written alternative edit target"]').textContent,/New musical direction/);
      assert.equal(button('Simple'),undefined);assert.equal(button('Make an audition'),undefined);
      const input=document.querySelector('#song-direction');input.value='Raise the first note';input.dispatchEvent(new Event('input',{bubbles:true}));
      await wait(()=>button('Return to Song conversation').disabled,'unsent target lock');
      assert.equal(button('Edit written music in chat').disabled,true);assert.equal(document.querySelector('section[aria-label="Saved musical alternatives"] select').disabled,true);
      await click('Propose alternative edit');const sent=JSON.parse(value('chat-requests'))[0];
      assert.deepEqual(sent.alternativeEditSelection,{draftId:'draft-a',materialSha256:hash});assert.equal(sent.context.id,songId);assert.deepEqual(sent.context.rationalSelection.allowedChanges,['timing']);assert.ok(sent.context.rationalSelection.partId);assert.equal(sent.executeAudio,undefined);assert.equal(sent.alternativeSelection,undefined);
      assert.equal(JSON.parse(value('generated')).length,0);assert.equal(requests.length,0);await click('Return to Song conversation');assert.ok(button('Simple'));assert.equal(button('Propose alternative edit'),undefined);
    });
    await t.test('all-written-parts experiment is an explicit separate choice before and after a saved note edit',async()=>{
      await reset();assert.equal(button('Try all written parts'),undefined);await select();
      assert.match(document.body.textContent,/Experimental: sends the full written arrangement/);assert.match(document.body.textContent,/follows it is unverified/);assert.match(document.body.textContent,/settings stay fixed across note edits/);
      const direction=document.querySelector('input[placeholder="Optional style or performance direction"]');direction.value='Warm and spacious';direction.dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>value('dirty')==='true','new performance direction');
      await click('Try all written parts');let generated=JSON.parse(value('generated'));
      assert.equal(generated.length,1);assert.equal(generated[0].alternativeAuditionMode,'complete_score_experiment');assert.deepEqual(generated[0].alternativeSelection,{draftId:'draft-a',materialSha256:hash});
      assert.equal(generated[0].message,'Warm and spacious');assert.equal(direction.value,'Warm and spacious');assert.equal(value('dirty'),'false','already submitted direction stays visible without trapping other saved work');
      await edit();assert.equal(button('Try all written parts').disabled,true);assert.equal(button('Generate this alternative').disabled,true);
      await click('Save revision');await wait(()=>value('saves')==='1','saved experiment edit');await click('Try all written parts');generated=JSON.parse(value('generated'));
      assert.equal(generated.length,2);assert.equal(generated[1].alternativeAuditionMode,'complete_score_experiment');assert.equal(generated[1].message,generated[0].message);
      assert.deepEqual(generated[1].alternativeSelection,{draftId:'draft-b',materialSha256:nextHash});assert.equal(generated[1].baseRevisionId,'revision-b');
      assert.equal(value('active-score'),'Original active score');assert.equal(value('accepted-recording'),'accepted-recording');
    });
    await t.test('switching audition buttons while submitting cannot start a second request',async()=>{
      const generation=deferred();await reset({generate:()=>generation.promise});await select();
      const experimental=button('Try all written parts'),normal=button('Generate this alternative');experimental.click();normal.click();experimental.click();
      await wait(()=>JSON.parse(value('generated')).length===1,'one experimental submission');assert.equal(normal.disabled,true);assert.equal(experimental.disabled,true);
      assert.equal(JSON.parse(value('generated'))[0].alternativeAuditionMode,'complete_score_experiment');generation.resolve();
    });
    await t.test('lost edit acknowledgement is GET-recovered without a second save',async()=>{
      await reset();await select();await edit();loseAck=true;await click('Save revision');await wait(()=>button('Check saved edit'),'recovery control');
      assert.equal(button('Generate this alternative').disabled,true);await click('Check saved edit');await wait(()=>value('saves')==='1','recovered edit');
      assert.equal(requests.filter(item=>item.method==='POST').length,1);assert.equal(requests.filter(item=>item.method==='GET').length,1);assert.match(document.body.textContent,/Recovered your saved edit/);
    });
    await t.test('an unrelated sibling with identical notes cannot recover this edit',async()=>{
      await reset();await select();await edit();loseAck=true;unrelated=true;await click('Save revision');await wait(()=>button('Check saved edit'),'recovery control');await click('Check saved edit');
      assert.equal(value('saves'),'0');assert.equal(value('revision'),'revision-a');assert.equal(value('dirty'),'true');assert.equal(requests.filter(item=>item.method==='POST').length,1);assert.match(document.body.textContent,/not yet confirmed/);
    });
    await t.test('delayed edit response cannot roll back a newer revision',async()=>{
      await reset();await select();await edit();hold=deferred();await click('Save revision');await wait(()=>requests.length===1,'pending save');await click('Adopt newer revision');hold.resolve();await wait(()=>button('Check saved edit'),'stale result recovery');
      assert.equal(value('revision'),'newer-revision');assert.equal(value('saves'),'0');assert.equal(requests.filter(item=>item.method==='POST').length,1);
    });
    await t.test('a repeated Generate click submits once and a late rejection cannot leak into a newer Song',async()=>{
      let reject;const generation=new Promise((_resolve,fail)=>{reject=fail;});await reset({generate:()=>generation});await select();
      const trigger=button('Generate this alternative');trigger.click();trigger.click();await wait(()=>JSON.parse(value('generated')).length===1,'one generation');
      await click('Switch Song');reject(new Error('Old Song generation error'));await new Promise(done=>setTimeout(done,15));assert.doesNotMatch(document.body.textContent,/Old Song generation error/);
      assert.equal(button('Generate this alternative'),undefined);
    });
    await t.test('discarding unsaved notes restores the saved alternative without a mutation',async()=>{
      await reset();await select();await edit();await click('Discard unsaved note edits');await wait(()=>value('dirty')==='false','discarded edit');
      assert.equal(document.querySelector('input[aria-label="MIDI pitch"]').value,'48');assert.equal(requests.length,0);assert.equal(value('active-score'),'Original active score');
    });
    await t.test('close and reopen retains saved alternatives without selecting or generating automatically',async()=>{
      await reset();await select();await click('Close alternatives');await click('Open alternatives');assert.equal(button('Generate this alternative'),undefined);assert.equal(requests.length,0);await select();assert.equal(value('active-score'),'Original active score');
    });
  } finally {hold?.resolve();if(component)await detachFixture(component);globalThis.fetch=priorFetch;await win.happyDOM.close();await rm(output,{recursive:true,force:true});}
});
