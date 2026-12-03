<script lang="ts">
  import {getAudioTransport,capturePlaybackMessage,pauseSketchController,type AudioTransportLease} from './audio-transport.js';
  import 'abcjs/abcjs-audio.css';
  import { onDestroy, onMount, tick } from 'svelte';
  import type { ConnectedSongDraft, ConversationDraft } from '$lib/control-api';
  import { prepareAndStartIfCurrent } from './playback-guard.js';

  export let draft: ConnectedSongDraft;
  export let outline: ConversationDraft | null = null;
  export let revisionId: string;
  export let selectedSectionId: string | null = null;
  export let onSelectSection: (sequenceId: string) => void = () => {};

  type AbcTune = { format: string; text: string; sha256: string };
  type Audition = { id: string; title: string; firstBar: number; barCount: number; tempoBpm: number; abc: AbcTune; kind: 'whole' | 'section' };
  type TimedEvent = { milliseconds?: number };

  let scoreTarget: HTMLElement | null = null;
  let audioTarget: HTMLElement | null = null;
  let abcjsModule: typeof import('abcjs') | null = null;
  let renderAbc: typeof import('abcjs').renderAbc | null = null;
  let controller: import('abcjs').SynthObjectController | null = null;
  let playbackLibraryReady = false;
  let error = '';
  let loading = false;
  let active = false;
  let isPlaying = false;
  let activeLabel = '';
  let elapsed = 0;
  let duration = 0;
  let activeTarget = 'whole';
  let currentKey = '';
  let readyKey = '';
  let generation = 0;
  let preparationGeneration = 0;
  let actionGeneration = 0;
  let playbackActionPending = false;
  let pendingController: import('abcjs').SynthObjectController | null = null;
  let pendingPlaybackIsStart = false;
  let preparationQueue: Promise<void> = Promise.resolve();
  let lastSelectedSectionId = selectedSectionId;
  const cancelledPlaybackStarts = new WeakSet<import('abcjs').SynthObjectController>();
  const playbackId = `connected-song-draft-${Math.random().toString(36).slice(2)}`;
  let transportLease:AudioTransportLease|null=null;
  function claimPlayback(){
    if(transportLease?.isCurrent())return true;
    transportLease=getAudioTransport().claim(playbackId,{stop:()=>pausePeerAudio(new CustomEvent('service-road:pause-audio',{detail:{source:'transport'}}))});
    if(!transportLease?.isCurrent()){error=capturePlaybackMessage;publishState();return false;}
    return true;
  }
  function releasePlayback(){transportLease?.release();transportLease=null;}


  $: orderedOutline = [...(outline?.sequence ?? [])].sort((a, b) => a.order - b.order);
  $: outlineIdentityById = new Map((outline?.sectionIdentities ?? []).map(identity => [identity.id, identity]));
  $: sectionById = new Map(draft.sections.map(section => [section.sequenceId, section]));
  $: sections = orderedOutline.length
    ? orderedOutline.map(item => ({
        sequenceId: item.id,
        order: item.order,
        title: outlineIdentityById.get(item.sectionId)?.name ?? sectionById.get(item.id)?.title ?? 'Untitled section',
        plannedBars: item.approximateBars,
        treatment: item.treatment,
        composed: sectionById.get(item.id) ?? null
      }))
    : draft.sections.map((section, index) => ({
        sequenceId: section.sequenceId,
        order: index + 1,
        title: section.title,
        plannedBars: { min: section.barCount, max: section.barCount },
        treatment: '',
        composed: section
      }));
  $: unwrittenCount = sections.filter(section => !section.composed).length;
  $: activeSection = activeTarget === 'whole' ? null : draft.sections.find(section => section.sequenceId === activeTarget) ?? null;
  $: activeTune = activeTarget === 'whole'
    ? { id: 'whole', title: draft.title, firstBar: 1, barCount: draft.barCount, tempoBpm: draft.sharedBrief.baseTempoBpm, abc: draft.abc, kind: 'whole' as const }
    : activeSection
      ? { id: activeSection.sequenceId, title: activeSection.title, firstBar: activeSection.firstBar, barCount: activeSection.barCount, tempoBpm: activeSection.tempoBpm, abc: activeSection.abc, kind: 'section' as const }
      : null;
  $: tuneKey = activeTune ? `${revisionId}:${draft.contentSha256}:${activeTune.id}:${activeTune.abc.sha256}` : `${revisionId}:${draft.contentSha256}:${activeTarget}:unwritten`;
  $: plannedDuration = activeTune ? durationFor(activeTune) : 0;
  $: if (selectedSectionId !== lastSelectedSectionId) {
    lastSelectedSectionId = selectedSectionId;
    if (selectedSectionId && selectedSectionId !== activeTarget) activeTarget = selectedSectionId;
  }
  $: if (scoreTarget && tuneKey !== currentKey && abcjsModule && renderAbc) void showTune();

  function formatTime(seconds: number) {
    const value = Math.max(0, Math.floor(seconds));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }

  function beatsPerBar() {
    return draft.sharedBrief.meter.numerator * 4 / draft.sharedBrief.meter.denominator;
  }

  function tempoSegments(tune: Audition) {
    if (tune.kind === 'whole') return draft.tempoMap.map(item => ({ bar: item.bar, bpm: item.bpm }));
    const endBar = tune.firstBar + tune.barCount;
    const before = [...draft.tempoMap].filter(item => item.bar <= tune.firstBar).at(-1);
    const local = [{ bar: 1, bpm: before?.bpm ?? tune.tempoBpm }];
    for (const item of draft.tempoMap) {
      if (item.bar > tune.firstBar && item.bar < endBar) local.push({ bar: item.bar - tune.firstBar + 1, bpm: item.bpm });
    }
    return local;
  }

  function durationFor(tune: Audition) {
    if (tune.kind === 'whole') return draft.durationSeconds;
    const beats = tune.barCount * beatsPerBar();
    const segments = tempoSegments(tune);
    return segments.reduce((sum, segment, index) => {
      const startBeat = (segment.bar - 1) * beatsPerBar();
      const endBar = segments[index + 1] ? segments[index + 1].bar - 1 : tune.barCount;
      const endBeat = Math.min(beats, endBar * beatsPerBar());
      return sum + Math.max(0, endBeat - startBeat) * 60 / segment.bpm;
    }, 0);
  }

  function publishState() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('service-road:sketch-state', {
      detail: {
        source: playbackId,
        label: activeLabel,
        playing: isPlaying,
        loading: loading || (playbackActionPending && pendingPlaybackIsStart),
        elapsed,
        duration: duration || plannedDuration,
        ...(error ? { error } : {}),
        active
      }
    }));
  }

  async function showTune() {
    const selected = activeTune;
    const key = tuneKey;
    const request = ++generation;
    preparationGeneration += 1;
    currentKey = key;
    readyKey = '';
    loading = false;
    error = '';
    stopAudio();
    active = false;
    elapsed = 0;
    duration = 0;
    controller = null;
    audioTarget?.replaceChildren();
    scoreTarget?.replaceChildren();
    publishState();
    if (!selected || !scoreTarget || !renderAbc) return;
    await tick();
    if (request !== generation || key !== currentKey) return;
    try {
      renderAbc(scoreTarget, selected.abc.text, { add_classes: true, responsive: 'resize' });
    } catch (cause) {
      if (request !== generation || key !== currentKey) return;
      error = cause instanceof Error ? cause.message : String(cause);
      publishState();
    }
  }

  function chooseWhole() {
    activeTarget = 'whole';
  }

  function chooseSection(sequenceId: string) {
    activeTarget = sequenceId;
    onSelectSection(sequenceId);
  }

  function startSelected() {
    if (!activeTune) return;
    if (loading || (playbackActionPending && pendingPlaybackIsStart)) {
      cancelPreparation();
      return;
    }
    if (controller && readyKey === tuneKey && currentKey === tuneKey) {
      void togglePlayback(tuneKey, controller);
      return;
    }
    startTune(activeTune, tuneKey);
  }

  function startTune(tune: Audition, key: string) {
    if (!playbackLibraryReady || !renderAbc || !abcjsModule) {
      error = 'The symbolic rehearsal engine is still loading. Try again in a moment.';
      publishState();
      return;
    }
    stopAudio();
    if(!claimPlayback())return;
    const request = ++preparationGeneration;
    const view = ++generation;
    currentKey = key;
    readyKey = '';
    error = '';
    loading = true;
    active = true;
    activeLabel = `Connected song draft · ${tune.kind === 'whole' ? 'whole journey' : tune.title}`;
    elapsed = 0;
    duration = durationFor(tune);
    controller = null;
    audioTarget?.replaceChildren();

    let visual: ReturnType<NonNullable<typeof renderAbc>>[number] | undefined;
    try {
      visual = renderAbc(scoreTarget!, tune.abc.text, { add_classes: true, responsive: 'resize' })[0];
      if (!visual) throw new Error('ABCJS did not produce an audition score for this draft.');
    } catch (cause) {
      loading = false;
      error = cause instanceof Error ? cause.message : String(cause);
      publishState();
      releasePlayback();
      return;
    }
    publishState();

    const isCurrent = () => !!transportLease?.isCurrent() && request === preparationGeneration && view === generation && key === currentKey && tuneKey === key;
    const prepare = async () => {
      if (!isCurrent()) return null;
      const next = new abcjsModule!.synth.SynthController();
      next.load(audioTarget!, {
        onStart: () => {
          if (cancelledPlaybackStarts.has(next) || !isCurrent() || readyKey !== key || currentKey !== key) {
            pauseSketchController(next);
            throw new DOMException('Sketch playback cancelled.', 'AbortError');
          }
          isPlaying = true;
          elapsed = 0;
          publishState();
        },
        onFinished: () => {
          if (controller === next && currentKey === key) {
            isPlaying = false;
            releasePlayback();
            elapsed = duration || plannedDuration;
            publishState();
          }
        },
        onEvent: (event: TimedEvent) => {
          if (controller !== next || currentKey !== key) return;
          if (typeof event.milliseconds !== 'number') return;
          elapsed = Math.max(0, Math.min(duration || plannedDuration, event.milliseconds / 1000));
          publishState();
        }
      }, { displayPlay: false, displayProgress: false, displayRestart: false, displayWarp: false });
      controller = next;
      const result = await next.setTune(visual!, true, { chordsOff: true });
      if (result.status !== 'created') throw new Error('Audio could not be initialized for this browser.');
      return next;
    };
    const start = async (ready: import('abcjs').SynthObjectController | null) => {
      if (!ready || !isCurrent()) return;
      readyKey = key;
      loading = false;
      publishState();
      await togglePlayback(key, ready);
    };
    const discard = (ready: import('abcjs').SynthObjectController | null) => {
      ready?.pause();
      if (ready && controller === ready) controller = null;
    };
    const prepareAndPlay = async () => {
      try {
        const started = await prepareAndStartIfCurrent(isCurrent, prepare, start, discard);
        if (started && isCurrent()) loading = false;
      } catch (cause) {
        if (isCurrent()) {
          loading = false;
          error = cause instanceof Error ? cause.message : String(cause);
        }
      } finally {
        if (isCurrent()) {publishState();if(error)releasePlayback();}
      }
    };
    const queued = preparationQueue.then(prepareAndPlay, prepareAndPlay);
    preparationQueue = queued.catch(() => {});
  }

  function cancelPreparation() {
    if (!loading && !(playbackActionPending && pendingPlaybackIsStart)) return;
    preparationGeneration += 1;
    loading = false;
    readyKey = '';
    active = false;
    elapsed = 0;
    stopAudio();
    controller = null;
    audioTarget?.replaceChildren();
    publishState();
  }

  async function togglePlayback(key = tuneKey, expectedController = controller) {
    const current = expectedController;
    if (!current || loading || readyKey !== key || playbackActionPending) return;
    if(isPlaying){pauseSketchController(current);isPlaying=false;releasePlayback();publishState();return;}
    if(!claimPlayback())return;
    const action = ++actionGeneration;
    playbackActionPending = true;
    pendingController = current;
    pendingPlaybackIsStart = !isPlaying;
    if (pendingPlaybackIsStart) {
      active = true;
    }
    publishState();
    try {
      await (current.play() as unknown as Promise<unknown>);
      if (action !== actionGeneration || cancelledPlaybackStarts.has(current)) {
        reconcileCancelledPlayback(current);
        return;
      }
      if (current === controller && key === currentKey && action === actionGeneration) {
        isPlaying = Boolean((current as unknown as { isStarted?: boolean }).isStarted);
      }
    } catch (cause) {
      if(action!==actionGeneration)reconcileCancelledPlayback(current);
      if (current === controller && key === currentKey && action === actionGeneration) error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (action === actionGeneration) {
        if(!isPlaying)releasePlayback();
        playbackActionPending = false;
        pendingController = null;
        pendingPlaybackIsStart = false;
        publishState();
      }
    }
  }

  function reconcileCancelledPlayback(current: import('abcjs').SynthObjectController) {
    pauseSketchController(current);
    cancelledPlaybackStarts.delete(current);
  }

  function stopAudio() {
    releasePlayback();
    const pending=playbackActionPending&&pendingPlaybackIsStart?pendingController:null;
    if(pending){cancelledPlaybackStarts.add(pending);readyKey='';}
    actionGeneration++;
    playbackActionPending=false;pendingController=null;pendingPlaybackIsStart=false;
    isPlaying=false;
    if(controller)pauseSketchController(controller);
    if(pending&&pending!==controller)pauseSketchController(pending);
  }

  function stopCurrent() {
    if (loading || (playbackActionPending && pendingPlaybackIsStart)) {
      cancelPreparation();
      return;
    }
    stopAudio();
    active = false;
    elapsed = 0;
    publishState();
  }

  function pausePeerAudio(event: Event) {
    const source = (event as CustomEvent<{ source?: string }>).detail?.source;
    if (source === playbackId) return;
    preparationGeneration += 1;
      readyKey='';
    stopAudio();
    loading = false;
    active = false;
    elapsed = 0;
    publishState();
  }

  function handleSketchCommand(event: Event) {
    const detail = (event as CustomEvent<{ source?: string; command?: 'toggle' | 'stop' }>).detail;
    if (detail?.source !== playbackId || !active) return;
    if (detail.command === 'stop') {
      stopCurrent();
      return;
    }
    if (detail.command !== 'toggle') return;
    if (loading || (playbackActionPending && pendingPlaybackIsStart)) {
      cancelPreparation();
      return;
    }
    if (controller && readyKey === tuneKey) void togglePlayback(tuneKey, controller);
    else if (activeTune) startTune(activeTune, tuneKey);
  }

  onMount(() => {
    window.addEventListener('service-road:pause-audio', pausePeerAudio);
    window.addEventListener('service-road:sketch-command', handleSketchCommand);
    publishState();
    let destroyed = false;
    void import('abcjs').then(module => {
      if (destroyed) return;
      abcjsModule = module;
      renderAbc = module.renderAbc;
      playbackLibraryReady = true;
      if (activeTune && scoreTarget) void showTune();
    }).catch(cause => {
      if (destroyed) return;
      error = `The symbolic rehearsal engine could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`;
      publishState();
    });
    return () => {
      destroyed = true;
      window.removeEventListener('service-road:pause-audio', pausePeerAudio);
      window.removeEventListener('service-road:sketch-command', handleSketchCommand);
    };
  });

  onDestroy(() => {
    generation += 1;
    preparationGeneration += 1;
    stopAudio();
    loading = false;
    active = false;
    publishState();
  });
