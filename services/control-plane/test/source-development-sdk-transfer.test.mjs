import test from 'node:test';import assert from 'node:assert/strict';
import {sdkBlobFixture} from './source-development-sdk-fixture.mjs';
import {createSourceDevelopmentTransferStore} from '../src/source-development-transport.mjs';
import {SOURCE_DEVELOPMENT_LIMITS,sourceDevelopmentBlobPaths} from '../src/source-development-runtime.mjs';
import {sha256Hex,stableUuid} from '../src/domain.mjs';
const prefix=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-transfer')).request;
test('real Azure SDK rejects the historical 512 MiB option before any HTTP even for tiny JSON',async()=>{
 const f=sdkBlobFixture();assert.equal(SOURCE_DEVELOPMENT_LIMITS.source,512*1024*1024);
 await assert.rejects(f.container.getBlockBlobClient(prefix+'request.json').uploadData(Buffer.from('{}'),{maxSingleShotSize:SOURCE_DEVELOPMENT_LIMITS.source}),/maxSingleShotSize option must be >= 0 and <= 268435456/);assert.equal(f.requests.length,0);
});
test('all shared coordinator JSON checkpoints use actual SDK create-only single PUT and exact readback',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container);
 for(const name of ['request.json','admission.json','dispatch-armed.json','dispatch-ack.json','imported-result.json']){
  const bytes=Buffer.from(JSON.stringify({synthetic:true,name}));assert.equal(await store.create(prefix+name,bytes),true);assert.deepEqual(await store.read(prefix+name,bytes.length),bytes);
 }
 const observation=`source-development-jobs/v1/observations/${stableUuid('offline-observation')}.json`;assert.equal(await store.create(observation,Buffer.from('{}')),true);
 assert.equal(f.requests.length,6);assert.ok(f.requests.every(r=>r.comp===null&&r.condition==='*'));
});
test('actual SDK blocks preserve the complete source, bounded concurrency and create-only final commit',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container),bytes=Buffer.alloc(8*1024*1024+17);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
 const name=prefix+'inputs/canonical.wav',before=sha256Hex(bytes);assert.equal(await store.create(name,bytes),true);
 assert.equal(sha256Hex(f.objects.get(name)),before);assert.equal(f.objects.get(name).length,bytes.length);assert.equal(sha256Hex(bytes),before);
 const blocks=f.requests.filter(r=>r.comp==='block');assert.deepEqual(blocks.map(x=>x.bytes.length),[8*1024*1024,17]);assert.equal(f.maxActive,1);assert.equal(f.requests.at(-1).comp,'blocklist');assert.equal(f.requests.at(-1).condition,'*');
 assert.equal(await store.create(name,bytes),false);assert.equal(sha256Hex(f.objects.get(name)),before);
 const changed=Buffer.from(bytes);changed[0]^=1;await assert.rejects(store.create(name,changed),/conflicts or failed readback/);assert.equal(sha256Hex(f.objects.get(name)),before);
});
test('lost final commit acknowledgment recovers exact bytes without another commit and never accepts conflicting content',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container),name=prefix+'inputs/canonical.wav',bytes=Buffer.alloc(8*1024*1024+1,7);f.loseNextCommitAcknowledgment();assert.equal(await store.create(name,bytes),false);assert.equal(f.requests.filter(r=>r.comp==='blocklist').length,1);assert.deepEqual(f.objects.get(name),bytes);
});


test('real SDK reproduces InvalidRange for a zero-byte instrumental lyrics artifact; verified empty reads omit Range',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container),name=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-empty-lyrics')).output+'semantic-output/lyrics.txt';
 f.objects.set(name,Buffer.alloc(0));
 await assert.rejects(f.container.getBlockBlobClient(name).download(0,1,{maxRetryRequests:0}),error=>error.statusCode===416&&error.code==='InvalidRange');
 assert.deepEqual(f.downloads.at(-1),{name,range:'bytes=0-0'});
 const bytes=await store.read(name,0);assert.ok(Buffer.isBuffer(bytes));assert.equal(bytes.length,0);assert.equal(sha256Hex(bytes),'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
 assert.deepEqual(f.downloads.at(-1),{name,range:null});assert.equal(f.requests.length,0,'Reading retained output cannot write or generate');
});
test('real SDK empty-bound reads never fabricate missing objects or accept a nonempty replacement',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container),name=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-empty-integrity')).output+'semantic-output/lyrics.txt';
 assert.equal(await store.read(name,0),null);f.objects.set(name,Buffer.from('x'));
 await assert.rejects(store.read(name,0),/exceeds its declared bound/);assert.ok(f.downloads.every(r=>r.range===null));assert.equal(f.requests.length,0);
});
test('real SDK bounded reads accept short receipts, exact bounds and one-byte files but reject every oversize prefix',async()=>{
 const f=sdkBlobFixture(),store=createSourceDevelopmentTransferStore(f.container),name=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-range-boundaries')).output+'receipt.json';
 for(const [length,bound] of [[1,1],[2,4096],[42896,4*1024*1024],[8193,8193]]){
  const bytes=Buffer.alloc(length,7);f.objects.set(name,bytes);assert.deepEqual(await store.read(name,bound),bytes);assert.equal(f.downloads.at(-1).range,`bytes=0-${bound}`);
 }
 for(const [length,bound] of [[2,1],[5,3],[8194,8193]]){f.objects.set(name,Buffer.alloc(length));await assert.rejects(store.read(name,bound),/Partial or excessive/);}
 assert.equal(f.requests.length,0);
});
test('actual SDK byte counts are not inclusive ends; EOF and beyond EOF are unsatisfiable rather than empty bodies',async()=>{
 const f=sdkBlobFixture(),name=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-eof')).output+'boundary.bin';f.objects.set(name,Buffer.from('abc'));
 const last=await f.container.getBlockBlobClient(name).download(2,1,{maxRetryRequests:0});const chunks=[];for await(const c of last.readableStreamBody)chunks.push(c);assert.equal(Buffer.concat(chunks).toString(),'c');assert.equal(f.downloads.at(-1).range,'bytes=2-2');
 for(const offset of [3,4])await assert.rejects(f.container.getBlockBlobClient(name).download(offset,1,{maxRetryRequests:0}),error=>error.statusCode===416&&error.code==='InvalidRange');
});

test('real SDK and transport retain strict malformed/partial Content-Range and body-length rejection',async()=>{
 const name=sourceDevelopmentBlobPaths(stableUuid('offline-sdk-response-integrity')).output+'receipt.json';
 for(const contentRange of ['bytes 0-1/9','bytes 1-3/4','bytes */3','invalid','bytes 0-2/9007199254740993']){
  const f=sdkBlobFixture({downloadResponse:response=>{response.headers.set('content-range',contentRange);return response;}});f.objects.set(name,Buffer.from('abc'));
  await assert.rejects(createSourceDevelopmentTransferStore(f.container).read(name,10),/Partial or excessive/);assert.equal(f.requests.length,0);
 }
 for(const length of ['4','2']){
  const f=sdkBlobFixture({downloadResponse:response=>{response.headers.set('content-length',length);return response;}});f.objects.set(name,Buffer.from('abc'));
  await assert.rejects(createSourceDevelopmentTransferStore(f.container).read(name,3));assert.equal(f.downloads.length,1,'Incomplete SDK bodies must not retry or silently splice data');
 }
 const missing=sdkBlobFixture({downloadResponse:response=>{response.headers.delete('content-length');return response;}});missing.objects.set(name,Buffer.from('abc'));
 await assert.rejects(createSourceDevelopmentTransferStore(missing.container).read(name,3),/content length/);
});
