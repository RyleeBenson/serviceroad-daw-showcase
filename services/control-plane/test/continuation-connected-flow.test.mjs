// Connected offline application contract. SQL/Blob, codec and inference are
// explicit synthetic boundaries; no GPU, author-model or musical claim is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { continuationFixture, floatWav } from './fixtures/continuation-fixture.mjs';
import { syntheticContinuationRuntime } from './fixtures/continuation-runtime.mjs';
import { stableUuid as id, stableJson, sha256Hex as sha } from '../src/domain.mjs';
import { blankSongPlan, validateSongPlanDocument } from '../src/song-plan.mjs';
import { compileConversationAudioAction, conversationAudioContext } from '../src/conversation-audio-contract.mjs';
import { executeConversationAudioAction, observeConversationAudioAction } from '../src/conversation-audio-api.mjs';
import { dispatchAudioTranscriptionRoute } from '../src/audio-transcription-api.mjs';
import { parseAuthorTranscriptionResponse } from '../src/audio-transcription-author-response.mjs';
import { expectedAttachmentDocument } from '../src/conversation-source-preparation.mjs';
import { createProductionStageStore } from '../src/production-stage-store.mjs';
import { readConversationContinuationPreparation, startConversationContinuationPreparation } from '../src/continuation-preparation.mjs';
import { dispatchContinuationRoute } from '../src/continuation-api.mjs';
import { createContinuationJobStore } from '../src/continuation-job-store.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { runContinuationJob } from '../src/continuation-worker-core.mjs';
import { prepareContinuationInput } from '../src/continuation-native-adapter.mjs';
import { retainContinuationResult, finalizeContinuationResult } from '../src/continuation-result.mjs';
import { CONTINUATION_ENGINE as engine } from '../src/continuation-contract.mjs';
import { keepConversationAudioCandidate } from '../src/conversation-audio-keep.mjs';
const hash = value => sha(stableJson(value));

