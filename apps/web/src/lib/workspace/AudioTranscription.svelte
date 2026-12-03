<script lang="ts">
  import {onDestroy} from 'svelte';
  import SourceTimingReview from './SourceTimingReview.svelte';
  import type {SongPlanRead} from '$lib/control-api';
  import {listAudioTranscriptions,readAudioTranscription,recoverAudioTranscription,cancelAudioTranscription,startAudioTranscription,attachAudioTranscription,correctAudioTranscription,confirmAudioTranscription,type TranscriptionReference,type TranscriptionAttempt} from '$lib/audio-transcription-api';
  export let songId:string;
  export let baseRevisionId:string;
  export let reference:TranscriptionReference;
  export let disabled=false;
  export let working=false;
  export let hasUnsavedChanges=false;
  export let onSaved:(result:{reference:TranscriptionReference;plan?:SongPlanRead})=>Promise<void>=async()=>{};
  let timingWorking=false;
  let opened=false,busy=false,error='',notice='',configured=false,checked=false,accepted=false;
  let attempts:TranscriptionAttempt[]=[],selected:TranscriptionAttempt|null=null,cursor:string|null=null;
  let inventory:TranscriptionAttempt[]=[];
  let reconciledTerminalIds=new Set<string>();
  let draft='',received='',epoch=0,alive=true;
  let pendingRequestId='',receivedRevision='',pendingNotFound=false;
  const pendingKey=(ownerSong:string,ref:string)=>`service-road:audio-transcription:${ownerSong}:${ref}`;
  onDestroy(()=>{alive=false;epoch++;working=false;hasUnsavedChanges=false;});
  $: identity=`${songId}:${reference.id}:${reference.contentHash}`;
  $: if(received!==identity){received=identity;epoch++;busy=false;error='';notice='';attempts=[];inventory=[];selected=null;cursor=null;checked=false;accepted=false;draft=reference.transcription?.currentAbc||'';pendingRequestId='';pendingNotFound=false;reconciledTerminalIds=new Set();}
  $: if(receivedRevision!==baseRevisionId){receivedRevision=baseRevisionId;epoch++;busy=false;accepted=false;}
  $: corrected=draft!==(reference.transcription?.currentAbc||'');
  $: working=busy||timingWorking;
  $: hasUnsavedChanges=corrected;
  // SQL UUIDs can be uppercase; API attempt UUIDs are normalized lowercase.
  // Normalize UUID identity only. Content hashes and revision guards stay exact.
  const sameUuid=(left:string,right:string|undefined)=>typeof right==='string'&&(left===right||(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(left)&&left.toLowerCase()===right.toLowerCase()));
  const matching=(attempt:TranscriptionAttempt)=>sameUuid(attempt.identity.refId,reference.id)||sameUuid(attempt.identity.requestId,reference.provenance?.transcriptionRequestId);
  const terminal=(attempt:TranscriptionAttempt)=>['completed','cancelled','failed'].includes(attempt.status);
  const executionStopped=(attempt:TranscriptionAttempt)=>attempt.execution?.terminalVerified===true||['Succeeded','Failed','Stopped','Cancelled','Canceled'].includes(attempt.execution?.status||'');
  const terminalExecutionPending=(attempt:TranscriptionAttempt)=>attempt.inferenceStarted!==false&&terminal(attempt)&&!!attempt.execution&&!executionStopped(attempt);
  const resolved=(attempt:TranscriptionAttempt)=>(terminal(attempt)&&!terminalExecutionPending(attempt))||(executionStopped(attempt)&&(attempt.terminalReconciled===true||reconciledTerminalIds.has(attempt.identity.requestId)));
  const unresolved=(attempt:TranscriptionAttempt)=>!resolved(attempt)&&(terminalExecutionPending(attempt)||['queued','running','outcome_unknown','response_available'].includes(attempt.status)||attempt.execution?.cancelRequested===true);
  const hasUnresolved=()=>[...inventory,...attempts].some(unresolved);
  const canCancel=(attempt:TranscriptionAttempt)=>attempt.inferenceStarted!==false&&!executionStopped(attempt)&&(!attempt.execution?.cancelRequested||attempt.execution.stopArmed===false)&&(['queued','running','outcome_unknown'].includes(attempt.status)||(['failed','cancelled'].includes(attempt.status)&&!!attempt.execution)||(attempt.status==='response_available'&&!!attempt.failure&&!!attempt.execution));
  const canRecover=(attempt:TranscriptionAttempt)=>attempt.status==='response_available'||(attempt.status!=='completed'&&attempt.hasRawResponse===true);
  const canReconcile=(attempt:TranscriptionAttempt)=>(attempt.inferenceStarted!==false||attempt.status==='cancelled')&&(executionStopped(attempt)||(terminal(attempt)&&(attempt.status!=='completed'||!!attempt.execution)));
  const attemptLabel=(attempt:TranscriptionAttempt)=>({completed:'Open saved result',queued:'Check queued attempt',running:'Check running attempt',response_available:'Open retained response',cancelled:'Open cancelled attempt',failed:'Open failed attempt',outcome_unknown:'Check unresolved attempt',not_found:'Check missing attempt'})[attempt.status];
  function rememberAttempt(attempt:TranscriptionAttempt){
    const previous=inventory.find(item=>item.identity.requestId===attempt.identity.requestId);
    // An unavailable status read must not erase a known cancel intent and make
    // an ambiguous Stop look like a fresh request. Missing stopArmed stays unknown.
    if(previous?.execution?.cancelRequested&&attempt.execution?.cancelRequested===undefined&&!executionStopped(attempt))attempt={...attempt,execution:{...attempt.execution,cancelRequested:true}};
    selected=attempt;attempts=[...new Map([...attempts,attempt].map(item=>[item.identity.requestId,item])).values()].filter(matching);
    inventory=[...new Map([...inventory,attempt].map(item=>[item.identity.requestId,item])).values()];
    if(pendingRequestId===attempt.identity.requestId){
      pendingNotFound=attempt.status==='not_found';
      if(resolved(attempt)){
        const key=pendingKey(songId,reference.id);
        // A result for an older request must never erase a newer unresolved start.
        if(localStorage.getItem(key)===pendingRequestId)localStorage.removeItem(key);
        pendingRequestId='';pendingNotFound=false;
      }
    }
  }
  async function act(label:string,fn:(current:()=>boolean)=>Promise<void>){
    if(busy||disabled||timingWorking)return;const expected=epoch,expectedRevision=baseRevisionId,expectedIdentity=identity;busy=true;error='';notice=label;
    const current=()=>alive&&expected===epoch&&expectedRevision===baseRevisionId&&expectedIdentity===identity;
    try{await fn(current);}catch(cause){if(current()){error=cause instanceof Error?cause.message:'The transcription action failed.';notice='';}}finally{if(current())busy=false;}
  }
  const warningLabel=(item:unknown):string=>typeof item==='string'?item:item&&typeof item==='object'&&'message' in item&&typeof item.message==='string'?item.message:(JSON.stringify(item)??String(item));
  const warningText=(value:unknown):string[]=>{if(Array.isArray(value))return value.map(warningLabel);if(value&&typeof value==='object'){const data=value as {warnings?:unknown[];coverage?:string;confidence?:unknown};return [...(data.warnings||[]).map(warningLabel),...(data.coverage?[`Coverage: ${data.coverage}`]:[]),...(data.confidence===null?['Confidence has not been calibrated.']:[])];}return [];};
  async function load(more=false){await act('Checking saved transcription attempts',async current=>{
    const ownerSong=songId,ownerRef=reference.id;
    const retained=localStorage.getItem(pendingKey(ownerSong,ownerRef));
    if(retained)pendingRequestId=retained;
    const page=await listAudioTranscriptions(ownerSong,more&&cursor?cursor:undefined);if(!current())return;
    configured=page.capabilities.configured&&page.capabilities.dispatchEnabled;checked=true;cursor=page.cursor;
    // Durable list summaries do not prove that an observed execution stopped.
    // Preserve that known execution state until an individual GET refreshes it.
    const pageAttempts=page.attempts.map(item=>{const previous=inventory.find(saved=>saved.identity.requestId===item.identity.requestId);return !item.execution&&previous?.execution?{...item,execution:previous.execution}:item;});
    const all=more?[...inventory,...pageAttempts]:pageAttempts;
    inventory=[...new Map(all.map(item=>[item.identity.requestId,item])).values()];attempts=inventory.filter(matching);
    if(selected){const refreshed=inventory.find(item=>item.identity.requestId===selected!.identity.requestId);if(refreshed)selected=refreshed.status==='completed'&&selected.status==='completed'?{...selected,...refreshed}:refreshed;}
    if(pendingRequestId){try{const saved=await readAudioTranscription(ownerSong,pendingRequestId);if(!current())return;rememberAttempt(saved.attempt);}catch(cause){if(!current())return;if((cause as Error & {code?:string}).code==='not_found'){pendingNotFound=true;notice='No saved start was found. You can retry the same request identity safely.';return;}throw cause;}}
    notice='';
  });}
  async function open(){opened=!opened;if(opened&&!checked)await load();}
  async function read(attempt:TranscriptionAttempt){await act('Opening saved transcription',async current=>{
    const result=await readAudioTranscription(songId,attempt.identity.requestId);if(current()){rememberAttempt(result.attempt);notice='';}
  });}
  async function start(){if(!checked||!configured||cursor||(pendingRequestId&&!pendingNotFound)||hasUnresolved())return;await act('Submitting transcription of the selected recording',async current=>{
    // One ID per deliberate operation. An unreadable response is recovered through saved attempts.
    const ownerSong=songId,ownerRef=reference.id,key=pendingKey(ownerSong,ownerRef),retained=localStorage.getItem(key);
    if(retained&&retained!==pendingRequestId){pendingRequestId=retained;pendingNotFound=false;notice='Another submitted request is saved. Check saved attempts before starting another transcription.';return;}
    const requestId=pendingRequestId||crypto.randomUUID();
    localStorage.setItem(key,requestId);pendingRequestId=requestId;pendingNotFound=false;
    const result=await startAudioTranscription(ownerSong,reference,baseRevisionId,requestId);
    if(!current())return;rememberAttempt(result.attempt);
    notice=result.attempt.inferenceStarted===false?'This request was not dispatched. Review the saved failure before another transcription.':result.attempt.status==='completed'?(result.attempt.result?.rawAbc===null?'The request finished without usable notation. Its evidence is saved for conversion recovery.':'Transcription returned. Save it for musical review.'):result.attempt.status==='queued'?'The transcription job is queued. Check saved attempts to observe its progress.':result.attempt.status==='running'?'The transcription job is running. Check saved attempts to observe its progress.':result.attempt.status==='response_available'?'The job response is saved. Recover it without another inference.':terminal(result.attempt)?'Review the saved attempt and its execution state before another transcription.':'The outcome is unresolved. Check this saved attempt before starting another.';
  });}
  async function recover(){if(!selected||(!canRecover(selected)&&!canReconcile(selected)))return;await act('Reconciling the saved attempt without another inference',async current=>{
    const result=await recoverAudioTranscription(songId,selected!.identity.requestId);if(!current())return;
    if(executionStopped(result.attempt)||(terminal(result.attempt)&&!terminalExecutionPending(result.attempt)))reconciledTerminalIds=new Set([...reconciledTerminalIds,result.attempt.identity.requestId]);
    rememberAttempt(result.attempt);
    notice=result.attempt.inferenceStarted===false&&result.attempt.status==='cancelled'?'The undispatched request was reconciled. No inference was submitted.':terminalExecutionPending(result.attempt)?'The saved attempt is available, but its execution has not been observed stopped. Check saved attempts, then reconcile it to finish releasing its slot. No new inference was submitted.':result.attempt.status==='completed'?'Saved response recovered. No new inference was submitted.':['cancelled','failed'].includes(result.attempt.status)?'The stopped attempt was reconciled. No new inference was submitted.':executionStopped(result.attempt)?'The terminal execution was reconciled. No usable saved result was imported. No new inference was submitted.':'The attempt is still unresolved. No new inference was submitted; check saved attempts again.';
  });}
  async function cancel(){if(!selected||!canCancel(selected))return;await act('Requesting cancellation; this does not prove the job has stopped',async current=>{
    const requestId=selected!.identity.requestId;
    // Retain the request before the POST, even if its response is lost. Closing
    // the panel or browser never calls this explicit server-cancellation action.
    if(!pendingRequestId){const key=pendingKey(songId,reference.id),retained=localStorage.getItem(key);if(!retained)localStorage.setItem(key,requestId);pendingRequestId=retained||requestId;pendingNotFound=false;}
    // A lost cancellation response makes Stop ambiguous. Only a fresh server
    // observation with stopArmed:false can authorize another explicit attempt.
    rememberAttempt({...selected!,execution:{...selected!.execution,cancelRequested:true,stopArmed:undefined}});
    const result=await cancelAudioTranscription(songId,requestId);if(!current())return;rememberAttempt(result.attempt);
    notice=resolved(result.attempt)?'The saved attempt is now stopped or finished. Review its status and any retained response.':'Cancellation is not confirmed. Check saved attempts until a stopped or finished state is observed.';
  });}
  async function attach(){if(!selected||selected.status!=='completed'||!selected.result?.rawAbc||!sameUuid(selected.identity.songId,songId)||!sameUuid(selected.identity.refId,reference.id)||selected.identity.referenceSha256!==reference.contentHash||reference.transcription)return;await act('Saving transcription for review',async current=>{
    const result=await attachAudioTranscription(songId,reference,baseRevisionId,selected!.identity.requestId);if(!current())return;await onSaved(result);
  });}
  async function saveCorrection(){await act('Saving corrected notation',async current=>{
    const result=await correctAudioTranscription(songId,reference,baseRevisionId,draft);if(!current())return;await onSaved(result);
  });}
  async function confirm(){if(!accepted||corrected)return;await act('Saving musical review',async current=>{
    const result=await confirmAudioTranscription(songId,reference,baseRevisionId);if(!current())return;await onSaved(result);
  });}
  function discardCorrection(){if(busy||disabled||timingWorking)return;draft=reference.transcription?.currentAbc||'';accepted=false;error='';notice='Unsaved correction discarded. The saved notation is unchanged.';}
