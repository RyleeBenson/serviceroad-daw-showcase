import test from 'node:test';
import assert from 'node:assert/strict';
import { observeParkedConversationAudioChildren } from '../src/conversation-audio-child-observation.mjs';
import { createConversationAudioSupervisor } from '../src/conversation-audio-supervisor.mjs';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';

const copy = structuredClone;
const hash = value => sha256Hex(stableJson(value));
const id = label => stableUuid(`child-operation-routing-test:${label}`);
const now = Date.parse('2026-10-26T21:11:50Z');

// Synthetic journals reproduce the sanitized, stable live routing selectors;
// they are not copies of the private native request, its audio or its proof.
function fixture(kind = 'source_developed_recording') {
  const action = { id: id('action'), songId: id('song'), requestMessageId: id('request'), input: { type: 'audio_plan' } };
  const stepId = 'existing-recording';
  const parent = { id: action.id, songId: action.songId, action: copy(action), actionSha256: hash(action),
    immutable: { thread: { id: id('thread') } }, phase: 'generating_step', activeStepId: stepId,
    plan: { steps: [{ id: stepId, operation: { kind } }] },
    steps: { [stepId]: { status: 'running', music: { version: 'audio-plan-musical-work-v1', planId: action.id,
      stepId, attempts: {}, stage: 'source_development_generating' } } },
    error: { code: 'InvalidRange' }, nativeResultRecovery: null };
  const item = { action, threadId: parent.immutable.thread.id, ownerOutcomeEpoch: id('accepted-owner-resume'),
    parkedOutcomeId: id('parked-outcome'), ownerEpochCreatedAt: '2026-10-26T20:48:13.028Z',
    parkedOutcome: { status: 'blocked', blocker: 'Original saved failure' } };
  const calls = { finds: 0, projections: 0, preparations: 0, notices: [] };
  const forbidden = async () => { throw Error('Unexpected provider, performance or publication call'); };
  const deps = { list: async () => ({ items: [item], nextCursor: null }),
    store: { find: async () => { calls.finds++; return copy(parent); } },
    record: async input => { calls.notices.push(copy(input)); return { message: { id: input.messageId } }; },
    observeParent: async () => { calls.projections++; throw Error('Unexpected parent projection'); },
    readPreparation: async () => { calls.preparations++; throw Error('Unexpected contextual preparation'); },
    readMusicalPublication: forbidden, readMusicalSourceTransition: forbidden,
    findPerformance: forbidden, readPerformanceRecovery: forbidden, now: () => now };
  return { action, parent, item, calls, deps, saved: parent.steps[stepId], step: parent.plan.steps[0],
    run: () => observeParkedConversationAudioChildren({}, deps) };
}

function quiet(result) {
  assert.deepEqual(result, { cursor: null, pending: false, woke: false, errors: [] });
}
function corrupt(result) {
  assert.equal(result.pending, true); assert.equal(result.woke, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'conversation_child_observation_changed');
}

test('actual-shaped parked native recording is not composed music and cannot emit a settlement or owner wake', async () => {
  const f = fixture(), before = hash({ parent: f.parent, item: f.item });
  quiet(await f.run()); quiet(await f.run());
  assert.equal(hash({ parent: f.parent, item: f.item }), before);
  assert.deepEqual(f.calls, { finds: 2, projections: 0, preparations: 0, notices: [] });
});

test('both other music operations remain outside this observer throughout retained and published states', async () => {
  for (const kind of ['source_developed_recording', 'reinterpret_recording']) {
    for (const state of ['running', 'outcome_unknown', 'output', 'publication', 'completed']) {
      const f = fixture(kind);
      f.saved.status = state === 'outcome_unknown' ? state : 'running';
      if (['output', 'publication', 'completed'].includes(state)) f.saved.output = { assetId: id('saved-asset') };
      if (state === 'publication') f.parent.pendingPublication = { requestId: id('publication') };
      if (state === 'completed') f.parent.phase = 'completed';
      quiet(await f.run());
      assert.equal(f.calls.notices.length, 0, `${kind}/${state}`);
      assert.equal(f.calls.projections, 0, `${kind}/${state}`);
    }
  }
});

test('known non-owned operations without a music journal cannot fabricate a closed contextual watch', async () => {
  for (const kind of ['source_developed_recording', 'reinterpret_recording']) {
    const f = fixture(kind); delete f.saved.music;
    quiet(await f.run()); assert.equal(f.calls.notices.length, 0); assert.equal(f.calls.projections, 0);
    f.saved.music = {};
    corrupt(await f.run()); assert.equal(f.calls.notices.length, 0);
  }
});

