import {chmod,link,mkdir,open,readFile,readdir,rename,rm,stat,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {sha256Hex,stableJson} from './domain.mjs';

const storeName='.phase-a-catalog-review-store';
const caseLeaseName='.phase-a-catalog-case-lease';
const json=value=>`${JSON.stringify(value,null,2)}\n`;
const isMissing=error=>error?.code==='ENOENT';

async function ensurePrivateDirectory(directory){
  await mkdir(directory,{recursive:true,mode:0o700});
  await chmod(directory,0o700);
}

async function atomicSave(file,value){
  const directory=path.dirname(file);
  await ensurePrivateDirectory(directory);
  const temporary=path.join(directory,`.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  try{
    await writeFileFlushed(temporary,value);
    await rename(temporary,file);
    await chmod(file,0o600);
  }finally{
    await rm(temporary,{force:true});
  }
}

async function writeFileFlushed(file,value,{exclusive=false}={}){
  const handle=await open(file,exclusive?'wx':'w',0o600);
  try{
    await handle.writeFile(json(value),'utf8');
    await handle.sync();
  }finally{
    await handle.close();
  }
}

async function readJson(file){
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(isMissing(error))return null;throw error;}
}

function storeError(code,message,details){
  const error=new Error(message);
  error.code=code;
  if(details!==undefined)error.details=details;
  return error;
}

function requestIdentity(request){
  if(!request||typeof request!=='object'||Array.isArray(request)||typeof request.stream!=='boolean')
    throw new TypeError('A catalog review request must be an object with an explicit boolean stream mode.');
  if(typeof request.instructions!=='string'||!request.input||typeof request.input!=='object'||Array.isArray(request.input))
    throw new TypeError('A catalog review request must include instructions and a structured input.');
  return sha256Hex(stableJson(request));
}

function expectedResponseFormat(request){
  return request.schema
    ?{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}
    :{type:'json_object'};
}

function providerRequestPayload(request){
  return{
    model:'serviceroad-coproducer-luna',
    instructions:`${request.instructions}\nReturn one JSON object only.`,
    input:[{type:'message',role:'user',content:request.content
      ?[{type:'input_text',text:'Return JSON for this musical task.'},...request.content]
      :[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(request.input)}`}]}],
    reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream:request.stream,
    text:{format:expectedResponseFormat(request)}
  };
}

function outputText(evidence){
  return(evidence?.output??[]).flatMap(item=>item?.content??[])
    .filter(item=>item?.type==='output_text'&&typeof item.text==='string')
    .map(item=>item.text).join('');
}

function assertIdentityRecord(record,request,identity,label){
  if(!record||record.schemaVersion!==1||record.requestSha256!==identity||stableJson(record.request)!==stableJson(request))
    throw storeError('catalog_review_store_identity_mismatch',`The saved ${label} does not match this exact catalog review request.`);
}

