import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('disabled sampled worker exits without credentials, SQL, or provider dispatch',()=>{
 const result=spawnSync(process.execPath,[fileURLToPath(new URL('../src/performance-worker.mjs',import.meta.url))],{env:{PATH:process.env.PATH,HOME:process.env.HOME,CONTROL_PERFORMANCE_DISPATCH_ENABLED:'false'},encoding:'utf8',timeout:10000,maxBuffer:65536});
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'sampled_worker_disabled=1');
});
import {createPerformancePump} from '../src/performance-worker.mjs';
test('empty sampled queue releases its lease and performs no idle SQL polling',async()=>{
 let acquired=0,claimed=0,released=0,renewed=0;
 const pump=createPerformancePump({acquire:async()=>{acquired++;return {remainingMs:30000};},claimNext:async()=>{claimed++;return null;},renew:async()=>{renewed++;return {remainingMs:30000};},release:async()=>released++,log:()=>{}},{renewMs:20,cancelMs:20});
 pump.kick();await pump.idle();await new Promise(r=>setTimeout(r,65));
 assert.deepEqual({acquired,claimed,released,renewed},{acquired:1,claimed:1,released:1,renewed:0});await pump.stop();
});
test('a cancellation stops the active performer and never marks cancelled work failed',async()=>{
 let count=0,aborted=false,failed=0;
 const pump=createPerformancePump({acquire:async()=>({remainingMs:30000}),claimNext:async()=>count++===0?{id:'job'}:null,renew:async()=>({remainingMs:30000}),release:async()=>{},readJob:async()=>({status:'cancelled'}),fail:async()=>failed++,perform:async(c,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Error('cancelled'));},{once:true})),log:()=>{}},{cancelMs:10});
 pump.kick();await pump.idle();assert.equal(aborted,true);assert.equal(failed,0);await pump.stop();
});
test('shutdown is bounded when a storage operation ignores cancellation',async()=>{
 let began;const started=new Promise(r=>began=r);
 const pump=createPerformancePump({acquire:async()=>({remainingMs:30000}),claimNext:async()=>({id:'job'}),renew:async()=>({remainingMs:30000}),release:async()=>{},readJob:async()=>({status:'running'}),perform:async()=>{began();return new Promise(()=>{});},log:()=>{}},{shutdownMs:30});
 pump.kick();await started;const result=await pump.stop();assert.equal(result.finished,false);
});

test('wake reconciles retained attempts once before new work without idle retry',async()=>{
 const calls=[];
 const pump=createPerformancePump({acquire:async()=>({remainingMs:30000}),listRecovery:async()=>[{id:'retained'}],recover:async()=>{calls.push('recover');return{state:'unresolved'};},claimNext:async()=>{calls.push('claim');return null;},release:async()=>calls.push('release'),log:()=>{}},{cancelMs:10});
 pump.kick();await pump.idle();await new Promise(r=>setTimeout(r,30));assert.deepEqual(calls,['recover','claim','release']);await pump.stop();
});

test('a recovery request arriving during rendering is serviced before the wake is consumed',async()=>{
 let releaseRender,startRender;const started=new Promise(r=>startRender=r),rendered=new Promise(r=>releaseRender=r);let queued=true,pending=false,recovered=0;
 const pump=createPerformancePump({acquire:async()=>({remainingMs:30000}),renew:async()=>({remainingMs:30000}),release:async()=>{},readJob:async()=>({status:'running'}),listRecovery:async()=>pending?[{id:'recover-target'}]:[],recover:async()=>{recovered++;pending=false;return{state:'completed'};},claimNext:async()=>{if(!queued)return null;queued=false;return{id:'render'};},perform:async()=>{startRender();await rendered;},log:()=>{}},{cancelMs:1000});
 pump.kick();await started;pending=true;pump.kick();releaseRender();await pump.idle();assert.equal(recovered,1);await pump.stop();
});
test('more than one recovery batch drains explicitly requested jobs without rendering them',async()=>{
 let pending=Array.from({length:21},(_,i)=>({id:'job-'+i})),scans=0;const recovered=[];
 const pump=createPerformancePump({acquire:async()=>({remainingMs:30000}),release:async()=>{},listRecovery:async()=>{scans++;return pending.slice(0,20);},recover:async c=>{recovered.push(c.id);return{state:'unresolved'};},markRecoveryProcessed:async c=>{pending=pending.filter(p=>p.id!==c.id);},claimNext:async()=>null,perform:async()=>{throw Error('must not render');},log:()=>{}});
 pump.kick();await pump.idle();assert.equal(scans,2);assert.equal(recovered.length,21);await pump.stop();
});

test('recovery timeout releases its lease before any further work is claimed',async()=>{
 let acquired=0,scanned=0;const calls=[];let finished;const done=new Promise(r=>finished=r);
 const pump=createPerformancePump({acquire:async()=>{calls.push('acquire'+(++acquired));return{remainingMs:30000,n:acquired};},release:async l=>{calls.push('release'+l.n);if(l.n===2)finished();},listRecovery:async()=>scanned++===0?[{id:'timed-out'}]:[],recover:async()=>{throw Object.assign(Error('deadline'),{code:'performance_recovery_timeout'});},markRecoveryProcessed:async()=>{},claimNext:async l=>{calls.push('claim'+l.n);return null;},log:()=>{}});
 pump.kick();await done;await pump.idle();assert.ok(!calls.includes('claim1'));assert.ok(calls.indexOf('release1')<calls.indexOf('acquire2'));assert.ok(calls.includes('claim2'));await pump.stop();
});
