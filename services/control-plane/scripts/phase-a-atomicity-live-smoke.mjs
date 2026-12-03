import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { newId, sha256Hex } from '../src/domain.mjs';
import { withDb, sql } from '../src/sql.mjs';
import { createProject, createSong } from '../src/repository.mjs';
import { appendSongPlanRevision, createSongPlan, getSongPlan } from '../src/song-plan-repository.mjs';
import * as repo from '../src/phase-a-repository.mjs';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { getCoproducerHistory, saveCoproducerProposal } from '../src/coproducer-repository.mjs';
import { planContentHash } from '../src/musical-plan.mjs';

const beat = n => ({ n, d: 1 });

function engineeringPlan() {
  return {
    schemaVersion: 1,
    brief: 'An eight-second isolated persistence test with two hand-drum sections.',
    style: 'Percussion test fixture',
    durationSeconds: 8,
    parts: [{ id: 'drums', name: 'Hand drums', role: 'Carry the full rhythm and close together', kind: 'percussion', required: true }],
    occurrences: [
      { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched percussion', recurringIdeaIds: [], transitionIntent: 'Carry the pulse forward' },
      { id: 'ending', name: 'Ending', startBeat: beat(8), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched percussion', recurringIdeaIds: [], transitionIntent: 'Close together' }
    ],
    tempoMap: [{ atBeat: beat(0), bpm: 120 }],
    meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
    motifs: [],
    vocalTreatment: 'Intentionally instrumental',
    lyrics: [],
    referenceUses: [],
    protectedMaterial: [],
    ending: { occurrenceId: 'ending', intent: 'Final unison hand-drum hit' },
    openChoices: []
  };
}

function deterministicInvoke(run) {
  return async ({ input }) => {
    if (!input.occurrenceId) {
      return {
        value: { motifs: [], harmonicVocabulary: [], partVocabulary: [{ partId: 'drums', description: 'Fixture pulses' }], developmentStrategy: 'Deterministic integration fixture' },
        evidence: { source: 'deterministic_contract_fixture', modelCalls: 0 }
      };
    }
    const occurrenceId = input.occurrenceId;
    return {
      value: {
        schemaVersion: 1,
        runId: run.id,
        planRevisionId: run.state.baseRevisionId,
        planSha256: run.state.planSha256,
        occurrenceId,
        voices: [{ id: `${occurrenceId}:voice`, partId: 'drums', name: 'Hand drum', kind: 'percussion' }],
        events: Array.from({ length: 8 }, (_, i) => ({
          id: i === 0 ? `${occurrenceId}:entry` : `${occurrenceId}:hit-${i}`,
          partId: 'drums',
          voiceId: `${occurrenceId}:voice`,
          startBeat: beat(i),
          durationBeats: beat(1),
          kind: 'percussion',
          hitName: 'hand drum',
          hitMidi: 60
        })),
        harmony: [],
        motifs: [],
        grooveMap: [],
        ...(occurrenceId === 'opening'
          ? { transition: { toOccurrenceId: 'ending', eventIds: ['opening:hit-7', 'ending:entry'] } }
          : { ending: { intent: run.state.planDocument.musicalPlan.ending.intent, eventIds: ['ending:hit-7'] } })
      },
      evidence: { source: 'deterministic_contract_fixture', modelCalls: 0 }
    };
  };
}

async function createIsolatedSong() {
  const fixtureId = newId();
  const project = await createProject({
    name: `Phase A atomicity engineering ${fixtureId.slice(0, 8)}`,
    externalKey: `phase-a-atomicity-project-${fixtureId}`,
    description: 'Persistent isolated engineering fixture for Phase A SQL transaction checks.'
  });
  assert.equal(project.reused, false, 'This regression must use a newly created project.');
  const song = await createSong({
    projectId: project.id,
    name: `Atomicity test ${fixtureId.slice(0, 8)}`,
    externalKey: `phase-a-atomicity-song-${fixtureId}`,
    description: 'Persistent engineering-only Song. No owner material or model-generated content.'
  });
  assert.ok(song);
  assert.equal(song.reused, false, 'This regression must use a newly created Song.');
  let plan = await createSongPlan(song.id);
  assert.ok(plan?.currentRevision, 'A fresh Song plan should be created.');
  const firstRevision = plan.currentRevision.id;
  const advanced = await appendSongPlanRevision({
    songId: song.id,
    baseRevisionId: firstRevision,
    document: { ...plan.currentRevision.document, notes: 'Atomicity live test plan.', musicalPlan: engineeringPlan() },
    origin: 'user_edit',
    summary: 'Engineering fixture plan for transaction regression'
  });
  assert.ok(advanced?.currentRevision);
  plan = await getSongPlan(song.id);
  assert.equal(plan.currentRevision.id.toLowerCase(), advanced.currentRevision.id.toLowerCase());
  return { fixtureId, project, song, firstRevision, plan };
}

async function verifyStaleReferenceDoesNotInsert({ song, firstRevision, plan }) {
  const exactText = 'Engineering reference fixture: preserve exact source text.';
  const original = await repo.saveMusicReference({
    songId: song.id,
    snapshot: {
      schemaVersion: 1,
      songId: song.id,
      kind: 'notes',
      text: exactText,
      sha256: sha256Hex(exactText),
      intendedRole: 'Regression fixture source text',
      origin: 'supplied',
      reviewState: 'confirmed',
      provenance: { source: 'phase_a_atomicity_live_smoke', fixtureId: song.id }
    }
  });
  const candidateText = 'A superseding candidate that must not be inserted against a stale Plan.';
  const result = await repo.replaceMusicReferenceAndRebindPlan({
    songId: song.id,
    baseRevisionId: firstRevision,
    supersedesReferenceId: original.id,
    snapshot: {
      schemaVersion: 1,
      songId: song.id,
      kind: 'notes',
      text: candidateText,
      sha256: sha256Hex(candidateText),
      intendedRole: 'Regression fixture source text',
      origin: 'supplied',
      reviewState: 'needs_review',
      provenance: { source: 'phase_a_atomicity_live_smoke', fixtureId: song.id }
    }
  });
  assert.equal(result.stale, true);
  const references = await repo.listMusicReferences(song.id);
  assert.equal(references.length, 1, 'A stale reference replacement must not insert a snapshot.');
  assert.equal(references[0].id.toLowerCase(), original.id.toLowerCase());
  assert.equal(references[0].text, exactText);
  const currentPlan = await getSongPlan(song.id);
  assert.equal(currentPlan.currentRevision.id.toLowerCase(), plan.currentRevision.id.toLowerCase());
  return { originalReferenceId: original.id, staleBaseRevisionId: firstRevision, currentRevisionId: currentPlan.currentRevision.id };
}

async function newApprovedRun(song, plan, review, label) {
  const created = await repo.createCompositionRun({
    songId: song.id,
    baseRevisionId: plan.currentRevision.id.toLowerCase(),
    reviewId: review.id,
    idempotencyKey: `atomicity-${label}-${newId()}`
  });
  assert.equal(created.reused, false);
  const claimed = await repo.claimCompositionRun({ songId: song.id, id: created.run.id });
  assert.ok(claimed?.leaseToken);
  return claimed;
}

async function expireLease(run) {
  const updated = await withDb(async pool => pool.request()
    .input('song', sql.UniqueIdentifier, run.songId)
    .input('run', sql.UniqueIdentifier, run.id)
    .input('token', sql.UniqueIdentifier, run.leaseToken)
    .query("UPDATE dbo.CompositionRuns SET LeaseExpiresAt=DATEADD(minute,-1,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME() WHERE SongId=@song AND RunId=@run AND LeaseToken=@token AND Status='running'; SELECT @@ROWCOUNT AS Updated;"));
  assert.equal(updated.recordset[0]?.Updated, 1, 'The isolated fixture run lease should be expired for this test.');
}

async function executePublicationCase({ song, plan, review, label, interrupt }) {
  const run = await newApprovedRun(song, plan, review, label);
  const save = async proposalInput => {
    if (interrupt === 'cancel') {
      const lateAttemptId = newId();
      await repo.recordCompositionProviderAttempt({
        songId: song.id,
        runId: run.id,
        attemptId: lateAttemptId,
        stage: 'fixture:late-response',
        attemptNumber: 0,
        eventType: 'started',
        payload: { source: 'deterministic_regression_fixture', modelCalls: 0 }
      });
      const cancelled = await repo.cancelCompositionRun(song.id, run.id);
      assert.equal(cancelled?.status, 'cancelled');
      await repo.recordCompositionProviderAttempt({
        songId: song.id,
        runId: run.id,
        attemptId: lateAttemptId,
        stage: 'fixture:late-response',
        attemptNumber: 0,
        eventType: 'completed',
        payload: { evidence: { responseId: 'fixture-late-response', source: 'deterministic_regression_fixture', modelCalls: 0 }, output: { fixtureResult: 'late response retained after cancellation' } }
      });
    } else if (interrupt === 'expire') {
      await expireLease(run);
    }
    return saveCoproducerProposal(proposalInput);
  };
  const result = await executeCompositionRun(run, { repo, invoke: deterministicInvoke(run), save });
  const persistedRun = await repo.getCompositionRun(song.id, run.id);
  const history = await getCoproducerHistory(song.id);
  if (interrupt === 'none') {
    assert.ok(result.proposal, JSON.stringify(result.failure));
    assert.equal(persistedRun.status, 'completed');
    assert.equal(persistedRun.proposalId, result.proposal.id.toLowerCase());
    assert.equal(history.proposals.filter(item => item.id.toLowerCase() === result.proposal.id.toLowerCase()).length, 1);
    assert.equal(history.messages.filter(item => item.proposalId?.toLowerCase() === result.proposal.id.toLowerCase() && item.kind === 'proposal').length, 1);
    assert.ok(result.composition);
    return { label, runId: run.id, status: persistedRun.status, proposalId: result.proposal.id, checks: ['proposal and run completed together'] };
  }

  assert.equal(result.proposal, undefined, 'A lost or cancelled lease must not publish a proposal.');
  assert.equal(result.failure?.code, 'composition_lease_lost');
  assert.equal(history.proposals.some(item => item.operations.some(operation => operation.type === 'compose_reviewed_plan' && operation.runId?.toLowerCase() === run.id.toLowerCase())), false);
  assert.equal(history.messages.some(item => item.kind === 'proposal' && item.context?.reviewDisposition?.changes?.some(operation => operation.type === 'compose_reviewed_plan' && operation.runId?.toLowerCase() === run.id.toLowerCase())), false);
  assert.equal(persistedRun.proposalId, null);
  if (interrupt === 'cancel') {
    assert.equal(persistedRun.status, 'cancelled');
    const events = await repo.listCompositionProviderAttempts({ songId: song.id, runId: run.id });
    const late = events.find(event => event.stage === 'fixture:late-response' && event.eventType === 'completed');
    assert.ok(late, 'Completed provider evidence arriving after cancellation must remain queryable.');
    assert.equal(late.payload.evidence.responseId, 'fixture-late-response');
    return { label, runId: run.id, status: persistedRun.status, providerAttemptId: late.attemptId, checks: ['proposal insert rolled back', 'late provider result retained after cancel'] };
  }
  assert.equal(persistedRun.status, 'running');
  assert.ok(persistedRun.leaseExpiresAt < new Date(), 'The isolated run lease should remain expired after rejected publication.');
  return { label, runId: run.id, status: persistedRun.status, checks: ['proposal insert rolled back', 'expired lease could not publish'] };
}

export async function runAtomicityLiveSmoke() {
  const fixture = await createIsolatedSong();
  const staleReference = await verifyStaleReferenceDoesNotInsert(fixture);
  const plan = await getSongPlan(fixture.song.id);
  const review = await repo.approveMusicalPlan({
    songId: fixture.song.id,
    baseRevisionId: plan.currentRevision.id.toLowerCase(),
    contentHash: planContentHash(plan.currentRevision.document),
    engineeringDecision: true
  });
  const results = [];
  results.push(await executePublicationCase({ ...fixture, plan, review, label: 'atomic-success', interrupt: 'none' }));
  results.push(await executePublicationCase({ ...fixture, plan, review, label: 'cancelled-publication', interrupt: 'cancel' }));
  results.push(await executePublicationCase({ ...fixture, plan, review, label: 'expired-lease-publication', interrupt: 'expire' }));
  const proof = {
    kind: 'phase_a_atomicity_live_sql_regression',
    providerCalls: 0,
    projectId: fixture.project.id,
    songId: fixture.song.id,
    planRevisionId: plan.currentRevision.id,
    reviewId: review.id,
    staleReference,
    publicationCases: results,
    completedAt: new Date().toISOString()
  };
  await mkdir('work/phase-a', { recursive: true });
  const proofPath = `work/phase-a/atomicity-live-smoke-${fixture.fixtureId.slice(0, 8)}.json`;
  await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`, { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ ...proof, proofPath }, null, 2)}\n`);
  return proof;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes('--run')) throw new Error('This live SQL regression creates a new engineering Project and Song. Pass --run to execute it.');
  await runAtomicityLiveSmoke();
}
