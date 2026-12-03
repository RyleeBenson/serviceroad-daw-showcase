import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { prepareAudioPerceptionInput, validateAudioPerceptionPreparedInput, normalizeAudioPerceptionSnapshot } from './audio-perception-input.mjs';
import { buildAudioPerceptionRequest, parseAudioPerceptionResponse } from './audio-perception-provider.mjs';
import { validateAudioObservationSet } from './audio-perception-contract.mjs';
import { SEMANTIC_LISTENING_CONTRACT_VERSION, validateSemanticListeningContext, semanticListeningContextSha256, semanticListeningGuidance, validateSemanticListeningIdentity } from './audio-perception-semantic-context.mjs';

const root = fileURLToPath(new URL('../work/perception-provider-evidence/', import.meta.url));
const hash = value => sha256Hex(stableJson(value));
const integrity = () => new Error('Saved perception evidence failed its integrity check.');
const conflict = () => new HttpError(409, 'perception_request_conflict', 'This perception attempt is already bound to different source, range, revision or request.');
const copy = value => JSON.parse(stableJson(value));
const sameUuid = (a, b) => requireUuid(a, 'identity') === requireUuid(b, 'identity');
const sameOptionalUuid = (a, b) => a == null || b == null ? a === b : sameUuid(a, b);

