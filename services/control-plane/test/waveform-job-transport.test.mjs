import { memoryGpuSlotStore } from './helpers/shared-gpu-slot-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { createWaveformJobTransport, waveformBlobPaths, createWaveformTransferStore } from '../src/waveform-job-transport.mjs';

const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private-studio/providers/Microsoft.App/jobs/waveform-existing';
const imageDigest = `sha256:${'a'.repeat(64)}`;
const template = { containers: [{ name: 'worker', image: `existing.azurecr.io/waveform@${imageDigest}`, command: ['python3', '/opt/waveform/blob_worker.py'], resources: { cpu: 8, memory: '56Gi' }, env: [{ name: 'STORAGE_ACCOUNT', value: 'privatestudio' }] }] };
async function fixture(t, mode = 'complete') {
  const root = await mkdtemp(path.join(tmpdir(), 'waveform-transport-')); t.after(() => rm(root, { recursive: true, force: true }));
  const job = { id: stableUuid('transport-job') }, locations = waveformBlobPaths(job.id), calls = [], blobs = new Map(), controller = new AbortController();
  let state = 'Running', launched = false;
  const config = { jobResourceId: resource, imageDigest, jobTemplate: template, qualified: true, workRoot: root, engineSha256: 'b'.repeat(64), runnerSha256: 'c'.repeat(64), pollMs: 1 };
  const request = { schemaVersion: 'serviceroad.waveform.request.v1', jobId: job.id, source: { path: 'input/source.wav' } }, requestBytes = Buffer.from(JSON.stringify(request));
  const resultBytes = Buffer.from('synthetic-output'), descriptor = { path: 'output/reconstruction.wav', sha256: sha256Hex(resultBytes), byteCount: resultBytes.length };
  const log = Buffer.from('synthetic stage log');
  const receipt = { jobId: job.id, requestSha256: sha256Hex(requestBytes), status: 'completed', artifacts: {}, output: descriptor, runtime: { stages: Object.fromEntries(['tokenize', 'flow', 'decode'].map(name => [name, { logPath: `logs/${name}.log`, logSha256: sha256Hex(log) }])) } };
  function output() { blobs.set(`${locations.output}receipt.json`, Buffer.from(JSON.stringify(receipt))); blobs.set(`${locations.output}${descriptor.path}`, resultBytes); for (const stage of Object.values(receipt.runtime.stages)) blobs.set(`${locations.output}${stage.logPath}`, log); }
  const store = {
    async read(name) { return blobs.get(name) ?? null; },
    async create(name, bytes) { if (blobs.has(name)) { assert.ok(blobs.get(name).equals(bytes)); return false; } blobs.set(name, bytes); return true; }
  };
  const fetchImpl = async (url, options) => {
    const target = new URL(url).pathname; calls.push({ target, method: options.method, body: options.body && JSON.parse(options.body) });
    if (target === resource && options.method === 'GET') return Response.json({ id: resource, properties: { template, configuration: { triggerType: 'Manual', replicaRetryLimit: 0, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }, replicaTimeout: 600 } } });
    if (target.endsWith('/start')) {
      launched = true;
      if (mode === 'complete' || mode === 'ack-lost') output();
      if (['ack-lost', 'unknown', 'ack-lost-failed', 'paged-failure', 'foreign-pagination'].includes(mode)) throw new Error('Start acknowledgement was lost');
      return Response.json({ id: `${resource}/executions/execution-1`, name: 'execution-1' });
    }
    if (target.endsWith('/stop')) { state = 'Stopped'; return new Response(null, { status: 202 }); }
    if (target === `${resource}/executions`) {
      const started = calls.find(c => c.target.endsWith('/start'));
      if (mode === 'paged-failure' && !new URL(url).searchParams.has('$skiptoken')) return Response.json({ value: [], nextLink: `https://management.azure.com${resource}/executions?api-version=2025-07-01&$skiptoken=second` });
      if (mode === 'foreign-pagination') return Response.json({ value: [], nextLink: `https://untrusted.example${resource}/executions?api-version=2025-07-01&$skiptoken=second` });
      return Response.json({ value: ['ack-lost-failed', 'paged-failure'].includes(mode) ? [{ id: `${resource}/executions/execution-1`, name: 'execution-1', properties: { template: started.body, status: 'Failed' } }] : [] });
    }
    return Response.json({ id: `${resource}/executions/execution-1`, name: 'execution-1', properties: { status: ['ack-lost-failed', 'paged-failure'].includes(mode) ? 'Failed' : state } });
  };
  const prepare = async (job, options, config) => {
    const workDir = path.join(root, job.id); await mkdir(path.join(workDir, 'input'), { recursive: true });
    await writeFile(path.join(workDir, 'request.json'), requestBytes); await writeFile(path.join(workDir, 'source-conversion.json'), '{}'); await writeFile(path.join(workDir, 'input/source.wav'), 'fixture');
    return { workDir, request, requestSha256: sha256Hex(requestBytes), runtime: config };
  };
  const slotStore = memoryGpuSlotStore();
  // This suite isolates legacy transport recovery; real financial authority is
  // covered separately with the actual adapter and in-memory CAS ledger.
  const financialBudget = { assertBound() {}, async reserve() { return { receipt: { receiptSha256: 'd'.repeat(64) }, async beforeDispatch() {} }; } };
  const transport = createWaveformJobTransport(config, { store, slotStore, credential: { getToken: async () => ({ token: 'synthetic-fixture-token' }) }, fetchImpl, prepare, financialBudget, sleep: async () => { if (mode === 'unknown' || mode === 'cancel') controller.abort(Object.assign(new Error('Fixture owner cancellation'), { code: 'waveform_cancel_requested' })); } });
  return { root, job, locations, calls, blobs, controller, transport, store, slotStore, config, receipt, output, options: { signal: controller.signal, onStage: async () => {}, beforeDispatch: async () => {}, beforeStop: async () => {} }, get launched() { return launched; } };
}
test('transport fixes UUID namespaces and never accepts caller URLs', () => { assert.match(waveformBlobPaths(stableUuid('id')).output, /^waveform-jobs\/v1\/outputs\//); assert.throws(() => waveformBlobPaths('../source')); });
test('one pinned job starts with only request hash and generated-output namespace', async t => {
  const f = await fixture(t); const result = await f.transport.execute(f.job, f.options);
  assert.equal((await readFile(path.join(result.workDir, 'output/reconstruction.wav'))).toString(), 'synthetic-output');
  const starts = f.calls.filter(x => x.target.endsWith('/start')); assert.equal(starts.length, 1);
  const env = starts[0].body.containers[0].env; assert.equal(env.find(x => x.name === 'WAVEFORM_OUTPUT_PREFIX').value, f.locations.output); assert.equal(env.find(x => x.name === 'WAVEFORM_REQUEST_SHA256').value, f.receipt.requestSha256);
  assert.ok(f.blobs.has(`${f.locations.request}dispatch-armed.json`));
});
test('lost start acknowledgement recovers immutable output without repeating start', async t => {
  const f = await fixture(t, 'ack-lost'); await f.transport.execute(f.job, f.options);
  await f.transport.execute({ ...f.job, recoveryOnly: true }, f.options);
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
});
test('uncertain start remains recovery-only, never blind resubmission', async t => {
  const f = await fixture(t, 'unknown'); await assert.rejects(f.transport.execute(f.job, f.options), /unverified/);
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), /unverified/);
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
});
test('a lost durable fence suppresses GPU start even after dispatch was armed', async t => {
  const f = await fixture(t); f.options.beforeDispatch = async () => { throw new Error('Lease was lost'); };
  await assert.rejects(f.transport.execute(f.job, f.options), e => e.executionStopped === true);
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 0);
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), e => e.executionStopped === true);
});
test('crash before request upload or during partial preparation closes as proven unstarted', async t => {
  const f = await fixture(t);
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), e => e.executionStopped === true);
  f.blobs.set(`${f.locations.request}input/source.wav`, Buffer.from('partial preparation'));
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), e => e.executionStopped === true);
  assert.equal(f.calls.length, 0);
});
test('recovery refuses to relabel an old result with a newly configured image or runner', async t => {
  const f = await fixture(t, 'unknown'); await assert.rejects(f.transport.execute(f.job, f.options));
  const marker = JSON.parse(f.blobs.get(`${f.locations.request}dispatch-armed.json`)); marker.runnerSha256 = 'd'.repeat(64); f.blobs.set(`${f.locations.request}dispatch-armed.json`, Buffer.from(JSON.stringify(marker)));
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), /pins differ/);
});
test('initial lost start acknowledgement resolves failed execution immediately without a receipt', async t => {
  const f = await fixture(t, 'ack-lost-failed');
  await assert.rejects(f.transport.execute(f.job, f.options), e => e.executionStopped === true);
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
  assert.equal(f.calls.filter(x => x.target === `${resource}/executions`).length, 1);
});
test('lost acknowledgement finds exact execution on later verified history pages', async t => {
  const f = await fixture(t, 'paged-failure'); await assert.rejects(f.transport.execute(f.job, f.options), e => e.executionStopped === true);
  assert.equal(f.calls.filter(x => x.target === `${resource}/executions`).length, 2); assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
});
test('ARM pagination cannot forward credentials to another origin', async t => {
  const f = await fixture(t, 'foreign-pagination'); await assert.rejects(f.transport.execute(f.job, f.options), /escapes/);
  assert.equal(f.calls.filter(x => x.target === `${resource}/executions`).length, 1);
});
test('cancellation stops exact acknowledged execution and verifies terminal state', async t => {
  const f = await fixture(t, 'cancel');
  await assert.rejects(f.transport.execute(f.job, f.options), e => e.executionStopped === true);
  assert.equal(f.calls.filter(x => x.target.endsWith('/stop')).length, 1);
  assert.ok(f.calls.some(x => x.target === `${resource}/executions/execution-1` && x.method === 'GET'));
});
test('coordinator shutdown preserves an active remote execution for readonly recovery', async t => {
  const f = await fixture(t, 'cancel');
  f.options.onStage = async () => {};
  // The fixture aborts on its first poll. Supply the coordinator-specific reason.
  const abort = f.controller.abort.bind(f.controller);
  f.controller.abort = () => abort(Object.assign(new Error('Coordinator shutdown'), { code: 'waveform_worker_shutdown' }));
  await assert.rejects(f.transport.execute(f.job, f.options), /unverified/);
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
  assert.equal(f.calls.filter(x => x.target.endsWith('/stop')).length, 0);
  f.output();
  await f.transport.execute({ ...f.job, recoveryOnly: true }, { ...f.options, signal: new AbortController().signal });
  assert.equal(f.calls.filter(x => x.target.endsWith('/start')).length, 1);
});
test('a stale stop fence cannot cancel a remote execution', async t => {
  const f = await fixture(t, 'cancel'); f.options.beforeStop = async () => { throw new Error('Lease lost before stop'); };
  await assert.rejects(f.transport.execute(f.job, f.options), /Lease lost/);
  assert.equal(f.calls.filter(x => x.target.endsWith('/stop')).length, 0);
});
test('generic transport trouble is not authority to stop paid work', async t => {
  const f = await fixture(t, 'cancel'); const abort = f.controller.abort.bind(f.controller);
  f.controller.abort = () => abort(Object.assign(new Error('Temporary storage trouble'), { code: 'waveform_store_busy' }));
  await assert.rejects(f.transport.execute(f.job, f.options), /unverified/);
  assert.equal(f.calls.filter(x => x.target.endsWith('/stop')).length, 0);
});
test('unqualified runtime, unpinned image and client dispatch variables fail closed', () => {
  for (const patch of [{ qualified: false }, { imageDigest: 'latest' }, { jobTemplate: { containers: [{ ...template.containers[0], image: 'mutable:latest' }] } }, { jobTemplate: { containers: [{ ...template.containers[0], env: [{ name: 'WAVEFORM_REQUEST_BLOB', value: 'untrusted' }] }] } }]) assert.throws(() => createWaveformJobTransport({ jobResourceId: resource, imageDigest, jobTemplate: template, qualified: true, ...patch }, {}));
});
test('artifact paths cannot replace prepared request or escape generated directory', async t => {
  const f = await fixture(t); f.receipt.output.path = 'input/source.wav'; f.output();
  await assert.rejects(f.transport.execute(f.job, f.options), /cannot replace/);
});
test('transport refuses changed output bytes despite completed receipt', async t => {
  const f = await fixture(t, 'ack-lost'); f.receipt.output.sha256 = 'e'.repeat(64);
  await assert.rejects(f.transport.execute(f.job, f.options), /missing or corrupt/);
});
test('Blob adapter creates request objects conditionally and has no output-write method', async () => {
  const writes = [], store = createWaveformTransferStore({ getBlockBlobClient: name => ({ uploadData: async (bytes, options) => { writes.push({ name, options }); } }) });
  const paths = waveformBlobPaths(stableUuid('blob'));
  await store.create(`${paths.request}request.json`, Buffer.from('{}'));
  assert.equal(writes[0].options.conditions.ifNoneMatch, '*');
  await assert.rejects(store.create(`${paths.output}receipt.json`, Buffer.from('{}')), /cannot write GPU output/);
  await assert.rejects(store.create('assets/original.wav', Buffer.from('x')));
});


test('suppression receipt upload failure still fences and durably recovers no-start without deadlock', async t => {
  const f = await fixture(t), original = f.store.create;
  f.options.beforeDispatch = async () => { throw new Error('Lease lost before dispatch'); };
  f.store.create = async (name, bytes) => { if (name.endsWith('/dispatch-suppressed.json')) throw new Error('Suppression Blob unavailable'); return original(name, bytes); };
  await assert.rejects(f.transport.execute(f.job, f.options), /Suppression Blob unavailable/);
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), error => error.executionStopped === true);
  assert.equal(f.calls.filter(call => call.target.endsWith('/start')).length, 0);
});
