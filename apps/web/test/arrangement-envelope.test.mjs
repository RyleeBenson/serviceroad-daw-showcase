import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleArrangementEnvelope,arrangementEnvelopeAtFrame} from '../src/lib/workspace/arrangement-envelope.js';
function schedule(start,end,clip={timelineStartFrame:100,fadeInFrames:200,fadeOutFrames:300}){
 const calls=[],gain={gain:{cancelScheduledValues:t=>calls.push(['cancel',t]),setValueAtTime:(v,t)=>calls.push(['set',v,t]),linearRampToValueAtTime:(v,t)=>calls.push(['ramp',v,t])}};
 scheduleArrangementEnvelope(gain,clip,{baseGain:.5,effectiveStart:100+start,clipDuration:1000,when:2,sampleRateHz:1000,rangeEndFrame:100+end});return calls;
}
test('a selected range ending inside fade-in ramps rather than staying silent',()=>{
 assert.deepEqual(schedule(0,100),[['cancel',2],['set',0,2],['ramp',.25,2.1]]);
 assert.deepEqual(schedule(50,100),[['cancel',2],['set',.125,2],['ramp',.25,2.05]]);
});
test('seek and range boundaries reconstruct the exact saved fade-out',()=>{
 assert.deepEqual(schedule(800,900),[['cancel',2],['set',1/3,2],['set',1/3,2],['ramp',1/6,2.1]]);
 const full=schedule(0,1000);assert.deepEqual(full.at(-1),['ramp',0,3]);assert.equal(arrangementEnvelopeAtFrame({fadeInFrames:200,fadeOutFrames:300},700,1000),1);
});
