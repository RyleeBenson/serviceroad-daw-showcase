<script>
  import SongExports from '../../../src/lib/workspace/SongExports.svelte';
  let songId = '11111111-1111-4111-8111-111111111111';
  const revisionId = '22222222-2222-4222-8222-222222222222';
  const document = { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: 'Offline export UI fixture.' };
</script>
<main><h1>Offline export fixture</h1><p>Actual component; fixture API only.</p>
<button onclick={() => { songId = songId.startsWith('1') ? '33333333-3333-4333-8333-333333333333' : '11111111-1111-4111-8111-111111111111'; }}>Switch Song</button>
<SongExports {songId} {revisionId} revisionNumber={4} {document} />
</main>
<style>:global(body) { margin: 1rem; font-family: sans-serif; } main { max-width: 56rem; }</style>
