import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reconcileCompletedTranscriptionAdmission } from '../src/completed-transcription-reconciliation.mjs';

// The real slot that stayed owned on 31 Oct 2026: a SheetSage2 response failed validation
// while its GPU job was still shutting down, and nothing released the slot afterwards.
const slot = JSON.parse(readFileSync(new URL('./fixtures/transcription-admission-failed-owner.json', import.meta.url), 'utf8'));
const owner = slot.owner;
const env = { CONTROL_TRANSCRIPTION_TRANSPORT: 'azure-containerapps-job-blob-v1', CONTROL_TRANSCRIPTION_JOB_RESOURCE_ID: owner.jobResourceId };

function setup({ status, executionStatus = 'Failed', terminal = true }) {
  let current = structuredClone(slot); const calls = [];
  const store = { readVersioned: async () => ({ bytes: Buffer.from(JSON.stringify(current)), etag: 'e' }) };
  const jobTransport = { configured: true,
    observe: async () => ({ manifestSha256: owner.manifestSha256, terminalVerified: terminal, execution: { terminalVerified: terminal, status: executionStatus } }),
    reconcile: async input => { calls.push('reconcile'); assert.deepEqual(input, owner); current = { ...current, owner: null }; return { released: true } } };
  const runtimeFactory = async () => ({ jobTransport, provider: { identity: owner.identity.options.providerIdentity } });
  // Like the real attempts store: without observing ARM, a validation-failed attempt reads as unknown.
  const attemptsFactory = () => ({ read: async ({ observeExecution = true }) => ({ status: !observeExecution && status !== 'completed' ? 'outcome_unknown' : status, identity: owner.identity }),
    recoverResponse: async ({ parse }) => { calls.push(parse ? 'recoverResponse+parse' : 'recoverResponse'); current = { ...current, owner: null }; } });
  return { run: () => reconcileCompletedTranscriptionAdmission({ env, store, runtimeFactory, attemptsFactory }), calls };
}

test('a failed transcription whose run has ended releases the slot through the exact-owner reconcile', async () => {
  for (const status of ['failed', 'cancelled']) {
    const s = setup({ status });
    assert.deepEqual(await s.run(), { status: 'released', pending: false, executionStatus: 'Failed' }, status);
    assert.deepEqual(s.calls, ['reconcile'], 'no parser, no provider, no new inference');
  }
});

test('a failed transcription is not released while its run is still going', async () => {
  const s = setup({ status: 'failed', executionStatus: 'Running', terminal: false });
  assert.equal((await s.run()).status, 'awaiting_terminal_execution');
  assert.deepEqual(s.calls, []);
});

test('a running or unknown attempt still waits, and completed ones keep their recovery path', async () => {
  for (const status of ['running', 'outcome_unknown', 'queued']) {
    const s = setup({ status });
    assert.equal((await s.run()).status, 'awaiting_completed_receipt', status);
    assert.deepEqual(s.calls, []);
  }
  const done = setup({ status: 'completed', executionStatus: 'Succeeded' });
  assert.equal((await done.run()).status, 'released');
  assert.deepEqual(done.calls, ['recoverResponse']);
});

test('a response nobody collected is collected (parsed from retained bytes) and its slot released', async () => {
  const s = setup({ status: 'response_available', executionStatus: 'Succeeded' });
  assert.equal((await s.run()).status, 'released');
  assert.deepEqual(s.calls, ['recoverResponse+parse'], 'parse only; never a new inference');
  const still = setup({ status: 'response_available', executionStatus: 'Running', terminal: false });
  assert.equal((await still.run()).status, 'awaiting_terminal_execution');
  assert.deepEqual(still.calls, []);
});
