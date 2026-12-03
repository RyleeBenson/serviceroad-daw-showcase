import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid } from '../src/domain.mjs';
import { admitStemSeparation, advanceStemSeparationStages, listDurableStemSeparations } from '../src/stem-stage-jobs.mjs';
import { startContextualSeparationStage, settleUnknownSeparationStage, readContextualSeparationStage } from '../src/contextual-part-stage.mjs';
import { STEM_SW_MODEL, STEM_SIX_MODEL, stemModelSpec } from '../src/stem-models.mjs';

// A failed T4 split must not hold the one-at-a-time separator slot forever.
// Its GPU job is keyed by the input hash, so retrying reuses the saved output.

const songId = '22222222-2222-4222-8222-222222222222', sourceAssetId = '33333333-3333-4333-8333-333333333333';
const sourceRegion = { startSample: 0, endSample: 11356800, sampleRateHz: 48000 };
const sourceHash = 'a'.repeat(64), frames = 11356800, rate = 48000;
const runtime = { version: 'synthetic', sha256: 'b'.repeat(64), backend: 'cuda-t4' };
const capabilities = {
  bs_roformer_sw: { available: true, modelName: 'bs_roformer_sw', model: STEM_SW_MODEL, stemNames: stemModelSpec('bs_roformer_sw').names, runtime, qualification: { state: 'remote_provisional' } },
  htdemucs_6s: { available: true, modelName: 'htdemucs_6s', model: STEM_SIX_MODEL, stemNames: stemModelSpec('htdemucs_6s').names, runtime, qualification: { syntheticOnly: true } }
};

function memoryStore() {
  const records = new Map(); let writes = 0;
  const key = (song, id) => `${song}/${id}`;
  return {
    records,
    async readVersioned(song, id) { const record = records.get(key(song, id)); return record ? JSON.parse(JSON.stringify(record)) : null; },
    async compareAndSwap(song, id, etag, value) {
      const old = records.get(key(song, id)); if ((old?.etag ?? null) !== etag) return false;
      records.set(key(song, id), { etag: String(++writes), value: JSON.parse(JSON.stringify(value)) }); return true;
    },
    async list(song) { return { candidateIds: [...records.values()].filter(record => record.value.action?.songId === song).map(record => record.value.action.id), cursor: null }; },
    async listAll() { return { entries: [...records.values()].filter(record => record.value.action).map(record => ({ songId: record.value.action.songId, candidateId: record.value.action.id })), cursor: null }; }
  };
}

function fixture(modelName) {
  const stems = memoryStore(), stages = memoryStore();
  const asset = { id: sourceAssetId, sha256: sourceHash, byteCount: 12345, contentType: 'audio/mpeg', durationMs: 236600 };
  const source = { role: 'source', asset, decodeSampleRateHz: rate, sampleCount: frames };
  let posts = 0;
  const deps = { store: stems, config: { production: false, providerDispatchEnabled: true },
    getSong: async () => ({ id: songId }), getAsset: async id => ({ ...asset, id }), getSongAudioSource: async () => source,
    stemCapability: async () => capabilities[modelName], listAudioWorkbench: async () => ({ assets: [] }), getSavedStemSourceRegions: async () => [],
    readContextualSeparationStage: action => readContextualSeparationStage(action, { store: stages }),
    startContextualSeparationStage: options => startContextualSeparationStage(options, { store: stages }),
    settleUnknownSeparationStage: options => settleUnknownSeparationStage(options, { store: stages }),
    // No registration exists in these fixtures, so recovery finds nothing and the split settles.
    reconcileCompletedSeparationStage: async () => null,
    stemExecutor: {
      // The executor's job: it ran, produced six files, and none passed the check.
      async dispatchStemRoute(request) {
        const id = request.method === 'POST' ? stableUuid(`job:${request.idempotencyKey}`) : request.pathname.split('/').at(-1);
        if (request.method === 'POST') { posts++; return { body: { job: { id: deps.jobIds.get(request.idempotencyKey) } } }; }
        const admitted = [...deps.jobIds.values()].find(value => value === id) ?? id;
        return { body: { job: { id: admitted, songId, sourceAssetId, sourceSha256: sourceHash, modelName, sourceRegion, status: 'failed',
          error: { code: 'stem_failed', message: 'Estimated stem must contain float32 stereo samples.' },
          partialEvidence: { completed: false, reason: 'output_verification_failed', producedFiles: ['guitar.wav'], verifiedStems: [] } } } };
      },
      async waitForStemSeparation() {}
    },
    jobIds: new Map() };
  async function admit(idempotencyKey) {
    const { job } = await admitStemSeparation({ songId, sourceAssetId, sourceRegion, modelName, idempotencyKey, notifyWorker: async () => ({}) }, deps);
    deps.jobIds.set(idempotencyKey, job.id); return job;
  }
  const slot = () => [...stages.records.values()].find(record => record.value.active !== undefined)?.value ?? null;
  const settle = async () => { await advanceStemSeparationStages({ allowDispatch: true }, deps); await new Promise(resolve => setTimeout(resolve, 20)); };
  return { deps, stems, stages, admit, slot, settle, posts: () => posts };
}

