import { randomUUID } from 'node:crypto';
import { config } from './config.mjs';
import { HttpError, stableUuid, sha256Hex, stableJson, requireUuid } from './domain.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { invokeFoundryCoproducer, decodeRetainedCoproducerResponse } from './coproducer.mjs';
import { configuredCoproducerProposalStore, coproducerProposalHash } from './coproducer-proposal-store.mjs';
import { replayConversationAudioRequest, executeConversationAudioAction } from './conversation-audio-api.mjs';

const terminal = new Set(['succeeded', 'failed', 'superseded', 'outcome_unknown', 'not_dispatched']);
const storeFor = options => options.coproducerProposalStore ?? configuredCoproducerProposalStore();
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const failure = error => ({ code: String(error?.code || 'coproducer_unavailable').slice(0, 160),
  message: String(error?.message || 'The saved planner request could not be completed.').slice(0, 2000),
  ...(error?.details ? { details: error.details } : {}),
  ...(error?.privateTransportDiagnostics ? { transport: error.privateTransportDiagnostics } : {}) });
function statusOf(record) {
  return { version: 1, id: record.requestMessageId, songId: record.songId, baseRevisionId: record.immutable.input.baseRevisionId,
    idempotencyKey: record.immutable.idempotencyKey ?? null, status: record.phase, terminal: terminal.has(record.phase), pollAfterMs: 3000,
    providerDispatched: Boolean(record.attempts.generic?.dispatchedAt),
    statusUrl: `/control/v1/songs/${record.songId}/coproducer/proposal-requests/${record.requestMessageId}`,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
    ...(record.error ? { error: { code: record.error.code, message: record.error.message } } : {}) };
}
async function admissionNotice(record, repository) {
  const { started } = record.immutable;
  const notice = await repository.recordCoproducerNotice({ songId: record.songId, threadId: started.thread.id,
    messageId: stableUuid(`coproducer-proposal-admission:${record.requestMessageId}`),
    content: 'Your request is saved. Luna is preparing its proposal in the background; you can reopen this Song to follow its progress.',
    context: { requestMessageId: started.message.id, coproducerProposalAdmission: { version: 1,
      requestMessageId: record.requestMessageId, journalId: record.id, immutableSha256: record.immutableSha256 } } });
  if (!notice) throw new HttpError(409, 'coproducer_request_unavailable', 'The saved conversation is unavailable. No request was repeated.');
  return notice;
}
async function outcomeNotice(record, repository) {
  if (!terminal.has(record.phase)) return;
  // Preserve the established private SQL proof shape for explicit historical
  // invalid-proposal correction. The Blob journal remains execution authority.
  const attempt = record.attempts.generic;
  if (record.phase !== 'succeeded' && attempt?.wire) await repository.recordCoproducerNotice({ songId: record.songId,
    threadId: record.immutable.started.thread.id, messageId: stableUuid(`conversation-provider-wire:${record.immutable.started.message.id}`),
    content: 'The provider response evidence is retained for this request.', context: { conversationAudio: true,
      requestMessageId: record.immutable.started.message.id, audioProviderWire: { ...attempt.wire,
        baseRevisionId: record.immutable.input.baseRevisionId, sourceDocumentSha256: coproducerProposalHash(record.immutable.started.source.plan.currentRevision.document) } } });
  if (record.phase === 'not_dispatched' && attempt?.failure?.transport) await repository.recordCoproducerNotice({ songId: record.songId,
    threadId: record.immutable.started.thread.id, messageId: stableUuid(`conversation-provider-transport:${record.requestMessageId}`),
    content: 'Private planner transport diagnostics are retained for this request.', context: { conversationAudio: true,
      requestMessageId: record.immutable.started.message.id, audioProviderTransportFailure: { schemaVersion: 1,
        baseRevisionId: record.immutable.input.baseRevisionId, sourceDocumentSha256: coproducerProposalHash(record.immutable.started.source.plan.currentRevision.document),
        error: { code: attempt.failure.code, message: attempt.failure.message, details: attempt.failure.details }, diagnostics: attempt.failure.transport } } });
  await repository.recordCoproducerNotice({ songId: record.songId, threadId: record.immutable.started.thread.id,
    messageId: stableUuid(`coproducer-proposal-outcome:${record.requestMessageId}:${coproducerProposalHash({ phase: record.phase, error: record.error ?? null, publication: record.publication ?? null })}`),
    content: record.phase === 'succeeded' ? 'The saved planner response has been processed.'
      : record.error?.message ?? 'The planner outcome is unconfirmed. Its saved request was not repeated.',
    context: { requestMessageId: record.immutable.started.message.id, coproducerProposalOutcome: { version: 1,
      status: record.phase, requestMessageId: record.requestMessageId, ...(record.error ? { error: { code: record.error.code, message: record.error.message } } : {}) } } });
}

