// Hydrated production component; mocked server history/publication only.
// No live provider, SQL/Blob, browser hardware or musical acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { songId, baseRevisionId, initialPlan, producedPlan, decision } from './browser/producer-evidence-fixture/data.mjs';
import { stableJson, sha256Hex } from '../../../services/control-plane/src/domain.mjs';
import { isProductionSettled, productionLifecycleLabel, canAdoptProductionPlan } from '../src/lib/workspace/producer-lifecycle.js';

test('lifecycle evidence never promotes a raw response to saved edits/audio and terminal unknown stops polling', () => {
  assert.equal(productionLifecycleLabel({ status: 'completed' }), 'Response retained; Song save not confirmed');
  assert.equal(productionLifecycleLabel({ status: 'completed', publication: { status: 'saved' } }), 'Suggestion saved for review; edits not applied');
  assert.equal(productionLifecycleLabel({ status: 'completed', application: { status: 'applied' } }), 'Edits applied; audio not rendered');
  assert.equal(isProductionSettled({ status: 'outcome_unknown' }), false);
  assert.equal(isProductionSettled({ status: 'admission_pending', workflow: { status: 'admission_pending' } }), false);
  assert.equal(productionLifecycleLabel({ status: 'admission_pending', workflow: { status: 'admission_pending' } }), 'Saving your request');
  assert.equal(isProductionSettled({ status: 'outcome_unknown', failure: { code: 'failed', message: 'Unknown' } }), true);
  assert.equal(isProductionSettled({ status: 'outcome_unknown', workflow: { status: 'reconciliation_required' } }), true);
  assert.equal(canAdoptProductionPlan(initialPlan, producedPlan, baseRevisionId), true);
  assert.equal(canAdoptProductionPlan(producedPlan, initialPlan, producedPlan.currentRevision.id), false);
  assert.equal(canAdoptProductionPlan(producedPlan, producedPlan, baseRevisionId), false);
});

