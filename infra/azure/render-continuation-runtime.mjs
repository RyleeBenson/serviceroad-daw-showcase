#!/usr/bin/env node
/** Pure release factory. Reads actual job/package evidence; never builds,
 * deploys, authenticates, dispatches inference or invents artifact identities. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CONTINUATION_ENGINE, continuationHash } from '../../services/control-plane/src/continuation-contract.mjs';
import { sha256Hex, stableJson } from '../../services/control-plane/src/domain.mjs';
import { loadContinuationWorkerConfig } from '../../services/control-plane/src/continuation-worker-config.mjs';
import { createContinuationJobTransport } from '../../services/control-plane/src/continuation-job-transport.mjs';

const root = fileURLToPath(new URL('../continuation/', import.meta.url));
const require = (condition, message) => { if (!condition) throw new Error(message); };
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const retainedDigest = 'sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3';

export async function renderContinuationRuntime({ job, packageReceipt, packageReceiptSha256, image, artifactReviewed = false }) {
  require(artifactReviewed === true, 'Explicit review of the built artifact and registry linkage is required.');
  require(hash(packageReceiptSha256), 'Retain the actual package receipt hash.');
  const base = structuredClone(job?.properties?.template), cfg = job?.properties?.configuration;
  require(job?.properties?.provisioningState === 'Succeeded' && Array.isArray(base?.containers) && base.containers.length === 1,
    'A successful exact existing GPU job readback is required.');
  const original = base.containers[0];
  require(typeof image === 'string' && /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(image), 'Use the actual published immutable continuation image.');
  require(original.image?.endsWith(`@${retainedDigest}`) && image.split('/')[0] === original.image.split('/')[0],
    'Reuse the reviewed inherited image and existing registry pull scope.');
  require(cfg?.triggerType === 'Manual' && cfg.replicaRetryLimit === 0 && cfg.manualTriggerConfig?.parallelism === 1
    && cfg.manualTriggerConfig.replicaCompletionCount === 1 && Number.isInteger(cfg.replicaTimeout)
    && cfg.replicaTimeout >= 60 && cfg.replicaTimeout <= 2700, 'Existing job must retain its bounded single-attempt configuration.');
  const values = {};
  for (const entry of original.env ?? []) {
    require(typeof entry.name === 'string' && !Object.hasOwn(values, entry.name) && typeof entry.value === 'string' && !entry.secretRef,
      'Existing job environment must be duplicate-free, explicit and noncredential.');
    require(!/^(WAVEFORM|CONTINUATION)_(REQUEST_|OUTPUT_PREFIX)/.test(entry.name), 'Persistent job cannot contain attempt-specific dispatch values.');
    values[entry.name] = entry.value;
  }
  const account = values.WAVEFORM_STORAGE_ACCOUNT, container = values.WAVEFORM_CONTAINER, client = values.WAVEFORM_CLIENT_ID;
  require(/^[a-z0-9]{3,24}$/.test(account ?? '') && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(container ?? ''), 'Existing private Blob scope is required.');
  require(/^[a-f0-9-]{36}$/i.test(client ?? '') && Object.values(job.identity?.userAssignedIdentities ?? {}).some(identity => identity.clientId?.toLowerCase() === client.toLowerCase()),
    'Reuse the exact already-attached GPU managed identity.');
  const runTimeout = Number(values.WAVEFORM_RUN_TIMEOUT), threads = Number(values.WAVEFORM_THREADS);
  require(Number.isInteger(runTimeout) && runTimeout > 0 && runTimeout < cfg.replicaTimeout,
    'Retain a native deadline below the existing replica deadline for result publication.');
  require(Number.isInteger(threads) && threads >= 1 && threads <= 64 && ['eager', 'flash'].includes(values.WAVEFORM_ATTENTION), 'Retain explicit existing thread/attention controls.');
  const receipt = packageReceipt;
  require(receipt?.schemaVersion === 'serviceroad.continuation.package-receipt.v1' && hash(receipt.executableSha256)
    && Number.isSafeInteger(receipt.executableByteCount) && receipt.executableByteCount > 0
    && receipt.nativeExecuted === false && receipt.runtimeQualified === false, 'An actual build package receipt is required; CPU-link or inference receipts are different evidence.');
  require(receipt.buildContext?.waveformRuntimeImage === original.image && hash(receipt.buildContextSha256), 'Build package must inherit this exact existing waveform image.');
  require(receipt.buildContext.cudaDevelImage === 'docker.io/nvidia/cuda@sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7'
    && receipt.buildContext.cmakeWheelSha256 === '3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57', 'Native build tool/image pins changed.');
  for (const name of ['CMakeLists.txt', 'continuation.cpp', 'package_check.py', 'source-pins.json', 'retained-source-archive.json', 'continuation-prefix-budget.patch.json']) {
    require(receipt.buildContext.files?.[name] === sha256Hex(await readFile(path.join(root, name))), `Built native input ${name} differs from this reviewed source.`);
  }
  const dockerfile = (await readFile(path.join(root, 'Dockerfile.in'), 'utf8')).replaceAll('@WAVEFORM_RUNTIME_IMAGE@', original.image);
  require(receipt.buildContext.files?.Dockerfile === sha256Hex(dockerfile), 'Built native CUDA recipe differs from this reviewed source.');
  for (const [name, key] of [['runner.py', 'runnerSha256'], ['blob_worker.py', 'blobWorkerSha256'],
    ['models-manifest.json', 'modelManifestSha256'], ['runtime-provenance.json', 'runtimeProvenanceSha256']]) {
    const expected = sha256Hex(await readFile(path.join(root, name)));
    require(receipt[key] === expected && receipt.buildContext.files?.[name] === expected, `Built continuation ${name} differs from this reviewed source.`);
  }
  const modelHashes = Object.fromEntries(Object.entries(receipt.models ?? {}).map(([name, model]) => [name, model.sha256]));
  require(stableJson(modelHashes) === stableJson(CONTINUATION_ENGINE.models), 'Built package model identities differ from the current continuation engine.');
  require(receipt.preservedReconstruction?.['bin/yue2-waveform'] === 'cc645b1cac885851382c98bc662f469710768a594c7c5398c099696ff3791d43'
    && receipt.preservedReconstruction?.['runner.py'] === '2f66a1c401cdbd477e683c6a879afe2e9b62b31c92fb8d831b35d1768599b64b'
    && receipt.preservedReconstruction?.['transport.py'] === '3ea8c46f347006567c47e0388585fb1e0fd0c23099f5be7d12546c1d554ba471', 'Inherited reconstruction bytes must remain exact.');
  const template = structuredClone(base), worker = template.containers[0];
  worker.image = image;
  worker.command = ['/opt/waveform/venv/bin/python', '/opt/continuation/blob_worker.py'];
  delete worker.args;
  worker.env = (worker.env ?? []).filter(entry => !entry.name.startsWith('CONTINUATION_'));
  worker.env.push({ name: 'CONTINUATION_STORAGE_ACCOUNT', value: account }, { name: 'CONTINUATION_CONTAINER', value: container },
    { name: 'CONTINUATION_CLIENT_ID', value: client }, { name: 'CONTINUATION_RUN_TIMEOUT', value: String(runTimeout) });
  const result = { schemaVersion: 'serviceroad.continuation.control-runtime.v1', qualified: false,
    artifactReviewed: true, executionMode: 'private_studio_acceptance', device: 'cuda',
    protocol: CONTINUATION_ENGINE.protocol, enginePin: continuationHash(CONTINUATION_ENGINE),
    imageDigest: image.split('@')[1], engineSha256: receipt.executableSha256, runnerSha256: receipt.runnerSha256,
    jobResourceId: job.id, baseJobTemplate: base, jobTemplate: template,
    workRoot: '/app/work/continuation-jobs', ffmpegPath: '/usr/bin/ffmpeg', pollMs: 5000,
    attention: values.WAVEFORM_ATTENTION, threads, keepModels: false, narSteps: 32,
    artifactReview: { packageReceiptSha256, buildContextSha256: receipt.buildContextSha256, blobWorkerSha256: receipt.blobWorkerSha256,
      source: 'Exact built package receipt plus separately verified registry digest; no inference qualification.' } };
  result.qualification = { stage: 'artifact_reviewed', operation: 'continue_recording', protocol: result.protocol,
    enginePin: result.enginePin, backend: 'cuda', imageDigest: result.imageDigest,
    engineSha256: result.engineSha256, runnerSha256: result.runnerSha256 };
  await loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify(result) });
  createContinuationJobTransport(result, {});
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [jobPath, receiptPath, image, reviewed, ...extra] = process.argv.slice(2);
    require(jobPath && receiptPath && image && reviewed === '--artifact-reviewed' && !extra.length,
      'Usage: node render-continuation-runtime.mjs JOB_ARM_READBACK PACKAGE_RECEIPT REGISTRY_IMAGE@sha256:DIGEST --artifact-reviewed');
    const jobBytes = await readFile(jobPath), receiptBytes = await readFile(receiptPath);
    require(jobBytes.length <= 1024 * 1024 && receiptBytes.length <= 1024 * 1024, 'Input evidence exceeds the bounded release size.');
    const result = await renderContinuationRuntime({ job: JSON.parse(jobBytes), packageReceipt: JSON.parse(receiptBytes),
      packageReceiptSha256: sha256Hex(receiptBytes), image, artifactReviewed: true });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
