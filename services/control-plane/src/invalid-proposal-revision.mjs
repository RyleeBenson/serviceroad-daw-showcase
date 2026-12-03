import { randomUUID } from 'node:crypto';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateCoproducerRequest } from './coproducer.mjs';
import { retainedCoproducerTerminalFailure, isKnownCoproducerBudgetFailure, isKnownCoproducerNotDispatchedFailure, coproducerProviderDiagnostics } from './coproducer-provider-outcome.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const processIdentity = randomUUID(), active = new Map();
let configured;
const storeFor = () => configured ??= createProductionStageStore({ production: true, storageAccount: config.storageAccount,
  storageContainer: config.storageContainer, credential: azureCredential(), namespace: 'invalid-proposal-revisions' });
const route = /^\/v1\/songs\/([^/]+)\/coproducer\/invalid-proposals\/([^/]+)\/revision(?:\/attempts\/([12]))?$/;

function retainedFailure(songId, history, failureMessageId) {
  const notice = history?.messages?.find(item => same(item.id, failureMessageId)), failure = notice?.context?.failure;
  const request = history?.messages?.find(item => same(item.id, failure?.messageId));
  const retained = history?.messages?.find(item => same(item.context?.requestMessageId, request?.id) && item.context?.audioProviderResponse);
  const response = retained?.context?.audioProviderResponse;
  if (!same(history?.thread?.songId, songId) || notice?.role !== 'assistant' || notice.kind !== 'notice'
      || request?.role !== 'user' || request.kind !== 'request' || !same(request.threadId, notice.threadId)
      || failure?.stage !== 'proposal_validation' || request.context?.audioExecution !== true
      || typeof request.context?.requestKey !== 'string' || request.context.requestKey.startsWith('invalid-proposal-revision:')
      || !response?.source?.plan?.currentRevision || !failure.sourceBinding
      || !same(request.context.baseRevisionId, failure.baseRevisionId)
      || !same(response.source.plan.currentRevision.id, failure.baseRevisionId)
      || hash(response.structuredProposal) !== hash(failure.structuredProposal)
      || hash(response.source.plan.currentRevision.document) !== failure.sourceBinding.sourceDocumentSha256
      || hash(response.source.context) !== failure.sourceBinding.contextSha256
      || hash(failure.sourceBinding.materials) !== failure.sourceBinding.materialsSha256)
    throw new HttpError(409, 'invalid_proposal_revision_unavailable', 'This saved failure does not contain a complete original request, response and source binding for a new planner revision.');
  const responseSha256 = hash(failure.structuredProposal), sourceDocumentSha256 = failure.sourceBinding.sourceDocumentSha256;
  const binding = { songId: songId.toLowerCase(), failureMessageId: notice.id.toLowerCase(), requestMessageId: request.id.toLowerCase(),
    baseRevisionId: failure.baseRevisionId.toLowerCase(), sourceDocumentSha256, responseSha256 };
  const revisionId = stableUuid(`invalid-proposal-revision:${hash(binding)}`);
  return { notice, failure, request, response, binding, revisionId, rootRevisionId: revisionId, attemptNumber: 1 };
}
const successorId = root => stableUuid(`invalid-proposal-revision:${root.rootRevisionId}:attempt:2`);
function successorSelection(root, predecessor) {
  const proof = predecessor?.value?.terminalOutcome;
  if (predecessor?.value?.status !== 'blocked' || proof?.kind !== 'output_exhausted'
      || !/^[a-f0-9]{64}$/.test(proof.evidenceSha256 ?? '') || !same(predecessor.value.revisionId, root.rootRevisionId)) return null;
  return { ...root, attemptNumber: 2, revisionId: successorId(root), binding: { ...root.binding, attemptNumber: 2,
    priorRevisionId: root.rootRevisionId, terminalEvidenceSha256: proof.evidenceSha256 } };
}
const statusUrl = selected => `/control/v1/songs/${selected.binding.songId}/coproducer/invalid-proposals/${selected.binding.failureMessageId}/revision/attempts/${selected.attemptNumber}`;
function machineFindings(selected) {
  const operations = selected.failure.structuredProposal?.operations ?? [], draft = operations.find(item => item.type === 'draft_song_composition');
  const findings = [{ code: selected.failure.validationError?.code ?? 'proposal_validation', message: selected.failure.validationError?.message ?? 'The saved proposal did not validate.' }];
  if (draft) {
    const total = (draft.sections ?? []).reduce((n,s) => n + (Number.isSafeInteger(s.barCount) ? s.barCount : 0), 0);
    findings.push({ code: 'draft_contract', message: 'draft_song_composition must be the only operation. Use 2–4 sections of 1–8 bars each, totaling 8–16 bars. Track and harmony events must stay inside that declared extent. A desired section longer than 8 bars requires a deliberate supported subdivision, never a misleading barCount.' });
    if (operations.length !== 1) findings.push({ code: 'draft_operation_exclusivity', count: operations.length });
    const roleNames = new Set((draft.tracks ?? []).map(t => String(t.role).trim().toLowerCase()));
    for (const [index,section] of (draft.sections ?? []).entries()) {
      const unmatched = (section.roles ?? []).filter(role => String(role).trim().toLowerCase() !== 'harmony' && !roleNames.has(String(role).trim().toLowerCase()));
      if (unmatched.length) findings.push({ code: 'section_roles_without_matching_tracks', sectionIndex: index, roles: unmatched });
    }
    for (const track of draft.tracks ?? []) {
      const outside = (track.events ?? []).filter(e => e.bar < 1 || e.bar > total);
      if (outside.length) findings.push({ code: 'events_outside_declared_sections', trackId: track.id, declaredBars: total, count: outside.length });
      const events = [...(track.events ?? [])].sort((a,b) => a.bar - b.bar || a.start16th - b.start16th);
      let end = -1, bar = null;
      for (const e of events) {
        if (bar !== e.bar) { bar = e.bar; end = -1; }
        if (e.start16th < end) { findings.push({ code: 'monophonic_track_overlap', trackId: track.id, bar, start16th: e.start16th }); break; }
        end = e.start16th + e.duration16ths;
      }
    }
  }
  for (const op of operations) if (op.type === 'set_field' && op.target?.kind === 'plan' && op.field !== 'notes')
    findings.push({ code: 'unsupported_plan_field', field: op.field, message: 'Only notes is a writable plan-level set_field. Initial composition must still be the only operation.' });
  return findings;
}
function revisionRequest(selected) {
  const context = selected.response.source.context;
  const request = { baseRevisionId: selected.binding.baseRevisionId, message: selected.request.content, mode: 'conversation', executeAudio: true,
    context: { kind: context.kind, id: context.id }, materials: selected.failure.sourceBinding.materials,
    ...(selected.request.context.audioIntent ? { audioIntent: selected.request.context.audioIntent } : {}),
    ...(selected.request.context.planOccurrenceId ? { planOccurrenceId: selected.request.context.planOccurrenceId } : {}) };
  if (context.rationalSelection) request.context.rationalSelection = context.rationalSelection;
  if (context.compositionSelection) request.context.compositionSelection = context.compositionSelection;
  if (context.evaluationId) request.context.evaluationId = context.evaluationId;
  return validateCoproducerRequest(request);
}

