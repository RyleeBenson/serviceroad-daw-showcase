import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { withDb, sql } from './sql.mjs';
import { config } from './config.mjs';
import { HttpError, newId, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { ensureRendererConfiguration, getGenerationResult, getJobForGeneration, insertQueuedGeneration } from './repository.mjs';
import { validateSongPlanAssetsInTransaction, validateSongPlanContextReferencesInTransaction, assertSongPlanProductionArchiveInTransaction } from './song-plan-repository.mjs';
import { appendPreviewDirection, previewApplyBaseMatches, previewSectionMatchesSnapshot, previewSectionFromDocument } from './preview.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { bindCanonicalPreviewCandidates, compileCanonicalPreview, validateCanonicalPreviewInput } from './canonical-preview.mjs';

const jsonText = value => JSON.stringify(value ?? {});
const bytes32 = hex => Buffer.from(hex, 'hex');
const hex32 = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value || '');

function planRevisionRow(row, prefix = '') {
  const id = row[`${prefix}PlanRevisionId`];
  if (!id) return null;
  return {
    id,
    songPlanId: row[`${prefix}PlanId`],
    revisionNumber: Number(row[`${prefix}VersionNumber`]),
    parentRevisionId: row[`${prefix}ParentRevisionId`],
    schemaVersion: Number(row[`${prefix}SchemaVersion`]),
    document: JSON.parse(row[`${prefix}DocumentJson`]),
    origin: row[`${prefix}Origin`],
    summary: row[`${prefix}Summary`],
    restoreFromRevisionId: row[`${prefix}RestoreFromRevisionId`],
    createdAt: row[`${prefix}CreatedAt`]
  };
}

function currentRevisionSelect() {
  return `SELECT p.PlanId,p.SongId,p.CurrentRevisionId,
                 r.PlanRevisionId,r.VersionNumber,r.ParentRevisionId,r.SchemaVersion,r.DocumentJson,r.Origin,r.Summary,r.RestoreFromRevisionId,r.CreatedAt
          FROM dbo.SongPlans p
          JOIN dbo.PlanRevisions r ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId`;
}

export async function getPreviewSource(songId, requestedRevisionId) {
  return withDb(async pool => {
    const song = await pool.request().input('song', sql.UniqueIdentifier, songId).query('SELECT SongId,ProjectId FROM dbo.Songs WHERE SongId=@song;');
    if (!song.recordset.length) return { missingSong: true };
    const result = await pool.request().input('song', sql.UniqueIdentifier, songId).query(`${currentRevisionSelect()} WHERE p.SongId=@song;`);
    if (!result.recordset.length) return { missingPlan: true };
    const row = result.recordset[0];
    const currentRevision = planRevisionRow(row);
    if (currentRevision.id.toLowerCase() !== requestedRevisionId.toLowerCase()) {
      const requested = await pool.request()
        .input('plan', sql.UniqueIdentifier, row.PlanId)
        .input('revision', sql.UniqueIdentifier, requestedRevisionId)
        .query(`SELECT PlanId,PlanRevisionId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt
                FROM dbo.PlanRevisions WHERE PlanId=@plan AND PlanRevisionId=@revision;`);
      return {
        stale: true,
        songId,
        projectId: song.recordset[0].ProjectId,
        planId: row.PlanId,
        currentRevision,
        requestedRevision: planRevisionRow(requested.recordset[0])
      };
    }
    return { songId, projectId: song.recordset[0].ProjectId, planId: row.PlanId, currentRevision };
  });
}

/** One read resolves the saved proposal and the current Song revision together.
 * Preparation writes no rows and grants no admission to a later generation.
 * Queue admission must recheck this exact binding in its own transaction.
 */
export async function getCanonicalPreviewSource(songId, proposalId, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await pool.request()
      .input('song', Sql.UniqueIdentifier, songId)
      .input('proposal', Sql.UniqueIdentifier, proposalId)
      .query(`SELECT s.SongId,s.ProjectId,p.PlanId,p.CurrentRevisionId,
                     r.PlanRevisionId,r.VersionNumber,r.ParentRevisionId,r.SchemaVersion,r.DocumentJson,
                     r.Origin,r.Summary,r.RestoreFromRevisionId,r.CreatedAt,
                     c.ProposalId,c.SongId AS ProposalSongId,c.BasePlanRevisionId,c.Status AS ProposalStatus,
                     c.BeforeDocumentJson,c.AfterDocumentJson,c.OperationsJson
              FROM dbo.Songs s
              LEFT JOIN dbo.SongPlans p ON p.SongId=s.SongId
              LEFT JOIN dbo.PlanRevisions r ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId
              LEFT JOIN dbo.CoproducerProposals c ON c.SongId=s.SongId AND c.PlanId=p.PlanId AND c.ProposalId=@proposal
              WHERE s.SongId=@song;`);
    const row = result.recordset[0];
    if (!row) return { missingSong: true };
    if (!row.PlanRevisionId) return { missingPlan: true };
    if (!row.ProposalId) return { missingProposal: true };
    return {
      songId: row.SongId, projectId: row.ProjectId, planId: row.PlanId,
      currentRevision: planRevisionRow(row),
      proposal: {
        id: row.ProposalId, songId: row.ProposalSongId,
        baseRevisionId: row.BasePlanRevisionId, status: row.ProposalStatus,
        beforeDocument: JSON.parse(row.BeforeDocumentJson),
        afterDocument: JSON.parse(row.AfterDocumentJson),
        operations: JSON.parse(row.OperationsJson)
      }
    };
  });
}

