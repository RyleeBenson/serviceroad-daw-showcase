import test from 'node:test';
import assert from 'node:assert/strict';
import {listAudioTranscriptions,readAudioTranscription,startAudioTranscription,attachAudioTranscription,correctAudioTranscription,confirmAudioTranscription} from '../src/lib/audio-transcription-api.ts';

const reference={id:'reference /1',contentHash:'a'.repeat(64),provenance:{transcriptionRequestId:'request /1'},transcription:{rawAbc:'raw',rawAbcSha256:'b'.repeat(64),currentAbc:'corrected',currentAbcSha256:'c'.repeat(64),selectionHash:'d'.repeat(64),status:'pending',importStatus:'ready',uncertainty:[],claims:{humanMusicalReviewRecorded:false,perfectTranscription:false}}};
async function withFetch(fetch,fn){const prior=globalThis.fetch;globalThis.fetch=fetch;try{await fn();}finally{globalThis.fetch=prior;}}

test('transcription list and recovery use GET and encode saved identity and pagination',async()=>{
  const calls=[];
  await withFetch(async(url,options)=>{calls.push({url,options});return Response.json({attempts:[]});},async()=>{
    await listAudioTranscriptions('song /1','next+/=');await readAudioTranscription('song /1','request /1');
  });
  assert.equal(calls[0].url,'/control/v1/songs/song%20%2F1/audio-transcriptions?cursor=next%2B%2F%3D');
  assert.equal(calls[1].url,'/control/v1/songs/song%20%2F1/audio-transcriptions/request%20%2F1');
  assert.ok(calls.every(call=>!call.options.method&&!call.options.body));
});

test('start, attach, correction and confirmation pin saved reference hashes and Song revision',async()=>{
  const calls=[];
  await withFetch(async(url,options)=>{calls.push({url,options,body:JSON.parse(options.body)});return Response.json({reference});},async()=>{
    await startAudioTranscription('song',reference,'revision','stable-request');
    await attachAudioTranscription('song',reference,'revision','stable-request');
    await correctAudioTranscription('song',reference,'revision','X:1\nK:C\nC D|');
    await confirmAudioTranscription('song',reference,'revision');
  });
  for(const call of calls){assert.equal(call.options.method,'POST');assert.equal(call.body.referenceId,reference.id);assert.equal(call.body.contentHash,reference.contentHash);assert.equal(call.body.baseRevisionId,'revision');}
  assert.equal(calls[0].body.requestId,'stable-request');assert.match(calls[1].url,/stable-request\/attach$/);
  assert.match(calls[2].url,/request%20%2F1\/correct$/);assert.equal(calls[2].body.correctedAbc,'X:1\nK:C\nC D|');assert.equal(calls[2].body.humanReviewed,true,'manual correction records human authorship');
  assert.match(calls[3].url,/request%20%2F1\/confirm$/);assert.equal(calls[3].body.rawAbcSha256,reference.transcription.rawAbcSha256);assert.equal(calls[3].body.selectionHash,reference.transcription.selectionHash);
  assert.equal(reference.transcription.rawAbc,'raw','correction must not mutate retained original evidence');
});

for(const status of [200,502]) test(`unreadable HTTP ${status} gives recovery instructions and never repeats the POST`,async()=>{
  let calls=0;
  await withFetch(async()=>{calls++;return new Response('<html>gateway</html>',{status});},async()=>{
    await assert.rejects(startAudioTranscription('song',reference,'revision','stable-request'),/response could not be read.*Check saved attempts/i);
  });assert.equal(calls,1);
});

test('structured rejection preserves server guidance without retrying',async()=>{
  let calls=0;
  await withFetch(async()=>{calls++;return Response.json({error:{message:'The Song revision changed. Refresh the Song before continuing.'}},{status:409});},async()=>{
    await assert.rejects(attachAudioTranscription('song',reference,'revision','request'),/Song revision changed/);
  });assert.equal(calls,1);
});

test('transport loss explains how to reconcile the saved attempt without resubmitting',async()=>{
  let calls=0;
  await withFetch(async()=>{calls++;throw new TypeError('Failed to fetch');},async()=>{
    await assert.rejects(startAudioTranscription('song',reference,'revision','stable-request'),/check saved attempts|reconcil|recover/i);
  });assert.equal(calls,1);
});

test('correction and review cannot dispatch without a saved transcription identity',async()=>{
  await withFetch(async()=>assert.fail('missing identity must fail before network'),async()=>{
    assert.throws(()=>correctAudioTranscription('song',{...reference,provenance:undefined},'revision','abc'),/no saved transcription attempt/);
    assert.throws(()=>confirmAudioTranscription('song',{...reference,transcription:undefined},'revision'),/no saved transcription to review/);
  });
});
