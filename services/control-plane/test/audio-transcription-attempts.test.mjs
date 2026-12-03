import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createAudioTranscriptionAttempts} from '../src/audio-transcription-attempts.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {blobEvidenceFixture} from './helpers/blob-evidence-fixture.mjs';

const identity=()=>({songId:randomUUID(),requestId:randomUUID(),refId:randomUUID(),baseRevisionId:randomUUID(),referenceSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64),selection:{startSample:'0',endSample:'48000',sampleRateHz:48000},decodedAudio:{sampleRateHz:48000,sampleCount:'96000',channels:2},providerConfigSha256:'c'.repeat(64),options:{temperature:0}});
const result={rawAbc:' X:1\r\nK:C\nCDEF|  ',provider:{model:'test'},usage:{seconds:1},evidence:{exact:' receipt '}};
const input=id=>({identity:id,preparedInput:{wavBytes:Buffer.from('trusted wav'),receipt:{selected:true}},dispatchEnabled:true});
const raw={schemaVersion:1,status:200,bodyBase64:Buffer.from('invalid JSON\xff').toString('base64'),complete:true};
async function fixture(t,provider=async()=>result){const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-transcription-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));const options={rootDirectory,production:false};const store=createCompositionEvidenceStore({...options,namespace:'transcription-provider-evidence',historicalReader:null});return {options,store,attempts:createAudioTranscriptionAttempts({...options,provider})};}

test('raw structured response survives replacement and dispatch-disabled retries without any provider invocation',async t=>{
  let calls=0;const {attempts,options}=await fixture(t,async prepared=>{calls++;assert.deepEqual(prepared,input(null).preparedInput);return result;});const id=identity();
  const saved=await attempts.start(input(id));assert.equal(saved.status,'completed');assert.deepEqual(saved.result,result);
  const reopened=createAudioTranscriptionAttempts(options);
  assert.deepEqual((await reopened.start({...input(id),dispatchEnabled:false})).result,result);
  assert.deepEqual((await reopened.read(id)).result,result);assert.equal(calls,1);
});

test('atomic nonce claim lets only one concurrent identical request invoke provider',async t=>{
  let calls=0,release;const blocked=new Promise(resolve=>release=resolve);const {options}=await fixture(t);
  const provider=async()=>{calls++;await blocked;return result;};const id=identity();
  const operations=Array.from({length:12},()=>createAudioTranscriptionAttempts({...options,provider}).start(input(id)));
  while(calls===0)await new Promise(resolve=>setTimeout(resolve,1));
  release();const responses=await Promise.all(operations);assert.equal(calls,1);assert(responses.every(r=>['completed','outcome_unknown'].includes(r.status)));
  assert.equal((await createAudioTranscriptionAttempts(options).read(id)).status,'completed');
});

test('all immutable identity changes conflict, including provider settings and source region',async t=>{
  const {attempts}=await fixture(t);const id=identity();await attempts.start(input(id));
  for(const [field,value] of Object.entries({refId:randomUUID(),baseRevisionId:randomUUID(),referenceSha256:'d'.repeat(64),sourceSha256:'e'.repeat(64),selection:{startSample:'1'},decodedAudio:{channels:1},providerConfigSha256:'f'.repeat(64),options:{temperature:1}})){
    await assert.rejects(attempts.start(input({...id,[field]:value})),error=>error.code==='transcription_request_conflict');
  }
});

test('provider errors remain outcome_unknown and never replay; error details are not leaked',async t=>{
  let calls=0;const {attempts,options}=await fixture(t,async()=>{calls++;throw Error('secret-token private URL '+ 'x'.repeat(5000));});const id=identity();
  const first=await attempts.start(input(id));assert.equal(first.status,'outcome_unknown');assert(!JSON.stringify(first).includes('secret-token'));
  const reopened=createAudioTranscriptionAttempts({...options,provider:async()=>{calls++;return result;}});
  assert.equal((await reopened.start(input(id))).status,'outcome_unknown');assert.equal(calls,1);
});

test('interrupted started receipt remains unknown with provider dispatch disabled',async t=>{
  let release;const blocked=new Promise(resolve=>release=resolve);let began;const invoked=new Promise(resolve=>began=resolve);
  const {attempts,options}=await fixture(t,async()=>{began();await blocked;return result;});const id=identity(),pending=attempts.start(input(id));await invoked;
  try{const saved=await createAudioTranscriptionAttempts(options).start({...input(id),dispatchEnabled:false});assert.equal(saved.status,'outcome_unknown');assert.equal(saved.failure.phase,'interrupted');}finally{release();await pending;}
});

test('raw HTTP response is durably retained before parsing, including malformed responses',async t=>{
  const {options}=await fixture(t);const id=identity();
  const attempts=createAudioTranscriptionAttempts({...options,provider:async(prepared,{onRawResponse})=>{
    await onRawResponse(raw);
    const saved=await createAudioTranscriptionAttempts(options).read(id);assert.deepEqual(saved.rawResponse,raw);
    throw Error('Malformed JSON');
  }});
  assert.equal((await attempts.start(input(id))).status,'outcome_unknown');const saved=await attempts.read(id);assert.deepEqual(saved.rawResponse,raw);assert.equal(saved.hasRawResponse,true);
});

