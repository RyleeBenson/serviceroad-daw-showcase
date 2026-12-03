import test from 'node:test';
import assert from 'node:assert/strict';
import {blankSongPlan} from '../src/song-plan.mjs';
import {stableUuid} from '../src/domain.mjs';
import {coproducerWorkerFixture} from './helpers/coproducer-worker-fixture.mjs';
const songId='90b0ca7a-8554-4e17-92ae-92ff2c644577',revisionId='b5ab8c5c-7b0a-45f9-900c-c26234ea8f37',messageId='d791d60e-0476-4777-a038-fd84acec96c5';
const route={method:'POST',pathname:`/v1/songs/${songId}/coproducer/proposals`,body:{baseRevisionId:revisionId,message:'Make the rhythm heavier.',context:{kind:'song',id:songId}}};
const source=()=>({song:{id:songId},plan:{currentRevision:{id:revisionId,document:blankSongPlan()}},context:{kind:'song',id:songId}});
const candidate={summary:'A heavier pulse',rationale:'Keep the rhythmic direction explicit.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[{type:'set_field',target:{kind:'plan',id:null},field:'notes',value:'A heavier rhythmic pulse.',preserveMelody:null}]};
test('Coproducer serializes request admission, then actual queued worker retains and publishes once',async()=>{
 let admissions=0,saves=0,release;
 const paused=new Promise(resolve=>{release=resolve;});
 const repo={getSong:async()=>({id:songId}),beginCoproducerRequest:async()=>{admissions++;await paused;return{thread:{id:messageId},message:{id:stableUuid(`admission-fixture-${admissions}`)},source:source()};},
 saveCoproducerProposal:async({compiled})=>{saves++;return{thread:{id:messageId},message:{id:messageId},proposal:{id:messageId,status:'proposed',...compiled}};},recordCoproducerNotice:async()=>({message:{id:messageId}})};
 const f=coproducerWorkerFixture(repo,async()=>structuredClone(candidate)),first=f.dispatch(route);
 await assert.rejects(f.dispatch(route),error=>error.status===409&&error.code==='coproducer_busy');
 release();const admitted=await first;assert.equal(admitted.status,202);assert.equal(admissions,1);assert.equal(f.providerCalls,0);assert.equal(saves,0);
 assert.equal((await f.drain(admitted)).body.proposal.status,'proposed');assert.equal(f.providerCalls,1);assert.equal(saves,1);
 const second=await f.dispatch(route);assert.equal(second.status,202);assert.equal(f.providerCalls,1);
 await f.drain(second);assert.equal(f.providerCalls,2);assert.equal(saves,2);assert.equal(admissions,2);
});
test('a dispatched provider failure retains unknown outcome, does not retry, and releases admission gate',async()=>{
 let requests=0;
 const repo={getSong:async()=>({id:songId}),beginCoproducerRequest:async()=>({thread:{id:messageId},message:{id:stableUuid(`failure-fixture-${++requests}`)},source:source()}),recordCoproducerNotice:async()=>({message:{id:messageId}})};
 const f=coproducerWorkerFixture(repo,async()=>{throw new Error('Mock transport failure');});
 const first=await f.dispatch(route);assert.equal(first.status,202);assert.equal(f.providerCalls,0);
 await assert.rejects(f.drain(first),error=>error.code==='coproducer_unavailable'&&error.terminalStatus==='outcome_unknown');assert.equal(f.providerCalls,1);
 await assert.rejects(f.drain(first),error=>error.terminalStatus==='outcome_unknown');assert.equal(f.providerCalls,1,'same saved unknown outcome is never repeated');
 const second=await f.dispatch(route);assert.equal(second.status,202);
 await assert.rejects(f.drain(second),error=>error.terminalStatus==='outcome_unknown');assert.equal(f.providerCalls,2,'a new explicit request has its own identity');
});
