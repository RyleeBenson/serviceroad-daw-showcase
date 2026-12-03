<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import type { ArrangementRenderReceipt, ArrangementRenderRecord } from '$lib/control-api';
  import { recordingProtectionSummary } from './arrangement-recording-protection';
  export let render: ArrangementRenderReceipt | ArrangementRenderRecord;
  $: state = recordingProtectionSummary(render);
</script>
{#if state === 'verified' && render.recordingProtection}
  <section class="proof" aria-label="Exact recording export proof">
    <strong>Exact recording verified in this export</strong>
    <p>The server compared original and final WAV samples in {render.recordingProtection.regions.length} protected passage{render.recordingProtection.regions.length === 1 ? '' : 's'}. The protected original samples are unchanged in this saved WAV.</p>
    <SupportDetails label="Support details · recording protection">
    <p>Plan revision {render.planRevisionId}</p>
    {#each render.recordingProtection.regions as region (region.clipId)}
      <details><summary>{region.frameCount.toLocaleString()} unchanged frames · clip {region.clipId.slice(0, 8)}</summary>
        <dl><dt>Original Asset</dt><dd>{region.assetId}</dd><dt>Original file SHA-256</dt><dd>{region.sourceSha256}</dd><dt>Original frame range</dt><dd>{region.sourceStartFrame.toLocaleString()}–{region.sourceEndFrame.toLocaleString()} (end excluded)</dd><dt>Export frame range</dt><dd>{region.timelineStartFrame.toLocaleString()}–{region.timelineEndFrame.toLocaleString()} (end excluded)</dd><dt>Matching decoded PCM SHA-256</dt><dd>{region.sourcePcmSha256}</dd></dl>
      </details>
    {/each}
    </SupportDetails>
    <small>Original files remain retained. This verifies selected master samples, not a new generated performance or musical quality.</small>
  </section>
{:else if state === 'invalid'}
  <p class="proof-warning" role="alert">This receipt has incomplete or mismatched exact-recording evidence. It cannot confirm unchanged samples. The saved WAV remains available.</p>
{:else}
  <p class="proof-note">No exact-master sample proof was recorded for this export. Original source recordings remain retained.</p>
{/if}
<style>
  .proof { border:1px solid var(--line); border-left:3px solid var(--cyan); border-radius:8px; padding:10px; display:grid; gap:7px; }
  .proof strong { font-size:11px; color:var(--text-strong); }
  .proof p,.proof small,.proof-note,.proof-warning { margin:0; font-size:10px; line-height:1.5; color:var(--muted); }
  .proof-warning { color:var(--danger,#ef9a9a); }
  summary { cursor:pointer; font-size:10px; }
  dl { display:grid; grid-template-columns:minmax(90px,1fr) minmax(0,3fr); gap:6px; font-size:9px; }
  dt { color:var(--muted); } dd { margin:0; overflow-wrap:anywhere; }
</style>
