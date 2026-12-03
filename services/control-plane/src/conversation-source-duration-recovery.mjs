import { requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { createTranscriptionJobStore } from './audio-transcription-job-store.mjs';
import { createConfiguredAudioTranscriptionRuntime } from './audio-transcription-runtime.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const legacyMessage='Selected audio duration exceeds bounds or is too short for the candidate frontend.';
/** Observation only. A local rejection plus exact durable absence is required;
 * neither an unknown label nor elapsed time is permission to retry inference. */
export async function verifiedSourceDurationRecovery(action,state,dependencies={}) {
  try {
    const p=state?.preparation,r=state?.result,s=p?.source;
    if(!p||!r||!s||!['starting_transcription','source_duration_validation'].includes(p.stage)||p.status!=='pending'||r.stage!==p.stage
        ||!['blocked','outcome_unknown'].includes(r.status)||state.rawProviderResponse!==null
        ||state.rawProviderWire||state.plannerDispatchedAt||state.plannerCompletedAt||p.attachment||p.attemptStatus
        ||!Number.isFinite(Date.parse(state.completedAt))||!Number.isFinite(Date.parse(state.createdAt))
        ||Date.parse(state.completedAt)<Date.parse(state.createdAt))return null;
    const typed=r.error?.code==='transcription_source_duration_unsupported'&&r.sourceDurationFailure?.predispatch===true;
    const legacy=p.stage==='starting_transcription'&&r.error?.code==='conversation_source_preparation_failed'&&r.blocker===legacyMessage;
    if(!typed&&!legacy)return null;
    const songId=requireUuid(action.songId,'songId'),actionId=requireUuid(action.id,'actionId');
    const preparationId=stableUuid(`conversation-source-preparation:v1:${songId}:${actionId}`);
    const requestId=stableUuid(`conversation-source-transcription:v1:${preparationId}:${hash(s)}`);
    if(p.preparationId!==preparationId||p.requestId!==requestId||!same(p.songId,songId)||!same(p.actionId,actionId)
        ||!same(p.baseRevisionId,action.baseRevisionId)||!same(p.sourceAssetId,action.input.sourceAssetId)
        ||!same(s.assetId,action.input.sourceAssetId)||s.sha256!==action.input.expectedSourceSha256
        ||(s.regionId??null)!==(action.input.sourceRegionId??null)||(p.stage==='starting_transcription'&&(!p.referenceId||!p.referenceContentHash)))return null;
    const start=Number(s.startSample),end=Number(s.endSample),rate=Number(s.sampleRateHz);
    if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(end)||end<=start||!Number.isSafeInteger(rate)||rate<1)return null;
    const duration=(end-start)/rate,oldMaximum=typed?r.sourceDurationFailure.maximumSeconds:30;
    if(!Number.isSafeInteger(oldMaximum)||duration<=oldMaximum||duration*24000<=2048)return null;
    if(typed){const f=r.sourceDurationFailure,selection=f.selection;
      if(f.stage!=='input_duration_validation'||f.sourceSha256!==s.sha256||f.selectedSeconds!==duration
          ||Number(selection?.startSample)!==start||Number(selection?.endSample)!==end||selection?.sampleRateHz!==rate)return null;}
    const runtime=await (dependencies.runtime??createConfiguredAudioTranscriptionRuntime)();
    const maximum=runtime.preparationLimits?.maxDurationSeconds;
    if(runtime.transport!=='azure-containerapps-job-blob-v1'||runtime.provider?.configured!==true
        ||!Number.isSafeInteger(maximum)||maximum<=oldMaximum||duration>maximum)return null;
    const attempts=dependencies.attempts??createAudioTranscriptionAttempts();
    const jobs=dependencies.jobs??createTranscriptionJobStore();
    const absent=await attempts.read({songId,requestId,observeExecution:false});
    if(absent.status!=='not_found')return null;
    const dispatch=['manifest','dispatch_armed','dispatch_ack','dispatch_rejected','start_suppressed','stop_armed','stop_ack','cancel_requested'];
    const evidence=['worker_started','raw_response','terminal'];
    for(const [namespace,names] of [['transcription-dispatch',dispatch],['transcription-job-evidence',evidence]])
      for(const name of names)if(await jobs.read(`${namespace}/${songId}/${requestId}/${name}.json`,{maxBytes:1024*1024}))return null;
    const admissionBytes=await jobs.read('transcription-dispatch/admission.json',{maxBytes:1024*1024});
    if(admissionBytes){const admission=JSON.parse(admissionBytes.toString('utf8'));
      if(admission.schemaVersion!==1||admission.transport!=='azure-containerapps-job-blob-v1'||!Object.hasOwn(admission,'owner'))return null;
      if(admission.owner&&(same(admission.owner.identity?.requestId,requestId)||!admission.owner.identity?.requestId))return null;}
    // Re-read after transport evidence checks. Existing start() remains the sole
    // immutable per-request claim if another legitimate caller races this read.
    if((await attempts.read({songId,requestId,observeExecution:false})).status!=='not_found')return null;
    return {version:1,classification:'verified_local_duration_rejection',requestId,sourceSha256:s.sha256,
      sourceSelectionSha256:hash(s),stateSha256:hash(state),oldMaximumSeconds:oldMaximum,maximumSeconds:maximum,
      selectedSeconds:duration,attemptAbsent:true,transportAbsent:true,admissionUnownedByRequest:true,legacy};
  } catch { return null; }
}
