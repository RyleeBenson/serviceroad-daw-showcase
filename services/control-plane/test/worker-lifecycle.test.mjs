import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Real worker process, notification HTTP server and scheduling; fake SQL/provider
// contracts. These fault tests are not live lease/network/deployment acceptance.
async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'sr-worker-fault-'));
  const statePath=join(directory,'state.json');
  await writeFile(statePath,JSON.stringify({status:'empty'}));
  const repository=`
    import {readFileSync,writeFileSync} from 'node:fs';
    const file=process.env.TEST_QUEUE;let claims=0,acquisitions=0;
    const state=()=>JSON.parse(readFileSync(file,'utf8'));
    const save=value=>writeFileSync(file,JSON.stringify(value));
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    export async function acquireWorkerLease(){
      acquisitions++;console.log('TEST_ACQUIRE_'+acquisitions);
      if(acquisitions<=Number(process.env.TEST_ACQUIRE_FAILURES||0)){const e=new Error('SQL paused or lease held');e.code=acquisitions===1?'ESOCKET':'worker_lease_held';throw e;}
      const current=state();let quarantinedJobs=0;
      if(current.status==='running'){save({status:'outcome_unknown'});quarantinedJobs=1;}
      else if(current.status==='starting_renderer'){save({status:'queued'});}
      return {remainingMs:90000,quarantinedJobs};
    }
    export async function releaseWorkerLease(){console.log('TEST_RELEASING');await pause(Number(process.env.TEST_RELEASE_DELAY||0));console.log('TEST_RELEASED');return true;}
    export async function renewWorkerLease(){console.log('TEST_RENEW');return {remainingMs:90000};}
    export async function claimNextJob(){
      claims++;console.log('TEST_CLAIM_'+claims);
      if(process.env.TEST_STALL_SECOND==='true'&&claims===2)await pause(10000);
      const current=state();if(current.status!=='queued')return null;
      save({status:'starting_renderer'});
      if(process.env.TEST_COMMIT_ACK_LOST==='true'&&claims===1){const error=new Error('Claim committed but acknowledgment lost');error.code='ESOCKET';throw error;}
      if(process.env.TEST_DIE_BEFORE_DISPATCH==='true')process.kill(process.pid,'SIGKILL');
      return {generation:{id:'11111111-1111-4111-8111-111111111111',songId:'22222222-2222-4222-8222-222222222222',projectId:'33333333-3333-4333-8333-333333333333',request:{},submittedRequestHash:'a'.repeat(64),rendererConfiguration:{modelId:'yue2-q4',backend:'cuda',revision:'fixture-revision',imageDigest:'sha256:'+'b'.repeat(64)}},attemptId:'44444444-4444-4444-8444-444444444444'};
    }
    export async function setJobRunning(){save({status:'running'});console.log('TEST_RUNNING');}
    export async function completeJob(){throw new Error('Unexpected completion of interrupted inference');}
    export async function failJob(claim,result){save({status:result.outcomeUnknown?'outcome_unknown':'failed'});console.log('TEST_FAILED_'+result.code+'_'+result.outcomeUnknown);}
  `;
  const replacements={
    'repository.mjs':repository,
    // Exercise the real immutable generation journal with fixture-owned bytes.
    // This adapter has no cloud SDK, credentials or network path.
    'blob.mjs':`import {readFile,writeFile,mkdir} from 'node:fs/promises';import {Readable} from 'node:stream';import path from 'node:path';
      const root=path.join(path.dirname(process.env.TEST_QUEUE),'generation-evidence');
      const file=name=>path.join(root,encodeURIComponent(name));
      export async function putBuffer(name,bytes){await mkdir(root,{recursive:true});await writeFile(file(name),bytes,{flag:'wx'});console.log('TEST_JOURNAL_WRITE');}
      export async function downloadBlob(name){try{const bytes=await readFile(file(name));console.log('TEST_JOURNAL_READ');return {readableStreamBody:Readable.from([bytes]),contentLength:bytes.length};}catch(error){if(error.code==='ENOENT'){error.statusCode=404;error.code='BlobNotFound';}throw error;}}
      export function assetBlobName(id,hash){return 'assets/'+hash.slice(0,2)+'/'+id+'/'+hash;}
      const denied=()=>{throw Error('Unexpected non-journal Blob operation');};export const putFile=denied,deleteBlob=denied,blobExists=denied,listBlobNamesPage=denied;`,
    'asset-store.mjs':'export async function persistAsset(){throw new Error("must not upload");}',
    'renderer-snapshot.mjs':'export function assertRendererSnapshot(){}; export function assessRendererOutcomeEvidence(){};',
    'rendered-audio.mjs':'export function inspectRenderedWav(){throw new Error("must not inspect");}',
    'domain.mjs':`import {createHash} from 'node:crypto';export class HttpError extends Error {constructor(status,code,message){super(message);this.status=status;this.code=code;}}; export const newId=()=> 'unit-worker'; export function rendererRequest(){return {submitted_request_sha256:'a'.repeat(64)};} export function parseRendererResponse(){};export function sha256Hex(value){return createHash('sha256').update(value).digest('hex');}; export const requireUuid=value=>value; export const stableUuid=value=>value; export const stableJson=JSON.stringify;`
  };
  await writeFile(join(directory,'loader.mjs'),`const replacements=${JSON.stringify(replacements)};export async function resolve(specifier,context,next){const name=specifier.split('/').at(-1);if(replacements[name])return {url:'data:text/javascript,'+encodeURIComponent(replacements[name]),shortCircuit:true};return next(specifier,context);}`);
  await writeFile(join(directory,'bootstrap.mjs'),`import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(join(directory,'loader.mjs')).href)});globalThis.fetch=async(url,init={})=>{console.log('TEST_PROVIDER_'+new URL(url).pathname);if(url.endsWith('/health'))return Response.json({status:'ok',models:1});if(url.includes('/v1/models'))return Response.json({data:[{id:'yue2-q4',family:'yue2',loaded:true,session_options:'yue2-3b-q4_0.gguf'}]});if(url.endsWith('/v1/tasks/run'))return new Promise((resolve,reject)=>{init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});});throw new Error('Unexpected network call');};`);
  const children=[];
  t.after(async()=>{for(const c of children){c.child.kill('SIGKILL');await c.exit;}await rm(directory,{recursive:true,force:true});});
  async function launch(extra={}) {
    const reservation=createServer();await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve));const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
    const child=spawn(process.execPath,['--import',join(directory,'bootstrap.mjs'),fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],{cwd:directory,env:{...process.env,NODE_ENV:'test',CONTROL_RUNTIME_MODE:'development',CONTROL_PROVIDER_DISPATCH_ENABLED:'true',CONTROL_API_HOST:'127.0.0.1',CONTROL_WORKER_HOST:'127.0.0.1',CONTROL_WORKER_PORT:String(port),CONTROL_WORKER_RETRY_MAX_MS:'1000',CONTROL_WORKER_POLL_MS:'1000',CONTROL_WORKER_SHUTDOWN_MS:'2000',CONTROL_STORAGE_ACCOUNT:'unit-test',CONTROL_STORAGE_CONTAINER:'unit-test',CONTROL_RENDERER_URL:'https://renderer.invalid',TEST_QUEUE:statePath,...extra}});
    let output='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
    const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
    const result={child,exit,get output(){return output;},async wait(pattern,timeout=6000){const until=Date.now()+timeout;while(!pattern.test(output)&&Date.now()<until&&child.exitCode===null&&child.signalCode===null)await sleep(10);assert.match(output,pattern);},async notify(){return fetch('http://127.0.0.1:'+port+'/notify',{method:'POST'});},async health(){return (await fetch('http://127.0.0.1:'+port+'/healthz')).json();},async stop(signal='SIGTERM'){child.kill(signal);return exit;}};
    children.push(result);await result.wait(extra.TEST_DIE_BEFORE_DISPATCH==='true'?/worker_started/:/worker_notify_listening=/);return result;
  }
  return {launch,set:status=>writeFile(statePath,JSON.stringify({status})),state:async()=>JSON.parse(await readFile(statePath,'utf8'))};
}