// A deliberately synthetic model response, validated by the real result reader.
// It binds the actual app-prepared files and never stands in for acoustics.
async function writeSyntheticNativeResponse(job, prepared) {
  const {workDir:root,request,runtime} = prepared;
  for(const dir of ['output','logs']) await mkdir(path.join(root,dir));
  const P=100,N=200,full=floatWav(1920*N-64),suffix=floatWav(1920*(N-P)-64,2,full.subarray(44+1920*P*8));
  const semantic=Buffer.alloc(N*4); for(let n=0;n<N;n++)semantic.writeInt32LE(n,n*4);
  const settings={generation:request.generation,runtime:request.runtime,extension:request.extension};
  const native={schemaVersion:engine.nativeResult,mode:'continue_recording',jobId:job.id,sourcePrefixFrames:P,totalSemanticFrames:N,newSemanticFrames:N-P,prefixCodeEquality:true,latentFloats:64*N,
    full:{sampleRateHz:48000,channels:2,sampleCount:1920*N-64},suffix:{sampleRateHz:48000,channels:2,startFrame:1920*P,endFrame:1920*N-64,sampleCount:1920*(N-P)-64},
    abc:{scoreBars:2,scoreDurationSeconds:8,truncated:false,repaired:false,inputPrefixBytePreserved:false,inputScoreBars:1,inputScoreDurationSeconds:4,transformationsPossible:true},semantic:{budget:100,minimum:100,budgetBasis:'abc-prefix-added-bars-final-clock-v1',truncated:true},
    context:{limit:24576,planningPrefixTokens:100,positivePrefixTokens:200,negativePrefixTokens:180,sourcePrefixFrames:P,flowChunkFrames:12186},
    effective:{...settings,generation:{...settings.generation,semantic:{...settings.generation.semantic,minTokens:100,maxTokens:100}},seed:request.seed},contextBudgetAdjusted:false};
  const log=Buffer.from('[yue2] backend: CUDA\n[yue2] backend: CUDA\nCONTINUATION_PROGRESS complete 1 1\nQUAL_AUDIO_COVERAGE offset_samples=0 count_samples=96000 padded_samples=0 merged_tail=0 feature_frames=100\nQUAL_AUDIO_COVERAGE_TOTAL original_samples=96000 covered_samples=96000 dropped_samples=0 padded_samples=0\n');
  const artifacts={},tokenizerInput=Buffer.alloc(96000*4);for(let offset=0;offset<tokenizerInput.length;offset+=4)tokenizerInput.writeFloatLE(.125,offset);
  const abc=job.conditioning.abc.replace('C4|','C4|D4|').replace('Z|','Z2|');
  for(const[key,file,bytes]of[
    ['sourceSemantic','output/source-semantic.i32',semantic.subarray(0,P*4)],['semantic','output/semantic.i32',semantic],['abcTokens','output/abc-tokens.i32',Buffer.alloc(40)],
    ['latents','output/latent.f32',Buffer.alloc(N*64*4)],['abc','output/conditioning.abc',Buffer.from(abc)],['full','output/full.wav',full],['suffix','output/suffix.wav',suffix],
    ['tokenizerInput','output/tokenizer-input-mono24.f32',tokenizerInput],['nativeResult','output/native-result.json',Buffer.from(JSON.stringify(native))],['log','logs/continue.log',log]]) {
    await writeFile(path.join(root,file),bytes); artifacts[key]={path:file,sha256:sha(bytes),byteCount:bytes.length};
  }
  const receipt={schemaVersion:'serviceroad.continuation.result.v1',mode:'continue_recording',status:'completed',jobId:job.id,requestSha256:prepared.requestSha256,request,source:request.source,conditioning:request.conditioning,
    startedAt:'2026-10-16T17:00:01Z',finishedAt:'2026-10-16T17:01:01Z',
    runtime:{engineCommit:engine.engineCommit,ggmlCommit:engine.ggmlCommit,patches:{'runtime-input-lifetime.patch':engine.patches.narInputLifetime,'semantic-tail-coverage.patch':engine.patches.semanticTailCoverage,'continuation-prefix-budget.patch.json':engine.patches.continuationPrefixBudget},
      modelFiles:Object.fromEntries(Object.entries(engine.models).map(([name,sha256])=>[name,{sha256}])),executableSha256:runtime.engineSha256,runnerSha256:runtime.runnerSha256,requestedDevice:'cuda',attention:request.runtime.attention,threads:request.runtime.threads,
      stages:[{stage:'continue',exitCode:0,logPath:'logs/continue.log',logSha256:sha(log),observedBackendLines:['[yue2] backend: CUDA','[yue2] backend: CUDA']}]},
    coverage:{selectedFrames48k:192000,monoSamples24k:96000,expectedTokenCount:P,observedTokenCount:P,processedSamples24k:96000,windows:[{offset:0,count:96000,paddingSamples:0,mergedTail:false,featureFrames:100}],paddingSamples:0,droppedSamples:0},nativeResult:native,artifacts};
  await writeFile(path.join(root,'result.json'),JSON.stringify(receipt));
}

