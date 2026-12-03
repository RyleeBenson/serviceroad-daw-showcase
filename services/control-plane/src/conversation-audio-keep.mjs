import { resolveContinuationPlacement } from './continuation-placement.mjs';
import { findContinuationPlanOriginalPlacement, findContinuationPlanSuffixPlacement } from './continuation-plan-placement.mjs';
import { audioDurationBoundary, registerDurationBoundaryEstimate } from './conversation-audio-duration.mjs';
import { linkKeptPlanAudition } from './plan-audition-state.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { exactDecodedAudioSampleCount, getAsset, getSongTakeAudioSource, getGenerationResult } from './repository.mjs';
import { assertReinterpretationGeneration } from './conversation-reinterpretation-recording.mjs';
import { assertFullScoreReinterpretationExperiment } from './reinterpretation-full-score-experiment.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { getAudioRegion, getSongAudioRegionSource } from './audio-repository.mjs';
import { appendSongPlanRevision, getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { sameUuid, sameOptionalUuid } from './uuid-identity.mjs';

const conflict = (code, message, details) => { throw new HttpError(409, code, message, details); };
const sameId = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
function plainText(value, field, max, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, 'invalid_conversation_audio_keep', `${field} must be bounded plain text.`);
  }
  return value.trim();
}

