import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { executeWorker, readWorkerConfig, startEngine, engineEnvironment, boundedResponseBytes, supervisorBudget, ORIGIN, REQUEST_PATH } from '../runtime.mjs';
import { engineLaunch } from '../engine-launch.mjs';
import { ENGINE_DIGEST, RAW_LIMIT, hashBytes, evidenceBinding } from '../../../../services/control-plane/src/renderer-job-protocol.mjs';
import { fixture } from './fixture.mjs';

test('runtime config uses exact 1800/75/180 pins and engine environment never spoofs HTTP revision or leaks identity credentials',()=>{
  const f=fixture();assert.equal(f.config.hardMs,1800000);assert.equal(f.config.retentionMs,75000);assert.equal(f.config.startupMs,180000);
  assert.deepEqual(engineEnvironment({PATH:'/usr/bin',CONTAINER_APP_REVISION:'receipt0924',AZURE_CLIENT_SECRET:'private',NODE_OPTIONS:'unsafe',SERVICE_ROAD_IMAGE_DIGEST:'wrong'}),{PATH:'/usr/bin',SERVICE_ROAD_IMAGE_DIGEST:ENGINE_DIGEST});
  const env={...f.env,RENDERER_MANIFEST_NAME:f.config.manifestName,RENDERER_MANIFEST_SHA256:f.config.manifestSha256,CONTAINER_APP_JOB_NAME:'sr-transcription-t4',CONTAINER_APP_JOB_EXECUTION_NAME:f.config.executionName};
  for(const patch of [{RENDERER_HARD_TIMEOUT_SECONDS:'1801'},{RENDERER_RETENTION_GRACE_SECONDS:'74'},{RENDERER_STARTUP_TIMEOUT_SECONDS:'181'},{RENDERER_IMAGE_DIGEST:ENGINE_DIGEST},{CONTAINER_APP_JOB_EXECUTION_NAME:'foreign-execution'},{RENDERER_MANAGED_IDENTITY_CLIENT_ID:'99999999-9999-4999-8999-999999999999'}])assert.throws(()=>readWorkerConfig({...env,...patch}));
});
test('fixed launch requires qualified manifest and actual mount/files; no guessed executable runs',async()=>{
  assert.throws(engineLaunch,{code:'RENDERER_ENGINE_UNVERIFIED'});
  let spawns=0;await assert.rejects(startEngine({config:{startupMs:10},spawnImpl:()=>spawns++}),{code:'RENDERER_ENGINE_UNVERIFIED'});assert.equal(spawns,0);
  const f=fixture();const result=await executeWorker({...f.args(),start:args=>startEngine({...args,verifyFiles:async()=>{throw Object.assign(Error('unavailable mount'),{code:'RENDERER_MODEL_MOUNT'});}})});assert.equal(result.code,'RENDERER_MODEL_MOUNT');assert.equal(f.terminal().progress.inferencePosted,false);assert.equal(f.stats().postCount,0);
});
test('claim precedes engine/model startup; one untouched loopback POST; raw bytes read back before terminal success',async()=>{
  const f=fixture(), result=await executeWorker(f.args());assert.equal(result.exitCode,0);assert.deepEqual(f.stats(),{postCount:1,starts:1,stops:1});
  const started=f.events.findIndex(e=>e[0]==='create'&&e[1].endsWith('/worker_started.json')), engine=f.events.findIndex(e=>e[0]==='start');assert.ok(started<engine);
  const call=f.events.find(e=>e[0]==='fetch');assert.equal(call[1],ORIGIN+REQUEST_PATH);assert.equal(call[2].body,f.manifest.providerRequestBody);assert.equal(call[2].method,'POST');assert.equal(call[2].redirect,'error');
  assert.deepEqual(f.state.get(`${f.names.evidence}/raw_response.json`),f.responseBytes);
  const terminal=f.terminal();assert.equal(terminal.outcome,'succeeded');assert.equal(terminal.rawResponse.sha256,hashBytes(f.responseBytes));assert.equal(terminal.rawResponse.bytes,f.responseBytes.length);assert.equal(terminal.retryPermitted,false);
  for(const [key,value]of Object.entries(evidenceBinding(f.manifest,f.config.manifestSha256,f.config.executionName)))assert.deepEqual(terminal[key],value);
  assert.equal(f.events.filter(e=>e[0]==='create'&&e[1].endsWith('/raw_response.json')).length,1);
  const rawRead=f.events.findIndex(e=>e[0]==='read'&&e[1].endsWith('/raw_response.json')), terminalWrite=f.events.findIndex(e=>e[0]==='create'&&e[1].endsWith('/terminal.json'));assert.ok(rawRead<terminalWrite);
});
test('duplicate claim never starts another engine or inference',async()=>{
  const f=fixture();await executeWorker(f.args());const again=await executeWorker(f.args());assert.equal(again.exitCode,1);assert.equal(again.claimOwned,false);assert.deepEqual(f.stats(),{postCount:1,starts:1,stops:1});assert.equal(f.terminal().outcome,'succeeded');
});
test('lost claim ACK is exact-read reconciled, not replayed and never owns inference',async()=>{
  const f=fixture(),create=f.store.create;f.store.create=async(name,bytes)=>{const value=await create(name,bytes);if(name.endsWith('/worker_started.json'))throw Object.assign(Error('uncertain'),{outcome:'unknown'});return value;};
  const result=await executeWorker(f.args());assert.equal(result.code,'RENDERER_CLAIM_UNKNOWN');assert.equal(result.claimOwned,false);assert.equal(f.stats().starts,0);assert.equal(f.state.has(`${f.names.evidence}/terminal.json`),false);assert.equal(f.events.filter(e=>e[0]==='create'&&e[1].endsWith('/worker_started.json')).length,1);
});
test('denied claim is never recovered with a read or retried',async()=>{
  const f=fixture(),create=f.store.create;f.store.create=async(name,bytes)=>{if(name.endsWith('/worker_started.json')){f.events.push(['denied',name]);throw Object.assign(Error('private'),{code:'RENDERER_STORAGE',outcome:'denied'});}return create(name,bytes);};
  const result=await executeWorker(f.args());assert.equal(result.code,'RENDERER_STORAGE');assert.equal(f.stats().starts,0);assert.equal(f.events.filter(e=>e[0]==='read'&&e[1].endsWith('/worker_started.json')).length,0);
});
test('pre-start cancellation validates the full exact binding and never initializes model',async()=>{
  const f=fixture();f.state.set(`${f.names.dispatch}/cancel_requested.json`,f.cancel());const result=await executeWorker(f.args());assert.equal(result.outcome,'cancelled');assert.equal(f.stats().starts,0);assert.equal(f.terminal().progress.claimed,true);assert.equal(f.terminal().progress.inferencePosted,false);
  for(const field of ['schemaVersion','protocol','identity','claimNonce','manifestSha256','providerRequestSha256','jobResourceId','imageDigest','runtimeCommit']){
    const g=fixture(),bad=JSON.parse(g.cancel());bad[field]=null;g.state.set(`${g.names.dispatch}/cancel_requested.json`,Buffer.from(JSON.stringify(bad)));const r=await executeWorker(g.args());assert.equal(r.outcome,'failed');assert.equal(g.stats().starts,0);
  }
});
test('cancel marker during pending POST stops engine, retains truthful incomplete progress and never replays',async()=>{
  const f=fixture();let posts=0;const result=await executeWorker({...f.args(),fetchImpl:async()=>{posts++;f.state.set(`${f.names.dispatch}/cancel_requested.json`,f.cancel());return new Promise(()=>{});}});
  assert.equal(posts,1);assert.equal(result.outcome,'cancelled');assert.equal(f.stats().stops,1);assert.equal(f.terminal().progress.inferencePosted,true);assert.equal(f.terminal().progress.responseReceived,false);assert.equal(f.state.has(`${f.names.evidence}/raw_response.json`),false);
});
test('deadline aborts stalled fetch, stops owned engine, and preserves failure in reserve',async()=>{
  const f=fixture();let posts=0;const began=performance.now();const result=await executeWorker({...f.args(),budgetMs:30,fetchImpl:async()=>{posts++;return new Promise(()=>{});}});
  assert.equal(result.outcome,'deadline_exceeded');assert.equal(result.code,'RENDERER_DEADLINE');assert.equal(posts,1);assert.equal(f.stats().stops,1);assert.ok(performance.now()-began<500);assert.equal(f.terminal().progress.inferencePosted,true);assert.equal(f.terminal().rawResponse,undefined);
});
test('external termination aborts POST but never falsely claims provider cancellation or output success',async()=>{
  const f=fixture(),c=new AbortController();const result=await executeWorker({...f.args(),signal:c.signal,fetchImpl:async()=>{queueMicrotask(()=>c.abort());return new Promise(()=>{});}});
  assert.equal(result.outcome,'cancelled');assert.equal(result.code,'RENDERER_TERMINATION_REQUESTED');assert.equal(f.terminal().progress.responseReceived,false);
  const runtime=JSON.parse(f.state.get(`${f.names.evidence}/runtime_${hashBytes(f.config.executionName)}.json`));assert.equal(runtime.inferenceOutcome,'unknown');assert.equal(runtime.retryPermitted,false);
});
test('raw retention readback mismatch cannot become success; no second POST or overwrite',async()=>{
  const f=fixture(),read=f.store.read;f.store.read=async(name,...args)=>name.endsWith('/raw_response.json')?Buffer.from('corrupted'):read(name,...args);
  const result=await executeWorker(f.args());assert.equal(result.exitCode,1);assert.equal(f.terminal().outcome,'failed');assert.equal(f.terminal().progress.responseRetained,false);assert.equal(f.stats().postCount,1);
});
test('uncertain complete raw put reconciles exact bytes without another write',async()=>{
  const f=fixture(),create=f.store.create;f.store.create=async(name,bytes)=>{const r=await create(name,bytes);if(name.endsWith('/raw_response.json'))throw Object.assign(Error('uncertain'),{outcome:'unknown'});return r;};
  const result=await executeWorker(f.args());assert.equal(result.exitCode,0);assert.equal(f.events.filter(e=>e[0]==='create'&&e[1].endsWith('/raw_response.json')).length,1);assert.equal(f.stats().postCount,1);
});
test('non-JSON, HTTP failure and unsupported outputs retain complete bytes but cannot succeed',async()=>{
  for(const [body,status,contentType]of [['not json',200,'application/json'],['{"error":"failed"}',500,'application/json'],['{"audio":"a","artifacts":[{}],"outputs":[]}',200,'application/json'],['{"audio":"a","artifacts":[{}]}',200,'text/plain']]){
    const f=fixture();const result=await executeWorker({...f.args(),fetchImpl:async()=>new Response(body,{status,headers:{'content-type':contentType}})});assert.equal(result.exitCode,1);assert.equal(f.terminal().outcome,'failed');assert.equal(f.terminal().progress.responseRetained,true);assert.equal(f.state.get(`${f.names.evidence}/raw_response.json`).toString(),body);
  }
});
test('manifest hash and full provider binding are verified before any write or engine startup',async()=>{
  const f=fixture();f.state.set(f.names.manifestName,Buffer.from(f.manifestBytes.toString().replace('unaltered','altered!!')));const result=await executeWorker(f.args());assert.equal(result.exitCode,1);assert.equal(f.stats().starts,0);assert.equal(f.events.filter(e=>e[0]==='create').length,0);
});
test('stream uses running digest and rejects 96MiB+1 without returning a cropped prefix',async()=>{
  const raw=Buffer.from('unchanged complete bytes'),response=new Response(new ReadableStream({start(c){c.enqueue(raw.subarray(0,7));c.enqueue(raw.subarray(7));c.close();}}));
  const result=await boundedResponseBytes(response);assert.deepEqual(result.bytes,raw);assert.equal(result.sha256,hashBytes(raw));
  let cancelled=false;const oversized=new Response(new ReadableStream({start(c){c.enqueue(Buffer.alloc(RAW_LIMIT));c.enqueue(Buffer.from('x'));},cancel(){cancelled=true;}}));
  await assert.rejects(boundedResponseBytes(oversized),{code:'RENDERER_RESPONSE_LIMIT'});assert.equal(cancelled,true);
});
test('declared overflow is cancelled before reading and stalled stream responds to abort',async()=>{
  let cancelled=false;const r=new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{'content-length':String(RAW_LIMIT+1)}});await assert.rejects(boundedResponseBytes(r),{code:'RENDERER_RESPONSE_LIMIT'});assert.equal(cancelled,true);
  const c=new AbortController(),stall=new Response(new ReadableStream({}));const pending=boundedResponseBytes(stall,{signal:c.signal});c.abort();await assert.rejects(pending);
  await assert.rejects(boundedResponseBytes(new Response('xx',{headers:{'content-length':'3'}})),{code:'RENDERER_RESPONSE_INVALID'});
});
test('engine startup is bounded, never restarted, no shell/detach and exact fixed args/environment',async()=>{
  let spawns=0,kills=[],options,argv;
  const child=new EventEmitter();child.kill=s=>{kills.push(s);queueMicrotask(()=>child.emit('exit',0));};
  const launch=()=>({qualified:true,engineImageDigest:ENGINE_DIGEST,origin:ORIGIN,requestPath:REQUEST_PATH,executable:'/verified/engine',argv:['server','--config','/verified/loopback.json'],probe:async()=>{throw Object.assign(Error('not ready'),{code:'RENDERER_NOT_READY'});}});
  await assert.rejects(startEngine({config:{startupMs:20},launch,verifyFiles:async()=>({fileIntegrity:{},verifyUnchanged:async()=>{}}),spawnImpl:(_exe,a,o)=>{spawns++;argv=a;options=o;return child;},env:{CONTAINER_APP_REVISION:'wrong',PATH:'/usr/bin'}}),{code:'RENDERER_STARTUP_TIMEOUT'});
  assert.equal(spawns,1);assert.deepEqual(argv,launch().argv);assert.equal(options.shell,false);assert.equal(options.detached,false);assert.equal(options.stdio,'ignore');assert.equal(options.env.CONTAINER_APP_REVISION,undefined);assert.ok(kills.includes('SIGTERM'));
});

