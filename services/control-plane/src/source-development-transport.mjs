import { createSharedGpuExecutionSlot,sharedGpuSlotPath } from './shared-gpu-execution-slot.mjs';
import { sha256Hex } from './domain.mjs';
import { SOURCE_DEVELOPMENT_LIMITS as LIMIT,sdHash,sdEqual,sdRequire,sdRelative,sourceDevelopmentBlobPaths,normalizeSourceDevelopmentTemplate as normalize,assertSourceDevelopmentRuntime } from './source-development-runtime.mjs';
const origin='https://management.azure.com',apiVersion='2025-07-01';
const terminal=new Set(['Succeeded','Failed','Stopped']);
const encode=value=>Buffer.from(JSON.stringify(value));
const conditional=e=>(e?.statusCode===409&&e?.code==='BlobAlreadyExists')||(e?.statusCode===412&&e?.code==='ConditionNotMet');
// Transfer blocks are not a source-size limit. Keep whole admitted bytes while
// staying below the Azure SDK's 256 MiB single-shot option ceiling.
const transferBlockBytes=8*1024*1024;
export function createSourceDevelopmentTransferStore(container) {
 const observation=name=>/^source-development-jobs\/v1\/observations\/[a-f0-9-]{36}\.json$/.test(name);
 const blob=name=>{sdRequire(/^source-development-jobs\/v1\/(requests|outputs)\/[a-f0-9-]{36}\//.test(name)||observation(name),'Invalid source-development transport namespace.');sdRelative(name);return container.getBlockBlobClient(name);};
 async function read(name,maxBytes=LIMIT.artifact) {
  sdRequire(Number.isSafeInteger(maxBytes)&&maxBytes>=0&&maxBytes<=LIMIT.source,'Invalid transport read bound.');
  // A zero-length Blob has no valid byte range: bytes=0-0 returns 416.
  // Read its actual body without Range; retain all size/content checks below.
  let response;try{response=await blob(name).download(0,maxBytes===0?undefined:maxBytes+1,{maxRetryRequests:0});}catch(error){if(error.statusCode===404&&error.code==='BlobNotFound')return null;throw error;}
  const chunks=[];let count=0,total;const stream=response.readableStreamBody;
  try{
   sdRequire(stream,'Incomplete source-development Blob response.');
   if(response.contentRange!==undefined){const m=/^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);sdRequire(m&&Number(m[1])+1===Number(m[2])&&Number(m[2])<=maxBytes,'Partial or excessive source-development Blob range.');total=Number(m[2]);}
   for await(const chunk of stream){count+=chunk.length;sdRequire(count<=maxBytes,'Source-development object exceeds its declared bound.');chunks.push(Buffer.from(chunk));}
   sdRequire((response.contentLength===undefined||count===response.contentLength)&&(total===undefined||count===total),'Incomplete source-development Blob body.');return Buffer.concat(chunks);
  }finally{stream?.destroy?.();}
 }
 async function create(name,bytes){
  sdRequire((name.includes('/requests/')||observation(name))&&Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=(observation(name)?16384:name.endsWith('/inputs/canonical.wav')?LIMIT.source:LIMIT.evidence),'Coordinator writes only bounded immutable request objects.');
  let first=true;
  try{await blob(name).uploadData(bytes,{conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:name.endsWith('.wav')?'audio/wav':'application/json'},maxSingleShotSize:transferBlockBytes,blockSize:transferBlockBytes,concurrency:1});}
  catch(error){first=false;if(!conditional(error)){const recovered=await read(name,bytes.length).catch(()=>null);if(!recovered?.equals(bytes)){error.writeOutcomeUnknown=true;throw error;}}}
  const recovered=await read(name,bytes.length);sdRequire(recovered?.equals(bytes),'Immutable source-development object conflicts or failed readback.');return first;
 }
 async function listObservations({cursor=null,limit=16}={}){sdRequire(Number.isInteger(limit)&&limit>=1&&limit<=16&&(cursor===null||typeof cursor==='string'&&cursor.length<=8192),'Invalid source-development observation page.');const pages=container.listBlobsFlat({prefix:'source-development-jobs/v1/observations/'}).byPage({continuationToken:cursor??undefined,maxPageSize:limit});try{const page=(await pages.next()).value;sdRequire(!page||Array.isArray(page.segment?.blobItems),'Incomplete source-development observation listing.');return{names:(page?.segment.blobItems??[]).map(x=>x.name),nextCursor:page?.continuationToken||null};}finally{await pages.return?.();}}
 return Object.freeze({read,create,listObservations});
}
export function sourceDevelopmentReviewedJob(current) {
 return {id:current.id,identity:current.identity??null,configuration:structuredClone(current.properties?.configuration),template:normalize(current.properties?.template)};
}
export function createSourceDevelopmentTransport(config,{store,slotStore,credential,fetchImpl=fetch,now=Date.now}={}) {
 assertSourceDevelopmentRuntime(config);const resource=config.jobResourceId;
 async function arm(method,target,body){
  const url=new URL(target,origin),p=url.pathname;
  sdRequire(url.origin===origin&&!url.username&&!url.password&&!url.hash&&((method==='GET'&&(p===resource||p===`${resource}/executions`||new RegExp(`^${resource.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/executions/[A-Za-z0-9_.()-]+$`).test(p)))||(method==='POST'&&p===`${resource}/start`)),'ARM request escapes the exact reviewed Job.');
  sdRequire([...url.searchParams.keys()].every(k=>['api-version','$skiptoken'].includes(k.toLowerCase()))&&(!url.searchParams.has('api-version')||url.searchParams.get('api-version')===apiVersion),'Unreviewed ARM pagination.');url.searchParams.set('api-version',apiVersion);
  const signal=AbortSignal.timeout(30000),token=await credential.getToken(`${origin}/.default`,{abortSignal:signal});sdRequire(token?.token,'Existing ARM identity unavailable.');
  const response=await fetchImpl(url.href,{method,headers:{authorization:`Bearer ${token.token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal,redirect:'error'});
  sdRequire(response.ok&&(!response.url||new URL(response.url).origin===origin),`Source-development ARM ${method} failed with HTTP ${response.status}; outcome is unverified.`,'source_development_arm_outcome_unverified');
  let size=0;const chunks=[];if(response.body)for await(const c of response.body){size+=c.length;sdRequire(size<=4*1024*1024,'ARM response exceeds bounded read.');chunks.push(Buffer.from(c));}
  const text=Buffer.concat(chunks).toString('utf8');return text?JSON.parse(text):null;
 }
 const slot=createSharedGpuExecutionSlot({store:slotStore,jobResourceId:resource,arm,normalizeTemplate:normalize});
 async function qualify(){
  const current=await arm('GET',resource),projection=sourceDevelopmentReviewedJob(current),c=projection.configuration;
  sdRequire(current.id===resource&&sdEqual(projection,config.reviewedJob)&&sdHash(projection)===config.sharedJobReadbackSha256&&sdEqual(projection.template,normalize(config.baseJobTemplate))
   &&c.triggerType==='Manual'&&c.replicaRetryLimit===0&&c.manualTriggerConfig?.parallelism===1&&c.manualTriggerConfig?.replicaCompletionCount===1&&c.replicaTimeout===config.hardJobTimeoutSeconds,
   'Actual persistent Job configuration changed, including image, identity, timeout, retry count or singleton allocation.','source_development_runtime_changed');
  return {jobResourceId:resource,runtimeBinding:structuredClone(config.runtimeBinding),baseJobTemplateSha256:config.baseJobTemplateSha256,sharedJobReadbackSha256:config.sharedJobReadbackSha256,artifactReviewSha256:config.artifactReviewSha256,
   hardJobTimeoutSeconds:c.replicaTimeout,replicaRetryLimit:c.replicaRetryLimit,parallelism:c.manualTriggerConfig.parallelism,replicaCompletionCount:c.manualTriggerConfig.replicaCompletionCount,checkedAt:now()};
 }
 function executionIdentity(value){sdRequire(value?.id===`${resource}/executions/${value.name}`&&/^[A-Za-z0-9_.()-]+$/.test(value.name??''),'Exact GPU execution identity changed.');return {id:value.id,name:value.name};}
 async function listExecutions(){const found=[];let next=`${resource}/executions`,pages=0;while(next){sdRequire(++pages<=20,'Execution history exceeds the bounded read-only recovery window.');const page=await arm('GET',next);sdRequire(Array.isArray(page?.value),'Incomplete GPU execution list.');found.push(...page.value);next=page.nextLink??null;if(next){const url=new URL(next,origin);sdRequire(url.origin===origin&&url.pathname===`${resource}/executions`,'Execution pagination escaped the exact Job.');}}return found;}
 async function preflightSlot(){
  await qualify();const saved=await slotStore.readVersioned(sharedGpuSlotPath(resource));
  if(saved){const value=JSON.parse(saved.bytes);sdRequire(value.schemaVersion===1&&value.jobResourceId===resource.toLowerCase(),'Shared GPU slot identity changed.');sdRequire(value.owner===null,'The shared GPU execution slot is occupied. No funds were reserved and no new Start was attempted.','source_development_gpu_slot_occupied');}
  for(const entry of await listExecutions()){const id=executionIdentity(entry),actual=await arm('GET',id.id);executionIdentity(actual);sdRequire(terminal.has(actual.properties?.status),'An active or unverified execution already occupies this shared GPU Job.','source_development_gpu_slot_occupied');}
  return true;
 }
 function template(requestSha,admissionSha,jobId){const paths=sourceDevelopmentBlobPaths(jobId),value=structuredClone(config.jobTemplate);value.containers[0].env.push(
  {name:'WAVEFORM_REQUEST_BLOB',value:paths.request+'request.json'},{name:'WAVEFORM_REQUEST_SHA256',value:requestSha},{name:'WAVEFORM_OUTPUT_PREFIX',value:paths.output},
  {name:'WAVEFORM_ADMISSION_SHA256',value:admissionSha},{name:'WAVEFORM_TEMPLATE_SHA256',value:config.runtimeBinding.templateSha256});return normalize(value);}
 async function readSaved({jobId,nativeRequestUtf8,nativeRequestSha256}){
  const paths=sourceDevelopmentBlobPaths(jobId),wire=await store.read(paths.request+'request.json',LIMIT.request);
  sdRequire(!wire||(sha256Hex(wire)===nativeRequestSha256&&wire.toString('utf8')===nativeRequestUtf8),'Saved exact native wire changed.');
  const [armBytes,ackBytes,admissionBytes,suppressedBytes]=await Promise.all(['dispatch-armed.json','dispatch-ack.json','admission.json','dispatch-suppressed.json'].map(name=>store.read(paths.request+name,LIMIT.request)));
  const armed=armBytes?JSON.parse(armBytes):null,admission=admissionBytes?JSON.parse(admissionBytes):null;
  if(armed){sdRequire(wire&&admission&&armed.jobId===jobId&&armed.nativeWireSha256===nativeRequestSha256&&armed.admissionSha256===sha256Hex(admissionBytes)&&armed.executionTemplateSha256===sdHash(template(nativeRequestSha256,armed.admissionSha256,jobId)),'Durable dispatch fence does not bind its exact wire, admission and execution template.');}
  return {paths,wire,armed,admission,admissionBytes,ack:ackBytes?JSON.parse(ackBytes):null,suppressed:suppressedBytes?JSON.parse(suppressedBytes):null};
 }
 async function observe(binding,{accountingOnly=false}={}){
  const saved=await readSaved(binding);if(!saved.armed)return {status:saved.admission?'not_started_held':'prepared',...saved};
  if(saved.suppressed){sdRequire(saved.suppressed.jobId===binding.jobId&&saved.suppressed.nativeWireSha256===binding.nativeRequestSha256&&saved.suppressed.slotToken===saved.armed.slotToken,'Saved suppression differs from exact dispatch.');return {status:'not_started_held',...saved};}
  const expected=template(binding.nativeRequestSha256,saved.armed.admissionSha256,binding.jobId);let ack=saved.ack;
  if(ack){executionIdentity(ack);sdRequire(ack.nativeWireSha256===binding.nativeRequestSha256&&ack.executionTemplateSha256===sdHash(expected),'Saved start acknowledgment changed.');}
  else{const matches=(await listExecutions()).filter(x=>{try{return sdEqual(normalize(x.properties?.template),expected);}catch{return false;}});sdRequire(matches.length<=1,'Multiple executions match this exact request; no new Start is permitted.');if(matches.length)ack=executionIdentity(matches[0]);}
  if(!ack)return {status:'outcome_unknown',...saved};
  const execution=await arm('GET',ack.id);executionIdentity(execution);sdRequire(execution.id===ack.id&&sdEqual(normalize(execution.properties?.template),expected),'Exact execution readback/template changed.');
  const state=execution.properties.status,isTerminal=terminal.has(state);
  const terminalEvidence=isTerminal?{jobResourceId:resource,executionId:execution.id,executionName:execution.name,status:state,nativeWireSha256:binding.nativeRequestSha256,runtimeTemplateSha256:config.runtimeBinding.templateSha256,
   armReadbackSha256:sdHash(execution),startTime:execution.properties.startTime,endTime:execution.properties.endTime}:null;
  if(accountingOnly)return{...saved,status:isTerminal?'terminal_ready':'running',execution,terminalEvidence};
  const [receiptBytes,failureBytes]=await Promise.all([store.read(saved.paths.output+'receipt.json',LIMIT.request),store.read(saved.paths.output+'failure.json',LIMIT.request)]);
  sdRequire(!(receiptBytes&&failureBytes),'Conflicting success and failure receipts.');
  return {...saved,status:isTerminal?(receiptBytes?'result_ready':failureBytes?'failed':'terminal_receipt_missing'):'running',execution,terminalEvidence,receiptBytes,failureBytes};
 }
 async function start(binding,{beforeDispatch,beforeStart,financialReceipt,signal}={}){
  const existing=await readSaved(binding);if(existing.armed||existing.admission)return observe(binding); // NEVER recover by a second POST.
  sdRequire(typeof beforeDispatch==='function'&&typeof beforeStart==='function','One-use financial dispatch and exact live parent fences are required.');
  const wire=Buffer.from(binding.nativeRequestUtf8);sdRequire(sha256Hex(wire)===binding.nativeRequestSha256,'Native exact wire hash changed.');
  await store.create(existing.paths.request+'request.json',wire);
  await store.create(existing.paths.request+'financial-reservation.json',encode(financialReceipt));
  signal?.throwIfAborted();const admission=await beforeDispatch(),admissionBytes=encode(admission),admissionSha=sha256Hex(admissionBytes);
  sdRequire(admission.jobId===binding.jobId&&admission.nativeWireSha256===binding.nativeRequestSha256&&admission.status==='dispatched'&&sdEqual(admission.runtimeBinding,config.runtimeBinding),'Financial admission does not bind the exact source-development wire.');
  await store.create(existing.paths.request+'admission.json',admissionBytes);
  const fullTemplate=template(binding.nativeRequestSha256,admissionSha,binding.jobId);
  const ticket=await slot.claim({lane:'source_development',jobId:binding.jobId,requestSha256:binding.nativeRequestSha256,executionTemplate:fullTemplate});
  if(!ticket)return {status:'not_started_held',reason:'shared_gpu_slot_occupied_after_financial_mark',admission};
  const armed={jobId:binding.jobId,nativeWireSha256:binding.nativeRequestSha256,admissionSha256:admissionSha,executionTemplateSha256:sdHash(fullTemplate),slotToken:ticket.token,attemptId:admission.attemptId,parentActionId:admission.actionId,createdAt:new Date(now()).toISOString()};
  let sent=false;
  try{
   const first=await store.create(existing.paths.request+'dispatch-armed.json',encode(armed));sdRequire(first,'Dispatch fence was already present or its write acknowledgment was uncertain; Start will not repeat.');
   sdRequire(await slot.armStart(ticket),'Shared GPU reservation was fenced before Start.');
   await qualify();await beforeStart();signal?.throwIfAborted();sdRequire(Date.parse(admission.notAfter)>now(),'One-use source-development admission expired before Start.');
   sent=true;let response;
   try{response=await arm('POST',`${resource}/start`,fullTemplate);}catch(error){return {status:'outcome_unknown',armed,admission,error:{code:error.code??'source_development_start_unknown',message:error.message}};}
   const id=executionIdentity(response),ack={...id,nativeWireSha256:binding.nativeRequestSha256,executionTemplateSha256:sdHash(fullTemplate)};
   await store.create(existing.paths.request+'dispatch-ack.json',encode(ack));await slot.acknowledge(ticket,id);
  }catch(error){
   if(!sent){await store.create(existing.paths.request+'dispatch-suppressed.json',encode({jobId:binding.jobId,nativeWireSha256:binding.nativeRequestSha256,slotToken:ticket.token,reason:error.code??'pre_start_fence_failed'}));await slot.suppress(ticket);error.executionStopped=true;}
   else return {status:'outcome_unknown',armed,admission,error:{code:error.code??'source_development_start_unknown',message:error.message}};
   throw error;
  }
  return observe(binding);
 }
 async function reconcileGpuSlot(binding){const result=await slot.reconcile(),saved=await slotStore.readVersioned(sharedGpuSlotPath(resource)),value=saved?JSON.parse(saved.bytes):null;if(value)sdRequire(value.schemaVersion===1&&value.jobResourceId===resource.toLowerCase(),'Shared GPU slot identity changed after terminal reconciliation.');const owner=value?.owner;return{...result,ownAttemptReleased:!owner||owner.lane!=='source_development'||owner.jobId!==binding.jobId||owner.requestSha256!==binding.nativeRequestSha256};}
 return Object.freeze({qualify,preflightSlot,start,observe,readSaved,reconcileGpuSlot,readArtifact:(jobId,relative,max=LIMIT.artifact)=>store.read(sourceDevelopmentBlobPaths(jobId).output+sdRelative(relative),max),store});
}
