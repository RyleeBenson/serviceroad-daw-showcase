<script lang="ts">
 import AudioListening from '../../../src/lib/workspace/AudioListening.svelte';
 import ReferenceFindings from '../../../src/lib/workspace/ReferenceFindings.svelte';
 import {reference as source,songId as initialSong,otherSongId,baseRevisionId} from '../producer-evidence-fixture/data.mjs';
 import type {MusicReference} from '$lib/phase-a-api';
 export let uppercase=false;
 export let blocked=false;
 let songId=uppercase?initialSong.toUpperCase():initialSong,revision=baseRevisionId,reference=structuredClone(source) as unknown as MusicReference,open=true,working=false,saves=0;
 delete reference.audioObservationSet;
</script>
<main><p>Offline listening UI fixture. Responses and findings are synthetic; no live inference.</p><button onclick={()=>open=!open}>{open?'Close':'Reopen'}</button><button onclick={()=>songId=otherSongId}>Switch Song</button><button onclick={()=>revision='99999999-9999-4999-8999-999999999999'}>Change revision</button><p>Saved findings: {saves}</p><p>Working: {working}</p>
{#if open}<AudioListening {songId} baseRevisionId={revision} {reference} disabled={blocked} bind:working onSaved={async result=>{saves++;if(result.reference)reference=result.reference;if(result.plan)revision=result.plan.currentRevision.id;}}/>{#if reference.audioObservationSet}<ReferenceFindings {reference}/>{/if}{/if}</main>
