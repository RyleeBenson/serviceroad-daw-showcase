<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { AudioLibraryAsset } from '$lib/control-api';
  import { readAudioTransformCapability, listAudioTransforms, readAudioTransform, startAudioTransform, actOnAudioTransform, audioTransformJobId } from '$lib/audio-transform-api';
  import type { AudioTransformRequest, AudioTransformCapability, AudioTransformJob, AudioTransformResult } from '$lib/audio-transform-api';
  export let songId='';
  export let baseRevisionId:string|null=null;
  export let source:AudioLibraryAsset|null=null;
  export let region:{startSample:number;endSample:number;sampleRateHz:number}|null=null;
  export let disabled=false;
  export let onSaved:(ownerSongId:string)=>void=()=>{};
  type Pending={songId:string;id:string;key:string;request:AudioTransformRequest};
  let capability:AudioTransformCapability|null=null, jobs:AudioTransformJob[]=[], pending:Pending|null=null, job:AudioTransformJob|null=null;
  let busy=false, loading=false, error='', notice='', missing=false, owner='', generation=0, disposed=false;
  let pitch='1', duration='1', formant:'preserved'|'shifted'='preserved';
  const ratios:Record<string,{numerator:number;denominator:number}>={'0.5':{numerator:1,denominator:2},'0.75':{numerator:3,denominator:4},'1':{numerator:1,denominator:1},'1.25':{numerator:5,denominator:4},'1.5':{numerator:3,denominator:2},'2':{numerator:2,denominator:1}};
  const terminal=(value:AudioTransformJob|null)=>Boolean(value&&['succeeded','failed','cancelled','interrupted'].includes(value.status));
  const storageKey=(id:string)=>`audio-transform:${id.toLowerCase()}`;
  const message=(cause:unknown)=>cause instanceof Error?cause.message:String(cause);
  $: selectedRate=source?.decodeSampleRateHz??0;
  $: selection=region??(source?.sampleCount?{startSample:0,endSample:source.sampleCount,sampleRateHz:selectedRate}:null);
  $: valid=Boolean(source&&selection&&selection.sampleRateHz===48000&&source.asset.channels===2&&Number.isSafeInteger(source.sampleCount)&&selection.startSample>=0&&selection.endSample<=source.sampleCount&&selection.endSample-selection.startSample>=24000&&selection.endSample-selection.startSample<=1440000);
  $: if(songId.toLowerCase()!==owner) {owner=songId.toLowerCase();void load(owner);}
  onDestroy(()=>{disposed=true;generation++;});
  const current=(id:string,seq:number)=>!disposed&&songId.toLowerCase()===id&&generation===seq;
  async function load(id:string){
    const seq=++generation;capability=null;jobs=[];pending=null;job=null;busy=false;loading=true;error='';notice='';missing=false;
    if(!id){loading=false;return;}
    try{
      const saved=localStorage.getItem(storageKey(id));if(saved){const value=JSON.parse(saved);if(value.songId===id&&typeof value.id==='string'&&typeof value.key==='string'&&value.request?.schemaVersion===1)pending=value;else throw new Error('The retained transform request needs review.');}
      const [ready,history]=await Promise.all([readAudioTransformCapability(),listAudioTransforms(id)]);if(!current(id,seq))return;capability=ready;jobs=history.jobs??[];job=pending?jobs.find(value=>value.id===pending?.id)??null:null;
    }catch(cause){if(current(id,seq))error=message(cause);}finally{if(current(id,seq))loading=false;}
  }
  function accept(result:AudioTransformResult,id:string,seq:number){
    if(!current(id,seq))return;
    if(result.notFound){missing=true;notice='No saved job was found. You may retry the identical request with its retained key.';return;}
    if(!result.job||result.job.songId.toLowerCase()!==id||result.job.id!==pending?.id)throw new Error('The returned job does not match this retained Song request.');
    job=result.job;missing=false;jobs=[job,...jobs.filter(value=>value.id!==job?.id)];
    if(job.status==='succeeded'){notice='Transformed audio is saved as a new Take. The arrangement still uses your existing audio.';onSaved(id);}
  }
  async function submit(retry=false){
    if(busy||loading)return;
    const id=owner,seq=++generation;busy=true;error='';notice='';
    try{
      if(!retry){
        if(pending||disabled||!capability?.available||!valid||!source||!selection||!baseRevisionId)throw new Error('Choose a supported source range and current saved Song revision.');
        const request:AudioTransformRequest={schemaVersion:1,baseRevisionId:baseRevisionId.toLowerCase(),sources:[{assetId:source.asset.id.toLowerCase(),sha256:source.asset.sha256,startFrame:selection.startSample,endFrame:selection.endSample,sampleRateHz:selection.sampleRateHz}],pitchRatio:ratios[pitch],durationRatio:ratios[duration],formantMode:formant,linkedPolicy:'joint_channels_shared_map'};
        const key=crypto.randomUUID(),idForJob=await audioTransformJobId(id,key);if(!current(id,seq))return;
        const saved={songId:id,id:idForJob,key,request};localStorage.setItem(storageKey(id),JSON.stringify(saved));pending=saved;
      }
      if(!pending||pending.songId!==id||(retry&&!missing))throw new Error('Check the retained request before retrying.');
      const saved=pending;accept(await startAudioTransform(id,saved.request,saved.key),id,seq);
    }catch(cause){if(current(id,seq))error=message(cause);}finally{if(current(id,seq))busy=false;}
  }
  async function check(action?:'cancel'|'reconcile'){
    if(busy||!pending)return;const saved=pending,id=owner,seq=++generation;busy=true;error='';
    try{accept(await(action?actOnAudioTransform(id,saved.id,action):readAudioTransform(id,saved.id)),id,seq);}catch(cause){if(current(id,seq))error=message(cause);}finally{if(current(id,seq))busy=false;}
  }
  function prepare(){if(!terminal(job)||busy)return;localStorage.removeItem(storageKey(owner));pending=null;job=null;missing=false;notice='Previous results remain in this Song history.';}
  async function refresh(){if(busy)return;await load(owner);}
