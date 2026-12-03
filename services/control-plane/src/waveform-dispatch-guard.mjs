import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { WAVEFORM_ENGINE, WAVEFORM_LIMITS, validateWaveformRequest } from './waveform-contract.mjs';
const hash = value => sha256Hex(stableJson(value));
const integer = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const same = (a, b) => stableJson(a) === stableJson(b);
const check = (condition, reason) => { if (!condition) throw new HttpError(409, 'waveform_integrity_changed', `Reconstruction input or execution integrity changed (${reason}).`, { reason }); };
function immutable(job) {
  check(job && job.requestHash === hash(job.request) && same(validateWaveformRequest(job.request), job.request), 'request_changed');
  const s = job.source, q = job.request;
  check(s && s.assetId === q.sourceAssetId && s.sha256 === q.sourceSha256 && same(s.region, q.sourceRegion) && integer(s.byteCount) && s.byteCount > 0 && integer(s.decodedSampleCount) && s.decodedSampleCount >= q.sourceRegion.endSample && job.enginePin === hash(WAVEFORM_ENGINE), 'source_changed');
  return { id: requireUuid(job.id, 'jobId'), ownerKey: job.ownerKey, songId: requireUuid(job.songId, 'songId'), projectId: job.projectId, idempotencyKey: job.idempotencyKey, request: job.request, requestHash: job.requestHash, source: s, sourcePlanRevisionId: job.sourcePlanRevisionId ?? null, enginePin: job.enginePin };
}
function normalizedTemplate(value) {
  const result = structuredClone(value);
  check(result && !result.initContainers?.length && !result.volumes?.length && result.containers?.length === 1, 'execution_template_changed');
  delete result.initContainers; delete result.volumes;
  const c = result.containers[0]; delete c.imageType;
  if (c.resources?.ephemeralStorage === '') delete c.resources.ephemeralStorage;
  if (!c.args?.length) delete c.args;
  c.env = [...(c.env ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

/** Server-owned request integrity, not per-sample spending authorization.
 * Cost metadata is optional observation only; it never grants or denies work. */
export function createWaveformDispatchGuard({ readJob, getCostMetadata = () => process.env.CONTROL_WAVEFORM_BUDGET_POLICY_JSON, now = Date.now } = {}) {
  function bind(job) {
    const body = { schemaVersion: 'waveform-integrity-v1', immutableSha256: hash(immutable(job)) };
    return { ...body, bindingSha256: hash(body) };
  }
  function assertBound(job) {
    const b = job?.financialBudget;
    if (b?.schemaVersion === 'waveform-integrity-v1') check(same(b, bind(job)), 'binding_missing_or_changed');
    else {
      // A retained legacy binding is checked against its own immutable bytes,
      // never against current financial configuration, limits or clock.
      const { bindingSha256, ...body } = b ?? {};
      check(exact(b, ['schemaVersion', 'policy', 'policySha256', 'immutableSha256', 'bindingSha256']) && b.schemaVersion === 1 && bindingSha256 === hash(body) && b.immutableSha256 === hash(immutable(job)) && b.policySha256 === hash(b.policy), 'binding_missing_or_changed');
    }
    return b;
  }
  function costMetadata(qualified) {
    try {
      const raw = getCostMetadata(), p = typeof raw === 'string' ? JSON.parse(raw) : raw, r = p?.runtime;
      if (!r || !integer(r.rawNanoUsdPerReplicaSecond) || r.rawNanoUsdPerReplicaSecond <= 0) return { status: 'unavailable', estimatedExecutionNanoUsd: null, actualChargeNanoUsd: null };
      const amount = BigInt(r.rawNanoUsdPerReplicaSecond) * BigInt(qualified.hardJobTimeoutSeconds);
      return { status: 'historical_rate_estimate', estimatedExecutionNanoUsd: amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null, actualChargeNanoUsd: null, rawNanoUsdPerReplicaSecond: r.rawNanoUsdPerReplicaSecond, rateEvidenceSha256: typeof r.rateEvidenceSha256 === 'string' && /^[a-f0-9]{64}$/.test(r.rateEvidenceSha256) ? r.rateEvidenceSha256 : null, observedAt: new Date(now()).toISOString(), note: 'Execution-time planning estimate only; excludes allocation tail and standing costs. Not an invoice or enforced cap.' };
    } catch { return { status: 'unavailable', estimatedExecutionNanoUsd: null, actualChargeNanoUsd: null }; }
  }
  async function reserve({ job, prepared, requestBytes, sourceBytes, runtime, qualified, executionTemplate, slotToken }) {
    assertBound(job);
    const q = prepared.request;
    requireUuid(slotToken, 'slotToken');
    check(Buffer.isBuffer(requestBytes) && sha256Hex(requestBytes) === prepared.requestSha256 && same(JSON.parse(requestBytes), q), 'wire_bytes_changed');
    check(exact(q, ['schemaVersion', 'jobId', 'mode', 'source', 'sourceOriginal', 'style', 'lyrics', 'seed', 'narSteps']) && q.schemaVersion === 'serviceroad.waveform.request.v1' && q.jobId === job.id && q.mode === 'reconstruction' && same(q.sourceOriginal, { assetId: job.source.assetId, sha256: job.source.sha256, region: job.source.region }) && ['style', 'lyrics', 'seed', 'narSteps'].every(key => q[key] === job.request[key]), 'wire_request_changed');
    const range = job.request.sourceRegion;
    check(exact(q.source, ['path', 'sha256', 'region']) && q.source.path === 'input/source.wav' && Buffer.isBuffer(sourceBytes) && q.source.sha256 === sha256Hex(sourceBytes) && same(q.source.region, { startSample: 0, endSample: Math.round((range.endSample - range.startSample) * 48000 / range.sampleRateHz), sampleRateHz: 48000 }), 'wire_source_changed');

    check(qualified?.qualified === true && Number.isSafeInteger(qualified.hardJobTimeoutSeconds) && qualified.hardJobTimeoutSeconds >= 60 && qualified.hardJobTimeoutSeconds <= WAVEFORM_LIMITS.executionTimeoutMs / 1000, 'runtime_not_qualified');
    const expectedTemplate = normalizedTemplate(runtime.jobTemplate);
    check(hash(expectedTemplate) === qualified.jobTemplateSha256 && !expectedTemplate.containers[0].env.some(e => e.name.startsWith('WAVEFORM_REQUEST_') || e.name === 'WAVEFORM_OUTPUT_PREFIX'), 'execution_template_changed');
    expectedTemplate.containers[0].env.push({ name: 'WAVEFORM_REQUEST_BLOB', value: `waveform-jobs/v1/requests/${job.id}/request.json` }, { name: 'WAVEFORM_REQUEST_SHA256', value: prepared.requestSha256 }, { name: 'WAVEFORM_OUTPUT_PREFIX', value: `waveform-jobs/v1/outputs/${job.id}/` });
    check(same(normalizedTemplate(expectedTemplate), executionTemplate), 'execution_template_changed');
    const body = { schemaVersion: 'waveform-dispatch-integrity-v1', jobId: job.id, bindingSha256: job.financialBudget.bindingSha256, slotToken, requestSha256: prepared.requestSha256, executionTemplateSha256: hash(executionTemplate), cost: costMetadata(qualified) };
    const receipt = { ...body, receiptSha256: hash(body) };
    let used = false;
    return { receipt, async beforeDispatch() {
      check(!used, 'dispatch_capability_unavailable'); used = true;
      assertBound(job);
      check(typeof readJob === 'function', 'parent_reader_unavailable');
      const current = await readJob({ ownerKey: job.ownerKey, songId: job.songId, jobId: job.id });
      check(current && same(immutable(current), immutable(job)), 'parent_identity_changed');
      assertBound(current);
      check(current.status === 'running' && current.dispatchAttempted === true && !current.recoveryOnly && !current.cancelRequested && !current.retained && !current.finalizationStarted && Number.isSafeInteger(current.leaseUntil) && current.leaseUntil > now(), 'parent_not_dispatchable');
      return { dispatchAllowed: true };
    } };
  }
  return Object.freeze({ bind, assertBound, reserve });
}
