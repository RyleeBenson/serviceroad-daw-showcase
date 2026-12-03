import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionSemanticRepairRequest, validateCompositionSemanticRepairHistory, validateCompositionSemanticRepairResponse } from '../src/composition-semantic-repair.mjs';
import { buildCompositionUnitRecoveryCandidate, buildCompositionUnitRecoveryProposal } from '../src/composition-unit-recovery.mjs';
import { buildCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import { buildHeldCompositionDraftSeed } from '../src/composition-held-draft-source.mjs';
import { attestReviewedCompositionInTransaction, createCompositionRun, getCompositionContinuationSource, getCompositionSemanticRecoveryHistory } from '../src/phase-a-repository.mjs';
import { completeCompositionRunWithProposalInTransaction } from '../src/phase-a-repository.mjs';
import { buildCompositionPlanConformanceRequest, validateCompositionPlanConformanceResponse } from '../src/composition-plan-conformance.mjs';
import {
  buildCompositionPlanConformanceCitationRepairReport,
  buildCompositionPlanConformanceCitationRepairRequest,
  buildCompositionPlanConformanceCitationSanitizationReport,
  sanitizeCompositionPlanConformanceCitations
} from '../src/composition-plan-conformance-citation-repair.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { expandCompositionPatterns } from '../src/composition-patterns.mjs';
import { compileCompositionEventIdentities } from '../src/composition-event-identities.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from '../src/composition-entry-voice.mjs';
import { compileCompositionBoundaryReceipts } from '../src/composition-boundary-receipts.mjs';
import { validateUnitSourceLocks } from '../src/composition-unit-source-locks.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { fakeSqlRunStateRow, fakeSqlStoredState } from './helpers/composition-run-state-sql.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const uuid = () => randomUUID();

function fixture() {
  const songId = uuid(), planId = uuid(), revisionId = uuid(), reviewId = uuid();
  const sourceRunId = uuid(), sourceProposalId = uuid();
  const document = { schemaVersion: 1, title: 'Original title', notes: 'Preserve this project.', sectionDefinitions: [], sectionInstances: [], musicalPlan: {
    schemaVersion: 1, style: 'Rock', brief: 'A short instrumental riff.', vocalTreatment: 'Instrumental.', durationSeconds: 2,
    parts: [{ id: 'guitar', name: 'Guitar', role: 'Play the riff.', kind: 'pitched', required: true }],
    occurrences: [
      { id: 'intro', name: 'Intro', startBeat: beat(0), durationBeats: beat(2), requiredPartIds: ['guitar'], recurringIdeaIds: [], harmonicIntent: 'Establish C.', transitionIntent: 'Carry the last note into the ending.' },
      { id: 'ending', name: 'Ending', startBeat: beat(2), durationBeats: beat(2), requiredPartIds: ['guitar'], recurringIdeaIds: [], harmonicIntent: 'Resolve to C.', transitionIntent: 'Finish the arrangement.' }
    ],
    tempoMap: [{ atBeat: beat(0), bpm: 120 }], meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }], motifs: [], lyrics: [], referenceUses: [], protectedMaterial: [],
    ending: { occurrenceId: 'ending', intent: 'End on a held C.' }, openChoices: []
  }};
  const planSha256 = planContentHash(document), references = [], referenceSha256 = referenceSetHash(references);
  const rawUnits = [
    { schemaVersion: 1, runId: sourceRunId, planRevisionId: revisionId, planSha256, occurrenceId: 'intro',
      voices: [{ id: 'intro:guitar', partId: 'guitar', name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'intro:entry', partId: 'guitar', voiceId: 'intro:guitar', startBeat: beat(0), durationBeats: beat(2), kind: 'note', midi: 60 }], harmony: [], motifs: [], grooveMap: [],
      transition: { fromOccurrenceId: 'intro', toOccurrenceId: 'ending', intent: 'Carry the last note into the ending.', eventIds: ['intro:entry', 'ending:entry'] } },
    { schemaVersion: 1, runId: sourceRunId, planRevisionId: revisionId, planSha256, occurrenceId: 'ending',
      voices: [{ id: 'ending:guitar', partId: 'guitar', name: 'Guitar', kind: 'pitched' }],
      events: [{ id: 'ending:entry', partId: 'guitar', voiceId: 'ending:guitar', startBeat: beat(0), durationBeats: beat(2), kind: 'note', midi: 64 }], harmony: [], motifs: [], grooveMap: [],
      ending: { occurrenceId: 'ending', intent: 'End on a held C.', eventIds: ['ending:entry'] } }
  ];
  const units = rawUnits.map(unit => validateCompositionUnitV3(unit, { planDocument: document, planRevisionId: revisionId, planSha256, runId: sourceRunId, occurrenceId: unit.occurrenceId }));
  const composition = assembleCompositionV3({ planDocument: document, planRevisionId: revisionId, planSha256, runId: sourceRunId,
    planReviewId: reviewId, referenceSetSha256: referenceSha256, units, title: 'Original title' });
  const proposal = {
    id: sourceProposalId, songId, songPlanId: planId, baseRevisionId: revisionId, status: 'proposed', appliedRevisionId: null,
    operations: [{ type: 'compose_reviewed_plan', runId: sourceRunId, reviewId, planSha256, referenceSetSha256: referenceSha256, composition, compositionSha256: hash(composition) }],
    beforeDocument: clone(document), afterDocument: { ...clone(document), schemaVersion: 2, composition: clone(composition) }
  };
  const sourceRun = { id: sourceRunId, songId, reviewId, proposalId: sourceProposalId, status: 'completed', state: {
    schemaVersion: 1, baseRevisionId: revisionId, planSha256, planDocument: clone(document), referenceSetSha256: referenceSha256, references,
    palette: { motifs: [], harmonicVocabulary: ['open fifth'], partVocabulary: [], developmentStrategy: 'Keep the riff direct.' },
    units: clone(units), attempts: units.map(unit => ({ id: uuid(), stage: `occurrence:${unit.occurrenceId}`, status: 'completed', outputSha256: hash(unit) })),
    composition, compositionSha256: hash(composition), requiresPlanConformance: false
  }};
  const review = { ReviewId: reviewId, SongId: songId, PlanId: planId, PlanRevisionId: revisionId, PlanSha256: planSha256,
    ReferenceSetSha256: referenceSha256, IsEngineeringDecision: false, CreatedAt: new Date('2026-09-01T00:00:00.000Z') };
  const sourceRow = { RunId: sourceRunId, SongId: songId, ReviewId: reviewId, Status: 'completed', ProposalId: sourceProposalId,
    StateJson: stableJson(sourceRun.state), CreatedAt: new Date('2026-09-01T00:00:00.000Z'), UpdatedAt: new Date('2026-09-01T00:00:00.000Z') };
  const proposalRow = { ProposalId: sourceProposalId, PlanId: planId, SongId: songId, BasePlanRevisionId: revisionId, Status: 'proposed',
    OperationsJson: stableJson(proposal.operations), BeforeDocumentJson: stableJson(proposal.beforeDocument), AfterDocumentJson: stableJson(proposal.afterDocument), AppliedPlanRevisionId: null };
  const revisionRow = { PlanRevisionId: revisionId, ParentRevisionId: null, SchemaVersion: 1, DocumentJson: stableJson(document) };
  const db = { songId, planId, revisionId, document, review, sourceRow, proposalRow, revisionRow, inserted: null, statements: [] };
  return { db, songId, planId, revisionId, reviewId, sourceRun, proposal, planSha256, referenceSha256 };
}

function makeLegacyMotifSource(f) {
  const state=f.sourceRun.state;
  const document=clone(state.planDocument),plan=document.musicalPlan;
  plan.motifs=[{id:'riff',description:'A short recurring guitar figure.'}];
  for(const occurrence of plan.occurrences)occurrence.recurringIdeaIds=['riff'];
  state.planDocument=document;
  state.planSha256=planContentHash(document);
  const canonicalUnits=state.units.map((unit,index)=>{
    const occurrence=plan.occurrences[index];
    unit.planSha256=state.planSha256;
    unit.events[0].motifId='riff';
    unit.motifs=[{occurrenceId:occurrence.id,motifId:'riff',startBeat:beat(0),durationBeats:beat(2),
      relation:index===0?'introduce':'repeat',eventIds:[unit.events[0].id]}];
    return validateCompositionUnitV3(unit,{planDocument:document,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
      runId:f.sourceRun.id,occurrenceId:occurrence.id});
  });
  state.units=clone(canonicalUnits);
  state.composition=assembleCompositionV3({planDocument:document,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:f.sourceRun.id,planReviewId:f.reviewId,referenceSetSha256:state.referenceSetSha256,units:canonicalUnits,title:'Original title'});
  state.compositionSha256=hash(state.composition);
  state.palette.motifs=[{id:'riff',description:'A short recurring guitar figure.'}];
  state.attempts=state.attempts.map((attempt,index)=>({...attempt,outputSha256:hash(canonicalUnits[index])}));

  // The full composition was assembled from the current canonical units. The
  // retained legacy run omits only this redundant placement identity.
  delete state.units[0].motifs[0].occurrenceId;
  f.sourceRun.state=state;
  f.planSha256=state.planSha256;
  f.db.document=document;
  f.db.review.PlanSha256=state.planSha256;
  f.db.revisionRow.DocumentJson=stableJson(document);
  f.proposal.operations[0]={...f.proposal.operations[0],planSha256:state.planSha256,composition:clone(state.composition),compositionSha256:state.compositionSha256};
  f.proposal.beforeDocument=clone(document);
  f.proposal.afterDocument={...clone(document),schemaVersion:2,composition:clone(state.composition)};
  f.db.proposalRow.OperationsJson=stableJson(f.proposal.operations);
  f.db.proposalRow.BeforeDocumentJson=stableJson(f.proposal.beforeDocument);
  f.db.proposalRow.AfterDocumentJson=stableJson(f.proposal.afterDocument);
  f.db.sourceRow.StateJson=stableJson(state);
}