</script>
<section class="transform" aria-label="Transform selected audio">
  <h4>Change pitch or duration</h4>
  <p>Create a separate audio Take from the selected recording. Your original stays saved.</p>
  {#if loading}<p role="status">Checking local audio processing…</p>{/if}
  {#if capability&&!capability.available}<p role="status">{capability.diagnostic||'Audio transformation is not configured on this runtime.'}</p>{/if}
  <p class="limits">This local CPU tool supports a stereo 48 kHz selection of 0.5–30 seconds. Musical quality has not yet been reviewed. Linked-group processing is available through the API; these controls use one selected source.</p>
  {#if source&&selection}<p>Selected: {source.fileName} · {(selection.endSample-selection.startSample)/selection.sampleRateHz} seconds{source.role==='estimated_stem'?' · estimated separated source':''}</p>{:else}<p>Select a source or mark a region in the waveform below.</p>{/if}
  <div class="controls">
    <label>Pitch ratio <select aria-label="Pitch ratio" bind:value={pitch} disabled={busy||!!pending}><option value="0.5">½ · down one octave</option><option value="0.75">¾</option><option value="1">1 · unchanged</option><option value="1.25">1¼</option><option value="1.5">1½</option><option value="2">2 · up one octave</option></select></label>
    <label>Duration ratio <select aria-label="Duration ratio" bind:value={duration} disabled={busy||!!pending}><option value="0.5">½ · shorter</option><option value="0.75">¾</option><option value="1">1 · unchanged</option><option value="1.25">1¼</option><option value="1.5">1½</option><option value="2">2 · longer</option></select></label>
    <label>Formants with pitch <select aria-label="Formants with pitch" bind:value={formant} disabled={busy||!!pending}><option value="preserved">Preserve formants</option><option value="shifted">Shift with pitch</option></select></label>
  </div>
  <p class="limits">Formants can follow the pitch shift or use the processor’s preservation mode. An independent formant amount is unavailable. Output duration is measured; transient alignment is approximate.</p>
  {#if !pending}<button onclick={()=>void submit()} disabled={disabled||loading||busy||!capability?.available||!valid||!baseRevisionId}>Create transformed Take</button>
  {:else}
    <p role="status">Saved request: {job?.status?.replaceAll('_',' ')||'outcome not confirmed'} · original revision {pending.request.baseRevisionId.slice(0,8)}</p>
    <button onclick={()=>void check()} disabled={busy}>Check saved transform</button>
    {#if missing}<button onclick={()=>void submit(true)} disabled={busy||disabled}>Retry identical transform request</button>{/if}
    {#if job&&['accepted','running'].includes(job.status)&&!job.retained}<button onclick={()=>void check('cancel')} disabled={busy}>Cancel transform</button>{/if}
    {#if job?.status==='recovery_required'&&job.retained}<button onclick={()=>void check('reconcile')} disabled={busy}>Recover saved transformed Take</button>{/if}
    {#if terminal(job)}<button onclick={prepare} disabled={busy}>Prepare another transform</button>{/if}
    {#if job?.partialEvidence&&!job.retained}<p role="status">Some asset-save evidence is retained, but the complete transform is not verified. Saved audio and any unconfirmed upload or registration need review; this job will not render again automatically.</p>{/if}
    {#if job?.partialEvidence?.registration==='outcome_unknown'&&job.status!=='succeeded'}<p role="status">Take registration may have committed. Recover the saved result to verify it without rendering again.</p>{/if}
    {#if job?.error}<p role="status">{job.error.message}</p>{/if}
  {/if}
  <button onclick={()=>void refresh()} disabled={busy||loading}>Refresh transform history</button>
  {#if error}<p role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
  {#if jobs.length}<details><summary>Saved transform history</summary>{#each jobs as item(item.id)}<div class="history"><strong>{item.status.replaceAll('_',' ')}</strong> · source {item.request.sources[0]?.assetId.slice(0,8)} · revision {item.request.baseRevisionId.slice(0,8)}{#if item.status!=='succeeded'&&(item.retained||item.partialEvidence)}<p>Retained asset evidence; Take registration is not confirmed.</p>{#if item.partialEvidence?.savingAsset}<p>Asset save status: {item.partialEvidence.savingAsset.state||'unconfirmed'} · {item.partialEvidence.savingAsset.assetId||item.partialEvidence.savingAsset.id||item.partialEvidence.savingAsset.sha256}</p>{/if}{/if}{#each item.outputs??item.partialEvidence?.outputs??[] as output}<audio controls src={`/control/v1/assets/${output.assetId}/content`} aria-label="Saved transformed audio"></audio><a href={`/control/v1/assets/${output.assetId}/content`} download>Download transformed audio</a>{/each}</div>{/each}</details>{/if}
</section>
<style>
  .transform{padding:1rem;border:1px solid var(--border-color,#555);border-radius:.6rem;margin-block:1rem}.transform h4{margin:0 0 .4rem}.controls{display:flex;gap:.75rem;flex-wrap:wrap}.controls label{display:grid;gap:.3rem}.limits{font-size:.85em;opacity:.8}.transform button{margin:.35rem .4rem .35rem 0}.history{margin-block:.8rem}.history audio{display:block;max-width:100%;margin-block:.5rem}
</style>
