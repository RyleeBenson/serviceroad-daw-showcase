<script lang="ts">
 import {onMount,onDestroy} from 'svelte';
 import {getSongPlan} from '$lib/control-api';
 import type {SongPlanRead} from '$lib/control-api';
 import {readSongProtections,editSongProtection,type ProtectionSnapshot,type ProtectionRequest,type ProtectionCommand} from '$lib/song-protections-api';
 export let songId:string;
 export let plan:SongPlanRead;
 export let disabled=false;
 export let working=false;
 export let selectedOccurrenceId='';
 export let onSaved:(plan:SongPlanRead)=>void=()=>{};
 export let onRefresh:()=>void=()=>{};
 let mounted=false,sequence=0,saveSequence=0,contextEpoch=0,observedSong='',observedRevision='',loading=false,error='',notice='';
 let snapshot:ProtectionSnapshot|null=null,pending:ProtectionRequest|null=null;
 let occurrenceId='',partId='',protectionClass:'symbolic'|'effective_timing'='symbolic',sampleRateHz=48000;
 $: score=plan.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition:null;
 $: if(score&&!score.occurrences.some(value=>value.id===occurrenceId))occurrenceId=score.occurrences.some(value=>value.id===selectedOccurrenceId)?selectedOccurrenceId:score.occurrences[0]?.id??'';
 $: if(score&&!score.parts.some(value=>value.id===partId))partId=score.parts[0]?.id??'';
 $: if(mounted&&(observedSong!==songId||observedRevision!==plan.currentRevision.id)){
  const changedSong=observedSong!==songId;contextEpoch++;observedSong=songId;observedRevision=plan.currentRevision.id;
  if(changedSong){saveSequence++;pending=null;notice='';working=false;}
  void load();
 }
 $: current=!!snapshot&&snapshot.planRevisionId===plan.currentRevision.id;
 $: entries=current?snapshot?.protections.entries??[]:[];
 $: canEdit=!!score&&current&&!disabled&&!working&&!loading&&!pending;
 const title=(kind:string)=>({symbolic:'Written music',effective_timing:'Effective timing',dry_recording:'Dry recording',processed_track:'Processed track',final_contribution:'Final contribution'}[kind]??kind);
 onMount(()=>{mounted=true;});
 onDestroy(()=>{mounted=false;sequence++;saveSequence++;working=false;});
 async function load(){
  const token=++sequence,owner=songId;loading=true;error='';snapshot=null;
  try{const value=await readSongProtections(owner);if(!mounted||token!==sequence||owner!==songId)return;snapshot=value;if(value.planRevisionId!==plan.currentRevision.id)error='The Song has a newer saved version. Reload it before changing protection.';}
  catch(cause){if(mounted&&token===sequence)error=cause instanceof Error?cause.message:'Protections could not be read.';}
  finally{if(mounted&&token===sequence)loading=false;}
 }
 async function submit(command?:ProtectionCommand){
  if(working||disabled||(!pending&&!canEdit))return;
  if(!pending){if(!command)return;pending={baseRevisionId:plan.currentRevision.id,editId:crypto.randomUUID(),command};}
  const request=pending,owner=songId,startRevision=plan.currentRevision.id,startEpoch=contextEpoch,saveToken=++saveSequence;working=true;error='';notice='';
  try{
   const result=await editSongProtection(owner,request);
   if(!mounted||songId!==owner||saveToken!==saveSequence)return;
   pending=null;
   if(plan.currentRevision.id!==startRevision||contextEpoch!==startEpoch){notice='Protection was saved in history. Your newer Song version has not been replaced.';return;}
   notice=result.plan.currentRevision.id!==result.plan.publishedRevision.id
    ?'The earlier protection edit is confirmed in history. The current Song is loaded; its saved protections may differ.'
    :request.command.action==='remove'?'Protection unlocked in its own saved revision. You can now make a separate musical edit.':'Protection saved from this exact written music. Future conflicting edits will be blocked.';
   onSaved(result.plan);onRefresh();
  }catch(cause){
   if(!mounted||songId!==owner||saveToken!==saveSequence)return;
   error=cause instanceof Error?cause.message:'Protection was not confirmed.';
   if(typeof cause==='object'&&cause&&'status'in cause&&typeof cause.status==='number'&&cause.status>=400&&cause.status<500)pending=null;
  }finally{if(mounted&&songId===owner&&saveToken===saveSequence)working=false;}
 }
 async function reloadCurrentSong(){
  if(working||disabled)return;
  const owner=songId,startRevision=plan.currentRevision.id,startEpoch=contextEpoch,saveToken=++saveSequence;working=true;error='';
  try{
   const result=await getSongPlan(owner);
   if(!mounted||songId!==owner||saveToken!==saveSequence)return;
   if(!result.plan?.currentRevision)throw new Error('The current Song Plan could not be found.');
   if(plan.currentRevision.id!==startRevision||contextEpoch!==startEpoch){notice='Your newer Song version has not been replaced by the reload.';return;}
   const sameRevision=result.plan.currentRevision.id===startRevision;
   onSaved(result.plan);onRefresh();notice='Current Song reloaded. Review its music before saving a new protection.';
   if(sameRevision)await load();
  }catch(cause){if(mounted&&songId===owner&&saveToken===saveSequence)error=cause instanceof Error?cause.message:'The Song could not be reloaded.';}
  finally{if(mounted&&songId===owner&&saveToken===saveSequence)working=false;}
 }
 function add(){void submit({action:'add',id:crypto.randomUUID(),class:protectionClass,scope:{occurrenceId,partId},...(protectionClass==='effective_timing'?{sampleRateHz}:{})});}
