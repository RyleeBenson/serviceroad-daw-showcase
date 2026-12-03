import { BlobServiceClient } from '@azure/storage-blob';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { azureCredential } from './azure-credential.mjs';
import { config } from './config.mjs';
import { HttpError } from './domain.mjs';

/** Remote six-stem separation on the sr-stems-t4 GPU job (BS-RoFormer SW).
 * Config comes from CONTROL_STEM_REMOTE_JSON:
 *   { jobResourceId, imageDigest, container: {name, image, resources, env[]}, pollMs?, timeoutMs? }
 * One request = one job id derived from the exact input bytes AND the pinned
 * image, so a retried pass reuses the saved dispatch and receipt instead of
 * starting again, and an updated image/model never reuses older results.
 * A start intent is saved before calling Azure: if the reply is lost, the next
 * pass finds that run by its request hash rather than starting a second one. */
const apiVersion = '2025-07-01', arm = 'https://management.azure.com';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function stemRemoteConfig(raw = process.env.CONTROL_STEM_REMOTE_JSON) {
  if (!raw) return null;
  const value = JSON.parse(raw);
  if (!/^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[\w.()-]+\/providers\/Microsoft\.App\/jobs\/[\w-]+$/i.test(value.jobResourceId ?? '')
      || !/^sha256:[a-f0-9]{64}$/.test(value.imageDigest ?? '') || !value.container?.image?.endsWith(`@${value.imageDigest}`)
      || !Array.isArray(value.container.env) || value.container.env.some(item => item.name.startsWith('STEMS_REQUEST_') || item.name === 'STEMS_OUTPUT_PREFIX')) {
    throw new Error('CONTROL_STEM_REMOTE_JSON must pin the exact stems job, image digest and static container settings.');
  }
  return value;
}