const hashValue=value=>sha256Hex(stableJson(value));
function continuationKeepBinding(action,output) {
  if (!action.continuationPlacement && action.kind !== 'continue_recording') return null;
  const placement=action.continuationPlacement,source=action.source,c=output.continuation;
  if (!placement || !['ready','anchor_required'].includes(placement.status) || placement.version!=='continuation-placement-v1'
      || !source || !sameId(source.songId,action.songId) || !sameId(placement.songId,action.songId)
      || placement.sourceSelectionSha256!==hashValue(placement.source)
      || !sameUuid(source.assetId,placement.source.assetId)
      || ['sha256','sampleRateHz','startSample','endSample'].some(key=>source[key]!==placement.source[key])
      || !sameOptionalUuid(source.takeId??null,placement.source.takeId) || !sameOptionalUuid(source.regionId??null,placement.source.regionId)
      || !c || c.mode!=='continue_recording' || c.suffixSha256!==output.sha256 || c.sourcePreserved!==true
      || !sha256(c.fullOutputSha256) || !sha256(c.receiptSha256) || !output.fullOutput
      || output.fullOutput.sha256!==c.fullOutputSha256 || sameId(output.fullOutput.assetId,output.assetId))
    conflict('continuation_keep_identity_changed','Keep requires the exact saved source, endpoint proof and separate forward-suffix receipt.');
  if (placement.status==='ready') {
    const {placementSha256,...body}=placement;
    if(placementSha256!==hashValue(body)) conflict('continuation_keep_identity_changed','The saved source endpoint proof changed.');
  }
  const selected={songId:source.songId,assetId:source.assetId,sha256:source.sha256,takeId:source.takeId??null,
    region:{startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz}};
  if (!sameUuid(c.source?.songId,selected.songId) || !sameUuid(c.source?.assetId,selected.assetId) || c.source?.sha256!==selected.sha256
    || !sameOptionalUuid(c.source?.takeId??null,selected.takeId)
    || stableJson(c.source?.region)!==stableJson(selected.region)) conflict('continuation_keep_identity_changed','The saved continuation consumed a different source selection.');
  return {version:'conversation-continuation-keep-v1',source:structuredClone(source),placement:structuredClone(placement),
    sourceDocumentSha256:action.sourceDocumentSha256,originalPlacementPolicy:'exact_same_plan_dependent_operation_or_original_companion',output:{assetId:output.assetId,sha256:output.sha256,
      sampleRateHz:output.sampleRateHz,decodedSampleCount:output.decodedSampleCount,byteCount:output.byteCount,channels:output.channels,
      takeIds:[...output.takeIds].sort()},fullOutput:structuredClone(output.fullOutput),receiptAssetId:requireUuid(c.receiptAssetId,'continuation.receiptAssetId'),
    receiptSha256:c.receiptSha256,decoderLattice:structuredClone(c.decoderLattice),sourcePrefixFrames:c.sourcePrefixFrames,totalSemanticFrames:c.totalSemanticFrames,
    ...(action.input?.type==='audio_plan_keep'?{plan:{parentPlanId:action.input.parentActionId,stepId:action.input.stepId}}:{})};
}
function continuationCompanion(expected,renderSampleRateHz) {
  const source=expected.continuation.source,trackId=stableUuid(`continuation-original-track:v1:${expected.songId}:${expected.actionId}`),
    clipId=stableUuid(`continuation-original-clip:v1:${expected.songId}:${expected.actionId}`);
  return {track:{id:trackId,name:'Original recording',kind:source.role==='estimated_stem'||source.sourceKind==='estimated_stem'?'estimated_stem':'sample',role:null,
      muted:false,solo:false,gainDb:0,pan:0,locks:[]},
    clip:{id:clipId,trackId,source:{assetId:source.assetId,sha256:source.sha256,sampleRateHz:source.sampleRateHz,startSample:source.startSample,endSample:source.endSample,
      ...(source.takeId?{takeId:source.takeId}:{}),...(source.regionId?{audioRegionId:source.regionId}:{})},timelineStartFrame:0,
      muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,playbackRate:1,locks:['source']}};
}
function continuationPlacementForRevision(expected,revision) {
  const c=expected.continuation;let placement=resolveContinuationPlacement({songId:expected.songId,revision,source:c.source,
    selectedClipId:c.placement.status==='ready'?c.placement.clipId:null});
  let originalPlanPlacement=null;
  if(c.placement.status==='anchor_required' && placement.status!=='anchor_required' && c.plan) {
    originalPlanPlacement=findContinuationPlanOriginalPlacement({document:revision.document,parentPlanId:c.plan.parentPlanId,stepId:c.plan.stepId,source:c.source});
    if(originalPlanPlacement) placement=resolveContinuationPlacement({songId:expected.songId,revision,source:c.source,selectedClipId:originalPlanPlacement.clip.id});
  }
  if(!originalPlanPlacement && (placement.status!==c.placement.status || c.placement.status==='ready' && ['clipId','trackId','sourceClipSha256','sourceTrackSha256','renderSampleRateHz',
    'timelineStartFrame','sourceTimelineStartFrame','sourceDurationFrames','sourceSelectionSha256','sourceAudible'].some(key=>placement[key]!==c.placement[key])))
    conflict('continuation_source_placement_changed','The original recording or its exact placement changed. Nothing was added.');
  const renderSampleRateHz=revision.document.arrangement?.renderSampleRateHz??48000;
  const source=c.source,endpoint=placement.status==='ready'?placement.timelineStartFrame:
    Math.round(source.endSample*renderSampleRateHz/source.sampleRateHz)-Math.round(source.startSample*renderSampleRateHz/source.sampleRateHz);
  if(!originalPlanPlacement && Math.round(expected.timelineStartSeconds*renderSampleRateHz)!==endpoint)
    conflict('continuation_source_placement_changed','The saved suffix no longer starts at the exact original selection endpoint.');
  return {renderSampleRateHz,timelineStartFrame:endpoint,originalPlanPlacement,companion:placement.status==='anchor_required'?continuationCompanion(expected,renderSampleRateHz):null};
}
function existingContinuationSuffix(expected,document,timelineStartFrame) {
  const c=expected.continuation;
  return c.plan?findContinuationPlanSuffixPlacement({document,parentPlanId:c.plan.parentPlanId,stepId:c.plan.stepId,output:c.output,timelineStartFrame}):null;
}
async function verifyContinuationKeepSource({input,expected,originAction,originRevision,current,asset,verified,deps}) {
  const c=expected.continuation,source=c.source;
  const originalProof=resolveContinuationPlacement({songId:expected.songId,revision:originRevision,source,
    selectedClipId:c.placement.status==='ready'?c.placement.clipId:null});
  if(hashValue(originalProof)!==hashValue(c.placement) || originAction.kind!=='continue_recording')
    conflict('continuation_keep_identity_changed','The original continuation endpoint is not bound to its exact saved child revision.');
  const placement=continuationPlacementForRevision(expected,current.currentRevision);
  const savedSource=await deps.getSongAudioRegionSource(expected.songId,source.assetId),sourceAsset=await deps.getAsset(source.assetId);
  if(!savedSource || !sourceAsset || !sameId(sourceAsset.id,source.assetId) || sourceAsset.sha256!==source.sha256 || savedSource.asset?.sha256!==source.sha256
    || savedSource.decodeSampleRateHz!==source.sampleRateHz || !Number.isSafeInteger(savedSource.sampleCount) || savedSource.sampleCount<source.endSample
    || source.sampleCount!=null && source.sampleCount!==savedSource.sampleCount
    || source.role!=null && source.role!==savedSource.role)
    conflict('continuation_original_source_changed','The original must still be this exact same-Song recording and decoded selection.');
  if(source.takeId) {
    const take=await deps.getSongTakeAudioSource(expected.songId,source.takeId);
    if(!take || !sameId(take.takeId,source.takeId) || !sameId(take.asset?.id,source.assetId) || take.asset.sha256!==source.sha256)
      conflict('continuation_original_source_changed','The selected original Take changed.');
  }
  if(source.regionId) {
    const region=await deps.getAudioRegion(expected.songId,source.regionId);
    if(!region || !sameId(region.sourceAssetId,source.assetId) || ['startSample','endSample','sampleRateHz'].some(key=>region[key]!==source[key]))
      conflict('continuation_original_source_changed','The selected original audio region changed.');
  }
  const proof=asset.provenance,lattice=c.decoderLattice,P=c.sourcePrefixFrames,N=c.totalSemanticFrames;
  const sourceProofMatches=value=>value?.source==='yue2_forward_continuation' && sameId(value.songId,expected.songId)
    && sameId(value.parentAssetId,source.assetId) && value.sourceSha256===source.sha256
    && sameOptionalUuid(value.sourceTakeId??null,source.takeId??null) && stableJson(value.sourceRegion)===stableJson({startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz});
  const full=await deps.getAsset(c.fullOutput.assetId),receipt=await deps.getAsset(c.receiptAssetId);
  if(asset.metadata?.kind!=='forward_continuation_suffix' || !sourceProofMatches(proof)
    || !Number.isSafeInteger(P) || P<25 || !Number.isSafeInteger(N) || N<=P
    || lattice?.startFrame!==1920*P || lattice.endFrame!==1920*N-64 || lattice.sampleCount!==verified.decodedSampleCount
    || lattice.sampleCount!==lattice.endFrame-lattice.startFrame || lattice.sampleRateHz!==verified.sampleRateHz || lattice.channels!==verified.channels
    || stableJson(proof.derivation)!==stableJson({fullOutputSha256:c.fullOutput.sha256,sourceStartFrame:lattice.startFrame,sourceEndFrame:lattice.endFrame,
      sampleRateHz:48000,channels:2,operation:'exact-pcm-frame-crop',decoderMapping:'start=1920*P,end=1920*N-64'})
    || !full || full.sha256!==c.fullOutput.sha256 || full.metadata?.kind!=='forward_continuation_full' || !sourceProofMatches(full.provenance)
    || exactDecodedAudioSampleCount(full.metadata,full.sampleRateHz)!==lattice.endFrame || full.sampleRateHz!==48000 || Number(full.channels)!==2
    || !receipt || receipt.sha256!==c.receiptSha256 || receipt.metadata?.kind!=='continuation_generation_receipt' || !sourceProofMatches(receipt.provenance)
    || !sameId(proof.jobId,full.provenance?.jobId) || !sameId(proof.jobId,receipt.provenance?.jobId))
    conflict('continuation_suffix_provenance_changed','The candidate must retain its exact verified forward suffix, full parent and immutable continuation receipt.');
  return {...placement,existingSuffix:existingContinuationSuffix(expected,current.currentRevision.document,placement.timelineStartFrame)};
}
function confirmedContinuationResult(saved,expected,reused) {
  const published=saved.publishedRevision,arrangement=published.document.arrangement,c=expected.continuation;
  if (!arrangement || !Array.isArray(arrangement.clips) || !Array.isArray(arrangement.tracks))
    conflict('conversation_audio_keep_integrity_failed','The historical continuation publication has no saved arrangement.');
  const adoptedOriginal=c.placement.status==='anchor_required' && c.plan ? findContinuationPlanOriginalPlacement({document:published.document,parentPlanId:c.plan.parentPlanId,stepId:c.plan.stepId,source:c.source}) : null;
  const timelineStartFrame=adoptedOriginal ? resolveContinuationPlacement({songId:expected.songId,revision:published,source:c.source,selectedClipId:adoptedOriginal.clip.id}).timelineStartFrame : Math.round(expected.timelineStartSeconds*arrangement.renderSampleRateHz);
  const existing=existingContinuationSuffix(expected,published.document,timelineStartFrame);
  const clip=existing?.clip??arrangement.clips.find(item=>sameId(item.id,expected.clipId));
  const track=existing?.track??arrangement.tracks.find(item=>sameId(item.id,expected.trackId));
  if(!clip||!track||!matchesSource(clip,expected)||clip.source.startSample!==0||clip.source.endSample!==c.output.decodedSampleCount
    ||clip.source.sampleRateHz!==c.output.sampleRateHz||clip.playbackRate!==1||clip.timelineStartFrame!==timelineStartFrame
    ||!existing&&(track.name!==expected.label||track.role!==expected.requestedRole||track.kind!=='native_track'||!sameId(clip.trackId,expected.trackId)))
    conflict('conversation_audio_keep_integrity_failed','The saved continuation receipt has no exact forward suffix placement.');
  let originalClip,originalTrack;
  if(c.placement.status==='ready') {
    originalClip=arrangement.clips.find(item=>sameId(item.id,c.placement.clipId));originalTrack=arrangement.tracks.find(item=>sameId(item.id,c.placement.trackId));
    if(!originalClip||!originalTrack||hashValue(originalClip)!==c.placement.sourceClipSha256||hashValue(originalTrack)!==c.placement.sourceTrackSha256)
      conflict('conversation_audio_keep_integrity_failed','The historical continuation receipt changed its original recording placement.');
  } else if(adoptedOriginal) { originalClip=adoptedOriginal.clip; originalTrack=adoptedOriginal.track;
  } else {
    const companion=continuationCompanion(expected,arrangement.renderSampleRateHz);
    originalClip=arrangement.clips.find(item=>sameId(item.id,companion.clip.id));originalTrack=arrangement.tracks.find(item=>sameId(item.id,companion.track.id));
    if(hashValue(originalClip??null)!==hashValue(companion.clip)||hashValue(originalTrack??null)!==hashValue(companion.track))
      conflict('conversation_audio_keep_integrity_failed','The historical continuation receipt is missing its exact original selection companion.');
  }
  const currentArrangement=saved.currentRevision?.document?.arrangement;
  const stillPresent=item=>currentArrangement?.clips.some(current=>sameId(current.id,item.id)&&hashValue(current)===hashValue(item));
  const trackStillPresent=item=>currentArrangement?.tracks.some(current=>sameId(current.id,item.id)&&hashValue(current)===hashValue(item));
  return {plan:saved,keptRevisionId:published.id,publication:saved.publication,reused,trackId:track.id,clipId:clip.id,
    originalClipId:originalClip.id,originalPlanPlacement:adoptedOriginal?.binding??null,sourcePreserved:true,acousticSeamVerified:false,existingPlanPlacement:existing?.binding??null,
    presentInCurrentRevision:Boolean(stillPresent(clip)&&stillPresent(originalClip)&&trackStillPresent(track)&&trackStillPresent(originalTrack))};
}

