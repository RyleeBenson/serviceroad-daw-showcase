import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { stableUuid } from '../src/domain.mjs';
import { createArrangementApi } from '../src/arrangement-api.mjs';
import { renderArrangementToFile } from '../src/arrangement-renderer.mjs';
import { applyArrangementOperations, assertArrangementRevisionLocks, validateArrangementDocument } from '../src/arrangement.mjs';

const id = name => stableUuid(`exact-arrangement:${name}`);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function wav({ frames = 1600, bits = 16, channels = 2, offset = 0, float = false } = {}) {
  const width = bits / 8, dataBytes = frames * channels * width, bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + dataBytes, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(float ? 3 : 1, 20); bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(48000 * channels * width, 28);
  bytes.writeUInt16LE(channels * width, 32); bytes.writeUInt16LE(bits, 34); bytes.write('data', 36); bytes.writeUInt32LE(dataBytes, 40);
  for (let n = 0; n < frames * channels; n++) {
    const value = ((n * 311 + offset) % 65536) - 32768;
    if (float) bytes.writeFloatLE(value / 32768 + 0.000001, 44 + n * width);
    else bytes.writeIntLE(bits === 24 ? value * 256 + 1 : value, 44 + n * width, width);
  }
  return bytes;
}
function fixture(sourceBytes = wav()) {
  const generated = wav({ offset: 7000 });
  const track = (name, kind) => ({ id: id(name), name, kind, role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] });
  const clip = (name, source, trackId, start, end, placement) => ({ id: id(name), trackId, source: { assetId: id(source), sha256: sha(source === 'kept' ? sourceBytes : generated), sampleRateHz: 48000, startSample: start, endSample: end }, timelineStartFrame: placement, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] });
  const arrangement = { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000, grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [], meterMap: [], alignmentState: 'planned' }, tracks: [track('kept-track', 'sample'), track('generated-track', 'mix')], clips: [clip('kept-clip', 'kept', id('kept-track'), 173, 1301, 211), clip('generated-clip', 'generated', id('generated-track'), 311, 1200, 1339)] };
  arrangement.clips[0].recordingProtection = 'exact_master_pcm';
  arrangement.clips[1].source.takeId = id('simulated-take');
  const assets = [{ id: id('kept'), blobName: 'kept', sha256: sha(sourceBytes), byteCount: sourceBytes.length }, { id: id('generated'), blobName: 'generated', sha256: sha(generated), byteCount: generated.length }];
  return { arrangement, assets, bytes: { kept: sourceBytes, generated }, planRevisionId: id('revision') };
}
function response() { return { writeHead(status) { this.status = status; }, end(bytes) { this.body = JSON.parse(String(bytes)); } }; }
async function render(dispatch, revision = id('revision')) {
  const request = Readable.from([Buffer.from(JSON.stringify({ planRevisionId: revision }))]); request.method = 'POST';
  const result = response();
  await dispatch({ request, response: result, url: new URL(`http://localhost/v1/songs/${id('song')}/arrangement/render`) });
  return result;
}
async function harness(t, saved = fixture(), overrides = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'retained-arrangement-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = { downloads: 0, renders: 0, stored: 0, receipt: null, registrations: 0, assets: new Map() };
  const dispatch = createArrangementApi({
    tempRoot: path.join(dir, 'renders'),
    async getValidatedArrangementSource() { return structuredClone(saved); },
    async findArrangementRender() { return state.receipt; },
    async downloadBlob(name) { state.downloads++; return { readableStreamBody: Readable.from([saved.bytes[name]]) }; },
    async renderArrangementToFile(input) { state.renders++; return renderArrangementToFile(input); },
    async persistFileAsset(input) {
      state.stored++; state.lastStored = input; const bytes = await readFile(input.path);
      const asset = { id: id('output'), sha256: sha(bytes), byteCount: bytes.length, contentType: input.contentType, sampleRateHz: input.sampleRateHz, durationMs: input.durationMs, channels: input.channels };
      assert.equal(asset.sha256, input.sha256); state.assets.set(asset.id, bytes); state.asset = asset;
      return { asset };
    },
    async registerArrangementRender(input) {
      state.registrations++; state.registered = input;
      state.receipt = { id: id('receipt'), planRevisionId: input.planRevisionId, arrangementId: input.arrangementId, recordingProtection: input.recordingProtection, headroom: input.headroom, asset: state.asset };
      return { registered: true, arrangementRenderId: id('receipt') };
    },
    ...Object.fromEntries(Object.entries(overrides).map(([name, value]) => [name, (...args) => value(state, ...args)]))
  });
  return { saved, state, dispatch, dir };
}
const decode = pathname => execFileSync(process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', '-i', pathname, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1']);

