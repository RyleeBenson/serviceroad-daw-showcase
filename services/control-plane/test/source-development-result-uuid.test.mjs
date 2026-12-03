// Synthetic result-retention boundary; optional real SDK with offline HTTP only.
// No provider, process, service worker or real cloud is called. Not music proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {sdkBlobFixture} from './source-development-sdk-fixture.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { sdSameUuid } from '../src/source-development-runtime.mjs';
import { retainSourceDevelopmentResult } from '../src/source-development-result.mjs';

const SONG = 'aabbccdd-1234-4abc-8def-0123456789ab';
const OTHER_SONG = 'bbccddee-2345-4bcd-9efa-123456789abc';
const id = name => stableUuid(`synthetic-source-development-result:${name}`);
const hash = name => sha256Hex(`synthetic-source-development-result:${name}`);

function syntheticWav(frames = 16) {
  const bytes = Buffer.alloc(44 + frames * 8);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(48000 * 8, 28);
  bytes.writeUInt16LE(8, 32); bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 8, 40);
  for (let offset = 44; offset < bytes.length; offset += 4) bytes.writeFloatLE(0.125, offset);
  return bytes;
}

function fixture(options = {}) {
  const sourceCase = options.sourceCase ?? (value => value);
  const sources = ['primary', 'progression'].map((name, index) => ({
    assetId: sourceCase(id(name)), sha256: hash(name), sampleCount: 48000 + index,
    sampleRateHz: 48000, channels: 2, startSample: 0, endSample: 48000 + index
  }));
  const audioBytes = syntheticWav();
  const receipt = { schemaVersion: 'synthetic-retention-fixture-only', nativeExecutionClaim: false };
  const receiptBytes = Buffer.from(stableJson(receipt));
  const record = { id: id('parent'), songId: options.recordSongId ?? SONG,
    createdAt: '2026-01-01T00:00:00.000Z', immutable: { song: { projectId: id('project') } } };
  const step = { id: 'synthetic-step', operation: { label: 'Synthetic retained output', sourceUseObligationsSha256: hash('obligations') } };
  const action = { id: id('child'), baseRevisionId: id('revision'), sourceDocumentSha256: hash('document') };
  const binding = { jobId: id('job'), attemptId: id('attempt'), nativeRequestSha256: hash('request'),
    sourceUseDispatchSha256: hash('dispatch'), nativeRequest: {
      inputs: { primaryOriginal: sources[0], referenceOriginal: sources[1] },
      runtime: { nativeSourceCommit: '1'.repeat(40), imageDigest: `synthetic.invalid/fixture@sha256:${hash('image')}` }
    } };
  // retainSourceDevelopmentResult receives an already verified result. This
  // inert fixture deliberately does not bypass or claim to test its verifier.
  const verified = { receipt, receiptBytes, audioBytes,
    audio: { sampleCount: 16, sampleRateHz: 48000, channels: 2 },
    sourceDevelopmentReceipt: { version: 'synthetic-retention-fixture-only', musicalAcceptance: false,
      terminalEvidence: { status: 'Succeeded', startTime: '2026-01-01T00:00:01.000Z', endTime: '2026-01-01T00:00:02.000Z' } } };
  const calls = { persists: [], downloads: [], imports: [], sourceReads: [], generationReads: [] };
  const bodies = new Map(), assets = new Map(), sdk = options.realSdk ? sdkBlobFixture() : null;
  const sourceFor = assetId => {
    const source = sources.find(value => value.assetId.toLowerCase() === assetId.toLowerCase());
    assert.ok(source, 'Only an exact synthetic original may be read');
    return source;
  };
  const deps = {
    async getAsset(assetId) {
      const source = sourceFor(assetId);
      return { id: source.assetId, sha256: options.originalAssetHashTamper ? hash('changed-original') : source.sha256 };
    },
    async getSongAudioSource(songId, assetId) {
      calls.sourceReads.push({ songId, assetId });
      const source = sourceFor(assetId);
      return { asset: { id: source.assetId, sha256: options.originalMembershipHashTamper ? hash('changed-membership') : source.sha256 },
        sampleCount: source.sampleCount + (options.originalFramesTamper ? 1 : 0),
        decodeSampleRateHz: options.originalRateTamper ? 44100 : source.sampleRateHz };
    },
    async persistAsset(value) {
      calls.persists.push(value);
      const kind = value.contentType === 'audio/wav' ? 'audio' : 'receipt';
      const asset = { id: kind === 'audio' ? (options.outputAssetId ?? id('output')) : id('receipt'),
        sha256: sha256Hex(value.bytes), byteCount: value.bytes.length, blobName: `synthetic/${kind}` };
      if (options.persistedHashTamper === kind) asset.sha256 = hash('changed-persisted-metadata');
      assets.set(kind, asset); bodies.set(asset.blobName, Buffer.from(value.bytes));
      return { asset };
    },
    async downloadBlob(name, offset, length) {
      calls.downloads.push(name);
      assert.equal(offset, 0); assert.ok(bodies.has(name));
      let bytes = Buffer.from(bodies.get(name));
      assert.equal(length, bytes.length + 1);
      if (options.blobTamper === name.slice('synthetic/'.length)) bytes[bytes.length - 1] ^= 1;
      if (options.blobOversize && name === 'synthetic/audio') bytes = Buffer.concat([bytes, Buffer.from([0])]);
      if (options.blobTruncated && name === 'synthetic/audio') bytes = bytes.subarray(0,bytes.length-1);
      if(sdk){sdk.objects.set(name,bytes);return sdk.container.getBlockBlobClient(name).download(offset,length,{maxRetryRequests:0});}
      return { readableStreamBody: Readable.from([bytes.subarray(0, 7), bytes.subarray(7)]) };
    },
    async importCompletedGeneration(value) {
      calls.imports.push(value);
      return { generationId: value.generationId.toUpperCase() };
    },
    async getGenerationResult(generationId) {
      calls.generationReads.push(generationId);
      assert.equal(calls.imports.length, 1);
      const saved = calls.imports[0];
      assert.equal(generationId, saved.generationId);
      const observedSongId = Object.hasOwn(options, 'observedSongId') ? options.observedSongId : record.songId;
      const result = { generation: { id: generationId.toUpperCase(), songId: observedSongId,
        status: 'succeeded', requestHash: saved.requestHash },
        takes: [{ id: saved.takes[0].takeId.toUpperCase(), audio: { ...assets.get('audio') },
          receipt: { ...assets.get('receipt') }, score: null }] };
      options.mutateReadback?.(result);
      return result;
    }
  };
  const input = { record, step, action, binding, verified };
  return { input, calls, sources, sdk, async retain() {
    const before = JSON.stringify(input);
    try { return await retainSourceDevelopmentResult(input, deps); }
    finally { assert.equal(JSON.stringify(input), before, 'Retained request/record/result bytes must not be normalized or rewritten'); }
  } };
}

