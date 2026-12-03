import { AUTHOR_MULTIWINDOW_PROTOCOL, AUTHOR_MULTIWINDOW_MAX_SECONDS, WHOLE_SOURCE_TRANSCRIPTION_POLICY, isAuthorTranscriptionProtocol } from './audio-transcription-policy.mjs';
import { requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL } from './audio-transcription-author-response.mjs';
import { configuredRendererJob } from './renderer-job-config.mjs';
import { JOB_ID as MODEL_JOB_ID, JOB_ENVIRONMENT_ID as MODEL_ENVIRONMENT_ID, MODEL_VOLUME, MODEL_MOUNT, stripExactInheritedModelMount } from './renderer-job-protocol.mjs';

export const TRANSCRIPTION_JOB_TRANSPORT = 'azure-containerapps-job-blob-v1';
export const TRANSCRIPTION_JOB_ADMISSION_NAME = 'transcription-dispatch/admission.json';
export const TRANSCRIPTION_MANIFEST_ENV = 'TRANSCRIPTION_MANIFEST_NAME';
export const TRANSCRIPTION_MANIFEST_HASH_ENV = 'TRANSCRIPTION_MANIFEST_SHA256';
// A successful Start ACK proves one accepted execution, not model progress.
// Brief ARM propagation gaps may preserve queued status, never indefinitely.
export const TRANSCRIPTION_STARTUP_OBSERVATION_MAX_MS = 120000;
const apiVersion = '2025-07-01';
const jsonLimit = 1024 ** 2;
const armOrigin = 'https://management.azure.com';
const hash = value => sha256Hex(stableJson(value));
const bytes = value => Buffer.from(stableJson(value), 'utf8');
const fail = (message, code = 'TRANSCRIPTION_JOB_INVALID') => { throw Object.assign(new Error(message), { code }); };
const same = (a, b) => stableJson(a) === stableJson(b);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const executionNameValid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.()-]{0,199}$/.test(value);
const terminalStates = new Set(['Succeeded', 'Failed', 'Stopped']);

function acknowledgementTiming(record) {
  if (!record || !['acknowledgedAt', 'startupObservationDeadline', 'observationDeadline', 'executionTimeoutSeconds'].some(key => Object.hasOwn(record, key))) return {};
  const start = Date.parse(record.acknowledgedAt), end = Date.parse(record.startupObservationDeadline);
  if (typeof record.acknowledgedAt !== 'string' || typeof record.startupObservationDeadline !== 'string'
    || !Number.isFinite(start) || !Number.isFinite(end) || new Date(start).toISOString() !== record.acknowledgedAt
    || new Date(end).toISOString() !== record.startupObservationDeadline || end <= start || end - start > TRANSCRIPTION_STARTUP_OBSERVATION_MAX_MS)
    fail('Start acknowledgement has invalid bounded observation timestamps.', 'TRANSCRIPTION_JOB_INTEGRITY');
  const timing = { acknowledgedAt: record.acknowledgedAt, startupObservationDeadline: record.startupObservationDeadline };
  if (Object.hasOwn(record, 'observationDeadline') || Object.hasOwn(record, 'executionTimeoutSeconds')) {
    const deadline = Date.parse(record.observationDeadline), bound = record.executionTimeoutSeconds;
    if (typeof record.observationDeadline !== 'string' || !Number.isFinite(deadline) || new Date(deadline).toISOString() !== record.observationDeadline
      || !Number.isSafeInteger(bound) || bound < 1 || bound > 3600 || deadline !== start + bound * 1000 || end > deadline)
      fail('Start acknowledgement has invalid execution observation bounds.', 'TRANSCRIPTION_JOB_INTEGRITY');
    Object.assign(timing, { observationDeadline: record.observationDeadline, executionTimeoutSeconds: bound });
  }
  return timing;
}
function acknowledgementObservation(execution) {
  const timing = acknowledgementTiming(execution), now = Date.now();
  const start = Date.parse(timing.acknowledgedAt), end = Date.parse(timing.startupObservationDeadline), deadline = Date.parse(timing.observationDeadline);
  return { dispatchAcknowledged: execution?.acknowledged === true, ...timing,
    ...(execution?.jobAdmission ? { workerHardTimeoutSeconds: execution.jobAdmission.workerHardTimeoutSeconds, jobAdmissionSha256: hash(execution.jobAdmission) }
      : execution?.jobAdmissionSha256 ? { workerHardTimeoutSeconds: execution.workerHardTimeoutSeconds, jobAdmissionSha256: execution.jobAdmissionSha256 } : {}),
    startupObservationWindowActive: execution?.acknowledged === true && now >= start && now <= end,
    startupObservationWindowExpired: execution?.acknowledged === true && Number.isFinite(end) && now > end,
    observationWindowActive: execution?.acknowledged === true && now >= start && now <= deadline,
    observationWindowExpired: execution?.acknowledged === true && Number.isFinite(deadline) && now > deadline };
}

function jsonCopy(value, limit = jsonLimit) {
  const seen = new Set();
  function check(item, depth) {
    if (depth > 64) fail('Transport data exceeds its nesting bound.');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return;
    if (!item || typeof item !== 'object' || seen.has(item) || (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype)) fail('Transport data must contain only finite JSON values.');
    seen.add(item); for (const child of Object.values(item)) check(child, depth + 1); seen.delete(item);
  }
  check(value, 0);
  const text = stableJson(value);
  if (Buffer.byteLength(text) > limit) fail('Transport data exceeds its byte bound.');
  return JSON.parse(text);
}
function decodeJson(buffer, limit = jsonLimit) {
  if (!Buffer.isBuffer(buffer) || buffer.length > limit) fail('Retained transport evidence exceeds its byte bound.', 'TRANSCRIPTION_JOB_INTEGRITY');
  try { return jsonCopy(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)), limit); }
  catch { fail('Retained transport evidence is invalid JSON.', 'TRANSCRIPTION_JOB_INTEGRITY'); }
}
/** Reviewed Azure ARM empty/default representations only. Original readback must
 * remain available as evidence; normalization is not raw-template equality. */
export function normalizeTranscriptionJobTemplate(value) {
  return normalizeTemplate(value, false);
}
/** Execution readback only: Azure has returned this exact imageType extension
 * even though the ARM 2025-07-01 JobExecutionContainer schema omits it. Never
 * admit it in a submitted template or saved-job configuration readback. */
