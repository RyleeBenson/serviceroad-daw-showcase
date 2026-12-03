import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
const fail=message=>{throw new HttpError(409,'source_development_observation_changed',message);};
const lazy=(file,name)=>async(...args)=>(await import(file))[name](...args);
const list=lazy('./source-development-observation-index.mjs','listSourceDevelopmentObservations');
const observe=lazy('./source-development-service.mjs','observeSourceDevelopment');
const finalize=lazy('./source-development-service.mjs','startSourceDevelopment');
async function readParent(songId,actionId){return (await import('./audio-plan-store.mjs')).configuredAudioPlanStore().find(songId,actionId);}
function exactParent(index,parent){
 const {sha256,...body}=index??{};
 if(index?.version!=='source-development-observation-v1'||sha256!==hash(body))fail('The durable native observation index changed.');
 for(const key of ['songId','parentActionId','childActionId','jobId','attemptId'])requireUuid(index[key],`observation.${key}`);
 const step=parent?.plan?.steps.find(item=>item.id===index.stepId),saved=parent?.steps?.[index.stepId],work=saved?.music?.sourceDevelopment;
 if(!parent||parent.id!==index.parentActionId||parent.songId!==index.songId||parent.immutableSha256!==index.parentImmutableSha256||hash(parent.immutable)!==index.parentImmutableSha256
  ||parent.action.id!==index.parentActionId||parent.action.songId!==index.songId||parent.actionSha256!==hash(parent.action)
  ||parent.planSha256!==hash(parent.plan)||step?.operation.kind!=='source_developed_recording'||saved?.action?.id!==index.childActionId||saved.actionSha256!==hash(saved.action)
  ||saved.action.audioPlanParentId!==parent.id||saved.action.audioPlanStepId!==index.stepId||work?.stepSha256!==hash(step)||saved.music.sourceDevelopmentSha256!==hash(work)
  ||work.nativeAttempt?.attemptId!==index.attemptId||work.nativeAttempt.jobId!==index.jobId||work.nativeRequestSha256!==index.nativeWireSha256
  ||work.sourceUseDispatchSha256!==index.sourceUseDispatchSha256)fail('The cleanup index does not bind the exact retained owner, native child and immutable request.');
 if(work.nativeAttempt.status==='terminal'){
  const accounting=work.nativeAttempt.terminalAccounting;
  if(accounting?.version!=='source-development-terminal-accounting-v1'||accounting.nativeWireSha256!==index.nativeWireSha256||accounting.sourceUseDispatchSha256!==index.sourceUseDispatchSha256||accounting.ownSharedSlotReleased!==true||accounting.settlement?.state!=='settled'||!Number.isSafeInteger(accounting.settlement.settledNanoUsd)||accounting.settlement.settledNanoUsd<0||!/^[a-f0-9]{64}$/.test(accounting.settlement.settlementEvidenceSha256??''))fail('A native observation cannot close without confirmed exact terminal accounting.');
 }
 return {step,saved,work};
}
/** Existing-supervisor cleanup only: no owner Continue, new stage, preparation,
 * financial reservation, Start, result import or musical-root change. Discovery
 * survives terminal parent notices, worker restart and disabled provider flags. */
export async function reconcileSourceDevelopmentObservations({cursor=null,limit=16}={},dependencies={}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>16)throw new TypeError('Native observation is bounded to 16 retained attempts per page.');
 const deps={list,readParent,observe,finalize,...dependencies},page=await deps.list({cursor,limit});
 if(!page||!Array.isArray(page.items)||page.items.length>limit)fail('The native observation page exceeded its bound.');
 let pending=false;const errors=[];let reconciled=0;
 for(const index of page.items){
  try{
   const parent=await deps.readParent(index.songId,index.parentActionId),{saved,work}=exactParent(index,parent);
   if(work.nativeAttempt.status==='terminal')continue;
   const input={action:saved.action,parentAction:parent.action,stepId:index.stepId};
   const state=await deps.observe({...input,accountingOnly:true},dependencies.serviceOptions??{});
   if(state.requiresFinalization===true){
    await deps.finalize({...input,finalizeOnly:true,accountingOnly:true},dependencies.serviceOptions??{});
    const after=await deps.readParent(index.songId,index.parentActionId),retained=exactParent(index,after);
    if(retained.work.nativeAttempt.status==='terminal'){reconciled++;continue;}
   }
   pending=true; // Missing, running, unknown and unconfirmed accounting never close a watch.
  }catch(error){pending=true;errors.push({code:typeof error.code==='string'&&/^[A-Za-z0-9_]{1,100}$/.test(error.code)?error.code:'source_development_observation_unavailable',songId:index?.songId??null,actionId:index?.parentActionId??null});}
 }
 return {cursor:page.nextCursor??null,pending,reconciled,errors};
}
