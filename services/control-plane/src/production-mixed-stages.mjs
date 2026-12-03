import { randomUUID } from 'node:crypto';
import { HttpError, requireUuid, stableJson } from './domain.mjs';
import { productionHash as hash } from './production-decision.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { compileCoproducerProposal } from './coproducer.mjs';
import { applyArrangementOperations } from './arrangement.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { materializeProductionAudioChild } from './production-audio-materializer.mjs';

const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const integrity = message => fail('production_stage_integrity', message);
const identity = adapter => ({ id: adapter.id, version: adapter.version, profileHash: adapter.profileHash,
 costAction: adapter.costAction, sideEffects: adapter.sideEffects, behavior: clone(adapter.behavior), runtimeIdentity: clone(adapter.runtimeIdentity) });
const phaseNames = ['blocked', 'pending', 'running', 'editable_ready', 'failed', 'outcome_unknown', 'cancelled', 'stale', 'publication_pending', 'saved'];
const stateNames = ['pending', 'running', 'verified', 'failed', 'outcome_unknown'];
const document = value => {
 const result = validateSongPlanDocument(clone(value));
 if (Buffer.byteLength(stableJson(result)) > 512 * 1024) fail('production_stage_bound', 'The staged Song exceeds the bounded document size.');
 return result;
};
function materializeDocumentCommand(source, node, before) {
 if (hash(before) !== node.inputDocumentHash) integrity('The musical command no longer follows its exact admitted document.');
 let after;
 if (node.command.compiler === 'coproducer') {
  const result = compileCoproducerProposal({ ...clone(node.command.compilation), document: clone(before) });
  if (hash(result.operations) !== hash(node.command.operations)) integrity('The retained command differs from its actual compiler result.');
  after = document(result.afterDocument);
 } else if (node.command.compiler === 'arrangement') {
  after = document(before);
  after.arrangement = applyArrangementOperations(after.arrangement, clone(node.command.operations));
  supersedeAppliedProduction(before, after, { baseRevisionId: source.baseRevisionId });
  if (before.rootDependencies) after.rootDependencies = rebindSongRootDependencies(before, after);
  after = document(after);
 } else integrity('The document stage has no registered musical command compiler.');
 if (hash(after) !== node.expectedDocumentHash) integrity('The retained document differs from its actual typed musical commands.');
 assertSongRevisionPreservation(source.document, after);
 return after;
}
const resultManifest = record => {
 const last = record.graph.nodes.at(-1), candidate = record.nodes[last.operationId]?.output?.document;
 if (!candidate || record.graph.nodes.some(node => record.nodes[node.operationId].status !== 'verified')) integrity('Every required child must be verified before candidate publication.');
 const outputs = record.graph.nodes.map(node => ({ operationId: node.operationId, kind: node.kind,
  outputHash: record.nodes[node.operationId].outputHash,
  ...(record.nodes[node.operationId].output.asset ? { asset: clone(record.nodes[node.operationId].output.asset) } : {}) }));
 const outputManifest = { schemaVersion: 1, graphHash: record.graphHash, sourceHash: record.graph.sourceHash,
  outputs, audioProduced: outputs.some(output => output.asset), musicalAdherence: 'unreviewed', ownerAccepted: false };
 return { document: clone(candidate), documentHash: hash(candidate), outputManifest,
  outputManifestHash: hash(outputManifest), candidateManifestHash: hash({ documentHash: hash(candidate), outputManifest }) };
};
const inputFor = (record, node) => {
 const parent = node.stateParentId ? record.nodes[node.stateParentId] : null;
 if (parent && parent.status !== 'verified') integrity('The preceding Song state is not verified.');
 const stagedDocument = parent ? parent.output.document : record.source.document;
 const input = { graphHash: record.graphHash, operationId: node.operationId, sourceHash: record.graph.sourceHash,
  inputDocumentHash: hash(stagedDocument), parents: node.dependencies.map(id => {
   const state = record.nodes[id];
   if (state?.status !== 'verified') integrity('A required dependency has not saved its verified output.');
   return { operationId: id, outputHash: state.outputHash };
  }), actionHash: node.actionHash ?? null };
 return { input, inputHash: hash(input), document: stagedDocument };
};

/** Version 3 extends the existing production-stage service with durable audio.
 * Storage and canonical publication remain the same authority as v2. The
 * graph holds reversible drafts, never a second current Song or a child Keep.
 */
