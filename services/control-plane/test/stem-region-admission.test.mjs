import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { dispatchStemRoute } from '../src/stem-api.mjs';
import { admitStemSeparation, advanceStemSeparationStages, listDurableStemSeparations } from '../src/stem-stage-jobs.mjs';
import { getSavedStemSourceRegions } from '../src/stem-registration-repository.mjs';
import { STEM_MODEL, STEM_NAMES, STEM_LIMITS } from '../src/stem-runtime.mjs';

const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const sourceRegion = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
const input = { songId, sourceAssetId, sourceRegion, idempotencyKey: 'durable-region-request' };
const sourceHash = 'a'.repeat(64), frames = 11356800, rate = 48000;
const capability = { available: true, model: STEM_MODEL, runtime: { version: 'synthetic', sha256: 'b'.repeat(64), backend: 'cpu' }, qualification: { syntheticOnly: true } };
const hash = value => sha256Hex(stableJson(value));
// The sweep reports a bad record and keeps going instead of throwing.
async function sweepFails(options, deps, predicate) {
  const page = await advanceStemSeparationStages(options, deps);
  assert.equal(page.errors.length, 1); assert.equal(page.pending, true);
  assert.ok(predicate(page.errors[0].error), page.errors[0].code);
}
function fixture() {
  const records = new Map(); let writes = 0, runtimeReads = 0, starts = 0;
  const key = (song, id) => `${song}/${id}`;
  const store = {
    async readVersioned(song, id) { return structuredClone(records.get(key(song, id)) ?? null); },
    async compareAndSwap(song, id, etag, value) { const old = records.get(key(song, id)); if ((old?.etag ?? null) !== etag) return false; records.set(key(song, id), { etag: String(++writes), value: structuredClone(value) }); return true; },
    async list(song) { return { candidateIds: [...records.values()].filter(record => record.value.action.songId === song).map(record => record.value.action.id), cursor: null }; },
    async listAll() { return { entries: [...records.values()].map(record => ({ songId: record.value.action.songId, candidateId: record.value.action.id })), cursor: null }; }
  };
  const asset = { id: sourceAssetId, sha256: sourceHash, byteCount: 12345, contentType: 'audio/wav', durationMs: 236600 };
  const source = { role: 'source', asset, decodeSampleRateHz: rate, sampleCount: frames };
  const deps = { store, config: { production: false, providerDispatchEnabled: true },
    getSong: async () => ({ id: songId }), getAsset: async id => ({ ...asset, id }), getSongAudioSource: async () => source,
    stemCapability: async () => { runtimeReads++; return capability; }, listAudioWorkbench: async () => ({ assets: [] }),
    getSavedStemSourceRegions: async () => [], readContextualSeparationStage: async () => null,
    startContextualSeparationStage: async () => { starts++; assert.fail('No native stage must start during admission/recovery tests'); } };
  return { deps, records, asset, source, counts: () => ({ writes, runtimeReads, starts }) };
}

