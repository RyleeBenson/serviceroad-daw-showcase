import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { dispatchStemRoute } from '../src/stem-api.mjs';
import { admitStemSeparation, advanceStemSeparationStages, listDurableStemSeparations } from '../src/stem-stage-jobs.mjs';
import { getSavedStemSourceRegions } from '../src/stem-registration-repository.mjs';
import { STEM_LIMITS } from '../src/stem-runtime.mjs';

import { STEM_SIX_MODEL, STEM_MODEL, stemModelSpec } from '../src/stem-models.mjs';
// The sweep reports a bad record and keeps going instead of throwing.
async function sweepFails(options, deps, predicate) {
  const page = await advanceStemSeparationStages(options, deps);
  assert.equal(page.errors.length, 1); assert.equal(page.pending, true);
  assert.ok(predicate(page.errors[0].error), page.errors[0].code);
}

const modelName = 'htdemucs_6s', names = stemModelSpec(modelName).names;
const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const sourceRegion = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
const input = { modelName, songId, sourceAssetId, sourceRegion, idempotencyKey: 'durable-region-request' };
const sourceHash = 'a'.repeat(64), frames = 11356800, rate = 48000;
const capability = { available: true, modelName, stemNames: names, model: STEM_SIX_MODEL, runtime: { version: 'synthetic', sha256: 'b'.repeat(64), backend: 'cpu' }, qualification: { syntheticOnly: true } };
const hash = value => sha256Hex(stableJson(value));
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

