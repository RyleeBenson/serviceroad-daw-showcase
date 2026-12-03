import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { audioTranscriptionAttemptIdentity } from '../src/audio-transcription-identity.mjs';
import { audioTranscriptionAttemptIdentity as compatibilityIdentity } from '../src/audio-transcription-attempts.mjs';
import { stableJson, sha256Hex } from '../src/domain.mjs';
const identity = { songId: '11111111-1111-4111-8111-111111111111', requestId: '22222222-2222-4222-8222-222222222222',
  refId: '33333333-3333-4333-8333-333333333333', baseRevisionId: '44444444-4444-4444-8444-444444444444',
  referenceSha256: 'A'.repeat(64), sourceSha256: 'B'.repeat(64), selection: { startSample: '0', endSample: '24000', sampleRateHz: 24000 },
  decodedAudio: { sampleCount: '24000', sampleRateHz: 24000, channels: 1 }, providerConfigSha256: 'C'.repeat(64), options: { test: true, nested: [1, null, 'x'] } };

test('legacy attempts export is the identical pure identity implementation with unchanged canonical output', () => {
  assert.equal(compatibilityIdentity, audioTranscriptionAttemptIdentity);
  const result = audioTranscriptionAttemptIdentity(identity);
  const expected = { ...identity, referenceSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), providerConfigSha256: 'c'.repeat(64) };
  assert.equal(stableJson(result), stableJson(expected));
  assert.equal(sha256Hex(stableJson(result)), sha256Hex(stableJson(expected)));
  assert.notEqual(result.options, identity.options); assert.ok(Object.isFrozen(result.options.nested));
});

test('identity error and JSON validation boundaries stay intact', () => {
  for (const patch of [{ songId: 'bad' }, { sourceSha256: 'x' }, { selection: null }, { options: { n: Infinity } }, { options: { n: () => {} } }]) assert.throws(() => audioTranscriptionAttemptIdentity({ ...identity, ...patch }));
  const loop = {}; loop.loop = loop;
  assert.throws(() => audioTranscriptionAttemptIdentity({ ...identity, options: loop }));
  assert.deepEqual(audioTranscriptionAttemptIdentity({ ...identity, options: undefined }).options, {});
});

test('production pure identity and worker import need no unrelated CPU credentials or owner auth', () => {
  const url = new URL('../src/audio-transcription-job-worker.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`],
    { env: { PATH: process.env.PATH, NODE_ENV: 'production' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.equal(child.stdout, ''); assert.equal(child.stderr, '');
});
