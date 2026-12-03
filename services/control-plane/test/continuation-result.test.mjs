import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { continuationFixture, floatWav } from './fixtures/continuation-fixture.mjs';
import { CONTINUATION_ENGINE as engine } from '../src/continuation-contract.mjs';
import { continuationDurationPolicy, inspectContinuationScoreTiming } from '../src/continuation-transcription.mjs';
import { continuationNativeSettings } from '../src/continuation-native-adapter.mjs';
import { verifyContinuationResult, retainContinuationResult, finalizeContinuationResult } from '../src/continuation-result.mjs';
import { sha256Hex as sha, stableUuid } from '../src/domain.mjs';

async function fixture(t, {mixedMeter=false,inputAbc=null,generatedAbc=null,sourceSeconds=4,mode='abc_prefix',generation={},minimum=mixedMeter?63:100,budget=100,newFrames=100,positivePrefixTokens=200,negativePrefixTokens=180} = {}) {
  const f=continuationFixture(),root=await mkdtemp(path.join(tmpdir(),'continuation-offline-'));
  t.after(()=>rm(root,{recursive:true,force:true}));for(const dir of ['input','output','logs'])await mkdir(path.join(root,dir));
  // This result-reader fixture supplies already-admitted input evidence. The
  // connected-flow test independently exercises real source authentication.
  if(mixedMeter)f.conditioning.abc=f.conditioning.abc.replace('M:4/4','M:3/4').replace('Q:1/4=60','Q:1/4=120').replace('C4|','C3|')+'V: Vocal\nM:5/4\nD3 E2|\nV: Ins\nM:5/4\nZ|\n';
  if(inputAbc!==null)f.conditioning.abc=inputAbc;
  f.conditioning.mode=mode;f.conditioning.sha256=sha(f.conditioning.abc);f.conditioning.durationPolicy=continuationDurationPolicy({abc:f.conditioning.abc,mode,extension:f.request.extension});
  f.request.generation=generation;
  f.source.region.endSample=f.source.region.startSample+sourceSeconds*f.source.region.sampleRateHz;
  f.source.decodedSampleCount=Math.max(f.source.decodedSampleCount,f.source.region.endSample);
  f.request.sourceRegion={...f.source.region};
  const runtime={device:'cuda',engineSha256:sha('binary'),runnerSha256:sha('runner'),imageDigest:`sha256:${sha('image')}`},settings=continuationNativeSettings(f.request,runtime);
  const selectedFrames=sourceSeconds*48000,monoSamples=selectedFrames/2,selected=floatWav(selectedFrames),inputBytes=Buffer.from(f.conditioning.abc);
  const request={schemaVersion:engine.nativeRequest,mode:'continue_recording',jobId:f.job.id,source:{sha256:sha(selected),selectedFrames,sampleRateHz:48000,channels:2},conditioning:{mode,sha256:sha(inputBytes),symbolicMode:'full',totalScoreConfirmed:mode==='complete_abc'},style:f.request.style,lyrics:f.request.lyrics,seed:f.request.seed,...settings};
  const requestBytes=Buffer.from(JSON.stringify(request));
  const P=sourceSeconds*25,N=P+newFrames,full=floatWav(1920*N-64),suffix=floatWav(1920*(N-P)-64,2,full.subarray(44+1920*P*8));
  const actualAbc=generatedAbc??(mixedMeter?f.conditioning.abc+'V: Vocal\nF3 G2|\nV: Ins\nZ|\n':f.conditioning.abc.replace('C4|','C4|D4|').replace('Z|','Z2|'));
  const inputTiming=inspectContinuationScoreTiming(f.conditioning.abc),generatedTiming=inspectContinuationScoreTiming(actualAbc);
  const sourceSemantic=Buffer.alloc(P*4),semantic=Buffer.alloc(N*4);for(let n=0;n<N;n++)semantic.writeInt32LE(n%32768,n*4);semantic.copy(sourceSemantic,0,0,P*4);
  const native={schemaVersion:engine.nativeResult,mode:'continue_recording',jobId:f.job.id,sourcePrefixFrames:P,totalSemanticFrames:N,newSemanticFrames:N-P,prefixCodeEquality:true,latentFloats:64*N,
    full:{sampleRateHz:48000,channels:2,sampleCount:1920*N-64},suffix:{sampleRateHz:48000,channels:2,startFrame:1920*P,endFrame:1920*N-64,sampleCount:1920*(N-P)-64},
    abc:{scoreBars:generatedTiming.barCount,scoreDurationSeconds:generatedTiming.nativeScoreDurationSeconds,truncated:false,repaired:false,inputPrefixBytePreserved:actualAbc.startsWith(f.conditioning.abc),inputScoreBars:inputTiming.barCount,inputScoreDurationSeconds:inputTiming.nativeScoreDurationSeconds,transformationsPossible:true},semantic:{budget,minimum,budgetBasis:settings.generation.semanticBudgetExplicit?'explicit-semantic-budget-v1':mode==='abc_prefix'?'abc-prefix-added-bars-final-clock-v1':'complete-total-score-v1',truncated:true},
    context:{limit:24576,planningPrefixTokens:mode==='complete_abc'?0:100,positivePrefixTokens,negativePrefixTokens,sourcePrefixFrames:P,flowChunkFrames:Math.floor((24576-positivePrefixTokens-3)/2)},
    effective:{...settings,generation:{...settings.generation,semantic:{...settings.generation.semantic,minTokens:minimum,maxTokens:budget}},seed:f.request.seed},contextBudgetAdjusted:settings.generation.semanticBudgetExplicit&&budget!==settings.generation.semantic.maxTokens};
  const log=Buffer.from(`[yue2] backend: CUDA\n[yue2] backend: CUDA\nCONTINUATION_PROGRESS complete 1 1\nQUAL_AUDIO_COVERAGE offset_samples=0 count_samples=${monoSamples} padded_samples=0 merged_tail=0 feature_frames=${P}\nQUAL_AUDIO_COVERAGE_TOTAL original_samples=${monoSamples} covered_samples=${monoSamples} dropped_samples=0 padded_samples=0\n`);
  const artifacts={};
  for(const [key,file,bytes] of [['sourceSemantic','output/source-semantic.i32',sourceSemantic],['semantic','output/semantic.i32',semantic],['abcTokens','output/abc-tokens.i32',Buffer.alloc(40)],['latents','output/latent.f32',Buffer.alloc(N*64*4)],['abc','output/conditioning.abc',Buffer.from(actualAbc)],['full','output/full.wav',full],['suffix','output/suffix.wav',suffix],['tokenizerInput','output/tokenizer-input-mono24.f32',Buffer.alloc(monoSamples*4)],['nativeResult','output/native-result.json',Buffer.from(JSON.stringify(native))],['log','logs/continue.log',log]]){await writeFile(path.join(root,file),bytes);artifacts[key]={path:file,sha256:sha(bytes),byteCount:bytes.length};}
  const receipt={schemaVersion:'serviceroad.continuation.result.v1',mode:'continue_recording',status:'completed',jobId:f.job.id,requestSha256:sha(requestBytes),request,source:request.source,conditioning:request.conditioning,startedAt:'2026-10-16T17:00:01Z',finishedAt:'2026-10-16T17:01:01Z',
    runtime:{engineCommit:engine.engineCommit,ggmlCommit:engine.ggmlCommit,patches:{'runtime-input-lifetime.patch':engine.patches.narInputLifetime,'semantic-tail-coverage.patch':engine.patches.semanticTailCoverage,'continuation-prefix-budget.patch.json':engine.patches.continuationPrefixBudget},modelFiles:Object.fromEntries(Object.entries(engine.models).map(([name,sha256])=>[name,{sha256}])),executableSha256:runtime.engineSha256,runnerSha256:runtime.runnerSha256,requestedDevice:'cuda',attention:settings.runtime.attention,threads:settings.runtime.threads,stages:[{stage:'continue',exitCode:0,logPath:'logs/continue.log',logSha256:sha(log),observedBackendLines:['[yue2] backend: CUDA','[yue2] backend: CUDA']}]},
    coverage:{selectedFrames48k:selectedFrames,monoSamples24k:monoSamples,expectedTokenCount:P,observedTokenCount:P,processedSamples24k:monoSamples,windows:[{offset:0,count:monoSamples,paddingSamples:0,mergedTail:false,featureFrames:P}],paddingSamples:0,droppedSamples:0},nativeResult:native,artifacts};
  const conversion={original:f.job.source,canonical:{sha256:sha(selected)},originalPreserved:true,noStretch:true};
  for(const [file,bytes]of [['request.json',requestBytes],['input/selected.wav',selected],['input/conditioning.abc',inputBytes],['source-conversion.json',Buffer.from(JSON.stringify(conversion))],['conditioning-evidence.json',Buffer.from(JSON.stringify(f.conditioning))]])await writeFile(path.join(root,file),bytes);
  const save=async()=>{await writeFile(path.join(root,'output/native-result.json'),JSON.stringify(native));const b=await readFile(path.join(root,'output/native-result.json'));artifacts.nativeResult.sha256=sha(b);artifacts.nativeResult.byteCount=b.length;await writeFile(path.join(root,'result.json'),JSON.stringify(receipt));};await save();
  const mutateArtifact=async(key,mutate)=>{const d=artifacts[key],b=await readFile(path.join(root,d.path));mutate(b);await writeFile(path.join(root,d.path),b);d.sha256=sha(b);await save();};
  return {...f,root,native,receipt,result:{workDir:root,request,requestSha256:sha(requestBytes),runtime},save,mutateArtifact};
}
test('full source prefix and exact1920P suffix derive distinct verified output identities',async t=>{const f=await fixture(t),v=await verifyContinuationResult(f.job,f.result);assert.equal(v.measured.sampleCount,191936);assert.equal(v.fullMeasured.sampleCount,383936);assert.equal(v.receipt.nativeResult.semantic.truncated,true);assert.equal(v.selected.sampleCount,192000);});
test('no new semantics, changed source prefix, bad lattice and forged suffix all fail',async t=>{
  for(const change of [async f=>{f.native.totalSemanticFrames=100;await f.save();},async f=>f.mutateArtifact('semantic',b=>b.writeInt32LE(999,0)),async f=>{f.native.suffix.startFrame-=64;await f.save();},async f=>f.mutateArtifact('suffix',b=>b.writeFloatLE(.9,44))]){const f=await fixture(t);await change(f);await assert.rejects(verifyContinuationResult(f.job,f.result));}
});
test('changed canonical WAV, input ABC and dropped source tail cannot verify',async t=>{
  for(const change of [async f=>{const p=path.join(f.root,'input/selected.wav'),b=await readFile(p);b.writeFloatLE(.99,44);await writeFile(p,b);},async f=>writeFile(path.join(f.root,'input/conditioning.abc'),'prompt text'),async f=>{f.receipt.coverage.droppedSamples=1;await f.save();},async f=>{f.receipt.runtime.runnerSha256='f'.repeat(64);await f.save();}]){const f=await fixture(t);await change(f);await assert.rejects(verifyContinuationResult(f.job,f.result));}
});
test('native context and observed CUDA evidence cannot be replaced by metadata claims',async t=>{
  for(const change of [async f=>{f.native.context.positivePrefixTokens=24500;await f.save();},async f=>{const d=f.receipt.artifacts.log,b=Buffer.from('CPU only\n');await writeFile(path.join(f.root,d.path),b);d.sha256=sha(b);d.byteCount=b.length;f.receipt.runtime.stages[0].logSha256=d.sha256;await f.save();}]){const f=await fixture(t);await change(f);await assert.rejects(verifyContinuationResult(f.job,f.result));}
});
test('missing or forged added-score timing patch identity cannot verify',async t=>{
  assert.match(engine.patches.continuationPrefixBudget,/^[a-f0-9]{64}$/);
  for(const hash of [undefined,'f'.repeat(64)]){
    const f=await fixture(t);f.receipt.runtime.patches['continuation-prefix-budget.patch.json']=hash;await f.save();
    await assert.rejects(verifyContinuationResult(f.job,f.result),/runtime patch changed: continuation-prefix-budget/);
  }
});
test('float32 native effective settings compare against actual native precision',async t=>{const f=await fixture(t);f.native.effective=structuredClone(f.native.effective);for(const lane of ['abc','semantic'])for(const key of ['temperature','topP','repetitionPenalty'])f.native.effective.generation[lane][key]=Math.fround(f.native.effective.generation[lane][key]);await f.save();await verifyContinuationResult(f.job,f.result);});
test('retention saves full+suffix and finalization imports separate stable single-Take generations',async t=>{
  const f=await fixture(t),saved=[],imports=new Map();const retained=await retainContinuationResult(f.job,f.result,{persistAsset:async x=>{saved.push(x);return {asset:{id:stableUuid(sha(x.bytes)),sha256:sha(x.bytes),byteCount:x.bytes.length}};}});
  assert.notEqual(retained.audioAssetId,retained.fullAudioAssetId);assert.ok(saved.find(x=>x.metadata.kind==='forward_continuation_suffix').provenance.derivation);
  const output=await finalizeContinuationResult(f.job,retained,{getSongAudioSource:async()=>({}),getAsset:async()=>({sha256:f.job.source.sha256}),importCompletedGeneration:async x=>{imports.set(x.generationId,x);return {generationId:x.generationId};},getGenerationResult:async id=>{const x=imports.get(id),isFull=x.requestJson.outputKind==='full';return {generation:{id,songId:f.job.songId,status:'succeeded',requestHash:x.requestHash},takes:[{id:x.takes[0].takeId,audio:{id:isFull?retained.fullAudioAssetId:retained.audioAssetId,sha256:isFull?retained.fullOutputSha256:retained.outputSha256,byteCount:isFull?retained.fullMeasured.byteCount:retained.measured.byteCount},receipt:{id:retained.receiptAssetId,sha256:retained.receiptSha256},score:null}]};}});
  assert.equal(imports.size,2);assert.notEqual(output.generationId,output.fullOutput.generationId);assert.equal(output.assetId,retained.audioAssetId);assert.equal(output.continuation.generationOutcome.semanticTruncated,true);
});
test('unverified persisted artifact blocks all Take publication',async t=>{const f=await fixture(t);await assert.rejects(retainContinuationResult(f.job,f.result,{persistAsset:async x=>({asset:{id:stableUuid('bad'),sha256:'f'.repeat(64),byteCount:x.bytes.length}})}),/Saved continuation/);});

