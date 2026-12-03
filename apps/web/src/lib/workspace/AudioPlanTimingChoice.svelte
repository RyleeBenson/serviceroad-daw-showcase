<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { ControlApiError, previewAudioPlanSourceTiming, chooseAudioPlanSourceTiming, getSongConversationAction } from '$lib/control-api';
  import type { AudioPlanTimingBlocked, AudioPlanTimingChoice, AudioPlanTimingFailure, AudioPlanTimingFraction, AudioPlanTimingPreview, AudioPlanTimingSource, AudioPlanTimingTrial, AudioPlanRendererAdmission, SongConversationAction } from '$lib/control-api';

  export let action: SongConversationAction;
  export let currentRevisionId = '';
  export let busy = false;
  export let loading = false;
  export let onRefresh: () => void = () => {};
  export let onWorkingChange: (working: boolean) => void = () => {};
  type PendingChoice = {version:1;songId:string;actionId:string;input:AudioPlanTimingChoice;rejectionCode?:string};
  let mounted = false, epoch = 0, seenContext = '', reviewedContext = '', acknowledged = false;
  let preview: AudioPlanTimingPreview | null = null;
  let blocked: AudioPlanTimingBlocked | null = null;
  let retryReady = false;
  let pending: PendingChoice | null = null;
  let working: 'preview' | 'choice' | 'check' | '' = '';
  let error = '', notice = '', storageBlocked = false;
  const same = (left: string | null | undefined, right: string | null | undefined) => !!left && !!right && left.toLowerCase() === right.toLowerCase();
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const keyFor = (songId: string, actionId: string) => `service-road:audio-plan-timing:${songId.toLowerCase()}:${actionId.toLowerCase()}:choice:v1`;
  const seconds = (value: number) => `${value.toFixed(5).replace(/\.?0+$/, '')} s`;
  const milliseconds = (value: number) => `${value.toFixed(3).replace(/\.?0+$/, '')} ms`;
  const gridDenominators = [16,32,64,128,256,512,1024];
  const fraction = (value: AudioPlanTimingFraction | null | undefined) => value && /^\d{1,40}$/.test(value.n) && /^[1-9]\d{0,39}$/.test(value.d) ? Number(value.n)/Number(value.d) : Number.NaN;
  const message = (cause: unknown) => cause instanceof Error ? cause.message : 'The timing decision could not be checked.';
  const preAdmissionRejections = new Set(['invalid_audio_plan_timing_request','audio_plan_timing_stale','audio_plan_timing_preview_changed',
    'audio_plan_timing_unavailable','audio_plan_timing_source_changed','audio_plan_timing_evidence_changed','audio_plan_timing_duration_scope',
    'audio_plan_timing_scope_started','audio_plan_timing_outcome_unconfirmed','audio_plan_timing_choice_invalid','audio_plan_timing_choice_conflict',
    'source_conditioning_grid_unrepresentable','contextual_part_context_budget_exceeded']);
  $: contextKey = JSON.stringify([action.songId,action.id,currentRevisionId,action.keepBaseRevisionId,action.status,action.stage,action.activeStepId,action.sourceEvidence,action.sourceTimingAvailable,action.sourceTimingChoice,action.conditioningDiagnostics]);
  $: currentBase = same(action.keepBaseRevisionId ?? action.baseRevisionId,currentRevisionId);
  $: eligible = action.kind === 'audio_plan' && action.sourceTimingAvailable === true && action.status === 'blocked' && currentBase;
  $: if (mounted && seenContext !== contextKey) resetContext(contextKey);
  $: currentPreview = !!preview && reviewedContext === contextKey && eligible;
  $: canApprove = currentPreview && acknowledged && !pending && !storageBlocked && !working && !busy && !loading;
  $: roles = preview?.scope.map(item => item.role).join(' and ') ?? '';
  $: selectedReceipt = action.sourceTimingChoice;
  $: diagnostics = blocked?.conditioningDiagnostics;
  $: blockedAdmission = diagnostics && 'rendererAdmission' in diagnostics ? diagnostics.rendererAdmission : null;
  $: retainedAdmission = action.conditioningDiagnostics?.code==='context_budget_exceeded' && validAdmission(action.conditioningDiagnostics.rendererAdmission) ? action.conditioningDiagnostics.rendererAdmission : null;
  $: resolutionTrials = diagnostics && 'attemptedResolutions' in diagnostics ? diagnostics.attemptedResolutions : preview?.receipt.grid.attemptedResolutions ?? [];

  function validAdmission(value: AudioPlanRendererAdmission) {
    return !!value && [value.contextTokens,value.estimatedInputTokens,value.semanticOutputReserveTokens,value.estimatedTotalContextReservationTokens,
      value.conservativeTextAndMarkerTokens,value.conservativeTotalContextReservationTokens,value.abcUtf8Bytes].every(number=>Number.isSafeInteger(number) && number>=0)
      && value.contextTokens>0 && typeof value.estimatedContextExceeds==='boolean' && typeof value.conservativeContextExceeds==='boolean'
      && value.completeTextPreserved===true && value.tokenizerCalibrated===false && value.exactRuntimeFitVerified===false;
  }
  function diagnosticSummary(failure: AudioPlanTimingFailure) {
    const voice = failure.nativeVoice === 'Ins' ? 'Instrumental line' : failure.nativeVoice === 'Vocal' ? 'Vocal notation line' : 'Source line';
    const kind = failure.kind === 'gap' ? 'gap' : failure.kind === 'harmony' ? `harmony${failure.symbol ? ` ${failure.symbol}` : ''}` : 'note';
    const pitch = Number.isSafeInteger(failure.pitch) ? `, MIDI pitch ${failure.pitch}` : '';
    const time = Number.isFinite(failure.sourceStartSeconds) && Number.isFinite(failure.sourceEndSeconds)
      ? `, ${seconds(failure.sourceStartSeconds!)} to ${seconds(failure.sourceEndSeconds!)}`
      : Number.isFinite(failure.sourceSeconds) ? `, at ${seconds(failure.sourceSeconds!)}` : '';
    return `${voice} ${kind}${pitch}${time}`;
  }
  const shownFailures = (trial: AudioPlanTimingTrial) => Array.isArray(trial.failures) ? trial.failures.slice(0,3) : [];
  const remainingFailures = (trial: AudioPlanTimingTrial) => Math.max(0,(trial.failedEventCount ?? (trial.failures?.length ?? 0)+(trial.omittedFailureCount ?? 0))-shownFailures(trial).length);

  function matchesReceipt(candidate: SongConversationAction, saved: PendingChoice): boolean {
    const receipt = candidate.sourceTimingChoice;
    return same(candidate.songId,saved.songId) && same(candidate.id,saved.actionId) && receipt?.accepted === true
      && same(receipt.baseRevisionId,saved.input.baseRevisionId) && receipt.previewSha256 === saved.input.previewSha256 && receipt.timingBasis === saved.input.timingBasis
      && JSON.stringify(receipt.scopeStepIds) === JSON.stringify(saved.input.scopeStepIds);
  }
  function readPending(): PendingChoice | null {
    const raw = localStorage.getItem(keyFor(action.songId,action.id));
    if (!raw) return null;
    const saved = JSON.parse(raw) as PendingChoice;
    if (saved.version !== 1 || !same(saved.songId,action.songId) || !same(saved.actionId,action.id)
      || typeof saved.input?.baseRevisionId !== 'string' || !digest(saved.input.previewSha256) || saved.input.explicitChoice !== true
      || saved.input.timingBasis !== 'fit_requested_tempo' || !Array.isArray(saved.input.scopeStepIds) || !saved.input.scopeStepIds.length
      || saved.input.scopeStepIds.some(id => typeof id !== 'string')) throw new Error('The retained timing choice needs recovery. Its original data has not been replaced.');
    return saved;
  }
  function clearPending(saved: PendingChoice) {
    const key = keyFor(saved.songId,saved.actionId), raw = localStorage.getItem(key);
    if (raw) {
      const current = JSON.parse(raw) as PendingChoice;
      if (same(current.songId,saved.songId) && same(current.actionId,saved.actionId) && JSON.stringify(current.input) === JSON.stringify(saved.input)) localStorage.removeItem(key);
    }
    if (pending?.input.previewSha256 === saved.input.previewSha256) pending = null;
  }
  function resetContext(next: string) {
    seenContext = next; epoch++; preview = null; blocked = null; retryReady = false; reviewedContext = ''; acknowledged = false; error = ''; notice = ''; storageBlocked = false;
    try {
      pending = readPending();
      if (pending && matchesReceipt(action,pending)) { clearPending(pending); notice = 'Your timing choice is saved. Check progress for the new parts.'; }
    } catch (cause) { pending = null; storageBlocked = true; error = message(cause); }
  }
  function sameSource(left: AudioPlanTimingSource, right: AudioPlanTimingSource | null | undefined) {
    return !!right && same(left.assetId,right.assetId) && same(left.sha256,right.sha256)
      && left.startSample === right.startSample && left.endSample === right.endSample && left.sampleRateHz === right.sampleRateHz;
  }
  function assertPreview(value: AudioPlanTimingPreview, owner: SongConversationAction, base: string) {
    const child = owner.steps?.find(step => step.id === owner.activeStepId);
    if (value.version !== 'audio-plan-source-conditioning-v1' || !same(value.planId,owner.id) || !same(value.baseRevisionId,base)
      || value.stepId !== owner.activeStepId || !same(value.childId,child?.actionId) || !same(value.referenceId,owner.sourceEvidence?.referenceId)
      || !same(value.transcriptionRequestId,owner.sourceEvidence?.transcriptionRequestId) || !sameSource(value.source,owner.sourceEvidence?.source)
      || ![value.previewSha256,value.planSha256,value.childSha256,value.documentSha256,value.mapSha256,value.conditioningSha256,value.receiptSha256].every(digest)) {
      throw new Error('This timing preview no longer matches the selected Song, source and saved step. Refresh progress before reviewing again.');
    }
    const summary = value.receipt?.summary, coverage = value.receipt?.coverage, claims = value.receipt?.claims, grid = value.receipt?.grid;
    if (!summary || !coverage || !claims) throw new Error('The timing preview is missing its retained-note and preservation evidence.');
    if (!grid || !gridDenominators.includes(grid.unitDenominator) || grid.unitsPerQuarter !== grid.unitDenominator/4
      || summary.actualGridDenominator !== grid.unitDenominator || grid.selectionPolicy !== 'coarsest_valid_documented_native_grid'
      || !Number.isFinite(fraction(grid.stepSeconds)) || fraction(grid.stepSeconds) <= 0
      || Math.abs(fraction(grid.stepSeconds)-60/value.targetTempoBpm/grid.unitsPerQuarter) > 1e-9) {
      throw new Error('The timing preview is missing its actual supported timing precision. No timing change was approved.');
    }
    if (!Array.isArray(value.rendererAdmissions) || value.rendererAdmissions.length !== value.scope?.length
      || new Set(value.rendererAdmissions.map(item=>item.stepId)).size !== value.rendererAdmissions.length
      || value.rendererAdmissions.some(item=>!validAdmission(item) || item.authoredPartMustPassBeforeDispatch!==true
        || !value.scope.some(part=>part.stepId===item.stepId && part.role===item.role)
        || (item.scope!=='actual_drums_conditioning' && item.scope!=='source_context_only_authored_bass_pending')
        || (item.scope==='actual_drums_conditioning' && (item.estimatedContextExceeds || item.conservativeContextExceeds)))) {
      throw new Error('The timing preview is missing its complete generation-input size check. No timing change was approved.');
    }
    const finite = [value.targetTempoBpm,value.sourceNotationTempoBpm,value.sourceDurationSeconds,
      summary?.maxOnsetResidualMilliseconds,summary?.maxReleaseResidualMilliseconds,summary?.sourceSelectionSeconds,
      summary?.derivedExtentSeconds,summary?.extentDifferenceSeconds,summary?.lastDerivedNoteEndSeconds,summary?.maxHarmonyResidualMilliseconds,summary?.finalDerivedSilenceSeconds,summary?.lastDerivedHarmonyChangeSeconds ?? 0];
    const counts = [summary?.selectedNoteCount,summary?.derivedNoteCount,summary?.changedNoteCount,summary?.sourceHarmonyCount,summary?.derivedHarmonyCount,summary?.sourceGapCount,summary?.sourceBoundaryClippedNoteCount,summary?.changedHarmonyCount,summary?.interpolatedHarmonyCount];
    if (!finite.every(Number.isFinite) || !counts.every(number=>typeof number==='number' && Number.isSafeInteger(number) && number>=0)
      || !summary.originalMeter || !Number.isSafeInteger(summary.originalMeter.numerator) || !Number.isSafeInteger(summary.originalMeter.denominator)
      || typeof summary.originalKey !== 'string' || typeof summary.derivedPitchSpellingKey !== 'string' || typeof summary.meterGroupingChanged !== 'boolean'
      || (summary.finalPartialMeter !== null && (!Number.isSafeInteger(summary.finalPartialMeter?.numerator) || !Number.isSafeInteger(summary.finalPartialMeter?.denominator)))
      || summary.selectedNoteCount !== summary.derivedNoteCount || summary.sourceHarmonyCount !== summary.derivedHarmonyCount
      || !coverage.allSelectedNotesRetained || !coverage.pitchesAndNativeVoicesUnchanged || !coverage.allSourceHarmonySymbolsRetained || !coverage.allPositiveModeledGapsRepresented
      || claims.sourceAudioModified !== false || claims.originalAbcModified !== false || claims.nativeTimingEvidenceModified !== false
      || claims.sourceRecordingRetimed !== false || claims.sourceAligned !== false || claims.generationStarted !== false || claims.decisionRequiredBeforeGeneration !== true
      || claims.noMinimumDurationExpansion !== true || claims.noEventsDiscarded !== true
      || !Array.isArray(value.scope) || !value.scope.length || value.scope.length > 12 || new Set(value.scope.map(item=>item.stepId)).size !== value.scope.length
      || value.scope.some(item=>!owner.steps?.some(step=>step.id===item.stepId) || !digest(item.operationSha256) || !Number.isFinite(item.maximumDurationSeconds)
        || item.maximumDurationSeconds <= 0 || summary.lastDerivedNoteEndSeconds > item.maximumDurationSeconds || (summary.lastDerivedHarmonyChangeSeconds ?? 0) > item.maximumDurationSeconds)) {
      throw new Error('The timing preview does not provide complete retained-note and duration evidence. No timing change was approved.');
    }
  }
  async function readPreview() {
    if (!eligible || working || busy || loading || pending || storageBlocked) return;
    const owner = action, base = currentRevisionId, context = contextKey, readEpoch = epoch;
    preview = null; blocked = null; acknowledged = false; error = ''; notice = ''; working = 'preview'; onWorkingChange(true);
    try {
      const result = await previewAudioPlanSourceTiming(owner.songId,owner.id,base);
      if (!mounted || readEpoch !== epoch || context !== contextKey) return;
      if (result.preview === null) {
        if (!result.blocked || !['source_conditioning_grid_unrepresentable','contextual_part_context_budget_exceeded'].includes(result.blocked.code)
          || typeof result.blocked.message!=='string') throw new Error('The source timing could not be represented. No timing change was approved.');
        const detail = result.blocked.conditioningDiagnostics;
        if (detail && 'attemptedResolutions' in detail && (!sameSource(detail.sourceSelection,owner.sourceEvidence?.source)
          || !Array.isArray(detail.attemptedResolutions) || detail.attemptedResolutions.length>7
          || detail.attemptedResolutions.some(trial=>!gridDenominators.includes(trial.unitDenominator)))) throw new Error('The timing diagnostic does not match this saved source. Refresh its saved progress.');
        if (detail && 'rendererAdmission' in detail && !validAdmission(detail.rendererAdmission)) throw new Error('The generation-input size diagnostic is incomplete. No timing change was approved.');
        blocked = result.blocked;
      } else {
        assertPreview(result.preview,owner,base);
        preview = result.preview; reviewedContext = context;
      }
    } catch (cause) { if (mounted && readEpoch === epoch) error = message(cause); }
    finally { if (mounted) { working = ''; onWorkingChange(false); } }
  }
  async function approve() {
    if (!canApprove || !preview) return;
    const shown = preview;
    const saved: PendingChoice = {version:1,songId:action.songId,actionId:action.id,input:{baseRevisionId:shown.baseRevisionId,
      previewSha256:shown.previewSha256,explicitChoice:true,timingBasis:'fit_requested_tempo',scopeStepIds:shown.scope.map(item=>item.stepId)}};
    await submitChoice(saved,false);
  }
  async function retryChoice() {
    if (!pending || !retryReady || working || busy || loading || storageBlocked) return;
    await submitChoice(pending,true);
  }
  async function submitChoice(saved: PendingChoice, retry: boolean) {
    const owner = action, readEpoch = epoch;
    if (!same(saved.songId,owner.songId) || !same(saved.actionId,owner.id)) return;
    retryReady = false;
    let sent = false;
    working = 'choice'; acknowledged = false; error = ''; notice = ''; onWorkingChange(true);
    try {
      // Save the exact choice before the only mutating request. A lost reply is
      // reconciled by GET and its durable receipt, never by a provider retry.
      const key = keyFor(owner.songId,owner.id);
      if (retry) {
        const retained = readPending();
        if (!retained || JSON.stringify(retained.input) !== JSON.stringify(saved.input)) throw new Error('The saved timing choice changed. Check its status again.');
      } else {
        if (localStorage.getItem(key)) { pending = readPending(); throw new Error('A timing choice already needs confirmation. Check its saved progress before choosing again.'); }
        localStorage.setItem(key,JSON.stringify(saved));
      }
      pending = saved; sent = true;
      const result = await chooseAudioPlanSourceTiming(owner.songId,owner.id,saved.input);
      if (!matchesReceipt(result.action,saved)) throw new Error('The response did not confirm this exact timing choice. Check saved progress before doing anything else.');
      clearPending(saved);
      if (!mounted || readEpoch !== epoch) return;
      preview = null; notice = 'Your timing choice is saved. The selected parts can now continue.'; onRefresh();
    } catch (cause) {
      const rejectionCode = cause instanceof ControlApiError && preAdmissionRejections.has(cause.code ?? '') ? cause.code : undefined;
      let rejected = false;
      if (sent) {
        // Even a 409 may follow successful admission and a lost wake/response.
        // Read the durable decision before interpreting any response as rejection.
        if (rejectionCode) try {
          const key = keyFor(saved.songId,saved.actionId);
          if (localStorage.getItem(key) === JSON.stringify(saved)) {
            saved.rejectionCode = rejectionCode; localStorage.setItem(key,JSON.stringify(saved)); pending = saved;
          }
        } catch { /* The original exact approval remains the recovery authority. */ }
        try {
          const observed = (await getSongConversationAction(saved.songId,saved.actionId)).action;
          if (!same(observed.id,saved.actionId) || !same(observed.songId,saved.songId)) throw new Error('Saved timing status belongs to a different request.');
          if (matchesReceipt(observed,saved)) {
            clearPending(saved);
            if (mounted && readEpoch === epoch) { preview = null; notice = 'Your exact timing choice is saved. Check progress for the selected parts.'; onRefresh(); }
            return;
          }
          if (rejectionCode) { clearPending(saved); rejected = true; }
          else if (mounted && readEpoch === epoch && !observed.sourceTimingChoice?.accepted) retryReady = true;
        } catch { /* An unconfirmed read cannot authorize a replacement choice. */ }
      }
      if (mounted && readEpoch === epoch) { error = message(cause); preview = null;
        if (sent) notice = rejected ? 'That choice was rejected before admission. Review a fresh timing preview.' : 'The timing choice is not confirmed. Check its saved status; it has not been sent again.';
      }
    } finally { if (mounted) { working = ''; onWorkingChange(false); } }
  }
  async function checkChoice() {
    if (!pending || working || busy || loading) return;
    const saved = pending, readEpoch = epoch;
    working = 'check'; retryReady = false; error = ''; notice = ''; onWorkingChange(true);
    try {
      const result = await getSongConversationAction(saved.songId,saved.actionId);
      if (!mounted || readEpoch !== epoch) return;
      if (!same(result.action.id,saved.actionId) || !same(result.action.songId,saved.songId)) throw new Error('Saved timing status belongs to a different request.');
      if (matchesReceipt(result.action,saved)) { clearPending(saved); notice = 'Your exact timing choice is saved.'; }
      else if (saved.rejectionCode && preAdmissionRejections.has(saved.rejectionCode)) { clearPending(saved); notice = 'That choice was rejected before admission. Review a fresh timing preview.'; }
      else { retryReady = !result.action.sourceTimingChoice?.accepted; notice = retryReady ? 'No accepted timing decision was found. You may retry this exact saved choice; no new scope or provider identity will be created.' : 'A different timing choice is saved. Refresh to review the current decision.'; }
      onRefresh();
    } catch (cause) { if (mounted && readEpoch === epoch) error = message(cause); }
    finally { if (mounted) { working = ''; onWorkingChange(false); } }
  }
  onMount(() => { mounted = true; });
  onDestroy(() => { mounted = false; epoch++; onWorkingChange(false); });
