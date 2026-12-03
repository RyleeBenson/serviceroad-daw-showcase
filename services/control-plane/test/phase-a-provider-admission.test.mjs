import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { acquirePhaseAProviderSlot } from '../src/phase-a-provider-slot.mjs';
import { invokePhaseALuna } from '../src/phase-a-provider.mjs';

async function tempRoot(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'phase-a-provider-admission-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return path.join(directory,'slot');
}
async function stateFor(rootDirectory){
  return JSON.parse(await readFile(`${rootDirectory}.pool/state.json`,'utf8'));
}

test('two leases can be active, a third waits, and admission starts are at least 65 seconds apart',async t=>{
  const rootDirectory=await tempRoot(t);let clock=1_000_000;
  const wait=async ms=>{clock+=ms;};
  const first=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,now:()=>clock,wait});
  await first.markDispatched();
  const second=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,now:()=>clock,wait});
  await second.markDispatched();
  let state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,2);
  assert.ok(state.leases[1].admittedAt-state.leases[0].admittedAt>=65_000);
  assert.ok(state.leases[1].dispatchedAt-state.leases[0].dispatchedAt>=65_000);

  const controller=new AbortController();
  const pending=acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,now:()=>clock,wait:async()=>controller.abort(),signal:controller.signal});
  await assert.rejects(pending,{name:'AbortError'});
  await first();await second();
  state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,0);
});

test('dispatch gate preserves spacing when an earlier admitted call is delayed',async t=>{
  const rootDirectory=await tempRoot(t);let clock=2_000_000;
  const wait=async ms=>{clock+=ms;};
  const earlier=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,now:()=>clock,wait});
  const later=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,now:()=>clock,wait});
  await later.markDispatched();
  await earlier.markDispatched();
  const state=await stateFor(rootDirectory);
  const dispatched=state.leases.map(lease=>lease.dispatchedAt).sort((a,b)=>a-b);
  assert.ok(dispatched[1]-dispatched[0]>=65_000);
  await earlier();await later();
});

test('exclusive dispatch reservation keeps actual starts spaced when a final check is slow',async t=>{
  const rootDirectory=await tempRoot(t),interval=45;
  const first=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:interval});
  const second=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:interval});
  const checks=[];
  const firstStart=first.markDispatched({beforeDispatch:async()=>{checks.push({case:'first',at:Date.now()});await new Promise(resolve=>setTimeout(resolve,120));}});
  await new Promise(resolve=>setTimeout(resolve,5));
  const secondStart=second.markDispatched({beforeDispatch:async()=>{checks.push({case:'second',at:Date.now()});}});
  await Promise.all([firstStart,secondStart]);
  const state=await stateFor(rootDirectory);
  const firstLease=state.leases.slice().sort((a,b)=>a.admittedAt-b.admittedAt)[0];
  const firstDispatch=firstLease.dispatchedAt;
  const dispatchTimes=state.leases.map(lease=>lease.dispatchedAt).sort((a,b)=>a-b);
  assert.equal(checks.length,2);
  assert.ok(checks.find(check=>check.case==='second').at>=firstDispatch+interval);
  assert.ok(dispatchTimes[1]-dispatchTimes[0]>=interval);
  await first();await second();
});

test('response retry-after and reset headers publish a shared cooldown for later processes',async t=>{
  const rootDirectory=await tempRoot(t);let clock=10_000;
  const wait=async ms=>{clock+=ms;};
  const first=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:0,now:()=>clock,wait});
  await first.observeResponse({status:429,retryAfter:'5',rateLimitHeaders:{'x-ratelimit-reset-tokens':'15','x-ratelimit-reset-requests':'0'}});
  assert.equal((await stateFor(rootDirectory)).cooldownUntil,25_000);
  await first();
  const second=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:0,now:()=>clock,wait});
  assert.ok(clock>=25_000);
  await second();
});

test('successful response with remaining token headroom does not add a reset cooldown',async t=>{
  const rootDirectory=await tempRoot(t);let clock=30_000;
  const release=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:0,now:()=>clock,wait:async ms=>{clock+=ms;}});
  await release.observeResponse({status:200,rateLimitHeaders:{'x-ratelimit-remaining-tokens':'73940','x-ratelimit-reset-tokens':'15','x-ratelimit-remaining-requests':'99'}});
  assert.equal((await stateFor(rootDirectory)).cooldownUntil,0);
  await release();
});

