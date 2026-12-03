import assert from 'node:assert/strict';
import { rationalFixture } from './rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../../src/composition-v3.mjs';
import { compileRationalAlternatives } from '../../src/rational-composition-alternatives.mjs';
import { compileCanonicalPreview, validateCanonicalPreviewInput } from '../../src/canonical-preview.mjs';
import { sha256Hex, stableJson, stableUuid } from '../../src/domain.mjs';

export const admissionId = label => stableUuid(`canonical-preview-admission-fixture:${label}`);
export const admissionHash = value => sha256Hex(stableJson(value));
export const admissionNow = new Date('2026-10-04T12:00:00.000Z');
export const admissionSettings = Object.freeze({
  providerDispatchEnabled: true, rendererUrl: 'https://renderer.invalid', rendererRevision: 'fixture-pinned-revision',
  rendererImageDigest: `sha256:${'a'.repeat(64)}`, rendererModelId: 'yue2-q4',
  storageAccount: 'fixture-account', storageContainer: 'fixture-container'
});

/** Saved canonical Song, intentionally without legacy section definitions/instances. */
export function canonicalPreviewAdmissionFixture() {
  const f = rationalFixture();
  delete f.planDocument.title;
  Object.assign(f.planDocument, { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' });
  Object.assign(f.planDocument.musicalPlan, { schemaVersion: 1, vocalTreatment: 'Supplied vocal line', referenceUses: [], protectedMaterial: [] });
  f.planDocument.musicalPlan.occurrences[1].transitionIntent = 'Stop';
  f.planSha256 = admissionHash(f.planDocument);
  for (const unit of f.units) unit.planSha256 = f.planSha256;
  const document = { ...f.planDocument, schemaVersion: 2, composition: assembleCompositionV3(f) };
  const songId = admissionId('song'), projectId = admissionId('project'), planId = admissionId('plan'), revisionId = admissionId('revision'), proposalId = admissionId('proposal');
  const operation = { type: 'rational_composition_alternatives', occurrenceId: 'verse-a', partId: 'vocal', variants: ['A', 'B', 'C'].map((slot, index) => ({ slot, label: `Vocal choice ${slot}`, changes: [{ eventId: 'verse-a:vocal-note', midi: 70 + index }] })) };
  const alternatives = compileRationalAlternatives({ document, operation, baseRevisionId: revisionId, selection: { occurrenceId: 'verse-a', partId: 'vocal', allowedChanges: ['pitch'] } });
  const source = {
    songId, projectId, planId,
    currentRevision: { id: revisionId, songPlanId: planId, revisionNumber: 7, schemaVersion: 2, document },
    proposal: { id: proposalId, songId, baseRevisionId: revisionId, status: 'proposed', beforeDocument: structuredClone(document), afterDocument: alternatives.afterDocument, operations: [alternatives.operation] }
  };
  const input = validateCanonicalPreviewInput({
    version: 1, intent: 'generated_interpretation_preview', planRevisionId: revisionId,
    compositionSha256: admissionHash(document.composition), proposalId, occurrenceId: 'verse-a',
    range: { startBeat: { n: 0, d: 1 }, endBeat: { n: 4, d: 1 } },
    melody: { voiceId: 'verse-a:voice:vocal', eventIds: ['verse-a:vocal-note', 'verse-a:vocal-rest'] },
    harmony: { mode: 'none', eventIds: [], acknowledged: true }, purpose: 'vocal',
    settings: { style: 'Warm acoustic vocal', cot: 'full', guidance_scale: 1.5, num_inference_steps: 10, semantic_min_tokens: 0, semantic_max_tokens: 128 },
    seeds: { A: 11, B: 12, C: 13 }
  });
  const preparation = compileCanonicalPreview({ source, input, modelId: admissionSettings.rendererModelId });
  assert.equal(preparation.status, 'prepared_with_losses');
  const preparationSha256 = preparation.reportSha256;
  const renderer = { name: 'Fixture YuE2 renderer', modelId: admissionSettings.rendererModelId, backend: 'cuda', revision: admissionSettings.rendererRevision, imageDigest: admissionSettings.rendererImageDigest, configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true } };
  const args = { songId, input, preparationSha256, idempotencyKey: 'canonical-preview-fixture-key', requestHash: admissionHash({ compilerVersion: 2, songId, input, preparationSha256 }), renderer };
  return { source, input, preparation, preparationSha256, renderer, args };
}

function currentRow(source) {
  return {
    SongId: source.songId, ProjectId: source.projectId, PlanId: source.planId,
    CurrentRevisionId: source.currentRevision.id, PlanRevisionId: source.currentRevision.id,
    VersionNumber: source.currentRevision.revisionNumber, SchemaVersion: source.currentRevision.schemaVersion,
    DocumentJson: JSON.stringify(source.currentRevision.document), ParentRevisionId: admissionId('previous-revision'),
    Origin: 'coproducer', Summary: 'Saved canonical source', RestoreFromRevisionId: null, CreatedAt: admissionNow
  };
}
function proposalRow(source) {
  return {
    ProposalId: source.proposal.id, ProposalSongId: source.proposal.songId, SongId: source.proposal.songId, PlanId: source.planId,
    BasePlanRevisionId: source.proposal.baseRevisionId, ProposalStatus: source.proposal.status, Status: source.proposal.status,
    BeforeDocumentJson: JSON.stringify(source.proposal.beforeDocument), AfterDocumentJson: JSON.stringify(source.proposal.afterDocument), OperationsJson: JSON.stringify(source.proposal.operations)
  };
}
const copyTables = value => {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map(copyTables);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyTables(item)]));
  return value;
};

