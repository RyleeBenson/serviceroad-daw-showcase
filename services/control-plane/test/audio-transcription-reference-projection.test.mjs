import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { AUTHOR_TRANSCRIPTION_MODEL, AUTHOR_TRANSCRIPTION_PROTOCOL, parseAuthorTranscriptionResponse } from '../src/audio-transcription-author-response.mjs';
import { deriveRetainedAuthorReferenceProjection, verifyRetainedAuthorReferenceProjection } from '../src/audio-transcription-reference-projection.mjs';
import { parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
const sha = value => createHash('sha256').update(value).digest('hex');
const artifact = (path, value) => { const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)); return { path, bytes: bytes.length, sha256: sha(bytes), base64: bytes.toString('base64') }; };
const raw = result => { const bytes = Buffer.from(JSON.stringify(result)); return { protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, complete: true, status: 200, bytes: bytes.length, bodySha256: sha(bytes), bodyBase64: bytes.toString('base64') }; };
function fixture() {
  const provider = { protocol: AUTHOR_TRANSCRIPTION_PROTOCOL, kind: 'sheetsage2_original_author', configured: {
    modelRepository: AUTHOR_TRANSCRIPTION_MODEL.repository, modelRevision: AUTHOR_TRANSCRIPTION_MODEL.revision, modelSha256: AUTHOR_TRANSCRIPTION_MODEL.sha256
  } };
  const preparation = { prepared: { sha256: 'a'.repeat(64), bytes: 7200044, sampleCount: '3600000', sampleRateHz: 24000, channels: 1, format: 'wav-pcm-s16le' }, losses: [] };
  const rows = [
    { step: 0, time: 0, notes: [{ pitch: 0, track: 0, duration_steps: 3, end_time: 0.4 }, { pitch: 0, track: 0, duration_steps: 3, end_time: 0.4 }] },
    { step: 3, time: 0.4, notes: [{ pitch: 0, track: 0, duration_steps: 18, end_time: 2.6 }] },
    { step: 468, time: 56.91, notes: [{ pitch: 69, track: 1, duration_steps: 16, end_time: 58.84 }] },
    { step: 482, time: 58.595, notes: [{ pitch: 74, track: 1, duration_steps: 4, end_time: 59.08 }] },
    { step: 490, time: 59.5, notes: [{ pitch: 127, track: 1, duration_steps: 8, end_time: 60.4 }] }
  ];
  const events = rows.map(row => ({ time: row.time, window_index: 0, window_start: 0, source_subbeat: row.step, global_subbeat: row.step, values: { melody: row.notes } }));
  const originalAbc = 'X:1\nM:4/4\nL:1/4\nK:C\nC4|\n';
  const result = { schemaVersion: 1, protocol: AUTHOR_TRANSCRIPTION_PROTOCOL,
    preparedWav: { ...preparation.prepared, durationSeconds: 150, selectionSeconds: [0, 150] },
    model: { ...AUTHOR_TRANSCRIPTION_MODEL, codeRevision: AUTHOR_TRANSCRIPTION_MODEL.revision, dtype: 'fp32' },
    inference: { outcome: 'complete', mode: 'author', inputBinding: 'exact-prepared-wav', tokenSaturated: false },
    notation: { status: 'failed', originalAbc, candidateAbc: null, originalError: null, recoveryError: 'UNSUPPORTED_NOTATION_LOSS' },
    lossReport: { losses: [], failure: { code: 'UNSUPPORTED_NOTATION_LOSS' }, sourceSelectionSeconds: [0, 150], projectionExtentSeconds: null,
      notationLeadingQuarterNotes: '0', perNote: [{ pitch: 99, invented: true }] },
    artifacts: [artifact('native/score.abc', originalAbc), artifact('native/events.json', { events }),
      artifact('native/tokens.json', [{ window_index: 0, start: 0, end: 150, accept_start: 0, accept_end: 150, prefix_tokens: 0, tokens: [1, 2], events: events.length, accepted_events: events.length }]),
      artifact('native/result.json', { duration_seconds: 150, dtype: 'fp32', preset: 'default', window_seconds: 300, events: events.length,
        melody_notes: 6, vocal_notes: 3, instrumental_notes: 3, windows: [{ tokens: 2, events: events.length, accepted_events: events.length }], abc_error: null })],
    qualification: { originalPassed: false, productionQualified: false, ownerAccepted: false }
  };
  return parseAuthorTranscriptionResponse(raw(result), { identity: provider, preparedInput: { receipt: preparation } });
}

test('lossless lane serialization keeps exact overlaps, duplicates, separate model tracks and immutable original failure', () => {
  const original = fixture(), before = JSON.stringify(original);
  const projection = deriveRetainedAuthorReferenceProjection(original);
  assert.equal(JSON.stringify(original), before);
  assert.equal(original.rawAbc, null); assert.equal(original.outcome.notation, 'failed');
  assert.equal(projection.receipt.noteCount, 6); assert.equal(projection.receipt.laneCount, 4);
  const overlap = projection.receipt.perNote.filter(note => [468, 482].includes(note.globalSubbeat));
  assert.deepEqual(overlap.map(note => [note.pitch, note.sourceTrack, note.onsetQuarters, note.durationQuarters]), [[69, 1, '117/1', '4/1'], [74, 1, '241/2', '1/1']]);
  assert.notEqual(overlap[0].notationVoice, overlap[1].notationVoice);
  assert.equal(projection.receipt.perNote.filter(note => note.pitch === 0).length, 3);
  assert.equal(parseMusicReferenceAbc(Buffer.from(projection.rawAbc)).tempo, null);
  assert.ok(!projection.rawAbc.includes('Q:'));
  assert.ok(Object.isFrozen(projection.receipt.perNote[0]));
  assert.throws(() => { projection.receipt.perNote[0].pitch = 70; }, TypeError);
  assert.deepEqual(verifyRetainedAuthorReferenceProjection(projection, original), projection);
  assert.equal(projection.receipt.claims.ownerAccepted, false);
  assert.equal(projection.receipt.claims.sourceAudioTimingReconstructed, false);
  assert.deepEqual(overlap[0].sourceTiming, { retainedOnsetSeconds: 56.91, retainedClippedEndSeconds: 58.84, windowStartSeconds: 0 });
});

test('tampered saved ABC, lane mapping and receipt hashes cannot pass independent saved-projection validation', () => {
  const original = fixture(), projection = deriveRetainedAuthorReferenceProjection(original);
  for (const change of [p => { p.rawAbc += '%changed\n'; }, p => { p.receipt.perNote[0].sourceTrack = 1; }, p => { p.receipt.receiptSha256 = 'b'.repeat(64); }]) {
    const changed = structuredClone(projection); change(changed);
    assert.throws(() => verifyRetainedAuthorReferenceProjection(changed, original), /Saved reference projection differs/);
  }
});

test('retained raw bytes, artifact hashes, preparation and original summaries are revalidated rather than trusting loss reports', () => {
  for (const change of [
    result => { result.evidence.rawResponse.bodySha256 = 'b'.repeat(64); },
    result => { result.evidence.preparation.prepared.sha256 = 'b'.repeat(64); },
    result => { result.evidence.response.model.dtype = 'bf16'; },
    result => { result.outcome.usable = true; },
    result => { const body = result.evidence.response; body.artifacts[1].sha256 = 'b'.repeat(64); result.evidence.rawResponse = raw(body); },
    result => { const body = result.evidence.response; body.inference.outcome = 'failed'; result.evidence.rawResponse = raw(body); }
  ]) { const result = fixture(); change(result); assert.throws(() => deriveRetainedAuthorReferenceProjection(result)); }
});
