import test from 'node:test';
import assert from 'node:assert/strict';
import { validateContinuationRequest, validateContinuationSource, CONTINUATION_ENGINE, continuationCapabilities } from '../src/continuation-contract.mjs';
import { compileContinuationConditioning, normalizeContinuationAbcHeaders, continuationDurationPolicy } from '../src/continuation-transcription.mjs';
import { continuationNativeSettings } from '../src/continuation-native-adapter.mjs';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { continuationFixture, sourceAbc } from './fixtures/continuation-fixture.mjs';

test('actual author response is source authenticated and header projected without changing original source or ABC',()=>{
  const f=continuationFixture();assert.equal(f.conditioning.originalAbc,sourceAbc);assert.equal(f.conditioning.abc,normalizeContinuationAbcHeaders(sourceAbc));
  assert.match(f.conditioning.abc,/T:\nM:4\/4/);assert.equal(f.conditioning.source.region.sampleRateHz,44100);
  assert.equal(f.conditioning.transformation.musicalEventsUnchanged,true);assert.equal(f.conditioning.transformation.pickupRemoved,false);assert.deepEqual(f.conditioning.notationPadding,[]);
  assert.equal(f.conditioning.claims.semanticPrefixFromText,false);assert.equal(f.conditioning.claims.exactAcousticClock,false);
});
test('ABC prefix cannot be supplied as prompt substitute and complete ABC needs total-score intent',()=>{
  const f=continuationFixture();assert.throws(()=>validateContinuationRequest({...f.request,conditioning:{mode:'abc_prefix',abc:sourceAbc}}),/authenticated source/);
  assert.throws(()=>validateContinuationRequest({...f.request,conditioning:{mode:'complete_abc',abc:sourceAbc}}),/total source/);
  assert.throws(()=>compileContinuationConditioning({...f,songId:f.job.songId,conditioning:{mode:'complete_abc',abc:f.conditioning.abc,totalScoreConfirmed:true}}),/does not extend/);
});
test('same Song, original range, completed response and source projection all remain mandatory',()=>{
  for(const mutate of [f=>f.source.assetId=stableUuid('different'),f=>f.source.region.startSample++,f=>f.attempt.status='outcome_unknown',f=>f.attempt.identity.options.preparation.sourceSha256='a'.repeat(64),f=>f.attempt.rawResponse.bodySha256='a'.repeat(64),f=>f.reference.transcription.rawAbc+='z']){
    const f=continuationFixture();mutate(f);assert.throws(()=>compileContinuationConditioning({...f,songId:f.job.songId}));
  }
});
test('corrected score does not inherit original event authentication',()=>{
  const f=continuationFixture(),r=f.reference.transcription;r.currentAbc=r.rawAbc.replace('C4','D4');r.currentAbcSha256=sha256Hex(r.currentAbc);delete r.recordHash;r.recordHash=sha256Hex(stableJson(r));
  const {id,contentHash,...body}=f.reference;f.reference.contentHash=sha256Hex(stableJson(body));
  assert.throws(()=>compileContinuationConditioning({...f,songId:f.job.songId}),/Corrected notation/);
});
test('native extension is added duration and native defaults remain explicit with no reconstruction60s cap',()=>{
  const f=continuationFixture();const s=continuationNativeSettings(f.request,{device:'cuda'});
  assert.equal(s.extension.naturalMaxSeconds,4);assert.equal(s.extension.endingMode,'natural');assert.equal(s.generation.abc.maxTokens,16384);assert.equal(s.generation.semantic.temperature,1);
  assert.equal(CONTINUATION_ENGINE.contextLength,24576);assert.equal(continuationCapabilities().accompaniment,false);
  const long=validateContinuationRequest({...f.request,sourceRegion:{startSample:0,endSample:44100*90,sampleRateHz:44100}});assert.equal(long.sourceRegion.endSample,3969000);
});
test('unknown native controls and conflicting duration meanings fail before dispatch',()=>{
  const f=continuationFixture();for(const update of [{generation:{invented:true}},{extension:{durationSeconds:4,naturalMaxSeconds:8}},{extension:{endingMode:'open'}},{generation:{semantic:{topP:1.1}}},{extension:{targetBars:4}}])assert.throws(()=>validateContinuationRequest({...f.request,...update}));
});
test('Take identity and saved original-rate decode binding are verified',()=>{
  const f=continuationFixture(),asset={id:f.source.assetId,sha256:f.source.sha256,byteCount:f.source.byteCount,channels:2},source={songId:f.job.songId,asset,decodeSampleRateHz:44100,sampleCount:220500};
  assert.deepEqual(validateContinuationSource({songId:f.job.songId,request:f.request,asset,source}),f.source);
  assert.throws(()=>validateContinuationSource({songId:f.job.songId,request:{...f.request,sourceTakeId:stableUuid('take')},asset,source,take:{takeId:stableUuid('take'),asset:{...asset,sha256:'f'.repeat(64)}}}),/Take/);
});

