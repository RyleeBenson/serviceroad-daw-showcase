import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductionJobs } from '../src/production-jobs.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
const copy = structuredClone;
const hash = value => sha256Hex(stableJson(value));

test('a delayed same-key admission cannot recreate an attempt archived after its first lookup', async () => {
  let state = null, version = 0;
  const store = {
    async readVersioned() { return state ? { value: copy(state), etag: version } : null; },
    async compareAndSwap(etag, value) {
      if (etag !== (state ? version : null)) return false;
      state = copy(value); version++; return true;
    }
  };
  const events = new Map();
  let pause = true, signalPaused, release;
  const paused = new Promise(resolve => { signalPaused = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  const evidence = {
    async readEvent({ eventType }) {
      if (eventType === 'admission' && pause) { pause = false; signalPaused(); await resume; }
      return copy(events.get(eventType) ?? null);
    },
    async append({ eventType, payload }) {
      const prior = events.get(eventType);
      if (prior && hash(prior.payload) !== hash(payload)) throw new Error('immutable evidence conflict');
      events.set(eventType, { payload: copy(payload), payloadSha256: hash(payload) });
    }
  };
  const payload = { ownerKey: 'owner', songId: 'song', baseRevisionId: 'base' };
  events.set('started', { payload, payloadSha256: hash(payload) });
  const args = { ...payload, attemptId: 'attempt', requestHash: hash(payload), requestReceiptHash: hash(payload) };
  const jobs = createProductionJobs({ store, evidence, now: () => 1000 });
  const delayed = jobs.admit(args);
  await paused;
  await jobs.admit(args);
  const claim = await jobs.claim('worker');
  await jobs.finish(claim.attemptId, claim.leaseToken, 'failed', { provider: { status: 'rejected' } });
  await jobs.archive(args);
  assert.equal(state.jobs.length, 0);
  release();
  const result = await delayed;
  assert.equal(result.reused, true);
  assert.equal(result.job.status, 'rejected');
  assert.equal(state.jobs.length, 0, 'the durable archived terminal identity must not be readmitted');
  assert.equal(await jobs.claim('replacement'), null, 'a same-key retry must not dispatch again');
});
