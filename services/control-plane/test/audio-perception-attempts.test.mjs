import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAudioPerceptionAttempts } from '../src/audio-perception-attempts.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { prepareAudioPerceptionInput } from '../src/audio-perception-input.mjs';
import { stableUuid } from '../src/domain.mjs';
import { audioPerceptionFixture, perceptionFixtureResponse } from './fixtures/audio-perception-fixtures.mjs';

async function setup(t, kind = 'hum') {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'perception-attempt-test-')); t.after(() => rm(rootDirectory, { recursive: true, force: true }));
  const fixture = audioPerceptionFixture(kind), preparedInput = await prepareAudioPerceptionInput(fixture);
  const evidenceStore = createCompositionEvidenceStore({ rootDirectory, namespace: 'perception-provider-evidence', historicalReader: null, production: false });
  return { fixture, args: { ...fixture, preparedInput, attemptId: stableUuid(t.name), baseRevisionId: stableUuid('revision') }, deps: { offline: true, rootDirectory }, evidenceStore };
}
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
async function until(fn) { for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(5); } assert.fail('Bounded test condition was not reached'); }

test('concurrent duplicate attempt claims and process restart never duplicate transport', async t => {
  const { fixture, args, deps } = await setup(t); let calls = 0; const pending = deferred();
  const transport = async () => { calls++; return pending.promise; };
  const first = createAudioPerceptionAttempts({ ...deps, transport }), second = createAudioPerceptionAttempts({ ...deps, transport });
  const starts = [first.start(args), second.start(args)]; await until(() => calls === 1);
  pending.resolve(fixture.rawResponse); const results = await Promise.all(starts);
  assert.equal(calls, 1); assert.ok(results.some(result => result.status === 'completed'));
  const restarted = createAudioPerceptionAttempts({ ...deps, transport: () => { assert.fail('Restart redispatched'); } });
  assert.equal((await restarted.start(args)).status, 'completed'); assert.equal((await restarted.read(args)).recovered, true);
  await assert.rejects(restarted.start({ ...args, baseRevisionId: stableUuid('new-revision') }), /different source/);
  await assert.rejects(restarted.start({ ...args, snapshot: { ...args.snapshot, contentHash: 'a'.repeat(64) } }), /different source/);
});
test('raw response persists before any parser rejection; malformed JSON, refusal and truncated completion remain failed evidence', async t => {
  const { args, deps, evidenceStore, fixture } = await setup(t); const events = [];
  const observed = { ...evidenceStore, append: async request => { events.push(request.eventType); return evidenceStore.append(request); } };
  const bad = [{ status: 200, rawResponseText: '{garbage' }, { status: 200, rawResponseText: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(fixture.providerOutput) } }] }) }, { status: 200, rawResponseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { refusal: 'refused' } }] }) }];
  for (let i = 0; i < bad.length; i++) {
    const attemptId = stableUuid(`malformed-${i}`), attempts = createAudioPerceptionAttempts({ ...deps, evidenceStore: observed, transport: async () => bad[i] });
    const result = await attempts.start({ ...args, attemptId }); assert.equal(result.status, 'validation_failed'); assert.equal(result.hasRawResponse, true);
    const raw = await evidenceStore.readEvent({ runId: args.songId, attemptId, eventType: 'raw_response' }); assert.equal(raw.payload.rawResponseText, bad[i].rawResponseText);
    assert.equal((await attempts.recoverResponse({ songId: args.songId, attemptId })).status, 'validation_failed');
  }
  assert.deepEqual(events.slice(0, 3), ['started', 'raw_response', 'validation_failed']);
});
test('start persistence failure makes zero transport calls', async t => {
  const { args, deps, evidenceStore } = await setup(t); let calls = 0;
  const attempts = createAudioPerceptionAttempts({ ...deps, evidenceStore: { ...evidenceStore, append: async () => { throw new Error('disk unavailable'); } }, transport: async () => { calls++; } });
  await assert.rejects(attempts.start(args), /disk unavailable/); assert.equal(calls, 0);
});
test('lost start acknowledgement returns retained uncertain status without dispatch or replay', async t => {
  const { args, deps, evidenceStore } = await setup(t); let calls = 0;
  const attempts = createAudioPerceptionAttempts({ ...deps, evidenceStore: { ...evidenceStore, append: async request => { await evidenceStore.append(request); if (request.eventType === 'started') throw new Error('lost ack'); } }, transport: async () => { calls++; } });
  assert.equal((await attempts.start(args)).status, 'outcome_unknown'); assert.equal((await attempts.start(args)).status, 'outcome_unknown'); assert.equal(calls, 0);
});
test('raw persistence failure never parses/adopts output and restart refuses replay', async t => {
  const { args, deps, evidenceStore, fixture } = await setup(t); let calls = 0;
  const attempts = createAudioPerceptionAttempts({ ...deps, evidenceStore: { ...evidenceStore, append: async request => { if (request.eventType === 'raw_response') throw new Error('disk unavailable'); return evidenceStore.append(request); } }, transport: async () => { calls++; return fixture.rawResponse; } });
  const result = await attempts.start(args); assert.equal(result.status, 'outcome_unknown'); assert.equal(result.hasRawResponse, false);
  assert.equal(await evidenceStore.readEvent({ runId: args.songId, attemptId: args.attemptId, eventType: 'completed' }), null);
  assert.equal((await createAudioPerceptionAttempts({ ...deps, transport: async () => { calls++; } }).start(args)).status, 'outcome_unknown'); assert.equal(calls, 1);
});
test('completion persistence failure recovers exact saved response after restart without inference', async t => {
  const { args, deps, evidenceStore, fixture } = await setup(t); let calls = 0;
  const attempts = createAudioPerceptionAttempts({ ...deps, evidenceStore: { ...evidenceStore, append: async request => { if (request.eventType === 'completed') throw new Error('disk unavailable'); return evidenceStore.append(request); } }, transport: async () => { calls++; return fixture.rawResponse; } });
  const result = await attempts.start(args); assert.equal(result.status, 'outcome_unknown'); assert.equal(result.hasRawResponse, true);
  const restarted = createAudioPerceptionAttempts({ ...deps, transport: async () => { assert.fail('Recovery redispatched'); } });
  const recovered = await restarted.recoverResponse(args); assert.equal(recovered.status, 'completed'); assert.equal(calls, 1);
});
test('durable cancellation survives restart and retains late completion as ineligible candidate', async t => {
  const { args, deps, fixture } = await setup(t); let calls = 0; const pending = deferred();
  const attempts = createAudioPerceptionAttempts({ ...deps, transport: async () => { calls++; return pending.promise; } });
  const started = attempts.start(args); await until(() => calls === 1);
  const restarted = createAudioPerceptionAttempts(deps); const cancelled = await restarted.cancel(args);
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.executionCancellationVerified, false);
  pending.resolve(fixture.rawResponse); const result = await started;
  assert.equal(result.status, 'cancelled'); assert.equal(result.eligibleForAdmission, false); assert.ok(result.lateCandidate.observationSet);
  assert.equal((await restarted.recoverResponse(args)).status, 'cancelled'); assert.equal((await attempts.start(args)).status, 'cancelled'); assert.equal(calls, 1);
});
test('timeout retains late response without granting admission and never retries', async t => {
  const { args, deps, fixture } = await setup(t); const pending = deferred(); let calls = 0;
  const attempts = createAudioPerceptionAttempts({ ...deps, timeoutMs: 20, transport: async () => { calls++; return pending.promise; } });
  const timed = await attempts.start(args); assert.equal(timed.status, 'outcome_unknown'); assert.equal(timed.failure.code, 'perception_timeout');
  pending.resolve(fixture.rawResponse); await until(async () => Boolean((await attempts.read(args)).lateCandidate));
  const late = await attempts.read(args); assert.equal(late.eligibleForAdmission, false); assert.equal(late.status, 'outcome_unknown');
  assert.equal((await attempts.start(args)).status, 'outcome_unknown'); assert.equal(calls, 1);
});
test('partial coverage remains explicit and uncertain', async t => {
  const { args, deps, fixture } = await setup(t);
  fixture.providerOutput.observations[0].timeRangeSeconds.endSeconds = .5;
  fixture.providerOutput.coverage = { complete: false, uncoveredRangesSeconds: [{ startSeconds: .5, endSeconds: .8 }] };
  const result = await createAudioPerceptionAttempts({ ...deps, transport: async () => perceptionFixtureResponse(fixture.providerOutput) }).start(args);
  assert.equal(result.status, 'completed'); assert.equal(result.result.observationSet.coverage.truncation, true);
  assert.deepEqual(result.result.observationSet.coverage.uncoveredWindows, [{ startSeconds: .6, endSeconds: .9, origin: 'source', precision: 'model_estimate' }]);
});
