<script lang="ts">
  import { onMount } from 'svelte';
  import { createProject, createSong, createSongPlan, executeSongConversation, listTakes, listSongConversationActions, readPartList, getCoproducerHistory, getCoproducerProposalRequest, uploadAudioSource, createAudioRegion, startStemSeparation, listStemSeparationJobs, getAudioWorkbenchWaveform, getGeneration, getGenerationResult, addTakeAudioSource, getSongPlan, renameSong } from '$lib/control-api';
  import type { ControlTake, ConversationSourceSelection, EstimatedStemOutput, PlannedPart } from '$lib/control-api';
  import AudioCard, { cardFromFile, fmt, type Card } from './AudioCard.svelte';
  import { RECREATE_INSTRUMENT, peaksFromLevels, selectionProblem, stemDefaults, transcribes, useFor } from './pieces';
  import type { MusicReference } from '$lib/phase-a-api';
  import { addMusicReference } from '$lib/phase-a-api';
  import { startAudioTranscription, readAudioTranscription, recoverAudioTranscription, attachAudioTranscription, readSongMap, renderAudioTranscription, type SongMap, type TranscriptionAttempt } from '$lib/audio-transcription-api';

  /** Create always renders: one request becomes a new Song with a delegated audio plan. */
  export let onPlay: (take: ControlTake) => void;
  export let onOpenSong: (songId: string) => void;

  type Status = 'working' | 'ready' | 'failed';
  type Result = { songId: string; name: string; prompt: string; createdAt: string; status: Status; takes: ControlTake[]; message: string; preparing?: boolean; songMap?: SongMap; parts?: PlannedPart[];
    /** Takes already in the draft before Create (e.g. recreations); they never count as its result. */
    priorTakeIds?: string[] };
  const STORE = 'service-road:create-results:v1';
  const WORKING = new Set(['prepared', 'queued', 'running']);

  let mode: 'simple' | 'advanced' = 'simple';
  let description = '', title = '', lyrics = '', style = '';
  let instrumental = true;
  let submitting = false, notice = '';
  let results: Result[] = [];
  let cards: Card[] = [];
  let fileInput: HTMLInputElement;
  let recorder: MediaRecorder | null = null, recording = false, adding = false;
  /** Splitting needs the audio saved to a Song before Create is pressed. That Song
   * becomes the one Create uses, so stems and the request share one owner. */
  let draft: { songId: string; baseRevisionId: string } | null = null;
  const setCard = (id: string, patch: Partial<Card>) => { cards = cards.map(card => card.id === id ? { ...card, ...patch } : card); };

  const DRAFT = 'service-road:create-draft:v1', RECREATIONS = 'service-road:create-recreations:v1';
  type SavedRecreation = { requestId: string; style?: string; instrument?: string; generationId?: string; notes?: { abc: string; tempoBpm?: number; soundingNotes?: number }; takeId?: string; audioUrl?: string };
  const readStore = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; } };
  const writeStore = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* per-viewer convenience only */ } };
  function forgetDraft() { try { localStorage.removeItem(DRAFT); localStorage.removeItem(RECREATIONS); } catch { /* per-viewer convenience only */ } }
  /** A recreation's saved identity, so a reload or retry reads it instead of starting new GPU work. */
  const recreationKey = (songId: string, assetId: string, startSample: number, endSample: number) => `${songId.toLowerCase()}|${assetId.toLowerCase()}|${startSample}-${endSample}`;
  const savedRecreation = (key: string): SavedRecreation | undefined => readStore<Record<string, SavedRecreation>>(RECREATIONS, {})[key];
  const saveRecreation = (key: string, value: SavedRecreation) => writeStore(RECREATIONS, { ...readStore<Record<string, SavedRecreation>>(RECREATIONS, {}), [key]: value });

  /** One draft per Create, even when several files start saving at once. */
  let draftPending: Promise<{ songId: string; baseRevisionId: string }> | null = null, draftName = '';
  function ensureDraft(): Promise<{ songId: string; baseRevisionId: string }> {
    if (draft) return Promise.resolve(draft);
    draftPending ??= makeDraft().finally(() => { draftPending = null; });
    return draftPending;
  }
  async function makeDraft(): Promise<{ songId: string; baseRevisionId: string }> {
    const saved = readStore<{ songId?: string } | null>(DRAFT, null);
    if (saved?.songId) {
      // Only a Song that is definitely gone is forgotten; a temporary error keeps the saved ids.
      const plan = await getSongPlan(saved.songId).then(result => result.plan).catch(error => { if (error?.status === 404) return null; throw error; });
      if (plan?.currentRevision) return draft = { songId: saved.songId, baseRevisionId: plan.currentRevision.id };
      forgetDraft();
    }
    const project = (await createProject('My songs', 'service-road-conversation-workspace-v1')).project;
    const song = (await createSong(project.id, songName(), `create:${crypto.randomUUID()}`)).song;
    const plan = (await createSongPlan(song.id)).plan;
    draft = { songId: song.id, baseRevisionId: plan.currentRevision.id }; draftName = song.name;
    writeStore(DRAFT, { songId: song.id });
    return draft;
  }
  /** One upload per card, shared by the background save, Split, Recreate and Create. */
  const uploading = new Map<string, Promise<NonNullable<Card['uploaded']>>>();
  function ensureUploaded(songId: string, card: Card): Promise<NonNullable<Card['uploaded']>> {
    const current = cards.find(item => item.id === card.id) ?? card;
    if (current.uploaded) return Promise.resolve(current.uploaded);
    let pending = uploading.get(card.id);
    if (!pending) {
      pending = (async () => {
        if (!current.file) throw new Error(`${current.name} is not saved yet.`);
        const source = (await uploadAudioSource(songId, current.file)).asset;
        const uploaded = { assetId: source.asset.id, rate: source.decodeSampleRateHz, sampleCount: source.sampleCount, sha256: source.asset.sha256, contentUrl: source.asset.contentUrl };
        setCard(card.id, { uploaded, uploadError: undefined });
        return uploaded;
      })();
      uploading.set(card.id, pending);
      pending.catch(() => uploading.delete(card.id));
    }
    return pending;
  }
  async function split(card: Card) {
    const region = `${card.start}-${card.end}`;
    setCard(card.id, { split: { status: 'running', stems: [], startedAt: Date.now(), region } });
    try {
      const { songId } = await ensureDraft();
      const source = await ensureUploaded(songId, card);
      const startSample = Math.round(card.start * source.rate), endSample = Math.min(source.sampleCount, Math.round(card.end * source.rate));
      const key = `split:${source.assetId}:${startSample}-${endSample}:sw`, range = { startSample, endSample, sampleRateHz: source.rate };
      let job = (await startStemSeparation(songId, source.assetId, key, range, 'bs_roformer_sw')).job;
      // Same key returns the same saved request. After a failed one, Split again
      // asks for a new request chained to it (a finished GPU result is reused).
      for (let hop = 0; hop < 5 && (job.status === 'failed' || job.status === 'outcome_unknown'); hop++) {
        job = (await startStemSeparation(songId, source.assetId, `${key}:after:${job.id}`, range, 'bs_roformer_sw')).job;
      }
      while (job.status === 'accepted' || job.status === 'running') {
        await new Promise(resolve => setTimeout(resolve, 4000));
        job = (await listStemSeparationJobs(songId)).jobs.find(item => item.id === job.id) ?? job;
      }
      if (job.status !== 'succeeded') throw new Error(job.error?.message || `Splitting stopped (${job.status}).`);
      setCard(card.id, { split: { status: 'succeeded', stems: job.stems, startedAt: Date.now(), region } });
    } catch (cause) {
      setCard(card.id, { split: { status: 'failed', stems: [], error: cause instanceof Error ? cause.message : String(cause), startedAt: Date.now(), region } });
    }
  }

  /** A server waveform for a piece already saved in the draft Song. */
  async function loadPeaks(cardId: string, assetId: string) {
    try {
      const { songId } = await ensureDraft();
      setCard(cardId, { peaks: peaksFromLevels((await getAudioWorkbenchWaveform(songId, assetId)).waveformLevels) });
    } catch { setCard(cardId, { peaks: [0] }); }
  }
  /** Using a stem opens it as its own piece right below; the full mix stops being used. */
  function useStem(parent: Card, stem: EstimatedStemOutput) {
    const duration = stem.sampleCount / stem.sampleRateHz, id = crypto.randomUUID();
    const piece: Card = { id, name: `${stem.name[0].toUpperCase()}${stem.name.slice(1)} — ${parent.name}`, from: `${stem.name} stem of ${parent.name} (${fmt(parent.start)}–${fmt(parent.end)})`,
      duration, peaks: [], start: 0, end: Math.min(duration, 15), include: true, ...stemDefaults(stem.name),
      uploaded: { assetId: stem.assetId, rate: stem.sampleRateHz, sampleCount: stem.sampleCount, sha256: stem.sha256, contentUrl: stem.contentUrl, stemRole: stem.name } };
    const at = cards.findIndex(card => card.id === parent.id);
    if (at < 0) return;
    cards = [...cards.slice(0, at), { ...cards[at], include: false }, piece, ...cards.slice(at + 1)];
    void loadPeaks(id, stem.assetId);
  }
  /** Start a SheetSage2 transcription of one saved range. */
  async function startTranscription(songId: string, baseRevisionId: string, assetId: string, startSample: number, endSample: number, role: string, retain: (requestId: string) => void = () => {}) {
    const reference = (await addMusicReference(songId, { kind: 'audio', assetId, intendedRole: role, startSample, endSample, observations: '' })).reference;
    const requestId = crypto.randomUUID();
    // Kept before the POST: if it is accepted but the reply is lost, a retry reconciles this id.
    retain(requestId);
    return { requestId, reference, attempt: (await startAudioTranscription(songId, reference, baseRevisionId, requestId)).attempt };
  }
  /** Wait for a saved transcription to finish. It is read and recovered, never started again. */
  async function awaitTranscription(songId: string, requestId: string, attempt?: TranscriptionAttempt): Promise<string> {
    attempt ??= (await readAudioTranscription(songId, requestId)).attempt;
    for (let i = 0; i < 180 && !['completed', 'failed', 'cancelled', 'not_found', 'outcome_unknown'].includes(attempt.status); i++) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      attempt = (await readAudioTranscription(songId, requestId)).attempt;
      // The GPU job retains the notes; recover parses and saves them without re-running inference.
      if (attempt.status === 'response_available') attempt = (await recoverAudioTranscription(songId, requestId)).attempt;
    }
    if (attempt.status === 'outcome_unknown') throw Object.assign(new Error('The transcription outcome is unknown. It was not started again; check it in the Song before retrying.'), { keepRequest: true });
    if (attempt.status !== 'completed' || !attempt.result?.rawAbc) throw new Error(attempt.failure?.message || `Transcription ${attempt.status}: no usable notes came back.`);
    return attempt.result.rawAbc;
  }
  async function transcribeRange(songId: string, baseRevisionId: string, assetId: string, startSample: number, endSample: number, role: string) {
    const started = await startTranscription(songId, baseRevisionId, assetId, startSample, endSample, role);
    return { requestId: started.requestId, reference: started.reference, abc: await awaitTranscription(songId, started.requestId, started.attempt) };
  }
  /** Notes-first recreation: SheetSage2 transcribes the selection, then YuE2 plays
   * exactly those notes (no planner, no waveform reconstruction). The notes stay
   * on the card, so trying again only re-renders. */
  async function recreate(card: Card, style: string) {
    const region = `${card.start}-${card.end}`, prior = card.recreate?.region === region ? card.recreate : undefined, startedAt = Date.now();
    const update = (patch: Partial<NonNullable<Card['recreate']>>) => {
      const current = cards.find(item => item.id === card.id)?.recreate;
      setCard(card.id, { recreate: { ...(current?.region === region ? current : {}), status: 'running', startedAt, region, style, ...patch } as NonNullable<Card['recreate']> });
    };
    update({ stage: prior?.notes ? 'rendering' : 'transcribing', requestId: prior?.requestId, notes: prior?.notes, error: undefined, audioUrl: undefined, takeId: undefined });
    try {
      const { songId, baseRevisionId } = await ensureDraft();
      const source = await ensureUploaded(songId, card);
      const startSample = Math.round(card.start * source.rate), endSample = Math.min(source.sampleCount, Math.round(card.end * source.rate));
      // Saved before any GPU work, so a reload or retry resumes this request instead of starting another.
      const key = recreationKey(songId, source.assetId, startSample, endSample), stored = savedRecreation(key);
      let requestId = prior?.requestId ?? stored?.requestId, notes = prior?.notes ?? stored?.notes;
      if (!notes) {
        if (requestId) {
          // A request the server never recorded (404) may be replaced; any other read failure stops here.
          const existing = await readAudioTranscription(songId, requestId).then(result => result.attempt)
            .catch(error => { if (error?.code === 'not_found') return { status: 'not_found' } as TranscriptionAttempt; throw error; });
          // Only a request that verifiably never produced notes may be replaced.
          if (['failed', 'cancelled', 'not_found'].includes(existing.status)) requestId = undefined;
          else notes = { abc: await awaitTranscription(songId, requestId, existing) };
        }
        if (!requestId) {
          const started = await startTranscription(songId, baseRevisionId, source.assetId, startSample, endSample, `${card.part || 'lead'} riff`,
            id => { saveRecreation(key, { requestId: id }); update({ requestId: id }); });
          requestId = started.requestId;
          notes = { abc: await awaitTranscription(songId, requestId, started.attempt) };
        }
        saveRecreation(key, { requestId: requestId!, notes });
        update({ requestId, notes, stage: 'rendering' });
      }
      const instrument = RECREATE_INSTRUMENT[card.part] ?? 'other';
      // The saved generation (original or retry) for these notes and description is resumed while it runs or
      // after it succeeds; only a definite failure is retried, as a new request linked to it.
      const previous = stored?.generationId && stored.style === style && stored.instrument === instrument ? (await getGeneration(stored.generationId)).generation : null;
      if (previous?.status === 'failed' && (!previous.failureCode || previous.failureCode === 'outcome_unknown')) throw new Error('The last YuE2 run has an unknown outcome. It was not started again; check it in the Song first.');
      let generationId = previous && previous.status !== 'failed' ? previous.id : null;
      if (!generationId) {
        const render = (await renderAudioTranscription(songId, requestId!, instrument, style, previous?.status === 'failed' ? previous.id : undefined)).render;
        notes = { ...notes!, tempoBpm: render.tempoBpm, soundingNotes: render.soundingNotes };
        generationId = render.generationId;
      }
      saveRecreation(key, { requestId: requestId!, notes: notes!, style, instrument, generationId });
      update({ generationId, notes, stage: 'rendering' });
      const render = { generationId };
      // The result URL only answers once the generation is finished; poll its status first.
      let generation = (await getGeneration(render.generationId)).generation;
      for (let i = 0; i < 240 && !['succeeded', 'failed'].includes(generation.status); i++) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        generation = (await getGeneration(render.generationId)).generation;
      }
      if (generation.status !== 'succeeded') throw new Error(`YuE2 ${generation.status}${generation.failureMessage ? `: ${generation.failureMessage}` : ''}. The notes are kept; trying again only re-renders.`);
      const take = (await getGenerationResult(render.generationId)).takes[0];
      if (!take) throw new Error('YuE2 finished without a saved take.');
      saveRecreation(key, { requestId: requestId!, notes, style, instrument, generationId: render.generationId, takeId: take.id, audioUrl: take.audio.contentUrl });
      update({ status: 'succeeded', takeId: take.id, audioUrl: take.audio.contentUrl });
    } catch (cause) {
      update({ status: 'failed', error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  /** A finished recreation becomes its own piece (kept as-is): its Take joins the
   * Song's recordings with its lineage, not re-uploaded. */
  async function useRecreation(card: Card) {
    const takeId = card.recreate?.takeId; if (!takeId) return;
    try {
      const { songId } = await ensureDraft();
      const { source } = await addTakeAudioSource(songId, takeId), id = crypto.randomUUID(), duration = source.sampleCount / source.decodeSampleRateHz;
      // The parent may have been removed or changed while this was saving: use its current state.
      const current = cards.find(item => item.id === card.id);
      if (!current || current.recreate?.takeId !== takeId) return;
      const piece: Card = { id, name: `Recreation of ${card.name} (${fmt(card.start)}–${fmt(card.end)})`, from: `SheetSage2 notes → YuE2, take ${takeId.slice(0, 8)}`, duration, peaks: [], start: 0, end: duration,
        how: 'exact', take: card.take, part: card.part, include: true,
        uploaded: { assetId: source.asset.id, rate: source.decodeSampleRateHz, sampleCount: source.sampleCount, sha256: source.asset.sha256 ?? '', contentUrl: source.asset.contentUrl ?? `/v1/assets/${source.asset.id}/content` } };
      const at = cards.findIndex(item => item.id === card.id);
      cards = [...cards.slice(0, at), { ...current, include: false }, piece, ...cards.slice(at + 1)];
      void loadPeaks(id, source.asset.id);
    } catch (cause) { notice = `Could not use the recreation: ${cause instanceof Error ? cause.message : String(cause)}`; }
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    adding = true; notice = '';
    try {
      for (const file of Array.from(files)) {
        const card = await cardFromFile(file);
        cards = [...cards, card];
        // Upload right away; the server's waveform and exact length replace the quick estimate.
        if (!card.peaks.length) void ensureDraft().then(({ songId }) => ensureUploaded(songId, card)).then(saved => {
          if (!cards.some(item => item.id === card.id)) return;
          const duration = saved.sampleCount / saved.rate;
          setCard(card.id, { duration, end: Math.min(cards.find(item => item.id === card.id)!.end, duration) });
          return loadPeaks(card.id, saved.assetId);
        }).catch(cause => setCard(card.id, { peaks: [0], uploadError: cause instanceof Error ? cause.message : String(cause) }));
      }
    }
    catch (cause) { notice = `Could not read that audio: ${cause instanceof Error ? cause.message : String(cause)}`; }
    finally { adding = false; fileInput.value = ''; }
  }
  async function toggleRecord() {
    if (recording && recorder) { recorder.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [], rec = new MediaRecorder(stream);
      rec.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach(track => track.stop()); recording = false; recorder = null;
        const type = rec.mimeType || 'audio/webm', ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
        const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        await addFiles(Object.assign([new File(chunks, `Recording ${stamp}.${ext}`, { type: type.split(';')[0] })], { item: () => null }) as unknown as FileList);
      };
      rec.start(); recorder = rec; recording = true;
    } catch (cause) { notice = `Microphone unavailable: ${cause instanceof Error ? cause.message : String(cause)}`; }
  }
  /** Upload each card, save its region, and for a musical idea (riff/melody/groove)
   * transcribe that region with SheetSage2 and attach the notes to the Song first. */
  async function attach(songId: string, baseRevisionId: string, progress: (message: string) => void, mapped: (map: SongMap) => void): Promise<{ selections: ConversationSourceSelection[]; baseRevisionId: string; sources: { regionId: string; use: string; part?: string }[] }> {
    const selections: ConversationSourceSelection[] = [];
    const sources: { regionId: string; use: string; part?: string }[] = [];
    for (const card of cards.filter(item => item.include)) {
      const use = useFor(card), problem = selectionProblem(card);
      if (problem) throw new Error(`"${card.name}": ${problem}`);
      if (!use) throw new Error(`"${card.name}" is set to Recreate. Use its recreation as a piece, or change How, before creating.`);
      progress(`Saving ${card.name}…`);
      // Stems and recreations are already saved; their selection is a region inside them.
      const saved = await ensureUploaded(songId, card), assetId = saved.assetId, rate = saved.rate;
      const startSample = Math.round(card.start * rate), endSample = Math.min(saved.sampleCount, Math.round(card.end * rate));
      const region = (await createAudioRegion(songId, { sourceAssetId: assetId, startSample, endSample, sampleRateHz: rate, label: card.name, intent: use.intent, inspirationRole: use.intent === 'inspiration' ? use.inspirationRole : null })).region;
      if (transcribes(use)) {
        progress(`Transcribing the ${use.label} (SheetSage2)…`);
        const { requestId, reference } = await transcribeRange(songId, baseRevisionId, assetId, startSample, endSample, use.label);
        const attached = await attachAudioTranscription(songId, reference, baseRevisionId, requestId);
        if (attached.plan) baseRevisionId = attached.plan.currentRevision.id;
        mapped((await readSongMap(songId, requestId)).songMap);
      }
      selections.push({ kind: 'audio_region', id: region.id, role: use.role, semanticProgression: use.progression });
      sources.push({ regionId: region.id, use: use.key, ...(card.part ? { part: card.part } : {}) });
    }
    return { selections, baseRevisionId, sources };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;

  function load(): Result[] {
    try { const raw = JSON.parse(localStorage.getItem(STORE) ?? '[]'); return Array.isArray(raw) ? raw.map(item => ({ ...item, takes: [], status: 'working', message: '', priorTakeIds: Array.isArray(item.priorTakeIds) ? item.priorTakeIds : [] })) : []; }
    catch { return []; }
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(results.slice(0, 30).map(({ songId, name, prompt, createdAt, priorTakeIds }) => ({ songId, name, prompt, createdAt, priorTakeIds })))); } catch { /* per-viewer convenience only */ }
  }
  function songName(): string {
    if (title.trim()) return title.trim();
    const words = description.trim().split(/\s+/).slice(0, 6).join(' ');
    return words.length > 2 ? words : 'Untitled Song';
  }
  function requestText(): string {
    const parts = [`Make the audio now: ${description.trim()}`];
    for (const card of cards.filter(item => item.include)) {
      const use = useFor(card), range = `"${card.name}" (${fmt(card.start)}–${fmt(card.end)})`, part = card.part ? ` for the ${card.part} part` : '';
      if (!use) continue;
      // A selected musical idea reaches YuE2 as notes: transcribe -> score -> generate.
      if (transcribes(use)) parts.push(`Transcribe the ${use.label} in ${range} into a score and build the new music${part} from that score's notes and rhythm.`);
      else if (use.intent === 'inspiration') parts.push(`Use ${range} as a reference for ${use.label}${part}.`);
      else parts.push(`Use ${range} as ${use.label}${part}.`);
    }
    if (instrumental && !lyrics.trim()) parts.push('Instrumental, no vocals.');
    return parts.join(' ');
  }

  async function create() {
    if (submitting || !description.trim()) return;
    submitting = true; notice = '';
    const name = songName(), prompt = description.trim(), message = requestText();
    let songId = '';
    const progress = (text: string) => { results = results.map(item => item.songId === songId ? { ...item, message: text } : item); };
    try {
      const started = await ensureDraft();
      // The draft may have been saved (by an upload) before the title was typed. Renaming is
      // best effort: the runtime database role may not allow it, and it must never block Create.
      if (name !== draftName) await renameSong(started.songId, name).then(() => { draftName = name; }).catch(() => {});
      const song = { id: started.songId };
      songId = song.id;
      results = [{ songId, name, prompt, createdAt: new Date().toISOString(), status: 'working', takes: [], message: 'Preparing…', preparing: true }, ...results];
      save();
      const plan = { currentRevision: { id: started.baseRevisionId } };
      if (lyrics.trim()) await addMusicReference(song.id, { kind: 'lyrics', text: lyrics.trim(), intendedRole: 'vocal lyrics' });
      const attached = cards.length ? await attach(song.id, plan.currentRevision.id, progress, map => { results = results.map(item => item.songId === songId ? { ...item, songMap: map } : item); }) : { selections: [], baseRevisionId: plan.currentRevision.id, sources: [] };
      const { partList } = await readPartList(song.id, { request: message, instrumental: instrumental && !lyrics.trim(), sources: attached.sources });
      results = results.map(item => item.songId === songId ? { ...item, parts: partList.parts } : item);
      const sourceSelections = attached.selections;
      const referenceNotes = style.trim() ? `Style or influences: ${style.trim()}` : '';
      const priorTakeIds = (await listTakes(song.id)).takes.map(take => take.id);
      results = results.map(item => item.songId === songId ? { ...item, priorTakeIds } : item); save();
      progress('Sending to the producer…');
      await executeSongConversation(song.id, {
        baseRevisionId: attached.baseRevisionId,
        message,
        context: { kind: 'song', id: song.id },
        mode: 'conversation',
        executionPolicy: 'delegated',
        ...(sourceSelections.length ? { sourceSelections } : {}),
        ...(lyrics.trim() || referenceNotes ? { materials: { lyrics: lyrics.trim(), referenceNotes } } : {})
      }, crypto.randomUUID());
      results = results.map(item => item.songId === songId ? { ...item, preparing: false } : item);
      description = ''; title = ''; lyrics = ''; cards = []; draft = null; forgetDraft();
      schedule(1500);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      if (songId) results = results.map(item => item.songId === songId ? { ...item, status: 'failed', message: reason, preparing: false } : item);
      else notice = `Could not start: ${reason}`;
    } finally { submitting = false; }
  }

  /** Before any audio action exists, the planner request itself says whether it is still running. */
  async function planning(item: Result): Promise<Result> {
    const request = (await getCoproducerHistory(item.songId)).messages.filter(message => message.role === 'user').at(-1);
    if (!request) return { ...item, status: 'working', message: 'Planning…' };
    const { proposalRequest } = await getCoproducerProposalRequest(item.songId, request.id);
    if (!proposalRequest.terminal || proposalRequest.status === 'succeeded') return { ...item, status: 'working', message: 'Planning…' };
    return { ...item, status: 'failed', message: proposalRequest.error?.message || `Planning stopped (${proposalRequest.status}).` };
  }

  async function refresh(item: Result): Promise<Result> {
    try {
      const [listed, actions] = await Promise.all([listTakes(item.songId), listSongConversationActions(item.songId)]);
      const prior = new Set((item.priorTakeIds ?? []).map(id => id.toLowerCase())), takes = listed.takes.filter(take => !prior.has(take.id.toLowerCase()));
      const latest = [...actions.actions].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (takes.length) return { ...item, takes, status: 'ready', message: '' };
      if (!latest) return planning(item);
      if (WORKING.has(latest.status)) return { ...item, status: 'working', message: latest.label || 'Rendering…' };
      if (latest.status === 'succeeded' || latest.status === 'kept') return { ...item, status: 'working', message: 'Saving recording…' };
      return { ...item, status: 'failed', message: latest.error?.message || latest.blocker || `Stopped (${latest.status}).` };
    } catch (cause) {
      return { ...item, message: `Could not read status: ${cause instanceof Error ? cause.message : String(cause)}` };
    }
  }
  async function poll() {
    timer = null;
    results = await Promise.all(results.map(item => item.status === 'working' && !item.preparing ? refresh(item) : item));
    if (results.some(item => item.status === 'working')) schedule(8000);
  }
  function schedule(ms: number) { if (timer) clearTimeout(timer); timer = setTimeout(() => void poll(), ms); }
  function length(take: ControlTake) { const ms = take.generation.audioDurationMs; return ms ? `${Math.round(ms / 1000)}s` : ''; }
  function download(take: ControlTake) {
    const path = take.audio.contentUrl, url = path.startsWith('/control/') ? path : `/control${path.startsWith('/') ? '' : '/'}${path}`;
    const a = document.createElement('a'); a.href = url; a.download = `${take.name}.wav`; a.click();
  }

  onMount(() => { results = load(); if (results.length) void poll(); return () => { if (timer) clearTimeout(timer); }; });
</script>

<div class="create">
  <section class="panel" aria-label="Create music">
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected={mode === 'simple'} class:on={mode === 'simple'} onclick={() => mode = 'simple'}>Simple</button>
      <button role="tab" aria-selected={mode === 'advanced'} class:on={mode === 'advanced'} onclick={() => mode = 'advanced'}>Advanced</button>
    </div>

    <label class="field">
      <span>Describe the music</span>
      <textarea rows="4" bind:value={description} placeholder="Heavy drop-tuned groove metal riff at 120 BPM, tight drums, distorted bass…"></textarea>
    </label>

    <div class="add">
      <button onclick={() => fileInput.click()} disabled={adding || recording}>+ Upload audio</button>
      <button class:rec={recording} onclick={() => void toggleRecord()} disabled={adding}>{recording ? '■ Stop recording' : '● Record'}</button>
      <input bind:this={fileInput} type="file" accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg" multiple hidden onchange={event => void addFiles(event.currentTarget.files)} />
    </div>
    {#if adding}<p class="adding" role="status">Reading audio…</p>{/if}
    {#each cards as card, i (card.id)}
      <AudioCard {card} defaultStyle={description.trim()} onSplit={() => void split(card)} onUseStem={stem => useStem(card, stem)} onRecreate={text => void recreate(card, text)} onUseRecreation={() => void useRecreation(card)}
        onChange={next => cards = cards.map((c, j) => j === i ? next : c)} onRemove={() => cards = cards.filter((_, j) => j !== i)} />
    {/each}

    {#if mode === 'advanced'}
      <label class="field"><span>Title <small>optional</small></span><input bind:value={title} placeholder="Untitled Song" /></label>
      <label class="field"><span>Lyrics <small>optional — leave empty for instrumental</small></span><textarea rows="6" bind:value={lyrics}></textarea></label>
      <label class="field"><span>Style <small>optional</small></span><input bind:value={style} placeholder="groove metal, sludge, industrial" /></label>
    {/if}
    <label class="check"><input type="checkbox" bind:checked={instrumental} disabled={!!lyrics.trim()} /> Instrumental</label>

    {#if notice}<p class="notice" role="alert">{notice}</p>{/if}
    <button class="go" onclick={() => void create()} disabled={submitting || !description.trim()}>{submitting ? 'Starting…' : 'Create'}</button>
  </section>

  <section class="results" aria-label="Your creations">
    <h2>Your creations</h2>
    {#if !results.length}<p class="empty">Songs you create appear here. Each one is saved and opens in its Song.</p>{/if}
    <ul>
      {#each results as item (item.songId)}
        <li>
          <div class="meta">
            <strong>{item.name}</strong>
            <span class="prompt">{item.prompt}</span>
            {#if item.songMap}<span class="map">Song map: {[item.songMap.tempoBpm && `${item.songMap.tempoBpm} BPM`, item.songMap.key, item.songMap.meter, `${item.songMap.totalBars} bars`].filter(Boolean).join(' · ')}{item.songMap.sections.length ? ` — ${item.songMap.sections.map(section => `${section.name} ${section.bars}`).join(', ')}` : ''}</span>{/if}
            {#if item.status !== 'ready'}<span class="state" class:failed={item.status === 'failed'}>{item.status === 'working' ? '● ' : ''}{item.message}</span>{/if}
            {#if item.parts?.length}<span class="map">Parts: {item.parts.map(part => `${part.name}${part.origin === 'source' ? ' (your audio)' : part.sources.length ? ` (from your ${part.sources[0].use.replace('_', ' ')})` : ''}`).join(' · ')}</span>{/if}
          </div>
          {#each item.takes as take (take.id)}
            <div class="take">
              <button onclick={() => onPlay(take)}>▶ Play</button>
              <span>{take.name} {length(take)}</span>
              <button onclick={() => download(take)}>Download</button>
            </div>
          {/each}
          <button class="open" onclick={() => onOpenSong(item.songId)}>Open Song</button>
        </li>
      {/each}
    </ul>
  </section>
</div>

<style>
  .create{display:grid;grid-template-columns:minmax(300px,420px) 1fr;gap:16px;align-items:start}
  .panel,.results{border:1px solid var(--line);border-radius:12px;padding:16px;background:var(--panel)}
  .tabs{display:flex;gap:6px;margin-bottom:12px}.tabs button{border-radius:999px;padding:6px 14px}.tabs .on{background:var(--active-bg);border-color:var(--active-border)}
  .field{display:grid;gap:6px;margin-bottom:12px}.field span{color:var(--text-label);font-size:14px}.field small{color:var(--muted);font-weight:400}
  .field textarea,.field input{width:100%;background:var(--control-bg);border:1px solid var(--control-border);border-radius:8px;color:var(--text);padding:10px;font:inherit}
  .check{display:flex;align-items:center;justify-content:flex-start;gap:8px;margin-bottom:12px;color:var(--text-label)}.check input{width:auto;margin:0}
  .add{display:flex;gap:8px;margin-bottom:12px}.add button{flex:1;border-radius:999px}.add .rec{border-color:var(--danger);color:var(--danger)}.adding{color:var(--muted);font-size:13px}
  .go{width:100%;min-height:48px;font-size:16px;border-radius:999px;background:var(--active-bg);border-color:var(--active-border)}
  .notice{color:var(--danger)}
  .results h2{margin:0 0 12px;font-size:18px}.empty{color:var(--muted)}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
  li{border:1px solid var(--line);border-radius:10px;padding:12px;background:var(--card-bg);display:grid;gap:8px}
  .meta{display:grid;gap:4px}.prompt{color:var(--muted);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .state{font-size:13px;color:var(--cyan)}.state.failed{color:var(--danger)}
  .take{display:flex;align-items:center;gap:10px}.take span{flex:1;color:var(--text-label);font-size:14px}
  .open{justify-self:start}
  @media(max-width:800px){.create{grid-template-columns:1fr}}
.map{font-size:12px;color:var(--cyan)}
</style>
