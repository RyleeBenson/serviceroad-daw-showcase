import {mkdir,readFile,writeFile,rm,stat,rename} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {newId} from './domain.mjs';

const defaultRoot=path.resolve(fileURLToPath(new URL('../work/phase-a-provider-slot/',import.meta.url)));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}};
const validOwner=owner=>owner&&typeof owner.identity==='string'&&Number.isInteger(owner.pid)&&owner.pid>0;
const poolOwnerKind='phase-a-provider-pool-v2';
const admissionVersion=1;
const defaultMinStartIntervalMs=65_000;
const maxCooldownMs=24*60*60*1000;

async function writeJsonAtomic(file,value){
  const temporary=`${file}.${newId()}.tmp`;
  try{
    await writeFile(temporary,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
    await rename(temporary,file);
  }catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}
}
async function readJson(file){
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function claimRecovery(directory){
  await mkdir(directory,{mode:0o700});
  const identity=newId(),temporary=path.join(directory,identity+'.tmp');
  try{
    await writeFile(temporary,JSON.stringify({identity,pid:process.pid,createdAt:Date.now()}),{flag:'wx',mode:0o600,flush:true});
    await rename(temporary,path.join(directory,'owner.json'));
    return identity;
  }catch(error){await rm(directory,{recursive:true,force:true}).catch(()=>{});throw error;}
}
async function releaseRecovery(directory,identity){
  try{const owner=await readJson(path.join(directory,'owner.json'));if(owner?.identity===identity)await rm(directory,{recursive:true});}
  catch(error){if(error.code!=='ENOENT')throw error;}
}
async function reclaimAbandonedRecovery(directory,isAlive){
  let directoryStat;
  try{directoryStat=await stat(directory);}catch(error){if(error.code==='ENOENT')return false;throw error;}
  let owner=null;
  try{owner=await readJson(path.join(directory,'owner.json'));}
  catch(error){if(!(error instanceof SyntaxError))throw error;}
  if(validOwner(owner)){if(isAlive(owner.pid))return false;}
  else if(Date.now()-directoryStat.mtimeMs<=10_000)return false;
  const abandoned=`${directory}.abandoned-${newId()}`;
  try{await rename(directory,abandoned);}catch(error){if(error.code==='ENOENT'||error.code==='EEXIST')return false;throw error;}
  await rm(abandoned,{recursive:true,force:true});
  return true;
}

/** Short filesystem mutex used only while updating shared admission state. */
async function acquireDirectoryLock(directory,{signal,wait,isAlive}={}){
  await mkdir(path.dirname(directory),{recursive:true,mode:0o700});
  const identity=newId();
  for(;;){
    signal?.throwIfAborted();
    let created=false;
    try{
      await mkdir(directory,{mode:0o700});
      created=true;
      await writeJsonAtomic(path.join(directory,'owner.json'),{identity,pid:process.pid,createdAt:Date.now(),kind:'phase-a-admission-lock'});
      let released=false;
      return async()=>{
        if(released)return;
        released=true;
        const owner=await readJson(path.join(directory,'owner.json'));
        if(owner?.identity===identity)await rm(directory,{recursive:true,force:true});
      };
    }catch(error){
      if(created)await rm(directory,{recursive:true,force:true}).catch(()=>{});
      if(error.code!=='EEXIST')throw error;
      const recoveryDirectory=`${directory}.recovery`;
      let recoveryIdentity=null,reclaimedRecovery=false;
      try{
        recoveryIdentity=await claimRecovery(recoveryDirectory);
        let owner=null;
        try{owner=await readJson(path.join(directory,'owner.json'));}
        catch(readError){if(!(readError instanceof SyntaxError))throw readError;}
        if(validOwner(owner)){
          if(!isAlive(owner.pid)){await rm(directory,{recursive:true,force:true});continue;}
        }else{
          try{if(Date.now()-(await stat(directory)).mtimeMs>10_000){await rm(directory,{recursive:true,force:true});continue;}}
          catch(statError){if(statError.code!=='ENOENT')throw statError;}
        }
      }catch(recoveryError){
        if(recoveryError.code!=='EEXIST')throw recoveryError;
        reclaimedRecovery=await reclaimAbandonedRecovery(recoveryDirectory,isAlive);
      }finally{if(recoveryIdentity)await releaseRecovery(recoveryDirectory,recoveryIdentity);}
      if(reclaimedRecovery)continue;
      await wait(1000);
    }
  }
}

function defaultMaxInFlight(){
  const requested=Number(process.env.PHASE_A_PROVIDER_MAX_IN_FLIGHT??1);
  return Number.isInteger(requested)?Math.max(1,Math.min(2,requested)):1;
}
function normalizeMaxInFlight(value){
  const requested=Number(value);
  return Number.isInteger(requested)?Math.max(1,Math.min(2,requested)):1;
}
function initialState(){return{version:admissionVersion,poolIdentity:null,lastStartAt:0,lastDispatchAt:0,cooldownUntil:0,dispatchReservation:null,leases:[]};}
function validState(state){
  return state&&state.version===admissionVersion&&Array.isArray(state.leases)&&
    Number.isFinite(state.lastStartAt)&&Number.isFinite(state.lastDispatchAt??0)&&Number.isFinite(state.cooldownUntil)&&
    (state.poolIdentity===null||typeof state.poolIdentity==='string')&&
    (!state.leases.length||typeof state.poolIdentity==='string')&&
    (state.dispatchReservation===undefined||state.dispatchReservation===null||(
      typeof state.dispatchReservation.identity==='string'&&Number.isInteger(state.dispatchReservation.pid)&&
      typeof state.dispatchReservation.leaseIdentity==='string'&&Number.isFinite(state.dispatchReservation.reservedAt)
    ))&&
    state.leases.every(lease=>lease&&typeof lease.identity==='string'&&Number.isInteger(lease.pid)&&Number.isFinite(lease.admittedAt));
}
function normalizedHeader(headers,name){
  if(!headers)return null;
  const value=headers[name]??headers[name.toLowerCase()]??null;
  if(value===null||value===undefined)return null;
  const text=String(value).trim();return text===''?null:text;
}
function boundedMs(value,unit='seconds',nowTimestamp=Date.now()){
  if(value===null||value===undefined)return null;
  const text=String(value).trim();
  let milliseconds=null;
  const explicit=text.match(/^([0-9]+(?:\.[0-9]+)?)\s*(ms|s|sec|seconds?|m|min|minutes?)$/i);
  if(explicit){
    const amount=Number(explicit[1]),suffix=explicit[2].toLowerCase();
    milliseconds=amount*(suffix==='ms'?1:['m','min','minute','minutes'].includes(suffix)?60_000:1000);
  }else if(/^\d+(?:\.\d+)?$/.test(text))milliseconds=Number(text)*(unit==='milliseconds'?1:1000);
  else if(unit==='http-date'){
    const timestamp=Date.parse(text);if(Number.isFinite(timestamp))milliseconds=timestamp-nowTimestamp;
  }
  if(!Number.isFinite(milliseconds)||milliseconds<=0)return null;
  return Math.min(maxCooldownMs,Math.ceil(milliseconds));
}
function feedbackCooldownMs(feedback,nowTimestamp=Date.now()){
  if(!feedback)return null;
  const headers=feedback.rateLimitHeaders||feedback.headers||{};
  const status=Number(feedback.status??feedback.httpStatus);
  const candidates=[];
  for(const ms of [
    boundedMs(normalizedHeader(headers,'retry-after-ms'),'milliseconds',nowTimestamp),
    boundedMs(feedback.retryAfter??normalizedHeader(headers,'retry-after'),'http-date',nowTimestamp)??boundedMs(feedback.retryAfter??normalizedHeader(headers,'retry-after'),'seconds',nowTimestamp)
  ])if(ms!==null)candidates.push(ms);
  const remainingTokens=Number(normalizedHeader(headers,'x-ratelimit-remaining-tokens'));
  const remainingRequests=Number(normalizedHeader(headers,'x-ratelimit-remaining-requests'));
  if(status===429||remainingTokens===0){const ms=boundedMs(normalizedHeader(headers,'x-ratelimit-reset-tokens'),'seconds',nowTimestamp);if(ms!==null)candidates.push(ms);}
  if(status===429||remainingRequests===0){const ms=boundedMs(normalizedHeader(headers,'x-ratelimit-reset-requests'),'seconds',nowTimestamp);if(ms!==null)candidates.push(ms);}
  if(status===429&&!candidates.length)return defaultMinStartIntervalMs;
  return candidates.length?Math.max(...candidates):null;
}

async function inspectLegacyOwner(rootDirectory,{isAlive,wait}={}){
  let rootStat;
  try{rootStat=await stat(rootDirectory);}catch(error){if(error.code==='ENOENT')return{kind:'missing'};throw error;}
  let owner=null;
  try{owner=await readJson(path.join(rootDirectory,'owner.json'));}
  catch(error){if(!(error instanceof SyntaxError))throw error;}
  if(owner?.kind===poolOwnerKind)return{kind:'pool',owner};
  if(validOwner(owner)&&isAlive(owner.pid))return{kind:'legacy-live',owner};
  if(!validOwner(owner)&&Date.now()-rootStat.mtimeMs<=10_000)return{kind:'owner-incomplete'};

  const recoveryDirectory=`${rootDirectory}.recovery`;
  let recoveryIdentity=null,reclaimedRecovery=false;
  try{
    recoveryIdentity=await claimRecovery(recoveryDirectory);
    let current=null;
    try{current=await readJson(path.join(rootDirectory,'owner.json'));}
    catch(error){if(!(error instanceof SyntaxError))throw error;}
    if(current?.kind===poolOwnerKind)return{kind:'pool',owner:current};
    if(validOwner(current)){
      if(isAlive(current.pid))return{kind:'legacy-live',owner:current};
    }else{
      let currentStat;
      try{currentStat=await stat(rootDirectory);}catch(error){if(error.code==='ENOENT')return{kind:'missing'};throw error;}
      if(Date.now()-currentStat.mtimeMs<=10_000)return{kind:'owner-incomplete'};
    }
    await rm(rootDirectory,{recursive:true,force:true});
    return{kind:'missing'};
  }catch(error){
    if(error.code!=='EEXIST')throw error;
    reclaimedRecovery=await reclaimAbandonedRecovery(recoveryDirectory,isAlive);
  }finally{if(recoveryIdentity)await releaseRecovery(recoveryDirectory,recoveryIdentity);}
  if(reclaimedRecovery)return inspectLegacyOwner(rootDirectory,{isAlive,wait});
  return{kind:'legacy-recovery-busy'};
}

async function writePoolOwner(rootDirectory,identity,pid){
  let created=false;
  try{await mkdir(rootDirectory,{mode:0o700});created=true;}
  catch(error){if(error.code!=='EEXIST')throw error;}
  const ownerPath=path.join(rootDirectory,'owner.json');
  const current=await readJson(ownerPath);
  if(!created&&(!current||current.kind!==poolOwnerKind||current.identity!==identity))return false;
  if(!created&&current.pid===pid)return true;
  await writeJsonAtomic(ownerPath,{identity,pid,createdAt:Date.now(),kind:poolOwnerKind});
  return true;
}
async function removePoolOwner(rootDirectory,identity){
  const owner=await readJson(path.join(rootDirectory,'owner.json'));
  if(owner?.kind===poolOwnerKind&&owner.identity===identity)await rm(rootDirectory,{recursive:true,force:true});
}
async function readPoolState(statePath,rootDirectory,isAlive){
  const stored=await readJson(statePath);
  if(stored===null){
    const owner=await readJson(path.join(rootDirectory,'owner.json'));
    if(owner?.kind===poolOwnerKind&&isAlive(owner.pid))throw new Error('Phase A provider admission state is missing while its pool owner is live; refusing to admit a request.');
    return initialState();
  }
  if(!validState(stored))throw new Error('Phase A provider admission state is invalid; refusing to admit a request.');
  stored.dispatchReservation??=null;
  return stored;
}
function liveLeases(state,isAlive){
  const live=state.leases.filter(lease=>isAlive(lease.pid));
  const changed=live.length!==state.leases.length;
  state.leases=live;
  if(state.dispatchReservation&&!live.some(lease=>lease.identity===state.dispatchReservation.leaseIdentity)){
    state.dispatchReservation=null;
  }
  return changed;
}
async function waitForControl(wait,ms){await wait(Math.max(1,Math.min(1000,Math.ceil(ms))));}

/**
 * Shared filesystem admission for Phase A provider calls. The durable pool defaults to one active
 * request. Set PHASE_A_PROVIDER_MAX_IN_FLIGHT=2 in every caller only after legacy clients retire.
 * Every admission is spaced at least 65 seconds; response feedback can extend the shared cooldown.
 */
export async function acquirePhaseAProviderSlot({
  rootDirectory=defaultRoot,
  signal,
  wait=pause,
  isAlive:checkAlive=alive,
  maxInFlight=defaultMaxInFlight(),
  minStartIntervalMs=defaultMinStartIntervalMs,
  now=Date.now
}={}){
  rootDirectory=path.resolve(rootDirectory);
  const stateDirectory=`${rootDirectory}.pool`;
  const statePath=path.join(stateDirectory,'state.json');
  const stateLockDirectory=`${rootDirectory}.pool-lock`;
  const limit=normalizeMaxInFlight(maxInFlight);
  const interval=Math.max(0,Number.isFinite(Number(minStartIntervalMs))?Number(minStartIntervalMs):defaultMinStartIntervalMs);
  const identity=newId();
  await mkdir(path.dirname(rootDirectory),{recursive:true,mode:0o700});
  await mkdir(stateDirectory,{recursive:true,mode:0o700});

  for(;;){
    signal?.throwIfAborted();
    const unlock=await acquireDirectoryLock(stateLockDirectory,{signal,wait,isAlive:checkAlive});
    let pauseFor=0,result=null;
    try{
      const state=await readPoolState(statePath,rootDirectory,checkAlive);
      const pruned=liveLeases(state,checkAlive);
      const rootOwner=await inspectLegacyOwner(rootDirectory,{isAlive:checkAlive,wait});
      if(rootOwner.kind==='legacy-live'||rootOwner.kind==='owner-incomplete'||rootOwner.kind==='legacy-recovery-busy'){
        if(pruned)await writeJsonAtomic(statePath,state);
        pauseFor=1000;
      }else{
        if(rootOwner.kind==='pool'&&state.poolIdentity&&rootOwner.owner.identity!==state.poolIdentity){
          throw new Error('Phase A provider pool owner does not match admission state; refusing to admit a request.');
        }
        if(!state.leases.length&&rootOwner.kind==='pool'){
          await removePoolOwner(rootDirectory,rootOwner.owner.identity);
          state.poolIdentity=null;
        }
        if(state.leases.length&&(rootOwner.kind==='missing'||(rootOwner.kind==='pool'&&!checkAlive(rootOwner.owner.pid)))){
          if(!state.poolIdentity)state.poolIdentity=rootOwner.kind==='pool'?rootOwner.owner.identity:newId();
          const markerPid=state.leases.find(entry=>checkAlive(entry.pid))?.pid;
          if(!markerPid||!await writePoolOwner(rootDirectory,state.poolIdentity,markerPid))pauseFor=1000;
          else await writeJsonAtomic(statePath,state);
        }
        const current=now();
        const nextStart=Math.max(state.lastStartAt+interval,state.cooldownUntil);
        if(!pauseFor&&state.leases.length>=limit)pauseFor=1000;
        else if(!pauseFor&&current<nextStart)pauseFor=nextStart-current;
        else if(!pauseFor){
          if(!state.poolIdentity)state.poolIdentity=newId();
          // Keep the old single-flight lock path occupied as a compatibility barrier while pool
          // requests are active. A legacy caller that wins the mkdir race is never overwritten.
          const markerReady=rootOwner.kind==='pool'||await writePoolOwner(rootDirectory,state.poolIdentity,process.pid);
          if(!markerReady)pauseFor=1000;
          else{
            const lease={identity,pid:process.pid,admittedAt:current,dispatchedAt:null};
            state.leases.push(lease);
            state.lastStartAt=current;
            await writeJsonAtomic(statePath,state);
            const markerPid=state.leases.find(entry=>checkAlive(entry.pid))?.pid||process.pid;
            if(!await writePoolOwner(rootDirectory,state.poolIdentity,markerPid))throw new Error('Phase A provider pool marker was replaced during admission.');
            result=makeRelease({rootDirectory,statePath,stateLockDirectory,identity,poolIdentity:state.poolIdentity,signal,wait,isAlive:checkAlive,now,interval});
          }
        }
        if(pruned&&!result)await writeJsonAtomic(statePath,state);
      }
    }finally{await unlock();}
    if(result)return result;
    await waitForControl(wait,pauseFor||1000);
  }
}

function makeRelease({rootDirectory,statePath,stateLockDirectory,identity,poolIdentity,signal,wait,isAlive,now,interval}){
  let released=false,dispatchConfirmed=false,releasePromise=null;
  async function mutateState({feedback=null,release=false,reserveDispatch=false,confirmDispatch=false}={}){
    const unlock=await acquireDirectoryLock(stateLockDirectory,{wait,isAlive});
    try{
      const state=await readPoolState(statePath,rootDirectory,isAlive);
      liveLeases(state,isAlive);
      const lease=state.leases.find(entry=>entry.identity===identity);
      if(!lease){if(release)return;throw new Error('Phase A provider admission lease was lost before dispatch.');}
      const feedbackMs=feedbackCooldownMs(feedback,now());
      if(feedbackMs!==null){
        const receivedAt=Number.isFinite(Number(feedback.receivedAt))?Number(feedback.receivedAt):now();
        state.cooldownUntil=Math.max(state.cooldownUntil,receivedAt+feedbackMs);
      }
      if(release&&state.dispatchReservation?.leaseIdentity===identity)state.dispatchReservation=null;
      if(reserveDispatch&&!lease.dispatchedAt){
        if(state.dispatchReservation&&state.dispatchReservation.leaseIdentity!==identity){
          await writeJsonAtomic(statePath,state);
          return{waitMs:1000};
        }
        const gateUntil=Math.max((state.lastDispatchAt||0)+interval,state.cooldownUntil);
        if(now()<gateUntil){
          await writeJsonAtomic(statePath,state);
          return{waitMs:gateUntil-now()};
        }
        state.dispatchReservation={identity:newId(),leaseIdentity:identity,pid:process.pid,reservedAt:now()};
      }
      if(confirmDispatch&&!lease.dispatchedAt){
        if(state.dispatchReservation?.leaseIdentity!==identity)throw new Error('Phase A provider dispatch reservation was lost before dispatch.');
        const gateUntil=Math.max((state.lastDispatchAt||0)+interval,state.cooldownUntil);
        if(now()<gateUntil){
          await writeJsonAtomic(statePath,state);
          return{waitMs:gateUntil-now()};
        }
        lease.dispatchedAt=now();
        state.lastStartAt=lease.dispatchedAt;
        state.lastDispatchAt=lease.dispatchedAt;
        state.dispatchReservation=null;
        dispatchConfirmed=true;
      }
      if(release){
        state.leases=state.leases.filter(entry=>entry.identity!==identity);
      }
      await writeJsonAtomic(statePath,state);
      if(state.leases.length){
        const markerPid=state.leases.find(entry=>isAlive(entry.pid))?.pid;
        if(markerPid)await writePoolOwner(rootDirectory,poolIdentity,markerPid);
      }else{
        await removePoolOwner(rootDirectory,poolIdentity);
        state.poolIdentity=null;
        await writeJsonAtomic(statePath,state);
      }
      return null;
    }finally{await unlock();}
  }
  const release=async feedback=>{
    if(released)return;
    if(releasePromise)return releasePromise;
    releasePromise=(async()=>{
      await mutateState({feedback,release:true});
      released=true;
    })();
    try{await releasePromise;}finally{releasePromise=null;}
  };
  release.observeResponse=async feedback=>{
    if(!released)await mutateState({feedback});
  };
  release.reserveDispatch=async()=>{
    if(released)throw new Error('Phase A provider admission lease was already released.');
    if(dispatchConfirmed)return;
    for(;;){
      signal?.throwIfAborted();
      const result=await mutateState({reserveDispatch:true});
      if(!result?.waitMs)return;
      await waitForControl(wait,result.waitMs);
    }
  };
  release.markDispatched=async({beforeDispatch=null}={})=>{
    if(released)throw new Error('Phase A provider admission lease was already released.');
    if(dispatchConfirmed)return;
    for(;;){
      signal?.throwIfAborted();
      const reservation=await mutateState({reserveDispatch:true});
      if(reservation?.waitMs){await waitForControl(wait,reservation.waitMs);continue;}
      if(beforeDispatch)await beforeDispatch();
      signal?.throwIfAborted();
      const result=await mutateState({confirmDispatch:true});
      if(!result?.waitMs)return;
      await waitForControl(wait,result.waitMs);
    }
  };
  release.markDispatched.supportsFinalCheck=true;
  return release;
}
