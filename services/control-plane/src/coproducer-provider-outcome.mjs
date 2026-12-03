import { LUNA_RESPONSE_JSON_MAX_BYTES } from './provider-response-budget.mjs';
import { publicLunaRequestCapacity } from './model-request-budget.mjs';
import { sha256Hex, stableJson } from './domain.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const token = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
export const coproducerBudgetMessage = 'The planner reached its reasoning/output limit before completing a proposal. No proposal was applied and no recording was started.';
export const coproducerNotDispatchedMessage = 'Local planner connection setup failed before the request was sent. No proposal was created and no recording was started.';
const transportPhases = new Set(['request_preflight', 'capacity_inspection', 'admission_wait', 'deployment_verification', 'credential_refresh', 'request_retention', 'dispatcher_construction', 'request_setup', 'fetch', 'response_received']);
const preDispatchPhases = new Set(['request_preflight', 'capacity_inspection', 'admission_wait', 'deployment_verification', 'credential_refresh', 'request_retention', 'dispatcher_construction', 'request_setup']);

/** Keep bounded diagnostic identities, never arbitrary messages, stacks, URLs,
 * headers, request bodies or credentials. Cause tags are fixed known literals. */
export function coproducerTransportDiagnostics(error, { phase, fetchInvoked, fetchImplementation, dispatcherImplementation }) {
  const causes = [], seen = new Set();
  for (let current = error; current && typeof current === 'object' && causes.length < 4 && !seen.has(current); current = current.cause) {
    seen.add(current);
    causes.push({ name: token(current.name), code: token(current.code),
      ...(current.message === 'invalid onRequestStart method' ? { kind: 'invalid_on_request_start' } : {}) });
  }
  return { schemaVersion: 1, phase: transportPhases.has(phase) ? phase : 'unknown', fetchInvoked: fetchInvoked === true,
    fetchImplementation: fetchImplementation === 'package_undici' ? fetchImplementation : 'injected',
    dispatcherImplementation: dispatcherImplementation === 'package_undici' ? dispatcherImplementation : 'injected',
    nodeVersion: token(process.versions.node), bundledUndiciVersion: token(process.versions.undici), causes };
}

/** Public support metadata only. Never expose wire output, hidden reasoning,
 * prompt text, authorization, or arbitrary provider error properties. */
export function coproducerProviderDiagnostics(details) {
  if (!details || typeof details !== 'object') return null;
  const result = { attemptCount: 1, providerHttpStatus: count(details.providerHttpStatus),
    providerRequestId: token(details.providerRequestId), providerResponseId: token(details.providerResponseId),
    providerModel: token(details.providerModel), correlationId: token(details.correlationId) };
  if (token(details.admissionCause)) result.admissionCause = token(details.admissionCause);
  if (details.incompleteReason === 'max_output_tokens') result.incompleteReason = 'max_output_tokens';
  if (details.usage) result.usage = { status: token(details.usage.status), incompleteReason: token(details.usage.incompleteReason),
    inputTokens: count(details.usage.inputTokens), outputTokens: count(details.usage.outputTokens),
    reasoningTokens: count(details.usage.reasoningTokens), totalTokens: count(details.usage.totalTokens) };
  if (details.requested) result.requested = { deployment: token(details.requested.deployment),
    reasoningEffort: token(details.requested.reasoningEffort), maxOutputTokens: count(details.requested.maxOutputTokens),
    providerTimeoutMs: count(details.requested.providerTimeoutMs), store: details.requested.store === false ? false : null };
  const capacity = publicLunaRequestCapacity(details.requestCapacity ?? details.requested?.requestCapacity);
  if (capacity) result.requestCapacity = capacity;
  if (details.inputMetrics) result.inputMetrics = Object.fromEntries(Object.entries(details.inputMetrics)
    .filter(([key, value]) => /^[A-Za-z]+Bytes$/.test(key) && count(value) !== null));
  if (count(details.outputTextCharacters) !== null) result.outputTextCharacters = details.outputTextCharacters;
  const transport = details.transport;
  if (transport && transportPhases.has(transport.phase) && typeof transport.fetchInvoked === 'boolean') {
    result.transport = { phase: transport.phase, fetchInvoked: transport.fetchInvoked,
      errorName: token(transport.causes?.[0]?.name ?? transport.errorName), errorCode: token(transport.causes?.[0]?.code ?? transport.errorCode),
      causeName: token(transport.causes?.[1]?.name ?? transport.causeName), causeCode: token(transport.causes?.[1]?.code ?? transport.causeCode) };
  }
  return result;
}

export function isKnownCoproducerBudgetFailure(error) {
  return error?.code === 'coproducer_output_exhausted' && error.details?.providerHttpStatus === 200
    && error.details?.usage?.status === 'incomplete' && error.details?.incompleteReason === 'max_output_tokens';
}
export function isKnownCoproducerNotDispatchedFailure(error) {
  return ['coproducer_transport_not_dispatched','coproducer_admission_not_dispatched','coproducer_preflight_not_dispatched'].includes(error?.code) && error.details?.transport?.fetchInvoked === false
    && preDispatchPhases.has(error.details.transport.phase);
}

/** Only a retained terminal provider response proves that an exhausted request
 * cannot still publish an action. A timeout, generic 502, or error string does not.
 * The same read-only proof serves revision recovery and ordinary pending lists. */
