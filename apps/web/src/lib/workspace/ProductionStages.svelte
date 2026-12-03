<script lang="ts">
 import {onMount,onDestroy} from 'svelte';
 import type {SongPlanRead} from '$lib/control-api';
 import {sha256HexV3} from '$lib/composition-v3';
 import {createProductionStage,readProductionStage,actProductionStage,listProductionStages,productionStageId,type ProductionStageCandidate,type StageReply} from '$lib/production-stages-api';
 import {canAdoptProductionPlan} from './producer-lifecycle.js';
 export let songId:string;
 export let plan:SongPlanRead;
 export let disabled=false;
 export let working=false;
 export let onSaved:(value:SongPlanRead)=>void=()=>{};
 type Pending={id:string;key:string;planRevisionId:string;productionDecisionHash:string};
 let mounted=false,owner='',epoch=0,operationEpoch=0,candidate:ProductionStageCandidate|null=null,pending:Pending|null=null;
 let error='',notice='',pendingState:'unknown'|'missing'|'retained'|'settled'='unknown',history:ProductionStageCandidate[]=[],cursor:string|null=null;
 let busyAction:'check'|'prepare'|'run'|'cancel'|'keep'|'history'|null=null;
 const supportedResult=(item:ProductionStageCandidate)=>(item.costAction==='none'&&item.audioProduced===false)||(item.costAction==='existing_child_admission'&&typeof item.audioProduced==='boolean');
 const settled=new Set(['saved','cancelled','blocked','failed','stale']);
 const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
 $: decision=plan.currentRevision.document.production;
 $: stale=!!candidate&&!same(candidate.sourceRevisionId,plan.currentRevision.id);
 $: unresolvedPending=!!pending&&pendingState!=='settled';
 $: if(mounted&&songId.toLowerCase()!==owner){owner=songId.toLowerCase();epoch++;operationEpoch++;candidate=null;pending=null;working=false;busyAction=null;error='';notice='';pendingState='unknown';history=[];cursor=null;try{const retained=JSON.parse(localStorage.getItem(`production-stage:${owner}`)||'null');if(retained?.id&&retained?.key&&retained?.planRevisionId&&retained?.productionDecisionHash)pending=retained;}catch{}if(pending)void check(pending.id);}
 onMount(()=>{mounted=true;});onDestroy(()=>{mounted=false;epoch++;operationEpoch++;if(busyAction){working=false;busyAction=null;}});
 function remember(value:Pending){pending=value;pendingState='unknown';try{localStorage.setItem(`production-stage:${owner}`,JSON.stringify(value));}catch{notice='This browser could not save the draft pointer. Find the draft in saved drafts after reopening.';}}
 function receive(reply:StageReply,selected:string){
  if(!same(reply.candidate.songId,selected)||!supportedResult(reply.candidate))throw new Error('The draft receipt does not match this Song or the supported editable result.');
  if(pending&&same(reply.candidate.id,pending.id)){
   if(!same(reply.candidate.sourceRevisionId,pending.planRevisionId)||reply.candidate.decisionHash!==pending.productionDecisionHash)throw new Error('The retained draft differs from its original source revision or reviewed decision.');
   pendingState=settled.has(reply.candidate.status)?'settled':'retained';
  }
  candidate=reply.candidate;
 }
 async function check(id:string){
  if(working)return;const selected=owner,token=epoch,operation=++operationEpoch;working=true;busyAction='check';error='';notice='';
  const current=()=>mounted&&selected===owner&&token===epoch&&operation===operationEpoch;
  try{const result=await readProductionStage(selected,id);if(current()){if(!same(result.candidate.id,id))throw new Error('The saved draft identity changed.');receive(result,selected);}}
  catch(cause){if(current()){if(pending&&same(id,pending.id)&&((cause as {status?:number})?.status===404))pendingState='missing';error=cause instanceof Error?cause.message:'The saved draft could not be checked.';}}
  finally{if(current()){working=false;busyAction=null;}}
 }
 async function prepare(){
  if(working||disabled||!decision||decision.application||!owner)return;
  const selected=owner,token=epoch,operation=++operationEpoch,revision=plan.currentRevision.id,snapshot=structuredClone(decision);working=true;busyAction='prepare';error='';notice='';
  const current=()=>mounted&&selected===owner&&token===epoch&&operation===operationEpoch;
  try{
   let request=pending;
   if(!request||pendingState==='settled'){
    const productionDecisionHash=await sha256HexV3(snapshot),key=crypto.randomUUID(),id=await productionStageId(selected,key);
    if(!current()||!same(revision,plan.currentRevision.id))return;request={id,key,planRevisionId:revision,productionDecisionHash};remember(request);
   }else if(pendingState!=='missing')throw new Error('Check the original draft before starting another.');
   const result=await createProductionStage(selected,{planRevisionId:request.planRevisionId,productionDecisionHash:request.productionDecisionHash},request.key);
   if(current()){if(!same(result.candidate.id,request.id))throw new Error('The draft creation receipt changed identity.');receive(result,selected);notice='Draft prepared. Review every required change before building and keeping it.';}
  }catch(cause){if(current())error=cause instanceof Error?cause.message:'Draft preparation was not confirmed. Check its saved state.';}
  finally{if(current()){working=false;busyAction=null;}}
 }
 async function act(action:'run'|'cancel'|'keep'){
  if(!candidate||working&&!(action==='cancel'&&busyAction==='run')||action!=='cancel'&&disabled)return;
  if(action==='keep'&&(!['editable_ready','publication_pending','saved'].includes(candidate.status)||candidate.arbitration==='cancel'||stale&&candidate.status==='editable_ready'))return;
  const selected=owner,token=epoch,operation=++operationEpoch,chosen=candidate,revision=plan.currentRevision.id;working=true;busyAction=action;error='';notice='';
  const current=()=>mounted&&selected===owner&&token===epoch&&operation===operationEpoch;
  try{
   const result=await actProductionStage(selected,chosen.id,action);if(!current())return;
   if(!same(result.candidate.id,chosen.id))throw new Error('The saved draft action returned a different candidate.');
   if(action==='keep'&&(!same(result.candidate.sourceRevisionId,chosen.sourceRevisionId)||result.candidate.decisionHash!==chosen.decisionHash||result.candidate.candidateManifestHash!==chosen.candidateManifestHash))throw new Error('The saved draft action changed the retained candidate identity.');
   if(action==='keep'){
    if(!result.plan?.publishedRevision?.id||!same(result.plan.songId,selected)||result.candidate.status!=='saved'||result.candidate.publication?.status!=='saved'||!same(result.plan.publishedRevision.id,result.candidate.publication.revisionId??''))throw new Error('Keeping the draft is not confirmed. Check this same saved draft.');
    if(chosen.publication?.status==='saved'&&!same(result.plan.publishedRevision.id,chosen.publication.revisionId??''))throw new Error('Confirmation returned a different saved revision. Check this same saved draft.');
    receive(result,selected);
    if(canAdoptProductionPlan(plan,result.plan,revision)){onSaved(result.plan);notice=result.reused?'The saved draft is confirmed. No edits were applied again.':result.candidate.audioProduced?'All verified musical changes and recordings were kept together.':'All verified edits were kept together. Original recordings remain saved.';}
    else if(same(plan.currentRevision.id,result.plan.currentRevision.id))notice='This saved draft is confirmed. The current Song version is already loaded.';
    else notice='The kept draft is retained in history. Your newer Song version has not been replaced.';
   }else if(action==='cancel'){
    receive(result,selected);
    if(result.candidate.status!=='cancelled'||result.candidate.arbitration!=='cancel')throw new Error('Cancellation is not confirmed. Check this same saved draft.');
    notice='Draft cancellation is saved. Original music remains unchanged.';
   }else{receive(result,selected);notice=result.candidate.readiness==='editable_audio_candidate'?'Every required recording and musical change is saved. Listen in Your music, then keep the complete result.':result.candidate.readiness==='editable_candidate'?'Every required editable change is verified. Review the draft, then choose Keep.':'The draft is retained. Review its status and any unmet requirements.';}
  }catch(cause){if(current())error=cause instanceof Error?cause.message:'Draft action could not be confirmed. Check saved state.';}
  finally{if(current()){working=false;busyAction=null;}}
 }
 async function saved(more=false){if(working)return;const selected=owner,token=epoch,operation=++operationEpoch;working=true;busyAction='history';error='';const current=()=>mounted&&selected===owner&&token===epoch&&operation===operationEpoch;try{const result=await listProductionStages(selected,more?cursor:null);if(current()){if(result.candidates.length>5||result.candidates.some(item=>!same(item.songId,selected)||!supportedResult(item))||more&&result.cursor&&result.cursor===cursor)throw new Error('Saved draft history does not match this bounded Song page.');history=more?[...history,...result.candidates.filter(item=>!history.some(old=>same(old.id,item.id)))]:result.candidates;cursor=result.cursor;}}catch(cause){if(current())error=cause instanceof Error?cause.message:'Saved drafts could not be read.';}finally{if(current()){working=false;busyAction=null;}}}
