import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { azureCredential } from './azure-credential.mjs';
import { config } from './config.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { nativeAudioUsageConsistent } from './audio-perception-usage.mjs';
import { audioPerceptionPilot } from './audio-perception-settings.mjs';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { createAudioPerceptionBudget } from './audio-perception-budget.mjs';
import { createAudioPerceptionAttempts } from './audio-perception-attempts.mjs';
import { normalizeAudioPerceptionSnapshot, validateAudioPerceptionPreparedInput } from './audio-perception-input.mjs';
import { createAudioObservationSet } from './audio-perception-contract.mjs';
import { validateGeneralAudioPerceptionPolicy,assertGeneralAudioPerceptionWindow,isGeneralAudioPerceptionAuthorizationCurrent,generalAudioAnalysisContract,createGeneralAudioPerceptionBudget } from './audio-perception-general-policy.mjs';
import { SEMANTIC_LISTENING_CONTRACT_VERSION, validateSemanticListeningContext, semanticListeningContextSha256, semanticListeningGuidance, semanticListeningPrompt, validateSemanticListeningIdentity } from './audio-perception-semantic-context.mjs';
import { sourceAnalysisCacheKey } from './source-selection-manifest.mjs';
const musicPrompt = readFileSync(new URL('./audio-perception-music-prompt.txt', import.meta.url), 'utf8');
const hash = value => sha256Hex(stableJson(value));
const rootDirectory = fileURLToPath(new URL('../work/perception-provider-evidence/', import.meta.url));
const target = `${audioPerceptionPilot.endpoint}/openai/v1/chat/completions`;
const deploymentResourceId = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.CognitiveServices/accounts/sr-serviceroad-perception-eus2/deployments/serviceroad-audio-perception';
const fail = (code, message) => { throw new HttpError(503, code, message); };
/** A positive terminal catch closes the reviewed sequential native transport.
 * Admission is mandatory before its POST. Neither absence alone, a timeout,
 * today's enabled/native flag, nor a renewed policy proves this historical fact. */
