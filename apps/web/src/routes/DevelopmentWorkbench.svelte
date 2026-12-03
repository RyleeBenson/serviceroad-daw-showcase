<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import LegacyStudio from './LegacyStudio.svelte';
  import Arena from './Arena.svelte';
  import GlobalPlayer from '$lib/parity/GlobalPlayer.svelte';
  import SongWorkspace from '$lib/workspace/SongWorkspace.svelte';
  import Step9ReviewRoom from '$lib/workspace/Step9ReviewRoom.svelte';
  import { assessRendererCapabilities } from '$lib/control-api';
  import { health, models, runTask } from '$lib/api';
  import type { ControlSong, ControlTake, RendererCapabilityReport, RendererRequest } from '$lib/control-api';
  import type { LoadedModel, ServerHealth } from '$lib/types';
  import { DEFAULT_NAVIGATION_STATE, readNavigationState, writeNavigationState } from '$lib/workspace/navigation-state';
  import type { NavigationState } from '$lib/workspace/navigation-state';
  import { listTracks, saveTrack, deleteTrack, listLyrics, saveLyrics, deleteLyrics } from '$lib/parity/idb';
  import type { Track, SavedLyrics, PlayerTrack } from '$lib/parity/types';

  type Tab = 'create' | 'song' | 'review' | 'library' | 'score' | 'runtime';
  type Mode = 'simple' | 'advanced';
  type StoredOutputArtifact = { id: string; kind: string; payloadBase64: string; meta: Record<string, unknown>; sha256: string | null };
  type Output = { id: string; blob: Blob; name?: string; artifacts: StoredOutputArtifact[]; generationReceipt: Record<string, unknown> | null };

  let tab: Tab = 'create';
  let navigationState: NavigationState = { ...DEFAULT_NAVIGATION_STATE };
  let songToOpen: string | null = null;
  let navigationReady = false;
  let runtimeTab: 'legacy' | 'arena' = 'legacy';
  let mode: Mode = 'simple';
  let lyrics = '';
  let style = '';
  let abc = '';
  let cot: 'off' | 'melody' | 'full' = 'off';
  let seed = 0;
  let guidance_scale = 1;
  let num_inference_steps = 8;
  let semantic_min_tokens = 0;
  let semantic_max_tokens = 2048;
  let running = false;
  let healthy = false;
  let server: ServerHealth | null = null;
  let loadedQ4: LoadedModel | null = null;
  let runtimeChecked = false;
  let runtimeChecking = false;
  let lastReadyAt: number | null = null;
  let runtimeStale = false;
  let runtimeStaleTimer: ReturnType<typeof setTimeout> | null = null;
  let error = '';
  let notice = '';
  let tracks: Track[] = [];
  let selectedTrack: Track | null = null;
  let durableTakes: ControlTake[] = [];
  let durablePlayerTrack: PlayerTrack | null = null;
  let playbackError = '';
  let playRequest = 0;
  let objectUrls = new Map<string, string>();
  let aborter: AbortController | null = null;
  let modelMenu = false;
  let insertMenu = false;
  let lyricsMenu = false;
  let moreOptions = false;
  let showLyricsEditor = false;
  let fullscreenLyrics = false;
  let savedDrawer = false;
  let savedSearch = '';
  let librarySearch = '';
  let libraryModal = false;
  let libraryTab: 'library' | 'rework' = 'library';
  let librarySort: 'newest' | 'oldest' = 'newest';
  let libraryFilter = 'all';
  let detailsTrack: Track | null = null;
  let overwriteCandidate: SavedLyrics | null = null;
  let saved: SavedLyrics[] = [];
  let savedId = '';
  let lyricsStatus = '';
  let history: string[] = [];
  let historyIndex = -1;
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let scoreReady = false;
  let generationReady = false;
  let capabilityReport: RendererCapabilityReport | null = null;
  let capabilityReportState: 'idle' | 'checking' | 'ready' | 'error' = 'idle';
  let capabilityReportError = '';
  let capabilityReportSignature = '';
  let capabilityRequestTimer: ReturnType<typeof setTimeout> | null = null;
  let capabilityRequestSequence = 0;

  function rendererRequestForCurrentForm(): RendererRequest {
    const options: Record<string, unknown> = {
      style, cot, guidance_scale: Number(guidance_scale), num_inference_steps: Number(num_inference_steps),
      semantic_min_tokens: Number(semantic_min_tokens), semantic_max_tokens: Number(semantic_max_tokens)
    };
    if (abc.trim()) options.abc = abc;
    return { lyrics, seed: Number(seed), options };
  }

  function capabilityNumber(value: unknown, digits = 1): string {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString(undefined, { maximumFractionDigits: digits }) : 'unavailable';
  }

  function capabilityRequirementLabel(id: string): string {
    return ({
      'request-shape': 'Request fields',
      'lyrics-style': 'Lyrics and style',
      abc: 'Score input',
      'section-directions-and-locks': 'Arrangement directions',
      'source-audio-conditioning': 'Audio references',
      'hard-musical-locks': 'Hard musical locks'
    } as Record<string, string>)[id] ?? id;
  }

  function capabilityStateLabel(state: string): string {
    return state.replaceAll('-', ' ');
  }

  function queueRendererCapabilityReport(signature: string) {
    const sequence = ++capabilityRequestSequence;
    if (capabilityRequestTimer) clearTimeout(capabilityRequestTimer);
    capabilityReport = null;
    capabilityReportSignature = '';
    capabilityReportError = '';
    capabilityReportState = 'checking';
    capabilityRequestTimer = setTimeout(async () => {
      try {
        const rendererRequest = JSON.parse(signature) as RendererRequest;
        const result = await assessRendererCapabilities(rendererRequest);
        if (sequence !== capabilityRequestSequence) return;
        capabilityReport = result.rendererCapabilities;
        capabilityReportSignature = signature;
        capabilityReportState = 'ready';
      } catch (cause) {
        if (sequence !== capabilityRequestSequence) return;
        capabilityReportState = 'error';
        capabilityReportError = cause instanceof Error ? cause.message : 'The renderer request could not be checked.';
      }
    }, 250);
  }

  $: rendererRequestForCapabilities = rendererRequestForCurrentForm();
  $: rendererCapabilitySignature = JSON.stringify(rendererRequestForCapabilities);
  $: if (tab === 'create') queueRendererCapabilityReport(rendererCapabilitySignature);
  $: rendererCapabilityReportCurrent = capabilityReportState === 'ready' && capabilityReportSignature === rendererCapabilitySignature;
  $: rendererCapabilityBlocksRequest = rendererCapabilityReportCurrent
    && Boolean(capabilityReport?.limitations.some((item) => item.classification === 'unsupported'));
  $: validGenerationSettings = Number.isSafeInteger(Number(seed)) && Number(seed) >= 0 && Number(seed) < 2 ** 63
    && Number.isFinite(Number(guidance_scale)) && Number(guidance_scale) >= 0 && Number(guidance_scale) <= 20
    && Number.isInteger(Number(num_inference_steps)) && Number(num_inference_steps) >= 1 && Number(num_inference_steps) <= 128
    && Number.isInteger(Number(semantic_min_tokens)) && Number.isInteger(Number(semantic_max_tokens))
    && Number(semantic_min_tokens) >= 0 && Number(semantic_min_tokens) <= 32768 && Number(semantic_max_tokens) >= Number(semantic_min_tokens)
    && Number(semantic_max_tokens) <= 32768 && lyrics.length <= 40000 && style.length <= 1000;
  $: generationReady = healthy && !runtimeStale && Boolean(loadedQ4) && Boolean(lyrics.trim()) && Boolean(style.trim())
    && validGenerationSettings && rendererCapabilityReportCurrent && !rendererCapabilityBlocksRequest && !running;

  const chips = ['heavy metal', 'low-tuned riff', 'piano intro', 'clean melodic development', 'chesty male bark'];
  const unavailable = 'YuE2 does not accept this source.';
  const unavailableRows = [
    ['Exclude Styles', 'YuE2 Q4 does not expose exclusion controls.'], ['Duration', 'YuE2 Q4 duration is controlled by semantic tokens.'],
    ['Max Mode', 'Max Mode is unavailable for YuE2 Q4.'], ['Weirdness', 'YuE2 Q4 does not expose weirdness.'],
    ['Variety', 'YuE2 Q4 does not expose variety.'], ['Audio Influence', 'Audio influence is unavailable for YuE2 Q4.'],
    ['Personalize', 'Personalization is unavailable for YuE2 Q4.']
  ];

  function id(): string { return globalThis.crypto?.randomUUID?.() || `track-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
  function readyTimeLabel(value: number) { return new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function formatTime(value: string) { return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function formatRunTiming(value: unknown): string { if (value && typeof value === 'object') { const timing = value as Record<string, unknown>; const wall = Number(timing.wall_ms); const rtf = Number(timing.rtf); const parts: string[] = []; if (Number.isFinite(wall)) parts.push(wall.toFixed(1) + ' ms'); if (Number.isFinite(rtf)) parts.push('RTF ' + rtf.toFixed(3)); return parts.join(' · ') || JSON.stringify(value) || String(value); } return value == null ? 'returned timing unavailable' : String(value); }
  function returnedDurationSeconds(value: unknown): number | null { if (!value || typeof value !== 'object') return null; const milliseconds = Number((value as Record<string, unknown>).audio_duration_ms); return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds / 1000 : null; }
  function titleFromLyrics(text: string) { return text.trim().split('\n').find(Boolean)?.replace(/^[[\]#]+/, '').slice(0, 48) || 'Untitled session'; }
  function appendStyle(value: string) { if (!style.toLowerCase().split(',').map((x) => x.trim()).includes(value)) style = style ? `${style}, ${value}` : value; }
  function recordHistory(value = lyrics) { if (history[historyIndex] === value) return; history = history.slice(0, historyIndex + 1).concat(value); historyIndex = history.length - 1; }
  function undo() { if (historyIndex > 0) { historyIndex -= 1; lyrics = history[historyIndex]; scheduleAutosave(); } }
  function redo() { if (historyIndex + 1 < history.length) { historyIndex += 1; lyrics = history[historyIndex]; scheduleAutosave(); } }
  function selectTrack(track: Track | null) { durablePlayerTrack = null; playbackError = ''; selectedTrack = track; }
  function urlFor(track: Track) { let url = objectUrls.get(track.id); if (!url) { url = URL.createObjectURL(track.audio); objectUrls.set(track.id, url); } return url; }
  function durablePlayerItem(take: ControlTake): PlayerTrack {
    const contentUrl = take.audio.contentUrl;
    const url = contentUrl.startsWith('/control/') ? contentUrl : `/control${contentUrl.startsWith('/') ? contentUrl : `/${contentUrl}`}`;
    return { id: `durable:${take.id}`, title: take.name, url };
  }
  function playTrack(track: Track) { durablePlayerTrack = null; playbackError = ''; selectedTrack = track; playRequest += 1; }
  function playDurableTake(take: ControlTake) { selectedTrack = null; durablePlayerTrack = durablePlayerItem(take); playbackError = ''; playRequest += 1; }
  function handleDurableTakesLoaded(takes: ControlTake[]) { durableTakes = takes; }
  function selectPlayerItem(trackId: string) {
    const durableTake = durableTakes.find((take) => `durable:${take.id}` === trackId);
    if (durableTake) { selectedTrack = null; durablePlayerTrack = durablePlayerItem(durableTake); playbackError = ''; return; }
    const localTrack = tracks.find((track) => track.id === trackId);
    if (localTrack) selectTrack(localTrack);
  }
  function reportPlayerError(track: PlayerTrack) {
    playbackError = track.id.startsWith('durable:')
      ? `Asset unavailable: the saved WAV for “${track.title}” could not be loaded.`
      : `Local audio unavailable: “${track.title}” could not be loaded.`;
  }
  function setPlayerHeight(height: number) {
    if (typeof document !== 'undefined') document.documentElement.style.setProperty('--service-road-player-height', `${height}px`);
  }
  function continueWorking() {
    tab = 'song';
    songToOpen = navigationState.lastSongId;
  }
  function handleSongOpened(song: ControlSong) {
    navigationState = writeNavigationState({ lastSongId: song.id });
    songToOpen = song.id;
  }
  function handleStaleSongReference(songId: string) {
    // The remembered song no longer exists. Clear the dead reference so
    // "Continue working" doesn't wedge, and let the user pick from the
    // song list instead of silently showing an empty workspace.
    if (navigationState.lastSongId === songId) {
      navigationState = writeNavigationState({ lastSongId: null });
    }
    songToOpen = null;
  }
  async function loadLibrary() { tracks = (await listTracks()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); if (selectedTrack) selectedTrack = tracks.find((x) => x.id === selectedTrack?.id) || tracks[0] || null; }
  async function removeTrack(track: Track) { await deleteTrack(track.id); const url = objectUrls.get(track.id); if (url) { URL.revokeObjectURL(url); objectUrls.delete(track.id); } await loadLibrary(); }
  async function useSavedLyrics(item: SavedLyrics) { if (lyrics.trim() && lyrics.trim() !== item.text.trim()) { overwriteCandidate = item; return; } applySavedLyrics(item); }
  function applySavedLyrics(item: SavedLyrics) { lyrics = item.text; recordHistory(); savedId = item.id; scheduleAutosave(); overwriteCandidate = null; }
  function reuseSettings(track: Track) { const meta = track.metadata || {}; const options = (meta.options || {}) as Record<string, unknown>; style = track.style; seed = Number(meta.seed ?? 0); cot = (options.cot as typeof cot) || 'off'; guidance_scale = Number(options.guidance_scale ?? guidance_scale); num_inference_steps = Number(options.num_inference_steps ?? num_inference_steps); semantic_min_tokens = Number(options.semantic_min_tokens ?? 0); semantic_max_tokens = Number(options.semantic_max_tokens ?? 2048); abc = typeof options.abc === 'string' ? options.abc : ''; mode = 'advanced'; tab = 'create'; }
  function rework(track: Track) { reuseSettings(track); lyrics = track.lyrics; notice = 'Settings and lyrics loaded for rework; generation remains explicit.'; }
  function downloadTrack(track: Track) { const a = document.createElement('a'); a.href = urlFor(track); a.download = `${track.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'track'}.wav`; a.click(); }
  function openLibraryModal(kind: 'library' | 'rework' = 'library') { libraryTab = kind; libraryModal = true; }
  function trackDuration(track: Track) { const saved = track.metadata?.duration; const duration = typeof saved === 'number' && Number.isFinite(saved) && saved > 0 ? saved : returnedDurationSeconds(track.metadata?.returnedTiming); return duration !== null && Number.isFinite(duration) ? `${Math.round(duration)}s` : 'Duration unavailable'; }
  function submittedRequestFor(track: Track): Record<string, unknown> {
    const savedRequest = track.metadata?.submittedRequest;
    if (savedRequest && typeof savedRequest === 'object') return savedRequest as Record<string, unknown>;
    return { model: track.metadata?.submittedModelId ?? track.metadata?.model ?? track.modelId, request: { lyrics: track.lyrics, seed: track.metadata?.seed ?? null, options: track.metadata?.options ?? {} } };
  }
  function submittedOptionsFor(track: Track): Record<string, unknown> {
    const request = submittedRequestFor(track).request;
    const options = request && typeof request === 'object' ? (request as Record<string, unknown>).options : null;
    return options && typeof options === 'object' ? options as Record<string, unknown> : {};
  }
  function submittedSeedFor(track: Track): unknown {
    const request = submittedRequestFor(track).request;
    return request && typeof request === 'object' ? (request as Record<string, unknown>).seed ?? track.metadata?.seed ?? 'unknown' : track.metadata?.seed ?? 'unknown';
  }
  function generationReceiptFor(track: Track): Record<string, unknown> | null {
    const receipt = track.metadata?.generationReceipt;
    return receipt && typeof receipt === 'object' ? receipt as Record<string, unknown> : null;
  }
  function receiptObject(track: Track, key: string): Record<string, unknown> | null {
    const value = generationReceiptFor(track)?.[key];
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  }
  function effectiveSettingsFor(track: Track): Record<string, unknown> | null {
    return receiptObject(track, 'effective_yue2_settings');
  }
  function scoreArtifacts(track: Track): StoredOutputArtifact[] {
    const artifacts = track.metadata?.outputArtifacts;
    if (!Array.isArray(artifacts)) return [];
    return artifacts.filter((artifact): artifact is StoredOutputArtifact => Boolean(artifact && typeof artifact === 'object' && (artifact as StoredOutputArtifact).meta?.format === 'abc' && typeof (artifact as StoredOutputArtifact).payloadBase64 === 'string'));
  }
  function jsonText(value: unknown): string { try { return JSON.stringify(value, null, 2) || 'unavailable'; } catch { return 'unavailable'; } }
  function downloadArtifact(track: Track, artifact: StoredOutputArtifact) {
    try {
      const extension = typeof artifact.meta.extension === 'string' ? artifact.meta.extension : 'abc';
      const blob = new Blob([bytesFromBase64(artifact.payloadBase64).buffer], { type: typeof artifact.meta.mime === 'string' ? artifact.meta.mime : 'text/plain' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${track.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'track'}-${artifact.id}.${extension}`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
  }
  async function removeSavedLyrics(item: SavedLyrics) { await deleteLyrics(item.id); saved = saved.filter((x) => x.id !== item.id); if (savedId === item.id) savedId = ''; }
  async function persistLyrics() { if (!lyrics.trim()) return; const now = new Date().toISOString(); const item: SavedLyrics = { id: savedId || id(), title: titleFromLyrics(lyrics), text: lyrics, createdAt: saved.find((x) => x.id === savedId)?.createdAt || now, updatedAt: now }; savedId = item.id; await saveLyrics(item); saved = [item, ...saved.filter((x) => x.id !== item.id)]; lyricsStatus = 'Saved just now'; }
  // PARITY_L09_AUTOSAVE
  function scheduleAutosave() { if (!showLyricsEditor) return; lyricsStatus = 'Saving…'; if (autosaveTimer) clearTimeout(autosaveTimer); autosaveTimer = setTimeout(() => void persistLyrics(), 600); }
  async function openLyricsEditor() { saved = await listLyrics().catch(() => []); recordHistory(); showLyricsEditor = true; }
  async function useScoreInCreate() { abc = localStorage.getItem('service-road-score-abc') || abc; if (cot === 'off') { cot = 'melody'; notice = 'ABC source requires melody reasoning; COT changed to melody.'; } tab = 'create'; mode = 'advanced'; }
  function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> { const raw = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value; const binary = atob(raw); const bytes = new Uint8Array(binary.length); for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index); return bytes; }
  function base64ToWavBlob(value: string): Blob { return new Blob([bytesFromBase64(value).buffer], { type: 'audio/wav' }); }
  async function sha256Hex(bytes: Uint8Array): Promise<string | null> { try { if (!globalThis.crypto?.subtle) return null; const copy = new Uint8Array(bytes.byteLength); copy.set(bytes); const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy.buffer)); return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''); } catch { return null; } }
  async function resultArtifactsFrom(result: Record<string, unknown>): Promise<{ artifacts: StoredOutputArtifact[]; generationReceipt: Record<string, unknown> | null }> {
    const artifacts: StoredOutputArtifact[] = [];
    let generationReceipt = result.generation_receipt && typeof result.generation_receipt === 'object' ? result.generation_receipt as Record<string, unknown> : null;
    const values = Array.isArray(result.artifacts) ? result.artifacts : [];
    for (const value of values) {
      if (!value || typeof value !== 'object') continue;
      const item = value as Record<string, unknown>;
      if (typeof item.payload !== 'string') continue;
      let bytes: Uint8Array;
      try { bytes = bytesFromBase64(item.payload); } catch { continue; }
      const meta = item.meta && typeof item.meta === 'object' ? { ...(item.meta as Record<string, unknown>) } : {};
      const artifact: StoredOutputArtifact = {
        id: typeof item.id === 'string' ? item.id : 'artifact',
        kind: typeof item.kind === 'string' ? item.kind : 'custom',
        payloadBase64: item.payload,
        meta,
        sha256: await sha256Hex(bytes)
      };
      artifacts.push(artifact);
      if (artifact.id === 'generation_receipt' || meta.format === 'service-road-generation-receipt+json') {
        try {
          generationReceipt = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
          const parsed = generationReceipt.server_parsed_values;
          const effective = generationReceipt.effective_yue2_settings;
          if (parsed && typeof parsed === 'object') {
            const parsedValues = parsed as Record<string, unknown>;
            if (typeof parsedValues.parsed_abc === 'string') {
              parsedValues.abc_sha256 = await sha256Hex(new TextEncoder().encode(parsedValues.parsed_abc));
              delete parsedValues.parsed_abc;
            }
          }
          if (effective && typeof effective === 'object' && typeof (effective as Record<string, unknown>).parsed_abc === 'string') {
            delete (effective as Record<string, unknown>).parsed_abc;
          }
        } catch { generationReceipt = null; }
      }
    }
    return { artifacts, generationReceipt };
  }
  async function outputsFrom(result: Record<string, unknown>): Promise<Output[]> {
    const output: Output[] = [];
    const { artifacts, generationReceipt } = await resultArtifactsFrom(result);
    const seenAudio = new Set<string>();
    const add = (value: unknown, name?: string) => {
      if (typeof value !== 'string' || seenAudio.has(value)) return;
      try {
        const blob = base64ToWavBlob(value);
        if (blob.size) {
          seenAudio.add(value);
          output.push({ id: id(), blob, name, artifacts, generationReceipt });
        }
      } catch { /* ignore malformed payload */ }
    };
    add(result.audio, 'audio');
    add(result.audio_base64, 'audio_base64');
    const data = result.data as Record<string, unknown> | undefined;
    add(data?.audio_base64, 'data.audio_base64');
    /* PARITY_YUE2_NAMED_OUTPUTS YUE2_NAMED_OUTPUTS */
    const named = result.named_audio_outputs;
    if (Array.isArray(named)) {
      for (const value of named) {
        if (!value || typeof value !== 'object') continue;
        const item = value as Record<string, unknown>;
        add(item.audio ?? item.audio_base64, typeof item.id === 'string' ? item.id : 'named output');
      }
    } else if (named && typeof named === 'object') {
      for (const [name, value] of Object.entries(named as Record<string, unknown>)) add(value, name);
    }
    return output;
  }

  async function refreshRuntime() {
    runtimeChecking = true;
    runtimeChecked = true;
    runtimeStale = false;
    if (runtimeStaleTimer) clearTimeout(runtimeStaleTimer);
    runtimeStaleTimer = null;
    error = '';
    try {
      server = await health();
      healthy = server.status === 'ok' || server.status === 'healthy' || server.ui === true;
      const available = await models();
      loadedQ4 = available.find((model) => model.family === 'yue2' && model.loaded && `${model.path}/${JSON.stringify(model.session_options || {})}`.includes('yue2-3b-q4_0.gguf')) || null;
      if (healthy && loadedQ4) {
        lastReadyAt = Date.now();
        runtimeStaleTimer = setTimeout(() => { runtimeStale = true; }, 5 * 60 * 1000);
      }
    } catch (e) {
      healthy = false;
      loadedQ4 = null;
      error = e instanceof Error ? e.message : String(e);
    } finally {
      runtimeChecking = false;
    }
  }
  function canCreate() { return generationReady; }
  async function create() {
    error = ''; notice = '';
    if (cot === 'off' && abc.trim()) { error = 'ABC source requires melody or full COT; generation was not started.'; return; }
    if (!rendererCapabilityReportCurrent || rendererCapabilityBlocksRequest) { error = capabilityReportError || 'The current request has not passed Service Road renderer preflight; generation was not started.'; return; }
    if (!canCreate()) { error = 'Generation requires a healthy server, loaded YuE2 Q4, lyrics, style, valid token bounds, and no active run.'; return; }
    const activeQ4 = loadedQ4;
    if (!activeQ4) { error = 'Generation requires a healthy server, loaded YuE2 Q4, lyrics, style, valid token bounds, and no active run.'; return; }
    running = true;
    aborter = new AbortController();
    try {
      /* YUE2_REQUEST_START */
      const request = rendererRequestForCurrentForm();
      /* YUE2_REQUEST_END */
      const clientGenerationId = id();
      const requestIdentity = { model: activeQ4.id, client_generation_id: clientGenerationId, request };
      const submittedRequestSha256 = await sha256Hex(new TextEncoder().encode(JSON.stringify(requestIdentity)));
      const submittedAbcSha256 = abc.trim() ? await sha256Hex(new TextEncoder().encode(abc)) : null;
      const submittedRequest = {
        ...requestIdentity,
        ...(submittedRequestSha256 ? { submitted_request_sha256: submittedRequestSha256 } : {}),
        ...(submittedAbcSha256 ? { submitted_abc_sha256: submittedAbcSha256 } : {})
      };
      const result = await runTask(submittedRequest, aborter.signal);
      const outputs = await outputsFrom(result);
      if (!outputs.length) throw new Error('YuE2 returned no valid WAV audio.');
      const returnedTiming = result.timing || result.runtime || null;
      const createdAt = new Date().toISOString();
      for (const item of outputs) {
        const outputSha256 = await sha256Hex(new Uint8Array(await item.blob.arrayBuffer()));
        await saveTrack({
          id: item.id,
          title: titleFromLyrics(lyrics),
          style,
          lyrics,
          modelId: activeQ4.id,
          createdAt,
          audio: item.blob,
          metadata: {
            clientGenerationId,
            submittedRequest,
            submittedRequestSha256,
            submittedAbcSha256,
            generationReceipt: item.generationReceipt,
            receiptStatus: item.generationReceipt ? 'server-reported' : 'renderer-did-not-return-effective-settings',
            outputSha256,
            outputArtifacts: item.artifacts,
            seed,
            options: request.options,
            output: item.name || item.id,
            submittedModelId: activeQ4.id,
            backend: item.generationReceipt?.backend ?? null,
            serverHealthBackendAtSubmit: server?.backend ?? null,
            returnedTiming,
            sampleRate: result.sample_rate || result.sampleRate || null,
            channels: result.channels || null
          }
        });
      }
      await loadLibrary();
      const first = tracks.find((track) => outputs.some((item) => item.id === track.id));
      if (first) playTrack(first);
      notice = `Saved ${outputs.length} generated track${outputs.length === 1 ? '' : 's'}.`;
    } catch (e) {
      if ((e as Error).name !== 'AbortError') error = e instanceof Error ? e.message : String(e);
    } finally {
      running = false;
      aborter = null;
    }
  }
  function cancel() { aborter?.abort(); running = false; }

  onMount(async () => { navigationState = readNavigationState(); songToOpen = navigationState.lastSongId; navigationReady = true; abc = localStorage.getItem('service-road-score-abc') || ''; scoreReady = true; await loadLibrary().catch(() => {}); });
  onDestroy(() => { if (autosaveTimer) clearTimeout(autosaveTimer); if (runtimeStaleTimer) clearTimeout(runtimeStaleTimer); if (capabilityRequestTimer) clearTimeout(capabilityRequestTimer); capabilityRequestSequence += 1; aborter?.abort(); for (const url of objectUrls.values()) URL.revokeObjectURL(url); if (typeof document !== 'undefined') document.documentElement.style.removeProperty('--service-road-player-height'); });
  $: queue = [...tracks.map((track): PlayerTrack => ({ id: track.id, title: track.title, url: urlFor(track) })), ...durableTakes.map(durablePlayerItem)];
  $: currentPlayer = durablePlayerTrack ?? (selectedTrack ? { id: selectedTrack.id, title: selectedTrack.title, url: urlFor(selectedTrack) } : null);
  $: activeDurableTakeId = durablePlayerTrack?.id.startsWith('durable:') ? durablePlayerTrack.id.slice('durable:'.length) : null;
  $: filteredSaved = saved.filter((item) => `${item.title} ${item.text}`.toLowerCase().includes(savedSearch.toLowerCase()));