export async function admitCoproducerProposal(immutable, options = {}) {
  const store = storeFor(options), { repository } = options;
  let record;
  try { record = await store.create(immutable); }
  catch (error) { throw new HttpError(503, 'coproducer_admission_unconfirmed', 'Your request is saved, but its background admission could not be confirmed. Check saved progress before submitting another request.', { requestMessageId: immutable.started.message.id }); }
  let notice;
  try { notice = await admissionNotice(record, repository); }
  finally { await options.notifyWorker?.().catch(() => {}); }
  return { status: 202, body: { thread: immutable.started.thread, messages: [immutable.started.message, notice.message],
    proposal: null, proposalRequest: statusOf(record) } };
}

export async function replayCoproducerProposalAdmission({ songId, started }, options = {}) {
  const record = await storeFor(options).find(songId, started.message.id);
  if (!record) {
    const records = await options.repository.listConversationAudioRecords(songId);
    const linked = records.filter(item => same(item.context?.requestMessageId, started.message.id));
    const outcome = linked.find(item => item.context?.coproducerProposalOutcome)?.context?.coproducerProposalOutcome;
    if (outcome?.status === 'not_dispatched' && outcome.providerDispatched === false
        && same(outcome.requestMessageId, started.message.id) && same(outcome.baseRevisionId, started.message.context?.baseRevisionId)) {
      return { status: 202, body: { thread: { id: started.message.threadId, songId }, messages: [started.message], proposal: null,
        proposalRequest: { version: 1, id: started.message.id, songId, baseRevisionId: outcome.baseRevisionId,
          idempotencyKey: started.message.context?.requestKey ?? null, status: 'not_dispatched', terminal: true,
          providerDispatched: false, pollAfterMs: 3000, error: outcome.error }, reused: true } };
    }
    if (linked.some(item => item.context?.coproducerProposalAdmission || item.context?.coproducerProposalOutcome
        || item.context?.durableProposalRequest || item.context?.audioProviderResponse)) {
      throw new HttpError(503, 'coproducer_journal_unavailable', 'The retained generic planner journal is unavailable. Its saved request cannot fall back to legacy execution or be repeated.');
    }
    return null; // Dedicated audio/score admissions retain their established store lookup.
  }
  // Only this explicit same-key POST may repair a missing admission notice and
  // wake. A GET always observes, and an old request can never acquire new intent.
  if (!terminal.has(record.phase)) {
    const current = options.repository.isCoproducerProposalCurrent ?? (await import('./coproducer-repository.mjs')).isCoproducerProposalCurrent;
    if (await current({ songId, requestMessageId: record.requestMessageId, baseRevisionId: record.immutable.input.baseRevisionId })) {
      await admissionNotice(record, options.repository);
      await options.notifyWorker?.().catch(() => {});
    }
  }
  const observed = await observeCoproducerProposal({ songId, requestMessageId: record.requestMessageId }, options);
  return { status: record.phase === 'succeeded' ? 200 : 202, body: { thread: record.immutable.started.thread,
    messages: [record.immutable.started.message], proposal: null, ...observed.result, proposalRequest: observed.proposalRequest, reused: true } };
}

export async function observeCoproducerProposal({ songId, requestMessageId }, options = {}) {
  const record = await storeFor(options).find(songId, requestMessageId);
  if (!record) throw new HttpError(404, 'coproducer_proposal_request_not_found', 'The saved background proposal was not found.');
  const proposalRequest = statusOf(record);
  if (record.phase !== 'succeeded') return { proposalRequest };
  const replay = await replayConversationAudioRequest({ songId, started: record.immutable.started, ...options });
  if (replay.body?.proposal?.status === 'applied') {
    const plan = await options.repository.getSongPlan(songId);
    replay.body.plan = plan;
    replay.body.draftSaved = same(plan?.currentRevision?.id, replay.body.proposal.appliedRevisionId);
  }
  return { proposalRequest, result: replay.body };
}