</script>
<div class="transcription">
  <SourceTimingReview {songId} {baseRevisionId} {reference} disabled={disabled||busy||corrected} bind:working={timingWorking} {onSaved}/>
  <button disabled={disabled||busy||timingWorking} onclick={()=>void open()} aria-expanded={opened}>Audio transcription and ABC</button>
  {#if opened}
    <p>Turn this selected recording into editable musical notation. The original audio stays saved; the transcription is an interpretation to review.</p>
    <div class="actions"><button disabled={disabled||busy||timingWorking} onclick={()=>void load()}>Check saved attempts</button>
      {#if checked&&configured&&!reference.transcription}<button disabled={disabled||busy||timingWorking||!!pendingRequestId||!!cursor||hasUnresolved()} onclick={()=>void start()}>Transcribe selected recording</button>{/if}
      {#if cursor}<button disabled={disabled||busy||timingWorking} onclick={()=>void load(true)}>More saved attempts</button>{/if}
    </div>
    {#if pendingNotFound&&configured&&!cursor}<button disabled={disabled||busy||timingWorking||hasUnresolved()} onclick={()=>void start()}>Retry the same saved request</button>{/if}
    {#if pendingRequestId}<p>A submitted request is awaiting reconciliation. Check saved attempts before starting another transcription.</p>{/if}
    {#if cursor}<p>Load the remaining saved attempts before starting another transcription.</p>{/if}
    {#if checked&&!configured}<p>Transcription execution is not available on this server yet. Saved results and corrections can still be reviewed.</p>{/if}
    {#each attempts as attempt(attempt.identity.requestId)}
      <button disabled={disabled||busy||timingWorking} onclick={()=>void read(attempt)}>{attemptLabel(attempt)}</button>
    {/each}
    {#each inventory.filter(attempt=>!matching(attempt)&&unresolved(attempt)) as attempt(attempt.identity.requestId)}
      <p>Another recording in this Song has an unresolved transcription.</p>
      <button disabled={disabled||busy||timingWorking} onclick={()=>void read(attempt)}>Check another recording's attempt</button>
    {/each}
    {#if selected}
      <p>Saved attempt: {selected.status.replaceAll('_',' ')}{selected.execution?.status?` (${selected.execution.status})`:''}.</p>
      {#if selected.inferenceStarted===false}<p role="status">This request was not dispatched. Review the saved failure before starting another transcription.</p>{/if}
      {#if canRecover(selected)}<button disabled={disabled||busy||timingWorking} onclick={()=>void recover()}>Recover saved response</button>{/if}
      {#if canReconcile(selected)}<button disabled={disabled||busy||timingWorking} onclick={()=>void recover()}>{terminalExecutionPending(selected)?'Reconcile saved attempt':'Reconcile terminal attempt'}</button>{/if}
      {#if canReconcile(selected)&&!selected.terminalReconciled&&!reconciledTerminalIds.has(selected.identity.requestId)}<p role="status">{selected.inferenceStarted===false?'The request was cancelled before dispatch; reconcile it to finish releasing its slot.':terminalExecutionPending(selected)?'The saved attempt is available, but its execution has not been observed stopped. Check saved attempts, then reconcile it to finish releasing its slot.':'Execution is terminal; reconcile this attempt to finish releasing its slot.'} This does not submit another inference.</p>{/if}
      {#if canCancel(selected)}<button disabled={disabled||busy||timingWorking} onclick={()=>void cancel()}>{selected.execution?.cancelRequested?'Finish cancellation':'Request cancellation'}</button>{/if}
      {#if selected.execution?.cancelRequested&&!executionStopped(selected)}<p role="status">Cancellation is not confirmed. A request does not prove the job has stopped. Check saved attempts until a stopped or finished state is observed.</p>{/if}
      {#if selected.status==='queued'||selected.status==='running'}<p role="status">The transcription job is {selected.status}. Check saved attempts to refresh its status. Closing this panel or browser does not cancel the job.</p>{/if}
      {#if selected.status==='response_available'}<p role="status">The original job response is retained. Recover saved response imports that evidence without submitting another inference.</p>{/if}
      {#if selected.status==='cancelled'&&selected.inferenceStarted!==false}<p role="status">This attempt is marked cancelled. Check its execution state to confirm it has stopped; any retained response can still be recovered.</p>{/if}
      {#if selected.status==='failed'&&selected.inferenceStarted!==false}<p role="status">The saved attempt failed. Review the failure and any retained response. This does not by itself prove its execution has stopped.</p>{/if}
      {#if selected.failure?.message}<p role="alert">{selected.failure.message}</p>{/if}
    {/if}
    {#if selected?.status==='outcome_unknown'}<p role="status">{executionStopped(selected)?resolved(selected)?'The terminal execution is reconciled. No usable saved result has been confirmed. A new transcription requires a deliberate request.':'The execution has stopped, but no usable saved result has been confirmed. Reconcile this attempt without another inference.':'This request may still be running or may have finished without a readable response. Checking it does not submit another generation.'}</p>{/if}
    {#if selected?.result&&!reference.transcription}
      {#each warningText(selected.result.uncertainty) as warning}<p class="warning">{warning.replaceAll('_',' ')}</p>{/each}
      {#if selected.result.rawAbc===null}
        <p role="status">This request finished without usable ABC notation. Its original evidence is saved. Conversion recovery should use that evidence rather than repeat inference.</p>
      {:else}
      {#if selected.result.outcome?.import==='unsupported'}<p>The model finished and its notation is saved, but the current importer cannot interpret it yet. Save the original result for review or correction without repeating inference.</p>{:else if selected.result.outcome?.notation==='derived'}<p>This notation was derived from saved model predictions after checking their pitches and timing. Review the reported boundary and timing differences against the original recording.</p>{/if}
      <details><summary>Returned ABC notation</summary><pre>{selected.result.rawAbc}</pre></details>
      <p>Saving this result adds it to the reference review. It does not replace accepted music or preserve the source waveform through generation.</p>
      <button disabled={disabled||busy||timingWorking||selected.status!=='completed'||!sameUuid(selected.identity.songId,songId)||!sameUuid(selected.identity.refId,reference.id)||selected.identity.referenceSha256!==reference.contentHash} onclick={()=>void attach()}>Save transcription for review</button>
      {/if}
    {/if}
    {#if reference.transcription}
      <p>{reference.transcription.status==='confirmed'?'Reviewed transcription is available to the Song’s musical planning.':'Check the interpretation against the original recording before using it as musical source material.'}</p>
      {#each [...warningText(reference.transcription.uncertainty),...warningText(reference.transcription.parserWarnings)] as warning}<p class="warning">{warning.replaceAll('_',' ')}</p>{/each}
      {#if reference.importFailure}<p role="alert">{reference.importFailure.message} The returned notation is retained below for correction.</p>{/if}
      {#if reference.transcription.evidence?.notation?.status==='derived'}<p>This saved notation is a derived symbolic interpretation. The original model result and projection evidence remain retained separately.</p>{/if}
      <details><summary>Review or correct ABC notation</summary>
        <label>Editable transcription<textarea aria-label="Audio transcription ABC" bind:value={draft} disabled={disabled||busy||timingWorking} oninput={()=>accepted=false}></textarea></label>
        <button disabled={disabled||busy||timingWorking||!corrected} onclick={()=>void saveCorrection()}>Save corrected notation</button>
        {#if corrected}<button disabled={disabled||busy||timingWorking} onclick={discardCorrection}>Discard unsaved correction</button>{/if}
        <details><summary>Originally returned notation</summary><pre>{reference.transcription.rawAbc}</pre></details>
      </details>
      {#if reference.transcription.status!=='confirmed'}
        <label><input type="checkbox" bind:checked={accepted} disabled={disabled||busy||timingWorking||corrected||!!reference.importFailure}/>I reviewed this musical interpretation against the selected recording.</label>
        <button disabled={disabled||busy||timingWorking||!accepted||corrected||!!reference.importFailure} onclick={()=>void confirm()}>Use reviewed transcription in this Song</button>
      {/if}
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  {/if}
</div>
<style>
  .transcription{margin-top:12px;padding:12px;border:1px solid var(--border,#555);border-radius:8px}.actions{display:flex;flex-wrap:wrap;gap:8px}button{margin:4px 4px 4px 0}textarea{display:block;width:100%;min-height:160px;font-family:monospace}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto}details,label{display:block;margin-top:10px}p{font-size:13px;line-height:1.5}
</style>
