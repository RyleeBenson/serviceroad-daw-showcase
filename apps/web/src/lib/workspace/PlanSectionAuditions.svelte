<script lang="ts">
  import type { SongConversationAction, SongPlanAuditions } from '$lib/control-api';
  import type { MusicalPlan } from '$lib/phase-a-api';

  export let musicalPlan: MusicalPlan;
  export let revisionId = '';
  export let selectedSectionId: string | null = null;
  export let summary: SongPlanAuditions | null = null;
  export let actions: SongConversationAction[] = [];
  export let loading = false;
  export let readError = false;
  export let busy = false;
  export let canFinalize = false;
  export let finalizing = false;
  export let onRevisit: (occurrenceId: string) => void = () => {};
  export let onReviewAudition: (occurrenceId: string, actionId: string) => void = () => {};
  export let onFinalize: () => void = () => {};
  export let onRefresh: () => void = () => {};

  $: current = !!summary && summary.revisionId.toLowerCase() === revisionId.toLowerCase();
  $: ready = current && !readError;
  $: selectedOccurrence = musicalPlan.occurrences.find(section => section.id === selectedSectionId) ?? null;
  $: selectedSummary = ready ? summary?.sections.find(section => section.occurrenceId === selectedSectionId) : null;
  $: selectedActions = (selectedSummary?.actionIds ?? []).map(id => actions.find(action => action.id === id)).filter((action): action is SongConversationAction => !!action);
  $: missingActions = (selectedSummary?.actionIds.length ?? 0) - selectedActions.length;
  $: unrecorded = ready ? musicalPlan.occurrences.filter(section => !summary?.sections.find(item => item.occurrenceId === section.id)?.keptClipIds.length) : [];
  $: checkpoint = ready ? summary?.checkpoint : null;
  $: openChoiceCount = musicalPlan.openChoices.length;
  $: unlinkedCount = actions.filter(action => action.output && !action.planScope).length;

  function sectionStatus(id: string) {
    if (!ready) return 'Reading saved music';
    const section = summary?.sections.find(item => item.occurrenceId === id);
    if (section?.scopeChanged) return 'Plan changed';
    if (section?.state === 'kept') return 'Recording kept';
    if (section?.state === 'audition_saved') return 'Audition saved';
    return 'Planned';
  }
  function auditionStatus(action: SongConversationAction) {
    if (selectedSummary?.keptActionIds.includes(action.id)) return 'Kept in this section';
    if (action.status === 'kept') return 'Saved in history';
    if (action.status === 'succeeded') return 'Ready to hear';
    if (action.status === 'running') return 'Creating';
    if (action.status === 'queued') return 'Queued';
    if (action.status === 'prepared') return 'Ready to continue';
    if (action.status === 'outcome_unknown') return 'Check saved progress';
    if (action.status === 'blocked') return 'Needs another approach';
    if (action.status === 'cancelled') return 'Stopped';
    return 'Could not finish';
  }
</script>

