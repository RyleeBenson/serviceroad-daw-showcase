<script lang="ts">
  import {onMount,onDestroy} from 'svelte';
  import {uploadAudioSource,saveRecordingCapture,listRecordingCaptures,type RecordingCaptureReceipt} from '$lib/control-api';
  import {getAudioTransport,capturePlaybackMessage,type AudioTransportLease} from './audio-transport.js';
  import {createRecordingAudio,countInPlan,recordingTempo,type RecordingTempo} from './recording-audio.js';
  import {assembleRecording,createRecordingController,createRecordingStore,recordingCapability} from './recording-session.js';
  export let songId:string;
  export let baseRevisionId:string|null=null;
  export let disabled=false;
  export let savedTempo:RecordingTempo|null=null;
  export let onSaved:(ownerSongId:string,assetId:string)=>void=()=>{};
  let mounted=false,owner='',epoch=0,busy=false,starting=false,state='',error='',notice='',label='Recording';
  let sessions:any[]=[],controller:ReturnType<typeof createRecordingController>|null=null;
  let saved:RecordingCaptureReceipt[]=[],historyError='',historyCursor:string|null=null,historyBusy=false;
  let capability:{available:boolean;reason?:string;mimeType?:string}={available:false};
  let store:ReturnType<typeof createRecordingStore>;
  let audio:ReturnType<typeof createRecordingAudio>|null=null,lease:AudioTransportLease|null=null;
  let countInBars=0,tempoMode:'song'|'manual'='song',manualBpm:number|undefined=undefined,manualNumerator=4,manualDenominator=4;
  let monitoring=false,monitorLevel=0.5,audioAvailable=false,countBeat=0,countTotal=0,peak=0,rms=0;
  $: countTempo=tempoMode==='song'?savedTempo:recordingTempo({bpm:manualBpm,numerator:manualNumerator,denominator:manualDenominator});
  $: if(audio)audio.setMonitoring(monitoring,monitorLevel);
  function releaseAudio(){audio?.close();audio=null;lease?.release();lease=null;peak=0;rms=0;}
  const preparing=(value:string)=>['requesting_permission','count_in'].includes(value);
  const sameId=(a:string,b:string)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
  $: active=['requesting_permission','count_in','recording','stopping'].includes(state);
  $: if(mounted&&songId!==owner){const previous=controller;controller=null;void previous?.interrupt('The selected Song changed.');releaseAudio();starting=false;owner=songId;epoch++;state='';busy=false;error='';notice='';sessions=[];saved=[];historyCursor=null;historyBusy=false;historyError='';void refresh();void refreshSaved();}
  async function refresh(){const selected=songId,token=epoch;try{const rows=await store.list(selected);if(mounted&&selected===songId&&token===epoch)sessions=rows;}catch(cause){if(mounted&&selected===songId)error=cause instanceof Error?cause.message:'Recording recovery is unavailable.';}}
  async function refreshSaved(more=false){if(historyBusy)return;const selected=songId,token=epoch;historyBusy=true;historyError='';try{const result=await listRecordingCaptures(selected,more?historyCursor:null);if(!mounted||selected!==songId||token!==epoch)return;saved=more?[...saved,...result.recordings.filter(item=>!saved.some(previous=>previous.captureId===item.captureId))]:result.recordings;historyCursor=result.cursor;}catch(cause){if(mounted&&selected===songId&&token===epoch)historyError=cause instanceof Error?cause.message:'Saved recording history could not be checked.';}finally{if(mounted&&selected===songId&&token===epoch)historyBusy=false;}}
  onMount(()=>{store=createRecordingStore();capability=recordingCapability();audioAvailable=typeof AudioContext!=='undefined';getAudioTransport();mounted=true;});
  onDestroy(()=>{mounted=false;epoch++;void controller?.interrupt('Recording view closed.');releaseAudio();});
  async function start(){
    if(starting||active||busy||disabled||!baseRevisionId||!capability.mimeType)return;
    starting=true;
    const selected=songId,revision=baseRevisionId,token=epoch;error='';notice='';
    const current=()=>mounted&&selected===songId&&token===epoch;
    try{
      countInPlan({bars:countInBars,tempo:countTempo});
      const captureId=`recording-${crypto.randomUUID()}`;
      let activeController:ReturnType<typeof createRecordingController>|null=null;
      const ownLease=getAudioTransport().claim(captureId,{kind:'capture',stop:()=>{void activeController?.interrupt('Recording stopped by Song navigation.');}});
      if(!ownLease?.isCurrent())throw new Error(capturePlaybackMessage);
      lease=ownLease;
      const options={bars:countInBars,tempo:countTempo,monitoring,monitorLevel};
      const inputAudio=audioAvailable?createRecordingAudio({onLevel:level=>{if(current()){peak=level.peak;rms=level.rms;}}}):null;
      audio=inputAudio;
      activeController=createRecordingController({store,releaseInput:()=>{inputAudio?.close();ownLease.release();},
        prepareInput:async(stream,preparation)=>{if(options.bars&&current())state='count_in';await inputAudio?.prepare(stream,{...options,...preparation,onBeat:(beat,total)=>{if(current()){countBeat=beat;countTotal=total;}}});},
        onState:(next:any)=>{if(!current())return;state=next.state;if(next.failure)error=next.failure;if(!['requesting_permission','count_in','recording'].includes(next.state)){releaseAudio();void refresh();}}
      });
      controller=activeController;
      await activeController.start({songId:selected,baseRevisionId:revision,mimeType:capability.mimeType,label,isCurrent:()=>current()&&revision===baseRevisionId&&ownLease.isCurrent()});
    }catch(cause){if(current()){releaseAudio();if(!(cause instanceof DOMException&&cause.name==='AbortError'))error=cause instanceof Error?cause.message:'Recording could not start.';}}
    finally{if(mounted&&selected===songId&&token===epoch)starting=false;}
  }
  async function stop(){const selected=songId,token=epoch,current=()=>mounted&&selected===songId&&token===epoch;state='stopping';try{await controller?.stop();}catch(cause){if(current())error=cause instanceof Error?cause.message:'Recording could not stop cleanly.';}if(current()){releaseAudio();await refresh();}}
  async function recover(id:string){if(busy||active)return;const selected=songId,token=epoch,current=()=>mounted&&selected===songId&&token===epoch;busy=true;error='';try{const record=await store.read(id);if(!record||!sameId(record.session.songId,selected))throw new Error('This recording belongs to a different Song.');if(!current())return;await store.recoverSnapshot(id);if(current()){await refresh();if(current())notice='A separate partial recording is retained for review. The original session is unchanged.';}}catch(cause){if(current())error=cause instanceof Error?cause.message:'The retained recording could not be recovered.';}finally{if(current())busy=false;}}
  async function save(id:string){
    if(busy||active||disabled)return;
    const selected=songId,token=epoch;busy=true;error='';notice='';
    const current=()=>mounted&&selected===songId&&token===epoch;
    try{
      const record=await store.read(id);if(!record||!sameId(record.session.songId,selected)||record.session.state==='recording')throw new Error('Choose a stopped recording or create a separate recovery snapshot first.');
      const assembled=await assembleRecording(record);if(!current())return;
      const file=new File([assembled.blob],assembled.fileName,{type:assembled.blob.type});
      const result=await uploadAudioSource(selected,file);
      if(result.asset.asset.sha256!==assembled.sha256)throw new Error('The saved original does not match the captured bytes. Local recording retained.');
      // Navigation cannot retarget an already-started save. Finish its metadata on
      // the captured owner and announce that owner to the parent after persistence.
      const manifest={schemaVersion:1,kind:'recording_capture',session:record.session,sourceAssetId:result.asset.asset.id,encodedSha256:assembled.sha256,completeCapture:assembled.complete,chunkObservations:assembled.observations,decoded:{sampleRateHz:result.asset.decodeSampleRateHz,sampleCount:result.asset.sampleCount,channels:result.asset.asset.channels},timingQualification:'input_latency_and_timeline_placement_unqualified'};
      const metadata=await saveRecordingCapture(selected,manifest);
      const receipt=metadata.recording;
      if(!sameId(receipt.songId,selected)||!sameId(receipt.captureId,id)||!sameId(receipt.baseRevisionId,record.session.baseRevisionId)||!sameId(receipt.sourceAssetId,result.asset.asset.id)||receipt.encodedSha256!==assembled.sha256||receipt.encodedByteCount!==assembled.blob.size||receipt.completeCapture!==assembled.complete||receipt.verification.encodedBytes!=='verified'||receipt.verification.chunkSequence!=='verified'||receipt.verification.decodedIdentity!=='matches_registered_source'||receipt.verification.completion!=='client_encoder_claim_only'||receipt.verification.timing!=='unqualified')throw new Error('The saved recording receipt differs from this capture. Local material retained.');
      await store.settle(id,'saved',{sourceAssetId:result.asset.asset.id,manifestAssetId:metadata.recording.manifestAsset.id,encodedSha256:assembled.sha256});
      onSaved(selected,result.asset.asset.id);
      if(current()){notice=assembled.complete?'Recording saved as an original source. Choose its musical use in your Song.':'The retained partial recording is saved as a source. Review it before using it.';await refresh();if(current())await refreshSaved();}
    }catch(cause){if(current())error=cause instanceof Error?cause.message:'The recording remains here for recovery; saving could not be confirmed.';}
    finally{if(current())busy=false;}
  }
