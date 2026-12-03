import { mkdtemp, readFile, writeFile, stat, rm, mkdir } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { sha256Hex, stableUuid } from './domain.mjs';
import { sourceDevelopmentObligations, validateSourceDevelopmentOperation } from './source-development-contract.mjs';
import { inspectWaveformWav, runWaveformProcess } from './waveform-native-adapter.mjs';
import { assertSourceUseDispatch } from './source-use-obligations.mjs';
import { SOURCE_DEVELOPMENT_LIMITS as LIMIT, sdHash, sdEqual, sdRequire, sourceDevelopmentBlobPaths } from './source-development-runtime.mjs';
export const sourceDevelopmentJobIdentity=({record,step,revision})=>{
 const jobId=stableUuid(`source-development-job:v1:${record.id}:${record.planSha256}:${step.id}:${revision.id}`);
 return {jobId,attemptId:stableUuid(`source-development-attempt:v1:${jobId}`)};
};
function identity(source) {
 return {assetId:source.assetId,sha256:source.sha256,sampleCount:source.sampleCount,sampleRateHz:source.sampleRateHz,channels:source.channels,
  region:{startSample:0,endSample:source.sampleCount,sampleRateHz:source.sampleRateHz}};
}
function floatWav(raw,channels) {
 const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(raw.length+36,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(3,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(48000,24);h.writeUInt32LE(48000*channels*4,28);h.writeUInt16LE(channels*4,32);h.writeUInt16LE(32,34);h.write('data',36);h.writeUInt32LE(raw.length,40);return Buffer.concat([h,raw]);
}
async function defaults() {
 const [r,a,b,d]=await Promise.all([import('./repository.mjs'),import('./audio-repository.mjs'),import('./blob.mjs'),import('./audio-dsp.mjs')]);
 return {getAsset:r.getAsset,getSongAudioSource:a.getSongAudioRegionSource,downloadBlob:b.downloadBlob,analyzeAudio:d.probeAndAnalyzeAudio,runProcess:runWaveformProcess};
}
export async function verifySourceDevelopmentOriginal(songId,source,deps) {
 const [asset,member]=await Promise.all([deps.getAsset(source.assetId),deps.getSongAudioSource(songId,source.assetId)]);
 sdRequire(asset&&member&&member.asset?.id?.toLowerCase()===source.assetId&&asset.id?.toLowerCase()===source.assetId
  &&asset.sha256===source.sha256&&member.asset.sha256===source.sha256&&member.sampleCount===source.sampleCount
  &&member.decodeSampleRateHz===source.sampleRateHz&&Number(member.asset.channels)===source.channels
  &&Number.isSafeInteger(asset.byteCount)&&asset.byteCount>0&&asset.byteCount<=LIMIT.source&&member.asset.byteCount===asset.byteCount,
  'The exact original source bytes, decoded bounds or same-Song membership changed.');return asset;
}
export async function prepareSourceDevelopmentInputCore({record,step,revision,listeningEvidence,progressionMap}, {runtime,store,sourceDependencies,signal}={}) {
 sdRequire(runtime&&store,'Source-development preparation requires configured immutable transport.');
 const deps={...await defaults(),...sourceDependencies},admission=record.immutable.admission;
 validateSourceDevelopmentOperation(step,{admission,audioContext:record.immutable.audioContext,sourceUseResolution:record.sourceUseResolution});
 const {primary,progression,obligations}=sourceDevelopmentObligations({admission,sourceUseResolution:record.sourceUseResolution});
 const saved=record.steps?.[step.id]?.music?.sourceDevelopment,controls=saved?.controls;
 sdRequire(saved?.stepSha256===sdHash(step)&&saved.obligationsSha256===obligations.obligationsSha256&&controls
  &&sdEqual(controls.listeningEvidence,listeningEvidence)&&sdEqual(controls.progressionMap,progressionMap),
  'Whole-source listening and timed controls must be durably retained before canonical preparation.');
 const primaryOriginal=identity(primary.sourceIdentity),referenceOriginal=identity(progression.sourceIdentity);
 sdRequire([primaryOriginal,referenceOriginal].every(s=>[1,2].includes(s.channels)),'Whole-source preparation requires a supported original channel layout.');
 const [asset]=await Promise.all([verifySourceDevelopmentOriginal(record.songId,primaryOriginal,deps),verifySourceDevelopmentOriginal(record.songId,referenceOriginal,deps)]);
 const listen=Buffer.from(controls.listeningEvidenceUtf8),map=Buffer.from(controls.progressionMapUtf8);
 sdRequire(sha256Hex(listen)===controls.listeningEvidenceSha256&&sha256Hex(map)===controls.progressionMapSha256&&sdEqual(JSON.parse(listen),listeningEvidence)&&sdEqual(JSON.parse(map),progressionMap)
  &&sdEqual(listeningEvidence.source,referenceOriginal)&&sdEqual(listeningEvidence.observations,progressionMap.observations)
  &&progressionMap.listeningEvidenceSha256===sha256Hex(listen),'Retained listening/control byte identities or whole reference changed.');
 const total=progressionMap.sections?.at(-1)?.endCode;
 sdRequire(Number.isSafeInteger(total)&&total===step.operation.durationSeconds*25&&total===controls.newCodes&&Number.isSafeInteger(controls.finalMinNewCodes)
  &&controls.finalMinNewCodes>0&&controls.finalMinNewCodes<=total-progressionMap.sections.at(-1).startCode,'New recording extent must remain the exact independent admitted extent, never a cropped fallback.');
 sdRequire(listen.length<=LIMIT.evidence&&map.length<=LIMIT.evidence&&44+8*(total*1920-64)<=LIMIT.artifact,'Complete evidence or new-only output exceeds its declared transport bound.');
 const ids=sourceDevelopmentJobIdentity({record,step,revision});await mkdir(runtime.workRoot,{recursive:true,mode:0o700});
 const work=await mkdtemp(path.join(runtime.workRoot,`${ids.jobId}-`));
 try {
  signal?.throwIfAborted();const original=path.join(work,'original.audio'),response=await deps.downloadBlob(asset.blobName,0,asset.byteCount+1);
  sdRequire(response.readableStreamBody,'Original source download has no readable body.');let count=0;const digest=createHash('sha256');
  await pipeline(response.readableStreamBody,new Transform({transform(chunk,_encoding,done){count+=chunk.length;if(count>asset.byteCount)return done(new Error('Original source exceeds saved byte bound.'));digest.update(chunk);done(null,chunk);}}),createWriteStream(original,{flags:'wx',mode:0o600}),...(signal?[{signal}]:[]));
  sdRequire(count===asset.byteCount&&digest.digest('hex')===primaryOriginal.sha256,'Original source byte readback failed its immutable identity.');
  const decoded=await deps.analyzeAudio(original,{maxBins:1});
  sdRequire(decoded.sampleCount===primaryOriginal.sampleCount&&decoded.sampleRateHz===primaryOriginal.sampleRateHz&&decoded.channels===primaryOriginal.channels,'Complete original decoding changed.');
  const raw=path.join(work,'canonical.f32');
  // No atrim, -t, -ss, slicing, pad or fallback. Decode every source frame.
  const args=['-hide_banner','-loglevel','error','-nostdin','-n','-protocol_whitelist','file,pipe','-i',original,'-map','0:a:0','-vn','-sn','-dn','-af','aresample=48000','-ar','48000','-ac',String(decoded.channels),'-c:a','pcm_f32le','-f','f32le',raw];
  await deps.runProcess(runtime.ffmpegPath,args,{signal,timeoutMs:runtime.preparationTimeoutMs??600000});
  const size=(await stat(raw)).size,frames=size/(decoded.channels*4);
  sdRequire(Number.isSafeInteger(frames)&&frames>=48000&&size+44<=LIMIT.source&&Math.abs(frames-primaryOriginal.sampleCount*48000/primaryOriginal.sampleRateHz)<=1,'Full canonical conversion has missing frames, unsupported extent or excessive bytes; no source was truncated.');
  const canonicalBytes=floatWav(await readFile(raw),decoded.channels),measured=inspectWaveformWav(canonicalBytes);
  sdRequire(measured.sampleCount===frames&&Math.round(Math.floor(frames/2)*25/24000)+total<24576,'Full source plus requested new extent exceeds native context; no truncation or shorter audition was substituted.');
  const canonicalSource={...identity({...primaryOriginal,sha256:sha256Hex(canonicalBytes),sampleCount:frames,sampleRateHz:48000}),path:'inputs/canonical.wav',byteCount:canonicalBytes.length};
  const conversion={schemaVersion:'serviceroad.source-developed.canonical-lineage.v1',status:'complete',originalSource:primaryOriginal,
   canonicalSource:identity(canonicalSource),originalConsumption:{startSample:0,endSample:primaryOriginal.sampleCount,decodedSampleCount:decoded.sampleCount,droppedSamples:0,paddedSamples:0},canonicalFramesWritten:frames,originalPcmLosslessClaim:false,
   sourceBlobSha256:asset.sha256,sourceByteCount:asset.byteCount,decoderVersion:decoded.ffmpegVersion??null,operation:'whole-original-decode-then-48k-float-resample',originalPreserved:true,noStretch:true,noCrossfade:true};
  const files=[{path:'inputs/canonical.wav',bytes:canonicalBytes},{path:'inputs/conversion.json',bytes:Buffer.from(JSON.stringify(conversion))},{path:'inputs/listening.json',bytes:listen},{path:'inputs/progression.json',bytes:map}];
  const descriptors=files.map(f=>({path:f.path,sha256:sha256Hex(f.bytes),byteCount:f.bytes.length}));
  const sampling={seed:parseInt(sha256Hex(ids.jobId).slice(0,8),16),guidanceScale:1,prefillChunkTokens:512,temperature:1,topP:0.95,topK:100,repetitionPenalty:1.2,penaltyWindow:50};
  const body={schemaVersion:'serviceroad.source-developed.request.v1',operation:'source_developed_recording',qualification:'experimental_unqualified',jobId:ids.jobId,
   inputs:{primaryOriginal,canonicalSource,referenceOriginal,conversionEvidence:descriptors[1],listeningEvidence:descriptors[2],progressionMap:descriptors[3]},
   style:step.operation.style,lyrics:step.operation.instrumental?'':record.immutable.request?.lyrics??'',sampling,finalMinNewCodes:controls.finalMinNewCodes,runtime:structuredClone(runtime.runtimeBinding)};
  const locations=sourceDevelopmentBlobPaths(ids.jobId);
  for(const file of files){signal?.throwIfAborted();await store.create(locations.request+file.path,file.bytes);const check=await store.read(locations.request+file.path,file.bytes.length);sdRequire(check?.equals(file.bytes),'Prepared artifact readback differs from the complete input.');}
  const result={input:{type:'source_development',body},...ids,artifacts:descriptors.map(d=>({...d,readbackVerified:true})),runtime:structuredClone(runtime.runtimeBinding)};
  return {...result,preparationSha256:sdHash(result)};
 } finally {await rm(work,{recursive:true,force:true});}
}
export function assembleSourceDevelopmentRequest(action,{retainedRequestUtf8}={}) {
 sdRequire(action?.kind==='source_developed_recording'&&action.input?.type==='source_development'&&!Object.hasOwn(action.input.body,'sourceUseDispatch'),'Source-development proof must be a sibling of the bound child input, never circular.');
 assertSourceUseDispatch(action);
 const nativeRequest={...structuredClone(action.input.body),sourceUseDispatch:structuredClone(action.sourceUseDispatch)};
 // Durable stage storage sorts object keys. A saved wire is authoritative bytes,
 // not a request to reserialize the hydrated child with a different key order.
 const nativeRequestUtf8=retainedRequestUtf8===undefined?JSON.stringify(nativeRequest):retainedRequestUtf8;
 sdRequire(typeof nativeRequestUtf8==='string'&&Buffer.byteLength(nativeRequestUtf8)<=LIMIT.request,'Complete native request exceeds its bounded wire size.');
 if(retainedRequestUtf8!==undefined){
  let parsed;try{parsed=JSON.parse(nativeRequestUtf8);}catch{sdRequire(false,'Retained native request is not valid JSON.');}
  sdRequire(JSON.stringify(parsed)===nativeRequestUtf8&&sdEqual(parsed,nativeRequest),'Retained native request differs from compiler-owned source authority or producer encoding.');
 }
 return {nativeRequest,nativeRequestUtf8,nativeRequestSha256:sha256Hex(nativeRequestUtf8),sourceUseDispatch:structuredClone(action.sourceUseDispatch),sourceUseDispatchSha256:sdHash(action.sourceUseDispatch)};
}