const integrity = message => error => error instanceof HttpError && error.status === 409
  && error.code === 'source_development_integrity_changed' && message.test(error.message);

test('strict UUID comparison permits only valid case-equivalent UUID strings without coercion', () => {
  assert.equal(sdSameUuid(SONG, SONG.toUpperCase()), true);
  assert.equal(sdSameUuid(SONG.toUpperCase(), SONG), true);
  assert.equal(sdSameUuid(SONG, OTHER_SONG), false);
  const coercible = { toString() { assert.fail('UUID comparison must not coerce objects'); } };
  for (const value of [undefined, null, 7, true, {}, coercible, new String(SONG), '',
    SONG + '\n', ' ' + SONG, SONG.replaceAll('-', ''), SONG.replace('-4abc-', '-0abc-'),
    SONG.replace('-8def-', '-7def-'), SONG.slice(0, -1) + 'z']) {
    assert.equal(sdSameUuid(value, SONG), false);
    assert.equal(sdSameUuid(SONG, value), false);
    assert.equal(sdSameUuid(value, value), false, 'Identical malformed values are not UUID identity');
  }
});

for (const [label, recordSongId, observedSongId] of [
  ['uppercase retained/lowercase SQL', SONG.toUpperCase(), SONG],
  ['lowercase retained/uppercase SQL', SONG, SONG.toUpperCase()],
  ['uppercase retained/uppercase SQL', SONG.toUpperCase(), SONG.toUpperCase()],
  ['lowercase retained/lowercase SQL', SONG, SONG]
]) test(`result retention accepts ${label} and preserves original record identity`, async () => {
  const f = fixture({ recordSongId, observedSongId }), result = await f.retain();
  assert.equal(result.status, 'succeeded');
  assert.equal(f.calls.imports.length, 1); assert.equal(f.calls.downloads.length, 2);
  assert.equal(f.calls.imports[0].songId, recordSongId);
  assert.ok(f.calls.sourceReads.every(value => value.songId === recordSongId));
  assert.ok(f.calls.persists.every(value => value.provenance.songId === recordSongId));
  assert.deepEqual(f.calls.imports[0].expectedSourceAssets.map(value => value.assetId), f.sources.map(value => value.assetId));
  assert.equal(result.output.sourceDevelopment.musicalAcceptance, false);
});

