<script lang="ts">
  import ScoreRecordingReceipt from './ScoreRecordingReceipt.svelte';
  import type { CompositionDraftMaterialEntry, SongConversationAction, SongPlanRead } from '$lib/control-api';
  export let plan: SongPlanRead | null = null;
  export let songId = '';
  export let selected: SongConversationAction | null = null;
  export let actions: SongConversationAction[] = [];
  export let localEdits = false;
  export let onSelectSection: (id: string) => void = () => {};
  $: checkpoint = selected?.kind === 'delegated_composition' && selected.songId.toLowerCase() === songId.toLowerCase()
    ? selected.draftMaterial : undefined;
  $: entries = plan?.songId.toLowerCase() === songId.toLowerCase() ? plan.currentRevision.document.compositionDraftMaterial?.entries ?? [] : [];
  function occurrenceName(entry: CompositionDraftMaterialEntry, id: string): string {
    return entry.sourcePlanDocument.musicalPlan?.occurrences.find(item => item.id === id)?.name ?? id;
  }
  function parts(entry: CompositionDraftMaterialEntry, ids: string[]): string {
    return ids.map(id => entry.sourcePlanDocument.musicalPlan?.parts.find(item => item.id === id)?.name ?? id).join(', ');
  }
  function pitch(midi: number | undefined): string {
    if (midi === undefined) return 'unspecified pitch';
    return `${['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][midi % 12]}${Math.floor(midi / 12) - 1}`;
  }
  function sound(event: CompositionDraftMaterialEntry['units'][number]['events'][number]): string {
    return event.kind === 'note' ? pitch(event.midi) : event.kind === 'chord' ? (event.pitchesMidi ?? []).map(pitch).join(' + ')
      : event.kind === 'percussion' ? event.hitName ?? `percussion ${event.hitMidi ?? ''}` : 'rest';
  }
  function canFocus(id: string): boolean {
    return !!plan?.currentRevision.document.musicalPlan?.occurrences.some(item => item.id === id);
  }
</script>

{#if checkpoint || entries.length}
  <section class="material-checkpoint" aria-label="Saved written musical material">
    <h3>Saved written music</h3>
    {#if checkpoint}
      <p role="status">{checkpoint.kind === 'complete_composition' ? 'A complete written draft is saved.' : 'The requested partial musical material is saved.'} This checkpoint does not mean the recording or combined request is complete.</p>
      <p class="quiet">Draft revision: {checkpoint.publishedRevisionId} · {checkpoint.occurrenceIds.length} authored sections · {checkpoint.partIds.length} authored parts.</p>
      {#if checkpoint.unresolvedOccurrenceIds.length}<p>{checkpoint.unresolvedOccurrenceIds.length} sections still have unresolved written coverage.</p>{/if}
      {#if checkpoint.publishedRevisionId.toLowerCase() !== plan?.currentRevision.id.toLowerCase()}
        <p class="quiet">{localEdits ? 'Your local edits are still open. The saved checkpoint will be reconciled after they are resolved.' : 'The displayed Song revision differs from this checkpoint. Refresh progress to read the latest saved version. This checkpoint will not overwrite newer edits or Undo.'}</p>
      {/if}
    {/if}
    {#each entries as entry (entry.id)}
      <article>
        <h4>Partial authored material</h4>
        <p>{entry.coverage.authored.length} section scopes contain saved material. The unfinished Plan and any existing score remain separate.</p>
        {#each entry.units as unit (unit.occurrenceId)}
          <details>
            <summary>{occurrenceName(entry, unit.occurrenceId)} · {unit.events.length} written events</summary>
            <p>Parts: {parts(entry, [...new Set(unit.voices.map(voice => voice.partId))])}</p>
            <p class="quiet">Timing below is local to this authored unit. This partial unit is not a completed full-song score or a verified recording.</p>
            {#if canFocus(unit.occurrenceId)}<button onclick={() => onSelectSection(unit.occurrenceId)}>Focus this section</button>{/if}
            <ul>{#each unit.events.slice(0, 128) as event (event.id)}
              <li>{parts(entry, [event.partId])}: {sound(event)} · beat {event.startBeat.n}/{event.startBeat.d} · duration {event.durationBeats.n}/{event.durationBeats.d}</li>
            {/each}</ul>
            {#if unit.events.length > 128}<p class="quiet">Showing the first 128 of {unit.events.length} retained events.</p>{/if}
            {#if unit.harmony.length}<p>Written harmony: {unit.harmony.map(item => item.symbol).join(' · ')}</p>{/if}
          </details>
        {/each}
        {#if entry.coverage.missing.length}<details><summary>Remaining written coverage</summary><ul>
          {#each entry.coverage.missing as scope (scope.occurrenceId)}<li>{occurrenceName(entry, scope.occurrenceId)}: {parts(entry, scope.partIds)}</li>{/each}
        </ul></details>{/if}
        <ScoreRecordingReceipt composition={undefined} {songId} {actions} sourceMaterialSha256={entry.materialSha256} />
        <p class="quiet">Source Plan revision: {entry.sourcePlanRevisionId} · Material SHA-256: {entry.materialSha256}</p>
      </article>
    {/each}
    <p class="quiet">Saved checkpoints use the Song’s normal revision history and Undo. Musical quality and recording adherence remain unreviewed.</p>
  </section>
{/if}

<style>
  .material-checkpoint {display:grid;gap:10px;padding:18px;border:1px solid var(--line);border-radius:12px;background:var(--card-bg);min-width:0}
  h3,h4,p {margin:0} article {display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--line)} p,li {font-size:13px;line-height:1.5;overflow-wrap:anywhere}
  .quiet {color:var(--text-subtle);font-size:12px} summary {cursor:pointer;min-height:36px;align-content:center} button {font:inherit;padding:8px 12px;color:var(--text-strong);background:var(--button-bg);border:1px solid var(--line);border-radius:8px}
</style>
