import test from 'node:test';import assert from 'node:assert/strict';
import {createRendererJobTransport,ADMISSION_NAME} from '../src/renderer-job-transport.mjs';
import {pathsFor,hashBytes,hashJson,canonicalBytes,decodeJson,executionTemplate,evidenceBinding,validateManifest,boundedResponseBytes,RAW_LIMIT,PROTOCOL,ENGINE_DIGEST} from '../src/renderer-job-protocol.mjs';
import {config,input,memoryStore,armHarness,budget} from './renderer-job-fixtures.mjs';
function setup(){const c=config(),store=memoryStore(),arm=armHarness(c),financial=budget();const t=createRendererJobTransport(c,{store,credential:{getToken:async()=>({token:'offline-token-never-output'})},fetchImpl:arm.fetch,budget:financial});return {c,store,arm,financial,t};}
test('full request immutable dispatch, one Start and mandatory budget before Start',async()=>{const {t,arm,store,financial}=setup(),i=input();await t.dispatch(i);assert.equal(arm.starts,1);assert.equal(financial.reserves,1);assert.equal(financial.marks,1);const b=await store.read(pathsFor(i.identity).manifestName),m=validateManifest(b);assert.equal(m.providerRequestBody,i.providerRequestBody);assert.equal(arm.posted.containers[0].env.find(e=>e.name==='RENDERER_MANIFEST_SHA256').value,hashBytes(b));await t.dispatch(i);assert.equal(arm.starts,1);assert.equal(financial.reserves,1);});
test('lost Start ACK retains global slot and never replays, exact list recovers',async()=>{const {t,arm,store}=setup(),i=input();arm.lost=true;assert.equal((await t.dispatch(i)).status,'outcome_unknown');assert.ok(decodeJson((await store.readVersioned(ADMISSION_NAME)).bytes).owner);await t.dispatch(i);assert.equal(arm.starts,1);const recovered=await t.reconcile(i);assert.equal(recovered.executionName,arm.name);assert.equal(recovered.slotReleased,false);assert.equal(arm.starts,1);});
test('foreign legacy/whole-source owners block renderer without mutation',async()=>{for(const protocol of ['legacy','whole-source']){const {t,arm,store}=setup();const foreign={schemaVersion:1,transport:'azure-containerapps-job-blob-v1',owner:{identity:{protocol},claimNonce:'foreign'}};store.set(ADMISSION_NAME,foreign);const v=await t.dispatch(input());assert.equal(v.status,'not_dispatched');assert.equal(v.failureCode,'RENDERER_JOB_BUSY');assert.equal(v.retryable,true);assert.equal(arm.starts,0);assert.equal(await store.read(pathsFor(input().identity).manifestName),null,'a busy slot writes no manifest');assert.deepEqual(decodeJson(await store.read(ADMISSION_NAME)),foreign);}});
test('renderer occupied envelope is rejected by unchanged legacy admission semantics',async()=>{const {t,store}=setup();await t.dispatch(input());const slot=decodeJson(await store.read(ADMISSION_NAME));assert.equal(slot.transport,'azure-containerapps-job-blob-v1');assert.equal(slot.owner.protocol,PROTOCOL);assert.notEqual(slot.owner,null);assert.notEqual(slot.owner.identity.refId,'invented-transcription-reference');});
test('renderer race admits exactly one shared slot owner',async()=>{const {t,arm}=setup();await Promise.all([t.dispatch(input()),t.dispatch(input())]);assert.equal(arm.starts,1);});
test('changed shared Job identity/config rejects before spend',async()=>{const {c,store,arm,financial}=setup();c.reviewedJob.configuration.replicaRetryLimit=1;const t=createRendererJobTransport(config(),{store,credential:{getToken:async()=>({token:'x'})},fetchImpl:arm.fetch,budget:financial});await assert.rejects(t.dispatch(input()),{code:'RENDERER_JOB_TEMPLATE_MISMATCH'});assert.equal(financial.reserves,0);assert.equal(arm.starts,0);});
test('wrong worker image/terminal hash never returns response or releases slot',async()=>{const {t,store,arm}=setup(),i=input();await t.dispatch(i);const b=await store.read(pathsFor(i.identity).manifestName),m=decodeJson(b);store.set(`${pathsFor(i.identity).evidence}/worker_started.json`,{...evidenceBinding(m,hashBytes(b),arm.name),imageDigest:ENGINE_DIGEST});await assert.rejects(t.observe(i),{code:'RENDERER_JOB_INTEGRITY'});assert.ok(decodeJson(await store.read(ADMISSION_NAME)).owner);});
test('stop ACK alone is not terminal, exact cancel is one-shot',async()=>{const {t,store,arm}=setup(),i=input();await t.dispatch(i);await t.cancel(i);await t.cancel(i);assert.equal(arm.stops,1);assert.ok(decodeJson(await store.read(ADMISSION_NAME)).owner);arm.state='Stopped';assert.equal((await t.reconcile(i)).released,true);assert.equal(decodeJson(await store.read(ADMISSION_NAME)).owner,null);assert.equal((await t.observe(i)).costReservationPending,true);});
test('terminal raw alone does not prove ARM terminal or release financial reservation',async()=>{const {t,store,arm}=setup(),i=input();await t.dispatch(i);const b=await store.read(pathsFor(i.identity).manifestName),m=decodeJson(b),raw=Buffer.from('{}');store.set(`${pathsFor(i.identity).evidence}/raw_response.json`,raw);store.set(`${pathsFor(i.identity).evidence}/terminal.json`,{...evidenceBinding(m,hashBytes(b),arm.name),outcome:'succeeded',progress:{inferencePosted:true,responseRetained:true},rawResponse:{sha256:hashBytes(raw),bytes:raw.length,httpStatus:200,contentType:'application/json',complete:true}});assert.equal(await t.retainedResponse(i),null);assert.equal((await t.reconcile(i)).released,false);arm.state='Succeeded';assert.equal((await t.retainedResponse(i)).bytes.toString(),'{}');await t.reconcile(i);assert.equal((await t.observe(i)).costReservationPending,true);});
test('96MiB+1 rejected incrementally, stalled reader aborts',async()=>{let cancelled=false;const response={headers:new Headers(),body:new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024));},cancel(){cancelled=true;}})};await assert.rejects(boundedResponseBytes(response,1023),{code:'RENDERER_RESPONSE_LIMIT'});assert.equal(cancelled,true);const abort=new AbortController();const p=boundedResponseBytes({headers:new Headers(),body:new ReadableStream({})},RAW_LIMIT,abort.signal);setTimeout(()=>abort.abort(),10);await assert.rejects(p);});

