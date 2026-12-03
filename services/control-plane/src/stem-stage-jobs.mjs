import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { getAsset, getSong } from './repository.mjs';
import { getSongAudioSource, getSongAudioRegionSource, listAudioWorkbench } from './audio-repository.mjs';
import { stemCapability, STEM_NAMES, STEM_LIMITS } from './stem-runtime.mjs';
import { readContextualSeparationStage, startContextualSeparationStage, reconcileCompletedSeparationStage, settleUnknownSeparationStage } from './contextual-part-stage.mjs';
import { normalizeStemModelName, stemModelSpec, exactStemNames } from './stem-models.mjs';
import { validateStemSourceRegion, sameStemSourceRegion } from './stem-region.mjs';
import { getSavedStemRegistration, getSavedStemSourceRegions } from './stem-registration-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { persistWithQueueWake } from './queue-wake.mjs';

const VERSION = 'normal-four-category-estimated-separation-v1';
const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message, status = 409) => { throw new HttpError(status, code, message); };
const allowedTypes = new Set(['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a']);
let configuredStore;
const defaultStore = () => configuredStore ??= createProductionStageStore({ production: true,
  storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential(), namespace: 'stem-separation-stages' });
const defaults = { config, getAsset, getSong, getSongAudioSource, getSongAudioRegionSource, listAudioWorkbench, stemCapability,
  readContextualSeparationStage, startContextualSeparationStage, reconcileCompletedSeparationStage, settleUnknownSeparationStage, getSavedStemRegistration, getSavedStemSourceRegions, downloadBlob };
const runtimeIdentity = capability => ({ model: capability.model, runtime: capability.runtime, qualification: capability.qualification });

function validateRecord(record, songId, id) {
  const value = record?.value;
  if (!value) return null;
  if (value.version !== VERSION || !same(value.action?.songId, songId) || !same(value.action?.id, id)
      || value.actionSha256 !== hash(value.action) || value.action.realizationContext?.version !== VERSION
      || value.action.input?.type !== 'normal_stem_separation'
      || value.action.sourceDocumentSha256 !== hash(value.action.source)
      || !same(value.action.source?.assetId, value.sourceAssetId) || value.sourceSha256 !== value.action.source.sha256) {
    fail('stem_stage_changed', 'The retained estimate request does not match its saved source identity. Nothing was repeated.');
  }
  const modelName = normalizeStemModelName(value.action.input.modelName);
  if (modelName && (hash(value.action.input.runtimeIdentity?.model) !== hash(stemModelSpec(modelName).model) || !exactStemNames(value.action.realizationContext?.targets, modelName))) fail('stem_stage_changed', 'The retained six-stem request no longer names its exact installed model targets.');
  validateStemSourceRegion(value.action.input.sourceRegion, { sampleCount: value.action.source.endSample, sampleRateHz: value.action.source.sampleRateHz });
  return value;
}
async function sourceSnapshot(songId, assetId, deps) {
  const [source, asset] = await Promise.all([deps.getSongAudioSource(songId, assetId), deps.getAsset(assetId)]);
  if (!source || source.role !== 'source' || !asset || source.asset.sha256 !== asset.sha256) fail('stem_source_missing', 'Choose a saved parent recording from this Song.', 404);
  if (!allowedTypes.has(asset.contentType?.split(';')[0])) fail('unsupported_audio_type', 'Select a saved WAV, MP3 or M4A recording.', 415);
  const frames = source.sampleCount, rate = source.decodeSampleRateHz;
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(rate) || rate < 1
      || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > STEM_LIMITS.maxInputBytes
      || frames / rate > STEM_LIMITS.maxDurationSeconds || !/^[a-f0-9]{64}$/.test(asset.sha256 ?? '')) fail('stem_source_out_of_bounds', 'The complete recording needs exact decoded frames within the installed separator limits.', 413);
  return { assetId, sha256: asset.sha256, byteCount: asset.byteCount, sampleRateHz: rate, startSample: 0, endSample: frames };
}
async function observe(value, deps) {
  const stage = value.terminal ?? await deps.readContextualSeparationStage(value.action);
  const blocker = stage?.blocker ?? (!stage ? value.waitingCondition?.message : null);
  if (stage?.job) {
    if (!sameStemSourceRegion(stage.job.sourceRegion, value.action.input.sourceRegion) || normalizeStemModelName(stage.job.modelName) !== normalizeStemModelName(value.action.input.modelName)) fail('stem_result_changed', 'The retained result belongs to a different source selection.');
    return structuredClone(stage.job);
  }
  const status = !stage || stage.status === 'queued' ? 'accepted' : stage.status;
  return { id: value.action.id, songId: value.action.songId, sourceAssetId: value.sourceAssetId, sourceSha256: value.sourceSha256,
    status, estimated: true, ...(value.action.input.modelName ? { modelName: value.action.input.modelName } : {}), ...(value.action.input.sourceRegion ? { sourceRegion: structuredClone(value.action.input.sourceRegion) } : {}), createdAt: value.createdAt, updatedAt: stage?.completedAt ?? value.createdAt, stems: [],
    ...(blocker ? { error: { code: stage?.error?.code ?? value.waitingCondition?.code ?? 'stem_stage_observation', message: blocker } } : {}),
    durable: true, executionAuthority: 'shared_blob_cas', automaticRetry: false };
}

