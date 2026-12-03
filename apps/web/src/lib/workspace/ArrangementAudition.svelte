<script lang="ts">
  import {scheduleArrangementEnvelope} from './arrangement-envelope.js';
  import {createArrangementBalance} from './arrangement-balance.js';
  import {getAudioTransport,capturePlaybackMessage,type AudioTransportLease} from './audio-transport.js';
  import { onDestroy } from 'svelte';
  import type { ArrangementClip, ArrangementDocument, ArrangementTrack } from '$lib/control-api';

  /** A verified Song Asset location plus the decoder evidence recorded for it. */
  type ArrangementAuditionAsset = {
    url: string;
    sha256: string;
    contentType: string;
    sampleRateHz: number;
    sampleCount: number;
    byteCount?: number;
    channels?: number | null;
  };

  type ArrangementFrameRange = { startFrame: number; endFrame: number };

  export let compact = false;
  export let arrangement: ArrangementDocument | null = null;
  export let assets: Record<string, ArrangementAuditionAsset> = {};
  export let onPlayheadFrame: ((frame: number) => void) | null = null;
  export let onSelectedRangeChange: ((range: ArrangementFrameRange) => void) | null = null;

  const MAX_ACTIVE_CLIPS = 512;
  const MAX_UNIQUE_SOURCES = 64;
  const MAX_DECODED_BYTES = 512 * 1024 * 1024;

  const playbackId=`arrangement-${globalThis.crypto.randomUUID()}`;
  let transportLease:AudioTransportLease|null=null;
  let audioContext: AudioContext | null = null;
  let sourceNodes: AudioBufferSourceNode[] = [];
  let scheduledGraphNodes: AudioNode[] = [];
  let decodedAssets = new Map<string, AudioBuffer>();
  let activeAbortController: AbortController | null = null;
  let animationFrame = 0;
  let requestId = 0;
  let scheduledAtContextTime = 0;
  let scheduledFromFrame = 0;
  let currentFrame = 0;
  let rangeStartFrame = 0;
  let rangeEndFrame = 0;
  let loading = false;
  let playing = false;
  let message = '';
  let errorMessage = '';
  let observedDocumentKey = '';
  let observedAssetsKey = '';

  $: documentKey = arrangement ? JSON.stringify(arrangement) : '';
  $: assetsKey = JSON.stringify(Object.entries(assets).sort(([left], [right]) => left.localeCompare(right)));
  $: timelineEndFrame = getTimelineEndFrame(arrangement);
  $: audibleClips = getAudibleClips(arrangement);
  $: activeTrackIds = new Set(audibleClips.map(({ track }) => track.id.toLowerCase()));

  $: if (documentKey !== observedDocumentKey) {
    observedDocumentKey = documentKey;
    stopPlayback(true);
    currentFrame = 0;
    rangeStartFrame = 0;
    rangeEndFrame = timelineEndFrame;
    decodedAssets.clear();
    message = arrangement ? 'Ready to audition the saved arrangement clips.' : '';
    errorMessage = '';
    reportPlayhead(0);
  }

  $: if (assetsKey !== observedAssetsKey) {
    observedAssetsKey = assetsKey;
    stopPlayback(true);
    decodedAssets.clear();
  }

  function lower(value: string): string {
    return value.toLowerCase();
  }

  function getTimelineEndFrame(document: ArrangementDocument | null): number {
    if (!document || !Number.isSafeInteger(document.renderSampleRateHz) || document.renderSampleRateHz < 1) return 0;
    const tracks = new Map(document.tracks.map((track) => [lower(track.id), track]));
    let last = 0;
    for (const clip of document.clips) {
      const track = tracks.get(lower(clip.trackId));
      if (!track || !validClip(clip)) continue;
      last = Math.max(last, clip.timelineStartFrame + clipDurationFrames(clip, document.renderSampleRateHz));
    }
    return Number.isSafeInteger(last) ? last : 0;
  }

  function validClip(clip: ArrangementClip): boolean {
    return Number.isSafeInteger(clip.timelineStartFrame)
      && clip.timelineStartFrame >= 0
      && Number.isSafeInteger(clip.source.startSample)
      && Number.isSafeInteger(clip.source.endSample)
      && clip.source.startSample >= 0
      && clip.source.endSample > clip.source.startSample
      && Number.isSafeInteger(clip.source.sampleRateHz)
      && clip.source.sampleRateHz > 0
      && clip.playbackRate === 1;
  }

  function roundedFrameAtSample(sample: number, outputRate: number, sourceRate: number): number {
    if (!Number.isSafeInteger(sample) || !Number.isSafeInteger(outputRate) || !Number.isSafeInteger(sourceRate)
      || sample < 0 || outputRate < 1 || sourceRate < 1) return 0;
    const frame = (BigInt(sample) * BigInt(outputRate) + BigInt(Math.floor(sourceRate / 2))) / BigInt(sourceRate);
    return frame <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(frame) : 0;
  }

  function clipDurationFrames(clip: ArrangementClip, outputRate: number): number {
    return roundedFrameAtSample(clip.source.endSample, outputRate, clip.source.sampleRateHz)
      - roundedFrameAtSample(clip.source.startSample, outputRate, clip.source.sampleRateHz);
  }

  function getAudibleClips(document: ArrangementDocument | null): Array<{ clip: ArrangementClip; track: ArrangementTrack }> {
    if (!document) return [];
    const tracks = new Map(document.tracks.map((track) => [lower(track.id), track]));
    const soloMode = document.tracks.some((track) => track.solo);
    const soloTrackIds = new Set(document.tracks.filter((track) => track.solo && !track.muted).map((track) => lower(track.id)));
    return document.clips.flatMap((clip) => {
      const track = tracks.get(lower(clip.trackId));
      if (!track || !validClip(clip) || clip.muted || track.muted) return [];
      if (soloMode && !soloTrackIds.has(lower(track.id))) return [];
      return [{ clip, track }];
    });
  }

  function assetFor(assetId: string): ArrangementAuditionAsset | undefined {
    const key = lower(assetId);
    const found = Object.entries(assets).find(([id]) => lower(id) === key);
    return found?.[1];
  }

  function assetCacheKey(assetId: string, asset: ArrangementAuditionAsset): string {
    return `${lower(assetId)}:${lower(asset.sha256)}:${asset.url}:${asset.sampleRateHz}:${asset.sampleCount}`;
  }

  function createAudioContext(): AudioContext {
    if (audioContext && audioContext.state !== 'closed') return audioContext;
    const Context = window.AudioContext;
    if (!Context) throw new Error('This browser does not provide the Web Audio API needed for synchronized playback.');
    audioContext = new Context();
    return audioContext;
  }

  function hexDigest(bytes: ArrayBuffer): Promise<string> {
    if (!globalThis.crypto?.subtle) throw new Error('Secure SHA-256 verification is unavailable in this browser context.');
    return crypto.subtle.digest('SHA-256', bytes).then((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    );
  }

  function assertAssetMatchesClip(assetId: string, asset: ArrangementAuditionAsset, clip: ArrangementClip): void {
    if (!asset.url) throw new Error(`Audio URL is missing for source Asset ${assetId}.`);
    if (!/^audio\//i.test(asset.contentType)) throw new Error(`Asset ${assetId} is not identified as audio.`);
    if (!/^[a-f0-9]{64}$/i.test(asset.sha256) || lower(asset.sha256) !== lower(clip.source.sha256)) {
      throw new Error(`Saved SHA-256 evidence for Asset ${assetId} does not match this Plan clip.`);
    }
    if (!Number.isSafeInteger(asset.sampleRateHz) || asset.sampleRateHz !== clip.source.sampleRateHz) {
      throw new Error(`Saved sample rate for Asset ${assetId} does not match this Plan clip.`);
    }
    if (!Number.isSafeInteger(asset.sampleCount) || asset.sampleCount < 1 || clip.source.endSample > asset.sampleCount) {
      throw new Error(`Clip sample bounds exceed the exact decoded frame count recorded for Asset ${assetId}.`);
    }
  }

  async function decodeAsset(assetId: string, asset: ArrangementAuditionAsset, signal: AbortSignal): Promise<AudioBuffer> {
    const key = assetCacheKey(assetId, asset);
    const cached = decodedAssets.get(key);
    if (cached) return cached;
    if (asset.byteCount !== undefined && (!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > MAX_DECODED_BYTES)) {
      throw new Error(`Asset ${assetId} exceeds the bounded browser audition input size.`);
    }
    const response = await fetch(asset.url, { credentials: 'same-origin', signal });
    if (!response.ok) throw new Error(`Asset ${assetId} could not be fetched (HTTP ${response.status}).`);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_DECODED_BYTES) throw new Error(`Downloaded Asset ${assetId} exceeds the bounded browser audition input size.`);
    if (signal.aborted) throw new DOMException('Playback loading was cancelled.', 'AbortError');
    const actualHash = await hexDigest(bytes);
    if (lower(actualHash) !== lower(asset.sha256)) throw new Error(`Downloaded audio for Asset ${assetId} failed SHA-256 verification.`);
    const context = createAudioContext();
    const buffer = await context.decodeAudioData(bytes.slice(0));
    if (signal.aborted) throw new DOMException('Playback loading was cancelled.', 'AbortError');
    const expectedSeconds = asset.sampleCount / asset.sampleRateHz;
    const actualSeconds = buffer.length / buffer.sampleRate;
    const durationTolerance = Math.max(0.002, 2 / asset.sampleRateHz);
    if (Math.abs(actualSeconds - expectedSeconds) > durationTolerance) {
      throw new Error(`Browser decode length for Asset ${assetId} differs from its saved exact frame count; playback was stopped.`);
    }
    const decodedBytes = buffer.length * buffer.numberOfChannels * 4;
    const cachedBytes = [...decodedAssets.values()].reduce((sum, item) => sum + item.length * item.numberOfChannels * 4, 0);
    if (cachedBytes + decodedBytes > MAX_DECODED_BYTES) throw new Error('Decoded audition sources exceed the 512 MiB browser memory limit.');
    decodedAssets.set(key, buffer);
    return buffer;
  }

  function activeSourceSpecs(): Map<string, { asset: ArrangementAuditionAsset; clip: ArrangementClip }> {
    const specs = new Map<string, { asset: ArrangementAuditionAsset; clip: ArrangementClip }>();
    for (const { clip } of audibleClips) {
      const id = lower(clip.source.assetId);
      const asset = assetFor(clip.source.assetId);
      if (!asset) throw new Error(`No audio URL and decode record was supplied for Asset ${clip.source.assetId}.`);
      assertAssetMatchesClip(clip.source.assetId, asset, clip);
      if (!specs.has(id)) specs.set(id, { asset, clip });
    }
    if (specs.size > MAX_UNIQUE_SOURCES) throw new Error(`Audition is limited to ${MAX_UNIQUE_SOURCES} unique source Assets at a time.`);
    if (audibleClips.length > MAX_ACTIVE_CLIPS) throw new Error(`Audition is limited to ${MAX_ACTIVE_CLIPS} active clips at a time.`);
    const estimatedBytes = [...specs.values()].reduce((sum, { asset }) => {
      // Stereo float32 is a safe upper estimate after Web Audio resamples a source.
      return sum + (asset.sampleCount / asset.sampleRateHz) * createAudioContext().sampleRate * 2 * 4;
    }, 0);
    if (estimatedBytes > MAX_DECODED_BYTES) throw new Error('These sources would exceed the 512 MiB audition decode limit. Select a smaller arrangement range or fewer sources.');
    return specs;
  }

  function reportPlayhead(frame: number): void {
    const safeFrame = Number.isSafeInteger(frame) && frame >= 0 ? frame : 0;
    onPlayheadFrame?.(safeFrame);
  }

  function updatePlayhead(): void {
    if (!playing || !audioContext || audioContext.state === 'closed') return;
    const elapsed = Math.max(0, audioContext.currentTime - scheduledAtContextTime);
    const next = Math.min(rangeEndFrame, scheduledFromFrame + Math.floor(elapsed * (arrangement?.renderSampleRateHz ?? 1)));
    currentFrame = next;
    reportPlayhead(next);
    if (next >= rangeEndFrame) {
      stopPlayback(false);
      currentFrame = rangeEndFrame;
      reportPlayhead(currentFrame);
      message = `Reached the selected range end at frame ${rangeEndFrame.toLocaleString()}.`;
      return;
    }
    animationFrame = requestAnimationFrame(updatePlayhead);
  }

  function disconnectScheduledSources(): void {
    for (const source of sourceNodes) {
      try { source.stop(); } catch { /* A source can already have ended. */ }
      try { source.disconnect(); } catch { /* Disconnect is safe to repeat. */ }
    }
    sourceNodes = [];
    for (const node of scheduledGraphNodes) {
      try { node.disconnect(); } catch { /* Disconnect is safe to repeat. */ }
    }
    scheduledGraphNodes = [];
  }

  function stopPlayback(cancelLoading: boolean): void {
    transportLease?.release();transportLease=null;
    if (cancelLoading) {
      requestId++;
      activeAbortController?.abort();
      activeAbortController = null;
      loading = false;
    }
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    disconnectScheduledSources();
    playing = false;
  }

  function scheduleFromFrame(startFrame: number): void {
    if (!audioContext || !arrangement) return;
    disconnectScheduledSources();
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    const rate = arrangement.renderSampleRateHz;
    const clampedStart = Math.max(rangeStartFrame, Math.min(rangeEndFrame, Math.floor(startFrame)));
    const launchAt = audioContext.currentTime + 0.04;
    scheduledAtContextTime = launchAt;
    scheduledFromFrame = clampedStart;
    currentFrame = clampedStart;
    reportPlayhead(clampedStart);
    playing = true;

    try {
      for (const { clip, track } of audibleClips) {
        const asset = assetFor(clip.source.assetId);
        const buffer = asset ? decodedAssets.get(assetCacheKey(clip.source.assetId, asset)) : undefined;
        if (!buffer) continue;
        const duration = clipDurationFrames(clip, rate);
        const clipEnd = clip.timelineStartFrame + duration;
        const effectiveStart = Math.max(clip.timelineStartFrame, clampedStart, rangeStartFrame);
        const effectiveEnd = Math.min(clipEnd, rangeEndFrame);
        if (duration < 1 || effectiveEnd <= effectiveStart) continue;

        const startSampleFrame = roundedFrameAtSample(clip.source.startSample, rate, clip.source.sampleRateHz);
        const offsetFrames = effectiveStart - clip.timelineStartFrame;
        const sourceOffsetSeconds = (startSampleFrame + offsetFrames) / rate;
        const segmentDurationSeconds = (effectiveEnd - effectiveStart) / rate;
        const when = launchAt + (effectiveStart - clampedStart) / rate;
        const source = audioContext.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.setValueAtTime(1, when);
        const gain = audioContext.createGain();
        const gainDb = clip.gainDb + track.gainDb;
        const baseGain = Math.pow(10, gainDb / 20);
        scheduleArrangementEnvelope(gain, clip, {baseGain, effectiveStart, clipDuration:duration, when, sampleRateHz:rate, rangeEndFrame});
        const balance = createArrangementBalance(audioContext, buffer.numberOfChannels, clip.pan, track.pan, when);
        source.connect(gain);
        gain.connect(balance.input);
        balance.output.connect(audioContext.destination);
        sourceNodes.push(source);
        scheduledGraphNodes.push(source, gain, ...balance.nodes);
        source.start(when, sourceOffsetSeconds, segmentDurationSeconds);
      }
    } catch (cause) {
      stopPlayback(false);
      currentFrame = clampedStart;
      reportPlayhead(currentFrame);
      errorMessage = cause instanceof Error ? cause.message : String(cause);
      message = '';
      return;
    }
    message = `Playing ${audibleClips.length} unmuted clip${audibleClips.length === 1 ? '' : 's'} together on one audio clock.`;
    animationFrame = requestAnimationFrame(updatePlayhead);
  }

  async function play(): Promise<void> {
    if (loading || playing || !arrangement) return;
    errorMessage = '';
    const lease=getAudioTransport().claim(playbackId,{stop});
    if(!lease?.isCurrent()){errorMessage=capturePlaybackMessage;return;}
    transportLease=lease;
    const thisRequest = ++requestId;
    const controller = new AbortController();
    activeAbortController = controller;
    loading = true;
    message = 'Verifying and decoding active source audio…';
    try {
      const context = createAudioContext();
      // Resume directly from the user gesture before waiting for network reads.
      const resumePromise = context.resume();
      void resumePromise.catch(() => {});
      const specs = activeSourceSpecs();
      for (const [assetId, { asset, clip }] of specs) {
        if (thisRequest !== requestId || controller.signal.aborted || !lease.isCurrent()) return;
        assertAssetMatchesClip(assetId, asset, clip);
        await decodeAsset(assetId, asset, controller.signal);
      }
      await resumePromise;
      if (thisRequest !== requestId || controller.signal.aborted || !lease.isCurrent()) return;
      if (context.state !== 'running') throw new Error('The browser audio context is not running. Press Play again to resume it.');
      if (rangeEndFrame <= rangeStartFrame) throw new Error('Choose a selected range with at least one timeline frame.');
      if (!audibleClips.length) throw new Error('There are no audible clips. Unmute a clip or track, or clear Solo on a muted track.');
      const selectedStart = currentFrame < rangeStartFrame || currentFrame >= rangeEndFrame ? rangeStartFrame : currentFrame;
      loading = false;
      activeAbortController = null;
      scheduleFromFrame(selectedStart);
    } catch (cause) {
      if (thisRequest === requestId && !(cause instanceof DOMException && cause.name === 'AbortError')) {
        errorMessage = cause instanceof Error ? cause.message : String(cause);
        message = '';
        lease.release();if(transportLease===lease)transportLease=null;
      }
    } finally {
      if (thisRequest === requestId) {
        loading = false;
        activeAbortController = null;
      }
    }
  }

  function stop(): void {
    if (playing && audioContext) {
      const elapsed = Math.max(0, audioContext.currentTime - scheduledAtContextTime);
      currentFrame = Math.min(rangeEndFrame, scheduledFromFrame + Math.floor(elapsed * (arrangement?.renderSampleRateHz ?? 1)));
      reportPlayhead(currentFrame);
    }
    stopPlayback(true);
    if (arrangement) message = `Stopped at timeline frame ${currentFrame.toLocaleString()}.`;
  }

  function seek(value: string | number): void {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isSafeInteger(parsed)) return;
    const next = Math.max(0, Math.min(timelineEndFrame, parsed));
    currentFrame = next;
    reportPlayhead(next);
    if (playing) scheduleFromFrame(next);
    else message = `Playhead at timeline frame ${next.toLocaleString()}.`;
  }

  function updateRangeStart(value: string): void {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || timelineEndFrame < 1) return;
    rangeStartFrame = Math.max(0, Math.min(rangeEndFrame - 1, parsed));
    notifyRange();
    if (currentFrame < rangeStartFrame) {
      currentFrame = rangeStartFrame;
      reportPlayhead(currentFrame);
    }
    if (playing) scheduleFromFrame(currentFrame);
  }

  function updateRangeEnd(value: string): void {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || timelineEndFrame < 1) return;
    rangeEndFrame = Math.max(rangeStartFrame + 1, Math.min(timelineEndFrame, parsed));
    notifyRange();
    if (currentFrame > rangeEndFrame) {
      currentFrame = rangeStartFrame;
      reportPlayhead(currentFrame);
    }
    if (playing) scheduleFromFrame(currentFrame);
  }

  function setRangeStartAtPlayhead(): void {
    updateRangeStart(String(Math.floor(currentFrame)));
  }

  function setRangeEndAtPlayhead(): void {
    updateRangeEnd(String(Math.floor(currentFrame)));
  }

  function useFullRange(): void {
    rangeStartFrame = 0;
    rangeEndFrame = timelineEndFrame;
    notifyRange();
    if (currentFrame > rangeEndFrame) seek(0);
    if (playing) scheduleFromFrame(currentFrame);
  }

  function notifyRange(): void {
    onSelectedRangeChange?.({ startFrame: rangeStartFrame, endFrame: rangeEndFrame });
  }

  function rangeStyle(): string {
    if (timelineEndFrame < 1) return 'left:0%;width:0%';
    const left = (rangeStartFrame / timelineEndFrame) * 100;
    const width = ((rangeEndFrame - rangeStartFrame) / timelineEndFrame) * 100;
    return `left:${left}%;width:${width}%`;
  }

  function clipStyle(clip: ArrangementClip): string {
    if (!arrangement || timelineEndFrame < 1) return 'left:0%;width:0%';
    const widthFrames = clipDurationFrames(clip, arrangement.renderSampleRateHz);
    const left = (clip.timelineStartFrame / timelineEndFrame) * 100;
    const width = (widthFrames / timelineEndFrame) * 100;
    return `left:${left}%;width:${Math.max(0.2, width)}%`;
  }

  function seekFromSlider(event: Event): void {
    seek((event.currentTarget as HTMLInputElement).value);
  }

  function isTrackAudible(track: ArrangementTrack): boolean {
    return activeTrackIds.has(lower(track.id));
  }

  function formatSeconds(frame: number): string {
    const rate = arrangement?.renderSampleRateHz ?? 1;
    return `${(frame / rate).toFixed(3)} s`;
  }

  function formatTrackKind(kind: ArrangementTrack['kind']): string {
    if (kind === 'estimated_stem') return 'estimated stem label';
    if (kind === 'native_track') return 'audio lane label';
    if (kind === 'sample') return 'sample lane label';
    return 'mix lane label';
  }

  onDestroy(() => {
    stopPlayback(true);
    if (audioContext && audioContext.state !== 'closed') void audioContext.close();
  });
