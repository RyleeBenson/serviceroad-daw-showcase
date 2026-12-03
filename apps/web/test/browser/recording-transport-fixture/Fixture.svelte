<script lang="ts">
 import RecordingCapture from '../../../src/lib/workspace/RecordingCapture.svelte';
 import ArrangementAudition from '../../../src/lib/workspace/ArrangementAudition.svelte';
 import GlobalPlayer from '../../../src/lib/parity/GlobalPlayer.svelte';
 import type {ArrangementDocument} from '../../../src/lib/control-api';
 export let arrangement:ArrangementDocument;
 export let assets:Record<string,any>;
 let songId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',baseRevisionId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',recordingOpen=true,arrangementOpen=true;
 const tracks=[{id:'take-a',title:'Retained take A',url:'/take-a.wav'},{id:'take-b',title:'Retained take B',url:'/take-b.wav'}];
 let track=tracks[0];
</script>
<main>
 <p>Simulated recording and audio-transport fixture; no real hardware or audio output.</p>
 <button onclick={()=>songId='cccccccc-cccc-4ccc-8ccc-cccccccccccc'}>Switch Song</button>
 <button onclick={()=>baseRevisionId='ffffffff-ffff-4fff-8fff-ffffffffffff'}>Advance revision</button>
 <button onclick={()=>recordingOpen=!recordingOpen}>{recordingOpen?'Close recording':'Reopen recording'}</button>
 <button onclick={()=>arrangementOpen=!arrangementOpen}>{arrangementOpen?'Close arrangement':'Reopen arrangement'}</button>
 {#if recordingOpen}<RecordingCapture {songId} {baseRevisionId} savedTempo={{bpm:120,numerator:3,denominator:8}}/>{/if}
 {#if arrangementOpen}<ArrangementAudition {arrangement} {assets}/>{/if}
 <audio controls aria-label="Source preview" src="/source.wav"></audio>
 <GlobalPlayer {track} queue={tracks} onselect={id=>{track=tracks.find(item=>item.id===id)||tracks[0];}}/>
</main>