<section class="plan-auditions" aria-label="Plan sections and saved auditions" aria-busy={loading || finalizing}>
  <header>
    <h3>Your sections</h3>
    <button onclick={onRefresh} disabled={busy || loading}>{loading ? 'Reading saved music…' : 'Refresh saved music'}</button>
  </header>
  {#if !ready}
    <p role="status">{readError ? 'Saved section recordings could not be checked. Refresh to try again.' : 'Reading which auditions belong to the current plan…'}</p>
  {/if}
  <nav class="sections" aria-label="Choose a planned section">
    {#each musicalPlan.occurrences as section, index (section.id)}
      <button class:selected={selectedSectionId === section.id} aria-pressed={selectedSectionId === section.id} onclick={() => onRevisit(section.id)} disabled={busy}>
        <span>{index + 1}. {section.name}</span><small>{sectionStatus(section.id)}</small>
      </button>
    {/each}
  </nav>
  {#if selectedOccurrence}
    <section class="section-music" aria-label={`Saved music for ${selectedOccurrence.name}`}>
      <h4>{selectedOccurrence.name}</h4>
      {#if selectedSummary?.scopeChanged}<p class="notice">This section’s plan changed. Earlier auditions are still saved.</p>{/if}
      {#if ready && selectedActions.length}
        <ul class="auditions">
          {#each selectedActions as audition (audition.id)}
            <li>
              <div><strong>{audition.label}</strong><p class="quiet">{auditionStatus(audition)}</p></div>
              <button onclick={() => onReviewAudition(selectedOccurrence!.id, audition.id)} disabled={busy}>{audition.output ? 'Review audition' : 'View progress'}</button>
            </li>
          {/each}
        </ul>
      {:else if ready && !selectedSummary?.actionIds.length}
        <p class="quiet">Describe this section in the request box, then choose Make an audition.</p>
      {/if}
      {#if ready && missingActions > 0}<p class="notice">Some auditions have not loaded. Refresh saved music to check them.</p>{/if}
    </section>
  {:else}<p class="quiet">Choose a section to see its saved auditions.</p>{/if}
  {#if unlinkedCount > 0}<p class="quiet">Other saved recordings are in Your music below.</p>{/if}
  <section class="finish-version" aria-label="Save the current Song version">
    <h4>{checkpoint?.status === 'current' ? 'Version saved' : 'Save this version'}</h4>
    {#if checkpoint?.status === 'changed'}<p class="quiet">Your Song has newer changes. The earlier version is still saved.</p>{/if}
    {#if ready && unrecorded.length}<p class="notice">No kept recording yet: {unrecorded.map(section => section.name).join(', ')}.</p>{/if}
    {#if openChoiceCount > 0}<p class="quiet">{openChoiceCount} {openChoiceCount === 1 ? 'choice is' : 'choices are'} still open.</p>{/if}
    <button class="primary" onclick={onFinalize} disabled={!ready || !canFinalize || busy || finalizing}>{finalizing ? 'Saving…' : checkpoint?.status === 'current' ? canFinalize ? 'Check saved version' : 'Version saved' : 'Save this version'}</button>
  </section>
</section>

<style>
  .plan-auditions{display:grid;gap:16px;padding:20px;border:1px solid var(--line);border-radius:14px;background:var(--card-bg);min-width:0;color:var(--text)}
  header{display:flex;align-items:start;justify-content:space-between;gap:12px;flex-wrap:wrap}h3,h4,p{margin:0}h3{font-size:19px;color:var(--text-strong)}h4{font-size:15px;color:var(--text-strong)}p{font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{font-size:12px;color:var(--text-subtle);margin-top:6px}
  .sections{display:flex;gap:8px;flex-wrap:wrap;height:auto;margin:0;min-width:0}.sections button{display:grid;gap:6px;text-align:left;flex:1 1 140px}.sections small{font-size:11px;color:var(--text-subtle)}
  button{min-height:44px;max-width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--button-bg);color:var(--text-strong);font:inherit;font-size:12px;cursor:pointer;overflow-wrap:anywhere}button.selected,button.primary{background:var(--active-bg);border-color:var(--active-border)}button:disabled{opacity:.5;cursor:not-allowed}button:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  .section-music,.finish-version{display:grid;gap:10px;border-top:1px solid var(--line);padding-top:14px;min-width:0}.finish-version>.primary{justify-self:start}.auditions{list-style:none;padding:0;margin:0;display:grid;gap:8px}.auditions li{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px;border:1px solid var(--line);border-radius:9px}.auditions strong{font-size:13px;overflow-wrap:anywhere}.notice{border-left:2px solid var(--cyan);padding:8px 10px;background:var(--active-bg)}
  @media(max-width:480px){.plan-auditions{padding:12px}.sections button{flex-basis:120px}.auditions li>div{flex-basis:100%}}
</style>
