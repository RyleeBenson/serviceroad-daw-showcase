// Actual installed ABCJS controller methods with a stub audio context/buffer.
// This verifies ordering; it is not native WebAudio or audible acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pauseSketchController,createAudioTransport} from '../src/lib/workspace/audio-transport.js';
const require=createRequire(import.meta.url),SynthController=require('abcjs/src/synth/synth-controller.js');
function setup(){let resumeCalls=0,held=null,starts=0,pauses=0;globalThis.window={abcjsAudioContext:{resume(){resumeCalls++;return held?.promise??Promise.resolve();}}};const controller=new SynthController();controller.visualObj={};controller.isLoaded=true;controller.timer={start(){},pause(){},stop(){},reset(){}};controller.midiBuffer={start(){starts++;},pause(){pauses++;}};return {controller,get starts(){return starts;},get pauses(){return pauses;},get resumes(){return resumeCalls;},hold(){let resolve;const promise=new Promise(done=>resolve=done);held={promise,resolve};return held;}};}

test('shared immediate ABC pause stops active buffer without awaiting or invoking resume',async()=>{
 const h=setup();await h.controller.play();assert.equal(h.starts,1);const resumes=h.resumes;h.hold();pauseSketchController(h.controller);
 assert.equal(h.pauses,1);assert.equal(h.controller.isStarted,false);assert.equal(h.resumes,resumes);
});
test('installed ABC controller cannot start buffer after cancelled pending resume because onStart throws first',async()=>{
 const h=setup(),gate=h.hold();let current=true;
 h.controller.cursorControl={onStart(){if(!current){pauseSketchController(h.controller);throw new DOMException('Cancelled','AbortError');}}};
 const pending=h.controller.play();current=false;pauseSketchController(h.controller);gate.resolve();
 await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(h.starts,0);assert.equal(h.controller.isStarted,false);
});
test('every peer-preempted ready sketch invalidates its old preparation and uses current-owner callback guards',async()=>{
 for(const name of ['CompositionSketch','ConnectedSongDraftPlayer','ConversationPassagePlayer']){
  const source=await readFile(new URL(`../src/lib/workspace/${name}.svelte`,import.meta.url),'utf8');
  const from=source.indexOf('  function pausePeerAudio('),body=source.slice(from,source.indexOf('\n  function ',from+4));
  assert.match(body,/readyKey\s*=\s*''/);assert.match(source,/throw new DOMException\('Sketch playback cancelled\.', 'AbortError'\)/);
  assert.ok(!/void \(\w+\.play\(\) as unknown as Promise<unknown>\)\.catch/.test(source));
 }
 const h=setup(),transport=createAudioTransport();let lease=transport.claim('a',{stop:()=>pauseSketchController(h.controller)});
 h.controller.cursorControl={onStart(){if(!lease.isCurrent())throw new DOMException('Cancelled','AbortError');}};
 await h.controller.play();transport.claim('b');assert.equal(h.controller.isStarted,false);
 lease=transport.claim('a');await h.controller.play();assert.equal(h.starts,2);assert.equal(h.controller.isStarted,true);pauseSketchController(h.controller);
});
