import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createCompositionEvidenceStore} from './composition-evidence-store.mjs';
import {audioTranscriptionAttemptIdentity} from './audio-transcription-identity.mjs';
export {audioTranscriptionAttemptIdentity} from './audio-transcription-identity.mjs';
import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';

const root=fileURLToPath(new URL('../work/transcription-provider-evidence/',import.meta.url));
const hash=value=>sha256Hex(stableJson(value));
const invalid=message=>new HttpError(400,'invalid_transcription_request',message);
const integrity=()=>new Error('Saved transcription evidence failed its integrity check.');
const conflict=()=>new HttpError(409,'transcription_request_conflict','This transcription request ID is already bound to different input.');
function jsonCopy(value,label,maxBytes=1024*1024){
  const seen=new Set();
  function check(v,depth){
    if(depth>64)throw invalid(`${label} exceeds its nesting limit.`);
    if(v===null||typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))return;
    if(typeof v!=='object'||seen.has(v)||(!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype))throw invalid(`${label} must contain only JSON data.`);
    seen.add(v);for(const item of Object.values(v))check(item,depth+1);seen.delete(v);
  }
  check(value,0);const text=stableJson(value);
  if(Buffer.byteLength(text,'utf8')>maxBytes)throw invalid(`${label} exceeds its storage limit.`);
  return JSON.parse(text);
}
/** Immutable Blob receipts in production; atomic local receipts in development.
 * No SQL hydration, polling, automatic retry, or provider dispatch from read(). */
