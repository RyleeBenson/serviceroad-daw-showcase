<script lang="ts">
  import type { ConversationDraft, CoproducerHistory } from '$lib/control-api';

  export let conversationMode = false;
  export let creationMode: 'simple' | 'advanced' = 'advanced';
  export let styleText = '';
  export let newSongName = '';
  export let lyricsText = '';
  export let referenceNotes = '';
  export let message = '';
  export let conversationDraft: ConversationDraft | null = null;
  export let draftIsProposed = false;
  export let contextualReply = false;
  export let conversationScope: 'song' | 'selected-section' = 'selected-section';
  export let conversationContextLabel = 'Whole Song';
  export let conversationSourceLabel = '';
  export let alternativeEditLabel = '';
  export let alternativeSelected = false;
  export let alternativeEditLocked = false;
  export let onClearAlternativeEdit:()=>void=()=>{};
  export let onChooseSource: () => void = () => {};
  export let onClearSource: () => void = () => {};
  export let onConversationScopeChange: (scope: 'song' | 'selected-section') => void = () => {};
  export let history: CoproducerHistory | null = null;
  export let canPropose = false;
  export let canAudition = false;
  export let action = '';
  export let notice = '';
  export let onDiscuss: () => void = () => {};
  export let onAudition: () => void = () => {};
  export let audioRequestEnabled = false;
  export let requestMode: 'create' | 'plan' = 'create';
  export let onRequestModeChange: (mode: 'create' | 'plan') => void = () => {};

  $: messages = history?.messages ?? [];
  $: orderedOutline = [...(conversationDraft?.sequence ?? [])].sort((a, b) => a.order - b.order);
  $: displayedMessages = messages.map(entry => ({ ...entry, displayContent: readableMessage(entry.content) })).filter(entry => entry.displayContent.length > 0);
  $: recentMessages = displayedMessages.slice(-2);
  $: olderMessages = displayedMessages.slice(0, Math.max(0, displayedMessages.length - 2));
  $: savedMaterials = [...messages].reverse().find(entry => entry.context?.materials)?.context?.materials ?? conversationDraft?.materials ?? { lyrics: '', referenceNotes: '' };
  $: materialsPresent = !!(lyricsText || referenceNotes || savedMaterials.lyrics || savedMaterials.referenceNotes);

  function readableMessage(content: string) {
    const lines = content.split('\n');
    const result: string[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const trimmed = line.trim().replace(/^•\s*/, '');
      if (/^No explicit (KEEP|NO CHANGE) item\.?$/i.test(trimmed)) continue;
      if (/^(KEEP|NO CHANGE)$/i.test(trimmed)) {
        let next = index + 1;
        while (next < lines.length && !lines[next].trim()) next += 1;
        if (next >= lines.length || /^(KEEP|NO CHANGE)$/i.test(lines[next].trim()) || /^No explicit (KEEP|NO CHANGE) item\.?$/i.test(lines[next].trim().replace(/^•\s*/, ''))) continue;
      }
      result.push(line);
    }
    return result.join('\n').trim();
  }
</script>

