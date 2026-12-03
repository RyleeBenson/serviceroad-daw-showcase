<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { ControlApiError, saveCanonicalPreviewDecision, prepareCanonicalPreview, listCanonicalPreviewSets, getCanonicalPreviewSet, createCanonicalPreviewSet } from '$lib/control-api';
  import type { CoproducerProposal, CanonicalPreviewInput, CanonicalPreviewPreflightResponse, CanonicalPreviewSetRead, CanonicalPreviewCandidateRead, ControlTake, ControlAssetReference } from '$lib/control-api';
  import { addPreviewBeats, previewBeatText, buildCanonicalPreviewInput, canonicalPreviewSelection, canonicalPreviewStorageKey, readPendingCanonicalPreview, findRecoveredCanonicalPreview, isCanonicalPreviewActive, canHandoffCanonicalTake, canonicalPreviewAdmissionRejected } from '$lib/canonical-preview';
  import type { CanonicalPreviewForm, PendingCanonicalPreview } from '$lib/canonical-preview';
  import { isPollingVisible, watchPollingVisibility } from './poll-visibility';
  export let songId: string;
  export let proposal: CoproducerProposal;
  export let currentRevisionId: string;
  export let disabled = false;
  export let working = false;
  export let onUseCandidateTake: ((take: ControlTake, previewSetId: string, candidateId: string) => void | Promise<void>) | null = null;
  let ownerKey = '', epoch = 0, mounted = false, disposed = false, listSequence = 0, readSequence = 0;
  let savingFeedback = false, feedbackChoice = '', feedbackNote = '', feedbackOwner = '', feedbackDirty = false;
  let preparing = false, submitting = false, loading = false, error = '', notice = '', storageError = '';
  let form: CanonicalPreviewForm = blankForm();
  let prepared: CanonicalPreviewPreflightResponse | null = null, preparedInput: CanonicalPreviewInput | null = null, preparedSignature = '', lossesAcknowledged = false;
  let sets: CanonicalPreviewSetRead[] = [], active: CanonicalPreviewSetRead | null = null, selectedSetId = '';
  let pending: PendingCanonicalPreview | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null, pollingPaused = false;
  const slots = ['A', 'B', 'C'] as const;
  const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
  const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  function blankForm(): CanonicalPreviewForm {
    const seeds = new Uint32Array(3); globalThis.crypto.getRandomValues(seeds);
    return { voiceId: '', startBeat: '', endBeat: '', harmonyMode: '', harmonyAcknowledged: false, purpose: '',
      settings: { style: '', cot: 'full', guidance_scale: 1.5, num_inference_steps: 50, semantic_min_tokens: 0, semantic_max_tokens: 1024 }, seeds: { A: seeds[0], B: seeds[1], C: seeds[2] } };
  }
  $: if (`${songId}:${proposal.id}` !== ownerKey) resetOwner(`${songId}:${proposal.id}`);
  $: composition = proposal.beforeDocument.composition?.schemaVersion === 3 ? proposal.beforeDocument.composition : null;
  $: operation = proposal.operations.find(item => item.type === 'rational_composition_alternatives');
  $: voices = composition?.voices.filter(item => item.occurrenceId === operation?.occurrenceId && item.partId === operation?.partId) ?? [];
  $: sourceCurrent = proposal.status === 'proposed' && sameId(proposal.baseRevisionId, currentRevisionId);
  $: signature = JSON.stringify({ form, currentRevisionId, status: proposal.status, disabled });
  $: if (prepared && signature !== preparedSignature) { prepared = null; preparedInput = null; lossesAcknowledged = false; }
  $: working = preparing || submitting || savingFeedback;
  $: feedbackReady = !!active && active.candidates.length === 3 && active.candidates.every(candidate => ['succeeded', 'failed', 'outcome_unknown', 'cancelled'].includes(candidate.status));
  $: selectionSummary = describeSelection(proposal, form);
  function describeSelection(value: CoproducerProposal, selection: CanonicalPreviewForm) {
    try { return { selection: canonicalPreviewSelection(value, selection), error: '' }; }
    catch (cause) { return { selection: null, error: message(cause) }; }
  }
  function resetOwner(key: string) {
    ownerKey = key; epoch++; listSequence++; readSequence++; stopPolling();
    form = blankForm();
    const score = proposal.beforeDocument.composition, op = proposal.operations.find(item => item.type === 'rational_composition_alternatives');
    const occurrence = score?.schemaVersion === 3 ? score.occurrences.find(item => item.id === op?.occurrenceId) : null;
    if (occurrence) { form.startBeat = previewBeatText(occurrence.startBeat); form.endBeat = previewBeatText(addPreviewBeats(occurrence.startBeat, occurrence.durationBeats)); }
    form.settings.style = proposal.beforeDocument.musicalPlan?.style ?? '';
    prepared = null; preparedInput = null; preparedSignature = ''; lossesAcknowledged = false;
    sets = []; active = null; selectedSetId = ''; pending = null; error = ''; notice = ''; storageError = '';
    preparing = false; submitting = false; savingFeedback = false; feedbackChoice = ''; feedbackNote = ''; feedbackOwner = ''; feedbackDirty = false; loading = false; pollingPaused = false;
    if (mounted) { restorePending(); void loadSets(); }
  }
  function restorePending() {
    try { pending = readPendingCanonicalPreview(localStorage, songId, proposal.id); }
    catch (cause) { storageError = message(cause); }
  }
  function clearPending() {
    const key = canonicalPreviewStorageKey(songId, proposal.id), stored = localStorage.getItem(key);
    // A second tab may own a newer request. Never remove its recovery record.
    if (stored && JSON.parse(stored).key !== pending?.key) {
      storageError = 'Another tab changed this preview recovery record. Reopen this panel before creating another request.';
      pending = null; return;
    }
    localStorage.removeItem(key); pending = null;
  }
  function validSet(value: CanonicalPreviewSetRead) { return value.scopeKind === 'canonical_occurrence_v1' && sameId(value.songId, songId) && sameId(value.scope.proposalId, proposal.id); }
  function acceptSet(value: CanonicalPreviewSetRead) {
    if (!validSet(value)) throw new Error('The returned preview belongs to a different Song or proposal.');
    if (feedbackOwner !== value.id || !feedbackDirty) { feedbackOwner = value.id; feedbackChoice = value.decision ? value.decision.closestCandidateId ?? 'none' : ''; feedbackNote = value.decision?.note ?? ''; feedbackDirty = false; }
    readSequence++; active = value; selectedSetId = value.id; sets = [value, ...sets.filter(item => item.id !== value.id)]; schedulePolling();
  }
  async function loadSets() {
    const owner = epoch, sequence = ++listSequence, ownerSongId = songId;
    loading = true;
    try {
      const result = await listCanonicalPreviewSets(ownerSongId);
      if (disposed || owner !== epoch || sequence !== listSequence) return null;
      sets = result.previewSets.filter(validSet).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const recovered = pending ? findRecoveredCanonicalPreview(sets, pending) : null;
      if (recovered) { acceptSet(recovered); clearPending(); error = ''; notice = 'Recovered the exact saved A/B/C request. No duplicate generation was submitted.'; }
      else if (!active && sets[0]) acceptSet(sets[0]);
      return recovered;
    } catch (cause) { if (!disposed && owner === epoch && sequence === listSequence) error = `Saved generated previews could not be read: ${message(cause)}`; return null; }
    finally { if (owner === epoch && sequence === listSequence) loading = false; }
  }
  async function readSet(id: string) {
    const owner = epoch, sequence = ++readSequence;
    selectedSetId = id; stopPolling(); if (active?.id !== id) active = null;
    try {
      const result = await getCanonicalPreviewSet(id);
      if (disposed || owner !== epoch || sequence !== readSequence || selectedSetId !== id) return;
      acceptSet(result.previewSet);
    } catch (cause) { if (!disposed && owner === epoch && sequence === readSequence) error = `Status read failed; saved jobs are unchanged. ${message(cause)}`; }
    finally { if (!disposed && owner === epoch && sequence === readSequence) schedulePolling(); }
  }
  function stopPolling() { if (pollTimer) clearTimeout(pollTimer); pollTimer = null; }
  function schedulePolling() {
    stopPolling(); if (disposed || pollingPaused || !isPollingVisible() || !isCanonicalPreviewActive(active)) return;
    const id = active!.id; pollTimer = setTimeout(() => void readSet(id), 2500);
  }
  async function prepare() {
    if (disabled || !sourceCurrent || preparing || submitting || savingFeedback || pending || storageError) return;
    const owner = epoch, submittedSignature = signature, ownerSongId = songId;
    preparing = true; error = ''; notice = ''; prepared = null; lossesAcknowledged = false;
    try {
      const input = await buildCanonicalPreviewInput(proposal, currentRevisionId, structuredClone(form));
      if (disposed || owner !== epoch || signature !== submittedSignature) return;
      const response = await prepareCanonicalPreview(ownerSongId, input);
      if (disposed || owner !== epoch || signature !== submittedSignature) return;
      preparedInput = input; preparedSignature = submittedSignature; prepared = response;
    } catch (cause) { if (!disposed && owner === epoch && signature === submittedSignature) error = message(cause); }
    finally { if (owner === epoch) preparing = false; }
  }
  async function submit(retry = false) {
    if (preparing || submitting || savingFeedback || disabled || storageError) return;
    if (!retry && (!sourceCurrent || !preparedInput || !prepared || prepared.preparation.status !== 'prepared_with_losses' || !lossesAcknowledged || preparedSignature !== signature || pending)) return;
    const owner = epoch; submitting = true; error = ''; notice = '';
    try {
      if (retry) {
        if (!pending) return;
        // Reopening and retrying both read durable state first. POST is never automatically repeated.
        await loadSets(); if (disposed || owner !== epoch || !pending) return;
      } else {
        const next: PendingCanonicalPreview = { version: 1, songId, key: crypto.randomUUID(), input: { ...structuredClone(preparedInput!), preparationSha256: prepared!.preparation.reportSha256 } };
        // Persist before any potentially acknowledged admission. A storage failure prevents the POST.
        localStorage.setItem(canonicalPreviewStorageKey(songId, proposal.id), JSON.stringify(next)); pending = next;
      }
      const submitted = pending!;
      const result = await createCanonicalPreviewSet(submitted.songId, submitted.input, submitted.key);
      if (disposed || owner !== epoch) return;
      listSequence++; loading = false; acceptSet(result.previewSet); clearPending(); prepared = null; preparedInput = null; lossesAcknowledged = false;
      notice = result.reused ? 'Reconnected to the saved A/B/C generation request.' : 'A/B/C jobs are saved. Audio appears after the configured renderer completes; musical acceptance is still unreviewed.';
    } catch (cause) {
      if (disposed || owner !== epoch) return;
      if (cause instanceof ControlApiError && canonicalPreviewAdmissionRejected(cause.code)) {
        clearPending(); prepared = null; preparedInput = null; lossesAcknowledged = false;
        error = `Generation was rejected before new jobs were saved: ${message(cause)}. Review preparation again before requesting another set.`;
      } else {
        error = `Generation was not acknowledged: ${message(cause)}. Check saved state before retrying the exact request.`;
        await loadSets();
      }
    } finally { if (owner === epoch) submitting = false; }
  }
  async function saveFeedback() {
    if (!active || !feedbackReady || !feedbackChoice || working || disabled) return;
    const owner = epoch, id = active.id, input = { closestCandidateId: feedbackChoice === 'none' ? null : feedbackChoice, keepTraits: [], changeTraits: [], note: feedbackNote.trim() || null };
    if (input.closestCandidateId && !active.candidates.some(candidate => candidate.id === input.closestCandidateId && candidate.status === 'succeeded')) return;
    savingFeedback = true; error = '';
    try {
      const result = await saveCanonicalPreviewDecision(id, input);
      if (disposed || owner !== epoch || selectedSetId !== id) return;
      feedbackDirty = false; acceptSet(result.previewSet); notice = 'Listening feedback saved. The score and recordings are unchanged.';
    } catch (cause) {
      if (disposed || owner !== epoch || selectedSetId !== id) return;
      error = `Feedback save was not acknowledged: ${message(cause)}`;
      try {
        const result = await getCanonicalPreviewSet(id), decision = result.previewSet.decision;
        if (disposed || owner !== epoch || selectedSetId !== id) return;
        if (decision?.closestCandidateId === input.closestCandidateId && (decision.note ?? null) === input.note && !decision.keepTraits.length && !decision.changeTraits.length) {
          feedbackDirty = false; acceptSet(result.previewSet); error = ''; notice = 'Recovered your exact saved listening feedback without sending it again.';
        }
      } catch { /* Keep the form and original failure; no automatic mutation retry. */ }
    } finally { if (owner === epoch) savingFeedback = false; }
  }
  function assetUrl(asset: ControlAssetReference) { return /^https?:\/\//i.test(asset.contentUrl) || asset.contentUrl.startsWith('/control/') ? asset.contentUrl : `/control${asset.contentUrl.startsWith('/') ? '' : '/'}${asset.contentUrl}`; }
  function findingText(item: Record<string, unknown>) { return [item.slot, item.code, item.sourceEventId ?? item.sourceHarmonyId ?? item.control, item.message ?? item.reason].filter(value => value !== undefined && value !== null).join(' · '); }
  async function handoff(candidate: CanonicalPreviewCandidateRead, take: ControlTake) {
    if (!active || !canHandoffCanonicalTake(songId, active, candidate, take) || !onUseCandidateTake || disabled || working) return;
    try { await onUseCandidateTake(take, active.id, candidate.id); } catch (cause) { error = message(cause); }
  }
  onMount(() => { mounted = true; restorePending(); void loadSets(); return watchPollingVisibility(schedulePolling, stopPolling); });
  onDestroy(() => { disposed = true; epoch++; stopPolling(); working = false; });
</script>
<section class="generated-preview" aria-label="Generated A/B/C audition">
  <h4>Generated A/B/C audition</h4>
  <p>Render the saved score alternatives as new interpretations. The symbolic audition above is a separate listening tool.</p>
  <p>One selected melody and optional saved harmony reach this bounded native projection. Other parts, source recordings, timing intent, and protection remain in the Song. This does not promise exact score adherence, isolated part audio, or waveform conditioning.</p>
  {#if !sourceCurrent}<p>New generation requires a still-proposed alternative set on the current saved revision. Previously generated takes remain available below.</p>{/if}
  {#if disabled}<p>Save or finish other Song edits before requesting generated previews.</p>{/if}
  <fieldset disabled={disabled || working || !sourceCurrent || !!pending || !!storageError}>
    <legend>Choose exactly what to generate</legend><div class="form-grid">
      <label>Melody voice<select aria-label="Melody voice" bind:value={form.voiceId}><option value="">Choose a saved voice</option>{#each voices as voice}<option value={voice.id}>{voice.name} · {voice.kind}</option>{/each}</select></label>
      <label>Purpose<select aria-label="Purpose" bind:value={form.purpose}><option value="">Choose vocal or instrumental</option><option value="vocal">Vocal with exact saved lyrics</option><option value="instrumental">Instrumental</option></select></label>
      <label>Start beat (absolute fraction)<input bind:value={form.startBeat} placeholder="0 or 1/2"/></label>
      <label>End beat (absolute fraction)<input bind:value={form.endBeat} placeholder="16"/></label>
      <label>Harmony<select aria-label="Harmony" bind:value={form.harmonyMode} on:change={() => form.harmonyAcknowledged = false}><option value="">Choose harmony treatment</option><option value="canonical">Use saved harmony in this range</option><option value="none">Omit harmony from this audition</option></select></label>
      <label>Style direction<input bind:value={form.settings.style} maxlength="1000"/></label>
    </div>
    <p>Native preparation currently supports 1–4 complete meter-aligned bars. Unsupported timing, chords, source boundaries, or indistinct alternatives are reported, never silently clipped.</p>
    {#if selectionSummary.selection}<details><summary>Exact selected event IDs</summary><p>Melody: {selectionSummary.selection.melody.eventIds.join(', ') || 'No events in range'}</p><p>Harmony: {form.harmonyMode === 'canonical' ? selectionSummary.selection.harmonyIds.join(', ') || 'No saved harmony in range' : 'Omitted'}</p></details>{/if}
    <label class="check"><input type="checkbox" bind:checked={form.harmonyAcknowledged}/>I acknowledge this saved harmony selection or deliberate omission.</label>
    <details><summary>Generation settings and seeds</summary><div class="form-grid">
      <label>Conditioning mode<select bind:value={form.settings.cot}><option value="full">Full</option><option value="melody">Melody</option></select></label>
      <label>Guidance<input type="number" min="0" max="20" step="0.1" bind:value={form.settings.guidance_scale}/></label>
      <label>Inference steps<input type="number" min="1" max="128" bind:value={form.settings.num_inference_steps}/></label>
      <label>Minimum semantic tokens<input type="number" min="0" max="1024" bind:value={form.settings.semantic_min_tokens}/></label>
      <label>Maximum semantic tokens<input type="number" min="0" max="1024" bind:value={form.settings.semantic_max_tokens}/></label>
      {#each slots as slot}<label>{slot} seed<input type="number" min="0" max="4294967295" bind:value={form.seeds[slot]}/></label>{/each}
    </div></details>
    <button on:click={() => void prepare()} disabled={!form.voiceId || !form.purpose || !form.harmonyMode || !form.harmonyAcknowledged || !form.settings.style.trim()}>Check native preparation</button>
  </fieldset>
  {#if preparing}<p role="status">Checking exact saved selection and all three musical alternatives…</p>{/if}
  {#if prepared}<section aria-label="Native preparation report">
    <h4>{prepared.preparation.status === 'blocked' ? 'Generation blocked by native preparation' : 'Prepared with conversion losses'}</h4>
    <p>This check created no jobs and contacted no provider. Renderer configured: {prepared.execution.rendererConfigured ? 'yes' : 'no'}; provider dispatch: {prepared.execution.dispatchEnabled ? 'enabled' : 'disabled'}.</p>
    {#if prepared.preparation.findings.length}<ul>{#each prepared.preparation.findings as finding}<li>{findingText(finding)}</li>{/each}</ul>{/if}
    <details><summary>Review all conversion losses ({prepared.preparation.losses.length})</summary><ul>{#each prepared.preparation.losses as loss}<li>{findingText(loss)}</li>{/each}</ul></details>
    <details><summary>Exact preparation evidence and candidate requests</summary><pre>{JSON.stringify(prepared.preparation, null, 2)}</pre></details>
    {#if prepared.preparation.status === 'prepared_with_losses'}<label class="check"><input type="checkbox" bind:checked={lossesAcknowledged} disabled={working || disabled}/>I reviewed the selection and losses and want three new generated interpretations.</label><button on:click={() => void submit()} disabled={!lossesAcknowledged || working || disabled || !sourceCurrent || !!pending}>Generate A/B/C audio</button>{/if}
  </section>{/if}
  {#if pending}<section aria-label="Pending generated preview recovery"><p>An exact generation request is saved locally for recovery. Its outcome must be checked before another request is created.</p><button on:click={() => void loadSets()} disabled={loading || working}>Check saved request</button><button on:click={() => void submit(true)} disabled={working || loading || disabled}>Retry exact saved request</button><details><summary>Pending request identity</summary><p>{pending.key}</p><p>Revision {pending.input.planRevisionId} · preparation {pending.input.preparationSha256}</p></details></section>{/if}
  {#if storageError}<p role="alert">Recovery storage is unavailable: {storageError}</p>{/if}
  {#if submitting}<p role="status">Saving or recovering generated A/B/C jobs…</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
  <section aria-label="Saved generated auditions"><h4>Saved generated auditions</h4>
    <button on:click={() => void loadSets()} disabled={loading || working}>{loading ? 'Reading saved previews…' : 'Refresh saved auditions'}</button>
    {#if sets.length}<label>Reopen generated audition<select value={selectedSetId} on:change={event => void readSet(event.currentTarget.value)} disabled={working}>{#each sets as set}<option value={set.id}>{new Date(set.createdAt).toLocaleString()} · {set.status} · {set.id}</option>{/each}</select></label>{:else if !loading}<p>No saved generated audition for this alternative set yet.</p>{/if}
    {#if active}
      <p>Saved revision {active.scope.planRevisionId} · occurrence {active.scope.occurrenceId} · beats {previewBeatText(active.scope.range.startBeat)}–{previewBeatText(active.scope.range.endBeat)}</p>
      {#if !sameId(active.sourcePlanRevisionId, currentRevisionId)}<p>These takes belong to an earlier Song revision. Reopening them does not change the current score.</p>{/if}
      <p>Status: {active.status}. Generated sound is unreviewed until you listen.</p>
      {#if isCanonicalPreviewActive(active)}<button on:click={() => { pollingPaused = !pollingPaused; schedulePolling(); }}>{pollingPaused ? 'Resume status checks' : 'Pause status checks'}</button><p>Pausing or closing this panel does not cancel saved jobs.</p>{/if}
      <div class="candidates">{#each active.candidates as candidate}<article aria-label={`Generated candidate ${candidate.slot}`}><h4>{candidate.slot} · {candidate.label}</h4><p>{candidate.status} · seed {candidate.seed}</p>
        {#if candidate.failure}<p role="alert">{candidate.failure.code}: {candidate.failure.message}</p>{/if}
        {#each candidate.takes as take}{#if take.generationId === candidate.generationId}<p>{take.name}</p><audio controls preload="none" src={assetUrl(take.audio)} aria-label={`Play generated ${candidate.slot} ${take.name}`}></audio>{#if onUseCandidateTake && candidate.status === 'succeeded'}<button on:click={() => void handoff(candidate, take)} disabled={disabled || working}>Use this Take in Arrange</button>{/if}{/if}{/each}
        {#if !candidate.takes.length && candidate.audio}<audio controls preload="none" src={assetUrl(candidate.audio)} aria-label={`Play generated ${candidate.slot}`}></audio>{/if}
        <details><summary>Saved request, projection, and outcome evidence</summary><pre>{JSON.stringify(candidate, null, 2)}</pre></details>
      </article>{/each}</div>
      {#if active.scoreDecision}<p>Score direction {active.scoreDecision.slot} was kept in revision {active.scoreDecision.planRevisionId}{active.scoreDecision.isCurrentRevision ? ' (current)' : ' (historical)'}. This decision did not place a recording.</p>{/if}
      <fieldset disabled={!feedbackReady || working || disabled}><legend>Listening feedback</legend>
        <label>Closest generated direction<select bind:value={feedbackChoice} on:change={() => feedbackDirty = true}><option value="">Choose after listening</option><option value="none">None of these</option>{#each active.candidates.filter(candidate => candidate.status === 'succeeded') as candidate}<option value={candidate.id}>{candidate.slot} · {candidate.label}</option>{/each}</select></label>
        <label>What worked or needs to change?<textarea bind:value={feedbackNote} on:input={() => feedbackDirty = true} maxlength="4000"></textarea></label>
        <button on:click={() => void saveFeedback()} disabled={!feedbackChoice}>{savingFeedback ? 'Saving feedback…' : 'Save listening feedback'}</button>
      </fieldset>
      {#if !feedbackReady}<p>Listening feedback becomes available when all three jobs have a terminal outcome.</p>{/if}
      <p>Use this Take in Arrange selects the saved recording for manual placement. Keep a score direction with Apply alternative above. Neither action copies generated ABC over the Song or automatically places audio.</p>
      <details><summary>Saved preparation and conversion losses</summary><pre>{JSON.stringify(active.preparationEvidence, null, 2)}</pre></details>
    {/if}
  </section>
</section>
<style>
  .generated-preview{display:grid;gap:14px;margin-top:18px;padding:16px;border:1px solid var(--line,#43434d);border-radius:12px;color:var(--text,#eee);background:var(--card-bg,#14151b)}.form-grid,.candidates{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}fieldset,article{padding:12px;border:1px solid var(--line,#43434d);border-radius:8px;min-width:0}label{display:grid;gap:6px;margin:8px 0}.check{display:flex;align-items:center;gap:8px}input,select,textarea,button{font:inherit;color:inherit;background:var(--control-bg,#22232b);border:1px solid var(--line,#43434d);border-radius:8px;padding:8px;max-width:100%}button{margin:5px 5px 5px 0;cursor:pointer}button:disabled,fieldset:disabled{opacity:.6}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto}p,li{overflow-wrap:anywhere}audio{width:100%}h4{margin:0 0 8px}
</style>
