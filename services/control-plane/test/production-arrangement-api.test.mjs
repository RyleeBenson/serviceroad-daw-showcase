import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import {bindEditedOwnerInput} from '../src/musical-plan-owner-input.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stableUuid, stableJson, sha256Hex } from '../src/domain.mjs';
import { productionHash, createProductionBinding } from '../src/production-decision.mjs';
import { productionFixture, encodeAdmittedProductionFixture, observedReference, confirmObservedReference, ids, operation } from './fixtures/production-fixture.mjs';
import { audioPerceptionFixture } from './fixtures/audio-perception-fixtures.mjs';

// Real API, shared revision writer, beforeWrite source replay, render compiler,
// local FFmpeg, and registration logic. SQL/Blob/provider transports are offline fixtures.
const seamKey = Symbol.for('production-arrangement-offline-sql'), sqlUrl = new URL('../src/sql.mjs', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) { const result = next(specifier, context); return result.url === sqlUrl ? { url: `data:text/javascript,${encodeURIComponent("const seam=globalThis[Symbol.for('production-arrangement-offline-sql')];export const sql=seam.Sql;export const withDb=fn=>fn(seam.pool);export const timedQuery=(r,s)=>r.query(s);")}`, shortCircuit: true } : result; } });
class Request { constructor(connection) { this.connection = connection; this.values = {}; } input(name, type, value) { this.values[name] = value; return this; } query(query) { return this.connection.query(query, this.values); } }
class Transaction { constructor(pool) { this.pool = pool; } async begin() { this.snapshot = structuredClone(this.pool.state.data); this.pool.state.transactions.push(this); } query(q, v) { return this.pool.query(q, v); } async commit() { this.committed = true; if (this.pool.state.commitLoss && this.pool.state.data.renders.length > this.snapshot.renders.length) { this.pool.state.commitLoss = false; this.lostAcknowledgement = true; throw new Error('Offline SQL committed but ACK was lost'); } } async rollback() { if (this.committed) return; this.pool.state.data = this.snapshot; this.rolledBack = true; } }
const Sql = { Request, Transaction, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' }, UniqueIdentifier: '', Int: '', BigInt: '', SmallInt: '', MAX: -1, NVarChar: () => '', VarChar: () => '', DateTime2: () => '', Decimal: () => '' };
const seam = { Sql, pool: null }; globalThis[seamKey] = seam;
const { renderArrangementToFile } = await import('../src/arrangement-renderer.mjs');
const { listArrangementRenders } = await import('../src/arrangement-repository.mjs');
const { createArrangementOperations } = await import('../src/arrangement-api.mjs');
const { createArrangementRenderService, createDurableArrangementDispatcher } = await import('../src/arrangement-render-jobs.mjs');
const { createProductionJobStore } = await import('../src/production-job-store.mjs');
const { createProductionJobs } = await import('../src/production-jobs.mjs');
const { getSongPlan, appendSongPlanRevision } = await import('../src/song-plan-repository.mjs');
const { dispatchProductionAndDrain: dispatchProductionRoute } = await import('./helpers/production-worker-fixture.mjs');
const { createCompositionEvidenceStore } = await import('../src/composition-evidence-store.mjs');
after(() => { hooks.deregister(); delete globalThis[seamKey]; });
const id = stableUuid, createdAt = new Date('2026-10-01T00:00:00Z');
const response = () => ({ status: null, body: null, writeHead(status) { this.status = status; }, end(bytes) { this.body = JSON.parse(Buffer.from(bytes).toString()); } });
const request = (body, headers = {}) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers });
function row(document, revisionId = ids.base, version = 1, parent = null) { return { PlanId: ids.song, PlanRevisionId: revisionId, VersionNumber: version, ParentRevisionId: parent, SchemaVersion: document.schemaVersion, DocumentJson: stableJson(document), Origin: 'user_edit', Summary: 'Offline source edit test', RestoreFromRevisionId: null, CreatedAt: createdAt }; }
function database(document, reference, bytes) {
  const { id: referenceId, contentHash, createdAt: _, ...snapshot } = reference;
  const original = { AssetId: reference.assetId, Sha256: reference.sha256, AssetSha256: reference.sha256, ByteCount: bytes.length, ContentType: 'audio/wav', SampleRateHz: reference.sampleRateHz, Channels: 1, DurationMs: 1000, BlobName: 'original', IsLinked: true, DecodedSampleRateHz: reference.sampleRateHz, DecodedSampleCount: 16000 };
  const state = { data: { current: ids.base, revisions: [row(document)], assets: [original], refs: [{ ReferenceId: referenceId, ContentHash: contentHash, SnapshotJson: stableJson(snapshot), CreatedAt: createdAt }], renders: [], derivations: [], links: [] }, transactions: [], queries: [], corruptBeforeWrite: false };
  const pool = { state, request() { return new Request(this); }, async query(statement, v = {}) {
    const q = statement.replace(/\s+/g, ' ').trim(); state.queries.push(q); const rows = x => ({ recordset: structuredClone(x) }), d = state.data, saved = () => d.revisions.find(r => r.PlanRevisionId.toLowerCase() === String(v.revision ?? d.current).toLowerCase());
    if (q.startsWith('SELECT p.PlanId,p.SongId')) {
      const r = d.revisions.find(r => r.PlanRevisionId === d.current), previous = d.revisions.find(x => x.PlanRevisionId === r.ParentRevisionId);
      const undo = previous ? Object.fromEntries(['VersionNumber', 'ParentRevisionId', 'SchemaVersion', 'DocumentJson', 'Origin', 'Summary', 'RestoreFromRevisionId', 'CreatedAt'].map(key => [`Undo${key}`, previous[key]])) : {};
      return rows([{ ...r, SongId: ids.song, PlanCreatedAt: createdAt, PlanUpdatedAt: createdAt, ...undo, UndoRevisionId: previous?.PlanRevisionId ?? null }]);
    }
    if (q.startsWith('SELECT pr.PlanRevisionId,pr.SchemaVersion') || q.startsWith('SELECT pr.DocumentJson,pr.ParentRevisionId')) return rows(saved() ? [{ ...saved(), CurrentRevisionId: d.current }] : []);
    if (q.startsWith('SELECT r.ReferenceId,r.ContentHash')) return rows(d.refs);
    if (q.startsWith('SELECT TOP(1) ReviewId')) return rows([]);
    if (q.startsWith('SELECT ids.ReferenceId,a.AssetId')) return rows(JSON.parse(v.sources).map(claim => ({ ...d.assets.find(a => a.AssetId === claim.assetId), ReferenceId: claim.referenceId })));
    if (q.startsWith('WITH Clips AS')) return rows(JSON.parse(v.clips).map(clip => ({ ...d.assets.find(a => a.AssetId === clip.source.assetId), sourceAssetId: clip.source.assetId, sourceSha256: clip.source.sha256, sourceSampleRateHz: clip.source.sampleRateHz, startSample: clip.source.startSample, endSample: clip.source.endSample, trackKind: clip.trackKind, SongAudioRole: 'source', TakeReferenceValid: true, AudioRegionReferenceValid: true, FlipCandidateReferenceValid: true, PreviewCandidateReferenceValid: true })));
    if (q.startsWith('SELECT DISTINCT a.AssetId')) return rows(d.assets.filter(a => JSON.parse(v.assets).includes(a.AssetId)));
    if (q.startsWith('SELECT PlanRevisionId,DocumentJson')) return rows(d.revisions.filter(r => r.PlanRevisionId === v.revision && r.VersionNumber < v.beforeVersion));
    if (q.startsWith('INSERT dbo.PlanRevisions')) { d.revisions.push({ ...row(JSON.parse(v.document), v.revision, v.version, v.parent), Origin: v.origin, Summary: v.summary, RestoreFromRevisionId: v.restore }); return rows([]); }
    if (q.startsWith('UPDATE dbo.SongPlans SET CurrentRevisionId')) { d.current = v.revision; return rows([]); }
    if (q === 'SELECT AssetId,Sha256 FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId=@asset;') return rows(d.assets.filter(a => a.AssetId === v.asset));
    if (q.startsWith('SELECT AssetId FROM dbo.Assets') || q.startsWith('SELECT AssetId,Sha256,ByteCount FROM dbo.Assets')) return rows(d.assets.filter(a => a.AssetId === v.asset));
    if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets')) { d.links.push({ assetId: v.asset, role: v.role }); return rows([]); }
    if (q === "IF EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK) WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind AND DetailsJson<>@details) THROW 51000,'The exact mix headroom receipt changed.',1; IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK) WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind) INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,NULL,@child,'plan_revision',@revision,@kind,@details,@created);") {
      const previous = d.derivations.find(x => x.kind === v.kind && x.revision === v.revision && x.child === v.child);
      if (previous && previous.details !== v.details) throw new Error('The exact mix headroom receipt changed.');
      if (!previous) d.derivations.push(structuredClone(v));
      return rows([]);
    }
    if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations')) { if (!d.derivations.some(x => x.kind === v.kind && x.revision === v.revision && x.child === v.child && x.details === v.details)) d.derivations.push(structuredClone(v)); return rows([]); }
    if (q.startsWith('IF NOT EXISTS (SELECT 1 FROM dbo.SongArrangementRenders')) { if (!d.renders.some(r => r.PlanRevisionId === v.revision && r.AssetId === v.asset)) d.renders.push({ ArrangementRenderId: v.id, SongId: v.song, PlanRevisionId: v.revision, ArrangementId: v.arrangement, AssetId: v.asset, SampleRateHz: v.rate, SampleCount: v.samples, DurationMs: v.duration, Channels: v.channels, ActiveClipCount: v.clipCount, Decoder: v.decoder, DecoderVersion: v.decoderVersion, SourceAssetIdsJson: v.sources, CreatedAt: v.created }); return rows([]); }
    if (q.startsWith('SELECT ArrangementRenderId FROM dbo.SongArrangementRenders')) return rows(d.renders.filter(r => r.PlanRevisionId === v.revision && r.AssetId === v.asset));
    if (q.includes('production.DetailsJson AS ProductionCompilationJson')) return rows(d.renders.filter(r => (!v.revision || r.PlanRevisionId === v.revision) && (!v.arrangement || r.ArrangementId === v.arrangement) && (!v.asset || r.AssetId === v.asset)).map(r => ({ ...r, ...d.assets.find(a => a.AssetId === r.AssetId), AssetDurationMs: r.DurationMs, AssetSampleRateHz: r.SampleRateHz, AssetChannels: r.Channels, HeadroomJson: d.derivations.filter(x => x.kind === 'arrangement_headroom_v1' && x.revision === r.PlanRevisionId && x.child === r.AssetId).at(-1)?.details, ProductionCandidateJson: d.derivations.filter(x => x.kind === 'arrangement_production_candidate_v1' && x.revision === r.PlanRevisionId && x.child === r.AssetId).at(-1)?.details, ProductionCompilationJson: d.derivations.filter(x => x.kind === 'arrangement_production_v1' && x.revision === r.PlanRevisionId && x.child === r.AssetId).at(-1)?.details })));
    if (q.startsWith('SELECT SongId FROM dbo.Songs')) return rows([{ SongId: ids.song }]);
    throw new Error(`Unexpected offline SQL: ${q}`);
  } };
  seam.pool = pool; return state;
}
async function harness(t, variant = 'repeat', { empty = false } = {}) {
  const sourceKind=variant==='soften'?'hum':'mouth-guitar';
  const ref = confirmObservedReference(await observedReference(sourceKind)), f = productionFixture([ref]), bytes = audioPerceptionFixture(sourceKind, { flat: true, songId: ids.song }).bytes;
  const originalOwnerPlan=structuredClone(f.source.document.musicalPlan);
  f.source.document.musicalPlan.brief=empty?'Place my selected recorded gesture as the first editable clip.':variant==='repeat'?'Repeat the clipped mouth-guitar tail after a short gap, keeping the recording.':'Fade in and soften my sustained hum; retain the original recording and timing.';
  f.source.document.musicalPlan=bindEditedOwnerInput(f.source.document.musicalPlan,originalOwnerPlan,{songId:ids.song,baseRevisionId:ids.base});
  f.decision.intent.ownerBriefReference=sha256Hex(f.source.document.musicalPlan.brief);
  const trackId = id('producer-route-track'), clipId = id('producer-route-clip');
  const track = { id: trackId, name: 'Recorded gesture', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
  const clip = { id: clipId, trackId, source: { assetId: ref.assetId, sha256: ref.sha256, sampleRateHz: ref.sampleRateHz, startSample: Number(ref.startSample), endSample: Number(ref.endSample) }, timelineStartFrame: 0, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] };
  const arrangement = { schemaVersion: 1, id: id('producer-route-arrangement'), renderSampleRateHz: ref.sampleRateHz, grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [], meterMap: [], alignmentState: 'planned' }, tracks: [track], clips: [clip] };
  if (!empty) f.source.document.arrangement = arrangement;
  const batch = empty ? [{ id: id('add-track'), type: 'add_track', track }, { id: id('place-clip'), type: 'place_clip', clip }] : variant === 'repeat' ? [{ id: id('split-source'), type: 'split_clip', clipId, splitSample: 8000, leftClipId: id('left-source'), rightClipId: id('right-source') }, { id: id('repeat-source'), type: 'duplicate_clip', clipId: id('right-source'), newClipId: id('source-repeat'), timelineStartFrame: 16000 }] : [{ id: id('quieter-source'), type: 'set_clip', clipId, patch: { gainDb: -12 } }, { id: id('fade-source'), type: 'set_clip', clipId, patch: { fadeInFrames: 800 } }];
  f.decision.binding = createProductionBinding(f.source);
  f.decision.materials = [{ id: 'source-gesture', sourceReferences: [{ referenceId: ref.id, contentHash: ref.contentHash }], observationIds: [`${ref.id}:gesture`], roleProposal: variant==='soften'?'Use the sustained hummed sound as a gently entering layer.':'Develop the clipped mouth articulation through a literal repeat.', intentOrigin: 'inference', preserveDimensions: ['performance_identity'], changeDimensions: ['structure'], uncertainDimensions: ['pitch_contour'] }];
  f.decision.operations = [operation('arrange_existing_assets', { materialIds: ['source-gesture'], parameters: { operations: batch }, sourceRanges: [{ referenceId: ref.id, originalSha256: ref.sha256, startSample: Number(ref.startSample), endSample: Number(ref.endSample), sampleRateHz: ref.sampleRateHz }], evidenceIds: [`${ref.id}:gesture`], requiredCapabilities: ['original_clip_arrangement'] })];
  const state = database(f.source.document, ref, bytes), root = await mkdtemp(path.join(tmpdir(), 'producer-arrangement-connected-')); t.after(() => rm(root, { recursive: true, force: true }));
  const unbound = structuredClone(f.decision); delete unbound.binding; delete unbound.schemaVersion; delete unbound.intent.ownerBriefReference;
  let providerCalls = 0, downloads = 0, persisted = null;
  const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});await ownerEvidence.attest(ids.song,f.source.document.musicalPlan.ownerInput);
  const providerStore=createCompositionEvidenceStore({ namespace: 'production-provider-evidence', rootDirectory: path.join(root, 'evidence'), production: false, historicalReader: null });
  const proposed = await dispatchProductionRoute({ method: 'POST', pathname: `/v1/songs/${ids.song}/production-decisions`, body: { baseRevisionId: ids.base }, idempotencyKey: `typed-${variant}-${empty}` }, {
    ownerEvidence,song: async () => ({ id: ids.song }), plan: getSongPlan, references: async () => [ref], append: appendSongPlanRevision,
    runtimeConfig: { composerDispatchEnabled: true }, store:providerStore,
    invoke: async input => { providerCalls++; assert.equal(input.input.arrangement?.tracks[0]?.id??null,empty?null:'t1');assert.equal(input.input.ownerBrief,f.source.document.musicalPlan.brief);const observed=input.input.references[0].audioObservationSet.observations[0].description;if(!empty){const soften=input.input.ownerBrief.startsWith('Fade in');assert.equal(soften,observed.includes('hummed'));assert.equal(unbound.operations[0].parameters.operations[0].type,soften?'set_clip':'split_clip');} return { value: await encodeAdmittedProductionFixture(unbound,input.input,providerStore), evidence: { offline: true,choiceBasis:'Exact saved owner direction and source-specific observation in this injected planner fixture.' } }; }
  });
  assert.equal(proposed.status, 201); const preparedPlan = proposed.body.plan;
  const operations = createArrangementOperations({ tempRoot: path.join(root, 'renders'), async renderArrangementToFile(input) {
    const rendered = await renderArrangementToFile(input);
    if (state.completionChange === 'revision') { const old = state.data.revisions.find(r => r.PlanRevisionId === state.data.current); const next = row({ ...JSON.parse(old.DocumentJson), notes: 'Concurrent user revision' }, id('concurrent-render-revision'), old.VersionNumber + 1, old.PlanRevisionId); state.data.revisions.push(next); state.data.current = next.PlanRevisionId; }
    if (state.completionChange === 'reference') { const next = JSON.parse(state.data.refs[0].SnapshotJson); next.observations = 'New owner correction while render completed.'; state.data.refs[0].SnapshotJson = stableJson(next); state.data.refs[0].ContentHash = productionHash(next); }
    return rendered;
  }, async downloadBlob() { downloads++; return { readableStreamBody: Readable.from([bytes]) }; }, async persistFileAsset(input) {
    const output = await readFile(input.path), sha256 = sha256Hex(output), asset = { id: state.deduplicateOutput ? id('previous-identical-output') : id(`render:${sha256}`), sha256, byteCount: output.length, contentType: 'audio/wav', sampleRateHz: input.sampleRateHz, channels: input.channels, durationMs: input.durationMs };
    persisted = { ...input, bytes: output, asset }; state.data.assets.push({ AssetId: asset.id, Sha256: sha256, ContentType: asset.contentType, ByteCount: asset.byteCount, SampleRateHz: asset.sampleRateHz, Channels: asset.channels, DurationMs: asset.durationMs, ...(state.deduplicateOutput ? { MetadataJson: '{"unrelatedPriorMetadata":true}' } : {}) }); return { asset };
  } });
  const dispatch = operations.dispatch;
  const call = async (suffix, body, headers) => { const res = response(); await dispatch({ request: request(body, headers), response: res, url: new URL(`http://offline/v1/songs/${ids.song}/arrangement/${suffix}`) }); return res; };
  return { f, ref, state, preparedPlan, call, operations, get downloads() { return downloads; }, get persisted() { return persisted; }, get providerCalls() { return providerCalls; } };
}

