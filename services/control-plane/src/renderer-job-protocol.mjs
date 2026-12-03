/** Renderer-only exchange. Physical transcription paths do not change protocol identity. */
import { createHash } from 'node:crypto';
export const PROTOCOL = 'service-road-yue2-job-v1';
export const RAW_LIMIT = 96 * 1024 ** 2;
export const JSON_LIMIT = 1024 ** 2;
export const META_LIMIT = 8 * 1024 ** 2;
export const ENGINE_EXECUTABLE_SHA256 = 'cc1fca205dfbc067c0e62352a13c413f58587ed7f57cfb44dbc17cf1e33687d7';
export const ENGINE_DIGEST = 'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65';
export const JOB_ID = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-transcription-t4';
/** Renderer Job resource ids may be configured, but only to a Microsoft.App Job in the same
 * reviewed subscription and resource group. JOB_ID stays the backward-compatible default. */
const JOB_PREFIX='/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/';
export const DEFAULT_JOB_ID = JOB_ID;
export function validateJobResourceId(value){
  if(typeof value!=='string'||!value.startsWith(JOB_PREFIX)||!/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(value.slice(JOB_PREFIX.length)))fail('Renderer Job resource id must be a Microsoft.App job in the reviewed resource group.','RENDERER_JOB_UNCONFIGURED');
  return value;
}
export const jobNameOf=value=>validateJobResourceId(value).slice(JOB_PREFIX.length);
export const JOB_ENVIRONMENT_ID='/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/managedEnvironments/<container-env>';
export const MODEL_VOLUME=Object.freeze({name:'yue2-models',storageName:'serviceroad-yue2-models-ro',storageType:'AzureFile'});
export const MODEL_MOUNT=Object.freeze({volumeName:'yue2-models',mountPath:'/models/Yue2-3B-Q4_0',subPath:'Yue2-3B-Q4_0'});
export const MODEL_ACCESS_BASE=Object.freeze({version:'inherited-read-only-azure-file-v1',storageName:'serviceroad-yue2-models-ro',volumeName:'yue2-models',mountPath:'/models/Yue2-3B-Q4_0',subPath:'Yue2-3B-Q4_0',accessMode:'ReadOnly',modelFile:'yue2-3b-q4_0.gguf'});
export function validateModelAccess(value){
  if(!value||!same(Object.keys(value).sort(),[...Object.keys(MODEL_ACCESS_BASE),'modelSha256','qualificationEvidenceSha256','inheritanceQualified'].sort())||Object.entries(MODEL_ACCESS_BASE).some(([k,v])=>value[k]!==v)||!HEX.test(value.modelSha256??'')||!HEX.test(value.qualificationEvidenceSha256??'')||value.inheritanceQualified!==true)fail('Actual model hash and inherited read-only mount qualification are required.','RENDERER_MODEL_ACCESS_UNQUALIFIED');
  return value;
}
/** Narrow infrastructure distinction only. Never use to normalize submitted overrides.
 * Missing optional ARM readback fields are not model-access proof: pinned qualification
 * and per-worker file/mount checks remain mandatory. */
