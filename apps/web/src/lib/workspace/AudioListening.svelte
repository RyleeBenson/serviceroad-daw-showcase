<script lang="ts">
  import SupportDetails from './SupportDetails.svelte';
 import {onMount,onDestroy} from 'svelte';
 import type {MusicReference} from '$lib/phase-a-api';
 import {readListeningCapability,startListening,readListeningAttempt,recoverListeningAttempt,cancelListeningAttempt,type ListeningAttempt,type ListeningCapability,type ListeningResult} from '$lib/audio-listening-api';
 export let songId:string;
 export let baseRevisionId:string;
 export let reference:MusicReference;
 export let disabled=false;
 export let working=false;
 export let onSaved:(result:ListeningResult)=>Promise<void>=async()=>{};
 type Pending={songId:string;referenceId:string;contentHash:string;baseRevisionId:string;attemptId:string;key:string|null};
 type Retained={songId:string;forContentHash:string;referenceId:string;attemptId:string;attempt?:ListeningAttempt};
 let compatibleEvidence:Retained|null=null;
 let previousCancelled:Pending|null=null;
 let mounted=false,epoch=0,received='',receivedRevision='',pending:Pending|null=null,attempt:ListeningAttempt|null=null,capability:ListeningCapability|null=null,error='',notice='',checking=false,canRetry=false,storageReady=true,cancelling=false;
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
 const baseReference=(value:MusicReference)=>value.audioObservationSet?.execution?.origin==='app_native_attempt'?value.audioObservationSet.identity.sourceReferenceId.toLowerCase():value.id.toLowerCase();
 $: originalReferenceId=capability?.attemptSourceReferenceId?.toLowerCase()||baseReference(reference);
 $: owner=songId.toLowerCase();
 $: identity=`${owner}:${reference.id.toLowerCase()}:${reference.contentHash}`;
 $: if(mounted&&identity!==received){received=identity;receivedRevision=baseRevisionId.toLowerCase();epoch++;working=false;checking=false;cancelling=false;error='';notice='';attempt=null;capability=null;canRetry=false;pending=restore(owner,baseReference(reference));compatibleEvidence=null;previousCancelled=null;try{previousCancelled=JSON.parse(localStorage.getItem(`audio-listening-cancelled:${owner}:${reference.id.toLowerCase()}`)||'null');const retained=JSON.parse(localStorage.getItem(`audio-listening-reuse:${owner}:${reference.id.toLowerCase()}`)||'null');if(retained&&retained.songId===owner&&retained.forContentHash===reference.contentHash&&uuid.test(retained.referenceId)&&uuid.test(retained.attemptId))compatibleEvidence=retained;}catch{}void refreshCapability();}
 $: if(mounted&&receivedRevision!==baseRevisionId.toLowerCase()){receivedRevision=baseRevisionId.toLowerCase();epoch++;working=false;checking=false;cancelling=false;canRetry=false;void refreshCapability();}
 $: recoverable=!!attempt?.hasRawResponse&&!['cancelled','validation_failed'].includes(attempt.status);
 onMount(()=>{mounted=true;});
 onDestroy(()=>{mounted=false;epoch++;working=false;});
 const storageKey=(song:string,ref:string)=>`audio-listening:${song}:${ref}`;
 function restore(song:string,ref:string):Pending|null{try{const value=JSON.parse(localStorage.getItem(storageKey(song,ref))||'null');if(value&&value.songId===song&&value.referenceId===ref&&uuid.test(value.attemptId)&&uuid.test(value.baseRevisionId)&&/^[a-f0-9]{64}$/.test(value.contentHash)&&(value.key===null||typeof value.key==='string'&&value.key.length>=8&&value.key.length<=200)){storageReady=true;return value;}if(value!==null)throw new Error('Invalid saved request');storageReady=true;}catch{storageReady=false;error='Saved listening recovery could not be read. New listening stays unavailable until recovery storage is usable.';}return null;}
 function persist(value:Pending){localStorage.setItem(storageKey(value.songId,value.referenceId),JSON.stringify(value));}
 function clear(value:Pending){const saved=restore(value.songId,value.referenceId);if(saved?.attemptId===value.attemptId)localStorage.removeItem(storageKey(value.songId,value.referenceId));}
 const current=(token:number,song:string,ref:string)=>mounted&&epoch===token&&owner===song&&identity===ref;
 function keepAttempt(value:ListeningAttempt){const i=value.identity;if(!i||i.songId.toLowerCase()!==owner||i.sourceReferenceId.toLowerCase()!==(capability?.attemptSourceReferenceId?.toLowerCase()||baseReference(reference))||!uuid.test(i.attemptId)||!uuid.test(i.baseRevisionId)||!/^[a-f0-9]{64}$/.test(i.sourceReferenceContentHash))throw new Error('The returned receipt belongs to a different source. Refresh saved work.');attempt=value;
  if(!pending||pending.attemptId!==i.attemptId)pending={songId:owner,referenceId:i.sourceReferenceId.toLowerCase(),contentHash:i.sourceReferenceContentHash,baseRevisionId:i.baseRevisionId.toLowerCase(),attemptId:i.attemptId,key:null};
 }
 async function refreshCapability(){if(checking)return;const token=epoch,song=owner,ref=identity;checking=true;try{const result=await readListeningCapability(song,reference.id);if(!current(token,song,ref))return;if(result.capability){if(result.capability.sourceReferenceId.toLowerCase()!==reference.id.toLowerCase()||result.capability.sourceReferenceContentHash!==reference.contentHash)throw new Error('Listening availability belongs to a different saved source.');capability=result.capability;if(capability.attempt&&!compatibleEvidence)keepAttempt(capability.attempt);}else error=result.message||'Listening availability could not be checked.';}catch(cause){if(current(token,song,ref))error=cause instanceof Error?cause.message:'Listening availability could not be checked.';}finally{if(current(token,song,ref))checking=false;}}
 async function attemptIdentity(song:string,key:string){const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`audio-perception:${song}:${key}`)));bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const hex=[...bytes.slice(0,16)].map(v=>v.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}
 async function checkCompatibleEvidence(){
  if(working||!compatibleEvidence)return;
  const token=epoch,song=owner,ref=identity,saved=compatibleEvidence;working=true;error='';
  try{const result=await readListeningAttempt(song,saved.referenceId,saved.attemptId);if(!current(token,song,ref))return;const value=result.attempt;
   if(!value?.identity||value.identity.songId.toLowerCase()!==song||value.identity.sourceReferenceId.toLowerCase()!==saved.referenceId||value.identity.attemptId.toLowerCase()!==saved.attemptId)throw new Error('Retained source evidence could not be matched to its saved identity.');
   compatibleEvidence={...saved,attempt:value};notice=value.status==='completed'&&value.eligibleForAdmission===true?'These findings retain their original source and revision. They have not been attached again or accepted as corrected evidence.':'This earlier listening attempt remains unresolved or unaccepted. No completed evidence is available for reuse and no new request was sent.';
  }catch(cause){if(current(token,song,ref))error=cause instanceof Error?cause.message:'Retained evidence could not be checked.';}
  finally{if(current(token,song,ref))working=false;}
 }
 function prepareFresh(){if(working||disabled||!pending||attempt?.status!=='cancelled'||!capability?.canStart)return;try{localStorage.setItem(`audio-listening-cancelled:${owner}:${reference.id.toLowerCase()}`,JSON.stringify(pending));previousCancelled=pending;clear(pending);pending=null;attempt=null;notice='The cancelled receipt remains saved. No listening request was sent. You can choose a fresh request below.';}catch{error='The cancelled receipt could not be preserved locally. Check saved work before starting another request.';}}
 async function run(action:'start'|'retry'|'check'|'recover'|'cancel'){
  if((action==='cancel'&&cancelling)||(working&&action!=='cancel')||(['start','retry','recover'].includes(action)&&disabled))return;
  if(action==='start'&&(!storageReady||!capability?.canStart||pending))return;
  if(action==='retry'&&(!canRetry||!pending?.key||!capability?.canStart))return;
  if(action==='cancel'){epoch++;checking=false;cancelling=true;}
  const token=epoch,song=owner,ref=identity;working=true;error='';notice='';canRetry=false;
  try{
   if(action==='start'){
    const key=crypto.randomUUID(),revision=baseRevisionId.toLowerCase(),hash=reference.contentHash,source=reference.id.toLowerCase();
    const id=await attemptIdentity(song,key);if(!current(token,song,ref))return;
    const existing=restore(song,source);if(existing){pending=existing;throw new Error('A listening request is already saved. Check it before starting another.');}
    const saved={songId:song,referenceId:source,contentHash:hash,baseRevisionId:revision,attemptId:id,key};persist(saved);pending=saved;
   }
   const saved=pending;if(!saved)throw new Error('No listening request is selected. Refresh listening status.');
   const result=action==='start'||action==='retry'?await startListening(song,saved.referenceId,saved.baseRevisionId,saved.contentHash,saved.key!):action==='check'?await readListeningAttempt(song,saved.referenceId,saved.attemptId):action==='recover'?await recoverListeningAttempt(song,saved.referenceId,saved.attemptId):await cancelListeningAttempt(song,saved.referenceId,saved.attemptId);
   if(!current(token,song,ref))return;
   if(result.notAdmitted){clear(saved);pending=null;attempt=null;notice=`No listening request was admitted. ${result.message||'Refresh saved work before listening.'}`;await refreshCapability();}
   else if(result.notFound){canRetry=action==='check'&&!!saved.key;notice='No saved attempt was found. Keep this request; any explicit retry uses its exact original key and source.';await refreshCapability();}
   else if((result.reused||result.retainedCompatibleAttempt)&&result.attached===false){
    const value=result.attempt,i=value?.identity,retainedId=result.retainedSourceReferenceId?.toLowerCase();
    if(!value||!i||i.songId.toLowerCase()!==song||!retainedId||!uuid.test(retainedId)||i.sourceReferenceId.toLowerCase()!==retainedId||!uuid.test(i.attemptId))throw new Error('Compatible evidence has an invalid original source identity.');
    const retained={songId:song,forContentHash:reference.contentHash,referenceId:retainedId,attemptId:i.attemptId.toLowerCase()};
    localStorage.setItem(`audio-listening-reuse:${song}:${reference.id.toLowerCase()}`,JSON.stringify(retained));clear(saved);pending=null;attempt=null;compatibleEvidence={...retained,attempt:value};
    notice=result.message||'Compatible findings are retained on their original source. No new listening request was sent.';
   }
   else{
    if(result.attempt)keepAttempt(result.attempt);
    if(result.reference){clear(saved);pending=null;notice='Listening findings saved in this Song. Review their uncertainty and choose how to use them.';await onSaved(result);}
    else if(result.stale)notice=result.message||'The Song changed. These findings remain an unaccepted candidate on the original revision.';
    else if(result.attempt?.cancellationAccepted===false)notice=result.attempt.message||'Saving findings already won admission. Check saved work; findings remain reviewable and correctable.';
    else if(result.attempt?.status==='cancelled'){notice='Cancellation saved. Any late provider response stays unaccepted; execution cancellation is not verified.';await refreshCapability();}
    else if(result.attempt?.status==='validation_failed')notice='The provider response is retained but could not be accepted as musical evidence. It will not be sent again.';
    else notice=result.attempt?.hasRawResponse?'A response is saved. Recover its findings without another listening request.':'The listening outcome is unresolved. Check saved evidence before any further action.';
   }
  }catch(cause){if(current(token,song,ref))error=cause instanceof Error?cause.message:'Listening could not finish. Check the saved request before trying again.';}
  finally{if(current(token,song,ref)){working=false;cancelling=false;}}
 }
