import { sha256Hex, stableJson } from './domain.mjs';

export const LUNA_REQUEST_CAPACITY_POLICY = 'luna-request-capacity-v1';
export const LUNA_REQUESTED_INPUT_TARGET_TOKENS = 900000;
// Operational memory/serialization protection for ONE provider request. This is
// not a token conversion or a promise that a complete journal fits this bound.
// Keep provider receipts and mutable journals under their own storage policies.
export const LUNA_REQUEST_ENVELOPE_MAX_BYTES = 16 * 1024 * 1024;
const model = 'gpt-6-luna';
const modelVersion = '2026-09-22';
const deployment = 'serviceroad-coproducer-luna';
const limits = Object.freeze({ contextWindowTokens: 1050000, maximumInputTokens: 922000, maximumOutputTokens: 128000 });
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const bytes = value => Buffer.byteLength(value, 'utf8');
const describe = value => { const text = stableJson(value ?? null); return { bytes: bytes(text), sha256: sha256Hex(text), encoding: 'serialized_json_utf8' }; };
const docs = Object.freeze({
  model: 'https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning',
  quota: 'https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/quota',
  responses: 'https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/responses'
});

/** Evidence for the complete provider wire, independent of legacy v1/v2 recovery
 * proofs. No tokenizer or input-count endpoint has been verified for this exact
 * deployment. Unknown counts stay unknown; bytes and ARM TPM are not tokenizers.
 * Local resource eligibility must never be presented as 900k support. */
export function inspectLunaRequestCapacity(request, { requestBodyText = null, deploymentVerification = null, promptProfile = null } = {}) {
  const serialized = JSON.stringify(request);
  if (requestBodyText !== null && requestBodyText !== serialized) throw new Error('Capacity inspection must bind the exact serialized provider request.');
  const wire = requestBodyText ?? serialized;
  const observed = deploymentVerification !== null;
  const verifiedModel = observed ? deploymentVerification.model : null;
  const verifiedVersion = observed ? deploymentVerification.version : null;
  const supported = !observed || verifiedModel === model && verifiedVersion === modelVersion;
  const requestEnvelopeBytes = bytes(wire);
  const maxOutputTokens = count(request.max_output_tokens);
  const validOutput = maxOutputTokens !== null && maxOutputTokens > 0 && maxOutputTokens <= limits.maximumOutputTokens;
  const rateLimits = Array.isArray(deploymentVerification?.rateLimits) ? deploymentVerification.rateLimits
    .filter(item => ['token', 'request'].includes(item?.key) && Number.isFinite(item.count) && item.count > 0 && Number.isFinite(item.renewalPeriod) && item.renewalPeriod > 0)
    .map(item => ({ key: item.key, count: item.count, renewalPeriodSeconds: item.renewalPeriod })) : [];
  const observedTokensPerMinute = rateLimits.find(item => item.key === 'token' && item.renewalPeriodSeconds === 60)?.count ?? null;
  const targetReservation = validOutput ? LUNA_REQUESTED_INPUT_TARGET_TOKENS + maxOutputTokens : null;
  const reason = request.model !== deployment ? 'deployment_mismatch' : !supported ? 'model_capacity_unverified'
    : !validOutput ? 'model_output_limit_exceeded' : requestEnvelopeBytes > LUNA_REQUEST_ENVELOPE_MAX_BYTES ? 'request_envelope_resource_limit_exceeded' : null;
  return {
    version: LUNA_REQUEST_CAPACITY_POLICY, promptProfile,
    requestSha256: sha256Hex(stableJson(request)), wireRequestSha256: sha256Hex(wire),
    localResourceEligible: reason === null, failureReason: reason,
    admissionMeaning: 'independent_resource_policy_only_not_input_token_or_provider_capacity_guarantee',
    requestEnvelopeBytes, requestEnvelopeMaxBytes: LUNA_REQUEST_ENVELOPE_MAX_BYTES,
    byteLimitMeaning: 'one_serialized_provider_request_memory_and_transport_protection', bytesAreTokens: false,
    components: { instructions: describe(request.instructions), input: describe(request.input), responseFormat: describe(request.text?.format), tools: describe(request.tools) },
    model: { expectedModel: model, expectedVersion: modelVersion, deployment: request.model,
      verification: observed ? 'deployment_observed' : 'deployment_not_observed', verifiedModel, verifiedVersion,
      limits: supported ? { ...limits } : null, documentation: docs.model },
    input: { requestedMaximumTokens: LUNA_REQUESTED_INPUT_TARGET_TOKENS, scope: 'complete_provider_model_input_including_instructions_schema_and_context',
      tokens: null, countMethod: 'unavailable_for_exact_deployed_model', targetEnforced: false,
      targetWithinDocumentedModelInputLimit: supported ? LUNA_REQUESTED_INPUT_TARGET_TOKENS <= limits.maximumInputTokens : null,
      providerInputLimitEnforcedBy: 'azure', automaticTruncationRequested: request.truncation === 'auto',
      inputCountDocumentation: docs.responses },
    output: { maximumTokens: maxOutputTokens, includesReasoningTokens: true },
    context: { actualRequestedTotalTokens: null, targetInputPlusOutputTokens: targetReservation,
      targetFitsDocumentedContext: supported && targetReservation !== null ? targetReservation <= limits.contextWindowTokens : null,
      targetContextHeadroomTokens: supported && targetReservation !== null ? limits.contextWindowTokens - targetReservation : null,
      arithmeticMeaning: 'target_design_arithmetic_not_actual_input_count_or_azure_tpm_estimate' },
    quota: { source: observed ? 'deployment_arm_observation' : 'not_observed', rateLimits, observedTokensPerMinute,
      providerReservationEstimateTokens: null, actualRequestFitsObservedQuota: null,
      requestedInputTargetExceedsObservedMinuteLimit: observedTokensPerMinute === null ? null : LUNA_REQUESTED_INPUT_TARGET_TOKENS > observedTokensPerMinute,
      targetInputPlusOutputExceedsObservedMinuteLimit: observedTokensPerMinute === null || targetReservation === null ? null : targetReservation > observedTokensPerMinute,
      requestedOutputExceedsObservedMinuteLimit: observedTokensPerMinute === null || maxOutputTokens === null ? null : maxOutputTokens > observedTokensPerMinute,
      guaranteed: false, documentation: docs.quota },
    endToEndInputTargetSupport: 'unqualified_requires_exact_count_throughput_and_storage_validation'
  };
}

