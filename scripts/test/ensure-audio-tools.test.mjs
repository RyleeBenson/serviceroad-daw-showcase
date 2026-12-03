import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// Real Bash with a closed, mocked PATH: these tests cannot run real sudo, apt,
// Python package installation, or audio tools and never contact a repository.
const script = fileURLToPath(new URL('../ci/ensure-audio-tools.sh', import.meta.url));
const bash = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
const stub = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const env = process.env;
const config = JSON.parse(env.FAKE_CONFIG);
const installed = fs.existsSync(env.FAKE_INSTALLED);
fs.appendFileSync(env.FAKE_CALLS, JSON.stringify({ name, args, installed, root: env.FAKE_ROOT === '1' }) + '\\n');
const unavailable = capability => (installed ? config.postInstallBroken : config.missing).includes(capability);
const run = (command, rest, overrides = {}) => {
  const result = spawnSync(command, rest, { stdio: 'inherit', env: { ...env, ...overrides } });
  process.exit(result.status ?? 127);
};
if (name === 'sudo') {
  if (args.shift() !== '-n') process.exit(90);
  if (config.failure === 'sudo') process.exit(1);
  run(args.shift(), args, { FAKE_ROOT: '1' });
} else if (name === 'timeout') {
  if (args.shift() !== '--kill-after=10s') process.exit(91);
  const duration = args.shift();
  if (!['10s', '20s', '60s', '180s'].includes(duration)) process.exit(92);
  const command = args.shift();
  if (command === 'apt-get') {
    const phase = args.includes('update') ? 'update' : 'install';
    if (env.FAKE_ROOT !== '1') process.exit(93);
    if (config.failure === phase + '-timeout') process.exit(124);
  }
  run(command, args);
} else if (name === 'apt-get') {
  if (env.FAKE_ROOT !== '1') process.exit(94);
  const phase = args.includes('update') ? 'update' : 'install';
  if (config.failure === phase) process.exit(100);
  if (phase === 'install') fs.writeFileSync(env.FAKE_INSTALLED, 'installed');
  console.log('SIMULATED apt-get ' + phase);
} else if (name === 'ffmpeg' || name === 'ffprobe') {
  if (args.join(' ') !== '-version') process.exit(95);
  if (unavailable(name)) process.exit(1);
  if (!installed && config.emptyVersion === name) process.exit(0);
  console.log(name + ' version SIMULATED-1.0\\nSIMULATED build configuration');
} else if (name === 'python3') {
  if (args[0] !== '-I' || args[1] !== '-c') process.exit(96);
  if (config.failure === 'system-python') process.exit(1);
  const code = args[2];
  if (code.includes('# audio-tools:venv')) {
    if (unavailable('venv')) process.exit(1);
    console.log('System Python venv/ensurepip: SIMULATED 25.0');
  } else if (code.includes('# audio-tools:sndfile')) {
    if (unavailable('sndfile')) process.exit(1);
    console.log('Native libsndfile: SIMULATED libsndfile.so.1 1.2.0');
  } else if (code.includes('System Python:')) {
    console.log('System Python: SIMULATED /usr/bin/python3 3.12.3');
  } else process.exit(97);
} else if (name === 'dpkg-query') {
  if (config.failure === 'provenance') process.exit(1);
  for (const item of args.slice(2)) console.log(item + ' SIMULATED-1.0');
} else process.exit(98);
`;

async function fixture(t, config = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'service-road-audio-tools-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, 'bin');
  await mkdir(bin);
  await Promise.all(['sudo', 'timeout', 'apt-get', 'ffmpeg', 'ffprobe', 'python3', 'dpkg-query'].map(
    name => writeFile(join(bin, name), stub, { mode: 0o755 }),
  ));
  const env = {
    ...process.env,
    PATH: bin,
    AUDIO_TOOLS_SYSTEM_PYTHON: join(bin, 'python3'),
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    FAKE_CONFIG: JSON.stringify({ missing: [], postInstallBroken: [], ...config }),
    FAKE_CALLS: join(directory, 'calls.jsonl'),
    FAKE_INSTALLED: join(directory, 'installed'),
    FAKE_ROOT: '',
  };
  return {
    env,
    run: () => spawnSync(bash, [script], { cwd: directory, env, encoding: 'utf8', timeout: 15_000 }),
    calls: async () => (await readFile(env.FAKE_CALLS, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse),
  };
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.signal, null);
}

function failed(result, status) {
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.signal, null, 'the helper must finish; the test timeout is not a pass');
  if (status !== undefined) assert.equal(result.status, status, result.stdout + result.stderr);
}

test('usable runner capabilities are executed, reported, and reused without any apt or sudo call', async t => {
  const f = await fixture(t);
  const result = f.run();
  succeeded(result);
  assert.match(result.stdout, /ffmpeg version SIMULATED/);
  assert.match(result.stdout, /ffprobe version SIMULATED/);
  assert.match(result.stdout, /System Python venv\/ensurepip/);
  assert.match(result.stdout, /Native libsndfile/);
  assert.match(result.stdout, /no apt commands needed/);
  const calls = await f.calls();
  assert.deepEqual(calls.filter(call => ['sudo', 'apt-get', 'dpkg-query'].includes(call.name)), []);
  assert.equal(calls.filter(call => call.name === 'python3').length, 3);
  assert.equal(calls.filter(call => ['ffmpeg', 'ffprobe'].includes(call.name)).length, 2);
});

for (const [missing, packages] of [
  [['ffmpeg'], ['ffmpeg']],
  [['ffprobe'], ['ffmpeg']],
  [['ffmpeg', 'ffprobe'], ['ffmpeg']],
  [['venv'], ['python3-venv']],
  [['sndfile'], ['libsndfile1']],
  [['ffmpeg', 'ffprobe', 'venv', 'sndfile'], ['ffmpeg', 'python3-venv', 'libsndfile1']],
]) {
  test('only packages for missing capabilities are installed: ' + missing.join(', '), async t => {
    const f = await fixture(t, { missing });
    const result = f.run();
    succeeded(result);
    const calls = await f.calls();
    const apt = calls.filter(call => call.name === 'apt-get');
    assert.equal(apt.length, 2);
    assert.equal(apt[0].args.at(-1), 'update');
    assert.deepEqual(apt[1].args.slice(apt[1].args.indexOf('install')), ['install', '-y', '--no-install-recommends', ...packages]);
    assert.ok(apt.every(call => call.root), 'apt must run under the root-owned timeout');
    const sudo = calls.filter(call => call.name === 'sudo');
    assert.deepEqual(sudo.map(call => call.args.slice(0, 5)), [
      ['-n', 'timeout', '--kill-after=10s', '60s', 'apt-get'],
      ['-n', 'timeout', '--kill-after=10s', '180s', 'apt-get'],
    ]);
    for (const call of apt) {
      assert.ok(call.args.includes('Acquire::Retries=1'));
      assert.ok(call.args.includes('Acquire::http::Timeout=20'));
      assert.ok(call.args.includes('Acquire::https::Timeout=20'));
      assert.ok(call.args.includes('DPkg::Lock::Timeout=15'));
      assert.doesNotMatch(call.args.join(' '), /allow-unauthenticated|AllowInsecure|AllowDowngrade|trusted=yes|sourceslist/);
    }
    assert.ok(apt[0].args.includes('APT::Update::Error-Mode=any'));
    assert.equal(calls.filter(call => call.name === 'timeout' && call.root).length, 2);
    assert.deepEqual(calls.find(call => call.name === 'dpkg-query').args.slice(2), packages);
    const rechecked = calls.filter(call => call.installed);
    assert.ok(rechecked.some(call => call.name === 'ffmpeg'));
    assert.ok(rechecked.some(call => call.name === 'ffprobe'));
    assert.ok(rechecked.some(call => call.name === 'python3' && call.args[2].includes('# audio-tools:venv')));
    assert.ok(rechecked.some(call => call.name === 'python3' && call.args[2].includes('# audio-tools:sndfile')));
    assert.match(result.stdout, /Verified CPU audio tools/);
  });
}

for (const [failure, status] of [['sudo', 1], ['update', 100], ['install', 100], ['update-timeout', 124], ['install-timeout', 124]]) {
  test('apt ' + failure + ' fails closed with no retry or inferred success', async t => {
    const f = await fixture(t, { missing: ['ffmpeg'], failure });
    const result = f.run();
    failed(result, status);
    assert.doesNotMatch(result.stdout, /Rechecking|Verified CPU audio tools/);
    const calls = await f.calls();
    assert.equal(calls.filter(call => call.name === 'dpkg-query').length, 0);
    assert.ok(calls.filter(call => call.name === 'sudo').length <= 2);
    if (['sudo', 'update', 'update-timeout'].includes(failure)) {
      assert.ok(!calls.some(call => call.name === 'apt-get' && call.args.includes('install')));
    }
  });
}

for (const capability of ['ffmpeg', 'ffprobe', 'venv', 'sndfile']) {
  test('successful apt cannot conceal unusable post-install capability: ' + capability, async t => {
    const f = await fixture(t, { missing: ['ffmpeg'], postInstallBroken: [capability] });
    const result = f.run();
    failed(result, 1);
    assert.match(result.stdout, /Rechecking required CPU audio capabilities/);
    assert.match(result.stderr, /still unusable after installation/);
    assert.doesNotMatch(result.stdout, /Verified CPU audio tools/);
  });
}

test('an executable that exits successfully without version output is not a usable audio tool', async t => {
  const f = await fixture(t, { emptyVersion: 'ffmpeg' });
  succeeded(f.run());
  const install = (await f.calls()).find(call => call.name === 'apt-get' && call.args.includes('install'));
  assert.deepEqual(install.args.slice(-4), ['install', '-y', '--no-install-recommends', 'ffmpeg']);
});

test('an unusable system interpreter fails before apt rather than guessing library availability', async t => {
  const f = await fixture(t, { failure: 'system-python' });
  const result = f.run();
  failed(result, 1);
  assert.match(result.stderr, /system Python interpreter is not usable/);
  assert.ok(!(await f.calls()).some(call => ['sudo', 'apt-get'].includes(call.name)));
});

test('local and persistent runners cannot install packages', async t => {
  for (const [actions, environment] of [['', ''], ['true', 'self-hosted'], ['', 'github-hosted']]) {
    const f = await fixture(t, { missing: ['venv'] });
    f.env.GITHUB_ACTIONS = actions;
    f.env.RUNNER_ENVIRONMENT = environment;
    const result = f.run();
    failed(result, 1);
    assert.match(result.stderr, /requires a disposable GitHub-hosted Actions job/);
    assert.ok(!(await f.calls()).some(call => ['sudo', 'apt-get'].includes(call.name)));
  }
});

test('read-only reuse remains available outside CI', async t => {
  const f = await fixture(t);
  delete f.env.GITHUB_ACTIONS;
  delete f.env.RUNNER_ENVIRONMENT;
  succeeded(f.run());
  assert.ok(!(await f.calls()).some(call => ['sudo', 'apt-get'].includes(call.name)));
});

test('missing installed-package provenance is an error', async t => {
  const f = await fixture(t, { missing: ['sndfile'], failure: 'provenance' });
  const result = f.run();
  failed(result, 1);
  assert.doesNotMatch(result.stdout, /Verified CPU audio tools/);
});
