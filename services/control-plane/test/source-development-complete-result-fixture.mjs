// SYNTHETIC OFFLINE TEST DATA ONLY. No model, GPU, audio source or cloud is used.
// These deterministic invented receipts exercise the unchanged strict verifier;
// they are never runtime qualification, genuine native evidence or music proof.
import assert from 'node:assert/strict';
import {sha256Hex,stableJson,stableUuid} from '../src/domain.mjs';
import {sdHash} from '../src/source-development-runtime.mjs';
const OFFSET=151853;
const PINS={textTokenizer:'b2b1b8dfb5cc5f024bafc373121c6aba3f66f9a5a0269e243470a1de16a33186',semantic:'db3fa40df040288a41802f2af6df62e63a7e985b026ea60d1e0cdfc36469ad79',tokenizer:'e0005d6ea838e444c83561609624f85a0c0f6fc703bade2e477eb034a327a0cc'};
const json=value=>Buffer.from(stableJson(value));
const vector=values=>{const bytes=Buffer.alloc(values.length*4);values.forEach((value,index)=>bytes.writeInt32LE(value,index*4));return bytes;};
const vectorHash=values=>sha256Hex(vector(values));
function wav(frames){
 const bytes=Buffer.alloc(44+frames*8);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(3,20);bytes.writeUInt16LE(2,22);bytes.writeUInt32LE(48000,24);bytes.writeUInt32LE(384000,28);bytes.writeUInt16LE(8,32);bytes.writeUInt16LE(32,34);bytes.write('data',36);bytes.writeUInt32LE(frames*8,40);
 // Nonmusical synthetic silence, deliberately not presented as generated music.
 return bytes;
}
export function completeSourceDevelopmentResultFixture({binding,progressionMap,admission,terminalEvidence}={}){
 assert.ok(binding?.nativeRequest,'Pass the real compiler-created synthetic binding; never a live request.');
 const request=binding.nativeRequest;
 assert.ok(request.runtime.imageDigest.startsWith('test.azurecr.io/'),'This fixture must not manufacture receipts for a deployed runtime.');
 assert.equal(request.checkpointReuse??null,null,'Fixture covers fresh retained output only.');
 progressionMap??={syntheticFixture:true,observations:[],sections:[{id:'synthetic-a',startCode:0,endCode:1500,nativeStyle:'Synthetic opening',observationIds:[]},{id:'synthetic-b',startCode:1500,endCode:3000,nativeStyle:'Synthetic ending',observationIds:[]}]};
 admission??={status:'dispatched',jobId:binding.jobId,nativeWireSha256:binding.nativeRequestSha256,reservationId:stableUuid('synthetic-complete-result-reservation'),reservationFingerprint:sdHash('synthetic reservation'),maximumNanoUsd:1000000000,dispatchEvidenceSha256:sdHash('synthetic dispatch'),runtimeBinding:request.runtime};
 const admissionBytes=json(admission),expectedBinding={jobId:binding.jobId,operation:'source_developed_recording',requestSha256:binding.nativeRequestSha256,admissionSha256:sha256Hex(admissionBytes),sourceUseDispatchSha256:sdHash(request.sourceUseDispatch)};
 const resource='/subscriptions/'+stableUuid('synthetic-subscription')+'/resourceGroups/test/providers/Microsoft.App/jobs/sr-waveform-probe-t4';
 terminalEvidence??={status:'Succeeded',jobResourceId:resource,executionName:'synthetic-only',executionId:resource+'/executions/synthetic-only',nativeWireSha256:binding.nativeRequestSha256,runtimeTemplateSha256:request.runtime.templateSha256,armReadbackSha256:sdHash('synthetic ARM'),startTime:'2026-01-01T00:00:00.000Z',endTime:'2026-01-01T00:02:00.000Z'};
 const artifacts=new Map(),published=[];
 function put(path,bytes,{publish=true,logicalPath=path}={}){
  bytes=Buffer.from(bytes);assert.ok(!artifacts.has(path),'Duplicate synthetic artifact '+path);artifacts.set(path,bytes);
  const part={path,offsetBytes:0,byteCount:bytes.length,sha256:sha256Hex(bytes),readbackVerified:true};
  const descriptor={path:logicalPath,byteCount:bytes.length,sha256:part.sha256,readbackVerified:true,parts:[part]};if(publish)published.push(descriptor);return descriptor;
 }
 const n=Math.floor(request.inputs.canonicalSource.sampleCount/2),source=Array.from({length:Math.round(n*25/24000)},(_,i)=>i%32768),mono=Buffer.alloc(n*4),coverageLines=[];
 for(let offset=0;offset<n;){const remaining=n-offset,merged=remaining>720000&&remaining<744000,count=merged?remaining:Math.min(720000,remaining);coverageLines.push(`QUAL_AUDIO_COVERAGE offset_samples=${offset} count_samples=${count} padded_samples=0 merged_tail=${merged?1:0} feature_frames=1`);offset+=count;}
 coverageLines.push(`QUAL_AUDIO_COVERAGE_TOTAL original_samples=${n} covered_samples=${n} dropped_samples=0 padded_samples=0`);
 const coverageLog=Buffer.from(coverageLines.join('\n')+'\n');
 const encoded=[put('checkpoint/encoded/semantic.i32',vector(source),{publish:false,logicalPath:'encoded/semantic.i32'}),put('checkpoint/encoded/tokenizer-input-mono24.f32',mono,{publish:false,logicalPath:'encoded/tokenizer-input-mono24.f32'}),put('checkpoint/tokenize.log',coverageLog,{publish:false,logicalPath:'tokenize.log'})];
 const checkpoint={syntheticFixture:true,schemaVersion:'serviceroad.experimental.full-source-encoding.v1',status:'encoded_and_verified_not_yet_durable',newSemanticGenerationStarted:false,nativeStagesSha256:request.runtime.engineSha256,semanticTokenizerSha256:PINS.tokenizer,
  canonicalSource:{sha256:request.inputs.canonicalSource.sha256,region:request.inputs.canonicalSource.region,channels:request.inputs.canonicalSource.channels},stage:{exitCode:0},artifacts:encoded,
  coverage:{semanticCodeCount:source.length,monoSamples24k:n,codesSha256:vectorHash(source),monoSha256:sha256Hex(mono),logSha256:sha256Hex(coverageLog),paddedMonoSamples:0,droppedMonoSamples:0}};
 const checkpointBytes=json(checkpoint),checkpointDescriptor=put('checkpoint/encoding-receipt.json',checkpointBytes,{publish:false});
 const {path:_canonicalPath,byteCount:_canonicalBytes,...canonicalIdentity}=request.inputs.canonicalSource;
 const marker={schemaVersion:'serviceroad.experimental.encoding-publication.v1',status:'complete_encoding_durable_not_music_qualified',binding:expectedBinding,readbackVerified:true,
  sourceBinding:{primaryOriginal:request.inputs.primaryOriginal,canonicalSource:canonicalIdentity,encoder:{engineSha256:request.runtime.engineSha256,semanticTokenizerSha256:PINS.tokenizer,nativeSourceCommit:request.runtime.nativeSourceCommit,hostManifestSha256:request.runtime.hostManifestSha256}},receipt:checkpointDescriptor,receiptSha256:sha256Hex(checkpointBytes),artifacts:encoded};
 marker.publicationReceipt=put('checkpoint/encoding-publication.json',json(marker),{publish:false});
 const manifest=Buffer.from('SYNTHETIC OFFLINE MANIFEST; no native process ran.\n'),manifestSha=sha256Hex(manifest);
 put('semantic-input/source-development.manifest',manifest);put('semantic-input/semantic.i32',vector(source));put('semantic-input/encoding-checkpoint.json',checkpointBytes);put('semantic-input/overall-style.txt',Buffer.from(request.style));put('semantic-input/progression-map.json',json(progressionMap));
 // Valid instrumental empty output is retained and verified, never skipped.
 put('semantic-output/lyrics.txt',Buffer.alloc(0));
 const preflight={status:'preflight_only_not_inference',prefixCacheReusePermitted:false,sections:[],newFramesMax:progressionMap.sections.at(-1).endCode,totalPrefillTokensUpperBound:0};
 let cumulative=[];
 for(let i=0;i<progressionMap.sections.length;i++){
  const section=progressionMap.sections[i],size=section.endCode-section.startCode,fresh=Array.from({length:size},(_,j)=>(i*100+j+1)%32768),all=[...cumulative,...fresh],sampled=fresh.map(x=>x+OFFSET),stem=`semantic-output/section-${String(i).padStart(4,'0')}`;
  const control=request.style+'\nInstrumental music only; no sung or spoken vocals.\nDevelop new musical material from the complete preceding source context.\n'+`New section ${i+1} of ${progressionMap.sections.length}.\n`+section.nativeStyle+'\nUse these relative changes as musical guidance, not as an exact beat grid.\n';
  const row={syntheticFixture:true,sectionId:section.id,sourceCodesInOutput:0,semanticLoraAdapters:[],operation:'experimental_causal_full_source_prefix_new_semantics',trainedReferenceChannel:false,musicalQualification:false,controlClaim:'prompt_conditioned_best_effort',timingClaim:'codec_clock_not_exact_musical_onsets',controlText:control,controlTextSha256:sha256Hex(control),nativeStyleSha256:sha256Hex(section.nativeStyle),primaryContentSha256:request.inputs.primaryOriginal.sha256,
   primaryCoverageReceiptSha256:marker.receiptSha256,referenceContentSha256:request.inputs.referenceOriginal.sha256,evidenceReceiptSha256:request.inputs.listeningEvidence.sha256,primaryRawCodesSha256:vectorHash(source),priorNewRawCodesSha256:vectorHash(cumulative),newRawCodesSha256:vectorHash(fresh),sampledVocabularyIdsSha256:vectorHash(sampled),cumulativeNewRawCodesSha256:vectorHash(all),fullSourceTokens:source.length,priorNewTokens:cumulative.length,generatedCodecFrames:fresh.length,cumulativeGeneratedCodecFrames:all.length,semanticCheckpointSha256:PINS.semantic,tokenizerSha256:PINS.textTokenizer,nativeSourceCommit:request.runtime.nativeSourceCommit,seed:request.sampling.seed+i,prefillChunkTokens:request.sampling.prefillChunkTokens,effectiveMaxTokens:size,effectiveMinTokens:i+1<progressionMap.sections.length?size:request.finalMinNewCodes,guidanceScale:request.sampling.guidanceScale,
   observations:section.observationIds.map(id=>{const o=progressionMap.observations.find(o=>o.id===id);return Object.fromEntries(['id','startSample','endSample','evidenceExcerpt','uncertainty'].map(k=>[k,o?.[k]]));})};
  const p={id:section.id,seed:request.sampling.seed+i,fullSourceTokens:source.length,priorNewTokensUpperBound:section.startCode,maxNewFrames:size};
  for(const branch of ['positive','negative']){
   if(branch==='negative'&&Math.fround(request.sampling.guidanceScale)===1){p.negativeTextPrefixTokens=0;p.negativePrefillTokensUpperBound=0;p.negativeContextTokensUpperBound=0;continue;}
   const prefix=[10,20,...[...source,...cumulative].map(x=>x+OFFSET)];row[branch+'TextPrefixTokens']=2;row[branch+'PrefixIdsSha256']=vectorHash(prefix);p[branch+'TextPrefixTokens']=2;p[branch+'PrefillTokensUpperBound']=2+source.length+section.startCode;p[branch+'ContextTokensUpperBound']=p[branch+'PrefillTokensUpperBound']+size;preflight.totalPrefillTokensUpperBound+=p[branch+'PrefillTokensUpperBound'];put(stem+'.'+branch+'-prefix.i32',vector(prefix));
  }
  preflight.sections.push(p);put(stem+'.receipt.json',json(row));put(stem+'.new-only.i32',vector(fresh));put(stem+'.sampled-vocabulary.i32',vector(sampled));put(stem+'.cumulative-new-only.i32',vector(all));cumulative=all;
 }
 put('semantic-preflight/preflight.json',json(preflight));put('semantic-output/new-only.i32',vector(cumulative));
 const semantic={syntheticFixture:true,status:'semantic_generation_complete_not_acoustic_or_musical_qualification',manifestSha256:manifestSha,sourceCodesInOutput:0,requestedDevice:'cuda',requestedAttention:request.runtime.attention,requestedThreads:request.runtime.threads,newOnlyCodesSha256:vectorHash(cumulative),newOnlyCodeCount:cumulative.length,sections:progressionMap.sections.length};
 const semanticBytes=json(semantic);put('semantic-output/receipt.json',semanticBytes);
 const frames=1920*cumulative.length-64,audioBytes=wav(frames),audioDescriptor=put('decode-output/new-recording.wav',audioBytes),acousticPrefix=[10,20];
 put('flow-output/positive-prefix.i32',vector(acousticPrefix));put('flow-output/latent.f32',Buffer.alloc(cumulative.length*64*4));
 const stages=['semantic-preflight','semantic-generate','flow-generated','decode-new'].map(name=>{
  let log='SYNTHETIC OFFLINE FIXTURE; no model or CUDA executed.\n'+(name==='semantic-preflight'?'':'[yue2] backend: CUDA synthetic fixture only\n');
  if(name==='flow-generated')log+=`FLOW_RESULT requested_code_role=new_semantic_only host_lineage_verification=required lora=none prefix_tokens=${acousticPrefix.length} new_codes=${cumulative.length} latent_frames=${cumulative.length}\n`;
  if(name==='decode-new')log+=`DECODE_RESULT new_frames=${frames} source_prefix_exclusion=requires_bound_semantic_receipt stereo=true sample_rate=48000\n`;
  const bytes=Buffer.from(log),stage={stage:name,exitCode:0,terminationReason:null,elapsedSeconds:1,logSha256:sha256Hex(bytes)};put(`logs/${name}.log`,bytes);put(`logs/${name}.receipt.json`,json({...stage,binding:expectedBinding}));return stage;
 });
 const receipt={syntheticFixture:true,schemaVersion:'serviceroad.source-developed.receipt.v1',status:'completed',operation:'source_developed_recording',qualification:'experimental_unqualified',binding:expectedBinding,runtime:request.runtime,inputs:request.inputs,sourceUseDispatchSha256:expectedBinding.sourceUseDispatchSha256,admission:{...admission,settledCostKnown:false},sourceCodesInDecodedOutput:0,originalsUnchanged:true,separateRecording:true,musicQualified:false,ownerAccepted:false,exactRhythmQualified:false,genreOrMotifSuccessClaim:false,
  artifacts:published,encodingCheckpoint:marker,semanticManifestSha256:manifestSha,semanticReceiptSha256:sha256Hex(semanticBytes),newOnlyCodeCount:cumulative.length,newOnlyCodesSha256:vectorHash(cumulative),stages,audio:{path:audioDescriptor.path,sha256:audioDescriptor.sha256,byteCount:audioDescriptor.byteCount,sampleCount:frames,sourcePrefixFramesInOutput:0}};
 const observation={status:'result_ready',terminalEvidence,admission,admissionBytes,receiptBytes:json(receipt),armed:{jobId:binding.jobId,nativeWireSha256:binding.nativeRequestSha256,admissionSha256:sha256Hex(admissionBytes)}};
 const reads=[];
 async function readArtifact(jobId,path,bound){assert.equal(jobId,binding.jobId);reads.push({jobId,path,bound});const bytes=artifacts.get(path);assert.ok(bytes===undefined||bytes.length<=bound);return bytes===undefined?null:Buffer.from(bytes);}
 return {binding,observation,progressionMap,artifacts,receipt,reads,readArtifact,refreshReceipt(){observation.receiptBytes=json(receipt);return observation.receiptBytes;},testEvidence:{synthetic:true,nativeExecution:false,cudaExecution:false,cloudAccess:false,musicProof:false}};
}
