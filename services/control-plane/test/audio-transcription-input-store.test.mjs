import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
import {createTranscriptionInputStore} from '../src/audio-transcription-input-store.mjs';import {sha256Hex} from '../src/domain.mjs';
const songId='11111111-1111-4111-8111-111111111111',requestId='22222222-2222-4222-8222-222222222222';
const cropWavBytes=Buffer.from('exact decoded crop fixture'),wavBytes=Buffer.from('provider input fixture');
const preparedInput={cropWavBytes,wavBytes,receipt:{sourceCrop:{sha256:sha256Hex(cropWavBytes)},prepared:{sha256:sha256Hex(wavBytes)}}};
test('retains exact crop/prepared bytes idempotently and rejects corrupt immutable objects',async t=>{
 const rootDirectory=await mkdtemp(path.join(tmpdir(),'transcription-input-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
 const store=createTranscriptionInputStore({production:false,rootDirectory});const first=await store.retain({songId,requestId,preparedInput});
 assert.deepEqual(await store.retain({songId,requestId,preparedInput}),first);
 const location=path.join(rootDirectory,...first.prepared.name.split('/').slice(1));assert.deepEqual(await readFile(location),wavBytes);
 await writeFile(location,'tampered');await assert.rejects(store.retain({songId,requestId,preparedInput}),/immutable identity/);
});
test('Blob input conflicts are verified by bytes and no local fallback occurs',async()=>{
 const saved=new Map();const blobStore={putBuffer:async(name,bytes)=>{if(saved.has(name))throw {statusCode:409,code:'BlobAlreadyExists'};saved.set(name,Buffer.from(bytes));},downloadBlob:async name=>({readableStreamBody:(async function*(){yield saved.get(name);})()})};
 const store=createTranscriptionInputStore({production:true,blobStore});const first=await store.retain({songId,requestId,preparedInput});await store.retain({songId,requestId,preparedInput});
 saved.set(first.crop.name,Buffer.from('changed'));await assert.rejects(store.retain({songId,requestId,preparedInput}),/immutable identity/);
});
test('hash mismatch is rejected before retention',async()=>{
 const store=createTranscriptionInputStore({production:true,blobStore:{putBuffer:async()=>assert.fail('write should not happen')}});
 await assert.rejects(store.retain({songId,requestId,preparedInput:{...preparedInput,cropWavBytes:Buffer.from('changed')}}),/preparation receipt/);
});
