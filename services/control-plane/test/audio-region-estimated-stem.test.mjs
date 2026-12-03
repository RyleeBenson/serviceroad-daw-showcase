import test from 'node:test';
import assert from 'node:assert/strict';
import { getAudioRegion, getSongAudioRegionSource, getSongAudioSource, saveAudioRegion } from '../src/audio-repository.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const otherSongId = '22222222-2222-4222-8222-222222222222';
const sourceAssetId = '33333333-3333-4333-8333-333333333333';
const stemAssetId = '44444444-4444-4444-8444-444444444444';

function fakeAudioDatabase(songAssets) {
  const state = { songAssets, regions: new Map(), transactions: [] };

  class TransactionStub {
    constructor(pool) { this.pool = pool; this.status = 'created'; }
    async begin(isolationLevel) { this.status = 'open'; this.isolationLevel = isolationLevel; state.transactions.push(this); }
    async commit() { this.status = 'committed'; }
    async rollback() { this.status = 'rolled_back'; }
  }

  class RequestStub {
    constructor(scope) { this.scope = scope; this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      if (queryText.includes('FROM dbo.SongAudioAssets') && queryText.includes('Role IN')) {
        const boundRoles = Object.entries(this.params).filter(([name]) => /^role\d+$/.test(name)).map(([, value]) => value);
        const roles = boundRoles.length ? boundRoles : ['source', 'estimated_stem'];
        const row = state.songAssets.find(asset => asset.songId === this.params.song && asset.assetId === this.params.asset
          && roles.includes(asset.role));
        return { recordset: row ? [{ AssetId: row.assetId, Sha256: 'a'.repeat(64), ContentType: 'audio/wav', ByteCount: 1000,
          DurationMs: 1000, SampleRateHz: row.sampleRateHz, Channels: 2, Role: row.role,
          DecodeSampleRateHz: row.sampleRateHz, SampleCount: row.sampleCount, FileName: 'linked-audio.wav', PeaksAssetId: null }] : [] };
      }
      if (queryText.includes('SELECT RegionId FROM dbo.AudioRegions')) {
        const row = state.regions.get(`${this.params.song}:${this.params.region}`);
        return { recordset: row ? [{ RegionId: row.RegionId }] : [] };
      }
      if (queryText.includes('UPDATE dbo.AudioRegions SET')) {
        const key = `${this.params.song}:${this.params.region}`;
        const current = state.regions.get(key);
        if (!current) throw new Error('Expected a saved AudioRegion to update.');
        state.regions.set(key, { ...current, SourceAssetId: this.params.asset, SourceRole: this.params.role,
          StartSample: this.params.start, EndSample: this.params.end, SampleRateHz: this.params.rate,
          Label: this.params.label, Intent: this.params.intent, InspirationRole: this.params.inspiration,
          SampleType: this.params.sampleType, TempoBpm: this.params.tempo, MusicalKey: this.params.musicalKey,
          PlanRevisionId: this.params.revision, SectionInstanceId: this.params.section, UpdatedAt: this.params.updated });
        return { recordset: [], rowsAffected: [1] };
      }
      if (queryText.includes('INSERT dbo.AudioRegions')) {
        assert.match(queryText, /SourceRole/);
        const row = { RegionId: this.params.region, SongId: this.params.song, SourceAssetId: this.params.asset,
          SourceRole: this.params.role, StartSample: this.params.start, EndSample: this.params.end,
          SampleRateHz: this.params.rate, Label: this.params.label, Intent: this.params.intent,
          InspirationRole: this.params.inspiration, SampleType: this.params.sampleType,
          TempoBpm: this.params.tempo, MusicalKey: this.params.musicalKey, PlanRevisionId: this.params.revision,
          SectionInstanceId: this.params.section, CreatedAt: this.params.created, UpdatedAt: this.params.created };
        state.regions.set(`${row.SongId}:${row.RegionId}`, row);
        return { recordset: [], rowsAffected: [1] };
      }
      if (queryText.includes('SELECT * FROM dbo.AudioRegions')) {
        const row = state.regions.get(`${this.params.song}:${this.params.region}`);
        return { recordset: row ? [{ ...row }] : [] };
      }
      throw new Error(`Unexpected SQL in AudioRegion test: ${queryText}`);
    }
  }

  const database = operation => operation({ request: () => new RequestStub(null) });
  return { state, database, RequestClass: RequestStub, TransactionClass: TransactionStub,
    dependencies: { database, RequestClass: RequestStub, TransactionClass: TransactionStub } };
}

