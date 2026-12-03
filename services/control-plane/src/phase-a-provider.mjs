import { readLunaResponseText, lunaResponseFailureObservation, assertLunaResponseValue, assertLunaTerminalArtifact, lunaTerminalArtifactReserveBytes } from './provider-response-budget.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import {acquirePhaseAProviderSlot} from './phase-a-provider-slot.mjs';
import {readPhaseAResponseStream} from './phase-a-response-stream.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { verifyManagedDeployment, phaseADeploymentMetadata } from './azure-deployment-verifier.mjs';
import { phaseAOutputBudget, buildPhaseARequest, phaseACompleteRequestBudget } from './phase-a-request-budget.mjs';
import { inspectLunaRequestCapacity, observeLunaRequestUsage } from './model-request-budget.mjs';
export { AUDIO_PLAN_OUTPUT_BUDGET_PROFILE, AUDIO_PLAN_PLANNING_PROFILE, AUDIO_PLAN_AUTHORING_PROFILE, PHASE_A_REQUEST_BUDGET_POLICY, phaseAAudioPlanRequestBudget, inspectAudioPlanRequestBudgetRecovery } from './phase-a-request-budget.mjs';
import { azureCredential } from './azure-credential.mjs';
import { phaseAHttpFetch, createPhaseAHttpDispatcher } from './phase-a-http.mjs';
import { config } from './config.mjs';
import { assertProductionWireDeployment, preflightProductionWireSchema } from './production-provider-wire.mjs';
import { HttpError, newId, sha256Hex, stableJson } from './domain.mjs';
import { isCompleteComposerOutputLimit } from './phase-a-terminal-outcome.mjs';

export { resolveDeploymentModel as verifyPhaseALunaDeployment };
let verifiedDeployment=null;
const accessTokenSafetyWindowMs=15_000;
const transportErrorNames=new Set(['Error','TypeError','AbortError','TimeoutError','SocketError','FetchError','ConnectTimeoutError','HeadersTimeoutError','BodyTimeoutError','RequestAbortedError','DOMException','InvalidArgumentError']);
const transportErrorCodes=new Set(['ABORT_ERR','ECONNABORTED','ECONNREFUSED','ECONNRESET','EHOSTUNREACH','EPIPE','ETIMEDOUT','ENETUNREACH','ENOTFOUND','EAI_AGAIN','UND_ERR_ABORTED','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','UND_ERR_INVALID_ARG']);
function safeTransportErrorEvidence(error){
  const evidence={};
  if(transportErrorNames.has(error?.name))evidence.name=error.name;
  if(transportErrorCodes.has(error?.code))evidence.code=error.code;
  if(transportErrorNames.has(error?.cause?.name))evidence.causeName=error.cause.name;
  if(transportErrorCodes.has(error?.cause?.code))evidence.causeCode=error.cause.code;
  return Object.keys(evidence).length?evidence:null;
}
const usableAccessToken=token=>typeof token?.token==='string'&&token.token.length>0&&
  (!Number.isFinite(Number(token.expiresOnTimestamp))||Number(token.expiresOnTimestamp)>Date.now()+accessTokenSafetyWindowMs);
async function resolveDeploymentModel(){
  assertComposerDispatchEnabled();
  if(verifiedDeployment&&Date.now()-verifiedDeployment.checkedAt<300000)return verifiedDeployment;
  if (config.production) {
    verifiedDeployment = await verifyManagedDeployment({
      resourceId: process.env.CONTROL_COPRODUCER_DEPLOYMENT_RESOURCE_ID,
      deployment: config.coproducerDeployment,
      endpoint: config.coproducerEndpoint,
      credential: azureCredential()
    });
    return verifiedDeployment;
  }
  const {stdout}=await promisify(execFile)('az',['cognitiveservices','account','deployment','show','--resource-group','<resource-group>','--name','<ai-resource>','--deployment-name','serviceroad-coproducer-luna','--query','{model:properties.model,rateLimits:properties.rateLimits,sku:sku}','-o','json'],{timeout:30000,maxBuffer:16384});
  const metadata=phaseADeploymentMetadata(JSON.parse(stdout));
  if(metadata.model!=='gpt-6-luna')throw new HttpError(502,'composer_model_mismatch','The composer deployment no longer identifies GPT-6 Luna.');
  verifiedDeployment={...metadata,checkedAt:Date.now()};return verifiedDeployment;
}

