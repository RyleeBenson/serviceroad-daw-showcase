import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
const helper = fileURLToPath(new URL('./helpers/audio-transform-retention-crash-child.mjs', import.meta.url));

test('default Node discovery executes the crash helper without IPC and exits cleanly', async () => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const result = await promisify(execFile)(process.execPath, ['--test', helper], { timeout: 10000, env });
  assert.match(result.stdout, /pass 1/);
  assert.doesNotMatch(result.stderr, /unsettled top-level await|Crash fixture requires/);
});

test('standalone stage arguments cannot start an IPC-only crash fixture', async () => {
  await assert.rejects(promisify(execFile)(process.execPath, [helper, 'audio'], { timeout: 10000 }), error => error.code === 1 && /requires an IPC parent/.test(error.stderr));
});

for (const args of [[], ['invalid'], ['audio', 'extra']]) test(`malformed IPC crash invocation ${JSON.stringify(args)} rejects before evidence is created`, { timeout: 10000 }, async t => {
  const child = fork(helper, args, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  let stderr = '', messages = 0;
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('message', () => { messages++; });
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, 1); assert.equal(signal, null); assert.equal(messages, 0);
  assert.match(stderr, /requires an IPC parent and exactly one supported stage/);
});
