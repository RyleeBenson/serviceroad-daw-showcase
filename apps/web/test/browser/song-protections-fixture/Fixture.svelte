<script lang="ts">
 import {onMount} from 'svelte';
 import type {SongPlanRead} from '$lib/control-api';
 import SongProtections from '$lib/workspace/SongProtections.svelte';
 export let initialPlan:SongPlanRead;
 let plan=structuredClone(initialPlan),songId=initialPlan.songId,open=true,saved=0,working=false;
 onMount(()=>Object.assign(window,{__protectionsHydrated:true}));
</script>
<main>
 <h1>Offline saved protection fixture</h1>
 <p>Hydrated UI and actual revision writer; synthetic SQL, no live storage or provider.</p>
 <button onclick={()=>plan={...plan,currentRevision:{...plan.currentRevision,id:'99999999-9999-4999-8999-999999999999',revisionNumber:20}}}>Advance local Song</button>
 <button onclick={()=>songId=songId===initialPlan.songId?'11111111-2222-4333-8444-555555555555':initialPlan.songId}>Switch Song</button>
 <button onclick={()=>open=!open}>{open?'Close protection panel':'Reopen protection panel'}</button>
 <p data-testid="saved-count">Saved callbacks: {saved}</p><p data-testid="working">Working: {working}</p><p data-testid="revision">{plan.currentRevision.id}</p>
 {#if open}<SongProtections {songId} {plan} bind:working onSaved={next=>{plan=next;saved++;}} onRefresh={()=>{}}/>{/if}
</main>
<style>main{font-family:sans-serif;max-width:900px;margin:auto;padding:20px}button{margin:4px}p{overflow-wrap:anywhere}</style>
