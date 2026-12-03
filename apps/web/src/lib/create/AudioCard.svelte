<script lang="ts" context="module">
  import type { EstimatedStemOutput, EstimatedStemRole } from '$lib/control-api';
  import { fmt, type How, type Part, type Take } from './pieces';

  export type Card = { id: string; name: string; duration: number; peaks: number[]; start: number; end: number;
    how: How; take: Take; part: Part;
    /** False once a stem or recreation taken from this piece is used instead. */
    include: boolean;
    /** A local upload or recording; saved to the draft Song on first need. */
    file?: File;
    /** Where this piece is saved in the draft Song (set at once for stems and recreations). */
    uploaded?: { assetId: string; rate: number; sampleCount: number; sha256: string; contentUrl: string; stemRole?: EstimatedStemRole };
    uploadError?: string;
    /** Lineage shown on the card, e.g. "Guitar stem of song.mp3 (0:00–3:56)". */
    from?: string;
    split?: { status: 'running' | 'succeeded' | 'failed'; stems: EstimatedStemOutput[]; error?: string; startedAt: number; region: string };
    /** Notes-first: SheetSage2 transcribes the selection, then YuE2 plays those exact notes. */
    recreate?: { status: 'running' | 'succeeded' | 'failed'; stage?: 'transcribing' | 'rendering'; requestId?: string;
      notes?: { abc: string; tempoBpm?: number; soundingNotes?: number }; generationId?: string; takeId?: string; audioUrl?: string;
      error?: string; startedAt: number; region: string; style: string } };
  // Ten minutes matches the separator's input limit, so a whole song can be split.
  export const MIN_REGION = 1, MAX_REGION = 600;

  const newCard = (file: File, duration: number, peaks: number[]): Card =>
    ({ id: crypto.randomUUID(), file, name: file.name, duration, peaks, start: 0, end: Math.min(duration, 15), how: 'reference', take: 'riff', part: '', include: true });
  /** The card appears from the file's own length at once (no full decode, which takes many seconds
   * for a long song); its waveform and exact length come from the server once uploaded. Recordings
   * from the microphone carry no length, so those short files are decoded here instead. */
  export async function cardFromFile(file: File): Promise<Card> {
    const duration = await new Promise<number>(resolve => {
      const audio = new Audio(), url = URL.createObjectURL(file), done = (value: number) => { URL.revokeObjectURL(url); resolve(value); };
      audio.preload = 'metadata'; audio.onloadedmetadata = () => done(audio.duration); audio.onerror = () => done(NaN); audio.src = url;
    });
    if (Number.isFinite(duration) && duration > 0) return newCard(file, duration, []);
    const context = new AudioContext();
    try {
      const audio = await context.decodeAudioData(await file.arrayBuffer());
      const data = audio.getChannelData(0), bins = 400, size = Math.max(1, Math.floor(data.length / bins)), peaks: number[] = [];
      for (let i = 0; i < bins; i++) { let max = 0; for (let j = i * size; j < Math.min(data.length, (i + 1) * size); j++) max = Math.max(max, Math.abs(data[j])); peaks.push(max); }
      const top = Math.max(...peaks, 1e-6);
      return newCard(file, audio.duration, peaks.map(p => p / top));
    } finally { void context.close(); }
  }
  export { fmt };
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { HOWS, PARTS, TAKES, fitChoices, howsFor, selectionProblem, summary, takesFor } from './pieces';
  export let card: Card;
  export let onChange: (card: Card) => void;
  export let onRemove: () => void;
  export let onSplit: () => void;
  export let onUseStem: (stem: EstimatedStemOutput) => void;
  export let onRecreate: (style: string) => void;
  export let onUseRecreation: () => void;
  export let defaultStyle = '';

  let strip: HTMLDivElement;
  let drag: null | { kind: 'start' | 'end' | 'move'; x: number; start: number; end: number } = null;
  let player: HTMLAudioElement | null = null, playing = false, position = 0;
  const control = (path: string) => path.startsWith('/control/') ? path : `/control${path.startsWith('/') ? '' : '/'}${path}`;
  let url = '';
  $: url = url || (card.file ? URL.createObjectURL(card.file) : card.uploaded ? control(card.uploaded.contentUrl) : '');
  $: left = (card.start / card.duration) * 100;
  $: width = ((card.end - card.start) / card.duration) * 100;
  $: hows = howsFor(card.part);
  $: takes = TAKES.filter(item => takesFor(card.part).includes(item.key));
  $: sentence = summary(card);

  function clamp(start: number, end: number) {
    start = Math.max(0, Math.min(start, card.duration - MIN_REGION));
    end = Math.max(start + MIN_REGION, Math.min(end, card.duration, start + MAX_REGION));
    return { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 };
  }
  function set(start: number, end: number) { onChange({ ...card, ...clamp(start, end) }); }
  function seconds(event: PointerEvent) { const box = strip.getBoundingClientRect(); return ((event.clientX - box.left) / box.width) * card.duration; }
  function down(event: PointerEvent, kind: 'start' | 'end' | 'move') {
    event.stopPropagation(); (event.target as Element).setPointerCapture(event.pointerId);
    drag = { kind, x: seconds(event), start: card.start, end: card.end };
  }
  function stripDown(event: PointerEvent) {
    const at = seconds(event), span = card.end - card.start;
    set(at - span / 2, at + span / 2);
  }
  function move(event: PointerEvent) {
    if (!drag) return;
    const delta = seconds(event) - drag.x;
    if (drag.kind === 'start') set(drag.start + delta, drag.end);
    else if (drag.kind === 'end') set(drag.start, drag.end + delta);
    else { const span = drag.end - drag.start, start = Math.max(0, Math.min(drag.start + delta, card.duration - span)); set(start, start + span); }
  }
  let stemPlayer: HTMLAudioElement | null = null, playingStem = '';
  function playStem(stem: EstimatedStemOutput) {
    stemPlayer?.pause();
    if (playingStem === stem.name) { playingStem = ''; return; }
    stemPlayer = new Audio(control(stem.contentUrl)); stemPlayer.onended = () => playingStem = '';
    void stemPlayer.play(); playingStem = stem.name;
  }
  let recreationPlayer: HTMLAudioElement | null = null, playingRecreation = false;
  function playRecreation() {
    if (playingRecreation) { recreationPlayer?.pause(); playingRecreation = false; return; }
    const audio = card.recreate?.audioUrl; if (!audio) return;
    recreationPlayer = new Audio(control(audio)); recreationPlayer.onended = () => playingRecreation = false;
    void recreationPlayer.play(); playingRecreation = true;
  }
  $: regionKey = `${card.start}-${card.end}`;
  $: stale = card.split && card.split.region !== regionKey;
  // A finished or failed recreation belongs to its range and description; changing either offers a new one.
  $: recreateStale = card.recreate && (card.recreate.region !== regionKey || (card.recreate.status !== 'running' && card.recreate.style !== style.trim()));
  $: problem = selectionProblem(card);
  let style = '';
  $: if (!style && (card.recreate?.style || defaultStyle)) style = card.recreate?.style || defaultStyle;
  let now = Date.now(), tick: ReturnType<typeof setInterval> | null = null;
  $: running = card.split?.status === 'running' || card.recreate?.status === 'running';
  $: if (running && !tick) tick = setInterval(() => now = Date.now(), 1000);
  $: if (!running && tick) { clearInterval(tick); tick = null; }
  onDestroy(() => { if (tick) clearInterval(tick); stemPlayer?.pause(); player?.pause(); recreationPlayer?.pause(); });

  function toggle() {
    if (playing) { player?.pause(); playing = false; return; }
    if (!url) return;
    player ??= new Audio(url);
    player.currentTime = card.start; void player.play(); playing = true;
    player.ontimeupdate = () => { if (!player) return; position = player.currentTime; if (player.currentTime >= card.end) { player.pause(); playing = false; } };
  }
  const label = (stem: string) => stem[0].toUpperCase() + stem.slice(1);