test('actual native runner validates app file-job request without opening models or launching inference',async t=>{
  const f=await fixture(t),runner=new URL('../../../infra/continuation/runner.py',import.meta.url);
  await rm(path.join(f.root,'result.json'));
  // The runtime schema-only switch returns before opening engine/model paths.
  const {stdout}=await promisify(execFile)('python3',[runner.pathname,'--request',path.join(f.root,'request.json'),'--models','/tmp/continuation-no-models','--engine','/tmp/continuation-no-engine','--timeout-seconds','1','--validate-only']);
  const checked=JSON.parse(stdout);assert.equal(checked.valid,true);assert.equal(checked.requestSha256,f.result.requestSha256);
});

test('mixed-meter input and generated receipts retain native estimates separately from canonical timelines',async t=>{
  const f=await fixture(t,{mixedMeter:true}),verified=await verifyContinuationResult(f.job,f.result);
  const input=verified.scoreTiming.input,generated=verified.scoreTiming.generated;
  assert.equal(input.nativeScoreDurationSeconds,5);assert.equal(input.canonicalTimelineDurationSeconds,4);
  assert.equal(generated.nativeScoreDurationSeconds,7.5);assert.equal(generated.canonicalTimelineDurationSeconds,6.5);
  for(const timing of [input,generated]){assert.equal(timing.nativeMinusCanonicalSeconds,1);assert.equal(timing.nativeCanonicalTimingAgree,false);assert.equal(timing.nativeMeterChangeAdherenceVerified,false);assert.equal(timing.exactAcousticClock,false);assert.equal(timing.nativeTimingBasis,'last-standalone-meter-and-tempo');}
  const saved=[],retained=await retainContinuationResult(f.job,f.result,{persistAsset:async item=>{saved.push(item);return{asset:{id:stableUuid(sha(item.bytes)),sha256:sha(item.bytes),byteCount:item.bytes.length}};}});
  assert.deepEqual(retained.receipt.serviceRoad.scoreTiming,verified.scoreTiming);
  const stored=JSON.parse(saved.find(item=>item.metadata.kind==='continuation_generation_receipt').bytes);assert.deepEqual(stored.serviceRoad.scoreTiming,verified.scoreTiming);
  assert.equal(stored.nativeResult.abc.scoreDurationSeconds,7.5);assert.equal(stored.nativeResult.abc.inputScoreDurationSeconds,5);
});
test('mixed-meter canonical duration cannot masquerade as native input or generated receipt timing',async t=>{
  for(const [key,value]of[['scoreDurationSeconds',6.5],['inputScoreDurationSeconds',4]]){const f=await fixture(t,{mixedMeter:true});f.native.abc[key]=value;await f.save();await assert.rejects(verifyContinuationResult(f.job,f.result),/score extent/);}
});