function validateCompletedRecord(record,request,identity,{allowHistoricalResponseStream=false}={}){
  assertIdentityRecord(record,request,identity,'completed receipt');
  const response=record.response,evidence=response?.evidence;
  if(!response||typeof response!=='object'||!Object.hasOwn(response,'value')||!evidence||typeof evidence!=='object')
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review receipt is missing its raw value or provider evidence.');
  if(evidence.status!=='completed'||evidence.httpStatus!==200)
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review receipt does not contain a successful provider response.');
  if(evidence.requestedModel!=='gpt-6-luna'||evidence.deployment!=='serviceroad-coproducer-luna'
    ||evidence.reasoningEffort!=='max'||evidence.maxOutputTokens!==128000)
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review receipt does not prove the requested GPT-6 Luna Max provider configuration.');
  const directLuna=evidence.model!==evidence.deployment&&/^gpt-6-luna(?:-|$)/.test(String(evidence.model??''))
    &&/^gpt-6-luna(?:-|$)/.test(String(evidence.resolvedModel??''));
  const verifiedAlias=evidence.model===evidence.deployment&&evidence.resolvedModel==='gpt-6-luna'
    &&typeof evidence.resolvedModelVersion==='string'&&Boolean(evidence.resolvedModelVersion.trim())
    &&typeof evidence.deploymentVerifiedAt==='string'&&Number.isFinite(Date.parse(evidence.deploymentVerifiedAt));
  if(!directLuna&&!verifiedAlias)
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review receipt does not prove that GPT-6 Luna served the request.');
  let validatedStream=request.stream;
  if(allowHistoricalResponseStream){
    // Older persisted receipts predate responseStream. Reconstruct their explicit
    // stream:false request and verify its original hash in this compatibility path.
    if(Object.hasOwn(evidence,'responseStream')&&typeof evidence.responseStream!=='boolean')
      throw storeError('catalog_review_store_invalid_receipt','The historical catalog review receipt has a malformed stream mode.');
    validatedStream=Object.hasOwn(evidence,'responseStream')?evidence.responseStream:false;
  }
  if(stableJson(evidence.input)!==stableJson(request.input)||evidence.instructions!==request.instructions
    ||(allowHistoricalResponseStream?typeof evidence.responseStream==='boolean'&&evidence.responseStream!==validatedStream:evidence.responseStream!==validatedStream)
    ||stableJson(evidence.responseFormat)!==stableJson(expectedResponseFormat(request)))
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review provider evidence does not match its saved input, instructions, schema, or stream mode.');
  const payloadRequest=validatedStream===request.stream?request:{...request,stream:validatedStream};
  if(typeof evidence.requestSha256!=='string'||!/^[a-f0-9]{64}$/.test(evidence.requestSha256)
    ||evidence.requestSha256!==sha256Hex(stableJson(providerRequestPayload(payloadRequest))))
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review provider request hash does not match its exact saved request.');
  const raw=outputText(evidence);
  if(!raw)throw storeError('catalog_review_store_invalid_receipt','The completed catalog review provider evidence has no output_text response.');
  let parsed;
  try{parsed=JSON.parse(raw);}
  catch{throw storeError('catalog_review_store_invalid_receipt','The completed catalog review output_text is not valid JSON.');}
  if(stableJson(parsed)!==stableJson(response.value))
    throw storeError('catalog_review_store_invalid_receipt','The completed catalog review value differs from its retained provider output_text.');
  return response;
}

/** Validate a previously persisted plan-review response without making a provider call. */
export function validateCatalogReviewResponse({request,response,allowHistoricalResponseStream=false}){
  if(typeof allowHistoricalResponseStream!=='boolean')throw new TypeError('allowHistoricalResponseStream must be a boolean.');
  const effectiveRequest=request;
  const identity=requestIdentity(effectiveRequest);
  const record={schemaVersion:1,requestSha256:identity,request:structuredClone(effectiveRequest),response};
  return validateCompletedRecord(record,effectiveRequest,identity,{allowHistoricalResponseStream});
}

