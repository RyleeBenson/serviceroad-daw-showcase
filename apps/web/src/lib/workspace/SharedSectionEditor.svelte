<script lang="ts">
 import type {MusicalPlan} from '$lib/phase-a-api';
 import {previewSharedSection,linkMusicalOccurrence,inheritMusicalField,sharedSectionFields,type SharedSection,type SharedSectionField} from '$lib/musical-plan-sections';
 export let musicalPlan:MusicalPlan;
 export let disabled=false;
 export let dirty=false;
 export let onChange:(plan:MusicalPlan)=>void=()=>{};
 let sourceOccurrenceId='',selectedDefinitionId='',editing:SharedSection|null=null,error='',editingBase='';
 $: savedDefinition=musicalPlan.sectionDefinitions?.find(item=>item.id===selectedDefinitionId);
 $: dirty=!!editing&&JSON.stringify(editing)!==JSON.stringify(savedDefinition);
 $: editingStale=!!editing&&!!editingBase&&JSON.stringify(savedDefinition)!==editingBase;
 let preview:ReturnType<typeof previewSharedSection>|null=null,previewBase='';
 $: if(!musicalPlan.occurrences.some(item=>item.id===sourceOccurrenceId))sourceOccurrenceId=musicalPlan.occurrences[0]?.id||'';
 $: if(preview&&JSON.stringify(musicalPlan)!==previewBase){preview=null;error='The Plan changed. Preview the shared change again.';}
 function createShared(){
  if(disabled)return;const occurrence=musicalPlan.occurrences.find(item=>item.id===sourceOccurrenceId);if(!occurrence)return;
  const definition:SharedSection={id:`section-${crypto.randomUUID()}`,name:occurrence.name,harmonicIntent:occurrence.harmonicIntent,requiredPartIds:[...occurrence.requiredPartIds],recurringIdeaIds:[...occurrence.recurringIdeaIds]};
  const next=structuredClone(musicalPlan);next.sectionDefinitions=[...(next.sectionDefinitions||[]),definition];
  onChange(linkMusicalOccurrence(next,occurrence.id,definition.id));selectedDefinitionId=definition.id;editing=structuredClone(definition);editingBase=JSON.stringify(definition);preview=null;
 }
 function editDefinition(id:string){selectedDefinitionId=id;const definition=musicalPlan.sectionDefinitions?.find(item=>item.id===id);editing=definition?structuredClone(definition):null;editingBase=definition?JSON.stringify(definition):'';preview=null;error='';}
 function toggle(field:'requiredPartIds'|'recurringIdeaIds',id:string,checked:boolean){if(!editing)return;editing={...editing,[field]:checked?[...editing[field],id]:editing[field].filter(item=>item!==id)};preview=null;}
 function reviewChange(){if(disabled||!editing||editingStale)return;error='';if(!editing.name.trim()||!editing.harmonicIntent.trim()){error='Give the shared section a name and harmony direction.';return;}preview=previewSharedSection(musicalPlan,editing);previewBase=JSON.stringify(musicalPlan);}
 function applyChange(){if(disabled||!preview||previewBase!==JSON.stringify(musicalPlan))return;const next=preview.plan;preview=null;editingBase=JSON.stringify(editing);onChange(next);}
 const label=(field:string)=>field==='harmonicIntent'?'harmony':field==='requiredPartIds'?'active parts':'recurring ideas';
 const names=(ids:string[])=>musicalPlan.occurrences.filter(item=>ids.includes(item.id)).map(item=>item.name).join(', ')||'None';
 function inherit(occurrenceId:string,field:string){if(!disabled&&sharedSectionFields.includes(field as SharedSectionField))onChange(inheritMusicalField(musicalPlan,occurrenceId,field as SharedSectionField));}
