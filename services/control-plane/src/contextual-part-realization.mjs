import { HttpError, rendererRequest, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { selectConversationTranscription } from './conversation-source-context.mjs';
import { assessRendererCapabilities } from './renderer-snapshot.mjs';
import { config } from './config.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { persistWithQueueWake } from './queue-wake.mjs';
import { createGeneration, getGenerationResult, getAsset } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { addSavedTakeAudioSource } from './audio-api.mjs';
import { dispatchStemRoute, waitForStemSeparation } from './stem-api.mjs';
import { stemCapability, STEM_NAMES, STEM_MODEL } from './stem-runtime.mjs';
import { getSavedStemRegistration } from './stem-registration-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { readContextualSeparationStage, startContextualSeparationStage, reconcileCompletedSeparationStage } from './contextual-part-stage.mjs';
import { measureContextualAudioTiming } from './contextual-audio-timing.mjs';

export const CONTEXTUAL_PART_VERSION = 'transcription-context-yue2-estimated-part-v1';
const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const reject = (code, message) => { throw new HttpError(409, code, message); };
const seconds = rational => rational.n / rational.d;
const clone = value => structuredClone(value);

/** The native ABC Q is a symbolic global tempo, not proof that unchanged
 * source PCM has a constant measured BPM. A conflict remains a required musical
 * choice; never fix it by rewriting Q, retiming audio, or dropping owner intent. */
export function contextualPartTempoConflict({ requestedTempoBpm, sourceNotationTempoBpm, referenceId = null, referenceContentHash = null, projection = null }) {
  const tempoConflict = { requestedTempoBpm, sourceNotationTempoBpm,
    notationTempoMeaning: 'global_symbolic_projection_of_source_interpretation',
    sourceTempoMeasured: false, exactAudioTimingEstablished: false,
    referenceId, referenceContentHash,
    sourceProjection: projection ? structuredClone(projection) : null,
    sourceAudioModified: false, conditioningNotationModified: false,
    resolution: 'review_source_timing_then_request_interpretation_tempo_or_explicit_separate_retiming' };
  return new HttpError(409, 'contextual_part_tempo_changed',
    `Requested ${requestedTempoBpm} BPM conflicts with the saved source notation at ${sourceNotationTempoBpm} BPM. `
    + 'The notation tempo is an inferred global projection, not verified constant audio tempo. '
    + (projection?.notationLeadingQuarterNotes && !/^0(?:\/1)?$/.test(String(projection.notationLeadingQuarterNotes))
      ? `The notation also includes ${projection.notationLeadingQuarterNotes} quarter-notes of leading serializer padding. ` : '')
    + 'Review its timing, then request accompaniment at that interpretation tempo or deliberately resolve the timing difference. '
    + 'The original recording and saved transcription are unchanged; no part generation was started by this compilation.',
    { tempoConflict });
}

function nativeScore(abc, label) {
  const checked = validateNativeYue2Abc(abc);
  if (checked.status !== 'validated') reject('contextual_part_notation_unsupported', `${label}: ${checked.reason}`);
  if (!checked.voices.Ins.soundingNotes || checked.voices.Vocal.soundingNotes) {
    reject('contextual_part_notation_unsupported', `${label} must contain one instrumental melody and resting Vocal notation. No source voice is silently dropped or relabeled.`);
  }
  return checked;
}

/** The author's transcription names its lead lane Vocal even for an instrumental
 * recording. The documented instrumental mapping may move that sole melody to
 * Ins. It keeps every pitch/duration and Vocal harmony; it never merges two
 * sounding lanes or drops the second melody to make a request fit. */
export function instrumentalSource(abc) {
  const checked = validateNativeYue2Abc(abc);
  if (checked.status !== 'validated' || !checked.voices.Vocal.soundingNotes) return { abc, mapping: 'unchanged' };
  if (checked.voices.Ins.soundingNotes) reject('contextual_part_source_polyphony', 'The source interpretation has two sounding melody lanes. Choose or prepare the intended instrumental melody explicitly; neither lane was silently discarded.');
  // Normalize only this explicit derived mapping; unchanged passthrough and
  // the retained raw source keep their original bytes and hashes.
  const lines = abc.replace(/\r\n/g, '\n').split('\n'), output = [];
  const blockBoundary = line => line === undefined || line === '' || /^(V:|% )/.test(line);
  for (let i = 0; i < lines.length;) {
    if (lines[i] !== 'V: Vocal') { output.push(lines[i++]); continue; }
    const vocal = [];
    for (i++; i < lines.length && !blockBoundary(lines[i]); i++) vocal.push(lines[i]);
    if (lines[i] !== 'V: Ins') reject('contextual_part_notation_unsupported', 'The source native voice blocks could not be mapped safely.');
    // Read the complete paired resting lane, whose physical wrapping may differ.
    // Validation already proves its key/meter/time grid equals the Vocal lane.
    i++;
    while (i < lines.length && !blockBoundary(lines[i])) i++;
    const rest = vocal.map(line => /^(M|K):/.test(line) ? line : line.replace(/"[^"\n]*"|\[K:[^\]\n]+\]|(?:\^\^|__|\^|_|=)?[A-Ga-g][,']*[0-9]*-?/g, token => {
      if (token.startsWith('"') || token.startsWith('[')) return token;
      return `z${token.match(/([0-9]+)-?$/)?.[1] ?? ''}`;
    }));
    // Copy every melody line and directive into Ins. Keep quoted harmony only
    // in Vocal; raw source notation remains unchanged outside this derived input.
    output.push('V: Vocal', ...rest, 'V: Ins', ...vocal.map(line => line.replace(/"[^"\n]*"/g, '')));
  }
  const mapped = output.join('\n'); nativeScore(mapped, 'The instrumental source mapping');
  return { abc: mapped, mapping: 'sole_source_Vocal_melody_moved_to_Ins_all_pitches_and_durations_retained' };
}

/** Existing renderer-policy estimate over the entire unshortened native ABC,
 * lyrics, style and semantic output allowance. This is not tokenizer proof. */
export function contextualConditioningAdmission({abc,raw,maximumDurationSeconds,enforce=true}) {
  const instrumental=instrumentalSource(abc),score=nativeScore(instrumental.abc,'The contextual conditioning');
  const role=raw.requestedRole.trim().toLowerCase(),durationSeconds=seconds(score.nominalDurationSeconds);
  const style=`${raw.style}\n${role === 'drums' ? 'Create distinctive drums accompanying the supplied instrumental melody. The melody is musical context; the new drum estimate will be extracted.' : 'The supplied instrumental melody is the newly composed independent bass line. Make it clearly audible as bass; its score was composed against the saved guitar.'} Instrumental, no vocals. Target tempo ${score.initialBpm} BPM.`;
  const maxTokens=Math.max(1,Math.floor(Math.min(durationSeconds,maximumDurationSeconds)*25));
  const request={lyrics:'[Instrumental]',options:{style,cot:'full',semantic_min_tokens:Math.max(0,maxTokens-26),semantic_max_tokens:maxTokens,abc:instrumental.abc}};
  const admission=contextualRequestAdmission(request,{enforce});
  return {style,maxTokens,admission};
}

export function contextualRequestAdmission(request,{enforce=true}={}) {
  if(request?.options?.cot!=='full'||typeof request.options.abc!=='string')throw new HttpError(409,'contextual_part_context_budget_exceeded','The retained contextual request does not match the full supplied-ABC context contract.');
  const report=assessRendererCapabilities(request);
  const fullCotInstruction='Generate a chord-annotated ABC transcription, then generate music with codec tokens from the given conditions.';
  const requestText=fullCotInstruction+'\n[Tags]\n'+request.options.style+'\n[Lyrics]\n'+request.lyrics+'\n';
  const conservativeTextAndMarkerTokens=Buffer.byteLength(requestText,'utf8')+Buffer.byteLength(request.options.abc,'utf8')+4;
  const conservativeTotalContextReservationTokens=conservativeTextAndMarkerTokens+request.options.semantic_max_tokens;
  const admission={policy:'existing-renderer-context-estimate-v1',contextTokens:report.outputBudget.contextTokens,
    estimatedInputTokens:report.outputBudget.estimatedInputTokens,semanticOutputReserveTokens:report.outputBudget.semanticOutputReserveTokens,
    estimatedAbcPlannerReserveTokens:report.outputBudget.estimatedAbcPlannerReserveTokens,
    estimatedTotalContextReservationTokens:report.outputBudget.estimatedTotalContextReservationTokens,
    estimatedContextExceeds:report.outputBudget.estimatedContextExceeds,abcUtf8Bytes:Buffer.byteLength(request.options.abc,'utf8'),
    conservativeTextAndMarkerTokens,conservativeTotalContextReservationTokens,conservativeContextExceeds:conservativeTotalContextReservationTokens>report.outputBudget.contextTokens,
    contextPolicyEvidence:'Pinned renderer receipt reports 24576 context tokens and accepted supplied L:1/32. Full-cot prefix and four markers are from the documented source contract; source identity is not a live runtime attestation.',
    conservativeTokenBound:'UTF8 byte count bounds the documented byte-BPE text token count; four explicit prefix markers and the entire semantic output maximum are reserved.',
    completeTextPreserved:true,tokenizerCalibrated:false,exactRuntimeFitVerified:false,note:report.outputBudget.contextFitNote};
  if(enforce&&(admission.estimatedContextExceeds!==false||admission.conservativeContextExceeds))throw new HttpError(409,'contextual_part_context_budget_exceeded',
    'The complete contextual notation, musical direction and output allowance exceed the renderer context admission bound. No notes or prompt text were shortened.',{conditioningDiagnostics:{version:'contextual-renderer-admission-v1',code:'context_budget_exceeded',rendererAdmission:admission}});
  return admission;
}

/** Compile actual source-note context, never a filename or a claimed listener
 * description. Drums use the source melody as conditioning; bass uses a newly
 * authored native melody from the producer that saw the retained source notes.
 * YuE2 still returns a mix. Only the later estimated target is offered as a part.
 */
export function compileContextualPartAction({ raw, action, revision, audioContext, song, references = [], timingConditioning = null }) {
  if (!['drums', 'bass'].includes(raw.requestedRole?.trim().toLowerCase())) {
    reject('contextual_part_role_unsupported', 'Contextual extraction currently supports drums or bass. The separator has no isolated guitar target.');
  }
  const role = raw.requestedRole.trim().toLowerCase();
  const transcription = selectConversationTranscription({ references, audioContext, sourceAssetId: raw.sourceAssetId,
    sourceRegionId: raw.sourceRegionId ?? null, contextReferenceId: raw.contextReferenceId ?? null, requireHumanReview: false });
  let conditioningAbc=transcription.abc;
  if(timingConditioning){
    const {proof,derived,stepId,decisionSha256}=timingConditioning;
    const scoped=proof?.scope?.find(item=>item.stepId===stepId);
    if(!scoped||scoped.role!==role||!same(proof.referenceId,transcription.referenceId)||proof.referenceContentHash!==transcription.referenceContentHash
      ||!same(proof.source.assetId,transcription.source.assetId)||proof.source.sha256!==transcription.source.sha256||proof.source.startSample!==transcription.source.startSample||proof.source.endSample!==transcription.source.endSample||proof.source.sampleRateHz!==transcription.source.sampleRateHz
      ||proof.targetTempoBpm!==raw.tempoBpm||proof.conditioningSha256!==derived?.abcSha256||derived.abcSha256!==sha256Hex(derived.abc)
      ||proof.receiptSha256!==hash(derived.receipt)||derived.receiptSha256!==hash(derived.receipt)||!/^([a-f0-9]{64})$/.test(decisionSha256??'')
      ||(derived.receipt.summary.lastDerivedNoteEndSeconds>action.maximumDurationSeconds||(derived.receipt.summary.lastDerivedHarmonyChangeSeconds??0)>action.maximumDurationSeconds))
      reject('contextual_part_conditioning_changed','The explicit source timing decision no longer matches this exact part and source.');
    conditioningAbc=derived.abc;
  }
  const instrumental = instrumentalSource(conditioningAbc);
  const sourceScore = nativeScore(instrumental.abc, 'The saved recording transcription');
  if (!timingConditioning && transcription.timingInterpretation && transcription.timingInterpretation.active !== false) {
    const timing=transcription.timingInterpretation;
    if(!timing.sourceAndClockStillCurrent)reject('contextual_part_timing_map_stale','The saved source timing choice belongs to an earlier clip placement or Song clock. Inspect the current timing before generating a part.');
    if(!timing.nativeConditioningReady)reject('contextual_part_timing_mapping_required',timing.choice.timingBasis==='follow_source'
      ? 'The source-following timing choice is saved. This native generator cannot execute its nonuniform frame schedule. The existing deterministic part performer can consume authored frame events when its canonical-part/profile bridge is selected; no different-tempo generation was substituted.'
      : `The choice to fit new music to ${timing.requestedTempoBpm} BPM is saved, with its source timing differences. A newly authored part must use that chosen grid; the original transcription cannot be relabeled by changing its tempo header. No original recording was retimed.`);
  }
  const abc = role === 'drums' ? instrumental.abc : raw.targetAbc;
  if (role === 'drums' && raw.targetAbc != null) reject('contextual_part_source_changed', 'Drum accompaniment uses the retained source melody unchanged; do not substitute new source notation.');
  const targetScore = nativeScore(abc, role === 'bass' ? 'The independently composed bass' : 'The source conditioning');
  if (role === 'bass' && [transcription.abcSha256, sourceScore.abcSha256].includes(targetScore.abcSha256)) reject('contextual_part_independent_bass_required', 'Author a distinct bass line against the saved guitar; copying its notation is not an independent bass proposal.');
  if (targetScore.initialBpm !== sourceScore.initialBpm || stableJson(targetScore.durationBeats) !== stableJson(sourceScore.durationBeats)) {
    reject('contextual_part_grid_changed', 'The new part must use the source interpretation’s tempo and complete beat extent. Retiming or cropping source context is a separate operation.');
  }
  if (raw.tempoBpm != null && raw.tempoBpm !== sourceScore.initialBpm) throw contextualPartTempoConflict({
    requestedTempoBpm: raw.tempoBpm, sourceNotationTempoBpm: sourceScore.initialBpm,
    referenceId: transcription.referenceId, referenceContentHash: transcription.referenceContentHash, projection: transcription.projection });
  const durationSeconds = seconds(targetScore.nominalDurationSeconds);
  const maximumDurationSeconds = action.maximumDurationSeconds ?? raw.durationSeconds ?? durationSeconds;
  if (!Number.isFinite(maximumDurationSeconds) || maximumDurationSeconds < 0.04 || maximumDurationSeconds > 300) reject('contextual_part_duration_invalid', 'Use a finite per-request maximum between 0.04 and 300 seconds.');
  if(timingConditioning){
    const exact=validateNativeYue2Abc(abc,{includeEventExtent:true});
    const [whole,fraction='']=String(maximumDurationSeconds).split('.'),denominator=10n**BigInt(fraction.length),numerator=BigInt(whole)*denominator+BigInt(fraction||'0');
    if(exact.status!=='validated'||Object.values(exact.eventExtent).some(extent=>[extent.lastSoundingEndSeconds,extent.lastHarmonySeconds].some(value=>BigInt(value.n)*denominator>numerator*BigInt(value.d))))
      reject('contextual_part_duration_scope','The authored part sounds or changes harmony beyond the saved generation ceiling. Its complete response is retained; no notes were cropped.');
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 60) reject('contextual_part_range_unsupported', 'Choose a source interpretation between 1 and 60 seconds for this contextual part audition.');
  if (typeof raw.style !== 'string' || !raw.style.trim() || raw.style.length > 650) reject('contextual_part_direction_invalid', 'Use a musical direction of 1–650 characters.');
  const {style,maxTokens,admission:rendererAdmission}=contextualConditioningAdmission({abc,raw,maximumDurationSeconds});
  const generationId = stableUuid(`contextual-part-generation:${action.id}`), idempotencyKey = `contextual-part:${action.id}`;
  // Keep the complete conditioning score; the request maximum is independent
  // of its symbolic extent. Verify actual decoded frames before offering Keep.
  const body = { projectId: song.projectId, songId: song.id, clientGenerationId: generationId,
    request: { lyrics: '[Instrumental]', seed: Number.parseInt(hash({ id: action.id }).slice(0, 8), 16), options: {
      style, cot: 'full', guidance_scale: 1, num_inference_steps: 32,
      semantic_min_tokens: Math.max(0, maxTokens - 26), semantic_max_tokens: maxTokens, abc
    } } };
  const normalized = validateGenerationInput(body, idempotencyKey);
  const renderRate = revision.document.arrangement?.renderSampleRateHz ?? 48000;
  const sourceClips = (revision.document.arrangement?.clips ?? []).filter(clip => same(clip.source.assetId, transcription.source.assetId)
    && clip.source.startSample <= transcription.source.startSample && clip.source.endSample >= transcription.source.endSample);
  // Existing clips provide a real shared-timeline anchor. Ambiguous repeated
  // placements must be selected explicitly rather than silently using the first.
  const anchors = sourceClips.map(clip => ({ clipId: clip.id, timelineStartFrame: clip.timelineStartFrame,
    selectedRangeTimelineFrame: clip.timelineStartFrame + Math.round((transcription.source.startSample - clip.source.startSample) * renderRate / clip.source.sampleRateHz),
    source: clone(clip.source), playbackRate: clip.playbackRate }));
  const start = action.timelineStartSeconds ?? 0;
  if (!Number.isFinite(start) || start < 0 || start >= 1800) reject('contextual_part_placement_invalid', 'A bounded Song timeline placement is required.');
  const targetFrame = Math.round(start * renderRate);
  if (anchors.length && !anchors.some(anchor => anchor.selectedRangeTimelineFrame === targetFrame && anchor.playbackRate === 1)) {
    reject('contextual_part_anchor_changed', 'Place accompaniment at the exact selected recording’s saved timeline position; move or transform it through a separate musical command.');
  }
  const context = { version: CONTEXTUAL_PART_VERSION, rendererAdmission, source: clone(transcription.source),
    referenceId: transcription.referenceId, referenceContentHash: transcription.referenceContentHash,
    transcriptionRecordHash: transcription.recordHash, sourceAbcSha256: transcription.abcSha256,
    sourceAbc: transcription.abc, ...(timingConditioning?{derivedConditioning:clone(timingConditioning)}:{}), sourceInstrumentalMapping: instrumental.mapping, mappedSourceAbcSha256: sourceScore.abcSha256, targetAbcSha256: targetScore.abcSha256,
    sourceReviewState: transcription.reviewState, humanReviewed: transcription.reviewed,
    uncertainty: clone(transcription.uncertainty), projection: clone(transcription.projection),
    sourceTimingInterpretation: transcription.timingInterpretation ? clone(transcription.timingInterpretation) : null,
    conditioning: role === 'drums' ? 'source_transcription_melody_plus_advisory_drums' : 'independent_bass_score_composed_with_source_transcription_context',
    waveformConsumed: false, exactScoreEnforced: false, isolation: 'estimated_separation',
    timing: { sourceSelectionSeconds: (transcription.source.endSample - transcription.source.startSample) / transcription.source.sampleRateHz,
      notationDurationSeconds: durationSeconds, requestedMaximumDurationSeconds: maximumDurationSeconds, tempoBpm: sourceScore.initialBpm, durationBeats: clone(sourceScore.durationBeats),
      renderSampleRateHz: renderRate, timelineStartFrame: targetFrame, sourceAnchors: anchors,
      alignmentState: 'planned_from_saved_anchor', acousticBeatAlignmentVerified: false, autoTimeStretch: false, autoTrim: false },
    preservedArrangementSha256: hash(revision.document.arrangement ?? null) };
  return { ...action, kind: 'generate_contextual_part', requestedRole: role, tempoBpm: sourceScore.initialBpm, durationSeconds: maximumDurationSeconds, maximumDurationSeconds,
    source: clone(transcription.source), realizationContext: context,
    input: { type: 'contextual_part', body, idempotencyKey, generationId, requestSha256: normalized.requestHash,
      separationIdempotencyKey: `contextual-part-separation:${action.id}` },
    limitations: [
      'The saved source transcription informs composition. This is not waveform-conditioned accompaniment or exact performance of the score.',
      role === 'drums' ? 'Drum hits and snare character are descriptive generation directions; the native ABC does not encode percussion.' : 'The bass is independently authored notation, but generated bass-note adherence is unverified.',
      'The selected output is an estimated separated stem. Leakage, timing, instrumental identity and musical fit require audition.',
      'Source recordings and existing arrangement clips are unchanged. Any overlong new candidate is bounded only through a separate receipted derivative with a short end fade. No accepted recording is trimmed, stretched, replaced or automatically kept.',
      ...(transcription.reviewed ? [] : ['The source transcription has not had human musical confirmation; this audition remains provisional.'])
    ] };
}

const defaults = { config, createGeneration, getGenerationResult, getAsset, getSongPlan, listMusicReferences,
  getSongAudioRegionSource, addSavedTakeAudioSource, dispatchStemRoute, waitForStemSeparation, stemCapability,
  readContextualSeparationStage, startContextualSeparationStage, reconcileCompletedSeparationStage, getSavedStemRegistration, downloadBlob };
function validatedAction(action) {
  if (action?.input?.type !== 'contextual_part' || action.realizationContext?.version !== CONTEXTUAL_PART_VERSION
      || !['drums', 'bass'].includes(action.requestedRole)) reject('contextual_part_action_invalid', 'Use the saved contextual part action.');
  requireUuid(action.songId, 'songId'); requireUuid(action.baseRevisionId, 'baseRevisionId');
  const normalized = validateGenerationInput(action.input.body, action.input.idempotencyKey);
  if (!same(normalized.songId, action.songId) || normalized.requestHash !== action.input.requestSha256
      || normalized.generationId !== action.input.generationId) reject('contextual_part_action_changed', 'The retained generation identity changed.');
  return normalized;
}
async function assertCurrent(action, deps) {
  const plan = await deps.getSongPlan(action.songId), current = plan?.currentRevision;
  if (!current || !same(current.id, action.baseRevisionId) || hash(current.document) !== action.sourceDocumentSha256) reject('contextual_part_stale', 'The Song changed after this part was planned. Its saved work remains available; plan a new request against the current Song.');
  const reference = (await deps.listMusicReferences(action.songId)).find(item => same(item.id, action.realizationContext.referenceId));
  if (!reference || reference.contentHash !== action.realizationContext.referenceContentHash) reject('contextual_part_reference_changed', 'The selected source interpretation changed after this part was planned.');
  const source = await deps.getSongAudioRegionSource(action.songId, action.source.assetId);
  if (!source || source.asset.sha256 !== action.source.sha256 || source.decodeSampleRateHz !== action.source.sampleRateHz || source.sampleCount < action.source.endSample) reject('contextual_part_source_changed', 'The original recording or exact decoded source range is unavailable.');
}
function generationState(result, action) {
  if (!result) return { status: 'prepared', stage: 'generation', requiresAdvance: true };
  if (!same(result.generation.songId, action.songId) || result.generation.requestHash !== action.input.requestSha256) reject('contextual_part_generation_changed', 'The saved generation belongs to different musical input.');
  const status = result.generation.status;
  if (status === 'failed') return { status: 'failed', stage: 'generation', error: result.generation.error ?? null };
  if (status === 'outcome_unknown') return { status: 'outcome_unknown', stage: 'generation', blocker: 'The renderer outcome is uncertain. Reconcile this existing generation; do not submit another.' };
  if (status !== 'succeeded') return { status: status === 'queued' ? 'queued' : 'running', stage: 'generation' };
  if (result.takes?.length !== 1 || !result.takes[0].audio?.id) reject('contextual_part_output_ambiguous', 'Exactly one retained mixed candidate is required before target extraction.');
  return { status: 'prepared', stage: 'separation', requiresAdvance: true, take: result.takes[0] };
}
const separationId = action => stableUuid(`stem:${action.songId}:${action.input.separationIdempotencyKey}`);
async function readSeparation(action, deps) {
  try { return (await deps.dispatchStemRoute({ method: 'GET', pathname: `/v1/songs/${action.songId}/stem-separations/${separationId(action)}` }))?.body?.job ?? null; }
  catch (error) { if (error.status === 404 || error.statusCode === 404) return null; throw error; }
}
async function outputFromSeparation(action, result, job, deps) {
  const take = result.takes[0], expectedSource = take.audio.id;
  if (!same(job.sourceAssetId, expectedSource) || job.sourceSha256 !== take.audio.sha256) reject('contextual_part_separation_changed', 'The separation does not belong to this exact retained generated mix.');
  if (job.status !== 'succeeded') return { status: ['accepted', 'running'].includes(job.status) ? 'running' : ['interrupted', 'recovery_required'].includes(job.status) ? 'outcome_unknown' : 'failed',
    stage: 'separation', separationJobId: job.id, error: job.error ?? null, blocker: job.error?.message ?? null };
  const stem = job.stems?.find(item => item.name === action.requestedRole);
  const alignment = job.receipt?.separationManifest?.alignment;
  if (!stem?.estimated || !alignment?.allOutputFramesEqual || alignment.noTrimOrPad !== true) reject('contextual_part_separation_evidence_missing', 'The saved target has no complete exact-frame separation evidence.');
  const source = await deps.getSongAudioRegionSource(action.songId, stem.assetId), asset = await deps.getAsset(stem.assetId);
  if (!source || source.role !== 'estimated_stem' || !asset || asset.sha256 !== stem.sha256 || source.asset.sha256 !== stem.sha256
      || source.sampleCount !== stem.sampleCount || source.decodeSampleRateHz !== stem.sampleRateHz || asset.byteCount !== stem.byteCount) reject('contextual_part_stem_changed', 'The saved estimated part differs from its verified separation receipt.');
  const actualDurationSeconds = stem.sampleCount / stem.sampleRateHz;
  const timing = { ...clone(action.realizationContext.timing), generatedMixSampleRateHz: take.audio.sampleRateHz,
    generatedMixFrames: take.audio.decodedSampleCount ?? null, actualDurationSeconds,
    durationDifferenceSeconds: actualDurationSeconds - action.durationSeconds,
    separatorAlignment: clone(alignment), semanticTokenCeiling: action.input.body.request.options.semantic_max_tokens,
    decodedFramesMatchTokenCeiling: take.audio.sampleRateHz === 48000 && Number.isSafeInteger(take.audio.decodedSampleCount)
      ? take.audio.decodedSampleCount === action.input.body.request.options.semantic_max_tokens * 1920 - 64 : null,
    tokenCeilingEvidence: 'Frame-count coincidence is diagnostic only; the renderer supplies no semantic stop reason.',
    acousticBeatAlignmentVerified: false,
    alignmentState: 'source_anchor_placed_acoustic_alignment_unverified' };
  return { status: 'succeeded', stage: 'candidate_saved', provisional: true,
    output: { assetId: stem.assetId, sha256: stem.sha256, takeIds: [], sourceKind: 'estimated_stem',
      sourceAssetId: expectedSource, originGenerationId: action.input.generationId, separationJobId: job.id,
      sampleRateHz: stem.sampleRateHz, decodedSampleCount: stem.sampleCount, byteCount: stem.byteCount, channels: stem.channels,
      contentUrl: `/control/v1/assets/${stem.assetId}/content`, estimated: true, category: 'estimated_separated_source',
      timing, realizationContextSha256: hash(action.realizationContext), sourceRecordingPreserved: clone(action.source),
      receiptAssetId: job.receipt?.receiptAssetId ?? null },
    limitations: clone(action.limitations), musicalAdherence: 'unreviewed', ownerAccepted: false };
}

/** Recover only a complete SQL-registered separation of this child's exact
 * generated mix. A vanished local spool is never permission to separate again.
 * The bounded immutable receipt, all four registered estimates and the original
 * conditioning recording are checked without invoking a model or audio tool. */
async function registeredContextualSeparation(action, deps) {
  const result = await deps.getGenerationResult(action.input.generationId);
  if (!result || generationState(result, action).stage !== 'separation') return null;
  if (!same(result.generation.id, action.input.generationId)) reject('contextual_part_generation_changed', 'The retained generated mix has a different generation identity.');
  const take = result.takes[0], jobId = separationId(action);
  const registration = await deps.getSavedStemRegistration({ songId: action.songId, sourceAssetId: take.audio.id, jobId });
  if (!registration) return null;
  const original = await deps.getSongAudioRegionSource(action.songId, action.source.assetId);
  const mix = await deps.getSongAudioRegionSource(action.songId, take.audio.id), mixAsset = await deps.getAsset(take.audio.id);
  if (!original || original.asset.sha256 !== action.source.sha256 || original.decodeSampleRateHz !== action.source.sampleRateHz
      || original.sampleCount < action.source.endSample || !mix || mix.role !== 'source' || !mixAsset
      || mix.asset.sha256 !== take.audio.sha256 || mixAsset.sha256 !== take.audio.sha256
      || mixAsset.byteCount !== take.audio.byteCount || mix.decodeSampleRateHz !== take.audio.sampleRateHz
      || mix.sampleCount !== take.audio.decodedSampleCount || Number(mix.asset.channels) !== Number(take.audio.channels))
    reject('contextual_part_source_changed', 'The original recording or retained generated mix no longer matches its exact saved source.');
  if (!same(registration.jobId, jobId) || registration.sourceSha256 !== take.audio.sha256
      || registration.modelRevision !== STEM_MODEL.revision || !Array.isArray(registration.outputAssetIds)
      || registration.outputAssetIds.length !== 4 || new Set(registration.outputAssetIds.map(id => requireUuid(id, 'stemAssetId'))).size !== 4)
    reject('contextual_part_separation_changed', 'The committed separation receipt belongs to different source, job or outputs.');
  const receiptAsset = await deps.getAsset(requireUuid(registration.receiptAssetId, 'receiptAssetId'));
  if (!receiptAsset || receiptAsset.sha256 !== registration.receiptSha256 || receiptAsset.contentType !== 'application/json'
      || !Number.isSafeInteger(receiptAsset.byteCount) || receiptAsset.byteCount < 1 || receiptAsset.byteCount > 2 * 1024 * 1024
      || receiptAsset.metadata?.kind !== 'separation_manifest' || !same(receiptAsset.provenance?.songId, action.songId)
      || !same(receiptAsset.provenance?.jobId, jobId) || !same(receiptAsset.provenance?.sourceAssetId, take.audio.id)
      || receiptAsset.provenance?.sourceSha256 !== take.audio.sha256)
    reject('contextual_part_separation_evidence_missing', 'The registered separation receipt has no matching immutable asset identity.');
  const downloaded = await deps.downloadBlob(receiptAsset.blobName, 0, receiptAsset.byteCount, { abortSignal: AbortSignal.timeout(120000) });
  const stream = downloaded.readableStreamBody;
  if (!stream) throw new HttpError(503, 'contextual_part_receipt_unavailable', 'The saved separation receipt is temporarily unavailable.');
  const chunks = []; let size = 0;
  try { for await (const chunk of stream) { size += chunk.length; if (size > receiptAsset.byteCount) reject('contextual_part_separation_changed', 'The separation receipt exceeded its saved size.'); chunks.push(chunk); } }
  finally { stream.destroy?.(); }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== receiptAsset.byteCount || sha256Hex(bytes) !== receiptAsset.sha256) reject('contextual_part_separation_changed', 'The separation receipt bytes changed.');
  const receipt = JSON.parse(bytes.toString('utf8')), alignment = receipt.separationManifest?.alignment;
  const names = values => Array.isArray(values) && values.length === 4 && values.map(item => item.name).sort().join(',') === [...STEM_NAMES].sort().join(',');
  if (receipt.version !== 1 || receipt.estimated !== true || receipt.family !== 'htdemucs' || hash(receipt.model) !== hash(STEM_MODEL)
      || !same(receipt.songId, action.songId) || !same(receipt.jobId, jobId) || !same(receipt.sourceAssetId, take.audio.id)
      || receipt.sourceSha256 !== take.audio.sha256 || receipt.separationManifest?.complete !== true
      || alignment?.allOutputFramesEqual !== true || alignment.noTrimOrPad !== true || alignment.sourceStartFrame !== 0 || alignment.destinationStartFrame !== 0
      || alignment.sampleRateHz !== 44100 || !Number.isSafeInteger(alignment.sampleCount) || alignment.sampleCount < 1
      || Math.abs(alignment.sampleCount / alignment.sampleRateHz - mix.sampleCount / mix.decodeSampleRateHz) > 1 / alignment.sampleRateHz + 1e-9
      || !names(receipt.stems) || !names(receipt.assetManifest)
      || hash(receipt.assetManifest.map(item => requireUuid(item.assetId, 'stemAssetId')).sort()) !== hash(registration.outputAssetIds.map(id => requireUuid(id, 'stemAssetId')).sort()))
    reject('contextual_part_separation_evidence_missing', 'The exact generated mix has no complete four-estimate frame-aligned receipt.');
  const stems = [];
  for (const item of receipt.assetManifest) {
    const evidence = receipt.stems.find(stem => stem.name === item.name);
    const source = await deps.getSongAudioRegionSource(action.songId, item.assetId), asset = await deps.getAsset(item.assetId);
    if (!source || source.role !== 'estimated_stem' || !asset
        || !same(asset.provenance?.songId, action.songId) || !same(asset.provenance?.sourceAssetId, take.audio.id)
        || !same(asset.provenance?.jobId, jobId) || asset.provenance?.sourceSha256 !== take.audio.sha256
        || evidence.estimated !== true || evidence.category !== 'estimated_separated_source'
        || asset.sha256 !== item.sha256 || evidence.sha256 !== item.sha256 || source.asset.sha256 !== item.sha256
        || asset.byteCount !== evidence.byteCount || evidence.sampleCount !== alignment.sampleCount || evidence.sampleRateHz !== alignment.sampleRateHz
        || item.sampleCount !== alignment.sampleCount || item.sampleRateHz !== alignment.sampleRateHz
        || source.sampleCount !== evidence.sampleCount || source.decodeSampleRateHz !== evidence.sampleRateHz
        || evidence.channels !== 2 || Number(asset.channels) !== evidence.channels)
      reject('contextual_part_stem_changed', 'A registered estimated stem differs from the immutable generated-mix separation receipt.');
    stems.push({ ...evidence, assetId: item.assetId, fileName: source.fileName, contentUrl: `/control/v1/assets/${item.assetId}/content` });
  }
  const job = { id: jobId, songId: action.songId, sourceAssetId: take.audio.id, sourceSha256: take.audio.sha256,
    status: 'succeeded', estimated: true, stems, receipt: { ...receipt, receiptAssetId: receiptAsset.id, receiptSha256: receiptAsset.sha256 } };
  const candidate = await outputFromSeparation(action, result, job, deps);
  candidate.output.timing.acousticMeasurement = { available: false, audioModified: false, acousticBeatAlignmentVerified: false,
    reason: 'Recovered from the exact registered separation receipt; no audio processing was repeated.' };
  const proof = { version: 'contextual-separation-registration-v1', childId: action.id, generationId: action.input.generationId,
    separationJobId: jobId, sourceAssetId: take.audio.id, sourceSha256: take.audio.sha256,
    receiptAssetId: receiptAsset.id, receiptSha256: receiptAsset.sha256, providerDispatchAllowed: false };
  return { result: { ...candidate, job }, source: { assetId: take.audio.id, sha256: take.audio.sha256 }, proof };
}
function contextualSeparationContinuation(prior, recovered) {
  return { ...prior, status: prior.status === 'succeeded' ? 'succeeded' : 'blocked', requiresAdvance: true, canContinue: true,
    separationRecovery: recovered.proof,
    blocker: 'The completed part estimate is saved. Continue to reconnect its exact result; generation and separation will not be repeated.' };
}