export function previewSetBase(row) {
  if (!row) return null;
  const savedContext = JSON.parse(row.ContextJson);
  return {
    id: row.PreviewSetId,
    songId: row.SongId,
    songPlanId: row.PlanId,
    sourcePlanRevisionId: row.SourcePlanRevisionId,
    sectionDefinitionId: row.SectionDefinitionId,
    sectionInstanceId: row.SectionInstanceId,
    requestSha256: hex32(row.RequestSha256),
    idempotencyKey: row.IdempotencyKey,
    compilerVersion: Number(row.CompilerVersion),
    scopeKind: row.ScopeKind || 'legacy_section',
    scope: row.ScopeJson ? JSON.parse(row.ScopeJson) : { kind: 'legacy_section', sectionDefinitionId: row.SectionDefinitionId, sectionInstanceId: row.SectionInstanceId },
    ...(row.ScopeKind === 'canonical_occurrence_v1' ? { preparationEvidence: savedContext.preparationEvidence, canonicalInput: savedContext.input } : {}),
    context: {
      ...savedContext.requestContext,
      abc: savedContext.abc?.text ?? null,
      abcSource: savedContext.abc?.source || 'none',
      abcAssetId: savedContext.abc?.assetId || null,
      abcSha256: savedContext.abc?.sha256 || null
    },
    sectionSnapshot: savedContext.sectionSnapshot,
    constraints: JSON.parse(row.ConstraintsJson),
    decision: row.DecisionJson ? JSON.parse(row.DecisionJson) : null,
    decisionAt: row.DecisionAt,
    appliedPlanRevisionId: row.AppliedPlanRevisionId,
    createdAt: row.CreatedAt
  };
}

export function aggregatePreviewStatus(candidates, decision = null, appliedPlanRevisionId = null) {
  if (appliedPlanRevisionId) return 'applied';
  if (decision) return 'decided';
  const statuses = candidates.map(candidate => candidate.status);
  const terminal = statuses.every(status => ['succeeded', 'failed', 'outcome_unknown'].includes(status));
  const succeeded = statuses.filter(status => status === 'succeeded').length;
  if (statuses.every(status => status === 'succeeded')) return 'ready';
  if (terminal) {
    if (statuses.includes('outcome_unknown')) return succeeded ? 'partial_outcome_unknown' : 'outcome_unknown';
    return succeeded ? 'partial_failed' : 'failed';
  }
  if (statuses.some(status => ['starting_renderer', 'running'].includes(status))) return 'running';
  if (succeeded || statuses.includes('failed')) return 'partial';
  return 'queued';
}

