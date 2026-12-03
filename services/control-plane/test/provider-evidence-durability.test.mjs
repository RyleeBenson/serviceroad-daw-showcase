import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {createPlanningEvidenceStore} from '../src/planning-evidence-store.mjs';
import {PROVIDER_EVIDENCE_MAX_BYTES,providerEvidenceName} from '../src/provider-evidence-backend.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {blobEvidenceFixture} from './helpers/blob-evidence-fixture.mjs';
import {makeCompositionUnknownStreamRecoveryFixture,persistAndClaimUnknownStreamFixtureDecision,attachCompletedUnknownStreamFixtureRetry,unknownStreamFixtureHash as hash} from './helpers/composition-unknown-stream-recovery-fixture.mjs';
const runId=randomUUID(),attemptId=randomUUID();
const request={runId,attemptId,eventType:'completed',payload:{output:{notes:[60]},evidence:{status:'completed',output:[{text:' exact\nresponse '} ]}}};
const envelope=input=>({schemaVersion:1,runId:input.runId,attemptId:input.attemptId,eventType:input.eventType,payload:input.payload,payloadSha256:sha256Hex(stableJson(input.payload))});
const name=input=>providerEvidenceName({namespace:'composition-provider-evidence',...input});
const store=(fixture,options={})=>createCompositionEvidenceStore({production:true,blobStore:fixture.blobStore,historicalReader:async()=>[],...options});
async function emptyRoot(t){const root=await mkdtemp(path.join(os.tmpdir(),'sr-durable-evidence-'));t.after(()=>rm(root,{force:true,recursive:true}));return root;}

test('production receipts survive replacement with an empty local directory and unavailable SQL',async t=>{
  const fixture=blobEvidenceFixture(),rootA=await emptyRoot(t),rootB=await emptyRoot(t);
  await store(fixture,{rootDirectory:rootA}).append(request);
  let sql=0;
  const reopened=store(fixture,{rootDirectory:rootB,historicalReader:async()=>{sql++;throw Error('SQL outage');}});
  assert.deepEqual(await reopened.recover(request),request.payload);assert.equal(sql,0);
  assert.deepEqual(await readdir(rootA),[]);assert.deepEqual(await readdir(rootB),[]);
  assert.deepEqual(JSON.parse(fixture.blobs.get(name(request))),envelope(request));
  assert(fixture.calls.download.every(call=>call.offset===0&&call.count===PROVIDER_EVIDENCE_MAX_BYTES+1));
});

test('immutable Blob duplicates are idempotent; concurrent identical creation cannot overwrite, conflicts fail',async()=>{
  const fixture=blobEvidenceFixture(),a=store(fixture),b=store(fixture);
  await Promise.all([a.append(request),b.append(request)]);await b.append(request);
  await assert.rejects(b.append({...request,payload:{changed:true}}),/different content/);
  assert.deepEqual(await a.recover(request),request.payload);
  fixture.blobStore.putBuffer=async()=>{throw Object.assign(Error('exists'),{statusCode:409,code:'BlobAlreadyExists'});};
  await store(fixture).append(request);
});

test('dedicated producer failure receipt uses an immutable verified slot separate from worker diagnostics',async()=>{
  const fixture=blobEvidenceFixture(),options={namespace:'production-provider-evidence',historicalReader:null},producer=store(fixture,options);
  const diagnostic={runId,attemptId,eventType:'failed',payload:{phase:'preflight',failure:{code:'production_lease_lost'}}};
  const failure={runId,attemptId,eventType:'provider_failure',payload:{phase:'dispatch',responseBinding:{requestReceiptHash:sha256Hex('fixture-started')},providerEvidence:{httpStatus:400}}};
  await producer.append(diagnostic);await producer.append(failure);
  const reopened=store(fixture,options);
  assert.deepEqual((await reopened.readEvent(failure)).payload,failure.payload);
  assert.deepEqual((await reopened.readEvent(diagnostic)).payload,diagnostic.payload);
  assert.notEqual(providerEvidenceName({...options,...failure}),providerEvidenceName({...options,...diagnostic}));
  await assert.rejects(producer.append({...failure,payload:{different:'provider return'}}),/different content/);
  const retainedName=providerEvidenceName({...options,...failure}),retained=JSON.parse(fixture.blobs.get(retainedName));
  retained.payload.providerEvidence.httpStatus=200;fixture.blobs.set(retainedName,Buffer.from(stableJson(retained)));
  await assert.rejects(reopened.readEvent(failure),/integrity check/);
  assert.throws(()=>providerEvidenceName({...options,...failure,eventType:'../provider_failure'}),/Unsupported/);
});