test('durable admission binds source + exact region; same-key replay does not probe or repeat; changed range gets new normal request', async () => {
  const f = fixture(); let wakes = 0;
  const request = { ...input, notifyWorker: async () => { wakes++; return { state: 'synthetic' }; } };
  const first = await admitStemSeparation(request, f.deps);
  assert.equal(first.reused, false); assert.deepEqual(first.job.sourceRegion, sourceRegion);
  const value = [...f.records.values()][0].value;
  assert.deepEqual(value.action.source, { assetId: sourceAssetId, sha256: sourceHash, byteCount: 12345, sampleRateHz: rate, startSample: 0, endSample: frames });
  assert.equal(value.action.sourceDocumentSha256, hash(value.action.source));
  assert.deepEqual(value.action.input.sourceRegion, sourceRegion);
  f.deps.stemCapability = async () => assert.fail('retained replay must not probe or dispatch');
  assert.equal((await admitStemSeparation(request, f.deps)).reused, true);
  assert.equal(wakes, 2);
  for (const region of [undefined, { ...sourceRegion, startSample: sourceRegion.startSample + 1 }, { ...sourceRegion, endSample: sourceRegion.endSample + 1 }]) {
    await assert.rejects(() => admitStemSeparation({ ...input, sourceRegion: region }, f.deps), error => error.code === 'idempotency_conflict');
  }
  f.deps.stemCapability = async () => capability;
  const second = await admitStemSeparation({ ...input, sourceRegion: { ...sourceRegion, endSample: sourceRegion.endSample + 1 }, idempotencyKey: 'new-valid-range-key' }, f.deps);
  const other = await admitStemSeparation({ ...input, sourceAssetId: stableUuid('second-owned-source'), idempotencyKey: 'new-valid-source-key' }, f.deps);
  assert.notEqual(second.job.id, first.job.id); assert.notEqual(other.job.id, first.job.id);
  assert.equal((await listDurableStemSeparations(songId, f.deps)).length, 3);
  assert.equal(f.counts().starts, 0);
});

test('whole-source durable v1 shape stays unchanged and explicit full-range is not a mutation of it', async () => {
  const f = fixture(), whole = { ...input, sourceRegion: undefined };
  const result = await admitStemSeparation(whole, f.deps);
  assert.equal(Object.hasOwn(result.job, 'sourceRegion'), false);
  const value = [...f.records.values()][0].value;
  assert.equal(value.version, 'normal-four-category-estimated-separation-v1');
  assert.equal(Object.hasOwn(value.action.input, 'sourceRegion'), false);
  assert.equal(value.actionSha256, hash(value.action));
  await assert.rejects(() => admitStemSeparation({ ...input, sourceRegion: { startSample: 0, endSample: frames, sampleRateHz: rate } }, f.deps), error => error.code === 'idempotency_conflict');
  assert.equal((await admitStemSeparation(whole, f.deps)).reused, true);
});

test('admission never uses excerpt to bypass owned-original-source, decoded frame/rate or full blob limits', async () => {
  for (const configure of [
    f => { f.deps.getSongAudioSource = async () => null; },
    f => { f.source.role = 'estimated_stem'; },
    f => { f.source.sampleCount = sourceRegion.endSample - 1; },
    f => { f.source.decodeSampleRateHz = 44100; },
    f => { f.asset.byteCount = STEM_LIMITS.maxInputBytes + 1; },
    f => { f.source.sampleCount = (STEM_LIMITS.maxDurationSeconds + 1) * rate; }
  ]) {
    const f = fixture(); configure(f);
    await assert.rejects(() => admitStemSeparation(input, f.deps), error => ['stem_source_missing', 'stem_source_region_out_of_bounds', 'stem_source_out_of_bounds'].includes(error.code));
    assert.equal(f.counts().writes, 0); assert.equal(f.counts().starts, 0);
  }
});

test('catalog duplicate guard is link-range-specific, not original-parent-wide', async () => {
  const f = fixture(), outputId = stableUuid('previous-output');
  f.deps.listAudioWorkbench = async () => ({ assets: [{ role: 'estimated_stem', sourceAssetId, asset: { id: outputId } }] });
  f.deps.getSavedStemSourceRegions = async () => [{ assetId: outputId, sourceRegion }];
  await assert.rejects(() => admitStemSeparation(input, f.deps), error => error.code === 'stem_estimates_already_saved');
  assert.equal((await admitStemSeparation({ ...input, sourceRegion: { ...sourceRegion, startSample: sourceRegion.startSample + 1 } }, f.deps)).reused, false);
  const whole = fixture(); whole.deps.listAudioWorkbench = f.deps.listAudioWorkbench;
  assert.equal((await admitStemSeparation(input, whole.deps)).reused, false);
  await assert.rejects(() => admitStemSeparation({ ...input, sourceRegion: undefined, idempotencyKey: 'legacy-whole-guard' }, whole.deps), error => error.code === 'stem_estimates_already_saved');
});

