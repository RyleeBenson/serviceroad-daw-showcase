import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CONTINUATION_ENGINE, continuationHash } from '../src/continuation-contract.mjs';
import { sha256Hex } from '../src/domain.mjs';
import { createContinuationJobTransport } from '../src/continuation-job-transport.mjs';
import { renderContinuationRuntime } from '../../../infra/azure/render-continuation-runtime.mjs';

const retained = 'example.azurecr.io/waveform@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3';
const next = `example.azurecr.io/continuation@sha256:${'a'.repeat(64)}`;
const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private/providers/Microsoft.App/jobs/existing';
async function fixture() {
  const client = '22222222-2222-4222-8222-222222222222';
  const job = { id: resource, identity: { userAssignedIdentities: { existing: { clientId: client } } }, properties: {
    provisioningState: 'Succeeded', configuration: { triggerType: 'Manual', replicaRetryLimit: 0, replicaTimeout: 600, manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 } },
    template: { containers: [{ name: 'worker', image: retained, command: ['/bin/sh'], args: ['-ec', 'exec reconstruction'], resources: { cpu: 8, memory: '56Gi' }, env:
      Object.entries({ WAVEFORM_STORAGE_ACCOUNT: 'account123', WAVEFORM_CONTAINER: 'service-road-assets', WAVEFORM_CLIENT_ID: client, WAVEFORM_RUN_TIMEOUT: '480', WAVEFORM_THREADS: '6', WAVEFORM_ATTENTION: 'eager' }).map(([name, value]) => ({ name, value })) }], initContainers: null, volumes: null } } };
  // Synthetic packaging evidence for pure release validation only. Never saved
  // as a build receipt, submitted to ARM or represented as an actual artifact.
  const packageReceipt = { schemaVersion: 'serviceroad.continuation.package-receipt.v1', executableSha256: 'b'.repeat(64), executableByteCount: 100,
    nativeExecuted: false, runtimeQualified: false, buildContextSha256: 'c'.repeat(64), buildContext: { waveformRuntimeImage: retained, files: {},
      cudaDevelImage: 'docker.io/nvidia/cuda@sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7',
      cmakeWheelSha256: '3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57' },
    models: Object.fromEntries(Object.entries(CONTINUATION_ENGINE.models).map(([name, sha256]) => [name, { sha256 }])),
    preservedReconstruction: { 'bin/yue2-waveform': 'cc645b1cac885851382c98bc662f469710768a594c7c5398c099696ff3791d43',
      'runner.py': '2f66a1c401cdbd477e683c6a879afe2e9b62b31c92fb8d831b35d1768599b64b', 'transport.py': '3ea8c46f347006567c47e0388585fb1e0fd0c23099f5be7d12546c1d554ba471' } };
  for (const [name, key] of [['runner.py', 'runnerSha256'], ['blob_worker.py', 'blobWorkerSha256'], ['models-manifest.json', 'modelManifestSha256'], ['runtime-provenance.json', 'runtimeProvenanceSha256']]) {
    packageReceipt[key] = packageReceipt.buildContext.files[name] = sha256Hex(await readFile(new URL(`../../../infra/continuation/${name}`, import.meta.url)));
  }
  for (const name of ['CMakeLists.txt', 'continuation.cpp', 'package_check.py', 'source-pins.json', 'retained-source-archive.json', 'continuation-prefix-budget.patch.json']) {
    packageReceipt.buildContext.files[name] = sha256Hex(await readFile(new URL(`../../../infra/continuation/${name}`, import.meta.url)));
  }
  packageReceipt.buildContext.files.Dockerfile = sha256Hex((await readFile(new URL('../../../infra/continuation/Dockerfile.in', import.meta.url), 'utf8')).replaceAll('@WAVEFORM_RUNTIME_IMAGE@', retained));
  return { job, packageReceipt, packageReceiptSha256: 'd'.repeat(64), image: next, artifactReviewed: true };
}

test('first private acceptance keeps persistent job and exact allocation; only execution uses the new entrypoint', async () => {
  const input = await fixture(), original = structuredClone(input.job);
  const runtime = await renderContinuationRuntime(input);
  assert.deepEqual(input.job, original);
  assert.deepEqual(runtime.baseJobTemplate, original.properties.template);
  assert.deepEqual(runtime.jobTemplate.containers[0].resources, original.properties.template.containers[0].resources);
  assert.equal(runtime.jobTemplate.containers[0].image, next);
  assert.deepEqual(runtime.jobTemplate.containers[0].command, ['/opt/waveform/venv/bin/python', '/opt/continuation/blob_worker.py']);
  assert.equal(runtime.jobTemplate.containers[0].args, undefined);
  assert.equal(runtime.qualified, false);
  assert.equal(runtime.qualification.stage, 'artifact_reviewed');
  assert.equal(runtime.qualification.receiptSha256, undefined);
  assert.equal(runtime.enginePin, continuationHash(CONTINUATION_ENGINE));
});

test('pure factory rejects missing artifact review, changed inherited bytes, new registry and native timeout overrun', async () => {
  for (const mutate of [input => { input.artifactReviewed = false; }, input => { input.packageReceipt.runnerSha256 = '0'.repeat(64); },
    input => { input.packageReceipt.buildContext.files['continuation-prefix-budget.patch.json'] = '0'.repeat(64); },
    input => { input.image = input.image.replace('example.azurecr.io', 'unapproved.azurecr.io'); },
    input => { input.job.properties.template.containers[0].env.find(entry => entry.name === 'WAVEFORM_RUN_TIMEOUT').value = '600'; }]) {
    const input = await fixture(); mutate(input); await assert.rejects(renderContinuationRuntime(input));
  }
});

test('ARM qualification checks retained base while execution override cannot enlarge allocation', async () => {
  const input = await fixture(), runtime = await renderContinuationRuntime(input), requests = [];
  const transport = createContinuationJobTransport(runtime, { credential: { getToken: async () => ({ token: 'synthetic' }) },
    fetchImpl: async (url, options) => { requests.push({ url, method: options.method }); return Response.json(input.job); } });
  assert.equal((await transport.qualify()).executionMode, 'private_studio_acceptance');
  assert.equal(requests.length, 1); assert.equal(requests[0].method, 'GET');
  const enlarged = structuredClone(runtime); enlarged.jobTemplate.containers[0].resources.cpu = 16;
  assert.throws(() => createContinuationJobTransport(enlarged, {}), /allocation/);
  const changed = structuredClone(input.job); changed.properties.template.containers[0].args = ['unreviewed'];
  const drift = createContinuationJobTransport(runtime, { credential: { getToken: async () => ({ token: 'synthetic' }) }, fetchImpl: async () => Response.json(changed) });
  await assert.rejects(drift.qualify(), /differs/);
});
