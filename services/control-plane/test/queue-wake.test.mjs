import test from 'node:test';
import assert from 'node:assert/strict';
import {persistWithQueueWake} from '../src/queue-wake.mjs';
test('SQL commit and uncertain acknowledgment both schedule a wake before any caller readback',async()=>{
 const events=[];const wake=async()=>{events.push('wake');return {state:'pending',pending:true};};
 const good=await persistWithQueueWake(async()=>{events.push('commit');return{id:'saved'};},wake,{providerDispatchEnabled:true});
 assert.deepEqual(events,['commit','wake']);assert.equal(good.workerWake.pending,true);
 const original=Error('COMMIT response lost');
 await assert.rejects(persistWithQueueWake(async()=>{events.push('uncertain-commit');throw original;},wake,{providerDispatchEnabled:true}),error=>error===original);
 assert.deepEqual(events,['commit','wake','uncertain-commit','wake']);
});
test('disabled queue wrapper performs no persistence or notification',async()=>{
 let calls=0;const never=async()=>{calls++;};await assert.rejects(persistWithQueueWake(never,never,{production:true,providerDispatchEnabled:false}),{code:'provider_dispatch_disabled'});assert.equal(calls,0);
});
