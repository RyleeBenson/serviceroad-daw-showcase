import { sourceMinimumBodyGateFrames } from './source-render-preparation.mjs';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {getAsset,isSongAssetLinked,linkSongAsset} from './repository.mjs';
import {getSongPlan} from './song-plan-repository.mjs';
import {persistAsset,persistFileAsset} from './asset-store.mjs';
import {downloadBlob,putBuffer} from './blob.mjs';
import {readSourceSampleDefinition,materializeSourceSampleProfile} from './source-sample-profile-service.mjs';
import {readSourceSampleRuntime,materializeRuntimeLibrary,SOURCE_RESOURCE_LIMITS,verifySourceSampleReviewAccess} from './performance-source-profile-runtime.mjs';
import {compilePartPerformanceCommands} from './part-performance-commands.mjs';
import {renderPartPerformance,verifyPerformanceArtifact} from './performance-runtime.mjs';
import {admitSourceSampleEvents,sourceSampleGateFrameLimit} from './source-sample-profile.mjs';

const VERSION='source-sound-qualification-v1';
const INTENT_OBSERVATION_MS=5*60*1000;
const supportedRate=value=>{if(![44100,48000,88200,96000].includes(value))fail('source_performer_rate_unsupported','Choose a supported common Song output rate.');return value;};
const hash=value=>sha256Hex(stableJson(value));
const sameUuid=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const defaults={getAsset,isSongAssetLinked,linkSongAsset,getSongPlan,persistAsset,persistFileAsset,downloadBlob,putBuffer,renderPartPerformance};
const identity=(songId,profileId,definition,runtime,renderSampleRateHz)=>({version:VERSION,songId:requireUuid(songId,'songId'),profileId:'source.sample.'+requireUuid(profileId.slice('source.sample.'.length),'sourceProfileAssetId'),definitionSha256:definition.definitionSha256,ownerKeySha256:definition.ownerKeySha256,runtimeIdentity:runtime.runtimeIdentity,renderSampleRateHz:supportedRate(renderSampleRateHz),sampleRatePolicy:'sfizz_native_sample_rate_conversion_v1',resourceLimits:SOURCE_RESOURCE_LIMITS});
const qualificationReview=definition=>({state:'review_required',previewAuthoritySha256:definition.review.authority.authoritySha256,rootHypothesisSha256:hash(definition.review.rootHypothesis),analysisAsset:definition.analysisAsset,scope:'engine_execution_only_not_pitch_or_artist_acceptance'});
const prefix=value=>`source-sound-qualification/v1/${value.songId}/${hash(value)}`;
async function outputRate(songId,renderSampleRateHz,deps){
 if(renderSampleRateHz!==undefined&&renderSampleRateHz!==null)return supportedRate(renderSampleRateHz);
 const plan=await deps.getSongPlan(songId),document=plan?.currentRevision?.document;
 if(!document)fail('source_qualification_plan_required','The source audition requires its saved Song revision.');
 return supportedRate(document.performance?.sampleRateHz??document.arrangement?.renderSampleRateHz??48000);
}
function liveIntent(intent){
 const start=Date.parse(intent?.startedAt),end=Date.parse(intent?.observationDeadline);
 return Number.isFinite(start)&&Number.isFinite(end)&&end>start&&end-start<=INTENT_OBSERVATION_MS&&start<=Date.now()&&Date.now()<end&&end-Date.now()<=INTENT_OBSERVATION_MS;
}
async function readAttemptChain(expected,deps,signal){
 const key=prefix(expected);let originalIntent=null,previousTerminal=null,lastStopped=null;
 for(let attempt=0;attempt<=3;attempt++){
  const attemptKey=attempt?`${key}/attempt-${attempt}`:key,prior=await readJsonBlob(`${attemptKey}/intent.json`,deps,signal,true);
  if(!prior)return {attempt,attemptKey,originalIntent,previousTerminal,lastStopped};
  const intent=prior.value;
  if(stableJson(intent.identity)!==stableJson(expected)||intent.attempt!==attempt||stableJson(intent.previousTerminal)!==stableJson(previousTerminal)
   ||originalIntent&&(intent.jobSha256!==originalIntent.jobSha256||stableJson(intent.authority)!==stableJson(originalIntent.authority)||stableJson(intent.sourceRoot)!==stableJson(originalIntent.sourceRoot)))fail('source_qualification_changed','The retained source audition attempt chain changed.');
  originalIntent??=intent;
  const terminal=await readJsonBlob(`${attemptKey}/terminal.json`,deps,signal,true);
  if(!terminal||terminal.value.intentSha256!==hash(intent)||terminal.value.nativeProcessClosed!==true||terminal.value.validOutputPresent!==false){
   return {attempt,attemptKey,originalIntent,previousTerminal,lastStopped,blockedIntent:intent,inProgress:!terminal&&liveIntent(intent)};
  }
  lastStopped={attemptKey,terminalSha256:terminal.sha256};previousTerminal={blobName:`${attemptKey}/terminal.json`,sha256:terminal.sha256};
 }
 return {exhausted:true,originalIntent,previousTerminal,lastStopped};
}