test('environment setting defaults to one and enables no more than two',async t=>{
  const rootDirectory=await tempRoot(t),previous=process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT;
  t.after(()=>{if(previous===undefined)delete process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT;else process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT=previous;});
  delete process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT;
  const first=await acquirePhaseAProviderSlot({rootDirectory,minStartIntervalMs:0});
  const controller=new AbortController();
  await assert.rejects(acquirePhaseAProviderSlot({rootDirectory,minStartIntervalMs:0,signal:controller.signal,wait:async()=>controller.abort()}),{name:'AbortError'});
  await first();
  process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT='2';
  const secondRoot=path.join(path.dirname(rootDirectory),'slot-two');
  t.after(()=>rm(path.dirname(secondRoot),{recursive:true,force:true}));
  const a=await acquirePhaseAProviderSlot({rootDirectory:secondRoot,minStartIntervalMs:0});
  const b=await acquirePhaseAProviderSlot({rootDirectory:secondRoot,minStartIntervalMs:0});
  assert.equal((await stateFor(secondRoot)).leases.length,2);
  await a();await b();
});

test('live legacy owner.json remains exclusive until its old client releases it',async t=>{
  const rootDirectory=await tempRoot(t);
  await mkdir(rootDirectory);
  await writeFile(path.join(rootDirectory,'owner.json'),JSON.stringify({identity:'legacy-live',pid:process.pid,createdAt:Date.now()}));
  let waits=0;
  const release=await acquirePhaseAProviderSlot({rootDirectory,minStartIntervalMs:0,isAlive:pid=>pid===process.pid,wait:async()=>{waits+=1;await rm(rootDirectory,{recursive:true,force:true});}});
  assert.equal(waits,1);
  assert.equal(JSON.parse(await readFile(path.join(rootDirectory,'owner.json'),'utf8')).kind,'phase-a-provider-pool-v2');
  await release();
});

test('a dead pooled owner is reclaimed while live owners remain protected',async t=>{
  const rootDirectory=await tempRoot(t),now=Date.now();
  await mkdir(`${rootDirectory}.pool`,{recursive:true});
  await mkdir(rootDirectory,{recursive:true});
  await writeFile(path.join(rootDirectory,'owner.json'),JSON.stringify({identity:'dead-pool',pid:987654321,kind:'phase-a-provider-pool-v2'}));
  await writeFile(`${rootDirectory}.pool/state.json`,JSON.stringify({version:1,poolIdentity:'dead-pool',lastStartAt:now,lastDispatchAt:now,cooldownUntil:0,dispatchReservation:{identity:'dead-reservation',leaseIdentity:'dead-lease',pid:987654321,reservedAt:now},leases:[{identity:'dead-lease',pid:987654321,admittedAt:now,dispatchedAt:null}]}));
  const release=await acquirePhaseAProviderSlot({rootDirectory,minStartIntervalMs:0,isAlive:pid=>pid===process.pid});
  const state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,1);
  assert.notEqual(state.leases[0].identity,'dead-lease');
  assert.equal(state.dispatchReservation,null);
  assert.equal(JSON.parse(await readFile(path.join(rootDirectory,'owner.json'),'utf8')).pid,process.pid);
  await release();
});

test('separate processes share the two-call ceiling and start interval',async t=>{
  const rootDirectory=await tempRoot(t);
  const moduleUrl=pathToFileURL(path.resolve('src/phase-a-provider-slot.mjs')).href;
  const childCode=`import {acquirePhaseAProviderSlot} from ${JSON.stringify(moduleUrl)};\nconst release=await acquirePhaseAProviderSlot({rootDirectory:process.env.PHASE_A_TEST_SLOT,maxInFlight:2,minStartIntervalMs:75});\nconsole.log('READY');\nawait new Promise(resolve=>setTimeout(resolve,1500));\nawait release();`;
  const child=spawn(process.execPath,['--input-type=module','-e',childCode],{env:{...process.env,PHASE_A_TEST_SLOT:rootDirectory},stdio:['ignore','pipe','pipe']});
  let output='',stderr='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  const ready=new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('READY'))resolve();});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.once('error',reject);
    child.once('exit',code=>{if(code!==0)reject(new Error(`provider admission child exited ${code}: ${stderr}`));});
  });
  t.after(()=>{if(child.exitCode===null)child.kill('SIGTERM');});
  await ready;
  const firstAdmission=(await stateFor(rootDirectory)).leases[0].admittedAt;
  const second=await acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:75});
  const state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,2);
  const secondAdmission=state.leases.find(lease=>lease.pid===process.pid)?.admittedAt;
  assert.ok(secondAdmission-firstAdmission>=75);
  const controller=new AbortController();
  await assert.rejects(acquirePhaseAProviderSlot({rootDirectory,maxInFlight:2,minStartIntervalMs:75,signal:controller.signal,wait:async()=>controller.abort()}),{name:'AbortError'});
  await second();
  await once(child,'exit');
  assert.equal(child.exitCode,0,output+stderr);
});

