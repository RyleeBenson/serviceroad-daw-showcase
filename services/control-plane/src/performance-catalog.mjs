import {performanceQualificationMatches} from './song-performance.mjs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {sha256Hex,stableJson,HttpError,requireUuid} from './domain.mjs';

export function performanceProfileIdentity(profile){
 const definition={schemaVersion:1,id:profile.id,engineId:profile.engineId,engineVersion:profile.engineVersion,sampleManifestSha256:profile.sampleManifestSha256,sampleRates:profile.sampleRates,runtimeIdentity:profile.runtimeIdentity,parameterSchema:profile.parameterSchema??{},soundingMidiRange:profile.soundingMidiRange??null,inputMidiOffset:profile.inputMidiOffset??null,percussionMap:profile.percussionMap??null,percussionMidiMap:profile.percussionMidiMap??null,percussionReleasePolicy:profile.percussionReleasePolicy??null};
 if(profile.sourceSampleDefinitionSha256!==undefined)definition.sourceSampleDefinitionSha256=profile.sourceSampleDefinitionSha256;
 return sha256Hex(stableJson(definition));
}
export async function loadPerformanceCatalog({file=process.env.CONTROL_PERFORMANCE_CATALOG_PATH,enabled=process.env.CONTROL_PERFORMANCE_DISPATCH_ENABLED==='true'}={}){
 if(!file)return {enabled:false,profiles:[],reason:'Sampled performers have not been configured on this runtime.'};
 if(!path.isAbsolute(file))throw new HttpError(503,'performer_configuration_invalid','Performer configuration requires a server-owned absolute path.');
 const raw=await readFile(file);if(raw.length>1024*1024)throw new HttpError(503,'performer_configuration_invalid','Performer configuration exceeds its limit.');
 const catalog=JSON.parse(raw);
 if(catalog.schemaVersion!==1||!path.isAbsolute(catalog.pythonPath??'')||!path.isAbsolute(catalog.assetRoot??'')||!Array.isArray(catalog.profiles)||catalog.profiles.length>64)throw new HttpError(503,'performer_configuration_invalid','Performer configuration is incomplete.');
 const ids=new Set();
 for(const profile of catalog.profiles){
  if(profile.engineId!=='sfizz'||typeof profile.engineVersion!=='string'||!profile.engineVersion||!Array.isArray(profile.sampleRates)||!profile.sampleRates.length||profile.sampleRates.some(rate=>![44100,48000,88200,96000].includes(rate))||!/^[a-f0-9]{64}$/.test(profile.sampleManifestSha256??''))throw new HttpError(503,'performer_configuration_invalid','A pinned supported engine, asset set and sample-rate qualification are required.');
  if(typeof profile.id!=='string'||profile.id.startsWith('source.sample.')||ids.has(profile.id)||performanceProfileIdentity(profile)!==profile.profileSha256)throw new HttpError(503,'performer_configuration_invalid','Performer definition does not match its pinned identity.');
  ids.add(profile.id);
  for(const key of ['libraryPath','instrumentPath','sampleRoot','sampleManifestPath']){
   const location=profile.runtime?.[key];
   if(typeof location!=='string'||!path.isAbsolute(location)||path.relative(catalog.assetRoot,location).split(path.sep).includes('..'))throw new HttpError(503,'performer_configuration_invalid','Performer paths must stay within the configured asset root.');
  }
 }
 return {...catalog,enabled};
}
export function publicPerformanceCatalog(catalog){
 return {enabled:catalog.enabled,reason:catalog.reason??null,profiles:catalog.profiles.filter(p=>!p.id.startsWith('source.sample.')).map(p=>{
  const assignable=p.available===true&&performanceQualificationMatches(p)&&Number.isInteger(p.qualification.maxIsolatedLanes)&&p.qualification.maxIsolatedLanes>=1&&p.qualification.maxIsolatedLanes<=8;
  return {id:p.id,name:p.name??p.id,profileSha256:p.profileSha256,sampleManifestSha256:p.sampleManifestSha256,engineId:p.engineId,engineVersion:p.engineVersion,sampleRates:p.sampleRates,soundingMidiRange:p.soundingMidiRange??null,supportedPartKinds:p.percussionMap?['percussion']:['pitched'],percussionHits:Object.keys(p.percussionMap??{}),assignable,available:assignable&&catalog.enabled,technicalQualification:p.qualification?.state??'unqualified',maxIsolatedLanes:p.qualification?.maxIsolatedLanes??null,ownerReview:p.ownerReview??'unreviewed',parameterSchema:p.parameterSchema??{}};
 })};
}

/** Explicit profile IDs only; never enumerate source Assets across Songs. */
export async function resolveSongPerformanceCatalog({songId,catalog,profileIds,repository,signal},dependencies={}){
 songId=requireUuid(songId,'songId');
 if(repository&&!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
 if(!Array.isArray(profileIds)||profileIds.length>64||profileIds.some(id=>typeof id!=='string'||id.length>192))throw new HttpError(400,'invalid_performer_assignment','Choose a bounded list of saved instruments.');
 const resolved={...catalog,profiles:catalog.profiles.filter(p=>!p.id.startsWith('source.sample.'))};
 const {resolveSourceSamplePerformanceProfile}=await import('./performance-source-profile-runtime.mjs');
 for(const profileId of new Set(profileIds.filter(id=>id.startsWith('source.sample.')))){
  resolved.profiles.push(await resolveSourceSamplePerformanceProfile({songId,profileId,catalog,signal},dependencies));
 }
 return resolved;
}

/** Bounded loopback observation for the authenticated catalog endpoint. ARM
 * configuration alone cannot claim that the supervised process is ready. */
export async function readPerformanceWorkerStatus(catalog,{fetchImpl=fetch,port=Number(process.env.CONTROL_PERFORMANCE_WORKER_PORT??8032)}={}){
 const unavailable={enabled:catalog.enabled===true,mode:process.env.CONTROL_PERFORMANCE_WORKER_MODE??'disabled',ready:false,workerId:null,sourceRuntime:'unavailable'};
 if(!catalog.enabled)return {...unavailable,sourceRuntime:'disabled'};
 if(!Number.isInteger(port)||port<1024||port>65535)return unavailable;
 try{
  const response=await fetchImpl(`http://127.0.0.1:${port}/healthz`,{redirect:'error',signal:AbortSignal.timeout(1500)});
  if(!response.ok)return unavailable;
  const chunks=[];let size=0;for await(const bytes of response.body){size+=bytes.length;if(size>16384)return unavailable;chunks.push(bytes);}
  const state=JSON.parse(Buffer.concat(chunks));
  if(state.ready!==true||state.mode!=='supervised_single_flight_v1'||typeof state.workerId!=='string'||state.workerId.length>160)return unavailable;
  const pinsMatch=stableJson(state.sourceRuntime?.runtimeIdentity??null)===stableJson(catalog.sourceSampleRuntime?.runtimeIdentity??{});
  return {enabled:true,mode:state.mode,ready:true,workerId:state.workerId,sourceRuntime:pinsMatch?'configured_source_audition_required':'unavailable',...(pinsMatch?{runtimeIdentity:state.sourceRuntime.runtimeIdentity}:{})};
 }catch{return unavailable;}
}
