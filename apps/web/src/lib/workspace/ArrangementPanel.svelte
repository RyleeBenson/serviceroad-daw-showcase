<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import { stemJobMatchesSelection, stemSeparationKey, stemRegionError, sameStemRegion, stemJobRoles } from './stem-selection-state';
  import ArrangementRenderJobStatus from './ArrangementRenderJobStatus.svelte';
  import { onDestroy, onMount, tick } from 'svelte';
  import { isPollingVisible, watchPollingVisibility } from './poll-visibility';
  import ArrangementRecordingProof from './ArrangementRecordingProof.svelte';
  import { exactRecordingCapability, recordingProtectionLayoutIssues, recordingProtectionTransitionIssues } from './arrangement-recording-protection';
  import ArrangementAudition from './ArrangementAudition.svelte';
  import { arrangementGridFromComposition } from './arrangement-grid';
  import { downloadVerifiedWav } from './verified-audio-download.js';
  import { getArrangementRecordingProtectionCapability, getAudioWorkbenchCatalog, getStemSeparationCapability, listArrangementRenders, listPartPerformances, listPreviewSets, listStemSeparationJobs, renderSavedArrangement, startStemSeparation } from '$lib/control-api';
  import type {
    ArrangementClip,
    ArrangementRecordingProtectionCapability,
    ArrangementDocument,
    ArrangementRenderRecord,
    ArrangementRenderReceipt,
    ArrangementTrack,
    ArrangementTrackKind,
    AudioLibraryAsset,
    AudioWorkbench,
    ControlTake,
    EstimatedStemRole,
    EstimatedStemOutput,
    PreviewSetRead,
    PartPerformanceRecord,
    SongPlanRead,
    StemSeparationCapability,
    StemSeparationJob
  } from '$lib/control-api';

  type SourceChoice = {
    key: string;
    label: string;
    origin: string;
    assetId: string;
    sha256: string;
    contentType: string;
    byteCount?: number;
    sampleRateHz: number | null;
    sampleCount: number | null;
    startSample: number;
    endSample: number | null;
    takeId?: string;
    audioRegionId?: string;
    flipCandidateId?: string;
    previewCandidateId?: string;
    performanceJobId?: string;
    sampleType?: 'one_shot' | 'loop' | null;
    tempoBpm?: number | null;
    musicalKey?: string | null;
    estimatedStem?: boolean;
    estimatedStemRole?: EstimatedStemRole;
    sharedStemRoles?: EstimatedStemRole[];
    lineage: string[];
    reasonOverride?: string;
    reason: string;
  };
  type TrackPatch = Partial<Pick<ArrangementTrack, 'name' | 'muted' | 'solo' | 'gainDb' | 'pan'>>;
  type ClipPatch = Partial<Pick<ArrangementClip, 'timelineStartFrame' | 'muted' | 'gainDb' | 'pan' | 'fadeInFrames' | 'fadeOutFrames'>>;

  export let songId = '';
  export let active = false;
  export let dirty = false;
  export let plan: SongPlanRead | null = null;
  export let takes: ControlTake[] = [];
  export let requestedTakeId = '';
  export let requestedPreviewCandidateId = '';
  export let requestedEstimateTarget: { songId: string; clipId: string; assetId: string; sha256: string; requestId: number } | null = null;
  export let sourceRefreshToken = 0;
  export let takesState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  export let takesError = '';
  export let disabled = false;
  export let onSaveArrangement: (document: ArrangementDocument, summary: string, baseRevisionId?: string) => boolean | void | Promise<boolean | void> = () => false;

  let arrangementSessionId = 0;
  let saveRequestId = 0;
  let renderRequestId = 0;
  let protectionCapabilityRequestId = 0;
  let protectionCapability: ArrangementRecordingProtectionCapability | null = null;
  let protectionCapabilityState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let protectionCapabilityError = '';
  let workbench: AudioWorkbench = { assets: [], regions: [] };
  let previewSets: PreviewSetRead[] = [];
  let partPerformances: PartPerformanceRecord[] = [];
  let loading = false;
  let saving = false;
  let loadedSongId = '';
  let initializedPlanRevisionId = '';
  let arrangementBase: ArrangementDocument | null = null;
  let arrangementConflict = false;
  let loadErrors: string[] = [];
  let arrangementDraft: ArrangementDocument | null = null;
  let undoDraft: ArrangementDocument | null = null;
  let hasUndo = false;
  let selectedSourceKey = '';
  let selectedTrackId = '';
  let placeFrameInput = 0;
  let plannedSectionId = '';
  let plannedTickInput = 0;
  let newTrackName = 'Audio';
  let newTrackKind: ArrangementTrackKind = 'native_track';
  let statusMessage = '';
  let errorMessage = '';
  let renderReceipt: ArrangementRenderReceipt | null = null;
  let renderReceiptSongId = '';
  let renderHistory: ArrangementRenderRecord[] = [];
  let renderHistoryState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let renderHistoryError = '';
  let renderHistoryRequestId = 0;
  let arrangementViewWasActive = false;
  let renderAttemptedRevisionId = '';
  let renderReconciledRevisionId = '';
  let renderBusy = false;
  let renderError = '';
  let renderObservation: AbortController | null = null;
  let renderMessage = '';
  let renderDownloadError = '';
  let renderDownloadNotice = '';
  let downloadingArrangementAssetIds: string[] = [];
  let stemCapability: StemSeparationCapability | null = null;
  let stemCapabilityState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let stemCapabilityError = '';
  let stemJobs: StemSeparationJob[] = [];
  let stemJobsState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let stemJobsError = '';
  let stemInputAssetId = '';
  let stemRegionId = '';
  let stemModelName: 'htdemucs' | 'htdemucs_6s' = 'htdemucs';
  let stemBusy = false;
  let stemError = '';
  let stemMessage = '';
  let stemPollTimer: ReturnType<typeof setTimeout> | null = null;
  let stemJobsRequestId = 0;
  let tickEditByClip: Record<string, number> = {};
  let sectionEditByClip: Record<string, string> = {};
  let lastRequestedTakeId = '';
  let lastRequestedPreviewCandidateId = '';
  let lastSourceRefreshToken = 0;
  let estimateTarget: typeof requestedEstimateTarget = null;
  let lastEstimateRequest = '';
  let estimateSection: HTMLElement | undefined;
  let sourceCatalogRequestId = 0;

  const trackKinds: Array<{ value: ArrangementTrackKind; label: string }> = [
    { value: 'mix', label: 'Mix' },
    { value: 'native_track', label: 'Audio lane' },
    { value: 'estimated_stem', label: 'Estimated stem' },
    { value: 'sample', label: 'Sample' }
  ];

  $: sourceChoices = buildSourceChoices(workbench.assets, workbench.regions, takes, previewSets, renderHistory, stemJobs, songId, partPerformances);
  $: auditionAssets = buildAuditionAssets(sourceChoices);
  $: selectedSource = sourceChoices.find((source) => source.key === selectedSourceKey) ?? null;
  $: placeableSourceChoices = sourceChoices.filter((source) => canPlaceSource(source));
  $: stemSources = workbench.assets.filter((asset) => asset.role === 'source' && sameSong(asset.songId, songId));
  $: if (!stemSources.some((asset) => asset.asset.id === stemInputAssetId)) stemInputAssetId = estimateTarget?.songId === songId ? estimateTarget.assetId : stemSources[0]?.asset.id ?? '';
  $: if (active && requestedEstimateTarget?.songId === songId
    && `${songId}:${requestedEstimateTarget.requestId}` !== lastEstimateRequest) {
    lastEstimateRequest = `${songId}:${requestedEstimateTarget.requestId}`;
    estimateTarget = { ...requestedEstimateTarget };
    stemInputAssetId = estimateTarget.assetId;
    stemRegionId = '';
    stemError = ''; stemMessage = '';
    void focusEstimates(songId, lastEstimateRequest);
  }
  $: requestedEstimateSourceReady = !estimateTarget || stemSources.some(source =>
    source.asset.id.toLowerCase() === estimateTarget!.assetId.toLowerCase()
    && source.asset.sha256.toLowerCase() === estimateTarget!.sha256.toLowerCase());
  $: selectedStemModelName = stemModelName === 'htdemucs_6s' ? 'htdemucs_6s' as const : undefined;
  $: selectedStemCapability = stemCapability?.variants?.find(variant => variant.modelName === stemModelName) ?? (stemModelName === 'htdemucs' ? stemCapability : null);
  $: anyStemVariantAvailable = stemCapability?.available || stemCapability?.variants?.some(variant => variant.available);
  $: stemRangeChoices = workbench.regions.filter(region => region.sourceAssetId.toLowerCase() === stemInputAssetId.toLowerCase() && sameSong(region.songId, songId));
  $: selectedStemSavedRegion = stemRangeChoices.find(region => region.id === stemRegionId) ?? null;
  $: selectedStemRegion = selectedStemSavedRegion ? { startSample: selectedStemSavedRegion.startSample, endSample: selectedStemSavedRegion.endSample, sampleRateHz: selectedStemSavedRegion.sampleRateHz } : null;
  $: selectedStemRangeError = stemRegionId && !selectedStemSavedRegion ? 'The selected saved excerpt is unavailable. Refresh or choose it again; no whole-recording fallback is used.' : stemRegionError(stemSources.find(source => source.asset.id === stemInputAssetId), selectedStemRegion);
  $: selectedStemJob = stemJobs.find((job) => stemJobMatchesSelection(job, stemInputAssetId, selectedStemRegion, selectedStemModelName)) ?? null;
  $: activeStemJob = stemJobs.find((job) => job.status === 'accepted' || job.status === 'running') ?? null;
  $: currentDocument = plan?.currentRevision.document ?? null;
  $: savedArrangement = currentDocument?.arrangement ?? null;
  $: planRevisionId = plan?.currentRevision.id ?? null;
  $: if (renderObservation && (!active || planRevisionId !== renderAttemptedRevisionId)) renderObservation.abort();
  $: if (songId && songId !== loadedSongId) {
    renderObservation?.abort();
    arrangementSessionId++;
    saveRequestId++;
    renderRequestId++;
    protectionCapabilityRequestId++;
    saving = false;
    renderBusy = false;
    protectionCapability = null;
    protectionCapabilityState = 'idle';
    protectionCapabilityError = '';
    const changedSong = loadedSongId !== '';
    loadedSongId = songId;
    if (changedSong) {
      arrangementDraft = null;
      undoDraft = null;
      hasUndo = false;
      selectedSourceKey = '';
      selectedTrackId = '';
      tickEditByClip = {};
      sectionEditByClip = {};
      statusMessage = '';
      errorMessage = '';
      initializedPlanRevisionId = '';
      arrangementBase = null;
      arrangementConflict = false;
      renderReceipt = null;
      renderReceiptSongId = '';
      renderHistoryRequestId++;
      renderHistory = [];
      partPerformances = [];
      renderHistoryState = 'idle';
      renderHistoryError = '';
      renderAttemptedRevisionId = '';
      renderReconciledRevisionId = '';
      renderError = '';
      renderMessage = '';
      stopStemPoll();
      stemJobsRequestId++;
      stemCapability = null;
      stemCapabilityState = 'idle';
      stemCapabilityError = '';
      stemJobs = [];
      stemJobsState = 'idle';
      stemJobsError = '';
      stemInputAssetId = '';
      stemRegionId = '';
      stemModelName = 'htdemucs';
      stemError = '';
      stemMessage = '';
      lastRequestedTakeId = '';
      lastRequestedPreviewCandidateId = '';
      estimateTarget = null;
      lastEstimateRequest = '';
    }
    void loadSourceCatalog(songId);
    void loadRecordingProtectionCapability(songId);
    void loadStemCapability();
    void loadStemJobs(songId);
    if (active && arrangementViewWasActive) void loadRenderHistory(songId);
  }
  $: if (songId && sourceRefreshToken !== lastSourceRefreshToken) {
    lastSourceRefreshToken = sourceRefreshToken;
    void loadSourceCatalog(songId);
  }
  $: if (requestedTakeId && (requestedTakeId.toLowerCase() !== lastRequestedTakeId.toLowerCase()
    || requestedPreviewCandidateId.toLowerCase() !== lastRequestedPreviewCandidateId.toLowerCase())) {
    const requestedSource = requestedTakeSource(sourceChoices, requestedTakeId, requestedPreviewCandidateId);
    if (requestedSource) {
      selectedSourceKey = requestedSource.key;
      lastRequestedTakeId = requestedTakeId;
      lastRequestedPreviewCandidateId = requestedPreviewCandidateId;
    }
  }
  // Source-catalog reads can return the generic Take row before the PreviewSet
  // lineage row. Promote the candidate-specific row when it arrives.
  $: if (requestedTakeId && requestedPreviewCandidateId
    && requestedTakeId.toLowerCase() === lastRequestedTakeId.toLowerCase()
    && requestedPreviewCandidateId.toLowerCase() === lastRequestedPreviewCandidateId.toLowerCase()) {
    const previewSource = sourceChoices.find((source) => source.takeId?.toLowerCase() === requestedTakeId.toLowerCase()
      && source.previewCandidateId?.toLowerCase() === requestedPreviewCandidateId.toLowerCase());
    if (previewSource && previewSource.key !== selectedSourceKey) selectedSourceKey = previewSource.key;
  }
  $: if (active && !arrangementViewWasActive) {
    arrangementViewWasActive = true;
    if (songId) {
      // Preview/Take outputs can finish while Arrange is hidden.
      void loadSourceCatalog(songId);
      void loadRenderHistory(songId);
      void loadStemJobs(songId);
    }
  } else if (!active) {
    arrangementViewWasActive = false;
    stopStemPoll();
  }
  $: if (plan && plan.songId === songId && plan.currentRevision.id !== initializedPlanRevisionId) reconcileArrangementRevision(plan);
  function reconcileArrangementRevision(next: SongPlanRead) {
    const saved = next.currentRevision.document.arrangement ?? null;
    const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (equal(arrangementDraft, arrangementBase) || equal(arrangementDraft, saved)) {
      arrangementDraft = saved ? structuredClone(saved) : null;
      undoDraft = null;
      hasUndo = false;
      arrangementConflict = false;
    } else if (!equal(arrangementBase, saved)) {
      arrangementConflict = true;
    }
    if (!arrangementConflict) {
      arrangementBase = saved ? structuredClone(saved) : null;
      initializedPlanRevisionId = next.currentRevision.id;
    }
  }
  $: if (arrangementDraft && !selectedTrackId && arrangementDraft.tracks.length) selectedTrackId = arrangementDraft.tracks[0].id;
  $: if (!selectedSourceKey && sourceChoices.length) selectedSourceKey = sourceChoices[0].key;
  $: timelineEndFrame = Math.max(
    48000 * 10,
    ...(arrangementDraft?.clips ?? []).map((clip) => clip.timelineStartFrame + clipDurationFrames(clip, arrangementDraft?.renderSampleRateHz ?? 48000))
  );
  $: draftIssues = arrangementDraft ? validateDraft(arrangementDraft) : [];
  $: isDirty = arrangementDraft !== null && JSON.stringify(arrangementDraft) !== JSON.stringify(savedArrangement ?? null);
  $: dirty = isDirty;
  $: undoLockIssues = hasUndo ? lockedChanges(arrangementDraft, undoDraft) : [];
  $: restoreLockIssues = arrangementDraft ? lockedChanges(arrangementDraft, savedArrangement) : [];
  $: canUndo = hasUndo && !disabled && undoLockIssues.length === 0;
  $: canRestoreSaved = !disabled && isDirty && restoreLockIssues.length === 0;
  $: canRenderSaved = Boolean(
    savedArrangement && arrangementDraft && !isDirty && plan?.songId === songId && planRevisionId
      && !disabled && !saving && !renderBusy && renderAttemptedRevisionId !== planRevisionId
  );
  $: canRetrySaved = Boolean(
    savedArrangement && !isDirty && plan?.songId === songId && planRevisionId && !disabled && !saving && !renderBusy
      && renderAttemptedRevisionId === planRevisionId && renderReconciledRevisionId === planRevisionId
      && renderHistoryState === 'ready' && !renderHistory.some(render => !render.productionDisposition && render.planRevisionId.toLowerCase() === planRevisionId.toLowerCase())
  );
  // Pass all safety inputs explicitly so legacy Svelte reactivity refreshes
  // result buttons after draft edits, Undo, source reads and Song revisions.
  $: estimateStates = describeEstimateResults(stemJobs, arrangementDraft, arrangementBase, sourceChoices,
    stemSources, estimateTarget, disabled, saving, loading, stemJobsState, arrangementConflict,
    plan, initializedPlanRevisionId, songId);
  $: renderReceiptInHistory = Boolean(renderReceipt && renderHistory.some((render) => render.asset.id === renderReceipt?.asset.id && render.planRevisionId === renderReceipt?.planRevisionId && render.arrangementId === renderReceipt?.arrangementId));

  async function focusEstimates(owner: string, request: string) {
    await tick();
    if (!active || songId !== owner || lastEstimateRequest !== request) return;
    estimateSection?.scrollIntoView({ block: 'start' });
    estimateSection?.focus({ preventScroll: true });
  }

  function exactInteger(value: unknown): value is number {
    return Number.isSafeInteger(value) && Number(value) >= 0;
  }

  function requestedTakeSource(choices: SourceChoice[], takeId: string, previewCandidateId = ''): SourceChoice | undefined {
    const takeKey = takeId.toLowerCase();
    const candidateKey = previewCandidateId.toLowerCase();
    return (candidateKey
      ? choices.find((source) => source.takeId?.toLowerCase() === takeKey
        && source.previewCandidateId?.toLowerCase() === candidateKey)
      : undefined)
      ?? choices.find((source) => source.takeId?.toLowerCase() === takeKey);
  }

  function sourceReadiness(source: Omit<SourceChoice, 'reason'>): string {
    if (source.reasonOverride) return source.reasonOverride;
    if (!/^audio\//i.test(source.contentType)) return 'This asset is not exposed as audio.';
    if (!/^[a-f0-9]{64}$/i.test(source.sha256)) return 'An immutable SHA-256 is unavailable.';
    if (!Number.isSafeInteger(source.sampleRateHz) || !source.sampleRateHz || source.sampleRateHz! < 1) return 'Decoded sample rate is unavailable.';
    if (!Number.isSafeInteger(source.sampleCount) || !source.sampleCount || source.sampleCount! < 1) return 'Exact decoded frame count is unavailable; duration is not used to estimate it.';
    if (!exactInteger(source.startSample) || source.startSample >= source.sampleCount!) return 'Source sample range is unavailable or outside decoded audio.';
    if (source.endSample !== null && (!exactInteger(source.endSample) || source.endSample <= source.startSample || source.endSample > source.sampleCount!)) return 'Saved region bounds do not fit the decoded source.';
    return '';
  }

  function estimatedStemRoleLabel(role: EstimatedStemRole): string {
    return role.charAt(0).toUpperCase() + role.slice(1);
  }

  function literalSampleMetadataLabel(source: Pick<SourceChoice, 'sampleType' | 'tempoBpm' | 'musicalKey'>): string {
    const classification = source.sampleType === 'one_shot' ? 'One-shot'
      : source.sampleType === 'loop' ? 'Loop' : 'Unclassified (legacy)';
    const declared = [source.tempoBpm == null ? null : `${source.tempoBpm} BPM`, source.musicalKey || null]
      .filter(Boolean).join(' · ');
    return `${classification}${declared ? ` · Declared ${declared}` : ''}`;
  }

  function sameSong(left: string | null | undefined, right: string): boolean {
    return typeof left === 'string' && left.toLowerCase() === right.toLowerCase();
  }

  function addSavedRegionChoices(
    item: AudioLibraryAsset,
    regions: AudioWorkbench['regions'],
    ownerSongId: string,
    assetById: Map<string, AudioLibraryAsset>,
    addedRegionIds: Set<string>,
    add: (item: Omit<SourceChoice, 'reason'>) => void
  ) {
    for (const region of regions.filter((entry) => entry.sourceAssetId === item.asset.id && entry.songId === ownerSongId)) {
      if (addedRegionIds.has(region.id)) continue;
      addedRegionIds.add(region.id);
      const estimatedStemRegion = item.role === 'estimated_stem';
      const reasonOverride = region.intent === 'inspiration'
        ? 'This Inspiration region is reference-only and cannot be placed as arrangement audio.'
        : region.sampleRateHz !== item.decodeSampleRateHz
          ? 'The saved region rate differs from the exact decoded source rate.'
          : undefined;
      const sampleMetadata = region.intent === 'literal_sample'
        ? region as typeof region & { sampleType?: 'one_shot' | 'loop' | null; tempoBpm?: number | null; musicalKey?: string | null }
        : null;
      add({
        key: `region:${region.id}`, label: region.label || `Audio region ${region.id.slice(0, 8)}`,
        origin: region.intent === 'inspiration' ? 'Reference-only Inspiration region'
          : region.intent === 'literal_sample' ? `Saved literal sample · ${literalSampleMetadataLabel({ sampleType: sampleMetadata?.sampleType ?? null, tempoBpm: sampleMetadata?.tempoBpm ?? null, musicalKey: sampleMetadata?.musicalKey ?? null })}`
          : estimatedStemRegion ? 'Saved audio region · estimated stem' : 'Saved audio region · original source',
        assetId: item.asset.id, sha256: item.asset.sha256, contentType: item.asset.contentType,
        byteCount: item.asset.byteCount,
        sampleRateHz: region.sampleRateHz, sampleCount: item.sampleCount,
        startSample: region.startSample, endSample: region.endSample,
        audioRegionId: region.id,
        ...(sampleMetadata ? { sampleType: sampleMetadata.sampleType ?? null, tempoBpm: sampleMetadata.tempoBpm ?? null, musicalKey: sampleMetadata.musicalKey ?? null } : {}),
        estimatedStem: estimatedStemRegion,
        lineage: [
          `Region ${region.id}`, `${estimatedStemRegion ? 'Estimated stem' : 'Source'} ${item.asset.id}`,
          `${region.sampleRateHz.toLocaleString()} Hz region coordinates`
        ],
        ...(reasonOverride ? { reasonOverride } : {})
      });
      for (const set of region.flipSets) {
        for (const candidate of set.candidates) {
          const decoded = assetById.get(candidate.asset.id);
          add({
            key: `flip:${candidate.id}`, label: `Flip ${candidate.slot} · ${region.label || region.id.slice(0, 8)}`,
            origin: 'Saved Flip candidate', assetId: candidate.asset.id, sha256: candidate.asset.sha256,
            contentType: candidate.asset.contentType,
            byteCount: decoded?.asset.byteCount ?? candidate.asset.byteCount,
            sampleRateHz: decoded?.decodeSampleRateHz ?? candidate.asset.sampleRateHz,
            sampleCount: decoded?.sampleCount ?? candidate.asset.decodedSampleCount ?? null,
            startSample: 0, endSample: decoded?.sampleCount ?? candidate.asset.decodedSampleCount ?? null,
            audioRegionId: region.id, flipCandidateId: candidate.id,
            estimatedStem: estimatedStemRegion,
            lineage: [`Flip candidate ${candidate.id}`, `Region ${region.id}`, `Source ${region.sourceAssetId}`, `Slot ${candidate.slot}`]
          });
        }
      }
    }
  }

  function buildSourceChoices(
    assets: AudioLibraryAsset[],
    regions: AudioWorkbench['regions'],
    durableTakes: ControlTake[],
    sets: PreviewSetRead[],
    arrangementRenders: ArrangementRenderRecord[],
    separations: StemSeparationJob[],
    ownerSongId: string,
    performances: PartPerformanceRecord[] = []
  ): SourceChoice[] {
    const choices: SourceChoice[] = [];
    const ownedAssets = assets.filter((item) => sameSong(item.songId, ownerSongId));
    const estimatedIdentities = new Set(ownedAssets.filter(item => item.role === 'estimated_stem')
      .map(item => `${item.asset.id.toLowerCase()}:${item.asset.sha256.toLowerCase()}`));
    const add = (item: Omit<SourceChoice, 'reason'>) => {
      // Take, Preview, render and catalog aliases must retain the registered
      // same-Song estimate category for these exact immutable audio bytes.
      const classified = !item.estimatedStem && estimatedIdentities.has(`${item.assetId.toLowerCase()}:${item.sha256.toLowerCase()}`)
        ? { ...item, estimatedStem: true, origin: `${item.origin} · estimated`,
          lineage: [...item.lineage, 'Same-Song registered estimated audio; aliases require an Estimated stem track.'] }
        : item;
      choices.push({ ...classified, reason: sourceReadiness(classified) });
    };
    const sourceAssets = ownedAssets.filter((item) => item.role === 'source');
    const assetById = new Map(ownedAssets.map((item) => [item.asset.id, item]));
    const addedRegionIds = new Set<string>();
    for (const item of sourceAssets) {
      const take = durableTakes.find((entry) => entry.audio.id.toLowerCase() === item.asset.id.toLowerCase());
      add({
        key: `source:${item.asset.id}`, label: take?.name ?? item.fileName,
        origin: take ? 'Saved Take audio source' : 'Saved Song audio source',
        assetId: item.asset.id, sha256: item.asset.sha256, contentType: item.asset.contentType,
        byteCount: item.asset.byteCount,
        sampleRateHz: item.decodeSampleRateHz, sampleCount: item.sampleCount,
        startSample: 0, endSample: item.sampleCount,
        ...(take ? { takeId: take.id } : {}),
        lineage: [
          `Song audio source · ${item.asset.id}`,
          ...(take ? [`Take ${take.id}`, `Generation ${take.generationId}`] : [])
        ]
      });
      addSavedRegionChoices(item, regions, ownerSongId, assetById, addedRegionIds, add);
    }
    for (const item of ownedAssets.filter((entry) => entry.role === 'estimated_stem')) {
      addSavedRegionChoices(item, regions, ownerSongId, assetById, addedRegionIds, add);
      const job = separations.find((entry) => entry.stems.some((stem) => stem.assetId === item.asset.id));
      const sourceAssetId = item.sourceAssetId || job?.sourceAssetId;
      const linkedChoices = item.estimatedStemChoices?.length
        ? item.estimatedStemChoices
        : item.stemRole ? [{ assetId: item.asset.id, stemRole: item.stemRole, sharedStemRoles: item.sharedStemRoles }] : [];
      const choicesForThisAsset = linkedChoices.filter((choice) => choice.assetId.toLowerCase() === item.asset.id.toLowerCase());
      if (choicesForThisAsset.length) {
        for (const choice of choicesForThisAsset) {
          const linkedRoles = [...new Set([...(choice.sharedStemRoles ?? []), choice.stemRole])];
          const otherLinkedRoles = linkedRoles.filter((role) => role !== choice.stemRole);
          const roleLabel = estimatedStemRoleLabel(choice.stemRole);
          add({
            key: `estimated-stem:${item.asset.id}:${choice.stemRole}`,
            label: otherLinkedRoles.length
              ? `${roleLabel} (same saved audio as ${otherLinkedRoles.map(estimatedStemRoleLabel).join(', ')})`
              : roleLabel,
            origin: 'Local HTDemucs estimate',
            assetId: item.asset.id,
            sha256: item.asset.sha256,
            contentType: item.asset.contentType,
            byteCount: item.asset.byteCount,
            sampleRateHz: item.decodeSampleRateHz,
            sampleCount: item.sampleCount,
            startSample: 0,
            endSample: item.sampleCount,
            estimatedStem: true,
            estimatedStemRole: choice.stemRole,
            sharedStemRoles: linkedRoles,
            lineage: [
              `Estimated stem Asset ${item.asset.id}`,
              ...(linkedRoles.length > 1 ? [`Song-linked roles sharing this AssetId and audio hash: ${linkedRoles.map(estimatedStemRoleLabel).join(', ')}`] : []),
              ...(sourceAssetId ? [`Source audio ${sourceAssetId}`] : []),
              ...(job ? [`Stem job ${job.id}`, `Job status ${job.status}`] : []),
              `Decoded ${item.sampleCount.toLocaleString()} frames at ${item.decodeSampleRateHz.toLocaleString()} Hz`
            ]
          });
        }
        continue;
      }
      const stem = job?.stems.find((entry) => entry.assetId === item.asset.id);
      add({
        key: `estimated-stem:${item.asset.id}`,
        label: stem?.label ?? `${item.fileName} · estimated`,
        origin: 'Local HTDemucs stem · estimated',
        assetId: item.asset.id,
        sha256: item.asset.sha256,
        contentType: item.asset.contentType,
        byteCount: item.asset.byteCount,
        sampleRateHz: item.decodeSampleRateHz,
        sampleCount: item.sampleCount,
        startSample: 0,
        endSample: item.sampleCount,
        estimatedStem: true,
        lineage: [
          `Estimated stem Asset ${item.asset.id}`,
          ...(sourceAssetId ? [`Source audio ${sourceAssetId}`] : []),
          ...(job ? [`Stem job ${job.id}`, `Job status ${job.status}`] : []),
          `Decoded ${item.sampleCount.toLocaleString()} frames at ${item.decodeSampleRateHz.toLocaleString()} Hz`
        ]
      });
    }
    for (const item of ownedAssets.filter((entry) => entry.role === 'flip_candidate')) {
      if (choices.some((source) => source.assetId === item.asset.id && source.flipCandidateId)) continue;
      add({
        key: `flip-asset:${item.asset.id}`, label: `${item.fileName}${item.variant ? ` · ${item.variant}` : ''}`,
        origin: 'Flip derivative asset', assetId: item.asset.id, sha256: item.asset.sha256, contentType: item.asset.contentType,
        byteCount: item.asset.byteCount,
        sampleRateHz: item.decodeSampleRateHz, sampleCount: item.sampleCount,
        startSample: 0, endSample: item.sampleCount,
        lineage: [`Derivative asset ${item.asset.id}`, ...(item.sourceAssetId ? [`Source asset ${item.sourceAssetId}`] : []), 'Candidate record unavailable']
      });
    }
    for (const take of durableTakes) {
      if (choices.some((source) => source.key === `source:${take.audio.id}`)) continue;
      addTakeChoice(add, take, `take:${take.id}`, 'Saved Take', undefined);
    }
    for (const performance of performances) {
      const audio = performance.audio;
      if (!sameSong(performance.songId, ownerSongId) || performance.status !== 'completed' || !audio) continue;
      add({key: `performance:${performance.id}`, label: `${performance.partId} · recorded part`,
        origin: 'Saved score performance', assetId: audio.id, sha256: audio.sha256,
        contentType: audio.contentType, byteCount: audio.byteCount,
        sampleRateHz: audio.sampleRateHz, sampleCount: audio.sampleCount,
        startSample: 0, endSample: audio.sampleCount, performanceJobId: performance.id,
        lineage: [`Part recording ${performance.id}`, `Plan revision ${performance.revisionId}`, `Part ${performance.partId}`]});
    }
    for (const render of arrangementRenders) {
      add({
        key: `arrangement-render:${render.id}`,
        label: `${render.productionDisposition?'Unaccepted candidate':'Arrangement render'} · revision ${render.planRevisionId.slice(0, 8)}`,
        origin: 'Saved arrangement WAV',
        assetId: render.asset.id,
        sha256: render.asset.sha256,
        contentType: render.asset.contentType,
        byteCount: render.asset.byteCount,
        sampleRateHz: render.sampleRateHz,
        sampleCount: render.decodedSampleCount,
        startSample: 0,
        endSample: render.decodedSampleCount,
        lineage: [
          `Arrangement render ${render.id}`,
          `Plan revision ${render.planRevisionId}`,
          `${render.sourceAssetIds.length} source Asset${render.sourceAssetIds.length === 1 ? '' : 's'}: ${render.sourceAssetIds.join(', ')}`
        ]
      });
    }
    for (const set of sets.filter((entry) => entry.songId === ownerSongId)) {
      for (const candidate of set.candidates) {
        if (candidate.takes.length) {
          for (const take of candidate.takes) {
            addTakeChoice(add, take, `preview:${candidate.id}:${take.id}`, `Preview ${candidate.slot} Take`, candidate.id, set.id);
          }
        } else if (candidate.audio) {
          add({
            key: `preview-audio:${candidate.id}`, label: `Preview ${candidate.slot} audio · ${candidate.id.slice(0, 8)}`,
            origin: 'Preview candidate output', assetId: candidate.audio.id, sha256: candidate.audio.sha256,
            contentType: candidate.audio.contentType, sampleRateHz: null, sampleCount: null,
            startSample: 0, endSample: null, previewCandidateId: candidate.id,
            lineage: [`Preview set ${set.id}`, `Candidate ${candidate.id}`, 'No exact decoded sample metadata in this Preview receipt']
          });
        }
      }
    }
    return choices;
  }

  function addTakeChoice(
    add: (item: Omit<SourceChoice, 'reason'>) => void,
    take: ControlTake,
    key: string,
    origin: string,
    previewCandidateId?: string,
    previewSetId?: string
  ) {
    const decodedCount = take.audio.decodedSampleCount;
    add({
      key, label: take.name, origin, assetId: take.audio.id, sha256: take.audio.sha256,
      contentType: take.audio.contentType, byteCount: take.audio.byteCount, sampleRateHz: take.audio.sampleRateHz,
      sampleCount: decodedCount ?? null, startSample: 0, endSample: decodedCount ?? null,
      takeId: take.id, ...(previewCandidateId ? { previewCandidateId } : {}),
      lineage: [
        `Take ${take.id}`, `Generation ${take.generationId}`,
        ...(take.commit ? [`Commit ${take.commit.id}`, `Plan revision ${take.commit.planRevisionId}`] : []),
        ...(previewSetId ? [`Preview set ${previewSetId}`, `Preview candidate ${previewCandidateId}`] : []),
        `Audio asset ${take.audio.id}`
      ]
    });
  }

  function canPlaceSource(source: SourceChoice): boolean {
    return !source.reason;
  }

  function buildAuditionAssets(choices: SourceChoice[]) {
    const assets: Record<string, { url: string; sha256: string; contentType: string; sampleRateHz: number; sampleCount: number; byteCount?: number }> = {};
    for (const source of choices) {
      if (source.reason || !source.sampleRateHz || !source.sampleCount) continue;
      const key = source.assetId.toLowerCase();
      if (assets[key]) continue;
      assets[key] = {
        url: contentUrl(`/v1/assets/${encodeURIComponent(source.assetId)}/content`),
        sha256: source.sha256,
        contentType: source.contentType,
        sampleRateHz: source.sampleRateHz,
        sampleCount: source.sampleCount,
        ...(source.byteCount ? { byteCount: source.byteCount } : {})
      };
    }
    return assets;
  }

  function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function replaceDraft(next: ArrangementDocument | null) {
    if (disabled || JSON.stringify(next) === JSON.stringify(arrangementDraft)) return;
    undoDraft = arrangementDraft ? structuredClone(arrangementDraft) : null;
    hasUndo = true;
    arrangementDraft = next ? structuredClone(next) : null;
    if (arrangementDraft && selectedTrackId && !arrangementDraft.tracks.some((track) => track.id === selectedTrackId)) {
      selectedTrackId = arrangementDraft.tracks[0]?.id ?? '';
    }
  }

  function valueAtPath(value: Record<string, unknown>, path: string): unknown {
    return path.split('.').reduce<unknown>((current, key) => {
      if (!current || typeof current !== 'object') return undefined;
      return (current as Record<string, unknown>)[key];
    }, value);
  }

  function lockedChanges(current: ArrangementDocument | null, target: ArrangementDocument | null): string[] {
    if (!current) return [];
    const issues: string[] = [];
    for (const track of current.tracks) {
      const next = target?.tracks.find((item) => item.id === track.id);
      if (!next && track.locks.length) {
        issues.push(`Track ${track.name} has protected properties and cannot be removed by this change.`);
        continue;
      }
      if (next) {
        for (const property of track.locks) {
          if (JSON.stringify(valueAtPath(track as unknown as Record<string, unknown>, property)) !== JSON.stringify(valueAtPath(next as unknown as Record<string, unknown>, property))) {
            issues.push(`Track ${track.name} protects ${property}.`);
          }
        }
      }
    }
    for (const clip of current.clips) {
      const next = target?.clips.find((item) => item.id === clip.id);
      if (!next && clip.locks.length) {
        issues.push(`Clip ${clip.id.slice(0, 8)} has protected properties and cannot be removed by this change.`);
        continue;
      }
      if (next) {
        for (const property of clip.locks) {
          if (JSON.stringify(valueAtPath(clip as unknown as Record<string, unknown>, property)) !== JSON.stringify(valueAtPath(next as unknown as Record<string, unknown>, property))) {
            issues.push(`Clip ${clip.id.slice(0, 8)} protects ${property}.`);
          }
        }
      }
    }
    return [...new Set(issues)];
  }

  function trackPropertyLocked(track: ArrangementTrack, property: string): boolean {
    const protectedClips = [...(arrangementDraft?.clips ?? []), ...(arrangementBase?.clips ?? [])].filter(clip => clip.recordingProtection === 'exact_master_pcm');
    if (property === 'solo' && protectedClips.length) return true;
    if (['muted', 'gainDb', 'pan'].includes(property) && protectedClips.some(clip => clip.trackId === track.id)) return true;
    return track.locks.includes(property);
  }

  function clipPropertyLocked(clip: ArrangementClip, property: string): boolean {
    const exact = clip.recordingProtection === 'exact_master_pcm' || arrangementBase?.clips.some(saved => saved.id === clip.id && saved.recordingProtection === 'exact_master_pcm');
    if (exact && (property.startsWith('source') || ['trackId', 'timelineStartFrame', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames'].includes(property))) return true;
    return clip.locks.includes(property) || (property.startsWith('source.') && clip.locks.includes('source'));
  }

  function clipHasLocks(clip: ArrangementClip): boolean {
    return clip.locks.length > 0 || clip.recordingProtection === 'exact_master_pcm' || Boolean(arrangementBase?.clips.some(saved => saved.id === clip.id && saved.recordingProtection === 'exact_master_pcm'));
  }

  function canMoveClip(clip: ArrangementClip): boolean {
    return !clipPropertyLocked(clip, 'timelineStartFrame')
      && !(clip.musicalAnchor && clipPropertyLocked(clip, 'musicalAnchor'));
  }

  function canSplitClip(clip: ArrangementClip, outputRate: number): boolean {
    if (clipHasLocks(clip) || clip.source.endSample - clip.source.startSample < 2) return false;
    const splitSample = clip.source.startSample + Math.floor((clip.source.endSample - clip.source.startSample) / 2);
    const leftFrames = frameAtSample(splitSample, outputRate, clip.source.sampleRateHz)
      - frameAtSample(clip.source.startSample, outputRate, clip.source.sampleRateHz);
    const rightFrames = frameAtSample(clip.source.endSample, outputRate, clip.source.sampleRateHz)
      - frameAtSample(splitSample, outputRate, clip.source.sampleRateHz);
    return leftFrames > 0 && rightFrames > 0 && clip.fadeInFrames <= leftFrames && clip.fadeOutFrames <= rightFrames;
  }

  function canRemoveTrack(track: ArrangementTrack): boolean {
    return !track.locks.length && !(arrangementDraft?.clips ?? []).some((clip) => clip.trackId === track.id && clipHasLocks(clip));
  }

  function undoDraftEdit() {
    if (!canUndo) return;
    const previous = undoDraft ? structuredClone(undoDraft) : null;
    arrangementDraft = previous;
    undoDraft = null;
    hasUndo = false;
    tickEditByClip = {};
    sectionEditByClip = {};
    if (arrangementDraft && !arrangementDraft.tracks.some((track) => track.id === selectedTrackId)) {
      selectedTrackId = arrangementDraft.tracks[0]?.id ?? '';
    }
    statusMessage = 'Undid the last unsaved arrangement edit.';
    errorMessage = '';
  }

  async function loadSourceCatalog(ownerSongId: string) {
    const requestId = ++sourceCatalogRequestId;
    loading = true;
    loadErrors = [];
    const [audioResult, previewResult, performanceResult] = await Promise.allSettled([
      getAudioWorkbenchCatalog(ownerSongId),
      listPreviewSets(ownerSongId),
      listPartPerformances(ownerSongId)
    ]);
    if (songId !== ownerSongId || loadedSongId !== ownerSongId || requestId !== sourceCatalogRequestId) return;
    if (audioResult.status === 'fulfilled') workbench = audioResult.value;
    else {
      workbench = { assets: [], regions: [] };
      loadErrors = [...loadErrors, `Song audio sources could not be loaded: ${errorText(audioResult.reason)}`];
    }
    if (previewResult.status === 'fulfilled') previewSets = previewResult.value.previewSets;
    else {
      previewSets = [];
      loadErrors = [...loadErrors, `Saved Preview lineage could not be loaded: ${errorText(previewResult.reason)}`];
    }
    if (performanceResult.status === 'fulfilled') partPerformances = performanceResult.value.performances;
    else {
      partPerformances = [];
      loadErrors = [...loadErrors, `Saved part recordings could not be loaded: ${errorText(performanceResult.reason)}`];
    }
    if (!arrangementDraft) {
      const saved = plan?.songId === ownerSongId ? plan.currentRevision.document.arrangement : null;
      if (saved) {
        arrangementDraft = structuredClone(saved);
        undoDraft = null;
        hasUndo = false;
        arrangementBase = structuredClone(saved);
        initializedPlanRevisionId = plan?.currentRevision.id ?? initializedPlanRevisionId;
      }
    }
    loading = false;
  }

  async function loadRecordingProtectionCapability(ownerSongId: string) {
    const requestId = ++protectionCapabilityRequestId;
    const sessionId = arrangementSessionId;
    protectionCapabilityState = 'loading';
    protectionCapabilityError = '';
    try {
      const result = await getArrangementRecordingProtectionCapability(ownerSongId);
      if (songId !== ownerSongId || requestId !== protectionCapabilityRequestId || sessionId !== arrangementSessionId) return;
      if (!exactRecordingCapability(result.recordingProtection)) throw new Error('The server did not confirm the supported exact-recording contract.');
      protectionCapability = result.recordingProtection;
      protectionCapabilityState = 'ready';
    } catch (error) {
      if (songId !== ownerSongId || requestId !== protectionCapabilityRequestId || sessionId !== arrangementSessionId) return;
      protectionCapability = null;
      protectionCapabilityState = 'error';
      protectionCapabilityError = errorText(error);
    }
  }

  function toggleRecordingProtection(clipId: string, enabled: boolean) {
    if (!arrangementDraft || disabled || saving || arrangementConflict || plan?.songId !== songId || initializedPlanRevisionId !== plan.currentRevision.id) return;
    const clip = arrangementDraft.clips.find(clip => clip.id === clipId);
    if (!clip || (enabled && !exactRecordingCapability(protectionCapability))) return;
    const issues = enabled ? recordingProtectionLayoutIssues(arrangementDraft, clipId) : [];
    if (issues.length) { errorMessage = issues[0]; return; }
    const next = structuredClone(arrangementDraft);
    const target = next.clips.find(clip => clip.id === clipId)!;
    if (enabled) target.recordingProtection = 'exact_master_pcm';
    else delete target.recordingProtection;
    replaceDraft(next);
    errorMessage = '';
    statusMessage = enabled
      ? 'Exact protection staged. Save the Plan, then render to check the actual source format and unchanged export samples.'
      : 'Protection removal staged. Save this revision before changing a previously protected recording or its mix.';
  }

  async function loadStemCapability() {
    stemCapabilityState = 'loading';
    stemCapabilityError = '';
    try {
      stemCapability = await getStemSeparationCapability();
      stemCapabilityState = 'ready';
    } catch (error) {
      stemCapability = null;
      stemCapabilityState = 'error';
      stemCapabilityError = errorText(error);
    }
  }

  function stopStemPoll() {
    if (stemPollTimer) clearTimeout(stemPollTimer);
    stemPollTimer = null;
  }

  function scheduleStemPoll(ownerSongId: string) {
    stopStemPoll();
    if (!isPollingVisible() || !active || songId !== ownerSongId || !stemJobs.some((job) => job.status === 'accepted' || job.status === 'running')) return;
    stemPollTimer = setTimeout(() => { if (isPollingVisible()) void loadStemJobs(ownerSongId); }, 1500);
  }

  async function loadStemJobs(ownerSongId: string) {
    const requestId = ++stemJobsRequestId;
    if (stemJobsState === 'idle') stemJobsState = 'loading';
    stemJobsError = '';
    try {
      const result = await listStemSeparationJobs(ownerSongId);
      if (songId !== ownerSongId || requestId !== stemJobsRequestId) return;
      const priorSuccessIds = new Set(stemJobs.filter((job) => job.status === 'succeeded').map((job) => job.id));
      stemJobs = result.jobs;
      stemJobsState = 'ready';
      const newlySucceeded = stemJobs.some((job) => job.status === 'succeeded' && !priorSuccessIds.has(job.id));
      if (newlySucceeded) {
        // Share the catalog request guard with mutation and activation refreshes.
        await loadSourceCatalog(ownerSongId);
        if (songId !== ownerSongId || requestId !== stemJobsRequestId) return;
        stemMessage = 'Estimates are saved. Audition each result below. To reconstruct only one, open Sources & recordings, Refresh audio, and select its named estimated stem. The full mix is not substituted.';
      }
      scheduleStemPoll(ownerSongId);
    } catch (error) {
      if (songId !== ownerSongId || requestId !== stemJobsRequestId) return;
      stemJobsState = 'error';
      stemJobsError = errorText(error);
      stopStemPoll();
    }
  }

  async function refreshStemJobs(ownerSongId: string) {
    if (!ownerSongId || stemBusy) return;
    stemJobsState = 'loading';
    await loadStemJobs(ownerSongId);
  }

  async function separateSelectedSource() {
    if (disabled || stemBusy || !selectedStemCapability?.available || !requestedEstimateSourceReady || selectedStemRangeError || stemJobsState !== 'ready'
      || stemJobs.some((job) => job.status === 'accepted' || job.status === 'running')) return;
    const ownerSongId = songId;
    const source = stemSources.find((entry) => entry.asset.id === stemInputAssetId);
    if (!source || (estimateTarget && (source.asset.id.toLowerCase() !== estimateTarget.assetId.toLowerCase() || source.asset.sha256.toLowerCase() !== estimateTarget.sha256.toLowerCase()))) {
      stemError = 'Choose the exact saved Song audio source before separating.';
      return;
    }
    const sourceRegion = selectedStemRegion ? { ...selectedStemRegion } : undefined;
    const modelName = selectedStemModelName;
    if (stemJobs.some((job) => stemJobMatchesSelection(job, source.asset.id, sourceRegion, modelName))) {
      stemError = 'A retained stem job already exists for this source. Review its status and outputs before starting another run.';
      return;
    }
    stemBusy = true;
    stemError = '';
    stemMessage = '';
    try {
      // The same immutable Song/source identity retains its request key across
      // lost responses, panel remounts and explicit recovery clicks.
      const idempotencyKey = await stemSeparationKey(ownerSongId, source.asset.id, source.asset.sha256, sourceRegion, modelName);
      if (songId !== ownerSongId || !selectedStemCapability?.available || stemInputAssetId !== source.asset.id || !sameStemRegion(sourceRegion, selectedStemRegion) || modelName !== selectedStemModelName) return;
      const result = await startStemSeparation(ownerSongId, source.asset.id, idempotencyKey, sourceRegion, modelName);
      if (songId !== ownerSongId) return;
      stemMessage = result.reused
        ? `Opened retained ${result.job.status} results for this saved source.`
        : `Started one local separation job for ${sourceRegion ? 'the exact selected excerpt' : 'the complete recording'}. All ${modelName ? 'six' : 'four'} outputs will be labeled estimated.`;
      await loadStemJobs(ownerSongId);
    } catch (error) {
      if (songId !== ownerSongId) return;
      stemError = errorText(error);
      // The POST may have committed even when its response was lost. Keep the
      // control disabled until the retained job list has been reconciled.
      stemJobsState = 'loading';
      await loadStemJobs(ownerSongId);
    } finally {
      stemBusy = false;
    }
  }

  async function loadRenderHistory(ownerSongId: string) {
    const requestedRevisionId = planRevisionId;
    const requestId = ++renderHistoryRequestId;
    renderHistoryState = 'loading';
    renderHistoryError = '';
    try {
      const result = await listArrangementRenders(ownerSongId);
      if (songId !== ownerSongId || requestId !== renderHistoryRequestId) return;
      renderHistory = result.renders;
      renderHistoryState = 'ready';
      if (planRevisionId === requestedRevisionId) renderReconciledRevisionId = requestedRevisionId ?? '';
    } catch (error) {
      if (songId !== ownerSongId || requestId !== renderHistoryRequestId) return;
      renderHistoryState = 'error';
      renderHistoryError = `Saved arrangement render history could not be loaded: ${errorText(error)}`;
    }
  }

  function makeArrangement(): ArrangementDocument {
    return {
      schemaVersion: 1,
      id: crypto.randomUUID(),
      renderSampleRateHz: 48000,
      grid: arrangementGridFromComposition(currentDocument?.composition, planRevisionId),
      tracks: [],
      clips: []
    };
  }

  function startArrangement() {
    if (disabled) return;
    let draft: ArrangementDocument;
    try {
      draft = savedArrangement ? structuredClone(savedArrangement) : makeArrangement();
    } catch (error) {
      errorMessage = `Arrangement could not be started: ${errorText(error)}`;
      statusMessage = '';
      return;
    }
    undoDraft = null;
    hasUndo = false;
    tickEditByClip = {};
    sectionEditByClip = {};
    if (savedArrangement) arrangementDraft = draft;
    else replaceDraft(draft);
    selectedTrackId = draft.tracks[0]?.id ?? '';
    statusMessage = savedArrangement ? 'Loaded the saved arrangement draft.' : 'Started an unsaved arrangement on this Song Plan.';
    errorMessage = '';
  }


  function makeTrack(name: string, kind: ArrangementTrackKind, role: string | null = null): ArrangementTrack {
    return { id: crypto.randomUUID(), name, kind, role, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
  }

  function clipForSource(source: SourceChoice, track: ArrangementTrack,
    placement: Pick<ArrangementClip, 'timelineStartFrame' | 'sectionInstanceId' | 'musicalAnchor'>): ArrangementClip {
    if (!canPlaceSource(source)) throw new Error(source.reason);
    if (source.estimatedStem && track.kind !== 'estimated_stem') throw new Error('Estimated stem audio can only be placed on an Estimated stem track.');
    if (!source.estimatedStem && track.kind === 'estimated_stem') throw new Error('An Estimated stem track only accepts audio labeled as an estimated stem.');
    return {
      id: crypto.randomUUID(), trackId: track.id,
      source: {
        assetId: source.assetId, sha256: source.sha256,
        sampleRateHz: source.sampleRateHz!, startSample: source.startSample, endSample: source.endSample!,
        ...(source.takeId ? { takeId: source.takeId } : {}),
        ...(source.audioRegionId ? { audioRegionId: source.audioRegionId } : {}),
        ...(source.flipCandidateId ? { flipCandidateId: source.flipCandidateId } : {}),
        ...(source.previewCandidateId ? { previewCandidateId: source.previewCandidateId } : {}),
        ...(source.performanceJobId ? { performanceJobId: source.performanceJobId } : {})
      },
      ...placement, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: []
    };
  }

  function describeEstimateResults(jobs: StemSeparationJob[], ..._safetyInputs: unknown[]) {
    return new Map(jobs.map(job => {
      const clip = keptEstimateClip(job);
      return [job.id, {
        blocker: coherentEstimateBlocker(job), placementBlocker: estimateDraftBlocker(), hasChosenClip: Boolean(clip),
        sectionRecordingRetained: Boolean(clip && plan?.currentRevision.document.planAudio?.bindings.some(binding =>
          binding.clipId === clip.id && binding.assetId.toLowerCase() === clip.source.assetId.toLowerCase()
          && binding.sha256.toLowerCase() === clip.source.sha256.toLowerCase())),
        availableRoles: job.stems.filter(stem => sourceForEstimate(job, stem)).map(stem => stem.name)
      }] as const;
    }));
  }

  function sourceForEstimate(job: StemSeparationJob, stem: EstimatedStemOutput): SourceChoice | undefined {
    if (job.status !== 'succeeded' || !sameSong(job.songId, songId) || stem.estimated !== true) return undefined;
    return sourceChoices.find(source => source.estimatedStem && (source.estimatedStemRole === stem.name || source.estimatedStemRole === undefined)
      && source.assetId.toLowerCase() === stem.assetId.toLowerCase()
      && source.sha256.toLowerCase() === stem.sha256.toLowerCase()
      && source.sampleRateHz === stem.sampleRateHz && source.sampleCount === stem.sampleCount
      && source.startSample === 0 && source.endSample === stem.sampleCount && canPlaceSource(source));
  }

  function keptEstimateClip(job: StemSeparationJob): ArrangementClip | undefined {
    if (!estimateTarget || !sameSong(estimateTarget.songId, songId)
      || job.sourceAssetId.toLowerCase() !== estimateTarget.assetId.toLowerCase()
      || job.sourceSha256.toLowerCase() !== estimateTarget.sha256.toLowerCase()) return undefined;
    return arrangementDraft?.clips.find(clip => clip.id === estimateTarget!.clipId
      && clip.source.assetId.toLowerCase() === estimateTarget!.assetId.toLowerCase()
      && clip.source.sha256.toLowerCase() === estimateTarget!.sha256.toLowerCase());
  }

  function estimateDraftBlocker(): string {
    if (disabled || saving) return 'Wait for the current Song operation to finish.';
    if (!arrangementDraft) return 'Open an arrangement draft first.';
    if (arrangementConflict || plan?.songId !== songId || initializedPlanRevisionId !== plan.currentRevision.id) return 'Reload and reconcile the current Song revision first.';
    if (loading || stemJobsState !== 'ready') return 'Wait for the saved source and result catalogs.';
    return '';
  }

  function coherentEstimateBlocker(job: StemSeparationJob): string {
    if (job.sourceRegion) return 'These estimates cover only the saved excerpt. They cannot replace a whole recording; audition them or choose their placement explicitly.';
    const blocked = estimateDraftBlocker();
    if (blocked) return blocked;
    const original = keptEstimateClip(job);
    if (!original || !arrangementDraft) return 'Open estimates from the specific kept recording in your Song to choose its placement.';
    const source = stemSources.find(source => source.asset.id.toLowerCase() === job.sourceAssetId.toLowerCase()
      && source.asset.sha256.toLowerCase() === job.sourceSha256.toLowerCase());
    if (!source || original.source.sampleRateHz !== source.decodeSampleRateHz || original.source.startSample !== 0
      || original.source.endSample !== source.sampleCount || original.source.audioRegionId || original.source.flipCandidateId || original.playbackRate !== 1) {
      return 'This clip is trimmed or its complete source is unverified. Audition or explicitly add individual full estimates instead; no trim or replacement is inferred.';
    }
    const track = arrangementDraft.tracks.find(track => track.id === original.trackId);
    if (!track || track.kind === 'estimated_stem') return 'Choose the original kept recording, rather than an estimate.';
    if (clipPropertyLocked(original, 'muted')) return 'This recording protects its mix contribution or mute state. Keep that protection; individual estimates can be added muted.';
    if (original.muted || track.muted || (arrangementDraft.tracks.some(item => item.solo) && !track.solo)) return 'The chosen recording is already muted or outside the solo selection. Review the current mix before using estimates.';
    const expectedRoles = stemJobRoles(job);
    const receipt = job.receipt;
    const manifest = receipt?.separationManifest as Record<string, unknown> | undefined;
    const alignment = manifest?.alignment as Record<string, unknown> | undefined;
    const processing = receipt?.processing as Record<string, unknown> | undefined;
    const assets = receipt?.assetManifest as Array<Record<string, unknown>> | undefined;
    if (job.status !== 'succeeded' || !sameSong(job.songId, songId) || receipt?.estimated !== true
      || receipt?.family !== (job.modelName ? 'htdemucs_6stems' : 'htdemucs') || (job.modelName && receipt?.modelName !== job.modelName) || !sameSong(String(receipt?.songId ?? ''), songId)
      || receipt?.jobId !== job.id || receipt?.sourceAssetId !== job.sourceAssetId || receipt?.sourceSha256 !== job.sourceSha256
      || manifest?.complete !== true || manifest?.category !== 'estimated_separated_source'
      || alignment?.policy !== 'shared_normalized_source_frame_zero' || alignment?.sourceStartFrame !== 0 || alignment?.destinationStartFrame !== 0
      || alignment?.allOutputFramesEqual !== true || alignment?.noTrimOrPad !== true || alignment?.sampleRateHz !== 44100
      || !exactInteger(alignment?.sampleCount) || !alignment.sampleCount || processing?.originalSampleRateHz !== source.decodeSampleRateHz
      || !Array.isArray(assets) || !expectedRoles.length || assets.length !== expectedRoles.length || job.stems.length !== expectedRoles.length
      || expectedRoles.some(role => job.stems.filter(stem => stem.name === role).length !== 1)
      || Math.abs(alignment.sampleCount - frameAtSample(source.sampleCount, 44100, source.decodeSampleRateHz)) > 1
      || job.stems.some(stem => stem.sampleRateHz !== alignment.sampleRateHz || stem.sampleCount !== alignment.sampleCount
        || !sourceForEstimate(job, stem) || !assets.some(asset => asset && typeof asset === 'object' && asset.name === stem.name && asset.assetId === stem.assetId
          && asset.sha256 === stem.sha256 && asset.sampleRateHz === stem.sampleRateHz && asset.sampleCount === stem.sampleCount))) {
      return 'The saved result does not prove a complete, frame-zero-aligned model-specific estimate set for this recording. Use individual auditions or explicitly placed full estimates.';
    }
    if (job.stems.some(stem => estimateAlreadyPlaced(stem, original.timelineStartFrame))) return 'An estimate from this result is already at the chosen placement. Review those tracks before adding another set.';
    return '';
  }

  function estimateAlreadyPlaced(stem: EstimatedStemOutput, frame: number): boolean {
    return Boolean(arrangementDraft?.clips.some(clip => clip.source.assetId.toLowerCase() === stem.assetId.toLowerCase()
      && clip.source.sha256.toLowerCase() === stem.sha256.toLowerCase() && clip.timelineStartFrame === frame
      && arrangementDraft?.tracks.some(track => track.id === clip.trackId && track.kind === 'estimated_stem' && track.role === stem.name)));
  }

  function stageEstimateDraft(next: ArrangementDocument, message: string): boolean {
    if (!arrangementDraft || estimateDraftBlocker()) return false;
    const issues = [...lockedChanges(arrangementDraft, next), ...lockedChanges(arrangementBase, next), ...validateDraft(next)];
    if (issues.length) { errorMessage = issues[0]; stemError = issues[0]; return false; }
    replaceDraft(next);
    statusMessage = message; stemMessage = message; errorMessage = ''; stemError = '';
    return true;
  }

  function useEditableEstimates(job: StemSeparationJob) {
    const blocked = coherentEstimateBlocker(job);
    if (blocked || !arrangementDraft) { stemError = blocked; return; }
    const original = keptEstimateClip(job)!;
    const originalTrack = arrangementDraft.tracks.find(track => track.id === original.trackId)!;
    const next = structuredClone(arrangementDraft);
    for (const role of stemJobRoles(job)) {
      const stem = job.stems.find(stem => stem.name === role)!;
      const source = sourceForEstimate(job, stem)!;
      const track = { ...makeTrack(`${estimatedStemRoleLabel(role)} (estimated)`, 'estimated_stem', role),
        gainDb: originalTrack.gainDb, pan: originalTrack.pan, solo: originalTrack.solo };
      const clip = clipForSource(source, track, { timelineStartFrame: original.timelineStartFrame,
        ...(original.sectionInstanceId ? { sectionInstanceId: original.sectionInstanceId } : {}),
        ...(original.musicalAnchor ? { musicalAnchor: { ...original.musicalAnchor } } : {}) });
      Object.assign(clip, { gainDb: original.gainDb, pan: original.pan, fadeInFrames: original.fadeInFrames, fadeOutFrames: original.fadeOutFrames });
      next.tracks.push(track); next.clips.push(clip);
    }
    next.clips.find(clip => clip.id === original.id)!.muted = true;
    stageEstimateDraft(next, `Staged ${stemJobRoles(job).length} editable estimated tracks at the kept recording’s start. The original clip is retained and muted in this draft. Save the arrangement to keep it, or Undo last edit to restore the mix.`);
  }

  function addIndividualEstimate(job: StemSeparationJob, stem: EstimatedStemOutput) {
    const blocked = estimateDraftBlocker();
    const source = sourceForEstimate(job, stem);
    if (blocked || !source || !arrangementDraft) { stemError = blocked || 'The saved estimate needs its exact registered audio before placement.'; return; }
    const original = keptEstimateClip(job);
    if (estimateTarget && job.sourceAssetId.toLowerCase() === estimateTarget.assetId.toLowerCase() && !original) {
      stemError = 'The chosen kept clip has changed. Open estimates again from the current recording.'; return;
    }
    const frame = (job.sourceRegion ? undefined : original?.timelineStartFrame) ?? Math.max(0, Math.floor(Number(placeFrameInput) || 0));
    if (estimateAlreadyPlaced(stem, frame)) { stemMessage = 'This estimate is already at that placement. Review its existing track.'; return; }
    const track = makeTrack(`${estimatedStemRoleLabel(stem.name)} (estimated)`, 'estimated_stem', stem.name);
    const clip = clipForSource(source, track, { timelineStartFrame: frame,
      ...(!job.sourceRegion && original?.sectionInstanceId ? { sectionInstanceId: original.sectionInstanceId } : {}),
      ...(!job.sourceRegion && original?.musicalAnchor ? { musicalAnchor: { ...original.musicalAnchor } } : {}) });
    clip.muted = true;
    const next = { ...arrangementDraft, tracks: [...arrangementDraft.tracks, track], clips: [...arrangementDraft.clips, clip] };
    if (stageEstimateDraft(next, `Staged the ${job.sourceRegion ? 'excerpt' : 'full'} ${stem.name} estimate muted at timeline frame ${frame.toLocaleString()}. The original clip is unchanged. Review its extent and alignment before unmuting, then save the arrangement.`)) {
      selectedSourceKey = source.key; selectedTrackId = track.id;
    }
  }

  function addTrack() {
    if (!arrangementDraft || disabled) return;
    const track = makeTrack(newTrackName.trim() || `Track ${arrangementDraft.tracks.length + 1}`, newTrackKind);
    replaceDraft({ ...arrangementDraft, tracks: [...arrangementDraft.tracks, track] });
    selectedTrackId = track.id;
    statusMessage = `Added ${track.name}. Save the Plan revision to keep this arrangement.`;
    errorMessage = '';
  }

  function selectSource(key: string) {
    selectedSourceKey = key;
  }

  function placeClip() {
    if (!arrangementDraft || !selectedSource || !canPlaceSource(selectedSource) || disabled) return;
    const track = arrangementDraft.tracks.find((entry) => entry.id === selectedTrackId);
    if (!track) {
      errorMessage = 'Create a track before placing audio.';
      return;
    }
    const source = selectedSource;
    let clip: ArrangementClip;
    try {
      clip = clipForSource(source, track, {
        timelineStartFrame: Math.max(0, Math.floor(Number(placeFrameInput) || 0)),
        ...(plannedSectionId ? { sectionInstanceId: plannedSectionId,
          musicalAnchor: { tick: Math.max(0, Math.floor(Number(plannedTickInput) || 0)), basis: 'planned' as const } } : {})
      });
    } catch (error) { errorMessage = errorText(error); return; }
    replaceDraft({ ...arrangementDraft, clips: [...arrangementDraft.clips, clip] });
    statusMessage = `Placed ${source.label} on ${track.name} at timeline frame ${clip.timelineStartFrame.toLocaleString()}. Planned tick and audio frame remain separate.`;
    errorMessage = '';
  }

  function updateTrack(trackId: string, patch: TrackPatch) {
    if (!arrangementDraft || disabled) return;
    const track = arrangementDraft.tracks.find((item) => item.id === trackId);
    if (!track || Object.keys(patch).some((property) => trackPropertyLocked(track, property))) return;
    replaceDraft({
      ...arrangementDraft,
      tracks: arrangementDraft.tracks.map((track) => track.id === trackId ? { ...track, ...patch } : track)
    });
  }

  function updateClip(clipId: string, patch: ClipPatch) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || Object.keys(patch).some((property) => clipPropertyLocked(clip, property)
      || (property === 'timelineStartFrame' && clip.musicalAnchor && clipPropertyLocked(clip, 'musicalAnchor')))) return;
    replaceDraft({
      ...arrangementDraft,
      clips: arrangementDraft.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const updated = { ...clip, ...patch };
        if (patch.timelineStartFrame !== undefined) delete updated.musicalAnchor;
        return updated;
      })
    });
  }

  function updateClipSourceSample(clipId: string, field: 'startSample' | 'endSample', value: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || clipPropertyLocked(clip, `source.${field}`)) return;
    const parsed = value === '' ? Number.NaN : Number(value);
    replaceDraft({
      ...arrangementDraft,
      clips: arrangementDraft.clips.map((clip) => clip.id === clipId
        ? { ...clip, source: { ...clip.source, [field]: parsed } }
        : clip)
    });
  }

  function setPlannedSection(clipId: string, sectionInstanceId: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || clipPropertyLocked(clip, 'sectionInstanceId') || clipPropertyLocked(clip, 'musicalAnchor')) return;
    sectionEditByClip = { ...sectionEditByClip, [clipId]: sectionInstanceId };
    replaceDraft({
      ...arrangementDraft,
      clips: arrangementDraft.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const next = { ...clip };
        if (sectionInstanceId) next.sectionInstanceId = sectionInstanceId;
        else delete next.sectionInstanceId;
        if (sectionInstanceId) next.musicalAnchor = { tick: Math.max(0, tickEditByClip[clipId] ?? 0), basis: 'planned' };
        else delete next.musicalAnchor;
        return next;
      })
    });
  }

  function setPlannedTick(clipId: string, value: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || clipPropertyLocked(clip, 'musicalAnchor')) return;
    const parsed = value === '' ? Number.NaN : Number(value);
    tickEditByClip = { ...tickEditByClip, [clipId]: parsed };
    replaceDraft({
      ...arrangementDraft,
      clips: arrangementDraft.clips.map((clip) => clip.id === clipId && clip.sectionInstanceId
        ? { ...clip, musicalAnchor: { tick: parsed, basis: 'planned' } }
        : clip)
    });
  }

  function removeClip(clipId: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || clipHasLocks(clip)) return;
    replaceDraft({ ...arrangementDraft, clips: arrangementDraft.clips.filter((clip) => clip.id !== clipId) });
  }

  function removeTrack(trackId: string) {
    if (!arrangementDraft || disabled) return;
    const track = arrangementDraft.tracks.find((item) => item.id === trackId);
    if (!track || !canRemoveTrack(track)) return;
    replaceDraft({
      ...arrangementDraft,
      tracks: arrangementDraft.tracks.filter((track) => track.id !== trackId),
      clips: arrangementDraft.clips.filter((clip) => clip.trackId !== trackId)
    });
    if (selectedTrackId === trackId) selectedTrackId = arrangementDraft.tracks[0]?.id ?? '';
  }

  // Callers pass the timeline rate first, then the decoded source rate. Keep
  // absolute endpoint rounding so adjacent source regions stay contiguous.
  function frameAtSample(sample: number, outputRate: number, sourceRate: number): number {
    if (!Number.isSafeInteger(sample) || !Number.isSafeInteger(sourceRate) || sourceRate < 1 || !Number.isSafeInteger(outputRate) || outputRate < 1) return 0;
    const numerator = BigInt(sample) * BigInt(outputRate) + BigInt(Math.floor(sourceRate / 2));
    const frame = numerator / BigInt(sourceRate);
    return frame <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(frame) : 0;
  }

  function clipDurationFrames(clip: ArrangementClip, outputRate: number): number {
    return frameAtSample(clip.source.endSample, outputRate, clip.source.sampleRateHz)
      - frameAtSample(clip.source.startSample, outputRate, clip.source.sampleRateHz);
  }

  function canDuplicateClip(clip: ArrangementClip, outputRate: number): boolean {
    if (clipPropertyLocked(clip, 'timelineStartFrame')
      || (clip.musicalAnchor !== undefined && clipPropertyLocked(clip, 'musicalAnchor'))) return false;
    const duration = clipDurationFrames(clip, outputRate);
    const nextStart = clip.timelineStartFrame + duration;
    return duration > 0 && Number.isSafeInteger(nextStart)
      && nextStart + duration <= 86400 * outputRate;
  }

  function splitClipAtMidpoint(clipId: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || !canSplitClip(clip, arrangementDraft.renderSampleRateHz)) return;
    const splitSample = clip.source.startSample + Math.floor((clip.source.endSample - clip.source.startSample) / 2);
    const leftFrames = frameAtSample(splitSample, arrangementDraft.renderSampleRateHz, clip.source.sampleRateHz)
      - frameAtSample(clip.source.startSample, arrangementDraft.renderSampleRateHz, clip.source.sampleRateHz);
    const left: ArrangementClip = {
      ...structuredClone(clip),
      id: crypto.randomUUID(),
      source: { ...clip.source, endSample: splitSample },
      fadeOutFrames: 0
    };
    const right: ArrangementClip = {
      ...structuredClone(clip),
      id: crypto.randomUUID(),
      source: { ...clip.source, startSample: splitSample },
      timelineStartFrame: clip.timelineStartFrame + leftFrames,
      fadeInFrames: 0
    };
    delete right.musicalAnchor;
    const clips = arrangementDraft.clips.flatMap((item) => item.id === clipId ? [left, right] : [item]);
    replaceDraft({ ...arrangementDraft, clips });
    statusMessage = `Split at source sample ${splitSample.toLocaleString()}; the second clip follows at timeline frame ${right.timelineStartFrame.toLocaleString()}.`;
    errorMessage = '';
  }

  function duplicateClipAfterDuration(clipId: string) {
    if (!arrangementDraft || disabled) return;
    const clip = arrangementDraft.clips.find((item) => item.id === clipId);
    if (!clip || !canDuplicateClip(clip, arrangementDraft.renderSampleRateHz)) return;
    const duration = clipDurationFrames(clip, arrangementDraft.renderSampleRateHz);
    const duplicate: ArrangementClip = {
      ...structuredClone(clip),
      id: crypto.randomUUID(),
      timelineStartFrame: clip.timelineStartFrame + duration
    };
    delete duplicate.musicalAnchor;
    replaceDraft({ ...arrangementDraft, clips: [...arrangementDraft.clips, duplicate] });
    statusMessage = `Repeated the source immediately after its ${duration.toLocaleString()} timeline-frame duration.`;
    errorMessage = '';
  }

  function clipStyle(clip: ArrangementClip, outputRate: number): string {
    const duration = clipDurationFrames(clip, outputRate);
    const left = timelineEndFrame > 0 ? (clip.timelineStartFrame / timelineEndFrame) * 100 : 0;
    const width = timelineEndFrame > 0 ? (duration / timelineEndFrame) * 100 : 0;
    return `left:${Math.max(0, Math.min(99, left))}%;width:${Math.max(1.3, Math.min(100 - left, width))}%`;
  }

  function validateDraft(document: ArrangementDocument): string[] {
    const issues: string[] = [];
    const trackIds = new Set(document.tracks.map((track) => track.id.toLowerCase()));
    if (new Set(document.tracks.map((track) => track.id.toLowerCase())).size !== document.tracks.length) issues.push('Track IDs must be unique.');
    if (!document.tracks.length && document.clips.length) issues.push('Add a track before placing clips.');
    for (const track of document.tracks) {
      if (!track.name.trim()) issues.push('Every track needs a name.');
      if (!Number.isFinite(track.gainDb) || track.gainDb < -120 || track.gainDb > 24) issues.push(`Track “${track.name}” gain must be from −120 to 24 dB.`);
      if (!Number.isFinite(track.pan) || track.pan < -1 || track.pan > 1) issues.push(`Track “${track.name}” pan must be from −1 to 1.`);
    }
    const clipIds = new Set<string>();
    for (const clip of document.clips) {
      if (clipIds.has(clip.id.toLowerCase())) issues.push('Clip IDs must be unique.');
      clipIds.add(clip.id.toLowerCase());
      if (!trackIds.has(clip.trackId.toLowerCase())) issues.push(`Clip ${clip.id.slice(0, 8)} points to a missing track.`);
      if (!exactInteger(clip.timelineStartFrame)) issues.push(`Clip ${clip.id.slice(0, 8)} needs a whole timeline frame at or after zero.`);
      if (!exactInteger(clip.source.startSample) || !exactInteger(clip.source.endSample) || clip.source.endSample <= clip.source.startSample) issues.push(`Clip ${clip.id.slice(0, 8)} needs a positive source sample range.`);
      if (!Number.isSafeInteger(clip.source.sampleRateHz) || clip.source.sampleRateHz < 1) issues.push(`Clip ${clip.id.slice(0, 8)} needs a decoded source sample rate.`);
      const matchingSource = sourceChoices.find((source) => source.assetId === clip.source.assetId);
      if (matchingSource?.sampleCount && clip.source.endSample > matchingSource.sampleCount) issues.push(`Clip ${clip.id.slice(0, 8)} exceeds the exact decoded source frame count.`);
      if (!Number.isFinite(clip.gainDb) || clip.gainDb < -120 || clip.gainDb > 24) issues.push(`Clip ${clip.id.slice(0, 8)} gain must be from −120 to 24 dB.`);
      if (!Number.isFinite(clip.pan) || clip.pan < -1 || clip.pan > 1) issues.push(`Clip ${clip.id.slice(0, 8)} pan must be from −1 to 1.`);
      const duration = clipDurationFrames(clip, document.renderSampleRateHz);
      if (duration < 1) issues.push(`Clip ${clip.id.slice(0, 8)} must span at least one timeline frame.`);
      if (!exactInteger(clip.fadeInFrames) || !exactInteger(clip.fadeOutFrames) || clip.fadeInFrames + clip.fadeOutFrames > duration) issues.push(`Clip ${clip.id.slice(0, 8)} fades must fit inside its timeline-frame duration.`);
      if (clip.musicalAnchor && (!exactInteger(clip.musicalAnchor.tick) || !clip.sectionInstanceId)) issues.push(`Clip ${clip.id.slice(0, 8)} has an invalid planned musical anchor.`);
    }
    issues.push(...recordingProtectionLayoutIssues(document), ...recordingProtectionTransitionIssues(arrangementBase, document));
    return [...new Set(issues)];
  }

  async function saveArrangement() {
    if (!arrangementDraft || disabled || saving || !isDirty || arrangementConflict || plan?.songId !== songId || initializedPlanRevisionId !== plan.currentRevision.id) return;
    const issues = validateDraft(arrangementDraft);
    if (issues.length) { errorMessage = issues[0]; statusMessage = ''; return; }
    const ownerSongId = songId, sessionId = arrangementSessionId, requestId = ++saveRequestId;
    const submitted = structuredClone(arrangementDraft), requestedRevisionId = initializedPlanRevisionId;
    const current = () => songId === ownerSongId && arrangementSessionId === sessionId && requestId === saveRequestId;
    saving = true; errorMessage = ''; statusMessage = '';
    const summary = `Updated arrangement · ${submitted.tracks.length} tracks, ${submitted.clips.length} clips`;
    try {
      const result = await onSaveArrangement(submitted, summary, requestedRevisionId);
      if (!current()) return;
      if (result === false) { errorMessage = 'The Plan revision was not saved. Review the current revision state before retrying.'; return; }
      // The parent may have installed the saved revision during the callback.
      // A different draft or unrelated new Plan must never lose its Undo state.
      if (JSON.stringify(arrangementDraft) !== JSON.stringify(submitted)
          || (initializedPlanRevisionId !== requestedRevisionId && JSON.stringify(savedArrangement) !== JSON.stringify(submitted))) return;
      undoDraft = null; hasUndo = false;
      statusMessage = 'Arrangement saved as a new immutable Song Plan revision.';
    } catch (error) {
      if (current()) errorMessage = `Arrangement could not be saved: ${errorText(error)}`;
    } finally { if (current()) saving = false; }
  }

  async function renderArrangement(explicitRetry = false) {
    if ((!canRenderSaved && !(explicitRetry && canRetrySaved)) || !planRevisionId || !songId || plan?.songId !== songId) return;
    const requestedSongId = songId, requestedRevisionId = planRevisionId;
    const sessionId = arrangementSessionId, requestId = ++renderRequestId;
    const current = () => songId === requestedSongId && arrangementSessionId === sessionId && requestId === renderRequestId;
    const sameRevision = () => current() && planRevisionId === requestedRevisionId;
    renderBusy = true; renderAttemptedRevisionId = requestedRevisionId; renderReconciledRevisionId = '';
    renderError = ''; renderMessage = '';
    const requestedRevisionNumber = plan?.currentRevision.revisionNumber ?? requestedRevisionId;
    renderObservation?.abort();
    const observation = new AbortController(); renderObservation = observation;
    try {
      const result = await renderSavedArrangement(requestedSongId, requestedRevisionId, { retryFailed: explicitRetry, signal: observation.signal });
      if (!sameRevision()) return;
      if (result.render.planRevisionId.toLowerCase() !== requestedRevisionId.toLowerCase()) throw new Error('The returned WAV receipt belongs to a different Plan revision.');
      if(result.render.productionDisposition)throw new Error('This output is retained as an unaccepted candidate; review its disposition in saved history.');
      renderReceipt = result.render; renderReceiptSongId = requestedSongId;
      renderMessage = `WAV rendered and saved from Plan revision ${requestedRevisionNumber}.`;
      await loadRenderHistory(requestedSongId);
    } catch (error) {
      if (!sameRevision()) return;
      if (observation.signal.aborted) return;
      renderError = `Render request did not return a saved receipt: ${errorText(error)}. Checking saved history without rendering again.`;
      await loadRenderHistory(requestedSongId);
      if (!sameRevision()) return;
      const recovered = renderHistory.find(render => !render.productionDisposition && render.planRevisionId.toLowerCase() === requestedRevisionId.toLowerCase());
      if (renderHistoryState === 'ready' && recovered) {
        renderError = '';
        renderMessage = 'Recovered the saved WAV receipt without rendering again. Review its exact-recording evidence below.';
      } else if(renderHistory.some(render=>render.productionDisposition&&render.planRevisionId.toLowerCase()===requestedRevisionId.toLowerCase())){renderError='The output is retained below as an unaccepted candidate, not a successful render. Review why it was not accepted before preparing another audition.';}
      else renderError = `Render request did not return a saved receipt: ${errorText(error)}. No matching saved receipt was recovered; refresh saved WAV receipts before retrying.`;
    } finally { if (current()) renderBusy = false; }
  }

  async function downloadArrangementWav(render: ArrangementRenderReceipt | ArrangementRenderRecord) {
    const asset = render.asset;
    if (downloadingArrangementAssetIds.includes(asset.id)) return;
    downloadingArrangementAssetIds = [...downloadingArrangementAssetIds, asset.id];
    renderDownloadError = '';
    renderDownloadNotice = '';
    const fileName = `${render.productionDisposition?'unaccepted-candidate':'arrangement'}-${render.arrangementId}.wav`;
    try {
      await downloadVerifiedWav(asset, fileName);
      renderDownloadNotice = `Verified ${fileName} against its saved byte count and SHA-256; browser download started.`;
    } catch (error) {
      renderDownloadError = `Arrangement export failed: ${fileName} could not be verified and downloaded (${errorText(error)}).`;
    } finally {
      downloadingArrangementAssetIds = downloadingArrangementAssetIds.filter((id) => id !== asset.id);
    }
  }

  function contentUrl(value: string): string {
    if (/^https?:\/\//i.test(value) || value.startsWith('/control/')) return value;
    return `/control${value.startsWith('/') ? value : `/${value}`}`;
  }

  function formatRenderDate(value: string): string {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value;
  }

  function restoreSavedArrangement() {
    if (!canRestoreSaved) return;
    tickEditByClip = {};
    sectionEditByClip = {};
    replaceDraft(savedArrangement ? structuredClone(savedArrangement) : null);
    arrangementBase = savedArrangement ? structuredClone(savedArrangement) : null;
    initializedPlanRevisionId = plan?.currentRevision.id ?? initializedPlanRevisionId;
    arrangementConflict = false;
    selectedTrackId = savedArrangement?.tracks[0]?.id ?? '';
    statusMessage = savedArrangement ? 'Restored the last saved arrangement revision.' : 'Cleared this unsaved arrangement draft.';
    errorMessage = '';
  }

  function formatSource(source: SourceChoice): string {
    const rate = source.sampleRateHz ? `${source.sampleRateHz.toLocaleString()} Hz` : 'rate unavailable';
    const count = source.sampleCount ? `${source.sampleCount.toLocaleString()} decoded frames` : 'frame count unavailable';
    return `${rate} · ${count}`;
  }

  onMount(() => watchPollingVisibility(() => scheduleStemPoll(songId), stopStemPoll));
  onDestroy(() => { stopStemPoll(); sourceCatalogRequestId++; stemJobsRequestId++; renderObservation?.abort(); });
</script>

<section class="arrangement-panel" aria-labelledby="arrangement-title">
  <header class="arrangement-heading">
    <div>
      <p class="eyebrow">Song arrangement</p>
      <h3 id="arrangement-title">Arrange this Song</h3>
      <p class="heading-copy">Audio clips are positioned in timeline frames. Planned bars and ticks remain a separate musical reference.</p>
    </div>
    {#if planRevisionId}<span class="revision-chip">Plan revision {plan?.currentRevision.revisionNumber}</span>{/if}
  </header>

  <div class="boundary-note"><strong>No alignment claim.</strong> The planned grid is an editable reference. Timeline frames describe audio placement; they do not claim that a Take follows those bars or ticks.</div>

  {#if loading}<p class="message" role="status">Loading this Song’s saved audio, Takes, and Preview lineage…</p>{/if}
  {#each loadErrors as message}<p class="message error" role="alert">{message}</p>{/each}
  {#if takesState === 'loading'}<p class="message" role="status">Loading same-Song durable Takes…</p>{:else if takesState === 'error'}<p class="message error" role="alert">Same-Song Take list unavailable: {takesError}</p>{/if}

  <section class="source-section" aria-labelledby="sources-title">
    <div class="section-heading"><div><h4 id="sources-title">Available Song audio</h4><p>Choose a recording, take, or stem to place in your Song. Original audio stays saved. Some estimated stem roles may use the same audio.</p></div><span class="count-chip">{sourceChoices.length} sources</span></div>
    {#if sourceChoices.length}
      <label class="source-select">Source for placement
        <select value={selectedSourceKey} onchange={(event) => selectSource(event.currentTarget.value)} disabled={disabled}>
          {#each sourceChoices as source (source.key)}
            <option value={source.key} disabled={!canPlaceSource(source)}>{source.origin} · {source.label}{canPlaceSource(source) ? '' : ' · unavailable for placement'}</option>
          {/each}
        </select>
      </label>
      {#if selectedSource}
        <div class="source-details">
          <div><span>Decoded audio</span><strong>{formatSource(selectedSource)}</strong></div>
          {#if selectedSource.estimatedStemRole}
            <div><span>Estimated role alias</span><strong>{estimatedStemRoleLabel(selectedSource.estimatedStemRole)}{#if (selectedSource.sharedStemRoles?.length ?? 0) > 1} · same saved audio as {selectedSource.sharedStemRoles?.filter((role) => role !== selectedSource.estimatedStemRole).map(estimatedStemRoleLabel).join(', ')}{/if}</strong></div>
          {/if}
          {#if selectedSource.audioRegionId && selectedSource.origin.startsWith('Saved literal sample')}
            <div><span>Sample type and owner declarations</span><strong>{literalSampleMetadataLabel(selectedSource)}</strong></div>
            <small>Declared tempo and key describe this saved sample. Placement preserves its source range at normal playback rate; no stretch or pitch change is inferred.</small>
          {/if}
          <SupportDetails label="Support details · source"><p>Asset {selectedSource.assetId} · SHA-256 {selectedSource.sha256 || 'unavailable'}</p><p>{selectedSource.lineage.join(' · ')}</p></SupportDetails>
          {#if selectedSource.reason}<p class="source-blocker">Cannot place: {selectedSource.reason}</p>{/if}
        </div>
      {/if}
    {:else if !loading}<p class="empty-copy">No saved audio source is available for this Song. Add audio through the Song’s audio panel; this editor places existing Song audio and can render a saved arrangement on request.</p>{/if}
  </section>

  <section class="stem-section" aria-labelledby="stem-separation-title" bind:this={estimateSection} tabindex="-1">
    <div class="section-heading"><div><h4 id="stem-separation-title">Estimated stems</h4><p>Separate a saved recording or an explicitly selected saved excerpt with a verified installed HTDemucs model.</p></div><span class="count-chip">HTDemucs · local</span></div>
    <p class="empty-copy">These are model estimates for arranging and auditioning. “Other” may contain several instruments together. Only the explicit six-stem variant estimates a guitar and piano category; neither variant recovers original multitracks or maps audio to written notes. Guitar may contain leakage and piano separation is experimental. Your original audio stays saved.</p>
    {#if estimateTarget}<p class="message">Working from the recording you chose in this Song. Whole recording and saved excerpt are separate choices; clip trims are never applied automatically.</p>{#if !requestedEstimateSourceReady && !loading}<p class="message error">The exact selected source could not be loaded. Refresh its saved sources before starting separation.</p><button onclick={()=>void loadSourceCatalog(songId)} disabled={disabled || stemBusy || loading}>Refresh saved sources</button>{/if}{/if}
    {#if stemCapabilityState === 'loading'}
      <p class="message" role="status">Checking the local stem runtime…</p>
    {:else if stemCapabilityState === 'error'}
      <p class="message error" role="alert">Local stem runtime status could not be read: {stemCapabilityError}</p>
      <button onclick={()=>void loadStemCapability()} disabled={stemBusy}>Recheck separation availability</button>
    {:else if stemCapability && !anyStemVariantAvailable}
      <p class="message error" role="status">Local stem separation is not ready: {stemCapability.diagnostic ?? 'Runtime unavailable.'}</p>
      <button onclick={()=>void loadStemCapability()} disabled={stemBusy}>Recheck separation availability</button>
    {:else if anyStemVariantAvailable}
      <div class="stem-controls">
        <label>Separation model
          <select bind:value={stemModelName} disabled={stemBusy}>
            <option value="htdemucs">HTDemucs · four estimates</option>
            <option value="htdemucs_6s" disabled={!stemCapability?.variants?.some(variant => variant.modelName === 'htdemucs_6s' && variant.available)}>HTDemucs six · guitar / piano estimates{!stemCapability?.variants?.some(variant => variant.modelName === 'htdemucs_6s' && variant.available) ? ' · unavailable' : ''}</option>
          </select>
        </label>
        <label>Saved Song audio source
          <select value={stemInputAssetId} onchange={(event) => { stemInputAssetId = event.currentTarget.value; stemRegionId = ''; if (estimateTarget?.assetId !== stemInputAssetId) estimateTarget = null; stemError = ''; stemMessage = ''; }} disabled={stemBusy || stemSources.length === 0}>
            {#each stemSources as source (source.asset.id)}<option value={source.asset.id}>{source.fileName} · {source.decodeSampleRateHz.toLocaleString()} Hz · {source.sampleCount.toLocaleString()} frames</option>{/each}
          </select>
        </label>
        <label>Separation extent
          <select bind:value={stemRegionId} disabled={stemBusy || !stemInputAssetId}>
            <option value="">Whole recording</option>
            {#each stemRangeChoices as savedRegion (savedRegion.id)}<option value={savedRegion.id}>{savedRegion.label} · {(savedRegion.startSample / savedRegion.sampleRateHz).toFixed(3)}–{(savedRegion.endSample / savedRegion.sampleRateHz).toFixed(3)} s</option>{/each}
          </select>
        </label>
        <button class="primary" onclick={() => void separateSelectedSource()} disabled={disabled || stemBusy || !selectedStemCapability?.available || !requestedEstimateSourceReady || !!selectedStemRangeError || !stemInputAssetId || stemJobsState !== 'ready' || Boolean(selectedStemJob) || Boolean(activeStemJob)} title={selectedStemJob ? 'Review the retained job and outputs before another run.' : activeStemJob ? 'Wait for the active retained job to finish.' : 'Run one local HTDemucs estimate for this saved source.'}>
          {stemBusy ? 'Starting…' : selectedStemJob ? 'Job already recorded' : activeStemJob ? 'Separation in progress' : selectedStemRegion ? 'Create excerpt estimates' : 'Create editable estimates'}
        </button>
      </div>
      {#if selectedStemRangeError}<p class="message error" role="alert">{selectedStemRangeError}</p>{/if}
      {#if selectedStemRegion}<p class="stem-runtime-note">Only {(selectedStemRegion.startSample / selectedStemRegion.sampleRateHz).toFixed(6)}–{(selectedStemRegion.endSample / selectedStemRegion.sampleRateHz).toFixed(6)} s of the selected parent recording will be separated ({selectedStemRegion.startSample.toLocaleString()}–{selectedStemRegion.endSample.toLocaleString()} samples at {selectedStemRegion.sampleRateHz.toLocaleString()} Hz). Outputs start at local time zero; their receipt retains the original offset.</p>{:else}<p class="stem-runtime-note">Whole recording is selected. To separate only a passage, select and save that region in Audio first, then choose it here.</p>{/if}
      {#if selectedStemCapability?.available}<p class="stem-runtime-note">Outputs: {selectedStemCapability.stemNames.join(', ')} · model revision {selectedStemCapability.model.revision} · maximum {Math.floor(selectedStemCapability.limits.maxDurationSeconds / 60)} minutes · one job at a time · automatic model downloads off.</p>{:else}<p class="message error">The chosen model is unavailable: {selectedStemCapability?.diagnostic ?? 'No verified installed runtime.'} No other model is substituted.</p>{/if}
    {/if}
    {#if stemJobsState === 'loading'}
      <p class="message" role="status">Loading saved stem job history…</p>
    {:else if stemJobsState === 'error'}
      <p class="message error" role="alert">Stem job history could not be loaded: {stemJobsError}</p>
      <button onclick={() => void refreshStemJobs(songId)} disabled={disabled || stemBusy}>Refresh saved job history</button>
    {:else if stemJobsError}
      <p class="message error" role="alert">{stemJobsError}</p>
    {/if}
    {#if stemError}<p class="message error" role="alert">{stemError}</p>{/if}
    {#if stemMessage}<p class="message success" role="status">{stemMessage}</p>{/if}
    {#if stemJobsState === 'ready' && !stemJobs.length}
      <p class="empty-copy">No stem jobs have been run for this Song.</p>
    {:else if stemJobs.length}
      <div class="stem-job-list">
        {#each stemJobs as job (job.id)}
          {@const jobState = estimateStates.get(job.id)}
          <article class="stem-job" aria-label={`Estimated stem job ${job.status}`}>
            <div class="receipt-heading"><div><strong>Estimated stem job · {job.modelName ? 'six estimates' : 'four estimates'} · {job.status}</strong></div><span>{job.createdAt}</span></div>
            {#if job.sourceRegion}<p>Saved excerpt {(job.sourceRegion.startSample / job.sourceRegion.sampleRateHz).toFixed(3)}–{(job.sourceRegion.endSample / job.sourceRegion.sampleRateHz).toFixed(3)} s of the parent. Estimate players use local time zero.</p>{/if}
            <SupportDetails label="Support details · stems"><p>Source asset {job.sourceAssetId} · SHA-256 {job.sourceSha256}</p>{#each job.stems as stem}<p>{stem.label} · SHA-256 {stem.sha256}</p>{/each}</SupportDetails>
            {#if job.error}<p class="message error" role="status">{job.error.message}</p>{/if}
            {#if job.status === 'interrupted'}<p class="message error">This retained job was not restarted. Review its saved status before any new work.</p>{/if}
            {#if job.status === 'outcome_unknown'}<p class="message error">The separation outcome is unknown. Its saved request is retained; it will not be restarted automatically.</p>{/if}
            {#if job.status === 'succeeded' && !job.sourceRegion && estimateTarget && job.sourceAssetId.toLowerCase() === estimateTarget.assetId.toLowerCase()}
              {@const estimateBlocker = jobState?.blocker ?? 'Reading the saved result…'}
              <p class="empty-copy">Use all {stemJobRoles(job).length} estimates at the chosen whole recording’s start, retaining any existing planned anchor. This stages the original clip muted and retains it for Undo. Estimated sound may differ from the original mix; no note or instrument alignment is promised.</p>
              {#if jobState?.sectionRecordingRetained}<p class="empty-copy">The original section recording stays retained and muted. These estimate tracks inherit its placement only, not a verified section performance; the Plan may show that section as an audition again.</p>{/if}
              <button class="primary" onclick={()=>useEditableEstimates(job)} disabled={!!estimateBlocker} title={estimateBlocker || `Stage ${stemJobRoles(job).length} editable estimate tracks and mute only the chosen original clip.`}>Use editable estimates</button>
              {#if estimateBlocker}<p class="message">{estimateBlocker}</p>{/if}
            {/if}
            {#if job.stems.length}
              <div class="stem-output-list">
                {#each job.stems as stem (`${stem.name}:${stem.assetId}`)}
                  <div class="stem-output">
                    <div><strong>{stem.label}</strong><small>{stem.sampleCount.toLocaleString()} frames · {stem.sampleRateHz.toLocaleString()} Hz</small></div>
                    <audio controls preload="none" src={contentUrl(stem.contentUrl)} aria-label={`Play ${stem.label}`}></audio>
                    <a class="download-link" href={contentUrl(stem.contentUrl)} download={stem.fileName}>Download {stem.label}</a>
                    {#if job.status === 'succeeded'}<button onclick={()=>addIndividualEstimate(job, stem)} disabled={!jobState || !!jobState.placementBlocker || !jobState.availableRoles.includes(stem.name)} title="Add this saved estimate to a matching new track, muted. Excerpts use the explicitly chosen placement frame, not the parent clip’s automatic anchor. The parent recording stays unchanged.">Add {job.sourceRegion ? 'excerpt' : 'full'} {stem.name} estimate muted</button>{/if}
                  </div>
                {/each}
              </div>
              <p class="message">Each estimate can be auditioned above or added as a muted clip on its own matching track. {job.sourceRegion ? 'This excerpt starts at the placement frame you explicitly choose below; the parent clip’s position, section and planned anchor are not copied.' : jobState?.hasChosenClip ? 'It starts at your chosen kept clip’s timeline position; a saved planned anchor is copied as a reference only.' : 'It starts at the placement frame selected in the timeline below.'} Trims and musical alignment are not inferred. Review before unmuting or saving.</p>
            {/if}
          </article>
        {/each}
      </div>
      <button onclick={()=>void refreshStemJobs(songId)} disabled={disabled || stemBusy || stemJobsState === 'loading'}>Refresh saved results</button>
    {/if}
  </section>

  {#if !arrangementDraft}
    <div class="start-card">
      <div><h4>{savedArrangement ? 'Saved arrangement available' : 'No arrangement saved yet'}</h4><p>{savedArrangement ? `${savedArrangement.tracks.length} tracks · ${savedArrangement.clips.length} clips in the current Plan revision.` : 'Start an arrangement draft inside this Song, add tracks, then place decoded audio from this Song.'}</p></div>
      {#if hasUndo}<button onclick={undoDraftEdit} disabled={!canUndo} title={undoLockIssues[0] ?? 'Undo the last unsaved arrangement edit'}>Undo last edit</button>{/if}
      <button class="primary" onclick={startArrangement} disabled={disabled || !plan}>{savedArrangement ? 'Open arrangement' : 'Start arrangement'}</button>
    </div>
    {#if errorMessage}<p class="message error" role="alert">{errorMessage}</p>{/if}
  {:else}
    <section class="editor-section" aria-label="Song audio timeline editor">
      <div class="section-heading"><div><h4>Timeline editor</h4><p>Timeline sample rate · {arrangementDraft.renderSampleRateHz.toLocaleString()} frames per second</p></div><span class="count-chip">{arrangementDraft.tracks.length} tracks · {arrangementDraft.clips.length} clips</span></div>

      <div class="add-track-row">
        <label>Track name<input bind:value={newTrackName} maxlength="160" disabled={disabled} /></label>
        <label>Track type<select bind:value={newTrackKind} disabled={disabled}>{#each trackKinds as kind}<option value={kind.value}>{kind.label}</option>{/each}</select></label>
        <button onclick={addTrack} disabled={disabled || !newTrackName.trim()}>Add track</button>
      </div>

      <div class="place-row">
        <label>Place at timeline frame<input type="number" min="0" step="1" bind:value={placeFrameInput} disabled={disabled || !placeableSourceChoices.length} /></label>
        <label>Planned section (optional)
          <select bind:value={plannedSectionId} disabled={disabled || !plan?.currentRevision.document.sectionInstances.length}>
            <option value="">No planned anchor</option>
            {#each plan?.currentRevision.document.sectionInstances ?? [] as section (section.id)}
              {@const definition = plan?.currentRevision.document.sectionDefinitions.find((item) => item.id === section.sectionDefinitionId)}
              <option value={section.id}>{section.order}. {definition?.name ?? 'Section'} · occurrence {section.occurrence}</option>
            {/each}
          </select>
        </label>
        <label>Planned tick<input type="number" min="0" step="1" bind:value={plannedTickInput} disabled={disabled || !plannedSectionId} /></label>
        <label>Destination track
          <select bind:value={selectedTrackId} disabled={disabled || !arrangementDraft.tracks.length}>
            {#each arrangementDraft.tracks as track (track.id)}<option value={track.id}>{track.name}</option>{/each}
          </select>
        </label>
        <button class="primary place-button" onclick={placeClip} disabled={disabled || !selectedSource || !canPlaceSource(selectedSource) || !selectedTrackId}>Place audio</button>
      </div>

      <ArrangementAudition arrangement={arrangementDraft} assets={auditionAssets} />

      {#if arrangementDraft.grid.sourceCompositionRevisionId}
        <p class="planned-grid">Planned grid · {arrangementDraft.grid.ticksPerQuarter} ticks per quarter note · {arrangementDraft.grid.tempoMap.length} tempo point{arrangementDraft.grid.tempoMap.length === 1 ? '' : 's'} · {arrangementDraft.grid.meterMap.length} meter point{arrangementDraft.grid.meterMap.length === 1 ? '' : 's'} · source Plan revision {arrangementDraft.grid.sourceCompositionRevisionId}. Audio frames are not aligned to these planned values.</p>
      {:else}
        <p class="planned-grid">No Composition revision is linked. Planned baseline · {arrangementDraft.grid.tempoMap[0]?.bpm ?? 'tempo unknown'} BPM · {arrangementDraft.grid.meterMap[0]?.numerator ?? '?'}/{arrangementDraft.grid.meterMap[0]?.denominator ?? '?'} · {arrangementDraft.grid.ticksPerQuarter} ticks per quarter. A blank arrangement starts with 120 BPM and 4/4 placeholders; those are not inferred Song facts or measured audio alignment.</p>
      {/if}

      <div class="recording-protection-note" aria-label="Exact recording protection scope">
        <strong>Optional exact recording protection</strong>
        <p>Protect a selected recording in the final WAV only when it is stereo signed-16-bit PCM at the arrangement rate, with zero clip/track gain and pan, no fades, and no overlapping audible clips. The server checks the actual format during export; a WAV name alone is not proof.</p>
        <p>Ordinary layered arrangements remain available with their original source files retained. Adding other audio changes the mixed master samples.</p>
        {#if protectionCapabilityState === 'loading'}<p role="status">Checking exact-export support…</p>{/if}
        {#if protectionCapabilityState === 'error'}<p class="error" role="alert">Exact protection is unavailable: {protectionCapabilityError}. Ordinary arrangement editing is still available.</p><button onclick={() => void loadRecordingProtectionCapability(songId)} disabled={disabled}>Recheck exact-export support</button>{/if}
      </div>

      <div class="timeline-ruler"><span>Timeline frames</span><span>0</span><span>{timelineEndFrame.toLocaleString()} frames · {(timelineEndFrame / arrangementDraft.renderSampleRateHz).toFixed(2)} seconds</span></div>
      {#if arrangementDraft.tracks.length}
        <div class="track-list">
          {#each arrangementDraft.tracks as track (track.id)}
            <section class="track-row" aria-label={`${track.name} track`}>
              <div class="track-controls">
                <label class="track-name">Name<input value={track.name} maxlength="160" disabled={disabled || trackPropertyLocked(track, 'name')} onchange={(event) => updateTrack(track.id, { name: event.currentTarget.value })} /></label>
                <label class="toggle"><input type="checkbox" checked={track.muted} disabled={disabled || trackPropertyLocked(track, 'muted')} onchange={(event) => updateTrack(track.id, { muted: event.currentTarget.checked })} />Mute</label>
                <label class="toggle"><input type="checkbox" checked={track.solo} disabled={disabled || trackPropertyLocked(track, 'solo')} onchange={(event) => updateTrack(track.id, { solo: event.currentTarget.checked })} />Solo</label>
                <label>Gain dB<input type="number" min="-120" max="24" step="0.1" value={track.gainDb} disabled={disabled || trackPropertyLocked(track, 'gainDb')} onchange={(event) => updateTrack(track.id, { gainDb: Number(event.currentTarget.value) })} /></label>
                <label>Pan<input type="number" min="-1" max="1" step="0.01" value={track.pan} disabled={disabled || trackPropertyLocked(track, 'pan')} onchange={(event) => updateTrack(track.id, { pan: Number(event.currentTarget.value) })} /></label>
                <button class="remove-button" onclick={() => removeTrack(track.id)} disabled={disabled || !canRemoveTrack(track)} aria-label={`Remove ${track.name} track and its clips`} title={!canRemoveTrack(track) ? 'This track or one of its clips has protected properties.' : 'Remove track and its clips'}>Remove</button>
              </div>
              {#if track.locks.length}<p class="lock-note">Protected track properties: {track.locks.join(', ')}.</p>{/if}
              <div class="timeline-lane" aria-label={`${track.name} audio clips`}>
                <div class="lane-zero"></div>
                {#each arrangementDraft.clips.filter((clip) => clip.trackId === track.id) as clip (clip.id)}
                  {@const source = sourceChoices.find((item) => item.assetId === clip.source.assetId)}
                  {@const clipLabel = track.kind === 'estimated_stem' ? track.name : source?.label ?? `Asset ${clip.source.assetId.slice(0, 8)}`}
                  <div class:muted={clip.muted || track.muted} class="clip-block" style={clipStyle(clip, arrangementDraft.renderSampleRateHz)} title={`${clipLabel} · timeline frame ${clip.timelineStartFrame}`}>
                    <strong>{clipLabel}</strong>
                    <small>{clip.timelineStartFrame.toLocaleString()} frames</small>
                  </div>
                {/each}
                {#if !arrangementDraft.clips.some((clip) => clip.trackId === track.id)}<span class="lane-empty">Place an audio source on this track</span>{/if}
              </div>
              {#each arrangementDraft.clips.filter((clip) => clip.trackId === track.id) as clip (clip.id)}
                    {@const protectionIssues = recordingProtectionLayoutIssues(arrangementDraft, clip.id)}
                    {@const savedProtected = arrangementBase?.clips.some(saved => saved.id === clip.id && saved.recordingProtection === 'exact_master_pcm')}
                <div class="clip-editor">
                  <div class="clip-title"><strong>{sourceChoices.find((item) => item.assetId === clip.source.assetId)?.label ?? `Audio ${clip.source.assetId.slice(0, 8)}`}</strong><small>{clip.source.sha256}</small></div>
                  <div class="clip-controls">
                    <label>Timeline start frame<input type="number" min="0" step="1" value={clip.timelineStartFrame} disabled={disabled || !canMoveClip(clip)} onchange={(event) => updateClip(clip.id, { timelineStartFrame: Number(event.currentTarget.value) })} /></label>
                    <label>Source start sample<input type="number" min="0" step="1" value={clip.source.startSample} disabled={disabled || clipPropertyLocked(clip, 'source.startSample')} onchange={(event) => updateClipSourceSample(clip.id, 'startSample', event.currentTarget.value)} /></label>
                    <label>Source end sample<input type="number" min="1" step="1" value={clip.source.endSample} disabled={disabled || clipPropertyLocked(clip, 'source.endSample')} onchange={(event) => updateClipSourceSample(clip.id, 'endSample', event.currentTarget.value)} /></label>
                    <label>Fade in frames<input type="number" min="0" step="1" value={clip.fadeInFrames} disabled={disabled || clipPropertyLocked(clip, 'fadeInFrames')} onchange={(event) => updateClip(clip.id, { fadeInFrames: Number(event.currentTarget.value) })} /></label>
                    <label>Fade out frames<input type="number" min="0" step="1" value={clip.fadeOutFrames} disabled={disabled || clipPropertyLocked(clip, 'fadeOutFrames')} onchange={(event) => updateClip(clip.id, { fadeOutFrames: Number(event.currentTarget.value) })} /></label>
                    <label>Gain dB<input type="number" min="-120" max="24" step="0.1" value={clip.gainDb} disabled={disabled || clipPropertyLocked(clip, 'gainDb')} onchange={(event) => updateClip(clip.id, { gainDb: Number(event.currentTarget.value) })} /></label>
                    <label>Pan<input type="number" min="-1" max="1" step="0.01" value={clip.pan} disabled={disabled || clipPropertyLocked(clip, 'pan')} onchange={(event) => updateClip(clip.id, { pan: Number(event.currentTarget.value) })} /></label>
                    <label class="toggle"><input type="checkbox" checked={clip.muted} disabled={disabled || clipPropertyLocked(clip, 'muted')} onchange={(event) => updateClip(clip.id, { muted: event.currentTarget.checked })} />Mute clip</label>
                    <label>Planned section
                      <select value={sectionEditByClip[clip.id] ?? clip.sectionInstanceId ?? ''} disabled={disabled || clipPropertyLocked(clip, 'sectionInstanceId') || clipPropertyLocked(clip, 'musicalAnchor')} onchange={(event) => setPlannedSection(clip.id, event.currentTarget.value)}>
                        <option value="">No planned anchor</option>
                        {#each plan?.currentRevision.document.sectionInstances ?? [] as section (section.id)}
                          {@const definition = plan?.currentRevision.document.sectionDefinitions.find((item) => item.id === section.sectionDefinitionId)}
                          <option value={section.id}>{section.order}. {definition?.name ?? 'Section'} · occurrence {section.occurrence}</option>
                        {/each}
                      </select>
                    </label>
                    <label>Planned tick<input type="number" min="0" step="1" value={tickEditByClip[clip.id] ?? clip.musicalAnchor?.tick ?? ''} disabled={disabled || !clip.sectionInstanceId || clipPropertyLocked(clip, 'musicalAnchor')} onchange={(event) => setPlannedTick(clip.id, event.currentTarget.value)} /></label>
                    <button class="remove-button" onclick={() => removeClip(clip.id)} disabled={disabled || clipHasLocks(clip)} title={clipHasLocks(clip) ? 'This clip has protected properties and cannot be removed.' : 'Remove clip'}>Remove clip</button>
                  </div>
                  <div class="recording-protection-control">
                    <label class="toggle"><input type="checkbox" checked={clip.recordingProtection === 'exact_master_pcm'} disabled={disabled || saving || arrangementConflict || (clip.recordingProtection !== 'exact_master_pcm' && (!exactRecordingCapability(protectionCapability) || protectionIssues.length > 0))} onchange={(event) => toggleRecordingProtection(clip.id, event.currentTarget.checked)} />Protect this recording exactly in the final WAV</label>
                    {#if clip.recordingProtection === 'exact_master_pcm'}<p>Protection {savedProtected ? 'saved' : 'staged'}; unchanged samples are confirmed only by a successful export proof.</p>{:else if savedProtected}<p>Removal staged. Save this revision before changing this recording, moving it or altering its mix.</p>{/if}
                    {#if protectionIssues.length && clip.recordingProtection !== 'exact_master_pcm'}<p>{protectionIssues[0]}</p>{/if}
                  </div>
                  <div class="clip-actions">
                    <button onclick={() => splitClipAtMidpoint(clip.id)} disabled={disabled || !canSplitClip(clip, arrangementDraft.renderSampleRateHz)} title={clipHasLocks(clip) ? 'Unlock this clip before splitting.' : 'Split the source range at its midpoint; shorten fades first if they cross the split.'}>Split at midpoint</button>
                    <button onclick={() => duplicateClipAfterDuration(clip.id)} disabled={disabled || !canDuplicateClip(clip, arrangementDraft.renderSampleRateHz)} title={clipHasLocks(clip) ? 'Unlock this clip before repeating it.' : 'Add one adjacent copy after the source duration.'}>Repeat after source duration</button>
                  </div>
                  {#if clip.locks.length}<p class="lock-note">Protected clip properties: {clip.locks.join(', ')}. Controls that would change a protected value are disabled.</p>{/if}
                  {#if sourceChoices.find((item) => item.assetId === clip.source.assetId)}
                    {@const source = sourceChoices.find((item) => item.assetId === clip.source.assetId)}
                    <p class="lineage">{source?.origin} · {source?.label}</p><SupportDetails label="Support details · clip"><p>{source?.lineage.join(' · ')} · asset {clip.source.assetId} · SHA-256 {clip.source.sha256}</p></SupportDetails>
                    {#if source?.sampleCount && clip.source.endSample > source.sampleCount}<p class="source-blocker">Trim end exceeds the exact decoded source frame count of {source.sampleCount.toLocaleString()}.</p>{/if}
                  {:else}
                    <p class="lineage">The original source remains linked to this clip.</p><SupportDetails label="Support details · clip"><p>Asset {clip.source.assetId}, SHA-256 {clip.source.sha256}{clip.source.takeId ? `, Take ${clip.source.takeId}` : ''}{clip.source.audioRegionId ? `, region ${clip.source.audioRegionId}` : ''}{clip.source.flipCandidateId ? `, Flip candidate ${clip.source.flipCandidateId}` : ''}{clip.source.previewCandidateId ? `, Preview candidate ${clip.source.previewCandidateId}` : ''}.</p></SupportDetails>
                  {/if}
                </div>
              {/each}
            </section>
          {/each}
        </div>
      {:else}
        <p class="empty-copy">No tracks yet. Add a track to begin placing audio.</p>
      {/if}

      {#if arrangementConflict}<p class="error" role="alert">The saved arrangement changed while you had unsaved edits. Your draft is retained. Restore the saved revision before editing the new recording; this draft cannot overwrite it.</p>{/if}
      {#if draftIssues.length}<ul class="validation-list" aria-label="Arrangement edits to correct">{#each draftIssues as issue}<li>{issue}</li>{/each}</ul>{/if}
      {#if errorMessage}<p class="message error" role="alert">{errorMessage}</p>{/if}
      {#if statusMessage}<p class="message success" role="status">{statusMessage}</p>{/if}
      <footer class="editor-footer">
        <p>One-step Undo applies to unsaved edits. Save writes this arrangement into the next immutable revision of the current Song Plan. It does not alter Takes, source assets, or Preview decisions.</p>
        <div><button onclick={undoDraftEdit} disabled={!canUndo || saving} title={undoLockIssues[0] ?? 'Undo the last unsaved arrangement edit'}>Undo last edit</button><button onclick={restoreSavedArrangement} disabled={!canRestoreSaved || saving} title={restoreLockIssues[0] ?? 'Restore the current saved arrangement'}>Restore saved revision</button><button class="primary" onclick={() => void saveArrangement()} disabled={disabled || saving || arrangementConflict || !isDirty || draftIssues.length > 0}>{saving ? 'Saving…' : 'Save arrangement to Plan'}</button></div>
      </footer>
      {#if undoLockIssues.length}<p class="lock-note">Undo is disabled because it would change a protected property: {undoLockIssues[0]}</p>{/if}
      {#if restoreLockIssues.length && isDirty}<p class="lock-note">Restore is disabled because it would change a protected property: {restoreLockIssues[0]}</p>{/if}

      <section class="render-section" aria-labelledby="arrangement-render-title">
        <div class="section-heading">
          <div><h4 id="arrangement-render-title">Saved arrangement audio</h4><p>Rendering creates a WAV Asset from the current saved Plan revision. It never runs when this view opens or changes.</p></div>
        </div>
        {#if !savedArrangement || isDirty}
          <p class="render-prompt">Save the arrangement to the Song Plan before rendering.</p>
        {/if}
        <button class="primary render-button" onclick={() => void renderArrangement()} disabled={!canRenderSaved}>
          {#if renderBusy}Rendering WAV…{:else if !renderReceipt?.productionDisposition && renderReceipt?.planRevisionId === planRevisionId && renderReceiptSongId === songId}Rendered for this revision{:else}Render &amp; save WAV{/if}
        </button>
        <ArrangementRenderJobStatus {songId} />
        {#if renderError}<p class="message error" role="alert">{renderError}</p>{/if}
        {#if canRetrySaved}<p class="render-prompt">Saved history was checked for this revision and no receipt was found. You can retry a confirmed failed attempt. Uncertain or active work will only be checked again.</p><button onclick={() => void renderArrangement(true)}>Retry this saved revision</button>{/if}
        {#if renderMessage}<p class="message success" role="status">{renderMessage}</p>{/if}
        {#if renderDownloadError}<p class="message error" role="alert">{renderDownloadError}</p>{/if}
        {#if renderDownloadNotice}<p class="message success" role="status">{renderDownloadNotice}</p>{/if}
        {#if renderReceipt && !renderReceiptInHistory}
          <div class="render-receipt" aria-label="Arrangement render receipt">
            <div class="receipt-heading"><div><strong>Saved arrangement WAV</strong><small>{renderReceiptSongId === songId ? 'This Song' : 'Saved with another Song'}</small></div></div>
            <p>{(renderReceipt.durationMs / 1000).toFixed(3)} s · {renderReceipt.activeClipCount} active clips · {renderReceipt.sampleRateHz.toLocaleString()} Hz</p>
            {#if renderReceipt.headroom}<p>Measured mix headroom: {renderReceipt.headroom.appliedGainDb.toFixed(1)} dB output adjustment. Relative balance is preserved. Listening still determines musical quality.</p>{:else}<p>No measured headroom receipt is retained for this saved WAV.</p>{/if}
            <SupportDetails label="Support details · saved audio"><p>Plan revision {renderReceipt.planRevisionId}</p><dl>
              <div><dt>Arrangement</dt><dd>{renderReceipt.arrangementId}</dd></div>
              <div><dt>Active clips</dt><dd>{renderReceipt.activeClipCount}</dd></div>
              <div><dt>Timeline frames</dt><dd>{renderReceipt.timelineFrames.toLocaleString()}</dd></div>
              <div><dt>Duration</dt><dd>{(renderReceipt.durationMs / 1000).toFixed(3)} s</dd></div>
              <div><dt>Decoded WAV frames</dt><dd>{renderReceipt.decodedSampleCount.toLocaleString()} at {renderReceipt.sampleRateHz.toLocaleString()} Hz · {renderReceipt.channels} channel{renderReceipt.channels === 1 ? '' : 's'}</dd></div>
              <div><dt>Decoder</dt><dd>{renderReceipt.decoder} {renderReceipt.decoderVersion}</dd></div>
              <div><dt>Audio Asset</dt><dd>{renderReceipt.asset.id}</dd></div>
              <div><dt>Asset SHA-256</dt><dd>{renderReceipt.asset.sha256}</dd></div>
              <div><dt>Content</dt><dd>{renderReceipt.asset.contentType} · {renderReceipt.asset.byteCount.toLocaleString()} bytes</dd></div>
            </dl></SupportDetails>
            <ArrangementRecordingProof render={renderReceipt} />
            <audio controls preload="none" src={contentUrl(renderReceipt.asset.contentUrl)} aria-label="Play saved arrangement WAV"></audio>
            <button class="download-link" type="button" onclick={() => void downloadArrangementWav(renderReceipt!)} disabled={downloadingArrangementAssetIds.includes(renderReceipt.asset.id)}>{downloadingArrangementAssetIds.includes(renderReceipt.asset.id) ? 'Verifying WAV…' : 'Verify & download WAV'}</button>
          </div>
        {/if}
        <section class="render-history-section" aria-labelledby="arrangement-render-history-title">
          <div class="section-heading"><div><h5 id="arrangement-render-history-title">Saved render history</h5><p>Durable WAV receipts for this Song’s Plan revisions.</p></div><span class="count-chip">{renderHistory.length} of 100</span></div>
          <button onclick={() => void loadRenderHistory(songId)} disabled={disabled || renderHistoryState === 'loading'}>Refresh saved WAV receipts</button>
          {#if renderHistoryState === 'loading'}
            <p class="message" role="status">Loading saved arrangement WAV history…</p>
          {:else if renderHistoryState === 'error'}
            <p class="message error" role="alert">{renderHistoryError}</p>
          {:else if renderHistory.length === 0}
            <p class="empty-copy">No saved arrangement WAV receipts are available for this Song.</p>
          {:else}
            <div class="render-history-list">
              {#each renderHistory as render (render.id)}
                <article class="render-receipt" aria-label={`Saved arrangement WAV from Plan revision ${render.planRevisionId}`}>
                  <div class="receipt-heading"><div><strong>{render.productionDisposition?'Unaccepted WAV candidate':'Saved arrangement WAV'}</strong><small>{formatRenderDate(render.createdAt)}</small></div></div>
                  {#if render.productionDisposition}<p class="message error" role="status">{render.productionDisposition.status==='stale_unaccepted'?'The Song or source evidence changed before this output could be accepted.':'The output was retained, but successful registration could not be confirmed.'} It remains on its original revision for audition or download. It is not a successful current render.</p>{/if}
                  <p>{(render.durationMs / 1000).toFixed(3)} s · {render.activeClipCount} active clips · {render.sampleRateHz.toLocaleString()} Hz</p>
                  {#if render.headroom}<p>Measured mix headroom: {render.headroom.appliedGainDb.toFixed(1)} dB output adjustment. Relative balance is preserved. Listening still determines musical quality.</p>{:else}<p>No measured headroom receipt is retained for this saved WAV.</p>{/if}
                  <SupportDetails label="Support details · saved audio"><p>Plan revision {render.planRevisionId}</p><dl>
                    <div><dt>Arrangement</dt><dd>{render.arrangementId}</dd></div>
                    <div><dt>Active clips</dt><dd>{render.activeClipCount}</dd></div>
                    <div><dt>Timeline frames</dt><dd>{render.timelineFrames.toLocaleString()}</dd></div>
                    <div><dt>Render duration</dt><dd>{(render.durationMs / 1000).toFixed(3)} s</dd></div>
                    <div><dt>Decoded WAV</dt><dd>{render.decodedSampleCount.toLocaleString()} frames · {render.sampleRateHz.toLocaleString()} Hz · {render.channels} channel{render.channels === 1 ? '' : 's'}</dd></div>
                    <div><dt>Decoder</dt><dd>{render.decoder} {render.decoderVersion}</dd></div>
                    <div><dt>Audio Asset</dt><dd>{render.asset.id}</dd></div>
                    <div><dt>Asset SHA-256</dt><dd>{render.asset.sha256}</dd></div>
                    <div><dt>Asset file</dt><dd>{render.asset.contentType} · {render.asset.byteCount.toLocaleString()} bytes · {render.asset.decodedSampleCount.toLocaleString()} decoded frames{render.asset.sampleRateHz ? ` · ${render.asset.sampleRateHz.toLocaleString()} Hz` : ''}{render.asset.channels ? ` · ${render.asset.channels} channels` : ''}</dd></div>
                    <div><dt>Source Asset IDs</dt><dd>{render.sourceAssetIds.length ? render.sourceAssetIds.join(' · ') : 'No source asset IDs recorded'}</dd></div>
                  </dl></SupportDetails>
                  <ArrangementRecordingProof {render} />
                  <audio controls preload="none" src={contentUrl(render.asset.contentUrl)} aria-label={`Play arrangement WAV from Plan revision ${render.planRevisionId}`}></audio>
                  <button class="download-link" type="button" onclick={() => void downloadArrangementWav(render)} disabled={downloadingArrangementAssetIds.includes(render.asset.id)}>{downloadingArrangementAssetIds.includes(render.asset.id) ? 'Verifying WAV…' : 'Verify & download WAV'}</button>
                </article>
              {/each}
            </div>
          {/if}
        </section>
      </section>
    </section>
  {/if}
</section>

<style>
  .recording-protection-note,.recording-protection-control { border:1px solid var(--line); border-radius:8px; padding:10px; display:grid; gap:6px; color:var(--muted); font-size:10px; line-height:1.5; }
  .recording-protection-note p,.recording-protection-control p { margin:0; }
  .recording-protection-note strong { color:var(--text-strong); }
  .arrangement-panel { display:grid; gap:14px; color:var(--text); }
  .arrangement-heading,.section-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .arrangement-heading { align-items:flex-start; }
  .eyebrow { color:var(--muted); font-size:9px; font-weight:800; letter-spacing:.14em; margin:0 0 5px; text-transform:uppercase; }
  h3,h4,p { margin-top:0; }
  .arrangement-heading h3 { color:var(--text-strong); font-size:20px; margin:0 0 5px; }
  .heading-copy,.section-heading p,.start-card p,.planned-grid,.editor-footer p,.empty-copy { color:var(--muted); font-size:10px; line-height:1.5; margin:0; }
  .heading-copy { max-width:620px; }
  .revision-chip,.count-chip { border:1px solid var(--line); border-radius:999px; color:var(--muted); font-size:9px; padding:5px 8px; white-space:nowrap; }
  .boundary-note { background:var(--card-bg); border:1px solid var(--line); border-left:3px solid var(--blue); border-radius:10px; color:var(--muted); font-size:10px; line-height:1.5; padding:9px 11px; }
  .boundary-note strong { color:var(--text-strong); }
  .source-section,.stem-section,.editor-section,.start-card { background:var(--card-bg); border:1px solid var(--line); border-radius:13px; padding:13px; }
  .source-section,.stem-section,.editor-section { display:grid; gap:11px; }
  .stem-section { border-left:3px solid var(--cyan); }
  .section-heading h4,.start-card h4 { color:var(--text-strong); font-size:12px; margin:0 0 3px; }
  .source-select,.add-track-row label,.place-row label,.track-controls label,.clip-controls label { color:var(--text-label); display:grid; font-size:9px; font-weight:750; gap:4px; margin:0; min-width:0; }
  .stem-controls label { color:var(--text-label); display:grid; font-size:9px; font-weight:750; gap:4px; margin:0; min-width:0; }
  select,input { background:var(--control-bg); border:1px solid var(--control-border); border-radius:8px; color:var(--text); font:inherit; font-size:10px; min-width:0; padding:8px; }
  input[type="checkbox"] { accent-color:var(--blue); }
  .source-select select { width:100%; }
  .stem-controls { align-items:end; display:grid; gap:8px; grid-template-columns:minmax(160px,1fr) auto; }
  .stem-controls select { width:100%; }
  .stem-runtime-note { color:var(--muted); font-size:8px; margin:0; }
  .stem-job-list,.stem-output-list { display:grid; gap:8px; }
  .stem-job { background:var(--panel-bg); border:1px solid var(--line); border-radius:9px; display:grid; gap:8px; padding:9px; }
  .stem-output-list { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .stem-output { background:var(--card-bg); border-radius:8px; display:grid; gap:7px; min-width:0; padding:8px; }
  .stem-output > div { display:grid; gap:3px; }
  .stem-output strong { color:var(--text-strong); font-size:9px; }
  .stem-output small { color:var(--muted); font-size:8px; overflow-wrap:anywhere; }
  .stem-output audio { width:100%; }
  .source-details { display:grid; gap:6px; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .source-details > div { background:var(--panel-bg); border:1px solid var(--line); border-radius:8px; display:grid; gap:3px; min-width:0; padding:8px; }
  .source-details span { color:var(--muted); font-size:8px; font-weight:800; letter-spacing:.07em; text-transform:uppercase; }
  .source-details code,.source-details small,.source-details strong { color:var(--text); font-size:9px; overflow-wrap:anywhere; }
  .source-details code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .source-details > div:last-of-type { grid-column:1 / -1; }
  .source-blocker { background:color-mix(in srgb,#e8968d 10%,var(--panel-bg)); border-radius:7px; color:#e8968d; font-size:9px; grid-column:1 / -1; line-height:1.45; margin:0; padding:7px 8px; }
  button { background:var(--button-bg); border:1px solid var(--line); border-radius:8px; color:var(--text-strong); cursor:pointer; font-size:9px; font-weight:750; min-height:33px; padding:7px 10px; }
  button.primary { background:var(--active-bg); border-color:var(--active-border); }
  button:disabled { cursor:not-allowed; opacity:.48; }
  .start-card { align-items:center; display:flex; gap:12px; justify-content:space-between; }
  .add-track-row,.place-row { align-items:end; display:grid; gap:8px; }
  .add-track-row { grid-template-columns:minmax(120px,1fr) minmax(120px,.65fr) auto; }
  .place-row { grid-template-columns:repeat(5,minmax(100px,1fr)); }
  .place-button { min-height:36px; }
  .planned-grid { background:var(--panel-bg); border-radius:8px; padding:8px 9px; }
  .timeline-ruler { align-items:center; color:var(--muted); display:grid; font-size:8px; gap:8px; grid-template-columns:1fr auto auto; }
  .track-list { display:grid; gap:10px; }
  .track-row { background:var(--panel-bg); border:1px solid var(--line); border-radius:10px; display:grid; gap:8px; padding:9px; }
  .track-controls { align-items:end; display:grid; gap:7px; grid-template-columns:minmax(110px,1fr) auto auto minmax(70px,.5fr) minmax(70px,.5fr) auto; }
  .track-controls .toggle,.clip-controls .toggle { align-items:center; display:flex; gap:5px; white-space:nowrap; }
  .track-controls input,.clip-controls input,.clip-controls select { width:100%; }
  .timeline-lane { background:linear-gradient(90deg,transparent calc(25% - 1px),var(--line) 25%,transparent calc(25% + 1px),transparent calc(50% - 1px),var(--line) 50%,transparent calc(50% + 1px),transparent calc(75% - 1px),var(--line) 75%,transparent calc(75% + 1px)),color-mix(in srgb,var(--panel-bg) 70%,#000 30%); border:1px solid var(--line); border-radius:7px; height:42px; overflow:hidden; position:relative; }
  .lane-zero { background:var(--blue); height:100%; left:0; opacity:.42; position:absolute; top:0; width:1px; }
  .lane-empty { color:var(--muted); font-size:8px; left:8px; position:absolute; top:14px; }
  .clip-block { background:color-mix(in srgb,var(--active-bg) 80%,var(--blue) 20%); border:1px solid var(--active-border); border-radius:5px; display:grid; gap:1px; height:30px; min-width:14px; overflow:hidden; padding:3px 5px; position:absolute; top:5px; }
  .clip-block.muted { filter:grayscale(1); opacity:.45; }
  .clip-block strong,.clip-block small { color:var(--text-strong); font-size:8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .clip-block small { opacity:.7; }
  .clip-editor { border-top:1px solid var(--line); display:grid; gap:7px; padding-top:8px; }
  .clip-title { display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between; }
  .clip-title strong { color:var(--text-strong); font-size:9px; }
  .clip-title small,.lineage { color:var(--muted); font-size:8px; overflow-wrap:anywhere; }
  .clip-controls { align-items:end; display:grid; gap:7px; grid-template-columns:repeat(5,minmax(90px,1fr)); }
  .clip-controls label:nth-last-child(3) { min-width:130px; }
  .clip-actions { display:flex; flex-wrap:wrap; gap:6px; }
  .lock-note { background:color-mix(in srgb,#e7b86b 10%,var(--panel-bg)); border-radius:7px; color:var(--muted); font-size:8px; line-height:1.45; margin:0; padding:7px 8px; }
  .lineage { line-height:1.45; margin:0; }
  .remove-button { border-color:color-mix(in srgb,#e8968d 42%,var(--line)); color:#e8968d; }
  .validation-list { background:color-mix(in srgb,#e8968d 10%,var(--panel-bg)); border-radius:8px; color:#e8968d; font-size:9px; line-height:1.45; margin:0; padding:8px 10px 8px 25px; }
  .message { color:var(--muted); font-size:9px; line-height:1.45; margin:0; }
  .message.error { color:#e8968d; }
  .message.success { color:var(--cyan); }
  .editor-footer { align-items:center; border-top:1px solid var(--line); display:flex; flex-wrap:wrap; gap:9px; justify-content:space-between; padding-top:9px; }
  .editor-footer p { max-width:540px; }
  .editor-footer > div { display:flex; flex-wrap:wrap; gap:6px; }
  .render-section { border-top:1px solid var(--line); display:grid; gap:9px; padding-top:11px; }
  .render-history-section { border-top:1px solid var(--line); display:grid; gap:9px; margin-top:3px; padding-top:10px; }
  .render-history-section h5 { color:var(--text-strong); font-size:11px; margin:0 0 3px; }
  .render-history-list { display:grid; gap:9px; }
  .render-button { justify-self:start; }
  .render-prompt { color:var(--muted); font-size:9px; margin:0; }
  .render-receipt { background:var(--panel-bg); border:1px solid var(--line); border-radius:10px; display:grid; gap:9px; padding:10px; }
  .receipt-heading { align-items:start; display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between; }
  .receipt-heading > div { display:grid; gap:3px; }
  .receipt-heading strong { color:var(--text-strong); font-size:10px; }
  .receipt-heading small,.receipt-heading span { color:var(--muted); font-size:8px; overflow-wrap:anywhere; }
  .render-receipt dl { display:grid; gap:6px; grid-template-columns:repeat(2,minmax(0,1fr)); margin:0; }
  .render-receipt dl div { background:var(--card-bg); border-radius:7px; min-width:0; padding:7px; }
  .render-receipt dt { color:var(--muted); font-size:8px; font-weight:800; margin-bottom:3px; text-transform:uppercase; }
  .render-receipt dd { color:var(--text); font-size:9px; margin:0; overflow-wrap:anywhere; }
  .render-receipt audio { width:100%; }
  .download-link { color:var(--cyan); font-size:9px; font-weight:750; justify-self:start; }
  @media (max-width:1000px) { .place-row { grid-template-columns:repeat(2,minmax(100px,1fr)); } .clip-controls { grid-template-columns:repeat(3,minmax(85px,1fr)); } }
  @media (max-width:680px) { .source-details,.render-receipt dl,.stem-output-list { grid-template-columns:1fr; } .source-details > div:last-of-type { grid-column:auto; } .start-card { align-items:stretch; flex-direction:column; } .add-track-row,.place-row,.stem-controls { grid-template-columns:1fr; } .track-controls { grid-template-columns:repeat(2,minmax(0,1fr)); } .clip-controls { grid-template-columns:repeat(2,minmax(0,1fr)); } }
</style>

