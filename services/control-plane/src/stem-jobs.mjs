import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, requireUuid, stableJson, stableUuid } from './domain.mjs';
import { normalizeStemModelName } from './stem-models.mjs';
import { validateStemSourceRegion } from './stem-region.mjs';
import { stemAppRoot } from './stem-runtime.mjs';
import { validateAudioTransformRequest, audioTransformHash } from './audio-transform-contract.mjs';

const alive = pid => {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function atomicJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(temporary, file);
}

// The local spool is durable. Restarted work is shown as interrupted and is never
// automatically rerun. The exclusive lock prevents two API processes separating at once.
export function createStemJobs({ root = path.join(stemAppRoot, 'jobs'), capability, perform, jobKind = 'stem_separation' }) {
  if (!['stem_separation', 'audio_transform'].includes(jobKind)) throw new TypeError('Unsupported local audio job kind.');
  const active = new Map();
  const controllers = new Map();
  const jobPath = id => path.join(root, requireUuid(id, 'jobId'), 'job.json');
  async function get(songId, id, { readOnly = false } = {}) {
    const job = await readJson(jobPath(id));
    if (!job || job.songId !== songId || (job.kind ?? 'stem_separation') !== jobKind) return null;
    if (['running', 'accepted'].includes(job.status) && !active.has(id) && !alive(job.ownerPid)) {
      job.status = job.retained || job.partialEvidence ? 'recovery_required' : 'interrupted'; job.error = { code: 'stem_interrupted', message: 'Local audio processing was interrupted. Its retained files can be reviewed; this job was not retried.' };
      job.updatedAt = new Date().toISOString();
      if (!readOnly) await atomicJson(jobPath(id), job);
    }
    const { ownerPid, requestIdentity, ...visible } = job;
    return visible;
  }
  async function list(songId, { readOnly = false } = {}) {
    if (!readOnly) await mkdir(root, { recursive: true, mode: 0o700 });
    let entries;
    try { entries = await readdir(root, { withFileTypes: true }); }
    catch (error) { if (readOnly && error.code === 'ENOENT') return []; throw error; }
    const jobs = [];
    for (const entry of entries.filter(value => value.isDirectory() && /^[a-f0-9-]{36}$/i.test(value.name))) {
      const job = await get(songId, entry.name, { readOnly }); if (job) jobs.push(job);
    }
    return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async function start({ songId, sourceAssetId, sourceSha256, idempotencyKey, sourceRegion, modelName, request, context }) {
    songId = requireUuid(songId, 'songId'); sourceAssetId = requireUuid(sourceAssetId, 'sourceAssetId');
    if (!/^[a-f0-9]{64}$/.test(sourceSha256 || '')) throw new HttpError(400, 'invalid_source_hash', 'Stem source requires an immutable SHA-256 hash.');
    if (typeof idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(idempotencyKey)) throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must contain 8 to 160 printable characters.');
    if (jobKind === 'audio_transform') {
      if (sourceRegion !== undefined || modelName !== undefined) throw new HttpError(400, 'invalid_audio_transform_context', 'Transform regions belong in the transform request.');
      request = validateAudioTransformRequest(request);
      if (request.sources[0].assetId !== sourceAssetId || request.sources[0].sha256 !== sourceSha256 || !context || typeof context !== 'object'
          || Object.keys(context).some(key => !['projectId', 'documentSha256', 'sourceSnapshots', 'qualificationSha256', 'deploymentIdentity'].includes(key))
          || !/^[a-f0-9]{64}$/.test(context.documentSha256 ?? '') || !/^[a-f0-9]{64}$/.test(context.qualificationSha256 ?? '') || !/^sha256:[a-f0-9]{64}$/.test(context.deploymentIdentity ?? '')
          || !Array.isArray(context.sourceSnapshots) || context.sourceSnapshots.length !== request.sources.length) throw new HttpError(400, 'invalid_audio_transform_context', 'A transform job requires its exact admitted source, Song, and runtime context.');
      requireUuid(context.projectId, 'projectId');
      context = structuredClone(context);
    } else if (request !== undefined || context !== undefined) throw new HttpError(400, 'invalid_stem_request', 'Legacy separation jobs do not accept transform fields.');
    sourceRegion = validateStemSourceRegion(sourceRegion);
    modelName = normalizeStemModelName(modelName);
    const id = stableUuid(`${jobKind === 'stem_separation' ? 'stem' : jobKind}:${songId}:${idempotencyKey}`), requestIdentity = stableJson({ songId, sourceAssetId, sourceSha256, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), ...(jobKind === 'audio_transform' ? { request, context } : {}) });
    const existing = await readJson(jobPath(id));
    if (existing) {
      if (existing.requestIdentity !== requestIdentity) throw new HttpError(409, 'idempotency_conflict', 'This stem request key belongs to different source audio.');
      return { job: await get(songId, id), reused: true };
    }
    const readiness = await capability(modelName ? { modelName } : undefined);
    if (!readiness.available) throw new HttpError(503, 'stem_unavailable', readiness.diagnostic || 'Local separation is unavailable.');
    await mkdir(root, { recursive: true, mode: 0o700 });
    const lockPath = path.join(root, 'active.lock');
    let lock;
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A newly created lock can be empty until its owner finishes writing. Treat
      // it as busy, never as permission to launch a second process. After a crash
      // an orphaned native child may still exist, so stale locks require review.
      let owner;
      try { owner = await readJson(lockPath); } catch {}
      if (owner && !alive(owner.pid)) throw new HttpError(503, 'stem_interrupted_lock', 'Previous local separation was interrupted. Review the retained job and confirm its native process has stopped before clearing the local job lock.');
      throw new HttpError(409, 'stem_busy', 'A local stem separation is already running or its lock requires review.');
    }
    await lock.writeFile(JSON.stringify({ pid: process.pid, id })); await lock.close();
    // Repeat after admission to prevent a concurrent identical request rerunning a completed job.
    const admitted = await readJson(jobPath(id));
    if (admitted) {
      await rm(lockPath, { force: true });
      if (admitted.requestIdentity !== requestIdentity) throw new HttpError(409, 'idempotency_conflict', 'This stem request key belongs to different source audio.');
      return { job: await get(songId, id), reused: true };
    }
    const workDir = path.dirname(jobPath(id));
    const job = { id, songId, sourceAssetId, sourceSha256, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), requestIdentity, ownerPid: process.pid, status: 'accepted', estimated: jobKind === 'stem_separation',
      ...(jobKind === 'audio_transform' ? { kind: jobKind, request, requestSha256: audioTransformHash(request), context } : {}),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stems: [] };
    try { await mkdir(workDir, { recursive: true, mode: 0o700 }); await atomicJson(jobPath(id), job); }
    catch (error) { await rm(lockPath, { force: true }); throw error; }
    const controller = new AbortController(); controllers.set(id, controller);
    const work = new Promise(resolve => setImmediate(resolve)).then(async () => {
      try {
        job.status = 'running'; job.updatedAt = new Date().toISOString(); await atomicJson(jobPath(id), job);
        const result = await perform({ job: structuredClone(job), workDir, signal: controller.signal, persistEvidence: async retained => {
          job.retained = structuredClone(retained); await atomicJson(jobPath(id), job);
        }, persistProgress: async evidence => {
          job.partialEvidence = structuredClone(evidence); await atomicJson(jobPath(id), job);
        } });
        if (jobKind === 'stem_separation') job.stems = result.stems;
        else { job.outputs = result.outputs; job.output = result.output; }
        job.receipt = result.receipt; job.status = 'succeeded';
      } catch (error) {
        job.status = job.retained || job.partialEvidence ? 'recovery_required' : controller.signal.aborted ? 'cancelled' : 'failed'; job.error = { code: error.code || 'stem_failed', message: String(error.message).slice(0, 1000) };
        if (error.partialEvidence) job.partialEvidence = structuredClone(error.partialEvidence);
      } finally {
        job.updatedAt = new Date().toISOString();
        try { await atomicJson(jobPath(id), job); } finally { active.delete(id); controllers.delete(id); await rm(lockPath, { force: true }); }
      }
    });
    active.set(id, work);
    work.catch(error => process.stderr.write(`stem_job_receipt_failed=${error.code || 'unknown'}\n`));
    return { job: await get(songId, id), reused: false };
  }
  async function cancel(songId, id) {
    if (jobKind !== 'audio_transform') throw new HttpError(400, 'stem_cancel_unavailable', 'Legacy separation does not expose cancellation.');
    const job = await get(songId, id); if (!job) throw new HttpError(404, 'not_found', 'Transform job was not found.');
    if (job.retained) throw new HttpError(409, 'audio_transform_commit_started', 'The verified result is retained for registration or recovery.');
    const controller = controllers.get(id);
    if (controller) controller.abort(new HttpError(409, 'audio_transform_cancelled', 'Audio transformation was cancelled.'));
    return get(songId, id);
  }
  async function reconcile(songId, id, finalize) {
    if (jobKind !== 'audio_transform') throw new HttpError(400, 'stem_reconcile_unavailable', 'Legacy separation does not expose transform reconciliation.');
    const visible = await get(songId, id);
    if (!visible) throw new HttpError(404, 'not_found', 'Transform job was not found.');
    if (visible.status === 'succeeded') return visible;
    if (!visible.retained || visible.status !== 'recovery_required') throw new HttpError(409, 'audio_transform_recovery_unavailable', 'Only an already retained complete transform result can be reconciled.');
    const lockPath = path.join(root, 'active.lock'); let lock;
    try { lock = await open(lockPath, 'wx', 0o600); } catch (error) { if (error.code === 'EEXIST') throw new HttpError(409, 'stem_busy', 'The local audio job lock requires completion or review.'); throw error; }
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, id })); await lock.close();
      const job = await readJson(jobPath(id));
      if (job.status === 'succeeded') return get(songId, id);
      if (job.status !== 'recovery_required' || !job.retained) throw new HttpError(409, 'audio_transform_recovery_unavailable', 'The retained result changed.');
      job.output = await finalize(structuredClone(job), structuredClone(job.retained));
      job.status = 'succeeded'; job.outputs = job.retained.outputs; job.receipt = job.retained.receipt;
      if (job.partialEvidence) { job.partialEvidence.registration = 'confirmed'; job.partialEvidence.phase = 'complete'; }
      delete job.error; job.updatedAt = new Date().toISOString();
      await atomicJson(jobPath(id), job);
      return get(songId, id);
    } finally { await lock?.close().catch(() => {}); await rm(lockPath, { force: true }); }
  }
  return { get, list, start, cancel, reconcile, wait: id => active.get(id) || Promise.resolve() };
}