/** Read-only stage discovery. A status poll never submits generation or starts
 * separation. Existing stage IDs are deterministic and survive lost POST ACKs.
 */
export async function readContextualPartAction({ action }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }; validatedAction(action);
  const savedStage = await deps.readContextualSeparationStage(action);
  if (savedStage) {
    if (!savedStage.executionLocallyActive && (['running', 'outcome_unknown'].includes(savedStage.status) || savedStage.capacityReconciliationPending === true)) {
      const recovered = await registeredContextualSeparation(action, deps);
      if (recovered) return contextualSeparationContinuation(savedStage, recovered);
    }
    return savedStage;
  }
  const result = await deps.getGenerationResult(action.input.generationId), state = generationState(result, action);
  if (state.stage !== 'separation') return state;
  const { take, ...visible } = state; return visible;
}

/** Explicit action-time advancement. Existing durable generation owns inference;
 * existing local separation owns its bounded process. A completed first stage is
 * retained if the browser closes; the normal Continue action advances it later.
 */
export async function startContextualPartAction({ action, notifyWorker }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, input = validatedAction(action);
  const savedStage = await deps.readContextualSeparationStage(action);
  if (savedStage) {
    if (!savedStage.executionLocallyActive && (['running', 'outcome_unknown'].includes(savedStage.status) || savedStage.capacityReconciliationPending === true)) {
      const recovered = await registeredContextualSeparation(action, deps);
      if (recovered) return deps.reconcileCompletedSeparationStage({ action,
        expectedSeparationSource: recovered.source, loadVerifiedResult: async () => recovered.result });
    }
    return savedStage;
  }
  const result = await deps.getGenerationResult(action.input.generationId), state = generationState(result, action);
  if (result && state.stage !== 'separation') return state;
  await assertCurrent(action, deps);
  // Readiness is checked before spending on a mixed render that cannot yet be
  // used as the requested independent candidate. No implicit install/download.
  const separator = await deps.stemCapability();
  if (!separator.available) throw new HttpError(503, 'contextual_part_separator_unavailable', separator.diagnostic || 'The installed estimated-stem separator is unavailable.');
  if (!result) {
    contextualRequestAdmission(input.request);
    assertProviderDispatchEnabled(deps.config);
    if (!deps.config.rendererUrl || !deps.config.rendererRevision || !deps.config.rendererImageDigest) throw new HttpError(503, 'renderer_not_configured', 'The existing generation renderer must be pinned before admission.');
    if (typeof notifyWorker !== 'function') throw new TypeError('Contextual generation requires the existing durable worker notifier.');
    const payload = rendererRequest(action.input.generationId, input.request, deps.config.rendererModelId);
    const { result: saved, workerWake } = await persistWithQueueWake(() => deps.createGeneration({ input, generationId: action.input.generationId,
      requestJson: input.request, submittedSettings: payload,
      renderer: { name: 'Existing YuE2 source-score contextual candidate', modelId: deps.config.rendererModelId, backend: 'cuda',
        revision: deps.config.rendererRevision, imageDigest: deps.config.rendererImageDigest,
        configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true, contextualPartVersion: CONTEXTUAL_PART_VERSION,
          contextSha256: hash(action.realizationContext), conditioning: action.realizationContext.conditioning } },
      submittedRequestSha256: payload.submitted_request_sha256, submittedAbcSha256: payload.submitted_abc_sha256 ?? null }), notifyWorker, deps.config);
    if (saved.conflict) reject('idempotency_conflict', 'This action identity already belongs to different generation input.');
    if (saved.missingSong) throw new HttpError(404, 'not_found', 'The Song does not belong to this project.');
    return { status: 'queued', stage: 'generation', generationId: action.input.generationId, workerWake };
  }
  return deps.startContextualSeparationStage({ action, separationJobId: separationId(action), execute: async () => {
    await deps.addSavedTakeAudioSource({ songId: action.songId, takeId: state.take.id });
    const separated = await deps.dispatchStemRoute({ method: 'POST', pathname: `/v1/songs/${action.songId}/stem-separations`,
      body: { sourceAssetId: state.take.audio.id }, idempotencyKey: action.input.separationIdempotencyKey });
    await deps.waitForStemSeparation(separated.body.job.id);
    const completed = await readSeparation(action, deps);
    if (!completed) throw new Error('The owned separation result was not retained.');
    const candidate = await outputFromSeparation(action, result, completed, deps);
    if (candidate.status === 'succeeded') {
      try { candidate.output.timing.acousticMeasurement = await (deps.measureContextualAudioTiming ?? measureContextualAudioTiming)({ action, job: completed }); }
      catch (error) { candidate.output.timing.acousticMeasurement = { available: false, audioModified: false, acousticBeatAlignmentVerified: false,
        reason: String(error.message).slice(0, 500) }; }
    }
    return candidate;
  } });
}