</script>
<section class="capture" aria-label="Record into this Song">
  <h4>Record an idea</h4>
  <p>Capture a voice, hum, or instrument as an original source for this Song.</p>
  {#if capability.available}
    <label>Recording name <input bind:value={label} maxlength="120" disabled={active||busy}/></label>
    {#if audioAvailable}
      <div class="capture-options">
        <label>Count-in <select bind:value={countInBars} disabled={active||starting||busy}><option value={0}>None</option><option value={1}>1 bar</option><option value={2}>2 bars</option></select></label>
        {#if countInBars}
          <label>Count-in timing <select bind:value={tempoMode} disabled={active||starting||busy}><option value="song" disabled={!savedTempo}>Saved Song opening tempo and meter</option><option value="manual">Set manually</option></select></label>
          {#if tempoMode==='manual'}
            <label>Quarter-note BPM <input type="number" min="20" max="400" step="0.01" bind:value={manualBpm} disabled={active||starting||busy}/></label>
            <label>Beats per bar <input type="number" min="1" max="32" step="1" bind:value={manualNumerator} disabled={active||starting||busy}/></label>
            <label>Beat unit <select bind:value={manualDenominator} disabled={active||starting||busy}>{#each [1,2,4,8,16,32] as unit}<option value={unit}>1/{unit} note</option>{/each}</select></label>
          {:else if savedTempo}<p>{savedTempo.bpm} quarter-note BPM · {savedTempo.numerator}/{savedTempo.denominator}. Opening meter only; no section alignment.</p>
          {:else}<p>There is no saved opening tempo and meter. Choose “Set manually” to enable count-in.</p>{/if}
        {/if}
        <label><input type="checkbox" bind:checked={monitoring} disabled={busy}/> Hear microphone through headphones</label>
        <p class="limits">Use headphones before turning monitoring on. Speakers can cause loud feedback. Software monitoring can be delayed; turn it off if your interface already provides direct monitoring.</p>
        {#if monitoring}<label>Monitor level <input type="range" min="0" max="1" step="0.01" bind:value={monitorLevel}/></label>{/if}
      </div>
    {/if}
    {#if active}<button onclick={()=>void stop()} disabled={state==='stopping'}>{preparing(state)?'Cancel recording':state==='stopping'?'Stopping…':'Stop recording'}</button><p role="status">{state==='requesting_permission'?'Waiting for microphone permission…':state==='count_in'?`Count-in ${countBeat} of ${countTotal}. Recording starts after the last beat.`:state==='stopping'?'Retaining the final recording chunk…':'Recording. Keep this tab open until you stop.'}</p>
      {#if audioAvailable&&state!=='requesting_permission'}<label>Input level <meter min="0" max="1" value={Math.min(1,rms)} aria-label="Microphone input level"></meter></label>{#if peak>=0.98}<p role="status">Input is near clipping. Lower the microphone or interface gain.</p>{/if}{/if}
    {:else}<button onclick={()=>void start()} disabled={disabled||busy||starting||!baseRevisionId||(countInBars>0&&!countTempo)}>Record microphone</button>{/if}
  {:else}<p>{capability.reason||'Checking recording support…'}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
  {#if sessions.length}
    <details open><summary>Recordings retained in this browser</summary>
      {#each sessions as session(session.id)}
        <div class="capture-row"><strong>{session.label}</strong><span>{session.state==='saved'?'Saved source':session.state==='stopped'?'Ready to save':session.state==='recording'?'Unfinished session; may be open in another tab':'Partial recording'}</span>
          {#if session.state==='recording'}<button disabled={busy||active} onclick={()=>void recover(session.id)}>Recover retained portion</button>
          {:else if session.state!=='saved'}<button disabled={busy||active||disabled||!session.chunkCount} onclick={()=>void save(session.id)}>{busy?'Saving…':session.state==='stopped'?'Save recording':'Save partial recording'}</button>{/if}
        </div>
      {/each}
    </details>
  {/if}
  <details><summary>Saved recordings in this Song</summary>
    <button disabled={historyBusy} onclick={()=>void refreshSaved()}>Refresh saved recordings</button>
    {#if historyError}<p role="status">{historyError}</p>{/if}
    {#each saved as recording(recording.captureId)}<p><strong>{recording.label||'Recording'}</strong> · {recording.completeCapture?'Capture stopped normally':'Retained partial recording'} · original source saved</p>{/each}
    {#if historyCursor}<button disabled={historyBusy} onclick={()=>void refreshSaved(true)}>Load more recordings</button>{/if}
    {#if !saved.length&&!historyBusy&&!historyError}<p>No recording receipts have been saved yet.</p>{/if}
  </details>
  <p class="limits">Capture retains encoded chunks locally until saved. Interrupted material may be incomplete. Sources are not automatically aligned to the song; input latency has not been measured. Count-in is an audio-clock cue; encoder start is not sample-accurate. Monitoring and input level do not measure latency or prove dropout-free capture. Other audio in this tab stays paused while recording; other tabs and apps are outside this transport.</p>
</section>
<style>
  .capture{padding:1rem;border:1px solid var(--border-color,#555);border-radius:.6rem;margin-block:1rem}.capture h4{margin:0 0 .4rem}.capture-row{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap;margin-block:.65rem}.capture label{display:block;margin-block:.5rem}.capture input{max-width:100%;margin-inline:.4rem}.capture-options{margin-block:.75rem}.capture select{max-width:100%}.capture input[type="number"]{width:6rem}.capture meter{max-width:100%;width:12rem}.limits{font-size:.85em;opacity:.8}
</style>
