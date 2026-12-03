import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createWorkerBlobStore } from '../blob-store.mjs';
import { runTranscriptionJob } from '../../../../services/control-plane/src/audio-transcription-job-worker.mjs';
import { fixture } from './fixture.mjs';
const song = '11111111-1111-4111-8111-111111111111', request = '22222222-2222-4222-8222-222222222222';
const config = { storageAccount: 'privatefixture', storageContainer: 'evidence', clientId: '99999999-9999-4999-8999-999999999999',
  manifestName: `transcription-dispatch/${song}/${request}/manifest.json`, storageTimeoutMs: 30 };
const prepared = `transcription-inputs/${song}/${request}/prepared-${'a'.repeat(64)}.wav`;
const evidence = `transcription-job-evidence/${song}/${request}/terminal.json`;
function setup({ download, upload } = {}) {
  const calls = [];
  const store = createWorkerBlobStore(config, {
    identity: { ManagedIdentityCredential: class { constructor(options) { calls.push(['credential', options]); } } },
    blob: { BlobServiceClient: class {
      constructor(url, credential, options) { calls.push(['service', url, options]); }
      getContainerClient(name) { calls.push(['container', name]); return { getBlockBlobClient(name) {
        calls.push(['blob', name]); return {
          download: (...args) => { calls.push(['download', ...args]); return download?.(...args, name) ?? { contentLength: 3, contentRange: 'bytes 0-2/3', readableStreamBody: Readable.from([Buffer.from('abc')]) }; },
          uploadData: (...args) => { calls.push(['upload', ...args]); return upload?.(...args, name) ?? {}; }
        };
      } }; }
    } }
  });
  return { store, calls };
}

test('only explicit managed identity and fixed HTTPS account/container; bounded non-retrying SDK options', async () => {
  const { store, calls } = setup();
  assert.deepEqual(calls[0], ['credential', { clientId: config.clientId, retryOptions: { maxRetries: 0 } }]);
  assert.equal(calls[1][1], 'https://privatefixture.blob.core.windows.net'); assert.equal(calls[1][2].retryOptions.maxTries, 1);
  assert.deepEqual(await store.read(config.manifestName, { maxBytes: 3 }), Buffer.from('abc'));
  const call = calls.find(c => c[0] === 'download'); assert.equal(call[2], 4); assert.ok(call[3].abortSignal); assert.equal(call[3].maxRetryRequests, 0);
});

test('scope rejects source originals, unrelated attempts, arbitrary URL/path, dispatch writes and unbound prepared audio', async () => {
  const { store } = setup();
  for (const name of ['https://blob.example/?sig=secret', '../foo', 'originals/source.wav', prepared, `transcription-job-evidence/${song}/${song}/terminal.json`]) await assert.rejects(store.read(name));
  await assert.rejects(store.create(config.manifestName, Buffer.from('abc')));
  await assert.rejects(store.create(prepared, Buffer.from('abc')));
  assert.throws(() => store.bindPrepared(prepared.replace(request, song)));
  store.bindPrepared(prepared); assert.deepEqual(await store.read(prepared), Buffer.from('abc'));
  assert.throws(() => store.bindPrepared(prepared));
});

test('bounded stream rejects oversized/truncated/ranged content and closes it', async () => {
  for (const response of [
    { contentLength: 4, readableStreamBody: Readable.from([Buffer.from('abcd')]) },
    { contentLength: 3, readableStreamBody: Readable.from([Buffer.from('ab')]) },
    { contentLength: 3, contentRange: 'bytes 0-2/100', readableStreamBody: Readable.from([Buffer.from('abc')]) },
    { contentLength: 2, readableStreamBody: Readable.from([Buffer.from('abcd')]) }
  ]) {
    const { store } = setup({ download: () => response });
    await assert.rejects(store.read(config.manifestName, { maxBytes: 3 })); assert.ok(response.readableStreamBody.destroyed);
  }
});

test('hanging SDK call is bounded; timeout aborts without logging sensitive errors', async () => {
  let signal; const { store } = setup({ download: (_start, _count, options) => { signal = options.abortSignal; return new Promise(() => {}); } });
  await assert.rejects(store.read(config.manifestName), /Private worker storage operation failed/);
  assert.equal(signal.aborted, true);
});

test('conditional immutable create never overwrites and resolves equal body only', async () => {
  const { store, calls } = setup();
  assert.deepEqual(await store.create(evidence, Buffer.from('abc')), { created: true });
  const upload = calls.find(c => c[0] === 'upload'); assert.deepEqual(upload[2].conditions, { ifNoneMatch: '*' }); assert.equal(upload[2].concurrency, 1);
  const conflict = () => { throw Object.assign(new Error('private cloud URL'), { statusCode: 412, code: 'ConditionNotMet' }); };
  const equal = setup({ upload: conflict }).store;
  assert.deepEqual(await equal.create(evidence, Buffer.from('abc')), { created: false });
  await assert.rejects(equal.create(evidence, Buffer.from('other')));
});

