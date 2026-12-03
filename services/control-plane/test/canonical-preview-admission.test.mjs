import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanonicalPreviewSet } from '../src/preview-repository.mjs';
import { dispatchPreviewRoute } from '../src/preview-api.mjs';
import { compileCanonicalPreview } from '../src/canonical-preview.mjs';
import { rendererRequest, sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { admissionHash, admissionId, admissionNow, admissionSettings, canonicalPreviewAdmissionFixture, canonicalPreviewSqlHarness } from './fixtures/canonical-preview-admission-fixture.mjs';

const slots = ['A', 'B', 'C'];
const expectedRequestHash = args => admissionHash({ compilerVersion: 2, songId: args.songId, input: args.input, preparationSha256: args.preparationSha256 });
const zeroRows = state => {
  for (const [name, rows] of Object.entries(state.tables)) assert.equal(rows.length, 0, `${name} must have no committed rows`);
};
const noAdmissionEffects = state => {
  zeroRows(state); assert.equal(state.insertCalls.length, 0); assert.equal(state.rendererCalls.length, 0);
};
const admittedCounts = state => {
  for (const [name, count] of Object.entries({ previewSets: 1, candidates: 3, generations: 3, jobs: 3, renderers: 1 })) assert.equal(state.tables[name].length, count, name);
};

function routeHarness(options = {}) {
  const h = canonicalPreviewSqlHarness(options), events = [], calls = { source: 0, create: 0, wake: 0 };
  const { fixture, state } = h;
  const dto = row => row && {
    id: row.PreviewSetId, songId: row.SongId, sourcePlanRevisionId: row.SourcePlanRevisionId,
    compilerVersion: row.CompilerVersion, scopeKind: row.ScopeKind, scope: JSON.parse(row.ScopeJson), status: 'queued',
    candidates: state.tables.candidates.filter(candidate => candidate.PreviewSetId === row.PreviewSetId).map(candidate => ({ id: candidate.CandidateId, slot: candidate.Slot, generationId: candidate.GenerationId, status: 'queued' }))
  };
  const repository = {
    async getSong(songId) { assert.equal(songId, fixture.source.songId); return state.missingSong ? null : { id: songId }; },
    async listCanonicalPreviewSets(songId) { events.push('list'); return state.tables.previewSets.filter(row => row.SongId === songId && row.ScopeKind === 'canonical_occurrence_v1').map(dto); },
    async findPreviewSetByIdempotencyKey(key, requestHash) {
      events.push('probe'); const row = state.tables.previewSets.find(item => item.IdempotencyKey === key);
      return row ? { previewSetId: row.PreviewSetId, conflict: row.RequestSha256.toString('hex') !== requestHash } : null;
    },
    async getCanonicalPreviewSource(songId, proposalId) {
      events.push('source'); calls.source++;
      assert.equal(songId, fixture.source.songId); assert.equal(proposalId, fixture.source.proposal.id);
      if (state.rejectSourceRead) assert.fail('Committed recovery must not read/recompile current source');
      if (state.apiSourceFailure) return { [state.apiSourceFailure]: true };
      return structuredClone(state.source);
    },
    async createCanonicalPreviewSet(args) { events.push('persist'); calls.create++; return createCanonicalPreviewSet(args, h.deps); },
    async getPreviewSet(id, songId) {
      events.push('readback');
      if (state.failReadback) throw new Error('injected readback failure');
      return dto(state.tables.previewSets.find(row => row.PreviewSetId === id && (!songId || row.SongId === songId)));
    }
  };
  const notify = async () => { events.push('wake'); calls.wake++; return { state: 'notified' }; };
  const route = { method: 'POST', pathname: `/v1/songs/${fixture.source.songId}/canonical-preview-sets`, body: { ...fixture.input, preparationSha256: fixture.preparationSha256 }, idempotencyKey: fixture.args.idempotencyKey };
  const dispatch = (request = route, settings = state.settings) => dispatchPreviewRoute(request, repository, notify, settings);
  return { ...h, events, calls, repository, route, dispatch };
}

test('canonical admission atomically queues exactly three jobs against typed saved scope and exact native requests', async () => {
  const h = canonicalPreviewSqlHarness(), beforeSource = stableJson(h.state.source), beforeArgs = stableJson(h.fixture.args);
  const saved = await createCanonicalPreviewSet(h.fixture.args, h.deps);
  assert.equal(saved.reused, false); assert.equal(saved.generations.length, 3); admittedCounts(h.state);
  const [row] = h.state.tables.previewSets;
  assert.equal(row.ScopeKind, 'canonical_occurrence_v1'); assert.equal(row.CompilerVersion, 2);
  assert.equal(row.SectionDefinitionId, null); assert.equal(row.SectionInstanceId, null);
  assert.equal(row.SongId, h.fixture.source.songId); assert.equal(row.PlanId, h.fixture.source.planId);
  assert.equal(row.SourcePlanRevisionId, h.fixture.source.currentRevision.id);
  assert.equal(row.RequestSha256.toString('hex'), h.fixture.args.requestHash);
  assert.equal(saved.previewSetId, stableUuid(`service-road-preview-set:${h.fixture.args.idempotencyKey}`));
  const scope = JSON.parse(row.ScopeJson), context = JSON.parse(row.ContextJson), constraints = JSON.parse(row.ConstraintsJson);
  assert.equal(scope.occurrenceId, h.fixture.input.occurrenceId); assert.deepEqual(scope.range, h.fixture.input.range);
  assert.equal(scope.proposalId, h.fixture.input.proposalId); assert.equal(scope.compositionSha256, h.fixture.input.compositionSha256);
  assert.equal(scope.preparationSha256, h.fixture.preparationSha256);
  assert.deepEqual(context.input, h.fixture.input);
  assert.equal(context.preparationEvidence.reportSha256, h.fixture.preparationSha256);
  assert.deepEqual(context.preparationEvidence.losses, h.fixture.preparation.losses);
  assert.equal(context.preparationEvidence.productionReady, false);
  assert.equal(constraints.outputContract.waveformConditioning, false);
  assert.equal(constraints.outputContract.originalRecordingReuse, false);
  assert.equal(constraints.outputContract.exactScoreEnforcement, false);
  assert.deepEqual(h.state.tables.candidates.map(candidate => candidate.Slot), slots);
  for (const [index, call] of h.state.insertCalls.entries()) {
    const slot = slots[index], prepared = h.fixture.preparation.candidates[index], stored = JSON.parse(h.state.tables.candidates[index].CandidateJson);
    assert.equal(call.input.projectId, h.fixture.source.projectId);
    assert.equal(call.input.songId, h.fixture.source.songId);
    assert.equal(call.generationId, stableUuid(`${saved.previewSetId}:generation:${slot}`));
    assert.notEqual(call.generationId, prepared.generationId, 'Preflight provisional IDs are never admitted');
    assert.deepEqual(call.requestJson, prepared.request);
    assert.equal(call.submittedAbcSha256, sha256Hex(prepared.projection.abc));
    assert.equal(call.submittedRequestSha256, rendererRequest(call.generationId, call.requestJson, admissionSettings.rendererModelId).submitted_request_sha256);
    assert.equal(call.submittedSettings.preview.preparationSha256, h.fixture.preparationSha256);
    assert.equal(call.submittedSettings.preview.scopeKind, 'canonical_occurrence_v1');
    assert.deepEqual(call.submittedSettings.canonicalProjection.projection, prepared.projection);
    assert.deepEqual(stored.lyricSelection, prepared.lyricSelection);
    assert.equal(stored.effectiveMusicalConditioningSha256, prepared.effectiveMusicalConditioningSha256);
    assert.equal(call.submittedAt.getTime(), admissionNow.getTime());
    assert.equal(call.queuedAt.getTime(), admissionNow.getTime() + index);
    assert.equal(call.tx, h.state.transactions[0]);
  }
  assert.equal(h.state.rendererCalls[0].tx, h.state.transactions[0]);
  assert.equal(h.state.transactions[0].level, 'SERIALIZABLE'); assert.equal(h.state.transactions[0].committed, true);
  assert.equal(stableJson(h.state.source), beforeSource); assert.equal(stableJson(h.fixture.args), beforeArgs);
  assert.ok(h.state.statements.every(item => !/\b(?:UPDATE|DELETE|MERGE)\b/.test(item.statement)), 'Admission must not edit the Song, proposal, arrangement, or accepted take');
});

test('admission takes SongPlan lock first, checks locked idempotency, then locks a same-Song same-Plan proposal', async () => {
  const h = canonicalPreviewSqlHarness(); await createCanonicalPreviewSet(h.fixture.args, h.deps);
  const tx = h.state.statements.filter(item => item.transactional);
  assert.match(tx[0].statement, /FROM dbo\.SongPlans p WITH \(UPDLOCK,HOLDLOCK\)/);
  assert.match(tx[0].statement, /s\.ProjectId/); assert.match(tx[0].statement, /s\.SongId=p\.SongId/);
  assert.match(tx[1].statement, /FROM dbo\.PreviewSets WITH \(UPDLOCK,HOLDLOCK\) WHERE IdempotencyKey=@key/);
  assert.match(tx[2].statement, /FROM dbo\.CoproducerProposals WITH \(UPDLOCK,HOLDLOCK\)/);
  assert.match(tx[2].statement, /ProposalId=@proposal AND SongId=@song AND PlanId=@plan/);
  assert.deepEqual(tx[2].inputs, { song: h.fixture.source.songId, plan: h.fixture.source.planId, proposal: h.fixture.source.proposal.id });
  assert.equal(tx.find(item => /INSERT dbo\.PreviewSets/.test(item.statement)).types.hash, 'binary(32)');
});

for (const scenario of ['renderer', 'generation-2', 'candidate-B']) {
  test(`a ${scenario} failure rolls back the whole comparison, including earlier jobs and renderer configuration`, async () => {
    const h = canonicalPreviewSqlHarness({ failRenderer: scenario === 'renderer', failGenerationAt: scenario === 'generation-2' ? 2 : null, failCandidateSlot: scenario === 'candidate-B' ? 'B' : null });
    await assert.rejects(createCanonicalPreviewSet(h.fixture.args, h.deps), /injected/);
    zeroRows(h.state); assert.equal(h.state.transactions[0].rolledBack, true); assert.equal(h.state.transactions[0].committed, false);
    if (scenario !== 'renderer') assert.equal(h.state.insertCalls.length, 2, 'An earlier generation/job existed in the aborted transaction');
    delete h.state.failRenderer; delete h.state.failGenerationAt; delete h.state.failCandidateSlot;
    const retried = await createCanonicalPreviewSet(h.fixture.args, h.deps);
    assert.equal(retried.reused, false); admittedCounts(h.state);
  });
}

test('missing Song, Plan, proposal and changed current revision reject before any queued work', async () => {
  for (const flag of ['missingSong', 'missingPlan', 'missingProposal', 'stale']) {
    const h = canonicalPreviewSqlHarness();
    if (flag === 'stale') h.state.source.currentRevision.id = admissionId('new-revision'); else h.state[flag] = true;
    const result = await createCanonicalPreviewSet(h.fixture.args, h.deps);
    assert.equal(result[flag], true, flag); noAdmissionEffects(h.state); assert.equal(h.state.transactions[0].rolledBack, true);
  }
});

test('locked recompile rejects changed preparation, stale composition, modified proposal and unavailable proposal without jobs', async () => {
  for (const scenario of ['review-hash', 'model-changed', 'composition-hash', 'modified-proposal', 'applied-proposal']) {
    const h = canonicalPreviewSqlHarness(); const args = structuredClone(h.fixture.args);
    let code;
    if (scenario === 'review-hash') { args.preparationSha256 = 'f'.repeat(64); code = 'canonical_preview_preparation_changed'; }
    if (scenario === 'model-changed') { args.renderer.modelId = 'changed-model'; code = 'canonical_preview_preparation_changed'; }
    if (scenario === 'composition-hash') { args.input.compositionSha256 = 'f'.repeat(64); code = 'canonical_preview_stale_source'; }
    if (scenario === 'modified-proposal') { h.state.source.proposal.beforeDocument.notes = 'Changed after review'; code = 'canonical_preview_source_mismatch'; }
    if (scenario === 'applied-proposal') { h.state.source.proposal.status = 'applied'; code = 'canonical_preview_proposal_unavailable'; }
    args.requestHash = expectedRequestHash(args);
    await assert.rejects(createCanonicalPreviewSet(args, h.deps), error => error.status === 409 && error.code === code, scenario);
    noAdmissionEffects(h.state); assert.equal(h.state.transactions[0].rolledBack, true);
  }
});

test('a newly blocked native projection cannot partially admit otherwise valid siblings', async () => {
  const h = canonicalPreviewSqlHarness(), args = structuredClone(h.fixture.args);
  args.input.range.startBeat = { n: 1, d: 1 }; args.input.melody.eventIds = ['verse-a:vocal-rest'];
  args.requestHash = expectedRequestHash(args);
  await assert.rejects(createCanonicalPreviewSet(args, h.deps), error => error.code === 'canonical_preview_blocked');
  noAdmissionEffects(h.state); assert.equal(h.state.transactions[0].rolledBack, true);
});

test('dispatch-disabled new admission has no transaction, configured renderer or jobs', async () => {
  const h = canonicalPreviewSqlHarness(); h.state.settings.providerDispatchEnabled = false;
  await assert.rejects(createCanonicalPreviewSet(h.fixture.args, h.deps), error => error.code === 'provider_dispatch_disabled');
  noAdmissionEffects(h.state); assert.equal(h.state.transactions.length, 0);
});

test('concurrent same-key admission creates exactly one complete set with stable job identities', async () => {
  const h = canonicalPreviewSqlHarness();
  const results = await Promise.all([createCanonicalPreviewSet(h.fixture.args, h.deps), createCanonicalPreviewSet(h.fixture.args, h.deps)]);
  assert.deepEqual(results.map(result => result.reused).sort(), [false, true]);
  assert.equal(results[0].previewSetId, results[1].previewSetId); admittedCounts(h.state);
  assert.equal(h.state.insertCalls.length, 3); assert.equal(h.state.rendererCalls.length, 1);
});


test('concurrent same-key requests for different reviewed music admit one winner and return a conflict for the other', async () => {
  const h = canonicalPreviewSqlHarness(), changed = structuredClone(h.fixture.args);
  changed.input.seeds.B++;
  changed.preparationSha256 = compileCanonicalPreview({ source: h.fixture.source, input: changed.input, modelId: changed.renderer.modelId }).reportSha256;
  changed.requestHash = expectedRequestHash(changed);
  const results = await Promise.all([createCanonicalPreviewSet(h.fixture.args, h.deps), createCanonicalPreviewSet(changed, h.deps)]);
  assert.equal(results.filter(result => !result.reused).length, 1);
  assert.equal(results.filter(result => result.reused && result.conflict).length, 1);
  admittedCounts(h.state); assert.equal(h.state.insertCalls.length, 3);
});

test('a source or proposal change after API preflight is rejected by transactional recompile without partial jobs', async () => {
  for (const change of ['revision', 'proposal']) {
    const h = routeHarness(), persist = h.repository.createCanonicalPreviewSet;
    h.repository.createCanonicalPreviewSet = args => {
      if (change === 'revision') h.state.source.currentRevision.id = admissionId('changed-during-admission');
      else h.state.source.proposal.status = 'applied';
      return persist(args);
    };
    const expectedCode = change === 'revision' ? 'stale_plan_revision' : 'canonical_preview_proposal_unavailable';
    await assert.rejects(h.dispatch(), error => error.status === 409 && error.code === expectedCode, change);
    noAdmissionEffects(h.state); assert.equal(h.state.transactions[0].rolledBack, true);
    assert.equal(h.calls.source, 1); assert.equal(h.calls.create, 1);
    assert.equal(h.calls.wake, 1, 'Existing queue wrapper permits an empty recovery scan after attempted persistence');
  }
});

test('locked same-key recovery wins over a changed Song when outside probe missed a committed competitor', async () => {
  const h = canonicalPreviewSqlHarness(); const first = await createCanonicalPreviewSet(h.fixture.args, h.deps);
  h.state.source.currentRevision.id = admissionId('newer-revision'); h.state.source.proposal.status = 'applied';
  h.state.skipOutsidePrior = true; const start = h.state.statements.length;
  const recovered = await createCanonicalPreviewSet(h.fixture.args, h.deps);
  assert.deepEqual(recovered, { reused: true, conflict: false, previewSetId: first.previewSetId });
  assert.equal(h.state.statements.slice(start).some(item => /CoproducerProposals/.test(item.statement)), false);
  admittedCounts(h.state); assert.equal(h.state.insertCalls.length, 3);
});

test('same-key recovery after a lost commit acknowledgement works with moved/deleted source and dispatch disabled', async () => {
  const h = canonicalPreviewSqlHarness({ failCommitAcknowledgement: true });
  await assert.rejects(createCanonicalPreviewSet(h.fixture.args, h.deps), /lost commit acknowledgement/);
  admittedCounts(h.state); assert.equal(h.state.transactions[0].committed, true);
  h.state.source.currentRevision.id = admissionId('later-revision'); h.state.source.proposal.status = 'applied';
  h.state.missingSong = true; h.state.settings.providerDispatchEnabled = false;
  const recovered = await createCanonicalPreviewSet(h.fixture.args, h.deps);
  assert.equal(recovered.reused, true); assert.equal(recovered.conflict, false);
  assert.equal(h.state.transactions.length, 1); admittedCounts(h.state); assert.equal(h.state.insertCalls.length, 3);
});

test('same-key changed input conflicts; a different key creates independent generation IDs for identical music', async () => {
  const h = canonicalPreviewSqlHarness(); const first = await createCanonicalPreviewSet(h.fixture.args, h.deps);
  const changed = structuredClone(h.fixture.args); changed.input.seeds.B++;
  changed.requestHash = expectedRequestHash(changed);
  const conflict = await createCanonicalPreviewSet(changed, h.deps);
  assert.equal(conflict.conflict, true); assert.equal(conflict.previewSetId, first.previewSetId); admittedCounts(h.state);
  const second = await createCanonicalPreviewSet({ ...h.fixture.args, idempotencyKey: 'a-different-comparison-key' }, h.deps);
  assert.notEqual(second.previewSetId, first.previewSetId);
  assert.equal(new Set(h.state.tables.generations.map(row => row.id)).size, 6); assert.equal(h.state.tables.jobs.length, 6);
});

test('canonical POST preflights then atomically admits, wakes before readback, and GET collection/item recover durable rows', async () => {
  const h = routeHarness(); const response = await h.dispatch();
  assert.equal(response.status, 202); assert.equal(response.body.reused, false);
  assert.equal(response.body.previewSet.scopeKind, 'canonical_occurrence_v1');
  assert.deepEqual(response.body.previewSet.candidates.map(candidate => candidate.slot), slots);
  admittedCounts(h.state); assert.deepEqual(h.events, ['probe', 'source', 'persist', 'wake', 'readback']);
  const listed = await h.dispatch({ method: 'GET', pathname: h.route.pathname });
  assert.equal(listed.status, 200); assert.deepEqual(listed.body.previewSets, [response.body.previewSet]);
  const item = await h.dispatch({ method: 'GET', pathname: `/v1/preview-sets/${response.body.previewSet.id}` }, { providerDispatchEnabled: false });
  assert.equal(item.status, 200); assert.deepEqual(item.body.previewSet, response.body.previewSet); assert.equal(h.calls.wake, 1);
  const recovered = await h.dispatch(); assert.equal(recovered.status, 200); assert.equal(recovered.body.reused, true);
  assert.equal(h.calls.create, 1); admittedCounts(h.state);
});

test('canonical API disables new admission without source reads, jobs or wake', async () => {
  const h = routeHarness(); h.state.settings.providerDispatchEnabled = false;
  await assert.rejects(h.dispatch(), error => error.status === 503 && error.code === 'provider_dispatch_disabled');
  assert.deepEqual(h.events, ['probe', 'probe'], 'Disabled admission permits read-only recovery recheck'); assert.equal(h.calls.source, 0); assert.equal(h.calls.wake, 0); assert.equal(h.calls.create, 0); noAdmissionEffects(h.state);
});

test('API lost commit acknowledgement recovery precedes source validation and dispatch checks with no duplicate jobs or wake', async () => {
  const h = routeHarness({ failCommitAcknowledgement: true });
  await assert.rejects(h.dispatch(), /lost commit acknowledgement/);
  admittedCounts(h.state); assert.equal(h.calls.wake, 1);
  h.state.source.currentRevision.id = admissionId('subsequent-revision'); h.state.source.proposal.status = 'applied';
  h.state.rejectSourceRead = true; h.state.settings.providerDispatchEnabled = false;
  const response = await h.dispatch();
  assert.equal(response.status, 200); assert.equal(response.body.reused, true);
  assert.equal(h.calls.source, 1); assert.equal(h.calls.create, 1); assert.equal(h.calls.wake, 1); admittedCounts(h.state);
});


test('API recovers a same-key winner committed after its first probe even when the source advances before precompile', async () => {
  const h = routeHarness(), readSource = h.repository.getCanonicalPreviewSource;
  let winner;
  h.repository.getCanonicalPreviewSource = async (...args) => {
    assert.deepEqual(h.events, ['probe'], 'The first API idempotency probe saw no committed set');
    winner = await h.repository.createCanonicalPreviewSet(h.fixture.args);
    h.state.source.currentRevision.id = admissionId('revision-after-concurrent-winner');
    h.state.source.proposal.status = 'applied';
    return readSource(...args);
  };
  const response = await h.dispatch();
  assert.equal(response.status, 200); assert.equal(response.body.reused, true);
  assert.equal(response.body.previewSet.id, winner.previewSetId);
  assert.equal(h.calls.create, 1, 'Only the concurrent winner enters admission; the recovering caller never creates another set');
  assert.equal(h.calls.source, 1); assert.equal(h.state.insertCalls.length, 3);
  admittedCounts(h.state);
  assert.equal(h.events.filter(event => event === 'probe').length, 2, 'Source failure triggers one durable same-key recovery check');
});

test('API reports a conflicting winner committed after its first probe instead of masking it with a stale-source error', async () => {
  const h = routeHarness(), readSource = h.repository.getCanonicalPreviewSource;
  const winnerArgs = structuredClone(h.fixture.args);
  winnerArgs.input.seeds.B++;
  winnerArgs.preparationSha256 = compileCanonicalPreview({ source: h.fixture.source, input: winnerArgs.input, modelId: winnerArgs.renderer.modelId }).reportSha256;
  winnerArgs.requestHash = expectedRequestHash(winnerArgs);
  h.repository.getCanonicalPreviewSource = async (...args) => {
    assert.deepEqual(h.events, ['probe'], 'The first API idempotency probe saw no committed set');
    await h.repository.createCanonicalPreviewSet(winnerArgs);
    h.state.source.currentRevision.id = admissionId('revision-after-conflicting-winner');
    return readSource(...args);
  };
  await assert.rejects(h.dispatch(), error => error.status === 409 && error.code === 'preview_idempotency_conflict');
  assert.equal(h.calls.create, 1, 'The conflicting retry must not create another set');
  assert.equal(h.calls.source, 1); assert.equal(h.calls.wake, 0); assert.equal(h.state.insertCalls.length, 3);
  admittedCounts(h.state);
  assert.equal(h.events.filter(event => event === 'probe').length, 2);
});

test('API readback failure still wakes committed jobs and recovers using the same request key', async () => {
  const h = routeHarness({ failReadback: true });
  await assert.rejects(h.dispatch(), /readback failure/); admittedCounts(h.state);
  assert.deepEqual(h.events.slice(-3), ['persist', 'wake', 'readback']);
  h.state.failReadback = false; h.state.rejectSourceRead = true;
  const response = await h.dispatch(); assert.equal(response.status, 200); assert.equal(response.body.reused, true);
  assert.equal(h.calls.create, 1); admittedCounts(h.state);
});

test('canonical API validates exact reviewed hash, input and request key before any storage or wake', async () => {
  for (const scenario of ['no-hash', 'uppercase-hash', 'forged-score', 'short-key']) {
    const h = routeHarness(), request = structuredClone(h.route);
    if (scenario === 'no-hash') delete request.body.preparationSha256;
    if (scenario === 'uppercase-hash') request.body.preparationSha256 = 'A'.repeat(64);
    if (scenario === 'forged-score') request.body.composition = {};
    if (scenario === 'short-key') request.idempotencyKey = 'short';
    await assert.rejects(h.dispatch(request), error => error.status === 400, scenario);
    assert.deepEqual(h.events, []); noAdmissionEffects(h.state);
  }
});

test('canonical API rejects changed preparation and source failures before persistence or wake', async () => {
  for (const [failure, code, status] of [['missingSong', 'not_found', 404], ['missingPlan', 'song_plan_not_created', 409], ['missingProposal', 'preview_proposal_not_found', 404], ['changed-hash', 'canonical_preview_preparation_changed', 409]]) {
    const h = routeHarness();
    if (failure === 'changed-hash') h.route.body.preparationSha256 = 'f'.repeat(64); else h.state.apiSourceFailure = failure;
    await assert.rejects(h.dispatch(), error => error.status === status && error.code === code, failure);
    assert.equal(h.calls.create, 0); assert.equal(h.calls.wake, 0); noAdmissionEffects(h.state);
  }
});

test('canonical API refuses same-key conflicts even when dispatch is disabled', async () => {
  const h = routeHarness(); await h.dispatch();
  h.route.body.seeds.C++; h.state.settings.providerDispatchEnabled = false; h.state.rejectSourceRead = true;
  await assert.rejects(h.dispatch(), error => error.status === 409 && error.code === 'preview_idempotency_conflict');
  assert.equal(h.calls.create, 1); assert.equal(h.calls.wake, 1); admittedCounts(h.state);
});

test('canonical sets explicitly refuse legacy section-apply and do not create a Plan revision', async () => {
  const f = canonicalPreviewAdmissionFixture(); let applyCalls = 0;
  const result = dispatchPreviewRoute({ method: 'POST', pathname: `/v1/preview-sets/${admissionId('set')}/apply`, body: { baseRevisionId: f.source.currentRevision.id } }, {
    async applyPreviewDecision() { applyCalls++; return { canonicalScoreApplyRequired: true }; },
    async getPreviewSet() { assert.fail('Refused legacy apply must not read back a claimed applied set'); }
  }, async () => assert.fail('Apply rejection cannot wake renderer jobs'), { providerDispatchEnabled: false });
  await assert.rejects(result, error => error.status === 409 && error.code === 'canonical_preview_score_apply_required');
  assert.equal(applyCalls, 1);
});
