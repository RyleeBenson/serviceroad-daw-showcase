import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEstimatedStemOutputs, getSongWaveformSource } from '../src/audio-repository.mjs';
import { validateSourceSnapshot, validateWaveformRequest } from '../src/waveform-contract.mjs';
import { stableUuid } from '../src/domain.mjs';
import { STEM_MODEL, STEM_SIX_MODEL, stemModelSpec } from '../src/stem-models.mjs';

const songId = stableUuid('six-registration-song'), sourceAssetId = stableUuid('six-registration-source'), jobId = stableUuid('six-registration-job');
const sourceHash = 'a'.repeat(64), receiptSha256 = 'b'.repeat(64), receiptAssetId = stableUuid('six-registration-receipt');
const region = { startSample: 50 * 48000, endSample: 65 * 48000, sampleRateHz: 48000 };
function fixture(modelName = 'htdemucs_6s') {
  const spec = stemModelSpec(modelName), writes = [], queries = [], state = { source: true, hashChanged: false, commits: 0, rollbacks: 0 };
  const outputs = spec.names.map((name, index) => ({ name, assetId: stableUuid(`six-output-${name}`), peaksAssetId: stableUuid(`six-peaks-${name}`), sha256: String(index + 1).repeat(64), fileName: `${name}.wav`, decodeSampleRateHz: 44100, sampleCount: 661500, decoder: 'ffmpeg', decoderVersion: 'fixture' }));
  const request = { songId, sourceAssetId, jobId, modelRevision: spec.model.revision, sourceSha256: sourceHash, sourceRegion: region, ...(modelName ? { modelName } : {}), outputs, receiptAssetId, receiptSha256 };
  class TransactionClass { async begin() {} async commit() { state.commits++; } async rollback() { state.rollbacks++; } }
  class RequestClass {
    constructor() { this.params = {}; }
    input(name, type, value) { this.params[name] = value; return this; }
    async query(sql) {
      queries.push(sql);
      if (sql.startsWith('SELECT s.AssetId,a.Sha256')) {
        assert.equal(this.params.song, songId); assert.equal(this.params.asset, sourceAssetId); assert.match(sql, /s.Role='source'/);
        return { recordset: state.source ? [{ Sha256: sourceHash, DecodeSampleRateHz: 48000, SampleCount: 236.6 * 48000 }] : [] };
      }
      if (sql.startsWith('SELECT Sha256,ContentType FROM')) return { recordset: [{ Sha256: receiptSha256, ContentType: 'application/json' }] };
      if (sql.startsWith('SELECT Sha256,ContentType,SampleRateHz')) {
        const output = outputs.find(item => item.assetId === this.params.asset);
        return { recordset: [{ Sha256: state.hashChanged ? 'f'.repeat(64) : output.sha256, ContentType: 'audio/wav', SampleRateHz: 44100, Channels: 2 }] };
      }
      if (sql.startsWith('SELECT Role,SourceAssetId')) return { recordset: [] };
      writes.push({ sql, ...this.params }); return { recordset: [] };
    }
  }
  return { request, outputs, state, writes, queries, dependencies: { database: async fn => fn({ synthetic: true }), RequestClass, TransactionClass } };
}