test('verified empty queue stays SQL-idle; duplicate kicks wake once and interrupted POST is quarantined on shutdown',{timeout:15000},async t=>{
  const f=await fixture(t),w=await f.launch();await w.wait(/TEST_RELEASED/);await sleep(1150);assert.equal((w.output.match(/TEST_CLAIM_/g)||[]).length,1);
  await f.set('queued');assert.equal((await w.notify()).status,202);await w.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);
  assert.ok(w.output.indexOf('TEST_JOURNAL_WRITE')>=0);assert.ok(w.output.indexOf('TEST_JOURNAL_READ')>=0);assert.ok(w.output.indexOf('TEST_JOURNAL_READ')<w.output.indexOf('TEST_PROVIDER_/v1/tasks/run'));
  await Promise.all([w.notify(),w.notify()]);assert.equal((w.output.match(/TEST_PROVIDER_\/v1\/tasks\/run/g)||[]).length,1);
  assert.equal((await w.stop()).code,0);assert.match(w.output,/TEST_FAILED_outcome_unknown_true/);assert.equal((await f.state()).status,'outcome_unknown');
});
test('disabled worker startup, notify, health and retries do not read/mutate SQL or probe provider',{timeout:6000},async t=>{
  const f=await fixture(t);await f.set('running');const w=await f.launch({CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_STORAGE_ACCOUNT:'',CONTROL_STORAGE_CONTAINER:''});
  assert.equal((await w.health()).dispatchDisabled,true);assert.equal((await w.notify()).status,503);await sleep(1100);
  assert.doesNotMatch(w.output,/TEST_ACQUIRE|TEST_CLAIM|TEST_PROVIDER|TEST_RENEW/);assert.equal((await f.state()).status,'running');await w.stop();
});
test('composer-enabled process cannot wake queued render jobs',{timeout:6000},async t=>{
  const f=await fixture(t);await f.set('queued');const w=await f.launch({CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_COMPOSER_DISPATCH_ENABLED:'true',CONTROL_STORAGE_ACCOUNT:'unit-test',CONTROL_STORAGE_CONTAINER:'unit-test'});
  assert.equal((await w.health()).dispatchDisabled,true);assert.equal((await w.notify()).status,202);await sleep(1100);
  assert.doesNotMatch(w.output,/TEST_ACQUIRE|TEST_CLAIM|TEST_PROVIDER|TEST_RENEW/);assert.equal((await f.state()).status,'queued');await w.stop();
});
test('production worker defaults disabled without explicit dispatch opt-in',{timeout:6000},async t=>{
  const f=await fixture(t);await f.set('queued');
  const w=await f.launch({NODE_ENV:'production',CONTROL_RUNTIME_MODE:'production',CONTROL_PROVIDER_DISPATCH_ENABLED:undefined,
    CONTROL_PUBLIC_ORIGIN:'https://unit.example.test',CONTROL_ACCESS_ISSUER:'https://unit.cloudflareaccess.com',CONTROL_ACCESS_AUDIENCE:'unit',CONTROL_ACCESS_ALLOWED_EMAILS:'owner@example.test',CONTROL_AZURE_CLIENT_ID:'11111111-1111-1111-1111-111111111111'});
  assert.equal((await w.health()).dispatchDisabled,true);assert.equal((await w.notify()).status,503);await sleep(50);
  assert.doesNotMatch(w.output,/TEST_ACQUIRE|TEST_CLAIM|TEST_PROVIDER/);assert.equal((await f.state()).status,'queued');await w.stop();
});
test('paused SQL and rolling-revision lease contention keep bounded recovery retries without a fresh notification',{timeout:10000},async t=>{
  const f=await fixture(t);await f.set('queued');const began=Date.now(),w=await f.launch({TEST_ACQUIRE_FAILURES:'2'});
  await w.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);assert.ok(Date.now()-began>=1800);assert.match(w.output,/worker_queue_error=ESOCKET/);assert.match(w.output,/worker_queue_error=worker_lease_held/);await w.stop();
});
test('notification during idle lease release is retained and causes a new fenced scan',{timeout:8000},async t=>{
  const f=await fixture(t),w=await f.launch({TEST_RELEASE_DELAY:'250'});await w.wait(/TEST_RELEASING/);await f.set('queued');assert.equal((await w.notify()).status,202);
  await w.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);assert.match(w.output,/TEST_ACQUIRE_2/);await w.stop();
});
test('ACK followed by worker death before claim is recovered by worker startup scan',{timeout:10000},async t=>{
  const f=await fixture(t),first=await f.launch({TEST_STALL_SECOND:'true'});await first.wait(/TEST_RELEASED/);await f.set('queued');assert.equal((await first.notify()).status,202);await first.wait(/TEST_CLAIM_2/);await first.stop('SIGKILL');assert.equal((await f.state()).status,'queued');
  const second=await f.launch();await second.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);await second.stop();
});
test('startup repairs a pre-dispatch crash but never automatically resubmits a post-dispatch unknown outcome',{timeout:10000},async t=>{
  const f=await fixture(t);await f.set('queued');const first=await f.launch({TEST_DIE_BEFORE_DISPATCH:'true'});await first.exit;assert.equal((await f.state()).status,'starting_renderer');
  const second=await f.launch();await second.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);await second.stop('SIGKILL');assert.equal((await f.state()).status,'running');
  const third=await f.launch();await third.wait(/TEST_RELEASED/);await third.notify();await sleep(80);assert.equal((await f.state()).status,'outcome_unknown');assert.doesNotMatch(third.output,/TEST_PROVIDER/);await third.stop();
});

test('uncertain claim COMMIT forces lease reconciliation before another empty scan',{timeout:8000},async t=>{
  const f=await fixture(t);await f.set('queued');const w=await f.launch({TEST_COMMIT_ACK_LOST:'true'});
  await w.wait(/TEST_PROVIDER_\/v1\/tasks\/run/);assert.match(w.output,/TEST_ACQUIRE_2/);
  assert.ok(w.output.indexOf('TEST_RELEASED')<w.output.indexOf('TEST_ACQUIRE_2'));
  assert.equal((w.output.match(/TEST_PROVIDER_\/v1\/tasks\/run/g)||[]).length,1);
  assert.equal((await f.state()).status,'running');await w.stop();assert.equal((await f.state()).status,'outcome_unknown');
});
