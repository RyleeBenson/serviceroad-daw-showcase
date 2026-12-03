import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWaveformWorkerSupervisor, waveformCoordinatorReady } from '../src/waveform-worker-supervisor.mjs';
import { loadWaveformWorkerConfig } from '../src/waveform-worker-config.mjs';

const runtime = { qualified: true, imageDigest: `sha256:${'a'.repeat(64)}`, engineSha256: 'b'.repeat(64), runnerSha256: 'c'.repeat(64),
  jobResourceId: '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private/providers/Microsoft.App/jobs/waveform',
  jobTemplate: { containers: [{}] }, workRoot: '/app/work/waveform', ffmpegPath: '/usr/bin/ffmpeg', pollMs: 5000 };
const env = () => ({ CONTROL_WAVEFORM_COORDINATOR_ENABLED: 'true', CONTROL_WAVEFORM_RUNTIME_JSON: JSON.stringify(runtime) });
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const children = [], timers = [], signals = [];
  const supervisor = createWaveformWorkerSupervisor({ env: env(), loadConfig: async () => runtime, log: () => {},
    spawnImpl: (binary, args, options) => { const child = new EventEmitter(); child.kill = signal => { signals.push(signal); if (signal === 'SIGTERM') child.emit('exit', 0); }; children.push({ child, binary, args, options }); return child; },
    schedule: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; }, unschedule: timer => { timer.cancelled = true; } });
  return { supervisor, children, timers, signals };
}
test('coordinator defaults off without reading configuration or spawning anything', async () => {
  const supervisor = createWaveformWorkerSupervisor({ env: {}, loadConfig: () => assert.fail('Config read while disabled'), spawnImpl: () => assert.fail('Unexpected child') });
  await supervisor.start(); assert.equal(supervisor.status().state, 'disabled'); assert.equal(supervisor.status().ready, false); await supervisor.stop();
});
test('missing or unqualified runtime fails closed before child launch', async () => {
  for (const input of [{ CONTROL_WAVEFORM_COORDINATOR_ENABLED: 'true' }, { ...env(), CONTROL_WAVEFORM_RUNTIME_JSON: JSON.stringify({ ...runtime, qualified: false }) }]) {
    const supervisor = createWaveformWorkerSupervisor({ env: input, log: () => {}, spawnImpl: () => assert.fail('Unqualified child launched') });
    await supervisor.start(); assert.equal(supervisor.status().state, 'configuration_error'); assert.equal(supervisor.status().ready, false);
  }
});
test('inline and file runtime inputs are exclusive and hash/path/bounds checked', async () => {
  assert.deepEqual(await loadWaveformWorkerConfig(env()), runtime);
  assert.deepEqual(await loadWaveformWorkerConfig({ CONTROL_WAVEFORM_RUNTIME_FILE: '/reviewed/runtime.json' }, { read: async () => Buffer.from(JSON.stringify(runtime)) }), runtime);
  for (const input of [{ ...env(), CONTROL_WAVEFORM_RUNTIME_FILE: '/also.json' }, { ...env(), CONTROL_WAVEFORM_RUNTIME_JSON: ' '.repeat(65537) }, { ...env(), CONTROL_WAVEFORM_RUNTIME_JSON: JSON.stringify({ ...runtime, engineSha256: null }) }, { ...env(), CONTROL_WAVEFORM_RUNTIME_JSON: JSON.stringify({ ...runtime, workRoot: 'relative' }) }, { ...env(), CONTROL_WAVEFORM_RUNTIME_JSON: JSON.stringify({ ...runtime, pollMs: 0 }) }]) await assert.rejects(loadWaveformWorkerConfig(input));
});
test('one child is launched with IPC and stays unavailable until its ready message', async () => {
  const f = fixture(); await Promise.all([f.supervisor.start(), f.supervisor.start()]); assert.equal(f.children.length, 1); assert.equal(f.supervisor.status().ready, false);
  assert.match(f.children[0].args[0], /waveform-worker\.mjs$/); assert.deepEqual(f.children[0].options.stdio, ['ignore', 'inherit', 'inherit', 'ipc']);
  f.children[0].child.emit('message', { type: 'waveform-ready', workerId: 'one' }); assert.equal(f.supervisor.status().workerId, 'one'); assert.equal(f.supervisor.status().ready, true);
  await f.supervisor.stop(); assert.deepEqual(f.signals, ['SIGTERM']); assert.equal(f.supervisor.status().ready, false);
});
test('crashes revoke readiness immediately and restart with bounded exponential backoff', async () => {
  const f = fixture(); await f.supervisor.start(); const delays = [];
  for (let i = 0; i < 8; i++) {
    const current = f.children.at(-1).child; current.emit('message', { type: 'waveform-ready', workerId: String(i) }); current.emit('exit', 1);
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
  for (const state of [{ enabled: true, ready: false, state: 'backoff', workerId: 'new-worker' }, { enabled: true, ready: true, state: 'running', workerId: 'old-worker' }, { enabled: false, ready: true, state: 'running', workerId: 'new-worker' }]) assert.equal(await waveformCoordinatorReady({ ...base, fetchImpl: async () => Response.json({ waveformCoordinator: state }) }), false);
  assert.equal(await waveformCoordinatorReady({ ...base, fetchImpl: async () => Response.json({ waveformCoordinator: { enabled: true, ready: true, state: 'running', workerId: 'new-worker' } }) }), true);
  assert.equal(await waveformCoordinatorReady({ ...base, host: 'untrusted.example', fetchImpl: () => assert.fail('External probe') }), false);
  assert.equal(await waveformCoordinatorReady({ ...base, fetchImpl: async () => { throw new Error('Worker unreachable'); } }), false);
});
test('real child receives SIGTERM and the supervisor drains its exit', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'waveform-supervisor-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'child.mjs'); await writeFile(file, "process.on('SIGTERM',()=>process.exit(0));process.send({type:'waveform-ready',workerId:'real-child'});setInterval(()=>{},1000);");
  const supervisor = createWaveformWorkerSupervisor({ env: env(), loadConfig: async () => runtime, log: () => {}, spawnImpl: () => spawn(process.execPath, [file], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }), shutdownMs: 2000 });
  t.after(() => supervisor.stop()); await supervisor.start();
  const deadline = Date.now() + 2000; while (!supervisor.status().ready && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(supervisor.status().workerId, 'real-child'); await supervisor.stop(); assert.equal(supervisor.status().state, 'stopped');
});