</script>
<details class="stages">
 <summary>Review a complete edit draft</summary>
 <p>Build the suggested score and recording edits as one draft. Every required change must pass before Keep updates your Song.</p>
 <button disabled={disabled||working||!decision||!!decision.application||unresolvedPending&&pendingState!=='missing'} onclick={()=>void prepare()}>{pending&&pendingState==='missing'?'Recover draft creation':'Prepare edit draft'}</button>
 <button disabled={working} onclick={()=>void saved()}>Find saved drafts</button>
 {#if pending||candidate}<button disabled={working} onclick={()=>void check(candidate?.id||pending!.id)}>Check saved draft</button>{/if}
 {#if pending&&candidate&&!same(pending.id,candidate.id)&&unresolvedPending}<p>Your original draft is still retained separately from this history selection.</p><button disabled={working} onclick={()=>void check(pending!.id)}>Check original draft</button>{/if}
 {#if candidate}
  <p role="status">{candidate.status.replaceAll('_',' ')} · {candidate.audioProduced?'Saved recordings included':candidate.costAction==='existing_child_admission'?'Musical edits and required audio children':'Editable changes only'}.</p>
  {#if candidate.publication?.capabilityQualification==='historical_unrequalified'}<p>These edits were saved earlier. Confirmation recovers the saved result without running new tool checks.</p>{/if}
  {#if stale&&candidate.status!=='saved'}<p>{candidate.status==='publication_pending'?'Saving was already requested for this earlier Song version. Confirming checks the same saved revision; it will not replace your newer Song.':'This draft belongs to an earlier Song version. Its saved work is retained; Keep requires the original version to remain current.'}</p>{/if}
  {#each candidate.nodes as node(node.operationId)}<p>{node.kind.replaceAll('_',' ')}: {node.status.replaceAll('_',' ')}{node.error?` — ${node.error.message}`:''}</p>{/each}
  {#each candidate.blockers as blocker}<p role="status">{blocker.message}</p>{/each}
  {#if ['pending','running','outcome_unknown'].includes(candidate.status)}<button disabled={working||disabled||stale} onclick={()=>void act('run')}>{candidate.status==='pending'?'Build complete draft':'Recover this draft'}</button>{/if}
  {#if ['editable_candidate','editable_audio_candidate'].includes(candidate.readiness)&&['editable_ready','publication_pending','saved'].includes(candidate.status)&&candidate.arbitration!=='cancel'}<button disabled={working||disabled||stale&&candidate.status==='editable_ready'} onclick={()=>void act('keep')}>{candidate.status==='editable_ready'?'Keep all draft edits':'Confirm saved draft'}</button>{/if}
  {#if !candidate.arbitration}<button disabled={working&&busyAction!=='run'} onclick={()=>void act('cancel')}>Cancel draft</button>{/if}
 {/if}
 {#each history as item(item.id)}<button disabled={working} onclick={()=>void check(item.id)}>Open saved draft · {item.status.replaceAll('_',' ')}</button>{/each}
 {#if cursor}<button disabled={working} onclick={()=>void saved(true)}>Load more drafts</button>{/if}
 {#if error}<p role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
</details>
<style>.stages{border-top:1px solid #555;margin-top:1rem;padding-top:.8rem}.stages p{line-height:1.5;overflow-wrap:anywhere}.stages button{margin:.25rem;padding:.45rem;max-width:100%;white-space:normal}</style>
