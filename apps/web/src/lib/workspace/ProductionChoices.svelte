<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import ArrangementRenderJobStatus from './ArrangementRenderJobStatus.svelte';
  import {onDestroy,onMount} from 'svelte';
  import ProductionStages from './ProductionStages.svelte';
  import {isPollingVisible,watchPollingVisibility} from './poll-visibility';
  import type {SongPlanRead,ArrangementRenderReceipt} from '$lib/control-api';
  import {listArrangementRenders} from '$lib/control-api';
  import {downloadVerifiedWav} from './verified-audio-download.js';
  import {sha256HexV3} from '$lib/composition-v3';
  import type {MusicReference,ProductionDecisionReceipt} from '$lib/phase-a-api';
  import {prepareProductionDecision,readProductionDecision,listProductionDecisionHistory,cancelProductionDecision,recoverProductionDecision,applyProductionArrangement,preflightProductionArrangement,renderProductionArrangement,preflightProductionComposition,applyProductionComposition,type ProductionArrangementPreflight} from '$lib/phase-a-api';
  import {isProductionSettled,productionLifecycleLabel,hasProductionResponse,canAdoptProductionPlan,mergeProductionHistory} from './producer-lifecycle.js';
  export let songId:string;
  export let needsAttention=false;
  export let plan:SongPlanRead;
  export let references:MusicReference[]=[];
  export let disabled=false;
  export let inferenceEnabled=true;
  export let working=false;
  export let onSaved:(plan:SongPlanRead)=>void=()=>{};
  type RecoveryFailure={code?:string;message:string};
  type Pending={key:string|null;attemptId:string;baseRevisionId:string;recoveryFailure?:RecoveryFailure};
  let pending:Pending|null=null,receipt:ProductionDecisionReceipt|null=null,error='',notice='',mounted=false,receivedSong='',epoch=0,canRetry=false;
  let recoveryFailure:RecoveryFailure|null=null;
  let auditionObservation:AbortController|null=null,auditionRenderRevision='';
  let pollTimer:ReturnType<typeof setTimeout>|null=null,checking=false,prepareInFlight=false,receiptVersion=0,checkSequence=0,statusCheckError='';
  let history:ProductionDecisionReceipt[]=[],historyCursor:string|null=null,historyLoading=false,historyReady=false,historyError='',historySequence=0,activeAttemptId:string|null=null,historicalReceipt:ProductionDecisionReceipt|null=null;
  let historyChannel:BroadcastChannel|null=null;
  function isSettledReceipt(result:ProductionDecisionReceipt|null){return isProductionSettled(result);}
  function clearPoll(){if(pollTimer!==null)clearTimeout(pollTimer);pollTimer=null;}
  function shouldPoll(){return !!pending&&!isSettledReceipt(receipt)&&(receipt?.status!=='not_found'||prepareInFlight);}
  function schedulePoll(){
    clearPoll();
    if(mounted&&isPollingVisible()&&shouldPoll())pollTimer=setTimeout(()=>void checkSavedRequest(false),3000);
  }
  async function checkSavedRequest(manual:boolean){
    if(!mounted||!pending||checking||(!manual&&!isPollingVisible())||disabled||(working&&!prepareInFlight)){schedulePoll();return;}
    clearPoll();
    const owner=songId.toLowerCase(),token=epoch,request=pending,version=receiptVersion,sequence=++checkSequence,revision=plan.currentRevision.id;
    checking=true;
    const current=()=>mounted&&owner===songId.toLowerCase()&&token===epoch&&pending?.attemptId===request.attemptId;
    try{
      const result=await readProductionDecision(owner,request.attemptId);
      if(!current()||sequence!==checkSequence||version!==receiptVersion)return;
      statusCheckError='';error='';
      // A terminal GET supersedes a still-open gateway connection. Its late
      // acknowledgement must not apply the same plan twice or regress status.
      if(prepareInFlight&&isSettledReceipt(result)){epoch++;prepareInFlight=false;working=false;}
      showReceipt(result,owner,revision);
    }catch(cause){if(current()&&sequence===checkSequence)statusCheckError=manual?(cause instanceof Error?cause.message:'Saved progress could not be checked.'):'Progress could not be checked just now. Checking again without starting another request.';}
    finally{if(mounted&&sequence===checkSequence){checking=false;schedulePoll();}}
  }
  $: recoveryBlocked=recoveryFailure?.code==='production_owner_direction_required';
  $: admissionPending=receipt?.status==='admission_pending'||receipt?.workflow?.status==='admission_pending';
  $: terminalFailure=!!receipt&&!admissionPending&&(['validation_failed','rejected','incomplete','not_dispatched'].includes(receipt.status)||receipt.workflow?.status==='failed');
  $: settledUnknown=receipt?.status==='outcome_unknown'&&(!!receipt.failure||receipt.workflow?.status==='reconciliation_required');
  $: failureDetail=receipt?.validationFailure??receipt?.failure;
  $: decision=plan.currentRevision.document.production;
  let auditionRevision='',auditionPreflight:ProductionArrangementPreflight|null=null,audition:ArrangementRenderReceipt|null=null;
  $: if(auditionRevision!==plan.currentRevision.id){auditionRevision=plan.currentRevision.id;auditionPreflight=null;audition=null;}
  $: literalProduction=decision?.operations.length&&decision.operations.every(operation=>['arrange_existing_assets','place_original_audio'].includes(operation.kind));
  $: pendingSourceEdits=decision?.operations.some(operation=>operation.parameters?.operations?.length);
  $: pendingCompositionEdits=decision?.operations.some(operation=>operation.kind==='edit_composition'&&[2,3,4].some(version=>version===operation.parameters?.schemaVersion));
  $: needsAttention=!!pending||!!((pendingSourceEdits||pendingCompositionEdits)&&!decision?.application);
  $: compositionProduction=!!decision?.operations.length&&decision.operations.every(operation=>operation.kind==='edit_composition'&&[2,3,4].some(version=>version===operation.parameters?.schemaVersion));
  $: if(auditionObservation&&auditionRenderRevision!==plan.currentRevision.id)auditionObservation.abort();
  $: if(mounted&&songId.toLowerCase()!==receivedSong){auditionObservation?.abort();receivedSong=songId.toLowerCase();epoch++;clearPoll();checkSequence++;historySequence++;checking=false;historyLoading=false;historyReady=false;history=[];historyCursor=null;historyError='';activeAttemptId=null;historicalReceipt=null;prepareInFlight=false;statusCheckError='';working=false;receipt=null;error='';notice='';canRetry=false;try{pending=JSON.parse(localStorage.getItem(`production-request:${songId.toLowerCase()}`)||'null');if(pending&&(!pending.attemptId||!pending.baseRevisionId))pending=null;}catch{pending=null;}recoveryFailure=pending?.recoveryFailure||null;if(pending)void run('check');void refreshHistory();}
  onMount(()=>{
    mounted=true;
    const refresh=()=>{if(isPollingVisible()&&!working)void refreshHistory();};
    const storage=(event:StorageEvent)=>{if(event.key===null||event.key===`production-request:${songId.toLowerCase()}`)refresh();};
    const stopVisibility=watchPollingVisibility(()=>{if(shouldPoll())void checkSavedRequest(false);else refresh();},clearPoll);
    window.addEventListener('storage',storage);window.addEventListener('focus',refresh);
    if(typeof BroadcastChannel!=='undefined'){historyChannel=new BroadcastChannel('service-road-producer');historyChannel.onmessage=event=>{if(event.data?.songId===songId.toLowerCase())refresh();};}
    return()=>{stopVisibility();window.removeEventListener('storage',storage);window.removeEventListener('focus',refresh);historyChannel?.close();historyChannel=null;};
  });
  onDestroy(()=>{mounted=false;epoch++;clearPoll();auditionObservation?.abort();});
  function savePending(owner:string,value:Pending|null){try{if(value)localStorage.setItem(`production-request:${owner.toLowerCase()}`,JSON.stringify(value));else localStorage.removeItem(`production-request:${owner.toLowerCase()}`);}catch{/* Server history remains authoritative when browser storage is unavailable. */}historyChannel?.postMessage({songId:owner.toLowerCase()});}
  async function refreshHistory(more=false){
    if(!mounted||historyLoading)return false;
    const owner=songId.toLowerCase(),sequence=++historySequence,start=more?historyCursor:null;
    if(more&&!start)return true;
    historyLoading=true;historyError='';
    const current=()=>mounted&&owner===songId.toLowerCase()&&sequence===historySequence;
    try{
      let cursor=start,scans=0,items:ProductionDecisionReceipt[]=[],page;
      do{page=await listProductionDecisionHistory(owner,cursor);if(!current())return false;items=mergeProductionHistory(items,page.attempts);if(page.cursor&&page.cursor===cursor)throw new Error('Saved producer history did not advance. Refresh saved work before asking again.');cursor=page.cursor;scans++;}while(cursor&&!items.length&&scans<4);
      history=mergeProductionHistory(more?history:[],items);historyCursor=cursor;activeAttemptId=page.activeAttemptId;historyReady=true;
      if(activeAttemptId&&!pending&&!prepareInFlight)await openSavedRequest(activeAttemptId,false);
      return current();
    }catch(cause){if(current()){historyError=cause instanceof Error?cause.message:'Saved producer history could not be checked.';historyReady=false;}return false;}
    finally{if(current())historyLoading=false;}
  }
  async function openSavedRequest(attemptId:string,preview=true){
    const owner=songId.toLowerCase(),token=epoch;
    try{const result=await readProductionDecision(owner,attemptId);if(!mounted||owner!==songId.toLowerCase()||token!==epoch)return;
      if(result.status==='not_found')throw new Error('This saved producer request is unavailable. Refresh history; no new request was sent.');
      if(preview){historicalReceipt=result;return;}
      pending={key:null,attemptId,baseRevisionId:result.baseRevisionId||''};savePending(owner,pending);showReceipt(result,owner,plan.currentRevision.id,false);schedulePoll();
    }catch(cause){if(mounted&&owner===songId.toLowerCase()&&token===epoch)historyError=cause instanceof Error?cause.message:'The saved request could not be opened.';}
  }
  async function identity(owner:string,key:string){const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`production-decision:${owner.toLowerCase()}:${key}`)));bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const hex=[...bytes.slice(0,16)].map(x=>x.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}
  async function sourceAudition(action:'preflight'|'render'|'saved'|'download'){
    if(working||disabled||pending||!decision||!literalProduction||pendingSourceEdits)return;
    const owner=songId.toLowerCase(),token=epoch,revision=plan.currentRevision.id,expected=auditionPreflight;working=true;error='';notice='';
    const current=()=>mounted&&owner===songId.toLowerCase()&&token===epoch&&revision===plan.currentRevision.id;
    try{
      if(action==='preflight'){const result=await preflightProductionArrangement(owner,revision);if(current())auditionPreflight=result.preflight;}
      else if(action==='render'){
        if(!expected||expected.status!=='executable')throw new Error('Review the exact source audition preparation first.');
        auditionObservation?.abort();auditionObservation=new AbortController();auditionRenderRevision=revision;
        const result=await renderProductionArrangement(owner,revision,expected.contentHash,auditionObservation.signal);if(current()){audition=result.render;notice='The source arrangement is saved. Compare it with the originals; technical rendering does not approve musical quality.';}
      }else if(action==='saved'){
        const result=await listArrangementRenders(owner);if(current()){const saved=result.renders.find(render=>render.planRevisionId.toLowerCase()===revision.toLowerCase());audition=saved as ArrangementRenderReceipt|undefined||null;notice=audition?.productionDisposition?'An unaccepted output candidate is retained for this original revision. It is available for comparison; it is not a successful producer render.':audition?'Saved source audition recovered without rendering again.':'No saved audition exists for this exact revision.';}
      }else if(audition){await downloadVerifiedWav(audition.asset,`${audition.productionDisposition?'unaccepted-source-candidate':'source-arrangement'}-${revision}.wav`,{isCurrent:current});if(current())notice='Source arrangement WAV verified against its saved SHA-256 and byte count.';}
    }catch(cause){if(current())error=cause instanceof Error?cause.message:'The source audition could not be checked.';}
    finally{if(mounted&&owner===songId.toLowerCase()&&token===epoch)working=false;}
  }
  async function keepSourceEdits(){
    if(working||disabled||pending||!decision||!literalProduction||!pendingSourceEdits)return;
    const owner=songId.toLowerCase(),token=epoch,revision=plan.currentRevision.id,snapshot=decision;working=true;error='';notice='';
    try{const productionDecisionHash=await sha256HexV3(snapshot);if(!mounted||owner!==songId.toLowerCase()||token!==epoch||revision!==plan.currentRevision.id)return;
      const result=await applyProductionArrangement(owner,revision,productionDecisionHash);
      if(!mounted||owner!==songId.toLowerCase()||token!==epoch)return;
      if(canAdoptProductionPlan(plan,result.plan,revision)){onSaved(result.plan);notice=result.reused?'The saved source edits were recovered without applying twice.':'Source edits kept in this Song. The originals remain saved, and normal Undo restores the prior arrangement.';}
      else notice='The source edit result is retained. Your current Song version has not been replaced; refresh saved work to review it.';
    }catch(cause){if(mounted&&owner===songId.toLowerCase()&&token===epoch)error=cause instanceof Error?cause.message:'Source edits could not be kept.';}
    finally{if(mounted&&owner===songId.toLowerCase()&&token===epoch)working=false;}
  }
  async function keepCompositionEdits(){
    if(working||disabled||pending||!decision||!compositionProduction)return;
    const owner=songId.toLowerCase(),token=epoch,revision=plan.currentRevision.id,snapshot=decision;
    const current=()=>mounted&&owner===songId.toLowerCase()&&token===epoch;
    working=true;error='';notice='';
    try{
      const expectedHash=await sha256HexV3(snapshot);if(!current()||revision!==plan.currentRevision.id)return;
      const prepared=await preflightProductionComposition(owner);if(!current()||revision!==plan.currentRevision.id)return;
      if(prepared.planRevisionId.toLowerCase()!==revision.toLowerCase()||prepared.productionDecisionHash!==expectedHash||prepared.compilation.status!=='executable')throw new Error('This composition suggestion is no longer ready to apply. Refresh saved work and review its current limits.');
      const result=await applyProductionComposition(owner,revision,expectedHash);if(!current())return;
      if(result.audioProduced!==false)throw new Error('The composition response did not identify its audio outcome. Refresh the saved Song before continuing.');
      if(canAdoptProductionPlan(plan,result.plan,revision)){onSaved(result.plan);notice=result.reused?'The saved composition edit was recovered without applying twice. No audio was rendered.':'Composition edits saved. Review the changed score, then make a qualified performance. No audio was rendered.';}
      else notice='The composition edit result is retained. Your newer Song version has not been replaced; refresh saved work to review it.';
    }catch(cause){if(current())error=cause instanceof Error?cause.message:'Composition edits could not be applied.';}
    finally{if(current())working=false;}
  }
  function showReceipt(result:ProductionDecisionReceipt,owner:string,expectedRevision=plan.currentRevision.id,adoptPlan=true){
    receipt=result;receiptVersion++;canRetry=false;
    if(isSettledReceipt(result))clearPoll();
    if(result.plan||['completed','cancelled','not_admitted'].includes(result.status)){
      recoveryFailure=null;
      if(pending?.recoveryFailure){delete pending.recoveryFailure;pending={...pending};savePending(owner,pending);}
    }
    if(result.status==='not_admitted'){pending=null;activeAttemptId=null;savePending(owner,null);notice=`No production request was admitted. ${result.message||'Refresh saved work before preparing again.'}`;}
    else if(result.status==='admission_pending'||result.workflow?.status==='admission_pending'){notice='Your request is being saved. Check its progress here; no second request will be sent.';}
    else if(result.status==='not_found'){canRetry=!prepareInFlight&&!!pending?.key;notice=prepareInFlight?'Waiting for the Song service to save this request. No second request will be sent.':'No saved attempt was found. An explicit retry will reuse the exact original request and key.';}
    else if(result.plan){if(adoptPlan&&canAdoptProductionPlan(plan,result.plan,expectedRevision)){onSaved(result.plan);notice='Production choices saved for review. No audio was rendered.';}else notice='The saved suggestion is retained. Your current Song version has not been replaced.';pending=null;activeAttemptId=null;savePending(owner,null);}
    else if(result.cancellationUnavailable){notice=result.message||'The completed choices are already being saved. Recover them, then use the Song’s normal Undo if needed.';}
    else if(result.status==='cancelled'){pending=null;activeAttemptId=null;savePending(owner,null);notice='Cancellation saved. Any in-flight provider response will stay unaccepted.';}
    else if(result.status==='completed'||result.status==='response_saved')notice='A production response is saved. Recover it without repeating the planner.';
    else notice='';
  }
  async function run(action:'prepare'|'check'|'recover'|'cancel'|'retry'){
    if(action==='check'){await checkSavedRequest(true);return;}
    if((working&&action!=='cancel')||disabled||(action==='prepare'&&(pending||historyLoading))||(action==='recover'&&recoveryBlocked)||(['prepare','retry'].includes(action)&&!inferenceEnabled))return;
    if(action==='prepare'){
      if(!await refreshHistory()||pending||activeAttemptId)return;
    }
    if(action==='cancel')epoch++;
    clearPoll();receiptVersion++;checkSequence++;checking=false;
    const owner=songId.toLowerCase(),token=epoch,revision=plan.currentRevision.id;error='';notice='';statusCheckError='';canRetry=false;working=true;prepareInFlight=action==='prepare'||action==='retry';
    let request:Pending|null=null;
    const current=()=>mounted&&owner===songId.toLowerCase()&&token===epoch;
    try{
      if(action==='prepare'){
        const key=crypto.randomUUID(),baseRevisionId=plan.currentRevision.id.toLowerCase(),attemptId=await identity(owner,key);
        if(!current())return;
        receipt=null;recoveryFailure=null;pending={key,attemptId,baseRevisionId};savePending(owner,pending);
      }
      request=pending;if(!request)throw new Error('There is no saved production request to check.');
      if(prepareInFlight)schedulePoll();
      if(prepareInFlight&&!request.key)throw new Error('This saved server request can be checked or recovered, but it has no local key for a new submission.');
      const result=action==='prepare'||action==='retry'?await prepareProductionDecision(owner,request.baseRevisionId,request.key!):action==='cancel'?await cancelProductionDecision(owner,request.attemptId):await recoverProductionDecision(owner,request.attemptId);
      if(current())showReceipt(result,owner,revision);
    }catch(cause){
      if(!current())return;
      error=cause instanceof Error?cause.message:'Production choices could not be prepared.';
      const conflict=cause as {code?:string;details?:{attemptId?:string}};
      if(conflict.code==='production_active_request'&&conflict.details?.attemptId){error='';await openSavedRequest(conflict.details.attemptId,false);if(current())notice='Another producer request is already saved for this Song. Opened its progress without starting another request.';return;}
      if(action==='recover'){
        const code=(cause as {code?:unknown})?.code;
        recoveryFailure={message:error,...(typeof code==='string'?{code}:{})};
        if(pending){pending={...pending,recoveryFailure};savePending(owner,pending);}
        error='';
      }
      // An error or lost acknowledgement does not establish the attempt outcome.
      // Reconcile only with a read of this exact identity; never repeat inference.
      if(request){
        try{const saved=await readProductionDecision(owner,request.attemptId);if(current()){showReceipt(saved,owner,revision);if(saved.plan||isSettledReceipt(saved))error='';}}
        catch{ /* Keep the original error, prior receipt and request identity for a later check. */ }
      }
    }
    finally{if(current()){working=false;prepareInFlight=false;if(receipt?.status==='not_found')showReceipt(receipt,owner);schedulePoll();}}
  }