test('simultaneous same-key admission uses one CAS, and changed-range race conflicts', async () => {
  const f = fixture();
  const results = await Promise.all([admitStemSeparation(input, f.deps), admitStemSeparation(input, f.deps)]);
  assert.equal(f.counts().writes, 1); assert.deepEqual(results.map(result => result.reused).sort(), [false, true]);
  const raced = fixture();
  const attempts = await Promise.allSettled([admitStemSeparation(input, raced.deps), admitStemSeparation({ ...input, sourceRegion: { ...sourceRegion, endSample: sourceRegion.endSample + 1 } }, raced.deps)]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'idempotency_conflict');
  assert.equal(raced.counts().writes, 1);
});

test('executor API forwards only exact original-parent range and rejects invalid/cross-Song regions before start', async () => {
  const f = fixture(); let start;
  f.deps.jobs = { start: async request => { start = request; return { job: { id: stableUuid('api-test-job') }, reused: false }; } };
  const route = { method: 'POST', pathname: `/v1/songs/${songId}/stem-separations`, body: { sourceAssetId, sourceRegion }, idempotencyKey: input.idempotencyKey };
  assert.equal((await dispatchStemRoute(route, f.deps)).status, 202);
  assert.deepEqual(start, { ...input, sourceSha256: sourceHash });
  start = null;
  await assert.rejects(() => dispatchStemRoute({ ...route, body: { sourceAssetId, sourceRegion: { ...sourceRegion, sampleRateHz: 44100 } } }, f.deps), error => error.code === 'stem_source_region_out_of_bounds');
  f.deps.getSongAudioSource = async () => null;
  await assert.rejects(() => dispatchStemRoute(route, f.deps), error => error.status === 404);
  assert.equal(start, null);
});

async function recoverFixture(region) {
  const f = fixture(); const accepted = await admitStemSeparation({ ...input, sourceRegion: region }, f.deps), jobId = accepted.job.id;
  const sampleCount = region ? 661500 : Math.round(frames / rate * 44100), optional = region ? { sourceRegion: region } : {};
  const stems = STEM_NAMES.map((name, index) => ({ name, estimated: true, sha256: String(index + 1).repeat(64), byteCount: sampleCount * 8 + 44, sampleRateHz: 44100, sampleCount, ...optional }));
  const receipt = { sourceAssetId, sourceSha256: sourceHash, songId, jobId, ...optional, model: capability.model, runtime: capability.runtime,
    processing: region ? { regionEvidence: { sourceRegion: region, sampleCount: region.endSample - region.startSample, originalSourceHashVerified: true } } : {},
    separationManifest: { complete: true, ...optional, alignment: { policy: region ? 'original_source_region_to_output_zero' : 'shared_normalized_source_frame_zero',
      ...(region ? { originalSourceRegion: region } : {}), sourceStartFrame: 0, destinationStartFrame: 0, sampleRateHz: 44100, sampleCount, allOutputFramesEqual: true, noTrimOrPad: true },
      reconstruction: { rateHz: 44100, sumPolicy: 'unity_sum_all_four_no_normalization', ...(region ? { sourceRegion: region, reference: 'actual_normalized_pcm16_source_region' } : {}), frames: sampleCount } }, stems,
    assetManifest: stems.map(stem => ({ name: stem.name, assetId: stableUuid(`recovered-${stem.name}`), sha256: stem.sha256, ...optional })) };
  if (region) for (const output of receipt.assetManifest) output.alignment = structuredClone(receipt.separationManifest.alignment);
  const receiptId = stableUuid('registered-receipt');
  const registration = { jobId, sourceSha256: sourceHash, ...optional, outputAssetIds: receipt.assetManifest.map(output => output.assetId), receiptAssetId: receiptId, registeredAt: '2026-10-29T00:00:00Z' };
  let observed;
  f.deps.readContextualSeparationStage = async () => ({ status: 'outcome_unknown' });
  f.deps.reconcileCompletedSeparationStage = async ({ loadVerifiedResult }) => observed = await loadVerifiedResult();
  f.deps.getSavedStemRegistration = async () => ({ ...registration, receiptSha256: sha256Hex(Buffer.from(JSON.stringify(receipt))) });
  f.deps.getAsset = async id => {
    if (id === sourceAssetId) return f.asset;
    if (id === receiptId) { const bytes = Buffer.from(JSON.stringify(receipt)); return { id, sha256: sha256Hex(bytes), byteCount: bytes.length, contentType: 'application/json', blobName: 'synthetic-receipt', metadata: { kind: 'separation_manifest' }, provenance: { songId, jobId } }; }
    const output = receipt.assetManifest.find(item => item.assetId === id), stem = receipt.stems.find(item => item.name === output?.name);
    return stem ? { id, ...stem } : null;
  };
  f.deps.getSongAudioRegionSource = async (song, id) => { assert.equal(song, songId); const asset = await f.deps.getAsset(id); return asset ? { role: 'estimated_stem', sourceAssetId, asset, sampleCount: asset.sampleCount, decodeSampleRateHz: asset.sampleRateHz, fileName: 'synthetic.wav' } : null; };
  f.deps.downloadBlob = async () => ({ readableStreamBody: Readable.from([Buffer.from(JSON.stringify(receipt))]) });
  return { ...f, receipt, registration, observed: () => observed };
}

