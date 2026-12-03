import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dispatchAudioPerceptionRoute as route } from '../src/audio-perception-api.mjs';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { musicalReferenceContext } from '../src/music-reference-context.mjs';
import { createAudioPerceptionAttempts } from '../src/audio-perception-attempts.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { stableUuid, stableJson, sha256Hex } from '../src/domain.mjs';
import { audioPerceptionFixture } from './fixtures/audio-perception-fixtures.mjs';

function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
// Source decoding runs in a real FFmpeg child before the controlled transport.
// Allow its startup under the complete parallel suite without weakening the
// dispatch, stale-revision, or cancellation assertions below.
async function until(fn) { const deadline = Date.now() + 5000; while (Date.now() < deadline) { if (await fn()) return; await delay(5); } assert.fail('Bounded test condition was not reached'); }
async function setup(t, { pending = null, failureMode = null, completionFailure = false } = {}) {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'perception-api-test-')); t.after(() => rm(rootDirectory, { recursive: true, force: true }));
  const fixtures = ['mixed', 'hum', 'mouth-guitar'].map(kind => audioPerceptionFixture(kind, { flat: true }));
  // Actual API intake uses numeric frame coordinates; persistent perception receipts normalize them exactly.
  for (const fixture of fixtures) {
    fixture.snapshot.startSample = Number(fixture.snapshot.startSample); fixture.snapshot.endSample = Number(fixture.snapshot.endSample);
    const { id, contentHash, ...unsigned } = fixture.snapshot; fixture.snapshot.contentHash = sha256Hex(stableJson(unsigned));
  }
  const songId = fixtures[0].songId, originalRefs = fixtures.map(fixture => structuredClone(fixture.snapshot));
  let refs = structuredClone(originalRefs), version = 0, revision = stableUuid('perception-api-base'), calls = 0, saves = 0, replaceCalls = 0, fails = Boolean(failureMode);
  const musicalPlan = { referenceUses: refs.map(ref => ({ referenceId: ref.id, role: 'unresolved' })) };
  const evidenceStore = createCompositionEvidenceStore({ rootDirectory, namespace: 'perception-provider-evidence', historicalReader: null, production: false });
  const attempts = createAudioPerceptionAttempts({ offline: true, rootDirectory, evidenceStore: completionFailure ? { ...evidenceStore, append: async request => { if (request.eventType === 'completed') throw new Error('completion outage'); return evidenceStore.append(request); } } : evidenceStore,
    transport: async ({ attemptId }) => { calls++; if (pending) return pending.promise; const fixture = fixtures.find(item => attemptId === stableUuid(`audio-perception:${songId}:listen-${item.kind}-fixture`)) ?? fixtures[0]; return fixture.rawResponse; } });
  const repo = { listMusicReferences: async () => structuredClone(refs), replaceMusicReferenceAndRebindPlan: async ({ snapshot, supersedesReferenceId, baseRevisionId, songId: requestSong }) => {
    replaceCalls++; assert.equal(requestSong, songId); assert.equal(snapshot.songId, songId);
    if (revision !== baseRevisionId) return { stale: true };
    if (fails && failureMode === 'before') { fails = false; throw new Error('reference write failed before commit'); }
    const index = refs.findIndex(ref => ref.id === supersedesReferenceId); if (index < 0) throw new Error('stale reference');
    const reference = { ...structuredClone(snapshot), id: stableUuid(`saved-${++saves}-${t.name}`), contentHash: sha256Hex(stableJson(snapshot)) };
    refs[index] = reference; for (const use of musicalPlan.referenceUses) if (use.referenceId === supersedesReferenceId) use.referenceId = reference.id;
    revision = stableUuid(`revision-${++version}-${t.name}`);
    if (fails && failureMode === 'after') { fails = false; throw new Error('lost reference commit acknowledgement'); }
    return { stale: false, reference, plan: { currentRevision: { id: revision, document: { musicalPlan: structuredClone(musicalPlan) } } } };
  } };
  const deps = { attempts, repo, song: async () => ({ id: songId }), plan: async () => ({ currentRevision: { id: revision } }), asset: async id => { const fixture = fixtures.find(item => item.snapshot.assetId === id); return fixture ? { id, sha256: fixture.snapshot.sha256, contentType: 'audio/wav' } : null; }, linked: async () => true, readSource: async asset => fixtures.find(item => item.snapshot.assetId === asset.id).bytes };
  const requestFor = (index = 0) => ({ method: 'POST', pathname: `/v1/songs/${songId}/references/${originalRefs[index].id}/perception`, body: { baseRevisionId: revision, contentHash: originalRefs[index].contentHash }, idempotencyKey: `listen-${fixtures[index].kind}-fixture` });
  return { fixtures, originalRefs, songId, deps, rootDirectory, evidenceStore, requestFor, get refs() { return structuredClone(refs); }, get revision() { return revision; }, get calls() { return calls; }, get saves() { return saves; }, get replaceCalls() { return replaceCalls; }, get musicalPlan() { return structuredClone(musicalPlan); }, mutateRef(fn) { fn(refs[0]); }, bumpRevision() { revision = stableUuid(`externally-edited-${t.name}`); } };
}