</script>
<section class="protections" aria-label="Saved musical protections">
 <h3>Protect selected music</h3>
 <p>Keep written music or its exact scheduled timing while editing the rest of this Song. Unlock is saved separately before a conflicting edit.</p>
 {#if loading}<p role="status">Reading saved protections…</p>{/if}
 {#if error}<p role="alert">{error}</p>{#if !pending}<button onclick={()=>void load()} disabled={working}>Check protections</button><button onclick={()=>void reloadCurrentSong()} disabled={working||disabled}>Reload current Song</button>{/if}{/if}
 {#if notice}<p role="status">{notice}</p>{/if}
 {#if pending&&!working}<p>The last save is unconfirmed. Check that same edit before making another.</p><button onclick={()=>void submit()} disabled={disabled}>Recover protection save</button>{/if}
 {#if score}
 <div class="controls">
  <label>Section<select aria-label="Protection section" bind:value={occurrenceId} disabled={!canEdit}>{#each score.occurrences as occurrence}<option value={occurrence.id}>{occurrence.name}</option>{/each}</select></label>
  <label>Part<select aria-label="Protection part" bind:value={partId} disabled={!canEdit}>{#each score.parts as part}<option value={part.id}>{part.name}</option>{/each}</select></label>
  <label>Promise<select aria-label="Protection promise" bind:value={protectionClass} disabled={!canEdit}><option value="symbolic">Keep written music exactly</option><option value="effective_timing">Keep effective timing exactly</option></select></label>
  {#if protectionClass==='effective_timing'}<label>Timing sample rate<select aria-label="Protection sample rate" bind:value={sampleRateHz} disabled={!canEdit}>{#each [44100,48000,96000] as rate}<option value={rate}>{rate} Hz</option>{/each}</select></label>{/if}
  <button onclick={add} disabled={!canEdit||!occurrenceId||!partId}>{working?'Saving protection…':'Save protection'}</button>
 </div>
 <p class="scope">{protectionClass==='symbolic'?'Written music includes notes, rests, voices, motif relationships and occurrence boundaries.':'Timing includes note onsets and score releases, upstream tempo and groove, with zero frame tolerance. Instrument release, choke and effects are not protected by this promise.'}</p>
 {/if}
 {#if current}
  {#if entries.length}<ul>{#each entries as entry(entry.id)}<li><strong>{title(entry.class)}</strong> · {score?.occurrences.find(value=>value.id===entry.scope.occurrenceId)?.name??entry.scope.occurrenceId} / {score?.parts.find(value=>value.id===entry.scope.partId)?.name??entry.scope.partId}{entry.sampleRateHz?` · ${entry.sampleRateHz} Hz`:''}<button aria-label={`Unlock ${title(entry.class)} ${entry.scope.occurrenceId} ${entry.scope.partId}`} onclick={()=>void submit({action:'remove',id:entry.id})} disabled={!canEdit}>Unlock separately</button><details><summary>Saved baseline</summary><p>{entry.baselineSha256}</p><p>Allowed difference: zero {entry.tolerance.unit==='sample_frames'?'frames':'symbolic changes'}.</p></details></li>{/each}</ul>{:else}<p>No saved written-music or effective-timing protections.</p>{/if}
  <details><summary>Other protection limits</summary>{#each snapshot?.capabilities.classes.filter(value=>!value.supported)??[] as capability}<p><strong>{title(capability.class)}: unavailable.</strong> {capability.reason}</p>{/each}<p>{snapshot?.capabilities.existingExactMasterPcm}</p></details>
 {/if}
</section>
<style>
 .protections{border:1px solid var(--border,#555);border-radius:10px;padding:1rem;margin:1rem 0}.controls{display:flex;flex-wrap:wrap;align-items:end;gap:.7rem}label{display:grid;gap:.3rem;min-width:0}select,button{font:inherit;max-width:100%;padding:.4rem}li{margin:.7rem 0}li button{margin-left:.7rem}p,details{overflow-wrap:anywhere}.scope{font-size:.9rem;opacity:.85}ul{padding-left:1.3rem}
</style>