</script>

{#if arrangement}
  <section class="audition" class:compact aria-labelledby={`${playbackId}-title`}>
    <div class="heading">
      <div>
        {#if !compact}<p class="eyebrow">Synchronized audition</p>{/if}
        <h4 id={`${playbackId}-title`}>{compact ? 'Listen to your Song' : 'Play the arrangement lanes together'}</h4>
        <p>{compact ? 'Hear the kept recordings together with your saved timing, levels and fades.' : 'Saved source offsets, timeline frames, mute/solo, gain, pan, and fades are applied to every active clip.'}</p>
      </div>
      <div class="transport-buttons">
        <button class="primary" onclick={() => void play()} disabled={loading || playing || !audibleClips.length}>
          {loading ? 'Loading audio…' : playing ? 'Playing…' : 'Play'}
        </button>
        <button onclick={stop} disabled={!playing && !loading}>Stop</button>
      </div>
    </div>

    {#if !compact}<div class="timeline" aria-label="Arrangement clips and selected playback range">
      {#each arrangement.tracks as track (track.id)}
        <div class:inactive={!isTrackAudible(track)} class="lane" aria-label={`${track.name}, ${formatTrackKind(track.kind)}`}>
          <span class="lane-name" title={`${track.name} · ${formatTrackKind(track.kind)}`}>{track.name}</span>
          <div class="lane-content">
            <span class="selection" style={rangeStyle()} aria-hidden="true"></span>
            {#each arrangement.clips.filter((clip) => clip.trackId.toLowerCase() === track.id.toLowerCase()) as clip (clip.id)}
              <span class:muted={clip.muted || track.muted} class="clip" style={clipStyle(clip)} title={`${clip.id.slice(0, 8)} · source samples ${clip.source.startSample.toLocaleString()}–${clip.source.endSample.toLocaleString()}`}></span>
            {/each}
            <span class="playhead" style={`left:${timelineEndFrame ? (currentFrame / timelineEndFrame) * 100 : 0}%`} aria-hidden="true"></span>
          </div>
        </div>
      {/each}
    </div>

    {/if}
    <div class="seek-row">
      <label class="seek-control">{compact ? `Position · ${formatSeconds(currentFrame)}` : `Seek · frame ${currentFrame.toLocaleString()} (${formatSeconds(currentFrame)})`}
        <input type="range" min="0" max={Math.max(1, timelineEndFrame)} step="1" value={currentFrame} oninput={seekFromSlider} disabled={loading || timelineEndFrame < 1} aria-label="Seek arrangement playhead" />
      </label>
      <details class="range-options" open={!compact}>{#if compact}<summary>Choose a listening range</summary>{/if}<div class="range-controls" aria-label={compact?'Selected playback range in seconds':'Selected playback range in timeline frames'}>
        <label>Range start{compact?' (seconds)':''}<input type="number" min="0" max={Math.max(0, rangeEndFrame - 1)/(compact&&arrangement?arrangement.renderSampleRateHz:1)} step={compact?0.01:1} value={compact&&arrangement ? rangeStartFrame/arrangement.renderSampleRateHz : rangeStartFrame} onchange={(event) => updateRangeStart(compact&&arrangement ? String(Math.round(Number(event.currentTarget.value)*arrangement.renderSampleRateHz)) : event.currentTarget.value)} disabled={loading || !timelineEndFrame} /></label>
        <label>Range end{compact?' (seconds)':''}<input type="number" min={(rangeStartFrame + 1)/(compact&&arrangement?arrangement.renderSampleRateHz:1)} max={timelineEndFrame/(compact&&arrangement?arrangement.renderSampleRateHz:1)} step={compact?0.01:1} value={compact&&arrangement ? rangeEndFrame/arrangement.renderSampleRateHz : rangeEndFrame} onchange={(event) => updateRangeEnd(compact&&arrangement ? String(Math.round(Number(event.currentTarget.value)*arrangement.renderSampleRateHz)) : event.currentTarget.value)} disabled={loading || !timelineEndFrame} /></label>
        <button onclick={setRangeStartAtPlayhead} disabled={loading || !timelineEndFrame}>Start at playhead</button>
        <button onclick={setRangeEndAtPlayhead} disabled={loading || !timelineEndFrame}>End at playhead</button>
        <button onclick={useFullRange} disabled={loading || !timelineEndFrame}>Full range</button>
      </div></details>
    </div>

    <details open={!compact}>{#if compact}<summary>Playback details</summary>{/if}<p class="boundary">Audition uses decoded Song Asset audio; lane names describe timeline organization and do not change an asset’s contents. No stem is generated or separated by this player. Preview and export use the same stereo-balance law. Browser resampling and export quantization can still differ. No effect chain is stored in this arrangement schema.</p></details>
    {#if errorMessage}<p class="message error" role="alert">{compact?'The saved mix could not be played safely. Your recordings are unchanged.':errorMessage}</p>{#if compact}<details><summary>Playback support details</summary><p class="boundary">{errorMessage}</p></details>{/if}{/if}
    {#if message}<p class="message" role="status">{message}</p>{/if}
    {#if !audibleClips.length}<p class="message">No unmuted clips are audible under the saved mute and solo settings.</p>{/if}
  </section>
{/if}

<style>
  .compact{padding:16px}.compact h4{font-size:19px}.compact button{font-size:13px;min-height:44px}.compact .heading p:not(.eyebrow),.compact .seek-control{font-size:12px}.compact summary{font-size:12px;min-height:36px;align-content:center;cursor:pointer}.range-options{min-width:0}.compact .range-controls label{font-size:12px}
  .audition { background:var(--panel-bg); border:1px solid var(--line); border-radius:10px; color:var(--text); display:grid; gap:10px; padding:11px; }
  .heading { align-items:flex-start; display:flex; gap:12px; justify-content:space-between; }
  .eyebrow { color:var(--muted); font-size:8px; font-weight:800; letter-spacing:.12em; margin:0 0 4px; text-transform:uppercase; }
  h4 { color:var(--text-strong); font-size:11px; margin:0 0 4px; }
  .heading p:not(.eyebrow) { color:var(--muted); font-size:9px; line-height:1.45; margin:0; max-width:700px; }
  button { background:var(--button-bg); border:1px solid var(--line); border-radius:7px; color:var(--text-strong); cursor:pointer; font-size:9px; font-weight:750; min-height:30px; padding:6px 9px; white-space:nowrap; }
  button.primary { background:var(--active-bg); border-color:var(--active-border); }
  button:disabled { cursor:not-allowed; opacity:.48; }
  .transport-buttons { display:flex; flex:0 0 auto; gap:6px; }
  .timeline { background:var(--control-bg); border:1px solid var(--line); border-radius:7px; display:grid; gap:3px; min-height:38px; overflow:hidden; padding:5px 0; }
  .lane { align-items:center; display:grid; gap:7px; grid-template-columns:minmax(88px,140px) 1fr; min-height:14px; padding:0 7px; position:relative; z-index:1; }
  .lane.inactive { opacity:.48; }
  .lane-name { color:var(--text-label); font-size:8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .lane-content { height:10px; position:relative; }
  .clip { background:color-mix(in srgb,var(--active-bg) 80%,var(--blue) 20%); border:1px solid var(--active-border); border-radius:3px; height:8px; min-width:2px; position:absolute; top:0; }
  .clip.muted { filter:grayscale(1); opacity:.35; }
  .selection { background:color-mix(in srgb,var(--blue) 13%,transparent); border-left:1px solid var(--blue); border-right:1px solid var(--blue); bottom:0; pointer-events:none; position:absolute; top:0; z-index:0; }
  .playhead { background:#f1a05c; bottom:-4px; pointer-events:none; position:absolute; top:-4px; width:2px; z-index:2; }
  .seek-row { display:grid; gap:9px; }
  .seek-control,.range-controls label { color:var(--text-label); display:grid; font-size:8px; font-weight:750; gap:4px; }
  input[type="number"] { background:var(--control-bg); border:1px solid var(--control-border); border-radius:6px; color:var(--text); font:inherit; min-width:90px; padding:6px; width:100%; }
  input[type="range"] { accent-color:var(--blue); width:100%; }
  .range-controls { align-items:end; display:grid; gap:6px; grid-template-columns:repeat(5,minmax(90px,1fr)); }
  .boundary,.message { color:var(--muted); font-size:8px; line-height:1.45; margin:0; }
  .boundary { background:var(--card-bg); border-radius:6px; padding:7px 8px; }
  .message.error { color:#e8968d; }
  @media (max-width:760px) { .heading { flex-direction:column; } .range-controls { grid-template-columns:repeat(2,minmax(100px,1fr)); } .lane { grid-template-columns:minmax(64px,90px) 1fr; } }
</style>