</script>

<svelte:head><title>Service Road</title></svelte:head>
<div class="shell">
  <aside class="rail"><div class="mark">SERVICE ROAD</div><nav aria-label="Primary navigation"><button class:active={tab === 'song'} class="continue-navigation" onclick={continueWorking}>Continue working</button><details class="secondary-navigation" open={tab !== 'song'}><summary>More tools</summary><div>{#each [['create','Create'],['review','Review Room'],['library','Library'],['score','Score'],['runtime','Runtime']] as item}<button class:active={tab === item[0]} class:rainbow={item[0] === 'create'} onclick={() => tab = item[0] as Tab}>{item[1]}</button>{/each}</div></details><a class="durable-nav" href="#/durable">Durable workstation</a></nav><div class="credits">No app credits</div></aside>
  <main><header><div><p class="eyebrow">Creative workspace</p><h1 class:compact-song-heading={tab === 'song'}>{tab === 'create' ? 'Create' : tab === 'song' ? 'Song Workspace' : tab === 'review' ? 'Review Room' : tab[0].toUpperCase() + tab.slice(1)}</h1></div>{#if tab !== 'song' && tab !== 'review'}<div><div class:ready={healthy && !runtimeStale && Boolean(loadedQ4)} class="health">● {runtimeChecking ? 'Checking renderer…' : runtimeStale && lastReadyAt ? 'Last known ready · may have scaled to zero' : healthy && loadedQ4 && lastReadyAt ? `Ready as of ${readyTimeLabel(lastReadyAt)}` : healthy ? 'Server online · YuE2 Q4 unavailable' : runtimeChecked ? 'Server unavailable' : 'Renderer idle'}</div>{#if !healthy || !loadedQ4 || runtimeStale}<button class="wake-renderer" onclick={() => void refreshRuntime()} disabled={runtimeChecking}>{runtimeChecking ? 'Checking renderer…' : runtimeStale ? 'Re-check / wake renderer' : runtimeChecked ? 'Retry renderer' : 'Wake renderer'}</button><small>{runtimeStale ? 'Checks whether the T4 is still warm; if it scaled to zero, this starts it.' : 'Explicitly checks the T4 and confirms YuE2 is loaded. Cold starts can take a few minutes.'}</small>{/if}</div>{/if}</header>
    {#if tab === 'song'}
      {#if navigationReady}<div class="song-workspace-host"><SongWorkspace {tracks} activeTrack={selectedTrack} {activeDurableTakeId} {playbackError} onPlay={playTrack} onPlayDurable={playDurableTake} onTakesLoaded={handleDurableTakesLoaded} humanWorkspace={true} {songToOpen} onSongOpened={handleSongOpened} onStaleSongReference={handleStaleSongReference} /></div>{:else}<section class="workspace-start" role="status" aria-live="polite">Restoring your last Song context…</section>{/if}
    {:else if tab === 'review'}
      <Step9ReviewRoom {activeDurableTakeId} {playbackError} onPlayDurable={playDurableTake} onTakesLoaded={handleDurableTakesLoaded} />
    {/if}
    {#if tab === 'create'}
      <div class="create-columns"><section class="composer"><div class="tabs"><button class:chosen={mode === 'simple'} onclick={() => mode = 'simple'}>Simple</button><button class:chosen={mode === 'advanced'} onclick={() => mode = 'advanced'}>Advanced</button><button disabled title="Sounds are unavailable for YuE2 Q4">Sounds</button></div>
        <div class="model-wrap"><button class="model-picker" onclick={() => modelMenu = !modelMenu} aria-expanded={modelMenu}>YuE2 Q4 <span>⌄</span></button><!-- PARITY_M01_MODEL_PICKER -->{#if modelMenu}<div class="float-menu"><div class="selected-row">{loadedQ4 ? 'YuE2 3B Q4 loaded' : 'YuE2 3B Q4 unavailable'} <b>✓</b></div><button disabled title="Custom Models are unavailable">Custom Models <small>Unavailable</small></button></div>{/if}</div>
        {#if mode === 'simple'}<div class="prompt-card"><label for="style-simple">Style <span class="count">Service Road policy: 1,000 characters</span></label><textarea id="style-simple" maxlength="1000" bind:value={style} placeholder="Describe the sound exactly as YuE2 should read it"></textarea><div class="chips">{#if lyrics.trim()}<button class="chip" onclick={openLyricsEditor}>Lyrics attached</button>{/if}<button disabled title="YuE2 Q4 does not support audio conditioning">+Audio</button><button disabled title="YuE2 Q4 does not support voice conditioning">+Voice</button><button disabled title="YuE2 Q4 does not support image conditioning">+Image</button><button class="plus" aria-label="Insert source" onclick={() => insertMenu = !insertMenu}>+</button></div><!-- PARITY_G05_INSERT_MENU -->{#if insertMenu}<div class="insert-menu"><strong>Insert</strong>{#each ['Lyrics','Styles','Playlist','Image','Video','Audio','Voice'] as item}{#if item === 'Lyrics'}<button onclick={() => lyricsMenu = !lyricsMenu}>Lyrics <span>›</span></button>{:else}<button disabled title={`${item} is unavailable in this YuE2 Q4 flow`}>{item}</button>{/if}{/each}{#if lyricsMenu}<div class="submenu"><button onclick={() => void openLyricsEditor()}>Write new</button><button onclick={() => void openLyricsEditor()}>Use existing</button></div>{/if}</div>{/if}</div>
        {:else}<section class="advanced"><div class="source-row"><button disabled title={unavailable}>+Audio</button><button disabled title={unavailable}>+Voice</button><button disabled title={unavailable}>+Inspo</button></div><label>Lyrics<textarea maxlength="40000" bind:value={lyrics}></textarea><small>Service Road request policy: up to 40,000 characters.</small></label><label>Style <span class="count">{style.length}/1000 · Service Road policy</span><textarea maxlength="1000" bind:value={style}></textarea></label><div class="style-chips">{#each chips as chip}<button onclick={() => appendStyle(chip)}>{chip}</button>{/each}</div><button class="more" onclick={() => moreOptions = !moreOptions}>{moreOptions ? 'Hide' : 'More Options'}</button>{#if moreOptions}<div class="options"><h3><!-- PARITY_A05_TRUTHFUL_OPTIONS -->YuE2 controls</h3><label>COT<select bind:value={cot}><option value="off">off</option><option value="melody">melody</option><option value="full">full</option></select></label><label>Guidance scale <output>{guidance_scale}</output><input type="range" min="0" max="20" step="0.1" bind:value={guidance_scale}/><input type="number" min="0" max="20" step="0.1" bind:value={guidance_scale}/></label><label>Inference steps<input type="number" min="1" max="128" step="1" bind:value={num_inference_steps}/><small>Service Road request range: 1–128.</small></label><label>Seed<input type="number" min="0" step="1" bind:value={seed}/></label><label>Semantic min tokens<input type="number" min="0" max="32768" step="1" bind:value={semantic_min_tokens}/></label><label>Semantic max tokens<input type="number" min={semantic_min_tokens} max="32768" step="1" bind:value={semantic_max_tokens}/><small>Service Road request maximum: 32,768 tokens. This is an output allowance, not a duration guarantee.</small></label><div class="helper"><b>Vocal Gender <small>Prompt helper only</small></b><button onclick={() => appendStyle('male vocal')}>Male</button><button onclick={() => appendStyle('female vocal')}>Female</button></div>{#each unavailableRows as row}<div class="unavailable"><span>{row[0]}</span><small>{row[1]}</small></div>{/each}</div>{/if}</section>{/if}
        {#if mode === 'simple'}<label class="simple-lyrics">Lyrics<textarea maxlength="40000" bind:value={lyrics} placeholder="Optional here; open the Lyrics editor to write"></textarea><small>Service Road request policy: up to 40,000 characters.</small></label>{/if}
        {#if tab === 'create' && capabilityReportState === 'checking'}<section class="renderer-capability-report" role="status" aria-live="polite"><b>Checking this request against Service Road’s renderer policy…</b></section>{/if}
        {#if tab === 'create' && capabilityReportState === 'error'}<section class="renderer-capability-report blocked" role="alert"><b>Request preflight is unavailable.</b><p>{capabilityReportError || 'The current request was not checked.'} Generation stays disabled until the current request has a report.</p></section>{/if}
        {#if rendererCapabilityReportCurrent && capabilityReport}<section class="renderer-capability-report" aria-labelledby="renderer-report-title"><h2 id="renderer-report-title">Request and output limits</h2><p>Approximate text input: <b>{capabilityNumber(capabilityReport.textBudget.estimatedInputTokens, 0)} tokens</b>. {String(capabilityReport.textBudget.tokenEstimate.caveat ?? '')}</p><p>Requested semantic allowance: <b>{capabilityNumber(capabilityReport.outputBudget.semanticMaxTokens, 0)} tokens</b>, about <b>{capabilityNumber(capabilityReport.outputBudget.nominalMaxAudioSeconds)} seconds nominal</b> at {capabilityNumber(capabilityReport.outputBudget.durationFramesPerSecond, 0)} frames per second. This is not an audio-duration or arrangement-completion promise.</p><p>Estimated context use: {capabilityNumber(capabilityReport.outputBudget.estimatedTotalContextReservationTokens, 0)} of {capabilityNumber(capabilityReport.outputBudget.contextTokens, 0)} source tokens. Tokenization and deployed sidecar settings are not available here.</p><div class="capability-requirements"><h3>What this request can represent</h3>{#each capabilityReport.requirements as requirement}<p><b>{capabilityRequirementLabel(requirement.id)} · {capabilityStateLabel(requirement.state)}</b><span>{requirement.detail}</span></p>{/each}</div>{#if capabilityReport.limitations.length}<div class="capability-limitations"><h3>Known limitations</h3>{#each capabilityReport.limitations as limitation}<p class:blocked={limitation.classification === 'unsupported'}><b>{capabilityStateLabel(limitation.classification)}</b><span>{limitation.detail}</span></p>{/each}</div>{/if}<p class="evidence-note">No renderer configuration is probed by this report. A returned WAV is measured after generation; it cannot prove that the complete arrangement was followed.</p></section>{/if}
        <div class="actions"><button class="create-button" disabled={!generationReady} onclick={() => void create()}>{running ? 'Creating…' : 'Create'}</button>{#if running}<button onclick={cancel}>Cancel</button>{/if}</div>{#if !loadedQ4}<p class="warning">YuE2 3B Q4 is not loaded.</p>{/if}{#if error}<p class="error">{error}</p>{/if}{#if notice}<p class="notice">{notice}</p>{/if}</section><section class="backdrop"><div class="backdrop-head"><p class="eyebrow">Recent library</p><button onclick={() => tab = 'library'}>Open library</button></div>{#if tracks.length}{#each tracks.slice(0, 4) as track}<article class="mini-card"><div class="cover"></div><div><b>{track.title}</b><small>{track.modelId} · {formatTime(track.createdAt)}</small></div></article>{/each}{:else}<div class="empty-backdrop">Your recent creations will appear here.</div>{/if}</section></div>
    {:else if tab === 'library'}<section class="library"><!-- PARITY_P02_LIBRARY --><div class="library-toolbar"><button class="chosen" onclick={() => openLibraryModal('library')}>Open Library / Rework</button><button onclick={() => openLibraryModal('rework')}>Rework picker</button></div>{#if !tracks.length}<div class="empty card"><h2>Your library is empty</h2><p>Create a track to see it here.</p></div>{:else}<div class="hero-result card"><div class="cover"></div><div><p class="eyebrow">Selected result</p><h2>{selectedTrack?.title || tracks[0].title}</h2><p>{selectedTrack ? trackDuration(selectedTrack) : trackDuration(tracks[0])} · browser-local WAV</p></div></div><div class="grid">{#each tracks as track}<article class="track-card"><div class="cover"></div><div class="track-details"><h3>{track.title}</h3><p>{track.modelId} · {trackDuration(track)}</p><p>{formatTime(track.createdAt)} · {track.style || 'No style'}</p></div><div class="hover-actions"><button onclick={() => playTrack(track)}>Play</button><button onclick={() => downloadTrack(track)}>Download WAV</button>{#each scoreArtifacts(track) as artifact}<button onclick={() => downloadArtifact(track, artifact)}>Download ABC</button>{/each}<button onclick={() => reuseSettings(track)}>Reuse Settings</button><button onclick={() => rework(track)}>Rework</button><button onclick={() => detailsTrack = track}>Details</button></div></article>{/each}</div>{/if}</section>
    {:else if tab === 'score'}<section class="card score"><!-- PARITY_SCORE_ABC --><h2>ABC source</h2><p>Persisted locally. Audio-to-score and SheetSage2 are unavailable.</p><textarea bind:value={abc} aria-label="ABC source" oninput={() => { if (scoreReady) localStorage.setItem('service-road-score-abc', abc); }}></textarea><div class="preview"><b>Source preview</b><pre>{abc || 'No ABC source yet.'}</pre></div><button onclick={() => void useScoreInCreate()}>Use in Create</button></section>
    {:else if tab === 'runtime'}<section class="runtime"><!-- PARITY_P05_PLAYER --><div class="subtabs"><button class:chosen={runtimeTab === 'legacy'} onclick={() => runtimeTab = 'legacy'}>Legacy Studio</button><button class:chosen={runtimeTab === 'arena'} onclick={() => runtimeTab = 'arena'}>Arena</button><button onclick={() => void refreshRuntime()}>Refresh runtime</button></div>{#if runtimeTab === 'legacy'}<LegacyStudio />{:else}<Arena />{/if}</section>
    {/if}
  </main>
</div>
<!-- PARITY_L02_SAVED_LYRICS -->{#if showLyricsEditor}<div class="dimmer"><section class:fullscreen={fullscreenLyrics} class="lyrics-modal"><header><div><p class="eyebrow">Lyrics editor</p><h2>{savedId ? 'Edit saved lyrics' : 'Write lyrics'}</h2></div><div class="modal-actions"><button onclick={undo} disabled={historyIndex <= 0}>Undo</button><button onclick={redo} disabled={historyIndex + 1 >= history.length}>Redo</button><button class="tooltip" title="Go full screen. Expand the lyrics editor to remove distractions." aria-label="Go full screen" onclick={() => fullscreenLyrics = !fullscreenLyrics}>⛶</button><!-- PARITY_L05_FULLSCREEN --><button onclick={() => showLyricsEditor = false}>Close</button></div></header><textarea bind:value={lyrics} maxlength="10000" oninput={() => { recordHistory(); scheduleAutosave(); }} aria-label="Lyrics editor"></textarea><div class="editor-footer"><span>{lyricsStatus || 'Ready'}</span><button onclick={() => void persistLyrics()}>Done</button></div><aside class="saved-drawer"><div class="drawer-head"><b>Saved lyrics</b><button onclick={() => savedDrawer = !savedDrawer}>{savedDrawer ? 'Hide' : 'Show'}</button></div>{#if savedDrawer}<input placeholder="Search saved lyrics" bind:value={savedSearch} />{#each filteredSaved as item}<div class="saved-item"><button onclick={() => void useSavedLyrics(item)}>{item.title}</button><button aria-label={`Delete ${item.title}`} onclick={() => void removeSavedLyrics(item)}>×</button></div>{/each}{/if}</aside></section></div>{/if}
{#if libraryModal}<div class="dimmer"><section class="library-modal"><header><div><p class="eyebrow">Browser-local picker</p><h2>Library / Rework</h2></div><button onclick={() => libraryModal = false}>Close</button></header><div class="modal-tabs"><button class:chosen={libraryTab === 'library'} onclick={() => libraryTab = 'library'}>Library</button><button class:chosen={libraryTab === 'rework'} onclick={() => libraryTab = 'rework'}>Rework</button></div><div class="library-controls"><input aria-label="Search library" placeholder="Search generations" bind:value={librarySearch} /><select aria-label="Filters" bind:value={libraryFilter}><option value="all">Filters: All local generations</option><option value="yue2">YuE2 Q4</option></select><select aria-label="Sort" bind:value={librarySort}><option value="newest">Newest</option><option value="oldest">Oldest</option></select></div>{#each tracks.filter((track) => `${track.title} ${track.style} ${track.modelId}`.toLowerCase().includes(librarySearch.toLowerCase()) && (libraryFilter === 'all' || track.modelId.toLowerCase().includes(libraryFilter))).sort((a,b) => librarySort === 'newest' ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt)) as track}<article class="library-row"><div class="cover"></div><div><b>{track.title}</b><small>{formatTime(track.createdAt)} · {trackDuration(track)} · {track.modelId}</small></div><div class="row-actions"><button onclick={() => playTrack(track)}>Play</button><button onclick={() => rework(track)}>Rework</button><button onclick={() => downloadTrack(track)}>Download WAV</button>{#each scoreArtifacts(track) as artifact}<button onclick={() => downloadArtifact(track, artifact)}>Download ABC</button>{/each}<button onclick={() => detailsTrack = track}>Details</button></div></article>{/each}</section></div>{/if}{#if detailsTrack}
  <div class="dimmer"><section class="details-modal">
    <header><h2>Take receipt</h2><button onclick={() => detailsTrack = null}>Close</button></header>
    <dl>
      <dt>Submitted model</dt><dd>{submittedRequestFor(detailsTrack).model ?? detailsTrack.modelId}</dd>
      <dt>Submitted seed / COT</dt><dd>{submittedSeedFor(detailsTrack)} / {submittedOptionsFor(detailsTrack).cot ?? 'unknown'}</dd>
      <dt>Submitted guidance / NAR steps</dt><dd>{submittedOptionsFor(detailsTrack).guidance_scale ?? 'unknown'} / {submittedOptionsFor(detailsTrack).num_inference_steps ?? 'unknown'}</dd>
      <dt>Submitted semantic token bounds</dt><dd>{submittedOptionsFor(detailsTrack).semantic_min_tokens ?? 'unknown'}–{submittedOptionsFor(detailsTrack).semantic_max_tokens ?? 'unknown'}</dd>
      <dt>Submitted ABC SHA-256</dt><dd>{String(detailsTrack.metadata?.submittedAbcSha256 ?? 'not supplied')}</dd>
      <dt>Engine reported model / backend</dt><dd>{String(generationReceiptFor(detailsTrack)?.model ?? 'not returned')} / {String(generationReceiptFor(detailsTrack)?.backend ?? 'not returned')}</dd>
      <dt>Engine effective YuE2 settings</dt><dd>{effectiveSettingsFor(detailsTrack) ? jsonText(effectiveSettingsFor(detailsTrack)) : 'No engine receipt was returned. Submitted values are not confirmed as effective.'}</dd>
      <dt>Renderer revision / image digest</dt><dd>{String(generationReceiptFor(detailsTrack)?.renderer_revision ?? 'not provided')} / {String(generationReceiptFor(detailsTrack)?.image_digest ?? 'not provided')}</dd>
      <dt>Server parsed ABC SHA-256</dt><dd>{String(receiptObject(detailsTrack, 'server_parsed_values')?.abc_sha256 ?? 'no external ABC was parsed')}</dd>
      <dt>Audio SHA-256</dt><dd>{String(detailsTrack.metadata?.outputSha256 ?? 'not recorded for this take')}</dd>
      <dt>Timing (wall / audio / RTF)</dt><dd>{formatRunTiming(detailsTrack.metadata?.returnedTiming)} / {String((detailsTrack.metadata?.returnedTiming as Record<string, unknown> | undefined)?.audio_duration_ms ?? 'duration unavailable')} ms</dd>
      <dt>Sample rate / channels</dt><dd>{detailsTrack.metadata?.sampleRate ?? 'returned metadata unavailable'} / {detailsTrack.metadata?.channels ?? 'returned metadata unavailable'}</dd>
      <dt>Score artifacts</dt><dd>{#each scoreArtifacts(detailsTrack) as artifact}<button onclick={() => downloadArtifact(detailsTrack!, artifact)}>Download {artifact.id}.abc · SHA-256 {artifact.sha256 ?? 'unavailable'}</button>{:else}No generated score artifact was saved for this take.{/each}</dd>
    </dl>
    <details><summary>Exact submitted request</summary><pre>{jsonText(submittedRequestFor(detailsTrack))}</pre></details>
    {#if generationReceiptFor(detailsTrack)}<details><summary>Server generation receipt</summary><pre>{jsonText(generationReceiptFor(detailsTrack))}</pre></details>{/if}
  </section></div>
{/if}{#if overwriteCandidate}<div class="dimmer"><section class="details-modal"><h2>Replace current lyrics?</h2><p>Saved lyrics would replace your non-empty current lyrics.</p><div class="actions"><button onclick={() => applySavedLyrics(overwriteCandidate!)}>Overwrite</button><button onclick={() => overwriteCandidate = null}>Keep Current</button><button onclick={() => overwriteCandidate = null}>Cancel</button></div></section></div>{/if}
<GlobalPlayer track={currentPlayer} queue={queue} onselect={selectPlayerItem} onAssetError={reportPlayerError} onHeightChange={setPlayerHeight} {playRequest} />

<style>
  :global(*) { box-sizing: border-box; } :global(body) { margin: 0; background: #0d1017; color: #f4f1eb; font: 15px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; } :global(button), :global(input), :global(textarea), :global(select) { font: inherit; } :global(button) { color: inherit; background: #202632; border: 1px solid #36404d; border-radius: 999px; padding: .62rem .9rem; cursor: pointer; } :global(button:hover:not(:disabled)) { border-color: #a7b7ca; } :global(button:disabled) { opacity: .42; cursor: not-allowed; } :global(input), :global(textarea), :global(select) { color: inherit; background: #131923; border: 1px solid #344050; border-radius: 14px; padding: .8rem; width: 100%; } :global(textarea) { min-height: 130px; resize: vertical; }
  .shell { min-height: 100vh; padding-bottom: 0; } .rail { position: fixed; inset: 0 auto 0 0; width: 320px; padding: 34px 24px; background: #11161f; border-right: 1px solid #27313e; display: flex; flex-direction: column; z-index: 4; } .mark { font-weight: 800; letter-spacing: .16em; font-size: .83rem; } nav { display: grid; gap: .5rem; margin-top: 52px; height: auto; margin-left: 0; align-content: start; } nav button { text-align: left; background: transparent; border-color: transparent; } nav .active { background: #293342; } nav .rainbow { background: linear-gradient(100deg,#bd78ad,#789ed0,#78bca8); color: #10151d; font-weight: 750; } .continue-navigation { font-weight: 750; padding: .75rem 1rem; border-radius: 12px; } .secondary-navigation { border: 1px solid #2c3642; border-radius: 12px; padding: .35rem .55rem; color: #c3cfdb; } .secondary-navigation summary { cursor: pointer; padding: .35rem .2rem; font-size: .9rem; } .secondary-navigation > div { display: grid; gap: .35rem; padding-top: .35rem; } .secondary-navigation button { width: 100%; } nav .durable-nav { border: 1px solid #34404c; border-radius: 999px; padding: .62rem .9rem; color: #a7c9d7; text-decoration: none; font-size: .9rem; } nav .durable-nav:hover { border-color: #a7b7ca; } .credits { margin-top: auto; padding: .65rem; border: 1px solid #34404c; border-radius: 999px; text-align: center; font-size: .82rem; color: #aab5c1; } .workspace-start { padding: 1.5rem; border: 1px solid #334253; border-radius: 1rem; color: #afbdcb; }
  main { margin-left: 320px; padding: 46px clamp(22px,5vw,76px) calc(var(--service-road-player-height, 72px) + 24px); max-width: 1500px; } header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; } h1,h2,h3,p { margin-top: 0; } h1 { font-size: clamp(2rem,4vw,4rem); letter-spacing: -.05em; margin-bottom: 2rem; } .eyebrow { color: #8eabc4; text-transform: uppercase; font-size: .7rem; letter-spacing: .16em; font-weight: 700; } .health { color: #dd927c; white-space: nowrap; } .health.ready { color: #83c5a8; }
  .create-columns { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(270px, .75fr); gap: 24px; align-items: start; } .composer,.backdrop,.card,.advanced { background: #171e28; border: 1px solid #2b3745; border-radius: 24px; padding: 24px; } .tabs,.chips,.actions,.source-row,.style-chips,.subtabs,.modal-actions { display: flex; flex-wrap: wrap; gap: .55rem; align-items: center; } .tabs { border-bottom: 1px solid #2a3541; padding-bottom: 14px; margin-bottom: 20px; } .tabs .chosen,.subtabs .chosen { background: #d7e5ef; color: #111923; } .model-wrap { position: relative; display: inline-block; margin-bottom: 16px; } .model-picker { min-width: 190px; text-align: left; display: flex; justify-content: space-between; } .float-menu,.insert-menu,.submenu { position: absolute; z-index: 8; background: #202a37; border: 1px solid #435262; border-radius: 16px; padding: 9px; box-shadow: 0 18px 44px #0008; min-width: 220px; } .float-menu { top: 48px; left: 0; } .float-menu button,.insert-menu button,.submenu button { display: block; width: 100%; text-align: left; margin: 3px 0; } .selected-row { padding: .7rem; color: #a8d3bd; } .selected-row b { float: right; } small { display: block; color: #9aa9b6; font-size: .78rem; } .prompt-card { position: relative; border: 1px solid #354456; padding: 18px; border-radius: 20px; } .prompt-card:focus-within { border-color: #a8cadb; box-shadow: 0 0 0 3px #94bfd31c; } label { display: grid; gap: .5rem; color: #b8c3cf; margin: 14px 0; } .count { float: right; color: #8294a6; font-size: .8rem; } .simple-lyrics { margin-top: 20px; } .simple-lyrics textarea { min-height: 90px; } .chip,.style-chips button { padding: .42rem .7rem; font-size: .82rem; } .plus { width: 37px; height: 37px; padding: 0; font-size: 1.3rem; } .insert-menu { top: 64px; right: 8px; } .submenu { left: 195px; top: 38px; } .backdrop { min-height: 390px; background: linear-gradient(145deg,#192537,#18222a 48%,#28202c); } .backdrop-head { display: flex; justify-content: space-between; } .mini-card { display: flex; gap: 12px; padding: 14px 0; border-bottom: 1px solid #334151; } .cover { width: 58px; height: 58px; flex: none; border-radius: 14px; background: linear-gradient(135deg,#7995ad,#a77d9d,#778e83); } .mini-card small { margin-top: 4px; } .empty-backdrop { color: #8f9eab; margin-top: 90px; text-align: center; }
  .advanced { padding: 0; border: 0; background: transparent; } .source-row { margin-bottom: 14px; } .more { margin-top: 15px; } .options { margin-top: 15px; border-top: 1px solid #34404c; padding-top: 14px; } output { float: right; color: #a7c4d3; } .helper { border: 1px solid #34404c; border-radius: 14px; padding: 12px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; } .helper b { margin-right: auto; } .helper small { display: inline; } .unavailable { display: flex; justify-content: space-between; border-top: 1px solid #2d3946; padding: 10px 0; color: #8797a6; } .renderer-capability-report { margin-top: 18px; padding: 16px; border: 1px solid #3c4c5a; border-radius: 16px; background: #121923; color: #c4d0dc; font-size: .84rem; line-height: 1.55; } .renderer-capability-report h2 { margin: 0 0 10px; font-size: 1.05rem; }.renderer-capability-report h3 { margin: 14px 0 7px; font-size: .9rem; color: #dce6ee; }.renderer-capability-report p { margin: 8px 0; }.renderer-capability-report b { color: #e0e8ef; }.capability-requirements p,.capability-limitations p { display: grid; gap: 2px; padding: 8px 10px; border-left: 2px solid #748da1; background: #18222d; }.capability-limitations p.blocked,.renderer-capability-report.blocked { border-color: #a65858; background: #241719; }.capability-limitations p.blocked b { color: #f2a5a0; }.evidence-note { color: #9aa9b6; }.create-button { background: linear-gradient(100deg,#c37bb1,#789bd0,#7bbba4); color: #121820; border: 0; font-weight: 800; padding-inline: 1.4rem; } .actions { margin-top: 22px; } .warning,.error,.notice { margin-top: 14px; } .warning { color: #e5bd77; }.error { color: #f0938d; }.notice { color: #9ed3bb; }
  .library { margin-top: 20px; } .grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(245px,1fr)); gap: 18px; } .track-card { position: relative; min-height: 210px; padding: 16px; border-radius: 20px; background: #171e28; border: 1px solid #2d3947; overflow: hidden; } .track-card .cover { width: 100%; height: 110px; margin-bottom: 14px; } .track-details p { color: #8f9eab; font-size: .82rem; margin: 3px 0; } .hover-actions { position: absolute; inset: auto 12px 12px; display: flex; justify-content: space-between; opacity: 0; transition: opacity .15s; } .track-card:hover .hover-actions,.track-card:focus-within .hover-actions { opacity: 1; } .score { max-width: 850px; }.preview { margin: 18px 0; border: 1px solid #303d4a; border-radius: 14px; padding: 14px; }.preview pre { white-space: pre-wrap; color: #9fb4c5; }
  .runtime { margin-top: 20px; }.subtabs { margin-bottom: 20px; }.dimmer { position: fixed; inset: 0; z-index: 20; background: #05080dcc; display: grid; place-items: center; padding: 20px; }.lyrics-modal { position: relative; width: min(900px,100%); max-height: 90vh; overflow: auto; background: #18212d; border: 1px solid #566575; border-radius: 25px; padding: 25px; box-shadow: 0 30px 100px #000b; }.lyrics-modal.fullscreen { width: 100%; height: 100%; max-height: 100%; border-radius: 0; }.lyrics-modal textarea { min-height: 420px; margin-top: 18px; }.editor-footer { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; color: #91c2a9; }.saved-drawer { border-top: 1px solid #3a4755; margin-top: 18px; padding-top: 14px; }.drawer-head { display: flex; justify-content: space-between; }.saved-item { display: flex; gap: 5px; margin-top: 8px; }.saved-item button:first-child { flex: 1; text-align: left; }
  @media (max-width: 860px) { .rail { position: static; width: 100%; height: auto; padding: 20px; flex-direction: row; align-items: center; }.rail nav { margin: 0 0 0 auto; display: flex; overflow: auto; }.credits { display: none; } main { margin-left: 0; padding: 30px 18px calc(var(--service-road-player-height, 72px) + 24px); }.create-columns { grid-template-columns: 1fr; } h1 { margin-bottom: 1.2rem; } } @media (max-width: 520px) { .rail { flex-wrap: wrap; }.rail nav { order: 3; width: 100%; }.rail nav button { padding: .5rem; }.composer,.backdrop,.card { padding: 17px; } }
  .compact-song-heading { font-size: 14px; letter-spacing: 0; margin-bottom: 18px; color: #afbdcb; }
  .library-toolbar,.library-controls,.modal-tabs,.row-actions,.library-row { display:flex; flex-wrap:wrap; gap:.6rem; align-items:center; } .hero-result { display:flex; gap:16px; align-items:center; margin:20px 0; } .library-modal,.details-modal { width:min(1050px,100%); max-height:90vh; overflow:auto; background:#18212d; border:1px solid #566575; border-radius:25px; padding:25px; box-shadow:0 30px 100px #000b; } .library-controls { margin:18px 0; } .library-controls input { flex:1 1 260px; } .library-row { padding:12px 0; border-top:1px solid #354252; } .library-row > div:nth-child(2) { flex:1; } .row-actions button { padding:.42rem .65rem; font-size:.8rem; } dt { color:#8fa4b7; margin-top:10px; } dd { margin:0; }
</style>