</script>

<section class="connected-draft" aria-label="Connected song draft rehearsal">
  <header class="draft-heading">
    <div>
      <p class="eyebrow">Working connected draft · not accepted</p>
      <h3>Your song draft is ready</h3>
      <p class="draft-meta">{draft.title}</p>
      <p class="draft-meta">{draft.sharedBrief.key} · {draft.sharedBrief.meter.numerator}/{draft.sharedBrief.meter.denominator} · {draft.barCount} bars · {formatTime(draft.durationSeconds)} · base {draft.sharedBrief.baseTempoBpm} BPM</p>
    </div>
    <span class="draft-state">Draft · not rendered</span>
  </header>

  <div class="draft-transport">
    <button class:chosen={activeTarget === 'whole'} onclick={chooseWhole} aria-pressed={activeTarget === 'whole'}>Whole journey</button>
    <button class="play-main" onclick={startSelected} disabled={!activeTune} aria-busy={loading}>
      {loading ? 'Preparing rehearsal…' : isPlaying ? 'Pause rehearsal' : activeTarget === 'whole' ? 'Play song draft' : `Play ${activeSection?.title ?? 'selected section'}`}
    </button>
    {#if loading}<button onclick={cancelPreparation}>Cancel preparation</button>{/if}
    {#if active && !loading}<button onclick={() => void togglePlayback()}>{isPlaying ? 'Pause' : 'Resume'}</button><button onclick={stopCurrent}>Stop</button>{/if}
    <span class="time-readout">{formatTime(elapsed)} / {formatTime(duration || plannedDuration)}</span>
  </div>

  {#if error}<p class="playback-error" role="alert">{error}</p>{/if}
  {#if activeTarget !== 'whole' && !activeSection}
    <p class="unwritten-note" role="status">This section is still an outline entry. It has no notes in the connected draft yet.</p>
  {/if}
  <details class="score-details">
    <summary>Symbolic score notation · not rendered guitar audio</summary>
    <div class="score-frame" bind:this={scoreTarget} aria-label={activeTarget === 'whole' ? 'Connected draft score' : `${activeSection?.title ?? 'Section'} score`}></div>
  </details>
  <div bind:this={audioTarget} class="audio-host" aria-hidden="true"></div>

  <details class="section-jumps">
    <summary>Choose a section</summary>
    <nav class="section-jumps-list" aria-label="Connected draft sections">
    {#each sections as section (section.sequenceId)}
      <button class:chosen={activeTarget === section.sequenceId} class:unwritten={!section.composed}
        aria-pressed={activeTarget === section.sequenceId}
        aria-label={`${section.title}, ${section.composed ? `composed bars ${section.composed.firstBar} to ${section.composed.firstBar + section.composed.barCount - 1}` : 'not in this connected draft'}`}
        onclick={() => chooseSection(section.sequenceId)}>
        <span class="section-name">{section.order}. {section.title}</span>
        <span class="section-status">{#if section.composed}Composed · bars {section.composed.firstBar}–{section.composed.firstBar + section.composed.barCount - 1}{:else}Not written · {#if section.plannedBars}{section.plannedBars.min}–{section.plannedBars.max} planned bars{:else}length open{/if}{/if}</span>
      </button>
    {/each}
    </nav>
  </details>
  {#if unwrittenCount}
    <p class="coverage-note">This draft covers {sections.length - unwrittenCount} of {sections.length} outline sections. Missing sections remain unwritten; they are not filled with placeholder notes.</p>
  {:else}
    <p class="coverage-note">All {sections.length} current outline sections have composed note sketches in this connected draft.</p>
  {/if}

  <details class="draft-details">
    <summary>Shared musical brief and handoffs</summary>
    <p><strong>Arc</strong> · {draft.sharedBrief.arc}</p>
    <p><strong>Feel</strong> · {draft.sharedBrief.feltPulse}</p>
    <p><strong>Hook</strong> · {draft.sharedBrief.hookPhraseKey}</p>
    <p><strong>Picked passage</strong> · {sections.find(item => item.sequenceId === draft.sharedBrief.pickedSequenceId)?.title ?? 'not linked to a current outline section'}</p>
    <p><strong>Tempo movement</strong> · {draft.tempoMap.map(item => `${item.bpm} BPM from bar ${item.bar}`).join(' · ')}</p>
    {#if draft.transitions.length}
      <ul>{#each draft.transitions as transition (`${transition.fromSequenceId}:${transition.toSequenceId}`)}
        <li>{sections.find(item => item.sequenceId === transition.fromSequenceId)?.title ?? 'Section'} → {sections.find(item => item.sequenceId === transition.toSequenceId)?.title ?? 'Section'} · bars {transition.firstBar}–{transition.firstBar + transition.barCount - 1}</li>
      {/each}</ul>
    {/if}
    <p class="source-note">Local ABCJS symbolic rehearsal · not rendered guitar audio · revision {revisionId}</p>
  </details>
</section>

<style>
  .connected-draft{display:grid;gap:10px;min-width:0;border:1px solid var(--active-border);background:var(--card-bg);border-radius:12px;padding:15px}.draft-heading{display:flex;align-items:start;justify-content:space-between;gap:12px;flex-wrap:wrap}.eyebrow{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--cyan);margin:0 0 5px}.draft-heading h3{font-size:20px;line-height:1.2;color:var(--text-strong);margin:0}.draft-meta{font-size:12px;color:var(--text-subtle);margin:6px 0 0}.draft-state{font-size:11px;color:var(--text-subtle);border:1px solid var(--line);border-radius:8px;padding:6px 9px}.draft-transport{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.draft-transport button,.section-jumps-list button{min-height:44px}.draft-transport button.chosen,.draft-transport .play-main{border-color:var(--active-border);background:var(--active-bg)}.time-readout{font-variant-numeric:tabular-nums;font-size:12px;color:var(--text-subtle);margin-left:auto}.playback-error{font-size:12px;color:var(--danger,var(--text));margin:0}.unwritten-note,.coverage-note{font-size:12px;line-height:1.45;color:var(--text-subtle);margin:0}.unwritten-note{padding:9px 11px;background:var(--control-bg);border-left:2px solid var(--cyan)}.score-details,.section-jumps{border-top:1px solid var(--line);padding-top:7px;font-size:12px}.score-details>summary,.section-jumps>summary{min-height:44px;display:flex;align-items:center;color:var(--text-strong);font-weight:600}.score-frame{min-height:60px;overflow-x:auto;color:var(--text);background:var(--control-bg);border-radius:8px;padding:10px}.audio-host{display:none}.section-jumps-list{display:flex;gap:8px;overflow-x:auto;padding:2px 1px 6px}.section-jumps-list button{min-height:44px;flex:0 0 auto;min-width:145px;max-width:220px;display:grid;align-content:center;gap:3px;text-align:left}.section-jumps-list button.chosen{background:var(--active-bg);border-color:var(--active-border)}.section-jumps-list button.unwritten{opacity:.78}.section-name{font-size:12px;color:var(--text-strong);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.section-status{font-size:10px;color:var(--text-subtle);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.draft-details{border-top:1px solid var(--line);padding-top:8px;font-size:12px}.draft-details summary{min-height:44px;display:flex;align-items:center;color:var(--text-strong);font-weight:600}.draft-details p,.draft-details li{font-size:12px;line-height:1.45;color:var(--text);overflow-wrap:anywhere}.draft-details ul{padding-left:20px}.source-note{font-size:11px!important;color:var(--text-subtle)!important}.connected-draft button:focus-visible,.connected-draft summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  @media(max-width:560px){.connected-draft{padding:12px}.draft-heading h3{font-size:18px}.time-readout{flex-basis:100%;margin-left:0}}
</style>