export function conversationAudioKeepIdentity({ songId, actionId, baseRevisionId, action, output }) {
  songId = requireUuid(songId, 'songId');
  actionId = requireUuid(actionId, 'actionId');
  baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId');
  if (!action || !sameId(action.songId, songId) || !sameId(action.id, actionId) || !sameId(action.baseRevisionId, baseRevisionId)) {
    conflict('conversation_action_changed', 'Keep must use the saved action and its original Song revision.');
  }
  const assetId = requireUuid(output?.assetId, 'output.assetId'), hash = sha256(output?.sha256);
  const derivative = output?.sourceKind === 'duration_bounded_derivative' || output?.derivationKind === 'duration_bounded_derivative';
  const estimated = output?.sourceKind === 'estimated_stem' && !derivative;
  if (!hash || !Array.isArray(output?.takeIds) || (!estimated && !output.takeIds.length) || output.takeIds.length > 32 || (estimated && output.takeIds.length)) {
    throw new HttpError(400, 'invalid_conversation_audio_keep', 'Keep requires the saved audio hash and exact generated take identities.');
  }
  const takeIds = [...new Set(output.takeIds.map(id => requireUuid(id, 'output.takeIds')))].sort();
  const timelineStartSeconds = action.timelineStartSeconds ?? 0, tempoBpm = action.tempoBpm ?? null;
  if (typeof timelineStartSeconds !== 'number' || !Number.isFinite(timelineStartSeconds) || timelineStartSeconds < 0 || timelineStartSeconds >= 86400
      || (tempoBpm !== null && (typeof tempoBpm !== 'number' || !Number.isFinite(tempoBpm) || tempoBpm < 1 || tempoBpm > 1000))) {
    throw new HttpError(400, 'invalid_conversation_audio_keep', 'Keep requires a bounded planned start and tempo.');
  }
  const requestedRole = plainText(action.requestedRole, 'action.requestedRole', 160);
  const label = plainText(action.label, 'action.label', 160, requestedRole ?? 'Generated part');
  const kind = plainText(action.kind, 'action.kind', 80);
  if (!kind) throw new HttpError(400, 'invalid_conversation_audio_keep', 'Keep requires the saved action kind.');
  const manifest = { schemaVersion: 1, action: { id: actionId, kind, label, requestedRole, timelineStartSeconds, tempoBpm, ...(action.planScope ? { planScope: action.planScope } : {}) }, source: { assetId, sha256: hash, takeIds, ...(derivative ? { sourceKind: 'duration_bounded_derivative', estimated: output.estimated === true, durationBoundarySha256: sha256Hex(stableJson(output.durationBoundary)) } : {}), ...(estimated ? { sourceKind: 'estimated_stem', sourceAssetId: requireUuid(output.sourceAssetId, 'output.sourceAssetId'), separationJobId: requireUuid(output.separationJobId, 'output.separationJobId') } : {}) } };
  const continuation = continuationKeepBinding(action, output);
  if (continuation) manifest.continuation = continuation;
  if(action.reinterpretation){
    if(!output.reinterpretation)conflict('reinterpretation_keep_changed','The saved derivative has no exact source and alternative linkage.');
    manifest.reinterpretation=structuredClone(output.reinterpretation);
  }
  const publication = createSongPlanPublication({ songId, operationId: actionId, baseRevisionId,
    candidateManifestHash: sha256Hex(stableJson(manifest)), purpose: continuation ? 'conversation_continuation_keep' : 'conversation_audio_keep' });
  return { songId, actionId, baseRevisionId, publication, ...manifest.action, ...manifest.source, ...(continuation ? { continuation } : {}),...(manifest.reinterpretation?{reinterpretation:manifest.reinterpretation}:{}),
    trackId: stableUuid(`conversation-audio-track:v1:${songId}:${actionId}`),
    clipId: stableUuid(`conversation-audio-clip:v1:${songId}:${actionId}`) };
}

