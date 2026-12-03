<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
  import {onMount} from 'svelte';
  import {readCitationRepairStatus,repairSavedReviewCitations,reconcileSavedReviewCitations,type CitationRepairStatus,type CompositionRun} from '$lib/phase-a-api';
  export let songId:string;
  export let run:CompositionRun;
  export let baseRevisionId:string;
  export let reviewId='';
  export let disabled=false;
  export let inferenceEnabled=true;
  export let working=false;
  export let onUpdated:(run:CompositionRun)=>void=()=>{};
  export let onRefresh:()=>void|Promise<void>=()=>{};
  let mounted=false,loading=false,status:CitationRepairStatus|null=null,error='',notice='';
  let loadedKey='',readyKey='',contextEpoch=0,readEpoch=0;
  let operation:'repair'|'resume'|'reconcile'|null=null;
  let controller:AbortController|null=null;
  const currentKey=()=>JSON.stringify([songId,run.id,run.stateSha256,run.status,baseRevisionId,reviewId]);
  $: contextKey=JSON.stringify([songId,run.id,run.stateSha256,run.status,baseRevisionId,reviewId]);
  $: if(mounted&&contextKey!==loadedKey){
    loadedKey=contextKey;contextEpoch++;working=false;operation=null;error='';notice='';void loadStatus(contextKey);
  }
  $: canRepair=mounted&&!disabled&&inferenceEnabled&&!working&&!loading&&readyKey===contextKey&&status?.status==='eligible';
  $: canReconcile=mounted&&!disabled&&!working&&!loading&&readyKey===contextKey&&status?.status==='reconcilable';
  $: savedResult=status?.status==='reconcilable'||operation==='reconcile';
  $: savedSelection=status?.status==='eligible'&&!!status.candidate.resumeSelection||operation==='resume';
  $: reviewDetailsSaved=status?.status==='used';
  $: unavailableMessage=status?.status==='unavailable'?({
    composition_running:'This review step is already in progress. Check progress for an update.',
    plan_review_required:'Refresh the song plan and its approval before continuing this review step.',
    composition_receipt_unavailable:'The saved review details could not be verified. Check progress again; if it stays blocked, open Support details.',
    composition_citation_recovery_selected:'This review step has already been used and cannot be started again.'
  } as Record<string,string>)[status.reason.code]??'This review step cannot continue from the saved information. Check progress again; Support details has the exact reason.':'';
  async function loadStatus(key=currentKey()){
    const read=++readEpoch,context=contextEpoch,owner=songId,runId=run.id;
    controller?.abort();controller=new AbortController();
    loading=true;status=null;readyKey='';
    try{
      const result=await readCitationRepairStatus(owner,runId,controller.signal);
      if(!mounted||context!==contextEpoch||read!==readEpoch||key!==currentKey())return;
      if((result.status==='eligible'||result.status==='reconcilable')&&(!result.candidate||result.candidate.expectedStateSha256!==run.stateSha256
        ||result.candidate.baseRevisionId!==baseRevisionId||result.candidate.reviewId!==reviewId))
        throw new Error('The saved review or run changed. Refresh saved work before selecting citation repair.');
      status=result;readyKey=key;
    }catch(cause){
      if(!mounted||context!==contextEpoch||read!==readEpoch||key!==currentKey())return;
      error=cause instanceof Error?cause.message:'Saved citation repair status could not be checked.';
    }finally{if(mounted&&context===contextEpoch&&read===readEpoch&&key===currentKey())loading=false;}
  }
  async function selectAction(action:'repair'|'reconcile'){
    // Recheck props synchronously: a click cannot consume eligibility from an older Song or run.
    if(working||disabled||readyKey!==currentKey())return;
    const selected=status;
    if(action==='repair'?(!canRepair||!inferenceEnabled||selected?.status!=='eligible'):(!canReconcile||selected?.status!=='reconcilable'))return;
    if(!selected||selected.status!=='eligible'&&selected.status!=='reconcilable')return;
    const key=currentKey(),context=contextEpoch,owner=songId,runId=run.id;
    const resuming=selected.status==='eligible'&&!!selected.candidate.resumeSelection;
    working=true;operation=resuming?'resume':action;error='';notice='';status=null;readyKey='';
    const current=()=>mounted&&context===contextEpoch&&key===currentKey();
    try{
      const result=selected.status==='reconcilable'
        ?await reconcileSavedReviewCitations(owner,runId,{...selected.candidate})
        :await repairSavedReviewCitations(owner,runId,{...selected.candidate});
      if(!current())return;
      notice=action==='reconcile'
        ?'Restoring the completed reference check without a new composer request. Checking progress…'
        :resuming?'Continuing the saved reference check with its one remaining request. Checking progress…'
          :'Checking the saved review’s references. Your music and musical findings stay unchanged.';
      onUpdated(result.run);
      await onRefresh();
    }catch(cause){
      if(!current())return;
      const message=cause instanceof Error?cause.message:'The saved citation action could not be confirmed.';
      error=(cause as {status?:number})?.status===409?`${message} Saved eligibility has been refreshed. Nothing was automatically retried.`:message;
      // A lost acknowledgment may have selected or resumed repair, or attached its saved result. Read before offering anything else.
      await loadStatus(key);
      if(current())await onRefresh();
    }finally{
      if(current()){
        working=false;
        if(!readyKey)await loadStatus(key);
        if(current())operation=null;
      }
    }
  }
  async function checkStatus(){if(working||loading)return;error='';await loadStatus();}
  onMount(()=>{mounted=true;return()=>{mounted=false;contextEpoch++;readEpoch++;controller?.abort();working=false;};});
