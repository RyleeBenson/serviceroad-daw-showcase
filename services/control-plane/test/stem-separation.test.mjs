import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStemJobs } from '../src/stem-jobs.mjs';
import { dispatchStemRoute } from '../src/stem-api.mjs';
import { inspectStemWav, stemCapability, runStemTool } from '../src/stem-runtime.mjs';

const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const input = { songId, sourceAssetId, sourceSha256: 'a'.repeat(64), idempotencyKey: 'synthetic-stem-test-1' };
const ready = async () => ({ available: true });
async function root(t) { const dir = await mkdtemp(path.join(tmpdir(), 'sr-stem-test-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }

test('unavailable runtime reports diagnostics and never claims stems', async t => {
  const result = await stemCapability({ configPath: path.join(await root(t), 'missing.json') });
  assert.equal(result.available, false); assert.equal(result.state, 'unavailable');
  assert.equal(result.automaticDownloads, false); assert.deepEqual(result.stemNames, ['drums', 'bass', 'other', 'vocals']);
});

test('stem job persists output and replays idempotently across service recreation', async t => {
  const dir = await root(t); let calls = 0;
  const service = createStemJobs({ root: dir, capability: ready, perform: async () => { calls++; return { stems: [{ name: 'other', estimated: true }], receipt: { synthetic: true } }; } });
  const accepted = await service.start(input); assert.equal(accepted.reused, false);
  await service.wait(accepted.job.id);
  assert.equal((await service.get(songId, accepted.job.id)).status, 'succeeded');
  const reopened = createStemJobs({ root: dir, capability: ready, perform: async () => { throw new Error('must not rerun'); } });
  assert.equal((await reopened.start(input)).reused, true); assert.equal(calls, 1);
  await assert.rejects(() => reopened.start({ ...input, sourceSha256: 'b'.repeat(64) }), error => error.code === 'idempotency_conflict');
  assert.equal(await reopened.get('44444444-4444-4444-8444-444444444444', accepted.job.id), null);
});

test('single-concurrency lock rejects overlapping work and failure is durable', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const dir = await root(t);
  const one = createStemJobs({ root: dir, capability: ready, perform: async () => { await pending; throw new Error('synthetic failure'); } });
  const accepted = await one.start(input);
  const two = createStemJobs({ root: dir, capability: ready, perform: async () => assert.fail('must not run') });
  await assert.rejects(() => two.start({ ...input, idempotencyKey: 'other-request-key' }), error => error.code === 'stem_busy');
  release(); await one.wait(accepted.job.id);
  const failed = await two.get(songId, accepted.job.id); assert.equal(failed.status, 'failed'); assert.equal(failed.error.message, 'synthetic failure');
});

test('interrupted receipt remains reviewable without automatic retry', async t => {
  const dir = await root(t), id = '55555555-5555-4555-8555-555555555555';
  await mkdir(path.join(dir, id));
  await writeFile(path.join(dir, id, 'job.json'), JSON.stringify({ id, songId, status: 'running', ownerPid: 2147483647, createdAt: new Date().toISOString() }));
  const service = createStemJobs({ root: dir, capability: ready, perform: async () => assert.fail('must not run') });
  assert.equal((await service.get(songId, id)).status, 'interrupted');
  assert.equal(JSON.parse(await readFile(path.join(dir, id, 'job.json'))).status, 'interrupted');
});

test('partial and interrupted locks do not permit another native process', async t => {
  const dir = await root(t), lock = path.join(dir, 'active.lock');
  const service = createStemJobs({ root: dir, capability: ready, perform: async () => assert.fail('must not run') });
  await writeFile(lock, '');
  await assert.rejects(() => service.start(input), error => error.code === 'stem_busy');
  await writeFile(lock, JSON.stringify({ pid: 2147483647 }));
  await assert.rejects(() => service.start(input), error => error.code === 'stem_interrupted_lock');
});

test('stem API rejects cross-Song sources and arbitrary paths before admission', async () => {
  let starts = 0;
  const deps = { getSong: async () => ({}), getSongAudioSource: async () => null, jobs: { start: async () => { starts++; } } };
  const route = { method: 'POST', pathname: `/v1/songs/${songId}/stem-separations`, body: { sourceAssetId }, idempotencyKey: input.idempotencyKey };
  await assert.rejects(() => dispatchStemRoute(route, deps), error => error.status === 404);
  await assert.rejects(() => dispatchStemRoute({ ...route, body: { sourceAssetId, inputPath: '/private/audio.wav' } }, deps), error => error.code === 'invalid_stem_request');
  assert.equal(starts, 0);
});

test('stem API admits immutable linked audio with 202 and status URL', async () => {
  const deps = { getSong: async () => ({}), getSongAudioSource: async () => ({ asset: { id: sourceAssetId } }), getAsset: async () => ({ contentType: 'audio/wav', sha256: input.sourceSha256, byteCount: 1000, durationMs: 1000 }),
    jobs: { start: async value => { assert.deepEqual(value, input); return { reused: false, job: { id: sourceAssetId } }; } } };
  const result = await dispatchStemRoute({ method: 'POST', pathname: `/v1/songs/${songId}/stem-separations`, body: { sourceAssetId }, idempotencyKey: input.idempotencyKey }, deps);
  assert.equal(result.status, 202); assert.match(result.body.statusUrl, /stem-separations/);
});

function floatWav(value = 0.25) {
  const b = Buffer.alloc(52); b.write('RIFF'); b.writeUInt32LE(44, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt32LE(352800, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34);
  b.write('data', 36); b.writeUInt32LE(8, 40); b.writeFloatLE(value, 44); b.writeFloatLE(value, 48); return b;
}
test('output validation checks real float samples, format and rate', () => {
  assert.equal(inspectStemWav(floatWav()).sampleCount, 1);
  assert.throws(() => inspectStemWav(floatWav(NaN)), /non-finite/);
  const wrongRate = floatWav(); wrongRate.writeUInt32LE(48000, 24); assert.throws(() => inspectStemWav(wrongRate), /44.1/);
});

test('local worker kills a tool exceeding its bounded time', async () => {
  await assert.rejects(() => runStemTool(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { timeoutMs: 30 }), error => error.code === 'stem_timeout');
});