function scoreAbc(bars,tempo=125) {
  let abc=`X:1\nT:\nM:4/4\nL:1/4\nQ:1/4=${tempo}\nV: Vocal clef=treble name="Vocal Melody" snm="Vocal"\nV: Ins clef=treble name="Ins Melody" snm="Inst."\nK:C\n`;
  for(let left=bars;left>0;left-=4){const count=Math.min(left,4);abc+=`V: Vocal\n${'C4|'.repeat(count)}\nV: Ins\n${'Z|'.repeat(count)}\n`;}
  return abc;
}

test('recorded 6-to-10-bar score at 125 BPM uses 192 added frames despite a 200-frame source',async t=>{
  const inputAbc=scoreAbc(6),generatedAbc=inputAbc+'V: Vocal\nD4|E4|F4|G4|\nV: Ins\nZ4|\n';
  const f=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:192,budget:242,newFrames:192});
  const verified=await verifyContinuationResult(f.job,f.result),native=verified.receipt.nativeResult;
  assert.equal(verified.scoreTiming.input.barCount,6);assert.equal(verified.scoreTiming.generated.barCount,10);
  assert.equal(native.sourcePrefixFrames,200);assert.equal(native.abc.scoreDurationSeconds,19.2);
  assert.equal(native.semantic.minimum,192);assert.equal(native.effective.generation.semantic.minTokens,192);
  assert.equal(native.semantic.budget,242);assert.equal(native.newSemanticFrames,192);
  assert.equal(native.semantic.budgetBasis,'abc-prefix-added-bars-final-clock-v1');
  assert.equal(Math.ceil(native.abc.scoreDurationSeconds*25)-native.sourcePrefixFrames,280,'The old whole-score/source subtraction must differ from the verified floor.');
});