export function normalizeTranscriptionExecutionTemplate(value) {
  return normalizeTemplate(value, true);
}
function normalizeTemplate(value, executionReadback) {
  const template = jsonCopy(value, 65536);
  if (!template || typeof template !== 'object' || Array.isArray(template) || Object.keys(template).some(key => !['containers', 'initContainers', 'volumes'].includes(key))) fail('Unreviewed transcription template fields.');
  if (Object.hasOwn(template, 'volumes')) {
    if (template.volumes !== null && !(Array.isArray(template.volumes) && template.volumes.length === 0)) fail('Transcription volumes are not approved.');
    delete template.volumes;
  }
  if (template.initContainers === null || (Array.isArray(template.initContainers) && template.initContainers.length === 0)) delete template.initContainers;
  if (!Array.isArray(template.containers) || !template.containers.length || (template.initContainers !== undefined && !Array.isArray(template.initContainers))) fail('A complete fixed transcription template is required.');
  for (const container of [...template.containers, ...(template.initContainers ?? [])]) {
    if (!container || typeof container !== 'object' || Array.isArray(container) || Object.keys(container).some(key => !['name', 'image', 'command', 'args', 'env', 'resources'].includes(key) && !(executionReadback && key === 'imageType'))) fail('Unreviewed transcription container fields.');
    if (executionReadback && Object.hasOwn(container, 'imageType')) {
      if (container.imageType !== 'ContainerImage') fail('Unreviewed execution image type.');
      delete container.imageType;
    }
    if (Object.hasOwn(container, 'args')) {
      if (!Array.isArray(container.args)) fail('Transcription args must be an explicit list.');
      if (!container.args.length) delete container.args;
    }
    const resources = container.resources;
    if (!resources || typeof resources !== 'object' || Array.isArray(resources) || Object.keys(resources).some(key => !['cpu', 'memory', 'ephemeralStorage'].includes(key))) fail('Unreviewed transcription resources.');
    if (typeof resources.cpu !== 'number' || !Number.isFinite(resources.cpu)) fail('Transcription CPU must be a finite JSON number.');
    if (Object.hasOwn(resources, 'ephemeralStorage')) {
      if (resources.ephemeralStorage !== '') fail('Explicit transcription ephemeral storage is not approved.');
      delete resources.ephemeralStorage;
    }
  }
  return template;
}
function inheritedMountPresent(value) {
  return value?.volumes != null && (!Array.isArray(value.volumes) || value.volumes.length > 0)
    || [...(value?.containers ?? []), ...(value?.initContainers ?? [])].some(c => c && Object.hasOwn(c, 'volumeMounts'));
}
/** Saved shared infrastructure only. Submitted execution normalizers never call
 * this path. Keep the exact approved mount in the normalized admission proof. */
export function normalizeSharedTranscriptionJobTemplate(value) {
  if (!inheritedMountPresent(value)) return normalizeTranscriptionJobTemplate(value);
  const stripped = stripExactInheritedModelMount(value, {required:true});
  const result = normalizeTranscriptionJobTemplate(stripped);
  if (result.containers.length !== 1 || result.containers[0].name !== 'worker' || result.initContainers?.length)
    fail('The inherited model mount belongs only to the existing single worker.');
  result.volumes = [jsonCopy(MODEL_VOLUME)];
  result.containers[0].volumeMounts = [jsonCopy(MODEL_MOUNT)];
  return result;
}
/** Pure, server-owned infrastructure derivation. The execution template and
 * provider identity remain exactly the separately reviewed transcription ones. */
export function createSharedTranscriptionJobAdmission(base, env = {}) {
  const result = {jobTemplate:normalizeTranscriptionJobTemplate(base.jobTemplate),maxExecutionSeconds:base.maxExecutionSeconds};
  if (!env.CONTROL_RENDERER_JOB_CONFIG_JSON) return result;
  const renderer = configuredRendererJob(env), saved = renderer?.reviewedJob;
  if (renderer && renderer.jobResourceId !== MODEL_JOB_ID) {
    // The renderer runs on its own Job with its own admission slot. Transcription keeps
    // only the exact approved inherited model mount that its existing Job still carries;
    // the live Job readback is still compared before every transcription Start.
    const mounted = jsonCopy(result.jobTemplate);
    if (mounted.containers.length !== 1 || mounted.containers[0].name !== 'worker' || mounted.initContainers?.length)
      fail('The inherited model mount belongs only to the existing single worker.');
    mounted.volumes = [jsonCopy(MODEL_VOLUME)];
    mounted.containers[0].volumeMounts = [jsonCopy(MODEL_MOUNT)];
    return {...result, jobTemplate: normalizeSharedTranscriptionJobTemplate(mounted)};
  }
  if (!renderer?.modelAccess || saved?.id !== MODEL_JOB_ID
    || typeof saved.environmentId !== 'string' || saved.environmentId.toLowerCase() !== MODEL_ENVIRONMENT_ID.toLowerCase()
    || saved.configuration?.replicaTimeout !== base.maxExecutionSeconds)
    fail('The renderer shared infrastructure does not match the reviewed existing Job and environment.');
  const mounted = normalizeSharedTranscriptionJobTemplate(saved.template);
  if (!inheritedMountPresent(mounted) || !same(normalizeTranscriptionJobTemplate(stripExactInheritedModelMount(mounted, {required:true})), result.jobTemplate))
    fail('Shared infrastructure changed the frozen whole-source application template.');
  return {...result,jobTemplate:mounted};
}
function sameSharedJobTemplate(actual, expected) {
  try { return same(normalizeSharedTranscriptionJobTemplate(actual), normalizeSharedTranscriptionJobTemplate(expected)); }
  catch { return false; }
}
function sameJobTemplate(actual, expected, executionReadback = false, inheritedModelMount = false) {
  try {
    const reviewed = executionReadback && inheritedModelMount ? stripExactInheritedModelMount(actual, {required:false}) : actual;
    return same(executionReadback ? normalizeTranscriptionExecutionTemplate(reviewed) : normalizeTranscriptionJobTemplate(reviewed), normalizeTranscriptionJobTemplate(expected));
  } catch { return false; }
}
function boundedInteger(value, fallback, maximum, label) {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) fail(`Invalid ${label}.`);
  return result;
}
function requestBinding(input) {
  const identity = jsonCopy(input?.identity);
  if (!identity || Array.isArray(identity)) fail('A server-owned transcription identity is required.');
  for (const key of ['songId', 'requestId', 'refId', 'baseRevisionId']) if (identity[key] !== requireUuid(identity[key], key)) fail('Identity UUIDs must be canonical.');
  const claimNonce = requireUuid(input.claimNonce, 'claimNonce');
  if (claimNonce !== input.claimNonce || !digest(input.inputSha256) || hash(identity) !== input.inputSha256) fail('Transcription identity hash or claim nonce mismatch.');
  return { identity, inputSha256: input.inputSha256, claimNonce };
}
function paths(binding) {
  const suffix = `${binding.identity.songId}/${binding.identity.requestId}`;
  return { dispatch: `transcription-dispatch/${suffix}`, evidence: `transcription-job-evidence/${suffix}`, inputs: `transcription-inputs/${suffix}` };
}

/** Pure dependency-injected transport. Construction never contacts Azure.
 * Config is server-owned, never composed from request fields. The exact resource
 * ID is the allowlist; all ARM paths are built here, never taken from URLs in
 * responses. LRO/Location headers are intentionally not followed.
 *
 * Store contract: bounded read -> Buffer|null; immutable create -> {created};
 * readVersioned -> {bytes,etag}|null; compareAndSwap(name,etag|null,bytes) ->
 * {swapped}. An ambiguous store or ARM acknowledgement never permits replay.
 */
