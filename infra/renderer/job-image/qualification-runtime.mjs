/** Fixed read-only qualification; distinct protocol, same exact allowed Blob leaves. */
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createRendererBlobStore,STORAGE_ACCOUNT,STORAGE_CONTAINER,WORKER_CLIENT_ID,MANIFEST_NAME} from './blob-store.mjs';
import {ENGINE_DIGEST,JOB_ID,JSON_LIMIT,UUID,HEX,MODEL_ACCESS_BASE,canonicalBytes,decodeJson,hashBytes,hashJson,executionId,same,fail} from '../../../services/control-plane/src/renderer-job-protocol.mjs';
export const QUALIFICATION_PROTOCOL='service-road-yue2-job-qualification-v1';
export function qualificationConfig(env){
  const c={protocol:env.RENDERER_PROTOCOL,manifestName:env.RENDERER_MANIFEST_NAME,manifestSha256:env.RENDERER_MANIFEST_SHA256,imageDigest:env.RENDERER_IMAGE_DIGEST,runtimeCommit:env.RENDERER_RUNTIME_COMMIT,executionName:env.CONTAINER_APP_JOB_EXECUTION_NAME,storageAccount:env.RENDERER_STORAGE_ACCOUNT,storageContainer:env.RENDERER_STORAGE_CONTAINER,clientId:env.RENDERER_MANAGED_IDENTITY_CLIENT_ID,storageTimeoutMs:10000};
  if(!MANIFEST_NAME.test(c.manifestName??'')||c.storageAccount!==STORAGE_ACCOUNT||c.storageContainer!==STORAGE_CONTAINER||c.clientId!==WORKER_CLIENT_ID||c.protocol!==QUALIFICATION_PROTOCOL||env.RENDERER_ENGINE_IMAGE_DIGEST!==ENGINE_DIGEST||env.RENDERER_JOB_RESOURCE_ID!==JOB_ID||env.CONTAINER_APP_JOB_NAME!=='sr-transcription-t4'||!/^sr-transcription-t4-[a-z0-9][a-z0-9-]{0,175}$/.test(c.executionName??'')||!HEX.test(c.manifestSha256??'')||!/^sha256:[a-f0-9]{64}$/.test(c.imageDigest??'')||c.imageDigest===ENGINE_DIGEST||!/^([a-f0-9]{40})$/.test(c.runtimeCommit??''))fail('Qualification pins missing.');
  return c;
}
/** Pure preparation only: no write, dispatch, financial permission or guessed pin. */
export function qualificationBaseTemplate(pins) {
  if (!/^srdawcpua4211249wus3\.azurecr\.io\/[a-z0-9][a-z0-9/_.-]*$/.test(pins.imageRepository??'') ||
      !/^sha256:[a-f0-9]{64}$/.test(pins.imageDigest??'') || pins.imageDigest===ENGINE_DIGEST ||
      !/^[a-f0-9]{40}$/.test(pins.runtimeCommit??'')) fail('Actual qualification image/runtime pins required.');
  const env={RENDERER_PROTOCOL:QUALIFICATION_PROTOCOL,RENDERER_ENGINE_IMAGE_DIGEST:ENGINE_DIGEST,
    RENDERER_JOB_RESOURCE_ID:JOB_ID,RENDERER_IMAGE_DIGEST:pins.imageDigest,RENDERER_RUNTIME_COMMIT:pins.runtimeCommit,
    RENDERER_STORAGE_ACCOUNT:STORAGE_ACCOUNT,RENDERER_STORAGE_CONTAINER:STORAGE_CONTAINER,
    RENDERER_MANAGED_IDENTITY_CLIENT_ID:WORKER_CLIENT_ID};
  return {containers:[{name:'worker',image:`${pins.imageRepository}@${pins.imageDigest}`,
    command:['/usr/bin/python3','-I','-B','/opt/service-road/infra/renderer/job-image/qualification-supervisor.py'],
    env:Object.entries(env).map(([name,value])=>({name,value})),resources:{cpu:8,memory:'56Gi'}}]};
}
export function qualificationExecutionTemplate(manifest,manifestSha256) {
  if(!HEX.test(manifestSha256??''))fail('Qualification manifest hash required.');
  const t=structuredClone(manifest.executionTemplate);
  t.containers[0].env.push({name:'RENDERER_MANIFEST_NAME',value:`transcription-dispatch/${manifest.songId}/${manifest.requestId}/manifest.json`},{name:'RENDERER_MANIFEST_SHA256',value:manifestSha256});
  return t;
}
function validate(bytes,c) {
  const m=decodeJson(bytes);
  const keys=['schemaVersion','protocol','songId','requestId','claimNonce','jobResourceId','engineImageDigest','imageRepository','imageDigest','runtimeCommit','modelAccess','hardTimeoutSeconds','retentionSeconds','executionTemplate','executionTemplateSha256','sharedJobReadbackSha256'];
  if(!same(Object.keys(m).sort(),keys.sort())||!canonicalBytes(m).equals(bytes)||hashBytes(bytes)!==c.manifestSha256||m.schemaVersion!==1||m.protocol!==QUALIFICATION_PROTOCOL||!UUID.test(m.songId??'')||!UUID.test(m.requestId??'')||!UUID.test(m.claimNonce??'')||m.jobResourceId!==JOB_ID||m.engineImageDigest!==ENGINE_DIGEST||m.imageDigest!==c.imageDigest||m.runtimeCommit!==c.runtimeCommit||!same(m.modelAccess,MODEL_ACCESS_BASE)||m.hardTimeoutSeconds!==300||m.retentionSeconds!==75||c.manifestName!==`transcription-dispatch/${m.songId}/${m.requestId}/manifest.json`||!HEX.test(m.sharedJobReadbackSha256??'')||!same(m.executionTemplate,qualificationBaseTemplate(m))||hashJson(m.executionTemplate)!==m.executionTemplateSha256) fail('Qualification manifest changed.');
  return m;
}
export async function probe({signal,budgetMs,spawnImpl=spawn}){
 const child=spawnImpl('/usr/bin/python3',['-I','-B','/opt/service-road/infra/renderer/job-image/qualify.py'],{cwd:'/app',shell:false,detached:false,stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/bin:/bin',RENDERER_QUALIFICATION_BUDGET_MS:String(budgetMs)}});
 const chunks=[];let n=0;const abort=()=>{child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),1000).unref();};signal.addEventListener('abort',abort,{once:true});
 try{return await new Promise((resolve,reject)=>{child.stdout.on('data',chunk=>{n+=chunk.length;if(n>65536){abort();reject(Error('Qualification output bound'));}else chunks.push(chunk);});child.once('error',reject);child.once('close',code=>{if(signal.aborted)return reject(signal.reason);if(code!==0)return reject(Error('Qualification failed'));try{resolve(decodeJson(Buffer.concat(chunks),65536));}catch(e){reject(e);}});if(signal.aborted)abort();});}
 finally{signal.removeEventListener('abort',abort);child.kill('SIGTERM');}
}
export async function executeQualification({config:c,store=createRendererBlobStore(c),runProbe=probe,signal,budgetMs=225000}={}){
 if(!Number.isSafeInteger(budgetMs)||budgetMs<1||budgetMs>225000)fail('Qualification deadline invalid.');const control=new AbortController(),timer=setTimeout(()=>control.abort(Error('qualification deadline')),budgetMs),external=()=>control.abort(signal.reason);signal?.addEventListener('abort',external,{once:true});if(signal?.aborted)external();
 let binding,names,claimed=false,outcome='failed',evidence=null;
 try{control.signal.throwIfAborted();const m=validate(await store.read(c.manifestName,{maxBytes:JSON_LIMIT}),c);names=`transcription-job-evidence/${m.songId}/${m.requestId}`;
 binding={schemaVersion:1,protocol:QUALIFICATION_PROTOCOL,songId:m.songId,requestId:m.requestId,claimNonce:m.claimNonce,manifestSha256:c.manifestSha256,engineImageDigest:ENGINE_DIGEST,imageDigest:c.imageDigest,runtimeCommit:c.runtimeCommit,jobResourceId:JOB_ID,executionName:c.executionName,executionId:executionId(c.executionName),sharedJobReadbackSha256:m.sharedJobReadbackSha256,executionTemplateSha256:hashJson(qualificationExecutionTemplate(m,c.manifestSha256))};
 const claim=canonicalBytes({...binding,qualificationStarted:true,inferencePosted:false});if((await store.create(`${names}/worker_started.json`,claim))?.created!==true)return {exitCode:1,outcome:'duplicate_or_unknown_claim'};claimed=true;if(!(await store.read(`${names}/worker_started.json`))?.equals(claim))throw Error('claim readback');
 evidence=await runProbe({signal:control.signal,budgetMs});control.signal.throwIfAborted();if(evidence.kind!=='renderer-image-model-read-only-qualification-v1'||evidence.modelInitialized!==false||evidence.inferencePosted!==false||evidence.mount?.readOnly!==true||!HEX.test(evidence.model?.sha256??'')||!HEX.test(evidence.buildSecurityReceipt?.sha256??''))throw Error('qualification result');outcome='succeeded';
 }catch{outcome=control.signal.aborted?'deadline_or_cancelled':'failed';}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',external);}
 if(claimed){const bytes=canonicalBytes({...binding,outcome,inferencePosted:false,evidence});const name=`${names}/runtime_${hashBytes(c.executionName)}.json`;try{await store.create(name,bytes);if(!(await store.read(name))?.equals(bytes))throw Error('readback');const terminal=canonicalBytes({...binding,outcome,inferencePosted:false,runtimeEvidenceSha256:hashBytes(bytes),runtimeEvidenceName:name});await store.create(`${names}/terminal.json`,terminal);if(!(await store.read(`${names}/terminal.json`))?.equals(terminal))throw Error('readback');}catch{return {exitCode:1,outcome:'retention_failed'};}}
 return {exitCode:outcome==='succeeded'?0:1,outcome};
}
async function main(){if(process.argv.length!==3||process.argv[2]!=='--supervised'||process.platform!=='linux')return 1;const c=qualificationConfig(process.env),ms=Number(process.env.RENDERER_INTERNAL_BUDGET_MS);if(!Number.isInteger(ms)||ms<1||ms>225000)return 1;const ctl=new AbortController();process.once('SIGTERM',()=>ctl.abort(Error('supervisor stop')));process.once('SIGINT',()=>ctl.abort(Error('supervisor stop')));return (await executeQualification({config:c,signal:ctl.signal,budgetMs:ms})).exitCode;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{process.exitCode=await main();}catch{process.exitCode=1;}}
