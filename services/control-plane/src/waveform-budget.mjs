import { randomUUID } from 'node:crypto';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { WAVEFORM_ENGINE, WAVEFORM_LIMITS, validateWaveformRequest } from './waveform-contract.mjs';
import { createAggregateStageBudgetLedger } from './aggregate-stage-budget-ledger.mjs';

const hash = value => sha256Hex(stableJson(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const same = (a, b) => stableJson(a) === stableJson(b);
const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const resourcePattern = /^\/subscriptions\/[a-f0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft\.App\/jobs\/[A-Za-z0-9-]+$/i;
const fail = reason => { throw new HttpError(503, 'waveform_budget_paused', `Reconstruction is paused at its financial checkpoint (${reason}). No new inference is authorized.`, { reason }); };
const check = (condition, reason) => { if (!condition) fail(reason); };
function safe(value) { check(value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER), 'amount_overflow'); return Number(value); }

/** This is an evidence-bearing SERVER policy, not a quote, a model default, or
 * authority supplied by a browser. No runtime, rate, tail or dollar allowance
 * is invented here. Historical policies and their task ledgers are immutable. */
export function validateWaveformBudgetPolicy(input) {
  check(exact(input, ['schemaVersion', 'taskId', 'authorizationEvidenceSha256', 'requestBinding', 'runtime', 'costSnapshot', 'otherAggregateExposure', 'taskCeilingNanoUsd', 'aggregateCeilingNanoUsd']), 'policy_shape');
  const p = structuredClone(input);
  check(p.schemaVersion === 'waveform-budget-policy-v1' && digest(p.authorizationEvidenceSha256), 'policy_authority');
  p.taskId = requireUuid(p.taskId, 'budgetTaskId');
  const b = p.requestBinding;
  check(exact(b, ['ownerKey', 'songId', 'requestSha256', 'sourceSnapshotSha256']) && ['ownerKey', 'requestSha256', 'sourceSnapshotSha256'].every(key => digest(b[key])), 'request_policy');
  b.songId = requireUuid(b.songId, 'songId');
  const r = p.runtime;
  check(exact(r, ['protocol', 'jobResourceId', 'imageDigest', 'engineSha256', 'runnerSha256', 'enginePin', 'jobTemplateSha256', 'hardJobTimeoutSeconds', 'allocationTailAllowanceSeconds', 'rawNanoUsdPerReplicaSecond', 'headroomBasisPoints', 'rateEvidenceSha256', 'allocationEvidenceSha256']), 'runtime_policy');
  check(r.protocol === WAVEFORM_ENGINE.protocol && resourcePattern.test(r.jobResourceId) && /^sha256:[a-f0-9]{64}$/.test(r.imageDigest), 'runtime_identity');
  check(['engineSha256', 'runnerSha256', 'enginePin', 'jobTemplateSha256', 'rateEvidenceSha256', 'allocationEvidenceSha256'].every(key => digest(r[key])) && r.enginePin === hash(WAVEFORM_ENGINE), 'runtime_evidence');
  check(['hardJobTimeoutSeconds', 'allocationTailAllowanceSeconds', 'rawNanoUsdPerReplicaSecond', 'headroomBasisPoints'].every(key => integer(r[key])) && r.hardJobTimeoutSeconds >= 60 && r.hardJobTimeoutSeconds <= WAVEFORM_LIMITS.executionTimeoutMs / 1000 && r.rawNanoUsdPerReplicaSecond > 0, 'allocation_bound');
  const c = p.costSnapshot;
  check(exact(c, ['asOf', 'validUntil', 'taskPriorNanoUsd', 'taskStandingUpperNanoUsdPerSecond', 'evidenceSha256']) && iso(c.asOf) && iso(c.validUntil) && Date.parse(c.validUntil) > Date.parse(c.asOf) && digest(c.evidenceSha256), 'cost_evidence');
  check(['taskPriorNanoUsd', 'taskStandingUpperNanoUsdPerSecond'].every(key => integer(c[key])) && integer(p.taskCeilingNanoUsd) && integer(p.aggregateCeilingNanoUsd) && c.taskPriorNanoUsd <= p.taskCeilingNanoUsd, 'cost_bound');
  const o = p.otherAggregateExposure;
  // A current spend snapshot does NOT bound concurrent admissions elsewhere.
  // The server must possess evidence for ALL outside-task exposure throughout
  // this policy window plus its last possible complete allocation horizon.
  // Outside exposure includes other tasks' standing charges. This task's
  // explicitly attributed standing is excluded there and accrued once below.
  // These finite maxima are a conditional admission premise, not proof that
  // a live aggregate cap has been reconciled. No policy is issued by this code.
  check(exact(o, ['scope', 'excludesTaskId', 'settledNanoUsd', 'outstandingMaximumNanoUsd', 'furtherAdmissionMaximumNanoUsd', 'coveredFrom', 'coveredUntil', 'standingAccounting', 'evidenceSha256']) && o.scope === 'all_other_aggregate_exposure' && o.excludesTaskId === p.taskId && ['settledNanoUsd', 'outstandingMaximumNanoUsd', 'furtherAdmissionMaximumNanoUsd'].every(key => integer(o[key])) && digest(o.evidenceSha256), 'outside_exposure_unbounded');
  check(iso(o.coveredFrom) && iso(o.coveredUntil) && o.coveredFrom === c.asOf && BigInt(Date.parse(o.coveredUntil)) >= BigInt(Date.parse(c.validUntil)) + (BigInt(r.hardJobTimeoutSeconds) + BigInt(r.allocationTailAllowanceSeconds)) * 1000n && o.standingAccounting === 'task_standing_excluded', 'outside_exposure_coverage');
  check(BigInt(c.taskPriorNanoUsd) + outsideMaximum(p) <= BigInt(p.aggregateCeilingNanoUsd), 'outside_exposure_exceeds_aggregate');
  waveformAllocationMaximum(p);
  return p;
}

export function waveformAllocationMaximum(policy) {
  const r = policy.runtime;
  return safe(((BigInt(r.hardJobTimeoutSeconds) + BigInt(r.allocationTailAllowanceSeconds)) * BigInt(r.rawNanoUsdPerReplicaSecond) * (10000n + BigInt(r.headroomBasisPoints)) + 9999n) / 10000n);
}
function outsideMaximum(p) { const o = p.otherAggregateExposure; return BigInt(o.settledNanoUsd) + BigInt(o.outstandingMaximumNanoUsd) + BigInt(o.furtherAdmissionMaximumNanoUsd); }
function ceiling(p) { return Math.min(p.taskCeilingNanoUsd - p.costSnapshot.taskPriorNanoUsd, safe(BigInt(p.aggregateCeilingNanoUsd) - BigInt(p.costSnapshot.taskPriorNanoUsd) - outsideMaximum(p))); }
function standing(p, now) {
  const c = p.costSnapshot;
  check(Number.isSafeInteger(now) && now >= Date.parse(c.asOf) && now < Date.parse(c.validUntil), 'cost_snapshot_stale');
  const horizon = BigInt(p.runtime.hardJobTimeoutSeconds) + BigInt(p.runtime.allocationTailAllowanceSeconds);
  const amount = safe(((BigInt(now - Date.parse(c.asOf)) + horizon * 1000n) * BigInt(c.taskStandingUpperNanoUsdPerSecond) + 999n) / 1000n);
  return { externalCarryNanoUsd: amount, evidenceSha256: hash({ snapshot: c, observedAt: now, inFlightSeconds: horizon.toString(), amount }) };
}
function immutable(job) {
  check(job && job.requestHash === hash(job.request) && same(validateWaveformRequest(job.request), job.request), 'request_changed');
  const s = job.source, q = job.request;
  check(s && s.assetId === q.sourceAssetId && s.sha256 === q.sourceSha256 && same(s.region, q.sourceRegion) && integer(s.byteCount) && s.byteCount > 0 && integer(s.decodedSampleCount) && s.decodedSampleCount >= q.sourceRegion.endSample && job.enginePin === hash(WAVEFORM_ENGINE), 'source_changed');
  return { id: requireUuid(job.id, 'jobId'), ownerKey: job.ownerKey, songId: requireUuid(job.songId, 'songId'), projectId: job.projectId, idempotencyKey: job.idempotencyKey, request: job.request, requestHash: job.requestHash, source: s, sourcePlanRevisionId: job.sourcePlanRevisionId ?? null, enginePin: job.enginePin };
}
function policyMatches(p, job) {
  const value = immutable(job), b = p.requestBinding;
  check(value.ownerKey === b.ownerKey && value.songId === b.songId && value.requestHash === b.requestSha256 && hash(value.source) === b.sourceSnapshotSha256, 'request_not_covered');
  return value;
}
function bindingFor(p, job) {
  const body = { schemaVersion: 1, policy: p, policySha256: hash(p), immutableSha256: hash(policyMatches(p, job)) };
  return { ...body, bindingSha256: hash(body) };
}
const nativeParentHash = (job, wireRequestSha256) => hash({ immutableSha256: job.financialBudget.immutableSha256, wireRequestSha256 });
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
function bound(job) {
  const b = job?.financialBudget;
  check(b && same(b, bindingFor(validateWaveformBudgetPolicy(b.policy), job)), 'binding_missing_or_changed');
  return b.policy;
}

/** Only fresh reserve handles can dispatch. Persisted receipts are strictly
 * reconciliation references. A maximum held after an ambiguous write is never
 * released merely because the coordinator, WAV receipt or HTTP call ended. */
export function createWaveformBudget({ getPolicy = () => {
  const raw = process.env.CONTROL_WAVEFORM_BUDGET_POLICY_JSON;
  return raw ? JSON.parse(raw) : null;
}, storage, readJob, now = Date.now } = {}) {
  let configuredStorage;
  function current() { let value; try { value = getPolicy(); } catch { fail('policy_invalid'); } check(value, 'policy_unavailable'); return validateWaveformBudgetPolicy(value); }
  function assertBound(job) { const p = bound(job); check(same(current(), p), 'policy_changed'); standing(p, now()); return p; }
  async function getStorage() {
    if (storage) return storage;
    if (configuredStorage) return configuredStorage;
    const [{ config }, { azureCredential }, { createProductionStageStore }, path] = await Promise.all([import('./config.mjs'), import('./azure-credential.mjs'), import('./production-stage-store.mjs'), import('node:path')]);
    configuredStorage = createProductionStageStore({ production: config.production, namespace: 'aggregate-financial-stages', rootDirectory: path.resolve(process.env.CONTROL_AGGREGATE_BUDGET_SPOOL ?? 'work/aggregate-budget'), storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() });
    return configuredStorage;
  }
  async function parent(p, id, active = true) {
    check(typeof readJob === 'function', 'parent_reader_unavailable');
    const job = await readJob({ ownerKey: p.requestBinding.ownerKey, songId: p.requestBinding.songId, jobId: id });
    check(job && same(bound(job), p), 'parent_changed');
    if (active) {
      assertBound(job);
      check(job.status === 'running' && job.dispatchAttempted === true && !job.recoveryOnly && !job.cancelRequested && !job.retained && !job.finalizationStarted && Number.isSafeInteger(job.leaseUntil) && job.leaseUntil > now(), 'parent_not_dispatchable');
    }
    return job;
  }
  async function ledger(p) {
    const limit = ceiling(p);
    return createAggregateStageBudgetLedger({ storage: await getStorage(), policy: { version: 'aggregate-stage-budget-ledger-v2', taskId: p.taskId, ceilingNanoUsd: limit, expiresAt: null, authorizationMode: 'task_completion', policySha256: hash(p), scopeSha256: hash(p.requestBinding), maximumExternalCarryNanoUsd: limit }, now,
      assertCurrentParent: async identity => { const job = await parent(p, identity.actionId); check(job.songId === identity.songId && nativeParentHash(job, identity.wireRequestSha256) === identity.immutableSha256, 'parent_identity_changed'); return true; },
      refreshExternalCarry: async () => { check(same(current(), p), 'policy_changed'); return standing(p, now()); } });
  }
  function bind(job) {
    const p = current(), result = bindingFor(p, job), carry = standing(p, now());
    check(BigInt(waveformAllocationMaximum(p)) + BigInt(carry.externalCarryNanoUsd) <= BigInt(ceiling(p)), 'complete_allocation_exceeds_budget');
    return result;
  }
  async function reserve({ job, prepared, requestBytes, sourceBytes, runtime, qualified, executionTemplate, slotToken }) {
    const p = assertBound(job), r = p.runtime, q = prepared.request;
    requireUuid(slotToken, 'slotToken');
    check(Buffer.isBuffer(requestBytes) && sha256Hex(requestBytes) === prepared.requestSha256 && same(JSON.parse(requestBytes), q), 'wire_bytes_changed');
    check(exact(q, ['schemaVersion', 'jobId', 'mode', 'source', 'sourceOriginal', 'style', 'lyrics', 'seed', 'narSteps']) && q.schemaVersion === 'serviceroad.waveform.request.v1' && q.jobId === job.id && q.mode === 'reconstruction' && same(q.sourceOriginal, { assetId: job.source.assetId, sha256: job.source.sha256, region: job.source.region }) && ['style', 'lyrics', 'seed', 'narSteps'].every(key => q[key] === job.request[key]), 'wire_request_changed');
    const range = job.request.sourceRegion;
    check(exact(q.source, ['path', 'sha256', 'region']) && q.source.path === 'input/source.wav' && Buffer.isBuffer(sourceBytes) && q.source.sha256 === sha256Hex(sourceBytes) && same(q.source.region, { startSample: 0, endSample: Math.round((range.endSample - range.startSample) * 48000 / range.sampleRateHz), sampleRateHz: 48000 }), 'wire_source_changed');
    check(runtime.jobResourceId === r.jobResourceId && runtime.imageDigest === r.imageDigest && runtime.engineSha256 === r.engineSha256 && runtime.runnerSha256 === r.runnerSha256 && qualified?.qualified === true && qualified.hardJobTimeoutSeconds === r.hardJobTimeoutSeconds && qualified.jobTemplateSha256 === r.jobTemplateSha256, 'runtime_not_covered');
    const expectedTemplate = normalizedTemplate(runtime.jobTemplate);
    check(hash(expectedTemplate) === r.jobTemplateSha256 && !expectedTemplate.containers[0].env.some(e => e.name.startsWith('WAVEFORM_REQUEST_') || e.name === 'WAVEFORM_OUTPUT_PREFIX'), 'execution_template_changed');
    expectedTemplate.containers[0].env.push({ name: 'WAVEFORM_REQUEST_BLOB', value: `waveform-jobs/v1/requests/${job.id}/request.json` }, { name: 'WAVEFORM_REQUEST_SHA256', value: prepared.requestSha256 }, { name: 'WAVEFORM_OUTPUT_PREFIX', value: `waveform-jobs/v1/outputs/${job.id}/` });
    check(same(normalizedTemplate(expectedTemplate), executionTemplate), 'execution_template_changed');
    const identity = { songId: job.songId, actionId: job.id, immutableSha256: nativeParentHash(job, prepared.requestSha256), stage: 'waveform_reconstruction', attemptId: 'native:1', requestSha256: job.requestHash, wireRequestSha256: prepared.requestSha256 };
    const money = await ledger(p), owner = randomUUID(), maximumNanoUsd = waveformAllocationMaximum(p);
    const admitted = await money.reserve({ identity, owner, maximumNanoUsd, ...standing(p, now()) });
    check(admitted.allowed, admitted.budget.reason);
    const body = { schemaVersion: 1, jobId: job.id, policySha256: hash(p), bindingSha256: job.financialBudget.bindingSha256, slotToken, executionTemplateSha256: hash(executionTemplate), reservation: admitted.reservation };
    const receipt = { ...body, receiptSha256: hash(body) };
    return { receipt, async beforeDispatch() {
      assertBound(job);
      const result = await money.markDispatched({ reservation: admitted.reservation, owner, wireRequestSha256: prepared.requestSha256 });
      check(result.dispatchAllowed, result.budget.reason);
      return result;
    } };
  }
  async function pendingJob() {
    // Stale snapshot blocks spending, not reconciliation of a pinned hold.
    const p = current(), state = await (await ledger(p)).read();
    return state.binding ? parent(p, state.binding.actionId, false) : null;
  }
  async function settle(job, receipt, release) {
    const p = bound(job), { receiptSha256, ...body } = receipt ?? {};
    check(receiptSha256 === hash(body) && receipt.jobId === job.id && receipt.policySha256 === hash(p) && receipt.bindingSha256 === job.financialBudget.bindingSha256, 'financial_receipt_changed');
    const identity = receipt.reservation?.identity, o = release?.owner, proof = release?.proof;
    check(identity?.actionId === job.id && identity.songId === job.songId && identity.immutableSha256 === nativeParentHash(job, identity.wireRequestSha256) && identity.requestSha256 === job.requestHash && identity.stage === 'waveform_reconstruction' && identity.attemptId === 'native:1' && receipt.reservation.maximumNanoUsd === waveformAllocationMaximum(p), 'financial_identity_changed');
    check(release?.schemaVersion === 1 && release.jobResourceId === p.runtime.jobResourceId.toLowerCase() && o?.lane === 'waveform' && o.jobId === job.id && o.token === receipt.slotToken && o.requestSha256 === identity.wireRequestSha256 && hash(o.executionTemplate) === receipt.executionTemplateSha256 && proof?.basis === 'exact_arm_terminal' && ['Succeeded', 'Failed', 'Stopped'].includes(proof.executionStatus) && /^[A-Za-z0-9_.()-]+$/.test(proof.executionName ?? '') && proof.executionId?.toLowerCase() === `${p.runtime.jobResourceId}/executions/${proof.executionName}`.toLowerCase() && proof.templateSha256 === receipt.executionTemplateSha256, 'allocation_terminal_unverified');
    const money = await ledger(p), found = await money.readReservation(identity);
    check(found.reservation, 'financial_reservation_missing');
    // Conservative accounting, NOT an invoice or inferred runtime charge. No
    // money is freed; duplicate exact proof is idempotent and conflicts fuse.
    return money.settle({ reservation: receipt.reservation, owner: receipt.reservation.owner, settledNanoUsd: receipt.reservation.maximumNanoUsd, evidenceSha256: hash({ receiptSha256, release, accounting: 'full_reviewed_allocation_maximum' }) });
  }
  return Object.freeze({ bind, assertBound, reserve, pendingJob, settle });
}
