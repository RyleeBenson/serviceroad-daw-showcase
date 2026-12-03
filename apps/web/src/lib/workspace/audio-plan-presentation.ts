import type {
  AudioPlanTimingSource, SongAudioPlanDocument, SongAudioPlanStep,
  SongConversationAction, SongConversationAudioOutput, SongPlanAudioMaterialBinding, AudioPlanSourceReviewDetails
} from '$lib/control-api';

export type SavedSongAudio = SongConversationAudioOutput & {label: string; operationId: string; auditionOnly?:boolean};

/** Keep this specific authoring-contract failure readable without hiding other Plan errors. */
export function compositionMotifBlockerSummary(message: unknown, code?: string): string | null {
  if (code === 'audio_plan_motif_metadata_continue_required') {
    return 'The written music is saved. Continue to request one bounded correction to its recurring-idea labels, preserving the notes.';
  }
  if (code === 'composition_motif_metadata_unsupported') {
    return 'A safe correction to this section’s recurring-idea labels could not be established. Its saved notes need review before continuing.';
  }
  if (code === 'invalid_motif_receipt_repair') {
    return 'The proposed correction to this section’s recurring-idea labels did not pass its checks. Earlier recordings remain saved.';
  }
  if (typeof message !== 'string' || code && code !== 'invalid_plan') return null;
  const id = '[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}';
  const missingIdea = new RegExp(`^compositionUnit\\.motifs: must realize reviewed recurring idea ${id}\\.$`);
  const invalidHistory = new RegExp(`^document\\.composition\\.motifPlacements: motif ${id} (?:cannot be introduced after its first placement|must have an earlier placement before (?:repeat|return|variation|development))\\.$`);
  const requiredSlot = /^compositionUnit\.requiredMotifPlacements: .+\.$/;
  if (!missingIdea.test(message) && !invalidHistory.test(message) && !requiredSlot.test(message)) return null;
  return 'The recurring-idea labels in this section are inconsistent. This step needs a correction; earlier recordings remain saved.';
}

/** A read-only recovery proof describes the one new request that Continue admits. */
export function compositionMotifRecoverySummary(action: SongConversationAction | null): string | null {
  if (action?.kind !== 'audio_plan' || action.canContinue !== true) return null;
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const proof = action.musicalRecovery;
  const normal = proof?.kind === 'retained_authoring' && proof.stepId === action.activeStepId
    && proof.providerDispatchAllowed === false && digest(proof.recordSha256) && digest(proof.receiptSha256)
    && proof.receipt.version === 'audio-plan-motif-metadata-recovery-v1'
    && proof.receipt.metadataOnly === true && proof.receipt.newProviderRequestCount === 1
    && proof.receipt.requiresExplicitContinue === true && proof.receipt.completedAuthoringRedispatchAllowed === false;
  const previewProof = action.sourceReviewPreviewRecovery;
  const preview = previewProof?.kind === 'retained_authoring' && previewProof.motifMetadataCorrection === true
    && previewProof.newProviderRequestCount === 1 && previewProof.providerDispatchAllowed === false
    && digest(previewProof.recordSha256) && digest(previewProof.receiptSha256)
    && (action.sourceSoundReview?.preview?.id === previewProof.previewId
      || action.sourceSoundReview?.previews?.some(item => item.id === previewProof.previewId));
  if (!normal && !preview) return null;
  return 'Continue makes one bounded composer request to correct the recurring-idea labels, then checks the same written music before performance. The notes and source responses stay saved.';
}

/** First performance admission is new rendering work, with retained writing. */
export function performanceAdmissionRecoverySummary(action: SongConversationAction | null): string | null {
  if (action?.kind !== 'audio_plan' || action.canContinue !== true) return null;
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const proof = action.musicalRecovery;
  const normal = proof?.kind === 'performance_admission' && proof.stepId === action.activeStepId
    && proof.providerDispatchAllowed === false && digest(proof.recordSha256) && digest(proof.receiptSha256)
    && proof.receipt.version === 'audio-plan-performance-admission-recovery-v1'
    && proof.receipt.newPerformanceRequestCount === 1 && proof.receipt.newComposerRequestCount === 0
    && proof.receipt.requiresExplicitContinue === true && proof.receipt.completedAuthoringRedispatchAllowed === false
    && proof.receipt.materialRepublishAllowed === false;
  const preview = action.sourceReviewPreviewRecovery;
  const previewReady = preview?.kind === 'performance_admission' && preview.providerDispatchAllowed === false
    && preview.newPerformanceRequestCount === 1 && preview.newComposerRequestCount === 0
    && digest(preview.recordSha256) && digest(preview.receiptSha256)
    && (action.sourceSoundReview?.preview?.id === preview.previewId
      || action.sourceSoundReview?.previews?.some(item => item.id === preview.previewId));
  return normal || previewReady
    ? 'Continue performs the saved notes with your chosen sound. This starts the part’s first audio render and uses rendering resources; earlier recordings and completed writing stay saved.' : null;
}

