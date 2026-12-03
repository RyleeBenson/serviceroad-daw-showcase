<script lang="ts">
  import {createMediaPreviewController,waitForMediaMetadata} from './media-preview.js';
  import {getAudioTransport} from './audio-transport.js';
  import {sourceRoleLabels, appliedSourceLabel, isAppliedSourceDraft, sourceSelectionIsCurrent, createSampleBoundaryClock} from './source-selection-state.js';
  import type {AppliedSourceSelection, ConversationSourceSelection} from '$lib/control-api';
  import { onDestroy, tick } from 'svelte';
  import WaveformReconstruction from './WaveformReconstruction.svelte';
  import { waveformCatalogSource } from './waveform-state';
  import RecordingCapture from './RecordingCapture.svelte';
  import {recordingTempoFromPlan,type RecordingTempo} from './recording-audio.js';
  import AudioTransform from './AudioTransform.svelte';
  import type { WaveformRegion } from '$lib/waveform-api';
  import {
    createAudioFlipSet,
    createAudioRegion,
    decideAudioFlipSet,
    getAudioWorkbenchCatalog,
    getAudioWorkbenchWaveform,
    getSongPlan,
    updateAudioRegion,
    uploadAudioSource
  } from '$lib/control-api';
  import type {
    AudioFlipChoice,
    AudioFlipSet,
    AudioInspirationRole,
    AudioLibraryAsset,
    AudioRegion,
    AudioRegionInput,
    AudioRegionIntent,
    AudioWorkbench,
    ControlAsset
  } from '$lib/control-api';

  type SampleRange = { startSample: number; endSample: number };
  type SectionOption = { instanceId: string; sectionId: string; label: string };
  type PointerMode = 'create' | 'start' | 'end' | null;

  export let songId = '';
  export let selectionDisabled = false;
  export let appliedSourceSelections: AppliedSourceSelection[] = [];
  export let sourceSelectionStatus: 'checking'|'ready'|'invalid' = 'ready';
  export let sourceSelectionNotice = '';
  export let onApplySourceSelection: (selection: AppliedSourceSelection) => boolean = () => false;
  export let onRemoveSourceSelection: (assetId: string) => void = () => {};
  export let onCloseSelection: () => void = () => {};
  let selectionRole: ConversationSourceSelection['role'] = 'from_request';
  let selectionProgression = false;
  let selectionSequence = 0;
  let playbackRange: SampleRange | null = null;
  export let onReconstructionSaved: (ownerSongId: string) => void = () => {};
  export let onEditRegion: ((region: AudioRegion) => void) | null = null;
  export let onSourceCatalogChanged: (ownerSongId: string) => void = () => {};
  export let onContextSelection: (selection: { kind: 'audio_asset' | 'audio_region' | 'inspiration' | 'flip_candidate'; id: string; label: string; ownerSongId: string }) => void = () => {};

  const intentOptions: Array<{ value: AudioRegionIntent; label: string }> = [
    { value: 'literal_sample', label: 'Use the actual recording' },
    { value: 'flip', label: 'Change this sound' },
    { value: 'inspiration', label: 'Use as a musical reference' }
  ];
  const roleOptions: Array<{ value: AudioInspirationRole; label: string }> = [
    { value: 'groove', label: 'Groove' },
    { value: 'guitar_tone', label: 'Guitar tone' },
    { value: 'riff_character', label: 'Riff character' },
    { value: 'melody', label: 'Melody' },
    { value: 'harmony', label: 'Harmony' },
    { value: 'drums', label: 'Drums' },
    { value: 'vocal_phrasing', label: 'Vocal phrasing' },
    { value: 'arrangement', label: 'Arrangement' },
    { value: 'general', label: 'General' }
  ];

  let workbench: AudioWorkbench = { assets: [], regions: [] };
  let sectionOptions: SectionOption[] = [];
  let currentPlanRevisionId: string | null = null;
  let recordingSavedTempo:RecordingTempo|null=null;
  let selectedSourceKey = '';
  let selectedRegionId = '';
  let selectedFlipSetId = '';
  let selectedCandidateSlot: 'A' | 'B' | 'C' | '' = '';
  let previewUrl = '';
  let previewLabel = '';
  let previewKind: 'source' | 'estimated_stem' | 'candidate' | '' = '';
  let previewAssetId = '';
  let stopAtRangeEnd = false;
  let audioPlayer: HTMLAudioElement | null = null;
  const previewTransport=createMediaPreviewController(`source-preview-${globalThis.crypto.randomUUID()}`);
  const boundaryClock = createSampleBoundaryClock({tick:()=>onTimeUpdate(),
    playing:()=>!!audioPlayer && !audioPlayer.paused && !audioPlayer.ended && stopAtRangeEnd && !!playbackRange && getAudioTransport().ownsMedia(audioPlayer),
    remainingMs:()=>audioPlayer && playbackRange ? (playbackRange.endSample/selectedSampleRate-audioPlayer.currentTime)*1000/Math.max(.01,audioPlayer.playbackRate) : 0});
  let waveform: WaveformReconstruction | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let filePicker: HTMLInputElement | null = null;
  let loading = false;
  let planLoading = false;
  let planReady = false;
  let waveformLoading = false;
  let waveformError = '';
  let waveformAbort: AbortController | null = null;
  let waveformSequence = 0;
  let busy = '';
  let errorMessage = '';
  let statusMessage = '';
  let dropActive = false;
  let loopSelection = false;
  let zoomFactor = 1;
  let centerSample = 0;
  let draftRange: SampleRange | null = null;
  let startSampleInput: number | undefined;
  let endSampleInput: number | undefined;
  let regionLabel = '';
  let regionIntent: AudioRegionIntent | '' = '';
  let inspirationRole: AudioInspirationRole = 'general';
  let sampleType: 'one_shot' | 'loop' | null = null;
  let tempoBpmInput: number | undefined;
  let musicalKey = '';
  let selectedSectionInstanceId = '';
  let pointerMode: PointerMode = null;
  let pointerOriginX = 0;
  let pointerOriginSample = 0;
  let pointerMoved = false;
  let lastLoadedSongId = '';
  let loadSequence = 0;
  let planLoadSequence = 0;
  let mutationSequence = 0;

  function isCurrentMutation(ownerSongId: string, sequence: number) {
    return songId === ownerSongId && sequence === mutationSequence;
  }

  function cancelWaveformLoad() {
    waveformSequence++;
    waveformAbort?.abort();
    waveformAbort = null;
    waveformLoading = false;
  }

  function keepLoadedWaveforms(catalog: AudioWorkbench): AudioWorkbench {
    const loaded = new Map<string, AudioLibraryAsset>(workbench.assets.filter((item) => item.waveformLevels.length)
      .map((item): [string, AudioLibraryAsset] => [item.asset.id.toLowerCase(), item]));
    return {
      ...catalog,
      assets: catalog.assets.map((item) => {
        const previous = loaded.get(item.asset.id.toLowerCase());
        return previous && previous.songId.toLowerCase() === songId.toLowerCase()
          && item.songId.toLowerCase() === songId.toLowerCase()
          && previous.asset.sha256 === item.asset.sha256
          ? { ...item, waveformLevels: previous.waveformLevels }
          : item;
      })
    };
  }

  async function ensureWaveform(assetId: string) {
    const asset = workbench.assets.find((item) => item.asset.id.toLowerCase() === assetId.toLowerCase());
    if (!songId || !asset || asset.waveformLevels.length) return;
    cancelWaveformLoad();
    const ownerSongId = songId;
    const sequence = waveformSequence;
    const controller = new AbortController();
    waveformAbort = controller;
    waveformError = '';
    waveformLoading = true;
    try {
      const result = await getAudioWorkbenchWaveform(ownerSongId, assetId, controller.signal);
      if (sequence !== waveformSequence || songId !== ownerSongId) return;
      if (result.assetId.toLowerCase() !== assetId.toLowerCase()) throw new Error('The requested waveform did not match this source.');
      if (!Array.isArray(result.waveformLevels) || !result.waveformLevels.length) throw new Error('Saved waveform data is unavailable.');
      workbench = {
        ...workbench,
        assets: workbench.assets.map((item) => item.asset.id.toLowerCase() === assetId.toLowerCase()
          ? { ...item, waveformLevels: result.waveformLevels }
          : item)
      };
    } catch (cause) {
      if (sequence === waveformSequence && songId === ownerSongId && !controller.signal.aborted) waveformError = errorText(cause);
    } finally {
      if (sequence === waveformSequence && songId === ownerSongId) {
        waveformAbort = null;
        waveformLoading = false;
      }
    }
  }

  $: sourceAssets = workbench.assets.flatMap(expandEstimatedStemChoices)
    .filter((item) => item.role === 'source' || item.role === 'estimated_stem');
  $: selectedSource = sourceAssets.find((item) => sourceChoiceKey(item) === selectedSourceKey) ?? null;
  $: selectedSampleRate = selectedSource?.decodeSampleRateHz || selectedSource?.asset.sampleRateHz || 0;
  $: totalSamples = selectedSource ? sampleCountFor(selectedSource) : 0;
  $: selectedRegion = workbench.regions.find((item) => item.id === selectedRegionId) ?? null;
  $: sourceRegions = selectedSource ? workbench.regions.filter((item) => item.sourceAssetId === selectedSource.asset.id) : [];
  $: activeFlipSets = selectedRegion?.flipSets ?? [];
  $: activeFlipSet = activeFlipSets.find((item) => item.id === selectedFlipSetId) ?? activeFlipSets[activeFlipSets.length - 1] ?? null;
  $: appliedSource = appliedSourceSelections.find(item => item.assetId.toLowerCase() === selectedSource?.asset.id.toLowerCase());
  $: appliedDraft = isAppliedSourceDraft(appliedSource, draftRange, selectionRole, selectionProgression);
  $: appliedSourceCurrent = !appliedSource || sourceSelectionIsCurrent(appliedSource, workbench);
  $: visibleBounds = (totalSamples, zoomFactor, centerSample, sampleBounds());
  $: rangeValid = Boolean(draftRange && draftRange.startSample >= 0 && draftRange.endSample <= totalSamples && draftRange.endSample > draftRange.startSample && selectedSampleRate > 0);
  $: regionDirty = selectedRegion
    ? !draftRange
      || draftRange.startSample !== selectedRegion.startSample
      || draftRange.endSample !== selectedRegion.endSample
      || regionLabel !== selectedRegion.label
      || regionIntent !== selectedRegion.intent
      || (regionIntent === 'inspiration' ? inspirationRole : null) !== selectedRegion.inspirationRole
      || (sampleType ?? null) !== selectedRegion.sampleType
      || (tempoBpmInput ?? null) !== selectedRegion.tempoBpm
      || (musicalKey.trim() || null) !== selectedRegion.musicalKey
      || (sectionOptions.length > 0 && (selectedSectionInstanceId || null) !== (selectedRegion.sectionInstanceId || selectedRegion.sectionId || null))
    : false;
  $: sampleMetadataValid = tempoBpmInput === undefined || (Number.isFinite(tempoBpmInput) && tempoBpmInput >= 1 && tempoBpmInput <= 999.99 && Number.isInteger(tempoBpmInput * 100));
  $: canSaveRegion = Boolean(selectedSource && rangeValid && regionIntent && sampleMetadataValid && (regionIntent !== 'literal_sample' || selectedRegion || sampleType) && !busy && !loading && !planLoading && planReady && (!selectedRegion || regionDirty));

  function errorText(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function contentUrl(asset: ControlAsset): string {
    const value = asset.contentUrl;
    if (/^https?:\/\//i.test(value) || value.startsWith('/control/')) return value;
    return `/control${value.startsWith('/') ? value : `/${value}`}`;
  }

  function formatDuration(milliseconds: number | null | undefined): string {
    if (milliseconds == null || !Number.isFinite(milliseconds)) return 'Duration unavailable';
    const seconds = milliseconds / 1000;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
  }

  function formatSample(sample: number, sampleRate = selectedSampleRate): string {
    if (!sampleRate) return '—';
    return `${Math.max(0, Math.round(sample)).toLocaleString()} · ${(sample / sampleRate).toFixed(3)} s`;
  }

  function sampleCountFor(asset: AudioLibraryAsset): number {
    const sampleRate = asset.decodeSampleRateHz || asset.asset.sampleRateHz || 0;
    return asset.sampleCount || (asset.asset.durationMs && sampleRate ? Math.round(asset.asset.durationMs * sampleRate / 1000) : 0);
  }

  function sourceChoiceKey(asset: AudioLibraryAsset): string {
    return `${asset.role}:${asset.asset.id}:${asset.stemRole ?? ''}`;
  }

  function expandEstimatedStemChoices(asset: AudioLibraryAsset): AudioLibraryAsset[] {
    if (asset.role !== 'estimated_stem' || !asset.estimatedStemChoices?.length) return [asset];
    return asset.estimatedStemChoices.map((choice) => ({
      ...asset,
      stemRole: choice.stemRole,
      ...(choice.sharedStemRoles ? { sharedStemRoles: choice.sharedStemRoles } : {})
    }));
  }

  function stemRoleLabel(role: NonNullable<AudioLibraryAsset['stemRole']>): string {
    return `${role[0].toUpperCase()}${role.slice(1)}`;
  }

  function sourceDisplayName(asset: AudioLibraryAsset): string {
    return asset.stemRole ? `${({ bs_roformer_sw: 'BS-RoFormer SW', htdemucs_6s: 'HTDemucs 6-stem', htdemucs: 'HTDemucs' } as Record<string, string>)[asset.stemModel ?? ''] ?? 'Stem'} · ${stemRoleLabel(asset.stemRole)}` : asset.fileName;
  }

  function sourceRoleLabel(asset: AudioLibraryAsset): string {
    if (asset.role !== 'estimated_stem') return 'Source';
    return asset.stemRole ? `Estimated ${stemRoleLabel(asset.stemRole)}` : 'Estimated stem';
  }

  function setRange(range: SampleRange | null, upperBound = totalSamples) {
    if (range?.startSample !== draftRange?.startSample || range?.endSample !== draftRange?.endSample) { stopPreview(); selectionSequence++; }
    if (!range) {
      draftRange = null;
      startSampleInput = undefined;
      endSampleInput = undefined;
      return;
    }
    const start = Math.max(0, Math.min(upperBound, Math.round(range.startSample)));
    const end = Math.max(0, Math.min(upperBound, Math.round(range.endSample)));
    draftRange = { startSample: Math.min(start, end), endSample: Math.max(start, end) };
    startSampleInput = draftRange.startSample;
    endSampleInput = draftRange.endSample;
  }

  function setRegionForm(region: AudioRegion) {
    selectedRegionId = region.id;
    regionLabel = region.label || '';
    regionIntent = region.intent;
    inspirationRole = region.inspirationRole ?? 'general';
    sampleType = region.sampleType ?? null;
    tempoBpmInput = region.tempoBpm ?? undefined;
    musicalKey = region.musicalKey ?? '';
    selectedSectionInstanceId = region.sectionInstanceId
      || sectionOptions.find((option) => option.sectionId === region.sectionId)?.instanceId
      || '';
    setRange({ startSample: region.startSample, endSample: region.endSample }, Math.max(totalSamples, region.endSample));
    zoomFactor = 1;
    centerSample = (region.startSample + region.endSample) / 2;
    selectedFlipSetId = region.flipSets[region.flipSets.length - 1]?.id ?? '';
    selectedCandidateSlot = '';
  }

  function clearRegionForm() {
    selectedRegionId = '';
    selectedFlipSetId = '';
    selectedCandidateSlot = '';
    regionLabel = '';
    regionIntent = '';
    inspirationRole = 'general';
    sampleType = null;
    tempoBpmInput = undefined;
    musicalKey = '';
    selectedSectionInstanceId = '';
    setRange(null);
  }

  function selectSource(sourceKey: string) {
    loadSequence++; loading = false;
    cancelWaveformLoad(); waveformError = '';
    stopPreview(); selectionSequence++; previewUrl = ''; previewLabel = ''; previewKind = '';
    selectedSourceKey = sourceKey;
    const source = sourceAssets.find((item) => sourceChoiceKey(item) === sourceKey);
    const applied = source && appliedSourceSelections.find(item => item.assetId.toLowerCase() === source.asset.id.toLowerCase());
    selectionRole = applied?.role ?? 'from_request';
    selectionProgression = applied?.semanticProgression ?? false;
    centerSample = source ? sampleCountFor(source) / 2 : 0;
    previewAssetId = '';
    loopSelection = false;
    zoomFactor = 1;
    const appliedRegion = applied?.kind === 'audio_region' ? workbench.regions.find(region => region.id === applied.id) : null;
    if (appliedRegion) setRegionForm(appliedRegion);
    else { clearRegionForm(); if (source) setRange({startSample:0,endSample:sampleCountFor(source)},sampleCountFor(source)); }
    if (source) void ensureWaveform(source.asset.id);
  }

  export async function openSourcePassage(assetId: string, range: WaveformRegion, regionId?: string): Promise<boolean> {
    if(busy) { errorMessage='Finish the current source action before changing the selection.';return false; }
    if((regionDirty || (!selectedRegion && draftRange)) && !window.confirm('Discard the unsaved source selection? Saved recordings and regions stay unchanged.'))return false;
    const owner=songId;
    await refresh(assetId,regionId??'','');
    await tick();
    if(songId!==owner)return false;
    const source=sourceAssets.find(item=>item.asset.id.toLowerCase()===assetId.toLowerCase());
    if(!source || source.decodeSampleRateHz!==range.sampleRateHz || !Number.isSafeInteger(range.startSample) || !Number.isSafeInteger(range.endSample) || range.startSample<0 || range.endSample>source.sampleCount || range.endSample<=range.startSample) {
      selectedSourceKey='';clearRegionForm();errorMessage='This exact recording and range could not be opened. No other source was selected.';return false;
    }
    selectSource(sourceChoiceKey(source));
    const savedRegion=regionId?workbench.regions.find(region=>region.id.toLowerCase()===regionId.toLowerCase()&&region.sourceAssetId.toLowerCase()===assetId.toLowerCase()):null;
    if(savedRegion)selectRegion(savedRegion);
    else {clearRegionForm();setRange(range,source.sampleCount);regionIntent='flip';regionLabel='Selected passage';}
    statusMessage='Select the passage you want to change, save its range, then describe the change. The source recording remains intact.';
    return true;
  }

  function openReconstructionSource(assetId: string, range: WaveformRegion, stemRole?: AudioLibraryAsset['stemRole']) {
    const source = sourceAssets.find(item => item.asset.id.toLowerCase() === assetId.toLowerCase() && (stemRole ? item.role === 'estimated_stem' && item.stemRole === stemRole : item.role === 'source'));
    if (!source || source.decodeSampleRateHz !== range.sampleRateHz || range.endSample > source.sampleCount) {
      errorMessage = 'That saved reconstruction source is not in the current audio catalog. Refresh audio to reopen it.';
      return;
    }
    selectSource(sourceChoiceKey(source));
    clearRegionForm();
    setRange(range, source.sampleCount);
  }

  function handleRegionIntentChange() {
    // Metadata belongs only to a literal sample. Selecting Literal Sample never
    // assigns a classification; the owner must choose one explicitly for new rows.
    if (regionIntent !== 'literal_sample') {
      sampleType = null;
      tempoBpmInput = undefined;
      musicalKey = '';
    }
  }

  async function refreshPlan(ownerSongId: string, sequence: number) {
    planLoading = true;
    try {
      const planResult = await getSongPlan(ownerSongId);
      if (sequence !== planLoadSequence || songId !== ownerSongId) return;
      const plan = planResult.plan;
      if (plan) {
        const definitions = plan.currentRevision.document.sectionDefinitions;
        sectionOptions = plan.currentRevision.document.sectionInstances.map((instance) => {
          const definition = definitions.find((item) => item.id === instance.sectionDefinitionId);
          return {
            instanceId: instance.id,
            sectionId: instance.id,
            label: `${String(instance.order).padStart(2, '0')} · ${definition?.name ?? 'Section'}${instance.occurrence > 1 ? ` · ${instance.occurrence}` : ''}`
          };
        });
        currentPlanRevisionId = plan.currentRevision.id;
        recordingSavedTempo = recordingTempoFromPlan(plan.currentRevision.document);
        const region = workbench.regions.find((item) => item.id === selectedRegionId);
        if (region?.sectionId && !selectedSectionInstanceId) {
          selectedSectionInstanceId = sectionOptions.find((option) => option.sectionId === region.sectionId)?.instanceId ?? '';
        }
      } else {
        sectionOptions = [];
        currentPlanRevisionId = null; recordingSavedTempo = null;
      }
      planReady = true;
    } catch {
      if (sequence !== planLoadSequence || songId !== ownerSongId) return;
      sectionOptions = [];
      currentPlanRevisionId = null; recordingSavedTempo = null;
      planReady = false;
      errorMessage = 'Could not load this Song’s Plan. Refresh audio to retry; saved sources are unchanged.';
    } finally {
      if (sequence === planLoadSequence && songId === ownerSongId) planLoading = false;
    }
  }

  async function refresh(preferredAssetId = selectedSource?.asset.id ?? '', preferredRegionId = selectedRegionId, preferredSourceKey = selectedSourceKey) {
    if (!songId) return;
    const ownerSongId = songId;
    const sequence = ++loadSequence;
    const planSequence = ++planLoadSequence;
    cancelWaveformLoad(); waveformError = '';
    loading = true;
    planLoading = true;
    planReady = false;
    sectionOptions = [];
    currentPlanRevisionId = null; recordingSavedTempo = null;
    errorMessage = '';
    void refreshPlan(ownerSongId, planSequence);
    try {
      const result = await getAudioWorkbenchCatalog(ownerSongId);
      if (sequence !== loadSequence || songId !== ownerSongId) return;
      workbench = keepLoadedWaveforms(result);
      const availableSources = result.assets.flatMap(expandEstimatedStemChoices);
      const nextSource = waveformCatalogSource(availableSources, preferredAssetId, preferredSourceKey);
      if (!nextSource && (preferredSourceKey || preferredAssetId)) errorMessage = 'The selected recording or named stem is no longer in this Song’s audio catalog. Choose the exact source again; no other audio was substituted.';
      selectedSourceKey = nextSource ? sourceChoiceKey(nextSource) : '';
      centerSample = nextSource ? sampleCountFor(nextSource) / 2 : 0;
      const applied = appliedSourceSelections.find(item => item.assetId.toLowerCase() === nextSource?.asset.id.toLowerCase());
      selectionRole = applied?.role ?? 'from_request';
      selectionProgression = applied?.semanticProgression ?? false;
      const nextRegion = result.regions.find(item => item.id === (preferredRegionId || (applied?.kind === 'audio_region' ? applied.id : '')) && item.sourceAssetId === nextSource?.asset.id) ?? null;
      if (nextRegion) setRegionForm(nextRegion);
      else { clearRegionForm(); if (nextSource) setRange({startSample:0,endSample:sampleCountFor(nextSource)},sampleCountFor(nextSource)); }
      statusMessage = result.assets.length ? 'Audio sources and regions are up to date.' : 'No audio sources saved with this Song yet.';
      if (nextSource) void ensureWaveform(nextSource.asset.id);
    } catch (cause) {
      if (sequence === loadSequence && songId === ownerSongId) {
        errorMessage = `Could not load saved audio: ${errorText(cause)}. Saved audio was not changed.`;
      }
    } finally {
      if (sequence === loadSequence && songId === ownerSongId) loading = false;
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    if (!songId || !files.length || busy) return;
    const list = Array.from(files);
    const accepted = list.filter((file) => /\.(wav|mp3|m4a|webm|ogg)$/i.test(file.name) || /^audio\/(wav|mpeg|mp4|x-m4a|webm|ogg)(;|$)/i.test(file.type));
    const rejected = list.filter((file) => !accepted.includes(file));
    const rejectedNote = rejected.length ? `Skipped unsupported file${rejected.length > 1 ? 's' : ''}: ${rejected.map((item) => item.name).join(', ')}.` : '';
    if (rejected.length) {
      errorMessage = `Unsupported audio file${rejected.length > 1 ? 's' : ''}: ${rejected.map((item) => item.name).join(', ')}. Choose WAV, MP3, M4A, WebM, or Ogg audio.`;
      if (!accepted.length) return;
    }
    errorMessage = '';
    statusMessage = '';
    const ownerSongId = songId;
    const sequence = ++mutationSequence;
    let lastAssetId = '';
    let lastAssetFileName = '';
    const uploadSummaries: string[] = [];
    try {
      for (const file of accepted) {
        busy = `Uploading ${file.name}…`;
        // The original File is sent as the request body. No browser decode or WAV conversion occurs here.
        const response = await uploadAudioSource(ownerSongId, file);
        // A persisted source invalidates Arrange even if a later upload/read fails
        // or this workbench has since closed. The parent checks Song ownership.
        onSourceCatalogChanged(ownerSongId);
        if (!isCurrentMutation(ownerSongId, sequence)) return;
        lastAssetId = response.asset.asset.id;
        lastAssetFileName = file.name;
        uploadSummaries.push(response.deduplicated
          ? `${file.name} matches an existing immutable source asset.`
          : `Uploaded original audio: ${file.name}.`);
      }
      await refresh(lastAssetId || selectedSource?.asset.id || '', '', lastAssetId ? '' : selectedSourceKey);
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      if (lastAssetId) statusMessage = 'Recording saved. Preview a range, then choose Use this sample or Use whole recording.';
      statusMessage = [rejectedNote, ...uploadSummaries].filter(Boolean).join(' ');
      if (filePicker) filePicker.value = '';
    } catch (cause) {
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      if (lastAssetId) await refresh(lastAssetId, '', '');
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      errorMessage = `Audio upload failed: ${errorText(cause)}`;
    } finally {
      if (isCurrentMutation(ownerSongId, sequence)) busy = '';
    }
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    dropActive = false;
    if (event.dataTransfer?.files?.length) void uploadFiles(event.dataTransfer.files);
  }

  function sampleBounds(): { start: number; end: number } {
    if (!totalSamples) return { start: 0, end: 0 };
    const span = Math.max(1, Math.min(totalSamples, Math.floor(totalSamples / Math.max(1, zoomFactor))));
    const center = Math.max(0, Math.min(totalSamples, centerSample));
    const start = Math.max(0, Math.min(totalSamples - span, Math.round(center - span / 2)));
    return { start, end: Math.min(totalSamples, start + span) };
  }

  function waveformBinBounds(values: number[], binIndex: number, channels: number): [number, number] {
    let minimum = Infinity;
    let maximum = -Infinity;
    for (let channel = 0; channel < channels; channel += 1) {
      const pairOffset = (binIndex * channels + channel) * 2;
      minimum = Math.min(minimum, values[pairOffset] ?? 0);
      maximum = Math.max(maximum, values[pairOffset + 1] ?? 0);
    }
    return [minimum, maximum];
  }

  function drawWaveform(asset: AudioLibraryAsset | null, range: SampleRange | null, zoom: number, center: number) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(rect.width * dpr);
    const pixelHeight = Math.round(rect.height * dpr);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    context.fillStyle = getComputedStyle(canvas).getPropertyValue('--wave-bg').trim() || 'rgba(0,0,0,.14)';
    context.fillRect(0, 0, rect.width, rect.height);
    const sampleCount = asset ? sampleCountFor(asset) : 0;
    if (!asset || !sampleCount || !asset.waveformLevels.length) {
      context.fillStyle = '#88909c';
      context.font = '12px system-ui, sans-serif';
      context.fillText(asset ? 'Waveform is not available for this file.' : 'Choose an uploaded source to view its waveform.', 14, rect.height / 2);
      return;
    }
    const span = Math.max(1, Math.min(sampleCount, Math.floor(sampleCount / Math.max(1, zoom))));
    const visibleCenter = Math.max(0, Math.min(sampleCount, center));
    const start = Math.max(0, Math.min(sampleCount - span, Math.round(visibleCenter - span / 2)));
    const end = Math.min(sampleCount, start + span);
    const level = [...asset.waveformLevels].sort((a, b) => a.samplesPerBin - b.samplesPerBin)
      .reduce((best, candidate) => Math.abs(candidate.samplesPerBin - span / rect.width) < Math.abs(best.samplesPerBin - span / rect.width) ? candidate : best);
    const channels = Math.max(1, Math.trunc(asset.asset.channels ?? 1));
    const bins = Math.floor(level.minMax.length / (channels * 2));
    const firstBin = Math.max(0, Math.floor(start / level.samplesPerBin));
    const lastBin = Math.min(bins, Math.ceil(end / level.samplesPerBin));
    const middle = rect.height / 2;
    const amplitude = Math.max(8, rect.height * .40);
    const values = level.minMax;
    let peak = 1;
    for (let index = firstBin; index < lastBin; index += 1) {
      const [minimum, maximum] = waveformBinBounds(values, index, channels);
      peak = Math.max(peak, Math.abs(minimum), Math.abs(maximum));
    }
    const amplitudeScale = peak > 1 ? 1 / peak : 1;
    context.strokeStyle = getComputedStyle(canvas).getPropertyValue('--cyan').trim() || '#45d7cd';
    context.lineWidth = 1;
    context.beginPath();
    for (let index = firstBin; index < lastBin; index += 1) {
      const sample = index * level.samplesPerBin;
      const x = (sample - start) / (end - start) * rect.width;
      const [minimum, maximum] = waveformBinBounds(values, index, channels);
      context.moveTo(x, middle - maximum * amplitudeScale * amplitude);
      context.lineTo(x, middle - minimum * amplitudeScale * amplitude);
    }
    context.stroke();
    context.strokeStyle = 'rgba(255,255,255,.14)';
    context.beginPath();
    context.moveTo(0, middle);
    context.lineTo(rect.width, middle);
    context.stroke();
    if (range) {
      const selectionStart = Math.max(start, Math.min(end, range.startSample));
      const selectionEnd = Math.max(start, Math.min(end, range.endSample));
      const left = (selectionStart - start) / (end - start) * rect.width;
      const right = (selectionEnd - start) / (end - start) * rect.width;
      context.fillStyle = 'rgba(69,215,205,.16)';
      context.fillRect(left, 0, Math.max(0, right - left), rect.height);
      context.strokeStyle = getComputedStyle(canvas).getPropertyValue('--wave-selection').trim() || '#45d7cd';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(left, 0); context.lineTo(left, rect.height);
      context.moveTo(right, 0); context.lineTo(right, rect.height);
      context.stroke();
      context.fillStyle = context.strokeStyle;
      context.fillRect(left - 4, rect.height / 2 - 14, 8, 28);
      context.fillRect(right - 4, rect.height / 2 - 14, 8, 28);
    }
  }

  function observeWaveform(node: HTMLCanvasElement) {
    if (typeof ResizeObserver === 'undefined') return { destroy() {} };
    const resizeObserver = new ResizeObserver(() => drawWaveform(selectedSource, draftRange, zoomFactor, centerSample));
    resizeObserver.observe(node);
    return { destroy: () => resizeObserver.disconnect() };
  }

  function sampleAtPointer(clientX: number): number {
    if (!canvas || !totalSamples) return 0;
    const rect = canvas.getBoundingClientRect();
    const { start, end } = sampleBounds();
    const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.max(0, Math.min(totalSamples, Math.round(start + fraction * (end - start))));
  }

  function boundaryDrag(event: PointerEvent, edge: 'start' | 'end') {
    event.preventDefault();
    if (busy || selectionDisabled || !draftRange) return;
    stopPreview();
    pointerMode = edge; pointerOriginX = event.clientX; pointerMoved = false;
    canvas?.setPointerCapture(event.pointerId);
  }
  function boundaryKey(event: KeyboardEvent, edge: 'start' | 'end') {
    if (busy || selectionDisabled || !draftRange || !selectedSampleRate) return;
    const value = edge === 'start' ? draftRange.startSample : draftRange.endSample;
    const step = event.altKey ? 1 : Math.max(1,Math.round(selectedSampleRate * (event.shiftKey ? 0.1 : 0.01)));
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? totalSamples : ['ArrowLeft','ArrowDown'].includes(event.key) ? value-step : ['ArrowRight','ArrowUp'].includes(event.key) ? value+step : null;
    if (next === null) return;
    event.preventDefault();
    if (edge === 'start') setRange({startSample:Math.max(0,Math.min(next,draftRange.endSample-1)),endSample:draftRange.endSample});
    else setRange({startSample:draftRange.startSample,endSample:Math.max(draftRange.startSample+1,Math.min(next,totalSamples))});
  }
  function boundaryPercent(sample: number, bounds: {start:number,end:number}) {
    return Math.max(0,Math.min(100,(sample-bounds.start)/Math.max(1,bounds.end-bounds.start)*100));
  }

  function pointerDown(event: PointerEvent) {
    if (!selectedSource || !totalSamples || busy || selectionDisabled) return;
    const sample = sampleAtPointer(event.clientX);
    const rect = canvas?.getBoundingClientRect();
    const tolerance = rect ? Math.max(1, Math.round((sampleBounds().end - sampleBounds().start) * 12 / rect.width)) : 1;
    pointerOriginX = event.clientX;
    pointerOriginSample = sample;
    pointerMoved = false;
    if (draftRange && Math.abs(sample - draftRange.startSample) <= tolerance) pointerMode = 'start';
    else if (draftRange && Math.abs(sample - draftRange.endSample) <= tolerance) pointerMode = 'end';
    else pointerMode = 'create';
    canvas?.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent) {
    if (!pointerMode) return;
    const sample = sampleAtPointer(event.clientX);
    if (Math.abs(event.clientX - pointerOriginX) > 3) pointerMoved = true;
    if (!pointerMoved) return;
    const current = draftRange;
    if (pointerMode === 'create') {
      selectedRegionId = '';
      setRange({ startSample: Math.min(pointerOriginSample, sample), endSample: Math.max(pointerOriginSample, sample) });
      if (draftRange && draftRange.endSample === draftRange.startSample) setRange({ startSample: draftRange.startSample, endSample: Math.min(totalSamples, draftRange.startSample + 1) });
    } else if (current && pointerMode === 'start') {
      setRange({ startSample: Math.min(sample, current.endSample - 1), endSample: current.endSample });
    } else if (current && pointerMode === 'end') {
      setRange({ startSample: current.startSample, endSample: Math.max(sample, current.startSample + 1) });
    }
  }

  function pointerUp(event: PointerEvent) {
    if (!pointerMode) return;
    if (!pointerMoved && pointerMode === 'create') seekSource(sampleAtPointer(event.clientX));
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    pointerMode = null;
    pointerMoved = false;
  }

  function pointerCancel(event: PointerEvent) {
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    pointerMode = null; pointerMoved = false;
    stopPreview();
  }

  function seekSource(sample: number) {
    if (!audioPlayer || !selectedSampleRate) return;
    void playAsset(selectedSource!.asset, sourceDisplayName(selectedSource!), 'source', selectedSource!.asset.id, sample / selectedSampleRate);
  }

  async function playAsset(asset: ControlAsset, label: string, role: 'source' | 'candidate', id = asset.id, startAtSeconds?: number) {
    stopPreview(); waveform?.pausePlayback();
    const url = contentUrl(asset);
    previewUrl = url;
    previewLabel = label;
    previewKind = role === 'candidate' ? 'candidate' : selectedSource?.role === 'estimated_stem' ? 'estimated_stem' : 'source';
    previewAssetId = id;
    loopSelection = role === 'source' ? loopSelection : false;
    stopAtRangeEnd = startAtSeconds !== undefined && Boolean(draftRange);
    playbackRange = stopAtRangeEnd && draftRange ? {...draftRange} : null;
    const selectedSong=songId,selectedId=id,target=audioPlayer;
    if(!target)return;
    try {
      await previewTransport.play(target,async signal=>{
        await new Promise<void>((resolve)=>requestAnimationFrame(()=>resolve()));
        if(signal.aborted)return;
        target.src=url;target.load();
        await waitForMediaMetadata(target,signal);
        if(startAtSeconds!==undefined)target.currentTime=startAtSeconds;
      },()=>songId===selectedSong&&audioPlayer===target&&previewAssetId===selectedId);
      if (!target.paused && stopAtRangeEnd) boundaryClock.start();
    } catch (cause) {
      if(songId===selectedSong&&audioPlayer===target&&previewAssetId===selectedId)errorMessage=`Audio playback failed: ${errorText(cause)}`;
      previewTransport.settled(target);
    }
  }

  function playSource() {
    if (selectedSource) void playAsset(selectedSource.asset, sourceDisplayName(selectedSource), 'source', selectedSource.asset.id);
  }

  function auditionRegion() {
    if (!selectedSource || !draftRange || !selectedSampleRate) return;
    loopSelection = false;
    void playAsset(selectedSource.asset, `${regionLabel || sourceDisplayName(selectedSource)} · selected region`, 'source', selectedSource.asset.id, draftRange.startSample / selectedSampleRate);
  }

  function playCandidate(candidate: AudioFlipSet['candidates'][number]) {
    selectedCandidateSlot = candidate.slot;
    selectFlipCandidateContext(candidate);
    void playAsset(candidate.asset, `Variant ${candidate.slot}`, 'candidate', candidate.asset.id);
  }

  function selectFlipCandidateContext(candidate: AudioFlipSet['candidates'][number]) {
    onContextSelection({ kind: 'flip_candidate', id: candidate.id, label: `Flip candidate ${candidate.slot}`, ownerSongId: songId });
  }

  function selectInspirationContext(region: AudioRegion) {
    if (region.intent !== 'inspiration') return;
    onContextSelection({ kind: 'inspiration', id: region.id, label: region.label || 'Saved inspiration region', ownerSongId: songId });
  }

  function onPreviewPlay() {
    if (!audioPlayer || !playbackRange || !selectedSource || previewAssetId !== selectedSource.asset.id || !selectedSampleRate) return;
    const start = playbackRange.startSample / selectedSampleRate, end = playbackRange.endSample / selectedSampleRate;
    // Native media controls can resume after the selected end or seek before
    // its start. They must not turn a bounded audition into whole-file playback.
    if (audioPlayer.currentTime < start || audioPlayer.currentTime >= end) audioPlayer.currentTime = start;
    stopAtRangeEnd = true;
    boundaryClock.start();
  }

  function onTimeUpdate() {
    if (!audioPlayer || audioPlayer.paused || audioPlayer.ended || !getAudioTransport().ownsMedia(audioPlayer) || !selectedSource || previewAssetId !== selectedSource.asset.id || !draftRange || !selectedSampleRate) return;
    const range = playbackRange ?? draftRange;
    const start = range.startSample / selectedSampleRate;
    const end = range.endSample / selectedSampleRate;
    if ((stopAtRangeEnd || loopSelection) && audioPlayer.currentTime < start) audioPlayer.currentTime = start;
    if (loopSelection && audioPlayer.currentTime >= end) {
      audioPlayer.currentTime = start;
      // Seeking a running element preserves playback. Never restart a paused
      // source from a queued timeupdate after another transport took ownership.
    } else if (stopAtRangeEnd && audioPlayer.currentTime >= end) {
      audioPlayer.pause();
      audioPlayer.currentTime = end;
      stopAtRangeEnd = false;
      previewTransport.settled(audioPlayer);
    }
  }

  async function onPlaybackEnded() {
    const target=audioPlayer,selectedSong=songId,selectedId=previewAssetId;
    if(!target?.ended||!getAudioTransport().ownsMedia(target))return;
    if(loopSelection&&selectedSource&&selectedId===selectedSource.asset.id&&draftRange&&selectedSampleRate){
      const start=draftRange.startSample/selectedSampleRate,end=draftRange.endSample/selectedSampleRate;
      if(target.currentTime+Math.max(0.002,2/selectedSampleRate)>=end){
        try { await previewTransport.play(target,async()=>{target.currentTime=start;},()=>songId===selectedSong&&audioPlayer===target&&previewAssetId===selectedId&&loopSelection); }
        catch(cause){if(songId===selectedSong&&audioPlayer===target)errorMessage=`Audio loop could not restart: ${errorText(cause)}`;}
        return;
      }
    }
    previewTransport.settled(target);
  }

  function stopPreview() {
    boundaryClock.stop(); stopAtRangeEnd = false; playbackRange = null;
    previewTransport.stop(); audioPlayer?.pause(); waveform?.pausePlayback();
  }
  export function closeSelection() {
    stopPreview(); selectionSequence++; pointerMode = null;
    // Closing cancels only the editable view, never an already saved recording.
    const source = selectedSource;
    if (source) selectSource(sourceChoiceKey(source));
  }
  function cancelSelection() { closeSelection(); onCloseSelection(); }
  function changeSelectionRole() {
    stopPreview(); selectionSequence++;
    if (selectionRole === 'semantic_progression') selectionProgression = true;
    else if (selectionRole === 'sonic_reference' || selectionRole === 'from_request') selectionProgression = false;
  }
  async function applySelection(whole = false) {
    if (!selectedSource || (!whole && !rangeValid) || !totalSamples || !selectedSampleRate || busy || selectionDisabled) return;
    stopPreview();
    const owner = songId, source = selectedSource, sourceKey = selectedSourceKey, sequence = ++selectionSequence;
    const range = whole ? {startSample:0,endSample:totalSamples} : {...draftRange!};
    const role = selectionRole, semanticProgression = selectionProgression;
    const current = () => songId === owner && selectedSourceKey === sourceKey && sequence === selectionSequence;
    const mutation = ++mutationSequence;
    busy = 'Applying sample…'; errorMessage = ''; statusMessage = '';
    try {
      // Read before creating: repeated choices and recovered saves reuse a matching
      // existing region. Historical rows are never changed by this picker.
      let latest = await getAudioWorkbenchCatalog(owner);
      if (!current()) return;
      let region = whole ? null : latest.regions.find(item => item.sourceAssetId.toLowerCase() === source.asset.id.toLowerCase()
        && item.sampleRateHz === selectedSampleRate && item.startSample === range.startSample && item.endSample === range.endSample);
      if (!whole && !region) {
        const result = await createAudioRegion(owner, {sourceAssetId:source.asset.id, ...range, sampleRateHz:selectedSampleRate,
          label:`${sourceDisplayName(source).slice(0,150)} · ${(range.startSample/selectedSampleRate).toFixed(2)}–${(range.endSample/selectedSampleRate).toFixed(2)} s`,
          intent:'inspiration',inspirationRole:'general'});
        onSourceCatalogChanged(owner);
        if (!current()) return;
        region = result.region;
        latest = await getAudioWorkbenchCatalog(owner);
        if (!current()) return;
      }
      const applied: AppliedSourceSelection = {kind:whole?'audio_asset':'audio_region',id:whole?source.asset.id:region!.id,
        assetId:source.asset.id,sha256:source.asset.sha256,label:sourceDisplayName(source),...range,sampleRateHz:selectedSampleRate,role,semanticProgression};
      if (!sourceSelectionIsCurrent(applied,latest)) throw new Error('The recording or saved sample changed. Refresh its sources and choose it again.');
      if (!onApplySourceSelection(applied)) throw new Error('Finish the current Song request before applying another source.');
      workbench = keepLoadedWaveforms(latest);
      if (whole) { clearRegionForm(); setRange(range,source.sampleCount); }
      else setRegionForm(region!);
      statusMessage = `${whole?'Whole recording':'Sample'} applied as ${sourceRoleLabels[role]}. Other source choices are unchanged.`;
    } catch (cause) {
      if (current()) errorMessage = `Source choice was not applied: ${errorText(cause)} Refresh sources before trying an unconfirmed save again.`;
    } finally { if (isCurrentMutation(owner,mutation)) busy = ''; }
  }

  function syncRangeFromInputs() {
    if (!totalSamples) return;
    if (startSampleInput === undefined || endSampleInput === undefined) {
      setRange(null);
      return;
    }
    const start = Number(startSampleInput);
    const end = Number(endSampleInput);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return;
    const safeStart = Math.max(0, Math.min(totalSamples - 1, Math.round(start)));
    const safeEnd = Math.max(safeStart + 1, Math.min(totalSamples, Math.round(end)));
    setRange({ startSample: safeStart, endSample: safeEnd });
  }

  function setZoom(next: number) {
    const anchor = draftRange ? (draftRange.startSample + draftRange.endSample) / 2 : centerSample;
    centerSample = anchor;
    zoomFactor = Math.max(1, Math.min(32, next));
  }

  function savePayload(): AudioRegionInput | null {
    if (!selectedSource || !draftRange || !rangeValid || !regionIntent) return null;
    const chosenSection = sectionOptions.find((option) => option.instanceId === selectedSectionInstanceId);
    const payload: AudioRegionInput = {
      sourceAssetId: selectedSource.asset.id,
      startSample: draftRange.startSample,
      endSample: draftRange.endSample,
      sampleRateHz: selectedSampleRate,
      label: regionLabel.trim() || `${regionIntent.replaceAll('_', ' ')} · ${formatDuration((draftRange.endSample - draftRange.startSample) / selectedSampleRate * 1000)}`,
      intent: regionIntent,
      sampleType: regionIntent === 'literal_sample' ? sampleType : null,
      tempoBpm: regionIntent === 'literal_sample' ? (tempoBpmInput ?? null) : null,
      musicalKey: regionIntent === 'literal_sample' ? (musicalKey.trim() || null) : null,
      ...(regionIntent === 'inspiration' ? { inspirationRole } : { inspirationRole: null }),
      ...(sectionOptions.length ? {
        sectionId: chosenSection?.instanceId ?? null,
        planRevisionId: chosenSection ? currentPlanRevisionId : null
      } : {})
    };
    return payload;
  }

  async function saveRegion() {
    if (!songId || !canSaveRegion) return;
    const payload = savePayload();
    if (!payload) return;
    const isUpdate = Boolean(selectedRegion);
    const ownerSongId = songId;
    const sequence = ++mutationSequence;
    const sourceKey = selectedSourceKey;
    const selectionGuard = selectionSequence;
    busy = 'Saving region…';
    errorMessage = '';
    statusMessage = '';
    try {
      const result = selectedRegion
        ? await updateAudioRegion(ownerSongId, selectedRegion.id, payload)
        : await createAudioRegion(ownerSongId, payload);
      onSourceCatalogChanged(ownerSongId);
      if (!isCurrentMutation(ownerSongId, sequence) || sourceKey !== selectedSourceKey || selectionGuard !== selectionSequence) return;
      await refresh(payload.sourceAssetId, result.region.id, sourceKey);
      if (!isCurrentMutation(ownerSongId, sequence) || sourceKey !== selectedSourceKey || selectionGuard !== selectionSequence) return;
      statusMessage = `${isUpdate ? 'Region edits saved.' : 'Region saved with this Song.'} Choose Use this sample to apply it to your request.`;
    } catch (cause) {
      if (!isCurrentMutation(ownerSongId, sequence) || sourceKey !== selectedSourceKey || selectionGuard !== selectionSequence) return;
      errorMessage = `Could not save region: ${errorText(cause)}`;
    } finally {
      if (isCurrentMutation(ownerSongId, sequence)) busy = '';
    }
  }

  async function generateFlips() {
    if (!songId || !selectedRegion || regionDirty || regionIntent !== 'flip' || busy) return;
    const ownerSongId = songId;
    const sequence = ++mutationSequence;
    const region = selectedRegion;
    const sourceKey = selectedSourceKey;
    busy = 'Generating A/B/C variants…';
    errorMessage = '';
    statusMessage = '';
    try {
      const result = await createAudioFlipSet(ownerSongId, region.id);
      onSourceCatalogChanged(ownerSongId);
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      await refresh(region.sourceAssetId, region.id, sourceKey);
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      selectedFlipSetId = result.flipSet.id;
      selectedCandidateSlot = '';
      statusMessage = `Local DSP variants ready · ${result.flipSet.algorithmVersion}.`;
    } catch (cause) {
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      errorMessage = `Could not create audio variants: ${errorText(cause)}`;
    } finally {
      if (isCurrentMutation(ownerSongId, sequence)) busy = '';
    }
  }

  async function decideFlip(choice: AudioFlipChoice, keep = false) {
    if (!songId || !activeFlipSet || busy) return;
    const ownerSongId = songId;
    const sequence = ++mutationSequence;
    const sourceAssetId = selectedSource?.asset.id ?? '';
    const regionId = selectedRegionId;
    const sourceKey = selectedSourceKey;
    busy = keep ? `Keeping variant ${choice}…` : 'Saving variant choice…';
    errorMessage = '';
    statusMessage = '';
    try {
      await decideAudioFlipSet(ownerSongId, activeFlipSet.id, choice, keep);
      if (keep) onSourceCatalogChanged(ownerSongId);
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      await refresh(sourceAssetId, regionId, sourceKey);
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      statusMessage = keep
        ? choice === 'none' ? 'No variant kept. All candidates remain available.' : `Variant ${choice} kept as a derived asset. Sibling variants remain available.`
        : choice === 'none' ? 'Marked this flip set as none.' : `Marked variant ${choice} as closest.`;
    } catch (cause) {
      if (!isCurrentMutation(ownerSongId, sequence)) return;
      errorMessage = `Could not save the flip decision: ${errorText(cause)}`;
    } finally {
      if (isCurrentMutation(ownerSongId, sequence)) busy = '';
    }
  }

  function selectRegion(region: AudioRegion) {
    setRegionForm(region);
    stopPreview(); selectionSequence++;
    previewAssetId = '';
    statusMessage = `Selected region · samples ${region.startSample.toLocaleString()}–${region.endSample.toLocaleString()}.`;
  }

  function selectCandidateDecision(choice: AudioFlipChoice) {
    selectedCandidateSlot = choice === 'none' ? '' : choice;
    void decideFlip(choice);
  }

  $: if (songId !== lastLoadedSongId) {
    stopPreview(); selectionSequence++;
    lastLoadedSongId = songId;
    mutationSequence++;
    loadSequence++;
    planLoadSequence++;
    cancelWaveformLoad(); waveformError = '';
    busy = '';
    loading = false;
    planLoading = false;
    planReady = false;
    errorMessage = '';
    statusMessage = '';
    selectedSourceKey = '';
    selectedRegionId = '';
    workbench = { assets: [], regions: [] };
    sectionOptions = [];
    currentPlanRevisionId = null; recordingSavedTempo = null;
    if (songId) void refresh('', '');
    else {
      clearRegionForm();
    }
  }

  onDestroy(() => { stopPreview(); selectionSequence++; mutationSequence++; loadSequence++; planLoadSequence++; cancelWaveformLoad(); });

  $: if (canvas) {
    drawWaveform(selectedSource, draftRange, zoomFactor, centerSample);
  }

  $: if (audioPlayer && loopSelection && selectedSource && previewAssetId === selectedSource.asset.id && draftRange && selectedSampleRate) {
    const start = draftRange.startSample / selectedSampleRate;
    const end = draftRange.endSample / selectedSampleRate;
    if (audioPlayer.currentTime < start || audioPlayer.currentTime > end) audioPlayer.currentTime = start;
  }

</script>

<section class="audio-workbench surface" aria-labelledby="audio-workbench-title">
  <header class="workbench-heading">
    <div>
      <p class="workspace-eyebrow">Persisted with this Song</p>
      <h3 id="audio-workbench-title">Audio sources &amp; regions</h3>
      <p class="helper-copy">Original audio stays immutable. Select a region, choose what it means, then keep its source and lineage attached here.</p>
    </div>
    <button class="quiet-button" onclick={() => void refresh()} disabled={loading || !!busy}>{loading ? 'Refreshing…' : 'Refresh audio'}</button>
  </header>

  <RecordingCapture {songId} baseRevisionId={currentPlanRevisionId} savedTempo={recordingSavedTempo} disabled={!!busy||loading||planLoading||!planReady} onSaved={(ownerSongId,assetId)=>{onSourceCatalogChanged(ownerSongId);if(ownerSongId===songId)void refresh(assetId, '', '');}} />
  <AudioTransform {songId} baseRevisionId={currentPlanRevisionId} source={selectedSource} region={draftRange?{...draftRange,sampleRateHz:selectedSampleRate}:null} disabled={!!busy||loading||planLoading||!planReady} onSaved={onReconstructionSaved} />

  <div class:drop-active={dropActive} class="ingest-zone" role="region" aria-label="Audio source file drop area" ondragenter={(event) => { event.preventDefault(); dropActive = true; }} ondragover={(event) => { event.preventDefault(); dropActive = true; }} ondragleave={(event) => { const target = event.currentTarget as HTMLElement; if (!target.contains(event.relatedTarget as Node | null)) dropActive = false; }} ondrop={handleDrop}>
    <div class="ingest-copy"><span class="upload-glyph" aria-hidden="true">↑</span><div><strong>Add a source recording</strong><small>WAV, MP3, M4A, WebM, or Ogg · original bytes are uploaded unchanged</small></div></div>
    <input bind:this={filePicker} class="file-picker" type="file" accept="audio/wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/webm,audio/ogg,.wav,.mp3,.m4a,.webm,.ogg" multiple aria-label="Choose audio source files" onchange={(event) => void uploadFiles(event.currentTarget.files ?? [])} />
    <button class="primary-button" onclick={() => filePicker?.click()} disabled={!songId || !!busy}>{busy.startsWith('Uploading') ? 'Uploading…' : 'Choose audio'}</button>
  </div>

  {#if errorMessage}<p class="feedback error" role="alert">{errorMessage}</p>{/if}
  {#if statusMessage}<p class="feedback" role="status">{statusMessage}</p>{/if}
  {#if busy}<p class="feedback busy" role="status">{busy}</p>{/if}
  {#if loading && !workbench.assets.length}<p class="empty-state" role="status">Loading saved audio…</p>{:else if !sourceAssets.length && !errorMessage}<p class="empty-state">No source recording or estimated stem is saved with this Song yet. Record an idea or add an audio file to begin.</p>{/if}

  {#if sourceAssets.length}
    <div class="source-layout">
      <nav class="source-list" aria-label="Song audio sources">
        {#each sourceAssets as item (sourceChoiceKey(item))}
          <button class:chosen={selectedSourceKey === sourceChoiceKey(item)} class="source-card" aria-pressed={selectedSourceKey === sourceChoiceKey(item)} onclick={() => selectSource(sourceChoiceKey(item))} disabled={!!busy}>
            <span class="asset-mark" aria-hidden="true">♫</span>
            <span class="source-name"><strong>{sourceDisplayName(item)}</strong><small>{formatDuration(item.asset.durationMs)} · {item.asset.channels ?? '—'} ch · {item.asset.sampleRateHz?.toLocaleString() ?? '—'} Hz</small>{#if item.sharedStemRoles && item.sharedStemRoles.length > 1}<small class="shared-audio-note">Same audio bytes are shared by {item.sharedStemRoles.map(stemRoleLabel).join(', ')}.</small>{/if}</span>
            <span class="asset-role">{sourceRoleLabel(item)}</span>
          </button>
        {/each}
      </nav>

      {#if selectedSource}
        <div class="editor">
          <div class="source-meta">
            <div><span class="workspace-eyebrow">Immutable source</span><strong>{sourceDisplayName(selectedSource)}</strong><small>{selectedSource.asset.byteCount.toLocaleString()} bytes · SHA-256 {selectedSource.asset.sha256}</small></div>
            <button class="quiet-button" onclick={playSource}>Play source</button>
          </div>

          <div class="wave-tools">
            <span>Waveform · {selectedSampleRate ? `${selectedSampleRate.toLocaleString()} Hz sample grid` : 'sample grid unavailable'}</span>
            <div><button class="icon-button" aria-label="Zoom out" onclick={() => setZoom(zoomFactor / 1.5)} disabled={zoomFactor <= 1}>−</button><output>{zoomFactor.toFixed(1)}×</output><button class="icon-button" aria-label="Zoom in" onclick={() => setZoom(zoomFactor * 1.5)} disabled={zoomFactor >= 32}>+</button><button class="text-button" onclick={() => { zoomFactor = 1; centerSample = totalSamples / 2; }}>Fit</button></div>
          </div>
          <div class="waveform-frame">
          <canvas
            bind:this={canvas}
            use:observeWaveform
            class="waveform"
            aria-hidden="true"
            onpointerdown={pointerDown}
            onpointermove={pointerMove}
            onpointerup={pointerUp}
            onpointercancel={pointerCancel}
          ></canvas>
          {#if draftRange}
            <button class="boundary-handle" style:left={`${boundaryPercent(draftRange.startSample,visibleBounds)}%`} role="slider" aria-label="Sample start" aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={draftRange.endSample-1} aria-valuenow={draftRange.startSample} aria-valuetext={`${(draftRange.startSample/selectedSampleRate).toFixed(3)} seconds`} onpointerdown={event=>boundaryDrag(event,'start')} onkeydown={event=>boundaryKey(event,'start')} disabled={!!busy||selectionDisabled}>Start</button>
            <button class="boundary-handle end-handle" style:left={`${boundaryPercent(draftRange.endSample,visibleBounds)}%`} role="slider" aria-label="Sample end" aria-orientation="horizontal" aria-valuemin={draftRange.startSample+1} aria-valuemax={totalSamples} aria-valuenow={draftRange.endSample} aria-valuetext={`${(draftRange.endSample/selectedSampleRate).toFixed(3)} seconds`} onpointerdown={event=>boundaryDrag(event,'end')} onkeydown={event=>boundaryKey(event,'end')} disabled={!!busy||selectionDisabled}>End</button>
          {/if}
          </div>
          {#if waveformLoading}<p class="helper-copy" role="status">Loading the full-resolution waveform for this source. Saved source choices remain available.</p>{/if}
          {#if waveformError}<p class="feedback error" role="alert">Waveform could not load: {waveformError} <button class="quiet-button" onclick={() => selectedSource && void ensureWaveform(selectedSource.asset.id)}>Retry waveform</button></p>{/if}
          <p class="helper-copy">Drag Start and End, or focus a handle and use arrow keys. Shift moves 0.1 seconds; Alt moves one decoded sample.</p>

          <div class="range-readout">
            <label>Start (decoded samples)<input aria-label="Selection start in decoded samples" type="number" min="0" max={Math.max(0, totalSamples - 1)} step="1" bind:value={startSampleInput} onchange={syncRangeFromInputs} disabled={!totalSamples || !!busy} /></label>
            <label>End (decoded samples)<input aria-label="Selection end in decoded samples" type="number" min="1" max={totalSamples} step="1" bind:value={endSampleInput} onchange={syncRangeFromInputs} disabled={!totalSamples || !!busy} /></label>
            <div class="range-summary"><strong>{draftRange ? `${formatSample(draftRange.startSample)} → ${formatSample(draftRange.endSample)}` : 'Drag across the waveform to mark a region'}</strong><small>{draftRange && selectedSampleRate ? `${((draftRange.endSample - draftRange.startSample) / selectedSampleRate).toFixed(3)} s selected` : 'Selection is measured in decoded samples.'}</small></div>
          </div>

          <button class="text-button" onclick={() => setRange({ startSample: 0, endSample: totalSamples })} disabled={!totalSamples || !!busy}>Select whole recording</button>
          <strong class="original-preview-label">{previewKind === 'candidate' ? 'Derived DSP flip preview' : previewKind === 'estimated_stem' || (!previewKind && selectedSource.role === 'estimated_stem') ? 'Estimated stem preview' : 'Original audio preview'}</strong>
          <div class="playback-row">
            <audio bind:this={audioPlayer} src={previewUrl} controls preload="metadata" aria-label={previewLabel ? `Audio playback: ${previewLabel}` : 'Audio playback'} onplay={onPreviewPlay} ontimeupdate={onTimeUpdate} onpause={()=>{if(audioPlayer?.paused&&!audioPlayer.ended)previewTransport.settled(audioPlayer);}} onended={()=>void onPlaybackEnded()} onerror={() => { if(audioPlayer)previewTransport.settled(audioPlayer); if (previewUrl) errorMessage = `Audio could not be loaded: ${previewLabel}.`; }}></audio>
            <button class="quiet-button" onclick={auditionRegion} disabled={!rangeValid || !!busy}>Play selection</button>
            <button class="quiet-button" onclick={stopPreview}>Stop</button>
            <label class="loop-toggle"><input type="checkbox" bind:checked={loopSelection} disabled={!draftRange || previewAssetId !== selectedSource.asset.id} /> Loop region</label>
            {#if previewLabel}<small class="preview-label">{previewLabel}</small>{/if}
          </div>

          <section class="sample-apply" aria-label="Apply source selection">
            <p role="status">{appliedSource ? `${sourceSelectionStatus === 'ready' ? 'Applied' : 'Saved choice, not verified'}: ${appliedSourceLabel(appliedSource)}` : 'This recording is not yet an applied input.'}</p>
            {#if sourceSelectionNotice}<p role={sourceSelectionStatus==='invalid'?'alert':'status'}>{sourceSelectionNotice}</p>{/if}
            {#if !appliedSourceCurrent}<p role="alert">The saved source choice changed. Apply the current recording or range again before sending a request.</p>{/if}
            {#if !appliedDraft}<p class="helper-copy">Preview changes are not applied to your request until you choose a button below.</p>{/if}
            <label>Use as input<select bind:value={selectionRole} onchange={changeSelectionRole} disabled={!!busy||selectionDisabled}>{#each Object.entries(sourceRoleLabels) as [value,label]}<option {value}>{label}</option>{/each}</select></label>
            {#if selectionRole === 'musical_material'}<label><input type="checkbox" bind:checked={selectionProgression} onchange={()=>{stopPreview();selectionSequence++;}} disabled={!!busy||selectionDisabled}/> Also follow how this source develops</label>{/if}
            <div class="region-actions"><button class="primary-button" onclick={()=>void applySelection(false)} disabled={!rangeValid||!!busy||selectionDisabled}>Use this sample</button><button class="quiet-button" onclick={()=>void applySelection(true)} disabled={!totalSamples||!!busy||selectionDisabled}>Use whole recording</button><button class="quiet-button" onclick={cancelSelection}>Cancel / Back</button></div>
            <p class="helper-copy">Applied input choices are saved for this Song on this device and checked again when reopened. Submitted requests retain their own exact source choices.</p>
            <p class="helper-copy">Original audio stays unchanged. Choose any range within the recording. Processing limits are shown for each operation; this choice is never shortened automatically.</p>
          </section>
          {#if appliedSourceSelections.length}<section class="applied-sources" aria-label="Applied source inputs"><strong>{sourceSelectionStatus === 'ready' ? 'Inputs for this request' : 'Saved input choices awaiting verification'}</strong>{#each appliedSourceSelections as item (item.assetId)}<div><span>{appliedSourceLabel(item)}</span><button onclick={()=>onRemoveSourceSelection(item.assetId)} disabled={!!busy||selectionDisabled} aria-label={`Remove ${item.label} from request inputs`}>Remove</button></div>{/each}</section>{/if}

          {#if selectedSource.role === 'source' || selectedSource.role === 'estimated_stem'}
          <WaveformReconstruction bind:this={waveform} {songId} source={selectedSource}
            region={draftRange ? { ...draftRange, sampleRateHz: selectedSampleRate } : null}
            disabled={!!busy || loading} onSelectSource={openReconstructionSource} onSaved={onReconstructionSaved} onBeforePlay={() => {previewTransport.stop();audioPlayer?.pause();}} />
          {:else}<p class="helper-copy">Choose a saved recording or registered estimated stem for reconstruction.</p>{/if}

          <div class="region-editor">
            <div class="region-heading"><div><span class="workspace-eyebrow">Region intent</span><strong>{selectedRegion ? 'Edit saved region' : 'Save selected region'}</strong></div></div>
            <div class="field-grid">
              <label>Label<input maxlength="160" bind:value={regionLabel} placeholder="e.g. chorus guitar pickup" disabled={!!busy} /></label>
              <label>Use this audio as<select bind:value={regionIntent} onchange={handleRegionIntentChange} disabled={!!busy}><option value="">Choose intent</option>{#each intentOptions as option}<option value={option.value}>{option.label}</option>{/each}</select></label>
              {#if regionIntent === 'inspiration'}<label>Inspiration role<select bind:value={inspirationRole} disabled={!!busy}>{#each roleOptions as option}<option value={option.value}>{option.label}</option>{/each}</select></label>{/if}
              {#if regionIntent === 'literal_sample'}
                <label>Sample type<select bind:value={sampleType} disabled={!!busy} aria-label="Sample type"><option value={null}>Unclassified — choose a type</option><option value="one_shot">One-shot</option><option value="loop">Loop</option></select><small>{selectedRegion && sampleType === null ? 'This saved sample is unclassified.' : 'Choose One-shot or Loop for this sample.'}</small></label>
                <label>Declared BPM (optional)<input type="number" min="1" max="999.99" step="0.01" bind:value={tempoBpmInput} placeholder="Not declared" disabled={!!busy} /><small>Owner-declared metadata only; no tempo is inferred.</small></label>
                <label>Declared key (optional)<input maxlength="32" bind:value={musicalKey} placeholder="Not declared" disabled={!!busy} /><small>Enter the key label as you know it.</small></label>
              {/if}
              {#if sectionOptions.length}<label>Use in selected section<select bind:value={selectedSectionInstanceId} disabled={!!busy}><option value="">No section link</option>{#each sectionOptions as option (option.instanceId)}<option value={option.instanceId}>{option.label}</option>{/each}</select><small>Section links save the current Plan revision.</small></label>{/if}
            </div>
            <div class="region-actions"><button class="primary-button" onclick={() => void saveRegion()} disabled={!canSaveRegion}>{busy === 'Saving region…' ? 'Saving…' : selectedRegion ? 'Save region edits' : 'Save region'}</button>{#if selectedRegion}<button class="quiet-button" onclick={() => clearRegionForm()}>New region</button>{/if}{#if regionIntent === 'literal_sample'}<span class="intent-note">Preserve and audition this exact sample range.</span>{:else if regionIntent === 'inspiration'}<span class="intent-note">Keep the reference and its role attached to the Song.</span>{:else if regionIntent === 'flip'}<span class="intent-note">Generate local A/B/C transformations from this saved range.</span>{:else}<span class="intent-note">Choose an intent before saving; none is inferred.</span>{/if}</div>
            {#if selectedRegion && onEditRegion}<button class="primary-button" onclick={()=>{if(selectedRegion&&!regionDirty){selectRegion(selectedRegion);onContextSelection({kind:'audio_region',id:selectedRegion.id,label:selectedRegion.label||'Saved passage',ownerSongId:songId});onEditRegion?.(selectedRegion);}}} disabled={!!busy||regionDirty}>Describe a change to this passage</button>{/if}
            {#if selectedRegion?.intent === 'inspiration'}<button class="text-button" onclick={() => selectInspirationContext(selectedRegion)}>Use this region as Inspiration context</button>{/if}
          </div>

          {#if sourceRegions.length}
            <div class="saved-regions"><div class="section-heading"><div><span class="workspace-eyebrow">Saved with source</span><strong>Regions</strong></div><span>{sourceRegions.length}</span></div>
              {#each sourceRegions as region (region.id)}
                <button class:chosen={selectedRegionId === region.id} class="region-row" aria-pressed={selectedRegionId === region.id} onclick={() => selectRegion(region)} disabled={!!busy}><span><strong>{region.label || 'Untitled region'}</strong><small>{region.sourceRole === 'estimated_stem' ? 'Estimated stem' : 'Source'} · {region.intent.replaceAll('_', ' ')} · {region.startSample.toLocaleString()}–{region.endSample.toLocaleString()} samples · {((region.endSample - region.startSample) / region.sampleRateHz).toFixed(2)} s</small></span><span class="region-role">{region.inspirationRole?.replaceAll('_', ' ') || 'No role'}</span></button>
              {/each}
            </div>
          {/if}

          {#if selectedRegion?.intent === 'flip'}
            <div class="flip-workbench">
              <div class="section-heading"><div><span class="workspace-eyebrow">Deterministic local DSP</span><strong>A / B / C flip candidates</strong></div>{#if activeFlipSets.length > 1}<label class="flip-run-picker">Set<select bind:value={selectedFlipSetId}>{#each activeFlipSets as flipSet (flipSet.id)}<option value={flipSet.id}>{flipSet.algorithmVersion} · {flipSet.id.slice(0, 8)}</option>{/each}</select></label>{/if}</div>
              <p class="helper-copy">No renderer or T4 call is made. Each candidate stays a separate derived asset with its recipe and source link.</p>
              <button class="primary-button" onclick={() => void generateFlips()} disabled={!selectedRegion || regionDirty || !!busy}>{busy.startsWith('Generating') ? 'Generating…' : activeFlipSets.length ? 'Generate another A / B / C set' : 'Generate A / B / C'}</button>
              {#if activeFlipSet}
                <div class="candidate-grid">
                  {#each activeFlipSet.candidates as candidate (candidate.id)}
                    <article class:chosen={selectedCandidateSlot === candidate.slot || activeFlipSet.selectedSlot === candidate.slot} class="candidate-card">
                      <div class="candidate-head"><strong>Variant {candidate.slot}</strong>{#if activeFlipSet.keptCandidateId === candidate.id}<span class="kept-badge">Kept</span>{:else if activeFlipSet.selectedSlot === candidate.slot}<span class="choice-badge">Closest</span>{/if}</div>
                      <small>{candidate.asset.durationMs ? formatDuration(candidate.asset.durationMs) : 'Audio variant'} · {candidate.asset.byteCount.toLocaleString()} bytes</small>
                      <div class="candidate-actions"><button class="quiet-button" onclick={() => selectFlipCandidateContext(candidate)}>Use as Coproducer context</button><button class="quiet-button" onclick={() => playCandidate(candidate)}>{selectedCandidateSlot === candidate.slot ? 'Play again' : `Audition ${candidate.slot}`}</button></div>
                      <details><summary>DSP recipe</summary><pre>{JSON.stringify(candidate.recipe, null, 2)}</pre></details>
                    </article>
                  {/each}
                </div>
                {#if activeFlipSet.candidates.length}
                  <div class="decision-row"><span>Closest to your intent?</span><div>{#each ['A', 'B', 'C', 'none'] as choice}<button class:chosen={activeFlipSet.selectedSlot === choice} class="choice-button" onclick={() => selectCandidateDecision(choice as AudioFlipChoice)} disabled={!!busy}>{choice === 'none' ? 'None' : choice}</button>{/each}</div></div>
                  <button class="keep-button" onclick={() => { const choice = activeFlipSet.selectedSlot ?? (selectedCandidateSlot || 'none'); void decideFlip(choice, choice !== 'none'); }} disabled={!!busy || (!activeFlipSet.selectedSlot && !selectedCandidateSlot) || activeFlipSet.selectedSlot === 'none'}>{busy.startsWith('Keeping') ? 'Keeping…' : 'Keep this variant'}</button>
                  <small class="helper-copy">Keeping adds the chosen result as a derived asset. It does not remove the other variants.</small>
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .waveform-frame{position:relative;margin:24px 18px}.boundary-handle{position:absolute;top:-20px;transform:translateX(-50%);min-width:44px;min-height:44px;border:2px solid var(--cyan);border-radius:7px;background:var(--control-bg);color:var(--text-strong);font:inherit;font-size:11px;cursor:ew-resize;touch-action:none;z-index:1}.boundary-handle:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}.end-handle{top:auto;bottom:-20px}.sample-apply,.applied-sources{display:grid;gap:10px;padding:12px;border:1px solid var(--line);border-radius:10px}.sample-apply label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.sample-apply select{padding:9px;background:var(--control-bg);color:var(--text);border:1px solid var(--line);border-radius:8px}.applied-sources>div{display:flex;gap:10px;align-items:center;justify-content:space-between}.applied-sources span{overflow-wrap:anywhere}
  .audio-workbench { display: grid; gap: 13px; }
  .workbench-heading,.source-meta,.wave-tools,.range-readout,.playback-row,.region-heading,.region-actions,.section-heading,.candidate-head,.decision-row { align-items: center; display: flex; flex-wrap: wrap; gap: 10px; justify-content: space-between; }
  .workbench-heading { align-items: flex-start; }
  .workbench-heading h3 { color: var(--text-strong); font-size: 18px; letter-spacing: -.02em; margin: 0 0 5px; }
  .workspace-eyebrow { color: var(--muted); display: block; font-size: 9px; font-weight: 800; letter-spacing: .13em; margin: 0 0 5px; text-transform: uppercase; }
  .helper-copy { color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 0; }
  .ingest-zone { align-items: center; background: var(--card-bg); border: 1px dashed var(--control-border); border-radius: 13px; display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; min-height: 68px; padding: 12px; transition: border-color .15s ease, background .15s ease; }
  .ingest-zone.drop-active { background: var(--active-bg); border-color: var(--active-border); }
  .ingest-copy { align-items: center; display: flex; gap: 10px; }
  .ingest-copy strong,.section-heading strong,.region-heading strong { color: var(--text-strong); display: block; font-size: 12px; }
  .ingest-copy small,.source-name small,.source-meta small,.field-grid label small { color: var(--muted); display: block; font-size: 9px; margin-top: 4px; }
  .upload-glyph,.asset-mark { align-items: center; background: var(--icon-bg); border: 1px solid var(--line); border-radius: 10px; color: var(--cyan); display: grid; flex: 0 0 34px; font-size: 17px; height: 34px; justify-content: center; }
  .file-picker { height: 1px; opacity: 0; overflow: hidden; position: absolute; width: 1px; }
  .primary-button,.quiet-button,.text-button,.icon-button,.choice-button,.keep-button { border: 1px solid var(--line); border-radius: 9px; color: var(--text-strong); cursor: pointer; font-size: 10px; font-weight: 750; min-height: 34px; padding: 8px 11px; }
  .primary-button,.keep-button { background: var(--active-bg); border-color: var(--active-border); }
  .quiet-button,.text-button,.icon-button,.choice-button { background: var(--button-bg); }
  .text-button { min-height: 28px; padding: 5px 9px; }
  .icon-button { font-size: 17px; min-height: 28px; padding: 1px 9px; }
  button:disabled { cursor: not-allowed; opacity: .48; }
  .feedback,.empty-state { border-left: 2px solid var(--cyan); color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 0; padding: 7px 9px; }
  .feedback.error { border-color: #e8968d; color: #e8968d; overflow-wrap: anywhere; }
  .feedback.busy { border-color: var(--blue); }
  .source-layout { display: grid; gap: 12px; grid-template-columns: minmax(210px,.72fr) minmax(0,2fr); }
  .source-list { align-content: start; display: grid; gap: 7px; }
  .source-card { align-items: center; background: var(--card-bg); border: 1px solid var(--line); border-radius: 11px; color: var(--text); cursor: pointer; display: flex; gap: 8px; min-width: 0; padding: 9px; text-align: left; }
  .source-card.chosen { background: var(--active-bg); border-color: var(--active-border); }
  .source-name { flex: 1; min-width: 0; }
  .source-name strong { color: var(--text-strong); display: block; font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .asset-role,.region-role { border: 1px solid var(--line); border-radius: 999px; color: var(--muted); flex: 0 0 auto; font-size: 8px; padding: 3px 6px; }
  .editor { background: var(--card-bg); border: 1px solid var(--line); border-radius: 14px; display: grid; gap: 11px; min-width: 0; padding: 12px; }
  .source-meta { align-items: flex-start; }
  .source-meta strong { color: var(--text-strong); display: block; font-size: 11px; overflow-wrap: anywhere; }
  .source-meta small { overflow-wrap: anywhere; }
  .wave-tools { color: var(--muted); font-size: 9px; }
  .wave-tools > div { align-items: center; display: flex; gap: 5px; }
  .wave-tools output { color: var(--text-strong); font-size: 9px; min-width: 31px; text-align: center; }
  .waveform { --wave-bg: rgba(0,0,0,.14); --wave-color: var(--cyan); --wave-selection: var(--active-border); background: var(--wave-bg); border: 1px solid var(--line); border-radius: 11px; cursor: crosshair; display: block; height: 128px; touch-action: none; width: 100%; }
  .range-readout { align-items: end; justify-content: start; }
  .range-readout label,.field-grid label { color: var(--text-label); display: grid; flex: 0 1 140px; font-size: 9px; font-weight: 750; gap: 5px; margin: 0; }
  .range-readout input,.field-grid input,.field-grid select,.flip-run-picker select { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 8px; color: var(--text); font: inherit; font-size: 10px; min-width: 0; padding: 8px; width: 100%; }
  .range-summary { display: grid; flex: 1 1 220px; gap: 3px; min-width: 0; }
  .range-summary strong { color: var(--text-strong); font-size: 10px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .range-summary small,.preview-label { color: var(--muted); font-size: 9px; }
  .playback-row { align-items: center; justify-content: flex-start; }
  .playback-row audio { flex: 1 1 260px; height: 34px; max-width: 100%; min-width: 220px; }
  .loop-toggle { align-items: center; color: var(--text-subtle); display: flex; font-size: 9px; gap: 5px; white-space: nowrap; }
  .loop-toggle input { accent-color: var(--cyan); }
  .region-editor,.saved-regions,.flip-workbench { border-top: 1px solid var(--line); display: grid; gap: 9px; padding-top: 11px; }
  .region-id { color: var(--muted); font-size: 8px; overflow-wrap: anywhere; }
  .field-grid { display: grid; gap: 8px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .field-grid label { flex-basis: auto; }
  .region-actions { justify-content: flex-start; }
  .intent-note { color: var(--muted); font-size: 9px; }
  .section-heading { justify-content: flex-start; }
  .section-heading > span { color: var(--muted); font-size: 9px; }
  .region-row { align-items: center; background: transparent; border: 0; border-top: 1px solid var(--line); color: var(--text); cursor: pointer; display: flex; gap: 8px; justify-content: space-between; padding: 8px 3px; text-align: left; }
  .region-row.chosen { background: var(--active-bg); border-radius: 8px; }
  .region-row strong { color: var(--text-strong); display: block; font-size: 10px; }
  .region-row small { color: var(--muted); display: block; font-size: 9px; margin-top: 3px; }
  .region-role { font-size: 8px; }
  .flip-run-picker { align-items: center; color: var(--muted); display: flex; font-size: 9px; gap: 5px; }
  .flip-run-picker select { padding: 5px 7px; width: auto; }
  .candidate-grid { display: grid; gap: 8px; grid-template-columns: repeat(3,minmax(0,1fr)); }
  .candidate-card { background: var(--panel-bg); border: 1px solid var(--line); border-radius: 11px; display: grid; gap: 7px; min-width: 0; padding: 9px; }
  .candidate-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .candidate-actions .quiet-button { flex: 1 1 auto; }
  .candidate-card.chosen { border-color: var(--active-border); }
  .candidate-head strong { color: var(--text-strong); font-size: 11px; }
  .candidate-card > small { color: var(--muted); font-size: 9px; }
  .kept-badge,.choice-badge { border: 1px solid var(--active-border); border-radius: 999px; color: var(--cyan); font-size: 8px; padding: 3px 6px; }
  .choice-badge { border-color: var(--blue); color: var(--blue); }
  .candidate-card details { color: var(--muted); font-size: 8px; }
  .candidate-card summary { cursor: pointer; }
  .candidate-card pre { color: var(--text-subtle); font-size: 8px; max-height: 120px; overflow: auto; white-space: pre-wrap; }
  .decision-row { border-top: 1px solid var(--line); color: var(--text-subtle); font-size: 9px; padding-top: 8px; }
  .decision-row > div { display: flex; gap: 5px; }
  .choice-button { min-height: 28px; padding: 5px 9px; }
  .choice-button.chosen { background: var(--active-bg); border-color: var(--active-border); }
  .keep-button { justify-self: start; }
  @media (max-width: 850px) { .source-layout { grid-template-columns: 1fr; }.source-list { grid-template-columns: repeat(2,minmax(0,1fr)); } }
  @media (max-width: 600px) { .source-list,.field-grid,.candidate-grid { grid-template-columns: 1fr; }.range-readout { align-items: stretch; }.range-readout label { flex: 1 1 42%; }.range-summary { flex-basis: 100%; }.workbench-heading { align-items: flex-start; }.region-role { display: none; } }
</style>