function regionInput(assetId, overrides = {}) {
  return { songId, sourceAssetId: assetId, startSample: 12, endSample: 120,
    sampleRateHz: 48000, label: 'Test region', intent: 'literal_sample', ...overrides };
}

const linkedAudio = [
  { songId, assetId: sourceAssetId, role: 'source', sampleRateHz: 48000, sampleCount: 1000 },
  { songId, assetId: stemAssetId, role: 'estimated_stem', sampleRateHz: 48000, sampleCount: 1000 }
];

test('AudioRegions create and read back the DB-derived source role for normal and estimated audio', async () => {
  for (const { assetId, role } of [
    { assetId: sourceAssetId, role: 'source' },
    { assetId: stemAssetId, role: 'estimated_stem' }
  ]) {
    const db = fakeAudioDatabase(structuredClone(linkedAudio));
    const created = await saveAudioRegion(regionInput(assetId), db.dependencies);
    assert.equal(created.sourceAssetId, assetId);
    assert.equal(created.sourceRole, role);
    assert.equal(db.state.transactions[0].status, 'committed');

    const readBack = await getAudioRegion(songId, created.id, db.dependencies);
    assert.equal(readBack.sourceRole, role);
    assert.equal(readBack.sourceAssetId, assetId);
  }
});

test('Flip source lookup admits same-Song estimated stems while stem-separation lookup stays source-only', async () => {
  const databaseState = [
    ...structuredClone(linkedAudio),
    { songId, assetId: '55555555-5555-4555-8555-555555555555', role: 'flip_candidate', sampleRateHz: 48000, sampleCount: 1000 },
    { songId: otherSongId, assetId: '66666666-6666-4666-8666-666666666666', role: 'estimated_stem', sampleRateHz: 48000, sampleCount: 1000 }
  ];
  const db = fakeAudioDatabase(databaseState);
  const original = await getSongAudioSource(songId, sourceAssetId, db.dependencies);
  const stemForSeparation = await getSongAudioSource(songId, stemAssetId, db.dependencies);
  const originalForFlip = await getSongAudioRegionSource(songId, sourceAssetId, db.dependencies);
  const stemForFlip = await getSongAudioRegionSource(songId, stemAssetId, db.dependencies);
  const otherSongStem = await getSongAudioRegionSource(songId, '66666666-6666-4666-8666-666666666666', db.dependencies);
  const derivative = await getSongAudioRegionSource(songId, '55555555-5555-4555-8555-555555555555', db.dependencies);

  assert.equal(original?.role, 'source');
  assert.equal(stemForSeparation, null);
  assert.equal(originalForFlip?.role, 'source');
  assert.equal(stemForFlip?.role, 'estimated_stem');
  assert.equal(stemForFlip?.sampleCount, 1000);
  assert.equal(stemForFlip?.decodeSampleRateHz, 48000);
  assert.equal(otherSongStem, null);
  assert.equal(derivative, null);
});

test('AudioRegion update derives and persists a changed source role', async () => {
  const db = fakeAudioDatabase(structuredClone(linkedAudio));
  const created = await saveAudioRegion(regionInput(sourceAssetId), db.dependencies);
  const updated = await saveAudioRegion(regionInput(stemAssetId, { regionId: created.id, label: 'Stem region' }), db.dependencies);

  assert.equal(updated.id, created.id);
  assert.equal(updated.sourceAssetId, stemAssetId);
  assert.equal(updated.sourceRole, 'estimated_stem');
  assert.equal(db.state.regions.get(`${songId}:${created.id}`).SourceRole, 'estimated_stem');
  assert.equal(db.state.transactions[1].status, 'committed');
});