export function createStemRemoteJob(settings, { container, credential = azureCredential(), fetchImpl = fetch, sleep = wait } = {}) {
  container ??= new BlobServiceClient(`https://${config.storageAccount}.blob.core.windows.net`, credential).getContainerClient(config.storageContainer);
  const pollMs = settings.pollMs ?? 5000, timeoutMs = settings.timeoutMs ?? 30 * 60 * 1000;

  async function call(method, suffix, body) {
    const token = await credential.getToken(`${arm}/.default`);
    const response = await fetchImpl(`${arm}${settings.jobResourceId}${suffix}?api-version=${apiVersion}`, {
      method, headers: { authorization: `Bearer ${token.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    // Only a definite client-side refusal proves nothing started; 5xx/408 may hide an accepted start.
    if (!response.ok) throw Object.assign(new HttpError(502, 'stem_remote_arm_failed', `The stems GPU job ${method} returned ${response.status}.`),
      { armRejected: response.status >= 400 && response.status < 500 && response.status !== 408 });
    return response.json();
  }
  /** The execution started for this exact request, found by its request hash. */
  async function findExecution(requestSha256) {
    const page = await call('GET', '/executions');
    const match = (page.value ?? []).filter(item => item.properties?.template?.containers?.some(container =>
      container.env?.some(entry => entry.name === 'STEMS_REQUEST_SHA256' && entry.value === requestSha256)));
    if (match.length > 1) throw new HttpError(502, 'stem_remote_outcome_unknown', 'More than one GPU run claims this request; none was started again.');
    return match[0]?.name ?? null;
  }
  async function read(name) {
    try { return await container.getBlockBlobClient(name).downloadToBuffer(); }
    catch (error) { if (error.statusCode === 404) return null; throw error; }
  }
  async function create(name, bytes, type) {
    try { await container.getBlockBlobClient(name).uploadData(bytes, { conditions: { ifNoneMatch: '*' }, blobHTTPHeaders: { blobContentType: type } }); }
    catch (error) {
      if (![409, 412].includes(error.statusCode)) throw error;
      if (!(await read(name))?.equals(bytes)) throw new HttpError(409, 'stem_remote_conflict', `${name} already exists with different content.`);
    }
  }

  /** Upload the float32 44.1 kHz input, start (or resume) one execution, and
   * download the six verified stems into outputDir as <name>.wav. */
  async function separate({ inputPath, outputDir, names, signal }) {
    const input = await readFile(inputPath), inputSha256 = sha(input), jobId = `sw-${sha(`${inputSha256}:${settings.imageDigest}`).slice(0, 32)}`;
    const requests = `stems-jobs/v1/requests/${jobId}`, outputs = `stems-jobs/v1/outputs/${jobId}`;
    let receiptBytes = await read(`${outputs}/receipt.json`);
    if (!receiptBytes) {
      await create(`${requests}/input.wav`, input, 'audio/wav');
      const request = Buffer.from(JSON.stringify({ version: 1, jobId, input: { path: `${requests}/input.wav`, sha256: inputSha256 }, overlap: 2, runtime: { imageDigest: settings.imageDigest } }));
      await create(`${requests}/request.json`, request, 'application/json');
      let dispatch = await read(`${requests}/dispatch.json`);
      if (!dispatch) {
        const record = execution => Buffer.from(JSON.stringify({ version: 1, jobId, execution, startedAt: new Date().toISOString() }));
        const intent = `${requests}/dispatch-intent.json`;
        if (await read(intent)) {
          // A start may have been accepted without its reply being saved. Find it; never start again.
          const found = await findExecution(sha(request));
          if (!found) throw new HttpError(502, 'stem_remote_outcome_unknown', `A GPU start for ${jobId} was attempted, but no matching run was found. It was not started again.`);
          dispatch = record(found);
        } else {
          await create(intent, Buffer.from(JSON.stringify({ version: 1, jobId, requestSha256: sha(request) })), 'application/json');
          const env = [...settings.container.env, { name: 'STEMS_REQUEST_BLOB', value: `${requests}/request.json` },
            { name: 'STEMS_REQUEST_SHA256', value: sha(request) }, { name: 'STEMS_OUTPUT_PREFIX', value: outputs }];
          let started;
          try { started = await call('POST', '/start', { containers: [{ ...settings.container, env }] }); }
          catch (error) {
            // Azure answered "no": nothing started, so the intent is withdrawn and a later pass may start.
            if (error.armRejected) await container.getBlockBlobClient(intent).deleteIfExists?.();
            throw error;
          }
          dispatch = record(started.name);
        }
        await create(`${requests}/dispatch.json`, dispatch, 'application/json');
      }
      const { execution } = JSON.parse(dispatch);
      const deadline = Date.now() + timeoutMs;
      while (!(receiptBytes = await read(`${outputs}/receipt.json`))) {
        signal?.throwIfAborted();
        const status = (await call('GET', `/executions/${execution}`)).properties?.status;
        if (['Failed', 'Stopped', 'Degraded'].includes(status) && !(receiptBytes = await read(`${outputs}/receipt.json`))) {
          throw new HttpError(502, 'stem_remote_failed', `The stems GPU execution ${execution} ended ${status} without a result.`);
        }
        if (receiptBytes) break;
        if (Date.now() > deadline) throw new HttpError(504, 'stem_remote_timeout', `The stems GPU execution ${execution} did not finish in time. It was not restarted.`);
        await sleep(pollMs);
      }
    }
    const receipt = JSON.parse(receiptBytes);
    const requestBytes = await read(`${requests}/request.json`);
    if (receipt.status !== 'succeeded' || receipt.jobId !== jobId || !requestBytes || receipt.requestSha256 !== sha(requestBytes)
        || JSON.parse(requestBytes).runtime?.imageDigest !== settings.imageDigest) throw new HttpError(502, 'stem_remote_receipt_invalid', 'The stems GPU receipt does not match this request and pinned image.');
    for (const name of names) {
      const artifact = receipt.artifacts?.[name], bytes = artifact && await read(artifact.path);
      if (!bytes || sha(bytes) !== artifact.sha256 || bytes.length !== artifact.byteCount) throw new HttpError(502, 'stem_remote_output_invalid', `The ${name} stem from the GPU job is missing or changed.`);
      await writeFile(path.join(outputDir, `${name}.wav`), bytes, { mode: 0o600 });
    }
    return { jobId, execution: receipt.execution, separation: receipt.separation, inputSha256 };
  }
  return { separate };
}