</script>
<section aria-label="Shared section identities" class="shared-sections">
 <h4>Shared sections and local variations</h4>
 <p>Link returning sections to one musical idea. Existing local music is preserved when linking; timing and transitions stay local.</p>
 <label>Create a shared section from<select bind:value={sourceOccurrenceId} disabled={disabled}>{#each musicalPlan.occurrences as occurrence}<option value={occurrence.id}>{occurrence.name}</option>{/each}</select></label>
 <button type="button" disabled={disabled||!sourceOccurrenceId} on:click={createShared}>Create shared identity</button>
 {#each musicalPlan.occurrences as occurrence (occurrence.id)}
  <div class="occurrence-link"><label>{occurrence.name} uses<select value={occurrence.sectionDefinitionId||''} disabled={disabled} on:change={event=>onChange(linkMusicalOccurrence(musicalPlan,occurrence.id,event.currentTarget.value))}><option value="">Independent section</option>{#each musicalPlan.sectionDefinitions||[] as definition}<option value={definition.id}>{definition.name}</option>{/each}</select></label>
  {#each occurrence.sectionOverrides||[] as field}<p>Local {label(field)} override <button type="button" disabled={disabled} on:click={()=>inherit(occurrence.id,field)}>Use shared {label(field)}</button></p>{/each}</div>
 {/each}
 {#if musicalPlan.sectionDefinitions?.length}
  <label>Edit shared identity<select value={selectedDefinitionId} disabled={disabled} on:change={event=>editDefinition(event.currentTarget.value)}><option value="">Choose a shared section</option>{#each musicalPlan.sectionDefinitions as definition}<option value={definition.id}>{definition.name}</option>{/each}</select></label>
 {/if}
 {#if editing}
  <label>Shared name<input bind:value={editing.name} disabled={disabled} on:input={()=>preview=null}/></label>
  <label>Shared harmony<textarea bind:value={editing.harmonicIntent} disabled={disabled} on:input={()=>preview=null}></textarea></label>
  <fieldset disabled={disabled}><legend>Shared active parts</legend>{#each musicalPlan.parts as part}<label><input type="checkbox" checked={editing.requiredPartIds.includes(part.id)} on:change={event=>toggle('requiredPartIds',part.id,event.currentTarget.checked)}/>{part.name}</label>{/each}</fieldset>
  <fieldset disabled={disabled}><legend>Shared recurring ideas</legend>{#each musicalPlan.motifs as motif}<label><input type="checkbox" checked={editing.recurringIdeaIds.includes(motif.id)} on:change={event=>toggle('recurringIdeaIds',motif.id,event.currentTarget.checked)}/>{motif.description}</label>{/each}</fieldset>
  <button type="button" disabled={disabled||editingStale} on:click={reviewChange}>Preview shared change</button><button type="button" disabled={disabled} on:click={()=>editDefinition(selectedDefinitionId)}>Discard shared draft</button>
 {/if}
 {#if preview}<div role="status"><p>Occurrences changing: {names(preview.affectedOccurrenceIds)}</p><p>Local overrides preserved: {names(preview.preservedOverrideIds)}</p><p>Section timing and transitions stay unchanged. This updates the Plan direction; the saved score remains available.</p><button type="button" disabled={disabled} on:click={applyChange}>Apply shared Plan change</button><button type="button" on:click={()=>preview=null}>Cancel shared change</button></div>{/if}
 {#if editingStale}<p role="alert">The shared definition changed. Select it again before preparing a new shared edit.</p>{/if}
 {#if error}<p role="alert">{error}</p>{/if}
</section>
<style>
 .shared-sections{display:grid;gap:12px;padding:16px;border:1px solid var(--line,#cbd5e1);border-radius:12px}label{display:grid;gap:5px}input,select,textarea,button{font:inherit;color:var(--text,#14243b);background:var(--card-bg,#fff);border:1px solid var(--line,#cbd5e1);border-radius:6px;padding:8px}input[type=checkbox]{width:auto}fieldset{display:grid;gap:8px}fieldset label{display:flex;align-items:center;gap:8px}.occurrence-link{padding:8px 0;border-bottom:1px solid var(--line,#cbd5e1)}p{margin:0}button:disabled{opacity:.55}
</style>