async function fixture(t, {durationSeconds=4} = {}) {
  const root=await mkdtemp(path.join(tmpdir(),'continuation-connected-'));t.after(()=>rm(root,{recursive:true,force:true}));
  // Actual original PCM has a selected constant signal and zero outside it.
  // The injected codec is a protocol fixture, not a resampler qualification.
  const originalBytes=floatWav(220500,2,Buffer.alloc(220500*8));originalBytes.writeUInt32LE(44100,24);originalBytes.writeUInt32LE(44100*8,28);
  for(let sample=100;sample<176500;sample++)for(let channel=0;channel<2;channel++)originalBytes.writeFloatLE(.125,44+(sample*2+channel)*4);
  const f=continuationFixture({originalBytes}),song={id:f.source.songId,projectId:f.job.projectId};
  const baseRevisionId=id('connected-base'),regionId=id('connected-source-region'),trackId=id('connected-source-track');
  const asset={id:f.source.assetId,sha256:sha(originalBytes),byteCount:originalBytes.length,contentType:'audio/wav',channels:2,sampleRateHz:44100,blobName:'in-memory/original.wav',metadata:{role:'source'}};
  const region={id:regionId,sourceAssetId:asset.id,...f.source.region};
  const sourceRecord={songId:song.id,asset,role:'source',decodeSampleRateHz:44100,sampleCount:220500};
  const workbench={assets:[sourceRecord],regions:[region]};
  const document=validateSongPlanDocument({...blankSongPlan(),arrangement:{schemaVersion:1,id:id('connected-arrangement'),renderSampleRateHz:48000,
    grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},
    tracks:[{id:trackId,name:'Retained original',kind:'sample',role:'guitar',muted:false,solo:false,gainDb:-2,pan:.25,locks:[]}],
    clips:[{id:id('connected-original-clip'),trackId,source:{assetId:asset.id,sha256:asset.sha256,sampleRateHz:44100,startSample:100,endSample:176500,audioRegionId:regionId},timelineStartFrame:12000,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,playbackRate:1,locks:['source']}]}});
  const initial={id:baseRevisionId,document};let revision=initial,refs=[],originalReference=null,publication=null,sourceWrites=0,keepWrites=0,inferenceCalls=0,codecCalls=0,attachCalls=0,importCalls=0,atomicSourceReads=0,loseImportAck=true,loseKeepAck=true;
  const revisions=new Map([[initial.id,initial]]),assets=new Map([[asset.id,asset]]),bytesById=new Map([[asset.id,originalBytes]]),imports=new Map();
  const originalAssetSnapshot=structuredClone(asset);
  // Bind retained author response to a concrete prepared PCM object as well as
  // its exact original Asset/range. No author inference is executed by this test.
  const pcm16=Buffer.alloc(192044);pcm16.write('RIFF');pcm16.writeUInt32LE(192036,4);pcm16.write('WAVEfmt ',8);pcm16.writeUInt32LE(16,16);pcm16.writeUInt16LE(1,20);pcm16.writeUInt16LE(1,22);pcm16.writeUInt32LE(24000,24);pcm16.writeUInt32LE(48000,28);pcm16.writeUInt16LE(2,32);pcm16.writeUInt16LE(16,34);pcm16.write('data',36);pcm16.writeUInt32LE(192000,40);for(let i=44;i<pcm16.length;i+=2)pcm16.writeInt16LE(4096,i);
  const attempt=structuredClone(f.attempt);attempt.hasRawResponse=true;
  attempt.identity.options.preparation.prepared.sha256=sha(pcm16);
  const envelope=JSON.parse(Buffer.from(attempt.rawResponse.bodyBase64,'base64'));envelope.preparedWav.sha256=sha(pcm16);
  const responseBytes=Buffer.from(JSON.stringify(envelope));attempt.rawResponse={complete:true,status:200,bodyBase64:responseBytes.toString('base64'),bodySha256:sha(responseBytes),bytes:responseBytes.length};
  attempt.result=parseAuthorTranscriptionResponse(attempt.rawResponse,{identity:attempt.identity.options.providerIdentity,preparedInput:{receipt:attempt.identity.options.preparation}});
  let retainedRequestId=null;
  const readAttempt=async({songId,requestId})=>{assert.equal(songId,song.id);assert.ok(originalReference);if(retainedRequestId===null){retainedRequestId=requestId;Object.assign(attempt.identity,{requestId,baseRevisionId,refId:originalReference.id,referenceSha256:originalReference.contentHash});}else assert.equal(requestId,retainedRequestId,'Reopening must read the original author attempt');return structuredClone(attempt);};
  const saveReference=snapshot=>{const body=structuredClone(snapshot);delete body.id;delete body.contentHash;delete body.createdAt;const contentHash=hash(body);return {...body,contentHash,id:id(`connected-reference:${contentHash}`)};};
  const getSongPlan=async()=>({songId:song.id,currentRevision:revision});
  const getAsset=async assetId=>assets.get(assetId);
  const getGenerationResult=async generationId=>{const record=imports.get(generationId);if(!record)return null;return{generation:{id:generationId,songId:record.songId,status:'succeeded',requestHash:record.requestHash},takes:record.takes.map(take=>({id:take.takeId,audio:assets.get(take.audioAssetId),receipt:assets.get(take.receiptAssetId),score:null}))};};
  const shared={getSongPlan,getAsset,getSong:async()=>song,getSongAudioSource:async(songId,assetId)=>songId===song.id&&assetId===asset.id?sourceRecord:null,
    getSongTakeAudioSource:async(songId,takeId)=>{for(const imported of imports.values())for(const take of imported.takes)if(imported.songId===songId&&take.takeId===takeId)return{takeId,asset:assets.get(take.audioAssetId)};return null;},
    listMusicReferences:async()=>structuredClone(refs),listAudioWorkbench:async()=>workbench,readTranscriptionAttempt:readAttempt,
    readAudioPlanRevision:async(songId,revisionId)=>songId===song.id?revisions.get(revisionId):null,isSongAssetLinked:async(songId,assetId)=>songId===song.id&&assets.has(assetId),
    saveMusicReference:async({songId,snapshot})=>{assert.equal(songId,song.id);originalReference=saveReference(snapshot);refs=[originalReference];return originalReference;},
    createConfiguredAudioTranscriptionRuntime:async()=>({preparationLimits:{maxDurationSeconds:300}})};
  const transcriptionDeps={song:shared.getSong,plan:getSongPlan,asset:getAsset,linked:shared.isSongAssetLinked,workbench:shared.listAudioWorkbench,
    provider:{configured:false,identity:attempt.identity.options.providerIdentity},attempts:{read:readAttempt,start:()=>assert.fail('A retained author response must never dispatch again')},readSource:async()=>Buffer.from(originalBytes),
    repo:{listMusicReferences:shared.listMusicReferences,replaceMusicReferenceAndRebindPlan:async({songId,baseRevisionId:base,snapshot,supersedesReferenceId})=>{
      assert.equal(songId,song.id);assert.equal(base,revision.id);assert.equal(supersedesReferenceId,originalReference.id);sourceWrites++;
      const reference=saveReference(snapshot),next={id:id('connected-attached'),parentRevisionId:revision.id,document:expectedAttachmentDocument(revision.document,supersedesReferenceId,reference.id,revision.id)};
      refs=[reference];revision=next;revisions.set(next.id,next);return{reference,plan:{songId:song.id,currentRevision:revision}};
    }}};
  shared.dispatchAudioTranscriptionRoute=async route=>{if(route.pathname.endsWith('/attach'))attachCalls++;return dispatchAudioTranscriptionRoute(route,transcriptionDeps);};
  const prepStore=createProductionStageStore({production:false,rootDirectory:path.join(root,'preparation'),namespace:'continuation-source-preparation'});
  const prepDeps={...shared,store:prepStore};
  const jobRoot=path.join(root,'jobs'),runtime=syntheticContinuationRuntime({workRoot:path.join(root,'native')});
  let jobs=createContinuationJobs({enabled:true,store:createContinuationJobStore({production:false,rootDirectory:jobRoot})});
  await jobs.reportWorker({workerId:'offline-synthetic-worker',ready:true,runtime});
  const identity={subject:'connected-offline-owner'};
  const apiDeps={...shared,identity,getGenerationResult,getSongPlanPublication:async({publication:expected})=>publication?.publication.publicationId===expected.publicationId?{...publication,currentRevision:revision}:null,
    dispatchContinuationRoute:route=>dispatchContinuationRoute(route,{...shared,jobs}),
    readConversationContinuationPreparation:action=>readConversationContinuationPreparation(action,prepDeps),
    startConversationContinuationPreparation:(action,options)=>startConversationContinuationPreparation(action,{...prepDeps,...options})};
  const raw={kind:'continue_recording',label:'Continue this recording',plan:['Develop the selected recorded phrase'],requestedRole:'continuation',style:'Develop the existing phrase',tempoBpm:null,durationSeconds,
    sourceAssetId:asset.id,sourceRegionId:regionId,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null};
  const request={message:'Continue this recording for four more seconds',requestKey:'connected-source-continuation',baseRevisionId,context:{kind:'audio_region',id:regionId},materials:null};
  const action=compileConversationAudioAction({raw,song,revision,request,requestMessageId:id('connected-owner-message'),audioContext:conversationAudioContext(workbench,document,request.context,refs,song.id)});
  const sourceDeps={...shared,attempts:{read:readAttempt},downloadBlob:async(blobName,offset,count)=>{assert.equal(blobName,asset.blobName);assert.equal(offset,0);assert.equal(count,originalBytes.length+1);return{readableStreamBody:Readable.from([originalBytes])};},
    analyzeAudio:async originalPath=>{assert.deepEqual(await readFile(originalPath),originalBytes);return{sampleRateHz:44100,sampleCount:220500,channels:2,ffmpegVersion:'synthetic-codec-boundary'};},
    runProcess:async(exe,args)=>{codecCalls++;assert.equal(exe,'/usr/bin/ffmpeg');assert.equal(args[args.indexOf('-af')+1],'atrim=start_sample=100:end_sample=176500,asetpts=PTS-STARTPTS,aresample=48000');const pcm=Buffer.alloc(192000*8);for(let i=0;i<pcm.length;i+=4)pcm.writeFloatLE(.125,i);await writeFile(args.at(-1),pcm);}};
  const persistAsset=async input=>{const assetId=id(`retained:${sha(input.bytes)}`),saved={id:assetId,sha256:sha(input.bytes),byteCount:input.bytes.length,contentType:input.contentType,sampleRateHz:input.sampleRateHz,channels:input.channels,
      metadata:structuredClone(input.metadata),provenance:structuredClone(input.provenance),decodedSampleCount:input.metadata?.decodedSampleCount};assets.set(assetId,saved);bytesById.set(assetId,Buffer.from(input.bytes));return{asset:saved};};
  const finalizeDeps={...shared,getGenerationResult,importCompletedGeneration:async input=>{importCalls++;const prior=imports.get(input.generationId);if(prior)assert.equal(prior.requestHash,input.requestHash);else imports.set(input.generationId,structuredClone(input));
    if(input.requestJson.outputKind==='suffix'&&loseImportAck){loseImportAck=false;throw new Error('Synthetic lost SQL commit acknowledgement');}return{generationId:input.generationId};}};
  const worker={execute:async(job,options)=>{const prepared=await prepareContinuationInput(job,options,runtime,sourceDeps);await options.beforeDispatch();await options.onStage('continue');inferenceCalls++;await writeSyntheticNativeResponse(job,prepared);return prepared;},
    retainResult:(job,result)=>retainContinuationResult(job,result,{persistAsset}),finalize:(job,retained)=>finalizeContinuationResult(job,retained,finalizeDeps)};
  // Exercise the real atomic source validator against injected SQL rows. Only
  // the SQL driver's request/query boundary is substituted here.
  const Sql={UniqueIdentifier:'synthetic-uuid-type',Request:class {
    constructor(tx){assert.equal(tx,'synthetic-locked-transaction');this.values={};}
    input(name,type,value){assert.equal(type,'synthetic-uuid-type');this.values[name]=value;return this;}
    async query(statement){atomicSourceReads++;assert.match(statement,/UPDLOCK,HOLDLOCK/);assert.equal(this.values.song,song.id);
      if(statement.includes('dbo.AudioRegions')){assert.equal(this.values.region,regionId);return{recordset:[{SourceAssetId:region.sourceAssetId,StartSample:region.startSample,EndSample:region.endSample,SampleRateHz:region.sampleRateHz}]};}
      assert.match(statement,/JOIN dbo.SongAssets/);assert.match(statement,/JOIN dbo.SongAudioAssets/);assert.equal(this.values.asset,asset.id);
      return{recordset:[{AssetId:asset.id,Sha256:asset.sha256,ByteCount:asset.byteCount,Channels:asset.channels,ContentType:asset.contentType,MetadataJson:JSON.stringify(asset.metadata),Role:sourceRecord.role,SampleCount:sourceRecord.sampleCount,DecodeSampleRateHz:sourceRecord.decodeSampleRateHz}]};
    }
  }};
  const keepDeps={...shared,getSongPlanPublication:apiDeps.getSongPlanPublication,getSongAudioRegionSource:shared.getSongAudioSource,getAudioRegion:async()=>region,
    appendSongPlanRevision:async(input,options)=>{await options.beforeWrite({tx:'synthetic-locked-transaction',Sql,currentPlan:{songId:song.id,currentRevision:revision}});keepWrites++;assert.equal(input.songId,song.id);const next={id:id('connected-kept'),parentRevisionId:revision.id,document:input.document};
      revision=next;revisions.set(next.id,next);publication={songId:song.id,publishedRevision:next,currentRevision:next,publication:{...options.publication,status:'saved',planRevisionId:next.id}};
      if(loseKeepAck){loseKeepAck=false;throw new Error('Synthetic lost Keep acknowledgement');}return publication;}};
  return{root,song,asset,originalAssetSnapshot,originalBytes,bytesById,assets,document,initial,action,apiDeps,prepDeps,prepStore,worker,keepDeps,attempt,pcm16,
    get jobs(){return jobs;},get revision(){return revision;},get references(){return refs;},get counts(){return{sourceWrites,keepWrites,inferenceCalls,codecCalls,attachCalls,importCalls,atomicSourceReads};},
    reopenJobs:()=>{jobs=createContinuationJobs({enabled:false,store:createContinuationJobStore({production:false,rootDirectory:jobRoot})});},imports};
}
async function settlePreparation(f){
  for(let n=0;n<200;n++){const result=await readConversationContinuationPreparation(f.action,f.prepDeps);const record=await f.prepStore.readVersioned(f.song.id,f.action.id);if(record?.value.result)return readConversationContinuationPreparation(f.action,f.prepDeps);await new Promise(resolve=>setTimeout(resolve,2));}
  assert.fail('Source preparation did not reach a durable terminal observation');
}

