<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import {getAudioTransport,capturePlaybackMessage,pauseSketchController,type AudioTransportLease} from './audio-transport.js';
  import 'abcjs/abcjs-audio.css';
  import { onDestroy, onMount, tick } from 'svelte';
  import type { ConversationPassage } from '$lib/control-api';
  import { prepareAndStartIfCurrent } from './playback-guard.js';

  export let passage: ConversationPassage;
  export let originalPassage: ConversationPassage | null = null;
  export let source: 'original' | 'suggestion' = 'suggestion';
  export let status: 'proposed' | 'saved' = 'proposed';
  export let wholeSongComposed = false;
  export let onSourceChange: (value: 'original' | 'suggestion') => void = () => {};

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
  let loopEnabled = false;
  let currentKey = '';
  let readyKey = '';
  let generation = 0;
  let preparationGeneration = 0;
  let actionGeneration = 0;
  let playbackActionPending = false;
  let pendingController: import('abcjs').SynthObjectController | null = null;
  let pendingPlaybackIsStart = false;
  let preparationQueue: Promise<void> = Promise.resolve();
  const cancelledPlaybackStarts = new WeakSet<import('abcjs').SynthObjectController>();
  const playbackId = `conversation-passage-${Math.random().toString(36).slice(2)}`;
  let transportLease:AudioTransportLease|null=null;
  function claimPlayback(){
    if(transportLease?.isCurrent())return true;
    transportLease=getAudioTransport().claim(playbackId,{stop:()=>pausePeerAudio(new CustomEvent('service-road:pause-audio',{detail:{source:'transport'}}))});
    if(!transportLease?.isCurrent()){error=capturePlaybackMessage;publishState();return false;}
    return true;
  }
  function releasePlayback(){transportLease?.release();transportLease=null;}


  $: selectedSource = source === 'original' && originalPassage ? 'original' : 'suggestion';
  $: selectedPassage = selectedSource === 'original' ? originalPassage : passage;
  $: selectedKey = `${selectedSource}:${selectedPassage?.id ?? 'missing'}:${selectedPassage?.contentSha256 ?? ''}`;
  $: plannedDuration = selectedPassage
    ? selectedPassage.barCount * selectedPassage.meter.numerator * 240 / (selectedPassage.meter.denominator * selectedPassage.tempoBpm)
    : 0;
  $: if (selectedPassage && scoreTarget && selectedKey !== currentKey && renderAbc) void showPassage(selectedPassage, selectedKey);

  function formatTime(seconds: number) {
    const value = Math.max(0, Math.floor(seconds));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }

  function changeLoop(event: Event) {
    loopEnabled = (event.currentTarget as HTMLInputElement).checked;
    if (controller && readyKey === currentKey) controller.toggleLoop();
    publishState();
  }

  function pitchName(midi: number | null | undefined) {
    if (midi == null || !Number.isInteger(midi)) return 'rest';
    const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
  }

  function eventPosition(barOffset: number, start16th: number, duration16ths: number) {
    return `bar ${barOffset + 1} · position ${start16th + 1}/16 · ${duration16ths} sixteenths`;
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
        loopEnabled,
        ...(error ? { error } : {}),
        active
      }
    }));
  }

  function showPassage(value: ConversationPassage, key: string) {
    const request = ++generation;
    preparationGeneration += 1;
    currentKey = key;
    readyKey = '';
    loading = false;
    error = '';
    stopAudio();
    active = false;
    activeLabel = `${selectedSource === 'original' ? 'Original' : status === 'proposed' ? 'Suggested' : 'Saved'} passage · ${value.title}`;
    elapsed = 0;
    duration = 0;
    controller = null;
    audioTarget?.replaceChildren();
    publishState();
    void tick().then(() => {
      if (request !== generation || key !== currentKey || !scoreTarget || !renderAbc) return;
      try {
        scoreTarget.replaceChildren();
        renderAbc(scoreTarget, value.abc.text, { add_classes: true, responsive: 'resize' });
      } catch (cause) {
        if (request !== generation || key !== currentKey) return;
        error = cause instanceof Error ? cause.message : String(cause);
        publishState();
      }
    });
  }

  function playSource(value: 'original' | 'suggestion') {
    if (value === 'original' && !originalPassage) return;
    source = value;
    onSourceChange(value);
    void tick().then(() => {
      if (selectedPassage) startPassage(selectedPassage, selectedKey);
    });
  }

  function startSelected() {
    if (!selectedPassage) return;
    if (loading || (playbackActionPending && pendingPlaybackIsStart)) {
      cancelPreparation();
      return;
    }
    if (controller && readyKey === selectedKey && currentKey === selectedKey) {
      void togglePlayback(selectedKey, controller);
      return;
    }
    startPassage(selectedPassage, selectedKey);
  }

  function startPassage(value: ConversationPassage, key: string) {
    if (!playbackLibraryReady || !renderAbc) {
      error = 'The note-sketch audio engine is still loading. Try again in a moment.';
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
    activeLabel = `${selectedSource === 'original' ? 'Original' : status === 'proposed' ? 'Suggested' : 'Saved'} passage · ${value.title}`;
    elapsed = 0;
    duration = 0;
    controller = null;
    audioTarget?.replaceChildren();

    let visual: ReturnType<NonNullable<typeof renderAbc>>[number] | undefined;
    try {
      visual = renderAbc(scoreTarget!, value.abc.text, { add_classes: true, responsive: 'resize' })[0];
      if (!visual) throw new Error('ABCJS did not produce an audition score for this passage.');
    } catch (cause) {
      loading = false;
      error = cause instanceof Error ? cause.message : String(cause);
      publishState();
      releasePlayback();
      return;
    }
    publishState();

    const isCurrent = () => !!transportLease?.isCurrent() && request === preparationGeneration && view === generation && key === currentKey;
    const prepare = async () => {
      if (!isCurrent()) return null;
      const abcjs = abcjsModule;
      if (!abcjs || !isCurrent()) return null;
      const next = new abcjs.synth.SynthController();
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
        onBeat: (beatNumber: number, totalBeats: number, totalTime: number) => {
          if (controller !== next || currentKey !== key) return;
          duration = Math.max(0, totalTime / 1000);
          elapsed = totalBeats > 0 ? Math.max(0, Math.min(duration, duration * beatNumber / totalBeats)) : 0;
          publishState();
        }
      }, { displayPlay: false, displayProgress: false, displayRestart: false, displayWarp: false });
      controller = next;
      const result = await next.setTune(visual!, true, { chordsOff: true });
      if (result.status !== 'created') throw new Error('Audio could not be initialized for this browser.');
      if (loopEnabled) next.toggleLoop();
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

  async function togglePlayback(key = selectedKey, expectedController = controller) {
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
    if (controller && readyKey === currentKey) void togglePlayback(currentKey, controller);
    else if (selectedPassage) startPassage(selectedPassage, selectedKey);
  }

  onMount(() => {
    window.addEventListener('service-road:pause-audio', pausePeerAudio);
    window.addEventListener('service-road:sketch-command', handleSketchCommand);
    publishState();
    let destroyed = false;
    void import('abcjs').then((module) => {
      if (destroyed) return;
      abcjsModule = module;
      renderAbc = module.renderAbc;
      playbackLibraryReady = true;
      if (selectedPassage && scoreTarget) void showPassage(selectedPassage, selectedKey);
    }).catch((cause) => {
      if (destroyed) return;
      error = `The note-sketch audio engine could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`;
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

<section class="conversation-passage" aria-label="Composed passage">
  <header class="passage-heading">
    <div>
      <p class="passage-eyebrow">{status === 'proposed' ? 'Suggested passage' : 'Saved passage'}</p>
      <h4>{passage.title}</h4>
      <p class="passage-meta">{passage.barCount} bars · {passage.key} · {passage.meter.numerator}/{passage.meter.denominator} · {passage.tempoBpm} BPM · {plannedDuration.toFixed(1)} sec</p>
    </div>
    <span class="partial-label">Composed passage · {wholeSongComposed ? 'full song has composed sections' : 'whole song remains outline'}</span>
  </header>

  <div class="playback-controls">
    <label class="loop-control"><input type="checkbox" checked={loopEnabled} onchange={changeLoop} /> Loop this phrase</label>
    {#if originalPassage}
      <button class:chosen={selectedSource === 'original'} onclick={() => playSource('original')}>{selectedSource === 'original' && isPlaying ? 'Playing original' : 'Play original'}</button>
      <button class:chosen={selectedSource === 'suggestion'} onclick={() => playSource('suggestion')}>{selectedSource === 'suggestion' && isPlaying ? 'Playing suggestion' : 'Play suggestion'}</button>
    {:else}
      <button class="play-main" onclick={startSelected} aria-busy={loading}>{loading ? 'Preparing passage…' : isPlaying ? 'Pause passage' : 'Play composed passage'}</button>
    {/if}
    {#if originalPassage && loading}<button onclick={cancelPreparation}>Cancel preparation</button>{:else if originalPassage && selectedPassage && active}<button onclick={() => void togglePlayback()}>{isPlaying ? 'Pause' : 'Resume'}</button>{/if}
    {#if active}<button onclick={stopCurrent} disabled={loading}>Stop</button>{/if}
    <span class="time-readout">{formatTime(elapsed)} / {formatTime(duration || plannedDuration)}</span>
  </div>

  {#if error}<p class="playback-error" role="alert">{error}</p>{/if}
  <div class="score-frame" bind:this={scoreTarget} aria-label="ABC musical passage"></div>
  <div bind:this={audioTarget} class="audio-host" aria-hidden="true"></div>

  <details class="musical-details">
    <summary>Chosen roles, notes & harmony</summary>
    <section>
      <h5>Chosen roles and notes</h5>
      {#each passage.tracks as track (track.id)}
        <details class="track-detail">
          <summary>{track.name} · {track.role}</summary>
          {#if track.events.length}
            <ul>{#each track.events as event (event.eventId)}<li>{event.kind === 'rest' ? 'Rest' : pitchName(event.midi)} · {eventPosition(event.barOffset, event.start16th, event.duration16ths)}</li>{/each}</ul>
          {:else}<p>No note events in this role.</p>{/if}
        </details>
      {/each}
    </section>
    <section>
      <h5>Harmony</h5>
      {#if passage.harmony.length}
        <ul class="harmony-list">{#each passage.harmony as chord (chord.eventId)}<li><strong>{chord.symbol}</strong> · {eventPosition(chord.barOffset, chord.start16th, chord.duration16ths)}{#if chord.voicingMidi.length}<span> · {chord.voicingMidi.map(pitchName).join(' · ')}</span>{/if}</li>{/each}</ul>
      {:else}<p>No separate harmony events were recorded for this passage.</p>{/if}
    </section>
    <SupportDetails label="Support details · passage"><p class="hash-note">Passage source: {passage.abc.format} · content SHA-256 {passage.contentSha256}</p></SupportDetails>
  </details>
  <p class="passage-footnote">A browser note sketch for this passage only · not a rendered preview or saved Take.</p>
</section>

<style>
  .conversation-passage{display:grid;gap:10px;border:1px solid var(--line);background:var(--control-bg);border-radius:12px;padding:14px;min-width:0}.passage-heading{display:flex;justify-content:space-between;align-items:start;gap:12px;flex-wrap:wrap}.passage-eyebrow{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--cyan);margin:0 0 5px}.passage-heading h4{font-size:16px;margin:0;color:var(--text-strong)}.passage-meta{font-size:12px;color:var(--text-subtle);margin:6px 0 0}.partial-label{font-size:12px;line-height:1.4;color:var(--text-subtle);border:1px solid var(--line);border-radius:8px;padding:7px 9px}.playback-controls{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.playback-controls button{font-size:12px;min-height:44px}.playback-controls button.chosen,.playback-controls .play-main{border-color:var(--active-border);background:var(--active-bg)}.time-readout{font-variant-numeric:tabular-nums;font-size:12px;color:var(--text-subtle);margin-left:auto}.playback-error{font-size:12px;color:var(--danger,var(--text));margin:0}.score-frame{min-height:52px;overflow-x:auto;color:var(--text);background:var(--card-bg);border-radius:8px;padding:10px}.audio-host{display:none}.musical-details{border-top:1px solid var(--line);padding-top:8px;font-size:12px}.musical-details section{margin:10px 0}.musical-details h5{font-size:12px;margin:0 0 6px;color:var(--text-strong)}.musical-details ul{margin:6px 0;padding-left:19px}.musical-details li{font-size:12px;line-height:1.5;overflow-wrap:anywhere}.musical-details p{font-size:12px;line-height:1.5}.track-detail{border-top:1px solid var(--line);padding-top:7px;margin-top:7px}.hash-note{color:var(--text-subtle);font-size:10px;overflow-wrap:anywhere}.passage-footnote{font-size:11px;color:var(--text-subtle);margin:0}.conversation-passage button:focus-visible,.conversation-passage summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}.musical-details>summary,.track-detail>summary{min-height:44px;display:flex;align-items:center}
  .loop-control{display:flex;align-items:center;gap:6px;color:var(--text-subtle);font-size:12px}.loop-control input{accent-color:var(--active-border)}
</style>
