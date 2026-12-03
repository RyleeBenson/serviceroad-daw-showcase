<script lang="ts">
  import { onDestroy } from 'svelte';
  import RationalComposition from './RationalComposition.svelte';
  import { ControlApiError, editReinterpretationDraft, getSongPlan } from '$lib/control-api';
  import type { CreateCoproducerProposalInput, ReinterpretationDraftSelection, SongPlanRead } from '$lib/control-api';
  import type { CompositionV3 } from '$lib/composition-v3';
  import { sha256HexV3 } from '$lib/composition-v3';
  import { reinterpretationGenerationRequest, recoveredReinterpretationEdit, savedReinterpretationDrafts, selectedReinterpretationDraft } from './reinterpretation-drafts';

  export let songId: string;
  export let plan: SongPlanRead;
  export let disabled = false;
  export let generationDisabled = false;
  export let compact = false;
  export let dirty = false;
  export let working = false;
  export let onSaved: (plan: SongPlanRead) => void = () => {};
  export let onGenerate: ((input: CreateCoproducerProposalInput) => Promise<void>) | null = null;
  export let selection: ReinterpretationDraftSelection | null = null;
  export let chatTargetActive = false;
  export let chatTargetLocked = false;
  export let onEditInChat: ((target:import('./alternative-conversation').AlternativeEditTarget)=>void)|null=null;
  let writtenScope:import('./alternative-conversation').AlternativeEditScope|null=null;
  let writtenChange:'pitch'|'timing'|'dynamics'='pitch';
  let editorVersion = 0;
  let editorDirty = false, saving = false, checking = false, generating = false, disposed = false, epoch = 0;
  let owner = songId, error = '', notice = '', request = '', submittedExperimentDirection = '';
  let pendingEdit: {songId: string; baseRevisionId: string; selection: ReinterpretationDraftSelection; baseCompositionSha256: string; compositionSha256: string} | null = null;
  $: if (owner !== songId) {
    owner = songId; epoch++; selection = null; writtenChange='pitch'; editorDirty = false; saving = false; checking = false; generating = false;
    pendingEdit = null; error = ''; notice = ''; request = ''; submittedExperimentDirection = '';
  }
  $: alternatives = savedReinterpretationDrafts(plan.currentRevision.document);
  $: selected = selectedReinterpretationDraft(plan.currentRevision.document, selection);
  $: dirty = editorDirty || (!!request.trim() && request.trim() !== submittedExperimentDirection) || !!pendingEdit;
  $: working = saving || checking || generating;
  onDestroy(() => { disposed = true; epoch++; });

  function selectDraft(value: string) {
    if (disabled || working || dirty || chatTargetLocked) return;
    const draft = alternatives.find(item => item.id === value);
    selection = draft ? {draftId: draft.id, materialSha256: draft.materialSha256} : null;
    writtenScope = null; writtenChange='pitch'; error = ''; notice = '';
  }

  async function save(request: {expectedRevisionId: string; baseCompositionSha256: string; composition: CompositionV3}) {
    if (disabled || working || pendingEdit || !selection || !selected) throw new Error('Wait for the current save to finish before editing this alternative.');
    if (request.expectedRevisionId !== plan.currentRevision.id) throw new Error('The Song changed. Open the current saved alternative before saving.');
    const captured = {...selection}, ownerSong = songId, root = plan.currentRevision, token = epoch;
    saving = true; error = ''; notice = '';
    try {
      const compositionSha256 = await sha256HexV3(request.composition);
      if (disposed || token !== epoch || plan.currentRevision !== root) throw new Error('The Song changed before this edit could be saved.');
      pendingEdit = {songId: ownerSong, baseRevisionId: root.id, selection: captured, baseCompositionSha256: request.baseCompositionSha256, compositionSha256};
      const result = await editReinterpretationDraft(ownerSong, captured.draftId, {
        baseRevisionId: root.id, materialSha256: captured.materialSha256,
        baseCompositionSha256: request.baseCompositionSha256, composition: request.composition
      });
      if (disposed || token !== epoch) return;
      if (plan.currentRevision !== root) { error = 'The Song changed while saving. Check the saved edit before continuing.'; return; }
      if (result.plan.songId.toLowerCase() !== ownerSong.toLowerCase()
        || !selectedReinterpretationDraft(result.plan.currentRevision.document, result.alternative)) throw new Error('The saved alternative response did not match this Song.');
      const successor = pendingEdit && recoveredReinterpretationEdit(result.plan.currentRevision.document, pendingEdit);
      if (!successor || successor.id !== result.alternative.draftId || successor.materialSha256 !== result.alternative.materialSha256) throw new Error('The saved edit did not match this alternative and request.');
      selection = result.alternative; pendingEdit = null; editorDirty = false; onSaved(result.plan);
      notice = 'Your edited alternative is saved alongside the earlier version. Generate it when you’re ready to listen.';
    } catch (cause) {
      if (disposed || token !== epoch) return;
      if (cause instanceof ControlApiError && [400, 401, 403, 404, 409, 422].includes(cause.status)) pendingEdit = null;
      error = cause instanceof Error ? cause.message : String(cause);
      if (pendingEdit) error += ' The save has not been confirmed. Check saved work before trying again.';
      throw cause;
    } finally { if (!disposed && token === epoch) saving = false; }
  }

  async function checkSavedEdit() {
    if (!pendingEdit || working) return;
    const pending = pendingEdit, token = epoch, root = plan.currentRevision;
    checking = true; error = '';
    try {
      const result = await getSongPlan(pending.songId);
      if (disposed || token !== epoch || pendingEdit !== pending || plan.currentRevision !== root) return;
      if (!result.plan || result.plan.songId.toLowerCase() !== pending.songId.toLowerCase()) throw new Error('The current Song could not be read.');
      const matching = recoveredReinterpretationEdit(result.plan.currentRevision.document, pending);
      if (disposed || token !== epoch || plan.currentRevision !== root) return;
      if (!matching) { error = 'This edit is not yet confirmed in saved work. The request has not been repeated; your local changes are still here.'; return; }
      selection = {draftId: matching.id, materialSha256: matching.materialSha256};
      pendingEdit = null; editorDirty = false; onSaved(result.plan); notice = 'Recovered your saved edit without submitting it again.';
    } catch (cause) { if (!disposed && token === epoch) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (!disposed && token === epoch) checking = false; }
  }

  async function generate(alternativeAuditionMode?: 'complete_score_experiment') {
    if (!onGenerate || disabled || generationDisabled || working || generating || editorDirty || pendingEdit || !selection) return;
    const input = reinterpretationGenerationRequest(plan.currentRevision.document, plan.currentRevision.id, selection, request, alternativeAuditionMode);
    error = ''; notice = ''; generating = true;
    const token = epoch;
    try {
      await onGenerate(input);
      if (!disposed && token === epoch) {
        if (alternativeAuditionMode === 'complete_score_experiment') submittedExperimentDirection = request.trim();
        else { request = ''; submittedExperimentDirection = ''; }
      }
    }
    catch (cause) { if (!disposed && token === epoch) error = cause instanceof Error ? cause.message : String(cause); }
    finally { if (!disposed && token === epoch) generating = false; }
  }
