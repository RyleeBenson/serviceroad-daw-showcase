import test from 'node:test';
import assert from 'node:assert/strict';
import {cancelAudioTranscription,readAudioTranscription,recoverAudioTranscription,startAudioTranscription} from '../src/lib/audio-transcription-api.ts';

async function withFetch(fetch,fn){const previous=globalThis.fetch;globalThis.fetch=fetch;try{await fn();}finally{globalThis.fetch=previous;}}
const reference={id:'reference',contentHash:'a'.repeat(64)};

test('dedicated job start returns queued state without waiting, polling, recovering or cancelling',async()=>{
  const calls=[];
  await withFetch(async(url,options)=>{calls.push({url,options});return Response.json({attempt:{status:'queued',execution:{name:'execution-1',status:'Pending',cancelRequested:false}}},{status:202});},async()=>{
    const result=await startAudioTranscription('song',reference,'revision','request');
    assert.equal(result.attempt.status,'queued');assert.equal(result.attempt.execution.name,'execution-1');
  });
  assert.equal(calls.length,1);assert.equal(calls[0].options.method,'POST');assert.equal(JSON.parse(calls[0].options.body).requestId,'request');
});

test('job status read stays GET; saved-response import and explicit cancellation are distinct POST actions',async()=>{
  const calls=[];
  await withFetch(async(url,options)=>{calls.push({url,options});return Response.json({attempt:{status:'running'}});},async()=>{
    await readAudioTranscription('song /1','request /1');
    await recoverAudioTranscription('song /1','request /1');
    await cancelAudioTranscription('song /1','request /1');
  });
  const base='/control/v1/songs/song%20%2F1/audio-transcriptions/request%20%2F1';
  assert.equal(calls[0].url,base);assert.equal(calls[0].options.method,undefined);assert.equal(calls[0].options.body,undefined);
  for(const [index,suffix] of [[1,'/recover'],[2,'/cancel']]){assert.equal(calls[index].url,base+suffix);assert.equal(calls[index].options.method,'POST');assert.deepEqual(JSON.parse(calls[index].options.body),{});}
});

for(const operation of [cancelAudioTranscription,recoverAudioTranscription])test(`${operation.name}: unreadable responses never repeat the action`,async()=>{
  let calls=0;
  await withFetch(async()=>{calls++;return new Response('gateway unavailable',{status:502});},async()=>{await assert.rejects(operation('song','request'),/Check saved attempts/);});
  assert.equal(calls,1);
});
