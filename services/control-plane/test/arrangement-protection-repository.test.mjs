import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {blankSongPlan} from '../src/song-plan.mjs';
import { stableUuid,sha256Hex,stableJson } from '../src/domain.mjs';

// Real registration transaction and public row decoding; SQL alone is simulated.
// This does not establish live Azure SQL execution/locking or cloud persistence.
const key = Symbol.for('arrangement-protection:offline-sql');
const sqlUrl = new URL('../src/sql.mjs', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context);
  return result.url === sqlUrl ? { url: `data:text/javascript,${encodeURIComponent("const seam=globalThis[Symbol.for('arrangement-protection:offline-sql')];export const sql=seam.sql;export const withDb=fn=>fn(seam.pool);export const timedQuery=(request,statement)=>request.query(statement);")}`, shortCircuit: true } : result;
} });
class Request {
  constructor(connection) { this.connection = connection; this.values = {}; }
  input(name, _type, value) { this.values[name] = value; return this; }
  query(statement) { return this.connection.query(statement, this.values); }
}
class Transaction {
  constructor(pool) { this.pool = pool; }
  async begin(level) { assert.equal(level, 'serializable'); this.snapshot = structuredClone(this.pool.state.data); this.pool.state.transactions.push(this); }
  query(statement, input) { return this.pool.query(statement, input); }
  async commit() { this.committed = true; }
  async rollback() { this.pool.state.data = this.snapshot; this.rolledBack = true; }
}
const sql = { Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' }, UniqueIdentifier: '', Int: '', BigInt: '', SmallInt: '', NVarChar: () => '', Decimal: () => '', DateTime2: () => '', MAX: -1 };
const seam = { sql, pool: null }; globalThis[key] = seam;
const { registerArrangementRender, findArrangementRender, listArrangementRenders } = await import('../src/arrangement-repository.mjs');
after(() => { hooks.deregister(); delete globalThis[key]; });
const id = name => stableUuid(`arrangement-protection-repo:${name}`);
function database() {
  const state = { data: { receipts: [], proofs: [], links: [], mixes: [] }, transactions: [], queries: [], failInsert: false, missingRevision: false };
  const pool = {
    state, request() { return new Request(this); },
    async query(statement, v) {
      const q = statement.replace(/\s+/g, ' ').trim(); state.queries.push(q);
      const rows = recordset => ({ recordset });
      if (q.startsWith('SELECT 1 AS Found FROM dbo.PlanRevisions')) return rows(state.missingRevision ? [] : [{ Found: 1 }]);
      if (q.startsWith('SELECT AssetId,Sha256 FROM dbo.Assets')) return rows([{ AssetId: v.asset, Sha256:Buffer.alloc(32,1) }]);
      if(q.startsWith('SELECT pr.DocumentJson'))return rows([{DocumentJson:JSON.stringify(headroomDocument()),CurrentRevisionId:v.revision}]);
      if(q.startsWith('IF EXISTS')&&v.kind==='arrangement_headroom_v1')return rows([]);
      if (q.startsWith('SELECT SongId FROM dbo.Songs')) return rows([{ SongId: v.song }]);
      if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets')) { state.data.links.push(v.asset); return rows([]); }
      if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations')) {
        if (v.kind === 'arrangement_exact_pcm_v1') {
          assert.match(q, /WITH \(UPDLOCK,HOLDLOCK\)/);
          assert.match(q, /SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child/);
          assert.match(q, /VALUES\(@id,NULL,@child,'plan_revision',@revision/);
          assert.equal(v.parent, undefined, 'a deduplicated identity export must not create a self-derivation');
          if (!state.data.proofs.some(p => p.child === v.child && p.revision === v.revision)) state.data.proofs.push(structuredClone(v));
        } else state.data.mixes.push(structuredClone(v));
        return rows([]);
      }
      if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.SongArrangementRenders')) {
        if (state.failInsert) throw new Error('Synthetic receipt insert failure');
        if (!state.data.receipts.some(row => row.PlanRevisionId === v.revision && row.AssetId === v.asset)) state.data.receipts.push({ SongId: v.song, ArrangementRenderId: v.id, PlanRevisionId: v.revision, ArrangementId: v.arrangement, AssetId: v.asset, SampleRateHz: v.rate, SampleCount: v.samples, DurationMs: v.duration, Channels: v.channels, ActiveClipCount: v.clipCount, Decoder: v.decoder, DecoderVersion: v.decoderVersion, SourceAssetIdsJson: v.sources, CreatedAt: v.created, Sha256: Buffer.alloc(32, 1), ContentType: 'audio/wav', ByteCount: 4096, AssetDurationMs: v.duration, AssetSampleRateHz: v.rate, AssetChannels: v.channels });
        return rows([]);
      }
      if (q.startsWith('SELECT ArrangementRenderId FROM dbo.SongArrangementRenders')) return rows(state.data.receipts.filter(row => row.PlanRevisionId === v.revision && row.AssetId === v.asset));
      if (q.includes('proof.DetailsJson AS RecordingProtectionJson')) {
        assert.match(q, /d\.SourceEntityId=r\.PlanRevisionId/); assert.match(q, /d\.ChildAssetId=r\.AssetId/);
        assert.match(q, /d\.SourceEntityType='plan_revision'/); assert.match(q, /d\.DerivationType='arrangement_exact_pcm_v1'/);
        return rows(state.data.receipts.filter(row => row.SongId === v.song && (!v.revision || row.PlanRevisionId === v.revision)).map(row => ({ ...row, RecordingProtectionJson: state.data.proofs.find(p => p.revision === row.PlanRevisionId && p.child === row.AssetId)?.details })));
      }
      throw new Error(`Unexpected offline SQL: ${q}`);
    }
  };
  seam.pool = pool; return state;
}
function input(revision = 'r1', protection = true) {
  return { songId: id('song'), planRevisionId: id(revision), assetId: id('shared-output'), sourceAssetIds: [id('shared-output')], arrangementId: id('arrangement'), sampleRateHz: 48000, sampleCount: 1000, durationMs: 1000 / 48, channels: 2, activeClipCount: 1, decoderVersion: 'offline-fixture',
    ...(protection ? { recordingProtection: { schemaVersion: 1, mode: 'exact_master_pcm', status: 'verified', arrangementSha256: revision, outputSha256: '01'.repeat(32), regions: [{ assetId: id('shared-output'), clipId: id(revision) }] } } : {}) };
}