async function readJsonBlob(name,deps,signal,missing=false){
 let response;
 try{response=await deps.downloadBlob(name,undefined,undefined,{abortSignal:signal});}
 catch(error){if(missing&&error.statusCode===404)return null;throw error;}
 const stream=response.readableStreamBody;if(!stream)fail('source_qualification_unavailable','The retained qualification returned no bytes.');
 const chunks=[];let size=0;
 try{for await(const chunk of stream){signal?.throwIfAborted();size+=chunk.length;if(size>256*1024)fail('source_qualification_invalid','The retained qualification exceeds its size bound.');chunks.push(chunk);}}
 finally{stream.destroy?.();}
 const bytes=Buffer.concat(chunks);let value;
 try{value=JSON.parse(bytes);}catch{fail('source_qualification_invalid','The retained qualification is not valid JSON.');}
 return {value,sha256:sha256Hex(bytes),byteCount:bytes.length};
}
async function linkedAsset(songId,id,sha256,deps){
 const asset=await deps.getAsset(requireUuid(id,'qualificationAssetId'));
 if(!asset||asset.sha256!==sha256||!await deps.isSongAssetLinked(songId,id))fail('source_qualification_scope_changed','The source audition evidence is not linked to this exact Song and asset hash.');
 return asset;
}

/** Read only. A missing or unknown outcome never runs a new audition. */
export async function readSourceSoundQualification({songId,profileId,definition,runtime,renderSampleRateHz,signal},overrides={}){
 const deps={...defaults,...overrides};renderSampleRateHz=await outputRate(songId,renderSampleRateHz,deps);
 const expected=identity(songId,profileId,definition,runtime,renderSampleRateHz),key=prefix(expected);
 const index=await readJsonBlob(`${key}/receipt.json`,deps,signal,true);
 if(!index)fail('source_sound_audition_required','This exact saved sound and engine require a retained source-backed audition before score performance.');
 if(stableJson(index.value.identity)!==stableJson(expected))fail('source_qualification_changed','The retained source audition identity differs from the requested sound or engine.');
 const result=await verifyQualificationAsset({songId,profileId,definition,runtime,signal,expected,assetId:index.value.assetId,assetSha256:index.value.sha256},deps);
 if(result.receipt.state==='measured_source_audition_rejected'){const error=new HttpError(409,'source_sample_gate_inaudible','The saved native audition is too weak for prepared playback. Choose a stronger clean sound or deliberate source region; the original audition remains saved.');error.sourceAudibilityReceipt={assetId:result.assetId,sha256:result.sha256,audioAssetId:result.audioAssetId};throw error;}
 return result;
}
async function verifyQualificationAsset({songId,profileId,definition,runtime,signal,expected,assetId,assetSha256},deps){
 const asset=await linkedAsset(songId,assetId,assetSha256,deps);
 if(asset.metadata?.role!=='source_sound_qualification')fail('source_qualification_invalid','The retained asset is not a source-sound qualification receipt.');
 const loaded=await readJsonBlob(asset.blobName,deps,signal);
 if(loaded.sha256!==asset.sha256||loaded.byteCount!==asset.byteCount)fail('source_qualification_changed','The qualification receipt bytes changed.');
 const q=loaded.value,r=q.nativeReceipt,d=q.decoded;
 const audible=!definition.constraints.renderPreparation||(d?.peak>=.001&&d?.rms>=.00001);
 if(q.version!==VERSION||q.state!==(audible?'measured_source_audition':'measured_source_audition_rejected')||stableJson(q.identity)!==stableJson(expected)
  ||!sameUuid(q.sourceProfileAssetId,profileId.slice('source.sample.'.length))||!sameUuid(q.sourceAssetId,definition.source.assetId)
  ||q.sourceSha256!==definition.source.sha256||q.sampleSha256!==definition.sample.sha256
  ||q.instrumentSha256!==sha256Hex(definition.sfz)||q.sampleManifestSha256!==hash(definition.sampleManifest)
  ||stableJson(q.resourceLimits)!==stableJson(SOURCE_RESOURCE_LIMITS)||!Number.isInteger(q.maxIsolatedLanes)||q.maxIsolatedLanes<1||q.maxIsolatedLanes>SOURCE_RESOURCE_LIMITS.maxIsolatedLanes
  ||!r||!d||r.sha256!==d.sha256||r.sampleCount!==d.sampleCount||r.sampleRateHz!==d.sampleRateHz||d.sampleRateHz!==expected.renderSampleRateHz||d.channels!==2
  ||d.sampleCount<1||d.sampleCount>d.sampleRateHz*35||!(d.peak>0)||!(d.rms>0)
  ||r.librarySha256!==runtime.runtimeIdentity.librarySha256||r.adapterSha256!==runtime.runtimeIdentity.adapterSha256||r.compilerSha256!==runtime.runtimeIdentity.compilerSha256
  ||r.instrumentSha256!==q.instrumentSha256||r.sampleManifest?.sha256!==q.sampleManifestSha256
  ||r.commandsSha256!==q.commandsSha256||stableJson(r.sourceRoot)!==stableJson(q.sourceRoot)||!sameUuid(q.sourceRoot?.songId,expected.songId)||stableJson(r.sourceResourceLimits)!==stableJson(SOURCE_RESOURCE_LIMITS)
  ||!Number.isFinite(r.peakResidentKiB)||r.peakResidentKiB*1024>SOURCE_RESOURCE_LIMITS.memoryBytes
  ||!Array.isArray(r.maximumActiveVoicesPerLane)||r.maximumActiveVoicesPerLane.length!==q.maxIsolatedLanes
  ||q.musicalAcceptance!=='unreviewed'||q.acousticAttackAlignmentVerified!==false)fail('source_qualification_invalid','The retained receipt does not establish this actual source, bounded native execution and decoded output.');
 if(definition.constraints.renderPreparation ? stableJson(q.preparationAudibility)!==stableJson({version:'source-preparation-audibility-v1',minimumPeak:.001,minimumRms:.00001,meetsMinimum:audible,nativeRenderCompleted:true,musicalAcceptance:'unreviewed'}) : q.preparationAudibility!==undefined)fail('source_qualification_changed','The prepared source audibility measurement changed.');
 if(definition.review ? stableJson(q.sourceReview)!==stableJson(qualificationReview(definition)) : q.sourceReview!==undefined)fail('source_qualification_changed','The native receipt changed the source review uncertainty.');
 const audio=await linkedAsset(songId,q.audioAssetId,d.sha256,deps);
 if(audio.contentType!=='audio/wav'||audio.byteCount!==44+d.sampleCount*8)fail('source_qualification_changed','The retained audition audio differs from its decoded receipt.');
 return {assetId:asset.id,sha256:asset.sha256,receipt:q,audioAssetId:audio.id};
}

