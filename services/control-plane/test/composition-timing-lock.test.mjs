import test from 'node:test';
import assert from 'node:assert/strict';
import {assertCompositionConstraints,validateCompositionConstraints} from '../src/composition-constraints.mjs';
import {renderedSeconds,renderedFrame,swingBeat,midiRational} from '../src/composition-timing.mjs';
const beat=(n,d=1)=>({n,d});
function fixture(basis){return {compositionConstraints:[{occurrenceId:'later',partId:'bass',state:'hard_lock',allowedChanges:[],...(basis?{timingBasis:basis}:{})}],composition:{schemaVersion:3,occurrences:[{id:'later',startBeat:beat(16),durationBeats:beat(4)}],parts:[{id:'bass'}],events:[{id:'note',occurrenceId:'later',partId:'bass',startBeat:beat(16),durationBeats:beat(1),midi:40,velocity:80}],voices:[],motifPlacements:[],tempoMap:[{atBeat:beat(0),bpm:120},{atBeat:beat(8),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],grooveMap:[{atBeat:beat(0),subdivisionBeats:beat(1,2),longShortRatio:beat(2)}]}};}
test('legacy locks retain beat-relative semantics while explicit rendered locks detect upstream tempo shift',()=>{
 for(const basis of [undefined,'beat_relative','rendered_time']){
 const before=fixture(basis),after=structuredClone(before);after.composition.tempoMap[0].bpm=60;
 assert.deepEqual(renderedSeconds(before.composition,beat(16)),{n:'8',d:'1'});
 assert.deepEqual(renderedSeconds(after.composition,beat(16)),{n:'12',d:'1'});
 if(basis==='rendered_time')assert.throws(()=>assertCompositionConstraints(before,after),/Hard-locked/);
 else assert.equal(assertCompositionConstraints(before,after),true);
 }
});
test('groove context is protected even when the allowed axis is event timing',()=>{
 const before=fixture();before.compositionConstraints[0].state='soft_lock';before.compositionConstraints[0].allowedChanges=['timing'];
 const after=structuredClone(before);after.composition.events[0].startBeat=beat(17);
 assert.equal(assertCompositionConstraints(before,after),true);
 after.composition.grooveMap[0].longShortRatio=beat(3);
 assert.throws(()=>assertCompositionConstraints(before,after),/Soft-locked/);
});
test('one part soft timing cannot bypass another part hard timing',()=>{
 const before=fixture('rendered_time');before.composition.parts.push({id:'guitar'});
 before.compositionConstraints.push({occurrenceId:'later',partId:'guitar',state:'soft_lock',allowedChanges:['timing']});
 const after=structuredClone(before);after.composition.tempoMap[0].bpm=60;
 assert.throws(()=>assertCompositionConstraints(before,after),/Hard-locked/);
});
test('saved timing basis is bounded and groove warp uses exact rational arithmetic',()=>{
 const d=fixture('unknown');assert.throws(()=>validateCompositionConstraints(d),/Timing basis/);
 assert.deepEqual(swingBeat(midiRational(beat(1,2)),fixture().composition.grooveMap),{n:2n,d:3n});
});

test('canonical performance avoids MIDI microsecond quantization at 76 BPM',()=>{
 const score={tempoMap:[{atBeat:beat(0),bpm:76}],grooveMap:[]};
 // 224 quarters * 60 / 76 = 3360/19 seconds, independently calculated.
 assert.deepEqual(renderedSeconds(score,beat(224)),{n:'3360',d:'19'});
 assert.equal(renderedFrame(score,beat(224)),8488421);
 assert.deepEqual(renderedSeconds({...score,tempoMap:[{atBeat:beat(0),bpm:120.5}]},beat(1)),{n:'120',d:'241'});
});

test('absolute frame endpoints round once with explicit sample rate and tie policy',()=>{
 const score={tempoMap:[{atBeat:beat(0),bpm:120}],grooveMap:[]};
 assert.equal(renderedFrame(score,beat(1,48000)),1); // 0.5 frame rounds upward
 assert.equal(renderedFrame(score,beat(1,3),44100),7350);
 assert.equal(renderedFrame(score,beat(2,3),44100),14700);
 assert.throws(()=>renderedFrame(score,beat(1),0),/sample rate/);
});
