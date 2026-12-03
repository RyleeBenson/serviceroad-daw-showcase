import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { stableJson, stableUuid, sha256Hex } from '../src/domain.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { dispatchSongPlanRoute } from '../src/song-plan-api.mjs';
import { rationalFixture } from './fixtures/rational-commit-fixture.mjs';

// The real route, validators, revision repository, and JSON row mapping run here.
// Only sql.mjs is replaced, before importing the repository. The in-memory SQL
// seam models persisted rows and transactions; it does not execute T-SQL or
// establish Azure SQL locking, durability, browser, Blob, or provider acceptance.
// In particular, nested source validation and GET must never reach live withDb.
const seamKey = Symbol.for('service-road:arrangement-plan-revision:offline-sql');
const sqlUrl = new URL('../src/sql.mjs', import.meta.url).href;
const seamSource = `
  const seam = globalThis[Symbol.for('service-road:arrangement-plan-revision:offline-sql')];
  export const sql = seam.Sql;
  export const withDb = operation => {
    if (!seam.active) throw new Error('No offline arrangement database selected');
    return operation(seam.active.pool, sql);
  };
  export const timedQuery = (request, statement) => request.query(statement);
`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (resolved.url === sqlUrl) return { url: `data:text/javascript,${encodeURIComponent(seamSource)}`, shortCircuit: true };
    return resolved;
  }
});

class Request {
  constructor(connection) { this.connection = connection; this.inputs = {}; }
  input(name, _type, value) { this.inputs[name] = value; return this; }
  query(statement) { return this.connection.query(statement, this.inputs); }
}
class Transaction {
  constructor(pool) { this.pool = pool; }
  async begin(level) {
    assert.equal(level, 'SERIALIZABLE');
    this.snapshot = structuredClone(this.pool.state.stored);
    this.pool.state.transactions.push(this);
  }
  query(statement, inputs) { return this.pool.query(statement, inputs); }
  async commit() { this.committed = true; }
  async rollback() { this.pool.state.stored = this.snapshot; this.rolledBack = true; }
}
const Sql = {
  Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
  UniqueIdentifier: 'uuid', Int: 'int', SmallInt: 'smallint', MAX: -1,
  NVarChar: size => `nvarchar(${size})`, VarChar: size => `varchar(${size})`, DateTime2: size => `datetime2(${size})`
};
const seam = { Sql, active: null };
globalThis[seamKey] = seam;
const { appendSongPlanRevision, getSongPlan } = await import('../src/song-plan-repository.mjs');
after(() => { hooks.deregister(); delete globalThis[seamKey]; });

const id = name => stableUuid(`arrangement-plan-revision:${name}`);
const ids = Object.fromEntries(['song', 'foreignSong', 'plan', 'foreignPlan', 'revision', 'reviewedRevision', 'asset', 'track', 'clip', 'arrangement', 'reference'].map(name => [name, id(name)]));
const beat = (n, d = 1) => ({ n, d });
const createdAt = new Date('2026-10-01T00:00:00.000Z');

function composedDocument() {
  const fixture = rationalFixture();
  fixture.planDocument = {
    schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: 'Retain the complete reviewed score.',
    musicalPlan: {
      ...fixture.planDocument.musicalPlan, schemaVersion: 1, vocalTreatment: 'One supplied vocal phrase.',
      referenceUses: [{ referenceId: ids.reference, role: 'Exact opening notes', exact: true, placements: [{
        occurrenceId: 'verse-a', partId: 'guitar', sourceStartBeat: beat(0), sourceEndBeat: beat(1), startBeat: beat(0)
      }] }],
      protectedMaterial: [{ referenceId: ids.reference, description: 'Keep the opening triplet exact.' }]
    }
  };
  fixture.planDocument.musicalPlan.occurrences.at(-1).transitionIntent = 'Stop after the held chord.';
  fixture.planRevisionId = ids.reviewedRevision;
  fixture.planSha256 = sha256Hex(stableJson(fixture.planDocument));
  for (const unit of fixture.units) {
    unit.planRevisionId = fixture.planRevisionId;
    unit.planSha256 = fixture.planSha256;
  }
  const composition = assembleCompositionV3({ ...fixture, title: 'Arrangement preservation fixture' });
  return validateSongPlanDocument({ ...fixture.planDocument, schemaVersion: 2, composition });
}

