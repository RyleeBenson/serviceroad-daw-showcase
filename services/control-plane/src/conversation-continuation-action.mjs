import {HttpError,requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {resolveConversationAudioSource} from './conversation-source-context.mjs';
import {resolveContinuationPlacement} from './continuation-placement.mjs';
const hash=value=>sha256Hex(stableJson(value));
const fail=(code,message)=>{throw new HttpError(409,code,message);};
/** This compiles a saved request; no transcription or generation is dispatched. */
export function compileConversationContinuationAction({raw,action,revision,request,audioContext,song}){
  const songId=requireUuid(song.id,'songId');
  if(audioContext?.songId&&audioContext.songId.toLowerCase()!==songId.toLowerCase())fail('continuation_source_song_changed','The selected recording context belongs to another Song.');
  if(raw.targetAbc!==null||raw.targetTempoBpm!==null||(raw.pitchSemitones??0)!==0)
    fail('continuation_control_unavailable','This forward extension uses the actual selected recording and its transcription. A different total score, source retiming or source rewrite needs its own explicit supported operation.');
  const durationSeconds=raw.durationSeconds??30;
  if(typeof durationSeconds!=='number'||!Number.isFinite(durationSeconds)||durationSeconds<=0||!Number.isSafeInteger(Math.ceil(durationSeconds*48000)))
    fail('invalid_continuation_duration','Use a positive finite duration for the newly generated extension.');
  if(typeof raw.style!=='string'||!raw.style.trim()||raw.style.includes('\0'))fail('invalid_continuation_direction','The saved continuation needs its musical direction.');
  let resolved,keptSourceSelection=null;
  try { resolved=resolveConversationAudioSource({audioContext,sourceAssetId:raw.sourceAssetId,sourceRegionId:raw.sourceRegionId}); }
  catch(error){
    if(error.code!=='conversation_source_unavailable'||raw.sourceRegionId!==null)throw error;
    const assetId=requireUuid(raw.sourceAssetId,'sourceAssetId');
    const selected=audioContext.selectedContext;
    if(selected?.kind==='audio_asset'&&selected.id.toLowerCase()!==assetId||['audio_region','inspiration'].includes(selected?.kind))throw error;
    const kept=(audioContext.keptRecordings??[]).filter(item=>item.assetId.toLowerCase()===assetId);
    if(kept.length!==1)fail('continuation_source_selection_required','Choose one exact saved recording placement before extending it.');
    const item=kept[0],clip=revision.document.arrangement?.clips?.find(c=>c.id===item.clipId);
    if(!clip||clip.source.assetId!==item.assetId||clip.source.sha256!==item.sha256||clip.source.takeId!==item.takeId
      ||['startSample','endSample','sampleRateHz'].some(key=>clip.source[key]!==item[key]))fail('continuation_source_changed','The saved recording selection changed.');
    keptSourceSelection={clipId:item.clipId,clipSha256:hash(clip),takeId:item.takeId,assetId:item.assetId,sha256:item.sha256,
      startSample:item.startSample,endSample:item.endSample,sampleRateHz:item.sampleRateHz};
    const regionId=stableUuid(`continuation-source-region:${action.id}:${hash(keptSourceSelection)}`);
    resolved={source:{takeId:item.takeId,role:'source'},sourceIdentity:{assetId:item.assetId,sha256:item.sha256,
      startSample:item.startSample,endSample:item.endSample,sampleRateHz:item.sampleRateHz,regionId}};
  }
  const matchingTakes=(audioContext.keptRecordings??[]).filter(item=>item.assetId===resolved.sourceIdentity.assetId
    &&item.sha256===resolved.sourceIdentity.sha256&&['startSample','endSample','sampleRateHz'].every(key=>item[key]===resolved.sourceIdentity[key]));
  const takeId=resolved.source.takeId??(matchingTakes.length===1?matchingTakes[0].takeId:null);
  const source={...resolved.sourceIdentity,songId,role:resolved.source.role??'source',...(takeId?{takeId}:{})};
  const placement=resolveContinuationPlacement({songId,revision,source});
  if(placement.status==='ambiguous')fail('continuation_anchor_ambiguous',placement.reason);
  // No placement gate on generation. A previously unplaced source is kept with
  // its suffix in one additive revision; existing placements remain untouched.
  const renderRate=revision.document.arrangement?.renderSampleRateHz??48000;
  const newSourceFrames=Math.round(source.endSample*renderRate/source.sampleRateHz)-Math.round(source.startSample*renderRate/source.sampleRateHz);
  const timelineStartSeconds=placement.status==='ready'?placement.timelineStartSeconds:newSourceFrames/renderRate;
  const lyrics=raw.instrumental===true?'[instrumental]':raw.lyrics??request.materials?.lyrics;
  if(typeof lyrics!=='string'||!lyrics.trim())fail('continuation_lyrics_required','Retain the actual requested vocal words or choose instrumental continuation.');
  const next={...action,timelineStartSeconds,source,continuationPlacement:placement,
    limitations:['This generates forward from the actual selected recording and its transcription. It does not add simultaneous accompaniment or rewrite the original.',
      'The original audio stays unchanged. The complete regenerated output is retained separately; only its new suffix is selected for placement.',
      'The requested length limits added score material. Rendered length is approximate and is never silently trimmed; acoustic note adherence and the audible join require listening.'],
    input:{type:'continuation',preparation:true,idempotencyKey:`conversation-continuation:${action.id}`,
      sourceAssetId:source.assetId,sourceRegionId:source.regionId,expectedSourceSha256:source.sha256,
      takeId:takeId??null,contextReferenceId:raw.contextReferenceId,
      raw:{style:raw.style,durationSeconds,lyrics,seed:831006},...(keptSourceSelection?{keptSourceSelection}:{}),ownerRequest:structuredClone(request)}};
  delete next.maximumDurationSeconds;delete next.contentSha256;
  next.contentSha256=hash(next);return next;
}
