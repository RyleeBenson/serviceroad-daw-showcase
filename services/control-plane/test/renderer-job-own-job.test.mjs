import test from 'node:test';import assert from 'node:assert/strict';
import {createRendererJobTransport,ADMISSION_NAME,RENDERER_ADMISSION_NAME,rendererAdmissionName} from '../src/renderer-job-transport.mjs';
import {JOB_ID,hashJson,decodeJson,pathsFor,validateManifest,evidenceBinding,executionId,validateJobResourceId} from '../src/renderer-job-protocol.mjs';
import {configuredRendererJob,assertConfiguredRendererJobRoute} from '../src/renderer-job-config.mjs';
import {createRendererJobStore} from '../src/renderer-job-store.mjs';
import {TRANSCRIPTION_JOB_ADMISSION_NAME,createSharedTranscriptionJobAdmission} from '../src/audio-transcription-job-transport.mjs';
import {readWorkerConfig} from '../../../infra/renderer/job-image/runtime.mjs';
import {config,input,memoryStore,budget} from './renderer-job-fixtures.mjs';

const A100='/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<resource-group>/providers/Microsoft.App/jobs/sr-yue2-a100';
function a100Config(){
  const c=config();c.jobResourceId=A100;
  c.executionTemplate.containers[0].env.find(e=>e.name==='RENDERER_JOB_RESOURCE_ID').value=A100;
  c.reviewedJob.id=A100;c.reviewedJob.workloadProfileName='video-a100';
  c.reviewedJobSha256=hashJson(c.reviewedJob);return c;
}
function arm(c,jobId){let starts=0,posted=null,state='Running';const name=`${jobId.split('/').pop()}-test-execution`,id=`${jobId}/executions/${name}`,paths=[];
  return {get starts(){return starts;},get posted(){return posted;},set state(v){state=v;},paths,name,id,fetch:async(url,init)=>{
    const path=new URL(url).pathname;paths.push(path);
    if(init.method==='POST'&&path===`${jobId}/start`){starts++;posted=JSON.parse(init.body);return Response.json({id,name});}
    if(path===jobId)return Response.json({id:jobId,identity:c.reviewedJob.identity,properties:{environmentId:c.reviewedJob.environmentId,workloadProfileName:c.reviewedJob.workloadProfileName,configuration:c.reviewedJob.configuration,template:c.reviewedJob.template}});
    const execution={id,name,properties:{status:state,template:posted}};
    if(path===`${jobId}/executions`)return Response.json({value:posted?[execution]:[]});
    if(path===id)return Response.json(execution);throw Error('unknown route '+path);}};
}
function setup(c){const store=memoryStore(),h=arm(c,c.jobResourceId),financial=budget();
  return {c,store,arm:h,t:createRendererJobTransport(c,{store,credential:{getToken:async()=>({token:'offline'})},fetchImpl:h.fetch,budget:financial})};}
const foreignTranscription={schemaVersion:1,transport:'azure-containerapps-job-blob-v1',owner:{identity:{protocol:'service-road-sheetsage2-author-multiwindow-v1'},claimNonce:'x'}};

