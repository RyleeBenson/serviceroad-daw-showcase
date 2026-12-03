import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { HttpError, sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { retainAudioPlanParentAbsent, retainedAudioPlanAdmissionFailure } from '../src/audio-plan-admission-outcome.mjs';

const hash = value => sha256Hex(stableJson(value));
const songId = '8c0c7fdf-ea4e-423b-aa4e-be24dfe24c04';
const requestMessageId = '67da009b-a89c-4124-b059-1c91cd02ed1f';
const actionId = stableUuid(`conversation-audio-action:${requestMessageId}`);
const baseRevisionId = '514fb8a6-a732-4860-836b-3ee286b892db';
const requestSha256 = '2d28df2883409ef1e08a6ff0eb1796bd73013a4c53f2ad771c3fc3df570f33db';
const oldRequestSha256 = '1969f0c65c6327c86399f0a4cc55a4fb9ea1416bc2ec2c16a088b2f8a71063c8';
const requestKey = 'saved-owner-request-key';
const ownerSubjectSha256 = 'a'.repeat(64);
const policySha256 = 'b'.repeat(64);
const policyTaskId = '871294e7-5319-59b3-83d3-62f800f5a50f';
const evidence = () => ({ schemaVersion: 1, reason: 'parent_absent_and_request_not_covered',
  songId, actionId, requestMessageId, requestKey, requestSha256, baseRevisionId,
  ownerSubjectSha256, policyTaskId, policySha256, policyRequestSha256: oldRequestSha256 });

// The exact source is exercised with only its unrelated Azure/runtime imports
// replaced. This avoids installing dependencies or contacting a provider.
const source = readFileSync(new URL('../src/audio-plan-store.mjs', import.meta.url), 'utf8');
const script = source.replace(/^import .*;$/gm, '').replace(/^export /gm, '')
  + '\n globalThis.createAudioPlanStore = createAudioPlanStore;';
const context = { HttpError, sha256Hex, stableJson, stableUuid, structuredClone };
runInNewContext(script, context, { filename: 'audio-plan-store.mjs' });
const createAudioPlanStore = context.createAudioPlanStore;

function storage(initial = null, { failRead = false, failCas = false } = {}) {
  let value = initial, casCalls = 0;
  return {
    get value() { return value; },
    get casCalls() { return casCalls; },
    async readVersioned() {
      if (failRead) throw new Error('read unavailable');
      return value ? { value: structuredClone(value), etag: hash(value) } : null;
    },
    async compareAndSwap(_songId, _actionId, etag, next) {
      casCalls++;
      if (failCas) throw new Error('CAS unavailable');
      if (etag !== null || value) return false;
      value = structuredClone(next);
      return true;
    }
  };
}

test('atomic empty-key CAS fences the saved request, and readers never treat it as a runnable plan', async () => {
  const backing = storage(), store = createAudioPlanStore(backing);
  const marker = await store.rejectIfAbsent(songId, actionId, evidence());
  assert.equal(backing.casCalls, 1);
  assert.equal(marker.kind, 'audio_plan_pre_admission_rejection');
  assert.equal(marker.evidenceSha256, hash(evidence()));
  assert.equal((await store.findRejection(songId, actionId)).evidenceSha256, marker.evidenceSha256);
  assert.equal(await store.find(songId, actionId), null);
  await assert.rejects(store.read({ songId, id: actionId }), error => error.code === 'audio_plan_not_dispatched');
  await assert.rejects(store.create({ songId, id: actionId }, {}), error => error.code === 'audio_plan_not_dispatched');
  assert.equal(backing.casCalls, 1);
  const replay = await store.rejectIfAbsent(songId, actionId, evidence());
  assert.deepEqual(replay, marker);
  assert.equal(backing.casCalls, 1);
});

test('a parent, conflicting rejection, or uncertain Blob operation cannot produce a terminal marker', async () => {
  const parent = storage({ version: 1, kind: 'audio_plan', id: actionId, songId });
  await assert.rejects(createAudioPlanStore(parent).rejectIfAbsent(songId, actionId, evidence()),
    error => error.code === 'audio_plan_parent_present');
  assert.equal(parent.casCalls, 0);
  const mismatch = storage();
  const store = createAudioPlanStore(mismatch);
  await store.rejectIfAbsent(songId, actionId, evidence());
  await assert.rejects(store.rejectIfAbsent(songId, actionId, { ...evidence(), requestKey: 'other-owner-request-key' }),
    error => error.code === 'audio_plan_integrity_changed');
  await assert.rejects(createAudioPlanStore(storage(null, { failRead: true })).rejectIfAbsent(songId, actionId, evidence()),
    /read unavailable/);
  await assert.rejects(createAudioPlanStore(storage(null, { failCas: true })).rejectIfAbsent(songId, actionId, evidence()),
    /CAS unavailable/);
});

test('a concurrent parent wins the CAS and an ambiguous tombstone ACK stays pending until readback', async () => {
  let value = null, reads = 0;
  const parentRace = {
    async readVersioned() {
      reads++;
      return reads === 1 ? null : { value: structuredClone(value), etag: hash(value) };
    },
    async compareAndSwap() {
      value = { version: 1, kind: 'audio_plan', id: actionId, songId };
      return false;
    }
  };
  await assert.rejects(createAudioPlanStore(parentRace).rejectIfAbsent(songId, actionId, evidence()),
    error => error.code === 'audio_plan_parent_present');
  assert.equal(value.kind, 'audio_plan');

  let written = null, failNextRead = false;
  const lostAck = {
    async readVersioned() {
      if (failNextRead) { failNextRead = false; throw new Error('lost read acknowledgement'); }
      return written ? { value: structuredClone(written), etag: hash(written) } : null;
    },
    async compareAndSwap(_song, _action, etag, next) {
      assert.equal(etag, null);
      written = structuredClone(next);
      failNextRead = true;
      return true;
    }
  };
  const store = createAudioPlanStore(lostAck);
  await assert.rejects(store.rejectIfAbsent(songId, actionId, evidence()), /lost read acknowledgement/);
  assert.equal((await store.findRejection(songId, actionId)).evidenceSha256, hash(evidence()));
  assert.equal((await store.rejectIfAbsent(songId, actionId, evidence())).kind, 'audio_plan_pre_admission_rejection');
});

test('a crash after Blob CAS can repair one deterministic SQL notice without re-admission', async () => {
  const store = createAudioPlanStore(storage());
  const marker = await store.rejectIfAbsent(songId, actionId, evidence());
  const started = { message: { id: requestMessageId, threadId: '4a32e348-8c8b-5bce-8022-63858ca691aa',
    role: 'user', kind: 'request', context: { audioExecution: true, baseRevisionId, requestSha256, requestKey } } };
  let saved = null, writes = 0;
  const repository = { async recordCoproducerNotice({ messageId, content, context }) {
    writes++;
    const next = { id: messageId, threadId: started.message.threadId, role: 'assistant', kind: 'notice',
      content, context };
    if (saved) assert.deepEqual(next, saved);
    else saved = next;
    return { message: saved, reused: writes > 1 };
  } };
  for (let count = 0; count < 2; count++) {
    await assert.rejects(retainAudioPlanParentAbsent({ songId, started, rejection: marker, repository }),
      error => error.code === 'audio_plan_not_dispatched' && error.details?.terminal === true);
  }
  assert.equal(writes, 2);
  const terminal = retainedAudioPlanAdmissionFailure([saved], started.message);
  assert.equal(terminal.kind, 'audio_plan_not_dispatched');
  assert.equal(saved.context.audioPlanAdmissionFailure.priorParentAdmissionAttempted, null);
  assert.equal(saved.context.audioPlanAdmissionFailure.reconciliationFencedParent, true);
  assert.equal(saved.context.audioPlanAdmissionFailure.rejectionSha256, hash(marker));
});

test('old pre-parent evidence semantics are not widened', () => {
  const request = { id: requestMessageId, threadId: '4a32e348-8c8b-5bce-8022-63858ca691aa',
    role: 'user', kind: 'request', context: { audioExecution: true, baseRevisionId, requestSha256, requestKey } };
  const notice = { id: stableUuid(`audio-plan-admission-failure:${requestMessageId}`), threadId: request.threadId,
    role: 'assistant', kind: 'notice', content: 'test', context: { requestMessageId,
      audioPlanAdmissionFailure: { schemaVersion: 1, phase: 'parent_admission',
        parentAdmissionAttempted: false, providerDispatched: false, baseRevisionId,
        requestSha256, sourceDocumentSha256: 'c'.repeat(64),
        diagnostics: { schemaVersion: 1, phase: 'parent_admission', cause: 'admission_unconfirmed' } } } };
  assert.equal(retainedAudioPlanAdmissionFailure([notice], request), null);
});
