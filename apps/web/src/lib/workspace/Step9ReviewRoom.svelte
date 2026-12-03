<script lang="ts">
  import { onMount } from 'svelte';
  import { listTakes } from '$lib/control-api';
  import type { ControlTake } from '$lib/control-api';
  import SongWorkspace from './SongWorkspace.svelte';
  import { STEP8_REVIEW_TARGETS } from './step9-review-targets';

  type ReviewTarget = (typeof STEP8_REVIEW_TARGETS)[number];
  type TargetRead = { state: 'loading' | 'ready' | 'missing' | 'error'; take?: ControlTake; error?: string };

  export let activeDurableTakeId: string | null = null;
  export let playbackError = '';
  export let onPlayDurable: (take: ControlTake) => void = () => {};
  export let onTakesLoaded: (takes: ControlTake[]) => void = () => {};

  let selectedKey: string = STEP8_REVIEW_TARGETS[0].key;
  let reads: Record<string, TargetRead> = Object.fromEntries(STEP8_REVIEW_TARGETS.map((target) => [target.key, { state: 'loading' }]));
  let loadedTakes: ControlTake[] = [];
  let loadSequence = 0;
  let selectedTarget: ReviewTarget = STEP8_REVIEW_TARGETS[0];
  let selectedRead: TargetRead | undefined;

  $: selectedTarget = STEP8_REVIEW_TARGETS.find((target) => target.key === selectedKey) ?? STEP8_REVIEW_TARGETS[0];
  $: selectedRead = reads[selectedTarget.key];

  function errorText(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
  }

  async function loadReviewTakes() {
    const sequence = ++loadSequence;
    loadedTakes = [];
    onTakesLoaded([]);
    reads = Object.fromEntries(STEP8_REVIEW_TARGETS.map((target) => [target.key, { state: 'loading' }]));

    await Promise.all(STEP8_REVIEW_TARGETS.map(async (target) => {
      try {
        const result = await listTakes(target.songId);
        if (sequence !== loadSequence) return;
        const take = result.takes.find((item) => item.id === target.takeId);
        reads = {
          ...reads,
          [target.key]: take
            ? { state: 'ready', take }
            : { state: 'missing', error: 'The expected Step 8 Take was not returned for this exact Song.' }
        };
        if (take) {
          loadedTakes = [...loadedTakes.filter((item) => item.id !== take.id), take];
          onTakesLoaded(loadedTakes);
        }
      } catch (cause) {
        if (sequence !== loadSequence) return;
        reads = { ...reads, [target.key]: { state: 'error', error: errorText(cause) } };
      }
    }));
  }

  function playTake(take: ControlTake) {
    onPlayDurable(take);
  }

  function mergeChildTakes(takes: ControlTake[]) {
    const merged = new Map<string, ControlTake>();
    for (const take of [...loadedTakes, ...takes]) merged.set(take.id, take);
    onTakesLoaded([...merged.values()]);
  }

  function formatDuration(milliseconds: number | null | undefined): string {
    if (!Number.isFinite(milliseconds) || !milliseconds || milliseconds <= 0) return 'Duration not recorded';
    const totalSeconds = Math.round(milliseconds / 1000);
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
  }

  onMount(() => {
    void loadReviewTakes();
    return () => { loadSequence += 1; };
  });
</script>