/** Find and fully validate a saved completion using the exact provider request hash. */
export async function readCatalogReviewCompletion({folder,providerRequestSha256}){
  if(typeof providerRequestSha256!=='string'||!/^[a-f0-9]{64}$/.test(providerRequestSha256))
    throw new TypeError('providerRequestSha256 must be a lowercase SHA-256 hex string.');
  const root=path.join(path.resolve(folder),storeName);
  let entries;
  try{entries=await readdir(root,{withFileTypes:true});}
  catch(error){if(isMissing(error))return null;throw error;}
  const namespaces=entries.filter(entry=>entry.isDirectory()&&/^[a-f0-9]{64}$/.test(entry.name)).map(entry=>entry.name).sort();
  for(const namespace of namespaces){
    const directory=path.join(root,namespace);
    for(const attempt of [1,2]){
      const prefix=path.join(directory,`attempt-${attempt}`);
      let startedRaw,completedRaw;
      try{startedRaw=await readFile(`${prefix}-started.json`,'utf8');}
      catch(error){if(!isMissing(error))throw error;startedRaw=null;}
      try{completedRaw=await readFile(`${prefix}-completed.json`,'utf8');}
      catch(error){if(!isMissing(error))throw error;completedRaw=null;}
      if(!completedRaw)continue;

      let started=null,startedParseError=null,completed=null,completedParseError=null;
      if(startedRaw!==null){try{started=JSON.parse(startedRaw);}catch(error){startedParseError=error;}}
      try{completed=JSON.parse(completedRaw);}catch(error){completedParseError=error;}
      const startedRequest=started?.request;
      let startedIdentity=null,startedProviderHash=null;
      if(startedRequest&&typeof startedRequest==='object'&&!Array.isArray(startedRequest)){
        try{
          startedIdentity=requestIdentity(startedRequest);
          startedProviderHash=sha256Hex(stableJson(providerRequestPayload(startedRequest)));
        }catch{}
      }
      const startedMatchesPin=startedProviderHash===providerRequestSha256;
      const evidenceHash=completed?.response?.evidence?.requestSha256;
      if(!startedMatchesPin&&evidenceHash!==providerRequestSha256)continue;
      if(completedParseError)
        throw storeError('catalog_review_store_invalid_receipt','A matching catalog review completion is malformed JSON.');
      if(startedParseError||!started)
        throw storeError('catalog_review_store_invalid_attempt','A matching catalog review completion has no valid started marker.');
      if(startedIdentity!==namespace||started.requestSha256!==namespace||started.schemaVersion!==1
        ||started.attempt!==attempt||started.status!=='started')
        throw storeError('catalog_review_store_identity_mismatch','A matching catalog review started marker does not match its request namespace.');
      assertIdentityRecord(started,startedRequest,namespace,'started marker');
      if(completed?.attempt!==attempt||completed?.status!=='completed')
        throw storeError('catalog_review_store_invalid_attempt','A matching catalog review completion has an invalid attempt record.');
      const response=validateCompletedRecord(completed,startedRequest,namespace);
      if(response.evidence.requestSha256!==providerRequestSha256)
        throw storeError('catalog_review_store_invalid_receipt','The matching catalog review completion has a different provider request hash.');
      return response;
    }
  }
  return null;
}

function requestDirectory(folder,identity){
  return path.join(path.resolve(folder),storeName,identity);
}

async function attemptMarkers(directory,attempt,request,identity){
  const prefix=path.join(directory,`attempt-${attempt}`);
  const [started,failed,completed]=await Promise.all([
    readJson(`${prefix}-started.json`),readJson(`${prefix}-failed.json`),readJson(`${prefix}-completed.json`)
  ]);
  for(const [record,label] of [[started,'started marker'],[failed,'failed marker'],[completed,'completed receipt']])
    if(record)assertIdentityRecord(record,request,identity,label);
  if((failed||completed)&&!started)
    throw storeError('catalog_review_store_invalid_attempt','A catalog review outcome exists without its durable started marker.');
  return{started,failed,completed,prefix};
}

function boundedError(error){
  const summary={};
  if(typeof error?.name==='string')summary.name=error.name.slice(0,100);
  if(typeof error?.code==='string')summary.code=error.code.slice(0,100);
  if(typeof error?.message==='string')summary.message=error.message.slice(0,1000);
  if(error?.details?.evidence!==undefined)summary.evidence=error.details.evidence;
  else if(error?.details!==undefined)summary.details=error.details;
  return summary;
}

/**
 * Invoke a catalog review at most once without explicit acknowledgement, saving its
 * exact response before returning it to any musical/schema validator.
 */
