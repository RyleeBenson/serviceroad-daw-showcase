<script lang="ts">
 import {onDestroy} from 'svelte';
 import type {CoproducerProposal,ControlTake} from '$lib/control-api';
 import type {CompositionV3} from '$lib/composition-v3';
 import {materializeRationalAlternative} from '$lib/rational-alternatives';
 import RationalComposition from './RationalComposition.svelte';
 import CanonicalGeneratedPreview from './CanonicalGeneratedPreview.svelte';
 export let proposal:CoproducerProposal;
 export let busy=false;
 export let songId='';
 export let currentRevisionId='';
 export let generationBlocked=false;
 export let generatedWorking=false;
 export let onUseCandidateTake:((take:ControlTake,previewSetId:string,candidateId:string)=>void|Promise<void>)|null=null;
 export let canApply=false;
 export let acceptedSlot:string|null=null;
 export let onApply:((slot:'A'|'B'|'C')=>Promise<void>)|null=null;
 export let onDismiss:(()=>Promise<void>)|null=null;
 let selectedSlot:'A'|'B'|'C'|null=null,source:'original'|'suggestion'='original',score:CompositionV3|null=null,error='',loading=false,owner='';
 let generation=0,disposed=false;
 $: if(proposal.id!==owner){owner=proposal.id;generation++;selectedSlot=null;score=null;source='original';error='';loading=false;}
 $: operation=proposal.operations.find(op=>op.type==='rational_composition_alternatives');
 $: displayed=source==='original'?proposal.beforeDocument.composition:score;
 $: selectedVariant=operation?.variants.find(item=>item.slot===selectedSlot);
 function changeDetails(change:Record<string,unknown>){
  const original=proposal.beforeDocument.composition?.schemaVersion===3?proposal.beforeDocument.composition.events.find(event=>event.id===change.eventId):null;
  const labels:Record<string,string>={midi:'MIDI pitch',pitchesMidi:'Chord pitches',startBeat:'Start beat',durationBeats:'Duration',velocity:'Velocity'};
  const value=(item:unknown)=>item&&typeof item==='object'&&'n' in item&&'d' in item?`${item.n}/${item.d}`:Array.isArray(item)?item.join(', '):String(item);
  return Object.entries(change).filter(([key,item])=>key!=='eventId'&&item!==null).map(([key,item])=>`${labels[key]||key}: ${value(original?.[key as keyof typeof original])} → ${value(item)}`).join('; ');
 }
 onDestroy(()=>{disposed=true;generation++;});
 async function choose(slot:'A'|'B'|'C'){
  const request=++generation,id=proposal.id;loading=true;error='';
  try{const candidate=await materializeRationalAlternative(proposal,slot);if(disposed||request!==generation||proposal.id!==id)return;score=candidate;selectedSlot=slot;source='suggestion';}
  catch(cause){if(!disposed&&request===generation)error=cause instanceof Error?cause.message:String(cause);}
  finally{if(request===generation)loading=false;}
 }
</script>
<section aria-label="Musical alternatives">
 <h3>A/B/C musical alternatives</h3><p>{proposal.summary}</p><p>Three score variations from one saved revision. Audition them and choose deliberately; the source and siblings stay preserved.</p>
 {#if acceptedSlot}<p>Previously selected: {acceptedSlot}. These saved alternatives remain available for comparison.</p>{/if}
 <div class="choices"><button aria-pressed={source==='original'} on:click={()=>source='original'} disabled={busy||loading||generatedWorking}>Original</button>{#each operation?.variants||[] as variant}<button aria-pressed={selectedSlot===variant.slot&&source==='suggestion'} on:click={()=>void choose(variant.slot)} disabled={busy||loading||generatedWorking}>{variant.slot} · {variant.label}</button>{/each}</div>
 {#if selectedVariant}{#if selectedVariant.events}<p>Replacement phrase: {selectedVariant.events.length} authored notes, rests and chords. Compare the full saved score below.</p>{/if}<p>Changes in {selectedVariant.slot}; all other events stay unchanged.</p><ul aria-label="Selected alternative changes">{#each selectedVariant.changes||[] as change}<li>{change.eventId}: {changeDetails(change)}</li>{/each}</ul>{/if}
 {#if loading}<p role="status">Checking saved musical alternative…</p>{/if}
 {#if error}<p role="alert">{error}</p>{/if}
 {#if displayed?.schemaVersion===3}{#key `${proposal.id}:${source}:${selectedSlot}`}<RationalComposition composition={displayed} revisionId={proposal.baseRevisionId} readonly={true} readonlyReason="Saved alternative comparison · audition is available; your current music stays unchanged." initialOccurrenceId={operation?.occurrenceId||''} initialPartId={operation?.partId||''}/>{/key}{/if}
 {#if onApply}<button on:click={()=>selectedSlot&&onApply?.(selectedSlot)} disabled={!canApply||busy||loading||generatedWorking||!selectedSlot||!!error}>Apply {selectedSlot||'chosen'} alternative</button>{/if}
 {#if onDismiss}<button on:click={()=>onDismiss?.()} disabled={busy||generatedWorking}>Dismiss alternative set</button>{/if}
 {#if songId&&currentRevisionId}<CanonicalGeneratedPreview {songId} {proposal} {currentRevisionId} disabled={busy||generationBlocked} bind:working={generatedWorking} {onUseCandidateTake}/>{/if}
</section>
<style>.choices{display:flex;gap:8px;flex-wrap:wrap}button{font:inherit;padding:8px 12px;border:1px solid var(--line,#cbd5e1);border-radius:8px;color:var(--text,#14243b);background:var(--card-bg,#fff)}button[aria-pressed=true]{outline:2px solid var(--accent,#047c80)}button:disabled{opacity:.55}</style>
