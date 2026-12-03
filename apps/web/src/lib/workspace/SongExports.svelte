<script lang="ts">
  import { onDestroy } from 'svelte';
  import { verifySongExportResponse } from './song-export.js';
  import { compositionExportAvailability } from './plan-midi-export.js';
  export let songId = '';
  export let revisionId = '';
  export let revisionNumber = 0;
  export let document: any = null;
  export let disabled = false;
  let families = ['project'];
  let selectedRange = false, startFrame = 0, endFrame = 0;
  let busy = false, error = '', notice = '';
  let controller: AbortController | null = null;
  let links: { path: string; role: string; url: string }[] = [];
  let packageUrl = '';
  let loadedKey = '';
  $: key = `${songId}:${revisionId}`;
  $: if (loadedKey !== key) { loadedKey = key; clear(); families = ['project']; selectedRange = false; error = ''; notice = ''; }
  $: audio = families.some(family => family === 'master' || family === 'stems');
  $: symbolic = compositionExportAvailability(document?.composition);
  function clear() { controller?.abort(); controller = null; busy = false; for (const link of links) URL.revokeObjectURL(link.url); links = []; if (packageUrl) URL.revokeObjectURL(packageUrl); packageUrl = ''; }
  onDestroy(clear);
  async function prepare() {
    if (busy) return;
    clear(); error = ''; notice = ''; const captured = key, owner = new AbortController(); controller = owner; busy = true;
    try {
      const selection = { revisionId, families: [...families], range: selectedRange && audio ? { startFrame, endFrame, sampleRateHz: document.arrangement.renderSampleRateHz } : null };
      const response = await fetch(`/control/v1/songs/${songId}/exports`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: owner.signal,
        body: JSON.stringify({ revisionId: selection.revisionId, families: selection.families, ...(selection.range ? { range: selection.range } : {}) }) });
      const result = await verifySongExportResponse(response, { songId, ...selection });
      if (owner.signal.aborted || captured !== key) return;
      links = result.files.map(file => ({ path: file.path, role: file.role, url: URL.createObjectURL(file.blob) }));
      packageUrl = URL.createObjectURL(result.blob);
      notice = `Verified ${links.length} ${links.length === 1 ? 'file' : 'files'} from saved revision ${revisionNumber}.`;
    } catch (cause) { if (!owner.signal.aborted && captured === key) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (controller === owner) { controller = null; busy = false; } }
  }
</script>

<details class="song-exports">
  <summary>Export saved Song</summary>
  <p>Choose files from saved revision {revisionNumber}. Unsaved edits are not included.</p>
  <fieldset disabled={disabled || busy}><legend>Files</legend>
    <label><input type="checkbox" bind:group={families} value="project" /> Song snapshot</label>
    <label><input type="checkbox" bind:group={families} value="midi" disabled={!symbolic.midi} /> MIDI notes</label>
    <label><input type="checkbox" bind:group={families} value="score" disabled={!symbolic.score} /> Complete score (ABC notation)</label>
    <label><input type="checkbox" bind:group={families} value="master" disabled={!document?.arrangement} /> Saved audio mix (WAV)</label>
    <label><input type="checkbox" bind:group={families} value="stems" disabled={!document?.arrangement} /> Aligned audio tracks (WAV)</label>
    {#if audio}<label><input type="checkbox" bind:checked={selectedRange} /> Select an audio frame range</label>
      {#if selectedRange}<div class="range"><label>Start frame<input type="number" min="0" step="1" bind:value={startFrame} /></label><label>End frame<input type="number" min="1" step="1" bind:value={endFrame} /></label></div><p>At {document?.arrangement?.renderSampleRateHz} frames per second. MIDI and notation keep the complete written score.</p>{/if}
    {/if}
  </fieldset>
  {#if !symbolic.midi}<p class="scope">{symbolic.midiReason}</p>{/if}
  {#if !symbolic.score}<p class="scope">{symbolic.scoreReason}</p>{/if}
  {#if families.includes('midi') || families.includes('score')}<p class="scope">The server checks the complete saved score before export. MIDI preserves written pitches, timing, ties and track names, with no promised instrument sound. Legacy percussion without an explicit drum mapping cannot be exported as MIDI; ABC retains its written notation without inventing a kit mapping.</p>{/if}
  <p class="scope">When selected, the snapshot keeps this revision and lists required source files and instruments; those files and earlier revisions are not bundled. It is not a complete portable backup.</p>
  {#if audio}<p class="scope">WAV files use the saved audio clips, level, balance and fades. They do not render instrument parts from notation or add proposed effects. Track files retain their original or estimated-source labels, share one start and length, and are converted separately to 16-bit stereo.</p>{/if}
  <button onclick={prepare} disabled={disabled || busy || families.length === 0 || (selectedRange && audio && (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || endFrame <= startFrame))}>{busy ? 'Preparing and checking files…' : 'Prepare export'}</button>
  {#if busy}<button onclick={() => { clear(); notice = 'Download cancelled. Any local render already in progress may finish, but it will not change your Song.'; }}>Cancel download</button>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if packageUrl}<p><a href={packageUrl} download={`song-revision-${revisionNumber}.srexport.json`}>Download verified package</a></p><ul>{#each links as link (link.path)}<li><a href={link.url} download={link.path}>{link.path}</a></li>{/each}</ul>{/if}
</details>

<style>
  .song-exports { margin-block: 1rem; border: 1px solid var(--border, #536273); border-radius: .5rem; padding: .75rem; }
  summary { cursor: pointer; font-weight: 600; }
  fieldset { display: flex; flex-wrap: wrap; gap: .75rem; margin-block: .75rem; min-width: 0; }
  label { display: flex; gap: .4rem; align-items: center; max-width: 100%; }
  input[type='checkbox'] { flex-shrink: 0; }
  .range { display: flex; flex-wrap: wrap; gap: .75rem; width: 100%; }
  .range label { flex-direction: column; align-items: start; }
  input[type='number'] { width: min(12rem, 100%); box-sizing: border-box; }
  .scope { font-size: .9rem; opacity: .85; }
  button { margin: .25rem .5rem .25rem 0; }
  a { overflow-wrap: anywhere; }
</style>
