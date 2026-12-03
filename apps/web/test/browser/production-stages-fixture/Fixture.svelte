<script lang="ts">
 import {onMount} from 'svelte';
 import type {SongPlanRead} from '$lib/control-api';
 import ProductionStages from '$lib/workspace/ProductionStages.svelte';
 import ProductionChoices from '$lib/workspace/ProductionChoices.svelte';
 export let initialPlan:SongPlanRead;
 export let parentMode=false;
 let plan=structuredClone(initialPlan),songId=initialPlan.songId,open=true,saved=0,working=false;
 const otherSongId='11111111-2222-4333-8444-555555555555';
 function switchSong(){songId=songId===initialPlan.songId?otherSongId:initialPlan.songId;plan={...structuredClone(initialPlan),songId};}
 onMount(()=>Object.assign(window,{__productionStagesHydrated:true}));
</script>
<main>
 <p>Offline stage fixture: actual hydrated UI, local durable stage engine and pure score compiler; synthetic source and SQL publication. No provider call, audio generation or musical qualification.</p>
 <button onclick={switchSong}>Switch Song</button>
 <button onclick={()=>plan={...plan,currentRevision:{...plan.currentRevision,id:'99999999-9999-4999-8999-999999999999',revisionNumber:20}}}>Advance Song revision</button>
 <button onclick={()=>open=!open}>{open?'Close stage workspace':'Reopen stage workspace'}</button>
 <p data-testid="saved-count">Saved callbacks: {saved}</p>
 <p data-testid="working">Working: {working}</p>
 <p data-testid="song-id">{songId}</p><p data-testid="revision-id">{plan.currentRevision.id}</p>
 <p data-testid="surface">{parentMode?'ProductionChoices parent':'ProductionStages component'}</p>
 <p data-testid="entry-pitch">{plan.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition.events.find(event=>event.id==='verse-a:entry')?.midi:''}</p>
 {#if open}
  {#if parentMode}<ProductionChoices {songId} {plan} inferenceEnabled={false} bind:working onSaved={value=>{plan=value;saved++;}}/>
  {:else}<ProductionStages {songId} {plan} bind:working onSaved={value=>{plan=value;saved++;}}/>{/if}
 {/if}
</main>
<style>main{font-family:sans-serif;max-width:900px;margin:auto;padding:24px}button{margin:5px;padding:8px}p{overflow-wrap:anywhere}</style>
