import { memoryGpuSlotStore } from './helpers/shared-gpu-slot-fixture.mjs';
import { syntheticContinuationRuntime, syntheticContinuationRequest } from './fixtures/continuation-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { createContinuationJobTransport, continuationBlobPaths, createContinuationTransferStore } from '../src/continuation-job-transport.mjs';

const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private-studio/providers/Microsoft.App/jobs/continuation-existing';
const imageDigest = `sha256:${'a'.repeat(64)}`;
const template = { containers: [{ name: 'worker', image: `existing.azurecr.io/continuation@${imageDigest}`, command: ['python3', '/opt/continuation/blob_worker.py'], resources: { cpu: 8, memory: '56Gi' }, env: [{ name: 'STORAGE_ACCOUNT', value: 'privatestudio' }] }] };
async function fixture(t, mode = 'complete') {
  const root = await mkdtemp(path.join(tmpdir(), 'continuation-transport-')); t.after(() => rm(root, { recursive: true, force: true }));
  const job = { id: stableUuid('transport-job') }, locations = continuationBlobPaths(job.id), calls = [], blobs = new Map(), controller = new AbortController();
  let state = 'Running', launched = false, receiptReads = 0;
  const config = { ...syntheticContinuationRuntime(), jobResourceId: resource, imageDigest, jobTemplate: template, qualified: true, workRoot: root, engineSha256: 'b'.repeat(64), runnerSha256: 'c'.repeat(64), pollMs: 1 };
  if (mode === 'acceptance') {
    config.qualified = false; config.artifactReviewed = true; config.executionMode = 'private_studio_acceptance';
    config.qualification = { stage: 'artifact_reviewed', operation: 'continue_recording', protocol: config.protocol, enginePin: config.enginePin,
      backend: 'cuda', imageDigest: config.imageDigest, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256 };
  }
  const request = { schemaVersion: 'serviceroad.continuation.request.v1', jobId: job.id, source: { path: 'input/selected.wav' } }, requestBytes = Buffer.from(JSON.stringify(request));
  const resultBytes = Buffer.from('synthetic-output'), descriptor = { path: 'output/full.wav', sha256: sha256Hex(resultBytes), byteCount: resultBytes.length };
  const log = Buffer.from('synthetic stage log');
  const receipt = { jobId: job.id, requestSha256: sha256Hex(requestBytes), status: 'completed', artifacts: {full:descriptor,suffix:{...descriptor,path:'output/suffix.wav'}}, runtime: { stages: [{stage:'continue',exitCode:0,logPath:'logs/continue.log',logSha256:sha256Hex(log)}] } };
  function output() { blobs.set(`${locations.output}result.json`, Buffer.from(JSON.stringify(receipt))); for(const item of Object.values(receipt.artifacts)) blobs.set(`${locations.output}${item.path}`, resultBytes); for (const stage of Object.values(receipt.runtime.stages)) blobs.set(`${locations.output}${stage.logPath}`, log); }
  const store = {
    async read(name) {
      if (name === `${locations.output}result.json`) { receiptReads++; if (mode === 'terminal-read-uncertain' && receiptReads === 2) throw new Error('Receipt read acknowledgement lost'); }
      return blobs.get(name) ?? null;
    },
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
    if (mode.startsWith('terminal-')) { state = 'Succeeded'; if (mode === 'terminal-receipt-race') output(); }
    return Response.json({ id: `${resource}/executions/execution-1`, name: 'execution-1', properties: { status: ['ack-lost-failed', 'paged-failure'].includes(mode) ? 'Failed' : state } });
  };
  const prepare = async (job, options, config) => {
    const workDir = path.join(root, job.id); await mkdir(path.join(workDir, 'input'), { recursive: true });
    await writeFile(path.join(workDir, 'request.json'), requestBytes); await writeFile(path.join(workDir, 'source-conversion.json'), '{}'); await writeFile(path.join(workDir, 'conditioning-evidence.json'), mode === 'oversized-evidence' ? Buffer.alloc(1024 * 1024 + 1) : '{}'); await writeFile(path.join(workDir, 'input/conditioning.abc'), 'X:1\n'); await writeFile(path.join(workDir, 'input/selected.wav'), 'fixture');
    return { workDir, request, requestSha256: sha256Hex(requestBytes), runtime: config };
  };
  const slotStore = memoryGpuSlotStore();
  const transport = createContinuationJobTransport(config, { store, slotStore, credential: { getToken: async () => ({ token: 'synthetic-fixture-token' }) }, fetchImpl, prepare, sleep: async () => { if (mode === 'unknown' || mode === 'cancel') controller.abort(Object.assign(new Error('Fixture owner cancellation'), { code: 'continuation_cancel_requested' })); } });
  return { root, job, locations, calls, blobs, controller, transport, store, slotStore, config, receipt, output, options: { signal: controller.signal, onStage: async () => {}, beforeDispatch: async () => {}, beforeStop: async () => {} }, get receiptReads() { return receiptReads; }, get launched() { return launched; } };
}
test('transport fixes UUID namespaces and never accepts caller URLs', () => { assert.match(continuationBlobPaths(stableUuid('id')).output, /^continuation-jobs\/v1\/outputs\//); assert.throws(() => continuationBlobPaths('../source')); });
test('one pinned job starts with only request hash and generated-output namespace', async t => {
  const f = await fixture(t); const result = await f.transport.execute(f.job, f.options);
  assert.equal((await readFile(path.join(result.workDir, 'output/full.wav'))).toString(), 'synthetic-output');
  const starts = f.calls.filter(x => x.target.endsWith('/start')); assert.equal(starts.length, 1);
  const env = starts[0].body.containers[0].env; assert.equal(env.find(x => x.name === 'CONTINUATION_OUTPUT_PREFIX').value, f.locations.output); assert.equal(env.find(x => x.name === 'CONTINUATION_REQUEST_SHA256').value, f.receipt.requestSha256);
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
  f.blobs.set(`${f.locations.request}input/selected.wav`, Buffer.from('partial preparation'));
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
  f.controller.abort = () => abort(Object.assign(new Error('Coordinator shutdown'), { code: 'continuation_worker_shutdown' }));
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
  f.controller.abort = () => abort(Object.assign(new Error('Temporary storage trouble'), { code: 'continuation_store_busy' }));
  await assert.rejects(f.transport.execute(f.job, f.options), /unverified/);
  assert.equal(f.calls.filter(x => x.target.endsWith('/stop')).length, 0);
});
test('unqualified runtime, unpinned image and client dispatch variables fail closed', () => {
  for (const patch of [{ qualified: false }, { imageDigest: 'latest' }, { jobTemplate: { containers: [{ ...template.containers[0], image: 'mutable:latest' }] } }, { jobTemplate: { containers: [{ ...template.containers[0], env: [{ name: 'CONTINUATION_REQUEST_BLOB', value: 'untrusted' }] }] } }]) assert.throws(() => createContinuationJobTransport({ ...syntheticContinuationRuntime(), jobResourceId: resource, imageDigest, jobTemplate: template, qualified: true, ...patch }, {}));
});
test('artifact paths cannot replace prepared request or escape generated directory', async t => {
  const f = await fixture(t); f.receipt.artifacts.full.path = 'input/selected.wav'; f.output();
  await assert.rejects(f.transport.execute(f.job, f.options), /cannot replace/);
});
test('transport refuses changed output bytes despite completed receipt', async t => {
  const f = await fixture(t, 'ack-lost'); f.receipt.artifacts.full.sha256 = 'e'.repeat(64);
  await assert.rejects(f.transport.execute(f.job, f.options), /missing or corrupt/);
});
test('Blob adapter creates request objects conditionally and has no output-write method', async () => {
  const writes = [], store = createContinuationTransferStore({ getBlockBlobClient: name => ({ uploadData: async (bytes, options) => { writes.push({ name, options }); } }) });
  const paths = continuationBlobPaths(stableUuid('blob'));
  await store.create(`${paths.request}request.json`, Buffer.from('{}'));
  assert.equal(writes[0].options.conditions.ifNoneMatch, '*');
  await assert.rejects(store.create(`${paths.output}result.json`, Buffer.from('{}')), /cannot write GPU output/);
  await assert.rejects(store.create('assets/original.wav', Buffer.from('x')));
});

test('oversized input metadata is rejected before ARM qualification or GPU start', async t => {
  const f = await fixture(t, 'oversized-evidence');
  await assert.rejects(f.transport.execute(f.job, f.options), error => error.executionStopped === true && /worker bound/.test(error.message));
  assert.equal(f.calls.length, 0); assert.equal(f.blobs.has(`${f.locations.request}dispatch-armed.json`), false);
});

test('reviewed acceptance template readiness keeps artifact authorization distinct from observed native runtime', async t => {
  const f = await fixture(t, 'acceptance'), readiness = await f.transport.qualify();
  assert.equal(readiness.qualified, false); assert.equal(readiness.artifactReviewed, true); assert.equal(readiness.device, 'cuda');
  assert.equal(readiness.executionMode, 'private_studio_acceptance'); assert.equal(readiness.qualification.receiptSha256, undefined);
  const { continuationDispatchAuthorized, continuationRuntimeQualified } = await import('../src/continuation-worker-config.mjs');
  assert.equal(continuationDispatchAuthorized(readiness), true); assert.equal(continuationRuntimeQualified(readiness), false);
  assert.equal(f.calls.filter(call => call.target.endsWith('/start')).length, 0);
});

test('receipt published between initial read and exact terminal proof is verified without redispatch', async t => {
  const f = await fixture(t, 'terminal-receipt-race'), result = await f.transport.execute(f.job, f.options);
  assert.equal(f.receiptReads, 2);
  assert.deepEqual(JSON.parse(await readFile(path.join(result.workDir, 'result.json'))), f.receipt);
  assert.equal((await readFile(path.join(result.workDir, 'output/full.wav'))).toString(), 'synthetic-output');
  assert.equal((await readFile(path.join(result.workDir, 'output/suffix.wav'))).toString(), 'synthetic-output');
  assert.equal(f.calls.filter(call => call.target.endsWith('/start')).length, 1);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
});
test('receipt still absent after exact terminal proof reports known terminal missing output', async t => {
  const f = await fixture(t, 'terminal-no-receipt');
  await assert.rejects(f.transport.execute(f.job, f.options), error => error.code === 'continuation_terminal_receipt_missing' && error.executionStopped === true);
  assert.equal(f.receiptReads, 2); assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
});
test('uncertain post-terminal receipt read recovers late retained output without another start', async t => {
  const f = await fixture(t, 'terminal-read-uncertain');
  await assert.rejects(f.transport.execute(f.job, f.options), error => /acknowledgement lost/.test(error.message) && error.executionStopped !== true);
  f.output();
  const result = await f.transport.execute({ ...f.job, recoveryOnly: true }, f.options);
  assert.deepEqual(JSON.parse(await readFile(path.join(result.workDir, 'result.json'))), f.receipt);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
});


test('suppression receipt upload failure still fences and durably recovers no-start without deadlock', async t => {
  const f = await fixture(t), original = f.store.create;
  f.options.beforeDispatch = async () => { throw new Error('Lease lost before dispatch'); };
  f.store.create = async (name, bytes) => { if (name.endsWith('/dispatch-suppressed.json')) throw new Error('Suppression Blob unavailable'); return original(name, bytes); };
  await assert.rejects(f.transport.execute(f.job, f.options), /Suppression Blob unavailable/);
  await assert.rejects(f.transport.execute({ ...f.job, recoveryOnly: true }, f.options), error => error.executionStopped === true);
  assert.equal(f.calls.filter(call => call.target.endsWith('/start')).length, 0);
});
