<script lang="ts">
 import RecordingCapture from '../../../src/lib/workspace/RecordingCapture.svelte';
 export let scope='Simulated recording UI fixture; no hardware capture or real storage.';
 let songId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',open=true;
 let saves:string[]=[];
</script>
<main>
 <p>{scope}</p>
 <button onclick={()=>songId='cccccccc-cccc-4ccc-8ccc-cccccccccccc'}>Switch Song</button>
 <button onclick={()=>open=!open}>{open?'Close':'Reopen'}</button>
 <p>Saved owners: {saves.join(', ')}</p>
 {#if open}<RecordingCapture {songId} baseRevisionId="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" onSaved={(owner,id)=>saves=[...saves,owner]}/>{/if}
</main>
