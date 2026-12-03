import { sha256Hex, stableJson, stableUuid } from './domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const sqlTime = value => value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
// Transcription identities retain canonical decimal strings; source preparation
// retains safe numeric sample coordinates. Compare exactly, without coercion.
const exactSampleBound = (value, bound) => Number.isSafeInteger(bound) && bound >= 0
  && typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value) && value === String(bound);
const pending = value => Object.entries(value ?? {}).some(([key, item]) => item != null && item !== false
  && /^(?:pending|worker|executionLease|ownerLease|continuation)|Lease$/.test(key));
const sameSource = (a, b) => a && b && same(a.assetId, b.assetId) && a.regionId === b.regionId
  && digest(a.sha256) && a.sha256 === b.sha256 && ['startSample', 'endSample', 'sampleRateHz'].every(key => a[key] === b[key]);

function parkedEpoch(action, records, updatedAt) {
  if (!Array.isArray(records) || !time(updatedAt)) return null;
  const notices = records.filter(row => row.role === 'assistant' && row.kind === 'notice');
  const originals = notices.filter(row => same(row.context?.audioAction?.id, action.id));
  if (originals.length !== 1 || hash(originals[0].context.audioAction) !== hash(action)) return null;
  const original = originals[0], bound = row => same(row.threadId, original.threadId) && same(row.context?.requestMessageId, action.requestMessageId);
  const resumes = notices.filter(row => bound(row) && same(row.context?.conversationAudioResume?.actionId, action.id));
  const owner = resumes.at(-1) ?? original;
  const wake = notices.filter(row => bound(row) && same(row.context?.conversationAudioObservation?.actionId, action.id)
    && same(row.context.conversationAudioObservation.ownerOutcomeEpoch, owner.id) && row.context.conversationAudioObservation.wake === true).at(-1);
  const epoch = wake ?? owner, outcome = notices.filter(row => bound(row) && same(row.context?.conversationAudioOutcome?.actionId, action.id)).at(-1);
  const saved = outcome?.context.conversationAudioOutcome, a = sqlTime(outcome?.createdAt), b = sqlTime(epoch.createdAt);
  return saved?.status === 'blocked' && saved.canContinue === false && saved.error?.code === 'conversation_transcription_required'
    && !saved.output && (same(saved.outcomeEpoch, epoch.id) || saved.outcomeEpoch == null && !wake && !resumes.length)
    && Number.isFinite(a) && Number.isFinite(b) && a >= b && a >= Date.parse(updatedAt) ? epoch.id : null;
}

function completedBefore(attempt, before, planner = false) {
  const evidence = attempt?.completion?.evidence;
  const end = planner && !Object.hasOwn(attempt, 'completedAt') ? evidence?.completedAt : attempt?.completedAt;
  return attempt?.status === 'completed' && !attempt.failure && attempt.requestSha256 === hash(attempt.request)
    && attempt.completionSha256 === hash(attempt.completion) && evidence?.status === 'completed' && evidence.outcome !== 'unknown'
    && evidence.transportError == null && evidence.responseRead == null && time(evidence.dispatchedAt) && time(evidence.completedAt)
    && Date.parse(evidence.dispatchedAt) <= Date.parse(evidence.completedAt) && time(end)
    && Date.parse(end) >= Date.parse(evidence.completedAt) && Date.parse(end) <= Date.parse(before);
}

