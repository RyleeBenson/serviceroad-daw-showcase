import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlipSet } from '../src/audio-repository.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const regionId = '22222222-2222-4222-8222-222222222222';
const originalAssetId = '33333333-3333-4333-8333-333333333333';
const changedAssetId = '44444444-4444-4444-8444-444444444444';

function staleRegionDatabase() {
  const state = { transactionStatus: 'created', queries: [] };
  class TransactionStub {
    constructor() {}
    async begin() { state.transactionStatus = 'open'; }
    async commit() { state.transactionStatus = 'committed'; }
    async rollback() { state.transactionStatus = 'rolled_back'; }
  }
  class RequestStub {
    constructor() { this.params = {}; }
    input(name, _type, value) { this.params[name] = value; return this; }
    async query(queryText) {
      state.queries.push(queryText);
      assert.match(queryText, /UPDLOCK,HOLDLOCK/);
      return { recordset: [{
        SourceAssetId: changedAssetId,
        StartSample: 120,
        EndSample: 900,
        SampleRateHz: 48000,
        Intent: 'flip'
      }] };
    }
  }
  const database = operation => operation({});
  return { state, database, RequestClass: RequestStub, TransactionClass: TransactionStub };
}

test('createFlipSet rejects rendered candidates when the locked region no longer matches the rendered source selection', async () => {
  const db = staleRegionDatabase();
  const result = await createFlipSet({
    songId,
    regionId,
    expectedRegion: {
      sourceAssetId: originalAssetId,
      startSample: 100,
      endSample: 900,
      sampleRateHz: 48000
    },
    algorithmVersion: 'service-road-local-flips-v1',
    preset: 'three-way-preview',
    candidates: [{ slot: 'A', assetId: '55555555-5555-4555-8555-555555555555' }]
  }, db);

  assert.deepEqual(result, { regionChanged: true });
  assert.equal(db.state.transactionStatus, 'rolled_back');
  assert.equal(db.state.queries.length, 1, 'a stale Flip must stop before creating a set or asset lineage');
});
