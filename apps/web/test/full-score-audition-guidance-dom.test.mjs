// Mounted production saved-audio controls, synthetic metadata only. No inference.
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

test('saved experimental audition stays visibly unqualified after reopen, with the same recording and explicit Keep',async()=>{
  const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/continuation-presentation-fixture');
  const built=await mkdtemp(path.join(tmpdir(),'full-score-guidance-'));
  await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:built,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
  const win=new Window({url:'http://localhost/'}),priorFetch=globalThis.fetch;
  for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLMediaElement','HTMLAudioElement','Event','CustomEvent','MouseEvent','MutationObserver','localStorage','getComputedStyle'])Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key]});
  globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);Object.defineProperty(globalThis,'crypto',{configurable:true,value:webcrypto});
  globalThis.fetch=async()=>assert.fail('Guidance must not submit or fetch a new recording.');
  const {attachFixture,detachFixture,settleFixture}=await import(pathToFileURL(path.join(built,'fixture.mjs')));
  let component,kept=0;
  const parts=[{id:'lead',name:'Lead guitar',role:'melody'},{id:'bass',name:'Bass guitar',role:'independent bass'}];
  const action={id:'saved-experiment',songId:'song',kind:'generate_score_recording',label:'All written parts experiment',status:'succeeded',baseRevisionId:'revision',plan:[],limitations:[],
    scoreCoverage:{version:'full-score-experiment-coverage-v1',mode:'complete_score_experiment',sourceSchemaVersion:3,nativeParts:parts,otherParts:[],nativeEventCount:12,otherWrittenEventCount:0,harmonySymbolCount:2,fullScorePerformed:false,exactPerformanceEnforced:false,coherentSingleMix:true,waveformConsumed:false,independentStems:false,lyricSource:'instrumental',musicalAdherence:'unreviewed',qualification:'unqualified_private_experiment',completeEventTransmission:true,acousticAdherenceVerified:false,unsupportedWrittenControls:[]},
    output:{assetId:'saved-recording',sha256:'a'.repeat(64),takeIds:['take'],sampleRateHz:48000,decodedSampleCount:480000,byteCount:1920044,channels:2}};
  const settle=async()=>{settleFixture();await new Promise(resolve=>setTimeout(resolve,0));settleFixture();};
  const mount=async(value)=>{if(component)await detachFixture(component);document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),{selected:value,actions:[value],currentRevisionId:'revision',canKeep:true,onKeep:()=>kept++});await settle();};
  const keep=()=>[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Keep this take');
  try{
    for(let reopened=0;reopened<2;reopened++){
      await mount(structuredClone(action));const guidance=document.querySelector('.score-guidance').textContent;
      assert.match(guidance,/experimental recording request includes the full written arrangement: Lead guitar and Bass guitar/);
      assert.match(guidance,/follows all written parts is unverified/);assert.match(guidance,/settings stay fixed across note edits/);
      assert.doesNotMatch(guidance,/written melodies|Parts left for the generator to arrange/);
      assert.equal(document.querySelector('audio').getAttribute('src'),'/control/v1/assets/saved-recording/content');assert.equal(kept,0);assert.equal(keep().disabled,false);
    }
    keep().click();await settle();assert.equal(kept,1);
    const native=structuredClone(action);native.scoreCoverage={...native.scoreCoverage,version:'native-score-control-coverage-v1',mode:'delegated_full_mix_partial_conditioning',nativeParts:[parts[0]],otherParts:[{...parts[1],delivery:'generative_arrangement_direction',unsupportedWrittenControls:['notes']}]};
    await mount(native);const guidance=document.querySelector('.score-guidance').textContent;
    assert.match(guidance,/written melody for Lead guitar/);assert.match(guidance,/Parts left for the generator to arrange: Bass guitar/);assert.doesNotMatch(guidance,/experimental recording/);
  } finally {if(component)await detachFixture(component);globalThis.fetch=priorFetch;await win.happyDOM.close();await rm(built,{recursive:true,force:true});}
});