function arrangement() {
  return {
    schemaVersion: 1, id: ids.arrangement, renderSampleRateHz: 48000,
    grid: {
      sourceCompositionRevisionId: ids.revision, ticksPerQuarter: 960,
      tempoMap: [{ tick: 0, bpm: 120 }, { tick: 3840, bpm: 90 }],
      meterMap: [{ tick: 0, numerator: 4, denominator: 4 }, { tick: 3840, numerator: 3, denominator: 4 }],
      alignmentState: 'planned'
    },
    tracks: [{ id: ids.track, name: 'Saved sample', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [{
      id: ids.clip, trackId: ids.track,
      source: { assetId: ids.asset, sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 48000 },
      timelineStartFrame: 96000, playbackRate: 1, muted: false, gainDb: -3, pan: 0,
      fadeInFrames: 240, fadeOutFrames: 480, locks: []
    }]
  };
}

function revision(document, revisionId = ids.revision, version = 1, parent = null) {
  return {
    PlanId: ids.plan, PlanRevisionId: revisionId, VersionNumber: version, ParentRevisionId: parent,
    SchemaVersion: document.schemaVersion, DocumentJson: stableJson(document), Origin: 'user_edit',
    Summary: 'Saved full composition', RestoreFromRevisionId: null, CreatedAt: createdAt
  };
}

function makeDatabase(document = composedDocument()) {
  const state = {
    stored: { currentRevisionId: ids.revision, updatedAt: createdAt, revisions: [revision(document)] },
    transactions: [], statements: [],
    assets: [{ AssetId: ids.asset, SongId: ids.song, ContentType: 'audio/wav', AssetSha256: 'a'.repeat(64),
      SongAudioRole: 'source', DecodedSampleRateHz: 48000, DecodedSampleCount: 48000,
      TakeReferenceValid: true, AudioRegionReferenceValid: true, FlipCandidateReferenceValid: true, PreviewCandidateReferenceValid: true }],
    references: [{ ReferenceId: ids.reference, SnapshotJson: stableJson({
      kind: 'confirmed_transcription', reviewState: 'confirmed', symbolic: { events: [48, 50, 52].map((midi, index) => ({
        kind: 'note', midi, startBeat: beat(index, 3), durationBeats: beat(1, 3)
      })) }
    }) }]
  };
  const pool = {
    state,
    request() { return new Request(this); },
    async query(statement, inputs = {}) {
      const query = statement.replace(/\s+/g, ' ').trim();
      state.statements.push({ query, inputs: structuredClone(inputs) });
      const rows = recordset => ({ recordset: structuredClone(recordset) });
      if (query.startsWith('SELECT p.PlanId,p.SongId')) {
        assert.match(query, /WHERE p\.SongId=@song/);
        if (inputs.song !== ids.song) return rows([]);
        const current = state.stored.revisions.find(row => row.PlanRevisionId === state.stored.currentRevisionId);
        const previous = state.stored.revisions.find(row => row.PlanId === ids.plan && row.PlanRevisionId === current.ParentRevisionId);
        const undo = previous ? Object.fromEntries(['VersionNumber', 'ParentRevisionId', 'SchemaVersion', 'DocumentJson', 'Origin', 'Summary', 'RestoreFromRevisionId', 'CreatedAt'].map(key => [`Undo${key}`, previous[key]])) : {};
        return rows([{ ...current, SongId: ids.song, PlanCreatedAt: createdAt, PlanUpdatedAt: state.stored.updatedAt,
          ...undo, UndoRevisionId: previous?.PlanRevisionId ?? null }]);
      }
      if (query.startsWith('SELECT ReferenceId,SnapshotJson')) {
        assert.match(query, /WHERE SongId=@song AND ReferenceId IN/);
        return rows(inputs.song === ids.song ? state.references.filter(row => JSON.parse(inputs.ids).includes(row.ReferenceId)) : []);
      }
      if (query.startsWith('WITH Clips AS')) {
        assert.match(query, /sa\.AssetId=c\.sourceAssetId AND sa\.SongId=@song/);
        assert.match(query, /saa\.AssetId=c\.sourceAssetId AND saa\.SongId=@song/);
        assert.match(query, /WITH \(UPDLOCK,HOLDLOCK\)/);
        return rows(JSON.parse(inputs.clips).map(clip => {
          const asset = state.assets.find(row => row.AssetId === clip.source.assetId);
          return {
            ...asset, IsLinked: asset?.SongId === inputs.song,
            sourceAssetId: clip.source.assetId, sourceSha256: clip.source.sha256,
            sourceSampleRateHz: clip.source.sampleRateHz, startSample: clip.source.startSample, endSample: clip.source.endSample,
            trackKind: clip.trackKind
          };
        }));
      }
      if (query.startsWith('SELECT pr.SchemaVersion,pr.DocumentJson')) {
        assert.match(query, /JOIN dbo\.SongPlans p WITH \(UPDLOCK,HOLDLOCK\) ON p\.PlanId=pr\.PlanId/);
        assert.match(query, /WHERE p\.SongId=@song AND pr\.PlanRevisionId=@revision/);
        return rows(inputs.song === ids.song ? state.stored.revisions.filter(row => row.PlanId === ids.plan && row.PlanRevisionId === inputs.revision) : []);
      }
      if (query.startsWith('SELECT PlanRevisionId,DocumentJson')) {
        assert.match(query, /WHERE PlanId=@plan AND PlanRevisionId=@revision AND VersionNumber<@beforeVersion/);
        return rows(state.stored.revisions.filter(row => row.PlanId === inputs.plan && row.PlanRevisionId === inputs.revision && row.VersionNumber < inputs.beforeVersion));
      }
      if (query.startsWith('INSERT dbo.PlanRevisions')) {
        state.stored.revisions.push({
          PlanId: inputs.plan, PlanRevisionId: inputs.revision, VersionNumber: inputs.version, ParentRevisionId: inputs.parent,
          SchemaVersion: inputs.schemaVersion, DocumentJson: inputs.document, Origin: inputs.origin,
          Summary: inputs.summary, RestoreFromRevisionId: inputs.restore, CreatedAt: inputs.now
        });
        return rows([]);
      }
      if (query.startsWith('UPDATE dbo.SongPlans SET CurrentRevisionId')) {
        assert.equal(inputs.plan, ids.plan);
        state.stored.currentRevisionId = inputs.revision;
        state.stored.updatedAt = inputs.now;
        return rows([]);
      }
      throw new Error(`Unexpected SQL in offline arrangement revision test: ${query}`);
    }
  };
  const fake = { state, pool };
  seam.active = fake;
  return fake;
}

const repository = { getSong: async songId => songId === ids.song ? { id: songId } : null, getSongPlan, appendSongPlanRevision };
const reopen = async () => (await dispatchSongPlanRoute({ method: 'GET', pathname: `/v1/songs/${ids.song}/plan` }, repository)).body.plan;
const save = async (document, baseRevisionId = ids.revision, extra = {}) => dispatchSongPlanRoute({
  method: 'POST', pathname: `/v1/songs/${ids.song}/plan/revisions`,
  // Match the request/response object separation at the HTTP JSON boundary.
  body: JSON.parse(JSON.stringify({ baseRevisionId, document, origin: 'user_edit', summary: 'Save arrangement', ...extra }))
}, repository);
function assertMusicPreserved(document, original) {
  assert.deepEqual(document.composition, original.composition);
  assert.deepEqual(document.musicalPlan, original.musicalPlan);
  assert.equal(sha256Hex(stableJson(document.composition)), sha256Hex(stableJson(original.composition)));
}
async function assertRejectedWithoutWrite(fake, operation, code, reason, status = 400) {
  const before = structuredClone(fake.state.stored);
  const start = fake.state.statements.length;
  await assert.rejects(operation, error => {
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    if (reason) assert.equal(error.details.reason, reason);
    return true;
  });
  assert.deepEqual(fake.state.stored, before);
  assert.equal(fake.state.statements.slice(start).some(({ query }) => /^(INSERT|UPDATE) /.test(query)), false);
}

test('real Plan save, GET reopen, and explicit Undo preserve the complete v3 composition and musicalPlan', async () => {
  const original = composedDocument();
  const fake = makeDatabase(original);
  const beforeBytes = fake.state.stored.revisions[0].DocumentJson;
  const candidate = { ...structuredClone(original), arrangement: arrangement() };
  const saved = (await save(candidate)).body.plan;
  assert.equal(saved.currentRevision.revisionNumber, 2);
  assert.equal(saved.currentRevision.parentRevisionId, ids.revision);
  assertMusicPreserved(saved.currentRevision.document, original);
  assert.deepEqual(saved.undoTarget.document, original);
  assert.equal(fake.state.transactions.at(-1).committed, true);
  assert.match(fake.state.statements.find(({ query }) => query.startsWith('SELECT p.PlanId') && query.includes('WITH (UPDLOCK,HOLDLOCK)'))?.query ?? '', /FROM dbo\.SongPlans p WITH \(UPDLOCK,HOLDLOCK\)/);

  // Reopen through getSongPlan's actual SQL row decoder, not the save response.
  saved.currentRevision.document.composition.title = 'Caller changed response only';
  const reopened = await reopen();
  assert.deepEqual(reopened.currentRevision.document, candidate);
  assert.deepEqual(reopened.undoTarget.document, original);
  assertMusicPreserved(reopened.currentRevision.document, original);
  assert.equal(fake.state.stored.revisions[0].DocumentJson, beforeBytes);

  const restored = (await save(reopened.undoTarget.document, reopened.currentRevision.id, {
    origin: 'restore', restoreFromRevisionId: reopened.undoTarget.id, summary: 'Undo arrangement'
  })).body.plan;
  assert.equal(restored.currentRevision.revisionNumber, 3);
  assert.equal(restored.currentRevision.parentRevisionId, reopened.currentRevision.id);
  assert.equal(restored.currentRevision.restoreFromRevisionId, ids.revision);
  assert.equal(restored.currentRevision.origin, 'restore');
  assert.deepEqual(restored.currentRevision.document, original);
  assertMusicPreserved(restored.currentRevision.document, original);
  const reopenedRestore = await reopen();
  assert.deepEqual(reopenedRestore.currentRevision.document, original);
  assert.deepEqual(reopenedRestore.undoTarget.document, candidate);
  assert.equal(fake.state.stored.revisions.length, 3, 'Undo appends history rather than deleting it');
  assert.equal(fake.state.stored.revisions[0].DocumentJson, beforeBytes);
});

test('a stale arrangement save returns the current complete revision without writing', async () => {
  const original = composedDocument();
  const fake = makeDatabase(original);
  const saved = (await save({ ...structuredClone(original), arrangement: arrangement() })).body.plan;
  await assertRejectedWithoutWrite(fake, save({ ...structuredClone(original), arrangement: arrangement() }), 'stale_plan_revision', null, 409);
  assert.equal((await reopen()).currentRevision.id, saved.currentRevision.id);
  assertMusicPreserved((await reopen()).currentRevision.document, original);
});

for (const [name, mutate, reason] of [
  ['foreign Song asset', fake => { fake.state.assets[0].SongId = ids.foreignSong; }, 'asset_not_linked_to_song'],
  ['missing asset', fake => { fake.state.assets = []; }, 'asset_not_found'],
  ['changed source hash', fake => { fake.state.assets[0].AssetSha256 = 'b'.repeat(64); }, 'asset_sha256_changed'],
  ['unavailable decoded count', fake => { fake.state.assets[0].DecodedSampleCount = null; }, 'decoded_sample_count_unavailable'],
  ['different decoded rate', fake => { fake.state.assets[0].DecodedSampleRateHz = 44100; }, 'decoded_sample_rate_mismatch'],
  ['out-of-bounds source end', fake => { fake.state.assets[0].DecodedSampleCount = 47999; }, 'source_range_out_of_bounds']
]) {
  test(`arrangement revision rejects ${name} before persistence`, async () => {
    const original = composedDocument();
    const fake = makeDatabase(original);
    mutate(fake);
    await assertRejectedWithoutWrite(fake, save({ ...original, arrangement: arrangement() }), 'invalid_plan_arrangement_source', reason);
    assert.equal(fake.state.transactions.at(-1).rolledBack, true);
  });
}

for (const [name, source, reason] of [
  ['missing revision', null, 'composition_revision_not_in_song'],
  ['another Song revision', { foreign: true }, 'composition_revision_not_in_song'],
  ['a revision without composition', { blank: true }, 'composition_not_found_in_revision']
]) {
  test(`arrangement grid rejects ${name} before persistence`, async () => {
    const original = composedDocument();
    const fake = makeDatabase(original);
    const sourceId = id(`source:${name}`);
    if (source) {
      const row = revision(source.blank ? { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' } : original, sourceId);
      if (source.foreign) row.PlanId = ids.foreignPlan;
      fake.state.stored.revisions.push(row);
    }
    const candidate = { ...original, arrangement: arrangement() };
    candidate.arrangement.grid.sourceCompositionRevisionId = sourceId;
    await assertRejectedWithoutWrite(fake, save(candidate), 'invalid_plan_arrangement_reference', reason);
  });
}

for (const [name, mutate] of [
  ['locked clip position', doc => { doc.arrangement.clips[0].timelineStartFrame += 48000; }],
  ['locked track gain', doc => { doc.arrangement.tracks[0].gainDb = -12; }],
  ['removal of the locked arrangement', doc => { delete doc.arrangement; }]
]) {
  test(`full Plan saves cannot bypass ${name}`, async () => {
    const original = { ...composedDocument(), arrangement: arrangement() };
    original.arrangement.clips[0].locks = ['timelineStartFrame'];
    original.arrangement.tracks[0].locks = ['gainDb'];
    const fake = makeDatabase(original);
    const candidate = structuredClone(original);
    mutate(candidate);
    await assertRejectedWithoutWrite(fake, save(candidate), 'arrangement_lock_violation', null, 409);
    assert.equal(fake.state.transactions.at(-1).rolledBack, true);
  });
}

test('explicit Undo may restore the exact unlocked historical document while preserving full composition', async () => {
  const original = { ...composedDocument(), arrangement: arrangement() };
  const fake = makeDatabase(original);
  const locked = structuredClone(original);
  locked.arrangement.clips[0].timelineStartFrame += 48000;
  locked.arrangement.clips[0].locks = ['timelineStartFrame'];
  const saved = (await save(locked)).body.plan;
  const restored = (await save(original, saved.currentRevision.id, { origin: 'restore', restoreFromRevisionId: ids.revision })).body.plan;
  assert.deepEqual(restored.currentRevision.document, original);
  assertMusicPreserved((await reopen()).currentRevision.document, original);
  assert.equal(fake.state.stored.revisions.length, 3);
});

test('Undo rejects a changed historical document and a target outside this Plan', async () => {
  const original = composedDocument();
  const fake = makeDatabase(original);
  const saved = (await save({ ...structuredClone(original), arrangement: arrangement() })).body.plan;
  const changed = structuredClone(original);
  changed.notes += ' Tampered restore';
  await assertRejectedWithoutWrite(fake, save(changed, saved.currentRevision.id, { origin: 'restore', restoreFromRevisionId: ids.revision }), 'restore_document_mismatch');
  const foreign = revision(original, id('foreign-restore'));
  foreign.PlanId = ids.foreignPlan;
  fake.state.stored.revisions.push(foreign);
  await assertRejectedWithoutWrite(fake, save(original, saved.currentRevision.id, { origin: 'restore', restoreFromRevisionId: foreign.PlanRevisionId }), 'invalid_restore_target');
  await assertRejectedWithoutWrite(fake, save(saved.currentRevision.document, saved.currentRevision.id, { origin: 'restore', restoreFromRevisionId: saved.currentRevision.id }), 'invalid_restore_target');
});

test('Undo still applies saved arrangement source gates before restoring history', async () => {
  const original = { ...composedDocument(), arrangement: arrangement() };
  const fake = makeDatabase(original);
  const changed = structuredClone(original);
  changed.arrangement.clips[0].muted = true;
  const saved = (await save(changed)).body.plan;
  fake.state.assets[0].AssetSha256 = 'c'.repeat(64);
  await assertRejectedWithoutWrite(fake, save(original, saved.currentRevision.id, { origin: 'restore', restoreFromRevisionId: ids.revision }), 'invalid_plan_arrangement_source', 'asset_sha256_changed');
});

test('arrangement save preserves and rechecks the composition exact-source lock', async () => {
  const original = composedDocument();
  const fake = makeDatabase(original);
  const snapshot = JSON.parse(fake.state.references[0].SnapshotJson);
  snapshot.symbolic.events[0].midi = 49;
  fake.state.references[0].SnapshotJson = stableJson(snapshot);
  await assertRejectedWithoutWrite(fake, save({ ...original, arrangement: arrangement() }), 'composition_source_changed', null, 409);
});

test('direct revision route protects groove and requires an unlock revision before edits', async()=>{
 const original=composedDocument();
 original.compositionConstraints=[{occurrenceId:'verse-a',partId:'guitar',state:'hard_lock',allowedChanges:[]}];
 const fake=makeDatabase(original);
 const edited=structuredClone(original);edited.composition.grooveMap[0].longShortRatio=beat(3);
 await assertRejectedWithoutWrite(fake,save(edited),'composition_locked',null,409);
 const combined=structuredClone(edited);combined.compositionConstraints=[];
 await assertRejectedWithoutWrite(fake,save(combined),'composition_locked',null,409);
 const unlock=structuredClone(original);unlock.compositionConstraints=[];
 const saved=(await save(unlock)).body.plan;
 const next=structuredClone(saved.currentRevision.document);next.composition.grooveMap[0].longShortRatio=beat(3);
 const result=(await save(next,saved.currentRevision.id)).body.plan;
 assert.equal(result.currentRevision.document.composition.grooveMap[0].longShortRatio.n,3);
});

test('direct revision route preserves optional timing basis on save and reopen',async()=>{
 const original=composedDocument();const fake=makeDatabase(original);
 const next=structuredClone(original);next.compositionConstraints=[{occurrenceId:'refrain-b',partId:'guitar',state:'hard_lock',allowedChanges:[],timingBasis:'rendered_time'}];
 await save(next);
 assert.deepEqual((await reopen()).currentRevision.document.compositionConstraints,next.compositionConstraints);
 assert.equal(fake.state.transactions.at(-1).committed,true);
});

test('actual revision route distinguishes earlier-tempo shifts from legacy musical beat locks',async()=>{
 for(const timingBasis of ['beat_relative','rendered_time']){
  const original=composedDocument();original.compositionConstraints=[{occurrenceId:'refrain-b',partId:'guitar',state:'hard_lock',allowedChanges:[],timingBasis}];
  const fake=makeDatabase(original),next=structuredClone(original);next.composition.tempoMap[0].bpm=60;
  next.musicalPlan.tempoMap[0].bpm=60;next.musicalPlan.durationSeconds=6;
  next.composition.provenance.approvedPlanDocument.musicalPlan.tempoMap[0].bpm=60;next.composition.provenance.approvedPlanDocument.musicalPlan.durationSeconds=6;
  next.composition.sourceIntegrity.canonicalDocumentSha256=sha256Hex(stableJson(next.composition.provenance.approvedPlanDocument));
  next.composition.durationSeconds=beat(6);
  if(timingBasis==='rendered_time')await assertRejectedWithoutWrite(fake,save(next),'composition_locked',null,409);
  else assert.equal((await save(next)).body.plan.currentRevision.document.composition.tempoMap[0].bpm,60);
 }
});

test('performance source pins the root while unrelated notes retain dry part cache identity',async()=>{
 const original=composedDocument();makeDatabase(original);
 const read=revisionId=>dispatchSongPlanRoute({method:'GET',pathname:`/v1/songs/${ids.song}/plan/performance-source`,query:{revisionId}},repository);
 const before=(await read(ids.revision)).body.performanceSource;
 assert.equal(before.root.revisionId,ids.revision);assert.equal(before.qualificationState,'authored_input_only');
 assert.equal(before.parts.length,original.composition.parts.length);
 assert.equal(before.timingPolicy,'canonical-rational-v1');
 assert.equal(before.sampleRateHz,48000);
 assert.equal(before.parts.find(p=>p.partId==='vocal').lyrics[0].text,'Hold the light');
 assert.equal(before.parts.find(p=>p.partId==='guitar').lyrics.length,0);
 assert.equal(before.parts.find(p=>p.partId==='guitar').events.find(e=>e.event.id==='verse-a:entry').startFrame,0);
 const saved=(await save({...structuredClone(original),notes:'Unrelated planning note'})).body.plan;
 await assert.rejects(read(ids.revision),error=>error.code==='stale_plan_revision');
 const after=(await read(saved.currentRevision.id)).body.performanceSource;
 assert.notEqual(after.root.documentSha256,before.root.documentSha256);
 assert.deepEqual(after.parts,before.parts);
 const {partPerformanceCacheKey}=await import('../src/song-performance-source.mjs');
 const binding={profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'fixture',engineVersion:'1'};
 assert.equal(partPerformanceCacheKey(before.parts[0],binding),partPerformanceCacheKey(after.parts[0],binding));
 assert.notEqual(partPerformanceCacheKey(before.parts[0],binding),partPerformanceCacheKey(before.parts[0],{...binding,engineVersion:'2'}));
 assert.throws(()=>partPerformanceCacheKey(before.parts[0],{...binding,profileSha256:'missing'}));
 assert.throws(()=>partPerformanceCacheKey({},binding),/dry score/);
});

test('performance bridge retains other part cache identities when one authored vocal changes',async()=>{
 const original=composedDocument();makeDatabase(original);
 const read=revisionId=>dispatchSongPlanRoute({method:'GET',pathname:`/v1/songs/${ids.song}/plan/performance-source`,query:{revisionId}},repository);
 const before=(await read(ids.revision)).body.performanceSource;
 const next=structuredClone(original);next.composition.events.find(e=>e.partId==='vocal'&&e.kind==='note').midi+=1;
 const saved=(await save(next)).body.plan,after=(await read(saved.currentRevision.id)).body.performanceSource;
 for(const part of before.parts){
  const current=after.parts.find(p=>p.partId===part.partId);
  if(part.partId==='vocal')assert.notEqual(current.dryScoreSha256,part.dryScoreSha256);
  else assert.equal(current.dryScoreSha256,part.dryScoreSha256);
 }
 assert.notEqual(before.root.compositionSha256,after.root.compositionSha256);
});

test('real revision route saves pinned performers in the same root and rejects accidental loss',async()=>{
 const original=composedDocument(),fake=makeDatabase(original);
 const performance={schemaVersion:1,sampleRateHz:44100,partBindings:[{partId:'guitar',profileId:'fixture.guitar',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'fixture',engineVersion:'1',parameters:{gain:0.5}}]};
 const saved=(await save({...structuredClone(original),performance})).body.plan;
 assert.deepEqual((await reopen()).currentRevision.document.performance,performance);
 const source=(await dispatchSongPlanRoute({method:'GET',pathname:`/v1/songs/${ids.song}/plan/performance-source`,query:{revisionId:saved.currentRevision.id}},repository)).body.performanceSource;
 assert.equal(source.sampleRateHz,44100);assert.deepEqual(source.parts.find(p=>p.partId==='guitar').binding,performance.partBindings[0]);
 const lost=structuredClone(saved.currentRevision.document);delete lost.performance;
 await assertRejectedWithoutWrite(fake,save(lost,saved.currentRevision.id),'performance_state_lost',null,409);
 const unassigned={...structuredClone(saved.currentRevision.document),performance:{...performance,partBindings:[]}};
 await save(unassigned,saved.currentRevision.id);assert.deepEqual((await reopen()).currentRevision.document.performance.partBindings,[]);
});

test('real revision route saves and reopens exact-recording protection, blocks combined unlock edits, and restores exact history', async () => {
  const original = { ...composedDocument(), arrangement: arrangement() };
  Object.assign(original.arrangement.clips[0], { gainDb: 0, fadeInFrames: 0, fadeOutFrames: 0 });
  const fake = makeDatabase(original);
  const protectedDocument = structuredClone(original);
  protectedDocument.arrangement.clips[0].recordingProtection = 'exact_master_pcm';
  const protectedPlan = (await save(protectedDocument)).body.plan;
  assert.deepEqual((await reopen()).currentRevision.document.arrangement, protectedDocument.arrangement);
  assertMusicPreserved(protectedPlan.currentRevision.document, original);
  const attempted = structuredClone(protectedDocument);
  delete attempted.arrangement.clips[0].recordingProtection;
  attempted.arrangement.clips[0].source.startSample++;
  await assertRejectedWithoutWrite(fake, save(attempted, protectedPlan.currentRevision.id), 'arrangement_recording_protection_violation', null, 409);
  // The restore path attests the entire historical document, not just a flag.
  const restored = (await save(original, protectedPlan.currentRevision.id, { origin: 'restore', restoreFromRevisionId: ids.revision })).body.plan;
  assert.deepEqual(restored.currentRevision.document, original);
  assert.deepEqual((await reopen()).undoTarget.document, protectedDocument);
  assert.equal(fake.state.stored.revisions.length, 3);
});

test('real revision route rejects new overlaps with a protected recording and allows a distinct unlock revision', async () => {
  const original = { ...composedDocument(), arrangement: arrangement() };
  Object.assign(original.arrangement.clips[0], { gainDb: 0, fadeInFrames: 0, fadeOutFrames: 0, recordingProtection: 'exact_master_pcm' });
  const fake = makeDatabase(original);
  const overlap = structuredClone(original);
  overlap.arrangement.clips.push({ ...structuredClone(overlap.arrangement.clips[0]), id: id('new-overlap'), recordingProtection: undefined });
  await assertRejectedWithoutWrite(fake, save(overlap), 'arrangement_recording_protection_conflict', null, 409);
  const unlocked = structuredClone(original); delete unlocked.arrangement.clips[0].recordingProtection;
  const unlockedPlan = (await save(unlocked)).body.plan;
  assert.deepEqual((await reopen()).currentRevision.document, unlocked);
  const changed = structuredClone(unlocked); changed.arrangement.clips[0].gainDb = -3;
  assert.equal((await save(changed, unlockedPlan.currentRevision.id)).body.plan.currentRevision.document.arrangement.clips[0].gainDb, -3);
});
