import test from 'node:test';
import assert from 'node:assert/strict';
import { getCanonicalPreviewSource } from '../src/preview-repository.mjs';

const song = '00000000-0000-4000-8000-000000000001';
const proposal = '00000000-0000-4000-8000-000000000002';
function harness(rows) {
  const inputs = [], queries = [];
  const request = { input(...args) { inputs.push(args); return request; }, async query(text) { queries.push(text); return { recordset: rows }; } };
  return { inputs, queries, options: { Sql: { UniqueIdentifier: 'uuid' }, database: async fn => fn({ request: () => request }) } };
}
const row = () => ({
  SongId: song, ProjectId: 'project', PlanId: 'plan', CurrentRevisionId: 'revision', PlanRevisionId: 'revision',
  VersionNumber: 3, SchemaVersion: 2, DocumentJson: '{"saved":"current"}',
  ProposalId: proposal, ProposalSongId: song, BasePlanRevisionId: 'revision', ProposalStatus: 'proposed',
  BeforeDocumentJson: '{"saved":"before"}', AfterDocumentJson: '{"saved":"after"}', OperationsJson: '[{"type":"rational_composition_alternatives"}]'
});
test('canonical preflight resolves Song/current revision/proposal in one read-only same-Song query', async () => {
  const h = harness([row()]);
  const source = await getCanonicalPreviewSource(song, proposal, h.options);
  assert.deepEqual(h.inputs, [['song', 'uuid', song], ['proposal', 'uuid', proposal]]);
  assert.equal(h.queries.length, 1);
  assert.match(h.queries[0], /c\.SongId=s\.SongId AND c\.PlanId=p\.PlanId AND c\.ProposalId=@proposal/);
  assert.match(h.queries[0], /r\.PlanId=p\.PlanId AND r\.PlanRevisionId=p\.CurrentRevisionId/);
  assert.doesNotMatch(h.queries[0], /\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i);
  assert.equal(source.songId, song); assert.equal(source.proposal.id, proposal);
  assert.deepEqual(source.currentRevision.document, { saved: 'current' });
  assert.deepEqual(source.proposal.beforeDocument, { saved: 'before' });
  assert.equal(source.proposal.status, 'proposed');
});
test('missing Song, current Plan and same-Song proposal remain distinct', async () => {
  for (const [rows, expected] of [
    [[], { missingSong: true }],
    [[{ SongId: song }], { missingPlan: true }],
    [[{ ...row(), ProposalId: null }], { missingProposal: true }]
  ]) {
    const h = harness(rows);
    assert.deepEqual(await getCanonicalPreviewSource(song, proposal, h.options), expected);
    assert.equal(h.queries.length, 1);
  }
});
test('damaged stored proposal JSON is not converted into an empty valid proposal', async () => {
  const h = harness([{ ...row(), OperationsJson: '{invalid' }]);
  await assert.rejects(getCanonicalPreviewSource(song, proposal, h.options), SyntaxError);
});

test('migration extends scope additively and retains original compiler-v1 migration bytes', async () => {
  const { readFile } = await import('node:fs/promises');
  const { sha256Hex } = await import('../src/domain.mjs');
  const old = await readFile(new URL('../sql/004_preview_sets.sql', import.meta.url));
  assert.equal(sha256Hex(old), '780a4d8d1d412ea3c0dbb770dea1ac0d2016f55f80da936ef6b43be6c0e48d5e');
  const migration = await readFile(new URL('../sql/016_canonical_preview_scope.sql', import.meta.url), 'utf8');
  assert.match(migration, /ALTER COLUMN SectionDefinitionId uniqueidentifier NULL/);
  assert.match(migration, /DEFAULT \('legacy_section'\) WITH VALUES/);
  assert.match(migration, /ScopeKind='legacy_section' AND SectionDefinitionId IS NOT NULL AND ScopeJson IS NULL AND CompilerVersion=1/);
  assert.match(migration, /ScopeKind='canonical_occurrence_v1' AND SectionDefinitionId IS NULL AND SectionInstanceId IS NULL AND CompilerVersion=2/);
  assert.match(migration, /ISJSON\(ScopeJson\)=1/);
  for (const key of ['songId', 'planRevisionId', 'proposalId', 'occurrenceId', 'compositionSha256', 'reviewSelectionSha256', 'preparationSha256', 'range.startBeat.n', 'range.endBeat.d', 'melody.eventIds', 'harmony.acknowledged']) assert.ok(migration.includes(`$.${key}`), key);
  assert.doesNotMatch(migration, /\b(?:DELETE|TRUNCATE|DROP TABLE|UPDATE dbo\.PreviewSets)\b/i);
});

