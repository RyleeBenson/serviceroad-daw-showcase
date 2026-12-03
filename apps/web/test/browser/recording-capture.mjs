// Native Chromium MediaRecorder + IndexedDB using Chromium-generated input.
// FFmpeg decodes actual encoded bytes. HTTP asset/SQL persistence is scripted.
// No physical microphone, cloud call, measured latency or musical acceptance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { chromium } from 'playwright';
import { recordingBrowserLaunchOptions, installRecordingStartDiagnostics, waitForRecordingStart } from './recording-start-diagnostics.mjs';
import { HttpError, sha256Hex, stableUuid } from '../../../../services/control-plane/src/domain.mjs';
import { dispatchRecordingCaptureRoute } from '../../../../services/control-plane/src/recording-capture-api.mjs';

const execute = promisify(execFile), web = fileURLToPath(new URL('../../', import.meta.url)), root = path.join(web, 'test/browser/recording-fixture');
const output = process.env.SERVICE_ROAD_BROWSER_OUTPUT || path.join(web, 'test/browser-output/recording-capture');
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(tmpdir(), 'service-road-recording-browser-'));
const songId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', revisionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', planId = stableUuid('recording-browser-plan');
const scope = 'Actual browser capture with generated audio input and local IndexedDB; mocked server persistence; no physical microphone or musical qualification.';
const requests = [], cases = [], pageErrors = [], screenshots = [], decodedEvidence = [];
const assets = new Map(), blobs = new Map(), sources = new Map(), captures = new Map();
let browser, origin, status = 'started', failure = null, browserVersion = null, ffmpegVersion = null, activePage = null, failureSnapshot = null;
const browserConsole = [], failedRequests = [];
const browserLaunch = recordingBrowserLaunchOptions(process.env.SERVICE_ROAD_CHROMIUM);
const respond = (res, value, statusCode = 200) => { res.writeHead(statusCode, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
const captureDeps = {
  song: async id => id === songId ? { id } : null,
  source: async (song, asset) => song === songId ? sources.get(asset) : null,
  revision: async (song, revision) => song === songId && revision === revisionId ? { planId, revisionId } : null,
  asset: async id => assets.get(id),
  download: async name => { const bytes = blobs.get(name); return { readableStreamBody: bytes && Readable.from([bytes.subarray(0, 7), bytes.subarray(7, 113), bytes.subarray(113)]) }; },
  persist: async ({ bytes, contentType }) => {
    const sha256 = sha256Hex(bytes), id = stableUuid(`recording-browser-manifest:${sha256}`), prior = assets.get(id);
    if (prior) return { asset: prior, inserted: false };
    const asset = { id, sha256, byteCount: bytes.length, contentType, blobName: id }; assets.set(id, asset); blobs.set(id, bytes); return { asset, inserted: true };
  },
  read: async (song, capture) => song === songId ? captures.get(capture) ?? null : null,
  list: async song => ({ recordings: song === songId ? [...captures.values()] : [], cursor: null }),
  register: async ({ songId: song, manifest, manifestAsset }) => {
    const existing = captures.get(manifest.session.id);
    if (existing && existing.manifestSha256 !== manifestAsset.sha256) throw new HttpError(409, 'recording_capture_conflict', 'Fixture capture identity conflict.');
    const binding = { songId: song, captureId: manifest.session.id, planId, baseRevisionId: manifest.session.baseRevisionId, sourceAssetId: manifest.sourceAssetId, manifestSha256: manifestAsset.sha256, manifestAsset, encodedSha256: manifest.encodedSha256, encodedByteCount: manifest.session.byteCount, linked: true };
    captures.set(manifest.session.id, binding); return { reused: !!existing };
  }
};
async function ingest(bytes, contentType) {
  const sha256 = sha256Hex(bytes), id = stableUuid(`recording-browser-original:${sha256}`), input = path.join(temporary, `${id}.webm`), raw = path.join(temporary, `${id}.f32`);
  await writeFile(input, bytes);
  const probe = JSON.parse((await execute('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'json', input])).stdout).streams[0];
  assert.ok(probe, 'encoded original has a decodable audio stream');
  await execute('ffmpeg', ['-v', 'error', '-y', '-i', input, '-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', raw]);
  const decoded = await readFile(raw), channels = Number(probe.channels), sampleRateHz = Number(probe.sample_rate), sampleCount = decoded.length / (4 * channels);
  assert.ok(Number.isSafeInteger(sampleCount) && sampleCount > 0); let energy = 0, peak = 0;
  for (let offset = 0; offset < decoded.length; offset += 4) { const value = decoded.readFloatLE(offset); assert.ok(Number.isFinite(value)); energy += value * value; peak = Math.max(peak, Math.abs(value)); }
  const rms = Math.sqrt(energy / (decoded.length / 4)); assert.ok(rms > 0, 'generated input contains an actual decoded signal');
  const asset = { id, sha256, byteCount: bytes.length, contentType, channels, sampleRateHz, blobName: id };
  assets.set(id, asset); blobs.set(id, bytes);
  const source = { role: 'source', asset, decodeSampleRateHz: sampleRateHz, sampleCount }; sources.set(id, source);
  decodedEvidence.push({ id, sha256, encodedBytes: bytes.length, codec: probe.codec_name, sampleRateHz, channels, sampleCount, durationSeconds: sampleCount / sampleRateHz, decodedSha256: sha256Hex(decoded), rms, peak });
  return source;
}
const vite = await createViteServer({ configFile: false, root, envFile: false, plugins: [svelte({ configFile: false })], resolve: { alias: { $lib: path.join(web, 'src/lib') } }, optimizeDeps: { noDiscovery: true, include: [] }, server: { watch: null, hmr: false, middlewareMode: true, fs: { allow: [web] } }, appType: 'custom' });
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname.startsWith('/control/')) {
      const parts = []; let length = 0; for await (const part of req) { length += part.length; if (length > 256 * 1024 * 1024) throw new Error('Fixture body exceeded its bound.'); parts.push(part); }
      const bytes = Buffer.concat(parts); requests.push({ method: req.method, path: url.pathname, byteCount: bytes.length });
      if (req.method === 'POST' && url.pathname === `/control/v1/songs/${songId}/audio-sources`) return respond(res, { asset: await ingest(bytes, req.headers['content-type']), deduplicated: false }, 201);
      const result = await dispatchRecordingCaptureRoute({ method: req.method, pathname: url.pathname.slice('/control'.length), body: bytes.length ? JSON.parse(bytes.toString('utf8')) : undefined, query: Object.fromEntries(url.searchParams) }, captureDeps);
      if (result) return respond(res, result.body, result.status);
      return respond(res, { error: { message: 'Unmocked fixture route.' } }, 404);
    }
    if (url.pathname === '/') {
      const { default: Fixture } = await vite.ssrLoadModule('/Fixture.svelte'), { render } = await vite.ssrLoadModule('svelte/server');
      const html = await vite.transformIndexHtml('/', (await readFile(path.join(root, 'index.html'), 'utf8')).replace('<!--SSR-->', render(Fixture, { props: { scope } }).body));
      res.setHeader('content-type', 'text/html'); return res.end(html);
    }
    vite.middlewares(req, res, () => { res.statusCode = 404; res.end(); });
  } catch (error) { respond(res, { error: { code: error.code, message: error.message } }, error.status || 500); }
});
async function localContext(options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block', ...options });
  await context.addInitScript(installRecordingStartDiagnostics);
  context.on('page', page => {
    page.on('console', message => { if (browserConsole.length < 100) browserConsole.push({ type: message.type(), text: message.text().slice(0, 2000) }); });
    page.on('requestfailed', request => { if (failedRequests.length < 100) failedRequests.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }); });
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return context;
}
async function sessions(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open('service-road-recordings-v1', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try { return await new Promise((resolve, reject) => { const tx = db.transaction('sessions', 'readonly'), request = tx.objectStore('sessions').getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
    finally { db.close(); }
  });
}
async function waitSession(page, predicate, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) { const found = (await sessions(page)).find(predicate); if (found) return found; await page.waitForTimeout(100); }
  throw new Error(`Timed out waiting for ${label}`);
}
try {
  ffmpegVersion = (await execute('ffmpeg', ['-version'])).stdout.split('\n')[0];
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(browserLaunch); browserVersion = browser.version();
  const context = await localContext(); await context.grantPermissions(['microphone'], { origin });
  const page = await context.newPage(); activePage = page; page.on('pageerror', error => pageErrors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const open = async () => { await page.goto(origin); await page.waitForFunction(() => window.__recordingCaptureHydrated); };
  await open(); await button('Record microphone').focus(); await page.keyboard.press('Enter');
  await waitForRecordingStart(page);
  const normal = await waitSession(page, row => row.state === 'recording' && row.chunkCount > 0, 'first persisted native encoder chunk');
  await button('Stop recording').click(); const stopped = await waitSession(page, row => row.id === normal.id && row.state === 'stopped', 'normal final chunk settlement');
  assert.ok(stopped.chunkCount >= 2); await page.reload(); await page.waitForFunction(() => window.__recordingCaptureHydrated);
  const reopened = await waitSession(page, row => row.id === normal.id, 'same original session after reload'); assert.equal(reopened.byteCount, stopped.byteCount); assert.equal(reopened.chunkCount, stopped.chunkCount);
  await button('Save recording').click(); await page.getByText('Recording saved as an original source. Choose its musical use in your Song.', { exact: true }).waitFor();
  const saved = await waitSession(page, row => row.id === normal.id && row.state === 'saved', 'saved typed receipt in IndexedDB');
  assert.equal(saved.completeCapture, true); assert.ok(captures.has(normal.id)); assert.equal(captures.get(normal.id).encodedSha256, saved.encodedSha256);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const completeScreenshot = path.join(output, 'recording-complete-mobile.png'); await page.screenshot({ path: completeScreenshot, fullPage: true }); screenshots.push(path.basename(completeScreenshot));
  cases.push('Native MediaRecorder captures generated input, persists final chunks in actual IndexedDB, survives reload, and saves through actual stream/manifest validation; 390px keyboard activation and layout pass.');
  await button('Record microphone').click();
  await waitForRecordingStart(page);
  const interrupted = await waitSession(page, row => row.state === 'recording' && row.id !== normal.id && row.chunkCount > 0, 'persisted prefix before reload interruption');
  await page.reload(); await page.waitForFunction(() => window.__recordingCaptureHydrated); await button('Recover retained portion').click();
  const partial = await waitSession(page, row => row.state === 'interrupted' && row.recoveredFromSessionId === interrupted.id, 'separate retained-prefix snapshot');
  assert.equal(partial.completeCapture, false); assert.equal((await sessions(page)).find(row => row.id === interrupted.id).state, 'recording');
  await button('Save partial recording').click(); await page.getByText('The retained partial recording is saved as a source. Review it before using it.', { exact: true }).waitFor();
  const partialSaved = await waitSession(page, row => row.id === partial.id && row.state === 'saved', 'saved partial receipt'); assert.equal(partialSaved.completeCapture, false);
  await page.reload(); await page.waitForFunction(() => window.__recordingCaptureHydrated); await page.getByText('Saved recordings in this Song', { exact: true }).click();
  await page.getByText(/Retained partial recording · original source saved/).waitFor(); assert.equal(captures.size, 2);
  const partialScreenshot = path.join(output, 'recording-partial-history-mobile.png'); await page.screenshot({ path: partialScreenshot, fullPage: true }); screenshots.push(path.basename(partialScreenshot));
  cases.push('Reload during capture leaves a recoverable original; a separate partial snapshot decodes successfully, saves with completeCapture false, and is rediscovered through typed GET after another reload.');
  const deniedContext = await localContext(), deniedPage = await deniedContext.newPage(); activePage = deniedPage; deniedPage.on('pageerror', error => pageErrors.push(error.message));
  const cdp = await deniedContext.newCDPSession(deniedPage), target = await cdp.send('Target.getTargetInfo');
  await cdp.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin, browserContextId: target.targetInfo.browserContextId });
  await deniedPage.goto(origin); await deniedPage.waitForFunction(() => window.__recordingCaptureHydrated); const beforeRequests = requests.length;
  await deniedPage.getByRole('button', { name: 'Record microphone', exact: true }).click(); await deniedPage.getByRole('alert').filter({ hasText: /denied|not allowed|permission/i }).waitFor();
  assert.equal((await sessions(deniedPage)).length, 0); assert.ok(requests.slice(beforeRequests).every(request => request.method === 'GET'));
  cases.push('Native permission denial surfaces an error, creates no recording session or source POST, and leaves existing saved history readable.');
  assert.deepEqual(pageErrors, []); assert.equal(decodedEvidence.length, 2); assert.ok(decodedEvidence.every(item => item.codec === 'opus' && item.sampleRateHz === 48000));
  status = 'passed'; console.log(`PASS ${cases.length} recording browser scenarios; native generated-input MediaRecorder/IndexedDB and actual FFmpeg decode; HTTP persistence scripted.`);
} catch (error) {
  status = 'failed'; failure = String(error);
  if (activePage) {
    failureSnapshot = await activePage.evaluate(async () => {
      const state = { bodyText: document.body.innerText.slice(0, 40000), html: document.documentElement.outerHTML.slice(0, 100000), statuses: [...document.querySelectorAll('[role="status"]')].map(node => node.textContent), alerts: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent), buttons: [...document.querySelectorAll('button')].map(node => ({ text: node.textContent, disabled: node.disabled })), visibility: document.visibilityState, native: window.__serviceRoadRecordingDiagnostics?.(), sessions: null, sessionReadError: null, microphonePermission: null, devices: null, deviceReadError: null, supportedConstraints: navigator.mediaDevices?.getSupportedConstraints?.() ?? null };
      try {
        const details = await Promise.race([Promise.all([navigator.permissions.query({ name: 'microphone' }), navigator.mediaDevices.enumerateDevices()]), new Promise((_, reject) => setTimeout(() => reject(new Error('Diagnostic device read timed out')), 2000))]);
        state.microphonePermission = details[0].state;
        state.devices = details[1].map(device => ({ kind: device.kind, hasLabel: !!device.label, isDefault: device.deviceId === 'default' }));
      } catch (cause) { state.deviceReadError = String(cause); }
      try {
        state.sessions = await Promise.race([new Promise(async (resolve, reject) => {
          try {
            if (indexedDB.databases && !(await indexedDB.databases()).some(value => value.name === 'service-road-recordings-v1')) { resolve([]); return; }
            const request = indexedDB.open('service-road-recordings-v1', 1); request.onerror = () => reject(request.error);
            request.onsuccess = () => { const db = request.result; if (!db.objectStoreNames.contains('sessions')) { db.close(); resolve([]); return; } const read = db.transaction('sessions', 'readonly').objectStore('sessions').getAll(); read.onsuccess = () => { db.close(); resolve(read.result); }; read.onerror = () => { db.close(); reject(read.error); }; };
          } catch (cause) { reject(cause); }
        }), new Promise((_, reject) => setTimeout(() => reject(new Error('Diagnostic session read timed out')), 2000))]);
      } catch (cause) { state.sessionReadError = String(cause); }
      return state;
    }).catch(cause => ({ diagnosticError: String(cause) }));
    const screenshot = path.join(output, 'recording-failure.png');
    await activePage.screenshot({ path: screenshot, fullPage: true }).then(() => screenshots.push(path.basename(screenshot))).catch(() => {});
    await writeFile(path.join(output, 'recording-failure-state.json'), JSON.stringify(failureSnapshot, null, 2));
  }
  throw error;
}
finally {
  const manifests = [...captures.values()].map(binding => JSON.parse(blobs.get(binding.manifestAsset.blobName).toString('utf8')));
  await writeFile(path.join(output, 'recording-capture-verification.json'), JSON.stringify({ scope, status, failure, failureSnapshot, browserConsole, failedRequests, browserVersion, browserChannel: browserLaunch.channel ?? 'explicit-executable', executablePath: browserLaunch.executablePath ?? chromium.executablePath(), launchArgs: browserLaunch.args, ffmpegVersion, physicalMicrophone: false, liveSqlBlob: false, providerInvoked: false, timingQualified: false, musicalQualification: false, cases, screenshots, decodedEvidence, manifests, requests, pageErrors }, null, 2));
  await browser?.close(); await vite.close(); server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve)); await rm(temporary, { recursive: true, force: true });
}