/** Explicit functional sound preparation, not a GET, score render or diagnostic
 * fixture. Its bounded native audition uses the actual saved source sample.
 * Create-only intent prevents replay after an unknown native/upload outcome. */
export async function qualifySourceSoundProfile({songId,profileId,definitionSha256,ownerKeySha256,catalog,authority,renderSampleRateHz,signal,onCheckpoint,retryStoppedAttempt=false,reviewAuthority=null,selectedReview=null},overrides={}){
 const deps={...defaults,...overrides};songId=requireUuid(songId,'songId');
 if(catalog?.enabled!==true)fail('performer_dispatch_disabled','Source sound preparation is not enabled on this runtime.');
 if(!authority||typeof authority.requestKey!=='string'||!authority.requestKey||authority.requestKey.length>192||typeof authority.stepId!=='string'||authority.stepId.length>192)fail('source_qualification_authority_required','The explicit sound-preparation request and step identity are required.');
 const retained=await readSourceSampleDefinition({songId,profileId,definitionSha256,ownerKeySha256,signal},deps),definition=retained.definition;
 if(ownerKeySha256!==definition.ownerKeySha256)fail('source_qualification_scope_changed','The sound-preparation owner differs from the retained source profile.');
 await verifySourceSampleReviewAccess({songId,definition,reviewAuthority,selectedReview,signal},deps);
 renderSampleRateHz=await outputRate(songId,renderSampleRateHz,deps);
 const runtime=await readSourceSampleRuntime(catalog),expected=identity(songId,profileId,definition,runtime,renderSampleRateHz),key=prefix(expected);
 const existing=await readJsonBlob(`${key}/receipt.json`,deps,signal,true);
 if(existing)return readSourceSoundQualification({songId,profileId,definition,runtime,renderSampleRateHz,signal},deps);
 const chain=await readAttemptChain(expected,deps,signal);
 if(chain.inProgress)fail('source_qualification_in_progress','The exact source audition is within its bounded observation window. Observe its retained outcome; do not start another.');
 if(chain.blockedIntent||chain.lastStopped&&!retryStoppedAttempt)fail('source_qualification_outcome_unknown','Recover retained output first. Another audition requires exact stopped-child and absent-valid-output evidence for this attempt.');
 if(chain.exhausted)fail('source_qualification_retry_exhausted','The bounded source audition failed repeatedly; resolve its retained native failure before another attempt.');
 const {attempt,attemptKey,previousTerminal,originalIntent}=chain;
 const plan=await deps.getSongPlan(songId);
 if(!plan?.currentRevision)fail('source_qualification_plan_required','The source audition requires its saved Song revision.');
 const material=await materializeSourceSampleProfile({songId,profileId,definitionSha256:definition.definitionSha256,ownerKeySha256,assetRoot:runtime.assetRoot,signal},deps);
 const libraryPath=await materializeRuntimeLibrary(runtime),c=definition.constraints,rate=renderSampleRateHz;
 const naturalOutputFrames=Math.ceil(definition.sample.sampleCount*rate/definition.sample.sampleRateHz);
 const pitched=c.kind==='pitched',keys=pitched?c.supportedMidiNotes:[definition.mapping.hitMidi];
 const events=[];let frame=0;
 for(const [i,midi] of keys.entries()){
  const exactGate=pitched?sourceSampleGateFrameLimit(c,midi,rate):null;
  const ratio=pitched?2**((midi-c.rootMidi+c.tuneCents/100)/12):1;
  const reviewGate=definition.review&&pitched?Math.max(Math.floor(rate*.12),Math.ceil((c.observedActiveStartFrame+Math.ceil(c.sampleRateHz*.02))*rate/c.sampleRateHz/ratio)):null;
  const minimumBodyGate=pitched?sourceMinimumBodyGateFrames(c,midi,rate):null;
  const requestedGate=minimumBodyGate===null?reviewGate:Math.max(reviewGate??Math.floor(rate*.12),minimumBodyGate);
  const gate=pitched?Math.max(1,Math.min(requestedGate??Math.floor(rate*.12),Math.floor(c.maxNoteDurationByMidi[midi]*rate/(requestedGate===null?2:1)),exactGate?.maximumGateFrames??Infinity)):Math.max(1,Math.min(Math.floor(rate*.12),naturalOutputFrames));
  if(minimumBodyGate!==null&&gate<minimumBodyGate)fail('source_sample_gate_inaudible','This sound has no complete measured body within its supported gate. Choose a clean, faster-attack source; the original is unchanged.');
  events.push({event:{id:`audition-${i}`,voiceId:'audition',kind:pitched?'note':'percussion',...(pitched?{midi}:{hitMidi:midi}),velocity:80},startFrame:frame,endFrame:frame+gate});
  // A second same-key gate actually exercises isolated note-off ownership.
  if(pitched&&i===0)events.push({event:{id:'audition-overlap',voiceId:'audition',kind:'note',midi,velocity:64},startFrame:frame,endFrame:frame+gate});
  frame+=gate+Math.ceil(rate*.01);
 }
 const outputFrames=frame+((definition.review||c.renderPreparation)&&!pitched?naturalOutputFrames:Math.min(naturalOutputFrames,rate*2)),profile={id:profileId,inputMidiOffset:0,soundingMidiRange:pitched?[Math.min(...keys),Math.max(...keys)]:null,percussionMidiMap:c.percussionMidiMap,percussionReleasePolicy:'one_shot'};
 const part={partId:'source-sound-audition',part:{kind:pitched?'pitched':'percussion'},sampleRateHz:rate,events};
 if(c.gateDurationPolicy||definition.review||c.renderPreparation)admitSourceSampleEvents({definition,part,outputEndFrame:outputFrames});
 const schedule=compilePartPerformanceCommands({part,profile,outputFrames});
 const sourceRoot=originalIntent?.sourceRoot??{kind:'source_sound_audition',songId,revisionId:plan.currentRevision.id,documentSha256:hash(plan.currentRevision.document),compositionSha256:hash({auditionOf:definition.definitionSha256}),songEndSeconds:outputFrames/rate,songEndFrame:outputFrames};
 const job={schemaVersion:1,...runtime.runtimeIdentity,libraryPath,instrumentPath:material.instrumentPath,instrumentSha256:material.instrumentSha256,sampleRoot:material.sampleRoot,sampleManifestPath:material.sampleManifestPath,sampleManifestSha256:material.sampleManifestSha256,sourceRoot,schedule,sourceResourceLimits:SOURCE_RESOURCE_LIMITS};
 if(outputFrames>rate*35||schedule.lanes.length>SOURCE_RESOURCE_LIMITS.maxIsolatedLanes)fail('source_qualification_bound','The audition exceeds its source preparation envelope.');
 const startedAt=new Date().toISOString();
 const intent={identity:expected,attempt,previousTerminal,startedAt,observationDeadline:new Date(Date.parse(startedAt)+INTENT_OBSERVATION_MS).toISOString(),authority:originalIntent?.authority??{requestKey:authority.requestKey,stepId:authority.stepId,...(authority.audioPlanId?{audioPlanId:requireUuid(authority.audioPlanId,'audioPlanId')}:{})},jobSha256:hash(job),sourceRoot};
 await onCheckpoint?.({stage:'source_audition_intent',intent,blobName:`${attemptKey}/intent.json`});
 try{await deps.putBuffer(`${attemptKey}/intent.json`,Buffer.from(stableJson(intent)),'application/json',{abortSignal:signal});}
 catch(error){if(error.statusCode===409||error.statusCode===412){const concurrent=await readAttemptChain(expected,deps,signal);if(concurrent.inProgress)fail('source_qualification_in_progress','Another observer owns this exact source audition; observe its bounded outcome.');}error.sourceQualificationRecovery={key,intent,state:'intent_outcome_unconfirmed_no_replay'};throw error;}
 const workDir=await mkdtemp(path.join(tmpdir(),'source-audition-')),saved={key,attemptKey,intent,workDir,audioAssetId:null,qualificationAssetId:null};let completed=false;
 try{
  signal?.throwIfAborted();
  const rendered=await deps.renderPartPerformance({job,runtime:{pythonPath:runtime.pythonPath,assetRoot:runtime.assetRoot},workDir,signal,timeoutMs:120000});
  if(!(rendered.decoded.peak>0)||!(rendered.decoded.rms>0)||rendered.receipt.peakResidentKiB*1024>SOURCE_RESOURCE_LIMITS.memoryBytes)fail('source_qualification_silent','The actual source audition returned silence or exceeded its resource envelope.');
  const audible=!c.renderPreparation||(rendered.decoded.peak>=.001&&rendered.decoded.rms>=.00001);
  saved.outputPath=rendered.outputPath;
  const base={version:VERSION,state:audible?'measured_source_audition':'measured_source_audition_rejected',...(c.renderPreparation?{preparationAudibility:{version:'source-preparation-audibility-v1',minimumPeak:.001,minimumRms:.00001,meetsMinimum:audible,nativeRenderCompleted:true,musicalAcceptance:'unreviewed'}}:{}),...(definition.review?{sourceReview:qualificationReview(definition)}:{}),identity:expected,authority:intent.authority,sourceRoot,sourceProfileAssetId:retained.sourceProfileAssetId,sourceAssetId:definition.source.assetId,sourceSha256:definition.source.sha256,sampleSha256:definition.sample.sha256,instrumentSha256:material.instrumentSha256,sampleManifestSha256:material.sampleManifestSha256,resourceLimits:SOURCE_RESOURCE_LIMITS,maxIsolatedLanes:schedule.lanes.length,commandsSha256:schedule.commandsSha256,jobSha256:hash(job),nativeReceipt:rendered.receipt,decoded:rendered.decoded,musicalAcceptance:'unreviewed',acousticAttackAlignmentVerified:false,scope:'Actual source sample, generated SFZ, scheduled native commands and decoded output. No source-isolation, timbral realism, or acoustic attack-alignment acceptance.'};
  await onCheckpoint?.({stage:'source_audition_rendered',...saved,receipt:base});
  const beforeUpload=intent=>onCheckpoint?.({stage:'source_audition_upload_intent',...saved,intent});
  const audio=(await deps.persistFileAsset({path:rendered.outputPath,sha256:rendered.decoded.sha256,byteCount:(await stat(rendered.outputPath)).size,contentType:'audio/wav',sampleRateHz:rate,channels:2,durationMs:outputFrames*1000/rate,metadata:{role:'source_sound_audition',decodedSampleCount:outputFrames},provenance:{songId,profileId:expected.profileId,definitionSha256:definition.definitionSha256,authority:intent.authority}},undefined,{beforeUpload})).asset;
  saved.audioAssetId=audio.id;await deps.linkSongAsset({songId,assetId:audio.id,role:'source_sound_audition'});await linkedAsset(songId,audio.id,audio.sha256,deps);
  const q={...base,audioAssetId:audio.id};
  await onCheckpoint?.({stage:'source_audition_audio_saved',...saved,receipt:q});
  const asset=(await deps.persistAsset({bytes:Buffer.from(stableJson(q)),contentType:'application/json',metadata:{role:'source_sound_qualification'},provenance:{songId,profileId:expected.profileId,definitionSha256:definition.definitionSha256,authority:intent.authority}},undefined,{beforeUpload})).asset;
  saved.qualificationAssetId=asset.id;await deps.linkSongAsset({songId,assetId:asset.id,role:'source_sound_qualification'});await linkedAsset(songId,asset.id,asset.sha256,deps);
  await onCheckpoint?.({stage:'source_audition_receipt_saved',...saved,sha256:asset.sha256});
  await deps.putBuffer(`${key}/receipt.json`,Buffer.from(stableJson({identity:expected,assetId:asset.id,sha256:asset.sha256})),'application/json',{abortSignal:signal});
  const result=await readSourceSoundQualification({songId,profileId,definition,runtime,renderSampleRateHz,signal},deps);completed=true;return result;
 }catch(error){
  if(error.sourceAudibilityReceipt)completed=true; // Rejected native audio and its receipt are durably retained.
  // A process 'close' event is stronger than a timeout. Inspect any output before
  // permitting an explicit same-request retry; exact WAVs are never discarded.
  if(error.nativeProcessClosed===true){
   let validOutputPresent=true;
   try{const output=path.join(workDir,'part.wav'),digest=createHash('sha256');for await(const bytes of createReadStream(output))digest.update(bytes);await verifyPerformanceArtifact(output,{sampleRateHz:rate,outputFrames,sha256:digest.digest('hex')});}
   catch(inspectError){validOutputPresent=['ENOENT','PERFORMANCE_ARTIFACT_INVALID'].includes(inspectError.code)?false:null;}
   const terminal={intentSha256:hash(intent),nativeProcessClosed:true,nativeExitCode:error.nativeExitCode??null,nativeExitSignal:error.nativeExitSignal??null,validOutputPresent,retainedWorkDir:workDir};
   try{await deps.putBuffer(`${attemptKey}/terminal.json`,Buffer.from(stableJson(terminal)),'application/json');await onCheckpoint?.({stage:'source_audition_stopped',...saved,terminal});}catch{}
  }
  error.sourceQualificationRecovery={...saved,state:'retained_source_audition_requires_reconciliation',assetRecovery:error.assetRecovery??null};throw error;
 }
 finally{if(completed)await rm(workDir,{recursive:true,force:true}).catch(()=>{});}
}

