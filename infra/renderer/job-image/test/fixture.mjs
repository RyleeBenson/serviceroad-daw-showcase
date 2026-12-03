import { PROTOCOL, ENGINE_DIGEST, JOB_ID, LIMITS, canonicalBytes, hashBytes, hashJson, pathsFor, MODEL_ACCESS_BASE } from '../../../../services/control-plane/src/renderer-job-protocol.mjs';
import { readWorkerConfig } from '../runtime.mjs';
export function fixture() {
  const identity = { songId:'11111111-1111-4111-8111-111111111111',requestId:'22222222-2222-4222-8222-222222222222',
    generationId:'33333333-3333-4333-8333-333333333333',attemptId:'44444444-4444-4444-8444-444444444444',sourcePlanSha256:'a'.repeat(64) };
  const names = pathsFor(identity), imageDigest = 'sha256:' + 'b'.repeat(64), runtimeCommit = 'c'.repeat(40);
  const modelAccess = {...MODEL_ACCESS_BASE,modelSha256:'e'.repeat(64),qualificationEvidenceSha256:'f'.repeat(64),inheritanceQualified:true};
  const env = { RENDERER_MODEL_SHA256:modelAccess.modelSha256,RENDERER_MODEL_ACCESS_SHA256:hashJson(modelAccess), RENDERER_PROTOCOL:PROTOCOL, RENDERER_ENGINE_IMAGE_DIGEST:ENGINE_DIGEST, RENDERER_IMAGE_DIGEST:imageDigest,
    RENDERER_RUNTIME_COMMIT:runtimeCommit,RENDERER_JOB_RESOURCE_ID:JOB_ID,RENDERER_STORAGE_ACCOUNT:'<storage-account>',
    RENDERER_STORAGE_CONTAINER:'service-road-assets',RENDERER_MANAGED_IDENTITY_CLIENT_ID:'10eb8cc4-577b-49ea-a89e-823183d3122a',
    RENDERER_HARD_TIMEOUT_SECONDS:'1800',RENDERER_RETENTION_GRACE_SECONDS:'75',RENDERER_STARTUP_TIMEOUT_SECONDS:'180' };
  const executionTemplate = { containers:[{ name:'worker',image:`srdawcpua4211249wus3.azurecr.io/renderer-job@${imageDigest}`,
    command:['/usr/bin/python3','/opt/service-road/infra/renderer/job-image/supervisor.py'],resources:{cpu:8,memory:'56Gi'},
    env:Object.entries(env).map(([name,value])=>({name,value})) }] };
  const request = { model:'yue2-q4',client_generation_id:identity.generationId,request:{lyrics:'[verse]\nKeep all lyrics and complete music.',options:{style:'unaltered full style',semantic_min_tokens:3000,semantic_max_tokens:24000}} };
  const submitted = hashBytes(JSON.stringify(request));
  const providerRequestBody = JSON.stringify({...request,submitted_request_sha256:submitted},null,2) + '\n';
  const manifest = {schemaVersion:1,protocol:PROTOCOL,identity,claimNonce:'55555555-5555-4555-8555-555555555555',providerRequestBody,
    providerRequestSha256:hashBytes(providerRequestBody),engineImageDigest:ENGINE_DIGEST,imageDigest,runtimeCommit,jobResourceId:JOB_ID,
    modelAccess,executionTemplate,executionTemplateSha256:hashJson(executionTemplate),sharedJobReadbackSha256:'d'.repeat(64),
    admissionProof:{sharedJobReadbackSha256:'d'.repeat(64)},limits:LIMITS,createdAt:'2026-10-21T20:00:00Z'};
  const manifestBytes = canonicalBytes(manifest), manifestSha256 = hashBytes(manifestBytes);
  const config = readWorkerConfig({...env,RENDERER_MANIFEST_NAME:names.manifestName,RENDERER_MANIFEST_SHA256:manifestSha256,
    CONTAINER_APP_JOB_NAME:'sr-transcription-t4',CONTAINER_APP_JOB_EXECUTION_NAME:'sr-transcription-t4-fixture'});
  const state = new Map([[names.manifestName,manifestBytes]]), events = [];
  const store = { async read(name) {events.push(['read',name]);return state.get(name) ? Buffer.from(state.get(name)) : null;},
    async create(name,bytes) {events.push(['create',name]);if(state.has(name)){if(!state.get(name).equals(bytes))throw Error('immutable conflict');return {created:false};}state.set(name,Buffer.from(bytes));return {created:true};},async drain(){} };
  let postCount=0, starts=0, stops=0;
  const start = async ({signal,onSpawn}) => {
    starts++;events.push(['start']);signal?.throwIfAborted();onSpawn?.();let expectedExit=false,exit;
    return {exited:new Promise(r=>exit=r),get expectedExit(){return expectedExit;},async stop(){expectedExit=true;stops++;events.push(['stop']);exit();}};
  };
  const responseBytes = Buffer.from(' {"audio":"UklGRg==", "sample_rate":48000,"channels":2,"artifacts":[{"id":"generation_receipt","kind":"custom","payload":"e30="}]}\n');
  const fetchImpl = async (url,options) => {
    postCount++;events.push(['fetch',url,options]);return new Response(responseBytes,{status:200,headers:{'content-type':'application/json','content-length':String(responseBytes.length)}});
  };
  const cancel = ()=>canonicalBytes({schemaVersion:1,protocol:PROTOCOL,identity,claimNonce:manifest.claimNonce,manifestSha256,
    providerRequestSha256:manifest.providerRequestSha256,jobResourceId:JOB_ID,imageDigest,runtimeCommit});
  return {config,manifest,manifestBytes,names,state,store,events,start,fetchImpl,responseBytes,cancel,env,
    stats:()=>({postCount,starts,stops}),args:()=>({config,store,start,fetchImpl,budgetMs:2000,cancelPollMs:10}),
    terminal:()=>JSON.parse(state.get(`${names.evidence}/terminal.json`).toString())};
}