export async function inspectNativeListenerTerminalFailure(attempts, args) {
  if (typeof attempts?.inspectRetainedEvidence !== 'function') return null;
  const inspected = await attempts.inspectRetainedEvidence(args), { events } = inspected;
  const started = events.started, terminal = events.outcome_unknown;
  if (!started || terminal?.failure?.code !== 'perception_outcome_unknown' || terminal.failure.phase !== 'transport_or_retention'
      || ['admission', 'raw_response', 'completed', 'failed', 'validation_failed', 'attachment'].some(key => events[key] !== null)) return null;
  const identity = started.identity, contract = identity.analysisContract, receipt = started.receipt;
  const provider = { provider: 'azure-openai', deployment: audioPerceptionPilot.deployment, modelVersion: audioPerceptionPilot.modelVersion, api: 'openai-v1-chat-completions' };
  const runtimeSha256 = hash({ endpoint: audioPerceptionPilot.endpoint, deployment: provider.deployment, modelVersion: provider.modelVersion,
    api: provider.api, adapterVersion: 'general-native-v1', preparation: 'native-pcm16-preserve-rate-channels-v1', evidenceClass: 'app_native_provider' });
  if (!contract || contract.runtimeSha256 !== runtimeSha256 || hash(started.providerIdentity) !== hash(provider)
      || identity.providerIdentityHash !== hash(provider) || receipt.kind !== 'native_audio_perception_input') return null;
  const selection = contract.selection, source = receipt.source, prepared = receipt.prepared;
  if (selection?.asset?.sha256 !== identity.originalSha256 || !sameUuid(selection.asset.assetId, source.originalAssetId)
      || !sameUuid(selection.id, identity.sourceReferenceId) || selection.range?.startFrame !== Number(identity.selection.startSample)
      || selection.range?.endFrame !== Number(identity.selection.endSample) || selection.asset.decoded?.sampleRateHz !== source.sampleRateHz
      || selection.asset.decoded?.frameCount !== Number(receipt.decoded?.sampleCount) || selection.asset.decoded?.channels !== receipt.decoded?.channels
      || selection.preparation?.policy !== 'native-pcm16-preserve-rate-channels-v1' || selection.preparation.version !== receipt.tool?.version
      || prepared.sampleRateHz !== source.sampleRateHz || prepared.channels !== receipt.decoded.channels) return null;
  const windows = [{ sourceStartFrame: selection.range.startFrame, sourceEndFrame: selection.range.endFrame,
    preparedSampleRateHz: prepared.sampleRateHz, preparedFrameCount: Number(prepared.sampleCount), preparedSha256: prepared.sha256, edgeUncertaintyFrames: 0 }];
  if (contract.cacheKey !== sourceAnalysisCacheKey(selection, { windows, promptContractSha256: contract.promptContractSha256,
      provider: provider.provider, model: `${provider.deployment}:${provider.modelVersion}`, runtimeSha256 })) return null;
  const request = JSON.parse(started.requestText), audio = request.messages?.find(item => item.role === 'user')?.content?.filter(item => item.type === 'input_audio');
  if (request.model !== provider.deployment || request.n !== 1 || request.stream !== false || hash(request.modalities) !== hash(['text'])
      || request.max_completion_tokens !== audioPerceptionPilot.maximumOutputTokens || audio?.length !== 1 || audio[0].input_audio?.format !== 'wav') return null;
  const bytes = Buffer.from(audio[0].input_audio.data, 'base64');
  if (bytes.toString('base64') !== audio[0].input_audio.data || sha256Hex(bytes) !== prepared.sha256 || String(bytes.length) !== prepared.byteCount) return null;
  return { version: 'native-listener-terminal-before-admission-v1', nativeListenerOutcome: 'not_dispatched',
    attemptId: identity.attemptId, identity: copyIdentity(identity), identitySha256: hash(identity), preparationSha256: receipt.contentHash,
    startedSha256: inspected.eventPayloadSha256.started, terminalSha256: inspected.eventPayloadSha256.outcome_unknown,
    evidenceSha256: inspected.evidenceSha256, runtimeSha256,
    providerRedispatchAllowed: false };
}
const sameUuid = (a, b) => requireUuid(a, 'identity') === requireUuid(b, 'identity');
const copyIdentity = value => structuredClone(value);
export function buildNativeAudioPerceptionRequest(input, policy = audioPerceptionPilot, semanticContext = null) {
  validateAudioPerceptionPreparedInput(input);
  const context = semanticContext == null ? null : validateSemanticListeningContext(semanticContext);
  const maximumTime = Math.floor(Number(input.receipt.prepared.sampleCount) / input.receipt.prepared.sampleRateHz * 10000) / 10000;
  const request = { model: policy.deployment, modalities: ['text'], max_completion_tokens: policy.maximumOutputTokens, n: 1, stream: false, messages: [
    { role: 'system', content: context ? `${musicPrompt}\n\n${semanticListeningPrompt}` : musicPrompt },
    { role: 'user', content: [{ type: 'text', text: context ? `Listen across this complete submitted window. Estimated ranges must remain within 0 to ${maximumTime} seconds. Return the required semantic-contract JSON object.\n${semanticListeningGuidance(context)}` : `Listen across this complete submitted window. Estimated ranges must remain within 0 to ${maximumTime} seconds. Return the required JSON object. No source labels or owner destination roles are provided.` }, { type: 'input_audio', input_audio: { data: Buffer.from(input.preparedBytes).toString('base64'), format: 'wav' } }] }
  ] };
  const requestBytes = Buffer.from(stableJson(request));
  return { request, requestBytes, requestHash: sha256Hex(requestBytes), ...(context ? { semanticContext:context, semanticContextSha256:semanticListeningContextSha256(context), semanticContractVersion:SEMANTIC_LISTENING_CONTRACT_VERSION } : {}) };
}
function assertPilot(input, policy) {
  const { source, prepared, decoded } = input.receipt;
  if (requireUuid(source.songId, 'songId') !== requireUuid(policy.songId, 'songId') || requireUuid(source.originalAssetId, 'assetId') !== requireUuid(policy.assetId, 'assetId') || source.originalSha256 !== policy.sourceSha256 || Number(source.originalByteCount) !== policy.sourceByteCount || source.selectedSamples.startSample !== policy.startSample || source.selectedSamples.endSample !== policy.endSample || source.sampleRateHz !== policy.sampleRateHz || prepared.channels !== policy.channels || decoded.sampleCount !== policy.endSample) fail('audio_perception_outside_pilot', 'This listening authorization covers only the exact saved full-range pilot source.');
}
async function boundedResponse(response, maximum = 1024 * 1024) {
  if (!response.body) return Buffer.alloc(0);
  let bytes = 0; const chunks = [];
  for await (const chunk of response.body) { bytes += chunk.length; if (bytes > maximum) { await response.body.cancel?.().catch(() => {}); throw new Error('Listener response exceeded evidence bounds.'); } chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
async function verifyDeployment(credential, fetchImpl, signal) {
  const token = await credential.getToken('https://management.azure.com/.default');
  if (!token?.token) throw new Error('Unavailable identity token.');
  const response = await fetchImpl(`https://management.azure.com${deploymentResourceId}?api-version=2024-10-01`, { headers: { authorization: `Bearer ${token.token}` }, redirect: 'error', signal });
  if (!response.ok) throw new Error('Deployment verification unavailable.');
  const document = JSON.parse((await boundedResponse(response, 65536)).toString('utf8'));
  if (document?.id?.toLowerCase() !== deploymentResourceId.toLowerCase() || document?.properties?.provisioningState !== 'Succeeded' || document.properties.model?.format !== 'OpenAI' || document.properties.model?.name !== 'gpt-audio-1.5' || document.properties.model?.version !== audioPerceptionPilot.modelVersion || document.properties.versionUpgradeOption !== 'NoAutoUpgrade' || document.properties.spilloverDeploymentName || document.sku?.name !== 'GlobalStandard' || document.sku?.capacity !== 100 || document.properties.capabilities?.maxContextToken !== '128000' || document.properties.capabilities?.chatCompletion !== 'true' || document.properties.capabilities?.jsonObjectResponse !== 'false') throw new Error('Listener model version changed.');
  return { resourceId: deploymentResourceId, model: document.properties.model.name, modelVersion: document.properties.model.version, checkedAt: new Date().toISOString() };
}
export function parseNativeAudioPerceptionResponse({ rawResponseText, status, receipt, identity, providerIdentity, nativeReceipt, rawResponseUtf8Valid }) {
  const semanticContext = validateSemanticListeningIdentity(identity);
  if (rawResponseUtf8Valid !== true) throw new Error('Provider response is not valid UTF-8.');
  if (status !== 200) throw new Error('Listener request rejected.');
  const envelope = JSON.parse(rawResponseText);
  if (envelope?.choices?.length !== 1 || envelope.choices[0]?.finish_reason !== 'stop' || envelope.choices[0]?.message?.role !== 'assistant' || envelope.choices[0]?.message?.refusal || envelope.choices[0]?.message?.tool_calls || envelope.choices[0]?.message?.audio != null || envelope.choices[0]?.message?.function_call || typeof envelope.choices[0]?.message?.content !== 'string') throw new Error('Listener response refused, incomplete or malformed.');
  if (!['gpt-audio-1.5', 'gpt-audio-1.5-2026-02-23'].includes(envelope.model) || !nativeAudioUsageConsistent(envelope.usage)) throw new Error('Response does not establish accepted native audio input.');
  const execution = { schemaVersion: 3, origin: 'app_native_attempt', evidenceClass: nativeReceipt.evidenceClass,
    attemptId: identity.attemptId, baseRevisionId: identity.baseRevisionId, provider: providerIdentity.provider, deployment: providerIdentity.deployment, modelVersion: providerIdentity.modelVersion, api: providerIdentity.api,
    transport: nativeReceipt.evidenceClass === 'synthetic_fixture' ? 'app-native-input-audio-fixture' : 'azure-native-input-audio', endpoint: target, model: envelope.model,
    startedAt: nativeReceipt.startedAt, finishedAt: nativeReceipt.finishedAt, dispatchAdmissionHash: nativeReceipt.dispatchAdmissionHash,
    budgetReservationHash: nativeReceipt.budgetReservationHash, budgetSettlementHash: nativeReceipt.budgetSettlementHash,
    requestHash: identity.requestHash, responseHash: sha256Hex(Buffer.from(rawResponseText)), rawEvidenceRef: { namespace: 'perception-provider-evidence', songId: identity.songId, attemptId: identity.attemptId, eventType: 'raw_response' }, usage: envelope.usage, usageHash: hash(envelope.usage) };
  return { observationSet: createAudioObservationSet({ providerOutput: JSON.parse(envelope.choices[0].message.content), receipt, execution,
    ...(semanticContext ? { semanticContextSha256:identity.semanticContextSha256 } : {}) }) };
}
/** Factory is inert until start. Production uses existing managed identity only.
 * Injecting transports marks output synthetic; there is no API-key path/retry. */
export function createNativeAudioPerceptionAttempts({ settings = config, policy = settings.audioPerceptionGeneralPolicy??audioPerceptionPilot, store, credential, fetchImpl = fetch, verify = verifyDeployment, preparationDeps = {}, aggregateBudgetOptions = {} } = {}) {
  const general=policy.mode==='general_sources_v1';
  if(general){const fields=['schemaVersion','id','authorizationId','authorizationEvidenceSha256','expiresAt','maxWindowSeconds','maxWindowsPerAttempt','maximumRequests','ceilingNanoUsd','priorSettledNanoUsd','reservationNanoUsd'];policy=validateGeneralAudioPerceptionPolicy(Object.fromEntries(fields.map(key=>[key,policy[key]])),audioPerceptionPilot);}
  if (settings.audioPerceptionEnabled && (settings.audioPerceptionEndpoint !== policy.endpoint || settings.audioPerceptionDeployment !== policy.deployment || settings.audioPerceptionModelVersion !== policy.modelVersion || (general?(settings.audioPerceptionPolicyMode!=='general_sources_v1'||hash(settings.audioPerceptionGeneralPolicy)!==hash(policy)):settings.audioPerceptionPilotPolicy !== policy.id))) fail('audio_perception_not_configured', 'Listener settings differ from the reviewed server policy.');
  if (settings.audioPerceptionEnabled && settings.production && String(settings.azureClientId ?? '').toLowerCase() !== policy.azureClientId) fail('audio_perception_identity_mismatch','The listener requires the already-approved Studio managed identity.');
  if (settings.audioPerceptionEnabled && !settings.production && fetchImpl === fetch) fail('audio_perception_managed_identity_required', 'Live pilot dispatch runs only in the approved production identity.');
  const evidenceStore = store ?? createCompositionEvidenceStore({ rootDirectory, namespace: 'perception-provider-evidence', historicalReader: null, production: settings.production });
  const budget = general?createGeneralAudioPerceptionBudget({store:evidenceStore,policy,aggregateBudgetOptions}):createAudioPerceptionBudget({ store: evidenceStore, policy });
  const evidenceClass = fetchImpl === fetch && verify === verifyDeployment ? 'app_native_provider' : 'synthetic_fixture';
  const native = {
    buildRequest: (input, semanticContext = null) => {
      if (!settings.audioPerceptionEnabled) fail('audio_perception_disabled','Native listening is disabled; retained evidence remains recoverable.');
      if(general)assertGeneralAudioPerceptionWindow(input,policy,{aggregateBudgetOptions});else assertPilot(input, policy);
      if (semanticContext != null && !general) fail('audio_perception_outside_pilot','Context-aware semantic listening requires the existing bounded general-source authorization.');
      const built=buildNativeAudioPerceptionRequest(input,policy,semanticContext);
      // Preserve every generic prompt/cache input exactly. Only the opt-in
      // semantic request has a new prompt contract and context-bound cache key.
      const promptContractSha256=built.semanticContextSha256
        ? hash({musicPrompt,semanticListeningPrompt,requestVersion:SEMANTIC_LISTENING_CONTRACT_VERSION,semanticContextSha256:built.semanticContextSha256,maximumOutputTokens:policy.maximumOutputTokens})
        : hash({musicPrompt,requestVersion:1,maximumOutputTokens:policy.maximumOutputTokens});
      const analysisContract=general?generalAudioAnalysisContract(input,policy,{promptContractSha256,aggregateBudgetOptions,runtimeSha256:hash({endpoint:policy.endpoint,deployment:policy.deployment,modelVersion:policy.modelVersion,api:'openai-v1-chat-completions',adapterVersion:'general-native-v1',preparation:'native-pcm16-preserve-rate-channels-v1',evidenceClass})}):null;
      if (analysisContract && built.semanticContextSha256) Object.assign(analysisContract,{schemaVersion:2,semanticContextSha256:built.semanticContextSha256,semanticContractVersion:built.semanticContractVersion});
      return {...built,...(analysisContract?{analysisContract}:{})};
    },
    ...(general?{async findReusable({input,built}){
      const claim=await budget.findCompatible({songId:input.receipt.source.songId,analysisKey:built.analysisContract.cacheKey});
      if(!claim){if(!(await budget.read()).available)fail('perception_budget_reserved','All bounded general listening slots are held. No new request was started.');return null;}
      const retained=await attempts.read({songId:claim.songId,attemptId:claim.attemptId});
      if(retained.status==='not_found')fail('perception_analysis_claim_uncertain','An earlier immutable analysis claim has no readable attempt; reconcile it before a new dispatch.');
      if(retained.identity?.requestHash!==claim.requestHash||retained.identity?.analysisContract?.cacheKey!==built.analysisContract.cacheKey)fail('perception_analysis_claim_uncertain','The retained analysis claim no longer matches its exact request.');
      if ((retained.identity?.semanticContextSha256??null)!==(built.semanticContextSha256??null)
          || (retained.identity?.semanticContractVersion??null)!==(built.semanticContractVersion??null)) fail('perception_analysis_claim_uncertain','The retained analysis uses different semantic context or request contract.');
      return retained.status === 'completed' && retained.eligibleForAdmission === true && retained.result?.observationSet
        ? { ...retained, reusedCompatibleEvidence: true }
        : { ...retained, retainedCompatibleAttempt: true, reusedCompatibleEvidence: false };
    }}:{}),
    parseResponse: parseNativeAudioPerceptionResponse,
    async transport({ requestBytes, requestHash, attemptId, identity, signal, beforeDispatch, retainAdmission }) {
      const identityCredential = credential ?? azureCredential();
      let deployment, token;
      try { deployment = await verify(identityCredential, fetchImpl, signal); token = await identityCredential.getToken('https://cognitiveservices.azure.com/.default'); }
      catch { fail('audio_perception_verification_failed', 'The existing identity could not verify the pinned listener. No audio request was dispatched.'); }
      if (typeof token?.token !== 'string' || !token.token || !Number.isFinite(token.expiresOnTimestamp) || token.expiresOnTimestamp < Date.now() + 15000) fail('audio_perception_identity_unavailable', 'A usable existing-identity token is required.');
      await beforeDispatch();
      const reservation = await budget.reserve({ songId: identity.songId, attemptId, requestHash,...(general?{analysisKey:identity.analysisContract?.cacheKey,identity}:{}) });
      const admission = { schemaVersion: 1, origin: 'app_native_attempt', identityHash: hash(identity), requestHash, budgetReservationHash: reservation.reservationHash, deployment, startedAt: new Date().toISOString(), evidenceClass };
      await retainAdmission(admission);
      // Last awaited admission barrier follows credentials, verification, budget
      // and durable request retention. Cancellation during those reads stops send.
      await beforeDispatch();
      if (signal.aborted) throw new Error('Listener cancelled before dispatch.');
      if(general&&!isGeneralAudioPerceptionAuthorizationCurrent(policy,{aggregateBudgetOptions,songId:identity.songId}))fail('audio_perception_authorization_expired','General listening authorization expired before send. The reservation stays held.');
      if(general)await budget.beforeDispatch(reservation);
      if(signal.aborted)throw new Error('Listener cancelled before dispatch.');
      if(general&&!isGeneralAudioPerceptionAuthorizationCurrent(policy,{aggregateBudgetOptions,songId:identity.songId}))fail('audio_perception_authorization_expired','General listening authorization expired before send. The reservation stays held.');
      if (!Number.isFinite(token.expiresOnTimestamp) || token.expiresOnTimestamp < Date.now() + 15000) fail('audio_perception_identity_expired','The existing-identity token expired before send. The reservation remains held; no request was retried.');
      const response = await fetchImpl(target, { method: 'POST', headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' }, body: requestBytes, signal, redirect: 'error' });
      const rawBytes = await boundedResponse(response), rawResponseText = rawBytes.toString('utf8');
      let rawResponseUtf8Valid = true; try { new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(rawBytes); } catch {rawResponseUtf8Valid=false;}
      return { status: response.status, rawResponseText, rawResponseUtf8Valid, rawResponseBytesBase64:rawBytes.toString('base64'), rawResponseBytesSha256:sha256Hex(rawBytes), nativeReceipt: { ...admission, dispatchAdmissionHash: hash(admission), finishedAt: new Date().toISOString(), budgetReservationHash: reservation.reservationHash }, budgetReservation: reservation };
    },
    async retainUsage(raw) { const settlement = await budget.settle({ reservation: raw.budgetReservation, rawResponseText: raw.rawResponseText, status: raw.status }); return { ...raw, nativeReceipt: { ...raw.nativeReceipt, budgetSettlementHash: hash(settlement) } }; }
  };
  const boundedPreparation=general?{...preparationDeps,limits:{...preparationDeps.limits,maxDurationSeconds:policy.maxWindowSeconds}}:preparationDeps;
  const attempts = createAudioPerceptionAttempts({ native, evidenceStore, providerIdentity: { provider: 'azure-openai', deployment: policy.deployment, modelVersion: policy.modelVersion, api: 'openai-v1-chat-completions' }, timeoutMs: policy.timeoutMs, preparationDeps:boundedPreparation });
  async function capability(snapshot, {isDescendant=async()=>false}={}) {
    const normalized=normalizeAudioPerceptionSnapshot(snapshot),source=normalized.sourceAsset,selection=normalized.selection;
    const budgetState=await budget.read();
    if(general){
      const start=Number(selection.startSample),end=Number(selection.endSample),rate=selection.sampleRateHz;
      const matches=snapshot.kind==='audio'&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&Number.isSafeInteger(rate)&&rate>=8000&&rate<=48000&&end-start<=rate*policy.maxWindowSeconds;
      const reasonCode=!settings.audioPerceptionEnabled?'disabled':!isGeneralAudioPerceptionAuthorizationCurrent(policy,{aggregateBudgetOptions,songId:source.songId})?'authorization_expired':!matches?'outside_authorized_selection':!budgetState.available?'general_slots_reserved':'eligible';
      return {enabled:Boolean(settings.audioPerceptionEnabled),canStart:reasonCode==='eligible',reasonCode,message:reasonCode==='eligible'?'This selected source can enter bounded listening. Exact bytes, reusable evidence and the execution allowance are checked before sending.':'New listening is disabled, outside its configured bounds, expired, or already reserved. Saved findings remain available.',sourceReferenceId:snapshot.id,sourceReferenceContentHash:snapshot.contentHash,scope:'bounded_general_sources_v1',maxWindowSeconds:policy.maxWindowSeconds,maxWindowsPerAttempt:1,maximumRequests:policy.maximumRequests,availableRequests:budgetState.slots.filter(slot=>!slot.reservation).length,reservedRequests:budgetState.slots.filter(slot=>slot.reservation).length,musicalAccuracyVerified:false,unknownTempoKeyAndRoleAllowed:true};
    }
    let retained=null;
    if(budgetState.reservation) {
      const reservation=budgetState.reservation;
      if(requireUuid(reservation.songId, 'songId') === requireUuid(source.songId, 'songId')) {
        const prior=await attempts.read({songId:reservation.songId,attemptId:reservation.attemptId});
        const sameWindow=Boolean(prior.originalAssetId)&&requireUuid(prior.originalAssetId, 'assetId') === requireUuid(source.assetId, 'assetId')&&prior.identity?.originalSha256===source.sha256&&stableJson(prior.identity?.selection)===stableJson(selection);
        if(sameWindow&&(requireUuid(prior.identity.sourceReferenceId, 'sourceReferenceId') === requireUuid(snapshot.id, 'sourceReferenceId')||await isDescendant(prior.identity.sourceReferenceId))) retained=prior;
      }
    }
    const matches=snapshot.kind==='audio'&&requireUuid(source.songId, 'songId') === requireUuid(policy.songId, 'songId')&&requireUuid(source.assetId, 'assetId') === requireUuid(policy.assetId, 'assetId')&&source.sha256===policy.sourceSha256&&selection.startSample===policy.startSample&&selection.endSample===policy.endSample&&selection.sampleRateHz===policy.sampleRateHz;
    const reasonCode=!settings.audioPerceptionEnabled?'disabled':!matches?'outside_authorized_selection':budgetState.reservation?'pilot_slot_reserved':'eligible';
    const reasons={disabled:'New listening is currently paused. Saved findings and request recovery remain available.',outside_authorized_selection:'This selection is outside the currently authorized listening pilot. Keep using its original audio or your own musical notes; broader source listening is not enabled yet.',pilot_slot_reserved:'The currently authorized listening request is already reserved or finished. It will not be sent again, even if its outcome is unknown.',eligible:'This exact selection is eligible for the current listening pilot. Its original bytes will be checked before sending.'};
    return {enabled:Boolean(settings.audioPerceptionEnabled),canStart:reasonCode==='eligible',reasonCode,message:reasons[reasonCode],sourceReferenceId:snapshot.id,sourceReferenceContentHash:snapshot.contentHash,scope:'runtime_authorized_selection',musicalAccuracyVerified:false,...(retained?{attempt:retained,attemptSourceReferenceId:retained.identity.sourceReferenceId}:{}),...(budgetState.reservation?{budgetStatus:budgetState.settlement?'settled_nonreusable':'reserved_nonreusable'}:{})};
  }
  async function readCompatibleAnalysis({songId,analysisKey}) {
    if(!general)return null;
    const claim=await budget.findCompatible({songId,analysisKey});
    if(!claim)return null;
    const retained=await attempts.read({songId:claim.songId,attemptId:claim.attemptId});
    if(retained.status==='not_found')fail('perception_analysis_claim_uncertain','The retained analysis claim has no readable attempt. No new request is permitted.');
    if(retained.identity?.requestHash!==claim.requestHash||retained.identity?.analysisContract?.cacheKey!==analysisKey)fail('perception_analysis_claim_uncertain','The retained analysis claim no longer matches its exact request.');
    return retained;
  }
  return Object.freeze({...attempts,capability,readCompatibleAnalysis,dispatchEnabled:Boolean(settings.audioPerceptionEnabled)});
}
let defaultAttempts;
export function configuredAudioPerceptionAttempts() { return defaultAttempts ??= createNativeAudioPerceptionAttempts(); }

