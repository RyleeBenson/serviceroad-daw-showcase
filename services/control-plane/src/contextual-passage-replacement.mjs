import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { linkKeptPlanAudition } from './plan-audition-state.mjs';
import { compileContextualPartAction, readContextualPartAction, startContextualPartAction } from './contextual-part-realization.mjs';
import { readConversationContextualPreparation, startConversationContextualPreparation } from './conversation-contextual-preparation.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { getAsset, getSongTakeAudioSource, exactDecodedAudioSampleCount } from './repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { RECORDED_PASSAGE_VERSION, compileRecordedPassageScope, buildRecordedPassageCandidate,
  observeRecordedPassagePublication, keepRecordedPassageCandidate } from './recorded-passage-replacement.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const fail = (code, message) => { throw new HttpError(409, code, message); };

/** General interval authority and Song publication; musical generation still
 * uses the installed, honestly bounded source-score drums/bass adapter. */
export function compileContextualPassageReplacement({ raw, action, revision, audioContext, song, references = [], request }) {
  const role = raw.requestedRole?.trim().toLowerCase();
  if (!['drums', 'bass'].includes(role)) fail('recorded_passage_generator_unsupported', 'New contextual passage generation currently supports drums or bass. The installed generator has no verified arbitrary-instrument masked rewrite; a source splice alone cannot supply that musical capability.');
  if (raw.targetTempoBpm !== null || (raw.pitchSemitones ?? 0) !== 0 || raw.instrumental !== true || raw.lyrics !== null) fail('recorded_passage_unrelated_change', 'This scoped instrumental replacement cannot hide a tempo, pitch or lyric change.');
  const scope = compileRecordedPassageScope({ replacement: raw.passageReplacement, revision, audioContext, requestedRole: role });
  if (action.planScope) {
    const start = Math.round(action.planScope.startSeconds * scope.renderSampleRateHz);
    const end = Math.round((action.planScope.startSeconds + action.planScope.durationSeconds) * scope.renderSampleRateHz);
    if (scope.timelineStartFrame < start || scope.timelineEndFrame > end) fail('recorded_passage_plan_scope_changed', 'The selected recording interval lies outside the explicitly selected planned section. Neither boundary was silently clipped or rebased.');
    scope.plannedOccurrence = clone(action.planScope);
    scope.plannedOccurrenceAcousticAlignmentVerified = false;
  }
  const guideId = requireUuid(raw.sourceAssetId, 'sourceAssetId');
  const source = audioContext.sources?.find(item => same(item.id, guideId));
  const kept = audioContext.keptRecordings?.find(item => same(item.assetId, guideId));
  if (!source && !kept) fail('recorded_passage_context_missing', 'Choose a real saved melodic context recording from this Song before generating a different performance.');
  const region = raw.sourceRegionId == null ? null : audioContext.regions?.find(item => same(item.id, raw.sourceRegionId) && same(item.sourceAssetId, guideId));
  if (raw.sourceRegionId != null && !region) fail('recorded_passage_context_changed', 'The selected musical context region does not belong to its recording.');
  const guideFrames = region ? region.endSample - region.startSample : source?.sampleCount ?? (kept?.endSample - kept?.startSample);
  const guideRate = region?.sampleRateHz ?? source?.sampleRateHz ?? kept?.sampleRateHz;
  // Plan scope places the replacement, not its separate melodic context.
  const guideAnchorSeconds = raw.timelineStartSeconds ?? 0;
  const guideStartFrame = Math.round(guideAnchorSeconds * scope.renderSampleRateHz);
  const guideEndFrame = guideStartFrame + Math.round(guideFrames * scope.renderSampleRateHz / guideRate);
  if (scope.timelineStartFrame < guideStartFrame || scope.timelineEndFrame > guideEndFrame) fail('recorded_passage_context_does_not_cover', 'The selected musical context does not cover the complete replacement interval at its saved timeline position.');
  // The current audio selection authorizes the target above. The separately
  // identified context source is then resolved within the same trusted catalog;
  // it is not substituted for the selected target or treated as a target crop.
  const guideContext = { ...audioContext, selectedContext: raw.sourceRegionId ? { kind: 'audio_region', id: raw.sourceRegionId } : { kind: 'audio_asset', id: guideId } };
  const childId = stableUuid(`recorded-passage-contextual-child:${action.id}`);
  const childBase = { ...clone(action), id: childId, idempotencyKey: `recorded-passage-child:${action.id}`,
    kind: 'generate_contextual_part', label: `${role} replacement candidate`.slice(0, 160), requestedRole: role, timelineStartSeconds: guideAnchorSeconds, input: null };
  // The child never publishes a separate Keep or a duplicate Plan association.
  delete childBase.planScope;
  const childRaw = { ...clone(raw), kind: 'generate_contextual_part', passageReplacement: null, requestedRole: role };
  let child;
  try { child = compileContextualPartAction({ raw: childRaw, action: childBase, revision, audioContext: guideContext, references, song }); }
  catch (error) {
    if (!['conversation_source_unavailable', 'conversation_transcription_required'].includes(error.code)) throw error;
    if (kept && kept.startSample !== 0 && !raw.sourceRegionId) fail('recorded_passage_context_crop_required', 'Select the exact kept context recording crop before preparing its transcription.');
    if (typeof raw.style !== 'string' || !raw.style.trim() || raw.style.length > 650) fail('recorded_passage_direction_invalid', 'Use a bounded musical direction for the changed performance.');
    const { planOccurrenceId: parentOccurrenceId, ...childRequest } = clone(request);
    childRequest.message = `Internal child task for a retained passage replacement: return generate_contextual_part for ${role}, not replace_recorded_passage and not an arrangement edit. Use the complete saved melodic context and its full beat extent. The parent alone will place the corresponding excerpt in the selected interval; do not shorten the source score to that interval. Owner request, preserved verbatim:\n${request.message}`;
    child = { ...childBase, input: { type: 'contextual_part', preparation: true, sourceAssetId: guideId, sourceRegionId: raw.sourceRegionId,
      takeId: kept?.takeId ?? null, expectedSourceSha256: (source ?? kept).sha256, contextReferenceId: raw.contextReferenceId,
      raw: childRaw, ownerRequest: { ...childRequest, requestKey: childBase.idempotencyKey },
      parentRequest: { message: request.message, planOccurrenceId: parentOccurrenceId ?? null, actionId: action.id },
      song: { id: song.id, projectId: song.projectId, name: song.name } }, stage: 'source_preparation', limitations: [] };
  }
  return { ...action, kind: 'replace_recorded_passage', requestedRole: role,
    source: { assetId: scope.sourceAssetId, sha256: scope.sourceSha256, sampleRateHz: scope.originalClip.source.sampleRateHz,
      startSample: scope.sourceStartSample, endSample: scope.sourceEndSample, regionId: null },
    timelineStartSeconds: scope.timelineStartFrame / scope.renderSampleRateHz,
    durationSeconds: (scope.timelineEndFrame - scope.timelineStartFrame) / scope.renderSampleRateHz,
    input: { type: 'recorded_passage_replacement', version: RECORDED_PASSAGE_VERSION, scope, scopeSha256: hash(scope),
      beforeDocument: clone(revision.document), childAction: child, childActionSha256: hash(child) },
    realizationContext: { version: RECORDED_PASSAGE_VERSION, operation: 'new_contextual_performance_then_exact_interval_arrangement_replacement',
      targetSourceSha256: scope.sourceSha256, targetClipId: scope.clipId, musicalContextAssetId: guideId, childActionId: childId,
      outsideKeptAudioRegenerated: false, unusedCandidateAudioRetained: true, maskedNeuralInpainting: false, autoPublish: false },
    stage: 'replacement_generation', limitations: [
      'The new drums or bass are generated using real saved melodic score context, then estimated by separation. This is not native masked audio editing.',
      'Only the explicit selected interval will use the corresponding excerpt of the new part. The full generated candidate remains saved; excerpt placement does not prove exact musical duration or phrase-ending adherence.',
      'The old clip is retained and only that clip is muted when Replace is chosen. Its original asset and unchanged prefix/suffix ranges remain on the original track; other clips and tracks are preserved.',
      'No source identity lock is removed. Exact-master-PCM or explicit mute protection requires its existing separate protection change.',
      'The replacement preserves source samples, timing, levels and outside fades structurally. Final master PCM equality has not been measured; transition clicks, leakage, groove and musical fit require listening.',
      'This increment creates contextual drums/bass replacements. It does not provide arbitrary-instrument inpainting, creative multisource remix or guaranteed percussion-note control.'
    ] };
}

