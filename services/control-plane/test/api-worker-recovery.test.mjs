import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function serve(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return server.address().port;}
async function start(t,enabled,workerPort){
 const reserve=createServer();const port=await serve(reserve);await new Promise(resolve=>reserve.close(resolve));
 const child=spawn(process.execPath,[fileURLToPath(new URL('../src/api.mjs',import.meta.url))],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',CONTROL_RUNTIME_MODE:'development',CONTROL_PROVIDER_DISPATCH_ENABLED:String(enabled),CONTROL_API_PORT:String(port),CONTROL_WORKER_PORT:String(workerPort),CONTROL_WORKER_RETRY_MAX_MS:'1000'},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);
 const exit=new Promise(resolve=>child.once('exit',resolve));t.after(async()=>{child.kill('SIGTERM');await exit;});
 const until=Date.now()+5000;while(!output.includes('control_api_listening=')&&Date.now()<until)await sleep(10);assert.match(output,/control_api_listening=/);
 return {url:'http://127.0.0.1:'+port,get output(){return output;},health:async()=>{const response=await fetch('http://127.0.0.1:'+port+'/healthz');assert.equal(response.status,200);return response.json();}};
}
test('API restart issues retrying recovery kick and reports failed wake delivery without querying SQL',{timeout:10000},async t=>{
 let kicks=0;const server=createServer((request,response)=>{kicks++;response.writeHead(kicks<3?503:202,{'content-type':'application/json'}).end(JSON.stringify({accepted:kicks>=3}));});
 const workerPort=await serve(server);t.after(()=>new Promise(resolve=>server.close(resolve)));
 const api=await start(t,true,workerPort);let health;const until=Date.now()+1500;do{health=await api.health();if(health.workerWake.state==='retrying')break;await sleep(10);}while(Date.now()<until);
 assert.equal(health.workerWake.state,'retrying');assert.equal(health.workerWake.pending,true);
 const deadline=Date.now()+5000;while(kicks<3&&Date.now()<deadline)await sleep(20);
 health=await api.health();assert.equal(kicks,3);assert.equal(health.workerWake.state,'acknowledged');assert.equal(health.dispatchDisabled,false);assert.doesNotMatch(api.output,/sql_/);
});
test('disabled API startup and generation admission leave queued work untouched; health is SQL/provider-free',{timeout:6000},async t=>{
 let kicks=0;const server=createServer((request,response)=>{kicks++;response.writeHead(202).end('{}');});const workerPort=await serve(server);t.after(()=>new Promise(resolve=>server.close(resolve)));
 const api=await start(t,false,workerPort);const health=await api.health();assert.equal(health.dispatchDisabled,true);assert.equal(health.workerWake.state,'disabled');
 const response=await fetch(api.url+'/v1/generations',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(response.status,503);assert.equal((await response.json()).error.code,'provider_dispatch_disabled');
 await sleep(100);assert.equal(kicks,0);assert.doesNotMatch(api.output,/sql_/);
});

test('API and worker restart ordering retries a temporarily absent loopback listener',{timeout:8000},async t=>{
  const reserve=createServer();const workerPort=await serve(reserve);await new Promise(resolve=>reserve.close(resolve));
  const api=await start(t,true,workerPort);
  const deadline=Date.now()+1500;let health;do{health=await api.health();if(health.workerWake.state==='retrying')break;await sleep(10);}while(Date.now()<deadline);
  assert.equal(health.workerWake.state,'retrying');
  let kicks=0;const worker=createServer((request,response)=>{kicks++;response.writeHead(202,{'content-type':'application/json'}).end('{"accepted":true}');});
  await new Promise(resolve=>worker.listen(workerPort,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>worker.close(resolve)));
  const until=Date.now()+4000;while(kicks===0&&Date.now()<until)await sleep(20);
  assert.equal(kicks,1);assert.equal((await api.health()).workerWake.state,'acknowledged');
});