// This is intentionally limited to the pre-authoring, one-step legacy source
// attachment failure. A terminal parent label alone says nothing about a child.
function retainedContext({ action, record, state, ownerSubject, records, continuation, locallyActive }) {
  if (locallyActive !== false || typeof ownerSubject !== 'string' || !ownerSubject
      || record?.immutable?.executionIdentity?.subject !== ownerSubject
      || action?.kind !== 'audio_plan' || action.input?.type !== 'audio_plan'
      || record?.version !== 1 || record.kind !== 'audio_plan' || record.id !== action.id || record.songId !== action.songId
      || record.actionSha256 !== hash(action) || record.actionSha256 !== hash(record.action)
      || record.immutableSha256 !== hash(record.immutable) || record.planSha256 !== hash(record.plan)
      || record.phase !== 'generating_step' || record.error?.status !== 'blocked' || record.error.canContinue !== false
      || record.error.code !== 'conversation_transcription_required' || state?.status !== 'blocked' || state.canContinue !== false
      || state.error?.code !== record.error.code || state.activeStepId !== record.activeStepId
      || state.output || state.outputs?.length || state.childExecution || state.transcriptionObservation
      || state.children?.length || state.sourceSoundReview || state.sourceSoundRecovery
      || continuation && continuation.status !== 'settled' || pending(record)
      || record.sourceSoundPreviews?.length || record.sourceSoundCandidates?.length
      || record.plan?.steps?.length !== 1 || Object.keys(record.steps ?? {}).length !== 1
      || Object.keys(record.attempts ?? {}).join() !== 'planning' || (record.attemptHistory ?? []).length) return null;
  const step = record.plan.steps[0], saved = record.steps[step.id], music = saved?.music;
  if (step.id !== record.activeStepId || step.operation?.kind !== 'reinterpret_recording' || saved?.status !== 'running'
      || Object.keys(saved).some(key => !['status', 'blocker', 'music'].includes(key))
      || state.steps?.length !== 1 || state.steps[0].id !== step.id || state.steps[0].status !== 'running'
      || state.steps[0].output || state.steps[0].actionId || state.steps[0].accepted
      || music?.version !== 'audio-plan-musical-work-v1' || music.planId !== action.id || music.stepId !== step.id
      || music.stage !== 'preparing_source' || music.stageSha256 !== hash(music.stage)
      || Object.keys(music).some(key => !['version', 'planId', 'stepId', 'stage', 'stageSha256', 'attempts',
        'sources', 'sourcesSha256', 'sourceListening', 'sourceListeningSha256', 'sourceListeningGate', 'sourceListeningGateSha256',
        'sourceListeningSelection', 'sourceListeningSelectionSha256', 'sourcePreparation', 'sourcePreparationSha256'].includes(key))
      || ['sources', 'sourceListening', 'sourceListeningGate', 'sourceListeningSelection', 'sourcePreparation'].some(key => !music[key] || music[`${key}Sha256`] !== hash(music[key]))
      || music.sourceListeningGate.status !== 'ready' || !Array.isArray(music.sourceListeningGate.entries)
      || !music.sourceListeningGate.entries.length || music.sourceListeningGate.entries.some(entry => entry.status !== 'ready' || entry.outcome !== 'completed')) return null;
  const selection = music.sourceListeningSelection, prep = music.sourcePreparation;
  const { selectionSha256, ...selectionBody } = selection;
  const revision = record.checkpoint?.plan?.currentRevision ?? record.immutable.baseRevision;
  if (selectionSha256 !== hash(selectionBody) || selection.planId !== action.id || selection.stepId !== step.id
      || !sameSource(selection.source, prep.source) || !same(prep.sourceAssetId, prep.source.assetId) || prep.sourceRegionId !== prep.source.regionId
      || prep.schemaVersion !== 1 || !same(prep.songId, action.songId) || prep.status !== 'pending' || prep.stage !== 'attaching_transcription'
      || prep.attemptStatus !== 'completed' || prep.failure != null || prep.observationPending !== false || pending(prep)
      || !same(prep.baseRevisionId, revision?.id) || !same(prep.attachment?.beforeRevisionId, revision.id)
      || hash(prep.attachment.beforeDocument) !== hash(revision.document) || !time(prep.updatedAt) || !time(record.updatedAt)
      || Date.parse(prep.updatedAt) > Date.parse(record.updatedAt)
      || prep.actionId !== stableUuid(`audio-plan-reinterpretation-source:v1:${action.id}:${record.planSha256}:${step.id}`)
      || prep.preparationId !== stableUuid(`conversation-source-preparation:v1:${action.songId.toLowerCase()}:${prep.actionId}`)
      || prep.requestId !== stableUuid(`conversation-source-transcription:v1:${prep.preparationId}:${hash(prep.source)}`)
      || prep.execution?.dispatchAcknowledged !== true || prep.execution.workerTerminalRecorded !== true
      || typeof prep.execution.id !== 'string' || typeof prep.execution.name !== 'string'
      || !prep.execution.id.endsWith(`/executions/${prep.execution.name}`)) return null;
  const stage = `reinterpret:${step.id}:source_phrase:${music.sourceListening.receiptSha256?.slice(0, 16)}`;
  const entries = Object.entries(music.attempts ?? {}), prior = entries[0]?.[1], receipt = selection.stageReceipt;
  if (entries.length !== 1 || entries[0][0] !== stage || prior.stage !== stage
      || prior.attemptId !== stableUuid(`audio-plan-musical-stage:v1:${action.id}:${step.id}:${stage}:${prior.requestSha256}`)
      || receipt?.stage !== stage || receipt.attemptId !== prior.attemptId || receipt.requestSha256 !== prior.requestSha256
      || receipt.completionSha256 !== prior.completionSha256 || receipt.responseSha256 !== hash(prior.completion?.value)
      || !completedBefore(prior, prep.updatedAt) || !completedBefore(record.attempts.planning, prep.updatedAt, true)) return null;
  const epochId = parkedEpoch(action, records, record.updatedAt);
  return epochId ? { prep, stepId: step.id, epochId } : null;
}