/** Step bindings remain playable even when a later part has no result yet. */
function savedSongAudioBase(action: SongConversationAction | null): SavedSongAudio[] {
  if (!action) return [];
  if (action.kind === 'audio_plan' && action.steps?.length) {
    const recordings: SavedSongAudio[] = action.steps.flatMap(step => step.output
      ? [{...step.output, label: step.label, operationId: step.id}] : []);
    // Auditions stay discoverable after selection, recovery and reopening.
    const previews = [...(action.sourceSoundPreviewOutputs ?? [])];
    const currentPreview = action.sourceSoundReview?.preview;
    if (currentPreview?.output && !previews.some(item => item.previewId === currentPreview.id)) {
      previews.push({previewId: currentPreview.id, stepId: action.sourceSoundReview!.failedStepId, output: currentPreview.output});
    }
    const seenPreviews = new Set(recordings.map(output => `${output.assetId.toLowerCase()}:${output.sha256.toLowerCase()}`));
    for (const [index, preview] of previews.entries()) {
      const key = `${preview.output.assetId.toLowerCase()}:${preview.output.sha256.toLowerCase()}`;
      if (seenPreviews.has(key)) continue;
      seenPreviews.add(key);
      const part = action.steps.find(step => step.id === preview.stepId);
      const previewLabel = preview.label ?? action.sourceSoundReview?.previews?.find(item => item.id === preview.previewId)?.label ?? `Sound preview ${index + 1}`;
      recordings.push({...preview.output, label: `${part?.label ?? 'Written part'} · ${previewLabel}`, operationId: `source-preview:${preview.previewId}`});
    }
    // Replacement sounds remain separate from the original producer output.
    const chosen = action.steps.flatMap(step => step.soundSourceSelection
      ? [{id: step.soundSourceSelection.candidateId, output: step.soundSourceSelection.candidateOutput, label: 'Chosen source sound'}] : []);
    const candidate = action.sourceSoundRecovery?.candidate;
    const history = (action.sourceSoundCandidateOutputs ?? []).map(item => ({id:item.candidateId,output:item.output,label:item.label}));
    const sources = [...chosen, ...history, ...(candidate?.output ? [{id: candidate.id, output: candidate.output,
      label: candidate.evaluationKind === 'pitched_gate_recheck' ? 'Saved sound candidate' : 'New sound candidate'}] : [])];
    const seen = new Set(recordings.map(output => `${output.assetId.toLowerCase()}:${output.sha256.toLowerCase()}`));
    for (const source of sources) {
      const key = `${source.output.assetId.toLowerCase()}:${source.output.sha256.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key); recordings.push({...source.output, label: source.label, operationId: `source-candidate:${source.id}`});
    }
    return recordings;
  }
  if (action.outputs) return action.outputs;
  const output = action.output ?? action.retainedCandidate;
  return output ? [{...output, label: action.label, operationId: action.id}] : [];
}

/** A generated prefix is a separate listening alternate, never the default Keep target. */
export function savedSongAudio(action:SongConversationAction|null):SavedSongAudio[]{
  return savedSongAudioBase(action).flatMap(output=>{
    const full=output.fullOutput,c=output.continuation;
    if(c?.mode!=='continue_recording'||!full||full.sha256!==c.fullOutputSha256||output.sha256!==c.suffixSha256
      ||full.assetId===output.assetId||!Number.isSafeInteger(full.sampleCount)||full.sampleCount<1)return[output];
    return[output,{assetId:full.assetId,sha256:full.sha256,takeIds:[full.takeId],sampleRateHz:full.sampleRateHz,
      channels:full.channels,byteCount:full.byteCount,decodedSampleCount:full.sampleCount,contentUrl:full.contentUrl,
      label:`${output.label} · full generated version (listening only)`,operationId:`continuation-full:${output.operationId}`,auditionOnly:true}];
  });
}

/** Supplemental source-candidate history is not chronological Plan progress.
 * Prefer the active part preview, then the most recently completed Plan step. */
export function defaultSavedSongAudio(action: SongConversationAction | null, recordings: SavedSongAudio[]): SavedSongAudio | undefined {
  if (action?.kind !== 'audio_plan') return recordings[0];
  const active = recordings.find(item => item.operationId === action.activeStepId);
  if (active) return active;
  const preview = [...(action.sourceSoundPreviewOutputs ?? [])].reverse().find(item => item.stepId === action.activeStepId)
    ?? (action.sourceSoundReview?.preview?.output ? {previewId:action.sourceSoundReview.preview.id} : null);
  if (preview) {
    const saved = recordings.find(item => item.operationId === `source-preview:${preview.previewId}`);
    if (saved) return saved;
  }
  const latestStep = [...(action.steps ?? [])].reverse().find(step => step.output);
  return recordings.find(item => item.operationId === latestStep?.id)
    ?? recordings.find(item => item.operationId.startsWith('source-preview:')) ?? recordings[0];
}

/** This consumes only the server-receipted extent paired with the exact saved scope and performer.
 * A malformed optional extent falls back to full recording controls, never a guessed cutoff. */
function sourceReleaseExtent(output: SongConversationAudioOutput | null | undefined) {
  const scope=output?.performanceScope, extent=output?.audioExtent, performance=output?.performance;
  const digest=(value:unknown)=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
  if (!output || output.sourceKind!=='performed_audio' || !performance || !scope || !extent
    || scope.version!=='part-occurrence-performance-scope-v1' || typeof scope.partId!=='string' || !scope.partId || scope.partId!==performance.partId
    || typeof scope.occurrenceId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(scope.occurrenceId)
    || !Number.isSafeInteger(scope.startFrame) || scope.startFrame<0 || !Number.isSafeInteger(scope.endFrame) || scope.endFrame<=scope.startFrame
    || extent.version!=='part-performance-audio-extent-v1' || extent.endingPolicy!=='preserve_source_release_v1'
    || !Number.isSafeInteger(extent.sampleRateHz) || extent.sampleRateHz<=0
    || extent.sampleRateHz!==output.sampleRateHz || extent.sampleRateHz!==scope.sampleRateHz
    || !Number.isSafeInteger(extent.scoreEndFrame) || extent.scoreEndFrame!==scope.endFrame
    || !Number.isSafeInteger(extent.outputEndFrame) || extent.outputEndFrame!==output.decodedSampleCount
    || !Number.isSafeInteger(extent.tailFrames) || extent.tailFrames<0 || extent.tailFrames!==extent.outputEndFrame-extent.scoreEndFrame
    || !digest(extent.scopeSha256) || extent.scopeSha256!==scope.scopeSha256
    || typeof extent.profileId!=='string' || !extent.profileId || extent.profileId!==performance.profileId || !digest(extent.profileSha256) || extent.profileSha256!==performance.profileSha256
    || !digest(extent.definitionSha256) || !digest(extent.extentSha256)) return null;
  return extent;
}

export function audioOutputSummary(output: SongConversationAudioOutput): string {
  const duration = Number.isFinite(output.decodedSampleCount) && output.decodedSampleCount > 0
    && Number.isFinite(output.sampleRateHz) && output.sampleRateHz > 0
    ? `${(output.decodedSampleCount / output.sampleRateHz).toFixed(1)} seconds · ` : '';
  const kind = output.sourceDevelopment?.version === 'source-development-output-lineage-v1' ? 'experimental source-developed recording' : output.reinterpretation?.version === 'source-derived-generation-v1' ? 'generated musical alternative' : output.sourceKind === 'performed_audio' ? 'saved part performance'
    : output.sourceKind === 'estimated_stem' ? 'separated part estimate'
      : output.sourceKind === 'arrangement_mix' ? 'saved arrangement mix' : 'saved recording';
  const extent=sourceReleaseExtent(output), scope=output.performanceScope;
  if (extent && scope) return `${(output.decodedSampleCount/output.sampleRateHz).toFixed(6)} seconds recording · ${kind} · written passage ${((scope.endFrame-scope.startFrame)/scope.sampleRateHz).toFixed(6)} seconds · ${(extent.tailFrames*1000/extent.sampleRateHz).toFixed(3)} ms release room`;
  return `${duration}${kind}`;
}

export function savedAudioRegion(output: SongConversationAudioOutput | null | undefined) {
  if (!output || !Number.isSafeInteger(output.decodedSampleCount) || output.decodedSampleCount <= 0
    || !Number.isSafeInteger(output.sampleRateHz) || output.sampleRateHz <= 0) return null;
  const validRange = (start: number, end: number, rate: number) => Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start >= 0 && end > start && end <= output.decodedSampleCount && rate === output.sampleRateHz;
  const region = output.region;
  if (region) {
    if (!validRange(region.startSample, region.endSample, region.sampleRateHz)) return null;
    if (region.startSample !== 0 || region.endSample !== output.decodedSampleCount) {
      return {kind: 'saved_region' as const, startSeconds: region.startSample / region.sampleRateHz, endSeconds: region.endSample / region.sampleRateHz};
    }
  }
  // Written scope stays immutable; audition the separately authorized audio ending.
  if (output.audioExtent) {
    const extent=sourceReleaseExtent(output), scope=output.performanceScope;
    if (!extent || !scope || !validRange(scope.startFrame,extent.outputEndFrame,extent.sampleRateHz)) return null;
    return {kind: 'performance_scope' as const, startSeconds: scope.startFrame/extent.sampleRateHz, endSeconds: extent.outputEndFrame/extent.sampleRateHz};
  }
  const scope = output.performanceScope;
  if (output.sourceKind !== 'performed_audio' || !output.performance || !scope
    || scope.version !== 'part-occurrence-performance-scope-v1' || typeof scope.partId !== 'string' || scope.partId !== output.performance.partId
    || typeof scope.occurrenceId !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(scope.occurrenceId)
    || !/^[a-f0-9]{64}$/.test(scope.scopeSha256)
    || !validRange(scope.startFrame, scope.endFrame, scope.sampleRateHz)) return null;
  // This is the exact scheduled passage in the original WAV, not a measured
  // attack boundary, edited file, or a newly invented AudioRegion.
  return {kind: 'performance_scope' as const, startSeconds: scope.startFrame / scope.sampleRateHz, endSeconds: scope.endFrame / scope.sampleRateHz};
}

export function musicalStepStatus(step: SongAudioPlanStep): string | null {
  if (step.status !== 'running') return null;
  switch (step.reinterpretationDevelopment?.stage ?? step.musicalDevelopment?.stage) {
    case 'preparing_source': return 'Interpreting the selected recording';
    case 'writing_reinterpretation': return 'Writing a new musical direction';
    case 'saving_reinterpretation': return 'Saving the editable alternative';
    case 'generating_reinterpretation': return 'Generating the new recording';
    case 'linking_music': return 'Connecting the music';
    case 'writing_part': return step.musicalDevelopment?.materialMode === 'retained_written_part' ? 'Preparing the written part' : 'Writing this part';
    case 'preparing_sound': return 'Preparing the chosen sound';
    case 'performing_part': return step.musicalDevelopment?.materialMode === 'retained_written_part' ? 'Playing the written part' : 'Recording this part';
    case 'saved': return 'Saving this part';
    default: return null;
  }
}

/** Requested source intent is taken from typed performer consumers, never role names or measured-success claims. */
export function singleSoundIntentSummary(step: SongAudioPlanStep, steps: SongAudioPlanStep[]): string {
  const consumers = steps.filter(item => item.operationKind === 'perform_composed_part'
    && item.soundSource?.kind === 'step_output' && item.soundSource.stepId === step.id);
  const sharedKind = consumers.length && consumers.every(item => item.sampleIntentKind === consumers[0].sampleIntentKind)
    ? consumers[0].sampleIntentKind : undefined;
  const kind = step.sampleIntentKind ?? sharedKind;
  if (kind === 'pitched') return 'A single pitched note is requested. Listen to the sound and its part preview before deciding how to use it.';
  if (kind === 'one_shot') return 'A single percussive hit is requested. Listen to its attack and ending in the part.';
  return 'A single note or hit is requested. Listen to the sound and how it plays the part.';
}

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
function rangeLabel(source: {startSample?: number; endSample?: number; sampleRateHz?: number}): string {
  if (!Number.isSafeInteger(source.startSample) || !Number.isSafeInteger(source.endSample)
    || !Number.isSafeInteger(source.sampleRateHz) || source.startSample! < 0
    || source.endSample! <= source.startSample! || source.sampleRateHz! <= 0) return '';
  return ` (${(source.startSample! / source.sampleRateHz!).toFixed(2)}–${(source.endSample! / source.sampleRateHz!).toFixed(2)} seconds)`;
}
function boundSourceLabel(source: AudioPlanTimingSource, steps: SongAudioPlanStep[], fallback: string): string {
  const origin = steps.find(step => step.output && same(step.output.assetId, source.assetId)
    && same(step.output.sha256, source.sha256));
  return `${origin?.label ?? fallback}${rangeLabel(source)}`;
}

/** Explain musical context separately from audio used as an instrument sound. */
export function audioStepRelationships(step: SongAudioPlanStep, steps: SongAudioPlanStep[]): string[] {
  if (step.output?.sourceKind === 'arrangement_mix' || step.operationKind === 'render_arrangement') {
    return ['Uses the saved arrangement and its recordings.'];
  }
  if (step.operationKind === 'source_developed_recording') {
    return [
      'Develops new audio using the whole primary recording, with timed controls derived from listening to the whole progression reference.',
      'Experimental candidate: listen to judge the source development, rhythm, style and ending. Native execution is not musical approval.',
      'Both original recordings remain unchanged; this is a separate recording.'
    ];
  }
  if (step.operationKind === 'reinterpret_recording') {
    const origin = step.source?.kind === 'step_output' ? steps.find(item => item.id === step.source?.stepId) : null;
    const source = origin?.label ?? 'your selected recording';
    return [
      `Develops the interpreted notes from ${source} into an editable alternative.`,
      'The new recording is generated from written music and style. The generator does not receive the original waveform.',
      'The original recording and current arrangement remain saved.'
    ];
  }
  const development = step.musicalDevelopment;
  const performed = step.operationKind === 'perform_composed_part' || step.output?.sourceKind === 'performed_audio';
  const relationships: string[] = [];
  if (development?.musicalContext.length) {
    const sources = development.musicalContext.map((source, index) => boundSourceLabel(source, steps,
      development.musicalContext.length === 1 ? 'your selected recording' : `selected recording ${index + 1}`));
    relationships.push(`Builds on: ${sources.join('; ')}.`);
  } else if (step.source?.kind === 'none') {
    relationships.push('Starts with your description.');
  } else if (step.source) {
    const origin = step.source.kind === 'step_output' ? steps.find(item => item.id === step.source?.stepId) : null;
    const name = origin?.label ?? (step.source.kind === 'step_output' ? 'an earlier step' : 'your selected recording');
    const pending = step.source.kind === 'step_output' && !step.source.sha256 && !origin?.output;
    relationships.push(`${performed ? 'Builds on' : pending ? 'Planned source' : 'Uses'}: ${name}${rangeLabel(step.source)}.`);
  }
  if (step.sourceReviewSelection) {
    const selected = step.sourceReviewSelection.source;
    const fallback = selected.sourceKind === 'estimated_stem' ? 'your saved stem estimate' : selected.sourceKind === 'generated_audio' ? 'your saved generated sound' : 'your saved sound';
    relationships.push(`Sound: ${boundSourceLabel(selected, steps, fallback)} · chosen by audition.`);
  } else if (step.soundSourceSelection) {
    relationships.push(`Plays your chosen source sound${rangeLabel(step.soundSourceSelection.candidateSource)}. The original recording remains saved.`);
  } else if (development?.soundSource) {
    relationships.push(`Plays the sound from: ${boundSourceLabel(development.soundSource, steps, 'your selected sound')}.`);
  } else if (step.soundSource) {
    const sound = step.soundSource.kind === 'step_output' ? steps.find(item => item.id === step.soundSource?.stepId) : null;
    relationships.push(`Sound: ${sound?.label ?? (step.soundSource.kind === 'step_output' ? 'an earlier sound step' : 'your selected recording')}.`);
  }
  if (performed && step.output?.performance) relationships.push(step.output.performance.scoreSourceKind === 'scoped_material'
    ? 'This recording uses the saved notes and timing for this passage.'
    : 'The written part and timing used for this recording are saved with the Song.');
  return relationships;
}

/** Reopen the current revision without borrowing state from a later live request. */
export function savedAudioPlanSteps(saved: SongAudioPlanDocument, materialBindings: SongPlanAudioMaterialBinding[] = []): SongAudioPlanStep[] {
  return saved.plan.steps.map(step => {
    const state = saved.stepStates.find(item => item.stepId === step.id);
    const grant = state?.sourceReviewSelection;
    const binding = grant ? materialBindings.find(item => same(item.id, grant.bindingId)
      && item.sourceProfile.definitionSha256 === grant.definitionSha256 && item.sourceProfile.profileId === grant.profileId
      && same(item.sourceProfile.source.assetId, grant.source.assetId) && item.sourceProfile.source.sha256 === grant.source.sha256) : null;
    const retainedRoot = binding?.sourceProfile.review?.rootHypothesis;
    const rootHypothesis = retainedRoot && retainedRoot.confirmed === false && retainedRoot.method === 'librosa_pyin_v1'
      && Number.isFinite(retainedRoot.midiNearest) && Number.isFinite(retainedRoot.cents)
      ? {midiNearest:retainedRoot.midiNearest,cents:retainedRoot.cents,method:retainedRoot.method,confirmed:false as const} : null;
    const materialBinding = materialBindings.find(item => same(item.id, state?.materialResult?.bindingId));
    const preparation = materialBinding?.sourceProfile.constraints.renderPreparation as {version?: string; gainDb?: number; boostEligible?: boolean} | undefined;
    const preparationMessages = preparation?.version === 'source-render-preparation-v1' && typeof preparation.gainDb === 'number' && Number.isFinite(preparation.gainDb) ? [
      `Source playback level: ${preparation.gainDb >= 0 ? '+' : ''}${preparation.gainDb.toFixed(1)} dB. Original recording, sample attack and written notes are preserved.`,
      ...(!preparation.boostEligible && preparation.gainDb === 0 ? ['Automatic gain was withheld because the source is weak or uncertain. Choose a stronger clean sound or a deliberate source region if the part is too quiet.'] : []),
      'Measured source-body and note-length checks are not listening acceptance. Listen for the tone, acoustic attack and ending in the mix.'
    ] : [];
    const sourceReviewDetails:AudioPlanSourceReviewDetails|undefined = grant ? {state:'artist_selected_review',rootHypothesis,isolationVerified:false,acousticAlignmentVerified:false} : undefined;
    return {
      id: step.id, label: step.label, purpose: step.purpose, outputKind: step.outputKind,
      status: state?.status ?? 'planned', actionId: state?.output?.childActionId ?? null,
      output: state?.output ?? null, selectedBy: state?.selection?.selectedBy ?? null,
      soundSourceSelection: state?.soundSourceSelection, sourceReviewSelection: grant, sourceReviewDetails,
      materialResult: state?.materialResult, reinterpretationResult: state?.reinterpretationResult, accepted: !!state?.acceptance, operationKind: typeof step.operation.kind === 'string' ? step.operation.kind : undefined,
      sampleIntentKind: plannedSampleIntentKind(step.operation), limitations: preparationMessages,
      source: {...step.source, purpose: step.purpose}, soundSource: plannedSoundSource(step.operation),
      arrangementResult: state?.arrangementResult ?? null
    };
  });
}

function plannedSampleIntentKind(operation: Record<string, unknown>): SongAudioPlanStep['sampleIntentKind'] {
  if (operation.kind !== 'perform_composed_part' || !operation.sampleIntent || typeof operation.sampleIntent !== 'object' || Array.isArray(operation.sampleIntent)) return undefined;
  const kind = (operation.sampleIntent as Record<string, unknown>).kind;
  return kind === 'pitched' || kind === 'one_shot' ? kind : undefined;
}

function plannedSoundSource(operation: Record<string, unknown>): SongAudioPlanStep['soundSource'] {
  if (!operation.soundSource || typeof operation.soundSource !== 'object' || Array.isArray(operation.soundSource)) return undefined;
  const source = operation.soundSource as Record<string, unknown>;
  if (source.kind !== 'saved_audio' && source.kind !== 'step_output') return undefined;
  if (![source.assetId, source.regionId, source.stepId].every(value => value === null || typeof value === 'string')) return undefined;
  return {kind: source.kind, assetId: source.assetId as string | null, regionId: source.regionId as string | null, stepId: source.stepId as string | null};
}
