import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../src/domain.mjs';
import { transcriptionRenderRequest, renderTranscription } from '../src/transcription-render.mjs';
import { dispatchAudioTranscriptionRoute } from '../src/audio-transcription-api.mjs';

// Real SheetSage2 output for Pantera 00:50–01:05 (retained in the song-map test).
const pantera = readFileSync(new URL('./song-map.test.mjs', import.meta.url), 'utf8').match(/const pantera = `([\s\S]*?)`;/)[1];
const song = { id: '8E6A48ED-C04A-4882-91EE-126B2CB5398E', projectId: '11111111-1111-4111-8111-111111111111' };
const requestId = '22222222-2222-4222-8222-222222222222';
const attempt = { status: 'completed', result: { rawAbc: pantera }, identity: { selection: { startSample: 2205000, endSample: 2866500, sampleRateHz: 44100 }, sourceSha256: 'b'.repeat(64) } };
const style = 'Heavy distorted electric guitar, drop-tuned groove metal riff';

test('the transcribed notes reach YuE2 byte for byte, with full chain-of-thought on the supplied ABC', () => {
  const built = transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style });
  const options = built.input.request.options;
  assert.equal(options.abc, pantera, 'SheetSage2 already put the riff in the Ins lane, so nothing is remapped');
  assert.equal(built.mapping, 'unchanged');
  assert.equal(sha256Hex(options.abc), sha256Hex(pantera));
  assert.equal(options.cot, 'full');
  assert.equal(built.tempoBpm, 151); assert.equal(built.soundingNotes, 44);
  assert.match(options.style, /^Heavy distorted electric guitar, drop-tuned groove metal riff\nPerform the supplied instrumental melody as distorted electric guitar\. Play every written note and rhythm exactly\. Instrumental, no vocals\. Target tempo 151 BPM\.$/);
  assert.equal(built.input.request.lyrics, '[Instrumental]');
  assert.equal(options.semantic_max_tokens, Math.ceil(built.durationSeconds * 25));
  assert.equal(built.admission.conservativeContextExceeds, false);
});

test('same notes + choices = same generation; a different sound description is a new one', () => {
  const a = transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style });
  const b = transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style: ` ${style} ` });
  const c = transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style: 'Clean jazz guitar' });
  assert.equal(a.generationId, b.generationId);
  assert.notEqual(a.generationId, c.generationId);
});

test('a lead lane named Vocal is moved to Ins with every pitch and duration kept', () => {
  const vocalLead = pantera.replace(/V: Vocal\n([^\n]*)\nV: Ins\n([^\n]*)/g, (all, vocal, ins) => `V: Vocal\n${ins}\nV: Ins\n${vocal.replace(/"[^"]*"/g, '')}`);
  const built = transcriptionRenderRequest({ song, requestId, rawAbc: vocalLead, instrument: 'bass', style: 'Electric bass' });
  assert.equal(built.mapping, 'sole_source_Vocal_melody_moved_to_Ins_all_pitches_and_durations_retained');
  assert.equal(built.soundingNotes, 44);
});

test('bad input is refused before anything is sent', () => {
  assert.throws(() => transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'vocals', style }), error => error.code === 'invalid_render_instrument');
  assert.throws(() => transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style: '  ' }), error => error.code === 'invalid_render_style');
  assert.throws(() => transcriptionRenderRequest({ song, requestId, rawAbc: 'X:1\nK:C\nabc', instrument: 'guitar', style }), error => error.code === 'render_notation_unsupported');
});

function fakes() {
  const created = [], wakes = [], lineage = new Map();
  const lineageStore = { readVersioned: async (song, id) => lineage.has(`${song}/${id}`) ? { etag: '1', value: structuredClone(lineage.get(`${song}/${id}`)) } : null,
    compareAndSwap: async (song, id, etag, value) => { if (etag === null && lineage.has(`${song}/${id}`)) return false; lineage.set(`${song}/${id}`, structuredClone(value)); return true; } };
  const deps = { config: { providerDispatchEnabled: true, rendererUrl: 'http://renderer', rendererRevision: 'r1', rendererImageDigest: `sha256:${'c'.repeat(64)}`, rendererModelId: 'yue2' },
    getGenerationResult: async id => created.find(item => item.generationId === id) ? { generation: { status: 'queued', requestHash: created.find(item => item.generationId === id).input.requestHash } } : null,
    createGeneration: async args => { created.push(args); return { generation: { id: args.generationId, status: 'queued' }, reused: false }; },
    persist: async (persist, notify) => { const result = await persist(); wakes.push(await notify()); return { result, workerWake: 'woken' }; }, lineageStore };
  return { deps, created, wakes, lineage };
}