test('absolute supervisor clock cannot be extended and retains deadline reason separately from SIGTERM',async()=>{
  const now=10000000000000n;
  assert.deepEqual(supervisorBudget({RENDERER_INTERNAL_BUDGET_MS:'1500',RENDERER_INTERNAL_SOFT_DEADLINE_NS:String(now+1000000000n)},now),{deadlineNs:now+1000000000n,expired:false,budgetMs:1000});
  assert.equal(supervisorBudget({RENDERER_INTERNAL_BUDGET_MS:'1500',RENDERER_INTERNAL_SOFT_DEADLINE_NS:String(now-1n)},now).expired,true);
  for(const value of ['','0','-1','x',String(now+1725000000001n)])assert.throws(()=>supervisorBudget({RENDERER_INTERNAL_BUDGET_MS:'1500',RENDERER_INTERNAL_SOFT_DEADLINE_NS:value},now));
  const f=fixture(),c=new AbortController();const result=await executeWorker({...f.args(),signal:c.signal,fetchImpl:async()=>{queueMicrotask(()=>c.abort(Object.assign(Error('deadline'),{code:'RENDERER_DEADLINE',supervisorSignal:'SIGTERM',deadlineReason:'supervisor_soft_deadline'})));return new Promise(()=>{});}});
  assert.equal(result.outcome,'deadline_exceeded');assert.equal(f.terminal().supervisorSignal,'SIGTERM');assert.equal(f.terminal().deadlineReason,'supervisor_soft_deadline');
});

