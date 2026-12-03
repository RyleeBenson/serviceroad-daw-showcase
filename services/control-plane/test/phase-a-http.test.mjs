import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { phaseAHttpFetch, createPhaseAHttpDispatcher } from '../src/phase-a-http.mjs';

test('production composer uses a matching fetch and Agent pair over real loopback HTTP', async t => {
  const received = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    received.push({ method:req.method, body });
    res.writeHead(200, { 'content-type':'text/event-stream' });
    res.end('event: response.completed\ndata: {"status":"completed"}\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const dispatcher = createPhaseAHttpDispatcher(5000);
  t.after(async () => { await dispatcher.close(); server.close(); await once(server,'close'); });
  const response = await phaseAHttpFetch(`http://127.0.0.1:${server.address().port}/responses`, {
    method:'POST', headers:{'content-type':'application/json'},body:'{"fixture":true}',dispatcher,signal:AbortSignal.timeout(5000)
  });
  assert.equal(response.status,200);
  assert.match(await response.text(),/response.completed/);
  assert.deepEqual(received,[{method:'POST',body:'{"fixture":true}'}]);
  const source = await readFile(new URL('../src/phase-a-provider.mjs',import.meta.url),'utf8');
  assert.match(source,/fetchImpl = phaseAHttpFetch/);
  assert.match(source,/let dispatcher = null/);
  assert.match(source,/dispatcher = createPhaseAHttpDispatcher\(timeoutMs\)/);
  assert.match(source,/signal:executionSignal,dispatcher/);
  assert.match(source,/if\(dispatcher\)await dispatcher\.close\(\)/);
});
