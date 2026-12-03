import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
import { WAVEFORM_ENGINE } from '../src/waveform-contract.mjs';
import { createWaveformDispatchGuard } from '../src/waveform-dispatch-guard.mjs';
import { createWaveformJobTransport, waveformBlobPaths } from '../src/waveform-job-transport.mjs';
import { memoryGpuSlotStore } from './helpers/shared-gpu-slot-fixture.mjs';

const hash = x => sha256Hex(stableJson(x)), id = x => stableUuid(x), H = 'a'.repeat(64), NOW = Date.parse('2026-10-28T01:00:00Z');
async function fixture(t, mode = 'complete') {
  const root = await mkdtemp(path.join(tmpdir(), 'waveform-money-')); t.after(() => rm(root, { recursive: true, force: true }));
  const request = { sourceAssetId: id('source'), sourceSha256: H, sourceRegion: { startSample: 576000, endSample: 1344000, sampleRateHz: 48000 }, mode: 'reconstruction', style: 'Original guitar', lyrics: '[instrumental]', seed: 831006, narSteps: 32 };
  const source = { assetId: request.sourceAssetId, sha256: H, region: request.sourceRegion, byteCount: 8000000, decodedSampleCount: 2000000 };
  const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/fixture/providers/Microsoft.App/jobs/waveform';
  const template = { containers: [{ name: 'worker', image: `existing.azurecr.io/waveform@sha256:${H}`, command: ['python3', '/opt/waveform/blob_worker.py'], resources: { cpu: 8, memory: '56Gi' }, env: [] }] };
  const config = { jobResourceId: resource, imageDigest: `sha256:${H}`, engineSha256: H, runnerSha256: H, qualified: true, jobTemplate: template, workRoot: root, pollMs: 1 };
  let policy = { schemaVersion: 'waveform-budget-policy-v1', taskId: id('task'), authorizationEvidenceSha256: H, requestBinding: { ownerKey: H, songId: id('song'), requestSha256: hash(request), sourceSnapshotSha256: hash(source) }, runtime: { protocol: WAVEFORM_ENGINE.protocol, jobResourceId: resource, imageDigest: config.imageDigest, engineSha256: H, runnerSha256: H, enginePin: hash(WAVEFORM_ENGINE), jobTemplateSha256: hash(template), hardJobTimeoutSeconds: 2700, allocationTailAllowanceSeconds: 900, rawNanoUsdPerReplicaSecond: 433000, headroomBasisPoints: 2000, rateEvidenceSha256: H, allocationEvidenceSha256: H }, costSnapshot: { asOf: new Date(NOW).toISOString(), validUntil: new Date(NOW + 86400000).toISOString(), taskPriorNanoUsd: 0, taskStandingUpperNanoUsdPerSecond: 1000, evidenceSha256: H }, otherAggregateExposure: { scope: 'all_other_aggregate_exposure', excludesTaskId: id('task'), settledNanoUsd: 1000000000, outstandingMaximumNanoUsd: 0, furtherAdmissionMaximumNanoUsd: 0, coveredFrom: new Date(NOW).toISOString(), coveredUntil: new Date(NOW + 90000000).toISOString(), standingAccounting: 'task_standing_excluded', evidenceSha256: H }, taskCeilingNanoUsd: 4000000000, aggregateCeilingNanoUsd: 10000000000 };
  const job = { id: id('job'), ownerKey: H, songId: id('song'), projectId: id('project'), idempotencyKey: 'fixture-key', request, requestHash: hash(request), source, sourcePlanRevisionId: null, enginePin: hash(WAVEFORM_ENGINE), status: 'running', dispatchAttempted: true, leaseUntil: NOW + 86400000 };
  let row = null, version = 0, lose = false, state = 'Running', qualifiedReads = 0, preparations = 0;
  const moneyStore = { async readVersioned() { return row && structuredClone(row); }, async compareAndSwap(scope, task, etag, value) { if ((row?.etag ?? null) !== etag) return false; row = { etag: String(++version), value: structuredClone(value) }; if (lose) { lose = false; throw new Error('Synthetic lost financial ACK'); } return true; } };
  const financialBudget = createWaveformDispatchGuard({ getCostMetadata: () => policy, storage: moneyStore, readJob: async () => structuredClone(job), now: () => NOW });
  job.financialBudget = financialBudget.bind(job);
  const sourceBytes = Buffer.from('synthetic selected WAV'), wire = { schemaVersion: 'serviceroad.waveform.request.v1', jobId: job.id, mode: 'reconstruction', source: { path: 'input/source.wav', sha256: sha256Hex(sourceBytes), region: { startSample: 0, endSample: 768000, sampleRateHz: 48000 } }, sourceOriginal: { assetId: source.assetId, sha256: source.sha256, region: source.region }, style: request.style, lyrics: request.lyrics, seed: request.seed, narSteps: request.narSteps };
  const requestBytes = Buffer.from(JSON.stringify(wire)), locations = waveformBlobPaths(job.id), blobs = new Map(), calls = [], controller = new AbortController();
  const outputBytes = Buffer.from('synthetic reconstructed output'), log = Buffer.from('synthetic stage log');
  const receipt = { jobId: job.id, requestSha256: sha256Hex(requestBytes), status: 'completed', artifacts: {}, output: { path: 'output/reconstruction.wav', sha256: sha256Hex(outputBytes), byteCount: outputBytes.length }, runtime: { stages: Object.fromEntries(['tokenize', 'flow', 'decode'].map(name => [name, { logPath: `logs/${name}.log`, logSha256: sha256Hex(log) }])) } };
  function output() { blobs.set(`${locations.output}receipt.json`, Buffer.from(JSON.stringify(receipt))); blobs.set(`${locations.output}output/reconstruction.wav`, outputBytes); for (const name of ['tokenize', 'flow', 'decode']) blobs.set(`${locations.output}logs/${name}.log`, log); }
  const store = { async read(name) { return blobs.get(name) ?? null; }, async create(name, bytes) { if (blobs.has(name)) { assert.ok(blobs.get(name).equals(bytes)); return false; } blobs.set(name, bytes); return true; } };
  const prepare = async () => { preparations++; const workDir = path.join(root, job.id); await mkdir(path.join(workDir, 'input'), { recursive: true }); await writeFile(path.join(workDir, 'input/source.wav'), sourceBytes); await writeFile(path.join(workDir, 'source-conversion.json'), '{}'); await writeFile(path.join(workDir, 'request.json'), requestBytes); return { workDir, request: wire, requestSha256: sha256Hex(requestBytes), runtime: config }; };
  function execution() { const start = calls.find(x => x.target.endsWith('/start')); return { id: `${resource}/executions/one`, name: 'one', properties: { status: state, template: start?.body } }; }
  const fetchImpl = async (url, options) => {
    const target = new URL(url).pathname; calls.push({ target, method: options.method, body: options.body && JSON.parse(options.body) });
    if (target === resource) { qualifiedReads++; return Response.json({ id: resource, properties: { template, configuration: { triggerType: 'Manual', replicaRetryLimit: 0, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }, replicaTimeout: mode === 'drift' && qualifiedReads > 1 ? 3000 : 2700 } } }); }
    if (target.endsWith('/start')) { if (mode !== 'unknown') output(); if (['ack-lost', 'unknown'].includes(mode)) throw new Error('Synthetic lost start ACK'); return Response.json({ id: `${resource}/executions/one`, name: 'one' }); }
    if (target.endsWith('/executions')) return Response.json({ value: mode === 'unknown' || !calls.some(x => x.target.endsWith('/start')) ? [] : [execution()] });
    if (target.endsWith('/stop')) { state = 'Stopped'; return new Response(null, { status: 202 }); }
    return Response.json(execution());
  };
  const slotStore = memoryGpuSlotStore(), deps = { store, slotStore, credential: { getToken: async () => ({ token: 'synthetic-only' }) }, fetchImpl, prepare, financialBudget, sleep: async () => controller.abort(Object.assign(new Error('Synthetic shutdown'), { code: 'waveform_worker_shutdown' })) };
  const transport = createWaveformJobTransport(config, deps);
  return { job, config, deps, transport, calls, blobs, locations, financialBudget, output, options: { signal: controller.signal, onStage: async () => {}, beforeDispatch: async () => {}, beforeStop: async () => {} }, setPolicy(value) { policy = value; }, setState(value) { state = value; }, loseNext() { lose = true; }, get preparations() { return preparations; }, peek() { return structuredClone(row?.value); }, starts() { return calls.filter(x => x.target.endsWith('/start')).length; } };
}