test('actual repository persists revision-scoped exact proof and retrieves it through find and history despite output-Asset deduplication', async () => {
  const state = database(), first = input(), second = input('r2');
  const receipt = await registerArrangementRender(first); assert.equal(receipt.registered, true);
  assert.equal(state.transactions.at(-1).committed, true);
  await registerArrangementRender(second); await registerArrangementRender(first);
  assert.equal(state.data.proofs.length, 2); assert.equal(state.data.receipts.length, 2);
  assert.equal(state.data.mixes.length, 0, 'identity output retains proof without a forbidden self-derivation');
  assert.deepEqual((await findArrangementRender(first.songId, first.planRevisionId, first.arrangementId)).recordingProtection, first.recordingProtection);
  assert.deepEqual((await findArrangementRender(second.songId, second.planRevisionId, second.arrangementId)).recordingProtection, second.recordingProtection);
  const history = await listArrangementRenders(first.songId);
  assert.equal(history.length, 2); assert.deepEqual(history.map(r => r.recordingProtection), [first.recordingProtection, second.recordingProtection]);
});

test('proof and render receipt roll back together and explicit retry safely completes', async () => {
  const state = database(), request = input(); state.failInsert = true;
  await assert.rejects(registerArrangementRender(request), /Synthetic receipt insert failure/);
  assert.equal(state.transactions.at(-1).rolledBack, true); assert.deepEqual(state.data, { receipts: [], proofs: [], links: [], mixes: [] });
  state.failInsert = false; assert.equal((await registerArrangementRender(request)).registered, true);
  assert.equal((await findArrangementRender(request.songId, request.planRevisionId, request.arrangementId)).recordingProtection.status, 'verified');
});

test('historical unprotected exports retain their existing receipts without inventing a protection proof', async () => {
  const state = database(), request = input('historic', false); await registerArrangementRender(request);
  const saved = await findArrangementRender(request.songId, request.planRevisionId, request.arrangementId);
  assert.equal('recordingProtection' in saved, false); assert.equal(state.data.proofs.length, 0);
  state.missingRevision = true; assert.deepEqual(await registerArrangementRender(input('missing')), { missingRevision: true });
  assert.equal(state.data.receipts.length, 1);
});

function headroomDocument(){return {...blankSongPlan(),arrangement:{schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[{tick:0,bpm:100}],meterMap:[{tick:0,numerator:4,denominator:4}],alignmentState:'planned'},tracks:[],clips:[]}};}
test('headroom proof binds actual saved asset hash and rejects an otherwise identical wrong hash',async()=>{
 const request=input('headroom',false);request.headroom={version:'attenuate_only_peak_headroom_v1',outputSha256:'01'.repeat(32),arrangementSha256:sha256Hex(stableJson(headroomDocument().arrangement)),sampleRateHz:request.sampleRateHz,sampleCount:request.sampleCount,inputPeak:.5,outputPeak:.5,appliedGainDb:0,targetPeakDbfs:-1,clippedBeforeEncoding:false,sourceAssetsModified:false,relativeBalancePreserved:true,musicalAcceptance:'unreviewed',preserveExactPcm:true};
 let state=database();assert.equal((await registerArrangementRender(request)).registered,true);assert.equal(state.transactions.at(-1).committed,true);
 state=database();await assert.rejects(registerArrangementRender({...request,headroom:{...request.headroom,outputSha256:'02'.repeat(32)}}),error=>error.code==='arrangement_headroom_receipt_invalid');assert.equal(state.transactions.at(-1).rolledBack,true);assert.equal(state.data.receipts.length,0);
});
