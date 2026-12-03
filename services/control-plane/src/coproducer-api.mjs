import { alternativeConversationProviderSource } from './reinterpretation-conversation-edit.mjs';
import { admitCoproducerProposal, observeCoproducerProposal, listCoproducerProposalStatuses, replayCoproducerProposalAdmission, retainCoproducerProposalNotDispatched } from './coproducer-proposal-worker.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { compileReinterpretationRecording, assertReinterpretationPerformanceDirection } from './conversation-reinterpretation-recording.mjs';
import { compileFullScoreReinterpretationExperiment } from './reinterpretation-full-score-experiment.mjs';
import { buildAudioPlanAdmission, explicitNotationWorkflow, hasAudioPlanIntent, requiresAudioPlanAdmission } from './audio-plan-contract.mjs';
import { audioPlanAdmissionDiagnostics, logAudioPlanAdmissionFailure, retainAudioPlanNotDispatched, retainAudioPlanParentAbsent, retainedAudioPlanAdmissionFailure } from './audio-plan-admission-outcome.mjs';
import { configuredAudioPlanStore } from './audio-plan-store.mjs';
import { aggregateStageBudgetConfiguration } from './aggregate-stage-budget.mjs';
import { audioPlanAction, admitAudioPlan, observeAudioPlan } from './audio-plan-worker.mjs';
import { dispatchInvalidProposalRevision, listInvalidProposalRevisions } from './invalid-proposal-revision.mjs';
import { coproducerProviderDiagnostics, isKnownCoproducerBudgetFailure, isKnownCoproducerNotDispatchedFailure, coproducerBudgetMessage, coproducerNotDispatchedMessage } from './coproducer-provider-outcome.mjs';
import {loadPerformanceCatalog,publicPerformanceCatalog} from './performance-catalog.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { conversationAudioContext, compileConversationAudioAction, conversationAudioHash } from './conversation-audio-contract.mjs';
import { dispatchConversationAudioRoute, executeConversationAudioAction, publicConversationAudioAction, replayConversationAudioRequest, saveConversationAudioAction } from './conversation-audio-api.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { randomUUID } from 'node:crypto';
import { HttpError, requireUuid, sha256Hex, stableUuid } from './domain.mjs';
import {
  compileCoproducerProposal,
  coproducerAssistantContent,
  invokeFoundryCoproducer,
  validateCoproducerRequest
} from './coproducer.mjs';
import { isConversationOutlineReplaceable } from './conversation-plan.mjs';
import { compileSavedOutlineRecovery, normalizeProviderOutlineOrdinals, outlineSourceBinding, recoverableSavedOutlines, savedOutlineIdentity } from './coproducer-outline-recovery.mjs';

import {compileConversationProductionStages} from './conversation-production-stages.mjs';
import {configuredProductionStages} from './production-stage-runtime.mjs';
import { buildDelegatedCompositionAdmission, conversationMusicExecutionDisposition, isScoreOnlyCompositionRequest, canUseScoreOnlyCanonicalSource, hasExplicitMusicCreationVeto } from './delegated-composition-contract.mjs';
import { configuredDelegatedCompositionStore } from './delegated-composition-store.mjs';
import { delegatedCompositionAction, admitDelegatedComposition, observeDelegatedComposition } from './delegated-composition-worker.mjs';

let activeCoproducerRequest = false;

const songRoute = /^\/v1\/songs\/([^/]+)\/coproducer\/(proposals|history|recover)$/;
const proposalRoute = /^\/v1\/coproducer\/proposals\/([^/]+)\/(apply|dismiss)$/;

function staleRevisionError(input, result) {
  return new HttpError(409, 'stale_plan_revision', 'The Song Plan changed after this co-producer request was based on it.', {
    baseRevisionId: input.baseRevisionId,
    currentRevision: result.currentRevision
  });
}

function validateApplyBody(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid_coproducer_request', 'body must be an object.');
  const unknown = Object.keys(value).filter(key => !['baseRevisionId','alternativeSlot'].includes(key));
  if (unknown.length) throw new HttpError(400, 'invalid_coproducer_request', `body contains unknown field(s): ${unknown.join(', ')}.`);
  if(value.alternativeSlot!==undefined&&!['A','B','C'].includes(value.alternativeSlot))throw new HttpError(400,'invalid_alternative_choice','Choose A, B or C explicitly.');
  return { baseRevisionId: requireUuid(value.baseRevisionId, 'baseRevisionId'),...(value.alternativeSlot!==undefined?{alternativeSlot:value.alternativeSlot}:{}) };
}

function validateDismissBody(value) {
  if (value === undefined) return { message: null };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid_coproducer_request', 'body must be an object.');
  const unknown = Object.keys(value).filter(key => key !== 'message');
  if (unknown.length) throw new HttpError(400, 'invalid_coproducer_request', `body contains unknown field(s): ${unknown.join(', ')}.`);
  if (value.message !== undefined && (typeof value.message !== 'string' || value.message.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.message))) {
    throw new HttpError(400, 'invalid_coproducer_request', 'message must be plain text no longer than 4000 characters.');
  }
  return { message: value.message ?? null };
}

function actionableResult(result) {
  if (result?.missing) throw new HttpError(404, 'not_found', 'Co-producer proposal was not found.');
  if (result?.wrongBaseRevision) throw new HttpError(409, 'proposal_base_revision_mismatch', 'Apply must explicitly name the Plan revision used to create this proposal.', { proposalBaseRevisionId: result.proposal?.baseRevisionId });
  if (result?.stale) throw new HttpError(409, 'stale_plan_revision', 'The Song Plan changed after this proposal was created.', { currentRevision: result.currentRevision, proposal: result.proposal });
  if (result?.notActionable) throw new HttpError(409, 'proposal_not_actionable', 'This proposal is no longer available to apply or dismiss.', { status: result.proposal?.status });
  if (result?.noChanges) throw new HttpError(409, 'proposal_has_no_changes', 'This clarification-only proposal has no Plan changes to apply.');
  if (result?.invalidPlanAsset) {
    if (result.invalidPlanAsset.kind === 'arrangement_asset') {
      throw new HttpError(400, 'invalid_plan_arrangement_source', 'The proposed arrangement source has no matching same-Song audio, hash, exact decoded frames, or provenance.', result.invalidPlanAsset);
    }
    if (result.invalidPlanAsset.kind === 'arrangement_grid') {
      throw new HttpError(400, 'invalid_plan_arrangement_reference', 'The proposed arrangement grid does not reference a composition revision from this Song.', result.invalidPlanAsset);
    }
    throw new HttpError(400, 'invalid_plan_abc_asset', 'The proposed Song Plan references an ABC asset that is not valid for this Song.', result.invalidPlanAsset);
  }
  if (result?.invalidPlanContext) {
    throw new HttpError(400, 'invalid_plan_context_reference', 'A PreviewSet candidate or inspiration reference is no longer valid for this Song.', result.invalidPlanContext);
  }
  return result;
}

