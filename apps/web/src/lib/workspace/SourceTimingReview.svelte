<script lang="ts">
  import {onDestroy} from 'svelte';
  import type {SongPlanRead} from '$lib/control-api';
  import {previewSourceTiming,saveSourceTimingChoice,type SourceTimingPreview,type SourceTimingChoiceInput,type TranscriptionReference} from '$lib/audio-transcription-api';
  export let songId:string;
  export let baseRevisionId:string;
  export let reference:TranscriptionReference;
  export let disabled=false;
  export let working=false;
  export let onSaved:(result:{reference:TranscriptionReference;plan?:SongPlanRead})=>Promise<void>=async()=>{};
  let preview:SourceTimingPreview|null=null,opened=false,busy=false,error='',notice='',clipId='',requestedTempo:number|undefined;
  let mode:'source'|'half'|'double'='source',epoch=0,alive=true,received='';
  let pending:SourceTimingChoiceInput|null=null;
  const key=(ref:string)=>`service-road:source-timing-choice:${songId}:${ref}`;
  $: identity=`${songId}:${baseRevisionId}:${reference.id}:${reference.contentHash}`;
  $: if(received!==identity){received=identity;epoch++;preview=null;busy=false;error='';notice='';pending=null;clipId='';requestedTempo=reference.sourceTimingInterpretation?.choice.requestedTempoBpm;mode=reference.sourceTimingInterpretation?.choice.mode??'source';}
  $: working=busy;
  $: selected=preview?.status==='mapped'?preview.map.alternatives.find(item=>item.mode===mode):null;
  $: residualMs=preview?.status==='mapped'&&selected?Math.max(selected.maxOnsetDifferenceFrames,selected.maxReleaseDifferenceFrames)/preview.map.anchor.renderSampleRateHz*1000:0;
  onDestroy(()=>{alive=false;epoch++;working=false;});
  async function act(label:string,fn:(current:()=>boolean)=>Promise<void>){
    if(disabled||busy)return;const expected=epoch;busy=true;error='';notice=label;
    const current=()=>alive&&expected===epoch;
    try{await fn(current);}catch(cause){if(current()){error=cause instanceof Error?cause.message:'The timing choice could not be read back.';notice='';}}finally{if(current())busy=false;}
  }
  async function inspect(){await act('Reading saved source timing',async current=>{
    opened=true;
    const retained=localStorage.getItem(key(reference.id));
    if(retained){pending=JSON.parse(retained);notice='A timing choice may already be saved. Check that same choice before saving another.';return;}
    const result=await previewSourceTiming(songId,reference,baseRevisionId,clipId||null,requestedTempo??null);
    if(!current())return;preview=result;if(result.status==='mapped'){requestedTempo=result.map.requestedTempoBpm;clipId=result.map.anchor.clipId;}notice='';
  });}
  async function choose(timingBasis:'follow_source'|'fit_requested_tempo'){
    if(preview?.status!=='mapped'||!reference.provenance?.transcriptionRequestId||pending||requestedTempo!==preview.map.requestedTempoBpm)return;
    const input:SourceTimingChoiceInput={baseRevisionId,referenceId:reference.id,contentHash:reference.contentHash,clipId:preview.map.anchor.clipId,
      targetTempoBpm:preview.map.requestedTempoBpm,mapSha256:preview.mapSha256,mode,timingBasis,choiceId:crypto.randomUUID(),explicitChoice:true};
    await save(input);
  }
  async function save(input:SourceTimingChoiceInput){await act('Saving this timing choice without starting a performance',async current=>{
    const requestId=reference.provenance?.transcriptionRequestId;if(!requestId)throw new Error('The retained transcription identity is missing.');
    localStorage.setItem(key(input.referenceId),JSON.stringify(input));pending=input;
    const result=await saveSourceTimingChoice(songId,requestId,input);if(!current())return;
    localStorage.removeItem(key(input.referenceId));pending=null;notice='Timing intent saved. The recording and original notation are unchanged. No performance was started.';
    await onSaved(result);
  });}
