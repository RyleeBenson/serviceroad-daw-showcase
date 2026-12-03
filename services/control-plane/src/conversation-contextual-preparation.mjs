import { buildContextualBassAuthoringContract, validateContextualBassAuthoringResponse, retainedContextualBassAuthoringContractMatches } from './contextual-bass-authoring-contract.mjs';
import { retainedContextualBassRejection } from './contextual-bass-rejection.mjs';
import { randomUUID } from 'node:crypto';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { advanceConversationSourcePreparation, readConversationSourceAttachment } from './conversation-source-preparation.mjs';
import { compileContextualPartAction, contextualPartTempoConflict } from './contextual-part-realization.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { buildConversationSourceContext, selectConversationTranscription, resolveConversationAudioSource } from './conversation-source-context.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
// The action compiler imports this preparation module. Resolve the model
// service only when async work needs it, after action schemas initialize.
const invokeFoundryCoproducer=(...args)=>import('./coproducer.mjs').then(module=>module.invokeFoundryCoproducer(...args));
import { listMusicReferences } from './phase-a-repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { verifiedSourceDurationRecovery } from './conversation-source-duration-recovery.mjs';

const hash = value => sha256Hex(stableJson(value));
const active = new Map();
let configured;
const defaultStore = () => configured ??= createProductionStageStore({ production: true, storageAccount: config.storageAccount,
  storageContainer: config.storageContainer, credential: azureCredential(), namespace: 'contextual-source-preparation' });
const binding = action => hash({ id: action.id, songId: action.songId, baseRevisionId: action.baseRevisionId, sourceDocumentSha256: action.sourceDocumentSha256, input: action.input });
const externalObservationMaximumMs = 45 * 60 * 1000;
const localOwnerObservationVersion = 'contextual-local-owner-observation-v1';
const localOwnerTailMs = action => (action.requestedRole === 'bass' ? 17 : 2) * 60 * 1000;
function localOwnerDeadline(action, acquiredAt, externalDeadline, externalWindowApplies) {
  return acquiredAt + localOwnerTailMs(action)
    + (externalWindowApplies ? Math.max(0, Math.min(externalObservationMaximumMs, externalDeadline - acquiredAt)) : 0);
}
function acquireLocalOwnerObservation(action, state, ownerId, { externalWindowApplies = true } = {}) {
  const acquiredAt = Date.now(), externalDeadline = Date.parse(state.deadline);
  if (!Number.isFinite(externalDeadline)) throw new HttpError(409, 'conversation_source_preparation_conflict', 'The saved external observation deadline is invalid.');
  const lease = { version: localOwnerObservationVersion, ownerId, actionId: action.id, bindingSha256: binding(action),
    acquiredAt: new Date(acquiredAt).toISOString(),
    deadline: new Date(localOwnerDeadline(action, acquiredAt, externalDeadline, externalWindowApplies)).toISOString(),
    externalObservationDeadline: state.deadline, externalObservationWindowApplies: externalWindowApplies };
  return { localOwnerObservation: lease, localOwnerObservationSha256: hash(lease) };
}
// This is a fixed visibility/ownership window for work already admitted by its
// existing evidence gates. It neither extends provider timeouts nor authorizes
// another dispatch. Older receipts receive no invented lease.
function localOwnerObservation(action, state) {
  if (!state?.localOwnerObservation && !state?.localOwnerObservationSha256) return null;
  const lease = state.localOwnerObservation, acquiredAt = Date.parse(lease?.acquiredAt), deadline = Date.parse(lease?.deadline);
  if (!lease || lease.version !== localOwnerObservationVersion || state.localOwnerObservationSha256 !== hash(lease)
    || lease.ownerId !== state.ownerId || typeof lease.ownerId !== 'string' || !lease.ownerId
    || lease.actionId !== action.id || state.actionId !== action.id || state.songId !== action.songId
    || lease.bindingSha256 !== binding(action) || state.bindingSha256 !== lease.bindingSha256
    || lease.externalObservationDeadline !== state.deadline || typeof lease.externalObservationWindowApplies !== 'boolean'
    || !Number.isFinite(acquiredAt) || !Number.isFinite(deadline) || !Number.isFinite(Date.parse(state.deadline))
    || deadline !== localOwnerDeadline(action, acquiredAt, Date.parse(state.deadline), lease.externalObservationWindowApplies))
    throw new HttpError(409, 'conversation_source_preparation_conflict', 'The exact local preparation owner observation changed.');
  return { ...structuredClone(lease), active: !state.result && Date.now() < deadline };
}
function localOwnerIsActive(action, state) {
  const lease = localOwnerObservation(action, state);
  return lease?.active === true || active.has(action.id);
}
const legacyTempoConflict = state => state?.result?.status === 'outcome_unknown'
  && state.result.error?.code === 'contextual_part_tempo_changed'
  && state.preparation?.status === 'ready' && state.preparation?.stage === 'ready'
  && typeof state.preparation.attachedReferenceId === 'string';
