import test from 'node:test';
import assert from 'node:assert/strict';
import { partListFromRequest } from '../src/part-list.mjs';

const region = 'b2d8a5a4-0000-4000-8000-000000000001';

test('Pantera riff request: riff guides the guitar, drums and bass are generated', () => {
  const list = partListFromRequest({ request: 'Build a full-band groove metal track around this riff: keep the riff, add tight heavy drums and a locked-in distorted bass, about 30 seconds.',
    sources: [{ regionId: region, use: 'riff' }], instrumental: true });
  assert.deepEqual(list, { version: 1, instrumental: true, parts: [
    { role: 'drums', name: 'Drums', origin: 'generate', sources: [] },
    { role: 'bass', name: 'Bass', origin: 'generate', sources: [] },
    { role: 'guitar', name: 'Guitar', origin: 'generate', sources: [{ regionId: region, use: 'notes' }] }
  ] });
});

test('an exact sample assigned to the drums is played as the drum part', () => {
  const list = partListFromRequest({ request: 'hip hop beat', sources: [{ regionId: region, use: 'sample', part: 'drums' }] });
  assert.deepEqual(list.parts.map(part => [part.role, part.origin]), [['drums', 'source']]);
  assert.deepEqual(list.parts[0].sources, [{ regionId: region, use: 'exact_sample' }]);
});

test('genre fills the band when the request names no instruments', () => {
  assert.deepEqual(partListFromRequest({ request: 'a thrash metal song' }).parts.map(part => part.role), ['drums', 'bass', 'guitar']);
  assert.deepEqual(partListFromRequest({ request: 'something chill' }).parts.map(part => part.role), ['drums', 'bass', 'keys']);
});

test('vocals are added when asked for and dropped for instrumentals', () => {
  assert.ok(partListFromRequest({ request: 'rock song with female vocals' }).parts.some(part => part.role === 'vocals'));
  assert.ok(!partListFromRequest({ request: 'rock song, no vocals, vocals off' }).parts.some(part => part.role === 'vocals'));
});

test('rejects unknown uses and parts', () => {
  assert.throws(() => partListFromRequest({ sources: [{ regionId: region, use: 'magic' }] }), TypeError);
  assert.throws(() => partListFromRequest({ sources: [{ regionId: region, use: 'sample', part: 'kazoo' }] }), TypeError);
});