test('registered excerpt recovers exact local-zero 15 s outputs without new inference; legacy full-source receipt also recovers', async () => {
  for (const region of [sourceRegion, undefined]) {
    const f = await recoverFixture(region);
    await advanceStemSeparationStages({ allowDispatch: false }, f.deps);
    assert.equal(f.observed().status, 'succeeded'); assert.equal(f.counts().starts, 0);
    if (region) assert.deepEqual(f.observed().job.sourceRegion, region);
    else assert.equal(Object.hasOwn(f.observed().job, 'sourceRegion'), false);
  }
});

test('worker execution forwards the admitted exact region; whole-source execution still omits it', async () => {
  for (const region of [sourceRegion, undefined]) {
    const f = await recoverFixture(region), jobId = f.registration.jobId;
    let posts = 0, waits = 0, completed;
    f.deps.readContextualSeparationStage = async () => null;
    f.deps.startContextualSeparationStage = async ({ action, separationJobId, execute }) => {
      assert.equal(action.id, jobId); assert.equal(separationJobId, jobId);
      return completed = await execute();
    };
    f.deps.stemExecutor = {
      async dispatchStemRoute(request) {
        if (request.method === 'POST') {
          posts++; assert.deepEqual(request.body, { sourceAssetId, ...(region ? { sourceRegion: region } : {}) });
          assert.equal(request.idempotencyKey, input.idempotencyKey);
          return { body: { job: { id: jobId } } };
        }
        assert.equal(request.method, 'GET');
        const registration = await f.deps.getSavedStemRegistration();
        return { body: { job: { id: jobId, songId, sourceAssetId, sourceSha256: sourceHash, ...(region ? { sourceRegion: region } : {}), status: 'succeeded',
          stems: f.receipt.stems.map(stem => ({ ...stem, assetId: f.receipt.assetManifest.find(output => output.name === stem.name).assetId })),
          receipt: { ...f.receipt, receiptAssetId: registration.receiptAssetId, receiptSha256: registration.receiptSha256 } } } };
      },
      async waitForStemSeparation(id) { assert.equal(id, jobId); waits++; }
    };
    await advanceStemSeparationStages({ allowDispatch: true }, f.deps);
    assert.equal(posts, 1); assert.equal(waits, 1); assert.equal(completed.status, 'succeeded');
    assert.deepEqual(completed.job.sourceRegion, region);
  }
});

