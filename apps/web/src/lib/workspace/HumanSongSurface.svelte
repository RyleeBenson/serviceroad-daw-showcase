<script lang="ts">
  import { tick, onMount, onDestroy } from 'svelte';
  import { getAudioWorkbenchCatalog } from '$lib/control-api';
  import type { AppliedSourceSelection } from '$lib/control-api';
  import ArrangementAudition from './ArrangementAudition.svelte';
  import {legacyPlanDocument,legacyComposition} from "../composition-compat";
  import type { ArrangementClip, ArrangementDocument, ConversationDraft, CoproducerCompositionSelection, ControlSong, ControlTake, CoproducerHistory, RecoverableCoproducerProposal, CoproducerOperation, CoproducerProposal, SongConversationAction, SongPlanRead } from '$lib/control-api';
  import CompositionSketch from './CompositionSketch.svelte';
  import ScoreRecordingReceipt from './ScoreRecordingReceipt.svelte';
  import ConversationPassagePlayer from './ConversationPassagePlayer.svelte';
  import ConnectedSongDraftPlayer from './ConnectedSongDraftPlayer.svelte';
  import DurableAudioWorkbench from './DurableAudioWorkbench.svelte';
  import ArrangementPanel from './ArrangementPanel.svelte';
  import NewConversationSurface from './newConversationSurface.svelte';
  import SongExports from './SongExports.svelte';
  import SongAudioActions from './SongAudioActions.svelte';
  import SavedAudioPlan from './SavedAudioPlan.svelte';
  import MaterialCheckpoint from './MaterialCheckpoint.svelte';
  import InvalidProposalRevisions from './InvalidProposalRevisions.svelte';
  import type { InvalidProposalRevision } from '$lib/control-api';
  import PlanSectionAuditions from './PlanSectionAuditions.svelte';
  import type { SongAudioPlanSelection, SongPlanAuditions } from '$lib/control-api';

  export let song: ControlSong | null = null;
  export let plan: SongPlanRead | null = null;
  export let songs: ControlSong[] = [];
  export let indexState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  export let indexError = '';
  export let opening = false;
  export let delayed = false;
  export let openError = '';
  export let planState = 'not-open';
  export let planError = '';
  export let history: CoproducerHistory | null = null;
  export let historyState = 'idle';
  export let historyError = '';
  export let invalidProposalRevisions: InvalidProposalRevision[] = [];
  export let revisableInvalidProposalIds: string[] = [];
  export let revisingInvalidProposalId = '';
  export let invalidProposalRevisionUncertain = false;
  export let invalidProposalRevisionError = '';
  export let onReviseInvalidProposal: (item: InvalidProposalRevision) => void = () => {};
  export let onRefreshInvalidProposal: (item: InvalidProposalRevision) => void = () => {};
  export let recoverableOutlines: RecoverableCoproducerProposal[] = [];
  export let recoverableOutlineIds: string[] = [];
  export let recoveringOutlineId = '';
  export let outlineRecoveryUncertain = false;
  export let outlineRecoveryRefreshing = false;
  export let outlineRecoveryNotice = '';
  export let outlineRecoveryError = '';
  export let onRecoverOutline: (item: RecoverableCoproducerProposal) => void = () => {};
  export let onRefreshOutlineRecovery: () => void = () => {};
  export let selectedSectionId: string | null = null;
  export let compositionSelection: CoproducerCompositionSelection | null = null;
  export let writtenSelectionActive = false;
  export let canUndo = false;
  export let selectedProposalId: string | null = null;
  export let managedProposalId: string | null = null;
  export let comparisonPreferences = { source: 'original' as 'original' | 'suggestion', includeTransition: false };
  export let message = '';
  export let conversationMode = false;
  export let creationMode: 'simple' | 'advanced' = 'advanced';
  export let styleText = '';
  export let newSongName = '';
  export let lyricsText = '';
  export let referenceNotes = '';
  export let canPropose = false;
  export let canAudition = false;
  export let action = '';
  export let audioCreateWorking = false;
  export let songAudioAction: SongConversationAction | null = null;
  export let songAudioActions: SongConversationAction[] = [];
  export let songAudioLoading = false;
  export let planAuditions: SongPlanAuditions | null = null;
  export let canFinalizePlanAudio = false;
  export let finalizingPlanAudio = false;
  export let onFinalizePlanAudio: () => void = () => {};
  export let onRevisitPlanSection: (occurrenceId: string) => void = () => {};
  export let requestMode: 'create' | 'plan' = 'create';
  export let onRequestModeChange: (mode: 'create' | 'plan') => void = () => {};
  export let canResumeSongAudio = false;
  export let canRecoverSongAudio = false;
  export let onSelectSongAudio: (id: string) => void = () => {};
  export let onResumeSongAudio: () => void = () => {};
  export let onRecoverSongAudio: () => void = () => {};
  export let songAudioBusy = false;
  export let songAudioError = '';
  export let songAudioUncertain = false;
  export let canKeepSongAudio = false;
  export let canKeepAudioPlan = false;
  export let onContinueAudioPlan: (selection: SongAudioPlanSelection) => void = () => {};
  export let onKeepAudioPlan: (stepId: string) => void = () => {};
  export let onUseAudioPlanSource: (stepId: string) => void = () => {};
  export let onRefreshSongAudio: () => void = () => {};
  export let onKeepSongAudio: () => void = () => {};
  export let notice = '';
  export let takes: ControlTake[] = [];
  export let canOpenArrange = false;
  export let canDownloadMidi = false;
  export let midiExportState: 'idle' | 'checking' = 'idle';
  export let midiExportError = '';
  export let midiExportNotice = '';
  export let focusDetails = false;
  export let arrangementActive = false;
  export let arrangementPanelVisited = false;
  export let requestedTakeId = '';
  export let requestedPreviewCandidateId = '';
  export let requestedEstimateTarget: { songId: string; clipId: string; assetId: string; sha256: string; requestId: number } | null = null;
  export let onOpenKeptMixEstimates: (clip: ArrangementClip) => void = () => {};
  export let sourceRefreshToken = 0;
  export let onReconstructionSaved: (ownerSongId: string) => void = () => {};
  export let onSourceCatalogChanged: (ownerSongId: string) => void = () => {};
  export let arrangementDisabled = true;
  export let arrangementDirty = false;
  export let unsavedChanges = false;
  export let takesState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  export let takesError = '';
  export let selectedTakeId: string | null = null;
  export let downloadingTakeAssetIds: string[] = [];
  export let takeExportError = '';
  export let takeExportNotice = '';
  export let registeringTakeSourceId = '';
  export let takeSourceError = '';
  export let takeSourceNotice = '';
  export let canKeep: (proposal: CoproducerProposal) => boolean;
  export let canDismiss: (proposal: CoproducerProposal) => boolean;
  export let isCurrent: (proposal: CoproducerProposal) => boolean;
  export let canAuditionProposal: (proposal: CoproducerProposal) => boolean;
  export let diffFor: (proposal: CoproducerProposal, operation: CoproducerOperation) => { safe: boolean; label: string; before: string; after: string; details: string[] };
  export let onOpen: (id: string) => void;
  export let onLoadSongs: () => void;
  export let onRetry: () => void;
  export let onReloadPlan: () => void;
  export let onReloadHistory: () => void;
  export let onSelectSection: (id: string) => void;
  export let onCompositionSelectionChange: (selection: CoproducerCompositionSelection) => void = () => {};
  export let onSelectProposal: (id: string) => void;
  export let onPreferences: (value: { source: 'original' | 'suggestion'; includeTransition: boolean }) => void;
  export let onKeep: (proposal: CoproducerProposal) => void;
  export let onDismiss: (proposal: CoproducerProposal) => void;
  export let onUndo: () => void = () => {};
  export let onDiscuss: () => void;
  export let onAudition: () => void = () => {};
  export let onTools: (view: 'plan' | 'preview' | 'commit' | 'arrange') => void;
  export let onReturnToSong: () => void = () => {};
  export let onSaveArrangement: (arrangement: ArrangementDocument, summary: string, baseRevisionId?: string) => boolean | void | Promise<boolean | void> = () => false;
  export let onSelectTake: (take: ControlTake) => void;
  export let onPlayTake: (take: ControlTake) => void;
  export let onDownloadTake: (take: ControlTake) => void;
  export let onDownloadMidi: () => void = () => {};
  export let onPrepareTakeForArrange: (take: ControlTake) => void = () => {};
  export let onContextSelection: (value: any) => void;
  export let onNewSong: () => void = () => {};
  export let onStartWithRecording: () => void = () => {};
  export let onOpenSourcePassage: (clip: ArrangementClip) => void = () => {};
  export let conversationScope: 'song' | 'selected-section' = 'selected-section';
  export let conversationContextLabel = 'Whole Song';
  export let alternativeEditLabel = '';
  export let alternativeSelected = false;
  export let alternativeEditLocked = false;
  export let onClearAlternativeEdit:()=>void=()=>{};
  export let appliedSourceSelections: AppliedSourceSelection[] = [];
  export let sourceSelectionStatus: 'checking'|'ready'|'invalid' = 'ready';
  export let sourceSelectionNotice = '';
  export let onApplySourceSelection: (selection: AppliedSourceSelection) => boolean = () => false;
  export let onRemoveSourceSelection: (assetId: string) => void = () => {};
  export let conversationSourceLabel = '';
  export let onClearConversationSource: () => void = () => {};
  export let onConversationScopeChange: (scope: 'song' | 'selected-section') => void = () => {};

  let switcherOpen = false;
  let audioOpen = false;
  let audioPanelVisited = false;
  let audioWorkbench: DurableAudioWorkbench | undefined;
  let sourcePanelWasOpen = false;
  $: if (sourcePanelWasOpen && (!audioOpen || arrangementActive)) { sourcePanelWasOpen = false; audioWorkbench?.closeSelection(); }
  $: if (audioOpen && !arrangementActive) sourcePanelWasOpen = true;
  let audioCreationSource: 'written' | 'original' = 'written';
  let fullSongRecordingOpen = false;
  let planningOpen = false;
  let sourceReferenceFocusRequest: {referenceId: string | null; sequence: number} | null = null;
  let sourceReferenceFocusSequence = 0;
  async function reviewSourceTiming(referenceId: string | null) {
    const owner = song?.id;
    planningOpen = true;
    onTools('plan');
    await tick();
    if (song?.id !== owner) return;
    sourceReferenceFocusRequest = {referenceId, sequence: ++sourceReferenceFocusSequence};
  }
  function chooseRequestMode(mode: 'create' | 'plan') {
    onRequestModeChange(mode);
    planningOpen = mode === 'plan';
  }
  let lastManagedProposalId: string | null = null;
  $: if(managedProposalId!==lastManagedProposalId){lastManagedProposalId=managedProposalId;if(managedProposalId)planningOpen=true;}
  let alternativesOpen = false;
  let alternativesVisited = false;
  let planningElement: HTMLDetailsElement | undefined;
  let alternativesElement: HTMLDetailsElement | undefined;
  let requestElement: HTMLElement | undefined;
  let songAudioElement: HTMLDivElement | undefined;
  async function reviewPlanAudition(occurrenceId: string, actionId: string) {
    if (!song || !planAuditions || planAuditions.revisionId.toLowerCase() !== plan?.currentRevision.id.toLowerCase()) return;
    const owner = song.id;
    const section = planAuditions.sections.find(item => item.occurrenceId === occurrenceId);
    if (!section?.actionIds.includes(actionId) || !songAudioActions.some(item => item.id === actionId && item.songId === song!.id)) return;
    onRevisitPlanSection(occurrenceId);
    onSelectSongAudio(actionId);
    await tick();
    if (song?.id !== owner) return;
    songAudioElement?.scrollIntoView({ block: 'nearest' });
    songAudioElement?.focus({ preventScroll: true });
  }
  $: if (alternativesOpen) alternativesVisited = true;
  $: arrangement = plan?.currentRevision.document.arrangement;
  let mounted=false, playbackRead=0, playbackSourcesKey='', playbackSourcesLoading=false, playbackSourcesError='';
  let playbackAssets:Record<string,{url:string;sha256:string;contentType:string;sampleRateHz:number;sampleCount:number;byteCount?:number}>={};
  $: auditionAssets=withSavedActionAudio(playbackAssets,songAudioActions,arrangement);
  function withSavedActionAudio(catalog:typeof playbackAssets,actions:SongConversationAction[],saved:ArrangementDocument|undefined) {
    const assets={...catalog};
    for(const action of actions){
      const outputs = [...(action.outputs ?? []), ...(action.output ? [action.output] : [])];
      for (const output of outputs) {
        const clip=saved?.clips.find(item=>item.source.assetId.toLowerCase()===output.assetId.toLowerCase()&&item.source.sha256.toLowerCase()===output.sha256.toLowerCase());
        if(!clip||assets[output.assetId.toLowerCase()])continue;
        assets[output.assetId.toLowerCase()]={url:`/control/v1/assets/${encodeURIComponent(output.assetId)}/content`,sha256:output.sha256,contentType:'audio/wav',sampleRateHz:output.sampleRateHz,sampleCount:output.decodedSampleCount,byteCount:output.byteCount};
      }
    }
    return assets;
  }
  $: playbackKey=song&&arrangement?.clips.length?`${song.id}:${plan?.currentRevision.id}:${sourceRefreshToken}`:'';
  $: if(mounted && playbackKey!==playbackSourcesKey){playbackSourcesKey=playbackKey;playbackAssets={};playbackSourcesError='';if(playbackKey&&song)void loadPlaybackSources(song.id,playbackKey);else playbackRead++;}
  onMount(()=>{mounted=true;});
  onDestroy(()=>{playbackRead++;});
  async function loadPlaybackSources(owner:string,key:string) {
    const read=++playbackRead;playbackSourcesLoading=true;playbackSourcesError='';
    try {
      const catalog=await getAudioWorkbenchCatalog(owner);
      if(read!==playbackRead||owner!==song?.id||key!==playbackKey)return;
      const assets:typeof playbackAssets={};
      for(const source of catalog.assets){
        if(!arrangement?.clips.some(clip=>clip.source.assetId.toLowerCase()===source.asset.id.toLowerCase()))continue;
        assets[source.asset.id.toLowerCase()]={url:`/control/v1/assets/${encodeURIComponent(source.asset.id)}/content`,sha256:source.asset.sha256,contentType:source.asset.contentType,sampleRateHz:source.decodeSampleRateHz,sampleCount:source.sampleCount,byteCount:source.asset.byteCount};
      }
      playbackAssets=assets;
    } catch(cause){if(read===playbackRead)playbackSourcesError='The saved recordings could not be loaded for listening together. Refresh to try again.';}
    finally{if(read===playbackRead)playbackSourcesLoading=false;}
  }
  export async function openWorkspaceTool(view: 'plan'|'preview'|'commit'|'arrange') {
    await tick();
    if(view==='commit') { await openAudioWorkflow(); return; }
    if(view==='plan') planningOpen=true;
    if(view==='preview') alternativesOpen=true;
    await tick();
    const target = view==='plan' ? planningElement : view==='preview' ? alternativesElement : null;
    target?.scrollIntoView({block:'start'});
    target?.querySelector('summary')?.focus();
  }
  async function prepareRequest(text: string) {
    if (message.trim() && !window.confirm('Replace the unsent request? Saved music stays unchanged.')) return;
    message=text; onRequestModeChange('create');
    await tick(); requestElement?.scrollIntoView({block:'start'}); requestElement?.querySelector('textarea')?.focus();
  }
  let audioWorkflowSongId = '';
  $: if ((song?.id ?? '') !== audioWorkflowSongId) { audioWorkflowSongId = song?.id ?? ''; audioCreationSource = 'written'; fullSongRecordingOpen = false; planningOpen=requestMode==='plan'; sourceReferenceFocusRequest=null; alternativesOpen=false; alternativesVisited=false; audioOpen=false; audioPanelVisited=false; }
  let audioWorkflowElement: HTMLDetailsElement | undefined;
  let audioSourcesElement: HTMLDetailsElement | undefined;
  export async function openAudioWorkflow() {
    fullSongRecordingOpen = true;
    audioCreationSource = 'written';
    await tick();
    audioWorkflowElement?.scrollIntoView({ block: 'start' });
    audioWorkflowElement?.querySelector('summary')?.focus();
  }
  export async function openSourcePassage(clip: ArrangementClip): Promise<void> {
    await openOriginalAudio();
    await audioWorkbench?.openSourcePassage(clip.source.assetId,{startSample:clip.source.startSample,endSample:clip.source.endSample,sampleRateHz:clip.source.sampleRateHz},clip.source.audioRegionId);
  }
  async function describeSelectedPassage() {
    onRequestModeChange('create');
    if(!message.trim())message='Change this selected passage: ';
    await tick();requestElement?.scrollIntoView({block:'start'});requestElement?.querySelector('textarea')?.focus();
  }
  export async function openSources() { await openOriginalAudio(); }
  async function openOriginalAudio() {
    await tick();
    audioCreationSource = 'original';
    audioOpen = true;
    await tick();
    audioSourcesElement?.scrollIntoView({ block: 'start' });
  }
  let detailsOpen = false;
  let previousFocusDetails = false;
  $: if (focusDetails !== previousFocusDetails) { previousFocusDetails = focusDetails; detailsOpen = focusDetails; if(focusDetails)planningOpen=true; }
  $: if (audioOpen) audioPanelVisited = true;
  function hasKeptTake(clip: ArrangementClip, savedTakes: ControlTake[]): boolean {
    return savedTakes.some(take => take.id.toLowerCase() === clip.source.takeId?.toLowerCase()
      && take.audio.id.toLowerCase() === clip.source.assetId.toLowerCase()
      && take.audio.sha256?.toLowerCase() === clip.source.sha256.toLowerCase());
  }
  $: listenTake = takes.find(take => take.id === selectedTakeId) ?? takes[0] ?? null;
  let copyNotice = '';
  let conversationSupportOwner = '', conversationSupportText = '', conversationSupportNotice = '';
  $: if (conversationSupportOwner !== (song?.id ?? '')) {
    conversationSupportOwner = song?.id ?? '';
    conversationSupportText = ''; conversationSupportNotice = '';
  }
  $: canReadConversationSupport = historyState === 'ready' && !!song && !!history?.thread
    && history.thread.songId.toLowerCase() === song.id.toLowerCase();
  function audioPlanSupportSnapshot() {
    return songAudioActions.filter(item => item.kind === 'audio_plan' && item.songId.toLowerCase() === song?.id.toLowerCase())
      .map(item => ({id:item.id, status:item.status, stage:item.stage, canContinue:item.canContinue,
        blocker:item.blocker, error:item.error, planningDiagnostics:item.planningDiagnostics ?? null, childExecution:item.childExecution ?? null}));
  }
  function conversationSupportSnapshot() {
    if (!canReadConversationSupport || !song || !history?.thread) throw new Error('Load this Song’s saved conversation before reading its support records.');
    return JSON.stringify({
      schemaVersion: 1, kind: 'song-conversation-support-records', capturedAt: new Date().toISOString(),
      songId: song.id, currentRevisionId: plan?.currentRevision.id ?? null, thread: history.thread,
      audioPlans: audioPlanSupportSnapshot(),
      messages: history.messages.map(message => ({
        id: message.id, role: message.role, kind: message.kind, createdAt: message.createdAt,
        proposalId: message.proposalId, content: message.content, context: message.context
      }))
    }, null, 2);
  }
  function showConversationSupport() {
    try { conversationSupportText = conversationSupportSnapshot(); conversationSupportNotice = 'Showing a snapshot of the conversation records already loaded for this Song.'; }
    catch (cause) { conversationSupportNotice = cause instanceof Error ? cause.message : 'Conversation support records could not be read.'; }
  }
  function downloadConversationSupport() {
    let url = '';
    try {
      const text = conversationSupportSnapshot();
      url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = window.document.createElement('a');
      link.href = url; link.download = `song-${song!.id}-conversation-support.json`;
      window.document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); }
      conversationSupportNotice = 'Conversation support download requested.';
    } catch (cause) { conversationSupportNotice = cause instanceof Error ? cause.message : 'Conversation support records could not be downloaded.'; }
    finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  let conversationDraft: ConversationDraft | null = null;
  type MusicalCompositionOperation = Extract<CoproducerOperation, { type: 'draft_song_composition' | 'edit_connected_song_pitches' | 'edit_upper_acoustic_pitches' | 'replace_composition_phrase' | 'change_composition_rhythm' | 'replace_instrument_role_phrase' | 'change_composition_harmony' | 'change_composition_voicing' }>;
  function isMusicalCompositionOperation(operation: CoproducerOperation): operation is MusicalCompositionOperation {
    return ['draft_song_composition', 'edit_connected_song_pitches', 'edit_upper_acoustic_pitches', 'replace_composition_phrase', 'change_composition_rhythm', 'replace_instrument_role_phrase', 'change_composition_harmony', 'change_composition_voicing'].includes(operation.type);
  }
  function isBoundedCompositionOperation(operation: CoproducerOperation): operation is Extract<CoproducerOperation, { type: 'replace_composition_phrase' | 'change_composition_rhythm' | 'replace_instrument_role_phrase' | 'change_composition_harmony' | 'change_composition_voicing' }> {
    return ['replace_composition_phrase', 'change_composition_rhythm', 'replace_instrument_role_phrase', 'change_composition_harmony', 'change_composition_voicing'].includes(operation.type);
  }
  $: document = plan ? legacyPlanDocument(plan.currentRevision.document) : undefined;
  $: modernPlan = plan?.currentRevision.document.musicalPlan;
  $: modernScore = plan?.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition:null;
  $: modernSection = modernPlan?.occurrences.find(item=>item.id===selectedSectionId);
  $: conversationDraft = document?.conversationDraft ?? null;
  $: connectedSongDraft = conversationDraft?.connectedSong ?? null;
  $: activeCompositionSelection = document?.composition ? compositionSelection : null;
  $: instances = [...(document?.sectionInstances ?? [])].sort((a,b) => a.order - b.order);
  $: selected = instances.find(item => item.id === selectedSectionId);
  $: selectedOutline = conversationDraft?.sequence.find(item => item.id === selectedSectionId);
  $: selectedOutlineIdentity = conversationDraft?.sectionIdentities.find(item => item.id === selected?.sectionDefinitionId);
  $: definition = document?.sectionDefinitions.find(item => item.id === selected?.sectionDefinitionId);
  $: musicalSection = document?.composition?.sections.find(item => item.sectionInstanceId === selectedSectionId);
  $: pending = (history?.proposals ?? []).filter(item => (item.status === 'proposed' || item.status === 'stale') && item.id.toLowerCase() !== managedProposalId?.toLowerCase());
  function affects(item: CoproducerProposal, id: string | null, definitionId: string | undefined) {
    return item.operations.some(op => op.type === 'edit_connected_song_pitches' || op.type === 'edit_upper_acoustic_pitches' ? op.sectionInstanceId === id
      : isBoundedCompositionOperation(op) ? op.sectionInstanceId === id
      : op.type === 'draft_song_composition' ? true
      : op.type === 'create_passage' || op.type === 'revise_passage' ? op.sequenceId === id
      : op.type === 'set_outline' ? op.draft.sequence.some(entry => entry.id === id)
      : op.type === 'set_field' ? op.target.id === id || op.target.id === definitionId || op.target.kind === 'plan' : true);
  }
  $: suggestions = pending.filter(item => affects(item, selectedSectionId, definition?.id));
  $: suggestion = pending.find(item => item.id === selectedProposalId) ?? suggestions[0] ?? pending[0] ?? null;
  $: keepAllowed = !audioCreateWorking && planState === 'ready' && historyState === 'ready' && !planError && !action && !!suggestion && canKeep(suggestion);
  $: dismissAllowed = !audioCreateWorking && historyState==='ready' && !historyError && !action && !!suggestion && canDismiss(suggestion);
  $: suggestionCurrent = !!plan && !!suggestion && isCurrent(suggestion);
  $: compositionEdit = suggestion?.operations.find((op): op is Extract<CoproducerOperation, {type:'edit_upper_acoustic_pitches'}> => op.type === 'edit_upper_acoustic_pitches');
  $: connectedSongPitchEdit = suggestion?.operations.find((op): op is Extract<CoproducerOperation, {type:'edit_connected_song_pitches'}> => op.type === 'edit_connected_song_pitches');
  $: musicalCompositionOperation = suggestion?.operations.find(isMusicalCompositionOperation) ?? null;
  $: rangedCompositionEdits = suggestion?.operations.filter(isBoundedCompositionOperation) ?? [];
  $: initialCompositionDraft = musicalCompositionOperation?.type === 'draft_song_composition' ? musicalCompositionOperation : null;
  $: rangedCompositionEdit = musicalCompositionOperation && musicalCompositionOperation.type !== 'draft_song_composition' ? musicalCompositionOperation : null;
  $: rangedCompositionEditCount = rangedCompositionEdits.reduce((total, operation) => total + operation.changedEventIds.length, 0);
  $: proposalDraft = suggestion?.afterDocument.conversationDraft ?? null;
  $: passageOperation = suggestion?.operations.find((operation): operation is Extract<CoproducerOperation, { type: 'create_passage' | 'revise_passage' }> => operation.type === 'create_passage' || operation.type === 'revise_passage');
  $: proposalPassageSectionId = passageOperation?.sequenceId ?? selectedSectionId;
  $: proposedPassage = passageOperation ? proposalDraft?.passages.find(item => item.sequenceId === proposalPassageSectionId) ?? passageOperation.passage : null;
  $: originalPassage = suggestion?.beforeDocument.conversationDraft?.passages.find(item => item.sequenceId === proposalPassageSectionId) ?? null;
  $: savedPassage = conversationDraft?.passages.find(item => item.sequenceId === selectedSectionId) ?? null;
  $: connectedSection = connectedSongDraft?.sections.find(item => item.sequenceId === selectedSectionId) ?? null;
  $: sectionOccurrence = instances.find(item => item.id === selectedSectionId)?.occurrence ?? 1;
  $: targetLabel = conversationScope === 'song' ? 'Whole Song' : writtenSelectionActive ? describeCompositionTarget(activeCompositionSelection, conversationContextLabel) : conversationContextLabel;
  $: proposalRequestMessage = suggestion ? history?.messages.find(item => item.proposalId === suggestion.id) ?? null : null;
  $: suggestionTargetLabel = proposalRequestMessage?.context?.compositionSelection
    ? describeCompositionTarget(proposalRequestMessage.context.compositionSelection, 'Selected composition')
    : suggestion ? `Song Plan revision ${suggestion.baseRevisionNumber}` : '';
  function cleanMusicalDetail(value: string) { return !/\b(ID|SHA-256|context SHA|projection)\b/i.test(value); }
  function describeCompositionTarget(target: CoproducerCompositionSelection | null | undefined, fallback: string) {
    if (!target) return fallback;
    const instance = plan?.currentRevision.document.sectionInstances.find(item => item.id === target.sectionInstanceId)
      ?? suggestion?.beforeDocument.sectionInstances.find(item => item.id === target.sectionInstanceId);
    const document = plan?.currentRevision.document ?? suggestion?.beforeDocument;
    const identity = document?.sectionDefinitions.find(item => item.id === instance?.sectionDefinitionId);
    const composition = document?.composition;
    const partName = target.partId && composition?.schemaVersion === 2
      ? composition.parts.find(item => item.id.toLowerCase() === target.partId!.toLowerCase())?.name
      : undefined;
    const sectionName = identity?.name ?? selectedOutlineIdentity?.name ?? 'Selected section';
    const parts = [sectionName];
    if (target.role) parts.push(target.role);
    else if (partName) parts.push(partName);
    if (target.targetKind === 'phrase') {
      const composition = document?.composition;
      const phraseName = composition?.schemaVersion === 1
        ? composition.motifs.find(item => target.phraseIds.includes(item.id))?.name
        : composition?.schemaVersion === 2
          ? composition.phrases.find(item => target.phraseIds.includes(item.id))?.name
          : undefined;
      parts.push(phraseName ?? 'Selected phrase', 'selected phrase');
    } else if (target.targetKind === 'part') parts.push('selected part');
    else parts.push('whole section');
    parts.push(`occurrence ${target.occurrence}`);
    return parts.join(' · ');
  }
  async function copyDetails() {
    try { await navigator.clipboard.writeText(JSON.stringify({ songId:song?.id, revisionId:plan?.currentRevision.id, proposalId:suggestion?.id, providerUsage:suggestion?.providerUsage, audioPlans:audioPlanSupportSnapshot(), planError, historyError, openError, takesError },null,2)); copyNotice='Diagnostic details copied.'; }
    catch { copyNotice='Copy was unavailable. You can select the details below.'; }
  }