</script>

<div class="card" class:excluded={!card.include}>
  <header>
    <button class="play" onclick={toggle} aria-label={playing ? 'Stop' : 'Play selection'} disabled={!url}>{playing ? '■' : '▶'}</button>
    <div class="title"><strong title={card.name}>{card.name}</strong>{#if card.from}<small>{card.from}</small>{/if}</div>
    <button class="remove" onclick={onRemove} aria-label="Remove audio">✕</button>
  </header>
  <div class="strip" bind:this={strip} onpointerdown={stripDown} onpointermove={move} onpointerup={() => drag = null} role="slider" aria-label="Selected region" aria-valuemin={0} aria-valuemax={card.duration} aria-valuenow={card.start} tabindex="0">
    {#if card.peaks.length}
      <svg viewBox="0 0 400 40" preserveAspectRatio="none" aria-hidden="true">
        {#each card.peaks as peak, i}<rect x={i} y={20 - peak * 19} width="0.7" height={Math.max(0.5, peak * 38)} />{/each}
      </svg>
    {:else}<span class="loading">Saving and reading the waveform…</span>{/if}
    <div class="region" style:left="{left}%" style:width="{width}%" onpointerdown={event => down(event, 'move')} role="presentation">
      <span class="handle start" onpointerdown={event => down(event, 'start')} role="presentation"></span>
      <span class="handle end" onpointerdown={event => down(event, 'end')} role="presentation"></span>
    </div>
    {#if playing}<span class="playhead" style:left="{(position / card.duration) * 100}%"></span>{/if}
  </div>
  <footer>
    <label>From <input type="number" step="0.1" min="0" value={card.start} onchange={event => set(+event.currentTarget.value, card.end)} /></label>
    <label>to <input type="number" step="0.1" min="0" value={card.end} onchange={event => { const end = +event.currentTarget.value; set(Math.max(card.start, end - MAX_REGION), end); }} /></label>
    <button class="whole" onclick={() => set(0, card.duration)} disabled={card.start === 0 && card.end >= Math.min(card.duration, MAX_REGION)}>Whole</button>
    <span class="len">{fmt(card.end - card.start)} of {fmt(card.duration)}</span>
  </footer>
  <div class="choices">
    <label>Part
      <select value={card.part} onchange={event => onChange(fitChoices({ ...card, part: event.currentTarget.value as Part }))}>
        <option value="">Auto</option>
        {#each PARTS as part}<option value={part}>{label(part)}</option>{/each}
      </select>
    </label>
    <label>How
      <select value={card.how} onchange={event => onChange({ ...card, how: event.currentTarget.value as How })}>
        {#each HOWS.filter(item => hows.includes(item.key)) as item}<option value={item.key}>{item.label}</option>{/each}
      </select>
    </label>
    {#if card.how === 'reference'}
      <label>Take
        <select value={card.take} onchange={event => onChange({ ...card, take: event.currentTarget.value as Take })}>
          {#each takes as item}<option value={item.key}>{item.label}</option>{/each}
        </select>
      </label>
    {/if}
    <label class="include"><input type="checkbox" checked={card.include} onchange={event => onChange({ ...card, include: event.currentTarget.checked })} /> Use in song</label>
  </div>
  {#if card.uploadError}<p class="err" role="alert">Could not save this audio yet: {card.uploadError}</p>{/if}
  <p class="sentence">{sentence}</p>
  {#if problem}<p class="err" role="alert">{problem}</p>{/if}
  {#if card.how === 'recreate'}
    <div class="recreate">
      <label>Sound description <input bind:value={style} placeholder="Heavy distorted electric guitar, drop-tuned groove metal riff" /></label>
      {#if card.recreate?.notes && !recreateStale}
        <details class="notes"><summary>Transcribed notes{card.recreate.notes.tempoBpm ? ` · ${card.recreate.notes.tempoBpm} BPM` : ''}{card.recreate.notes.soundingNotes ? ` · ${card.recreate.notes.soundingNotes} notes` : ''} (SheetSage2)</summary><pre>{card.recreate.notes.abc}</pre></details>
      {/if}
      {#if card.recreate?.status === 'running' && !recreateStale}
        <span class="working">● {card.recreate.stage === 'rendering' ? `Playing ${card.recreate.notes?.soundingNotes ?? 'the'} transcribed notes with YuE2 on the T4…` : `Transcribing ${fmt(card.end - card.start)} into notes (SheetSage2)…`} {Math.round((now - card.recreate.startedAt) / 1000)}s</span>
      {:else if card.recreate?.status === 'succeeded' && !recreateStale}
        <div class="stem">
          <button class="play" onclick={playRecreation} aria-label="Play recreation">{playingRecreation ? '■' : '▶'}</button>
          <span class="name">Recreation of {fmt(card.start)}–{fmt(card.end)}</span>
          {#if card.recreate.audioUrl}<a href={control(card.recreate.audioUrl)} download="recreation.wav">Download</a>{/if}
          <button onclick={onUseRecreation}>Use as its own piece</button>
        </div>
      {:else}
        <button class="split" onclick={() => onRecreate(style.trim())} disabled={!!problem || !style.trim()}>{card.recreate?.status === 'failed' && !recreateStale ? 'Try recreating again' : 'Recreate this selection'}</button>
        {#if card.recreate?.status === 'failed' && !recreateStale}<span class="err">{card.recreate.error}</span>{/if}
      {/if}
    </div>
  {/if}
  {#if card.file}<!-- only original uploads/recordings split; stems and recreations are already one part -->
    <div class="stems">
      {#if !card.split || stale || card.split.status === 'failed'}
        <button class="split" onclick={onSplit}>{stale ? 'Split the new selection' : card.split?.status === 'failed' ? 'Try splitting again' : 'Split into stems'}</button>
        {#if card.split?.status === 'failed'}<span class="err">{card.split.error}</span>{/if}
      {:else if card.split.status === 'running'}
        <span class="working">● Splitting {fmt(card.end - card.start)} into six stems on the T4… {Math.round((now - card.split.startedAt) / 1000)}s</span>
      {:else}
        <span class="label">Stems (estimates; may have bleed). Use one to work with it as its own piece.</span>
        {#each card.split.stems as stem (stem.name)}
          <div class="stem">
            <button class="play" onclick={() => playStem(stem)} aria-label="Play {stem.label}">{playingStem === stem.name ? '■' : '▶'}</button>
            <span class="name">{label(stem.name)}</span>
            <a href={control(stem.contentUrl)} download={stem.fileName}>Download</a>
            <button onclick={() => onUseStem(stem)}>Use</button>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .card{border:1px solid var(--line);border-radius:10px;padding:10px;background:var(--card-bg);display:grid;gap:8px;margin-bottom:10px}
  .card.excluded{opacity:.6}
  header{display:flex;align-items:center;gap:8px}
  .title{flex:1;min-width:0;display:grid}.title strong,.title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.title strong{font-size:14px}.title small{font-size:12px;color:var(--muted)}
  .play,.remove{width:32px;height:32px;padding:0;border-radius:999px;flex:none}
  .strip{position:relative;height:56px;border-radius:6px;background:var(--control-bg);touch-action:none;cursor:pointer;overflow:hidden}
  svg{position:absolute;inset:0;width:100%;height:100%;fill:var(--muted)}
  .loading{position:absolute;inset:0;display:grid;place-items:center;font-size:12px;color:var(--muted)}
  .region{position:absolute;top:0;bottom:0;background:rgba(66,232,213,.18);border:2px solid var(--cyan);border-radius:4px;cursor:grab}
  .handle{position:absolute;top:0;bottom:0;width:10px;cursor:ew-resize;background:var(--cyan);opacity:.85}.handle.start{left:-5px}.handle.end{right:-5px}
  .playhead{position:absolute;top:0;bottom:0;width:2px;background:var(--text);pointer-events:none}
  footer,.choices{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:13px;color:var(--text-label)}
  footer label,.choices label{display:flex;align-items:center;gap:4px}
  footer input{width:72px;background:var(--control-bg);border:1px solid var(--control-border);color:var(--text);border-radius:6px;padding:4px}
  .choices select{background:var(--control-bg);border:1px solid var(--control-border);color:var(--text);border-radius:8px;padding:6px}
  .include{white-space:nowrap}.include input{margin:0;width:auto}
  .len{color:var(--text)}
  .sentence{margin:0;font-size:13px;color:var(--cyan)}
  .recreate{display:grid;gap:6px;font-size:13px}.recreate label{display:grid;gap:4px;color:var(--text-label)}
  .recreate input{background:var(--control-bg);border:1px solid var(--control-border);color:var(--text);border-radius:6px;padding:6px;font:inherit}
  .notes summary{cursor:pointer;color:var(--text-label)}.notes pre{max-height:180px;overflow:auto;font-size:11px;background:var(--control-bg);padding:8px;border-radius:6px;margin:4px 0 0}
  .stems{display:grid;gap:6px;border-top:1px solid var(--line);padding-top:8px;font-size:13px}
  .split{justify-self:start;border-radius:999px}.working{color:var(--cyan)}.err{color:var(--danger)}.label{color:var(--muted)}
  .stem{display:flex;align-items:center;gap:8px}.stem .name{flex:1;color:var(--text)}.stem a{color:var(--text-label)}
  .whole{padding:4px 10px;border-radius:999px;font-size:12px}
</style>
