import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createMusicReferenceSnapshot } from '../src/music-reference.mjs';
import { prepareAudioTranscriptionInput } from '../src/audio-transcription-input.mjs';
import { createAudioTranscriptionProvider, AUDIO_TRANSCRIPTION_PROTOCOL } from '../src/audio-transcription-provider.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const bytes = Buffer.alloc(44 + 48000 * 4); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22); bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(192000, 28); bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < 48000; i++) { bytes.writeInt16LE(Math.round(10000 * Math.sin(i * Math.PI / 50)), 44 + i * 4); bytes.writeInt16LE(0, 46 + i * 4); }
  const source = { songId: '11111111-1111-4111-8111-111111111111', assetId: '22222222-2222-4222-8222-222222222222', sha256: sha(bytes), contentType: 'audio/wav' };
  return { originalBytes: bytes, decodedSource: { sampleRateHz: 48000, sampleCount: '48000', channels: 2 }, snapshot: createMusicReferenceSnapshot({ kind: 'audio', source, originalBytes: bytes, selection: { startSample: '12000', endSample: '36000', sampleRateHz: 48000 } }) };
}
const config = { enabled: true, protocol: AUDIO_TRANSCRIPTION_PROTOCOL, endpointBaseUrl: 'http://127.0.0.1:1', modelId: 'test-model', runtimeCommit: 'a'.repeat(40), deploymentDigest: `sha256:${'b'.repeat(64)}`, modelRepository: 'audio-cpp/SheetSage2-GGUF', modelRevision: 'c'.repeat(40), modelSha256: 'd'.repeat(64), inlineWavQualified: true, licenseStatus: 'cleared-for-intended-use' };
const abc = 'X:1\nM:4/4\nL:1/4\nK:C\nC D E F|';
const artifact = (id, value, format, mime, extension) => ({ id, kind: 'custom', payload: Buffer.from(value).toString('base64'), meta: { format, mime, extension } });
function result(text = abc, events = [{ time: 0, notes: [{ pitch: 60, duration_steps: 4 }] }]) { return { text, language: 'abc', artifacts: [artifact('score', text, 'abc', 'text/vnd.abc', 'abc'), artifact('events', JSON.stringify({ events }), 'sheetsage2-events-json', 'application/json', 'json')], timing: { total_ms: 50 }, usage: { example: 1 } }; }
let prepared;
test('real FFmpeg verifies original, exact decoded crop, equal-weight stereo and resampling', async () => {
  const input = fixture(); const before = sha(input.originalBytes); prepared = await prepareAudioTranscriptionInput(input);
  assert.equal(sha(input.originalBytes), before); assert.equal(prepared.receipt.selection.startSample, '12000'); assert.equal(prepared.receipt.sourceCrop.sampleCount, '24000'); assert.equal(prepared.receipt.prepared.sampleCount, '12000'); assert.equal(prepared.wavBytes.length, 24044);
  assert.deepEqual(prepared.receipt.transformations[1].coefficients, [0.5, 0.5]); assert.equal(prepared.receipt.prepared.sha256, sha(prepared.wavBytes));
  // First source crop sample agrees with original decoded amplitude exactly, prior to mix/resample.
  assert.equal(prepared.cropWavBytes.readFloatLE(44), input.originalBytes.readInt16LE(44 + 12000 * 4) / 32768);
  await assert.rejects(prepareAudioTranscriptionInput({ ...input, originalBytes: Buffer.from('wrong') }), /match/);
  await assert.rejects(prepareAudioTranscriptionInput({ ...input, decodedSource: { ...input.decodedSource, sampleCount: '48001' } }), /sample count/);
  await assert.rejects(prepareAudioTranscriptionInput({ ...input, decodedSource: { ...input.decodedSource, channels: 1 } }), /metadata/);
  await assert.rejects(prepareAudioTranscriptionInput({ ...input, limits: { maxDecodedBytes: 100 } }), /byte limit/);
});
test('loopback native request retains raw before parsing and claims only configured identity', async () => {
  prepared ||= await prepareAudioTranscriptionInput(fixture()); let request; let retained;
  const server = createServer(async (req, res) => { const chunks = []; for await (const bytes of req) chunks.push(bytes); request = { path: req.url, body: JSON.parse(Buffer.concat(chunks)) }; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(result())); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const provider = createAudioTranscriptionProvider({ ...config, endpointBaseUrl: `http://127.0.0.1:${server.address().port}` });
    const output = await provider.transcribe({ preparedInput: prepared, onRawResponse: async raw => { retained = raw; } });
    assert.equal(request.path, '/v1/tasks/run'); assert.deepEqual(Object.keys(request.body.request).sort(), ['audio_base64', 'max_tokens']); assert.equal(request.body.request.audio_base64, prepared.wavBytes.toString('base64'));
    assert.equal(output.rawAbc, abc); assert.equal(output.evidence.rawResponse, retained); assert.equal(output.provider.claims.modelIdentityIndependentlyVerified, false); assert.equal(output.uncertainty.confidence, null);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('disabled config never contacts provider; explicit pins and qualification required', async () => {
  await assert.rejects(createAudioTranscriptionProvider().transcribe(), /disabled/);
  for (const patch of [{ inlineWavQualified: false }, { licenseStatus: 'unverified' }, { deploymentDigest: 'latest' }, { endpointBaseUrl: 'https://user:pass@example.com' }]) assert.throws(() => createAudioTranscriptionProvider({ ...config, ...patch }));
});
test('malformed, contradictory, duplicate, UTF8 and artifact declarations fail with raw retained', async () => {
  prepared ||= await prepareAudioTranscriptionInput(fixture());
  const cases = [value => { value.text += ' altered'; }, value => { value.artifacts[0].payload = '%%%'; }, value => { value.artifacts[0].payload = '/w=='; }, value => { value.artifacts[0].meta.mime = 'audio/midi'; }, value => { value.artifacts.push(value.artifacts[0]); }, value => { value.artifacts[1].payload = Buffer.from('{"events":[{"time":1e999,"notes":[]}]}').toString('base64'); }];
  for (const change of cases) { const value = result(); change(value); let retained;
    const provider = createAudioTranscriptionProvider(config, { fetchImpl: async () => new Response(JSON.stringify(value)) });
    await assert.rejects(provider.transcribe({ preparedInput: prepared, onRawResponse: async raw => { retained = raw; } })); assert.equal(retained.complete, true);
  }
});
test('empty/all-rest and token exhaustion remain explicit review warnings', async () => {
  const value = result('X:1\nK:C\nz4|', []); value.artifacts[0].meta.tokens = '5120';
  const provider = createAudioTranscriptionProvider(config, { fetchImpl: async () => new Response(JSON.stringify(value)) });
  const output = await provider.transcribe({ preparedInput: prepared });
  for (const warning of ['empty_timed_evidence', 'all_rest_or_uninformative_abc', 'possible_token_truncation']) assert.ok(output.uncertainty.warnings.includes(warning));
});
test('stream bound, HTTP error and timeout do not retry; redirects disabled', async () => {
  let calls = 0; let retained;
  const provider = createAudioTranscriptionProvider({ ...config, limits: { maxResponseBytes: 100 } }, { fetchImpl: async (_url, options) => { calls++; assert.equal(options.redirect, 'error'); return new Response('x'.repeat(101)); } });
  await assert.rejects(provider.transcribe({ preparedInput: prepared, onRawResponse: async raw => { retained = raw; } }), /byte bound/); assert.equal(calls, 1); assert.equal(retained.bytes, 100); assert.equal(retained.complete, false);
  const error = createAudioTranscriptionProvider(config, { fetchImpl: async () => new Response('failure', { status: 503 }) });
  await assert.rejects(error.transcribe({ preparedInput: prepared, onRawResponse: async raw => { retained = raw; } }), /503/); assert.equal(retained.status, 503);
  const slow = createAudioTranscriptionProvider({ ...config, limits: { timeoutMs: 10 } }, { fetchImpl: () => new Promise(() => {}) });
  await assert.rejects(slow.transcribe({ preparedInput: prepared }), /timeout/);
});