const web = fileURLToPath(new URL('../', import.meta.url)), fixture = path.join(web, 'test/browser/producer-evidence-fixture'), output = path.join(web, 'node_modules/.cache/producer-history-dom');
await build({ configFile: false, envFile: false, root: fixture, logLevel: 'error', esbuild: { tsconfigRaw: JSON.stringify({ compilerOptions: { target: 'ES2022', verbatimModuleSyntax: true } }) }, plugins: [svelte({ configFile: false })], resolve: { alias: { $lib: path.join(web, 'src/lib') } }, build: { outDir: output, emptyOutDir: true, lib: { entry: path.join(fixture, 'dom-entry.ts'), formats: ['es'], fileName: () => 'fixture.js' }, minify: false } });
const win = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLMediaElement', 'HTMLAudioElement', 'Event', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'File', 'Blob', 'localStorage', 'getComputedStyle']) Object.defineProperty(globalThis, key, { value: key === 'window' ? win : key === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[key], configurable: true, writable: true });
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win); globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
// Node's BroadcastChannel is a separate process facility; browser storage/focus
// events below exercise notifications without leaving a native channel handle.
Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
const { attachFixture, detachFixture } = await import(pathToFileURL(path.join(output, 'fixture.js')));
const attemptId = 'aaaaaaaa-1111-4111-8111-111111111111';
const summary = (extra = {}) => ({ attemptId, baseRevisionId, createdAt: '2026-10-07T21:00:00Z', status: 'queued', workflow: { status: 'queued' }, provider: { status: 'not_dispatched' }, publication: { status: 'not_started' }, ...extra });
const empty = () => ({ attempts: [], cursor: null, partial: false, activeAttemptId: null });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let component, requests, pages, record, historyFails, historyHold, prepareMode, hold, compositionMode, compositionPlan, recoveryMode;
const button = label => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
const settle = () => new Promise(resolve => setTimeout(resolve, 15));
const wait = async (predicate, label) => { const deadline = Date.now() + 5000; while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}\n${document.body.textContent}`); await settle(); } };
const click = async label => { await wait(() => button(label) && !button(label).disabled, label); button(label).click(); await settle(); };
const preparations = () => requests.filter(item => item.method === 'POST' && item.path.endsWith('/production-decisions'));
globalThis.fetch = async (url, init = {}) => {
  const parsed = new URL(String(url), 'http://localhost'), call = { path: parsed.pathname, method: init.method || 'GET', query: parsed.search, body: init.body };
  requests.push(call);
  if (call.path.endsWith('/production-decisions/history')) {
    assert.equal(call.method, 'GET'); assert.equal(init.cache, 'no-store');
    if (historyHold) await historyHold.promise;
    if (historyFails) return Response.json({ error: { message: 'Synthetic history storage failure.' } }, { status: 503 });
    return Response.json(pages[parsed.searchParams.get('cursor') || 'first'] || empty());
  }
  if (call.path.endsWith('/production-composition')) {
    if (compositionMode === 'held-preflight') await hold.promise;
    return Response.json({ planRevisionId: baseRevisionId, productionDecisionHash: sha256Hex(stableJson(compositionPlan.currentRevision.document.production)), compilation: { status: 'executable', operations: [] } });
  }
  if (call.path.endsWith('/production-composition/apply')) {
    assert.equal(call.method, 'POST');
    assert.deepEqual(JSON.parse(call.body), { planRevisionId: baseRevisionId, productionDecisionHash: sha256Hex(stableJson(compositionPlan.currentRevision.document.production)) });
    if (compositionMode === 'held-apply') await hold.promise;
    return Response.json({ applied: true, reused: false, audioProduced: false, plan: producedPlan, application: {} }, { status: 201 });
  }
  if (call.path.endsWith('/production-decisions') && call.method === 'POST') {
    if (prepareMode === 'conflict') return Response.json({ error: { code: 'production_active_request', message: 'Existing request', details: { attemptId } } }, { status: 409 });
    if (prepareMode === 'held') { await hold.promise; return Response.json({ status: 'completed', publication: { status: 'saved' }, plan: producedPlan }); }
    return Response.json(record, { status: 202 });
  }
  if (call.path.endsWith('/recover')) { if(recoveryMode==='queue'){record=summary();return Response.json(record,{status:202});} return Response.json({ status: 'completed', publication: { status: 'saved' }, plan: producedPlan }); }
  if (call.path.endsWith('/cancel')) return Response.json({ status: 'cancelled' });
  assert.match(call.path, /\/production-decisions\/[a-f\d-]+$/i);
  return Response.json(record);
};
const unmount = async () => { if (component) await detachFixture(component); component = null; document.body.innerHTML = ''; };
const mount = async (props = {}) => { document.body.innerHTML = '<main id="target"></main>'; component = attachFixture(document.querySelector('#target'), props); await wait(() => requests.some(item => item.path.endsWith('/history')), 'server history discovery'); await settle(); };
const reset = async (props = {}, setup = () => {}) => { await unmount(); localStorage.clear(); requests = []; pages = { first: empty() }; record = summary(); historyFails = false; historyHold = null; prepareMode = 'queued'; compositionMode = 'ready'; recoveryMode = 'complete'; hold = deferred(); setup(); await mount(props); };

test('saved producer discovery and explicit composition Apply through the hydrated Studio component', async t => {
  try {
    await t.test('paused inference allows explicit pending-admission recovery and cancellation without preparation', async () => {
      await reset({inferenceEnabled:false}, () => { recoveryMode='queue'; record=summary({status:'admission_pending',workflow:{status:'admission_pending'}}); pages.first={attempts:[record],cursor:null,partial:false,activeAttemptId:attemptId}; });
      await wait(()=>button('Continue saving this request'),'paused admission recovery'); assert.equal(button('Continue saving this request').disabled,false);
      await click('Continue saving this request'); assert.match(document.body.textContent,/Your request is saved in the queue/); assert.equal(JSON.parse(localStorage.getItem(`production-request:${songId}`)).attemptId,attemptId); assert.match(document.body.textContent,/Saved callbacks: 0/); assert.equal(preparations().length,0);
      await click('Stop this request'); assert.equal(localStorage.getItem(`production-request:${songId}`),null); assert.equal(preparations().length,0); assert.equal(button('Ask the producer').disabled,true);
    });
    await t.test('server history recovers pending admission without a browser key or automatic submission', async () => {
      await reset({}, () => { record = summary({ status: 'admission_pending', workflow: { status: 'admission_pending' } }); pages.first = { attempts: [record], cursor: null, partial: false, activeAttemptId: attemptId }; });
      await wait(() => document.body.textContent.includes('Saving your request'), 'pending admission discovered');
      assert.equal(preparations().length, 0); assert.equal(JSON.parse(localStorage.getItem(`production-request:${songId}`)).key, null);
      assert.equal(button('Ask the producer'), undefined); assert.equal(button('Retry this request'), undefined);
      await click('Continue saving this request');
      assert.equal(requests.at(-1).path, `/control/v1/songs/${songId}/production-decisions/${attemptId}/recover`); assert.equal(requests.at(-1).method, 'POST'); assert.equal(preparations().length, 0);
      assert.match(document.body.textContent, /Saved callbacks: 1/); assert.equal(localStorage.getItem(`production-request:${songId}`), null);
    });
    await t.test('missing browser storage discovers active work and reload does not dispatch', async () => {
      await reset({}, () => { pages.first = { attempts: [summary()], cursor: null, partial: false, activeAttemptId: attemptId }; });
      await wait(() => document.body.textContent.includes('Your request is saved in the queue'), 'queued server request');
      assert.equal(preparations().length, 0); assert.equal(JSON.parse(localStorage.getItem(`production-request:${songId}`)).key, null);
      await unmount(); localStorage.clear(); requests = []; await mount();
      await wait(() => button('Check progress'), 'reopened server request'); assert.equal(preparations().length, 0);
      record = summary({ status: 'outcome_unknown', workflow: { status: 'reconciliation_required' }, provider: { status: 'unknown' } });
      await click('Check progress'); assert.match(document.body.textContent, /Automatic checks have stopped/); assert.equal(button('Open saved suggestion').disabled, true);
    });
    await t.test('empty continuation pages remain discoverable and history selection is read-only', async () => {
      const retained = summary({ status: 'response_saved', workflow: { status: 'settled' }, savedResponse: true, decision });
      await reset({}, () => { pages.first = { ...empty(), cursor: 'next-page', partial: true }; pages['next-page'] = { ...empty(), attempts: [retained] }; record = retained; });
      assert.ok(requests.some(item => item.query === '?cursor=next-page'));
      await click('Response retained; Song save not confirmed · ' + new Date(retained.createdAt).toLocaleString());
      assert.match(document.body.textContent, /Opening history does not apply edits/); assert.equal(preparations().length, 0); assert.match(document.body.textContent, /Saved callbacks: 0/);
      await click('Open request controls'); await click('Open saved suggestion');
      await wait(() => document.body.textContent.includes('Saved callbacks: 1'), 'explicit saved-response recovery');
      assert.equal(preparations().length, 0); assert.equal(requests.filter(item => item.method === 'POST').length, 1); assert.ok(requests.at(-1).path.endsWith('/recover'));
    });
    await t.test('history failures are not empty history and new requests wait for successful discovery', async () => {
      await reset({}, () => { historyFails = true; });
      assert.equal(button('Ask the producer').disabled, true); assert.match(document.body.textContent, /Synthetic history storage failure/); assert.equal(preparations().length, 0);
      historyFails = false; await click('Refresh saved requests'); assert.equal(button('Ask the producer').disabled, false);
      prepareMode = 'conflict'; await click('Ask the producer');
      await wait(() => document.body.textContent.includes('Another producer request is already saved'), 'active claim conflict');
      assert.equal(preparations().length, 1); assert.equal(JSON.parse(localStorage.getItem(`production-request:${songId}`)).attemptId, attemptId);
      assert.ok(requests.at(-1).path.endsWith(attemptId));
    });
    await t.test('a notification from another tab discovers its saved operation with GET', async () => {
      await reset(); pages.first = { attempts: [summary()], cursor: null, partial: false, activeAttemptId: attemptId };
      window.dispatchEvent(new window.StorageEvent('storage', { key: `production-request:${songId}` }));
      await wait(() => button('Check progress'), 'other tab request'); assert.equal(preparations().length, 0);
    });
    await t.test('cancellation during history refresh cannot leave new work permanently loading', async () => {
      await reset({}, () => { pages.first = { attempts: [summary()], cursor: null, partial: false, activeAttemptId: attemptId }; });
      historyHold = deferred(); pages.first = empty();
      await click('Refresh saved requests'); await click('Stop this request');
      await wait(() => document.body.textContent.includes('Cancellation saved'), 'cancelled discovered request');
      historyHold.resolve();
      await wait(() => button('Ask the producer') && !button('Ask the producer').disabled, 'history refresh settles after cancellation');
      assert.equal(preparations().length, 0);
    });
    await t.test('a late proposal acknowledgement cannot replace a newer revision of the same Song', async () => {
      await reset(); prepareMode = 'held'; button('Ask the producer').click(); await wait(() => preparations().length === 1, 'held proposal');
      await click('Advance Song revision'); hold.resolve(); await wait(() => document.body.textContent.includes('has not been replaced'), 'late proposal guarded');
      assert.match(document.body.textContent, /Saved callbacks: 0/); assert.equal(document.querySelector('[data-testid="current-revision"]').textContent, '99999999-9999-4999-8999-999999999999');
    });
    await t.test('composition edits apply deliberately from the exact proposal and never claim generated audio', async () => {
      compositionPlan = structuredClone(initialPlan); compositionPlan.currentRevision.document.production = { ...structuredClone(decision), operations: [{ id: 'edit', kind: 'edit_composition', expectedAudibleChange: 'Raise the selected note.', parameters: { schemaVersion: 2, commands: [] }, requiredCapabilities: [], unresolvedAssumptions: [] }] };
      await reset({ startingPlan: compositionPlan });
      assert.equal(requests.filter(item => item.method === 'POST').length, 0); await click('Apply composition edits');
      await wait(() => document.body.textContent.includes('Composition edits saved'), 'composition saved');
      assert.equal(preparations().length, 0); assert.equal(requests.filter(item => item.method === 'POST').length, 1); assert.match(document.body.textContent, /No audio was rendered/);
    });
    await t.test('typed structural composition suggestions use the same explicit Apply gate', async () => {
      compositionPlan = structuredClone(compositionPlan);
      compositionPlan.currentRevision.document.production.operations[0].parameters = { schemaVersion: 3, commands: [{ type: 'edit_rational_structure', action: 'reorder' }] };
      await reset({ startingPlan: compositionPlan });
      assert.equal(requests.filter(item => item.method === 'POST').length, 0); await click('Apply composition edits');
      await wait(() => document.body.textContent.includes('Composition edits saved'), 'structural composition saved');
      assert.equal(requests.filter(item => item.method === 'POST').length, 1); assert.match(document.body.textContent, /No audio was rendered/);
    });
    await t.test('a revision change during composition preflight prevents Apply and a late Apply response cannot regress state', async () => {
      await reset({ startingPlan: compositionPlan }); compositionMode = 'held-preflight'; button('Apply composition edits').click();
      await wait(() => requests.some(item => item.path.endsWith('/production-composition')), 'held preflight'); await click('Advance Song revision'); hold.resolve(); await settle();
      assert.equal(requests.filter(item => item.method === 'POST').length, 0); assert.match(document.body.textContent, /Saved callbacks: 0/);
      await reset({ startingPlan: compositionPlan }); compositionMode = 'held-apply'; button('Apply composition edits').click();
      await wait(() => requests.some(item => item.path.endsWith('/production-composition/apply')), 'held apply'); await click('Advance Song revision'); hold.resolve();
      await wait(() => document.body.textContent.includes('Your newer Song version has not been replaced'), 'late apply guarded'); assert.match(document.body.textContent, /Saved callbacks: 0/);
    });
  } finally { await unmount(); win.happyDOM.abort(); }
});