test('header projection never drops unqualified pitch/clef attributes',()=>{
  assert.throws(()=>normalizeContinuationAbcHeaders(sourceAbc.replace('V:Vocal','V:Vocal transpose=-12')),/voice attributes/);
  assert.throws(()=>normalizeContinuationAbcHeaders(sourceAbc.replace('V:Vocal','V:Vocal clef=bass')),/voice attributes/);
});

test('authenticated pickup padding is retained as notation coordinates without extending source PCM clock',()=>{
  const f=continuationFixture({leadingPadding:true});assert.equal(f.conditioning.notationLeadingQuarterNotes,'2');
  assert.equal(f.conditioning.notationPadding[0].quarters,'2');assert.match(f.conditioning.abc,/z2 C2/);
  assert.equal(f.conditioning.sourceDurationSeconds,4);assert.equal(f.conditioning.transformation.pickupRemoved,false);
  assert.equal(f.conditioning.timeOrigin,'relative-to-exact-source-selection');assert.equal(f.conditioning.claims.exactAcousticClock,false);
});

test('native one-bar minimum derives from exact source meter and tempo, not an arbitrary duration floor',()=>{
  const f=continuationFixture(),compile=extension=>compileContinuationConditioning({...f,songId:f.job.songId,expected:{...f.request,extension}});
  assert.equal(compile({durationSeconds:4}).durationPolicy.nativeMinimumAddedScoreSeconds,4);
  assert.equal(compile({durationSeconds:8}).durationPolicy.requestedAddedScoreCeilingSeconds,8);
  assert.throws(()=>compile({durationSeconds:.04}),e=>e.code==='continuation_native_bar_minimum'&&/4-second bar/.test(e.message));
  assert.throws(()=>compile({durationSeconds:3.999,endingMode:'outro'}),e=>e.code==='continuation_native_bar_minimum');
  const abc=f.conditioning.abc.replace('M:4/4','M:3/4').replace('Q:1/4=60','Q:1/4=120').replace('C4|','C3|');
  const policy=continuationDurationPolicy({abc,extension:{durationSeconds:1.5}});assert.equal(policy.nativeMinimumAddedScoreSeconds,1.5);assert.equal(policy.exactRenderedDuration,false);assert.equal(policy.noPosthocTrim,true);
  assert.throws(()=>continuationDurationPolicy({abc,extension:{durationSeconds:1}}),e=>e.code==='continuation_native_bar_minimum');
  assert.equal(continuationDurationPolicy({abc,mode:'complete_abc',extension:{durationSeconds:.04}}).nativeCeilingApplicable,false);
  assert.equal(continuationDurationPolicy({abc,extension:{durationSeconds:.04,targetBars:8}}).nativeCeilingApplicable,false);
});
test('native minimum mirrors last standalone meter inspection rather than first header or average source meter',()=>{
  const f=continuationFixture(),abc=f.conditioning.abc+'V: Vocal\nM:3/4\nD3|\nV: Ins\nM:3/4\nZ|\n';
  const policy=continuationDurationPolicy({abc,extension:{durationSeconds:3}});assert.equal(policy.nativeMinimumAddedScoreSeconds,3);assert.equal(policy.nativeTimingBasis,'last-standalone-meter-and-tempo');
  assert.throws(()=>continuationDurationPolicy({abc,extension:{durationSeconds:2.9}}),e=>e.code==='continuation_native_bar_minimum');
});
