import {assertProductionSourceAssetsInTransaction} from './production-source-assets.mjs';
import {assertProductionCompilationCurrent} from './production-compiler.mjs';
import {stableJson,sha256Hex} from './domain.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { withDb, sql } from './sql.mjs';
import { newId } from './domain.mjs';
import { canonicalManifestJson, evaluationSchema } from './commit.mjs';
import { HttpError } from './domain.mjs';
import { ensureRendererConfiguration, getGenerationResult, insertQueuedGeneration, takeSourceSections } from './repository.mjs';
import { validateSongPlanAssetsInTransaction, validateSongPlanContextReferencesInTransaction } from './song-plan-repository.mjs';

const jsonText = value => canonicalManifestJson(value ?? {});
const bytes32 = hex => Buffer.from(hex, 'hex');
const hex32 = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value || '');
const sameUuid = (left, right) => String(left || '').toLowerCase() === String(right || '').toLowerCase();

export function commitAdmissionTimes(manifestCreatedAt, admittedAt = new Date()) {
  return {
    manifestCreatedAt: new Date(manifestCreatedAt),
    commitCreatedAt: admittedAt,
    generationSubmittedAt: admittedAt,
    jobQueuedAt: admittedAt
  };
}

export function takeReviewSource(row) {
  if (!row?.CommitId || !row?.ManifestJson) return { commitId: row?.CommitId || null, sourcePlanRevisionId: null, sourcePlanRevisionNumber: null, manifestSha256: null, sections: [] };
  const manifest = typeof row.ManifestJson === 'string' ? JSON.parse(row.ManifestJson) : row.ManifestJson;
  const snapshot = manifest.planSnapshot || {};
  const compositionSchemaVersion = snapshot.composition?.schemaVersion || 1;
  const sections = takeSourceSections(snapshot);
  return {
    commitId: row.CommitId,
    compositionSchemaVersion,
    sourcePlanRevisionId: row.PlanRevisionId || manifest.planRevisionId || null,
    sourcePlanRevisionNumber: manifest.planRevisionNumber ?? null,
    manifestSha256: hex32(row.ManifestSha256),
    sections
  };
}

// This check is repeated inside the transaction against the Take's immutable
// Commit snapshot, independently of the earlier route-level membership check.
export function bindTakeReviewSections(source, sections) {
  const normalize = value => source.compositionSchemaVersion === 3 ? String(value) : String(value).toLowerCase();
  const instances = new Map(source.sections.map(section => [normalize(section.sectionInstanceId), section]));
  const seen = new Set();
  return sections.map(section => {
    const sectionInstanceId = normalize(section.sectionInstanceId);
    const metadata = instances.get(sectionInstanceId);
    if (!metadata || seen.has(sectionInstanceId)) throw new HttpError(400, 'invalid_evaluation', `sectionInstanceId ${section.sectionInstanceId} is duplicated or does not belong to this Take's source PlanSnapshot.`);
    seen.add(sectionInstanceId);
    return { ...section, sectionInstanceId, name: metadata.name, sectionDefinitionId: metadata.sectionDefinitionId };
  });
}

function commitRow(row) {
  if (!row) return null;
  const manifest = JSON.parse(row.ManifestJson);
  return {
    id: row.CommitId,
    generationId: manifest.generationId,
    songId: row.SongId,
    planId: row.PlanId,
    planRevisionId: row.PlanRevisionId,
    revisionNumber: manifest.planRevisionNumber,
    idempotencyKey: row.IdempotencyKey,
    manifestSha256: hex32(row.ManifestSha256),
    manifest,
    createdAt: row.CreatedAt
  };
}

function generationSummary(row) {
  if (!row?.GenerationId) return null;
  return {
    id: row.GenerationId,
    status: row.GenerationStatus,
    requestHash: hex32(row.RequestSha256),
    submittedRequestHash: hex32(row.SubmittedRequestSha256),
    submittedAt: row.SubmittedAt,
    startedAt: row.StartedAt,
    completedAt: row.CompletedAt,
    wallMs: row.WallMs == null ? null : Number(row.WallMs),
    audioDurationMs: row.AudioDurationMs == null ? null : Number(row.AudioDurationMs),
    rtf: row.Rtf == null ? null : Number(row.Rtf),
    failureCode: row.FailureCode,
    failureMessage: row.FailureMessage
  };
}

const generationJoin = `
  SELECT c.*,g.GenerationId,g.Status AS GenerationStatus,g.RequestSha256,g.SubmittedRequestSha256,
         g.SubmittedAt,g.StartedAt,g.CompletedAt,g.WallMs,g.AudioDurationMs,g.Rtf,g.FailureCode,g.FailureMessage,
         j.JobId,j.Status AS JobStatus,j.AttemptCount,j.QueuedAt,j.StartedAt AS JobStartedAt,j.CompletedAt AS JobCompletedAt,j.LastError
  FROM dbo.CommitManifests c
  JOIN dbo.Generations g ON g.CommitId=c.CommitId AND g.SongId=c.SongId
  LEFT JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId`;

