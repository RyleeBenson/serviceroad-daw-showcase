import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { createWaveformJobTransport } from '../src/waveform-job-transport.mjs';
import { createContinuationJobTransport } from '../src/continuation-job-transport.mjs';
import { sharedGpuSlotPath } from '../src/shared-gpu-execution-slot.mjs';
import { memoryGpuSlotStore } from './helpers/shared-gpu-slot-fixture.mjs';
import { syntheticContinuationRuntime } from './fixtures/continuation-runtime.mjs';

const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private-studio/providers/Microsoft.App/jobs/shared-existing';
const imageDigest = `sha256:${'a'.repeat(64)}`;
const template = lane => ({ containers: [{ name: 'worker', image: `existing.azurecr.io/${lane}@${imageDigest}`, command: ['python3', `/${lane}.py`], resources: { cpu: 8, memory: '56Gi' }, env: [] }] });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('both real transports race one existing GPU resource and serialize their different execution overrides', { timeout: 3000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'shared-gpu-transport-')); t.after(() => rm(root, { recursive: true, force: true }));
  const slotStore = memoryGpuSlotStore(), blobs = new Map(), executions = [], starts = [];
  let maximumActive = 0;
  const store = {
    async read(name) { return blobs.get(name) ?? null; },
    async create(name, bytes) { if (blobs.has(name)) { assert.ok(blobs.get(name).equals(bytes)); return false; } blobs.set(name, bytes); return true; }
  };
  const fetchImpl = async (target, options) => {
    const pathname = new URL(target).pathname;
    if (pathname === resource) return Response.json({ id: resource, properties: { template: template('waveform'), configuration: { triggerType: 'Manual', replicaRetryLimit: 0, replicaTimeout: 600, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 } } } });
    if (pathname.endsWith('/start')) {
      const body = JSON.parse(options.body), name = `execution-${starts.length + 1}`;
      const execution = { id: `${resource}/executions/${name}`, name, properties: { status: starts.length ? 'Failed' : 'Running', template: body } };
      starts.push(body); executions.push(execution);
      maximumActive = Math.max(maximumActive, executions.filter(x => x.properties.status === 'Running').length + (execution.properties.status === 'Failed' ? 1 : 0));
      return Response.json({ id: execution.id, name });
    }
    if (pathname.endsWith('/executions')) return Response.json({ value: executions });
    const execution = executions.find(x => x.id === pathname); assert.ok(execution, 'Exact execution only'); return Response.json(execution);
  };
  const prepare = lane => async (job, options, config) => {
    const workDir = path.join(root, job.id), request = { lane, jobId: job.id }, bytes = Buffer.from(JSON.stringify(request));
    await mkdir(path.join(workDir, 'input'), { recursive: true });
    const files = lane === 'waveform' ? ['source-conversion.json', 'input/source.wav'] : ['source-conversion.json', 'conditioning-evidence.json', 'input/selected.wav', 'input/conditioning.abc'];
    for (const name of files) await writeFile(path.join(workDir, name), '{}');
    await writeFile(path.join(workDir, 'request.json'), bytes);
    return { workDir, request, requestSha256: sha256Hex(bytes), runtime: config };
  };
  const common = { jobResourceId: resource, imageDigest, qualified: true, workRoot: root, engineSha256: 'b'.repeat(64), runnerSha256: 'c'.repeat(64), pollMs: 1 };
  const dependencies = { store, slotStore, fetchImpl, credential: { getToken: async () => ({ token: 'local-fixture' }) }, sleep: async () => pause(1) };
  // This fixture tests shared physical capacity, not monetary authorization.
  const financialBudget = { assertBound() {}, async reserve() { return { receipt: { receiptSha256: 'd'.repeat(64) }, async beforeDispatch() {} }; } };
  const waveform = createWaveformJobTransport({ ...common, jobTemplate: template('waveform') }, { ...dependencies, prepare: prepare('waveform'), financialBudget });
  const continuation = createContinuationJobTransport({ ...syntheticContinuationRuntime(), ...common, jobTemplate: template('continuation'), baseJobTemplate: template('waveform') }, { ...dependencies, prepare: prepare('continuation') });
  const options = { signal: new AbortController().signal, onStage: async () => {}, beforeDispatch: async () => {}, beforeStop: async () => {} };
  const pending = Promise.allSettled([waveform.execute({ id: stableUuid('shared-waveform') }, options), continuation.execute({ id: stableUuid('shared-continuation') }, options)]);
  for (let i = 0; starts.length === 0 && i < 100; i++) await pause(5);
  assert.equal(starts.length, 1);
  await pause(20); assert.equal(starts.length, 1, 'Second lane waits while first exact execution is running');
  executions[0].properties.status = 'Failed';
  const results = await pending;
  assert.ok(results.every(x => x.status === 'rejected' && x.reason.executionStopped === true));
  assert.equal(starts.length, 2); assert.equal(maximumActive, 1);
  assert.deepEqual(starts.map(x => x.containers[0].command[1]).sort(), ['/continuation.py', '/waveform.py']);
  assert.ok(starts.every(x => x.containers[0].resources.memory === '56Gi'));
  await waveform.reconcileGpuSlot();
  assert.equal(JSON.parse((await slotStore.readVersioned(sharedGpuSlotPath(resource))).bytes).owner, null);
});
