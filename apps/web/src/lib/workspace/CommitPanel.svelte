<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { commitResultEvidence, observedCommitStatus } from './commit-result-evidence';
  import { isPollingVisible, watchPollingVisibility } from './poll-visibility';
  import {
    ControlApiError,
    createSongCommit,
    getTakeEvaluation,
    getSongCommit,
    getSongCommitResult,
    listSongCommits,
    preflightSongCommit,
    saveTakeEvaluation
  } from '$lib/control-api';
  import type {
    ControlTake,
    SongCommitInput,
    SongCommitPreflight,
    SongCommitPreflightInput,
    SongCommitRecord,
    SongCommitResultRead,
    SongCommitSettings,
    SongCommitStatusRead,
    SongPlanRead,
    TakeEvaluationInput,
    TakeEvaluationRating,
    TakeEvaluationRead
  } from '$lib/control-api';

  export let songId = '';
  export let simpleMode = false;
  export let songName = '';
  export let plan: SongPlanRead | null = null;
  export let takes: ControlTake[] = [];
  export let onRefreshTakes: () => Promise<void> = async () => {};
  export let onPlayTake: (takeId: string) => void = () => {};
  export let onTakeReady: (takeId: string) => void = () => {};
  export let onOriginalAudio: () => void = () => {};
  export let disabled = false;
  export let working = false;

  type PendingEnvelope = {
    version: 1;
    songId: string;
    planRevisionId: string;
    commitId: string;
    clientGenerationId: string;
    idempotencyKey: string;
    createdAt: string;
    settings: SongCommitSettings;
    phase: 'preflight' | 'commit_submitted';
    manifestSha256?: string;
    commitAttemptedAt?: string;
  };

  type ReadinessGroup = { key: string; title: string; items: SongCommitPreflight['readiness']['items'] };
  type RendererOutcomeEvidence = {
    jobExecutionSucceeded?: boolean | null;
    audioReturned?: boolean | null;
    audioOutputCount?: number | null;
    audioDurationMs?: number | null;
    generatedAbcTruncated?: boolean | null;
    semanticTruncated?: boolean | null;
    musicalCompletion?: string;
  };
  type RendererCapabilityReport = {
    requirements?: Array<{ id: string; classification: string; state: string; detail?: string }>;
    applicationLimits?: Record<string, unknown>;
    rendererEvidence?: Record<string, unknown>;
    textBudget?: {
      lyrics?: { utf16CodeUnits?: number; maxUtf16CodeUnits?: number };
      style?: { utf16CodeUnits?: number; maxUtf16CodeUnits?: number; limitKind?: string };
      abc?: { present?: boolean; utf8Bytes?: number };
      estimatedInputTokens?: number;
      tokenEstimate?: { caveat?: string };
    };
    outputBudget?: Record<string, unknown>;
  };

  const rendererContextTokens = 24576;
  const commitPanelSemanticMaxTokens = 32768;

  const reviewTraits = ['song structure', 'chorus', 'verse', 'groove', 'vocals', 'tone', 'transitions'];
  const reviewRatings: TakeEvaluationRating[] = ['keep', 'maybe', 'reject'];
  const readinessGroups = [
    { key: 'blocking', title: 'Blocking' },
    { key: 'open', title: 'Open choices' },
    { key: 'renderer', title: 'Renderer limitations' },
    { key: 'unknown', title: 'Unknown / not polled' },
    { key: 'other', title: 'Other readiness notes' }
  ];

  let settings: SongCommitSettings = {
    seed: 1234,
    cot: 'full',
    guidance_scale: 1,
    num_inference_steps: 8,
    semantic_min_tokens: 0,
    semantic_max_tokens: 2048,
    unresolvedAsInstrumental: false,
    useCompositionProjection: false,
    compositionProjectionPartIds: []
  };
  let commits: SongCommitRecord[] = [];
  let commitListBusy = false;
  let commitListError = '';
  let pending: PendingEnvelope | null = null;
  let preflight: SongCommitPreflight | null = null;
  let preflightInput: SongCommitPreflightInput | null = null;
  let preflightBusy = false;
  let commitBusy = false;
  let advancedRendererOpen = !simpleMode;
  let advancedPanelOpen = !simpleMode;
  let soundSettingsOpen = false;
  let needsSongDefaults = false;
  let errorMessage = '';
  let notice = '';
  let mounted = false;
  let loadedSongId = '';
  let loadSequence = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollingCommitId = '';
  let activeStatus: SongCommitStatusRead | null = null;
  let activeResult: SongCommitResultRead | null = null;
  let statusMessage = '';
  let selectedTakeId = '';
  let reviewRating: TakeEvaluationRating = 'maybe';
  let reviewWorked: string[] = [];
  let reviewNeedsWork: string[] = [];
  let reviewNote = '';
  let reviewBusy = false;
  let reviewNotice = '';
  let reviewError = '';
  let currentComposition: SongPlanRead['currentRevision']['document']['composition'] | null = null;
  $: currentComposition = plan?.currentRevision?.document?.composition ?? null;
  type ProjectionPartChoice = { id: string; name: string; role: string; eligible: boolean; reason: string | null; nativeLane?: 'Vocal' | 'Ins' | null };
  $: projectionPartChoices = listProjectionPartChoices(currentComposition);
  $: compositionTarget = compositionDurationTarget(currentComposition);
  $: if (simpleMode && mounted && needsSongDefaults && currentComposition && currentRevision && !pending) applySongDefaults();
  $: selectedProjectionPartIds = Array.isArray(settings.compositionProjectionPartIds) ? settings.compositionProjectionPartIds : [];
  $: fullScoreProjection=settings.compositionProjectionMode==='complete_score_experimental';
  $: harmonyChoices=currentComposition?.schemaVersion===3?currentComposition.harmony:[];
  $: selectedHarmonyIds=settings.compositionProjectionHarmony?.eventIds??[];
  let reviewForTakeId = '';
  let reviewLoading = false;
  let takeEvaluations: Record<string, TakeEvaluationRead | null> = {};

  $: currentRevision = plan?.currentRevision ?? null;
  $: pendingMatchesPlan = Boolean(pending && currentRevision && sameUuid(pending.planRevisionId, currentRevision.id));
  $: preflightMatchesPending = Boolean(preflight && pending && pendingMatchesPlan && settingsSignature(settings) === settingsSignature(pending.settings) && sameUuid(preflight.commitId, pending.commitId) && sameUuid(preflight.planRevisionId, pending.planRevisionId));
  $: readinessState = preflightMatchesPending ? 'reported by control-plane preflight' : 'not polled';
  $: working = preflightBusy || commitBusy;
  $: selectedGuideNames = projectionPartChoices.filter(part => selectedProjectionPartIds.includes(part.id)).map(part => part.name);
  $: omittedGuideNames = projectionPartChoices.filter(part => !selectedProjectionPartIds.includes(part.id)).map(part => part.name);
  $: preparationBlocks = preflightMatchesPending ? preflight?.readiness.items.filter(item => /blocking/i.test(item.classification)) ?? [] : [];
  $: recordingStatus = activeStatus ? recordingPhase(activeStatus.generation.status) : pending?.phase === 'commit_submitted' ? 'Checking saved request' : '';
  $: readinessByGroup = groupReadiness(preflight?.readiness.items ?? []);
  $: resultOutcomeEvidence = readResultOutcomeEvidence(activeResult);
  $: resultInputEvidence = commitResultEvidence(activeResult);
  $: capabilityReport = getRendererCapabilityReport(preflightMatchesPending ? preflight : null);
  $: capabilityRequirements = capabilityReport?.requirements ?? [];
  $: capabilityTextBudget = capabilityReport?.textBudget ?? null;
  $: capabilityBudget = capabilityReport?.outputBudget ?? null;
  $: submittedAbc = getSubmittedAbc(preflightMatchesPending ? preflight : null);
  $: planOpenChoices = collectOpenChoices(plan);
  $: preflightSettingsMatch = Boolean(pending && settingsSignature(settings) === settingsSignature(pending.settings));
  $: validSettings = Number.isSafeInteger(Number(settings.seed)) && Number(settings.seed) >= 0
    && Number.isFinite(Number(settings.guidance_scale)) && Number(settings.guidance_scale) >= 0
    && Number(settings.num_inference_steps) >= 1 && Number(settings.num_inference_steps) <= 128
    && Number.isInteger(Number(settings.num_inference_steps))
    && Number(settings.guidance_scale) <= 20
    && Number.isInteger(Number(settings.semantic_min_tokens))
    && Number.isInteger(Number(settings.semantic_max_tokens))
    && Number(settings.semantic_min_tokens) >= 0
    && Number(settings.semantic_max_tokens) <= commitPanelSemanticMaxTokens
    && Number(settings.semantic_max_tokens) >= Number(settings.semantic_min_tokens);
  $: readyToCommit = Boolean(
    preflightMatchesPending && preflight?.readiness.ready && pending && pendingMatchesPlan
      && preflightSettingsMatch && pending.phase === 'preflight' && pending.manifestSha256 && !preflightBusy && !commitBusy
      && settings.compositionProjectionMode !== 'complete_score_experimental' && !disabled
  );
  $: successfulTakes = takes.filter((take) => take.generation.status === 'succeeded');
  $: selectedTake = successfulTakes.find((take) => take.id === selectedTakeId) ?? null;
  $: canSaveReview = Boolean(selectedTake && !reviewBusy);

  onMount(() => { mounted = true; return watchPollingVisibility(() => { if (pollingCommitId) startPolling(pollingCommitId); }, () => { if (pollTimer) clearTimeout(pollTimer); pollTimer = null; }); });
  onDestroy(() => { loadSequence++; stopPolling(); });

  $: if (mounted && songId !== loadedSongId) {
    loadedSongId = songId;
    void initializeSong(songId);
  }

  $: if (selectedTakeId !== reviewForTakeId) {
    reviewForTakeId = selectedTakeId;
    const take = successfulTakes.find((item) => item.id === selectedTakeId) ?? null;
    resetReviewDraft(take);
    if (take) void loadReview(take.id);
  }

  function storageKey(id: string): string { return `serviceroad:song-commit:${id}:pending:v1`; }

  // SQL reads and newly created revisions can use different UUID letter case.
  // Compare identity without changing the saved envelope or manifest bytes.
  function sameUuid(left: string | null | undefined, right: string | null | undefined): boolean {
    return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
  }

  function safeError(cause: unknown): string {
    if (cause instanceof ControlApiError) {
      return `Control API request failed (${cause.status}${cause.code ? ` · ${cause.code}` : ''}).`;
    }
    return 'Control API request failed. The saved request envelope is available for recovery.';
  }

  function getRendererCapabilityReport(value: SongCommitPreflight | null): RendererCapabilityReport | null {
    if (!value?.manifest || typeof value.manifest !== 'object') return null;
    const report = (value.manifest as Record<string, unknown>).rendererCapabilities;
    return report && typeof report === 'object' ? report as RendererCapabilityReport : null;
  }

  function getSubmittedAbc(value: SongCommitPreflight | null): string | null {
    const payload = value?.rendererRequest;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const envelope = payload as { request?: unknown; options?: unknown };
    const request = envelope.request && typeof envelope.request === 'object' && !Array.isArray(envelope.request)
      ? envelope.request as { options?: unknown }
      : envelope;
    if (!request.options || typeof request.options !== 'object' || Array.isArray(request.options)) return null;
    const options = request.options as Record<string, unknown>;
    return typeof options.abc === 'string' ? options.abc : null;
  }

  function readResultOutcomeEvidence(value: SongCommitResultRead | null): RendererOutcomeEvidence | null {
    const generation = value?.result?.generation as unknown as Record<string, unknown> | undefined;
    const evidence = generation?.outcomeEvidence;
    return evidence && typeof evidence === 'object' ? evidence as RendererOutcomeEvidence : null;
  }

  function makeId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  }

  function isValidStoredSettings(value: unknown): value is SongCommitSettings {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Record<string, unknown>;
    const projectionPartIds = candidate.compositionProjectionPartIds;
    const harmony = candidate.compositionProjectionHarmony;
    if (harmony !== undefined) {
      if (!harmony || typeof harmony !== 'object' || Array.isArray(harmony)) return false;
      const selection = harmony as Record<string, unknown>;
      if (!['canonical','none'].includes(String(selection.mode)) || !Array.isArray(selection.eventIds)
          || Object.keys(selection).some(key=>!['mode','eventIds'].includes(key))
          || selection.eventIds.length > 100000
          || selection.eventIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(id))
          || new Set(selection.eventIds).size !== selection.eventIds.length
          || (selection.mode === 'none' && selection.eventIds.length > 0)
          || candidate.useCompositionProjection !== true
          || ![undefined,'selected_parts'].includes(candidate.compositionProjectionMode as string|undefined)
          || (selection.mode === 'canonical' && candidate.cot !== 'full')) return false;
    }
    return Number.isInteger(candidate.seed)
      && ['off', 'melody', 'full'].includes(String(candidate.cot))
      && typeof candidate.guidance_scale === 'number'
      && typeof candidate.num_inference_steps === 'number'
      && typeof candidate.semantic_min_tokens === 'number'
      && typeof candidate.semantic_max_tokens === 'number'
      && typeof candidate.unresolvedAsInstrumental === 'boolean'
      && (candidate.compositionProjectionMode === undefined || ['selected_parts','complete_score_experimental'].includes(String(candidate.compositionProjectionMode)))
      && (candidate.useCompositionProjection === undefined || typeof candidate.useCompositionProjection === 'boolean')
      && (projectionPartIds === undefined || (Array.isArray(projectionPartIds)
        && projectionPartIds.length <= (candidate.compositionProjectionMode==='complete_score_experimental'?64:2)
        && projectionPartIds.every((id) => typeof id === 'string' && id.trim().length > 0)
        && new Set(projectionPartIds).size === projectionPartIds.length));
  }

  function parseEnvelope(raw: string, expectedSongId: string): PendingEnvelope | null {
    try {
      const value = JSON.parse(raw) as Partial<PendingEnvelope>;
      if (value.version !== 1 || value.songId !== expectedSongId || !value.planRevisionId
          || !value.commitId || !value.clientGenerationId || !value.idempotencyKey
          || !value.createdAt || !isValidStoredSettings(value.settings)
          || !['preflight', 'commit_submitted'].includes(String(value.phase))) return null;
      return {
        ...(value as PendingEnvelope),
        settings: {
          ...value.settings,
          useCompositionProjection: value.settings?.useCompositionProjection ?? false,
          compositionProjectionPartIds: [...(value.settings?.compositionProjectionPartIds ?? [])],
          ...(value.settings.compositionProjectionHarmony?{compositionProjectionHarmony:{...value.settings.compositionProjectionHarmony,eventIds:[...value.settings.compositionProjectionHarmony.eventIds]}}:{})
        }
      };
    } catch {
      return null;
    }
  }

  function persistEnvelope(envelope: PendingEnvelope): boolean {
    try {
      localStorage.setItem(storageKey(envelope.songId), JSON.stringify(envelope));
      pending = envelope;
      return true;
    } catch {
      errorMessage = 'This browser could not save the pending commit envelope locally, so no request was sent.';
      return false;
    }
  }

  function clearEnvelope(id: string): void {
    try { localStorage.removeItem(storageKey(id)); } catch { /* Storage is optional after a confirmed cancel. */ }
  }

  async function initializeSong(id: string): Promise<void> {
    const sequence = ++loadSequence;
    stopPolling();
    preflightBusy = false;
    commitBusy = false;
    reviewBusy = false;
    // Harmony IDs belong to a saved Song/revision. Only that Song's recovered
    // envelope may restore them; never inherit a prior Song's local selection.
    const {compositionProjectionHarmony: _priorHarmony, ...priorSettings} = settings;
    settings = priorSettings;
    preflight = null;
    preflightInput = null;
    pending = null;
    activeStatus = null;
    activeResult = null;
    statusMessage = '';
    errorMessage = '';
    notice = '';
    selectedTakeId = '';
    reviewForTakeId = '';
    reviewLoading = false;
    takeEvaluations = {};
    commits = [];
    needsSongDefaults = false;
    commitListError = '';
    if (!id || typeof localStorage === 'undefined') return;

    try {
      const raw = localStorage.getItem(storageKey(id));
      const envelope = raw ? parseEnvelope(raw, id) : null;
      if (envelope) {
        pending = envelope;
        settings = { ...envelope.settings, compositionProjectionPartIds: [...(envelope.settings.compositionProjectionPartIds ?? [])], ...(envelope.settings.compositionProjectionHarmony?{compositionProjectionHarmony:{...envelope.settings.compositionProjectionHarmony,eventIds:[...envelope.settings.compositionProjectionHarmony.eventIds]}}:{}) };
        if (envelope.phase === 'commit_submitted') {
          statusMessage = 'Recovering the saved commit status from the control plane…';
          void recoverPending(true);
        } else {
          notice = 'A saved preflight envelope is ready to reuse. Run preflight again to refresh readiness for its Plan revision.';
        }
      } else if (raw) {
        settings = { ...settings, useCompositionProjection: false, compositionProjectionPartIds: [], compositionProjectionMode: 'selected_parts' };
        errorMessage = 'A saved envelope was unreadable or belonged to another song. It was left in browser storage for inspection.';
      } else {
        settings = { ...settings, useCompositionProjection: false, compositionProjectionPartIds: [], compositionProjectionMode: 'selected_parts' };
        needsSongDefaults = simpleMode;
      }
    } catch {
      errorMessage = 'Pending commit storage is unavailable in this browser.';
    }
    await refreshCommitList(id, sequence);
  }

  async function refreshCommitList(id = songId, sequence = loadSequence): Promise<void> {
    if (!id) return;
    commitListBusy = true;
    commitListError = '';
    try {
      const response = await listSongCommits(id);
      if (sequence === loadSequence && id === songId) commits = response.commits ?? [];
    } catch (cause) {
      if (sequence === loadSequence && id === songId) commitListError = safeError(cause);
    } finally {
      if (sequence === loadSequence && id === songId) commitListBusy = false;
    }
  }

  function createEnvelope(): PendingEnvelope | null {
    if (!songId || !currentRevision) return null;
    return {
      version: 1,
      songId,
      planRevisionId: currentRevision.id,
      commitId: makeId(),
      clientGenerationId: makeId(),
      idempotencyKey: makeId(),
      createdAt: new Date().toISOString(),
      settings: { ...settings, compositionProjectionPartIds: [...(settings.compositionProjectionPartIds ?? [])], ...(settings.compositionProjectionHarmony?{compositionProjectionHarmony:{...settings.compositionProjectionHarmony,eventIds:[...settings.compositionProjectionHarmony.eventIds]}}:{}) },
      phase: 'preflight'
    };
  }

  function preflightRequestFor(envelope: PendingEnvelope): SongCommitPreflightInput {
    return {
      planRevisionId: envelope.planRevisionId,
      commitId: envelope.commitId,
      clientGenerationId: envelope.clientGenerationId,
      idempotencyKey: envelope.idempotencyKey,
      createdAt: envelope.createdAt,
      settings: { ...envelope.settings, compositionProjectionPartIds: [...(envelope.settings.compositionProjectionPartIds ?? [])], ...(envelope.settings.compositionProjectionHarmony?{compositionProjectionHarmony:{...envelope.settings.compositionProjectionHarmony,eventIds:[...envelope.settings.compositionProjectionHarmony.eventIds]}}:{}) }
    };
  }

  function settingsSignature(value: SongCommitSettings): string {
    return JSON.stringify({
      seed: Number(value.seed),
      cot: value.cot,
      guidance_scale: Number(value.guidance_scale),
      num_inference_steps: Number(value.num_inference_steps),
      semantic_min_tokens: Number(value.semantic_min_tokens),
      semantic_max_tokens: Number(value.semantic_max_tokens),
      unresolvedAsInstrumental: Boolean(value.unresolvedAsInstrumental),
      useCompositionProjection: Boolean(value.useCompositionProjection),
      compositionProjectionMode: value.compositionProjectionMode ?? 'selected_parts',
      compositionProjectionPartIds: [...(value.compositionProjectionPartIds ?? [])],
      ...(value.compositionProjectionHarmony?{compositionProjectionHarmony:{mode:value.compositionProjectionHarmony.mode,eventIds:[...value.compositionProjectionHarmony.eventIds]}}:{})
    });
  }

  function compositionDurationTarget(composition: SongPlanRead['currentRevision']['document']['composition'] | null): { exactSeconds: string; seconds: number; frames: string } | null {
    if (!composition) return null;
    const duration = composition.durationSeconds;
    const numerator = composition.schemaVersion === 3 ? composition.durationSeconds.n : duration && 'numerator' in duration ? duration.numerator : null;
    const denominator = composition.schemaVersion === 3 ? composition.durationSeconds.d : duration && 'denominator' in duration ? duration.denominator : null;
    if (numerator == null || denominator == null || !/^\d+$/.test(String(numerator)) || !/^\d+$/.test(String(denominator))) return null;
    const n = BigInt(numerator);
    const d = BigInt(denominator);
    if (n <= 0n || d <= 0n) return null;
    return { exactSeconds: `${n}/${d}`, seconds: Number(n) / Number(d), frames: String((25n * n + d - 1n) / d) };
  }

  function listProjectionPartChoices(composition: SongPlanRead['currentRevision']['document']['composition'] | null): ProjectionPartChoice[] {
    if (!composition) return [];
    if (composition.schemaVersion === 3) {
      // Advisory eligibility only. The server validates the complete immutable
      // composition and exact rational projection again during preflight.
      return composition.parts.map((part) => {
        const events = composition.events.filter((event) => event.partId === part.id);
        let reason: string | null = null;
        if (part.kind === 'percussion') reason = 'Percussion is outside the current Service Road ABC projection policy.';
        else if (events.some((event) => event.kind !== 'note' && event.kind !== 'rest')) reason = 'Chord or percussion events are outside the current narrow projection. The complete part stays in the composition.';
        else if (!events.some((event) => event.kind === 'note')) reason = 'Needs at least one pitched note for this projection.';
        return { id: part.id, name: part.name, role: part.role, eligible: reason === null, reason, nativeLane: part.kind === 'vocal' ? 'Vocal' : part.kind === 'pitched' ? 'Ins' : null };
      });
    }
    if (composition.schemaVersion !== 2) return [];
    return composition.parts.map((part) => {
      const events = composition.score.events.filter((event) => event.partId === part.id);
      if (!events.length) return { id: part.id, name: part.name, role: part.role, eligible: false, reason: 'No score events are assigned to this part.' };

      const normalizedRole = part.role.toLowerCase();
      if (normalizedRole === 'drums' || normalizedRole === 'percussion' || normalizedRole === 'harmony') {
        return { id: part.id, name: part.name, role: part.role, eligible: false, reason: 'Only non-drum melodic parts can be projected.' };
      }

      const eventKinds = new Set(events.map((event) => event.kind));
      if ([...eventKinds].some((kind) => kind !== 'note' && kind !== 'rest')) {
        const reason = eventKinds.has('chord') ? 'Contains chord events.'
          : eventKinds.has('drum_hit') ? 'Contains percussion events.'
            : 'Contains events outside pitched notes and rests.';
        return { id: part.id, name: part.name, role: part.role, eligible: false, reason };
      }
      if (!events.some((event) => event.kind === 'note')) {
        return { id: part.id, name: part.name, role: part.role, eligible: false, reason: 'Needs at least one pitched note; a rest-only lane cannot be projected.' };
      }

      const ticksPerBar = composition.score.ticksPerBar;
      for (const event of events) {
        if (!Number.isInteger(event.bar) || event.bar < 1 || event.bar > composition.barCount
            || !Number.isInteger(event.start16th) || event.start16th < 0
            || !Number.isInteger(event.duration16ths) || event.duration16ths <= 0
            || event.start16th + event.duration16ths > ticksPerBar
            || (event.kind === 'note' && (!Number.isInteger(event.midi) || event.midi === null || event.midi < 24 || event.midi > 96))) {
          return { id: part.id, name: part.name, role: part.role, eligible: false, reason: 'Has note timing or pitch data that cannot be projected safely.' };
        }
      }

      const byBar = new Map<number, typeof events>();
      for (const event of events) byBar.set(event.bar, [...(byBar.get(event.bar) ?? []), event]);
      for (const barEvents of byBar.values()) {
        const ordered = [...barEvents].sort((left, right) => left.start16th - right.start16th || left.eventId.localeCompare(right.eventId));
        for (let index = 1; index < ordered.length; index += 1) {
          const prior = ordered[index - 1];
          if (ordered[index].start16th < prior.start16th + prior.duration16ths) {
            return { id: part.id, name: part.name, role: part.role, eligible: false, reason: 'Has overlapping events, so it is not monophonic.' };
          }
        }
      }
      return { id: part.id, name: part.name, role: part.role, eligible: true, reason: null };
    });
  }

  function setFullScoreProjection(enabled:boolean):void {
    if(currentComposition?.schemaVersion!==3||pending?.phase==='commit_submitted'||commitBusy||preflightBusy)return;
    const {compositionProjectionHarmony: _harmony, ...withoutHarmony}=settings;
    settings={...(enabled?withoutHarmony:settings),compositionProjectionMode:enabled?'complete_score_experimental':'selected_parts',
      compositionProjectionPartIds:enabled?currentComposition.parts.map(part=>part.id):[]};
  }
  function setProjectionEnabled(enabled:boolean):void {
    if(pending?.phase==='commit_submitted'||commitBusy||preflightBusy)return;
    const {compositionProjectionHarmony: _harmony, ...withoutHarmony}=settings;
    settings={...(enabled?settings:withoutHarmony),useCompositionProjection:enabled,...(!enabled?{compositionProjectionMode:'selected_parts' as const,compositionProjectionPartIds:[]}: {})};
  }

  function setHarmonyMode(mode:string):void {
    if(currentComposition?.schemaVersion!==3||!settings.useCompositionProjection||fullScoreProjection||pending?.phase==='commit_submitted'||commitBusy||preflightBusy)return;
    if(!['','canonical','none'].includes(mode))return;
    const {compositionProjectionHarmony: previous, ...withoutHarmony}=settings;
    settings=mode?{...withoutHarmony,compositionProjectionHarmony:{mode:mode as 'canonical'|'none',eventIds:mode==='canonical'&&previous?.mode==='canonical'?[...previous.eventIds]:[]}}:withoutHarmony;
  }

  function setHarmonySelected(eventId:string,selected:boolean):void {
    if(currentComposition?.schemaVersion!==3||!settings.useCompositionProjection||fullScoreProjection||settings.compositionProjectionHarmony?.mode!=='canonical'||pending?.phase==='commit_submitted'||commitBusy||preflightBusy)return;
    const current=[...settings.compositionProjectionHarmony.eventIds];
    if(selected&&!harmonyChoices.some(event=>event.id===eventId))return;
    settings={...settings,compositionProjectionHarmony:{mode:'canonical',eventIds:selected?[...new Set([...current,eventId])]:current.filter(id=>id!==eventId)}};
  }

  function selectAllHarmony():void {
    if(currentComposition?.schemaVersion!==3||!settings.useCompositionProjection||fullScoreProjection||settings.compositionProjectionHarmony?.mode!=='canonical'||pending?.phase==='commit_submitted'||commitBusy||preflightBusy)return;
    settings={...settings,compositionProjectionHarmony:{mode:'canonical',eventIds:harmonyChoices.map(event=>event.id)}};
  }

  function harmonyBeat(value:{n:number;d:number}):string{return value.d===1?String(value.n):`${value.n}/${value.d}`;}

  function setProjectionPartSelected(partId: string, selected: boolean): void {
    if(fullScoreProjection||disabled||preflightBusy||commitBusy||pending?.phase==='commit_submitted')return;
    const current = [...selectedProjectionPartIds];
    if (!selected) {
      settings = { ...settings, compositionProjectionPartIds: current.filter((id) => id !== partId) };
      return;
    }
    const choice = projectionPartChoices.find((part) => part.id === partId && part.eligible);
    if (!choice) return;
    if (choice.nativeLane && projectionPartChoices.some(part => current.includes(part.id) && part.nativeLane === choice.nativeLane)) return;
    if (selected) {
      if (current.includes(partId) || current.length >= 2) return;
      current.push(partId);
    }
    settings = { ...settings, compositionProjectionPartIds: current };
  }

  function applySongDefaults(): void {
    needsSongDefaults = false;
    // This action creates a whole-Song interpretation. Targeted part requests
    // stay in the conversation and must use their own supported action route.
    const choices = listProjectionPartChoices(currentComposition).filter(part => part.eligible);
    const selected = currentComposition?.schemaVersion === 3
      ? [choices.find(part => part.nativeLane === 'Vocal'), choices.find(part => part.nativeLane === 'Ins')].filter((part): part is ProjectionPartChoice => Boolean(part))
      : choices.slice(0, 1);
    const target = compositionDurationTarget(currentComposition);
    const frames = target ? Number(target.frames) : 0;
    settings = { ...settings, useCompositionProjection: selected.length > 0,
      compositionProjectionMode: 'selected_parts', compositionProjectionPartIds: selected.map(part => part.id),
      semantic_max_tokens: Number.isSafeInteger(frames) && frames > 0
        ? Math.min(commitPanelSemanticMaxTokens, Math.max(2048, frames)) : 2048 };
  }

  async function runPreflight(): Promise<void> {
    if (!songId || !currentRevision || preflightBusy || commitBusy || disabled || !validSettings) return;
    if(settings.compositionProjectionHarmony?.mode==='canonical'&&settings.cot!=='full'){
      errorMessage='Saved harmony requires Chain of thought set to Full. Your generation mode has not been changed.';
      return;
    }
    if (pending?.phase === 'commit_submitted') {
      errorMessage = 'This commit already has a durable submission attempt. Recover its status before starting another commit.';
      return;
    }
    let envelope = pending;
    if (!envelope || !sameUuid(envelope.songId, songId) || !sameUuid(envelope.planRevisionId, currentRevision.id)
        || settingsSignature(envelope.settings) !== settingsSignature(settings)) {
      envelope = createEnvelope();
    } else {
      envelope = {
        ...envelope,
        settings: { ...settings, compositionProjectionPartIds: [...(settings.compositionProjectionPartIds ?? [])], ...(settings.compositionProjectionHarmony?{compositionProjectionHarmony:{...settings.compositionProjectionHarmony,eventIds:[...settings.compositionProjectionHarmony.eventIds]}}:{}) },
        phase: 'preflight',
        manifestSha256: undefined,
        commitAttemptedAt: undefined
      };
    }
    if (!envelope || !persistEnvelope(envelope)) return;
    const sequence = loadSequence;

    preflightBusy = true;
    errorMessage = '';
    notice = '';
    preflight = null;
    preflightInput = preflightRequestFor(envelope);
    try {
      const response = await preflightSongCommit(songId, preflightInput);
      if (sequence !== loadSequence || pending?.commitId !== envelope.commitId || songId !== envelope.songId) return;
      preflight = response.preflight;
      pending = { ...envelope, manifestSha256: response.preflight.manifestSha256 };
      try { localStorage.setItem(storageKey(envelope.songId), JSON.stringify(pending)); } catch { /* The original envelope was saved before the request. */ }
      notice = envelope.settings.compositionProjectionMode === 'complete_score_experimental'
        ? 'Full-score export diagnostic prepared. Its non-native notation cannot be submitted for generation. Select native Vocal/Ins melodies and run preflight again to render.'
        : response.preflight.readiness.ready
        ? 'Preflight reports ready. Review the exact request and manifest before the separate commit action.'
        : 'Preflight reports one or more readiness items. Resolve them in Plan or review the returned classifications before committing.';
    } catch (cause) {
      if (sequence === loadSequence && songId === envelope.songId) errorMessage = safeError(cause);
    } finally {
      if (sequence === loadSequence && songId === envelope.songId) preflightBusy = false;
    }
  }

  function cancelPreflight(): void {
    if (!pending || pending.phase === 'commit_submitted' || commitBusy || preflightBusy) return;
    clearEnvelope(pending.songId);
    pending = null;
    preflight = null;
    preflightInput = null;
    errorMessage = '';
    notice = 'Preflight was canceled locally. No full-song commit was sent.';
  }

  async function submitCommit(envelope: PendingEnvelope): Promise<void> {
    if (commitBusy || disabled) return;
    if (envelope.settings.compositionProjectionMode === 'complete_score_experimental') {
      errorMessage = 'This request contains non-native full-score export notation and cannot be submitted for generation. Existing saved results can still be recovered; choose native melody conditioning for a new render.';
      return;
    }
    const manifestSha256 = envelope.manifestSha256;
    if (!manifestSha256) {
      errorMessage = 'The preflight manifest hash is missing; run preflight again before committing.';
      return;
    }
    const submitted: PendingEnvelope = {
      ...envelope,
      phase: 'commit_submitted',
      commitAttemptedAt: new Date().toISOString()
    };
    if (!persistEnvelope(submitted)) return;
    const sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === submitted.songId;

    commitBusy = true;
    errorMessage = '';
    statusMessage = 'Submitting the full-song commit with its saved idempotency key…';
    const body: SongCommitInput = { ...preflightRequestFor(submitted), manifestSha256 };
    try {
      const response = await createSongCommit(submitted.songId, body);
      if (!current()) return;
      activeStatus = response;
      statusMessage = response.reused
        ? 'The control plane returned the existing idempotent commit.'
        : 'The full-song commit is durable in the control plane.';
      await refreshCommitList(submitted.songId);
      if (!current()) return;
      if (isTerminal(response)) await handleTerminal(response);
      else startPolling(response.commit.commitId ?? response.commit.id);
    } catch (cause) {
      if (!current()) return;
      errorMessage = safeError(cause);
      statusMessage = 'The POST acknowledgment is uncertain. Check saved commit status before any explicit retry.';
    } finally {
      if (current()) commitBusy = false;
    }
  }

  async function commitFullSong(): Promise<void> {
    if (!pending || !readyToCommit) return;
    await submitCommit(pending);
  }

  async function recoverPending(watchIfActive = false): Promise<void> {
    if (!pending || pending.phase !== 'commit_submitted') return;
    const envelope = pending;
    const sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === envelope.songId;
    statusMessage = 'Checking the local control-plane commit record…';
    errorMessage = '';
    try {
      const status = await getSongCommit(envelope.commitId);
      if (!current() || pending?.commitId !== envelope.commitId) return;
      activeStatus = status;
      statusMessage = `Commit status recovered: ${generationPhase(status.generation.status)}.`;
      await refreshCommitList(envelope.songId);
      if (!current()) return;
      if (isTerminal(status)) await handleTerminal(status);
      else if (watchIfActive) startPolling(envelope.commitId);
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof ControlApiError && cause.status === 404) {
        activeStatus = null;
        statusMessage = 'No commit record is visible yet. You can explicitly retry with the same saved IDs, key, settings, and manifest hash.';
      } else {
        errorMessage = safeError(cause);
        statusMessage = 'Status recovery stopped. Use Recover status to make another control-plane status read.';
      }
    }
  }

  async function retrySameCommit(): Promise<void> {
    if (!pending || pending.phase !== 'commit_submitted' || !pending.manifestSha256 || commitBusy) return;
    const envelope = pending;
    await submitCommit(envelope);
  }

  function isTerminal(status: SongCommitStatusRead): boolean {
    return status.generation.status === 'succeeded' || status.generation.status === 'failed';
  }

  function startPolling(commitId: string): void {
    stopPolling();
    pollingCommitId = commitId;
    statusMessage = 'Watching saved control-plane status…';
    if (!isPollingVisible()) return;
    pollTimer = setTimeout(() => void pollCommitStatus(commitId), 2500);
  }

  function stopPolling(): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    pollingCommitId = '';
  }

  async function pollCommitStatus(commitId: string): Promise<void> {
    if (!commitId || pollingCommitId !== commitId || !isPollingVisible()) return;
    const ownerSongId = songId, sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === ownerSongId && pollingCommitId === commitId;
    try {
      const status = await getSongCommit(commitId);
      if (!current() || !sameUuid(songId, status.commit.songId)) return;
      activeStatus = status;
      if (isTerminal(status)) {
        stopPolling();
        statusMessage = `Generation reached terminal status: ${generationPhase(status.generation.status)}.`;
        await handleTerminal(status);
        if (sequence !== loadSequence || songId !== ownerSongId) return;
        await refreshCommitList();
        return;
      }
      statusMessage = `${generationPhase(status.generation.status)}${status.job ? ` · job ${status.job.status}` : ''}.`;
      if (isPollingVisible()) pollTimer = setTimeout(() => void pollCommitStatus(commitId), 2500);
    } catch (cause) {
      if (!current()) return;
      stopPolling();
      errorMessage = safeError(cause);
      statusMessage = 'Status polling stopped. Use Recover status for one manual control-plane read.';
    }
  }

  async function handleTerminal(status: SongCommitStatusRead): Promise<void> {
    const ownerSongId = songId, sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === ownerSongId;
    stopPolling();
    activeStatus = status;
    if (pending && sameUuid(pending.commitId, status.commit.commitId ?? status.commit.id)) {
      clearEnvelope(pending.songId);
      pending = null;
    }
    if (status.generation.status !== 'succeeded') {
      statusMessage = `Generation ended with status failed${status.generation.failureCode ? ` · ${status.generation.failureCode}` : ''}.`;
      return;
    }
    try {
      const result = await getSongCommitResult(status.commit.commitId ?? status.commit.id);
      if (!current()) return;
      activeResult = result;
      await onRefreshTakes();
      if (!current()) return;
      const readyTake = result.result?.takes?.[0];
      if (readyTake) onTakeReady(readyTake.id);
      statusMessage = 'Completed result recovered from the control plane; Takes were refreshed.';
    } catch (cause) {
      if (!current()) return;
      errorMessage = safeError(cause);
      statusMessage = 'Generation succeeded. Result or Take refresh is not available yet; use the commit list to recover it later.';
    }
  }

  async function inspectCommit(record: SongCommitRecord): Promise<void> {
    const id = record.commitId ?? record.id;
    const ownerSongId = songId, sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === ownerSongId;
    activeResult = null;
    errorMessage = '';
    statusMessage = 'Reading saved commit status from the control plane…';
    try {
      const status = await getSongCommit(id);
      if (!current()) return;
      activeStatus = status;
      if (isTerminal(status)) await handleTerminal(status);
      else {
        statusMessage = `${generationPhase(status.generation.status)}${status.job ? ` · job ${status.job.status}` : ''}.`;
        startPolling(id);
      }
    } catch (cause) {
      if (!current()) return;
      errorMessage = safeError(cause);
      statusMessage = 'Commit status could not be read.';
    }
  }

  async function loadCommitResult(record: SongCommitRecord): Promise<void> {
    const id = record.commitId ?? record.id;
    const ownerSongId = songId, sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === ownerSongId;
    errorMessage = '';
    try {
      const result = await getSongCommitResult(id);
      if (!current()) return;
      activeResult = result;
      const generation = activeResult.result?.generation;
      if (generation?.status === 'succeeded') await onRefreshTakes();
      if (!current()) return;
      statusMessage = 'Result was read from the control plane.';
    } catch (cause) {
      if (!current()) return;
      errorMessage = safeError(cause);
      statusMessage = 'Result is not available from the control plane yet.';
    }
  }

  function groupReadiness(items: SongCommitPreflight['readiness']['items']): ReadinessGroup[] {
    const buckets: Record<string, SongCommitPreflight['readiness']['items']> = {
      blocking: [], open: [], renderer: [], unknown: [], other: []
    };
    for (const item of items) {
      const value = `${item.classification} ${item.label}`.toLowerCase().replace(/[_-]+/g, ' ');
      const key = /block|error|required|missing/.test(value) ? 'blocking'
        : /open choice|unresolved|open|choice/.test(value) ? 'open'
          : /renderer|limit|unsupported|capability/.test(value) ? 'renderer'
            : /unknown|not polled|not checked|unverified|not probed/.test(value) ? 'unknown' : 'other';
      buckets[key].push(item);
    }
    return readinessGroups.map((group) => ({ ...group, items: buckets[group.key] }));
  }

  function collectOpenChoices(value: SongPlanRead | null): string[] {
    if (!value) return [];
    const document = value.currentRevision.document;
    const choices: string[] = [];
    for (const section of document.sectionDefinitions) {
      const tags: string[] = [];
      if (section.status === 'open' || section.status === 'unresolved') tags.push(`section ${section.status}`);
      if (section.lyricsState === 'open' || section.lyricsState === 'unresolved') tags.push(`lyrics ${section.lyricsState}`);
      if (section.preserveState === 'open') tags.push('preservation open');
      if (section.abc.state === 'draft') tags.push('ABC is a draft');
      if (tags.length) choices.push(`${section.name}: ${tags.join(', ')}`);
    }
    if (document.notes.trim()) choices.push('Plan has general notes; preflight will report how they are handled.');
    return choices;
  }

  function serialize(value: unknown): string {
    try { return JSON.stringify(value, null, 2); } catch { return 'Unable to format this payload.'; }
  }

  function toggleReviewTrait(list: 'worked' | 'needsWork', trait: string, checked: boolean): void {
    if (list === 'worked') {
      reviewWorked = checked ? [...new Set([...reviewWorked, trait])] : reviewWorked.filter((item) => item !== trait);
      if (checked) reviewNeedsWork = reviewNeedsWork.filter((item) => item !== trait);
    } else {
      reviewNeedsWork = checked ? [...new Set([...reviewNeedsWork, trait])] : reviewNeedsWork.filter((item) => item !== trait);
      if (checked) reviewWorked = reviewWorked.filter((item) => item !== trait);
    }
  }

  function resetReviewDraft(take: ControlTake | null): void {
    const evaluation = take ? takeEvaluations[take.id] ?? take.evaluation : null;
    reviewRating = evaluation?.rating ?? 'maybe';
    reviewWorked = evaluation?.worked ? [...evaluation.worked] : [];
    reviewNeedsWork = evaluation?.needsWork ? [...evaluation.needsWork] : [];
    reviewNote = evaluation?.note ?? '';
    reviewNotice = '';
    reviewError = '';
  }

  async function loadReview(takeId: string): Promise<void> {
    if (Object.prototype.hasOwnProperty.call(takeEvaluations, takeId)) return;
    const ownerSongId = songId, sequence = loadSequence;
    const current = () => sequence === loadSequence && songId === ownerSongId;
    reviewLoading = true;
    try {
      const response = await getTakeEvaluation(takeId);
      if (!current()) return;
      takeEvaluations = { ...takeEvaluations, [takeId]: response.evaluation };
      if (selectedTakeId === takeId) resetReviewDraft(successfulTakes.find((take) => take.id === takeId) ?? null);
    } catch (cause) {
      if (current() && selectedTakeId === takeId) reviewError = safeError(cause);
    } finally {
      if (current() && selectedTakeId === takeId) reviewLoading = false;
    }
  }

  async function saveReview(): Promise<void> {
    if (!selectedTake || !canSaveReview) return;
    const ownerSongId = songId, sequence = loadSequence, takeId = selectedTake.id;
    const current = () => sequence === loadSequence && songId === ownerSongId;
    reviewBusy = true;
    reviewError = '';
    reviewNotice = '';
    const input: TakeEvaluationInput = {
      rating: reviewRating,
      worked: [...reviewWorked],
      needsWork: [...reviewNeedsWork],
      note: reviewNote
    };
    try {
      const response = await saveTakeEvaluation(takeId, input);
      if (!current()) return;
      takeEvaluations = { ...takeEvaluations, [takeId]: response.evaluation };
      if (selectedTakeId === takeId) reviewNotice = 'Review saved to this Take.';
      await onRefreshTakes();
    } catch (cause) {
      if (current() && selectedTakeId === takeId) reviewError = safeError(cause);
    } finally {
      if (current()) reviewBusy = false;
    }
  }

  function rendererValue(value: string | null | undefined): string { return value || 'not reported'; }

  function recordingPhase(status: SongCommitStatusRead['generation']['status']): string {
    switch (status) {
      case 'queued': return 'Waiting to create your recording';
      case 'starting_renderer': return 'Starting the audio engine';
      case 'running': return 'Creating your recording';
      case 'succeeded': return 'Recording saved';
      case 'failed': return 'Recording could not finish';
    }
  }

  function generationPhase(status: SongCommitStatusRead['generation']['status']): string {
    switch (status) {
      case 'queued': return 'Commit queued';
      case 'starting_renderer': return 'Renderer waking';
      case 'running': return 'Rendering · WAV, score, and receipt save before completion';
      case 'succeeded': return 'Complete';
      case 'failed': return 'Failed';
    }
  }