export function retainedCoproducerBudgetFailure(records, request, { sourceDocumentSha256 = null } = {}) {
  if (request?.role !== 'user' || request.kind !== 'request' || request.context?.audioExecution !== true && !(request.context?.audioExecution === false && ['score_only','planning_only'].includes(request.context?.compositionExecution))) return null;
  const messages = [...new Map((records ?? []).map(item => [item.id.toLowerCase(), item])).values()];
  const linked = messages.filter(item => same(item.threadId, request.threadId) && same(item.context?.requestMessageId, request.id));
  if (linked.some(item => item.proposalId || item.context?.audioAction || item.context?.audioProviderResponse)) return null;
  const wires = linked.filter(item => item.role === 'assistant' && item.kind === 'notice' && item.context?.audioProviderWire);
  if (wires.length !== 1) return null;
  const wire = wires[0].context.audioProviderWire;
  if (wire.httpStatus !== 200 || wire.deployment !== 'serviceroad-coproducer-luna'
      || !same(wire.baseRevisionId, request.context.baseRevisionId)
      || !/^[a-f0-9]{64}$/.test(wire.sourceDocumentSha256 ?? '')
      || sourceDocumentSha256 && wire.sourceDocumentSha256 !== sourceDocumentSha256
      || typeof wire.rawText !== 'string' || Buffer.byteLength(wire.rawText, 'utf8') > LUNA_RESPONSE_JSON_MAX_BYTES) return null;
  let response;
  try { response = JSON.parse(wire.rawText); } catch { return null; }
  if (response?.status !== 'incomplete' || response.incomplete_details?.reason !== 'max_output_tokens' || !token(response.id)) return null;
  const rawUsage = response.usage;
  const requested = wire.requested ?? { deployment: wire.deployment, maxOutputTokens: response.max_output_tokens,
    reasoningEffort: response.reasoning?.effort, store: response.store };
  const outputTextCharacters = (Array.isArray(response.output) ? response.output : []).filter(item => item?.type === 'message')
    .flatMap(item => Array.isArray(item.content) ? item.content : []).filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .reduce((n, part) => n + part.text.length, 0);
  const details = coproducerProviderDiagnostics({ providerHttpStatus: 200, providerRequestId: wire.providerRequestId,
    providerResponseId: response.id, providerModel: response.model, correlationId: wire.correlationId,
    incompleteReason: 'max_output_tokens', requested, inputMetrics: wire.inputMetrics, outputTextCharacters,
    usage: { status: 'incomplete', incompleteReason: 'max_output_tokens', inputTokens: rawUsage?.input_tokens,
      outputTokens: rawUsage?.output_tokens, reasoningTokens: rawUsage?.output_tokens_details?.reasoning_tokens, totalTokens: rawUsage?.total_tokens } });
  return { kind: 'output_exhausted', evidenceSha256: sha256Hex(wire.rawText), requestMessageId: request.id.toLowerCase(),
    wireMessageId: wires[0].id.toLowerCase(), error: { code: 'coproducer_output_exhausted', message: coproducerBudgetMessage, details } };
}

/** A server-recorded execution phase is required. Historical errors with absent
 * phase/cause, fast failures, missing IDs and generic TypeErrors stay unknown. */
export function retainedCoproducerTerminalFailure(records, request, options = {}) {
  const budget = retainedCoproducerBudgetFailure(records, request, options);
  if (budget) return budget;
  if (request?.role !== 'user' || request.kind !== 'request' || request.context?.audioExecution !== true && !(request.context?.audioExecution === false && ['score_only','planning_only'].includes(request.context?.compositionExecution))) return null;
  const messages = [...new Map((records ?? []).map(item => [item.id.toLowerCase(), item])).values()];
  const linked = messages.filter(item => same(item.threadId, request.threadId) && same(item.context?.requestMessageId, request.id));
  if (linked.some(item => item.proposalId || item.context?.audioAction || item.context?.audioProviderResponse || item.context?.audioProviderWire)) return null;
  const failures = linked.filter(item => item.role === 'assistant' && item.kind === 'notice' && item.context?.audioProviderTransportFailure);
  if (failures.length !== 1) return null;
  const evidence = failures[0].context.audioProviderTransportFailure;
  if (evidence.schemaVersion !== 1 || !same(evidence.baseRevisionId, request.context.baseRevisionId)
      || !/^[a-f0-9]{64}$/.test(evidence.sourceDocumentSha256 ?? '')
      || options.sourceDocumentSha256 && evidence.sourceDocumentSha256 !== options.sourceDocumentSha256
      || evidence.diagnostics?.schemaVersion !== 1 || evidence.diagnostics.fetchInvoked !== false
      || !preDispatchPhases.has(evidence.diagnostics.phase) || !isKnownCoproducerNotDispatchedFailure(evidence.error)
      || evidence.error.details.transport.phase !== evidence.diagnostics.phase) return null;
  return { kind: 'not_dispatched', evidenceSha256: sha256Hex(stableJson(evidence)), requestMessageId: request.id.toLowerCase(),
    evidenceMessageId: failures[0].id.toLowerCase(), error: { code: 'coproducer_transport_not_dispatched',
      message: coproducerNotDispatchedMessage, details: coproducerProviderDiagnostics(evidence.error.details) } };
}