<section class="conversation-surface" aria-label="Song conversation">
  <div class="composer">
    {#if audioRequestEnabled && !alternativeEditLabel}<div class="scope-picker" role="group" aria-label="How to develop this Song">
      <button type="button" class:chosen={requestMode==='create'} aria-pressed={requestMode==='create'} onclick={()=>onRequestModeChange('create')} disabled={!!action}>Simple</button>
      <button type="button" class:chosen={requestMode==='plan'} aria-pressed={requestMode==='plan'} onclick={()=>onRequestModeChange('plan')} disabled={!!action}>Plan</button>
    </div>{/if}
    <label class="field-label direction-label" for="song-direction">{conversationMode ? 'What would you like to make?' : 'What would you like to change?'}</label>
    {#if alternativeEditLabel}<div class="source-choice" aria-label="Written alternative edit target"><span>Editing written music: {alternativeEditLabel}</span><button type="button" disabled={!!action || !!message.trim() || alternativeEditLocked} onclick={onClearAlternativeEdit}>Return to Song conversation</button></div><p class="quiet">Choose the section and part in the alternative editor, then use Edit written music in chat to change scope. Clear an unsent message before changing its target.</p>{:else if contextualReply}
      <div class="scope-picker" role="group" aria-label="Conversation scope">
        <span>For</span>
        <button type="button" class:chosen={conversationScope === 'song'} aria-pressed={conversationScope === 'song'} onclick={() => onConversationScopeChange('song')} disabled={!!action}>Whole Song</button>
        <button type="button" class:chosen={conversationScope === 'selected-section'} aria-pressed={conversationScope === 'selected-section'} onclick={() => onConversationScopeChange('selected-section')} disabled={!!action}>Selected music</button>
        <span class="scope-context">{conversationContextLabel}</span>
      </div>
    {/if}
    {#if contextualReply && !alternativeEditLabel}<div class="source-choice" aria-label="Audio source for this request">
      <span>{conversationSourceLabel ? `Selected audio: ${conversationSourceLabel}` : 'Start from your description or choose saved audio.'}</span>
      <button type="button" onclick={onChooseSource} disabled={!!action}>{conversationSourceLabel ? 'Change audio source' : 'Choose or add audio'}</button>
      {#if conversationSourceLabel}<button type="button" onclick={onClearSource} disabled={!!action}>Use description only</button>{/if}
    </div>{/if}
    {#if alternativeSelected && !alternativeEditLabel}<p class="quiet">This conversation targets the active Song or selected recording. To edit the saved alternative’s notes, choose Edit written music in chat beside its score.</p>{/if}
    <textarea id="song-direction" aria-label={contextualReply ? 'What would you change, or what should we develop next?' : undefined} bind:value={message} rows="4" placeholder={conversationMode ? 'Start with a guitar riff, make a complete song, or describe the music you hear.' : contextualReply ? 'Describe a change or the next part to develop.' : 'What would you like to explore or change?'} disabled={!!action}></textarea>
    {#if notice}<p class="notice" role="status">{notice}</p>{/if}
    <div class="composer-actions">
      <button class="send-direction" onclick={onDiscuss} disabled={!canPropose || !message.trim() || !!action} aria-busy={!!action}>{action === 'creating' ? 'Working…' : action === 'applying' ? 'Saving change…' : action === 'dismissing' ? 'Dismissing…' : alternativeEditLabel ? 'Propose alternative edit' : audioRequestEnabled ? (requestMode==='plan' ? 'Develop the plan' : contextualReply ? 'Make this change' : 'Create music') : conversationMode ? 'Start Song' : 'Send'}</button>
      {#if audioRequestEnabled && !alternativeEditLabel && requestMode==='plan'}<button class="send-direction" onclick={onAudition} disabled={!canAudition || !message.trim() || !!action}>Make an audition</button>{/if}
      <p class="quiet">{alternativeEditLabel ? 'Proposes a note, rhythm or velocity change to this saved alternative. Review and Apply it before auditioning; this step creates no recording.' : audioRequestEnabled ? requestMode==='plan' ? 'Develop the plan saves planning or requested editable notation. Make an audition creates real audio, then pauses for your draft choice before the next step. Keep is optional.' : 'Delegate one sound, a part, or a whole song. Each completed audio draft is saved and can guide the next step. Listen and choose what to keep.' : contextualReply ? 'Draft edits save automatically. Changes to kept music need your review.' : conversationMode ? 'Saves your outline or requested editable score. Audio is created in a separate step.' : 'Review suggestions before choosing Keep.'}</p>
    </div>
  </div>

  {#if conversationDraft}
    <details class="outline-detail">
      <summary>{draftIsProposed ? 'Suggested song direction · review before Keep' : 'Saved song direction'}{orderedOutline.length ? ` · ${orderedOutline.length} sections` : ''}</summary>
      <p>{conversationDraft.style || 'Style not set'}{#if conversationDraft.tempoBpm} · {conversationDraft.tempoBpm} BPM{/if}{#if conversationDraft.feltPulse} · {conversationDraft.feltPulse}{/if}</p>
      {#if conversationDraft.pinnedRequirements.length}<p><strong>Keep:</strong> {conversationDraft.pinnedRequirements.join(' · ')}</p>{/if}
      {#if conversationDraft.unresolvedChoices.length}<p><strong>Open choices:</strong> {conversationDraft.unresolvedChoices.join(' · ')}</p>{/if}
      {#if orderedOutline.length}<ol>{#each orderedOutline as entry (entry.id)}{@const identity=conversationDraft.sectionIdentities.find(item=>item.id===entry.sectionId)}<li><strong>{identity?.name ?? 'Untitled section'}</strong> · {identity?.role || 'role open'} · {#if entry.approximateBars}{entry.approximateBars.min}–{entry.approximateBars.max} bars{:else}length open{/if}{#if entry.treatment} · {entry.treatment}{/if}{#if identity?.recurringIdeas.length} · {identity.recurringIdeas.join(' · ')}{/if}</li>{/each}</ol>{/if}
      {#if conversationDraft.proposedChoices?.length}<h4>Reversible choices</h4><ul>{#each conversationDraft.proposedChoices as choice}<li>{choice}</li>{/each}</ul>{/if}
    </details>
  {/if}

  {#if !alternativeEditLabel}<details class="optional-materials">
    <summary>{lyricsText || referenceNotes ? 'Lyrics & references · edits ready to send' : materialsPresent ? 'Lyrics & references · saved material' : 'Add lyrics or references'}{conversationMode ? ' · optional song details' : ''}</summary>
    {#if conversationMode}
      <label class="field-label" for="new-song-name">Song name <span>optional</span></label>
      <input id="new-song-name" class="name-input" bind:value={newSongName} maxlength="120" placeholder="Working Song" disabled={!!action} />
      {#if creationMode === 'advanced'}<label class="field-label" for="song-style">Style or influences <span>optional</span></label><input id="song-style" class="name-input" bind:value={styleText} maxlength="1000" disabled={!!action}/>{/if}
    {/if}
    {#if savedMaterials.lyrics}<div class="saved-material"><h4>Saved lyrics · verbatim</h4><pre>{savedMaterials.lyrics}</pre></div>{/if}
    {#if savedMaterials.referenceNotes}<div class="saved-material"><h4>Saved reference notes</h4><pre>{savedMaterials.referenceNotes}</pre></div>{/if}
    {#if materialsPresent}<p class="quiet">Leave a replacement field blank to keep the saved material unchanged.</p>{/if}
    <label class="field-label" for="song-lyrics">{savedMaterials.lyrics ? 'Replace lyrics' : 'Lyrics'} <span>kept verbatim</span></label>
    <textarea id="song-lyrics" class="material-input" bind:value={lyricsText} rows="5" placeholder={savedMaterials.lyrics ? 'Paste replacement lyrics. Leave blank to keep the saved lyrics.' : 'Paste lyrics exactly as written. They are stored as supplied.'} spellcheck="false" disabled={!!action}></textarea>
    <label class="field-label" for="song-references">{savedMaterials.referenceNotes ? 'Update reference notes' : 'Reference notes'}</label>
    <textarea id="song-references" class="material-input" bind:value={referenceNotes} rows="3" placeholder={savedMaterials.referenceNotes ? 'Add replacement reference notes, or leave blank to keep the saved notes.' : 'Describe what matters about your musical references.'} disabled={!!action}></textarea>
  </details>{/if}

  {#if contextualReply && displayedMessages.length}
    <details class="conversation-history" aria-label="Saved conversation history">
      <summary>Conversation history ({displayedMessages.length} messages)</summary>
      {#each displayedMessages as entry (entry.id)}<article class:user-message={entry.role==='user'} class="message-card"><p class="message-role">{entry.role==='user'?'You':'Coproducer'}</p><p class="message-copy">{entry.displayContent}</p></article>{/each}
    </details>
  {:else if displayedMessages.length}
    <section class="conversation-history" aria-label="Saved conversation history" aria-live="polite">
      {#if olderMessages.length}<details class="older-history"><summary>Earlier conversation ({olderMessages.length} messages)</summary>{#each olderMessages as entry (entry.id)}<article class:user-message={entry.role==='user'} class="message-card"><p class="message-role">{entry.role==='user'?'You':'Coproducer'}</p><p class="message-copy">{entry.displayContent}</p></article>{/each}</details>{/if}
      {#each recentMessages as entry (entry.id)}
        <article class:user-message={entry.role === 'user'} class="message-card">
          <p class="message-role">{entry.role === 'user' ? 'You' : 'Coproducer'}</p>
          <p class="message-copy">{entry.displayContent}</p>
        </article>
      {/each}
    </section>
  {/if}
</section>

<style>
  .source-choice{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--text-subtle)}.source-choice span{flex:1 1 220px;overflow-wrap:anywhere}.source-choice button{min-height:40px}
  .conversation-surface{display:grid;gap:12px;min-width:0}.quiet{font-size:12px;color:var(--text-subtle);margin:7px 0}.composer{display:grid;gap:8px;min-width:0}.field-label{display:flex;gap:7px;align-items:baseline;font-size:12px;color:var(--text-strong);font-weight:600}.direction-label{font-size:18px;margin-bottom:4px}.field-label span{font-weight:400;color:var(--text-subtle)}textarea,.name-input{box-sizing:border-box;width:100%;resize:vertical;background:var(--control-bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:12px;font:inherit;font-size:13px}.name-input{resize:none}.scope-picker{display:flex;align-items:center;gap:6px;flex-wrap:wrap;color:var(--text-subtle);font-size:12px}.scope-picker button{min-height:40px}.scope-picker button.chosen{background:var(--active-bg);border-color:var(--active-border);color:var(--text-strong)}.scope-context{margin-left:auto;color:var(--text);font-weight:600}.composer-actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.composer-actions p{flex:1 1 220px}.send-direction{font-size:13px;font-weight:700;padding:10px 15px;min-height:44px}.notice{font-size:13px;color:var(--text);margin:0}.outline-detail{border-top:1px solid var(--line);padding-top:7px;font-size:12px}.outline-detail p,.outline-detail li{font-size:12px;line-height:1.45;color:var(--text)}.outline-detail ol{padding-left:20px;margin:6px 0}.outline-detail li{margin:4px 0}.optional-materials{font-size:12px}.optional-materials>label{margin:10px 0 6px}.optional-materials textarea{font-size:13px}.saved-material h4{font-size:12px;margin:10px 0 5px;color:var(--text-strong)}.saved-material pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:13px;line-height:1.5;color:var(--text);margin:0;padding:10px;background:var(--control-bg);border:1px solid var(--line);border-radius:8px}.conversation-history{max-height:270px;overflow:auto;padding-right:4px}.conversation-history>summary{min-height:44px;align-content:center}.older-history{border-top:1px solid var(--line);padding-top:6px;font-size:12px}.message-card{border:1px solid var(--line);background:var(--control-bg);border-radius:10px;padding:10px 12px;min-width:0;margin-top:8px}.message-card.user-message{background:var(--active-bg);border-color:var(--active-border)}.message-role{font-size:11px;color:var(--text-subtle);font-weight:700;margin:0 0 5px}.message-copy{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.5;color:var(--text);margin:0}.conversation-surface button:focus-visible,.conversation-surface input:focus-visible,.conversation-surface textarea:focus-visible,.conversation-surface summary:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}.optional-materials>summary,.outline-detail>summary{min-height:44px;align-content:center;cursor:pointer;color:var(--text-strong)}
  @media(max-width:560px){.composer-actions p{flex-basis:100%}textarea,.name-input{font-size:16px}.scope-context{flex-basis:100%;margin-left:0}}
</style>