test('mixed-version readers preserve legacy request hashes and expose canonical scope without fabricated UUIDs', async () => {
  const { previewSetBase } = await import('../src/preview-repository.mjs');
  const legacy = { IdempotencyKey: 'legacy-original-key', PreviewSetId: proposal, SongId: song, PlanId: proposal, SourcePlanRevisionId: song, SectionDefinitionId: proposal, SectionInstanceId: null, RequestSha256: Buffer.from('a'.repeat(64), 'hex'), CompilerVersion: 1, ContextJson: JSON.stringify({ requestContext: { lyrics: 'Exact', settings: { cot: 'full' } }, sectionSnapshot: { name: 'Verse' }, abc: { text: 'ABC', sha256: 'b'.repeat(64), source: 'plan_asset' } }), ConstraintsJson: '{}', DecisionJson: null };
  const old = previewSetBase(legacy);
  assert.equal(old.idempotencyKey, 'legacy-original-key');
  assert.equal(old.scopeKind, 'legacy_section'); assert.equal(old.requestSha256, 'a'.repeat(64)); assert.equal(old.compilerVersion, 1); assert.equal(old.context.abc, 'ABC');
  const scope = { version: 1, kind: 'canonical_occurrence_v1', proposalId: proposal, occurrenceId: 'verse-a', range: { startBeat: { n: 0, d: 1 }, endBeat: { n: 4, d: 1 } } };
  const canonical = previewSetBase({ ...legacy, ScopeKind: scope.kind, ScopeJson: JSON.stringify(scope), CompilerVersion: 2, SectionDefinitionId: null, SectionInstanceId: null, IdempotencyKey: 'canonical-key', ContextJson: JSON.stringify({ input: { purpose: 'vocal' }, preparationEvidence: { productionReady: false } }) });
  assert.equal(canonical.sectionDefinitionId, null); assert.equal(canonical.sectionInstanceId, null); assert.equal(canonical.scope.occurrenceId, 'verse-a');
  assert.equal(canonical.idempotencyKey, 'canonical-key'); assert.equal(canonical.preparationEvidence.productionReady, false);
  assert.deepEqual(canonical.canonicalInput, { purpose: 'vocal' });
});

test('legacy and canonical collections never leak the other scope to an incompatible client', async () => {
  const { listPreviewSets, listCanonicalPreviewSets } = await import('../src/preview-repository.mjs');
  for (const [read, kind] of [[listPreviewSets, 'legacy_section'], [listCanonicalPreviewSets, 'canonical_occurrence_v1']]) {
    const queries = [], saved = { ScopeKind: kind, PreviewSetId: proposal };
    const req = { input() { return this; }, async query(query) { queries.push(query); return { recordset: [saved] }; } };
    const result = await read(song, { database: async fn => fn({ request: () => req }), Sql: { UniqueIdentifier: 'uuid' }, readSet: async (_pool, value) => value });
    assert.deepEqual(result, [saved]); assert.match(queries[0], new RegExp(`ScopeKind='${kind}'`));
  }
});

