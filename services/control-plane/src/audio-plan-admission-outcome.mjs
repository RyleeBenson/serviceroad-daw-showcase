import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const phases = new Set(['store_configuration', 'before_request_persistence', 'source_context', 'authority_compilation', 'parent_admission']);
const terminalPhases = new Set(['source_context', 'authority_compilation']);
const causes = new Set(['durable_namespace_unsupported', 'storage_configuration_invalid', 'store_contract_invalid', 'source_context_unavailable', 'authority_invalid', 'admission_unconfirmed', 'parent_absent_and_request_not_covered', 'local_setup_failed']);
const scoreOnlyNotDispatchedMessage = 'The editable score request stopped before composition began. This failed request is saved. Resolve its source or scope issue before deliberately submitting a new request.';
export const audioPlanNotDispatchedMessage = 'The audio Plan stopped before planning or recording began. This failed request is saved. After the service issue is resolved, you can deliberately submit a new request.';
const parentAbsentMessage = 'The saved audio Plan request was verified to have no admitted parent or provider work. It will not be retried. You can deliberately submit a fresh request after the service binding is corrected.';

/** Fixed diagnostic tags only: never log or return arbitrary exception text,
 * stack traces, URLs, headers, prompts, credentials or provider responses. */
export function audioPlanAdmissionDiagnostics(error, phase) {
  let cause = 'local_setup_failed';
  if (error?.message === 'Unsupported durable stage namespace.') cause = 'durable_namespace_unsupported';
  else if (error?.code === 'audio_plan_storage_configuration_invalid') cause = 'storage_configuration_invalid';
  else if (error?.code === 'audio_plan_store_contract_invalid') cause = 'store_contract_invalid';
  else if (error?.details?.admissionDiagnostics?.phase === 'store_configuration'
      && causes.has(error.details.admissionDiagnostics.cause)) cause = error.details.admissionDiagnostics.cause;
  else if (phase === 'source_context') cause = 'source_context_unavailable';
  else if (phase === 'authority_compilation') cause = 'authority_invalid';
  else if (phase === 'parent_admission') cause = 'admission_unconfirmed';
  return { schemaVersion: 1, phase: phases.has(phase) ? phase : 'store_configuration', cause };
}
export function logAudioPlanAdmissionFailure(diagnostics) {
  if (diagnostics?.schemaVersion === 1 && phases.has(diagnostics.phase) && causes.has(diagnostics.cause)) {
    process.stderr.write(`audio_plan_admission_failure phase=${diagnostics.phase} cause=${diagnostics.cause}\n`);
  }
}

/** Called only before parent admission has been attempted, never after a store
 * write, lost acknowledgement, provider request or reusable request lookup. */
export async function retainAudioPlanNotDispatched({ songId, started, request, phase, error, repository }) {
  if (!terminalPhases.has(phase) || started?.reused) throw error;
  const scoreOnly = started.message?.context?.audioExecution === false && started.message?.context?.compositionExecution === 'score_only';
  const terminalMessage = scoreOnly ? scoreOnlyNotDispatchedMessage : audioPlanNotDispatchedMessage;
  const diagnostics = audioPlanAdmissionDiagnostics(error, phase);
  logAudioPlanAdmissionFailure(diagnostics);
  const evidence = { schemaVersion: scoreOnly ? 2 : 1, ...(scoreOnly ? {executionIntent:'score_only'} : {}), phase, parentAdmissionAttempted: false, providerDispatched: false,
    baseRevisionId: request.baseRevisionId, requestSha256: hash(request),
    sourceDocumentSha256: hash(started.source.plan.currentRevision.document), diagnostics };
  const messageId = stableUuid(`audio-plan-admission-failure:${started.message.id.toLowerCase()}`);
  let saved;
  try {
    saved = await repository.recordCoproducerNotice({ songId, threadId: started.thread.id, messageId,
      content: terminalMessage,
      context: { conversationAudio: true, requestMessageId: started.message.id, audioPlanAdmissionFailure: evidence } });
  } catch {
    throw new HttpError(503, 'audio_plan_failure_evidence_unconfirmed', 'The saved audio request could not be reconciled with its failure record. Check saved progress before submitting another request.', { admissionDiagnostics: diagnostics });
  }
  const terminal = saved?.message && retainedAudioPlanAdmissionFailure([saved.message], started.message);
  if (!terminal || terminal.evidenceSha256 !== hash(evidence)) throw new HttpError(503, 'audio_plan_failure_evidence_unconfirmed', 'The saved audio request could not be reconciled with its failure record. Check saved progress before submitting another request.', { admissionDiagnostics: diagnostics });
  throw new HttpError(503, 'audio_plan_not_dispatched', terminalMessage,
    { terminal: true, terminalEvidenceSha256: terminal.evidenceSha256, admissionDiagnostics: diagnostics });
}