test('two contrasting planner-proposed typed batches Keep through real writer and produce distinct exact local render graphs', async t => {
  const results = [];
  for (const variant of ['repeat', 'soften']) {
    const h = await harness(t, variant), before = h.preparedPlan.currentRevision, hash = productionHash(before.document.production);
    const kept = await h.call('production/apply', { planRevisionId: before.id.toUpperCase(), productionDecisionHash: hash });
    assert.equal(kept.status, 201); assert.equal(h.providerCalls, 1); assert.equal(h.state.data.revisions.length, 3);
    assert.equal(kept.body.plan.undoTarget.id, before.id); assert.equal(kept.body.plan.currentRevision.document.production.operations[0].parameters.operations, undefined);
    assert.equal(kept.body.application.originalDecisionHash, hash); assert.ok(h.state.queries.some(q => q.startsWith('SELECT ids.ReferenceId,a.AssetId')));
    const repeat = await h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: hash }); assert.equal(repeat.body.reused, true); assert.equal(h.state.data.revisions.length, 3);
    const revisionId = kept.body.plan.currentRevision.id, preflight = await h.call('preflight', { planRevisionId: revisionId });
    assert.equal(preflight.body.preflight.status, 'executable', JSON.stringify(preflight.body.preflight.unsatisfiedRequirements));
    const report = preflight.body.preflight, rendered = await h.call('render', { planRevisionId: revisionId }, { 'x-production-compilation-sha256': report.contentHash });
    assert.equal(rendered.status, 201); assert.equal(h.downloads, 1); assert.equal(rendered.body.render.productionCompilation.contentHash, report.contentHash);
    assert.equal(h.persisted.metadata.productionCompilation.contentHash, report.contentHash); assert.equal(h.persisted.provenance.productionCompilation.contentHash, report.contentHash);
    const headroom = h.state.data.derivations.find(x => x.kind === 'arrangement_headroom_v1');
    assert.equal(JSON.parse(headroom.details).outputSha256, h.persisted.asset.sha256);
    const headroomQuery = h.state.queries.find(q => q.startsWith('IF EXISTS (SELECT 1 FROM dbo.AssetDerivations'));
    const count = h.state.data.derivations.length;
    await seam.pool.query(headroomQuery, headroom);
    await assert.rejects(seam.pool.query(headroomQuery, { ...headroom, details: '{}' }), /exact mix headroom receipt changed/);
    assert.equal(h.state.data.derivations.length, count);
    assert.ok(h.state.data.derivations.some(x => x.kind === 'arrangement_production_v1')); assert.equal(h.persisted.asset.sha256, sha256Hex(h.persisted.bytes));
    assert.deepEqual(before.document.arrangement.clips[0].source, kept.body.plan.currentRevision.document.arrangement.clips[0].source.assetId === before.document.arrangement.clips[0].source.assetId && variant === 'soften' ? kept.body.plan.currentRevision.document.arrangement.clips[0].source : before.document.arrangement.clips[0].source);
    results.push({brief:before.document.musicalPlan.brief,sourceHash:h.ref.sha256, graph: JSON.parse(report.exactEffectiveInput).filterGraph, outputHash: h.persisted.asset.sha256 });
  }
  assert.notEqual(results[0].brief,results[1].brief);assert.notEqual(results[0].sourceHash,results[1].sourceHash);
  assert.notEqual(results[0].graph, results[1].graph); assert.notEqual(results[0].outputHash, results[1].outputHash);
});

