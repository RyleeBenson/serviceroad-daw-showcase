<script lang="ts">
  import type { InvalidProposalRevision } from '$lib/control-api';
  import SupportDetails from './SupportDetails.svelte';
  export let revisions: InvalidProposalRevision[] = [];
  export let canReviseIds: string[] = [];
  export let busyId = '';
  export let busy = false;
  export let uncertain = false;
  export let error = '';
  export let currentRevisionId = '';
  export let onRevise: (item: InvalidProposalRevision) => void = () => {};
  export let onRefresh: (item: InvalidProposalRevision) => void = () => {};
  const budgetStopped = (item: InvalidProposalRevision) => item.status === 'blocked'
    && item.error?.code === 'coproducer_output_exhausted'
    && /^[a-f0-9]{64}$/.test(item.outcomeEvidenceSha256 ?? (item.attemptNumber !== 2 ? item.terminalEvidenceSha256 ?? '' : ''));
  $: visible = revisions.filter(item => item.status !== 'completed' || !!error || uncertain);
</script>

{#if visible.length || uncertain || error}
  <section class="invalid-proposals" aria-label="Invalid proposal" aria-busy={!!busyId}>
    <h3>{visible.length && visible.every(budgetStopped) ? 'The correction reached its response limit' : 'The proposed plan was invalid'}</h3>
    <p>The planner finished, but its proposal did not pass validation. That proposal was not applied and did not start a recording. Your request and response remain saved.</p>
    {#each visible as item (item.failureMessageId)}
      <article>
        {#if item.status === 'running'}
          <p role="status">{item.attemptNumber === 2 ? 'The final bounded correction is running with the current response limit.' : 'Revising the saved proposal.'} The original request and response are retained.</p>
        {:else if item.status === 'outcome_unknown'}
          <p role="status">The correction outcome is still unknown. Check saved progress; another correction will not be started automatically.</p>
        {:else if item.status === 'completed'}
          <p role="status">The correction is saved. Check its progress to reopen the saved result.</p>
        {:else if item.status === 'blocked'}
          {#if budgetStopped(item)}
            <p role="status">This correction finished at the planner’s response limit before producing a valid proposal. Nothing was changed and no recording was started by this attempt.</p>
            {#if item.canStartNextAttempt && item.nextAttempt}
              <p>One new correction can use the current response limit. Your original request stays unchanged. The Song can change only after a valid response is ready.</p>
              {#if item.baseRevisionId.toLowerCase() !== currentRevisionId.toLowerCase()}<p class="quiet">The Song has changed since this proposal. A new correction cannot replace the current version.</p>{/if}
              <button class="primary" onclick={() => onRevise(item)} disabled={busy || !canReviseIds.includes(item.failureMessageId)}>Start final correction</button>
            {:else if item.attemptNumber === item.maxAttempts}
              <p class="quiet">Both bounded correction attempts are finished. Your saved request and evidence remain available.</p>
            {:else}
              <p class="quiet">A further correction is not available for this saved state.</p>
            {/if}
          {:else}
            <p role="alert">{item.blocker || 'This proposal could not be safely revised. The saved evidence is retained; no further correction was started.'}</p>
          {/if}
        {:else}
          <p>{item.attemptNumber === 2 ? 'No new correction was admitted at the last status check. Refresh saved progress to review the original finished attempt.' : 'Ask the planner once to correct this saved proposal using its validation errors. The original request and response stay saved.'}</p>
          <p class="quiet">A valid correction can continue the original music request in this Song.</p>
          {#if item.baseRevisionId.toLowerCase() !== currentRevisionId.toLowerCase()}<p class="quiet">The Song has changed since this proposal. It cannot replace the current version.</p>{/if}
          {#if item.attemptNumber !== 2}<button class="primary" onclick={() => onRevise(item)} disabled={busy || !canReviseIds.includes(item.failureMessageId)}>
            Revise invalid proposal
          </button>{/if}
        {/if}
        <button onclick={() => onRefresh(item)} disabled={busy}>Check saved correction progress</button>
        {#if item.error}<SupportDetails><p>{item.error.message}</p>{#if item.error.details}<p>{JSON.stringify(item.error.details, null, 2)}</p>{/if}</SupportDetails>{/if}
      </article>
    {/each}
    {#if uncertain}<p role="status">The correction request has not been confirmed. Check its saved progress before trying again.</p>{/if}
    {#if error}<p role="alert">The saved correction could not be fully checked. No automatic retry was made.</p><SupportDetails><p>{error}</p></SupportDetails>{/if}
  </section>
{/if}

<style>
  .invalid-proposals{display:grid;gap:12px;padding:20px;border:1px solid var(--line);border-radius:14px;background:var(--card-bg);min-width:0}
  article{display:flex;flex-wrap:wrap;gap:10px;border-top:1px solid var(--line);padding-top:12px}
  h3,p{margin:0}h3{font-size:19px;color:var(--text-strong)}p{width:100%;font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{color:var(--text-subtle);font-size:12px}
  button{font:inherit;color:var(--text-strong);background:var(--button-bg);border:1px solid var(--line);border-radius:9px;padding:10px 12px;min-height:44px}.primary{background:var(--active-bg);border-color:var(--active-border);font-weight:600}button:disabled{opacity:.5}button:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
</style>
