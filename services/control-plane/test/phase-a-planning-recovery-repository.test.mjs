import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSongPlan } from '../src/song-plan.mjs';
import { stableJson } from '../src/domain.mjs';
import { beginCoproducerRequest, getPlanningRequestRecovery } from '../src/coproducer-repository.mjs';
import { appendSongPlanRevision } from '../src/song-plan-repository.mjs';

const songId = 'b3f3428e-6adf-4e6f-9c0d-baf2ab8453a1';
const planId = '89512d84-2088-4ae8-b697-8dc447e09baa';
const firstRevisionId = '4c61b22d-ceda-4f8f-9cb8-8a04a849328a';

function makeDatabase() {
  const state = {
    messages: [],
    revisions: [],
    plan: {
      PlanId: planId,
      SongId: songId,
      PlanCreatedAt: new Date('2026-09-29T12:00:00.000Z'),
      PlanUpdatedAt: new Date('2026-09-29T12:00:00.000Z'),
      SongName: 'Fixture',
      SongDescription: '',
      CurrentRevisionId: firstRevisionId,
      PlanRevisionId: firstRevisionId,
      VersionNumber: 1,
      ParentRevisionId: null,
      SchemaVersion: 1,
      DocumentJson: stableJson(blankSongPlan()),
      Origin: 'user',
      Summary: 'Initial blank plan',
      RestoreFromRevisionId: null,
      RevisionCreatedAt: new Date('2026-09-29T12:00:00.000Z'),
      CreatedAt: new Date('2026-09-29T12:00:00.000Z'),
      ThreadId: null
    },
    thread: null
  };

  function asRequestMessage(row) {
    return row;
  }

  class Connection {
    async query(statement, inputs = {}) {
      const query = statement.replace(/\s+/g, ' ').trim();
      if (query.startsWith('SELECT p.PlanId,p.SongId')) {
        return { recordset: [{ ...state.plan }] };
      }
      if (query.startsWith('SELECT COALESCE(MAX(TRY_CONVERT(bigint,JSON_VALUE(ContextJson')) {
        const max = state.messages
          .filter(row => row.Role === 'user' && row.Kind === 'request' && row.Context?.phaseAPlanning === true)
          .reduce((value, row) => Math.max(value, Number(row.Context.planningSequence) || 0), 0);
        return { recordset: [{ PlanningSequence: max + 1 }] };
      }
      if (query.startsWith('SELECT ThreadId,SongId,CreatedAt,UpdatedAt FROM dbo.CoproducerThreads')) {
        return { recordset: state.thread ? [{ ...state.thread }] : [] };
      }
      if (query.startsWith('INSERT dbo.CoproducerThreads')) {
        state.thread = { ThreadId: inputs.id, SongId: inputs.song, CreatedAt: inputs.created, UpdatedAt: inputs.created };
        state.plan.ThreadId = inputs.id;
        return { recordset: [] };
      }
      if (query.startsWith('INSERT dbo.CoproducerMessages')) {
        state.messages.push({
          MessageId: inputs.id,
          SongId: inputs.song,
          ThreadId: inputs.thread,
          ProposalId: inputs.proposal,
          Role: inputs.role,
          Kind: inputs.kind,
          Content: inputs.content,
          ContextJson: inputs.context,
          Context: inputs.context == null ? null : JSON.parse(inputs.context),
          CreatedAt: inputs.created
        });
        return { recordset: [] };
      }
      if (query.startsWith('UPDATE dbo.CoproducerThreads SET UpdatedAt')) {
        if (state.thread?.ThreadId === inputs.thread) state.thread.UpdatedAt = inputs.updated;
        return { recordset: [] };
      }
      if (query.startsWith('SELECT MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages')) {
        const matches = state.messages.filter(row => row.SongId === inputs.song && row.MessageId === inputs.message
          && row.Role === 'user' && row.Kind === 'request' && row.Context?.phaseAPlanning === true);
        return { recordset: matches.map(asRequestMessage) };
      }
      if (query.startsWith('SELECT TOP (1) MessageId,ThreadId,ProposalId,Role,Kind,Content,ContextJson,CreatedAt FROM dbo.CoproducerMessages')) {
        const matches = state.messages.filter(row => row.SongId === inputs.song && row.ThreadId === inputs.thread
          && row.Role === 'assistant' && row.Kind === 'notice'
          && row.Context?.requestMessageId === inputs.message
          && row.Context?.phaseAPlanning === true
          && row.Context?.planningStatus === 'candidate_received')
          .sort((a, b) => new Date(b.CreatedAt) - new Date(a.CreatedAt) || b.MessageId.localeCompare(a.MessageId));
        return { recordset: matches.slice(0, 1) };
      }
      if (query.startsWith('SELECT TOP (1) MessageId FROM dbo.CoproducerMessages')) {
        const matches = state.messages.filter(row => row.SongId === inputs.song && row.Role === 'user'
          && row.Kind === 'request' && row.Context?.phaseAPlanning === true)
          .sort((a, b) => (Number(b.Context.planningSequence) || 0) - (Number(a.Context.planningSequence) || 0)
            || new Date(b.CreatedAt) - new Date(a.CreatedAt) || b.MessageId.localeCompare(a.MessageId));
        return { recordset: matches.slice(0, 1).map(row => ({ MessageId: row.MessageId })) };
      }
      if (query.startsWith('INSERT dbo.PlanRevisions')) {
        state.revisions.push({
          PlanRevisionId: inputs.revision,
          PlanId: inputs.plan,
          VersionNumber: inputs.version,
          ParentRevisionId: inputs.parent,
          SchemaVersion: inputs.schemaVersion,
          DocumentJson: inputs.document,
          Origin: inputs.origin,
          Summary: inputs.summary,
          RestoreFromRevisionId: inputs.restore,
          CreatedAt: inputs.now
        });
        return { recordset: [] };
      }
      if (query.startsWith('UPDATE dbo.SongPlans SET CurrentRevisionId')) {
        const revision = state.revisions.find(row => row.PlanRevisionId === inputs.revision);
        state.plan.CurrentRevisionId = inputs.revision;
        state.plan.PlanRevisionId = inputs.revision;
        state.plan.VersionNumber = revision.VersionNumber;
        state.plan.ParentRevisionId = revision.ParentRevisionId;
        state.plan.SchemaVersion = revision.SchemaVersion;
        state.plan.DocumentJson = revision.DocumentJson;
        state.plan.Origin = revision.Origin;
        state.plan.Summary = revision.Summary;
        state.plan.RestoreFromRevisionId = revision.RestoreFromRevisionId;
        state.plan.RevisionCreatedAt = revision.CreatedAt;
        state.plan.PlanUpdatedAt = inputs.now;
        return { recordset: [] };
      }
      throw new Error(`Unexpected SQL in planning recovery test: ${query}`);
    }
  }
  class Transaction extends Connection {
    async begin(level) { state.isolation = level; }
    async commit() { state.committed = true; }
    async rollback() { state.rolledBack = true; }
  }
  class Request {
    constructor(connection) { this.connection = connection; this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    query(statement) { return this.connection.query(statement, this.values); }
  }
  const Sql = {
    Transaction,
    Request,
    ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
    UniqueIdentifier: 'uuid',
    VarChar: size => `varchar(${size})`,
    NVarChar: size => `nvarchar(${size})`,
    DateTime2: size => `datetime2(${size})`,
    Int: 'int',
    SmallInt: 'smallint',
    MAX: -1
  };
  const pool = new Connection();
  const database = operation => operation(pool, Sql);
  return { state, Sql, database, options: { database, Sql } };
}

async function startRequest(fake, message, planningInput) {
  return beginCoproducerRequest({
    songId,
    baseRevisionId: firstRevisionId,
    message,
    mode: 'phase_a_planning',
    planningInput
  }, fake.options);
}

function addCandidateNotice(state, request, context, createdAt) {
  const message = {
    MessageId: `a1c42f2b-711c-4c3d-8fa7-${String(state.messages.length + 1).padStart(12, '0')}`,
    SongId: songId,
    ThreadId: request.threadId,
    ProposalId: null,
    Role: 'assistant',
    Kind: 'notice',
    Content: 'Planning candidate received',
    Context: context,
    ContextJson: stableJson(context),
    CreatedAt: createdAt
  };
  state.messages.push(message);
  return message;
}

test('planning request recovery preserves exact inputs, assigns durable order, and returns full candidate context', async () => {
  const fake = makeDatabase();
  const planningInput = {
    style: 'Post-metal / sludge groove\nLeave this wording intact.',
    writeOriginalLyrics: true,
    referenceIdentities: [{ id: 'reference-1', contentHash: 'a'.repeat(64) }],
    referenceSetSha256: 'b'.repeat(64),
    lyricDraftRequestId: null,
    customField: { exact: ['ordered', 'data'] }
  };
  const started = await startRequest(fake, 'Compose the exact brief', planningInput);
  assert.equal(started.message.context.planningSequence, 1);
  assert.deepEqual(started.message.context.planningInput, planningInput);
  const response = { musicalPlan: { title: 'Full candidate', occurrences: [{ id: 'opening' }] }, draftLyrics: null };
  const evidence = { status: 'completed', requestId: 'provider-receipt' };
  addCandidateNotice(fake.state, started.message, {
    phaseAPlanning: true,
    requestMessageId: started.message.id,
    planningStatus: 'candidate_received',
    plannerResponse: response,
    providerEvidence: evidence
  }, new Date('2026-09-29T12:00:05.000Z'));

  const recovered = await getPlanningRequestRecovery({ songId, requestId: started.message.id }, fake.options);
  assert.deepEqual(recovered.request.context.planningInput, planningInput);
  assert.equal(recovered.request.context.planningSequence, 1);
  assert.deepEqual(recovered.candidateNotice.context.plannerResponse, response);
  assert.deepEqual(recovered.candidateNotice.context.providerEvidence, evidence);
  assert.equal(fake.state.isolation, 'SERIALIZABLE');
});

test('newest planning request wins even when candidate notices arrive in reverse order', async () => {
  const fake = makeDatabase();
  const exactA = { style: 'Style A', writeOriginalLyrics: false, referenceIdentities: [], referenceSetSha256: 'c'.repeat(64) };
  const exactB = { style: 'Style B', writeOriginalLyrics: true, referenceIdentities: [], referenceSetSha256: 'd'.repeat(64) };
  const first = await startRequest(fake, 'First brief', exactA);
  const second = await startRequest(fake, 'Second brief', exactB);
  assert.equal(first.message.context.planningSequence, 1);
  assert.equal(second.message.context.planningSequence, 2);

  const firstCandidate = { plan: 'candidate A' };
  const secondCandidate = { plan: 'candidate B' };
  addCandidateNotice(fake.state, second.message, {
    phaseAPlanning: true, requestMessageId: second.message.id, planningStatus: 'candidate_received', plannerResponse: secondCandidate
  }, new Date('2026-09-29T12:00:04.000Z'));
  addCandidateNotice(fake.state, first.message, {
    phaseAPlanning: true, requestMessageId: first.message.id, planningStatus: 'candidate_received', plannerResponse: firstCandidate
  }, new Date('2026-09-29T12:00:05.000Z'));
  assert.deepEqual((await getPlanningRequestRecovery({ songId, requestId: first.message.id }, fake.options)).candidateNotice.context.plannerResponse, firstCandidate);
  assert.deepEqual((await getPlanningRequestRecovery({ songId, requestId: second.message.id }, fake.options)).candidateNotice.context.plannerResponse, secondCandidate);

  await assert.rejects(appendSongPlanRevision({
    songId,
    baseRevisionId: firstRevisionId,
    document: blankSongPlan(),
    origin: 'phase_a_planning',
    summary: 'Candidate from superseded request',
    planningRequestId: first.message.id
  }, fake.options), error => error.status === 409 && error.code === 'superseded_planning_request'
    && error.details.latestPlanningRequestId === second.message.id);
  assert.equal(fake.state.revisions.length, 0);

  const accepted = await appendSongPlanRevision({
    songId,
    baseRevisionId: firstRevisionId,
    document: blankSongPlan(),
    origin: 'phase_a_planning',
    summary: 'Candidate from newest request',
    planningRequestId: second.message.id
  }, fake.options);
  assert.equal(accepted.currentRevision.id, fake.state.plan.CurrentRevisionId);
  assert.equal(fake.state.revisions.length, 1);
  const tooLate = await appendSongPlanRevision({
    songId,
    baseRevisionId: firstRevisionId,
    document: blankSongPlan(),
    origin: 'phase_a_planning',
    summary: 'Late candidate from first request',
    planningRequestId: first.message.id
  }, fake.options);
  assert.equal(tooLate.stale, true);
  assert.equal(fake.state.revisions.length, 1);
});

test('recovery still reads a legacy marked request without sequence or planningInput', async () => {
  const fake = makeDatabase();
  const request = {
    MessageId: 'bfef042a-302f-4dd9-8649-26d697404ced',
    SongId: songId,
    ThreadId: '4c20e413-03ab-49d5-a50b-cc2813ed7b5f',
    ProposalId: null,
    Role: 'user',
    Kind: 'request',
    Content: 'Legacy planning brief',
    Context: { phaseAPlanning: true, basePlanRevisionId: firstRevisionId },
    ContextJson: stableJson({ phaseAPlanning: true, basePlanRevisionId: firstRevisionId }),
    CreatedAt: new Date('2026-09-28T12:00:00.000Z')
  };
  fake.state.messages.push(request);
  const recovered = await getPlanningRequestRecovery({ songId, requestId: request.MessageId }, fake.options);
  assert.equal(recovered.request.content, 'Legacy planning brief');
  assert.deepEqual(recovered.request.context, { phaseAPlanning: true, basePlanRevisionId: firstRevisionId });
  assert.equal(recovered.candidateNotice, null);
});