/** Strict fake SQL only. Transactions isolate staged rows and rollback the entire batch;
 * a serial gate also lets overlapping same-key tests simulate a committed competitor.
 * No service, live pool, Blob, renderer or worker is created by this harness. */
export function canonicalPreviewSqlHarness({ fixture = canonicalPreviewAdmissionFixture(), ...options } = {}) {
  const state = {
    source: structuredClone(fixture.source), settings: { ...admissionSettings },
    tables: { previewSets: [], candidates: [], generations: [], jobs: [], renderers: [] },
    statements: [], transactions: [], insertCalls: [], rendererCalls: [],
    missingSong: false, missingPlan: false, missingProposal: false,
    skipOutsidePrior: false, ...options
  };
  let tail = Promise.resolve();
  function prior(tables, inputs) { return tables.previewSets.filter(row => row.IdempotencyKey === inputs.key); }
  function insertRow(statement, inputs) {
    const match = statement.match(/^INSERT\s+(?:INTO\s+)?dbo\.\w+\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
    assert.ok(match, `Unsupported fake INSERT: ${statement}`);
    const columns = match[1].split(',').map(value => value.trim());
    const values = match[2].split(',').map(value => value.trim());
    assert.equal(columns.length, values.length);
    return Object.fromEntries(columns.map((column, index) => {
      const value = values[index];
      if (value === 'NULL') return [column, null];
      if (/^N?'[^']*'$/.test(value)) return [column, value.replace(/^N?'/, '').replace(/'$/, '')];
      if (/^\d+$/.test(value)) return [column, Number(value)];
      assert.match(value, /^@\w+$/); assert.ok(Object.hasOwn(inputs, value.slice(1)), `Missing bound input ${value}`);
      return [column, inputs[value.slice(1)]];
    }));
  }
  class Connection {
    request() { return new Request(this); }
    async query(raw, inputs, types) {
      const statement = raw.replace(/\s+/g, ' ').trim(), transactional = this instanceof Transaction;
      const log = { statement, inputs, types, transactional, transaction: transactional ? this : null };
      state.statements.push(log);
      await state.beforeQuery?.(log, state);
      const tables = transactional ? this.tables : state.tables;
      if (/^SELECT\b/i.test(statement) && /FROM dbo\.PreviewSets\b/i.test(statement) && /IdempotencyKey\s*=\s*@key/.test(statement)) {
        return { recordset: !transactional && state.skipOutsidePrior ? [] : prior(tables, inputs) };
      }
      if (/^SELECT\b/i.test(statement) && /FROM dbo\.SongPlans\s+p\b/i.test(statement)) {
        return { recordset: state.missingSong || state.missingPlan ? [] : [currentRow(state.source)] };
      }
      if (/^SELECT\b/i.test(statement) && /FROM dbo\.CoproducerProposals\b/i.test(statement)) {
        return { recordset: state.missingProposal ? [] : [proposalRow(state.source)] };
      }
      if (/^SELECT\b/i.test(statement) && /FROM dbo\.Songs\b/i.test(statement)) {
        return { recordset: state.missingSong ? [] : [{ SongId: state.source.songId, ProjectId: state.source.projectId, found: 1 }] };
      }
      if (/^INSERT (?:INTO )?dbo\.PreviewSets\b/i.test(statement)) {
        assert.equal(transactional, true, 'Preview Set insert must be transactional');
        const row = insertRow(statement, inputs);
        assert.equal(tables.previewSets.some(existing => existing.PreviewSetId === row.PreviewSetId || existing.IdempotencyKey === row.IdempotencyKey), false, 'Duplicate durable Preview Set');
        tables.previewSets.push(row); return { recordset: [] };
      }
      if (/^INSERT (?:INTO )?dbo\.PreviewCandidates\b/i.test(statement)) {
        assert.equal(transactional, true, 'Candidate insert must be transactional');
        const row = insertRow(statement, inputs);
        if (state.failCandidateSlot === row.Slot) throw new Error(`injected candidate ${row.Slot} failure`);
        tables.candidates.push(row); return { recordset: [] };
      }
      throw new Error(`Unexpected canonical admission SQL: ${statement}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool) { super(); assert.equal(pool, poolInstance); state.transactions.push(this); this.committed = false; this.rolledBack = false; }
    async begin(level) {
      this.level = level;
      const previous = tail;
      tail = new Promise(resolve => { this.release = resolve; });
      await previous;
      this.tables = copyTables(state.tables);
      this.begun = true;
    }
    async commit() {
      assert.equal(this.begun, true); assert.equal(this.rolledBack, false);
      state.tables = this.tables; this.committed = true; this.release();
      if (state.failCommitAcknowledgement) { state.failCommitAcknowledgement = false; throw new Error('injected lost commit acknowledgement'); }
    }
    async rollback() { if (!this.committed) this.rolledBack = true; this.release?.(); }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.inputs = {}; this.types = {}; }
    input(name, type, value) { this.inputs[name] = value; this.types[name] = type; return this; }
    query(statement) { return this.connection.query(statement, this.inputs, this.types); }
  }
  const Sql = { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' }, UniqueIdentifier: 'uuid', MAX: 'max', SmallInt: 'smallint', Int: 'int', Bit: 'bit',
    NVarChar: n => `nvarchar(${n})`, VarChar: n => `varchar(${n})`, Char: n => `char(${n})`, Binary: n => `binary(${n})`, DateTime2: n => `datetime2(${n})` };
  const poolInstance = new Connection();
  const deps = {
    database: callback => callback(poolInstance), Sql, settings: state.settings, now: () => new Date(admissionNow),
    ensureRenderer: async (tx, renderer) => {
      assert.ok(tx instanceof Transaction); state.rendererCalls.push({ tx, renderer });
      if (state.failRenderer) throw new Error('injected renderer configuration failure');
      const rendererId = admissionId('renderer'); tx.tables.renderers.push({ id: rendererId, renderer }); return rendererId;
    },
    insertGeneration: async (tx, input) => {
      assert.ok(tx instanceof Transaction); state.insertCalls.push({ tx, ...input });
      if (state.failGenerationAt === state.insertCalls.length) throw new Error(`injected generation ${state.insertCalls.length} failure`);
      assert.equal(tx.tables.generations.some(row => row.id === input.generationId), false, 'Duplicate generation ID');
      const generation = { id: input.generationId, status: 'queued', ...input };
      tx.tables.generations.push(generation); tx.tables.jobs.push({ id: admissionId(input.generationId), generationId: input.generationId, status: 'queued' });
      return generation;
    }
  };
  return { fixture, state, deps };
}
