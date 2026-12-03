import type {SongPlanRead} from './control-api';
import type {MusicReference} from './phase-a-api';
export type TranscriptionReference = MusicReference & {
  provenance?: {transcriptionRequestId?:string};
  sourceTimingInterpretation?:{mapSha256:string;map:{sourceAbcSha256:string};choice:{id:string;mode:'source'|'half'|'double';timingBasis:'follow_source'|'fit_requested_tempo';requestedTempoBpm:number};nativeConditioningReady:boolean};
  transcription?: {
    rawAbc:string;rawAbcSha256:string;currentAbc:string;currentAbcSha256:string;
    selectionHash:string;status:string;importStatus:string;
    uncertainty:unknown;parserWarnings?:unknown[];
    evidence?:{notation?:{status?:'native'|'derived'|'failed';originalError?:string|null};projection?:Record<string,unknown>|null};
    claims:{humanMusicalReviewRecorded:boolean;perfectTranscription:boolean};
  };
};
export type TranscriptionAttempt = {
  status:'queued'|'running'|'response_available'|'cancelled'|'failed'|'completed'|'outcome_unknown'|'not_found';
  identity:{songId:string;requestId:string;refId:string;referenceSha256:string;baseRevisionId:string;sourceSha256:string};
  execution?:{name?:string;status?:string;cancelRequested?:boolean;terminalVerified?:boolean;stopArmed?:boolean};
  result?:{rawAbc:string|null;provider:unknown;usage:unknown;uncertainty:unknown;
    outcome?:{inference:'complete'|'failed';import?:'parsed'|'unsupported'|'not_available';notation:'native'|'derived'|'failed';usable:boolean;originalAbcAvailable:boolean};projection?:Record<string,unknown>|null};
  hasRawResponse?:boolean;failure?:{message?:string;code?:string};recovered?:boolean;inferenceStarted?:boolean;terminalReconciled?:boolean;
};
export type TranscriptionPage = {attempts:TranscriptionAttempt[];cursor:string|null;capabilities:{configured:boolean;dispatchEnabled:boolean};provider?:unknown};
async function call<T>(songId:string,suffix='',body?:unknown):Promise<T>{
  let response:Response;
  try{response=await fetch(`/control/v1/songs/${encodeURIComponent(songId)}/audio-transcriptions${suffix}`,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});}catch{throw new Error('The transcription connection was interrupted. Check saved attempts before starting another transcription.');}
  let value;
  try{value=await response.json();}catch{throw new Error('The transcription response could not be read. Check saved attempts before starting another transcription.');}
  if(!response.ok){const error=new Error(value?.error?.message||`Transcription request failed (${response.status}). Check saved attempts before retrying.`) as Error & {code?:string};error.code=value?.error?.code;throw error;}
  return value;
}
export const listAudioTranscriptions=(songId:string,cursor?:string)=>call<TranscriptionPage>(songId,cursor?`?cursor=${encodeURIComponent(cursor)}`:'');
export const readAudioTranscription=(songId:string,requestId:string)=>call<{attempt:TranscriptionAttempt}>(songId,`/${encodeURIComponent(requestId)}`);
const sourceFields=(reference:MusicReference,baseRevisionId:string)=>({referenceId:reference.id,contentHash:reference.contentHash,baseRevisionId});
export const startAudioTranscription=(songId:string,reference:MusicReference,baseRevisionId:string,requestId:string)=>call<{attempt:TranscriptionAttempt}>(songId,'',{...sourceFields(reference,baseRevisionId),requestId});
export const attachAudioTranscription=(songId:string,reference:MusicReference,baseRevisionId:string,requestId:string)=>call<{reference:TranscriptionReference;plan?:SongPlanRead}>(songId,`/${encodeURIComponent(requestId)}/attach`,sourceFields(reference,baseRevisionId));
export const correctAudioTranscription=(songId:string,reference:TranscriptionReference,baseRevisionId:string,correctedAbc:string)=>{
  if(!reference.provenance?.transcriptionRequestId)throw new Error('This reference has no saved transcription attempt.');
  return call<{reference:TranscriptionReference;plan?:SongPlanRead}>(songId,`/${encodeURIComponent(reference.provenance.transcriptionRequestId)}/correct`,{...sourceFields(reference,baseRevisionId),correctedAbc,humanReviewed:true});
};
export const confirmAudioTranscription=(songId:string,reference:TranscriptionReference,baseRevisionId:string)=>{
  if(!reference.provenance?.transcriptionRequestId||!reference.transcription)throw new Error('This reference has no saved transcription to review.');
  return call<{reference:TranscriptionReference;plan?:SongPlanRead}>(songId,`/${encodeURIComponent(reference.provenance.transcriptionRequestId)}/confirm`,{
    ...sourceFields(reference,baseRevisionId),rawAbcSha256:reference.transcription.rawAbcSha256,selectionHash:reference.transcription.selectionHash,humanReviewed:true
  });
};

