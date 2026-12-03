// Explicit offline admit + worker + readback fixture. Tests importing this helper
// test musical admission through the durable worker, not synchronous HTTP POST.
import { dispatchProductionRoute, createProductionService } from '../../src/production-api.mjs';
import { createProductionJobs } from '../../src/production-jobs.mjs';
import { sha256Hex, stableJson } from '../../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
export function attachProductionWorkerFixture(deps) {
  if (deps.jobs) return deps;
  let ledger = null, generation = 0;
  const store = { readVersioned: async () => ledger ? { value: structuredClone(ledger), etag: String(generation) } : null,
    compareAndSwap: async (expected, value) => { if (expected !== (ledger ? String(generation) : null)) return false; ledger = structuredClone(value); generation++; return true; } };
  deps.jobs = createProductionJobs({ store, evidence: deps.store });
  // Canonical v2 fixtures deliberately bypass provider-wire qualification. Wire
  // profile tests use the actual v3 adapter separately, without real providers.
  deps.prepare = async request => ({ ...request, contractVersion: 2 });
  const publications = new Map(), append = deps.append;
  deps.readPublication = async ({ publication }) => {
    const result = publications.get(publication.publicationId); if (!result) return null;
    const current = await deps.plan(publication.songId);
    return { ...structuredClone(result), ...current, publication: result.publication, publishedRevision: result.publishedRevision };
  };
  deps.append = async (input, options) => {
    if (!options?.publication) return append(input, options);
    if (publications.has(options.publication.publicationId)) return deps.readPublication({ publication: options.publication });
    let result, error;
    try { result = await append(input, { ...options, publication: undefined }); }
    catch (caught) { error = caught; const after = await deps.plan(input.songId); if (hash(after.currentRevision.document) === hash(input.document)) result = after; else throw caught; }
    if (result?.stale) return result;
    const receipt = { ...result, publishedRevision: structuredClone(result.currentRevision), publication: { ...options.publication, status: 'saved', revisionId: result.currentRevision.id, documentHash: hash(input.document) } };
    publications.set(options.publication.publicationId, receipt);
    if (error) throw error;
    return structuredClone(receipt);
  };
  return deps;
}

export async function dispatchProductionAndDrain(request, deps) {
  attachProductionWorkerFixture(deps);
  let admitted = await dispatchProductionRoute(request, deps);
  if (!admitted || request.method !== 'POST' || /\/cancel$/.test(request.pathname) || admitted.body.status === 'running' || admitted.body.status === 'cancelled') return admitted;
  const service = createProductionService(deps);
  const songId = request.pathname.split('/')[3], key = { ownerKey: sha256Hex(request.identity?.subject ?? 'local-production-development'), songId, attemptId: admitted.body.attemptId };
  if (admitted.body.status === 'completed') return { ...admitted, body: { ...admitted.body, reused: true } };
  if (admitted.body.reused && ['response_saved','validation_failed'].includes(admitted.body.status)) admitted = { ...admitted, body: await service.recover(key) };
  const work = await service.runNext({ workerId: 'offline-producer-fixture' });
  if (work?.error) {
    if ((await service.status(key)).status === 'cancelled') return { status: 200, body: { ...await service.status(key), applied: false } };
    if ((await service.status(key)).provider.status === 'unknown') { work.error.code = 'production_outcome_unknown'; }
    throw work.error;
  }
  const saved = await service.status(key);
  if (request.pathname.endsWith('/recover') && saved.error && ['failed','settled'].includes(saved.workflow?.status) && saved.publication.status !== 'saved') throw Object.assign(new Error(saved.error.message), { code: saved.error.code });
  return { status: saved.status === 'completed' ? 201 : admitted.status, body: { ...saved, ...(admitted.body.reused ? { reused: true } : {}), ...(saved.status === 'cancelled' ? { applied: false } : {}) } };
}
