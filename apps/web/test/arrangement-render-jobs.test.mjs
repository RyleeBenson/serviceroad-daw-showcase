import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
const source = await readFile(new URL('../src/lib/arrangement-render-api.ts', import.meta.url), 'utf8');
function client(fetch, stored = new Map()) {
  const context = vm.createContext({ fetch, setTimeout, clearTimeout, AbortController, crypto: { randomUUID: () => 'new-explicit-attempt' }, localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) }, exports: {} });
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  return { ...context.exports, stored };
}
const key = 'revision:revision:arrangement';
const job = (status, extra = {}) => ({ attemptId: 'attempt', songId: 'song', baseRevisionId: 'revision', requestKey: key, status, ...extra });
const result = value => ({ ok: true, status: 200, json: async () => value });

test('legacy {render} client contract now waits on saved job GETs after one admission POST', async () => {
  const calls = [], c = client(async (url, init) => { calls.push({ url, method: init?.method ?? 'GET' }); return result({ job: calls.length === 1 ? job('queued') : job('completed', { render: { id: 'saved' } }) }); });
  const response = await c.renderArrangementDurably('song', 'revision', { pollMs: 0 }); assert.equal(response.render.id, 'saved'); assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
});

test('lost admission ACK discovers the identical saved key without another POST', async () => {
  const calls = [], c = client(async (url, init) => { calls.push({ url, method: init?.method ?? 'GET' }); if (init?.method === 'POST') throw new Error('ACK lost'); return result({ job: job('completed', { render: { id: 'saved' } }) }); });
  assert.equal((await c.renderArrangementDurably('song', 'revision')).render.id, 'saved'); assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']); assert.match(calls[1].url, /\?key=revision%3Arevision%3Aarrangement/);
});

test('unknown output never returns a successful render or creates another attempt on deliberate retry', async () => {
  let posts = 0; const c = client(async (_url, init) => { if (init?.method === 'POST') posts++; return result({ job: job('outcome_unknown', { technicalStatus: 'outcome_unknown' }) }); });
  await assert.rejects(c.renderArrangementDurably('song', 'revision', { retryFailed: true }), /needs review or recovery/); assert.equal(posts, 1); assert.equal([...c.stored.values()][0], key);
});

test('a deliberate retry changes identity only after confirmed terminal failure and saves it before sending', async () => {
  const calls = [], stored = new Map(), c = client(async (url, init) => {
    calls.push(init?.method ?? 'GET');
    if (!init?.method) return result({ job: job('failed', { workflow: { status: 'failed' } }) });
    const requestKey = init.headers['idempotency-key']; assert.equal([...stored.values()][0], requestKey); assert.notEqual(requestKey, key);
    return result({ job: job('completed', { requestKey, render: { id: 'new' } }) });
  }, stored);
  assert.equal((await c.renderArrangementDurably('song', 'revision', { retryFailed: true })).render.id, 'new'); assert.deepEqual(calls, ['GET', 'POST']);
});

test('foreign Song/revision status cannot complete the caller or be adopted after navigation', async () => {
  const c = client(async () => result({ job: job('completed', { songId: 'other-song', render: { id: 'foreign' } }) })); await assert.rejects(c.renderArrangementDurably('song', 'revision'), /another Song/);
});

test('the shared status surface compiles and both render surfaces mount it', async () => {
  const status = await readFile(new URL('../src/lib/workspace/ArrangementRenderJobStatus.svelte', import.meta.url), 'utf8'); assert.doesNotThrow(() => compile(status, { generate: false }));
  for (const file of ['ArrangementPanel', 'ProductionChoices']) { const text = await readFile(new URL(`../src/lib/workspace/${file}.svelte`, import.meta.url), 'utf8'); assert.match(text, /<ArrangementRenderJobStatus \{songId\}/); }
  assert.match(status, /onDestroy\(\(\) => \{ mounted = false; epoch\+\+; stop\(\); \}\)/);
});


test('observing a queued render can be aborted without sending server cancellation', async () => {
  const calls = [], controller = new AbortController(); const c = client(async (url, init) => { calls.push({ url, method: init?.method ?? 'GET' }); return result({ job: job('queued') }); });
  const pending = c.renderArrangementDurably('song', 'revision', { signal: controller.signal, pollMs: 10000 }); await new Promise(resolve => setTimeout(resolve, 5)); controller.abort(new Error('View closed'));
  await assert.rejects(pending, /View closed/); assert.equal(calls.length, 1); assert.equal(calls.some(call => call.url.endsWith('/cancel')), false);
});

test('cancel-requested active work never qualifies for a fresh retry identity', async () => {
  const c = client(async () => result({ job: job('cancelled', { technicalStatus: 'cancelled', workflow: { status: 'active' }, cancelRequested: true }) }));
  await assert.rejects(c.renderArrangementDurably('song', 'revision', { retryFailed: true }), /cancelled/); assert.equal([...c.stored.values()][0], key);
});


test('bounded history always preserves active attempts even when their Map key predates 125 terminal rows', () => {
  const c = client(async () => {}), active = job('running', { attemptId: 'active-at-front', workflow: { status: 'active' } });
  const previous = [active, ...Array.from({ length: 99 }, (_, i) => job('completed', { attemptId: `old-${i}`, workflow: { status: 'settled' } }))];
  const incoming = [active, ...Array.from({ length: 25 }, (_, i) => job('completed', { attemptId: `new-${i}`, workflow: { status: 'settled' } }))];
  const merged = c.mergeArrangementRenderHistory(previous, incoming); assert.equal(merged.length, 100); assert.equal(merged[0].attemptId, active.attemptId); assert.ok(merged.some(item => item.attemptId === 'new-24'));
  const next = c.mergeArrangementRenderHistory(merged, [job('completed', { attemptId: active.attemptId, workflow: { status: 'settled' } })]); assert.equal(next.find(item => item.attemptId === active.attemptId).status, 'completed');
});


test('an older-page admission gap is retained until its exact status resolves it', () => {
  const c = client(async () => {}), pending = job('admission_pending', { attemptId: 'pending-gap' });
  assert.equal(c.mergeArrangementRenderHistory([pending], []).some(item => item.attemptId === pending.attemptId), true);
  const resolved = c.mergeArrangementRenderHistory([pending], [job('cancelled', { attemptId: pending.attemptId, workflow: { status: 'cancelled' } })]); assert.equal(resolved[0].status, 'cancelled');
});


test('partial cancel/recover action updates an older item without dropping unrelated active jobs', () => {
  const c = client(async () => {}), other = job('running', { attemptId: 'other-active', workflow: { status: 'active' } }), old = job('admission_pending', { attemptId: 'older-gap' });
  const updated = job('cancelled', { attemptId: old.attemptId, workflow: { status: 'cancelled' } });
  const rows = c.mergeArrangementRenderAction([other, old], [updated]); assert.equal(rows.find(item => item.attemptId === other.attemptId).status, 'running'); assert.equal(rows.find(item => item.attemptId === old.attemptId).status, 'cancelled');
});
