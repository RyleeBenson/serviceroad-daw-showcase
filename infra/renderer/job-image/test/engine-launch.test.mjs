import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { engineLaunch, verifyLaunchFiles, validateModelMountInfo, probeEngine, ENGINE_EXECUTABLE,
  ENGINE_EXECUTABLE_SHA256, ENGINE_CONFIG, MODEL_PATH, MODEL_MOUNT_SOURCE } from '../engine-launch.mjs';
import { startEngine, executeWorker } from '../runtime.mjs';
import { fixture } from './fixture.mjs';
const mount = `451 392 0:92 /Yue2-3B-Q4_0 /models/Yue2-3B-Q4_0 ro,relatime - cifs ${MODEL_MOUNT_SOURCE} rw,vers=3.0\n`;
const goodModels={data:[{id:'yue2-q4',family:'yue2',loaded:true,session_options:{'yue2.model_gguf':'yue2-3b-q4_0.gguf'}}]};
test('fixed executable, exact engine hash, cwd and config argv require qualified model bindings',()=>{
  const f=fixture(),command=engineLaunch(f);assert.equal(command.executable,ENGINE_EXECUTABLE);assert.equal(command.executableSha256,ENGINE_EXECUTABLE_SHA256);assert.equal(command.cwd,'/app');assert.deepEqual(command.argv,['--config',ENGINE_CONFIG]);assert.equal(command.modelPath,MODEL_PATH);assert.ok(Object.isFrozen(command));assert.ok(Object.isFrozen(command.argv));
  for(const patch of [{modelSha256:'f'.repeat(64)},{modelAccessSha256:'a'.repeat(64)},{engineImageDigest:'sha256:'+'a'.repeat(64)}])assert.throws(()=>engineLaunch({...f,config:{...f.config,...patch}}));
  for(const field of ['inheritanceQualified','qualificationEvidenceSha256','accessMode','mountPath','storageName'])assert.throws(()=>engineLaunch({...f,manifest:{...f.manifest,modelAccess:{...f.manifest.modelAccess,[field]:null}}}));
});
test('server config preserves original backend/model/session/port and changes only loopback/UI',async()=>{
  const actual=JSON.parse(await readFile(new URL('../server.json',import.meta.url)));
  assert.deepEqual(actual,{backend:'cuda',host:'127.0.0.1',models:[{family:'yue2',id:'yue2-q4',mode:'offline',path:'/models/Yue2-3B-Q4_0',session_options:{'yue2.model_gguf':'yue2-3b-q4_0.gguf'},task:'gen'}],port:8080,ui:false});
});
test('mount must exactly match approved source, subpath, filesystem and effective read-only options',()=>{
  assert.equal(validateModelMountInfo(Buffer.from(mount)).readOnly,true);
  for(const text of ['',mount+mount,mount+mount.replace('/models/Yue2-3B-Q4_0','/models/Yue2-3B-Q4_0/yue2-3b-q4_0.gguf'),mount.replace(' ro,',' rw,'),mount.replace(' ro,',' ro,rw,'),mount.replace('/Yue2-3B-Q4_0 /models','/other /models'),mount.replace(' - cifs ',' - nfs '),mount.replace(MODEL_MOUNT_SOURCE,'//other.file.core.windows.net/models'),mount.replace('/models/Yue2-3B-Q4_0','/models/wrong')])assert.throws(()=>validateModelMountInfo(Buffer.from(text)),{code:'RENDERER_MODEL_MOUNT'});
});
test('exact read-only mount checked before hashes and rechecked before/after engine readiness',async()=>{
  const f=fixture(),command=engineLaunch(f),events=[];let drift=false;
  const verified=await verifyLaunchFiles(command,{readMountInfo:async(path,max)=>{events.push(['mount',path,max]);return Buffer.from(drift?mount.replace(' ro,',' rw,'):mount);},
    hashFile:async(path,sha256)=>{events.push(['hash',path,sha256]);return {path,sha256,bytes:path===MODEL_PATH?42:17};},unchangedFile:async record=>events.push(['unchanged',record.path])});
  assert.equal(events[0][0],'mount');assert.deepEqual(events.filter(e=>e[0]==='hash'),[['hash',ENGINE_EXECUTABLE,ENGINE_EXECUTABLE_SHA256],['hash',MODEL_PATH,f.config.modelSha256]]);
  assert.equal(verified.fileIntegrity.modelMountReadOnly,true);assert.equal(verified.fileIntegrity.modelBytes,42);drift=true;await assert.rejects(verified.verifyUnchanged(),{code:'RENDERER_MODEL_MOUNT'});
});
test('health/model readiness uses only exact GET schemas and rejects wrong loaded model/session file',async()=>{
  const calls=[];await probeEngine({fetchImpl:async(url,options)=>{calls.push([url,options]);return Response.json(url.endsWith('/health')?{status:'ok',models:1}:goodModels);}});
  assert.deepEqual(calls.map(c=>c[0]),['http://127.0.0.1:8080/health','http://127.0.0.1:8080/v1/models?include_session_options=true']);assert.ok(calls.every(c=>c[1].method==='GET'&&c[1].redirect==='error'));
  for(const health of [{status:'bad',models:1},{status:'ok',models:0},{status:'ok',models:'NaN'}])await assert.rejects(probeEngine({fetchImpl:async()=>Response.json(health)}),{code:'RENDERER_NOT_READY'});
  for(const model of [{...goodModels.data[0],loaded:false},{...goodModels.data[0],family:'other'},{...goodModels.data[0],session_options:{other:'yue2-3b-q4_0.gguf'}},{...goodModels.data[0],session_options:{'yue2.model_gguf':'wrong.gguf'}}])await assert.rejects(probeEngine({fetchImpl:async url=>Response.json(url.endsWith('/health')?{status:'ok',models:1}:{data:[model]})}));
});
test('asynchronous file preflight remains inside startup budget and cannot spawn after timeout',async()=>{
  const f=fixture();let spawned=0,signal;const began=performance.now();
  await assert.rejects(startEngine({...f,config:{...f.config,startupMs:20},verifyFiles:async(_command,options)=>{signal=options.signal;return new Promise(()=>{});},spawnImpl:()=>spawned++}),{code:'RENDERER_STARTUP_TIMEOUT'});
  assert.equal(spawned,0);assert.equal(signal.aborted,true);assert.ok(performance.now()-began<300);
});
test('successful preflight precedes fixed no-output spawn and readiness; changed source never reaches inference',async()=>{
  const f=fixture(),events=[];const child=new EventEmitter();child.pid=777;child.kill=()=>queueMicrotask(()=>child.emit('exit',0));let calls=0;
  const start=args=>startEngine({...args,spawnImpl:(file,argv,options)=>{events.push(['spawn',file,argv,options]);return child;},verifyFiles:async()=>{events.push(['verify']);return {fileIntegrity:{engineSha256:ENGINE_EXECUTABLE_SHA256,modelSha256:f.config.modelSha256,modelBytes:42,modelMountReadOnly:true},verifyUnchanged:async()=>{throw Object.assign(Error('changed'),{code:'RENDERER_FILE_CHANGED'});}};},fetchImpl:async url=>{calls++;return Response.json(url.endsWith('/health')?{status:'ok',models:1}:goodModels);}});
  const result=await executeWorker({...f.args(),start});assert.equal(result.code,'RENDERER_FILE_CHANGED');assert.equal(f.stats().postCount,0);assert.equal(f.terminal().progress.engineStarted,true);assert.equal(f.terminal().progress.engineReady,false);assert.equal(f.terminal().progress.filesVerified,true);assert.equal(f.terminal().fileIntegrity.modelBytes,42);
  assert.equal(events[0][0],'verify');const spawn=events[1];assert.equal(spawn[1],ENGINE_EXECUTABLE);assert.deepEqual(spawn[2],['--config',ENGINE_CONFIG]);assert.equal(spawn[3].cwd,'/app');assert.equal(spawn[3].stdio,'ignore');assert.equal(spawn[3].shell,false);assert.equal(calls,2);
});
test('model source drift after response preserves exact raw bytes but never terminal success',async()=>{
  const f=fixture(),base=f.start;const result=await executeWorker({...f.args(),start:async args=>Object.assign(await base(args),{verifyFiles:async()=>{throw Object.assign(Error('model changed'),{code:'RENDERER_FILE_CHANGED'});}})});
  assert.equal(result.exitCode,1);assert.equal(f.terminal().progress.responseRetained,true);assert.equal(f.terminal().outcome,'failed');assert.equal(f.terminal().code,'RENDERER_FILE_CHANGED');assert.deepEqual(f.state.get(`${f.names.evidence}/raw_response.json`),f.responseBytes);
});