</script>
{#if reference.transcription}
  <div class="source-timing" data-source-timing-review>
    <button disabled={disabled||busy} onclick={()=>void inspect()}>Compare source timing</button>
    {#if reference.sourceTimingInterpretation && reference.sourceTimingInterpretation.map.sourceAbcSha256===reference.transcription.currentAbcSha256}<p>Saved timing choice: {reference.sourceTimingInterpretation.choice.timingBasis==='follow_source'?'follow the recording':'fit new music to '+reference.sourceTimingInterpretation.choice.requestedTempoBpm+' BPM'}, with {reference.sourceTimingInterpretation.choice.mode==='source'?'the original':reference.sourceTimingInterpretation.choice.mode+'-time'} beat count. No performance is started by saving this choice.</p>{:else if reference.sourceTimingInterpretation}<p>The earlier timing choice is retained for the original notation. It is inactive for the corrected interpretation.</p>{/if}
    {#if opened}
      <p>The recording may have its own pulse. Compare that interpretation with the tempo you want for new music. This reads saved evidence and does not repeat transcription.</p>
      {#if pending}
        <p>A timing choice is awaiting readback. Checking it reuses the same saved choice and does not start audio work.</p>
        <button disabled={disabled||busy} onclick={()=>pending&&void save(pending)}>Check saved timing choice</button>
      {:else}
        <label>Intended tempo <input type="number" min="30" max="300" step="0.1" bind:value={requestedTempo} disabled={disabled||busy}/></label>
        <button disabled={disabled||busy} onclick={()=>void inspect()}>Compare at this tempo</button>
      {/if}
      {#if preview?.status==='anchor_choice_required'}
        <p>{preview.message}</p>
        {#each preview.choices as anchor(anchor.clipId)}
          <button disabled={disabled||busy||!!pending} onclick={()=>{clipId=anchor.clipId;void inspect();}}>Use placement at {(anchor.timelineStartFrame/anchor.renderSampleRateHz).toFixed(2)} seconds</button>
        {/each}
      {:else if preview?.status==='mapped'}
        <p>Saved notation: {preview.map.notationTempoBpm} BPM. Intended new music: {preview.map.requestedTempoBpm} BPM. Neither value proves the recording has a constant measured tempo.</p>
        <label>How to count the pulse
          <select bind:value={mode} disabled={disabled||busy||!!pending}>
            <option value="source">As interpreted ({preview.map.alternatives.find(item=>item.mode==='source')?.nominalNotationBpm} BPM)</option>
            <option value="half">Half-time count ({preview.map.alternatives.find(item=>item.mode==='half')?.nominalNotationBpm} BPM)</option>
            <option value="double">Double-time count ({preview.map.alternatives.find(item=>item.mode==='double')?.nominalNotationBpm} BPM)</option>
          </select>
        </label>
        {#if selected}<p>Against the chosen tempo, this count differs from the retained note timing by up to {residualMs.toFixed(1)} ms. Changing the count does not move the audio.</p>{/if}
        {#if preview.map.padding.length}<p>The score also adds notation-only space at its edges. The timing map identifies that space separately; it is not silence to remove from your recording.</p>{/if}
        {#if preview.map.targetTempoChangesSavedClock}<p>The intended tempo differs from the Song’s saved tempo at this placement. Saving this choice does not change that Song clock.</p>{/if}
        <p>Follow this recording keeps its timing relationships. Fit new music uses the chosen tempo while leaving the recording as it is, so their timing may differ.</p>
        <button disabled={disabled||busy||!!pending||requestedTempo!==preview.map.requestedTempoBpm} onclick={()=>void choose('follow_source')}>Follow this recording’s timing</button>
        <button disabled={disabled||busy||!!pending||requestedTempo!==preview.map.requestedTempoBpm} onclick={()=>void choose('fit_requested_tempo')}>Fit new music to {preview.map.requestedTempoBpm} BPM</button>
        {#if selected?.nativeConditioningReady}<p>The unchanged notation fits these retained frame coordinates. A generated performance still needs listening.</p>{:else}<p>The current native generator cannot directly execute this timing map. Your choice can guide an authored part through a compatible performer; it is not a promise of aligned generated audio.</p>{/if}
      {/if}
      {#if preview?.deterministicPerformer&&!preview.deterministicPerformer.enabled}<p>Sampled part performance is not enabled on this server. The timing choice and original recording can still be saved.</p>{/if}
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if error}<p role="alert">{error}</p>{/if}
    {/if}
  </div>
{/if}
<style>.source-timing{margin:10px 0;padding:10px;border:1px solid var(--border,#555);border-radius:7px}button{margin:4px 6px 4px 0}label{display:block;margin:8px 0}input{max-width:100px}p{font-size:13px;line-height:1.5}</style>
