<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { dev } from '$app/environment';
  import { isPollingVisible, watchPollingVisibility } from '$lib/workspace/poll-visibility';
  import { writeNavigationState } from '$lib/workspace/navigation-state';
  import { listTracks } from '$lib/parity/idb';
  import { BROWSER_IMPORT_PROJECT_KEY, generationGroupKey, importBrowserTracks } from '$lib/parity/archive-import';
  import type { Track } from '$lib/parity/types';
  import {
    controlHealth, createProject, createSong, getGeneration, getGenerationResult,
    importLocalGeneration, listProjects, listSongs, listTakes, submitGeneration, uploadAsset
  } from '$lib/control-api';
  import { ControlApiError } from '$lib/control-api';
  import type { ControlGeneration, ControlGenerationResult, ControlProject, ControlSong, ControlTake } from '$lib/control-api';

  type PendingAdmission = {
    clientGenerationId: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    savedAt: string;
  };


  const pendingStorageKey = 'service-road-control-pending-generation-v1';
  const importProjectKey = BROWSER_IMPORT_PROJECT_KEY;
  let apiOnline = false;
  let projectListReady = false;
  let projects: ControlProject[] = [];
  let songs: ControlSong[] = [];
  let takes: ControlTake[] = [];
  let localTracks: Track[] = [];
  let selectedLocal = new Set<string>();
  let selectedProjectId = '';
  let selectedSongId = '';
  let projectName = '';
  let songName = '';
  let importProjectId = '';
  let generation: ControlGeneration | null = null;
  let result: ControlGenerationResult | null = null;
  let pending: PendingAdmission | null = null;
  let missingAdmission = false;
  let recovering = false;
  let pendingReadError = '';
  let pollingTimer: ReturnType<typeof setTimeout> | null = null;
  let loading = false;
  let importing = false;
  let creating = false;
  let error = '';
  let notice = '';

  let lyrics = '';
  let style = 'heavy metal, low-tuned riff, slow half-time';
  let seed = 0;
  let cot: 'off' | 'melody' | 'full' = 'off';
  let guidance = 1;
  let narSteps = 8;
  let semanticMin = 0;
  let semanticMax = 2048;
  let abc = '';

  function uuid() { return globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
  function busyStatus(status: string) { return ['queued', 'starting_renderer', 'running'].includes(status); }
  function savePending(value: PendingAdmission | null) {
    pending = value;
    if (value) localStorage.setItem(pendingStorageKey, JSON.stringify(value));
    else localStorage.removeItem(pendingStorageKey);
  }

  async function refreshProjects() {
    const response = await listProjects();
    projects = response.projects;
    if (!selectedProjectId && projects.length) selectedProjectId = projects[0].id;
    if (importProjectId) importProjectId = projects.find((item) => item.externalKey === importProjectKey)?.id || importProjectId;
    await refreshSongs();
  }
  async function refreshSongs() {
    if (!selectedProjectId) { songs = []; selectedSongId = ''; takes = []; return; }
    songs = (await listSongs(selectedProjectId)).songs;
    if (!songs.some((item) => item.id === selectedSongId)) selectedSongId = songs[0]?.id || '';
    await refreshTakes();
  }
  async function refreshTakes() {
    takes = selectedSongId ? (await listTakes(selectedSongId)).takes : [];
  }
  async function boot() {
    loading = true;
    error = '';
    apiOnline = false;
    projectListReady = false;
    pendingReadError = '';
    try {
      const raw = localStorage.getItem(pendingStorageKey);
      if (raw) {
        const candidate = JSON.parse(raw) as Partial<PendingAdmission>;
        if (typeof candidate.clientGenerationId !== 'string' || !candidate.clientGenerationId || typeof candidate.idempotencyKey !== 'string' || !candidate.idempotencyKey || !candidate.payload || candidate.payload.clientGenerationId !== candidate.clientGenerationId) throw new Error('The saved request identity is unreadable or inconsistent. Its original storage was left unchanged.');
        pending = candidate as PendingAdmission;
      }
    } catch (cause) { pendingReadError = `Saved generation needs attention: ${cause instanceof Error ? cause.message : String(cause)}`; }
    try {
      localTracks = await listTracks().catch((cause) => {
        error = `Local Library could not be read: ${cause instanceof Error ? cause.message : String(cause)}`;
        return [];
      });
      const health = await controlHealth();
      apiOnline = health.status === 'ok';
      const projectResponse = await listProjects();
      projectListReady = true;
      projects = projectResponse.projects;
      const importProject = projects.find((item) => item.externalKey === importProjectKey);
      if (importProject) importProjectId = importProject.id;
      if (!selectedProjectId && projects.length) selectedProjectId = projects[0].id;
      await refreshSongs();
      if (pending) await recoverAdmission(false);
    } catch (cause) {
      projectListReady = false;
      if (!apiOnline) error = cause instanceof Error ? cause.message : String(cause);
      else error = `Control API is online, but saved workspace data did not load: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally { loading = false; }
  }
  async function createProjectAction() {
    if (!projectName.trim()) return;
    creating = true; error = ''; notice = '';
    try {
      const response = await createProject(projectName.trim());
      projectName = '';
      await refreshProjects();
      selectedProjectId = response.project.id;
      await refreshSongs();
      notice = `Project “${response.project.name}” is ready.`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { creating = false; }
  }
  async function createSongAction() {
    if (!selectedProjectId || !songName.trim()) return;
    creating = true; error = ''; notice = '';
    try {
      const response = await createSong(selectedProjectId, songName.trim());
      songName = '';
      await refreshSongs();
      selectedSongId = response.song.id;
      await refreshTakes();
      notice = `Song “${response.song.name}” is ready.`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { creating = false; }
  }
  function generationPayload(clientGenerationId: string) {
    const options: Record<string, unknown> = {
      style: style.trim(), cot, guidance_scale: Number(guidance), num_inference_steps: Number(narSteps),
      semantic_min_tokens: Number(semanticMin), semantic_max_tokens: Number(semanticMax)
    };
    if (abc.trim()) options.abc = abc;
    return {
      projectId: selectedProjectId,
      songId: selectedSongId,
      clientGenerationId,
      request: { lyrics, seed: Number(seed), options }
    };
  }
  async function submit() {
    if (!dev || !selectedProjectId || !selectedSongId || !lyrics.trim() || !style.trim() || pending || semanticMax < semanticMin) return;
    if (lyrics.length > 40000 || style.length > 1000) { error = 'Lyrics must be at most 40,000 characters and style at most 1,000 characters.'; return; }
    if (!Number.isSafeInteger(Number(seed)) || Number(seed) < 0) { error = 'Seed must be a non-negative safe integer.'; return; }
    if (!Number.isFinite(Number(guidance)) || Number(guidance) < 0 || Number(guidance) > 20) { error = 'Guidance must be between 0 and 20.'; return; }
    if (!Number.isInteger(Number(narSteps)) || Number(narSteps) < 1 || Number(narSteps) > 128) { error = 'NAR steps must be an integer between 1 and 128.'; return; }
    if (!Number.isInteger(Number(semanticMin)) || !Number.isInteger(Number(semanticMax)) || Number(semanticMin) < 0 || Number(semanticMax) > 32768) { error = 'Semantic bounds must be ordered integers between 0 and 32,768.'; return; }
    if (cot === 'off' && abc.trim()) { error = 'ABC input requires melody or full COT; no generation was admitted.'; return; }
    error = '';
    const clientGenerationId = uuid();
    const admission: PendingAdmission = {
      clientGenerationId,
      idempotencyKey: `workstation:${clientGenerationId}`,
      payload: generationPayload(clientGenerationId),
      savedAt: new Date().toISOString()
    };
    result = null;
    generation = null;
    savePending(admission);
    await recoverAdmission(true);
  }
  async function recoverAdmission(submitIfMissing = false) {
    if (!pending || recovering) return;
    recovering = true;
    error = ''; notice = '';
    missingAdmission = false;
    try {
      let accepted: ControlGeneration | null = null;
      try { accepted = (await getGeneration(pending.clientGenerationId)).generation; }
      catch (lookupError) {
        if (!(lookupError instanceof ControlApiError) || lookupError.status !== 404) throw lookupError;
        missingAdmission = true;
        if (!submitIfMissing) { notice = 'No generation is visible yet. Your original request is preserved; only an explicit retry below can submit it.'; return; }
      }
      if (!accepted) accepted = (await submitGeneration(pending.payload, pending.idempotencyKey)).generation;
      missingAdmission = false;
      generation = accepted;
      notice = `Generation ${accepted.status.replaceAll('_', ' ')} · ${accepted.id}`;
      if (accepted.status === 'succeeded' || accepted.status === 'failed') await loadResult(accepted.id);
      else schedulePoll();
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { recovering = false; }
  }
  async function poll() {
    if (!generation || !busyStatus(generation.status) || !isPollingVisible()) return;
    try {
      generation = (await getGeneration(generation.id)).generation;
      if (generation.status === 'succeeded' || generation.status === 'failed') {
        await loadResult(generation.id);
        return;
      }
      schedulePoll();
    } catch (cause) {
      error = `Status check paused; use Recover to reconnect safely. ${cause instanceof Error ? cause.message : String(cause)}`;
    }
  }
  function schedulePoll() {
    if (pollingTimer) clearTimeout(pollingTimer);
    pollingTimer = null;
    if (!generation || !busyStatus(generation.status) || !isPollingVisible()) return;
    pollingTimer = setTimeout(() => void poll(), 2500);
  }
  async function loadResult(generationId: string) {
    try { result = await getGenerationResult(generationId); }
    catch (cause) {
      if (!(cause instanceof ControlApiError) || cause.status !== 409) throw cause;
      reportPendingResult(generationId);
      return;
    }
    if (pollingTimer) clearTimeout(pollingTimer);
    pollingTimer = null;
    if (result && generation?.id === generationId) generation = result.generation;
    if (generation?.status === 'succeeded') {
      notice = 'Durable take, score, and receipt are ready.';
      savePending(null);
      await refreshTakes();
    }
  }
  function reportPendingResult(generationId: string) {
    if (pollingTimer) clearTimeout(pollingTimer);
    pollingTimer = null;
    notice = `Generation ${generationId} is terminal, but its saved result is not readable yet. Use Recover status to read it again; no new request or recurring poll was started.`;
  }
  function playUrl(url: string) { return `/control${url.replace(/^\/control/, '')}`; }
  function submittedTimeLabel(value: ControlGeneration) {
    const settings = value.submittedSettings || {};
    const source = settings.source && typeof settings.source === 'object' ? settings.source as Record<string, unknown> : {};
    if (typeof source.generationTimestampTrust === 'string') return 'Browser-reported submit time';
    if (settings.timestampFidelity && typeof settings.timestampFidelity === 'object') return 'Source sidecar submit time';
    return 'Accepted by control API';
  }
  function takeDateLabel(source: ControlTake['createdAtSource']) {
    switch (source) {
      case 'renderer_completed': return 'Generated';
      case 'browser_track_created': return 'Original browser track date';
      case 'source_completed': return 'Source completion date';
      case 'database_imported': return 'Imported';
    }
  }
  function toggleLocal(id: string) {
    const next = new Set(selectedLocal);
    const selectedTrack = localTracks.find((item) => item.id === id);
    if (!selectedTrack) return;
    const group = localTracks.filter((item) => generationGroupKey(item) === generationGroupKey(selectedTrack));
    const remove = group.every((item) => next.has(item.id));
    for (const item of group) remove ? next.delete(item.id) : next.add(item.id);
    selectedLocal = next;
  }
  async function importSelected() {
    if (!selectedLocal.size || importing) return;
    importing = true; error = ''; notice = '';
    try {
      const selected = localTracks.filter((track) => selectedLocal.has(track.id));
      const imported = await importBrowserTracks(selected, { createProject, createSong, uploadAsset, importLocalGeneration }, {
        projectId: importProjectId,
        onProgress: count => notice = `Imported ${count} of ${selected.length} local tracks; originals remain in place.`
      });
      importProjectId = imported.projectId;
      selectedLocal = new Set();
      await refreshProjects();
      selectedProjectId = importProjectId;
      await refreshSongs();
      notice = `Imported ${imported.importedTrackCount} local tracks. IndexedDB originals remain in place.`;
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { importing = false; }
  }
  async function chooseProject(projectId: string) {
    selectedProjectId = projectId;
    selectedSongId = '';
    error = '';
    try { await refreshSongs(); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  async function chooseSong(songId: string) {
    selectedSongId = songId;
    error = '';
    try { await refreshTakes(); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  function clearFailedPending() {
    if (generation?.status !== 'failed') return;
    savePending(null);
    generation = null;
    result = null;
    notice = 'The durable failed/uncertain generation record remains in the database. A new request will use a new idempotency key.';
  }

  onMount(() => { void boot(); return watchPollingVisibility(() => { if (generation && busyStatus(generation.status)) schedulePoll(); else if (pending && generation && !result) void loadResult(generation.id).catch(cause => { error = `Saved result needs attention: ${cause instanceof Error ? cause.message : cause}`; }); }, () => { if (pollingTimer) clearTimeout(pollingTimer); pollingTimer = null; }); });
  onDestroy(() => { if (pollingTimer) clearTimeout(pollingTimer); });
</script>

<svelte:head><title>Service Road · Durable Workstation</title></svelte:head>

<main class="durable-page">
  <header class="page-head">
    <div>
      <p class="eyebrow">SERVICE ROAD · CONTROL PLANE</p>
      <h1>Saved recordings and recovery</h1>
      <p>Browse durable historical Takes, recover an existing request, or import browser recordings. New music is created through the Song Plan and Commit flow.</p>
    </div>
    <a href="#/">Back to Song workspace</a>
    <div class="status-stack"><div class:online={apiOnline && projectListReady} class:degraded={apiOnline && !projectListReady} class="status-pill"><i></i>{apiOnline ? projectListReady ? 'API online · project list loaded' : loading ? 'API online · loading projects' : 'API online · project list unavailable' : 'Control API offline'}</div><button disabled={loading} on:click={() => void boot()}>Refresh</button></div>
  </header>

  {#if error}<div class="notice error" role="alert">{error}</div>{/if}
  {#if notice}<div class="notice" role="status">{notice}</div>{/if}

  <section class="workspace-grid">
    <div class="panel setup-panel">
      <div class="section-heading"><span>01</span><div><h2>Project and song</h2><p>Durable relational records live outside this browser.</p></div></div>
      <label>Project<select value={selectedProjectId} on:change={(event) => void chooseProject(event.currentTarget.value)}>
        <option value="">Choose a project</option>
        {#each projects as project (project.id)}<option value={project.id}>{project.name}</option>{/each}
      </select></label>
      <div class="inline-form"><input aria-label="New project name" bind:value={projectName} placeholder="New project name" /><button disabled={creating || !projectListReady || !projectName.trim()} on:click={() => void createProjectAction()}>Create</button></div>
      <label>Song<select value={selectedSongId} on:change={(event) => void chooseSong(event.currentTarget.value)} disabled={!selectedProjectId}>
        <option value="">Choose a song</option>
        {#each songs as song (song.id)}<option value={song.id}>{song.name}</option>{/each}
      </select></label>
      <div class="inline-form"><input aria-label="New song name" bind:value={songName} placeholder="New song name" /><button disabled={creating || !projectListReady || !selectedProjectId || !songName.trim()} on:click={() => void createSongAction()}>Create</button></div>
      {#if selectedSongId}<a href="#/" on:click={() => writeNavigationState({ lastSongId: selectedSongId, selectedSectionId: null, selectedTakeId: null, selectedProposalId: null })}>Open selected Song</a>{/if}
      <div class="resource-count"><span>{projects.length} projects</span><span>{songs.length} songs here</span></div>
    </div>

    {#if dev}
    <div class="panel generation-panel">
      <div class="section-heading"><span>02</span><div><h2>Development raw generation</h2><p>Admission is saved locally before the request so status can be recovered after reload.</p></div></div>
      <label>Lyrics<textarea rows="7" maxlength="40000" bind:value={lyrics} placeholder="Enter lyrics for the selected song"></textarea></label>
      <label>Style<textarea rows="2" maxlength="1000" bind:value={style}></textarea></label>
      <div class="field-grid">
        <label>Seed<input type="number" min="0" step="1" bind:value={seed} /></label>
        <label>COT<select bind:value={cot}><option value="off">Off</option><option value="melody">Melody</option><option value="full">Full</option></select></label>
        <label>Guidance<input type="number" min="0" max="20" step="0.1" bind:value={guidance} /></label>
        <label>NAR steps<input type="number" min="1" max="128" step="1" bind:value={narSteps} /></label>
        <label>Semantic min<input type="number" min="0" max="32768" step="1" bind:value={semanticMin} /></label>
        <label>Semantic max<input type="number" min="0" max="32768" step="1" bind:value={semanticMax} /></label>
      </div>
      <label>ABC input <span>(optional)</span><textarea rows="3" bind:value={abc} placeholder="Optional ABC source"></textarea></label>
      <button class="primary full" disabled={loading || !apiOnline || !projectListReady || !selectedProjectId || !selectedSongId || !lyrics.trim() || !style.trim() || Boolean(pending) || semanticMax < semanticMin} on:click={() => void submit()}>
        {pending ? 'Generation already admitted / recover it below' : 'Submit durable generation'}
      </button>
    </div>
    {/if}

    <div class="panel status-panel">
      {#if pendingReadError}<p role="alert">{pendingReadError}</p>{/if}
      {#if pending}<div class="pending-actions"><span>{pending.clientGenerationId}</span><button disabled={loading || recovering} on:click={() => void recoverAdmission(false)}>Recover status</button>{#if missingAdmission}<button disabled={loading || recovering} on:click={() => void recoverAdmission(true)}>Explicitly retry original request</button>{/if}{#if generation?.status === 'failed'}<button on:click={clearFailedPending}>Dismiss local failed request</button>{/if}</div>{/if}
      <div class="section-heading"><span>03</span><div><h2>Generation status</h2><p>Reconnects against the durable generation ID; it does not re-submit while status exists.</p></div></div>
      {#if generation}
        <div class="generation-status"><strong>{generation.status.replaceAll('_', ' ')}</strong><code>{generation.id}</code></div>
        <dl class="receipt-grid">
          <dt>{submittedTimeLabel(generation)}</dt><dd>{generation.submittedAt ? new Date(generation.submittedAt).toLocaleString() : 'Unknown (not preserved in IndexedDB)'}</dd>
          <dt>Wall time</dt><dd>{generation.wallMs ? `${(generation.wallMs / 1000).toFixed(1)} s` : '—'}</dd>
          <dt>Audio length</dt><dd>{generation.audioDurationMs ? `${(generation.audioDurationMs / 1000).toFixed(1)} s` : '—'}</dd>
          <dt>RTF</dt><dd>{generation.rtf ?? '—'}</dd>
          <dt>Submitted hash</dt><dd><code>{generation.submittedRequestHash || '—'}</code></dd>
        </dl>
        {#if generation.failureCode}<div class="failure"><b>{generation.failureCode}</b><p>{generation.failureMessage}</p><small>Uncertain renderer outcomes are quarantined; the worker does not automatically infer again.</small></div>{/if}
      {:else}<p class="empty">No durable generation selected in this session.</p>{/if}
      {#if result?.takes?.length}
        {#if generation && !generation.effectiveReceipt}<p class="unverified-note">Historical browser-import receipt or manifest files are preserved below. Client-imported claims are not treated as engine-verified settings.</p>{/if}
        {#each result.takes as take (take.id)}
          <article class="result-card">
            <strong>{take.name}</strong><audio controls preload="none" src={playUrl(take.audio.contentUrl)}></audio>
            <div class="asset-links"><a href={playUrl(take.audio.contentUrl)} download={`${take.name}.wav`}>Download WAV</a>
              {#if take.score}<a href={playUrl(take.score.contentUrl)} download={`${take.name}.abc`}>Download ABC</a>{/if}
              <a href={playUrl(take.receipt.contentUrl)} target="_blank" rel="noreferrer">Receipt asset</a>
            </div>
          </article>
        {/each}
      {/if}
      {#if generation?.effectiveReceipt}<details><summary>Engine-effective YuE2 receipt</summary><pre>{JSON.stringify(generation.effectiveReceipt, null, 2)}</pre></details>{/if}
    </div>
  </section>

  <section class="panel library-panel">
    <div class="section-heading"><span>04</span><div><h2>Durable Library</h2><p>Stored WAVs and ABC are served from private assets through the authenticated control API.</p></div></div>
    {#if takes.length}
      <div class="takes-list">{#each takes as take (take.id)}
        <article class="take-row"><div><strong>{take.name}</strong><small>{takeDateLabel(take.createdAtSource)} {new Date(take.createdAt).toLocaleString()} · SHA-256 {take.audio.sha256}</small></div>
          <audio controls preload="none" src={playUrl(take.audio.contentUrl)}></audio>
          <div class="asset-links"><a href={playUrl(take.audio.contentUrl)} download={`${take.name}.wav`}>WAV</a>{#if take.score}<a href={playUrl(take.score.contentUrl)} download={`${take.name}.abc`}>ABC</a>{/if}{#if take.receipt}<a href={playUrl(take.receipt.contentUrl)} target="_blank" rel="noreferrer">Receipt</a>{/if}</div>
        </article>
      {/each}</div>
    {:else}<p class="empty">No durable takes for this song yet.</p>{/if}
    <div class="local-import">
      <div><strong>Import browser-local tracks</strong><p>Copies selected IndexedDB tracks and their preserved ABC/receipt artifacts. Originals are never changed or deleted.</p></div>
      <button disabled={!localTracks.length || !selectedLocal.size || importing || !apiOnline || !projectListReady} on:click={() => void importSelected()}>{importing ? 'Importing selected…' : `Import ${selectedLocal.size || ''} selected`}</button>
    </div>
    {#if localTracks.length}
      <div class="local-track-list">{#each localTracks as track (track.id)}
        <label class="local-track"><input type="checkbox" checked={selectedLocal.has(track.id)} on:change={() => toggleLocal(track.id)} />
          <span><strong>{track.title || 'Untitled track'}</strong><small>{new Date(track.createdAt).toLocaleString()} · {track.audio.size.toLocaleString()} bytes · {track.metadata?.outputArtifacts && Array.isArray(track.metadata.outputArtifacts) ? track.metadata.outputArtifacts.length : 0} preserved artifacts</small></span>
        </label>
      {/each}</div>
    {:else}<p class="empty">This browser has no IndexedDB tracks to import.</p>{/if}
  </section>
</main>

<style>
  .durable-page { max-width: 1500px; margin: auto; padding: 28px 22px 56px; color: var(--text); }
  .page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 28px; padding: 5px 2px 24px; }
  .page-head h1 { color: var(--text-strong); margin: 0 0 10px; font-size: clamp(30px,4vw,44px); letter-spacing: -.04em; }
  .page-head p:not(.eyebrow) { color: var(--muted); max-width: 700px; line-height: 1.5; margin: 0; }
  .eyebrow { color: var(--cyan); font-size: 11px; font-weight: 800; letter-spacing: .16em; margin: 0 0 11px; }
  .status-pill { flex: 0 0 auto; border: 1px solid var(--line); border-radius: 999px; padding: 8px 11px; color: var(--muted); font-size: 11px; }
  .status-pill i { display: inline-block; width: 7px; height: 7px; background: var(--danger); border-radius: 50%; margin-right: 7px; }
  .status-pill.online i { background: var(--cyan); box-shadow: 0 0 10px var(--cyan); }
  .status-pill.degraded i { background: #e5bd77; box-shadow: 0 0 10px #e5bd77; }
  .status-stack { display: flex; align-items: center; gap: 8px; }
  .workspace-grid { display: grid; grid-template-columns: minmax(260px,.75fr) minmax(380px,1.25fr) minmax(300px,.9fr); gap: 12px; align-items: start; }
  .panel { border: 1px solid var(--line); border-radius: 12px; background: var(--panel-bg); box-shadow: 0 14px 36px var(--panel-shadow); padding: 17px; min-width: 0; }
  .section-heading { display: flex; gap: 11px; align-items: flex-start; margin-bottom: 16px; }
  .section-heading > span { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--active-bg); color: var(--cyan); border: 1px solid var(--active-border); font-size: 10px; font-weight: 800; }
  h2 { color: var(--text-strong); font-size: 16px; margin: 1px 0 4px; }
  .section-heading p, .local-import p { color: var(--muted); font-size: 11px; line-height: 1.45; margin: 0; }
  label { display: block; color: var(--text-label); font-size: 11px; font-weight: 650; margin: 12px 0 5px; }
  label span { color: var(--muted); font-weight: 400; }
  input, textarea, select { width: 100%; color: var(--text-strong); background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 7px; padding: 8px 9px; font: inherit; font-size: 12px; }
  textarea { resize: vertical; line-height: 1.45; }
  input:focus, textarea:focus, select:focus { outline: 2px solid color-mix(in srgb,var(--cyan) 45%,transparent); border-color: var(--cyan); }
  .inline-form { display: flex; gap: 7px; margin-top: 7px; }
  .inline-form input { flex: 1; min-width: 0; }
  button { border: 1px solid var(--line); border-radius: 7px; background: var(--button-bg); color: var(--text); padding: 8px 12px; cursor: pointer; font-size: 11px; font-weight: 700; }
  button:hover:not(:disabled) { border-color: var(--button-hover-border); background: var(--button-hover-bg); }
  button:disabled { opacity: .45; cursor: not-allowed; }
  button.primary { background: linear-gradient(135deg,var(--cyan),#5ac7ff); border: 0; color: var(--text-invert); }
  .full { width: 100%; margin-top: 14px; }
  .field-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 2px 9px; }
  .resource-count { display: flex; justify-content: space-between; margin-top: 14px; padding-top: 11px; border-top: 1px solid var(--line); color: var(--muted); font-size: 10px; }
  .pending-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; color: var(--muted); font-size: 10px; }
  code { color: var(--cyan); overflow-wrap: anywhere; font-size: 10px; }
  .generation-status { display: flex; flex-direction: column; gap: 6px; margin: 7px 0 13px; }
  .generation-status strong { color: var(--cyan); text-transform: capitalize; font-size: 15px; }
  .receipt-grid { display: grid; grid-template-columns: 88px minmax(0,1fr); gap: 8px; font-size: 10px; margin: 0; }
  .receipt-grid dt { color: var(--muted); }.receipt-grid dd { margin: 0; min-width: 0; overflow-wrap: anywhere; color: var(--text); }
  .failure { margin-top: 14px; padding: 10px; border: 1px solid color-mix(in srgb,var(--danger) 50%,var(--line)); border-radius: 8px; color: var(--danger); font-size: 11px; }
  .failure p { margin: 6px 0; color: var(--text); }.failure small { color: var(--muted); }
  .result-card { margin-top: 15px; padding-top: 13px; border-top: 1px solid var(--line); }
  audio { width: 100%; height: 34px; display: block; margin-top: 8px; }
  .asset-links { display: flex; gap: 12px; margin-top: 7px; font-size: 10px; }
  a { color: var(--cyan); text-decoration: none; }.asset-links a:hover { text-decoration: underline; }
  details { margin-top: 14px; font-size: 11px; } summary { cursor: pointer; color: var(--text-subtle); }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow: auto; color: var(--text-subtle); background: var(--code-bg); border-radius: 7px; padding: 9px; font-size: 9px; }
  .library-panel { margin-top: 13px; }
  .empty { margin: 0; color: var(--muted); padding: 12px 0; font-size: 11px; }
  .takes-list { display: grid; gap: 8px; }
  .take-row { display: grid; grid-template-columns: minmax(180px,1fr) minmax(200px,.8fr) auto; align-items: center; gap: 15px; border-top: 1px solid var(--line); padding: 10px 0; }
  .take-row strong, .take-row small { display: block; overflow-wrap: anywhere; }.take-row small { margin-top: 5px; color: var(--muted); font-size: 9px; }
  .take-row audio { margin: 0; }
  .local-import { display: flex; align-items: center; justify-content: space-between; gap: 20px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 15px 0; margin-top: 14px; }
  .local-import strong { color: var(--text-strong); font-size: 12px; }.local-import p { margin-top: 5px; max-width: 760px; }
  .local-track-list { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 6px 12px; margin-top: 13px; }
  .local-track { display: flex; align-items: center; gap: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--card-bg); padding: 9px; margin: 0; cursor: pointer; }
  .local-track input { width: auto; accent-color: var(--cyan); }.local-track span { min-width: 0; }.local-track strong,.local-track small { display: block; }.local-track strong { color: var(--text); font-size: 11px; }.local-track small { color: var(--muted); margin-top: 4px; font-size: 9px; }
  .notice { margin: 0 0 12px; padding: 10px 12px; border: 1px solid var(--active-border); border-radius: 8px; background: var(--active-bg); color: var(--text); font-size: 11px; }
  .notice.error { border-color: color-mix(in srgb,var(--danger) 55%,var(--line)); color: var(--danger); }
  .unverified-note { margin: 12px 0 0; padding: 9px 10px; border: 1px solid color-mix(in srgb,#e5bd77 45%,var(--line)); border-radius: 7px; color: #e5bd77; font-size: 10px; line-height: 1.45; }
  @media (max-width: 1120px) { .workspace-grid { grid-template-columns: minmax(250px,.8fr) minmax(340px,1.2fr); }.status-panel { grid-column: 1/-1; } }
  @media (max-width: 700px) { .durable-page { padding: 20px 12px 36px; }.page-head { flex-direction: column; }.workspace-grid { display: flex; flex-direction: column; }.workspace-grid > * { width: 100%; }.field-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }.take-row { grid-template-columns: 1fr; gap: 8px; }.local-import { align-items: flex-start; flex-direction: column; }.local-track-list { grid-template-columns: 1fr; } }
</style>
