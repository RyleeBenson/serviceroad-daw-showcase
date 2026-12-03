import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { syntheticSourceBytes, originalSha256, reference, decision, initialPlan, producedPlan } from './browser/producer-evidence-fixture/data.mjs';

test('producer UI fixture original bytes match source identity, exact window and uncertainty labels', () => {
  const bytes = Buffer.from(syntheticSourceBytes()); assert.equal(createHash('sha256').update(bytes).digest('hex'), originalSha256);
  assert.equal(bytes.length, reference.byteCount); assert.equal(bytes.readUInt32LE(24), reference.sampleRateHz);
  assert.equal((bytes.length - 44) / 2, 16000); assert.deepEqual(reference.audioObservationSet.source.selectedSamples, {startSample:'1600',endSample:'14400'});
  assert.equal(reference.audioObservationSet.source.originalSha256, originalSha256); assert.equal(reference.audioObservationSet.qualification, 'offline_mocked_unqualified');
  assert.equal(reference.audioObservationSet.components[0].pitchStatus, 'unknown'); assert.equal(reference.audioObservationSet.components[0].possibleRoles[0], 'unknown');
  assert.equal(initialPlan.currentRevision.document.production, undefined); assert.equal(producedPlan.currentRevision.document.production, decision);
  assert.match(decision.openIssues[0].message, /unavailable.*blocked/);
});
test('fixture mounts actual components and labels every mocked boundary', async () => {
  const fixture = await readFile(new URL('./browser/producer-evidence-fixture/Fixture.svelte', import.meta.url), 'utf8');
  assert.match(fixture, /src\/lib\/workspace\/ProductionChoices.svelte/); assert.match(fixture, /src\/lib\/workspace\/ReferenceFindings.svelte/);
  assert.match(fixture, /deterministic silence/); assert.match(fixture, /observations are mocked/); assert.match(fixture, /No live provider or musical qualification/);
});
