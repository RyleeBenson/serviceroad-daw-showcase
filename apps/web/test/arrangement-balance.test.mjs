import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createArrangementBalance} from '../src/lib/workspace/arrangement-balance.js';
function context(){let id=0;const nodes=[];const make=kind=>{const node={id:++id,kind,connections:[],gain:{setValueAtTime(value,time){this.value=value;this.time=time;}},connect(...args){this.connections.push(args);}};nodes.push(node);return node;};return {nodes,createChannelSplitter:channels=>({...make('split'),channels}),createChannelMerger:channels=>({...make('merge'),channels}),createGain:()=>make('gain')};}
test('audition balances independent stereo channels without equal-power crossfeed',()=>{
 const c=context(),graph=createArrangementBalance(c,2,.4,.2,3);assert.equal(graph.nodes.length,4);
 assert.ok(Math.abs(graph.nodes[1].gain.value-.4)<1e-12);assert.equal(graph.nodes[2].gain.value,1);
 assert.equal(graph.input.connections[1][1],1);assert.equal(graph.nodes[1].connections[0][2],0);assert.equal(graph.nodes[2].connections[0][2],1);
});
test('mono duplicates at the renderer coefficient and unqualified layouts fail explicitly',()=>{
 const graph=createArrangementBalance(context(),1,0,0,0);assert.equal(graph.nodes[1].gain.value,Math.SQRT1_2);assert.equal(graph.nodes[2].gain.value,Math.SQRT1_2);assert.equal(graph.input.connections[1][1],0);
 assert.throws(()=>createArrangementBalance(context(),6,0,0,0),/mono and stereo/);
});
test('the real audition graph uses shared balance and registers every node for cleanup',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/ArrangementAudition.svelte',import.meta.url),'utf8');
 assert.match(source,/createArrangementBalance\(audioContext, buffer.numberOfChannels, clip.pan, track.pan, when\)/);assert.doesNotMatch(source,/createStereoPanner/);assert.match(source,/scheduledGraphNodes.push\(source, gain, ...balance.nodes\)/);
});
