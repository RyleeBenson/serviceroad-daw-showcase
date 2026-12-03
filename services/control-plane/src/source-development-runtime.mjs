import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { SOURCE_DEVELOPMENT_PROTOCOL } from './source-development-budget-policy.mjs';
export const SOURCE_DEVELOPMENT_OPERATION = 'source_developed_recording';
export const SOURCE_DEVELOPMENT_LIMITS = Object.freeze({ source:512*1024*1024, evidence:16*1024*1024, request:4*1024*1024, artifact:64*1024*1024 });
export const sdHash = value => sha256Hex(stableJson(value));
export const sdEqual = (a,b) => stableJson(a) === stableJson(b);
// Compare authenticated UUID identities without rewriting retained bytes/hashes.
export function sdSameUuid(left,right) {
 if(typeof left!=='string'||typeof right!=='string'||left.length!==36||right.length!==36)return false;
 try{return requireUuid(left,'identity')===requireUuid(right,'identity');}
 catch(error){if(error instanceof HttpError&&error.code==='invalid_request')return false;throw error;}
}
export function sdFail(message,code='source_development_integrity_changed') { throw new HttpError(409,code,message); }
export function sdRequire(ok,message,code) { if(!ok)sdFail(message,code); }
export function sdRelative(value) {
  sdRequire(typeof value==='string'&&value.length<=1024&&value.split('/').every(p=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(p)&&p!=='.'&&p!=='..'),'Invalid source-development artifact path.'); return value;
}
export function sourceDevelopmentBlobPaths(id) { requireUuid(id,'jobId'); return {request:`source-development-jobs/v1/requests/${id}/`,output:`source-development-jobs/v1/outputs/${id}/`}; }
export function normalizeSourceDevelopmentTemplate(value) {
 const copy=structuredClone(value);
 sdRequire(copy&&!copy.initContainers?.length&&!copy.volumes?.length&&Array.isArray(copy.containers)&&copy.containers.length===1,'Exactly one reviewed GPU container and no extra mounts are required.');
 delete copy.initContainers;delete copy.volumes;
 const c=copy.containers[0];delete c.imageType;if(c.resources?.ephemeralStorage==='')delete c.resources.ephemeralStorage;
 if(!c.args?.length)delete c.args;
 sdRequire(Array.isArray(c.env??[])&&new Set((c.env??[]).map(x=>x.name)).size===(c.env??[]).length,'Runtime environment names must be unique.');
 c.env=[...(c.env??[])].sort((a,b)=>a.name.localeCompare(b.name));return copy;
}
// Template hash excludes launch-only integrity values to avoid a self-hash.
// All excluded fields are populated from the exact bound request/admission.
export function sourceDevelopmentTemplateSha256(template) {
 const t=normalizeSourceDevelopmentTemplate(template);
 t.containers[0].env=t.containers[0].env.filter(x=>!['WAVEFORM_TEMPLATE_SHA256','WAVEFORM_REQUEST_BLOB','WAVEFORM_REQUEST_SHA256','WAVEFORM_OUTPUT_PREFIX','WAVEFORM_ADMISSION_SHA256'].includes(x.name));
 return sdHash(t);
}
export function assertSourceDevelopmentRuntime(config) {
 const r=config?.runtimeBinding,q=config?.qualification;
 sdRequire(config?.protocol===SOURCE_DEVELOPMENT_PROTOCOL&&config.executionMode==='private_audition_candidate'&&config.artifactReviewed===true
  &&config.qualified===false&&q?.stage==='artifact_reviewed'&&q.operation===SOURCE_DEVELOPMENT_OPERATION,'An artifact-reviewed private audition is required; prior reconstruction qualification is not source-development admission.','source_development_runtime_not_admitted');
 sdRequire(/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/sr-waveform-probe-t4$/i.test(config.jobResourceId??''),'Use the exact existing reviewed GPU Job.');
 sdRequire(r&&['engineSha256','semanticEngineSha256','templateSha256','hostManifestSha256'].every(k=>/^[a-f0-9]{64}$/.test(r[k]??''))
  &&/^[a-f0-9]{40}$/.test(r.nativeSourceCommit??'')&&r.device==='cuda'&&r.attention==='eager'&&Number.isSafeInteger(r.threads)&&r.threads>=1&&r.threads<=8&&r.narSteps===32
  &&Number.isSafeInteger(r.deadlineSeconds)&&r.deadlineSeconds>0&&r.deadlineSeconds<config.hardJobTimeoutSeconds
  &&Number.isSafeInteger(config.hardJobTimeoutSeconds)&&config.hardJobTimeoutSeconds<=2700,'Exact binaries, model source, explicit CUDA runtime and reviewed deadlines are required.');
 sdRequire(path.isAbsolute(config.workRoot??'')&&path.isAbsolute(config.ffmpegPath??''),'Absolute server-owned source-preparation paths are required.');
 const base=normalizeSourceDevelopmentTemplate(config.baseJobTemplate),execution=normalizeSourceDevelopmentTemplate(config.jobTemplate),b=base.containers[0],c=execution.containers[0];
 sdRequire(b.image==='srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3','The persistent original waveform image must stay unchanged.');
 sdRequire(c.image===r.imageDigest&&/^srdawcpua4211249wus3\.azurecr\.io\/[a-z0-9/_-]+@sha256:[a-f0-9]{64}$/.test(c.image??'')
  &&sdEqual(c.command,['python3','/opt/source-development/transport/new_operation_host.py'])&&!c.args,'Use the exact reviewed new-operation entrypoint and immutable execution-only image.');
 const shape=structuredClone(execution);for(const k of ['image','command','args','env']){if(Object.hasOwn(b,k))shape.containers[0][k]=b[k];else delete shape.containers[0][k];}
 sdRequire(sdEqual(shape,base),'New-operation overrides cannot change persistent Job allocation, identity, mounts or container name.');
 sdRequire(!c.env.some(x=>['WAVEFORM_REQUEST_BLOB','WAVEFORM_REQUEST_SHA256','WAVEFORM_OUTPUT_PREFIX','WAVEFORM_ADMISSION_SHA256','WAVEFORM_TEMPLATE_SHA256'].includes(x.name)),'Per-attempt variables must not be present in the base execution template.');
 const env=Object.fromEntries(c.env.map(x=>[x.name,x.value]));
 sdRequire(env.WAVEFORM_IMAGE_DIGEST===r.imageDigest&&env.WAVEFORM_RUN_TIMEOUT===String(r.deadlineSeconds)&&env.WAVEFORM_MODELS==='/opt/waveform/models'
  &&env.WAVEFORM_ACCEPTED_RUNNER==='/opt/waveform/runner.py'&&path.posix.isAbsolute(env.WAVEFORM_WORK_ROOT??'')
  &&/^[a-f0-9-]{36}$/.test(env.WAVEFORM_CLIENT_ID??'')&&/^[a-z0-9]{3,24}$/.test(env.WAVEFORM_STORAGE_ACCOUNT??'')&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.WAVEFORM_CONTAINER??''),'Exact existing storage/identity, native paths and runner timeout must be bound in the reviewed template.');
 sdRequire(sourceDevelopmentTemplateSha256(execution)===r.templateSha256,'Reviewed execution template hash changed.');
 sdRequire(config.artifactReview&&sdHash(config.artifactReview)===config.artifactReviewSha256&&config.artifactReview.stage==='artifact_reviewed'
  &&config.artifactReview.operation===SOURCE_DEVELOPMENT_OPERATION&&sdEqual(config.artifactReview.runtimeBinding,r)
  &&config.artifactReview.ownerAccepted===false&&config.artifactReview.runtimeQualified===false,'Complete immutable artifact review must bind this exact runtime without inventing qualification.');
 sdRequire(config.reviewedJob&&sdHash(config.reviewedJob)===config.sharedJobReadbackSha256,'Exact reviewed persistent Job readback is required.');
 const reviewed=config.reviewedJob,configuration=reviewed.configuration;
 sdRequire(reviewed.id===config.jobResourceId&&sdEqual(reviewed.template,base)&&configuration?.triggerType==='Manual'&&configuration.replicaTimeout===config.hardJobTimeoutSeconds&&configuration.replicaRetryLimit===0&&configuration.manualTriggerConfig?.parallelism===1&&configuration.manualTriggerConfig?.replicaCompletionCount===1,'Reviewed persistent Job snapshot must bind the exact singleton, zero-retry allocation and hard deadline.');
 sdRequire(sdHash(base)===config.baseJobTemplateSha256,'Reviewed persistent template hash changed.');
 return config;
}
export async function loadSourceDevelopmentRuntime(env=process.env,{read=readFile}={}) {
 const inline=env.CONTROL_SOURCE_DEVELOPMENT_RUNTIME_JSON,file=env.CONTROL_SOURCE_DEVELOPMENT_RUNTIME_FILE;
 sdRequire(Boolean(inline)!==Boolean(file),'Exactly one reviewed source-development runtime configuration is required.','source_development_runtime_not_configured');
 const bytes=inline?Buffer.from(inline):await read(file);sdRequire(bytes.length<=256*1024,'Runtime configuration exceeds its bound.');return assertSourceDevelopmentRuntime(JSON.parse(bytes));
}