test('actual export combines a simulated generated Take with exact protected source frames and preserves every original byte', async t => {
  const h = await harness(t), before = sha(h.saved.bytes.kept);
  const result = await render(h.dispatch), proof = result.body.render.recordingProtection;
  assert.equal(result.status, 201); assert.equal(proof.status, 'verified'); assert.equal(proof.regions.length, 1);
  assert.equal(proof.regions[0].sourceSha256, before);
  assert.equal(proof.regions[0].sourcePcmSha256, proof.regions[0].renderedPcmSha256);
  assert.deepEqual(h.state.registered.recordingProtection, proof);
  assert.deepEqual(h.state.receipt.headroom, h.state.registered.headroom);
  assert.equal(h.state.receipt.headroom.preserveExactPcm, true);
  assert.deepEqual(h.state.registered.sourceAssetIds, [id('kept'), id('generated')]);
  assert.equal(result.body.render.timelineFrames, 2228);
  const output = path.join(h.dir, 'downloaded-export.wav'), original = path.join(h.dir, 'original.wav'), generated = path.join(h.dir, 'generated.wav');
  await writeFile(output, h.state.assets.get(id('output'))); await writeFile(original, h.saved.bytes.kept); await writeFile(generated, h.saved.bytes.generated);
  const pcm = decode(output), source = decode(original), newTake = decode(generated);
  assert.deepEqual(pcm.subarray(211 * 4, 1339 * 4), source.subarray(173 * 4, 1301 * 4));
  assert.deepEqual(pcm.subarray(1339 * 4), newTake.subarray(311 * 4, 1200 * 4));
  assert.deepEqual(pcm.subarray(0, 211 * 4), Buffer.alloc(211 * 4));
  assert.equal(sha(h.saved.bytes.kept), before);
  assert.equal(sha(await readFile(output)), result.body.render.asset.sha256);
  assert.deepEqual(await readdir(path.join(h.dir, 'renders')), []);
  const reopened = await render(h.dispatch);
  assert.equal(reopened.status, 200); assert.deepEqual(reopened.body.render.recordingProtection, proof);
  assert.equal(h.state.renders, 1); assert.equal(h.state.downloads, 2);
});

for (const [label, options] of [['24-bit PCM', { bits: 24 }], ['32-bit float', { bits: 32, float: true }], ['mono PCM16', { channels: 1 }]]) {
  test(`${label} protection rejects before assembly instead of silently quantizing or changing channels`, async t => {
    const h = await harness(t, fixture(wav(options)));
    await assert.rejects(render(h.dispatch), error => error.code === 'arrangement_recording_format_unsupported');
    assert.equal(h.state.renders, 0); assert.equal(h.state.stored, 0); assert.equal(h.state.registrations, 0);
    assert.deepEqual(await readdir(path.join(h.dir, 'renders')), []);
  });
}

for (const [label, mutate] of [
  ['resampling', a => { a.renderSampleRateHz = 44100; }],
  ['track gain', a => { a.tracks[0].gainDb = -3; }],
  ['clip fade', a => { a.clips[0].fadeInFrames = 2; }],
  ['pan', a => { a.clips[0].pan = 0.2; }],
  ['mute', a => { a.clips[0].muted = true; }],
  ['solo exclusion', a => { a.tracks[1].solo = true; }],
  ['audible overlap', a => { a.clips[1].timelineStartFrame = 1338; }]
]) test(`explicit protection rejects ${label} while ordinary arrangements retain their prior meaning`, () => {
  const a = fixture().arrangement; mutate(a);
  assert.throws(() => validateArrangementDocument(a), error => error.code === 'arrangement_recording_protection_conflict');
  delete a.clips[0].recordingProtection; assert.doesNotThrow(() => validateArrangementDocument(a));
});

test('saved protection rejects source/timeline mutation and combined unlock edit; a separate unchanged unlock remains possible', () => {
  const before = { arrangement: fixture().arrangement };
  for (const mutate of [a => { a.clips[0].source.startSample++; }, a => { a.clips[0].source.sha256 = 'f'.repeat(64); }, a => { a.clips[0].timelineStartFrame++; }, a => { a.clips.shift(); }, a => { a.clips[0].gainDb = -2; }]) {
    const after = structuredClone(before); delete after.arrangement.clips[0].recordingProtection; mutate(after.arrangement);
    assert.throws(() => assertArrangementRevisionLocks(before, after), error => error.code === 'arrangement_recording_protection_violation');
  }
  const unlocked = structuredClone(before); delete unlocked.arrangement.clips[0].recordingProtection;
  assert.doesNotThrow(() => assertArrangementRevisionLocks(before, unlocked));
  const edited = structuredClone(unlocked); edited.arrangement.clips[0].source.startSample++;
  assert.doesNotThrow(() => assertArrangementRevisionLocks(unlocked, edited));
  assert.throws(() => applyArrangementOperations(before.arrangement, [{ id: id('move'), type: 'move_clip', clipId: id('kept-clip'), timelineStartFrame: 212 }]), error => error.code === 'arrangement_recording_protection_violation');
});

