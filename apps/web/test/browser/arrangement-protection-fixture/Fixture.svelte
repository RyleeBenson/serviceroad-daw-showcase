<script lang="ts">
  import { onMount } from 'svelte';
  import ArrangementPanel from '../../../src/lib/workspace/ArrangementPanel.svelte';
  import { getSongPlan, appendSongPlanRevision } from '../../../src/lib/control-api';
  import type { SongPlanRead, ArrangementDocument } from '../../../src/lib/control-api';
  import { ids, plan as initialPlan } from '../../fixtures/arrangement-recording-protection.mjs';
  let songId: string = ids.song;
  let plan = initialPlan() as unknown as SongPlanRead;
  let visible = true;
  let dirty = false;
  let loaded = false;
  let loadError = '';
  let advancing = false;
  let advanceError = '';
  onMount(() => { void getSongPlan(songId).then(result => { if (!result.plan) throw new Error('The synthetic saved Plan was not found.'); plan = result.plan; loaded = true; }).catch(error => { loadError = error instanceof Error ? error.message : String(error); }); });
  async function save(document: ArrangementDocument, summary: string, baseRevisionId?: string) {
    const owner = songId;
    const result = await appendSongPlanRevision(owner, { baseRevisionId: baseRevisionId!, document: { ...plan.currentRevision.document, arrangement: document }, origin: 'user_edit', summary });
    if (songId === owner) plan = result.plan;
    return true;
  }
  function switchSong() {
    songId = songId === ids.song ? ids.other : ids.song;
    plan = { ...plan, songId };
  }
  async function advanceSavedPlan() {
    if (!loaded || advancing || dirty) return;
    advancing = true; advanceError = '';
    try { await save(plan.currentRevision.document.arrangement!, 'Advance the synthetic saved Plan for the next render scenario', plan.currentRevision.id); }
    catch (error) { advanceError = error instanceof Error ? error.message : String(error); }
    finally { advancing = false; }
  }
</script>
<h1>Offline exact-recording arrangement fixture</h1>
<p>Synthetic Plan, storage and proof responses. Backend PCM equality is checked separately with actual FFmpeg.</p>
<button onclick={() => visible = !visible}>{visible ? 'Close panel' : 'Open panel'}</button>
<button onclick={switchSong}>Change Song</button>
<button onclick={advanceSavedPlan} disabled={!loaded || advancing || dirty}>Advance saved Plan</button>
{#if loadError}<p role="alert">{loadError}</p>{/if}
{#if advanceError}<p role="alert">{advanceError}</p>{/if}
<p data-testid="identity">{songId}</p>
<p data-testid="revision-id">{plan.currentRevision.id}</p>
{#if visible}<ArrangementPanel {songId} {plan} active={true} disabled={!loaded} bind:dirty onSaveArrangement={save}/>{/if}
<style>
  :global(body) { background:#15191d; color:#eee; margin:24px; font-family:system-ui,sans-serif; --text:#eee; --text-strong:#fff; --text-label:#ddd; --muted:#bbb; --line:#485057; --blue:#8ac3ff; --cyan:#71ddd5; --control-bg:#222b33; --control-border:#59636d; --card-bg:#1d242b; --panel-bg:#172028; }
</style>
