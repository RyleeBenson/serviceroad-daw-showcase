import test from 'node:test';
import assert from 'node:assert/strict';
import { listAudioWorkbench } from '../src/audio-repository.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const sourceAssetId = '22222222-2222-4222-8222-222222222222';
const sharedStemAssetId = '33333333-3333-4333-8333-333333333333';
const flipAssetId = '44444444-4444-4444-8444-444444444444';
const sharedHash = 'a'.repeat(64);

function audioRow({ assetId, role, fileName, hash = sharedHash, roleLink = null }) {
  return {
    SongId: songId,
    AssetId: assetId,
    Role: role,
    FileName: fileName,
    DecodeSampleRateHz: 44100,
    SampleCount: 4410,
    PeaksAssetId: '55555555-5555-4555-8555-555555555555',
    SourceAssetId: null,
    VariantSlot: null,
    Sha256: hash,
    ContentType: 'audio/wav',
    ByteCount: 4096,
    DurationMs: 100,
    SampleRateHz: 44100,
    Channels: 2,
    EstimatedStemSongAssetRole: roleLink
  };
}

test('audio workbench returns separate estimated role choices while preserving shared content identity', async () => {
  const rows = [
    audioRow({ assetId: sourceAssetId, role: 'source', fileName: 'Original.wav' }),
    audioRow({ assetId: sharedStemAssetId, role: 'estimated_stem', fileName: 'HTDemucs - Drums.wav', roleLink: 'estimated_drums' }),
    audioRow({ assetId: sharedStemAssetId, role: 'estimated_stem', fileName: 'HTDemucs - Drums.wav', roleLink: 'estimated_bass' }),
    audioRow({ assetId: flipAssetId, role: 'flip_candidate', fileName: 'Original - Flip A.wav' })
  ];
  const seenQueries = [];
  class RequestStub {
    constructor(_pool) { this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      seenQueries.push(queryText);
      if (queryText.includes('FROM dbo.SongAudioAssets s JOIN dbo.Assets a')) {
        assert.equal(this.params.song, songId);
        assert.match(queryText, /LEFT JOIN dbo\.SongAssets/);
        assert.match(queryText, /estimated_drums/);
        assert.match(queryText, /estimated_bass/);
        return { recordset: rows };
      }
      if (queryText.includes('FROM dbo.AudioRegions')) return { recordset: [] };
      if (queryText.includes('FROM dbo.FlipSets f')) return { recordset: [] };
      throw new Error(`Unexpected AudioWorkbench query: ${queryText}`);
    }
  }

  const result = await listAudioWorkbench(songId, {
    database: operation => operation({}),
    RequestClass: RequestStub
  });

  assert.equal(result.assets.length, 3, 'one base audio record is returned per content AssetId');
  const stemAsset = result.assets.find(asset => asset.role === 'estimated_stem');
  assert.equal(stemAsset.songId, songId);
  assert.equal(stemAsset.asset.id, sharedStemAssetId);
  assert.equal(stemAsset.asset.sha256, sharedHash);
  assert.deepEqual(stemAsset.estimatedStemChoices.map(choice => choice.stemRole), ['drums', 'bass']);
  assert.ok(stemAsset.estimatedStemChoices.every(choice => choice.assetId === sharedStemAssetId));
  assert.deepEqual(stemAsset.estimatedStemChoices[0].sharedStemRoles, ['drums', 'bass']);
  assert.deepEqual(stemAsset.estimatedStemChoices[1].sharedStemRoles, ['drums', 'bass']);

  const source = result.assets.find(asset => asset.asset.id === sourceAssetId);
  assert.equal(source.songId, songId);
  assert.equal(source.role, 'source');
  assert.equal(source.fileName, 'Original.wav');
  assert.equal(source.stemRole, undefined);
  assert.equal(source.sharedStemRoles, undefined);

  const flip = result.assets.find(asset => asset.asset.id === flipAssetId);
  assert.equal(flip.role, 'flip_candidate');
  assert.equal(flip.fileName, 'Original - Flip A.wav');
  assert.equal(flip.stemRole, undefined);
  assert.equal(flip.sharedStemRoles, undefined);
  assert.equal(seenQueries.length, 3);
});

test('stems show the model that made them; old "HTDemucs" names from T4 splits are corrected for display', async () => {
  const swAssetId = '66666666-6666-4666-8666-666666666666';
  const rows = [
    { ...audioRow({ assetId: swAssetId, role: 'estimated_stem', fileName: 'HTDemucs - Guitar (estimated).wav', roleLink: 'estimated_guitar' }), StemModelName: 'bs_roformer_sw' },
    { ...audioRow({ assetId: sharedStemAssetId, role: 'estimated_stem', fileName: 'HTDemucs - Drums.wav', roleLink: 'estimated_drums' }), StemModelName: null },
    audioRow({ assetId: sourceAssetId, role: 'source', fileName: 'HTDemucs - not a stem.wav' })
  ];
  class RequestStub {
    input() { return this; }
    async query(queryText) {
      if (queryText.includes('FROM dbo.SongAudioAssets s JOIN dbo.Assets a')) { assert.match(queryText, /JSON_VALUE\(a\.ProvenanceJson,'\$\.modelName'\) END AS StemModelName/); return { recordset: rows }; }
      return { recordset: [] };
    }
  }
  const { assets } = await listAudioWorkbench(songId, { database: operation => operation({}), RequestClass: RequestStub });
  const byId = Object.fromEntries(assets.map(item => [item.asset.id.toLowerCase(), item]));
  assert.equal(byId[swAssetId].fileName, 'BS-RoFormer SW - Guitar (estimated).wav');
  assert.equal(byId[swAssetId].stemModel, 'bs_roformer_sw');
  assert.equal(byId[sharedStemAssetId].fileName, 'HTDemucs - Drums.wav');
  assert.equal(byId[sharedStemAssetId].stemModel, 'htdemucs');
  assert.equal(byId[sourceAssetId].fileName, 'HTDemucs - not a stem.wav');
  assert.equal(Object.hasOwn(byId[sourceAssetId], 'stemModel'), false);
});