export function createAudioTranscriptionAttempts({provider,jobTransport,evidenceStore,rootDirectory=root,...backendOptions}={}){
  const store=evidenceStore??createCompositionEvidenceStore({...backendOptions,rootDirectory,namespace:'transcription-provider-evidence',historicalReader:null});
  const scope=({songId,requestId})=>({runId:requireUuid(songId,'songId'),attemptId:requireUuid(requestId,'requestId')});
  function checked(payload,request,expected){
    if(!payload||payload.schemaVersion!==1)throw integrity();
    let identity;try{identity=audioTranscriptionAttemptIdentity(payload.identity);}catch{throw integrity();}
    if(identity.songId!==request.runId||identity.requestId!==request.attemptId||payload.inputSha256!==hash(identity)||typeof payload.claimNonce!=='string')throw integrity();
    try{requireUuid(payload.claimNonce,'claimNonce');}catch{throw integrity();}
    if(expected&&hash(expected)!==payload.inputSha256)throw conflict();
    return payload;
  }
  const isJob=identity=>identity.options?.transport==='azure-containerapps-job-blob-v1';
  const transportArgs=payload=>({identity:payload.identity,inputSha256:payload.inputSha256,claimNonce:payload.claimNonce});
  const observation=value=>{
    if(!value||!['queued','running','response_available','cancelled','failed','outcome_unknown'].includes(value.status))throw integrity();
    const execution=value.execution?jsonCopy(value.execution,'Execution status',16384):{
      ...(value.executionName?{name:value.executionName}:{}),status:value.executionStatus??'Unknown',
      cancelRequested:value.cancelRequested===true,terminalVerified:value.terminalVerified===true,
      ...(typeof value.stopArmed==='boolean'?{stopArmed:value.stopArmed}:{})
    };
    const diagnostics={};
    for(const key of ['reason','executionName','executionId','manifestSha256','acknowledgedAt','startupObservationDeadline','observationDeadline'])
      if(typeof value[key]==='string')diagnostics[key]=value[key];
    for(const key of ['dispatchAcknowledged','startupObservationWindowActive','startupObservationWindowExpired','observationPending','observationWindowActive','observationWindowExpired','slotReleased','slotReconciled','slotReconciliationPending'])
      if(typeof value[key]==='boolean')diagnostics[key]=value[key];
    return {status:value.status,execution,...jsonCopy(diagnostics,'Execution observation diagnostics',8192),...(typeof value.inferenceStarted==='boolean'?{inferenceStarted:value.inferenceStarted}:{}),
      ...(value.failure?{failure:jsonCopy(value.failure,'Execution failure',16384)}:{})};
  };
  const observed=async payload=>observation(await jobTransport.observe(transportArgs(payload)));
  const reconcileJob=async payload=>{
    const state=observation(await jobTransport.reconcile(transportArgs(payload)));
    if(state.slotReleased===true&&(state.execution?.terminalVerified===true||(state.inferenceStarted===false&&['cancelled','failed'].includes(state.status)))){
      const request=scope(payload.identity);
      const old=(await store.readEvent({...request,eventType:'failed'}))?.payload;
      if(old)checked(old,request,payload.identity);
      else await store.append({...request,eventType:'failed',payload:{...payload,lifecycle:{...state,terminalReconciled:true}}});
    }
    return state;
  };
  const read=async({songId,requestId,identity:expectedInput,observeExecution=true})=>{
    const request=scope({songId,requestId});
    const expected=expectedInput?audioTranscriptionAttemptIdentity(expectedInput):null;
    if(expected&&(expected.songId!==request.runId||expected.requestId!==request.attemptId))throw conflict();
    let started=(await store.readEvent({...request,eventType:'started'}))?.payload;
    const completed=(await store.readEvent({...request,eventType:'completed'}))?.payload;
    const raw=(await store.readEvent({...request,eventType:'raw_response'}))?.payload;
    const unknown=(await store.readEvent({...request,eventType:'outcome_unknown'}))?.payload;
    const rejected=(await store.readEvent({...request,eventType:'validation_failed'}))?.payload;
    const terminal=(await store.readEvent({...request,eventType:'failed'}))?.payload;
    // A start may have appeared between reads in a concurrent request.
    if(!started&&(completed||unknown||raw||rejected||terminal))started=(await store.readEvent({...request,eventType:'started'}))?.payload;
    if(!started){if(completed||unknown||raw||rejected||terminal)throw integrity();return {status:'not_found',songId:request.runId,requestId:request.attemptId};}
    checked(started,request,expected);
    for(const payload of [completed,unknown,raw,rejected,terminal])if(payload){checked(payload,request,expected);if(payload.inputSha256!==started.inputSha256||payload.claimNonce!==started.claimNonce)throw integrity();}
    const rawFields=raw?{rawResponse:raw.rawResponse,hasRawResponse:true}:{hasRawResponse:false};
    if(raw&&!Object.hasOwn(raw,'rawResponse'))throw integrity();
    const lifecycle=terminal?.lifecycle;
    if(terminal&&(!isJob(started.identity)||!lifecycle||lifecycle.terminalReconciled!==true||!(lifecycle.execution?.terminalVerified===true||(lifecycle.inferenceStarted===false&&['cancelled','failed'].includes(lifecycle.status)))))throw integrity();
    // Historical terminalReconciled did not carry a slot-release proof. Keep
    // its terminal execution evidence, but never promote that old flag into
    // permission to attach or start another execution.
    let state=lifecycle?{...lifecycle,slotReleased:lifecycle.slotReleased===true,slotReconciled:lifecycle.slotReleased===true,
      terminalReconciled:lifecycle.slotReleased===true,slotReconciliationPending:lifecycle.slotReleased!==true}:null;
    if(isJob(started.identity)&&jobTransport&&observeExecution&&state?.slotReleased!==true){
      try{
        const current=await observed(started);
        state=lifecycle?{...current,...state,slotReleased:current.slotReleased===true,slotReconciled:current.slotReleased===true,
          terminalReconciled:current.slotReleased===true,slotReconciliationPending:current.slotReleased!==true,observationPending:false}:current;
      }catch{
        state??={status:'outcome_unknown',execution:{status:'unverified',terminalVerified:false},failure:{code:'transcription_job_status_unavailable',message:'Execution status could not be verified with this server configuration. Saved evidence remains available; this does not permit another inference.'}};
      }
    }
    if(completed){
      if(!Object.hasOwn(completed,'result'))throw integrity();
      return {status:'completed',identity:started.identity,result:completed.result,...rawFields,...(state?.execution?{execution:state.execution}:{}),
        ...(isJob(started.identity)?{slotReleased:state?.slotReleased===true,slotReconciled:state?.slotReleased===true,
          terminalReconciled:state?.slotReleased===true,slotReconciliationPending:state?.slotReleased!==true}:{}),recovered:true};
    }
    if(state)return {...state,...(rejected?{...(state.execution?.terminalVerified===true||lifecycle?{status:'failed'}:{}),failure:rejected.failure}:{}),identity:started.identity,...rawFields,recovered:true};
    return {status:'outcome_unknown',identity:started.identity,...rawFields,recovered:true,failure:unknown?.failure??{code:'transcription_outcome_unknown',phase:'interrupted',message:'The request was started, but no completed response is retained. It will not be dispatched again.'}};
  };
  const start=async({identity:input,preparedInput,dispatchEnabled=false})=>{
    const identity=audioTranscriptionAttemptIdentity(input),request=scope(identity);
    const previous=await read({...identity,identity});
    if(previous.status!=='not_found')return previous;
    if(dispatchEnabled!==true)throw new HttpError(503,'provider_dispatch_disabled','Transcription dispatch is disabled. Saved attempt status remains readable.');
    if(isJob(identity)?!jobTransport:typeof provider!=='function')throw new HttpError(503,'transcription_provider_unavailable','No transcription provider is configured.');
    if(!preparedInput||typeof preparedInput!=='object')throw invalid('Server-prepared transcription input is required.');
    const payload={schemaVersion:1,identity,inputSha256:hash(identity),claimNonce:randomUUID()};
    if(isJob(identity)){
      if(typeof jobTransport.validate!=='function')throw new HttpError(503,'transcription_provider_unavailable','The job transport has no bounded pre-dispatch validator.');
      await jobTransport.validate({...transportArgs(payload),preparedInput});
    }
    try{await store.append({...request,eventType:'started',payload});}
    catch(error){
      // Identical requests carry distinct nonces. Only the successful atomic
      // creator may invoke the provider, including across different processes.
      const saved=await read({...identity,identity});
      if(saved.status!=='not_found')return saved;
      throw error;
    }
    let phase='provider',rawResponseRetained=false;
    try{
      if(isJob(identity)){
        const dispatched=await jobTransport.dispatch({...transportArgs(payload),preparedInput});
        const state=dispatched.inferenceStarted===false&&['failed','cancelled'].includes(dispatched.status)
          ? await reconcileJob(payload) : observation(dispatched);
        // dispatch's durable exact-execution ACK is the immediate result. An
        // eager ARM reread can transiently report Unknown during propagation;
        // later read() observations use the transport's bounded ACK window.
        return {...state,identity,hasRawResponse:false,recovered:false};
      }
      // Deliberately pass only the server-trusted preparation, never client URL
      // or request fields. The API owns source validation and preparation.
      const output=await provider(preparedInput,{onRawResponse:async rawResponse=>{
        phase='retention';
        const raw=jsonCopy(rawResponse,'Raw provider response',60*1024*1024);
        await store.append({...request,eventType:'raw_response',payload:{...payload,rawResponse:raw}});
        rawResponseRetained=true;phase='provider';
      }});
      phase='retention';
      const result=jsonCopy(output,'Provider response',60*1024*1024);
      await store.append({...request,eventType:'completed',payload:{...payload,result}});
      return {status:'completed',identity,result,hasRawResponse:rawResponseRetained,recovered:false};
    }catch{
      const failure={code:'transcription_outcome_unknown',phase,message:'The provider may have processed this request. No automatic replay is permitted; inspect saved evidence before starting a new request.'};
      let failureRetained=true;
      try{await store.append({...request,eventType:'outcome_unknown',payload:{...payload,failure}});}catch{failureRetained=false;}
      // A response write may have succeeded despite a lost acknowledgement.
      try{const saved=await read({...identity,identity});
        if(['completed','queued','running','response_available','cancelled','failed'].includes(saved.status))return {...saved,recovered:false};
        if(saved.status==='outcome_unknown')return {...saved,failure,failureRetained,recovered:false};
      }catch{/* Preserve ambiguity during storage outages. */}
      return {status:'outcome_unknown',identity,failure,failureRetained,recovered:false};
    }
  };
  const recoverResponse=async({songId,requestId,parse})=>{
    let saved=await read({songId,requestId});
    const request=scope({songId,requestId});
    if(saved.status==='not_found')throw new HttpError(409,'transcription_response_missing','No retained provider response can be recovered. This read does not authorize another inference.');
    const payload=checked((await store.readEvent({...request,eventType:'started'}))?.payload,request,saved.identity);
    const job=isJob(saved.identity)&&jobTransport;
    if(saved.status==='completed'){
      if(job)await reconcileJob(payload);
      return job?read({songId,requestId}):saved;
    }
    const rejected=(await store.readEvent({...request,eventType:'validation_failed'}))?.payload;
    if(rejected){
      checked(rejected,request,saved.identity);
      if(!isJob(saved.identity)||!saved.hasRawResponse||rejected.claimNonce!==payload.claimNonce||rejected.inputSha256!==payload.inputSha256)throw integrity();
      // A prior definite parse rejection is not a reason to parse the same raw
      // bytes again. Reconcile only this execution's verified terminal state;
      // an outage/nonterminal read still holds admission and retains failure.
      if(job)await reconcileJob(payload);
      return read({songId,requestId});
    }
    if(job&&!saved.hasRawResponse){
      const rawResponse=await jobTransport.retainedResponse(transportArgs(payload));
      if(rawResponse){
        const raw=jsonCopy(rawResponse,'Raw provider response',60*1024*1024);
        await store.append({...request,eventType:'raw_response',payload:{...payload,rawResponse:raw}});
        saved=await read({songId,requestId});
      }else{
        await reconcileJob(payload);
        if(['cancelled','failed'].includes(saved.status)||saved.execution?.terminalVerified===true)return read({songId,requestId});
      }
    }
    if(!saved.hasRawResponse)throw new HttpError(409,'transcription_response_missing','No retained provider response can be recovered. This read does not authorize another inference.');
    if(typeof parse!=='function')throw invalid('A server-owned recovery parser is required.');
    let result,parsed=false;
    try{
      result=await parse(saved.rawResponse,saved.identity);parsed=true;
      result=jsonCopy(result,'Recovered provider response',60*1024*1024);
    }
    catch(error){
      // Only parser-owned data-validation errors establish that these exact bytes are invalid.
      // Operational/programmer failures retain raw evidence for processing-only recovery.
      if(job&&!parsed&&['TRANSCRIPTION_PROVIDER_INVALID','TRANSCRIPTION_PROVIDER_HTTP','TRANSCRIPTION_AUTHOR_RESPONSE_INVALID'].includes(error?.code)){
        const failure={code:'transcription_response_invalid',phase:'response_validation',message:'The saved response could not be validated. Original bytes remain retained; no inference was repeated.'};
        await store.append({...request,eventType:'validation_failed',payload:{...payload,failure}});
      }
      // Admission tracks execution, independently of processing success. Preserve
      // the primary error if terminal verification or receipt retention is unavailable.
      if(job){try{await reconcileJob(payload);}catch{/* Retain evidence for explicit recovery. */}}
      throw error;
    }
    await store.append({...request,eventType:'completed',payload:{...payload,result}});
    // Completion is retained before admission release; failure here never reruns inference.
    if(job)await reconcileJob(payload);
    return read({songId,requestId});
  };
  const cancel=async({songId,requestId})=>{
    const saved=await read({songId,requestId});
    if(saved.status==='not_found')throw new HttpError(404,'not_found','This transcription attempt was not found.');
    if(saved.status==='completed')return saved;
    if(!isJob(saved.identity)||!jobTransport)throw new HttpError(409,'transcription_cancel_unavailable','This transport does not provide verified execution cancellation. The saved attempt remains available.');
    const request=scope({songId,requestId});
    const payload=checked((await store.readEvent({...request,eventType:'started'}))?.payload,request,saved.identity);
    await jobTransport.cancel(transportArgs(payload));
    const result=await read({songId,requestId});
    if(['cancelled','failed'].includes(result.status))await reconcileJob(payload);
    return read({songId,requestId});
  };
  const list=async({songId,limit=25,cursor})=>{
    const runId=requireUuid(songId,'songId');
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw invalid('limit must be between 1 and 100.');
    const page=await store.listStarts({runId,limit,cursor});
    const attempts=[];
    for(const requestId of page.attemptIds){
      const saved=await read({songId:runId,requestId,observeExecution:false});
      if(saved.status==='not_found')continue;
      const {result,rawResponse,recovered,...summary}=saved;
      attempts.push(summary);
    }
    return {attempts,cursor:page.cursor};
  };
  return Object.freeze({start,read,list,recoverResponse,cancel});
}