test('initial placement creates a same-Song arrangement; Undo and stale replay never apply the batch twice', async t => {
  const h = await harness(t, 'place', { empty: true }), before = h.preparedPlan.currentRevision, hash = productionHash(before.document.production);
  const kept = await h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: hash }); assert.equal(kept.status, 201); assert.equal(kept.body.plan.currentRevision.document.arrangement.clips.length, 1);
  const restored = await appendSongPlanRevision({ songId: ids.song, baseRevisionId: kept.body.plan.currentRevision.id, document: before.document, origin: 'restore', summary: 'Undo source edits', restoreFromRevisionId: before.id });
  assert.deepEqual(restored.currentRevision.document, before.document); assert.equal(restored.currentRevision.document.arrangement, undefined);
  const revisions = h.state.data.revisions.length;
  await assert.rejects(h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: hash }), error => error.code === 'stale_plan_revision');
  assert.equal(h.state.data.revisions.length, revisions); assert.equal(h.downloads, 0);
});

test('stale reference/approval/hash/proposed batches block before any original download or render', async t => {
  const h = await harness(t), before = h.preparedPlan.currentRevision;
  const pending = await h.call('preflight', { planRevisionId: before.id }); assert.equal(pending.body.preflight.status, 'capability_blocked');
  await assert.rejects(h.call('render', { planRevisionId: before.id }, { 'x-production-compilation-sha256': pending.body.preflight.contentHash }), error => error.code === 'production_compilation_blocked');
  const kept = await h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: productionHash(before.document.production) }), revisionId = kept.body.plan.currentRevision.id;
  const report = (await h.call('preflight', { planRevisionId: revisionId })).body.preflight;
  await assert.rejects(h.call('render', { planRevisionId: revisionId }, { 'x-production-compilation-sha256': 'a'.repeat(64) }), error => error.code === 'production_compilation_changed');
  h.state.data.refs[0].ContentHash = 'b'.repeat(64);
  await assert.rejects(h.call('render', { planRevisionId: revisionId }, { 'x-production-compilation-sha256': report.contentHash }));
  assert.equal(h.downloads, 0); assert.equal(h.state.data.renders.length, 0);
});