test('added-bar floor uses the generated final native meter and tempo, not two different score clocks',async t=>{
  const inputAbc=scoreAbc(6),generatedAbc=inputAbc.replace('Q:1/4=125','Q:1/4=100')+'V: Vocal\nM:3/4\nD3|E3|F3|G3|\nV: Ins\nM:3/4\nZ4|\n';
  const f=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:180,budget:230,newFrames:180});
  const verified=await verifyContinuationResult(f.job,f.result);
  assert.equal(verified.scoreTiming.input.nativeScoreDurationSeconds,11.52);
  assert.equal(verified.scoreTiming.generated.nativeScoreDurationSeconds,18);
  assert.equal(verified.scoreTiming.generated.nativeSecondsPerBar,1.8);
  assert.equal(verified.scoreTiming.generated.canonicalTimelineDurationSeconds,21.6);
  assert.equal(verified.receipt.nativeResult.semantic.minimum,180);
  assert.equal(verified.receipt.nativeResult.effective.generation.semantic.minTokens,180);
});

test('complete-score and explicit-budget branches retain their existing duration meanings',async t=>{
  const total=scoreAbc(10),complete=await fixture(t,{inputAbc:total,generatedAbc:total,mode:'complete_abc',sourceSeconds:8,minimum:280,budget:330,newFrames:280});
  const verified=await verifyContinuationResult(complete.job,complete.result);
  assert.equal(verified.receipt.nativeResult.semantic.minimum,280);
  assert.equal(verified.receipt.nativeResult.semantic.budgetBasis,'complete-total-score-v1');
  for(const mode of ['abc_prefix','complete_abc']){
    const abc=scoreAbc(1),f=await fixture(t,{inputAbc:abc,generatedAbc:abc,mode,sourceSeconds:8,minimum:12,budget:300,newFrames:100,generation:{semanticBudgetExplicit:true,semantic:{minTokens:12,maxTokens:300}}});
    const explicit=await verifyContinuationResult(f.job,f.result);
    assert.equal(explicit.receipt.nativeResult.semantic.minimum,12);
    assert.equal(explicit.receipt.nativeResult.semantic.budget,300);
    assert.equal(explicit.receipt.nativeResult.semantic.budgetBasis,'explicit-semantic-budget-v1');
  }
});