/** Bounded immutable attempt ledger. Offline fixtures and the separately admitted native pilot retain distinct execution origins. */
export function createAudioPerceptionAttempts({ transport, providerIdentity = {}, evidenceStore, rootDirectory = root, offline = false, native = null, timeoutMs = 120000, preparationDeps = {} } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new TypeError('Perception timeout must be between 1 and 120000 ms.');
  if (!providerIdentity || typeof providerIdentity !== 'object' || Array.isArray(providerIdentity) || Object.keys(providerIdentity).some(key => !['provider', 'deployment', 'modelVersion', 'api'].includes(key)) || Object.values(providerIdentity).some(value => typeof value !== 'string' || !value.trim() || value.length > 160 || /[\u0000-\u001f]/.test(value))) throw new TypeError('Perception provider identity accepts only bounded server-owned provider/deployment/modelVersion/API labels.');
  const store = evidenceStore ?? createCompositionEvidenceStore({ rootDirectory, namespace: 'perception-provider-evidence', historicalReader: null, production: false });
  const active = new Map();
  const scope = ({ songId, attemptId }) => ({ runId: requireUuid(songId, 'songId'), attemptId: requireUuid(attemptId, 'attemptId') });
  function checked(payload, request, started) {
    if (!payload || payload.schemaVersion !== 1 || !sameUuid(payload.identity?.songId, request.runId) || !sameUuid(payload.identity?.attemptId, request.attemptId) || payload.inputSha256 !== hash(payload.identity) || !payload.claimNonce) throw integrity();
    requireUuid(payload.claimNonce, 'claimNonce');
    if (started && (started.inputSha256 !== payload.inputSha256 || started.claimNonce !== payload.claimNonce)) throw integrity();
    return payload;
  }
  async function load(args, readEvent = request => store.readEvent(request)) {
    const request = scope(args), events = {};
    for (const eventType of ['started', 'raw_response', 'completed', 'failed', 'outcome_unknown', 'validation_failed', 'admission', 'attachment']) events[eventType] = (await readEvent({ ...request, eventType }))?.payload ?? null;
    if (!events.started && Object.values(events).some(Boolean)) events.started = (await readEvent({ ...request, eventType: 'started' }))?.payload ?? null;
    if (!events.started) { if (Object.values(events).some(Boolean)) throw integrity(); return { request, events }; }
    const started = checked(events.started, request);
    const semanticContext = validateSemanticListeningIdentity(started.identity);
    if (started.receipt?.sourceReferenceContentHash !== started.identity.sourceReferenceContentHash || !sameUuid(started.receipt?.sourceReferenceId, started.identity.sourceReferenceId) || !sameUuid(started.receipt?.source?.songId, started.identity.songId) || started.receipt?.source?.originalSha256 !== started.identity.originalSha256 || stableJson({ ...started.receipt?.source?.selectedSamples, sampleRateHz: started.receipt?.source?.sampleRateHz }) !== stableJson(started.identity.selection) || started.receipt?.contentHash !== started.identity.preparationHash || started.identity.requestHash !== sha256Hex(Buffer.from(started.requestText ?? '')) || hash(started.providerIdentity) !== started.identity.providerIdentityHash) throw integrity();
    const unsignedReceipt = { ...started.receipt }; delete unsignedReceipt.contentHash;
    if (hash(unsignedReceipt) !== started.receipt.contentHash) throw integrity();
    if (semanticContext) {
      // Bind guidance to the retained provider request, not merely to a wrapper
      // or today's prompt. Recovery keeps the exact historical request bytes.
      const retainedRequest = JSON.parse(started.requestText);
      const guidance = semanticListeningGuidance(semanticContext);
      const text = retainedRequest.messages?.find(message => message.role === 'user')?.content?.find(item => item.type === 'text')?.text;
      if (typeof text !== 'string' || !text.endsWith(`\n${guidance}`)) throw integrity();
    }
    for (const item of Object.values(events)) if (item) checked(item, request, started);
    if (args.identity && hash(args.identity) !== started.inputSha256) throw conflict();
    if (events.raw_response && (typeof events.raw_response.rawResponseText !== 'string' || sha256Hex(Buffer.from(events.raw_response.rawResponseText)) !== events.raw_response.responseHash)) throw integrity();
    if (events.completed && !events.raw_response) events.raw_response = (await readEvent({ ...request, eventType: 'raw_response' }))?.payload ?? null;
    if (events.raw_response?.nativeReceipt) {
      const encoded=events.raw_response.rawResponseBytesBase64,bytes=typeof encoded==='string'?Buffer.from(encoded,'base64'):Buffer.alloc(0);
      if (typeof encoded!=='string' || bytes.length>1024*1024 || bytes.toString('base64')!==encoded || sha256Hex(bytes)!==events.raw_response.rawResponseBytesSha256 || bytes.toString('utf8')!==events.raw_response.rawResponseText) throw integrity();
      if (!events.admission?.admission || events.raw_response.nativeReceipt.dispatchAdmissionHash !== hash(events.admission.admission) || events.admission.admission.requestHash !== started.identity.requestHash) throw integrity();
    }
    if (events.completed) {
      const set = validateAudioObservationSet(events.completed.result?.observationSet, { receipt: started.receipt });
      if (!events.raw_response || set.execution.responseHash !== events.raw_response.responseHash || set.execution.requestHash !== started.identity.requestHash || !sameUuid(set.execution.attemptId, started.identity.attemptId) || !sameOptionalUuid(set.execution.baseRevisionId, started.identity.baseRevisionId)) throw integrity();
      if ((set.semanticAssessment?.contextSha256??null) !== (started.identity.semanticContextSha256??null)) throw integrity();
    }
    return { request, events };
  }
  async function read(args) {
    return project(args, (await load(args)).events);
  }
  function project(args, events) {
    const started = events.started;
    if (!started) return { status: 'not_found', songId: args.songId, attemptId: args.attemptId };
    const base = { identity: copy(started.identity), originalAssetId: started.receipt.source.originalAssetId, hasRawResponse: Boolean(events.raw_response), recovered: true };
    if (events.attachment?.action === 'cancel' && !events.failed) return {...base,status:'cancelled',eligibleForAdmission:false,executionCancellationVerified:false,...(events.completed ? {lateCandidate:events.completed.result} : {})};
    if (events.failed) return { ...base, status: events.failed.failure.code === 'perception_cancelled' ? 'cancelled' : 'outcome_unknown', failure: events.failed.failure, eligibleForAdmission: false, executionCancellationVerified: false, ...(events.completed ? { lateCandidate: events.completed.result, eligibleForAdmission: false } : {}) };
    if (events.completed?.lateResult === true) return { ...base, status: 'outcome_unknown', lateCandidate: events.completed.result, eligibleForAdmission: false, failure: { code: 'perception_late_response', message: 'A response arrived after timeout or cancellation and remains an unaccepted candidate.' } };
    if (events.completed) return { ...base, status: 'completed', result: events.completed.result, eligibleForAdmission: true };
    if (events.validation_failed) return { ...base, status: 'validation_failed', failure: events.validation_failed.failure, eligibleForAdmission: false };
    return { ...base, status: 'outcome_unknown', failure: events.outcome_unknown?.failure ?? { code: 'perception_outcome_unknown', phase: 'interrupted', message: 'Started request has no retained completed result. It will not be dispatched again.' }, eligibleForAdmission: false };
  }
  /** Observation only. Authenticate complete envelopes even for injected stores;
   * never hydrate, recover, append, cancel, or turn absence into replay authority.
   * Read the positive catch witness before checking mandatory admission absence.
   * The second complete read rejects a concurrently changing evidence snapshot. */
  async function inspectRetainedEvidence(args) {
    if (typeof store.readEventReadOnly !== 'function') throw integrity();
    const payloadDigests = {};
    const readOnly = async request => {
      const event = await store.readEventReadOnly(request);
      if (event === null) { payloadDigests[request.eventType] = null; return null; }
      if (!event || event.schemaVersion !== 1 || event.runId !== request.runId || event.attemptId !== request.attemptId
          || event.eventType !== request.eventType || !event.payload || typeof event.payload !== 'object'
          || Array.isArray(event.payload) || Object.getPrototypeOf(event.payload) !== Object.prototype
          || event.payloadSha256 !== hash(event.payload)) throw integrity();
      payloadDigests[request.eventType] = event.payloadSha256;
      return event;
    };
    const request = scope(args), witness = await readOnly({ ...request, eventType: 'outcome_unknown' });
    const first = await load(args, readOnly), firstDigests = { ...payloadDigests };
    // Identical authenticated payload digests preserve the full first-pass
    // semantic validation. Do not deep-copy or re-stringify multi-megabyte
    // retained audio requests just to compare a second complete read.
    for (const eventType of Object.keys(first.events)) await readOnly({ ...request, eventType });
    if (hash(firstDigests) !== hash(payloadDigests) || (witness?.payloadSha256 ?? null) !== payloadDigests.outcome_unknown
        || active.has(request.attemptId)) throw integrity();
    return { events: first.events, eventPayloadSha256: firstDigests, evidenceSha256: hash({ ...request, eventPayloadSha256: firstDigests }), attempt: project(args, first.events) };
  }
  async function retainFailure(request, payload, eventType, failure) {
    try { await store.append({ ...request, eventType, payload: { ...payload, failure } }); return true; }
    catch { return false; }
  }
  function basePayload(started) { return { schemaVersion: 1, identity: started.identity, inputSha256: started.inputSha256, claimNonce: started.claimNonce }; }
  async function finish(request, started, raw) {
    const payload = basePayload(started);
    // Raw transport bytes are stored before envelope JSON parsing, musical schema parsing, or contextualization.
    if (!raw || typeof raw.rawResponseText !== 'string' || (native ? typeof raw.rawResponseBytesBase64 !== 'string' || Buffer.from(raw.rawResponseBytesBase64,'base64').length > 1024 * 1024 : Buffer.byteLength(raw.rawResponseText) > 1024 * 1024) || !Number.isInteger(raw.status)) throw new TypeError('Injected transport must return bounded rawResponseText and HTTP status.');
    const rawPayload = { ...payload, rawResponseText: raw.rawResponseText, status: raw.status, lateResult: raw.lateResult === true, responseHash: sha256Hex(Buffer.from(raw.rawResponseText)), ...(native ? {nativeReceipt: raw.nativeReceipt, budgetReservation: raw.budgetReservation,rawResponseUtf8Valid:raw.rawResponseUtf8Valid,rawResponseBytesBase64:raw.rawResponseBytesBase64,rawResponseBytesSha256:raw.rawResponseBytesSha256} : {}) };
    await store.append({ ...request, eventType: 'raw_response', payload: rawPayload });
    if (native) raw = await native.retainUsage(raw);
    let result;
    try { result = (native?.parseResponse ?? parseAudioPerceptionResponse)({ ...raw, receipt: started.receipt, identity: started.identity, providerIdentity: started.providerIdentity }); }
    catch {
      const failure = { code: 'perception_response_invalid', phase: 'response_validation', message: 'Retained response is malformed, incomplete, refused, or unsupported. No inference was repeated.' };
      await store.append({ ...request, eventType: 'validation_failed', payload: { ...payload, failure } });
      return read(started.identity);
    }
    await store.append({ ...request, eventType: 'completed', payload: { ...payload, result, lateResult: raw.lateResult === true } });
    return read(started.identity);
  }
  async function prepareRequest(args) {
    const snapshot = normalizeAudioPerceptionSnapshot(args.snapshot);
    const sourceReferenceId = requireUuid(args.sourceReferenceId ?? snapshot?.id, 'sourceReferenceId');
    requireUuid(snapshot?.sourceAsset?.songId, 'songId');
    if (!/^[a-f0-9]{64}$/.test(snapshot?.contentHash ?? '') || !(args.bytes instanceof Uint8Array) || sha256Hex(args.bytes) !== snapshot.sourceAsset.sha256) throw new TypeError('Original bytes do not match the pinned source snapshot.');
    const semanticContext = args.semanticContext == null ? null : validateSemanticListeningContext(args.semanticContext);
    const semanticContextHash = semanticListeningContextSha256(semanticContext);
    if (semanticContext && !native) throw new TypeError('Semantic context requires the native listening contract.');
    const input = args.preparedInput ?? await prepareAudioPerceptionInput({ snapshot, bytes:args.bytes, sourceReferenceId }, preparationDeps);
    const receipt = validateAudioPerceptionPreparedInput(input, { snapshot, bytes:args.bytes, sourceReferenceId });
    const built = native ? native.buildRequest(input, semanticContext) : buildAudioPerceptionRequest(input, providerIdentity);
    if ((built.semanticContextSha256??null) !== semanticContextHash || (built.semanticContractVersion??null) !== (semanticContext ? SEMANTIC_LISTENING_CONTRACT_VERSION : null)) throw new TypeError('Native request did not bind the supplied semantic context.');
    return {input,receipt,built,semanticContext,semanticContextHash};
  }
  async function reusablePrepared({input,built,semanticContext,semanticContextHash}) {
    const reused = native?.findReusable ? await native.findReusable({input,built}) : null;
    if (reused && ((reused.identity?.semanticContextSha256??null)!==semanticContextHash || (reused.identity?.semanticContractVersion??null)!==(semanticContext ? SEMANTIC_LISTENING_CONTRACT_VERSION : null))) throw conflict();
    return reused;
  }
  /** Complete-source preflight only. Preparation and compatible reads cannot
   * claim a request, spend a slot, attach evidence or dispatch a provider. */
  async function inspectPreparedAnalysis(args) {
    if (!native) throw new TypeError('Native analysis inspection requires the native adapter.');
    const prepared = await prepareRequest(args), compatibleAttempt = await reusablePrepared(prepared);
    if (compatibleAttempt && (compatibleAttempt.status !== 'completed' || compatibleAttempt.eligibleForAdmission !== true || !compatibleAttempt.result?.observationSet))
      throw new HttpError(409, 'perception_analysis_claim_uncertain', 'A compatible listening claim is not a reusable completed result. Reconcile it before complete-source dispatch.');
    return {preparation:copy(prepared.receipt),preparationHash:prepared.receipt.contentHash,requestHash:prepared.built.requestHash,
      analysisContract:copy(prepared.built.analysisContract??null),compatibleAttempt:compatibleAttempt?copy(compatibleAttempt):null};
  }
  async function start(args) {
    const { bytes, preparedInput } = args;
    const semanticContext = args.semanticContext == null ? null : validateSemanticListeningContext(args.semanticContext);
    const semanticContextHash = semanticListeningContextSha256(semanticContext);
    if (semanticContext && !native) throw new TypeError('Semantic context requires the native listening contract.');
    const sourceReferenceId = requireUuid(args.sourceReferenceId ?? args.snapshot?.id, 'sourceReferenceId');
    const baseRevisionId = args.baseRevisionId == null ? null : requireUuid(args.baseRevisionId, 'baseRevisionId');
    const snapshot = normalizeAudioPerceptionSnapshot(args.snapshot);
    const songId = requireUuid(snapshot?.sourceAsset?.songId, 'songId'), attemptId = requireUuid(args.attemptId, 'attemptId');
    if (!/^[a-f0-9]{64}$/.test(snapshot?.contentHash ?? '')) throw new TypeError('A pinned source reference contentHash is required.');
    if (!(bytes instanceof Uint8Array) || sha256Hex(bytes) !== snapshot.sourceAsset.sha256) throw new TypeError('Original bytes do not match source snapshot.');
    const previous = await read({ songId, attemptId });
    if (previous.status !== 'not_found') {
      const identity = previous.identity;
      if (!sameUuid(identity.sourceReferenceId, sourceReferenceId) || identity.sourceReferenceContentHash !== snapshot.contentHash || !sameOptionalUuid(identity.baseRevisionId, baseRevisionId) || identity.originalSha256 !== sha256Hex(bytes) || stableJson(identity.selection) !== stableJson(snapshot.selection) || identity.providerIdentityHash !== hash(providerIdentity)) throw conflict();
      if ((identity.semanticContextSha256??null) !== semanticContextHash || (identity.semanticContractVersion??null) !== (semanticContext ? SEMANTIC_LISTENING_CONTRACT_VERSION : null)) throw conflict();
      return previous;
    }
    if (!native && (offline !== true || typeof transport !== 'function')) throw new HttpError(503, 'audio_perception_disabled', 'Native-audio perception is disabled. Only an explicit injected offline fixture transport is implemented; live provider approval and qualification remain required.');
    if (native && typeof args.beforeDispatch !== 'function') throw new TypeError('Native perception requires app-owned final admission checks.');
    const prepared = await prepareRequest({snapshot,bytes,sourceReferenceId,preparedInput,semanticContext});
    const {input,receipt,built} = prepared;
    // Parent checkpoints may retain the exact prepared analysis identity before
    // a cache alias is returned. This callback cannot authorize a provider.
    await args.retainPrepared?.({ preparationHash: receipt.contentHash, requestHash: built.requestHash, analysisContract: copy(built.analysisContract ?? null) });
    const reused = await reusablePrepared(prepared); if (reused) return reused;
    const identity = { songId, attemptId, sourceReferenceId, sourceReferenceContentHash: snapshot.contentHash, baseRevisionId, originalSha256: sha256Hex(bytes), selection: copy(snapshot.selection), preparationHash: receipt.contentHash, providerIdentityHash: hash(providerIdentity), requestHash: built.requestHash, ...(args.bindingHash ? {bindingHash: args.bindingHash} : {}),...(built.analysisContract?{analysisContract:copy(built.analysisContract)}:{}),
      ...(semanticContext ? {semanticContext:copy(semanticContext),semanticContextSha256:semanticContextHash,semanticContractVersion:SEMANTIC_LISTENING_CONTRACT_VERSION} : {}) };
    const request = scope(identity), started = { schemaVersion: 1, identity, inputSha256: hash(identity), claimNonce: randomUUID(), receipt, providerIdentity: copy(providerIdentity), requestText: built.requestBytes.toString('utf8') };
    // Preparation and cache reads cannot dispatch. Arm the fenced parent only
    // after they succeed, immediately before the immutable attempt claim.
    // A lost arm acknowledgement never falls through to provider dispatch.
    await args.beforeStarted?.();
    try { await store.append({ ...request, eventType: 'started', payload: started }); }
    catch (error) { const saved = await read({ ...identity, identity }); if (saved.status !== 'not_found') return saved; throw error; }
    const controller = new AbortController(); active.set(attemptId, controller);
    const payload = basePayload(started);
    const process = (async () => {
      try {
        // A cancellation may have arrived after durable admission but before dispatch.
        if ((await read(identity)).status === 'cancelled') return read(identity);
        const beforeDispatch = async () => {
          if (controller.signal.aborted || (await read(identity)).status === 'cancelled') throw new Error('Cancelled before dispatch.');
          await args.beforeDispatch?.();
          const cancelled = (await store.readEvent({...request,eventType:'attachment'}))?.payload?.action === 'cancel';
          if (controller.signal.aborted || cancelled) throw new Error('Cancelled before dispatch.');
        };
        const retainAdmission = admission => store.append({...request,eventType:'admission',payload:{...payload,admission}});
        if (!native && args.beforeDispatch) await beforeDispatch();
        const raw = await (native?.transport ?? transport)({ request: built.request, requestBytes: built.requestBytes, requestHash: built.requestHash, attemptId, identity, signal: controller.signal, beforeDispatch, retainAdmission });
        return await finish(request, started, { ...raw, lateResult: controller.signal.aborted });
      } catch {
        const failure = { code: 'perception_outcome_unknown', phase: 'transport_or_retention', message: 'Transport or evidence persistence was interrupted. Retained evidence must be reconciled; this attempt will not dispatch again.' };
        const failureRetained = await retainFailure(request, payload, 'outcome_unknown', failure);
        try { return { ...await read(identity), failureRetained }; } catch { return { status: 'outcome_unknown', identity, failure, failureRetained, eligibleForAdmission: false }; }
      } finally { active.delete(attemptId); }
    })();
    let timer;
    const timed = new Promise(resolve => { timer = setTimeout(async () => {
      controller.abort();
      const failure = { code: 'perception_timeout', phase: 'transport', message: 'Perception timed out. Any late response is retained as an unaccepted candidate; no automatic replay is permitted.' };
      const failureRetained = await retainFailure(request, payload, 'failed', failure);
      try {
        const saved = await read(identity);
        resolve({ ...saved, failureRetained, eligibleForAdmission: false });
      } catch { resolve({ status: 'outcome_unknown', identity, failure, failureRetained, eligibleForAdmission: false }); }
    }, timeoutMs); });
    try { return { ...await Promise.race([process, timed]), recovered: false }; } finally { clearTimeout(timer); }
  }
  async function recoverResponse(args) {
    const { request, events } = await load(args);
    if (!events.started || !events.raw_response) throw new HttpError(409, 'perception_response_missing', 'No retained raw perception response can be recovered. No new inference was started.');
    if (events.completed || events.validation_failed) return read(args);
    try { return await finish(request, events.started, events.raw_response); }
    catch {
      return { ...await read(args), failure: { code: 'perception_recovery_persistence_failed', phase: 'retention', message: 'Saved raw response remains available, but recovered completion could not be retained. No inference was repeated.' } };
    }
  }
  async function attachmentChoice(args, action) {
    const {request,events}=await load(args);
    if (!events.started) throw new HttpError(404,'not_found','This perception attempt was not found.');
    const payload={...basePayload(events.started),action};
    if (events.attachment) return events.attachment.action===action;
    try {await store.append({...request,eventType:'attachment',payload});}
    catch {const saved=(await load(args)).events.attachment;if(saved)return saved.action===action;throw new Error('Attachment admission outcome unknown.');}
    return (await load(args)).events.attachment?.action===action;
  }
  async function admitAttachment(args) {
    const prior=await read(args);
    if(prior.status!=='completed'||prior.eligibleForAdmission!==true)return {admitted:false,attempt:prior};
    if(!await attachmentChoice(args,'apply'))return {admitted:false,attempt:await read(args)};
    return {admitted:true,attempt:await read(args)};
  }
  async function cancel(args) {
    const { request, events } = await load(args);
    if (!events.started) throw new HttpError(404, 'not_found', 'This perception attempt was not found.');
    if (events.failed) return read(args);
    // A distinct immutable choice arbitrates attachment vs cancellation. The
    // dispatch admission receipt is not reused as a source-application claim.
    if(!await attachmentChoice(args,'cancel'))return {...await read(args),cancellationAccepted:false,message:'Saving these findings already won admission. Read the saved attempt to reconcile the result; any attached findings remain reviewable and correctable.'};
    await store.append({ ...request, eventType: 'failed', payload: { ...basePayload(events.started), failure: { code: 'perception_cancelled', phase: 'cancel_requested', message: 'Cancellation recorded. Late results remain unaccepted candidates; execution cancellation is unverified.' } } });
    active.get(args.attemptId)?.abort(); return read(args);
  }

  return Object.freeze({ start, read, recoverResponse, cancel, admitAttachment, inspectPreparedAnalysis, inspectRetainedEvidence, native: Boolean(native) });
}

