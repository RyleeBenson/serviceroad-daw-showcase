import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquirePhaseAProviderSlot } from '../src/phase-a-provider-slot.mjs';

async function tempRoot(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'phase-a-slot-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('a process killed after acquiring stale-owner recovery no longer wedges the provider slot', async t => {
  const directory = await tempRoot(t), rootDirectory = path.join(directory, 'slot');
  await mkdir(rootDirectory);
  await writeFile(path.join(rootDirectory, 'owner.json'), JSON.stringify({ identity: 'dead-main-owner', pid: 987654321 }));
  await mkdir(`${rootDirectory}.recovery`);
  await writeFile(path.join(`${rootDirectory}.recovery`, 'owner.json'), JSON.stringify({ identity: 'dead-recovery-owner', pid: 987654322 }));

  const release = await acquirePhaseAProviderSlot({ rootDirectory, minStartIntervalMs: 0, isAlive: pid => pid === process.pid, wait: async () => assert.fail('stale recovery should be reclaimed without waiting') });
  const owner = JSON.parse(await readFile(path.join(rootDirectory, 'owner.json'), 'utf8'));
  assert.equal(owner.pid, process.pid);
  await assert.rejects(readFile(path.join(`${rootDirectory}.recovery`, 'owner.json')), { code: 'ENOENT' });
  await release();
});

test('an old ownerless recovery directory left by a crash is reclaimed', async t => {
  const directory = await tempRoot(t), rootDirectory = path.join(directory, 'slot');
  await mkdir(rootDirectory);
  await writeFile(path.join(rootDirectory, 'owner.json'), JSON.stringify({ identity: 'dead-main-owner', pid: 987654321 }));
  const recoveryDirectory = `${rootDirectory}.recovery`;
  await mkdir(recoveryDirectory);
  const stale = new Date(Date.now() - 20_000);
  await utimes(recoveryDirectory, stale, stale);

  const release = await acquirePhaseAProviderSlot({ rootDirectory, minStartIntervalMs: 0, isAlive: pid => pid === process.pid, wait: async () => assert.fail('stale recovery should be reclaimed without waiting') });
  const owner = JSON.parse(await readFile(path.join(rootDirectory, 'owner.json'), 'utf8'));
  assert.equal(owner.pid, process.pid);
  await release();
});
