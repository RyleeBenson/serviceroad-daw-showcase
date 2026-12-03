<script lang="ts">
  import type { SongAudioPlanSelection, SongAudioPlanStep, SongConversationAction } from '$lib/control-api';
  import SupportDetails from './SupportDetails.svelte';
  import { audioOutputSummary, audioStepRelationships, compositionMotifBlockerSummary, musicalStepStatus, singleSoundIntentSummary } from './audio-plan-presentation';

  export let action: SongConversationAction;
  export let compact = true;
  export let busy = false;
  export let canContinue = false;
  export let canKeep = false;
  export let selectedStepId = '';
  export let onReview: (stepId: string) => void = () => {};
  export let onContinue: (selection: SongAudioPlanSelection) => void = () => {};
  export let onKeep: (stepId: string) => void = () => {};
  export let onUseSource: (stepId: string) => void = () => {};
  export let onArrange: () => void = () => {};
  let expanded = false;
  let owner = '';
  $: if (owner !== action.id) { owner = action.id; expanded = false; }
  $: steps = action.steps ?? [];
  $: savedCount = steps.filter(step => step.output || step.arrangementResult).length;
  $: active = steps.find(step => step.id === action.activeStepId) ?? steps.find(step => step.status === 'audition_ready' || step.status === 'running') ?? steps[steps.length - 1];
  $: visible = compact && !expanded ? steps.filter(step => step.id === active?.id || step.id === selectedStepId) : steps;

  function status(step: SongAudioPlanStep): string {
    const soundReview = action.sourceSoundReview;
    if (soundReview?.failedStepId === step.id) {
      if (soundReview.preview?.status === 'prepared') return 'Part preview saved';
      if (soundReview.preview?.status === 'running') return 'Preparing part preview';
      if (soundReview.preview?.status === 'ready') return 'Ready to hear in the part';
      if (soundReview.preview?.status === 'outcome_unknown') return 'Check preview progress';
      if (soundReview.preview?.status === 'blocked') return 'Part preview needs attention';
      return 'Hear this sound in the part';
    }
    const soundRecovery = action.sourceSoundRecovery;
    if (soundRecovery && soundRecovery.failedStepId === step.id) {
      if (soundRecovery.candidate?.evaluationKind === 'pitched_gate_recheck') {
        if (soundRecovery.candidate.status === 'prepared') return soundRecovery.candidate.blocker ? 'Sound check waiting' : 'Sound check saved';
        if (soundRecovery.candidate.status === 'running') return 'Checking saved sound';
        if (soundRecovery.candidate.status === 'outcome_unknown') return 'Check saved progress';
        if (soundRecovery.candidate.status === 'ready') return 'Saved sound ready to choose';
        return 'Saved sound needs attention';
      }
      if (soundRecovery.candidate?.status === 'prepared') return soundRecovery.candidate.blocker ? 'Waiting to start' : 'Sound request saved';
      return soundRecovery.candidate?.status === 'running' ? 'Trying another sound' : 'Sound needs attention';
    }
    if (step.accepted || step.status === 'kept') return 'Kept';
    if (step.status === 'draft_saved') return step.arrangementResult && !step.output ? 'Arrangement saved' : step.selectedBy ? 'Selected draft saved' : 'Audition saved';
    if (step.status === 'audition_ready') return 'Ready to hear';
    if (step.status === 'running') return musicalStepStatus(step) ?? 'Creating';
    if (step.status === 'outcome_unknown') return 'Check saved progress';
    if (step.status === 'blocked') return 'Needs attention';
    return step.reinterpretationResult ? 'Editable alternative saved' : step.materialResult ? 'Written part saved' : 'Planned';
  }

</script>