test('existing request identity rejects different full wire bytes without replay',async()=>{const {t,arm}=setup(),i=input();await t.dispatch(i);const changed=JSON.parse(i.providerRequestBody);changed.request.lyrics+=' never approved';changed.submitted_request_sha256=hashBytes(JSON.stringify({model:changed.model,client_generation_id:changed.client_generation_id,request:changed.request}));await assert.rejects(t.dispatch({...i,providerRequestBody:JSON.stringify(changed)}));assert.equal(arm.starts,1);});
test('fixed worker client identity cannot be replaced',()=>{const c=config();c.clientId='22222222-2222-4222-8222-222222222222';assert.throws(()=>createRendererJobTransport(c,{}));});
test('abort remains bounded when read and cancellation never resolve',async()=>{const c=new AbortController(),body={getReader:()=>({read:()=>new Promise(()=>{}),cancel:()=>new Promise(()=>{}),releaseLock(){}})};const p=boundedResponseBytes({headers:new Headers(),body},RAW_LIMIT,c.signal);c.abort(Error('deadline'));await assert.rejects(p,/deadline/);});

test('observation failure after Start cannot be reported as definitely not dispatched',async()=>{const {t,store,arm}=setup(),i=input(),read=store.read.bind(store);store.read=async(name,options)=>{if(arm.starts&&name.endsWith('/worker_started.json'))throw Error('lost Blob read');return read(name,options);};await assert.rejects(t.dispatch(i),error=>error.inferencePosted===true);assert.equal(arm.starts,1);await assert.rejects(t.dispatch(i),error=>error.inferencePosted===true);assert.equal(arm.starts,1);});

test('a renderer waits for a busy shared GPU slot, then starts exactly once (nothing spent while waiting)',async()=>{
  const {createRendererJobProvider}=await import('../src/renderer-job-provider.mjs');
  const views=[{status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true},{status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true},{status:'not_started',failureCode:'stop-here'}];
  let dispatches=0,waits=0,dispatched=null;
  const transport={dispatch:async()=>views[dispatches++],reconcile:async()=>({}),observe:async()=>({})};
  const provider=createRendererJobProvider({transport,wait:async()=>{waits++;},pollMs:1});
  await assert.rejects(provider.render({}, {onDispatch:view=>{dispatched=view;}}),{code:'stop-here'});
  assert.equal(dispatches,3);assert.equal(waits,2);assert.equal(dispatched.failureCode,'stop-here','only the real dispatch is reported');
});
test('a slot that stays busy past the wait gives up without any inference',async()=>{
  const {createRendererJobProvider}=await import('../src/renderer-job-provider.mjs');
  let clock=0;const transport={dispatch:async()=>({status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true})};
  const provider=createRendererJobProvider({transport,wait:async()=>{clock+=60000;},pollMs:1,busyWaitMs:5*60000,now:()=>clock});
  await assert.rejects(provider.render({}),error=>error.code==='RENDERER_JOB_BUSY'&&error.inferencePosted===false);
});

test('a stop requested while waiting for the slot prevents the next dispatch',async()=>{
  const {createRendererJobProvider}=await import('../src/renderer-job-provider.mjs');
  const abort=new AbortController();let dispatches=0;
  const transport={dispatch:async()=>{dispatches++;return {status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true};}};
  const provider=createRendererJobProvider({transport,wait:async()=>{abort.abort();},pollMs:1});
  await assert.rejects(provider.render({},{signal:abort.signal}));
  assert.equal(dispatches,1,'no dispatch after the stop');
});

test('waiting for the slot does not use up the Start-recovery window',async()=>{
  const {createRendererJobProvider}=await import('../src/renderer-job-provider.mjs');
  const realNow=Date.now;let fake=realNow();Date.now=()=>fake;
  try{
    let dispatches=0,observes=0;
    const transport={dispatch:async()=>++dispatches<3?{status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true}:{status:'outcome_unknown'},
      reconcile:async()=>({}),observe:async()=>{observes++;return {status:'not_started',failureCode:'stop-here'};}};
    const provider=createRendererJobProvider({transport,wait:async()=>{fake+=125000;},pollMs:1,now:()=>fake});
    await assert.rejects(provider.render({}),{code:'stop-here'});
    assert.equal(observes,1,'a lost Start acknowledgement still gets reconciliation polling');
  }finally{Date.now=realNow;}
});