function fakeSql(db) {
  class Connection {
    async query(statement, inputs = {}) {
      const normalized = statement.replace(/\s+/g, ' ').trim();
      db.statements.push({ statement: normalized, inputs });
      if (normalized.startsWith('SELECT p.PlanId')) return { recordset: [{ PlanId: db.planId, SongId: db.songId,
        SongName: 'Test Song', PlanCreatedAt: new Date('2026-09-01T00:00:00Z'), PlanUpdatedAt: new Date('2026-09-01T00:00:00Z'),
        CurrentRevisionId: db.revisionId, DocumentJson: stableJson(db.document), VersionNumber: 1, ParentRevisionId: null,
        SchemaVersion: 1, Origin: 'user_edit', Summary: 'Approved Plan', RestoreFromRevisionId: null, RevisionCreatedAt: new Date('2026-09-01T00:00:00Z') }] };
      if (normalized.startsWith('SELECT r.ReferenceId')) return { recordset: [] };
      if (normalized.includes('FROM dbo.MusicalPlanReviews')) {
        const rows=db.reviews??[db.review];
        return { recordset: rows.filter(row=>inputs.review===row.ReviewId) };
      }
      if (normalized.includes('FROM dbo.CompositionRuns') && normalized.includes('StateJsonGzip')) {
        if (normalized.includes('IdempotencyKey=@key')) {
          const rows=db.inserted?[db.inserted]:[];
          return {recordset:rows.filter(row=>row.IdempotencyKey===inputs.key).slice(-1).map(fakeSqlRunStateRow)};
        }
        const identity=inputs.run??inputs.id;
        const row=[db.targetRun,db.sourceRow,...(db.additionalRuns||[])].find(item=>item?.RunId?.toLowerCase()===String(identity).toLowerCase())??null;
        return {recordset:row?[fakeSqlRunStateRow(row)]:[]};
      }
      if (normalized.startsWith('SELECT PlanRevisionId,ParentRevisionId,SchemaVersion,DocumentJson')) return { recordset: inputs.revision === db.revisionRow.PlanRevisionId ? [db.revisionRow] : [] };
      if (normalized.startsWith('SELECT ProposalId,PlanId,SongId,BasePlanRevisionId')) return { recordset: inputs.proposal === db.proposalRow.ProposalId ? [db.proposalRow] : [] };
      if (normalized.startsWith('SELECT PayloadJson,Stage FROM dbo.CompositionRunProviderAttemptEvents')) {
        const receipt = [db.conformanceReceipt, db.citationRepairReceipt, ...(db.reviewCompletions||[])].find(item => item && inputs.attempt === item.AttemptId);
        return { recordset: receipt ? [receipt] : [] };
      }
      if (normalized.startsWith('SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents') && normalized.includes('AttemptId IN')) {
        const requested=new Set(JSON.parse(inputs.attempts||'[]').map(value=>String(value).toLowerCase()));
        return { recordset: (db.events||[]).filter(event=>event.SongId===inputs.song&&event.RunId===inputs.run&&requested.has(String(event.AttemptId).toLowerCase())
          &&['started','completed','validation_failed'].includes(event.EventType)).sort((a,b)=>a.EventOrdinal-b.EventOrdinal) };
      }
      if (normalized.startsWith('SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents')
        && normalized.includes('AttemptId IN') && normalized.includes("'started'")) {
        const requested=new Set(JSON.parse(inputs.attempts||'[]').map(value=>String(value).toLowerCase()));
        return { recordset: (db.events||[]).filter(event=>event.SongId===inputs.song&&event.RunId===inputs.run&&requested.has(String(event.AttemptId).toLowerCase())
          &&['started','completed','failed','outcome_unknown','validation_failed'].includes(event.EventType)).sort((a,b)=>a.EventOrdinal-b.EventOrdinal) };
      }
      if (normalized.startsWith('SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents') && normalized.includes('AttemptId IN')) {
        const requested=new Set(JSON.parse(inputs.attempts||'[]').map(value=>String(value).toLowerCase()));
        return { recordset: (db.events||[]).filter(event=>event.SongId===inputs.song&&event.RunId===inputs.run&&requested.has(String(event.AttemptId).toLowerCase())
          &&['completed','validation_failed'].includes(event.EventType)).sort((a,b)=>a.EventOrdinal-b.EventOrdinal) };
      }
      if (normalized.startsWith('SELECT AttemptEventId,AttemptId,Stage,AttemptNumber,EventType,PayloadJson,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents')) {
        return { recordset: (db.events||[]).filter(event => event.SongId === inputs.song && event.RunId === inputs.run && event.Stage === inputs.stage && ['started','completed','validation_failed'].includes(event.EventType)).sort((a,b)=>a.EventOrdinal-b.EventOrdinal) };
      }
      if (normalized.startsWith('INSERT dbo.CompositionRuns')) {
        db.inserted = { RunId: inputs.id, SongId: inputs.song, ReviewId: inputs.review, IdempotencyKey: inputs.key, RequestHash: inputs.hash,
          Status: 'queued', StateJson: fakeSqlStoredState(inputs.stateGzip), CreatedAt: inputs.now, UpdatedAt: inputs.now };
        return { recordset: [] };
      }
      if (normalized.startsWith("UPDATE dbo.CompositionRuns SET Status='completed'")) {
        db.publicationUpdate = inputs;
        if(db.targetRun)db.targetRun.Status='completed';
        return { recordset: [{ Updated: db.allowPublication === false ? 0 : 1 }] };
      }
      throw new Error(`Unexpected SQL in continuation repository test: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool) { super(); this.state = pool.state; }
    async begin(level) { db.beginLevel = level; }
    async commit() { db.committed = true; }
    async rollback() { db.rolledBack = true; }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    query(statement) { return this.connection.query(statement, this.inputs); }
  }
  const Sql = { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' }, UniqueIdentifier: 'uuid', VarBinary: n => `varbinary(${n})`, VarChar: n => `varchar(${n})`,
    NVarChar: n => `nvarchar(${n})`, DateTime2: n => `datetime2(${n})`, MAX: 'max' };
  const pool = new Connection(); pool.state = db;
  return { Sql, database: operation => operation(pool), pool };
}

test('repository creates a durable continuation with immutable source snapshots and source-bound request hash', async () => {
  const f = fixture(), fake = fakeSql(f.db), idempotencyKey = 'continuation-test';
  const result = await createCompositionRun({ songId: f.songId, baseRevisionId: f.revisionId, reviewId: f.reviewId, idempotencyKey,
    sourceRunId: f.sourceRun.id, sourceCompositionSha256: f.sourceRun.state.compositionSha256 }, { database: fake.database, Sql: fake.Sql });
  assert.equal(result.reused, false);
  assert.equal(result.run.status, 'queued');
  assert.equal(result.run.state.requiresPlanConformance, true);
  assert.deepEqual(result.run.state.attempts, []);
  assert.deepEqual(result.run.state.seededUnits, f.sourceRun.state.units.map(unit => ({ ...clone(unit),
    runId: result.run.id, planRevisionId: f.revisionId, planSha256: f.planSha256 })));
  assert.deepEqual(result.run.state.units, result.run.state.seededUnits);
  assert.deepEqual(result.run.state.palette, result.run.state.seededPalette);
  assert.equal(result.run.state.seedSource.sourceRunId, f.sourceRun.id);
  assert.equal(f.db.inserted.RequestHash, sha256Hex(stableJson({ songId: f.songId, baseRevisionId: f.revisionId, reviewId: f.reviewId,
    sourceRunId: f.sourceRun.id, sourceCompositionSha256: f.sourceRun.state.compositionSha256 })));

  result.run.state.units[0].events[0].midi = 61;
  assert.equal(result.run.state.seededUnits[0].events[0].midi, 60);
});

test('legacy run request hashes remain byte-identical when no continuation source is supplied', async () => {
  const f = fixture(), fake = fakeSql(f.db);
  const result = await createCompositionRun({ songId: f.songId, baseRevisionId: f.revisionId, reviewId: f.reviewId, idempotencyKey: 'legacy-test' }, { database: fake.database, Sql: fake.Sql });
  assert.equal(result.run.state.seedSource, undefined);
  assert.equal(f.db.inserted.RequestHash, sha256Hex(stableJson({ songId: f.songId, baseRevisionId: f.revisionId, reviewId: f.reviewId })));
});

test('stale source composition hash is rejected before a continuation run is inserted', async () => {
  const f = fixture(), fake = fakeSql(f.db);
  await assert.rejects(createCompositionRun({ songId: f.songId, baseRevisionId: f.revisionId, reviewId: f.reviewId, idempotencyKey: 'stale-test',
    sourceRunId: f.sourceRun.id, sourceCompositionSha256: '0'.repeat(64) }, { database: fake.database, Sql: fake.Sql }), error => error.code === 'composition_continuation_source_stale');
  assert.equal(f.db.inserted, null);
  assert.equal(f.db.committed, undefined);
  assert.equal(f.db.rolledBack, true);
});

test('continuation source lookup returns the SQL-authenticated completed run and proposal', async () => {
  const f = fixture(), fake = fakeSql(f.db);
  const source = await getCompositionContinuationSource(f.songId, f.sourceRun.id, { database: fake.database, Sql: fake.Sql });
  assert.equal(source.sourceRun.id, f.sourceRun.id);
  assert.equal(source.sourceProposal.id, f.proposal.id);
  assert.equal(source.sourceAppliedPlan, null);
  assert.deepEqual(source.sourceRun.state.composition, f.sourceRun.state.composition);
  assert.equal(f.db.committed, true);
});

test('source lookup exposes a proof-bound normalized-unit sidecar without changing the raw SQL run state',async()=>{
  const f=fixture();makeLegacyMotifSource(f);
  const rawState=JSON.parse(f.db.sourceRow.StateJson),rawStateSha256=hash(rawState),rawUnitsSha256=hash(rawState.units);
  const fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql});
  const canonicalUnits=source.sourceRun.continuationCanonicalUnits;
  const proof=source.sourceRun.continuationUnitNormalization;

  assert.equal(hash(source.sourceRun.state),rawStateSha256);
  assert.equal(hash(source.sourceRun.state.units),rawUnitsSha256);
  assert.equal(Object.hasOwn(source.sourceRun.state.units[0].motifs[0],'occurrenceId'),false);
  assert.equal(Object.hasOwn(source.sourceRun,'continuationCanonicalUnits'),true);
  assert.equal(Object.keys(source.sourceRun).includes('continuationCanonicalUnits'),false,'the sidecar stays outside the SQL source-state projection');
  assert.equal(proof.sourceRunStateSha256,rawStateSha256);
  assert.equal(proof.rawUnitsSha256,rawUnitsSha256);
  assert.equal(proof.canonicalUnitsSha256,hash(canonicalUnits));
  assert.deepEqual(proof.units[0].addedPlacementIndexes,[0]);
  assert.equal(source.sourceRun.sqlAttestedScore.sourceRunStateSha256,rawStateSha256);
  assert.equal(source.sourceRun.sqlAttestedScore.unitsSha256,rawUnitsSha256);
  assert.equal(source.sourceRun.sqlAttestedScore.unitNormalizationSha256,proof.proofSha256);
  assert.equal(proof.units[0].originalUnitSha256,hash(rawState.units[0]));
  assert.equal(proof.units[0].canonicalUnitSha256,hash(canonicalUnits[0]));
  assert.equal(hash(source.sourceRun.state.composition),source.sourceRun.state.compositionSha256);
});

test('new continuation seeding restores only the omitted motif occurrence IDs and preserves the saved composition',async()=>{
  const f=fixture();makeLegacyMotifSource(f);
  const rawStateSha256=hash(JSON.parse(f.db.sourceRow.StateJson));
  const fake=fakeSql(f.db);
  const result=await createCompositionRun({songId:f.songId,baseRevisionId:f.revisionId,reviewId:f.reviewId,idempotencyKey:'pop1-legacy-motif',
    sourceRunId:f.sourceRun.id,sourceCompositionSha256:f.sourceRun.state.compositionSha256},{database:fake.database,Sql:fake.Sql});

  assert.equal(result.reused,false);
  assert.equal(result.run.state.seedSource.sourceRunStateSha256,rawStateSha256);
  assert.ok(result.run.state.seedSource.sourceUnitNormalization);
  assert.equal(result.run.state.seedSource.sourceUnitNormalization.rawUnitsSha256,hash(JSON.parse(f.db.sourceRow.StateJson).units));
  assert.equal(result.run.state.seedSource.sourceUnitNormalization.units[0].originalUnitSha256,
    hash(JSON.parse(f.db.sourceRow.StateJson).units[0]));
  assert.equal(result.run.state.seededUnits[0].motifs[0].occurrenceId,'intro');
  assert.deepEqual(result.run.state.seededUnits.map(unit=>unit.events),
    f.sourceRun.state.units.map(unit=>unit.events));
  assert.equal(f.db.sourceRow.StateJson,stableJson(f.sourceRun.state),'seeding leaves the completed source snapshot unchanged');
});

test('semantic recovery hydration rejects a stale run-state hash before reading source receipts',async()=>{
  const f=fixture(),fake=fakeSql(f.db);
  await assert.rejects(getCompositionSemanticRecoveryHistory(f.songId,f.sourceRun.id,'0'.repeat(64),{database:fake.database,Sql:fake.Sql}),
    error=>error.code==='stale_composition_recovery');
  assert.equal(f.db.statements.length,1);
  assert.match(f.db.statements[0].statement,/WITH\(UPDLOCK,HOLDLOCK\)/);
  assert.equal(f.db.rolledBack,true);
});

function withKeptManualRecovery(f,{retryMode=null}={}) {
  const state=f.sourceRun.state;
  const occurrenceId='intro',attemptId=uuid(),priorAttemptId=retryMode?uuid():null,sourceUnit=clone(state.units[0]),endingUnit=clone(state.units[1]);
  const input={stage:'occurrence:intro',occurrenceId,planSha256:state.planSha256,runId:f.sourceRun.id};
  const instructions='Create the reviewed intro section.';
  const evidence={status:'completed',httpStatus:200,requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',
    input,instructions,output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(sourceUnit)}]}]};
  const attempt={id:attemptId,stage:'occurrence:intro',attempt:0,status:'failed',validationFailed:true,output:clone(sourceUnit),
    outputSha256:hash(sourceUnit),error:{code:'invalid_unit',message:'The original occurrence failed validation.'},
    evidenceSummary:{providerOutputSha256:hash(evidence.output)}};
  let priorAttempt=null,priorEvidence=null,priorError=null;
  if(retryMode){
    priorError=clone(attempt.error);
    priorEvidence=clone(evidence);
    attempt.attempt=1;
    attempt.error={code:'invalid_unit',message:'The bounded repair response also failed validation.'};
    evidence.input={...input,repair:{error:priorError.message,previousOutput:clone(sourceUnit)}};
    priorAttempt={id:priorAttemptId,stage:attempt.stage,attempt:0,status:'failed',validationFailed:true,outputSha256:hash(sourceUnit),
      error:priorError,evidenceSummary:{providerOutputSha256:hash(priorEvidence.output)}};
  }
  state.units=[];
  const endingAttempt={id:uuid(),stage:'occurrence:ending',attempt:0,status:'completed',outputSha256:hash(endingUnit)};
  state.attempts=[...(priorAttempt?[priorAttempt]:[]),attempt,endingAttempt];
  const recoveryRun={id:f.sourceRun.id,songId:f.songId,reviewId:f.reviewId,status:'review_required',state};
  const receipt={output:clone(sourceUnit),evidence};
  const candidate=buildCompositionUnitRecoveryCandidate({run:recoveryRun,attemptId,receipt});
  const correctedUnit=clone(candidate.baselineUnit);
  correctedUnit.events[0].midi=correctedUnit.events[0].midi===60?61:60;
  const decision=buildCompositionUnitRecoveryProposal({run:recoveryRun,candidate,receipt,correctedUnit,
    reason:'Retain the section after correcting its opening pitch.'});
  decision.status='kept';
  decision.reviewedAt='2026-09-29T23:00:00.000Z';
  state.unitRecoveryDecisions=[decision];
  state.unitRecoveryAttachments=[{decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId,
    targetUnitIndex:0,replacesExistingUnit:false,sourceAttemptId:attemptId,parsedOutputSha256:decision.source.parsedOutputSha256,
    correctedUnitSha256:decision.correctedUnitSha256,attachedAt:'2026-09-29T23:01:00.000Z'}];
  state.units=[clone(decision.correctedUnit),endingUnit];
  const composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:f.sourceRun.id,planReviewId:f.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:state.compositionTitle??'Original title'});
  state.composition=composition;
  state.compositionSha256=hash(composition);
  const operations=[{type:'compose_reviewed_plan',runId:f.sourceRun.id,reviewId:f.reviewId,planSha256:state.planSha256,
    referenceSetSha256:state.referenceSetSha256,composition:clone(composition),compositionSha256:hash(composition)}];
  const afterDocument={...clone(state.planDocument),schemaVersion:2,composition:clone(composition)};
  f.proposal.operations=operations;
  f.proposal.afterDocument=afterDocument;
  f.db.proposalRow.OperationsJson=stableJson(operations);
  f.db.proposalRow.AfterDocumentJson=stableJson(afterDocument);
  f.db.sourceRow.StateJson=stableJson(state);
  const eventIds=[uuid(),uuid(),uuid()];
  attempt.evidenceRef={providerAttemptEventIds:eventIds};
  const currentStartedInput=retryMode==='current'?evidence.input:input;
  const currentEvents=[
    {EventOrdinal:1,AttemptEventId:eventIds[0],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:attemptId,Stage:attempt.stage,
      AttemptNumber:attempt.attempt,EventType:'started',PayloadJson:stableJson({input:currentStartedInput,instructions}),CreatedAt:new Date('2026-09-29T22:59:00.000Z')},
    {EventOrdinal:2,AttemptEventId:eventIds[1],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:attemptId,Stage:attempt.stage,
      AttemptNumber:attempt.attempt,EventType:'completed',PayloadJson:stableJson({output:sourceUnit,evidence}),CreatedAt:new Date('2026-09-29T22:59:30.000Z')},
    {EventOrdinal:3,AttemptEventId:eventIds[2],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:attemptId,Stage:attempt.stage,
      AttemptNumber:attempt.attempt,EventType:'validation_failed',PayloadJson:stableJson({evidence,output:sourceUnit,error:attempt.error}),CreatedAt:new Date('2026-09-29T22:59:31.000Z')}
  ];
  let priorEvents=[];
  if(priorAttempt){
    const priorEventIds=[uuid(),uuid(),uuid()];
    priorAttempt.evidenceRef={providerAttemptEventIds:priorEventIds};
    priorEvents=[
      {EventOrdinal:1,AttemptEventId:priorEventIds[0],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:priorAttempt.stage,
        AttemptNumber:0,EventType:'started',PayloadJson:stableJson({input,instructions}),CreatedAt:new Date('2026-09-29T22:58:00.000Z')},
      {EventOrdinal:2,AttemptEventId:priorEventIds[1],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:priorAttempt.stage,
        AttemptNumber:0,EventType:'completed',PayloadJson:stableJson({output:sourceUnit,evidence:priorEvidence}),CreatedAt:new Date('2026-09-29T22:58:30.000Z')},
      {EventOrdinal:3,AttemptEventId:priorEventIds[2],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:priorAttempt.stage,
        AttemptNumber:0,EventType:'validation_failed',PayloadJson:stableJson({evidence:priorEvidence,output:sourceUnit,error:priorError}),CreatedAt:new Date('2026-09-29T22:58:31.000Z')}
    ];
  }
  f.db.events=[...priorEvents,...currentEvents].map((event,index)=>({...event,EventOrdinal:index+1}));
  f.db.sourceRow.StateJson=stableJson(state);
  return {attemptId,priorAttemptId,receipt};
}

function withKeptCompletedLegacyRetrySemanticRecovery(f){
  const state=f.sourceRun.state,occurrenceId='intro',attemptId=uuid(),priorAttemptId=uuid(),unit=clone(state.units[0]),ending=clone(state.units[1]);
  state.requiresPlanConformance=true;
  state.units=[unit,ending];
  state.composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:f.sourceRun.id,planReviewId:f.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:'Original title'});
  state.compositionSha256=hash(state.composition);
  const input={stage:'occurrence:intro',occurrenceId,planSha256:state.planSha256,runId:f.sourceRun.id};
  const instructions='Create the reviewed intro section.';
  const priorError={code:'invalid_unit',message:'The preceding intro response failed validation.'};
  const output=[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(unit)}]}];
  const repair={error:priorError.message,previousOutput:clone(unit)};
  const evidence={status:'completed',httpStatus:200,requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',
    input:{...input,repair},instructions,output};
  const attempt={id:attemptId,stage:'occurrence:intro',attempt:1,status:'completed',outputSha256:hash(unit),
    evidenceSummary:{providerOutputSha256:hash(output)}};
  const previous={id:priorAttemptId,stage:attempt.stage,attempt:0,status:'failed',validationFailed:true,outputSha256:hash(unit),error:priorError,
    evidenceSummary:{providerOutputSha256:hash(output)}};
  const recoveryRun={id:f.sourceRun.id,songId:f.songId,reviewId:f.reviewId,status:'review_required',state};
  const failureRequest=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition:state.composition});
  const failureValue={status:'review_required',requirementAssessments:failureRequest.requirements.map(requirement=>{
    const fails=requirement.kind==='occurrence_harmony'&&requirement.occurrenceIds.includes(occurrenceId);
    return {requirementId:requirement.requirementId,status:fails?'fail':'pass',
      eventIds:fails?[]:state.composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
      reason:fails?'The intro needs a more direct realization of its approved harmony.':'These written events support the approved section commitment.'};
  }),issues:['The intro needs a more direct realization of its approved harmony.']};
  const failureEvidence=providerEvidenceFor(failureRequest,failureValue);
  const failureReviewId=uuid();
  state.planConformance={...validateCompositionPlanConformanceResponse({request:failureRequest,planDocument:state.planDocument,
    composition:state.composition,value:failureValue,evidence:failureEvidence}),providerAttemptId:failureReviewId};
  state.attempts=[previous,attempt,{id:failureReviewId,stage:`plan_conformance:${state.compositionSha256}`,attempt:0,status:'completed'}];
  const receipt={output:clone(unit),evidence};
  const candidate=buildCompositionUnitRecoveryCandidate({run:recoveryRun,attemptId,receipt,occurrenceId});
  const corrected=clone(candidate.baselineUnit);corrected.events[0].midi=corrected.events[0].midi===60?61:60;
  const decision=buildCompositionUnitRecoveryProposal({run:recoveryRun,candidate,receipt,correctedUnit:corrected,
    reason:'Keep the completed response after an independent section correction.'});
  decision.status='kept';decision.reviewedAt='2026-09-29T23:00:00.000Z';
  state.unitRecoveryDecisions=[decision];
  state.unitRecoveryAttachments=[{decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId,targetUnitIndex:0,
    replacesExistingUnit:true,beforeUnitSha256:decision.source.beforeUnitSha256,sourceAttemptId:attemptId,
    parsedOutputSha256:decision.source.parsedOutputSha256,sourceAuditSha256:decision.source.sourceAuditSha256,
    correctedUnitSha256:decision.correctedUnitSha256,attachedAt:'2026-09-29T23:01:00.000Z'}];
  state.units[0]=clone(decision.correctedUnit);
  state.composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:f.sourceRun.id,planReviewId:f.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:'Original title'});
  state.compositionSha256=hash(state.composition);
  const finalRequest=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition:state.composition});
  const finalValue={status:'pass',requirementAssessments:finalRequest.requirements.map(requirement=>({requirementId:requirement.requirementId,status:'pass',
    eventIds:state.composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
    reason:'These exact written events realize the reviewed Plan commitment.'})),issues:[]};
  const finalEvidence=providerEvidenceFor(finalRequest,finalValue),finalReviewId=uuid();
  state.planConformance={...validateCompositionPlanConformanceResponse({request:finalRequest,planDocument:state.planDocument,
    composition:state.composition,value:finalValue,evidence:finalEvidence}),providerAttemptId:finalReviewId};
  state.attempts.push({id:finalReviewId,stage:`plan_conformance:${state.compositionSha256}`,attempt:0,status:'completed'});
  const sourceProposalId=uuid(),operations=[{type:'compose_reviewed_plan',runId:f.sourceRun.id,reviewId:f.reviewId,planSha256:state.planSha256,
    referenceSetSha256:state.referenceSetSha256,composition:clone(state.composition),compositionSha256:state.compositionSha256}];
  const afterDocument={...clone(state.planDocument),schemaVersion:2,composition:clone(state.composition)};
  f.db.proposalRow={ProposalId:sourceProposalId,PlanId:f.planId,SongId:f.songId,BasePlanRevisionId:f.revisionId,Status:'proposed',
    OperationsJson:stableJson(operations),BeforeDocumentJson:stableJson(state.planDocument),AfterDocumentJson:stableJson(afterDocument),AppliedPlanRevisionId:null};
  f.db.sourceRow={...f.db.sourceRow,RunId:f.sourceRun.id,SongId:f.songId,ReviewId:f.reviewId,Status:'completed',ProposalId:sourceProposalId,StateJson:stableJson(state)};
  f.db.reviewCompletions=[
    {AttemptId:failureReviewId,Stage:`plan_conformance:${hash(state.composition)}`,PayloadJson:stableJson({output:failureValue,evidence:failureEvidence})},
    {AttemptId:finalReviewId,Stage:`plan_conformance:${state.compositionSha256}`,PayloadJson:stableJson({output:finalValue,evidence:finalEvidence})}
  ];
  const priorIds=[uuid(),uuid(),uuid()],currentIds=[uuid(),uuid()];
  previous.evidenceRef={providerAttemptEventIds:priorIds};attempt.evidenceRef={providerAttemptEventIds:currentIds};
  f.db.sourceRow.StateJson=stableJson(state);
  f.db.events=[
    {EventOrdinal:1,AttemptEventId:priorIds[0],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:attempt.stage,AttemptNumber:0,
      EventType:'started',PayloadJson:stableJson({input,instructions}),CreatedAt:new Date('2026-09-29T22:58:00.000Z')},
    {EventOrdinal:2,AttemptEventId:priorIds[1],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:attempt.stage,AttemptNumber:0,
      EventType:'completed',PayloadJson:stableJson({output:unit,evidence:{...evidence,input},}),CreatedAt:new Date('2026-09-29T22:58:30.000Z')},
    {EventOrdinal:3,AttemptEventId:priorIds[2],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:priorAttemptId,Stage:attempt.stage,AttemptNumber:0,
      EventType:'validation_failed',PayloadJson:stableJson({evidence:{...evidence,input},output:unit,error:priorError}),CreatedAt:new Date('2026-09-29T22:58:31.000Z')},
    {EventOrdinal:4,AttemptEventId:currentIds[0],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:attemptId,Stage:attempt.stage,AttemptNumber:1,
      EventType:'started',PayloadJson:stableJson({input,instructions}),CreatedAt:new Date('2026-09-29T22:59:00.000Z')},
    {EventOrdinal:5,AttemptEventId:currentIds[1],SongId:f.songId,RunId:f.sourceRun.id,AttemptId:attemptId,Stage:attempt.stage,AttemptNumber:1,
      EventType:'completed',PayloadJson:stableJson({output:unit,evidence}),CreatedAt:new Date('2026-09-29T22:59:30.000Z')}
  ];
  f.sourceRun.status='completed';f.sourceRun.proposalId=sourceProposalId;f.sourceRun.state=state;
  return {attemptId,receipt};
}

test('continuation source lookup supplies the exact SQL completion receipt for an attached manual correction',async()=>{
  const f=fixture(),expected=withKeptManualRecovery(f),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql});
  assert.deepEqual(source.sourceRun.manualRecoveryReceipts,[{attemptId:expected.attemptId,receipt:expected.receipt}]);
  assert.equal(source.sourceRun.state.units[0].events[0].midi,61);
  assert.ok(source.sourceRun.sqlAttestedScore);
});

test('legacy retry receipt reconstructs only the omitted repair field from its exact preceding SQL failure',async()=>{
  const f=fixture(),expected=withKeptManualRecovery(f,{retryMode:'legacy'}),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql});
  assert.deepEqual(source.sourceRun.manualRecoveryReceipts,[{attemptId:expected.attemptId,receipt:expected.receipt}]);
  assert.notEqual(expected.attemptId,expected.priorAttemptId);
});

test('new retry receipts remain exact when the SQL started event includes repair input',async()=>{
  const f=fixture(),expected=withKeptManualRecovery(f,{retryMode:'current'}),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql});
  assert.deepEqual(source.sourceRun.manualRecoveryReceipts,[{attemptId:expected.attemptId,receipt:expected.receipt}]);
});

test('legacy retry reconstruction accepts a completed response used as a semantic correction baseline',async()=>{
  const f=fixture(),expected=withKeptCompletedLegacyRetrySemanticRecovery(f),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql});
  assert.deepEqual(source.sourceRun.manualRecoveryReceipts,[{attemptId:expected.attemptId,receipt:expected.receipt}]);
  assert.equal(source.sourceRun.state.attempts.find(item=>item.id===expected.attemptId).status,'completed');
});

for(const tamper of [
  ['prior error',f=>{
    const state=JSON.parse(f.db.sourceRow.StateJson);
    state.attempts[0].error.message='A different preceding failure.';
    f.db.sourceRow.StateJson=stableJson(state);
  }],
  ['prior output',f=>{
    const event=f.db.events.find(item=>item.AttemptId===JSON.parse(f.db.sourceRow.StateJson).attempts[0].id&&item.EventType==='completed');
    const payload=JSON.parse(event.PayloadJson);payload.output.events[0].midi+=1;event.PayloadJson=stableJson(payload);
  }],
  ['prior SQL stage',f=>{
    const priorId=JSON.parse(f.db.sourceRow.StateJson).attempts[0].id;
    for(const event of f.db.events.filter(item=>item.AttemptId===priorId))event.Stage='occurrence:other';
  }],
  ['prior SQL attempt number',f=>{
    const priorId=JSON.parse(f.db.sourceRow.StateJson).attempts[0].id;
    for(const event of f.db.events.filter(item=>item.AttemptId===priorId))event.AttemptNumber=1;
  }],
  ['coordinated parsed output, failure tombstone, state hash, and retry repair',f=>{
    const state=JSON.parse(f.db.sourceRow.StateJson),prior=state.attempts[0],current=state.attempts[1];
    const completed=f.db.events.find(item=>item.AttemptId===prior.id&&item.EventType==='completed');
    const failed=f.db.events.find(item=>item.AttemptId===prior.id&&item.EventType==='validation_failed');
    const retry=f.db.events.find(item=>item.AttemptId===current.id&&item.EventType==='completed');
    const completionPayload=JSON.parse(completed.PayloadJson),failurePayload=JSON.parse(failed.PayloadJson),retryPayload=JSON.parse(retry.PayloadJson);
    const altered=clone(completionPayload.output);altered.events[0].midi+=1;
    completionPayload.output=altered;failurePayload.output=clone(altered);prior.outputSha256=hash(altered);
    retryPayload.evidence.input.repair.previousOutput=clone(altered);
    completed.PayloadJson=stableJson(completionPayload);failed.PayloadJson=stableJson(failurePayload);retry.PayloadJson=stableJson(retryPayload);
    f.db.sourceRow.StateJson=stableJson(state);
  }]
]){
  test(`legacy retry reconstruction rejects a changed ${tamper[0]}`,async()=>{
    const f=fixture();withKeptManualRecovery(f,{retryMode:'legacy'});tamper[1](f);
    const fake=fakeSql(f.db);
    await assert.rejects(getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql}),
      error=>error.code==='composition_recovery_receipt_invalid');
  });
}

for(const [field,value] of [
  ['status','failed'],['httpStatus',500],['requestedModel','gpt-6-astra'],['resolvedModel','gpt-6-luna-2026-09-22'],
  ['reasoningEffort','high'],['outcome','unknown']
]){
  test(`legacy retry reconstruction rejects a prior ${field} envelope mismatch`,async()=>{
    const f=fixture();withKeptManualRecovery(f,{retryMode:'legacy'});
    const priorId=JSON.parse(f.db.sourceRow.StateJson).attempts[0].id;
    for(const event of f.db.events.filter(item=>item.AttemptId===priorId&&['completed','validation_failed'].includes(item.EventType))){
      const payload=JSON.parse(event.PayloadJson);payload.evidence[field]=value;event.PayloadJson=stableJson(payload);
    }
    const fake=fakeSql(f.db);
    await assert.rejects(getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql}),
      error=>error.code==='composition_recovery_receipt_invalid');
  });
}

test('continuation source lookup refuses a completed receipt that was changed in SQL',async()=>{
  const f=fixture();withKeptManualRecovery(f);
  const completion=f.db.events.find(event=>event.EventType==='completed');
  const payload=JSON.parse(completion.PayloadJson);
  payload.evidence.output[0].content[0].text=JSON.stringify({...payload.output,events:[]});
  completion.PayloadJson=stableJson(payload);
  const fake=fakeSql(f.db);
  await assert.rejects(getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql}),
    error=>error.code==='composition_recovery_receipt_invalid'||error.code==='composition_continuation_source_invalid');
});

test('held complete draft source is SQL-attested and starts a distinct fresh-conformance run',async()=>{
  const f=heldDraftFixture(),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql,
    sourceMode:'held_complete_draft',expectedStateSha256:f.sourceStateSha256,expectedCompositionSha256:f.compositionSha256});
  assert.equal(source.sourceProposal,null);
  assert.equal(source.sourceRun.sqlAttestedHeldDraft.sourceRunStateSha256,f.sourceStateSha256);
  assert.equal(source.sourceRun.sqlAttestedHeldDraft.sourceCompositionSha256,f.compositionSha256);
  assert.match(source.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256,/^[a-f0-9]{64}$/);

  const result=await createCompositionRun({songId:f.songId,baseRevisionId:f.revisionId,reviewId:f.targetReviewId,idempotencyKey:'held-source-test',
    sourceRunId:f.sourceRun.id,sourceCompositionSha256:f.compositionSha256,sourceMode:'held_complete_draft',sourceStateSha256:f.sourceStateSha256},
  {database:fake.database,Sql:fake.Sql});
  assert.equal(result.reused,false);
  assert.notEqual(result.run.id,f.sourceRun.id);
  assert.equal(result.run.state.requiresPlanConformance,true);
  assert.equal(result.run.state.planConformance,undefined,'the old negative assessment is not reused for the new run');
  assert.deepEqual(result.run.state.attempts,[]);
  assert.equal(result.run.state.seedSource.kind,'held_complete_draft_continuation');
  assert.equal(result.run.state.seedSource.sourceRunStateSha256,f.sourceStateSha256);
  assert.deepEqual(result.run.state.seededUnits,result.run.state.units);
  assert.deepEqual(result.run.state.seededPalette,result.run.state.palette);
  assert.deepEqual(result.run.state.seededComposition,result.run.state.composition);
  assert.ok(result.run.state.seedSource.sourceUnitRefs.every(ref=>ref.sourceUnitOrigin==='held_complete_draft'&&ref.sourceAttemptId===null));
  assert.equal(f.db.inserted.RequestHash,hash({songId:f.songId,baseRevisionId:f.revisionId,reviewId:f.targetReviewId,
    sourceRunId:f.sourceRun.id,sourceCompositionSha256:f.compositionSha256,sourceMode:'held_complete_draft',sourceStateSha256:f.sourceStateSha256}));
});

test('held imported draft authenticates an object-shaped palette snapshot',async()=>{
  const f=await importedHeldDraftFixture(),fake=fakeSql(f.db);
  const source=await getCompositionContinuationSource(f.songId,f.targetRunId,{database:fake.database,Sql:fake.Sql,
    sourceMode:'held_complete_draft',expectedStateSha256:f.targetStateSha256,expectedCompositionSha256:f.targetCompositionSha256});
  assert.equal(source.sourceRun.id,f.targetRunId);
  assert.equal(source.sourceRun.sqlAttestedHeldDraft.sourceRunStateSha256,f.targetStateSha256);
  assert.deepEqual(source.sourceRun.state.seededPalette,source.sourceRun.state.palette);
  assert.equal(Array.isArray(source.sourceRun.state.seededPalette),false);
  assert.equal(typeof source.sourceRun.state.seededPalette,'object');
  assert.ok(source.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256);
});

test('held complete draft rejects a stale state or score hash before creating a run',async()=>{
  for(const [field,value,expectedCode] of [
    ['sourceStateSha256','0'.repeat(64),'composition_held_draft_source_stale'],
    ['sourceCompositionSha256','0'.repeat(64),'composition_continuation_source_stale']
  ]){
    const f=heldDraftFixture(),fake=fakeSql(f.db),input={songId:f.songId,baseRevisionId:f.revisionId,reviewId:f.targetReviewId,
      idempotencyKey:`held-stale-${field}`,sourceRunId:f.sourceRun.id,sourceCompositionSha256:f.compositionSha256,sourceMode:'held_complete_draft',
      sourceStateSha256:f.sourceStateSha256};input[field]=value;
    await assert.rejects(createCompositionRun(input,{database:fake.database,Sql:fake.Sql}),error=>error.code===expectedCode);
    assert.equal(f.db.inserted,null);
    assert.equal(f.db.rolledBack,true);
  }
});

test('held complete draft rejects pending and kept-but-unattached source corrections',async()=>{
  for(const correction of ['pendingCorrection','keptUnattachedCorrection']){
    const f=heldDraftFixture({[correction]:true}),fake=fakeSql(f.db);
    await assert.rejects(getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql,
      sourceMode:'held_complete_draft',expectedStateSha256:f.sourceStateSha256,expectedCompositionSha256:f.compositionSha256}),
    error=>error.code==='composition_recovery_history_invalid');
    assert.equal(f.db.inserted,null);
  }
});

test('held complete draft rejects a positive review and changed SQL provider output',async()=>{
  const positive=heldDraftFixture({negative:false}),positiveFake=fakeSql(positive.db);
  await assert.rejects(getCompositionContinuationSource(positive.songId,positive.sourceRun.id,{database:positiveFake.database,Sql:positiveFake.Sql,
    sourceMode:'held_complete_draft',expectedStateSha256:positive.sourceStateSha256,expectedCompositionSha256:positive.compositionSha256}),
  error=>error.code==='composition_plan_conformance_required');

  const tampered=heldDraftFixture(),event=tampered.db.events.find(item=>item.Stage==='occurrence:intro'&&item.EventType==='completed');
  const payload=JSON.parse(event.PayloadJson);payload.output.events[0].midi+=1;event.PayloadJson=stableJson(payload);
  const tamperedFake=fakeSql(tampered.db);
  await assert.rejects(getCompositionContinuationSource(tampered.songId,tampered.sourceRun.id,{database:tamperedFake.database,Sql:tamperedFake.Sql,
    sourceMode:'held_complete_draft',expectedStateSha256:tampered.sourceStateSha256,expectedCompositionSha256:tampered.compositionSha256}),
  error=>error.code==='composition_held_draft_source_invalid');
});

test('a continuation can be continued again with saved-score origins and no fabricated occurrence attempts',()=>{
  const f=fixture(),firstRunId=uuid(),firstRevisionId=uuid(),firstReviewId=uuid();
  const first=buildCompositionContinuationSeed({sourceRun:f.sourceRun,sourceProposal:f.proposal,newRunId:firstRunId,
    planDocument:clone(f.sourceRun.state.planDocument),planRevisionId:firstRevisionId,planSha256:f.planSha256,planReviewId:firstReviewId,
    referenceSetSha256:f.referenceSha256,references:[]});
  const composition=assembleCompositionV3({planDocument:f.sourceRun.state.planDocument,planRevisionId:firstRevisionId,planSha256:f.planSha256,
    runId:firstRunId,planReviewId:firstReviewId,referenceSetSha256:f.referenceSha256,units:first.units,title:'Original title'});
  const childState={schemaVersion:1,baseRevisionId:firstRevisionId,planSha256:f.planSha256,planDocument:clone(f.sourceRun.state.planDocument),references:[],
    referenceSetSha256:f.referenceSha256,palette:clone(first.palette),seedSource:clone(first.seedSource),seededUnits:clone(first.units),
    seededPalette:clone(first.palette),units:clone(first.units),attempts:[],composition,compositionSha256:hash(composition),requiresPlanConformance:true};
  const conformanceRequest=buildCompositionPlanConformanceRequest({planDocument:childState.planDocument,composition});
  const conformanceValue={status:'pass',requirementAssessments:conformanceRequest.requirements.map(requirement=>({requirementId:requirement.requirementId,
    status:'pass',eventIds:composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
    reason:'These written events support the approved commitment.'})),issues:[]};
  childState.planConformance={...validateCompositionPlanConformanceResponse({request:conformanceRequest,planDocument:childState.planDocument,composition,
    value:conformanceValue,evidence:providerEvidenceFor(conformanceRequest,conformanceValue)}),providerAttemptId:uuid()};
  const child={id:firstRunId,songId:f.songId,reviewId:firstReviewId,proposalId:uuid(),status:'completed',state:childState,
    continuationSourceLineage:[{sourceRun:f.sourceRun,sourceProposal:f.proposal,sourceAppliedPlan:null}]};
  child.sqlAttestedScore={schemaVersion:1,sourceRunId:child.id,sourceRunStateSha256:hash(childState),compositionSha256:childState.compositionSha256,
    unitsSha256:hash(childState.units),planSha256:childState.planSha256,referenceSetSha256:childState.referenceSetSha256};
  const childProposal={id:child.proposalId,songId:f.songId,songPlanId:f.planId,baseRevisionId:firstRevisionId,status:'proposed',appliedRevisionId:null,
    operations:[{type:'compose_reviewed_plan',runId:child.id,reviewId:child.reviewId,planSha256:childState.planSha256,
      referenceSetSha256:childState.referenceSetSha256,composition:clone(composition),compositionSha256:childState.compositionSha256}],
    beforeDocument:clone(childState.planDocument),afterDocument:{...clone(childState.planDocument),schemaVersion:2,composition:clone(composition)}};
  const second=buildCompositionContinuationSeed({sourceRun:child,sourceProposal:childProposal,newRunId:uuid(),planDocument:clone(f.sourceRun.state.planDocument),
    planRevisionId:uuid(),planSha256:f.planSha256,planReviewId:uuid(),referenceSetSha256:f.referenceSha256,references:[]});
  assert.ok(second.seedSource.sourceUnitRefs.every(item=>item.sourceUnitOrigin==='saved_continuation_unit'));
  assert.ok(second.seedSource.sourceUnitRefs.every(item=>item.sourceAttemptId===null));
  assert.ok(second.seedSource.sourceUnitRefs.every(item=>item.sourceUnitSha256));
});

function citationPublicationFixture({ tamperReport = false, requireRepair = false, repairOnly = false } = {}) {
  const f = fixture(), runId = uuid(), leaseToken = uuid(), proposalId = uuid(), attemptId = uuid();
  const sourceState = f.sourceRun.state;
  const units = sourceState.units.map(unit => ({ ...clone(unit), runId, planRevisionId: f.revisionId, planSha256: f.planSha256 }));
  const composition = assembleCompositionV3({ planDocument: sourceState.planDocument, planRevisionId: f.revisionId,
    planSha256: f.planSha256, runId, planReviewId: f.reviewId, referenceSetSha256: f.referenceSha256,
    units, title: 'Original title' });
  const request = buildCompositionPlanConformanceRequest({ planDocument: sourceState.planDocument, composition });
  const value = {
    status: 'pass',
    requirementAssessments: request.requirements.map(requirement => ({
      requirementId: requirement.requirementId, status: 'pass',
      eventIds: composition.events.filter(event => !requirement.occurrenceIds?.length || requirement.occurrenceIds.includes(event.occurrenceId)).map(event => event.id),
      reason: `These written events support ${requirement.intent}.`
    })),
    issues: []
  };
  const scoped = request.requirements.find(requirement => requirement.kind !== 'part_role'
    && requirement.occurrenceIds?.length === 1
    && composition.events.some(event => !requirement.occurrenceIds.includes(event.occurrenceId)));
  assert.ok(scoped, 'fixture should have a requirement with a narrow occurrence scope');
  const outOfScopeEvent = composition.events.find(event => !scoped.occurrenceIds.includes(event.occurrenceId));
  const scopedAssessment=value.requirementAssessments.find(assessment => assessment.requirementId === scoped.requirementId);
  if(repairOnly)scopedAssessment.eventIds=[];
  else if(requireRepair)scopedAssessment.eventIds=[outOfScopeEvent.id];
  else scopedAssessment.eventIds.push(outOfScopeEvent.id);
  const evidence = {
    responseId: 'citation-cleanup-test-response', completedAt: new Date('2026-09-29T22:00:00Z').toISOString(),
    requestedModel: 'gpt-6-luna', model: 'gpt-6-luna-2026-09-22', resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 128000,
    responseStream: true, httpStatus: 200, status: 'completed', requestSha256: request.providerRequestSha256,
    instructions: request.instructions, input: request.input,
    responseFormat: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true },
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
  const sanitization = sanitizeCompositionPlanConformanceCitations({ request, planDocument: sourceState.planDocument, composition, value, evidence });
  assert.equal(sanitization.changed, !repairOnly);
  let report, citationRepairAttemptId=null, repairReceipt=null;
  if(requireRepair){
    citationRepairAttemptId=uuid();
    const sanitizedPins=sanitization.changed?{baseAssessment:sanitization.assessment,sanitization:sanitization.audit}:{};
    const repairRequest=buildCompositionPlanConformanceCitationRepairRequest({request,planDocument:sourceState.planDocument,composition,value,evidence,...sanitizedPins});
    const repairValue={
      planSha256:repairRequest.planSha256,compositionSha256:repairRequest.compositionSha256,
      sourceRequestSha256:repairRequest.sourceRequestSha256,sourceEvidenceSha256:repairRequest.sourceEvidenceSha256,
      sourceOutputTextSha256:repairRequest.sourceOutputTextSha256,sourceAssessmentSha256:repairRequest.sourceAssessmentSha256,
      ...(repairRequest.citationSanitizationSha256?{citationSanitizationSha256:hash(sanitization.audit),baseAssessmentSha256:hash(sanitization.assessment)}:{}),
      additions:repairRequest.missingPassingCoverage.map(item=>({requirementId:item.requirementId,addEventIds:item.candidateEventIds}))
    };
    const repairEvidence={responseId:'citation-repair-test-response',completedAt:new Date('2026-09-29T22:01:00Z').toISOString(),
      requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',
      reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,status:'completed',requestSha256:repairRequest.providerRequestSha256,
      instructions:repairRequest.instructions,input:repairRequest.input,
      responseFormat:{type:'json_schema',name:'phase_a_music',schema:repairRequest.schema,strict:true},
      output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(repairValue)}]}]};
    report=buildCompositionPlanConformanceCitationRepairReport({request,planDocument:sourceState.planDocument,composition,sourceValue:value,sourceEvidence:evidence,
      repairRequest,repairValue,repairEvidence,...sanitizedPins});
    repairReceipt={AttemptId:citationRepairAttemptId,Stage:`plan_conformance_citation_repair:${hash(composition)}`,
      PayloadJson:stableJson({output:repairValue,evidence:repairEvidence})};
  }else{
    report=buildCompositionPlanConformanceCitationSanitizationReport({request,planDocument:sourceState.planDocument,
      composition,value,evidence,sanitization});
  }
  const state = {
    ...clone(sourceState), units, requiresPlanConformance: true, composition, compositionSha256: hash(composition),
    compositionTitle: 'Original title',
    attempts:[{id:attemptId,stage:`plan_conformance:${hash(composition)}`,attempt:0,status:'completed'},
      ...(citationRepairAttemptId?[{id:citationRepairAttemptId,stage:`plan_conformance_citation_repair:${hash(composition)}`,attempt:0,status:'completed'}]:[])],
    planConformance: { ...report, providerAttemptId: attemptId,...(citationRepairAttemptId?{citationRepairAttemptId}:{}) }
  };
  if (tamperReport) state.planConformance.citationSanitization.removed[0].reason = 'caller edited the deterministic audit';
  f.db.targetRun = { RunId: runId, SongId: f.songId, ReviewId: f.reviewId, Status: 'running', LeaseToken: leaseToken,
    LeaseIsLive: 1, ProposalId: null, StateJson: stableJson(state) };
  f.db.conformanceReceipt = { AttemptId: attemptId, Stage: `plan_conformance:${state.compositionSha256}`,
    PayloadJson: stableJson({ output: value, evidence }) };
  f.db.citationRepairReceipt=repairReceipt;
  return { ...f, runId, leaseToken, proposalId, state, composition, allowPublication: true };
}

test('SQL publication rebuilds deterministic citation cleanup from the immutable original review receipt', async () => {
  const f = citationPublicationFixture(), fake = fakeSql(f.db), tx = new fake.Sql.Transaction(fake.pool);
  const result = await completeCompositionRunWithProposalInTransaction(tx, {
    songId: f.songId, runId: f.runId, reviewId: f.reviewId, leaseToken: f.leaseToken, proposalId: f.proposalId,
    planSha256: f.planSha256, referenceSetSha256: f.referenceSha256, compositionSha256: hash(f.composition)
  }, { Sql: fake.Sql });
  assert.equal(result.status, 'completed');
  assert.equal(f.db.publicationUpdate.proposal, f.proposalId);
  assert.ok(f.db.statements.some(item => item.statement.includes("EventType='completed'")));
});

test('SQL publication rejects a rewritten citation-cleanup audit', async () => {
  const f = citationPublicationFixture({ tamperReport: true }), fake = fakeSql(f.db), tx = new fake.Sql.Transaction(fake.pool);
  await assert.rejects(completeCompositionRunWithProposalInTransaction(tx, {
    songId: f.songId, runId: f.runId, reviewId: f.reviewId, leaseToken: f.leaseToken, proposalId: f.proposalId,
    planSha256: f.planSha256, referenceSetSha256: f.referenceSha256, compositionSha256: hash(f.composition)
  }, { Sql: fake.Sql }), error => error.code === 'composition_plan_conformance_required');
  assert.equal(f.db.publicationUpdate, undefined);
});

test('SQL publication verifies a separate citation-repair receipt without rewriting the original review', async () => {
  const f = citationPublicationFixture({ requireRepair: true }), fake = fakeSql(f.db), tx = new fake.Sql.Transaction(fake.pool);
  const originalOutput=JSON.parse(f.db.conformanceReceipt.PayloadJson).output;
  const result = await completeCompositionRunWithProposalInTransaction(tx, {
    songId: f.songId, runId: f.runId, reviewId: f.reviewId, leaseToken: f.leaseToken, proposalId: f.proposalId,
    planSha256: f.planSha256, referenceSetSha256: f.referenceSha256, compositionSha256: hash(f.composition)
  }, { Sql: fake.Sql });
  assert.equal(result.status, 'completed');
  assert.deepEqual(JSON.parse(f.db.conformanceReceipt.PayloadJson).output, originalOutput);
  assert.equal(f.db.publicationUpdate.proposal, f.proposalId);
});

test('SQL publication accepts a genuine citation-repair-only receipt with no citation cleanup', async () => {
  const f = citationPublicationFixture({ requireRepair: true, repairOnly: true }), fake = fakeSql(f.db), tx = new fake.Sql.Transaction(fake.pool);
  assert.equal(f.state.planConformance.citationSanitization, undefined);
  const result = await completeCompositionRunWithProposalInTransaction(tx, {
    songId: f.songId, runId: f.runId, reviewId: f.reviewId, leaseToken: f.leaseToken, proposalId: f.proposalId,
    planSha256: f.planSha256, referenceSetSha256: f.referenceSha256, compositionSha256: hash(f.composition)
  }, { Sql: fake.Sql });
  assert.equal(result.status, 'completed');
});

function providerEvidenceFor(request,value,{completedAt=new Date().toISOString()}={}){
  return {responseId:uuid(),completedAt,requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',
    deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,status:'completed',
    requestSha256:request.providerRequestSha256,instructions:request.instructions,input:clone(request.input),
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:clone(request.schema),strict:true},
    output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]};
}

function heldDraftFixture({targetReviewId=uuid(),pendingCorrection=false,keptUnattachedCorrection=false,negative=true}={}){
  const f=fixture(),state=clone(f.sourceRun.state),runId=f.sourceRun.id,planDocument=clone(state.planDocument),planSha256=state.planSha256;
  const units=state.units.map(unit=>({...clone(unit),runId,planRevisionId:f.revisionId,planSha256}));
  const composition=assembleCompositionV3({planDocument,planRevisionId:f.revisionId,planSha256,runId,planReviewId:f.reviewId,
    referenceSetSha256:state.referenceSetSha256,units,title:'Original title',reviewState:'review_required'});
  const request=buildCompositionPlanConformanceRequest({planDocument,composition});
  const failedRequirement=request.requirements.find(item=>item.kind==='occurrence_harmony')??request.requirements[0];
  const value={status:negative?'review_required':'pass',requirementAssessments:request.requirements.map(requirement=>{
    const fail=negative&&requirement.requirementId===failedRequirement.requirementId;
    return {requirementId:requirement.requirementId,status:fail?'fail':'pass',
      eventIds:fail?[]:composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
      reason:fail?'The written section does not yet realize the reviewed harmonic commitment.':'These exact written events support the approved commitment.'};
  }),issues:negative?['One approved musical commitment needs revision.']:[]};
  const conformanceEvidence=providerEvidenceFor(request,value),conformanceAttemptId=uuid();
  const report={...validateCompositionPlanConformanceResponse({request,planDocument,composition,value,evidence:conformanceEvidence}),providerAttemptId:conformanceAttemptId};
  const attempts=[],events=[];let eventOrdinal=0;
  const addProviderAttempt=(stage,output)=>{
    const attemptId=uuid(),attemptNumber=0,instructions=`Return the completed ${stage} output.`;
    const input={stage,runId},evidence={responseId:`held-${stage}`,completedAt:new Date('2026-09-29T22:00:00Z').toISOString(),
      requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',httpStatus:200,status:'completed',input,instructions,
      output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(output)}]}]};
    const startedId=uuid(),completedId=uuid();
    events.push({EventOrdinal:++eventOrdinal,AttemptEventId:startedId,SongId:f.songId,RunId:runId,AttemptId:attemptId,Stage:stage,
      AttemptNumber:attemptNumber,EventType:'started',PayloadJson:stableJson({input,instructions})});
    events.push({EventOrdinal:++eventOrdinal,AttemptEventId:completedId,SongId:f.songId,RunId:runId,AttemptId:attemptId,Stage:stage,
      AttemptNumber:attemptNumber,EventType:'completed',PayloadJson:stableJson({output,evidence})});
    attempts.push({id:attemptId,stage,attempt:attemptNumber,status:'completed',outputSha256:hash(output),evidenceRef:{providerAttemptEventIds:[startedId,completedId]}});
  };
  addProviderAttempt('shared_palette',state.palette);
  const compiledPrefix=[];
  for(const [index,unit] of units.entries()){
    const occurrence=planDocument.musicalPlan.occurrences[index];
    const authored=expandCompositionPatterns(clone(unit));
    const identified=compileCompositionEventIdentities({unit:authored,planDocument,priorUnits:compiledPrefix});
    const reordered=reorderCompositionUnitEntryVoiceV3(identified.unit);
    const compiled=compileCompositionBoundaryReceipts({planDocument,units:[...compiledPrefix,reordered.unit]});
    const canonical=compiled.compiledUnits.at(-1);
    assert.deepEqual(canonical,unit,`test provider output for ${occurrence.id} should reproduce its canonical saved unit`);
    validateUnitSourceLocks(canonical,planDocument.musicalPlan,state.references,occurrence);
    addProviderAttempt(`occurrence:${occurrence.id}`,clone(unit));compiledPrefix.push(unit);
  }
  attempts.push({id:conformanceAttemptId,stage:`plan_conformance:${hash(composition)}`,attempt:0,status:'completed',completedAt:conformanceEvidence.completedAt});
  if(pendingCorrection||keptUnattachedCorrection){
    state.unitRecoveryDecisions=[{id:uuid(),proposalSha256:'1'.repeat(64),status:pendingCorrection?'pending':'kept',
      source:{occurrenceId:'intro',attemptId:uuid()}}];
    state.unitRecoveryAttachments=[];
  }
  Object.assign(state,{schemaVersion:1,requiresPlanConformance:true,baseRevisionId:f.revisionId,planSha256,referenceSetSha256:f.referenceSha256,
    planDocument,references:[],compositionTitle:'Original title',palette:clone(state.palette),units:clone(units),attempts,composition,compositionSha256:hash(composition),planConformance:report});
  const sourceReview=clone(f.db.review),targetReview={...clone(sourceReview),ReviewId:targetReviewId};
  f.db.review=targetReview;f.db.reviews=[sourceReview,targetReview];
  f.db.sourceRow={...f.db.sourceRow,Status:'review_required',ProposalId:null,StateJson:stableJson(state)};
  f.db.proposalRow=null;
  f.db.events=events;
  f.db.reviewCompletions=[{AttemptId:conformanceAttemptId,Stage:`plan_conformance:${hash(composition)}`,PayloadJson:stableJson({output:value,evidence:conformanceEvidence})}];
  f.sourceRun={...f.sourceRun,reviewId:sourceReview.ReviewId,proposalId:null,status:'review_required',state};
  return {...f,targetReviewId,sourceStateSha256:hash(state),compositionSha256:hash(composition),conformanceAttemptId};
}

async function importedHeldDraftFixture(){
  const f=heldDraftFixture(),fake=fakeSql(f.db);
  const original=await getCompositionContinuationSource(f.songId,f.sourceRun.id,{database:fake.database,Sql:fake.Sql,
    sourceMode:'held_complete_draft',expectedStateSha256:f.sourceStateSha256,expectedCompositionSha256:f.compositionSha256});
  const targetRunId=uuid(),seed=buildHeldCompositionDraftSeed({sourceRun:original.sourceRun,sourceStateSha256:f.sourceStateSha256,
    sourceCompositionSha256:f.compositionSha256,newRunId:targetRunId,planDocument:clone(f.sourceRun.state.planDocument),
    planRevisionId:f.revisionId,planSha256:f.sourceRun.state.planSha256,planReviewId:f.targetReviewId,
    referenceSetSha256:f.sourceRun.state.referenceSetSha256,references:[]});
  const composition=seed.composition,request=buildCompositionPlanConformanceRequest({planDocument:f.sourceRun.state.planDocument,composition});
  const failedRequirement=request.requirements.find(item=>item.kind==='occurrence_harmony')??request.requirements[0];
  const value={status:'review_required',requirementAssessments:request.requirements.map(requirement=>{
    const failed=requirement.requirementId===failedRequirement.requirementId;
    return {requirementId:requirement.requirementId,status:failed?'fail':'pass',
      eventIds:failed?[]:composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
      reason:failed?'The written section needs another pass against its approved harmony.':'These exact written events support the approved commitment.'};
  }),issues:['One reviewed musical commitment still needs work.']};
  const evidence=providerEvidenceFor(request,value),attemptId=uuid(),stage=`plan_conformance:${hash(composition)}`;
  const report={...validateCompositionPlanConformanceResponse({request,planDocument:f.sourceRun.state.planDocument,composition,value,evidence}),providerAttemptId:attemptId};
  const state={schemaVersion:1,baseRevisionId:f.revisionId,planSha256:f.sourceRun.state.planSha256,referenceSetSha256:f.sourceRun.state.referenceSetSha256,
    planDocument:clone(f.sourceRun.state.planDocument),references:[],compositionTitle:'Original title',palette:clone(seed.palette),seedSource:clone(seed.seedSource),
    seededUnits:clone(seed.units),seededPalette:clone(seed.palette),seededComposition:clone(composition),seededCompositionSha256:seed.compositionSha256,
    units:clone(seed.units),attempts:[{id:attemptId,stage,attempt:0,status:'completed',completedAt:evidence.completedAt}],composition:clone(composition),
    compositionSha256:seed.compositionSha256,requiresPlanConformance:true,planConformance:report};
  f.db.additionalRuns=[{RunId:targetRunId,SongId:f.songId,ReviewId:f.targetReviewId,Status:'review_required',ProposalId:null,StateJson:stableJson(state),
    CreatedAt:new Date('2026-09-30T00:00:00.000Z'),UpdatedAt:new Date('2026-09-30T00:00:00.000Z')}];
  f.db.reviewCompletions.push({AttemptId:attemptId,Stage:stage,PayloadJson:stableJson({output:value,evidence})});
  return {...f,targetRunId,targetStateSha256:hash(state),targetCompositionSha256:seed.compositionSha256};
}

function semanticPublicationFixture(){
  const f=fixture(),runId=uuid(),leaseToken=uuid(),planDocument=clone(f.sourceRun.state.planDocument),planSha256=f.planSha256,
    referenceSetSha256=f.referenceSha256,negativeAttemptId=uuid(),semanticAttemptId=uuid(),finalReviewAttemptId=uuid(),proposalId=uuid();
  const units=f.sourceRun.state.units.map(unit=>({...clone(unit),runId,planRevisionId:f.revisionId,planSha256}));
  units[1].events[0].midi=67;
  const sourceComposition=assembleCompositionV3({planDocument,planRevisionId:f.revisionId,planSha256,runId,planReviewId:f.reviewId,referenceSetSha256,
    units,title:'Original title',reviewState:'review_required'});
  const negativeRequest=buildCompositionPlanConformanceRequest({planDocument,composition:sourceComposition});
  const negativeValue={status:'review_required',requirementAssessments:negativeRequest.requirements.map(requirement=>{
    const failed=requirement.kind==='occurrence_harmony';
    return {requirementId:requirement.requirementId,status:failed?'fail':'pass',
      eventIds:failed?[]:sourceComposition.events.filter(event=>requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
      reason:failed?`The ${requirement.occurrenceName} needs a more direct realization of its approved harmony.`:'These written events support the approved section commitment.'};
  }),issues:['The approved section harmonies need correction.']};
  const negativeEvidence=providerEvidenceFor(negativeRequest,negativeValue),negativeReport=validateCompositionPlanConformanceResponse({
    request:negativeRequest,planDocument,composition:sourceComposition,value:negativeValue,evidence:negativeEvidence});
  negativeReport.providerAttemptId=negativeAttemptId;
  const state={schemaVersion:1,requiresPlanConformance:true,baseRevisionId:f.revisionId,planSha256,referenceSetSha256,planDocument,
    references:[],compositionTitle:'Original title',palette:clone(f.sourceRun.state.palette),units,attempts:[
      {id:uuid(),stage:'occurrence:intro',attempt:0,status:'completed'},
      {id:uuid(),stage:'occurrence:ending',attempt:0,status:'completed'},
      {id:negativeAttemptId,stage:`plan_conformance:${hash(sourceComposition)}`,attempt:0,status:'completed',completedAt:negativeEvidence.completedAt}
    ],composition:sourceComposition,compositionSha256:hash(sourceComposition),planConformance:negativeReport};
  const run={id:runId,songId:f.songId,reviewId:f.reviewId,status:'review_required',state};
  const introRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'intro'}),repairRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(introRequest&&repairRequest);state.semanticRepairIntents=[clone(introRequest.intent),clone(repairRequest.intent)];
  const unchanged=clone(units[0]),failedEvidence=providerEvidenceFor(introRequest,unchanged);let localFailure;
  try{validateCompositionSemanticRepairResponse({run:{...run,state},repairRequest:introRequest,unit:unchanged,evidence:failedEvidence});}
  catch(error){localFailure=error;}
  assert.equal(localFailure?.code,'composition_semantic_repair_unchanged');
  const failedAttemptId=uuid(),failedStartedEventId=uuid(),failedCompletedEventId=uuid(),failedValidationEventId=uuid();
  const failedStartedAt=new Date(Date.parse(failedEvidence.completedAt)-2000),failedCompletedAt=new Date(failedEvidence.completedAt),failedValidationAt=new Date(failedCompletedAt.getTime()+1000);
  const semanticFailure={schemaVersion:1,intentSha256:introRequest.intent.intentSha256,stage:introRequest.stage,occurrenceId:'intro',attemptId:failedAttemptId,
    outputSha256:hash(unchanged),evidenceSha256:hash(failedEvidence),unchangedCompositionSha256:hash(sourceComposition),
    error:{code:localFailure.code,message:localFailure.message},failedAt:failedValidationAt.toISOString()};
  semanticFailure.failureSha256=hash(semanticFailure);state.semanticRepairFailures=[semanticFailure];
  state.attempts.push({id:failedAttemptId,stage:introRequest.stage,attempt:0,status:'failed',validationFailed:true,outputSha256:hash(unchanged),
    error:semanticFailure.error,evidenceRef:{runId,attemptId:failedAttemptId,store:'composition-provider-evidence',localEvents:[],
      providerAttemptEventIds:[failedStartedEventId,failedCompletedEventId,failedValidationEventId]}});
  const corrected=clone(units[1]);corrected.events[0].midi=64;
  const semanticEvidence=providerEvidenceFor(repairRequest,corrected);
  const semanticResult=validateCompositionSemanticRepairResponse({run:{...run,state},repairRequest,unit:corrected,evidence:semanticEvidence});
  state.units=semanticResult.correctedUnits;state.composition=semanticResult.composition;state.compositionSha256=semanticResult.compositionSha256;
  state.semanticRepairs=[semanticResult.audit];
  const semanticStartedAt=new Date(Date.parse(semanticEvidence.completedAt)-1000),semanticCompletedAt=new Date(semanticEvidence.completedAt);
  const semanticStartedEventId=uuid(),semanticCompletedEventId=uuid();
  state.attempts.push({id:semanticAttemptId,stage:repairRequest.stage,attempt:0,status:'completed',completedAt:semanticEvidence.completedAt,
    outputSha256:hash(corrected),evidenceRef:{runId,attemptId:semanticAttemptId,store:'composition-provider-evidence',
      localEvents:[],providerAttemptEventIds:[semanticStartedEventId,semanticCompletedEventId]}});
  const finalRequest=buildCompositionPlanConformanceRequest({planDocument,composition:state.composition});
  const finalValue={status:'pass',requirementAssessments:finalRequest.requirements.map(requirement=>({requirementId:requirement.requirementId,status:'pass',
    eventIds:state.composition.events.filter(event=>requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
    reason:'These exact written events realize the reviewed Plan commitment.'})),issues:[]};
  const finalEvidence=providerEvidenceFor(finalRequest,finalValue),finalReport=validateCompositionPlanConformanceResponse({
    request:finalRequest,planDocument,composition:state.composition,value:finalValue,evidence:finalEvidence});
  state.planConformance={...finalReport,providerAttemptId:finalReviewAttemptId};
  state.attempts.push({id:finalReviewAttemptId,stage:`plan_conformance:${state.compositionSha256}`,attempt:0,status:'completed',completedAt:finalEvidence.completedAt});
  const db=f.db,review={ReviewId:f.reviewId,SongId:f.songId,PlanId:f.planId,PlanRevisionId:f.revisionId,PlanSha256:f.planSha256,
    ReferenceSetSha256:f.referenceSha256,IsEngineeringDecision:false,CreatedAt:new Date('2026-09-01T00:00:00.000Z')};
  db.targetRun={RunId:runId,SongId:f.songId,ReviewId:f.reviewId,Status:'running',LeaseToken:leaseToken,LeaseIsLive:1,StateJson:stableJson(state)};
  db.review=review;db.currentDocument=planDocument;db.currentRevisionId=f.revisionId;
  db.reviewCompletions=[
    {AttemptId:negativeAttemptId,Stage:`plan_conformance:${hash(sourceComposition)}`,PayloadJson:stableJson({output:negativeValue,evidence:negativeEvidence})},
    {AttemptId:finalReviewAttemptId,Stage:`plan_conformance:${state.compositionSha256}`,PayloadJson:stableJson({output:finalValue,evidence:finalEvidence})}
  ];
  db.events=[
    {EventOrdinal:1,AttemptEventId:failedStartedEventId,SongId:f.songId,RunId:runId,AttemptId:failedAttemptId,Stage:introRequest.stage,
      AttemptNumber:0,EventType:'started',PayloadJson:stableJson({input:introRequest.input,instructions:introRequest.instructions,leaseToken}),CreatedAt:failedStartedAt},
    {EventOrdinal:2,AttemptEventId:failedCompletedEventId,SongId:f.songId,RunId:runId,AttemptId:failedAttemptId,Stage:introRequest.stage,
      AttemptNumber:0,EventType:'completed',PayloadJson:stableJson({evidence:failedEvidence,output:unchanged}),CreatedAt:failedCompletedAt},
    {EventOrdinal:3,AttemptEventId:failedValidationEventId,SongId:f.songId,RunId:runId,AttemptId:failedAttemptId,Stage:introRequest.stage,
      AttemptNumber:0,EventType:'validation_failed',PayloadJson:stableJson({evidence:failedEvidence,output:unchanged,error:semanticFailure.error}),CreatedAt:failedValidationAt},
    {EventOrdinal:4,AttemptEventId:semanticStartedEventId,SongId:f.songId,RunId:runId,AttemptId:semanticAttemptId,Stage:repairRequest.stage,
      AttemptNumber:0,EventType:'started',PayloadJson:stableJson({input:repairRequest.input,instructions:repairRequest.instructions,leaseToken}),CreatedAt:semanticStartedAt},
    {EventOrdinal:5,AttemptEventId:semanticCompletedEventId,SongId:f.songId,RunId:runId,AttemptId:semanticAttemptId,Stage:repairRequest.stage,
      AttemptNumber:0,EventType:'completed',PayloadJson:stableJson({evidence:semanticEvidence,output:corrected}),CreatedAt:semanticCompletedAt}
  ];
  const operation={runId,reviewId:f.reviewId,planSha256,referenceSetSha256,compositionSha256:state.compositionSha256,composition:state.composition};
  return {f,db,state,operation,leaseToken,proposalId};
}

test('SQL publication authenticates semantic correction output against its exact completed provider receipt',async()=>{
  for(const tamper of [false,true]){
    const data=semanticPublicationFixture(),fake=fakeSql(data.db),tx=new fake.Sql.Transaction(fake.pool);
    if(tamper){const audit=data.state.semanticRepairs[0],event=data.db.events.find(item=>item.EventType==='completed'&&item.Stage===audit.stage),payload=JSON.parse(event.PayloadJson);payload.output.events[0].midi=61;event.PayloadJson=stableJson(payload);}
    const publish=()=>completeCompositionRunWithProposalInTransaction(tx,{songId:data.f.songId,runId:data.operation.runId,reviewId:data.operation.reviewId,
      leaseToken:data.leaseToken,proposalId:data.proposalId,planSha256:data.operation.planSha256,referenceSetSha256:data.operation.referenceSetSha256,
      compositionSha256:data.operation.compositionSha256},{Sql:fake.Sql});
    if(tamper){await assert.rejects(publish(),error=>error.code==='composition_semantic_repair_receipt_invalid');assert.equal(data.db.publicationUpdate,undefined);}
    else{const result=await publish();assert.equal(result.status,'completed');assert.ok(data.db.publicationUpdate);}
  }
});

test('SQL publication replays a kept manual correction made from an automatic repair receipt',async()=>{
  const data=semanticPublicationFixture(),{f,db,state,operation,leaseToken,proposalId}=data;
  const run={id:operation.runId,songId:f.songId,reviewId:f.reviewId,status:'review_required',state};
  const reviewAttempt=(composition,status)=>{
    const request=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition});
    const value={status,requirementAssessments:request.requirements.map(requirement=>{
      const fail=status==='review_required'&&requirement.kind==='occurrence_harmony'&&requirement.occurrenceIds.includes('ending');
      return {requirementId:requirement.requirementId,status:fail?'fail':'pass',
        eventIds:fail?[]:composition.events.filter(event=>!requirement.occurrenceIds?.length||requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
        reason:fail?'The ending needs a clearer realization of its approved harmony.':'These written events support the approved commitment.'};
    }),issues:status==='review_required'?['The ending still needs correction.']:[]};
    const evidence=providerEvidenceFor(request,value),report=validateCompositionPlanConformanceResponse({request,planDocument:state.planDocument,composition,value,evidence});
    const attemptId=uuid(),stage=`plan_conformance:${hash(composition)}`;
    state.attempts.push({id:attemptId,stage,attempt:0,status:'completed',completedAt:evidence.completedAt});
    db.reviewCompletions.push({AttemptId:attemptId,Stage:stage,PayloadJson:stableJson({output:value,evidence})});
    return {...report,providerAttemptId:attemptId};
  };
  state.planConformance=reviewAttempt(state.composition,'review_required');
  const semanticAttempt=state.attempts.find(item=>item.stage.startsWith('semantic_repair:')&&item.status==='completed');
  const semanticEvent=db.events.find(item=>item.AttemptId===semanticAttempt.id&&item.EventType==='completed');
  const receipt=JSON.parse(semanticEvent.PayloadJson);
  semanticAttempt.output=clone(receipt.output);
  const candidate=buildCompositionUnitRecoveryCandidate({run,attemptId:semanticAttempt.id,receipt,occurrenceId:'ending'});
  const corrected=clone(candidate.baselineUnit);
  corrected.events[0].midi=corrected.events[0].midi===65?66:65;
  const decision=buildCompositionUnitRecoveryProposal({run,candidate,receipt,correctedUnit:corrected,
    reason:'Keep the automatic repair and make this separately reviewed ending adjustment.'});
  decision.status='kept';decision.reviewedAt='2026-09-29T23:30:00.000Z';
  state.unitRecoveryDecisions=[decision];
  state.unitRecoveryAttachments=[{decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId:'ending',
    targetUnitIndex:1,replacesExistingUnit:true,beforeUnitSha256:decision.source.beforeUnitSha256,sourceAttemptId:semanticAttempt.id,
    parsedOutputSha256:decision.source.parsedOutputSha256,sourceAuditSha256:decision.source.sourceAuditSha256,
    correctedUnitSha256:decision.correctedUnitSha256,attachedAt:'2026-09-29T23:31:00.000Z'}];
  state.units[1]=clone(decision.correctedUnit);
  state.composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:operation.runId,planReviewId:operation.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:state.compositionTitle});
  state.compositionSha256=hash(state.composition);
  state.planConformance=reviewAttempt(state.composition,'pass');
  db.targetRun.StateJson=stableJson(state);
  const history=validateCompositionSemanticRepairHistory({run,manualRecoveryReceipts:[{attemptId:semanticAttempt.id,receipt}]});
  assert.deepEqual(history.units,state.units);
  const fake=fakeSql(db),tx=new fake.Sql.Transaction(fake.pool);
  const result=await completeCompositionRunWithProposalInTransaction(tx,{songId:f.songId,runId:operation.runId,reviewId:operation.reviewId,
    leaseToken,proposalId,planSha256:operation.planSha256,referenceSetSha256:operation.referenceSetSha256,
    compositionSha256:state.compositionSha256},{Sql:fake.Sql});
  assert.equal(result.status,'completed');
  assert.ok(db.publicationUpdate);
  operation.compositionSha256=state.compositionSha256;operation.composition=clone(state.composition);
  await attestReviewedCompositionInTransaction(tx,f.songId,operation,{Sql:fake.Sql});
});

test('Apply reauthenticates semantic correction SQL receipts after the proposal has been published',async()=>{
  const data=semanticPublicationFixture(),fake=fakeSql(data.db),tx=new fake.Sql.Transaction(fake.pool);
  await completeCompositionRunWithProposalInTransaction(tx,{songId:data.f.songId,runId:data.operation.runId,reviewId:data.operation.reviewId,
    leaseToken:data.leaseToken,proposalId:data.proposalId,planSha256:data.operation.planSha256,referenceSetSha256:data.operation.referenceSetSha256,
    compositionSha256:data.operation.compositionSha256},{Sql:fake.Sql});
  const audit=data.state.semanticRepairs[0],event=data.db.events.find(item=>item.EventType==='completed'&&item.Stage===audit.stage),payload=JSON.parse(event.PayloadJson);payload.output.events[0].midi=61;event.PayloadJson=stableJson(payload);
  await assert.rejects(attestReviewedCompositionInTransaction(tx,data.f.songId,data.operation,{Sql:fake.Sql}),
    error=>error.code==='composition_semantic_repair_receipt_invalid');
});

test('SQL publication authenticates completed-but-rejected semantic responses and their validation-failed tombstones',async()=>{
  const cases=[
    ['raw completed output',data=>{
      const stage=data.state.semanticRepairFailures[0].stage,event=data.db.events.find(item=>item.EventType==='completed'&&item.Stage===stage),payload=JSON.parse(event.PayloadJson);
      payload.output.events[0].midi=62;event.PayloadJson=stableJson(payload);
    }],
    ['validation failure reason',data=>{
      const stage=data.state.semanticRepairFailures[0].stage,event=data.db.events.find(item=>item.EventType==='validation_failed'&&item.Stage===stage),payload=JSON.parse(event.PayloadJson);
      payload.error.message='edited rejection';event.PayloadJson=stableJson(payload);
    }],
    ['missing tombstone',data=>{data.db.events=data.db.events.filter(item=>item.EventType!=='validation_failed');}]
  ];
  for(const [label,tamper] of cases){
    const data=semanticPublicationFixture();tamper(data);const fake=fakeSql(data.db),tx=new fake.Sql.Transaction(fake.pool);
    await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:data.f.songId,runId:data.operation.runId,reviewId:data.operation.reviewId,
      leaseToken:data.leaseToken,proposalId:data.proposalId,planSha256:data.operation.planSha256,referenceSetSha256:data.operation.referenceSetSha256,
      compositionSha256:data.operation.compositionSha256},{Sql:fake.Sql}),error=>error.code.startsWith('composition_semantic_repair_'),label);
    assert.equal(data.db.publicationUpdate,undefined,label);
  }
});

test('SQL publication reauthenticates the original negative conformance receipt that authorized semantic repair',async()=>{
  const data=semanticPublicationFixture(),receipt=data.db.reviewCompletions[0],payload=JSON.parse(receipt.PayloadJson);
  payload.output.issues[0]='rewritten source assessment';receipt.PayloadJson=stableJson(payload);
  const fake=fakeSql(data.db),tx=new fake.Sql.Transaction(fake.pool);
  await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:data.f.songId,runId:data.operation.runId,reviewId:data.operation.reviewId,
    leaseToken:data.leaseToken,proposalId:data.proposalId,planSha256:data.operation.planSha256,referenceSetSha256:data.operation.referenceSetSha256,
    compositionSha256:data.operation.compositionSha256},{Sql:fake.Sql}),error=>error.code==='composition_semantic_repair_source_invalid');
  assert.equal(data.db.publicationUpdate,undefined);
});