</script>

<section class="commit-panel" class:human-audio={simpleMode} aria-label={simpleMode ? 'Create a recording' : 'Full-song commit and review'}>
  {#if simpleMode}
    <section class="recording-card" aria-label="New recording from this Song">
      <header><div><h3>Make a recording</h3><p>{songName || 'Your Song'} · saved version {currentRevision?.revisionNumber ?? '—'}</p></div></header>
      <p>Make a new full-song interpretation from the saved music. To create or change a particular part, describe that in the Song conversation above.</p>
      {#if !plan || !currentRevision}<p role="status">Save your musical direction before preparing a recording.</p>
      {:else}
        <div class="recording-summary">
          {#if settings.useCompositionProjection && selectedGuideNames.length}
            <p><strong>Melody guide:</strong> {selectedGuideNames.join(', ')}.</p>
            {#if omittedGuideNames.length}<p>{omittedGuideNames.join(', ')} remain in your written Song but are not sent as note guides. This recording may change the notes, timing and instruments; it is not a performance preserving every written part.</p>{/if}
          {:else if settings.useCompositionProjection}
            <p>No supported written melody is selected. Use the song direction, or choose a melody in the advanced recording tools.</p>
          {:else}<p>The song direction and lyrics guide this recording. Written note parts are not supplied as melody guides.</p>{/if}
          {#if compositionTarget}<p>Written length: about {Math.round(compositionTarget.seconds)} seconds. The recording can differ in length.</p>{/if}
          {#if settings.compositionProjectionHarmony?.mode==='canonical'}<p>{selectedHarmonyIds.length} saved chord symbols selected as additional guidance.</p>{:else}<p>Saved chord symbols are not included as note guidance.</p>{/if}
          <button class="quiet-action" onclick={()=>soundSettingsOpen=!soundSettingsOpen} aria-expanded={soundSettingsOpen}>{soundSettingsOpen ? 'Close sound settings' : 'Change sound settings'}</button>
        </div>
        {#if soundSettingsOpen}<fieldset class="musical-settings" disabled={disabled||preflightBusy||commitBusy||pending?.phase==='commit_submitted'}>
          <legend>Recording choices</legend>
          <label><input type="checkbox" checked={settings.useCompositionProjection} onchange={event=>{if(event.currentTarget.checked)applySongDefaults();else setProjectionEnabled(false);}} disabled={!currentComposition}/>Use a written melody as guidance</label>
          <p>{settings.useCompositionProjection ? `Guidance: ${selectedGuideNames.join(', ') || 'no eligible melody in this score'}. Other written parts remain saved and may be interpreted differently.` : 'Use the Song’s style and lyrics without supplying written notes.'}</p>
          <label>Variation seed<input type="number" min="0" step="1" bind:value={settings.seed}/></label>
          <label>Maximum recording length (seconds)<input type="number" min="1" max={commitPanelSemanticMaxTokens/25} step="1" value={settings.semantic_max_tokens/25} onchange={event=>{const seconds=Number(event.currentTarget.value);if(Number.isFinite(seconds)&&seconds>0)settings={...settings,semantic_max_tokens:Math.min(commitPanelSemanticMaxTokens,Math.ceil(seconds*25))};}}/></label>
          <p>This is an upper allowance, not an exact musical ending. Longer recordings can use more generation time.</p>
        </fieldset>{/if}
        {#if pending?.phase === 'commit_submitted'}
          <p class="recording-progress" role="status">{recordingStatus || 'Checking saved recording request'}…</p>
          <p>Your request is saved. You can stay with the Song while it finishes.</p>
          <button onclick={()=>void recoverPending(true)} disabled={commitBusy}>Check progress</button>
          {#if statusMessage.startsWith('No commit record is visible') && pending.manifestSha256}
            <p>The saved request was not found. Only the same request can be submitted again.</p>
            <button onclick={()=>void retrySameCommit()} disabled={commitBusy||disabled}>Retry saved request</button>
          {/if}
        {:else if activeStatus && !isTerminal(activeStatus)}
          <p class="recording-progress" role="status">{recordingStatus}…</p>
          <button onclick={()=>void inspectCommit(activeStatus!.commit)} disabled={commitBusy}>Check progress</button>
        {:else}
          {#if activeStatus?.generation.status==='failed'}<p role="alert">This recording could not finish. Your saved music and earlier recordings are still available.</p>{/if}
          {#if activeResult?.result?.takes.length}<p role="status">Your recording is saved. Listen in the player above, then describe what you want to change.</p>{/if}
          {#if disabled}<p role="status">Finish or save the current Song changes before creating audio.</p>{/if}
          {#if preflightMatchesPending && preflight}
            {#if preflight.readiness.ready}
              <p>Ready to create one new recording with these sound settings.</p>
              <button class="primary-action" onclick={()=>void commitFullSong()} disabled={!readyToCommit}>{commitBusy ? 'Starting recording…' : 'Create audio'}</button>
            {:else}
              <p>These choices need attention before audio can be created.</p>
              {#each preparationBlocks as item}<p role="status"><strong>{item.label}</strong> {item.detail}</p>{/each}
              <button onclick={()=>soundSettingsOpen=true}>Adjust sound settings</button>
            {/if}
            {#if preflight.compositionProjection?.dropped.length || preflight.compositionProjection?.unsupported.length}
              <details class="musical-limits"><summary>What this recording can preserve</summary>
                {#each preflight.compositionProjection?.dropped ?? [] as detail}<p>{detail}</p>{/each}
                {#each preflight.compositionProjection?.unsupported ?? [] as detail}<p>{detail}</p>{/each}
              </details>
            {/if}
          {/if}
          {#if !readyToCommit}<button class="primary-action" onclick={()=>void runPreflight()} disabled={!validSettings||preflightBusy||commitBusy||disabled}>{preflightBusy ? 'Preparing your recording…' : 'Prepare recording'}</button>{/if}
          {#if preflight && !preflightMatchesPending}<p>The Song or sound settings changed. Prepare again before creating audio.</p>{/if}
          {#if !validSettings}<p role="status">Check your recording choices before continuing.</p>{/if}
        {/if}
        {#if errorMessage}<p role="alert">The audio request could not be completed. Check saved progress before trying again.</p>{/if}
      {/if}
      <details class="recording-history"><summary>Saved recording requests</summary>
        <button onclick={()=>void refreshCommitList()} disabled={!songId||commitListBusy}>{commitListBusy ? 'Reading…' : 'Refresh recordings'}</button>
        {#each commits as item (item.commitId ?? item.id)}
          <div><span>Song version {item.revisionNumber} · {observedCommitStatus(item, activeStatus)}</span><button onclick={()=>void inspectCommit(item)}>Open recording</button></div>
        {/each}
        {#if !commits.length && !commitListBusy}<p>No recording requests are saved yet.</p>{/if}
        {#if commitListError}<p role="alert">Saved recording requests could not be read.</p>{/if}
      </details>
    </section>
  {/if}
  <details class="advanced-audio" class:expanded-workspace={!simpleMode} bind:open={advancedPanelOpen}>
    <summary hidden={!simpleMode}>Support: advanced recording tools &amp; diagnostics</summary>
    <fieldset class="audio-controls" disabled={disabled||preflightBusy||commitBusy}>
  <header class="panel-head">
    <div>
      <span class="eyebrow">Plan → Commit</span>
      <h3>Full-song render</h3>
      <p class="helper">{songName || 'Untitled song'} · Plan revision {currentRevision?.revisionNumber ?? '—'}</p>
    </div>
    <span class="state-pill">Readiness: {readinessState}</span>
  </header>

  <p class="boundary-note">Readiness begins unknown. Preflight reads the Plan and reports control-plane checks; this panel does not probe, wake, or poll the renderer. Commit is a separate, explicit action.</p>

  {#if !songId}
    <p class="empty-note">Open a saved Song before preparing a full-song commit.</p>
  {:else if !plan || !currentRevision}
    <p class="empty-note">Load a saved Plan revision before preparing a full-song commit.</p>
  {:else}
    <section class="plan-readiness card">
      <div class="section-head"><h4>Plan open choices</h4><span>{planOpenChoices.length} noted</span></div>
      {#if planOpenChoices.length}
        <ul>{#each planOpenChoices as choice}<li>{choice}</li>{/each}</ul>
      {:else}
        <p class="empty-note">No open section or lyrics states were found in the current Plan. Preflight remains the readiness source.</p>
      {/if}
      <p class="helper">Section names and state labels only; Plan lyrics are not copied into this summary.</p>
    </section>

    <section class="settings-card card">
      <div class="section-head"><h4>Renderer request settings</h4><span>Defaults from accepted T4 evidence</span></div>
      <details bind:open={advancedRendererOpen}><summary>Advanced renderer controls</summary>
      <div class="settings-grid">
        <label>Seed<input type="number" min="0" step="1" bind:value={settings.seed} /></label>
        <label>Chain of thought<select bind:value={settings.cot}><option value="off">Off</option><option value="melody">Melody</option><option value="full">Full</option></select></label>
        <label>Guidance scale<input type="number" min="0" max="20" step="0.1" bind:value={settings.guidance_scale} /></label>
        <label>NAR inference steps<input type="number" min="1" max="128" step="1" bind:value={settings.num_inference_steps} /></label>
        <label>Semantic minimum tokens<input type="number" min="0" max={commitPanelSemanticMaxTokens} step="1" bind:value={settings.semantic_min_tokens} /></label>
        <label>Semantic maximum tokens<input type="number" min="0" max={commitPanelSemanticMaxTokens} step="1" bind:value={settings.semantic_max_tokens} /></label>
      </div>
      </details>
      <label class="instrumental-opt-in"><input type="checkbox" bind:checked={settings.unresolvedAsInstrumental} />Treat unresolved sections as instrumental <span>Explicit opt-in; off by default.</span></label>
      {#if currentComposition}
        <label class="instrumental-opt-in"><input type="checkbox" checked={settings.useCompositionProjection} disabled={preflightBusy||commitBusy||pending?.phase==='commit_submitted'} onchange={event=>setProjectionEnabled(event.currentTarget.checked)} />Use this composition as YuE2 input <span>{#if fullScoreProjection}Every current part is selected for a full-score export diagnostic. This notation is not compatible with native YuE2 generation; preflight will block rendering.{:else if currentComposition.schemaVersion === 3}Choose a vocal melody and/or an instrumental melody for native Vocal/Ins conditioning across the full Song timeline. Tempo, instrumentation, and score adherence remain advisory; preflight reports conversion losses without changing the saved Song.{:else if currentComposition.schemaVersion === 2}Choose up to two eligible parts below under Service Road’s current projection policy. One lane is the conservative conditioning path; two lanes are experimental because the pinned model path does not validate multi-voice interpretation. Preflight validates the projection and leaves the saved Plan unchanged.{:else}Run preflight with this off first to inspect the projection report, then select it and rerun. The validated score is sent without changing the saved Plan.{/if}</span></label>
      {/if}
      {#if settings.useCompositionProjection && currentComposition?.schemaVersion===3}
        <label class="instrumental-opt-in"><input type="checkbox" checked={fullScoreProjection} disabled={preflightBusy||commitBusy||pending?.phase==='commit_submitted'} onchange={event=>setFullScoreProjection(event.currentTarget.checked)}/>Inspect complete-score export (not for generation)<span>Retain every part, chord, independent voice and percussion event in export notation. Its F-numbered lanes are not native YuE2 conditioning, so this selection blocks generation. A valid notation file does not prove that it follows those notes in generated audio. Use the native melody selection for generation; the complete Song stays editable.</span></label>
        {#if fullScoreProjection}<section aria-label="Complete score export selection"><h4>All parts included</h4>{#each currentComposition.parts as part}<p>{part.name} · {part.id}</p>{/each}<p>No source part can be deselected in this mode. Preflight shows every ABC lane, source-event coverage and percussion mapping, and blocks rendering of this non-native notation.</p></section>{/if}
      {/if}
      {#if settings.useCompositionProjection && !fullScoreProjection && (currentComposition?.schemaVersion === 2 || currentComposition?.schemaVersion === 3)}
        <fieldset class="projection-part-selection">
          <legend>{currentComposition.schemaVersion === 3 ? 'Choose native Vocal/Ins melodies' : 'Choose up to two parts for YuE2 ABC'}</legend>
          {#if currentComposition.schemaVersion === 3}<p>Select at most one vocal part (Vocal) and one pitched instrumental part (Ins). The selected melodies span the full Song timeline, including rests. Other parts, chords, and percussion remain in the editable Song and are disclosed as conversion losses. This native conditioning does not guarantee exact timing, instruments, notes, or separated stems in the generated audio.</p>{:else}<p>This Service Road projection currently qualifies at most two monophonic note/rest parts; that is not an intrinsic YuE2 limit or a restriction on the full composition. Omitted parts, chords, and percussion stay in the saved composition and are reported in preflight. The request path tokenizes ABC but does not validate how the model interprets separate voices; ABC conditioning does not guarantee exact notes, instruments, or stems in the generated audio.</p>{/if}
          {#if projectionPartChoices.length}
            <div class="projection-part-options">
              {#each projectionPartChoices as part (part.id)}
                {@const selected = selectedProjectionPartIds.includes(part.id)}
                <label class:unsupported={!part.eligible}>
                  <input type="checkbox" checked={selected} disabled={(!part.eligible && !selected) || (!selected && (selectedProjectionPartIds.length >= 2 || (!!part.nativeLane && projectionPartChoices.some(other => selectedProjectionPartIds.includes(other.id) && other.nativeLane === part.nativeLane))))} onchange={(event) => setProjectionPartSelected(part.id, event.currentTarget.checked)} />
                  <span><strong>{part.name}</strong> · {part.role}<small>Part ID: {part.id}{part.nativeLane ? ` · Native lane: ${part.nativeLane}` : ''}</small></span>
                  {#if part.reason}<small>{part.reason}</small>{/if}
                </label>
              {/each}
              {#each selectedProjectionPartIds.filter((id) => !projectionPartChoices.some((part) => part.id === id)) as stalePartId (stalePartId)}
                <div class="projection-part-stale"><span>Selected part {stalePartId} is no longer present in this Plan revision.</span><button type="button" onclick={() => setProjectionPartSelected(stalePartId, false)}>Remove</button></div>
              {/each}
            </div>
          {:else}
            <p>No parts are available in this event grid.</p>
          {/if}
          <small>{selectedProjectionPartIds.length} of 2 selected. Preflight validates this selection and reports anything that cannot be projected.</small>
        </fieldset>
      {/if}
      {#if settings.useCompositionProjection&&!fullScoreProjection&&currentComposition?.schemaVersion===3}
        <fieldset class="projection-part-selection" disabled={preflightBusy||commitBusy||pending?.phase==='commit_submitted'}>
          <legend>Harmony conditioning (optional)</legend>
          <label>Harmony symbols in this render<select aria-label="Harmony symbols in this render" value={settings.compositionProjectionHarmony?.mode??''} onchange={event=>setHarmonyMode(event.currentTarget.value)}>
            <option value="">Keep melody-only input unchanged</option>
            <option value="canonical">Include selected saved chord symbols</option>
            <option value="none">Omit native chord symbols deliberately</option>
          </select></label>
          {#if settings.compositionProjectionHarmony?.mode==='canonical'}
            <p>Choose saved chord symbols for native conditioning across the full Song. Preflight requires exact, continuous coverage and supported chord symbols. It will block gaps, overlaps, and unsupported symbols rather than extend or replace a chord.</p>
            {#if settings.cot!=='full'}<p role="status">Saved harmony requires Chain of thought set to Full in Advanced renderer controls. Your generation mode has not been changed.</p>{/if}
            <button type="button" onclick={selectAllHarmony} disabled={!harmonyChoices.length}>Select all saved harmony</button>
            {#if harmonyChoices.length}
              <div class="projection-part-options">{#each harmonyChoices as event(event.id)}
                <label><input type="checkbox" checked={selectedHarmonyIds.includes(event.id)} onchange={input=>setHarmonySelected(event.id,input.currentTarget.checked)}/>
                  <span><strong>{event.symbol}</strong> · {currentComposition.occurrences.find(occurrence=>occurrence.id===event.occurrenceId)?.name??event.occurrenceId}<small>Beat {harmonyBeat(event.startBeat)} · length {harmonyBeat(event.durationBeats)} beats · Event ID: {event.id}</small></span>
                </label>
              {/each}</div>
            {:else}<p>No canonical harmony events are saved in this Song. You can leave melody-only input unchanged or deliberately omit harmony.</p>{/if}
            {#each selectedHarmonyIds.filter(id=>!harmonyChoices.some(event=>event.id===id)) as staleId(staleId)}<div class="projection-part-stale"><span>Selected harmony event {staleId} is no longer in this Song revision.</span><button type="button" onclick={()=>setHarmonySelected(staleId,false)}>Remove harmony selection</button></div>{/each}
            <small>{selectedHarmonyIds.length} harmony events explicitly selected. Chord voicings, bass choices, and timing not supported by the model stay in the Song and are reported as losses.</small>
          {:else if settings.compositionProjectionHarmony?.mode==='none'}
            <p>Native chord symbols are deliberately omitted. The saved Song and its textual harmonic direction are unchanged.</p>
          {:else}<p>No new harmony choice is recorded. This keeps the existing melody-only request format and leaves saved harmony in the Song.</p>{/if}
        </fieldset>
      {/if}
      <div class="renderer-target"><strong>Configured renderer target</strong><span>yue2-q4 / CUDA</span><small>This is the target label from accepted evidence, not a live probe. The default remains 2,048 tokens (81.92 seconds nominally at 25 frames/sec). You may explicitly request up to the control-plane limit of 32,768. Increasing the allowance can increase GPU usage; it does not guarantee duration or musical completion. Preflight checks the composition duration and reports approximate context fit without shortening the score.</small></div>
      {#if compositionTarget}
        <div class="renderer-target"><strong>Complete composition duration</strong><span>{compositionTarget.exactSeconds} seconds exactly · approximately {compositionTarget.seconds.toFixed(2)} seconds</span><small>Requires at least {compositionTarget.frames} nominal frames at 25 frames/sec. Current maximum: {settings.semantic_max_tokens} tokens. Simple recording choices select an allowance for the saved Song length. A successful WAV still needs review for the complete arrangement and ending.</small></div>
      {/if}
      <button class="primary-action" onclick={() => void runPreflight()} disabled={!validSettings || preflightBusy || commitBusy || pending?.phase === 'commit_submitted'||(settings.compositionProjectionHarmony?.mode==='canonical'&&settings.cot!=='full')}>{preflightBusy ? 'Checking Plan readiness…' : 'Run preflight'}</button>
      {#if !validSettings}<small class="field-note">Use whole-number token and NAR values, guidance from 0 through 20, and a semantic range from 0 through {commitPanelSemanticMaxTokens}. This panel limit is Service Road UI policy, not a measured YuE2 maximum.</small>{/if}
      {#if pending?.phase === 'commit_submitted'}<small class="field-note">A commit attempt is already saved. Recover its status before preparing another full-song commit.</small>{/if}
    </section>

    {#if preflightMatchesPending && preflight}
      <section class="readiness-card card">
        <div class="section-head"><h4>Preflight readiness</h4><span class:ready={preflight.readiness.ready}>{preflight.readiness.ready ? 'Ready' : 'Needs attention'}</span></div>
        {#each readinessByGroup as group}
          {#if group.items.length}
            <div class="readiness-group"><h5>{group.title}</h5>{#each group.items as item}<article><strong>{item.label}</strong><span>{item.classification}</span><p>{item.detail}</p></article>{/each}</div>
          {/if}
        {/each}
        {#if !preflight.readiness.items.length}<p class="empty-note">No readiness items were returned. Readiness is {preflight.readiness.ready ? 'reported ready' : 'not ready'} by the control plane.</p>{/if}
        {#if preflight.compositionProjection}
          {@const projection = preflight.compositionProjection}
          <div class="renderer-report composition-projection-report">
            <strong>{projection.version==='rational-composition-full-score-export-v2'?'Full-score export diagnostic':'Composition → YuE2 score projection'}</strong>
            <span>{projection.status.replaceAll('_', ' ')} · {projection.selected ? 'selected' : 'not selected'} · {projection.includedInRendererRequest ? 'included in exact renderer request' : 'not included'}</span>
            <small>{projection.version !== 'composition-score-to-yue2-abc-v1' && projection.durationBeats ? `${projection.durationBeats.n}/${projection.durationBeats.d} quarter-note beats` : `${projection.barCount ?? 'unknown'} bars`} · {projection.tracks.length} score track(s).</small>
            <SupportDetails label="Support details · score input">
            <small>Plan revision: {projection.planRevisionId} · source revision: {projection.sourcePlanRevisionId ?? 'unknown'} · {projection.version !== 'composition-score-to-yue2-abc-v1' && projection.durationBeats ? `${projection.durationBeats.n}/${projection.durationBeats.d} quarter-note beats` : `${projection.barCount ?? 'unknown'} bars`} · {projection.tracks.length} score track(s){projection.version !== 'composition-score-to-yue2-abc-v1' ? ` · ${projection.selectedParts.length} selected for ABC` : ''}.</small>
            <small>Complete composition SHA-256: {projection.compositionSha256 ?? 'unavailable'}.</small>
            {#if projection.candidateAbcSha256}<small>Candidate ABC: SHA-256 {projection.candidateAbcSha256} · {projection.candidateAbcUtf8Bytes} UTF-8 bytes.</small>{/if}
            </SupportDetails>
            {#if projection.version !== 'composition-score-to-yue2-abc-v1'}
              {#each projection.tracks as track}
                <small>Part {track.trackId ?? track.partId}: {track.name} ({track.role}) · {track.eventCount} events ({Object.entries(track.eventKinds).map(([kind, count]) => `${kind}: ${count}`).join(', ') || 'no events'}) · {track.selected ? 'selected for ABC' : 'omitted from ABC'}.</small>
              {/each}
            {:else}
              {#each projection.tracks as track}
                <small>Voice {track.id}: {track.barCount} bars · {track.notes} notes · {track.rests} rests · {track.chords} chord events · {track.tiedEvents} ties{track.pitchRangeMidi ? ` · MIDI ${track.pitchRangeMidi.minimum}–${track.pitchRangeMidi.maximum}` : ''}.</small>
              {/each}
            {/if}
            {#if projection.version !== 'composition-score-to-yue2-abc-v1' && projection.selectedParts.length}<p><b>Selected conditioning parts</b>: {projection.selectedParts.map((part) => `${part.name} (${part.role}, ${part.eventCount} events)`).join('; ')}</p>{/if}
            {#if projection.preserved.length}<p><b>Preserved in ABC</b>: {projection.preserved.join(' ')}</p>{/if}
            {#if projection.textOnly.length}<p><b>Text-only guidance</b>: {projection.textOnly.join(' ')}</p>{/if}
            {#if projection.manifestOnly?.length}<p><b>Recorded in Song/Commit manifest only</b>: {projection.manifestOnly.join(' ')}</p>{/if}
            {#if projection.unsupported.length}<p><b>Unsupported or unverified by this projection</b>: {projection.unsupported.join(' ')}</p>{/if}
            {#if projection.dropped.length}<p><b>Omitted from ABC; retained in the composition</b>: {projection.dropped.join(' ')}</p>{/if}
            {#if projection.version==='rational-composition-to-native-yue2-abc-v2'||projection.version==='rational-composition-to-native-yue2-abc-v3'}
              <p><b>Native melody assignments</b>: {(projection.nativeAssignments??[]).map(assignment=>`${assignment.partId} → ${assignment.nativeVoice}`).join('; ') || 'No native assignment prepared'}.</p>
              <p>Compatibility is based on the inspected native notation contract. This preparation does not establish upstream helper execution, native serializer execution, or generated-audio adherence. Review the conversion losses before rendering.</p>
              <SupportDetails label="Support details · compatibility"><pre>{JSON.stringify({nativeCompatibility:projection.nativeCompatibility,timeline:projection.timeline},null,2)}</pre></SupportDetails>
              {#if projection.harmonySelection}
                <p><b>Native harmony selection</b>: {projection.harmonySelection.mode==='canonical'?`${projection.harmonySelection.eventIds.length} saved harmony events`:'deliberately omitted'}.</p>
                <SupportDetails label="Support details · harmony"><pre>{JSON.stringify({selection:projection.harmonySelection,lineage:projection.harmonyLineage??[]},null,2)}</pre></SupportDetails>
              {/if}
            {/if}
            {#if projection.version==='rational-composition-full-score-to-yue2-abc-experimental-v1'||projection.version==='rational-composition-full-score-export-v2'}
              <p><b>Full-score export coverage (not native conditioning)</b>: {projection.eventLineage?.filter(segment=>!segment.padding).length??0} notation segments · {projection.abcTracks?.length??0} ABC lanes. This export retains composition structure but is blocked as non-native generation input.</p>
              <details><summary>Complete ABC lane and source-voice mapping</summary>{#each projection.abcTracks??[] as track}<p>{track.trackId} · {track.partId} · {track.sourceEventIds.length} source events · voices {track.sourceVoiceIds.join(', ')}{track.percussion?' · General MIDI percussion channel 10':''}</p>{/each}</details>
              <details><summary>Exact percussion mappings</summary>{#each projection.percussionMappings??[] as mapping}<p>{mapping.eventId}: {mapping.name??'explicit pitch'} → GM {mapping.midi} · {mapping.source}</p>{/each}</details>
            {/if}
            {#if projection.reason}<small>{projection.reason}</small>{/if}
            <small>ABC input is a conditioning request; only a later renderer receipt can establish that a live runtime accepted it. It does not approve the score or the resulting music.</small>
            {#if projection.includedInRendererRequest && submittedAbc}
              <SupportDetails label="Support details · submitted notation"><pre>{submittedAbc}</pre></SupportDetails>
            {/if}
          </div>
        {/if}
        <SupportDetails label="Support details · renderer">
        <div class="renderer-report"><strong>Renderer report (preflight response)</strong><span>{rendererValue(preflight.renderer.model)} / {rendererValue(preflight.renderer.backend)}</span><small>Revision: {rendererValue(preflight.renderer.revision)} · image: {rendererValue(preflight.renderer.imageDigest)}</small><small>Reported metadata only. No renderer probe was issued.</small></div>
        {#if capabilityTextBudget}
          <div class="renderer-report"><strong>Text and ABC budgets</strong><span>Lyrics: {String(capabilityTextBudget.lyrics?.utf16CodeUnits ?? 'unknown')} / {String(capabilityTextBudget.lyrics?.maxUtf16CodeUnits ?? 'unknown')} UTF-16 code units · compiled style: {String(capabilityTextBudget.style?.utf16CodeUnits ?? 'unknown')} / {String(capabilityTextBudget.style?.maxUtf16CodeUnits ?? 'unknown')} ({String(capabilityTextBudget.style?.limitKind ?? 'limit source unknown')})</span><small>ABC: {capabilityTextBudget.abc?.present ? `${String(capabilityTextBudget.abc.utf8Bytes)} UTF-8 bytes · no general inline request byte cap` : 'No explicit ABC submitted'} · estimated text input {String(capabilityTextBudget.estimatedInputTokens ?? 'unknown')} tokens.</small><small>{String(capabilityTextBudget.tokenEstimate?.caveat ?? 'Exact renderer tokenization is unavailable at preflight.')}</small></div>
        {/if}
        {#if capabilityBudget}
          <div class="renderer-report"><strong>Context and output allowance</strong><span>{String(capabilityBudget.estimatedInputTokens ?? 'unknown')} estimated input tokens + {String(capabilityBudget.estimatedAbcPlannerReserveTokens ?? 'unknown')} fallback ABC planner reserve + {String(capabilityBudget.semanticOutputReserveTokens ?? 'unknown')} semantic output reserve / {String(capabilityBudget.contextTokens ?? rendererContextTokens)} source context tokens</span><small>Nominal semantic audio allowance: {capabilityBudget.nominalMaxAudioSeconds == null ? 'unavailable' : `${Number(capabilityBudget.nominalMaxAudioSeconds).toFixed(2)} sec at ${String(capabilityBudget.durationFramesPerSecond ?? 25)} frames/sec`}. The requested maximum does not ensure that duration or musical completion.</small>
            {#if capabilityBudget.targetDurationSeconds != null}<small>Composition: {Number(capabilityBudget.targetDurationSeconds).toFixed(2)} sec · required semantic frames {String(capabilityBudget.requiredSemanticTokensForTarget ?? 'unknown')} · current requested maximum {String(capabilityBudget.semanticMaxTokens ?? 'unknown')} · nominal allowance covers target: {capabilityBudget.nominalAllowanceCoversTarget == null ? 'unknown' : String(capabilityBudget.nominalAllowanceCoversTarget)}. Duration allowance is a budget check, not a completion result.</small>{/if}
            <small>{String(capabilityBudget.contextFitNote ?? 'Exact tokenizer and runtime prompt overhead are unavailable at preflight.')}</small>
          </div>
        {/if}
        {#if capabilityRequirements.length}
          <div class="readiness-group"><h5>Renderer capability classes</h5>{#each capabilityRequirements as requirement}<article><strong>{requirement.id}</strong><span>{requirement.classification} · {requirement.state}</span>{#if requirement.detail}<p>{requirement.detail}</p>{/if}</article>{/each}</div>
        {/if}
        </SupportDetails>
        {#if !pendingMatchesPlan}<p class="blocked-note">The Plan revision changed after this preflight. Run preflight against the current revision before commit.</p>{/if}
        <SupportDetails label="Support details · request">
          <div class="payload-disclosure">
          <h5>Exact preflight request and returned manifest</h5>
          <h5>Request body</h5><pre>{serialize(preflightInput)}</pre>
          <dl><dt>Manifest SHA-256</dt><dd>{preflight.manifestSha256}</dd><dt>Request hash</dt><dd>{preflight.requestHash}</dd><dt>Revision</dt><dd>{preflight.revisionNumber} · {preflight.planRevisionId}</dd></dl>
          <h5>Manifest</h5><pre>{serialize(preflight.manifest)}</pre>
          <h5>Renderer request</h5><pre>{serialize(preflight.rendererRequest)}</pre>
          </div>
        </SupportDetails>
        {#if !preflightSettingsMatch}<p class="blocked-note">Settings changed after preflight. The displayed response is retained for review, but it cannot be committed. Run preflight again to bind a fresh saved envelope to these settings.</p>{/if}
        {#if pending?.phase === 'preflight'}
          <div class="commit-actions">
            {#if readyToCommit}
              <button class="commit-action" onclick={() => void commitFullSong()} disabled={commitBusy}>{commitBusy ? 'Submitting…' : 'COMMIT FULL SONG'}</button>
            {:else if !preflight.readiness.ready}
              <button class="commit-action" disabled>Resolve readiness before commit</button>
            {/if}
            <button class="quiet-action" onclick={cancelPreflight} disabled={preflightBusy}>Cancel preflight</button>
          </div>
        {/if}
      </section>
    {:else}
      <section class="readiness-card card">
        <div class="section-head"><h4>Preflight readiness</h4><span>Unknown / not polled</span></div>
        <p class="empty-note">Readiness categories will appear after you run preflight. No renderer health or model probe is performed here.</p>
      </section>
    {/if}
  {/if}

  {#if errorMessage}<p class="error-note" role="alert">{errorMessage}</p>{/if}
  {#if notice}<p class="notice-note" role="status">{notice}</p>{/if}

  <section class="commit-history card">
    <div class="section-head"><h4>Durable commits</h4><button class="quiet-action" onclick={() => void refreshCommitList()} disabled={!songId || commitListBusy}>{commitListBusy ? 'Loading…' : 'Refresh list'}</button></div>
    {#if pending?.phase === 'commit_submitted'}
      <div class="recovery-box"><strong>Saved recovery envelope</strong><span>{pending.commitId} · {pending.commitAttemptedAt ? new Date(pending.commitAttemptedAt).toLocaleString() : 'attempt time unavailable'}</span><p>IDs and idempotency key remain local to this browser. Reload recovery performs status GET first; it never reposts automatically.</p>
        <div class="commit-actions"><button class="quiet-action" onclick={() => void recoverPending(false)} disabled={commitBusy}>Recover status</button>
          {#if statusMessage.startsWith('No commit record is visible') && pending.manifestSha256}<button class="quiet-action" onclick={() => void retrySameCommit()} disabled={commitBusy}>Explicitly retry same commit</button>{/if}
          {#if pollingCommitId === pending.commitId}<button class="quiet-action" onclick={() => stopPolling()}>Stop status watch</button>{/if}
        </div>
      </div>
    {/if}
    {#if commitListError}<p class="error-note">{commitListError}</p>{/if}
    {#if commits.length}
      <div class="commit-list">{#each commits as item (item.commitId ?? item.id)}
        <article class="commit-row">
          <div><strong>Revision {item.revisionNumber}</strong><span>{observedCommitStatus(item, activeStatus)} · {item.createdAt ? new Date(item.createdAt).toLocaleString() : 'time not reported'}</span><small>{item.commitId ?? item.id}</small></div>
          <div class="commit-actions"><button class="quiet-action" onclick={() => void inspectCommit(item)}>Check status</button><button class="quiet-action" onclick={() => void loadCommitResult(item)}>Load result</button></div>
        </article>
      {/each}</div>
    {:else if !commitListBusy}
      <p class="empty-note">No durable commits are listed for this Song.</p>
    {/if}
    {#if statusMessage}<p class="status-message" role="status">{statusMessage}</p>{/if}
    {#if activeStatus}
      <div class="status-detail"><strong>Commit {activeStatus.commit.commitId ?? activeStatus.commit.id}</strong><span>{generationPhase(activeStatus.generation.status)} · Job: {activeStatus.job?.status ?? 'not reported'}</span><small>Plan revision {activeStatus.commit.revisionNumber} · manifest {activeStatus.commit.manifestSha256}</small>{#if activeStatus.generation.failureCode}<small>Failure code: {activeStatus.generation.failureCode}</small>{/if}</div>
    {/if}
    {#if activeResult?.result}
      <div class="result-list"><h5>FULL SONG TAKE</h5><p class="result-provenance">Compiled from Plan v{activeResult.commit.revisionNumber ?? activeResult.commit.manifest?.planRevisionNumber ?? '—'} · Commit {activeResult.commit.id} · Preview directions {activeResult.commit.manifest?.previewDirections?.length ?? 'not reported'} · {resultInputEvidence.abcLabel} · receipt available with saved Take</p>{#each activeResult.result.takes as resultTake (resultTake.id)}<article><strong>{resultTake.name}</strong><span>{resultTake.audio.durationMs ? `${Math.round(resultTake.audio.durationMs / 1000)} s` : 'duration not reported'}</span><button class="quiet-action" onclick={() => onPlayTake(resultTake.id)}>Open in player</button></article>{/each}
        {#each resultInputEvidence.durations.filter(item => item.nearLimit) as duration}
          <p class="error-note">Output allowance reached: this Take is {duration.seconds?.toFixed(3)} seconds, within one semantic frame of the receipt's {duration.allowanceSeconds?.toFixed(2)}-second allowance. This is a measured-duration comparison, not a reported truncation flag. Verify the complete arrangement and ending before accepting the Take.</p>
        {/each}
        {#if resultOutcomeEvidence}<div class="renderer-report"><strong>Renderer result evidence</strong><span>Job execution succeeded: {resultOutcomeEvidence.jobExecutionSucceeded == null ? 'unavailable' : String(resultOutcomeEvidence.jobExecutionSucceeded)} · Audio returned: {resultOutcomeEvidence.audioReturned == null ? 'unavailable' : String(resultOutcomeEvidence.audioReturned)} · WAV duration: {resultOutcomeEvidence.audioDurationMs == null ? 'unavailable' : `${(resultOutcomeEvidence.audioDurationMs / 1000).toFixed(2)} sec`}</span><small>Generated ABC truncation: {resultOutcomeEvidence.generatedAbcTruncated == null ? 'unavailable' : String(resultOutcomeEvidence.generatedAbcTruncated)} · semantic truncation: {resultOutcomeEvidence.semanticTruncated == null ? 'unavailable' : String(resultOutcomeEvidence.semanticTruncated)} · musical completion: {resultOutcomeEvidence.musicalCompletion ?? 'unavailable'}</small><small>A successful job and returned WAV are separate evidence from truncation and musical completion.</small></div>{/if}
      </div>
    {/if}
  </section>

  <section class="review-card card">
    <div class="section-head"><h4>Completed Take review</h4><span>Keep / Maybe / Reject</span></div>
    {#if successfulTakes.length}
      <label class="take-select">Completed Take<select bind:value={selectedTakeId}><option value="">Choose a completed Take</option>{#each successfulTakes as take (take.id)}<option value={take.id}>{take.name} · {new Date(take.createdAt).toLocaleString()}</option>{/each}</select></label>
      {#if selectedTake}
        {#if reviewLoading}<p class="empty-note" role="status">Loading saved review…</p>{/if}
        <div class="review-form">
          <fieldset class="rating-options"><legend>Overall rating</legend>{#each reviewRatings as rating}<label><input type="radio" name={`take-rating-${selectedTake.id}`} value={rating} bind:group={reviewRating} />{rating}</label>{/each}</fieldset>
          <div class="trait-columns"><fieldset><legend>Worked</legend>{#each reviewTraits as trait}<label><input type="checkbox" checked={reviewWorked.includes(trait)} onchange={(event) => toggleReviewTrait('worked', trait, event.currentTarget.checked)} />{trait}</label>{/each}</fieldset><fieldset><legend>Needs work</legend>{#each reviewTraits as trait}<label><input type="checkbox" checked={reviewNeedsWork.includes(trait)} onchange={(event) => toggleReviewTrait('needsWork', trait, event.currentTarget.checked)} />{trait}</label>{/each}</fieldset></div>
          <label class="note-field">Review note<textarea rows="3" bind:value={reviewNote} placeholder="Short listening note"></textarea></label>
          <button class="primary-action" onclick={() => void saveReview()} disabled={reviewBusy}>{reviewBusy ? 'Saving…' : 'Save Take review'}</button>
          {#if reviewNotice}<p class="notice-note" role="status">{reviewNotice}</p>{/if}{#if reviewError}<p class="error-note" role="alert">{reviewError}</p>{/if}
        </div>
      {/if}
    {:else}
      <p class="empty-note">A Keep / Maybe / Reject review appears after the control plane lists a completed Take.</p>
    {/if}
  </section>
    </fieldset>
  </details>
</section>

<style>
  .musical-settings{display:grid;gap:10px;border:1px solid var(--line);border-radius:10px;padding:14px}.musical-settings label{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.musical-settings input{font:inherit;color:var(--text);background:var(--control-bg);border:1px solid var(--line);border-radius:6px;padding:8px;max-width:100%}
  .audio-controls { border:0; padding:0; margin:0; min-width:0; display:grid; gap:11px; }
  .recording-card { display:grid; gap:12px; padding:20px; background:var(--card-bg); border:1px solid var(--line); border-radius:14px; font-size:14px; line-height:1.5; }
  .recording-card header h3 { margin:0; font-size:20px; color:var(--text-strong); }
  .recording-card p { margin:0; color:var(--text-subtle); }
  .recording-card button { width:fit-content; min-height:42px; border:1px solid var(--line); border-radius:9px; padding:9px 14px; background:var(--button-bg); color:var(--text-strong); font:inherit; }
  .recording-card button.primary-action { background:var(--cyan); color:var(--canvas-bg,#111820); font-weight:700; }
  .recording-card button:disabled { opacity:.5; cursor:not-allowed; }
  .recording-summary { display:grid; gap:8px; padding:12px 0; }
  .recording-progress { font-weight:700; }
  .recording-history,.musical-limits,.advanced-audio { border-top:1px solid var(--line); padding-top:8px; }
  .recording-history summary,.musical-limits summary,.advanced-audio>summary { cursor:pointer; min-height:42px; align-content:center; font-size:13px; }
  .recording-history>div { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:8px; }
  .advanced-audio.expanded-workspace { border:0; padding:0; }
  .human-audio .advanced-audio { font-size:13px; }
  .commit-panel { display: grid; gap: 11px; min-width: 0; }
  .panel-head,.section-head { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
  .panel-head { align-items: flex-start; }
  .panel-head h3 { color: var(--text-strong); font-size: 17px; margin: 0 0 4px; }
  .eyebrow { color: var(--muted); display: block; font-size: 9px; font-weight: 800; letter-spacing: .1em; margin-bottom: 5px; text-transform: uppercase; }
  .helper,.field-note,.boundary-note,.empty-note,.status-message { color: var(--muted); font-size: 9px; line-height: 1.5; margin: 0; }
  .boundary-note { background: var(--card-bg); border-left: 2px solid var(--blue); padding: 8px 10px; }
  .state-pill,.section-head > span { background: var(--control-bg); border: 1px solid var(--line); border-radius: 99px; color: var(--text-subtle); font-size: 8px; padding: 5px 8px; }
  .card { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 9px; min-width: 0; padding: 11px; }
  .section-head h4 { color: var(--text-strong); font-size: 12px; margin: 0; }
  .section-head > span.ready { border-color: var(--active-border); color: var(--cyan); }
  .plan-readiness ul { color: var(--text-subtle); display: grid; font-size: 9px; gap: 5px; line-height: 1.45; margin: 0; padding-left: 18px; }
  .settings-grid { display: grid; gap: 8px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .settings-card label,.review-form > label { color: var(--text-label); display: grid; font-size: 9px; font-weight: 700; gap: 5px; min-width: 0; }
  .settings-card input,.settings-card select,.take-select select,.note-field textarea { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 8px; color: var(--text); font: inherit; font-size: 10px; min-width: 0; padding: 8px; width: 100%; }
  .instrumental-opt-in { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; display: flex !important; flex-wrap: wrap; gap: 6px !important; padding: 8px; }
  .instrumental-opt-in input,.trait-columns input,.rating-options input { accent-color: var(--active-border); margin: 0; width: auto; }
  .instrumental-opt-in span { color: var(--muted); font-size: 8px; font-weight: 500; }
  .projection-part-selection { border: 1px solid var(--line); border-radius: 9px; display: grid; gap: 7px; margin: 0; min-width: 0; padding: 9px; }
  .projection-part-selection legend { color: var(--text-label); font-size: 9px; font-weight: 800; padding: 0 4px; }
  .projection-part-selection > p,.projection-part-selection > small { color: var(--muted); font-size: 8px; line-height: 1.45; margin: 0; }
  .projection-part-options { display: grid; gap: 5px; }
  .projection-part-options label { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 7px; color: var(--text-subtle); display: grid !important; font-size: 8px !important; font-weight: 600 !important; gap: 5px 7px !important; grid-template-columns: auto minmax(0,1fr); padding: 7px; }
  .projection-part-options input { accent-color: var(--active-border); grid-row: span 2; margin: 0; width: auto; }
  .projection-part-options strong { color: var(--text-strong); }
  .projection-part-options small { color: var(--muted); font-size: 8px; font-weight: 500; grid-column: 2; line-height: 1.4; }
  .projection-part-options label.unsupported { opacity: .65; }
  .projection-part-stale { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 7px; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 8px; gap: 7px; justify-content: space-between; padding: 7px; }
  .projection-part-stale button { background: var(--button-bg); border: 1px solid var(--line); border-radius: 6px; color: var(--text-subtle); cursor: pointer; font: inherit; padding: 4px 6px; }
  .renderer-target,.renderer-report,.recovery-box,.status-detail { background: var(--control-bg); border: 1px solid var(--line); border-radius: 9px; display: grid; gap: 4px; padding: 9px; }
  .renderer-target strong,.renderer-report strong,.recovery-box strong,.status-detail strong { color: var(--text-strong); font-size: 9px; }
  .renderer-target span,.renderer-report span,.status-detail span { color: var(--text-subtle); font-size: 9px; }
  .renderer-target small,.renderer-report small,.status-detail small,.recovery-box p,.recovery-box span { color: var(--muted); font-size: 8px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
  .primary-action,.quiet-action,.commit-action { background: var(--button-bg); border: 1px solid var(--line); border-radius: 8px; color: var(--text-strong); cursor: pointer; font: inherit; font-size: 9px; font-weight: 750; min-height: 34px; padding: 7px 10px; }
  .primary-action { background: var(--active-bg); border-color: var(--active-border); }
  .commit-action { background: color-mix(in srgb, #d27653 18%, var(--card-bg)); border-color: color-mix(in srgb, #d27653 65%, var(--line)); color: var(--text-strong); }
  .primary-action:disabled,.quiet-action:disabled,.commit-action:disabled { cursor: not-allowed; opacity: .48; }
  .readiness-card > .section-head > span { color: var(--text-subtle); }
  .readiness-group { border-top: 1px solid var(--line); display: grid; gap: 6px; padding-top: 8px; }
  .readiness-group h5,.payload-disclosure h5,.result-list h5 { color: var(--text-label); font-size: 9px; margin: 0; }
  .readiness-group article { background: var(--control-bg); border-radius: 8px; display: grid; gap: 4px; padding: 8px; }
  .readiness-group article strong { color: var(--text-strong); font-size: 9px; }
  .readiness-group article > span { color: var(--muted); font-size: 8px; }
  .readiness-group article p { color: var(--text-subtle); font-size: 9px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
  .payload-disclosure { border-top: 1px solid var(--line); display: grid; gap: 7px; padding-top: 8px; }
  .payload-disclosure summary { color: var(--text-label); cursor: pointer; font-size: 9px; font-weight: 750; }
  .payload-disclosure pre { background: var(--control-bg); border-radius: 7px; color: var(--text-subtle); font-size: 8px; margin: 0; max-height: 260px; overflow: auto; padding: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .payload-disclosure dl { display: grid; gap: 5px 8px; grid-template-columns: max-content minmax(0,1fr); margin: 0; }
  .payload-disclosure dt { color: var(--muted); font-size: 8px; }
  .payload-disclosure dd { color: var(--text-subtle); font-size: 8px; margin: 0; overflow-wrap: anywhere; }
  .commit-actions { display: flex; flex-wrap: wrap; gap: 7px; }
  .result-provenance { color: var(--muted); font-size: 8px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
  .blocked-note,.error-note { background: color-mix(in srgb, #db8d82 12%, var(--card-bg)); border: 1px solid color-mix(in srgb, #db8d82 38%, var(--line)); border-radius: 8px; color: #e5a39b; font-size: 9px; line-height: 1.45; margin: 0; padding: 8px; overflow-wrap: anywhere; }
  .notice-note { background: color-mix(in srgb, #91c8a6 10%, var(--card-bg)); border: 1px solid color-mix(in srgb, #91c8a6 35%, var(--line)); border-radius: 8px; color: #a9d7b8; font-size: 9px; line-height: 1.45; margin: 0; padding: 8px; overflow-wrap: anywhere; }
  .commit-list,.result-list { display: grid; gap: 7px; }
  .commit-row,.result-list article { align-items: center; background: var(--control-bg); border: 1px solid var(--line); border-radius: 9px; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; padding: 8px; }
  .commit-row > div:first-child,.result-list article { min-width: 0; }
  .commit-row > div:first-child { display: grid; gap: 3px; }
  .commit-row strong,.result-list article strong { color: var(--text-strong); font-size: 9px; }
  .commit-row span,.commit-row small,.result-list article span { color: var(--muted); font-size: 8px; overflow-wrap: anywhere; }
  .commit-row small { max-width: 100%; }
  .result-list h5 { margin-top: 4px; }
  .status-message { overflow-wrap: anywhere; }
  .review-form { border-top: 1px solid var(--line); display: grid; gap: 9px; padding-top: 9px; }
  .rating-options,.trait-columns fieldset { border: 1px solid var(--line); border-radius: 8px; display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 8px; }
  .rating-options legend,.trait-columns legend { color: var(--text-label); font-size: 8px; font-weight: 800; padding: 0 4px; }
  .rating-options label,.trait-columns label { align-items: center; color: var(--text-subtle); display: flex; font-size: 8px; gap: 5px; }
  .rating-options label { text-transform: capitalize; }
  .trait-columns { display: grid; gap: 7px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .trait-columns fieldset { align-content: start; display: grid; gap: 6px; }
  .note-field textarea { resize: vertical; }
  @media (max-width: 520px) { .settings-grid,.trait-columns { grid-template-columns: 1fr; } .commit-row { align-items: flex-start; } }
</style>
