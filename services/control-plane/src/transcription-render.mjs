import { HttpError, rendererRequest, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { instrumentalSource, contextualRequestAdmission } from './contextual-part-realization.mjs';
import { config } from './config.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { persistWithQueueWake } from './queue-wake.mjs';
import { createGeneration, getGenerationResult } from './repository.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { azureCredential } from './azure-credential.mjs';

/** Recreate a selected part notes-first: the completed SheetSage2 notes for one
 * region go to YuE2 unchanged as its supplied ABC (cot 'full'). No planner,
 * no rewrite through the Song composition, no summary. The result is an
 * ordinary generation, so its Take is saved in the Song like any other. */
export const TRANSCRIPTION_RENDER_VERSION = 'sheetsage2-notes-to-yue2-v1';
export const RENDER_INSTRUMENTS = { guitar: 'distorted electric guitar', bass: 'electric bass', keys: 'piano / keys', synth: 'synthesizer', strings: 'strings', other: 'the lead instrument' };
const hash = value => sha256Hex(stableJson(value));
const reject = (code, message, status = 409) => { throw new HttpError(status, code, message); };

/** The exact request YuE2 will get. Pure, so tests can prove the notes pass unchanged. */
export function transcriptionRenderRequest({ song, requestId, rawAbc, instrument, style, retryOf = null }) {
  if (!Object.hasOwn(RENDER_INSTRUMENTS, instrument)) reject('invalid_render_instrument', `Choose one of: ${Object.keys(RENDER_INSTRUMENTS).join(', ')}.`, 400);
  if (typeof style !== 'string' || !style.trim() || style.length > 650) reject('invalid_render_style', 'Describe the sound in 1–650 characters.', 400);
  const mapped = instrumentalSource(rawAbc), score = validateNativeYue2Abc(mapped.abc);
  if (score.status !== 'validated') reject('render_notation_unsupported', `The transcribed notes are not valid YuE2 notation: ${score.reason}`);
  if (!score.voices.Ins.soundingNotes || score.voices.Vocal.soundingNotes) reject('render_notation_unsupported', 'The transcription needs one instrumental melody lane. No lane was dropped or merged.');
  const durationSeconds = score.nominalDurationSeconds.n / score.nominalDurationSeconds.d;
  if (!(durationSeconds >= 1 && durationSeconds <= 60)) reject('render_range_unsupported', 'Transcribe a selection between 1 and 60 seconds to recreate it.');
  const fullStyle = `${style.trim()}\nPerform the supplied instrumental melody as ${RENDER_INSTRUMENTS[instrument]}. Play every written note and rhythm exactly. Instrumental, no vocals. Target tempo ${score.initialBpm} BPM.`;
  const maxTokens = Math.max(1, Math.ceil(durationSeconds * 25));
  const identity = { version: TRANSCRIPTION_RENDER_VERSION, songId: song.id.toLowerCase(), requestId: requestId.toLowerCase(), abcSha256: sha256Hex(mapped.abc), instrument, style: style.trim(),
    // An explicit retry after a terminally failed generation is a new, linked request.
    ...(retryOf ? { retryOf: retryOf.toLowerCase() } : {}) };
  const generationId = stableUuid(`transcription-render:${hash(identity)}`);
  const body = { projectId: song.projectId, songId: song.id, clientGenerationId: generationId,
    request: { lyrics: '[Instrumental]', seed: Number.parseInt(hash(identity).slice(0, 8), 16), options: {
      style: fullStyle, cot: 'full', guidance_scale: 1, num_inference_steps: 32,
      semantic_min_tokens: Math.max(0, maxTokens - 26), semantic_max_tokens: maxTokens, abc: mapped.abc } } };
  const input = validateGenerationInput(body, `transcription-render:${generationId}`);
  const admission = contextualRequestAdmission(input.request);
  return { input, generationId, identity, mapping: mapped.mapping, tempoBpm: score.initialBpm, durationSeconds, soundingNotes: score.voices.Ins.soundingNotes, admission };
}

let configuredStore;
/** Lineage lives in its own create-only record per generation: the renderer
 * configuration row is shared across generations and keeps only its first JSON. */
const lineageStore = () => configuredStore ??= createProductionStageStore({ production: true, storageAccount: config.storageAccount,
  storageContainer: config.storageContainer, credential: azureCredential(), namespace: 'transcription-renders' });
const defaults = { config, createGeneration, getGenerationResult, persist: persistWithQueueWake, lineageStore };
/** Save (or confirm) the exact transcription/source behind one generation before it can be submitted. */
async function retainLineage(store, songId, generationId, lineage) {
  const existing = await store.readVersioned(songId, generationId);
  if (existing) {
    if (stableJson(existing.value) !== stableJson(lineage)) reject('transcription_render_lineage_conflict', 'This recreation already has different saved lineage. Nothing was submitted.');
    return;
  }
  if (!await store.compareAndSwap(songId, generationId, null, lineage)) {
    const saved = await store.readVersioned(songId, generationId);
    if (!saved || stableJson(saved.value) !== stableJson(lineage)) reject('transcription_render_lineage_conflict', 'This recreation already has different saved lineage. Nothing was submitted.');
  }
}
/** Start (or return the existing) YuE2 render of one completed transcription. */
export async function renderTranscription({ song, attempt, requestId, instrument, style, retryOf = null, notifyWorker }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies };
  if (attempt.status !== 'completed' || typeof attempt.result?.rawAbc !== 'string') reject('transcription_not_completed', 'This transcription has no finished notes to recreate from yet.');
  if (retryOf != null) {
    // Only a generation that ended "failed" (never outcome-unknown) for these same notes may be retried.
    if (typeof retryOf !== 'string' || !/^[0-9a-f-]{36}$/i.test(retryOf)) reject('invalid_render_retry', 'retryOf must be a generation id.', 400);
    const previous = await deps.getGenerationResult(retryOf);
    const store = typeof deps.lineageStore === 'function' ? deps.lineageStore() : deps.lineageStore;
    const lineage = (await store.readVersioned(song.id, retryOf))?.value;
    // "failed" with failureCode outcome_unknown may still have run: never retried, only reconciled.
    if (!previous || previous.generation.status !== 'failed' || !previous.generation.failureCode || previous.generation.failureCode === 'outcome_unknown' || !lineage || lineage.transcriptionRequestId !== requestId.toLowerCase()
        || lineage.instrument !== instrument || lineage.style !== style.trim()) reject('render_retry_not_allowed', 'Only a failed recreation of these same notes, instrument and description can be retried.');
  }
  const built = transcriptionRenderRequest({ song, requestId, rawAbc: attempt.result.rawAbc, instrument, style, retryOf });
  const summary = { generationId: built.generationId, instrument, abcSha256: built.identity.abcSha256, rawAbcSha256: sha256Hex(attempt.result.rawAbc),
    mapping: built.mapping, tempoBpm: built.tempoBpm, durationSeconds: built.durationSeconds, soundingNotes: built.soundingNotes,
    source: attempt.identity?.selection ?? null, sourceSha256: attempt.identity?.sourceSha256 ?? null,
    statusUrl: `/control/v1/generations/${built.generationId}`, resultUrl: `/control/v1/generations/${built.generationId}/result` };
  const existing = await deps.getGenerationResult(built.generationId);
  if (existing) {
    if (existing.generation.requestHash && existing.generation.requestHash !== built.input.requestHash) reject('idempotency_conflict', 'This recreation identity already belongs to a different request.');
    return { status: 200, body: { render: { ...summary, reused: true, generationStatus: existing.generation.status } } };
  }
  assertProviderDispatchEnabled(deps.config);
  if (!deps.config.rendererUrl || !deps.config.rendererRevision || !deps.config.rendererImageDigest) reject('renderer_not_configured', 'The YuE2 renderer must be pinned before recreating.', 503);
  if (typeof notifyWorker !== 'function') throw new TypeError('Recreation requires the durable worker notifier.');
  await retainLineage(typeof deps.lineageStore === 'function' ? deps.lineageStore() : deps.lineageStore, song.id, built.generationId, { version: TRANSCRIPTION_RENDER_VERSION,
    generationId: built.generationId, songId: song.id.toLowerCase(), transcriptionRequestId: requestId.toLowerCase(), instrument, style: style.trim(),
    rawAbcSha256: summary.rawAbcSha256, conditioningAbcSha256: summary.abcSha256, mapping: built.mapping, source: summary.source, sourceSha256: summary.sourceSha256,
    ...(retryOf ? { retryOf: retryOf.toLowerCase() } : {}) });
  const payload = rendererRequest(built.generationId, built.input.request, deps.config.rendererModelId);
  const { result: saved, workerWake } = await deps.persist(() => deps.createGeneration({ input: built.input, generationId: built.generationId,
    requestJson: built.input.request, submittedSettings: payload,
    renderer: { name: 'YuE2 notes-first recreation', modelId: deps.config.rendererModelId, backend: 'cuda', revision: deps.config.rendererRevision, imageDigest: deps.config.rendererImageDigest,
      configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true } },
    submittedRequestSha256: payload.submitted_request_sha256, submittedAbcSha256: payload.submitted_abc_sha256 ?? null }), notifyWorker, deps.config);
  if (saved.conflict) reject('idempotency_conflict', 'This recreation identity already belongs to a different request.');
  if (saved.missingSong) reject('not_found', 'Song does not belong to its project.', 404);
  return { status: saved.reused ? 200 : 202, body: { render: { ...summary, reused: saved.reused, generationStatus: saved.generation?.status ?? 'queued', workerWake } } };
}