function matchesSource(clip, expected) {
  return sameId(clip?.source?.assetId, expected.assetId) && sha256(clip.source.sha256) === expected.sha256
    && (expected.sourceKind === 'estimated_stem' ? clip.source.takeId === undefined : sameId(clip.source.takeId, expected.takeIds[0]));
}

function confirmedResult(saved, expected, reused) {
  const published = saved?.publishedRevision, receipt = saved?.publication;
  if (!published?.id || !sameId(receipt?.planRevisionId, published.id) || !sameId(receipt?.publicationId, expected.publication.publicationId)) {
    conflict('conversation_audio_keep_unconfirmed', 'Keep did not return its exact durable Song revision receipt. Recover this same action before retrying.');
  }
  if (expected.continuation) return confirmedContinuationResult(saved, expected, reused);
  const arrangement = published.document?.arrangement;
  const track = arrangement?.tracks.find(item => sameId(item.id, expected.trackId));
  const clip = arrangement?.clips.find(item => sameId(item.id, expected.clipId));
  if (!track || track.kind !== (expected.sourceKind === 'estimated_stem' || expected.estimated ? 'estimated_stem' : 'native_track') || track.name !== expected.label || track.role !== expected.requestedRole
      || !clip || !sameId(clip.trackId, expected.trackId) || !matchesSource(clip, expected)
      || clip.source.startSample !== 0 || clip.playbackRate !== 1
      || clip.timelineStartFrame !== Math.round(expected.timelineStartSeconds * arrangement.renderSampleRateHz)) {
    conflict('conversation_audio_keep_integrity_failed', 'The saved Keep receipt does not contain this exact generated part.');
  }
  if (expected.planScope && !published.document.planAudio?.bindings.some(binding => sameId(binding.actionId, expected.actionId)
      && sameId(binding.clipId, expected.clipId) && sameId(binding.assetId, expected.assetId) && binding.sha256 === expected.sha256
      && binding.occurrenceId === expected.planScope.occurrenceId && binding.scopeSha256 === expected.planScope.scopeSha256)) {
    conflict('conversation_audio_keep_integrity_failed', 'The saved recording is missing its exact Plan section binding.');
  }
  const currentClip = saved.currentRevision?.document?.arrangement?.clips.find(item => sameId(item.id, expected.clipId));
  return { plan: saved, keptRevisionId: published.id, publication: receipt, reused,
    trackId: expected.trackId, clipId: expected.clipId,
    presentInCurrentRevision: Boolean(currentClip && matchesSource(currentClip, expected)) };
}