test('ordinary continuation connects exact source attachment through native request, retained suffix, restart and same-Song Keep',async t=>{
  const f=await fixture(t),actionBefore=hash(f.action),originalBefore=sha(f.originalBytes);
  assert.equal(f.action.input.preparation,true);assert.equal(f.action.timelineStartSeconds,4.25);assert.ok(f.action.limitations.some(value=>/Rendered length is approximate/.test(value)));
  assert.equal((await executeConversationAudioAction(f.action,f.apiDeps)).status,'running');
  const prepared=await settlePreparation(f);assert.equal(prepared.status,'prepared',JSON.stringify(prepared));
  assert.equal(prepared.compiledAction.baseRevisionId,f.revision.id);assert.notEqual(f.revision.id,f.initial.id);
  assert.equal(prepared.compiledAction.continuationSourceAdoption.recordingsChanged,false);
  assert.equal(prepared.compiledAction.input.ownerRequest.baseRevisionId,f.initial.id);assert.equal(hash(f.action),actionBefore);
  assert.deepEqual(f.revision.document.arrangement,f.document.arrangement);assert.equal(f.counts.sourceWrites,1);assert.equal(f.counts.attachCalls,1);
  assert.equal(f.references[0].transcription.rawAbc,f.attempt.result.rawAbc);
  assert.equal(f.references[0].transcription.sourceSha256,originalBefore);
  assert.equal(f.attempt.identity.options.preparation.prepared.sha256,sha(f.pcm16));
  const queued=await executeConversationAudioAction(f.action,f.apiDeps);assert.equal(queued.status,'queued');
  const claim=await f.jobs.claim('offline-synthetic-worker');assert.ok(claim);assert.deepEqual(claim.source.region,{startSample:100,endSample:176500,sampleRateHz:44100});
  assert.equal(claim.conditioning.source.sha256,originalBefore);assert.equal(claim.conditioning.rawResponseSha256,f.attempt.rawResponse.bodySha256);assert.equal(claim.conditioning.originalAbc,f.attempt.result.rawAbc);assert.equal(claim.request.transcriptionRequestId,f.attempt.identity.requestId);
  const first=await runContinuationJob({jobs:f.jobs,claim,...f.worker});assert.equal(first.status,'recovery_required',first.error?.stack);
  const nativeDir=path.join(f.root,'native',claim.id),request=JSON.parse(await readFile(path.join(nativeDir,'request.json'),'utf8')),selected=await readFile(path.join(nativeDir,'input/selected.wav'));
  assert.equal(request.mode,'continue_recording');assert.equal(request.source.sha256,sha(selected));assert.equal(request.source.selectedFrames,192000);assert.equal(request.source.sampleRateHz,48000);
  assert.equal(selected.readFloatLE(44),.125);assert.equal(selected.readFloatLE(selected.length-4),.125);
  assert.equal(request.conditioning.sha256,sha(await readFile(path.join(nativeDir,'input/conditioning.abc'))));
  assert.equal(request.conditioning.mode,'abc_prefix');assert.equal(request.extension.naturalMaxSeconds,4);
  assert.deepEqual(JSON.parse(await readFile(path.join(nativeDir,'source-conversion.json'),'utf8')).original,claim.source);
  const evidence=JSON.parse(await readFile(path.join(nativeDir,'conditioning-evidence.json'),'utf8'));assert.deepEqual(evidence,claim.conditioning);
  assert.equal(f.imports.size,2);assert.equal(f.counts.inferenceCalls,1);
  f.reopenJobs();const recovery=await f.jobs.claim('offline-reopened-worker');assert.ok(recovery.retained);
  const recovered=await runContinuationJob({jobs:f.jobs,claim:recovery,...f.worker});assert.equal(recovered.status,'completed',recovered.error?.stack);
  assert.equal(f.counts.inferenceCalls,1);assert.equal(f.counts.codecCalls,1);assert.equal(f.imports.size,2);
  const observed=await observeConversationAudioAction(f.action,f.apiDeps);assert.equal(observed.status,'succeeded',JSON.stringify(observed));
  assert.equal(observed.output.assetId,recovered.output.assetId);assert.notEqual(observed.output.assetId,observed.output.fullOutput.assetId);
  assert.notEqual(recovered.output.generationId,recovered.output.fullOutput.generationId);assert.equal(observed.output.decodedSampleCount,191936);
  const full=f.bytesById.get(observed.output.fullOutput.assetId),suffix=f.bytesById.get(observed.output.assetId);
  assert.deepEqual(suffix.subarray(44),full.subarray(44+192000*8));assert.equal(observed.output.continuation.acousticSeamVerified,false);assert.equal(observed.output.continuation.musicalAcceptance,false);assert.equal(observed.output.continuation.durationPolicy.requestedAddedScoreCeilingSeconds,4);assert.equal(observed.output.continuation.durationPolicy.actualSuffixDurationSeconds,191936/48000);assert.equal(observed.output.continuation.durationPolicy.exactRenderedDuration,false);assert.equal(observed.output.continuation.durationPolicy.noPosthocTrim,true);
  const keepInput={songId:f.song.id,actionId:f.action.id,baseRevisionId:prepared.compiledAction.baseRevisionId,action:prepared.compiledAction,output:observed.output};
  await assert.rejects(keepConversationAudioCandidate(keepInput,f.keepDeps),/lost Keep acknowledgement/);
  const kept=await keepConversationAudioCandidate(keepInput,f.keepDeps);assert.equal(kept.reused,true);assert.equal(f.counts.keepWrites,1);assert.equal(f.counts.atomicSourceReads,2);
  assert.equal(f.revision.document.arrangement.clips.length,2);assert.deepEqual(f.revision.document.arrangement.clips[0],f.document.arrangement.clips[0]);
  assert.deepEqual(f.revision.document.arrangement.tracks[0],f.document.arrangement.tracks[0]);
  assert.equal(f.revision.document.arrangement.clips[1].source.assetId,observed.output.assetId);assert.equal(f.revision.document.arrangement.clips[1].timelineStartFrame,204000);
  assert.equal(sha(f.bytesById.get(f.asset.id)),originalBefore);assert.deepEqual(f.assets.get(f.asset.id),f.originalAssetSnapshot);
  const reopened=await executeConversationAudioAction(f.action,f.apiDeps);assert.equal(reopened.status,'kept');assert.equal(reopened.presentInCurrentRevision,true);
  assert.equal(f.counts.inferenceCalls,1);assert.equal(f.counts.attachCalls,1);assert.equal(f.counts.sourceWrites,1);assert.equal(f.counts.keepWrites,1);
});

