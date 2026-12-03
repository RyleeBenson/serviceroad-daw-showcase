import {HttpError,sha256Hex,stableJson} from './domain.mjs';

export const AUDIO_PLAN_OUTPUT_BUDGET_PROFILE='audio-plan-v1';
export const AUDIO_PLAN_PLANNING_PROFILE='audio-plan-planning-v2';
export const AUDIO_PLAN_AUTHORING_PROFILE='audio-plan-authoring-v2';
export const AUDIO_PLAN_UNIT_PROFILE='audio-plan-unit-v3';
export const AUDIO_PLAN_SOURCE_INTENT_PROFILE='audio-plan-source-intent-v2';
export const AUDIO_PLAN_SOURCE_INTENT_LEGACY_PROFILE='audio-plan-source-intent-v1';
export const PHASE_A_REQUEST_BUDGET_POLICY='audio-plan-request-budget-v2';
const legacyPolicy='audio-plan-request-budget-v1';
const approvedDeployment='serviceroad-coproducer-luna';
const supportedModelVersion='2026-09-22';
const hash=value=>sha256Hex(stableJson(value));
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const modelDocumentation='https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning';
const quotaDocumentation='https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/quota';

export function phaseAOutputBudget(profile){
  // Output includes reasoning. Keep v1 exact for retained wires and accounting;
  // fresh intent uses the verified model ceiling, not a promised token usage.
  if(profile===AUDIO_PLAN_SOURCE_INTENT_LEGACY_PROFILE)return 16384;
  if(profile===AUDIO_PLAN_SOURCE_INTENT_PROFILE)return 128000;
  if(profile!==null&&![AUDIO_PLAN_OUTPUT_BUDGET_PROFILE,AUDIO_PLAN_PLANNING_PROFILE,AUDIO_PLAN_AUTHORING_PROFILE,AUDIO_PLAN_UNIT_PROFILE].includes(profile))throw new HttpError(400,'composer_output_budget_profile_invalid','Use the server-owned output budget profile for this task.');
  return [AUDIO_PLAN_PLANNING_PROFILE,AUDIO_PLAN_AUTHORING_PROFILE].includes(profile)?64000:profile===AUDIO_PLAN_OUTPUT_BUDGET_PROFILE?32768:128000;
}

