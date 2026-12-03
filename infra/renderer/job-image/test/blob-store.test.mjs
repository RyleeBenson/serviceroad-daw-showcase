import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRendererBlobStore, RAW_LIMIT, JSON_LIMIT, STORAGE_ACCOUNT, STORAGE_CONTAINER, WORKER_CLIENT_ID } from '../blob-store.mjs';
const song = '11111111-1111-4111-8111-111111111111', request = '22222222-2222-4222-8222-222222222222';
const config = { storageAccount: STORAGE_ACCOUNT, storageContainer: STORAGE_CONTAINER, clientId: WORKER_CLIENT_ID,
  manifestName: `transcription-dispatch/${song}/${request}/manifest.json`, storageTimeoutMs: 30 };
const prefix = `transcription-job-evidence/${song}/${request}`, terminal = `${prefix}/terminal.json`, raw = `${prefix}/raw_response.json`;
function setup({ download, upload } = {}) {
  const calls = [];
  const store = createRendererBlobStore(config, {
    identity: { ManagedIdentityCredential: class { constructor(options) { calls.push(['credential', options]); } } },
    blob: { BlobServiceClient: class {
      constructor(url, credential, options) { calls.push(['service', url, options]); }
      getContainerClient(name) { calls.push(['container', name]); return { getBlockBlobClient(name) {
        calls.push(['blob', name]); return {
          download: (...args) => { calls.push(['download', ...args]); return download?.(...args, name) ?? { contentLength: 3, contentRange: 'bytes 0-2/3', readableStreamBody: Readable.from([Buffer.from('abc')]) }; },
          upload: (...args) => { calls.push(['upload', ...args]); return upload?.(...args, name) ?? {}; },
          uploadData: () => assert.fail('Multipart-capable API forbidden'), stageBlock: () => assert.fail('Blocks forbidden'), commitBlockList: () => assert.fail('Blocks forbidden')
        };
      } }; }
    } }
  });
  return { store, calls };
}
test('only exact existing MI/account/container, nonretrying SDK calls and single conditional Put Blob', async () => {
  const { store, calls } = setup();
  assert.deepEqual(calls[0], ['credential', { clientId: config.clientId, retryOptions: { maxRetries: 0 } }]);
  assert.equal(calls[1][1], 'https://<storage-account>.blob.core.windows.net'); assert.equal(calls[1][2].retryOptions.maxTries, 1);
  assert.deepEqual(await store.read(config.manifestName, { maxBytes: 3 }), Buffer.from('abc'));
  const call = calls.find(c => c[0] === 'download'); assert.equal(call[2], 4); assert.ok(call[3].abortSignal); assert.equal(call[3].maxRetryRequests, 0);
  assert.deepEqual(await store.create(terminal, Buffer.from('abc')), { created: true });
  const put = calls.find(c => c[0] === 'upload'); assert.equal(put[2], 3); assert.deepEqual(put[3].conditions, { ifNoneMatch: '*' });
  assert.equal(put[3].blobHTTPHeaders.blobContentType, 'application/json');
});
test('only same request evidence and exact dispatch reads; no original/prepared audio, output.wav, listing or writes to dispatch', async () => {
  const { store } = setup();
  for (const name of ['https://blob.example/?sig=secret', '../foo', 'originals/source.wav', `transcription-inputs/${song}/${request}/prepared-${'a'.repeat(64)}.wav`, `${prefix}/output.wav`, `${prefix}/runtime_short.json`, `transcription-job-evidence/${song}/${song}/terminal.json`, `transcription-dispatch/${song}/${request}/dispatch_armed.json`, 'transcription-dispatch/admission.json']) await assert.rejects(store.read(name));
  await assert.rejects(store.create(config.manifestName, Buffer.from('abc')));
  assert.equal(store.bindPrepared, undefined); assert.equal(store.list, undefined);
  for (const leaf of ['worker_started.json','raw_response.json','terminal.json',`runtime_${'f'.repeat(64)}.json`]) await store.read(`${prefix}/${leaf}`);
});
test('renderer-only raw 96MiB; all other leaves 1MiB, never broadened by maxBytes', async () => {
  const { store, calls } = setup();
  await assert.rejects(store.read(terminal, { maxBytes: JSON_LIMIT + 1 }));
  await assert.rejects(store.create(terminal, Buffer.alloc(JSON_LIMIT + 1)));
  await assert.rejects(store.read(raw, { maxBytes: RAW_LIMIT + 1 }));
  await assert.rejects(store.create(raw, Buffer.alloc(RAW_LIMIT + 1)));
  assert.equal(calls.filter(c => c[0] === 'upload').length, 0);
  await store.create(raw, Buffer.alloc(RAW_LIMIT, 32));
  const put = calls.find(c => c[0] === 'upload'); assert.equal(put[2], RAW_LIMIT); assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
});
test('bounded complete stream rejects overflow, truncation, false range and closes body', async () => {
  for (const response of [
    { contentLength: 4, readableStreamBody: Readable.from([Buffer.from('abcd')]) },
    { contentLength: 3, readableStreamBody: Readable.from([Buffer.from('ab')]) },
    { contentLength: 3, contentRange: 'bytes 0-2/100', readableStreamBody: Readable.from([Buffer.from('abc')]) },
    { contentLength: 2, readableStreamBody: Readable.from([Buffer.from('abcd')]) }
  ]) { const { store } = setup({ download: () => response }); await assert.rejects(store.read(config.manifestName, { maxBytes: 3 })); assert.ok(response.readableStreamBody.destroyed); }
});
test('hanging SDK read/write is bounded, aborted, unknown and never retried', async () => {
  let signal;
  const { store, calls } = setup({ upload: (_bytes, _length, options) => { signal = options.abortSignal; return new Promise(() => {}); } });
  await assert.rejects(store.create(terminal, Buffer.from('abc')), { code: 'RENDERER_STORAGE', outcome: 'unknown' });
  assert.equal(signal.aborted, true); assert.equal(calls.filter(c => c[0] === 'upload').length, 1); await store.drain();
});
test('known duplicate conditional create readbacks exact bytes and never grants claim ownership', async () => {
  for (const [statusCode, code] of [[412,'ConditionNotMet'],[409,'BlobAlreadyExists'],[403,'UnauthorizedBlobOverwrite']]) {
    const { store, calls } = setup({ upload: () => { throw Object.assign(new Error('private cloud diagnostic'), { statusCode, code }); } });
    assert.deepEqual(await store.create(terminal, Buffer.from('abc')), { created: false });
    assert.equal(calls.filter(c => c[0] === 'upload').length, 1); assert.equal(calls.filter(c => c[0] === 'download').length, 1);
    await assert.rejects(store.create(terminal, Buffer.from('bad')));
  }
});
test('permission denial never triggers readback/retry/alternative credential', async () => {
  for (const [statusCode, code] of [[403,'AuthorizationPermissionMismatch'],[403,'AuthorizationFailure'],[401,'AuthenticationFailed'],[403,'ConditionNotMet']]) {
    const { store, calls } = setup({ upload: () => { throw Object.assign(new Error('private'), { statusCode, code }); } });
    await assert.rejects(store.create(terminal, Buffer.from('abc')), { outcome: 'denied' });
    assert.equal(calls.filter(c => c[0] === 'download').length, 0); assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
  }
});
test('exact pins cannot be redirected and immutable bytes are copied before async SDK use', async () => {
  for (const patch of [{clientId:'99999999-9999-4999-8999-999999999999'},{storageAccount:'anotheraccount'},{storageContainer:'another-container'},{manifestName:'x'},{storageTimeoutMs:10001}]) assert.throws(() => createRendererBlobStore({...config,...patch}));
  let uploaded, finish;
  const { store } = setup({ upload: bytes => { uploaded = bytes; return new Promise(r => finish = r); } });
  const original = Buffer.from('abc'), operation = store.create(terminal, original); original.fill(0); assert.equal(uploaded.toString(), 'abc');
  let drained = false; const drain = store.drain().then(() => drained = true); await Promise.resolve(); assert.equal(drained, false);
  finish({}); await operation; await drain; assert.equal(drained, true);
});