async function queuedClaim(f){
  await executeConversationAudioAction(f.action,f.apiDeps);
  const prepared=await settlePreparation(f);assert.equal(prepared.status,'prepared',JSON.stringify(prepared));
  assert.equal((await executeConversationAudioAction(f.action,f.apiDeps)).status,'queued');
  const claim=await f.jobs.claim('offline-synthetic-worker');assert.ok(claim);return claim;
}
test('connected worker rejects changed admitted source before the synthetic model boundary',async t=>{
  const f=await fixture(t),claim=await queuedClaim(f);f.asset.sha256='f'.repeat(64);
  const result=await runContinuationJob({jobs:f.jobs,claim,...f.worker});assert.equal(result.status,'failed');
  assert.match(result.error.message,/exact source/);assert.equal(f.counts.inferenceCalls,0);assert.equal(f.counts.codecCalls,0);assert.equal(f.imports.size,0);
});
test('connected worker rejects altered retained transcription instead of substituting text conditioning',async t=>{
  const f=await fixture(t),claim=await queuedClaim(f);f.attempt.rawResponse.bodySha256='f'.repeat(64);
  const result=await runContinuationJob({jobs:f.jobs,claim,...f.worker});assert.equal(result.status,'failed');
  assert.equal(f.counts.inferenceCalls,0);assert.equal(f.counts.codecCalls,0);assert.equal(f.imports.size,0);
});
test('connected output verifier blocks forged suffix before any generation or Keep publication',async t=>{
  const f=await fixture(t),claim=await queuedClaim(f),execute=f.worker.execute;
  const result=await runContinuationJob({jobs:f.jobs,claim,...f.worker,execute:async(...args)=>{const prepared=await execute(...args);const file=path.join(prepared.workDir,'output/suffix.wav'),bytes=await readFile(file);bytes.writeFloatLE(.75,44);await writeFile(file,bytes);return prepared;}});
  assert.equal(result.status,'failed');assert.equal(result.error.invalidResult,true);assert.equal(f.counts.inferenceCalls,1);assert.equal(f.imports.size,0);assert.equal(f.counts.keepWrites,0);
});
test('disabled continuation admission does not create a source reference or attach transcription',async t=>{
  const f=await fixture(t);f.reopenJobs();const result=await executeConversationAudioAction(f.action,f.apiDeps);
  assert.equal(result.status,'blocked');assert.equal(result.sourcePreparationDispatched,false);assert.equal(f.references.length,0);
  assert.equal(f.counts.attachCalls,0);assert.equal(f.counts.sourceWrites,0);assert.equal(f.counts.inferenceCalls,0);
});