/** Notes-first recreation: these exact transcribed notes go to YuE2 unchanged; the result is an ordinary generation/Take. */
export type TranscriptionRender={generationId:string;instrument:string;abcSha256:string;rawAbcSha256:string;mapping:string;tempoBpm:number;durationSeconds:number;soundingNotes:number;reused:boolean;generationStatus:string};
export const renderAudioTranscription=(songId:string,requestId:string,instrument:string,style:string,retryOf?:string)=>call<{render:TranscriptionRender}>(songId,`/${encodeURIComponent(requestId)}/render`,{instrument,style,...(retryOf?{retryOf}:{})});
export const recoverAudioTranscription=(songId:string,requestId:string)=>call<{attempt:TranscriptionAttempt}>(songId,`/${encodeURIComponent(requestId)}/recover`,{});
export const cancelAudioTranscription=(songId:string,requestId:string)=>call<{attempt:TranscriptionAttempt}>(songId,`/${encodeURIComponent(requestId)}/cancel`,{});

export type SourceTimingAlternative={mode:'source'|'half'|'double';nominalNotationBpm:number;targetTempoBpm:number;tempoExactlyMatches:boolean;
  maxOnsetDifferenceFrames:number;maxReleaseDifferenceFrames:number;notesDifferingAtFrameResolution:number;frameScheduleEquivalent:boolean;nativeConditioningReady:boolean;nextStep:string};
export type SourceTimingPreview=({status:'mapped';mapSha256:string;map:{requestedTempoBpm:number;notationTempoBpm:number;savedTempoAtAnchor:number|null;
  targetTempoChangesSavedClock:boolean;anchor:{clipId:string;renderSampleRateHz:number;selectedTimelineStartFrame:number};
  padding:Array<{side:string;quarters:string;meaning:string}>;notes:unknown[];alternatives:SourceTimingAlternative[]}}
  |{status:'anchor_choice_required';message:string;choices:Array<{clipId:string;timelineStartFrame:number;renderSampleRateHz:number}>}) & {deterministicPerformer?:{enabled:boolean;reason:string|null;profiles:Array<{id:string;name:string;available:boolean;supportedPartKinds:string[]}>}};
export type SourceTimingChoiceInput={baseRevisionId:string;referenceId:string;contentHash:string;clipId:string;targetTempoBpm:number;
  mapSha256:string;mode:'source'|'half'|'double';timingBasis:'follow_source'|'fit_requested_tempo';choiceId:string;explicitChoice:true};
export const previewSourceTiming=(songId:string,reference:TranscriptionReference,baseRevisionId:string,clipId:string|null=null,targetTempoBpm:number|null=null)=>{
  const requestId=reference.provenance?.transcriptionRequestId;if(!requestId)throw new Error('This source has no retained transcription attempt.');
  const query=new URLSearchParams({referenceId:reference.id,contentHash:reference.contentHash,baseRevisionId,
    ...(clipId?{clipId}:{}),...(targetTempoBpm!==null?{targetTempoBpm:String(targetTempoBpm)}:{})});
  return call<SourceTimingPreview>(songId,`/${encodeURIComponent(requestId)}/timing-map?${query}`);
};
export const saveSourceTimingChoice=(songId:string,requestId:string,input:SourceTimingChoiceInput)=>
  call<{reference:TranscriptionReference;plan?:SongPlanRead;reused:boolean}>(songId,`/${encodeURIComponent(requestId)}/timing-choice`,input);

export type SongMap={version:1;source:'transcription';tempoBpm:number|null;meter:string|null;key:string|null;totalBars:number;durationSeconds:number|null;sections:{name:string;bars:number;chords:string[];startBar:number}[]};
/** Planning step 1: tempo, meter, key and sections read off a finished score. */
export const readSongMap=(songId:string,requestId:string)=>call<{songMap:SongMap}>(songId,`/${encodeURIComponent(requestId)}/song-map`);
