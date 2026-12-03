import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareAudioPerceptionInput, validateAudioPerceptionPreparedInput } from '../src/audio-perception-input.mjs';
import { sha256Hex } from '../src/domain.mjs';
import { audioPerceptionFixture } from './fixtures/audio-perception-fixtures.mjs';

test('perception preparation measures decoded frames and preserves stereo/rate with exact crop hashes', async () => {
  const fixture = audioPerceptionFixture('mixed', { channels: 2 });
  const input = await prepareAudioPerceptionInput(fixture);
  const receipt = validateAudioPerceptionPreparedInput(input, fixture);
  assert.equal(receipt.decoded.sampleCount, '16000'); assert.equal(receipt.prepared.sampleCount, '12800');
  assert.equal(receipt.prepared.channels, 2); assert.equal(receipt.prepared.sampleRateHz, 16000);
  assert.deepEqual(receipt.source.selectedSamples, { startSample: '1600', endSample: '14400' });
  assert.equal(receipt.prepared.sha256, sha256Hex(input.preparedBytes)); assert.equal(receipt.sourceCrop.sha256, sha256Hex(input.cropBytes));
  assert.equal(receipt.originalPreserved, true); assert.equal(receipt.sourceReferenceContentHash, fixture.snapshot.contentHash);
  assert.ok(Object.isFrozen(receipt)); assert.deepEqual(receipt.conversions.map(value => value.operation), ['exact-decoded-frame-crop', 'quantize']);
});
test('flat saved references prepare and bind identically', async () => {
  const fixture = audioPerceptionFixture('hum', { flat: true }); const input = await prepareAudioPerceptionInput(fixture);
  assert.equal(validateAudioPerceptionPreparedInput(input, fixture).source.originalAssetId, fixture.snapshot.assetId);
});
test('original hash, measured range/rate, bounded limits and prepared/crop mutations fail closed', async () => {
  const fixture = audioPerceptionFixture();
  await assert.rejects(prepareAudioPerceptionInput({ ...fixture, bytes: Buffer.from('wrong') }), /source asset bytes/);
  await assert.rejects(prepareAudioPerceptionInput({ ...fixture, snapshot: { ...fixture.snapshot, selection: { ...fixture.snapshot.selection, endSample: '20000' } } }), /measured decoded/);
  await assert.rejects(prepareAudioPerceptionInput({ ...fixture, snapshot: { ...fixture.snapshot, selection: { ...fixture.snapshot.selection, sampleRateHz: 24000 } } }), /sample rate/);
  await assert.rejects(prepareAudioPerceptionInput(fixture, { limits: { maxPreparedBytes: 10 } }), /byte limit/);
  const input = await prepareAudioPerceptionInput(fixture); const changed = { ...input, preparedBytes: Buffer.from(input.preparedBytes) }; changed.preparedBytes[50] ^= 1;
  assert.throws(() => validateAudioPerceptionPreparedInput(changed, fixture), /byte hash mismatch/);
  assert.throws(() => validateAudioPerceptionPreparedInput(input, { ...fixture, sourceReferenceId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }), /reference mismatch/);
});