export async function invokeDurableCatalogReview({folder,request,invoke,acknowledgeUnknownOutcome=false}){
  if(typeof invoke!=='function')throw new TypeError('A catalog review invoke function is required.');
  if(typeof acknowledgeUnknownOutcome!=='boolean')throw new TypeError('acknowledgeUnknownOutcome must be a boolean.');
  const identity=requestIdentity(request);
  const directory=requestDirectory(folder,identity);
  await ensurePrivateDirectory(directory);
  const attempt1=await attemptMarkers(directory,1,request,identity);
  if(attempt1.completed)return validateCompletedRecord(attempt1.completed,request,identity);
  const attempt2=await attemptMarkers(directory,2,request,identity);
  if(attempt2.completed)return validateCompletedRecord(attempt2.completed,request,identity);
  if(attempt2.started||attempt2.failed)
    throw storeError('catalog_review_attempt_limit','Both bounded catalog review attempts are already unresolved; no further request will be sent.');

  let attempt=1;
  if(attempt1.started||attempt1.failed){
    if(!acknowledgeUnknownOutcome)
      throw storeError('catalog_review_outcome_unknown','A prior catalog review started without a valid completed receipt. Explicit acknowledgement is required before one bounded recovery attempt.');
    if(attempt1.started&&!attempt1.failed&&Number.isInteger(attempt1.started.pid)&&attempt1.started.pid>0&&processIsAlive(attempt1.started.pid))
      throw storeError('catalog_review_still_running','The prior catalog review process is still running; acknowledgement cannot start a concurrent duplicate request.');
    attempt=2;
  }
  const {prefix}=attempt===1?attempt1:attempt2;
  const startedFile=`${prefix}-started.json`;
  const startedRecord={schemaVersion:1,requestSha256:identity,request:structuredClone(request),attempt,status:'started',startedAt:new Date().toISOString(),pid:process.pid};
  try{
    await writeFileFlushed(startedFile,startedRecord,{exclusive:true});
    await chmod(startedFile,0o600);
  }catch(error){
    if(error?.code==='EEXIST'){
      const refreshed1=await attemptMarkers(directory,1,request,identity);
      const refreshed2=await attemptMarkers(directory,2,request,identity);
      const completed=refreshed2.completed||refreshed1.completed;
      if(completed)return validateCompletedRecord(completed,request,identity);
      throw storeError('catalog_review_outcome_unknown','Another worker has already started this exact catalog review request; no duplicate request was sent.');
    }
    throw error;
  }

  let response;
  try{
    response=await invoke(request);
  }catch(error){
    const failureRecord={schemaVersion:1,requestSha256:identity,request:structuredClone(request),attempt,status:'failed',failedAt:new Date().toISOString(),failure:boundedError(error)};
    try{await atomicSave(`${prefix}-failed.json`,failureRecord);}
    catch(checkpointError){
      if(error&&typeof error==='object')error.details={...(error.details??{}),catalogReviewFailureCheckpoint:{name:checkpointError.name,code:checkpointError.code}};
    }
    throw error;
  }

  const completedRecord={schemaVersion:1,requestSha256:identity,request:structuredClone(request),attempt,status:'completed',completedAt:new Date().toISOString(),response:structuredClone(response)};
  await atomicSave(`${prefix}-completed.json`,completedRecord);
  return validateCompletedRecord(completedRecord,request,identity);
}

function processIsAlive(pid){
  if(!Number.isInteger(pid)||pid<1)return true;
  try{process.kill(pid,0);return true;}
  catch(error){return error?.code!=='ESRCH';}
}

async function readOwner(lockDirectory){
  return readJson(path.join(lockDirectory,'owner.json'));
}

async function leaseSnapshot(lockDirectory){
  let ownerRaw=null,owner=null,parseError=null;
  try{
    ownerRaw=await readFile(path.join(lockDirectory,'owner.json'),'utf8');
    try{owner=JSON.parse(ownerRaw);}catch(error){parseError=error;}
  }catch(error){if(!isMissing(error))throw error;}
  const directoryStat=await stat(lockDirectory);
  return{ownerRaw,owner,parseError,mtimeMs:directoryStat.mtimeMs};
}

function validLeaseOwner(owner){
  return owner?.schemaVersion===1&&typeof owner.leaseId==='string'&&owner.leaseId.length>0
    &&Number.isInteger(owner.pid)&&owner.pid>0;
}

function sameLeaseSnapshot(left,right){
  return left.ownerRaw===right.ownerRaw&&left.mtimeMs===right.mtimeMs;
}

function assertStaleLeaseSnapshot(snapshot){
  if(!validLeaseOwner(snapshot.owner))
    throw storeError('catalog_case_reconciliation_required','Catalog case lease ownership is unpublished or malformed. Wait for any active creator; if ownership remains unresolved, stop all workers for this case and explicitly reconcile the lease directory before retrying.');
  if(processIsAlive(snapshot.owner.pid))
    throw storeError('catalog_case_already_claimed',`Catalog case is already claimed by live process ${snapshot.owner.pid}.`);
}