test('spawned engine remains truthful progress when readiness fails before first POST',async()=>{
  const f=fixture();const result=await executeWorker({...f.args(),start:async({onSpawn})=>{onSpawn();throw Object.assign(Error('readiness timeout'),{code:'RENDERER_STARTUP_TIMEOUT'});}});
  assert.equal(result.exitCode,1);assert.equal(f.terminal().progress.engineLaunchAttempted,true);assert.equal(f.terminal().progress.engineStarted,true);assert.equal(f.terminal().progress.engineReady,false);assert.equal(f.terminal().progress.inferencePosted,false);assert.equal(f.terminal().code,'RENDERER_STARTUP_TIMEOUT');
});

test('readiness cannot POST inference, redirect, or contact a non-loopback server',async()=>{
  for(const [url,options]of [[ORIGIN+REQUEST_PATH,{method:'POST'}],[ORIGIN+'/health',{method:'POST'}],['https://external.example/health',{}],[ORIGIN+'/health',{method:'GET',body:'x'}]]){
    let calls=0;const child=new EventEmitter();child.kill=()=>queueMicrotask(()=>child.emit('exit',0));
    const launch=()=>({qualified:true,engineImageDigest:ENGINE_DIGEST,origin:ORIGIN,requestPath:REQUEST_PATH,executable:'/verified/engine',argv:[],probe:({fetchImpl})=>fetchImpl(url,options)});
    await assert.rejects(startEngine({config:{startupMs:100},launch,verifyFiles:async()=>({fileIntegrity:{},verifyUnchanged:async()=>{}}),spawnImpl:()=>child,fetchImpl:()=>{calls++;}}),{code:'RENDERER_ENGINE_CONFIG'});assert.equal(calls,0);
  }
});