test('durable reader rejects identity, event, envelope and payload tampering rather than using SQL to hide it',async()=>{
  for(const mutate of [r=>r.runId=randomUUID(),r=>r.attemptId=randomUUID(),r=>r.eventType='failed',r=>r.schemaVersion=2,r=>r.payload.output.notes[0]=61,r=>r.payloadSha256=r.payloadSha256.toUpperCase()]){
    const fixture=blobEvidenceFixture();let sql=0;const saved=envelope(structuredClone(request));mutate(saved);
    fixture.blobs.set(name(request),Buffer.from(stableJson(saved)));
    await assert.rejects(store(fixture,{historicalReader:async()=>{sql++;return[];}}).readEvent(request),/integrity check/);assert.equal(sql,0);
  }
  for(const invalid of ['../../escape','11111111-1111-0111-8111-111111111111',''])await assert.rejects(store(blobEvidenceFixture()).append({...request,attemptId:invalid}),/UUID/);
});

test('production never uses existing local receipts on Blob service or configuration failures',async t=>{
  const rootDirectory=await emptyRoot(t);
  await createCompositionEvidenceStore({production:false,rootDirectory}).append(request);
  for(const error of [Object.assign(Error('denied'),{statusCode:403,code:'AuthorizationPermissionMismatch'}),Object.assign(Error('missing container'),{statusCode:404,code:'ContainerNotFound'}),Error('Blob unavailable')]){
    const fixture=blobEvidenceFixture();fixture.blobStore.downloadBlob=async()=>{throw error;};fixture.blobStore.putBuffer=async()=>{throw error;};
    const production=store(fixture,{rootDirectory});await assert.rejects(production.recover(request),e=>e===error);await assert.rejects(production.append(request),e=>e===error);
  }
  assert.deepEqual(await createCompositionEvidenceStore({production:false,rootDirectory}).recover(request),request.payload);
});

test('bounded Blob reads reject large, truncated, missing, non-binary and invalid UTF-8 bodies',async()=>{
  for(const response of [
    ()=>({contentLength:1025,readableStreamBody:Readable.from([Buffer.alloc(1025)])}),
    ()=>({readableStreamBody:Readable.from([Buffer.alloc(600),Buffer.alloc(600)])}),
    ()=>({contentLength:10,readableStreamBody:Readable.from([Buffer.from('{}')])}),
    ()=>({contentLength:2,contentRange:'bytes 0-1/99999',readableStreamBody:Readable.from([Buffer.from('{}')])}),
    ()=>({readableStreamBody:Readable.from(['not bytes'])}),
    ()=>({contentLength:2,readableStreamBody:Readable.from([Buffer.from([0xc3,0x28])])}),
    ()=>({contentLength:2})
  ]){
    const fixture=blobEvidenceFixture();fixture.blobStore.downloadBlob=async()=>response();
    await assert.rejects(store(fixture,{maxBytes:1024}).readEvent(request));
  }
  await assert.rejects(store(blobEvidenceFixture(),{maxBytes:1024}).append({...request,payload:{large:'x'.repeat(1024)}}),/bounded storage limit/);
});

test('authenticated historical events hydrate immutable Blob receipts, with rejection published first',async()=>{
  const fixture=blobEvidenceFixture(),rejected=envelope({...request,eventType:'validation_failed',payload:{error:{message:'Historical rejection'}}});
  let reads=0;
  const current=store(fixture,{historicalReader:async()=>{reads++;return[envelope(request),rejected];}});
  assert.equal(await current.recover(request),null);assert.equal(reads,1);
  assert.equal(fixture.calls.put[0].name,name({...request,eventType:'validation_failed'}));
  assert.deepEqual(await current.readCompleted(request),request.payload);
  const reopened=store(fixture,{historicalReader:async()=>{throw Error('SQL unavailable');}});
  assert.equal(await reopened.recover(request),null);assert.deepEqual(await reopened.readEvent({...request,eventType:'validation_failed'}),rejected);
});

test('a failure to hydrate the historical tombstone never exposes the completed candidate',async()=>{
  const fixture=blobEvidenceFixture(),rejected=envelope({...request,eventType:'validation_failed',payload:{error:'rejected'}});
  fixture.blobStore.putBuffer=async()=>{throw Error('durable write unavailable');};
  await assert.rejects(store(fixture,{historicalReader:async()=>[envelope(request),rejected]}).recover(request),/durable write unavailable/);
  assert.equal(fixture.blobs.size,0);
});

test('missing, ambiguous, mismatched and unreadable historical evidence fails closed without fabricating receipts',async()=>{
  const fixture=blobEvidenceFixture();assert.equal(await store(fixture).readEvent(request),null);assert.equal(fixture.blobs.size,0);
  const wrong=envelope({...request,runId:randomUUID()});
  for(const receipts of [[envelope(request),envelope(request)],[wrong],[{...envelope(request),payloadSha256:'0'.repeat(64)}],null]){
    const f=blobEvidenceFixture();await assert.rejects(store(f,{historicalReader:async()=>receipts}).readEvent(request));assert.equal(f.blobs.size,0);
  }
  await assert.rejects(store(fixture,{historicalReader:async()=>{throw Error('SQL proof mismatch');}}).recover(request),/SQL proof mismatch/);
});