test('a failed T4 split is final: it frees the slot, and the retry request runs next', async () => {
  const f = fixture('bs_roformer_sw');
  const first = await f.admit('split:whole:sw');
  await f.settle();
  assert.equal((await f.deps.readContextualSeparationStage((await f.stems.readVersioned(songId, first.id)).value.action)).status, 'failed');
  assert.equal(f.slot().active, false);
  // Create's Split chains a new request after the failed one; it takes the slot.
  const retry = await f.admit(`split:whole:sw:after:${first.id}`);
  await f.settle();
  assert.equal(f.slot().actionId, retry.id);
  assert.equal(f.posts(), 2);
});

test('a T4 split already saved as unknown (before this fix) settles once and releases its slot', async () => {
  const f = fixture('bs_roformer_sw');
  const job = await f.admit('split:whole:sw');
  const action = (await f.stems.readVersioned(songId, job.id)).value.action;
  // Reproduce the stuck production state: unknown result, slot still held.
  await startContextualSeparationStage({ action, separationJobId: job.id, execute: async () => ({ status: 'outcome_unknown', stage: 'separation',
    job: { id: job.id, status: 'outcome_unknown', error: { code: 'stem_failed', message: 'Estimated stem must contain float32 stereo samples.' } } }) }, { store: f.stages });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.slot().active, true);
  await f.settle();
  const stage = await readContextualSeparationStage(action, { store: f.stages });
  assert.equal(stage.status, 'failed'); assert.equal(stage.job.error.code, 'stem_failed');
  assert.equal(f.slot().active, false);
  assert.equal(f.posts(), 0, 'settling never re-runs the separation');
  const record = [...f.stages.records.values()].find(item => item.value.actionId === job.id && item.value.separationJobId).value;
  assert.equal(record.priorResult.status, 'outcome_unknown', 'the original unknown result is kept');
});

test('settling never releases a slot owned by a different split', async () => {
  const f = fixture('bs_roformer_sw');
  const a = await f.admit('split:a:sw'), b = await f.admit('split:b:sw');
  const actionA = (await f.stems.readVersioned(songId, a.id)).value.action, actionB = (await f.stems.readVersioned(songId, b.id)).value.action;
  const unknown = id => async () => ({ status: 'outcome_unknown', stage: 'separation', job: { id, status: 'outcome_unknown', error: { code: 'stem_failed' } } });
  await startContextualSeparationStage({ action: actionA, separationJobId: a.id, execute: unknown(a.id) }, { store: f.stages });
  await new Promise(resolve => setTimeout(resolve, 20));
  // B can't start while A holds the slot; force B's stage to unknown without the slot.
  await f.stages.compareAndSwap(songId, b.id, null, { ...(await f.stages.readVersioned(songId, a.id)).value, actionId: b.id, separationJobId: b.id,
    bindingSha256: (await import('../src/domain.mjs')).sha256Hex((await import('../src/domain.mjs')).stableJson({ actionId: actionB.id, songId: actionB.songId, baseRevisionId: actionB.baseRevisionId,
      sourceDocumentSha256: actionB.sourceDocumentSha256, input: actionB.input, context: actionB.realizationContext })) });
  await settleUnknownSeparationStage({ action: actionB, result: { status: 'failed', stage: 'separation' } }, { store: f.stages });
  assert.equal(f.slot().active, true); assert.equal(f.slot().actionId, a.id);
});

test('CPU six-stem failures with retained files stay unknown (unchanged)', async () => {
  const f = fixture('htdemucs_6s');
  f.deps.reconcileCompletedSeparationStage = async () => null;
  const job = await f.admit('split:whole:six');
  await f.settle();
  const action = (await f.stems.readVersioned(songId, job.id)).value.action;
  assert.equal((await readContextualSeparationStage(action, { store: f.stages })).status, 'outcome_unknown');
  assert.equal(f.slot().active, true);
  await f.settle();
  assert.equal(f.slot().active, true, 'a later sweep does not settle a CPU split either');
});

