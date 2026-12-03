import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// Simulated Docker/commit boundary, real Bash/gzip/tar/checksum filesystem work.
// These tests do not build or load a real image and do not contact any provider.
const root = fileURLToPath(new URL('../../', import.meta.url));
const script = join(root, 'scripts/package-tested-cpu.sh');
const commit = 'a'.repeat(40);
const imageId = 'sha256:' + 'b'.repeat(64);
const otherImageId = 'sha256:' + 'c'.repeat(64);
const dockerStub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const env = process.env;
const mode = env.FAKE_MODE;
fs.appendFileSync(env.FAKE_CALLS, JSON.stringify(args) + '\\n');
const pruned = fs.existsSync(env.FAKE_PRUNED);
const saved = fs.existsSync(env.FAKE_SAVED);
const loaded = fs.existsSync(env.FAKE_LOADED);
const smoked = fs.existsSync(env.FAKE_SMOKED);
if (args.join(' ') === 'system df') {
  console.log('SIMULATED Docker cache metrics');
} else if (args.join(' ') === 'builder prune --all --force') {
  if (mode === 'prune-failure') process.exit(23);
  fs.writeFileSync(env.FAKE_PRUNED, 'done');
  if (mode === 'destination-failure') {
    const stage = fs.readdirSync('.release').find(x => x.startsWith('cpu-package.'));
    fs.mkdirSync('.release/' + stage + '/image.tar.gz');
  }
  console.log('SIMULATED unused builder cache cleanup');
} else if (args[0] === 'image' && args[1] === 'inspect' && args[2] === '--format={{.Id}}' && args[3] === env.FAKE_IMAGE) {
  const changed = mode === 'initial-id-mismatch' || (mode === 'prune-id-mismatch' && pruned) || (mode === 'save-id-mismatch' && saved) || (mode === 'load-id-mismatch' && loaded) || (mode === 'smoke-id-mismatch' && smoked);
  console.log(changed ? env.FAKE_OTHER_ID : env.FAKE_ID);
} else if (args[0] === 'save' && args[1] === env.FAKE_IMAGE) {
  fs.writeFileSync(env.FAKE_SAVED, 'done');
  fs.writeFileSync(1, mode === 'invalid-tar' ? Buffer.from('not a tar archive') : mode === 'empty-tar' ? Buffer.alloc(10240) : fs.readFileSync(env.FAKE_ARCHIVE));
  if (mode === 'producer-failure') process.exit(19);
} else if (args.join(' ') === 'load') {
  const input = fs.readFileSync(0);
  fs.writeFileSync(env.FAKE_LOAD_INPUT, input);
  if (!require('node:zlib').gunzipSync(input).equals(fs.readFileSync(env.FAKE_ARCHIVE))) process.exit(94);
  if (mode === 'load-failure') process.exit(29);
  fs.writeFileSync(env.FAKE_LOADED, 'done');
  console.log('SIMULATED archive load: ' + env.FAKE_IMAGE);
} else if (args.join(' ') === ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', env.FAKE_IMAGE, 'scripts/runtime-smoke.sh'].join(' ')) {
  if (!loaded) process.exit(95);
  if (mode === 'smoke-failure') process.exit(31);
  fs.writeFileSync(env.FAKE_SMOKED, 'done');
  console.log('SIMULATED offline runtime smoke');
} else {
  console.error('Unexpected Docker command: ' + JSON.stringify(args));
  process.exit(90);
}
`;

async function fixture(t, mode = '') {
  const dir = await mkdtemp(join(tmpdir(), 'service-road-cpu-package-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const runnerTemp = join(dir, 'runner-temp');
  const evidence = join(runnerTemp, 'sampled-runtime');
  const source = join(dir, 'fixture');
  await Promise.all([mkdir(bin), mkdir(evidence, { recursive: true }), mkdir(source)]);
  await Promise.all([
    writeFile(join(bin, 'docker'), dockerStub, { mode: 0o755 }),
    writeFile(join(bin, 'git'), '#!/bin/sh\ntest "$*" = "rev-parse HEAD" || exit 91\nprintf "%s\\n" "$FAKE_COMMIT"\n', { mode: 0o755 }),
    writeFile(join(evidence, 'image-id'), imageId + '\n'),
    writeFile(join(evidence, 'commit'), commit + '\n'),
    writeFile(join(source, 'fixture.txt'), 'Simulated image archive; not a loadable Docker image.\n'),
  ]);
  const archive = join(dir, 'fixture.tar');
  const packed = spawnSync('tar', ['-cf', archive, '-C', source, 'fixture.txt'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const realGzip = spawnSync('sh', ['-c', 'command -v gzip'], { encoding: 'utf8' });
  assert.equal(realGzip.status, 0, realGzip.stderr);
  if (mode === 'corrupt-gzip' || mode === 'write-failure') {
    await writeFile(join(bin, 'gzip'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.slice(2).join(' ') !== '-n -1') {
  const result = require('node:child_process').spawnSync(process.env.FAKE_REAL_GZIP, process.argv.slice(2), { stdio: 'inherit' });
  process.exit(result.status ?? 92);
}
fs.readFileSync(0);
if (process.env.FAKE_MODE === 'write-failure') {
  console.error('SIMULATED gzip: stdout: No space left on device');
  process.exit(1);
}
fs.writeFileSync(1, 'corrupt compressed stream');
`, { mode: 0o755 });
  }
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RELEASE_COMMIT: commit,
    RUNNER_TEMP: runnerTemp,
    FAKE_MODE: mode,
    FAKE_REAL_GZIP: realGzip.stdout.trim(),
    FAKE_COMMIT: commit,
    FAKE_ID: imageId,
    FAKE_OTHER_ID: otherImageId,
    FAKE_IMAGE: 'service-road-control-ci:' + commit,
    FAKE_ARCHIVE: archive,
    FAKE_PRUNED: join(dir, 'pruned'),
    FAKE_SAVED: join(dir, 'saved'),
    FAKE_LOADED: join(dir, 'loaded'),
    FAKE_SMOKED: join(dir, 'smoked'),
    FAKE_LOAD_INPUT: join(dir, 'load-input.tar.gz'),
    FAKE_CALLS: join(dir, 'calls.jsonl'),
  };
  return {
    dir, bin, evidence, env,
    run: () => spawnSync('bash', [script], { cwd: dir, env, encoding: 'utf8', timeout: 15_000 }),
    calls: async () => (await readFile(env.FAKE_CALLS, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse),
  };
}