export function createMixedProductionStages({ store, executors, append, readPublication, assertInTransaction,
 admitSource, getSongPlan, materialize = materializeProductionAudioChild, now = () => Date.now(), leaseMs = 300000 } = {}) {
 if (!store || !(executors instanceof Map) || !append || !readPublication || !assertInTransaction || !admitSource || !getSongPlan) throw new Error('Mixed stages require existing durable storage, adapters and canonical publication guards.');
 function assertRecord(record, songId, id) {
  if (!record || record.schemaVersion !== 1 || record.graph?.schemaVersion !== 3 || record.kind !== 'mixed_production'
   || !same(record.id, id) || !same(record.songId, songId) || !same(record.source.songId, songId)
   || record.graphHash !== hash(record.graph) || record.graph.sourceHash !== hash(record.source)
   || record.graph.candidateId !== record.id || record.graph.songId !== record.songId
   || record.graph.sourceRevisionId !== record.source.baseRevisionId || !phaseNames.includes(record.phase)
   || ![null, 'keep', 'cancel'].includes(record.arbitration)) integrity('The mixed candidate source or immutable identity changed.');
  if (!record.graph.nodes.length || record.graph.nodes.length > 5 || record.graph.nodes[0].kind !== 'edit_song_document'
   || Object.keys(record.nodes).length !== record.graph.nodes.length) integrity('The mixed graph exceeds its bounded operation contract.');
  let previous = null, unverified = false;
  for (const node of record.graph.nodes) {
   const state = record.nodes[node.operationId];
   if (node.stateParentId !== previous || stableJson(node.dependencies) !== stableJson(previous ? [previous] : [])
    || node.mandatory !== true || !state || !stateNames.includes(state.status)) integrity('A mixed required dependency changed.');
   requireUuid(node.operationId, 'operationId');
   if (node.kind === 'edit_song_document') {
    if (!node.command?.document || node.expectedDocumentHash !== hash(node.command.document)) integrity('A retained musical command changed.');
   } else if (!node.action || node.actionHash !== hash(node.action) || !same(node.action.songId, songId)
    || !same(node.action.baseRevisionId, record.source.baseRevisionId) || node.action.sourceDocumentSha256 !== hash(record.source.document)
    || node.action.compiledDocumentSha256 !== node.compiledDocumentHash) integrity('The durable audio child no longer belongs to its exact Song inputs.');
   if (state.status === 'verified') {
    if (unverified || !state.output || state.outputHash !== hash(state.output)) integrity('The staged result or its required closure changed.');
    const input = inputFor(record, node);
    if (state.inputHash !== input.inputHash || state.output.inputHash !== input.inputHash) integrity('The staged result belongs to different dependency outputs.');
    if (node.kind === 'edit_song_document' && hash(state.output.document) !== node.expectedDocumentHash) integrity('The document command result changed.');
    if (node.action && (!state.output.audio || !state.output.asset)) integrity('A successful audio child has no saved asset evidence.');
   } else {
    unverified = true;
    if (state.output !== null || state.outputHash !== null) integrity('Unverified audio cannot be exposed as an accepted child result.');
   }
   previous = node.operationId;
  }
  if (record.graph.blockers.length && !['blocked', 'cancelled'].includes(record.phase)) integrity('A blocked mixed graph cannot execute.');
  if (record.candidate && stableJson(resultManifest(record)) !== stableJson(record.candidate)) integrity('The complete candidate manifest differs from its required children.');
  if (['editable_ready', 'publication_pending', 'saved'].includes(record.phase) && !record.candidate) integrity('Readiness requires every saved child.');
  if (record.phase === 'saved' && (record.arbitration !== 'keep' || record.publication?.status !== 'saved')) integrity('A saved result needs its immutable Keep receipt.');
  if (record.arbitration === 'cancel' && record.phase !== 'cancelled') integrity('A cancelled candidate cannot become published.');
  return record;
 }
 async function load(songId, id) {
  songId = requireUuid(songId, 'songId'); id = requireUuid(id, 'candidateId');
  const saved = await store.readVersioned(songId, id);
  if (saved) assertRecord(saved.value, songId, id);
  return saved;
 }
 async function mutate(songId, id, change) {
  for (let retry = 0; retry < 32; retry++) {
   const prior = await load(songId, id);
   if (!prior) throw new HttpError(404, 'not_found', 'Staged production was not found.');
   const value = clone(prior.value);
   if (change(value) === false) return prior.value;
   value.updatedAt = new Date(now()).toISOString(); assertRecord(value, songId, id);
   if (await store.compareAndSwap(songId, id, prior.etag, value)) return value;
  }
  fail('production_stage_busy', 'Another worker is saving this candidate. Recover the same request.');
 }
 function adapterFor(node) {
  const adapter = executors.get(node.kind);
  if (!adapter || stableJson(identity(adapter)) !== stableJson(node.adapter)) fail('production_stage_adapter_changed', 'The admitted audio adapter changed. Retain and reconcile this candidate before execution.');
  if (hash(adapter.preflight({ action: clone(node.action) })) !== node.admissionHash) integrity('The retained audio request differs from its admitted adapter input.');
  return adapter;
 }
 async function current(record) {
  const plan = await getSongPlan(record.songId), revision = plan?.currentRevision;
  if (!same(revision?.id, record.source.baseRevisionId) || hash(revision.document) !== hash(record.source.document)) fail('production_stage_stale', 'The Song changed after this combined request. Its useful drafts remain saved; no child was rebased.');
 }
 async function create({ specification }) {
  const source = clone(specification.source), action = clone(specification.action);
  const songId = requireUuid(source.songId, 'songId'), id = requireUuid(action.id, 'candidateId');
  requireUuid(source.baseRevisionId, 'baseRevisionId'); document(source.document);
  if (action.input?.type !== 'production_stages' || action.input.candidateId !== id || !same(action.songId, songId)
   || !same(action.baseRevisionId, source.baseRevisionId) || action.sourceDocumentSha256 !== hash(source.document)) integrity('The conversational action must name this exact staged Song.');
  const existing = await load(songId, id);
  if (existing) {
   if (existing.value.graph.sourceHash !== hash(source) || existing.value.graph.decisionHash !== specification.requestHash) fail('production_stage_key_conflict', 'This candidate belongs to another immutable request.');
   return { candidate: existing.value, reused: true };
  }
  if (!/^[a-f0-9]{64}$/.test(specification.requestHash ?? '') || !Array.isArray(specification.nodes)
   || specification.nodes.length < 2 || specification.nodes.length > 5) fail('production_stage_bound', 'Use one document stage and up to four supported child operations.');
  const blockers = clone(specification.blockers), nodes = [];
  let previous = null, previewDocument = source.document;
  for (const prepared of specification.nodes) {
   const node = clone(prepared);
   node.stateParentId = previous; node.dependencies = previous ? [previous] : []; node.mandatory = true;
   if (node.kind === 'edit_song_document') {
    node.command.document = document(node.command.document);
    if (hash(node.command.document) !== node.expectedDocumentHash) integrity('The prepared musical document was not canonical.');
    previewDocument = materializeDocumentCommand(source, node, previewDocument);
   } else {
    const adapter = executors.get(node.kind);
    if (!adapter) blockers.push({ operationId: node.operationId, code: 'adapter_unavailable', message: 'No installed durable audio adapter can execute this required child.' });
    else try { node.adapter = identity(adapter); node.admissionHash = hash(adapter.preflight({ action: clone(node.action) })); }
    catch (error) { blockers.push({ operationId: node.operationId, code: 'child_not_admitted', message: String(error.message).slice(0, 500) }); }
   }
   nodes.push(node); previous = node.operationId;
  }
  const graph = { schemaVersion: 3, candidateId: id, songId, sourceRevisionId: source.baseRevisionId,
   sourceHash: hash(source), decisionHash: specification.requestHash, nodes, blockers,
   costAction: 'existing_child_admission', audioProduced: false };
  await admitSource({ source: clone(source), graph: clone(graph) });
  const timestamp = new Date(now()).toISOString();
  const record = { schemaVersion: 1, kind: 'mixed_production', id, songId, source, graph, graphHash: hash(graph),
   action, phase: blockers.length ? 'blocked' : 'pending', nodes: Object.fromEntries(nodes.map(node => [node.operationId,
    { status: 'pending', inputHash: null, output: null, outputHash: null, error: null }])),
   candidate: null, arbitration: null, lease: null, fence: 0, publication: null, lateOutputs: [], createdAt: timestamp, updatedAt: timestamp };
  assertRecord(record, songId, id);
  if (await store.compareAndSwap(songId, id, null, record)) return { candidate: record, reused: false };
  const raced = await load(songId, id);
  if (!raced || raced.value.graph.sourceHash !== graph.sourceHash || raced.value.graph.decisionHash !== graph.decisionHash) fail('production_stage_key_conflict', 'A concurrent request saved different inputs with this identity.');
  return { candidate: raced.value, reused: true };
 }
 function fence(record, token) {
  if (record.arbitration || record.lease?.token !== token || record.lease.expiresAt <= now()) fail('production_stage_fence_lost', 'This worker no longer owns the candidate. Its child cannot publish.');
 }
 async function verifyResult(record, node, input, raw) {
  if (node.kind === 'edit_song_document') {
   if (hash(raw.document) !== node.expectedDocumentHash || hash(input.document) !== node.inputDocumentHash) integrity('The edit does not follow its admitted Song document.');
   const after = materializeDocumentCommand(record.source, node, input.document);
   return { document: after, inputHash: input.inputHash, audioProduced: false };
  }
  const result = await materialize({ songId: record.songId, actionId: node.action.id, baseRevisionId: record.source.baseRevisionId,
   action: node.action, output: raw.audio, document: input.document });
  assertSongRevisionPreservation(record.source.document, result.document);
  return { ...result, audio: clone(raw.audio), inputHash: input.inputHash, audioProduced: true };
 }
 async function run(songId, id, executionOptions = {}) {
  let record = (await load(songId, id))?.value;
  if (!record) throw new HttpError(404, 'not_found', 'Staged production was not found.');
  if (executionOptions.identity?.subject && record.source.executionIdentity?.subject && executionOptions.identity.subject !== record.source.executionIdentity.subject) fail('production_stage_owner_changed', 'This request belongs to a different authenticated owner.');
  const childOptions = { ...executionOptions, identity: record.source.executionIdentity ?? executionOptions.identity };
  if (['blocked', 'editable_ready', 'failed', 'cancelled', 'stale', 'publication_pending', 'saved'].includes(record.phase)) return record;
  try { await current(record); }
  catch (error) {
   if (error.code !== 'production_stage_stale') throw error;
   return mutate(songId, id, value => { if (value.arbitration) return false; value.phase = 'stale'; value.lease = null; });
  }
  // Check every required installed route before the first child is admitted.
  // Read-only readiness is saved separately from immutable musical inputs. A
  // missing runtime parks this same request without spending on earlier siblings.
  if (!record.admissionReceipt) {
   const checks=[];
   for (const node of record.graph.nodes.filter(node=>node.action)) {
    let ready;
    try { ready=await adapterFor(node).readiness(); }
    catch(error) { ready={available:false,message:String(error.message).slice(0,500)}; }
    checks.push({operationId:node.operationId,adapterHash:node.adapter?.profileHash,available:ready.available===true});
    if (!ready.available) return mutate(songId,id,value=>{
     if(value.arbitration)return false;
     value.phase='outcome_unknown';value.lease=null;
     value.runtimeBlocker={operationId:node.operationId,message:ready.message||'A required audio runtime is unavailable. No child has been started.'};
    });
   }
   record=await mutate(songId,id,value=>{if(value.arbitration)return false;value.admissionReceipt={checkedAt:new Date(now()).toISOString(),checks};value.runtimeBlocker=null;});
  }
  const token = randomUUID();
  record = await mutate(songId, id, value => {
   if (value.arbitration) fail('production_stage_decided', 'This candidate already has a Keep or Cancel decision.');
   if (value.lease?.expiresAt > now()) fail('production_stage_busy', 'Another worker owns this candidate.');
   value.fence++; value.lease = { token, fence: value.fence, expiresAt: now() + leaseMs }; value.phase = 'running';
  });
  try {
   for (const node of record.graph.nodes) {
    record = (await load(songId, id)).value; fence(record, token);
    if (record.nodes[node.operationId].status === 'verified') continue;
    const input = inputFor(record, node), priorStatus = record.nodes[node.operationId].status;
    if (record.nodes[node.operationId].inputHash && record.nodes[node.operationId].inputHash !== input.inputHash) integrity('Recovery input changed.');
    record = await mutate(songId, id, value => { fence(value, token); value.lease.expiresAt = now() + leaseMs;
     Object.assign(value.nodes[node.operationId], { status: 'running', inputHash: input.inputHash, error: null }); });
    let result;
    try {
     if (node.kind === 'edit_song_document') result = await verifyResult(record, node, input, { document: node.command.document });
     else {
      const adapter = adapterFor(node), context = { action: clone(node.action), executionOptions: childOptions };
      // Always reconcile the existing child's durable state before dispatch.
      let state = await (priorStatus === 'outcome_unknown' ? adapter.recover(context) : adapter.observe(context));
      if (state.status === 'prepared' || state.canContinue === true) {
       await current(record);
       state = await adapter.execute(context);
      }
      if (['succeeded', 'kept'].includes(state.status)) {
       if (!state.output) integrity('The audio child reported success without its saved result.');
       result = await verifyResult(record, node, input, { audio: state.output });
      } else {
       const status = ['failed', 'cancelled', 'blocked'].includes(state.status) ? 'failed'
        : state.status === 'outcome_unknown' ? 'outcome_unknown' : 'running';
       return mutate(songId, id, value => { fence(value, token); value.nodes[node.operationId].status = status;
        value.nodes[node.operationId].error = status === 'running' ? null : { code: `child_${state.status}`, message: state.blocker || `Required child ${state.status}.` };
        value.phase = status; value.lease = null; });
      }
     }
     record = await mutate(songId, id, value => { fence(value, token);
      Object.assign(value.nodes[node.operationId], { status: 'verified', inputHash: input.inputHash, output: result, outputHash: hash(result), error: null }); });
    } catch (error) {
     const latest = (await load(songId, id)).value;
     if (latest.nodes[node.operationId].status === 'verified') { record = latest; continue; }
     if (error.code === 'production_stage_fence_lost') {
      if (result) await mutate(songId, id, value => { if (!value.lateOutputs.some(item => item.outputHash === hash(result)))
       value.lateOutputs.push({ operationId: node.operationId, inputHash: input.inputHash, outputHash: hash(result), output: result, acceptance: 'quarantined' }); });
      return (await load(songId, id)).value;
     }
     return mutate(songId, id, value => { fence(value, token);
      const status = error.code === 'production_stage_integrity' || error.definitiveFailure === true ? 'failed' : 'outcome_unknown';
      value.nodes[node.operationId].status = status; value.nodes[node.operationId].error = { code: error.code ?? 'child_outcome_unknown', message: String(error.message).slice(0, 1000) };
      value.phase = status; value.lease = null; });
    }
   }
   return mutate(songId, id, value => { fence(value, token); value.candidate = resultManifest(value); value.phase = 'editable_ready'; value.lease = null; });
  } catch (error) {
   if (error.code === 'production_stage_fence_lost') return (await load(songId, id)).value;
   await mutate(songId, id, value => { if (value.lease?.token !== token) return false; value.lease = null; value.phase = 'outcome_unknown'; });
   throw error;
  }
 }
 const publicationFor = record => {
  if (!record.candidate) fail('production_stage_not_ready', 'All required children must save before Keep. The intermediate drafts remain available.');
  return createSongPlanPublication({ songId: record.songId, operationId: record.id, baseRevisionId: record.source.baseRevisionId,
   candidateManifestHash: record.candidate.candidateManifestHash, purpose: 'production_stages_keep' });
 };
 function confirmed(record, saved) {
  if (!saved?.publishedRevision?.id || saved.publication?.status !== 'saved'
   || hash(saved.publishedRevision.document) !== record.candidate.documentHash
   || saved.publication.publicationId !== publicationFor(record).publicationId) integrity('The saved revision does not match this complete candidate.');
  return { ...record, phase: 'saved', arbitration: 'keep', publication: { status: 'saved', revisionId: saved.publishedRevision.id },
   presentInCurrentRevision: hash(saved.currentRevision?.document) === record.candidate.documentHash };
 }
 async function get(songId, id) {
  const record = (await load(songId, id))?.value ?? null;
  if (!record?.candidate) return record;
  const saved = await readPublication({ songId: record.songId, publication: publicationFor(record) });
  if (!saved) return record;
  if (record.arbitration === 'cancel') integrity('A cancelled candidate has a committed publication.');
  return confirmed(record, saved);
 }
 async function keep(songId, id) {
  let record = (await load(songId, id))?.value;
  if (!record) throw new HttpError(404, 'not_found', 'Staged production was not found.');
  const publication = publicationFor(record);
  let saved = await readPublication({ songId, publication });
  if (saved) return { candidate: confirmed(record, saved), plan: saved, reused: true };
  if (record.arbitration === 'cancel') fail('production_stage_cancelled', 'Cancellation won before Keep.');
  if (!['editable_ready', 'publication_pending'].includes(record.phase)) fail('production_stage_not_ready', 'This combined request is not ready for Keep.');
  await current(record);
  for (const node of record.graph.nodes) {
   const input = inputFor(record, node), output = record.nodes[node.operationId].output;
   if (node.action) {
    const state = await adapterFor(node).observe({ action: clone(node.action), executionOptions: { identity: record.source.executionIdentity } });
    if (!['succeeded', 'kept'].includes(state.status) || hash(state.output) !== hash(output.audio)) integrity('The required durable child result no longer matches the staged output.');
   }
   const verified = await verifyResult(record, node, input, output);
   if (hash(verified) !== record.nodes[node.operationId].outputHash) integrity('The saved stage no longer verifies against its exact asset and document.');
  }
  record = await mutate(songId, id, value => {
   if (value.arbitration === 'cancel') fail('production_stage_cancelled', 'Cancellation won before Keep.');
   value.arbitration = 'keep'; value.phase = 'publication_pending'; value.publication = { status: 'pending', revisionId: null }; value.lease = null;
  });
  try {
   saved = await append({ songId, baseRevisionId: record.source.baseRevisionId, document: record.candidate.document,
    origin: 'user_edit', summary: record.action.label }, { publication, beforeWrite: async context => {
     const retained = (await load(songId, id))?.value;
     if (retained?.arbitration !== 'keep' || retained.candidate?.candidateManifestHash !== record.candidate.candidateManifestHash) integrity('The immutable Keep decision changed.');
     await assertInTransaction({ ...context, songId, source: record.source, graph: record.graph, candidateManifest: record.candidate });
    } });
   if (saved?.stale || saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('production_stage_stale', 'The Song, source, protection or saved asset changed before Keep. The candidate remains retained.');
   const result = confirmed(record, saved);
   const candidate = await mutate(songId, id, value => { value.phase = 'saved'; value.publication = result.publication; });
   return { candidate: { ...candidate, presentInCurrentRevision: result.presentInCurrentRevision }, plan: saved, reused: saved.reused === true };
  } catch (error) {
   // Read back first after any lost ACK. Never downgrade a committed revision.
   const recovered = await readPublication({ songId, publication });
   if (recovered) return { candidate: confirmed(record, recovered), plan: recovered, reused: true };
   await mutate(songId, id, value => { if (value.phase === 'saved') return false;
    if (error.code === 'production_stage_stale') value.phase = 'stale';
    value.publication = { status: 'reconciliation_required', revisionId: null }; });
   throw error;
  }
 }
 async function cancel(songId, id) {
  return mutate(songId, id, value => {
   if (value.arbitration === 'keep') fail('production_stage_keep_won', 'Keep already won this immutable candidate decision.');
   if (value.arbitration === 'cancel') return false;
   value.arbitration = 'cancel'; value.phase = 'cancelled'; value.fence++; value.lease = null;
   // Do not cancel durable provider children. Their eventual results remain in
   // their own history but cannot publish this cancelled graph.
  });
 }
 return Object.freeze({ create, get, run, keep, cancel, assertRecord });
}

export function mixedProductionStageView(record, { includeDocument = true } = {}) {
 const outputs = record.graph.nodes.filter(node => record.nodes[node.operationId].output?.audio)
  .map(node => ({ operationId: node.operationId, label: node.action.label, ...clone(record.nodes[node.operationId].output.audio) }));
 const lastVerified = [...record.graph.nodes].reverse().find(node => record.nodes[node.operationId].status === 'verified');
 return { id: record.id, songId: record.songId, sourceRevisionId: record.source.baseRevisionId,
  decisionHash: record.graph.decisionHash, graphHash: record.graphHash, status: record.phase,
  readiness: record.candidate ? 'editable_audio_candidate' : 'not_ready', audioProduced: outputs.length > 0,
  costAction: record.graph.costAction, arbitration: record.arbitration, blockers: [...clone(record.graph.blockers), ...(record.runtimeBlocker?[{...record.runtimeBlocker,code:'runtime_unavailable'}]:[])], outputs,
  nodes: record.graph.nodes.map(node => ({ operationId: node.operationId, kind: node.kind, dependencies: node.dependencies,
   mandatory: true, adapter: node.adapter ?? null, status: record.nodes[node.operationId].status,
   outputHash: record.nodes[node.operationId].outputHash, error: record.nodes[node.operationId].error })),
  candidateManifestHash: record.candidate?.candidateManifestHash ?? null,
  ...(includeDocument ? { document: record.candidate?.document ?? null,
   draftDocument: lastVerified ? record.nodes[lastVerified.operationId].output.document : record.graph.nodes[0].command.document } : {}),
  publication: record.publication, createdAt: record.createdAt, updatedAt: record.updatedAt };
}