export function createTranscriptionJobTransport(config = {}, { store, fetchImpl = globalThis.fetch, credential } = {}) {
  const enabled = config.enabled === true;
  if (!enabled && !config.jobResourceId) {
    const unavailable = async () => fail('Transcription job transport is unconfigured.', 'TRANSCRIPTION_JOB_UNCONFIGURED');
    return Object.freeze({ configured: false, enabled: false, validate: unavailable, dispatch: unavailable, observe: unavailable, retainedResponse: unavailable, cancel: unavailable, reconcile: unavailable });
  }
  const jobResourceId = config.jobResourceId;
  if (typeof jobResourceId !== 'string' || !/^\/subscriptions\/[a-fA-F0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(jobResourceId)) fail('An exact allowlisted Azure Container Apps job resource ID is required.');
  if (jobResourceId.split('/').some(part => part === '.' || part === '..')) fail('Resource path traversal is forbidden.');
  if (requireUuid(jobResourceId.split('/')[2], 'subscriptionId') !== jobResourceId.split('/')[2]) fail('The subscription ID must be canonical.');
  const imageDigest = config.imageDigest;
  if (typeof imageDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(imageDigest)) fail('The job image must be pinned by SHA-256 digest.');
  const containerName = config.containerName;
  if (typeof containerName !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(containerName)) fail('An exact worker container name is required.');
  const providerIdentity = jsonCopy(config.providerIdentity);
  const provider = providerIdentity?.configured;
  if (providerIdentity?.kind !== 'sheetsage2_original_author' || !isAuthorTranscriptionProtocol(providerIdentity.protocol) ||
      provider?.modelId !== AUTHOR_TRANSCRIPTION_MODEL.repository || provider.modelRepository !== AUTHOR_TRANSCRIPTION_MODEL.repository ||
      provider.modelRevision !== AUTHOR_TRANSCRIPTION_MODEL.revision || provider.modelSha256 !== AUTHOR_TRANSCRIPTION_MODEL.sha256 ||
      provider.deploymentDigest !== imageDigest || !/^[a-f0-9]{40}$/.test(provider.runtimeCommit ?? '') ||
      provider.inlineWavQualified !== true || provider.licenseStatus !== 'cleared-for-intended-use') fail('The original-author pinned provider identity must match the job image.');
  let endpoint;
  try { endpoint = new URL(provider.endpointBaseUrl); } catch { fail('A loopback adapter origin is required.'); }
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' || endpoint.origin !== provider.endpointBaseUrl) fail('The job adapter must be an explicit loopback HTTP origin.');
  const template = normalizeTranscriptionJobTemplate(config.jobTemplate);
  if (!template || !Array.isArray(template.containers) || !template.containers.length || Object.keys(template).some(key => !['containers', 'initContainers'].includes(key)) || (template.initContainers !== undefined && !Array.isArray(template.initContainers))) fail('A complete fixed job execution template is required.');
  const containers = [...template.containers, ...(template.initContainers ?? [])];
  if (new Set(containers.map(item => item.name)).size !== containers.length || template.containers.filter(item => item.name === containerName).length !== 1) fail('Job template container names must be unique and identify the worker.');
  for (const item of containers) {
    if (!item || typeof item.image !== 'string' || !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(item.image) || !Array.isArray(item.command) || !item.command.length || item.command.some(part => typeof part !== 'string' || !part) || !item.resources || !(item.resources.cpu > 0) || typeof item.resources.memory !== 'string') fail('Every template container requires a pinned image, fixed command, and resources.');
    if (item.env !== undefined && (!Array.isArray(item.env) || new Set(item.env.map(env => env?.name)).size !== item.env.length)) fail('Template environment names must be unique.');
    if (item.env?.some(env => [TRANSCRIPTION_MANIFEST_ENV, TRANSCRIPTION_MANIFEST_HASH_ENV].includes(env?.name))) fail('Manifest locator variables are reserved for dispatch.');
  }
  if (!template.containers.find(item => item.name === containerName).image.endsWith(`@${imageDigest}`)) fail('The worker template image does not match its pinned digest.');
  const timeoutMs = boundedInteger(config.timeoutMs, 30000, 60000, 'ARM timeout');
  const maxSelectedSeconds = boundedInteger(config.maxSelectedSeconds, 30, providerIdentity.protocol === AUTHOR_MULTIWINDOW_PROTOCOL ? AUTHOR_MULTIWINDOW_MAX_SECONDS : 300, 'selected duration');
  const maxExecutionSeconds = boundedInteger(config.maxExecutionSeconds, 600, 3600, 'execution timeout');
  const shared = config.sharedJobAdmission == null ? null : jsonCopy(config.sharedJobAdmission, 65536);
  let admissionTemplate = template, platformExecutionSeconds = maxExecutionSeconds;
  const workerDeadlineEntries = template.containers.find(item => item.name === containerName).env?.filter(item => item.name === 'TRANSCRIPTION_HARD_TIMEOUT_SECONDS') ?? [];
  const workerHardTimeoutSeconds = workerDeadlineEntries.length === 1 && /^[1-9]\d*$/.test(workerDeadlineEntries[0].value ?? '') ? Number(workerDeadlineEntries[0].value) : null;
  if (shared) {
    if (!same(Object.keys(shared).sort(), ['jobTemplate', 'maxExecutionSeconds'])) fail('Shared job admission requires an exact template and platform deadline.');
    admissionTemplate = normalizeSharedTranscriptionJobTemplate(shared.jobTemplate);
    if (inheritedMountPresent(admissionTemplate) && (jobResourceId !== MODEL_JOB_ID || containerName !== 'worker')) fail('Inherited model access is restricted to the exact existing shared Job worker.');
    platformExecutionSeconds = boundedInteger(shared.maxExecutionSeconds, null, 1800, 'shared platform timeout');
    const sharedWorkers = admissionTemplate.containers.filter(item => item.name === containerName);
    const entries = sharedWorkers[0]?.env ?? [];
    if (sharedWorkers.length !== 1 || admissionTemplate.containers.length !== template.containers.length
      || !/^\S+@sha256:[a-f0-9]{64}$/.test(sharedWorkers[0].image ?? '')
      || entries.filter(item => item.name === 'TRANSCRIPTION_PROTOCOL' && item.value === AUTHOR_MULTIWINDOW_PROTOCOL).length !== 1
      || entries.filter(item => item.name === 'TRANSCRIPTION_HARD_TIMEOUT_SECONDS' && item.value === String(platformExecutionSeconds)).length !== 1
      || entries.some(item => [TRANSCRIPTION_MANIFEST_ENV, TRANSCRIPTION_MANIFEST_HASH_ENV].includes(item.name))
      || new Set(entries.map(item => item.name)).size !== entries.length
      || workerHardTimeoutSeconds !== maxExecutionSeconds || maxExecutionSeconds > platformExecutionSeconds)
      fail('Shared admission and selected worker deadline/template do not match their reviewed profiles.');
  }
  const maxResponseBytes = boundedInteger(config.maxResponseBytes, 16 * 1024 ** 2, 64 * 1024 ** 2, 'response bound');
  const evidenceLimit = Math.ceil(maxResponseBytes / 3) * 4 + 2 * jsonLimit;
  for (const method of ['read', 'create', 'readVersioned', 'compareAndSwap']) if (typeof store?.[method] !== 'function') fail(`Transport store requires ${method}.`);
  if (typeof fetchImpl !== 'function' || typeof credential?.getToken !== 'function') fail('ARM fetch and credential dependencies are required.');

  const readJson = async (name, limit = jsonLimit) => { const saved = await store.read(name, { maxBytes: limit }); return saved === null ? null : decodeJson(saved, limit); };
  const create = (name, value) => store.create(name, bytes(value), 'application/json');
  const baseRecord = binding => ({ schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, ...binding });
  function executionId(name) { if (!executionNameValid(name)) fail('Invalid execution name.', 'TRANSCRIPTION_JOB_INTEGRITY'); return `${jobResourceId}/executions/${name}`; }
  function checkRecord(record, binding, manifestSha256) {
    if (!record || record.schemaVersion !== 1 || record.transport !== TRANSCRIPTION_JOB_TRANSPORT || !same(record.identity, binding.identity) || record.inputSha256 !== binding.inputSha256 || record.claimNonce !== binding.claimNonce || record.manifestSha256 !== manifestSha256 || (record.jobResourceId !== undefined && record.jobResourceId !== jobResourceId) || (record.imageDigest !== undefined && record.imageDigest !== imageDigest)) fail('Transport evidence does not match its request, claim and manifest.', 'TRANSCRIPTION_JOB_INTEGRITY');
    if (Object.hasOwn(record, 'jobAdmission')) validateJobAdmission(record.jobAdmission, binding, manifestSha256);
    return record;
  }
  function validateJobAdmission(proof, binding, manifestSha256) {
    if (!proof || !same(Object.keys(proof).sort(), ['executionTemplateSha256', 'jobReadbackCanonicalSha256', 'platformTimeoutSeconds', 'savedJobTemplate', 'savedJobTemplateSha256', 'version', 'workerHardTimeoutSeconds'])
      || proof.version !== 'shared-transcription-job-admission-v1' || !digest(proof.jobReadbackCanonicalSha256)
      || !Number.isSafeInteger(proof.platformTimeoutSeconds) || proof.platformTimeoutSeconds < 60 || proof.platformTimeoutSeconds > 1800
      || proof.workerHardTimeoutSeconds !== workerHardTimeoutSeconds || !Number.isSafeInteger(proof.workerHardTimeoutSeconds)
      || proof.workerHardTimeoutSeconds < 60 || proof.workerHardTimeoutSeconds > proof.platformTimeoutSeconds)
      fail('Shared job admission evidence has invalid bounds or fields.', 'TRANSCRIPTION_JOB_INTEGRITY');
    let retainedTemplate;
    try { retainedTemplate = normalizeSharedTranscriptionJobTemplate(proof.savedJobTemplate); } catch { fail('Shared job admission template is invalid.', 'TRANSCRIPTION_JOB_INTEGRITY'); }
    const workers = retainedTemplate.containers.filter(item => item.name === containerName), entries = workers[0]?.env ?? [];
    if (inheritedMountPresent(retainedTemplate) && jobResourceId !== MODEL_JOB_ID) fail('Retained model mount belongs to another Job.', 'TRANSCRIPTION_JOB_INTEGRITY');
    if (!same(retainedTemplate, proof.savedJobTemplate) || hash(retainedTemplate) !== proof.savedJobTemplateSha256
      || workers.length !== 1 || !/^\S+@sha256:[a-f0-9]{64}$/.test(workers[0].image ?? '')
      || new Set(entries.map(item => item.name)).size !== entries.length
      || entries.filter(item => item.name === 'TRANSCRIPTION_PROTOCOL' && item.value === AUTHOR_MULTIWINDOW_PROTOCOL).length !== 1
      || entries.filter(item => item.name === 'TRANSCRIPTION_HARD_TIMEOUT_SECONDS' && item.value === String(proof.platformTimeoutSeconds)).length !== 1
      || proof.executionTemplateSha256 !== hash(executionTemplate(`${paths(binding).dispatch}/manifest.json`, manifestSha256)))
      fail('Shared job admission evidence changed its exact templates.', 'TRANSCRIPTION_JOB_INTEGRITY');
    // Retained proof validates its own saved shared profile, never today's
    // shared default; selected execution/provider identity remains exact.
    return proof;
  }
  function verifyPreparation(binding, preparation) {
    if (providerIdentity.protocol === AUTHOR_MULTIWINDOW_PROTOCOL && (binding.identity.options.sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY || preparation.sourcePreparationPolicy !== WHOLE_SOURCE_TRANSCRIPTION_POLICY)) fail('Whole-source request policy is missing or changed.');
    const selected = binding.identity.selection;
    if (!selected || !/^(0|[1-9]\d{0,15})$/.test(String(selected.startSample)) || !/^(0|[1-9]\d{0,15})$/.test(String(selected.endSample)) || !Number.isSafeInteger(selected.sampleRateHz) || selected.sampleRateHz < 1) fail('Exact source selection is required.');
    const decoded = binding.identity.decodedAudio;
    if (!decoded || !/^(0|[1-9]\d{0,15})$/.test(String(decoded.sampleCount)) || decoded.sampleRateHz !== selected.sampleRateHz || BigInt(selected.endSample) > BigInt(decoded.sampleCount) || !Number.isSafeInteger(decoded.channels) || decoded.channels < 1 || decoded.channels > 8) fail('Selection must be within the trusted decoded source.');
    const frames = BigInt(selected.endSample) - BigInt(selected.startSample);
    if (frames <= 0n || frames > BigInt(selected.sampleRateHz) * BigInt(maxSelectedSeconds)) fail('Selected audio exceeds the job duration bound.');
    if (binding.identity.options?.transport !== TRANSCRIPTION_JOB_TRANSPORT || binding.identity.providerConfigSha256 !== hash(providerIdentity) || !same(binding.identity.options?.providerIdentity, providerIdentity) || binding.identity.options?.protocol !== providerIdentity.protocol || binding.identity.options?.inputReceiptSha256 !== hash(preparation) || !same(binding.identity.options.preparation, preparation) || !same(preparation.selection, selected) || preparation.sourceSha256 !== binding.identity.sourceSha256) fail('Preparation or provider identity does not match the admitted request.');
    if (preparation.schemaVersion !== 1 || preparation.sourceAsset?.songId !== binding.identity.songId || preparation.sourceAsset?.sha256 !== binding.identity.sourceSha256 || !same(preparation.decodedSource, decoded) || preparation.originalPreserved !== true || preparation.timeOrigin !== 'relative-to-exact-source-selection' || preparation.selectionHash !== hash({ sourceAsset: preparation.sourceAsset, sourceSha256: preparation.sourceSha256, selection: selected, decodedSource: decoded })) fail('Preparation source evidence is inconsistent.');
    const prepared = preparation.prepared;
    if (!prepared || !digest(prepared.sha256) || prepared.sampleRateHz !== 24000 || prepared.channels !== 1 || prepared.format !== 'wav-pcm-s16le' || !/^[1-9]\d{0,15}$/.test(String(prepared.sampleCount)) || !Number.isSafeInteger(prepared.bytes) || prepared.bytes !== 44 + Number(prepared.sampleCount) * 2 || BigInt(prepared.sampleCount) <= 2048n || BigInt(prepared.sampleCount) > BigInt(maxSelectedSeconds * 24000)) fail('Prepared mono PCM16 WAV receipt is invalid or exceeds the duration bound.');
    if (prepared.contentType !== 'audio/wav' || Math.abs(Number(prepared.sampleCount) - Number(frames) * 24000 / selected.sampleRateHz) > 1 || !same(preparation.retainedArtifacts?.prepared, { name: `${paths(binding).inputs}/prepared-${prepared.sha256}.wav`, sha256: prepared.sha256, byteCount: prepared.bytes, contentType: 'audio/wav' })) fail('The retained prepared WAV or selected duration is inconsistent.');
  }
  function executionTemplate(manifestName, manifestSha256) {
    const result = jsonCopy(template), worker = result.containers.find(item => item.name === containerName);
    worker.env = [...(worker.env ?? []), { name: TRANSCRIPTION_MANIFEST_ENV, value: manifestName }, { name: TRANSCRIPTION_MANIFEST_HASH_ENV, value: manifestSha256 }];
    return result;
  }
  async function arm(method, resourcePath, body) {
    // Only locally constructed resource paths are accepted. Never use redirects
    // or a Location/async-operation URL supplied by the service.
    if (resourcePath !== jobResourceId && resourcePath !== `${jobResourceId}/start` && !resourcePath.startsWith(`${jobResourceId}/executions/`)) fail('ARM target is outside the configured job.');
    const controller = new AbortController(); let timer;
    const operation = async () => {
      const token = await credential.getToken(`${armOrigin}/.default`, { abortSignal: controller.signal });
      controller.signal.throwIfAborted();
      if (!token || typeof token.token !== 'string' || !token.token) throw new Error('No ARM credential.');
      const response = await fetchImpl(`${armOrigin}${resourcePath}?api-version=${apiVersion}`, { method, headers: { authorization: `Bearer ${token.token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: stableJson(body) } : {}), redirect: 'error', signal: controller.signal });
      controller.signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300 || (response.url && new URL(response.url).origin !== armOrigin)) throw new Error('ARM request unsuccessful.');
      const chunks = []; let count = 0;
      if (response.body) {
        const reader = response.body.getReader();
        try { for (;;) { const { done, value } = await reader.read(); controller.signal.throwIfAborted(); if (done) break; count += value.byteLength; if (count > jsonLimit) { await reader.cancel(); throw new Error('ARM response too large.'); } chunks.push(Buffer.from(value)); } }
        finally { reader.releaseLock(); }
      }
      return { status: response.status, body: count ? decodeJson(Buffer.concat(chunks)) : null };
    };
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('ARM timeout.')); }, timeoutMs); });
    try { return await Promise.race([operation(), timeout]); }
    catch { fail('ARM outcome could not be verified; no automatic mutation retry is permitted.', 'TRANSCRIPTION_JOB_ARM_UNAVAILABLE'); }
    finally { clearTimeout(timer); }
  }
  async function manifestFor(binding) {
    const location = `${paths(binding).dispatch}/manifest.json`, saved = await store.read(location, { maxBytes: jsonLimit });
    if (saved === null) return null;
    const manifest = decodeJson(saved);
    if (!same(manifest, { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, ...binding, prepared: manifest.prepared, providerIdentity, preparation: manifest.preparation, jobResourceId, imageDigest })) fail('Saved dispatch manifest has conflicting identity or configuration.', 'TRANSCRIPTION_JOB_INTEGRITY');
    verifyPreparation(binding, manifest.preparation);
    const prepared = manifest.preparation.prepared;
    if (!same(manifest.prepared, { name: `${paths(binding).inputs}/prepared-${prepared.sha256}.wav`, sha256: prepared.sha256, byteCount: prepared.bytes }) || !saved.equals(bytes(manifest))) fail('Manifest bytes or prepared input locator are not canonical.', 'TRANSCRIPTION_JOB_INTEGRITY');
    return { manifest, manifestName: location, manifestSha256: sha256Hex(saved) };
  }
  async function readRecord(binding, manifest, file, evidence = false, limit = jsonLimit) {
    const record = await readJson(`${paths(binding)[evidence ? 'evidence' : 'dispatch']}/${file}.json`, limit);
    return record && checkRecord(record, binding, manifest.manifestSha256);
  }
  async function evidenceFor(binding, manifest) {
    const record = await readRecord(binding, manifest, 'raw_response', true, evidenceLimit);
    if (!record) return null;
    executionId(record.executionName);
    const raw = record.rawResponse;
    if (!raw || raw.schemaVersion !== 1 || raw.protocol !== providerIdentity.protocol || !Number.isSafeInteger(raw.status) || raw.status < 100 || raw.status > 599 || !(raw.contentType === null || (typeof raw.contentType === 'string' && raw.contentType.length <= 1024)) || typeof raw.receivedAt !== 'string' || !Number.isFinite(Date.parse(raw.receivedAt)) || typeof raw.complete !== 'boolean' || typeof raw.truncated !== 'boolean' || raw.complete === raw.truncated || !Number.isSafeInteger(raw.bytes) || raw.bytes < 0 || raw.bytes > maxResponseBytes || typeof raw.bodyBase64 !== 'string' || raw.bodyBase64.length > Math.ceil(maxResponseBytes / 3) * 4 || !digest(raw.bodySha256)) fail('Retained raw response metadata is invalid.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const body = Buffer.from(raw.bodyBase64, 'base64');
    if (body.toString('base64') !== raw.bodyBase64 || body.length !== raw.bytes || sha256Hex(body) !== raw.bodySha256) fail('Retained raw response hash, size or encoding mismatch.', 'TRANSCRIPTION_JOB_INTEGRITY');
    return record;
  }
  async function executionFor(binding, manifest, evidence) {
    const ack = await readRecord(binding, manifest, 'dispatch_ack');
    const armed = await readRecord(binding, manifest, 'dispatch_armed');
    if (ack && (!same(ack.jobAdmission ?? null, armed?.jobAdmission ?? null)
      || ack.jobAdmission && ack.executionTimeoutSeconds !== ack.jobAdmission.platformTimeoutSeconds))
      fail('Start acknowledgement changed or omitted its saved admission proof.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const started = await readRecord(binding, manifest, 'worker_started', true);
    const terminal = await readRecord(binding, manifest, 'terminal', true);
    const records = [ack, evidence, started, terminal].filter(Boolean);
    if (!records.length) return null;
    const name = records[0].executionName, id = executionId(name);
    if (ack && ack.executionId !== id) fail('Start acknowledgement lacks its exact execution resource ID.', 'TRANSCRIPTION_JOB_INTEGRITY');
    if (records.some(record => record.executionName !== name || (record.executionId !== undefined && record.executionId !== id))) fail('Execution evidence disagrees on the exact execution.', 'TRANSCRIPTION_JOB_INTEGRITY');
    // Legacy ACKs remain authoritative identities, but receive no invented
    // timestamp or renewed grace window on read/reconnect.
    return { executionName: name, executionId: id, acknowledged: Boolean(ack), workerTerminalRecorded: Boolean(terminal), ...acknowledgementTiming(ack),
      ...(armed?.jobAdmission && inheritedMountPresent(armed.jobAdmission.savedJobTemplate) ? {inheritedModelMount:true} : {}),
      ...(ack?.jobAdmission ? { workerHardTimeoutSeconds: ack.jobAdmission.workerHardTimeoutSeconds, jobAdmissionSha256: hash(ack.jobAdmission) } : {}) };
  }
  async function executionState(execution, manifest, requireTemplate = false) {
    const result = (await arm('GET', execution.executionId)).body;
    if (result?.name !== execution.executionName || result.id !== execution.executionId || (requireTemplate && !sameJobTemplate(result.properties?.template, executionTemplate(manifest.manifestName, manifest.manifestSha256), true, execution.inheritedModelMount === true))) fail('ARM execution identity or manifest template binding mismatch.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const state = result.properties?.status;
    if (state != null && (typeof state !== 'string' || state.length > 100)) fail('ARM execution status is malformed.', 'TRANSCRIPTION_JOB_INTEGRITY');
    return state ?? null;
  }
  function summary(binding, manifest, status, extra = {}) { return { status, stopArmed: false, ...binding, ...(manifest ? { manifestSha256: manifest.manifestSha256 } : {}), ...extra }; }
  async function inspect(binding) {
    const manifest = await manifestFor(binding);
    if (!manifest) return { manifest, result: summary(binding, null, 'outcome_unknown', { reason: 'manifest_missing' }) };
    const evidence = await evidenceFor(binding, manifest), execution = await executionFor(binding, manifest, evidence);
    const cancelIntent = await readRecord(binding, manifest, 'cancel_requested');
    const stopArmed = await readRecord(binding, manifest, 'stop_armed');
    if (stopArmed && (!cancelIntent || !execution || stopArmed.executionName !== execution.executionName || stopArmed.executionId !== execution.executionId)) fail('Stop receipt does not match the cancelled execution.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const armed = await readRecord(binding, manifest, 'dispatch_armed');
    const rejected = await readRecord(binding, manifest, 'dispatch_rejected');
    const suppressed = await readRecord(binding, manifest, 'start_suppressed');
    if (suppressed && (!armed || execution || suppressed.reason !== 'cancelled_before_start' || suppressed.inferenceStarted !== false)) fail('Start suppression contradicts execution evidence.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const terminalObservation = await readRecord(binding, manifest, 'terminal_observed');
    if (terminalObservation && (!execution || terminalObservation.executionName !== execution.executionName
      || terminalObservation.executionId !== execution.executionId || !terminalStates.has(terminalObservation.executionStatus)
      || terminalObservation.armTerminalVerified !== true || !Number.isFinite(Date.parse(terminalObservation.observedAt))))
      fail('Retained ARM terminal observation does not match this exact execution.', 'TRANSCRIPTION_JOB_INTEGRITY');
    let state = null;
    if (terminalObservation) state = terminalObservation.executionStatus;
    else if (execution) {
      try { state = await executionState(execution, manifest, !execution.acknowledged); }
      catch (error) { if (error.code === 'TRANSCRIPTION_JOB_INTEGRITY') throw error; }
    }
    const reconciliationProof = terminalObservation ? { kind: 'terminal_observed', sha256: hash(terminalObservation) }
      : suppressed ? { kind: 'start_suppressed', sha256: hash(suppressed) }
      : rejected && !armed ? { kind: 'dispatch_rejected', sha256: hash(rejected) } : null;
    const slotReceipt = await readRecord(binding, manifest, 'slot_reconciled');
    if (slotReceipt && (!reconciliationProof || !same(slotReceipt.terminationProof, reconciliationProof)
      || slotReceipt.slotReleased !== true || !['released_by_compare_and_swap', 'exact_owner_already_absent'].includes(slotReceipt.basis)
      || !Number.isFinite(Date.parse(slotReceipt.observedAt)))) fail('Admission reconciliation proof does not match the terminal evidence.', 'TRANSCRIPTION_JOB_INTEGRITY');
    const acknowledgement = acknowledgementObservation(execution);
    const canAwaitObservation = !cancelIntent && !stopArmed && !execution?.workerTerminalRecorded;
    const acknowledgedStartup = canAwaitObservation && acknowledgement.startupObservationWindowActive && (state === null || state === 'Unknown');
    const trustedEvidence = evidence && execution && (execution.acknowledged || state !== null);
    // Past startup grace, keep Unknown honest while allowing bounded read-only
    // observation of the exact acknowledged execution. This is never Running,
    // terminal evidence, permission to redispatch, or a renewable deadline.
    const observationPending = Boolean(canAwaitObservation && !trustedEvidence && acknowledgement.observationWindowActive && (state === null || state === 'Unknown'));
    const fields = { ...acknowledgement, observationPending, slotReleased: Boolean(slotReceipt), slotReconciled: Boolean(slotReceipt),
      slotReconciliationPending: !slotReceipt && (terminalStates.has(state) || Boolean(suppressed) || Boolean(rejected && !armed)),
      ...(execution ? { executionName: execution.executionName, executionId: execution.executionId,
      execution: { name: execution.executionName, id: execution.executionId, status: state ?? 'Unknown', ...acknowledgement, observationPending,
        workerTerminalRecorded: execution.workerTerminalRecorded,
        cancelRequested: Boolean(cancelIntent), stopArmed: Boolean(stopArmed), terminalVerified: terminalStates.has(state) } } : {}),
      cancelRequested: Boolean(cancelIntent), stopArmed: Boolean(stopArmed), executionStatus: state ?? 'Unknown', terminalVerified: terminalStates.has(state), ...(!armed || suppressed ? { inferenceStarted: false } : {}) };
    if ((execution || evidence) && !armed) fail('Execution evidence has no dispatch-armed receipt.', 'TRANSCRIPTION_JOB_INTEGRITY');
    if (rejected && !armed) fields.failure = { code: 'transcription_not_dispatched', message: 'No transcription execution was started. Resolve the existing active request or configuration before a new request.' };
    const status = suppressed ? 'cancelled' : trustedEvidence ? 'response_available' : state === 'Stopped' ? 'cancelled' : state === 'Failed' ? 'failed' : state === 'Running' ? 'running' : ['Pending', 'Queued', 'Processing'].includes(state) || acknowledgedStartup ? 'queued' : cancelIntent && !armed ? 'cancelled' : rejected && !armed ? 'failed' : 'outcome_unknown';
    fields.reason = suppressed ? 'cancelled_before_start' : trustedEvidence ? 'retained_response_available'
      : terminalStates.has(state) ? state === 'Succeeded' ? 'execution_succeeded_response_unavailable' : 'execution_terminal_verified'
      : state === 'Running' ? 'execution_running' : ['Pending', 'Queued', 'Processing'].includes(state) ? 'execution_queued'
      : cancelIntent || stopArmed ? 'execution_cancellation_unverified'
      : execution?.workerTerminalRecorded ? 'worker_terminal_recorded_execution_unverified'
      : acknowledgedStartup ? 'start_acknowledged_awaiting_execution_status'
      : observationPending ? 'acknowledged_execution_observation_pending'
      : acknowledgement.observationWindowExpired ? 'acknowledged_execution_observation_window_elapsed'
      : acknowledgement.startupObservationWindowExpired ? 'acknowledged_execution_startup_window_elapsed'
      : execution?.acknowledged ? 'acknowledged_execution_status_unavailable'
      : !armed ? rejected ? 'dispatch_rejected_before_start' : cancelIntent ? 'cancelled_before_start' : 'dispatch_not_armed' : 'dispatch_outcome_unverified';
    return { manifest, evidence: trustedEvidence ? evidence : null, execution, state, suppressed: Boolean(suppressed), terminalObservation, reconciliationProof,
      result: summary(binding, manifest, status, fields) };
  }
  async function claimSlot(binding, manifest) {
    const owner = { ...binding, manifestSha256: manifest.manifestSha256, jobResourceId };
    const current = await store.readVersioned(TRANSCRIPTION_JOB_ADMISSION_NAME);
    const value = current ? decodeJson(current.bytes) : { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, owner: null };
    if (value.schemaVersion !== 1 || value.transport !== TRANSCRIPTION_JOB_TRANSPORT || !Object.hasOwn(value, 'owner')) fail('Admission slot integrity failed.', 'TRANSCRIPTION_JOB_INTEGRITY');
    if (value.owner !== null) { if (same(value.owner, owner)) return; fail('Another transcription execution owns the global slot.', 'TRANSCRIPTION_JOB_BUSY'); }
    const result = await store.compareAndSwap(TRANSCRIPTION_JOB_ADMISSION_NAME, current?.etag ?? null, bytes({ schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, owner }));
    if (result?.swapped !== true) {
      const raced = await store.readVersioned(TRANSCRIPTION_JOB_ADMISSION_NAME);
      if (raced && same(decodeJson(raced.bytes), { schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, owner })) return;
      fail('Another transcription execution acquired the global slot.', 'TRANSCRIPTION_JOB_BUSY');
    }
  }

  async function validateInput(input) {
    const binding = requestBinding(input), preparation = jsonCopy(input.preparedInput?.receipt);
    verifyPreparation(binding, preparation);
    const wav = Buffer.isBuffer(input.preparedInput?.wavBytes) ? Buffer.from(input.preparedInput.wavBytes) : null, p = preparation.prepared;
    if (!Buffer.isBuffer(wav) || wav.length !== p.bytes || sha256Hex(wav) !== p.sha256 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8 || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 24000 || wav.readUInt32LE(28) !== 48000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 || wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44) fail('Prepared WAV does not match the exact canonical PCM16 receipt.');
    const prepared = { name: `${paths(binding).inputs}/prepared-${p.sha256}.wav`, sha256: p.sha256, byteCount: p.bytes };
    const retained = await store.read(prepared.name, { maxBytes: p.bytes });
    if (!Buffer.isBuffer(retained) || !retained.equals(wav)) fail('The exact prepared WAV must already be retained.', 'TRANSCRIPTION_JOB_INPUT_MISSING');
    return { binding, preparation, prepared };
  }
  /** Read-only pre-admission validation: no receipt writes, credentials or ARM. */
  async function validate(input) {
    const { binding, prepared } = await validateInput(input);
    return { validated: true, ...binding, prepared };
  }
  async function dispatch(input) {
    if (!enabled) fail('Transcription job dispatch is disabled.', 'TRANSCRIPTION_JOB_DISABLED');
    const { binding, preparation, prepared } = await validateInput(input);
    await create(`${paths(binding).dispatch}/manifest.json`, { ...baseRecord(binding), prepared, providerIdentity, preparation, jobResourceId, imageDigest });
    const manifest = await manifestFor(binding);
    if (await readRecord(binding, manifest, 'dispatch_armed') || await readRecord(binding, manifest, 'cancel_requested') || await readRecord(binding, manifest, 'dispatch_rejected')) return (await inspect(binding)).result;
    let jobAdmission = null;
    try {
      const job = (await arm('GET', jobResourceId)).body, jobConfig = job?.properties?.configuration;
      if (job?.id !== jobResourceId || !sameSharedJobTemplate(job.properties?.template, admissionTemplate)
        || inheritedMountPresent(admissionTemplate) && (typeof job.properties?.environmentId !== 'string' || job.properties.environmentId.toLowerCase() !== MODEL_ENVIRONMENT_ID.toLowerCase()) || jobConfig?.triggerType !== 'Manual' || jobConfig.replicaRetryLimit !== 0 || jobConfig.manualTriggerConfig?.parallelism !== 1 || jobConfig.manualTriggerConfig?.replicaCompletionCount !== 1 || !Number.isSafeInteger(jobConfig.replicaTimeout) || jobConfig.replicaTimeout < 1 || jobConfig.replicaTimeout > platformExecutionSeconds
        || ((shared || providerIdentity.protocol === AUTHOR_MULTIWINDOW_PROTOCOL) && jobConfig.replicaTimeout !== platformExecutionSeconds)) fail('The deployed job does not match the fixed single-execution template and limits.', 'TRANSCRIPTION_JOB_TEMPLATE_MISMATCH');
      if (shared) jobAdmission = validateJobAdmission({ version: 'shared-transcription-job-admission-v1',
        savedJobTemplate: normalizeSharedTranscriptionJobTemplate(job.properties.template), savedJobTemplateSha256: hash(admissionTemplate),
        jobReadbackCanonicalSha256: hash(job), platformTimeoutSeconds: jobConfig.replicaTimeout,
        workerHardTimeoutSeconds, executionTemplateSha256: hash(executionTemplate(manifest.manifestName, manifest.manifestSha256)) }, binding, manifest.manifestSha256);
      if (await readRecord(binding, manifest, 'cancel_requested')) return (await inspect(binding)).result;
      await claimSlot(binding, manifest);
    } catch (error) {
      // This invocation has not armed or attempted Start. Retain a definite
      // rejection so the attempts layer cannot mistake it for queued work.
      // A concurrent winner's armed receipt always takes precedence.
      if (await readRecord(binding, manifest, 'dispatch_armed')) return (await inspect(binding)).result;
      try {
        await create(`${paths(binding).dispatch}/dispatch_rejected.json`, { ...baseRecord(binding), manifestSha256: manifest.manifestSha256, reason: ['TRANSCRIPTION_JOB_BUSY', 'TRANSCRIPTION_JOB_TEMPLATE_MISMATCH', 'TRANSCRIPTION_JOB_ARM_UNAVAILABLE'].includes(error.code) ? error.code : 'TRANSCRIPTION_JOB_ADMISSION_UNAVAILABLE' });
      } catch { return summary(binding, manifest, 'outcome_unknown', { reason: 'rejection_receipt_uncertain', inferenceStarted: false }); }
      return (await inspect(binding)).result;
    }
    const record = { ...baseRecord(binding), manifestSha256: manifest.manifestSha256, ...(jobAdmission ? { jobAdmission } : {}) };
    const armed = await create(`${paths(binding).dispatch}/dispatch_armed.json`, record);
    if (armed?.created !== true) return (await inspect(binding)).result;
    // The immutable armed marker is the no-replay barrier. Any failure beyond
    // this point conservatively retains admission until explicit reconciliation.
    try {
      if (shared && !same(await readRecord(binding, manifest, 'dispatch_armed'), record))
        fail('The shared job admission proof was not retained exactly before Start.', 'TRANSCRIPTION_JOB_INTEGRITY');
      if (await readRecord(binding, manifest, 'cancel_requested')) {
        // Only the atomic armed winner can attest that this invocation did not
        // call Start. Other callers may not infer suppression from a missing ACK.
        await create(`${paths(binding).dispatch}/start_suppressed.json`, { ...record, reason: 'cancelled_before_start', inferenceStarted: false });
        return (await inspect(binding)).result;
      }
      const started = (await arm('POST', `${jobResourceId}/start`, executionTemplate(manifest.manifestName, manifest.manifestSha256))).body;
      const id = executionId(started?.name);
      if (started?.id !== id) fail('Start acknowledgement did not identify the configured job execution.', 'TRANSCRIPTION_JOB_INTEGRITY');
      const acknowledgedAt = Date.now();
      const ack = { ...record, executionName: started.name, executionId: id, acknowledgedAt: new Date(acknowledgedAt).toISOString(),
        startupObservationDeadline: new Date(acknowledgedAt + Math.min(TRANSCRIPTION_STARTUP_OBSERVATION_MAX_MS, platformExecutionSeconds * 1000)).toISOString(),
        observationDeadline: new Date(acknowledgedAt + platformExecutionSeconds * 1000).toISOString(), executionTimeoutSeconds: platformExecutionSeconds };
      await create(`${paths(binding).dispatch}/dispatch_ack.json`, ack);
      if (!same(await readRecord(binding, manifest, 'dispatch_ack'), ack)) fail('The exact Start acknowledgement was not retained.', 'TRANSCRIPTION_JOB_INTEGRITY');
      const acknowledgement = acknowledgementObservation({ ...ack, acknowledged: true });
      const cancelIntent = await readRecord(binding, manifest, 'cancel_requested'), stopArmed = await readRecord(binding, manifest, 'stop_armed');
      const terminal = await readRecord(binding, manifest, 'terminal', true);
      if (stopArmed && (!cancelIntent || stopArmed.executionName !== started.name || stopArmed.executionId !== id)
        || terminal && (terminal.executionName !== started.name || terminal.executionId !== undefined && terminal.executionId !== id))
        fail('Concurrent cancellation or terminal evidence belongs to a different execution.', 'TRANSCRIPTION_JOB_INTEGRITY');
      // A fast worker can finish before ACK persistence. Prefer its retained
      // response/actual terminal observation over a stale startup summary.
      if (terminal) return (await inspect(binding)).result;
      const canAwaitObservation = !cancelIntent && !stopArmed && !terminal;
      const observationPending = canAwaitObservation && acknowledgement.observationWindowActive;
      // Do not immediately replace the acknowledged queued state with a GET
      // whose execution status may not yet have propagated through ARM.
      return summary(binding, manifest, canAwaitObservation && acknowledgement.startupObservationWindowActive ? 'queued' : 'outcome_unknown', {
        ...acknowledgement, observationPending,
        reason: cancelIntent || stopArmed ? 'execution_cancellation_unverified' : terminal ? 'worker_terminal_recorded_execution_unverified'
          : acknowledgement.startupObservationWindowActive ? 'start_acknowledged_awaiting_execution_status'
          : observationPending ? 'acknowledged_execution_observation_pending'
          : acknowledgement.observationWindowExpired ? 'acknowledged_execution_observation_window_elapsed' : 'acknowledged_execution_status_unavailable',
        executionName: started.name, executionId: id, executionStatus: 'Unknown', terminalVerified: false, cancelRequested: Boolean(cancelIntent), stopArmed: Boolean(stopArmed),
        execution: { name: started.name, id, status: 'Unknown', ...acknowledgement, observationPending,
          workerTerminalRecorded: Boolean(terminal), cancelRequested: Boolean(cancelIntent), stopArmed: Boolean(stopArmed), terminalVerified: false } });
    } catch { return summary(binding, manifest, 'outcome_unknown', { reason: 'dispatch_acknowledgement_uncertain' }); }
  }
  async function observe(input) { return (await inspect(requestBinding(input))).result; }
  async function retainedResponse(input) { return (await inspect(requestBinding(input))).evidence?.rawResponse ?? null; }
  async function cancel(input) {
    const binding = requestBinding(input), manifest = await manifestFor(binding);
    if (!manifest) fail('No dispatch manifest is available to cancel.', 'TRANSCRIPTION_JOB_NOT_FOUND');
    const record = { ...baseRecord(binding), manifestSha256: manifest.manifestSha256 };
    await create(`${paths(binding).dispatch}/cancel_requested.json`, record);
    const view = await inspect(binding);
    if (!view.execution || view.result.terminalVerified || (!view.execution.acknowledged && view.state === null)) return view.result;
    const stop = { ...record, executionName: view.execution.executionName, executionId: view.execution.executionId };
    if ((await create(`${paths(binding).dispatch}/stop_armed.json`, stop))?.created === true) {
      try {
        const result = await arm('POST', `${view.execution.executionId}/stop`);
        await create(`${paths(binding).dispatch}/stop_ack.json`, { ...stop, httpStatus: result.status });
      } catch { /* Stop acknowledgement is uncertain, never proof of termination. */ }
    }
    return (await inspect(binding)).result;
  }
  /** Explicit mutation after recovery, never part of observe/retainedResponse.
   * A response blob, stop ACK, lease age or endTime alone cannot release a slot.
   * The sole armed winner's explicit start_suppressed receipt is the one safe
   * no-execution alternative to a verified terminal execution.
   */
  async function reconcile(input) {
    const binding = requestBinding(input);
    let view = await inspect(binding);
    if (!view.manifest) return { ...view.result, released: false, slotReleased: false, slotReconciled: false };
    if (view.result.slotReleased === true) return { ...view.result, released: false };
    if (view.execution && view.result.terminalVerified && !view.terminalObservation) {
      // Terminal execution evidence and slot-release completion are distinct.
      // Persist the former before CAS so a later ARM outage cannot erase it.
      await create(`${paths(binding).dispatch}/terminal_observed.json`, { ...baseRecord(binding), manifestSha256: view.manifest.manifestSha256,
        executionName: view.execution.executionName, executionId: view.execution.executionId, executionStatus: view.state,
        armTerminalVerified: true, observedAt: new Date().toISOString() });
      view = await inspect(binding);
    }
    if (!view.reconciliationProof) return { ...view.result, released: false, slotReleased: false, slotReconciled: false };
    const expected = { ...binding, manifestSha256: view.manifest.manifestSha256, jobResourceId };
    const readAdmission = async () => {
      const current = await store.readVersioned(TRANSCRIPTION_JOB_ADMISSION_NAME);
      if (!current) return { current: null, owner: null };
      const value = decodeJson(current.bytes);
      if (value.schemaVersion !== 1 || value.transport !== TRANSCRIPTION_JOB_TRANSPORT || !Object.hasOwn(value, 'owner'))
        fail('Admission slot integrity failed.', 'TRANSCRIPTION_JOB_INTEGRITY');
      if (value.owner !== null) {
        const owner = requestBinding(value.owner);
        if (!digest(value.owner.manifestSha256) || value.owner.jobResourceId !== jobResourceId
          || !same(value.owner, { ...owner, manifestSha256: value.owner.manifestSha256, jobResourceId }))
          fail('Admission owner integrity failed.', 'TRANSCRIPTION_JOB_INTEGRITY');
      }
      return { current, owner: value.owner };
    };
    let admission = await readAdmission(), released = false;
    if (same(admission.owner, expected)) {
      if (!view.suppressed && !view.result.terminalVerified) return { ...view.result, released: false, slotReleased: false, slotReconciled: false, slotReconciliationPending: true };
      const swapped = await store.compareAndSwap(TRANSCRIPTION_JOB_ADMISSION_NAME, admission.current.etag,
        bytes({ schemaVersion: 1, transport: TRANSCRIPTION_JOB_TRANSPORT, owner: null }));
      released = swapped?.swapped === true;
      if (!released) admission = await readAdmission();
      if (!released && same(admission.owner, expected)) return { ...view.result, released: false, slotReleased: false, slotReconciled: false, slotReconciliationPending: true };
    }
    // A different validated owner is never cleared. It proves only that this
    // exact owner is absent, including idempotent recovery after a lost ACK.
    await create(`${paths(binding).dispatch}/slot_reconciled.json`, { ...baseRecord(binding), manifestSha256: view.manifest.manifestSha256,
      terminationProof: view.reconciliationProof, slotReleased: true,
      basis: released ? 'released_by_compare_and_swap' : 'exact_owner_already_absent', observedAt: new Date().toISOString() });
    const final = await inspect(binding);
    if (final.result.slotReleased !== true) fail('Slot reconciliation receipt was not retained.', 'TRANSCRIPTION_JOB_INTEGRITY');
    return { ...final.result, released };
  }
  return Object.freeze({ configured: true, enabled, identity: jsonCopy(providerIdentity), validate, dispatch, observe, retainedResponse, cancel, reconcile });
}