</script>

<section class="citation-repair" aria-label="Saved review details">
  <h4>{reviewDetailsSaved?'Review details saved':status?.status==='eligible'||savedResult?'Finish the saved review':'Saved review'}</h4>
  {#if reviewDetailsSaved}
    <p role="status">The review details are saved. The musical feedback is unchanged.</p>
  {:else if savedResult}
    <p>Restore the completed review details without a new composer request. Your music and musical feedback stay unchanged.</p>
  {:else if savedSelection}
    <p>Continue checking the saved review’s references using its one remaining composer request. Your music and musical feedback stay unchanged.</p>
  {:else if status?.status==='eligible'||operation==='repair'}
    <p>Finish checking the saved review’s references using one composer request. Your music and musical feedback stay unchanged.</p>
  {/if}
  <p>Any musical issues still need attention before you can apply the arrangement.</p>
  {#if loading}<p role="status">Checking the saved review…</p>{/if}
  {#if working}<p role="status">{operation==='reconcile'?'Restoring saved review details…':operation==='resume'?'Continuing the saved review check…':'Starting the review check…'}</p>{/if}
  {#if !inferenceEnabled&&status?.status==='eligible'}<p role="status">The composer is paused. This review check cannot {savedSelection?'continue':'start'} right now.</p>{/if}
  {#if unavailableMessage}<p role="status">{unavailableMessage}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if notice&&!reviewDetailsSaved}<p role="status">{notice}</p>{/if}
  {#if !reviewDetailsSaved}
    <div class="actions">
      {#if savedResult}<button disabled={!canReconcile} onclick={()=>void selectAction('reconcile')}>Restore saved review details</button>
      {:else if status?.status==='eligible'||working}<button disabled={!canRepair} onclick={()=>void selectAction('repair')}>{savedSelection?'Continue saved review check':'Finish review details'}</button>{/if}
      <button disabled={working||loading} onclick={()=>void checkStatus()}>Check progress</button>
    </div>
  {/if}
  {#if status?.reason}
    <SupportDetails label="Support details · review">
      <p>Status: {status.status} · {status.reason.code}</p>
      <p>{status.reason.message}</p>
      {#if status.reason.missingFields?.length}<p>Missing saved metadata: {status.reason.missingFields.join(', ')}</p>{/if}
      {#if reviewDetailsSaved}<button disabled={working||loading} onclick={()=>void checkStatus()}>Refresh status</button>{/if}
    </SupportDetails>
  {/if}
</section>

<style>
  .citation-repair{display:grid;gap:8px;padding:12px;border:1px solid var(--line,#363641);border-radius:10px}
  h4,p{margin:0}.actions{display:flex;gap:8px;flex-wrap:wrap}
  button{font:inherit;color:inherit;border:1px solid var(--line,#43434d);background:var(--control-bg,#22232b);border-radius:8px;padding:9px;cursor:pointer}
  button:disabled{opacity:.5;cursor:default}
</style>