test('provider response headers update the shared pool and a 429 is not retried',async t=>{
  const rootDirectory=await tempRoot(t);let fetchCount=0;
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{case:'mocked-429'},beforeDispatch:async()=>{}}, {
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment:'serviceroad-coproducer-luna',
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
    credential:{getToken:async()=>({token:'test-token'})},
    acquireSlot:options=>acquirePhaseAProviderSlot({...options,rootDirectory,maxInFlight:2,minStartIntervalMs:0}),
    fetchImpl:async()=>{fetchCount+=1;return{status:429,headers:new Headers({'retry-after-ms':'2500','x-ratelimit-limit-tokens':'100000','x-ratelimit-remaining-tokens':'0','x-ratelimit-reset-tokens':'7'}),json:async()=>({error:{message:'mock throttle'}})};}
  }),error=>error.details?.evidence?.httpStatus===429);
  assert.equal(fetchCount,1);
  const state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,0);
  assert.ok(state.cooldownUntil>Date.now()+5000);
});

test('dispatched network failure retains bounded transport evidence and releases its lease without retry',async t=>{
  const rootDirectory=await tempRoot(t);let fetchCount=0;
  const networkError=Object.assign(new TypeError('fetch failed at https://private.invalid with bearer secret'),{
    code:'UND_ERR_SOCKET',
    cause:Object.assign(new Error('socket reset; secret detail'),{code:'ECONNRESET'})
  });
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{case:'mocked-network-error'}}, {
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment:'serviceroad-coproducer-luna',
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
    credential:{getToken:async()=>({token:'test-token'})},
    acquireSlot:options=>acquirePhaseAProviderSlot({...options,rootDirectory,maxInFlight:2,minStartIntervalMs:0}),
    fetchImpl:async()=>{fetchCount+=1;throw networkError;}
  }),error=>{
    assert.equal(error.code,'composer_transport_failed');
    assert.equal(error.message,'The composer connection ended before a response was received.');
    assert.equal(error.cause,undefined);
    const evidence=error.details?.evidence;
    assert.equal(evidence?.outcome,'unknown');
    assert.ok(evidence?.dispatchedAt);
    assert.deepEqual(evidence?.transportError,{name:'TypeError',code:'UND_ERR_SOCKET',causeName:'Error',causeCode:'ECONNRESET'});
    const persisted=JSON.stringify({message:error.message,error:{code:error.code,details:error.details}});
    assert.doesNotMatch(persisted,/private\.invalid|bearer secret|secret detail|fetch failed|socket reset/);
    return true;
  });
  assert.equal(fetchCount,1);
  assert.equal((await stateFor(rootDirectory)).leases.length,0);
});

test('response-body transport failure retains headers and safe diagnostics without leaking its exception',async t=>{
  const rootDirectory=await tempRoot(t);let fetchCount=0;
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{case:'mocked-body-error'},stream:false},{
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
    credential:{getToken:async()=>({token:'test-token'})},
    acquireSlot:options=>acquirePhaseAProviderSlot({...options,rootDirectory,maxInFlight:2,minStartIntervalMs:0}),
    fetchImpl:async()=>{fetchCount+=1;return {status:200,headers:new Headers(),body:{async *[Symbol.asyncIterator](){yield new TextEncoder().encode('{"status":');throw Object.assign(new Error('secret body URL https://private.invalid'),{code:'UND_ERR_SOCKET'});}}};}
  }),error=>{
    assert.equal(error.code,'provider_response_interrupted');
    assert.equal(error.message,'The provider response could not be read completely. Its outcome remains unconfirmed.');
    assert.equal(error.details.evidence.httpStatus,200);
    assert.equal(error.details.evidence.outcome,'unknown');
    assert.equal(error.details.evidence.responseRead.complete,false);
    assert.equal(error.details.evidence.responseRead.receivedBytes,10);
    assert.equal(error.details.evidence.responseRead.partialText,'{"status":');
    assert.doesNotMatch(JSON.stringify({message:error.message,details:error.details}),/secret body|private\.invalid|test-token/);
    return true;
  });
  assert.equal(fetchCount,1);
  assert.equal((await stateFor(rootDirectory)).leases.length,0);
});