</script>

{#if alternatives.length}
  <section class="alternatives" aria-label="Saved musical alternatives">
    <h3>Saved musical alternatives</h3>
    <p>Develop another direction in this Song. Each alternative has its own editable music; the current score, arrangement and kept recordings stay in place.</p>
    <label>Choose an alternative
      <select value={selected?.id ?? ''} onchange={event => selectDraft(event.currentTarget.value)} disabled={disabled || working || dirty || chatTargetLocked}>
        <option value="">Choose saved music</option>
        {#each alternatives as alternative, index (alternative.id)}<option value={alternative.id}>{index + 1}. {alternative.title}</option>{/each}
      </select>
    </label>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if pendingEdit}<button disabled={working} onclick={() => void checkSavedEdit()}>Check saved edit</button>{/if}
    {#if selection && !selected}<p role="alert">This alternative is no longer in the current Song revision. Your selection has not been replaced with other music.</p>{/if}
    {#if selected}
      <p>{selected.sourcePlanDocument.musicalPlan.style}</p>
      <p>{chatTargetActive ? "The main chat is editing this alternative’s written music. Its current section and part are shown beside the message." : "The note editor and audition buttons use this alternative. The main producer chat keeps its own Song or recording selection until you choose a written edit."}</p>
      {#if onEditInChat}<label>Written change<select aria-label="Allowed alternative written change" value={writtenChange} onchange={event=>{const value=event.currentTarget.value;if(value==='pitch'||value==='timing'||value==='dynamics')writtenChange=value;}} disabled={disabled || working || dirty || chatTargetLocked}><option value="pitch">Notes and chord pitches</option><option value="timing">Rhythm and note lengths</option><option value="dynamics">Note velocity</option></select></label><button disabled={disabled || working || dirty || chatTargetLocked || !writtenScope} onclick={()=>{if(selection&&writtenScope)onEditInChat?.({selection:{...selection},scope:{...structuredClone(writtenScope),allowedChanges:writtenScope.allowedChanges.length?[writtenChange]:[]}});}}>Edit written music in chat</button><p>For note, rhythm or velocity changes. Use the recording direction for sound and performance changes.</p>{/if}
      <p>Uses the recording’s interpreted music to create a new performance. The score player below is a local sketch.</p>
      <details><summary>How this recording is made</summary><p>The generator uses written music and style. It does not receive the source waveform; the original recording remains saved.</p></details>
      {#if editorDirty && !pendingEdit}<button disabled={disabled || working} onclick={() => {editorVersion++; editorDirty = false;}}>Discard unsaved note edits</button>{/if}
      {#key `${songId}:${selected.id}:${selected.materialSha256}:${editorVersion}`}
        <RationalComposition composition={selected.composition} revisionId={plan.currentRevision.id} {compact}
          initialAuditionTarget="full" planNote="The saved plan, parts, tempo, meter and lyrics belong to this alternative. Note edits save another version alongside it." readonly={disabled || working || !!pendingEdit || chatTargetLocked}
          readonlyReason={chatTargetLocked?'Finish or clear the chat message before changing this alternative.':'The current action must finish before this alternative can be edited.'}
          onSelectionChange={scope=>{writtenScope=scope;}} bind:dirty={editorDirty} onSave={save} canUndo={false}/>
      {/key}
      {#if onGenerate}
        <label>Direction for this recording <input bind:value={request} maxlength="4000" placeholder="Optional style or performance direction" disabled={disabled || working || !!pendingEdit}/></label>
        <button disabled={disabled || generationDisabled || working || editorDirty || !!pendingEdit} onclick={() => void generate()}>Generate this alternative</button>
        <div class="experimental-audition">
          <button disabled={disabled || generationDisabled || working || editorDirty || !!pendingEdit} aria-describedby="all-written-parts-note" onclick={() => void generate('complete_score_experiment')}>Try all written parts</button>
          <p id="all-written-parts-note">Experimental: sends the full written arrangement to the current generator. How closely the recording follows it is unverified. Seed and generation settings stay fixed across note edits; keep the direction unchanged when comparing.</p>
        </div>
        {#if editorDirty}<p>Save your note edits before generating this alternative.</p>{/if}
      {/if}
    {/if}
  </section>
{/if}

<style>
  .alternatives { margin: 1rem 0; padding: 1rem; border: 1px solid var(--border, #415047); border-radius: 12px; }
  h3 { margin: 0 0 .6rem; } p { line-height: 1.5; } label { display: grid; gap: .4rem; margin: .8rem 0; }
  select, input { font: inherit; padding: .6rem; max-width: 100%; } button { margin: .4rem 0; }
  [role='alert'] { color: var(--warning, #f3bb83); }
</style>
