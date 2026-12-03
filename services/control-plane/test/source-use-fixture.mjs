import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
import {buildAudioPlanAdmission} from '../src/audio-plan-contract.mjs';
import {sourceIntentRequest,compileSourceIntentResolution} from '../src/source-intent-contract.mjs';
export const hash=value=>sha256Hex(stableJson(value));
export const id=value=>stableUuid(`source-use-synthetic:${value}`);
export const clone=value=>structuredClone(value);
export function sourceFixture({count=2,message='Develop the guitar recording into new music and use the second recording changing energy as progression.',roles=null,legacy=false,primarySeconds=240}={}){
  const song={id:id('song')},baseRevision={id:id('revision'),document:{}},thread={id:id('thread'),songId:song.id};
  const sources=Array.from({length:count},(_,i)=>({id:id(`source-${i}`),sha256:sha256Hex(`synthetic-source-${i}`),
    sampleCount:(i?57:primarySeconds)*48000,sampleRateHz:48000,channels:2,role:'source',fileName:i?'Changing texture.wav':'Guitar idea.wav'}));
  const request={mode:'conversation',executeAudio:true,message,baseRevisionId:baseRevision.id,executionPolicy:'delegated',
    context:{kind:'song',id:song.id},sourceSelections:sources.map((source,i)=>({kind:'audio_asset',id:source.id,
      role:roles?.[i]??'from_request',semanticProgression:roles?.[i]==='semantic_progression'}))};
  const audioContext={songId:song.id,sources,regions:[],selectedContext:request.context};
  const ownerMessage={id:id('message'),role:'user',kind:'request',threadId:thread.id,content:request.message,
    context:{conversationMode:true,audioExecution:true,baseRevisionId:baseRevision.id,requestSha256:hash(request),requestKey:'synthetic-source-use-request'}};
  const admission=buildAudioPlanAdmission({song,baseRevision,thread,message:ownerMessage,request,source:{song},audioContext,references:[],retainLegacySourceUse:legacy});
  if(!admission)throw new Error('Fixture must enter the ordinary audio Plan path.');
  const action={id:admission.actionId,songId:song.id,requestMessageId:ownerMessage.id};
  const immutable={song,baseRevision,thread,message:ownerMessage,request,admission,audioContext};
  const record={id:action.id,songId:song.id,action,immutable,immutableSha256:hash(immutable),attempts:{},attemptHistory:[],plan:null,planSha256:null,
    phase:'admitted',steps:{},publications:[],checkpoint:null,activeStepId:null,error:null};
  return {song,baseRevision,thread,ownerMessage,request,admission,audioContext,action,record};
}
export function intentValue(record,{relationship='development',roles=null,request:retainedRequest=null}={}){
  const request=retainedRequest??sourceIntentRequest(record),text=request.input.ownerText;
  return {version:request.schema.properties.version.enum[0],status:'resolved',ambiguity:null,sources:request.input.sources.map((source,i)=>({
    sourceKey:source.sourceKey,role:roles?.[i]??(i?'semantic_progression':'musical_material'),relationship:i?'progression_control':relationship,
    semanticProgression:i>0,preserve:['Retain the original recordings.'],mayChange:i?[]:['Develop the requested new music.'],timeMapping:'unspecified',
    evidence:[Object.hasOwn(request.schema.properties.sources.items.properties.evidence.items.properties,'start')?{start:0,end:text.length,quote:text}:{quote:text}]}))};
}
export function resolveIntent(record,options={}){
  const request=sourceIntentRequest(record),completion={value:intentValue(record,options),evidence:{status:'completed',outcome:'complete',input:clone(request.input),instructions:request.instructions}};
  const attempt={stage:'source_intent',attemptId:id('intent-attempt'),owner:id('owner'),status:'completed',dispatchedAt:'2026-01-01T00:00:00.000Z',
    request,requestSha256:hash(request),completion,completionSha256:hash(completion)};
  const base=record.immutable.admission.sourceSelection.sourceUseObligations;
  record.attempts.source_intent=attempt;record.sourceUseResolution=compileSourceIntentResolution({base,attempt,ownerText:record.immutable.request.message});return record;
}
export function sourceStep(record,kind='reinterpret_recording'){
  const sources=record.immutable.audioContext.sources;
  return {id:'develop',source:{kind:'saved_audio',assetId:sources[0].id,regionId:null,stepId:null},
    operation:{kind,semanticSourceUses:sources.map((source,i)=>({role:i?'semantic_progression':'musical_material',semanticProgression:i>0,
      binding:{sourceIdentity:{assetId:source.id,sha256:source.sha256,startSample:0,endSample:source.sampleCount,sampleRateHz:source.sampleRateHz,regionId:null}}}))}};
}
export function memoryStore(initial){let record=clone(initial),writes=0;return {
  read:async()=>({value:clone(record)}),update:async(_action,fn)=>{const next=clone(record);if(fn(next)!==false){record=next;writes++;}return clone(record);},
  get value(){return clone(record);},get writes(){return writes;}
};}
