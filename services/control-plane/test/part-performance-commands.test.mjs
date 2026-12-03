import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePartPerformanceCommands} from '../src/part-performance-commands.mjs';
const event=(id,start,end,extra={})=>({event:{id,kind:'note',midi:40,voiceId:'bass',...extra},startFrame:start,endFrame:end});
const part=events=>({partId:'bass',part:{kind:'pitched'},sampleRateHz:48000,events});
const profile={id:'bass.calibrated',soundingMidiRange:[35,64],inputMidiOffset:12};
const compile=events=>compilePartPerformanceCommands({part:part(events),profile,outputFrames:48000});
test('adapter retains exact frames and explicitly translates sounding pitch to input key',()=>{
 const result=compile([event('a',19,12345)]),on=result.lanes[0].events[0];
 assert.equal(on.frame,19);assert.equal(on.canonicalMidi,40);assert.equal(on.key,52);assert.equal(result.lanes[0].events[1].frame,12345);
 assert.throws(()=>compile([event('low',0,100,{midi:24})]),e=>e.code==='performance_control_unsupported');
});
test('ties sustain once and overlapping same-key notes get isolated lanes',()=>{
 const tied=compile([event('a',0,100,{tieGroupId:'t'}),event('b',100,200,{tieGroupId:'t'})]);
 assert.equal(tied.lanes.length,1);assert.equal(tied.lanes[0].events.length,2);assert.deepEqual(tied.lanes[0].events[0].sourceEventIds,['a','b']);assert.equal(tied.lanes[0].events[1].frame,200);
 const overlap=compile([event('a',0,200),event('b',100,300)]);assert.equal(overlap.lanes.length,2);
 const sequence=compile([event('a',0,100),event('b',100,200)]);assert.equal(sequence.lanes.length,1);assert.equal(sequence.lanes[0].events[1].type,'note_off');
});
test('percussion requires explicit semantic mapping and vocal synthesis cannot fall through',()=>{
 const drums={partId:'drums',part:{kind:'percussion'},sampleRateHz:48000,events:[event('kick',0,200,{kind:'percussion',hitName:'kick'})]};
 assert.throws(()=>compilePartPerformanceCommands({part:drums,profile,outputFrames:48000}),/release policy/);
 const result=compilePartPerformanceCommands({part:drums,profile:{id:'kit',percussionReleasePolicy:'one_shot',percussionMap:{kick:36}},outputFrames:48000});assert.equal(result.lanes[0].events[0].key,36);
 assert.throws(()=>compilePartPerformanceCommands({part:{...part([]),part:{kind:'vocal'}},profile,outputFrames:48000}),/lyrics/);
});

test('logical pitched voices persist across occurrences and drums share choke state',()=>{
 const score={...part([event('a',0,100,{voiceId:'v1'}),event('b',100,200,{voiceId:'v2'})]),voices:[{id:'v1',name:'main',occurrenceId:'one'},{id:'v2',name:'main',occurrenceId:'two'}]};
 assert.equal(compilePartPerformanceCommands({part:score,profile,outputFrames:48000}).lanes.length,1);
 const drums={...part([event('hat',0,1000,{kind:'percussion',hitName:'open',voiceId:'hat'}),event('pedal',100,200,{kind:'percussion',hitName:'pedal',voiceId:'foot'})]),part:{kind:'percussion'}};
 const result=compilePartPerformanceCommands({part:drums,profile:{id:'kit',percussionReleasePolicy:'one_shot',percussionMap:{open:46,pedal:44}},outputFrames:48000});
 assert.equal(result.lanes.length,1);assert.deepEqual(result.lanes[0].events.map(e=>e.type),['note_on','note_on']);
});
test('saved controls and excess lanes fail admission instead of disappearing',()=>{
 assert.throws(()=>compilePartPerformanceCommands({part:{...part([event('a',0,100)]),binding:{parameters:{gain:0.5}}},profile,outputFrames:48000}),/parameters/);
 assert.throws(()=>compile(Array.from({length:9},(_,i)=>event(`a${i}`,0,100,{voiceId:`voice${i}`}))),/eight/);
});
test('sequential section voice names do not consume new lifetime synth lanes',()=>{
 const events=Array.from({length:20},(_,i)=>event(`a${i}`,i*200,i*200+100,{voiceId:`voice${i}`}));
 const result=compile(events);assert.equal(result.lanes.length,1);
 assert.deepEqual(result.lanes[0].events[0].sourceVoiceIds,['voice0']);
});
test('ties merge before sub-frame subdivisions are judged as playable notes',()=>{
 const result=compile([event('a',0,0,{tieGroupId:'t'}),event('b',0,100,{tieGroupId:'t'})]);
 assert.equal(result.lanes[0].events.length,2);assert.equal(result.lanes[0].events[1].frame,100);
 assert.throws(()=>compile([event('a',0,0)]),/playable/);
});
