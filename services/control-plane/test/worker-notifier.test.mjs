import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
// Match API imports: Undici installs the dispatcher used by built-in fetch.
import 'undici';
import { createWorkerNotifier } from '../src/worker-notifier.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(fetchImpl, enabled = () => true) {
  const timers = new Map(), delays = [], logs = []; let id = 0;
  const notifier = createWorkerNotifier({host:'127.0.0.1',port:8788,enabled,maxDelayMs:4000}, {
    fetchImpl, now:()=>100, log:message=>logs.push(message),
    setTimer(fn,delay){const timer=++id;timers.set(timer,fn);delays.push(delay);return timer;}, clearTimer(timer){timers.delete(timer);}
  });
  return {notifier,timers,delays,logs,async retry(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn();await tick();}};
}
test('notification rejects timeout, non-2xx and invalid ACK, retrying with capped backoff until acknowledged',async()=>{
  let count=0;
  const f=fixture(async()=>{count++;if(count===1)throw new Error('socket');if(count<4)return new Response(null,{status:503});if(count===4)return Response.json({accepted:false},{status:202});return Response.json({accepted:true},{status:202});});
  f.notifier.kick();await tick();
  assert.equal(f.notifier.status().state,'retrying');assert.equal(f.notifier.status().pending,true);
  for(let i=0;i<4;i++)await f.retry();
  assert.deepEqual(f.delays,[1000,2000,4000,4000]);assert.equal(count,5);assert.equal(f.notifier.status().state,'acknowledged');assert.equal(f.timers.size,0);assert.equal(f.logs.length,4);
});
test('a commit arriving during a notification requires a subsequent kick, not the old ACK',async()=>{
  const responses=[];let calls=0;
  const f=fixture(()=>{calls++;return new Promise(resolve=>responses.push(resolve));});
  f.notifier.kick();f.notifier.kick();assert.equal(calls,1);
  responses.shift()(Response.json({accepted:true},{status:202}));await tick();assert.equal(calls,2);assert.equal(f.notifier.status().pending,true);
  responses.shift()(Response.json({accepted:true},{status:202}));await tick();assert.equal(f.notifier.status().pending,false);
});
test('disabled notifier never sends, schedules retries, or claims an ACK',async()=>{
  let calls=0;const f=fixture(async()=>{calls++;},()=>false);
  assert.equal(f.notifier.kick().state,'disabled');await tick();assert.equal(calls,0);assert.equal(f.timers.size,0);
});
test('shutdown cancels retries; a new API instance startup kick repairs committed-but-unnotified work',async()=>{
  let calls=0;const failed=fixture(async()=>{calls++;throw new Error('offline');});
  failed.notifier.kick();await tick();failed.notifier.stop();assert.equal(failed.timers.size,0);assert.equal(failed.notifier.status().state,'stopped');
  const restarted=fixture(async()=>{calls++;return Response.json({accepted:true},{status:202});});
  restarted.notifier.kick();await tick();assert.equal(restarted.notifier.status().pending,false);assert.equal(calls,2);
});

test('commit-before-notify crash is repaired by the replacement API startup kick under the sole-writer contract',async()=>{
  const sqlQueue=[];let scans=0;
  const worker=async()=>{scans++;sqlQueue.splice(0);return Response.json({accepted:true},{status:202});};
  const oldApi=fixture(worker);oldApi.notifier.kick();await tick(); // Initial empty startup scan.
  sqlQueue.push({id:'committed-before-crash'});oldApi.notifier.stop(); // Crash before enqueue kick.
  assert.equal(sqlQueue.length,1);
  const newApi=fixture(worker);newApi.notifier.kick();await tick();
  assert.equal(sqlQueue.length,0);assert.equal(scans,2);assert.equal(newApi.notifier.status().pending,false);
});


test('empty notification reaches the loopback worker with the installed Undici dispatcher', { timeout: 5000 }, async t => {
  let requests = 0, bodyBytes = 0;
  const server = createServer(async (request, response) => {
    requests += 1;
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/notify');
    for await (const chunk of request) bodyBytes += chunk.length;
    response.writeHead(202, { 'content-type': 'application/json' }).end('{"accepted":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const notifier = createWorkerNotifier({ host: '127.0.0.1', port: server.address().port, enabled: () => true }, {
    fetchImpl: (url, options) => {
      assert.equal(new Headers(options.headers).has('content-length'), false);
      return fetch(url, options);
    }
  });
  t.after(async () => { notifier.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  notifier.kick();
  const deadline = Date.now() + 3000;
  while (notifier.status().pending && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(notifier.status().state, 'acknowledged');
  assert.equal(notifier.status().attempts, 1);
  assert.equal(requests, 1);
  assert.equal(bodyBytes, 0);
});