export async function previewSetDto(pool, row, { generationResult = getGenerationResult, jobForGeneration = getJobForGeneration } = {}) {
  const set = previewSetBase(row);
  const candidateResult = await pool.request().input('set', sql.UniqueIdentifier, set.id).query(`
    SELECT CandidateId,PreviewSetId,SongId,Slot,GenerationId,CandidateJson,CreatedAt
    FROM dbo.PreviewCandidates WHERE PreviewSetId=@set ORDER BY Slot;`);
  const candidates = [];
  for (const candidateRow of candidateResult.recordset) {
    const saved = JSON.parse(candidateRow.CandidateJson);
    const [result, job] = await Promise.all([
      generationResult(candidateRow.GenerationId),
      jobForGeneration(candidateRow.GenerationId)
    ]);
    const generation = result?.generation || null;
    const takes = result?.takes || [];
    const first = takes[0] || null;
    candidates.push({
      id: candidateRow.CandidateId,
      previewSetId: candidateRow.PreviewSetId,
      slot: candidateRow.Slot,
      generationId: candidateRow.GenerationId,
      status: job?.status === 'outcome_unknown' ? 'outcome_unknown' : generation?.status || 'missing_generation',
      seed: saved.seed,
      mutation: saved.mutation,
      ...(set.scopeKind === 'canonical_occurrence_v1' ? { label: saved.label, compositionSha256: saved.compositionSha256, projection: saved.projection, lyricSelection: saved.lyricSelection, effectiveMusicalConditioningSha256: saved.effectiveMusicalConditioningSha256 } : {}),
      compiledRequest: saved.compiledRequest,
      compiledRequestHash: saved.compiledRequestHash,
      requestHash: saved.requestHash,
      submittedRequestSha256: saved.submittedRequestSha256,
      submittedAbcSha256: saved.submittedAbcSha256 || null,
      submittedSettings: generation?.submittedSettings || saved.submittedSettings,
      effectiveSettings: generation?.effectiveReceipt?.effective_yue2_settings || null,
      receipt: generation?.effectiveReceipt || null,
      outcomeEvidence: generation?.outcomeEvidence || null,
      timing: generation ? {
        wallMs: generation.wallMs,
        audioDurationMs: generation.audioDurationMs,
        rtf: generation.rtf
      } : null,
      failure: generation?.failureCode ? { code: generation.failureCode, message: generation.failureMessage } : null,
      job,
      takes,
      audio: first?.audio || null,
      abc: first?.score || null,
      receiptAsset: first?.receipt || null,
      createdAt: candidateRow.CreatedAt
    });
  }
  let scoreDecision = null;
  if (set.scopeKind === 'canonical_occurrence_v1') {
    const applied = await pool.request().input('song', sql.UniqueIdentifier, set.songId).input('proposal', sql.UniqueIdentifier, set.scope.proposalId)
      .query(`SELECT c.BasePlanRevisionId,c.AppliedPlanRevisionId,r.DocumentJson,p.CurrentRevisionId
              FROM dbo.CoproducerProposals c
              JOIN dbo.PlanRevisions r ON r.PlanId=c.PlanId AND r.PlanRevisionId=c.AppliedPlanRevisionId
              JOIN dbo.SongPlans p ON p.PlanId=c.PlanId AND p.SongId=c.SongId
              WHERE c.SongId=@song AND c.ProposalId=@proposal AND c.Status='applied';`);
    const chosen = applied.recordset[0];
    if (chosen && String(chosen.BasePlanRevisionId).toLowerCase() === String(set.sourcePlanRevisionId).toLowerCase()) {
      const chosenHash = sha256Hex(stableJson(JSON.parse(chosen.DocumentJson).composition));
      const candidate = candidates.find(item => item.compositionSha256 === chosenHash);
      if (candidate) scoreDecision = { status: 'applied', slot: candidate.slot, candidateId: candidate.id, planRevisionId: chosen.AppliedPlanRevisionId, isCurrentRevision: String(chosen.CurrentRevisionId).toLowerCase() === String(chosen.AppliedPlanRevisionId).toLowerCase() };
    }
  }
  return { ...set, status: aggregatePreviewStatus(candidates, set.decision, set.appliedPlanRevisionId), candidates, ...(set.scopeKind === 'canonical_occurrence_v1' ? { scoreDecision } : {}) };
}

async function getPreviewSetFromPool(pool, previewSetId, songId = undefined) {
  const request = pool.request().input('set', sql.UniqueIdentifier, previewSetId);
  if (songId) request.input('song', sql.UniqueIdentifier, songId);
  const result = await request.query(`SELECT * FROM dbo.PreviewSets WHERE PreviewSetId=@set${songId ? ' AND SongId=@song' : ''};`);
  return result.recordset[0] ? previewSetDto(pool, result.recordset[0]) : null;
}

export async function getPreviewSet(previewSetId, songId = undefined) {
  return withDb(pool => getPreviewSetFromPool(pool, previewSetId, songId));
}

export async function findPreviewSetByIdempotencyKey(idempotencyKey, requestHash) {
  return withDb(async pool => {
    const result = await pool.request().input('key', sql.NVarChar(200), idempotencyKey)
      .query('SELECT PreviewSetId,RequestSha256 FROM dbo.PreviewSets WHERE IdempotencyKey=@key;');
    const row = result.recordset[0];
    return row ? { previewSetId: row.PreviewSetId, conflict: hex32(row.RequestSha256) !== requestHash } : null;
  });
}

export async function listPreviewSets(songId, { database = withDb, Sql = sql, readSet = previewSetDto } = {}) {
  return database(async pool => {
    const result = await pool.request().input('song', Sql.UniqueIdentifier, songId)
      .query("SELECT * FROM dbo.PreviewSets WHERE SongId=@song AND ScopeKind='legacy_section' ORDER BY CreatedAt DESC,PreviewSetId DESC;");
    const sets = [];
    for (const row of result.recordset) sets.push(await readSet(pool, row));
    return sets;
  });
}