test('non-composed routing retains exact action, thread, music version, plan and step guards', async () => {
  for (const change of [f => { f.parent.actionSha256 = hash('different-action'); },
    f => { f.item.threadId = id('other-thread'); }, f => { f.saved.music.version = 'unrecognized'; },
    f => { f.saved.music.planId = id('other-plan'); }, f => { f.saved.music.stepId = 'other-step'; }]) {
    for (const kind of ['source_developed_recording', 'reinterpret_recording']) {
      const f = fixture(kind); change(f); corrupt(await f.run());
      assert.equal(f.calls.notices.length, 0); assert.equal(f.calls.projections, 0);
    }
  }
});

test('unknown or missing operation ownership still fails closed rather than becoming an exclusion', async () => {
  for (const change of [f => { f.step.operation.kind = 'unknown_music_operation'; },
    f => { delete f.step.operation.kind; }, f => { f.parent.plan.steps = []; }]) {
    const f = fixture(); change(f); corrupt(await f.run()); assert.equal(f.calls.notices.length, 0);
  }
});

test('original action bytes are not normalized while existing case-insensitive thread and music IDs remain supported', async () => {
  const f = fixture(); f.item.threadId = f.item.threadId.toUpperCase(); f.saved.music.planId = f.action.id.toUpperCase();
  quiet(await f.run());
  f.action.songId = f.action.songId.toUpperCase(); corrupt(await f.run());
  assert.equal(f.calls.notices.length, 0);
});

test('pending preview and sound-candidate guards retain precedence over operation exclusion', async () => {
  for (const kind of ['source_developed_recording', 'reinterpret_recording']) {
    const review = fixture(kind); review.parent.sourceSoundPreviews = [{ status: 'running', id: id('preview') }];
    corrupt(await review.run()); assert.equal(review.calls.notices.length, 0);
    const candidate = fixture(kind); candidate.parent.sourceSoundCandidates = [{ status: 'running', id: id('candidate') }];
    corrupt(await candidate.run()); assert.equal(candidate.calls.notices.length, 0);
  }
});

test('a valid unresolved source candidate still keeps its own exact watch pending', async () => {
  const f = fixture('perform_composed_part'); f.parent.planSha256 = hash(f.parent.plan);
  const admission = { planId: f.action.id, failedStepId: f.parent.activeStepId, planSha256: f.parent.planSha256, requestId: id('candidate-request') };
  f.parent.sourceSoundCandidates = [{ status: 'outcome_unknown', admission, admissionSha256: hash(admission),
    id: stableUuid(`audio-plan-sound-candidate:${f.parent.id}:${admission.requestId}`) }];
  f.deps.observeParent = async () => { f.calls.projections++; return { status: 'blocked', canContinue: false }; };
  assert.deepEqual(await f.run(), { cursor: null, pending: true, woke: false, errors: [] });
  assert.equal(f.calls.projections, 1); assert.equal(f.calls.notices.length, 0);
});

test('an admitted composed attempt without a changed receipt remains pending, never settled', async () => {
  const f = fixture('perform_composed_part'); f.saved.music.attempts.writing = { status: 'dispatched' };
  f.deps.observeParent = async () => { f.calls.projections++; return { status: 'outcome_unknown', canContinue: false }; };
  assert.deepEqual(await f.run(), { cursor: null, pending: true, woke: false, errors: [] });
  assert.equal(f.calls.projections, 1); assert.equal(f.calls.notices.length, 0);
});

function composedRecovery(f) {
  const receipt = { status: 'completed', slotReconciled: true, jobId: id('existing-composed-job') };
  return { status: 'blocked', canContinue: true, blocker: 'Retained completed source receipt',
    musicalRecovery: { kind: 'source_attempt', stepId: f.parent.activeStepId,
      recordSha256: hash(f.parent), receipt, receiptSha256: hash(receipt), providerDispatchAllowed: false } };
}

test('exact composed recovery still wakes through repeated proof reads with no explicit Continue authority', async () => {
  const f = fixture('perform_composed_part'), projected = composedRecovery(f);
  f.deps.observeParent = async () => { f.calls.projections++; return copy(projected); };
  const result = await f.run(); assert.equal(result.woke, true); assert.equal(result.pending, false); assert.deepEqual(result.errors, []);
  assert.equal(f.calls.projections, 3); assert.equal(f.calls.finds, 3); assert.equal(f.calls.notices.length, 1);
  const proof = f.calls.notices[0].context.conversationAudioObservation;
  assert.equal(proof.disposition, 'retained_musical_outcome'); assert.equal(proof.explicitContinue, false);
  assert.equal(proof.providerDispatchAllowed, false); assert.equal(proof.ownerOutcomeEpoch, f.item.ownerOutcomeEpoch);
});