async function recoverSavedOutline({ songId, body, repository }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['failureMessageId', 'baseRevisionId'].includes(key))) {
    throw new HttpError(400, 'invalid_coproducer_request', 'Recovery requires only the saved failure and its original base revision.');
  }
  const failureMessageId = requireUuid(body.failureMessageId, 'failureMessageId');
  const baseRevisionId = requireUuid(body.baseRevisionId, 'baseRevisionId');
  if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  const history = await repository.getCoproducerHistory(songId);
  const selected = savedOutlineIdentity({ songId, history, failureMessageId, baseRevisionId });
  let saved;
  const existing = history.proposals.find(item => item.id.toLowerCase() === selected.proposalId.toLowerCase());
  if (existing) {
    const message = history.messages.find(item => item.proposalId?.toLowerCase() === existing.id.toLowerCase()
      && item.context?.recoveryContext?.failureMessageId === selected.notice.id.toLowerCase());
    if (!message || existing.baseRevisionId.toLowerCase() !== baseRevisionId.toLowerCase()) {
      throw new HttpError(409, 'saved_outline_recovery_conflict', 'The saved recovery identity does not match this response. Nothing was replayed.');
    }
    saved = { thread: history.thread, proposal: existing, message, reused: true };
  } else {
    const plan = await repository.getSongPlan(songId);
    const recovery = compileSavedOutlineRecovery({ songId, history, plan, failureMessageId, baseRevisionId });
    saved = await repository.saveCoproducerProposal({ songId, threadId: selected.request.threadId, userMessageId: selected.request.id,
      baseRevisionId, compiled: recovery.compiled, assistantContent: coproducerAssistantContent(recovery.compiled),
      providerUsage: selected.failure.providerUsage ?? null, providerDeployment: selected.failure.providerDeployment ?? null,
      recoveryContext: recovery.recoveryContext, recoveryProposalId: selected.proposalId });
    if (saved?.invalidRequest) throw new HttpError(409, 'saved_outline_unavailable', 'The saved request is no longer available. Nothing was replayed.');
    if (saved?.stale) throw staleRevisionError({ baseRevisionId }, saved);
  }
  // A lost ACK, double click, or later Undo never creates/reapplies a recovery.
  // The same proposal identity stays inspectable after its first disposition.
  if (saved.proposal.status !== 'proposed') {
    const plan = await repository.getSongPlan(songId);
    const draftSaved = saved.proposal.status === 'applied'
      && plan?.currentRevision?.id?.toLowerCase() === saved.proposal.appliedRevisionId?.toLowerCase();
    return { status: 200, body: { thread: saved.thread, messages: [saved.message], proposal: saved.proposal,
      plan, draftSaved, recovered: true, reused: true } };
  }
  const result = await repository.applyCoproducerProposal({ proposalId: saved.proposal.id, baseRevisionId, workingDraft: true, recoveryRequestMessageId: selected.request.id });
  if (result?.notActionable && result.proposal?.status === 'applied') {
    const plan = await repository.getSongPlan(songId);
    return { status: 200, body: { thread: saved.thread, messages: [saved.message], proposal: result.proposal, plan,
      draftSaved: plan?.currentRevision?.id?.toLowerCase() === result.proposal.appliedRevisionId?.toLowerCase(), recovered: true, reused: true } };
  }
  const applied = actionableResult(result);
  return { status: saved.reused ? 200 : 201, body: { thread: saved.thread, messages: [saved.message, applied.message],
    proposal: applied.proposal, plan: applied.plan, draftSaved: true, recovered: true, reused: !!saved.reused } };
}

