import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, chmod, symlink, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const service = fileURLToPath(new URL('../', import.meta.url));
const configUrl = new URL('../src/config.mjs', import.meta.url).href;
function productionEnv() {
  return { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', CONTROL_API_HOST: '0.0.0.0' };
}

test('offline smoke scopes development mode to synthetic child without changing production image defaults', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sr-smoke-config-'));
  try {
    const bin = path.join(directory, 'bin');
    await mkdir(bin);
    // Stub media tools only: this is an environment-boundary regression. The
    // separate real runtime-smoke command exercises actual FFmpeg/Python codecs.
    for (const name of ['ffmpeg', 'ffprobe', 'python']) {
      const file = path.join(bin, name);
      await writeFile(file, '#!/bin/sh\nexit 0\n'); await chmod(file, 0o755);
    }
    await symlink(process.execPath, path.join(bin, 'node'));
    const smoke = path.join(directory, 'runtime-smoke.sh');
    await writeFile(smoke, await readFile(path.join(service, 'scripts/runtime-smoke.sh'), 'utf8'));
    await writeFile(path.join(directory, 'reference-analysis-smoke.mjs'), `
      import assert from 'node:assert/strict';
      import { config } from ${JSON.stringify(configUrl)};
      assert.equal(config.production, false);
      assert.equal(config.providerDispatchEnabled, false);
      assert.equal(config.apiHost, '127.0.0.1');
      assert.equal(config.workerHost, '127.0.0.1');
      assert.equal(process.env.NODE_ENV, 'test');
      assert.equal(process.env.CONTROL_RUNTIME_MODE, 'development');
      assert.equal(config.access, null);
      console.log('offline-config-only');
    `);
    const result = spawnSync('sh', [smoke], { encoding: 'utf8', timeout: 5000, env: {
      ...productionEnv(), PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      CONTROL_RUNTIME_MODE: 'production', CONTROL_WORKER_HOST: '0.0.0.0',
      CONTROL_REFERENCE_ANALYSIS_PYTHON: path.join(bin, 'python')
    } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /offline-config-only/);
    const dockerfile = await readFile(path.join(service, 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /ENV NODE_ENV=production/);
    assert.doesNotMatch(dockerfile, /ENV[^\n]*CONTROL_RUNTIME_MODE=development/);
    assert.match(dockerfile, /CMD \["node", "src\/api.mjs"\]/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

for (const [name, extra, message] of [
  ['missing explicit production mode', {}, /requires explicit CONTROL_RUNTIME_MODE=production/],
  ['missing production authentication configuration', { CONTROL_RUNTIME_MODE: 'production' }, /CONTROL_PUBLIC_ORIGIN must be explicitly configured/],
  ['attempted development mode under production NODE_ENV', { CONTROL_RUNTIME_MODE: 'development' }, /requires explicit CONTROL_RUNTIME_MODE=production/]
]) {
  test(`actual API startup fails closed for ${name}`, () => {
    const result = spawnSync(process.execPath, [path.join(service, 'src/api.mjs')], {
      cwd: service, env: { ...productionEnv(), ...extra }, encoding: 'utf8', timeout: 5000
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout, /control_api_listening=/);
  });
}

test('owner-dispatched packaging retains the pinned hash-locked Python runtime without restoring a control-suite release gate', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const dockerfile = await readFile(path.join(service, 'Dockerfile'), 'utf8');
  assert.match(workflow, /on:\n  workflow_dispatch:/);
  assert.match(workflow, /test "\$GITHUB_EVENT_NAME" = workflow_dispatch/);
  assert.match(workflow, /test "\$RELEASE_COMMIT" = "\$GITHUB_SHA"/);
  assert.doesNotMatch(workflow, /pnpm test:control/);
  assert.match(dockerfile, /FROM python:3\.12\.12-slim-bookworm AS python-runtime/);
  assert.match(dockerfile, /COPY --from=python-runtime \/usr\/local \/usr\/local/);
  assert.match(dockerfile, /python3 -m venv \/opt\/reference-analysis/);
  assert.match(dockerfile, /\/opt\/reference-analysis\/bin\/pip install --no-cache-dir --require-hashes --only-binary=:all: -r scripts\/requirements-reference-analysis\.lock/);
  assert.match(dockerfile, /CONTROL_REFERENCE_ANALYSIS_PYTHON=\/opt\/reference-analysis\/bin\/python/);
});

test('sampled engine is built from pinned official source for the runner ABI and smoked without enabling dispatch',async()=>{
 const docker=await readFile(path.join(service,'Dockerfile'),'utf8'),smoke=await readFile(path.join(service,'scripts/runtime-smoke.sh'),'utf8');
 assert.match(docker,/FROM debian:bookworm-slim AS sfizz-builder/);
 assert.match(docker,/https:\/\/github.com\/sfztools\/sfizz\/releases\/download\/1.2.3\/sfizz-1.2.3.tar.gz/);
 assert.match(docker,/a9339eac7620d7f0f6b44bdfe860680fab73e66efad4b5f15b21198dd9436822/);
 assert.match(docker,/sha256sum -c -/);assert.match(docker,/\(cd source && \.\.\/build\/library\/bin\/sfizz_tests\)/);
 assert.match(docker,/COPY --from=sfizz-builder \/opt\/sfizz \/opt\/service-road-performers/);
 assert.match(docker,/cp source\/LICENSE source\/AUTHORS.md/);assert.match(smoke,/sfizz-runtime-smoke.py/);
 assert.doesNotMatch(docker,/CONTROL_PERFORMANCE_DISPATCH_ENABLED=true/);
});
