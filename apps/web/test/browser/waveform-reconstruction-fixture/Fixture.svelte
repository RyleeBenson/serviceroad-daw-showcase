<script>
  import { onMount } from 'svelte';
  import DurableAudioWorkbench from '../../../src/lib/workspace/DurableAudioWorkbench.svelte';
  import '../../../src/app.css';
  export let fixtureMode = 'unknown';
  let songId = 'fixture-song', saved = 0;
  onMount(() => { Object.assign(window, { __waveformHydrated: true }); });
</script>
<main><aside class="fixture-scope" data-testid="fixture-scope">{#if fixtureMode === 'synthetic-transport'}<strong>Synthetic transport fixture</strong><p>Deterministic, non-musical PCM markers. No private G06 audio, no engine run, and no evidence of music quality. Every job response below is simulated.</p>{:else if fixtureMode === 'private-g06'}<strong>Private G06 fixture</strong><p>Exact retained G06 Full original and reconstruction bytes. Every job response is simulated. This is browser coverage, not a new engine run or listening approval.</p>{:else}<strong>Unspecified offline fixture</strong><p>No engine or musical-quality claim is valid for this test screen.</p>{/if}</aside><h1>Original audio → reconstruction</h1><button onclick={() => songId = songId === 'fixture-song' ? 'other-song' : 'fixture-song'}>Switch Song</button><span data-testid="saved-count">Saved callbacks: {saved}</span><DurableAudioWorkbench {songId} onReconstructionSaved={() => saved++}/></main>
<style>.fixture-scope{border:2px solid #c8aa53;border-radius:10px;background:#302918;color:#ffe9a8;padding:14px;margin-bottom:18px}.fixture-scope strong{font-size:17px}.fixture-scope p{margin:6px 0 0;font-size:13px;line-height:1.5}main{max-width:1180px;margin:auto;padding:24px}h1{font-size:27px}main>button{margin:8px 12px 18px 0}</style>
