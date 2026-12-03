import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approveMusicalPlan,
  claimCompositionRun,
  completeCompositionRunWithProposalInTransaction,
  createCompositionRun,
  getPlanReviewState
} from '../src/phase-a-repository.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { fakeSqlRunStateRow, fakeSqlStoredState } from './helpers/composition-run-state-sql.mjs';

const ids = {
  song: 'e7e94142-1c1c-497e-96b5-103afc1c440d',
  revision: 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5',
  nextRevision: 'c809b8a1-3265-4cbe-b5b7-8de87095d5c2',
  review: '539251ff-3c5c-4984-b207-0901542fbfe9',
  run: 'a5899e64-3932-4c1b-b64f-4a3d988f93ee',
  lease: '38fc8158-85fd-45af-b554-7908c1c25a16',
  proposal: '92770cf6-9c0c-4f3f-a684-3fc97c9712a0',
  newReference: '88d34579-a68a-4b09-bffd-6fa4bfb1e6b3'
};

const beat = n => ({ n, d: 1 });

function document() {
  return {
    schemaVersion: 1,
    sectionDefinitions: [],
    sectionInstances: [],
    notes: '',
    musicalPlan: {
      schemaVersion: 1,
      brief: 'A complete, compact percussion composition.',
      style: 'Percussion-forward',
      durationSeconds: 8,
      parts: [{ id: 'drums', name: 'Hand drums', role: 'Carry the pulse', kind: 'percussion', required: true }],
      occurrences: [
        { id: 'a', name: 'Opening', startBeat: beat(0), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched rhythmic dialogue', recurringIdeaIds: [], transitionIntent: 'Carry the pulse' },
        { id: 'b', name: 'Ending', startBeat: beat(8), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched rhythmic dialogue', recurringIdeaIds: [], transitionIntent: 'Stop together' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [], vocalTreatment: 'Instrumental', lyrics: [], referenceUses: [], protectedMaterial: [],
      ending: { occurrenceId: 'b', intent: 'Stop together' }, openChoices: []
    }
  };
}

function referenceRow(id = ids.newReference) {
  const snapshot = {
    schemaVersion: 1, songId: ids.song, kind: 'notes', text: 'Reviewed note reference',
    sha256: sha256Hex('Reviewed note reference'), origin: 'supplied', reviewState: 'confirmed'
  };
  return { ReferenceId: id, ContentHash: sha256Hex(stableJson(snapshot)), SnapshotJson: stableJson(snapshot), CreatedAt: new Date('2026-09-01T00:00:00Z') };
}

function fakeDatabase({ currentDocument = document(), currentRevisionId = ids.revision, songName = 'Engineering: Phase A title fixture', activeReferences = [], reviews = [], run = null, runs = [] } = {}) {
  const state = { currentDocument, currentRevisionId, songName, activeReferences, reviews, run, runs, statements: [], inserts: [], committed: false, rolledBack: false };
  class Connection {
    async query(statement, inputs = {}) {
      const normalized = statement.replace(/\s+/g, ' ').trim();
      state.statements.push({ statement: normalized, inputs });
      if (normalized.startsWith('SELECT p.PlanId')) {
        return { recordset: [{ PlanId: ids.song, SongId: ids.song, SongName: state.songName, PlanCreatedAt: new Date('2026-09-01T00:00:00Z'), PlanUpdatedAt: new Date('2026-09-02T00:00:00Z'), CurrentRevisionId: state.currentRevisionId, DocumentJson: stableJson(state.currentDocument), VersionNumber: 3, ParentRevisionId: null, SchemaVersion: 1, Origin: 'user_edit', Summary: 'Current plan', RestoreFromRevisionId: null, RevisionCreatedAt: new Date('2026-09-02T00:00:00Z') }] };
      }
      if (normalized.startsWith('SELECT r.ReferenceId')) return { recordset: state.activeReferences };
      if (normalized.startsWith('INSERT dbo.MusicalPlanReviews')) {
        const row = { ReviewId: inputs.id, SongId: inputs.song, PlanId: inputs.plan, PlanRevisionId: inputs.revision, PlanSha256: inputs.hash, ReferenceSetSha256: inputs.refs, IsEngineeringDecision: inputs.test, CreatedAt: inputs.now };
        state.reviews.push(row); state.inserts.push('review'); return { recordset: [] };
      }
      if (normalized.startsWith('SELECT TOP(1) * FROM dbo.MusicalPlanReviews')) {
        return { recordset: state.reviews.filter(row => row.SongId === inputs.song && row.PlanRevisionId === inputs.revision && row.PlanSha256 === inputs.hash && row.ReferenceSetSha256 === inputs.refs).slice(-1) };
      }
      if (normalized.startsWith('SELECT * FROM dbo.MusicalPlanReviews WITH')) {
        return { recordset: state.reviews.filter(row => row.SongId === inputs.song && row.ReviewId === inputs.review) };
      }
      if (normalized.includes('FROM dbo.CompositionRuns') && normalized.includes('StateJsonGzip') && normalized.includes('IdempotencyKey=@key')) {
        return { recordset: state.runs.filter(row => row.SongId === inputs.song && row.IdempotencyKey === inputs.key).slice(-1).map(fakeSqlRunStateRow) };
      }
      if (normalized.startsWith('INSERT dbo.CompositionRuns')) {
        const row = { RunId: inputs.id, SongId: inputs.song, ReviewId: inputs.review, IdempotencyKey: inputs.key, RequestHash: inputs.hash, Status: 'queued', StateJson: fakeSqlStoredState(inputs.stateGzip), CreatedAt: inputs.now, UpdatedAt: inputs.now, ProposalId: null };
        state.runs.push(row); state.inserts.push('run'); return { recordset: [] };
      }
      if (normalized.includes('FROM dbo.CompositionRuns') && normalized.includes('StateJsonGzip') && normalized.includes('RunId=@id')) {
        return { recordset: state.run && state.run.SongId === inputs.song && state.run.RunId === inputs.id ? [fakeSqlRunStateRow(state.run)] : [] };
      }
      if (normalized.startsWith('UPDATE dbo.CompositionRuns SET Status=\'running\'')) {
        state.run.Status = 'running'; state.run.LeaseToken = inputs.token; state.run.StateJson = fakeSqlStoredState(inputs.stateGzip); state.runUpdated = true; return { recordset: [] };
      }
      if (normalized.startsWith('SELECT r.RunId')) return { recordset: state.run ? [fakeSqlRunStateRow(state.run)] : [] };
      if (normalized.startsWith('UPDATE dbo.CompositionRuns SET Status=\'completed\'')) {
        state.publicationUpdate = inputs;
        return { recordset: [{ Updated: state.allowPublication === false ? 0 : 1 }] };
      }
      throw new Error(`Unexpected SQL in final failure review: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool) { super(); this.state = pool.state; }
    async begin(level) { state.beginLevel = level; }
    async commit() { state.committed = true; }
    async rollback() { state.rolledBack = true; }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    query(statement) { return this.connection.query(statement, this.values); }
  }
  const Sql = { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' }, UniqueIdentifier: 'uuid', VarBinary: n => `varbinary(${n})`, VarChar: n => `varchar(${n})`, NVarChar: n => `nvarchar(${n})`, DateTime2: n => `datetime2(${n})`, SmallInt: 'smallint', Bit: 'bit', Int: 'int', MAX: 'max' };
  const pool = new Connection(); pool.state = state;
  return { state, Sql, database: operation => operation(pool), pool };
}

function reviewRow({ activeReferences = [], planDocument = document() } = {}) {
  return {
    ReviewId: ids.review, SongId: ids.song, PlanId: ids.song, PlanRevisionId: ids.revision,
    PlanSha256: planContentHash(planDocument), ReferenceSetSha256: referenceSetHash(activeReferences.map(row => ({ id: row.ReferenceId.toLowerCase(), contentHash: row.ContentHash }))),
    IsEngineeringDecision: false, CreatedAt: new Date('2026-09-01T00:00:00Z')
  };
}

test('plan review rejects stale revision or content and binds the exact current reference fingerprint', async () => {
  const original=document(),fake=fakeDatabase({currentDocument:original});
  await assert.rejects(approveMusicalPlan({songId:ids.song,baseRevisionId:ids.nextRevision,contentHash:planContentHash(original)},{database:fake.database,Sql:fake.Sql}),error=>error.code==='stale_plan_review');
  await assert.rejects(approveMusicalPlan({songId:ids.song,baseRevisionId:ids.revision,contentHash:'f'.repeat(64)},{database:fake.database,Sql:fake.Sql}),error=>error.code==='stale_plan_review');
  assert.equal(fake.state.reviews.length,0,'stale review attempts cannot create an approval row');

  const approved=await approveMusicalPlan({songId:ids.song,baseRevisionId:ids.revision,contentHash:planContentHash(original)},{database:fake.database,Sql:fake.Sql});
  assert.equal(approved.planRevisionId,ids.revision);
  assert.equal(approved.planSha256,planContentHash(original));
  assert.equal(approved.referenceSetSha256,referenceSetHash([]));
  const current=await getPlanReviewState(ids.song,{database:fake.database,Sql:fake.Sql});
  assert.equal(current.review.id,approved.id);
  assert.equal(current.referenceSetSha256,approved.referenceSetSha256);

  fake.state.activeReferences.push(referenceRow());
  const stale=await getPlanReviewState(ids.song,{database:fake.database,Sql:fake.Sql});
  assert.equal(stale.review,null,'adding a reference invalidates the old plan review');
});

test('composition run creation requires current approval and keeps matching idempotency submissions singular', async () => {
  const planDocument=document(),approved=reviewRow(),fake=fakeDatabase({currentDocument:planDocument,reviews:[approved]});
  const request={songId:ids.song,baseRevisionId:ids.revision,reviewId:ids.review,idempotencyKey:'phase-a-same-submit'};
  const created=await createCompositionRun(request,{database:fake.database,Sql:fake.Sql});
  assert.equal(created.reused,false);
  assert.equal(created.run.state.compositionTitle,'Engineering: Phase A title fixture');
  assert(fake.state.statements.some(({statement})=>statement.includes('s.Name AS SongName')&&statement.includes('JOIN dbo.Songs s ON s.SongId=p.SongId')),'the title is read from dbo.Songs in the locked Plan transaction');
  assert.equal(created.run.state.planSha256,approved.PlanSha256);
  assert.equal(created.run.state.referenceSetSha256,approved.ReferenceSetSha256);
  fake.state.songName='Changed title after run creation';
  const duplicate=await createCompositionRun(request,{database:fake.database,Sql:fake.Sql});
  assert.equal(duplicate.reused,true);
  assert.equal(duplicate.run.id,created.run.id);
  assert.equal(duplicate.run.state.compositionTitle,'Engineering: Phase A title fixture','idempotent replay returns the original run title snapshot');
  await assert.rejects(createCompositionRun({...request,reviewId:ids.nextRevision},{database:fake.database,Sql:fake.Sql}),error=>error.code==='idempotency_conflict');
  assert.equal(fake.state.inserts.filter(kind=>kind==='run').length,1);

  fake.state.activeReferences.push(referenceRow());
  await assert.rejects(createCompositionRun({...request,idempotencyKey:'phase-a-new-submit'},{database:fake.database,Sql:fake.Sql}),error=>error.code==='plan_review_required');
  const staleRevision=await createCompositionRun({...request,baseRevisionId:ids.nextRevision,idempotencyKey:'phase-a-stale-revision'},{database:fake.database,Sql:fake.Sql}).catch(error=>error);
  assert.equal(staleRevision.code,'plan_review_required');
  assert.equal(fake.state.inserts.filter(kind=>kind==='run').length,1,'neither changed references nor a stale revision can create a run');
});

test('composition restart requires a dedicated unknown-response decision and preserves completed unit work', async () => {
  const planDocument=document(),approved=reviewRow(),planSha=planContentHash(planDocument),refsSha=referenceSetHash([]);
  const savedUnits=[{occurrenceId:'a',events:[{id:'a:entry',midi:60}]}];
  const runState={baseRevisionId:ids.revision,planSha256:planSha,referenceSetSha256:refsSha,planDocument,references:[],palette:{shared:true},units:savedUnits,attempts:[{id:'done',stage:'occurrence:a',status:'completed'},{id:'unknown',stage:'occurrence:b',status:'outcome_unknown'}]};
  const row={RunId:ids.run,SongId:ids.song,ReviewId:ids.review,Status:'review_required',LeaseToken:null,LeaseExpiresAt:null,StateJson:stableJson(runState)};
  const fake=fakeDatabase({currentDocument:planDocument,reviews:[approved],run:row});
  await assert.rejects(claimCompositionRun({songId:ids.song,id:ids.run,resume:true},{database:fake.database,Sql:fake.Sql}),error=>error.code==='composition_unknown_acknowledgment_required');
  assert.equal(fake.state.runUpdated,undefined,'unacknowledged recovery does not claim the run');
  await assert.rejects(claimCompositionRun({songId:ids.song,id:ids.run,resume:true,acknowledgeUnknownOutcome:true},{database:fake.database,Sql:fake.Sql}),error=>error.code==='composition_unknown_acknowledgment_required');
  assert.equal(fake.state.runUpdated,undefined,'generic acknowledgement cannot rewrite unknown provider evidence');
  assert.deepEqual(JSON.parse(fake.state.run.StateJson),runState);

  // Legacy started requests still use the existing deliberate interruption flow.
  runState.attempts[1].status='started';fake.state.run.StateJson=stableJson(runState);
  const resumed=await claimCompositionRun({songId:ids.song,id:ids.run,resume:true,acknowledgeUnknownOutcome:true},{database:fake.database,Sql:fake.Sql});
  assert.equal(resumed.status,'running');
  assert.equal(resumed.state.attempts[0].status,'completed');
  assert.equal(resumed.state.attempts[1].status,'acknowledged_interruption');
  assert.deepEqual(resumed.state.units,savedUnits);
  assert.equal(JSON.parse(fake.state.run.StateJson).attempts[1].status,'acknowledged_interruption');
});

test('final proposal publication refuses a reference change after plan approval before completing the run', async () => {
  const planDocument = document(), planSha = planContentHash(planDocument), refsSha = referenceSetHash([]);
  const composition = { schemaVersion: 3, sourcePlanRevisionId: ids.revision, sourceIntegrity: { canonicalDocumentSha256: planSha }, provenance: { runId: ids.run, planReviewId: ids.review, referenceSetSha256: refsSha, approvedPlanDocument: planDocument } };
  const compositionSha = sha256Hex(stableJson(composition));
  const approved = reviewRow({ planDocument });
  const stateJson = stableJson({ baseRevisionId: ids.revision, planSha256: planSha, referenceSetSha256: refsSha, planDocument, composition, compositionSha256: compositionSha });
  const run = { RunId: ids.run, SongId: ids.song, ReviewId: ids.review, Status: 'running', LeaseToken: ids.lease, LeaseIsLive: true, StateJson: stateJson };
  const fake = fakeDatabase({ currentDocument: planDocument, reviews: [approved], run });
  fake.state.activeReferences.push(referenceRow());
  const tx = new fake.Sql.Transaction(fake.pool);
  await tx.begin(fake.Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await assert.rejects(completeCompositionRunWithProposalInTransaction(tx, { songId: ids.song, runId: ids.run, reviewId: ids.review, leaseToken: ids.lease, proposalId: ids.proposal, planSha256: planSha, referenceSetSha256: refsSha, compositionSha256: compositionSha }, { Sql: fake.Sql }), error => error.code === 'plan_review_required');
    await tx.rollback();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  assert.equal(fake.state.publicationUpdate, undefined, 'a stale reference set cannot complete the run or publish a proposal');
  assert.equal(fake.state.rolledBack, true);
});

test('final proposal publication refuses a composition whose title differs from the new-run snapshot', async () => {
  const planDocument=document(),planSha=planContentHash(planDocument),refsSha=referenceSetHash([]);
  const composition={
    schemaVersion:3,title:'Engineering: composition title',sourcePlanRevisionId:ids.revision,
    sourceIntegrity:{canonicalDocumentSha256:planSha},
    provenance:{runId:ids.run,planReviewId:ids.review,referenceSetSha256:refsSha,approvedPlanDocument:planDocument}
  };
  const compositionSha=sha256Hex(stableJson(composition)),approved=reviewRow({planDocument});
  const runState={
    baseRevisionId:ids.revision,planSha256:planSha,referenceSetSha256:refsSha,planDocument,
    compositionTitle:'Engineering: original Song name',composition,compositionSha256:compositionSha
  };
  const run={RunId:ids.run,SongId:ids.song,ReviewId:ids.review,Status:'running',LeaseToken:ids.lease,LeaseIsLive:true,StateJson:stableJson(runState)};
  const fake=fakeDatabase({currentDocument:planDocument,reviews:[approved],run});
  const tx=new fake.Sql.Transaction(fake.pool);
  await tx.begin(fake.Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{
      songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,
      planSha256:planSha,referenceSetSha256:refsSha,compositionSha256:compositionSha
    },{Sql:fake.Sql}),error=>error.code==='invalid_composition_run');
    await tx.rollback();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  assert.equal(fake.state.publicationUpdate,undefined,'a mismatched title cannot complete the run or publish a proposal');
  assert.equal(fake.state.rolledBack,true);
});