test('normal transport starts with missing invalid expired and zero-budget metadata', async t => {
  for (const metadata of [null, 'not-json', { taskCeilingNanoUsd: 0 }, { costSnapshot: { validUntil: '2000-01-01' } }]) {
    const f = await fixture(t); f.setPolicy(metadata); await f.transport.execute(f.job, f.options);
    assert.equal(f.starts(), 1); assert.equal(f.peek(), undefined);
    const saved = JSON.parse(f.blobs.get(`${f.locations.request}financial-reservation.json`));
    assert.equal(saved.schemaVersion, 'waveform-dispatch-integrity-v1'); assert.equal(saved.cost.actualChargeNanoUsd, null);
  }
});
test('normal transport lost acknowledgement and recovery never repeat inference', async t => {
  const f = await fixture(t, 'ack-lost'); f.setPolicy(null); await f.transport.execute(f.job, f.options);
  await f.transport.execute({ ...f.job, recoveryOnly: true }, f.options); assert.equal(f.starts(), 1);
  f.setState('Succeeded'); const released = await f.transport.reconcileGpuSlot(); assert.equal(released.released, true); assert.equal(released.proof.basis, 'exact_arm_terminal');
});
test('normal transport unknown outcome survives restart without repeat start', async t => {
  const f = await fixture(t, 'unknown'); f.setPolicy(null); await assert.rejects(f.transport.execute(f.job, f.options), /unverified/);
  const restarted = createWaveformJobTransport(f.config, f.deps);
  await assert.rejects(restarted.execute({ ...f.job, recoveryOnly: true }, f.options), /unverified/);
  assert.equal(f.starts(), 1);
});
test('normal transport requalifies runtime and suppresses drift before start', async t => {
  const f = await fixture(t, 'drift'); await assert.rejects(f.transport.execute(f.job, f.options), /differs from/); assert.equal(f.starts(), 0);
});
test('normal transport checks freshly cancelled parent after acquiring slot', async t => {
  const f = await fixture(t); f.options.beforeDispatch = async () => { f.job.cancelRequested = true; };
  await assert.rejects(f.transport.execute(f.job, f.options), /parent_not_dispatchable/); assert.equal(f.starts(), 0);
});
test('WAV completion does not free the shared allocation', async t => {
  const f = await fixture(t); await f.transport.execute(f.job, f.options);
  const active = await f.transport.reconcileGpuSlot(); assert.equal(active.occupied, true); assert.equal(active.released, false);
  f.setState('Succeeded'); const terminal = await f.transport.reconcileGpuSlot(); assert.equal(terminal.released, true);
});
