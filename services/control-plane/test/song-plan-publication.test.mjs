import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HttpError, stableJson, stableUuid } from '../src/domain.mjs';
import { blankSongPlan } from '../src/song-plan.mjs';
import { appendSongPlanRevision, getSongPlanPublication, validateSongPlanAssetsInTransaction } from '../src/song-plan-repository.mjs';
import { createSongPlanPublication, songPlanDocumentHash, validateSongPlanPublication } from '../src/song-plan-publication.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {supersedeAppliedProduction} from '../src/production-archive.mjs';
import {productionFixture,operation} from './fixtures/production-fixture.mjs';
import {createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {materializeProductionComposition} from '../src/production-compiler.mjs';

const id = label => stableUuid(`publication-fixture:${label}`);
const songId = id('song'), planId = id('plan'), baseRevisionId = id('base');
const document = () => ({ ...blankSongPlan(), notes: 'Keep the chosen recording and save the new musical direction.' });
const tuple = (overrides = {}) => createSongPlanPublication({ songId, operationId: id('operation'), baseRevisionId,
  candidateManifestHash: songPlanDocumentHash(document()), purpose: 'producer_choices', ...overrides });

// Behavioral transaction model for the real repository writer. Its serialized
// commit/rollback and injected faults are synthetic, not SQL/Blob qualification.
function harness() {
  const first = { PlanId: planId, PlanRevisionId: baseRevisionId, VersionNumber: 1, ParentRevisionId: null,
    SchemaVersion: 1, DocumentJson: stableJson(blankSongPlan()), Origin: 'user_edit', Summary: null,
    RestoreFromRevisionId: null, CreatedAt: new Date('2026-10-07T20:36:29Z') };
  const pool = { state: { current: baseRevisionId, revisions: [first], publications: [] }, queries: [],
    failures: {}, tail: Promise.resolve(), transactions: [], request() { return new Request(this); },
    async query(q, v) { return query(this.state, q, v, false); } };
  const current = state => {
    const revision = state.revisions.find(row => row.PlanRevisionId === state.current);
    const undo = state.revisions.find(row => row.PlanRevisionId === revision.ParentRevisionId);
    return { ...revision, SongId: songId, PlanCreatedAt: first.CreatedAt, PlanUpdatedAt: revision.CreatedAt,
      ...(undo ? { UndoRevisionId: undo.PlanRevisionId, UndoVersionNumber: undo.VersionNumber,
        UndoParentRevisionId: undo.ParentRevisionId, UndoSchemaVersion: undo.SchemaVersion,
        UndoDocumentJson: undo.DocumentJson, UndoOrigin: undo.Origin, UndoSummary: undo.Summary,
        UndoRestoreFromRevisionId: undo.RestoreFromRevisionId, UndoCreatedAt: undo.CreatedAt } : {}) };
  };
  async function query(state, queryText, v, inTransaction) {
    const q = queryText.replace(/\s+/g, ' ').trim(); pool.queries.push({ q, inTransaction });
    if (q.includes('FROM dbo.SongPlanPublications pub')) {
      if (!inTransaction && pool.failures.readback) throw new Error('Simulated SQL readback outage');
      const publication = state.publications.find(row => row.PublicationId === v.publication && (!v.song || row.SongId === v.song));
      const revision = publication && state.revisions.find(row => row.PlanRevisionId === publication.PlanRevisionId);
      return { recordset: publication ? [{ ...revision, ...publication, SchemaVersion: revision?.SchemaVersion }] : [] };
    }
    if (q.startsWith('SELECT pr.PlanRevisionId,pr.PlanId,pr.VersionNumber,pr.DocumentJson,p.SongId')) {
      const restored=v.restoreRevision&&state.revisions.find(row=>row.PlanId===v.plan&&row.PlanRevisionId===v.restoreRevision);
      return {recordset:state.revisions.filter(row=>row.PlanId===v.plan&&row.PlanRevisionId.toLowerCase()===v.archiveRevision.toLowerCase()&&row.VersionNumber<=v.currentVersion&&(!v.restoreRevision||restored&&row.VersionNumber<restored.VersionNumber)).map(row=>({...row,SongId:pool.failures.archiveForeign?id('foreign-song'):songId}))};
    }
    if(q.startsWith('SELECT PlanRevisionId,DocumentJson FROM dbo.PlanRevisions'))return {recordset:state.revisions.filter(row=>row.PlanId===v.plan&&row.PlanRevisionId===v.revision&&row.VersionNumber<v.beforeVersion)};
    if (q.includes('FROM dbo.SongPlans p')) return { recordset: [current(state)] };
    if (q.startsWith('INSERT dbo.PlanRevisions')) {
      if (pool.failures.revisionInsert) throw new Error('Simulated revision insert failure');
      state.revisions.push({ PlanId: v.plan, PlanRevisionId: v.revision, VersionNumber: v.version, ParentRevisionId: v.parent,
        SchemaVersion: v.schemaVersion, DocumentJson: v.document, Origin: v.origin, Summary: v.summary,
        RestoreFromRevisionId: v.restore, CreatedAt: v.now });
    } else if (q.startsWith('UPDATE dbo.SongPlans')) state.current = v.revision;
    else if (q.startsWith('INSERT dbo.SongPlanPublications')) {
      if (pool.failures.publicationInsert) throw new Error('Simulated publication insert failure');
      assert.ok(!state.publications.some(row => row.PublicationId === v.publication));
      state.publications.push({ PublicationId: v.publication, PublicationSchemaVersion: 1, SongId: v.song, PlanId: v.plan,
        OperationId: v.operation, BaseRevisionId: v.base, CandidateManifestHash: v.candidate, Purpose: v.purpose,
        PlanRevisionId: v.revision, DocumentHash: v.documentHash, PublishedAt: v.now });
    } else if (q.includes('FROM dbo.Assets a WITH')) return { recordset: [{ AssetId: v.asset, ContentType: 'text/x-abc', IsLinked: !pool.failures.foreignAsset }] };
    else if (q.includes('FROM dbo.AudioRegions WITH')) return { recordset: pool.failures.context ? [] : [{ RegionId: v.region }] };
    else throw new Error(`Unexpected synthetic query: ${q}`);
    return { recordset: [] };
  }
  class Request {
    constructor(connection) { this.connection = connection; this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    query(q) { return this.connection.query(q, this.values); }
  }
  class Transaction {
    constructor(p) { this.pool = p; p.transactions.push(this); }
    async begin(level) {
      assert.equal(level, 'serializable');
      const prior = this.pool.tail;
      this.pool.tail = new Promise(resolve => { this.release = resolve; });
      await prior; this.state = structuredClone(this.pool.state);
    }
    query(q, v) { return query(this.state, q, v, true); }
    async commit() {
      if (pool.failures.beforeCommit) throw new Error('Simulated precommit failure');
      this.pool.state = this.state; this.committed = true; this.release();
      if (pool.failures.afterCommit) throw new Error('Simulated lost commit acknowledgement');
    }
    async rollback() { if (!this.committed) { this.rolledBack = true; this.release(); } }
  }
  const Sql = { Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' }, UniqueIdentifier: '', Int: '',
    SmallInt: '', MAX: -1, NVarChar: () => '', VarChar: () => '', DateTime2: () => '' };
  const dependencies = { database: fn => fn(pool), Sql };
  const append = (values = {}, options = {}) => appendSongPlanRevision({ songId, baseRevisionId, document: document(),
    origin: 'future_ai_proposal', summary: 'Reviewable musical direction', ...values }, { ...dependencies, publication: tuple(), ...options });
  const read = (publication = tuple()) => getSongPlanPublication({ songId, publication }, dependencies);
  return { pool, append, read, dependencies };
}

test('publication identity binds Song, operation, base, candidate and purpose independently', () => {
  const original = tuple();
  assert.deepEqual(validateSongPlanPublication(original), original);
  assert.deepEqual(tuple({ songId: songId.toUpperCase(), candidateManifestHash: original.candidateManifestHash.toUpperCase() }), original);
  for (const change of [{ songId: id('other-song') }, { operationId: id('other-operation') }, { baseRevisionId: id('other-base') },
    { candidateManifestHash: 'a'.repeat(64) }, { purpose: 'keep_recording' }]) assert.notEqual(tuple(change).publicationId, original.publicationId);
  assert.throws(() => validateSongPlanPublication({ ...original, purpose: 'other' }), { code: 'song_publication_conflict' });
  assert.throws(() => validateSongPlanPublication({ ...original, untrusted: true }), { code: 'invalid_song_publication' });
  assert.throws(() => tuple({ purpose: 'arbitrary purpose with spaces' }), { code: 'invalid_song_publication' });
});

function appliedProductionDocument(){
  const f=productionFixture();f.source.songId=songId;f.source.baseRevisionId=baseRevisionId;f.decision.binding=createProductionBinding(f.source);
  f.decision.operations=[operation('edit_composition',{compositionTargets:['verse-a:entry'],parameters:{schemaVersion:2,baseRevisionId,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]},requiredCapabilities:['canonical_composition']})];
  return structuredClone(materializeProductionComposition({source:f.source,decision:f.decision}).afterDocument);
}

test('applied production ordinary Save archives exact base receipt, inherits it, and Undo restores the applied root',async()=>{
  const h=harness(),applied=appliedProductionDocument();
  let currentPlan=await h.append({document:applied},{publication:null});const appliedRevision=currentPlan.currentRevision;
  const repo={getSong:async()=>({id:songId}),getSongPlan:async()=>currentPlan,appendSongPlanRevision:async input=>{const result=await h.append(input,{publication:null});if(result.currentRevision&&!result.stale)currentPlan=result;return result;}};
  const ownerEvidence={isAttested:async()=>true,attest:async()=>{}},pathname=`/v1/songs/${songId}/plan/revisions`;
  const edited=structuredClone(applied);edited.notes='Keep editing after Apply.';
  const saved=await dispatchSongPlanRoute({method:'POST',pathname,body:{baseRevisionId:appliedRevision.id,document:edited,origin:'user_edit',summary:'Further edit'}},repo,{ownerEvidence});
  assert.equal(saved.status,201);assert.equal(saved.body.plan.currentRevision.document.production,undefined);
  const pointer=saved.body.plan.currentRevision.document.productionArchive;
  assert.deepEqual(pointer,{schemaVersion:1,sourceRevisionId:appliedRevision.id,productionHash:productionHash(applied.production),applicationHash:productionHash(applied.production.application)});
  assert.deepEqual(JSON.parse(h.pool.state.revisions.find(row=>row.PlanRevisionId===appliedRevision.id).DocumentJson),applied);
  const next=structuredClone(currentPlan.currentRevision.document);next.notes='Another ordinary edit.';
  await dispatchSongPlanRoute({method:'POST',pathname,body:{baseRevisionId:currentPlan.currentRevision.id,document:next,origin:'user_edit',summary:'Inherited archive'}},repo,{ownerEvidence});
  assert.deepEqual(currentPlan.currentRevision.document.productionArchive,pointer);
  const restored=await dispatchSongPlanRoute({method:'POST',pathname,body:{baseRevisionId:currentPlan.currentRevision.id,document:applied,origin:'restore',summary:'Undo edits',restoreFromRevisionId:appliedRevision.id}},repo,{ownerEvidence});
  assert.equal(restored.status,201);assert.deepEqual(restored.body.plan.currentRevision.document,applied);
  const historyRead=h.pool.queries.find(item=>item.q.startsWith('SELECT pr.PlanRevisionId,pr.PlanId,pr.VersionNumber,pr.DocumentJson,p.SongId'));
  assert(historyRead.inTransaction);assert.match(historyRead.q,/p.SongId=@song AND p.PlanId=@plan/);assert.match(historyRead.q,/WITH\(UPDLOCK,HOLDLOCK\)/);
});

test('archive pointers reject invented targets, changed hashes, retained active receipts and inherited deletion',async()=>{
  for(const mutation of [
    next=>next.productionArchive.sourceRevisionId=id('unrelated-history'),
    next=>next.productionArchive.productionHash='a'.repeat(64),
    next=>next.productionArchive.applicationHash='b'.repeat(64),
    (next,applied)=>next.production=structuredClone(applied.production),
    next=>next.productionArchive.historical=true
  ]){
    const h=harness(),applied=appliedProductionDocument(),saved=await h.append({document:applied},{publication:null});
    const next=structuredClone(applied);next.notes='Edit';supersedeAppliedProduction(applied,next,{baseRevisionId:saved.currentRevision.id});mutation(next,applied);
    await assert.rejects(h.append({baseRevisionId:saved.currentRevision.id,document:next},{publication:null}),error=>error.code==='production_archive_changed');assert.equal(h.pool.state.revisions.length,2);
  }
  const h=harness(),applied=appliedProductionDocument(),saved=await h.append({document:applied},{publication:null});
  const next=structuredClone(applied);next.notes='Edit';supersedeAppliedProduction(applied,next,{baseRevisionId:saved.currentRevision.id});
  const archived=await h.append({baseRevisionId:saved.currentRevision.id,document:next},{publication:null});delete next.productionArchive;
  await assert.rejects(h.append({baseRevisionId:archived.currentRevision.id,document:next},{publication:null}),error=>error.code==='production_archive_changed');
});

test('historical source same-Song and full receipt validation cannot be bypassed with matching forged hashes',async()=>{
  for(const kind of ['foreign','invalid-receipt']){
    const h=harness(),applied=appliedProductionDocument(),saved=await h.append({document:applied},{publication:null});
    if(kind==='foreign')h.pool.failures.archiveForeign=true;
    else{applied.production.application.afterCompositionHash='c'.repeat(64);h.pool.state.revisions.find(row=>row.PlanRevisionId===saved.currentRevision.id).DocumentJson=stableJson(applied);}
    const next=structuredClone(applied);next.notes='Edit';supersedeAppliedProduction(applied,next,{baseRevisionId:saved.currentRevision.id});
    await assert.rejects(h.append({baseRevisionId:saved.currentRevision.id,document:next},{publication:null}),error=>['production_archive_changed','invalid_production_decision'].includes(error.code));assert.equal(h.pool.state.revisions.length,2);
  }
});

test('restore must match its exact immutable document before accepting a historical archive pointer',async()=>{
  const h=harness(),applied=appliedProductionDocument(),saved=await h.append({document:applied},{publication:null});
  const archived=structuredClone(applied);archived.notes='First';supersedeAppliedProduction(applied,archived,{baseRevisionId:saved.currentRevision.id});
  const first=await h.append({baseRevisionId:saved.currentRevision.id,document:archived},{publication:null});
  const later=await h.append({baseRevisionId:first.currentRevision.id,document:{...archived,notes:'Later'}},{publication:null});
  const forged={...archived,notes:'Not the historical document'};
  assert.equal((await h.append({baseRevisionId:later.currentRevision.id,document:forged,origin:'restore',restoreFromRevisionId:first.currentRevision.id},{publication:null})).restoreDocumentMismatch,true);
  const restored=await h.append({baseRevisionId:later.currentRevision.id,document:archived,origin:'restore',restoreFromRevisionId:first.currentRevision.id},{publication:null});
  assert.deepEqual(restored.currentRevision.document.productionArchive,archived.productionArchive);
});

test('new publication commits receipt, revision and pointer together and reads back exact data', async () => {
  const h = harness(), result = await h.append();
  assert.equal(result.publication.status, 'saved'); assert.equal(result.reused, false);
  assert.equal(result.publication.planRevisionId, result.publishedRevision.id);
  assert.equal(result.currentRevision.id, result.publishedRevision.id);
  assert.equal(result.publication.documentHash, songPlanDocumentHash(document()));
  assert.equal(h.pool.state.revisions.length, 2); assert.equal(h.pool.state.publications.length, 1);
  assert.deepEqual((await h.read()).publishedRevision, result.publishedRevision);
  assert.match(h.pool.queries[0].q, /SongPlanPublications pub WITH \(UPDLOCK,HOLDLOCK\)/);
  assert.equal(h.pool.queries[0].inTransaction, true);
});

test('retry observes the original publication before stale base or fresh cancellation checks, even after later edit', async () => {
  const h = harness(), original = await h.append();
  const edited = await h.append({ baseRevisionId: original.publishedRevision.id, document: { ...document(), notes: 'Later owner edit' } }, { publication: null });
  let checks = 0;
  const recovered = await h.append({}, { beforeWrite: () => { checks++; throw new Error('Expired worker cannot write'); } });
  assert.equal(recovered.reused, true); assert.equal(checks, 0);
  assert.equal(recovered.publishedRevision.id, original.publishedRevision.id);
  assert.equal(recovered.currentRevision.id, edited.currentRevision.id);
  assert.equal(h.pool.state.revisions.length, 3);
});

test('same tuple cannot replace its exact document or lie about its candidate binding', async () => {
  const h = harness(); await h.append();
  await assert.rejects(h.append({ document: { ...document(), notes: 'Different candidate' } }), { code: 'song_publication_conflict' });
  const row = h.pool.state.publications[0]; row.CandidateManifestHash = 'b'.repeat(64);
  await assert.rejects(h.read(), { code: 'song_publication_conflict' });
  assert.equal(h.pool.state.revisions.length, 2);
});

test('lost commit acknowledgement recovers by publication without a second revision', async () => {
  const h = harness(); h.pool.failures.afterCommit = true;
  const result = await h.append();
  assert.equal(result.publication.status, 'saved'); assert.equal(result.reused, true);
  assert.equal(h.pool.state.revisions.length, 2); assert.equal(h.pool.state.publications.length, 1);
});

test('readback failure stays pending; later recovery finds original revision with no force-rebase', async () => {
  const h = harness(); h.pool.failures.readback = true;
  await assert.rejects(h.append(), error => error.code === 'song_publication_readback_pending'
    && error.details.publicationId === tuple().publicationId && error.details.outcome === 'unknown');
  assert.equal(h.pool.state.revisions.length, 2);
  h.pool.failures.readback = false;
  const recovered = await h.append();
  assert.equal(recovered.reused, true); assert.equal(h.pool.state.revisions.length, 2);
});

test('combined commit acknowledgement and readback loss never returns a saved claim', async () => {
  const h = harness(); h.pool.failures.afterCommit = true; h.pool.failures.readback = true;
  await assert.rejects(h.append(), { code: 'song_publication_readback_pending' });
  assert.equal(h.pool.state.publications.length, 1);
});

test('lookup distinguishes confirmed absence from outage and corrupt exact revision', async () => {
  const h = harness(); assert.equal(await h.read(), null);
  h.pool.failures.readback = true; await assert.rejects(h.read(), /SQL readback outage/);
  h.pool.failures.readback = false; const result = await h.append();
  h.pool.state.revisions.find(row => row.PlanRevisionId === result.publishedRevision.id).DocumentJson = stableJson(blankSongPlan());
  await assert.rejects(h.read(), { code: 'song_publication_integrity_failed' });
});

test('transaction failure at each write rolls back the receipt, revision and current root', async () => {
  for (const failure of ['revisionInsert', 'publicationInsert', 'beforeCommit']) {
    const h = harness(); h.pool.failures[failure] = true;
    await assert.rejects(h.append(), /Simulated/);
    assert.equal(h.pool.state.current, baseRevisionId); assert.equal(h.pool.state.revisions.length, 1);
    assert.equal(await h.read(), null);
    h.pool.failures[failure] = false;
    assert.equal((await h.append()).publication.status, 'saved'); assert.equal(h.pool.state.revisions.length, 2);
  }
});

test('concurrent same-publication recovery commits exactly one successor in the transaction model', async () => {
  const h = harness(), outcomes = await Promise.all([h.append(), h.append(), h.append()]);
  assert.equal(new Set(outcomes.map(result => result.publishedRevision.id)).size, 1);
  assert.equal(outcomes.filter(result => !result.reused).length, 1);
  assert.equal(h.pool.state.publications.length, 1); assert.equal(h.pool.state.revisions.length, 2);
});

test('concurrent distinct Keeps on one original base retain a stale loser with no implicit rebase', async () => {
  const h = harness();
  const outcomes = await Promise.all([h.append(), h.append({}, { publication: tuple({ operationId: id('sibling') }) })]);
  assert.equal(outcomes.filter(result => result.publication?.status === 'saved').length, 1);
  assert.equal(outcomes.filter(result => result.stale).length, 1);
  assert.equal(h.pool.state.publications.length, 1); assert.equal(h.pool.state.revisions.length, 2);
});

test('foreign asset, invalid context and before-write source or cancellation guards leave accepted state unchanged', async () => {
  for (const kind of ['asset', 'context', 'source', 'cancel', 'lease']) {
    const h = harness(), next = document();
    if (kind === 'asset') { next.sectionDefinitions = [{ abc: { assetId: id('foreign-asset') } }]; h.pool.failures.foreignAsset = true; }
    if (kind === 'context') { next.inspirations = [{ audioRegionId: id('bad-region'), role: 'groove' }]; h.pool.failures.context = true; }
    const beforeWrite = () => { if (['source', 'cancel', 'lease'].includes(kind)) throw new HttpError(409, `changed_${kind}`, 'Synthetic immutable guard rejected publication'); };
    if (['asset', 'context'].includes(kind)) {
      const result = await h.append({ document: next }, { beforeWrite });
      assert.ok(result.invalidPlanAsset || result.invalidPlanContext);
    } else await assert.rejects(h.append({}, { beforeWrite }), { code: `changed_${kind}` });
    assert.equal(h.pool.state.current, baseRevisionId); assert.equal(h.pool.state.publications.length, 0);
    assert.equal(h.pool.state.revisions.length, 1);
  }
});

test('admission cannot mutate candidate bytes after publication hashing', async () => {
  const h = harness();
  await assert.rejects(h.append({}, { beforeWrite: ({ document: candidate }) => { candidate.notes = 'Changed while yielded'; } }), { code: 'song_publication_conflict' });
  assert.equal(h.pool.state.revisions.length, 1);
  await assert.rejects(h.append({}, { publication: null, beforeWrite: ({ document: candidate }) => { candidate.notes = 'Changed after guards'; } }), { code: 'song_revision_candidate_changed' });
  assert.equal(h.pool.state.revisions.length, 1);
});

test('source manifest ownership and exact decoded identity are revalidated for used and omitted originals', async () => {
  const selection = { id: id('selection'), asset: { assetId: id('source'), sha256: 'a'.repeat(64),
    decoded: { frameCount: 48000, sampleRateHz: 48000, channels: 2 } }, range: { startFrame: 100, endFrame: 40000 },
    preparation: { policy: 'original', version: '1' }, intendedRole: 'Recorded guitar', requestedPreservation: 'original_asset',
    disposition: { kind: 'use', purpose: 'literal_placement', reason: 'Retain the chosen recorded gesture' } };
  const baseRow = { selectionId: selection.id, AssetId: selection.asset.assetId, AssetSha256: selection.asset.sha256.toUpperCase(),
    IsLinked: true, ContentType: 'audio/wav', DecodedSampleCount: 48000, DecodedSampleRateHz: 48000, DecodedChannels: 2 };
  for (const kind of ['use', 'omit']) for (const [patch, reason] of [
    [{}, null], [{ AssetId: null }, 'asset_not_found'], [{ IsLinked: false }, 'asset_not_linked_to_song'],
    [{ AssetSha256: 'b'.repeat(64) }, 'asset_sha256_changed'], [{ ContentType: 'text/plain' }, 'asset_not_audio_content'],
    [{ DecodedSampleCount: 47999 }, 'decoded_identity_changed_or_unavailable'], [{ DecodedSampleRateHz: null }, 'decoded_identity_changed_or_unavailable'],
    [{ DecodedChannels: 1 }, 'decoded_identity_changed_or_unavailable']
  ]) {
    class Request {
      input() { return this; }
      async query(q) { assert.match(q, /WITH \(UPDLOCK,HOLDLOCK\)/); return { recordset: [{ ...baseRow, ...patch }] }; }
    }
    const next = { ...blankSongPlan(), sourceSelectionManifest: { schemaVersion: 1,
      selections: [{ ...selection, disposition: { ...selection.disposition, kind } }] } };
    const result = await validateSongPlanAssetsInTransaction({ tx: {}, songId, document: next, RequestClass: Request });
    assert.equal(result?.reason ?? null, reason);
  }
});

test('cancellation winner is immutable; an already committed publication is observed without reacquiring admission', async () => {
  const h = harness(); let winner = 'cancel';
  const beforeWrite = () => { if (winner === 'cancel') throw new HttpError(409, 'cancelled', 'Immutable cancellation won'); winner ||= 'apply'; };
  await assert.rejects(h.append({}, { beforeWrite }), { code: 'cancelled' });
  assert.equal(winner, 'cancel'); assert.equal(h.pool.state.revisions.length, 1);
  const other = harness(); let applyWinner = null;
  await other.append({}, { beforeWrite: () => { applyWinner ||= 'apply'; } });
  assert.equal(applyWinner, 'apply');
  const result = await other.append({}, { beforeWrite: () => { throw new Error('Must not reopen immutable arbitration'); } });
  assert.equal(result.reused, true); assert.equal(other.pool.state.revisions.length, 2);
});

test('additive migration binds immutable same-Song/same-Plan tuple and committed revision', async () => {
  const sql = await readFile(new URL('../sql/017_song_plan_publications.sql', import.meta.url), 'utf8');
  assert.match(sql, /UNIQUE \(SongId,OperationId,BaseRevisionId,CandidateManifestHash,Purpose\)/);
  assert.match(sql, /FOREIGN KEY \(PlanId,SongId\) REFERENCES dbo.SongPlans\(PlanId,SongId\)/);
  assert.match(sql, /FOREIGN KEY \(PlanId,BaseRevisionId\) REFERENCES dbo.PlanRevisions/);
  assert.match(sql, /FOREIGN KEY \(PlanId,PlanRevisionId\) REFERENCES dbo.PlanRevisions/);
  assert.match(sql, /INSTEAD OF UPDATE, DELETE/);
});
