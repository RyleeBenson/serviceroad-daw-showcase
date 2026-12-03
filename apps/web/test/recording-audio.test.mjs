import test from 'node:test';
import assert from 'node:assert/strict';
import {countInPlan,recordingTempoFromPlan,createRecordingAudio} from '../src/lib/workspace/recording-audio.js';
import {createRecordingController} from '../src/lib/workspace/recording-session.js';
const flush=async()=>{await Promise.resolve();await Promise.resolve();};
const target={songId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',baseRevisionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',mimeType:'audio/webm;codecs=opus'};
function audioHarness({resumePending=false}={}){
 const contexts=[],timers=new Map(),levels=[];let serial=0,finishResume;
 class Node {constructor(kind){this.kind=kind;this.connections=[];this.disconnected=0;this.gain={value:0,setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){},setTargetAtTime(value){this.value=value;}};this.frequency={value:0};this.starts=[];this.stops=[];}connect(node){this.connections.push(node);return node;}disconnect(){this.disconnected++;}start(at){this.starts.push(at);}stop(at){this.stops.push(at);}getFloatTimeDomainData(values){values.fill(.25);}}
 class Context {constructor(){this.state='suspended';this.currentTime=0;this.nodes=[];this.destination={kind:'destination'};this.closeCalls=0;contexts.push(this);}async resume(){if(resumePending)await new Promise(resolve=>{finishResume=resolve;});if(this.state!=='closed')this.state='running';}async close(){this.closeCalls++;this.state='closed';}node(kind){const node=new Node(kind);this.nodes.push(node);return node;}createMediaStreamSource(stream){this.stream=stream;return this.node('input');}createAnalyser(){return this.node('analyser');}createGain(){return this.node('gain');}createOscillator(){return this.node('oscillator');}}
 const schedule=(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;},unschedule=id=>timers.delete(id);
 const run=ms=>{const pending=[...timers.entries()].filter(([,item])=>item.ms===ms);for(const [id,item]of pending){timers.delete(id);item.fn();}};
 const audio=createRecordingAudio({Context,onLevel:value=>levels.push(value),schedule,unschedule});
 return {audio,contexts,timers,levels,run,finishResume:()=>finishResume?.()};
}
test('initial native resume wait is cancelled promptly by abort or direct close, without late graph creation',async()=>{
 for(const cancellation of ['abort','close']){
  const h=audioHarness({resumePending:true}),abort=new AbortController();
  const waiting=h.audio.prepare({}, {bars:0,tempo:null,signal:abort.signal});
  if(cancellation==='abort')abort.abort();else h.audio.close();
  await assert.rejects(waiting,error=>error.name==='AbortError');
  assert.equal(h.contexts[0].closeCalls,1);assert.equal(h.contexts[0].nodes.length,0);assert.equal(h.timers.size,0);
  h.finishResume();await flush();assert.equal(h.contexts[0].state,'closed');assert.equal(h.contexts[0].nodes.length,0);assert.equal(h.contexts[0].closeCalls,1);
 }
});
test('controller Cancel settles a start whose native audio resume never resolves and creates no capture',async()=>{
 const h=audioHarness({resumePending:true});let created=0,encoded=0,stopped=0;const states=[];
 class Recorder {constructor(){this.state='inactive';}start(){encoded++;}}
 const track={getSettings:()=>({}),stop:()=>stopped++,addEventListener(){}};
 const controller=createRecordingController({store:{create:async()=>created++},Recorder,getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]}),prepareInput:(stream,options)=>h.audio.prepare(stream,{...options,bars:0,tempo:null}),releaseInput:()=>h.audio.close(),onState:value=>states.push(value.state)});
 const starting=controller.start(target);await flush();await controller.stop();
 await assert.rejects(starting,error=>error.name==='AbortError');
 assert.equal(created,0);assert.equal(encoded,0);assert.equal(stopped,1);assert.equal(h.contexts[0].closeCalls,1);assert.equal(states.at(-1),'cancelled');
 h.finishResume();await flush();assert.equal(created,0);assert.equal(encoded,0);
});
test('count-in derives denominator-note ticks from quarter-note tempo without assuming 4/4',()=>{
 assert.deepEqual(countInPlan({bars:1,tempo:{bpm:120,numerator:7,denominator:8}}),{ticks:7,secondsPerTick:.25,durationSeconds:1.75});
 assert.equal(countInPlan({bars:2,tempo:{bpm:90,numerator:3,denominator:4}}).durationSeconds,4);
 assert.deepEqual(countInPlan({bars:0,tempo:null}),{ticks:0,secondsPerTick:0,durationSeconds:0});
 for(const value of [{bars:1,tempo:null},{bars:3,tempo:{bpm:120,numerator:4,denominator:4}},{bars:2,tempo:{bpm:20,numerator:32,denominator:1}}])assert.throws(()=>countInPlan(value));
});
test('saved opening tempo/meter is read from rational, legacy or arrangement maps with no invented fallback',()=>{
 assert.deepEqual(recordingTempoFromPlan({composition:{schemaVersion:3,tempoMap:[{atBeat:{n:0,d:1},bpm:137}],meterMap:[{atBeat:{n:0,d:1},numerator:5,denominator:8}]}}),{bpm:137,numerator:5,denominator:8});
 assert.deepEqual(recordingTempoFromPlan({composition:{schemaVersion:2,tempoMap:[{bar:1,bpm:88}],meter:{numerator:3,denominator:4}}}),{bpm:88,numerator:3,denominator:4});
 assert.deepEqual(recordingTempoFromPlan({arrangement:{grid:{tempoMap:[{tick:0,bpm:112}],meterMap:[{tick:0,numerator:6,denominator:8}]}}}),{bpm:112,numerator:6,denominator:8});
 assert.equal(recordingTempoFromPlan({composition:{schemaVersion:3,tempoMap:[],meterMap:[]}}),null);assert.equal(recordingTempoFromPlan(null),null);
});
test('software monitor is silent by default, meter reads input, and monitor changes never replace recorder stream',async()=>{
 const h=audioHarness(),stream={original:true},abort=new AbortController();
 await h.audio.prepare(stream,{bars:0,tempo:null,signal:abort.signal});
 const ctx=h.contexts[0],input=ctx.nodes.find(n=>n.kind==='input'),monitor=input.connections.find(n=>n.kind==='gain');
 assert.equal(ctx.stream,stream);assert.equal(monitor.gain.value,0);assert.equal(h.levels.at(-1).rms,.25);
 h.audio.setMonitoring(true,.35);assert.equal(monitor.gain.value,.35);h.audio.setMonitoring(false);assert.equal(monitor.gain.value,0);
 assert.throws(()=>h.audio.setMonitoring(true,2));h.audio.close();h.audio.close();
 assert.equal(ctx.closeCalls,1);assert.ok(ctx.nodes.every(n=>n.disconnected===1));assert.equal(h.timers.size,0);
});
test('count-in waits for the audio clock rather than elapsed timer calls and closes every scheduled tick on cancel',async()=>{
 const h=audioHarness(),abort=new AbortController();let finished=false;
 const waiting=h.audio.prepare({}, {bars:1,tempo:{bpm:120,numerator:3,denominator:4},signal:abort.signal}).then(()=>{finished=true;});
 await flush();const ctx=h.contexts[0],ticks=ctx.nodes.filter(n=>n.kind==='oscillator');
 assert.deepEqual(ticks.map(n=>n.starts[0]),[.08,.58,1.08]);assert.equal(ticks[0].frequency.value,1200);assert.equal(ticks[1].frequency.value,800);
 for(let i=0;i<40;i++)h.run(15);await flush();assert.equal(finished,false);
 ctx.currentTime=1.579;h.run(15);await flush();assert.equal(finished,false);
 ctx.currentTime=1.58;h.run(15);await waiting;assert.equal(finished,true);
 h.audio.close();assert.ok(ticks.every(n=>n.stops.length===2));assert.equal(ctx.closeCalls,1);
});
test('cancelled count-in rejects without waiting for a suspended clock',async()=>{
 const h=audioHarness(),abort=new AbortController();const waiting=h.audio.prepare({}, {bars:2,tempo:{bpm:120,numerator:4,denominator:4},signal:abort.signal});
 await flush();abort.abort();await assert.rejects(waiting,e=>e.name==='AbortError');assert.equal(h.contexts[0].closeCalls,1);assert.equal(h.timers.size,0);
});
test('recording controller does not create encoded session before prepared count-in, and cancellation releases input',async()=>{
 let prepareResolve,created=0,encoded=0,released=0,audioReleased=0;const states=[];
 class Recorder {constructor(){this.state='inactive';}start(){encoded++;this.state='recording';}}
 const track={getSettings:()=>({}),stop:()=>released++,addEventListener(){}};
 const controller=createRecordingController({store:{create:async()=>created++},Recorder,getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]}),prepareInput:()=>new Promise(resolve=>prepareResolve=resolve),releaseInput:()=>audioReleased++,onState:s=>states.push(s)});
 const start=controller.start(target);await flush();assert.equal(created,0);assert.equal(encoded,0);
 await controller.stop();prepareResolve();await assert.rejects(start,e=>e.name==='AbortError');
 assert.equal(created,0);assert.equal(encoded,0);assert.equal(released,1);assert.ok(audioReleased>=1);assert.equal(states.at(-1).state,'cancelled');
});
test('failed audio preparation closes microphone and persists no misleading empty capture',async()=>{
 let created=0,released=0,audioReleased=0;
 const track={stop:()=>released++,addEventListener(){}};
 const controller=createRecordingController({store:{create:async()=>created++},getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]}),prepareInput:async()=>{throw new Error('audio suspended');},releaseInput:()=>audioReleased++});
 await assert.rejects(controller.start(target),/audio suspended/);assert.equal(created,0);assert.equal(released,1);assert.equal(audioReleased,1);
});
test('cancel during initial durable-session write never settles before creation acknowledgement or starts encoder',async()=>{
 let created=false,finishCreate,encoded=0,released=0;const settled=[];
 class Recorder {constructor(){this.state='inactive';}start(){encoded++;}}
 const track={getSettings:()=>({}),stop:()=>released++,addEventListener(){}};
 const controller=createRecordingController({store:{create:()=>new Promise(resolve=>finishCreate=()=>{created=true;resolve();}),settle:async(id,state)=>{assert.equal(created,true);settled.push(state);}},Recorder,getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]})});
 const start=controller.start(target);await flush();await flush();assert.equal(typeof finishCreate,'function');
 await controller.stop();assert.deepEqual(settled,[]);finishCreate();await assert.rejects(start,/changed|cancelled/);
 assert.equal(encoded,0);assert.equal(released,1);assert.ok(settled.every(state=>state==='interrupted'));
});
test('a synchronous encoder stop failure still releases microphone and retains an interrupted session',async()=>{
 let released=0;const settled=[];
 class Recorder {constructor(){this.state='inactive';}start(){this.state='recording';}stop(){throw new Error('encoder stop failed');}}
 const track={getSettings:()=>({}),stop:()=>released++,addEventListener(){}};
 const controller=createRecordingController({store:{create:async()=>{},settle:async(id,state)=>settled.push(state)},Recorder,getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]}),schedule:()=>1,unschedule(){}});
 await controller.start(target);await controller.stop();assert.equal(released,1);assert.deepEqual(settled,['interrupted']);
});
test('last requested monitor state before input graph exists overrides stale permission-time snapshot',async()=>{
 const h=audioHarness(),abort=new AbortController();h.audio.setMonitoring(true,.7);h.audio.setMonitoring(false,.3);
 await h.audio.prepare({}, {bars:0,tempo:null,monitoring:true,monitorLevel:.7,signal:abort.signal});
 const input=h.contexts[0].nodes.find(node=>node.kind==='input');assert.equal(input.connections.find(node=>node.kind==='gain').gain.value,0);h.audio.close();
});