/** The planner result is committed to Song history before this small dispatch
 * journal is completed. Recover that already-saved result after a process exit
 * or lost journal acknowledgement. This is observation only: no journal write,
 * proposal compilation, Apply, provider call or audio execution occurs here.
 * A response alone is insufficient; its validated action/proposal (or exact
 * validation failure) must also be durably present under the same request. */
async function reconcileSavedRevision(selected, record, history) {
  const saved = record?.value;
  if (!saved || !['running', 'outcome_unknown', 'blocked'].includes(saved.status)) return record;
  if (saved.bindingSha256 !== hash(selected.binding) || saved.revisionId !== selected.revisionId)
    throw new HttpError(409, 'invalid_proposal_revision_conflict', 'The stored revision belongs to different retained input.');
  const key = `invalid-proposal-revision:${selected.revisionId}`;
  const messages = [...new Map((history?.messages ?? []).map(item => [item.id.toLowerCase(), item])).values()];
  const requests = messages.filter(item => item.role === 'user' && item.kind === 'request' && item.context?.requestKey === key);
  if (requests.length !== 1) return record;
  const request = requests[0];
  if (!same(request.threadId, selected.request.threadId) || !same(request.context.baseRevisionId, selected.binding.baseRevisionId)
      || request.context.audioExecution !== true || request.content !== selected.request.content
      || request.context.requestSha256 !== hash(revisionRequest(selected))) return record;
  const terminal = retainedCoproducerTerminalFailure(messages, request, { sourceDocumentSha256: selected.binding.sourceDocumentSha256 });
  if (terminal) return { ...record, value: { ...saved, status: 'blocked', result: null,
    revisionRequestMessageId: request.id, terminalOutcome: terminal, error: terminal.error,
    reconciliation: { kind: 'read_only_terminal_provider_response', requestMessageId: request.id,
      responseSha256: terminal.evidenceSha256 } } };
  const linked = messages.filter(item => same(item.context?.requestMessageId, request.id) && same(item.threadId, request.threadId));
  const genericOutcome = linked.find(item => item.context?.coproducerProposalOutcome?.version === 1
    && ['failed', 'superseded', 'not_dispatched'].includes(item.context.coproducerProposalOutcome.status))?.context?.coproducerProposalOutcome;
  if (genericOutcome) return { ...record, value: { ...saved, status: 'blocked', result: null,
    revisionRequestMessageId: request.id, error: genericOutcome.error ?? { code: 'coproducer_failed', message: 'The retained planner correction could not be completed.' } } };
  const responses = linked.filter(item => item.context?.audioProviderResponse);
  if (responses.length !== 1) return record;
  const response = responses[0].context.audioProviderResponse;
  if (!response.structuredProposal || !same(response.source?.plan?.currentRevision?.id, selected.binding.baseRevisionId)
      || hash(response.source.plan.currentRevision.document) !== selected.binding.sourceDocumentSha256) return record;
  const actions = linked.filter(item => item.role === 'assistant' && item.kind === 'notice'
    && item.context?.conversationAudio === true && item.context.audioAction);
  const replies = linked.filter(item => item.role === 'assistant' && item.kind === 'proposal' && item.proposalId);
  let result, failure;
  if (actions.length === 1 && !replies.length) {
    const notice = actions[0], action = notice.context.audioAction;
    if (!same(action.id, stableUuid(`conversation-audio-action:${action.requestMessageId}`)) || !same(action.songId, selected.binding.songId)
        || !same(action.requestMessageId, request.id) || action.idempotencyKey !== key
        || !same(action.baseRevisionId, selected.binding.baseRevisionId) || action.sourceDocumentSha256 !== selected.binding.sourceDocumentSha256) return record;
    const { publicConversationAudioAction } = await import('./conversation-audio-api.mjs');
    // This server-owned notice is written only after proposal compilation and
    // mixed-graph persistence. It proves correction completion, not audio
    // completion. Return its original saved state; the normal action observer
    // separately reconciles current child progress with authenticated ownership.
    const visibleAction = publicConversationAudioAction(action);
    result = { thread: history.thread, messages: [request, notice], proposal: null, action: visibleAction, reused: true };
  } else if (replies.length === 1 && !actions.length) {
    const reply = replies[0], proposal = history.proposals?.find(item => same(item.id, reply.proposalId));
    if (!proposal || !same(proposal.songId, selected.binding.songId) || !same(proposal.threadId, request.threadId)
        || !same(proposal.baseRevisionId, selected.binding.baseRevisionId)
        || hash(proposal.beforeDocument) !== selected.binding.sourceDocumentSha256) return record;
    result = { thread: history.thread, messages: [request, reply], proposal, reused: true };
  } else if (!actions.length && !replies.length) {
    const failures = messages.filter(item => item.role === 'assistant' && item.kind === 'notice'
      && same(item.threadId, request.threadId) && same(item.context?.failure?.messageId, request.id)
      && item.context.failure.stage === 'proposal_validation');
    const evidence = failures[0]?.context.failure;
    if (failures.length !== 1 || !same(evidence.baseRevisionId, selected.binding.baseRevisionId)
        || evidence.sourceBinding?.sourceDocumentSha256 !== selected.binding.sourceDocumentSha256
        || hash(evidence.structuredProposal) !== hash(response.structuredProposal)) return record;
    failure = { code: evidence.validationError?.code ?? 'coproducer_invalid_proposal',
      message: evidence.validationError?.message ?? 'The corrected proposal did not pass the unchanged Song validation contract.' };
  } else return record;
  const value = { ...saved, status: result ? 'completed' : 'blocked', result: result ?? null,
    revisionRequestMessageId: request.id, correctedResponse: response.structuredProposal,
    reconciliation: { kind: 'read_only_saved_song_result', requestMessageId: request.id,
      responseSha256: hash(response.structuredProposal) } };
  delete value.error;
  if (failure) value.error = failure;
  return { ...record, value };
}
function visible(selected, record, plan, next = null) {
  if (record && (record.value.bindingSha256 !== hash(selected.binding) || record.value.revisionId !== selected.revisionId))
    throw new HttpError(409, 'invalid_proposal_revision_conflict', 'The stored revision belongs to different retained input.');
  const saved = record?.value;
  const current = same(plan?.currentRevision?.id, selected.binding.baseRevisionId)
    && hash(plan.currentRevision.document) === selected.binding.sourceDocumentSha256;
  const status = saved ? saved.status === 'running' && Date.now() > Date.parse(saved.deadline) ? 'outcome_unknown' : saved.status : current ? 'available' : 'blocked';
  const canStartNextAttempt = Boolean(next && selected.attemptNumber === 1 && status === 'blocked' && current);
  return { ...selected.binding, revisionId: selected.revisionId, attemptNumber: selected.attemptNumber, maxAttempts: 2,
    status, canRevise: selected.attemptNumber === 1 && !saved && current, canStartNextAttempt,
    statusUrl: statusUrl(selected),
    ...(selected.attemptNumber === 1 && saved?.terminalOutcome ? { terminalEvidenceSha256: saved.terminalOutcome.evidenceSha256 } : {}),
    ...(saved?.terminalOutcome ? { outcomeEvidenceSha256: saved.terminalOutcome.evidenceSha256 } : {}),
    ...(next ? { nextAttempt: { attemptNumber: 2, revisionId: next.revisionId, priorRevisionId: selected.revisionId,
      terminalEvidenceSha256: next.binding.terminalEvidenceSha256, statusUrl: statusUrl(next) } } : {}),
    ...(saved?.result ? { result: saved.result } : {}), ...(saved?.error ? {error:saved.error} : {}),
    ...(status === 'available' ? { blocker: 'The planner returned an invalid proposal. Revise asks it once to correct the retained response using validation evidence; saved-result recovery does not call the planner.' }
      : status === 'outcome_unknown' ? { blocker: 'This revision stopped reporting before its result was confirmed. The original attempt and responses remain saved; another planner call will not be started.' }
      : !current && !saved ? { blocker: 'The Song changed since this failed proposal. This revision cannot silently rebase it.' }
      : saved?.error ? {blocker:saved.error.message} : {}) };
}
async function readAttempts(root, history, store) {
  const first = await reconcileSavedRevision(root, await store.readVersioned(root.binding.songId, root.revisionId), history);
  const next = successorSelection(root, first);
  const second = await store.readVersioned(root.binding.songId, successorId(root));
  if (second && !next) throw new HttpError(409, 'invalid_proposal_revision_evidence_unavailable', 'The second correction is retained, but its original terminal evidence could not be verified. Nothing was repeated.');
  return { first, next, second: second ? await reconcileSavedRevision(next, second, history) : null };
}
export async function listInvalidProposalRevisions({ songId, history, plan, records = [] }, {store = storeFor()} = {}) {
  history = history ? { ...history, messages: [...history.messages, ...records.filter(item => item.context?.audioProviderResponse || item.context?.audioProviderWire || item.context?.audioProviderTransportFailure)] } : history;
  const entries = [];
  for (const notice of history?.messages ?? []) {
    if (notice.context?.failure?.stage !== 'proposal_validation') continue;
    let selected;
    try { selected = retainedFailure(songId, history, notice.id); } catch (error) { if (error.code === 'invalid_proposal_revision_unavailable') continue; throw error; }
    const attempts = await readAttempts(selected, history, store);
    entries.push(attempts.second ? visible(attempts.next, attempts.second, plan) : visible(selected, attempts.first, plan, attempts.next));
  }
  return entries;
}
export async function dispatchInvalidProposalRevision({ method, pathname, body }, repository, { run, store = storeFor(), assertAdmission = () => {} } = {}) {
  const match = pathname.match(route);
  if (!match) return null;
  if (!['GET','POST'].includes(method)) return null;
  const songId = requireUuid(match[1], 'songId'), failureId = requireUuid(match[2], 'failureMessageId');
  if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  const publicHistory = await repository.getCoproducerHistory(songId), plan = await repository.getSongPlan(songId);
  const records = await repository.listConversationAudioRecords(songId);
  const history = publicHistory ? { ...publicHistory, messages: [...publicHistory.messages, ...records.filter(item => item.context?.audioProviderResponse || item.context?.audioProviderWire || item.context?.audioProviderTransportFailure)] } : publicHistory;
  const root = retainedFailure(songId, history, failureId), attempts = await readAttempts(root, history, store);
  // Legacy POST addresses only the original attempt. Base GET discovers the
  // latest saved attempt; exact attempt URLs never switch a reconnecting client.
  const attemptNumber = match[3] ? Number(match[3]) : method === 'POST' ? 1 : attempts.second ? 2 : 1;
  const selected = attemptNumber === 2 ? attempts.next : root;
  if (!selected) throw new HttpError(409, 'invalid_proposal_revision_retry_unavailable', 'A second correction requires the exact terminal output-limit evidence from the first attempt. Unknown outcomes cannot be retried.');
  const prior = attemptNumber === 2 ? attempts.second : attempts.first;
  const next = attemptNumber === 1 && !attempts.second ? attempts.next : null;
  if (method === 'GET') return { status: 200, body: { revision: visible(selected, prior, plan, next) } };
  const fields = attemptNumber === 2 ? 'baseRevisionId,priorRevisionId,responseSha256,sourceDocumentSha256,terminalEvidenceSha256' : 'baseRevisionId,responseSha256,sourceDocumentSha256';
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== fields
      || !same(body.baseRevisionId, selected.binding.baseRevisionId) || body.responseSha256 !== selected.binding.responseSha256
      || body.sourceDocumentSha256 !== selected.binding.sourceDocumentSha256
      || attemptNumber === 2 && (!same(body.priorRevisionId, selected.binding.priorRevisionId)
        || body.terminalEvidenceSha256 !== selected.binding.terminalEvidenceSha256))
    throw new HttpError(409, 'invalid_proposal_revision_changed', 'Revision requires the exact saved failure response, original Song revision and source hash.');
  if (prior) return { status: 200, body: { revision: visible(selected, prior, plan, next) } };
  const mayAdmit = attemptNumber === 2 ? visible(root, attempts.first, plan, attempts.next).canStartNextAttempt : visible(selected, null, plan).canRevise;
  if (!mayAdmit) throw new HttpError(409, 'stale_plan_revision', 'The Song or terminal evidence changed after this failed proposal; it was not rebased or sent to the planner.');
  assertAdmission();
  const createdAt = new Date(), state = { schemaVersion: 1, ...selected.binding, revisionId: selected.revisionId, attemptNumber,
    bindingSha256: hash(selected.binding), processIdentity, status: 'running', createdAt: createdAt.toISOString(),
    deadline: new Date(createdAt.getTime() + 16 * 60 * 1000).toISOString(), originalRequest: selected.request,
    originalResponse: selected.failure.structuredProposal, machineFindings: machineFindings(selected), result: null };
  if (!await store.compareAndSwap(songId, selected.revisionId, null, state)) return { status: 200,
    body: { revision: visible(selected, await store.readVersioned(songId, selected.revisionId), plan) } };
  const retained = await store.readVersioned(songId, selected.revisionId);
  if (!retained || retained.value.bindingSha256 !== state.bindingSha256 || retained.value.processIdentity !== processIdentity)
    throw new HttpError(409, 'invalid_proposal_revision_unconfirmed', 'Revision admission readback failed. No planner work was started.');
  // Exactly one durable CAS winner owns this attempt. Only a separate explicit
  // successor POST can admit attempt 2 after verified terminal budget exhaustion.
  // GET and repeated POST never repeat either planner call.
  const work = Promise.resolve().then(async () => {
    const current = await repository.getSongPlan(songId);
    if (!same(current?.currentRevision?.id, state.baseRevisionId) || hash(current.currentRevision.document) !== state.sourceDocumentSha256)
      throw new HttpError(409, 'stale_plan_revision', 'The Song changed before the planner revision began.');
    const request = revisionRequest(selected);
    const revisionContext = { ...selected.binding, revisionId: selected.revisionId, attemptNumber, originalProposal: state.originalResponse,
      validationFindings: state.machineFindings, initialComposition: state.originalResponse.operations?.some(o => o.type === 'draft_song_composition') === true,
      instruction: 'The user explicitly requested one planner revision of this invalid proposal. Preserve their original goal, supplied lyrics and protected recordings. Make musical corrections yourself; do not claim the prior invalid data was valid. Return a complete corrected proposal through the unchanged compiler contract. Retain explicit audio-conditioning limitations.' };
    return run({ songId, request, idempotencyKey: `invalid-proposal-revision:${selected.revisionId}`, revisionContext });
  }).then(result => result.body?.proposalRequest ? ({ status: 'running', result: null, proposalRequest: result.body.proposalRequest }) : ({ status: 'completed', result: result.body })).catch(error => ({
    status: isKnownCoproducerBudgetFailure(error) || isKnownCoproducerNotDispatchedFailure(error) || error?.status >= 400 && error.status < 500 && error.status !== 408 ? 'blocked' : 'outcome_unknown',
    error: { code: error.code ?? 'invalid_proposal_revision_unconfirmed', message: String(error.message).slice(0, 2000),
      ...(error.details ? { details: coproducerProviderDiagnostics(error.details) } : {}) }
  })).then(async outcome => {
    const current = await store.readVersioned(songId, selected.revisionId);
    if (!current || current.value.processIdentity !== processIdentity || current.value.bindingSha256 !== state.bindingSha256 || current.value.status !== 'running') throw new Error('Revision publication lost its original admission.');
    const revisionRecords = await repository.listConversationAudioRecords(songId);
    const revisedRequest = revisionRecords.find(item => item.role === 'user' && item.context?.requestKey === `invalid-proposal-revision:${selected.revisionId}`);
    const revisedResponse = revisionRecords.find(item => same(item.context?.requestMessageId, revisedRequest?.id) && item.context?.audioProviderResponse);
    const terminal = retainedCoproducerTerminalFailure(revisionRecords, revisedRequest, { sourceDocumentSha256: state.sourceDocumentSha256 });
    const next = { ...current.value, ...outcome, revisionRequestMessageId: revisedRequest?.id ?? null,
      ...(terminal ? { status: 'blocked', result: null, terminalOutcome: terminal, error: terminal.error } : {}),
      correctedResponse: revisedResponse?.context.audioProviderResponse.structuredProposal ?? null, ...(outcome.status !== 'running' ? { completedAt: new Date().toISOString() } : {}) };
    if (!await store.compareAndSwap(songId, selected.revisionId, current.etag, next)) throw new Error('Revision result save was not confirmed.');
    const saved = await store.readVersioned(songId, selected.revisionId);
    if (!saved || hash(saved.value) !== hash(next)) throw new Error('Revision result readback differs from its saved outcome.');
  }).finally(() => active.delete(selected.revisionId));
  active.set(selected.revisionId, work);
  work.catch(() => process.stderr.write('invalid_proposal_revision_retention_unconfirmed=1\n'));
  return { status: 202, body: { revision: visible(selected, retained, plan) } };
}