test('actual six registrar emits same-Song exact role/hash/range evidence accepted by guitar and piano reconstruction', async () => {
  const f = fixture(); assert.equal(await registerEstimatedStemOutputs(f.request, f.dependencies), true);
  assert.equal(f.state.commits, 1); assert.equal(f.state.rollbacks, 0);
  const manifest = f.writes.find(write => write.kind === 'htdemucs_separation_manifest');
  assert.equal(manifest.parent, sourceAssetId); assert.equal(manifest.child, receiptAssetId);
  const details = JSON.parse(manifest.details);
  assert.equal(details.modelName, 'htdemucs_6s'); assert.deepEqual(details.sourceRegion, region);
  assert.deepEqual(details.outputRoles, f.outputs.map(({ name, assetId, sha256 }) => ({ name, assetId, sha256 })));
  assert.equal(details.modelRevision, STEM_SIX_MODEL.revision);
  for (const name of ['guitar', 'piano']) {
    const output = f.outputs.find(item => item.name === name);
    const derivation = f.writes.find(write => write.kind === 'htdemucs_estimated_stem' && write.child === output.assetId);
    const role = f.writes.find(write => write.role === `estimated_${name}`);
    assert.equal(role.song, songId); assert.equal(role.asset, output.assetId);
    class ReadRequest {
      constructor() { this.params = {}; }
      input(key, type, value) { this.params[key] = value; return this; }
      async query(sql) {
        assert.equal(this.params.song, songId);
        if (sql.includes('FROM dbo.SongAudioAssets s JOIN dbo.Assets')) return { recordset: [{ AssetId: output.assetId, Sha256: output.sha256, ContentType: 'audio/wav', ByteCount: output.sampleCount * 8 + 44, DurationMs: 15000, SampleRateHz: 44100, Channels: 2, DecodeSampleRateHz: 44100, SampleCount: output.sampleCount, FileName: output.fileName, Role: 'estimated_stem', SourceAssetId: sourceAssetId, PeaksAssetId: output.peaksAssetId }] };
        if (sql.includes('FROM dbo.SongAudioAssets p')) return { recordset: [{ ParentAssetId: sourceAssetId, ParentSha256: sourceHash, ParentDecodeSampleRateHz: 48000, ParentSampleCount: 236.6 * 48000, DetailsJson: derivation.details, StemRole: role.role }] };
        assert.match(sql, /s.Role='separation_receipt'/);
        return { recordset: [{ AssetId: receiptAssetId, Sha256: receiptSha256, ContentType: 'application/json', DetailsJson: manifest.details }] };
      }
    }
    const source = await getSongWaveformSource(songId, output.assetId, { database: async fn => fn({ synthetic: true }), RequestClass: ReadRequest });
    const request = validateWaveformRequest({ sourceAssetId: output.assetId, sourceSha256: output.sha256, sourceStemRole: name, sourceRegion: { startSample: 0, endSample: 661500, sampleRateHz: 44100 }, mode: 'reconstruction', style: `Instrumental ${name}.` });
    const snapshot = validateSourceSnapshot(request, source.asset, source);
    assert.equal(snapshot.sourceStemRole, name); assert.equal(snapshot.provenance.parentAssetId, sourceAssetId);
    assert.deepEqual(snapshot.provenance.sourceRegion, region); assert.equal(snapshot.provenance.receipts[0].modelName, 'htdemucs_6s');
    assert.equal(snapshot.provenance.alignment, 'original_source_region_to_output_zero');
  }
});

test('four registrar retains exact legacy absence of model and role-map fields', async () => {
  const f = fixture(undefined); // Default parameter means six; explicitly remove and use the four contract.
  f.request.modelName = undefined; f.request.modelRevision = STEM_MODEL.revision; f.request.outputs = f.outputs.slice(0, 4);
  delete f.request.sourceRegion;
  assert.equal(await registerEstimatedStemOutputs(f.request, f.dependencies), true);
  const details = JSON.parse(f.writes.find(write => write.kind === 'htdemucs_separation_manifest').details);
  assert.deepEqual(details, { jobId, sourceSha256: sourceHash, receiptSha256, modelRevision: STEM_MODEL.revision, outputAssetIds: f.request.outputs.map(output => output.assetId) });
  assert.equal(f.queries.some(sql => sql.startsWith('SELECT Sha256,ContentType,SampleRateHz')), false);
});

test('six registration rejects non-model targets, absent receipt, wrong pin/hash/clock or cross-Song parent', async t => {
  for (const [name, mutate] of [
    ['missing target', f => f.request.outputs.pop()], ['duplicate target', f => { f.request.outputs[4].name = 'other'; }],
    ['wrong model revision', f => { f.request.modelRevision = STEM_MODEL.revision; }], ['missing receipt', f => { delete f.request.receiptAssetId; delete f.request.receiptSha256; }],
    ['source bounds', f => { f.request.sourceRegion = { ...region, endSample: 300 * 48000 }; }],
    ['short output', f => { f.request.outputs[4].sampleCount--; f.request.outputs[4].sampleCount--; }],
    ['wrong output hash', f => { f.state.hashChanged = true; }]
  ]) await t.test(name, async () => {
    const f = fixture(); mutate(f);
    await assert.rejects(() => registerEstimatedStemOutputs(f.request, f.dependencies));
    assert.equal(f.state.commits, 0);
  });
  const absent = fixture(); absent.state.source = false;
  assert.equal(await registerEstimatedStemOutputs(absent.request, absent.dependencies), false);
  assert.equal(absent.state.commits, 0); assert.equal(absent.writes.length, 0);
});
