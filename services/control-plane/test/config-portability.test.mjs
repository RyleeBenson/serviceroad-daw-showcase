import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const configUrl = new URL('../src/config.mjs', import.meta.url);
function loadConfig(overrides = {}) {
  const env = { ...process.env, NODE_ENV: 'test', CONTROL_RUNTIME_MODE: 'development', CONTROL_API_HOST: '127.0.0.1', CONTROL_WORKER_HOST: '127.0.0.1' };
  delete env.CONTROL_ACCEPTANCE_DIR;
  delete env.CONTROL_PROVIDER_DISPATCH_ENABLED;
  Object.assign(env, overrides);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `const {config}=await import(${JSON.stringify(configUrl.href)});console.log(JSON.stringify({acceptanceDir:config.acceptanceDir,dispatch:config.providerDispatchEnabled}));`], { cwd: '/tmp', env, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test('acceptance default is service-relative from any cwd and preserves explicit package override', () => {
  assert.equal(loadConfig().acceptanceDir, fileURLToPath(new URL('../acceptance/', import.meta.url)));
  assert.equal(loadConfig({ CONTROL_ACCEPTANCE_DIR: '/tmp/preserved-acceptance-package' }).acceptanceDir, '/tmp/preserved-acceptance-package');
});

test('copied example disables dispatch while omitted development flag retains compatibility', () => {
  const sample = parseEnv(readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8'));
  assert.equal(sample.CONTROL_PROVIDER_DISPATCH_ENABLED, 'false');
  assert.equal(loadConfig(sample).dispatch, false);
  assert.equal(loadConfig().dispatch, true);
});