test('decoded PCM tampering is rejected before any Asset or successful render receipt is persisted', async t => {
  const h = await harness(t, fixture(), { async renderArrangementToFile(state, input) {
    state.renders++; const result = await renderArrangementToFile(input);
    const bytes = await readFile(input.outputPath); let offset = 12;
    while (bytes.toString('ascii', offset, offset + 4) !== 'data') offset += 8 + bytes.readUInt32LE(offset + 4) + (bytes.readUInt32LE(offset + 4) % 2);
    bytes[offset + 8 + 211 * 4] ^= 1; await writeFile(input.outputPath, bytes); return result;
  } });
  await assert.rejects(render(h.dispatch), error => error.code === 'arrangement_recording_pcm_mismatch');
  assert.equal(h.state.stored, 0); assert.equal(h.state.registrations, 0);
  assert.deepEqual(await readdir(path.join(h.dir, 'renders')), []);
});

test('a lost registration acknowledgement recovers the committed exact proof without another render', async t => {
  const h = await harness(t, fixture(), { async registerArrangementRender(state, input) {
    state.registrations++; state.receipt = { id: id('receipt'), planRevisionId: input.planRevisionId, arrangementId: input.arrangementId, recordingProtection: input.recordingProtection, headroom: input.headroom, asset: state.asset };
    throw new Error('Synthetic connection lost after commit');
  } });
  await assert.rejects(render(h.dispatch), /Synthetic connection lost/);
  const recovery = await render(h.dispatch);
  assert.equal(recovery.status, 200); assert.equal(recovery.body.render.recordingProtection.status, 'verified');
  assert.equal(h.state.renders, 1); assert.equal(h.state.stored, 1); assert.equal(h.state.registrations, 1);
});

test('storage failure releases local operation state and explicit retry succeeds with original inputs', async t => {
  const h = await harness(t, fixture(), { async persistFileAsset(state, input) {
    if (!state.storageFailed) { state.storageFailed = true; throw new Error('Synthetic Blob failure'); }
    state.stored++; const bytes = await readFile(input.path);
    state.asset = { id: id('output'), sha256: sha(bytes), byteCount: bytes.length }; return { asset: state.asset };
  } });
  await assert.rejects(render(h.dispatch), /Synthetic Blob failure/); assert.equal(h.state.registrations, 0);
  assert.equal((await render(h.dispatch)).status, 201); assert.equal(h.state.renders, 2);
});

test('changed original bytes and missing historic proof never acquire an exact-export claim', async t => {
  const h = await harness(t); h.saved.bytes.kept[60] ^= 1;
  await assert.rejects(render(h.dispatch), error => error.code === 'arrangement_source_hash_mismatch');
  assert.equal(h.state.renders, 0); assert.equal(h.state.stored, 0);
  h.state.receipt = { id: id('old'), asset: { sha256: 'a'.repeat(64) } };
  // An unmeasured pre-policy receipt cannot satisfy a new headroom request.
  await assert.rejects(render(h.dispatch), error => error.code === 'arrangement_source_hash_mismatch');
  // A policy-matching receipt still cannot borrow a missing exact-recording proof.
  h.state.receipt.headroom = { version: 'attenuate_only_peak_headroom_v1' };
  const downloads = h.state.downloads;
  await assert.rejects(render(h.dispatch), error => error.code === 'arrangement_recording_proof_unavailable');
  assert.equal(h.state.downloads, downloads);
  assert.equal(h.state.stored, 0); assert.equal(h.state.registrations, 0);
  assert.equal(h.state.renders, 0);
});

test('capabilities disclose the actual exactness domain without touching storage or rendering', async () => {
  const dispatch = createArrangementApi({ getValidatedArrangementSource() { throw new Error('No reads expected'); } }), result = response();
  await dispatch({ request: { method: 'GET' }, response: result, url: new URL(`http://localhost/v1/songs/${id('song')}/arrangement/capabilities`) });
  assert.equal(result.body.recordingProtection.mode, 'exact_master_pcm');
  assert.deepEqual(result.body.recordingProtection.sourceCodecs, ['pcm_s16le', 'pcm_s16be']);
  assert.equal(result.body.recordingProtection.permitsAudibleOverlap, false);
});
