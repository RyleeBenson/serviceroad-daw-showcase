<script lang="ts">
 import {onMount,onDestroy} from 'svelte';
 import {listPerformerProfiles,listPartPerformances,listSourceTimedPerformanceChoices,createPartPerformance,cancelPartPerformance,recoverPartPerformance,applyPartRecording,type SourceTimedPerformanceChoice,type SourceTimedPerformanceRequest,type PerformerProfile,type PartPerformanceRecord,type SongPlanRead,type SongPlanDocument} from '$lib/control-api';
 export let songId:string;
 export let plan:SongPlanRead;
 export let disabled=false;
 export let working=false;
 export let onApplied:(plan:SongPlanRead)=>void=()=>{};
 export let onSave:(request:{expectedRevisionId:string;partId:string;profileId:string;profileSha256:string})=>Promise<void>;
 let profiles:PerformerProfile[]=[],jobs:PartPerformanceRecord[]=[],choices:Record<string,string>={},enabled=false,loaded=false,busy=false,error='',reason='';
 let timingChoices:SourceTimedPerformanceChoice[]=[],timingSelections:Record<string,string>={},occurrenceSelections:Record<string,string>={},timingRevision='',timingNotice='';
 let disposed=false,loadVersion=0,choiceRevision='';
 const recovering=new Map<string,number>();
 $: working=busy;
 const requestKeys=new Map<string,string>();
 $: parts=plan.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition.parts:[];
 $: performance=plan.currentRevision.document.performance;
 $: occurrences=plan.currentRevision.document.composition?.schemaVersion===3?plan.currentRevision.document.composition.occurrences:[];
 $: if(choiceRevision!==plan.currentRevision.id){choiceRevision=plan.currentRevision.id;timingSelections={};occurrenceSelections={};choices=Object.fromEntries((performance?.partBindings??[]).map(b=>[b.partId,b.profileId]));}
 async function refresh(){
  const version=++loadVersion,owner=songId;
  try{
   const [catalog,saved,timing]=await Promise.all([listPerformerProfiles(),listPartPerformances(owner),listSourceTimedPerformanceChoices(owner).catch(()=>({revisionId:'',choices:[] as SourceTimedPerformanceChoice[],unavailable:true}))]);
   if(disposed||songId!==owner||version!==loadVersion)return;
   timingNotice='unavailable' in timing?'Saved source timing could not be read. Ordinary score performance remains available; refresh timing before using it.':'';timingChoices=timing.choices;timingRevision=timing.revisionId;profiles=catalog.profiles;enabled=catalog.enabled;reason=catalog.reason??'';jobs=saved.performances;loaded=true;for(const [id,until] of recovering)if(Date.now()>until||!jobs.some(j=>j.id===id&&['interrupted','failed'].includes(j.status)))recovering.delete(id);
  }catch(cause){if(!disposed&&songId===owner&&version===loadVersion){error=cause instanceof Error?cause.message:String(cause);loaded=true;}}
 }
 onMount(()=>{void refresh();const timer=setInterval(()=>{if(document.visibilityState==='visible'&&(jobs.some(j=>j.status==='queued'||j.status==='running')||[...recovering.values()].some(until=>Date.now()<until)))void refresh();},2000);return()=>clearInterval(timer);});
 onDestroy(()=>{disposed=true;loadVersion++;});
 async function save(partId:string){
  if(disabled||busy)return;
  const profile=profiles.find(p=>p.id===choices[partId]);if(!profile)return;
  busy=true;error='';
  try{await onSave({expectedRevisionId:plan.currentRevision.id,partId,profileId:profile.id,profileSha256:profile.profileSha256});await refresh();}
  catch(cause){error=cause instanceof Error?cause.message:String(cause);}finally{busy=false;}
 }
 function sourceTimingRequest(partId:string):SourceTimedPerformanceRequest|undefined{
  const choice=timingChoices.find(item=>item.referenceId===timingSelections[partId]);
  if(!choice)return undefined;
  return {referenceId:choice.referenceId,contentHash:choice.contentHash,mapSha256:choice.mapSha256,occurrenceId:occurrenceSelections[partId]??''};
 }
 function timingLabel(choice:SourceTimedPerformanceChoice){
  return `${choice.label}: ${choice.timingBasis==='follow_source'?'follow recording':`fit new performance to ${choice.requestedTempoBpm} BPM`} (${choice.mode==='half'?'half-time count':choice.mode==='double'?'double-time count':'source count'})`;
 }
 function canRender(partId:string){
  if(timingSelections[partId]&&(timingRevision!==plan.currentRevision.id||!timingChoices.some(item=>item.referenceId===timingSelections[partId]&&item.available)||!occurrences.some(item=>item.id===occurrenceSelections[partId])))return false;
  if(jobs.some(job=>job.partId===partId&&job.revisionId===plan.currentRevision.id&&['queued','running','interrupted'].includes(job.status)))return false;
  const binding=performance?.partBindings.find(b=>b.partId===partId),profile=profiles.find(p=>p.id===choices[partId]);
  return !!(enabled&&binding&&profile?.available&&profile.sampleRates.includes(performance?.sampleRateHz??48000)&&choices[partId]===binding.profileId&&profile.profileSha256===binding.profileSha256);
 }
 async function render(partId:string,newAttempt=false,timingOverride:SourceTimedPerformanceRequest|null|undefined=undefined){
  if(disabled||busy||!canRender(partId))return;busy=true;error='';
  const owner=songId,revisionId=plan.currentRevision.id,sourceTiming=timingOverride===undefined?sourceTimingRequest(partId):timingOverride;
  const key=`service-road:part-performance:${owner}:${revisionId}:${partId}:${JSON.stringify(sourceTiming??null)}`;
  // Keep this key after an uncertain response. A retry resolves the same job.
  try{
   const idempotencyKey=(!newAttempt&&(requestKeys.get(key)||localStorage.getItem(key)))||crypto.randomUUID();requestKeys.set(key,idempotencyKey);
   localStorage.setItem(key,idempotencyKey);
   const result=await createPartPerformance(owner,{revisionId,partId,endingPolicy:'exact_length_truncate_v1',...(sourceTiming?{sourceTiming}:{})},idempotencyKey);if(disposed||songId!==owner)return;jobs=[result.performance,...jobs.filter(j=>j.id!==result.performance.id)];}
  catch(cause){error=cause instanceof Error?cause.message:String(cause);}finally{busy=false;}
 }
 function replaceTargets(job:PartPerformanceRecord){
  return (plan.currentRevision.document.arrangement?.clips??[]).filter(clip=>clip.source.performanceJobId&&clip.source.performanceJobId!==job.id&&jobs.some(previous=>previous.id===clip.source.performanceJobId&&previous.partId===job.partId));
 }
 async function apply(job:PartPerformanceRecord,clipId?:string){
  if(disabled||busy)return;busy=true;error='';
  const owner=songId,revisionId=plan.currentRevision.id;
  try{const result=await applyPartRecording(owner,job.id,{revisionId,mode:clipId?'replace_clip':'add_track',...(clipId?{clipId}:{})});if(disposed||songId!==owner)return;if(plan.currentRevision.id!==revisionId){error='The Song changed while this recording was being placed. Refresh to view its saved result.';return;}onApplied(result.plan);}
  catch(cause){error=cause instanceof Error?cause.message:String(cause);}finally{busy=false;}
 }
 async function recover(job:PartPerformanceRecord){
  if(disabled||busy||!enabled)return;busy=true;error='';const owner=songId;
  try{await recoverPartPerformance(owner,job.id);if(disposed||songId!==owner)return;recovering.set(job.id,Date.now()+60000);await refresh();}
  catch(cause){if(!disposed&&songId===owner)error=cause instanceof Error?cause.message:String(cause);}finally{busy=false;}
 }
 async function cancel(job:PartPerformanceRecord){
  if(busy)return;busy=true;error='';const owner=songId;
  try{const result=await cancelPartPerformance(owner,job.id);if(disposed||songId!==owner)return;jobs=jobs.map(j=>j.id===job.id?result.performance:j);}
  catch(cause){error=cause instanceof Error?cause.message:String(cause);}finally{busy=false;}
 }