test('one submission per recreation; the saved generation keeps the transcription lineage', async () => {
  const f = fakes();
  const first = await renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, notifyWorker: async () => 'kick' }, f.deps);
  assert.equal(first.status, 202); assert.equal(f.created.length, 1); assert.deepEqual(f.wakes, ['kick']);
  const saved = f.created[0];
  assert.equal(saved.input.request.options.abc, pantera);
  assert.equal(saved.submittedAbcSha256, sha256Hex(pantera));
  // Lineage is its own per-generation record, not the shared renderer configuration.
  assert.deepEqual(Object.keys(saved.renderer.configuration), ['adapter', 'scaleToZero']);
  const record = f.lineage.get(`${song.id}/${saved.generationId}`);
  assert.equal(record.transcriptionRequestId, requestId);
  assert.deepEqual(record.source, attempt.identity.selection);
  assert.equal(record.rawAbcSha256, sha256Hex(pantera));
  assert.equal(record.generationId, saved.generationId);
  const again = await renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, notifyWorker: async () => 'kick' }, f.deps);
  assert.equal(again.status, 200); assert.equal(again.body.render.reused, true); assert.equal(f.created.length, 1, 'a repeat never starts a second GPU run');
});

test('no recreation from an unfinished transcription, and none while GPU dispatch is off', async () => {
  const f = fakes();
  await assert.rejects(renderTranscription({ song, attempt: { status: 'running' }, requestId, instrument: 'guitar', style, notifyWorker: async () => {} }, f.deps), error => error.code === 'transcription_not_completed');
  await assert.rejects(renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, notifyWorker: async () => {} }, { ...f.deps, config: { ...f.deps.config, providerDispatchEnabled: false } }));
  assert.equal(f.created.length, 0);
});

test('POST /v1/songs/:id/audio-transcriptions/:request/render goes through the real route', async () => {
  const f = fakes();
  const result = await dispatchAudioTranscriptionRoute({ method: 'POST', pathname: `/v1/songs/${song.id}/audio-transcriptions/${requestId}/render`, body: { instrument: 'guitar', style } },
    { song: async () => song, provider: { configured: true, identity: {} }, attempts: { read: async ({ songId, requestId: id }) => { assert.equal(songId, song.id.toLowerCase()); assert.equal(id, requestId); return attempt; } },
      notifyWorker: async () => 'kick', render: f.deps });
  assert.equal(result.status, 202);
  assert.equal(result.body.render.tempoBpm, 151);
  assert.equal(f.created[0].input.request.options.abc, pantera);
});

test('lineage is written before submission, and different lineage for the same generation is refused', async () => {
  const f = fakes();
  const built = transcriptionRenderRequest({ song, requestId, rawAbc: pantera, instrument: 'guitar', style });
  f.lineage.set(`${song.id}/${built.generationId}`, { version: 'other' });
  await assert.rejects(renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, notifyWorker: async () => {} }, f.deps), error => error.code === 'transcription_render_lineage_conflict');
  assert.equal(f.created.length, 0);
});

test('a failed recreation can be retried as a new linked generation; a running or unknown one cannot', async () => {
  const f = fakes();
  const first = (await renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, notifyWorker: async () => {} }, f.deps)).body.render;
  // Still queued: no retry.
  await assert.rejects(renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, retryOf: first.generationId, notifyWorker: async () => {} }, f.deps), error => error.code === 'render_retry_not_allowed');
  const unknown = { ...f.deps, getGenerationResult: async id => id === first.generationId ? { generation: { status: 'failed', failureCode: 'outcome_unknown' } } : f.deps.getGenerationResult(id) };
  await assert.rejects(renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, retryOf: first.generationId, notifyWorker: async () => {} }, unknown), error => error.code === 'render_retry_not_allowed', 'an uncertain run is never retried');
  const failed = { ...f.deps, getGenerationResult: async id => id === first.generationId ? { generation: { status: 'failed', failureCode: 'worker_error' } } : f.deps.getGenerationResult(id) };
  const retry = (await renderTranscription({ song, attempt, requestId, instrument: 'guitar', style, retryOf: first.generationId, notifyWorker: async () => {} }, failed)).body.render;
  assert.notEqual(retry.generationId, first.generationId);
  assert.equal(f.created.length, 2);
  assert.equal(f.lineage.get(`${song.id}/${retry.generationId}`).retryOf, first.generationId);
  assert.equal(f.created[1].input.request.options.abc, pantera);
  // A different description is not a retry of that failure.
  await assert.rejects(renderTranscription({ song, attempt, requestId, instrument: 'guitar', style: 'Other sound', retryOf: first.generationId, notifyWorker: async () => {} }, failed), error => error.code === 'render_retry_not_allowed');
});