/** One request, no automatic retry. The caller saves evidence before deciding on a repair. */
export async function invokePhaseALuna({ instructions, input, schema = null, content = null, beforeDispatch = null, stream = true, wireProfile = null, signal = null, outputBudgetProfile = null }, {
  endpoint = config.coproducerEndpoint, deployment = config.coproducerDeployment,
  credential = azureCredential(), fetchImpl = phaseAHttpFetch, verifyDeployment = resolveDeploymentModel, acquireSlot = acquirePhaseAProviderSlot, timeoutMs = 1200000
} = {}) {
  assertComposerDispatchEnabled();
  if (endpoint !== 'https://<ai-resource>.services.ai.azure.com/openai/v1' || deployment !== 'serviceroad-coproducer-luna') throw new HttpError(503,'composer_not_configured','Use the confirmed GPT-6 Luna deployment for composition.');
  if(typeof stream!=='boolean')throw new HttpError(400,'composer_stream_mode_invalid','The composer response mode must be explicit.');
  const maxOutputTokens=phaseAOutputBudget(outputBudgetProfile);
  const schemaPreflight = wireProfile ? preflightProductionWireSchema(schema, wireProfile) : null;
  const executionSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const correlationId = newId();
  const request = buildPhaseARequest({instructions,input,schema,content,stream,maxOutputTokens,reasoningEffort:'max'},deployment);
  const evidence = {correlationId,requestSha256:sha256Hex(stableJson(request)),requestedModel:'gpt-6-luna',deployment,reasoningEffort:request.reasoning.effort,responseStream:stream,responseFormat:request.text.format,maxOutputTokens:request.max_output_tokens,startedAt:new Date().toISOString(),input,instructions};
  const requestBody=JSON.stringify(request);
  const terminalArtifactMaximumBytes=lunaTerminalArtifactReserveBytes({instructions,input,schema,content});
  evidence.retentionPolicy={version:'luna-terminal-retention-v1',maximumArtifactBytes:terminalArtifactMaximumBytes};
  const retainedFailure=(status,code,message)=>{
    assertLunaTerminalArtifact({code,message,evidence},{maximumBytes:terminalArtifactMaximumBytes});
    return new HttpError(status,code,message,{evidence});
  };
  evidence.requestBudget=phaseACompleteRequestBudget(request,{outputBudgetProfile});
  // Separate evidence preserves exact historical requestBudget recovery proofs.
  evidence.requestCapacity=inspectLunaRequestCapacity(request,{requestBodyText:requestBody,promptProfile:outputBudgetProfile});
  if(evidence.requestCapacity.failureReason==='request_envelope_resource_limit_exceeded'){
    evidence.status='not_dispatched';evidence.outcome='not_dispatched';evidence.completedAt=new Date().toISOString();
    throw retainedFailure(413,'composer_request_envelope_exceeded','The complete provider request exceeds its independent resource policy. The 900,000-token input target is not a byte conversion; the exact request was not sent or shortened.');
  }
  if(outputBudgetProfile!==null){
    evidence.outputBudgetProfile=outputBudgetProfile;
    if(content!==null){
      evidence.status='not_dispatched';evidence.outcome='not_dispatched';evidence.completedAt=new Date().toISOString();
      throw retainedFailure(400,'composer_request_budget_invalid','The audio Plan budget profile accepts its complete text-only planning contract.');
    }
  }
  if(!evidence.requestBudget.eligible){
    evidence.status='not_dispatched';evidence.outcome='not_dispatched';evidence.completedAt=new Date().toISOString();
    throw retainedFailure(413,'composer_request_capacity_invalid','The complete request does not match the verified model output allowance. Its exact context and requested output are retained; nothing was trimmed or sent.');
  }
  if(schemaPreflight)Object.assign(evidence,{wireProfile,schemaPreflight});
  let releaseSlot;
  try{releaseSlot=await acquireSlot({signal:executionSignal});}
  catch(error){
    evidence.status='not_dispatched';evidence.outcome='not_dispatched';evidence.completedAt=new Date().toISOString();
    throw retainedFailure(503,'composer_admission_interrupted','The composer did not send this request while waiting for an available slot. Saved music is retained; continue deliberately when a slot is available.');
  }
  let dispatcher = null;
  let admissionFeedback=null,responseBodyRead=false;
  try {
    dispatcher = createPhaseAHttpDispatcher(timeoutMs);
    assertComposerDispatchEnabled();
    let token=await credential.getToken('https://ai.azure.com/.default');
    if(!usableAccessToken(token))token=await credential.getToken('https://ai.azure.com/.default');
    const finalDispatchCheck=async()=>{
      assertComposerDispatchEnabled();
      // Verify the deployment after admission waiting, before any inference request.
      // The verifier owns its bounded cache; a canonical response name cannot replace this check.
      const verified=await verifyDeployment();
      if(verified?.model!=='gpt-6-luna')throw new HttpError(502,'composer_model_mismatch','The deployment resolved to a different model.');
      if(wireProfile)assertProductionWireDeployment(wireProfile,{endpoint,deployment,model:verified.model,version:verified.version});
      evidence.resolvedModelVersion=verified.version;evidence.deploymentSku=structuredClone(verified.sku??null);evidence.deploymentVerifiedAt=new Date(verified.checkedAt).toISOString();
      // All composer paths use the same complete-request policy, including
      // non-Plan and image calls. Recompute against the actual deployment after
      // waiting; byte measurements never stand in for input tokens or TPM.
      evidence.requestBudget=phaseACompleteRequestBudget(request,{outputBudgetProfile,deploymentVerification:verified});
      evidence.requestCapacity=inspectLunaRequestCapacity(request,{requestBodyText:requestBody,promptProfile:outputBudgetProfile,deploymentVerification:verified});
      if(!evidence.requestBudget.eligible){
        evidence.status='not_dispatched';evidence.outcome='not_dispatched';evidence.completedAt=new Date().toISOString();
        throw retainedFailure(503,'composer_model_capacity_unverified','The deployed model version does not have a verified capacity policy for this complete request. The exact request is retained and was not sent.');
      }
      if(!usableAccessToken(token))token=await credential.getToken('https://ai.azure.com/.default');
      if(!usableAccessToken(token))throw new HttpError(503,'composer_credential_expired','The Azure credential expired before provider dispatch.');
      // Recheck cancellation/ownership after asynchronous verification and token refresh.
      if(beforeDispatch)await beforeDispatch({requestSha256:evidence.requestSha256,request,endpoint,deployment,deploymentVerification:verified});
      executionSignal.throwIfAborted();
    };
    if(releaseSlot.markDispatched?.supportsFinalCheck){
      await releaseSlot.markDispatched({beforeDispatch:finalDispatchCheck});
    }else{
      if(releaseSlot.markDispatched)await releaseSlot.markDispatched();
      await finalDispatchCheck();
    }
    if(!usableAccessToken(token))throw new HttpError(503,'composer_credential_expired','The Azure credential expired before provider dispatch.');
    assertComposerDispatchEnabled();
    evidence.dispatchedAt=new Date().toISOString();
    const response=await fetchImpl(`${endpoint}/responses`,{method:'POST',headers:{authorization:`Bearer ${token.token}`,'content-type':'application/json','x-ms-client-request-id':correlationId},body:requestBody,signal:executionSignal,dispatcher});
    evidence.httpStatus=response.status; evidence.retryAfter=response.headers.get('retry-after'); evidence.providerRequestId=response.headers.get('apim-request-id');
    evidence.rateLimitHeaders=Object.fromEntries(['x-ratelimit-limit-tokens','x-ratelimit-remaining-tokens','x-ratelimit-reset-tokens','x-ratelimit-limit-requests','x-ratelimit-remaining-requests','x-ratelimit-reset-requests','retry-after-ms'].map(name=>[name,response.headers.get(name)]));
    admissionFeedback={receivedAt:Date.now(),status:response.status,retryAfter:evidence.retryAfter,rateLimitHeaders:evidence.rateLimitHeaders};
    if(releaseSlot.observeResponse){
      try{await releaseSlot.observeResponse(admissionFeedback);}
      catch(error){evidence.admissionFeedbackError=error?.code||error?.name||'feedback_write_failed';}
    }
    let result;
    if(stream&&response.ok)result=assertLunaResponseValue(await readPhaseAResponseStream(response,{evidence}));
    else {
      const rawText=await readLunaResponseText(response);
      try{result=assertLunaResponseValue(JSON.parse(rawText));}
      catch(error){
        const failure=error instanceof HttpError?error:new HttpError(502,'composer_invalid_response_json','The provider returned an unreadable JSON response. Its bounded original evidence is retained.');
        failure.privateProviderResponseRead=lunaResponseFailureObservation(rawText);throw failure;
      }
    }
    responseBodyRead=true;
    evidence.terminalResponseComplete=true;
    evidence.completedAt=new Date().toISOString(); evidence.responseId=result.id || null; evidence.model=result.model || null; evidence.status=result.status || null; evidence.usage=result.usage || null; evidence.incompleteDetails=result.incomplete_details || null; evidence.providerError=result.error || null;
    // Retain actual output, including malformed JSON, for deliberate recovery.
    evidence.output=result.output || null;
    evidence.inputTokenObservation=observeLunaRequestUsage(evidence.requestCapacity,result.usage);
    if (!response.ok) throw new HttpError(502,'composer_provider_rejected','The composer request failed.',{evidence});
    if (result.model !== deployment && !/^gpt-6-luna(?:-|$)/.test(String(result.model))) throw new HttpError(502,'composer_model_mismatch','The provider returned a different model.',{evidence});
    // Recovery treats resolvedModel as accepted response evidence, not just a verified target.
    evidence.resolvedModel=result.model===deployment?'gpt-6-luna':result.model;
    if (isCompleteComposerOutputLimit(evidence)) {
      // The provider stopped at its output ceiling. Retain its actual incomplete
      // status and partial output, but do not make a completed terminal look like
      // an ambiguous transport failure or authorize replay of this request.
      if (!stream && evidence.outcome == null) evidence.outcome='incomplete';
      evidence.terminalFailureCode='composer_output_limit';
    }
    if (result.status !== 'completed') throw new HttpError(502,'composer_incomplete','The composer did not finish this unit.',{evidence});
    const raw=(result.output || []).flatMap(item=>item.content || []).filter(c=>c.type==='output_text').map(c=>c.text).join('');
    let value; try { value=JSON.parse(raw); } catch { throw new HttpError(502,'composer_invalid_json','The composer returned unreadable musical data.',{evidence}); }
    assertLunaResponseValue(value);
    return assertLunaTerminalArtifact({value,evidence},{maximumBytes:terminalArtifactMaximumBytes});
  } catch(error) {
    if(error?.privateProviderResponseRead){evidence.responseRead=error.privateProviderResponseRead;evidence.outcome='unknown';}
    if(!evidence.completedAt)evidence.completedAt=new Date().toISOString();
    if(evidence.dispatchedAt&&!responseBodyRead&&!(error instanceof HttpError)){
      const transportError=safeTransportErrorEvidence(error);if(transportError)evidence.transportError=transportError;
      evidence.completedAt=new Date().toISOString();evidence.outcome='unknown';
      throw retainedFailure(502,'composer_transport_failed',evidence.httpStatus===undefined?'The composer connection ended before a response was received.':'The composer response could not be read completely.');
    }
    if (!error.details?.evidence) { evidence.completedAt=new Date().toISOString(); evidence.outcome=evidence.dispatchedAt?'unknown':'not_dispatched';if(!evidence.dispatchedAt)evidence.status='not_dispatched'; error.details={...(error.details || {}),evidence}; }
    assertLunaTerminalArtifact({code:error.code??'composer_failed',message:String(error.message??''),evidence:error.details?.evidence??evidence},{maximumBytes:terminalArtifactMaximumBytes});
    throw error;
  } finally {
    try{if(dispatcher)await dispatcher.close();}catch(error){evidence.dispatcherCloseError=safeTransportErrorEvidence(error)??{name:'Error'};}
    try{await releaseSlot(admissionFeedback);}catch(error){evidence.admissionReleaseError=safeTransportErrorEvidence(error)??{name:'Error'};}
  }
}
