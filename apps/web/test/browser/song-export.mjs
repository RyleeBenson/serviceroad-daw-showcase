// Actual Chromium + Svelte; injected in-memory repository. No cloud or musical acceptance.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { chromium } from 'playwright';
import { createSongExportService } from '../../../../services/control-plane/src/song-export-api.mjs';
import { sha256Hex } from '../../../../services/control-plane/src/domain.mjs';
import { openSongExportBundle } from '../../../../services/control-plane/src/song-export.mjs';
const web = fileURLToPath(new URL('../../', import.meta.url)), root = path.join(web, 'test/browser/song-export-fixture');
const out = process.env.SERVICE_ROAD_BROWSER_OUTPUT || path.join(web, 'test/browser-output/song-export'); await mkdir(out, { recursive: true });
const revisionId = '22222222-2222-4222-8222-222222222222';
const snapshot = songId => ({ songId, revision: { id: revisionId, revisionNumber: 4, parentRevisionId: null, document: { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: 'Offline export UI fixture.' } }, sources: [], assets: [], references: [] });
const service = createSongExportService({ load: async songId => snapshot(songId) });
const vite = await createServer({ configFile: false, envFile: false, root, plugins: [svelte({ configFile: false })], optimizeDeps: { noDiscovery: true, include: [] }, server: { watch: null, hmr: false, middlewareMode: true, fs: { allow: [web] } }, appType: 'custom' });
let browser, mode = 'success', releaseDelayed, lastResult; const requests = [], errors = [], cases = []; let status = 'failed';
const server = createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture');
    const match = url.pathname.match(/^\/control\/v1\/songs\/([^/]+)\/exports$/);
    if (match) {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks)); requests.push({ songId: match[1], body });
      const result = await service({ songId: match[1], body }); lastResult = result;
      if (mode === 'delayed') await new Promise(resolve => { releaseDelayed = resolve; });
      const bytes = Buffer.from(result.body); if (mode === 'corrupt') bytes[10] ^= 1;
      res.writeHead(result.status, result.headers); res.end(bytes); return;
    }
    if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end(await vite.transformIndexHtml('/', await readFile(path.join(root, 'index.html'), 'utf8'))); return; }
    vite.middlewares(req, res, () => { res.statusCode = 404; res.end(); });
  } catch (error) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: String(error) } })); }
});
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.SERVICE_ROAD_CHROMIUM || undefined });
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage(); page.on('pageerror', error => errors.push(String(error)));
  const load = async () => { await page.goto(origin); await page.waitForFunction(() => window.__songExportReady); await page.locator('summary').focus(); await page.keyboard.press('Enter'); };
  const delayed = async () => { const limit = Date.now() + 5000; while (!releaseDelayed) { if (Date.now() > limit) throw new Error('Delayed fixture did not receive request.'); await new Promise(resolve => setTimeout(resolve, 5)); } };
  await load();
  assert.equal(await page.getByLabel('MIDI notes').isDisabled(), true);
  await page.getByLabel('Song snapshot', { exact: true }).focus(); await page.keyboard.press('Space'); assert.equal(await page.getByRole('button', { name: 'Prepare export', exact: true }).isDisabled(), true);
  await page.keyboard.press('Space'); await page.getByRole('button', { name: 'Prepare export', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('status').filter({ hasText: 'Verified 1 file' }).waitFor();
  assert.deepEqual(requests[0].body, { revisionId, families: ['project'] });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const waitDownload = page.waitForEvent('download'); await page.getByRole('link', { name: 'Download verified package' }).click();
  const bytes = await readFile(await (await waitDownload).path()); assert.equal(sha256Hex(bytes), lastResult.headers['x-content-sha256']); assert.equal(openSongExportBundle(bytes).manifest.portability.complete, false);
  await page.screenshot({ path: path.join(out, 'song-export-390px.png'), fullPage: true });
  cases.push('Keyboard opens details, selects family and exports;390px has no horizontal overflow;download bytes reopen against actual manifest.');
  mode = 'corrupt'; await load(); await page.getByRole('button', { name: 'Prepare export', exact: true }).click(); await page.getByRole('alert').filter({ hasText: 'bytes do not match' }).waitFor(); assert.equal(await page.getByRole('link').count(), 0);
  cases.push('Corrupt response exposes no downloadable file.');
  mode = 'delayed'; await load(); await page.getByRole('button', { name: 'Prepare export', exact: true }).click(); await delayed(); await page.getByRole('button', { name: 'Cancel download' }).click(); releaseDelayed(); releaseDelayed = null;
  await page.getByRole('status').filter({ hasText: 'Download cancelled' }).waitFor(); assert.equal(await page.getByRole('link').count(), 0);
  cases.push('Cancellation prevents a late package becoming downloadable.');
  await load(); await page.getByRole('button', { name: 'Prepare export', exact: true }).click(); await delayed(); await page.getByRole('button', { name: 'Switch Song' }).click(); releaseDelayed(); releaseDelayed = null;
  await page.waitForTimeout(100); assert.equal(await page.getByRole('link').count(), 0); assert.equal(await page.getByRole('button', { name: 'Prepare export', exact: true }).isEnabled(), true);
  cases.push('Song navigation discards pending old-root results.');
  assert.deepEqual(errors, []); status = 'passed'; console.log(`PASS ${cases.length} actual Chromium Song export fixture scenarios;no cloud or musical qualification.`);
} finally {
  releaseDelayed?.(); await browser?.close(); await vite.close(); server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(out, 'song-export-verification.json'), JSON.stringify({ status, scope: 'Actual Chromium/Svelte component;in-memory repository;no cloud/musical qualification', cases, requests, errors }, null, 2));
}