<section class="review-room" aria-labelledby="review-room-title">
  <header class="review-room-intro">
    <div>
      <p class="review-eyebrow">Step 9 · Human listening</p>
      <h2 id="review-room-title">Two full takes. One careful listen at a time.</h2>
      <p class="review-lede">Review the saved performances, record what you actually hear, then decide whether a Plan proposal is useful. Nothing here starts a render.</p>
    </div>
    <div class="review-guardrail"><span aria-hidden="true">◉</span><span>Source Take, Commit, and Plan lineage stay attached to every review.</span></div>
  </header>

  <div class="review-targets" aria-label="The two Step 8 acceptance Takes">
    {#each STEP8_REVIEW_TARGETS as target (target.key)}
      {@const read = reads[target.key]}
      <article class:active={selectedKey === target.key} class="review-target">
        <button class="target-select" aria-pressed={selectedKey === target.key} onclick={() => selectedKey = target.key}>
          <span class="target-kicker">{target.direction} · Step 8 source</span>
          <span class="target-title">{target.title}</span>
          <span class="target-cue">{target.cue}</span>
        </button>
        {#if read?.state === 'loading'}
          <p class="target-status" role="status">Reading the saved Take and review state…</p>
        {:else if read?.take}
          <dl class="target-facts">
            <div><dt>Take</dt><dd>{read.take.name}</dd></div>
            <div><dt>Source Plan</dt><dd>Revision {read.take.sourcePlan?.revisionNumber ?? 'not recorded'}</dd></div>
            <div><dt>Runtime</dt><dd>{formatDuration(read.take.generation.audioDurationMs ?? read.take.audio.durationMs)}</dd></div>
            <div><dt>Listening notes</dt><dd>{read.take.evaluation ? 'Saved' : 'Not recorded'}</dd></div>
          </dl>
          <div class="target-actions">
            <button class="listen-button" onclick={() => playTake(read.take!)}>{activeDurableTakeId === read.take.id ? 'Play again' : 'Play saved WAV'}</button>
            <button class="open-review" onclick={() => selectedKey = target.key}>{selectedKey === target.key ? 'Review open below' : 'Open review'}</button>
          </div>
        {:else}
          <p class="target-status error" role={read?.state === 'error' ? 'alert' : 'status'}>
            {read?.state === 'error' ? `Saved Take could not be read: ${read.error}` : read?.error ?? 'Saved Take unavailable.'}
          </p>
          <button class="retry-button" onclick={() => void loadReviewTakes()}>Reload this review room</button>
        {/if}
      </article>
    {/each}
  </div>

  {#if selectedRead?.take}
    <section class="active-listen" aria-label={`Reviewing ${selectedTarget.title}`}>
      <div class="active-listen-heading">
        <div><p class="review-eyebrow">Now reviewing</p><h3>{selectedTarget.title}</h3></div>
        <span>{selectedRead.take.generation.status} · {formatDuration(selectedRead.take.generation.audioDurationMs ?? selectedRead.take.audio.durationMs)}</span>
      </div>
      <p>{selectedTarget.cue} These are listening prompts, not a questionnaire. Section labels below are semantic Plan references, not audio timestamps.</p>
      {#key selectedTarget.key}
        <SongWorkspace
          reviewRoom={true}
          reviewProjectId={selectedTarget.projectId}
          reviewSongId={selectedTarget.songId}
          reviewTakeId={selectedTarget.takeId}
          tracks={[]}
          activeTrack={null}
          {activeDurableTakeId}
          {playbackError}
          onPlay={() => {}}
          {onPlayDurable}
          onTakesLoaded={mergeChildTakes}
        />
      {/key}
    </section>
  {:else if selectedRead?.state === 'loading'}
    <section class="active-listen loading-state" role="status">Loading the selected Step 8 Take…</section>
  {:else if selectedRead?.state === 'error' || selectedRead?.state === 'missing'}
    <section class="active-listen loading-state" role="status">The exact configured Take could not be resolved. Reload after the control-plane read path is available; no substitute Take will be opened.</section>
  {:else}
    <section class="active-listen loading-state" role="status">Select one of the two Step 8 Takes above to open its review.</section>
  {/if}

  {#if playbackError}<p class="room-error" role="alert">{playbackError}</p>{/if}
  <button class="room-reload" onclick={() => void loadReviewTakes()}>Reload both saved Takes</button>
</section>

<style>
  .review-room { display: grid; gap: 20px; padding: 8px 0 30px; color: var(--text, #f4f1eb); }
  .review-room-intro { display: flex; align-items: end; justify-content: space-between; gap: 22px; }
  .review-eyebrow { color: var(--muted, #9aa9b6); font-size: 10px; font-weight: 800; letter-spacing: .16em; margin: 0 0 8px; text-transform: uppercase; }
  .review-room-intro h2 { color: var(--text-strong, #fff); font-size: clamp(28px, 3.3vw, 44px); letter-spacing: -.05em; line-height: 1.02; margin: 0; max-width: 780px; }
  .review-lede { color: var(--text-subtle, #a6b0bb); font-size: 13px; line-height: 1.6; margin: 12px 0 0; max-width: 720px; }
  .review-guardrail { align-items: center; background: #16221f; border: 1px solid #29463d; border-radius: 14px; color: #acd7c5; display: flex; flex: 0 1 300px; font-size: 11px; gap: 10px; line-height: 1.5; padding: 12px 14px; }
  .review-guardrail span:first-child { font-size: 18px; }
  .review-targets { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .review-target { background: var(--panel-bg, #171e28); border: 1px solid var(--line, #303b47); border-radius: 18px; display: grid; gap: 13px; min-width: 0; padding: 17px; transition: border-color .15s, background .15s; }
  .review-target.active { background: #1c2834; border-color: #8ba8bd; box-shadow: inset 0 0 0 1px #8ba8bd44; }
  .target-select { background: transparent; border: 0; border-radius: 10px; color: inherit; display: grid; gap: 6px; padding: 0; text-align: left; }
  .target-select:hover { border-color: transparent; }
  .target-kicker { color: #93adbf; font-size: 9px; font-weight: 800; letter-spacing: .13em; text-transform: uppercase; }
  .target-title { color: var(--text-strong, #fff); font-size: 23px; font-weight: 780; letter-spacing: -.035em; }
  .target-cue { color: var(--text-subtle, #a6b0bb); font-size: 11px; line-height: 1.5; max-width: 640px; }
  .target-facts { border-top: 1px solid var(--line, #303b47); display: grid; gap: 8px 14px; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0; padding-top: 12px; }
  .target-facts div { min-width: 0; }
  .target-facts dt { color: var(--muted, #9aa9b6); font-size: 9px; letter-spacing: .08em; text-transform: uppercase; }
  .target-facts dd { color: var(--text, #f4f1eb); font-size: 11px; margin: 2px 0 0; overflow-wrap: anywhere; }
  .target-status { color: var(--text-subtle, #a6b0bb); font-size: 11px; margin: 0; }
  .target-status.error, .room-error { color: #e8968d; }
  .target-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .target-actions button, .retry-button, .room-reload { background: var(--button-bg, #202632); border: 1px solid var(--line, #303b47); border-radius: 999px; color: var(--text, #f4f1eb); cursor: pointer; font: inherit; font-size: 10px; font-weight: 750; padding: 8px 12px; }
  .target-actions .listen-button, .target-actions .open-review { background: var(--active-bg, #293b4a); border-color: var(--active-border, #58758c); color: var(--text-strong, #fff); }
  .retry-button { justify-self: start; }
  .active-listen { background: #121923; border: 1px solid #2a3542; border-radius: 18px; display: grid; gap: 12px; min-width: 0; padding: 18px; }
  .active-listen-heading { align-items: center; border-bottom: 1px solid #2a3542; display: flex; justify-content: space-between; gap: 12px; padding-bottom: 12px; }
  .active-listen-heading h3 { color: var(--text-strong, #fff); font-size: 20px; letter-spacing: -.03em; margin: 0; }
  .active-listen-heading > span { color: #aab7c3; font-size: 10px; }
  .active-listen > p { color: var(--text-subtle, #a6b0bb); font-size: 11px; line-height: 1.5; margin: 0; }
  .loading-state { color: var(--text-subtle, #a6b0bb); font-size: 12px; }
  .room-reload { justify-self: start; }
  @media (max-width: 900px) { .review-room-intro { align-items: start; flex-direction: column; } .review-guardrail { flex-basis: auto; } }
  @media (max-width: 680px) { .review-targets { grid-template-columns: 1fr; } .active-listen-heading { align-items: start; flex-direction: column; } }
</style>