async function claimRecovery(directory,hooks={}){
  await mkdir(directory,{mode:0o700});
  // Keep the inode alive until validation and failure cleanup finish. A stat
  // snapshot alone can mistake a recycled inode for the directory we created.
  const directoryHandle=await open(directory,'r');
  let originalDirectory;
  const identity=randomUUID(),temporary=path.join(directory,`${identity}.tmp`);
  const ownerFile=path.join(directory,'owner.json');
  try{
    originalDirectory=await directoryHandle.stat();
    await directoryHandle.chmod(0o700);
    await hooks.afterRecoveryDirectoryCreated?.({directory,identity,originalDirectory});
    await assertCreatedDirectory(directory,originalDirectory,'catalog_case_recovery_changed');
    await writeFileFlushed(temporary,{identity,pid:process.pid,createdAt:Date.now()},{exclusive:true});
    await hooks.afterRecoveryOwnerTempFlushed?.({directory,identity,temporary});
    let currentDirectory;
    try{currentDirectory=await stat(directory);}catch(error){if(isMissing(error))throw storeError('catalog_case_recovery_changed','The catalog case recovery directory changed before owner publication.');throw error;}
    if(!sameFilesystemObject(originalDirectory,currentDirectory))
      throw storeError('catalog_case_recovery_changed','The catalog case recovery directory changed before owner publication.');
    await hooks.afterRecoveryPrePublishCheck?.({directory,identity,temporary});
    await assertCreatedDirectory(directory,originalDirectory,'catalog_case_recovery_changed');
    try{
      await link(temporary,ownerFile);
    }catch(error){
      if(error?.code==='EEXIST')
        throw storeError('catalog_case_recovery_changed','The catalog case recovery owner already exists.');
      throw error;
    }
    await chmod(ownerFile,0o600);
    let publishedDirectory,currentOwner;
    try{[publishedDirectory,currentOwner]=await Promise.all([stat(directory),readOwner(directory)]);}
    catch(error){if(isMissing(error))throw storeError('catalog_case_recovery_changed','The catalog case recovery owner changed during publication.');throw error;}
    if(!sameFilesystemObject(originalDirectory,publishedDirectory)||currentOwner?.identity!==identity||currentOwner?.pid!==process.pid)
      throw storeError('catalog_case_recovery_changed','The catalog case recovery owner changed during publication.');
    await hooks.afterRecoveryOwnerPublished?.({directory,identity,owner:currentOwner});
    await removeOwnRecoveryFile(temporary,identity);
    return identity;
  }catch(error){
    if(originalDirectory)await cleanupCreatedRecovery(directory,originalDirectory,identity,temporary).catch(()=>{});
    throw error;
  }finally{
    await directoryHandle.close();
  }
}

async function removeOwnRecoveryFile(file,identity){
  try{
    const record=await readJson(file);
    if(record?.identity===identity)await unlink(file);
  }catch(error){if(!isMissing(error)&&error?.code!=='EISDIR')throw error;}
}

async function cleanupCreatedRecovery(directory,originalDirectory,identity,temporary){
  let currentDirectory;
  try{currentDirectory=await stat(directory);}catch(error){if(isMissing(error))return;throw error;}
  if(!sameFilesystemObject(originalDirectory,currentDirectory))return;
  // Never rename or remove the directory on a failed creation. A reclaimer can
  // replace the pathname after our check; moving it could hide a newer owner.
  // Remove only the unique temporary pathname, never fixed-path owner.json.
  // Unpublished or abandoned recovery ownership requires reconciliation;
  // age alone must never authorize takeover of a potentially paused creator.
  await removeOwnRecoveryFile(temporary,identity);
}

async function releaseRecovery(directory,identity){
  const snapshot=await recoverySnapshot(directory);
  if(!snapshot||snapshot.owner?.identity!==identity||snapshot.owner?.pid!==process.pid)return false;
  const retired=`${directory}.released-${randomUUID()}`;
  try{await rename(directory,retired);}
  catch(error){if(isMissing(error)||error?.code==='EEXIST')return false;throw error;}
  const moved=await recoverySnapshot(retired).catch(error=>{if(isMissing(error))return null;throw error;});
  if(!moved||!sameFilesystemObject(snapshot.directoryStat,moved.directoryStat)||moved.ownerRaw!==snapshot.ownerRaw){
    try{await rename(retired,directory);}catch(error){if(!isMissing(error)&&error?.code!=='EEXIST')throw error;}
    return false;
  }
  await rm(retired,{recursive:true,force:true});
  return true;
}