export async function listCoproducerProposalStatuses({ songId, history }, options = {}) {
  const requests = (history?.messages ?? []).filter(message => message.role === 'user' && message.context?.proposalExecutionVersion === 1);
  const result = [];
  for (const request of requests) {
    const record = await storeFor(options).find(songId, request.id);
    if (record) result.push(statusOf(record));
    else {
      const outcome = (history?.messages ?? []).find(message => same(message.context?.requestMessageId, request.id) && message.context?.coproducerProposalOutcome)?.context?.coproducerProposalOutcome;
      if (outcome) {
        const unsent = outcome.status === 'not_dispatched' && outcome.providerDispatched === false
          && same(outcome.requestMessageId, request.id) && same(outcome.baseRevisionId, request.context.baseRevisionId);
        result.push({ version: 1, id: request.id, songId, baseRevisionId: request.context.baseRevisionId,
          idempotencyKey: request.context.requestKey ?? null, status: unsent ? 'not_dispatched' : 'outcome_unknown', terminal: true,
          providerDispatched: unsent ? false : null, pollAfterMs: 3000,
          error: unsent ? outcome.error : { code: 'coproducer_journal_unavailable', message: 'The retained planner journal is unavailable. Its prior outcome cannot be verified and the request has not been repeated.' } });
      }
    }
  }
  return result;
}

/** One immutable generic proposal attempt. No failed, armed, dispatched, or
 * unknown attempt can reenter inference. Only pre-arm preparation can be fenced
 * out and replaced, because it provably cannot have reached fetch. */