/** Keep one already-generated candidate as an additive, Undo-able Song revision.
 * The caller supplies its persisted server-owned action/output, never a client
 * asset override. No generation, asset upload, source registration or waveform
 * processing occurs here. Publication is written atomically with the revision,
 * so an ACK retry after edits or Undo only observes the historical Keep.
 */
export async function keepConversationAudioCandidate(input, dependencies = {}) {
  const deps = { getSongPlan, getAsset, getSongTakeAudioSource, getSongAudioRegionSource, getAudioRegion, getSongPlanPublication, appendSongPlanRevision, getGenerationResult, ...dependencies };
  const expected = conversationAudioKeepIdentity(input), { songId, baseRevisionId, publication } = expected;
  // Recover first. A missing/stale source or a later Song revision cannot turn a
  // committed Keep into a fresh write, even if the action journal ACK was lost.
  const recovered = await deps.getSongPlanPublication({ songId, publication });
  if (recovered) return confirmedResult(recovered, expected, true);
  if (input.action.keptRevisionId) {
    conflict('conversation_audio_keep_receipt_missing', 'This action was already kept, but its exact publication receipt is unavailable. It cannot be added again.');
  }
  const current = await deps.getSongPlan(songId);
  if (!current?.currentRevision) throw new HttpError(404, 'not_found', 'The saved Song Plan was not found.');
  if (!sameId(current.songId, songId)) conflict('conversation_audio_keep_song_mismatch', 'The loaded Plan belongs to a different Song.');
  if (!sameId(current.currentRevision.id, baseRevisionId)) {
    conflict('stale_plan_revision', 'The Song changed after this candidate was planned. Keep cannot overwrite the newer revision.');
  }
  // Keep is independently callable after generation. Bind its unchanged saved
  // action to the exact raw base document, before validator normalization, just
  // as execution does. Historical publication recovery above remains read-only
  // and must not be blocked by later Song edits or Undo.
  if (sha256(input.action.sourceDocumentSha256) !== sha256Hex(stableJson(current.currentRevision.document))) {
    conflict('conversation_action_source_changed', 'The saved audio action no longer matches its exact source Song document. Nothing was changed.');
  }

  let originAction=input.action, originRevision=current.currentRevision;
  if(input.action.input?.type==='audio_plan_keep'){
    const origin=dependencies.audioPlanOrigin;
    const {bindAudioPlanOutput}=await import('./plan-audio-steps.mjs');
    const {readAudioPlanRevision}=await import('./plan-audio-step-publication.mjs');
    const state=current.currentRevision.document.audioPlan;
    const step=state?.stepStates.find(item=>item.stepId===input.action.input.stepId);
    if(!origin?.originalAction||!sameId(state?.planId,input.action.input.parentActionId)
        ||!sameId(origin.originalAction.songId,songId)||!sameId(step?.output?.childActionId,origin.originalAction.id)
        ||stableJson(bindAudioPlanOutput(origin.originalOutput,{childActionId:origin.originalAction.id}))!==stableJson(step.output)
        ||stableJson(origin.originalOutput)!==stableJson(input.output))conflict('audio_plan_keep_origin_changed','The placement must use its exact saved child output and original action.');
    const sourceRevision=await (dependencies.readAudioPlanRevision??readAudioPlanRevision)(songId,origin.originalAction.baseRevisionId);
    if(!sourceRevision||sha256Hex(stableJson(sourceRevision.document))!==origin.originalAction.sourceDocumentSha256)conflict('audio_plan_keep_origin_changed','The original audio action no longer resolves to its exact source revision.');
    originAction=origin.originalAction; originRevision=sourceRevision;
    const originalPlan=sourceRevision.document.audioPlan;
    if(expected.continuation && (!sameId(originalPlan?.planId,state.planId) || originalPlan.planSha256!==state.planSha256
      || hashValue(originalPlan.authority)!==hashValue(state.authority) || hashValue(originalPlan.plan)!==hashValue(state.plan)))
      conflict('audio_plan_keep_origin_changed','Continuation placement must retain the immutable Plan and authority that created its exact child.');
    if (expected.continuation && (stableJson(input.action.continuationPlacement) !== stableJson(originAction.continuationPlacement)
      || stableJson(input.action.source) !== stableJson(originAction.source))) conflict('audio_plan_keep_origin_changed','Continuation must retain its original child source and endpoint proof.');
  } else if(dependencies.audioPlanOrigin)conflict('audio_plan_keep_origin_changed','Audio Plan origin proof is scoped to its private checkpoint placement.');

  assertFullScoreReinterpretationExperiment(originAction);
  if(originAction.reinterpretation){
    assertReinterpretationGeneration(originAction);
    const {outputDerivation,...proof}=input.output.reinterpretation??{};
    if(hashValue(proof)!==hashValue(originAction.reinterpretation))conflict('reinterpretation_keep_changed','The selected recording and original source-derived request differ.');
    const selected=selectReinterpretationDraft(current.currentRevision.document,{draftId:proof.draftId,materialSha256:proof.materialSha256});
    if(hashValue(selected.document)!==proof.generationViewSha256)conflict('reinterpretation_keep_changed','The saved alternative changed before Keep.');
    const result=await deps.getGenerationResult(proof.generationId),generated=result?.generation;
    const original=outputDerivation?input.output.durationBoundary?.parent:input.output;
    if(!sameId(generated?.id,proof.generationId)||!sameId(generated.songId,songId)||generated.status!=='succeeded'||generated.requestHash!==proof.generationRequestSha256
      ||!original||!result.takes?.some(take=>sameId(take.audio?.id,original.assetId)&&take.audio.sha256===original.sha256&&original.takeIds?.some(id=>sameId(id,take.id))))
      conflict('reinterpretation_keep_changed','The saved audio is not the successful exact source-derived generation.');
    if(outputDerivation&&(outputDerivation.boundaryRequestSha256!==hashValue(input.output.durationBoundary)
      ||!sameId(outputDerivation.generationId,stableUuid(`requested-duration-boundary-v1:${originAction.id}:${outputDerivation.boundaryRequestSha256}`))
      ||hashValue(input.output.durationBoundary.musicalContext?.reinterpretation)!==hashValue(proof)))conflict('reinterpretation_keep_changed','The bounded output lost its retained native parent receipt.');
  }

  const asset = await deps.getAsset(expected.assetId);
  const sampleRateHz = Number(asset?.sampleRateHz);
  const stem = expected.sourceKind === 'estimated_stem' ? await deps.getSongAudioRegionSource(songId, expected.assetId) : null;
  const decodedSampleCount = stem ? Number(stem.sampleCount) : exactDecodedAudioSampleCount(asset?.metadata, sampleRateHz);
  if (expected.sourceKind === 'estimated_stem' && (!stem || stem.role !== 'estimated_stem' || stem.asset?.sha256 !== expected.sha256
      || stem.decodeSampleRateHz !== sampleRateHz || !Number.isSafeInteger(decodedSampleCount) || decodedSampleCount < 1
      || !sameId(asset?.provenance?.songId, songId) || !sameId(asset?.provenance?.sourceAssetId, expected.sourceAssetId)
      || !sameId(asset?.provenance?.jobId, expected.separationJobId))) conflict('conversation_audio_source_changed', 'The estimated stem must retain its exact same-Song source, separation and decoded frame evidence.');
  if (!asset || !sameId(asset.id, expected.assetId) || sha256(asset.sha256) !== expected.sha256
      || !['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'].includes(String(asset.contentType).toLowerCase())
      || asset.metadata?.role !== (expected.sourceKind === 'estimated_stem' ? 'estimated_stem' : 'generated_audio') || decodedSampleCount === null
      || !Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768000
      || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1
      || !Number.isSafeInteger(Number(asset.channels)) || Number(asset.channels) < 1) {
    conflict('conversation_audio_source_changed', 'The candidate needs its exact saved generated WAV and verified decoded frame count.');
  }
  const verified = { sampleRateHz, decodedSampleCount, byteCount: asset.byteCount, channels: Number(asset.channels) };
  if (!expected.continuation && audioDurationBoundary(input.action, verified)?.exceeded) conflict('conversation_audio_duration_exceeded', 'The raw candidate exceeds the requested maximum. Continue the saved action to create its bounded derivative before Keep.');
  if (expected.sourceKind === 'duration_bounded_derivative') {
    const boundary = input.output.durationBoundary, parent = boundary?.parent;
    const savedParent = parent && await deps.getSongAudioRegionSource(songId, parent.assetId);
    if (!boundary || boundary.actionId !== originAction.id || boundary.songId !== songId
        || boundary.baseRevisionId !== originAction.baseRevisionId || boundary.sourceDocumentSha256 !== originAction.sourceDocumentSha256
        || asset.provenance?.source !== 'requested-duration-boundary-v1'
        || asset.provenance.requestSha256 !== expected.durationBoundarySha256
        || !sameId(asset.provenance.parentAssetId, parent?.assetId) || asset.provenance.parentSha256 !== parent?.sha256
        || savedParent?.asset?.sha256 !== parent?.sha256 || savedParent?.sampleCount !== parent?.decodedSampleCount
        || boundary.boundary.maximumFrames !== decodedSampleCount || boundary.boundary.sampleRateHz !== sampleRateHz
        || boundary.parent.estimated !== expected.estimated || asset.metadata?.estimated !== expected.estimated) {
      conflict('conversation_audio_duration_provenance_changed', 'The bounded candidate must retain its exact request, raw parent, estimated-source category and frame receipt.');
    }
  }
  for (const [key, value] of Object.entries(verified)) {
    if (input.output[key] !== undefined && input.output[key] !== value) {
      conflict('conversation_audio_source_changed', `The saved candidate ${key} no longer matches its audio asset.`);
    }
  }
  if (expected.sourceKind === 'duration_bounded_derivative' && expected.estimated) {
    await registerDurationBoundaryEstimate(originAction, input.output, deps);
  }
  for (const takeId of expected.takeIds) {
    const take = await deps.getSongTakeAudioSource(songId, takeId);
    if (!take || !sameId(take.takeId, takeId) || !sameId(take.asset?.id, expected.assetId)
        || sha256(take.asset?.sha256) !== expected.sha256
        || exactDecodedAudioSampleCount(take.asset?.metadata, take.asset?.sampleRateHz) !== decodedSampleCount
        || Number(take.asset.sampleRateHz) !== sampleRateHz) {
      conflict('conversation_audio_take_changed', 'The saved take must resolve to this exact generated audio in the same Song.');
    }
  }

  const continuation = expected.continuation ? await verifyContinuationKeepSource({input,expected,originAction,originRevision,current,asset,verified,deps}) : null;

  const before = validateSongPlanDocument(current.currentRevision.document), document = structuredClone(before);
  document.arrangement ??= { schemaVersion: 1, id: stableUuid(`conversation-audio-arrangement:v1:${songId}`), renderSampleRateHz: continuation?.renderSampleRateHz ?? sampleRateHz,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960,
      tempoMap: expected.tempoBpm === null ? [] : [{ tick: 0, bpm: expected.tempoBpm }], meterMap: [], alignmentState: 'planned' }, tracks: [], clips: [] };
  const arrangement = document.arrangement;
  const track = { id: expected.trackId, name: expected.label, kind: expected.sourceKind === 'estimated_stem' || expected.estimated ? 'estimated_stem' : 'native_track', role: expected.requestedRole,
    muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
  const clip = { id: expected.clipId, trackId: expected.trackId,
    source: { assetId: expected.assetId, sha256: expected.sha256, ...(expected.takeIds.length ? { takeId: expected.takeIds[0] } : {}), sampleRateHz, startSample: 0, endSample: decodedSampleCount },
    timelineStartFrame: continuation?.timelineStartFrame ?? Math.round(expected.timelineStartSeconds * arrangement.renderSampleRateHz),
    muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: ['source'] };
  if (continuation?.companion) {
    if (arrangement.tracks.some(item=>sameId(item.id,continuation.companion.track.id)) || arrangement.clips.some(item=>sameId(item.id,continuation.companion.clip.id)))
      conflict('continuation_source_placement_changed','The original companion placement identity is already in use.');
    arrangement.tracks.push(continuation.companion.track); arrangement.clips.push(continuation.companion.clip);
  }
  let keptClip=clip;
  if (continuation?.existingSuffix) keptClip=continuation.existingSuffix.clip;
  else {
    const priorTrack = arrangement.tracks.find(item => sameId(item.id, track.id));
    const priorClip = arrangement.clips.find(item => sameId(item.id, clip.id));
    if (priorTrack || priorClip) {
      const matches = stableJson(priorTrack ?? null) === stableJson(track) && stableJson(priorClip ?? null) === stableJson(clip);
      conflict(matches ? 'conversation_audio_keep_receipt_missing' : 'conversation_audio_keep_identity_conflict',
        matches ? 'This exact part is already present without its Keep receipt. Recover its saved action; it cannot be added twice.'
          : 'This action identity already belongs to a different saved track or clip.');
    }
    arrangement.tracks.push(track); arrangement.clips.push(clip);
  }
  linkKeptPlanAudition(document, input.action, keptClip);
  supersedeAppliedProduction(before, document, { baseRevisionId });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  const candidate = validateSongPlanDocument(document);
  assertSongRevisionPreservation(before, candidate);
  const continuationSourceGuard=continuation ? Object.freeze(structuredClone(expected.continuation.source)) : null;
  const beforeWrite=continuation ? async ({tx,Sql,currentPlan}) => {
    if(!sameId(currentPlan?.currentRevision?.id,baseRevisionId) || hashValue(currentPlan.currentRevision.document)!==expected.continuation.sourceDocumentSha256)
      conflict('continuation_source_placement_changed','The continuation source checkpoint changed before its atomic publication.');
    const lockedPlacement=continuationPlacementForRevision(expected,currentPlan.currentRevision);
    const lockedSuffix=existingContinuationSuffix(expected,currentPlan.currentRevision.document,lockedPlacement.timelineStartFrame);
    if(hashValue(lockedPlacement.originalPlanPlacement?.binding??null)!==hashValue(continuation.originalPlanPlacement?.binding??null)
      ||hashValue(lockedSuffix?.binding??null)!==hashValue(continuation.existingSuffix?.binding??null))
      conflict('continuation_plan_placement_changed','The exact continuation Plan placements changed before publication.');
    const assertSource=dependencies.assertMusicalSourceInTransaction ?? (await import('./plan-audio-step-publication.mjs')).assertMusicalSourceInTransaction;
    await assertSource({tx,Sql,songId,source:continuationSourceGuard});
  } : null;
  const saved = await deps.appendSongPlanRevision({ songId, baseRevisionId, document: candidate, origin: 'user_edit',
    summary: `${continuation ? 'Kept recording continuation' : 'Kept generated part'}: ${expected.label}`, restoreFromRevisionId: null }, { publication, ...(beforeWrite ? {beforeWrite} : {}) });
  if (saved?.stale) {
    // Another Keep may have won after our initial receipt read. Observe its
    // transaction before calling this a stale result; never silently rebase.
    const won = await deps.getSongPlanPublication({ songId, publication });
    if (won) return confirmedResult(won, expected, true);
    conflict('stale_plan_revision', 'The Song changed before this generated part could be kept.');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) {
    conflict('conversation_audio_source_changed', 'A saved asset, decoded range or Song reference changed before Keep.', saved.invalidPlanAsset ?? saved.invalidPlanContext);
  }
  if (!saved || saved.missingPlan) throw new HttpError(404, 'not_found', 'The saved Song Plan was not found.');
  return confirmedResult(saved, expected, Boolean(saved.reused));
}

/** Read-only historical receipt verification, also used by ordinary reopen. */
export { confirmedResult as observeConversationAudioKeepPublication };
