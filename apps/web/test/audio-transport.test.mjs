import test from 'node:test';
import assert from 'node:assert/strict';
import {createAudioTransport} from '../src/lib/workspace/audio-transport.js';

test('new audible ownership invalidates old loading and cleanup cannot stop the new owner',()=>{
 const events=[],transport=createAudioTransport({announce:source=>events.push(source)});
 const a=transport.claim('arrangement',{stop:()=>{events.push('stop-a');a.release();}});
 const b=transport.claim('global',{stop:()=>events.push('stop-b')});
 assert.equal(a.isCurrent(),false);assert.equal(b.isCurrent(),true);a.release();assert.equal(b.isCurrent(),true);
 assert.deepEqual(events,['arrangement','stop-a','global']);b.release();assert.equal(transport.current,null);
});
test('capture pauses current playback and denies every peer until its own release',()=>{
 let stops=0,announces=0;const transport=createAudioTransport({announce:()=>announces++});
 const player=transport.claim('arrangement',{stop:()=>stops++}),capture=transport.claim('recording',{kind:'capture'});
 assert.equal(stops,1);assert.equal(player.isCurrent(),false);
 for(const source of ['global','source','sketch','another recording'])assert.equal(transport.claim(source,{kind:source==='another recording'?'capture':'playback'}),null);
 assert.equal(announces,2);assert.equal(capture.isCurrent(),true);
 capture.release();assert.equal(transport.claim('global').isCurrent(),true);
});
test('reentrant cleanup cannot overwrite a newer transport owner',()=>{
 const transport=createAudioTransport();let newer;
 transport.claim('old',{stop:()=>{newer=transport.claim('newest');}});
 const stale=transport.claim('replacement');assert.equal(stale.isCurrent(),false);assert.equal(newer.isCurrent(),true);
 stale.release();assert.equal(transport.current.source,'newest');
});
test('native media ownership excludes its own element; old native pause cannot release a peer',()=>{
 const paused=[],a={},b={},transport=createAudioTransport({pauseMedia:except=>paused.push(except)});
 const first=transport.claim('first',{media:a}),second=transport.claim('second',{media:b});
 assert.deepEqual(paused,[a,b]);transport.releaseMedia(a);assert.equal(second.isCurrent(),true);assert.equal(transport.ownsMedia(b),true);
 first.release();transport.releaseMedia(b);assert.equal(second.isCurrent(),false);
});
test('navigation invalidates asynchronous ownership and invokes stop once',()=>{
 const transport=createAudioTransport();let stops=0;
 const capture=transport.claim('recording',{kind:'capture',stop:()=>stops++});
 transport.pauseFrom('recording');assert.equal(stops,0);transport.pauseFrom('navigation');transport.pauseFrom('navigation');
 assert.equal(capture.isCurrent(),false);assert.equal(stops,1);
});
