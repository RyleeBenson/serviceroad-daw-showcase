<script lang="ts">
  import type { SongConversationAction, ScoreRecordingReceipt } from '$lib/control-api';
  import { sha256HexV3 } from '../composition-v3';
  export let composition: unknown;
  export let songId = '';
  export let sourceMaterialSha256 = '';
  export let actions: SongConversationAction[] = [];
  let compositionHash = '';
  let hashGeneration = 0;
  let error = '';
  let loadingId = '';
  async function identify(value: unknown) {
    const generation = ++hashGeneration;
    compositionHash = '';
    try {
      const hash = await sha256HexV3(value);
      if (generation === hashGeneration) compositionHash = hash;
    } catch { /* No identity means no claim that this is the current score. */ }
  }
  $: void identify(composition);
  $: receipts = actions.flatMap(action => {
    const candidates = action.scoreRecordingReceipts ?? (action.scoreRecordingReceipt ? [action.scoreRecordingReceipt] : []);
    return candidates.filter(receipt => receipt.version === 'score-recording-receipt-v1'
      && [(action.id), ...(action.kind === 'delegated_composition' && action.downstreamActionId ? [action.downstreamActionId] : [])]
        .some(id => id.toLowerCase() === (receipt.parentActionId ?? receipt.actionId).toLowerCase())
      && receipt.songId.toLowerCase() === action.songId.toLowerCase()
      && receipt.songId.toLowerCase() === songId.toLowerCase()
      && (sourceMaterialSha256 ? receipt.coverage.sourceMaterialSha256 === sourceMaterialSha256 : !receipt.coverage.sourceMaterialSha256));
  });
  $: current = receipts.filter(receipt => (sourceMaterialSha256 || compositionHash && receipt.sourceCompositionSha256 === compositionHash));
  $: earlier = receipts.filter(receipt => !sourceMaterialSha256 && compositionHash && receipt.sourceCompositionSha256 !== compositionHash);
  async function downloadReceipt(evidence: ScoreRecordingReceipt) {
    const take = evidence.takes.find(item => item.takeId === evidence.keptTakeId) ?? evidence.takes[0];
    if (!take || loadingId) return;
    loadingId = take.receipt.id; error = '';
    try {
      // Same authenticated asset route used by Historical recordings; no public URL.
      const response = await fetch(take.receipt.contentUrl, {credentials: 'same-origin', signal: AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const hash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
      if (hash !== take.receipt.sha256) throw new Error('The receipt bytes do not match the saved receipt hash.');
      const url = URL.createObjectURL(new Blob([bytes], {type: 'application/json'}));
      const anchor = document.createElement('a'); anchor.href = url;
      anchor.download = `take-${take.takeId}-receipt.json`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (cause) { error = `Receipt unavailable: ${cause instanceof Error ? cause.message : String(cause)}`; }
    finally { loadingId = ''; }
  }
</script>

<div class="score-recording-evidence">
  {#if current.length}
    <p><strong>{sourceMaterialSha256 ? 'Recording linked to this partial material.' : 'Recording linked to this score.'}</strong> The saved renderer receipt verifies the notation received for the scope listed below. Musical adherence remains unreviewed.</p>
  {:else if earlier.length}
    <p><strong>Recording linked to an earlier score.</strong> The current score differs from the recording’s retained source. Historical recording evidence is unchanged.</p>
  {:else}
    <p>No verified recording link is loaded for {sourceMaterialSha256 ? 'this partial material' : 'this score'}. The browser note sketch and creation-time export metadata do not establish recording status.</p>
  {/if}
  {#each [...current, ...earlier] as receipt (receipt.actionId)}
    <details>
      <summary>{sourceMaterialSha256 ? 'This partial material' : receipt.sourceCompositionSha256 === compositionHash ? 'This score' : 'Earlier score'} · {receipt.keptRevisionId ? 'kept recording' : 'saved recording candidate'}</summary>
      {#if receipt.coverage.occurrenceId}<p>Selected section: {receipt.coverage.occurrenceId}. This receipt does not claim a whole-Song performance.</p>{/if}
      {#if sourceMaterialSha256}<p>Exact partial-material SHA-256: {sourceMaterialSha256}. The remaining parent Plan is not represented as fully composed.</p>{/if}
      {#if receipt.coverage.version === 'full-score-experiment-coverage-v1'}
      <p>All written parts were included in this experimental request: {receipt.coverage.nativeParts.map(part => part.name).join(', ')}. The receipt confirms notation transmission; it does not verify how closely the recording follows the arrangement.</p>
      {:else}
      <p>{receipt.coverage.nativeParts.map(part => part.name).join(', ')}: native melody conditioning · {receipt.coverage.harmonySymbolCount} chord-symbol spans. Other written controls are not certified as performed. Exact performance and full-score adherence are not verified.</p>
      {#each receipt.coverage.voiceSelection ?? [] as selection (selection.partId)}
        <p>Authored leading voice selection for {receipt.coverage.nativeParts.find(part => part.id === selection.partId)?.name ?? selection.partId}: {selection.transmittedEventCount} written events transmitted; {selection.omittedEventCount} other events in this same part remain outside native note input. No chord-member extraction. Voice IDs: {selection.voiceIds.join(', ')}. Selection SHA-256: {selection.selectionSha256}.</p>
      {/each}
      {/if}
      {#if receipt.coverage.otherParts.length}<p>Other parts: {receipt.coverage.otherParts.map(part => `${part.name} (${part.delivery.replaceAll('_', ' ')})`).join('; ')}.</p>{/if}
      {#if receipt.keptRevisionId}<p>Kept Take: {receipt.keptTakeId} · {receipt.presentInCurrentRevision ? 'recording present in the current arrangement at last refresh' : 'historical Keep; recording not present in the current arrangement at last refresh'}.</p>{/if}
      <p>{sourceMaterialSha256 ? 'Derived audition score SHA-256' : 'Source score SHA-256'}: {receipt.sourceCompositionSha256}<br />Native ABC SHA-256: {receipt.nativeAbcSha256}<br />Action: {receipt.actionId}<br />{#if receipt.parentActionId}Combined action: {receipt.parentActionId} · stage: {receipt.operationId}<br />{/if}Generation: {receipt.generationId}<br />Job: {receipt.jobId}<br />Audio asset: {receipt.assetId} · {receipt.assetSha256}</p>
      <button onclick={() => void downloadReceipt(receipt)} disabled={!!loadingId}>{loadingId ? 'Loading receipt…' : 'Download saved recording receipt'}</button>
    </details>
  {/each}
  {#if error}<p role="alert">{error}</p>{/if}
</div>

<style>
  .score-recording-evidence { font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
  p { margin: 6px 0; }
  details { margin: 6px 0; }
</style>