for (const [label, observedSongId] of [
  ['different UUID', OTHER_SONG], ['invalid version', SONG.replace('-4abc-', '-0abc-')],
  ['trailing newline', SONG + '\n'], ['missing ID', null], ['nonstring ID', { id: SONG }]
]) test(`result readback rejects ${label} rather than adopting another Song`, async () => {
  const f = fixture({ recordSongId: SONG.toUpperCase(), observedSongId });
  await assert.rejects(f.retain(), integrity(/Saved Take\/audio\/receipt readback differs/));
  // This is a post-import readback guard: failure must not claim a rollback.
  assert.equal(f.calls.imports.length, 1); assert.equal(f.calls.generationReads.length, 1);
});

for (const original of ['primary', 'progression']) for (const uppercaseOriginal of [false, true]) {
  test(`output alias of ${original} rejects opposite UUID case (original uppercase=${uppercaseOriginal})`, async () => {
    const originalId = id(original);
    const f = fixture({ sourceCase: value => uppercaseOriginal ? value.toUpperCase() : value,
      outputAssetId: uppercaseOriginal ? originalId : originalId.toUpperCase() });
    await assert.rejects(f.retain(), integrity(/aliases an original asset/));
    assert.equal(f.calls.persists.length, 2);
    assert.equal(f.calls.downloads.length, 0); assert.equal(f.calls.imports.length, 0);
  });
}

for (const flag of ['originalAssetHashTamper', 'originalMembershipHashTamper', 'originalFramesTamper', 'originalRateTamper']) {
  test(`${flag} still fails before any output persistence or import`, async () => {
    const f = fixture({ [flag]: true });
    await assert.rejects(f.retain(), integrity(/Original Song sources changed/));
    assert.equal(f.calls.persists.length, 0); assert.equal(f.calls.imports.length, 0);
  });
}

for (const kind of ['audio', 'receipt']) {
  test(`persisted ${kind} metadata hash tamper fails before Take import`, async () => {
    const f = fixture({ persistedHashTamper: kind });
    await assert.rejects(f.retain(), integrity(/Saved separate output differs/));
    assert.equal(f.calls.imports.length, 0);
  });
  test(`actual ${kind} Blob body hash tamper fails before Take import`, async () => {
    const f = fixture({ blobTamper: kind });
    await assert.rejects(f.retain(), integrity(/Actual saved output\/receipt Blob readback failed/));
    assert.equal(f.calls.imports.length, 0);
  });
}

test('oversized persisted audio readback still fails before Take import', async () => {
  const f = fixture({ blobOversize: true });
  await assert.rejects(f.retain(), integrity(/Saved output Blob exceeds its exact bound/));
  assert.equal(f.calls.imports.length, 0);
});

for (const [label, mutateReadback] of [
  ['request hash', value => { value.generation.requestHash = hash('changed-request'); }],
  ['audio hash', value => { value.takes[0].audio.sha256 = hash('changed-audio'); }],
  ['receipt hash', value => { value.takes[0].receipt.sha256 = hash('changed-receipt'); }],
  ['Take identity', value => { value.takes[0].id = id('other-take'); }],
  ['unexpected score', value => { value.takes[0].score = { id: id('score') }; }]
]) test(`post-import ${label} tamper is rejected without rewriting retained inputs`, async () => {
  const f = fixture({ recordSongId: SONG.toUpperCase(), observedSongId: SONG, mutateReadback });
  await assert.rejects(f.retain(), integrity(/Saved Take\/audio\/receipt readback differs/));
  assert.equal(f.calls.imports.length, 1);
});


// These downloads now cross the installed SDK serialization/deserialization seam.
test('saved audio and receipt import validates real SDK exact readback before any Take import',async()=>{
 const f=fixture({realSdk:true}),result=await f.retain();assert.equal(result.status,'succeeded');assert.equal(f.calls.imports.length,1);assert.equal(f.sdk.downloads.length,2);
 assert.ok(f.sdk.downloads.every(d=>d.range===`bytes=0-${d.name==='synthetic/audio'?f.input.verified.audioBytes.length:f.input.verified.receiptBytes.length}`));assert.equal(f.sdk.requests.length,0);
});
for(const options of [{blobTamper:'audio'},{blobTamper:'receipt'},{blobOversize:true},{blobTruncated:true}])test('actual SDK saved readback rejects '+JSON.stringify(options)+' before Take import',async()=>{
 const f=fixture({realSdk:true,...options});await assert.rejects(f.retain(),/readback failed|exceeds its exact bound/);assert.equal(f.calls.imports.length,0);assert.equal(f.sdk.requests.length,0);
});
