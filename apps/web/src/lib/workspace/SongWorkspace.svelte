<script lang="ts">
  import { exactKeptRecordingClip } from './kept-recording-source';
  import SupportDetails from './SupportDetails.svelte';
  import { savedSongAudio } from './audio-plan-presentation';
  import { selectedReinterpretationDraft } from './reinterpretation-drafts';
  import {alternativeEditContext,alternativeConversationRequest,appliedAlternativeSelection} from './alternative-conversation';
  import type {AlternativeEditTarget} from './alternative-conversation';
  import { beginContinuationReadback, clearContinuationReadback, captureContinuationReadbacks, reconcileContinuationReadback, expireContinuationObservation, continuationOutstanding, continuationNeedsRead } from './audio-plan-continuation-observation';
  import { blocksFreshSongAudioRequest, blocksSiblingSongAudioContinuation } from './song-fresh-request-policy';
  import { onMount, onDestroy } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import { dev } from '$app/environment';
  import type { Track } from '$lib/parity/types';
  import { addTakeAudioSource, appendSongPlanRevision, applyCoproducerProposal, ControlApiError, controlHealth, createCoproducerProposal, createSongPlan, dismissCoproducerProposal, getCoproducerHistory, getCoproducerProposalRequest, recoverCoproducerProposal, getSong, getSongPlan, getTakeEvaluation, listAllSongs, listProjects, listSongs, listTakes, saveTakeEvaluation, executeSongConversation, planSongConversation, listSongConversationActions, getSongConversationAction, keepSongConversationAction, resumeSongConversationAction, getInvalidProposalRevision, reviseInvalidProposal } from '$lib/control-api';
  import type { ArrangementClip, ArrangementDocument, ControlProject, ControlSong, ControlTake, ControlAssetReference, CoproducerCompositionSelection, CoproducerContext, CoproducerContextKind, CoproducerHistory, CoproducerProposalRequest, InvalidProposalRevision, InvalidProposalRevisionBinding, RecoverableCoproducerProposal, CoproducerOperation, CoproducerProposal, PreviewTrait, SongPlanCompositionV1, SongPlanDocument, SongPlanLyricsState, SongPlanRead, SongPlanRevisionInput, SongConversationAction, SongConversationResponse, SongConversationTerminalRequest, CreateCoproducerProposalInput, TakeEvaluationInput, TakeEvaluationRead, TakeEvaluationSectionInput, TakeEvaluationSourceSection, TakeEvaluationTraitName, TakeEvaluationTraitState } from '$lib/control-api';
  import DurableAudioWorkbench from './DurableAudioWorkbench.svelte';
  import { applySourceSelection, appliedSourceLabel, readAppliedSourceSelections, sourceSelectionsRequest, sourceSelectionIsCurrent } from './source-selection-state.js';
  import { getAudioWorkbenchCatalog } from '$lib/control-api';
  import type { AppliedSourceSelection } from '$lib/control-api';
  import CommitPanel from './CommitPanel.svelte';
  import SectionPreviewPanel from './SectionPreviewPanel.svelte';
  import ArrangementPanel from './ArrangementPanel.svelte';
  import CompositionSketch from './CompositionSketch.svelte';
  import ReviewedPlan from './ReviewedPlan.svelte';
  import { addMusicReference } from '$lib/phase-a-api';
  import { legacyComposition } from '$lib/composition-compat';
  import HumanSongSurface from './HumanSongSurface.svelte';
  import { readNavigationState, writeNavigationState } from './navigation-state';
  import { canKeepSuggestion, canDismissSuggestion } from './suggestion-policy';
  import { createProject, createSong } from '$lib/control-api';
  import { connectedSongPitchEditIsCovered, connectedSongRhythmEditIsCovered, conversationProposalIsCovered } from './conversation-proposal-policy';
  import { canExportCompositionMidi, compositionMidiFilename, verifyCompositionMidiResponse } from './plan-midi-export.js';
  import type { SongAudioPlanSelection } from '$lib/control-api';

  type State = 'approved' | 'unresolved' | 'open';
  type SelectionContext =
    | { kind: 'none' }
    | { kind: 'section-instance'; identityId: string; instanceId: string }
    | { kind: 'preview-candidate'; candidateId: string }
    | { kind: 'take'; takeId: string }
    | { kind: 'asset'; assetId: string };
  type SectionIdentity = { id: string; title: string; state: State };
  type SectionOccurrence = {
    id: string;
    identityId: string;
    musicState: State;
    lyricState: State;
    treatment: string;
  };
  type DisplayIdentity = {
    id: string;
    title: string;
    kind: string;
    state: State;
    lyricsState: SongPlanLyricsState;
    musicalNotes: string;
    preserveState: 'open' | 'soft_lock' | 'hard_lock';
    abcState: 'none' | 'draft' | 'approved' | 'reference';
    abcAssetId?: string;
    lyricsText?: string | null;
    style?: string | null;
    tempoBpm?: number | null;
    feltPulse?: string | null;
  };
  type DisplayOccurrence = {
    id: string;
    identityId: string;
    musicState: State;
    lyricState: SongPlanLyricsState;
    treatment: string;
    order: number;
    occurrence: number;
  };
  type ProposedChange = {
    identityId: string;
    intent: string;
    treatments: { instanceId: string; label: string }[];
  };
  type LinkedCoproducerContextKind = Extract<CoproducerContextKind, 'audio_asset' | 'audio_region' | 'inspiration' | 'preview_set' | 'preview_candidate' | 'flip_candidate'>;
  type CoproducerContextSelection = CoproducerContext & { label?: string; ownerSongId?: string };
  type CoproducerReadState = 'idle' | 'loading' | 'ready' | 'error';
  type DurableReadState = 'idle' | 'loading-projects' | 'loading-songs' | 'loading-song' | 'ready' | 'empty' | 'unavailable' | 'read-error';

  export let tracks: Track[] = [];
  export let activeTrack: Track | null = null;
  export let activeDurableTakeId: string | null = null;
  export let playbackError = '';
  export let onPlay: (track: Track) => void;
  export let onPlayDurable: (take: ControlTake) => void = () => {};
  export let onTakesLoaded: (takes: ControlTake[]) => void = () => {};
  export let onSelectDurableTake: (take: ControlTake) => void = () => {};
  export let reviewRoom = false;
  export let reviewProjectId: string | null = null;
  export let reviewSongId: string | null = null;
  export let reviewTakeId: string | null = null;
  export let humanWorkspace = false;
  export let creationMode: 'simple' | 'advanced' = 'advanced';
  export let scoreFocused = false;
  export let onSongCleared: () => void = () => {};
  let wasScoreFocused = false;
  $: if (scoreFocused !== wasScoreFocused) { wasScoreFocused = scoreFocused; if (scoreFocused) showLegacyTools = false; else humanCompositionSelectionExplicit = false; }
  let reviewedPlanDirty = false;
  let reviewedPlanWorking = false;
  let audioCreateWorking = false;
  let humanSongSurface: HumanSongSurface | undefined;
  let songAudioAction: SongConversationAction | null = null;
  let songAudioActions: SongConversationAction[] = [];
  let planAuditions: import('$lib/control-api').SongPlanAuditions | null = null;
  let finalizingPlanAudio = false;
  let planAudioFinalizationPending = false;
  $: canFinalizePlanAudio = !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !!openedSong && !!durablePlan && !!planAuditions && planAuditions.revisionId === durablePlan.currentRevision.id
    && (planAudioFinalizationPending || planAuditions.checkpoint?.status !== 'current')
    && !!durablePlan.currentRevision.document.arrangement?.clips.length && !songAudioBusy && !songAudioLoading && !songAudioInFlight
    && !coproducerAction && !planSaving && !reviewedPlanWorking && !audioCreateWorking && !songAudioLocalEdits;
  let songAudioLoading = false;
  let songAudioLoadedOwner = '';
  let canonicalAudioPlanReadKey = '';
  let requestMode: 'create' | 'plan' = 'create';
  let songAudioBusy = false;
  let songAudioError = '';
  let songAudioUncertain = false;
  let serverPendingSongAudioKeys: string[] = [];
  let durableProposalRequests: CoproducerProposalRequest[] = [];
  const reconciledProposalRequests = new Set<string>();
  $: durableProposalInFlight = durableProposalRequests.some(item => !item.terminal);

  let invalidProposalRevisions: InvalidProposalRevision[] = [];
  let pendingInvalidProposalRevision: InvalidProposalRevisionBinding | null = null;
  let revisingInvalidProposalId = '';
  let invalidProposalRevisionError = '';
  let invalidProposalRevisionErrorBinding: InvalidProposalRevisionBinding | null = null;
  $: invalidProposalRevisionUncertain = !!pendingInvalidProposalRevision;
  $: invalidProposalRevisionInFlight = !!invalidProposalRevisionError || invalidProposalRevisionUncertain
    || invalidProposalRevisions.some(item => ['running', 'outcome_unknown'].includes(item.status));
  $: revisableInvalidProposalIds = invalidProposalRevisions.filter(item => (item.status === 'available' && item.canRevise && (item.attemptNumber ?? 1) === 1 || canStartNextInvalidProposalAttempt(item))
    && sameAudioId(item.baseRevisionId, durablePlan?.currentRevision.id) && coproducerHistoryState === 'ready'
    && !invalidProposalRevisionError && !songAudioBusy && !songAudioLoading && !songAudioInFlight && !songAudioReadPending
    && !songAudioError && !songAudioLocalEdits && !planSaving && !reviewedPlanWorking && !audioCreateWorking
    && !coproducerAction && !outlineRecoveryUncertain && !outlineRecoveryRefreshing && planStatus === 'ready' && !planError)
    .map(item => item.failureMessageId);
  let songAudioOwner = '';
  let songAudioEpoch = 0;
  let loadedMaterialCheckpointKeys = new Set<string>();
  let loadedSongAudioOutputKeys = new Set<string>();
  let songAudioTimer: ReturnType<typeof setTimeout> | null = null;
  let songAudioReadFailures = 0, songAudioReadRetryStartedAt = 0;
  let songAudioReadRetryable = false, songAudioReadBlocked = false;
  type PendingSongAudio = { version: 1; songId: string; idempotencyKey: string; executionIntent?: 'score_only'; input: CreateCoproducerProposalInput };
  let pendingSongAudio: PendingSongAudio | null = null;
  $: songAudioInFlight = invalidProposalRevisionInFlight || songAudioUncertain || songAudioActions.some(item => continuationOutstanding(item) || ['prepared','queued','running','outcome_unknown'].includes(item.status));
  $: songAudioBlocksFreshRequest = invalidProposalRevisionInFlight || songAudioUncertain || !!pendingSongAudio || serverPendingSongAudioKeys.length > 0
    || songAudioActions.some(item => blocksFreshSongAudioRequest(item, openedSong?.id ?? ''));
  $: songAudioReadPending = !!openedSong && songAudioLoadedOwner.toLowerCase() !== openedSong.id.toLowerCase();
  $: canKeepSongAudio = songAudioAction?.status === 'succeeded' && !audioCreateDisabled && !songAudioBusy
    && (songAudioAction.keepBaseRevisionId ?? songAudioAction.baseRevisionId).toLowerCase() === durablePlan?.currentRevision.id.toLowerCase()
    && (songAudioAction.kind !== 'delegated_composition' || !!songAudioAction.output || !!songAudioAction.outputs?.length);
  $: songAudioLocalEdits = reviewedPlanDirty || humanArrangementDirty || legacyArrangementDirty || coproducerUnsavedPlanEdits;
  $: canRecoverSongAudio = !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !!pendingSongAudio && !songAudioLocalEdits && !planSaving && !reviewedPlanWorking && !audioCreateWorking && !coproducerAction;
  $: canResumeSongAudio = !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !!songAudioAction
    && (songAudioAction.kind === 'audio_plan'
      ? songAudioAction.canContinue === true && !continuationOutstanding(songAudioAction) && !songAudioError && !songAudioUncertain && !songAudioReadPending && planStatus === 'ready' && !planError && !invalidProposalRevisionInFlight
        && sameAudioId(songAudioAction.keepBaseRevisionId ?? songAudioAction.materialRevisionId ?? songAudioAction.baseRevisionId, durablePlan?.currentRevision.id)
        && !songAudioActions.some(item => !sameAudioId(item.id, songAudioAction?.id) && blocksSiblingSongAudioContinuation(item, openedSong?.id ?? ''))
      : songAudioAction.canContinue===true || songAudioAction.kind !== 'delegated_composition' && ['prepared','outcome_unknown'].includes(songAudioAction.status))
    && !songAudioBusy && !songAudioLoading && !coproducerAction && !planSaving && !songAudioLocalEdits && !reviewedPlanWorking && !audioCreateWorking;
  $: canKeepAudioPlan = songAudioAction?.kind === 'audio_plan' && !continuationOutstanding(songAudioAction) && !!openedSong && planStatus === 'ready' && !planError && !songAudioReadPending
    && !['queued', 'running', 'outcome_unknown'].includes(songAudioAction.status)
    && !['checkpoint_reconciliation', 'musical_checkpoint_reconciliation', 'musical_source_reconciliation'].includes(songAudioAction.stage ?? '')
    && (!['planning', 'generating_step', 'saving_step'].includes(songAudioAction.stage ?? '') || ['blocked', 'failed', 'cancelled'].includes(songAudioAction.status))
    && sameAudioId(songAudioAction.keepBaseRevisionId ?? songAudioAction.materialRevisionId ?? songAudioAction.baseRevisionId, durablePlan?.currentRevision.id)
    && !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !songAudioBusy && !songAudioLoading && !songAudioError && !songAudioUncertain
    && !invalidProposalRevisionInFlight && !coproducerAction && !planSaving && !songAudioLocalEdits && !reviewedPlanWorking && !audioCreateWorking
    && !songAudioActions.some(item => item.id !== songAudioAction?.id && (continuationOutstanding(item) || ['prepared', 'queued', 'running', 'outcome_unknown'].includes(item.status)));
  $: if (mounted && humanWorkspace && (openedSong?.id ?? '') !== songAudioOwner) {
    resetSongAudio(openedSong?.id ?? '');
    if (songAudioOwner) void refreshSongAudio(songAudioOwner);
  }
  $: if (mounted && humanWorkspace && openedSong && durablePlan?.songId === openedSong.id
    && durablePlan.currentRevision.document.audioPlan && !songAudioBusy && !songAudioLoading
    && !songAudioActions.some(item => sameAudioId(item.id, durablePlan?.currentRevision.document.audioPlan?.planId))) {
    const key = `${openedSong.id}:${durablePlan.currentRevision.document.audioPlan.planId}`;
    if (canonicalAudioPlanReadKey !== key) { canonicalAudioPlanReadKey = key; void refreshSongAudio(openedSong.id); }
  }
  onDestroy(() => { songAudioEpoch++; if (songAudioTimer) clearTimeout(songAudioTimer); });
  let reviewedPlanProposalId: string | null = null;
  function canLeaveSong(): boolean {
    if (coproducerAction || outlineRecoveryRefreshing || planSaving || reviewedPlanWorking || audioCreateWorking) {
      window.alert('Wait for the current Song action to finish before changing Songs.');
      return false;
    }
    return !(reviewedPlanDirty || humanArrangementDirty || legacyArrangementDirty || coproducerUnsavedPlanEdits || coproducerMessage.trim() || conversationLyrics.trim() || conversationStyle.trim() || conversationReferences.trim())
      || window.confirm('Discard unsaved Song edits? Saved revisions and recordings will stay unchanged.');
  }
  export function beginNewSong(): boolean { return startConversationalSong(); }
  export function openSavedSong(songId: string): boolean {
    if (!canLeaveSong()) return false;
    lastOpenReference = songId;
    void resumeSong(songId, true);
    return true;
  }
  beforeNavigate(navigation => {
    if (!humanWorkspace) return;
    if (navigation.willUnload) {
      if (outlineRecoveryRefreshing || reviewedPlanDirty || humanArrangementDirty || legacyArrangementDirty || reviewedPlanWorking || audioCreateWorking || coproducerAction || planSaving || coproducerUnsavedPlanEdits || coproducerMessage.trim() || conversationLyrics.trim() || conversationStyle.trim() || conversationReferences.trim()) navigation.cancel();
    } else if (!canLeaveSong()) navigation.cancel();
  });
  export let songToOpen: string | null = null;
  export let onSongOpened: (song: ControlSong) => void = () => {};
  export let onStaleSongReference: (songId: string) => void = () => {};

  let mounted = false;
  let lastOpenReference: string | null = null;
  let explicitOpenRequested = false;
  let resumeRequest = 0;
  let readDelayed = false;
  let delayTimer: ReturnType<typeof setTimeout> | undefined;
  let songIndex: ControlSong[] = [];
  let indexState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let indexError = '';
  let takesReadState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let takesReadError = '';
  let showLegacyTools = false;
  let selectedProposalId: string | null = null;
  let comparisonPreferences = { source: 'original' as 'original' | 'suggestion', includeTransition: false };
  let restoreSectionId: string | null = null;

  $: if (mounted && humanWorkspace && !explicitOpenRequested && songToOpen && songToOpen !== lastOpenReference) {
    lastOpenReference = songToOpen;
    void resumeSong(songToOpen);
  }

  const identities: Record<string, SectionIdentity> = {
    intro: { id: 'intro', title: 'Intro', state: 'open' },
    verse1: { id: 'verse1', title: 'Verse 1', state: 'approved' },
    chorusA: { id: 'chorusA', title: 'Chorus A', state: 'approved' },
    verse2: { id: 'verse2', title: 'Verse 2', state: 'open' },
    heavyChapter: { id: 'heavyChapter', title: 'Heavy Chapter', state: 'open' },
    bridge: { id: 'bridge', title: 'Bridge', state: 'open' },
    outro: { id: 'outro', title: 'Outro', state: 'open' }
  };

  let occurrences: SectionOccurrence[] = [
    { id: 'intro-1', identityId: 'intro', musicState: 'open', lyricState: 'open', treatment: 'room to find the entrance' },
    { id: 'verse1-1', identityId: 'verse1', musicState: 'approved', lyricState: 'unresolved', treatment: 'approved music bed' },
    { id: 'chorusA-1', identityId: 'chorusA', musicState: 'approved', lyricState: 'approved', treatment: 'shared treatment' },
    { id: 'verse2-1', identityId: 'verse2', musicState: 'open', lyricState: 'unresolved', treatment: 'open' },
    { id: 'chorusA-2', identityId: 'chorusA', musicState: 'approved', lyricState: 'approved', treatment: 'shared treatment' },
    { id: 'heavyChapter-1', identityId: 'heavyChapter', musicState: 'open', lyricState: 'open', treatment: 'open' },
    { id: 'bridge-1', identityId: 'bridge', musicState: 'open', lyricState: 'open', treatment: 'open' },
    { id: 'chorusA-3', identityId: 'chorusA', musicState: 'approved', lyricState: 'approved', treatment: 'shared treatment' },
    { id: 'outro-1', identityId: 'outro', musicState: 'open', lyricState: 'open', treatment: 'open' }
  ];

  const fixtureIntent = 'I only want this chorus three times. First small, second heavier, last huge.';
  let selection: SelectionContext = { kind: 'section-instance', identityId: 'verse1', instanceId: 'verse1-1' };
  let activeLens: 'discuss' | 'plan' | 'preview' | 'commit' | 'arrange' = 'discuss';
  let arrangementPanelVisited = false;
  let discussionOpen = false;
  let intent = '';
  let demoProposal: ProposedChange | null = null;
  let planRevision = 1;
  let previousOccurrences: SectionOccurrence[] | null = null;
  let latestDemoChange = '';
  let latestDurableChange = '';
  let responseNote = '';
  let interactionHistory = ['Loaded the local fixture · plan revision 1'];
  let workspaceSource: 'demo' | 'durable' = 'demo';
  let durableState: DurableReadState = 'idle';
  let durableErrorTitle = '';
  let durableError = '';
  let controlOnline = false;
  let projects: ControlProject[] = [];
  let songs: ControlSong[] = [];
  let durableTakes: ControlTake[] = [];
  let takeEvaluation: TakeEvaluationRead | null = null;
  let takeReviewSourceSections: TakeEvaluationSourceSection[] = [];
  let takeReviewSourcePlanRevisionNumber: number | null = null;
  let takeReviewDraft: TakeEvaluationInput = emptyTakeEvaluation();
  let takeReviewState: 'idle' | 'loading' | 'ready' | 'saving' | 'error' = 'idle';
  let takeReviewError = '';
  let takeReviewNotice = '';
  let takeReviewRequest = 0;
  let selectedProjectId = '';
  let selectedSongId = '';
  let openedProject: ControlProject | null = null;
  let openedSong: ControlSong | null = null;
  let selectedTakeId: string | null = null;
  let conversationScope: 'song' | 'selected-section' = 'song';
  let rationalSelection:import('$lib/control-api').RationalSelection&{revisionId:string;allowedChanges:string[]}|null=null;
  let rationalOccurrenceId='';
  let selectedAlternative:import('$lib/control-api').ReinterpretationDraftSelection|null=null;
  let alternativeEditTarget:AlternativeEditTarget|null=null;
  let alternativeTargetOwner:string|null=null;
  $: if(alternativeTargetOwner!==(openedSong?.id??null)){alternativeTargetOwner=openedSong?.id??null;selectedAlternative=null;alternativeEditTarget=null;}
  $: alternativeEditState=(()=>{if(!alternativeEditTarget)return null;try{if(!durablePlan)throw new Error('Open the saved Song first.');return {label:alternativeEditContext(durablePlan,alternativeEditTarget).label,error:''};}catch(cause){return {label:'Selected saved alternative · needs confirmation',error:cause instanceof Error?cause.message:String(cause)};}})();
  $: if(durablePlan?.currentRevision.document.musicalPlan&&!durablePlan.currentRevision.document.musicalPlan.occurrences.some(item=>item.id===rationalOccurrenceId))rationalOccurrenceId=durablePlan.currentRevision.document.musicalPlan.occurrences[0]?.id||'';
  $: rationalSelectionLabel=durablePlan?.currentRevision.document.composition?.schemaVersion===3&&rationalSelection?.revisionId===durablePlan.currentRevision.id
    ? `${durablePlan.currentRevision.document.composition.occurrences.find(item=>item.id===rationalSelection?.occurrenceId)?.name||'Section'} · ${durablePlan.currentRevision.document.composition.parts.find(item=>item.id===rationalSelection?.partId)?.name||'Part'}`:null;
  let coproducerContext: CoproducerContextSelection | null = null;
  let coproducerContextChosenByUser = false;
  let appliedSourceSelections: AppliedSourceSelection[] = [];
  let sourceSelectionOwnerId = '';
  let sourceSelectionStatus: 'checking'|'ready'|'invalid' = 'ready';
  let sourceSelectionNotice = '';
  let sourceSelectionValidationRead = 0;
  $: if (sourceSelectionOwnerId !== (openedSong?.id ?? '')) {
    sourceSelectionOwnerId = openedSong?.id ?? '';
    sourceSelectionValidationRead++;
    appliedSourceSelections = []; sourceSelectionNotice = ''; sourceSelectionStatus = 'ready';
    if (sourceSelectionOwnerId) {
      try {
        const restored = readAppliedSourceSelections(localStorage.getItem(`service-road:source-inputs:${sourceSelectionOwnerId}`),sourceSelectionOwnerId);
        appliedSourceSelections = restored.selections;
        if (restored.invalid) { sourceSelectionStatus = 'invalid'; sourceSelectionNotice = 'Saved input choices could not be restored. Choose the inputs again, or explicitly clear these choices before sending a request.'; }
        else void validateAppliedSourceSelections(sourceSelectionOwnerId);
      } catch { sourceSelectionStatus = 'invalid'; sourceSelectionNotice = 'Saved input choices could not be read on this device. Choose inputs again, or explicitly clear the saved choices.'; }
    }
  }
  let humanCompositionSelection: CoproducerCompositionSelection | null = null;
  let humanCompositionSelectionRevisionId = '';
  let humanCompositionSelectionExplicit = false;
  let coproducerMessage = '';
  let newSongName = '';
  let conversationLyrics = '';
  let conversationStyle = '';
  let conversationReferences = '';
  let newSongCreationKey = '';
  let coproducerHistory: CoproducerHistory | null = null;
  let coproducerHistoryState: CoproducerReadState = 'idle';
  let coproducerHistoryError = '';
  let coproducerAction: '' | 'creating' | 'applying' | 'dismissing' | 'recovering' = '';
  type PendingOutlineRecovery = { version: 1; songId: string; failureMessageId: string; baseRevisionId: string };
  let pendingOutlineRecovery: PendingOutlineRecovery | null = null;
  let outlineRecoveryError = '';
  let outlineRecoveryNotice = '';
  let outlineRecoveryRefreshing = false;
  let recoveringOutlineId = '';
  $: outlineRecoveryUncertain = !!pendingOutlineRecovery || !!outlineRecoveryError;
  $: recoverableOutlines = coproducerHistory?.thread?.songId.toLowerCase() === openedSong?.id.toLowerCase()
    ? coproducerHistory?.recoverableProposals ?? [] : [];
  let coproducerActionProposalId = '';
  let coproducerNotice = '';
  let initialPlanBrief = '';
  let initialPlanSongId = '';
  let preparingInitialPlan = false;
  let assetLoadingId = '';
  let assetError = '';
  let downloadingTakeAssetIds: string[] = [];
  let takeExportError = '';
  let takeExportNotice = '';
  let midiExportState: 'idle' | 'checking' = 'idle';
  let midiExportError = '';
  let midiExportNotice = '';
  let registeringTakeSourceId = '';
  let takeSourceError = '';
  let takeSourceNotice = '';
  let arrangementRequestedTakeId = '';
  let arrangementRequestedPreviewCandidateId = '';
  let arrangementEstimateTarget: { songId: string; clipId: string; assetId: string; sha256: string; requestId: number } | null = null;
  let arrangementSourceRefreshToken = 0;
  let takeSourceRequestId = 0;
  let durablePlan: SongPlanRead | null = null;
  let planStatus: 'not-open' | 'loading' | 'missing' | 'ready' | 'error' = 'not-open';
  let planError = '';
  let planNotice = '';
  let planSaving = false;
  let newSectionName = '';
  let identityDraftId = '';
  let identityDraftRevisionId = '';
  let identityDraftName = '';
  let identityDraftStatus: State = 'open';
  let identityDraftLyrics: SongPlanLyricsState = 'open';
  let identityDraftNotes = '';
  let identityDraftPreserve: 'open' | 'soft_lock' | 'hard_lock' = 'open';
  let occurrenceDraftId = '';
  let occurrenceDraftRevisionId = '';
  let occurrenceDraftTreatment = '';

  $: selectedInstanceId = selection.kind === 'section-instance' ? selection.instanceId : null;
  $: durableDefinitions = durablePlan?.currentRevision.document.sectionDefinitions ?? [];
  $: durableInstances = [...(durablePlan?.currentRevision.document.sectionInstances ?? [])].sort((a, b) => a.order - b.order);
  $: visibleIdentities = workspaceSource === 'durable'
    ? durableDefinitions.map((item) => ({ id: item.id, title: item.name, kind: item.kind, state: item.status, lyricsState: item.lyricsState, musicalNotes: item.musicalNotes, preserveState: item.preserveState, abcState: item.abc.state, abcAssetId: item.abc.assetId, lyricsText: item.lyricsText, style: item.style, tempoBpm: item.tempoBpm, feltPulse: item.feltPulse }))
    : Object.values(identities).map((item) => ({ id: item.id, title: item.title, kind: 'section', state: item.state, lyricsState: occurrences.find((occurrence) => occurrence.identityId === item.id)?.lyricState ?? 'open', musicalNotes: '', preserveState: 'open' as const, abcState: 'none' as const }));
  $: visibleOccurrences = workspaceSource === 'durable'
    ? durableInstances.map((item) => {
      const identity = durableDefinitions.find((definition) => definition.id === item.sectionDefinitionId);
      return { id: item.id, identityId: item.sectionDefinitionId, musicState: identity?.status ?? 'open', lyricState: identity?.lyricsState ?? 'open', treatment: item.treatment, order: item.order, occurrence: item.occurrence };
    })
    : occurrences.map((item, index) => ({ ...item, order: index + 1, occurrence: occurrences.filter((candidate) => candidate.identityId === item.identityId).findIndex((candidate) => candidate.id === item.id) + 1 }));
  $: visibleIdentityMap = Object.fromEntries(visibleIdentities.map((item) => [item.id, item])) as Record<string, DisplayIdentity>;
  $: selectedOccurrence = selectedInstanceId
    ? visibleOccurrences.find((item) => item.id === selectedInstanceId) ?? null
    : null;
  $: selectedIdentity = selectedOccurrence ? visibleIdentityMap[selectedOccurrence.identityId] ?? null : null;
  $: selectedPlanInstance = workspaceSource === 'durable' && selectedOccurrence
    ? durablePlan?.currentRevision.document.sectionInstances.find((item) => item.id === selectedOccurrence.id) ?? null
    : null;
  $: selectedPlanDefinition = workspaceSource === 'durable' && selectedIdentity
    ? durablePlan?.currentRevision.document.sectionDefinitions.find((item) => item.id === selectedIdentity.id) ?? null
    : null;
  $: selectedPreviewContext = workspaceSource === 'durable' && selectedOccurrence && selectedIdentity
    ? {
        definitionId: selectedIdentity.id,
        instanceId: selectedOccurrence.id,
        title: selectedIdentity.title,
        kind: selectedIdentity.kind,
        occurrence: selectedOccurrence.occurrence,
        order: selectedOccurrence.order,
        lyricsState: selectedIdentity.lyricsState,
        preserveState: selectedIdentity.preserveState,
        musicalNotes: selectedIdentity.musicalNotes,
        abcState: selectedIdentity.abcState,
        abcAssetId: selectedIdentity.abcAssetId,
        lyricsText: selectedPlanInstance && Object.prototype.hasOwnProperty.call(selectedPlanInstance, 'lyricsText') ? selectedPlanInstance.lyricsText : selectedPlanDefinition?.lyricsText,
        style: selectedPlanInstance && Object.prototype.hasOwnProperty.call(selectedPlanInstance, 'style') ? selectedPlanInstance.style : selectedPlanDefinition?.style,
        tempoBpm: selectedPlanInstance && Object.prototype.hasOwnProperty.call(selectedPlanInstance, 'tempoBpm') ? selectedPlanInstance.tempoBpm : selectedPlanDefinition?.tempoBpm,
        feltPulse: selectedPlanInstance && Object.prototype.hasOwnProperty.call(selectedPlanInstance, 'feltPulse') ? selectedPlanInstance.feltPulse : selectedPlanDefinition?.feltPulse
      }
    : null;
  $: chorusOccurrences = visibleOccurrences.filter((item) => item.identityId === 'chorusA' || visibleIdentityMap[item.identityId]?.title.toLowerCase() === 'chorus a');
  $: selectedDurableTake = durableTakes.find((take) => take.id === selectedTakeId) ?? null;
  $: takeReviewHasContent = takeReviewDraft.rating != null || !!takeReviewDraft.note?.trim() || (takeReviewDraft.sections ?? []).some((section) => !!section.note?.trim() || section.traits.length > 0);
  $: coproducerContextIsSupported = !!coproducerContext && [
    'song', 'plan_revision', 'section_definition', 'section_instance', 'take',
    'preview_set', 'preview_candidate', 'audio_asset', 'audio_region', 'inspiration', 'flip_candidate'
  ].includes(coproducerContext.kind);
  $: coproducerContextIsCurrent = (() => {
    if (!coproducerContext || !openedSong) return false;
    if (coproducerContext.kind === 'song') return coproducerContext.id === openedSong.id;
    if (coproducerContext.kind === 'plan_revision') return coproducerContext.id === durablePlan?.currentRevision.id;
    if (coproducerContext.kind === 'section_definition') return durableDefinitions.some((item) => item.id === coproducerContext?.id);
    if (coproducerContext.kind === 'section_instance') return durableInstances.some((item) => item.id === coproducerContext?.id);
    if (coproducerContext.kind === 'take') return durableTakes.some((item) => item.id === coproducerContext?.id);
    if (['preview_set', 'preview_candidate', 'audio_asset', 'audio_region', 'inspiration', 'flip_candidate'].includes(coproducerContext.kind)) {
      return coproducerContext.ownerSongId === openedSong.id;
    }
    return false;
  })();
  $: coproducerContextLabel = describeCoproducerContext(coproducerContext);
  $: coproducerUnsavedPlanEdits = identityDraftChanged || occurrenceDraftChanged || !!newSectionName.trim();
  $: coproducerCanPropose = sourceSelectionStatus === 'ready' && workspaceSource === 'durable'
    && !!openedSong && !!durablePlan && planStatus === 'ready' && !planSaving && !audioCreateWorking && !planError
    && coproducerHistoryState !== 'loading' && !durableProposalInFlight && !invalidProposalRevisionInFlight && !coproducerAction && !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !coproducerUnsavedPlanEdits
    && coproducerContextIsSupported && coproducerContextIsCurrent && !!coproducerMessage.trim();
  $: humanRequestReady = sourceSelectionStatus === 'ready' && !durableProposalInFlight && !!coproducerMessage.trim() && !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !coproducerAction && !planSaving && !audioCreateWorking && !songAudioBusy && !songAudioReadPending && !songAudioError
    && !reviewedPlanDirty && !reviewedPlanWorking && !humanArrangementDirty && !legacyArrangementDirty && !coproducerUnsavedPlanEdits && !['loading-song','loading-projects','loading-songs'].includes(durableState)
    && (!openedSong || (['ready','missing'].includes(planStatus) && coproducerHistoryState === 'ready' && !planError));
  $: humanCanAudition = humanRequestReady && !songAudioInFlight;
  $: humanCanPropose = humanRequestReady && (!songAudioInFlight || requestMode === 'create' && !alternativeEditTarget && !songAudioLoading && !songAudioBlocksFreshRequest) && !alternativeEditState?.error
    && (requestMode !== 'create' || !!alternativeEditTarget || !songAudioLoading && !songAudioBlocksFreshRequest)
    && !( !alternativeEditTarget && scoreFocused&&conversationScope==='selected-section'&&!coproducerContextChosenByUser&&rationalSelection?.revisionId===durablePlan?.currentRevision.id&&rationalSelection?.allowedChanges.length===0);
  $: freshRequestNotice = humanCanPropose && songAudioInFlight
    ? 'The earlier writing attempt ended before this music was finished. Sending here starts a separate request, not a retry. Its saved work and earlier usage stay unchanged.' : '';
  $: coproducerProposals = coproducerHistory?.proposals ?? [];
  $: selectedContextLabel = selection.kind === 'take'
    ? selectedDurableTake?.name ?? 'Selected durable Take'
    : selectedIdentity
    ? sameIdentityCount(selectedOccurrence!) > 1
      ? selectedIdentity.title + ' · all ' + sameIdentityCount(selectedOccurrence!) + ' occurrences'
      : `${selectedIdentity.title} · selected section`
    : 'No section selected';
  $: selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  $: selectedSong = songs.find((song) => song.id === selectedSongId) ?? null;
  let humanArrangementDirty = false;
  let legacyArrangementDirty = false;
  $: planControlsDisabled = workspaceSource === 'durable' && (invalidProposalRevisionInFlight || planStatus !== 'ready' || !durablePlan || outlineRecoveryUncertain || outlineRecoveryRefreshing || planSaving || reviewedPlanWorking || audioCreateWorking || !!planError || !!coproducerAction);
  $: audioCreateDisabled = outlineRecoveryUncertain || outlineRecoveryRefreshing || workspaceSource !== 'durable' || !openedSong || !durablePlan || planStatus !== 'ready'
    || planSaving || reviewedPlanWorking || songAudioInFlight || songAudioReadPending || !!songAudioError || !!planError || !!coproducerAction
    || reviewedPlanDirty || humanArrangementDirty || legacyArrangementDirty || coproducerUnsavedPlanEdits;
  $: canDownloadPlanMidi = canExportCompositionMidi({ workspaceSource, song: openedSong, plan: durablePlan, planStatus, planSaving });
  $: canOpenArrangement = workspaceSource === 'durable' && !!openedSong && !!durablePlan && planStatus === 'ready' && !planControlsDisabled;
  $: humanCanUndo = humanWorkspace && workspaceSource === 'durable' && planStatus === 'ready'
    && !!durablePlan?.undoTarget && !invalidProposalRevisionInFlight && !outlineRecoveryUncertain && !outlineRecoveryRefreshing && !planSaving && !audioCreateWorking && !coproducerAction && !planError
    && !reviewedPlanDirty && !reviewedPlanWorking && !humanArrangementDirty && !legacyArrangementDirty;
  $: identityDraftTarget = durableDefinitions.find((item) => item.id === identityDraftId) ?? null;
  $: occurrenceDraftTarget = durableInstances.find((item) => item.id === occurrenceDraftId) ?? null;
  $: identityDraftChanged = workspaceSource === 'durable' && !!identityDraftTarget && (identityDraftName.trim() !== identityDraftTarget.name || identityDraftStatus !== identityDraftTarget.status || identityDraftLyrics !== identityDraftTarget.lyricsState || identityDraftNotes !== identityDraftTarget.musicalNotes || identityDraftPreserve !== identityDraftTarget.preserveState);
  $: occurrenceDraftChanged = workspaceSource === 'durable' && !!occurrenceDraftTarget && occurrenceDraftTreatment.trim() !== occurrenceDraftTarget.treatment;
  $: if (selectedIdentity && (identityDraftId !== selectedIdentity.id || (workspaceSource === 'durable' && identityDraftRevisionId !== durablePlan?.currentRevision.id))) {
    identityDraftId = selectedIdentity.id;
    identityDraftRevisionId = durablePlan?.currentRevision.id ?? '';
    identityDraftName = selectedIdentity.title;
    identityDraftStatus = selectedIdentity.state;
    identityDraftLyrics = selectedIdentity.lyricsState;
    identityDraftNotes = selectedIdentity.musicalNotes;
    identityDraftPreserve = selectedIdentity.preserveState;
  }
  $: if (selectedOccurrence && (occurrenceDraftId !== selectedOccurrence.id || (workspaceSource === 'durable' && occurrenceDraftRevisionId !== durablePlan?.currentRevision.id))) {
    occurrenceDraftId = selectedOccurrence.id;
    occurrenceDraftRevisionId = durablePlan?.currentRevision.id ?? '';
    occurrenceDraftTreatment = selectedOccurrence.treatment;
  }
  $: if (humanWorkspace && durablePlan && selection.kind === 'section-instance'
    && (humanCompositionSelectionRevisionId !== durablePlan.currentRevision.id
      || humanCompositionSelection?.sectionInstanceId !== selection.instanceId)) {
    humanCompositionSelection = defaultCompositionSelection(durablePlan, selection.instanceId);
    humanCompositionSelectionRevisionId = durablePlan.currentRevision.id;
    humanCompositionSelectionExplicit = false;
  }

  function errorText(cause: unknown) { return cause instanceof Error ? cause.message : String(cause); }
  function coproducerFailureText(cause: unknown) {
    if (!(cause instanceof ControlApiError)) return `The Coproducer request could not be confirmed (${errorText(cause)}).`;
    const reference = typeof cause.details?.correlationId === 'string' ? ` Reference ${cause.details.correlationId}.` : '';
    if (['audio_plan_setup_unavailable', 'audio_plan_not_dispatched', 'audio_plan_store_unavailable', 'audio_plan_admission_unconfirmed', 'audio_plan_failure_evidence_unconfirmed'].includes(cause.code ?? '')) return cause.message;
    if (cause.code === 'coproducer_rate_limited') {
      const retryAfterMs = cause.details?.retryAfterMs;
      const retry = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)
        ? ` The provider asked us to wait at least ${Math.ceil(retryAfterMs / 1000)} seconds before another request.`
        : '';
      return `Luna is temporarily rate-limited. Nothing was changed.${retry}${reference}`;
    }
    if (cause.code === 'coproducer_provider_failure' || cause.code === 'coproducer_provider_rejected') return `Luna's provider could not complete the proposal request. Nothing was changed.${reference}`;
    if (cause.code === 'coproducer_timeout') return `The Luna request timed out before its outcome was confirmed. Check saved progress before making another request.${reference}`;
    if (cause.code === 'coproducer_transport_failure') return `The connection to Luna ended before its outcome was confirmed. Check saved progress before making another request.${reference}`;
    if (cause.code === 'coproducer_transport_not_dispatched') return `Service Road could not prepare its connection to the planner. This request was not sent; nothing was changed.${reference}`;
    if (cause.code === 'coproducer_output_exhausted') return `Luna used the available reasoning/output budget before producing the proposal. Nothing was changed.${reference}`;
    if (cause.code === 'coproducer_invalid_response') return `Luna did not return a complete structured proposal. Nothing was changed.${reference}`;
    if (cause.code === 'coproducer_invalid_proposal') return `Luna's proposal did not pass Song Plan validation. Nothing was changed.${reference}`;
    if (cause.code === 'coproducer_auth_rejected' || cause.code === 'coproducer_auth_unavailable') return `Luna's configured authentication could not complete the request. Nothing was changed.${reference}`;
    return `The Coproducer request could not be confirmed (${cause.message}).`;
  }
  function emptyTakeEvaluation(): TakeEvaluationInput {
    return { rating: null, worked: [], needsWork: [], note: '', sections: [] };
  }
  function describeCoproducerContext(context: CoproducerContextSelection | null): string {
    if (!context) return 'No durable object selected';
    if (context.kind === 'audio_asset') return `Audio asset · ${context.label ?? context.id}`;
    if (context.kind === 'audio_region') return `Audio region · ${context.label ?? context.id}`;
    if (context.kind === 'inspiration') return `Inspiration · ${context.label ?? context.id}`;
    if (context.kind === 'preview_set') return `PreviewSet · ${context.label ?? context.id}`;
    if (context.kind === 'preview_candidate') return `Preview candidate · ${context.label ?? context.id}`;
    if (context.kind === 'flip_candidate') return `Flip candidate · ${context.label ?? context.id}`;
    if (context.kind === 'song') return `Song · ${openedSong?.name ?? 'unknown Song'}`;
    if (context.kind === 'plan_revision') return `Song Plan revision ${durablePlan?.currentRevision.id === context.id ? durablePlan.currentRevision.revisionNumber : '·'} · ${context.id}`;
    if (context.kind === 'section_definition') {
      const section = durableDefinitions.find((item) => item.id === context.id);
      return `Shared section · ${section?.name ?? context.id}`;
    }
    if (context.kind === 'section_instance') {
      const instance = durableInstances.find((item) => item.id === context.id);
      const definition = instance ? durableDefinitions.find((item) => item.id === instance.sectionDefinitionId) : null;
      return `Section occurrence · ${definition?.name ?? 'Section'}${instance ? ` ${instance.occurrence}` : ''}`;
    }
    if (context.kind === 'take') return `Take · ${durableTakes.find((item) => item.id === context.id)?.name ?? context.id}`;
    return 'Selected durable object';
  }
  function setCoproducerContext(context: CoproducerContextSelection | null) {
    if (coproducerAction) return;
    if(alternativeEditTarget){coproducerNotice='Return to Song conversation before choosing a different chat source.';return;}
    coproducerContext = context;
    coproducerContextChosenByUser = true;
    coproducerNotice = '';
  }
  function chooseCoproducerContext(kind: CoproducerContextKind, id: string) {
    setCoproducerContext({ kind, id });
  }
  async function validateAppliedSourceSelections(owner: string) {
    const read = ++sourceSelectionValidationRead;
    const frozen = structuredClone(appliedSourceSelections);
    if (!frozen.length) { sourceSelectionStatus = 'ready'; sourceSelectionNotice = ''; return; }
    sourceSelectionStatus = 'checking'; sourceSelectionNotice = 'Checking saved input choices against this Song’s original recordings and exact ranges…';
    try {
      const catalog = await getAudioWorkbenchCatalog(owner);
      if (read !== sourceSelectionValidationRead || openedSong?.id !== owner) return;
      if (!frozen.every(item=>sourceSelectionIsCurrent(item,catalog))) throw new Error('A saved recording or sample range changed.');
      sourceSelectionStatus = 'ready'; sourceSelectionNotice = '';
    } catch {
      if (read !== sourceSelectionValidationRead || openedSong?.id !== owner) return;
      sourceSelectionStatus = 'invalid'; sourceSelectionNotice = 'Saved input choices could not be verified. Open Sources & recordings to reapply or remove changed inputs. No request will use a wider range instead.';
    }
  }
  function rememberSourceSelections() {
    if (!openedSong) return;
    try { localStorage.setItem(`service-road:source-inputs:${openedSong.id}`,JSON.stringify({version:1,songId:openedSong.id,selections:appliedSourceSelections})); }
    catch { coproducerNotice = 'These source choices work in this session, but could not be saved on this device.'; }
    void validateAppliedSourceSelections(openedSong.id);
  }
  function focusAppliedSource(preferred?: AppliedSourceSelection) {
    const current = appliedSourceSelections.find(item => item.kind === coproducerContext?.kind && item.id === coproducerContext?.id);
    const primary = preferred?.role === 'musical_material' ? preferred : appliedSourceSelections.find(item=>item.role==='musical_material' && item.id===coproducerContext?.id) ?? appliedSourceSelections.find(item=>item.role==='musical_material') ?? current ?? appliedSourceSelections[0];
    if (primary && openedSong) {
      // Keep the focused primary first so same-Song restoration keeps its role.
      appliedSourceSelections = [primary,...appliedSourceSelections.filter(item=>item.assetId!==primary.assetId)];
      setCoproducerContext({kind:primary.kind,id:primary.id,ownerSongId:openedSong.id,label:appliedSourceLabel(primary)});
      conversationScope = 'selected-section';
    } else { coproducerContext = openedSong ? {kind:'song',id:openedSong.id} : null; coproducerContextChosenByUser = false; }
  }
  function applyConversationSource(selection: AppliedSourceSelection): boolean {
    if (!openedSong || openedSong.id !== sourceSelectionOwnerId || coproducerAction || alternativeEditTarget) return false;
    appliedSourceSelections = applySourceSelection(appliedSourceSelections,selection);
    focusAppliedSource(selection); rememberSourceSelections();
    return true;
  }
  function removeConversationSource(assetId: string) {
    if (coproducerAction || alternativeEditTarget) return;
    appliedSourceSelections = appliedSourceSelections.filter(item=>item.assetId.toLowerCase()!==assetId.toLowerCase());
    focusAppliedSource(); rememberSourceSelections();
  }
  async function applyLinkedSourceContext(selection: {kind:LinkedCoproducerContextKind;id:string;label:string;ownerSongId:string}) {
    if (coproducerAction || songAudioBusy || alternativeEditTarget || selection.ownerSongId.toLowerCase() !== openedSong?.id.toLowerCase()) return;
    const owner = openedSong.id, read = ++sourceSelectionValidationRead;
    sourceSelectionStatus = 'checking'; sourceSelectionNotice = 'Checking this recording’s exact saved input range…';
    try {
      const catalog = await getAudioWorkbenchCatalog(owner);
      if (read !== sourceSelectionValidationRead || openedSong?.id !== owner) return;
      const region = selection.kind === 'audio_asset' ? null : catalog.regions.find(item=>item.id.toLowerCase()===selection.id.toLowerCase());
      const source = catalog.assets.find(item=>item.asset.id.toLowerCase()===(region?.sourceAssetId ?? selection.id).toLowerCase());
      if (!source || selection.kind !== 'audio_asset' && !region) throw new Error('The selected source is unavailable.');
      const previous = appliedSourceSelections.find(item=>item.assetId.toLowerCase()===source.asset.id.toLowerCase());
      const applied: AppliedSourceSelection = {kind:region?'audio_region':'audio_asset',id:region?.id ?? source.asset.id,
        assetId:source.asset.id,sha256:source.asset.sha256,label:selection.label,startSample:region?.startSample ?? 0,
        endSample:region?.endSample ?? source.sampleCount,sampleRateHz:source.decodeSampleRateHz,
        role:previous?.role ?? 'from_request',semanticProgression:previous?.semanticProgression ?? false};
      if (!sourceSelectionIsCurrent(applied,catalog) || !applyConversationSource(applied)) throw new Error('This exact source choice could not be applied.');
    } catch {
      if (read !== sourceSelectionValidationRead || openedSong?.id !== owner) return;
      sourceSelectionStatus = 'invalid'; sourceSelectionNotice = 'This recording choice could not be verified. Open Sources & recordings and apply it again; the previous inputs were not replaced.';
    }
  }
  function selectLinkedCoproducerContext(selection: { kind: LinkedCoproducerContextKind; id: string; label: string; ownerSongId: string }) {
    if (selection.ownerSongId.toLowerCase() !== openedSong?.id.toLowerCase()) return;
    if (['audio_asset','audio_region','inspiration'].includes(selection.kind)) { void applyLinkedSourceContext(selection); return; }
    if (appliedSourceSelections.length) { coproducerNotice = 'This request still uses its applied source inputs. Clear those inputs before choosing a separate preview or transformation context.'; return; }
    setCoproducerContext(selection);
    conversationScope = 'selected-section';
  }
  type OperationDiffView = { safe: boolean; label: string; before: string; after: string; details: string[] };
  type BoundedCompositionOperation = Extract<CoproducerOperation, { type: 'replace_composition_phrase' | 'change_composition_rhythm' | 'replace_instrument_role_phrase' | 'change_composition_harmony' | 'change_composition_voicing' }>;
  function isBoundedCompositionOperation(operation: CoproducerOperation): operation is BoundedCompositionOperation {
    return ['replace_composition_phrase', 'change_composition_rhythm', 'replace_instrument_role_phrase', 'change_composition_harmony', 'change_composition_voicing'].includes(operation.type);
  }
  function emptyOperationDiff(label: string): OperationDiffView {
    return { safe: false, label, before: '', after: '', details: [] };
  }
  function definitionFor(document: SongPlanDocument, id: string) {
    return document.sectionDefinitions.find((item) => item.id === id) ?? null;
  }
  function instanceFor(document: SongPlanDocument, id: string) {
    return document.sectionInstances.find((item) => item.id === id) ?? null;
  }
  function definitionName(document: SongPlanDocument, id: string) {
    return definitionFor(document, id)?.name ?? 'Section';
  }
  function preserveMelodyLabel(document: SongPlanDocument, sectionDefinitionId: string) {
    return definitionFor(document, sectionDefinitionId)?.preserveState === 'hard_lock'
      ? 'Melody preserved under the section hard lock.'
      : 'Melody explicitly preserved for this occurrence.';
  }
  function sequenceImpactDetails(item: CoproducerProposal) {
    const beforeById = new Map(item.beforeDocument.sectionInstances.map((instance) => [instance.id, instance]));
    const afterInstances = [...item.afterDocument.sectionInstances].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    const details: string[] = [];
    for (const afterInstance of afterInstances) {
      const beforeInstance = beforeById.get(afterInstance.id);
      const sectionName = definitionName(item.afterDocument, afterInstance.sectionDefinitionId);
      if (!beforeInstance) {
        details.push(`Sequence impact · ${sectionName} · instance ID ${afterInstance.id} · Before: not in Plan · After: occurrence ${afterInstance.occurrence}, position ${afterInstance.order}.`);
        continue;
      }
      if (beforeInstance.order === afterInstance.order && beforeInstance.occurrence === afterInstance.occurrence) continue;
      details.push(`Sequence impact · ${sectionName} · instance ID ${afterInstance.id} · Before: occurrence ${beforeInstance.occurrence}, position ${beforeInstance.order} · After: occurrence ${afterInstance.occurrence}, position ${afterInstance.order}.`);
    }
    return details;
  }
  function lyricsStateLabel(value: SongPlanLyricsState) {
    const labels: Record<SongPlanLyricsState, string> = {
      open: 'Open',
      unresolved: 'Unresolved',
      approved: 'Approved',
      intentionally_instrumental: 'Intentionally instrumental'
    };
    return labels[value];
  }
  function fieldLabel(field: string) {
    const labels: Record<string, string> = {
      notes: 'Song notes',
      musicalNotes: 'Musical notes',
      lyricsState: 'Lyrics status',
      style: 'Style direction',
      tempoBpm: 'Tempo',
      feltPulse: 'Felt pulse',
      treatment: 'Occurrence treatment'
    };
    return labels[field] ?? 'Unsupported Plan field';
  }
  function fieldDisplay(field: string, value: unknown) {
    if (value == null) return 'Not set';
    if (field === 'treatment' && value === '') return 'No treatment';
    if (field === 'lyricsState' && typeof value === 'string' && ['open', 'unresolved', 'approved', 'intentionally_instrumental'].includes(value)) {
      return lyricsStateLabel(value as SongPlanLyricsState);
    }
    if (field === 'tempoBpm' && typeof value === 'number') return `${value} BPM`;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    return 'Structured value';
  }
  function previewTraitLabel(trait: PreviewTrait) {
    const labels: Record<PreviewTrait, string> = {
      groove: 'Groove',
      melody: 'Melody',
      harmony: 'Harmony',
      riff_character: 'Riff character',
      lyrics_phrasing: 'Lyrics and phrasing',
      drums: 'Drums',
      bass_movement: 'Bass movement',
      texture: 'Texture',
      dynamics: 'Dynamics',
      transition: 'Transition'
    };
    return labels[trait];
  }
  function takeEvaluationTraitLabel(trait: TakeEvaluationTraitName) {
    const labels: Record<TakeEvaluationTraitName, string> = {
      structure: 'Structure',
      melody: 'Melody',
      harmony: 'Harmony',
      lyrics: 'Lyrics',
      vocal_phrasing: 'Vocal phrasing',
      groove: 'Groove',
      drums: 'Drums',
      bass: 'Bass',
      guitar: 'Guitar / primary instrumentation',
      tone: 'Tone / texture',
      dynamics: 'Dynamics',
      transitions: 'Transitions',
      ending: 'Ending'
    };
    return labels[trait];
  }
  function isKnownSectionField(operation: Extract<CoproducerOperation, { type: 'set_field' }>) {
    if (operation.target.kind === 'plan') return operation.target.id === null && operation.field === 'notes' && typeof operation.value === 'string' && operation.preserveMelody === null;
    if (operation.target.kind === 'section_definition') {
        return operation.target.id.length > 0 && operation.preserveMelody === null
        && (operation.field === 'lyricsState'
          ? operation.value === 'unresolved'
          : ['musicalNotes', 'style', 'feltPulse'].includes(operation.field)
            ? typeof operation.value === 'string'
            : operation.field === 'tempoBpm' && typeof operation.value === 'number');
    }
    return operation.target.id.length > 0
      && (operation.field === 'treatment' || operation.field === 'style' || operation.field === 'feltPulse' || operation.field === 'tempoBpm')
      && (operation.field === 'tempoBpm' ? typeof operation.value === 'number' : typeof operation.value === 'string');
  }
  function operationTargetLabel(item: CoproducerProposal, operation: CoproducerOperation) {
    switch (operation.type) {
      case 'assign_part_performer': return `Whole-Song instrument · ${item.beforeDocument.composition?.schemaVersion===3?item.beforeDocument.composition.parts.find(part=>part.id===operation.partId)?.name??operation.partId:operation.partId}`;
      case 'replace_rational_phrase': return 'Replace selected musical phrase';
      case 'edit_rational_composition': return 'Selected composition part';
      case 'edit_reinterpretation_alternative': return 'Selected saved alternative';
      case 'rational_composition_alternatives': return 'A/B/C musical alternatives';
      case 'compose_reviewed_plan': return 'Complete reviewed arrangement';
      case 'develop_connected_song': return operation.connectedSong.title;
      case 'set_outline': return 'Working song outline';
      case 'create_passage': case 'revise_passage': return operation.passage.title;
      case 'edit_connected_song_pitches': {
        const section = legacyComposition(item.beforeDocument)?.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId);
        const composition = item.beforeDocument.composition;
        const part = composition?.schemaVersion === 2 ? composition.parts.find(value => value.id === operation.partId) : null;
        return `Pitch edit · ${section?.name ?? 'selected section'}${part ? ` · ${part.name}` : ''}`;
      }
      case 'edit_connected_song_rhythm': {
        const section = legacyComposition(item.beforeDocument)?.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId);
        const composition = item.beforeDocument.composition;
        const part = composition?.schemaVersion === 2 ? composition.parts.find(value => value.id === operation.partId) : null;
        return `Rhythm edit · ${section?.name ?? 'selected section'}${part ? ` · ${part.name}` : ''}`;
      }
      case 'edit_upper_acoustic_pitches': {
        const section = legacyComposition(item.beforeDocument)?.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId);
        return `Composition pitch edit · ${section?.name ?? 'selected section'}`;
      }
      case 'draft_song_composition': return `Composition draft · ${operation.title}`;
      case 'replace_composition_phrase': case 'change_composition_rhythm': case 'replace_instrument_role_phrase': case 'change_composition_harmony': case 'change_composition_voicing': {
        const section = legacyComposition(item.beforeDocument)?.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId);
        return `Composition ${operation.type.replaceAll('_', ' ')} · ${section?.name ?? 'selected section'}`;
      }
      case 'set_field':
        if (operation.target.kind === 'plan') return 'Song Plan';
        if (operation.target.kind === 'section_definition') return `Shared section · ${definitionName(item.beforeDocument, operation.target.id)}`;
        {
          const instance = instanceFor(item.beforeDocument, operation.target.id);
          return `Section occurrence · ${instance ? definitionName(item.beforeDocument, instance.sectionDefinitionId) : 'Section'}`;
        }
      case 'add_occurrence': return `New occurrence · ${definitionName(item.afterDocument, operation.sectionDefinitionId)}`;
      case 'reorder_occurrence': {
        const instance = instanceFor(item.beforeDocument, operation.instanceId);
        return `Reorder occurrence · ${instance ? definitionName(item.beforeDocument, instance.sectionDefinitionId) : 'Section'}`;
      }
      case 'add_preview_direction': {
        if (!operation.sectionInstanceId) return 'Preview direction · whole Song';
        const instance = instanceFor(item.afterDocument, operation.sectionInstanceId);
        return `Preview direction · ${instance ? definitionName(item.afterDocument, instance.sectionDefinitionId) : 'Section'}${instance ? ` occurrence ${instance.occurrence}` : ''}`;
      }
      case 'attach_inspiration': return 'Inspiration reference';
    }
  }
  function operationKey(operation: CoproducerOperation) {
    switch (operation.type) {
      case 'assign_part_performer': return `${operation.type}:${operation.partId}`;
      case 'edit_reinterpretation_alternative': return `${operation.type}:${operation.predecessorSelection.draftId}:${operation.predecessorSelection.materialSha256}`;
      case 'replace_rational_phrase': case 'edit_rational_composition': case 'rational_composition_alternatives': return `${operation.type}:${operation.occurrenceId}:${operation.partId}`;
      case 'develop_connected_song': return 'develop_connected_song';
      case 'set_outline': return 'set_outline';
      case 'create_passage': case 'revise_passage': return `${operation.type}:${operation.sequenceId}`;
      case 'edit_connected_song_pitches': return `${operation.type}:${operation.sectionInstanceId}:${operation.partId}:${operation.requestMessageId}`;
      case 'edit_connected_song_rhythm': return `${operation.type}:${operation.sectionInstanceId}:${operation.partId}:${operation.requestMessageId}`;
      case 'edit_upper_acoustic_pitches': return `edit_upper_acoustic_pitches:${operation.sectionInstanceId}:${operation.firstBar}:${operation.barCount}`;
      case 'draft_song_composition': return `draft_song_composition:${operation.basePlanRevisionId}`;
      case 'replace_composition_phrase': case 'change_composition_rhythm': case 'replace_instrument_role_phrase': case 'change_composition_harmony': case 'change_composition_voicing':
        return `${operation.type}:${operation.sectionInstanceId}:${operation.firstBar}:${operation.barCount}:${'partId' in operation ? operation.partId : 'harmony'}`;
      case 'set_field': return `set_field:${operation.target.kind}:${operation.target.id ?? 'song'}:${operation.field}`;
      case 'add_occurrence': return `add_occurrence:${operation.instanceId}`;
      case 'reorder_occurrence': return `reorder_occurrence:${operation.instanceId}`;
      case 'add_preview_direction': return `add_preview_direction:${operation.previewSetId}:${operation.candidateId}:${operation.sectionInstanceId ?? 'overall'}`;
      case 'attach_inspiration': return `attach_inspiration:${operation.audioRegionId}:${operation.role}`;
    }
  }
  function getOperationDiff(item: CoproducerProposal, operation: CoproducerOperation): OperationDiffView {
    const label = operationTargetLabel(item, operation);
    switch (operation.type) {
      case 'assign_part_performer': if(!performerAssignmentsAreCovered(item))return emptyOperationDiff(label); return {safe:true,label,before:item.beforeDocument.performance?.partBindings.find(binding=>binding.partId===operation.partId)?.profileId??'Unassigned',after:operation.profileId,details:[operation.explanation,'Applies to this part throughout the Song. Existing notes and recordings stay unchanged.',`Engine · ${operation.binding.engineId} ${operation.binding.engineVersion}`,`Instrument identity · ${operation.profileSha256}`,`Asset identity · ${operation.binding.sampleManifestSha256}`,'Rendering availability is checked separately; this proposal does not create audio.']};
      case 'edit_reinterpretation_alternative': return {safe:false,label,before:'Saved alternative',after:'Edited sibling alternative',details:['Review the exact alternative and Apply its written change in the composition panel. No recording is generated by Apply.']};
      case 'rational_composition_alternatives': return {safe:false,label,before:'One source score',after:'Three unaccepted sibling alternatives',details:['Compare A, B and C in the composition review panel.']};
      case 'replace_rational_phrase': return {safe:false,label,before:`${operation.eventIds.length} existing phrase events`,after:`${operation.events.length} authored phrase events`,details:['Review the complete phrase in the composition panel before applying.']};
      case 'edit_rational_composition': return {safe:false,label,before:'Current musical part',after:`${operation.changes.length} proposed event changes`,details:['Review and audition this suggestion in the composition panel above.']};
      case 'compose_reviewed_plan': return {safe:true,label,before:'Reviewed musical plan',after:`${operation.composition.occurrences.length} complete sections · ${operation.composition.parts.length} musical parts`,details:['Review the complete score and audition above before keeping it.']};
      case 'develop_connected_song': return { safe: conversationProposalIsCovered(item), label, before: 'Working song direction', after: `${operation.connectedSong.barCount} scored bars · connected draft`, details: operation.connectedSong.sections.map(section=>`${section.title}: ${section.barCount} bars`) };
      case 'set_outline': return { safe: conversationProposalIsCovered(item), label, before: `${item.beforeDocument.sectionInstances.length} sections`, after: `${operation.draft.sequence.length} suggested sections`, details: operation.draft.pinnedRequirements.map(text=>`Specified by you · ${text}`) };
      case 'create_passage': case 'revise_passage': return { safe: conversationProposalIsCovered(item), label, before: operation.type === 'create_passage' ? 'Outline only; no notes yet' : 'Current saved passage sketch', after: `${operation.passage.barCount} composed bars · ${operation.passage.tempoBpm} BPM · ${operation.passage.key}`, details: [...operation.passage.tracks.map(track=>`${track.name}: ${track.role} · ${track.events.filter(event=>event.kind==='note').length} notes`), ...operation.passage.harmony.map(chord=>`Bar ${chord.barOffset+1} · ${chord.symbol}`)] };
      case 'edit_connected_song_pitches': {
        if (!connectedSongPitchEditIsCovered(item, operation)) return emptyOperationDiff(label);
        const composition = item.beforeDocument.composition;
        if (!composition || composition.schemaVersion !== 2) return emptyOperationDiff(label);
        const part = composition.parts.find(value => value.id.toLowerCase() === operation.partId.toLowerCase());
        const events = new Map(composition.score.events.map(event => [event.eventId.toLowerCase(), event]));
        if (!part) return emptyOperationDiff(label);
        const pitchChanges = operation.changes.map(change => {
          const event = events.get(change.eventId.toLowerCase());
          return event
            ? `Bar ${event.bar} · onset ${event.start16th + 1}/16 · duration ${event.duration16ths}/16 · ${midiPitchLabel(change.beforeMidi)} → ${midiPitchLabel(change.afterMidi)}`
            : 'A selected note is missing from the current score.';
        });
        return {
          safe: true,
          label: `${label} · bars ${operation.firstBar}–${operation.firstBar + operation.barCount - 1}`,
          before: `Original ${part.name} pitches · ${operation.changes.length} existing notes`,
          after: `Proposed pitches · ${operation.changes.length} notes changed`,
          details: [
            ...pitchChanges,
            'Note timing, rests, chord and drum events, event identities, and other parts are preserved.',
            `Musical explanation · ${operation.explanation}`
          ]
        };
      }
      case 'edit_connected_song_rhythm': {
        if (!connectedSongRhythmEditIsCovered(item, operation)) return emptyOperationDiff(label);
        const composition = item.beforeDocument.composition;
        if (!composition || composition.schemaVersion !== 2) return emptyOperationDiff(label);
        const part = composition.parts.find(value => value.id.toLowerCase() === operation.partId.toLowerCase());
        const events = new Map(composition.score.events.map(event => [event.eventId.toLowerCase(), event]));
        if (!part) return emptyOperationDiff(label);
        const changes = operation.changes.map(change => {
          const event = events.get(change.eventId.toLowerCase());
          return event ? `Event ${change.eventId} · bar ${event.bar} · onset ${change.beforeStart16th + 1}/16 → ${change.afterStart16th + 1}/16 · duration ${change.beforeDuration16ths}/16 → ${change.afterDuration16ths}/16`
            : `Selected event ${change.eventId} is missing from the current score.`;
        });
        const section = composition.sections.find(value => value.sectionInstanceId.toLowerCase() === operation.sectionInstanceId.toLowerCase());
        const occurrence = item.beforeDocument.sectionInstances.find(value => value.id.toLowerCase() === operation.sectionInstanceId.toLowerCase())?.occurrence ?? 1;
        return {
          safe: true,
          label: `${label} · bars ${operation.firstBar}–${operation.firstBar + operation.barCount - 1}`,
          before: `Original ${part.name} timing · ${operation.changes.length} events`,
          after: `Proposed ${part.name} timing · ${operation.changes.length} events changed`,
          details: [`Section · ${section?.name ?? 'selected section'} · occurrence ${occurrence}`, `Part · ${part.name} (${operation.partId})`, ...changes,
            'Only onset and duration change for the listed event IDs. Event identity, owner, note kind, pitch, other score events, arrangement, and Plan fields are preserved.',
            `Musical explanation · ${operation.explanation}`]
        };
      }
      case 'edit_upper_acoustic_pitches': {
        if (!compositionEditIsCovered(item, operation)) return emptyOperationDiff(label);
        const pitchChanges = operation.changes.map(change => `${change.voiceId} · bar ${change.globalBar} · onset ${change.start16th + 1}/16 · duration ${change.duration16ths}/16 · ${midiPitchLabel(change.beforeMidi)} → ${midiPitchLabel(change.afterMidi)}`);
        const voicings = operation.voicingChanges.map(change => `Bar ${change.firstBar} · ${change.symbol} voicing · ${change.beforeMidi.map(midiPitchLabel).join(' ')} → ${change.afterMidi.map(midiPitchLabel).join(' ')}`);
        const details = [
          `Section instance ID · ${operation.sectionInstanceId}`,
          `Base Plan revision ID · ${operation.basePlanRevisionId}`,
          `Base composition SHA-256 · ${operation.baseCompositionSha256}`,
          `Supplied context SHA-256 · ${operation.contextSnapshotSha256}`,
          ...pitchChanges,
          ...voicings,
          `Musical explanation · ${operation.explanation}`,
          ...operation.preserved.map(value => `Preserved · ${value}`)
        ];
        return {
          safe: true,
          label: `${label} · bars ${operation.firstBar}–${operation.firstBar + operation.barCount - 1}`,
          before: `Original symbolic pitches · ${operation.changes.length} existing events`,
          after: `Proposed symbolic pitches · ${operation.changes.length} events changed`,
          details
        };
      }
      case 'draft_song_composition': {
        if (!initialCompositionIsCovered(item, operation)) return emptyOperationDiff(label);
        const composition = item.afterDocument.composition!;
        if (composition.schemaVersion !== 1) return emptyOperationDiff(label);
        const sections = composition.sections.map(section => `${section.name}: bars ${section.firstBar}–${section.firstBar + section.barCount - 1} · ${section.roles.join(', ') || 'no instrument role listed'}`);
        const chords = composition.harmony.map(chord => `Bar ${chord.firstBar} · ${chord.symbol}`);
        return {
          safe: true,
          label,
          before: 'Empty Song Plan · no score',
          after: `${operation.barCount}-bar composition draft · ${operation.key} · ${operation.meter.numerator}/${operation.meter.denominator} · ${operation.eventCount} note/rest events`,
          details: [
            `Unapproved composition · review required`,
            `Draft tempo · ${composition.tempoMap.map(item => `${item.bpm} BPM from bar ${item.bar}`).join(' · ')}`,
            ...sections,
            ...chords,
            ...(item.keep ?? []).map(value => `Keep · ${value}`),
            ...(item.noChange ?? []).map(value => `No change · ${value}`),
            `Musical explanation · ${operation.explanation}`,
            'Lyrics remain open; no lyrics were generated or approved.'
          ]
        };
      }
      case 'replace_composition_phrase': case 'change_composition_rhythm': case 'replace_instrument_role_phrase':
      case 'change_composition_harmony': case 'change_composition_voicing': {
        if (!boundedCompositionIsCovered(item)) return emptyOperationDiff(label);
        const section = legacyComposition(item.beforeDocument)!.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId)!;
        const range = `bars ${operation.firstBar}–${operation.firstBar + operation.barCount - 1}`;
        if ('partId' in operation) {
          const changes = operation.changes.map(change => `Bar ${change.bar} · onset ${change.start16th + 1}/16 · duration ${change.duration16ths}/16 · ${change.kind === 'rest' ? 'rest' : midiPitchLabel(change.midi ?? 0)}`);
          return {
            safe: true,
            label: `${label} · ${range}`,
            before: `Original ${operation.role} phrase · ${operation.eventIds.length} events`,
            after: `Proposed ${operation.role} phrase · ${operation.changedEventIds.length} changed events`,
            details: [`Section · ${section.name} · occurrence ${item.beforeDocument.sectionInstances.find(value => value.id === section.sectionInstanceId)?.occurrence ?? 1}`, `Part · ${operation.partId}`, ...changes, 'Other score parts and bars, harmony, section identity, and placement remain unchanged.', `Musical explanation · ${operation.explanation}`]
          };
        }
        const harmony = operation.harmonyChanges.map(change => {
          const before = `${change.before.symbol}${change.before.voicingMidi?.length ? ` · ${change.before.voicingMidi.map(midiPitchLabel).join(' ')}` : ''}${change.before.bassMidi == null ? '' : ` · bass ${midiPitchLabel(change.before.bassMidi)}`}`;
          const after = `${change.after.symbol}${change.after.voicingMidi?.length ? ` · ${change.after.voicingMidi.map(midiPitchLabel).join(' ')}` : ''}${change.after.bassMidi == null ? '' : ` · bass ${midiPitchLabel(change.after.bassMidi)}`}`;
          return `Bar ${change.firstBar} · ${before} → ${after}`;
        });
        return {
          safe: true,
          label: `${label} · ${range}`,
          before: `${operation.changedEventIds.length} original chord events`,
          after: `${operation.changedEventIds.length} proposed chord events`,
          details: [`Section · ${section.name}`, ...harmony, 'The authored harmony score voice changes at the listed chord bars; unrelated score parts, section identity, and phrase placements remain unchanged.', `Musical explanation · ${operation.explanation}`, 'Original and suggestion sketches compare the symbolic score. YuE2 projection is a separate Commit step and does not certify final rendered tone.']
        };
      }
      case 'set_field': {
        if (!isKnownSectionField(operation)) return emptyOperationDiff(label);
        let before: unknown;
        let after: unknown;
        let beforeDefinition: SongPlanDocument['sectionDefinitions'][number] | null = null;
        let afterDefinition: SongPlanDocument['sectionDefinitions'][number] | null = null;
        let beforeInstance: SongPlanDocument['sectionInstances'][number] | null = null;
        let afterInstance: SongPlanDocument['sectionInstances'][number] | null = null;
        if (operation.target.kind === 'plan') {
          before = item.beforeDocument.notes;
          after = item.afterDocument.notes;
        } else if (operation.target.kind === 'section_definition') {
          beforeDefinition = definitionFor(item.beforeDocument, operation.target.id);
          afterDefinition = definitionFor(item.afterDocument, operation.target.id);
          before = beforeDefinition ? (beforeDefinition as unknown as Record<string, unknown>)[operation.field] : undefined;
          after = afterDefinition ? (afterDefinition as unknown as Record<string, unknown>)[operation.field] : undefined;
        } else {
          beforeInstance = instanceFor(item.beforeDocument, operation.target.id);
          afterInstance = instanceFor(item.afterDocument, operation.target.id);
          before = beforeInstance ? (beforeInstance as unknown as Record<string, unknown>)[operation.field] : undefined;
          after = afterInstance ? (afterInstance as unknown as Record<string, unknown>)[operation.field] : undefined;
        }
        if (before === undefined || after === undefined || valuesEqual(before, after) || !valuesEqual(after, operation.value)) return emptyOperationDiff(label);
        if (operation.field === 'lyricsState' && (before !== 'open' || after !== 'unresolved')) return emptyOperationDiff(label);
        if (operation.target.kind === 'section_definition' && (beforeDefinition?.preserveState === 'hard_lock' || afterDefinition?.preserveState !== beforeDefinition?.preserveState)) return emptyOperationDiff(label);
        const details: string[] = [];
        if (operation.preserveMelody === true) {
          if (operation.target.kind !== 'section_instance' || operation.field !== 'treatment' || afterInstance?.preserveMelody !== true) return emptyOperationDiff(label);
          const targetDefinition = definitionFor(item.afterDocument, afterInstance.sectionDefinitionId);
          if (!targetDefinition || (targetDefinition.preserveState === 'hard_lock' && operation.preserveMelody !== true)) return emptyOperationDiff(label);
          details.push(preserveMelodyLabel(item.afterDocument, afterInstance.sectionDefinitionId));
        } else if (operation.target.kind === 'section_instance' && operation.preserveMelody === null && afterInstance?.preserveMelody === true) {
          return emptyOperationDiff(label);
        }
        if (operation.target.kind === 'section_instance' && operation.field === 'treatment' && operation.preserveMelody !== true
          && definitionFor(item.afterDocument, afterInstance?.sectionDefinitionId ?? '')?.preserveState === 'hard_lock') return emptyOperationDiff(label);
        return { safe: true, label: `${fieldLabel(operation.field)} · ${label}`, before: fieldDisplay(operation.field, before), after: fieldDisplay(operation.field, after), details };
      }
      case 'add_occurrence': {
        if (!operation.instanceId || !operation.sectionDefinitionId || typeof operation.treatment !== 'string' || !Number.isInteger(operation.order) || !Number.isInteger(operation.occurrence)) return emptyOperationDiff(label);
        const beforeDefinition = definitionFor(item.beforeDocument, operation.sectionDefinitionId);
        const afterDefinition = definitionFor(item.afterDocument, operation.sectionDefinitionId);
        const beforeInstance = instanceFor(item.beforeDocument, operation.instanceId);
        const afterInstance = instanceFor(item.afterDocument, operation.instanceId);
        const anchor = operation.afterInstanceId ? instanceFor(item.beforeDocument, operation.afterInstanceId) : null;
        if (beforeInstance || !beforeDefinition || !afterDefinition || !afterInstance || afterInstance.sectionDefinitionId !== operation.sectionDefinitionId || afterInstance.order !== operation.order || afterInstance.occurrence !== operation.occurrence || afterInstance.treatment !== operation.treatment || afterInstance.preserveMelody !== (operation.preserveMelody ?? undefined)) return emptyOperationDiff(label);
        if (operation.afterInstanceId && !anchor) return emptyOperationDiff(label);
        if (afterDefinition.preserveState === 'hard_lock' && operation.preserveMelody !== true) return emptyOperationDiff(label);
        const details = [`Occurrence ID · ${operation.instanceId}`, operation.afterInstanceId ? `Inserted after occurrence ID · ${operation.afterInstanceId}` : 'Inserted at the start of the Song sequence.'];
        details.push(...sequenceImpactDetails(item));
        if (operation.preserveMelody === true) details.push(preserveMelodyLabel(item.afterDocument, operation.sectionDefinitionId));
        return { safe: true, label, before: 'No occurrence', after: `Occurrence ${operation.occurrence} · position ${operation.order} · treatment: ${fieldDisplay('treatment', operation.treatment)}`, details };
      }
      case 'reorder_occurrence': {
        const beforeInstance = instanceFor(item.beforeDocument, operation.instanceId);
        const afterInstance = instanceFor(item.afterDocument, operation.instanceId);
        if (!beforeInstance || !afterInstance || beforeInstance.order !== operation.fromOrder || beforeInstance.occurrence !== operation.fromOccurrence || afterInstance.order !== operation.toOrder || afterInstance.occurrence !== operation.toOccurrence || (beforeInstance.order === afterInstance.order && beforeInstance.occurrence === afterInstance.occurrence) || beforeInstance.sectionDefinitionId !== afterInstance.sectionDefinitionId || afterInstance.preserveMelody !== (operation.preserveMelody ?? undefined)) return emptyOperationDiff(label);
        const movedDefinition = definitionFor(item.afterDocument, afterInstance.sectionDefinitionId);
        const preserveExpected = beforeInstance.preserveMelody === true || movedDefinition?.preserveState === 'hard_lock' ? true : null;
        if (!movedDefinition || operation.preserveMelody !== preserveExpected) return emptyOperationDiff(label);
        const details = [`Occurrence ID · ${operation.instanceId}`];
        details.push(...sequenceImpactDetails(item));
        if (operation.preserveMelody === true) details.push(preserveMelodyLabel(item.afterDocument, afterInstance.sectionDefinitionId));
        return { safe: true, label, before: `Occurrence ${operation.fromOccurrence} · position ${operation.fromOrder}`, after: `Occurrence ${operation.toOccurrence} · position ${operation.toOrder}`, details };
      }
      case 'add_preview_direction': {
        const beforeDirections = item.beforeDocument.previewDirections ?? [];
        const afterDirections = item.afterDocument.previewDirections ?? [];
        const alreadyPresent = beforeDirections.some((direction) => direction.previewSetId === operation.previewSetId && direction.candidateId === operation.candidateId && direction.sectionInstanceId === operation.sectionInstanceId);
        const direction = afterDirections.find((candidate) => candidate.previewSetId === operation.previewSetId && candidate.candidateId === operation.candidateId && candidate.sectionInstanceId === operation.sectionInstanceId);
        if (alreadyPresent || operation.status !== 'direction_only' || !direction || direction.sourcePlanRevisionId !== operation.sourcePlanRevisionId || direction.sectionDefinitionId !== operation.sectionDefinitionId || JSON.stringify(direction.keepTraits) !== JSON.stringify(operation.keepTraits) || JSON.stringify(direction.changeTraits) !== JSON.stringify(operation.changeTraits) || direction.note !== operation.note || direction.status !== 'direction_only') return emptyOperationDiff(label);
        const scopeInstance = operation.sectionInstanceId ? instanceFor(item.afterDocument, operation.sectionInstanceId) : null;
        if (operation.sectionInstanceId && (!scopeInstance || scopeInstance.sectionDefinitionId !== operation.sectionDefinitionId)) return emptyOperationDiff(label);
        const scope = scopeInstance
          ? `${definitionName(item.afterDocument, scopeInstance.sectionDefinitionId)} · occurrence ${scopeInstance.occurrence}`
          : 'Whole Song';
        const keep = operation.keepTraits.map(previewTraitLabel).join(', ') || 'None';
        const change = operation.changeTraits.map(previewTraitLabel).join(', ') || 'None';
        const after = `${operation.candidateSlot} · ${scope} · keep: ${keep} · change: ${change}${operation.note ? ` · direction note: ${operation.note}` : ''}`;
        const details = [`PreviewSet ID · ${operation.previewSetId}`, `Candidate ID · ${operation.candidateId}`, `Source Plan revision ID · ${operation.sourcePlanRevisionId}`, `Section definition ID · ${operation.sectionDefinitionId}`, `Direction status · ${operation.status}`];
        return { safe: true, label, before: 'No direction reference', after, details };
      }
      case 'attach_inspiration': {
        const beforeItems = item.beforeDocument.inspirations ?? [];
        const afterItems = item.afterDocument.inspirations ?? [];
        const alreadyPresent = beforeItems.some((inspiration) => inspiration.audioRegionId === operation.audioRegionId && inspiration.role === operation.role);
        const inspiration = afterItems.find((candidate) => candidate.audioRegionId === operation.audioRegionId && candidate.role === operation.role);
        if (alreadyPresent || operation.mode !== 'reference_only' || !inspiration || inspiration.mode !== 'reference_only') return emptyOperationDiff(label);
        const role = operation.role.replaceAll('_', ' ');
        return { safe: true, label, before: 'No inspiration reference', after: `${role.charAt(0).toUpperCase()}${role.slice(1)} · reference only`, details: [`Audio Region ID · ${operation.audioRegionId}`, `Reference mode · ${operation.mode}`] };
    }
    return emptyOperationDiff('Unsupported proposal operation');
  }
  }
  function proposalOperationsAreSafe(item: CoproducerProposal) {
    if (!item.operations.length) return false;
    const keys = item.operations.map(operationKey);
    if (new Set(keys).size !== keys.length) return false;
    if (!planDocumentChangesAreCovered(item)) return false;
    return item.operations.every((operation) => getOperationDiff(item, operation).safe);
  }
  function valuesEqual(left: unknown, right: unknown) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  function stableCompositionUuid(seed: string): string {
    const constants = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const state = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const input = new TextEncoder().encode(String(seed));
    const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLength);
    padded.set(input); padded[input.length] = 0x80;
    const bitLength = BigInt(input.length) * 8n;
    for (let index = 0; index < 8; index += 1) padded[paddedLength - 1 - index] = Number((bitLength >> BigInt(index * 8)) & 0xffn);
    const view = new DataView(padded.buffer);
    const rotate = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));
    for (let offset = 0; offset < paddedLength; offset += 64) {
      const words = new Array<number>(64);
      for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4, false);
      for (let index = 16; index < 64; index += 1) {
        const x = words[index - 15], y = words[index - 2];
        const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let index = 0; index < 64; index += 1) {
        const upper1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choice = (e & f) ^ (~e & g);
        const temp1 = (h + upper1 + choice + constants[index] + words[index]) >>> 0;
        const upper0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (upper0 + majority) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      state[0] = (state[0] + a) >>> 0; state[1] = (state[1] + b) >>> 0;
      state[2] = (state[2] + c) >>> 0; state[3] = (state[3] + d) >>> 0;
      state[4] = (state[4] + e) >>> 0; state[5] = (state[5] + f) >>> 0;
      state[6] = (state[6] + g) >>> 0; state[7] = (state[7] + h) >>> 0;
    }
    const bytes = new Uint8Array(16);
    for (let index = 0; index < 4; index += 1) {
      bytes[index * 4] = state[index] >>> 24; bytes[index * 4 + 1] = state[index] >>> 16;
      bytes[index * 4 + 2] = state[index] >>> 8; bytes[index * 4 + 3] = state[index];
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x50; bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function midiPitchLabel(midi: number) {
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) return `MIDI ${midi}`;
    const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    return `${names[midi % 12]}${Math.floor(midi / 12) - 1} (MIDI ${midi})`;
  }
  type CompositionScoreBarEvent = {
    raw: string;
    kind: 'note' | 'rest' | 'chord' | 'directive';
    start16th: number;
    duration16ths: number;
    tie: boolean;
    midi?: number;
    midis?: number[];
    decoration?: string;
  };
  function compositionHarmonyEventId(index: number, chord: SongPlanCompositionV1['harmony'][number]): string {
    return stableCompositionUuid(`composition:harmony:${index}:${chord.firstBar}:${chord.barCount}:${chord.start16th ?? 0}:${chord.duration16ths ?? 16}`);
  }
  function compositionKeyAccidentals(key: string): Record<string, number> | null {
    const match = key.match(/^([A-G])([#b]?)(m)?$/i);
    if (!match) return null;
    const tonic = `${match[1].toUpperCase()}${match[2] ?? ''}`;
    const major: Record<string, Record<string, number>> = {
      C: {}, G: { F: 1 }, D: { F: 1, C: 1 }, A: { F: 1, C: 1, G: 1 }, E: { F: 1, C: 1, G: 1, D: 1 },
      B: { F: 1, C: 1, G: 1, D: 1, A: 1 }, 'F#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1 },
      'C#': { F: 1, C: 1, G: 1, D: 1, A: 1, E: 1, B: 1 }, F: { B: -1 }, Bb: { B: -1, E: -1 },
      Eb: { B: -1, E: -1, A: -1 }, Ab: { B: -1, E: -1, A: -1, D: -1 },
      Db: { B: -1, E: -1, A: -1, D: -1, G: -1 }, Gb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1 },
      Cb: { B: -1, E: -1, A: -1, D: -1, G: -1, C: -1, F: -1 }
    };
    const minorToRelativeMajor: Record<string, string> = {
      Am: 'C', Em: 'G', Bm: 'D', 'F#m': 'A', 'C#m': 'E', 'G#m': 'B', 'D#m': 'F#', 'A#m': 'C#',
      Dm: 'F', Gm: 'Bb', Cm: 'Eb', Fm: 'Ab', Bbm: 'Db', Ebm: 'Gb', Abm: 'Cb'
    };
    const signatureKey = match[3] ? minorToRelativeMajor[`${tonic}m`] : tonic;
    return signatureKey && major[signatureKey] ? major[signatureKey] : null;
  }
  function compositionAbcDuration(value: string): number | null {
    const match = value.match(/^(\d*)(?:\/(\d*))?$/);
    if (!match) return null;
    const numerator = match[1] ? Number(match[1]) : 1;
    const denominator = value.includes('/') ? (match[2] ? Number(match[2]) : 2) : 1;
    const duration = numerator / denominator;
    return Number.isInteger(duration) && duration > 0 ? duration : null;
  }
  function compositionChordMidis(value: string, accidentals: Record<string, number>, accidentalState: Map<string, number>): number[] | null {
    const notePattern = /(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)/g;
    const midis: number[] = [];
    let cursor = 0;
    for (const note of value.matchAll(notePattern)) {
      if (note.index !== cursor) return null;
      const accidental = note[1] ?? '';
      const name = note[2].toUpperCase();
      const offset = accidental === '^' ? 1 : accidental === '^^' ? 2 : accidental === '_' ? -1 : accidental === '__' ? -2 : accidental === '=' ? 0
        : accidentalState.has(name) ? accidentalState.get(name)! : (accidentals[name] ?? 0);
      if (accidental) accidentalState.set(name, offset);
      const octave = (note[2] === note[2].toLowerCase() ? 5 : 4) - (note[3].match(/,/g) ?? []).length + (note[3].match(/'/g) ?? []).length;
      const naturalMidi = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[name as 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'];
      midis.push((octave + 1) * 12 + naturalMidi + offset);
      cursor += note[0].length;
    }
    return midis.length && cursor === value.length ? midis : null;
  }
  function compositionScoreBarEvents(value: string, key: string): CompositionScoreBarEvent[] | null {
    const accidentals = compositionKeyAccidentals(key);
    if (!accidentals) return null;
    const events: CompositionScoreBarEvent[] = [];
    const accidentalState = new Map<string, number>();
    let start16th = 0;
    for (const match of value.matchAll(/\S+/g)) {
      const raw = match[0];
      if (/^\[Q:\d+\/\d+=\d+\]$/.test(raw)) {
        events.push({ raw, kind: 'directive', start16th, duration16ths: 0, tie: false });
        continue;
      }
      const chord = raw.match(/^([.]*)\[([^\]]+)\](\d*(?:\/\d*)?)([-~]?)$/);
      if (chord) {
        const duration16ths = compositionAbcDuration(chord[3]);
        const midis = compositionChordMidis(chord[2], accidentals, accidentalState);
        if (duration16ths == null || !midis) return null;
        events.push({ raw, kind: 'chord', start16th, duration16ths, tie: !!chord[4], midis, decoration: chord[1] });
        start16th += duration16ths;
        continue;
      }
      const rest = raw.match(/^(?:z|x)(\d*(?:\/\d*)?)([-~]?)$/);
      if (rest) {
        const duration16ths = compositionAbcDuration(rest[1]);
        if (duration16ths == null) return null;
        events.push({ raw, kind: 'rest', start16th, duration16ths, tie: !!rest[2] });
        start16th += duration16ths;
        continue;
      }
      const note = raw.match(/^([.]*)((?:\^{1,2}|_{1,2}|=)?)([A-Ga-g])([,']*)(\d*(?:\/\d*)?)([-~]?)$/);
      if (!note) return null;
      const duration16ths = compositionAbcDuration(note[5]);
      if (duration16ths == null) return null;
      const name = note[3].toUpperCase();
      const accidental = note[2];
      const offset = accidental === '^' ? 1 : accidental === '^^' ? 2 : accidental === '_' ? -1 : accidental === '__' ? -2 : accidental === '=' ? 0
        : accidentalState.has(name) ? accidentalState.get(name)! : (accidentals[name] ?? 0);
      if (accidental) accidentalState.set(name, offset);
      const octave = (note[3] === note[3].toLowerCase() ? 5 : 4) - (note[4].match(/,/g) ?? []).length + (note[4].match(/'/g) ?? []).length;
      const naturalMidi = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[name as 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'];
      events.push({ raw, kind: 'note', start16th, duration16ths, tie: !!note[6], midi: (octave + 1) * 12 + naturalMidi + offset, decoration: note[1] });
      start16th += duration16ths;
    }
    return events;
  }
  function compositionHarmonyBarsMatch(
    before: NonNullable<SongPlanDocument['composition']>,
    after: NonNullable<SongPlanDocument['composition']>,
    changesByBar: Map<number, { start16th: number; duration16ths: number; beforeMidi: number[]; afterMidi: number[] }[]>
  ) {
    if (before.schemaVersion !== 1 || after.schemaVersion !== 1) return false;
    const beforeTrack = before.score?.tracks.filter(track => track.id === 'harmony') ?? [];
    const afterTrack = after.score?.tracks.filter(track => track.id === 'harmony') ?? [];
    if (beforeTrack.length !== 1 || afterTrack.length !== 1) return false;
    for (const [bar, changes] of changesByBar) {
      const beforeEvents = compositionScoreBarEvents(beforeTrack[0].bars[bar - 1] ?? '', before.key);
      const afterEvents = compositionScoreBarEvents(afterTrack[0].bars[bar - 1] ?? '', after.key);
      if (!beforeEvents || !afterEvents || beforeEvents.length !== afterEvents.length) return false;
      const expected = new Map(changes.map(change => [change.start16th, change]));
      if (expected.size !== changes.length) return false;
      const found = new Set<number>();
      for (let index = 0; index < beforeEvents.length; index += 1) {
        const prior = beforeEvents[index];
        const next = afterEvents[index];
        if (prior.kind !== next.kind || prior.start16th !== next.start16th || prior.duration16ths !== next.duration16ths || prior.tie !== next.tie) return false;
        const receipt = prior.kind === 'chord' ? expected.get(prior.start16th) : undefined;
        if (!receipt) {
          if (!valuesEqual(prior, next)) return false;
          continue;
        }
        if (prior.kind !== 'chord' || next.kind !== 'chord' || prior.duration16ths !== receipt.duration16ths
            || !valuesEqual(prior.midis, receipt.beforeMidi) || !valuesEqual(next.midis, receipt.afterMidi)
            || prior.tie || next.tie || prior.decoration !== next.decoration) return false;
        found.add(prior.start16th);
      }
      if (found.size !== expected.size) return false;
    }
    return true;
  }
  function compositionEditIsCovered(item: CoproducerProposal, operation: Extract<CoproducerOperation, { type: 'edit_upper_acoustic_pitches' }>) {
    const before = item.beforeDocument.composition;
    const after = item.afterDocument.composition;
    if (!before || !after || before.schemaVersion !== 1 || after.schemaVersion !== 1 || item.operations.length !== 1 || operation.basePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
        || !/^[a-f0-9]{64}$/.test(operation.baseCompositionSha256)
        || !/^[a-f0-9]{64}$/.test(operation.contextSnapshotSha256)
        || !Number.isSafeInteger(operation.firstBar) || !Number.isSafeInteger(operation.barCount) || operation.barCount < 1
        || !Array.isArray(operation.changes) || operation.changes.length < 1 || operation.changes.length > 128) return false;
    const section = before.sections.find(value => value.sectionInstanceId === operation.sectionInstanceId);
    if (!section || operation.firstBar < section.firstBar || operation.firstBar + operation.barCount - 1 > section.firstBar + section.barCount - 1) return false;
    const eventIds = new Set<string>();
    for (const change of operation.changes) {
      if (!/^[0-9a-f-]{36}$/i.test(change.eventId) || eventIds.has(change.eventId.toLowerCase())
          || !/^ac_/.test(change.voiceId) || ['ac_low', 'ac_mid'].includes(change.voiceId)
          || change.globalBar < operation.firstBar || change.globalBar > operation.firstBar + operation.barCount - 1
          || !Number.isInteger(change.start16th) || change.start16th < 0 || change.start16th > 15
          || !Number.isInteger(change.duration16ths) || change.duration16ths < 1 || change.start16th + change.duration16ths > 16
          || !Number.isInteger(change.beforeMidi) || !Number.isInteger(change.afterMidi) || change.beforeMidi === change.afterMidi) return false;
      eventIds.add(change.eventId.toLowerCase());
    }
    const provenance = after.score?.editProvenance.find(entry => entry.requestMessageId === operation.requestMessageId);
    if (!provenance || provenance.applicationState !== 'proposal' || provenance.proposalId !== null || provenance.appliedPlanRevisionId !== null
        || provenance.basePlanRevisionId !== operation.basePlanRevisionId || provenance.baseCompositionSha256 !== operation.baseCompositionSha256
        || provenance.sectionInstanceId !== operation.sectionInstanceId || provenance.firstBar !== operation.firstBar
        || provenance.barCount !== operation.barCount || !valuesEqual(provenance.eventIds, operation.changes.map(change => change.eventId))) return false;
    if (before.reviewState !== after.reviewState || before.reviewState !== 'review_required'
        || before.sourceIntegrity.planRevisionId !== after.sourceIntegrity.planRevisionId
        || before.sourceIntegrity.canonicalDocumentSha256 !== after.sourceIntegrity.canonicalDocumentSha256
        || before.rendererExport.abc !== after.rendererExport.abc) return false;
    const protectedComposition = (value: SongPlanCompositionV1) => {
      const copy = structuredClone(value) as unknown as Record<string, unknown>;
      delete copy.score;
      delete copy.rehearsal;
      copy.harmony = value.harmony.map(item => {
        const chord = { ...item };
        delete chord.voicingMidi;
        return chord;
      });
      return copy;
    };
    if (!valuesEqual(protectedComposition(before), protectedComposition(after))) return false;
    const selectedTuneBefore = before.rehearsal.sectionTunes.find(value => value.sectionInstanceId === operation.sectionInstanceId);
    const selectedTuneAfter = after.rehearsal.sectionTunes.find(value => value.sectionInstanceId === operation.sectionInstanceId);
    if (!selectedTuneBefore || !selectedTuneAfter || selectedTuneBefore.sha256 === selectedTuneAfter.sha256
        || before.rehearsal.sha256 === after.rehearsal.sha256) return false;
    if (operation.transitionId) {
      const transitionBefore = before.rehearsal.transitions.find(value => value.id === operation.transitionId);
      const transitionAfter = after.rehearsal.transitions.find(value => value.id === operation.transitionId);
      if (!transitionBefore || !transitionAfter || transitionBefore.sha256 === transitionAfter.sha256) return false;
    }
    const expectedVoicings = new Map(operation.voicingChanges.map(change => [change.firstBar, change]));
    let changedVoicings = 0;
    for (let index = 0; index < before.harmony.length; index += 1) {
      const prior = before.harmony[index];
      const next = after.harmony[index];
      if (valuesEqual(prior.voicingMidi ?? null, next?.voicingMidi ?? null)) continue;
      changedVoicings += 1;
      const receipt = expectedVoicings.get(prior.firstBar);
      if (!receipt || receipt.symbol !== prior.symbol || !valuesEqual(receipt.beforeMidi, prior.voicingMidi ?? [])
          || !valuesEqual(receipt.afterMidi, next?.voicingMidi ?? [])) return false;
    }
    if (changedVoicings !== expectedVoicings.size) return false;
    const requiredPreserved = ['note count', 'rest pattern', 'onsets', 'durations', 'ties', 'low acoustic voice', 'bass movement', 'tempo map', 'meter', 'harmony symbols and bass notes', 'shared motifs and placements', 'neighboring refrain', 'all other voices and bars'];
    return requiredPreserved.every(value => operation.preserved.includes(value));
  }
  function initialCompositionIsCovered(item: CoproducerProposal, operation: Extract<CoproducerOperation, { type: 'draft_song_composition' }>) {
    const before = item.beforeDocument;
    const after = item.afterDocument;
    const composition = after.composition;
    if (item.operations.length !== 1 || before.schemaVersion !== 1 || before.composition || before.sectionDefinitions.length || before.sectionInstances.length
        || before.notes !== '' || before.conversationDraft || !composition || composition.schemaVersion !== 1 || after.schemaVersion !== 2
        || operation.basePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
        || !/^[a-f0-9]{64}$/i.test(operation.baseDocumentSha256) || !/^[a-f0-9]{64}$/i.test(operation.compositionSha256)
        || operation.disposition !== 'proposal_open' || composition.reviewState !== 'review_required'
        || composition.sourcePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
        || composition.sourceIntegrity.planRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
        || composition.sourceIntegrity.canonicalDocumentSha256 !== operation.baseDocumentSha256
        || composition.barCount !== operation.barCount || composition.key !== operation.key
        || composition.meter.numerator !== operation.meter.numerator || composition.meter.denominator !== operation.meter.denominator
        || composition.harmony.length !== operation.harmonyEventCount || composition.harmony.length < 1
        || !valuesEqual(after.sectionDefinitions.map(value => value.id), operation.sectionDefinitionIds)
        || !valuesEqual(after.sectionInstances.map(value => value.id), operation.sectionInstanceIds)
        || !valuesEqual(composition.motifs.map(value => value.id), operation.motifIds)
        || !composition.motifs.length || composition.roles.some(role => role.state !== 'composed')
        || composition.motifs.some(motif => motif.sourceStatus !== 'draft_choice' || motif.events.some(event => event.sourceStatus !== 'draft_choice'))
        || composition.harmony.some(chord => chord.sourceStatus !== 'draft_choice')
        || composition.provenance.at(-1)?.confidence !== 'unverified' || composition.score?.editProvenance.length !== 0
        || after.sectionDefinitions.some(section => section.status !== 'open' || section.preserveState !== 'open' || section.lyricsState !== 'open' || section.lyricsText != null)
        || after.sectionInstances.some(instance => instance.preserveMelody === true)
        || operation.eventCount < composition.barCount || operation.eventCount > 1024
        || composition.rendererExport.status !== 'blocked' || !composition.score
        || composition.score.tracks.length < 1 || composition.score.tracks.some(track => track.bars.length !== composition.barCount)) return false;
    const beforeOther = structuredClone(before) as unknown as Record<string, unknown>;
    const afterOther = structuredClone(after) as unknown as Record<string, unknown>;
    for (const document of [beforeOther, afterOther]) {
      document.schemaVersion = 1;
      document.sectionDefinitions = [];
      document.sectionInstances = [];
      delete document.composition;
    }
    return valuesEqual(beforeOther, afterOther);
  }
  function boundedCompositionIsCovered(item: CoproducerProposal) {
    const operations = item.operations.filter(isBoundedCompositionOperation);
    const beforeDocument = item.beforeDocument;
    const afterDocument = item.afterDocument;
    const before = beforeDocument.composition;
    const after = afterDocument.composition;
    if (!operations.length || operations.length !== item.operations.length || beforeDocument.schemaVersion !== afterDocument.schemaVersion || !before || !after || before.schemaVersion !== 1 || after.schemaVersion !== 1
        || before.reviewState !== 'review_required' || after.reviewState !== 'review_required'
        || before.sourceIntegrity.canonicalDocumentSha256 !== after.sourceIntegrity.canonicalDocumentSha256
        || before.sourceIntegrity.planRevisionId !== after.sourceIntegrity.planRevisionId
        || before.rendererExport.abc !== after.rendererExport.abc
        || before.key !== after.key || !valuesEqual(before.meter, after.meter)
        || !valuesEqual(before.tempoMap, after.tempoMap) || !valuesEqual(before.sections, after.sections)
        || !valuesEqual(before.placements, after.placements) || !valuesEqual(before.roles, after.roles)) return false;
    const sections = new Map(before.sections.map(section => [section.sectionInstanceId, section]));
    const occupiedPartBars = new Set<string>();
    const selectedPhraseIds = new Set<string>();
    const allowedTrackBars = new Set<string>();
    const changedEventIds = new Set<string>();
    const harmonyEventIds = new Set<string>();
    const harmonyScoreChangesByBar = new Map<number, { start16th: number; duration16ths: number; beforeMidi: number[]; afterMidi: number[] }[]>();
    const expectedHarmony = structuredClone(before.harmony);
    const requestMessageId = operations[0].requestMessageId;
    const basePlanRevisionId = operations[0].basePlanRevisionId;
    const baseCompositionSha256 = operations[0].baseCompositionSha256;
    for (const operation of operations) {
      const section = sections.get(operation.sectionInstanceId);
      if (operation.basePlanRevisionId.toLowerCase() !== item.baseRevisionId.toLowerCase()
          || operation.basePlanRevisionId !== basePlanRevisionId || operation.baseCompositionSha256 !== baseCompositionSha256
          || operation.requestMessageId !== requestMessageId
          || !/^[a-f0-9]{64}$/i.test(operation.baseCompositionSha256) || !/^[a-f0-9]{64}$/i.test(operation.selectionSha256)
          || !Number.isSafeInteger(operation.firstBar) || !Number.isSafeInteger(operation.barCount) || operation.barCount < 1
          || !Array.isArray(operation.changedEventIds) || !operation.changedEventIds.length
          || new Set(operation.changedEventIds.map(id => id.toLowerCase())).size !== operation.changedEventIds.length
          || !section || operation.firstBar < section.firstBar
          || operation.firstBar + operation.barCount - 1 > section.firstBar + section.barCount - 1) return false;
      for (const id of operation.changedEventIds) changedEventIds.add(id);
      if ('partId' in operation) {
        if (!section.roles.includes(operation.role) || !section.motifIds.includes(operation.phraseId)
            || !operation.eventIds.length || operation.changedEventIds.some(id => !operation.eventIds.some(sourceId => sourceId.toLowerCase() === id.toLowerCase()))
            || !operation.changes.length || operation.changes.some(event => event.bar < operation.firstBar || event.bar >= operation.firstBar + operation.barCount
              || event.start16th < 0 || event.duration16ths < 1 || event.start16th + event.duration16ths > 16
              || (event.kind === 'note' && !Number.isInteger(event.midi)) || (event.kind === 'rest' && event.midi != null))) return false;
        selectedPhraseIds.add(operation.phraseId);
        for (let bar = operation.firstBar; bar < operation.firstBar + operation.barCount; bar += 1) {
          const key = `${operation.partId}:${bar}`;
          if (occupiedPartBars.has(key)) return false;
          occupiedPartBars.add(key);
          allowedTrackBars.add(key);
        }
      } else {
        if (!operation.harmonyChanges.length || operation.harmonyChanges.length !== operation.changedEventIds.length
            || !valuesEqual(operation.harmonyChanges.map(change => change.eventId.toLowerCase()).sort(), operation.changedEventIds.map(id => id.toLowerCase()).sort())) return false;
        for (const change of operation.harmonyChanges) {
          if (!Number.isSafeInteger(change.firstBar) || change.firstBar < operation.firstBar
              || change.firstBar >= operation.firstBar + operation.barCount || harmonyEventIds.has(change.eventId.toLowerCase())) return false;
          if (operation.type === 'change_composition_harmony' && change.before.symbol === change.after.symbol) return false;
          if (operation.type === 'change_composition_voicing' && change.before.symbol !== change.after.symbol) return false;
          if ((change.before.bassMidi ?? null) !== (change.after.bassMidi ?? null)
              || !Array.isArray(change.before.voicingMidi) || !Array.isArray(change.after.voicingMidi)
              || valuesEqual(change.before.voicingMidi, change.after.voicingMidi)) return false;
          const index = before.harmony.findIndex((chord, chordIndex) => compositionHarmonyEventId(chordIndex, chord).toLowerCase() === change.eventId.toLowerCase());
          const chord = before.harmony[index];
          if (index < 0 || !chord || chord.firstBar !== change.firstBar || chord.barCount !== 1 || chord.role !== 'harmony'
              || !valuesEqual({ symbol: chord.symbol, bassMidi: chord.bassMidi ?? null, voicingMidi: chord.voicingMidi ?? null },
                { symbol: change.before.symbol, bassMidi: change.before.bassMidi ?? null, voicingMidi: change.before.voicingMidi ?? null })) return false;
          const start16th = chord.start16th ?? 0;
          const duration16ths = chord.duration16ths ?? 16;
          const barChanges = harmonyScoreChangesByBar.get(change.firstBar) ?? [];
          if (barChanges.some(item => item.start16th === start16th)) return false;
          barChanges.push({ start16th, duration16ths, beforeMidi: [...change.before.voicingMidi], afterMidi: [...change.after.voicingMidi] });
          harmonyScoreChangesByBar.set(change.firstBar, barChanges);
          allowedTrackBars.add(`harmony:${change.firstBar}`);
          harmonyEventIds.add(change.eventId.toLowerCase());
          expectedHarmony[index].symbol = change.after.symbol;
          if (change.after.bassMidi == null) delete expectedHarmony[index].bassMidi; else expectedHarmony[index].bassMidi = change.after.bassMidi;
          if (change.after.voicingMidi == null) delete expectedHarmony[index].voicingMidi; else expectedHarmony[index].voicingMidi = [...change.after.voicingMidi];
        }
      }
    }
    const beforeOther = structuredClone(beforeDocument) as unknown as Record<string, unknown>;
    const afterOther = structuredClone(afterDocument) as unknown as Record<string, unknown>;
    delete beforeOther.composition; delete afterOther.composition;
    if (!valuesEqual(beforeOther, afterOther)) return false;
    const provenance = after.score?.editProvenance.at(-1);
    if (!provenance || provenance.applicationState !== 'proposal' || provenance.proposalId !== null || provenance.appliedPlanRevisionId !== null
        || provenance.requestMessageId !== requestMessageId || provenance.basePlanRevisionId !== basePlanRevisionId
        || provenance.baseCompositionSha256 !== baseCompositionSha256
        || operations.some(operation => provenance.sectionInstanceId !== operation.sectionInstanceId
          || operation.firstBar < provenance.firstBar
          || operation.firstBar + operation.barCount > provenance.firstBar + provenance.barCount)
        || !valuesEqual(provenance.eventIds, [...changedEventIds])
        || (before.score?.editProvenance.length ?? 0) + 1 !== after.score?.editProvenance.length
        || !valuesEqual(before.score?.editProvenance ?? [], after.score?.editProvenance.slice(0, -1) ?? [])) return false;
    const beforeTracks = before.score?.tracks ?? [];
    const afterTracks = after.score?.tracks ?? [];
    if (!beforeTracks.length || !valuesEqual(beforeTracks.map(track => track.id), afterTracks.map(track => track.id))) return false;
    let changedPartBars = 0;
    const changedHarmonyBars = new Set<number>();
    for (const track of beforeTracks) {
      const updated = afterTracks.find(candidate => candidate.id === track.id);
      if (!updated || track.declaration !== updated.declaration || track.bars.length !== updated.bars.length) return false;
      for (let index = 0; index < track.bars.length; index += 1) {
        const changed = track.bars[index] !== updated.bars[index];
        if (changed && !allowedTrackBars.has(`${track.id}:${index + 1}`)) return false;
        if (changed && track.id === 'harmony') changedHarmonyBars.add(index + 1);
        else if (changed) changedPartBars += 1;
      }
    }
    const partOperations = operations.filter((operation): operation is Extract<BoundedCompositionOperation, { type: 'replace_composition_phrase' | 'change_composition_rhythm' | 'replace_instrument_role_phrase' }> => 'partId' in operation);
    if (partOperations.length && (!changedPartBars || before.rehearsal.sha256 === after.rehearsal.sha256)) return false;
    const beforeMotifs = new Map(before.motifs.map(motif => [motif.id, motif]));
    const afterMotifs = new Map(after.motifs.map(motif => [motif.id, motif]));
    if (beforeMotifs.size !== afterMotifs.size
        || [...beforeMotifs].some(([id, motif]) => !afterMotifs.has(id)
          || (selectedPhraseIds.has(id) ? valuesEqual(motif, afterMotifs.get(id)) : !valuesEqual(motif, afterMotifs.get(id))))) return false;
    const harmonyOperations = operations.filter((operation): operation is Extract<BoundedCompositionOperation, { type: 'change_composition_harmony' | 'change_composition_voicing' }> => !('partId' in operation));
    if (!valuesEqual(expectedHarmony, after.harmony)) return false;
    const expectedHarmonyChanges = harmonyOperations.flatMap(operation => operation.harmonyChanges);
    const changesByBar = new Map<number, typeof expectedHarmonyChanges>();
    for (const change of expectedHarmonyChanges) changesByBar.set(change.firstBar, [...(changesByBar.get(change.firstBar) ?? []), change]);
    let actualChanges = 0;
    for (let index = 0; index < before.harmony.length; index += 1) {
      const previous = before.harmony[index];
      const updated = after.harmony[index];
      if (!updated) return false;
      const changed = !valuesEqual({ symbol: previous.symbol, bassMidi: previous.bassMidi ?? null, voicingMidi: previous.voicingMidi ?? null }, { symbol: updated.symbol, bassMidi: updated.bassMidi ?? null, voicingMidi: updated.voicingMidi ?? null });
      if (!changed) continue;
      const receipts = changesByBar.get(previous.firstBar) ?? [];
      const receiptIndex = receipts.findIndex(receipt => valuesEqual(receipt.before, { symbol: previous.symbol, bassMidi: previous.bassMidi ?? null, voicingMidi: previous.voicingMidi ?? null })
        && valuesEqual(receipt.after, { symbol: updated.symbol, bassMidi: updated.bassMidi ?? null, voicingMidi: updated.voicingMidi ?? null }));
      if (receiptIndex < 0) return false;
      receipts.splice(receiptIndex, 1);
      actualChanges += 1;
    }
    if (actualChanges !== expectedHarmonyChanges.length || [...changesByBar.values()].some(receipts => receipts.length !== 0)) return false;
    const expectedHarmonyBars = new Set(harmonyScoreChangesByBar.keys());
    if (expectedHarmonyBars.size !== changedHarmonyBars.size || [...expectedHarmonyBars].some(bar => !changedHarmonyBars.has(bar))) return false;
    if (harmonyOperations.length) {
      if (!compositionHarmonyBarsMatch(before, after, harmonyScoreChangesByBar)
          || before.rehearsal.abc === after.rehearsal.abc || before.rehearsal.sha256 === after.rehearsal.sha256) return false;
      for (const operation of harmonyOperations) {
        const previous = before.rehearsal.sectionTunes.find(tune => tune.sectionInstanceId === operation.sectionInstanceId);
        const proposed = after.rehearsal.sectionTunes.find(tune => tune.sectionInstanceId === operation.sectionInstanceId);
        if (!previous || !proposed || previous.sha256 === proposed.sha256) return false;
      }
    } else if (!valuesEqual(before.harmony, after.harmony)) return false;
    const beforeScoreMetadata = structuredClone(before.score) as unknown as Record<string, unknown>;
    const afterScoreMetadata = structuredClone(after.score) as unknown as Record<string, unknown>;
    delete beforeScoreMetadata.tracks; delete afterScoreMetadata.tracks;
    delete beforeScoreMetadata.editProvenance; delete afterScoreMetadata.editProvenance;
    if (!valuesEqual(beforeScoreMetadata, afterScoreMetadata)) return false;
    const beforeProtected = structuredClone(before) as unknown as Record<string, unknown>;
    const afterProtected = structuredClone(after) as unknown as Record<string, unknown>;
    delete beforeProtected.score; delete afterProtected.score;
    delete beforeProtected.rehearsal; delete afterProtected.rehearsal;
    delete beforeProtected.harmony; delete afterProtected.harmony;
    if (partOperations.length) { delete beforeProtected.motifs; delete afterProtected.motifs; }
    if (!valuesEqual(beforeProtected, afterProtected)) return false;
    return true;
  }
  function compositionSectionSelected(sectionInstanceId: string) {
    if (legacyComposition(durablePlan?.currentRevision.document)?.sections.some(section => section.sectionInstanceId === sectionInstanceId)) {
      chooseCoproducerContext('section_instance', sectionInstanceId);
    }
  }
  function hasSetField(item: CoproducerProposal, kind: 'plan' | 'section_definition' | 'section_instance', id: string | null, field: string) {
    return item.operations.some((operation) => operation.type === 'set_field'
      && operation.target.kind === kind
      && operation.target.id === id
      && operation.field === field);
  }
  function performerAssignmentsAreCovered(item:CoproducerProposal){
    if(!item.operations.length||item.operations.length>32)return false;
    const expected=structuredClone(item.beforeDocument),seen=new Set<string>();
    if(expected.composition?.schemaVersion!==3)return false;
    for(const operation of item.operations){
      if(operation.type!=='assign_part_performer'||operation.baseRevisionId!==item.baseRevisionId||seen.has(operation.partId)||!expected.composition.parts.some(part=>part.id===operation.partId))return false;
      if(Object.keys(operation).some(key=>!['type','partId','profileId','profileSha256','explanation','binding','sampleRateHz','baseRevisionId'].includes(key)))return false;
      seen.add(operation.partId);
      const performance=expected.performance??{schemaVersion:1 as const,sampleRateHz:48000,partBindings:[]};
      const binding=operation.binding;
      if(!binding||binding.partId!==operation.partId||binding.profileId!==operation.profileId||binding.profileSha256!==operation.profileSha256||operation.sampleRateHz!==performance.sampleRateHz||!/^([a-f0-9]{64})$/.test(binding.profileSha256)||!/^([a-f0-9]{64})$/.test(binding.sampleManifestSha256))return false;
      if(Object.keys(binding).some(key=>!['partId','profileId','profileSha256','sampleManifestSha256','engineId','engineVersion','parameters'].includes(key)))return false;
      const previous=performance.partBindings.find(value=>value.partId===operation.partId);
      const parameters=previous?.profileSha256===operation.profileSha256&&previous?.profileId===operation.profileId?previous.parameters:{};
      if(!valuesEqual(parameters,binding.parameters))return false;
      const index=performance.partBindings.findIndex(value=>value.partId===operation.partId);
      if(index<0)performance.partBindings.push(structuredClone(binding));else performance.partBindings[index]=structuredClone(binding);
      expected.performance=performance;
    }
    return valuesEqual(expected,item.afterDocument);
  }
  function planDocumentChangesAreCovered(item: CoproducerProposal) {
    if(item.operations.some(operation=>operation.type==='assign_part_performer'))return performerAssignmentsAreCovered(item);
    if (item.operations.some(operation=>['set_outline','create_passage','revise_passage','develop_connected_song'].includes(operation.type))) return conversationProposalIsCovered(item);
    const before = item.beforeDocument;
    const after = item.afterDocument;
    const connectedPitchOperation = item.operations.find((operation): operation is Extract<CoproducerOperation, { type: 'edit_connected_song_pitches' }> => operation.type === 'edit_connected_song_pitches');
    if (connectedPitchOperation) return item.operations.length === 1 && connectedSongPitchEditIsCovered(item, connectedPitchOperation);
    const connectedRhythmOperation = item.operations.find((operation): operation is Extract<CoproducerOperation, { type: 'edit_connected_song_rhythm' }> => operation.type === 'edit_connected_song_rhythm');
    if (connectedRhythmOperation) return item.operations.length === 1 && connectedSongRhythmEditIsCovered(item, connectedRhythmOperation);
    const initialOperation = item.operations.find((operation): operation is Extract<CoproducerOperation, { type: 'draft_song_composition' }> => operation.type === 'draft_song_composition');
    if (initialOperation) return initialCompositionIsCovered(item, initialOperation);
    const boundedOperations = item.operations.filter(isBoundedCompositionOperation);
    if (boundedOperations.length) return boundedCompositionIsCovered(item);
    if (before.schemaVersion !== after.schemaVersion) return false;
    const allowedDocumentFields = ['schemaVersion', 'notes', 'sectionDefinitions', 'sectionInstances', 'previewDirections', 'inspirations', 'composition', 'conversationDraft', 'arrangement'];
    if (!valuesEqual(before.conversationDraft, after.conversationDraft)) return false;
    const documentFields = new Set([...Object.keys(before), ...Object.keys(after)]);
    if ([...documentFields].some((field) => !allowedDocumentFields.includes(field)
      && !valuesEqual((before as unknown as Record<string, unknown>)[field], (after as unknown as Record<string, unknown>)[field]))) return false;
    const compositionOperations = item.operations.filter((operation): operation is Extract<CoproducerOperation, { type: 'edit_upper_acoustic_pitches' }> => operation.type === 'edit_upper_acoustic_pitches');
    const compositionChanged = !valuesEqual(before.composition ?? null, after.composition ?? null);
    if (compositionChanged) {
      if (compositionOperations.length !== 1 || item.operations.length !== 1 || !compositionEditIsCovered(item, compositionOperations[0])) return false;
    } else if (compositionOperations.length) return false;
    if (before.notes !== after.notes && !hasSetField(item, 'plan', null, 'notes')) return false;
    if (!valuesEqual(before.sectionDefinitions.map((definition) => definition.id), after.sectionDefinitions.map((definition) => definition.id))) return false;
    const definitionEditableFields = ['musicalNotes', 'lyricsState', 'style', 'tempoBpm', 'feltPulse'];
    for (const beforeDefinition of before.sectionDefinitions) {
      const afterDefinition = definitionFor(after, beforeDefinition.id);
      if (!afterDefinition) return false;
      const immutableDefinitionFields = ['id', 'name', 'kind', 'status', 'preserveState', 'lyricsText', 'abc'];
      for (const field of immutableDefinitionFields) {
        if (!valuesEqual((beforeDefinition as unknown as Record<string, unknown>)[field], (afterDefinition as unknown as Record<string, unknown>)[field])) return false;
      }
      const definitionFields = new Set([...Object.keys(beforeDefinition), ...Object.keys(afterDefinition)]);
      for (const field of definitionFields) {
        if (!definitionEditableFields.includes(field) && !valuesEqual((beforeDefinition as unknown as Record<string, unknown>)[field], (afterDefinition as unknown as Record<string, unknown>)[field])) return false;
      }
      for (const field of definitionEditableFields) {
        const previous = (beforeDefinition as unknown as Record<string, unknown>)[field];
        const next = (afterDefinition as unknown as Record<string, unknown>)[field];
        if (!valuesEqual(previous, next) && !hasSetField(item, 'section_definition', beforeDefinition.id, field)) return false;
      }
    }
    const addOps = item.operations.filter((operation): operation is Extract<CoproducerOperation, { type: 'add_occurrence' }> => operation.type === 'add_occurrence');
    const reorderOps = item.operations.filter((operation): operation is Extract<CoproducerOperation, { type: 'reorder_occurrence' }> => operation.type === 'reorder_occurrence');
    for (const beforeInstance of before.sectionInstances) {
      const afterInstance = instanceFor(after, beforeInstance.id);
      if (!afterInstance || beforeInstance.sectionDefinitionId !== afterInstance.sectionDefinitionId || beforeInstance.lyricsText !== afterInstance.lyricsText) return false;
      const mutableInstanceFields = ['treatment', 'style', 'tempoBpm', 'feltPulse', 'order', 'occurrence', 'preserveMelody'];
      const instanceFields = new Set([...Object.keys(beforeInstance), ...Object.keys(afterInstance)]);
      for (const field of instanceFields) {
        if (!mutableInstanceFields.includes(field) && !valuesEqual((beforeInstance as unknown as Record<string, unknown>)[field], (afterInstance as unknown as Record<string, unknown>)[field])) return false;
      }
      for (const field of ['treatment', 'style', 'tempoBpm', 'feltPulse']) {
        const previous = (beforeInstance as unknown as Record<string, unknown>)[field];
        const next = (afterInstance as unknown as Record<string, unknown>)[field];
        if (!valuesEqual(previous, next) && !hasSetField(item, 'section_instance', beforeInstance.id, field)) return false;
      }
      if (!valuesEqual(beforeInstance.preserveMelody, afterInstance.preserveMelody)
        && !item.operations.some((operation) => (operation.type === 'set_field' && operation.target.kind === 'section_instance' && operation.target.id === beforeInstance.id && operation.field === 'treatment' && operation.preserveMelody === true)
          || (operation.type === 'reorder_occurrence' && operation.instanceId === beforeInstance.id && operation.preserveMelody === true))) return false;
      const sequenceChanged = beforeInstance.order !== afterInstance.order || beforeInstance.occurrence !== afterInstance.occurrence;
      if (sequenceChanged && !addOps.length && !reorderOps.length) return false;
    }
    const beforeIds = new Set(before.sectionInstances.map((instance) => instance.id));
    for (const afterInstance of after.sectionInstances) {
      if (beforeIds.has(afterInstance.id)) continue;
      const add = addOps.find((operation) => operation.instanceId === afterInstance.id);
      if (!add || afterInstance.lyricsText != null || afterInstance.style != null || afterInstance.tempoBpm != null || afterInstance.feltPulse != null) return false;
      if (Object.keys(afterInstance).some((field) => !['id', 'sectionDefinitionId', 'order', 'occurrence', 'treatment', 'preserveMelody'].includes(field))) return false;
    }
    if (after.sectionInstances.length !== before.sectionInstances.length + addOps.length) return false;
    const orderedInstances = [...after.sectionInstances].sort((left, right) => left.order - right.order);
    const counts = new Map<string, number>();
    for (let index = 0; index < orderedInstances.length; index += 1) {
      const instance = orderedInstances[index];
      const occurrence = (counts.get(instance.sectionDefinitionId) ?? 0) + 1;
      counts.set(instance.sectionDefinitionId, occurrence);
      if (instance.order !== index + 1 || instance.occurrence !== occurrence) return false;
    }
    const beforeDirections = before.previewDirections ?? [];
    const afterDirections = after.previewDirections ?? [];
    const previewOps = item.operations.filter((operation): operation is Extract<CoproducerOperation, { type: 'add_preview_direction' }> => operation.type === 'add_preview_direction');
    if (!previewOps.length && Object.prototype.hasOwnProperty.call(before, 'previewDirections') !== Object.prototype.hasOwnProperty.call(after, 'previewDirections')) return false;
    if (afterDirections.length !== beforeDirections.length + previewOps.length) return false;
    if (beforeDirections.some((direction) => !afterDirections.some((candidate) => valuesEqual(direction, candidate)))) return false;
    if (previewOps.some((operation) => !afterDirections.some((direction) => direction.previewSetId === operation.previewSetId && direction.candidateId === operation.candidateId && direction.sectionInstanceId === operation.sectionInstanceId))) return false;
    const beforeInspirations = before.inspirations ?? [];
    const afterInspirations = after.inspirations ?? [];
    const inspirationOps = item.operations.filter((operation): operation is Extract<CoproducerOperation, { type: 'attach_inspiration' }> => operation.type === 'attach_inspiration');
    if (!inspirationOps.length && Object.prototype.hasOwnProperty.call(before, 'inspirations') !== Object.prototype.hasOwnProperty.call(after, 'inspirations')) return false;
    if (afterInspirations.length !== beforeInspirations.length + inspirationOps.length) return false;
    if (beforeInspirations.some((inspiration) => !afterInspirations.some((candidate) => valuesEqual(inspiration, candidate)))) return false;
    if (inspirationOps.some((operation) => !afterInspirations.some((inspiration) => inspiration.audioRegionId === operation.audioRegionId && inspiration.role === operation.role && inspiration.mode === 'reference_only'))) return false;
    return true;
  }
  function proposalIsCurrent(item: CoproducerProposal) {
    return item.status === 'proposed' && item.songId.toLowerCase() === openedSong?.id.toLowerCase()
      && item.baseRevisionId.toLowerCase() === durablePlan?.currentRevision.id.toLowerCase();
  }
  function canKeep(item: CoproducerProposal) {
    return canKeepSuggestion({ proposal:item, songId:openedSong?.id ?? null, revisionId:durablePlan?.currentRevision.id ?? null,
      recordsReady:planStatus==='ready' && coproducerHistoryState==='ready' && !planError,
      operationsSafe:proposalOperationsAreSafe(item), originalMatchesCurrent:valuesEqual(item.beforeDocument,durablePlan?.currentRevision.document),
      busy:outlineRecoveryUncertain || outlineRecoveryRefreshing || planSaving || audioCreateWorking || !!coproducerAction, unsavedEdits:coproducerUnsavedPlanEdits });
  }
  function canDismiss(item: CoproducerProposal) {
    return canDismissSuggestion({proposal:item,songId:openedSong?.id ?? null,
      historyReady:coproducerHistoryState==='ready' && !coproducerHistoryError,busy:!!coproducerAction || planSaving || audioCreateWorking});
  }
  function proposalSection(item: CoproducerProposal) {
    const passage = item.operations.find(operation=>operation.type==='create_passage' || operation.type==='revise_passage');
    if (passage?.type==='create_passage' || passage?.type==='revise_passage') return passage.sequenceId;
    const operation = item.operations.find(operation=>operation.type==='edit_upper_acoustic_pitches');
    if (operation?.type==='edit_upper_acoustic_pitches') return operation.sectionInstanceId;
    const connectedPitch = item.operations.find(operation=>operation.type==='edit_connected_song_pitches');
    if (connectedPitch?.type==='edit_connected_song_pitches') return connectedPitch.sectionInstanceId;
    const connectedRhythm = item.operations.find(operation=>operation.type==='edit_connected_song_rhythm');
    if (connectedRhythm?.type==='edit_connected_song_rhythm') return connectedRhythm.sectionInstanceId;
    const bounded = item.operations.find(isBoundedCompositionOperation);
    if (bounded) return bounded.sectionInstanceId;
    if (item.operations.some(operation => operation.type === 'draft_song_composition')) return legacyComposition(item.afterDocument)?.sections[0]?.sectionInstanceId ?? null;
    return null;
  }
  function defaultCompositionSelection(plan: SongPlanRead | null, sectionInstanceId: string | null): CoproducerCompositionSelection | null {
    if (!plan || !sectionInstanceId) return null;
    const composition = plan.currentRevision.document.composition;
    if (composition?.schemaVersion === 3) return null;
    const section = composition?.sections.find(item => item.sectionInstanceId === sectionInstanceId);
    const instance = plan.currentRevision.document.sectionInstances.find(item => item.id === sectionInstanceId);
    if (!section || !instance) return null;
    return {
      targetKind: 'section', sectionInstanceId, occurrence: instance.occurrence,
      firstBar: section.firstBar, barCount: section.barCount,
      partId: null, role: null, eventIds: [], phraseIds: []
    };
  }
  function compositionSelectionIsCurrent(plan: SongPlanRead | null, target: CoproducerCompositionSelection): boolean {
    const composition = plan?.currentRevision.document.composition;
    if (composition?.schemaVersion === 3) return false;
    if (!composition) return false;
    const section = composition.sections.find(item => item.sectionInstanceId.toLowerCase() === target.sectionInstanceId.toLowerCase());
    const instance = plan?.currentRevision.document.sectionInstances.find(item => item.id === target.sectionInstanceId);
    if (!section || !instance || instance.occurrence !== target.occurrence
      || !Number.isInteger(target.firstBar) || !Number.isInteger(target.barCount) || target.barCount < 1
      || target.eventIds.length !== 0) return false;
    const hasExactSectionRange = target.firstBar === section.firstBar && target.barCount === section.barCount;
    if (composition.schemaVersion === 2) {
      if (target.phraseIds.length !== 0) return false;
      if (target.targetKind === 'section') return hasExactSectionRange && target.partId === null && target.role === null;
      if (target.targetKind !== 'part' || !hasExactSectionRange || target.role !== null || !target.partId) return false;
      const part = composition.parts.find(item => item.id.toLowerCase() === target.partId!.toLowerCase());
      return !!part && !!section.partIds?.some(id => id.toLowerCase() === part.id.toLowerCase())
        && composition.score.events.some(event => event.kind === 'note' && event.partId.toLowerCase() === part.id.toLowerCase()
          && event.sectionInstanceId.toLowerCase() === section.sectionInstanceId.toLowerCase()
          && event.bar >= section.firstBar && event.bar < section.firstBar + section.barCount);
    }
    if (target.partId !== null) return false;
    if (target.targetKind === 'section') {
      return hasExactSectionRange && target.role === null && target.phraseIds.length === 0;
    }
    if (target.role !== null && !(section.roles ?? []).includes(target.role)) return false;
    if (target.targetKind === 'part') {
      return hasExactSectionRange && !!target.role && target.phraseIds.length === 0;
    }
    if (target.phraseIds.length !== 1) return false;
    const phraseId = target.phraseIds[0];
    const placement = composition.placements.find(item => item.sectionInstanceId === target.sectionInstanceId
      && item.motifId === phraseId && item.firstBar === target.firstBar);
    const motif = composition.motifs.find(item => item.id === phraseId);
    if (!placement || !motif || placement.firstBar < section.firstBar || placement.firstBar >= section.firstBar + section.barCount) return false;
    const phraseBarCount = Math.min(motif.lengthBars * placement.repetitions, section.firstBar + section.barCount - placement.firstBar);
    return target.firstBar === placement.firstBar && target.barCount === phraseBarCount;
  }
  function copyCompositionSelection(target: CoproducerCompositionSelection): CoproducerCompositionSelection {
    return { ...target, eventIds: [...target.eventIds], phraseIds: [...target.phraseIds] };
  }
  function setHumanCompositionSelection(target: CoproducerCompositionSelection) {
    if (!compositionSelectionIsCurrent(durablePlan, target)) return;
    humanCompositionSelection = copyCompositionSelection(target);
    humanCompositionSelectionRevisionId = durablePlan?.currentRevision.id ?? '';
  }
  function conversationContextSnapshot(songId: string, scope: 'song' | 'selected-section', target: CoproducerCompositionSelection | null): CoproducerContext {
    // A musical target and a chosen recording are independent. Whole Song must
    // not erase the actual audio the artist asked the producer to work from.
    if (coproducerContextChosenByUser && coproducerContext && ['audio_asset', 'audio_region'].includes(coproducerContext.kind)) return {kind:coproducerContext.kind,id:coproducerContext.id};
    if (scope === 'song') return { kind: 'song', id: songId };
    if (coproducerContextChosenByUser && coproducerContext && !['song','plan_revision','section_instance'].includes(coproducerContext.kind)) return {kind:coproducerContext.kind,id:coproducerContext.id,...(coproducerContext.evaluationId?{evaluationId:coproducerContext.evaluationId}:{})};
    const selectedContext = coproducerContextIsCurrent && coproducerContext
      ? { kind: coproducerContext.kind, id: coproducerContext.id,
          ...(coproducerContext.evaluationId ? { evaluationId: coproducerContext.evaluationId } : {}) } as CoproducerContext
      : { kind: 'song' as const, id: songId };
    if (!target) return selectedContext;
    const context = coproducerContextChosenByUser
      && !['song', 'plan_revision', 'section_instance'].includes(selectedContext.kind)
      ? selectedContext
      : { kind: 'section_instance' as const, id: target.sectionInstanceId };
    return { ...context, compositionSelection: copyCompositionSelection(target) };
  }
  function currentCompositionSelectionForRequest(scope: 'song' | 'selected-section') {
    if (scope === 'song' || (coproducerContextChosenByUser && coproducerContext && !['song','plan_revision','section_instance'].includes(coproducerContext.kind))) return { target: null as CoproducerCompositionSelection | null, invalid: false };
    const sectionInstanceId = selection.kind === 'section-instance' ? selection.instanceId : null;
    const selectedTarget = humanCompositionSelectionRevisionId === durablePlan?.currentRevision.id
      && humanCompositionSelection?.sectionInstanceId === sectionInstanceId
      ? humanCompositionSelection
      : defaultCompositionSelection(durablePlan, sectionInstanceId);
    if (!selectedTarget) return { target: null as CoproducerCompositionSelection | null, invalid: false };
    return {
      target: compositionSelectionIsCurrent(durablePlan, selectedTarget) ? copyCompositionSelection(selectedTarget) : null,
      invalid: !compositionSelectionIsCurrent(durablePlan, selectedTarget)
    };
  }
  function selectHumanCompositionTarget(target: CoproducerCompositionSelection) {
    if (!compositionSelectionIsCurrent(durablePlan, target)) return;
    setHumanCompositionSelection(target);
    humanCompositionSelectionExplicit = true;
  }
  function reconcileHumanContext() {
    if (!humanWorkspace || !durablePlan || !openedSong) return;
    const instances=durablePlan.currentRevision.document.sectionInstances;
    const saved=readNavigationState();
    const pending=(coproducerHistory?.proposals ?? []).filter(item=>item.status==='proposed');
    const proposal=pending.find(item=>item.id===selectedProposalId) ?? pending[0];
    const selectedId=selection.kind==='section-instance' ? selection.instanceId : null;
    const preferred=restoreSectionId ?? (proposal ? proposalSection(proposal) : null) ?? (instances.some(item=>item.id===selectedId) ? selectedId : null);
    const instance=instances.find(item=>item.id===preferred) ?? instances[0];
    if(instance) selection={kind:'section-instance',identityId:instance.sectionDefinitionId,instanceId:instance.id};
    selectedProposalId=proposal?.id ?? null;
    if(saved.lastSongId===openedSong.id) comparisonPreferences={source:saved.comparisonSource,includeTransition:saved.includeTransition};
    writeNavigationState({lastSongId:openedSong.id,selectedSectionId:durablePlan.currentRevision.document.musicalPlan ? rationalOccurrenceId : instance?.id ?? null,selectedProposalId});
    chooseDefaultCoproducerContext(durablePlan);
  }
  function selectHumanSection(id: string) {
    humanCompositionSelectionExplicit = false;
    conversationScope='selected-section';coproducerContextChosenByUser=false;
    if(durablePlan?.currentRevision.document.musicalPlan?.occurrences.some(item=>item.id===id)){rationalOccurrenceId=id;writeNavigationState({selectedSectionId:id});return;}
    const occurrence=visibleOccurrences.find(item=>item.id===id);
    if(!occurrence) return;
    restoreSectionId=id;
    selectOccurrence(occurrence);
    selectedProposalId=coproducerProposals.find(item=>proposalSection(item)===id && item.status==='proposed')?.id ?? null;
    writeNavigationState({selectedSectionId:id,selectedProposalId});
  }
  function selectHumanProposal(id: string) { selectedProposalId=id; writeNavigationState({selectedProposalId:id}); }
  function saveComparisonPreferences(value: typeof comparisonPreferences) {
    comparisonPreferences=value;
    writeNavigationState({comparisonSource:value.source,includeTransition:value.includeTransition});
  }
  function outlineRecoveryStorageKey(songId: string): string {
    return `service-road:outline-recovery:${songId.toLowerCase()}:pending:v1`;
  }
  function readPendingOutlineRecovery(songId: string): PendingOutlineRecovery | null {
    const raw = localStorage.getItem(outlineRecoveryStorageKey(songId));
    if (!raw) return null;
    const saved = JSON.parse(raw) as PendingOutlineRecovery;
    if (saved.version !== 1 || saved.songId?.toLowerCase() !== songId.toLowerCase()
        || typeof saved.failureMessageId !== 'string' || !saved.failureMessageId
        || typeof saved.baseRevisionId !== 'string' || !saved.baseRevisionId) {
      throw new Error('The saved outline recovery could not be read. Its pending record has been retained.');
    }
    return saved;
  }
  function loadPendingOutlineRecovery(songId: string): void {
    pendingOutlineRecovery = null; outlineRecoveryError = ''; outlineRecoveryNotice = ''; recoveringOutlineId = '';
    try { pendingOutlineRecovery = readPendingOutlineRecovery(songId); }
    catch (cause) { outlineRecoveryError = errorText(cause); }
  }
  function clearPendingOutlineRecovery(saved: PendingOutlineRecovery): void {
    // Another tab may have a different recovery pending. Never clear its record.
    const stored = readPendingOutlineRecovery(saved.songId);
    if (stored?.failureMessageId === saved.failureMessageId && stored.baseRevisionId === saved.baseRevisionId) {
      localStorage.removeItem(outlineRecoveryStorageKey(saved.songId));
    }
    if (pendingOutlineRecovery?.songId === saved.songId && pendingOutlineRecovery.failureMessageId === saved.failureMessageId
        && pendingOutlineRecovery.baseRevisionId === saved.baseRevisionId) {
      pendingOutlineRecovery = stored && (stored.failureMessageId !== saved.failureMessageId || stored.baseRevisionId !== saved.baseRevisionId) ? stored : null;
    }
  }
  function reconcileOutlineRecovery(history: CoproducerHistory, songId: string): void {
    const saved = pendingOutlineRecovery;
    if (!saved || saved.songId.toLowerCase() !== songId.toLowerCase()
        || history.thread?.songId.toLowerCase() !== songId.toLowerCase()) return;
    const recovered = history.messages.find(message => message.context?.recoveryContext?.kind === 'saved_outline_recovery'
      && message.context.recoveryContext.failureMessageId.toLowerCase() === saved.failureMessageId.toLowerCase()
      && message.context.recoveryContext.baseRevisionId.toLowerCase() === saved.baseRevisionId.toLowerCase()
      && message.proposalId && history.proposals.some(proposal => proposal.id.toLowerCase() === message.proposalId?.toLowerCase()
        && proposal.songId.toLowerCase() === songId.toLowerCase() && proposal.baseRevisionId.toLowerCase() === saved.baseRevisionId.toLowerCase()));
    if (!recovered) return; // Missing eligibility alone does not prove that a write succeeded.
    try {
      clearPendingOutlineRecovery(saved); outlineRecoveryError = '';
      selectedProposalId = recovered.proposalId;
      outlineRecoveryNotice = 'The retained response has been recovered. Check the current saved plan below; recovery created no audio.';
    } catch (cause) { outlineRecoveryError = errorText(cause); }
  }
  $: outlineRecoveryReady = workspaceSource === 'durable' && !!openedSong && !!durablePlan && planStatus === 'ready'
    && coproducerHistoryState === 'ready' && !coproducerHistoryError && !planError && !outlineRecoveryError
    && !coproducerAction && !outlineRecoveryRefreshing && !planSaving && !reviewedPlanWorking && !audioCreateWorking
    && !songAudioBusy && !songAudioLoading && !songAudioInFlight && !songAudioReadPending && !songAudioError && !songAudioLocalEdits;
  $: recoverableOutlineIds = outlineRecoveryReady ? recoverableOutlines.filter(item =>
    item.baseRevisionId.toLowerCase() === durablePlan?.currentRevision.id.toLowerCase()
    && (!pendingOutlineRecovery || pendingOutlineRecovery.failureMessageId.toLowerCase() === item.failureMessageId.toLowerCase()
      && pendingOutlineRecovery.baseRevisionId.toLowerCase() === item.baseRevisionId.toLowerCase())).map(item => item.failureMessageId) : [];
  function canRecoverOutline(item: RecoverableCoproducerProposal): boolean {
    return recoverableOutlineIds.includes(item.failureMessageId)
      && recoverableOutlines.some(saved => saved.failureMessageId === item.failureMessageId && saved.baseRevisionId === item.baseRevisionId);
  }
  async function refreshOutlineRecovery(): Promise<void> {
    if (!openedSong || coproducerAction || outlineRecoveryRefreshing || planSaving || reviewedPlanWorking || audioCreateWorking || songAudioLocalEdits) return;
    const owner = openedSong.id;
    outlineRecoveryRefreshing = true;
    try {
      loadPendingOutlineRecovery(owner);
      await Promise.all([loadDurablePlan(owner), loadCoproducerHistory(owner)]);
    } finally { outlineRecoveryRefreshing = false; }
  }
  async function recoverSavedOutline(item: RecoverableCoproducerProposal): Promise<void> {
    if (coproducerAction || outlineRecoveryRefreshing || !canRecoverOutline(item) || !openedSong) return;
    const owner = openedSong.id;
    const saved: PendingOutlineRecovery = { version: 1, songId: owner, failureMessageId: item.failureMessageId, baseRevisionId: item.baseRevisionId };
    coproducerAction = 'recovering'; recoveringOutlineId = item.failureMessageId; coproducerNotice = ''; outlineRecoveryNotice = ''; outlineRecoveryError = '';
    let rejectedBeforeSave = false;
    try {
      const existing = readPendingOutlineRecovery(owner);
      if (existing && (existing.failureMessageId !== saved.failureMessageId || existing.baseRevisionId !== saved.baseRevisionId)) {
        pendingOutlineRecovery = existing;
        throw new Error('A different outline recovery is pending. Refresh saved progress before restoring another response.');
      }
      // Persist intent before dispatch so a lost response or reload cannot silently start a fresh request.
      localStorage.setItem(outlineRecoveryStorageKey(owner), JSON.stringify(saved));
      pendingOutlineRecovery = saved;
      const result = await recoverCoproducerProposal(owner, { failureMessageId: saved.failureMessageId, baseRevisionId: saved.baseRevisionId });
      if (openedSong?.id !== owner || workspaceSource !== 'durable') return;
      const recoveryMessage = result.messages.find(message => message.context?.recoveryContext?.kind === 'saved_outline_recovery'
        && message.context.recoveryContext.failureMessageId.toLowerCase() === saved.failureMessageId.toLowerCase()
        && message.context.recoveryContext.baseRevisionId.toLowerCase() === saved.baseRevisionId.toLowerCase()
        && message.proposalId?.toLowerCase() === result.proposal.id.toLowerCase());
      if (!result.recovered || !recoveryMessage || result.thread.songId.toLowerCase() !== owner.toLowerCase()
          || result.proposal.songId.toLowerCase() !== owner.toLowerCase()
          || result.proposal.baseRevisionId.toLowerCase() !== saved.baseRevisionId.toLowerCase()) {
        throw new Error('The recovery response could not be matched to this Song and saved revision.');
      }
      clearPendingOutlineRecovery(saved);
      selectedProposalId = result.proposal.id;
      outlineRecoveryNotice = result.reused
        ? result.draftSaved
          ? 'These partial plan choices are already saved in the current Song. No audio was created.'
          : 'This saved recovery already exists. The current Song was left unchanged; review its saved history for the earlier choices.'
        : result.draftSaved
          ? 'Partial plan choices saved from the retained response. Timing and unresolved choices stay open. No audio was created.'
          : 'The retained outline is available for review. It has not been applied to this Song. No audio was created.';
    } catch (cause) {
      if (openedSong?.id === owner) {
        rejectedBeforeSave = cause instanceof ControlApiError && ['invalid_coproducer_request', 'saved_outline_unavailable', 'stale_plan_revision', 'saved_outline_recovery_conflict'].includes(cause.code ?? '');
        outlineRecoveryNotice = `Recovery could not be confirmed: ${errorText(cause)} Check saved progress before deciding whether to restore again.`;
      }
    } finally {
      if (openedSong?.id === owner && workspaceSource === 'durable') {
        // Only GETs after any outcome. Never replay the provider request or retry recovery automatically.
        await Promise.all([loadDurablePlan(owner), loadCoproducerHistory(owner)]);
        // A rejection is not an all-purpose no-write guarantee: canonical Apply may have saved
        // a reviewable proposal first. History reconciliation above handles that exact outcome.
        if (rejectedBeforeSave && openedSong?.id === owner && coproducerHistoryState === 'ready' && planStatus === 'ready'
            && pendingOutlineRecovery?.failureMessageId === saved.failureMessageId) {
          try {
            clearPendingOutlineRecovery(saved);
            outlineRecoveryNotice = 'These saved choices could not be restored. The latest plan and conversation are loaded; review them before choosing another action.';
          } catch (cause) { outlineRecoveryError = errorText(cause); }
        }
        coproducerAction = ''; recoveringOutlineId = '';
      }
    }
  }
  let coproducerHistoryRequest = 0;
  async function loadCoproducerHistory(songId: string) {
    const requestId = ++coproducerHistoryRequest;
    coproducerHistoryState = 'loading';
    coproducerHistoryError = '';
    try {
      const result = await getCoproducerHistory(songId);
      if (requestId !== coproducerHistoryRequest || workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      coproducerHistory = result;
      durableProposalRequests = result.proposalRequests ?? [];
      scheduleSongAudioRefresh(songId);
      coproducerHistoryState = 'ready';
      reconcileOutlineRecovery(result, songId);
      reconcileInvalidProposalRevisions(result, songId);
      reconcileHumanContext();
    } catch (cause) {
      if (requestId !== coproducerHistoryRequest || workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      coproducerHistoryState = 'error';
      coproducerHistoryError = errorText(cause);
    }
  }
  async function reloadCoproducerHistory() {
    if (!openedSong || coproducerAction) return;
    const ownerSong = openedSong;
    takesReadState = 'loading'; takesReadError = '';
    await Promise.all([
      loadCoproducerHistory(ownerSong.id),
      refreshDurableTakes().then(() => {
        if (openedSong === ownerSong && workspaceSource === 'durable') takesReadState = 'ready';
      }).catch(cause => {
        if (openedSong === ownerSong && workspaceSource === 'durable') {
          takesReadState = 'error'; takesReadError = errorText(cause);
        }
      })
    ]);
  }
  function startConversationalSong(): boolean {
    if (!canLeaveSong()) return false;
    reviewedPlanDirty = false; reviewedPlanWorking = false; humanArrangementDirty = false; legacyArrangementDirty = false;
    window.dispatchEvent(new CustomEvent('service-road:pause-audio', { detail: { source: 'navigation' } }));
    resumeRequest += 1; planReadRequest += 1; coproducerHistoryRequest += 1;
    pendingOutlineRecovery = null; outlineRecoveryError = ''; outlineRecoveryNotice = ''; recoveringOutlineId = '';
    openedSong = null; openedProject = null; durablePlan = null; workspaceSource = 'durable';
    durableState = 'ready'; planStatus = 'not-open'; planError = ''; durableError = '';
    coproducerHistory = null; coproducerHistoryState = 'ready'; coproducerHistoryError = '';
    coproducerContext = null; coproducerContextChosenByUser = false; selection = { kind: 'none' };
    humanCompositionSelection = null; humanCompositionSelectionRevisionId = ''; humanCompositionSelectionExplicit = false;
    selectedProposalId = null; restoreSectionId = null; durableTakes = []; takesReadState = 'ready';
    newSongName = ''; conversationLyrics = ''; conversationStyle = ''; conversationReferences = ''; coproducerMessage = ''; coproducerNotice = '';
    initialPlanBrief = ''; initialPlanSongId = ''; preparingInitialPlan = false;
    newSongCreationKey = crypto.randomUUID();
    onSongCleared();
    lastOpenReference = songToOpen;
    writeNavigationState({ lastSongId: null, selectedSectionId: null, selectedProposalId: null, selectedTakeId: null });
    onTakesLoaded([]);
    return true;
  }
  async function openSourcePassage(clip: ArrangementClip): Promise<void> {
    if(!openedSong||!durablePlan||coproducerAction||registeringTakeSourceId)return;
    const owner=openedSong.id;
    if(!durablePlan.currentRevision.document.arrangement?.clips.some(item=>sameAudioId(item.id,clip.id)&&sameAudioId(item.source.assetId,clip.source.assetId)))return;
    const take=durableTakes.find(item=>sameAudioId(item.id,clip.source.takeId)&&sameAudioId(item.audio.id,clip.source.assetId));
    registeringTakeSourceId=take?.id||clip.id;takeSourceError='';
    try {
      if(take){await addTakeAudioSource(owner,take.id);handleSourceCatalogChanged(owner);}
      if(openedSong?.id!==owner)return;
      await humanSongSurface?.openSourcePassage(clip);
    } catch(cause){if(openedSong?.id===owner)takeSourceError=errorText(cause);}
    finally{if(openedSong?.id===owner)registeringTakeSourceId='';}
  }
  async function startRecordingSong(): Promise<void> {
    if (openedSong) { await humanSongSurface?.openSources(); return; }
    if (coproducerAction || planSaving) return;
    newSongCreationKey ||= crypto.randomUUID();
    coproducerAction='creating';coproducerNotice='';
    try {
      const project=(await createProject('My songs','service-road-conversation-workspace-v1')).project;
      const song=(await createSong(project.id,newSongName.trim()||'Untitled working song',`conversation:${newSongCreationKey}`)).song;
      resetSongAudio(song.id);songAudioLoadedOwner=song.id;
      openedSong=song;openedProject=project;lastOpenReference=song.id;workspaceSource='durable';durableState='ready';
      durableTakes=[];takesReadState='ready';coproducerContext={kind:'song',id:song.id};coproducerContextChosenByUser=false;
      coproducerHistory={thread:null,messages:[],proposals:[]};coproducerHistoryState='ready';
      durablePlan=(await createSongPlan(song.id)).plan;planStatus='ready';planError='';choosePlanSelection(durablePlan);
      writeNavigationState({lastSongId:song.id,selectedSectionId:null,selectedProposalId:null,selectedTakeId:null});
      onSongOpened(song);
      await humanSongSurface?.openSources();
      coproducerNotice='Your Song is saved. Add or record your source, choose its role, then describe what you want to make.';
    } catch(cause) {coproducerNotice=`The Song could not be fully opened: ${errorText(cause)}`;}
    finally {coproducerAction='';}
  }
  function clearRejectedSongAudio(cause: unknown, owner: string): void {
    const preAdmissionCodes=['invalid_idempotency_key','invalid_coproducer_request','invalid_request','coproducer_busy','provider_dispatch_disabled','song_plan_not_created','stale_plan_revision','coproducer_context_not_found','coproducer_plan_scope_not_found'];
    const verifiedSetupRejection = cause instanceof ControlApiError && cause.code === 'audio_plan_setup_unavailable'
      && cause.details?.phase === 'before_request_persistence' && cause.details.requestPersisted === false && cause.details.providerDispatched === false;
    if(cause instanceof ControlApiError && cause.code && (preAdmissionCodes.includes(cause.code) || verifiedSetupRejection) && pendingSongAudio?.songId.toLowerCase()===owner.toLowerCase()) {
      clearPendingSongAudio(owner,pendingSongAudio.idempotencyKey);songAudioUncertain=false;
    }
  }
  function reconcileTerminalSongAudioRequests(terminalRequests: SongConversationTerminalRequest[], owner: string): void {
    for (const terminal of terminalRequests) {
      if (terminal.status !== 'blocked' || !['coproducer_output_exhausted', 'coproducer_transport_not_dispatched', 'audio_plan_not_dispatched'].includes(terminal.error?.code)
          || !/^[a-f0-9]{64}$/.test(terminal.terminalEvidenceSha256 ?? '')) continue;
      serverPendingSongAudioKeys = serverPendingSongAudioKeys.filter(key => key !== terminal.idempotencyKey);
      if (pendingSongAudio?.idempotencyKey === terminal.idempotencyKey
          && sameAudioId(pendingSongAudio.input.baseRevisionId, terminal.baseRevisionId)) {
        clearPendingSongAudio(owner, terminal.idempotencyKey);
        coproducerNotice = terminal.error.code === 'audio_plan_not_dispatched' ? terminal.error.message
          : terminal.error.code === 'coproducer_transport_not_dispatched'
          ? 'The connection could not be prepared, so this request was not sent to the planner. No Song changes or recording were created.'
          : 'The planner finished at its response limit before producing a valid proposal. No Song changes or recording were created by that request.';
      }
    }
  }
  function invalidProposalRevisionStorageKey(owner: string): string {
    return `service-road:invalid-proposal-revision:${owner.toLowerCase()}:pending:v1`;
  }
  function verifiedPreDispatchFailure(item: InvalidProposalRevision): boolean {
    return item.status === 'blocked' && item.error?.code === 'coproducer_transport_not_dispatched'
      && /^[a-f0-9]{64}$/.test(item.outcomeEvidenceSha256 ?? (item.attemptNumber !== 2 ? item.terminalEvidenceSha256 ?? '' : ''));
  }
  function verifiedBudgetFailure(item: InvalidProposalRevision): boolean {
    return item.status === 'blocked' && item.error?.code === 'coproducer_output_exhausted'
      && /^[a-f0-9]{64}$/.test(item.outcomeEvidenceSha256 ?? (item.attemptNumber !== 2 ? item.terminalEvidenceSha256 ?? '' : ''));
  }
  function canStartNextInvalidProposalAttempt(item: InvalidProposalRevision): boolean {
    const next = item.nextAttempt;
    return verifiedBudgetFailure(item) && item.attemptNumber === 1 && item.maxAttempts === 2
      && item.canStartNextAttempt === true && !!next && next.attemptNumber === 2
      && sameAudioId(next.priorRevisionId, item.revisionId) && !!next.revisionId
      && !sameAudioId(next.revisionId, item.revisionId) && next.terminalEvidenceSha256 === item.terminalEvidenceSha256;
  }
  function invalidProposalBinding(item: InvalidProposalRevisionBinding): InvalidProposalRevisionBinding {
    return {failureMessageId: item.failureMessageId, requestMessageId: item.requestMessageId,
      baseRevisionId: item.baseRevisionId, sourceDocumentSha256: item.sourceDocumentSha256,
      responseSha256: item.responseSha256, revisionId: item.revisionId, attemptNumber: item.attemptNumber ?? 1,
      ...(item.statusUrl ? {statusUrl: item.statusUrl} : {}),
      ...(item.priorRevisionId ? {priorRevisionId: item.priorRevisionId} : {}),
      ...(item.terminalEvidenceSha256 ? {terminalEvidenceSha256: item.terminalEvidenceSha256} : {})};
  }
  function sameOriginalInvalidProposalBinding(a: InvalidProposalRevisionBinding, b: InvalidProposalRevisionBinding): boolean {
    return (['failureMessageId', 'requestMessageId', 'baseRevisionId'] as const).every(key => sameAudioId(a[key], b[key]))
      && a.sourceDocumentSha256 === b.sourceDocumentSha256 && a.responseSha256 === b.responseSha256;
  }
  function sameInvalidProposalBinding(a: InvalidProposalRevisionBinding, b: InvalidProposalRevisionBinding): boolean {
    return sameOriginalInvalidProposalBinding(a, b) && sameAudioId(a.revisionId, b.revisionId)
      && (a.attemptNumber ?? 1) === (b.attemptNumber ?? 1)
      && ((a.attemptNumber ?? 1) === 1 || sameAudioId(a.priorRevisionId, b.priorRevisionId)
        && a.terminalEvidenceSha256 === b.terminalEvidenceSha256);
  }
  function nextInvalidProposalBinding(item: InvalidProposalRevision): InvalidProposalRevisionBinding {
    if (!canStartNextInvalidProposalAttempt(item) || !item.nextAttempt) {
      throw new Error('A new correction needs verified terminal evidence for the previous attempt. Nothing was submitted.');
    }
    return {...invalidProposalBinding(item), ...item.nextAttempt};
  }
  function readPendingInvalidProposalRevision(owner: string): InvalidProposalRevisionBinding | null {
    const raw = localStorage.getItem(invalidProposalRevisionStorageKey(owner));
    if (!raw) return null;
    const saved = JSON.parse(raw) as InvalidProposalRevisionBinding;
    if (!saved || !['failureMessageId', 'requestMessageId', 'baseRevisionId', 'revisionId', 'sourceDocumentSha256', 'responseSha256']
      .every(key => typeof saved[key as keyof InvalidProposalRevisionBinding] === 'string' && saved[key as keyof InvalidProposalRevisionBinding])
      || ![1, 2].includes(saved.attemptNumber ?? 1)
      || saved.attemptNumber === 2 && (!saved.priorRevisionId || !/^[a-f0-9]{64}$/.test(saved.terminalEvidenceSha256 ?? ''))) {
      throw new Error('The saved correction request needs recovery. Its original binding has been retained.');
    }
    return saved;
  }
  function clearPendingInvalidProposalRevision(owner: string, binding: InvalidProposalRevisionBinding): void {
    const saved = readPendingInvalidProposalRevision(owner);
    if (saved && sameInvalidProposalBinding(saved, binding)) localStorage.removeItem(invalidProposalRevisionStorageKey(owner));
    if (pendingInvalidProposalRevision && sameInvalidProposalBinding(pendingInvalidProposalRevision, binding)) pendingInvalidProposalRevision = null;
  }
  function reconcileInvalidProposalRevisions(history: CoproducerHistory, owner: string): void {
    if (history.thread && !sameAudioId(history.thread.songId, owner)) throw new Error('Proposal history belongs to a different Song.');
    const previousStates = new Map<string, InvalidProposalRevision['status']>(invalidProposalRevisions.map(item => [item.revisionId, item.status]));
    invalidProposalRevisions = history.invalidProposalRevisions ?? [];
    pendingInvalidProposalRevision = readPendingInvalidProposalRevision(owner);
    pendingSongAudio = readPendingSongAudio(owner);
    for (const item of invalidProposalRevisions) {
      const request = history.messages.find(message => sameAudioId(message.id, item.requestMessageId) && message.role === 'user');
      const key = request?.context?.requestKey;
      if (key) {
        serverPendingSongAudioKeys = serverPendingSongAudioKeys.filter(savedKey => savedKey !== key);
        if (pendingSongAudio?.idempotencyKey === key && sameAudioId(pendingSongAudio.input.baseRevisionId, item.baseRevisionId)) {
          clearPendingSongAudio(owner, key);
        }
      }
      const matchesPending = !!pendingInvalidProposalRevision && sameInvalidProposalBinding(pendingInvalidProposalRevision, item);
      const terminalProofVerified = item.error?.code !== 'coproducer_transport_not_dispatched' || verifiedPreDispatchFailure(item);
      if (pendingInvalidProposalRevision && matchesPending && item.status !== 'available' && terminalProofVerified) {
        clearPendingInvalidProposalRevision(owner, item);
      } else if (pendingInvalidProposalRevision && (pendingInvalidProposalRevision.attemptNumber ?? 1) === 1
          && item.attemptNumber === 2 && sameOriginalInvalidProposalBinding(pendingInvalidProposalRevision, item)
          && sameAudioId(item.priorRevisionId, pendingInvalidProposalRevision.revisionId)
          && /^[a-f0-9]{64}$/.test(item.terminalEvidenceSha256 ?? '')) {
        // The successor is server-advertised only after its predecessor is
        // terminal. Clear that predecessor's local acknowledgement uncertainty.
        clearPendingInvalidProposalRevision(owner, pendingInvalidProposalRevision);
      }
      if (['blocked', 'completed'].includes(item.status) && terminalProofVerified) {
        serverPendingSongAudioKeys = serverPendingSongAudioKeys.filter(key => key !== `invalid-proposal-revision:${item.revisionId}`);
        if (invalidProposalRevisionErrorBinding && sameInvalidProposalBinding(invalidProposalRevisionErrorBinding, item)) {
          invalidProposalRevisionError = ''; invalidProposalRevisionErrorBinding = null;
        }
      }
      if (item.attemptNumber === 2 && item.priorRevisionId && /^[a-f0-9]{64}$/.test(item.terminalEvidenceSha256 ?? '')) {
        serverPendingSongAudioKeys = serverPendingSongAudioKeys.filter(key => key !== `invalid-proposal-revision:${item.priorRevisionId}`);
        if (invalidProposalRevisionErrorBinding && (invalidProposalRevisionErrorBinding.attemptNumber ?? 1) === 1
            && sameOriginalInvalidProposalBinding(invalidProposalRevisionErrorBinding, item)
            && sameAudioId(item.priorRevisionId, invalidProposalRevisionErrorBinding.revisionId)) {
          // Another tab may have admitted this successor after the predecessor's
          // lost acknowledgement. Its verified terminal proof resolves that old error.
          invalidProposalRevisionError = ''; invalidProposalRevisionErrorBinding = null;
        }
      }
      if ((verifiedBudgetFailure(item) || verifiedPreDispatchFailure(item))
          && (matchesPending || ['running', 'outcome_unknown'].includes(previousStates.get(item.revisionId) ?? '') || !coproducerNotice)) {
        coproducerNotice = verifiedPreDispatchFailure(item)
          ? 'The correction was not sent because the connection could not be prepared. No Song changes or recording were created, and no new attempt was started.'
          : 'The correction finished at its response limit. No Song changes or recording were created by that attempt.';
      } else if (item.status === 'outcome_unknown' && (matchesPending || previousStates.get(item.revisionId) === 'running')) {
        coproducerNotice = 'The correction outcome is unconfirmed. Check saved progress; no new attempt was started.';
      } else if (item.status === 'blocked' && terminalProofVerified
          && (matchesPending || ['running', 'outcome_unknown'].includes(previousStates.get(item.revisionId) ?? ''))) {
        coproducerNotice = 'The correction could not produce a safe result. Its failure is saved; no new attempt was started.';
      }
    }
    songAudioUncertain = Boolean(pendingSongAudio || serverPendingSongAudioKeys.length);
  }
  async function acceptInvalidProposalRevision(item: InvalidProposalRevision, binding: InvalidProposalRevisionBinding, owner: string): Promise<void> {
    if (!sameInvalidProposalBinding(item, binding)) throw new Error('The correction response does not match this saved request and proposal. Nothing was replayed.');
    if (!sameAudioId(openedSong?.id, owner)) return;
    if (item.error?.code === 'coproducer_transport_not_dispatched' && !verifiedPreDispatchFailure(item)) {
      throw new Error('This correction has no verified pre-dispatch receipt. Its outcome remains unconfirmed; no new attempt was sent.');
    }
    if (item.status === 'completed' && (!item.result || !sameAudioId(item.result.thread?.songId, owner))) {
      throw new Error('The completed correction has no matching saved Song result. Check saved progress.');
    }
    invalidProposalRevisions = invalidProposalRevisions.map(saved => sameAudioId(saved.failureMessageId, item.failureMessageId) ? item : saved);
    clearPendingInvalidProposalRevision(owner, item);
    if (item.status === 'completed' && item.result) {
      const originalKey = coproducerHistory?.messages.find(message => sameAudioId(message.id, item.requestMessageId))?.context?.requestKey;
      await acceptSongConversationResult(item.result, owner, originalKey ?? `revision:${item.revisionId}`);
    } else if (item.status === 'running') {
      coproducerNotice = item.attemptNumber === 2
        ? 'The final bounded correction is running with the current response limit. Your original request remains unchanged.'
        : 'The planner is correcting this saved proposal once. Your original request and response remain saved.';
    } else if (item.status === 'outcome_unknown') {
      coproducerNotice = 'The correction outcome is unconfirmed. Check saved progress; no new attempt was started.';
    } else if (verifiedPreDispatchFailure(item)) {
      coproducerNotice = 'The correction was not sent because the connection could not be prepared. No Song changes or recording were created, and no new attempt was started.';
    } else if (verifiedBudgetFailure(item)) {
      coproducerNotice = 'The correction finished at its response limit. No Song changes or recording were created by that attempt.';
    } else if (item.status === 'blocked') {
      coproducerNotice = 'The correction could not produce a safe result. Its failure is saved; no new attempt was started.';
    } else if (item.status === 'available' && item.attemptNumber === 2) {
      coproducerNotice = 'No new correction had been admitted at this status check. Refreshing did not submit one.';
    }
  }
  async function reviseSavedInvalidProposal(item: InvalidProposalRevision): Promise<void> {
    if (!openedSong || songAudioBusy || coproducerAction || !revisableInvalidProposalIds.includes(item.failureMessageId)) return;
    const owner = openedSong.id, epoch = songAudioEpoch, binding = canStartNextInvalidProposalAttempt(item)
      ? nextInvalidProposalBinding(item) : invalidProposalBinding(item);
    const current = () => epoch === songAudioEpoch && sameAudioId(openedSong?.id, owner);
    coproducerAction = 'recovering'; songAudioBusy = true; revisingInvalidProposalId = item.failureMessageId; invalidProposalRevisionError = ''; invalidProposalRevisionErrorBinding = null;
    try {
      // Each bounded attempt has a stable server identity. A successor is
      // explicit and bound to verified predecessor evidence, never a replay.
      // Persist the exact attempt before sending; reconnecting reads it only.
      localStorage.setItem(invalidProposalRevisionStorageKey(owner), JSON.stringify(binding));
      pendingInvalidProposalRevision = binding;
      const result = await reviseInvalidProposal(owner, binding);
      if (!current()) return;
      await acceptInvalidProposalRevision(result.revision, binding, owner);
    } catch (cause) {
      if (current()) { invalidProposalRevisionError = errorText(cause); invalidProposalRevisionErrorBinding = binding; }
    } finally {
      if (current()) { coproducerAction = ''; songAudioBusy = false; revisingInvalidProposalId = ''; void refreshSongAudio(owner, undefined, true); }
    }
  }
  async function refreshInvalidProposalRevision(item: InvalidProposalRevision): Promise<void> {
    if (!openedSong || songAudioBusy || songAudioLoading || coproducerAction || songAudioLocalEdits
        || planSaving || reviewedPlanWorking || audioCreateWorking || outlineRecoveryRefreshing) return;
    const owner = openedSong.id, epoch = songAudioEpoch, binding = pendingInvalidProposalRevision
      && sameOriginalInvalidProposalBinding(pendingInvalidProposalRevision, item)
      ? invalidProposalBinding(pendingInvalidProposalRevision) : invalidProposalBinding(item);
    const current = () => epoch === songAudioEpoch && sameAudioId(openedSong?.id, owner);
    coproducerAction = 'recovering'; songAudioBusy = true; revisingInvalidProposalId = item.failureMessageId; invalidProposalRevisionError = ''; invalidProposalRevisionErrorBinding = null;
    try {
      // GET never dispatches a planner correction or resubmits the music request.
      const result = await getInvalidProposalRevision(owner, binding);
      if (!current()) return;
      await acceptInvalidProposalRevision(result.revision, binding, owner);
    } catch (cause) {
      if (current()) { invalidProposalRevisionError = errorText(cause); invalidProposalRevisionErrorBinding = binding; }
    } finally {
      if (current()) { coproducerAction = ''; songAudioBusy = false; revisingInvalidProposalId = ''; void refreshSongAudio(owner, undefined, true); }
    }
  }
  function sameAudioId(a: string | null | undefined, b: string | null | undefined): boolean { return !!a && !!b && a.toLowerCase()===b.toLowerCase(); }
  function songAudioStorageKey(owner: string): string { return `service-road:song-audio:${owner.toLowerCase()}:pending:v1`; }
  function resetSongAudio(owner: string): void {
    songAudioOwner = owner; songAudioEpoch++; songAudioReadFailures = 0; songAudioReadRetryStartedAt = 0; songAudioReadRetryable = false; songAudioReadBlocked = false;
    if (songAudioTimer) clearTimeout(songAudioTimer);
    songAudioTimer = null; songAudioAction = null; songAudioActions = []; loadedMaterialCheckpointKeys = new Set(); loadedSongAudioOutputKeys = new Set(); planAuditions = null; finalizingPlanAudio = false; planAudioFinalizationPending = false;
    pendingSongAudio = null; songAudioError = ''; songAudioUncertain = false; serverPendingSongAudioKeys = [];
    durableProposalRequests = []; reconciledProposalRequests.clear();
    invalidProposalRevisions = []; pendingInvalidProposalRevision = null; revisingInvalidProposalId = ''; invalidProposalRevisionError = ''; invalidProposalRevisionErrorBinding = null;
    songAudioBusy = false; songAudioLoading = false; songAudioLoadedOwner = ''; canonicalAudioPlanReadKey = '';
  }
  function readPendingSongAudio(owner: string): PendingSongAudio | null {
    const raw = localStorage.getItem(songAudioStorageKey(owner));
    if (!raw) return null;
    const saved = JSON.parse(raw) as PendingSongAudio;
    if (saved.version !== 1 || saved.songId?.toLowerCase() !== owner.toLowerCase() || typeof saved.idempotencyKey !== 'string'
        || saved.executionIntent !== undefined && saved.executionIntent !== 'score_only' || !saved.idempotencyKey || !saved.input || typeof saved.input.message !== 'string' || typeof saved.input.baseRevisionId !== 'string') {
      throw new Error('The saved music request needs recovery. Its original data has been retained.');
    }
    return saved;
  }
  function clearPendingSongAudio(owner: string, key: string): void {
    // Clear only a response to this exact request; another tab may have a different request.
    const saved = readPendingSongAudio(owner);
    if (saved?.idempotencyKey === key) localStorage.removeItem(songAudioStorageKey(owner));
    if (pendingSongAudio?.idempotencyKey === key) pendingSongAudio = null;
  }
  function rememberSongAudio(action: SongConversationAction, owner: string, select = true, observedMarkerId?: string | null): void {
    if (action.songId.toLowerCase() !== owner.toLowerCase()) throw new Error('The returned recording belongs to a different Song.');
    action = reconcileContinuationReadback(action,observedMarkerId);
    songAudioActions = [action, ...songAudioActions.filter(item => item.id.toLowerCase() !== action.id.toLowerCase())].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    if (select) {
      songAudioAction = action;
      try { localStorage.setItem(`service-road:song-audio:${owner.toLowerCase()}:selection:v1`,action.id); } catch { /* Selection persistence is optional; musical records remain on the server. */ }
    }
    if (pendingSongAudio?.idempotencyKey === action.idempotencyKey) clearPendingSongAudio(owner, action.idempotencyKey);
  }
  function retryableSongAudioReadFailure(cause: unknown): boolean {
    if (cause instanceof ControlApiError) return [408,429,500,502,503,504].includes(cause.status)
      && !/(invalid|identity|integrity|schema|permission|forbidden|unauthorized|mismatch)/i.test(cause.code??'');
    return cause instanceof Error && (['NetworkError','TimeoutError'].includes(cause.name)
      || cause instanceof TypeError && /failed to fetch|fetch failed|network ?(?:error|request|connection)|load failed/i.test(cause.message));
  }
  function scheduleSongAudioRefresh(owner: string): void {
    if (songAudioTimer) clearTimeout(songAudioTimer);
    songAudioTimer = null;
    // An old blocked projection cannot erase an admitted continuation. Bound
    // failed readback without treating elapsed time as completion or permission.
    songAudioActions = songAudioActions.map(item => expireContinuationObservation(item));
    if (songAudioAction) songAudioAction = songAudioActions.find(item => sameAudioId(item.id,songAudioAction?.id)) ?? expireContinuationObservation(songAudioAction);
    const continuationPending = songAudioActions.some(item => continuationNeedsRead(item)
      || continuationOutstanding(item) && (item.stage!=='continuation_queued' && ['queued','running'].includes(item.status)
        || ['prepared','running'].includes(item.sourceSoundReview?.preview?.status??'')));
    const working = durableProposalRequests.some(item => !item.terminal || item.status === 'succeeded' && !reconciledProposalRequests.has(`${item.id.toLowerCase()}:succeeded`))
      || invalidProposalRevisions.some(item => item.status === 'running')
      || songAudioActions.some(item => item.stage!=='continuation_queued' && ['queued','running'].includes(item.status) || item.status==='prepared' && item.canContinue===true && !(item.kind === 'audio_plan' && item.stage === 'awaiting_choice'));
    // Reopening during a brief outage must discover the durable receipt too.
    // A bounded initial-read retry never submits or manufactures a request.
    const initialReadRetry = songAudioReadRetryable && songAudioReadPending
      && songAudioReadRetryStartedAt > 0 && Date.now()-songAudioReadRetryStartedAt < 10*60*1000;
    if (!songAudioReadBlocked && (continuationPending || !invalidProposalRevisionError && working || initialReadRetry)) {
      const delay = Math.min(30000,4000 * 2 ** Math.min(songAudioReadFailures,3));
      songAudioTimer = setTimeout(() => { songAudioTimer = null; if (!document.hidden) void refreshSongAudio(owner); else scheduleSongAudioRefresh(owner); }, delay);
    }
  }
  async function refreshSongAudio(owner = openedSong?.id ?? '', selectedId?: string, preserveError = false): Promise<void> {
    if (!owner || songAudioBusy || songAudioLoading || openedSong?.id.toLowerCase() !== owner.toLowerCase()) return;
    const epoch = songAudioEpoch;
    const current = () => epoch === songAudioEpoch && openedSong?.id.toLowerCase() === owner.toLowerCase();
    songAudioLoading = true; if (!preserveError) songAudioError = '';
    if (songAudioTimer) clearTimeout(songAudioTimer);
    songAudioTimer = null;
    try {
      pendingSongAudio = readPendingSongAudio(owner);
      const continuationReadbacks = captureContinuationReadbacks(owner);
      const [saved, history] = await Promise.all([listSongConversationActions(owner), getCoproducerHistory(owner)]);
      if (!current()) return;
      if (saved.actions.some(item => item.songId.toLowerCase() !== owner.toLowerCase())
          || history.thread && !sameAudioId(history.thread.songId, owner)) throw new Error('Recording history returned a different Song.');
      // Reconnect the exact canonical Plan without relying on recent-history
      // pagination. This is one read of a saved identity, never an execution.
      const directlyReadActionIds = new Set<string>();
      const canonicalPlanId = durablePlan?.currentRevision.document.audioPlan?.planId;
      if (canonicalPlanId && !saved.actions.some(item => sameAudioId(item.id, canonicalPlanId))) {
        canonicalAudioPlanReadKey = `${owner}:${canonicalPlanId}`;
        const linked = await getSongConversationAction(owner, canonicalPlanId);
        if (!current()) return;
        if (!sameAudioId(linked.action.songId, owner) || !sameAudioId(linked.action.id, canonicalPlanId) || linked.action.kind !== 'audio_plan') throw new Error('The saved audio Plan status does not match this Song.');
        saved.actions.push(linked.action);
        directlyReadActionIds.add(linked.action.id.toLowerCase());
      }
      const priorRevisionStates = new Map<string, InvalidProposalRevision['status']>(invalidProposalRevisions.map(item => [item.revisionId, item.status]));
      serverPendingSongAudioKeys = saved.pendingRequests.map(item => item.idempotencyKey);
      reconcileTerminalSongAudioRequests(saved.terminalRequests ?? [], owner);
      coproducerHistory = history; coproducerHistoryState = 'ready'; coproducerHistoryError = '';
      durableProposalRequests = history.proposalRequests ?? saved.proposalRequests ?? [];
      await reconcileDurableProposalRequests(owner, current, saved.actions);
      if (!current()) return;
      reconcileInvalidProposalRevisions(history, owner);
      reconcileOutlineRecovery(history, owner);
      const newlyCompleted = invalidProposalRevisions.filter(item => item.status === 'completed'
        && priorRevisionStates.get(item.revisionId) !== 'completed');
      if (newlyCompleted.length && !songAudioLocalEdits && !planSaving && !reviewedPlanWorking && !audioCreateWorking) {
        await loadDurablePlan(owner);
        if (!current()) return;
        const completed = newlyCompleted[newlyCompleted.length - 1];
        if (completed.result?.proposal) selectedProposalId = completed.result.proposal.id;
        if (completed.result?.action) {
          if (!sameAudioId(completed.result.action.songId, owner)) throw new Error('The corrected recording belongs to a different Song.');
          selectedId = completed.result.action.id;
          // The actions read may have started just before correction completion.
          // Reconcile that same saved action, without dispatching new work.
          if (!saved.actions.some(item => sameAudioId(item.id, selectedId))) saved.actions.push(completed.result.action);
        }
        coproducerNotice = 'The corrected proposal is saved. Its result and musical progress are available in this Song.';
      }
      planAuditions = saved.planAuditions;
      const finalizationKey = `service-road:plan-audio:${owner.toLowerCase()}:finalize:v1`;
      const pendingFinalizationRaw = localStorage.getItem(finalizationKey);
      planAudioFinalizationPending = Boolean(pendingFinalizationRaw);
      if (pendingFinalizationRaw) {
        const pendingFinalization = JSON.parse(pendingFinalizationRaw) as {requestId:string;baseRevisionId:string};
        const checkpoint = saved.planAuditions?.checkpoint;
        if (checkpoint && sameAudioId(checkpoint.id,pendingFinalization.requestId) && sameAudioId(checkpoint.sourceRevisionId,pendingFinalization.baseRevisionId)
            && localStorage.getItem(finalizationKey) === pendingFinalizationRaw) {
          localStorage.removeItem(finalizationKey); planAudioFinalizationPending = false;
        }
      }
      saved.actions = saved.actions.map(item => reconcileContinuationReadback(item,continuationReadbacks.get(item.id.toLowerCase())??null));
      songAudioActions = [...saved.actions].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
      const pendingAction = pendingSongAudio ? saved.actions.find(item=>item.idempotencyKey===pendingSongAudio!.idempotencyKey) : null;
      const rememberedSelection=songAudioAction?.id ?? localStorage.getItem(`service-road:song-audio:${owner.toLowerCase()}:selection:v1`);
      const selected = (selectedId ? saved.actions.find(item=>sameAudioId(item.id,selectedId)) : null) ?? pendingAction ?? saved.actions.find(item=>sameAudioId(item.id,rememberedSelection)) ?? songAudioActions[0];
      // Reconcile active requests even while the artist is listening to an older take.
      const toRead = saved.actions.filter(item => !directlyReadActionIds.has(item.id.toLowerCase())
        && (sameAudioId(item.id,selected?.id) || sameAudioId(item.id,pendingAction?.id) || continuationNeedsRead(item) || ['queued','running'].includes(item.status) || item.status==='prepared' && item.canContinue===true));
      for (const item of toRead) {
        const result = await getSongConversationAction(owner, item.id);
        if (!current()) return;
        rememberSongAudio(result.action, owner, sameAudioId(result.action.id,selected?.id),continuationReadbacks.get(result.action.id.toLowerCase())??null);
      }
      if (!selected) songAudioAction = null;
      const newCheckpoints = songAudioActions.filter(item => item.materialRevisionId
        && (item.kind === 'audio_plan' || item.kind === 'delegated_composition' && item.draftMaterial?.publishedRevisionId
          && sameAudioId(item.draftMaterial.publishedRevisionId, item.materialRevisionId))
        && !loadedMaterialCheckpointKeys.has(`${item.id.toLowerCase()}:${item.materialRevisionId.toLowerCase()}`));
      if (newCheckpoints.length && !songAudioLocalEdits && !planSaving && !reviewedPlanWorking && !audioCreateWorking && !coproducerAction) {
        // Read the current canonical Plan, never install the older checkpoint over
        // a later edit or Undo. Local edits defer this read until they are resolved.
        const visiblePlan = durablePlan, readVersion = planReadRequest;
        const result = await getSongPlan(owner);
        if (!current()) return;
        if (!result.plan || !sameAudioId(result.plan.songId, owner)) throw new Error('The saved musical checkpoint could not be reconciled with this Song.');
        if (readVersion === planReadRequest && durablePlan === visiblePlan && !songAudioLocalEdits
            && !planSaving && !reviewedPlanWorking && !audioCreateWorking && !coproducerAction) {
          durablePlan = result.plan; planStatus = 'ready'; planError = '';
          choosePlanSelection(result.plan); chooseDefaultCoproducerContext(result.plan);
          if (coproducerHistoryState === 'ready') reconcileHumanContext();
          if (newCheckpoints.some(item => item.executionIntent === 'score_only' && item.status === 'succeeded')) coproducerNotice = 'Your editable score is saved in this Song. No recording was generated.';
          for (const item of newCheckpoints) loadedMaterialCheckpointKeys.add(`${item.id.toLowerCase()}:${item.materialRevisionId!.toLowerCase()}`);
        }
      }
      songAudioUncertain = Boolean(pendingSongAudio || serverPendingSongAudioKeys.length);
      songAudioLoadedOwner = owner;
      const savedRecordings = songAudioActions.flatMap(savedSongAudio);
      const newlySavedRecordings = savedRecordings.filter(output =>
        !loadedSongAudioOutputKeys.has(`${output.assetId.toLowerCase()}:${output.sha256.toLowerCase()}`));
      // Performed parts are saved Song assets with real performance jobs, not
      // Takes. Refresh their source availability without manufacturing a Take.
      if (newlySavedRecordings.length) handleSourceCatalogChanged(owner);
      if (savedSongAudio(songAudioAction).some(output => output.takeIds.length)) {
        await refreshDurableTakes();
        if (!current()) return;
      }
      for (const output of newlySavedRecordings) {
        loadedSongAudioOutputKeys.add(`${output.assetId.toLowerCase()}:${output.sha256.toLowerCase()}`);
      }
      songAudioReadFailures = 0; songAudioReadRetryStartedAt = 0; songAudioReadRetryable = false; songAudioReadBlocked = false;
    } catch (cause) {
      if (current()) {
        songAudioReadFailures += 1; songAudioReadRetryable = retryableSongAudioReadFailure(cause); songAudioReadBlocked = !songAudioReadRetryable;
        if (songAudioReadRetryable && !songAudioReadRetryStartedAt) songAudioReadRetryStartedAt = Date.now();
        songAudioError = errorText(cause); songAudioUncertain = Boolean(pendingSongAudio) || songAudioUncertain;
      }
    } finally {
      if (current()) { songAudioLoading = false; scheduleSongAudioRefresh(owner); }
    }
  }
  async function reconcileDurableProposalRequests(owner: string, current: () => boolean, actions: SongConversationAction[]): Promise<void> {
    for (const item of durableProposalRequests) {
      if (!current()) return;
      if (!item.terminal) { coproducerNotice = 'Your request is saved. Luna is preparing its proposal in the background.'; continue; }
      // Unknown can later recover from retained wire. A previous terminal view
      // must not suppress a newly completed outcome for the same request.
      const reconciliationKey = `${item.id.toLowerCase()}:${item.status}`;
      if (reconciledProposalRequests.has(reconciliationKey)) continue;
      if (item.status !== 'succeeded') {
        if (item.status !== 'outcome_unknown' && item.idempotencyKey && pendingSongAudio?.idempotencyKey === item.idempotencyKey) clearPendingSongAudio(owner, item.idempotencyKey);
        reconciledProposalRequests.add(reconciliationKey);
        coproducerNotice = item.error?.message || 'This saved planner request needs attention. It has not been repeated.';
        continue;
      }
      // Snapshot before either read. An edit, newer read, navigation or another
      // operation started during either await defers this exact completion.
      const visiblePlan = durablePlan, readVersion = planReadRequest;
      const canInstall = () => current() && workspaceSource === 'durable'
        && readVersion === planReadRequest && durablePlan === visiblePlan
        && !songAudioLocalEdits && !planSaving && !reviewedPlanWorking && !audioCreateWorking && !coproducerAction;
      if (!canInstall()) continue;
      const observed = await getCoproducerProposalRequest(owner, item.id);
      if (!current()) return;
      if (!canInstall()) continue;
      if (!sameAudioId(observed.proposalRequest.id, item.id) || !sameAudioId(observed.proposalRequest.songId, owner)) throw new Error('The saved proposal status belongs to another Song or request.');
      if (observed.proposalRequest.status !== 'succeeded' || !observed.result) continue;
      // Read current canonical state without clearing the visible Plan. Never
      // install the older result snapshot over a later revision or Undo.
      const latest = await getSongPlan(owner);
      if (!current()) return;
      if (!canInstall()) continue;
      if (!latest.plan || !sameAudioId(latest.plan.songId, owner)) throw new Error('The completed proposal could not be reconciled with this Song.');
      durablePlan = latest.plan; planStatus = 'ready'; planError = '';
      choosePlanSelection(latest.plan); chooseDefaultCoproducerContext(latest.plan);
      if (coproducerHistoryState === 'ready') reconcileHumanContext();
      if (observed.result.action) {
        rememberSongAudio(observed.result.action, owner);
        if (!actions.some(action => sameAudioId(action.id, observed.result!.action!.id))) actions.push(observed.result.action);
      }
      if (observed.result.proposal) {selectedProposalId = observed.result.proposal.id;followAppliedAlternative(observed.result.proposal,latest.plan);}
      if (item.idempotencyKey && pendingSongAudio?.idempotencyKey === item.idempotencyKey) clearPendingSongAudio(owner, item.idempotencyKey);
      reconciledProposalRequests.add(reconciliationKey);
      coproducerNotice = observed.result.draftSaved ? 'Draft changes are saved in this Song.' : 'The saved proposal is ready to review in this Song.';
    }
  }
  async function acceptSongConversationResult(result: SongConversationResponse, owner: string, key: string): Promise<void> {
    if (openedSong?.id.toLowerCase() !== owner.toLowerCase()) return;
    if (result.proposalRequest && !result.proposalRequest.terminal) {
      durableProposalRequests = [...durableProposalRequests.filter(item => !sameAudioId(item.id, result.proposalRequest!.id)), result.proposalRequest];
      songAudioUncertain = true; coproducerNotice = 'Your request is saved. Luna is preparing its proposal in the background.';
      scheduleSongAudioRefresh(owner); return;
    }
    if (result.proposalRequest && result.proposalRequest.status !== 'succeeded') {
      clearPendingSongAudio(owner, key); songAudioUncertain = false;
      coproducerNotice = result.proposalRequest.error?.message || 'This saved planner request needs attention. It has not been repeated.'; return;
    }
    if (result.pendingRequest) { songAudioUncertain = true; coproducerNotice = 'Your request was saved, but its result is still uncertain. Check saved progress before sending another.'; return; }
    if (result.action) rememberSongAudio(result.action, owner);
    clearPendingSongAudio(owner, key); songAudioUncertain = false;
    // A replay may carry an older plan. Read the current canonical revision instead.
    await Promise.all([loadDurablePlan(owner), loadCoproducerHistory(owner), refreshDurableTakes()]);
    if (openedSong?.id.toLowerCase() !== owner.toLowerCase()) return;
    if (result.proposal) {
      selectedProposalId = result.proposal.id;
      if(durablePlan)followAppliedAlternative(result.proposal,durablePlan);
      const section = proposalSection(result.proposal); if (section) restoreSectionId = section;
      reconcileHumanContext();
    }
    if (result.action?.output?.takeIds[0]) selectCreatedTake(result.action.output.takeIds[0]);
    coproducerNotice = result.action
      ? result.action.executionIntent === 'score_only' ? result.action.status === 'succeeded' ? 'Your editable score is saved in this Song. No recording was generated.' : result.action.status === 'blocked' ? result.action.blocker || 'The score request needs attention. Its saved work is retained.' : 'Your score request is saved. Its written music will appear in this Song as it is completed.'
        : result.action.kind === 'audio_plan' ? 'Your audio plan is saved in this Song. Each completed audition appears below; draft selection and Keep remain separate choices.'
        : result.action.kind==='edit_arrangement' ? 'Your change is saved. Listen to the Song to hear it; Undo restores the previous version.' : result.action.status==='blocked' ? 'Your request is saved. The available audio tools cannot fulfill it yet; the limitation is shown below.'
        : result.action.status==='succeeded' ? result.action.kind==='production_stages' ? 'Your musical changes and recordings are saved as a candidate. Listen below, then keep them together.' : 'Your recording is saved. Listen below and choose what to keep.' : 'Your music request is saved. You can check its progress below.'
      : result.draftSaved ? 'Draft changes saved to this Song. Keep developing the music when you’re ready.'
        : result.proposal?.operations.length ? 'Suggestion saved. Review it before keeping the change.' : 'The reply is saved in your Song conversation.';
  }
  async function recoverSongAudioRequest(): Promise<void> {
    if (!canRecoverSongAudio || !pendingSongAudio || songAudioBusy || songAudioLoading || !openedSong) return;
    const saved = pendingSongAudio, owner = openedSong.id;
    if (saved.songId.toLowerCase() !== owner.toLowerCase()) return;
    songAudioBusy = true; songAudioError = ''; coproducerAction = 'creating';
    try {
      const [history, savedProgress] = await Promise.all([getCoproducerHistory(owner), listSongConversationActions(owner)]);
      if (openedSong?.id !== owner) return;
      serverPendingSongAudioKeys = savedProgress.pendingRequests.map(item => item.idempotencyKey);
      reconcileTerminalSongAudioRequests(savedProgress.terminalRequests ?? [], owner);
      coproducerHistory = history; coproducerHistoryState = 'ready';
      reconcileInvalidProposalRevisions(history, owner);
      if (!pendingSongAudio || pendingSongAudio.idempotencyKey !== saved.idempotencyKey) return;
      await acceptSongConversationResult(await (saved.executionIntent === 'score_only' ? planSongConversation : executeSongConversation)(owner, saved.input, saved.idempotencyKey), owner, saved.idempotencyKey);
    }
    catch (cause) { if (openedSong?.id===owner) { clearRejectedSongAudio(cause,owner);songAudioError=errorText(cause);songAudioUncertain=!!pendingSongAudio; } }
    finally { if (openedSong?.id===owner) { songAudioBusy=false; coproducerAction=''; void refreshSongAudio(owner); } }
  }
  async function resumeSongAudio(audioPlanSelection?: SongAudioPlanSelection): Promise<void> {
    if (!canResumeSongAudio || !songAudioAction || !openedSong) return;
    const isAudioPlan = songAudioAction.kind === 'audio_plan';
    if (isAudioPlan && !durablePlan) return;
    if (audioPlanSelection && (!isAudioPlan || !songAudioAction.steps?.some(step => step.id === audioPlanSelection.stepId
      && step.actionId === audioPlanSelection.actionId && !!step.output && step.id === songAudioAction?.activeStepId))) return;
    if (isAudioPlan && songAudioAction.stage === 'awaiting_choice' && !audioPlanSelection
      && songAudioAction.steps?.find(step => step.id === songAudioAction?.activeStepId)?.output) return;
    const owner = openedSong.id, id = songAudioAction.id, selected = songAudioAction, epoch = songAudioEpoch;
    const current = () => epoch === songAudioEpoch && openedSong?.id.toLowerCase() === owner.toLowerCase();
    const input = isAudioPlan ? {baseRevisionId: durablePlan!.currentRevision.id, ...(audioPlanSelection ? {audioPlanSelection} : {})} : undefined;
    // Ending-wake recovery uses its own exact durable receipt instead of the
    // queued owner-continuation path. Never invent a grant for that route.
    const queuedContinuation = isAudioPlan && selected.sourceReviewPreviewRecovery?.kind !== 'ending_wake';
    let continuationObservationId: string | null = null;
    songAudioBusy = true; songAudioError = ''; coproducerAction = 'creating';
    try {
      if (queuedContinuation) {
        continuationObservationId = beginContinuationReadback(selected,input!.baseRevisionId,audioPlanSelection??null);
        rememberSongAudio(selected,owner);
      }
      const result = await resumeSongConversationAction(owner,id,input);
      if (current()) {
        rememberSongAudio(result.action,owner,true,continuationObservationId);
        if (isAudioPlan) await Promise.all([loadDurablePlan(owner), refreshDurableTakes()]);
      }
    } catch (cause) {
      const notAdmitted = !!continuationObservationId && cause instanceof ControlApiError && cause.details?.notAdmitted === true
        && ['audio_plan_stale','audio_plan_continue_unavailable'].includes(cause.code??'');
      // A late rejection may reconcile its own persisted marker, never a newer
      // tab's marker or the reopened workspace's visible state.
      if (notAdmitted) clearContinuationReadback(selected,continuationObservationId!);
      if (current()) {
        if (notAdmitted) rememberSongAudio({...selected,continuationReadback:undefined},owner);
        songAudioError=errorText(cause);
      }
    } finally {
      if (current()) { songAudioBusy=false; coproducerAction=''; void refreshSongAudio(owner,id,!!songAudioError); }
    }
  }
  function setConversationMode(mode: 'create' | 'plan'): void {
    if (mode !== requestMode) humanCompositionSelectionExplicit = false;
    requestMode = mode;
    if (openedSong) try { localStorage.setItem(`service-road:song:${openedSong.id.toLowerCase()}:request-mode:v1`,mode); } catch { /* Musical state remains saved independently. */ }
  }
  function clearConversationSource(): void {
    if (coproducerAction || alternativeEditTarget || songAudioBusy || !openedSong) return;
    appliedSourceSelections = []; rememberSourceSelections();
    coproducerContextChosenByUser = false;
    coproducerContext = {kind: 'song', id: openedSong.id};
  }
  function useAudioPlanSource(stepId: string): void {
    if (!openedSong || songAudioBusy || coproducerAction || songAudioAction?.kind !== 'audio_plan'
      || !sameAudioId(songAudioAction.songId, openedSong.id)) return;
    const step = songAudioAction.steps?.find(item => item.id === stepId), output = step?.output;
    if (!step || !output) return;
    selectLinkedCoproducerContext({kind: output.region?.id ? 'audio_region' : 'audio_asset',
      id: output.region?.id ?? output.assetId, ownerSongId: openedSong.id,
      label: `${step.label} · ${step.accepted ? 'kept recording' : 'saved draft'}`});
    coproducerNotice = `Selected ${step.label} as the audio source for your next request. Describe how you want to use it.`;
  }
  function revisitPlanSection(occurrenceId: string): void {
    if (!durablePlan?.currentRevision.document.musicalPlan?.occurrences.some(item => item.id === occurrenceId)) return;
    setConversationMode('plan');
    selectHumanSection(occurrenceId);
    // A previous note focus or source in another section must not silently own
    // the revisited section. A unique kept recording is safe to select exactly.
    rationalSelection = null;
    const section = planAuditions?.revisionId === durablePlan.currentRevision.id ? planAuditions.sections.find(item => item.occurrenceId === occurrenceId) : null;
    const clips = durablePlan.currentRevision.document.arrangement?.clips.filter(clip => section?.keptClipIds.includes(clip.id)) ?? [];
    coproducerContext = { kind:'song', id:openedSong!.id };
    if (clips.length === 1) {
      const clip = clips[0];
      coproducerContext = {kind:clip.source.audioRegionId?'audio_region':'audio_asset',id:clip.source.audioRegionId||clip.source.assetId,ownerSongId:openedSong!.id,label:`${section!.name} · kept recording`};
      coproducerContextChosenByUser = true;
    }
  }
  async function finalizePlanAudio(): Promise<void> {
    if (!canFinalizePlanAudio || !openedSong || !durablePlan) return;
    const owner = openedSong.id, key = `service-road:plan-audio:${owner.toLowerCase()}:finalize:v1`;
    finalizingPlanAudio = true; songAudioBusy = true; coproducerAction = 'applying'; songAudioError = '';
    let input: {baseRevisionId:string;requestId:string} | null = null;
    try {
      const stored = localStorage.getItem(key);
      input = stored ? JSON.parse(stored) : {baseRevisionId:durablePlan.currentRevision.id,requestId:crypto.randomUUID()};
      if (!input || typeof input.baseRevisionId !== 'string' || typeof input.requestId !== 'string') throw new Error('The saved finalization request needs recovery. Its original data remains retained.');
      localStorage.setItem(key,JSON.stringify(input)); planAudioFinalizationPending = true;
      const {finalizeSongPlanAudio} = await import('$lib/control-api');
      const result = await finalizeSongPlanAudio(owner,input);
      if (localStorage.getItem(key) === JSON.stringify(input)) localStorage.removeItem(key);
      if (openedSong?.id !== owner) return;
      durablePlan = result.plan; planAuditions = result.planAuditions; planAudioFinalizationPending = false;
      coproducerNotice = 'This version is saved. You can listen, export, or return to any section.';
      await loadDurablePlan(owner);
    } catch (cause) {
      if ((cause as {code?:string})?.code === 'stale_plan_revision' && input && localStorage.getItem(key) === JSON.stringify(input)) localStorage.removeItem(key);
      if (openedSong?.id === owner) { songAudioError = errorText(cause); coproducerNotice = 'Saving this version was not confirmed. Choose Save this version again to check the same request.'; }
    } finally {
      if (openedSong?.id === owner) { finalizingPlanAudio = false; songAudioBusy = false; coproducerAction = ''; void refreshSongAudio(owner); }
    }
  }
  async function keepSongAudio(audioPlanStepId?: string): Promise<void> {
    if (!(audioPlanStepId ? canKeepAudioPlan : canKeepSongAudio) || !songAudioAction || !openedSong || !durablePlan) return;
    if (songAudioAction.kind === 'audio_plan' && (!audioPlanStepId || !songAudioAction.steps?.some(step => step.id === audioPlanStepId && step.output && !step.accepted
      && (step.output.sourceKind !== 'performed_audio' || !!step.selectedBy)))) return;
    if (audioPlanStepId && songAudioAction.kind !== 'audio_plan') return;
    const owner = openedSong.id, revision = durablePlan.currentRevision.id, actionId = songAudioAction.id;
    coproducerAction = 'applying'; songAudioBusy = true; songAudioError = '';
    try {
      const result = await keepSongConversationAction(owner, actionId, revision, audioPlanStepId);
      if (openedSong?.id !== owner) return;
      rememberSongAudio(result.action, owner);
      await Promise.all([loadDurablePlan(owner), refreshDurableTakes(), loadCoproducerHistory(owner)]);
      if (openedSong?.id !== owner) return;
      const keptOutput = audioPlanStepId ? result.action.steps?.find(step => step.id === audioPlanStepId)?.output : result.action.output;
      if (keptOutput?.takeIds[0]) selectCreatedTake(keptOutput.takeIds[0]);
      // Never leave a previous recording selected when the newly kept source cannot be resolved.
      coproducerContext = { kind: 'song', id: owner };
      coproducerContextChosenByUser = false;
      let keptSourceSelected = false;
      // Keep is an explicit choice of this exact recording. Carry it forward as
      // the next conversational source instead of requiring another context click.
      if (result.action.presentInCurrentRevision !== false && keptOutput) {
        const keptClipId = audioPlanStepId
          ? result.action.steps?.find(step => step.id === audioPlanStepId)?.keptClipId
          : result.action.keptClipId;
        const keptClip = exactKeptRecordingClip(durablePlan?.currentRevision.document.arrangement, keptOutput, keptClipId);
        if (keptClip) {
          coproducerContext = { kind: keptClip.source.audioRegionId ? 'audio_region' : 'audio_asset',
            id: keptClip.source.audioRegionId || keptClip.source.assetId, ownerSongId: owner,
            label: `${result.action.label} · kept recording` };
          coproducerContextChosenByUser = true;
          keptSourceSelected = true;
          conversationScope = 'selected-section';
        }
      }
      handleSourceCatalogChanged(owner);
      coproducerNotice = result.action.presentInCurrentRevision===false ? 'This saved result remains in history. The current Song has moved on.' : result.action.kind==='production_stages' ? 'Your musical changes and recordings are kept together in the Song.' : keptSourceSelected ? 'Recording kept in the Song. Describe what you want to add or change next.' : 'Recording kept in the Song. No recording is selected for your next request; choose the saved recording you want to develop.';
    } catch (cause) {
      if (openedSong?.id === owner) {
        songAudioError = errorText(cause);
        await Promise.all([loadDurablePlan(owner),loadCoproducerHistory(owner)]);
      }
    } finally { if (openedSong?.id === owner) { songAudioBusy = false; coproducerAction = ''; void refreshSongAudio(owner,actionId,true); } }
  }
  async function generateSavedAlternative(input: CreateCoproducerProposalInput): Promise<void> {
    if (!openedSong || !durablePlan || !input.alternativeSelection || planStatus !== 'ready' || planError
      || outlineRecoveryUncertain || outlineRecoveryRefreshing || planSaving || audioCreateWorking || coproducerAction
      || songAudioBusy || songAudioLoading || songAudioInFlight || songAudioReadPending || songAudioError
      || humanArrangementDirty || legacyArrangementDirty || coproducerUnsavedPlanEdits || (alternativeEditTarget && coproducerMessage.trim())) {
      throw new Error('Wait for the current Song action before generating this alternative.');
    }
    if (input.baseRevisionId !== durablePlan.currentRevision.id
      || !selectedReinterpretationDraft(durablePlan.currentRevision.document, input.alternativeSelection)) {
      throw new Error('The selected alternative changed. Reopen its saved version before generating.');
    }
    const owner = openedSong.id;
    const saved: PendingSongAudio = {version: 1, songId: owner, idempotencyKey: crypto.randomUUID(), input: {
      ...input, context: {kind: 'song', id: owner}, mode: 'conversation'
    }};
    coproducerAction = 'creating'; songAudioBusy = true; songAudioError = ''; coproducerNotice = '';
    try {
      localStorage.setItem(songAudioStorageKey(owner), JSON.stringify(saved));
      pendingSongAudio = saved; songAudioUncertain = true;
      const result = await executeSongConversation(owner, saved.input, saved.idempotencyKey);
      if (openedSong?.id !== owner) return;
      await acceptSongConversationResult(result, owner, saved.idempotencyKey);
    } catch (cause) {
      if (openedSong?.id === owner) {
        clearRejectedSongAudio(cause, owner); songAudioError = errorText(cause); songAudioUncertain = !!pendingSongAudio;
      }
      throw cause;
    } finally {
      if (openedSong?.id === owner) { coproducerAction = ''; songAudioBusy = false; void refreshSongAudio(owner); }
    }
  }
  function editAlternativeInChat(target:AlternativeEditTarget):void {
    if(!durablePlan||!openedSong||coproducerAction||reviewedPlanWorking||reviewedPlanDirty||coproducerMessage.trim()||conversationLyrics||conversationStyle||conversationReferences||songAudioInFlight||songAudioReadPending){coproducerNotice='Finish or clear the current message and unsaved work before changing the chat target.';return;}
    try {alternativeEditContext(durablePlan,target);alternativeEditTarget=structuredClone(target);coproducerNotice='Describe the written change below. Your alternative will be reviewed before Apply.';activeLens='discuss';}
    catch(cause){coproducerNotice=cause instanceof Error?cause.message:String(cause);}
  }
  function clearAlternativeEdit():void {
    if(coproducerAction||coproducerMessage.trim()||durableProposalInFlight||songAudioReadPending)return;
    alternativeEditTarget=null;coproducerNotice='The producer conversation is using its Song or recording target again.';
  }
  function followAppliedAlternative(proposal:CoproducerProposal,plan:SongPlanRead):void {
    if(plan.songId.toLowerCase()!==openedSong?.id.toLowerCase())return;
    const next=appliedAlternativeSelection(proposal,plan,selectedAlternative);
    if(!next)return;
    selectedAlternative=next;
    if(alternativeEditTarget){const successor=appliedAlternativeSelection(proposal,plan,alternativeEditTarget.selection);if(successor)alternativeEditTarget={selection:successor,scope:{...alternativeEditTarget.scope,revisionId:plan.currentRevision.id}};}
  }
  async function submitConversation(audition = false) {
    if (coproducerAction || !(audition ? humanCanAudition : humanCanPropose)) return;
    const message = coproducerMessage;
    if(alternativeEditTarget&&audition){coproducerNotice='Use the selected alternative’s audition buttons to create its recording.';return;}
    let alternativeInput:CreateCoproducerProposalInput|null=null;
    if(alternativeEditTarget){try{if(!durablePlan)throw new Error('Open the saved Song first.');alternativeInput=alternativeConversationRequest(durablePlan,alternativeEditTarget,message);}catch(cause){coproducerNotice=cause instanceof Error?cause.message:String(cause);return;}}
    const executeAudioRequest = !alternativeInput && (requestMode === 'create' || audition);
    const startingSong = openedSong;
    const startingSongId = startingSong?.id ?? null;
    const startingRevisionId = durablePlan?.currentRevision.id ?? null;
    const requestScope = conversationScope;
    // A recording selection is not a request to perform the old highlighted
    // score occurrence. Preserve explicit score/section audition scope only.
    const planOccurrenceId = audition && !appliedSourceSelections.length && !['audio_asset','audio_region','inspiration'].includes(coproducerContext?.kind ?? '') && requestScope === 'selected-section' && durablePlan?.currentRevision.document.musicalPlan?.occurrences.some(item => item.id === rationalOccurrenceId) ? rationalOccurrenceId : undefined;
    if(!alternativeInput && startingSong && coproducerContextChosenByUser && (requestScope==='selected-section' || ['audio_asset','audio_region'].includes(coproducerContext?.kind ?? '')) && (!coproducerContextIsSupported || !coproducerContextIsCurrent)) {coproducerNotice='Choose the current recording or passage again before sending this request.';return;}
    // The default highlighted section is a musical target, not a request to
    // author an exact score. Preserve detailed selection only in the active
    // Score workspace or after the artist explicitly selected written events.
    const focus = !alternativeInput && (!executeAudioRequest || scoreFocused || humanCompositionSelectionExplicit)
      ? currentCompositionSelectionForRequest(requestScope)
      : {target: null, invalid: false};
    if (focus.invalid && !planOccurrenceId) {
      coproducerNotice = 'That phrase or part no longer matches the current arrangement. Review the selected section before asking again.';
      return;
    }
    const frozenSourceSelections = alternativeInput ? [] : structuredClone(appliedSourceSelections);
    const primarySource = frozenSourceSelections.find(item=>item.role==='musical_material' && item.id===coproducerContext?.id) ?? frozenSourceSelections.find(item=>item.role==='musical_material') ?? frozenSourceSelections.find(item=>item.kind===coproducerContext?.kind && item.id===coproducerContext?.id) ?? frozenSourceSelections[0];
    const frozenTarget = focus.target;
    const frozenContext = alternativeInput?.context ?? (primarySource ? {kind:primarySource.kind,id:primarySource.id} : null) ?? ((!executeAudioRequest || scoreFocused) && !planOccurrenceId && startingSong && requestScope==='selected-section' && !(coproducerContextChosenByUser && coproducerContext && !['song','plan_revision','section_instance'].includes(coproducerContext.kind)) && durablePlan?.currentRevision.document.composition?.schemaVersion===3 && rationalSelection?.revisionId===startingRevisionId
      ? {kind:'song' as const,id:startingSong.id,rationalSelection:{occurrenceId:rationalSelection.occurrenceId,partId:rationalSelection.partId,allowedChanges:[...rationalSelection.allowedChanges],alternatives:rationalSelection.alternatives,...(rationalSelection.voiceId?{voiceId:rationalSelection.voiceId,startBeat:rationalSelection.startBeat,endBeat:rationalSelection.endBeat}:{})}}
      : startingSong ? (planOccurrenceId && !coproducerContextChosenByUser ? {kind:'song' as const,id:startingSong.id} : conversationContextSnapshot(startingSong.id, requestScope, frozenTarget)) : null);
    const savedMaterials = [...(coproducerHistory?.messages ?? [])].reverse().find(entry=>entry.context?.materials)?.context?.materials
      || durablePlan?.currentRevision.document.conversationDraft?.materials;
    const attachedMaterials = !!(conversationLyrics || conversationReferences);
    const materials = { lyrics: conversationLyrics || savedMaterials?.lyrics || '', referenceNotes: conversationReferences || savedMaterials?.referenceNotes || '' };
    const songName = newSongName.trim() || 'Untitled working song';
    if (!startingSong) newSongCreationKey ||= crypto.randomUUID();
    const creationKey = newSongCreationKey;
    coproducerAction = 'creating'; coproducerNotice = '';
    if (!startingSong && !executeAudioRequest) { initialPlanBrief = message; initialPlanSongId = ''; preparingInitialPlan = true; }
    let songId = startingSongId;
    let baseRevisionId = startingRevisionId;
    let context = frozenContext;
    try {
      if (!startingSong) {
        const project = (await createProject('My songs', 'service-road-conversation-workspace-v1')).project;
        const song = (await createSong(project.id, songName, `conversation:${creationKey}`)).song;
        songId = song.id; resetSongAudio(song.id); songAudioLoadedOwner = song.id; openedSong = song; openedProject = project; lastOpenReference = song.id; initialPlanSongId = song.id;
        workspaceSource = 'durable'; durableState = 'ready'; takesReadState = 'ready'; durableTakes = [];
        coproducerContext = { kind: 'song', id: song.id };
        coproducerHistory = { thread: null, messages: [], proposals: [] }; coproducerHistoryState = 'ready';
        writeNavigationState({ lastSongId: song.id, selectedSectionId: null, selectedProposalId: null, selectedTakeId: null });
        onSongOpened(song); setConversationMode(requestMode);
      }
      if (!songId) return;
      if (!durablePlan) {
        durablePlan = (await createSongPlan(songId)).plan;
        planStatus = 'ready'; planError = ''; choosePlanSelection(durablePlan);
      }
      baseRevisionId ||= durablePlan.currentRevision.id;
      if (!startingSong) {
        if (materials.lyrics) await addMusicReference(songId, { kind: 'lyrics', text: materials.lyrics, intendedRole: 'vocal lyrics' });
        if (materials.referenceNotes) await addMusicReference(songId, { kind: 'notes', text: materials.referenceNotes, intendedRole: 'musical guidance' });
        // A new Song uses the same canonical conversation draft writer as an
        // existing Song. Planning choices do not require a complete timed Plan.
      }
      if (frozenSourceSelections.length) {
        const sourceCatalog = await getAudioWorkbenchCatalog(songId);
        if (openedSong?.id !== songId) return;
        if (!frozenSourceSelections.every(item=>sourceSelectionIsCurrent(item,sourceCatalog))) throw new Error('A chosen recording or sample changed. Open Sources & recordings and apply that input again. No request was sent.');
      }
      context ??= { kind: 'song', id: songId };
      const input: CreateCoproducerProposalInput = alternativeInput ?? { baseRevisionId, message, context, ...(frozenSourceSelections.length ? {sourceSelections:sourceSelectionsRequest(frozenSourceSelections)} : {}), mode: 'conversation', ...(executeAudioRequest ? {executionPolicy: requestMode === 'plan' ? 'collaborative' as const : 'delegated' as const} : {}), ...(audition ? { audioIntent: 'audition' as const, ...(planOccurrenceId ? {planOccurrenceId} : {}) } : {}), ...((attachedMaterials || conversationStyle.trim()) ? { materials: {...materials, referenceNotes:[materials.referenceNotes,conversationStyle.trim()?`Style or influences: ${conversationStyle.trim()}`:''].filter(Boolean).join('\n')} } : {}) };
      if (executeAudioRequest) {
        const saved: PendingSongAudio = {version:1,songId,idempotencyKey:crypto.randomUUID(),input};
        localStorage.setItem(songAudioStorageKey(songId),JSON.stringify(saved));
        pendingSongAudio=saved; songAudioUncertain=true;
        const result=await executeSongConversation(songId,input,saved.idempotencyKey);
        if (openedSong?.id!==songId) return;
        await acceptSongConversationResult(result,songId,saved.idempotencyKey);
        if (result.pendingRequest) return;
      } else {
        const saved: PendingSongAudio = {version:1,songId,idempotencyKey:crypto.randomUUID(),executionIntent:'score_only',input};
        localStorage.setItem(songAudioStorageKey(songId),JSON.stringify(saved));
        pendingSongAudio=saved; songAudioUncertain=true;
        const result=await planSongConversation(songId,input,saved.idempotencyKey);
        if (openedSong?.id!==songId) return;
        await acceptSongConversationResult(result,songId,saved.idempotencyKey);
        if (result.pendingRequest) return;
      }
      if (!executeAudioRequest) { initialPlanBrief = ''; initialPlanSongId = ''; }
      coproducerMessage='';conversationLyrics='';conversationStyle='';conversationReferences='';
    } catch (cause) {
      if(songId)clearRejectedSongAudio(cause,songId);
      if (songId) { await loadDurablePlan(songId); await loadCoproducerHistory(songId); }
      coproducerNotice = `${coproducerFailureText(cause)} This message was not automatically retried.`;
    } finally { preparingInitialPlan = false; coproducerAction = ''; if(songId) void refreshSongAudio(songId); }
  }
  async function submitCoproducerMessage() {
    if (!openedSong || !durablePlan || !coproducerCanPropose || !coproducerContext || !coproducerContextIsSupported) return;
    const songId = openedSong.id;
    const baseRevisionId = durablePlan.currentRevision.id;
    const context: CoproducerContext = coproducerContext.kind === 'take' && coproducerContext.evaluationId
      ? { kind: 'take', id: coproducerContext.id, evaluationId: coproducerContext.evaluationId }
      : { kind: coproducerContext.kind, id: coproducerContext.id };
    coproducerAction = 'creating';
    coproducerNotice = '';
    coproducerHistoryError = '';
    try {
      const result = await createCoproducerProposal(songId, { baseRevisionId, message: coproducerMessage, context });
      if (workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      coproducerHistory = {
        thread: result.thread,
        messages: [...(coproducerHistory?.messages ?? []), ...result.messages],
        proposals: [...(coproducerHistory?.proposals ?? []).filter((item) => item.id !== result.proposal.id), result.proposal]
      };
      coproducerHistoryState = 'ready';
      coproducerMessage = '';
      await loadCoproducerHistory(songId);
      coproducerNotice = result.proposal.status === 'proposed'
        ? 'Proposal saved. Review the exact Plan diff and notes below; nothing has been applied.'
        : result.proposal.status === 'stale'
          ? 'The saved proposal is already stale. The Plan was not changed; review the current revision before requesting another proposal.'
          : 'The Coproducer saved a clarification response. The Plan is unchanged.';
    } catch (cause) {
      if (cause instanceof ControlApiError && cause.status === 409) {
        await loadDurablePlan(songId);
        await loadCoproducerHistory(songId);
        coproducerNotice = 'The Plan revision changed before this request could be saved. The latest Plan and discussion history are loaded; the message was not retried.';
      } else {
        await loadCoproducerHistory(songId);
        coproducerNotice = `${coproducerFailureText(cause)} Saved history was refreshed; the request was not retried.`;
      }
    } finally {
      coproducerAction = '';
    }
  }
  async function applyDurableCoproducerProposal(item: CoproducerProposal) {
    if (!openedSong || !durablePlan || !canKeep(item)) return;
    const songId = openedSong.id;
    coproducerAction = 'applying';
    coproducerActionProposalId = item.id;
    coproducerNotice = '';
    try {
      const result = await applyCoproducerProposal(item.id, durablePlan.currentRevision.id);
      if (workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      durablePlan = result.plan;
      followAppliedAlternative(result.proposal,result.plan);
      planStatus = 'ready';
      planError = '';
      choosePlanSelection(result.plan);
      coproducerHistory = {
        thread: coproducerHistory?.thread ?? null,
        messages: [...(coproducerHistory?.messages ?? []).filter((message) => message.id !== result.message.id), result.message],
        proposals: [...(coproducerHistory?.proposals ?? []).filter((proposal) => proposal.id !== result.proposal.id), result.proposal]
      };
      coproducerHistoryState = 'ready';
      await loadCoproducerHistory(songId);
      coproducerNotice = `Applied as Song Plan revision ${result.plan.currentRevision.revisionNumber}. The full proposal was applied as one change.`;
    } catch (cause) {
      if (cause instanceof ControlApiError && cause.status === 409) {
        await loadDurablePlan(songId);
        await loadCoproducerHistory(songId);
        coproducerNotice = 'This proposal became stale before Apply completed. The latest Plan and proposal history are loaded; no retry was made.';
      } else {
        const message = errorText(cause);
        await loadDurablePlan(songId);
        await loadCoproducerHistory(songId);
        coproducerNotice = `Apply could not be confirmed (${message}). The latest Plan and proposal history were loaded; no retry was made.`;
      }
    } finally {
      coproducerAction = '';
      coproducerActionProposalId = '';
    }
  }
  async function dismissDurableCoproducerProposal(item: CoproducerProposal) {
    if (!openedSong || !canDismiss(item)) return;
    const songId = openedSong.id;
    coproducerAction = 'dismissing';
    coproducerActionProposalId = item.id;
    coproducerNotice = '';
    try {
      const result = await dismissCoproducerProposal(item.id);
      if (workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      coproducerHistory = {
        thread: coproducerHistory?.thread ?? null,
        messages: [...(coproducerHistory?.messages ?? []).filter((message) => message.id !== result.message.id), result.message],
        proposals: [...(coproducerHistory?.proposals ?? []).filter((proposal) => proposal.id !== result.proposal.id), result.proposal]
      };
      coproducerHistoryState = 'ready';
      await loadCoproducerHistory(songId);
      coproducerNotice = 'Proposal dismissed. The Song Plan remains unchanged.';
    } catch (cause) {
      const message = errorText(cause);
      if (cause instanceof ControlApiError && cause.status === 409) await loadDurablePlan(songId);
      await loadCoproducerHistory(songId);
      coproducerNotice = cause instanceof ControlApiError && cause.status === 409
        ? 'The proposal changed before it could be dismissed. The current Plan and saved proposal history are loaded; no retry was made.'
        : `Dismiss could not be confirmed (${message}). Saved discussion history was loaded; no retry was made.`;
    } finally {
      coproducerAction = '';
      coproducerActionProposalId = '';
    }
  }
  function timestamp(value: string | null | undefined) {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString();
  }
  function duration(value: number | null | undefined) { return value == null ? 'Not recorded' : `${(value / 1000).toFixed(1)} s`; }
  function choosePlanSelection(plan: SongPlanRead | null) {
    if (plan?.currentRevision.document.musicalPlan) {
      const occurrences = plan.currentRevision.document.musicalPlan.occurrences, navigation = readNavigationState();
      const savedId = navigation.lastSongId?.toLowerCase() === plan.songId.toLowerCase() ? navigation.selectedSectionId : null;
      rationalOccurrenceId = occurrences.find(item => item.id === savedId)?.id
        ?? occurrences.find(item => item.id === rationalOccurrenceId)?.id ?? occurrences[0]?.id ?? '';
    }
    const instances = [...(plan?.currentRevision.document.sectionInstances ?? [])].sort((a, b) => a.order - b.order);
    const selectedId = humanWorkspace ? restoreSectionId : selection.kind === 'section-instance' ? selection.instanceId : null;
    if(selectedId) {
      const restored=instances.find(item=>item.id===selectedId);
      if(restored) {selection={kind:'section-instance',identityId:restored.sectionDefinitionId,instanceId:restored.id};return;}
    }
    if (selectedId && instances.some((item) => item.id === selectedId)) return;
    const first = instances[0];
    selection = first
      ? { kind: 'section-instance', identityId: first.sectionDefinitionId, instanceId: first.id }
      : { kind: 'none' };
  }
  function chooseDefaultCoproducerContext(plan: SongPlanRead | null) {
    if (coproducerContextChosenByUser || !openedSong) return;
    const instances = [...(plan?.currentRevision.document.sectionInstances ?? [])].sort((a, b) => a.order - b.order);
    const selectedInstanceId = selection.kind === 'section-instance' ? selection.instanceId : null;
    const selectedInstance = selectedInstanceId
      ? instances.find((item) => item.id === selectedInstanceId) ?? null
      : null;
    const target = selectedInstance ?? instances[0];
    coproducerContext = target
      ? { kind: 'section_instance', id: target.id }
      : plan
        ? { kind: 'plan_revision', id: plan.currentRevision.id }
        : { kind: 'song', id: openedSong.id };
  }
  let planReadRequest = 0;
  async function loadDurablePlan(songId: string) {
    const requestId = ++planReadRequest;
    planStatus = 'loading';
    planError = '';
    durablePlan = null;
    try {
      const result = await getSongPlan(songId);
      if (requestId !== planReadRequest || workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      durablePlan = result.plan;
      planStatus = result.plan ? 'ready' : 'missing';
      choosePlanSelection(result.plan);
      chooseDefaultCoproducerContext(result.plan);
      if(coproducerHistoryState==='ready') reconcileHumanContext();
    } catch (cause) {
      if (requestId !== planReadRequest || workspaceSource !== 'durable' || openedSong?.id !== songId) return;
      durablePlan = null;
      planStatus = 'error';
      planError = errorText(cause);
      choosePlanSelection(null);
    }
  }
  async function reloadDurablePlan() {
    if (!openedSong || planSaving || audioCreateWorking) return;
    planNotice = '';
    const songId = openedSong.id;
    await Promise.all([loadDurablePlan(songId),loadCoproducerHistory(songId)]);
  }
  async function handlePreviewPlanChanged(updatedPlan?: SongPlanRead) {
    if (!openedSong) return;
    if (updatedPlan) {
      durablePlan = updatedPlan;
      planStatus = 'ready';
      planError = '';
      choosePlanSelection(updatedPlan);
      void loadCoproducerHistory(openedSong.id);
      return;
    }
    const songId = openedSong.id;
    await loadDurablePlan(songId);
    await loadCoproducerHistory(songId);
  }
  async function loadSongsForProject(projectId: string) {
    selectedProjectId = projectId;
    selectedSongId = '';
    songs = [];
    durableErrorTitle = '';
    durableError = '';
    if (!projectId) return;
    durableState = 'loading-songs';
    try {
      songs = (await listSongs(projectId)).songs;
      selectedSongId = songs[0]?.id ?? '';
      durableState = songs.length ? 'ready' : 'empty';
      if (!songs.length) durableErrorTitle = 'No durable songs in this Project';
    } catch (cause) {
      durableState = 'read-error';
      durableErrorTitle = 'Project songs failed to load';
      durableError = errorText(cause);
    }
  }
  async function loadDurableCatalog() {
    if (['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)) return;
    durableState = 'loading-projects';
    durableErrorTitle = '';
    durableError = '';
    controlOnline = false;
    projects = [];
    songs = [];
    selectedProjectId = '';
    selectedSongId = '';
    try {
      const health = await controlHealth();
      controlOnline = health.status === 'ok';
      if (!controlOnline) throw new Error('Control API health check did not return ok.');
      projects = (await listProjects()).projects;
      if (!projects.length) {
        songs = [];
        selectedProjectId = '';
        selectedSongId = '';
        durableState = 'empty';
        durableErrorTitle = 'No durable songs';
        return;
      }
      await loadSongsForProject(projects[0].id);
    } catch (cause) {
      durableState = controlOnline ? 'read-error' : 'unavailable';
      durableErrorTitle = controlOnline ? 'Durable Projects failed to load' : 'Control plane unavailable';
      durableError = errorText(cause);
    }
  }
  async function openDurableSong(projectOverride?: ControlProject | null, songOverride?: ControlSong | null) {
    const project = songOverride ? projectOverride ?? projects.find(item=>item.id===songOverride.projectId) ?? null : projectOverride ?? selectedProject;
    const song = songOverride ?? selectedSong;
    const explicitReviewTarget = !!songOverride;
    if (!song || coproducerAction || (!explicitReviewTarget && ['loading-projects', 'loading-songs', 'loading-song'].includes(durableState))) return;
    initialPlanBrief = ''; initialPlanSongId = ''; preparingInitialPlan = false;
    window.dispatchEvent(new CustomEvent('service-road:pause-audio',{detail:{source:'navigation'}}));
    workspaceSource = 'durable';
    openedProject = project;
    openedSong = song;
    loadPendingOutlineRecovery(song.id);
    try { requestMode = localStorage.getItem(`service-road:song:${song.id.toLowerCase()}:request-mode:v1`) === 'plan' ? 'plan' : 'create'; } catch { requestMode = 'create'; }
    let restoreTakeId: string | null = null;
    if(humanWorkspace) {
      const saved=readNavigationState();
      const same=saved.lastSongId?.toLowerCase()===song.id.toLowerCase();
      restoreSectionId=same ? saved.selectedSectionId : null;
      selectedProposalId=same ? saved.selectedProposalId : null;
      restoreTakeId=same ? saved.selectedTakeId : null;
      comparisonPreferences=same ? {source:saved.comparisonSource,includeTransition:saved.includeTransition} : {source:'original',includeTransition:false};
      selection={kind:'none'};
      humanCompositionSelection=null; humanCompositionSelectionRevisionId=''; humanCompositionSelectionExplicit=false;
      writeNavigationState({lastSongId:song.id,selectedSectionId:restoreSectionId,selectedProposalId,selectedTakeId:restoreTakeId,comparisonSource:comparisonPreferences.source,includeTransition:comparisonPreferences.includeTransition});
      onSongOpened(song);
    }
    interactionHistory = ['Opened durable Song ' + song.name];
    durablePlan = null;
    planStatus = 'loading';
    planError = '';
    planNotice = '';
    planSaving = false;
    demoProposal = null;
    responseNote = '';
    durableTakes = [];
    selectedTakeId = restoreTakeId;
    takeEvaluation = null;
    takeReviewDraft = emptyTakeEvaluation();
    takeReviewSourceSections = [];
    takeReviewSourcePlanRevisionNumber = null;
    takeReviewState = 'idle';
    takeReviewError = '';
    takeReviewNotice = '';
    takeReviewRequest += 1;
    coproducerContext = { kind: 'song', id: song.id };
    coproducerContextChosenByUser = false;
    coproducerMessage = '';
    coproducerHistory = null;
    conversationLyrics = ''; conversationReferences = '';
    coproducerHistoryState = 'loading';
    coproducerHistoryError = '';
    coproducerNotice = '';
    coproducerAction = '';
    coproducerActionProposalId = '';
    onTakesLoaded([]);
    durableErrorTitle = '';
    durableError = '';
    assetError = '';
    durableState = 'loading-song';
    takesReadState='loading';takesReadError='';
    if (selection.kind === 'take') selection = { kind: 'none' };
    const currentSongId = song.id;
    const planRead = loadDurablePlan(currentSongId);
    const historyRead = loadCoproducerHistory(currentSongId);
    try {
      const takeResult = await listTakes(currentSongId);
      if (workspaceSource !== 'durable' || openedSong?.id !== currentSongId) return;
      durableTakes = reviewRoom && reviewTakeId
        ? takeResult.takes.filter((take) => take.id === reviewTakeId)
        : takeResult.takes;
      onTakesLoaded(durableTakes);
      takesReadState='ready';
      const restoredTake = selectedTakeId ? durableTakes.find((take) => take.id === selectedTakeId) ?? null : null;
      if (selectedTakeId && !restoredTake) {
        selectedTakeId = null;
        if (humanWorkspace) writeNavigationState({ selectedTakeId: null });
      } else if (restoredTake) {
        void loadTakeEvaluation(restoredTake);
      }
    } catch (cause) {
      if (workspaceSource !== 'durable' || openedSong?.id !== currentSongId) return;
      onTakesLoaded([]);
      takesReadState='error';takesReadError=errorText(cause);
    }
    await Promise.all([planRead,historyRead]);
    if(openedSong?.id!==currentSongId) return;
    if(durableState==='loading-song') durableState='ready';
    readDelayed=false;
    if(delayTimer) clearTimeout(delayTimer);
  }
  async function loadReviewRoomTarget() {
    if (!reviewRoom) return;
    if (!reviewProjectId || !reviewSongId || !reviewTakeId) {
      durableState = 'read-error';
      durableErrorTitle = 'Review target is incomplete';
      durableError = 'The Step 9 room requires its exact Project, Song, and Take IDs.';
      return;
    }
    durableState = 'loading-projects';
    durableErrorTitle = '';
    durableError = '';
    controlOnline = false;
    try {
      const health = await controlHealth();
      controlOnline = health.status === 'ok';
      if (!controlOnline) throw new Error('Control API health check did not return ok.');
      projects = (await listProjects()).projects;
      const project = projects.find((item) => item.id === reviewProjectId);
      if (!project) throw new Error('The configured Step 8 acceptance Project is unavailable.');
      selectedProjectId = project.id;
      durableState = 'loading-songs';
      songs = (await listSongs(project.id)).songs;
      const song = songs.find((item) => item.id === reviewSongId);
      if (!song) throw new Error('The configured Step 8 acceptance Song is unavailable in its source Project.');
      selectedSongId = song.id;
      await openDurableSong(project, song);
      if (openedSong?.id !== song.id) return;
      const take = durableTakes.find((item) => item.id === reviewTakeId);
      if (!take) {
        durableState = 'read-error';
        durableErrorTitle = 'Expected Step 8 Take is unavailable';
        durableError = 'The exact saved Take ID was not returned for this Song. No other Take was substituted.';
        return;
      }
      selectDurableTake(take);
      activeLens = 'discuss';
    } catch (cause) {
      durableState = controlOnline ? 'read-error' : 'unavailable';
      durableErrorTitle = controlOnline ? 'Step 8 source could not be opened' : 'Control plane unavailable';
      durableError = errorText(cause);
    }
  }
  async function loadSongIndex() {
    if(indexState==='loading') return;
    indexState='loading';indexError='';
    try { songIndex=(await listAllSongs()).songs;indexState='ready'; }
    catch(cause) { indexState='error';indexError=errorText(cause); }
  }
  async function resumeSong(songId: string, userInitiated = false) {
    if (userInitiated) explicitOpenRequested = true;
    takeSourceRequestId++;
    registeringTakeSourceId = '';
    takeSourceError = '';
    takeSourceNotice = '';
    arrangementRequestedTakeId = '';
    arrangementRequestedPreviewCandidateId = '';
    arrangementEstimateTarget = null;
    const request=++resumeRequest;
    showLegacyTools=false; reviewedPlanDirty=false; reviewedPlanWorking=false; humanArrangementDirty=false; legacyArrangementDirty=false;
    workspaceSource='durable';openedSong=null;openedProject=null;durablePlan=null;coproducerHistory=null;
    durableState='loading-song';durableError='';planStatus='loading';readDelayed=false;
    if(delayTimer) clearTimeout(delayTimer);
    delayTimer=setTimeout(()=>{if(request===resumeRequest)readDelayed=true;},8000);
    try {
      const result=await getSong(songId);
      if(request!==resumeRequest) return;
      await openDurableSong(null,result.song);
    } catch(cause) {
      if(request!==resumeRequest) return;
      durableState='read-error';durableError=errorText(cause);
      // If the remembered song no longer exists (404), retire the dead reference
      // so "Continue working" doesn't wedge on a stale ID. The song picker
      // (already loaded below) lets the user choose a valid song instead.
      if (cause instanceof ControlApiError && cause.status === 404) {
        lastOpenReference = null;
        onStaleSongReference(songId);
      }
      if(indexState==='idle') void loadSongIndex();
    } finally {
      if(request===resumeRequest) {readDelayed=false;if(delayTimer)clearTimeout(delayTimer);if(userInitiated)explicitOpenRequested=false;}
    }
  }
  function openHumanTools(view: 'plan'|'preview'|'commit'|'arrange') {
    activeLens=view;
    if (view==='arrange') arrangementPanelVisited=true;
    if (humanWorkspace) { showLegacyTools=false; void humanSongSurface?.openWorkspaceTool(view); return; }
    showLegacyTools=true;
  }
  onMount(() => {
    mounted=true;
    if (reviewRoom) void loadReviewRoomTarget();
    else if(humanWorkspace && !songToOpen) void loadSongIndex();
    const refreshAudio=()=>{if(!document.hidden && humanWorkspace && openedSong && !coproducerAction)void refreshSongAudio();};
    window.addEventListener('focus',refreshAudio);document.addEventListener('visibilitychange',refreshAudio);
    return()=>{mounted=false;resumeRequest+=1;if(delayTimer)clearTimeout(delayTimer);window.removeEventListener('focus',refreshAudio);document.removeEventListener('visibilitychange',refreshAudio);};
  });
  async function refreshDurableTakes(): Promise<void> {
    if (!openedSong || workspaceSource !== 'durable') return;
    const songId = openedSong.id;
    const result = await listTakes(songId);
    if (workspaceSource !== 'durable' || openedSong?.id !== songId) return;
    durableTakes = reviewRoom && reviewTakeId
      ? result.takes.filter((take) => take.id === reviewTakeId)
      : result.takes;
    onTakesLoaded(durableTakes);
    if (selectedTakeId && !durableTakes.some((take) => take.id === selectedTakeId)) {
      const staleTakeId = selectedTakeId;
      selectedTakeId = null;
      if (selection.kind === 'take' && selection.takeId === staleTakeId) selection = { kind: 'none' };
      if (humanWorkspace) writeNavigationState({ selectedTakeId: null });
    }
  }
  function selectCreatedTake(takeId: string): void {
    const take = durableTakes.find(item => item.id.toLowerCase() === takeId.toLowerCase());
    if (!take || !openedSong || workspaceSource !== 'durable') return;
    const currentLens = activeLens;
    selectDurableTake(take);
    activeLens = currentLens;
  }
  function playCommitTake(takeId: string): void {
    const take = durableTakes.find((item) => item.id === takeId);
    if (!take) return;
    selectDurableTake(take);
    onPlayDurable(take);
  }
  function showDemoSong() {
    if (!dev) return;
    if (coproducerAction) return;
    workspaceSource = 'demo';
    demoProposal = null;
    coproducerContext = null;
    responseNote = '';
    interactionHistory = ['Loaded the local fixture · plan revision ' + planRevision];
    if (selection.kind === 'take' || selection.kind === 'none' || !occurrences.some((item) => item.id === (selection.kind === 'section-instance' ? selection.instanceId : ''))) selection = { kind: 'section-instance', identityId: 'verse1', instanceId: 'verse1-1' };
  }
  function selectDurableTake(take: ControlTake) {
    selectedTakeId = take.id;
    selection = { kind: 'take', takeId: take.id };
    if (humanWorkspace && openedSong) writeNavigationState({ lastSongId: openedSong.id, selectedTakeId: take.id });
    void loadTakeEvaluation(take);
    onSelectDurableTake(take);
    activeLens = 'plan';
    responseNote = '';
    assetError = '';
    takeExportError = '';
    takeExportNotice = '';
  }
  const reviewTraits: TakeEvaluationTraitName[] = ['structure', 'melody', 'harmony', 'lyrics', 'vocal_phrasing', 'groove', 'drums', 'bass', 'guitar', 'tone', 'dynamics', 'transitions', 'ending'];
  function cloneTakeEvaluation(value: TakeEvaluationRead | null): TakeEvaluationInput {
    if (!value) return emptyTakeEvaluation();
    return {
      rating: value.rating ?? null,
      worked: [...(value.worked ?? [])],
      needsWork: [...(value.needsWork ?? [])],
      note: value.note ?? '',
      sections: (value.sections ?? []).map((section) => ({
        sectionInstanceId: section.sectionInstanceId,
        note: section.note ?? '',
        traits: section.traits.map((trait) => ({ ...trait }))
      }))
    };
  }
  async function loadTakeEvaluation(take: ControlTake) {
    const requestId = ++takeReviewRequest;
    const songId = openedSong?.id;
    selectedTakeId = take.id;
    takeReviewState = 'loading';
    takeReviewError = '';
    takeReviewNotice = '';
    takeEvaluation = null;
    takeReviewDraft = emptyTakeEvaluation();
    takeReviewSourceSections = take.sourcePlan?.sections ?? [];
    takeReviewSourcePlanRevisionNumber = take.sourcePlan?.revisionNumber ?? null;
    try {
      const result = await getTakeEvaluation(take.id);
      if (requestId !== takeReviewRequest || selectedTakeId !== take.id || openedSong?.id !== songId) return;
      takeEvaluation = result.evaluation;
      takeReviewDraft = cloneTakeEvaluation(result.evaluation);
      takeReviewState = 'ready';
    } catch (cause) {
      if (requestId !== takeReviewRequest || selectedTakeId !== take.id) return;
      takeReviewState = 'error';
      takeReviewError = errorText(cause);
    }
  }
  function reviewSection(sectionInstanceId: string): TakeEvaluationSectionInput {
    return takeReviewDraft.sections?.find((section) => section.sectionInstanceId === sectionInstanceId)
      ?? { sectionInstanceId, traits: [], note: '' };
  }
  function setReviewTrait(sectionInstanceId: string, trait: TakeEvaluationTraitName, state: TakeEvaluationTraitState) {
    const existing = reviewSection(sectionInstanceId);
    const traits = existing.traits.filter((item) => item.trait !== trait);
    traits.push({ trait, state });
    takeReviewDraft = {
      ...takeReviewDraft,
      sections: [
        ...(takeReviewDraft.sections ?? []).filter((section) => section.sectionInstanceId !== sectionInstanceId),
        { ...existing, traits }
      ]
    };
  }
  function setReviewSectionNote(sectionInstanceId: string, note: string) {
    const existing = reviewSection(sectionInstanceId);
    takeReviewDraft = {
      ...takeReviewDraft,
      sections: [
        ...(takeReviewDraft.sections ?? []).filter((section) => section.sectionInstanceId !== sectionInstanceId),
        { ...existing, note }
      ]
    };
  }
  async function persistTakeReview(clear = false): Promise<boolean> {
    if (!selectedDurableTake || takeReviewState === 'saving') return false;
    const take = selectedDurableTake;
    const songId = openedSong?.id;
    const input = clear ? emptyTakeEvaluation() : {
      ...takeReviewDraft,
      rating: takeReviewDraft.rating ?? null,
      worked: takeReviewDraft.worked ?? [],
      needsWork: takeReviewDraft.needsWork ?? [],
      note: takeReviewDraft.note ?? '',
      sections: takeReviewDraft.sections ?? []
    };
    takeReviewState = 'saving';
    takeReviewError = '';
    takeReviewNotice = '';
    try {
      const result = await saveTakeEvaluation(take.id, input);
      if (selectedTakeId !== take.id || openedSong?.id !== songId) return false;
      takeEvaluation = result.evaluation;
      takeReviewDraft = cloneTakeEvaluation(result.evaluation);
      durableTakes = durableTakes.map((item) => item.id === take.id ? { ...item, evaluation: result.evaluation } : item);
      takeReviewState = 'ready';
      takeReviewNotice = clear ? 'Saved review cleared.' : 'Review saved with this Take.';
      return true;
    } catch (cause) {
      takeReviewState = 'error';
      takeReviewError = `Review could not be saved (${errorText(cause)}). The Take context was not changed.`;
      return false;
    }
  }
  async function discussThisTake() {
    if (!selectedDurableTake || takeReviewState === 'loading' || takeReviewState === 'error') return;
    const take = selectedDurableTake;
    const saved = await persistTakeReview();
    if (!saved || !takeEvaluation) return;
    setCoproducerContext({ kind: 'take', id: take.id, evaluationId: takeEvaluation.id });
    activeLens = 'discuss';
    coproducerMessage = 'Help me turn my review of this Take into a visible Plan proposal. Preserve what I marked Keep, address the Change notes, and leave Unsure open for discussion. Keep the source lyrics intact unless I ask for a lyric change.';
    takeReviewNotice = 'Review saved. This Take and its saved evaluation are selected for discussion; no Plan change has been applied.';
  }
  async function downloadAsset(asset: ControlAssetReference, fileName: string) {
    assetLoadingId = asset.id;
    assetError = '';
    try {
      const response = await fetch(asset.contentUrl, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (cause) {
      assetError = `Asset unavailable: ${fileName} could not be retrieved (${errorText(cause)}).`;
    } finally {
      assetLoadingId = '';
    }
  }
  async function downloadTakeWav(take: ControlTake) {
    const asset = take.audio;
    const fileName = `take-${take.id}.wav`;
    if (downloadingTakeAssetIds.includes(asset.id)) return;
    downloadingTakeAssetIds = [...downloadingTakeAssetIds, asset.id];
    takeExportError = '';
    takeExportNotice = '';
    try {
      const response = await fetch(asset.contentUrl, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const responseType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (responseType && responseType !== asset.contentType.toLowerCase()) {
        throw new Error('The downloaded audio type does not match the saved Take.');
      }
      if (asset.contentType.toLowerCase() !== 'audio/wav') throw new Error('The selected Take is not stored as WAV audio.');
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== asset.byteCount) throw new Error('The downloaded byte count does not match the saved Take.');
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
      if (sha256.toLowerCase() !== asset.sha256.toLowerCase()) throw new Error('The downloaded SHA-256 does not match the saved Take.');
      const url = URL.createObjectURL(new Blob([bytes], { type: asset.contentType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      takeExportNotice = `Verified ${fileName}; browser download started.`;
    } catch (cause) {
      takeExportError = `Audio export failed: ${fileName} could not be verified and downloaded (${errorText(cause)}).`;
    } finally {
      downloadingTakeAssetIds = downloadingTakeAssetIds.filter((id) => id !== asset.id);
    }
  }
  async function downloadPlanMidi() {
    const song = openedSong;
    const revision = durablePlan?.currentRevision;
    if (!canDownloadPlanMidi || !song || !revision || midiExportState === 'checking') return;
    midiExportState = 'checking';
    midiExportError = '';
    midiExportNotice = '';
    try {
      const path = `/control/v1/songs/${encodeURIComponent(song.id)}/plan/midi?revisionId=${encodeURIComponent(revision.id)}`;
      const response = await fetch(path, { signal: AbortSignal.timeout(30000) });
      const verified = await verifyCompositionMidiResponse(response, revision.id, revision.revisionNumber);
      const url = URL.createObjectURL(new Blob([verified.arrayBuffer], { type: 'audio/midi' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = compositionMidiFilename(song.name, revision.revisionNumber);
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      midiExportNotice = `Verified MIDI for Plan revision ${revision.revisionNumber}; download started. This file contains editable notes and timing, not instrument audio.`;
    } catch (cause) {
      midiExportError = `MIDI export failed: ${errorText(cause)}. The current Plan was not changed.`;
    } finally {
      midiExportState = 'idle';
    }
  }
  function handleReconstructionSaved(ownerSongId: string) {
    if (openedSong?.id.toLowerCase() !== ownerSongId.toLowerCase()) return;
    void refreshDurableTakes().catch(() => {
      if (openedSong?.id.toLowerCase() === ownerSongId.toLowerCase()) takeExportNotice = 'The reconstruction is saved, but the Take list could not refresh. Reopen the Song to load it.';
    });
  }

  function handleSourceCatalogChanged(ownerSongId: string) {
    if (openedSong?.id !== ownerSongId) return;
    arrangementSourceRefreshToken++;
  }

  async function openKeptMixEstimates(clip: ArrangementClip) {
    if (!canOpenArrangement || registeringTakeSourceId || !durablePlan || !openedSong) return;
    const saved = durablePlan.currentRevision.document.arrangement?.clips.find(item => item.id === clip.id);
    const track = durablePlan.currentRevision.document.arrangement?.tracks.find(item => item.id === saved?.trackId);
    const take = durableTakes.find(item => item.id.toLowerCase() === saved?.source.takeId?.toLowerCase()
      && item.audio.id.toLowerCase() === saved?.source.assetId.toLowerCase()
      && item.audio.sha256?.toLowerCase() === saved?.source.sha256.toLowerCase());
    if (!saved || !track || track.kind === 'estimated_stem' || !take || JSON.stringify(saved) !== JSON.stringify(clip)) {
      takeSourceError = 'Load the current kept recording and its same-Song Take before opening editable estimates.';
      return;
    }
    await prepareTakeForArrange(take, undefined, structuredClone(saved));
  }

  async function prepareTakeForArrange(take: ControlTake, previewCandidateId?: string, estimateClip?: ArrangementClip) {
    if (!openedSong || registeringTakeSourceId) return;
    const songId = openedSong.id;
    const requestId = ++takeSourceRequestId;
    registeringTakeSourceId = take.id;
    takeSourceError = '';
    takeSourceNotice = '';
    arrangementRequestedTakeId = '';
    arrangementRequestedPreviewCandidateId = '';
    arrangementEstimateTarget = null;
    try {
      const result = await addTakeAudioSource(songId, take.id);
      handleSourceCatalogChanged(songId);
      if (requestId !== takeSourceRequestId || openedSong?.id !== songId) return;
      if (estimateClip) {
        const current = durablePlan?.currentRevision.document.arrangement?.clips.find(item => item.id === estimateClip.id);
        if (JSON.stringify(current) !== JSON.stringify(estimateClip)
          || result.source.asset.id.toLowerCase() !== estimateClip.source.assetId.toLowerCase()
          || result.source.asset.sha256?.toLowerCase() !== estimateClip.source.sha256.toLowerCase()
          || result.source.role !== 'source') throw new Error('The selected recording changed while its source was being prepared. Reopen the current recording to choose estimates.');
        arrangementEstimateTarget = { songId, clipId: estimateClip.id, assetId: estimateClip.source.assetId, sha256: estimateClip.source.sha256, requestId };
      }
      arrangementRequestedTakeId = take.id;
      arrangementRequestedPreviewCandidateId = previewCandidateId ?? '';
      arrangementPanelVisited = true;
      activeLens = 'arrange';
      showLegacyTools = false;
      takeSourceNotice = result.reused
        ? `${take.name} is ready in Arrange with ${result.source.sampleCount.toLocaleString()} decoded frames at ${result.source.decodeSampleRateHz.toLocaleString()} Hz.`
        : `${take.name} was hash-checked, decoded, and made available in Arrange (${result.source.sampleCount.toLocaleString()} frames at ${result.source.decodeSampleRateHz.toLocaleString()} Hz). The saved Take audio is unchanged.`;
    } catch (cause) {
      if (requestId !== takeSourceRequestId || openedSong?.id !== songId) return;
      takeSourceError = `The saved Take could not be prepared for Arrange: ${errorText(cause)}. Its audio and Take record were not changed.`;
    } finally {
      if (requestId === takeSourceRequestId) registeringTakeSourceId = '';
    }
  }
  function titleFor(occurrence: DisplayOccurrence) { return visibleIdentityMap[occurrence.identityId]?.title ?? 'Section'; }
  function stateLabel(state: State | SongPlanLyricsState) {
    const label = state.replaceAll('_', ' ');
    return label[0].toUpperCase() + label.slice(1);
  }
  function occurrenceNumber(occurrence: DisplayOccurrence) {
    if (workspaceSource === 'durable') return occurrence.occurrence;
    return visibleOccurrences.filter((item) => item.identityId === occurrence.identityId).findIndex((item) => item.id === occurrence.id) + 1;
  }
  function sameIdentityCount(occurrence: DisplayOccurrence) {
    return visibleOccurrences.filter((item) => item.identityId === occurrence.identityId).length;
  }
  function selectOccurrence(occurrence: DisplayOccurrence) {
    selection = { kind: 'section-instance', identityId: occurrence.identityId, instanceId: occurrence.id };
    if (workspaceSource === 'durable') chooseCoproducerContext('section_instance', occurrence.id);
    if (humanWorkspace && workspaceSource === 'durable') {
      humanCompositionSelection = defaultCompositionSelection(durablePlan, occurrence.id);
      humanCompositionSelectionRevisionId = durablePlan?.currentRevision.id ?? '';
      humanCompositionSelectionExplicit = false;
    }
    responseNote = '';
  }
  function startDiscussion() {
    if (!selectedIdentity || !selectedOccurrence) return;
    activeLens = 'discuss';
    discussionOpen = true;
    intent = selectedIdentity.id === 'chorusA' || selectedIdentity.title.toLowerCase() === 'chorus a' ? fixtureIntent : '';
    responseNote = '';
  }
  function prepareProposal() {
    if (workspaceSource !== 'demo') return;
    const isChorusA = selectedIdentity && (selectedIdentity.id === 'chorusA' || selectedIdentity.title.toLowerCase() === 'chorus a');
    if (!selectedIdentity || !isChorusA || chorusOccurrences.length !== 3) {
      responseNote = 'This deterministic example requires a Chorus A identity with exactly three occurrences. Select one of its occurrences to continue.';
      return;
    }
    if (!intent.trim()) {
      responseNote = 'Add the musical change you want to see proposed.';
      return;
    }
    const normalizedIntent = intent.toLowerCase().replace(/[.,!?\s]+/g, ' ').trim();
    const normalizedFixtureIntent = fixtureIntent.toLowerCase().replace(/[.,!?\s]+/g, ' ').trim();
    if (normalizedIntent !== normalizedFixtureIntent) {
      responseNote = 'This deterministic example only accepts its exact sentence. It does not interpret other wording or call an AI service.';
      return;
    }
    const targetOccurrences = [...chorusOccurrences].sort((a, b) => a.order - b.order);
    demoProposal = {
      identityId: selectedIdentity.id,
      intent: intent.trim(),
      treatments: [
        { instanceId: targetOccurrences[0].id, label: 'restrained' },
        { instanceId: targetOccurrences[1].id, label: 'heavier' },
        { instanceId: targetOccurrences[2].id, label: 'largest · final' }
      ]
    };
    activeLens = 'plan';
    responseNote = '';
  }
  function dismissProposal() {
    if (!demoProposal) return;
    interactionHistory = [...interactionHistory, 'Dismissed the proposed Chorus A occurrence change · plan unchanged'];
    demoProposal = null;
    responseNote = 'Dismissed. The plan remains unchanged.';
  }
  async function applyProposal() {
    if (workspaceSource !== 'demo' || !demoProposal || selectedIdentity?.id !== demoProposal.identityId) return;
    const change = demoProposal;
    previousOccurrences = occurrences.map((item) => ({ ...item }));
    occurrences = occurrences.map((item) => {
      const treatment = change.treatments.find((candidate) => candidate.instanceId === item.id);
      return treatment ? { ...item, treatment: treatment.label } : item;
    });
    planRevision += 1;
    latestDemoChange = 'Chorus A now has a restrained first, heavier second, and largest final occurrence.';
    interactionHistory = [...interactionHistory, `Revision ${planRevision} · Applied Chorus A occurrence treatments`];
    demoProposal = null;
    responseNote = 'Applied to this local fixture. All three instances now show their changed treatment.';
    activeLens = 'plan';
  }
  async function saveDurableRevision(document: SongPlanDocument, summary: string, origin: 'user_edit' | 'restore' = 'user_edit', restoreFromRevisionId?: string) {
    if (!openedSong || !durablePlan || planControlsDisabled) return false;
    const songId = openedSong.id;
    const baseRevisionId = durablePlan.currentRevision.id;
    const input: SongPlanRevisionInput = {
      baseRevisionId,
      document,
      origin,
      summary,
      ...(restoreFromRevisionId ? { restoreFromRevisionId } : {})
    };
    planSaving = true;
    planNotice = '';
    responseNote = '';
    try {
      const result = await appendSongPlanRevision(songId, input);
      durablePlan = result.plan;
      planStatus = 'ready';
      planError = '';
      choosePlanSelection(result.plan);
      latestDurableChange = summary;
      interactionHistory = [...interactionHistory, `Revision ${result.plan.currentRevision.revisionNumber} · ${summary}`];
      await loadCoproducerHistory(songId);
      responseNote = `Saved as Song Plan revision ${result.plan.currentRevision.revisionNumber}.`;
      return true;
    } catch (cause) {
      if (cause instanceof ControlApiError && cause.status === 409) {
        await loadDurablePlan(songId);
        await loadCoproducerHistory(songId);
        planNotice = 'The plan changed elsewhere. The latest revision was reloaded; this edit was not retried. Review it before making another change.';
        responseNote = planNotice;
      } else {
        const message = errorText(cause);
        await loadDurablePlan(songId);
        await loadCoproducerHistory(songId);
        planError = `Save failed (${message}). The plan was refreshed to check whether the write reached the server. Review it, then use Reload Plan to enable editing.`;
        planNotice = planError;
      }
      return false;
    } finally {
      planSaving = false;
    }
  }
  async function saveArrangementRevision(arrangement: ArrangementDocument, summary: string, baseRevisionId?: string) {
    if (baseRevisionId && durablePlan?.currentRevision.id !== baseRevisionId) return false;
    if (!durablePlan || !openedSong || workspaceSource !== 'durable') return false;
    const document: SongPlanDocument = { ...durablePlan.currentRevision.document, arrangement };
    return saveDurableRevision(document, summary);
  }
  async function undoDurableChange() {
    const target = durablePlan?.undoTarget;
    if (!target || !durablePlan || planControlsDisabled) return;
    const restored=await saveDurableRevision(target.document, `Restored revision ${target.revisionNumber}`, 'restore', target.id);
    if(restored && humanWorkspace) await refreshSongAudio();
  }
  async function undoLastChange() {
    if (workspaceSource === 'durable') {
      await undoDurableChange();
      return;
    }
    if (!previousOccurrences) return;
    occurrences = previousOccurrences.map((item) => ({ ...item }));
    previousOccurrences = null;
    planRevision += 1;
    latestDemoChange = 'Undid the Chorus A treatment change; the three instances are back to the shared fixture state.';
    interactionHistory = [...interactionHistory, `Revision ${planRevision} · Undid the Chorus A treatment change`];
    responseNote = 'Undone locally. The plan state has been restored.';
  }
  async function createDurablePlan() {
    if (!openedSong || planStatus !== 'missing' || planSaving || audioCreateWorking || planError) return;
    const songId = openedSong.id;
    planSaving = true;
    planNotice = '';
    try {
      const result = await createSongPlan(songId);
      durablePlan = result.plan;
      planStatus = 'ready';
      planError = '';
      choosePlanSelection(result.plan);
      latestDurableChange = 'Created the initial durable Song Plan.';
      interactionHistory = [...interactionHistory, `Revision ${result.plan.currentRevision.revisionNumber} · Created the Song Plan`];
      responseNote = 'The durable Song Plan is ready. Add a section to begin.';
    } catch (cause) {
      const conflict = cause instanceof ControlApiError && cause.status === 409;
      const message = errorText(cause);
      await loadDurablePlan(songId);
      if (conflict) {
        planNotice = 'A Song Plan was created elsewhere. The latest Plan was reloaded; no duplicate was created.';
        responseNote = planNotice;
      } else {
        planError = `Create failed (${message}). The Plan was refreshed to check whether it was created. Review it, then use Reload Plan before editing.`;
        planNotice = planError;
      }
    } finally {
      planSaving = false;
    }
  }
  function normalizedDocument(document: SongPlanDocument, instances: SongPlanDocument['sectionInstances']): SongPlanDocument {
    const counts = new Map<string, number>();
    const sectionInstances = instances.map((item, index) => {
      const occurrence = (counts.get(item.sectionDefinitionId) ?? 0) + 1;
      counts.set(item.sectionDefinitionId, occurrence);
      return { ...item, order: index + 1, occurrence };
    });
    return { ...document, sectionInstances };
  }
  async function addDurableSection() {
    const document = durablePlan?.currentRevision.document;
    const name = newSectionName.trim();
    if (!document || !name || planControlsDisabled) return;
    const definitionId = crypto.randomUUID();
    const revisedDocument: SongPlanDocument = {
      ...document,
      sectionDefinitions: [...document.sectionDefinitions, {
        id: definitionId,
        name,
        kind: 'section',
        status: 'open',
        lyricsState: 'open',
        musicalNotes: '',
        preserveState: 'open',
        abc: { state: 'none' }
      }],
      sectionInstances: normalizedDocument(document, [...document.sectionInstances].sort((a, b) => a.order - b.order).concat({
        id: crypto.randomUUID(), sectionDefinitionId: definitionId,
        order: document.sectionInstances.length + 1, occurrence: 1, treatment: 'Open treatment'
      })).sectionInstances
    };
    if (await saveDurableRevision(revisedDocument, `Added section ${name}`)) {
      newSectionName = '';
      responseNote = `Added “${name}” to the durable Song Plan.`;
    }
  }
  async function addDurableOccurrence() {
    const document = durablePlan?.currentRevision.document;
    if (!document || !selectedIdentity || planControlsDisabled) return;
    const existing = document.sectionInstances.filter((item) => item.sectionDefinitionId === selectedIdentity.id).sort((a, b) => a.occurrence - b.occurrence);
    const revisedDocument = normalizedDocument(document, [...document.sectionInstances].sort((a, b) => a.order - b.order).concat({
      id: crypto.randomUUID(), sectionDefinitionId: selectedIdentity.id,
      order: document.sectionInstances.length + 1, occurrence: existing.length + 1,
      treatment: existing.at(-1)?.treatment ?? 'Open treatment'
    }));
    if (await saveDurableRevision(revisedDocument, `Added an occurrence of ${selectedIdentity.title}`)) {
      responseNote = `Added an occurrence using the shared “${selectedIdentity.title}” identity.`;
    }
  }
  async function saveIdentityEdits() {
    const document = durablePlan?.currentRevision.document;
    if (!document || !selectedIdentity || planControlsDisabled || !identityDraftName.trim()) return;
    const revisedDocument: SongPlanDocument = {
      ...document,
      sectionDefinitions: document.sectionDefinitions.map((item) => item.id === selectedIdentity.id ? {
        ...item,
        name: identityDraftName.trim(),
        status: identityDraftStatus,
        lyricsState: identityDraftLyrics,
        musicalNotes: identityDraftNotes,
        preserveState: identityDraftPreserve
      } : item)
    };
    if (await saveDurableRevision(revisedDocument, `Updated shared section ${identityDraftName.trim()}`)) {
      responseNote = `Saved shared identity “${identityDraftName.trim()}” and its ${visibleOccurrences.filter((item) => item.identityId === selectedIdentity.id).length} occurrence(s).`;
    }
  }
  async function saveOccurrenceTreatment() {
    const document = durablePlan?.currentRevision.document;
    if (!document || !selectedOccurrence || planControlsDisabled || !occurrenceDraftTreatment.trim()) return;
    const revisedDocument: SongPlanDocument = {
      ...document,
      sectionInstances: document.sectionInstances.map((item) => item.id === selectedOccurrence.id ? { ...item, treatment: occurrenceDraftTreatment.trim() } : item)
    };
    await saveDurableRevision(revisedDocument, `Updated ${selectedIdentity?.title ?? 'section'} occurrence treatment`);
  }
  async function moveDurableOccurrence(delta: -1 | 1) {
    const document = durablePlan?.currentRevision.document;
    if (!document || !selectedOccurrence || planControlsDisabled) return;
    const ordered = [...document.sectionInstances].sort((a, b) => a.order - b.order);
    const index = ordered.findIndex((item) => item.id === selectedOccurrence.id);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return;
    [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
    const revisedDocument = normalizedDocument(document, ordered);
    await saveDurableRevision(revisedDocument, `Moved ${selectedIdentity?.title ?? 'section'} occurrence to position ${nextIndex + 1}`);
  }
  async function removeDurableOccurrence() {
    const document = durablePlan?.currentRevision.document;
    if (!document || !selectedOccurrence || planControlsDisabled) return;
    const remaining = document.sectionInstances.filter((item) => item.id !== selectedOccurrence.id).sort((a, b) => a.order - b.order);
    const revisedDocument = normalizedDocument(document, remaining);
    await saveDurableRevision(revisedDocument, `Removed ${selectedIdentity?.title ?? 'section'} occurrence`);
  }
  function returnToProposalTarget() {
    const firstTreatment = demoProposal?.treatments[0];
    const target = firstTreatment ? visibleOccurrences.find((item) => item.id === firstTreatment.instanceId) : null;
    if (target) {
      selectOccurrence(target);
      activeLens = 'plan';
    }
  }
</script>

{#if !humanWorkspace && openedSong && durablePlan}
  {#key openedSong.id}
    <ReviewedPlan bind:alternativeSelection={selectedAlternative} alternativeChatActive={!!alternativeEditTarget && alternativeEditTarget.selection.draftId===selectedAlternative?.draftId && alternativeEditTarget.selection.materialSha256===selectedAlternative?.materialSha256} alternativeChatLocked={!!coproducerMessage.trim() || !!coproducerAction || durableProposalInFlight} onEditAlternativeInChat={editAlternativeInChat} onAlternativeApplied={followAppliedAlternative} onGenerateAlternative={generateSavedAlternative} alternativeGenerationDisabled={songAudioBusy||songAudioLoading||songAudioInFlight||songAudioReadPending||!!songAudioError} externalBusy={invalidProposalRevisionInFlight} onUseCandidateTake={(take, _previewSetId, candidateId) => void prepareTakeForArrange(take, candidateId)} performerBlocked={invalidProposalRevisionInFlight||planSaving||audioCreateWorking||humanArrangementDirty||legacyArrangementDirty} bind:hasUnsavedChanges={reviewedPlanDirty} bind:working={reviewedPlanWorking} {scoreFocused} songId={openedSong.id} engineeringFixture={openedSong.engineeringFixture===true} plan={durablePlan} initialBrief={openedSong.id===initialPlanSongId?initialPlanBrief:''} preparingInitialPlan={openedSong.id===initialPlanSongId&&preparingInitialPlan} onSaved={saved=>{if(saved.songId.toLowerCase()!==openedSong?.id.toLowerCase())return;durablePlan=saved;planStatus='ready';choosePlanSelection(saved);void refreshSongAudio(saved.songId);}} onRefresh={()=>void reloadCoproducerHistory()} onSourceCatalogChanged={handleSourceCatalogChanged} selectedMusicalOccurrence={rationalOccurrenceId} onMusicalSelection={selected=>{rationalSelection=selected;rationalOccurrenceId=selected.occurrenceId;coproducerContextChosenByUser=false;conversationScope='selected-section';}} proposalHistoryKey={(coproducerHistory?.proposals||[]).map(item=>`${item.id}:${item.status}`).join('|')} />
  {/key}
{/if}
{#if humanWorkspace}
  <div class:human-surface-hidden={showLegacyTools}>
  <HumanSongSurface bind:this={humanSongSurface}
    unsavedChanges={reviewedPlanDirty||humanArrangementDirty||legacyArrangementDirty||coproducerUnsavedPlanEdits} focusDetails={scoreFocused} managedProposalId={reviewedPlanProposalId} song={openedSong} plan={durablePlan} songs={songIndex} {indexState} {indexError}
    opening={durableState==='loading-song' && !openedSong} delayed={readDelayed} openError={durableState==='read-error' ? durableError : ''}
    planState={planStatus} {planError} history={coproducerHistory} historyState={coproducerHistoryState} historyError={coproducerHistoryError}
    {invalidProposalRevisions} {revisableInvalidProposalIds} {revisingInvalidProposalId} {invalidProposalRevisionUncertain} {invalidProposalRevisionError}
    onReviseInvalidProposal={item=>void reviseSavedInvalidProposal(item)} onRefreshInvalidProposal={item=>void refreshInvalidProposalRevision(item)}
    {recoverableOutlines} {recoverableOutlineIds} {recoveringOutlineId} {outlineRecoveryUncertain} {outlineRecoveryRefreshing} {outlineRecoveryNotice} {outlineRecoveryError}
    onRecoverOutline={item=>void recoverSavedOutline(item)} onRefreshOutlineRecovery={()=>void refreshOutlineRecovery()}
    selectedSectionId={durablePlan?.currentRevision.document.musicalPlan?rationalOccurrenceId:selectedInstanceId} {selectedProposalId} {comparisonPreferences} compositionSelection={humanCompositionSelection} writtenSelectionActive={scoreFocused || humanCompositionSelectionExplicit} canUndo={humanCanUndo} bind:message={coproducerMessage}
    {planAuditions} {canFinalizePlanAudio} {finalizingPlanAudio} onFinalizePlanAudio={()=>void finalizePlanAudio()} onRevisitPlanSection={revisitPlanSection}
    canPropose={humanCanPropose} canAudition={humanCanAudition} {requestMode} onRequestModeChange={setConversationMode} {audioCreateWorking} {songAudioAction} {songAudioActions} {songAudioBusy} {songAudioLoading} {songAudioError} {songAudioUncertain} {canKeepSongAudio} {canKeepAudioPlan} onContinueAudioPlan={selection=>void resumeSongAudio(selection)} onKeepAudioPlan={stepId=>void keepSongAudio(stepId)} onUseAudioPlanSource={useAudioPlanSource} {canResumeSongAudio} {canRecoverSongAudio} onSelectSongAudio={id=>void refreshSongAudio(undefined,id)} onResumeSongAudio={()=>void resumeSongAudio()} onRecoverSongAudio={()=>void recoverSongAudioRequest()} onRefreshSongAudio={()=>void refreshSongAudio()} onKeepSongAudio={()=>void keepSongAudio()} action={coproducerAction} notice={alternativeEditState?.error || [coproducerNotice, freshRequestNotice].filter(Boolean).join(' ')}
    alternativeSelected={!!selectedAlternative} alternativeEditLocked={durableProposalInFlight||songAudioReadPending} alternativeEditLabel={alternativeEditState?.label ?? ''} onClearAlternativeEdit={clearAlternativeEdit}
    {appliedSourceSelections} {sourceSelectionStatus} {sourceSelectionNotice} onApplySourceSelection={applyConversationSource} onRemoveSourceSelection={removeConversationSource}
    conversationSourceLabel={sourceSelectionStatus !== 'ready' ? 'Saved source choices need checking' : appliedSourceSelections.length ? appliedSourceSelections.map(appliedSourceLabel).join(' • ') : coproducerContextChosenByUser && coproducerContext && ['audio_asset','audio_region'].includes(coproducerContext.kind) ? coproducerContext.label || 'Selected recording' : ''} onClearConversationSource={clearConversationSource}
    {conversationScope} conversationContextLabel={conversationScope==='song' ? 'Whole Song' : coproducerContextChosenByUser && coproducerContext?.label ? coproducerContext.label : (scoreFocused ? rationalSelectionLabel : null) ?? durablePlan?.currentRevision.document.musicalPlan?.occurrences.find(item=>item.id===rationalOccurrenceId)?.name ?? selectedIdentity?.title ?? 'Selected music'} onConversationScopeChange={scope=>conversationScope=scope}
    conversationMode={true} {creationMode} bind:styleText={conversationStyle} bind:newSongName bind:lyricsText={conversationLyrics} bind:referenceNotes={conversationReferences} onNewSong={startConversationalSong} onStartWithRecording={()=>void startRecordingSong()} onOpenSourcePassage={clip=>void openSourcePassage(clip)}
    takes={durableTakes} takesState={takesReadState} takesError={takesReadError}
    canOpenArrange={canOpenArrangement} arrangementActive={activeLens==='arrange'} arrangementPanelVisited={arrangementPanelVisited}
    canDownloadMidi={canDownloadPlanMidi} midiExportState={midiExportState} {midiExportError} {midiExportNotice} onDownloadMidi={()=>void downloadPlanMidi()}
    requestedTakeId={arrangementRequestedTakeId} sourceRefreshToken={arrangementSourceRefreshToken}
    requestedPreviewCandidateId={arrangementRequestedPreviewCandidateId} requestedEstimateTarget={arrangementEstimateTarget}
    onOpenKeptMixEstimates={clip=>void openKeptMixEstimates(clip)}
    bind:arrangementDirty={humanArrangementDirty} arrangementDisabled={planControlsDisabled} onSaveArrangement={saveArrangementRevision}
    {selectedTakeId} {downloadingTakeAssetIds} {takeExportError} {takeExportNotice}
    {registeringTakeSourceId} {takeSourceError} {takeSourceNotice}
    {canKeep} {canDismiss} isCurrent={proposalIsCurrent} diffFor={getOperationDiff}
    canAuditionProposal={proposalOperationsAreSafe}
    onOpen={id=>{openSavedSong(id);}} onLoadSongs={()=>void loadSongIndex()}
    onRetry={()=>void resumeSong(lastOpenReference ?? songToOpen ?? '')} onReloadPlan={()=>void reloadDurablePlan()}
    onReloadHistory={()=>void reloadCoproducerHistory()} onSelectSection={selectHumanSection} onSelectProposal={selectHumanProposal}
    onCompositionSelectionChange={selectHumanCompositionTarget} onPreferences={saveComparisonPreferences} onKeep={item=>void applyDurableCoproducerProposal(item)} onDismiss={item=>void dismissDurableCoproducerProposal(item)} onUndo={()=>void undoLastChange()}
    onDiscuss={()=>void submitConversation()} onAudition={()=>void submitConversation(true)} onTools={openHumanTools} onReturnToSong={()=>activeLens='discuss'} onSelectTake={selectDurableTake} onPlayTake={take=>onPlayDurable(take)} onDownloadTake={take=>void downloadTakeWav(take)} onPrepareTakeForArrange={take=>void prepareTakeForArrange(take)} onContextSelection={selectLinkedCoproducerContext} onSourceCatalogChanged={handleSourceCatalogChanged} onReconstructionSaved={handleReconstructionSaved}
  >
    <svelte:fragment slot="song-workflow" let:sourceReferenceFocusRequest>
      {#if openedSong && durablePlan}{#key openedSong.id}
        <fieldset class="audio-mutation-controls" disabled={audioCreateWorking}>
        <ReviewedPlan bind:alternativeSelection={selectedAlternative} alternativeChatActive={!!alternativeEditTarget && alternativeEditTarget.selection.draftId===selectedAlternative?.draftId && alternativeEditTarget.selection.materialSha256===selectedAlternative?.materialSha256} alternativeChatLocked={!!coproducerMessage.trim() || !!coproducerAction || durableProposalInFlight} onEditAlternativeInChat={editAlternativeInChat} onAlternativeApplied={followAppliedAlternative} onGenerateAlternative={generateSavedAlternative} alternativeGenerationDisabled={songAudioBusy||songAudioLoading||songAudioInFlight||songAudioReadPending||!!songAudioError} compact={true} {sourceReferenceFocusRequest} externalBusy={invalidProposalRevisionInFlight||outlineRecoveryUncertain||outlineRecoveryRefreshing||planSaving||audioCreateWorking||!!coproducerAction} bind:visibleProposalId={reviewedPlanProposalId} onUseCandidateTake={(take, _previewSetId, candidateId) => void prepareTakeForArrange(take, candidateId)} performerBlocked={invalidProposalRevisionInFlight||planSaving||audioCreateWorking||humanArrangementDirty||legacyArrangementDirty} bind:hasUnsavedChanges={reviewedPlanDirty} bind:working={reviewedPlanWorking} {scoreFocused} songId={openedSong.id} engineeringFixture={openedSong.engineeringFixture===true} plan={durablePlan} initialBrief={openedSong.id===initialPlanSongId?initialPlanBrief:''} preparingInitialPlan={openedSong.id===initialPlanSongId&&preparingInitialPlan} onSaved={saved=>{if(saved.songId.toLowerCase()!==openedSong?.id.toLowerCase())return;durablePlan=saved;planStatus='ready';choosePlanSelection(saved);void refreshSongAudio(saved.songId);}} onRefresh={()=>void reloadCoproducerHistory()} onSourceCatalogChanged={handleSourceCatalogChanged} selectedMusicalOccurrence={rationalOccurrenceId} onMusicalSelection={selected=>{rationalSelection=selected;rationalOccurrenceId=selected.occurrenceId;coproducerContextChosenByUser=false;conversationScope='selected-section';}} proposalHistoryKey={(coproducerHistory?.proposals||[]).map(item=>`${item.id}:${item.status}`).join('|')} />
        </fieldset>
      {/key}{/if}
    </svelte:fragment>
    <svelte:fragment slot="preview-workflow">
      {#if openedSong && durablePlan}<fieldset class="preview-controls" disabled={audioCreateWorking||songAudioBusy||!!coproducerAction}>
        <SectionPreviewPanel songId={openedSong.id} plan={durablePlan} section={selectedPreviewContext} planState={planStatus}
          onPlanChanged={handlePreviewPlanChanged} onContextSelection={selectLinkedCoproducerContext}
          onUseCandidateTake={(take,_previewSetId,candidateId)=>void prepareTakeForArrange(take,candidateId)} />
      </fieldset>{/if}
    </svelte:fragment>
    <svelte:fragment slot="audio-workflow" let:onOriginalAudio>
      {#if openedSong}
        <CommitPanel
          simpleMode={true}
          disabled={audioCreateDisabled}
          bind:working={audioCreateWorking}
          songId={openedSong.id}
          songName={openedSong.name}
          plan={durablePlan}
          takes={durableTakes}
          onRefreshTakes={refreshDurableTakes}
          onTakeReady={selectCreatedTake}
          {onOriginalAudio}
          onPlayTake={playCommitTake}
        />
      {/if}
    </svelte:fragment>
  </HumanSongSurface>
  </div>
{/if}
{#if !humanWorkspace || showLegacyTools}
{#if humanWorkspace}<button class="return-to-music" onclick={()=>showLegacyTools=false}>Back to the Song</button>{/if}
<section class="song-workspace" aria-labelledby="song-title">
  <div class="song-heading">
    <div>
      {#if reviewRoom}
        <p class="workspace-eyebrow">Step 9 · Full Take review</p>
        <h2 id="song-title">{openedSong?.name ?? 'Opening exact Step 8 source…'}</h2>
        <p class="song-identity">{openedProject?.name ?? 'Acceptance Project'} <span>·</span> exact saved Take review <span>·</span> {durablePlan ? 'Plan revision ' + durablePlan.currentRevision.revisionNumber : planStatus === 'loading' ? 'Loading source Plan…' : 'Source Plan unavailable'}</p>
      {:else if workspaceSource === 'durable' && openedSong}
        <p class="workspace-eyebrow">Durable Song · read from the local control plane</p>
        <h2 id="song-title">{openedSong.name}</h2>
        <p class="song-identity">{openedProject?.name ?? 'Project name unavailable'} <span>/</span> Project {openedProject?.id ?? 'not recorded'} <span>·</span> Song {openedSong.id} <span>·</span> {durablePlan ? 'Plan revision ' + durablePlan.currentRevision.revisionNumber : planStatus === 'missing' ? 'Plan not created' : planStatus === 'loading' ? 'Loading Plan…' : 'Plan unavailable'}</p>
      {:else}
        <p class="workspace-eyebrow">Demo Song · local fixture</p>
        <h2 id="song-title">Room for the Weight</h2>
        <p class="song-identity">Demo Project <span>/</span> song-fixture-01 <span>·</span> Plan revision {planRevision} <small>not saved</small></p>
      {/if}
    </div>
    {#if !reviewRoom}<div class="lens-switcher" aria-label="Song views">
      <button class:chosen={activeLens === 'discuss'} aria-pressed={activeLens === 'discuss'} onclick={() => activeLens = 'discuss'}>Discuss</button>
      <button class:chosen={activeLens === 'plan'} aria-pressed={activeLens === 'plan'} onclick={() => activeLens = 'plan'}>Plan</button>
      <button class:chosen={activeLens === 'preview'} aria-pressed={activeLens === 'preview'} onclick={() => activeLens = 'preview'}>Preview</button>
      <button class:chosen={activeLens === 'commit'} aria-pressed={activeLens === 'commit'} onclick={() => openHumanTools('commit')} disabled={workspaceSource !== 'durable' || !openedSong} title={workspaceSource === 'durable' ? 'Commit this saved Song' : 'Open a saved Song to commit a full-song render'}>Commit</button>
      <button class:chosen={activeLens === 'arrange'} aria-pressed={activeLens === 'arrange'} onclick={() => openHumanTools('arrange')} disabled={!canOpenArrangement} title={canOpenArrangement ? 'Arrange saved audio inside this Song Plan' : 'Open a saved Song and load its current Plan revision to arrange'}>Arrange</button>
    </div>{/if}
  </div>

  {#if reviewRoom && !openedSong}
    <section class="surface review-load-state" aria-live="polite" aria-busy={durableState === 'loading-projects' || durableState === 'loading-songs' || durableState === 'loading-song'}>
      {#if ['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)}
        <p role="status">Resolving the configured Project, Song, and exact Step 8 Take…</p>
      {:else}
        <p class="error-message" role="alert"><strong>{durableErrorTitle || 'Review source unavailable'}.</strong> {durableError}</p>
        <button class="durable-load-button" onclick={() => void loadReviewRoomTarget()}>Retry exact source lookup</button>
      {/if}
    </section>
  {/if}

  {#if !reviewRoom}<section class="surface durable-picker" aria-labelledby="durable-picker-title">
    <div class="durable-picker-head">
      <div>
        <p class="workspace-eyebrow">Read-only durable library</p>
        <h3 id="durable-picker-title">Open a saved Project / Song</h3>
        <p class="context-explainer">Reads existing records and assets. This control does not create, import, or generate anything.</p>
      </div>
      <div class="durable-actions">
        {#if dev && workspaceSource === 'durable'}<button onclick={showDemoSong} disabled={!!coproducerAction}>Show Demo Song</button>{/if}
        <button class="durable-load-button" onclick={() => void loadDurableCatalog()} disabled={['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)}>
          {durableState === 'loading-projects' ? 'Loading Projects…' : projects.length ? 'Refresh durable list' : 'Load durable songs'}
        </button>
      </div>
    </div>
    {#if ['loading-songs', 'loading-song'].includes(durableState)}<p class="durable-message" role="status">{durableState === 'loading-song' ? `Loading Song “${openedSong?.name ?? selectedSong?.name ?? ''}”…` : 'Loading Songs for this Project…'}</p>{/if}
    {#if projects.length}
      <div class="durable-picker-grid">
        <label>Project
          <select aria-label="Durable Project" value={selectedProjectId} disabled={['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)} onchange={(event) => void loadSongsForProject(event.currentTarget.value)}>
            {#each projects as project (project.id)}<option value={project.id}>{project.name}</option>{/each}
          </select>
        </label>
        <label>Song
          <select aria-label="Durable Song" bind:value={selectedSongId} disabled={!songs.length || ['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)}>
            {#each songs as song (song.id)}<option value={song.id}>{song.name}</option>{/each}
          </select>
        </label>
        <button class="open-song-button" onclick={() => void openDurableSong()} disabled={!selectedSongId || !!coproducerAction || ['loading-projects', 'loading-songs', 'loading-song'].includes(durableState)}>Open selected Song</button>
      </div>
    {/if}
    {#if durableState === 'idle'}<p class="durable-message">The Demo Song is local prototype data. Load the durable list to open a real saved Song.</p>{/if}
    {#if durableState === 'empty'}<p class="durable-message" role="status">{durableErrorTitle || 'No durable songs'}.</p>{/if}
    {#if durableState === 'unavailable' || durableState === 'read-error'}
      <p class="durable-message error-message" role="alert"><strong>{durableErrorTitle || 'Durable read failed'}.</strong> {controlOnline ? 'The Control API is online, but this read failed.' : 'The Demo Song remains available; durable data was not substituted.'} {durableError}</p>
    {/if}
  </section>{/if}

  {#if !reviewRoom || openedSong}<div class="workspace-grid" class:review-room-grid={reviewRoom}>
    <div class="plan-column">
      {#if !reviewRoom}
      <section class="surface section-board" aria-labelledby="section-sequence-title">
        <div class="board-heading">
          <div>
            <p class="workspace-eyebrow">{workspaceSource === 'durable' ? durablePlan ? 'Song Plan · revision ' + durablePlan.currentRevision.revisionNumber : planStatus === 'missing' ? 'Song Plan · not created' : 'Song Plan' : 'Demo Plan · revision ' + planRevision}</p>
            <h3 id="section-sequence-title">{workspaceSource === 'durable' ? 'Song sequence' : 'Demo Song sequence'}</h3>
          </div>
          {#if workspaceSource === 'demo'}<span class="fixture-pill">Local fixture · not saved</span>{:else if durablePlan}<span class="fixture-pill">Revision {durablePlan.currentRevision.revisionNumber} · {durablePlan.currentRevision.origin}</span>{/if}
        </div>
        {#if workspaceSource === 'durable'}
          {#if planStatus === 'loading'}
            <p class="durable-message" role="status">Loading the durable Song Plan…</p>
          {:else if planStatus === 'error'}
            <p class="durable-message error-message" role="alert"><strong>Song Plan could not be loaded.</strong> The Demo Plan has not been substituted. {planError}</p>
            <button class="plan-action" onclick={() => void reloadDurablePlan()} disabled={planSaving}>Reload Plan</button>
          {:else if planStatus === 'missing'}
            {#if planError}<p class="durable-message error-message" role="alert">{planError}</p><button class="plan-action" onclick={() => void reloadDurablePlan()} disabled={planSaving}>Reload Plan</button>{:else}<p class="durable-message">This Song has no Plan yet. Create an empty versioned Plan, then add its sections.</p><button class="plan-action primary" onclick={() => void createDurablePlan()} disabled={planSaving || !!planError}>{planSaving ? 'Creating Plan…' : 'Create Plan'}</button>{/if}
          {:else if durablePlan}
            {#if planError}<p class="durable-message error-message" role="alert">{planError}</p><button class="plan-action" onclick={() => void reloadDurablePlan()} disabled={planSaving}>Reload Plan</button>{/if}
            {#if planNotice}<p class="durable-message" role="status">{planNotice}</p>{/if}
            {#if durablePlan.currentRevision.document.composition?.schemaVersion === 3}
              {@const score=durablePlan.currentRevision.document.composition}
              <section aria-label="Canonical composition sequence"><p>{score.occurrences.length} saved score sections · {score.durationBeats.n}/{score.durationBeats.d} quarter-note beats. Edit the written sections in the Song workspace; render preparation keeps this score unchanged.</p><div class="section-grid">{#each score.occurrences as occurrence,index}<article class="section-card"><span class="sequence-number">{String(index+1).padStart(2,'0')}</span><strong>{occurrence.name}</strong><p>Start {occurrence.startBeat.n}/{occurrence.startBeat.d} · length {occurrence.durationBeats.n}/{occurrence.durationBeats.d} beats</p><small>{occurrence.requiredPartIds.map(id=>score.parts.find(part=>part.id===id)?.name??id).join(', ')}</small></article>{/each}</div></section>
            {:else}
            <div class="add-section-row">
              <label for="new-section-name">Add section</label>
              <input id="new-section-name" bind:value={newSectionName} maxlength="120" placeholder="Section name" disabled={planControlsDisabled} />
              <button class="plan-action primary" onclick={() => void addDurableSection()} disabled={planControlsDisabled || !newSectionName.trim()}>{planSaving ? 'Saving…' : 'Add section'}</button>
            </div>
            {#if visibleOccurrences.length}
              <p class="identity-note">Each repeated section card shares one editable section identity. Editing its name or state updates every occurrence.</p>
              <div class="state-legend" aria-label="Section state key"><span class="state-chip approved">Approved</span><span class="state-chip unresolved">Unresolved</span><span class="state-chip open">Open</span></div>
              <div class="section-grid">
                {#each visibleOccurrences as occurrence, index (occurrence.id)}
                  <button class="section-card" class:chorus-card={titleFor(occurrence).toLowerCase() === 'chorus a'} class:selected={selection.kind === 'section-instance' && selection.instanceId === occurrence.id} aria-pressed={selection.kind === 'section-instance' && selection.instanceId === occurrence.id} aria-label={'Select ' + titleFor(occurrence) + (sameIdentityCount(occurrence) > 1 ? ', occurrence ' + occurrenceNumber(occurrence) + ' of ' + sameIdentityCount(occurrence) : '')} onclick={() => selectOccurrence(occurrence)} disabled={planSaving || planStatus !== 'ready' || !!planError}>
                    <span class="card-topline"><span class="sequence-number">{String(index + 1).padStart(2, '0')}</span>{#if sameIdentityCount(occurrence) > 1}<span class="instance-number">Occurrence {occurrenceNumber(occurrence)} / {sameIdentityCount(occurrence)}</span>{/if}</span>
                    <strong>{titleFor(occurrence)}</strong>
                    {#if sameIdentityCount(occurrence) > 1}<span class="identity-link">Shared identity · {sameIdentityCount(occurrence)} occurrences</span>{/if}
                    <span class="card-states"><span class={'state-chip ' + occurrence.musicState}>{workspaceSource === 'durable' ? 'Section' : 'Music'} · {stateLabel(occurrence.musicState)}</span><span class={'state-chip ' + (occurrence.lyricState === 'intentionally_instrumental' ? 'open' : occurrence.lyricState)}>Lyrics · {stateLabel(occurrence.lyricState)}</span></span>
                    <span class="treatment">{occurrence.treatment || 'No treatment recorded'}</span>
                  </button>
                {/each}
              </div>
            {:else}
              <p class="empty-takes">This Plan has no sections yet. Add a section above to start its sequence.</p>
            {/if}
            {/if}
          {/if}
        {:else}
        <p class="identity-note"><strong>Chorus A</strong> is one approved section identity used in <strong>three occurrences</strong>.</p>
        <div class="state-legend" aria-label="Section state key">
          <span class="state-chip approved">Approved</span>
          <span class="state-chip unresolved">Unresolved</span>
          <span class="state-chip open">Open</span>
        </div>
        <div class="section-grid">
          {#each visibleOccurrences as occurrence, index (occurrence.id)}
            <button
              class="section-card"
              class:chorus-card={occurrence.identityId === 'chorusA'}
              class:selected={selection.kind === 'section-instance' && selection.instanceId === occurrence.id}
              aria-pressed={selection.kind === 'section-instance' && selection.instanceId === occurrence.id}
              aria-label={`Select ${titleFor(occurrence)}${occurrence.identityId === 'chorusA' ? `, occurrence ${occurrenceNumber(occurrence)} of 3` : ''}`}
              onclick={() => selectOccurrence(occurrence)}
            >
              <span class="card-topline"><span class="sequence-number">{String(index + 1).padStart(2, '0')}</span>{#if occurrence.identityId === 'chorusA'}<span class="instance-number">Occurrence {occurrenceNumber(occurrence)} / 3</span>{/if}</span>
              <strong>{titleFor(occurrence)}</strong>
              {#if occurrence.identityId === 'chorusA'}<span class="identity-link">Same identity · Chorus A</span>{/if}
              <span class="card-states">
                <span class={`state-chip ${occurrence.musicState}`}>Music · {stateLabel(occurrence.musicState)}</span>
                {#if occurrence.identityId === 'verse1'}
                  <span class="state-chip unresolved">Lyrics · Unresolved</span>
                {:else if occurrence.identityId === 'heavyChapter'}
                  <span class="state-chip open">Open</span>
                {:else if occurrence.identityId !== 'chorusA' && occurrence.lyricState !== 'approved'}
                  <span class={`state-chip ${occurrence.lyricState}`}>Lyrics · {stateLabel(occurrence.lyricState)}</span>
                {:else if occurrence.identityId === 'chorusA'}
                  <span class="state-chip approved">Identity · Approved</span>
                {/if}
              </span>
              <span class="treatment">{occurrence.treatment}</span>
            </button>
          {/each}
        </div>
        {/if}
        {#if workspaceSource === 'durable' && selectedOccurrence && selectedIdentity && durablePlan}
          <button class="plan-action primary preview-this-button" onclick={() => activeLens = 'preview'} disabled={planControlsDisabled}>Preview this section</button>
        {/if}
      </section>
      {/if}

      {#if workspaceSource === 'durable' && openedSong}
        <section class="surface take-shelf durable-take-shelf" aria-labelledby="durable-takes-title">
          <div class="take-heading">
            <div><p class="workspace-eyebrow">Persisted with this Song</p><h3 id="durable-takes-title">Saved takes</h3></div>
            {#if activeDurableTakeId}<span class="playing-label">In shared player · {durableTakes.find((take) => take.id === activeDurableTakeId)?.name ?? 'saved Take'}</span>{/if}
          </div>
          {#if durableState === 'loading-song'}
            <p class="empty-takes" role="status">Loading song</p>
          {:else if durableState === 'read-error' && durableErrorTitle === 'Song failed to load'}
            <p class="empty-takes error-message" role="alert">Song failed to load. {durableError}</p>
          {:else if durableTakes.length}
            <div class="durable-take-list">
              {#each durableTakes as take (take.id)}
                <div class="durable-take-row" class:selected-take={selectedTakeId === take.id}>
                  <button class="take-select" aria-pressed={selectedTakeId === take.id} onclick={() => selectDurableTake(take)}>
                    <span><strong>{take.name}</strong><small>{take.generation.status} · WAV {duration(take.audio.durationMs)}</small></span>
                  </button>
                  <button class="play-take" aria-label={`Play saved Take ${take.name} in the shared player`} onclick={() => { selectDurableTake(take); onPlayDurable(take); }}>{activeDurableTakeId === take.id ? 'Play again' : 'Play saved WAV'}</button>
                </div>
              {/each}
            </div>
            {#if selectedDurableTake}
              <div class="durable-take-details" aria-label="Selected durable Take details">
                <h4>{selectedDurableTake.name}</h4>
                <p>WAV · {duration(selectedDurableTake.audio.durationMs)} · {timestamp(selectedDurableTake.createdAt)}</p>
                <SupportDetails label="Support details · take"><dl>
                  <dt>Take ID</dt><dd>{selectedDurableTake.id}</dd>
                  <dt>Generation ID</dt><dd>{selectedDurableTake.generationId}</dd>
                  <dt>Generation status</dt><dd>{selectedDurableTake.generation.status}</dd>
                  <dt>Generation submitted</dt><dd>{timestamp(selectedDurableTake.generation.submittedAt)}</dd>
                  <dt>Generation started</dt><dd>{timestamp(selectedDurableTake.generation.startedAt)}</dd>
                  <dt>Generation completed</dt><dd>{timestamp(selectedDurableTake.generation.completedAt)}</dd>
                  <dt>Take record created</dt><dd>{timestamp(selectedDurableTake.createdAt)} · {selectedDurableTake.createdAtSource}</dd>
                  <dt>Renderer wall time</dt><dd>{selectedDurableTake.generation.wallMs == null ? 'Not recorded' : `${selectedDurableTake.generation.wallMs.toFixed(1)} ms`}</dd>
                  <dt>Audio duration</dt><dd>{duration(selectedDurableTake.generation.audioDurationMs ?? selectedDurableTake.audio.durationMs)}</dd>
                  <dt>RTF</dt><dd>{selectedDurableTake.generation.rtf == null ? 'Not recorded' : selectedDurableTake.generation.rtf.toFixed(3)}</dd>
                  <dt>WAV SHA-256</dt><dd>{selectedDurableTake.audio.sha256}</dd>
                  <dt>Receipt asset</dt><dd>{selectedDurableTake.receipt ? `Available · ${selectedDurableTake.receipt.byteCount} bytes` : 'Not recorded'}</dd>
                  <dt>ABC / score asset</dt><dd>{selectedDurableTake.score ? `Available · ${selectedDurableTake.score.contentType}` : 'Not recorded'}</dd>
                </dl>
                  {#if selectedDurableTake.receipt}<button onclick={() => void downloadAsset(selectedDurableTake!.receipt, `take-${selectedDurableTake!.id}-receipt.json`)} disabled={assetLoadingId === selectedDurableTake.receipt.id}>{assetLoadingId === selectedDurableTake.receipt.id ? 'Loading receipt…' : 'Download receipt JSON'}</button>{/if}
                </SupportDetails>
                <div class="asset-actions">
                  <button class="play-take" onclick={() => onPlayDurable(selectedDurableTake!)}>Play WAV in shared player</button>
                  <button class="play-take" aria-label={`Download WAV for ${selectedDurableTake!.name}`} onclick={() => void downloadTakeWav(selectedDurableTake!)} disabled={downloadingTakeAssetIds.includes(selectedDurableTake.audio.id)}>{downloadingTakeAssetIds.includes(selectedDurableTake.audio.id) ? 'Checking WAV…' : 'Download WAV'}</button>
                  {#if selectedDurableTake.score}<button onclick={() => void downloadAsset(selectedDurableTake!.score!, `take-${selectedDurableTake!.id}.abc`)} disabled={assetLoadingId === selectedDurableTake.score.id}>{assetLoadingId === selectedDurableTake.score.id ? 'Loading ABC…' : 'Download ABC score'}</button>{/if}
                </div>
                <section class="take-review" aria-labelledby="take-review-title" aria-busy={takeReviewState === 'loading' || takeReviewState === 'saving'}>
                  <div class="take-review-heading">
                    <div><p class="workspace-eyebrow">Your listening notes · saved with this Take</p><h4 id="take-review-title">Review this Take</h4></div>
                    {#if takeReviewState === 'loading'}<span class="review-state">Loading saved review…</span>{:else if takeReviewState === 'ready' && takeEvaluation}<span class="review-state saved">Saved · {timestamp(takeEvaluation.updatedAt)}</span>{/if}
                  </div>
                  {#if takeReviewState === 'loading'}
                    <p class="empty-takes" role="status">Loading saved review and source section labels…</p>
                  {:else if takeReviewState === 'error'}
                    <p class="durable-message error-message" role="alert">Saved review is unavailable. {takeReviewError}</p>
                    <button class="review-secondary" onclick={() => void loadTakeEvaluation(selectedDurableTake!)}>Reload saved review</button>
                  {:else}
                    <p class="review-lineage">Source plan revision {takeReviewSourcePlanRevisionNumber ?? 'not available'}</p>
                    <SupportDetails label="Support details · take source"><p class="review-lineage">
                      Source Commit {selectedDurableTake.commit?.id ?? 'not available'} · Plan revision {takeReviewSourcePlanRevisionNumber ?? 'not available'} ({selectedDurableTake.commit?.planRevisionId ?? 'ID not available'}) · manifest SHA-256 {selectedDurableTake.commit?.manifestSha256 ?? 'not available'}
                    </p></SupportDetails>
                    <p class="review-help">Add only what you heard and want to carry forward. Section labels refer to the source arrangement; they are not audio timestamps.</p>
                    <fieldset class="review-rating" disabled={takeReviewState === 'saving'}>
                      <legend>Overall impression <span>optional</span></legend>
                      <button type="button" class:chosen={takeReviewDraft.rating === 'keep'} aria-pressed={takeReviewDraft.rating === 'keep'} onclick={() => takeReviewDraft = { ...takeReviewDraft, rating: takeReviewDraft.rating === 'keep' ? null : 'keep' }}>Keep</button>
                      <button type="button" class:chosen={takeReviewDraft.rating === 'maybe'} aria-pressed={takeReviewDraft.rating === 'maybe'} onclick={() => takeReviewDraft = { ...takeReviewDraft, rating: takeReviewDraft.rating === 'maybe' ? null : 'maybe' }}>Maybe</button>
                      <button type="button" class:chosen={takeReviewDraft.rating === 'reject'} aria-pressed={takeReviewDraft.rating === 'reject'} onclick={() => takeReviewDraft = { ...takeReviewDraft, rating: takeReviewDraft.rating === 'reject' ? null : 'reject' }}>Reject</button>
                    </fieldset>
                    {#if takeReviewSourceSections.length}
                      <div class="review-sections">
                        {#each [...takeReviewSourceSections].sort((a, b) => a.order - b.order) as sourceSection (sourceSection.sectionInstanceId)}
                          <fieldset class="review-section" disabled={takeReviewState === 'saving'}>
                            <legend>{sourceSection.name}{sourceSection.occurrence > 1 ? ` · occurrence ${sourceSection.occurrence}` : ''}<span>{sourceSection.kind}</span></legend>
                            <div class="review-traits">
                              {#each reviewTraits as trait (trait)}
                                <label>{takeEvaluationTraitLabel(trait)}
                                  <select aria-label={`${sourceSection.name} ${takeEvaluationTraitLabel(trait)} review`} value={reviewSection(sourceSection.sectionInstanceId).traits.find((item) => item.trait === trait)?.state ?? ''} onchange={(event) => { const value = event.currentTarget.value as TakeEvaluationTraitState | ''; if (value) setReviewTrait(sourceSection.sectionInstanceId, trait, value); }}>
                                    <option value="">No note</option>
                                    <option value="keep">Keep</option>
                                    <option value="change">Change</option>
                                    <option value="unsure">Unsure</option>
                                  </select>
                                </label>
                              {/each}
                            </div>
                            <label class="review-note">Section note<textarea rows="2" value={reviewSection(sourceSection.sectionInstanceId).note ?? ''} oninput={(event) => setReviewSectionNote(sourceSection.sectionInstanceId, event.currentTarget.value)} placeholder="What should stay, shift, or remain open?"></textarea></label>
                          </fieldset>
                        {/each}
                      </div>
                    {:else}
                      <p class="empty-takes">No source section labels are available for this Take.</p>
                    {/if}
                    <label class="review-note overall-review-note">Anything else you want preserved or changed<textarea rows="3" bind:value={takeReviewDraft.note} placeholder="A short note is enough; leave it blank if the section notes cover it." disabled={takeReviewState === 'saving'}></textarea></label>
                    <div class="review-actions">
                      <button class="review-save" onclick={() => void persistTakeReview()} disabled={takeReviewState === 'saving' || !takeReviewHasContent} aria-busy={takeReviewState === 'saving'}>{takeReviewState === 'saving' ? 'Saving review…' : 'Save review'}</button>
                      {#if takeEvaluation}<button class="review-secondary" onclick={() => void persistTakeReview(true)} disabled={takeReviewState === 'saving'}>Clear saved review</button>{/if}
                      <button class="review-secondary" onclick={() => void discussThisTake()} disabled={takeReviewState === 'saving' || !takeReviewHasContent}>Discuss this Take</button>
                    </div>
                  {/if}
                  {#if takeReviewError && takeReviewState !== 'error'}<p class="durable-message error-message" role="alert">{takeReviewError}</p>{/if}
                  {#if takeReviewNotice}<p class="durable-message" role="status">{takeReviewNotice}</p>{/if}
                </section>
                {#if assetError}<p class="durable-message error-message" role="alert">{assetError}</p>{/if}
                {#if takeExportError}<p class="durable-message error-message" role="alert">{takeExportError}</p>{/if}
                {#if takeExportNotice}<p class="durable-message" role="status">{takeExportNotice}</p>{/if}
                {#if playbackError}<p class="durable-message error-message" role="alert">{playbackError}</p>{/if}
              </div>
            {/if}
          {:else}
            <p class="empty-takes">No durable Takes are recorded for this Song.</p>
          {/if}
        </section>
      {/if}

      {#if workspaceSource === 'durable' && openedSong && !reviewRoom}
        <section class="surface durable-audio-surface" aria-labelledby="durable-audio-title">
          <div class="take-heading">
            <div><p class="workspace-eyebrow">Real source audio · persisted with this Song</p><h3 id="durable-audio-title">Original audio &amp; reconstruction</h3></div>
          </div>
          <DurableAudioWorkbench {appliedSourceSelections} {sourceSelectionStatus} {sourceSelectionNotice} onApplySourceSelection={applyConversationSource} onRemoveSourceSelection={removeConversationSource} selectionDisabled={!!coproducerAction} songId={openedSong.id} onContextSelection={selectLinkedCoproducerContext} onSourceCatalogChanged={handleSourceCatalogChanged} onReconstructionSaved={handleReconstructionSaved} />
        </section>
      {/if}

      {#if workspaceSource === 'demo' && !reviewRoom}
      <section class="surface inspiration-tray" aria-labelledby="inspiration-title">
        <div>
          <p class="workspace-eyebrow">Demo fixture material</p>
          <h3 id="inspiration-title">Inspiration &amp; audio</h3>
        </div>
        <div class="fixture-asset"><span class="asset-icon" aria-hidden="true">♫</span><span><strong>grimy-riff.wav</strong><small>Fixture inspiration · guitar sound</small></span><span class="asset-tag">Example</span></div>
        <div class="drop-placeholder" aria-disabled="true"><strong>Audio drop area</strong><span>Import and drag/drop are not active yet</span></div>
      </section>

      <section class="surface take-shelf" aria-labelledby="take-title">
        <div class="take-heading"><div><p class="workspace-eyebrow">Browser-local audio</p><h3 id="take-title">Unassigned local audio</h3></div>{#if activeTrack}<span class="playing-label">In player · {activeTrack.title}</span>{/if}</div>
        {#if tracks.length}
          <div class="take-list">
            {#each tracks.slice(0, 3) as take (take.id)}
              <div class="take-row"><span><strong>{take.title}</strong><small>{take.modelId} · unassigned browser Library audio, not linked to this fixture song</small></span><button class="play-take" aria-label={`Play ${take.title} in the shared player`} onclick={() => onPlay(take)}>{activeTrack?.id === take.id ? 'Play again' : 'Play audio'}</button></div>
            {/each}
          </div>
        {:else}
          <p class="empty-takes">No browser Library Takes are available in this session yet. The shared player remains mounted below.</p>
        {/if}
      </section>
      {/if}
    </div>

    <aside class="surface context-panel" aria-label="Song discussion and plan context">
      <div class="context-heading">
        <p class="workspace-eyebrow">Coproducer context</p>
        <h3>{activeLens === 'commit' ? 'Full-song Commit' : activeLens === 'arrange' ? 'Arrangement' : selection.kind === 'take' ? 'Selected Take' : activeLens === 'discuss' ? 'Discuss this' : activeLens === 'preview' ? 'Section Preview' : 'Selected plan'}</h3>
      </div>
      <div class="context-target"><span>Current selection</span><strong>{selectedContextLabel}</strong>{#if selection.kind === 'take' && selectedDurableTake}<small>Durable Take · read-only here</small>{:else if selectedOccurrence}<small>{sameIdentityCount(selectedOccurrence) > 1 ? 'One shared identity · ' + sameIdentityCount(selectedOccurrence) + ' occurrences · selected occurrence ' + occurrenceNumber(selectedOccurrence) : 'Occurrence ' + occurrenceNumber(selectedOccurrence)}</small>{/if}</div>

      {#if activeLens === 'discuss'}
        {#if workspaceSource === 'durable' && openedSong}
          <section class="durable-coproducer" aria-label="Persistent Coproducer">
            <div class="coproducer-title-row">
              <div><p class="workspace-eyebrow">Persistent Coproducer · saved with this Song</p><h4>Shape the Plan in context</h4></div>
              <span class="fixture-pill">Plan proposal only</span>
            </div>
            <div class="coproducer-context-chip" aria-live="polite">
              <span>Selected durable object</span>
              <strong>{coproducerContextLabel}</strong>
              {#if coproducerContext}<small>{coproducerContext.kind} ID · {coproducerContext.id}</small>{/if}
            </div>
            <div class="coproducer-context-choices" aria-label="Choose proposal context">
              <button class:chosen={coproducerContext?.kind === 'song'} aria-pressed={coproducerContext?.kind === 'song'} onclick={() => chooseCoproducerContext('song', openedSong?.id ?? '')} disabled={!!coproducerAction}>Song</button>
              {#if durablePlan}<button class:chosen={coproducerContext?.kind === 'plan_revision' && coproducerContext.id === durablePlan.currentRevision.id} aria-pressed={coproducerContext?.kind === 'plan_revision' && coproducerContext.id === durablePlan.currentRevision.id} onclick={() => chooseCoproducerContext('plan_revision', durablePlan!.currentRevision.id)} disabled={!!coproducerAction}>Current Plan revision</button>{/if}
              {#if selectedIdentity}<button class:chosen={coproducerContext?.kind === 'section_definition' && coproducerContext.id === selectedIdentity.id} aria-pressed={coproducerContext?.kind === 'section_definition' && coproducerContext.id === selectedIdentity.id} onclick={() => chooseCoproducerContext('section_definition', selectedIdentity.id)} disabled={!!coproducerAction}>Shared section</button>{/if}
              {#if selectedOccurrence}<button class:chosen={coproducerContext?.kind === 'section_instance' && coproducerContext.id === selectedOccurrence.id} aria-pressed={coproducerContext?.kind === 'section_instance' && coproducerContext.id === selectedOccurrence.id} onclick={() => chooseCoproducerContext('section_instance', selectedOccurrence.id)} disabled={!!coproducerAction}>Occurrence</button>{/if}
            </div>
            {#if coproducerContext && !coproducerContextIsSupported}
              <p class="coproducer-state-note unsupported-context" role="status">This durable object type is not recognized by the current Coproducer contract. Select an object from a saved Song workspace surface.</p>
            {:else if coproducerContext && !coproducerContextIsCurrent}
              <p class="coproducer-state-note" role="status">This selected durable ID could not be verified for the open Song or its current Plan revision. Choose the object again from the open Song workspace.</p>
            {/if}
            {#if planStatus === 'missing'}
              <p class="coproducer-state-note" role="status">This Song has no Plan revision yet. Create a Plan before requesting a proposal.</p>
            {:else if planStatus === 'loading'}
              <p class="coproducer-state-note" role="status">Loading the current Plan revision…</p>
            {:else if planStatus === 'error'}
              <p class="coproducer-state-note error-message" role="alert">The Coproducer is paused because the durable Plan could not be read. Reload the Plan before continuing.</p>
            {/if}
            {#if coproducerUnsavedPlanEdits}
              <p class="coproducer-state-note" role="status">Save or discard the unsaved Plan editor fields before requesting a proposal. Proposals use the saved Plan revision.</p>
            {/if}
            <div class="discussion-form">
              <label for="durable-coproducer-message">What would you like the Coproducer to consider?</label>
              <textarea id="durable-coproducer-message" bind:value={coproducerMessage} maxlength="4000" placeholder="Describe the musical direction or Plan change you want to explore." disabled={!durablePlan || planStatus !== 'ready' || !!coproducerAction}></textarea>
              <p class="intent-hint">Describe musical or structural direction in your own words. Ordinary multiline directions are supported; don’t paste lyrics, quoted passages, or ABC notation.</p>
              <p class="intent-hint">Your message is saved exactly as typed with the selected object ID and current Plan revision. A proposal never changes the Plan until you choose Apply.</p>
              <button class="proposal-button" onclick={() => void submitCoproducerMessage()} disabled={!coproducerCanPropose} aria-busy={coproducerAction === 'creating'}>{coproducerAction === 'creating' ? 'Preparing proposal…' : 'Ask Coproducer for a proposal'}</button>
            </div>
            {#if coproducerNotice}<p class="response-note" role="status">{coproducerNotice}</p>{/if}
            {#if coproducerHistoryError}<p class="coproducer-state-note error-message" role="alert">Saved discussion history could not be loaded: {coproducerHistoryError}</p>{/if}
            <section class="coproducer-history" aria-label="Saved Coproducer discussion history" aria-busy={coproducerHistoryState === 'loading'}>
              <div class="coproducer-history-heading"><div><span>Saved discussion</span>{#if coproducerHistory?.thread}<small>Thread ID · {coproducerHistory.thread.id}</small>{/if}</div><button class="quiet-history-button" onclick={() => void reloadCoproducerHistory()} disabled={!openedSong || coproducerHistoryState === 'loading' || !!coproducerAction}>{coproducerHistoryState === 'loading' ? 'Loading…' : 'Reload history'}</button></div>
              {#if coproducerHistoryState === 'loading' && !coproducerHistory}
                <p class="coproducer-history-empty" role="status">Loading saved discussion and proposals…</p>
              {:else if coproducerHistory?.messages.length}
                <div class="coproducer-messages">
                  {#each coproducerHistory.messages as message (message.id)}
                    <article class={'coproducer-message ' + message.role}>
                      <div><strong>{message.role === 'user' ? 'You' : 'Coproducer'}</strong><small>{timestamp(message.createdAt)} · {message.kind}</small></div>
                      <p>{message.content}</p>
                      {#if message.context}<small class="message-context">Context · {message.context.kind} · {message.context.id}</small>{/if}
                    </article>
                  {/each}
                </div>
              {:else if coproducerHistoryState === 'ready'}
                <p class="coproducer-history-empty">No Coproducer discussion is saved for this Song yet.</p>
              {/if}
            </section>
            <section class="coproducer-proposals" aria-label="Saved Coproducer proposals">
              <h4>Proposals</h4>
              {#if coproducerProposals.length}
                {#each coproducerProposals as item (item.id)}
                  <article class="coproducer-proposal" class:stale={!proposalIsCurrent(item)} aria-label={'Coproducer proposal ' + item.id}>
                    <div class="coproducer-proposal-heading"><div><span>Proposal · {item.status}</span><h5>{item.summary || 'Plan proposal'}</h5></div><small>Revision {item.baseRevisionNumber}</small></div>
                    <p class="proposal-revision-id">Proposal ID · {item.id}</p>
                    <p class="proposal-revision-id">Base revision ID · {item.baseRevisionId}</p>
                    {#if item.rationale}<p class="proposal-rationale">{item.rationale}</p>{/if}
                    {#if item.keep?.length}<div class="proposal-notes"><strong>KEEP</strong><ul>{#each item.keep as point (point)}<li>{point}</li>{/each}</ul></div>{/if}
                    {#if item.noChange?.length}<div class="proposal-notes"><strong>NO CHANGE</strong><ul>{#each item.noChange as point (point)}<li>{point}</li>{/each}</ul></div>{/if}
                    <div class="provider-receipt">
                      <strong>Requested settings</strong>
                      {#if item.providerUsage?.requested}<span>{item.providerUsage.requested.deployment} · reasoning {item.providerUsage.requested.reasoningEffort} · output cap {item.providerUsage.requested.maxOutputTokens} · store {String(item.providerUsage.requested.store)}</span>{:else}<span>Deployment · {item.providerDeployment ?? 'Not reported'}</span>{/if}
                      <strong>Provider-reported metadata</strong>
                      {#if item.providerUsage?.reported}<span>Model · {item.providerUsage.reported.model ?? 'Not reported'} · response · {item.providerUsage.reported.responseId ?? 'Not reported'}</span>{:else}<span>Model and response metadata not reported</span>{/if}
                      {#if item.providerUsage?.reported?.usage}<small>Reported usage · {item.providerUsage.reported.usage.inputTokens} input · {item.providerUsage.reported.usage.outputTokens} output{#if item.providerUsage.reported.usage.totalTokens != null} · {item.providerUsage.reported.usage.totalTokens} total{/if}{#if item.providerUsage.reported.usage.cachedInputTokens != null} · {item.providerUsage.reported.usage.cachedInputTokens} cached input{/if}{#if item.providerUsage.reported.usage.reasoningTokens != null} · {item.providerUsage.reported.usage.reasoningTokens} reasoning{/if}</small>{:else if item.providerUsage}<small>Provider did not report token usage.</small>{:else}<small>Token usage not reported.</small>{/if}
                    </div>
                    {#if item.operations.length}
                      <section class="proposal-operations" aria-label="Exact before and after proposal changes">
                        <h6>CHANGE · proposed Plan edits</h6>
                        <ul>{#each item.operations as operation (operationKey(operation))}{@const diff = getOperationDiff(item, operation)}<li>
                          {#if diff.safe}
                            <strong>{diff.label}</strong>
                            <div class="operation-diff"><span>Before · {diff.before}</span><span aria-hidden="true">→</span><span>After · {diff.after}</span></div>
                            {#if diff.details.length}<ul class="operation-details">{#each diff.details as detail (detail)}<li>{detail}</li>{/each}</ul>{/if}
                          {:else}
                            <strong>Unsupported proposal operation</strong>
                            <p class="operation-unsupported">This change does not match a supported structured operation. Its values are hidden and the proposal cannot be applied.</p>
                          {/if}
                          {#if diff.safe && operation.type === 'edit_upper_acoustic_pitches' && item.beforeDocument.composition && item.afterDocument.composition}
                            <CompositionSketch
                              composition={legacyComposition(item.afterDocument)!}
                              revisionId={item.baseRevisionId}
                              comparisonOriginal={legacyComposition(item.beforeDocument)!}
                              comparisonProposalId={item.id}
                              comparisonSectionInstanceId={operation.sectionInstanceId}
                              comparisonTransitionId={operation.transitionId}
                              {comparisonPreferences}
                              onComparisonPreferencesChange={saveComparisonPreferences}
                            />

                          {/if}
                        </li>{/each}</ul>
                      </section>
                      {#if !proposalOperationsAreSafe(item)}<p class="coproducer-state-note" role="alert">The proposal includes a change that this UI cannot safely review. Nothing will be applied; refresh the history after the backend operation contract is updated.</p>{/if}
                    {:else}
                      <p class="coproducer-state-note">No Plan fields are proposed. This response asks for clarification; the Plan remains unchanged.</p>
                    {/if}
                    <div class="proposal-notes"><strong>Assumptions</strong>{#if item.assumptions.length}<ul>{#each item.assumptions as assumption}<li>{assumption}</li>{/each}</ul>{:else}<p>None recorded.</p>{/if}</div>
                    <div class="proposal-notes"><strong>Unresolved questions</strong>{#if item.questions.length}<ul>{#each item.questions as question}<li>{question}</li>{/each}</ul>{:else}<p>None recorded.</p>{/if}</div>
                    <div class="proposal-notes warnings"><strong>Warnings</strong>{#if item.warnings.length}<ul>{#each item.warnings as warning}<li>{warning}</li>{/each}</ul>{:else}<p>None recorded.</p>{/if}</div>
                    {#if item.status === 'stale' || (item.status === 'proposed' && !proposalIsCurrent(item))}
                      <p class="coproducer-state-note stale-note" role="status">This proposal is based on an older Plan revision. Review the current Plan and request a fresh proposal if needed.</p>
                    {/if}
                    {#if item.status === 'applied' && item.appliedRevisionNumber != null}<p class="coproducer-state-note">Applied as Plan revision {item.appliedRevisionNumber} · {item.appliedRevisionId}</p>{/if}
                    {#if item.status === 'proposed'}
                      <div class="proposal-actions"><button onclick={() => void applyDurableCoproducerProposal(item)} disabled={audioCreateWorking || !canKeep(item)} aria-busy={coproducerAction === 'applying' && coproducerActionProposalId === item.id}>{coproducerAction === 'applying' && coproducerActionProposalId === item.id ? 'Keeping change…' : 'Keep this change'}</button><button onclick={() => void dismissDurableCoproducerProposal(item)} disabled={audioCreateWorking || !canDismiss(item) || coproducerHistoryState!=='ready' || !!coproducerAction} aria-busy={coproducerAction === 'dismissing' && coproducerActionProposalId === item.id}>{coproducerAction === 'dismissing' && coproducerActionProposalId === item.id ? 'Dismissing…' : 'Dismiss'}</button></div>
                    {/if}
                  </article>
                {/each}
              {:else if coproducerHistoryState === 'ready'}
                <p class="coproducer-history-empty">No proposal records are saved yet.</p>
              {/if}
            </section>
          </section>
        {:else}
          <p class="context-explainer">{selection.kind === 'take' ? 'The saved Take is read-only here. Select a section of the separate Demo Plan fixture to discuss its local example.' : '“This” follows the highlighted section in the Demo Song fixture.'}</p>
          <button class="discuss-button" disabled={!selectedOccurrence} onclick={startDiscussion}>Discuss this</button>
          {#if discussionOpen}
            <div class="discussion-form">
              <label for="fixture-intent">What would you like to change?</label>
              <textarea id="fixture-intent" bind:value={intent} placeholder="Describe the musical change"></textarea>
              {#if selectedIdentity?.id === 'chorusA' || selectedIdentity?.title.toLowerCase() === 'chorus a'}<p class="intent-hint">Use this exact example to see the canned change: “{fixtureIntent}”</p>{/if}
              <button class="proposal-button" onclick={prepareProposal}>Show example proposal</button>
              <p class="local-only">Demo fixture only · this sentence matches a deterministic example; it does not use AI.</p>
            </div>
          {/if}
        {/if}
      {:else if activeLens === 'plan'}
        <div class="selected-plan">
          <p class="context-explainer">{workspaceSource === 'durable' ? selection.kind === 'take' ? 'The Take and Song Plan are separate records. This Plan does not claim that historical Takes were generated from its current revision.' : 'Edits are saved as a new revision of this Song Plan. Take lineage is not changed.' : selection.kind === 'take' ? 'The selected Take is durable. The section sequence shown here remains a separate Demo Song plan fixture.' : 'This selection is part of the Demo Song plan fixture. State stays visible while the other sections remain in sequence.'}</p>
          {#if workspaceSource === 'durable' && durablePlan && legacyComposition(durablePlan.currentRevision.document)}
            <CompositionSketch recordingSongId={openedSong?.id ?? ''} recordingActions={songAudioActions} composition={legacyComposition(durablePlan.currentRevision.document)!} revisionId={durablePlan.currentRevision.id} onSelectSection={compositionSectionSelected} />
          {/if}
          {#if selectedOccurrence && selectedIdentity}
            <div class="selected-state-card">
              <strong>{selectedIdentity.title}</strong>
              <span class="state-chip {selectedIdentity.state}">Identity · {stateLabel(selectedIdentity.state)}</span>
              <span class="state-chip {selectedOccurrence.musicState}">Music · {stateLabel(selectedOccurrence.musicState)}</span>
              <span class="state-chip {selectedOccurrence.lyricState === 'intentionally_instrumental' ? 'open' : selectedOccurrence.lyricState}">Lyrics · {stateLabel(selectedOccurrence.lyricState)}</span>
            </div>
          {:else if selection.kind === 'take' && selectedDurableTake}
            <div class="selected-state-card"><strong>{selectedDurableTake.name}</strong><span class="state-chip approved">Durable Take · {selectedDurableTake.generation.status}</span></div>
          {:else if selection.kind === 'none'}
            <p class="context-explainer">Select or create a section to edit its shared identity and occurrences.</p>
          {/if}
          {#if workspaceSource === 'durable' && selectedIdentity && selectedOccurrence && durablePlan}
            <section class="plan-editor" aria-label="Durable Song Plan editor">
              <h4>Shared section identity</h4>
              <label>Section name<input bind:value={identityDraftName} maxlength="120" disabled={planControlsDisabled} /></label>
              <div class="editor-two-up">
                <label>Section status<select bind:value={identityDraftStatus} disabled={planControlsDisabled}><option value="open">Open</option><option value="unresolved">Unresolved</option><option value="approved">Approved</option></select></label>
                <label>Lyrics state<select bind:value={identityDraftLyrics} disabled={planControlsDisabled}><option value="open">Open</option><option value="unresolved">Unresolved</option><option value="approved">Approved</option><option value="intentionally_instrumental">Instrumental</option></select></label>
              </div>
              <label>Musical notes<textarea bind:value={identityDraftNotes} rows="2" disabled={planControlsDisabled}></textarea></label>
              <label>Preserve state<select bind:value={identityDraftPreserve} disabled={planControlsDisabled}><option value="open">Open</option><option value="soft_lock">Soft lock</option><option value="hard_lock">Hard lock</option></select></label>
              <p class="editor-meta">ABC / score · {selectedIdentity.abcState.replaceAll('_', ' ')} · shared by this section identity</p>
              <div class="editor-actions"><button class="plan-action primary" onclick={() => void saveIdentityEdits()} disabled={planControlsDisabled || !identityDraftChanged || !identityDraftName.trim()}>Save identity</button><button class="plan-action" onclick={() => void addDurableOccurrence()} disabled={planControlsDisabled}>Add occurrence</button></div>
            </section>
            <section class="plan-editor" aria-label="Selected section occurrence editor">
              <h4>Occurrence {occurrenceNumber(selectedOccurrence)} of {sameIdentityCount(selectedOccurrence)}</h4>
              <label>Occurrence treatment<input bind:value={occurrenceDraftTreatment} maxlength="240" disabled={planControlsDisabled} /></label>
              <div class="editor-actions"><button class="plan-action primary" onclick={() => void saveOccurrenceTreatment()} disabled={planControlsDisabled || !occurrenceDraftChanged || !occurrenceDraftTreatment.trim()}>Save treatment</button><button class="plan-action" onclick={() => void moveDurableOccurrence(-1)} disabled={planControlsDisabled || selectedOccurrence.order <= 1} aria-label="Move occurrence earlier">Move up</button><button class="plan-action" onclick={() => void moveDurableOccurrence(1)} disabled={planControlsDisabled || selectedOccurrence.order >= visibleOccurrences.length} aria-label="Move occurrence later">Move down</button><button class="plan-action danger" onclick={() => void removeDurableOccurrence()} disabled={planControlsDisabled}>Remove occurrence</button></div>
            </section>
          {/if}
        </div>
      {:else if activeLens === 'arrange'}
        {#if workspaceSource === 'durable' && openedSong && durablePlan}
          <p class="context-explainer">The timeline editor is open below. Your local edits remain while you move between Song views.</p>
        {:else}
          <p class="context-explainer">Open a saved Song and load its current Plan revision before arranging audio.</p>
        {/if}
      {:else if activeLens === 'commit'}
        {#if !humanWorkspace && workspaceSource === 'durable' && openedSong}
          <CommitPanel
            simpleMode={creationMode === 'simple'}
            songId={openedSong.id}
            songName={openedSong.name}
            plan={durablePlan}
            takes={durableTakes}
            onRefreshTakes={refreshDurableTakes}
            onPlayTake={playCommitTake}
          />
        {:else}
          <p class="context-explainer">Open a saved Song from the durable Library before preparing a full-song commit.</p>
        {/if}
      {:else}
        <fieldset class="preview-controls" disabled={audioCreateWorking}>
        <SectionPreviewPanel
          songId={workspaceSource === 'durable' ? openedSong?.id ?? '' : ''}
          plan={durablePlan}
          planState={planStatus}
          section={selectedPreviewContext}
          onPlanChanged={handlePreviewPlanChanged}
          onContextSelection={selectLinkedCoproducerContext}
          onUseCandidateTake={(take, _previewSetId, candidateId) => void prepareTakeForArrange(take, candidateId)}
        />
        </fieldset>
      {/if}

      {#if !humanWorkspace && arrangementPanelVisited && workspaceSource === 'durable' && openedSong && durablePlan}
        <div class:arrangement-lens-hidden={activeLens !== 'arrange'}>
          <ArrangementPanel bind:dirty={legacyArrangementDirty}
            songId={openedSong.id}
            active={activeLens === 'arrange'}
            plan={durablePlan}
            takes={durableTakes}
            requestedTakeId={arrangementRequestedTakeId}
            requestedPreviewCandidateId={arrangementRequestedPreviewCandidateId}
            sourceRefreshToken={arrangementSourceRefreshToken}
            takesState={takesReadState}
            takesError={takesReadError}
            disabled={planControlsDisabled}
            onSaveArrangement={saveArrangementRevision}
          />
        </div>
      {/if}

      {#if workspaceSource === 'demo' && demoProposal}
        <section class="proposal-card" aria-label="Proposed plan change">
          <p class="workspace-eyebrow">Proposed change · not applied</p>
          <h4>Chorus A · three occurrences</h4>
          <p class="proposal-target">Pinned target · Chorus A identity</p>
          <p class="proposal-intent">“{demoProposal.intent}”</p>
          <ol>{#each demoProposal.treatments as treatment}<li><span>{visibleOccurrences.findIndex((item) => item.id === treatment.instanceId) + 1}.</span><strong>{treatment.label}</strong></li>{/each}</ol>
          {#if selectedIdentity?.id !== demoProposal.identityId}<p class="proposal-target-warning" role="status">The current selection changed. Re-select the pinned Chorus A target before applying.</p><button class="return-to-target" onclick={returnToProposalTarget}>Return to Chorus A</button>{/if}
          <div class="proposal-actions"><button class="apply-button" disabled={selectedIdentity?.id !== demoProposal.identityId} onclick={applyProposal}>Apply example locally</button><button onclick={dismissProposal}>Dismiss</button></div>
        </section>
      {/if}

      {#if workspaceSource === 'durable' && latestDurableChange}
        <div class="change-receipt"><strong>Durable Plan update</strong><p>{latestDurableChange}</p>{#if durablePlan?.undoTarget}<button class="undo-button" onclick={() => void undoLastChange()} disabled={planControlsDisabled}>Restore prior revision</button>{/if}</div>
      {:else if workspaceSource === 'demo' && latestDemoChange}
        <div class="change-receipt"><strong>{previousOccurrences ? 'Applied locally' : 'Latest interaction'}</strong><p>{latestDemoChange}</p>{#if previousOccurrences}<button class="undo-button" onclick={() => void undoLastChange()}>Undo</button>{/if}</div>
      {/if}
      {#if responseNote}<p class="response-note" role="status">{responseNote}</p>{/if}
      <div class="interaction-history"><span>{workspaceSource === 'durable' ? 'Recent Plan activity · this session' : 'Local fixture interaction history'}</span>{#each interactionHistory.slice(-3).reverse() as entry}<small>{entry}</small>{/each}</div>
    </aside>
  </div>{/if}
</section>
{/if}

<style>
  .return-to-music {justify-self:start;background:var(--button-bg);border:1px solid var(--line);color:var(--text-strong);border-radius:9px;padding:10px 14px;margin-bottom:14px;}
  .song-workspace { display: grid; gap: 18px; color: var(--text); padding: 4px 0 26px; }
  .song-heading { display: flex; align-items: end; justify-content: space-between; gap: 18px; flex-wrap: wrap; }
  .durable-picker { display: grid; gap: 12px; }
  .durable-picker-head { align-items: center; display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; }
  .durable-picker-head h3 { color: var(--text-strong); font-size: 17px; margin: 0 0 5px; }
  .durable-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; }
  .durable-actions button,.open-song-button { background: var(--button-bg); border-color: var(--line); color: var(--text-strong); font-size: 11px; font-weight: 750; padding: 8px 12px; }
  .durable-actions .durable-load-button,.open-song-button { background: var(--active-bg); border-color: var(--active-border); }
  .durable-picker-grid { align-items: end; display: grid; gap: 10px; grid-template-columns: minmax(140px,1fr) minmax(140px,1fr) auto; }
  .durable-picker-grid label { color: var(--text-label); display: grid; font-size: 10px; font-weight: 750; gap: 5px; margin: 0; }
  .durable-picker-grid select { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 10px; color: var(--text); min-width: 0; padding: 9px; }
  .durable-message { color: var(--text-subtle); font-size: 10px; line-height: 1.5; margin: 0; overflow-wrap: anywhere; }
  .error-message { color: #e8968d; }
  .prototype-boundary { background: var(--card-bg); border-left: 2px solid var(--blue); color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 10px 0; padding: 8px 10px; }
  .workspace-eyebrow { color: var(--muted); font-size: 10px; font-weight: 800; letter-spacing: .14em; line-height: 1.35; margin: 0 0 7px; text-transform: uppercase; }
  .song-heading h2 { color: var(--text-strong); font-size: clamp(28px, 3vw, 42px); letter-spacing: -.045em; line-height: 1; margin: 0; }
  .song-identity { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px; margin: 11px 0 0; font-size: 12px; }
  .song-identity small { border: 1px solid var(--line); border-radius: 999px; color: var(--muted); display: inline; font-size: 10px; padding: 2px 7px; }
  .lens-switcher { align-items: center; display: flex; flex-wrap: wrap; gap: 7px; }
  .lens-switcher button { align-items: center; background: var(--button-bg); border-color: var(--line); color: var(--text); display: inline-flex; gap: 6px; padding: 8px 12px; }
  .lens-switcher button.chosen { background: var(--active-bg); border-color: var(--active-border); color: var(--text-strong); }
  .human-surface-hidden { display: none; }
  .preview-controls, .audio-mutation-controls { margin: 0; padding: 0; border: 0; min-width: 0; }
  .arrangement-lens-hidden { display: none; }
  .workspace-grid { align-items: start; display: grid; gap: 16px; grid-template-columns: minmax(0, 1.65fr) minmax(285px, .9fr); }
  .workspace-grid.review-room-grid { grid-template-columns: minmax(0, 1.2fr) minmax(320px, .8fr); }
  .review-load-state { align-items: start; display: grid; gap: 10px; }
  .review-load-state p { margin: 0; }
  .plan-column { display: grid; gap: 14px; min-width: 0; }
  .surface { background: var(--panel-bg); border: 1px solid var(--line); border-radius: 19px; box-shadow: 0 12px 30px var(--panel-shadow); min-width: 0; padding: 17px; }
  .board-heading,.take-heading { align-items: center; display: flex; gap: 12px; justify-content: space-between; }
  .board-heading h3,.inspiration-tray h3,.take-heading h3,.context-heading h3 { color: var(--text-strong); font-size: 18px; letter-spacing: -.02em; margin: 0; }
  .fixture-pill,.asset-tag { border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 10px; padding: 5px 9px; white-space: nowrap; }
  .plan-action { background: var(--button-bg); border: 1px solid var(--line); border-radius: 9px; color: var(--text-strong); font-size: 10px; font-weight: 750; min-height: 36px; padding: 8px 10px; }
  .plan-action.primary { background: var(--active-bg); border-color: var(--active-border); }
  .preview-this-button { justify-self: start; margin-top: 10px; }
  .plan-action.danger { border-color: color-mix(in srgb, #e8968d, var(--line) 40%); color: #e8968d; }
  .plan-action:disabled { cursor: not-allowed; opacity: .48; }
  .add-section-row { align-items: end; display: grid; gap: 8px; grid-template-columns: minmax(0,1fr) auto; margin-top: 12px; }
  .add-section-row label { color: var(--text-label); font-size: 10px; font-weight: 750; grid-column: 1 / -1; margin: 0; }
  .add-section-row input,.plan-editor input,.plan-editor select,.plan-editor textarea { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 9px; color: var(--text); font: inherit; font-size: 11px; min-width: 0; padding: 9px; width: 100%; }
  .plan-editor { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 9px; padding: 11px; }
  .plan-editor h4 { color: var(--text-strong); font-size: 12px; margin: 0; }
  .plan-editor label { color: var(--text-label); display: grid; font-size: 10px; font-weight: 700; gap: 5px; margin: 0; }
  .plan-editor textarea { resize: vertical; }
  .editor-two-up { display: grid; gap: 8px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .editor-meta { color: var(--muted); font-size: 9px; line-height: 1.4; margin: 0; }
  .editor-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .identity-note { background: var(--active-bg); border: 1px solid var(--active-border); border-radius: 11px; color: var(--text); font-size: 12px; margin: 13px 0 10px; padding: 9px 11px; }
  .state-legend { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .state-chip { align-items: center; border: 1px solid var(--line); border-radius: 999px; display: inline-flex; font-size: 9px; font-weight: 750; line-height: 1.2; padding: 4px 7px; white-space: nowrap; }
  .state-chip.approved { border-color: var(--active-border); color: var(--cyan); }
  .state-chip.unresolved { border-color: var(--blue); color: var(--blue); }
  .state-chip.open { color: var(--muted); }
  .section-grid { display: grid; gap: 8px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .section-card { align-items: flex-start; background: var(--card-bg); border: 1px solid var(--line); border-radius: 13px; color: var(--text); display: flex; flex-direction: column; gap: 7px; min-height: 126px; padding: 11px; text-align: left; transition: border-color .14s ease, background .14s ease, transform .14s ease; }
  .section-card:hover:not(:disabled) { background: var(--button-hover-bg); transform: translateY(-1px); }
  .section-card.selected { background: var(--active-bg); border-color: var(--active-border); box-shadow: 0 0 0 2px color-mix(in srgb, var(--active-border), transparent 72%); }
  .section-card.chorus-card { border-top: 2px solid var(--cyan); }
  .section-card.chorus-card.selected { border-top-color: var(--cyan); }
  .card-topline { align-items: center; display: flex; justify-content: space-between; width: 100%; }
  .sequence-number { color: var(--muted); font-size: 9px; font-variant-numeric: tabular-nums; font-weight: 800; letter-spacing: .08em; }
  .instance-number,.identity-link { color: var(--cyan); font-size: 9px; font-weight: 700; }
  .section-card > strong { color: var(--text-strong); font-size: 13px; line-height: 1.15; }
  .card-states { display: flex; flex-wrap: wrap; gap: 4px; }
  .card-states .state-chip { font-size: 8px; padding: 3px 5px; }
  .treatment { color: var(--text-subtle); font-size: 10px; line-height: 1.25; }
  .context-panel { display: grid; gap: 13px; position: sticky; top: 18px; }
  .context-heading { border-bottom: 1px solid var(--line); padding-bottom: 12px; }
  .context-target { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 4px; padding: 11px; }
  .context-target > span,.interaction-history > span { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
  .context-target strong { color: var(--text-strong); font-size: 15px; }
  .context-target small { color: var(--muted); font-size: 10px; }
  .context-explainer { color: var(--text-subtle); font-size: 11px; line-height: 1.5; margin: 0; }
  .discuss-button,.proposal-button,.play-take { background: var(--button-bg); border-color: var(--active-border); color: var(--text-strong); font-size: 11px; font-weight: 800; justify-self: start; padding: 8px 12px; }
  .discussion-form { border-top: 1px solid var(--line); display: grid; gap: 8px; padding-top: 12px; }
  .discussion-form label { color: var(--text-label); font-size: 11px; font-weight: 700; margin: 0; }
  .discussion-form textarea { background: var(--control-bg); border-color: var(--control-border); border-radius: 11px; color: var(--text); font-size: 11px; min-height: 80px; padding: 9px; }
  .intent-hint,.local-only { color: var(--muted); font-size: 9px; line-height: 1.45; margin: 0; }
  .local-only { border-left: 2px solid var(--blue); padding-left: 8px; }
  .proposal-card { background: var(--card-bg); border: 1px solid var(--blue); border-radius: 14px; display: grid; gap: 9px; padding: 12px; }
  .proposal-card h4 { color: var(--text-strong); font-size: 14px; margin: 0; }
  .durable-coproducer { display: grid; gap: 12px; min-width: 0; }
  .coproducer-title-row,.coproducer-history-heading,.coproducer-proposal-heading { align-items: center; display: flex; gap: 10px; justify-content: space-between; min-width: 0; }
  .coproducer-title-row h4,.coproducer-proposals > h4 { color: var(--text-strong); font-size: 15px; margin: 0; }
  .coproducer-title-row .workspace-eyebrow { margin-bottom: 4px; }
  .coproducer-context-chip { background: var(--active-bg); border: 1px solid var(--active-border); border-radius: 12px; display: grid; gap: 4px; min-width: 0; padding: 10px; }
  .coproducer-context-chip > span,.coproducer-history-heading > div > span { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
  .coproducer-context-chip strong { color: var(--text-strong); font-size: 13px; overflow-wrap: anywhere; }
  .coproducer-context-chip small,.coproducer-history-heading small { color: var(--muted); font-size: 9px; overflow-wrap: anywhere; }
  .coproducer-context-choices { display: flex; flex-wrap: wrap; gap: 6px; }
  .coproducer-context-choices button,.quiet-history-button { background: var(--button-bg); border-color: var(--line); color: var(--text-subtle); font-size: 9px; padding: 6px 9px; }
  .coproducer-context-choices button.chosen { background: var(--active-bg); border-color: var(--active-border); color: var(--text-strong); }
  .coproducer-context-choices button:disabled,.quiet-history-button:disabled { cursor: not-allowed; opacity: .5; }
  .coproducer-state-note { background: var(--card-bg); border-left: 2px solid var(--blue); color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; padding: 8px 10px; }
  .unsupported-context { border-left-color: #d9ad65; }
  .stale-note { border-left-color: #d9ad65; }
  .coproducer-history,.coproducer-proposals { border-top: 1px solid var(--line); display: grid; gap: 9px; min-width: 0; padding-top: 11px; }
  .coproducer-history-heading > div { display: grid; gap: 3px; min-width: 0; }
  .coproducer-history-heading small { max-width: 220px; }
  .coproducer-messages { display: grid; gap: 7px; max-height: 320px; overflow: auto; }
  .coproducer-message { background: var(--card-bg); border: 1px solid var(--line); border-radius: 11px; display: grid; gap: 6px; min-width: 0; padding: 9px; }
  .coproducer-message.assistant { border-color: color-mix(in srgb, var(--blue), var(--line) 45%); }
  .coproducer-message > div { align-items: baseline; display: flex; flex-wrap: wrap; gap: 6px 9px; justify-content: space-between; }
  .coproducer-message > div strong { color: var(--text-strong); font-size: 10px; }
  .coproducer-message > div small,.message-context { color: var(--muted); font-size: 8px; }
  .coproducer-message p { color: var(--text); font-size: 10px; line-height: 1.5; margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .coproducer-history-empty { color: var(--muted); font-size: 10px; line-height: 1.45; margin: 0; }
  .coproducer-proposals > h4 { font-size: 12px; }
  .coproducer-proposal { background: var(--card-bg); border: 1px solid var(--blue); border-radius: 13px; display: grid; gap: 9px; min-width: 0; padding: 11px; }
  .coproducer-proposal.stale { border-color: color-mix(in srgb, #d9ad65, var(--line) 30%); }
  .coproducer-proposal-heading > div { min-width: 0; }
  .coproducer-proposal-heading > div > span { color: var(--cyan); font-size: 8px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
  .coproducer-proposal-heading h5 { color: var(--text-strong); font-size: 12px; line-height: 1.35; margin: 4px 0 0; overflow-wrap: anywhere; }
  .coproducer-proposal-heading > small,.proposal-revision-id { color: var(--muted); font-size: 8px; overflow-wrap: anywhere; }
  .proposal-revision-id,.proposal-rationale { margin: 0; }
  .proposal-rationale { color: var(--text-subtle); font-size: 10px; line-height: 1.45; white-space: pre-wrap; }
  .provider-receipt { background: var(--control-bg); border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 3px; padding: 7px 8px; }
  .provider-receipt strong { color: var(--text-label); font-size: 8px; }
  .provider-receipt span { color: var(--text); font-size: 9px; overflow-wrap: anywhere; }
  .provider-receipt small { color: var(--muted); font-size: 8px; }
  .proposal-operations { display: grid; gap: 6px; }
  .proposal-operations h6 { color: var(--text-label); font-size: 9px; margin: 0; }
  .proposal-operations ul,.proposal-notes ul { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; }
  .proposal-operations li { border-top: 1px solid var(--line); display: grid; gap: 4px; padding-top: 6px; }
  .proposal-operations li strong { color: var(--text); font-size: 9px; overflow-wrap: anywhere; }
  .operation-diff { align-items: center; color: var(--text-subtle); display: flex; flex-wrap: wrap; font-size: 9px; gap: 5px; overflow-wrap: anywhere; }
  .operation-diff span:first-child,.operation-diff span:last-child { background: var(--control-bg); border: 1px solid var(--line); border-radius: 6px; padding: 4px 6px; }
  .operation-diff span[aria-hidden="true"] { color: var(--cyan); font-weight: 800; }
  .operation-unsupported { color: #e5b872; font-size: 9px; line-height: 1.4; margin: 0; }
  .proposal-notes { display: grid; gap: 5px; }
  .proposal-notes > strong { color: var(--text-label); font-size: 9px; }
  .proposal-notes li,.proposal-notes p { color: var(--text-subtle); font-size: 9px; line-height: 1.4; margin: 0; overflow-wrap: anywhere; }
  .proposal-notes.warnings > strong,.proposal-notes.warnings li { color: #e5b872; }
  .proposal-target { color: var(--cyan); font-size: 9px; font-weight: 800; margin: 0; text-transform: uppercase; }
  .proposal-target-warning { color: var(--text-subtle); font-size: 10px; line-height: 1.4; margin: 0; }
  .return-to-target { justify-self: start; font-size: 10px; padding: 7px 11px; }
  .proposal-intent { color: var(--text-subtle); font-size: 10px; font-style: italic; margin: 0; }
  .proposal-card ol { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; }
  .proposal-card li { align-items: center; border-top: 1px solid var(--line); color: var(--text); display: flex; gap: 9px; font-size: 11px; padding-top: 7px; }
  .proposal-card li span { color: var(--muted); font-variant-numeric: tabular-nums; }
  .proposal-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 2px; }
  .proposal-actions button,.undo-button { font-size: 10px; padding: 7px 11px; }
  .apply-button { background: var(--active-bg); border-color: var(--active-border) !important; color: var(--text-strong); font-weight: 800; }
  .change-receipt { background: var(--active-bg); border: 1px solid var(--active-border); border-radius: 12px; display: grid; gap: 7px; padding: 10px; }
  .change-receipt strong { color: var(--text-strong); font-size: 11px; }
  .change-receipt p,.response-note { color: var(--text-subtle); font-size: 10px; line-height: 1.45; margin: 0; }
  .undo-button { justify-self: start; }
  .response-note { border-left: 2px solid var(--cyan); padding-left: 8px; }
  .interaction-history { border-top: 1px solid var(--line); display: grid; gap: 6px; padding-top: 10px; }
  .interaction-history small { color: var(--muted); font-size: 9px; line-height: 1.4; }
  .selected-plan { display: grid; gap: 9px; }
  .selected-state-card { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: flex; flex-wrap: wrap; gap: 6px; padding: 10px; }
  .selected-state-card > strong { color: var(--text-strong); flex-basis: 100%; font-size: 13px; }
  .inspiration-tray { align-items: center; display: grid; gap: 12px; grid-template-columns: minmax(140px, .8fr) minmax(170px, 1fr) minmax(150px, 1fr); }
  .fixture-asset { align-items: center; background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: flex; gap: 9px; min-width: 0; padding: 9px; }
  .asset-icon { align-items: center; background: var(--icon-bg); border-radius: 9px; color: var(--cyan); display: grid; flex: 0 0 30px; height: 30px; justify-content: center; }
  .fixture-asset > span:nth-child(2) { min-width: 0; }
  .fixture-asset strong,.take-row strong { color: var(--text-strong); display: block; font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fixture-asset small,.take-row small { color: var(--muted); display: block; font-size: 9px; margin-top: 3px; }
  .asset-tag { font-size: 8px; margin-left: auto; padding: 3px 6px; }
  .drop-placeholder { align-items: center; border: 1px dashed var(--control-border); border-radius: 12px; color: var(--muted); display: flex; gap: 3px 9px; justify-content: center; min-height: 50px; padding: 8px; text-align: left; }
  .drop-placeholder strong { color: var(--text-subtle); font-size: 10px; }
  .drop-placeholder span { font-size: 9px; }
  .take-shelf { display: grid; gap: 10px; }
  .take-heading { flex-wrap: wrap; }
  .playing-label { color: var(--cyan); font-size: 9px; }
  .take-list { display: grid; }
  .durable-take-list { display: grid; gap: 8px; }
  .durable-take-row { align-items: center; border-top: 1px solid var(--line); display: flex; gap: 10px; justify-content: space-between; min-width: 0; padding: 9px 0 0; }
  .durable-take-row.selected-take { border-top-color: var(--active-border); }
  .take-select { background: transparent; border: 0; color: var(--text); flex: 1; min-width: 0; padding: 5px; text-align: left; }
  .take-select[aria-pressed="true"] { background: var(--active-bg); border-radius: 9px; }
  .take-select strong { color: var(--text-strong); display: block; font-size: 11px; }
  .take-select small { color: var(--muted); display: block; font-size: 9px; margin-top: 3px; }
  .durable-take-details { border-top: 1px solid var(--line); display: grid; gap: 8px; padding-top: 12px; }
  .durable-take-details h4 { color: var(--text-strong); font-size: 12px; margin: 0; }
  .durable-take-details dl { display: grid; gap: 5px 12px; grid-template-columns: minmax(120px,.45fr) minmax(0,1fr); margin: 0; }
  .durable-take-details dt { color: var(--muted); font-size: 9px; margin: 0; }
  .durable-take-details dd { color: var(--text-subtle); font-size: 9px; margin: 0; overflow-wrap: anywhere; }
  .asset-actions { display: flex; flex-wrap: wrap; gap: 7px; }
  .asset-actions button { font-size: 10px; padding: 7px 10px; }
  .take-review { background: var(--card-bg); border: 1px solid var(--line); border-radius: 12px; display: grid; gap: 10px; margin-top: 5px; padding: 12px; }
  .take-review-heading { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
  .take-review-heading h4 { color: var(--text-strong); font-size: 13px; margin: 0; }
  .review-state { color: var(--muted); font-size: 9px; }
  .review-state.saved { color: var(--cyan); }
  .review-lineage,.review-help { color: var(--muted); font-size: 9px; line-height: 1.5; margin: 0; overflow-wrap: anywhere; }
  .review-rating { align-items: center; border: 0; display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; }
  .review-rating legend { color: var(--text-label); font-size: 10px; font-weight: 750; margin-right: 4px; }
  .review-rating legend span { color: var(--muted); font-weight: 500; }
  .review-rating button,.review-secondary,.review-save { background: var(--button-bg); border: 1px solid var(--line); border-radius: 8px; color: var(--text); font-size: 9px; font-weight: 700; padding: 6px 9px; }
  .review-rating button.chosen { background: var(--active-bg); border-color: var(--active-border); color: var(--text-strong); }
  .review-sections { display: grid; gap: 8px; }
  .review-section { border: 1px solid var(--line); border-radius: 9px; display: grid; gap: 8px; min-width: 0; padding: 9px; }
  .review-section legend { color: var(--text-strong); font-size: 10px; font-weight: 750; max-width: 100%; padding: 0 4px; }
  .review-section legend span { color: var(--muted); font-size: 8px; font-weight: 500; margin-left: 6px; }
  .review-traits { display: grid; gap: 6px 10px; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .review-traits label,.review-note { color: var(--text-label); display: grid; font-size: 9px; font-weight: 650; gap: 4px; margin: 0; }
  .review-traits select,.review-note textarea { background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 7px; color: var(--text); font: inherit; min-width: 0; padding: 6px; }
  .review-note textarea { font-size: 10px; line-height: 1.45; resize: vertical; }
  .review-note textarea::placeholder { color: var(--muted); }
  .review-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 7px; }
  .review-save { background: var(--active-bg); border-color: var(--active-border); color: var(--text-strong); }
  .review-save:disabled,.review-secondary:disabled { cursor: not-allowed; opacity: .55; }
  .take-row { align-items: center; border-top: 1px solid var(--line); display: flex; gap: 10px; justify-content: space-between; min-width: 0; padding: 9px 0 0; }
  .take-row > span { min-width: 0; }
  .empty-takes { color: var(--muted); font-size: 10px; line-height: 1.5; margin: 0; }
  @media (min-width: 1101px) { .section-grid { grid-template-columns: repeat(3,minmax(0,1fr)); } }
  @media (max-width: 1100px) { .workspace-grid { grid-template-columns: 1fr; }.context-panel { position: static; } }
  @media (max-width: 690px) { .song-heading { align-items: flex-start; flex-direction: column; }.workspace-grid { gap: 12px; }.surface { padding: 13px; }.section-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }.inspiration-tray { grid-template-columns: 1fr 1fr; }.inspiration-tray > div:first-child { grid-column: 1 / -1; }.drop-placeholder { align-items: flex-start; flex-direction: column; }.lens-switcher { width: 100%; }.lens-switcher button { flex: 1 1 auto; justify-content: center; }.durable-picker-head { align-items: flex-start; flex-direction: column; }.durable-picker-grid { grid-template-columns: 1fr; }.open-song-button { justify-self: stretch; }.durable-take-row { align-items: stretch; flex-direction: column; }.add-section-row { grid-template-columns: minmax(0,1fr) auto; }.add-section-row .plan-action { min-width: 86px; }.editor-actions .plan-action { flex: 1 1 auto; } }
  @media (max-width: 390px) { .section-grid,.inspiration-tray,.review-traits { grid-template-columns: 1fr; }.inspiration-tray > div:first-child { grid-column: auto; }.board-heading { align-items: flex-start; }.fixture-pill { font-size: 9px; }.card-states .state-chip { font-size: 7px; }.durable-take-details dl { grid-template-columns: 1fr; } }
</style>