/** Normal app admission persists the exact request before waking the existing
 * worker. Neither POST nor GET starts a local model process in the API container. */
export async function admitStemSeparation({ songId, sourceAssetId, sourceRegion, modelName, idempotencyKey, notifyWorker = async () => ({ state: 'not_configured' }) }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = dependencies.store ?? defaultStore();
  songId = requireUuid(songId, 'songId'); sourceAssetId = requireUuid(sourceAssetId, 'sourceAssetId');
  if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) fail('invalid_idempotency_key', 'Idempotency-Key must contain 8–160 printable characters.', 400);
  sourceRegion = validateStemSourceRegion(sourceRegion);
  modelName = normalizeStemModelName(modelName);
  const spec = stemModelSpec(modelName);
  if (!await deps.getSong(songId)) fail('not_found', 'Song was not found.', 404);
  const id = stableUuid(`stem:${songId}:${idempotencyKey}`);
  const existing = validateRecord(await store.readVersioned(songId, id), songId, id);
  if (existing) {
    if (!same(existing.sourceAssetId, sourceAssetId) || !sameStemSourceRegion(existing.action.input.sourceRegion, sourceRegion) || normalizeStemModelName(existing.action.input.modelName) !== modelName) fail('idempotency_conflict', 'This estimate request key belongs to a different recording.');
    const job = await observe(existing, deps);
    if (['accepted', 'running'].includes(job.status)) await notifyWorker();
    return { job, reused: true };
  }
  assertProviderDispatchEnabled(deps.config);
  const source = await sourceSnapshot(songId, sourceAssetId, deps);
  sourceRegion = validateStemSourceRegion(sourceRegion, { sampleCount: source.endSample, sampleRateHz: source.sampleRateHz });
  const capability = await deps.stemCapability(modelName ? { modelName } : undefined);
  if (modelName && (capability.modelName !== modelName || hash(capability.model) !== hash(spec.model) || !exactStemNames(capability.stemNames, modelName))) fail('stem_unavailable', 'The requested six-stem model and target contract are not installed.', 503);
  if (!capability.available) fail('stem_unavailable', capability.diagnostic || 'The installed separator is unavailable.', 503);
  // Already registered estimates may predate durable jobs. Keep them available
  // rather than treat a vanished local spool as permission for fresh inference.
  const catalog = await deps.listAudioWorkbench(songId);
  const estimates = catalog.assets?.filter(item => item.role === 'estimated_stem' && same(item.sourceAssetId, sourceAssetId)) ?? [];
  if (estimates.length) {
    const savedRegions = await deps.getSavedStemSourceRegions({ songId, sourceAssetId });
    if (estimates.some(item => {
      const linked = savedRegions.filter(saved => same(saved.assetId, item.asset.id));
      return linked.length ? linked.some(saved => sameStemSourceRegion(saved.sourceRegion, sourceRegion) && normalizeStemModelName(saved.modelName) === modelName) : sourceRegion === undefined && modelName === undefined;
    })) fail('stem_estimates_already_saved', 'This exact recording selection already has saved estimates. Use Available Song audio; missing old local job history is not permission to repeat separation.');
  }
  const createdAt = new Date().toISOString();
  const action = { id, songId, baseRevisionId: null, sourceDocumentSha256: hash(source), source,
    requestedRole: modelName ? 'drums_bass_other_vocals_guitar_piano_estimates' : 'drums_bass_other_vocals_estimates',
    input: { type: 'normal_stem_separation', generationId: null, idempotencyKey, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), runtimeIdentity: runtimeIdentity(capability) },
    realizationContext: { version: VERSION, automatic: false, sourceRecordingPreserved: true, originalClipsReplaced: false,
      newComposition: false, independentOriginalStems: false, targets: [...spec.names] } };
  const value = { version: VERSION, action, actionSha256: hash(action), sourceAssetId, sourceSha256: source.sha256, createdAt, terminal: null };
  const { result, workerWake } = await persistWithQueueWake(async () => {
    const created = await store.compareAndSwap(songId, id, null, value);
    const saved = validateRecord(await store.readVersioned(songId, id), songId, id);
    if (saved && (!same(saved.sourceAssetId, sourceAssetId) || !sameStemSourceRegion(saved.action.input.sourceRegion, sourceRegion) || normalizeStemModelName(saved.action.input.modelName) !== modelName)) fail('idempotency_conflict', 'This estimate request key belongs to a different recording selection.');
    if (!saved || saved.actionSha256 !== value.actionSha256) fail('stem_admission_unconfirmed', 'Estimate admission did not match the exact saved source and runtime. Nothing was started by this request.');
    return { job: await observe(saved, deps), reused: !created };
  }, notifyWorker, deps.config);
  return { ...result, workerWake };
}
export async function getDurableStemSeparation(songId, id, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = dependencies.store ?? defaultStore();
  const value = validateRecord(await store.readVersioned(songId, id), songId, id);
  return value ? observe(value, deps) : null;
}
export async function listDurableStemSeparations(songId, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = dependencies.store ?? defaultStore(), jobs = [];
  let cursor = null;
  do {
    const page = await store.list(songId, { limit: 100, cursor });
    for (const id of page.candidateIds) {
      const value = validateRecord(await store.readVersioned(songId, id), songId, id);
      if (value) jobs.push(await observe(value, deps));
    }
    cursor = page.cursor;
    if (cursor && jobs.length >= 1000) fail('stem_history_bound', 'Estimate history exceeds this view’s bounded scan. Existing jobs were not repeated.');
  } while (cursor);
  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function completedLocalResult(value, job, deps) {
  const { action } = value, sourceRegion = action.input.sourceRegion, modelName = normalizeStemModelName(action.input.modelName), spec = stemModelSpec(modelName);
  const expectedDuration = sourceRegion ? (sourceRegion.endSample - sourceRegion.startSample) / sourceRegion.sampleRateHz : (action.source.endSample - action.source.startSample) / action.source.sampleRateHz;
  if (!job || !same(job.id, action.id) || !same(job.songId, action.songId) || !same(job.sourceAssetId, action.source.assetId)
      || job.sourceSha256 !== action.source.sha256 || !sameStemSourceRegion(job.sourceRegion, sourceRegion) || normalizeStemModelName(job.modelName) !== modelName) fail('stem_result_changed', 'The local result no longer matches its owned saved request.');
  if (job.status !== 'succeeded') {
    // A failed T4 split is final: its GPU job is keyed by the input hash and
    // never starts twice, so a retry reuses the saved output, not the GPU.
    const status = (spec.remote ? ['failed', 'recovery_required', 'interrupted'].includes(job.status) : job.status === 'failed' && !job.partialEvidence && !job.retained) ? 'failed' : 'outcome_unknown';
    return { status, stage: 'separation', job: { ...job, status, durable: true, automaticRetry: false } };
  }
  const receipt = job.receipt, alignment = receipt?.separationManifest?.alignment;
  if (sourceRegion && (!sameStemSourceRegion(receipt?.sourceRegion, sourceRegion)
      || !sameStemSourceRegion(receipt?.separationManifest?.sourceRegion, sourceRegion)
      || !sameStemSourceRegion(alignment?.originalSourceRegion, sourceRegion)
      || alignment?.policy !== 'original_source_region_to_output_zero' || alignment?.sampleRateHz !== 44100
      || receipt.processing?.regionEvidence?.sampleCount !== sourceRegion.endSample - sourceRegion.startSample
      || receipt.processing?.regionEvidence?.originalSourceHashVerified !== true
      || !sameStemSourceRegion(receipt.processing?.regionEvidence?.sourceRegion, sourceRegion)
      || !sameStemSourceRegion(receipt.separationManifest?.reconstruction?.sourceRegion, sourceRegion)
      || receipt.separationManifest?.reconstruction?.frames !== alignment.sampleCount
      || receipt.separationManifest?.reconstruction?.rateHz !== 44100
      || receipt.separationManifest?.reconstruction?.sumPolicy !== spec.sumPolicy
      || receipt.separationManifest?.reconstruction?.reference !== 'actual_normalized_pcm16_source_region')) fail('stem_receipt_changed', 'The excerpt estimates lack exact original-parent range and local-zero output alignment evidence.');
  if (normalizeStemModelName(receipt?.modelName) !== modelName || !sameStemSourceRegion(receipt?.sourceRegion, sourceRegion) || receipt?.sourceSha256 !== action.source.sha256 || !same(receipt.sourceAssetId, action.source.assetId)
      || !same(receipt.jobId, action.id) || receipt.separationManifest?.complete !== true
      || hash(receipt.model) !== hash(action.input.runtimeIdentity.model) || hash(receipt.runtime) !== hash(action.input.runtimeIdentity.runtime)
      || alignment?.allOutputFramesEqual !== true || alignment.noTrimOrPad !== true
      || alignment.sourceStartFrame !== 0 || alignment.destinationStartFrame !== 0
      || !exactStemNames(job.stems?.map(item => item.name), modelName)) fail('stem_receipt_changed', 'The estimates lack their exact source, model targets, runtime or complete-frame receipt.');
  for (const stem of job.stems) {
    const source = await deps.getSongAudioRegionSource(action.songId, stem.assetId), asset = await deps.getAsset(stem.assetId);
    const output = receipt.assetManifest?.find(item => same(item.assetId, stem.assetId) && item.name === stem.name);
    if (!stem.estimated || !source || source.role !== 'estimated_stem' || !same(source.sourceAssetId, action.source.assetId) || source.asset.sha256 !== stem.sha256
        || !asset || asset.sha256 !== stem.sha256 || asset.byteCount !== stem.byteCount
        || source.decodeSampleRateHz !== stem.sampleRateHz || source.sampleCount !== stem.sampleCount
        || (sourceRegion && (!sameStemSourceRegion(stem.sourceRegion, sourceRegion) || !sameStemSourceRegion(output?.sourceRegion, sourceRegion) || hash(output?.alignment ?? null) !== hash(alignment)))
        || stem.sampleRateHz !== alignment.sampleRateHz || stem.sampleCount !== alignment.sampleCount
        || Math.abs(stem.sampleCount / stem.sampleRateHz - expectedDuration) > 1 / stem.sampleRateHz + 1e-9) fail('stem_output_changed', 'A saved estimate no longer matches its exact complete-source frame evidence.');
  }
  if (modelName && (receipt.family !== spec.nativeFamily || alignment.sampleRateHz !== 44100 || !exactStemNames(receipt.separationManifest?.targets, modelName) || hash(receipt.model) !== hash(spec.model) || receipt.separationManifest?.reconstruction?.sumPolicy !== spec.sumPolicy
      || receipt.separationManifest?.reconstruction?.frames !== alignment.sampleCount || receipt.separationManifest?.reconstruction?.rateHz !== 44100)) fail('stem_receipt_changed', 'Six-stem estimates lack exact declared-target and reconstruction evidence.');
  const receiptAsset = await deps.getAsset(requireUuid(receipt.receiptAssetId, 'receiptAssetId'));
  if (!receiptAsset || receiptAsset.sha256 !== receipt.receiptSha256 || receiptAsset.metadata?.kind !== 'separation_manifest'
      || !same(receiptAsset.provenance?.songId, action.songId) || !same(receiptAsset.provenance?.jobId, action.id)) fail('stem_receipt_missing', 'The immutable separation receipt is unavailable.');
  return { status: 'succeeded', stage: 'estimates_saved', job: { ...job, durable: true, executionAuthority: 'shared_blob_cas', automaticRetry: false,
    musicalAdherence: 'unreviewed', originalRecordingPreserved: true } };
}
async function registeredResult(value, deps) {
  const modelName = normalizeStemModelName(value.action.input.modelName), spec = stemModelSpec(modelName);
  const registration = await deps.getSavedStemRegistration({ songId: value.action.songId, sourceAssetId: value.sourceAssetId, jobId: value.action.id });
  if (!registration) return null;
  if (hash(await sourceSnapshot(value.action.songId, value.sourceAssetId, deps)) !== hash(value.action.source)) fail('stem_source_changed', 'The original same-Song recording no longer matches the retained source identity.');
  if (!same(registration.jobId, value.action.id) || registration.sourceSha256 !== value.sourceSha256
      || !sameStemSourceRegion(registration.sourceRegion, value.action.input.sourceRegion) || normalizeStemModelName(registration.modelName) !== modelName
      || !Array.isArray(registration.outputAssetIds) || registration.outputAssetIds.length !== spec.names.length) fail('stem_registration_changed', 'The saved estimate registration has different source or output identities.');
  const asset = await deps.getAsset(requireUuid(registration.receiptAssetId, 'receiptAssetId'));
  if (!asset || asset.sha256 !== registration.receiptSha256 || asset.contentType !== 'application/json'
      || asset.byteCount < 1 || asset.byteCount > 2 * 1024 * 1024) fail('stem_receipt_invalid', 'The registered completion receipt is not an exact bounded JSON asset.');
  const response = await deps.downloadBlob(asset.blobName, 0, asset.byteCount, { abortSignal: AbortSignal.timeout(120000) }), stream = response.readableStreamBody;
  if (!stream) fail('stem_receipt_unavailable', 'The saved completion receipt could not be read.', 503);
  const chunks = []; let count = 0;
  try {
    for await (const chunk of stream) { count += chunk.length; if (count > asset.byteCount) fail('stem_receipt_changed', 'The completion receipt exceeds its immutable byte count.'); chunks.push(chunk); }
  } finally { stream.destroy?.(); }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== asset.byteCount || sha256Hex(bytes) !== asset.sha256) fail('stem_receipt_changed', 'The completion receipt does not match its saved hash.');
  const receipt = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(receipt.assetManifest) || receipt.assetManifest.length !== spec.names.length || !Array.isArray(receipt.stems)
      || hash(receipt.assetManifest.map(item => item.assetId).sort()) !== hash([...registration.outputAssetIds].sort())) fail('stem_registration_changed', 'The committed model-declared estimate assets differ from the exact receipt.');
  if (modelName && (!exactStemNames(registration.outputRoles?.map(output => output?.name), modelName)
      || hash([...registration.outputRoles].sort((a, b) => a.name.localeCompare(b.name))) !== hash(receipt.assetManifest.map(output => ({ name: output.name, assetId: output.assetId, sha256: output.sha256 })).sort((a, b) => a.name.localeCompare(b.name))))) fail('stem_registration_changed', 'The six-stem registration does not preserve each named output identity.');
  const stems = [];
  for (const output of receipt.assetManifest) {
    const source = await deps.getSongAudioRegionSource(value.action.songId, output.assetId);
    const evidence = receipt.stems.find(item => item.name === output.name);
    if (!source || !evidence || evidence.sha256 !== output.sha256 || source.asset.sha256 !== output.sha256) fail('stem_output_missing', 'A receipt output is absent from this Song or has changed.');
    stems.push({ ...evidence, assetId: output.assetId, fileName: source.fileName, contentUrl: `/control/v1/assets/${output.assetId}/content` });
  }
  return completedLocalResult(value, { id: value.action.id, songId: value.action.songId, sourceAssetId: value.sourceAssetId,
    sourceSha256: value.sourceSha256, ...(modelName ? { modelName } : {}), ...(value.action.input.sourceRegion ? { sourceRegion: value.action.input.sourceRegion } : {}), status: 'succeeded', estimated: true, createdAt: value.createdAt, updatedAt: registration.registeredAt,
    stems, receipt: { ...receipt, receiptAssetId: asset.id, receiptSha256: asset.sha256 } }, deps);
}
async function advance(value, deps, allowDispatch) {
  const modelName = normalizeStemModelName(value.action.input.modelName);
  if (value.terminal) return value.terminal;
  const prior = await deps.readContextualSeparationStage(value.action);
  if (prior) {
    // A T4 split never starts twice for one request (start intent + run lookup in
    // stem-remote-job), so an unknown one, including one stranded by a worker
    // restart, settles as failed; its retry reuses the saved run and receipt.
    if (prior.status === 'outcome_unknown' && stemModelSpec(modelName).remote && !prior.executionLocallyActive) {
      // Outputs registered before the worker died are recovered, not discarded.
      const recovered = await deps.reconcileCompletedSeparationStage({ action: value.action, loadVerifiedResult: () => registeredResult(value, deps) });
      if (recovered?.status === 'succeeded') return recovered;
      // With no saved job (stranded), leave it absent so reads rebuild it from the retained action.
      return deps.settleUnknownSeparationStage({ action: value.action, result: { ...prior, status: 'failed', ...(prior.job ? { job: { ...prior.job, status: 'failed' } } : {}) } });
    }
    if (['running', 'outcome_unknown', 'succeeded'].includes(prior.status)) return deps.reconcileCompletedSeparationStage({ action: value.action, loadVerifiedResult: () => registeredResult(value, deps) });
    return prior;
  }
  if (!allowDispatch) return { status: 'prepared', dispatchPaused: true };
  const { dispatchStemRoute, waitForStemSeparation } = deps.stemExecutor ?? await import('./stem-api.mjs');
  const state = await deps.startContextualSeparationStage({ action: value.action, separationJobId: value.action.id, execute: async () => {
    let dispatched = false;
    try {
      assertProviderDispatchEnabled(deps.config);
      const source = await sourceSnapshot(value.action.songId, value.sourceAssetId, deps);
      if (hash(source) !== hash(value.action.source)) fail('stem_source_changed', 'The complete saved source identity changed.');
      const capability = await deps.stemCapability(modelName ? { modelName } : undefined);
      if (!capability.available || hash(runtimeIdentity(capability)) !== hash(value.action.input.runtimeIdentity)) fail('stem_runtime_changed', 'The admitted separator runtime changed before execution. The retained request was not rerun.');
      dispatched = true;
      const result = await dispatchStemRoute({ method: 'POST', pathname: `/v1/songs/${value.action.songId}/stem-separations`,
        body: { sourceAssetId: value.sourceAssetId, ...(modelName ? { modelName } : {}), ...(value.action.input.sourceRegion ? { sourceRegion: value.action.input.sourceRegion } : {}) }, idempotencyKey: value.action.input.idempotencyKey });
      if (!same(result?.body?.job?.id, value.action.id)) fail('stem_admission_changed', 'The local executor returned a different job identity.');
      await waitForStemSeparation(value.action.id);
      const local = await dispatchStemRoute({ method: 'GET', pathname: `/v1/songs/${value.action.songId}/stem-separations/${value.action.id}` });
      return await completedLocalResult(value, local?.body?.job, deps);
    } catch (error) {
      if (dispatched) throw error;
      return { status: 'failed', stage: 'preflight', blocker: String(error.message).slice(0, 1000), error: { code: error.code ?? 'stem_preflight_failed', message: String(error.message).slice(0, 1000) } };
    }
  } });
  // An unresolved OTHER capacity owner did not admit this request. Keep it
  // queued with an actionable cause, rather than claim its inference is unknown.
  if (state.status === 'outcome_unknown' && !state.separationJobId) return { ...state, status: 'queued', waitingForCapacity: true };
  return state;
}