async function recoverySnapshot(directory){
  let before;
  try{before=await stat(directory);}catch(error){if(isMissing(error))return null;throw error;}
  let ownerRaw=null,owner=null,parseError=null;
  try{
    ownerRaw=await readFile(path.join(directory,'owner.json'),'utf8');
    try{owner=JSON.parse(ownerRaw);}catch(error){parseError=error;}
  }catch(error){if(!isMissing(error))throw error;}
  let directoryStat;
  try{directoryStat=await stat(directory);}catch(error){if(isMissing(error))return null;throw error;}
  if(!sameFilesystemObject(before,directoryStat))return null;
  return{ownerRaw,owner,parseError,directoryStat};
}

function validRecoveryOwner(owner){
  return Number.isInteger(owner?.pid)&&owner.pid>0&&typeof owner.identity==='string'&&owner.identity.length>0;
}

async function recoveryClaimMayRetry(directory){
  const snapshot=await recoverySnapshot(directory);
  // The previous live owner may have completed release after our mkdir failed.
  if(!snapshot)return true;
  if(validRecoveryOwner(snapshot.owner)&&processIsAlive(snapshot.owner.pid))return false;
  // Even a dead recovery owner cannot be reclaimed safely by two competing
  // reclaimers: a check followed by rename could move the other's new lock.
  // Main dead-owner recovery remains serialized by a fresh recovery directory.
  throw storeError('catalog_case_reconciliation_required','Catalog case recovery ownership is unpublished, malformed, or abandoned. Wait for any active creator; if ownership remains unresolved, stop all workers for this case and explicitly reconcile the recovery directory before retrying.');
}

async function assertCreatedDirectory(directory,originalDirectory,code){
  let current;
  try{current=await stat(directory);}catch(error){if(isMissing(error))throw storeError(code,'The catalog case directory changed before owner publication.');throw error;}
  if(!sameFilesystemObject(originalDirectory,current))
    throw storeError(code,'The catalog case directory changed before owner publication.');
}

function sameFilesystemObject(left,right){
  return left?.dev===right?.dev&&left?.ino===right?.ino;
}

async function removeOwnLeaseFile(file,leaseId){
  try{
    const record=await readJson(file);
    if(record?.leaseId===leaseId)await unlink(file);
  }catch(error){if(!isMissing(error)&&error?.code!=='EISDIR')throw error;}
}

async function cleanupCreatedLease(lockDirectory,originalDirectory,lease,temporary){
  let currentDirectory;
  try{currentDirectory=await stat(lockDirectory);}catch(error){if(isMissing(error))return;throw error;}
  if(!sameFilesystemObject(originalDirectory,currentDirectory))return;
  // As with recovery creation, fixed-path owner and directory cleanup cannot
  // be made conditional on an earlier stat. Keep failures conservative.
  await removeOwnLeaseFile(temporary,lease.leaseId);
}

