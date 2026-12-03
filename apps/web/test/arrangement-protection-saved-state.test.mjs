// Actual mounted fixture and production Plan/render clients; synthetic server
// history and happy-DOM only. No Chromium, SQL/Blob, audio or inference proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webcrypto } from 'node:crypto';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { ids, plan, capability } from './fixtures/arrangement-recording-protection.mjs';
import { createSyntheticArrangementPlanStore } from './browser/arrangement-protection-fixture/saved-plan-store.mjs';

test('synthetic saved history rejects the old client-only advance and preserves detached immutable revisions', () => {
  const store = createSyntheticArrangementPlanStore(plan());
  const source = store.read(), input = { baseRevisionId: source.currentRevision.id, document: structuredClone(source.currentRevision.document) };
  input.document.arrangement.clips[0].recordingProtection = 'exact_master_pcm';
  const protectedPlan = store.append(input), history = store.history();
  assert.throws(() => store.append({ ...input, baseRevisionId: ids.other }), /current saved revision/, 'reproduce the exact rejected revision9 versus saved revision11');
  assert.deepEqual(store.history(), history, 'stale append cannot change current state or history');
  assert.deepEqual(store.read(), protectedPlan);
  input.document.arrangement.clips[0].source.startSample = 999;
  protectedPlan.currentRevision.document.arrangement.clips[0].source.startSample = 888;
  history[0].document.notes = 'mutated caller copy';
  assert.deepEqual(store.readRevision(source.currentRevision.id), source.currentRevision);
  assert.equal(store.read().currentRevision.document.arrangement.clips[0].source.startSample, 173);
});

