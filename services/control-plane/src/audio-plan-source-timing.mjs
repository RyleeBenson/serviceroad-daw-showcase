import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { readConversationContextualPreparation, readConversationContextualPreparationReceipt } from './conversation-contextual-preparation.mjs';
import { buildSourceTimingMap } from './source-timing-map.mjs';
import { contextualConditioningAdmission } from './contextual-part-realization.mjs';
import { buildSourceTimingConditioning } from './source-timing-conditioning.mjs';
const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const sourceIdentity=value=>value&&({assetId:value.assetId?.toLowerCase(),sha256:value.sha256,startSample:value.startSample,endSample:value.endSample,sampleRateHz:value.sampleRateHz});
const fail=(code,message)=>{throw new HttpError(409,code,message);};

/** Observation only. Rebuild the lossy conditioning proposal from the complete
 * immutable transcription and exact current source, never from client notation. */
export async function buildAudioPlanTimingPreview(record,revision,options={}) {
  const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps[step.id],child=saved?.action;
  if(!step||step.operation.kind!=='generate_contextual_part'||!child?.input?.preparation||saved.output)
    fail('audio_plan_timing_unavailable','Choose a retained contextual source timing conflict.');
  const observed=await (options.readConversationContextualPreparation??readConversationContextualPreparation)(child);
  if(observed.status!=='blocked'||observed.stage!=='context_validation'||observed.partGenerationDispatchedByPreparation!==false
      ||!['contextual_part_tempo_changed','contextual_part_timing_mapping_required'].includes(observed.error?.code))
    fail('audio_plan_timing_unavailable','The child has no confirmed pre-generation timing rejection.');
  const retained=await (options.readConversationContextualPreparationReceipt??readConversationContextualPreparationReceipt)(child);
  if(!retained?.result||!Number.isFinite(Date.parse(retained.completedAt))||retained.result.status!=='blocked'||retained.result.stage!=='context_validation'||retained.plannerDispatchedAt&&(!retained.plannerCompletedAt||!retained.rawProviderResponse))
    fail('audio_plan_timing_outcome_unconfirmed','The complete original child outcome is not retained. No authoring will be repeated.');
  const evidence=observed.sourceEvidence,refs=await (options.references??listMusicReferences)(record.songId);
  const reference=refs.find(item=>same(item.id,evidence?.referenceId));
  if(!reference?.transcription||!same(reference.provenance?.transcriptionRequestId,evidence.transcriptionRequestId))
    fail('audio_plan_timing_evidence_changed','The retained child and completed transcription no longer match.');
  const original=reference.sourceAsset??reference,range=reference.selection??reference;
  const source=await (options.getSongAudioRegionSource??getSongAudioRegionSource)(record.songId,original.assetId);
  if(!source||source.asset.sha256!==original.sha256||source.decodeSampleRateHz!==Number(range.sampleRateHz)||source.sampleCount<Number(range.endSample))
    fail('audio_plan_timing_source_changed','The exact saved recording bounds are unavailable.');
  const attempt=await (options.transcriptionAttempts??createAudioTranscriptionAttempts()).read({songId:record.songId,requestId:evidence.transcriptionRequestId,observeExecution:false});
  const mapped=buildSourceTimingMap({songId:record.songId,revision,reference,attempt,targetTempoBpm:step.operation.tempoBpm,sourceRelative:true});
  if(mapped.status!=='mapped'||hash(sourceIdentity(mapped.map.source))!==hash(sourceIdentity(evidence.source))||hash(sourceIdentity(mapped.map.source))!==hash(sourceIdentity(saved.inputSource)))
    fail('audio_plan_timing_source_changed','The saved child source and timing map disagree.');
  const sourceKey=hash(step.source);
  const scope=record.plan.steps.filter(item=>item.operation.kind==='generate_contextual_part'&&hash(item.source)===sourceKey
    &&item.operation.tempoBpm===step.operation.tempoBpm&&!record.steps[item.id]?.output).map(item=>({stepId:item.id,role:item.operation.requestedRole,operationSha256:hash(item.operation),maximumDurationSeconds:item.operation.durationSeconds,
      independentAuthoring:item.operation.requestedRole==='bass',newAuthoringAfterRetainedResponse:item.id===step.id&&Boolean(retained.plannerDispatchedAt)}));
  if(scope.some(item=>item.stepId!==step.id&&record.steps[item.stepId]?.action))
    fail('audio_plan_timing_scope_started','A dependent part already has retained work. Review its distinct authoring outcome before changing timing.');
  const maximumDurationSeconds=Math.min(...scope.map(item=>item.maximumDurationSeconds));
  const derived=buildSourceTimingConditioning({map:mapped.map,mapSha256:mapped.mapSha256,sourceAbc:reference.transcription.rawAbc,targetTempoBpm:step.operation.tempoBpm,maximumDurationSeconds});
  const rendererAdmissions=scope.map(item=>{const operation=record.plan.steps.find(step=>step.id===item.stepId).operation;return {stepId:item.stepId,role:item.role,scope:item.role==='bass'?'source_context_only_authored_bass_pending':'actual_drums_conditioning',authoredPartMustPassBeforeDispatch:true,...contextualConditioningAdmission({abc:derived.abc,raw:operation,maximumDurationSeconds:item.maximumDurationSeconds,enforce:item.role!=='bass'}).admission};});
  if(scope.some(item=>!Number.isFinite(item.maximumDurationSeconds)||derived.receipt.summary.lastDerivedNoteEndSeconds>item.maximumDurationSeconds||(derived.receipt.summary.lastDerivedHarmonyChangeSeconds??0)>item.maximumDurationSeconds))
    fail('audio_plan_timing_duration_scope','The complete derived sounding notes exceed a saved part maximum. No source was cropped or output duration extended.');
  const proof={version:'audio-plan-source-conditioning-v1',planId:record.actionId??record.id,planSha256:record.planSha256,stepId:step.id,
    childId:child.id,childSha256:hash(child),observedSha256:hash(observed),retainedPreparationSha256:hash(retained),baseRevisionId:revision.id,documentSha256:hash(revision.document),
    referenceId:reference.id,referenceContentHash:reference.contentHash,transcriptionRequestId:evidence.transcriptionRequestId,attemptSha256:hash(attempt),
    source:mapped.map.source,mapSha256:mapped.mapSha256,conditioningSha256:derived.abcSha256,receiptSha256:derived.receiptSha256,
    targetTempoBpm:step.operation.tempoBpm,scope,rendererAdmissions};
  const preview={...proof,previewSha256:hash(proof),sourceNotationTempoBpm:mapped.map.notationTempoBpm,
    sourceDurationSeconds:(mapped.map.source.endSample-mapped.map.source.startSample)/mapped.map.source.sampleRateHz,
    receipt:derived.receipt,sourceFollowAvailable:false,
    explanation:'This is a lossy requested-tempo conditioning projection of retained native timing estimates. The generator follows notation only approximately. Original audio, ABC and native evidence remain unchanged. Exact acoustic alignment is unverified.'};
  return {preview,proof,derived,reference,observed,retained,recordSha256:hash(record)};
}