test('planning and composition preserve distinct receipt namespaces and exact request binding after replacement',async t=>{
  const f=blobEvidenceFixture(),rootDirectory=await emptyRoot(t),baseRevisionId=randomUUID(),brief=' Exact brief\r\n';
  const planningInput={style:'Open',writeOriginalLyrics:true},input={songId:runId,requestId:attemptId,baseRevisionId,brief,planningInput,plannerResponse:{draftLyrics:' Original\nlyrics '},providerEvidence:{status:'completed'}};
  const planning=createPlanningEvidenceStore({production:true,blobStore:f.blobStore,rootDirectory});await planning.start(input);await planning.append(input);await store(f).append(request);
  const reopened=createPlanningEvidenceStore({production:true,blobStore:f.blobStore,rootDirectory:await emptyRoot(t)}),savedRequest={id:attemptId,content:brief,context:{basePlanRevisionId:baseRevisionId,planningInput}};
  assert.deepEqual(await reopened.recover({songId:runId,request:savedRequest}),{plannerResponse:input.plannerResponse,providerEvidence:input.providerEvidence});
  assert.deepEqual(await store(f).recover(request),request.payload);assert.deepEqual(await readdir(rootDirectory),[]);
  await assert.rejects(reopened.recover({songId:runId,request:{...savedRequest,content:brief+'changed'}}),/does not match/);
  assert([...f.blobs.keys()].some(key=>key.startsWith('planning-provider-evidence/')));assert([...f.blobs.keys()].some(key=>key.startsWith('composition-provider-evidence/')));
});

async function completedRetryFixture(t){
  const f=makeCompositionUnknownStreamRecoveryFixture(),decision=persistAndClaimUnknownStreamFixtureDecision(f),output={occurrenceId:'ending',voices:[],events:[],harmony:[],motifs:[],grooveMap:[]};
  const {attachment,retry}=attachCompletedUnknownStreamFixtureRetry(f,decision,{includeUnit:false,status:'started',outputSha256:hash(output)});
  const blobs=blobEvidenceFixture(),writer=store(blobs,{rootDirectory:await emptyRoot(t)});
  for(const receipt of [f.startedReceipt,f.unknownReceipt])await writer.append(receipt);
  await writer.append({runId:f.run.id,attemptId:retry.id,eventType:'started',payload:{...f.startedReceipt.payload,leaseToken:'retry-dispatch'}});
  await writer.append({runId:f.run.id,attemptId:retry.id,eventType:'completed',payload:{output,evidence:{status:'completed',outcome:'completed'}}});
  return{...f,attachment,retry,blobs};
}

test('zero-call section recovery reads real durable-store receipts on a replacement instance during SQL outage',async t=>{
  const f=await completedRetryFixture(t),checkpoints=[];let invokes=0,sqlReads=0;
  const evidenceStore=store(f.blobs,{rootDirectory:await emptyRoot(t),historicalReader:async()=>{sqlReads++;throw Error('SQL outage');}});
  const result=await executeCompositionRun(f.run,{evidenceStore,savedResponseRecovery:{attemptId:f.retry.id,stage:f.attachment.stage,occurrenceId:f.attachment.occurrenceId,attachmentSha256:f.attachment.attachmentSha256},
    repo:{checkpointCompositionRun:async input=>{checkpoints.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async()=>null},
    invoke:async()=>{invokes++;throw Error('Forbidden provider request');},begin:async()=>assert.fail('No new request'),save:async()=>assert.fail('No proposal'),reviewPlanConformance:async()=>assert.fail('No review request'),
    validateUnit:value=>value,assemble:({units})=>({schemaVersion:3,units,events:[]}),observe:()=>{}});
  assert.equal(result.status,'review_required',JSON.stringify(result));assert.equal(result.recoveredOccurrenceId,'ending');assert.equal(invokes,0);assert.equal(sqlReads,0);assert.equal(checkpoints.at(-1).state.units.length,2);
});

test('failed durable started receipt blocks a one-section retry before dispatch',async t=>{
  const f=makeCompositionUnknownStreamRecoveryFixture(),decision=persistAndClaimUnknownStreamFixtureDecision(f),blobs=blobEvidenceFixture(),writer=store(blobs);
  for(const receipt of [f.startedReceipt,f.unknownReceipt])await writer.append(receipt);
  blobs.blobStore.putBuffer=async()=>{throw Error('Durable Blob unavailable');};let calls=0;
  const result=await executeCompositionRun(f.run,{evidenceStore:store(blobs,{rootDirectory:await emptyRoot(t)}),unknownSectionRetry:{decisionId:decision.id,decisionSha256:decision.decisionSha256,sourceAttemptId:decision.attemptId,stage:decision.stage,occurrenceId:decision.occurrenceId},
    repo:{checkpointCompositionRun:async()=>true,recordCompositionProviderAttempt:async()=>null},invoke:async()=>{calls++;throw Error('Must not dispatch');},observe:()=>{}});
  assert.equal(calls,0);assert.match(result.failure.message,/Durable Blob unavailable/);
});