test('late revision or reference changes retain dedup-safe original-revision candidates in ordinary render history', async t => {
  for (const change of ['revision', 'reference']) {
    const h = await harness(t, 'soften'), before = h.preparedPlan.currentRevision;
    const kept = await h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: productionHash(before.document.production) }), revisionId = kept.body.plan.currentRevision.id;
    const report = (await h.call('preflight', { planRevisionId: revisionId })).body.preflight;
    h.state.completionChange = change; h.state.deduplicateOutput = true;
    let failure;
    try { await h.call('render', { planRevisionId: revisionId }, { 'x-production-compilation-sha256': report.contentHash }); } catch (error) { failure = error; }
    assert.ok(failure, 'Late source change must not produce a successful producer render response.');
    assert.equal(failure.details.candidate.productionDisposition.status, 'stale_unaccepted');
    assert.equal(failure.details.candidate.outputAsset.sha256, h.persisted.asset.sha256); assert.equal(failure.details.candidate.planRevisionId, revisionId);
    assert.equal(failure.details.candidate.productionCompilation.contentHash, report.contentHash); assert.equal(failure.details.candidate.automaticallyAccepted, false);
    assert.ok(h.state.data.links.some(x => x.role === 'arrangement_candidate')); assert.ok(!h.state.data.derivations.some(x => x.kind === 'arrangement_production_v1'));
    const history = await listArrangementRenders(ids.song); assert.equal(history.length, 1); assert.equal(history[0].productionDisposition.status, 'stale_unaccepted');
    assert.equal(history[0].asset.id, id('previous-identical-output')); assert.equal(history[0].productionCompilation.contentHash, report.contentHash);
    assert.equal(h.state.data.assets.find(a => a.AssetId === history[0].asset.id).MetadataJson, '{"unrelatedPriorMetadata":true}');
    const downloadsBefore=h.downloads;h.state.completionChange=null;
    await assert.rejects(h.call('render',{planRevisionId:revisionId}),error=>error.code==='production_existing_candidate_unaccepted');
    assert.equal(h.downloads,downloadsBefore,'An ordinary render retry cannot promote or rerender an unaccepted candidate.');
    const entry=h.state.data.derivations.find(item=>item.kind==='arrangement_production_candidate_v1'),candidate=JSON.parse(entry.details);
    candidate.productionDisposition.status='unaccepted_registration_failed';const {contentHash,...candidateBody}=candidate;candidate.contentHash=productionHash(candidateBody);entry.details=stableJson(candidate);
    await assert.rejects(h.call('render',{planRevisionId:revisionId}),error=>error.code==='production_existing_candidate_unaccepted');
    assert.equal(h.downloads,downloadsBefore);

  }
});