</script>
<details class="performances">
 <summary>Instruments and recordings</summary>
 {#if !parts.length}<p>This route needs an independently authored saved score part. A recording and its timing map alone do not create accompaniment.</p>{/if}
 <p>Choose performers for the saved score. Each recording stays linked to the Song revision that produced it.</p>
 {#if error}<p role="alert">{error}</p>{/if}
 {#if !loaded}<p>Loading instruments…</p>{:else if !enabled}<p>{reason||'Sampled performers are not enabled on this runtime yet.'}</p>{/if}
 {#if profiles.length}
  <p class="note">Current auditions use the score’s exact file length. Expressive articulations and performed ending stops still require qualification.</p>
  {#each parts as part(part.id)}
   {@const binding=performance?.partBindings.find(b=>b.partId===part.id)}
   {@const selectedProfile=profiles.find(p=>p.id===choices[part.id])}
   <div class="part" data-part-id={part.id}>
    <label>{part.name}<select aria-label={`Instrument for ${part.name}`} bind:value={choices[part.id]} disabled={disabled||busy}><option value="">Choose an instrument</option>{#each profiles as profile(profile.id)}<option value={profile.id} disabled={!profile.assignable||!profile.sampleRates.includes(performance?.sampleRateHz??48000)}>{profile.name}</option>{/each}</select></label>
    <button disabled={disabled||busy||!selectedProfile?.assignable||!choices[part.id]||(choices[part.id]===binding?.profileId&&selectedProfile?.profileSha256===binding?.profileSha256)} on:click={()=>save(part.id)}>Save instrument</button>
    {#if timingChoices.length}
     <label>Performance timing<select aria-label={`Performance timing for ${part.name}`} bind:value={timingSelections[part.id]} disabled={disabled||busy}>
      <option value="">Written score timing</option>{#each timingChoices as choice(choice.referenceId)}<option value={choice.referenceId} disabled={!choice.available}>{timingLabel(choice)}{choice.available?'':' · needs review'}</option>{/each}
     </select></label>
     {#if timingSelections[part.id]}<label>Authored section<select aria-label={`Source-timed section for ${part.name}`} bind:value={occurrenceSelections[part.id]} disabled={disabled||busy}>
      <option value="">Choose a section</option>{#each occurrences as occurrence(occurrence.id)}<option value={occurrence.id}>{occurrence.name}</option>{/each}
     </select></label><small>Only this section’s existing notes use the selected recording’s retained timing choice. Other sections and the original recording stay unchanged. Missing timing coverage blocks the render; it does not invent notes or remove them.</small>{/if}
    {/if}
    <button disabled={disabled||busy||!canRender(part.id)} on:click={()=>render(part.id)}>{timingSelections[part.id]?'Render with saved timing':'Render part'}</button>
    {#if selectedProfile}<small>Technical checks: {selectedProfile.technicalQualification}. Listening review: {selectedProfile.ownerReview}. This choice applies throughout the Song.</small>{:else if binding}<small>Saved instrument: {binding.profileId}. Its installed version is currently unavailable; your saved choice is retained.</small>{/if}
   </div>
  {/each}
 {/if}
 <button disabled={busy} on:click={()=>refresh()}>Refresh instruments, timing and recordings</button>
 {#if timingNotice}<p>{timingNotice}</p>{/if}
 {#each jobs as job(job.id)}
  <article><strong>{parts.find(p=>p.id===job.partId)?.name??job.partId}</strong> · {job.status}{#if job.revisionId!==plan.currentRevision.id}<span> · Earlier revision</span>{/if}
   {#if job.sourceTiming}<p>Source-timed sampled performance · {job.sourceTiming.timingBasis==='follow_source'?'follows the retained recording clock':`fits new performance to ${job.sourceTiming.requestedTempoBpm} BPM`} · {job.sourceTiming.request.occurrenceId}. This performs saved notes; it does not compose a new part. Audible attack and release still need listening review.</p>{/if}
   {#if job.status==='completed'&&job.audioAssetId}<audio controls preload="none" src={`/control/v1/assets/${encodeURIComponent(job.audioAssetId)}/content`} aria-label={`Listen to ${parts.find(p=>p.id===job.partId)?.name??job.partId}`}></audio>{/if}
   {#if job.status==='completed'}
    {#if plan.currentRevision.document.arrangement?.clips.some(clip=>clip.source.performanceJobId===job.id)}<p>In this arrangement</p>{:else}
     <button disabled={disabled||busy} on:click={()=>apply(job)}>Add as new track</button>
     {#if replaceTargets(job).length===1}<button disabled={disabled||busy} on:click={()=>apply(job,replaceTargets(job)[0].id)}>Replace earlier part recording</button>{/if}
    {/if}
   {/if}
   {#if job.status==='queued'||job.status==='running'||job.status==='interrupted'}<button disabled={busy} on:click={()=>cancel(job)}>Cancel</button>{/if}
   {#if (job.status==='failed'||job.status==='cancelled')&&job.revisionId===plan.currentRevision.id}
    <button disabled={disabled||busy||!canRender(job.partId)} on:click={()=>render(job.partId,true,job.sourceTiming?.request??null)}>Render a new attempt</button>
    <p>A new attempt creates a separate job. The earlier result and evidence stay saved.</p>
   {/if}
   {#if job.status==='interrupted'||job.status==='failed'}<button disabled={disabled||busy||!enabled} on:click={()=>recover(job)}>Recover recording</button><p>Check retained files without generating again. Uncertain results stay saved for review.</p>{/if}
   {#if job.failureMessage}<p>{job.failureMessage}</p>{/if}
  </article>
 {/each}
</details>
<style>
 .performances{margin-block:1rem;padding:1rem;border:1px solid var(--border,#39404b);border-radius:.6rem}summary{cursor:pointer;font-weight:600}.part{display:flex;align-items:end;gap:.6rem;flex-wrap:wrap;margin-block:.8rem}label{display:grid;gap:.3rem;min-width:12rem}select,button{font:inherit;padding:.45rem}.note{font-size:.9rem;opacity:.8}article{padding:.6rem 0}audio{display:block;width:100%;max-width:34rem;margin-top:.5rem}
</style>