test('failed raw response retention prevents provider parser continuation',async t=>{
  const {store}=await fixture(t);let parsed=false;
  const attempts=createAudioTranscriptionAttempts({evidenceStore:{...store,append:async req=>{if(req.eventType==='raw_response')throw Error('outage');return store.append(req);}},provider:async(prepared,{onRawResponse})=>{await onRawResponse(raw);parsed=true;return result;}});
  const saved=await attempts.start(input(identity()));assert.equal(saved.status,'outcome_unknown');assert.equal(saved.failure.phase,'retention');assert.equal(parsed,false);
});

test('completed write outage and unknown write outage cannot cause replay',async t=>{
  const {store}=await fixture(t);let calls=0;
  const evidenceStore={...store,append:async req=>{if(req.eventType!=='started')throw Error('offline');return store.append(req);}};
  const attempts=createAudioTranscriptionAttempts({evidenceStore,provider:async()=>{calls++;return result;}});const id=identity();
  const saved=await attempts.start(input(id));assert.equal(saved.status,'outcome_unknown');assert.equal(saved.failureRetained,false);
  assert.equal((await attempts.start(input(id))).status,'outcome_unknown');assert.equal(calls,1);
});

test('lost completion acknowledgement recovers persisted response without dispatch replay',async t=>{
  const {store}=await fixture(t);let calls=0;
  const attempts=createAudioTranscriptionAttempts({evidenceStore:{...store,append:async req=>{await store.append(req);if(req.eventType==='completed')throw Error('ack lost');}},provider:async()=>{calls++;return result;}});
  const id=identity();assert.deepEqual((await attempts.start(input(id))).result,result);assert.deepEqual((await attempts.start(input(id))).result,result);assert.equal(calls,1);
});

test('pre-dispatch receipt read/write failures are not treated as absent proof',async t=>{
  const {store}=await fixture(t);let calls=0;
  for(const evidenceStore of [{...store,readEvent:async()=>{throw Error('read outage');}},{...store,append:async()=>{throw Error('write outage');}}]){
    const attempts=createAudioTranscriptionAttempts({evidenceStore,provider:async()=>{calls++;return result;}});
    await assert.rejects(attempts.start(input(identity())),/outage/);
  }
  assert.equal(calls,0);
});

test('unknown attempt read is possible with no provider or dispatch; absent attempts cannot dispatch',async t=>{
  const {options}=await fixture(t);const attempts=createAudioTranscriptionAttempts(options),id=identity();
  assert.equal((await attempts.read(id)).status,'not_found');await assert.rejects(attempts.start({...input(id),dispatchEnabled:false}),e=>e.code==='provider_dispatch_disabled');
});

test('receipt corruption fails closed',async t=>{
  const {attempts,options}=await fixture(t);const id=identity();await attempts.start(input(id));
  const file=path.join(options.rootDirectory,id.songId,id.requestId,'completed.json'),receipt=JSON.parse(await readFile(file,'utf8'));
  receipt.payload.result.rawAbc='corrupted';await writeFile(file,JSON.stringify(receipt));await assert.rejects(attempts.read(id),/integrity/);await assert.rejects(attempts.start(input(id)),/integrity/);
});

test('bounded local discovery is Song-scoped and strips large response fields',async t=>{
  const {attempts,options}=await fixture(t);const first=identity(),second={...identity(),songId:first.songId};await attempts.start(input(first));await attempts.start(input(second));await attempts.start(input(identity()));
  const reader=createAudioTranscriptionAttempts(options),page=await reader.list({songId:first.songId,limit:1});assert.equal(page.attempts.length,1);assert(page.cursor);assert(!('result' in page.attempts[0]));assert(!('rawResponse' in page.attempts[0]));
  const next=await reader.list({songId:first.songId,limit:1,cursor:page.cursor});assert.equal(next.attempts.length,1);assert.equal(next.cursor,null);assert.notEqual(next.attempts[0].identity.requestId,page.attempts[0].identity.requestId);
  await assert.rejects(reader.list({songId:first.songId,limit:101}));await assert.rejects(reader.list({songId:'../escape'}));
});

test('production evidence uses Blob namespace, no SQL hydration, and prefix-scoped pagination',async()=>{
  const f=blobEvidenceFixture();const listed=[];
  f.blobStore.listBlobNamesPage=async({prefix,cursor,limit})=>{listed.push(prefix);const names=[...f.blobs.keys()].filter(n=>n.startsWith(prefix)).sort();const offset=Number(cursor||0),page=names.slice(offset,offset+limit);return {names:page,cursor:offset+limit<names.length?String(offset+limit):null};};
  let calls=0;const options={production:true,blobStore:f.blobStore,historicalReader:async()=>{throw Error('Must not query SQL');}};
  const attempts=createAudioTranscriptionAttempts({...options,provider:async()=>{calls++;return result;}}),id=identity();await attempts.start(input(id));
  const reopened=createAudioTranscriptionAttempts(options);assert.deepEqual((await reopened.read(id)).result,result);
  const page=await reopened.list({songId:id.songId,limit:100});assert.equal(page.attempts.length,1);assert.equal(listed[0],`transcription-provider-evidence/${id.songId}/`);assert.equal(calls,1);
});

