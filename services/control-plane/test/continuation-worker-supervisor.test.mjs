import { syntheticContinuationRuntime, syntheticContinuationRequest } from './fixtures/continuation-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContinuationWorkerSupervisor, continuationCoordinatorReady } from '../src/continuation-worker-supervisor.mjs';
import { loadContinuationWorkerConfig } from '../src/continuation-worker-config.mjs';

const runtime = syntheticContinuationRuntime();
const env = () => ({ CONTROL_CONTINUATION_COORDINATOR_ENABLED: 'true', CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify(runtime) });
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const children = [], timers = [], signals = [];
  const supervisor = createContinuationWorkerSupervisor({ env: env(), loadConfig: async () => runtime, log: () => {},
    spawnImpl: (binary, args, options) => { const child = new EventEmitter(); child.kill = signal => { signals.push(signal); if (signal === 'SIGTERM') child.emit('exit', 0); }; children.push({ child, binary, args, options }); return child; },
    schedule: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; }, unschedule: timer => { timer.cancelled = true; } });
  return { supervisor, children, timers, signals };
}
test('coordinator defaults off without reading configuration or spawning anything', async () => {
  const supervisor = createContinuationWorkerSupervisor({ env: {}, loadConfig: () => assert.fail('Config read while disabled'), spawnImpl: () => assert.fail('Unexpected child') });
  await supervisor.start(); assert.equal(supervisor.status().state, 'disabled'); assert.equal(supervisor.status().ready, false); await supervisor.stop();
});
test('missing or unqualified runtime fails closed before child launch', async () => {
  for (const input of [{ CONTROL_CONTINUATION_COORDINATOR_ENABLED: 'true' }, { ...env(), CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, qualified: false }) }]) {
    const supervisor = createContinuationWorkerSupervisor({ env: input, log: () => {}, spawnImpl: () => assert.fail('Unqualified child launched') });
    await supervisor.start(); assert.equal(supervisor.status().state, 'configuration_error'); assert.equal(supervisor.status().ready, false);
  }
});
test('inline and file runtime inputs are exclusive and hash/path/bounds checked', async () => {
  assert.deepEqual(await loadContinuationWorkerConfig(env()), runtime);
  assert.deepEqual(await loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_FILE: '/reviewed/runtime.json' }, { read: async () => Buffer.from(JSON.stringify(runtime)) }), runtime);
  for (const input of [{ ...env(), CONTROL_CONTINUATION_RUNTIME_FILE: '/also.json' }, { ...env(), CONTROL_CONTINUATION_RUNTIME_JSON: ' '.repeat(65537) }, { ...env(), CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, engineSha256: null }) }, { ...env(), CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, workRoot: 'relative' }) }, { ...env(), CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, pollMs: 0 }) }]) await assert.rejects(loadContinuationWorkerConfig(input));
});
test('one child is launched with IPC and stays unavailable until its ready message', async () => {
  const f = fixture(); await Promise.all([f.supervisor.start(), f.supervisor.start()]); assert.equal(f.children.length, 1); assert.equal(f.supervisor.status().ready, false);
  assert.match(f.children[0].args[0], /continuation-worker\.mjs$/); assert.deepEqual(f.children[0].options.stdio, ['ignore', 'inherit', 'inherit', 'ipc']);
  f.children[0].child.emit('message', { type: 'continuation-ready', workerId: 'one' }); assert.equal(f.supervisor.status().workerId, 'one'); assert.equal(f.supervisor.status().ready, true);
  await f.supervisor.stop(); assert.deepEqual(f.signals, ['SIGTERM']); assert.equal(f.supervisor.status().ready, false);
});
test('crashes revoke readiness immediately and restart with bounded exponential backoff', async () => {
  const f = fixture(); await f.supervisor.start(); const delays = [];
  for (let i = 0; i < 8; i++) {
    const current = f.children.at(-1).child; current.emit('message', { type: 'continuation-ready', workerId: String(i) }); current.emit('exit', 1);
    assert.equal(f.supervisor.status().ready, false); const timer = f.timers.at(-1); delays.push(timer.delay); timer.fn(); await turn();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]); await f.supervisor.stop();
});
test('shutdown cancels restart timers and forcibly bounds an unresponsive child', async () => {
  const f = fixture(); await f.supervisor.start(); const child = f.children[0].child; child.kill = signal => { f.signals.push(signal); };
  const stopping = f.supervisor.stop(); assert.equal(f.supervisor.status().ready, false); f.timers.at(-1).fn(); await stopping;
  assert.deepEqual(f.signals, ['SIGTERM', 'SIGKILL']); child.emit('exit', 9); assert.equal(f.supervisor.status().state, 'stopped');
});
test('loopback readiness requires the matching live coordinator, never just stale Blob evidence', async () => {
  const base = { host: '127.0.0.1', port: 8788, workerId: 'new-worker' };
  for (const state of [{ enabled: true, ready: false, state: 'backoff', workerId: 'new-worker' }, { enabled: true, ready: true, state: 'running', workerId: 'old-worker' }, { enabled: false, ready: true, state: 'running', workerId: 'new-worker' }]) assert.equal(await continuationCoordinatorReady({ ...base, fetchImpl: async () => Response.json({ continuationCoordinator: state }) }), false);
  assert.equal(await continuationCoordinatorReady({ ...base, fetchImpl: async () => Response.json({ continuationCoordinator: { enabled: true, ready: true, state: 'running', workerId: 'new-worker' } }) }), true);
  assert.equal(await continuationCoordinatorReady({ ...base, host: 'untrusted.example', fetchImpl: () => assert.fail('External probe') }), false);
  assert.equal(await continuationCoordinatorReady({ ...base, fetchImpl: async () => { throw new Error('Worker unreachable'); } }), false);
});

test('native integer representation bounds reject impossible NAR settings before readiness', async () => {
  await assert.rejects(loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, narSteps: 0x100000000 }) }), /runtime controls/);
  assert.equal((await loadContinuationWorkerConfig({ CONTROL_CONTINUATION_RUNTIME_JSON: JSON.stringify({ ...runtime, narSteps: 0xffffffff }) })).narSteps, 0xffffffff);
});
