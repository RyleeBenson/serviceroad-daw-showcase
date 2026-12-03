import {randomUUID} from 'node:crypto';
import {PROTOCOL,ENGINE_DIGEST,JOB_ID,hashJson,hashBytes,canonicalBytes,MODEL_ACCESS_BASE,MODEL_VOLUME,MODEL_MOUNT} from '../src/renderer-job-protocol.mjs';
export function config(){
  const c={enabled:true,jobResourceId:JOB_ID,engineImageDigest:ENGINE_DIGEST,imageRepository:'srdawcpua4211249wus3.azurecr.io/renderer-job-test',imageDigest:'sha256:'+'a'.repeat(64),runtimeCommit:'b'.repeat(40),clientId:'10eb8cc4-577b-49ea-a89e-823183d3122a',storageAccount:'<storage-account>',storageContainer:'service-road-assets',timeoutMs:100};
  c.modelAccess={...MODEL_ACCESS_BASE,modelSha256:'e'.repeat(64),qualificationEvidenceSha256:'f'.repeat(64),inheritanceQualified:true};
  const values={RENDERER_PROTOCOL:PROTOCOL,RENDERER_ENGINE_IMAGE_DIGEST:ENGINE_DIGEST,RENDERER_IMAGE_DIGEST:c.imageDigest,RENDERER_RUNTIME_COMMIT:c.runtimeCommit,RENDERER_JOB_RESOURCE_ID:JOB_ID,RENDERER_STORAGE_ACCOUNT:c.storageAccount,RENDERER_STORAGE_CONTAINER:c.storageContainer,RENDERER_MANAGED_IDENTITY_CLIENT_ID:c.clientId,RENDERER_MODEL_SHA256:c.modelAccess.modelSha256,RENDERER_MODEL_ACCESS_SHA256:hashJson(c.modelAccess),RENDERER_HARD_TIMEOUT_SECONDS:'1800',RENDERER_RETENTION_GRACE_SECONDS:'75',RENDERER_STARTUP_TIMEOUT_SECONDS:'180'};
  c.executionTemplate={containers:[{name:'worker',image:`${c.imageRepository}@${c.imageDigest}`,command:['/usr/bin/python3','/opt/service-road/infra/renderer/job-image/supervisor.py'],env:Object.entries(values).map(([name,value])=>({name,value})),resources:{cpu:8,memory:'56Gi'}}]};
  c.reviewedJob={id:JOB_ID,identity:{type:'UserAssigned',userAssignedIdentities:{'/subscriptions/<SUBSCRIPTION_ID>/resourcegroups/<resource-group>/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-sr-transcription-t4':{clientId:c.clientId,principalId:'d32e43cf-5731-4b67-b32f-0ab89fb3bb5d'}}},environmentId:'/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/managedEnvironments/<container-env>',workloadProfileName:'music-t4',configuration:{triggerType:'Manual',replicaTimeout:1800,replicaRetryLimit:0,manualTriggerConfig:{parallelism:1,replicaCompletionCount:1}},template:{containers:[{name:'worker',image:'srdawcpua4211249wus3.azurecr.io/legacy-test@sha256:'+'c'.repeat(64),command:['/legacy'],env:[{name:'TRANSCRIPTION_PROTOCOL',value:'whole-source-fixture'}],resources:{cpu:8,memory:'56Gi'}}]}};
  c.reviewedJob.template.volumes=[MODEL_VOLUME];c.reviewedJob.template.containers[0].volumeMounts=[MODEL_MOUNT];
  c.reviewedJobSha256=hashJson(c.reviewedJob);return c;
}
export function input(overrides={},{cot='full',abc=true}={}){
  const identity={songId:randomUUID(),requestId:randomUUID(),generationId:randomUUID(),attemptId:randomUUID(),sourcePlanSha256:'d'.repeat(64)};
  const request={lyrics:'[verse]\nFull retained lyrics',seed:1234,options:{style:'Full retained style',cot,guidance_scale:1,num_inference_steps:8,semantic_min_tokens:0,semantic_max_tokens:7500,...(cot==='off'||!abc?{}:{abc:'X:1\nT:Complete source\nM:4/4\nL:1/4\nK:C\nC4 |'})}};
  const identityBody={model:'yue2-q4',client_generation_id:identity.generationId,request};
  const body={...identityBody,submitted_request_sha256:hashBytes(JSON.stringify(identityBody)),...(request.options.abc?{submitted_abc_sha256:hashBytes(request.options.abc)}:{})};
  return {identity,claimNonce:randomUUID(),providerRequestBody:JSON.stringify(body),createdAt:'2026-10-21T20:00:00.000Z',...overrides};
}
export function memoryStore(){const data=new Map();let rev=0;return {data,async read(n,{maxBytes=Infinity}={}){const b=data.get(n)?.bytes;if(b&&b.length>maxBytes)throw Error('limit');return b?Buffer.from(b):null;},async readVersioned(n){const r=data.get(n);return r?{bytes:Buffer.from(r.bytes),etag:r.etag}:null;},async create(n,b){const prev=data.get(n);if(prev){if(!prev.bytes.equals(b))throw Error('conflict');return {created:false};}data.set(n,{bytes:Buffer.from(b),etag:String(++rev)});return {created:true};},async compareAndSwap(n,etag,b){if((data.get(n)?.etag??null)!==etag)return {swapped:false};data.set(n,{bytes:Buffer.from(b),etag:String(++rev)});return {swapped:true};},set(n,v){data.set(n,{bytes:Buffer.isBuffer(v)?v:canonicalBytes(v),etag:String(++rev)});}};}
export function armHarness(c=config()){let starts=0,stops=0,posted=null,state='Running',lost=false;const name='sr-transcription-t4-test-execution',id=`${JOB_ID}/executions/${name}`;
  return {get starts(){return starts;},get stops(){return stops;},get posted(){return posted;},set state(v){state=v;},set lost(v){lost=v;},name,id,fetch:async(url,init)=>{
    const path=new URL(url).pathname;
    if(init.method==='POST'&&path.endsWith('/start')){starts++;posted=JSON.parse(init.body);if(lost)throw Error('lost ACK');return Response.json({id,name});}
    if(init.method==='POST'&&path.endsWith('/stop')){stops++;return new Response(null,{status:204});}
    if(path===JOB_ID)return Response.json({id:JOB_ID,identity:c.reviewedJob.identity,properties:{environmentId:c.reviewedJob.environmentId,workloadProfileName:c.reviewedJob.workloadProfileName,configuration:c.reviewedJob.configuration,template:c.reviewedJob.template}});
    const execution={id,name,properties:{status:state,template:posted}};
    if(path.endsWith('/executions'))return Response.json({value:posted?[execution]:[]});
    if(path===id)return Response.json(execution);throw Error('unknown route');}};
}
export function budget(){let reserves=0,marks=0;return {get reserves(){return reserves;},get marks(){return marks;},async reserve(){reserves++;return {receipt:{reservationId:'e'.repeat(64),maximumNanoUsd:1000000000}};},async markDispatched(){marks++;}};}