<section class="audio-plan" aria-label="Audio plan and saved auditions">
  <header><h4>{compact ? 'Making your music' : 'Steps and auditions'}</h4><span>{savedCount} of {steps.length} steps saved</span></header>
  <p class="quiet">{action.executionPolicy === 'collaborative' ? 'Listen to each audition and choose the draft to build on.' : 'Each completed draft stays saved as the next part is developed.'} Keep is your optional choice to accept a recording.</p>
  <ol>
    {#each visible as step (step.id)}
      <li class:active={step.id === action.activeStepId} class:selected={step.id === selectedStepId}>
        <div class="step-heading"><strong>{steps.findIndex(item => item.id === step.id) + 1}. {step.label}</strong><span role="status">{status(step)}</span></div>
        {#if step.purpose}<p>{step.purpose}</p>{/if}
        {#if step.generationPurpose === 'instrument_source'}<p class="quiet">Preparing a source sound for sampled performance.</p>{:else if step.generationPurpose === 'musical_candidate'}<p class="quiet">Generating a musical recording to audition and develop.</p>{/if}
        {#each audioStepRelationships(step, steps) as relationship}<p class="quiet">{relationship}</p>{/each}
        {#if step.sourceReviewSelection}
          <SupportDetails label="Support details · chosen sound">
            <p>This sound was chosen by audition. Sound isolation and acoustic attack alignment remain unverified.</p>
            {#if step.sourceReviewDetails?.rootHypothesis}<p>Unconfirmed pitch estimate: MIDI {step.sourceReviewDetails.rootHypothesis.midiNearest}, {step.sourceReviewDetails.rootHypothesis.cents} cents · {step.sourceReviewDetails.rootHypothesis.method}.</p>{/if}
            <p>Source: {step.sourceReviewSelection.source.assetId} · {step.sourceReviewSelection.source.sha256}.</p>
            <p>Saved range: {step.sourceReviewSelection.source.startSample}–{step.sourceReviewSelection.source.endSample} samples at {step.sourceReviewSelection.source.sampleRateHz} Hz.</p>
            <p>Sound choice: {step.sourceReviewSelection.selectionSha256}. Material binding: {step.sourceReviewSelection.bindingId}.</p>
          </SupportDetails>
        {/if}
        {#if step.output}<p class="quiet">{audioOutputSummary(step.output)}</p>{/if}
        {#if step.output && action.sourceSoundRecovery && action.sourceSoundRecovery.originalSource.assetId.toLowerCase() === step.output.assetId.toLowerCase() && action.sourceSoundRecovery.originalSource.sha256 === step.output.sha256}<p class="quiet">Saved for listening. Review this sound before using it for new notes.</p>{/if}
        {#if step.reinterpretationResult && !step.output}<p class="quiet">The editable alternative is saved in this Song. Its generated recording is not saved yet.</p>{/if}
        {#if step.materialResult && !step.output}<p class="quiet">{action.sourceSoundPreviewOutputs?.some(preview=>preview.stepId===step.id) ? 'The written part and its preview are saved. Choose the preview to use this sound for the part.' : 'The written part is saved. Its recording is not saved yet.'}</p>{/if}
        {#if step.output?.sourceKind === 'performed_audio'}<p class="quiet">This part plays saved notes with the chosen sound. Listen for its tone, attack and note endings.</p>{/if}
        {#if step.output?.sourceKind === 'performed_audio' && !step.selectedBy && !step.accepted}<p class="quiet">Use this draft in the Song before choosing Keep.</p>{/if}
        {#if step.selectedBy && !step.accepted}<p class="quiet">{step.selectedBy === 'owner_choice' ? 'You selected this draft for the next step.' : 'Selected under your delegated request.'}</p>{/if}
        {#if step.outputKind === 'one_shot'}<p class="quiet">{singleSoundIntentSummary(step,steps)}</p>{/if}
        {#if step.limitations?.length}<details><summary>How this sound is made</summary>{#each step.limitations as limitation}<p class="quiet">{limitation}</p>{/each}</details>{/if}
        {#if step.blocker}
          {#if compositionMotifBlockerSummary(step.blocker, step.id === action.activeStepId ? action.error?.code : undefined)}
            <p class="warning">{compositionMotifBlockerSummary(step.blocker, step.id === action.activeStepId ? action.error?.code : undefined)}</p>
            <SupportDetails label="Support details · recurring-idea check"><p>{step.blocker}</p></SupportDetails>
          {:else if action.sourceSoundReview?.failedStepId === step.id || action.sourceSoundRecovery?.failedStepId === step.id}<SupportDetails label="Support details · saved sound assessment"><p>Recorded automated assessment, not a listening verdict: {step.blocker}</p></SupportDetails>
          {:else}<p class="warning">{step.blocker}</p>{/if}
        {/if}
        <div class="step-actions">
          {#if step.output}<button onclick={() => onReview(step.id)} aria-pressed={step.id === selectedStepId}>Review recording</button>{/if}
          {#if step.output}<button onclick={() => onUseSource(step.id)} disabled={busy}>Use as audio source</button>{/if}
          {#if step.arrangementResult && !step.output}<button onclick={onArrange}>Hear in the timeline</button>{/if}
          <!-- Keep all eligibility inputs visible to the legacy template compiler.
               A helper closing over action/canContinue leaves the button stale
               when the parent finishes refreshing without changing this step. -->
          {#if canContinue && action.stage === 'awaiting_choice' && step.id === action.activeStepId
            && !!step.actionId && !!step.output && ['audition_ready', 'draft_saved', 'kept'].includes(step.status)}<button class="primary" onclick={() => onContinue({stepId: step.id, actionId: step.actionId!})} disabled={busy}>{step.accepted ? 'Continue with kept recording' : steps[steps.length - 1]?.id === step.id ? 'Select this draft' : 'Use this draft and continue'}</button>{/if}
          {#if step.output && !step.accepted}<button onclick={() => onKeep(step.id)} disabled={!canKeep || busy || step.output.sourceKind === 'performed_audio' && !step.selectedBy}>Keep this recording</button>{/if}
        </div>
      </li>
    {/each}
  </ol>
  {#if compact && steps.length > 1}<button class="show-steps" onclick={() => expanded = !expanded}>{expanded ? 'Show current step' : `Show all ${steps.length} steps`}</button>{/if}
</section>

<style>
  .audio-plan{display:grid;gap:12px;min-width:0;border:1px solid var(--line);border-radius:12px;padding:16px;background:var(--card-bg)}header,.step-heading,.step-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}header,.step-heading{justify-content:space-between}h4,p{margin:0}h4,strong{color:var(--text-strong)}header>span,.step-heading>span,.quiet{font-size:12px;color:var(--text-subtle)}p{font-size:13px;line-height:1.5;overflow-wrap:anywhere}ol{list-style:none;margin:0;padding:0;display:grid;gap:10px}li{display:grid;gap:8px;padding:12px;border:1px solid var(--line);border-radius:9px;min-width:0}li.active,li.selected{border-color:var(--active-border)}.step-heading strong{font-size:14px;overflow-wrap:anywhere}.warning{border-left:2px solid var(--cyan);padding-left:8px}.step-actions:empty{display:none}button{min-height:44px;padding:9px 12px;font:inherit;font-size:12px;border:1px solid var(--line);border-radius:8px;background:var(--button-bg);color:var(--text-strong);cursor:pointer}.primary,button[aria-pressed=true]{background:var(--active-bg);border-color:var(--active-border)}button:disabled{opacity:.5;cursor:not-allowed}button:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}.show-steps{justify-self:start}@media(max-width:480px){.audio-plan{padding:10px}.step-heading{align-items:start}.step-heading strong{flex-basis:100%}}
</style>
