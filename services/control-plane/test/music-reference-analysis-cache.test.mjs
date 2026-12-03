import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeMusicReference } from '../src/music-reference-analysis.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture() {
  const rate = 22050, frames = rate, bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i += 1) bytes.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 110 * i / rate)), 44 + i * 2);
  return { bytes, snapshot: { kind: 'audio', sha256: sha(bytes), contentType: 'audio/wav', startSample: '0', endSample: String(frames), sampleRateHz: rate } };
}

async function runner(t, { mode = 'success' } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sr-reference-cache-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const binary = path.join(directory, 'fake-python');
  const record = path.join(directory, 'invocation.json');
  await writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const argument = name => args[args.indexOf(name) + 1];
const cache = process.env.NUMBA_CACHE_DIR;
fs.mkdirSync(cache, { recursive: true });
fs.writeFileSync(path.join(cache, 'synthetic-compiled-artifact'), 'test');
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ cache, input: argument('--input'), faulthandler: process.env.PYTHONFAULTHANDLER }));
if (${JSON.stringify(mode)} === 'fail') { process.stderr.write('synthetic runner failure'); process.exit(42); }
else if (${JSON.stringify(mode)} === 'timeout') { setTimeout(() => {}, 30000); }
else { process.stdout.write(JSON.stringify({ sourceSha256: argument('--source-sha256'), analysisInputSha256: argument('--slice-sha256'), analysisVersion: 'test', library: { name: 'test' } })); }
`, { mode: 0o700 });
  return { binary, record };
}

test('parallel audio analysis isolates Numba caches and preserves the parent environment', async t => {
  const original = process.env.NUMBA_CACHE_DIR;
  const inherited = path.join(os.tmpdir(), 'sr-shared-cache-must-not-be-used');
  process.env.NUMBA_CACHE_DIR = inherited;
  t.after(() => { if (original === undefined) delete process.env.NUMBA_CACHE_DIR; else process.env.NUMBA_CACHE_DIR = original; });
  const runners = await Promise.all([runner(t), runner(t)]);
  await Promise.all(runners.map(({ binary }) => analyzeMusicReference(fixture(), { pythonBinary: binary })));
  const records = await Promise.all(runners.map(async ({ record }) => JSON.parse(await readFile(record, 'utf8'))));
  assert.notEqual(records[0].cache, records[1].cache);
  for (const record of records) {
    assert.equal(path.dirname(record.cache), path.dirname(record.input));
    assert.equal(path.basename(record.cache), 'numba-cache');
    assert.equal(record.faulthandler, '1');
    assert.notEqual(record.cache, inherited);
    await assert.rejects(stat(path.dirname(record.cache)), { code: 'ENOENT' });
  }
  assert.equal(process.env.NUMBA_CACHE_DIR, inherited);
});

for (const mode of ['fail', 'timeout']) {
  test(`audio analysis removes its private cache after runner ${mode}`, async t => {
    const { binary, record } = await runner(t, { mode });
    await assert.rejects(analyzeMusicReference(fixture(), { pythonBinary: binary, timeoutMs: 2000 }), mode === 'fail' ? /exited 42: synthetic runner failure/ : /exceeded 2000 ms/);
    const { cache } = JSON.parse(await readFile(record, 'utf8'));
    await assert.rejects(stat(path.dirname(cache)), { code: 'ENOENT' });
  });
}
