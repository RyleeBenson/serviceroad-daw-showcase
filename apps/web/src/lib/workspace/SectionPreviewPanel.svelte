<script lang="ts">
  import { clearPendingSectionPreview, findRecoveredSectionPreview, readPendingSectionPreview, sectionPreviewStorageKey, sectionPreviewNotAdmitted, samePreviewDecision, type PendingSectionPreview } from '$lib/section-preview-recovery';
  import SupportDetails from './SupportDetails.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { isPollingVisible, watchPollingVisibility } from './poll-visibility';
  import {
    ControlApiError,
    applyPreviewSet,
    createPreviewSet,
    getPreviewSet,
    listPreviewSets,
    savePreviewDecision
  } from '$lib/control-api';
  import type {
    ControlAsset,
    ControlAssetReference,
    CreatePreviewSetInput,
    PreviewCandidateRead,
    PreviewDecisionInput,
    PreviewSetRead,
    PreviewSlot,
    SongPlanRead
  } from '$lib/control-api';
  import { buildPreviewCandidateMutations, defaultPreviewSummary, defaultPreviewTreatments, previewCandidateDescriptionMaxLength, previewRequestBlockers } from './preview-variation.mjs';

  type PreviewSectionContext = {
    definitionId: string;
    instanceId: string;
    title: string;
    kind: string;
    occurrence: number;
    order: number;
    lyricsState: string;
    preserveState: string;
    musicalNotes: string;
    abcState: string;
    abcAssetId?: string;
    lyricsText?: string | null;
    style?: string | null;
    tempoBpm?: number | null;
    feltPulse?: string | null;
  };
  type RendererCapabilityReport = {
    requirements?: Array<{ id: string; classification: string; state: string; detail?: string }>;
    textBudget?: {
      lyrics?: { utf16CodeUnits?: number; maxUtf16CodeUnits?: number; estimatedTokens?: number };
      style?: { utf16CodeUnits?: number; maxUtf16CodeUnits?: number; limitKind?: string; estimatedTokens?: number };
      abc?: { present?: boolean; utf8Bytes?: number; genericRequestByteLimit?: number | null };
      estimatedInputTokens?: number;
    };
    outputBudget?: {
      semanticOutputReserveTokens?: number | null;
      estimatedInputTokens?: number | null;
      estimatedAbcPlannerReserveTokens?: number | null;
      contextTokens?: number | null;
      nominalMaxAudioSeconds?: number | null;
      durationFramesPerSecond?: number;
      contextFitNote?: string;
    };
  };
  type RendererOutcomeEvidence = {
    jobExecutionSucceeded?: boolean | null;
    audioReturned?: boolean | null;
    audioOutputCount?: number | null;
    audioDurationMs?: number | null;
    generatedAbcTruncated?: boolean | null;
    semanticTruncated?: boolean | null;
    musicalCompletion?: string;
  };

  export let songId = '';
  export let plan: SongPlanRead | null = null;
  export let planState: 'loading' | 'ready' | 'missing' | 'error' | 'not-open' = 'not-open';
  export let section: PreviewSectionContext | null = null;
  export let onPlanChanged: (plan?: SongPlanRead) => void | Promise<void> = () => {};
  export let onContextSelection: (selection: { kind: 'preview_set' | 'preview_candidate'; id: string; label: string; ownerSongId: string }) => void = () => {};
  export let onUseCandidateTake: (take: PreviewCandidateRead['takes'][number], previewSetId: string, candidateId: string) => void | Promise<void> = () => {};

  const traitOptions = [
    'groove',
    'melody',
    'harmony',
    'riff character',
    'lyrics / phrasing',
    'drums',
    'bass movement',
    'texture',
    'dynamics',
    'transition'
  ];
  const slots: PreviewSlot[] = ['A', 'B', 'C'];
  const previewLyricsMaxCodeUnits = 40000;
  const previewStyleInputMaxCodeUnits = 600;
  const previewSemanticMaxTokens = 1024;

  let previewSets: PreviewSetRead[] = [];
  let activePreviewSet: PreviewSetRead | null = null;
  let selectedPreviewSetId = '';
  let loading = false;
  let creating = false;
  let savingDecision = false;
  let applying = false;
  let errorMessage = '';
  let refreshError = '';
  let notice = '';
  let loadedSongId = '';
  let loadedPlanKey = '';
  let loadSequence = 0;
  let formTargetKey = '';
  let pendingPreview: PendingSectionPreview | null = null;
  let pendingPreviewError = '';
  let pendingOwner = '';
  let requestSequence = 0;
  let decisionSequence = 0, applySequence = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  let lyricsText = '';
  let instrumentalOnly = false;
  let styleText = '';
  let tempoText = '';
  let feltPulse = '';
  let cot: 'off' | 'melody' | 'full' = 'off';
  let guidanceScale = 1;
  let inferenceSteps = 8;
  let semanticMinTokens = 0;
  let semanticMaxTokens = 448;
  let allowedAxes = ['groove', 'arrangement intensity', 'texture'];
  let mutations: Record<PreviewSlot, Record<string, string>> = {
    A: defaultPreviewTreatments('A', ['groove', 'arrangement intensity', 'texture']),
    B: defaultPreviewTreatments('B', ['groove', 'arrangement intensity', 'texture']),
    C: defaultPreviewTreatments('C', ['groove', 'arrangement intensity', 'texture'])
  };
  let mutationSummaries: Record<PreviewSlot, string> = {
    A: defaultPreviewSummary('A'), B: defaultPreviewSummary('B'), C: defaultPreviewSummary('C')
  };
  let candidateSeeds: Record<PreviewSlot, number> = { A: 0, B: 0, C: 0 };

  let closestCandidateId: string | null = null;
  let selectedNone = false;
  let keepTraits: string[] = [];
  let changeTraits: string[] = [];
  let decisionNote = '';
  let loadedDecisionSignature = '';
  let useCandidateAbcAsDraft = false;

  $: targetKey = section ? `${section.definitionId}:${section.instanceId}:${plan?.currentRevision.id ?? ''}` : '';
  $: hasLinkedAbc = Boolean(section?.abcAssetId);
  $: instrumentalAllowed = Boolean(section?.lyricsState === 'intentionally_instrumental' && section.lyricsText == null);
  $: lyricsPresent = Boolean(lyricsText.trim());
  $: nominalPreviewAllowanceSeconds = semanticMaxTokens / 25;
  $: capabilityLyricsLength = (instrumentalOnly ? '[Instrumental]' : lyricsText).length;
  $: validTempo = tempoText.trim() === '' || (Number.isInteger(Number(tempoText)) && Number(tempoText) >= 30 && Number(tempoText) <= 300);
  $: effectiveAllowedAxes = allowedAxes.filter((axis) => !/lyric/i.test(axis)
    && !(hasLinkedAbc && ['melody', 'harmony'].includes(axis.toLowerCase())));
  // Pass reactive inputs directly so Svelte tracks edits made in the candidate fields.
  $: candidateMutations = candidateMutationMaps(effectiveAllowedAxes, mutations, mutationSummaries);
  $: lockedSummary = [
    instrumentalOnly ? 'instrumental-only marker [Instrumental]' : 'exact lyrics',
    'section role',
    'style direction',
    'short section length target',
    ...(hasLinkedAbc ? ['linked ABC melody'] : []),
    ...(tempoText.trim() ? ['tempo'] : []),
    ...(feltPulse.trim() ? ['felt pulse'] : [])
  ];
  // Keep presentation labels separate from the canonical constraint vocabulary
  // enforced by the control-plane compiler.
  $: lockedConstraintKeys = [
    'lyrics',
    'section role',
    'style direction',
    'short section length target',
    ...(hasLinkedAbc ? ['melody', 'harmony'] : []),
    ...(tempoText.trim() ? ['tempo'] : []),
    ...(feltPulse.trim() ? ['felt pulse'] : [])
  ];
  $: requestBlockers = previewRequestBlockers({
    hasSong: Boolean(songId),
    planReady: Boolean(plan && planState === 'ready'),
    hasSection: Boolean(section),
    instrumentalOnly,
    instrumentalAllowed,
    sectionIntentionallyInstrumental: section?.lyricsState === 'intentionally_instrumental',
    lyricsPresent,
    lyricsCodeUnits: capabilityLyricsLength,
    maxLyricsCodeUnits: previewLyricsMaxCodeUnits,
    stylePresent: Boolean(styleText.trim()),
    styleCodeUnits: styleText.length,
    maxStyleCodeUnits: previewStyleInputMaxCodeUnits,
    validTempo,
    allowedAxisCount: effectiveAllowedAxes.length,
    candidateMutationsValid: candidateMutations !== null,
    busy: creating || loading,
    semanticMinTokens,
    semanticMaxTokens,
    maxSemanticTokens: previewSemanticMaxTokens,
    guidanceScale,
    inferenceSteps,
    hasLinkedAbc,
    cot
  });
  $: canRequest = requestBlockers.length === 0 && !pendingPreview && !pendingPreviewError;
  $: if (songId !== pendingOwner) {
    pendingOwner = songId; requestSequence += 1; decisionSequence += 1; applySequence += 1; creating = false; savingDecision = false; applying = false;
    pendingPreview = null; pendingPreviewError = '';
    if (songId && typeof localStorage !== 'undefined') restorePendingPreview(songId);
  }
  $: decisionInput = activePreviewSet ? buildDecisionInput() : null;
  $: decisionSignature = decisionInput ? JSON.stringify(decisionInput) : '';
  $: decisionDirty = Boolean(activePreviewSet && decisionSignature !== loadedDecisionSignature);
  $: candidatesRunning = isSetActive(activePreviewSet);
  $: applyIsStale = Boolean(activePreviewSet && plan && !sameId(activePreviewSet.sourcePlanRevisionId, plan.currentRevision.id));
  $: previewTargetMismatch = Boolean(activePreviewSet && section && (!sameId(activePreviewSet.sectionDefinitionId, section.definitionId) || !sameId(activePreviewSet.sectionInstanceId, section.instanceId)));
  $: candidateSlots = activePreviewSet?.candidates ?? [];
  $: selectedDecisionCandidate = activePreviewSet?.candidates.find((candidate) => candidate.id === activePreviewSet?.decision?.closestCandidateId) ?? null;
  $: if (!selectedDecisionCandidate || !scoreAsset(selectedDecisionCandidate)) useCandidateAbcAsDraft = false;

  $: if (targetKey !== formTargetKey) {
    formTargetKey = targetKey;
    lyricsText = section?.lyricsText ?? '';
    instrumentalOnly = false;
    styleText = section?.style ?? '';
    tempoText = section?.tempoBpm == null ? '' : String(section.tempoBpm);
    feltPulse = section?.feltPulse ?? '';
    cot = section?.abcAssetId ? 'melody' : 'off';
    allowedAxes = ['groove', 'arrangement intensity', 'texture'];
    mutations = {
      A: defaultPreviewTreatments('A', allowedAxes),
      B: defaultPreviewTreatments('B', allowedAxes),
      C: defaultPreviewTreatments('C', allowedAxes)
    };
    mutationSummaries = { A: defaultPreviewSummary('A'), B: defaultPreviewSummary('B'), C: defaultPreviewSummary('C') };
    candidateSeeds = { A: randomSeed(), B: randomSeed(), C: randomSeed() };
    notice = '';
    errorMessage = '';
    const match = section
      ? previewSets.find((item) => sameId(item.sectionDefinitionId, section.definitionId) && sameId(item.sectionInstanceId, section.instanceId))
      : null;
    if (match) void selectPreviewSet(match.id);
    else if (activePreviewSet && (!section || !sameId(activePreviewSet.sectionDefinitionId, section.definitionId) || !sameId(activePreviewSet.sectionInstanceId, section.instanceId))) {
      activePreviewSet = null;
      selectedPreviewSetId = '';
    }
  }

  $: if (songId && planState === 'ready' && plan && `${songId}:${plan.currentRevision.id}` !== loadedPlanKey) {
    loadedSongId = songId;
    loadedPlanKey = `${songId}:${plan.currentRevision.id}`;
    void loadPreviewSets(songId);
  } else if (!songId && loadedSongId) {
    loadedSongId = '';
    loadedPlanKey = '';
    previewSets = [];
    activePreviewSet = null;
    selectedPreviewSetId = '';
    stopPolling();
  }

  function restorePendingPreview(owner: string) {
    try { pendingPreview = readPendingSectionPreview(localStorage, owner); pendingPreviewError = ''; }
    catch (cause) { pendingPreviewError = errorText(cause); }
  }

  function errorText(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function sameId(left: string | null | undefined, right: string | null | undefined): boolean {
    return typeof left === 'string' && typeof right === 'string'
      && left.toLocaleLowerCase('en-US') === right.toLocaleLowerCase('en-US');
  }

  function setAllowedAxes(next: string[]) {
    allowedAxes = next;
    mutations = {
      A: { ...defaultPreviewTreatments('A', next), ...mutations.A },
      B: { ...defaultPreviewTreatments('B', next), ...mutations.B },
      C: { ...defaultPreviewTreatments('C', next), ...mutations.C }
    };
  }

  function candidateMutationMaps(
    axes: string[],
    treatments: Record<PreviewSlot, Record<string, string>>,
    summaries: Record<PreviewSlot, string>
  ) {
    try {
      return buildPreviewCandidateMutations(axes, treatments, summaries);
    } catch {
      return null;
    }
  }

  function sourceUrl(asset: ControlAssetReference | ControlAsset | null | undefined): string {
    if (!asset?.contentUrl) return '';
    const value = asset.contentUrl;
    if (/^https?:\/\//i.test(value) || value.startsWith('/control/')) return value;
    return `/control${value.startsWith('/') ? value : `/${value}`}`;
  }

  function audioAsset(candidate: PreviewCandidateRead): ControlAssetReference | ControlAsset | null {
    return candidate.audio ?? candidate.takes[0]?.audio ?? null;
  }

  function scoreAsset(candidate: PreviewCandidateRead): ControlAssetReference | null {
    return candidate.abc ?? candidate.takes[0]?.score ?? null;
  }

  function capabilityReport(candidate: PreviewCandidateRead): RendererCapabilityReport | null {
    const report = candidate.submittedSettings?.rendererCapabilities;
    return report && typeof report === 'object' ? report as RendererCapabilityReport : null;
  }

  function receiptAsset(candidate: PreviewCandidateRead): ControlAssetReference | null {
    return candidate.receiptAsset ?? candidate.takes[0]?.receipt ?? null;
  }

  function durationLabel(candidate: PreviewCandidateRead): string {
    const durationValue = candidate.timing?.audioDurationMs ?? candidate.timing?.audio_duration_ms ?? candidate.takes[0]?.generation.audioDurationMs ?? null;
    const durationMs = typeof durationValue === 'number' ? durationValue : Number.isFinite(Number(durationValue)) ? Number(durationValue) : null;
    if (durationMs == null || !Number.isFinite(durationMs)) return 'Duration not recorded';
    const seconds = durationMs / 1000;
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
  }

  function wallTimeLabel(candidate: PreviewCandidateRead): string {
    const value = candidate.timing?.wallMs ?? candidate.timing?.wall_ms ?? candidate.takes[0]?.generation.wallMs ?? null;
    const milliseconds = typeof value === 'number' ? value : Number.isFinite(Number(value)) ? Number(value) : null;
    return milliseconds == null ? 'Wall time not recorded' : `${milliseconds.toFixed(1)} ms renderer time`;
  }

  function candidateStatus(candidate: PreviewCandidateRead): string {
    return candidate.status;
  }

  function statusLabel(status: string): string {
    const labels: Record<string, string> = {
      queued: 'Queued',
      starting_renderer: 'Renderer waking',
      renderer_waking: 'Renderer waking',
      running: 'Generating',
      succeeded: 'Ready',
      failed: 'Failed',
      outcome_unknown: 'Renderer result unknown · no retry',
      partial: 'Partially ready',
      partial_failed: 'Partially failed',
      partial_outcome_unknown: 'Partial · renderer result unknown',
      ready: 'Preview ready',
      decided: 'Decision saved',
      applied: 'Direction applied'
    };
    return labels[status] ?? status.replaceAll('_', ' ');
  }

  function isCandidateActive(candidate: PreviewCandidateRead): boolean {
    return ['queued', 'starting_renderer', 'renderer_waking', 'running'].includes(candidateStatus(candidate));
  }

  function isSetActive(value: PreviewSetRead | null): boolean {
    return Boolean(value && (['queued', 'starting_renderer', 'renderer_waking', 'running'].includes(value.status) || value.candidates.some(isCandidateActive)));
  }

  function overallStatus(value: PreviewSetRead): string {
    if (value.status === 'applied') return 'Direction applied';
    if (value.status === 'decided') return 'Decision saved';
    if (value.candidates.some((candidate) => candidateStatus(candidate) === 'starting_renderer' || candidateStatus(candidate) === 'renderer_waking')) return 'Renderer waking';
    const active = value.candidates.find(isCandidateActive);
    if (active) return `${active.slot === 'A' || active.slot === 'B' || active.slot === 'C' ? `Preview ${active.slot}` : 'Preview'} · ${statusLabel(candidateStatus(active))}`;
    const succeeded = value.candidates.filter((candidate) => candidateStatus(candidate) === 'succeeded').length;
    const failed = value.candidates.filter((candidate) => candidateStatus(candidate) === 'failed').length;
    if (succeeded === 3 || value.status === 'ready') return 'Preview ready';
    if (succeeded && failed) return `${succeeded} ready · ${failed} failed`; // successful siblings remain available
    if (failed && !succeeded) return 'Preview failed';
    return statusLabel(value.status);
  }

  function listLocked(value: PreviewSetRead): string[] {
    return value.constraints.locked;
  }

  function listOpen(value: PreviewSetRead): string[] {
    return value.constraints.allowedToVary;
  }

  async function loadPreviewSets(forSongId = songId) {
    if (!forSongId || planState !== 'ready') return;
    const sequence = ++loadSequence;
    loading = true;
    refreshError = '';
    try {
      const result = await listPreviewSets(forSongId);
      if (sequence !== loadSequence || forSongId !== songId) return;
      previewSets = [...result.previewSets].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const recovered = pendingPreview ? findRecoveredSectionPreview(previewSets, pendingPreview) : null;
      if (recovered && pendingPreview) {
        clearPendingSectionPreview(localStorage, pendingPreview);
        restorePendingPreview(forSongId);
        notice = 'Recovered the exact saved Preview request. No new request was submitted.';
      }
      const recoveredForTarget = recovered && section && sameId(recovered.sectionDefinitionId, section.definitionId) && sameId(recovered.sectionInstanceId, section.instanceId) ? recovered : null;
      const match = recoveredForTarget ?? (section
        ? previewSets.find((item) => sameId(item.sectionDefinitionId, section.definitionId) && sameId(item.sectionInstanceId, section.instanceId))
        : previewSets[0]);
      if (match) await selectPreviewSet(match.id, sequence);
      else {
        activePreviewSet = null;
        selectedPreviewSetId = '';
        stopPolling();
      }
    } catch (cause) {
      if (sequence !== loadSequence) return;
      refreshError = `Durable PreviewSets could not be loaded: ${errorText(cause)}`;
    } finally {
      if (sequence === loadSequence) loading = false;
    }
  }

  async function selectPreviewSet(id: string, sequence?: number, selectCoproducerContext = false) {
    if (!id) return;
    if (selectedPreviewSetId !== id) useCandidateAbcAsDraft = false;
    selectedPreviewSetId = id;
    const owner = songId, ownerSequence = requestSequence, selectedTarget = targetKey;
    refreshError = '';
    try {
      const result = await getPreviewSet(id);
      if (!sameId(songId, owner) || ownerSequence !== requestSequence || selectedTarget !== targetKey || !sameId(result.previewSet.songId, owner) || !sameId(result.previewSet.id, id)) return;
      if (sequence != null && sequence !== loadSequence) return;
      if (selectedPreviewSetId !== id) return;
      activePreviewSet = result.previewSet;
      if (selectCoproducerContext) onContextSelection({ kind: 'preview_set', id: result.previewSet.id, label: `PreviewSet · ${result.previewSet.id}`, ownerSongId: songId });
      syncDecisionForm(result.previewSet.decision ?? null);
      schedulePolling();
    } catch (cause) {
      if (!sameId(songId, owner) || ownerSequence !== requestSequence || selectedTarget !== targetKey) return;
      refreshError = `PreviewSet ${id} could not be read: ${errorText(cause)}`;
    }
  }

  async function refreshActivePreview() {
    restorePendingPreview(songId);
    if (pendingPreview || pendingPreviewError) { await loadPreviewSets(); return; }
    if (activePreviewSet) await selectPreviewSet(activePreviewSet.id);
    else await loadPreviewSets();
  }

  async function pollActivePreview(id: string) {
    if (!isPollingVisible()) return;
    try {
      const result = await getPreviewSet(id);
      if (activePreviewSet?.id === id) {
        activePreviewSet = result.previewSet;
        previewSets = previewSets.map((item) => item.id === id ? result.previewSet : item);
        if (result.previewSet.decision && !decisionDirty) syncDecisionForm(result.previewSet.decision);
      }
    } catch (cause) {
      refreshError = `Status refresh failed; the last durable PreviewSet read remains visible. ${errorText(cause)}`;
    } finally {
      schedulePolling();
    }
  }

  function schedulePolling() {
    stopPolling();
    if (!activePreviewSet || !isSetActive(activePreviewSet) || !isPollingVisible()) return;
    const id = activePreviewSet.id;
    pollTimer = setTimeout(() => void pollActivePreview(id), 2500);
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function randomSeed(): number {
    const bytes = new Uint32Array(1);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else bytes[0] = Math.floor(Math.random() * 0xffffffff);
    return bytes[0] & 0x7fffffff;
  }

  function idempotencyKey(): string {
    return globalThis.crypto?.randomUUID?.() ?? `preview-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function buildCreateInput(): CreatePreviewSetInput | null {
    if (!section || !plan || !canRequest) return null;
    const tempo = tempoText.trim() ? Number(tempoText) : undefined;
    const context: CreatePreviewSetInput['context'] = {
      lyrics: instrumentalOnly ? '[Instrumental]' : lyricsText,
      instrumentalOnly,
      style: styleText,
      settings: {
        cot,
        guidance_scale: guidanceScale,
        num_inference_steps: inferenceSteps,
        semantic_min_tokens: semanticMinTokens,
        semantic_max_tokens: semanticMaxTokens
      },
      ...(tempo != null ? { tempoBpm: tempo } : {}),
      ...(feltPulse.trim() ? { feltPulse } : {})
    };
    const constraints = {
      locked: lockedConstraintKeys,
      allowedToVary: effectiveAllowedAxes
    };
    if (!candidateMutations) return null;
    const candidates = slots.map((slot) => ({
      slot,
      seed: candidateSeeds[slot],
      mutation: candidateMutations[slot]
    }));
    return {
      planRevisionId: plan.currentRevision.id,
      sectionDefinitionId: section.definitionId,
      sectionInstanceId: section.instanceId,
      context,
      constraints,
      candidates
    };
  }

  async function requestPreviews() {
    errorMessage = '';
    refreshError = '';
    notice = '';
    if (!instrumentalOnly && !lyricsPresent) {
      errorMessage = 'Preview unavailable until exact lyric text is supplied or Instrumental only is selected. No placeholder syllables will be added.';
      return;
    }
    if (!instrumentalOnly && section?.lyricsState === 'intentionally_instrumental') {
      errorMessage = 'This section is marked intentionally instrumental. Select Instrumental only to submit the exact [Instrumental] marker.';
      return;
    }
    if (instrumentalOnly && !instrumentalAllowed) {
      errorMessage = 'Instrumental only requires this immutable section to be marked intentionally_instrumental with no stored lyricsText.';
      return;
    }
    if (!styleText.trim()) {
      errorMessage = 'Add the section style direction from the source material before requesting a Preview.';
      return;
    }
    const input = buildCreateInput();
    if (!input || !songId || !section || !plan) return;
    restorePendingPreview(songId);
    if (pendingPreview || pendingPreviewError) {
      errorMessage = pendingPreviewError || 'A saved Preview request still needs reconciliation. Check or retry that exact request before creating another.';
      return;
    }
    const pending: PendingSectionPreview = { version: 1, songId, key: idempotencyKey(), input: structuredClone(input) };
    try {
      // Persist exact body and key before any possible remote admission.
      localStorage.setItem(sectionPreviewStorageKey(songId), JSON.stringify(pending));
      pendingPreview = pending;
    } catch (cause) { pendingPreviewError = errorText(cause); errorMessage = pendingPreviewError; return; }
    await submitPendingPreview(pending, true);
  }

  async function retryPendingPreview() {
    if (creating || loading || !songId) return;
    restorePendingPreview(songId);
    if (!pendingPreview || pendingPreviewError) return;
    const pending = pendingPreview;
    // First reconcile by exact key; explicit retry never creates a new identity.
    await loadPreviewSets(pending.songId);
    if (!sameId(songId, pending.songId) || pendingPreview?.key !== pending.key) return;
    await submitPendingPreview(pending);
  }

  async function submitPendingPreview(pending: PendingSectionPreview, freshSubmission = false) {
    if (creating) return;
    const sequence = ++requestSequence, owner = pending.songId, requestTarget = targetKey;
    const ownerCurrent = () => sequence === requestSequence && sameId(songId, owner);
    const current = () => ownerCurrent() && requestTarget === targetKey
      && sameId(section?.definitionId, pending.input.sectionDefinitionId) && sameId(section?.instanceId, pending.input.sectionInstanceId);
    creating = true; errorMessage = ''; refreshError = ''; notice = '';
    ++loadSequence; // An older index cannot erase the newly acknowledged result.
    try {
      const result = await createPreviewSet(owner, pending.input, pending.key);
      if (!findRecoveredSectionPreview([result.previewSet], pending)) throw new Error('The Preview receipt does not match the exact saved request.');
      clearPendingSectionPreview(localStorage, pending);
      if (ownerCurrent()) restorePendingPreview(owner);
      if (!current()) { if (ownerCurrent()) notice = 'The saved Preview request belongs to another section. Select that section to review it.'; return; }
      ++loadSequence; // Fence indexes started while the POST was awaiting its receipt.
      activePreviewSet = result.previewSet;
      selectedPreviewSetId = result.previewSet.id;
      previewSets = [result.previewSet, ...previewSets.filter((item) => item.id !== result.previewSet.id)];
      candidateSeeds = { A: randomSeed(), B: randomSeed(), C: randomSeed() };
      syncDecisionForm(result.previewSet.decision ?? null);
      notice = result.reused ? 'Reconnected to the exact saved Preview request.' : 'Preview A, B, and C are saved and queued.';
      schedulePolling();
    } catch (cause) {
      const rejectedBeforeAdmission = cause instanceof ControlApiError && sectionPreviewNotAdmitted(cause.code, freshSubmission);
      if (rejectedBeforeAdmission) clearPendingSectionPreview(localStorage, pending);
      if (ownerCurrent()) restorePendingPreview(owner);
      if (!current()) return;
      errorMessage = rejectedBeforeAdmission ? `Preview rejected before admission: ${errorText(cause)}` : `The Preview request did not return a verified receipt: ${errorText(cause)}`;
      try {
        const result = await listPreviewSets(owner);
        if (!current()) return;
        const recovered = findRecoveredSectionPreview(result.previewSets, pending);
        previewSets = [...result.previewSets].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        if (recovered) {
          clearPendingSectionPreview(localStorage, pending);
          restorePendingPreview(owner);
          await selectPreviewSet(recovered.id);
          if (!current()) return;
          errorMessage = '';
          notice = 'Recovered the exact saved Preview request after its acknowledgement was lost. No duplicate request was submitted.';
        }
      } catch { /* Keep the exact persisted request for explicit recovery. */ }
    } finally { if (ownerCurrent()) { creating = false; loading = false; } }
  }

  function buildDecisionInput(): PreviewDecisionInput {
    return {
      closestCandidateId: selectedNone ? null : closestCandidateId,
      keepTraits,
      changeTraits,
      note: decisionNote.trim() ? decisionNote : null
    };
  }

  function syncDecisionForm(decision: PreviewDecisionInput | null) {
    selectedNone = !decision?.closestCandidateId;
    closestCandidateId = decision?.closestCandidateId ?? null;
    keepTraits = [...(decision?.keepTraits ?? [])];
    changeTraits = [...(decision?.changeTraits ?? [])];
    decisionNote = decision?.note ?? '';
    loadedDecisionSignature = JSON.stringify(buildDecisionInput());
  }

  function setClosestCandidate(id: string | null) {
    selectedNone = id === null;
    closestCandidateId = id;
  }

  function selectCoproducerCandidate(candidate: PreviewCandidateRead, slot: PreviewSlot) {
    onContextSelection({ kind: 'preview_candidate', id: candidate.id, label: `Preview ${slot} candidate`, ownerSongId: songId });
  }

  function handoffCandidateTake(candidate: PreviewCandidateRead, take: PreviewCandidateRead['takes'][number]) {
    if (!activePreviewSet || activePreviewSet.songId.toLowerCase() !== songId.toLowerCase()
      || candidate.status !== 'succeeded' || !activePreviewSet.candidates.some((item) => item.id === candidate.id)
      || take.generationId !== candidate.generationId || !candidate.takes.some((item) => item.id === take.id)) return;
    void onUseCandidateTake(take, activePreviewSet.id, candidate.id);
  }

  function selectCoproducerPreviewSet() {
    if (!activePreviewSet) return;
    onContextSelection({ kind: 'preview_set', id: activePreviewSet.id, label: `PreviewSet · ${activePreviewSet.id}`, ownerSongId: songId });
  }

  function setTraitChoice(trait: string, choice: 'keep' | 'change' | 'neither') {
    keepTraits = keepTraits.filter((item) => item !== trait);
    changeTraits = changeTraits.filter((item) => item !== trait);
    if (choice === 'keep') keepTraits = [...keepTraits, trait];
    if (choice === 'change') changeTraits = [...changeTraits, trait];
  }

  function traitChoice(trait: string): 'keep' | 'change' | 'neither' {
    if (keepTraits.includes(trait)) return 'keep';
    if (changeTraits.includes(trait)) return 'change';
    return 'neither';
  }

  async function persistDecision() {
    if (!activePreviewSet || savingDecision || candidatesRunning || (!selectedNone && !closestCandidateId)) return;
    const owner = songId, previewSetId = activePreviewSet.id, target = targetKey, sequence = ++decisionSequence;
    const current = () => sequence === decisionSequence && sameId(songId, owner) && targetKey === target && sameId(selectedPreviewSetId, previewSetId);
    const matches = (value: PreviewSetRead) => sameId(value.id, previewSetId) && sameId(value.songId, owner) && samePreviewDecision(value.decision, submitted);
    savingDecision = true; errorMessage = ''; notice = '';
    const submitted = structuredClone(buildDecisionInput());
    try {
      const result = await savePreviewDecision(previewSetId, submitted);
      if (!current()) return;
      if (!matches(result.previewSet)) throw new Error('The saved decision receipt does not match this exact Preview and choice.');
      activePreviewSet = result.previewSet;
      previewSets = previewSets.map((item) => item.id === result.previewSet.id ? result.previewSet : item);
      syncDecisionForm(result.previewSet.decision);
      notice = 'Closest choice, Keep / Change traits, and note saved with this durable PreviewSet.';
    } catch (cause) {
      if (!current()) return;
      errorMessage = `Decision save failed: ${errorText(cause)}`;
      try {
        const latest = await getPreviewSet(previewSetId);
        if (!current()) return;
        if (matches(latest.previewSet)) {
          activePreviewSet = latest.previewSet;
          syncDecisionForm(latest.previewSet.decision);
          errorMessage = '';
          notice = 'Reconnected to this exact saved PreviewDecision.';
        }
      } catch { /* Preserve the requested choice and first error; no automatic write. */ }
    } finally { if (sequence === decisionSequence) savingDecision = false; }
  }

  async function applyDirection() {
    if (!activePreviewSet || !plan || !activePreviewSet.decision || candidatesRunning || applyIsStale || previewTargetMismatch || applying) return;
    const owner = songId, previewSetId = activePreviewSet.id, target = targetKey, sequence = ++applySequence;
    const current = () => sequence === applySequence && sameId(songId, owner) && targetKey === target && sameId(selectedPreviewSetId, previewSetId);
    applying = true; errorMessage = ''; notice = '';
    try {
      const result = await applyPreviewSet(previewSetId, plan.currentRevision.id, useCandidateAbcAsDraft);
      if (!current()) return;
      if (!sameId(result.previewSet.id, previewSetId) || !sameId(result.previewSet.songId, owner)) throw new Error('The applied direction receipt belongs to another Preview.');
      activePreviewSet = result.previewSet;
      notice = `${result.alreadyApplied ? 'Direction was already applied' : 'Direction recorded'} in immutable Plan revision ${result.planRevision.revisionNumber} (${result.planRevision.id})${result.usedCandidateAbcAsSectionDraft ? '; selected candidate ABC was added as a draft, not approved' : ''}. The selected audition is evidence for direction, not a promise that a later full render will reproduce its waveform.`;
      await onPlanChanged();
      if (current()) await selectPreviewSet(previewSetId);
    } catch (cause) {
      if (!current()) return;
      errorMessage = `Apply did not return a Plan revision receipt: ${errorText(cause)}`;
      try {
        const latest = await getPreviewSet(previewSetId);
        if (!current()) return;
        if (sameId(latest.previewSet.id, previewSetId) && sameId(latest.previewSet.songId, owner) && latest.previewSet.appliedPlanRevisionId) {
          activePreviewSet = latest.previewSet;
          errorMessage = '';
          notice = `Reconnected to applied Plan revision ${latest.previewSet.appliedPlanRevisionId}. Reloaded the durable Plan; apply was not repeated.`;
          await onPlanChanged();
        }
      } catch { /* Keep the uncertain result visible for explicit refresh. */ }
    } finally { if (sequence === applySequence) applying = false; }
  }

  function startDownload(asset: ControlAssetReference, name: string) {
    const url = sourceUrl(asset);
    if (!url) return;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  }

  function settingsSummary(value: PreviewCandidateRead): string {
    try {
      return JSON.stringify({
        submittedSettings: value.submittedSettings,
        effectiveSettings: value.effectiveSettings,
        timing: value.timing,
        rendererReceipt: value.receipt
      }, null, 2);
    } catch { return 'Renderer details unavailable'; }
  }

  onMount(() => { if (songId) restorePendingPreview(songId); return watchPollingVisibility(schedulePolling, stopPolling); });
  onDestroy(() => { requestSequence += 1; decisionSequence += 1; applySequence += 1; loadSequence += 1; stopPolling(); });
</script>

<section class="preview-panel" aria-labelledby="preview-panel-title">
  <div class="preview-head">
    <div>
      <p class="preview-eyebrow">Durable section audition</p>
      <h3 id="preview-panel-title">Preview A / B / C</h3>
      <p class="preview-helper">A Preview is an audible direction for this Plan revision. It does not promise a later full render will reproduce the same waveform.</p>
    </div>
    <button class="quiet-action" onclick={() => void refreshActivePreview()} disabled={!songId || loading || planState !== 'ready'}>{loading ? 'Refreshing…' : 'Refresh'}</button>
  </div>

  {#if pendingPreviewError}<p class="preview-error" role="alert">{pendingPreviewError}</p>{/if}
  {#if pendingPreview}<p role="status">A Preview request is retained for this Song. Refresh checks its exact saved result; retry sends the same original request and key.</p><button onclick={() => void retryPendingPreview()} disabled={creating || loading}>Recover or retry saved Preview request</button>{/if}
  {#if !songId}
    <p class="preview-empty">Open a durable Song to create or recover its PreviewSets. The Demo Song remains a local fixture.</p>
  {:else if planState === 'loading'}
    <p class="preview-empty" role="status">Reading this Song’s durable Plan before enabling Preview.</p>
  {:else if planState !== 'ready' || !plan}
    <p class="preview-error" role="alert">A Preview requires a successfully read durable Song Plan. No Preview request was sent.</p>
  {:else if !section}
    <p class="preview-empty">Select a section occurrence in the Song sequence. Preview lineage will use its stable definition ID, occurrence ID, and exact Plan revision.</p>
  {:else}
    <section class="preview-source" aria-label="Selected durable section">
      <div class="preview-source-heading"><strong>{section.title}</strong><span>{section.kind || 'Section'} · occurrence {section.occurrence}</span></div>
      <p>{section.musicalNotes || 'No musical notes are recorded on this section.'}</p>
      <dl>
        <dt>Plan revision</dt><dd>{plan.currentRevision.revisionNumber} · {plan.currentRevision.id}</dd>
        <dt>Section definition</dt><dd>{section.definitionId}</dd>
        <dt>Section occurrence</dt><dd>{section.instanceId}</dd>
        <dt>Lyrics state</dt><dd>{section.lyricsState.replaceAll('_', ' ')}</dd>
        <dt>Preserve state</dt><dd>{section.preserveState.replaceAll('_', ' ')}</dd>
        <dt>Linked ABC</dt><dd>{section.abcAssetId ? `${section.abcState} · ${section.abcAssetId}` : 'No ABC asset linked'}</dd>
      </dl>
    </section>

    <section class="preview-setup" aria-labelledby="preview-setup-title">
      <div class="section-heading"><div><span class="preview-eyebrow">Before any renderer work</span><h4 id="preview-setup-title">Request context</h4></div></div>
      <p class="context-source">Prefilled values come from this selected Plan revision. Text entered here is submitted unchanged and saved in the immutable PreviewSet snapshot.</p>

      <label class="instrumental-toggle"><input type="checkbox" bind:checked={instrumentalOnly} disabled={!instrumentalAllowed} />Instrumental only</label>
      {#if !instrumentalAllowed}<small class="field-note">Instrumental only is available only when this exact Plan section is marked intentionally_instrumental and has no stored lyric text.</small>{/if}
      {#if instrumentalOnly}
        <div class="instrumental-marker"><strong>Instrumental only requested</strong><code>[Instrumental]</code><small>Marker submitted; output unverified. No vocal syllables are added. The accepted renderer has not been verified to interpret this marker as vocal-free audio.</small></div>
      {:else}
        <label>{section.lyricsText ? 'Plan lyrics · locked exactly' : 'Exact section lyrics'}
          <textarea bind:value={lyricsText} readonly={Boolean(section.lyricsText)} rows="5" maxlength="12000" placeholder="Paste the approved words exactly. This Preview path requires nonempty lyrics."></textarea>
        </label>
        {#if section.lyricsText}<small class="field-note">These known lyrics are locked from the selected Plan revision and sent unchanged across A, B, and C.</small>{/if}
        {#if !section.lyricsText}
          <small class="field-note">This Plan section has no stored lyric text. Add the exact source words here; unresolved lyrics are never invented.</small>
        {/if}
        {#if section.lyricsState === 'intentionally_instrumental'}
          <p class="preview-blocked" role="status">This section is marked intentionally instrumental. Select Instrumental only to submit the exact marker; renderer interpretation remains unverified.</p>
        {/if}
        {#if !lyricsPresent}
          <p class="preview-blocked" role="status">Preview unavailable until exact lyrics are supplied or Instrumental only is selected. No placeholder syllables will be added.</p>
        {/if}
      {/if}

      <label>Style direction
        <textarea bind:value={styleText} readonly={Boolean(section.style)} rows="3" maxlength="600" placeholder="Use the musical direction for this section; it stays fixed across A, B, and C."></textarea>
      </label>
      {#if section.style}<small class="field-note">Style is locked from this Plan revision. Edit the Plan and create a new revision to change it.</small>{:else}<small class="field-note">No style text is stored on this Plan section. Enter it from the song source before requesting.</small>{/if}

      <div class="preview-field-pair">
        <label>Tempo BPM<input type="number" min="30" max="300" step="1" bind:value={tempoText} readonly={section.tempoBpm != null} placeholder="Optional" /></label>
        <label>Felt pulse<input bind:value={feltPulse} readonly={section.feltPulse != null} maxlength="120" placeholder="Optional, e.g. heavy half-time" /></label>
      </div>
      {#if section.tempoBpm != null || section.feltPulse}<small class="field-note">Plan-bound tempo and felt pulse are locked from this revision. Edit the Plan and create a new revision to change them.</small>{:else}<small class="field-note">No tempo or felt pulse is stored on this Plan section; leave them blank or enter the source values.</small>{/if}

      <div class="lock-summary" aria-label="Preview constraints summary">
        <div><strong>Held constant in submitted inputs</strong><span>{lockedSummary.join(' · ')}</span><small>These fields remain the same across A, B, and C. Section directions and preserve locks are text instructions; YuE2 does not enforce them as hard musical constraints.</small></div>
        <div><strong>Allowed to vary</strong><span>{effectiveAllowedAxes.length ? effectiveAllowedAxes.join(' · ') : 'Choose at least one axis below'}</span></div>
      </div>
      <p class="field-note">YuE2 receives lyrics, style, and optional ABC text. Source audio bytes are unsupported on this request path; Preview and preservation directions do not hard-lock the generated audio.</p>

      <fieldset class="variation-options">
        <legend>Variation axes</legend>
        <div class="variation-grid">
          {#each traitOptions as trait}
          <label><input type="checkbox" checked={effectiveAllowedAxes.includes(trait)} disabled={/lyric/i.test(trait) || (hasLinkedAbc && ['melody', 'harmony'].includes(trait))} onchange={(event) => setAllowedAxes(event.currentTarget.checked ? [...allowedAxes, trait] : allowedAxes.filter((item) => item !== trait))} />{trait}</label>
          {/each}
          <label><input type="checkbox" checked={allowedAxes.includes('arrangement intensity')} onchange={(event) => { const axis = 'arrangement intensity'; setAllowedAxes(event.currentTarget.checked ? [...allowedAxes, axis] : allowedAxes.filter((item) => item !== axis)); }} />arrangement intensity</label>
        </div>
      </fieldset>

      <div class="candidate-mutations">
        <strong>Candidate treatments</strong>
        <small class="field-note">Each candidate gets a separate direction for every allowed axis. These are requested conditioning, not guarantees of the rendered audio.</small>
        {#each slots as slot}
          <fieldset class="candidate-treatment"><legend>Preview {slot}</legend>
            <label><span>Candidate summary</span><input bind:value={mutationSummaries[slot]} maxlength={previewCandidateDescriptionMaxLength} aria-label={`Preview ${slot} candidate summary`} /></label>
            {#each effectiveAllowedAxes as axis (axis)}
              <label><span>{axis}</span><textarea bind:value={mutations[slot][axis]} maxlength="240" rows="2" aria-label={`Preview ${slot} ${axis} treatment`}></textarea></label>
            {/each}
          </fieldset>
        {/each}
        {#if !candidateMutations}<p class="preview-blocked" role="alert">Each candidate needs a non-empty summary of at most {previewCandidateDescriptionMaxLength} characters and a non-empty treatment for every allowed axis. A, B, and C treatment maps must differ.</p>{/if}
      </div>

      <details class="preview-settings">
        <summary>Preview settings</summary>
        <div class="settings-grid">
          <label>COT mode<select bind:value={cot}>{#if !hasLinkedAbc}<option value="off">Off</option>{/if}<option value="melody">Melody</option><option value="full">Full</option></select></label>
          <label>Guidance<input type="number" min="0.1" max="10" step="0.1" bind:value={guidanceScale} /></label>
          <label>NAR steps<input type="number" min="1" max="100" step="1" bind:value={inferenceSteps} /></label>
          <label>Semantic min<input type="number" min="0" max="1024" step="1" bind:value={semanticMinTokens} /></label>
          <label>Semantic max<input type="number" min="1" max="1024" step="1" bind:value={semanticMaxTokens} /></label>
        </div>
        <p class="field-note">Preview accepts up to {previewSemanticMaxTokens} semantic tokens under Service Road policy. The current maximum is nominally {previewSemanticMaxTokens / 25} seconds at 25 frames/sec; it does not guarantee a duration or musical completion. Actual WAV duration appears with each candidate.</p>
        {#if hasLinkedAbc}<p class="field-note">The linked ABC asset is read from this exact Plan revision and shared by A, B, and C. COT must remain Melody or Full.</p>{/if}
      </details>

      <div class="target-note"><strong>Request budgets</strong><span>{capabilityLyricsLength} / {previewLyricsMaxCodeUnits} lyric code units · {styleText.length} / {previewStyleInputMaxCodeUnits} style code units before compiled instructions · {semanticMinTokens}–{semanticMaxTokens} semantic tokens · {nominalPreviewAllowanceSeconds.toFixed(2)} sec nominal output allowance</span><small>The compiled style is also checked against Service Road’s 1,000-unit application policy. The renderer’s exact tokenizer/context fit is unavailable before dispatch.</small></div>
      {#if requestBlockers.length}<p class="preview-blocked" role="status" aria-live="polite">Preview unavailable: {requestBlockers.join(' ')}</p>{/if}
      <button class="primary-action" onclick={() => void requestPreviews()} disabled={!canRequest}>
        {creating ? 'Submitting PreviewSet…' : 'Generate A / B / C'}
      </button>
      <small class="no-wake-note">Loading this panel reads saved PreviewSets only. Generation starts only after this button is pressed.</small>
    </section>

    {#if previewSets.length}
      <label class="preview-history">Saved PreviewSets
        <select value={selectedPreviewSetId} onchange={(event) => void selectPreviewSet(event.currentTarget.value, undefined, true)}>
          {#each previewSets as item (item.id)}
            <option value={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.status} · rev {item.sourcePlanRevisionId.slice(0, 8)}</option>
          {/each}
        </select>
      </label>
    {/if}

    {#if refreshError}<p class="preview-error" role="alert">{refreshError}</p>{/if}
    {#if errorMessage}<p class="preview-error" role="alert">{errorMessage}</p>{/if}
    {#if notice}<p class="preview-notice" role="status">{notice}</p>{/if}

    {#if activePreviewSet}
      <section class="preview-results" aria-label="Saved PreviewSet results">
        <div class="results-heading">
          <div><span class="preview-eyebrow">Saved alternatives</span><h4>{overallStatus(activePreviewSet)}</h4></div>
          <div class="candidate-actions"><span class="status-pill">{statusLabel(activePreviewSet.status)}</span><button class="quiet-action" onclick={selectCoproducerPreviewSet}>Use PreviewSet as Coproducer context</button></div>
        </div>
        <p class="server-sourced">These saved alternatives share the constraints below. Musical directions are guidance for the renderer.</p>
        <SupportDetails label="Support details · alternatives"><p>Preview set {activePreviewSet.id} · Plan revision {activePreviewSet.sourcePlanRevisionId}</p><p>Section definition {activePreviewSet.sectionDefinitionId} · occurrence {activePreviewSet.sectionInstanceId ?? 'not pinned'} · request SHA-256 {activePreviewSet.requestSha256}</p></SupportDetails>
        {#if previewTargetMismatch}<p class="preview-blocked" role="alert">This saved PreviewSet belongs to a different section occurrence. Its comparison and decision remain available, but Apply is disabled; select its source occurrence to apply it to the Plan.</p>{/if}
        <SupportDetails label="Support details · source section"><pre>{JSON.stringify(activePreviewSet.sectionSnapshot, null, 2)}</pre></SupportDetails>
        {#if activePreviewSet.context?.instrumentalOnly}<p class="preview-blocked" role="status">Instrumental only requested · marker submitted; output unverified. Listen before describing the result as vocal-free.</p>{/if}
        <div class="server-summary"><div><strong>Held constant in submitted inputs</strong><span>{listLocked(activePreviewSet).join(' · ') || 'No held-constant constraints recorded'}</span><small>Compiler validation keeps these inputs unchanged across candidates; section, tempo, and preservation directions are not hard musical locks for YuE2.</small></div><div><strong>Allowed to vary</strong><span>{listOpen(activePreviewSet).join(' · ') || 'No open axes recorded'}</span></div></div>

        <div class="candidate-results">
          {#each slots as slot (slot)}
            {@const candidate = candidateSlots.find((item) => item.slot === slot)}
            {#if candidate}
              {@const audio = audioAsset(candidate)}
              {@const score = scoreAsset(candidate)}
              {@const rendererCapabilities = capabilityReport(candidate)}
              {@const outcomeEvidence = candidate.outcomeEvidence as RendererOutcomeEvidence | null | undefined}
              <article class="candidate-card" class:failed={candidateStatus(candidate) === 'failed' || candidateStatus(candidate) === 'outcome_unknown'}>
                <div class="candidate-heading"><strong>{slot}</strong><span class="candidate-status">{statusLabel(candidateStatus(candidate))}</span></div>
                <p class="candidate-treatment">{candidate.mutation?.description || 'Candidate treatment not recorded'}</p>
                <div class="candidate-meta"><span>{durationLabel(candidate)}</span><span>{wallTimeLabel(candidate)}</span></div>
                {#if rendererCapabilities?.textBudget || rendererCapabilities?.outputBudget}
                  <div class="candidate-budget"><strong>Compiled renderer budget</strong><span>Lyrics {String(rendererCapabilities.textBudget?.lyrics?.utf16CodeUnits ?? 'unknown')} / 40,000 · style {String(rendererCapabilities.textBudget?.style?.utf16CodeUnits ?? 'unknown')} / 1,000 · ABC {rendererCapabilities.textBudget?.abc?.present ? `${String(rendererCapabilities.textBudget.abc.utf8Bytes)} bytes` : 'not explicit'}</span><small>{String(rendererCapabilities.outputBudget?.estimatedInputTokens ?? 'unknown')} estimated input + {String(rendererCapabilities.outputBudget?.estimatedAbcPlannerReserveTokens ?? 'unknown')} ABC planner + {String(rendererCapabilities.outputBudget?.semanticOutputReserveTokens ?? 'unknown')} semantic output tokens / {String(rendererCapabilities.outputBudget?.contextTokens ?? 'unknown')} source context tokens. Nominal max {rendererCapabilities.outputBudget?.nominalMaxAudioSeconds == null ? 'unknown' : `${Number(rendererCapabilities.outputBudget.nominalMaxAudioSeconds).toFixed(2)} sec`}; actual audio {durationLabel(candidate)}.</small>
                    {#if rendererCapabilities.requirements?.length}<small>Classes: {rendererCapabilities.requirements.map((item) => `${item.id}: ${item.classification}`).join(' · ')}</small>{/if}
                    <small>{String(rendererCapabilities.outputBudget?.contextFitNote ?? 'Exact runtime tokenization and prompt overhead are unavailable.')}</small>
                  </div>
                {/if}
                {#if outcomeEvidence}
                  <div class="candidate-budget"><strong>Returned result evidence</strong><span>Job execution succeeded: {outcomeEvidence.jobExecutionSucceeded == null ? 'unavailable' : String(outcomeEvidence.jobExecutionSucceeded)} · audio returned: {outcomeEvidence.audioReturned == null ? 'unavailable' : String(outcomeEvidence.audioReturned)} · WAV duration: {outcomeEvidence.audioDurationMs == null ? 'unavailable' : `${(outcomeEvidence.audioDurationMs / 1000).toFixed(2)} sec`}</span><small>Generated ABC truncation: {outcomeEvidence.generatedAbcTruncated == null ? 'unavailable' : String(outcomeEvidence.generatedAbcTruncated)} · semantic truncation: {outcomeEvidence.semanticTruncated == null ? 'unavailable' : String(outcomeEvidence.semanticTruncated)} · musical completion: {outcomeEvidence.musicalCompletion ?? 'unavailable'}</small><small>Job success and returned audio do not establish musical completion.</small></div>
                {/if}
                {#if audio && sourceUrl(audio)}
                  <audio controls preload="metadata" src={sourceUrl(audio)} aria-label={`Play Preview ${slot}`}></audio>
                {:else if isCandidateActive(candidate)}
                  <p class="candidate-wait" role="status">Audio will appear here when Preview {slot} is durably available.</p>
                {:else if candidateStatus(candidate) === 'outcome_unknown'}
                  <p class="candidate-error" role="alert">The renderer may have received this request, but no result was recovered. No retry was made to avoid duplicate inference. Check the renderer before deciding what to do next.</p>
                {:else if candidateStatus(candidate) === 'failed'}
                  <p class="candidate-error" role="alert">{candidate.failure?.message || 'This candidate failed; successful sibling candidates remain available.'}</p>
                {:else}
                  <p class="candidate-wait">No audio asset is recorded for this candidate.</p>
                {/if}
                {#if candidateStatus(candidate) === 'succeeded' && candidate.takes.some((take) => take.generationId === candidate.generationId)}
                  {@const savedTake = candidate.takes.find((take) => take.generationId === candidate.generationId)!}
                  <div class="candidate-actions">
                    <button class="quiet-action" onclick={() => handoffCandidateTake(candidate, savedTake)}>Use this Take in Arrange</button>
                    <small class="field-note">Opens this exact saved Take in Arrange after its same-Song audio is verified. This does not apply Preview direction or approve the music.</small>
                  </div>
                {/if}
                {#if score}
                  <div class="candidate-actions"><button class="quiet-action" onclick={() => startDownload(score, `preview-${slot}-${candidate.id}.abc`)}>Download ABC draft</button></div>
                {/if}
                <SupportDetails label="Support details · generated audio">
                  <dl><dt>Candidate ID</dt><dd>{candidate.id}</dd><dt>Generation ID</dt><dd>{candidate.generationId}</dd><dt>WAV asset</dt><dd>{audio?.id ?? 'Not recorded'}</dd><dt>ABC asset</dt><dd>{score?.id ?? 'Not recorded'}</dd><dt>Receipt asset</dt><dd>{receiptAsset(candidate)?.id ?? 'Not recorded'}</dd><dt>Submitted ABC SHA-256</dt><dd>{candidate.submittedAbcSha256 ?? 'Not recorded'}</dd><dt>Compiled request SHA-256</dt><dd>{candidate.compiledRequestHash}</dd></dl>
                  <pre>{JSON.stringify(candidate.compiledRequest, null, 2)}</pre>
                  <pre>{settingsSummary(candidate)}</pre>
                </SupportDetails>
                <div class="candidate-actions"><label class="closest-choice"><input type="radio" name={`closest-${activePreviewSet.id}`} checked={!selectedNone && closestCandidateId === candidate.id} disabled={candidateStatus(candidate) !== 'succeeded'} onchange={() => setClosestCandidate(candidate.id)} />Closest</label><button class="quiet-action" onclick={() => selectCoproducerCandidate(candidate, slot)}>Use as Coproducer context</button></div>
              </article>
            {:else}
              <article class="candidate-card candidate-pending"><div class="candidate-heading"><strong>{slot}</strong><span>Not recorded</span></div><p>Candidate record is unavailable.</p></article>
            {/if}
          {/each}
        </div>

        <section class="decision-card" aria-labelledby="preview-decision-title">
          <div class="section-heading"><div><span class="preview-eyebrow">Human decision</span><h4 id="preview-decision-title">What is closest?</h4></div></div>
          <label class="closest-choice none-choice"><input type="radio" name={`closest-${activePreviewSet.id}`} checked={selectedNone} onchange={() => setClosestCandidate(null)} />None</label>
          <div class="trait-decisions"><div class="trait-heading"><strong>Trait</strong><strong>Decision</strong></div>
            {#each traitOptions as trait (trait)}
              <label><span>{trait}</span><select value={traitChoice(trait)} onchange={(event) => setTraitChoice(trait, event.currentTarget.value as 'keep' | 'change' | 'neither')}><option value="neither">No direction</option><option value="keep">Keep</option><option value="change">Change</option></select></label>
            {/each}
          </div>
          <label>Note<textarea bind:value={decisionNote} rows="3" maxlength="1600" placeholder="Optional direction for the next arrangement pass"></textarea></label>
          <button class="quiet-action" onclick={() => void persistDecision()} disabled={savingDecision || candidatesRunning || !decisionDirty || (!selectedNone && !closestCandidateId)}>{savingDecision ? 'Saving decision…' : candidatesRunning ? 'Wait for A / B / C to finish' : activePreviewSet.decision ? 'Save decision changes' : 'Save decision'}</button>
          {#if activePreviewSet.decision}<small class="field-note">Decision saved on PreviewSet {activePreviewSet.id}.</small>{/if}
          {#if selectedDecisionCandidate && scoreAsset(selectedDecisionCandidate)}
            <label class="abc-draft-toggle"><input type="checkbox" bind:checked={useCandidateAbcAsDraft} disabled={!activePreviewSet.decision || applyIsStale} />Use closest candidate ABC as a section draft during Apply</label>
            <small class="field-note">The Plan revision will mark this linked ABC as draft. It will not be promoted to approved.</small>
          {/if}
          {#if applyIsStale}<p class="preview-blocked" role="alert">This PreviewSet was compiled from Plan revision {activePreviewSet.sourcePlanRevisionId}. The current Plan is {plan.currentRevision.id}; create a new Preview from the current revision before applying direction.</p>{/if}
          <button class="primary-action" onclick={() => void applyDirection()} disabled={applying || candidatesRunning || !activePreviewSet.decision || applyIsStale || previewTargetMismatch}>{applying ? 'Applying direction…' : 'Apply direction to Plan'}</button>
          <small class="field-note">Apply creates a new immutable Plan revision and records the PreviewDecision. It does not approve a score or lock the rendered audio.</small>
        </section>
      </section>
    {/if}
  {/if}
</section>

<style>
  .preview-panel { display: grid; gap: 12px; min-width: 0; }
  .preview-head,.results-heading,.section-heading { align-items: center; display: flex; gap: 9px; justify-content: space-between; }
  .preview-head { align-items: flex-start; }
  .preview-head h3 { color: var(--text-strong); font-size: 17px; margin: 0 0 5px; }
  .preview-eyebrow { color: var(--muted); display: block; font-size: 9px; font-weight: 800; letter-spacing: .09em; margin-bottom: 5px; text-transform: uppercase; }
  .preview-helper,.context-source,.field-note,.no-wake-note,.server-sourced { color: var(--muted); font-size: 9px; line-height: 1.5; margin: 0; }
  .preview-source,.preview-setup,.preview-results,.decision-card { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 10px; min-width: 0; padding: 11px; }
  .preview-source-heading { align-items: baseline; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
  .preview-source-heading strong,.results-heading h4,.section-heading h4 { color: var(--text-strong); font-size: 13px; margin: 0; }
  .preview-source-heading span,.candidate-meta,.candidate-status { color: var(--muted); font-size: 9px; }
  .preview-source p { color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 0; }
  .preview-source dl,.candidate-details dl { display: grid; gap: 5px 8px; grid-template-columns: max-content minmax(0,1fr); margin: 0; }
  .preview-source dt,.candidate-details dt { color: var(--muted); font-size: 8px; }
  .preview-source dd,.candidate-details dd { color: var(--text-subtle); font-size: 8px; margin: 0; overflow-wrap: anywhere; }
  .preview-setup label,.decision-card > label { color: var(--text-label); display: grid; font-size: 10px; font-weight: 700; gap: 5px; min-width: 0; }
  .preview-setup textarea,.preview-setup input,.preview-setup select,.decision-card textarea,.trait-decisions select,.preview-history select { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 8px; color: var(--text); font: inherit; font-size: 10px; min-width: 0; padding: 8px; width: 100%; }
  .preview-setup textarea,.decision-card textarea { resize: vertical; }
  .context-source { margin-top: -5px; }
  .field-note { display: block; }
  .instrumental-toggle { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; display: flex !important; flex-direction: row; gap: 7px !important; padding: 8px; }
  .instrumental-toggle input { accent-color: var(--active-border); width: auto; }
  .instrumental-marker { background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 5px; padding: 8px; }
  .instrumental-marker strong { color: var(--text-strong); font-size: 9px; }
  .instrumental-marker code { color: var(--text); font-size: 11px; }
  .instrumental-marker small { color: var(--muted); font-size: 8px; line-height: 1.45; }
  .preview-blocked,.preview-error { background: color-mix(in srgb, #db8d82 12%, var(--card-bg)); border: 1px solid color-mix(in srgb, #db8d82 38%, var(--line)); border-radius: 8px; color: #e5a39b; font-size: 9px; line-height: 1.45; margin: 0; padding: 8px; }
  .preview-notice { background: color-mix(in srgb, #91c8a6 10%, var(--card-bg)); border: 1px solid color-mix(in srgb, #91c8a6 35%, var(--line)); border-radius: 8px; color: #a9d7b8; font-size: 9px; line-height: 1.45; margin: 0; padding: 8px; overflow-wrap: anywhere; }
  .preview-empty { color: var(--muted); font-size: 10px; line-height: 1.5; margin: 0; }
  .preview-field-pair,.settings-grid { display: grid; gap: 8px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .lock-summary,.server-summary { display: grid; gap: 8px; grid-template-columns: 1fr; }
  .lock-summary > div,.server-summary > div { background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 4px; padding: 8px; }
  .lock-summary strong,.server-summary strong { color: var(--text-strong); font-size: 9px; }
  .lock-summary span,.server-summary span { color: var(--text-subtle); font-size: 9px; line-height: 1.4; }
  .lock-summary small,.server-summary small,.candidate-budget small { color: var(--muted); font-size: 8px; line-height: 1.45; }
  .variation-options { border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 7px; margin: 0; padding: 8px; }
  .variation-options legend { color: var(--text-label); font-size: 9px; font-weight: 800; padding: 0 4px; }
  .variation-grid { display: grid; gap: 6px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .variation-grid label { align-items: center; color: var(--text-subtle); display: flex; font-size: 8px; font-weight: 600; gap: 5px; }
  .variation-grid input,.closest-choice input { accent-color: var(--active-border); margin: 0; }
  .candidate-mutations { display: grid; gap: 7px; }
  .candidate-mutations > strong { color: var(--text-strong); font-size: 9px; }
  .candidate-mutations > .candidate-treatment { border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 7px; min-width: 0; padding: 8px; }
  .candidate-mutations > .candidate-treatment legend { color: var(--text-strong); font-size: 9px; font-weight: 800; padding: 0 4px; }
  .candidate-mutations > .candidate-treatment label { align-items: start; display: grid; gap: 5px; grid-template-columns: minmax(90px,.35fr) minmax(0,1fr); }
  .candidate-mutations > .candidate-treatment label span { color: var(--text-label); font-size: 9px; }
  .candidate-mutations label { align-items: center; display: grid; gap: 7px; grid-template-columns: 18px minmax(0,1fr); }
  .candidate-mutations label span { color: var(--text-strong); font-size: 10px; }
  .preview-settings { border-top: 1px solid var(--line); padding-top: 8px; }
  .preview-settings summary,.candidate-details summary { color: var(--text-label); cursor: pointer; font-size: 9px; font-weight: 750; }
  .preview-settings[open] { display: grid; gap: 8px; }
  .settings-grid label { font-size: 8px; }
  .target-note { background: color-mix(in srgb, var(--active-bg) 58%, var(--card-bg)); border: 1px solid var(--active-border); border-radius: 8px; display: grid; gap: 4px; padding: 8px; }
  .target-note strong { color: var(--text-strong); font-size: 9px; }
  .target-note span { color: var(--text-subtle); font-size: 9px; }
  .primary-action,.quiet-action { background: var(--button-bg); border: 1px solid var(--line); border-radius: 8px; color: var(--text-strong); cursor: pointer; font: inherit; font-size: 9px; font-weight: 750; min-height: 34px; padding: 7px 10px; }
  .primary-action { background: var(--active-bg); border-color: var(--active-border); }
  .primary-action:disabled,.quiet-action:disabled { cursor: not-allowed; opacity: .48; }
  .no-wake-note { text-align: center; }
  .preview-history { color: var(--text-label); display: grid; font-size: 9px; font-weight: 750; gap: 5px; }
  .results-heading h4 { font-size: 12px; }
  .status-pill { background: var(--control-bg); border: 1px solid var(--line); border-radius: 99px; color: var(--text-subtle); font-size: 8px; padding: 5px 7px; white-space: nowrap; }
  .candidate-results { display: grid; gap: 8px; }
  .candidate-card { background: var(--control-bg); border: 1px solid var(--line); border-radius: 10px; display: grid; gap: 7px; min-width: 0; padding: 9px; }
  .candidate-card.failed { border-color: color-mix(in srgb, #db8d82 48%, var(--line)); }
  .candidate-heading { align-items: center; display: flex; justify-content: space-between; }
  .candidate-heading strong { color: var(--text-strong); font-size: 15px; }
  .candidate-treatment { color: var(--text-subtle); font-size: 9px; line-height: 1.4; margin: 0; }
  .candidate-meta { display: flex; flex-wrap: wrap; gap: 8px; }
  .candidate-budget { background: var(--card-bg); border: 1px solid var(--line); border-radius: 7px; display: grid; gap: 4px; padding: 7px; }
  .candidate-budget strong { color: var(--text-strong); font-size: 8px; }
  .candidate-budget span { color: var(--text-subtle); font-size: 8px; line-height: 1.4; }
  .candidate-card audio { height: 34px; width: 100%; }
  .candidate-wait,.candidate-error { color: var(--muted); font-size: 9px; line-height: 1.45; margin: 0; }
  .candidate-error { color: #e5a39b; }
  .candidate-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .candidate-actions .quiet-action { flex: 1 1 auto; }
  .candidate-details { border-top: 1px solid var(--line); display: grid; gap: 7px; padding-top: 7px; }
  .candidate-details[open] { display: grid; }
  .candidate-details pre { background: var(--card-bg); border-radius: 7px; color: var(--text-subtle); font-size: 8px; margin: 0; max-height: 180px; overflow: auto; padding: 7px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .closest-choice { align-items: center; color: var(--text-label); display: flex; font-size: 9px; font-weight: 750; gap: 6px; }
  .abc-draft-toggle { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; color: var(--text-subtle); display: flex !important; flex-direction: row; font-size: 9px !important; gap: 7px !important; padding: 8px; }
  .abc-draft-toggle input { accent-color: var(--active-border); margin: 0; width: auto; }
  .candidate-pending { opacity: .7; }
  .candidate-pending p { color: var(--muted); font-size: 9px; margin: 0; }
  .decision-card { gap: 9px; }
  .trait-decisions { display: grid; gap: 5px; }
  .trait-heading,.trait-decisions label { align-items: center; display: grid; gap: 8px; grid-template-columns: minmax(0,1fr) 120px; }
  .trait-heading { border-bottom: 1px solid var(--line); padding-bottom: 5px; }
  .trait-heading strong { color: var(--muted); font-size: 8px; }
  .trait-decisions label span { color: var(--text-subtle); font-size: 9px; }
  .trait-decisions select { font-size: 8px; padding: 6px; }
  .none-choice { border-top: 1px solid var(--line); padding-top: 8px; }
  @media (max-width: 430px) { .preview-field-pair,.settings-grid,.variation-grid { grid-template-columns: 1fr; }.trait-heading,.trait-decisions label { grid-template-columns: minmax(0,1fr) 108px; } }
</style>