// Keep construction identical to retained v1 wires. In particular, budget-policy
// revisions are not provider input, and do not alter instructions, schema, source
// context, output allowance or reasoning effort. Responses defaults truncation to
// disabled; never opt into automatic context deletion.
export function buildPhaseARequest({instructions,input,schema,content,stream,maxOutputTokens,reasoningEffort='max'},deployment){
  return {model:deployment,instructions:`${instructions}\nReturn one JSON object only.`,input:[{type:'message',role:'user',content:content?[{type:'input_text',text:'Return JSON for this musical task.'},...content]:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(input)}`}]}],reasoning:{effort:reasoningEffort},max_output_tokens:maxOutputTokens,store:false,stream,text:{format:schema?{type:'json_schema',name:'phase_a_music',schema,strict:true}:{type:'json_object'}}};
}

// ARM rate limits are observations, not model context limits or exact input-token
// counts. Azure may lower effective limits dynamically; response headers and the
// existing shared admission/cooldown gate remain authoritative for throttling.
export function phaseADeploymentRateLimits(value){
  if(!Array.isArray(value))return [];
  return value.filter(item=>['request','token'].includes(item?.key)&&Number.isFinite(item.count)&&item.count>0&&Number.isFinite(item.renewalPeriod)&&item.renewalPeriod>0)
    .map(item=>({key:item.key,count:item.count,renewalPeriodSeconds:item.renewalPeriod}));
}

/** App-wide complete wire inspection. eligible means that this local policy does
 * not prevent dispatch. It never promises context fit, available TPM or success.
 * No tokenizer for this exact deployed model is installed, and this configured
 * Azure transport has no verified input-token-count preflight. Do not invent
 * a byte/token conversion or discard required context to manufacture eligibility.
 * Azure enforces the real input/shared-context limits on the unchanged request. */
export function phaseACompleteRequestBudget(request,{outputBudgetProfile=null,deploymentVerification=null}={}){
  const modelVerified=deploymentVerification!==null;
  const modelVersion=modelVerified?(deploymentVerification.version??null):supportedModelVersion;
  const supported=modelVersion===supportedModelVersion&&(!modelVerified||deploymentVerification.model==='gpt-6-luna');
  const modelLimits=supported?{contextWindowTokens:1050000,maximumInputTokens:922000,maximumOutputTokens:128000}:null;
  const rateLimits=phaseADeploymentRateLimits(deploymentVerification?.rateLimits);
  const tokenRate=rateLimits.find(item=>item.key==='token'&&item.renewalPeriodSeconds===60)?.count??null;
  const maxOutputTokens=request.max_output_tokens;
  const eligible=request.model===approvedDeployment&&supported&&Number.isSafeInteger(maxOutputTokens)&&maxOutputTokens>0&&maxOutputTokens<=modelLimits.maximumOutputTokens;
  return {version:PHASE_A_REQUEST_BUDGET_POLICY,outputBudgetProfile,eligible,
    admissionMeaning:'local_policy_only_provider_capacity_not_guaranteed',
    requestEnvelopeBytes:Buffer.byteLength(JSON.stringify(request),'utf8'),requestEnvelopeMaxBytes:null,
    requestSha256:hash(request),maxOutputTokens,
    model:'gpt-6-luna',modelVersion,modelVerification:modelVerified?'verified_deployment':'required_before_dispatch',
    modelLimits,modelLimitsSource:modelDocumentation,
    inputTokens:null,inputTokenCountMethod:'not_available_before_provider_response',
    requestedTotalTokens:null,providerRateLimitTokenEstimate:null,
    bytesAreTokens:false,outputIncludesReasoningTokens:true,
    contextAdmission:'provider_enforced_without_truncation',modelContextFitGuaranteed:false,
    quota:{source:modelVerified?'deployment_arm_observation':'not_yet_observed',rateLimits,
      requestedOutputExceedsObservedMinuteTokenLimit:tokenRate===null?null:maxOutputTokens>tokenRate,
      admission:'provider_enforced_with_shared_slot_and_retry_after_cooldown',documentation:quotaDocumentation},
    providerQuotaGuaranteed:false,
    failureReason:eligible?null:request.model!==approvedDeployment?'deployment_mismatch':!supported?'model_capacity_unverified':'model_output_limit_exceeded'};
}

/** Pure text-only wire identity for diagnostics and exact retained recovery.
 * v1 exists only to authenticate historical evidence, never for new dispatch. */
export function phaseAAudioPlanRequestBudget({instructions,input,schema=null,stream=true,outputBudgetProfile=AUDIO_PLAN_OUTPUT_BUDGET_PROFILE},{deployment=approvedDeployment,policyVersion=PHASE_A_REQUEST_BUDGET_POLICY}={}){
  if(typeof instructions!=='string'||!input||typeof input!=='object'||Array.isArray(input)||schema!==null&&(typeof schema!=='object'||Array.isArray(schema))||typeof stream!=='boolean'||typeof deployment!=='string'||!deployment)throw new HttpError(400,'composer_request_budget_invalid','A complete text-only audio Plan contract is required for budget inspection.');
  if(![legacyPolicy,PHASE_A_REQUEST_BUDGET_POLICY].includes(policyVersion))throw new HttpError(400,'composer_request_budget_invalid','Use a recognized complete-request admission policy.');
  const maxOutputTokens=phaseAOutputBudget(outputBudgetProfile);
  const request=buildPhaseARequest({instructions,input,schema,content:null,stream,maxOutputTokens,reasoningEffort:'max'},deployment);
  if(policyVersion===legacyPolicy){
    const requestEnvelopeBytes=Buffer.byteLength(JSON.stringify(request),'utf8');
    // Historical field reproduced exactly; it was not a valid token count.
    return {version:legacyPolicy,outputBudgetProfile,eligible:outputBudgetProfile!==null&&requestEnvelopeBytes<=60000,
      requestEnvelopeBytes,requestEnvelopeMaxBytes:60000,maxOutputTokens,requestSha256:hash(request),
      estimatedByteTokenReservation:requestEnvelopeBytes+maxOutputTokens,estimateOnly:true,providerQuotaGuaranteed:false};
  }
  return phaseACompleteRequestBudget(request,{outputBudgetProfile});
}

/** Evidence-only permission candidate. The caller still owns explicit recovery,
 * source/revision/ownership validation, history, a fresh attempt and dispatch.
 * An HTTP rejection, transport loss or ambiguous attempt can never qualify. */
export function inspectAudioPlanRequestBudgetRecovery({request,failure}={}){
  try{
    const evidence=failure?.evidence;
    if(!request||failure?.code!=='composer_request_budget_exceeded'||!evidence
      ||evidence.status!=='not_dispatched'||evidence.outcome!=='not_dispatched'
      ||!timestamp(evidence.startedAt)||!timestamp(evidence.completedAt)||Date.parse(evidence.completedAt)<Date.parse(evidence.startedAt)
      ||typeof evidence.correlationId!=='string'||!evidence.correlationId
      ||evidence.deployment!==approvedDeployment||evidence.requestedModel!=='gpt-6-luna'
      ||evidence.reasoningEffort!=='max'||evidence.responseStream!==true||request.stream===false
      ||request.content!=null||request.outputBudgetProfile==null||evidence.outputBudgetProfile!==request.outputBudgetProfile
      ||evidence.instructions!==request.instructions||hash(evidence.input)!==hash(request.input)
      ||['dispatchedAt','httpStatus','responseId','providerRequestId','model','resolvedModel','resolvedModelVersion','deploymentVerifiedAt','usage','output','providerError','transportError','incompleteDetails','stream','streamEventCount','terminalSequenceNumber','rateLimitHeaders','retryAfter'].some(key=>evidence[key]!=null))return null;
    const priorBudget=phaseAAudioPlanRequestBudget(request,{deployment:evidence.deployment,policyVersion:legacyPolicy});
    const currentBudget=phaseAAudioPlanRequestBudget(request,{deployment:evidence.deployment});
    const expectedFormat=request.schema?{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}:{type:'json_object'};
    if(hash(evidence.responseFormat)!==hash(expectedFormat)||evidence.maxOutputTokens!==priorBudget.maxOutputTokens
      ||hash(evidence.requestBudget)!==hash(priorBudget)||priorBudget.eligible||!currentBudget.eligible
      ||priorBudget.requestEnvelopeBytes<=priorBudget.requestEnvelopeMaxBytes
      ||evidence.requestSha256!==priorBudget.requestSha256||currentBudget.requestSha256!==priorBudget.requestSha256
      ||currentBudget.requestEnvelopeBytes!==priorBudget.requestEnvelopeBytes||currentBudget.maxOutputTokens!==priorBudget.maxOutputTokens)return null;
    return {version:'audio-plan-request-budget-recovery-v1',requestSha256:hash(request),wireRequestSha256:currentBudget.requestSha256,
      failureSha256:hash(failure),priorBudget,currentBudget};
  }catch{return null;}
}

