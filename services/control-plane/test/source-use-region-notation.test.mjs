import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildSourceUseObligations, validateSourceUseObligations } from '../src/source-use-obligations.mjs';

const songId = randomUUID(), assetId = randomUUID(), sha256 = 'a'.repeat(64);
const scope = (startSample, endSample, regionId = null) => ({ role: 'musical_material', semanticProgression: false,
  sourceIdentity: { assetId, sha256, startSample, endSample, sampleRateHz: 48000, sampleCount: 48000 * 236, regionId } });
const build = scopes => buildSourceUseObligations({ request: { message: 'build around this riff' }, sourceSelection: { sourceSelections: scopes }, audioContext: { songId }, songId });

test('a selected riff region is interpreted as notes, a whole recording keeps the waveform-code route', () => {
  const region = build([scope(48000 * 50, 48000 * 65, randomUUID())]);
  assert.equal(region.sources[0].requiredUse, 'notation_interpretation');
  assert.ok(validateSourceUseObligations(region));
  const whole = build([scope(0, 48000 * 236)]);
  assert.equal(whole.sources[0].requiredUse, 'generator_waveform_codes');
  assert.ok(validateSourceUseObligations(whole));
});

test('a tampered region obligation claiming waveform codes is rejected', () => {
  const region = build([scope(48000 * 50, 48000 * 65, randomUUID())]);
  region.sources[0].requiredUse = 'generator_waveform_codes';
  assert.throws(() => validateSourceUseObligations(region));
});