async function createLease(lockDirectory,hooks={}){
  await mkdir(lockDirectory,{mode:0o700});
  const directoryHandle=await open(lockDirectory,'r');
  let originalDirectory;
  const lease={schemaVersion:1,pid:process.pid,leaseId:randomUUID(),createdAt:new Date().toISOString()};
  const temporary=path.join(lockDirectory,`.owner-${lease.leaseId}.tmp`);
  const ownerFile=path.join(lockDirectory,'owner.json');
  try{
    originalDirectory=await directoryHandle.stat();
    await directoryHandle.chmod(0o700);
    await hooks.afterLeaseDirectoryCreated?.({lockDirectory,lease,originalDirectory});
    await assertCreatedDirectory(lockDirectory,originalDirectory,'catalog_case_lease_changed');
    await writeFileFlushed(temporary,lease,{exclusive:true});
    await hooks.afterLeaseOwnerTempFlushed?.({lockDirectory,lease});
    let currentDirectory;
    try{currentDirectory=await stat(lockDirectory);}catch(error){if(isMissing(error))throw storeError('catalog_case_lease_changed','The catalog case lease directory changed before owner publication.');throw error;}
    if(!sameFilesystemObject(originalDirectory,currentDirectory))
      throw storeError('catalog_case_lease_changed','The catalog case lease directory changed before owner publication.');
    await hooks.afterLeasePrePublishCheck?.({lockDirectory,lease});
    await assertCreatedDirectory(lockDirectory,originalDirectory,'catalog_case_lease_changed');
    await link(temporary,ownerFile);
    await chmod(ownerFile,0o600);
    let publishedDirectory,currentOwner;
    try{
      [publishedDirectory,currentOwner]=await Promise.all([stat(lockDirectory),readOwner(lockDirectory)]);
    }catch(error){if(isMissing(error))throw storeError('catalog_case_lease_changed','The catalog case lease directory changed during owner publication.');throw error;}
    if(!sameFilesystemObject(originalDirectory,publishedDirectory)||currentOwner?.leaseId!==lease.leaseId||currentOwner?.pid!==lease.pid)
      throw storeError('catalog_case_lease_changed','The catalog case lease owner changed during publication.');
    await removeOwnLeaseFile(temporary,lease.leaseId);
    return lease;
  }catch(error){
    if(originalDirectory)await cleanupCreatedLease(lockDirectory,originalDirectory,lease,temporary).catch(()=>{});
    throw error;
  }finally{
    await directoryHandle.close();
  }
}

/** Claim one case folder exclusively; the returned release only removes its own lease. */
export async function claimCatalogCase(folder,{hooks={}}={}){
  if(!hooks||typeof hooks!=='object'||Array.isArray(hooks))throw new TypeError('hooks must be an object.');
  for(const name of ['afterLeaseDirectoryCreated','afterLeaseOwnerTempFlushed','afterLeasePrePublishCheck','afterRecoveryDirectoryCreated','afterRecoveryOwnerTempFlushed','afterRecoveryPrePublishCheck','afterRecoveryOwnerPublished'])
    if(hooks[name]!==undefined&&typeof hooks[name]!=='function')throw new TypeError(`${name} must be a function.`);
  const caseFolder=path.resolve(folder),lockDirectory=path.join(caseFolder,caseLeaseName);
  await ensurePrivateDirectory(caseFolder);
  for(let tries=0;tries<3;tries++){
    try{
      const lease=await createLease(lockDirectory,hooks);
      let released=false;
      return{
        leaseId:lease.leaseId,
        pid:lease.pid,
        async release(){
          if(released)return false;
          const current=await readOwner(lockDirectory);
          if(current?.leaseId!==lease.leaseId||current?.pid!==lease.pid)return false;
          await rm(lockDirectory,{recursive:true,force:true});
          released=true;
          return true;
        }
      };
    }catch(error){
      if(error?.code!=='EEXIST')throw error;
    }
    let observed;
    try{observed=await leaseSnapshot(lockDirectory);}
    catch(error){if(isMissing(error))continue;throw error;}
    assertStaleLeaseSnapshot(observed);
    const reclaimDirectory=`${lockDirectory}.recovery`;
    let recoveryIdentity;
    try{recoveryIdentity=await claimRecovery(reclaimDirectory,hooks);}
    catch(error){
      if(error?.code==='EEXIST'){
        const retry=await recoveryClaimMayRetry(reclaimDirectory);
        if(retry)continue;
        throw storeError('catalog_case_reclaim_in_progress','Another worker is reclaiming the stale catalog case lease.');
      }
      throw error;
    }
    try{
      let current;
      try{current=await leaseSnapshot(lockDirectory);}
      catch(error){if(isMissing(error))continue;throw error;}
      if(!sameLeaseSnapshot(current,observed))
        throw storeError('catalog_case_lease_changed','The catalog case lease changed while stale ownership was being checked.');
      assertStaleLeaseSnapshot(current);
      const staleDirectory=`${lockDirectory}.stale-${randomUUID()}`;
      try{await rename(lockDirectory,staleDirectory);}
      catch(error){if(error?.code==='ENOENT')continue;throw error;}
      await rm(staleDirectory,{recursive:true,force:true});
    }finally{
      await releaseRecovery(reclaimDirectory,recoveryIdentity);
    }
  }
  throw storeError('catalog_case_claim_race','Could not claim the catalog case after stale-owner recovery.');
}