async function recoverFixture(region) {
  const f = fixture(); const accepted = await admitStemSeparation({ ...input, sourceRegion: region }, f.deps), jobId = accepted.job.id;
  const sampleCount = region ? 661500 : Math.round(frames / rate * 44100), optional = region ? { sourceRegion: region } : {};
  const stems = names.map((name, index) => ({ name, estimated: true, sha256: String(index + 1).repeat(64), byteCount: sampleCount * 8 + 44, sampleRateHz: 44100, sampleCount, ...optional }));
  const receipt = { family: 'htdemucs_6stems', modelName, sourceAssetId, sourceSha256: sourceHash, songId, jobId, ...optional, model: capability.model, runtime: capability.runtime,
    processing: region ? { regionEvidence: { sourceRegion: region, sampleCount: region.endSample - region.startSample, originalSourceHashVerified: true } } : {},
    separationManifest: { targets: names, complete: true, ...optional, alignment: { policy: region ? 'original_source_region_to_output_zero' : 'shared_normalized_source_frame_zero',
      ...(region ? { originalSourceRegion: region } : {}), sourceStartFrame: 0, destinationStartFrame: 0, sampleRateHz: 44100, sampleCount, allOutputFramesEqual: true, noTrimOrPad: true },
      reconstruction: { rateHz: 44100, sumPolicy: 'unity_sum_all_six_no_normalization', ...(region ? { sourceRegion: region, reference: 'actual_normalized_pcm16_source_region' } : {}), frames: sampleCount } }, stems,
    assetManifest: stems.map(stem => ({ name: stem.name, assetId: stableUuid(`recovered-${stem.name}`), sha256: stem.sha256, ...optional })) };
  if (region) for (const output of receipt.assetManifest) output.alignment = structuredClone(receipt.separationManifest.alignment);
  const receiptId = stableUuid('registered-receipt');
  const registration = { modelName, outputRoles: receipt.assetManifest.map(({name,assetId,sha256}) => ({name,assetId,sha256})), jobId, sourceSha256: sourceHash, ...optional, outputAssetIds: receipt.assetManifest.map(output => output.assetId), receiptAssetId: receiptId, registeredAt: '2026-10-29T00:00:00Z' };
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

test('durable six binds model + range, exact targets and model pin; old four remains distinct and same-key changes conflict', async () => {
  const f = fixture(), first = await admitStemSeparation(input, f.deps);
  assert.equal(first.job.modelName, modelName); assert.deepEqual(first.job.sourceRegion, sourceRegion);
  const value = [...f.records.values()][0].value;
  assert.deepEqual(value.action.realizationContext.targets, names);
  assert.deepEqual(value.action.input.runtimeIdentity.model, STEM_SIX_MODEL);
  const reads = f.counts().runtimeReads;
  assert.equal((await admitStemSeparation(input, f.deps)).reused, true);
  assert.equal(f.counts().runtimeReads, reads);
  await assert.rejects(() => admitStemSeparation({ ...input, modelName: undefined }, f.deps), error => error.code === 'idempotency_conflict');
  await assert.rejects(() => admitStemSeparation({ ...input, sourceRegion: undefined }, f.deps), error => error.code === 'idempotency_conflict');
  f.deps.stemCapability = async query => { assert.equal(query, undefined); return { ...capability, modelName: undefined, stemNames: names.slice(0, 4), model: STEM_MODEL }; };
  const four = await admitStemSeparation({ ...input, modelName: undefined, idempotencyKey: 'explicit-four-distinct-key' }, f.deps);
  assert.notEqual(four.job.id, first.job.id); assert.equal(Object.hasOwn(four.job, 'modelName'), false);
  assert.equal(f.counts().starts, 0);
});

test('six admission fails closed on disabled/missing/wrong capability before saving a request', async () => {
  for (const changed of [{ available: false, state: 'disabled' }, { modelName: undefined }, { model: STEM_MODEL }, { stemNames: names.slice(0, 4) }]) {
    const f = fixture(); f.deps.stemCapability = async query => { assert.deepEqual(query, { modelName }); return { ...capability, ...changed }; };
    await assert.rejects(() => admitStemSeparation(input, f.deps), error => error.code === 'stem_unavailable');
    assert.equal(f.counts().writes, 0); assert.equal(f.counts().starts, 0);
  }
});

test('saved four estimates do not block explicit six of same source+range, but saved six does', async () => {
  const f = fixture(), assetId = stableUuid('previous-four-stem');
  f.deps.listAudioWorkbench = async () => ({ assets: [{ role: 'estimated_stem', sourceAssetId, asset: { id: assetId } }] });
  f.deps.getSavedStemSourceRegions = async () => [{ assetId, sourceRegion }];
  assert.equal((await admitStemSeparation(input, f.deps)).reused, false);
  const duplicate = fixture(); duplicate.deps.listAudioWorkbench = f.deps.listAudioWorkbench;
  duplicate.deps.getSavedStemSourceRegions = async () => [{ assetId, sourceRegion, modelName }];
  await assert.rejects(() => admitStemSeparation(input, duplicate.deps), error => error.code === 'stem_estimates_already_saved');
});

test('executor API accepts only selected installed model and forwards exact parent interval', async () => {
  const f = fixture(); let start;
  f.deps.jobs = { start: async request => { start = request; return { job: { id: stableUuid('api-six-job') }, reused: false }; } };
  const route = { method: 'POST', pathname: `/v1/songs/${songId}/stem-separations`, body: { sourceAssetId, sourceRegion, modelName }, idempotencyKey: input.idempotencyKey };
  assert.equal((await dispatchStemRoute(route, f.deps)).status, 202);
  assert.deepEqual(start, { ...input, sourceSha256: sourceHash });
  for (const value of ['htdemucs_6stems', 'guitar', null]) await assert.rejects(() => dispatchStemRoute({ ...route, body: { ...route.body, modelName: value } }, f.deps), error => error.code === 'invalid_stem_model');
  await assert.rejects(() => dispatchStemRoute({ ...route, body: { ...route.body, stemNames: ['guitar'] } }, f.deps), error => error.code === 'invalid_stem_request');
});

test('committed six excerpt and whole-source results recover exact named outputs without probing or inference', async () => {
  for (const region of [sourceRegion, undefined]) {
    const f = await recoverFixture(region);
    f.deps.stemCapability = async () => assert.fail('retained recovery must not probe current runtime');
    await advanceStemSeparationStages({ allowDispatch: false }, f.deps);
    assert.equal(f.observed().status, 'succeeded'); assert.equal(f.observed().job.modelName, modelName);
    assert.equal(f.observed().job.stems.length, 6); assert.deepEqual(f.observed().job.sourceRegion, region); assert.equal(f.counts().starts, 0);
  }
});

test('six recovery rejects changed model, target map, missing output or false recombination without replay', async t => {
  const mutations = {
    registrationModel: f => { delete f.registration.modelName; },
    outputRole: f => { f.registration.outputRoles[4].name = 'other'; },
    outputHash: f => { f.registration.outputRoles[4].sha256 = 'f'.repeat(64); },
    nullRole: f => { f.registration.outputRoles[4] = null; },
    missingOutput: f => { f.registration.outputAssetIds.pop(); },
    receiptModel: f => { f.receipt.model = STEM_MODEL; },
    receiptName: f => { delete f.receipt.modelName; },
    receiptFamily: f => { f.receipt.family = 'htdemucs'; },
    receiptTargets: f => { f.receipt.separationManifest.targets = names.slice(0, 4); },
    sumFour: f => { f.receipt.separationManifest.reconstruction.sumPolicy = 'unity_sum_all_four_no_normalization'; },
    wrongParent: f => { const get = f.deps.getSongAudioRegionSource; f.deps.getSongAudioRegionSource = async (...args) => ({ ...await get(...args), sourceAssetId: stableUuid('wrong-parent') }); }
  };
  for (const [name, mutate] of Object.entries(mutations)) await t.test(name, async () => {
    const f = await recoverFixture(sourceRegion); mutate(f);
    await sweepFails({ allowDispatch: false }, f.deps, error => ['stem_registration_changed', 'stem_receipt_changed', 'stem_output_changed'].includes(error.code));
    assert.equal(f.counts().starts, 0);
  });
});

test('worker forwards frozen six model and region and requires complete model-specific result', async () => {
  const f = await recoverFixture(sourceRegion), jobId = f.registration.jobId; let posts = 0, completed;
  f.deps.readContextualSeparationStage = async () => null;
  f.deps.startContextualSeparationStage = async ({ action, execute }) => { assert.equal(action.input.modelName, modelName); completed = await execute(); return completed; };
  f.deps.stemExecutor = {
    async dispatchStemRoute(request) {
      if (request.method === 'POST') { posts++; assert.deepEqual(request.body, { sourceAssetId, modelName, sourceRegion }); return { body: { job: { id: jobId } } }; }
      const registration = await f.deps.getSavedStemRegistration();
      return { body: { job: { id: jobId, songId, sourceAssetId, sourceSha256: sourceHash, modelName, sourceRegion, status: 'succeeded',
        stems: f.receipt.stems.map(stem => ({ ...stem, assetId: f.receipt.assetManifest.find(output => output.name === stem.name).assetId })),
        receipt: { ...f.receipt, receiptAssetId: registration.receiptAssetId, receiptSha256: registration.receiptSha256 } } } };
    }, async waitForStemSeparation(id) { assert.equal(id, jobId); }
  };
  await advanceStemSeparationStages({ allowDispatch: true }, f.deps);
  assert.equal(posts, 1); assert.equal(completed.status, 'succeeded'); assert.equal(completed.job.modelName, modelName);
});
