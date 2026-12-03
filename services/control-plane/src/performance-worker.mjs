import {recoverPartPerformance} from './recover-part-performance.mjs';
import {isSourceSampleProfile,resolveQueuedSourceSamplePerformance,readSourceSampleRuntime} from './performance-source-profile-runtime.mjs';
import {admitQueuedPerformance} from './song-performance.mjs';
import {hostname} from 'node:os';
import {createServer} from 'node:http';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {newId} from './domain.mjs';
import {loadPerformanceCatalog} from './performance-catalog.mjs';
import {acquirePerformanceLease,renewPerformanceLease,releasePerformanceLease,claimPartPerformance,getPartPerformance,failPartPerformance,listRecoverablePartPerformances,markPartRecoveryRequestProcessed} from './part-performance-repository.mjs';
import {performClaimedPart} from './perform-claimed-part.mjs';

/** Bounded operator diagnostics only. Never log SQL text, parameters, messages,
 * credentials, or arbitrary driver objects from a retained performance. */
export function performanceWorkerErrorFields(error){
 const code=typeof error?.code==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(error.code)?error.code:'unavailable';
 const info=error?.originalError?.info??error?.info??error;
 const number=Number.isInteger(info?.number)&&info.number>=0&&info.number<=2147483647?info.number:null;
 const line=Number.isInteger(info?.lineNumber)&&info.lineNumber>=0&&info.lineNumber<=2147483647?info.lineNumber:null;
 const procedure=typeof info?.procName==='string'&&/^[A-Za-z0-9_.#\[\]-]{1,128}$/.test(info.procName)?info.procName:null;
 return `code=${code}${number===null?'':` sql_number=${number}`}${procedure===null?'':` sql_procedure=${procedure}`}${line===null?'':` sql_line=${line}`}`;
}
export function createPerformancePump({acquire,renew,release,claimNext,readJob,fail,perform,listRecovery=async()=>[],recover,markRecoveryProcessed=async()=>{},log=console.log},{leaseMs=30000,renewMs=10000,cancelMs=2000,retryMs=3000,shutdownMs=5000,recoveryFenceMs=2000}={}){
 let running=null,requested=false,stopped=false,active=null,retryTimer,clearActiveTimers=()=>{};
 async function drain(){
  let lease,renewTimer,cancelTimer,deadline,renewing=false,checking=false,lost=false;
  clearActiveTimers=()=>{clearInterval(renewTimer);clearInterval(cancelTimer);clearTimeout(deadline);};
  const lose=()=>{lost=true;active?.abort.abort();};
  const arm=remaining=>{clearTimeout(deadline);deadline=setTimeout(lose,Math.max(1,remaining-500));};
  try{
   lease=await acquire(leaseMs);if(stopped)return;arm(lease.remainingMs);
   renewTimer=setInterval(async()=>{
    if(renewing||lost||stopped)return;renewing=true;
    try{const next=await renew(lease,leaseMs);if(!next)lose();else if(!lost&&!stopped)arm(next.remainingMs);}catch{lose();}finally{renewing=false;}
   },renewMs);
   cancelTimer=setInterval(async()=>{
    if(checking||!active||lost||stopped)return;checking=true;const current=active;
    try{const saved=await readJob(current.claim);if(!saved||!(current.recovery?['interrupted','failed']:['running']).includes(saved.status))current.abort.abort();}catch{current.abort.abort();}finally{checking=false;}
   },cancelMs);
   const reconcile=async(requestedOnly=false)=>{
    if(!recover)return;
    let batch;
    do{
     batch=await listRecovery(lease,{requestedOnly});
     for(const claim of batch){
      if(stopped||lost)break;
      const abort=new AbortController();active={claim,abort,recovery:true};
      try{const result=await recover(claim,lease,abort.signal);log(`sampled_recovery=${claim.id} state=${result.state}`);}
      catch(error){if(error.code==='performance_recovery_timeout')lose();log(`sampled_recovery_retained=${claim.id} ${performanceWorkerErrorFields(error)}`);}
      finally{active=null;let timer;try{await Promise.race([markRecoveryProcessed(claim,lease),new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Recovery marker acknowledgement timed out')),recoveryFenceMs);})]);}catch{lose();}finally{clearTimeout(timer);}}
     }
     requestedOnly=true;
    }while(batch.length===20&&!stopped&&!lost);
   };
   await reconcile(false);
   while(!stopped&&!lost){
    if(requested){requested=false;await reconcile(true);if(stopped||lost)break;}
    const claim=await claimNext(lease);
    if(!claim){if(requested)continue;break;}
    const abort=new AbortController();active={claim,abort};if(stopped||lost)abort.abort();
    try{await perform(claim,abort.signal);log(`sampled_performance_completed=${claim.id}`);}
    catch(error){
     let saved;try{saved=await readJob(claim);}catch{lose();}
     if(saved?.status==='completed')log(`sampled_performance_reconciled=${claim.id}`);
     else if(saved?.status==='running'&&!stopped&&!lost)await fail(claim,error.code??'performance_failed').catch(lose);
     log(`sampled_performance_retained=${claim.id} ${performanceWorkerErrorFields(error)}`);
    }finally{active=null;}
   }
   if(lost&&!stopped)requested=true;
  }finally{
   clearActiveTimers();lost=true;
   if(lease){let timer;await Promise.race([release(lease).catch(()=>{}),new Promise(resolve=>{timer=setTimeout(resolve,2000);})]);clearTimeout(timer);}
  }
 }
 function kick(){
  if(stopped)return false;requested=true;
  if(running||retryTimer)return true;
  requested=false;
  running=drain().catch(error=>{
   log(`sampled_worker_wake_pending=1 ${performanceWorkerErrorFields(error)}`);
   if(!stopped){requested=true;retryTimer=setTimeout(()=>{retryTimer=undefined;kick();},retryMs);retryTimer.unref?.();}
  }).finally(()=>{running=null;if(requested&&!stopped&&!retryTimer)kick();});
  return true;
 }
 return {kick,idle:()=>running??Promise.resolve(),async stop(){
  stopped=true;requested=false;clearTimeout(retryTimer);active?.abort.abort();clearActiveTimers();
  let timer;const finished=await Promise.race([(running??Promise.resolve()).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),shutdownMs);})]);clearTimeout(timer);return {finished};
 }};
}

/** Loopback wake-driven CPU worker. An empty queue holds no SQL lease or poll. */
export async function runPerformanceWorker(){
 const catalog=await loadPerformanceCatalog();
 if(!catalog.enabled){console.log('sampled_worker_disabled=1');return;}
 const workRoot=process.env.CONTROL_PERFORMANCE_WORK_ROOT,port=Number(process.env.CONTROL_PERFORMANCE_WORKER_PORT??8032);
 if(!workRoot||!path.isAbsolute(workRoot)||!Number.isInteger(port)||port<1024||port>65535)throw Error('A private staging root and valid loopback worker port are required.');
 let sourceRuntimeState={state:'unqualified',qualificationSha256:null};
 try{const runtime=await readSourceSampleRuntime(catalog);sourceRuntimeState={state:'configured_source_audition_required',qualificationSha256:null,runtimeIdentity:runtime.runtimeIdentity};}
 catch(error){sourceRuntimeState={state:'unqualified',qualificationSha256:null,code:error.code??'source_performer_runtime_unavailable'};}
 // Recovery must remain possible even when new source performance is blocked.
 // Individual queued requests are admitted again against exact retained inputs.
 const workerId=`${hostname()}:sampled:${process.pid}:${newId()}`;
 const pump=createPerformancePump({
  acquire:ms=>acquirePerformanceLease(workerId,ms),renew:renewPerformanceLease,release:releasePerformanceLease,claimNext:claimPartPerformance,
  listRecovery:listRecoverablePartPerformances,markRecoveryProcessed:markPartRecoveryRequestProcessed,recover:(claim,lease,signal)=>recoverPartPerformance({claim,lease,signal,workDir:path.join(workRoot,'recovery',claim.id,newId())}),
  readJob:claim=>getPartPerformance(claim.manifest.sourceRoot.songId,claim.id),fail:failPartPerformance,
  perform:async(claim,signal)=>{
   let profiles=catalog.profiles,runtime={pythonPath:catalog.pythonPath,assetRoot:catalog.assetRoot};
   if(isSourceSampleProfile(claim.manifest.profileId)){
    const resolved=await resolveQueuedSourceSamplePerformance({claim,catalog,signal});profiles=[resolved.profile];runtime=resolved.runtime;
   }
   admitQueuedPerformance(claim,profiles);
   return performClaimedPart({claim,runtime,workDir:path.join(workRoot,claim.id,claim.attemptId),signal});
  }
 });
 const server=createServer((request,response)=>{
  if(request.method==='GET'&&request.url==='/healthz'){response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({workerId,ready:true,mode:'supervised_single_flight_v1',sourceRuntime:sourceRuntimeState}));return;}
  if(request.method==='POST'&&request.url==='/notify'&&!request.headers['transfer-encoding']&&Number(request.headers['content-length']??0)===0){
   const accepted=pump.kick();response.writeHead(accepted?202:503,{'content-type':'application/json'});response.end(JSON.stringify({accepted}));
  }else{response.writeHead(404);response.end();}
 });
 server.requestTimeout=5000;server.headersTimeout=5000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 let closing=false;
 const stop=async()=>{if(closing)return;closing=true;process.send?.({type:'performance-not-ready'});server.close();const result=await pump.stop();server.closeAllConnections();process.exit(result.finished?0:1);};
 process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
 process.send?.({type:'performance-ready',workerId,sourceRuntime:sourceRuntimeState});
 console.log(`sampled_worker_ready=1 port=${port}`);pump.kick();
 return {server,pump};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)runPerformanceWorker().catch(error=>{console.error(error.message);process.exitCode=1;});