export async function createPreviewSet({
  songId,
  projectId,
  planId,
  sourcePlanRevisionId,
  input,
  contextSnapshot,
  candidates,
  idempotencyKey,
  requestHash,
  renderer,
  expectedSection
}) {
  const previewSetId = stableUuid(`service-road-preview-set:${idempotencyKey}`);
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const existingProbe = await pool.request()
      .input('key', sql.NVarChar(200), idempotencyKey)
      .query('SELECT PreviewSetId,RequestSha256 FROM dbo.PreviewSets WHERE IdempotencyKey=@key;');
    if (existingProbe.recordset[0]) {
      const row = existingProbe.recordset[0];
      return { reused: true, conflict: hex32(row.RequestSha256) !== requestHash, previewSetId: row.PreviewSetId };
    }
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const current = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query(`${currentRevisionSelect().replace('FROM dbo.SongPlans p', 'FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)')} WHERE p.SongId=@song;`);
      if (!current.recordset.length) {
        const song = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song;');
        await tx.rollback();
        return song.recordset.length ? { missingPlan: true } : { missingSong: true };
      }
      const row = current.recordset[0];
      if (row.PlanId.toLowerCase() !== planId.toLowerCase() || row.PlanRevisionId.toLowerCase() !== sourcePlanRevisionId.toLowerCase()) {
        await tx.commit();
        return { stale: true, currentRevision: planRevisionRow(row) };
      }
      const existing = await new sql.Request(tx)
        .input('key', sql.NVarChar(200), idempotencyKey)
        .query('SELECT PreviewSetId,RequestSha256 FROM dbo.PreviewSets WITH (UPDLOCK,HOLDLOCK) WHERE IdempotencyKey=@key;');
      if (existing.recordset[0]) {
        const existingRow = existing.recordset[0];
        await tx.commit();
        return { reused: true, conflict: hex32(existingRow.RequestSha256) !== requestHash, previewSetId: existingRow.PreviewSetId };
      }
      const sourceDocument = validateSongPlanDocument(JSON.parse(row.DocumentJson));
      const selection = previewSectionFromDocument(sourceDocument, input);
      if (stableJson({ definition: selection.definition, instance: selection.instance }) !== stableJson(expectedSection)) {
        await tx.rollback();
        return { sectionChanged: true };
      }
      const invalidAsset = await validateSongPlanAssetsInTransaction({
        tx,
        songId,
        document: { sectionDefinitions: [selection.definition] }
      });
      if (invalidAsset) {
        await tx.rollback();
        return { invalidPlanAsset: invalidAsset };
      }

      const now = new Date();
      const contextJson = jsonText(contextSnapshot);
      const constraintsJson = jsonText(input.constraints);
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, previewSetId)
        .input('song', sql.UniqueIdentifier, songId)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('revision', sql.UniqueIdentifier, sourcePlanRevisionId)
        .input('definition', sql.UniqueIdentifier, input.sectionDefinitionId)
        .input('instance', sql.UniqueIdentifier, input.sectionInstanceId)
        .input('key', sql.NVarChar(200), idempotencyKey)
        .input('hash', sql.Binary(32), bytes32(requestHash))
        .input('compiler', sql.SmallInt, 1)
        .input('context', sql.NVarChar(sql.MAX), contextJson)
        .input('constraints', sql.NVarChar(sql.MAX), constraintsJson)
        .input('created', sql.DateTime2(3), now)
        .query(`INSERT dbo.PreviewSets(PreviewSetId,SongId,PlanId,SourcePlanRevisionId,SectionDefinitionId,SectionInstanceId,IdempotencyKey,RequestSha256,CompilerVersion,ContextJson,ConstraintsJson,CreatedAt)
                VALUES(@id,@song,@plan,@revision,@definition,@instance,@key,@hash,@compiler,@context,@constraints,@created);`);

      const rendererConfigurationId = await ensureRendererConfiguration(tx, renderer);
      const persisted = [];
      for (const [index, candidate] of candidates.entries()) {
        const generationInput = {
          projectId,
          songId,
          idempotencyKey: candidate.idempotencyKey,
          requestHash: candidate.requestHash
        };
        const generation = await insertQueuedGeneration(tx, {
          input: generationInput,
          generationId: candidate.generationId,
          requestJson: candidate.request,
          submittedSettings: candidate.submittedSettings,
          rendererConfigurationId,
          submittedRequestSha256: candidate.submittedRequestSha256,
          submittedAbcSha256: candidate.submittedAbcSha256,
          submittedAt: now,
          queuedAt: new Date(now.getTime() + index)
        });
        const candidateId = stableUuid(`${previewSetId}:candidate:${candidate.slot}`);
        const candidateJson = {
          seed: candidate.seed,
          mutation: candidate.mutation,
          compiledRequest: candidate.request,
          compiledRequestHash: candidate.compiledRequestHash,
          requestHash: candidate.requestHash,
          submittedRequestSha256: candidate.submittedRequestSha256,
          submittedAbcSha256: candidate.submittedAbcSha256,
          submittedSettings: candidate.submittedSettings
        };
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, candidateId)
          .input('set', sql.UniqueIdentifier, previewSetId)
          .input('song', sql.UniqueIdentifier, songId)
          .input('slot', sql.Char(1), candidate.slot)
          .input('generation', sql.UniqueIdentifier, generation.id)
          .input('candidate', sql.NVarChar(sql.MAX), jsonText(candidateJson))
          .input('created', sql.DateTime2(3), now)
          .query('INSERT dbo.PreviewCandidates(CandidateId,PreviewSetId,SongId,Slot,GenerationId,CandidateJson,CreatedAt) VALUES(@id,@set,@song,@slot,@generation,@candidate,@created);');
        persisted.push(generation);
      }
      await tx.commit();
      return { reused: false, previewSetId, generations: persisted };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function savePreviewDecision(previewSetId, decision) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const setResult = await new sql.Request(tx)
        .input('set', sql.UniqueIdentifier, previewSetId)
        .query('SELECT * FROM dbo.PreviewSets WITH (UPDLOCK,HOLDLOCK) WHERE PreviewSetId=@set;');
      const row = setResult.recordset[0];
      if (!row) { await tx.rollback(); return { notFound: true }; }
      if (row.AppliedPlanRevisionId) { await tx.commit(); return { alreadyApplied: row.AppliedPlanRevisionId }; }
      if (decision.closestCandidateId) {
        const selected = await new sql.Request(tx)
          .input('set', sql.UniqueIdentifier, previewSetId)
          .input('candidate', sql.UniqueIdentifier, decision.closestCandidateId)
          .query(`SELECT g.Status,j.Status AS JobStatus FROM dbo.PreviewCandidates c
                  JOIN dbo.Generations g ON g.GenerationId=c.GenerationId
                  JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId
                  WHERE c.PreviewSetId=@set AND c.CandidateId=@candidate;`);
        if (!selected.recordset.length) { await tx.rollback(); return { invalidCandidate: 'not_in_preview_set' }; }
        if (selected.recordset[0].Status !== 'succeeded' || selected.recordset[0].JobStatus === 'outcome_unknown') { await tx.rollback(); return { invalidCandidate: 'candidate_not_ready' }; }
      }
      const states = await new sql.Request(tx)
        .input('set', sql.UniqueIdentifier, previewSetId)
        .query(`SELECT CASE WHEN j.Status='outcome_unknown' THEN 'outcome_unknown' ELSE g.Status END AS Status
                FROM dbo.PreviewCandidates c
                JOIN dbo.Generations g ON g.GenerationId=c.GenerationId
                JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId
                WHERE c.PreviewSetId=@set;`);
      if (states.recordset.length !== 3 || states.recordset.some(item => !['succeeded', 'failed', 'outcome_unknown'].includes(item.Status))) {
        await tx.rollback();
        return { previewPending: true };
      }
      const now = new Date();
      await new sql.Request(tx)
        .input('set', sql.UniqueIdentifier, previewSetId)
        .input('decision', sql.NVarChar(sql.MAX), jsonText(decision))
        .input('now', sql.DateTime2(3), now)
        .query('UPDATE dbo.PreviewSets SET DecisionJson=@decision,DecisionAt=@now WHERE PreviewSetId=@set;');
      await tx.commit();
      return { saved: true };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function applyPreviewDecision({ previewSetId, baseRevisionId, useCandidateAbcAsSectionDraft = false }) {
  return withDb(async pool => {
    const identity = await pool.request()
      .input('set', sql.UniqueIdentifier, previewSetId)
      .query('SELECT SongId FROM dbo.PreviewSets WHERE PreviewSetId=@set;');
    const songId = identity.recordset[0]?.SongId;
    if (!songId) return { notFound: true };
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const currentResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query(`${currentRevisionSelect().replace('FROM dbo.SongPlans p', 'FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)')} WHERE p.SongId=@song;`);
      if (!currentResult.recordset.length) { await tx.rollback(); return { missingPlan: true }; }
      const currentRow = currentResult.recordset[0];
      const current = planRevisionRow(currentRow);

      const setResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('set', sql.UniqueIdentifier, previewSetId)
        .query('SELECT * FROM dbo.PreviewSets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND PreviewSetId=@set;');
      const setRow = setResult.recordset[0];
      if (!setRow) { await tx.rollback(); return { notFound: true }; }
      if (setRow.ScopeKind === 'canonical_occurrence_v1') { await tx.rollback(); return { canonicalScoreApplyRequired: true }; }
      if (setRow.AppliedPlanRevisionId) {
        const applied = await new sql.Request(tx)
          .input('revision', sql.UniqueIdentifier, setRow.AppliedPlanRevisionId)
          .query('SELECT * FROM dbo.PlanRevisions WHERE PlanRevisionId=@revision;');
        await tx.commit();
        return {
          alreadyApplied: true,
          revision: planRevisionRow(applied.recordset[0]),
          usedCandidateAbcAsSectionDraft: Boolean(setRow.AppliedCandidateAbcAsSectionDraft)
        };
      }
      if (!setRow.DecisionJson) { await tx.rollback(); return { missingDecision: true }; }
      if (!previewApplyBaseMatches({
        sourcePlanRevisionId: setRow.SourcePlanRevisionId,
        baseRevisionId,
        currentRevisionId: current.id
      })) {
        await tx.commit();
        return { stale: true, currentRevision: current };
      }
      const savedContext = JSON.parse(setRow.ContextJson);
      const inputForSection = {
        sectionDefinitionId: setRow.SectionDefinitionId,
        sectionInstanceId: setRow.SectionInstanceId,
        context: savedContext.requestContext
      };
      const currentDocument = validateSongPlanDocument(current.document);
      const definition = currentDocument.sectionDefinitions.find(item => item.id.toLowerCase() === inputForSection.sectionDefinitionId.toLowerCase());
      if (!definition) { await tx.rollback(); return { sectionChanged: true }; }
      const instance = inputForSection.sectionInstanceId
        ? currentDocument.sectionInstances.find(item => item.id.toLowerCase() === inputForSection.sectionInstanceId.toLowerCase())
        : null;
      if (inputForSection.sectionInstanceId && (!instance || instance.sectionDefinitionId.toLowerCase() !== definition.id.toLowerCase())) {
        await tx.rollback();
        return { sectionChanged: true };
      }
      if (!previewSectionMatchesSnapshot(definition, instance, savedContext.sectionSnapshot)) {
        await tx.rollback();
        return { sectionChanged: true };
      }

      const decision = JSON.parse(setRow.DecisionJson);
      let scoreAssetId = null;
      if (useCandidateAbcAsSectionDraft) {
        if (!decision.closestCandidateId) { await tx.rollback(); return { candidateAbcUnavailable: true }; }
        const selected = await new sql.Request(tx)
          .input('set', sql.UniqueIdentifier, previewSetId)
          .input('candidate', sql.UniqueIdentifier, decision.closestCandidateId)
          .query(`SELECT g.Status,t.ScoreAssetId,a.ContentType
                  FROM dbo.PreviewCandidates c
                  JOIN dbo.Generations g ON g.GenerationId=c.GenerationId
                  JOIN dbo.Takes t ON t.GenerationId=g.GenerationId
                  JOIN dbo.Assets a ON a.AssetId=t.ScoreAssetId
                  WHERE c.PreviewSetId=@set AND c.CandidateId=@candidate;`);
        const score = selected.recordset.find(item => item.ScoreAssetId);
        if (!score || score.Status !== 'succeeded' || !String(score.ContentType || '').toLowerCase().startsWith('text/x-abc')) {
          await tx.rollback();
          return { candidateAbcUnavailable: true };
        }
        scoreAssetId = score.ScoreAssetId;
      }

      const document = appendPreviewDirection(currentDocument, {
        baseRevisionId:current.id,
        previewSetId,
        sourcePlanRevisionId: setRow.SourcePlanRevisionId,
        sectionDefinitionId: setRow.SectionDefinitionId,
        sectionInstanceId: setRow.SectionInstanceId,
        candidateId: decision.closestCandidateId,
        decision
      });
      if (scoreAssetId) {
        const definitionIndex = document.sectionDefinitions.findIndex(item => item.id.toLowerCase() === setRow.SectionDefinitionId.toLowerCase());
        document.sectionDefinitions[definitionIndex].abc = { state: 'draft', assetId: scoreAssetId };
      }
      if(currentDocument.rootDependencies)document.rootDependencies=rebindSongRootDependencies(currentDocument,document);
      validateSongPlanDocument(document);
      assertSongRevisionPreservation(currentDocument, document);
      await assertSongPlanProductionArchiveInTransaction({tx,Sql:sql,songId:setRow.SongId,currentPlan:{songPlanId:setRow.PlanId,currentRevision:current},document});
      const invalidAsset = await validateSongPlanAssetsInTransaction({
        tx,
        songId: setRow.SongId,
        document
      });
      if (invalidAsset) { await tx.rollback(); return { invalidPlanAsset: invalidAsset }; }
      const invalidContext = await validateSongPlanContextReferencesInTransaction({ tx, songId: setRow.SongId, document });
      if (invalidContext) { await tx.rollback(); return { invalidPlanContext: invalidContext }; }

      const revisionId = newId();
      const revisionCount = await new sql.Request(tx)
        .input('plan', sql.UniqueIdentifier, setRow.PlanId)
        .query('SELECT ISNULL(MAX(VersionNumber),0)+1 AS VersionNumber FROM dbo.PlanRevisions WITH (UPDLOCK,HOLDLOCK) WHERE PlanId=@plan;');
      const version = Number(revisionCount.recordset[0].VersionNumber);
      const now = new Date();
      const summary = `Apply Preview ${decision.closestCandidateId ? 'candidate direction' : 'None direction'}`;
      await new sql.Request(tx)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('plan', sql.UniqueIdentifier, setRow.PlanId)
        .input('version', sql.Int, version)
        .input('parent', sql.UniqueIdentifier, current.id)
        .input('schemaVersion', sql.SmallInt, document.schemaVersion)
        .input('document', sql.NVarChar(sql.MAX), stableJson(document))
        .input('origin', sql.NVarChar(32), 'user_edit')
        .input('summary', sql.NVarChar(1000), summary)
        .input('now', sql.DateTime2(3), now)
        .query(`INSERT dbo.PlanRevisions(PlanRevisionId,PlanId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt)
                VALUES(@revision,@plan,@version,@parent,@schemaVersion,@document,@origin,@summary,NULL,@now);`);
      await new sql.Request(tx)
        .input('plan', sql.UniqueIdentifier, setRow.PlanId)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('now', sql.DateTime2(3), now)
        .query('UPDATE dbo.SongPlans SET CurrentRevisionId=@revision,UpdatedAt=@now WHERE PlanId=@plan;');
      await new sql.Request(tx)
        .input('set', sql.UniqueIdentifier, previewSetId)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('abcDraft', sql.Bit, Boolean(scoreAssetId))
        .query('UPDATE dbo.PreviewSets SET AppliedPlanRevisionId=@revision,AppliedCandidateAbcAsSectionDraft=@abcDraft WHERE PreviewSetId=@set;');
      await tx.commit();
      return {
        revision: {
          id: revisionId,
          songPlanId: setRow.PlanId,
          revisionNumber: version,
          parentRevisionId: current.id,
          schemaVersion: document.schemaVersion,
          document,
          origin: 'user_edit',
          summary,
          restoreFromRevisionId: null,
          createdAt: now
        },
        usedCandidateAbcAsSectionDraft: Boolean(scoreAssetId)
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function listCanonicalPreviewSets(songId, { database = withDb, Sql = sql, readSet = previewSetDto } = {}) {
  return database(async pool => {
    const result = await pool.request().input('song', Sql.UniqueIdentifier, songId)
      .query("SELECT * FROM dbo.PreviewSets WHERE SongId=@song AND ScopeKind='canonical_occurrence_v1' ORDER BY CreatedAt DESC,PreviewSetId DESC;");
    const sets = [];
    for (const row of result.recordset) sets.push(await readSet(pool, row));
    return sets;
  });
}

/** Same-Song, same-revision atomic admission. A preflight is only reviewed evidence;
 * the exact saved source is loaded and compiled again while its revision is locked.
 * Dependencies are injectable for offline transaction tests, never request-selected. */
export async function createCanonicalPreviewSet({ songId, input: rawInput, preparationSha256, idempotencyKey, requestHash, renderer }, {
  database = withDb, Sql = sql, settings = config,
  ensureRenderer = ensureRendererConfiguration, insertGeneration = insertQueuedGeneration,
  now = () => new Date()
} = {}) {
  songId = requireUuid(songId, 'songId');
  const input = validateCanonicalPreviewInput(rawInput);
  const previewSetId = stableUuid(`service-road-preview-set:${idempotencyKey}`);
  if (!/^[a-f0-9]{64}$/.test(preparationSha256 ?? '')) throw new HttpError(400, 'invalid_canonical_preview', 'A reviewed preparationSha256 is required.');
  const expectedRequestHash = sha256Hex(stableJson({ compilerVersion: 2, songId, input, preparationSha256 }));
  if (requestHash !== expectedRequestHash) throw new HttpError(400, 'invalid_canonical_preview', 'The canonical admission request hash is inconsistent.');
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 200 || idempotencyKey.trim() !== idempotencyKey) throw new HttpError(400, 'invalid_request', 'Idempotency-Key must contain 8 to 200 characters.');
  return database(async pool => {
    const prior = await pool.request().input('key', Sql.NVarChar(200), idempotencyKey)
      .query('SELECT PreviewSetId,RequestSha256 FROM dbo.PreviewSets WHERE IdempotencyKey=@key;');
    const reuse = row => ({ reused: true, conflict: hex32(row.RequestSha256) !== requestHash, previewSetId: row.PreviewSetId });
    if (prior.recordset[0]) return reuse(prior.recordset[0]);
    assertProviderDispatchEnabled(settings);
    const tx = new Sql.Transaction(pool);
    await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      // Match canonical Apply lock order: SongPlan, then proposal. Idempotency is
      // rechecked under that lock BEFORE rejecting a changed current revision.
      const current = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId)
        .query(`${currentRevisionSelect().replace('SELECT p.PlanId', 'SELECT s.ProjectId,p.PlanId').replace('FROM dbo.SongPlans p', 'FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)').replace('JOIN dbo.PlanRevisions', 'JOIN dbo.Songs s ON s.SongId=p.SongId JOIN dbo.PlanRevisions')} WHERE p.SongId=@song;`);
      const existing = await new Sql.Request(tx).input('key', Sql.NVarChar(200), idempotencyKey)
        .query('SELECT PreviewSetId,RequestSha256 FROM dbo.PreviewSets WITH (UPDLOCK,HOLDLOCK) WHERE IdempotencyKey=@key;');
      if (existing.recordset[0]) { await tx.commit(); return reuse(existing.recordset[0]); }
      const row = current.recordset[0];
      if (!row) {
        const song = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song;');
        await tx.rollback(); return song.recordset.length ? { missingPlan: true } : { missingSong: true };
      }
      if (String(row.PlanRevisionId).toLowerCase() !== input.planRevisionId) { await tx.rollback(); return { stale: true, currentRevision: planRevisionRow(row) }; }
      const proposalResult = await new Sql.Request(tx)
        .input('song', Sql.UniqueIdentifier, songId).input('plan', Sql.UniqueIdentifier, row.PlanId).input('proposal', Sql.UniqueIdentifier, input.proposalId)
        .query(`SELECT ProposalId,SongId,PlanId,BasePlanRevisionId,Status,BeforeDocumentJson,AfterDocumentJson,OperationsJson
                FROM dbo.CoproducerProposals WITH (UPDLOCK,HOLDLOCK)
                WHERE ProposalId=@proposal AND SongId=@song AND PlanId=@plan;`);
      const proposal = proposalResult.recordset[0];
      if (!proposal) { await tx.rollback(); return { missingProposal: true }; }
      const source = { songId: row.SongId, projectId: row.ProjectId, planId: row.PlanId, currentRevision: planRevisionRow(row), proposal: {
        id: proposal.ProposalId, songId: proposal.SongId, baseRevisionId: proposal.BasePlanRevisionId, status: proposal.Status,
        beforeDocument: JSON.parse(proposal.BeforeDocumentJson), afterDocument: JSON.parse(proposal.AfterDocumentJson), operations: JSON.parse(proposal.OperationsJson)
      } };
      const preparation = compileCanonicalPreview({ source, input, modelId: renderer.modelId });
      if (preparation.status !== 'prepared_with_losses') throw new HttpError(409, 'canonical_preview_blocked', 'The selected saved alternatives cannot be represented as a distinct native A/B/C audition.', { preparation });
      if (preparation.reportSha256 !== preparationSha256) throw new HttpError(409, 'canonical_preview_preparation_changed', 'The exact preview preparation changed. Review the current losses and requests before generating.', { preparation });
      const scope = { version: 1, kind: 'canonical_occurrence_v1', intent: input.intent, ...structuredClone(preparation.receipt.selection), reviewSelectionSha256: preparation.receipt.reviewSelectionSha256, preparationSha256 };
      const candidates = bindCanonicalPreviewCandidates({ preparation, previewSetId, modelId: renderer.modelId });
      const timestamp = now();
      const preparationEvidence = { receipt: preparation.receipt, losses: preparation.losses, validation: preparation.validation, reportSha256: preparation.reportSha256, productionReady: false };
      await new Sql.Request(tx)
        .input('id', Sql.UniqueIdentifier, previewSetId).input('song', Sql.UniqueIdentifier, songId)
        .input('plan', Sql.UniqueIdentifier, row.PlanId).input('revision', Sql.UniqueIdentifier, row.PlanRevisionId)
        .input('key', Sql.NVarChar(200), idempotencyKey).input('hash', Sql.Binary(32), bytes32(requestHash))
        .input('scope', Sql.NVarChar(Sql.MAX), jsonText(scope))
        .input('context', Sql.NVarChar(Sql.MAX), jsonText({ input, preparationEvidence }))
        .input('constraints', Sql.NVarChar(Sql.MAX), jsonText({ intent: input.intent, outputContract: preparation.receipt.outputContract }))
        .input('created', Sql.DateTime2(3), timestamp)
        .query(`INSERT dbo.PreviewSets(PreviewSetId,SongId,PlanId,SourcePlanRevisionId,SectionDefinitionId,SectionInstanceId,IdempotencyKey,RequestSha256,CompilerVersion,ScopeKind,ScopeJson,ContextJson,ConstraintsJson,CreatedAt)
                VALUES(@id,@song,@plan,@revision,NULL,NULL,@key,@hash,2,'canonical_occurrence_v1',@scope,@context,@constraints,@created);`);
      const rendererConfigurationId = await ensureRenderer(tx, renderer), generations = [];
      for (const [index, candidate] of candidates.entries()) {
        const generation = await insertGeneration(tx, {
          input: { projectId: source.projectId, songId, idempotencyKey: candidate.idempotencyKey, requestHash: candidate.requestHash },
          generationId: candidate.generationId, requestJson: candidate.request, submittedSettings: candidate.submittedSettings,
          rendererConfigurationId, submittedRequestSha256: candidate.submittedRequestSha256, submittedAbcSha256: candidate.submittedAbcSha256,
          submittedAt: timestamp, queuedAt: new Date(timestamp.getTime() + index)
        });
        const candidateId = stableUuid(`${previewSetId}:candidate:${candidate.slot}`);
        const saved = { ...candidate, compiledRequest: candidate.request };
        await new Sql.Request(tx)
          .input('id', Sql.UniqueIdentifier, candidateId).input('set', Sql.UniqueIdentifier, previewSetId).input('song', Sql.UniqueIdentifier, songId)
          .input('slot', Sql.Char(1), candidate.slot).input('generation', Sql.UniqueIdentifier, generation.id)
          .input('candidate', Sql.NVarChar(Sql.MAX), jsonText(saved)).input('created', Sql.DateTime2(3), timestamp)
          .query('INSERT dbo.PreviewCandidates(CandidateId,PreviewSetId,SongId,Slot,GenerationId,CandidateJson,CreatedAt) VALUES(@id,@set,@song,@slot,@generation,@candidate,@created);');
        generations.push(generation);
      }
      await tx.commit();
      return { reused: false, previewSetId, generations };
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  });
}