test('worker source/runtime preflight mismatch never sends even a private executor request', async () => {
  for (const changed of ['source', 'runtime']) {
    const f = await recoverFixture(sourceRegion); let completed;
    f.deps.readContextualSeparationStage = async () => null;
    f.deps.startContextualSeparationStage = async ({ execute }) => completed = await execute();
    f.deps.stemExecutor = { dispatchStemRoute: async () => assert.fail('changed preflight must not dispatch'), waitForStemSeparation: async () => assert.fail('must not wait') };
    if (changed === 'source') f.source.sampleCount++;
    else f.deps.stemCapability = async () => ({ ...capability, runtime: { ...capability.runtime, version: 'different' } });
    await advanceStemSeparationStages({ allowDispatch: true }, f.deps);
    assert.equal(completed.status, 'failed');
    assert.equal(completed.error.code, changed === 'source' ? 'stem_source_changed' : 'stem_runtime_changed');
  }
});

test('recovery rejects a whole-track output masquerading as excerpt', async () => {
  const f = await recoverFixture(sourceRegion); const wrongFrames = Math.round(frames / rate * 44100);
  f.receipt.separationManifest.alignment.sampleCount = wrongFrames;
  f.receipt.separationManifest.reconstruction.frames = wrongFrames;
  for (const stem of f.receipt.stems) stem.sampleCount = wrongFrames;
  for (const output of f.receipt.assetManifest) output.alignment.sampleCount = wrongFrames;
  await sweepFails({}, f.deps, error => error.code === 'stem_output_changed');
  assert.equal(f.counts().starts, 0);
});

test('recovery rejects a same-Song stem relinked to a different original parent, including legacy whole-source jobs', async () => {
  for (const region of [sourceRegion, undefined]) {
    const f = await recoverFixture(region), lookup = f.deps.getSongAudioRegionSource;
    f.deps.getSongAudioRegionSource = async (...args) => ({ ...await lookup(...args), sourceAssetId: stableUuid('wrong-original-parent') });
    await sweepFails({}, f.deps, error => error.code === 'stem_output_changed');
    assert.equal(f.counts().starts, 0);
  }
});

test('recovery validates original region in registration, receipt, alignment and each estimate', async t => {
  const mutations = {
    registration: f => { f.registration.sourceRegion = { ...sourceRegion, startSample: 0 }; },
    receipt: f => { delete f.receipt.sourceRegion; },
    manifest: f => { delete f.receipt.separationManifest.sourceRegion; },
    alignment: f => { f.receipt.separationManifest.alignment.originalSourceRegion = { ...sourceRegion, endSample: sourceRegion.endSample + 1 }; },
    measuredCrop: f => { f.receipt.processing.regionEvidence.sampleCount++; },
    recombine: f => { f.receipt.separationManifest.reconstruction.frames++; },
    output: f => { delete f.receipt.assetManifest[0].sourceRegion; },
    stem: f => { delete f.receipt.stems[0].sourceRegion; },
    outputAlignment: f => { f.receipt.assetManifest[0].alignment.destinationStartFrame++; },
    parentFrames: f => { f.source.sampleCount++; }
  };
  for (const [name, change] of Object.entries(mutations)) await t.test(name, async () => {
    const f = await recoverFixture(sourceRegion); change(f);
    await sweepFails({}, f.deps, error => ['stem_registration_changed', 'stem_receipt_changed', 'stem_output_changed', 'stem_source_changed'].includes(error.code));
    assert.equal(f.counts().starts, 0);
  });
});

test('saved range lookup uses same-Song original-parent derivations and preserves absent legacy region', async () => {
  const queries = [];
  class Request { input() { return this; } async query(sql) { queries.push(sql); return { recordset: [{ ChildAssetId: stableUuid('one'), DetailsJson: JSON.stringify({ sourceRegion }) }, { ChildAssetId: stableUuid('two'), DetailsJson: '{}' }] }; } }
  const result = await getSavedStemSourceRegions({ songId, sourceAssetId }, { database: fn => fn({}), RequestClass: Request });
  assert.deepEqual(result[0].sourceRegion, sourceRegion); assert.equal(Object.hasOwn(result[1], 'sourceRegion'), false);
  assert.match(queries[0], /s\.SongId=@song/); assert.match(queries[0], /s\.SourceAssetId=@source/); assert.match(queries[0], /htdemucs_estimated_stem/);
});

