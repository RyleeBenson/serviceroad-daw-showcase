// Actual mounted production Svelte/client. HTTP and storage are synthetic;
// happy-DOM is not Chromium, audible playback, SQL/Blob, or musical acceptance.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { ids, capability, plan } from './fixtures/arrangement-recording-protection.mjs';
const web = fileURLToPath(new URL('../', import.meta.url)), root = path.join(web, 'test/browser/arrangement-protection-fixture'), out = path.join(web, 'node_modules/.cache/arrangement-render-dom');
await mkdir(out, { recursive: true });
await build({ configFile: false, envFile: false, root, plugins: [svelte({ configFile: false })], resolve: { alias: { $lib: path.join(web, 'src/lib') } }, build: { outDir: out, emptyOutDir: true, lib: { entry: path.join(root, 'dom-entry.ts'), formats: ['es'], fileName: () => 'fixture.js' }, minify: false } });
const win = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLMediaElement', 'HTMLAudioElement', 'Event', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'ResizeObserver', 'localStorage', 'getComputedStyle']) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? win : key === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[key] });
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(win); globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
HTMLMediaElement.prototype.pause = function () {}; HTMLMediaElement.prototype.load = function () {};
let currentJob = null, posts = 0, reads = 0, cancellations = 0, historyMode = false, pageReads = 0, component;
const calls = [], cases = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input), 'http://localhost'), method = init.method ?? 'GET'; calls.push({ method, path: url.pathname });
  const respond = (value, status = 200) => Response.json(value, { status });
  if (url.pathname.endsWith('/arrangement/render-jobs')) {
    if (method === 'POST') { posts++; const body = JSON.parse(init.body); currentJob = { attemptId: ids.clip, songId: ids.song, baseRevisionId: body.planRevisionId, requestKey: init.headers['idempotency-key'], status: 'queued', workflow: { status: 'queued' } }; return respond({ job: currentJob }, 202); }
    reads++;
    if (historyMode) { pageReads++; return respond(url.searchParams.has('cursor') ? { jobs: [currentJob], cursor: null, partial: false } : { jobs: [], cursor: 'next-empty-page', partial: true }); }
    return respond({ jobs: currentJob ? [currentJob] : [], cursor: null, partial: false });
  }
  if (url.pathname.includes('/arrangement/render-jobs/')) {
    if (url.pathname.endsWith('/cancel')) { cancellations++; currentJob = { ...currentJob, status: 'cancelled', workflow: { status: 'cancelled' }, cancelRequested: true }; return respond({ job: currentJob }); }
    if (url.pathname.endsWith('/recover')) { currentJob = { ...currentJob, technicalStatus: 'output_saved', workflow: { status: 'cancelled' } }; return respond({ job: currentJob }); }
    reads++; return respond({ job: currentJob });
  }
  if (url.pathname.endsWith('/arrangement/capabilities')) return respond({ recordingProtection: capability });
  if (url.pathname.endsWith('/arrangement/renders')) return respond({ renders: [] });
  if (url.pathname.endsWith('/plan')) return respond({ plan: plan() });
  if (url.pathname.endsWith('/audio-workbench')) return respond({ assets: [], regions: [] });
  if (url.pathname.endsWith('/preview-sets')) return respond({ previewSets: [] });
  if (url.pathname.endsWith('/performances')) return respond({ performances: [] });
  if (url.pathname.endsWith('/stem-separations')) return respond({ jobs: [] });
  if (url.pathname.endsWith('/stem-separation/capability')) return respond({ available: false, state: 'unavailable', execution: 'local', automaticDownloads: false, estimated: true, stemNames: [], limits: {}, model: {} });
  throw new Error(`Unexpected synthetic request: ${method} ${url.pathname}`);
};
const { attach, attachStatus, detach } = await import(pathToFileURL(path.join(out, 'fixture.js')));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const button = name => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === name);
async function wait(predicate, label) { const end = Date.now() + 5000; while (!predicate()) { if (Date.now() > end) throw new Error(`${label}: ${document.body.textContent}`); await delay(5); } }
async function click(name) { await wait(() => button(name) && !button(name).disabled, name); button(name).click(); await delay(5); }
try {
  component = attach(document.body); await click('Render & save WAV'); await wait(() => document.body.textContent.includes('Waiting for the CPU renderer'), 'queued saved job'); assert.equal(posts, 1);
  await click('Close panel'); await delay(100); const afterClose = reads; await delay(1800); assert.equal(reads, afterClose); assert.equal(cancellations, 0); cases.push('actual ArrangementPanel destroy aborts observation only, with no orphan GET loop or server cancellation');
  await click('Open panel'); await wait(() => document.body.textContent.includes('Waiting for the CPU renderer'), 'reopened discovery'); await click('Cancel render'); await wait(() => document.body.textContent.includes('Cancellation saved'), 'durable cancellation'); assert.equal(cancellations, 1); assert.equal(posts, 1); cases.push('fresh mounted panel discovers server-owned work and cancels the same attempt explicitly');
  await detach(component); component = null; document.body.innerHTML = '';
  currentJob = { ...currentJob, status: 'cancelled', technicalStatus: 'outcome_unknown', workflow: { status: 'reconciliation_required' }, retainedOutput: { contentUrl: '/control/v1/assets/retained/content' } }; historyMode = true;
  component = attachStatus(document.body, ids.song); await wait(() => button('Older render requests'), 'empty paged history remains traversable'); await click('Older render requests'); await wait(() => button('Recover saved audio'), 'cancelled unknown recovery remains reachable'); assert.ok(document.querySelector('a[href="/control/v1/assets/retained/content"]')); await click('Recover saved audio'); await wait(() => !button('Recover saved audio'), 'exact older-page recovery survives first-page refresh'); assert.ok(document.querySelector('a[href="/control/v1/assets/retained/content"]')); const afterOlder = pageReads; await delay(2200); assert.ok(pageReads > afterOlder); cases.push('empty history page can advance; cancelled unknown output exposes recovery/audio and older-history browsing continues polling');
  console.log(`PASS arrangement render DOM: ${cases.length} real component lifecycle cases, synthetic HTTP`);
} finally {
  if (component) await detach(component); await win.happyDOM.close();
  const destination = process.env.SERVICE_ROAD_DOM_EVIDENCE;
  if (destination) { await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, JSON.stringify({ evidenceType: 'actual Svelte/client in happy-DOM; synthetic HTTP, no Chromium/audio/cloud acceptance', cases, calls }, null, 2)); }
}
