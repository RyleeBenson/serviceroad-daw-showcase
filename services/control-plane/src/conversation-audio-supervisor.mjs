import { providerDispatchEnabled } from './provider-dispatch.mjs';

// Schedule only already admitted contextual, passage and mixed actions. Their persisted child-stage
// CAS and immutable receipts, not this process-local scheduler, own execution.
// A browser GET never advances work. Completed transcription admission is also
// drained here, independently of a musical action being completed or parked.
// Empty action/admission scans go idle until /notify/restart.
export function createConversationAudioSupervisor({
  enabled = providerDispatchEnabled,
  serviceFactory = async () => {
    const repository = await import('./coproducer-repository.mjs');
    const api = await import('./conversation-audio-api.mjs');
    return {
      list: repository.listUnfinishedConversationAudioActions,
      advance: api.executeConversationAudioAction,
      record: repository.recordConversationAudioOutcome
    };
  },
  observeParkedChildren = async options => (await import('./conversation-audio-child-observation.mjs')).observeParkedConversationAudioChildren(options),
  reconcileSourceDevelopment = async options => (await import('./source-development-reconciliation.mjs')).reconcileSourceDevelopmentObservations(options),
  reconcileTranscription = async () => (await import('./completed-transcription-reconciliation.mjs')).reconcileCompletedTranscriptionAdmission(),
  advanceStemStages = async options => (await import('./stem-stage-jobs.mjs')).advanceStemSeparationStages(options),
  notifyWorker = async () => ({ state: 'not_configured' }),
  intervalMs = 3000,
  maxDelayMs = 30000,
  shutdownMs = 25000,
  onError = () => {}
} = {}) {
  let service, timer, pending, started = false, stopping = false, wakeAgain = false;
  const localLifetime = new AbortController();
  let actionWakeVersion = 0;
  let cursor = null, sweepHasPending = false, sweepLastError = null, lastError = null, retryDelayMs = intervalMs;
  let unfinishedObserved = false;
  let stemCursor = null, stemSweepHasPending = false, stemPending = false, stemActivePending = false, stemSweepActive = false, stemWakeVersion = 0;
  let childCursor = null, childSweepPending = false, childObservationPending = false, childWakeVersion = 0;
  let nativeCursor = null, nativeSweepPending = false, sourceDevelopmentPending = false, nativeWakeVersion = 0;
  let transcriptionAdmission = { status: 'not_checked', pending: false };
  const parked = new Set();
  const isEnabled = () => typeof enabled === 'function' ? enabled() : Boolean(enabled);
  const terminal = new Set(['succeeded', 'kept', 'failed', 'cancelled']);
  const waiting = new Set(['prepared', 'accepted', 'queued', 'running', 'saving', 'finalizing']);
  function schedule(delay) {
    if (timer || stopping || !started) return;
    timer = setTimeout(() => { timer = undefined; void pump(); }, delay);
    timer.unref?.();
  }
  async function pump() {
    if (stopping || !started) return;
    if (pending) { wakeAgain = true; return pending; }
    pending = (async () => {
      try {
        // Cleanup is safe with inference dispatch disabled. It can observe one
        // exact old execution and reconcile an already completed receipt only.
        // Failures retain admission and retry observation; they never unpark an
        // uncertain musical action or prevent unrelated action observations.
        try {
          transcriptionAdmission = await reconcileTranscription();
          if (!transcriptionAdmission || typeof transcriptionAdmission.pending !== 'boolean') throw new Error('transcription_admission_invalid_observation');
        } catch (error) {
          transcriptionAdmission = { status: 'observation_unavailable', pending: true,
            errorCode: String(error?.code || 'transcription_admission_observation_failed') };
          onError(error);
        }
        // Exact already-admitted native accounting survives a stale/terminal
        // parent and provider disablement. This cleanup cannot Start or import.
        sourceDevelopmentPending = false;
        try {
          const version = nativeWakeVersion;
          const page = await reconcileSourceDevelopment({cursor:nativeCursor,limit:16});
          if (!page || typeof page.pending !== 'boolean') throw new Error('source_development_observation_invalid_page');
          for (const error of page.errors ?? []) onError(Object.assign(new Error('An existing native accounting observation remains unavailable.'),{code:error.code}),{songId:error.songId,actionId:error.actionId,phase:'observe'});
          nativeSweepPending ||= page.pending;
          if (version !== nativeWakeVersion) { nativeCursor=null;sourceDevelopmentPending=true; }
          else { nativeCursor=page.cursor??null;sourceDevelopmentPending=Boolean(nativeCursor)||nativeSweepPending;if(!nativeCursor)nativeSweepPending=false; }
        } catch(error) { sourceDevelopmentPending=true;onError(error); }
        // Explicit normal-app estimates share this existing worker's cadence,
        // restart scan and wake path. Their shared stage owns execution and
        // unknown admission is never released or resubmitted by this scheduler.
        stemPending = false; stemActivePending = false;
        {
          try {
            const observedWakeVersion = stemWakeVersion;
            const stemPage = await advanceStemStages({ cursor: stemCursor, limit: 16, allowDispatch: isEnabled() });
            if (!stemPage || typeof stemPage.pending !== 'boolean') throw new Error('stem_stage_invalid_page');
            for (const item of stemPage.errors ?? []) onError(Object.assign(new Error('A saved stem request could not be advanced.'), { code: item.code }), { songId: item.songId, actionId: item.candidateId });
            stemSweepHasPending ||= stemPage.pending;
            stemSweepActive ||= stemPage.active === true;
            // A newly admitted UUID can sort before an in-flight page cursor.
            // A wake therefore restarts discovery rather than strand that job.
            if (observedWakeVersion !== stemWakeVersion) {
              stemCursor = null; stemPending = true; stemActivePending = true;
            } else {
              stemCursor = stemPage.cursor ?? null;
              stemPending = Boolean(stemCursor) || stemSweepHasPending;
              stemActivePending = Boolean(stemCursor) || stemSweepActive;
              if (!stemCursor) { stemSweepHasPending = false; stemSweepActive = false; }
            }
          } catch (error) { stemPending = true; onError(error); }
        }
        // Independently observe already parked parent/child receipts. Internal
        // observation epochs are not owner Continue authority; discovery below
        // still advances only through the unchanged original-action gates.
        childObservationPending = false;
        if (!stopping && isEnabled()) {
          try {
            const version = childWakeVersion;
            const childPage = await observeParkedChildren({ cursor: childCursor, limit: 16 });
            if (!childPage || typeof childPage.pending !== 'boolean' || typeof childPage.woke !== 'boolean') throw new Error('conversation_child_observation_invalid_page');
            for (const error of childPage.errors ?? []) onError(Object.assign(new Error('A retained child observation remains unavailable.'), { code: error.code }), { songId: error.songId, actionId: error.actionId, actionType: 'audio_plan', phase: 'observe' });
            childSweepPending ||= childPage.pending;
            if (version !== childWakeVersion) { childCursor = null; childObservationPending = true; }
            else {
              childCursor = childPage.cursor ?? null;
              childObservationPending = Boolean(childCursor) || childSweepPending;
              if (!childCursor) childSweepPending = false;
            }
            if (childPage.woke) { actionWakeVersion += 1; cursor = null; parked.clear(); }
          } catch (error) { childObservationPending = true; onError(error); }
        } else { childCursor = null; childSweepPending = false; }
        const observedActionWakeVersion = actionWakeVersion;
        let page = { items: [], nextCursor: null };
        if (isEnabled()) {
          service ??= await serviceFactory();
          page = await service.list({ limit: 16, cursor });
        }
        if (!page || !Array.isArray(page.items)) throw new Error('conversation_audio_invalid_job_page');
        for (const { action, threadId, outcomeEpoch, audioPlanOwnerContinuation } of page.items) {
          if (stopping || !isEnabled()) break;
          if (!['contextual_part', 'recorded_passage_replacement', 'production_stages', 'delegated_composition', 'audio_plan'].includes(action?.input?.type)) continue;
          // A wake may admit a newer continuation while this epoch is awaiting
          // advance/record. Its old receipt must not park the newer epoch.
          // Legacy callers without an epoch retain one stable per-action key.
          const parkingKey = JSON.stringify([String(action.id).toLowerCase(), typeof outcomeEpoch === 'string' ? outcomeEpoch.toLowerCase() : null]);
          if (parked.has(parkingKey)) continue;
          let phase = 'advance';
          try {
            // advance must reconcile shared receipts before admitting any child;
            // unknown external outcomes must never become a new generation here.
            const state = await service.advance(action, { notifyWorker, signal: localLifetime.signal, audioPlanOutcomeEpoch:outcomeEpoch, audioPlanOwnerContinuation });
            if (terminal.has(state?.status)) {
              phase = 'record';
              await service.record({ action, threadId, outcomeEpoch, state: state.status === 'kept' ? { ...state, status: 'succeeded' } : state });
            } else if (waiting.has(state?.status)) {
              sweepHasPending = true;
            } else {
              // A required choice, runtime block or unknown outcome needs explicit
              // reconciliation. Park only after retaining its durable evidence.
              phase = 'record';
              await service.record({ action, threadId, outcomeEpoch, state: ['blocked', 'outcome_unknown'].includes(state?.status)
                ? state : { ...state, status: 'outcome_unknown', blocker: 'The saved action has an unrecognized execution state; no work was repeated.' } });
              parked.add(parkingKey);
              if (action.input.type === 'audio_plan') {
                childWakeVersion += 1; childCursor = null; childObservationPending = true;
              }
            }
          } catch (error) {
            // One failed observation must not restart this page and starve later
            // actions. Retry discovery on the next sweep, with the same persisted
            // authority/receipt gates; never complete, park or resubmit it here.
            sweepHasPending = true;
            sweepLastError = String(error?.code || 'conversation_audio_worker_failed');
            lastError = sweepLastError;
            onError(error, { songId: action.songId, actionId: action.id, actionType: action.input.type, phase,
              noticeId: error?.details?.noticeId ?? error?.details?.messageId });
          }
        }
        // A Continue can target an action behind this page's cursor. Do not
        // let an older in-flight page overwrite wake's discovery restart.
        const actionDiscoveryRestarted = observedActionWakeVersion !== actionWakeVersion;
        cursor = actionDiscoveryRestarted ? null : page.nextCursor ?? null;
        if (actionDiscoveryRestarted) sweepHasPending = true;
        const actionPending = isEnabled() && (Boolean(cursor) || sweepHasPending);
        const repeat = actionPending || stemPending || transcriptionAdmission.pending || childObservationPending || sourceDevelopmentPending;
        unfinishedObserved = repeat;
        // Keep an item failure visible through the rest of this sweep and any
        // partial clean sweep. Only a complete clean sweep clears that error.
        lastError = sweepLastError ?? transcriptionAdmission.errorCode ?? (cursor ? lastError : null);
        if (!cursor) { sweepHasPending = false; sweepLastError = null; }
        retryDelayMs = intervalMs;
        // Retained admission keeps observation alive after an action is parked,
        // after browser close, and after worker restart. No additional timer or
        // polling framework is introduced; idle cleanup uses the existing cap.
        if (repeat) schedule(actionPending || stemActivePending ? intervalMs : maxDelayMs);
      } catch (error) {
        lastError = String(error?.code || 'conversation_audio_worker_failed');
        onError(error);
        schedule(retryDelayMs);
        retryDelayMs = Math.min(maxDelayMs, Math.max(intervalMs, retryDelayMs * 2));
      }
    })();
    try { await pending; }
    finally {
      pending = undefined;
      if (wakeAgain && !stopping) { wakeAgain = false; schedule(0); }
    }
  }
  function wake() {
    if (stopping || !started) return;
    parked.clear();
    actionWakeVersion += 1; cursor = null;
    childWakeVersion += 1; childCursor = null;
    stemWakeVersion += 1; stemCursor = null;
    nativeWakeVersion += 1; nativeCursor = null;
    if (timer) clearTimeout(timer);
    timer = undefined;
    void pump();
  }
  return {
    start() { if (started) return; started = true; wake(); },
    wake,
    pump,
    status: () => ({ enabled: isEnabled(), started, stopping, active: Boolean(pending), unfinishedObserved, retryPending: Boolean(timer), lastError,
      transcriptionAdmission: { ...transcriptionAdmission }, stemPending, childObservationPending, sourceDevelopmentPending }),
    async stop() {
      stopping = true;
      // Abort this process's local preparation/child lifetime only. Observers
      // receive no signal and no admitted remote job is cancelled here.
      if (!localLifetime.signal.aborted) localLifetime.abort(new Error('Conversation audio worker is stopping.'));
      if (timer) clearTimeout(timer);
      timer = undefined;
      // Stop scheduling, not the already admitted renderer/separation operation.
      // The shared stage retains an unknown outcome if this process must exit.
      if (pending) {
        let deadline;
        await Promise.race([pending, new Promise(resolve => { deadline = setTimeout(resolve, shutdownMs); deadline.unref?.(); })]);
        clearTimeout(deadline);
      }
    }
  };
}