</script>
<ArrangementRenderJobStatus {songId} />

<section aria-label="Your producer">
  <h3>Your producer</h3>
  <p>Use your saved brief and references to ask for changes to this Song. Review the suggestion here before applying edits or making audio. Your original recordings stay saved.</p>
  <details>
    <summary>Saved producer requests</summary>
    <button disabled={historyLoading||working||disabled} onclick={()=>void refreshHistory()}>Refresh saved requests</button>
    {#if historyLoading}<p role="status">Checking saved requests…</p>{/if}
    {#if historyError}<p role="alert">{historyError}</p>{/if}
    {#if historyReady&&!history.length&&!historyCursor}<p>No saved producer requests were found for this Song.</p>{/if}
    {#each history as item(item.attemptId)}
      <p><button disabled={working||disabled} onclick={()=>item.attemptId&&void openSavedRequest(item.attemptId)}>{productionLifecycleLabel(item)}{item.createdAt?` · ${new Date(item.createdAt).toLocaleString()}`:''}</button></p>
    {/each}
    {#if historyCursor}<p>More saved requests remain.</p><button disabled={historyLoading||working||disabled} onclick={()=>void refreshHistory(true)}>Load more saved requests</button>{/if}
    {#if historicalReceipt}
      <article aria-label="Saved producer request">
        <p>{productionLifecycleLabel(historicalReceipt)}</p>
        {#if historicalReceipt.decision}<p>{historicalReceipt.decision.intent.requestedOutcome}</p>{#each historicalReceipt.decision.operations as operation(operation.id)}<p>{operation.expectedAudibleChange}</p>{/each}{/if}
        {#if historicalReceipt.failure||historicalReceipt.validationFailure}<p>{(historicalReceipt.validationFailure??historicalReceipt.failure)?.message}</p>{/if}
        <p>Opening history does not apply edits, make audio or ask the producer again.</p>
        {#if !pending&&historicalReceipt.attemptId&&historicalReceipt.publication?.status!=='saved'}<button disabled={disabled||working} onclick={()=>historicalReceipt?.attemptId&&void openSavedRequest(historicalReceipt.attemptId,false)}>Open request controls</button>{/if}
        <button onclick={()=>historicalReceipt=null}>Close saved request</button>
      </article>
    {/if}
  </details>
  {#if decision}
    <p>{decision.intent.requestedOutcome}</p>
    {#each decision.materials as material(material.id)}
      <article><strong>{material.roleProposal}</strong><p>{material.intentOrigin==='inference'?'Proposed musical use':material.intentOrigin==='evidence'?'Based on source findings':material.intentOrigin==='owner'?'Your saved direction':'Proposed musical use'}</p>
        {#each material.sourceReferences as source(source.referenceId)}
          {@const reference=references.find(item=>item.id.toLowerCase()===source.referenceId.toLowerCase())}
          {#if reference?.assetId}<p><a href={`/control/v1/assets/${reference.assetId}/content`} target="_blank" rel="noreferrer">{reference.fileName||reference.intendedRole||'Original audio source'}</a>{#if reference.startSample!==undefined&&reference.endSample!==undefined&&reference.sampleRateHz} · {(reference.startSample/reference.sampleRateHz).toFixed(2)}–{(reference.endSample/reference.sampleRateHz).toFixed(2)} s{/if}</p>{:else}<p>Saved source reference</p>{/if}
        {/each}
        {#if material.omittedReason}<p>Not used: {material.omittedReason}</p>{:else}
          {#if material.preserveDimensions.length}<p>Keep: {material.preserveDimensions.join(', ').replaceAll('_',' ')}</p>{/if}
          {#if material.changeDimensions.length}<p>Change: {material.changeDimensions.join(', ').replaceAll('_',' ')}</p>{/if}
          {#if material.uncertainDimensions.length}<p>Uncertain: {material.uncertainDimensions.join(', ').replaceAll('_',' ')}</p>{/if}
        {/if}
      </article>
    {/each}
    {#each decision.operations as operation(operation.id)}<p>{operation.kind.replaceAll('_',' ')}: {operation.expectedAudibleChange}</p>{/each}
    {#if decision.intent.hardRequirements.length}<p>The tools below are the producer’s interpretation of your request. Review whether they are really needed.</p>{/if}
    {#each decision.intent.hardRequirements as requirement(requirement.id)}<p>Suggested tool: {requirement.capability.replaceAll('_',' ')}. Quoted text: {requirement.description}</p>{/each}
    {#each decision.openIssues as issue(issue.id)}<p role="status">{issue.kind}: {issue.message}</p>{/each}
    {#if compositionProduction}<button disabled={disabled||working||!!pending} onclick={()=>void keepCompositionEdits()}>Apply composition edits</button><p>Save the proposed note, rhythm, dynamics or structure changes to this Song. This changes the editable score; audio requires a qualified performance.</p>{:else if pendingSourceEdits&&literalProduction}<button disabled={disabled||working||!!pending} onclick={()=>void keepSourceEdits()}>Apply these edits</button><p>Apply these edits to your Song. Your original recordings stay intact, and Undo restores the previous arrangement.</p>{:else if decision.application}<p>These edits are saved in your Song. The previous score, arrangement and original recordings remain in its history. This does not confirm a new audio performance.</p>{/if}
    {#if literalProduction&&!pendingSourceEdits}
      <div><button disabled={disabled||working||!!pending} onclick={()=>void sourceAudition('preflight')}>Check audio readiness</button><button disabled={disabled||working||!!pending} onclick={()=>void sourceAudition('saved')}>Find saved audio</button></div>
      {#if auditionPreflight}
        {#if auditionPreflight.status==='review_required'}<p role="status">Review and approve the current plan and how it uses your references above, then check audio readiness again. Any unanswered choices still need to be resolved.</p>{/if}
        {#each auditionPreflight.unsatisfiedRequirements as unmet}<p role="status">{unmet.reason}</p>{/each}
        <details><summary>How your recordings will be used</summary>{#each auditionPreflight.operations as operation}<p>{operation.kind.replaceAll('_',' ')}. {operation.conversionLosses.join(' ')}</p>{/each}</details>
        <button disabled={disabled||working||!!pending||auditionPreflight.status!=='executable'} onclick={()=>void sourceAudition('render')}>Make audio</button>
      {/if}
      {#if audition}{#if audition.productionDisposition}<p role="status">This audio was not accepted as the current result: {audition.productionDisposition.status==='stale_unaccepted'?'the Song or its references changed':'saving the result could not be confirmed'}. You can still listen and compare it.</p>{/if}<audio aria-label="Saved arrangement audio" controls preload="none" src={audition.asset.contentUrl}><track kind="captions" /></audio><button disabled={disabled||working} onclick={()=>void sourceAudition('download')}>Download WAV</button><p>Compare this audio with your original recordings above. Undo restores the previous arrangement.</p>{/if}
    {/if}
    <p>This suggestion belongs to the saved version of your Song. Audio readiness will show unsupported tools or changes needed. If you change the Song or its references, ask for a new suggestion.</p>
  {/if}
  <ProductionStages {songId} {plan} disabled={disabled||!!pending} bind:working {onSaved}/>
  {#if pending}
    <p role="status">Your request is kept here so you can return to this Song without starting again.</p>
    {#if receipt?.workflow}<p role="status">{productionLifecycleLabel(receipt)}</p>{/if}
    {#if terminalFailure}
      <p role="alert">{receipt?.status==='validation_failed'?'The suggestion could not be saved because it did not pass the Song checks.':receipt?.status==='rejected'?'The producer could not complete this request.':receipt?.status==='incomplete'?'The producer returned an incomplete suggestion.':receipt?.status==='not_dispatched'?'The request stopped before reaching the producer.':'The request stopped before its suggestion could be saved.'}</p>
      {#if failureDetail}<SupportDetails label="Support details · producer"><p>{failureDetail.message} ({failureDetail.code})</p></SupportDetails>{/if}
      {#if hasProductionResponse(receipt)}
        <p>The original response is kept for recovery. No suggested edits have been applied.</p>
        {#if !recoveryBlocked}<p>After the problem is fixed, recheck this saved suggestion without asking the producer again.</p>{/if}
      {:else if receipt?.providerEvidenceRetained}<p>The failed response is retained as failure evidence, but there is no suggestion to recheck.</p>
      {:else}<p>No saved suggestion is available to recheck.</p>{/if}
    {:else if receipt?.status==='outcome_unknown'}
      {#if settledUnknown}
        <p role="alert">This request ended without a confirmed producer result. Automatic checks have stopped. You can check this saved request again without asking the producer again.</p>
        {#if failureDetail}<SupportDetails label="Support details · producer"><p>{failureDetail.message} ({failureDetail.code})</p></SupportDetails>{/if}
        {#if !hasProductionResponse(receipt)}<p>No saved suggestion is available to recheck. The producer will not be retried automatically.</p>{/if}
      {:else}<p role="status">The result is not confirmed yet. The producer may still be working. We’re checking progress without starting another request.</p>{/if}
    {:else if receipt?.status==='running'}
      <p role="status">The producer is working on your suggestion. Progress updates automatically.</p>
    {:else if receipt?.status==='queued'}
      <p role="status">Your request is saved in the queue. You can leave and find it in saved requests.</p>
    {:else if !receipt}
      <p role="status">Waiting for confirmation from the Song service. Checking progress without starting another request.</p>
    {/if}
    <button disabled={disabled||checking||(working&&!prepareInFlight)} onclick={()=>void run('check')}>Check progress</button>
    <button disabled={disabled||working||recoveryBlocked||((terminalFailure||settledUnknown)&&!hasProductionResponse(receipt))} onclick={()=>void run('recover')}>{admissionPending?'Continue saving this request':terminalFailure?'Recheck saved suggestion':'Open saved suggestion'}</button>
    <button disabled={disabled} onclick={()=>void run('cancel')}>{terminalFailure||settledUnknown?'Cancel request':'Stop this request'}</button>
    {#if canRetry}<button disabled={disabled||working||!inferenceEnabled} onclick={()=>void run('retry')}>Retry this request</button>{/if}
  {:else}<button disabled={disabled||working||!inferenceEnabled||historyLoading||!historyReady||!!activeAttemptId} onclick={()=>void run('prepare')}>{decision?'Ask for a new suggestion':'Ask the producer'}</button>{/if}
  {#if historyError}<p role="status">Check saved producer history before asking again. Existing work has not been discarded.</p>{/if}
  {#if !inferenceEnabled}<p>The producer is paused for new requests. Saved suggestions and recovery remain available.</p>{/if}
  {#if working}<p role="status">Working on your producer request…</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if statusCheckError}<p role="status">{statusCheckError}</p>{/if}
  {#if recoveryFailure}<p role="alert">The saved suggestion could not be recovered: {recoveryFailure.message}</p>{/if}
  {#if recoveryBlocked}<p>This suggestion belongs to an earlier brief and cannot be applied to your updated direction. Cancel this request before asking the producer again.</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
</section>
<style>section{border:1px solid #484953;border-radius:10px;padding:16px;margin:18px 0}article{border-left:2px solid #737d9d;padding-left:12px;margin:12px 0}button{margin:5px 8px 5px 0;padding:8px;color:inherit;background:var(--control-bg,#22232b);border:1px solid #666;border-radius:6px}p{line-height:1.5}</style>