test('cancellation before dispatch releases the lease without an outbound request',async()=>{
  let fetchCount=0,releaseCount=0,markCount=0,cancelled=false;
  const release=async()=>{releaseCount+=1;};
  release.markDispatched=async({beforeDispatch}={})=>{markCount+=1;await new Promise(resolve=>setTimeout(resolve,5));cancelled=true;await beforeDispatch();};
  release.markDispatched.supportsFinalCheck=true;
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{case:'cancel-during-dispatch-gate'},beforeDispatch:async()=>{if(cancelled)throw Object.assign(new Error('cancelled during admission wait'),{code:'lease_lost'});}}, {
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment:'serviceroad-coproducer-luna',
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
    credential:{getToken:async()=>({token:'test-token'})},
    acquireSlot:async()=>release,
    fetchImpl:async()=>{fetchCount+=1;throw new Error('must not dispatch');}
  }),/cancelled/);
  assert.equal(fetchCount,0);
  assert.equal(markCount,1);
  assert.equal(releaseCount,1);
});

test('expired Azure token after admission refreshes once and still refuses an unusable token',async()=>{
  let fetchCount=0,tokenCalls=0,releaseCount=0;
  const release=async()=>{releaseCount+=1;};
  release.markDispatched=async()=>{};
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{case:'expired-token'}}, {
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment:'serviceroad-coproducer-luna',
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
    credential:{getToken:async()=>{tokenCalls+=1;return{token:'expired-test-token',expiresOnTimestamp:Date.now()-1};}},
    acquireSlot:async()=>release,
    fetchImpl:async()=>{fetchCount+=1;throw new Error('must not dispatch');}
  }),error=>error.code==='composer_credential_expired');
  assert.equal(tokenCalls,3);
  assert.equal(fetchCount,0);
  assert.equal(releaseCount,1);
});

test('an admission failure is recorded as not dispatched without requesting credentials or sending HTTP',async()=>{
  let sends=0,credentials=0;
  await assert.rejects(invokePhaseALuna({instructions:'Test admission only.',input:{}},{endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',acquireSlot:async()=>{throw Error('Admission wait interrupted');},credential:{getToken:async()=>{credentials++;return{token:'test-token'};}},fetchImpl:async()=>{sends++;}}),error=>error.code==='composer_admission_interrupted'&&error.details.evidence.outcome==='not_dispatched'&&!error.details.evidence.dispatchedAt);
  assert.equal(sends,0);assert.equal(credentials,0);
});

test('deployment mismatch clears a reserved admission lease without recording a dispatch',async t=>{
  const rootDirectory=await tempRoot(t);let checks=0,sends=0;
  await assert.rejects(invokePhaseALuna({instructions:'Test verification only.',input:{}},{
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',
    deployment:'serviceroad-coproducer-luna',
    credential:{getToken:async()=>({token:'test-token'})},
    acquireSlot:options=>acquirePhaseAProviderSlot({...options,rootDirectory,minStartIntervalMs:0}),
    verifyDeployment:async()=>{checks++;return{model:'other-model',checkedAt:Date.now()};},
    fetchImpl:async()=>{sends++;throw new Error('must not dispatch');}
  }),error=>error.code==='composer_model_mismatch'&&error.details.evidence.outcome==='not_dispatched');
  assert.equal(checks,1);assert.equal(sends,0);
  const state=await stateFor(rootDirectory);
  assert.equal(state.leases.length,0);
  assert.equal(state.dispatchReservation,null);
  assert.equal(state.lastDispatchAt,0);
});

// Match the existing capacity policy only in positive fixtures; unknown versions remain denied.
test('an unknown exact deployment version cannot dispatch or retain an admission lease',async()=>{
  let fetched=0,released=0;
  await assert.rejects(invokePhaseALuna({instructions:'Unknown version fixture',input:{}},{
    endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',
    credential:{getToken:async()=>({token:'fixture'})},acquireSlot:async()=>async()=>{released++;},
    verifyDeployment:async()=>({model:'gpt-6-luna',version:'unknown-test-version',checkedAt:Date.now()}),
    fetchImpl:async()=>{fetched++;throw Error('must not dispatch');}
  }),error=>error.details?.evidence?.outcome==='not_dispatched'&&error.details.evidence.requestCapacity?.failureReason==='model_capacity_unverified');
  assert.equal(fetched,0);assert.equal(released,1);
});
