/** Bounded renderer Job transport. Construction is inert; uncertain Start is never replayed. */
import {PROTOCOL,RAW_LIMIT,JSON_LIMIT,ENGINE_DIGEST,JOB_ID,LIMITS,canonicalBytes,hashBytes,hashJson,decodeJson,same,fail,UUID,HEX,validatePins,validateIdentity,validateProviderRequest,validateBaseTemplate,validateManifest,pathsFor,executionId,executionTemplate,evidenceBinding,verifyEvidence,boundedResponseBytes,stripExactInheritedModelMount} from './renderer-job-protocol.mjs';
/** Shared with SheetSage2 only while the renderer uses the transcription Job itself. */
export const ADMISSION_NAME='transcription-dispatch/admission.json';
/** A renderer on its own Job (e.g. sr-yue2-a100) owns this slot; it never blocks transcription. */
export const RENDERER_ADMISSION_NAME='renderer-dispatch/admission.json';
export const rendererAdmissionName=jobResourceId=>jobResourceId===JOB_ID?ADMISSION_NAME:RENDERER_ADMISSION_NAME;
const GPU_PROFILES=new Set(['music-t4','video-a100']);
const SLOT_TRANSPORT='azure-containerapps-job-blob-v1'; // Existing shared CAS envelope only, never a renderer evidence label.
const TERMINAL=new Set(['Succeeded','Failed','Stopped']);
export function reviewedJobProjection(job) {
  const p=job?.properties;
  return {id:job?.id,identity:job?.identity,environmentId:p?.environmentId,workloadProfileName:p?.workloadProfileName,configuration:p?.configuration,template:p?.template};
}
function validateReviewedJob(job,reviewed,jobResourceId) {
  const p=job?.properties,c=p?.configuration;
  if(job?.id!==jobResourceId||!same(reviewedJobProjection(job),reviewed)||!GPU_PROFILES.has(p.workloadProfileName)||c?.triggerType!=='Manual'||c.replicaTimeout!==1800||c.replicaRetryLimit!==0||!same(c.manualTriggerConfig,{parallelism:1,replicaCompletionCount:1})) fail('Shared Job configuration changed.','RENDERER_JOB_TEMPLATE_MISMATCH');
}
/** Only the two documented empty execution defaults and observed imageType extension
 * may normalize; arbitrary sidecars, args, env and fields never disappear. */
