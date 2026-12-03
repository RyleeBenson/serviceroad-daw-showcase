// Independent adversarial review. Scripted recorder/IDB events are not actual
// microphone, browser quota, crash recovery, or audible recording qualification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRecordingController, createRecordingStore } from '../src/lib/workspace/recording-session.js';

const target = { songId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', baseRevisionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', mimeType: 'audio/webm;codecs=opus' };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('concurrent permission requests cannot overwrite a recording controller or leak an acquired input', async () => {
  const permission = deferred(), inputs = [], created = [];
  class Recorder {
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop()); }
  }
  const controller = createRecordingController({
    store: { create: async session => created.push(session), settle: async () => {} }, Recorder,
    getUserMedia: async () => { const track = { stopped: false, stop() { this.stopped = true; }, getSettings: () => ({}), addEventListener() {} }; inputs.push(track); await permission.promise; return { getTracks: () => [track], getAudioTracks: () => [track] }; },
    schedule: () => 1, unschedule() {}
  });
  const first = controller.start(target), second = controller.start(target);
  // Attach handlers before permission resolves so a correct immediate rejection
  // cannot be mistaken for an unhandled rejection by the test runner.
  const results = Promise.allSettled([first, second]); permission.resolve();
  const settled = await results; await controller.stop();
  assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(created.length, 1); assert.equal(inputs.length, 1);
  assert.ok(inputs.every(track => track.stopped));
});

test('ordinary IndexedDB read failures do not leave an unobserved transaction rejection', () => {
  const moduleUrl = new URL('../src/lib/workspace/recording-session.js', import.meta.url).href;
  const script = `
    import { createRecordingStore } from ${JSON.stringify(moduleUrl)};
    const unhandled = []; process.on('unhandledRejection', error => unhandled.push(error.message));
    globalThis.IDBKeyRange = { bound: (...bounds) => bounds };
    const database = { open() { const opening = {}; queueMicrotask(() => { opening.result = { close() {}, transaction() {
      const tx = { error: new Error('transaction read failed'), objectStore() { const fail = () => { const request = { error: new Error('request read failed') }; setImmediate(() => { request.onerror(); tx.onerror(); }); return request; }; return { get: fail, getAll: fail }; } }; return tx;
    } }; opening.onsuccess(); }); return opening; } };
    for (const method of ['read', 'list']) { try { await createRecordingStore(database)[method]('session'); } catch {} await new Promise(resolve => setImmediate(resolve)); }
    await new Promise(resolve => setImmediate(resolve)); process.stdout.write(JSON.stringify(unhandled));
  `;
  const unhandled = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(unhandled, []);
});

test('recovery after another tab completes the session cannot label a copied partial snapshot complete', async () => {
  const original = { ...target, schemaVersion: 1, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', label: 'Retained capture', state: 'saved', completeCapture: true, sourceAssetId: 'old-source', manifestAssetId: 'old-manifest', encodedSha256: 'old-hash', chunkCount: 1, byteCount: 6 };
  const retained = [{ sessionId: original.id, sequence: 0, blob: new Blob(['prefix']), byteCount: 6 }];
  const added = [];
  globalThis.IDBKeyRange = { bound: (...bounds) => bounds };
  const database = { open() { const opening = {}; queueMicrotask(() => { opening.result = { close() {}, transaction() {
    const tx = { abort() {}, objectStore(name) {
      const read = value => { const request = {}; queueMicrotask(() => { request.result = structuredClone(value); request.onsuccess(); }); return request; };
      return { get: () => read(original), getAll: () => read(retained), add(value) { added.push({ name, value }); if (name === 'chunks') setImmediate(() => tx.oncomplete()); } };
    } }; return tx;
  } }; opening.onsuccess(); }); return opening; } };
  let snapshot;
  try { snapshot = await createRecordingStore(database).recoverSnapshot(original.id); }
  catch (error) { assert.match(error.message, /recording|complete|saved|changed|recover/i); return; }
  assert.equal(snapshot.state, 'interrupted'); assert.equal(snapshot.completeCapture, false);
  assert.equal(snapshot.sourceAssetId, undefined); assert.equal(snapshot.manifestAssetId, undefined); assert.equal(snapshot.encodedSha256, undefined);
  assert.equal(added.filter(item => item.name === 'chunks').length, 1);
});