export async function dispatchCoproducerRoute(request, repository, options = {}) {
  const revision = await dispatchInvalidProposalRevision(request, repository, {
    ...(options.invalidProposalRevisionStore ? { store: options.invalidProposalRevisionStore } : {}),
    assertAdmission: () => { assertComposerDispatchEnabled(); if (activeCoproducerRequest) throw new HttpError(409, 'coproducer_busy', 'Wait for the current planner request before revising this saved failure.'); },
    run: ({ songId, request: body, idempotencyKey, revisionContext }) => dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`, body, idempotencyKey, identity: request.identity }, repository, { ...options, invalidProposalRevisionContext: revisionContext,
      propose: input => (options.propose ?? invokeFoundryCoproducer)({ ...input, source: { ...input.source, invalidProposalRevision: revisionContext } }) })
  });
  if (revision) return revision;
  const admitted = request.method === 'POST' && request.pathname.match(songRoute)?.[2] === 'proposals';
  if (!admitted) return dispatchCoproducerRouteInternal(request, repository, options);
  if (typeof request.idempotencyKey === 'string' && repository.listConversationAudioRecords) {
    const songId = requireUuid(request.pathname.match(songRoute)[1], 'songId');
    const records = await repository.listConversationAudioRecords(songId);
    if (records.some(record => record.role === 'user' && record.context?.requestKey === request.idempotencyKey)) return dispatchCoproducerRouteInternal(request, repository, options);
  }
  assertComposerDispatchEnabled();
  if (activeCoproducerRequest) throw new HttpError(409, 'coproducer_busy', 'Coproducer is already preparing a proposal. Wait for that request to finish; this message was not sent.');
  activeCoproducerRequest = true;
  try { return await dispatchCoproducerRouteInternal(request, repository, options); }
  finally { activeCoproducerRequest = false; }
}

async function dispatchCoproducerRouteInternal({ method, pathname, body, idempotencyKey, identity, query }, repository, options = {}) {
  const { propose = invokeFoundryCoproducer, loadCatalog = loadPerformanceCatalog, loadAudioWorkbench = listAudioWorkbench, loadReferences = listMusicReferences } = options;
  const genericStatus = pathname.match(/^\/v1\/songs\/([^/]+)\/coproducer\/proposal-requests\/([^/]+)$/);
  if (genericStatus && method === 'GET') {
    const songId = requireUuid(genericStatus[1], 'songId'), requestMessageId = requireUuid(genericStatus[2], 'requestMessageId');
    if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
    return { status: 200, body: await observeCoproducerProposal({ songId, requestMessageId }, { ...options, repository }) };
  }
  const actionRoute = await dispatchConversationAudioRoute({ method, pathname, body, identity, query }, repository, options);
  if (actionRoute) return actionRoute;
  const songMatch = pathname.match(songRoute);
  if (songMatch) {
    const songId = requireUuid(songMatch[1], 'songId');
    const action = songMatch[2];
    if (action === 'history' && method === 'GET') {
      if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
      const history = await repository.getCoproducerHistory(songId);
      const plan = history && repository.getSongPlan ? await repository.getSongPlan(songId) : null;
      return { status: 200, body: { ...(history || { thread: null, messages: [], proposals: [] }), proposalRequests: await listCoproducerProposalStatuses({ songId, history }, { ...options, repository }), recoverableProposals: recoverableSavedOutlines({ songId, history, plan }), invalidProposalRevisions: await listInvalidProposalRevisions({ songId, history, plan, records: await repository.listConversationAudioRecords(songId) }, options.invalidProposalRevisionStore ? { store: options.invalidProposalRevisionStore } : {}) } };
    }
    if (action === 'recover' && method === 'POST') return recoverSavedOutline({ songId, body, repository });
    if (action === 'proposals' && method === 'POST') {
      const input = validateCoproducerRequest(body);
      // An explicit owner veto remains non-mutating in every fallback, including
      // Plan mode and legacy-source contexts. UI mode is not creation authority.
      const selectedAuditionAuthority = input.mode === 'conversation' && input.executeAudio === true
        && input.audioIntent === 'audition' && !!input.alternativeSelection
        && !/^(?:please\s+)?(?:what|why|how|explain|tell me|describe|can you explain|can you tell|do you|does|is|are|should)\b/i.test(input.message)
        && !/\b(?:explain|understand|describe|tell me)\b.*\b(?:how|what|why|whether)\b/i.test(input.message);
      // The explicit saved-alternative audition button authorizes a recording
      // even when its optional direction contains only style adjectives.
      const discussionOnly = hasExplicitMusicCreationVeto(input.message) || input.mode === 'conversation' && input.executeAudio === true
        && !selectedAuditionAuthority && !hasAudioPlanIntent(input) && conversationMusicExecutionDisposition(input.message) === 'discussion';
      const song = await repository.getSong(songId);
      if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
      if (input.executeAudio && (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey))) throw new HttpError(400, 'invalid_idempotency_key', 'An audio conversation requires a stable 8–160 character Idempotency-Key.');
      if (input.alternativeEditSelection && (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey))) throw new HttpError(400, 'invalid_idempotency_key', 'An alternative score edit requires a stable 8–160 character Idempotency-Key.');
      const planningRequestKey = input.mode === 'conversation' && input.executeAudio !== true && typeof idempotencyKey === 'string' && /^[\x21-\x7e]{8,160}$/.test(idempotencyKey);
      const scoreOnlyCandidate = !input.alternativeEditSelection && isScoreOnlyCompositionRequest(input);
      const scoreSource = scoreOnlyCandidate ? await repository.getSongPlan(songId) : null;
      const scoreOnlyRequest = scoreOnlyCandidate && canUseScoreOnlyCanonicalSource(scoreSource?.currentRevision?.document);
      if (scoreOnlyRequest && (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey))) throw new HttpError(400, 'invalid_idempotency_key', 'A canonical score request requires a stable 8–160 character Idempotency-Key.');
      const audioPlanRequest = !discussionOnly && !input.alternativeSelection && !input.alternativeEditSelection && requiresAudioPlanAdmission(input);
      if(input.alternativeSelection){
        if(discussionOnly)throw new HttpError(409,'conversation_discussion_cannot_execute','This message does not authorize generating a recording.');
        assertReinterpretationPerformanceDirection(input.message);
      }
      const beforePersistRequest = audioPlanRequest ? () => {
        try {
          const store = options.audioPlanStore ?? configuredAudioPlanStore();
          if (!store || ['create', 'read', 'update', 'find'].some(method => typeof store[method] !== 'function')) {
            throw Object.assign(new Error('Audio Plan store contract is invalid.'), { code: 'audio_plan_store_contract_invalid' });
          }
          options = { ...options, audioPlanStore: store };
        } catch (error) {
          const admissionDiagnostics = audioPlanAdmissionDiagnostics(error, 'before_request_persistence');
          logAudioPlanAdmissionFailure(admissionDiagnostics);
          throw new HttpError(503, 'audio_plan_setup_unavailable', 'Audio Plan setup is unavailable. This request was not saved or sent to the planner, and no recording began. Your text is still available; submit it after the service configuration is repaired.',
            { phase: 'before_request_persistence', requestPersisted: false, providerDispatched: false, admissionDiagnostics });
        }
      } : undefined;
      let started = await repository.beginCoproducerRequest({ songId, ...input, proposalExecutionVersion: 1,
        ...(typeof idempotencyKey === 'string' && /^[\x21-\x7e]{8,160}$/.test(idempotencyKey) ? { requestKey: idempotencyKey, requestSha256: conversationAudioHash(input) } : {}),
        ...(input.mode === 'conversation' && input.executeAudio !== true ? {compositionExecution: scoreOnlyRequest ? 'score_only' : 'planning_only'} : {}),
        ...(beforePersistRequest ? { beforePersistRequest } : {}) });
      let recoveredResponse = null;
      if(input.alternativeSelection){
        if(!started||started.missingPlan||started.invalidContext)throw new HttpError(409,'reinterpretation_source_unavailable','The selected Song and alternative are unavailable.');
        if(started.stale)throw staleRevisionError(input,started);
        if(started.reused){
          if ((started.message.context?.alternativeAuditionMode ?? null) !== (input.alternativeAuditionMode ?? null))
            throw new HttpError(409, 'conversation_idempotency_conflict', 'This saved audition uses a different recording mode. Recover it with its original request.');
          const records=await repository.listConversationAudioRecords(songId);
          if(records.some(record=>record.context?.requestMessageId?.toLowerCase()===started.message.id.toLowerCase()&&record.context?.audioAction))
            return replayConversationAudioRequest({songId,started,repository,...options,identity});
        }
        const current=started.source?.plan??await repository.getSongPlan(songId),revision=current.currentRevision;
        if(revision.id.toLowerCase()!==input.baseRevisionId.toLowerCase())throw staleRevisionError(input,{currentRevision:revision});
        const selected=selectReinterpretationDraft(revision.document,input.alternativeSelection),written=selected.document.musicalPlan;
        const raw={kind:'reinterpret_recording',label:selected.draft.title,plan:['Generate a recording from the exact selected editable alternative.'],requestedRole:'song',style:written.style,
          tempoBpm:null,durationSeconds:null,sourceAssetId:null,sourceRegionId:null,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,contextReferenceId:null,targetAbc:null,
          lyrics:null,passageReplacement:null,mixEdits:[],instrumental:!written.parts.some(part=>part.kind==='vocal'),blocker:null};
        const compileRecording = input.alternativeAuditionMode === 'complete_score_experiment'
          ? compileFullScoreReinterpretationExperiment : compileReinterpretationRecording;
        let audioAction;
        try {
          audioAction=compileRecording({raw,song,revision,request:{...input,requestKey:idempotencyKey},requestMessageId:started.message.id,selection:input.alternativeSelection});
        } catch (error) {
          if (!(error instanceof HttpError) || !(error.code === 'reinterpretation_edit_not_transmitted'
              || (input.alternativeAuditionMode === 'complete_score_experiment' && error.code === 'full_score_experiment_unavailable'))) throw error;
          // The owner request is already saved. Retain a terminal, replayable
          // limitation instead of leaving it pending or retrying model work.
          audioAction=compileConversationAudioAction({raw:{...raw,kind:'blocked',blocker:error.message.slice(0,1000)},song,revision,
            request:{...input,requestKey:idempotencyKey},requestMessageId:started.message.id,
            audioContext:{songId:song.id,sources:[],regions:[],arrangement:null}});
          audioAction.input={type:'rejected_alternative_audition',request:structuredClone(input),requestSha256:conversationAudioHash(input),
            requestMessageId:started.message.id,providerDispatched:false,outcome:'not_dispatched',error:{code:error.code,message:error.message}};
        }
        audioAction.createdAt=new Date(started.message.createdAt).toISOString();delete audioAction.contentSha256;audioAction.contentSha256=conversationAudioHash(audioAction);
        const prepared={...started,thread:started.thread??{id:started.message.threadId,songId}};
        const notice=await saveConversationAudioAction({action:audioAction,started:prepared,repository});
        let visible;
        try{visible=await executeConversationAudioAction(audioAction,{...options,identity});}
        catch(error){visible=publicConversationAudioAction(audioAction,{status:error?.status<500&&error?.status!==408?'prepared':'outcome_unknown',blocker:String(error.message).slice(0,1000)});}
        return {status:202,body:{thread:prepared.thread,messages:[started.message,notice.message],proposal:null,action:visible,...(started.reused?{reused:true}:{})}};
      }
      if (started?.reused && started.message.context?.proposalExecutionVersion === 1) {
        const generic = await replayCoproducerProposalAdmission({ songId, started }, { ...options, repository });
        if (generic) return generic;
      }
      if (started?.reused) {
        const records = await repository.listConversationAudioRecords(songId);
        const linked = records.filter(record => record.context?.requestMessageId?.toLowerCase() === started.message.id.toLowerCase());
        if (linked.some(record => record.context?.audioAction || record.proposalId) || retainedAudioPlanAdmissionFailure(records, started.message)) return replayConversationAudioRequest({ songId, started, repository, ...options, identity });
        // A lost notice acknowledgement must recover the same retained parent,
        // never route its owner request through another planner/provider.
        const audioStore = options.audioPlanStore ?? configuredAudioPlanStore();
        const audioActionId = stableUuid(`conversation-audio-action:${started.message.id.toLowerCase()}`);
        const retainedAudioPlan = await audioStore.find(songId, audioActionId);
        if (retainedAudioPlan) {
          const notice = await saveConversationAudioAction({ action: retainedAudioPlan.action,
            started: { thread: retainedAudioPlan.immutable.thread, message: started.message }, repository });
          await options.notifyWorker?.().catch(() => {});
          return { status: 202, body: { thread: retainedAudioPlan.immutable.thread, messages: [started.message, notice.message], proposal: null,
            action: publicConversationAudioAction(retainedAudioPlan.action, await observeAudioPlan(retainedAudioPlan.action, options)), reused: true } };
        }
        const delegated = await (options.delegatedStore ?? configuredDelegatedCompositionStore()).find(songId, stableUuid(`conversation-audio-action:${started.message.id.toLowerCase()}`));
        if (delegated) {
          const notice = await saveConversationAudioAction({ action: delegated.action,
            started: { thread: delegated.immutable.thread, message: started.message }, repository });
          await options.notifyWorker?.().catch(() => {});
          return { status: 202, body: { thread: delegated.immutable.thread, messages: [started.message, notice.message], proposal: null,
            action: publicConversationAudioAction(delegated.action, await observeDelegatedComposition(delegated.action, options)), reused: true } };
        }
        // Recover is an explicit same-key POST. It may conclusively stop an
        // unadmitted request, but must never re-admit it or wake a provider.
        const rejected = await audioStore.findRejection?.(songId, audioActionId);
        const ownerSubject = identity?.subject;
        if (rejected && audioPlanRequest && typeof ownerSubject === 'string'
            && sha256Hex(ownerSubject) === rejected.evidence.ownerSubjectSha256
            && rejected.evidence.requestKey === started.message.context?.requestKey
            && rejected.evidence.requestSha256 === started.message.context?.requestSha256
            && !linked.length) {
          await retainAudioPlanParentAbsent({ songId, started, rejection: rejected, repository });
        }
        if (audioPlanRequest && !linked.length && !rejected && typeof ownerSubject === 'string'
            && started.message.context?.requestSha256 === conversationAudioHash(input)
            && started.message.context?.requestKey === idempotencyKey) {
          const configured = aggregateStageBudgetConfiguration(options.aggregateBudgetEnv ?? process.env);
          const policy = configured.policy;
          if (configured.required && policy?.schemaVersion === 2
              && policy.requestBinding.songId.toLowerCase() === songId.toLowerCase()
              && sha256Hex(ownerSubject) === policy.requestBinding.ownerSubjectSha256
              && policy.requestBinding.requestSha256 !== started.message.context.requestSha256) {
            const evidence = { schemaVersion: 1, reason: 'parent_absent_and_request_not_covered',
              songId, actionId: audioActionId, requestMessageId: started.message.id,
              requestKey: idempotencyKey, requestSha256: started.message.context.requestSha256,
              baseRevisionId: started.message.context.baseRevisionId,
              ownerSubjectSha256: sha256Hex(ownerSubject), policyTaskId: policy.taskId,
              policySha256: conversationAudioHash(policy),
              policyRequestSha256: policy.requestBinding.requestSha256 };
            // Recheck this API process's budget configuration just before Blob
            // CAS. The CAS fence protects admissions on other replicas.
            const current = aggregateStageBudgetConfiguration(options.aggregateBudgetEnv ?? process.env);
            if (!current.required || conversationAudioHash(current.policy) !== evidence.policySha256)
              throw new HttpError(503, 'audio_plan_rejection_unconfirmed', 'The financial binding changed during reconciliation. The saved request remains pending.');
            if (typeof audioStore.rejectIfAbsent !== 'function')
              throw new HttpError(503, 'audio_plan_rejection_unconfirmed', 'Pre-admission reconciliation is unavailable. The saved request remains pending.');
            const fenced = await audioStore.rejectIfAbsent(songId, audioActionId, evidence);
            const after = aggregateStageBudgetConfiguration(options.aggregateBudgetEnv ?? process.env);
            if (!after.required || conversationAudioHash(after.policy) !== evidence.policySha256)
              throw new HttpError(503, 'audio_plan_rejection_unconfirmed', 'The financial binding changed during reconciliation. Recover the same saved request to finish its terminal notice.');
            await retainAudioPlanParentAbsent({ songId, started, rejection: fenced, repository });
          }
        }
        const retained = linked.find(record => record.context?.audioProviderResponse);
        if (!retained || linked.some(record => record.context?.audioAction || record.proposalId)) return replayConversationAudioRequest({ songId, started, repository, ...options, identity });
        recoveredResponse = retained.context.audioProviderResponse;
        started = { ...started, thread: { id: started.message.threadId, songId }, source: recoveredResponse.source };
      }
      if (!started) throw new HttpError(404, 'not_found', 'Song was not found.');
      if (started?.missingPlan) throw new HttpError(409, 'song_plan_not_created', 'Create the Song Plan explicitly before requesting a co-producer proposal.');
      if (started?.stale) throw staleRevisionError(input, started);
      if (started?.invalidContext) throw new HttpError(404, 'coproducer_context_not_found', 'The selected contextual object does not belong to this Song or base revision.', { kind: input.context?.kind || null });

      let performerCatalog={enabled:false,profiles:[]};
      if(started.source?.plan?.currentRevision?.document?.composition?.schemaVersion===3 && !started.source.context?.rationalSelection && ['song','plan_revision'].includes(started.source.context?.kind)){
        try{performerCatalog=await loadCatalog();}
        catch{performerCatalog={enabled:false,profiles:[],reason:'The instrument catalog is currently unavailable. Planning and score editing remain available.'};}
      }
      let audioContext = null, audioReferences = [], audioAdmission = null, plannedAudioAction = null, delegatedAdmission = null;
      let preAdmissionPhase = 'source_context';
      try {
        if (input.executeAudio || scoreOnlyRequest) {
          if (recoveredResponse) { audioReferences = recoveredResponse.references; audioContext = recoveredResponse.audioContext; }
          else {
            const [workbench, references] = await Promise.all([loadAudioWorkbench(songId), loadReferences(songId)]);
            audioReferences = references;
            audioContext = conversationAudioContext(workbench, started.source.plan.currentRevision.document, input.context, references, songId);
          }
        }
        if (!recoveredResponse && audioPlanRequest) {
          preAdmissionPhase = 'authority_compilation';
          audioAdmission = buildAudioPlanAdmission({ song, baseRevision: started.source.plan.currentRevision,
            thread: started.thread, message: started.message, request: input, source: started.source,
            references: audioReferences, audioContext });
          if (audioAdmission) plannedAudioAction = audioPlanAction({ song, started, request: input, admission: audioAdmission });
        }
        if (!recoveredResponse && !discussionOnly && (input.executeAudio && explicitNotationWorkflow(input) || scoreOnlyRequest)) {
          preAdmissionPhase = 'authority_compilation';
          delegatedAdmission = buildDelegatedCompositionAdmission({ song, baseRevision: started.source.plan.currentRevision,
            thread: started.thread, message: started.message, request: input, source: started.source, references: audioReferences, audioContext });
          if (scoreOnlyRequest && !delegatedAdmission) throw new HttpError(409, 'delegated_composition_scope_invalid', 'This score request needs an explicit supported source or musical scope before composition can begin. Its saved music is unchanged.');
        }
      } catch (error) {
        // This scope has made reads and pure compilation only. It has not tried
        // to persist a parent, wake a worker or dispatch any planner/audio work.
        if (!recoveredResponse && (audioPlanRequest || scoreOnlyRequest) && !started.reused) {
          await retainAudioPlanNotDispatched({ songId, started, request: input, phase: preAdmissionPhase, error, repository });
        }
        if (!recoveredResponse && !audioPlanRequest && !scoreOnlyRequest && !started.reused) {
          await retainCoproducerProposalNotDispatched({ songId, started, error, phase: preAdmissionPhase }, repository);
        }
        throw error;
      }
      if (audioAdmission && plannedAudioAction) {
        const planned = plannedAudioAction;
        try {
          await admitAudioPlan({ action: planned, admission: audioAdmission, song, started, request: input, audioContext, identity }, options);
        } catch (error) {
          // A store write may have committed before its acknowledgement failed.
          // Never label this boundary unsent or create a retryable terminal notice.
          const admissionDiagnostics = audioPlanAdmissionDiagnostics(error, 'parent_admission');
          logAudioPlanAdmissionFailure(admissionDiagnostics);
          throw new HttpError(503, 'audio_plan_admission_unconfirmed', 'The audio Plan admission could not be confirmed. Your request is saved. Check saved progress before submitting another request.', { admissionDiagnostics });
        }
        let notice;
        try { notice = await saveConversationAudioAction({ action: planned, started, repository }); }
        finally { await options.notifyWorker?.().catch(() => {}); }
        return { status: 202, body: { thread: started.thread, messages: [started.message, notice.message], proposal: null,
          action: publicConversationAudioAction(planned, await observeAudioPlan(planned, options)) } };
      }
      if (!recoveredResponse && !discussionOnly && (input.executeAudio && explicitNotationWorkflow(input) || scoreOnlyRequest)) {
        const admission = delegatedAdmission;
        if (admission) {
          const delegated = delegatedCompositionAction({ song, started, request: input, admission });
          await admitDelegatedComposition({ action: delegated, admission, song, started, request: input, audioContext, identity }, options);
          let notice;
          try { notice = await saveConversationAudioAction({ action: delegated, started, repository }); }
          finally { await options.notifyWorker?.().catch(() => {}); }
          return { status: 202, body: { thread: started.thread, messages: [started.message, notice.message], proposal: null,
            action: publicConversationAudioAction(delegated, await observeDelegatedComposition(delegated, options)) } };
        }
      }
      const canonicalPlanningOnly = !input.alternativeEditSelection && started.message.context?.audioExecution === false && started.message.context?.compositionExecution === 'planning_only' && canUseScoreOnlyCanonicalSource(started.source.plan.currentRevision.document);
      const providerBase = alternativeConversationProviderSource({ source: started.source, input });
      const providerSource={...providerBase, ...(options.invalidProposalRevisionContext ? { invalidProposalRevision: options.invalidProposalRevisionContext } : {}), ...(canonicalPlanningOnly ? {executionPolicy:{kind:'canonical_score_planning_v2'}} : {}), ...(discussionOnly ? { executionPolicy: { kind: 'discussion_only', instructions: 'Answer this conversational question or ask a concise clarification. Return operations:[] and no audioAction. This owner message does not authorize composition, changes, or audio execution.' } } : {}), performerCatalog:publicPerformanceCatalog(performerCatalog), ...(audioContext ? {audioContext} : {})};
      if (!started.reused) {
        return admitCoproducerProposal({ songId, input, started, song, performerCatalog, audioContext,
          audioReferences, providerSource, discussionOnly, canonicalPlanningOnly, planningRequestKey: Boolean(planningRequestKey),
          idempotencyKey: idempotencyKey ?? null, identity: identity ?? null }, { ...options, repository });
      }
      let candidate;
      let providerUsage = null;
      let providerDeployment = null;
      let providerContractNormalization = recoveredResponse?.providerContractNormalization ?? null;
      const correlationId = randomUUID();
      try {
        const generated = recoveredResponse ? { structuredProposal: recoveredResponse.structuredProposal, providerUsage: recoveredResponse.providerUsage, providerDeployment: recoveredResponse.providerDeployment, providerContractNormalization: recoveredResponse.providerContractNormalization } : await propose({ request: discussionOnly ? { ...input, executeAudio: false, audioIntent: undefined } : input, source: providerSource, diagnostic: { messageId: started.message.id, correlationId },
          ...(input.executeAudio || planningRequestKey ? { retainProviderResponse: evidence => repository.recordCoproducerNotice({ songId, threadId: started.thread.id,
            messageId: stableUuid(`conversation-provider-wire:${started.message.id}`), content: 'The provider response evidence is retained for this request.',
            context: { conversationAudio: true, requestMessageId: started.message.id, audioProviderWire: { ...evidence, baseRevisionId: input.baseRevisionId, sourceDocumentSha256: conversationAudioHash(started.source.plan.currentRevision.document) } } }) } : {}) });
        if (generated && typeof generated === 'object' && !Array.isArray(generated) && Object.hasOwn(generated, 'structuredProposal')) {
          candidate = generated.structuredProposal;
          providerUsage = generated.providerUsage ?? null;
          providerDeployment = generated.providerDeployment ?? null;
          providerContractNormalization = generated.providerContractNormalization ?? null;
        } else candidate = generated;
      } catch (error) {
        const terminalBudgetFailure = isKnownCoproducerBudgetFailure(error);
        const notDispatched = isKnownCoproducerNotDispatchedFailure(error);
        if (error.privateTransportDiagnostics) {
          try {
            await repository.recordCoproducerNotice({ threadId: started.thread.id, songId,
              messageId: stableUuid(`conversation-provider-transport:${started.message.id.toLowerCase()}`),
              content: 'Private planner transport diagnostics are retained for this request.',
              context: { conversationAudio: true, requestMessageId: started.message.id, audioProviderTransportFailure: {
                schemaVersion: 1, baseRevisionId: input.baseRevisionId,
                sourceDocumentSha256: conversationAudioHash(started.source.plan.currentRevision.document),
                error: { code: error.code, message: error.message, details: coproducerProviderDiagnostics(error.details) },
                diagnostics: error.privateTransportDiagnostics } } });
          } catch {
            throw new HttpError(503, 'coproducer_transport_evidence_unconfirmed', 'The planner transport result could not be durably confirmed. Its saved request was not repeated.');
          }
        }
        await repository.recordCoproducerNotice({ threadId: started.thread.id, songId,
          messageId: stableUuid(`conversation-provider-failure:${started.message.id.toLowerCase()}`),
          content: terminalBudgetFailure ? coproducerBudgetMessage : notDispatched ? coproducerNotDispatchedMessage : 'The planner did not return a usable proposal. Your request is saved; check its retained result before deciding on another attempt.',
          context: { requestMessageId: started.message.id, providerFailure: {
            stage: 'provider_response', baseRevisionId: input.baseRevisionId,
            sourceDocumentSha256: conversationAudioHash(started.source.plan.currentRevision.document),
            code: error instanceof HttpError ? error.code : 'coproducer_unavailable',
            message: error instanceof HttpError ? String(error.message).slice(0, 2000) : 'The co-producer could not prepare a proposal. Its saved request was not repeated.',
            terminal: terminalBudgetFailure || notDispatched, diagnostics: coproducerProviderDiagnostics(error.details) } } }).catch(() => {});
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, 'coproducer_unavailable', 'The co-producer could not prepare a proposal. Your request is saved.');
      }

      return completeRetainedCoproducerProposal({ songId, input, started, song, performerCatalog, audioContext, audioReferences,
        discussionOnly, canonicalPlanningOnly, planningRequestKey, idempotencyKey, identity, recoveredResponse,
        candidate, providerUsage, providerDeployment, providerContractNormalization, correlationId }, repository, options);
    }
    return null;
  }

  const match = pathname.match(proposalRoute);
  if (!match) return null;
  const proposalId = requireUuid(match[1], 'proposalId');
  if (method === 'POST' && match[2] === 'apply') {
    const input = validateApplyBody(body);
    const result = actionableResult(await repository.applyCoproducerProposal({ proposalId, ...input }));
    return { status: 200, body: { proposal: result.proposal, plan: result.plan, message: result.message } };
  }
  if (method === 'POST' && match[2] === 'dismiss') {
    const input = validateDismissBody(body);
    const result = actionableResult(await repository.dismissCoproducerProposal({ proposalId, ...input }));
    return { status: 200, body: { proposal: result.proposal, message: result.message } };
  }
  return null;
}

/** Shared legacy compiler/save tail. Durable callers enter only after final
 * completion retention; saved response recovery never invokes a provider. */
export async function completeRetainedCoproducerProposal({ songId, input, started, song, performerCatalog, audioContext, audioReferences,
  discussionOnly, canonicalPlanningOnly, planningRequestKey, idempotencyKey, identity, recoveredResponse = null,
  candidate, providerUsage = null, providerDeployment = null, providerContractNormalization = null, correlationId = null }, repository, options = {}) {
      const rawProviderResponse = structuredClone(candidate);
      if ((input.executeAudio || planningRequestKey) && !recoveredResponse) await repository.recordCoproducerNotice({ songId, threadId: started.thread.id,
        messageId: stableUuid(`conversation-provider-response:${started.message.id}`), content: discussionOnly ? 'The discussion response is retained without musical execution authority.' : 'The musical response is saved; preparing its requested action.',
        context: { conversationAudio: true, requestMessageId: started.message.id, audioProviderResponse: { structuredProposal: rawProviderResponse, providerUsage, providerDeployment, ...(providerContractNormalization ? { providerContractNormalization } : {}), source: started.source, audioContext, references: audioReferences } } });
      if (providerContractNormalization) await repository.recordCoproducerNotice({ songId, threadId: started.thread.id,
        messageId: stableUuid(`conversation-contract-normalization:${started.message.id.toLowerCase()}`),
        content: 'The planner response format was converted to the saved operation list without changing any musical values. The original response and both representation hashes are retained.',
        context: { requestMessageId: started.message.id, providerContractNormalization: {
          ...providerContractNormalization, baseRevisionId: input.baseRevisionId,
          sourceDocumentSha256: conversationAudioHash(started.source.plan.currentRevision.document) } } });
      const boundary = normalizeProviderOutlineOrdinals(candidate);
      candidate = boundary.response;
      const sourceBinding = outlineSourceBinding({ document: started.source.plan.currentRevision.document, context: started.source.context,
        materials: input.materials ?? started.source.conversationMaterials ?? started.source.plan.currentRevision.document.conversationDraft?.materials });
      if (boundary.normalization) await repository.recordCoproducerNotice({ songId, threadId: started.thread.id,
        messageId: stableUuid(`conversation-outline-normalization:${started.message.id.toLowerCase()}`),
        content: 'The proposed section order is retained with its original musical choices.',
        context: { requestMessageId: started.message.id, providerNormalization: { structuredProposal: rawProviderResponse,
          normalization: boundary.normalization, sourceBinding, baseRevisionId: input.baseRevisionId } } });
      let compiled, audioAction = null, mixedRaw = null, mixedSpecification = null;
      try {
        if (discussionOnly && (candidate?.operations?.length || candidate?.audioAction != null)) throw new HttpError(409, 'conversation_discussion_cannot_execute', 'This message was discussion, not permission to create or change music. No proposed musical action was executed.');
        if (input.executeAudio && Object.hasOwn(candidate ?? {}, 'audioAction')) {
          const { audioAction: raw, ...proposal } = candidate;
          if (raw !== null) {
            if (!Array.isArray(proposal.operations)) throw new HttpError(502, 'conversation_audio_invalid', 'The musical operations must be a bounded array.');
            if (proposal.operations.length || Array.isArray(raw)) mixedRaw = raw;
            else audioAction = compileConversationAudioAction({raw, song, revision: started.source.plan.currentRevision, request: {...input, ...((input.materials ?? started.source.conversationMaterials) ? { materials: input.materials ?? started.source.conversationMaterials } : {}), requestKey: idempotencyKey}, requestMessageId: started.message.id, audioContext, references: audioReferences, providerUsage, providerDeployment});
          }
          candidate = proposal;
        }
        if (canonicalPlanningOnly && candidate?.operations?.some(operation => ['draft_song_composition','develop_connected_song','create_passage','revise_passage'].includes(operation.type))) throw new HttpError(409, 'canonical_score_request_required', 'A new written score uses the canonical composition request. This planning response cannot create a legacy song template.');
        compiled = compileCoproducerProposal({
          document: started.source.plan.currentRevision.document,
          alternativeEditSelection: input.alternativeEditSelection ?? null,
          response: candidate,
          idSeed: started.message.id,
          baseRevisionId: input.baseRevisionId,
          context: started.source.context,
          performerProfiles: performerCatalog.profiles,
          requestMessage: input.message,
          requestMode: input.mode,
          conversationIdeas: started.source.conversationIdeas || [],
          materials: input.materials || started.source.conversationMaterials || undefined
        });
        if (mixedRaw !== null) {
          const mixed = compileConversationProductionStages({ raw: mixedRaw, compiled,
            compilation: { response: candidate, idSeed: started.message.id, baseRevisionId: input.baseRevisionId,
              context: started.source.context, performerProfiles: performerCatalog.profiles, requestMessage: input.message,
              requestMode: input.mode, conversationIdeas: started.source.conversationIdeas || [],
              materials: input.materials || started.source.conversationMaterials || null }, song,
            revision: started.source.plan.currentRevision,
            request: { ...input, ...((input.materials ?? started.source.conversationMaterials) ? { materials: input.materials ?? started.source.conversationMaterials } : {}), requestKey: idempotencyKey },
            requestMessageId: started.message.id, createdAt: new Date(started.message.createdAt).toISOString(), identity, audioContext,
            references: audioReferences, providerUsage, providerDeployment });
          audioAction = mixed.action; mixedSpecification = mixed.specification;
        }
      }
      catch (error) {
        // Keep the already-paid response privately in the Song's durable history
        // so validation can be diagnosed and replayed without another model call.
        const retained = await repository.recordCoproducerNotice({
          threadId: started.thread.id, songId,
          ...(options.durableProposalRequest ? { messageId: stableUuid(`coproducer-validation-failure:${started.message.id.toLowerCase()}`) } : {}),
          content: 'I could not turn that response into a safe, valid Plan proposal. Your request and validation evidence are saved. Nothing was changed or automatically retried.',
          context: { failure: {
            stage: 'proposal_validation', messageId: started.message.id,
            baseRevisionId: input.baseRevisionId, providerUsage, providerDeployment,
            structuredProposal: rawProviderResponse, sourceBinding,
            ...(providerContractNormalization ? { providerContractNormalization } : {}),
            ...(boundary.normalization ? { normalization: boundary.normalization } : {}),
            validationError: { code: error?.code || 'proposal_validation_exception', message: String(error?.message || 'Unknown validation error').slice(0, 2000) }
          } }
        }).catch(() => {});
        throw new HttpError(422, 'coproducer_invalid_proposal', 'Luna’s structured proposal did not pass Song Plan validation. Your request is saved; nothing was changed.', {
          messageId: started.message.id,
          correlationId: providerUsage?.diagnostics?.correlationId || correlationId,
          providerRequestId: providerUsage?.diagnostics?.providerRequestId || null,
          attemptCount: 1,
          validationEvidenceRetained: !!retained
        });
      }
      if (audioAction) {
        // Persist the complete immutable graph before making its conversation
        // notice discoverable to the background supervisor. A lost notice ACK
        // recovers this exact graph instead of composing or generating again.
        if (mixedSpecification) {
          const savedGraph = await (options.productionStages ?? configuredProductionStages()).createMixed({ specification: mixedSpecification });
          audioAction = savedGraph.candidate.action;
        }
        let notice;
        try { notice = await saveConversationAudioAction({ action: audioAction, started, repository }); }
        finally { if (['contextual_part', 'recorded_passage_replacement', 'production_stages'].includes(audioAction.input?.type)) await options.notifyWorker?.().catch(() => {}); }
        let visible;
        try { visible = ['contextual_part', 'recorded_passage_replacement', 'production_stages'].includes(audioAction.input?.type) ? publicConversationAudioAction(audioAction) : await executeConversationAudioAction(audioAction, { ...options, identity }); }
        catch (error) {
          // Admission may have committed before its ACK was lost. Keep the exact
          // request, then let read-only status reconcile it; never start anew.
          visible = publicConversationAudioAction(audioAction, { status: error?.status < 500 && error?.status !== 408 ? 'prepared' : 'outcome_unknown', blocker: String(error?.message || 'Execution admission is unconfirmed. The saved request has not been repeated.').slice(0, 1000) });
        }
        return { status: 202, body: { thread: started.thread, messages: [started.message, notice.message], proposal: null, action: visible } };
      }
      const saved = await repository.saveCoproducerProposal({
        songId,
        ...(options.durableProposalRequest ? { durableProposalRequest: options.durableProposalRequest } : {}),
        threadId: started.thread.id,
        userMessageId: started.message.id,
        baseRevisionId: input.baseRevisionId,
        compiled,
        assistantContent: coproducerAssistantContent(compiled),
        providerUsage,
        providerDeployment,
        ...(boundary.normalization ? { recoveryContext: { kind: 'provider_outline_normalization', structuredProposal: rawProviderResponse,
          normalization: boundary.normalization, sourceBinding, requestMessageId: started.message.id, baseRevisionId: input.baseRevisionId } } : {})
      });
      if (saved?.invalidRequest) throw new HttpError(409, 'coproducer_request_unavailable', 'The saved user request is no longer available to attach to a proposal.');
      if (saved?.stale) throw staleRevisionError(input, saved);
      // Connected music is persisted as an unaccepted working draft. Its
      // compiler and Apply integrity must preserve all explicitly kept music.
      const draftOperation = compiled.operations[0];
      const autosaveDraft = draftOperation?.type === 'develop_connected_song'
        || (draftOperation?.type === 'set_outline' && isConversationOutlineReplaceable(compiled.beforeDocument));
      if (options.durableProposalRequest && saved.proposal.status !== 'proposed') {
        const plan = await repository.getSongPlan(songId);
        return { status: 200, body: { thread: saved.thread, messages: [started.message, saved.message], proposal: saved.proposal, plan,
          draftSaved: saved.proposal.status === 'applied' && plan?.currentRevision?.id?.toLowerCase() === saved.proposal.appliedRevisionId?.toLowerCase(), reused: true } };
      }
      if (input.mode === 'conversation' && compiled.operations.length === 1 && autosaveDraft) {
        const appliedResult = await repository.applyCoproducerProposal({ proposalId: saved.proposal.id, baseRevisionId: input.baseRevisionId, workingDraft: true, ...(options.durableProposalRequest ? { durableRequestMessageId: started.message.id } : {}) });
        if (options.durableProposalRequest && appliedResult?.notActionable && appliedResult.proposal?.status === 'applied') {
          const plan = await repository.getSongPlan(songId);
          return { status: 200, body: { thread: saved.thread, messages: [started.message, saved.message], proposal: appliedResult.proposal, plan,
            draftSaved: plan?.currentRevision?.id?.toLowerCase() === appliedResult.proposal.appliedRevisionId?.toLowerCase(), reused: true } };
        }
        const applied = actionableResult(appliedResult);
        return {
          status: 201,
          body: { thread: saved.thread, messages: [started.message, saved.message, applied.message], proposal: applied.proposal, plan: applied.plan, draftSaved: true }
        };
      }
      return {
        status: 201,
        body: { thread: saved.thread, messages: [started.message, saved.message], proposal: saved.proposal }
      };
}