test('literal-sample metadata persists and reopens without changing its source range', async () => {
  const db = fakeAudioDatabase(structuredClone(linkedAudio));
  const created = await saveAudioRegion(regionInput(sourceAssetId, {
    sampleType: 'loop', tempoBpm: 96.5, musicalKey: 'F#m'
  }), db.dependencies);

  assert.equal(created.sampleType, 'loop');
  assert.equal(created.tempoBpm, 96.5);
  assert.equal(created.musicalKey, 'F#m');
  assert.deepEqual([created.sourceAssetId, created.startSample, created.endSample, created.sampleRateHz],
    [sourceAssetId, 12, 120, 48000]);

  const updated = await saveAudioRegion(regionInput(sourceAssetId, {
    regionId: created.id, sampleType: 'one_shot', tempoBpm: null, musicalKey: 'F#'
  }), db.dependencies);
  assert.equal(updated.sampleType, 'one_shot');
  assert.equal(updated.tempoBpm, null);
  assert.equal(updated.musicalKey, 'F#');
  assert.deepEqual([updated.sourceAssetId, updated.startSample, updated.endSample, updated.sampleRateHz],
    [sourceAssetId, 12, 120, 48000]);
  assert.equal(db.state.regions.get(`${songId}:${created.id}`).TempoBpm, null);
});

test('legacy AudioRegion rows map missing sample metadata to null', async () => {
  const db = fakeAudioDatabase(structuredClone(linkedAudio));
  const created = await saveAudioRegion(regionInput(sourceAssetId), db.dependencies);
  const row = db.state.regions.get(`${songId}:${created.id}`);
  delete row.SampleType;
  delete row.TempoBpm;
  delete row.MusicalKey;

  const readBack = await getAudioRegion(songId, created.id, db.dependencies);
  assert.equal(readBack.sampleType, null);
  assert.equal(readBack.tempoBpm, null);
  assert.equal(readBack.musicalKey, null);
});

test('AudioRegion rejects unlinked and cross-Song sources without inserting a region', async () => {
  const cases = [
    { name: 'unlinked', songAssets: [] },
    { name: 'linked only to another Song', songAssets: [{ songId: otherSongId, assetId: stemAssetId, role: 'estimated_stem', sampleRateHz: 48000, sampleCount: 1000 }] }
  ];

  for (const scenario of cases) {
    const db = fakeAudioDatabase(scenario.songAssets);
    const result = await saveAudioRegion(regionInput(stemAssetId), db.dependencies);
    assert.deepEqual(result, { invalidSource: { reason: 'source_not_linked_to_song' } }, scenario.name);
    assert.equal(db.state.regions.size, 0, scenario.name);
    assert.equal(db.state.transactions[0].status, 'rolled_back', scenario.name);
  }
});

test('estimated-stem AudioRegion migration widens only the existing source-role check', async () => {
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const migrationPath = new URL('../sql/010_estimated_stem_audio_regions.sql', import.meta.url);
  const migration = await readFile(fileURLToPath(migrationPath), 'utf8');
  assert.match(migration, /DROP CONSTRAINT CK_AudioRegions_SourceRole/);
  assert.match(migration, /SourceRole IN \('source','estimated_stem'\)/);
});

test('literal-sample metadata migration is nullable and intent constrained', async () => {
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const migrationPath = new URL('../sql/011_literal_sample_metadata.sql', import.meta.url);
  const migration = await readFile(fileURLToPath(migrationPath), 'utf8');
  assert.match(migration, /SampleType varchar\(16\) NULL/);
  assert.match(migration, /TempoBpm decimal\(5,2\) NULL/);
  assert.match(migration, /MusicalKey nvarchar\(32\) NULL/);
  assert.match(migration, /TempoBpm IS NULL OR TempoBpm BETWEEN 1 AND 999\.99/);
  assert.match(migration, /SampleType IN \('one_shot','loop'\)/);
  assert.match(migration, /Intent = 'literal_sample'[\s\S]*SampleType IS NULL AND TempoBpm IS NULL AND MusicalKey IS NULL/);
});
