import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid, requireUuid } from './domain.mjs';

export const COPRODUCER_PROPOSAL_VERSION = 1;
export const coproducerProposalId = requestMessageId => stableUuid(`coproducer-proposal-run:${requireUuid(requestMessageId, 'requestMessageId').toLowerCase()}`);
export const coproducerProposalHash = value => sha256Hex(stableJson(value));
const fail = () => { throw new HttpError(409, 'coproducer_journal_integrity', 'The saved planner journal differs from its exact request. No provider request was repeated.'); };
const copy = value => JSON.parse(JSON.stringify(value));
export function createCoproducerProposalStore(backend) {
  function validate(record, songId, requestMessageId) {
    if (!record || record.version !== COPRODUCER_PROPOSAL_VERSION || record.kind !== 'coproducer_proposal'
        || record.songId !== songId || record.requestMessageId !== requestMessageId || record.id !== coproducerProposalId(requestMessageId)
        || record.immutableSha256 !== coproducerProposalHash(record.immutable)
        || record.immutable.started.message.id.toLowerCase() !== requestMessageId.toLowerCase()
        || record.immutable.songId !== songId) fail();
    for (const attempt of Object.values(record.attempts ?? {})) {
      if (attempt.request && (attempt.requestSha256 !== coproducerProposalHash(attempt.request)
          || attempt.requestBodySha256 !== sha256Hex(attempt.requestBodyText)
          || stableJson(JSON.parse(attempt.requestBodyText)) !== stableJson(attempt.request))) fail();
      for (const field of ['wire', 'completion', 'failure']) if (attempt[field] && attempt[`${field}Sha256`] !== coproducerProposalHash(attempt[field])) fail();
    }
    return record;
  }
  async function read(songId, requestMessageId) {
    songId = requireUuid(songId, 'songId'); requestMessageId = requireUuid(requestMessageId, 'requestMessageId');
    const found = await backend.readVersioned(songId, coproducerProposalId(requestMessageId));
    if (found) validate(found.value, songId, requestMessageId);
    return found;
  }
  async function create(immutable) {
    immutable = copy(immutable);
    const songId = requireUuid(immutable.songId, 'songId'), requestMessageId = requireUuid(immutable.started.message.id, 'requestMessageId');
    const now = new Date().toISOString();
    const record = { version: COPRODUCER_PROPOSAL_VERSION, kind: 'coproducer_proposal', songId, requestMessageId,
      id: coproducerProposalId(requestMessageId), immutable, immutableSha256: coproducerProposalHash(immutable),
      phase: 'admitted', attempts: {}, publication: null, error: null, createdAt: now, updatedAt: now };
    validate(record, songId, requestMessageId);
    if (await backend.compareAndSwap(songId, record.id, null, record)) return record;
    const previous = await read(songId, requestMessageId);
    if (!previous || previous.value.immutableSha256 !== record.immutableSha256) fail();
    return previous.value;
  }
  async function update(songId, requestMessageId, change) {
    for (let index = 0; index < 32; index++) {
      const old = await read(songId, requestMessageId);
      if (!old) fail();
      const next = copy(old.value);
      if (change(next) === false) return old.value;
      if (next.immutableSha256 !== old.value.immutableSha256) fail();
      const previous = old.value.attempts.generic, after = next.attempts.generic;
      // Exact evidence is append-only. A progress writer cannot replace it.
      for (const field of ['request', 'requestBodyText', 'wire', 'completion', 'failure']) {
        if (previous?.[field] != null && coproducerProposalHash(previous[field]) !== coproducerProposalHash(after?.[field])) fail();
      }
      next.updatedAt = new Date().toISOString(); validate(next, songId, requestMessageId);
      if (await backend.compareAndSwap(songId, next.id, old.etag, next)) return next;
    }
    throw new HttpError(409, 'coproducer_journal_busy', 'Another worker is retaining this planner request. Nothing was repeated.');
  }
  return { create, read, update, find: async (songId, requestMessageId) => (await read(songId, requestMessageId))?.value ?? null };
}
let configured;
export function configuredCoproducerProposalStore() {
  configured ??= createCoproducerProposalStore(createProductionStageStore({ production: config.production,
    rootDirectory: path.resolve(process.env.CONTROL_COPRODUCER_PROPOSAL_SPOOL ?? 'work/coproducer-proposals'),
    namespace: 'coproducer-proposal-stages', storageAccount: config.storageAccount,
    storageContainer: config.storageContainer, credential: azureCredential() }));
  return configured;
}