test('connected sub-bar request retains attached evidence and rejects before any continuation job or GPU call',async t=>{
  const f=await fixture(t,{durationSeconds:.04});await executeConversationAudioAction(f.action,f.apiDeps);const prepared=await settlePreparation(f);
  assert.equal(prepared.status,'blocked');assert.equal(prepared.error?.code,'continuation_native_bar_minimum',JSON.stringify(prepared));assert.match(prepared.blocker,/4-second bar/);
  const reopened=await executeConversationAudioAction(f.action,f.apiDeps);assert.equal(reopened.status,'blocked');assert.equal(reopened.error?.code,'continuation_native_bar_minimum');assert.equal(reopened.canContinue,false);
  assert.equal(f.counts.sourceWrites,1);assert.equal(f.counts.attachCalls,1);assert.equal(f.counts.inferenceCalls,0);assert.equal(f.counts.codecCalls,0);
  assert.equal((await f.jobs.list({ownerKey:sha('connected-offline-owner'),songId:f.song.id})).length,0);
  assert.equal(f.references[0].transcription.rawAbc,f.attempt.result.rawAbc);assert.deepEqual(f.revision.document.arrangement,f.document.arrangement);assert.equal(sha(f.bytesById.get(f.asset.id)),f.asset.sha256);
});
