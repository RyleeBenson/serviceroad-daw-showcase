<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import { onMount, onDestroy } from 'svelte';
  import { listArrangementRenderJobs, cancelArrangementRenderJob, recoverArrangementRenderJob, mergeArrangementRenderHistory, mergeArrangementRenderAction, type ArrangementRenderJob } from '$lib/arrangement-render-api';
  import { isPollingVisible, watchPollingVisibility } from './poll-visibility';
  export let songId: string;
  let jobs: ArrangementRenderJob[] = [], error = '', mounted = false, owner = '', epoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = '', sequence = 0, cursor: string | null = null, historyViewed = false;
  let olderJobs: ArrangementRenderJob[] = [];
  function stop() { clearTimeout(timer); timer = undefined; }
  async function refresh() {
    if (!mounted || !songId || !isPollingVisible()) return;
    stop(); const requested = songId, token = epoch, requestId = ++sequence;
    try { const result = await listArrangementRenderJobs(requested); if (mounted && token === epoch && requestId === sequence && requested === songId) { if (!Array.isArray(result.jobs)) throw new Error('Saved render status was incomplete.'); jobs = mergeArrangementRenderHistory(olderJobs, result.jobs); if (!historyViewed) cursor = result.cursor ?? null; error = ''; } }
    catch (cause) { if (mounted && token === epoch && requestId === sequence && requested === songId) error = cause instanceof Error ? cause.message : 'Saved render status could not be checked.'; }
    finally { if (mounted && token === epoch && requestId === sequence && requested === songId) timer = setTimeout(() => void refresh(), 2000); }
  }
  async function act(job: ArrangementRenderJob, action: 'cancel' | 'recover') {
    if (busy) return;
    const requested = songId, token = epoch; busy = job.attemptId; error = '';
    try {
      const result = await (action === 'cancel' ? cancelArrangementRenderJob : recoverArrangementRenderJob)(requested, job.attemptId);
      if (mounted && token === epoch && requested === songId) {
        if (result.job.attemptId !== job.attemptId || result.job.songId.toLowerCase() !== requested.toLowerCase()) throw new Error('The render update belongs to another saved request.');
        jobs = mergeArrangementRenderAction(jobs, [result.job]); olderJobs = mergeArrangementRenderAction(olderJobs, [result.job]); await refresh();
      }
    }
    catch (cause) { if (mounted && token === epoch && requested === songId) error = cause instanceof Error ? cause.message : 'The render request could not be updated.'; }
    finally { if (mounted && token === epoch && requested === songId) busy = ''; }
  }
  async function older() {
    if (!cursor || busy) return;
    const requested = songId, token = epoch; busy = 'history'; historyViewed = true; sequence++; stop();
    try { const result = await listArrangementRenderJobs(requested, cursor); if (mounted && token === epoch && requested === songId) { olderJobs = mergeArrangementRenderHistory(olderJobs, result.jobs); jobs = mergeArrangementRenderHistory(jobs, result.jobs); cursor = result.cursor; } }
    catch (cause) { if (mounted && token === epoch && requested === songId) error = cause instanceof Error ? cause.message : 'Older render history could not be read.'; }
    finally { if (mounted && token === epoch && requested === songId) { busy = ''; timer = setTimeout(() => void refresh(), 2000); } }
  }
  function label(job: ArrangementRenderJob) {
    if (job.cancelRequested && !job.cancellationUnavailable) return 'Cancellation saved';
    if (job.status === 'outcome_unknown') return job.retainedOutput ? 'Output retained; registration needs recovery' : 'Render outcome needs recovery';
    if (job.status === 'queued') return 'Waiting for the CPU renderer';
    if (job.status === 'running') return job.retainedOutput ? 'WAV retained; saving its Song receipt' : 'Rendering the saved arrangement';
    return job.status.replaceAll('_', ' ');
  }
  $: if (mounted && songId !== owner) { owner = songId; epoch++; jobs = []; olderJobs = []; historyViewed = false; cursor = null; error = ''; busy = ''; stop(); void refresh(); }
  onMount(() => { mounted = true; const unwatch = watchPollingVisibility(() => void refresh(), stop); void refresh(); return unwatch; });
  onDestroy(() => { mounted = false; epoch++; stop(); });
</script>

{#if jobs.length || error || cursor}
  <section aria-label="Saved arrangement render requests" class="render-jobs">
    {#each jobs as job (job.attemptId)}
      <div class="render-job">
        <p role="status">{label(job)}</p>
        <small>Your work stays saved when you leave this page.</small>
        {#if job.retainedOutput}<p>{job.status === 'completed' ? 'Saved WAV on its original revision.' : 'Returned WAV retained on its original revision. It has not been accepted automatically.'} <a href={job.retainedOutput.contentUrl} target="_blank" rel="noreferrer">Open retained WAV</a></p>{/if}
        {#if job.error}<p>{job.error.message}</p>{/if}
        {#if job.status === 'outcome_unknown' || job.technicalStatus === 'outcome_unknown' || job.status === 'admission_pending'}<button disabled={!!busy} onclick={() => void act(job, 'recover')}>Recover saved audio</button>{/if}
        {#if !['completed', 'unaccepted', 'cancelled', 'failed', 'rejected', 'not_dispatched'].includes(job.status) && !job.cancelRequested && !job.cancellationUnavailable}<button disabled={!!busy} onclick={() => void act(job, 'cancel')}>Cancel render</button>{/if}
        {#if job.cancellationUnavailable}<p>The audio is being saved. Cancellation is no longer available.</p>{/if}
        <SupportDetails label="Support details · render"><p>Request {job.attemptId} · revision {job.baseRevisionId}</p></SupportDetails>
      </div>
    {/each}
    {#if cursor}<button disabled={!!busy} onclick={() => void older()}>Older render requests</button>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .render-jobs { margin: 0.75rem 0; padding: 0.75rem; border: 1px solid #60748a; border-radius: 0.5rem; }
  .render-job + .render-job { margin-top: 0.75rem; }
  p { margin: 0.35rem 0; }
  small { overflow-wrap: anywhere; }
  button { margin: 0.5rem 0.5rem 0 0; }
</style>