/** Exact provider-reported counts arrive after admission. They diagnose a prior
 * request; they cannot retroactively prove a pre-dispatch ceiling was enforced. */
export function observeLunaRequestUsage(manifest, usage) {
  const inputTokens = count(usage?.input_tokens), outputTokens = count(usage?.output_tokens);
  return { version: 'luna-request-usage-v1', wireRequestSha256: manifest.wireRequestSha256,
    measurement: 'provider_reported_after_response', inputTokens, outputTokens,
    reasoningTokens: count(usage?.output_tokens_details?.reasoning_tokens), totalTokens: count(usage?.total_tokens),
    inputTargetExceeded: inputTokens === null ? null : inputTokens > manifest.input.requestedMaximumTokens,
    preDispatchInputTargetEnforced: false, providerQuotaEstimate: false };
}

/** Scalar support diagnostics only; never expose input/prompt text or schema. */
export function publicLunaRequestCapacity(manifest) {
  if (manifest?.version !== LUNA_REQUEST_CAPACITY_POLICY) return null;
  return { version: manifest.version, requestedInputTargetTokens: count(manifest.input?.requestedMaximumTokens ?? manifest.requestedInputTargetTokens),
    inputTokens: null, inputTokenCountVerified: false, inputTargetEnforced: false,
    requestEnvelopeBytes: count(manifest.requestEnvelopeBytes), requestEnvelopeMaxBytes: count(manifest.requestEnvelopeMaxBytes),
    bytesAreTokens: false, maxOutputTokens: count(manifest.output?.maximumTokens ?? manifest.maxOutputTokens),
    observedTokensPerMinute: count(manifest.quota?.observedTokensPerMinute ?? manifest.observedTokensPerMinute),
    requestedInputTargetExceedsObservedMinuteLimit: typeof (manifest.quota?.requestedInputTargetExceedsObservedMinuteLimit ?? manifest.requestedInputTargetExceedsObservedMinuteLimit) === 'boolean' ? (manifest.quota?.requestedInputTargetExceedsObservedMinuteLimit ?? manifest.requestedInputTargetExceedsObservedMinuteLimit) : null,
    endToEndInputTargetSupport: 'unqualified' };
}
