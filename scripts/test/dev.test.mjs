import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:net';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEnvironment, serviceSpecs, validateConfiguration, assertPortAvailable, supervise } from '../dev.mjs';

const environment = {
  CONTROL_SQL_SERVER: 'dummy.invalid', CONTROL_SQL_DATABASE: 'dummy',
  CONTROL_STORAGE_ACCOUNT: 'dummy', CONTROL_STORAGE_CONTAINER: 'dummy',
  CONTROL_RENDERER_URL: 'https://dummy.invalid', CONTROL_RENDERER_REVISION: 'dummy', CONTROL_RENDERER_IMAGE_DIGEST: 'sha256:dummy'
};
function fakeChild(ignoreTerm = false) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kills = [];
  child.kill = signal => { child.kills.push(signal); if (!ignoreTerm || signal === 'SIGKILL') queueMicrotask(() => child.emit('exit', null, signal)); return true; };
  return child;
}
test('root environment has shell precedence, service cwd and absolute env argument', () => {
  const directory = mkdtempSync(join(tmpdir(), 'sr-dev-'));
  try {
    writeFileSync(join(directory, '.env'), 'CONTROL_SQL_SERVER=dummy.invalid\nROOT_ONLY="from root"\n');
    const env = readEnvironment(directory, { CONTROL_SQL_SERVER: 'shell.invalid' });
    assert.equal(env.CONTROL_SQL_SERVER, 'shell.invalid'); assert.equal(env.ROOT_ONLY, 'from root');
    const [api, worker, web] = serviceSpecs(undefined, directory, env);
    assert.equal(api.cwd, join(directory, 'services/control-plane'));
    assert.equal(worker.cwd, api.cwd);
    assert.equal(api.args[0], `--env-file-if-exists=${join(directory, '.env')}`);
    assert.ok(web.args.includes('--strictPort')); assert.equal(web.env, env);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('standalone launch loads root env while preserving filesystem base, without importing real services', () => {
  const directory = mkdtempSync(join(tmpdir(), 'sr-dev-'));
  try {
    mkdirSync(join(directory, 'services/control-plane/src'), { recursive: true });
    writeFileSync(join(directory, '.env'), 'ROOT_SENTINEL=dummy-root\n');
    writeFileSync(join(directory, 'services/control-plane/.env'), 'ROOT_SENTINEL=wrong-service\n');
    for (const name of ['api', 'worker']) {
      writeFileSync(join(directory, `services/control-plane/src/${name}.mjs`), 'console.log(JSON.stringify({cwd:process.cwd(),value:process.env.ROOT_SENTINEL}));');
      const spec = serviceSpecs([name], directory, {})[0];
      const result = spawnSync(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { cwd: spec.cwd, value: 'dummy-root' });
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('missing config, invalid modes, duplicate ports and non-loopback listeners fail before spawning', () => {
  assert.throws(() => validateConfiguration(serviceSpecs(['api'], '/tmp', {}), {}), /Missing: CONTROL_SQL_SERVER/);
  assert.doesNotThrow(() => validateConfiguration(serviceSpecs(['web'], '/tmp', {}), {}));
  assert.doesNotThrow(() => validateConfiguration(serviceSpecs(undefined, '/tmp', environment), environment));
  for (const extra of [{ CONTROL_API_HOST: '0.0.0.0' }, { CONTROL_API_PORT: '5173' }, { CONTROL_WORKER_PORT: 'x' }, { CONTROL_RUNTIME_MODE: 'production' }]) {
    const env = { ...environment, ...extra };
    assert.throws(() => validateConfiguration(serviceSpecs(undefined, '/tmp', env), env));
  }
});
test('occupied temporary port is detected without touching the existing listener', async () => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const spec = { name: 'test', host: '127.0.0.1', port: server.address().port };
  try { await assert.rejects(assertPortAvailable(spec), /No existing process was stopped/); assert.equal(server.listening, true); }
  finally { await new Promise(resolve => server.close(resolve)); }
  await assertPortAvailable(spec);
});
test('unexpected exit shuts down siblings and prefixes stdout/stderr deterministically', async () => {
  const signals = new EventEmitter(), children = [], logs = [];
  const promise = supervise(serviceSpecs(undefined, '/tmp', environment), { signals, log: line => logs.push(line), spawnChild: () => { const child = fakeChild(); children.push(child); return child; } });
  children[0].stdout.write('hello\n'); children[1].stderr.write('failure\n'); children[0].emit('exit', 7, null);
  assert.equal(await promise, 7);
  assert.deepEqual(children[0].kills, []); assert.deepEqual(children[1].kills, ['SIGTERM']); assert.deepEqual(children[2].kills, ['SIGTERM']);
  assert.ok(logs.includes('[api] hello')); assert.ok(logs.includes('[worker] failure')); assert.equal(signals.listenerCount('SIGINT'), 0);
});
test('SIGINT cleans up owned children, forces hung child after grace period, and preserves conventional status', async () => {
  const signals = new EventEmitter(), child = fakeChild(true);
  const promise = supervise(serviceSpecs(['web'], '/tmp', {}), { signals, graceMs: 5, log: () => {}, spawnChild: () => child });
  signals.emit('SIGINT'); assert.equal(await promise, 130); assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']);
});
test('SIGTERM and spawn errors cannot leave sibling processes running', async () => {
  for (const failure of ['signal', 'error', 'throw']) {
    const signals = new EventEmitter(), children = [];
    const promise = supervise(serviceSpecs(undefined, '/tmp', environment), { signals, log: () => {}, spawnChild: () => {
      if (failure === 'throw' && children.length === 1) throw new Error('spawn failed');
      const child = fakeChild(); children.push(child); return child;
    } });
    if (failure === 'signal') signals.emit('SIGTERM');
    if (failure === 'error') children[1].emit('error', new Error('ENOENT'));
    assert.equal(await promise, failure === 'signal' ? 143 : 1);
    assert.deepEqual(children[0].kills, ['SIGTERM']);
  }
});
