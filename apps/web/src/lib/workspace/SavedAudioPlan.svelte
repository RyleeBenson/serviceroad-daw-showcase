<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import SupportDetails from './SupportDetails.svelte';
  import type { SongAudioPlanDocument, SongConversationAudioOutput, SongPlanAudioMaterialBinding } from '$lib/control-api';
  import { audioOutputSummary, audioStepRelationships, savedAudioPlanSteps, savedAudioRegion } from './audio-plan-presentation';
  import { getAudioTransport, capturePlaybackMessage } from './audio-transport.js';

  export let saved: SongAudioPlanDocument;
  export let materialBindings: SongPlanAudioMaterialBinding[] = [];
  export let busy = false;
  export let onOpen: (id: string) => void = () => {};
  let players: HTMLAudioElement[] = [];
  let playbackError = '';
  let owner = '';
  let excerpt: {player: HTMLAudioElement; endSeconds: number} | null = null;
  $: steps = savedAudioPlanSteps(saved, materialBindings);
  $: playbackOwner = `${saved.planId}:${steps.map(step => `${step.id}:${step.output?.assetId ?? ''}:${step.output?.sha256 ?? ''}:${step.output?.region?.startSample ?? ''}:${step.output?.region?.endSample ?? ''}:${step.output?.performanceScope?.scopeSha256 ?? ''}`).join('|')}`;
  $: if (owner !== playbackOwner) {
    owner = playbackOwner;
    for (const player of players) player?.pause();
    excerpt = null; playbackError = '';
  }
  function beforePlay(event: Event) {
    const player = event.currentTarget as HTMLAudioElement;
    if (getAudioTransport().current?.kind === 'capture') { player.pause(); playbackError = capturePlaybackMessage; return; }
    for (const other of players) if (other && other !== player) other.pause();
    if (excerpt && excerpt.player !== player) excerpt = null;
    playbackError = '';
  }
  async function auditionRegion(index: number, output: SongConversationAudioOutput) {
    const player = players[index], range = savedAudioRegion(output);
    if (!player || !range) return;
    if (getAudioTransport().current?.kind === 'capture') { playbackError = capturePlaybackMessage; return; }
    const key = owner;
    try {
      player.pause(); player.currentTime = range.startSeconds; excerpt = {player, endSeconds: range.endSeconds}; await player.play();
    } catch { if (owner === key) { excerpt = null; playbackError = 'The saved passage could not be played. Try the full recording controls.'; } }
  }
  function limitExcerpt(event: Event) {
    const player = event.currentTarget as HTMLAudioElement;
    if (excerpt?.player === player && player.currentTime >= excerpt.endSeconds) { player.pause(); excerpt = null; }
  }
  onMount(() => { getAudioTransport(); });
  onDestroy(() => { for (const player of players) player?.pause(); });
</script>

<section class="saved-plan" aria-label="Current saved audio plan">
  <header><h3>{saved.plan.title}</h3><button onclick={() => onOpen(saved.planId)} disabled={busy}>Open current audio plan</button></header>
  <p>{saved.plan.summary}</p>
  <p class="quiet">These drafts are saved in the current Song revision. Open the plan to check live progress or continue it.</p>
  <details><summary>Saved steps and recordings</summary>
    <ol>{#each steps as step, index (step.id)}
      {@const region = savedAudioRegion(step.output)}
      <li><strong>{step.label}</strong><p class="quiet">{step.accepted ? 'Kept' : step.arrangementResult ? 'Arrangement saved' : step.output ? step.selectedBy ? 'Selected draft saved' : 'Audition saved' : step.materialResult ? 'Written part saved' : 'Planned'}</p>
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
        {#if step.limitations?.length}<details><summary>How this sound is made</summary>{#each step.limitations as limitation}<p class="quiet">{limitation}</p>{/each}</details>{/if}
        {#if step.output}
          <p class="quiet">{audioOutputSummary(step.output)}</p>
          {#if region?.kind === 'performance_scope'}<button class="primary" onclick={() => auditionRegion(index, step.output!)}>Hear this part</button><p class="quiet">Plays this section at {region.startSeconds.toFixed(2)}–{region.endSeconds.toFixed(2)} seconds. Full recording controls are below.</p>{/if}
          <audio bind:this={players[index]} src={`/control/v1/assets/${encodeURIComponent(step.output.assetId)}/content`} controls preload="none" onplay={beforePlay} ontimeupdate={limitExcerpt} onerror={() => playbackError = 'The saved recording could not be played. Open the plan to check its saved progress.'} aria-label={`Listen to saved ${step.label}`}></audio>
          {#if region?.kind === 'saved_region'}<button onclick={() => auditionRegion(index, step.output!)}>Hear saved passage</button><p class="quiet">{region.startSeconds.toFixed(2)}–{region.endSeconds.toFixed(2)} seconds. The player keeps the full recording.</p>{/if}
        {/if}
      </li>
    {/each}</ol>
  </details>
  {#if playbackError}<p role="alert">{playbackError}</p>{/if}
</section>

<style>
  .primary{background:var(--active-bg);border-color:var(--active-border)}
  .saved-plan{display:grid;gap:10px;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--card-bg);min-width:0}header{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}h3,p{margin:0}h3{font-size:18px;color:var(--text-strong)}p{font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{font-size:12px;color:var(--text-subtle)}ol{display:grid;gap:12px;padding-left:20px}li{padding:6px 0}li strong{font-size:13px;color:var(--text-strong)}audio{width:100%;margin-top:8px}button{min-height:44px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--button-bg);color:var(--text-strong);font:inherit;font-size:12px;cursor:pointer}button:disabled{opacity:.5;cursor:not-allowed}summary{min-height:44px;align-content:center;font-size:13px;cursor:pointer}button:focus-visible,summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
</style>
