<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import { onMount, onDestroy } from 'svelte';
  import type { AudioLibraryAsset } from '$lib/control-api';
  import { WaveformApiError, getWaveformCapabilities, listWaveformJobs, getWaveformJob, startWaveformJob, cancelWaveformJob, type WaveformCapabilities, type WaveformJob, type WaveformRegion, type WaveformInput } from '$lib/waveform-api';
  import { withWaveformAdmissionLock, rejectedBeforeAdmission, waveformPendingKey, readPendingWaveform, terminalWaveform, selectionMatches, waveformInputError, reconstructionEnabled, waveformAssetUrl, waveformFilename, type PendingWaveform } from './waveform-state';
  import { downloadVerifiedWav } from './verified-audio-download.js';

  export let songId: string;
  export let source: AudioLibraryAsset;
  export let region: WaveformRegion | null = null;
  export let disabled = false;
  export let onSelectSource: (assetId: string, region: WaveformRegion, stemRole?: WaveformInput['sourceStemRole']) => void = () => {};
  export let onSaved: (songId: string) => void = () => {};
  export let onBeforePlay: () => void = () => {};
  export function pausePlayback() { outputPlayer?.pause(); }
  let mounted = false, alive = true, epoch = 0, receivedSong = '';
  let busy = false, checked = false, error = '', notice = '', style = '';
  let capabilities: WaveformCapabilities | null = null;
  let jobs: WaveformJob[] = [], pending: PendingWaveform | null = null;
  let pendingNotFound = false, recoveryBlocked = false, selectedId = '', cancelPendingId = '';
  let outputPlayer: HTMLAudioElement | undefined;
  let selectionIdentity = '', previousSelection = '', previousSource = '';
  $: if (previousSource !== `${source.asset.id}:${source.role}:${source.stemRole ?? ''}`) { previousSource = `${source.asset.id}:${source.role}:${source.stemRole ?? ''}`; style = ''; }
  let savedNotified = new Set<string>();
  let timer: ReturnType<typeof setInterval>;
  $: selectionIdentity = `${songId}:${source.asset.id}:${source.role}:${source.stemRole ?? ''}:${source.asset.sha256}:${region?.startSample}:${region?.endSample}:${region?.sampleRateHz}`;
  $: if (previousSelection !== selectionIdentity) { previousSelection = selectionIdentity; outputPlayer?.pause(); error = ''; notice = ''; }
  $: if (mounted && !disabled && receivedSong !== songId) {
    receivedSong = songId; epoch++; busy = false; checked = false; jobs = []; capabilities = null;
    selectedId = ''; pending = null; pendingNotFound = false; recoveryBlocked = false; error = ''; notice = ''; style = ''; savedNotified = new Set();
    void refresh();
  }
  $: currentJobs = region ? jobs.filter(job => selectionMatches(job, songId, source, region!)) : [];
  $: selected = currentJobs.find(job => job.id === selectedId) || currentJobs[0] || null;
  $: validation = waveformInputError(source, region, capabilities);
  $: styleValid = style.trim().length > 0 && new TextEncoder().encode(style).length <= 4096 && !style.includes('\u0000');
  $: active = jobs.some(job => !terminalWaveform(job));
  $: canStart = checked && reconstructionEnabled(capabilities) && !validation && styleValid && !busy && !disabled && !pending && !active && !recoveryBlocked;
  $: preview = outputFor(selected);
  onMount(() => {
    mounted = true;
    timer = setInterval(() => { if (!busy && !disabled && typeof document !== 'undefined' && !document.hidden && jobs.some(job => !terminalWaveform(job) && job.status !== 'recovery_required')) void refresh(false); }, 4000);
  });
  onDestroy(() => { alive = false; epoch++; clearInterval(timer); outputPlayer?.pause(); });
  const message = (cause: unknown) => cause instanceof Error ? cause.message : 'The reconstruction action failed.';
  const statusLabel = (job: WaveformJob) => job.status === 'recovery_required' ? 'Needs recovery; no automatic rerun' : job.status === 'completed' ? 'Saved reconstruction' : job.status.replaceAll('_', ' ');
  function outputFor(job: WaveformJob | null): { audio: string; receipt: string; error?: string } | null {
    if (job?.status !== 'completed' || !job.output) return null;
    try { return { audio: waveformAssetUrl(job.output.contentUrl, job.output.assetId), receipt: waveformAssetUrl(job.output.receiptContentUrl, job.output.receiptAssetId) }; }
    catch (cause) { return { audio: '', receipt: '', error: message(cause) }; }
  }
  async function act(fn: (current: () => boolean) => Promise<void>) {
    if (busy || disabled) return;
    const version = epoch, owner = songId; busy = true; error = '';
    const current = () => alive && epoch === version && owner === songId;
    try { await fn(current); } catch (cause) { if (current()) error = message(cause); }
    finally { if (current()) busy = false; }
  }
  function remember(job: WaveformJob) {
    if (job.songId.toLowerCase() !== songId.toLowerCase()) throw new Error('The server returned a reconstruction for another Song.');
    jobs = [job, ...jobs.filter(item => item.id !== job.id)];
    if (pending?.key === job.idempotencyKey && terminalWaveform(job)) {
      const key = waveformPendingKey(songId);
      const retained = readPendingWaveform(localStorage.getItem(key), songId);
      if (retained?.key === pending.key) localStorage.removeItem(key);
      pending = null; pendingNotFound = false;
    }
    if (job.id === cancelPendingId && (terminalWaveform(job) || job.cancelRequested === false)) cancelPendingId = '';
    if (job.status === 'completed' && job.output && !savedNotified.has(job.id)) { savedNotified.add(job.id); onSaved(songId); }
  }
  async function refresh(checkCapabilities = true) {
    await act(async current => {
      checked = false;
      try { pending = readPendingWaveform(localStorage.getItem(waveformPendingKey(songId)), songId); recoveryBlocked = false; }
      catch (cause) { recoveryBlocked = true; error = message(cause); }
      const page = await listWaveformJobs(songId); if (!current()) return;
      jobs = page.jobs;
      if (pending) {
        const found = await listWaveformJobs(songId, pending.key); if (!current()) return;
        pendingNotFound = found.jobs.length === 0;
        for (const job of found.jobs) remember(job);
      }
      for (const job of page.jobs) remember(job);
      jobs = [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (checkCapabilities || !capabilities) { const caps = await getWaveformCapabilities(); if (!current()) return; capabilities = caps; }
      checked = true;
    });
  }
  async function start(retry = false) {
    if ((!retry && !canStart) || (retry && (!pending || !pendingNotFound || !reconstructionEnabled(capabilities) || active || recoveryBlocked))) return;
    const intendedSelection = selectionIdentity, intendedStyle = style;
    await act(async current => withWaveformAdmissionLock(songId, async () => {
      if (!current() || (!retry && (intendedSelection !== selectionIdentity || intendedStyle !== style))) return;
      const owner = songId, storageKey = waveformPendingKey(owner);
      const retained = readPendingWaveform(localStorage.getItem(storageKey), owner);
      if (retained && retained.key !== pending?.key) { pending = retained; pendingNotFound = false; notice = 'A saved request appeared in another tab. Check saved reconstructions before continuing.'; return; }
      if (!retry) {
        const input: WaveformInput = { sourceAssetId: source.asset.id, sourceSha256: source.asset.sha256, sourceRegion: { ...region! }, ...(source.role === 'estimated_stem' ? { sourceStemRole: source.stemRole! } : {}), mode: 'reconstruction', style: style.trim(), lyrics: '[instrumental]', seed: 831006, narSteps: 32 };
        pending = { key: crypto.randomUUID(), input, songId: owner };
        // Persist before the POST. A failed write prevents dispatch instead of losing its identity.
        localStorage.setItem(storageKey, JSON.stringify(pending));
      }
      const frozen = pending!; pendingNotFound = false;
      let result;
      try { result = await startWaveformJob(owner, frozen.input, frozen.key); }
      catch (cause) {
        if (current() && cause instanceof WaveformApiError && rejectedBeforeAdmission(cause.code)) {
          pending = { ...frozen, rejectionCode: cause.code };
          localStorage.setItem(storageKey, JSON.stringify(pending));
        }
        throw cause;
      }
      if (!current()) return;
      remember(result.job); selectedId = result.job.id;
      notice = terminalWaveform(result.job) ? '' : 'Your selected audio is queued. Progress is saved if you leave this screen.';
    }));
  }
  async function discardRejected() {
    if (!pending || !pendingNotFound || !rejectedBeforeAdmission(pending.rejectionCode)) return;
    const discardedKey = pending.key;
    await act(async current => withWaveformAdmissionLock(songId, async () => {
      if (!current() || pending?.key !== discardedKey) return;
      const frozen = pending!, key = waveformPendingKey(songId);
      const found = await listWaveformJobs(songId, frozen.key); if (!current()) return;
      if (found.jobs.length) { for (const job of found.jobs) remember(job); pendingNotFound = false; return; }
      const retained = readPendingWaveform(localStorage.getItem(key), songId);
      if (retained?.key !== frozen.key) throw new Error('The pending request changed in another tab. Check saved reconstructions again.');
      localStorage.removeItem(key); pending = null; pendingNotFound = false;
      notice = 'The rejected request has no saved job. You can correct the inputs and start a new request.';
    }));
  }
  async function open(job: WaveformJob) {
    await act(async current => {
      const result = await getWaveformJob(songId, job.id); if (!current()) return;
      remember(result.job); selectedId = result.job.id;
      onSelectSource(result.job.source.assetId, result.job.source.region, result.job.source.sourceStemRole);
    });
  }
  async function cancel(job: WaveformJob) {
    if (terminalWaveform(job) || job.cancellationUnavailable || cancelPendingId === job.id || job.cancelRequested) return;
    await act(async current => {
      cancelPendingId = job.id;
      notice = 'Cancellation requested. This does not prove processing has stopped.';
      const result = await cancelWaveformJob(songId, job.id); if (!current()) return;
      remember(result.job);
      notice = result.job.cancellationUnavailable || (terminalWaveform(result.job) ? `The saved run is ${result.job.status}.` : 'Cancellation is awaiting a stopped or finished state.');
    });
  }
  async function download(job: WaveformJob) {
    if (!job.output || !region || !selectionMatches(job, songId, source, region)) return;
    const expectedSelection = selectionIdentity;
    const output = job.output, name = waveformFilename(source.fileName, job.source.region, job.source.sha256);
    await act(async current => {
      const url = waveformAssetUrl(output.contentUrl, output.assetId);
      await downloadVerifiedWav({ id: output.assetId, sha256: output.sha256, byteCount: output.byteCount, contentType: output.contentType, contentUrl: url }, name, { isCurrent: () => current() && expectedSelection === selectionIdentity });
      if (current() && expectedSelection === selectionIdentity) notice = 'WAV verified against the saved SHA-256 and byte count, then downloaded. The source identity is also in the receipt.';
    });
  }
</script>

<section class="reconstruction" aria-label="Reconstruct actual audio">
  <header><div><span class="eyebrow">Actual audio → YuE2</span><h4>Reconstruct this recording</h4></div><span class="badge">Instrumental · reconstruction</span></header>
  <p>Your selected waveform supplies the musical tokens. The source stays saved, and the result is a separate recording.</p>
  {#if source.role === 'estimated_stem'}<p class="selection"><strong>Reconstructing only the selected {source.stemRole} estimate.</strong> The full mix is not substituted. Separation can leave leakage or missing notes; “other” is not an isolated guitar recording. Audition this estimate before reconstructing it.</p>{/if}
  <div class="mode-row" role="group" aria-label="Audio generation mode">
    <button aria-pressed="true" disabled>Reconstruction</button>
    <button disabled title="No qualified backend route is connected">Variation · unavailable</button>
    <button disabled title="No qualified backend route is connected">Continuation · unavailable</button>
  </div>
  <p class="muted">Variation and continuation need their own verified engine paths. This action does not transcribe to ABC or substitute synthesized audio.</p>
  {#if region}<p class="selection"><strong>Selected {source.role === 'estimated_stem' ? 'estimated stem' : 'recording'}: {source.fileName}</strong><br/>{(region.startSample / region.sampleRateHz).toFixed(6)}–{(region.endSample / region.sampleRateHz).toFixed(6)} s · {((region.endSample - region.startSample) / region.sampleRateHz).toFixed(6)} s<br/><small>{region.startSample.toLocaleString()}–{region.endSample.toLocaleString()} samples at {region.sampleRateHz.toLocaleString()} Hz</small></p>{/if}
  {#if capabilities?.conversionLosses?.length}<details><summary>What the engine changes</summary><ul>{#each capabilities.conversionLosses as loss}<li>{loss}</li>{/each}</ul></details>{/if}
  <label>Reconstruction sound description<textarea bind:value={style} disabled={busy || disabled} rows="3" placeholder="Describe this recording’s sound for the model…"></textarea><small>This is an actual model input, not a promise to change the style. Instrumental conditioning is used for this first engine path.</small></label>
  <div class="actions"><button class="primary" disabled={!canStart} onclick={() => void start()}>Reconstruct selected audio</button><button disabled={busy || disabled} onclick={() => void refresh()}>Check saved reconstructions</button></div>
  {#if validation}<p class="muted">{validation}</p>{/if}
  {#if checked && !reconstructionEnabled(capabilities)}<p role="status">Waveform reconstruction is not enabled on this server. Original audio and saved results remain available.{capabilities?.reason ? ` ${capabilities.reason}` : ''}</p>{:else if !checked}<p role="status">Checking the saved jobs and engine availability…</p>{/if}
  {#if pending}<p role="status">A saved reconstruction request is awaiting a confirmed outcome. Checking it does not submit another generation.</p>{/if}
  {#if pendingNotFound && pending?.rejectionCode}<p>The server rejected this request before admission, and no job was found. You can return to editing its inputs.</p><button disabled={busy || disabled} onclick={() => void discardRejected()}>Discard rejected request and edit inputs</button>{:else if pendingNotFound}<p>No saved job was found for that request. Retry uses its original audio, range, settings and request identity.</p><button disabled={busy || disabled || active || recoveryBlocked || !reconstructionEnabled(capabilities)} onclick={() => void start(true)}>Retry the same reconstruction request</button>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if selected}
    <article class="result" aria-label="Selected recording reconstruction result">
      <h4>{statusLabel(selected)}</h4>
      {#if !terminalWaveform(selected) && (selected.cancelRequested || cancelPendingId === selected.id)}<p role="status">Cancellation is awaiting a stopped or finished state. Check saved reconstructions.</p>{/if}
      {#if selected.cancellationUnavailable}<p role="status">{selected.cancellationUnavailable}</p>{/if}
      {#if !terminalWaveform(selected)}<button disabled={busy || disabled || !!selected.cancellationUnavailable || selected.cancelRequested || cancelPendingId === selected.id} onclick={() => void cancel(selected!)}>Request reconstruction cancellation</button>{/if}
      {#if selected.error}<p class="error" role="alert">{selected.error.message}</p>{/if}
      {#if preview?.error}<p class="error" role="alert">{preview.error}</p>{:else if preview?.audio && selected.output}
        <p><strong>Source-derived reconstruction preview</strong> · {(selected.output.durationMs / 1000).toFixed(3)} s</p>
        <audio bind:this={outputPlayer} src={preview.audio} controls preload="none" aria-label="Source-derived reconstruction preview" onplay={onBeforePlay} onerror={() => error = 'The saved reconstruction audio could not be loaded. Its job and source receipt remain saved.'}></audio>
        <p class="muted">Saved with this Song. Listen to decide whether you want to keep it. Compare it with the selected source above.</p>
        <div class="actions"><button disabled={busy || disabled} onclick={() => void download(selected!)}>Download verified reconstruction</button></div>
      {/if}
        <SupportDetails label="Support details · reconstruction"><p>Stage: {selected.stage} · Run {selected.id}</p><p>Selected source SHA-256: {selected.source.sha256}<br/>Range: {selected.source.region.startSample}–{selected.source.region.endSample} at {selected.source.region.sampleRateHz} Hz</p>{#if selected.output}<p>Take {selected.output.takeId}<br/>Output SHA-256: {selected.output.sha256}<br/>Output asset: {selected.output.assetId}</p>{/if}{#if preview?.audio&&selected.output}<a href={preview.receipt} download={waveformFilename(source.fileName, selected.source.region, selected.source.sha256).replace(/\.wav$/, '.receipt.json')}>Download source receipt</a>{/if}</SupportDetails>
    </article>
  {/if}
  {#if jobs.length}<details><summary>Saved reconstruction history ({jobs.length})</summary><ul>{#each jobs as job (job.id)}<li><button disabled={busy || disabled} onclick={() => void open(job)}>{statusLabel(job)} · {(job.source.region.startSample / job.source.region.sampleRateHz).toFixed(3)}–{(job.source.region.endSample / job.source.region.sampleRateHz).toFixed(3)} s</button></li>{/each}</ul></details>{/if}
</section>
<style>
  .reconstruction { border:1px solid var(--active-border,#376d69); border-radius:12px; padding:16px; display:grid; gap:12px; background:var(--panel-bg,#142022); color:var(--text,#edf4f4); }
  header,.actions,.mode-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; } header { justify-content:space-between; } h4,p { margin:0; } h4 { font-size:16px; } p,label { font-size:12px; line-height:1.5; } .eyebrow { display:block; color:var(--cyan,#69ddd1); font-size:10px; letter-spacing:.12em; margin-bottom:5px; } .badge { border:1px solid var(--line,#384749); border-radius:20px; padding:5px 8px; font-size:10px; } .muted,small { color:var(--muted,#afc1c4); } label { display:grid; gap:6px; } textarea { width:100%; resize:vertical; min-height:72px; border:1px solid var(--line,#384749); border-radius:8px; background:var(--control-bg,#111b1e); color:inherit; padding:10px; font:inherit; } button,a { border:1px solid var(--line,#384749); border-radius:8px; padding:9px 11px; background:var(--button-bg,#18262a); color:inherit; font:inherit; font-size:12px; cursor:pointer; } button:disabled { opacity:.5; cursor:not-allowed; } .primary { border-color:var(--active-border,#438c85); background:var(--active-bg,#214442); } .selection,.result { border-top:1px solid var(--line,#384749); padding-top:12px; } .selection small,details p { overflow-wrap:anywhere; } .result { display:grid; gap:10px; } audio { width:100%; max-width:620px; } .error { color:#ffb2ad; } summary { cursor:pointer; font-size:12px; } ul { display:grid; gap:8px; list-style:none; padding:0; } .selection small { font-size:10px; }
</style>