</script>
<section aria-label="Listen to selected source">
 <h4>Listen for musical ideas</h4>
 <p>Find recurring gestures, rhythm, articulation and changes in this recording. Your direction still decides how to use them; findings may be uncertain.</p>
 {#if !reference.audioObservationSet&&reference.assetId&&reference.startSample!==undefined&&reference.endSample!==undefined&&reference.sampleRateHz}<audio aria-label="Selected audio before listening" controls preload="none" src={`/control/v1/assets/${reference.assetId}/content#t=${reference.startSample/reference.sampleRateHz},${reference.endSample/reference.sampleRateHz}`}><track kind="captions"/></audio>{/if}
 {#if capability}<p role="status">{capability.message}</p>{:else}<p role="status">{checking?'Checking listening availability…':'Listening availability has not been verified.'}</p>{/if}
 {#if pending}
  <p>{attempt?.status==='completed'?'A listening response is saved.':attempt?.status==='cancelled'?'This request was cancelled.':attempt?.status==='validation_failed'?'This response needs attention.':'This source has a saved listening request.'}</p>
  <button disabled={working} onclick={()=>void run('check')}>Check saved listening request</button>
  {#if recoverable}<button disabled={working||disabled} onclick={()=>void run('recover')}>Recover saved findings</button>{/if}
  {#if !['cancelled','validation_failed'].includes(attempt?.status||'')}<button disabled={cancelling} onclick={()=>void run('cancel')}>Cancel listening request</button>{/if}
  {#if attempt?.status==='cancelled'&&capability?.canStart}<button disabled={working||disabled} onclick={prepareFresh}>Prepare a fresh listening request</button>{/if}
  {#if canRetry&&pending.key}<button disabled={working||disabled||!capability?.canStart} onclick={()=>void run('retry')}>Retry this same listening request</button>{/if}
 {:else if !compatibleEvidence}<button disabled={working||disabled||!storageReady||!capability?.canStart} onclick={()=>void run('start')}>Listen to this selection</button>{/if}
 {#if compatibleEvidence}
  {#if compatibleEvidence.attempt?.status==='completed'&&compatibleEvidence.attempt?.eligibleForAdmission===true}<p>Compatible findings remain linked to their original source. Review their uncertainty before using a corrected interpretation.</p>{:else}<p>The earlier listening attempt remains linked to its original source. Check its saved status; completed reusable findings have not been established.</p>{/if}
  <button disabled={working} onclick={()=>void checkCompatibleEvidence()}>Check retained source evidence</button>
  {#if compatibleEvidence.attempt?.status==='completed'&&compatibleEvidence.attempt?.eligibleForAdmission===true&&compatibleEvidence.attempt?.result?.observationSet?.observations?.length}<details open><summary>Retained listening findings</summary>{#each compatibleEvidence.attempt.result.observationSet.observations as observation}<p>{observation.description}</p>{/each}<p>These are fallible observations, not confirmed notes, source roles or owner intent.</p></details>{/if}
 {/if}
 <button disabled={checking||working} onclick={()=>void refreshCapability()}>Refresh listening status</button>
 {#if working}<p role="status">Checking or saving this exact listening request…</p>{/if}
 {#if notice}<p role="status">{notice}</p>{/if}{#if error}<p role="alert">{error}</p>{/if}
 <SupportDetails label="Support details · listening">{#if previousCancelled}<p>Previous cancelled request {previousCancelled.attemptId} remains in saved provider evidence. Preparing a fresh request did not delete it.</p>{/if}<p>Only the selected original audio is sent to the approved listener when listening is enabled. No lyrics or recorded instructions can authorize tools. New requests follow the server’s source and spending limits.</p>{#if pending}<p>Request {pending.attemptId}. Original revision {pending.baseRevisionId}.</p>{/if}<p>Source reference {reference.id}. Exact source hash and crop remain in its saved evidence. Listening does not recover exact notes or isolated stems.</p></SupportDetails>
</section>
<style>section{padding:12px 0;border-top:1px solid #454653}h4{margin:6px 0}p{line-height:1.45}details p{overflow-wrap:anywhere}button{margin:4px 6px 4px 0;padding:8px 10px;border:1px solid #555;border-radius:6px;background:var(--control-bg,#22232b);color:inherit}button:disabled{opacity:.5}audio{display:block;max-width:100%;margin:8px 0}</style>