test('drain waits pending evidence uploads and preserves failed execution semantics', async () => {
  let resolve; const { store } = setup({ upload: () => new Promise(r => { resolve = r; }) });
  const op = store.create(evidence, Buffer.from('abc')); let drained = false;
  const drain = store.drain().then(() => { drained = true; });
  await Promise.resolve(); assert.equal(drained, false); resolve({}); await op; await drain; assert.equal(drained, true);
});

test('credentials, containers, names and byte bounds fail closed', () => {
  for (const patch of [{ clientId: '' }, { storageAccount: 'https://bad' }, { storageContainer: '$root' }, { storageContainer: 'bad--name' }, { manifestName: 'x' }, { storageTimeoutMs: 30001 }]) assert.throws(() => createWorkerBlobStore({ ...config, ...patch }));
});

const addOnlyOverwrite = () => { throw Object.assign(new Error('sensitive cloud diagnostic must stay hidden'), { statusCode: 403, code: 'UnauthorizedBlobOverwrite' }); };
test('observed add-only 403 resolves only same bytes after the fixed conditional create', async () => {
  const { store, calls } = setup({ upload: addOnlyOverwrite });
  assert.deepEqual(await store.create(evidence, Buffer.from('abc')), { created: false });
  assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
  const write = calls.find(c => c[0] === 'upload'); assert.deepEqual(write[2].conditions, { ifNoneMatch: '*' });
  assert.equal(calls.filter(c => c[0] === 'download').length, 1);
  assert.ok(calls.filter(c => c[0] === 'blob').every(c => c[1] === evidence));
  await assert.rejects(store.create(evidence, Buffer.from('abd')), { code: 'WORKER_STORAGE' });
});
test('overwrite denial without exact complete readable existing bytes cannot recover', async () => {
  const reads = [
    () => { throw Object.assign(new Error('private read denied'), { statusCode: 403, code: 'AuthorizationPermissionMismatch' }); },
    () => { throw Object.assign(new Error('private absent'), { statusCode: 404, code: 'BlobNotFound' }); },
    () => ({ contentLength: 3, readableStreamBody: Readable.from([Buffer.from('abd')]) }),
    () => ({ contentLength: 3, readableStreamBody: Readable.from([Buffer.from('ab')]) }),
    () => ({ contentLength: 3, contentRange: 'bytes 0-2/100', readableStreamBody: Readable.from([Buffer.from('abc')]) }),
    () => new Promise(() => {})
  ];
  for (const download of reads) {
    const { store, calls } = setup({ upload: addOnlyOverwrite, download });
    await assert.rejects(store.create(evidence, Buffer.from('abc')), { code: 'WORKER_STORAGE' });
    assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
    await store.drain();
  }
});
test('all other denied/status/code pairs fail before a duplicate-recovery read', async () => {
  for (const [statusCode, code] of [[403, 'AuthorizationPermissionMismatch'], [403, 'AuthorizationFailure'], [403, 'AuthenticationFailed'],
    [403, 'ConditionNotMet'], [403, 'BlobAlreadyExists'], [403, 'unauthorizedBlobOverwrite'], [401, 'UnauthorizedBlobOverwrite'],
    [412, 'UnauthorizedBlobOverwrite'], [500, 'UnauthorizedBlobOverwrite'], ['403', 'UnauthorizedBlobOverwrite']]) {
    const { store, calls } = setup({ upload: () => { throw Object.assign(new Error('never expose private details'), { statusCode, code }); } });
    await assert.rejects(store.create(evidence, Buffer.from('abc')), { code: 'WORKER_STORAGE' });
    assert.equal(calls.filter(c => c[0] === 'download').length, 0);
    assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
  }
});
test('403 duplicate create never gives the worker inference-claim ownership', async () => {
  const f = fixture(); let providers = 0;
  const { store, calls } = setup({
    download: (_start, _count, _options, name) => {
      const bytes = f.state.get(name);
      if (!bytes) throw Object.assign(new Error('absent'), { statusCode: 404, code: 'BlobNotFound' });
      return { contentLength: bytes.length, readableStreamBody: Readable.from([Buffer.from(bytes)]) };
    },
    upload: (bytes, options, name) => {
      assert.deepEqual(options.conditions, { ifNoneMatch: '*' });
      assert.equal(name, f.names.started);
      // The previously absent read raced an already-created identical claim.
      f.state.set(name, Buffer.from(bytes)); addOnlyOverwrite();
    }
  });
  store.bindPrepared(f.manifest.prepared.name);
  const result = await runTranscriptionJob({ ...f.args(), store, providerFactory: async () => { providers++; throw new Error('must never initialize provider'); } });
  assert.equal(result.status, 'outcome_unknown'); assert.equal(result.recovered, true);
  assert.equal(providers, 0); assert.equal(calls.filter(c => c[0] === 'upload').length, 1);
  assert.equal(f.state.has(f.names.raw), false); assert.equal(f.state.has(f.names.terminal), false);
});