/** Used only after an explicit same-key owner reconciliation has atomically fenced
 * the deterministic parent key with a durable pre-admission rejection. This
 * records the observed outcome, not the cause of the original ambiguous 503. */
export async function retainAudioPlanParentAbsent({ songId, started, rejection, repository }) {
  const proof = rejection?.evidence;
  if (rejection?.kind !== 'audio_plan_pre_admission_rejection'
      || !proof || rejection.evidenceSha256 !== hash(proof)
      || proof?.reason !== 'parent_absent_and_request_not_covered'
      || !same(proof.songId, songId) || !same(proof.requestMessageId, started?.message?.id)
      || !same(proof.baseRevisionId, started.message.context?.baseRevisionId)
      || proof.requestSha256 !== started.message.context?.requestSha256
      || proof.requestKey !== started.message.context?.requestKey) {
    throw new HttpError(409, 'audio_plan_rejection_changed', 'The saved request does not match its durable pre-admission rejection.');
  }
  const diagnostics = { schemaVersion: 1, phase: 'parent_admission', cause: 'parent_absent_and_request_not_covered' };
  const evidence = { schemaVersion: 3, phase: 'parent_reconciliation', priorParentAdmissionAttempted: null,
    reconciliationFencedParent: true, parentPersisted: false, providerDispatched: false, requestMessageId: proof.requestMessageId,
    actionId: proof.actionId, baseRevisionId: proof.baseRevisionId, requestSha256: proof.requestSha256,
    policyTaskId: proof.policyTaskId, policySha256: proof.policySha256,
    rejectionSha256: hash(rejection), diagnostics };
  const messageId = stableUuid(`audio-plan-parent-absent:${started.message.id.toLowerCase()}`);
  let saved;
  try {
    saved = await repository.recordCoproducerNotice({ songId, threadId: started.message.threadId, messageId,
      content: parentAbsentMessage,
      context: { conversationAudio: true, requestMessageId: started.message.id, audioPlanAdmissionFailure: evidence } });
  } catch {
    throw new HttpError(503, 'audio_plan_failure_evidence_unconfirmed', 'The saved request could not be reconciled with its verified pre-admission rejection. Recover the same saved request again; no provider work will repeat.', { admissionDiagnostics: diagnostics });
  }
  const terminal = saved?.message && retainedAudioPlanAdmissionFailure([saved.message], started.message);
  if (!terminal || terminal.evidenceSha256 !== hash(evidence)) {
    throw new HttpError(503, 'audio_plan_failure_evidence_unconfirmed', 'The saved request rejection notice could not be confirmed. Recover the same saved request again; no provider work will repeat.', { admissionDiagnostics: diagnostics });
  }
  logAudioPlanAdmissionFailure(diagnostics);
  throw new HttpError(503, 'audio_plan_not_dispatched', parentAbsentMessage,
    { terminal: true, terminalEvidenceSha256: terminal.evidenceSha256, admissionDiagnostics: diagnostics });
}

/** Positive, same-request server evidence is mandatory. An absent parent, a
 * fast 500, historical error prose or missing provider IDs never prove this. */