export function normalizeExecutionTemplate(value) {
  const t=stripExactInheritedModelMount(value);
  for(const k of ['initContainers','volumes'])if(t[k]===null||Array.isArray(t[k])&&t[k].length===0)delete t[k];
  for(const c of t.containers??[]){if(c.imageType==='ContainerImage')delete c.imageType;if(Array.isArray(c.args)&&c.args.length===0)delete c.args;if(c.resources?.ephemeralStorage==='')delete c.resources.ephemeralStorage;}
  return t;
}
export function createRendererJobTransport(config,{store,credential,fetchImpl=globalThis.fetch,budget,now=()=>new Date().toISOString()}={}) {
  config=structuredClone(config);
  validatePins(config);validateBaseTemplate(config.executionTemplate,config);stripExactInheritedModelMount(config.reviewedJob?.template,{required:true});
  if(!config.reviewedJob||!HEX.test(config.reviewedJobSha256??'')||hashJson(config.reviewedJob)!==config.reviewedJobSha256)fail('Fresh exact shared Job configuration receipt required.');
  for(const method of ['read','create','readVersioned','compareAndSwap'])if(typeof store?.[method]!=='function')fail(`Renderer store requires ${method}.`);
  for(const method of ['reserve','markDispatched'])if(typeof budget?.[method]!=='function')fail('Renderer aggregate financial gate is required.','RENDERER_BUDGET_UNCONFIGURED');
  if(typeof credential?.getToken!=='function'||typeof fetchImpl!=='function')fail('Renderer ARM dependencies required.');
  const JOB=config.jobResourceId,ADMISSION=rendererAdmissionName(JOB);
  if(config.reviewedJob.id!==JOB)fail('Reviewed Job readback is not the configured renderer Job.','RENDERER_JOB_UNCONFIGURED');
  const timeoutMs=config.timeoutMs??30000;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)fail('Invalid bounded ARM timeout.');
  const readJson=async name=>{const v=await store.read(name,{maxBytes:JSON_LIMIT});return v===null?null:decodeJson(v);};
  const create=async(name,value)=>store.create(name,canonicalBytes(value),'application/json');
  const record=(m,h)=>({schemaVersion:1,protocol:PROTOCOL,identity:m.identity,claimNonce:m.claimNonce,manifestSha256:h,providerRequestSha256:m.providerRequestSha256,jobResourceId:JOB,imageDigest:config.imageDigest,runtimeCommit:config.runtimeCommit});
  const checkRecord=(r,m,h)=>{if(!r)return null;for(const [k,v]of Object.entries(record(m,h)))if(!same(r[k]??null,v))fail(`Renderer dispatch ${k} binding changed.`);return r;};
  async function arm(method,path,body) {
    if(![JOB,`${JOB}/start`,`${JOB}/executions`].includes(path)&&!new RegExp('^'+JOB.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'/executions/[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}(?:/stop)?$').test(path))fail('Renderer ARM escaped exact Job.');
    const abort=new AbortController();let timer;
    const work=async()=>{const token=await credential.getToken('https://management.azure.com/.default',{abortSignal:abort.signal});abort.signal.throwIfAborted();if(!token?.token)throw Error('credential');
      const r=await fetchImpl(`https://management.azure.com${path}?api-version=2025-07-01`,{method,redirect:'error',signal:abort.signal,headers:{authorization:`Bearer ${token.token}`,accept:'application/json',...(body?{'content-type':'application/json'}:{})},...(body?{body:canonicalBytes(body).toString()}: {})});
      if(!r.ok||r.url&&new URL(r.url).origin!=='https://management.azure.com')throw Error('ARM status');
      const b=r.status===204?Buffer.alloc(0):await boundedResponseBytes(r,JSON_LIMIT,abort.signal);
      return b.length?decodeJson(b):null;};
    try{return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error('timeout'));},timeoutMs);})]);}
    catch{fail('Exact ARM outcome is uncertain. No mutation replay.','RENDERER_JOB_ARM_UNAVAILABLE');}finally{clearTimeout(timer);}
  }
  function owner(m,h){return {protocol:PROTOCOL,identity:m.identity,inputSha256:hashJson(m.identity),claimNonce:m.claimNonce,manifestSha256:h,jobResourceId:JOB};}
  async function slot(){const current=await store.readVersioned(ADMISSION);const v=current?decodeJson(current.bytes):{schemaVersion:1,transport:SLOT_TRANSPORT,owner:null};if(v.schemaVersion!==1||v.transport!==SLOT_TRANSPORT||!Object.hasOwn(v,'owner'))fail('Shared GPU slot is malformed.');return {current,value:v};}
  async function acquire(m,h){const s=await slot();if(s.value.owner!==null)fail('Existing shared GPU work owns admission.','RENDERER_JOB_BUSY');const value={schemaVersion:1,transport:SLOT_TRANSPORT,owner:owner(m,h)};const won=await store.compareAndSwap(ADMISSION,s.current?.etag??null,canonicalBytes(value));if(won?.swapped!==true)fail('Shared GPU admission race lost.','RENDERER_JOB_BUSY');}
  async function manifestFor(input){validateIdentity(input.identity);if(!UUID.test(input.claimNonce??''))fail('Renderer claim nonce missing.');const bytes=await store.read(pathsFor(input.identity).manifestName,{maxBytes:JSON_LIMIT});if(!bytes)return null;const m=validateManifest(bytes,config);if(!same(m.identity,input.identity)||m.claimNonce!==input.claimNonce||input.providerRequestBody!==undefined&&m.providerRequestBody!==input.providerRequestBody)fail('Renderer request namespace already bound.');return {m,h:hashBytes(bytes)};}
  const possiblyDispatched=error=>Object.assign(error instanceof Error?error:new Error('Renderer observation failed.'),{inferencePosted:true});
  const observePossiblyDispatched=input=>observe(input).catch(error=>{throw possiblyDispatched(error);});
  async function dispatch(input){
    input=structuredClone(input);
    if(config.enabled!==true)fail('Renderer Job is not enabled.','RENDERER_JOB_DISABLED');
    validateIdentity(input.identity);if(!UUID.test(input.claimNonce??''))fail('Fresh renderer claim UUID required.');validateProviderRequest(input.providerRequestBody,input.identity);
    const retained=await manifestFor(input).catch(error=>{throw possiblyDispatched(error);});if(retained)return observePossiblyDispatched(input); // Manifest winner alone may ever proceed.
    // On the shared T4 Job the slot is shared with SheetSage2; on its own Job it is renderer-only. While it is held, nothing is written and nothing
    // is spent: the caller may simply ask again. Only after this check does a manifest bind the request.
    if((await slot()).value.owner!==null)return {status:'not_dispatched',failureCode:'RENDERER_JOB_BUSY',retryable:true,inferenceStarted:false};
    const job=await arm('GET',JOB);validateReviewedJob(job,config.reviewedJob,JOB);
    const m={schemaVersion:1,protocol:PROTOCOL,identity:input.identity,claimNonce:input.claimNonce,providerRequestBody:input.providerRequestBody,providerRequestSha256:hashBytes(input.providerRequestBody),engineImageDigest:ENGINE_DIGEST,modelAccess:config.modelAccess,imageDigest:config.imageDigest,runtimeCommit:config.runtimeCommit,jobResourceId:JOB,executionTemplate:config.executionTemplate,executionTemplateSha256:hashJson(config.executionTemplate),sharedJobReadbackSha256:config.reviewedJobSha256,admissionProof:{sharedJobReadbackSha256:config.reviewedJobSha256,platformTimeoutSeconds:1800,workerHardTimeoutSeconds:1800,reviewedTemplateSha256:hashJson(config.reviewedJob.template)},limits:LIMITS,createdAt:input.createdAt??now()};
    const bytes=canonicalBytes(m);validateManifest(bytes,config);const h=hashBytes(bytes),p=pathsFor(m.identity),r=record(m,h);
    if((await store.create(p.manifestName,bytes,'application/json'))?.created!==true)return observePossiblyDispatched(input);
    let acquired=false,reservation,armed=false;
    try {
      await acquire(m,h);acquired=true;
      reservation=await budget.reserve({manifest:m,manifestSha256:h,input});
      if(!reservation?.receipt)fail('No aggregate reservation.','RENDERER_BUDGET_UNCONFIGURED');
      const a={...r,executionTemplateSha256:hashJson(executionTemplate(m,h)),financialReservation:reservation.receipt};
      // Budget handle never serialized: callbacks must expose only bounded receipt metadata.
      if((await create(`${p.dispatch}/dispatch_armed.json`,a))?.created!==true)return observePossiblyDispatched(input);
      armed=true;
      if(!same(await readJson(`${p.dispatch}/dispatch_armed.json`),a))fail('Renderer armed receipt readback differs.');
      if(await readJson(`${p.dispatch}/cancel_requested.json`)){await create(`${p.dispatch}/start_suppressed.json`,{...r,reason:'cancelled_before_start',inferenceStarted:false});return observe(input);}
      await budget.markDispatched({reservation,manifest:m,manifestSha256:h});
    } catch(e){
      // This sole manifest creator has not called ARM Start. Record positive local suppression,
      // retaining all financial reservations until separately evidenced settlement.
      await create(`${p.dispatch}/start_suppressed.json`,{...r,reason:armed?'budget_dispatch_not_started':acquired?'budget_not_started':'admission_not_started',inferenceStarted:false}).catch(()=>{});
      return {...await observe(input),failureCode:e.code??'RENDERER_ADMISSION_FAILED'};
    }
    try {
      const result=await arm('POST',`${JOB}/start`,executionTemplate(m,h));
      if(result?.id!==executionId(result?.name,JOB))fail('Renderer Start ACK has wrong execution.');
      await create(`${p.dispatch}/dispatch_ack.json`,{...r,executionName:result.name,executionId:result.id,acknowledgedAt:now()});
    } catch{return {status:'outcome_unknown',identity:m.identity,manifestSha256:h,reason:'start_acknowledgement_uncertain',slotReleased:false,costReservationPending:true};}
    return observePossiblyDispatched(input);
  }
  async function inspect(input){
    const found=await manifestFor(input);if(!found)return {status:'not_dispatched',slotReleased:false,costReservationPending:false};const {m,h}=found,p=pathsFor(m.identity);
    const controller=async leaf=>checkRecord(await readJson(`${p.dispatch}/${leaf}.json`),m,h);
    const armed=await controller('dispatch_armed'),suppressed=await controller('start_suppressed'),ack=await controller('dispatch_ack'),recovered=await controller('execution_recovered'),cancel=await controller('cancel_requested');
    const started=await readJson(`${p.evidence}/worker_started.json`),terminal=await readJson(`${p.evidence}/terminal.json`);
    for(const r of [started,terminal].filter(Boolean))verifyEvidence(r,m,h);
    const records=[ack,recovered,started,terminal].filter(Boolean),name=records[0]?.executionName;
    if(records.some(r=>r.executionName!==name||r.executionId!==executionId(name,JOB)))fail('Renderer execution identity conflict.');
    if((records.length||terminal)&&!armed||suppressed&&records.length)fail('Renderer start/terminal proof conflict.');
    let state=null,execution=null;
    const proof=await controller('terminal_observed');
    if(proof){if(proof.executionName!==name||proof.executionId!==executionId(name,JOB)||!TERMINAL.has(proof.executionStatus)||proof.executionTemplateSha256!==hashJson(executionTemplate(m,h)))fail('Renderer terminal ARM proof changed.');state=proof.executionStatus;}
    if(name&&!proof){
      try {execution=await arm('GET',executionId(name,JOB));if(execution.id!==executionId(name,JOB)||execution.name!==name||!same(normalizeExecutionTemplate(execution.properties?.template),executionTemplate(m,h)))fail('Renderer ARM execution/template mismatch.');state=execution.properties?.status??null;}
      catch(e){if(e.code!=='RENDERER_JOB_ARM_UNAVAILABLE')throw e;}
    }
    const terminalVerified=TERMINAL.has(state);
    const canRead=terminalVerified&&state==='Succeeded'&&terminal?.outcome==='succeeded';
    const raw=terminal?.rawResponse;
    if(terminal&&(!['succeeded','failed','cancelled','deadline_exceeded'].includes(terminal.outcome)||!terminal.progress||typeof terminal.progress.inferencePosted!=='boolean'))fail('Renderer terminal outcome/progress malformed.');
    if(terminal?.outcome==='succeeded'&&(!raw||!HEX.test(raw.sha256??'')||!Number.isSafeInteger(raw.bytes)||raw.bytes<1||raw.bytes>RAW_LIMIT||raw.complete!==true||raw.httpStatus!==200||terminal.progress.responseRetained!==true))fail('Renderer successful response binding missing.');
    const reconciled=await controller('slot_reconciled');
    if(reconciled&&(!proof&&!suppressed||reconciled.slotReleased!==true||reconciled.terminationProofSha256!==hashJson(proof??suppressed)))fail('Renderer slot release proof changed.');
    return {status:suppressed?'not_started':canRead?'response_available':terminalVerified?'failed':state==='Running'?'running':['Pending','Queued','Processing'].includes(state)?'queued':'outcome_unknown',identity:m.identity,manifestSha256:h,executionName:name??null,executionId:name?executionId(name,JOB):null,executionStatus:state,terminalVerified,cancelRequested:Boolean(cancel),slotReleased:Boolean(reconciled),costReservationPending:true,manifest:m,terminal,proof,suppressed,armed,canRead};
  }
  function summary(v){const {manifest,terminal,proof,suppressed,armed,canRead,...s}=v;return {...s,...terminal?{progress:terminal.progress,workerOutcome:terminal.outcome}: {}};}
  async function observe(input){return summary(await inspect(input));}
  async function retainedResponse(input){const v=await inspect(input);if(!v.canRead)return null;const b=await store.read(`${pathsFor(v.identity).evidence}/raw_response.json`,{maxBytes:RAW_LIMIT});if(!b||b.length!==v.terminal.rawResponse.bytes||hashBytes(b)!==v.terminal.rawResponse.sha256)fail('Renderer raw response integrity failed.');return {bytes:b,manifest:v.manifest,terminal:v.terminal,execution:{id:v.executionId,name:v.executionName,status:v.executionStatus,terminalVerified:true}};}
  async function cancel(input){const v=await inspect(input);if(!v.manifest)return summary(v);const {manifest:m,manifestSha256:h}=v,p=pathsFor(m.identity),r=record(m,h);await create(`${p.dispatch}/cancel_requested.json`,r);
    if(v.executionName&&!v.terminalVerified){const stop={...r,executionName:v.executionName,executionId:v.executionId};if((await create(`${p.dispatch}/stop_armed.json`,stop))?.created===true){try{await arm('POST',`${v.executionId}/stop`);await create(`${p.dispatch}/stop_ack.json`,stop);}catch{/* Never replay uncertain stop or release admission. */}}}return observe(input);}
  async function reconcile(input){let v=await inspect(input);if(!v.manifest)return summary(v);const m=v.manifest,h=v.manifestSha256,p=pathsFor(m.identity),r=record(m,h);
    if(!v.executionName&&v.armed&&!v.suppressed){
      // Read-only recovery. An empty/unpaginated list is NOT positive no-start proof.
      const list=await arm('GET',`${JOB}/executions`);const matches=(list?.value??[]).filter(e=>{try{return e.properties?.template&&same(normalizeExecutionTemplate(e.properties.template),executionTemplate(m,h));}catch{return false;}});
      if(matches.length>1)fail('More than one renderer execution matches an immutable request.');
      if(matches.length===1){const e=matches[0];if(e.id!==executionId(e.name,JOB))fail('Recovered execution outside Job.');await create(`${p.dispatch}/execution_recovered.json`,{...r,executionName:e.name,executionId:e.id});v=await inspect(input);}
    }
    if(v.terminalVerified&&!v.proof){await create(`${p.dispatch}/terminal_observed.json`,{...r,executionName:v.executionName,executionId:v.executionId,executionStatus:v.executionStatus,executionTemplateSha256:hashJson(executionTemplate(m,h)),observedAt:now()});v=await inspect(input);}
    if(!v.terminalVerified&&!v.suppressed)return {...summary(v),released:false};
    const s=await slot(),expected=owner(m,h);
    let released=false;if(same(s.value.owner,expected)){released=(await store.compareAndSwap(ADMISSION,s.current.etag,canonicalBytes({schemaVersion:1,transport:SLOT_TRANSPORT,owner:null})))?.swapped===true;if(!released)return {...summary(v),released:false};}
    else if(s.value.owner!==null)return {...summary(v),released:false}; // Never parse/clear another protocol's owner.
    await create(`${p.dispatch}/slot_reconciled.json`,{...r,terminationProofSha256:hashJson(v.proof??v.suppressed),slotReleased:true});
    return {...await observe(input),released};
  }
  return Object.freeze({configured:true,enabled:config.enabled===true,dispatch,observe,retainedResponse,cancel,reconcile});
}