/** Pure proof for a presentation correction, not attachment/retry authority. */
export function inspectAudioPlanParkedSourceStep(context) {
  try {
    const retained = retainedContext(context);
    if (!retained) return null;
    const { prep, stepId, epochId } = retained, attempt = context.attempt, identity = attempt?.identity, execution = attempt?.execution;
    if (attempt?.status !== 'completed' || attempt.slotReleased !== true || attempt.slotReconciled !== true
        || attempt.terminalReconciled !== true || attempt.slotReconciliationPending !== false || attempt.observationPending === true
        || !attempt.result || attempt.failure || !same(identity?.songId, context.action.songId) || identity.requestId !== prep.requestId
        || !same(identity.baseRevisionId, prep.baseRevisionId) || !same(identity.refId, prep.referenceId)
        || identity.referenceSha256 !== prep.referenceContentHash || identity.sourceSha256 !== prep.source.sha256
        || ['startSample', 'endSample'].some(key => !exactSampleBound(identity.selection?.[key], prep.source[key]))
        || prep.source.endSample <= prep.source.startSample || !Number.isSafeInteger(prep.source.sampleRateHz)
        || prep.source.sampleRateHz < 1 || prep.source.sampleRateHz > 768000 || identity.selection?.sampleRateHz !== prep.source.sampleRateHz
        || identity.options?.transport !== 'azure-containerapps-job-blob-v1' || !digest(identity.providerConfigSha256)
        || execution?.id !== prep.execution.id || execution.name !== prep.execution.name || execution.status !== 'Succeeded'
        || execution.terminalVerified !== true || execution.workerTerminalRecorded !== true || execution.dispatchAcknowledged !== true
        || execution.observationPending !== false) return null;
    return { version: 'song-parked-source-step-observation-v1', songId: context.action.songId, actionId: context.action.id,
      activeStepId: stepId, requestId: prep.requestId, preparationActionId: prep.actionId, executionId: execution.id,
      recordSha256: hash(context.record), preparationSha256: hash(prep), identitySha256: hash(identity),
      attemptSha256: hash(attempt), schedulerEpochId: epochId, outstandingExecution: false, observationOnly: true };
  } catch { return null; }
}

async function readAttempt(request) {
  const { createConfiguredAudioTranscriptionRuntime } = await import('./audio-transcription-runtime.mjs');
  const { createAudioTranscriptionAttempts } = await import('./audio-transcription-attempts.mjs');
  const { createCompositionEvidenceStore } = await import('./composition-evidence-store.mjs');
  const runtime = await createConfiguredAudioTranscriptionRuntime();
  const evidence = createCompositionEvidenceStore({ namespace: 'transcription-provider-evidence', historicalReader: null });
  // No hydration, append capability, provider function, recovery or dispatch.
  const evidenceStore = { readEvent: evidence.readEventReadOnly };
  return createAudioTranscriptionAttempts({ jobTransport: runtime.jobTransport, evidenceStore }).read({ ...request, observeExecution: true });
}

export async function observeAudioPlanParkedSourceStep({ action, state, ownerSubject, records, continuation, readRecord, readRecords, isLocallyActive, readSourceAttempt = readAttempt }) {
  if (state?.status !== 'blocked' || state.canContinue !== false || state.error?.code !== 'conversation_transcription_required') return null;
  try {
    const record = await readRecord(), context = { action, state, ownerSubject, records, continuation, record, locallyActive: isLocallyActive() };
    const retained = retainedContext(context);
    if (!retained) return null;
    const attempt = await readSourceAttempt({ songId: action.songId, requestId: retained.prep.requestId });
    const currentRecords = await readRecords();
    const proof = inspectAudioPlanParkedSourceStep({ ...context, records: currentRecords, attempt, locallyActive: isLocallyActive() });
    if (!proof || hash(await readRecord()) !== proof.recordSha256 || isLocallyActive()) return null;
    return { proof, state: { ...state, steps: state.steps.map(step => step.id === proof.activeStepId ? { ...step, status: 'blocked' } : step) } };
  } catch { return null; }
}