function compilationBlocked(error, preparation, { legacy = false } = {}) {
  return { status: 'blocked', stage: 'context_validation', canContinue: false,
    blocker: String(error.message).slice(0, 1000), error: { code: error.code },
    ...(error.code==='contextual_part_context_budget_exceeded'&&error.details?.conditioningDiagnostics?{conditioningDiagnostics:structuredClone(error.details.conditioningDiagnostics)}:{}),
    ...(error.details?.tempoConflict ? { tempoConflict: structuredClone(error.details.tempoConflict) } : {}),
    sourceEvidence: { status: 'ready', reusableForNewRequest: true,
      transcriptionRequestId: preparation.requestId ?? null, referenceId: preparation.attachedReferenceId,
      source: structuredClone(preparation.source ?? null) },
    requiresNewRequest: true, partGenerationDispatchedByPreparation: false,
    ...(legacy ? { classification: 'known_local_compile_rejection', retainedOutcomeUnchanged: true,
      retainedOriginalStatus: 'outcome_unknown' } : {}) };
}
function retainedBassSafetyResponse(action,state){
  try{
    if(!state||state.result&&state.result.error?.code!=='coproducer_invalid_proposal'||state.bindingSha256!==binding(action)||state.actionId!==action.id||state.songId!==action.songId
      ||action.requestedRole!=='bass'||!state.authoringContract
      ||state.preparation?.status!=='ready'||state.preparation?.stage!=='ready'||state.compiledAction||state.result?.compiledAction||state.result?.output)return null;
    const wire=state.rawProviderWire,contract=state.authoringContract,evidence=state.providerRequestEvidence;
    if(wire?.httpStatus!==200||!evidence?.requestBodyText||sha256Hex(evidence.requestBodyText)!==evidence.requestBodySha256
      ||state.authoringContractSha256!==contract.contractSha256||evidence.contractSha256!==contract.contractSha256)return null;
    const {contractSha256,...body}=contract;if(contractSha256!==hash(body))return null;
    const sent=JSON.parse(evidence.requestBodyText);
    if(sent.instructions!==contract.instructions||sent.text?.format?.type!=='json_schema'||sent.text.format.strict!==true
      ||hash(sent.text.format.schema)!==hash(contract.schema)||sent.input?.[0]?.content?.[0]?.text!==stableJson(contract.input))return null;
    const response=JSON.parse(wire.rawText);
    if(response.status!=='completed'||response.error!=null||response.incomplete_details!=null||typeof response.id!=='string')return null;
    const times=[state.plannerDispatchedAt,evidence.retainedAt,wire.receivedAt,...(state.completedAt?[state.completedAt]:[])].map(Date.parse);
    if(times.some(v=>!Number.isFinite(v))||times.some((v,i)=>i&&v<times[i-1]))return null;
    const text=typeof response.output_text==='string'&&response.output_text?response.output_text:(response.output??[]).filter(x=>x.type==='message').flatMap(x=>x.content??[]).filter(x=>x.type==='output_text').map(x=>x.text).join('');
    const proposal=JSON.parse(text),b=contract.input.binding;
    if(state.rawProviderResponse&&hash(state.rawProviderResponse.structuredProposal??state.rawProviderResponse)!==hash(proposal))return null;
    if(state.plannerCompletedAt&&(!Number.isFinite(Date.parse(state.plannerCompletedAt))||Date.parse(state.plannerCompletedAt)<Date.parse(wire.receivedAt)||state.completedAt&&Date.parse(state.plannerCompletedAt)>Date.parse(state.completedAt)))return null;
    if(b.actionId.toLowerCase()!==action.id.toLowerCase()||b.songId.toLowerCase()!==action.songId.toLowerCase()
      ||b.baseRevisionId.toLowerCase()!==action.baseRevisionId.toLowerCase()||b.documentSha256!==action.sourceDocumentSha256
      ||b.operationSha256!==hash(action.input.raw)||b.ownerRequestSha256!==hash(action.input.ownerRequest))return null;
    return {proposal,responseId:response.id,receivedAt:wire.receivedAt,stateSha256:hash(state),requestBodySha256:evidence.requestBodySha256,contractSha256};
  }catch{return null;}
}
async function verifiedBassSafetyRecovery(action,state,dependencies={}){
  const retained=retainedBassSafetyResponse(action,state);if(!retained||localOwnerIsActive(action,state))return null;
  try{
    const deps={getSongPlan,listMusicReferences,listAudioWorkbench,compileContextualPartAction,...dependencies};
    const plan=await deps.getSongPlan(action.songId),revision=plan.currentRevision;
    if(revision.id.toLowerCase()!==action.baseRevisionId.toLowerCase()||hash(revision.document)!==action.sourceDocumentSha256)return null;
    const references=await deps.listMusicReferences(action.songId),workbench=await deps.listAudioWorkbench(action.songId);
    const audioContext=buildConversationSourceContext({songId:action.songId,workbench,document:revision.document,references,
      selectedContext:action.input.sourceRegionId?{kind:'audio_region',id:action.input.sourceRegionId}:{kind:'audio_asset',id:action.input.sourceAssetId}});
    const transcription=selectConversationTranscription({references,audioContext,sourceAssetId:action.input.sourceAssetId,sourceRegionId:action.input.sourceRegionId,contextReferenceId:state.preparation.attachedReferenceId});
    const currentContract=buildContextualBassAuthoringContract({action,prepared:{status:'ready',transcription,currentRevision:revision}});
    if(!retainedContextualBassAuthoringContractMatches(state.authoringContract,currentContract)||hash(transcription.source)!==hash(state.preparation.source))return null;
    // Validate the response against the exact retained request, after checking
    // its fixed historical instructions and unchanged current semantic inputs.
    const contract=state.authoringContract;
    const generation=await (deps.getGenerationById??(await import('./repository.mjs')).getGenerationById)(stableUuid(`contextual-part-generation:${action.id}`));if(generation)return null;
    const source={song:action.input.song,plan:{currentRevision:revision},context:{kind:'song',id:action.songId},audioContext,conversationHistory:[],conversationIdeas:[]};
    const {validateContextualBassSavedContent}=await import('./coproducer.mjs');
    const authored=validateContextualBassSavedContent(retained.proposal,contract,source,action.input.ownerRequest);if(authored.status!=='authored')return null;
    const raw={...action.input.raw,contextReferenceId:transcription.referenceId,targetAbc:authored.targetAbc,tempoBpm:contract.input.currentPart.requestedTempoBpm};
    const {stage:ignored,...preparedAction}=action;
    const compiledAction=deps.compileContextualPartAction({raw,action:preparedAction,revision,audioContext,song:action.input.song,references,timingConditioning:action.input.timingConditioning??null});
    return {...retained,compiledAction,proof:{version:'retained-bass-local-validation-v1',childId:action.id,stateSha256:retained.stateSha256,requestBodySha256:retained.requestBodySha256,contractSha256:retained.contractSha256,responseId:retained.responseId,receivedAt:retained.receivedAt,compiledActionSha256:hash(compiledAction)}};
  }catch{return null;}
}
async function verifiedReadySourceRecovery(action,state,dependencies={}){
  try{
    if(!state||localOwnerIsActive(action,state)||state.result||state.bindingSha256!==binding(action)||state.preparation?.stage!=='ready'||state.preparation.status!=='ready'
      ||state.plannerDispatchedAt||state.providerRequestEvidence||state.rawProviderWire||state.rawProviderResponse||state.compiledAction)return null;
    const plan=await (dependencies.getSongPlan??getSongPlan)(action.songId),revision=plan.currentRevision;
    if(revision.id.toLowerCase()!==action.baseRevisionId.toLowerCase()||hash(revision.document)!==action.sourceDocumentSha256)return null;
    const references=await (dependencies.listMusicReferences??listMusicReferences)(action.songId),workbench=await (dependencies.listAudioWorkbench??listAudioWorkbench)(action.songId);
    const audioContext=buildConversationSourceContext({songId:action.songId,workbench,document:revision.document,references});
    const transcription=selectConversationTranscription({references,audioContext,sourceAssetId:action.input.sourceAssetId,sourceRegionId:action.input.sourceRegionId,contextReferenceId:state.preparation.attachedReferenceId});
    if(hash(transcription.source)!==hash(state.preparation.source)||transcription.source.sha256!==action.input.expectedSourceSha256)return null;
    if(await (dependencies.getGenerationById??(await import('./repository.mjs')).getGenerationById)(stableUuid(`contextual-part-generation:${action.id}`)))return null;
    return {version:'ready-source-no-authoring-v1',childId:action.id,stateSha256:hash(state),originalStateSha256:state.readySourceOriginalSha256??hash(state),referenceId:transcription.referenceId,referenceContentHash:transcription.referenceContentHash,sourceSha256:hash(transcription.source),plannerDispatched:false};
  }catch{return null;}
}
async function verifiedTranscriptionReconnect(action,state,dependencies={}){
  try{
    if(!state||localOwnerIsActive(action,state)||state.result&&state.result.status!=='outcome_unknown'||state.bindingSha256!==binding(action)||state.actionId!==action.id||state.songId!==action.songId
      ||!['source_ready','source_duration_validation','reference_ready','starting_transcription','transcribing','recovering_transcription','awaiting_transcription_terminal','reconciling_transcription_terminal'].includes(state.preparation?.stage)||state.rawProviderWire||state.rawProviderResponse||state.plannerDispatchedAt||state.result?.compiledAction)return null;
    const p=state.preparation;if(!p.requestId||!p.referenceId||!p.referenceContentHash||!p.source)return null;
    const plan=await (dependencies.getSongPlan??getSongPlan)(action.songId);
    if(plan.currentRevision.id.toLowerCase()!==action.baseRevisionId.toLowerCase()||hash(plan.currentRevision.document)!==action.sourceDocumentSha256)return null;
    const references=await (dependencies.listMusicReferences??listMusicReferences)(action.songId),reference=references.find(r=>r.id.toLowerCase()===p.referenceId.toLowerCase());
    if(!reference||reference.contentHash!==p.referenceContentHash)return null;
    const workbench=await (dependencies.listAudioWorkbench??listAudioWorkbench)(action.songId);
    const audioContext=buildConversationSourceContext({songId:action.songId,workbench,document:plan.currentRevision.document,references});
    const current=resolveConversationAudioSource({audioContext,sourceAssetId:action.input.sourceAssetId,sourceRegionId:action.input.sourceRegionId}).sourceIdentity;
    if(hash(current)!==hash(p.source)||current.sha256!==action.input.expectedSourceSha256)return null;
    const preparationId=stableUuid(`conversation-source-preparation:v1:${action.songId}:${action.id}`);
    if(p.requestId!==stableUuid(`conversation-source-transcription:v1:${preparationId}:${hash(current)}`))return null;
    const dispatch=dependencies.dispatchAudioTranscriptionRoute??(await import('./audio-transcription-api.mjs')).dispatchAudioTranscriptionRoute;
    const attempt=(await dispatch({method:'GET',pathname:`/v1/songs/${action.songId}/audio-transcriptions/${p.requestId}`})).body.attempt,i=attempt?.identity;
    if(!i||i.requestId!==p.requestId||i.songId.toLowerCase()!==action.songId.toLowerCase()||i.baseRevisionId.toLowerCase()!==action.baseRevisionId.toLowerCase()
      ||i.refId.toLowerCase()!==p.referenceId.toLowerCase()||i.referenceSha256!==p.referenceContentHash||i.sourceSha256!==p.source.sha256
      ||['startSample','endSample','sampleRateHz'].some(key=>!Number.isSafeInteger(p.source[key])||!['number','string'].includes(typeof i.selection?.[key])||!/^(0|[1-9][0-9]*)$/.test(String(i.selection[key]))||String(i.selection[key])!==String(p.source[key])))return null;
    let resumable=['queued','running','response_available','completed'].includes(attempt.status)||['failed','cancelled'].includes(attempt.status)&&attempt.slotReconciled!==true&&(attempt.execution?.terminalVerified===true||attempt.inferenceStarted===false)||attempt.status==='outcome_unknown'&&attempt.observationPending===true;
    if(!Number.isFinite(Date.parse(state.deadline))||Date.now()>Date.parse(state.deadline)&&attempt.execution?.terminalVerified!==true&&attempt.terminalReconciled!==true)resumable=false;
    return {resumable,status:attempt.status,failure:attempt.failure??null,execution:attempt.execution??null,
      proof:{version:'same-transcription-observation-v1',childId:action.id,stateSha256:hash(state),originalStateSha256:state.transcriptionReconnectHistory?.[0]?.sha256??hash(state),requestId:p.requestId,identitySha256:hash(i),status:attempt.status,providerDispatchAllowed:false}};
  }catch{return null;}
}
function observed(record, action) {
  if (!record) return { status: 'prepared', stage: 'source_preparation', canContinue: true };
  const state = record.value;
  const localOwner = localOwnerObservation(action, state);
  if(state.readySourceRecovery&&(state.readySourceRecoverySha256!==hash(state.readySourceRecovery)||state.readySourceOriginalSha256!==hash(state.readySourceOriginal)||state.readySourceRecovery.originalStateSha256!==state.readySourceOriginalSha256))throw new HttpError(409,'conversation_source_preparation_conflict','The ready-source recovery authority changed.');
  for(const prior of state.transcriptionReconnectHistory??[])if(prior.sha256!==hash(prior.state))throw new HttpError(409,'conversation_source_preparation_conflict','The original transcription observation changed.');
  if(state.transcriptionReconnectAuthorization){const proof=state.transcriptionReconnectAuthorization;if(state.transcriptionReconnectAuthorizationSha256!==hash(proof)||proof.childId!==action.id||proof.providerDispatchAllowed!==false||proof.requestId!==state.preparation?.requestId||!state.transcriptionReconnectHistory?.some(item=>item.sha256===proof.originalStateSha256))throw new HttpError(409,'conversation_source_preparation_conflict','The exact transcription reconnection authority changed.');}
  for(const prior of state.bassValidationHistory??[])if(prior.sha256!==hash(prior.state))throw new HttpError(409,'conversation_source_preparation_conflict','The retained bass validation rejection changed.');
  if(state.bassValidationRecovery){
    const proof=state.bassValidationRecovery,original=state.bassValidationHistory?.find(item=>item.sha256===proof.stateSha256),checked=original&&retainedBassSafetyResponse(action,original.state);
    if(!checked||proof.childId!==action.id||proof.contractSha256!==checked.contractSha256||proof.requestBodySha256!==checked.requestBodySha256
      ||proof.responseId!==checked.responseId||proof.receivedAt!==checked.receivedAt||state.plannerCompletedAt!==checked.receivedAt
      ||hash(state.rawProviderResponse?.structuredProposal)!==hash(checked.proposal)||proof.compiledActionSha256!==hash(state.result?.compiledAction))
      throw new HttpError(409,'conversation_source_preparation_conflict','The exact retained bass adoption receipt changed.');
  }
  for (const retained of state.durationRecoveryHistory ?? []) if (retained.sha256 !== hash(retained.state)) throw new HttpError(409, 'conversation_source_preparation_conflict', 'A retained source-preparation rejection changed.');
  if (state.bindingSha256 !== binding(action) || state.songId !== action.songId || state.actionId !== action.id) throw new HttpError(409, 'conversation_source_preparation_conflict', 'The saved source preparation belongs to different input.');
  if (legacyTempoConflict(state)) return compilationBlocked({ code: state.result.error.code,
    message: `${state.result.blocker} The source interpretation is saved. Review its tempo before making a new request; checking this request does not repeat transcription or generation.` }, state.preparation, { legacy: true });
  const bassRejection=retainedContextualBassRejection(action,state);
  if(bassRejection)return {...structuredClone(state.result),status:'blocked',stage:'context_authoring_validation',canContinue:false,bassAuthoringRejection:bassRejection,partGenerationDispatchedByPreparation:false,sourceEvidence:{status:'ready',referenceId:state.preparation.attachedReferenceId,transcriptionRequestId:state.preparation.requestId,source:structuredClone(state.preparation.source)}};
  if((state.result||!localOwnerIsActive(action,state))&&retainedBassSafetyResponse(action,state))return {...structuredClone(state.result),status:'blocked',canContinue:false,stage:'context_authoring_validation',sourceEvidence:{status:'ready',referenceId:state.preparation.attachedReferenceId,source:structuredClone(state.preparation.source)},blocker:state.result?'The completed bass response hit a local validation check. Its exact response is saved; no composer request was repeated.':'The completed bass response is saved and awaits local validation. Its exact authoring request will not be repeated.'};
  if (state.result) return structuredClone(state.result);
  if (!localOwner?.active && Date.now() > Date.parse(state.deadline)) return { status: 'outcome_unknown', stage: state.preparation?.stage ?? 'source_preparation', ...(localOwner ? {localOwnerObservation:localOwner} : {}), blocker: 'Source understanding stopped before its saved outcome was confirmed. Its original attempt remains retained and is not repeated.' };
  return { status: 'running', stage: state.preparation?.stage ?? 'source_preparation', ...(localOwner ? {localOwnerObservation:localOwner} : {}),...(state.preparation?.attemptStatus?{transcriptionObservation:{status:state.preparation.attemptStatus,preparationStage:state.preparation.stage,execution:state.preparation.execution??null,observationPending:state.preparation.observationPending===true,requestId:state.preparation.requestId}}:{}) };
}
export async function readConversationContextualPreparation(action, dependencies = {}) {
  const store = dependencies.store ?? defaultStore();
  const record = await store.readVersioned(action.songId, action.id), result = observed(record, action);
  // Another process may own this exact admitted work. Process-local promises
  // are not the authority for offering a second recovery or adopting its source.
  if (!record?.value?.result && localOwnerIsActive(action, record?.value)) return result;
  if(record?.value?.preparation?.attachment&&!record.value.plannerDispatchedAt&&!record.value.rawProviderWire&&!record.value.rawProviderResponse
    &&(!record.value.result||record.value.result.status==='outcome_unknown'||record.value.result.stage==='source_evidence_saved')){
    try{const prepared=await readConversationSourceAttachment({songId:action.songId,actionId:action.id,baseRevisionId:action.baseRevisionId,
      sourceAssetId:action.input.sourceAssetId,sourceRegionId:action.input.sourceRegionId,contextReferenceId:action.input.contextReferenceId,
      expectedSourceSha256:action.input.expectedSourceSha256,requestedRole:action.requestedRole,state:record.value.preparation},dependencies);
      return {status:'blocked',stage:'source_evidence_saved',canContinue:false,sourceAttachmentRecovery:true,revisionTransition:prepared.revisionTransition,terminalReconciliationRequired:prepared.terminalReconciliationRequired===true,transcriptionRequestId:prepared.transcriptionRequestId,
        blocker:'The exact saved source interpretation is already attached. Its Audio Plan can adopt this checkpoint without repeating transcription or authoring.'};
    }catch{}
  }
  const ready=await verifiedReadySourceRecovery(action,record?.value,dependencies);
  if(ready)return {...result,status:'blocked',canContinue:true,sourceReadyRecovery:ready,blocker:'The exact source interpretation is saved and authoring has not started. Continue this saved step without another transcription.'};
  const reconnect=await verifiedTranscriptionReconnect(action,record?.value,dependencies);
  if(reconnect){
    const known=['failed','cancelled'].includes(reconnect.status);
    return {...result,status:reconnect.resumable||known?'blocked':'outcome_unknown',canContinue:reconnect.resumable,
      ...(reconnect.resumable?{transcriptionReconnect:reconnect.proof}:{}),transcriptionObservation:{status:reconnect.status,preparationStage:record.value.preparation.stage,execution:reconnect.execution,requestId:reconnect.proof.requestId},
      blocker:reconnect.resumable&&known?'The saved source-analysis job ended without usable notation. Continue only to reconcile its terminal receipt and release its admission; no inference is repeated.':reconnect.resumable?'The existing source-analysis attempt is available. Continue to reconnect to its saved progress or result; no new transcription is started.':known?(reconnect.failure?.message??'The saved source-analysis execution ended without usable notation. Its evidence is retained; no new job was started.'):'The saved source-analysis execution is not yet confirmed. Check its retained evidence; no request was repeated.'};
  }
  const bassRecovery=await verifiedBassSafetyRecovery(action,record?.value,dependencies);
  if(bassRecovery)return {...result,status:'blocked',canContinue:true,bassValidationRecovery:bassRecovery.proof,blocker:'The saved bass response passes the exact source, notation and content checks. Continue to use that same response; no new authoring request is needed.'};
  const durationRecovery = await verifiedSourceDurationRecovery(action, record?.value, dependencies.durationRecovery);
  if (durationRecovery) return { ...result, status: 'blocked', canContinue: true, sourceDurationRecovery: durationRecovery,
    blocker: 'The original source exceeded the former transcription duration policy before any attempt started. Its exact source and empty attempt record are verified. Continue explicitly to prepare this same source under the corrected bound.' };
  if (!legacyTempoConflict(record?.value)) return result;
  // Read-only enrichment of one known legacy compile rejection. Its immutable
  // source evidence and old result are never rewritten, and no provider runs.
  try {
    const preparation = record.value.preparation;
    const references = await (dependencies.listMusicReferences ?? listMusicReferences)(action.songId);
    const workbench = await (dependencies.listAudioWorkbench ?? listAudioWorkbench)(action.songId);
    const source = preparation.source;
    const audioContext = buildConversationSourceContext({ songId: action.songId, workbench, document: {}, references,
      selectedContext: source.regionId ? { kind: 'audio_region', id: source.regionId } : { kind: 'audio_asset', id: source.assetId } });
    const transcription = selectConversationTranscription({ references, audioContext, sourceAssetId: source.assetId,
      sourceRegionId: source.regionId, contextReferenceId: preparation.attachedReferenceId });
    const expectedReferenceHash = preparation.revisionTransition?.referenceContentHash;
    if (hash(transcription.source) !== hash(source)
      || expectedReferenceHash && transcription.referenceContentHash !== expectedReferenceHash) return result;
    const score = validateNativeYue2Abc(transcription.abc), requested = action.input.raw.tempoBpm;
    if (score.status !== 'validated' || requested == null || requested === score.initialBpm) return result;
    return compilationBlocked(contextualPartTempoConflict({ requestedTempoBpm: requested, sourceNotationTempoBpm: score.initialBpm,
      referenceId: transcription.referenceId, referenceContentHash: transcription.referenceContentHash, projection: transcription.projection }), preparation, { legacy: true });
  } catch { return { ...result, tempoDetailUnavailable: true }; }
}