/** Reconcile a retained receipt after a lost index acknowledgement. This never
 * executes native code, makes a new audition or trusts a client-supplied pass. */
export async function recoverSourceSoundQualification({songId,profileId,definitionSha256,ownerKeySha256,catalog,qualificationAssetId,qualificationSha256,renderSampleRateHz,signal},overrides={}){
 const deps={...defaults,...overrides};songId=requireUuid(songId,'songId');
 const {definition}=await readSourceSampleDefinition({songId,profileId,definitionSha256,ownerKeySha256,signal},deps),runtime=await readSourceSampleRuntime(catalog);
 if(ownerKeySha256!==definition.ownerKeySha256)fail('source_qualification_scope_changed','The recovery owner differs from the retained source.');
 renderSampleRateHz=await outputRate(songId,renderSampleRateHz,deps);
 const expected=identity(songId,profileId,definition,runtime,renderSampleRateHz),key=prefix(expected),intent=await readJsonBlob(`${key}/intent.json`,deps,signal,true);
 if(!intent||stableJson(intent.value.identity)!==stableJson(expected))fail('source_qualification_intent_required','Recovery needs the original exact source audition intent.');
 const result=await verifyQualificationAsset({songId,profileId,definition,runtime,signal,expected,assetId:qualificationAssetId,assetSha256:qualificationSha256},deps);
 if(result.receipt.jobSha256!==intent.value.jobSha256||stableJson(result.receipt.authority)!==stableJson(intent.value.authority))fail('source_qualification_changed','The retained receipt does not match its original request.');
 try{await deps.putBuffer(`${key}/receipt.json`,Buffer.from(stableJson({identity:expected,assetId:result.assetId,sha256:result.sha256})),'application/json',{abortSignal:signal});}
 catch(error){if(error.statusCode!==409&&error.statusCode!==412)throw error;}
 return readSourceSoundQualification({songId,profileId,definition,runtime,renderSampleRateHz,signal},deps);
}