/** One bounded page joins the existing conversation supervisor. A restart scans
 * retained requests; armed/unknown stages never become fresh inference. */
export async function advanceStemSeparationStages({ cursor = null, limit = 16, allowDispatch = false } = {}, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = dependencies.store ?? defaultStore();
  if (allowDispatch) assertProviderDispatchEnabled(deps.config);
  const page = await store.listAll({ limit, cursor });
  let pending = false, active = false; const errors = [];
  for (const { songId, candidateId } of page.entries) {
    // One unreadable or changed record is reported and retried; it never
    // blocks the other Songs' jobs on this page or the pages after it.
    try {
      const record = await store.readVersioned(songId, candidateId);
      const value = validateRecord(record, songId, candidateId);
      if (!value) continue;
      const state = await advance(value, deps, allowDispatch);
      const waitingCondition = state.status === 'queued' && state.blocker ? { code: state.waitingForCapacity ? 'stem_capacity_reconciliation_required' : 'stem_capacity_busy', message: state.blocker } : null;
      if (stableJson(value.waitingCondition ?? null) !== stableJson(waitingCondition)) {
        // Advisory queue reason only. This cannot acquire or release execution.
        await store.compareAndSwap(songId, candidateId, record.etag, { ...value, waitingCondition });
      }
      if (['prepared', 'accepted', 'queued', 'running'].includes(state.status) && !state.dispatchPaused) { pending = true; active ||= !state.waitingForCapacity && allowDispatch; }
      if (state.status === 'outcome_unknown') pending = true; // observation only; no new execution
    } catch (error) {
      pending = true;
      errors.push({ songId, candidateId, code: error?.code || 'stem_stage_unreadable', error });
    }
  }
  return { pending, active, cursor: page.cursor, errors };
}