export async function advanceCoproducerProposal({ songId, requestMessageId }, options = {}) {
  songId = requireUuid(songId, 'songId'); requestMessageId = requireUuid(requestMessageId, 'requestMessageId');
  const store = storeFor(options), { repository, signal } = options;
  let record = await store.find(songId, requestMessageId);
  if (!record) return { status: 'not_admitted', pending: false };
  const current = repository.isCoproducerProposalCurrent ?? (await import('./coproducer-repository.mjs')).isCoproducerProposalCurrent;
  const mutate = change => store.update(songId, requestMessageId, change);
  if (record.phase === 'outcome_unknown' && record.attempts.generic?.wire?.rawText && record.attempts.generic.wire.complete !== false) {
    record = await mutate(next => { next.phase = 'saving'; next.error = null; });
  }
  if (terminal.has(record.phase)) { await outcomeNotice(record, repository); return { status: record.phase, pending: false }; }
  const owner = randomUUID();
  let decodingRetained = false;
  const claimMs = Math.max(600000, config.coproducerTimeoutMs) + 120000;
  const assertOwned = next => {
    if (next.attempts.generic?.owner !== owner) throw new HttpError(409, 'coproducer_attempt_owner_changed', 'This worker no longer owns the saved planner request. Nothing was sent.');
  };
  const isCurrent = () => current({ songId, requestMessageId, baseRevisionId: record.immutable.input.baseRevisionId });
  try {
    if (!record.attempts.generic?.completion && !record.attempts.generic?.wire) {
      const previous = record.attempts.generic;
      if (previous && ['armed', 'dispatched', 'outcome_unknown'].includes(previous.status)) {
        if (Date.parse(previous.leaseExpiresAt) > Date.now()) return { status: 'running', pending: true };
        record = await mutate(next => {
          if (next.attempts.generic.wire || next.attempts.generic.completion) return false;
          next.phase = 'outcome_unknown'; next.attempts.generic.status = 'outcome_unknown';
          next.error = { code: 'coproducer_outcome_unknown', message: 'The planner attempt was interrupted after it was armed. Its outcome is unconfirmed and it has not been resent.' };
          next.attempts.generic.failure = next.error; next.attempts.generic.failureSha256 = coproducerProposalHash(next.error);
        });
        await outcomeNotice(record, repository); return { status: record.phase, pending: !terminal.has(record.phase) };
      }
      if (!await isCurrent()) {
        record = await mutate(next => { next.phase = 'superseded'; next.error = { code: 'coproducer_request_superseded', message: 'A newer Song request or revision superseded this saved proposal request. No provider request was sent.' }; });
        await outcomeNotice(record, repository); return { status: record.phase, pending: false };
      }
      assertComposerDispatchEnabled(); signal?.throwIfAborted();
      record = await mutate(next => {
        const attempt = next.attempts.generic;
        if (attempt && (attempt.status !== 'preparing' || Date.parse(attempt.leaseExpiresAt) > Date.now())) return false;
        next.phase = 'preparing'; next.attempts.generic = { status: 'preparing', owner,
          leaseExpiresAt: new Date(Date.now() + claimMs).toISOString(), startedAt: new Date().toISOString() };
      });
      if (record.attempts.generic?.owner !== owner) return { status: record.phase, pending: !terminal.has(record.phase) };
      await admissionNotice(record, repository);
      const immutable = record.immutable;
      await (options.propose ?? invokeFoundryCoproducer)({
        request: immutable.discussionOnly ? { ...immutable.input, executeAudio: false, audioIntent: undefined } : immutable.input,
        source: immutable.providerSource, diagnostic: { messageId: requestMessageId, correlationId: owner }, signal,
        retainProviderRequest: async evidence => {
          signal?.throwIfAborted();
          if (sha256Hex(evidence.requestBodyText) !== evidence.requestBodySha256) throw new HttpError(409, 'coproducer_request_wire_changed', 'The exact provider request changed before admission.');
          await mutate(next => { assertOwned(next); if (next.attempts.generic.status !== 'preparing') throw new HttpError(409, 'coproducer_already_armed', 'This exact request is already armed and cannot be repeated.');
            Object.assign(next.attempts.generic, { status: 'armed', request: JSON.parse(evidence.requestBodyText),
              requestSha256: coproducerProposalHash(JSON.parse(evidence.requestBodyText)), requestBodyText: evidence.requestBodyText,
              requestBodySha256: evidence.requestBodySha256, requestCapacity: evidence.requestCapacity, armedAt: new Date().toISOString() }); next.phase = 'armed'; });
        },
        beforeDispatch: async ({ requestBodySha256 }) => {
          assertComposerDispatchEnabled(); signal?.throwIfAborted();
          if (!await isCurrent()) throw new HttpError(409, 'coproducer_request_superseded', 'A newer request superseded this planner attempt before dispatch.');
          await mutate(next => { assertOwned(next); const attempt = next.attempts.generic;
            if (attempt.status !== 'armed' || attempt.requestBodySha256 !== requestBodySha256) throw new HttpError(409, 'coproducer_dispatch_fence_failed', 'This exact planner request no longer owns dispatch.');
            attempt.status = 'dispatched'; attempt.dispatchedAt = new Date().toISOString(); next.phase = 'running'; });
        },
        retainProviderResponse: async wire => {
          await mutate(next => { assertOwned(next); const attempt = next.attempts.generic;
            if (attempt.wire) { if (attempt.wireSha256 !== coproducerProposalHash(wire)) throw new HttpError(409, 'coproducer_wire_conflict', 'Different provider evidence cannot replace this retained response.'); return false; }
            attempt.wire = wire; attempt.wireSha256 = coproducerProposalHash(wire); attempt.status = 'received'; next.phase = 'saving'; });
        },
        retainProviderCompletion: async completion => {
          await mutate(next => { assertOwned(next); const attempt = next.attempts.generic;
            if (attempt.completion) return false;
            attempt.completion = completion; attempt.completionSha256 = coproducerProposalHash(completion); attempt.status = 'completed'; next.phase = 'saving'; });
        }
      });
      record = await store.find(songId, requestMessageId);
      // A substitute implementation must honor the retention contract; no
      // unjournaled return value is accepted as a recoverable completion.
      if (!record.attempts.generic?.completion) throw new HttpError(409, 'coproducer_completion_unretained', 'The provider completion was not durably retained. Nothing was compiled.');
    }
    if (!record.attempts.generic.completion) {
      const immutable = record.immutable;
      decodingRetained = true;
      const completion = await decodeRetainedCoproducerResponse({ request: immutable.discussionOnly ? { ...immutable.input, executeAudio: false } : immutable.input,
        source: immutable.providerSource, evidence: record.attempts.generic.wire });
      decodingRetained = false;
      record = await mutate(next => { if (next.attempts.generic.completion) return false;
        next.attempts.generic.completion = completion; next.attempts.generic.completionSha256 = coproducerProposalHash(completion);
        next.attempts.generic.status = 'completed'; next.phase = 'saving'; });
    }
    // Reconcile an already-published identity before considering current intent:
    // a lost ACK or later Undo must never publish/apply the same work twice.
    const records = await repository.listConversationAudioRecords(songId);
    const existing = records.find(item => same(item.context?.requestMessageId, requestMessageId) && (item.proposalId || item.context?.audioAction));
    if (!existing && !await isCurrent()) throw new HttpError(409, 'coproducer_request_superseded', 'A newer Song request or revision superseded this completed response. Its exact response remains saved; nothing was applied.');
    const generated = record.attempts.generic.completion;
    const { completeRetainedCoproducerProposal } = await import('./coproducer-api.mjs');
    let result;
    if (existing?.context?.audioAction) {
      // Resume only the already saved child identity. Its own admission receipts
      // prevent generation replay after a lost queue/renderer acknowledgement.
      const action = existing.context.audioAction;
      if (['contextual_part', 'recorded_passage_replacement', 'production_stages'].includes(action.input?.type)) await options.notifyWorker?.().catch(() => {});
      else await executeConversationAudioAction(action, { ...options, identity: record.immutable.identity });
      result = await replayConversationAudioRequest({ songId, started: record.immutable.started, ...options });
    } else result = await completeRetainedCoproducerProposal({ ...record.immutable, recoveredResponse: null,
        candidate: generated.structuredProposal, providerUsage: generated.providerUsage, providerDeployment: generated.providerDeployment,
        providerContractNormalization: generated.providerContractNormalization, correlationId: record.attempts.generic.owner }, repository,
        { ...options, durableProposalRequest: { version: 1, requestMessageId, immutableSha256: record.immutableSha256 } });
    record = await mutate(next => { next.phase = 'succeeded'; next.error = null;
      next.publication = { proposalId: result.body?.proposal?.id ?? null, actionId: result.body?.action?.id ?? null }; });
    await outcomeNotice(record, repository);
    return { status: 'succeeded', pending: false };
  } catch (error) {
    record = await store.find(songId, requestMessageId);
    const attempt = record?.attempts.generic;
    if (!record) throw error;
    if (terminal.has(record.phase)) { await outcomeNotice(record, repository); return { status: record.phase, pending: false }; }
    if (attempt?.owner !== owner && !attempt?.wire && !attempt?.completion) throw error;
    // SQL/Blob outages after a retained completion are retried as local saving,
    // never as a second provider request. Validation/source conflicts terminate.
    if (attempt?.completion && !(error instanceof HttpError && error.status >= 400 && error.status < 500)) throw error;
    if (attempt?.wire && !attempt.completion && !decodingRetained) {
      // Even a lost retention ACK is recovered by decoding the saved wire on
      // the next worker pass. This branch can never reach inference again.
      await mutate(next => { next.phase = 'saving'; });
      return { status: 'saving', pending: true };
    }
    const knownUnsent = error?.details?.notDispatched === true || !attempt || attempt.status === 'preparing';
    const phase = error?.code === 'coproducer_request_superseded' ? 'superseded'
      : attempt?.wire || attempt?.completion ? 'failed' : knownUnsent ? 'not_dispatched' : 'outcome_unknown';
    record = await mutate(next => { next.phase = phase; next.error = failure(error);
      if (next.attempts.generic && !next.attempts.generic.failure) {
        next.attempts.generic.failure = next.error; next.attempts.generic.failureSha256 = coproducerProposalHash(next.error);
        if (!next.attempts.generic.completion) next.attempts.generic.status = phase;
      } });
    await outcomeNotice(record, repository);
    return { status: phase, pending: false };
  }
}

export async function retainCoproducerProposalNotDispatched({ songId, started, error, phase }, repository) {
  const savedError = failure(error);
  return repository.recordCoproducerNotice({ songId, threadId: started.thread.id,
    messageId: stableUuid(`coproducer-proposal-not-dispatched:${started.message.id.toLowerCase()}`),
    content: 'The request was saved, but its planner inputs could not be prepared. No provider request was sent.',
    context: { requestMessageId: started.message.id, coproducerProposalOutcome: { version: 1, status: 'not_dispatched',
      requestMessageId: started.message.id.toLowerCase(), baseRevisionId: started.source.plan.currentRevision.id,
      phase, providerDispatched: false, error: { code: savedError.code, message: savedError.message } } } });
}
