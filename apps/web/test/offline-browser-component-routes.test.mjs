// Real fixture handlers and mounted Svelte components; simulated DOM/API only.
// No Chromium, HTTP server, SQL, rendering, or provider inference runs here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { productionFixture, ids } from '../../../services/control-plane/test/fixtures/production-fixture.mjs';
import { readProductionStageComponentFixture } from './browser/production-stages-fixture/component-reads.mjs';

const web = fileURLToPath(new URL('../', import.meta.url));

test('production navigation mock serves exact saved protections and still rejects unexpected routes', () => {
  const result = spawnSync(process.execPath, ['test/browser/production-navigation.mjs'], {
    cwd: web, env: { ...process.env, SERVICE_ROAD_BROWSER_VALIDATE_ONLY: '1' }, encoding: 'utf8', timeout: 30000
  });
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /exact saved protection reads, unsupported-route rejection/);
  assert.match(result.stdout, /Browser, server, SQL, DSP, and provider not run/);
});

test('stage parent fixture limits automatic reads to the exact synthetic Song and methods', () => {
  const route = pathname => ({ method: 'GET', pathname, songId: ids.song });
  const base = `/control/v1/songs/${ids.song}`;
  assert.deepEqual(readProductionStageComponentFixture(route(`${base}/production-decisions/history`)), { attempts: [], cursor: null, partial: false, activeAttemptId: null });
  const jobs = readProductionStageComponentFixture(route(`${base}/arrangement/render-jobs`));
  assert.deepEqual(jobs, { jobs: [], cursor: null, partial: false });
  jobs.jobs.push({ status: 'fabricated' });
  assert.deepEqual(readProductionStageComponentFixture(route(`${base}/arrangement/render-jobs`)).jobs, [], 'responses cannot mutate the empty synthetic history');
  for (const input of [
    { ...route(`${base}/arrangement/render-jobs`), method: 'POST' },
    route(`${base}/arrangement/render-jobs/not-a-job`),
    route(`${base}/production-decisions`),
    route('/control/v1/songs/another-song/arrangement/render-jobs')
  ]) assert.equal(readProductionStageComponentFixture(input), null, 'unknown reads and all writes remain unmapped');
});

test('mounted ProductionChoices parent uses the browser fixture histories without hidden 404 alerts', async () => {
  const root = path.join(web, 'test/browser/production-stages-fixture');
  const output = await mkdtemp(path.join(tmpdir(), 'offline-component-routes-'));
  await build({ configFile: false, envFile: false, root, logLevel: 'error', plugins: [svelte({ configFile: false })], resolve: { alias: { $lib: path.join(web, 'src/lib') } }, build: { outDir: output, emptyOutDir: true, lib: { entry: path.join(root, 'dom-entry.ts'), formats: ['es'], fileName: () => 'fixture.mjs' }, minify: false } });
  const win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'navigator', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Event', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'localStorage', 'getComputedStyle']) Object.defineProperty(globalThis, key, { value: key === 'window' ? win : key === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[key], configurable: true, writable: true });
  globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win);
  globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  const { attachFixture, detachFixture, settleFixture } = await import(pathToFileURL(path.join(output, 'fixture.mjs')));
  const requests = [], unexpected = [], completedReads = [];
  let component;
  globalThis.fetch = async (input, init = {}) => {
    const call = { method: init.method ?? 'GET', pathname: String(input), songId: ids.song };
    requests.push(call);
    const response = readProductionStageComponentFixture(call);
    if (!response) { unexpected.push(call); throw new Error(`Unexpected fixture request: ${call.method} ${call.pathname}`); }
    const result = Response.json(response), readJson = result.json.bind(result);
    result.json = async () => { const value = await readJson(); completedReads.push(call.pathname); return value; };
    return result;
  };
  try {
    const fixture = productionFixture();
    const initialPlan = { songId: ids.song, currentRevision: { id: ids.base, revisionNumber: 1, document: fixture.source.document } };
    document.body.innerHTML = '<main id="target"></main>';
    component = attachFixture(document.querySelector('#target'), { initialPlan, parentMode: true });
    const deadline = Date.now() + 5000;
    while (!completedReads.some(pathname => pathname.endsWith('/arrangement/render-jobs')) || !completedReads.some(pathname => pathname.endsWith('/production-decisions/history'))) {
      assert.ok(Date.now() < deadline, `Both automatic parent histories must load: ${JSON.stringify(requests)}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await settleFixture();
    assert.deepEqual(unexpected, []);
    assert.ok(requests.every(call => call.method === 'GET'), 'mounting never admits rendering or producer inference');
    assert.equal(document.querySelectorAll('[role="alert"]').length, 0, document.body.textContent);
    assert.equal(document.querySelector('[aria-label="Saved arrangement render requests"]'), null, 'empty history must not render an error section');
    assert.match(document.body.textContent, /ProductionChoices parent/);
    assert.equal(document.querySelector('[data-testid="saved-count"]').textContent, 'Saved callbacks: 0');
  } finally {
    if (component) await detachFixture(component);
    await win.happyDOM.close();
    await rm(output, { recursive: true, force: true });
  }
});
