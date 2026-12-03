<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { ControlApiError, getSongConversationAction, requestNewAudioPlanBassAuthoring } from '$lib/control-api';
  import type { AudioPlanBassAuthoringRejection, AudioPlanBassAuthoringRequest, AudioPlanTimingSource, SongConversationAction } from '$lib/control-api';

  export let action: SongConversationAction;
  export let currentRevisionId = '';
  export let busy = false;
  export let loading = false;
  export let onRefresh: () => void = () => {};
  export let onWorkingChange: (working: boolean) => void = () => {};
  export let onPendingChange: (pending: boolean) => void = () => {};
  type Pending = {version:1;songId:string;actionId:string;input:AudioPlanBassAuthoringRequest;rejectionCode?:string};
  let mounted = false, epoch = 0, seenContext = '', reviewedContext = '';
  let review: AudioPlanBassAuthoringRejection | null = null;
  let pending: Pending | null = null;
  let working: 'review' | 'submit' | 'check' | '' = '';
  let retryReady = false, storageBlocked = false, error = '', notice = '';
  const same = (a: string | null | undefined,b: string | null | undefined) => !!a && !!b && a.toLowerCase()===b.toLowerCase();
  const digest = (value: unknown) => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
  const keyFor = (songId:string,actionId:string) => `service-road:audio-plan-bass-authoring:${songId.toLowerCase()}:${actionId.toLowerCase()}:request:v1`;
  const seconds = (value:number) => `${value.toFixed(3).replace(/\.?0+$/,'')} s`;
  const message = (cause:unknown) => cause instanceof Error ? cause.message : 'The saved bass request could not be checked.';
  const sameSource = (a:AudioPlanTimingSource,b:AudioPlanTimingSource|null|undefined) => !!b&&same(a.assetId,b.assetId)&&same(a.sha256,b.sha256)
    &&a.startSample===b.startSample&&a.endSample===b.endSample&&a.sampleRateHz===b.sampleRateHz;
  // Only codes confirmed to occur before decision admission belong here.
  const preAdmissionRejections = new Set(['invalid_audio_plan_bass_request','audio_plan_bass_authority_invalid','audio_plan_bass_recovery_stale','audio_plan_bass_authority_unconfirmed']);
  $: rejection = action.bassAuthoringRejection;
  $: contextKey = JSON.stringify([action.songId,action.id,currentRevisionId,action.keepBaseRevisionId,action.status,action.stage,action.activeStepId,rejection,action.bassAuthoringRecovery,action.bassAuthoringRecoveries,action.sourceTimingChoice]);
  $: currentBase = same(action.keepBaseRevisionId ?? action.baseRevisionId,currentRevisionId);
  $: eligible = action.kind==='audio_plan' && action.status==='blocked' && currentBase && rejection?.status==='rejected' && rejection.canRequestNewAuthoring===true && typeof rejection.targetTempoBpm==='number' && Number.isFinite(rejection.targetTempoBpm) && rejection.targetTempoBpm>0;
  $: if (mounted && seenContext!==contextKey) resetContext(contextKey);
  $: if (mounted) onPendingChange(!!pending || storageBlocked);
  $: currentReview = !!review && reviewedContext===contextKey && eligible;
  $: canSubmit = currentReview && !working && !busy && !loading && !pending && !storageBlocked;

  function matchesReceipt(candidate:SongConversationAction,saved:Pending) {
    const receipts=[...(candidate.bassAuthoringRecoveries??[]),...(candidate.bassAuthoringRecovery?[candidate.bassAuthoringRecovery]:[])];
    return same(candidate.songId,saved.songId) && same(candidate.id,saved.actionId) && receipts.some(receipt=>receipt?.accepted===true
      && same(receipt.baseRevisionId,saved.input.baseRevisionId) && same(receipt.originalChildId,saved.input.childActionId)
      && receipt.rejectionSha256===saved.input.rejectionSha256 && !!receipt.newChildId && !same(receipt.newChildId,receipt.originalChildId) && digest(receipt.authorizationSha256));
  }
  function readPending():Pending|null {
    const raw=localStorage.getItem(keyFor(action.songId,action.id));
    if(!raw)return null;
    const saved=JSON.parse(raw) as Pending;
    if(saved.version!==1 || !same(saved.songId,action.songId) || !same(saved.actionId,action.id)
      || typeof saved.input?.baseRevisionId!=='string' || typeof saved.input.childActionId!=='string'
      || !digest(saved.input.rejectionSha256) || saved.input.explicitNewAuthoring!==true) throw new Error('The retained bass authorization needs recovery. Its original data has not been replaced.');
    return saved;
  }
  function clearPending(saved:Pending) {
    const key=keyFor(saved.songId,saved.actionId),raw=localStorage.getItem(key);
    if(raw){const stored=JSON.parse(raw) as Pending;if(same(stored.songId,saved.songId)&&same(stored.actionId,saved.actionId)&&JSON.stringify(stored.input)===JSON.stringify(saved.input))localStorage.removeItem(key);}
    if(pending?.input.rejectionSha256===saved.input.rejectionSha256)pending=null;
  }
  function resetContext(next:string) {
    seenContext=next;epoch++;review=null;reviewedContext='';retryReady=false;error='';notice='';storageBlocked=false;
    try{pending=readPending();if(pending&&matchesReceipt(action,pending)){clearPending(pending);notice='Your new bass request is saved. Check its progress below.';}}
    catch(cause){pending=null;storageBlocked=true;error=message(cause);}
  }
  function assertReview(candidate:SongConversationAction,owner:SongConversationAction,base:string):AudioPlanBassAuthoringRejection {
    const value=candidate.bassAuthoringRejection,prior=owner.bassAuthoringRejection;
    const step=candidate.steps?.find(item=>item.id===candidate.activeStepId);
    if(!same(candidate.songId,owner.songId)||!same(candidate.id,owner.id)||candidate.status!=='blocked'
      ||!same(candidate.keepBaseRevisionId??candidate.baseRevisionId,base)||!value||value.status!=='rejected'||!value.canRequestNewAuthoring
      ||value.requestedRole!=='bass'||value.stepId!==candidate.activeStepId||!same(value.childId,step?.actionId)
      ||!same(value.baseRevisionId,base)||value.rejectionSha256!==prior?.rejectionSha256||!same(value.childId,prior?.childId)
      ||![value.rejectionSha256,value.source?.sha256].every(digest)||(value.decisionSha256!==null&&!digest(value.decisionSha256))
      ||!same(value.sourceAssetId,value.source?.assetId)||!same(value.sourceAssetId,prior?.sourceAssetId)||!same(value.referenceId,prior?.referenceId)
      ||!sameSource(value.source,prior?.source)||value.decisionSha256!==prior?.decisionSha256
      ||!Number.isFinite(Date.parse(value.completedAt))||typeof value.targetTempoBpm!=='number'||!Number.isFinite(value.targetTempoBpm)||value.targetTempoBpm<=0
      ||!Number.isFinite(value.maximumDurationSeconds)||value.maximumDurationSeconds<=0
      ||![value.source.startSample,value.source.endSample,value.source.sampleRateHz].every(Number.isSafeInteger)
      ||value.source.startSample<0||value.source.endSample<=value.source.startSample||value.source.sampleRateHz<=0){
      throw new Error('This review no longer matches the saved bass step, recording and timing choice. Refresh progress before reviewing it again.');
    }
    return value;
  }
  async function readReview() {
    if(!eligible||working||busy||loading||pending||storageBlocked)return;
    const owner=action,base=currentRevisionId,context=contextKey,readEpoch=epoch;
    review=null;error='';notice='';working='review';onWorkingChange(true);
    try{
      const result=await getSongConversationAction(owner.songId,owner.id);
      if(!mounted||readEpoch!==epoch||context!==contextKey)return;
      review=assertReview(result.action,owner,base);reviewedContext=context;
    }catch(cause){if(mounted&&readEpoch===epoch)error=message(cause);}
    finally{if(mounted){working='';onWorkingChange(false);}}
  }
  async function authorize() {
    if(!canSubmit||!review)return;
    await submit({version:1,songId:action.songId,actionId:action.id,input:{baseRevisionId:review.baseRevisionId,childActionId:review.childId,rejectionSha256:review.rejectionSha256,explicitNewAuthoring:true}},false);
  }
  async function retryExact() {
    if(!pending||!retryReady||working||busy||loading||storageBlocked)return;
    await submit(pending,true);
  }
  async function submit(saved:Pending,retry:boolean) {
    const readEpoch=epoch;
    if(!same(saved.songId,action.songId)||!same(saved.actionId,action.id))return;
    retryReady=false;working='submit';error='';notice='';onWorkingChange(true);
    let sent=false;
    try{
      const key=keyFor(saved.songId,saved.actionId);
      if(retry){const retained=readPending();if(!retained||JSON.stringify(retained.input)!==JSON.stringify(saved.input))throw new Error('The saved authorization changed. Check its status again.');}
      else{if(localStorage.getItem(key)){pending=readPending();throw new Error('A bass authorization already needs confirmation. Check its saved status first.');}localStorage.setItem(key,JSON.stringify(saved));}
      pending=saved;sent=true;
      const result=await requestNewAudioPlanBassAuthoring(saved.songId,saved.actionId,saved.input);
      if(!matchesReceipt(result.action,saved))throw new Error('The response did not confirm this exact new bass request. Check its saved status.');
      clearPending(saved);
      if(mounted&&readEpoch===epoch){review=null;notice='Your new bass request is saved. The earlier response remains retained.';onRefresh();}
    }catch(cause){
      const rejectionCode=cause instanceof ControlApiError&&preAdmissionRejections.has(cause.code??'')?cause.code:undefined;
      let rejected=false;
      if(sent){
        if(rejectionCode)try{const key=keyFor(saved.songId,saved.actionId);if(localStorage.getItem(key)===JSON.stringify(saved)){saved.rejectionCode=rejectionCode;localStorage.setItem(key,JSON.stringify(saved));pending=saved;}}catch{/* Retain the original exact authorization. */}
        try{
          const observed=(await getSongConversationAction(saved.songId,saved.actionId)).action;
          if(!same(observed.songId,saved.songId)||!same(observed.id,saved.actionId))throw new Error('Saved status belongs to another request.');
          if(matchesReceipt(observed,saved)){clearPending(saved);if(mounted&&readEpoch===epoch){review=null;notice='Your exact new bass request is saved.';onRefresh();}return;}
          if(rejectionCode){clearPending(saved);rejected=true;}
          else if(mounted&&readEpoch===epoch)retryReady=true;
        }catch{/* An uncertain read never authorizes a new envelope. */}
      }
      if(mounted&&readEpoch===epoch){review=null;error=message(cause);if(sent)notice=rejected?'That authorization was rejected before admission. Refresh and review the saved bass step.':'The new bass request is not confirmed. Its exact authorization is retained; it has not been sent again.';}
    }finally{if(mounted){working='';onWorkingChange(false);}}
  }
  async function checkSaved() {
    if(!pending||working||busy||loading)return;
    const saved=pending,readEpoch=epoch;working='check';retryReady=false;error='';notice='';onWorkingChange(true);
    try{
      const observed=(await getSongConversationAction(saved.songId,saved.actionId)).action;
      if(!mounted||readEpoch!==epoch)return;
      if(!same(observed.songId,saved.songId)||!same(observed.id,saved.actionId))throw new Error('Saved status belongs to another request.');
      if(matchesReceipt(observed,saved)){clearPending(saved);notice='Your exact new bass request is saved.';}
      else if(saved.rejectionCode&&preAdmissionRejections.has(saved.rejectionCode)){clearPending(saved);notice='That authorization was rejected before admission. Review the saved step again.';}
      else{retryReady=true;notice='No matching authorization was found. You may resend this exact saved authorization; it cannot authorize another bass request.';}
      onRefresh();
    }catch(cause){if(mounted&&readEpoch===epoch)error=message(cause);}
    finally{if(mounted){working='';onWorkingChange(false);}}
  }
  onMount(()=>{mounted=true;});
  onDestroy(()=>{mounted=false;epoch++;onWorkingChange(false);onPendingChange(false);});