test('three original sources reach the same Song context separately, rebind Plan, and owner correction preserves immutable observations', async t => {
  const f = await setup(t);
  const original = structuredClone(f.originalRefs);
  for (let i = 0; i < 3; i++) {
    const request = f.requestFor(i), response = await route(request, f.deps);
    assert.equal(response.status, 201); assert.equal(response.body.reference.reviewState, 'needs_review');
    const replay = await route(request, f.deps); assert.equal(replay.status, 200); assert.equal(replay.body.reused, true);
  }
  assert.equal(f.calls, 3); assert.equal(f.saves, 3);
  const context = musicalReferenceContext(f.refs); assert.equal(context.length, 3);
  assert.equal(new Set(context.map(ref => ref.audioObservationSet.sourceReferenceId)).size, 3);
  assert.equal(new Set(context.map(ref => ref.audioObservationSet.observationSetHash)).size, 3);
  assert.deepEqual(f.musicalPlan.referenceUses.map(use => use.referenceId), f.refs.map(ref => ref.id));
  assert.deepEqual(f.originalRefs, original);
  const source = f.refs[1], evidenceHash = source.audioObservationSet.contentHash, priorEvidence = structuredClone(source.audioObservationSet);
  const confirmed = await dispatchPhaseARoute({ method: 'POST', pathname: `/v1/songs/${f.songId}/references/${source.id}/confirm`, body: { contentHash: source.contentHash, observations: 'Use the hummed contour for bass; it is not a sung vocal part.' } }, f.deps);
  assert.equal(confirmed.status, 201); assert.equal(confirmed.body.reference.reviewState, 'confirmed');
  assert.equal(confirmed.body.reference.audioObservationSet.contentHash, evidenceHash); assert.deepEqual(confirmed.body.reference.audioObservationSet, priorEvidence);
  assert.equal(confirmed.body.reference.audioObservationSet.review.state, 'needs_review');
  const reviewed = musicalReferenceContext(f.refs)[1]; assert.equal(reviewed.audioObservationReview.state, 'confirmed'); assert.match(reviewed.audioObservationReview.ownerCorrection, /for bass/);
  assert.equal(reviewed.audioObservationSet.reviewState, 'needs_review'); assert.equal(f.calls, 3); assert.equal(f.refs[1].sha256, original[1].sha256);
});
test('default API refuses native transport before source reads', async t => {
  const f = await setup(t); let reads = 0;
  await assert.rejects(route(f.requestFor(), { ...f.deps, attempts: null, readSource: async () => { reads++; } }), error => error.code === 'audio_perception_unqualified');
  assert.equal(reads, 0); assert.equal(f.calls, 0);
});
test('stale source/revision, wrong Song and asset ownership mismatch fail before transport', async t => {
  const f = await setup(t), request = f.requestFor();
  await assert.rejects(route({ ...request, body: { ...request.body, contentHash: '0'.repeat(64) } }, f.deps), error => error.code === 'stale_reference');
  await assert.rejects(route({ ...request, body: { ...request.body, baseRevisionId: stableUuid('different-base') } }, f.deps), error => error.code === 'stale_plan_revision');
  await assert.rejects(route(request, { ...f.deps, linked: async () => false }), error => error.code === 'perception_source_changed');
  f.mutateRef(ref => { ref.songId = stableUuid('different-song'); });
  await assert.rejects(route(request, f.deps), error => error.code === 'perception_source_changed'); assert.equal(f.calls, 0); assert.equal(f.saves, 0);
});
test('completed duplicate POST recovers failed reference attachment without another transport', async t => {
  const f = await setup(t, { failureMode: 'before' }), request = f.requestFor();
  await assert.rejects(route(request, f.deps), /before commit/); assert.equal(f.calls, 1); assert.equal(f.saves, 0);
  const retried = await route(request, f.deps); assert.equal(retried.status, 201); assert.equal(retried.body.reused, true); assert.equal(f.calls, 1); assert.equal(f.saves, 1);
  const replay = await route(request, f.deps); assert.equal(replay.status, 200); assert.equal(f.saves, 1);
  await assert.rejects(route({ ...request, body: { ...request.body, contentHash: '0'.repeat(64) } }, f.deps), error => error.code === 'perception_idempotency_conflict');
});
test('lost reference commit acknowledgement resolves the existing immutable attachment', async t => {
  const f = await setup(t, { failureMode: 'after' }), request = f.requestFor();
  const response = await route(request, f.deps); assert.equal(response.status, 200); assert.equal(response.body.reused, true); assert.equal(f.saves, 1); assert.equal(f.calls, 1);
  await route(request, f.deps); assert.equal(f.replaceCalls, 1);
});
test('saved raw-response recovery attaches once on its pinned original revision', async t => {
  const f = await setup(t, { completionFailure: true }), request = f.requestFor();
  const uncertain = await route(request, f.deps); assert.equal(uncertain.status, 202); assert.equal(uncertain.body.attempt.hasRawResponse, true); assert.equal(f.saves, 0);
  const attemptId = uncertain.body.attempt.identity.attemptId;
  const attempts = createAudioPerceptionAttempts({ offline: true, rootDirectory: f.rootDirectory, transport: async () => { assert.fail('Recovery dispatch'); } });
  const recovered = await route({ method: 'POST', pathname: `${request.pathname}/${attemptId}/recover` }, { ...f.deps, attempts });
  assert.equal(recovered.status, 201); assert.equal(f.saves, 1); assert.equal(f.calls, 1);
  const again = await route({ method: 'POST', pathname: `${request.pathname}/${attemptId}/recover` }, { ...f.deps, attempts }); assert.equal(again.status, 200); assert.equal(f.saves, 1);
});
test('cancelled late candidate remains retained and never attaches through replay or recovery', async t => {
  const pending = deferred(), f = await setup(t, { pending }), request = f.requestFor();
  const running = route(request, f.deps); await until(() => f.calls === 1);
  const attemptId = stableUuid(`audio-perception:${f.songId}:${request.idempotencyKey}`);
  const cancelled = await route({ method: 'POST', pathname: `${request.pathname}/${attemptId}/cancel` }, f.deps); assert.equal(cancelled.body.attempt.status, 'cancelled');
  pending.resolve(f.fixtures[0].rawResponse); const result = await running; assert.equal(result.status, 202); assert.equal(result.body.attempt.status, 'cancelled'); assert.ok(result.body.attempt.lateCandidate);
  await route(request, f.deps); await route({ method: 'POST', pathname: `${request.pathname}/${attemptId}/recover` }, f.deps);
  assert.equal(f.calls, 1); assert.equal(f.saves, 0); assert.deepEqual(f.refs, f.originalRefs);
});
test('changed Song revision preserves completed findings without applying them or redispatching', async t => {
  const pending = deferred(), f = await setup(t, { pending }), request = f.requestFor();
  const running = route(request, f.deps); await until(() => f.calls === 1); f.bumpRevision(); pending.resolve(f.fixtures[0].rawResponse);
  const stale = await running; assert.equal(stale.status, 409); assert.equal(stale.body.stale, true); assert.equal(stale.body.attempt.status, 'completed'); assert.equal(f.saves, 0);
  const replay = await route(request, f.deps); assert.equal(replay.status, 409); assert.equal(f.calls, 1); assert.equal(f.saves, 0);
});
