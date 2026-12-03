<script lang="ts">
  import type {SongPlanRead} from '$lib/control-api';
  import type {MusicReference} from '$lib/phase-a-api';
  import { onMount } from 'svelte';
  import ProductionChoices from '../../../src/lib/workspace/ProductionChoices.svelte';
  import ReferenceFindings from '../../../src/lib/workspace/ReferenceFindings.svelte';
  import { songId as firstSongId, otherSongId, initialPlan, reference as fixtureReference } from './data.mjs';
  export let startingPlan:SongPlanRead = initialPlan as unknown as SongPlanRead;
  export let uppercaseSong=false;
  export let inferenceEnabled=true;
  const reference = fixtureReference as unknown as MusicReference;
  let songId = uppercaseSong?firstSongId.toUpperCase():firstSongId, plan = structuredClone(startingPlan), open = true, saved = 0;
  function switchSong() { songId = songId.toLowerCase() === firstSongId ? otherSongId : firstSongId; plan = structuredClone(songId.toLowerCase() === firstSongId ? startingPlan : {songId:otherSongId,currentRevision:{id:'88888888-8888-4888-8888-888888888888',document:{schemaVersion:2}}} as unknown as SongPlanRead); }
  onMount(() => { Object.assign(window,{__producerEvidenceHydrated:true}); });
</script>
<main>
  <aside data-testid="fixture-scope">Offline synthetic UI fixture. Original playback/download bytes are deterministic silence. API responses and musical observations are mocked. No live provider or musical qualification.</aside>
  <h1>Source evidence and production choices</h1>
  <button onclick={switchSong}>Switch Song</button>
  <button onclick={()=>plan={...plan,currentRevision:{...plan.currentRevision,id:'99999999-9999-4999-8999-999999999999',revisionNumber:3}}}>Advance Song revision</button>
  <button onclick={() => open = !open}>{open ? 'Close workspace' : 'Reopen workspace'}</button>
  <p data-testid="saved-count">Saved callbacks: {saved}</p><p data-testid="current-song">{songId}</p>
  <p data-testid="current-revision">{plan.currentRevision.id}</p>
  {#if open}
    {#if songId.toLowerCase() === firstSongId}<ReferenceFindings {reference}/>{/if}
    <ProductionChoices {songId} {plan} {inferenceEnabled} onSaved={value => {plan=value;saved++;}}/>
  {/if}
</main>
<style>main{max-width:1000px;padding:24px;margin:auto;background:#171821;color:#ddd;font-family:sans-serif}aside{background:#3b321a;border:1px solid #bca452;padding:14px;line-height:1.5}button{padding:8px;margin:8px}p{overflow-wrap:anywhere}</style>
