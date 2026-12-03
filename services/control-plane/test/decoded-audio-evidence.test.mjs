import test from 'node:test';
import assert from 'node:assert/strict';
import { exactDecodedAudioSampleCount } from '../src/repository.mjs';

const valid = {
  role: 'generated_audio',
  decodedSampleCount: 240000,
  decodeEvidence: { decoder: 'ffmpeg', version: '7.1.1', sampleRateHz: 48000, channels: 2 }
};

test('saved Take sample count is exposed only with persisted exact decoder evidence', () => {
  assert.equal(exactDecodedAudioSampleCount(JSON.stringify(valid), 48000), 240000);
  assert.equal(exactDecodedAudioSampleCount(valid, 48000), 240000);
  assert.equal(exactDecodedAudioSampleCount({ ...valid, role: 'audio_source' }, 48000), null);
  assert.equal(exactDecodedAudioSampleCount({ ...valid, decodedSampleCount: undefined }, 48000), null);
  assert.equal(exactDecodedAudioSampleCount({ ...valid, decodeEvidence: { ...valid.decodeEvidence, sampleRateHz: 44100 } }, 48000), null);
  assert.equal(exactDecodedAudioSampleCount({ ...valid, decodeEvidence: { sampleRateHz: 48000 } }, 48000), null);
  assert.equal(exactDecodedAudioSampleCount('{malformed', 48000), null);
});

test('a locally rendered arrangement WAV can become an exact decoded arrangement source', () => {
  assert.equal(exactDecodedAudioSampleCount({ ...valid, role: 'arrangement_render' }, 48000), 240000);
});
