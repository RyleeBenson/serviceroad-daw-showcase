// Synthetic SQL/asset ports only; the actual route and action observers run.
import {dispatchConversationAudioRoute} from '../src/conversation-audio-api.mjs';
import {bindPlanAuditionScope} from '../src/plan-audition-state.mjs';
import {stableUuid,sha256Hex} from '../src/domain.mjs';
export const historyId=value=>stableUuid(`complete-history-test:${value}`);
const clone=value=>structuredClone(value);
export function historyFixture({count=21}={}){
  const songId=historyId('song'),revisionId=historyId('revision'),identity={subject:'synthetic-history-owner'};
  const occurrence={id:'whole_song',name:'Whole Song',startBeat:{n:0,d:1},durationBeats:{n:8,d:1},requiredPartIds:[]};
  let plan={songId,currentRevision:{id:revisionId,document:{musicalPlan:{occurrences:[occurrence],parts:[],tempoMap:[{atBeat:{n:0,d:1},bpm:120}],meterMap:[]},arrangement:{clips:[]}}}};
  const scope=bindPlanAuditionScope(plan.currentRevision.document,occurrence.id),actions=Array.from({length:count},(_,i)=>({
    id:historyId(`action-${i}`),songId,requestMessageId:historyId(`request-${i}`),baseRevisionId:revisionId,
    createdAt:new Date(1700000000000+i).toISOString(),kind:'generate_recording',label:`Retained ${i}`,status:'prepared',
    input:{type:'generation',generationId:historyId(`generation-${i}`),requestSha256:sha256Hex(`request-${i}`)},
    ...(i%3===0?{planScope:{...scope,...(i===6?{scopeSha256:sha256Hex('older-scope')}:{})}}:{})}));
  let records=actions.flatMap((action,i)=>[
    {id:action.requestMessageId,role:'user',threadId:historyId('thread'),createdAt:new Date(1700000000000+i),context:{audioExecution:true,requestKey:`request-key-${i}`,baseRevisionId:revisionId}},
    {id:historyId(`notice-${i}`),role:'assistant',kind:'notice',threadId:historyId('thread'),createdAt:new Date(1700000000000+i),context:{conversationAudio:true,requestMessageId:action.requestMessageId,audioAction:action}}]);
  records.push({id:historyId('pending'),role:'user',threadId:historyId('thread'),createdAt:new Date(1700000000099),context:{audioExecution:true,requestKey:'genuinely-pending-request',baseRevisionId:revisionId}});
  const reads=[],writes=[];let beforeGeneration=null,afterRecords=null;
  const repository={getSong:async()=>({id:songId}),listConversationAudioRecords:async()=>{const value=clone(records);await afterRecords?.();return value;},recordCoproducerNotice:async()=>{writes.push('notice');throw Error('GET must not write');}};
  const options={getSongPlan:async()=>clone(plan),getSongPlanPublication:async()=>null,
    getGenerationResult:async id=>{reads.push(id);await beforeGeneration?.(id);const i=actions.findIndex(a=>a.input.generationId===id);if(i<0||i%3!==0)return null;
      return {generation:{id,songId,status:'succeeded',requestHash:actions[i].input.requestSha256},takes:[{id:historyId(`take-${i}`),audio:{id:historyId(`asset-${i}`),sha256:sha256Hex(`audio-${i}`),decodedSampleCount:48000,sampleRateHz:48000,byteCount:384044,channels:2}}]};},
    getJobForGeneration:async()=>({status:'succeeded'}),createGeneration:async()=>{writes.push('generation');throw Error('GET must not generate');}};
  const call=(query={},owner=identity)=>dispatchConversationAudioRoute({method:'GET',pathname:`/v1/songs/${songId}/coproducer/actions`,identity:owner,query},repository,options);
  return {songId,identity,actions,reads,writes,call,options,repository,get records(){return clone(records);},
    setGenerationHook(fn){beforeGeneration=fn;},setRecordsHook(fn){afterRecords=fn;},
    changePlan(){plan.currentRevision={...plan.currentRevision,id:historyId('new-revision')};},
    changeJournal(){records.push({id:historyId('new-wake'),createdAt:new Date(),context:{conversationAudioResume:{actionId:actions[0]?.id}}});},
    changeMembership(){records=records.filter(r=>r.context?.audioAction?.id!==actions.at(-1)?.id);}};
}
