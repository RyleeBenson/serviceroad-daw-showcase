import {sourceTimedPerformanceChoices} from './source-timed-performance.mjs';
import {assignSongPerformer} from './assign-song-performer.mjs';
import {HttpError,requireUuid} from './domain.mjs';
import {performanceRequestHash,requirePerformanceKey} from './performance-request.mjs';
import {preparePartPerformance} from './prepare-part-performance.mjs';
import {publicPerformanceCatalog,resolveSongPerformanceCatalog,readPerformanceWorkerStatus} from './performance-catalog.mjs';
import {applyPartPerformance} from './apply-part-performance.mjs';

/** Existing authenticated control router supplies trusted repositories/catalog. */
export async function dispatchPartPerformanceRoute({method,pathname,body,idempotencyKey},repository,catalog,notify=()=>{}){
 if(pathname==='/v1/performers'&&method==='GET'){const installed=typeof catalog==='function'?await catalog():catalog;return {status:200,body:{...publicPerformanceCatalog(installed),sourceWorker:await readPerformanceWorkerStatus(installed)}};}
 const timing=pathname.match(/^\/v1\/songs\/([^/]+)\/performances\/timing-choices$/);
 if(timing&&method==='GET'){
  const songId=requireUuid(timing[1],'songId');
  if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
  const plan=await repository.getSongPlan(songId);
  if(!plan?.currentRevision)throw new HttpError(409,'song_plan_not_created','The saved Song Plan is unavailable.');
  return {status:200,body:{revisionId:plan.currentRevision.id,choices:await sourceTimedPerformanceChoices({songId,revision:plan.currentRevision,repository})}};
 }
 const assignment=pathname.match(/^\/v1\/songs\/([^/]+)\/performer-assignments$/);
 if(assignment&&method==='POST'){
  const songId=requireUuid(assignment[1],'songId');
  if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
  const installed=typeof catalog==='function'?await catalog():catalog;
  return {status:200,body:await assignSongPerformer({songId,input:body,repository,profiles:(await resolveSongPerformanceCatalog({songId,catalog:installed,profileIds:[body?.profileId],repository})).profiles})};
 }
 const match=pathname.match(/^\/v1\/songs\/([^/]+)\/performances(?:\/([^/]+)(?:\/(cancel|apply|recover))?)?$/);
 if(!match)return null;
 const songId=requireUuid(match[1],'songId');
 if(!await repository.getSong(songId))throw new HttpError(404,'not_found','Song was not found.');
 if(match[2]){
  const id=requireUuid(match[2],'performanceId');
  if(match[3]==='apply'&&method==='POST')return {status:200,body:await applyPartPerformance({songId,performanceId:id,input:body,repository})};
  if(match[3]==='recover'&&method==='POST'){
   if(body&&Object.keys(body).length)throw new HttpError(400,'invalid_performance_request','Recovery accepts no input changes.');
   const job=await repository.getPartPerformance(songId,id);if(!job)throw new HttpError(404,'not_found','Performance was not found.');
   if(job.status==='completed')return {status:200,body:{performance:job,recoveryRequested:false}};
   if(!['interrupted','failed'].includes(job.status))throw new HttpError(409,'performance_recovery_ineligible','Only interrupted or failed recordings can be recovered.');
   const activeCatalog=typeof catalog==='function'?await catalog():catalog;
   if(!activeCatalog.enabled)throw new HttpError(503,'performer_dispatch_disabled','The sampled worker is not enabled on this runtime.');
   const requested=await repository.requestPartPerformanceRecovery(songId,id);
   if(!requested.requested)return {status:200,body:{performance:requested.job,recoveryRequested:false}};
   const accepted=notify();
   if(accepted===false)throw new HttpError(503,'performance_recovery_unavailable','The recovery wake could not be scheduled.');
   return {status:202,body:{performance:requested.job,recoveryRequested:true}};
  }
  if(match[3]==='cancel'&&method==='POST'){
   if(body&&Object.keys(body).length)throw new HttpError(400,'invalid_performance_request','Cancellation accepts no input changes.');
   const job=await repository.cancelPartPerformance(songId,id);if(!job)throw new HttpError(404,'not_found','Performance was not found.');
   return {status:200,body:{performance:job}};
  }
  if(!match[3]&&method==='GET'){
   const job=await repository.getPartPerformance(songId,id);if(!job)throw new HttpError(404,'not_found','Performance was not found.');
   return {status:200,body:{performance:job}};
  }
  return null;
 }
 if(method==='GET')return {status:200,body:{performances:await repository.listPartPerformances(songId)}};
 if(method!=='POST')return null;
 const publicHash=performanceRequestHash(songId,body);requirePerformanceKey(idempotencyKey);
 const existing=await repository.findPartPerformanceByKey(songId,idempotencyKey);
 if(existing){if(existing.publicRequestSha256!==publicHash)throw new HttpError(409,'idempotency_conflict','This request key belongs to different performance input.');if(existing.job.status==='queued')notify();return {status:200,body:{performance:existing.job,reused:true}};}
 const activeCatalog=typeof catalog==='function'?await catalog():catalog;
 if(!activeCatalog.enabled)throw new HttpError(503,'performer_dispatch_disabled','Sampled performance dispatch is not enabled on this runtime.');
 const prepared=await preparePartPerformance({songId,input:body,repository,catalog:activeCatalog,profiles:activeCatalog.profiles});
 let result;
 try{result=await repository.enqueuePartPerformance({prepared,idempotencyKey});}
 finally{try{notify();}catch{ /* A persisted queue is recovered by worker/API startup. */ }}
 return {status:result.reused?200:202,body:{performance:result.job,reused:result.reused}};
}
