import { loadPerformanceCatalog, publicPerformanceCatalog } from './performance-catalog.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { listMusicReferences, replaceMusicReferenceAndRebindPlan } from './phase-a-repository.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { buildSourceTimingMap } from './source-timing-map.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const fields=['baseRevisionId','referenceId','contentHash','clipId','targetTempoBpm'];

/** Explicit timing inspection/choice. Read the already completed immutable
 * attempt with observeExecution:false. Neither route dispatches, reconciles,
 * cancels or repeats any transcription, composition or audio generation. */
export async function dispatchSourceTimingAction({method,action,songId,requestId,body,query={}},dependencies={}) {
  if(!['timing-map','timing-choice'].includes(action))return null;
  if(action==='timing-map'&&method!=='GET'||action==='timing-choice'&&method!=='POST')return null;
  const input=action==='timing-map'?query:body;
  const allowed=action==='timing-map'?fields:[...fields,'mapSha256','mode','timingBasis','choiceId','explicitChoice'];
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!allowed.includes(key)))throw new HttpError(400,'invalid_source_timing_request','Use the exact displayed source timing choice.');
  const deps={getSongPlan,listMusicReferences,replaceMusicReferenceAndRebindPlan,getSongAudioRegionSource,buildSourceTimingMap,loadPerformanceCatalog,publicPerformanceCatalog,...dependencies};
  const baseRevisionId=requireUuid(input.baseRevisionId,'baseRevisionId'),referenceId=requireUuid(input.referenceId,'referenceId');
  if(!/^[a-f0-9]{64}$/.test(input.contentHash??''))throw new HttpError(400,'invalid_source_timing_request','An exact saved reference content hash is required.');
  const clipId=input.clipId?requireUuid(input.clipId,'clipId'):null;
  const targetTempoBpm=input.targetTempoBpm==null||input.targetTempoBpm===''?null:Number(input.targetTempoBpm);
  const choice=action==='timing-choice';
  let choiceId=null,choiceHash=null;
  if(choice){
    choiceId=requireUuid(input.choiceId,'choiceId');
    if(input.explicitChoice!==true||!['source','half','double'].includes(input.mode)||!['follow_source','fit_requested_tempo'].includes(input.timingBasis)
      ||!/^[a-f0-9]{64}$/.test(input.mapSha256??''))throw new HttpError(400,'invalid_source_timing_choice','Choose whether new music should follow this recording or fit the requested tempo, using the displayed timing map.');
    choiceHash=hash({...input,songId,requestId});
  }
  const plan=await deps.getSongPlan(songId),references=await deps.listMusicReferences(songId);
  if(!plan?.currentRevision)fail('source_timing_plan_missing','The saved Song is unavailable.');
  if(choice){
    const reused=references.find(ref=>same(ref.provenance?.sourceTimingChoice?.choiceId,choiceId));
    if(reused){if(reused.provenance.sourceTimingChoice.requestSha256!==choiceHash)fail('source_timing_choice_conflict','This choice identity belongs to different timing intent.');
      return {status:200,body:{reference:reused,plan,reused:true}};}
  }
  if(!same(plan.currentRevision.id,baseRevisionId))fail('stale_plan_revision','The Song changed. Inspect its current source timing before saving a choice.');
  const reference=references.find(ref=>same(ref.id,referenceId));
  if(!reference||reference.contentHash!==input.contentHash||!same(reference.provenance?.transcriptionRequestId,requestId))fail('source_timing_reference_changed','The displayed source interpretation changed. Open its current retained evidence.');
  const original=reference.sourceAsset??reference,range=reference.selection??reference;
  const source=await deps.getSongAudioRegionSource(songId,original.assetId);
  if(!source||source.asset.sha256!==original.sha256||source.decodeSampleRateHz!==Number(range.sampleRateHz)||source.sampleCount<Number(range.endSample))fail('source_timing_source_changed','The same-Song original source and decoded range are unavailable.');
  const attempts=deps.attempts??createAudioTranscriptionAttempts();
  const attempt=await attempts.read({songId,requestId,observeExecution:false});
  const result=deps.buildSourceTimingMap({songId,revision:plan.currentRevision,reference,attempt,clipId,targetTempoBpm});
  if(!choice){
    let deterministicPerformer;
    try{const catalog=deps.publicPerformanceCatalog(await deps.loadPerformanceCatalog());
      deterministicPerformer={enabled:catalog.enabled,reason:catalog.reason,profiles:catalog.profiles.map(profile=>({id:profile.id,name:profile.name,available:profile.available,supportedPartKinds:profile.supportedPartKinds}))};
    }catch{deterministicPerformer={enabled:false,reason:'The sampled performer configuration could not be verified.',profiles:[]};}
    return {status:200,body:{...result,deterministicPerformer}};
  }
  if(result.status!=='mapped'||result.mapSha256!==input.mapSha256)fail('source_timing_map_changed','The source, placement or Song clock changed after this preview. No timing choice was saved.');
  const selected=result.map.alternatives.find(item=>item.mode===input.mode);
  const snapshot=structuredClone(reference);for(const key of ['id','contentHash','createdAt'])delete snapshot[key];
  snapshot.sourceTimingInterpretation={schemaVersion:1,map:result.map,mapSha256:result.mapSha256,
    choice:{id:choiceId,mode:input.mode,timingBasis:input.timingBasis,requestedTempoBpm:result.map.requestedTempoBpm,
      selectedNominalNotationBpm:selected.nominalNotationBpm,source:'explicit_owner_control',selectedAt:new Date().toISOString()},
    scope:'timing_intent_and_evidence_only',nativeConditioningReady:selected.nativeConditioningReady,sourceAudioModified:false,originalNotationModified:false,
    musicalTimingConfirmed:false,newPerformanceStarted:false};
  snapshot.provenance={...(snapshot.provenance??{}),sourceTimingChoice:{choiceId,requestSha256:choiceHash,previousReferenceId:reference.id,
    previousReferenceContentHash:reference.contentHash,mapSha256:result.mapSha256}};
  const saved=await deps.replaceMusicReferenceAndRebindPlan({songId,baseRevisionId,snapshot,supersedesReferenceId:reference.id,
    expectedReferenceContentHash:reference.contentHash,summary:input.timingBasis==='follow_source'?'Saved source-following timing intent':'Saved requested-tempo timing intent; original recording unchanged'});
  if(saved.stale)fail('stale_plan_revision','The Song changed while saving this timing choice. Reopen the current source interpretation; no performance was started.');
  return {status:201,body:{reference:saved.reference,...(saved.plan?{plan:saved.plan}:{}),reused:false}};
}