export function stripExactInheritedModelMount(value,{required=false}={}){
  const t=structuredClone(value),workers=t?.containers?.filter(c=>c.name==='worker')??[];
  if(workers.length!==1)fail('Inherited model mount must identify the exact worker.');
  const hasVolume=Array.isArray(t.volumes)&&t.volumes.length>0,hasMount=Array.isArray(workers[0].volumeMounts)&&workers[0].volumeMounts.length>0;
  if(hasVolume!==hasMount)fail('Partial inherited model mount evidence is forbidden.');
  if(required&&(!hasVolume||!hasMount))fail('Saved Job lacks exact approved inherited mount.');
  if(hasVolume&&!same(t.volumes,[MODEL_VOLUME])||hasMount&&!same(workers[0].volumeMounts,[MODEL_MOUNT]))fail('Inherited model mount differs from exact approved read-only source.');
  if(t.containers.some(c=>c!==workers[0]&&c.volumeMounts?.length)||t.initContainers?.some(c=>c.volumeMounts?.length))fail('Unexpected inherited model consumer.');
  if(Object.hasOwn(t,'volumes')){if(!hasVolume&&t.volumes!==null&&!(Array.isArray(t.volumes)&&t.volumes.length===0))fail('Malformed inherited volumes.');delete t.volumes;}
  if(Object.hasOwn(workers[0],'volumeMounts')){if(!hasMount&&workers[0].volumeMounts!==null&&!(Array.isArray(workers[0].volumeMounts)&&workers[0].volumeMounts.length===0))fail('Malformed inherited mounts.');delete workers[0].volumeMounts;}
  return t;
}
export const LIMITS = Object.freeze({hardTimeoutSeconds:1800,retentionSeconds:75,startupSeconds:180,maxResponseBytes:RAW_LIMIT,maxMetadataBytes:META_LIMIT,maxOutputSeconds:300});
export const MANIFEST_ENV='RENDERER_MANIFEST_NAME', MANIFEST_HASH_ENV='RENDERER_MANIFEST_SHA256';
export const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const HEX=/^[a-f0-9]{64}$/;
export const fail=(message,code='RENDERER_JOB_INTEGRITY')=>{throw Object.assign(new Error(message),{code});};
export const hashBytes=value=>createHash('sha256').update(value).digest('hex');
export function canonicalBytes(value) {
  const seen=new Set();
  function walk(v,depth=0) {
    if(depth>64) fail('Renderer JSON nesting bound exceeded.');
    if(v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)) return v;
    if(!v||typeof v!=='object'||seen.has(v)||!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype) fail('Renderer data must be finite JSON.');
    seen.add(v);
    const result=Array.isArray(v)?v.map(x=>walk(x,depth+1)):Object.fromEntries(Object.keys(v).sort().map(k=>[k,walk(v[k],depth+1)]));
    seen.delete(v);return result;
  }
  return Buffer.from(JSON.stringify(walk(value)));
}
export const hashJson=value=>hashBytes(canonicalBytes(value));
export const same=(a,b)=>canonicalBytes(a).equals(canonicalBytes(b));
export function decodeJson(bytes,max=JSON_LIMIT) {
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>max) fail('Renderer retained byte bound exceeded.');
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));} catch {fail('Renderer retained JSON is malformed.');}
}
export function validateIdentity(identity) {
  if(!identity||!same(Object.keys(identity).sort(),['attemptId','generationId','requestId','songId','sourcePlanSha256'])) fail('Renderer identity fields differ.');
  for(const k of ['songId','requestId','generationId','attemptId']) if(!UUID.test(identity[k]??'')) fail('Renderer identity requires canonical UUIDs.');
  if(!HEX.test(identity.sourcePlanSha256??'')) fail('Renderer source plan hash missing.');
  return structuredClone(identity);
}
export function pathsFor(identity) {
  validateIdentity(identity);const suffix=`${identity.songId}/${identity.requestId}`;
  return {dispatch:`transcription-dispatch/${suffix}`,evidence:`transcription-job-evidence/${suffix}`,manifestName:`transcription-dispatch/${suffix}/manifest.json`};
}
export function executionId(name,jobResourceId=JOB_ID) {
  if(typeof name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}$/.test(name)) fail('Renderer execution name malformed.');
  return `${validateJobResourceId(jobResourceId)}/executions/${name}`;
}
export function validateProviderRequest(body,identity) {
  if(typeof body!=='string'||Buffer.byteLength(body)>JSON_LIMIT/2) fail('Renderer provider request exceeds manifest budget.');
  const p=decodeJson(Buffer.from(body));
  if(p.model!=='yue2-q4'||p.client_generation_id!==identity.generationId||!HEX.test(p.submitted_request_sha256??'')||!p.request?.options) fail('Renderer provider request identity changed.');
  const expected=hashBytes(JSON.stringify({model:p.model,client_generation_id:p.client_generation_id,request:p.request}));
  if(expected!==p.submitted_request_sha256) fail('Renderer submitted request hash differs.');
  const abc=p.request.options.abc;
  if(abc&&p.submitted_abc_sha256!==hashBytes(abc)||!abc&&p.submitted_abc_sha256) fail('Renderer submitted ABC hash differs.');
  if(typeof p.request.lyrics!=='string'||typeof p.request.options.style!=='string'||!Number.isInteger(p.request.options.semantic_max_tokens)||p.request.options.semantic_max_tokens<1||p.request.options.semantic_max_tokens>32768) fail('Renderer full request settings invalid.');
  if(Object.keys(p).some(k=>!['model','client_generation_id','request','submitted_request_sha256','submitted_abc_sha256'].includes(k))) fail('Renderer provider envelope contains unsupported outputs or fields.');
  return p;
}
export function validateBaseTemplate(template,pins) {
  if(!same(Object.keys(template??{}),['containers'])||!Array.isArray(template.containers)||template.containers.length!==1) fail('Renderer requires exactly one worker.');
  const c=template.containers[0];
  if(!same(Object.keys(c).sort(),['command','env','image','name','resources'])||c.name!=='worker'||c.image!==`${pins.imageRepository}@${pins.imageDigest}`||
     !same(c.command,['/usr/bin/python3','/opt/service-road/infra/renderer/job-image/supervisor.py'])||!same(c.resources,{cpu:8,memory:'56Gi'})) fail('Renderer exact execution template changed.');
  const expected={RENDERER_PROTOCOL:PROTOCOL,RENDERER_ENGINE_IMAGE_DIGEST:ENGINE_DIGEST,RENDERER_IMAGE_DIGEST:pins.imageDigest,RENDERER_RUNTIME_COMMIT:pins.runtimeCommit,RENDERER_JOB_RESOURCE_ID:validateJobResourceId(pins.jobResourceId),
    RENDERER_STORAGE_ACCOUNT:pins.storageAccount,RENDERER_STORAGE_CONTAINER:pins.storageContainer,RENDERER_MANAGED_IDENTITY_CLIENT_ID:pins.clientId,
    RENDERER_MODEL_SHA256:pins.modelAccess.modelSha256,RENDERER_MODEL_ACCESS_SHA256:hashJson(pins.modelAccess),
    RENDERER_HARD_TIMEOUT_SECONDS:'1800',RENDERER_RETENTION_GRACE_SECONDS:'75',RENDERER_STARTUP_TIMEOUT_SECONDS:'180'};
  if(!Array.isArray(c.env)||c.env.length!==Object.keys(expected).length||new Set(c.env.map(x=>x.name)).size!==c.env.length||c.env.some(e=>!same(Object.keys(e).sort(),['name','value'])||expected[e.name]!==e.value)) fail('Renderer environment is not the exact reviewed allowlist.');
  return template;
}
export function validatePins(p) {
  validateModelAccess(p.modelAccess);
  validateJobResourceId(p.jobResourceId);
  if(p.engineImageDigest!==ENGINE_DIGEST||!/^sha256:[a-f0-9]{64}$/.test(p.imageDigest??'')||p.imageDigest===ENGINE_DIGEST||!/^srdawcpua4211249wus3\.azurecr\.io\/[a-z0-9][a-z0-9/_.-]*$/.test(p.imageRepository??'')||!/^([a-f0-9]{40})$/.test(p.runtimeCommit??'')||p.clientId!=='10eb8cc4-577b-49ea-a89e-823183d3122a'||p.storageAccount!=='<storage-account>'||p.storageContainer!=='service-road-assets') fail('Actual renderer image/runtime/storage pins are required.','RENDERER_JOB_UNCONFIGURED');
  return p;
}
export function executionTemplate(manifest,manifestSha256) {
  if(!HEX.test(manifestSha256)) fail('Renderer manifest hash malformed.');
  const t=structuredClone(manifest.executionTemplate);
  t.containers[0].env.push({name:MANIFEST_ENV,value:pathsFor(manifest.identity).manifestName},{name:MANIFEST_HASH_ENV,value:manifestSha256});
  return t;
}
export function validateManifest(bytes,expected={}) {
  const m=decodeJson(bytes);
  if(!canonicalBytes(m).equals(bytes)||m.schemaVersion!==1||m.protocol!==PROTOCOL||!UUID.test(m.claimNonce??'')||m.engineImageDigest!==ENGINE_DIGEST||!/^sha256:[a-f0-9]{64}$/.test(m.imageDigest??'')||!/^([a-f0-9]{40})$/.test(m.runtimeCommit??'')||!same(m.limits,LIMITS)) fail('Renderer manifest configuration or canonical bytes changed.');
  validateIdentity(m.identity);validateProviderRequest(m.providerRequestBody,m.identity);
  if(hashBytes(m.providerRequestBody)!==m.providerRequestSha256||hashJson(m.executionTemplate)!==m.executionTemplateSha256||!HEX.test(m.sharedJobReadbackSha256??'')||!m.admissionProof||m.admissionProof.sharedJobReadbackSha256!==m.sharedJobReadbackSha256||typeof m.createdAt!=='string'||!Number.isFinite(Date.parse(m.createdAt))) fail('Renderer manifest request/template/admission binding changed.');
  const env=Object.fromEntries(m.executionTemplate?.containers?.[0]?.env?.map(e=>[e.name,e.value])??[]);
  const pins={...m,imageRepository:m.executionTemplate?.containers?.[0]?.image?.split('@')[0],clientId:env.RENDERER_MANAGED_IDENTITY_CLIENT_ID,storageAccount:env.RENDERER_STORAGE_ACCOUNT,storageContainer:env.RENDERER_STORAGE_CONTAINER};
  validatePins(pins);validateBaseTemplate(m.executionTemplate,pins);
  for(const key of ['engineImageDigest','imageDigest','runtimeCommit','jobResourceId']) if(expected[key]!==undefined&&m[key]!==expected[key]) fail(`Renderer manifest ${key} differs.`);
  for(const [key,val] of [['modelSha256',m.modelAccess.modelSha256],['modelAccessSha256',hashJson(m.modelAccess)],['clientId',pins.clientId],['storageAccount',pins.storageAccount],['storageContainer',pins.storageContainer],['manifestName',pathsFor(m.identity).manifestName],['manifestSha256',hashBytes(bytes)]]) if(expected[key]!==undefined&&expected[key]!==val) fail(`Renderer manifest ${key} differs.`);
  return m;
}
export function evidenceBinding(manifest,manifestSha256,executionName) {
  return {schemaVersion:1,protocol:PROTOCOL,identity:manifest.identity,claimNonce:manifest.claimNonce,manifestSha256,providerRequestSha256:manifest.providerRequestSha256,engineImageDigest:manifest.engineImageDigest,imageDigest:manifest.imageDigest,runtimeCommit:manifest.runtimeCommit,modelSha256:manifest.modelAccess.modelSha256,modelAccessSha256:hashJson(manifest.modelAccess),jobResourceId:manifest.jobResourceId,executionName,executionId:executionId(executionName,manifest.jobResourceId),executionTemplateSha256:hashJson(executionTemplate(manifest,manifestSha256))};
}
export function verifyEvidence(record,manifest,manifestSha256) {
  const expected=evidenceBinding(manifest,manifestSha256,record?.executionName);
  for(const [key,value] of Object.entries(expected)) if(!same(record[key]??null,value)) fail(`Renderer evidence ${key} changed.`);
  return record;
}
export async function boundedResponseBytes(response,max=RAW_LIMIT,signal) {
  if(!Number.isSafeInteger(max)||max<1||max>RAW_LIMIT) fail('Renderer response limit invalid.');
  const declared=response.headers?.get?.('content-length');
  if(declared!==null&&declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>max)) fail('Renderer response too large.','RENDERER_RESPONSE_LIMIT');
  if(!response.body?.getReader) fail('Renderer response has no bounded stream.');
  const reader=response.body.getReader(),chunks=[];let n=0;
  const read=()=>signal?new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason??Error('aborted'));signal.addEventListener('abort',abort,{once:true});Promise.resolve(reader.read()).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));if(signal.aborted)abort();}):reader.read();
  const cancel=()=>{void reader.cancel(signal?.reason).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try {for(;;){signal?.throwIfAborted();const {done,value}=await read();if(done)break;if(!(value instanceof Uint8Array))fail('Renderer response stream invalid.');n+=value.byteLength;if(n>max)fail('Renderer response too large.','RENDERER_RESPONSE_LIMIT');chunks.push(Buffer.from(value));}signal?.throwIfAborted();if(declared!=null&&Number(declared)!==n)fail('Renderer response length mismatch.');return Buffer.concat(chunks,n);}
  finally {signal?.removeEventListener('abort',cancel);void reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{}}
}
