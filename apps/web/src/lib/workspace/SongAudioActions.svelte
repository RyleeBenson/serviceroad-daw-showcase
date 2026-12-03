<script lang="ts">
  import { onMount } from 'svelte';
  import type { SongAudioPlanSelection, SongConversationAction, SongScoreCoverage } from '$lib/control-api';
  import { continuationOutstanding } from './audio-plan-continuation-observation';
  import AudioPlanSteps from './AudioPlanSteps.svelte';
  import { savedSongAudio, defaultSavedSongAudio, audioOutputSummary, savedAudioRegion, compositionMotifBlockerSummary, compositionMotifRecoverySummary, performanceAdmissionRecoverySummary } from './audio-plan-presentation';
  import AudioPlanTimingChoice from './AudioPlanTimingChoice.svelte';
  import AudioPlanBassRecovery from './AudioPlanBassRecovery.svelte';
  import AudioPlanSoundRecovery from './AudioPlanSoundRecovery.svelte';
  import { getAudioTransport, capturePlaybackMessage } from './audio-transport.js';
  import SupportDetails from './SupportDetails.svelte';

  export let actions: SongConversationAction[] = [];
  export let selected: SongConversationAction | null = null;
  export let busy = false;
  export let loading = false;
  export let uncertain = false;
  export let submitting = false;
  export let error = '';
  export let currentRevisionId = '';
  export let canKeep = false;
  export let canResume = false;
  export let canRecoverRequest = false;
  export let canKeepAudioPlan = false;
  export let requestMode: 'create' | 'plan' = 'create';
  export let onContinueAudioPlan: (selection: SongAudioPlanSelection) => void = () => {};
  export let onKeepAudioPlan: (stepId: string) => void = () => {};
  export let onUseAudioPlanSource: (stepId: string) => void = () => {};
  export let onOpenArrangement: () => void = () => {};
  export let onSelect: (id: string) => void = () => {};
  export let onRefresh: () => void = () => {};
  export let onKeep: () => void = () => {};
  export let onResume: () => void = () => {};
  export let onRecoverRequest: () => void = () => {};
  export let onReviewSourceTiming: (referenceId: string | null) => void = () => {};
  let timingWorking = false, bassRecoveryWorking = false, bassRecoveryPending = false;
  let soundRecoveryWorking = false, soundRecoveryPending = false;
  $: continuationWaiting = continuationOutstanding(selected);
  $: decisionWorking = timingWorking || bassRecoveryWorking || soundRecoveryWorking || soundRecoveryPending;
  $: motifMetadataRecoveryText = compositionMotifRecoverySummary(selected);
  $: performanceAdmissionRecoveryText = performanceAdmissionRecoverySummary(selected);
  $: sourceSoundRecoverable = selected?.kind === 'audio_plan' && selected.status === 'blocked' && selected.canContinue === true
    && selected.sourceSoundCandidateRecovery?.providerDispatchAllowed === false
    && selected.sourceSoundCandidateRecovery.candidateId === selected.sourceSoundRecovery?.candidate?.id;
  $: sourcePreviewRecoverable = selected?.kind === 'audio_plan' && selected.canContinue === true
    && selected.sourceReviewPreviewRecovery?.providerDispatchAllowed === false
    && (selected.sourceReviewPreviewRecovery.previewId === selected.sourceSoundReview?.preview?.id
      || selected.sourceSoundReview?.previews?.some(item=>item.id===selected.sourceReviewPreviewRecovery?.previewId))
    && /^[a-f0-9]{64}$/.test(selected.sourceReviewPreviewRecovery.recordSha256)
    && /^[a-f0-9]{64}$/.test(selected.sourceReviewPreviewRecovery.receiptSha256);
  $: sourceSoundDecisionPending = selected?.kind === 'audio_plan'
    && ((selected.sourceSoundReview ? !sourcePreviewRecoverable : !!selected.sourceSoundRecovery && !sourceSoundRecoverable) || soundRecoveryPending);
  $: bassRecoveryDecisionPending = selected?.kind === 'audio_plan' && (!!selected.bassAuthoringRejection || bassRecoveryPending);
  $: sourceTimingDecisionPending = selected?.kind === 'audio_plan' && selected.sourceTimingAvailable === true && !selected.sourceTimingChoice?.accepted;
  let player: HTMLAudioElement | undefined;
  let playbackError = '';
  let playbackKey = '';
  let playingReplacementExcerpt = false;
  let playingSavedRegion = false;
  let selectedOutputId = '';
  let selectedOutputAsset = '';
  let outputOwner = '';
  $: if (outputOwner !== (selected?.id ?? '')) { outputOwner = selected?.id ?? ''; selectedOutputId = ''; selectedOutputAsset = ''; }
  $: savedOutputs = savedSongAudio(selected);
  $: output = savedOutputs.find(item=>item.operationId===selectedOutputId)
    ?? (selectedOutputAsset ? savedOutputs.find(item=>`${item.assetId.toLowerCase()}:${item.sha256}`===selectedOutputAsset) : undefined)
    ?? defaultSavedSongAudio(selected,savedOutputs);
  $: outputUrl = output ? `/control/v1/assets/${encodeURIComponent(output.assetId)}/content` : '';
  $: selectedRegion = selected?.kind === 'audio_plan' ? savedAudioRegion(output) : null;
  $: outputPlaybackKey = `${selected?.id ?? ''}:${output?.operationId ?? ''}:${output?.sha256 ?? ''}:${outputUrl}:${output?.performanceScope?.scopeSha256 ?? ''}:${selectedRegion?.startSeconds ?? ''}:${selectedRegion?.endSeconds ?? ''}`;
  $: if (playbackKey !== outputPlaybackKey) { playbackKey = outputPlaybackKey; player?.pause(); playbackError = ''; playingReplacementExcerpt = false; playingSavedRegion = false; }
  $: stale = !!selected && (selected.keepBaseRevisionId ?? selected.baseRevisionId).toLowerCase() !== currentRevisionId.toLowerCase();
  $: admissionInProgress = submitting && !error && selected?.status !== 'outcome_unknown'
    && !actions.some(action => action.status === 'outcome_unknown');
  $: scoreGuidance = scoreCoverageEntries(selected);
  function partNames(parts: SongScoreCoverage['nativeParts']): string {
    const names = parts.map(part => part.name.trim() || part.role.trim() || 'Unnamed part');
    if (names.length < 2) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  function scoreCoverageEntries(action: SongConversationAction | null): Array<{id: string; label: string | null; coverage: SongScoreCoverage}> {
    if (!action) return [];
    if (action.kind === 'audio_plan') return (action.steps ?? []).flatMap(step => step.scoreCoverage && ['native-score-control-coverage-v1', 'full-score-experiment-coverage-v1'].includes(step.scoreCoverage.version)
      ? [{id: step.id, label: step.label, coverage: step.scoreCoverage}] : []);
    // A staged request can contain distinct recordings. Never combine their
    // guidance or repeat a single child's promoted top-level summary.
    if (['production_stages', 'delegated_composition'].includes(action.kind) && (action.children?.length ?? 0) > 1) {
      return (action.children ?? []).flatMap(child => child.scoreCoverage && ['native-score-control-coverage-v1', 'full-score-experiment-coverage-v1'].includes(child.scoreCoverage.version)
        ? [{id: child.operationId, label: child.label, coverage: child.scoreCoverage}] : []);
    }
    const coverage = action.scoreCoverage ?? action.children?.[0]?.scoreCoverage;
    return coverage && ['native-score-control-coverage-v1', 'full-score-experiment-coverage-v1'].includes(coverage.version) ? [{id: action.id, label: null, coverage}] : [];
  }
  function scoreGuidanceText(coverage: SongScoreCoverage): string {
    const names = partNames(coverage.nativeParts);
    if (coverage.version === 'full-score-experiment-coverage-v1') return `This experimental recording request includes the full written arrangement${names ? `: ${names}` : ''}.`;
    const inputs = [names ? `the written ${coverage.nativeParts.length === 1 ? 'melody' : 'melodies'} for ${names}` : '', coverage.harmonySymbolCount > 0 ? 'chord symbols' : ''].filter(Boolean);
    return inputs.length ? `This recording request uses ${inputs.join(' and ')} to guide one generated mix.` : 'No written melody or chord-symbol guidance is recorded for this request.';
  }
  function otherPartNames(coverage: SongScoreCoverage, delivery: SongScoreCoverage['otherParts'][number]['delivery']): string {
    return partNames(coverage.otherParts.filter(part => part.delivery === delivery));
  }
  function timingBlockerSummary(action: SongConversationAction): string | null {
    if (action.status !== 'blocked') return null;
    switch (action.error?.code) {
      case 'contextual_part_tempo_changed': return 'The recording’s interpreted timing differs from your requested tempo. Review it before creating this part.';
      case 'contextual_part_timing_map_stale': return 'The Song or source placement changed. Review its timing again before creating this part.';
      case 'contextual_part_timing_mapping_required': return 'Your timing choice is saved. This generator cannot use it directly yet; no part was generated.';
      default: return null;
    }
  }
  const boundedDetail = (value: unknown, limit=160) => typeof value==='string' ? value.slice(0,limit) : 'not reported';
  function transcriptionStatusText(action:SongConversationAction):string|null {
    const source=action.transcriptionObservation;
    if(!source||!['starting_transcription','transcribing','recovering_transcription','reconciling_transcription_terminal','awaiting_transcription_terminal','attaching_transcription'].includes(source.preparationStage))return null;
    if(action.status==='blocked'&&action.canContinue===true)return action.blocker||'The saved source-analysis attempt can be reconnected. Continue to check that same attempt or use its retained result.';
    if(source.status==='failed'||source.status==='cancelled')return action.blocker||(source.status==='cancelled'?'The source-analysis attempt stopped. Its saved evidence and original recording remain available.':'The source-analysis attempt failed. Its saved evidence and original recording remain available.');
    if(source.preparationStage==='attaching_transcription')return 'Attaching the saved source interpretation to this Song before creating the requested part.';
    if(source.preparationStage==='awaiting_transcription_terminal'||source.preparationStage==='reconciling_transcription_terminal')return 'The source-analysis result is being checked against its existing job before the Song can use it.';
    if(source.preparationStage==='recovering_transcription'||source.status==='response_available')return 'Recovering the retained source-analysis response. No new transcription is being requested.';
    if(source.status==='queued')return source.execution?.dispatchAcknowledged===true?'Source-analysis start was acknowledged. Waiting for the existing job to report progress.':'The source-analysis job is queued. Its result is not available yet.';
    if(source.status==='running')return 'The source-analysis job reports that it is running. Waiting for its saved result before creating the part.';
    if(source.status==='outcome_unknown')return source.observationPending||source.execution?.observationPending?'The source-analysis execution is not yet confirmed. Checking the same acknowledged job; no new attempt is being started.':'The source-analysis outcome is not confirmed. Refresh checks the same saved attempt.';
    if(source.status==='completed')return 'The source-analysis response is saved. Preparing its retained notation for this part.';
    return 'Checking the saved source-analysis attempt before creating the requested part.';
  }
  function statusText(action: SongConversationAction): string {
    if (action.kind === 'audio_plan') {
      if (action.continuationReadback?.status === 'unconfirmed' || action.audioPlanContinuation?.status === 'unconfirmed') return 'The resumed request has not reported an outcome. Refresh progress checks the existing request; it has not been repeated.';
      if (action.continuationReadback) return 'Checking whether your resumed request was saved. No request is being repeated.';
      if (action.audioPlanContinuation?.status === 'pending') return 'Your resumed request is saved. Checking the same request until its outcome is confirmed.';
      if (action.sourceSoundReview) {
        const preview = action.sourceSoundReview.preview;
        if (preview?.status === 'prepared') return 'Part preview queued.';
        if (preview?.status === 'running') return 'Making your part preview…';
        if (preview?.status === 'ready') return 'Your part preview is ready to hear.';
        if (preview?.status === 'outcome_unknown') return 'The part preview is not yet confirmed. Refresh checks the same saved work.';
        if (preview?.status === 'blocked') return 'The part preview needs attention.';
        return 'Choose a sound for the written part.';
      }
      if (action.sourceSoundCandidateRecovery && action.canContinue === true) return 'The saved sound has an outcome ready to recover. Continue checks that same candidate without generating another.';
      const candidate = action.sourceSoundRecovery?.candidate;
      if (candidate?.evaluationKind === 'pitched_gate_recheck') {
        if (candidate.status === 'prepared') return candidate.blocker
          ? 'The check of your saved sound cannot start yet. The recording and earlier assessment remain saved.'
          : 'Your saved sound is waiting to be checked. No new recording is being made.';
        if (candidate.status === 'running') return 'Checking this saved sound. No new recording is being made.';
        if (candidate.status === 'outcome_unknown') return 'The saved-sound check is not yet confirmed. Refresh checks the same saved work.';
        if (candidate.status === 'ready') return 'The saved-sound check is ready. Listen before choosing it for the planned parts.';
        if (candidate.status === 'unsupported') return 'This saved sound could not be prepared for the part. You can still listen to it.';
        return 'The saved-sound check could not finish. Your recording, earlier assessment and Plan remain saved.';
      }
      if (action.sourceSoundRecovery?.candidate?.status === 'prepared') return action.sourceSoundRecovery.candidate.blocker
        ? 'Your sound request is saved but cannot start yet. The same request is retained.'
        : 'Your sound request is saved and waiting to start.';
      if (action.sourceSoundRecovery) return action.sourceSoundRecovery.candidate?.status === 'running'
        ? 'Making and checking another sound for your saved Plan.' : 'The sound analysis needs review. Your Plan and original recording remain saved.';
      if (action.bassAuthoringRejection?.status === 'declined') return 'The producer declined this bass-writing request. Its completed response and earlier recordings remain saved.';
      if (action.bassAuthoringRejection?.status === 'rejected') return 'The bass-writing response is saved but was rejected because it did not meet this step’s request. Review it before authorizing a new bass proposal.';
      const sourceStatus=transcriptionStatusText(action);if(sourceStatus)return sourceStatus;
      if (action.sourceTimingAvailable && !action.sourceTimingChoice?.accepted) return 'The source interpretation is saved. Review the timing choice below before creating the next parts.';
      if (action.status === 'outcome_unknown') return 'The latest step is not confirmed. Refresh checks the same saved work before anything else starts.';
      if (action.stage === 'awaiting_choice') return 'An audition is saved. Listen, then choose the draft to develop next.';
      if (action.stage === 'completed') return 'The planned work is saved. Listen to the recordings and arrangement; musical acceptance is your choice.';
      if (action.status === 'blocked' || action.stage === 'blocked') return compositionMotifBlockerSummary(action.blocker, action.error?.code) || action.blocker || 'This step needs attention. Earlier drafts remain saved and available to hear.';
      if (action.status === 'failed') return 'This step could not finish. Earlier drafts remain saved.';
      if (action.status === 'cancelled') return 'This request stopped. Its saved drafts remain in the Song.';
      const sourceDevelopment = action.steps?.find(step => step.id === action.activeStepId && step.operationKind === 'source_developed_recording')?.sourceDevelopment;
      if (sourceDevelopment?.stage === 'source_development_listening') return 'Listening to the complete recordings and retaining their source roles.';
      if (sourceDevelopment?.stage === 'source_development_preparing') return 'Preparing the whole source and evidence-based progression controls. No notes are substituted for the recording.';
      if (sourceDevelopment?.stage === 'source_development_generating') return 'Creating a separate experimental recording from your source audio. The result still needs listening.';
      const reinterpretationStep = action.steps?.find(step => step.id === action.activeStepId && step.operationKind === 'reinterpret_recording');
      if (reinterpretationStep?.reinterpretationDevelopment?.stage === 'preparing_source') return 'Interpreting your selected recording for a new musical direction.';
      if (reinterpretationStep?.reinterpretationDevelopment?.stage === 'writing_reinterpretation') return 'Writing an editable alternative from the source interpretation and your request.';
      if (reinterpretationStep?.reinterpretationDevelopment?.stage === 'saving_reinterpretation') return 'Saving the written alternative alongside your current music.';
      if (reinterpretationStep?.reinterpretationDevelopment?.stage === 'generating_reinterpretation') return 'Generating a new recording from the saved alternative and style.';
      if (action.stage === 'saving_step') return 'Saving the completed step and its exact recording for the next part.';
      if (action.stage === 'generating_step') return 'Creating the next planned sound or part. Saved auditions remain available below.';
      return 'Developing the audio steps for your request.';
    }
    if (action.kind === 'delegated_composition') {
      if (action.executionIntent === 'score_only' && action.status === 'succeeded') return 'Your editable score is saved in this Song. No recording was requested or generated.';
      if (action.executionIntent === 'score_only' && action.stage === 'material_saved') return 'The written music is retained. Saving its editable Song checkpoint.';
      if (action.status === 'kept') return action.presentInCurrentRevision === false
        ? 'This kept recording remains in Song history. The current arrangement has moved on.'
        : 'Your recording is kept in this Song. Its written draft remains editable.';
      if (action.status === 'succeeded') return 'A recording candidate is saved. Listen before keeping it; the written draft is already saved separately.';
      if (action.status === 'blocked') return action.blocker || 'This request needs attention. Saved musical material remains available below.';
      if (action.status === 'outcome_unknown') return 'The latest step is not confirmed. Saved material remains available; refresh checks the same request without starting it again.';
      if (action.status === 'failed') return 'This step could not finish. Saved musical material and earlier recordings remain available.';
      if (action.status === 'cancelled') return 'This request stopped. Its saved musical material remains in Song history.';
      switch (action.stage) {
        case 'admitted': case 'planning': return 'Developing the musical plan for your request.';
        case 'plan_retained': case 'palette': return 'The working plan is retained. Developing the musical ideas and parts.';
        case 'units': return `Writing the requested music: ${action.completedOccurrences ?? 0} of ${action.totalOccurrences ?? 0} sections retained so far.`;
        case 'material_saved': return 'The written draft is saved in this Song. Audio is a separate next step; the recording is not complete yet.';
        case 'audio_prepared': case 'audio_pending': return 'The written draft is saved. Preparing or generating its recording.';
        case 'candidate_saved': return 'The recording candidate is saved. Checking its exact saved result.';
        default: return 'Your composition request is saved. Check its progress here.';
      }
    }
    if (action.kind==='production_stages') {
      if (action.status==='succeeded') return 'Your musical changes and recordings are saved together as a candidate. Listen, then keep the complete result.';
      if (action.status==='kept') return action.presentInCurrentRevision===false ? 'This saved version is in history. The current Song has moved on.' : 'Your musical changes and recordings are kept in this Song.';
      if (['prepared','queued','running'].includes(action.status)) return `${action.completedChildren ?? 0} of ${action.requiredChildren ?? 0} recordings saved. Your musical draft is retained while the remaining work continues.`;
      if (action.status==='failed') return 'A required part could not finish. The musical draft and completed recordings remain saved; the complete request has not been kept.';
    }
    switch (action.status) {
      case 'prepared': return action.kind==='generate_contextual_part' && action.stage==='separation' ? 'The musical idea is saved. Preparing the requested part next.' : 'Your request is saved and ready to continue.';
      case 'queued': return 'Your recording request is queued.';
      case 'running': return action.stage==='separation' ? 'Separating the requested part from generated audio…' : 'Creating your recording…';
      case 'succeeded': return action.kind==='replace_recorded_passage' ? 'A new performance is saved. Listen, then choose Replace to change only the selected passage.' : action.output?.sourceKind==='estimated_stem' ? 'An estimated part is saved. Listen for separation artifacts and timing, then choose whether to keep it.' : 'Recording saved. Listen, then choose whether to keep this take.';
      case 'kept': return action.kind==='edit_arrangement' ? action.presentInCurrentRevision===false ? 'This saved change is in history. The current Song has moved on.' : 'Saved change. Listen to your Song to hear the updated mix.' : action.presentInCurrentRevision === false
        ? 'This recording is in history. It is no longer placed in the current Song.' : 'This recording is kept in the current Song.';
      case 'blocked': return timingBlockerSummary(action) || action.blocker || 'This musical request cannot be made with the available audio tools yet.';
      case 'failed': return 'This recording could not finish. Your earlier music is still saved.';
      case 'outcome_unknown': return 'The recording outcome is still uncertain. Check the saved request before making another.';
      case 'cancelled': return 'This request was stopped. Earlier saved music is still available.';
    }
  }
  async function auditionReplacementExcerpt() {
    const range = selected?.replacement?.candidateExcerpt;
    if (!player || !range || !output) return;
    if (getAudioTransport().current?.kind === 'capture') { playbackError = capturePlaybackMessage; return; }
    try { player.pause(); playingSavedRegion = false; player.currentTime = range.startSample / output.sampleRateHz; playingReplacementExcerpt = true; await player.play(); } catch { playingReplacementExcerpt = false; playbackError = 'The selected excerpt could not be played. Try the saved recording controls.'; }
  }
  async function auditionSavedRegion() {
    if (!player || !selectedRegion) return;
    if (getAudioTransport().current?.kind === 'capture') { playbackError = capturePlaybackMessage; return; }
    const auditionPlayer = player, key = playbackKey;
    try {
      auditionPlayer.pause(); playingReplacementExcerpt = false; auditionPlayer.currentTime = selectedRegion.startSeconds; playingSavedRegion = true; await auditionPlayer.play();
    } catch { if (playbackKey === key) { playingSavedRegion = false; playbackError = 'The saved passage could not be played. Try the full recording controls.'; } }
  }
  function limitReplacementExcerpt() {
    if (playingSavedRegion && player && selectedRegion && player.currentTime >= selectedRegion.endSeconds) { player.pause(); playingSavedRegion = false; }
    const range = selected?.replacement?.candidateExcerpt;
    if (playingReplacementExcerpt && player && range && output && player.currentTime >= range.endSample / output.sampleRateHz) { player.pause(); playingReplacementExcerpt = false; }
  }
  function startPlayback() {
    if (getAudioTransport().current?.kind === 'capture') { player?.pause(); playbackError=capturePlaybackMessage; }
    else playbackError='';
  }
  onMount(() => {
    // Native controls join the existing lease owner, including capture exclusion.
    getAudioTransport();
    return () => { player?.pause(); };
  });
</script>

{#if selected || actions.length || uncertain || error || loading}
  <section class="audio-actions" aria-label="Requested music and saved takes">
    <header><h3>Your music</h3><button onclick={onRefresh} disabled={busy || decisionWorking || loading}>{loading ? 'Reading saved music…' : 'Refresh progress'}</button></header>
    {#if actions.length > 1}<label>Saved requests<select value={selected?.id ?? ''} onchange={event=>onSelect(event.currentTarget.value)} disabled={busy || decisionWorking}>
      {#each actions as item (item.id)}<option value={item.id}>{item.label} · {item.bassAuthoringRejection?.status==='declined' ? 'bass writing declined' : item.bassAuthoringRejection?.status==='rejected' ? 'bass response needs attention' : item.status==='kept' ? item.presentInCurrentRevision===false ? 'in history' : 'kept' : item.status==='succeeded' ? item.executionIntent==='score_only' ? 'score saved' : 'ready to hear' : item.status.replaceAll('_',' ')}</option>{/each}
    </select></label>{/if}
    {#if selected}
      <h4>{selected.kind==='edit_arrangement'?'Saved change':selected.label}</h4>{#if selected.kind==='edit_arrangement'}<p>{selected.label}</p>{/if}<p role="status">{performanceAdmissionRecoveryText ?? motifMetadataRecoveryText ?? statusText(selected)}</p>
      {#if selected.kind === 'audio_plan' && (compositionMotifBlockerSummary(selected.blocker, selected.error?.code) || compositionMotifBlockerSummary(selected.error?.message, selected.error?.code))}
        <SupportDetails label="Support details · recurring-idea check">
          {#if selected.error?.code}<p>Failure code: {selected.error.code}.</p>{/if}
          {#if selected.blocker}<p>{selected.blocker}</p>{/if}
          {#if selected.error?.message && selected.error.message !== selected.blocker}<p>{selected.error.message}</p>{/if}
        </SupportDetails>
      {/if}
      {#if selected.kind === 'delegated_composition' && selected.authoringRepairSummary}<p class="quiet">{selected.authoringRepairSummary}</p>{/if}
      {#if selected.kind === 'audio_plan'}
        <AudioPlanSteps action={selected} compact={requestMode === 'create'} busy={busy || decisionWorking} canContinue={canResume && !sourceTimingDecisionPending && !bassRecoveryDecisionPending && !sourceSoundDecisionPending} canKeep={canKeepAudioPlan && !output?.auditionOnly}
          selectedStepId={output?.operationId ?? ''} onReview={stepId=>{player?.pause();selectedOutputId=stepId;const saved=savedOutputs.find(item=>item.operationId===stepId);selectedOutputAsset=saved?`${saved.assetId.toLowerCase()}:${saved.sha256}`:'';}}
          onContinue={onContinueAudioPlan} onKeep={onKeepAudioPlan} onUseSource={onUseAudioPlanSource} onArrange={onOpenArrangement}/>
      {/if}
      {#if selected.kind === 'audio_plan'}
        {#key selected.id}
          <AudioPlanSoundRecovery action={selected} {currentRevisionId} busy={busy || continuationWaiting || timingWorking || bassRecoveryWorking || bassRecoveryPending} {loading} onRefresh={onRefresh} onWorkingChange={value=>soundRecoveryWorking=value} onPendingChange={value=>soundRecoveryPending=value}/>
          <AudioPlanTimingChoice action={selected} {currentRevisionId} busy={busy || continuationWaiting || bassRecoveryWorking || bassRecoveryPending || soundRecoveryWorking || soundRecoveryPending} {loading} onRefresh={onRefresh} onWorkingChange={value=>timingWorking=value}/>
          <AudioPlanBassRecovery action={selected} {currentRevisionId} busy={busy || continuationWaiting || timingWorking || soundRecoveryWorking || soundRecoveryPending} {loading} onRefresh={onRefresh} onWorkingChange={value=>bassRecoveryWorking=value} onPendingChange={value=>bassRecoveryPending=value}/>
        {/key}
      {/if}
      {#if selected.kind !== 'audio_plan' && timingBlockerSummary(selected)}
        <button onclick={()=>onReviewSourceTiming(selected?.sourceEvidence?.referenceId ?? null)} disabled={busy || decisionWorking || loading}>Review source timing</button>
        <p class="quiet">The recording is unchanged. Reviewing its timing does not start audio work.</p>
        {#if selected.blocker}<SupportDetails><p>{selected.blocker}</p></SupportDetails>{/if}
      {/if}
      {#if ['production_stages','delegated_composition'].includes(selected.kind) && selected.children?.length}
        <ul>{#each selected.children as child (child.operationId)}<li>{child.label}: {child.output ? 'saved to listen' : child.status.replaceAll('_',' ')}{child.blocker ? ` · ${child.blocker}` : ''}</li>{/each}</ul>
      {/if}
      {#each scoreGuidance as entry (entry.id)}
        <section class="score-guidance" aria-label={entry.label ? `Written music for ${entry.label}` : 'Written music for this request'}>
          <p class="guidance-title">{entry.label ? `Written music for ${entry.label}` : 'How your written music is used'}</p>
          <p>{scoreGuidanceText(entry.coverage)}</p>
          {#if entry.coverage.version === 'full-score-experiment-coverage-v1'}
            <p class="quiet">How closely the recording follows all written parts is unverified. Seed and generation settings stay fixed across note edits for comparison. Listen before deciding what to keep.</p>
          {:else}
          {#if otherPartNames(entry.coverage, 'generative_arrangement_direction')}
            <p>Parts left for the generator to arrange: {otherPartNames(entry.coverage, 'generative_arrangement_direction')}. Their written note and hit patterns are not directly performed.</p>
          {/if}
          {#if otherPartNames(entry.coverage, 'native_chord_symbols_only')}
            <p>Chord-symbol guidance only: {otherPartNames(entry.coverage, 'native_chord_symbols_only')}. Their written voicings and note patterns are not directly performed.</p>
          {/if}
          {#if otherPartNames(entry.coverage, 'outside_requested_part')}
            <p>Outside this part request: {otherPartNames(entry.coverage, 'outside_requested_part')}. Their written parts are excluded from this generation and are unchanged by this recording request.</p>
          {/if}
          <p class="quiet">This request does not enforce exact performance of the full written score or provide separate stems. Musical adherence remains unreviewed.</p>
          {/if}
        </section>
      {/each}
      {#if savedOutputs.length > 1}<label>Saved recording<select value={output?.operationId ?? ''} onchange={event=>{player?.pause();selectedOutputId=event.currentTarget.value;const saved=savedOutputs.find(item=>item.operationId===selectedOutputId);selectedOutputAsset=saved?`${saved.assetId.toLowerCase()}:${saved.sha256}`:'';}}>
        {#each savedOutputs as item (item.operationId)}<option value={item.operationId}>{item.label}</option>{/each}
      </select></label>{/if}
      {#if output}
        {#if selectedRegion?.kind === 'performance_scope'}<div class="actions"><button class="primary" onclick={auditionSavedRegion}>Hear this part</button><p class="quiet">Plays this section at {selectedRegion.startSeconds.toFixed(2)}–{selectedRegion.endSeconds.toFixed(2)} seconds. Full recording controls are below.</p></div>{/if}
        {#key output.assetId}<audio bind:this={player} src={outputUrl} controls preload="none" onplay={startPlayback} ontimeupdate={limitReplacementExcerpt} onerror={()=>playbackError='This recording could not be played. Check your connection, then refresh its saved progress.'} aria-label={`Listen to ${output.label}`}></audio>{/key}
        {#if playbackError}<p role="alert">{playbackError}</p>{/if}
        <p class="quiet">{audioOutputSummary(output)}</p>
        {#if output.sourceDevelopment?.version === 'source-development-output-lineage-v1'}<p class="quiet">Your originals are unchanged. This experimental recording uses the source audio and evidence-based progression controls; listen to judge the musical result before keeping it.</p>{/if}
        {#if output.reinterpretation?.version === 'source-derived-generation-v1'}
          <p class="quiet">A new performance developed from the recording’s interpreted music. Its editable alternative is saved in this Song.</p>
          <details><summary>How this recording is made</summary><p>The generator uses written melody, chord guidance and style. Source timing is interpreted, and exact score performance is not enforced. The original waveform is not sent to the generator.</p></details>
        {/if}
        {#if output.auditionOnly}<p class="quiet">This full generated version includes a regenerated beginning. Select the extension to Keep it alongside your unchanged original.</p>
        {:else if output.continuation?.mode==='continue_recording'}<p class="quiet">Your original is unchanged. Extension length is approximate; no audio was silently trimmed. Listen to the join in the Song before accepting the result.</p>{/if}
        {#if selectedRegion?.kind === 'saved_region'}<div class="actions"><button onclick={auditionSavedRegion}>Hear saved passage</button><p class="quiet">{selectedRegion.startSeconds.toFixed(2)}–{selectedRegion.endSeconds.toFixed(2)} seconds. The player and download keep the full recording.</p></div>{/if}
        {#if selected.kind === 'audio_plan'}<a class="recording-download" href={outputUrl} download="recording.wav">Download this recording</a>{/if}
        {#if output.sourceKind === 'performed_audio' && output.performance}
          <SupportDetails label="Support details · part performance">
            <p>Performance job: {output.performance.id}. Audio asset: {output.assetId}.</p>
            <p>Written part: {output.performance.partId}. Source Song revision: {output.performance.planRevisionId}.</p>
            <p>Sound profile: {output.performance.profileId}. This recording is saved directly as a Song audio asset.</p>
          </SupportDetails>
        {/if}
      {/if}
      {#if selected.replacement && output}<p class="quiet">Selected Song interval: {(selected.replacement.timelineStartFrame/selected.replacement.sampleRateHz).toFixed(3)}–{(selected.replacement.timelineEndFrame/selected.replacement.sampleRateHz).toFixed(3)} seconds. The complete new candidate is retained; only its corresponding excerpt is used. Existing audio outside this interval stays on its original sources.</p><button onclick={auditionReplacementExcerpt}>Hear selected excerpt</button>{/if}
      <div class="actions">
        {#if selected.status==='succeeded' && selected.kind !== 'audio_plan' && selected.executionIntent !== 'score_only'}<button class="primary" onclick={onKeep} disabled={!canKeep || busy || decisionWorking || output?.auditionOnly}>{busy ? 'Saving…' : selected.kind==='continue_recording' ? 'Keep extension' : selected.kind==='replace_recorded_passage' ? 'Replace selected passage' : selected.kind==='production_stages' ? 'Keep these changes' : selected.kind==='delegated_composition' ? 'Keep this recording' : 'Keep this take'}</button>{/if}
        {#if canResume && !sourceTimingDecisionPending && !bassRecoveryDecisionPending && !sourceSoundDecisionPending && !(selected.kind === 'audio_plan' && selected.stage === 'awaiting_choice' && selected.steps?.find(step=>step.id===selected?.activeStepId)?.output)}<button onclick={onResume} disabled={busy || decisionWorking}>{performanceAdmissionRecoveryText ? 'Perform saved notes' : motifMetadataRecoveryText ? 'Correct recurring-idea labels' : sourcePreviewRecoverable ? 'Recover saved preview' : sourceSoundRecoverable ? 'Recover this saved sound' : selected.kind === 'audio_plan' && selected.stage === 'awaiting_choice' ? 'Continue to the next step' : selected.status==='prepared' ? 'Continue saved request' : 'Check and resume saved request'}</button>{/if}
      </div>
      {#if (selected.status==='succeeded' || selected.kind === 'audio_plan') && stale}<p class="quiet">The Song changed after this request. {selected.executionIntent==='score_only' ? 'The editable score remains in Song history; refresh to view the current revision.' : 'Saved recordings remain available to hear; refresh before continuing or keeping them.'}</p>
      {:else if selected.status==='succeeded' && selected.kind !== 'audio_plan' && selected.executionIntent !== 'score_only' && !canKeep && !busy}<p class="quiet">Save or discard your local edits before keeping this take.</p>{/if}
      {#if selected.kind === 'audio_plan' && selected.childExecution}
        <SupportDetails>
          <p>Saved audio child: {selected.childExecution.childActionId}. Generation: {selected.childExecution.generationId}.</p>
          {#if selected.childExecution.observation === 'available'}
            <p>Generation status: {selected.childExecution.generationStatus ?? 'not reported'}. Job: {selected.childExecution.jobId ?? 'not reported'}; status: {selected.childExecution.jobStatus ?? 'not reported'}; attempts: {selected.childExecution.attemptCount ?? 'not reported'}.</p>
            <p>Submitted: {selected.childExecution.submittedAt ?? 'not reported'}. Started: {selected.childExecution.startedAt ?? 'not reported'}. Completed: {selected.childExecution.completedAt ?? 'not reported'}.</p>
            {#if selected.childExecution.failureCode}<p>Failure code: {selected.childExecution.failureCode}.</p>{/if}
            <p>This checks the existing saved job only. The Plan may still need to retain its result.</p>
          {:else}<p>Current child details are {selected.childExecution.observation === 'not_found' ? 'not found' : 'unavailable'}. {selected.childExecution.errorCode ?? ''} Refresh checks the same work.</p>{/if}
        </SupportDetails>
      {/if}
      {#if selected.kind === 'audio_plan' && selected.transcriptionObservation}
        <SupportDetails label="Support details · source analysis">
          <p>Saved transcription attempt: {boundedDetail(selected.transcriptionObservation.requestId)}. Status: {boundedDetail(selected.transcriptionObservation.status,80)}.</p>
          <p>Preparation stage: {boundedDetail(selected.transcriptionObservation.preparationStage,80)}.</p>
          {#if selected.transcriptionObservation.execution}
            <p>Execution: {boundedDetail(selected.transcriptionObservation.execution.name)}. Reported execution state: {boundedDetail(selected.transcriptionObservation.execution.status,80)}.</p>
            {#if selected.transcriptionObservation.execution.acknowledgedAt}<p>Start acknowledged: {boundedDetail(selected.transcriptionObservation.execution.acknowledgedAt,80)}.</p>{/if}
            {#if selected.transcriptionObservation.execution.observationDeadline}<p>Observation deadline: {boundedDetail(selected.transcriptionObservation.execution.observationDeadline,80)}.</p>{/if}
            <p>Terminal execution verified: {selected.transcriptionObservation.execution.terminalVerified===true?'yes':'not confirmed'}. A start acknowledgment or running job does not establish a usable transcription.</p>
          {/if}
          <p>These details describe the existing attempt only. Reading them does not submit another job.</p>
        </SupportDetails>
      {/if}
      {#if selected.kind === 'audio_plan' && selected.planningDiagnostics}
        <SupportDetails>
          <p>Planning outcome: {selected.planningDiagnostics.status}. Attempt: {selected.planningDiagnostics.attemptId ?? 'not reported'}.</p>
          {#if selected.planningDiagnostics.incompleteReason}<p>Incomplete reason: {selected.planningDiagnostics.incompleteReason}.</p>{/if}
          {#if selected.planningDiagnostics.maxOutputTokens}<p>Output budget: {selected.planningDiagnostics.maxOutputTokens} tokens. Reasoning setting: {selected.planningDiagnostics.reasoningEffort ?? 'not reported'}.</p>{/if}
          {#if selected.planningDiagnostics.requestBudget}<p>Request envelope: {selected.planningDiagnostics.requestBudget.requestEnvelopeBytes ?? 'not reported'} bytes. Informational bytes-plus-output estimate: {selected.planningDiagnostics.requestBudget.estimatedReservation ?? 'not reported'}. This is not a token count or a quota admission limit; provider usage and rate-limit responses are authoritative.</p>{/if}
          {#if selected.planningDiagnostics.usage}<p>Input tokens: {selected.planningDiagnostics.usage.inputTokens ?? 'not reported'}; output tokens: {selected.planningDiagnostics.usage.outputTokens ?? 'not reported'}; reasoning tokens: {selected.planningDiagnostics.usage.reasoningTokens ?? 'not reported'}; total tokens: {selected.planningDiagnostics.usage.totalTokens ?? 'not reported'}.</p>{/if}
          {#if selected.planningDiagnostics.failureCode}<p>Failure: {selected.planningDiagnostics.failureCode}.</p>{/if}
          {#if selected.planningDiagnostics.httpStatus}<p>Provider HTTP status: {selected.planningDiagnostics.httpStatus}.</p>{/if}
          {#if selected.planningDiagnostics.providerError}<p>{selected.planningDiagnostics.providerError.code ?? 'Provider error'}: {selected.planningDiagnostics.providerError.message ?? 'No further message reported'}{selected.planningDiagnostics.providerError.param ? ` (${selected.planningDiagnostics.providerError.param})` : ''}</p>{/if}
          <p>Request trace: {selected.planningDiagnostics.correlationId ?? 'not reported'}. Provider request: {selected.planningDiagnostics.providerRequestId ?? 'not reported'}. Response: {selected.planningDiagnostics.responseId ?? 'not reported'}.</p>
          <p>Started: {selected.planningDiagnostics.startedAt ?? 'not reported'}. Dispatched: {selected.planningDiagnostics.dispatchedAt ?? 'not reported'}. Finished: {selected.planningDiagnostics.completedAt ?? 'not reported'}.</p>
        </SupportDetails>
      {/if}
      {#if selected.sourceStyleBudget}<p role="status">Source direction uses {selected.sourceStyleBudget.used} of {selected.sourceStyleBudget.rawStyleMaximum} available characters. Required source and role instructions use {selected.sourceStyleBudget.roleCharacters + selected.sourceStyleBudget.sourceCharacters} more, within a {selected.sourceStyleBudget.providerMaximum}-character total limit. The complete direction is retained.</p>{/if}
      {#if selected.steps?.some(step => step.sourceStyleBudget)}<details><summary>Source direction budgets</summary>{#each selected.steps ?? [] as step}{#if step.sourceStyleBudget}<p>{step.label}: {step.sourceStyleBudget.used} of {step.sourceStyleBudget.rawStyleMaximum} direction characters used; {step.sourceStyleBudget.remaining} remain after required source instructions.</p>{/if}{/each}</details>{/if}
      {#if selected.plan.length}<details><summary>Musical approach</summary><ol>{#each selected.plan as step}<li>{step}</li>{/each}</ol></details>{/if}
      {#if selected.limitations.length}<details open={selected.status==='blocked' && !selected.sourceSoundReview && !selected.sourceSoundRecovery || selected.kind==='replace_recorded_passage'}><summary>{selected.sourceSoundReview || selected.sourceSoundRecovery ? 'About this saved sound assessment' : 'What this result can preserve'}</summary>{#if selected.sourceSoundReview || selected.sourceSoundRecovery}<p class="quiet">These retained automated assessment messages are not a listening verdict.</p>{/if}{#each selected.limitations as limitation}<p>{limitation}</p>{/each}</details>{/if}
    {/if}
    {#if uncertain}<p role="status">{admissionInProgress ? 'Working on your music request…' : 'A request still needs to be reconciled. Refresh checks existing work without starting another recording.'}</p>{/if}
    {#if canRecoverRequest}<button onclick={onRecoverRequest} disabled={busy || decisionWorking || bassRecoveryPending || loading}>Recover the same saved request</button>{/if}
    {#if error}<p role="alert">Saved recording progress could not be fully checked. Your music has not been discarded. Refresh before sending another request.</p><SupportDetails><p>{error}</p></SupportDetails>{/if}
  </section>
{/if}

<style>
  .recording-download{display:inline-flex;justify-self:start;align-items:center;min-height:44px;color:var(--cyan);font-size:13px}.recording-download:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  .score-guidance{display:grid;gap:7px;padding:12px;border:1px solid var(--line);border-radius:10px}.guidance-title{font-weight:600;color:var(--text-strong)}
  .audio-actions{display:grid;gap:12px;padding:20px;border:1px solid var(--line);border-radius:14px;background:var(--card-bg);min-width:0}header,.actions{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.actions{justify-content:flex-start}h3,h4,p{margin:0}h3{font-size:19px;color:var(--text-strong)}h4{font-size:15px;color:var(--text-strong)}p,li{font-size:13px;line-height:1.5;overflow-wrap:anywhere}label{display:grid;gap:7px;font-size:12px}.quiet{color:var(--text-subtle);font-size:12px}audio{width:100%}button,select{font:inherit;color:var(--text-strong);background:var(--button-bg);border:1px solid var(--line);border-radius:9px;padding:10px 12px;min-height:44px}select{width:100%;min-width:0}.primary{background:var(--active-bg);border-color:var(--active-border);font-weight:600}button:disabled{opacity:.5}button:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}summary{cursor:pointer;min-height:44px;align-content:center;font-size:13px;font-weight:600}details{border-top:1px solid var(--line)}@media(max-width:480px){.audio-actions{padding:12px}select{font-size:16px}}
</style>
