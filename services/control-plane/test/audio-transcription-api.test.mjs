import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {dispatchAudioTranscriptionRoute as route} from '../src/audio-transcription-api.mjs';
import {createAudioTranscriptionAttempts} from '../src/audio-transcription-attempts.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const songId='11111111-1111-4111-8111-111111111111',assetId='22222222-2222-4222-8222-222222222222',base='33333333-3333-4333-8333-333333333333',refId='44444444-4444-4444-8444-444444444444',requestId='55555555-5555-4555-8555-555555555555';
const bytes=Buffer.from('original bytes with trusted decode fixture'),digest=sha256Hex(bytes);
const abc='X:1\nM:4/4\nL:1/4\nK:C\nC D E F |\n';
const url=`/v1/songs/${songId}/audio-transcriptions`;
async function setup(t,{rawAbc=abc,configured=true,resultOverrides={}}={}){
  const directory=await mkdtemp(path.join(tmpdir(),'transcription-api-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const source={schemaVersion:1,songId,id:refId,kind:'audio',assetId,sha256:digest,contentType:'audio/wav',intendedRole:'melodic reference',reviewState:'needs_review',startSample:10,endSample:1010,sampleRateHz:1000,contentHash:'a'.repeat(64)};
  let references=[source],revision=base,calls=0,saves=0;
  const provider={configured,identity:{protocol:'fixture-only',model:'test'}};
  const attempts=createAudioTranscriptionAttempts({rootDirectory:directory,production:false,provider:async()=>{calls++;return {rawAbc,provider:provider.identity,usage:{calls:1},evidence:{fixture:true},uncertainty:{reviewRequired:true},...resultOverrides};}});
  const deps={provider,attempts,inputStore:{retain:async()=>({fixture:true})},song:async()=>({id:songId}),plan:async()=>({currentRevision:{id:revision}}),asset:async()=>({id:assetId,sha256:digest,byteCount:bytes.length,contentType:'audio/wav'}),linked:async()=>true,
    workbench:async()=>({assets:[{asset:{id:assetId,channels:2},decodeSampleRateHz:1000,sampleCount:2000}]}),readSource:async()=>bytes,
    prepare:async()=>({wavBytes:Buffer.from('fixture prepared input'),receipt:{prepared:{sha256:'b'.repeat(64)}}}),
    repo:{listMusicReferences:async()=>references,replaceMusicReferenceAndRebindPlan:async({snapshot,supersedesReferenceId,baseRevisionId})=>{
      if(baseRevisionId!==revision)return {stale:true};
      assert.equal(supersedesReferenceId,references[0].id);assert.equal(snapshot.songId,songId);
      saves++;const replacement={...snapshot,id:`66666666-6666-4666-8666-${String(saves).padStart(12,'0')}`,contentHash:sha256Hex(stableJson(snapshot))};references=[replacement];return {reference:replacement,plan:null,stale:false};
    }}
  };
  const post=(suffix='',extra={})=>route({method:'POST',pathname:url+suffix,body:{baseRevisionId:revision,referenceId:references[0].id,contentHash:references[0].contentHash,...extra}},deps);
  return {deps,post,source,get ref(){return references[0];},get calls(){return calls;},get saves(){return saves;},setRevision(value){revision=value;}};
}
test('source→retained provider output→saved review→correction→confirmed Song reference',async t=>{
  const f=await setup(t);const started=await f.post('',{requestId});assert.equal(started.status,201);assert.equal(f.calls,1);assert.equal(f.saves,0);
  const saved=await f.post(`/${requestId}/attach`);assert.equal(saved.body.reference.reviewState,'needs_review');assert.equal(f.ref.transcription.rawAbc,abc);assert.equal(f.ref.provenance.transcriptionRequestId,requestId);
  assert.equal(f.ref.startSample,10);assert.equal(f.ref.endSample,1010);assert.equal(f.ref.transcription.decodedSource.channels,2);
  const correction='X:1\nM:4/4\nL:1/4\nK:C\nD E F G |\n';await f.post(`/${requestId}/correct`,{correctedAbc:correction,humanReviewed:true});assert.equal(f.ref.transcription.rawAbc,abc);assert.equal(f.ref.transcription.currentAbc,correction);
  assert.equal(f.ref.transcription.corrections.at(-1).reviewerId,'song-owner');assert.equal(f.ref.transcription.corrections.at(-1).humanReviewed,true);
  assert.equal(f.ref.reviewState,'needs_review');assert.equal(f.ref.transcription.claims.humanMusicalReviewRecorded,false);assert.equal(f.ref.symbolic.claims.humanMusicalReviewRecorded,false);
  const result=await f.post(`/${requestId}/confirm`,{rawAbcSha256:f.ref.transcription.rawAbcSha256,selectionHash:f.ref.transcription.selectionHash,humanReviewed:true});
  assert.equal(result.body.reference.kind,'confirmed_transcription');assert.equal(f.ref.symbolic.claims.humanMusicalReviewRecorded,true);assert.equal(f.calls,1);
});
test('known notation failure is retained as completed but cannot be attached as an invented empty score',async t=>{
  const f=await setup(t,{rawAbc:null,resultOverrides:{outcome:{inference:'complete',notation:'failed',usable:false,originalAbcAvailable:false}}});
  const response=await f.post('',{requestId});
  assert.equal(response.body.attempt.status,'completed');assert.equal(response.body.attempt.result.rawAbc,null);
  assert.equal(response.body.attempt.result.outcome.notation,'failed');
  await assert.rejects(f.post(`/${requestId}/attach`),e=>e.code==='transcription_notation_unavailable');
  await f.post('',{requestId});assert.equal(f.calls,1);assert.equal(f.saves,0);
});
test('derived projection evidence follows the saved review without embedding full raw transport',async t=>{
  const projectionReport={sourceSelectionSeconds:[0,1],projectionExtentSeconds:1.12,notationLeadingQuarterNotes:'2',sourceSelectedNotes:4,projectedSoundingNotes:4,noteMappingVerified:true};
  const f=await setup(t,{resultOverrides:{outcome:{inference:'complete',notation:'derived',usable:true,originalAbcAvailable:false},evidence:{rawResponse:{privatePayload:'not in snapshot'},notation:{originalAbc:null,originalError:'Boundary conversion failed'},projectionReport,projectionReportSha256:'c'.repeat(64)}}});
  const started=await f.post('',{requestId});
  assert.equal(started.body.attempt.result.projection.notationLeadingQuarterNotes,'2');
  await f.post(`/${requestId}/attach`);
  assert.equal(f.ref.transcription.evidence.notation.status,'derived');
  assert.equal(f.ref.transcription.evidence.notation.originalAbcSha256,null);
  assert.equal(f.ref.transcription.evidence.projection.reportSha256,'c'.repeat(64));
  assert.equal(f.ref.transcription.evidence.projection.audioTimingPreserved,false);
  assert.equal(f.ref.transcription.evidence.rawResponse,undefined);
  assert.equal(f.ref.reviewState,'needs_review');assert.equal(f.ref.transcription.claims.humanMusicalReviewRecorded,false);
});
test('duplicate start recovers same provider response without dispatch; GET strips raw audit body',async t=>{
  const f=await setup(t);await f.post('',{requestId});await f.post('',{requestId});assert.equal(f.calls,1);
  const status=await route({method:'GET',pathname:`${url}/${requestId}`},f.deps);assert.equal(status.body.attempt.result.rawAbc,abc);assert.equal(status.body.attempt.result.evidence,undefined);
  const page=await route({method:'GET',pathname:url},f.deps);assert.equal(page.body.attempts.length,1);
});
test('unsupported returned notation is retained and correction is possible without rerender',async t=>{
  const f=await setup(t,{rawAbc:'ambiguous source result'});await f.post('',{requestId});await f.post(`/${requestId}/attach`);
  assert.ok(f.ref.importFailure);assert.equal(f.ref.transcription.rawAbc,'ambiguous source result');
  await f.post(`/${requestId}/correct`,{correctedAbc:abc});assert.equal(f.ref.importFailure,undefined);assert.equal(f.calls,1);
});
test('stale revision/reference and wrong Song-linked source fail before provider or saving',async t=>{
  const f=await setup(t);
  await assert.rejects(f.post('',{requestId,baseRevisionId:assetId}),e=>e.code==='stale_plan_revision');
  await assert.rejects(f.post('',{requestId,contentHash:'0'.repeat(64)}),e=>e.code==='stale_reference');
  f.deps.linked=async()=>false;await assert.rejects(f.post('',{requestId}),e=>e.code==='source_integrity');assert.equal(f.calls,0);assert.equal(f.saves,0);
});
test('stale completed response cannot attach to another reference hash; raw remains readable',async t=>{
  const f=await setup(t);await f.post('',{requestId});f.source.contentHash='d'.repeat(64);
  await assert.rejects(f.post(`/${requestId}/attach`),e=>e.code==='stale_reference');
  const result=await route({method:'GET',pathname:`${url}/${requestId}`},f.deps);assert.equal(result.body.attempt.result.rawAbc,abc);assert.equal(f.saves,0);
});
test('a completed result may be explicitly attached to a newer current plan while source identity stays exact',async t=>{
  const f=await setup(t);await f.post('',{requestId});f.setRevision('77777777-7777-4777-8777-777777777777');
  const result=await f.post(`/${requestId}/attach`);assert.equal(result.body.reference.transcription.rawAbc,abc);assert.equal(f.calls,1);
});
test('disabled provider keeps discovery and saved result review available',async t=>{
  const f=await setup(t);await f.post('',{requestId});f.deps.provider.configured=false;
  const page=await route({method:'GET',pathname:url},f.deps);assert.equal(page.body.capabilities.dispatchEnabled,false);assert.equal(page.body.attempts.length,1);
  const result=await f.post(`/${requestId}/attach`);assert.equal(result.body.reference.kind,'audio');
});
test('confirmation binds raw score hash and selection; wrong request cannot correct',async t=>{
  const f=await setup(t);await f.post('',{requestId});await f.post(`/${requestId}/attach`);
  await assert.rejects(f.post(`/${assetId}/correct`,{correctedAbc:abc}),e=>e.code==='transcription_identity');
  await assert.rejects(f.post(`/${requestId}/confirm`,{rawAbcSha256:'f'.repeat(64),selectionHash:f.ref.transcription.selectionHash}),/Stale raw ABC/);
  assert.equal(f.ref.reviewState,'needs_review');assert.equal(f.saves,1);
});

test('invalid enabled provider configuration cannot block saved response reads or review',async t=>{
  const f=await setup(t);await f.post('',{requestId});delete f.deps.provider;
  const previous=process.env.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED;process.env.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED='true';t.after(()=>{if(previous===undefined)delete process.env.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED;else process.env.CONTROL_TRANSCRIPTION_DISPATCH_ENABLED=previous;});
  const page=await route({method:'GET',pathname:url},f.deps);assert.equal(page.body.capabilities.configured,false);assert.equal(page.body.attempts.length,1);
  const result=await f.post(`/${requestId}/attach`);assert.equal(result.body.reference.kind,'audio');assert.equal(f.calls,1);
});

test('automated and engineering review never claims owner listening',async t=>{
  for(const engineering of [false,true]){
    const f=await setup(t);f.deps.song=async()=>({id:songId,engineeringFixture:engineering});await f.post('',{requestId});await f.post(`/${requestId}/attach`);
    await f.post(`/${requestId}/correct`,{correctedAbc:abc,...(engineering?{humanReviewed:true}:{})});
    assert.equal(f.ref.transcription.corrections.at(-1).reviewerId,engineering?'engineering-fixture':'automated-review');
    assert.equal(f.ref.transcription.corrections.at(-1).humanReviewed,false);
    assert.equal(f.ref.reviewState,'needs_review');assert.equal(f.ref.transcription.claims.humanMusicalReviewRecorded,false);
    await f.post(`/${requestId}/confirm`,{rawAbcSha256:f.ref.transcription.rawAbcSha256,selectionHash:f.ref.transcription.selectionHash,...(engineering?{humanReviewed:true}:{})});
    assert.equal(f.ref.kind,'confirmed_transcription');assert.equal(f.ref.transcription.claims.humanMusicalReviewRecorded,false);assert.equal(f.ref.symbolic.claims.humanMusicalReviewRecorded,false);
    assert.equal(f.ref.review.reviewerId,engineering?'engineering-fixture':'automated-review');
  }
});


test('text-only correction stays available when original Blob reads fail; confirmation still requires audio',async t=>{
  const f=await setup(t);await f.post('',{requestId});await f.post(`/${requestId}/attach`);
  const original=structuredClone(f.ref.transcription);let reads=0;
  f.deps.readSource=async()=>{reads++;throw new Error('Blob temporarily unavailable');};
  const correctedAbc='X:1\nM:4/4\nL:1/4\nK:C\nD E F G |\n';
  const result=await f.post(`/${requestId}/correct`,{correctedAbc,humanReviewed:true});
  assert.equal(result.status,201);assert.equal(reads,0);assert.equal(f.calls,1);assert.equal(f.saves,2);
  assert.equal(f.ref.transcription.currentAbc,correctedAbc);assert.equal(f.ref.reviewState,'needs_review');
  for(const field of ['rawAbc','rawAbcSha256','sourceAsset','sourceSha256','selection','selectionHash','decodedSource','extractionHash','provider','evidence','uncertainty'])assert.deepEqual(f.ref.transcription[field],original[field],field);
  assert.equal(f.ref.transcription.claims.humanMusicalReviewRecorded,false);
  await assert.rejects(f.post(`/${requestId}/confirm`,{rawAbcSha256:original.rawAbcSha256,selectionHash:original.selectionHash,humanReviewed:true}),/Blob temporarily unavailable/);
  assert.equal(reads,1);assert.equal(f.saves,2);
  f.deps.readSource=async()=>bytes;
  await f.post(`/${requestId}/confirm`,{rawAbcSha256:original.rawAbcSha256,selectionHash:original.selectionHash,humanReviewed:true});
  assert.equal(f.ref.reviewState,'confirmed');assert.equal(f.calls,1);
});

test('text-only correction still rejects stale identity, missing source metadata and changed evidence',async t=>{
  const cases=[
    {label:'stale revision',extra:{baseRevisionId:assetId},code:'stale_plan_revision'},
    {label:'stale reference',extra:{contentHash:'0'.repeat(64)},code:'stale_reference'},
    {label:'wrong request',request:assetId,code:'transcription_identity'},
    {label:'missing asset',change:f=>{f.deps.asset=async()=>null;},code:'source_integrity'},
    {label:'unlinked source',change:f=>{f.deps.linked=async()=>false;},code:'source_integrity'},
    {label:'changed source hash',change:f=>{f.deps.asset=async()=>({id:assetId,sha256:'0'.repeat(64)});},code:'source_integrity'},
    {label:'missing decoded metadata',change:f=>{f.deps.workbench=async()=>({assets:[]});},code:'source_integrity'},
    {label:'tampered retained text',change:f=>{f.ref.transcription.currentAbc='altered';},code:'invalid_transcription_review'},
    {label:'concurrent Song revision',change:f=>{f.deps.repo.replaceMusicReferenceAndRebindPlan=async()=>({stale:true});},code:'stale_plan_revision'}
  ];
  for(const item of cases)await t.test(item.label,async t=>{
    const f=await setup(t);await f.post('',{requestId});await f.post(`/${requestId}/attach`);
    item.change?.(f);let reads=0;f.deps.readSource=async()=>{reads++;throw new Error('Correction must not read Blob');};
    await assert.rejects(f.post(`/${item.request||requestId}/correct`,{correctedAbc:abc,humanReviewed:true,...item.extra}),e=>e.code===item.code);
    assert.equal(reads,0);assert.equal(f.saves,1);assert.equal(f.calls,1);
  });
});

for(const action of ['start','attach','confirm'])test(`${action} still rejects changed original audio bytes`,async t=>{
  const f=await setup(t);
  if(action!=='start')await f.post('',{requestId});
  if(action==='confirm')await f.post(`/${requestId}/attach`);
  const saves=f.saves,calls=f.calls;let reads=0;
  f.deps.readSource=async()=>{reads++;return Buffer.from('changed original audio');};
  await assert.rejects(f.post(action==='start'?'':`/${requestId}/${action}`,{requestId}),e=>e.code==='source_integrity');
  assert.equal(reads,1);assert.equal(f.saves,saves);assert.equal(f.calls,calls);
});