test('composed proof tampering or a concurrent parent change still cannot publish an observation', async () => {
  const bad = fixture('perform_composed_part'), projected = composedRecovery(bad); projected.musicalRecovery.receiptSha256 = hash('tampered');
  bad.deps.observeParent = async () => projected; corrupt(await bad.run()); assert.equal(bad.calls.notices.length, 0);
  const race = fixture('perform_composed_part'), before = copy(race.parent), valid = composedRecovery(race);
  race.deps.store.find = async () => { race.calls.finds++; return race.calls.finds === 1 ? before : { ...before, pendingKeep: { newer: true } }; };
  race.deps.observeParent = async () => valid;
  assert.deepEqual(await race.run(), { cursor: null, pending: true, woke: false, errors: [] });
  assert.equal(race.calls.notices.length, 0);
});

function contextual(f) {
  delete f.saved.music;
  f.saved.action = { id: id('contextual-child'), songId: f.action.songId, audioPlanParentId: f.action.id,
    audioPlanStepId: f.parent.activeStepId, input: { type: 'contextual_part', preparation: true } };
  f.saved.actionSha256 = hash(f.saved.action);
}

test('contextual preparation completion and finite observation windows retain their existing exact child wake', async () => {
  const f = fixture('contextual_part'); contextual(f);
  f.deps.readPreparation = async () => { f.calls.preparations++; return { result: { receiptId: id('preparation') }, completedAt: '2026-10-26T21:10:00Z' }; };
  f.deps.observeParent = async () => ({ status: 'blocked', blocker: 'Saved child result ready', canContinue: true });
  const result = await f.run(); assert.equal(result.woke, true); assert.deepEqual(result.errors, []);
  assert.equal(f.calls.preparations, 3); assert.equal(f.calls.notices[0].context.conversationAudioObservation.disposition, 'completed_child_receipt');
  const pending = fixture('contextual_part'); contextual(pending); pending.item.ownerEpochCreatedAt = '2026-10-26T21:10:00Z';
  pending.deps.readPreparation = async () => null;
  assert.deepEqual(await pending.run(), { cursor: null, pending: true, woke: false, errors: [] });
  assert.equal(pending.calls.notices.length, 0);
  const corruptChild = fixture('contextual_part'); contextual(corruptChild); corruptChild.saved.action.audioPlanStepId = 'foreign-step';
  corrupt(await corruptChild.run()); assert.equal(corruptChild.calls.notices.length, 0);
});

test('a native row cannot starve another composed watch or consume the next page cursor', async () => {
  const native = fixture(), composed = fixture('perform_composed_part'); composed.item.action.id = id('second-action');
  composed.parent.actionSha256 = hash(composed.action); composed.saved.music.planId = composed.action.id;
  composed.saved.music.attempts.writing = { status: 'dispatched' };
  native.deps.list = async () => ({ items: [native.item, composed.item], nextCursor: id('next-page') });
  native.deps.store.find = async (_song, action) => copy(action === native.action.id ? native.parent : composed.parent);
  native.deps.observeParent = async action => { assert.equal(action.id, composed.action.id); return { status: 'outcome_unknown', canContinue: false }; };
  assert.deepEqual(await native.run(), { cursor: id('next-page'), pending: true, woke: false, errors: [] });
  assert.equal(native.calls.notices.length, 0);
});

test('native cleanup retains its independent supervisor cadence when this child observer owns no work', async () => {
  const f = fixture(); let cleanupCalls = 0, resolveListed;
  const listed = new Promise(resolve => { resolveListed = resolve; });
  const errors = [];
  const supervisor = createConversationAudioSupervisor({ enabled: true, intervalMs: 60_000, maxDelayMs: 60_000,
    reconcileTranscription: async () => ({ pending: false }),
    reconcileSourceDevelopment: async () => { cleanupCalls++; return { cursor: null, pending: true, errors: [] }; },
    advanceStemStages: async () => ({ cursor: null, pending: false, active: false }),
    observeParkedChildren: f.run,
    serviceFactory: async () => ({ list: async () => { resolveListed(); return { items: [], nextCursor: null }; } }),
    onError: error => errors.push(error) });
  supervisor.start(); await listed; await supervisor.stop();
  assert.equal(cleanupCalls, 1); assert.equal(supervisor.status().sourceDevelopmentPending, true);
  assert.equal(supervisor.status().childObservationPending, false); assert.deepEqual(errors, []);
  assert.equal(f.calls.notices.length, 0); assert.equal(f.calls.projections, 0);
});