</script>

{#if rejection || action.bassAuthoringRecovery || pending || storageBlocked || error || notice}
  <section class="bass-recovery" aria-label="Review the saved bass-writing result">
    <h4>The bass part</h4>
    {#if rejection}
      <p><strong>{rejection.status==='declined'?'The producer declined to write this bass part.':'The producer finished a response, but it did not supply the requested bass part.'}</strong> {rejection.message}</p>
      {#if rejection.status==='rejected'&&rejection.receivedRole&&rejection.receivedRole.trim().toLowerCase()!=='bass'}<p>It proposed {rejection.receivedRole} instead of bass.</p>{/if}
      <p class="quiet">The response remains saved. No new audio was created from it; your earlier recordings are still available.</p>
      {#if rejection.targetTempoBpm===null}<p class="quiet">The verified tempo is unavailable for this saved response. A new bass-writing request cannot be authorized from it.</p>{/if}
    {/if}
    {#if pending}
      <p role="status">A new bass authorization is awaiting confirmation.</p>
      <button onclick={checkSaved} disabled={!!working||busy||loading}>{working==='check'?'Checking saved authorization…':'Check saved bass authorization'}</button>
      {#if retryReady}<button onclick={retryExact} disabled={!!working||busy||loading||storageBlocked}>Retry this exact saved authorization</button>{/if}
    {:else if rejection}
      {#if rejection.status==='rejected'&&rejection.canRequestNewAuthoring}<button onclick={readReview} disabled={!eligible||!!working||busy||loading||storageBlocked}>{working==='review'?'Reading saved bass step…':'Review a new bass request'}</button>{/if}
      {#if rejection.status==='rejected'&&!rejection.canRequestNewAuthoring}<p class="quiet">New bass authoring is unavailable for this saved response.</p>{/if}
      {#if !currentBase}<p class="quiet">The Song changed. Refresh before reviewing this request.</p>{/if}
      {#if review && currentReview}
        {@const reviewedStepId = review.stepId}
        <p><strong>{action.steps?.find(step=>step.id===reviewedStepId)?.label??'Bass'}</strong> · {review.targetTempoBpm} BPM · up to {seconds(review.maximumDurationSeconds)} of new audio.</p>
        <p class="quiet">Uses the same saved recording, from {seconds(review.source.startSample/review.source.sampleRateHz)} to {seconds(review.source.endSample/review.source.sampleRateHz)}, and {review.decisionSha256?'the same approved timing choice':'its retained source interpretation'}.</p>
        <p>This starts one new bass-writing request. If its proposal passes the saved checks, that bass step continues. The earlier response and recordings remain saved.</p>
        <button class="primary" onclick={authorize} disabled={!canSubmit}>{working==='submit'?'Saving new bass authorization…':'Write a new bass part'}</button>
      {/if}
    {:else if action.bassAuthoringRecovery?.accepted}
      <p>Your new bass-writing request is saved. Check the step’s progress above.</p>
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .bass-recovery{display:grid;gap:12px;min-width:0;padding:16px;border:1px solid var(--line);border-radius:10px;background:var(--card-bg);color:var(--text)}
  h4,p{margin:0}h4{font-size:15px;color:var(--text-strong)}p{font-size:13px;line-height:1.5;overflow-wrap:anywhere}.quiet{font-size:12px;color:var(--text-subtle)}
  button{justify-self:start;min-height:44px;max-width:100%;white-space:normal;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font:inherit;font-size:12px;color:var(--text-strong);background:var(--button-bg)}button:disabled{opacity:.5}.primary{font-weight:600;background:var(--active-bg);border-color:var(--active-border)}button:focus-visible{outline:3px solid var(--cyan);outline-offset:3px}
  @media(max-width:480px){.bass-recovery{padding:12px}}
</style>