/** Public observation may use this proof, never the mutating qualifier. No
 * native execution, Blob writes, materialization or retry occurs here. */
export async function inspectSourceSoundQualificationRecovery({songId,profileId,definitionSha256,ownerKeySha256,catalog,renderSampleRateHz,qualificationAssetId,qualificationSha256,signal,allowNoIntent=false},overrides={}){
 try{
  const deps={...defaults,...overrides};songId=requireUuid(songId,'songId');
  const {definition}=await readSourceSampleDefinition({songId,profileId,definitionSha256,ownerKeySha256,signal},deps);
  if(ownerKeySha256!==definition.ownerKeySha256)return null;
  const runtime=await readSourceSampleRuntime(catalog);renderSampleRateHz=await outputRate(songId,renderSampleRateHz,deps);
  const expected=identity(songId,profileId,definition,runtime,renderSampleRateHz),identitySha256=hash(expected),key=prefix(expected);
  const original=await readJsonBlob(`${key}/intent.json`,deps,signal,true);
  const index=await readJsonBlob(`${key}/receipt.json`,deps,signal,true);
  if(!original)return allowNoIntent&&!index?{kind:'no_intent',identitySha256,profileId:expected.profileId,definitionSha256:expected.definitionSha256}:null;
  if(stableJson(original.value.identity)!==stableJson(expected))return null;
  if(index){
   if(stableJson(index.value.identity)!==stableJson(expected))return null;
   qualificationAssetId=index.value.assetId;qualificationSha256=index.value.sha256;
  }
  if(qualificationAssetId&&qualificationSha256){
   const q=await verifyQualificationAsset({songId,profileId,definition,runtime,signal,expected,assetId:qualificationAssetId,assetSha256:qualificationSha256},deps);
   if(q.receipt.jobSha256!==original.value.jobSha256||stableJson(q.receipt.authority)!==stableJson(original.value.authority))return null;
   return {kind:q.receipt.state==='measured_source_audition_rejected'?'rejected_source':'receipt',identitySha256,qualificationAssetId:requireUuid(q.assetId,'qualificationAssetId'),qualificationSha256:q.sha256};
  }
  const chain=await readAttemptChain(expected,deps,signal);
  if(chain.blockedIntent||chain.exhausted||!chain.lastStopped)return null;
  return {kind:'stopped_no_output',identitySha256,...chain.lastStopped};
 }catch{return null;}
}