test('simulated Docker: packaging retains the exact identity and existing consumer file contract', async t => {
  const f = await fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const output = join(f.dir, '.release/cpu');
  assert.deepEqual((await readdir(output)).sort(), ['commit', 'image-id', 'image.tar.gz', 'image.tar.gz.sha256']);
  assert.equal(await readFile(join(output, 'commit'), 'utf8'), commit + '\n');
  assert.equal(await readFile(join(output, 'image-id'), 'utf8'), imageId + '\n');
  assert.deepEqual(await readFile(f.env.FAKE_LOAD_INPUT), await readFile(join(output, 'image.tar.gz')), 'loader receives the exact compressed archive');
  const checksum = spawnSync('sha256sum', ['-c', 'image.tar.gz.sha256'], { cwd: output, encoding: 'utf8' });
  assert.equal(checksum.status, 0, checksum.stderr);
  const contents = spawnSync('tar', ['-xOzf', join(output, 'image.tar.gz'), 'fixture.txt'], { encoding: 'utf8' });
  assert.equal(contents.status, 0, contents.stderr);
  assert.equal(contents.stdout, 'Simulated image archive; not a loadable Docker image.\n');
  assert.deepEqual(await readdir(join(f.dir, '.release')), ['cpu']);
  const calls = await f.calls();
  assert.deepEqual(calls.map(x => x.slice(0, 2).join(' ')), ['image inspect', 'system df', 'builder prune', 'image inspect', 'system df', 'save service-road-control-ci:' + commit, 'image inspect', 'load', 'image inspect', 'run --rm', 'image inspect']);
  assert.deepEqual(calls[2], ['builder', 'prune', '--all', '--force']);
  assert.deepEqual(calls[9], ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', 'service-road-control-ci:' + commit, 'scripts/runtime-smoke.sh']);
  assert.match(result.stdout, /before cache cleanup/);
  assert.match(result.stdout, /after cache cleanup/);
});

for (const mode of ['producer-failure', 'write-failure', 'destination-failure', 'corrupt-gzip', 'invalid-tar', 'empty-tar', 'initial-id-mismatch', 'prune-id-mismatch', 'save-id-mismatch', 'prune-failure', 'load-failure', 'load-id-mismatch', 'smoke-failure', 'smoke-id-mismatch']) {
  test('simulated Docker: ' + mode + ' fails closed without a publishable package', async t => {
    const f = await fixture(t, mode);
    const result = f.run();
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.signal, null, 'test must finish rather than time out');
    const remaining = await readdir(join(f.dir, '.release')).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    assert.deepEqual(remaining, [], 'no package or temporary archive survives failure');
    const calls = await f.calls();
    if (['initial-id-mismatch', 'prune-id-mismatch', 'prune-failure'].includes(mode)) {
      assert.ok(!calls.some(x => x[0] === 'save'), 'must not export after failed identity/cleanup');
    }
    if (mode === 'producer-failure') assert.equal(result.status, 19, 'pipefail must preserve producer failure even with valid tar bytes');
    if (mode === 'write-failure') assert.match(result.stderr, /No space left on device/);
    if (mode === 'destination-failure') assert.match(result.stderr, /Is a directory/);
    if (mode === 'corrupt-gzip') assert.match(result.stderr, /not in gzip format/);
    if (mode === 'load-failure') assert.equal(result.status, 29);
    if (mode === 'smoke-failure') assert.equal(result.status, 31);
    if (['load-failure', 'load-id-mismatch'].includes(mode)) assert.ok(!calls.some(x => x[0] === 'run'), 'must not smoke after failed load/identity');
  });
}

