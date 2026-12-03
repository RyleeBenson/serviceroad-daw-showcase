<script lang="ts">
  import AudioTransform from '../../../src/lib/workspace/AudioTransform.svelte';
  import type { AudioLibraryAsset } from '../../../src/lib/control-api';
  let songId='22222222-2222-4222-8222-222222222222', saved=0, visible=true;
  const source:AudioLibraryAsset={songId,role:'source',fileName:'Unfamiliar recording.wav',sampleCount:96037,decodeSampleRateHz:48000,waveformLevels:[],asset:{id:'33333333-3333-4333-8333-333333333333',sha256:'a'.repeat(64),channels:2,byteCount:768340,sampleRateHz:48000,contentType:'audio/wav',durationMs:2000.77,contentUrl:'/unused'}};
</script>
<main><p>Saved Takes: {saved}</p><button onclick={()=>songId='99999999-9999-4999-8999-999999999999'}>Switch Song</button><button onclick={()=>visible=!visible}>{visible?'Close':'Reopen'}</button>
{#if visible}<AudioTransform {songId} {source} baseRevisionId="44444444-4444-4444-8444-444444444444" region={{startSample:17,endSample:96020,sampleRateHz:48000}} onSaved={owner=>{if(owner===songId)saved++;}} />{/if}</main>
<style>:global(body){margin:8px;font-family:sans-serif;background:#17191e;color:#eee}:global(button),:global(select){max-width:100%}:global(main){max-width:700px}</style>