function commitDto(row) {
  return {
    commit: commitRow(row),
    generation: generationSummary(row),
    job: row.JobId ? {
      id: row.JobId,
      generationId: row.GenerationId,
      status: row.JobStatus,
      attemptCount: Number(row.AttemptCount),
      queuedAt: row.QueuedAt,
      startedAt: row.JobStartedAt,
      completedAt: row.JobCompletedAt,
      lastError: row.LastError
    } : null
  };
}

export async function findSongCommitByIdempotencyKey(idempotencyKey) {
  return withDb(async pool => {
    const result = await pool.request().input('key', sql.NVarChar(200), idempotencyKey)
      .query('SELECT CommitId,SongId,ManifestSha256,ManifestJson FROM dbo.CommitManifests WHERE IdempotencyKey=@key;');
    const row = result.recordset[0];
    if (!row) return null;
    const manifest = JSON.parse(row.ManifestJson);
    return { id: row.CommitId, songId: row.SongId, manifestSha256: hex32(row.ManifestSha256), generationId: manifest.generationId };
  });
}

export async function createSongCommit({
  songId,
  planId,
  planRevisionId,
  input,
  generationId,
  commitId,
  manifest,
  manifestSha256,
  renderer,
  submittedSettings,
  submittedRequestSha256,
  submittedAbcSha256
}) {
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(tx)
        .input('key', sql.NVarChar(200), input.idempotencyKey)
        .query('SELECT CommitId,SongId,ManifestSha256,ManifestJson FROM dbo.CommitManifests WITH (UPDLOCK,HOLDLOCK) WHERE IdempotencyKey=@key;');
      if (existing.recordset[0]) {
        const row = existing.recordset[0];
        const existingManifest = JSON.parse(row.ManifestJson);
        await tx.commit();
        return sameUuid(row.CommitId, commitId)
          && sameUuid(row.SongId, songId)
          && hex32(row.ManifestSha256) === manifestSha256
          && sameUuid(existingManifest.generationId, generationId)
          ? { reused: true, commitId: row.CommitId, generationId: existingManifest.generationId }
          : { conflict: true };
      }

      const existingCommit = await new sql.Request(tx)
        .input('commit', sql.UniqueIdentifier, commitId)
        .query('SELECT IdempotencyKey,SongId,ManifestSha256,ManifestJson FROM dbo.CommitManifests WITH (UPDLOCK,HOLDLOCK) WHERE CommitId=@commit;');
      if (existingCommit.recordset.length) {
        const row = existingCommit.recordset[0];
        await tx.commit();
        const existingManifest = JSON.parse(row.ManifestJson);
        return row.IdempotencyKey === input.idempotencyKey
          && sameUuid(row.SongId, songId)
          && hex32(row.ManifestSha256) === manifestSha256
          && sameUuid(existingManifest.generationId, generationId)
          ? { reused: true, commitId, generationId }
          : { conflict: true };
      }

      const generationCollision = await new sql.Request(tx)
        .input('generation', sql.UniqueIdentifier, generationId)
        .input('key', sql.NVarChar(200), input.idempotencyKey)
        .query(`SELECT GenerationId,IdempotencyKey,CommitId FROM dbo.Generations WITH (UPDLOCK,HOLDLOCK)
                WHERE GenerationId=@generation OR IdempotencyKey=@key;`);
      if (generationCollision.recordset.length) {
        await tx.rollback();
        return { conflict: true };
      }

      const currentPlan = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .query(`SELECT p.PlanId,p.CurrentRevisionId,r.VersionNumber,r.DocumentJson,r.ParentRevisionId
                FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.PlanRevisions r ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId
                WHERE p.SongId=@song AND p.PlanId=@plan;`);
      if (!currentPlan.recordset.length) {
        const song = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song;');
        await tx.rollback();
        return song.recordset.length ? { missingPlan: true } : { missingSong: true };
      }
      const planRow = currentPlan.recordset[0];
      if (String(planRow.CurrentRevisionId).toLowerCase() !== planRevisionId.toLowerCase()) {
        await tx.commit();
        return { stale: true, currentRevisionId: planRow.CurrentRevisionId };
      }
      const document = JSON.parse(planRow.DocumentJson);
      if (document.production) {
        const rows = await new sql.Request(tx).input('song',sql.UniqueIdentifier,songId).query('SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK) WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;');
        const references=rows.recordset.map(row=>({...JSON.parse(row.SnapshotJson),id:row.ReferenceId.toLowerCase(),contentHash:row.ContentHash,createdAt:row.CreatedAt}));
        await assertProductionSourceAssetsInTransaction({tx,Sql:sql,songId,references});
        let planReview=null;
        if(manifest.productionCompilation?.binding?.planReviewId){
          const reviewRows=await new sql.Request(tx).input('song',sql.UniqueIdentifier,songId).input('review',sql.UniqueIdentifier,manifest.productionCompilation.binding.planReviewId).query('SELECT ReviewId,SongId,PlanRevisionId,PlanSha256,ReferenceSetSha256 FROM dbo.MusicalPlanReviews WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ReviewId=@review;');
          const review=reviewRows.recordset[0];if(review)planReview={id:review.ReviewId.toLowerCase(),songId:review.SongId.toLowerCase(),planRevisionId:review.PlanRevisionId.toLowerCase(),planSha256:review.PlanSha256,referenceSetSha256:review.ReferenceSetSha256};
        }
        assertProductionCompilationCurrent({compilation:manifest.productionCompilation,
          source:{songId,projectId:input.projectId,baseRevisionId:planRevisionId,reviewedBaseRevisionId:planRow.ParentRevisionId?.toLowerCase(),planReview,document,references},runtime:renderer});
        if(manifest.productionCompilation.status!=='executable'||stableJson(manifest.planSnapshot)!==stableJson(document)
          ||manifest.productionCompilation.exactEffectiveInputHash!==sha256Hex(JSON.stringify(manifest.rendererRequest))
          ||manifest.productionCompilation.submittedRequestHash!==submittedRequestSha256)
          throw new HttpError(409,'production_compilation_changed','Production admission no longer matches the exact saved plan and renderer request.');
      } else if (manifest.productionCompilation) throw new HttpError(409,'production_compilation_stale','The current Song no longer contains this production decision.');
      const invalidPlanAsset = await validateSongPlanAssetsInTransaction({ tx, songId, document });
      if (invalidPlanAsset) {
        await tx.rollback();
        return { invalidPlanAsset };
      }
      const invalidPlanContext = await validateSongPlanContextReferencesInTransaction({ tx, songId, document });
      if (invalidPlanContext) {
        await tx.rollback();
        return { invalidPlanContext };
      }
      const ownership = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('project', sql.UniqueIdentifier, input.projectId)
        .query('SELECT 1 AS found FROM dbo.Songs WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND ProjectId=@project;');
      if (!ownership.recordset.length) {
        await tx.rollback();
        return { missingSong: true };
      }

      const rendererConfigurationId = await ensureRendererConfiguration(tx, renderer);
      // Admission time is assigned by the server after all validation and locking.
      // The manifest timestamp records the earlier client/preflight snapshot time.
      const times = commitAdmissionTimes(manifest.createdAt);
      await new sql.Request(tx)
        .input('commit', sql.UniqueIdentifier, commitId)
        .input('song', sql.UniqueIdentifier, songId)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .input('key', sql.NVarChar(200), input.idempotencyKey)
        .input('hash', sql.Binary(32), bytes32(manifestSha256))
        .input('manifest', sql.NVarChar(sql.MAX), jsonText(manifest))
        .input('created', sql.DateTime2(3), times.commitCreatedAt)
        .query(`INSERT dbo.CommitManifests(CommitId,SongId,PlanId,PlanRevisionId,IdempotencyKey,ManifestSha256,ManifestJson,CreatedAt)
                VALUES(@commit,@song,@plan,@revision,@key,@hash,@manifest,@created);`);
      const generation = await insertQueuedGeneration(tx, {
        input,
        generationId,
        requestJson: input.request,
        submittedSettings,
        rendererConfigurationId,
        commitId,
        submittedRequestSha256,
        submittedAbcSha256,
        submittedAt: times.generationSubmittedAt,
        queuedAt: times.jobQueuedAt
      });
      await tx.commit();
      return { reused: false, commitId, generationId, generation: { ...generation, commitId } };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function listSongCommits(songId) {
  return withDb(async pool => {
    const result = await pool.request().input('song', sql.UniqueIdentifier, songId)
      .query(`${generationJoin} WHERE c.SongId=@song ORDER BY c.CreatedAt DESC,c.CommitId DESC;`);
    return result.recordset.map(row => {
      const saved = commitDto(row);
      return {
        ...saved.commit,
        status: saved.generation?.status || 'unknown',
        generation: saved.generation,
        job: saved.job
      };
    });
  });
}

export async function getSongCommit(commitId) {
  return withDb(async pool => {
    const result = await pool.request().input('commit', sql.UniqueIdentifier, commitId)
      .query(`${generationJoin} WHERE c.CommitId=@commit;`);
    return result.recordset[0] ? commitDto(result.recordset[0]) : null;
  });
}

export async function getSongCommitResult(commitId) {
  const saved = await getSongCommit(commitId);
  if (!saved) return null;
  const result = await getGenerationResult(saved.generation.id);
  return { ...saved, result };
}

export async function getTakeReviewSource(takeId) {
  return withDb(async pool => {
    const result = await pool.request().input('take', sql.UniqueIdentifier, takeId)
      .query(`SELECT t.TakeId,g.CommitId,c.PlanRevisionId,c.ManifestSha256,c.ManifestJson
              FROM dbo.Takes t JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
              LEFT JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=g.SongId
              WHERE t.TakeId=@take;`);
    return result.recordset[0] ? { takeId: result.recordset[0].TakeId, ...takeReviewSource(result.recordset[0]) } : null;
  });
}

export async function saveTakeEvaluation({ takeId, rating, worked, needsWork, note, sections, evaluator = 'service-road-workstation' }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const takeResult = await new sql.Request(tx)
        .input('take', sql.UniqueIdentifier, takeId)
        .query(`SELECT t.TakeId,g.CommitId,c.PlanRevisionId,c.ManifestSha256,c.ManifestJson
                FROM dbo.Takes t WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
                LEFT JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=g.SongId
                WHERE t.TakeId=@take;`);
      const take = takeResult.recordset[0];
      if (!take) { await tx.rollback(); return null; }
      const source = takeReviewSource(take);
      const { sections: _sourceSections, ...sourceLineage } = source;
      if (sections) sections = bindTakeReviewSections(source, sections);
      const evaluation = { ...(rating !== undefined ? { rating } : {}), ...(worked !== undefined ? { worked } : {}), ...(needsWork !== undefined ? { needsWork } : {}), ...(note !== undefined ? { note } : {}), ...(sections !== undefined ? { sections } : {}) };
      const previous = await new sql.Request(tx)
        .input('take', sql.UniqueIdentifier, takeId)
        .input('evaluator', sql.NVarChar(120), evaluator)
        .query(`SELECT TOP (1) EvaluationId FROM dbo.Evaluations WITH (UPDLOCK,HOLDLOCK)
                WHERE TakeId=@take AND Evaluator=@evaluator ORDER BY CreatedAt DESC,EvaluationId DESC;`);
      const now = new Date();
      const score = rating == null ? null : rating === 'keep' ? 1 : rating === 'maybe' ? 0.5 : 0;
      let evaluationId = previous.recordset[0]?.EvaluationId;
      if (evaluationId) {
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, evaluationId)
          .input('rating', sql.Decimal(7, 4), score)
          .input('json', sql.NVarChar(sql.MAX), jsonText(evaluation))
          .input('created', sql.DateTime2(3), now)
          .query('UPDATE dbo.Evaluations SET Rating=@rating,EvaluationJson=@json,CreatedAt=@created WHERE EvaluationId=@id;');
      } else {
        evaluationId = newId();
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, evaluationId)
          .input('take', sql.UniqueIdentifier, takeId)
          .input('evaluator', sql.NVarChar(120), evaluator)
          .input('rating', sql.Decimal(7, 4), score)
          .input('json', sql.NVarChar(sql.MAX), jsonText(evaluation))
          .input('created', sql.DateTime2(3), now)
          .query('INSERT dbo.Evaluations(EvaluationId,TakeId,Evaluator,Rating,EvaluationJson,CreatedAt) VALUES(@id,@take,@evaluator,@rating,@json,@created);');
      }
      await tx.commit();
      return { id: evaluationId, takeId, evaluator, ...evaluation, ...sourceLineage, updatedAt: now };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getTakeEvaluation(takeId, evaluator = 'service-road-workstation') {
  return withDb(async pool => {
    const result = await pool.request()
      .input('take', sql.UniqueIdentifier, takeId)
      .input('evaluator', sql.NVarChar(120), evaluator)
      .query(`SELECT TOP (1) e.EvaluationId,e.TakeId,e.EvaluationJson,e.CreatedAt,g.CommitId,c.PlanRevisionId,c.ManifestSha256,c.ManifestJson
              FROM dbo.Evaluations e
              JOIN dbo.Takes t ON t.TakeId=e.TakeId
              JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
              LEFT JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=g.SongId
              WHERE e.TakeId=@take AND e.Evaluator=@evaluator
              ORDER BY e.CreatedAt DESC,e.EvaluationId DESC;`);
    const row = result.recordset[0];
    if (!row) return null;
    const { sections: _sourceSections, ...sourceLineage } = takeReviewSource(row);
    return { id: row.EvaluationId, takeId: row.TakeId, evaluator, ...JSON.parse(row.EvaluationJson), ...sourceLineage, updatedAt: row.CreatedAt };
  });
}

export { evaluationSchema };