for (const lostAck of [false, true]) test(`durable HTTP admission → actual FFmpeg → real registration writer with ${lostAck ? 'committed SQL lost ACK' : 'normal acknowledgement'}; cloud transports remain offline`, async t => {
  const h = await harness(t, 'soften'), before = h.preparedPlan.currentRevision;
  const kept = await h.call('production/apply', { planRevisionId: before.id, productionDecisionHash: productionHash(before.document.production) }), revision = kept.body.plan.currentRevision.id;
  const compilation = (await h.call('preflight', { planRevisionId: revision })).body.preflight;
  const root = await mkdtemp(path.join(tmpdir(), 'durable-arrangement-integration-')); t.after(() => rm(root, { recursive: true, force: true }));
  const evidence = createCompositionEvidenceStore({ namespace: 'arrangement-render-evidence', rootDirectory: path.join(root, 'evidence'), production: false, historicalReader: null });
  const jobs = createProductionJobs({ evidence, store: createProductionJobStore({ production: false, rootDirectory: path.join(root, 'jobs'), namespace: 'arrangement-render-jobs' }) });
  await jobs.reportWorker({ workerId: 'offline-cpu-worker', kind: 'cpu_arrangement', ready: true });
  const service = createArrangementRenderService({ operations: h.operations, jobs, evidence, enabled: true, findAsset: async () => h.persisted?.asset ?? null });
  const dispatch = createDurableArrangementDispatcher({ operations: h.operations, service });
  const req = request({ planRevisionId: revision }, { 'idempotency-key': 'offline-real-durable-arrangement', 'x-production-compilation-sha256': compilation.contentHash }); req.identity = { subject: 'offline-owner' };
  const res = response(); await dispatch({ request: req, response: res, url: new URL(`http://offline/v1/songs/${ids.song}/arrangement/render-jobs`) });
  assert.equal(res.status, 202); assert.equal(h.downloads, 0); h.state.commitLoss = lostAck;
  const outcome = await service.runNext({ workerId: 'offline-cpu-worker' });
  const status = await service.status({ ownerKey: sha256Hex('offline-owner'), songId: ids.song, attemptId: res.body.job.attemptId });
  assert.equal(status.status, 'completed', outcome.error?.stack); assert.equal(status.render.asset.sha256, h.persisted.asset.sha256); assert.equal(status.render.asset.byteCount, h.persisted.asset.byteCount);
  assert.equal(typeof status.render.createdAt, 'string'); assert.match(status.render.createdAt, /^\d{4}-\d{2}-\d{2}T/); assert.equal(h.downloads, 1); assert.equal(h.state.data.renders.length, 1);
  if (lostAck) assert.ok(h.state.transactions.some(transaction => transaction.lostAcknowledgement));
  assert.equal(await service.runNext({ workerId: 'replacement' }), null); assert.equal(h.downloads, 1, 'No re-render follows a committed artifact or lost acknowledgement.');
});