test('forged semantic minimum, branch basis, old prefix floor and excess ending allowance are rejected',async t=>{
  const inputAbc=scoreAbc(6),generatedAbc=inputAbc+'V: Vocal\nD4|E4|F4|G4|\nV: Ins\nZ4|\n';
  for(const change of [
    f=>{f.native.semantic.minimum=191;},
    f=>{delete f.native.semantic.minimum;},
    f=>{f.native.effective.generation.semantic.minTokens=191;},
    f=>{f.native.semantic.minimum=f.native.effective.generation.semantic.minTokens=280;},
    f=>{f.native.semantic.budgetBasis='complete-total-score-v1';},
    f=>{delete f.native.semantic.budgetBasis;},
    f=>{f.native.semantic.budget=f.native.effective.generation.semantic.maxTokens=243;}
  ]){
    const f=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:192,budget:242,newFrames:192});change(f);await f.save();
    await assert.rejects(verifyContinuationResult(f.job,f.result),/frame floor\/budget/);
  }
  const short=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:192,budget:242,newFrames:191});
  await assert.rejects(verifyContinuationResult(short.job,short.result),/frame floor\/budget/);
  for(const generatedAbc of [inputAbc,scoreAbc(5)]){
    const f=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:1,budget:51,newFrames:1});
    await assert.rejects(verifyContinuationResult(f.job,f.result),/does not add score bars/);
  }
});

test('normal continuation retains context-reduced budgets and checks the active guidance lane',async t=>{
  const inputAbc=scoreAbc(6),generatedAbc=inputAbc+'V: Vocal\nD4|E4|F4|G4|\nV: Ins\nZ4|\n';
  for(const context of [{positivePrefixTokens:24176},{generation:{guidanceScale:2},negativePrefixTokens:24176}]){
    const f=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:192,budget:200,newFrames:200,...context});
    await verifyContinuationResult(f.job,f.result);
    f.native.semantic.budget=f.native.effective.generation.semantic.maxTokens=201;await f.save();
    await assert.rejects(verifyContinuationResult(f.job,f.result),/shared context/);
  }
  const unguided=await fixture(t,{inputAbc,generatedAbc,sourceSeconds:8,minimum:192,budget:242,newFrames:192,negativePrefixTokens:24500});
  await verifyContinuationResult(unguided.job,unguided.result);
});