test('saved canonical candidates retain partial/unknown outcomes and derive score Keep without implying audio placement', async () => {
  const { previewSetDto } = await import('../src/preview-repository.mjs');
  const { sha256Hex, stableJson } = await import('../src/domain.mjs');
  const composition = { saved: 'canonical chosen B' }, chosenHash = sha256Hex(stableJson(composition));
  const set = { PreviewSetId: proposal, SongId: song, PlanId: proposal, SourcePlanRevisionId: song, SectionDefinitionId: null, SectionInstanceId: null, ScopeKind: 'canonical_occurrence_v1', ScopeJson: JSON.stringify({ kind: 'canonical_occurrence_v1', proposalId: proposal }), CompilerVersion: 2, ContextJson: '{}', ConstraintsJson: '{}', RequestSha256: Buffer.alloc(32), DecisionJson: null };
  const candidates = ['A', 'B', 'C'].map((slot, index) => ({ CandidateId: `${proposal}-${slot}`, PreviewSetId: proposal, SongId: song, Slot: slot, GenerationId: slot, CandidateJson: JSON.stringify({ label: `Choice ${slot}`, compositionSha256: slot === 'B' ? chosenHash : String(index).repeat(64), compiledRequestHash: 'c'.repeat(64), projection: { abc: `ABC-${slot}` }, lyricSelection: { lyrics: 'Exact' } }) }));
  const req = { input() { return this; }, async query(query) { return { recordset: query.includes('FROM dbo.PreviewCandidates') ? candidates : [{ BasePlanRevisionId: song, AppliedPlanRevisionId: proposal, CurrentRevisionId: song, DocumentJson: JSON.stringify({ composition }) }] }; } };
  let resultReads = 0;
  const result = await previewSetDto({ request: () => req }, set, { generationResult: async slot => { resultReads++; return { generation: { status: slot === 'A' ? 'succeeded' : 'failed' }, takes: slot === 'A' ? [{ id: 'retained-take', audio: { sha256: 'd'.repeat(64) } }] : [] }; }, jobForGeneration: async slot => ({ status: slot === 'C' ? 'outcome_unknown' : slot === 'A' ? 'succeeded' : 'failed' }) });
  assert.equal(resultReads, 3); assert.equal(result.status, 'partial_outcome_unknown');
  assert.equal(result.candidates[2].status, 'outcome_unknown'); assert.equal(result.candidates[0].takes[0].id, 'retained-take');
  assert.equal(result.candidates[1].compositionSha256, chosenHash);
  assert.deepEqual(result.scoreDecision, { status: 'applied', slot: 'B', candidateId: `${proposal}-B`, planRevisionId: proposal, isCurrentRevision: false });
  assert.equal(result.appliedPlanRevisionId, undefined, 'canonical score history does not use the legacy preview Apply marker');
});

test('canonical preview discussion keeps typed selection and actual candidate hashes while preserving unknown outcome', async () => {
  const { resolveCoproducerContext } = await import('../src/coproducer-repository.mjs');
  const savedCandidate = { label: 'Different melody', compositionSha256: 'a'.repeat(64), effectiveMusicalConditioningSha256: 'b'.repeat(64), submittedAbcSha256: 'c'.repeat(64), compiledRequest: { lyrics: 'Do not copy source text into this metadata context.' } };
  const scope = { kind: 'canonical_occurrence_v1', proposalId: proposal, occurrenceId: 'verse-a', range: { startBeat: { n: 0, d: 1 }, endBeat: { n: 4, d: 1 } } };
  const saved = { PreviewSetId: proposal, SongId: song, ScopeKind: scope.kind, ScopeJson: JSON.stringify(scope), SourcePlanRevisionId: song, SectionDefinitionId: null, SectionInstanceId: null, ConstraintsJson: '{}', CandidateId: proposal, Slot: 'B', GenerationId: song, CandidateJson: JSON.stringify(savedCandidate), GenerationStatus: 'failed', JobStatus: 'outcome_unknown', AudioDurationMs: null };
  const queries = [];
  class Request {
    input() { return this; }
    async query(query) { queries.push(query); return { recordset: [saved] }; }
  }
  for (const kind of ['preview_set', 'preview_candidate']) {
    const context = await resolveCoproducerContext({}, { songId: song, baseRevisionId: song, context: { kind, id: proposal }, document: {}, RequestClass: Request });
    assert.equal(context.previewSet.scopeKind, scope.kind); assert.deepEqual(context.previewSet.scope, scope);
    assert.equal(context.previewSet.sectionDefinitionId, null);
    const candidate = kind === 'preview_set' ? context.previewSet.candidates[0] : context.candidate;
    assert.equal(candidate.compositionSha256, savedCandidate.compositionSha256);
    assert.equal(candidate.effectiveMusicalConditioningSha256, savedCandidate.effectiveMusicalConditioningSha256);
    assert.equal(candidate.status, 'outcome_unknown'); assert.equal(candidate.compiledRequest, undefined);
  }
  assert.ok(queries.some(query => query.includes('c.CandidateJson')));
  assert.ok(queries.filter(query => query.includes('dbo.PreviewCandidates')).every(query => query.includes('LEFT JOIN dbo.Jobs')));
});