test('simulated Docker: mismatched commit evidence stops before Docker cleanup', async t => {
  const f = await fixture(t);
  await writeFile(join(f.evidence, 'commit'), 'd'.repeat(40) + '\n');
  assert.notEqual(f.run().status, 0);
  assert.deepEqual(await f.calls(), []);
});

test('simulated Docker: local and persistent self-hosted runners are refused before Docker commands', async t => {
  const f = await fixture(t);
  for (const [actions, environment] of [['', ''], ['true', 'self-hosted'], ['', 'github-hosted']]) {
    f.env.GITHUB_ACTIONS = actions;
    f.env.RUNNER_ENVIRONMENT = environment;
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires a disposable GitHub-hosted Actions job/);
    assert.deepEqual(await f.calls(), []);
  }
});

test('simulated Docker: existing package is retained and causes a fail-closed refusal', async t => {
  const f = await fixture(t);
  const output = join(f.dir, '.release/cpu');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'prior-output'), 'retained');
  assert.notEqual(f.run().status, 0);
  assert.equal(await readFile(join(output, 'prior-output'), 'utf8'), 'retained');
  assert.ok(!(await f.calls()).some(x => x[0] === 'builder'));
});

test('CI retains one main-only image gate and release consumes it without rebuilding', async () => {
  const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8');
  const gate = ci.slice(ci.indexOf('  cpu-image:'));
  const sourceGate = ci.slice(0, ci.indexOf('  cpu-image:'));
  assert.match(gate, /needs: test-and-build/);
  assert.match(gate, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && github\.repository == 'SelfMadeSE\/ServiceRoadDAW'/);
  assert.doesNotMatch(sourceGate, /docker (build|run|create)|package-tested-cpu\.sh/);
  assert.doesNotMatch(ci, /workflow_call|inputs\.commit/);
  assert.match(gate, /PAGES_ARTIFACT_DIGEST: sha256:\$\{\{ needs.test-and-build.outputs.pages_artifact_digest \}\}/);
  for (const check of ['pnpm test:dev', 'pnpm test:parity', 'pnpm test:web', 'pnpm test:control', 'pnpm check', 'pnpm build']) {
    assert.ok(sourceGate.includes(check), 'mandatory source gate retains ' + check);
  }
  const diagnostic = await readFile(join(root, '.github/workflows/browser-diagnostics.yml'), 'utf8');
  assert.doesNotMatch(sourceGate, /test:browser:offline|playwright install|upload_budget\.py browser/);
  assert.match(diagnostic, /on:\n  workflow_dispatch:/);
  assert.doesNotMatch(diagnostic, /\n  (push|pull_request|pull_request_target|workflow_run|schedule):|continue-on-error|id-token: write|secrets\.|azure\/login|deploy-pages|package-tested-cpu/);
  assert.match(diagnostic, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(diagnostic, /contents: read/);
  assert.doesNotMatch(diagnostic, /^    env:[\s\S]*?\$\{\{ runner\./m);
  assert.match(diagnostic, /pnpm install --frozen-lockfile/);
  assert.match(diagnostic, /pnpm build/);
  assert.match(diagnostic, /playwright install --with-deps chromium/);
  assert.match(diagnostic, /run: pnpm --filter @serviceroad\/web test:browser:offline/);
  assert.match(diagnostic, /browser_outcome: \$\{\{ steps\.browser\.outcome \}\}/);
  assert.match(diagnostic, /name: offline-browser-diagnostic-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/);
  const section = ci.slice(ci.indexOf('      - name: Preserve the exact tested CPU image for promotion'));
  const packaging = section.slice(0, section.indexOf('      - uses:'));
  assert.match(packaging, /run: bash scripts\/package-tested-cpu\.sh/);
  assert.doesNotMatch(packaging, /\bif:/);
  assert.match(section, /name: tested-cpu-image-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}[\s\S]*path: \.release\/cpu\/[\s\S]*if-no-files-found: error[\s\S]*compression-level: 0/);
  assert.ok(ci.indexOf('name: sampled-runtime-evidence') < ci.indexOf('run: bash scripts/package-tested-cpu.sh'));
  assert.ok(ci.indexOf('name: tested-pages-') < ci.indexOf('run: bash scripts/package-tested-cpu.sh'));
  assert.match(ci, /python -I -S infra\/transcription\/run_stdlib_contract_tests\.py/);
  const source = await readFile(script, 'utf8');
  assert.match(source, /set -euo pipefail/);
  assert.match(source, /docker load < "\$stage\/image\.tar\.gz"/);
  assert.match(source, /docker run --rm --network none --entrypoint sh "\$image" scripts\/runtime-smoke\.sh/);
  assert.doesNotMatch(source, /docker (system prune|image prune|image rm|rmi |build |push |pull )/);
  const deploy = await readFile(join(root, '.github/workflows/deploy-azure.yml'), 'utf8');
  assert.doesNotMatch(deploy, /uses: \.\/\.github\/workflows\/ci.yml|docker build|pnpm build|scripts\/runtime-smoke/);
  const privileged = deploy.slice(deploy.indexOf('  deploy:'));
  assert.ok(privileged.indexOf('cpu_artifact.py unpack') < privileged.indexOf('uses: azure/login@'));
  assert.ok(privileged.indexOf('docker load') < privileged.indexOf('uses: azure/login@'));
  assert.ok(privileged.indexOf('qualify-tested-release.py select') < privileged.indexOf('uses: azure/login@'));
  const verify = deploy.slice(deploy.indexOf('  verify:'), deploy.indexOf('  deploy:'));
  assert.doesNotMatch(verify, /id-token: write|environment: cpu-production|secrets\.|azure\/login|docker run/);
  assert.match(privileged, /environment: cpu-production/);
  assert.match(privileged, /verify-control-update\.py/);
});