test('saved advance, queued cancel, separate unlock, edit and second advance share the exact server revision', async () => {
  const web = fileURLToPath(new URL('../', import.meta.url)), root = path.join(web, 'test/browser/arrangement-protection-fixture');
  const output = await mkdtemp(path.join(tmpdir(), 'arrangement-saved-state-'));
  await build({ configFile: false, envFile: false, root, logLevel: 'error', plugins: [svelte({ configFile: false })], resolve: { alias: { $lib: path.join(web, 'src/lib') } }, build: { outDir: output, emptyOutDir: true, lib: { entry: path.join(root, 'dom-entry.ts'), formats: ['es'], fileName: () => 'fixture.mjs' }, minify: false } });
  const win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLMediaElement', 'HTMLAudioElement', 'Event', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'ResizeObserver', 'localStorage', 'getComputedStyle']) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? win : key === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[key] });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win); globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
  HTMLMediaElement.prototype.pause = function () {}; HTMLMediaElement.prototype.load = function () {};
  const store = createSyntheticArrangementPlanStore(plan()), requests = [], saves = [], unexpected = [];
  let component, job = null, holdAdvance = true, releaseAdvance = null;
  const { attach, detach } = await import(pathToFileURL(path.join(output, 'fixture.mjs')));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://localhost'), method = init.method ?? 'GET', body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method, path: url.pathname, body });
    const respond = (value, status = 200) => Response.json(value, { status });
    if (url.pathname === `/control/v1/songs/${ids.song}/plan/revisions` && method === 'POST') {
      const before = store.read().currentRevision.id, saved = store.append(body); saves.push({ before, baseRevisionId: body.baseRevisionId, after: saved.currentRevision.id });
      if (holdAdvance && body.summary?.startsWith('Advance the synthetic saved Plan')) { holdAdvance = false; await new Promise(resolve => { releaseAdvance = resolve; }); }
      return respond({ plan: saved }, 201);
    }
    if (url.pathname === `/control/v1/songs/${ids.song}/plan` && method === 'GET') return respond({ plan: store.read() });
    if (url.pathname.endsWith('/arrangement/render-jobs')) {
      if (method === 'POST') {
        assert.equal(body.planRevisionId, store.read().currentRevision.id);
        job = { attemptId: ids.clip, songId: ids.song, baseRevisionId: body.planRevisionId, requestKey: init.headers['idempotency-key'], status: 'queued', workflow: { status: 'queued' } };
        return respond({ job }, 202);
      }
      if (method === 'GET') return respond({ jobs: job ? [job] : [], cursor: null, partial: false });
    }
    if (url.pathname.endsWith(`/arrangement/render-jobs/${ids.clip}/cancel`) && method === 'POST') { job = { ...job, status: 'cancelled', workflow: { status: 'cancelled' }, cancelRequested: true }; return respond({ job }); }
    if (url.pathname.endsWith(`/arrangement/render-jobs/${ids.clip}`) && method === 'GET') return respond({ job });
    if (method === 'GET') {
      if (url.pathname.endsWith('/arrangement/capabilities')) return respond({ recordingProtection: capability });
      if (url.pathname.endsWith('/arrangement/renders')) return respond({ renders: [] });
      if (url.pathname.endsWith('/audio-workbench')) return respond({ assets: [], regions: [] });
      if (url.pathname.endsWith('/preview-sets')) return respond({ previewSets: [] });
      if (url.pathname.endsWith('/performances')) return respond({ performances: [] });
      if (url.pathname.endsWith('/stem-separations')) return respond({ jobs: [] });
      if (url.pathname.endsWith('/stem-separation/capability')) return respond({ available: false, state: 'unavailable', execution: 'local', automaticDownloads: false, estimated: true, stemNames: [], limits: {}, model: {} });
    }
    unexpected.push({ method, path: url.pathname }); throw new Error(`Unmocked fixture request: ${method} ${url.pathname}`);
  };
  const wait = async (predicate, label) => { const deadline = Date.now() + 5000; while (!predicate()) { assert.ok(Date.now() < deadline, `${label}: ${document.body.textContent}`); await new Promise(resolve => setTimeout(resolve, 5)); } };
  const button = name => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === name);
  const click = async name => { await wait(() => button(name) && !button(name).disabled, name); button(name).click(); };
  const protection = () => [...document.querySelectorAll('label')].find(node => node.textContent.includes('Protect this recording exactly in the final WAV'))?.querySelector('input');
  const sourceStart = () => [...document.querySelectorAll('label')].find(node => node.textContent.trim().startsWith('Source start sample'))?.querySelector('input');
  const uiRevision = () => document.querySelector('[data-testid="revision-id"]')?.textContent;
  const settled = async () => { await wait(() => uiRevision() === store.read().currentRevision.id, 'exact saved revision reaches parent'); await wait(() => document.body.textContent.includes(`Plan revision ${store.read().currentRevision.revisionNumber}`), 'exact saved revision reaches ArrangementPanel'); };
  const toggle = async checked => { await wait(() => protection() && !protection().disabled, 'protection ready'); protection().checked = checked; protection().dispatchEvent(new Event('change', { bubbles: true })); };
  try {
    component = attach(document.body); await toggle(true); await click('Save arrangement to Plan'); await wait(() => saves.length === 1, 'initial protected revision'); await settled();
    const protectedRevision = store.read().currentRevision;
    await click('Advance saved Plan'); await wait(() => releaseAdvance, 'server saved advance with response held');
    assert.equal(uiRevision(), protectedRevision.id, 'the client must not invent or adopt a revision before the save acknowledgment');
    assert.equal(button('Advance saved Plan').disabled, true);
    assert.notEqual(store.read().currentRevision.id, ids.other, 'another Song ID is never used as a synthetic revision');
    releaseAdvance(); releaseAdvance = null; await settled();
    const advancedRevision = store.read().currentRevision;
    assert.equal(advancedRevision.parentRevisionId, protectedRevision.id); assert.deepEqual(advancedRevision.document, protectedRevision.document);
    await click('Render & save WAV'); await wait(() => document.body.textContent.includes('Waiting for the CPU renderer'), 'queued render');
    assert.equal(job.baseRevisionId, advancedRevision.id);
    await click('Close panel'); await wait(() => !protection(), 'panel closed'); await click('Open panel'); await wait(() => button('Cancel render'), 'saved queued render reopens'); await click('Cancel render'); await wait(() => document.body.textContent.includes('Cancellation saved'), 'cancel saved');
    await toggle(false); assert.equal(sourceStart().disabled, true, 'source is still protected until a separate unlock revision is saved');
    await click('Save arrangement to Plan'); await wait(() => saves.length === 3, 'unlock saved from advanced revision'); await settled();
    assert.equal(saves[2].baseRevisionId, advancedRevision.id); await wait(() => !sourceStart().disabled, 'saved unlock permits source edit');
    sourceStart().value = '174'; sourceStart().dispatchEvent(new Event('change', { bubbles: true })); await click('Save arrangement to Plan'); await wait(() => saves.length === 4, 'source edit saved'); await settled();
    assert.equal(store.read().currentRevision.document.arrangement.clips[0].source.startSample, 174);
    const beforeSecondAdvance = store.read().currentRevision; await click('Advance saved Plan'); await wait(() => saves.length === 5, 'second server advance'); await settled();
    assert.equal(store.read().currentRevision.parentRevisionId, beforeSecondAdvance.id); assert.deepEqual(store.read().currentRevision.document, beforeSecondAdvance.document);
    assert.deepEqual(store.readRevision(protectedRevision.id), protectedRevision); assert.deepEqual(store.readRevision(advancedRevision.id), advancedRevision);
    assert.ok(saves.every(save => save.before === save.baseRevisionId));
    assert.equal(new Set(store.history().map(revision => revision.id)).size, 6);
    assert.deepEqual(unexpected, []); assert.equal(document.querySelectorAll('[role="alert"]').length, 0, document.body.textContent);
  } finally { releaseAdvance?.(); if (component) await detach(component); await win.happyDOM.close(); await rm(output, { recursive: true, force: true }); }
});
