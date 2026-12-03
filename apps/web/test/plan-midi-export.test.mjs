import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { canExportCompositionMidi, compositionMidiFilename, verifyCompositionMidiResponse } from '../src/lib/workspace/plan-midi-export.js';

const song = { id: 'song-a' };
const revisionId = '11111111-1111-4111-8111-111111111111';
const plan = {
  currentRevision: {
    id: revisionId,
    revisionNumber: 4,
    schemaVersion: 2,
    document: {
      schemaVersion: 2,
      composition: { schemaVersion: 2, score: { format: 'service-road-event-grid-v2' } }
    }
  }
};

function response(bytes, overrides = {}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return new Response(bytes, {
    status: overrides.status ?? 200,
    headers: {
      'content-type': overrides.contentType ?? 'audio/midi',
      'content-length': String(overrides.contentLength ?? bytes.byteLength),
      'x-plan-revision-id': overrides.revisionId ?? revisionId,
      'x-plan-revision-number': String(overrides.revisionNumber ?? 4),
      'x-content-sha256': overrides.sha256 ?? sha256
    }
  });
}

const validMidi = () => {
  const bytes = new Uint8Array(22);
  bytes.set([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 3, 0xc0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4]);
  return bytes;
};

globalThis.crypto ??= webcrypto;

test('only shows MIDI export for a ready current durable schema-v2 composition', () => {
  const base = { workspaceSource: 'durable', song, plan, planStatus: 'ready', planSaving: false };
  assert.equal(canExportCompositionMidi(base), true);
  assert.equal(canExportCompositionMidi({ ...base, workspaceSource: 'demo' }), false);
  assert.equal(canExportCompositionMidi({ ...base, planStatus: 'loading' }), false);
  assert.equal(canExportCompositionMidi({ ...base, planSaving: true }), false);
  assert.equal(canExportCompositionMidi({ ...base, plan: { currentRevision: { ...plan.currentRevision, schemaVersion: 1 } } }), false);
  assert.equal(canExportCompositionMidi({ ...base, plan: { currentRevision: { ...plan.currentRevision, document: { schemaVersion: 2 } } } }), false);
});

test('uses a safe, revision-specific MIDI filename', () => {
  assert.equal(compositionMidiFilename('Nïght Drive / Draft', 4), 'Night-Drive-Draft-revision-4.mid');
  assert.equal(compositionMidiFilename('***', 0), 'song-revision-current.mid');
});

test('verifies MIDI type, exact Plan revision, byte count, format header, and SHA-256', async () => {
  const bytes = validMidi();
  const result = await verifyCompositionMidiResponse(response(bytes), revisionId, 4);
  assert.equal(result.byteCount, bytes.byteLength);
  assert.equal(result.revisionId, revisionId);
  assert.equal(result.revisionNumber, 4);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
});

test('rejects stale, mis-typed, truncated, malformed, or hash-mismatched exports', async () => {
  const bytes = validMidi();
  await assert.rejects(verifyCompositionMidiResponse(response(bytes, { revisionId: '22222222-2222-4222-8222-222222222222' }), revisionId, 4), /different Song Plan revision/);
  await assert.rejects(verifyCompositionMidiResponse(response(bytes, { contentType: 'application/octet-stream' }), revisionId, 4), /not a MIDI file/);
  await assert.rejects(verifyCompositionMidiResponse(response(bytes, { contentLength: bytes.length + 1 }), revisionId, 4), /byte count/);
  await assert.rejects(verifyCompositionMidiResponse(response(bytes, { sha256: '0'.repeat(64) }), revisionId, 4), /SHA-256/);
  const malformed = validMidi();
  malformed[9] = 2;
  await assert.rejects(verifyCompositionMidiResponse(response(malformed), revisionId, 4), /valid format-1/);
  await assert.rejects(verifyCompositionMidiResponse(new Response(JSON.stringify({ error: { message: 'Plan changed' } }), { status: 409 }), revisionId, 4), /Plan changed/);
});