test('production Blob atomic claims also exclude concurrent provider calls across instances',async()=>{
  const f=blobEvidenceFixture();let calls=0;
  const options={production:true,blobStore:f.blobStore,provider:async()=>{calls++;return result;}};const id=identity();
  const responses=await Promise.all(Array.from({length:10},()=>createAudioTranscriptionAttempts(options).start(input(id))));
  assert.equal(calls,1);assert(responses.some(r=>r.status==='completed'));
});

test('lost started acknowledgement never dispatches and requires explicit unknown recovery',async t=>{
  const {store}=await fixture(t);let calls=0;
  const attempts=createAudioTranscriptionAttempts({evidenceStore:{...store,append:async req=>{await store.append(req);throw Error('lost ack');}},provider:async()=>{calls++;return result;}}),id=identity();
  assert.equal((await attempts.start(input(id))).status,'outcome_unknown');assert.equal(calls,0);
});

test('interrupted Blob receipt reads fail closed and do not invoke provider',async()=>{
  const f=blobEvidenceFixture(),id=identity();let calls=0;
  const options={production:true,blobStore:f.blobStore,provider:async()=>{calls++;return result;}};
  const attempts=createAudioTranscriptionAttempts(options);await attempts.start(input(id));
  const original=f.blobStore.downloadBlob;
  f.blobStore.downloadBlob=async(...args)=>{const response=await original(...args);response.readableStreamBody={async *[Symbol.asyncIterator](){yield Buffer.from('{');throw Error('stream interrupted');},destroy(){}};return response;};
  await assert.rejects(attempts.start(input(id)),/stream interrupted/);assert.equal(calls,1);
});

test('production discovery handles empty filtered pages and never follows an escaped prefix',async()=>{
  const f=blobEvidenceFixture(),id=identity();const options={production:true,blobStore:f.blobStore};
  const attempts=createAudioTranscriptionAttempts({...options,provider:async()=>result});await attempts.start(input(id));
  f.blobStore.listBlobNamesPage=async({prefix,cursor})=>cursor?{names:[`${prefix}${id.requestId}/started.json`],cursor:null}:{names:[`${prefix}${id.requestId}/completed.json`],cursor:'next'};
  const page=await attempts.list({songId:id.songId,limit:1});assert.equal(page.attempts.length,0);assert.equal(page.cursor,'next');
  assert.equal((await attempts.list({songId:id.songId,limit:1,cursor:page.cursor})).attempts.length,1);
  f.blobStore.listBlobNamesPage=async()=>({names:[`transcription-provider-evidence/${randomUUID()}/${id.requestId}/started.json`],cursor:null});
  await assert.rejects(attempts.list({songId:id.songId}),/escaped/);
});

test('retained raw response can be reparsed and committed without another inference', async t => {
  const directory=await mkdtemp(path.join(os.tmpdir(),'transcription-reparse-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  let calls=0;
  const identity={songId:'11111111-1111-4111-8111-111111111111',requestId:'22222222-2222-4222-8222-222222222222',refId:'33333333-3333-4333-8333-333333333333',baseRevisionId:'44444444-4444-4444-8444-444444444444',referenceSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64),selection:{startSample:0,endSample:1000,sampleRateHz:1000},decodedAudio:{sampleRateHz:1000,sampleCount:1000},providerConfigSha256:'c'.repeat(64),options:{protocol:'fixture'}};
  const service=createAudioTranscriptionAttempts({rootDirectory:directory,production:false,provider:async(_input,{onRawResponse})=>{calls++;await onRawResponse({body:'retained raw fixture'});throw new Error('original parser interrupted');}});
  await service.start({identity,preparedInput:{trusted:true},dispatchEnabled:true});
  await assert.rejects(service.recoverResponse({...identity,parse:()=>{throw new Error('still malformed');}}),/malformed/);
  assert.equal((await service.read(identity)).status,'outcome_unknown');
  const recovered=await service.recoverResponse({...identity,parse:(raw,pinned)=>{assert.equal(raw.body,'retained raw fixture');assert.equal(pinned.sourceSha256,identity.sourceSha256);return {rawAbc:'recovered fixture'};}});
  assert.equal(recovered.status,'completed');assert.equal(recovered.result.rawAbc,'recovered fixture');assert.equal(calls,1);
  const again=await service.recoverResponse({...identity,parse:()=>assert.fail('already recovered')});assert.equal(again.status,'completed');
});