</script>

{#if action.sourceTimingAvailable || selectedReceipt || pending || storageBlocked || error || notice || retainedAdmission}
  <section class="timing-choice" aria-label="Timing choice for new parts">
    <h4>Timing for the next parts</h4>
    {#if retainedAdmission}
      <p role="status"><strong>The saved part exceeds the generation-input size limit.</strong> Its complete guidance and output allowance need an estimated {retainedAdmission.estimatedTotalContextReservationTokens.toLocaleString()} tokens, with a conservative reservation of {retainedAdmission.conservativeTotalContextReservationTokens.toLocaleString()}, against a {retainedAdmission.contextTokens.toLocaleString()}-token context.</p>
      <p class="quiet">The written response stays saved. No notes or prompt text were shortened, and this size check does not send another authoring request. Exact tokenizer and runtime fit remain unverified.</p>
    {/if}
    {#if selectedReceipt?.accepted}
      <p>Your timing choice is saved for {selectedReceipt.scopeStepIds.map(id=>action.steps?.find(step=>step.id===id)?.label ?? 'a saved part').join(' and ')}.</p>
    {:else if pending}
      <p role="status">A timing choice is awaiting confirmation. Its exact request is retained.</p>
      <button onclick={checkChoice} disabled={!!working || busy || loading}>{working==='check'?'Checking saved choice…':'Check saved timing choice'}</button>
      {#if retryReady}<button onclick={retryChoice} disabled={!!working || busy || loading || storageBlocked}>Retry this exact saved choice</button>{/if}
    {:else}
      <p>Review how the recording’s interpreted note timing would guide the next parts at your requested tempo.</p>
      <button onclick={readPreview} disabled={!eligible || !!working || busy || loading || storageBlocked}>{working==='preview'?'Reading timing preview…':preview?'Refresh timing preview':'Review source timing'}</button>
      {#if !currentBase}<p class="quiet">The Song changed. Refresh its saved progress before reviewing this source.</p>{/if}
      {#if blocked}
        <p role="status"><strong>No timing option is ready for this request.</strong> {blocked.message}</p>
        {#if blockedAdmission}
          <p>The complete guidance and output allowance need an estimated {blockedAdmission.estimatedTotalContextReservationTokens.toLocaleString()} tokens, with a conservative reservation of {blockedAdmission.conservativeTotalContextReservationTokens.toLocaleString()}, against a {blockedAdmission.contextTokens.toLocaleString()}-token context. No source notes or prompt text were removed to fit.</p>
          <p class="quiet">These are size estimates, not a measurement from the deployed tokenizer. The current request cannot continue under this size check.</p>
        {:else}
          <p class="quiet">The supported precisions could not retain this source under the saved limits. The detail below identifies the notes, gaps or harmony involved.</p>
        {/if}
        <p class="quiet">Your recording and saved work remain available. To change the source range or musical scope, make that a separate deliberate request; this preview does not change them.</p>
      {/if}
      {#if preview && currentPreview}
        {@const summary = preview.receipt.summary}
        <p><strong>{preview.sourceNotationTempoBpm} BPM in the interpreted notation → {preview.targetTempoBpm} BPM guidance for new parts.</strong> Estimated endpoints use a 1/{preview.receipt.grid.unitDenominator}-note grid, with {milliseconds(fraction(preview.receipt.grid.stepSeconds)*1000)} between positions.</p>
        <p class="quiet">This is the coarsest supported precision that retains the interpreted notes, harmony and positive gaps within the saved limits. Calculated changes to the retained estimates are shown below.</p>
        <dl>
          <div><dt>Largest note-start change</dt><dd>{milliseconds(summary.maxOnsetResidualMilliseconds)}</dd></div>
          <div><dt>Largest note-release change</dt><dd>{milliseconds(summary.maxReleaseResidualMilliseconds)}</dd></div>
          <div><dt>Notes with changed timing</dt><dd>{summary.changedNoteCount} of {summary.selectedNoteCount}</dd></div>
          <div><dt>Retained estimated notes</dt><dd>{summary.derivedNoteCount} of {summary.selectedNoteCount}; pitches and voice assignments unchanged</dd></div>
          <div><dt>Retained harmony and gaps</dt><dd>{summary.derivedHarmonyCount} of {summary.sourceHarmonyCount} harmony symbols; {summary.sourceGapCount} modeled gaps</dd></div>
          <div><dt>Harmony timing changes</dt><dd>{summary.changedHarmonyCount} of {summary.sourceHarmonyCount}; largest shift {milliseconds(summary.maxHarmonyResidualMilliseconds)}</dd></div>
          <div><dt>Harmony times inferred between estimates</dt><dd>{summary.interpolatedHarmonyCount}</dd></div>
          <div><dt>Notation grouping</dt><dd>{summary.originalMeter.numerator}/{summary.originalMeter.denominator} → 4/4{#if summary.finalPartialMeter}, ending with {summary.finalPartialMeter.numerator}/{summary.finalPartialMeter.denominator}{/if} ({summary.meterGroupingChanged ? 'grouping changed' : 'grouping retained'}; notation only)</dd></div>
          <div><dt>Pitch spelling</dt><dd>{summary.originalKey} → {summary.derivedPitchSpellingKey}-key spelling with explicit accidentals; MIDI pitches unchanged</dd></div>
          <div><dt>Original selected recording</dt><dd>{seconds(preview.sourceDurationSeconds)}</dd></div>
          <div><dt>Derived notation extent</dt><dd>{seconds(summary.derivedExtentSeconds)} ({milliseconds(summary.extentDifferenceSeconds*1000)} difference)</dd></div>
          <div><dt>Last derived sounding note ends</dt><dd>{seconds(summary.lastDerivedNoteEndSeconds)}</dd></div>
          {#if summary.lastDerivedHarmonyChangeSeconds !== null}<div><dt>Last derived harmony change</dt><dd>{seconds(summary.lastDerivedHarmonyChangeSeconds)}</dd></div>{/if}
          <div><dt>Final silent notation span</dt><dd>{seconds(summary.finalDerivedSilenceSeconds)}</dd></div>
        </dl>
        {#if summary.sourceBoundaryClippedNoteCount}<p class="quiet">{summary.sourceBoundaryClippedNoteCount} estimated {summary.sourceBoundaryClippedNoteCount===1?'note meets':'notes meet'} the selected recording boundary; predicted tails remain in the source evidence.</p>{/if}
        <p class="quiet">Coverage is of retained transcription estimates, not proof that every audible note was transcribed. Original audio, original ABC and native timing evidence stay unchanged. Generated timing and fit need listening.</p>
        <ul>{#each preview.scope as part (part.stepId)}<li><strong>{action.steps?.find(step=>step.id===part.stepId)?.label ?? part.role}</strong>: {part.role}, up to {seconds(part.maximumDurationSeconds)} of new audio.{#if part.newAuthoringAfterRetainedResponse} The earlier written response stays saved. This approval authorizes a distinct new bass-authoring request against this timing.{:else if part.independentAuthoring} A new independent line will be composed against this timing.{/if}</li>{/each}</ul>
        <details class="timing-detail">
          <summary>Generation-input size checks</summary>
          <ul>{#each preview.rendererAdmissions as admission (admission.stepId)}<li>
            <strong>{action.steps?.find(step=>step.id===admission.stepId)?.label ?? admission.role}</strong>:
            {#if admission.scope==='source_context_only_authored_bass_pending'}source-guidance size only. The new bass line has not been written yet; its complete final notation must pass its own check before audio starts.{:else}current drum-conditioning size.{/if}
            Rough total {admission.estimatedTotalContextReservationTokens.toLocaleString()} tokens; conservative full-text and output reservation {admission.conservativeTotalContextReservationTokens.toLocaleString()} of {admission.contextTokens.toLocaleString()}.
            {#if admission.scope==='source_context_only_authored_bass_pending' && (admission.estimatedContextExceeds || admission.conservativeContextExceeds)}This source-only estimate exceeds the limit; it does not admit the unwritten bass line.{/if}
            <span class="quiet"> Complete text: {admission.abcUtf8Bytes.toLocaleString()} bytes of notation; conservative text and markers {admission.conservativeTextAndMarkerTokens.toLocaleString()} tokens; output allowance {admission.semanticOutputReserveTokens.toLocaleString()} tokens. Tokenizer calibration and exact runtime fit are unverified.</span>
          </li>{/each}</ul>
        </details>
        {#if preview.scope.some(part=>summary.derivedExtentSeconds>part.maximumDurationSeconds)}<p class="quiet">The notation’s final rest extends beyond a saved audio limit. Sounding notes fit the shown limits; this choice does not extend them.</p>{/if}
        {#if !preview.sourceFollowAvailable}<p class="quiet">Following the original timing directly is not available in this generation path. You can leave this choice unapproved and keep working with the saved recording.</p>{/if}
        <label class="approval"><input type="checkbox" bind:checked={acknowledged} disabled={!!working || busy || loading}/><span>I approve these timing changes as guidance for {roles}, including any distinct new authoring request listed above.</span></label>
        <button class="primary" onclick={approve} disabled={!canApprove}>{working==='choice'?'Saving timing choice…':`Use this timing for ${roles}`}</button>
        <p class="quiet">Approving continues only the listed saved steps. It does not retime the original recording or establish exact alignment.</p>
      {/if}
      {#if resolutionTrials.length}
        <details class="timing-detail">
          <summary>Precision checks and affected source events</summary>
          <ul>{#each resolutionTrials.slice(0,7) as trial}
            <li><strong>1/{trial.unitDenominator}-note grid</strong>: {trial.message ?? (trial.status==='ready'?'retains the required source events within the saved limits':'cannot retain the required source events within the saved limits')}
              {#if shownFailures(trial).length}<ul>{#each shownFailures(trial) as failure}<li>
                {diagnosticSummary(failure)}.
                {#if failure.sourceFrames}Source frames {failure.sourceFrames.start}–{failure.sourceFrames.end}.{/if}
                {#if Number.isSafeInteger(failure.startStep)} Grid position {failure.startStep}{#if Number.isSafeInteger(failure.endStep)} → {failure.endStep}{/if}.{/if}
                {#if Number.isSafeInteger(failure.previousStartStep)} Previous harmony position {failure.previousStartStep}.{/if}
                {#if Number.isFinite(failure.projectedStartSeconds)} Projected time {seconds(failure.projectedStartSeconds!)}{#if Number.isFinite(failure.projectedEndSeconds)} to {seconds(failure.projectedEndSeconds!)}{/if}.{/if}
              </li>{/each}</ul>{/if}
              {#if remainingFailures(trial)}<p class="quiet">{remainingFailures(trial)} more affected {remainingFailures(trial)===1?'event is':'events are'} counted; only the first three details are shown.</p>{/if}
            </li>
          {/each}</ul>
        </details>
      {/if}
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .timing-choice{display:grid;gap:12px;padding:16px;border:1px solid var(--line);border-radius:10px;min-width:0;background:var(--card-bg);color:var(--text)}
  h4,p{margin:0}h4{font-size:15px;color:var(--text-strong)}p,li{font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{font-size:12px;color:var(--text-subtle)}
  .timing-detail{padding:10px 12px;border:1px solid var(--line);border-radius:8px;min-width:0}.timing-detail>summary{cursor:pointer;font-size:12px;line-height:1.5;color:var(--text-strong)}.timing-detail[open]>summary{margin-bottom:10px}.timing-detail li>ul{margin-top:6px}.timing-detail summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  dl{display:grid;gap:8px;margin:0}dl>div{display:grid;grid-template-columns:minmax(150px,1fr) minmax(0,1fr);gap:10px}dt{font-size:12px;color:var(--text-subtle)}dd{margin:0;font-size:13px;overflow-wrap:anywhere}ul{margin:0;padding-left:20px;display:grid;gap:6px}
  button{justify-self:start;font:inherit;font-size:12px;color:var(--text-strong);background:var(--button-bg);border:1px solid var(--line);border-radius:9px;padding:10px 12px;min-height:44px;max-width:100%;white-space:normal}
  .primary{background:var(--active-bg);border-color:var(--active-border);font-weight:600}button:disabled{opacity:.5}.approval{display:flex;gap:10px;align-items:start;font-size:13px;line-height:1.5}.approval input{margin-top:4px;flex:0 0 auto;accent-color:var(--cyan)}button:focus-visible,input:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  @media(max-width:480px){.timing-choice{padding:12px}dl>div{grid-template-columns:1fr;gap:2px}}
</style>