const defaults = { readConversationContextualPreparation, startConversationContextualPreparation, readContextualPartAction, startContextualPartAction,
  getSongPlan, getAsset, getSongTakeAudioSource, getSongAudioRegionSource, buildRecordedPassageCandidate,
  observeRecordedPassagePublication, keepRecordedPassageCandidate, linkPlanAudition: linkKeptPlanAudition };
function validateOuter(action) {
  if (action?.kind !== 'replace_recorded_passage' || action.input?.type !== 'recorded_passage_replacement'
      || action.input.version !== RECORDED_PASSAGE_VERSION || action.input.childAction?.input?.type !== 'contextual_part'
      || !same(action.input.childAction.id, stableUuid(`recorded-passage-contextual-child:${action.id}`))
      || !same(action.input.childAction.songId, action.songId) || !same(action.input.childAction.baseRevisionId, action.baseRevisionId)
      || action.input.childAction.sourceDocumentSha256 !== action.sourceDocumentSha256
      || hash(action.input.childAction) !== action.input.childActionSha256 || hash(action.input.scope) !== action.input.scopeSha256
      || hash(action.input.beforeDocument) !== action.sourceDocumentSha256) fail('recorded_passage_action_changed', 'The replacement request or its exact contextual child changed.');
}
async function assertTargetCurrent(action, deps) {
  const current = (await deps.getSongPlan(action.songId))?.currentRevision;
  if (!same(current?.id, action.baseRevisionId) || hash(current.document) !== action.sourceDocumentSha256) fail('stale_plan_revision', 'The Song changed after this exact replacement request. Saved intermediate music is retained; no newer work was replaced.');
  const original = action.input.scope.originalClip;
  const source = await deps.getSongAudioRegionSource(action.songId, original.source.assetId);
  let asset = source?.asset, rate = source?.decodeSampleRateHz, count = source?.sampleCount;
  if (!source && original.source.takeId) {
    const take = await deps.getSongTakeAudioSource(action.songId, original.source.takeId);
    asset = take?.asset; rate = Number(asset?.sampleRateHz); count = exactDecodedAudioSampleCount(asset?.metadata, rate);
  }
  if (source?.role === 'estimated_stem' && asset?.metadata?.stemName !== action.requestedRole) fail('recorded_passage_target_role_changed', 'The selected estimated part does not match the requested drum or bass target.');
  if (!asset || !same(asset.id, original.source.assetId) || asset.sha256 !== original.source.sha256
      || rate !== original.source.sampleRateHz || !Number.isSafeInteger(count) || count < original.source.endSample) fail('recorded_passage_target_source_changed', 'The original target recording no longer has its exact same-Song identity and complete decoded extent.');
}
async function resolvedChild(action, deps, start = false) {
  let childAction = action.input.childAction;
  if (childAction.input.preparation) {
    const preparation = start ? await deps.startConversationContextualPreparation(childAction, { explicitContinue: deps.explicitContinue === true }) : await deps.readConversationContextualPreparation(childAction);
    if (!preparation.compiledAction) return { state: { ...preparation, childActionId: childAction.id } };
    childAction = preparation.compiledAction;
    if (!same(childAction.id, action.input.childAction.id) || !same(childAction.songId, action.songId)
        || !same(childAction.baseRevisionId, action.baseRevisionId) || childAction.sourceDocumentSha256 !== action.sourceDocumentSha256) fail('recorded_passage_child_changed', 'The prepared contextual child changed its Song or source revision.');
  }
  return { childAction };
}
async function prepareCandidate(action, deps) {
  validateOuter(action);
  const resolved = await resolvedChild(action, deps);
  if (!resolved.childAction) return resolved;
  const childAction = resolved.childAction;
  const state = await deps.readContextualPartAction({ action: childAction });
  if (state.status !== 'succeeded') return { state: { ...state, ...(state.requiresAdvance ? { canContinue: true } : {}), childActionId: childAction.id } };
  try {
    const candidate = deps.buildRecordedPassageCandidate({ action, childAction, output: state.output }, { linkPlanAudition: deps.linkPlanAudition });
    return { childAction, candidate, output: state.output };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { state: { status: 'blocked', stage: 'replacement_candidate_retained', blocker: error.message,
      retainedCandidate: state.output, childActionId: childAction.id, musicalAdherence: 'unreviewed' } };
  }
}
export async function readContextualPassageReplacement({ action }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, prepared = await prepareCandidate(action, deps);
  if (prepared.state) return prepared.state;
  const { candidate, output } = prepared;
  const saved = await deps.observeRecordedPassagePublication({ action, candidate });
  return { status: saved?.status ?? 'succeeded', stage: 'replacement_ready', provisional: true,
    ...(saved ? { keptRevisionId: saved.keptRevisionId, presentInCurrentRevision: saved.presentInCurrentRevision } : {}),
    output, replacement: { clipId: action.input.scope.clipId, timelineStartFrame: action.input.scope.timelineStartFrame,
      timelineEndFrame: action.input.scope.timelineEndFrame, sampleRateHz: action.input.scope.renderSampleRateHz,
      candidateExcerpt: candidate.receipt.selectedCandidateExcerpt, preservation: candidate.receipt.outsideSelection, receipt: candidate.receipt },
    musicalAdherence: 'unreviewed', ownerAccepted: false, limitations: clone(action.limitations) };
}
export async function startContextualPassageReplacement({ action, notifyWorker, explicitContinue = false }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies, explicitContinue };
  validateOuter(action);
  const observed = await readContextualPassageReplacement({ action }, deps);
  if (['succeeded', 'kept', 'blocked', 'failed', 'cancelled', 'outcome_unknown'].includes(observed.status)
      && !(explicitContinue && observed.status === 'blocked' && observed.canContinue === true && observed.sourceDurationRecovery)) return observed;
  await assertTargetCurrent(action, deps);
  const resolved = await resolvedChild(action, deps, true);
  if (!resolved.childAction) return resolved.state;
  await deps.startContextualPartAction({ action: resolved.childAction, notifyWorker });
  return readContextualPassageReplacement({ action }, deps);
}
export async function keepContextualPassageReplacement({ action }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, prepared = await prepareCandidate(action, deps);
  if (!prepared.candidate) fail('recorded_passage_not_ready', prepared.state?.blocker || 'The complete contextual candidate and exact replacement interval are not ready.');
  return deps.keepRecordedPassageCandidate({ action, candidate: prepared.candidate });
}