/** One durable CAS owner performs source acquisition and a single post-source
 * composition. Raw notation and the planner response survive later compilation
 * failure. An expired owner is uncertainty, never a lease to repeat inference. */
export async function startConversationContextualPreparation(action, dependencies = {}) {
  const deps = { advanceConversationSourcePreparation, invokeFoundryCoproducer, compileContextualPartAction,
    listMusicReferences, getSongPlan, ...dependencies }, store = dependencies.store ?? defaultStore();
  const prior = await store.readVersioned(action.songId, action.id);
  if (prior) observed(prior, action);
  if (prior && localOwnerIsActive(action, prior.value)) return observed(prior, action);
  if(prior&&dependencies.explicitContinue===true){
    const recovery=await verifiedBassSafetyRecovery(action,prior.value,deps);
    if(recovery){
      const latest=(await deps.getSongPlan(action.songId)).currentRevision;
      if(latest.id.toLowerCase()!==action.baseRevisionId.toLowerCase()||hash(latest.document)!==action.sourceDocumentSha256)return readConversationContextualPreparation(action,dependencies);
      const current=await store.readVersioned(action.songId,action.id);
      if(!current||hash(current.value)!==recovery.stateSha256)return readConversationContextualPreparation(action,dependencies);
      const ownerId=randomUUID();
      const next={...structuredClone(current.value),ownerId,...acquireLocalOwnerObservation(action,current.value,ownerId,{externalWindowApplies:false}),rawProviderResponse:{structuredProposal:recovery.proposal},plannerCompletedAt:recovery.receivedAt,
        bassValidationHistory:[...(current.value.bassValidationHistory??[]),{state:structuredClone(current.value),sha256:hash(current.value)}],
        bassValidationRecovery:recovery.proof,result:{status:'prepared',stage:'context_ready',canContinue:true,compiledAction:recovery.compiledAction},completedAt:new Date().toISOString()};
      if(!await store.compareAndSwap(action.songId,action.id,current.etag,next))return readConversationContextualPreparation(action,dependencies);
      return observed(await store.readVersioned(action.songId,action.id),action);
    }
  }
  const readyRecovery=prior&&dependencies.explicitContinue===true?await verifiedReadySourceRecovery(action,prior.value,deps):null;
  const transcriptionReconnect=prior&&dependencies.explicitContinue===true?await verifiedTranscriptionReconnect(action,prior.value,deps):null;
  const durationRecovery = prior && dependencies.explicitContinue === true
    ? await verifiedSourceDurationRecovery(action, prior.value, dependencies.durationRecovery) : null;
  if (prior && !durationRecovery && !transcriptionReconnect?.resumable && !readyRecovery) return readConversationContextualPreparation(action, dependencies);
  if (durationRecovery && (prior?.value.durationRecoveryHistory?.length ?? 0) >= 4) return observed(prior, action);
  const ownerId = randomUUID();
  let state = prior ? { ...structuredClone(prior.value), ownerId, result: null, completedAt: null,
    deadline: transcriptionReconnect?.resumable||readyRecovery?prior.value.deadline:new Date(Date.now() + externalObservationMaximumMs).toISOString(),
    ...(readyRecovery?{readySourceRecovery:readyRecovery,readySourceRecoverySha256:hash(readyRecovery),readySourceOriginal:structuredClone(prior.value.readySourceOriginal??prior.value),readySourceOriginalSha256:prior.value.readySourceOriginalSha256??hash(prior.value)}:{}),
    ...(transcriptionReconnect?.resumable?{transcriptionReconnectHistory:prior.value.transcriptionReconnectHistory?.length?structuredClone(prior.value.transcriptionReconnectHistory):[{state:structuredClone(prior.value),sha256:hash(prior.value)}],transcriptionReconnectAuthorization:transcriptionReconnect.proof,transcriptionReconnectAuthorizationSha256:hash(transcriptionReconnect.proof)}:{}),
    ...(durationRecovery?{durationRecoveryHistory: [...(prior.value.durationRecoveryHistory ?? []), { state: structuredClone(prior.value), sha256: hash(prior.value) }]}:{}),
    ...(durationRecovery?{durationRecoveryAuthorization: { ...durationRecovery, authority: 'explicit_continue', armedAt: new Date().toISOString() }}:{}) }
    : { schemaVersion: 1, actionId: action.id, songId: action.songId, bindingSha256: binding(action), ownerId,
    createdAt: new Date().toISOString(), deadline: new Date(Date.now() + externalObservationMaximumMs).toISOString(), preparation: null, rawProviderResponse: null, result: null };
  state = {...state,...acquireLocalOwnerObservation(action,state,ownerId,{externalWindowApplies:!readyRecovery})};
  if (!await store.compareAndSwap(action.songId, action.id, prior?.etag ?? null, state)) return observed(await store.readVersioned(action.songId, action.id), action);
  const update = async patch => {
    const current = await store.readVersioned(action.songId, action.id);
    if (!current || current.value.ownerId !== ownerId || current.value.bindingSha256 !== binding(action) || current.value.result) throw new Error('Source preparation no longer owns its durable result.');
    const next = { ...current.value, ...patch };
    if (!await store.compareAndSwap(action.songId, action.id, current.etag, next)) throw new Error('Source preparation state was not confirmed.');
    const saved = await store.readVersioned(action.songId, action.id);
    if (!saved || stableJson(saved.value) !== stableJson(next)) throw new Error('Source preparation readback changed.');
    state = saved.value;
  };
  const work = Promise.resolve().then(async () => {
    if (durationRecovery && !await verifiedSourceDurationRecovery(action, prior.value, dependencies.durationRecovery))
      throw new HttpError(409, 'conversation_source_recovery_changed', 'The saved transcription evidence changed before preparation. Observe its retained outcome; no additional attempt was started.');
    let prepared;
    do {
      prepared = await deps.advanceConversationSourcePreparation({ songId: action.songId, actionId: action.id, baseRevisionId: action.baseRevisionId,
        sourceAssetId: action.input.sourceAssetId, sourceRegionId: action.input.sourceRegionId, takeId: action.input.takeId,
        contextReferenceId: action.input.contextReferenceId, expectedSourceSha256: action.input.expectedSourceSha256,
        requestedRole: action.requestedRole, state: state.preparation, observationOnly: Boolean(state.transcriptionReconnectAuthorization), sourceReadyOnly:Boolean(state.readySourceRecovery),readySourceProof:state.readySourceRecovery??null }, { persistState: preparation => update({ preparation }) });
      if (prepared.status === 'pending') {
        if (Date.now() > Date.parse(state.deadline)) throw new HttpError(409, 'conversation_source_preparation_timeout', 'Source understanding exceeded its observation window; retained work has not been repeated.');
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    } while (prepared.status === 'pending');
    if (prepared.status !== 'ready') return { status: ['failed', 'cancelled'].includes(prepared.status) ? prepared.status : 'outcome_unknown',
      stage: 'source_preparation', blocker: prepared.failure?.message || 'Source understanding requires reconciliation before creating a part.' };
    const revision = prepared.currentRevision;
    if (revision.id.toLowerCase() !== action.baseRevisionId.toLowerCase() || hash(revision.document) !== action.sourceDocumentSha256) {
      return { status: 'blocked', stage: 'source_evidence_saved', blocker: 'The source interpretation is saved, but attaching it changed the Song revision. Continue with a new request against that revision; no existing recording was replaced.', revisionTransition: prepared.revisionTransition };
    }
    let raw = { ...action.input.raw, contextReferenceId: prepared.transcription.referenceId, targetAbc: null,
      ...(action.input.timingConditioning?{tempoBpm:action.input.timingConditioning.proof.targetTempoBpm}:!/\b\d+(?:\.\d+)?\s*(?:bpm|beats per minute)\b/i.test(action.input.ownerRequest.message) ? { tempoBpm: null } : {}) };
    // Drums use the actual retained instrumental source notation. Bass needs a
    // new authored line after source evidence exists; never plan it from a name.
    if (action.requestedRole === 'bass') {
      let contract;
      try{contract=buildContextualBassAuthoringContract({action,prepared});}
      catch(error){if(error.code==='contextual_bass_authoring_invalid')return {status:'blocked',stage:'context_authoring_admission',canContinue:false,blocker:String(error.message).slice(0,1000),error:{code:error.code},authoringDispatched:false};throw error;}
      await update({authoringContract:contract,authoringContractSha256:contract.contractSha256,phase:'composing_contextual_part',plannerDispatchedAt:new Date().toISOString()});
      const request={...action.input.ownerRequest,executeAudio:true,mode:'conversation',requestMode:'conversation',baseRevisionId:action.baseRevisionId,
        message:'Author only the current saved independent bass part using the exact bound source and conditioning contract. Do not revise or regenerate any other step.'};
      const response=await deps.invokeFoundryCoproducer({request,
        source:{song:action.input.song,plan:{currentRevision:revision},context:{kind:'song',id:action.songId},audioContext:prepared.audioContext,conversationHistory:[],conversationIdeas:[]},
        contextualBassAuthoring:contract,
        diagnostic:{messageId:stableUuid(`contextual-bass-plan:${action.id}`),correlationId:randomUUID()},
        retainProviderRequest:evidence=>update({providerRequestEvidence:evidence}),
        retainParsedProviderResponse:response=>update({rawProviderResponse:response,plannerCompletedAt:new Date().toISOString()}),
        retainProviderResponse:evidence=>update({rawProviderWire:evidence})});
      await update({rawProviderResponse:response,plannerCompletedAt:new Date().toISOString()});
      const authored=validateContextualBassAuthoringResponse(response.structuredProposal??response,contract);
      if(authored.status==='declined')throw new HttpError(409,'contextual_bass_authoring_declined',authored.reason);
      raw={...raw,targetAbc:authored.targetAbc};
    }
    const references = await deps.listMusicReferences(action.songId);
    const { stage: ignoredStage, ...preparedAction } = action;
    // This compiler is pure: an explicit 4xx rejection here is a known musical
    // or source-contract block after retained understanding, not an unknown
    // transcription/planner/renderer outcome. Keep the guard and its evidence.
    try {
      const compiledAction = deps.compileContextualPartAction({ raw, action: preparedAction, revision,
        audioContext: prepared.audioContext, song: action.input.song, references,timingConditioning:action.input.timingConditioning??null });
      return { status: 'prepared', stage: 'context_ready', canContinue: true, compiledAction };
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        return compilationBlocked(error, state.preparation);
      }
      throw error;
    }
  }).catch(error => {const result={ status: ['contextual_bass_authoring_invalid','contextual_bass_authoring_declined'].includes(error.code)&&state.rawProviderResponse&&state.plannerCompletedAt ? 'blocked' : error.code === 'transcription_source_duration_unsupported' && error.details?.predispatch === true ? 'blocked' : 'outcome_unknown',
    stage: state.preparation?.stage ?? 'source_preparation', canContinue: false,
    ...(error.code === 'transcription_source_duration_unsupported' && error.details?.predispatch === true ? { sourceDurationFailure: structuredClone(error.details) } : {}),
    blocker: String(error.message || 'Source preparation did not finish saving.').slice(0, 1000), error: { code: error.code ?? 'conversation_source_preparation_failed' } };
    if(retainedBassSafetyResponse(action,{...state,result,completedAt:new Date().toISOString()}))result.status='blocked';
    return result;})
    .then(result => update({ result, completedAt: new Date().toISOString() })).finally(() => {if(active.get(action.id)===work)active.delete(action.id);});
  active.set(action.id, work);
  work.catch(() => process.stderr.write('conversation_source_preparation_retention_unconfirmed=1\n'));
  return observed({value:state},action);
}

/** Internal read-only complete receipt for exact, explicit replacement authority. */
export async function readConversationContextualPreparationReceipt(action,dependencies={}){
  const record=await (dependencies.store??defaultStore()).readVersioned(action.songId,action.id);
  observed(record,action);
  return record?structuredClone(record.value):null;
}