test('a T4 split stranded by a worker restart (no saved result) settles and frees the slot; its retry can reuse the run', async () => {
  const f = fixture('bs_roformer_sw');
  const job = await f.admit('split:stranded:sw');
  const action = (await f.stems.readVersioned(songId, job.id)).value.action;
  // What a worker that died mid-run leaves behind: an armed stage with no result, past its deadline, still holding the slot.
  const { sha256Hex, stableJson } = await import('../src/domain.mjs');
  const bindingSha256 = sha256Hex(stableJson({ actionId: action.id, songId: action.songId, baseRevisionId: action.baseRevisionId, sourceDocumentSha256: action.sourceDocumentSha256, input: action.input, context: action.realizationContext }));
  const armedAt = new Date(Date.now() - 40 * 60 * 1000), deadline = new Date(armedAt.getTime() + 30 * 60 * 1000).toISOString();
  await f.stages.compareAndSwap(action.songId, action.id, null, { schemaVersion: 1, actionId: action.id, songId: action.songId, bindingSha256, separationJobId: job.id,
    processIdentity: 'a-dead-worker', armedAt: armedAt.toISOString(), deadline, result: null });
  await f.stages.compareAndSwap(stableUuid('contextual-part-separator-capacity-song-v1'), stableUuid('contextual-part-separator-capacity-v1'), null,
    { schemaVersion: 1, active: true, actionId: action.id, songId: action.songId, processIdentity: 'a-dead-worker', bindingSha256, deadline });
  assert.equal(f.slot().active, true);
  await settleUnknownSeparationStage({ action, result: { status: 'failed', stage: 'separation' } }, { store: f.stages });
  assert.equal(f.slot().active, false);
  assert.equal((await readContextualSeparationStage(action, { store: f.stages })).status, 'failed');
  assert.equal(f.posts(), 0);
});

test('a stranded T4 split settled by the sweep still lists and replays (no half-made job record)', async () => {
  const f = fixture('bs_roformer_sw');
  const job = await f.admit('split:stranded-sweep:sw');
  const action = (await f.stems.readVersioned(songId, job.id)).value.action;
  const { sha256Hex, stableJson } = await import('../src/domain.mjs');
  const bindingSha256 = sha256Hex(stableJson({ actionId: action.id, songId: action.songId, baseRevisionId: action.baseRevisionId, sourceDocumentSha256: action.sourceDocumentSha256, input: action.input, context: action.realizationContext }));
  const armedAt = new Date(Date.now() - 40 * 60 * 1000), deadline = new Date(armedAt.getTime() + 30 * 60 * 1000).toISOString();
  await f.stages.compareAndSwap(action.songId, action.id, null, { schemaVersion: 1, actionId: action.id, songId: action.songId, bindingSha256, separationJobId: job.id, processIdentity: 'a-dead-worker', armedAt: armedAt.toISOString(), deadline, result: null });
  await f.stages.compareAndSwap(stableUuid('contextual-part-separator-capacity-song-v1'), stableUuid('contextual-part-separator-capacity-v1'), null, { schemaVersion: 1, active: true, actionId: action.id, songId: action.songId, processIdentity: 'a-dead-worker', bindingSha256, deadline });
  const page = await advanceStemSeparationStages({ allowDispatch: false }, f.deps);
  assert.deepEqual(page.errors, []);
  assert.equal(f.slot().active, false);
  const listed = await listDurableStemSeparations(songId, f.deps);
  assert.equal(listed.find(item => item.id === job.id).status, 'failed');
  assert.equal(listed.find(item => item.id === job.id).modelName, 'bs_roformer_sw');
  assert.equal(f.posts(), 0);
});

test('outputs registered before the worker died are recovered instead of settled as failed', async () => {
  const f = fixture('bs_roformer_sw');
  const job = await f.admit('split:registered:sw');
  const action = (await f.stems.readVersioned(songId, job.id)).value.action;
  await startContextualSeparationStage({ action, separationJobId: job.id, execute: async () => ({ status: 'outcome_unknown', stage: 'separation', job: { id: job.id, status: 'outcome_unknown', error: { code: 'stem_interrupted' } } }) }, { store: f.stages });
  await new Promise(resolve => setTimeout(resolve, 20));
  let settled = false;
  f.deps.reconcileCompletedSeparationStage = async () => ({ status: 'succeeded', stage: 'separation', job: { id: job.id, status: 'succeeded' } });
  f.deps.settleUnknownSeparationStage = async () => { settled = true; return { status: 'failed' }; };
  await advanceStemSeparationStages({ allowDispatch: false }, f.deps);
  assert.equal(settled, false);
});