test('slot naming: same Job keeps the shared transcription slot, any other Job gets its own',()=>{
  assert.equal(rendererAdmissionName(JOB_ID),ADMISSION_NAME);assert.equal(ADMISSION_NAME,TRANSCRIPTION_JOB_ADMISSION_NAME);
  assert.equal(rendererAdmissionName(A100),RENDERER_ADMISSION_NAME);assert.notEqual(RENDERER_ADMISSION_NAME,TRANSCRIPTION_JOB_ADMISSION_NAME);
});
test('configured A100 Job id is used for ARM, manifest, execution template, evidence and its own slot',async()=>{
  const {t,arm:h,store,c}=setup(a100Config()),i=input();
  await t.dispatch(i);
  assert.equal(h.starts,1);assert.ok(h.paths.every(p=>p.startsWith(A100)),'ARM calls stay on the configured Job');
  const bytes=await store.read(pathsFor(i.identity).manifestName),m=validateManifest(bytes,c);
  assert.equal(m.jobResourceId,A100);
  assert.equal(h.posted.containers[0].env.find(e=>e.name==='RENDERER_JOB_RESOURCE_ID').value,A100);
  const binding=evidenceBinding(m,'a'.repeat(64),h.name);assert.equal(binding.jobResourceId,A100);assert.equal(binding.executionId,h.id);
  assert.equal(decodeJson(await store.read(RENDERER_ADMISSION_NAME)).owner.jobResourceId,A100);
  assert.equal(await store.read(ADMISSION_NAME),null,'the transcription slot is never touched');
  h.state='Succeeded';const r=await t.reconcile(i);assert.equal(r.released,true);
  assert.equal(decodeJson(await store.read(RENDERER_ADMISSION_NAME)).owner,null);assert.equal(await store.read(ADMISSION_NAME),null);
});
test('a busy transcription slot does not block the A100 renderer',async()=>{
  const {t,arm:h,store}=setup(a100Config());store.set(ADMISSION_NAME,foreignTranscription);
  await t.dispatch(input());assert.equal(h.starts,1);assert.deepEqual(decodeJson(await store.read(ADMISSION_NAME)),foreignTranscription);
});
test('a busy A100 renderer slot leaves the transcription slot free, and blocks only another renderer',async()=>{
  const {t,arm:h,store}=setup(a100Config());await t.dispatch(input());
  assert.equal(await store.read(TRANSCRIPTION_JOB_ADMISSION_NAME),null,'SheetSage2 admission stays free while YuE2 runs');
  const second=await t.dispatch(input());assert.equal(second.status,'not_dispatched');assert.equal(second.failureCode,'RENDERER_JOB_BUSY');assert.equal(h.starts,1);
});
test('same-Job (T4) config keeps the shared slot: a transcription owner still blocks the renderer',async()=>{
  const {t,arm:h,store}=setup(config());store.set(ADMISSION_NAME,foreignTranscription);
  const v=await t.dispatch(input());assert.equal(v.failureCode,'RENDERER_JOB_BUSY');assert.equal(h.starts,0);assert.equal(await store.read(RENDERER_ADMISSION_NAME),null);
});
test('absent jobResourceId defaults to the shared T4 Job',()=>{
  const c=config();delete c.jobResourceId;assert.equal(configuredRendererJob({CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(c)}).jobResourceId,JOB_ID);
});
test('job id validation: same subscription/RG Microsoft.App job only, and must match the reviewed readback',()=>{
  assert.equal(validateJobResourceId(A100),A100);
  for(const bad of [A100.replace('<resource-group>','rg-other'),A100.replace('Microsoft.App/jobs','Microsoft.App/containerApps'),A100.replace('a4211249','b4211249'),A100+'/executions/x',A100.toUpperCase(),null])assert.throws(()=>validateJobResourceId(bad));
  const mismatch=a100Config();mismatch.reviewedJob.id=JOB_ID;mismatch.reviewedJobSha256=hashJson(mismatch.reviewedJob);
  assert.throws(()=>configuredRendererJob({CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(mismatch)}),/not qualified/);
  const envMismatch=config();envMismatch.jobResourceId=A100;envMismatch.reviewedJob.id=A100;envMismatch.reviewedJobSha256=hashJson(envMismatch.reviewedJob);
  assert.throws(()=>configuredRendererJob({CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(envMismatch)}),/environment/,'worker env must name the same Job');
  assert.equal(executionId('sr-yue2-a100-x',A100),`${A100}/executions/sr-yue2-a100-x`);
});
test('financial policy binds to the configured Job id',()=>{
  const c=a100Config(),cfg=configuredRendererJob({CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(c)});
  const renderer={protocol:'service-road-yue2-job-v1',jobResourceId:A100,engineImageDigest:c.engineImageDigest,imageDigest:c.imageDigest,runtimeCommit:c.runtimeCommit,executionTemplateSha256:hashJson(c.executionTemplate),sharedJobReadbackSha256:c.reviewedJobSha256,hardTimeoutSeconds:1800,retentionSeconds:75};
  assert.equal(assertConfiguredRendererJobRoute({policy:{renderer},config:cfg}).jobResourceId,A100);
  assert.throws(()=>assertConfiguredRendererJobRoute({policy:{renderer:{...renderer,jobResourceId:JOB_ID}},config:cfg}),/different reviewed pins/);
});
test('ARM readback of a different Job or unreviewed profile is refused before any spend',async()=>{
  const c=a100Config(),{t,store}=setup(c);c.reviewedJob.workloadProfileName='other';
  const bad=createRendererJobTransport({...a100Config(),reviewedJob:{...c.reviewedJob},reviewedJobSha256:hashJson(c.reviewedJob)},{store,credential:{getToken:async()=>({token:'x'})},fetchImpl:arm(c,A100).fetch,budget:budget()});
  await assert.rejects(()=>bad.dispatch(input()),/Shared Job configuration changed/);void t;
});
test('renderer store allows CAS (never create) on exactly the two admission slots',async()=>{
  const writes=[];const blockBlob=name=>({upload:async()=>{writes.push(name);return {etag:'"e"'};}});
  const s=createRendererJobStore({containerClient:{getBlockBlobClient:blockBlob}});
  for(const name of [ADMISSION_NAME,RENDERER_ADMISSION_NAME]){assert.equal((await s.compareAndSwap(name,null,Buffer.from('{}'))).swapped,true);await assert.rejects(()=>s.create(name,Buffer.from('{}')),/CAS/);}
  await assert.rejects(()=>s.compareAndSwap('renderer-dispatch/other.json',null,Buffer.from('{}')),/escaped/);
  assert.deepEqual(writes,[ADMISSION_NAME,RENDERER_ADMISSION_NAME]);
});
test('transcription shared admission keeps T4 coupling for same-Job and keeps only the exact mount for an A100 renderer',()=>{
  const c=config(),base={jobTemplate:structuredClone(c.reviewedJob.template),maxExecutionSeconds:1800};
  delete base.jobTemplate.volumes;delete base.jobTemplate.containers[0].volumeMounts;
  const shared=createSharedTranscriptionJobAdmission(base,{CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(c)});
  const own=createSharedTranscriptionJobAdmission(base,{CONTROL_RENDERER_JOB_CONFIG_JSON:JSON.stringify(a100Config())});
  assert.deepEqual(own,shared,'transcription admission is identical whichever Job the renderer uses');
  assert.equal(own.jobTemplate.volumes.length,1);
});
test('worker image accepts the A100 Job name and rejects a mismatched execution/job name',()=>{
  const env={RENDERER_PROTOCOL:'service-road-yue2-job-v1',RENDERER_ENGINE_IMAGE_DIGEST:config().engineImageDigest,RENDERER_JOB_RESOURCE_ID:A100,CONTAINER_APP_JOB_NAME:'sr-yue2-a100',CONTAINER_APP_JOB_EXECUTION_NAME:'sr-yue2-a100-abc12',
    RENDERER_MANIFEST_NAME:pathsFor(input().identity).manifestName,RENDERER_MANIFEST_SHA256:'a'.repeat(64),RENDERER_IMAGE_DIGEST:'sha256:'+'b'.repeat(64),RENDERER_RUNTIME_COMMIT:'c'.repeat(40),
    RENDERER_STORAGE_ACCOUNT:'<storage-account>',RENDERER_STORAGE_CONTAINER:'service-road-assets',RENDERER_MANAGED_IDENTITY_CLIENT_ID:'10eb8cc4-577b-49ea-a89e-823183d3122a',RENDERER_MODEL_SHA256:'e'.repeat(64),RENDERER_MODEL_ACCESS_SHA256:'f'.repeat(64)};
  assert.equal(readWorkerConfig(env).jobResourceId,A100);
  assert.throws(()=>readWorkerConfig({...env,CONTAINER_APP_JOB_NAME:'sr-transcription-t4'}));
  assert.throws(()=>readWorkerConfig({...env,CONTAINER_APP_JOB_EXECUTION_NAME:'sr-transcription-t4-abc12'}));
  assert.equal(readWorkerConfig({...env,RENDERER_JOB_RESOURCE_ID:JOB_ID,CONTAINER_APP_JOB_NAME:'sr-transcription-t4',CONTAINER_APP_JOB_EXECUTION_NAME:'sr-transcription-t4-abc12'}).jobResourceId,JOB_ID);
});