export function retainedAudioPlanAdmissionFailure(records, request) {
  if (request?.role !== 'user' || request.kind !== 'request' || request.context?.audioExecution !== true && !(request.context?.audioExecution === false && request.context?.compositionExecution === 'score_only')) return null;
  const linked = (records ?? []).filter(item => same(item.threadId, request.threadId) && same(item.context?.requestMessageId, request.id));
  if (linked.some(item => item.proposalId || item.context?.audioAction || item.context?.audioProviderResponse || item.context?.audioProviderWire || item.context?.audioProviderTransportFailure)) return null;
  const failures = linked.filter(item => item.role === 'assistant' && item.kind === 'notice' && item.context?.audioPlanAdmissionFailure);
  if (failures.length !== 1) return null;
  const evidence = failures[0].context.audioPlanAdmissionFailure;
  const scoreOnly = request.context?.audioExecution === false && request.context?.compositionExecution === 'score_only';
  if (evidence?.schemaVersion === 3) {
    if (scoreOnly || !same(failures[0].id, stableUuid(`audio-plan-parent-absent:${request.id.toLowerCase()}`))
        || failures[0].content !== parentAbsentMessage
        || evidence.phase !== 'parent_reconciliation' || evidence.priorParentAdmissionAttempted !== null
        || evidence.reconciliationFencedParent !== true
        || evidence.parentPersisted !== false || evidence.providerDispatched !== false
        || !same(evidence.requestMessageId, request.id)
        || !same(evidence.actionId, stableUuid(`conversation-audio-action:${request.id.toLowerCase()}`))
        || !same(evidence.baseRevisionId, request.context.baseRevisionId)
        || !/^[a-f0-9]{64}$/.test(evidence.requestSha256 ?? '')
        || evidence.requestSha256 !== request.context.requestSha256
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(evidence.policyTaskId ?? '')
        || !/^[a-f0-9]{64}$/.test(evidence.policySha256 ?? '')
        || !/^[a-f0-9]{64}$/.test(evidence.rejectionSha256 ?? '')
        || evidence.diagnostics?.schemaVersion !== 1 || evidence.diagnostics.phase !== 'parent_admission'
        || evidence.diagnostics.cause !== 'parent_absent_and_request_not_covered') return null;
    return { kind: 'audio_plan_not_dispatched', requestMessageId: request.id.toLowerCase(),
      evidenceMessageId: failures[0].id.toLowerCase(), evidenceSha256: hash(evidence),
      error: { code: 'audio_plan_not_dispatched', message: parentAbsentMessage,
        details: { admissionDiagnostics: evidence.diagnostics } } };
  }
  if (!same(failures[0].id, stableUuid(`audio-plan-admission-failure:${request.id.toLowerCase()}`))) return null;
  if ((scoreOnly ? evidence.schemaVersion !== 2 || evidence.executionIntent !== 'score_only' : evidence.schemaVersion !== 1) || !terminalPhases.has(evidence.phase)
      || evidence.parentAdmissionAttempted !== false || evidence.providerDispatched !== false
      || !same(evidence.baseRevisionId, request.context.baseRevisionId)
      || !/^[a-f0-9]{64}$/.test(evidence.requestSha256 ?? '') || evidence.requestSha256 !== request.context.requestSha256
      || !/^[a-f0-9]{64}$/.test(evidence.sourceDocumentSha256 ?? '')
      || evidence.diagnostics?.schemaVersion !== 1 || evidence.diagnostics.phase !== evidence.phase
      || !causes.has(evidence.diagnostics.cause)) return null;
  return { kind: 'audio_plan_not_dispatched', requestMessageId: request.id.toLowerCase(), evidenceMessageId: failures[0].id.toLowerCase(),
    evidenceSha256: hash(evidence), error: { code: 'audio_plan_not_dispatched', message: scoreOnly ? scoreOnlyNotDispatchedMessage : audioPlanNotDispatchedMessage,
      details: { admissionDiagnostics: evidence.diagnostics } } };
}
