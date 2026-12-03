import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareAndStartIfCurrent } from './playback-guard.js';

test('a canceled request never prepares or starts', async () => {
  let prepared = false;
  let started = false;
  const result = await prepareAndStartIfCurrent(
    () => false,
    async () => { prepared = true; return 'controller'; },
    async () => { started = true; },
    () => {}
  );

  assert.equal(result, false);
  assert.equal(prepared, false);
  assert.equal(started, false);
});

test('a request canceled during preparation discards its late result without starting it', async () => {
  let current = true;
  let resolvePreparation;
  let started = false;
  const discarded = [];
  const request = prepareAndStartIfCurrent(
    () => current,
    () => new Promise((resolve) => { resolvePreparation = resolve; }),
    async () => { started = true; },
    async (controller) => { discarded.push(controller); }
  );

  await Promise.resolve();
  current = false;
  resolvePreparation('late controller');

  assert.equal(await request, false);
  assert.equal(started, false);
  assert.deepEqual(discarded, ['late controller']);
});

test('a current request starts exactly once and is retained', async () => {
  let starts = 0;
  let discards = 0;
  const result = await prepareAndStartIfCurrent(
    () => true,
    async () => 'controller',
    async (controller) => { assert.equal(controller, 'controller'); starts += 1; },
    () => { discards += 1; }
  );

  assert.equal(result, true);
  assert.equal(starts, 1);
  assert.equal(discards, 0);
});