test('completed manifest ranges survive identical stem-byte deduplication across selections', async () => {
  const assetId = stableUuid('identical-silent-stem'), changedRegion = { ...sourceRegion, startSample: sourceRegion.startSample + 48000, endSample: sourceRegion.endSample + 48000 };
  class Request { input() { return this; } async query() { return { recordset: [
    { ChildAssetId: assetId, DerivationType: 'htdemucs_estimated_stem', DetailsJson: JSON.stringify({ sourceRegion }) },
    { ChildAssetId: stableUuid('new-excerpt-receipt'), DerivationType: 'htdemucs_separation_manifest', DetailsJson: JSON.stringify({ sourceRegion: changedRegion, outputAssetIds: [assetId, assetId, assetId, assetId] }) }
  ] }; } }
  const saved = await getSavedStemSourceRegions({ songId, sourceAssetId }, { database: fn => fn({}), RequestClass: Request });
  assert.equal(saved.length, 4); assert.deepEqual(saved[3], { assetId, sourceRegion: changedRegion });
  assert.equal(saved.some(item => item.sourceRegion.startSample === sourceRegion.startSample), false);
  const f = fixture();
  f.deps.listAudioWorkbench = async () => ({ assets: [{ role: 'estimated_stem', sourceAssetId, asset: { id: assetId } }] });
  f.deps.getSavedStemSourceRegions = async () => saved;
  await assert.rejects(() => admitStemSeparation({ ...input, sourceRegion: changedRegion }, f.deps), error => error.code === 'stem_estimates_already_saved');
  assert.equal((await admitStemSeparation(input, f.deps)).reused, false); // First writer's other-Song range is not a saved selection here.
});

test('saved six-output history is readable without widening current four-output separator registration', async () => {
  const outputAssetIds = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].map(name => stableUuid(`future-six-${name}`));
  class Request { input() { return this; } async query() { return { recordset: [{
    ChildAssetId: stableUuid('future-six-receipt'), DerivationType: 'htdemucs_separation_manifest',
    DetailsJson: JSON.stringify({ modelName: 'htdemucs_6s', sourceRegion, outputAssetIds })
  }] }; } }
  const saved = await getSavedStemSourceRegions({ songId, sourceAssetId }, { database: fn => fn({}), RequestClass: Request });
  assert.equal(saved.length, 6); assert.deepEqual(saved.map(item => item.assetId), outputAssetIds);
  assert.deepEqual(STEM_NAMES, ['drums', 'bass', 'other', 'vocals']);
});

test('an unparseable saved record is reported and does not block the next job in the sweep', async () => {
  const f = fixture();
  await admitStemSeparation({ ...input, notifyWorker: async () => ({}) }, f.deps);
  const good = [...f.records.values()][0].value.action.id, broken = stableUuid('broken-stage-record');
  const listAll = f.deps.store.listAll, read = f.deps.store.readVersioned; let reachedGood = false;
  f.deps.store.listAll = async () => ({ entries: [{ songId, candidateId: broken }, ...(await listAll()).entries], cursor: null });
  f.deps.store.readVersioned = async (song, id) => {
    if (id === broken) return JSON.parse('{"qualification":undefined}');
    if (id === good) reachedGood = true;
    return read(song, id);
  };
  const page = await advanceStemSeparationStages({ allowDispatch: false }, f.deps);
  assert.equal(reachedGood, true);
  assert.deepEqual(page.errors.map(item => [item.candidateId, item.code]), [[broken, 'stem_stage_unreadable']]);
  assert.equal(page.pending, true); assert.equal(f.counts().starts, 0);
});
