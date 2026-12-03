<script lang="ts">
  import {getAudioTransport,capturePlaybackMessage,type AudioTransportLease} from '../workspace/audio-transport.js';
  import { onMount, tick } from "svelte";
  import type { PlayerTrack } from "./types";

  export let track: PlayerTrack | null = null;
  export let queue: PlayerTrack[] = [];
  export let onselect: (id: string) => void;
  export let playRequest = 0;
  export let onAssetError: (track: PlayerTrack) => void = () => {};
  export let onHeightChange: (height: number) => void = () => {};

  let audio: HTMLAudioElement;
  let playerElement: HTMLDivElement;
  let playing = false;
  let repeat: "off" | "all" | "one" = "off";
  let shuffled = false;
  let elapsed = 0;
  let duration = 0;
  let volume = 1;
  let lastPlayRequest = playRequest;
  let transportLease:AudioTransportLease|null=null;
  let action=0,selectionAction=0,error='';
  let loadedAudio:HTMLAudioElement|null=null,loadedTrackKey='';
  const playbackId=`global-${globalThis.crypto.randomUUID()}`;
  type SketchState = { source: string; label: string; playing: boolean; loading: boolean; elapsed: number; duration: number; active: boolean; error?: string };
  let sketch: SketchState | null = null;

  $: if (audio) audio.volume = volume;
  $: wantedTrackKey=track?`${track.id}:${track.url}`:'';
  $: if (audio && (audio!==loadedAudio||wantedTrackKey!==loadedTrackKey)) { loadedAudio=audio;loadedTrackKey=wantedTrackKey;stopGlobal(false);if(track)audio.src=track.url;else audio.removeAttribute('src');audio.load();elapsed=0;duration=0;playing=false; }
  $: if (playRequest > lastPlayRequest) { lastPlayRequest = playRequest; void startAfterUpdate(); }

  onMount(() => {
    getAudioTransport();
    const observer = new ResizeObserver(() => onHeightChange(Math.ceil(playerElement.getBoundingClientRect().height)));
    observer.observe(playerElement);
    onHeightChange(Math.ceil(playerElement.getBoundingClientRect().height));
    const pauseFromSketch = (event: Event) => {
      const source = (event as CustomEvent<{ source?: string }>).detail?.source;
      if (source === playbackId) return;
      stopGlobal();
    };
    const sketchChanged = (event: Event) => {
      const state = (event as CustomEvent<SketchState>).detail;
      if (!state?.source) return;
      if (state.active) sketch = state;
      else if (sketch?.source === state.source) sketch = null;
    };
    window.addEventListener('service-road:sketch-state', sketchChanged);
    window.addEventListener('service-road:pause-audio', pauseFromSketch);
    return () => {
      stopGlobal();
      observer.disconnect();
      window.removeEventListener('service-road:pause-audio', pauseFromSketch);
      window.removeEventListener('service-road:sketch-state', sketchChanged);
    };
  });

  function stopGlobal(cancelSelection=true) { if(cancelSelection)selectionAction++; action++; audio?.pause(); playing=false; transportLease?.release();transportLease=null; }
  async function startAfterUpdate() {
    const request=++action,selected=track;
    await tick();
    if(request!==action||!audio||!selected||track!==selected)return;
    const target=audio,lease=getAudioTransport().claim(playbackId,{media:target,stop:()=>stopGlobal()});
    if(!lease?.isCurrent()){error=capturePlaybackMessage;return;}
    transportLease=lease;error='';
    try{
      await target.play();
      if(request!==action||track!==selected||!lease.isCurrent()){
        if(!getAudioTransport().ownsMedia(target))target.pause();
        return;
      }
      playing=!target.paused;
    }catch(cause){if(request===action&&lease.isCurrent()){playing=false;error=cause instanceof Error?cause.message:'Playback could not start.';lease.release();if(transportLease===lease)transportLease=null;}}
  }
  function reportAssetError() { stopGlobal(); if (track) onAssetError(track); }
  function toggle() { if (sketch) { window.dispatchEvent(new CustomEvent('service-road:sketch-command', { detail: { source: sketch.source, command: 'toggle' } })); return; } if (!audio || !track) return; if (playing) stopGlobal(); else void startAfterUpdate(); }
  function index() { return track ? queue.findIndex((item) => item.id === track.id) : -1; }
  async function selectAt(position: number, autoplay = false) { const item = queue[position]; if (!item) return; stopGlobal(); const request=selectionAction; onselect(item.id); await tick(); if (audio && autoplay && track?.id===item.id && selectionAction===request) void startAfterUpdate(); }
  function previous() { if (!track || !queue.length) return; if (elapsed > 3) { audio.currentTime = 0; return; } void selectAt(Math.max(0, index() - 1), true); }
  function next() { if (!queue.length) return; const current = index(); if (shuffled) { const choices = queue.filter((item) => item.id !== track?.id); void selectAt(queue.findIndex((item) => item.id === (choices[Math.floor(Math.random() * choices.length)]?.id)), true); return; } if (current + 1 < queue.length) void selectAt(current + 1, true); else if (repeat === "all") void selectAt(0, true); else stopGlobal(); }
  function ended() { if(!audio.ended||!transportLease?.isCurrent())return; transportLease?.release();transportLease=null;playing=false; if (repeat === "one") { audio.currentTime = 0; void startAfterUpdate(); } else next(); }
  function seek(event: Event) { const value = Number((event.currentTarget as HTMLInputElement).value); audio.currentTime = value; elapsed = value; }
  function format(seconds: number) { return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`; }
</script>

<div class="player" bind:this={playerElement}>
  {#if !sketch}<button aria-label="Shuffle" disabled={!!sketch || !queue.length} onclick={() => (shuffled = !shuffled)}>{shuffled ? "Shuffle on" : "Shuffle"}</button>
  <button aria-label="Previous" disabled={!!sketch || !track || !queue.length} onclick={previous}>Previous</button>{/if}
  <button aria-label="Play or pause" disabled={sketch ? false : !track || !queue.length} onclick={toggle}>{sketch?.loading ? "Cancel preparation" : (sketch?.playing ?? playing) ? "Pause" : "Play"}</button>
  {#if !sketch}<button aria-label="Next" disabled={!!sketch || !track || !queue.length} onclick={next}>Next</button>
  <button aria-label="Repeat" disabled={!!sketch || !queue.length} onclick={() => (repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off")}>Repeat: {repeat}</button>{/if}
  <strong>{sketch?.label ?? track?.title ?? "No track loaded"}</strong>
  <span>{format(sketch?.elapsed ?? elapsed)} / {format(sketch?.duration ?? duration)}</span>
  {#if !sketch}<input aria-label="Seek" type="range" min="0" max={duration || 0} step="0.01" value={elapsed} disabled={!!sketch || !track} oninput={seek} />{/if}
  {#if !sketch}<label>Volume <input aria-label="Volume" type="range" min="0" max="1" step="0.01" bind:value={volume} /></label>{:else}<small>Note sketch · seeking unavailable</small>{/if}
  {#if error}<small role="status">{error}</small>{/if}
  <audio bind:this={audio} ontimeupdate={() => (elapsed = audio.currentTime)} onloadedmetadata={() => (duration = audio.duration)} onplay={() => { playing = !audio.paused; }} onpause={() => { if(audio.paused){playing=false;if(!audio.ended){transportLease?.release();transportLease=null;}} }} onended={ended} onerror={reportAssetError}></audio>
</div>

<style>
  .player { position: fixed; z-index: 10; bottom: 0; left: 0; right: 0; display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; padding: 0.75rem 1rem; background: #22222b; color: white; }
  .player input[aria-label="Seek"] { flex: 1 1 12rem; }
  .player audio { display: none; }
  @media (max-width: 700px) { .player { font-size: 0.8rem; } .player strong { max-width: 8rem; overflow: hidden; text-overflow: ellipsis; } }
</style>