</script>

<section class="human-song" aria-label="Song workspace">
  <header class="song-header">
    <div><h2>{song?.name ?? (opening ? 'Opening your song…' : conversationMode ? 'Start a Song' : 'Your songs')}</h2><p class="quiet">{unsavedChanges || arrangementDirty ? 'Unsaved edits' : action ? 'Working…' : plan && planState==='ready' ? `Saved · revision ${plan.currentRevision.revisionNumber}` : song ? 'Loading saved music…' : conversationMode ? 'Start with an idea, lyrics, or a sound in mind.' : 'Open a saved Song to continue.'}</p></div>
    <div class="header-actions"><button onclick={() => { switcherOpen=!switcherOpen; if(switcherOpen && indexState==='idle') onLoadSongs(); }} aria-expanded={switcherOpen}>Songs</button><button onclick={onNewSong}>New Song</button>{#if song && canUndo}<button onclick={onUndo}>Undo</button>{/if}</div>
  </header>
  {#if switcherOpen || !song && !opening && !conversationMode}
    <section class="song-switcher" aria-label="Your saved songs">
      <h3>Your songs</h3>
      {#if indexState==='loading'}<p role="status">Reading saved song names…</p>{:else if indexState==='error'}<p role="alert">Song names could not be read. Your saved music has not been replaced.</p><button onclick={onLoadSongs}>Retry song list</button><details><summary>Technical details</summary><p>{indexError}</p></details>{:else if songs.length}
        <label>Open Song<select aria-label="Open Song" value={song?.id ?? ''} onchange={event => { if(event.currentTarget.value) { onOpen(event.currentTarget.value); switcherOpen=false; } }}><option value="">Choose a song</option>{#each songs as entry (entry.id)}<option value={entry.id}>{entry.name}</option>{/each}</select></label>
        {#if !song}{#each songs.slice(0,8) as entry (entry.id)}<button class="song-choice" onclick={() => onOpen(entry.id)}>{entry.name}<span>Open song</span></button>{/each}{/if}
      {:else}<p>No saved Songs are available here yet.</p><button onclick={onLoadSongs}>Read saved songs</button><button onclick={onNewSong}>Start a Song</button>{/if}
    </section>
  {/if}
  <div class="song-home" class:arrangement-lens-hidden={arrangementActive}>
  {#if opening}<p role="status" class="loading">{delayed ? 'The saved Song is taking longer than expected to load. Its records are still being read.' : 'Loading the saved Song…'}</p>{/if}
  {#if openError}<p role="alert">Your Song could not be opened. Nothing was changed.</p><button onclick={onRetry}>Retry opening Song</button><details><summary>Technical details</summary><p>{openError}</p></details>{/if}

  {#if song || !opening && conversationMode}
    <section class="song-request" bind:this={requestElement} aria-label="Your song request">
      {#if sourceSelectionNotice}<p role={sourceSelectionStatus==='invalid'?'alert':'status'}>{sourceSelectionNotice}</p>{#if sourceSelectionStatus==='invalid'}<button onclick={()=>void openOriginalAudio()}>Review saved inputs</button><button onclick={onClearConversationSource} disabled={!!action}>Clear saved input choices</button>{/if}{/if}
      <NewConversationSurface {alternativeSelected} {alternativeEditLocked} {alternativeEditLabel} {onClearAlternativeEdit} audioRequestEnabled={true} {requestMode} onRequestModeChange={chooseRequestMode} {creationMode} bind:styleText bind:message bind:newSongName bind:lyricsText bind:referenceNotes conversationMode={!song && conversationMode} contextualReply={!!song} {conversationDraft} {history} {canPropose} {canAudition} {action} {notice} {conversationScope} conversationContextLabel={targetLabel} {conversationSourceLabel} onChooseSource={()=>void openOriginalAudio()} onClearSource={onClearConversationSource} onConversationScopeChange={onConversationScopeChange} onDiscuss={onDiscuss} {onAudition}/>
      {#if !song}<button class="start-recording" onclick={onStartWithRecording} disabled={!!action || opening}>Start with a recording</button>{/if}
    </section>
  {/if}

  {#if song}
    <InvalidProposalRevisions revisions={invalidProposalRevisions} canReviseIds={revisableInvalidProposalIds}
      busyId={revisingInvalidProposalId} busy={!!action || songAudioBusy || songAudioLoading || unsavedChanges || arrangementDirty || audioCreateWorking}
      uncertain={invalidProposalRevisionUncertain} error={invalidProposalRevisionError}
      currentRevisionId={plan?.currentRevision.id ?? ''}
      onRevise={onReviseInvalidProposal} onRefresh={onRefreshInvalidProposal}/>
    {#if recoverableOutlines.length || outlineRecoveryUncertain || outlineRecoveryNotice}
      <section class="outline-recovery" aria-label="Restore saved plan choices" aria-busy={action === 'recovering' || outlineRecoveryRefreshing}>
        <h3>Saved plan choices</h3>
        {#if recoverableOutlines.length}<p>The producer’s earlier response is retained. Restore its partial choices into this Song while timing and unresolved choices stay open. This uses the saved response and creates no audio.</p>{/if}
        {#if outlineRecoveryNotice}<p role="status">{outlineRecoveryNotice}</p>{/if}
        {#if outlineRecoveryUncertain && action !== 'recovering'}<p class="warning" role="status">A restore is still awaiting confirmation. Refresh saved progress before trying again; it will not retry automatically.</p>{/if}
        {#if outlineRecoveryError}<p role="alert">{outlineRecoveryError}</p>{/if}
        {#each recoverableOutlines as item (item.failureMessageId)}
          <article>
            <p>{item.summary}</p>
            {#if plan && item.baseRevisionId.toLowerCase() !== plan.currentRevision.id.toLowerCase()}<p class="quiet">These choices belong to an earlier Song revision. They cannot replace the current plan.</p>{/if}
            <button onclick={() => onRecoverOutline(item)} disabled={!recoverableOutlineIds.includes(item.failureMessageId)} aria-busy={recoveringOutlineId === item.failureMessageId}>
              {recoveringOutlineId === item.failureMessageId ? 'Restoring saved choices…' : outlineRecoveryUncertain ? 'Try restoring saved choices again' : 'Restore saved plan choices'}
            </button>
          </article>
        {/each}
        <button onclick={onRefreshOutlineRecovery} disabled={!!action || outlineRecoveryRefreshing || unsavedChanges || arrangementDirty || audioCreateWorking}>{outlineRecoveryRefreshing ? 'Checking saved progress…' : 'Refresh saved progress'}</button>
      </section>
    {/if}
        {#if planState==='loading'}<p role="status">Reading the current arrangement…{delayed ? ' This read is taking longer than expected.' : ''}</p>{:else if planState==='error'}<p role="alert">The arrangement could not be read. Keep is unavailable until it is checked.</p><button onclick={onReloadPlan}>Retry arrangement read</button>{:else if planState==='missing'}<p>This Song has no written arrangement yet.</p><button onclick={() => onTools('plan')}>Start its arrangement</button>{/if}
    {#if historyState==='loading'}<p role="status">Loading saved suggestions…{delayed ? ' This is taking longer than expected.' : ''}</p>{:else if historyState==='error'}<p role="alert">{outlineRecoveryUncertain ? 'Saved suggestions could not be read. The restore outcome is still unknown.' : 'Saved suggestions could not be read. Nothing was changed.'}</p><button onclick={onReloadHistory}>Retry suggestions</button>{/if}
    <MaterialCheckpoint {plan} actions={songAudioActions} songId={song?.id ?? ''} selected={songAudioAction} localEdits={unsavedChanges} {onSelectSection} />
    {#if plan?.currentRevision.document.audioPlan && (!!songAudioError || plan.currentRevision.document.audioPlan.planId.toLowerCase() !== songAudioAction?.id.toLowerCase())}
      <SavedAudioPlan saved={plan.currentRevision.document.audioPlan} materialBindings={plan.currentRevision.document.planAudio?.materialBindings ?? []} busy={opening || !!action || songAudioBusy || songAudioLoading} onOpen={onSelectSongAudio}/>
    {/if}
    {#if requestMode === 'plan' && modernPlan && plan}
      <PlanSectionAuditions musicalPlan={modernPlan} revisionId={plan.currentRevision.id} {selectedSectionId}
        summary={planAuditions} actions={songAudioActions} loading={songAudioLoading} readError={!!songAudioError}
        busy={opening || !!action || songAudioBusy || finalizingPlanAudio} canFinalize={canFinalizePlanAudio} finalizing={finalizingPlanAudio}
        onRevisit={onRevisitPlanSection} onReviewAudition={(occurrenceId, actionId) => void reviewPlanAudition(occurrenceId, actionId)}
        onFinalize={onFinalizePlanAudio} onRefresh={onRefreshSongAudio}/>
    {/if}
    {#if songAudioAction || songAudioActions.length || songAudioUncertain || songAudioError || songAudioLoading}
    <div bind:this={songAudioElement} tabindex="-1" class="saved-audio-focus" role="group" aria-label="Review selected recording">
      <SongAudioActions actions={songAudioActions} selected={songAudioAction} busy={songAudioBusy} loading={songAudioLoading} submitting={action === 'creating' && !songAudioBusy}
        uncertain={songAudioUncertain} error={songAudioError} currentRevisionId={plan?.currentRevision.id ?? ''}
        canKeep={canKeepSongAudio} canResume={canResumeSongAudio} canRecoverRequest={canRecoverSongAudio}
        {requestMode} {canKeepAudioPlan} {onContinueAudioPlan} {onKeepAudioPlan} {onUseAudioPlanSource} onOpenArrangement={()=>onTools('arrange')}
        onSelect={onSelectSongAudio} onRefresh={onRefreshSongAudio} onKeep={onKeepSongAudio} onResume={onResumeSongAudio} onRecoverRequest={onRecoverSongAudio} onReviewSourceTiming={referenceId=>void reviewSourceTiming(referenceId)}/>
    </div>
    {/if}
    {#if arrangement?.clips.length}
      {#if playbackSourcesLoading}<p role="status">Loading the saved recordings for your Song…</p>{/if}
      {#if playbackSourcesError}<p role="alert">{playbackSourcesError}</p><button onclick={()=>song&&void loadPlaybackSources(song.id,playbackKey)}>Refresh listening sources</button>{/if}
      <ArrangementAudition compact={true} arrangement={arrangement} assets={auditionAssets}/>
    {/if}
    <section class="song-parts listen" aria-label="Parts in this Song">
      <div class="listen-heading"><h3>In your Song</h3><button onclick={()=>onTools('arrange')} disabled={!canOpenArrange}>Open timeline</button></div>
      {#if arrangement?.tracks.length}<ul class="part-list">{#each arrangement.tracks as track (track.id)}
        {@const clips=arrangement.clips.filter(clip=>clip.trackId===track.id)}
        <li><div><strong>{track.name}</strong><p class="quiet">{track.kind==='estimated_stem' ? 'Estimated from a mixed recording' : track.role || 'Audio part'} · {clips.length} {clips.length===1?'clip':'clips'}{track.muted?' · muted':''}{track.solo?' · solo':''}</p></div>
          {#each clips as clip,index (clip.id)}<button onclick={()=>onContextSelection({kind:clip.source.audioRegionId?'audio_region':'audio_asset',id:clip.source.audioRegionId||clip.source.assetId,label:`${track.name}${clips.length>1?` · recording ${index+1}`:''}${clip.source.audioRegionId?' · saved range':' · source recording'}`,ownerSongId:song!.id})}>Use {clips.length>1?`recording ${index+1}`:'recording'} as context</button><button onclick={()=>onOpenSourcePassage(clip)} disabled={!!action||!!registeringTakeSourceId}>Edit {clips.length>1?`passage ${index+1}`:'a passage'}</button>
            {#if track.kind !== 'estimated_stem' && hasKeptTake(clip, takes)}<button onclick={()=>onOpenKeptMixEstimates(clip)} disabled={!canOpenArrange || !!action || !!registeringTakeSourceId} title="Open this exact saved recording to review or create estimated drums, bass, other and vocals. Separation starts only when you choose it.">Open editable estimates{clips.length>1?` · recording ${index+1}`:''}</button>{/if}
          {/each}
          {#if clips.some(clip=>clip.recordingProtection==='exact_master_pcm')}<span class="quiet">Protected mix contribution</span>{:else if clips.some(clip=>clip.locks.includes('source'))}<span class="quiet">Kept source recording</span>{/if}
        </li>
      {/each}</ul>{:else}<p class="quiet">Start with one part or create a complete song. Kept recordings appear here.</p>{/if}
      <div class="tool-actions"><button onclick={()=>void prepareRequest('Add a new part that fits the saved music in this Song. ')} disabled={!!action}>Add a part</button><button onclick={()=>void prepareRequest('Make variations of the selected music. ')} disabled={!!action}>Make variations</button><button onclick={()=>void openOriginalAudio()}>Add a recording</button></div>
    </section>
    {#if listenTake}
      <section class="listen" aria-label="Listen to saved audio">
        <div class="listen-heading"><h3>Listen</h3><span class="quiet">Saved audio</span></div>
        <div class="listen-controls">
          {#if takes.length>1}
            <label class="take-picker">Take<select aria-label="Saved Take" value={listenTake.id} onchange={event => { const take=takes.find(item=>item.id===event.currentTarget.value); if(take) onSelectTake(take); }}>{#each takes as take (take.id)}<option value={take.id}>{take.name}</option>{/each}</select></label>
          {:else}<strong class="take-name">{listenTake.name}</strong>{/if}
          <div class="recording-actions">
            <button aria-pressed={selectedTakeId===listenTake.id} onclick={()=>onSelectTake(listenTake!)}>{selectedTakeId===listenTake.id ? 'Selected' : 'Select Take'}</button>
            <button aria-label={`Play recording ${listenTake.name}`} onclick={()=>onPlayTake(listenTake!)}>Play</button>
            <button aria-label={`Download WAV for ${listenTake.name}`} onclick={()=>onDownloadTake(listenTake!)} disabled={downloadingTakeAssetIds.includes(listenTake.audio.id)}>{downloadingTakeAssetIds.includes(listenTake.audio.id) ? 'Checking WAV…' : 'Download WAV'}</button>
            <button aria-label={`Use ${listenTake.name} in the timeline`} onclick={()=>onPrepareTakeForArrange(listenTake!)} disabled={registeringTakeSourceId===listenTake.id}>{registeringTakeSourceId===listenTake.id ? 'Preparing audio…' : 'Use in timeline'}</button>
          </div>
        </div>
      </section>
    {/if}
    {#if takesState==='loading'}<p class="quiet" role="status">Loading recordings…</p>{:else if takesError}<p role="alert">Recordings could not be read. Refresh saved history to check again.</p>{/if}
    {#if registeringTakeSourceId}<p role="status">Preparing the saved recording for the timeline…</p>{/if}
    {#if takeSourceError}<p role="alert">This recording could not be prepared for the timeline. Its saved audio is still available.</p>{/if}
    {#if takeSourceNotice}<p role="status">Your saved recording is available in the timeline.</p>{/if}
    {#if takeExportError}<p role="alert">{takeExportError}</p>{/if}
    {#if takeExportNotice}<p role="status">{takeExportNotice}</p>{/if}

    <details class="planning-workflow" bind:open={planningOpen} bind:this={planningElement}>
      <summary>Plan &amp; detailed editing</summary>
      <slot name="song-workflow" {sourceReferenceFocusRequest} />
    </details>
    <details class="alternatives-workflow" bind:open={alternativesOpen} bind:this={alternativesElement}>
      <summary>Compare section alternatives</summary>
      {#if alternativesVisited}<slot name="preview-workflow" />{/if}
    </details>
    <details class="audio-workflow" bind:open={fullSongRecordingOpen} bind:this={audioWorkflowElement}>
      <summary>New recording from the saved Song · options</summary>
      <p class="quiet">Use the saved music and optional sound settings for another full-song interpretation.</p>
      <div class="audio-source-choices" role="group" aria-label="Choose the recording source">
        <button aria-pressed={audioCreationSource==='written'} onclick={()=>audioCreationSource='written'}>Interpret the saved Song</button>
        <button aria-pressed={audioCreationSource==='original'} onclick={()=>void openOriginalAudio()}>Use an original recording</button>
      </div>
      <div class:audio-workflow-hidden={audioCreationSource!=='written'}>
        <slot name="audio-workflow" onOriginalAudio={openOriginalAudio} />
      </div>
      {#if audioCreationSource==='original'}<p class="quiet">Choose the original recording and its range in Sources & recordings below.</p>{/if}
    </details>

        {#if pending.length>1}<label>Suggestion<select aria-label="Pending suggestion" value={suggestion?.id} onchange={event=>onSelectProposal(event.currentTarget.value)}>{#each pending as item}<option value={item.id}>{item.summary}</option>{/each}</select></label>{/if}
        {#if suggestion}
          <details class="suggestion-shell" open>
          <summary>Review suggestion{pending.length > 1 ? ` · ${pending.length} pending` : ''}</summary>
          <article class="suggestion" aria-label="Pending musical suggestion">
            <h3>Suggested change</h3><p>{suggestion.summary}</p>
            <p class="proposal-target"><strong>Requested for</strong> · {suggestionTargetLabel}</p>
            {#if !suggestionCurrent}<p class="warning" role="status">This suggestion uses an older arrangement. You can review it, but it cannot overwrite the current music.</p>{/if}
            {#if musicalCompositionOperation || proposedPassage}
              <details class="proposal-audition"><summary>Compare score audition</summary><p class="quiet">Plays the written notes, separate from rendered audio.</p>
            {#if compositionEdit && legacyComposition(suggestion.beforeDocument) && legacyComposition(suggestion.afterDocument)}
              <CompositionSketch composition={legacyComposition(suggestion.afterDocument)!} revisionId={suggestion.baseRevisionId} comparisonOriginal={legacyComposition(suggestion.beforeDocument)!} comparisonProposalId={suggestion.id} comparisonSectionInstanceId={compositionEdit.sectionInstanceId} comparisonTransitionId={compositionEdit.transitionId ?? null} comparisonFirstBar={compositionEdit.firstBar} comparisonBarCount={compositionEdit.barCount} {comparisonPreferences} onComparisonPreferencesChange={onPreferences} />
            {:else if connectedSongPitchEdit && legacyComposition(suggestion.beforeDocument) && legacyComposition(suggestion.afterDocument)}
              <CompositionSketch composition={legacyComposition(suggestion.afterDocument)!} revisionId={suggestion.baseRevisionId} comparisonOriginal={legacyComposition(suggestion.beforeDocument)!} comparisonProposalId={suggestion.id} comparisonSectionInstanceId={connectedSongPitchEdit.sectionInstanceId} comparisonAuditionEnabled={canAuditionProposal(suggestion)} {comparisonPreferences} onComparisonPreferencesChange={onPreferences} />
            {:else if rangedCompositionEdits.length && legacyComposition(suggestion.beforeDocument) && legacyComposition(suggestion.afterDocument)}
              {#each rangedCompositionEdits as rangedEdit}
                <CompositionSketch composition={legacyComposition(suggestion.afterDocument)!} revisionId={suggestion.baseRevisionId} comparisonOriginal={legacyComposition(suggestion.beforeDocument)!} comparisonProposalId={suggestion.id} comparisonSectionInstanceId={rangedEdit.sectionInstanceId} comparisonFirstBar={rangedEdit.firstBar} comparisonBarCount={rangedEdit.barCount} comparisonAuditionEnabled={canAuditionProposal(suggestion)} {comparisonPreferences} onComparisonPreferencesChange={onPreferences} />
              {/each}
            {:else if initialCompositionDraft && legacyComposition(suggestion.afterDocument)}
              <p class="warning" role="status">First composition draft · {initialCompositionDraft.barCount} bars · open for review · not applied or approved.</p>
              <CompositionSketch composition={legacyComposition(suggestion.afterDocument)!} revisionId={suggestion.baseRevisionId} comparisonProposalId={suggestion.id} selectedSectionInstanceId={legacyComposition(suggestion.afterDocument)!.sections[0]?.sectionInstanceId ?? null} />
            {:else if proposedPassage}
              <ConversationPassagePlayer passage={proposedPassage} originalPassage={originalPassage} source={originalPassage ? comparisonPreferences.source : 'suggestion'} status="proposed" wholeSongComposed={!!legacyComposition(suggestion.afterDocument)} onSourceChange={source=>onPreferences({...comparisonPreferences,source})}/>
            {/if}
              </details>
            {/if}
            <details class="musical-diff"><summary>See {connectedSongPitchEdit?.changes.length ?? compositionEdit?.changes.length ?? (rangedCompositionEdits.length ? rangedCompositionEditCount : rangedCompositionEdit && 'changedEventIds' in rangedCompositionEdit ? rangedCompositionEdit.changedEventIds.length : suggestion.operations.length)} changed {connectedSongPitchEdit || compositionEdit ? 'notes' : initialCompositionDraft ? 'composition details' : rangedCompositionEdit ? 'musical events' : 'items'}</summary>
              {#each suggestion.operations as operation}{@const diff=diffFor(suggestion,operation)}<div><h4>{diff.label}</h4><p>{diff.before} → {diff.after}</p>{#if diff.safe}<ul>{#each diff.details.filter(cleanMusicalDetail) as detail}<li>{detail}</li>{/each}</ul>{:else}<p role="alert">This operation cannot be safely applied.</p>{/if}</div>{/each}
            </details>
            <div class="decisions"><button onclick={()=>onKeep(suggestion!)} disabled={!keepAllowed} aria-busy={action==='applying'}>{action==='applying' ? 'Saving change…' : 'Keep this change'}</button><button onclick={()=>onDismiss(suggestion!)} disabled={!dismissAllowed}>Dismiss</button><p>Updates the written arrangement. Existing recordings stay unchanged.</p></div>
            {#if suggestion.warnings.length}<details><summary>Musical cautions</summary><ul>{#each suggestion.warnings as warning}<li>{warning}</li>{/each}</ul></details>{/if}
          </article>
          </details>
        {/if}

    <details class="section-details" bind:open={detailsOpen}>
      <summary>Sections & score</summary>
      <p class="quiet">Choose a section to edit. Score auditions play written notes; saved recordings are in Listen.</p>
    <div class="music-grid">
      <nav class="structure" aria-label="Song sections">
        <h3>Song structure</h3>
        {#if modernPlan}
          {#each modernPlan.occurrences as occurrence,index (occurrence.id)}
            <button class:selected={selectedSectionId===occurrence.id} aria-pressed={selectedSectionId===occurrence.id} onclick={()=>onSelectSection(occurrence.id)}><span><small>{String(index+1).padStart(2,'0')}</small> {occurrence.name}</span><span class="section-meta">{occurrence.durationBeats.n/occurrence.durationBeats.d} beats · {modernScore?.occurrences.some(item=>item.id===occurrence.id)?'saved score':plan?.currentRevision.document.compositionDraftMaterial?.entries.some(entry=>entry.coverage.authored.some(scope=>scope.occurrenceId===occurrence.id))?'saved partial material':'planned'}</span></button>
          {/each}
          {#if modernSection}<div class="selected-section-context"><p><strong>Parts</strong> · {modernPlan.parts.filter(part=>modernSection?.requiredPartIds.includes(part.id)).map(part=>part.name).join(', ')}</p><p><strong>Harmony</strong> · {modernSection.harmonicIntent}</p><p><strong>Transition</strong> · {modernSection.transitionIntent}</p></div>{/if}
        {:else}
        {#each instances as instance, index (instance.id)}
          {@const identity=document?.sectionDefinitions.find(item=>item.id===instance.sectionDefinitionId)}
          {@const section=document?.composition?.sections.find(item=>item.sectionInstanceId===instance.id)}
          {@const connected=connectedSongDraft?.sections.find(item=>item.sequenceId===instance.id)}
          {@const count=instances.filter(item=>item.sectionDefinitionId===instance.sectionDefinitionId).length}
          {@const outline=conversationDraft?.sequence.find(item=>item.id===instance.id)}
          {@const outlineIdentity=conversationDraft?.sectionIdentities.find(item=>item.id===instance.sectionDefinitionId)}
          {@const savedPassage=conversationDraft?.passages.some(item=>item.sequenceId===instance.id)}
          {@const pendingPassage=pending.some(item=>item.afterDocument.conversationDraft?.passages.some(passage=>passage.sequenceId===instance.id))}
          {@const suggested=pending.some(item=>item.operations.some(op=>op.type==='edit_upper_acoustic_pitches' && op.sectionInstanceId===instance.id))}
          <button class:selected={selectedSectionId===instance.id} aria-pressed={selectedSectionId===instance.id} onclick={() => onSelectSection(instance.id)}><span><small>{String(index+1).padStart(2,'0')}</small> {section?.name ?? identity?.name}</span><span class="section-meta">{#if section}{section.firstBar}–{section.firstBar+section.barCount-1} · composed{:else if connected}{connected.firstBar}–{connected.firstBar+connected.barCount-1} · draft{:else if outline}{#if outline.approximateBars}{outline.approximateBars.min}–{outline.approximateBars.max} bars{:else}length open{/if} · {pendingPassage ? 'passage proposed' : savedPassage ? 'passage saved' : 'outline'}{:else}Outline{/if}{#if suggested} · suggestion{/if}{#if count>1} · shared{/if}</span></button>
        {/each}
        {/if}
        {#if selectedOutline || selectedOutlineIdentity}
          <div class="selected-section-context">
            {#if selectedOutlineIdentity?.role}<p><strong>Role</strong> · {selectedOutlineIdentity.role}</p>{/if}
            {#if selectedOutline}<p><strong>Approximate length</strong> · {#if selectedOutline.approximateBars}{selectedOutline.approximateBars.min}–{selectedOutline.approximateBars.max} bars{:else}Still open{/if}</p>{/if}
            {#if connectedSection}<p><strong>Connected draft</strong> · bars {connectedSection.firstBar}–{connectedSection.firstBar+connectedSection.barCount-1} · not accepted</p>{/if}
            {#if selectedOutlineIdentity?.recurringIdeas.length}<p><strong>Recurring ideas</strong> · {selectedOutlineIdentity.recurringIdeas.join(' · ')}</p>{/if}
          </div>
        {/if}
      </nav>

      <div class="selected-music">
        {#if plan?.currentRevision.document.composition?.schemaVersion === 3}<ScoreRecordingReceipt songId={song?.id ?? ''} composition={plan.currentRevision.document.composition} actions={songAudioActions} />{/if}
        {#if connectedSongDraft}
          {#if document?.composition}
            <CompositionSketch recordingSongId={song?.id ?? ''} recordingActions={songAudioActions} composition={document.composition} revisionId={plan?.currentRevision.id ?? ''} selectedSectionInstanceId={selectedSectionId} selectedSectionOccurrence={sectionOccurrence} compositionSelection={activeCompositionSelection} onCompositionSelectionChange={onCompositionSelectionChange} onSelectSection={onSelectSection}/>
            {#if document.composition.schemaVersion === 2}<details class="composition-details"><summary>Connected-song source</summary><p>This earlier draft remains saved as the source of the current score.</p></details>{/if}
          {:else}<ConnectedSongDraftPlayer draft={connectedSongDraft} outline={conversationDraft} revisionId={plan?.currentRevision.id ?? ''} {selectedSectionId} onSelectSection={onSelectSection}/><p class="quiet">This suggested draft has no saved score to audition yet.</p>{/if}
          {#if document?.composition}
            <details><summary>Section tools</summary><p>Score auditions play the written notes. They are separate from rendered recordings.</p><button onclick={() => onTools('plan')}>Edit section</button><button onclick={() => onTools('preview')}>Section alternatives</button></details>
          {/if}
        {:else}
          <header class="selection-heading"><div><h3>{modernSection?.name ?? musicalSection?.name ?? definition?.name ?? 'Your arrangement'}</h3><p class="quiet">{#if musicalSection}Bars {musicalSection.firstBar}–{musicalSection.firstBar+musicalSection.barCount-1} · {/if}{document?.composition?.key ?? ''}{definition?.tempoBpm ? ` · ${definition.tempoBpm} BPM` : ''}</p></div><div class="header-actions"><button onclick={() => onTools('plan')}>Edit section</button><button onclick={() => onTools('preview')}>Section alternatives</button></div></header>
          {#if document?.composition}
            <CompositionSketch recordingSongId={song?.id ?? ''} recordingActions={songAudioActions} composition={document.composition} revisionId={plan?.currentRevision.id ?? ''} selectedSectionInstanceId={selectedSectionId} selectedSectionOccurrence={sectionOccurrence} compositionSelection={activeCompositionSelection} onCompositionSelectionChange={onCompositionSelectionChange} onSelectSection={onSelectSection}/>
          {:else}<p class="quiet">{document?.musicalPlan ? 'Use the score controls in the song workflow above.' : 'No written composition is available to audition for this Song yet.'}</p>{/if}
        {/if}
        {#if savedPassage}
          {#if connectedSongDraft}<details><summary>Earlier passage idea</summary><ConversationPassagePlayer passage={savedPassage} status="saved" wholeSongComposed={!!document?.composition}/></details>
          {:else}<ConversationPassagePlayer passage={savedPassage} status="saved" wholeSongComposed={!!document?.composition}/>{/if}
        {/if}
    <details><summary>Notes, chords & instruments</summary><p>{definition?.musicalNotes || 'No additional section notes recorded.'}</p>{#if document?.composition}<p>{document.composition.meter.numerator}/{document.composition.meter.denominator} · {document.composition.tempoMap.map(item=>`${item.bpm} BPM from bar ${item.bar}`).join(' · ')}</p>{#if document.composition.schemaVersion === 1}<ul>{#each document.composition.harmony.filter(item=>!musicalSection || item.firstBar>=musicalSection.firstBar && item.firstBar<musicalSection.firstBar+musicalSection.barCount) as chord}<li>Bar {chord.firstBar} · {chord.symbol}</li>{/each}</ul><ul>{#each document.composition.roles as role}<li>{role.name}: {role.behavior}</li>{/each}</ul>{:else}<ul>{#each document.composition.parts.filter(part=>!musicalSection || musicalSection.partIds?.includes(part.id)) as part (part.id)}<li>{part.name} · {part.role}</li>{/each}</ul><p>{document.composition.score.events.filter(event=>!musicalSection || event.sectionInstanceId===musicalSection.sectionInstanceId).length} retained source events in this section.</p>{/if}{/if}</details>
      </div>
    </div>
    </details>

    <details class="audio-sources" bind:open={audioOpen} bind:this={audioSourcesElement}>
      <summary>Sources & recordings</summary>
      {#if audioPanelVisited}<DurableAudioWorkbench bind:this={audioWorkbench} {appliedSourceSelections} {sourceSelectionStatus} {sourceSelectionNotice} {onApplySourceSelection} {onRemoveSourceSelection} selectionDisabled={!!action||songAudioBusy||alternativeEditLocked} onCloseSelection={()=>audioOpen=false} onEditRegion={()=>void describeSelectedPassage()} songId={song.id} onContextSelection={onContextSelection} {onSourceCatalogChanged} {onReconstructionSaved}/>{/if}
    </details>
    <details class="history">
      <summary>History &amp; saved versions</summary>
      <div class="tool-actions">
        <button onclick={onReloadHistory} disabled={historyState==='loading' || takesState==='loading'}>Refresh saved history</button>
        <button onclick={onUndo} disabled={!canUndo}>Undo last saved change</button>
        <button onclick={()=>onTools('preview')}>Section alternatives</button>
        <button onclick={()=>onTools('commit')}>Full-song recording options</button>
        <button onclick={() => onTools('arrange')} disabled={!canOpenArrange} title={canOpenArrange ? 'Arrange saved audio within this Song' : 'Load the saved Song before arranging'}>Open timeline</button>
        {#if canDownloadMidi}<button onclick={onDownloadMidi} disabled={midiExportState==='checking'} title="Editable notes and timing; does not contain instrument audio">{midiExportState==='checking' ? 'Preparing MIDI…' : 'Download MIDI'}</button>{/if}
      </div>
      {#if canDownloadMidi}<p class="quiet">MIDI contains written notes and timing, without instrument audio.</p>{/if}

      <details class="technical"><summary>Support details</summary><button onclick={()=>void copyDetails()}>Copy diagnostic details</button>
        <details><summary>Saved conversation records</summary>
          <p>Read the already-loaded requests and responses, including planning status and retained validation evidence. This does not send or repeat a request.</p>
          <button onclick={showConversationSupport} disabled={!canReadConversationSupport}>Show loaded records</button>
          <button onclick={downloadConversationSupport} disabled={!canReadConversationSupport}>Download loaded records</button>
          {#if conversationSupportNotice}<p role="status">{conversationSupportNotice}</p>{/if}
          {#if conversationSupportText}<pre style="max-height:24rem;overflow:auto" aria-label="Saved conversation support snapshot">{conversationSupportText}</pre>{/if}
        </details>{#if copyNotice}<p role="status">{copyNotice}</p>{/if}<p>Song {song.id} · Project {song.projectId} · revision {plan?.currentRevision.id ?? 'not read'}</p>{#if suggestion}<p>Proposal {suggestion.id} · base {suggestion.baseRevisionId}</p><pre>{JSON.stringify(suggestion.providerUsage ?? {},null,2)}</pre>{/if}{#if planError || historyError || takesError || takeSourceError}<p>{planError} {historyError} {takesError} {takeSourceError}</p>{/if}</details>
    </details>
      {#if song && plan?.currentRevision}<SongExports songId={song.id} revisionId={plan.currentRevision.id} revisionNumber={plan.currentRevision.revisionNumber} document={plan.currentRevision.document} disabled={opening || planState !== 'ready' || arrangementDirty || unsavedChanges || Boolean(action)} />{/if}
    {#if midiExportError}<p role="alert" class="quiet">{midiExportError}</p>{/if}
    {#if midiExportNotice}<p role="status" class="quiet">{midiExportNotice}</p>{/if}
  {/if}
  </div>
  <div class:arrangement-lens-hidden={!arrangementActive}>
    <section class="arrangement-view" aria-label="Song arrangement">
      <div class="arrangement-view-heading"><div><p class="eyebrow">Same Song · saved audio and editable arrangement</p><h3>Arrange</h3></div><button onclick={onReturnToSong}>Back to the Song</button></div>
      {#if arrangementPanelVisited && song && plan}
        <ArrangementPanel bind:dirty={arrangementDirty}
          songId={song.id}
          active={arrangementActive}
          plan={plan}
          takes={takes}
          {requestedTakeId}
          {requestedPreviewCandidateId}
          {requestedEstimateTarget}
          {sourceRefreshToken}
          takesState={takesState}
          takesError={takesError}
          disabled={arrangementDisabled}
          onSaveArrangement={onSaveArrangement}
        />
      {:else}
        <p role="status">Open a saved Song and load its current Plan before arranging.</p>
      {/if}
    </section>
  </div>
</section>

<style>
  .outline-recovery{padding:20px;background:var(--card-bg);border:1px solid var(--line);border-radius:14px;display:grid;gap:10px;min-width:0}.outline-recovery h3{margin:0;color:var(--text-strong);font-size:18px}.outline-recovery p{margin:0;line-height:1.5;font-size:13px;overflow-wrap:anywhere}.outline-recovery article{display:grid;gap:10px;border-top:1px solid var(--line);padding-top:10px}.outline-recovery button{justify-self:start;min-height:44px}
  .saved-audio-focus{min-width:0}.saved-audio-focus:focus-visible{outline:3px solid var(--cyan);outline-offset:3px;border-radius:14px}
  .human-song,.song-home{display:grid;gap:20px;min-width:0;color:var(--text)}.human-song{padding-bottom:24px}.song-header,.selection-heading{display:flex;justify-content:space-between;align-items:start;gap:18px;flex-wrap:wrap}.song-header h2{font-size:32px;line-height:1.1;margin:0;color:var(--text-strong);letter-spacing:-.035em}.eyebrow{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--cyan);margin:0 0 6px}.quiet{font-size:12px;color:var(--text-subtle);margin:8px 0}.header-actions,.tool-actions{display:flex;gap:8px;flex-wrap:wrap}.tool-actions{margin:12px 0}button{background:var(--button-bg);border:1px solid var(--line);color:var(--text-strong);border-radius:9px;padding:9px 12px;font:inherit;font-size:12px}button:disabled{opacity:.5;cursor:not-allowed}button:focus-visible,summary:focus-visible,select:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}.song-request,.listen{padding:20px;background:var(--card-bg);border:1px solid var(--line);border-radius:14px;min-width:0}.listen-heading,.listen-controls{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}.listen-heading h3{margin:0;color:var(--text-strong);font-size:19px}.listen-controls{margin-top:12px}.take-picker{display:grid;gap:6px;flex:1 1 240px;font-size:12px}.take-name{overflow-wrap:anywhere}.music-grid{display:grid;grid-template-columns:minmax(180px,230px) minmax(0,1fr);gap:20px;align-items:start;margin-top:12px}.structure{display:grid;gap:6px;min-width:0;height:auto;margin:0;align-content:start}.structure h3{margin:0 0 8px;font-size:15px}.structure button{display:flex;justify-content:space-between;gap:10px;text-align:left;align-items:center}.structure button.selected{background:var(--active-bg);border-color:var(--active-border)}.structure small{color:var(--muted);font-size:10px}.section-meta{font-size:10px;color:var(--text-subtle);text-align:right}.selected-section-context{border-top:1px solid var(--line);margin-top:5px;padding-top:9px}.selected-section-context p{font-size:12px;line-height:1.45;color:var(--text);margin:4px 0}.selected-section-context strong{color:var(--text-strong)}.selected-music{padding:20px;background:var(--card-bg);border:1px solid var(--line);border-radius:14px;min-width:0;display:grid;gap:14px}.selection-heading h3,.suggestion h3{font-size:19px;margin:0;color:var(--text-strong)}.suggestion{padding-top:12px;display:grid;gap:12px}.suggestion>p{margin:0;font-size:13px;line-height:1.5}.suggestion .proposal-target{color:var(--text-subtle);font-size:12px}.suggestion .proposal-target strong{color:var(--text-strong)}.decisions{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.decisions p{flex:1 1 220px;color:var(--text-subtle);font-size:11px;margin:0}.decisions button{font-size:12px}details{border-top:1px solid var(--line);padding-top:8px;font-size:12px;min-width:0}summary{cursor:pointer;color:var(--text-strong);font-weight:600;min-height:44px;align-content:center}details p,details li{overflow-wrap:anywhere;line-height:1.5}details ul{padding-left:20px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px}.song-switcher{background:var(--card-bg);border:1px solid var(--line);border-radius:12px;padding:18px;display:grid;gap:10px}.song-switcher h3{margin:0}.song-switcher label{display:grid;gap:8px}.song-choice{display:flex;justify-content:space-between;text-align:left;gap:10px}.song-choice span{color:var(--text-subtle);font-size:11px}select{max-width:100%;min-width:0;background:var(--control-bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:10px;font:inherit}.audio-sources{min-width:0}.warning{border-left:2px solid var(--cyan);padding:10px;background:var(--active-bg)}.loading{font-size:13px}.recording-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.recording-actions button{min-height:44px}.arrangement-lens-hidden{display:none}.arrangement-view{display:grid;gap:16px;min-width:0}.arrangement-view-heading{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}.arrangement-view-heading h3{font-size:19px;margin:0;color:var(--text-strong)}.arrangement-view-heading .eyebrow{margin:0 0 4px}
  .part-list{list-style:none;padding:0;margin:12px 0;display:grid;gap:10px}.part-list li{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid var(--line)}.part-list p{margin:5px 0}.planning-workflow,.alternatives-workflow{min-width:0}.audio-workflow[open]{display:grid;gap:12px}.audio-source-choices{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0}.audio-source-choices button{min-height:44px;text-align:left}.audio-source-choices button[aria-pressed="true"]{background:var(--active-bg);border-color:var(--active-border)}.audio-workflow-hidden{display:none}
  @media(max-width:820px){.music-grid{grid-template-columns:1fr}.structure{grid-template-columns:repeat(2,minmax(0,1fr))}.structure h3,.structure>p{grid-column:1/-1}.structure button{flex-direction:column;align-items:start}.selected-music{padding:16px}.song-header h2{font-size:28px}}
  @media(max-width:480px){button{min-height:44px}.header-actions{width:100%}.song-header h2{font-size:25px}.structure{gap:5px}.structure button{padding:9px}.decisions p{flex-basis:100%}select{font-size:16px}.selected-music,.song-request,.listen{padding:12px}.music-grid{gap:14px}}
</style>
