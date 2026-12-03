import {createProductionReview} from './production-review.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { withDb, sql, timedQuery } from './sql.mjs';
import { config } from './config.mjs';
import { newId } from './domain.mjs';
import { queueReadinessDetailLimit, queueReadinessObservation } from './queue-readiness.mjs';
import {assertGenerationImportSources} from './generation-import-guards.mjs';

const jsonText = value => JSON.stringify(value ?? {});
const bytes32 = hex => Buffer.from(hex, 'hex');
const hex32 = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value || '');
const at = value => value instanceof Date ? value : new Date(value);
const generationResultEnvelopeMarker = 'service-road-generation-result-v1';

export function exactDecodedAudioSampleCount(metadataValue, sampleRateHz) {
  let metadata;
  try { metadata = typeof metadataValue === 'string' ? JSON.parse(metadataValue) : metadataValue; }
  catch { return null; }
  const decode = metadata?.decodeEvidence;
  const sampleCount = Number(metadata?.decodedSampleCount);
  if (!['generated_audio', 'arrangement_render'].includes(metadata?.role)
      || !Number.isSafeInteger(sampleCount) || sampleCount < 1
      || Number(decode?.sampleRateHz) !== Number(sampleRateHz)
      || typeof decode?.decoder !== 'string' || !decode.decoder.trim()
      || typeof decode?.version !== 'string' || !decode.version.trim()) return null;
  return sampleCount;
}

export function generationResultEnvelope(rendererReceipt, outcomeEvidence) {
  return {
    serviceRoadResultEnvelope: generationResultEnvelopeMarker,
    rendererReceipt: rendererReceipt ?? null,
    outcomeEvidence: outcomeEvidence ?? null
  };
}

export function splitGenerationResultEnvelope(value) {
  if (value?.serviceRoadResultEnvelope !== generationResultEnvelopeMarker) {
    return { effectiveReceipt: value ?? null, outcomeEvidence: null };
  }
  return {
    effectiveReceipt: value.rendererReceipt ?? null,
    outcomeEvidence: value.outcomeEvidence ?? null
  };
}

function assetRow(row) {
  if (!row) return null;
  return {
    id: row.AssetId,
    sha256: hex32(row.Sha256),
    contentType: row.ContentType,
    byteCount: Number(row.ByteCount),
    durationMs: row.DurationMs == null ? null : Number(row.DurationMs),
    sampleRateHz: row.SampleRateHz ?? null,
    channels: row.Channels ?? null,
    container: row.ContainerName,
    blobName: row.BlobName,
    metadata: JSON.parse(row.MetadataJson),
    provenance: JSON.parse(row.ProvenanceJson),
    createdAt: row.CreatedAt
  };
}

function generationRow(row) {
  if (!row) return null;
  const resultEnvelope = row.EffectiveReceiptJson ? splitGenerationResultEnvelope(JSON.parse(row.EffectiveReceiptJson)) : { effectiveReceipt: null, outcomeEvidence: null };
  return {
    id: row.GenerationId,
    projectId: row.ProjectId,
    songId: row.SongId,
    commitId: row.CommitId || null,
    rendererConfigurationId: row.RendererConfigurationId || null,
    status: row.Status,
    requestHash: hex32(row.RequestSha256),
    submittedRequestHash: hex32(row.SubmittedRequestSha256),
    request: JSON.parse(row.RequestJson),
    submittedSettings: JSON.parse(row.SubmittedSettingsJson),
    effectiveReceipt: resultEnvelope.effectiveReceipt,
    outcomeEvidence: resultEnvelope.outcomeEvidence,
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

export async function ensureRendererConfiguration(tx, snapshot) {
  const request = new sql.Request(tx);
  request.input('id', sql.UniqueIdentifier, newId())
    .input('name', sql.NVarChar(160), snapshot.name)
    .input('model', sql.NVarChar(120), snapshot.modelId)
    .input('backend', sql.NVarChar(40), snapshot.backend)
    .input('revision', sql.NVarChar(200), snapshot.revision)
    .input('digest', sql.NVarChar(160), snapshot.imageDigest)
    .input('configuration', sql.NVarChar(sql.MAX), jsonText(snapshot.configuration))
    .input('created', sql.DateTime2(3), new Date());
  const result = await request.query(`
    IF NOT EXISTS (SELECT 1 FROM dbo.RendererConfigurations WITH (UPDLOCK, HOLDLOCK)
                   WHERE ModelId=@model AND Backend=@backend AND RendererRevision=@revision AND ImageDigest=@digest)
      INSERT dbo.RendererConfigurations(RendererConfigurationId,Name,ModelId,Backend,RendererRevision,ImageDigest,ConfigurationJson,CreatedAt)
      VALUES(@id,@name,@model,@backend,@revision,@digest,@configuration,@created);
    SELECT RendererConfigurationId FROM dbo.RendererConfigurations
      WHERE ModelId=@model AND Backend=@backend AND RendererRevision=@revision AND ImageDigest=@digest;`);
  return result.recordset[0].RendererConfigurationId;
}

export async function insertQueuedGeneration(tx, {
  input,
  generationId,
  requestJson,
  submittedSettings,
  rendererConfigurationId,
  commitId = null,
  submittedRequestSha256,
  submittedAbcSha256,
  submittedAt = new Date(),
  queuedAt = submittedAt
}) {
  const versionResult = await new sql.Request(tx)
    .input('song', sql.UniqueIdentifier, input.songId)
    .query('SELECT ISNULL(MAX(VersionNumber),0)+1 AS VersionNumber FROM dbo.PromptVersions WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
  const version = Number(versionResult.recordset[0].VersionNumber);
  const promptId = newId();
  const jobId = newId();
  await new sql.Request(tx)
    .input('id', sql.UniqueIdentifier, promptId)
    .input('song', sql.UniqueIdentifier, input.songId)
    .input('version', sql.Int, version)
    .input('request', sql.NVarChar(sql.MAX), jsonText(requestJson))
    .input('hash', sql.Binary(32), bytes32(input.requestHash))
    .input('created', sql.DateTime2(3), submittedAt)
    .query('INSERT dbo.PromptVersions(PromptVersionId,SongId,VersionNumber,RequestJson,RequestSha256,CreatedAt) VALUES(@id,@song,@version,@request,@hash,@created);');
  await new sql.Request(tx)
    .input('id', sql.UniqueIdentifier, generationId)
    .input('project', sql.UniqueIdentifier, input.projectId)
    .input('song', sql.UniqueIdentifier, input.songId)
    .input('prompt', sql.UniqueIdentifier, promptId)
    .input('renderer', sql.UniqueIdentifier, rendererConfigurationId)
    .input('commit', sql.UniqueIdentifier, commitId)
    .input('key', sql.NVarChar(200), input.idempotencyKey)
    .input('hash', sql.Binary(32), bytes32(input.requestHash))
    .input('submittedHash', sql.Binary(32), Buffer.from(submittedRequestSha256, 'hex'))
    .input('abcHash', sql.Binary(32), submittedAbcSha256 ? Buffer.from(submittedAbcSha256, 'hex') : null)
    .input('request', sql.NVarChar(sql.MAX), jsonText(requestJson))
    .input('settings', sql.NVarChar(sql.MAX), jsonText(submittedSettings))
    .input('status', sql.VarChar(32), 'queued')
    .input('created', sql.DateTime2(3), submittedAt)
    .query(`INSERT dbo.Generations(GenerationId,ProjectId,SongId,PromptVersionId,RendererConfigurationId,CommitId,IdempotencyKey,RequestSha256,SubmittedRequestSha256,SubmittedAbcSha256,RequestJson,SubmittedSettingsJson,Status,SubmittedAt)
            VALUES(@id,@project,@song,@prompt,@renderer,@commit,@key,@hash,@submittedHash,@abcHash,@request,@settings,@status,@created);`);
  await new sql.Request(tx)
    .input('id', sql.UniqueIdentifier, jobId)
    .input('generation', sql.UniqueIdentifier, generationId)
    .input('status', sql.VarChar(32), 'queued')
    .input('created', sql.DateTime2(3), queuedAt)
    .query('INSERT dbo.Jobs(JobId,GenerationId,Status,AttemptCount,QueuedAt) VALUES(@id,@generation,@status,0,@created);');
  return {
    id: generationId,
    projectId: input.projectId,
    songId: input.songId,
    status: 'queued',
    requestHash: input.requestHash,
    submittedRequestHash: submittedRequestSha256,
    request: requestJson,
    submittedSettings,
    commitId,
    submittedAt,
    startedAt: null,
    completedAt: null,
    wallMs: null,
    audioDurationMs: null,
    rtf: null
  };
}

async function insertAsset(tx, input) {
  const request = new sql.Request(tx);
  request.input('id', sql.UniqueIdentifier, input.id)
    .input('hash', sql.Binary(32), bytes32(input.sha256))
    .input('contentType', sql.NVarChar(200), input.contentType)
    .input('bytes', sql.BigInt, input.byteCount)
    .input('duration', sql.Decimal(14, 3), input.durationMs)
    .input('rate', sql.Int, input.sampleRateHz)
    .input('channels', sql.SmallInt, input.channels)
    .input('container', sql.NVarChar(63), config.storageContainer)
    .input('blob', sql.NVarChar(1024), input.blobName)
    .input('metadata', sql.NVarChar(sql.MAX), jsonText(input.metadata))
    .input('provenance', sql.NVarChar(sql.MAX), jsonText(input.provenance))
    .input('created', sql.DateTime2(3), input.createdAt || new Date());
  const result = await request.query(`
    INSERT dbo.Assets(AssetId,Sha256,ContentType,ByteCount,DurationMs,SampleRateHz,Channels,ContainerName,BlobName,MetadataJson,ProvenanceJson,CreatedAt)
    OUTPUT inserted.*
    VALUES(@id,@hash,@contentType,@bytes,@duration,@rate,@channels,@container,@blob,@metadata,@provenance,@created);`);
  return assetRow(result.recordset[0]);
}

export async function findAssetByHash(hash) {
  return withDb(async pool => {
    const result = await pool.request().input('hash', sql.Binary(32), bytes32(hash)).query('SELECT * FROM dbo.Assets WHERE Sha256=@hash;');
    return assetRow(result.recordset[0]);
  });
}

export async function insertAssetRecord(input) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(tx).input('hash', sql.Binary(32), bytes32(input.sha256)).query('SELECT * FROM dbo.Assets WHERE Sha256=@hash;');
      if (existing.recordset[0]) {
        await tx.commit();
        return { asset: assetRow(existing.recordset[0]), inserted: false };
      }
      const asset = await insertAsset(tx, input);
      if (input.parentAssetId) {
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, newId())
          .input('parent', sql.UniqueIdentifier, input.parentAssetId)
          .input('child', sql.UniqueIdentifier, asset.id)
          .input('kind', sql.NVarChar(80), input.derivationType || 'derived')
          .input('details', sql.NVarChar(sql.MAX), jsonText(input.derivationDetails))
          .input('created', sql.DateTime2(3), new Date())
          .query(`INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,@parent,@child,@kind,@details,@created);`);
      }
      await tx.commit();
      return { asset, inserted: true };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getAsset(id) {
  return withDb(async pool => {
    const result = await pool.request().input('id', sql.UniqueIdentifier, id).query('SELECT * FROM dbo.Assets WHERE AssetId=@id;');
    return assetRow(result.recordset[0]);
  });
}

export async function linkSongAsset({ songId, assetId, role }) {
  return withDb(async pool => {
    const result = await pool.request()
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, assetId)
      .input('role', sql.NVarChar(40), role)
      .input('created', sql.DateTime2(3), new Date())
      .query(`
        IF NOT EXISTS (SELECT 1 FROM dbo.Songs WHERE SongId=@song)
          SELECT CAST(0 AS bit) AS linked;
        ELSE
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WHERE SongId=@song AND AssetId=@asset AND Role=@role)
            INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@role,@created);
          SELECT CAST(1 AS bit) AS linked;
        END;`);
    return result.recordset[0]?.linked === true;
  });
}

export async function isSongAssetLinked(songId, assetId) {
  return withDb(async pool => {
    const result = await pool.request()
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, assetId)
      .query('SELECT 1 AS found FROM dbo.SongAssets WHERE SongId=@song AND AssetId=@asset;');
    return Boolean(result.recordset.length);
  });
}

export async function createProject({ id = newId(), name, externalKey = null, description = null, createdAt = new Date() }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      if (externalKey) {
        const existing = await new sql.Request(tx).input('external', sql.NVarChar(240), externalKey).query('SELECT * FROM dbo.Projects WITH (UPDLOCK,HOLDLOCK) WHERE ExternalKey=@external;');
        if (existing.recordset[0]) {
          await tx.commit();
          const row = existing.recordset[0];
          return { id: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt, reused: true };
        }
      }
      const result = await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, id)
        .input('name', sql.NVarChar(200), name)
        .input('external', sql.NVarChar(240), externalKey)
        .input('description', sql.NVarChar(2000), description)
        .input('created', sql.DateTime2(3), at(createdAt))
        .query('INSERT dbo.Projects(ProjectId,Name,ExternalKey,Description,CreatedAt,UpdatedAt) OUTPUT inserted.* VALUES(@id,@name,@external,@description,@created,@created);');
      await tx.commit();
      const row = result.recordset[0];
      return { id: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt, reused: false };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function ensureProjectAndSong({ projectId, songId, projectName, songName }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, projectId)
        .input('name', sql.NVarChar(200), projectName)
        .input('now', sql.DateTime2(3), new Date())
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.Projects WHERE ProjectId=@id)
                INSERT dbo.Projects(ProjectId,Name,CreatedAt,UpdatedAt) VALUES(@id,@name,@now,@now);`);
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, songId)
        .input('project', sql.UniqueIdentifier, projectId)
        .input('name', sql.NVarChar(200), songName)
        .input('now', sql.DateTime2(3), new Date())
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.Songs WHERE SongId=@id)
                INSERT dbo.Songs(SongId,ProjectId,Name,CreatedAt,UpdatedAt) VALUES(@id,@project,@name,@now,@now);`);
      const songCheck = await new sql.Request(tx).input('id', sql.UniqueIdentifier, songId).input('project', sql.UniqueIdentifier, projectId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@id AND ProjectId=@project;');
      if (!songCheck.recordset.length) throw new Error('Deterministic import song id is already bound to a different project.');
      await tx.commit();
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function listProjects() {
  return withDb(async pool => {
    const result = await timedQuery(pool.request(), `
      SELECT p.ProjectId,p.Name,p.ExternalKey,p.Description,p.CreatedAt,
             s.SongId,s.Name AS SongName,s.ExternalKey AS SongExternalKey,s.CreatedAt AS SongCreatedAt
      FROM dbo.Projects p LEFT JOIN dbo.Songs s ON s.ProjectId=p.ProjectId
      ORDER BY p.CreatedAt DESC,s.CreatedAt DESC;`, 'projects.list');
    const projects = new Map();
    for (const row of result.recordset) {
      let project = projects.get(row.ProjectId);
      if (!project) {
        project = { id: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt, songs: [] };
        projects.set(row.ProjectId, project);
      }
      if (row.SongId) project.songs.push({ id: row.SongId, name: row.SongName, externalKey: row.SongExternalKey, createdAt: row.SongCreatedAt });
    }
    return [...projects.values()];
  });
}

export async function listSongs(projectId) {
  return withDb(async pool => {
    const request = pool.request().input('project', sql.UniqueIdentifier, projectId);
    const result = await timedQuery(request, 'SELECT SongId,ProjectId,Name,ExternalKey,Description,CreatedAt FROM dbo.Songs WHERE ProjectId=@project ORDER BY CreatedAt DESC;', 'songs.list_by_project');
    return result.recordset.map(row => ({ id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt }));
  });
}

export async function listAllSongs() {
  return withDb(async pool => {
    const result = await timedQuery(pool.request(), 'SELECT SongId,ProjectId,Name,ExternalKey,Description,CreatedAt FROM dbo.Songs ORDER BY CreatedAt DESC;', 'songs.list_all');
    return result.recordset.map(row => ({ id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt }));
  });
}

/** Rename a saved Song (Create saves its draft before the final title is typed). */
export async function renameSong({ id, name }) {
  return withDb(async pool => {
    const result = await new sql.Request(pool).input('id', sql.UniqueIdentifier, id).input('name', sql.NVarChar(200), name)
      .query('UPDATE dbo.Songs SET Name=@name,UpdatedAt=SYSUTCDATETIME() OUTPUT inserted.* WHERE SongId=@id;');
    const row = result.recordset[0];
    return row ? { id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt } : null;
  });
}
export async function createSong({ id = newId(), projectId, name, externalKey = null, description = null, createdAt = new Date() }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const exists = await new sql.Request(tx).input('project', sql.UniqueIdentifier, projectId).query('SELECT 1 AS found FROM dbo.Projects WHERE ProjectId=@project;');
      if (!exists.recordset.length) return await tx.rollback().then(() => null);
      if (externalKey) {
        const existing = await new sql.Request(tx).input('external', sql.NVarChar(240), externalKey).query('SELECT * FROM dbo.Songs WITH (UPDLOCK,HOLDLOCK) WHERE ExternalKey=@external;');
        if (existing.recordset[0]) {
          const row = existing.recordset[0];
          if (row.ProjectId !== projectId) throw new Error('External song key is already attached to a different project.');
          await tx.commit();
          return { id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt, reused: true };
        }
      }
      const result = await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, id)
        .input('project', sql.UniqueIdentifier, projectId)
        .input('name', sql.NVarChar(200), name)
        .input('external', sql.NVarChar(240), externalKey)
        .input('description', sql.NVarChar(2000), description)
        .input('created', sql.DateTime2(3), at(createdAt))
        .query('INSERT dbo.Songs(SongId,ProjectId,Name,ExternalKey,Description,CreatedAt,UpdatedAt) OUTPUT inserted.* VALUES(@id,@project,@name,@external,@description,@created,@created);');
      await tx.commit();
      const row = result.recordset[0];
      return { id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, description: row.Description, createdAt: row.CreatedAt, reused: false };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getSong(songId) {
  return withDb(async pool => {
    const request = pool.request().input('song', sql.UniqueIdentifier, songId);
    const result = await timedQuery(request, 'SELECT s.SongId,s.ProjectId,s.Name,s.ExternalKey,s.Description,s.CreatedAt,CAST(CASE WHEN e.SongId IS NULL THEN 0 ELSE 1 END AS bit) AS EngineeringFixture FROM dbo.Songs s LEFT JOIN dbo.PhaseAEngineeringSongs e ON e.SongId=s.SongId WHERE s.SongId=@song;', 'songs.get');
    const row = result.recordset[0];
    return row ? { id: row.SongId, projectId: row.ProjectId, name: row.Name, externalKey: row.ExternalKey, engineeringFixture: row.EngineeringFixture === true, description: row.Description, createdAt: row.CreatedAt } : null;
  });
}

export async function createGeneration({ input, generationId = newId(), requestJson, submittedSettings, renderer, submittedRequestSha256, submittedAbcSha256 }) {
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(tx).input('key', sql.NVarChar(200), input.idempotencyKey).query(`SELECT * FROM dbo.Generations WITH (UPDLOCK,HOLDLOCK) WHERE IdempotencyKey=@key;`);
      if (existing.recordset[0]) {
        const row = existing.recordset[0];
        await tx.commit();
        if (hex32(row.RequestSha256) !== input.requestHash) {
          return { conflict: true, generation: generationRow(row) };
        }
        return { reused: true, generation: generationRow(row) };
      }
      const existingId = await new sql.Request(tx).input('id', sql.UniqueIdentifier, generationId).query('SELECT * FROM dbo.Generations WITH (UPDLOCK,HOLDLOCK) WHERE GenerationId=@id;');
      if (existingId.recordset[0]) {
        const row = existingId.recordset[0];
        await tx.commit();
        if (row.IdempotencyKey !== input.idempotencyKey || hex32(row.RequestSha256) !== input.requestHash) {
          return { conflict: true, generation: generationRow(row) };
        }
        return { reused: true, generation: generationRow(row) };
      }
      const sameProject = await new sql.Request(tx)
        .input('project', sql.UniqueIdentifier, input.projectId)
        .input('song', sql.UniqueIdentifier, input.songId)
        .query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song AND ProjectId=@project;');
      if (!sameProject.recordset.length) {
        await tx.rollback();
        return { missingSong: true };
      }
      const rendererConfigurationId = await ensureRendererConfiguration(tx, renderer);
      const now = new Date();
      const generation = await insertQueuedGeneration(tx, {
        input, generationId, requestJson, submittedSettings, rendererConfigurationId,
        submittedRequestSha256, submittedAbcSha256, submittedAt: now, queuedAt: now
      });
      await tx.commit();
      return { reused: false, generation };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getGenerationById(generationId) {
  return withDb(async pool => {
    const result = await pool.request().input('id', sql.UniqueIdentifier, generationId).query('SELECT * FROM dbo.Generations WHERE GenerationId=@id;');
    return generationRow(result.recordset[0]);
  });
}

export async function getJob(jobId) {
  return withDb(async pool => {
    const result = await pool.request().input('id', sql.UniqueIdentifier, jobId).query('SELECT JobId,GenerationId,Status,AttemptCount,QueuedAt,StartedAt,CompletedAt,LastError FROM dbo.Jobs WHERE JobId=@id;');
    const row = result.recordset[0];
    return row ? { id: row.JobId, generationId: row.GenerationId, status: row.Status, attemptCount: row.AttemptCount, queuedAt: row.QueuedAt, startedAt: row.StartedAt, completedAt: row.CompletedAt, lastError: row.LastError } : null;
  });
}

export async function getJobForGeneration(generationId) {
  return withDb(async pool => {
    const result = await pool.request().input('generation', sql.UniqueIdentifier, generationId).query('SELECT JobId FROM dbo.Jobs WHERE GenerationId=@generation;');
    const id = result.recordset[0]?.JobId;
    if (!id) return null;
    const job = await pool.request().input('id', sql.UniqueIdentifier, id).query('SELECT JobId,GenerationId,Status,AttemptCount,QueuedAt,StartedAt,CompletedAt,LastError FROM dbo.Jobs WHERE JobId=@id;');
    const row = job.recordset[0];
    return row ? { id: row.JobId, generationId: row.GenerationId, status: row.Status, attemptCount: row.AttemptCount, queuedAt: row.QueuedAt, startedAt: row.StartedAt, completedAt: row.CompletedAt, lastError: row.LastError } : null;
  });
}

export function takeSourceSections(snapshot = {}) {
  const definitions = new Map((snapshot.sectionDefinitions || []).map(definition => [String(definition.id).toLowerCase(), definition]));
  if (snapshot.composition?.schemaVersion === 3) return snapshot.composition.occurrences.map((occurrence, index) => ({
    sectionInstanceId: occurrence.id, sectionDefinitionId: null, name: occurrence.name, kind: null,
    occurrence: index + 1, order: index + 1,
    startBeat: structuredClone(occurrence.startBeat), durationBeats: structuredClone(occurrence.durationBeats)
  }));
  const sections = (snapshot.sectionInstances || []).map(instance => {
    const definition = definitions.get(String(instance.sectionDefinitionId).toLowerCase());
    return {
      sectionInstanceId: instance.id,
      sectionDefinitionId: instance.sectionDefinitionId,
      name: definition?.name || 'Unnamed section',
      kind: definition?.kind || null,
      occurrence: instance.occurrence ?? null,
      order: instance.order ?? null
    };
  }).sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  return sections;
}

export async function listSongTakes(songId, { database = withDb } = {}) {
  return database(async pool => {
    const result = await pool.request().input('song', sql.UniqueIdentifier, songId).query(`
      SELECT t.TakeId,t.GenerationId,t.OutputName,t.CreatedAt,t.CreatedAtSource,
        g.Status AS GenerationStatus,g.SubmittedAt AS GenerationSubmittedAt,g.StartedAt AS GenerationStartedAt,g.CompletedAt AS GenerationCompletedAt,
        g.WallMs AS GenerationWallMs,g.AudioDurationMs AS GenerationAudioDurationMs,g.Rtf AS GenerationRtf,g.CommitId,
        c.PlanRevisionId AS CommitPlanRevisionId,c.ManifestSha256 AS CommitManifestSha256,c.ManifestJson AS CommitManifestJson,
        a.AssetId AS AudioId,a.Sha256 AS AudioSha,a.ContentType AS AudioType,a.ByteCount AS AudioBytes,a.DurationMs AS AudioDuration,a.SampleRateHz AS AudioRate,a.Channels AS AudioChannels,a.MetadataJson AS AudioMetadata,
        s.AssetId AS ScoreId,s.Sha256 AS ScoreSha,s.ContentType AS ScoreType,s.ByteCount AS ScoreBytes,
        r.AssetId AS ReceiptId,r.Sha256 AS ReceiptSha,r.ContentType AS ReceiptType,r.ByteCount AS ReceiptBytes
      FROM dbo.Takes t JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
      LEFT JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=g.SongId
      JOIN dbo.Assets a ON a.AssetId=t.AudioAssetId LEFT JOIN dbo.Assets s ON s.AssetId=t.ScoreAssetId JOIN dbo.Assets r ON r.AssetId=t.ReceiptAssetId
      WHERE t.SongId=@song ORDER BY t.CreatedAt DESC;`);
    return result.recordset.map(row => {
      const manifest = row.CommitManifestJson ? JSON.parse(row.CommitManifestJson) : null;
      const snapshot = manifest?.planSnapshot || {};
      const sections = takeSourceSections(snapshot);
      const decodedSampleCount = exactDecodedAudioSampleCount(row.AudioMetadata, row.AudioRate);
      return {
        id: row.TakeId,
        generationId: row.GenerationId,
        commit: row.CommitId ? { id: row.CommitId, planRevisionId: row.CommitPlanRevisionId, manifestSha256: hex32(row.CommitManifestSha256) } : null,
        sourcePlan: row.CommitId ? { revisionNumber: manifest?.planRevisionNumber ?? null, sections } : null,
        name: row.OutputName,
        createdAt: row.CreatedAt,
        createdAtSource: row.CreatedAtSource,
        generation: {
          status: row.GenerationStatus,
          submittedAt: row.GenerationSubmittedAt,
          startedAt: row.GenerationStartedAt,
          completedAt: row.GenerationCompletedAt,
          wallMs: row.GenerationWallMs == null ? null : Number(row.GenerationWallMs),
          audioDurationMs: row.GenerationAudioDurationMs == null ? null : Number(row.GenerationAudioDurationMs),
          rtf: row.GenerationRtf == null ? null : Number(row.GenerationRtf)
        },
        audio: {
          id: row.AudioId, sha256: hex32(row.AudioSha), contentType: row.AudioType,
          byteCount: Number(row.AudioBytes), durationMs: row.AudioDuration == null ? null : Number(row.AudioDuration),
          sampleRateHz: row.AudioRate, channels: row.AudioChannels,
          ...(decodedSampleCount == null ? {} : { decodedSampleCount }),
          contentUrl: `/control/v1/assets/${row.AudioId}/content`
        },
        score: row.ScoreId ? { id: row.ScoreId, sha256: hex32(row.ScoreSha), contentType: row.ScoreType, byteCount: Number(row.ScoreBytes), contentUrl: `/control/v1/assets/${row.ScoreId}/content` } : null,
        receipt: { id: row.ReceiptId, sha256: hex32(row.ReceiptSha), contentType: row.ReceiptType, byteCount: Number(row.ReceiptBytes), contentUrl: `/control/v1/assets/${row.ReceiptId}/content` }
      };
    });
  });
}

export async function getSongTakeAudioSource(songId, takeId, { database = withDb, RequestClass = sql.Request } = {}) {
  return database(async pool => {
    const result = await new RequestClass(pool)
      .input('song', sql.UniqueIdentifier, songId)
      .input('take', sql.UniqueIdentifier, takeId)
      .query(`SELECT t.TakeId,t.OutputName,a.*
              FROM dbo.Takes t
              JOIN dbo.Assets a ON a.AssetId=t.AudioAssetId
              WHERE t.SongId=@song AND t.TakeId=@take;`);
    const row = result.recordset[0];
    return row ? { takeId: row.TakeId, name: row.OutputName, asset: assetRow(row) } : null;
  });
}

export async function listSongScores(songId) {
  return withDb(async pool => {
    const result = await pool.request().input('song', sql.UniqueIdentifier, songId).query(`
      SELECT s.ScoreId,s.GenerationId,s.NotationFormat,s.CreatedAt,
        a.AssetId,a.Sha256,a.ContentType,a.ByteCount
      FROM dbo.Scores s JOIN dbo.Assets a ON a.AssetId=s.AssetId
      WHERE s.SongId=@song ORDER BY s.CreatedAt DESC;`);
    return result.recordset.map(row => ({ id: row.ScoreId, generationId: row.GenerationId, format: row.NotationFormat, createdAt: row.CreatedAt, asset: { id: row.AssetId, sha256: hex32(row.Sha256), contentType: row.ContentType, byteCount: Number(row.ByteCount), contentUrl: `/control/v1/assets/${row.AssetId}/content` } }));
  });
}

export async function findGenerationByKey(key) {
  return withDb(async pool => {
    const result = await pool.request().input('key', sql.NVarChar(200), key).query('SELECT * FROM dbo.Generations WHERE IdempotencyKey=@key;');
    return generationRow(result.recordset[0]);
  });
}

const workerLeaseName = 'service-road-renderer-worker';

// No claim/recovery path, update locks, skipped locks, prompt columns or tokens.
// One SELECT statement reduces read skew; it does not reserve this inventory.
export async function getQueueReadiness({ database = withDb, dispatchEnabled = false } = {}) {
  return database(async pool => {
    const result = await pool.request()
      .input('leaseName', sql.NVarChar(80), workerLeaseName)
      .input('detailLimit', sql.Int, queueReadinessDetailLimit)
      .query(`
        DECLARE @observedAt datetime2(3)=SYSUTCDATETIME();
        WITH relevant_jobs AS (
          SELECT j.JobId,j.GenerationId,j.Status,j.AttemptCount,j.WorkerId,j.LeaseToken,j.QueuedAt,j.StartedAt
          FROM dbo.Jobs j WHERE j.Status IN ('queued','starting_renderer','running','outcome_unknown')
        ), summary AS (
          SELECT COUNT_BIG(*) AS RelevantJobCount,
            COUNT_BIG(CASE WHEN Status IN ('queued','starting_renderer','running') THEN 1 END) AS ActiveJobCount,
            COUNT_BIG(CASE WHEN Status='outcome_unknown' THEN 1 END) AS UnknownJobCount,
            COUNT_BIG(CASE WHEN Status='queued' THEN 1 END) AS QueuedJobCount,
            COUNT_BIG(CASE WHEN Status='starting_renderer' THEN 1 END) AS StartingJobCount,
            COUNT_BIG(CASE WHEN Status='running' THEN 1 END) AS RunningJobCount
          FROM relevant_jobs
        )
        SELECT @observedAt AS ObservedAt,
          summary.RelevantJobCount,summary.ActiveJobCount,summary.UnknownJobCount,summary.QueuedJobCount,summary.StartingJobCount,summary.RunningJobCount,
          CASE WHEN lease.LeaseName IS NULL THEN 0 ELSE 1 END AS WorkerLeasePresent,
          CASE WHEN lease.ExpiresAt>@observedAt THEN 1 ELSE 0 END AS WorkerLeaseActive,
          CASE WHEN lease.LeaseToken IS NULL THEN 0 ELSE 1 END AS WorkerLeaseTokenPresent,
          lease.ExpiresAt AS WorkerLeaseExpiresAt,lease.UpdatedAt AS WorkerLeaseUpdatedAt,
          (SELECT TOP (@detailLimit) j.JobId,j.GenerationId,j.Status,j.AttemptCount,j.QueuedAt,j.StartedAt,
             CASE WHEN j.WorkerId IS NULL THEN 0 ELSE 1 END AS WorkerAssigned,
             CASE WHEN j.LeaseToken IS NULL THEN 0 ELSE 1 END AS JobTokenPresent,
             CASE WHEN j.WorkerId=lease.WorkerId THEN 1 ELSE 0 END AS WorkerOwnerMatchesLease,
             attempts.RecordedAttempts,
             latest.GenerationAttemptId AS LatestAttemptId,latest.AttemptNumber AS LatestAttemptNumber,
             latest.Status AS LatestAttemptStatus
           FROM relevant_jobs j
           OUTER APPLY (SELECT COUNT_BIG(*) AS RecordedAttempts FROM dbo.GenerationAttempts a WHERE a.GenerationId=j.GenerationId) attempts
           OUTER APPLY (SELECT TOP (1) a.GenerationAttemptId,a.AttemptNumber,a.Status FROM dbo.GenerationAttempts a
             WHERE a.GenerationId=j.GenerationId ORDER BY a.AttemptNumber DESC) latest
           ORDER BY j.QueuedAt,j.JobId FOR JSON PATH) AS JobsJson
        FROM summary LEFT JOIN dbo.WorkerLeases lease ON lease.LeaseName=@leaseName;`);
    if (result.recordset?.length !== 1) return queueReadinessObservation(null);
    return queueReadinessObservation(result.recordset[0], { dispatchEnabled });
  });
}

function workerLeaseError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export async function acquireWorkerLease(workerId, leaseMs) {
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(tx)
        .input('name', sql.NVarChar(80), workerLeaseName)
        .query('SELECT WorkerId,LeaseToken,ExpiresAt,CASE WHEN ExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END AS IsActive FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name;');
      const row = existing.recordset[0];
      if (row && Number(row.IsActive) === 1) {
        throw workerLeaseError('worker_lease_held', `Service Road worker lease is held by ${row.WorkerId} until ${at(row.ExpiresAt).toISOString()}.`);
      }
      const leaseToken = newId();
      let quarantinedJobs = 0;
      let leaseRow;
      if (row) {
        const staleOwner = row.WorkerId;
        const stale = await new sql.Request(tx)
          .input('owner', sql.NVarChar(160), staleOwner)
          .query("SELECT GenerationId,Status,AttemptCount FROM dbo.Jobs WHERE WorkerId=@owner AND Status IN ('starting_renderer','running');");
        const safeToRequeue = stale.recordset.filter(job => job.Status === 'starting_renderer' && Number(job.AttemptCount) === 0);
        const ambiguous = stale.recordset.filter(job => job.Status === 'running' || Number(job.AttemptCount) === 1);
        if (safeToRequeue.length) {
          await new sql.Request(tx)
            .input('owner', sql.NVarChar(160), staleOwner)
            .query(`UPDATE g SET Status='queued',StartedAt=NULL,CompletedAt=NULL,FailureCode=NULL,FailureMessage=NULL
                    FROM dbo.Generations g JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId
                    WHERE j.WorkerId=@owner AND j.Status='starting_renderer' AND j.AttemptCount=0
                      AND NOT EXISTS (SELECT 1 FROM dbo.GenerationAttempts a WHERE a.GenerationId=j.GenerationId);
                    UPDATE j SET Status='queued',WorkerId=NULL,LeaseToken=NULL,StartedAt=NULL,CompletedAt=NULL,LastError=NULL
                    FROM dbo.Jobs j
                    WHERE j.WorkerId=@owner AND j.Status='starting_renderer' AND j.AttemptCount=0
                      AND NOT EXISTS (SELECT 1 FROM dbo.GenerationAttempts a WHERE a.GenerationId=j.GenerationId);`);
        }
        quarantinedJobs = ambiguous.length;
        if (quarantinedJobs) {
          await new sql.Request(tx)
            .input('owner', sql.NVarChar(160), staleOwner)
            .query(`UPDATE a SET Status='outcome_unknown',ErrorCode='outcome_unknown',ErrorMessage='Previous worker lease expired after renderer dispatch was armed; no automatic retry was made.',CompletedAt=SYSUTCDATETIME()
                    FROM dbo.GenerationAttempts a JOIN dbo.Jobs j ON j.GenerationId=a.GenerationId
                    WHERE j.WorkerId=@owner AND j.Status IN ('starting_renderer','running') AND j.AttemptCount=1 AND a.Status IN ('starting_renderer','running');
                    UPDATE g SET Status='failed',FailureCode='outcome_unknown',FailureMessage='Previous worker lease expired after renderer dispatch was armed; no automatic retry was made.',CompletedAt=SYSUTCDATETIME()
                    FROM dbo.Generations g JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId
                    WHERE j.WorkerId=@owner AND j.Status IN ('starting_renderer','running') AND j.AttemptCount=1;
                    UPDATE dbo.Jobs SET Status='outcome_unknown',LastError='Previous worker lease expired after renderer dispatch was armed; no automatic retry was made.',CompletedAt=SYSUTCDATETIME()
                    WHERE WorkerId=@owner AND Status IN ('starting_renderer','running') AND AttemptCount=1;`);
        }
        leaseRow = (await new sql.Request(tx)
          .input('name', sql.NVarChar(80), workerLeaseName)
          .input('worker', sql.NVarChar(160), workerId)
          .input('token', sql.UniqueIdentifier, leaseToken)
          .input('leaseMs', sql.Int, leaseMs)
          .query(`UPDATE dbo.WorkerLeases
                  SET WorkerId=@worker,LeaseToken=@token,
                      ExpiresAt=DATEADD(MILLISECOND,@leaseMs,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME()
                  WHERE LeaseName=@name;
                  SELECT ExpiresAt,DATEDIFF_BIG(MILLISECOND,SYSUTCDATETIME(),ExpiresAt) AS RemainingMs
                  FROM dbo.WorkerLeases WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;`)).recordset[0];
      } else {
        leaseRow = (await new sql.Request(tx)
          .input('name', sql.NVarChar(80), workerLeaseName)
          .input('worker', sql.NVarChar(160), workerId)
          .input('token', sql.UniqueIdentifier, leaseToken)
          .input('leaseMs', sql.Int, leaseMs)
          .query(`INSERT dbo.WorkerLeases(LeaseName,WorkerId,LeaseToken,ExpiresAt,UpdatedAt)
                  VALUES(@name,@worker,@token,DATEADD(MILLISECOND,@leaseMs,SYSUTCDATETIME()),SYSUTCDATETIME());
                  SELECT ExpiresAt,DATEDIFF_BIG(MILLISECOND,SYSUTCDATETIME(),ExpiresAt) AS RemainingMs
                  FROM dbo.WorkerLeases WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;`)).recordset[0];
      }
      if (!leaseRow?.ExpiresAt) throw new Error('Worker lease was not persisted during acquisition.');
      await tx.commit();
      return {
        workerId,
        leaseToken,
        expiresAt: leaseRow?.ExpiresAt || null,
        remainingMs: Math.max(0, Number(leaseRow?.RemainingMs ?? leaseMs)),
        quarantinedJobs
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function renewWorkerLease(lease, leaseMs) {
  return withDb(async pool => {
    const result = await pool.request()
      .input('name', sql.NVarChar(80), workerLeaseName)
      .input('worker', sql.NVarChar(160), lease.workerId)
      .input('token', sql.UniqueIdentifier, lease.leaseToken)
      .input('leaseMs', sql.Int, leaseMs)
      .query(`UPDATE dbo.WorkerLeases
              SET ExpiresAt=DATEADD(MILLISECOND,@leaseMs,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME()
              WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();
              DECLARE @renewed int=@@ROWCOUNT;
              IF @renewed=1
                SELECT ExpiresAt,DATEDIFF_BIG(MILLISECOND,SYSUTCDATETIME(),ExpiresAt) AS RemainingMs
                FROM dbo.WorkerLeases WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;
              ELSE SELECT CAST(NULL AS datetime2(3)) AS ExpiresAt,CAST(0 AS bigint) AS RemainingMs;`);
    const row = result.recordset[0];
    return row?.ExpiresAt ? { expiresAt: row.ExpiresAt, remainingMs: Math.max(0, Number(row.RemainingMs)) } : null;
  });
}

export async function releaseWorkerLease(lease) {
  return withDb(async pool => {
    const result = await pool.request()
      .input('name', sql.NVarChar(80), workerLeaseName)
      .input('worker', sql.NVarChar(160), lease.workerId)
      .input('token', sql.UniqueIdentifier, lease.leaseToken)
      .query('UPDATE dbo.WorkerLeases SET ExpiresAt=SYSUTCDATETIME(),UpdatedAt=SYSUTCDATETIME() WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token; SELECT @@ROWCOUNT AS released;');
    return Number(result.recordset[0]?.released || 0) === 1;
  });
}

export async function getGenerationResult(generationId, { database = withDb } = {}) {
  return database(async pool => {
    const generation = await pool.request().input('id', sql.UniqueIdentifier, generationId).query('SELECT * FROM dbo.Generations WHERE GenerationId=@id;');
    const gen = generationRow(generation.recordset[0]);
    if (!gen) return null;
    const takes = await pool.request().input('id', sql.UniqueIdentifier, generationId).query(`
      SELECT t.TakeId,t.OutputName,t.CreatedAt,t.CreatedAtSource,
        g.CommitId,c.PlanRevisionId AS CommitPlanRevisionId,c.ManifestSha256 AS CommitManifestSha256,c.ManifestJson AS CommitManifestJson,
        a.AssetId AS AudioId,a.Sha256 AS AudioSha,a.ContentType AS AudioType,a.ByteCount AS AudioBytes,a.DurationMs AS AudioDuration,a.SampleRateHz AS AudioRate,a.Channels AS AudioChannels,a.MetadataJson AS AudioMetadata,
        s.AssetId AS ScoreAssetId,s.Sha256 AS ScoreSha,s.ContentType AS ScoreType,s.ByteCount AS ScoreBytes,
        r.AssetId AS ReceiptId,r.Sha256 AS ReceiptSha,r.ContentType AS ReceiptType,r.ByteCount AS ReceiptBytes
      FROM dbo.Takes t
      JOIN dbo.Generations g ON g.GenerationId=t.GenerationId
      LEFT JOIN dbo.CommitManifests c ON c.CommitId=g.CommitId AND c.SongId=g.SongId
      JOIN dbo.Assets a ON a.AssetId=t.AudioAssetId
      LEFT JOIN dbo.Assets s ON s.AssetId=t.ScoreAssetId
      JOIN dbo.Assets r ON r.AssetId=t.ReceiptAssetId
      WHERE t.GenerationId=@id ORDER BY t.CreatedAt,t.TakeId;`);
    return {
      generation: gen,
      takes: takes.recordset.map(row => {
        const manifest = row.CommitManifestJson ? JSON.parse(row.CommitManifestJson) : null;
        const decodedSampleCount = exactDecodedAudioSampleCount(row.AudioMetadata, row.AudioRate);
        return {
          id: row.TakeId,
          ...(manifest?.productionCompilation ? {productionReview:createProductionReview({compilation:manifest.productionCompilation,
            outputs:[{assetId:row.AudioId,sha256:hex32(row.AudioSha),byteCount:Number(row.AudioBytes),contentType:row.AudioType}]})} : {}),
          commit: row.CommitId ? { id: row.CommitId, planRevisionId: row.CommitPlanRevisionId, manifestSha256: hex32(row.CommitManifestSha256) } : null,
          sourcePlan: row.CommitId ? { revisionNumber: manifest?.planRevisionNumber ?? null, sections: takeSourceSections(manifest?.planSnapshot) } : null,
          name: row.OutputName,
          createdAt: row.CreatedAt,
          createdAtSource: row.CreatedAtSource,
          audio: {
            id: row.AudioId, sha256: hex32(row.AudioSha), contentType: row.AudioType,
            byteCount: Number(row.AudioBytes), durationMs: row.AudioDuration == null ? null : Number(row.AudioDuration),
            sampleRateHz: row.AudioRate, channels: row.AudioChannels,
            ...(decodedSampleCount == null ? {} : { decodedSampleCount }),
            contentUrl: `/control/v1/assets/${row.AudioId}/content`
          },
          score: row.ScoreAssetId ? { id: row.ScoreAssetId, sha256: hex32(row.ScoreSha), contentType: row.ScoreType, byteCount: Number(row.ScoreBytes), contentUrl: `/control/v1/assets/${row.ScoreAssetId}/content` } : null,
          receipt: { id: row.ReceiptId, sha256: hex32(row.ReceiptSha), contentType: row.ReceiptType, byteCount: Number(row.ReceiptBytes), contentUrl: `/control/v1/assets/${row.ReceiptId}/content` }
        };
      })
    };
  });
}

export async function claimNextJob(workerLease) {
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
    try {
      const leaseToken = newId();
      const workerLeaseCheck = await new sql.Request(tx)
        .input('name', sql.NVarChar(80), workerLeaseName)
        .input('worker', sql.NVarChar(160), workerLease.workerId)
        .input('token', sql.UniqueIdentifier, workerLease.leaseToken)
        .query('SELECT 1 AS found FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();');
      if (!workerLeaseCheck.recordset.length) throw workerLeaseError('worker_lease_lost', 'Worker no longer owns the active control-plane lease.');
      const claim = await new sql.Request(tx)
        .input('worker', sql.NVarChar(160), workerLease.workerId)
        .input('lease', sql.UniqueIdentifier, leaseToken)
        .input('now', sql.DateTime2(3), new Date())
        .query(`
          DECLARE @claimed TABLE(JobId uniqueidentifier,GenerationId uniqueidentifier);
          ;WITH next_job AS (
            SELECT TOP (1) JobId,GenerationId,Status,WorkerId,LeaseToken,StartedAt
            -- The fenced lease permits one claimer. Do not READPAST a locked
            -- enqueue and mistake it for an empty queue before going idle.
            FROM dbo.Jobs WITH (UPDLOCK,ROWLOCK,READCOMMITTEDLOCK)
            WHERE Status='queued' ORDER BY QueuedAt,JobId
          )
          UPDATE next_job SET Status='starting_renderer',WorkerId=@worker,LeaseToken=@lease,StartedAt=@now
          OUTPUT inserted.JobId,inserted.GenerationId INTO @claimed;
          SELECT JobId,GenerationId FROM @claimed;`);
      if (!claim.recordset.length) {
        await tx.commit();
        return null;
      }
      const row = claim.recordset[0];
      const gen = await new sql.Request(tx).input('id', sql.UniqueIdentifier, row.GenerationId).query(`
        SELECT g.*,rc.Name AS SavedRendererName,rc.ModelId AS SavedRendererModelId,rc.Backend AS SavedRendererBackend,
               rc.RendererRevision AS SavedRendererRevision,rc.ImageDigest AS SavedRendererImageDigest,
               rc.ConfigurationJson AS SavedRendererConfigurationJson
        FROM dbo.Generations g
        JOIN dbo.RendererConfigurations rc ON rc.RendererConfigurationId=g.RendererConfigurationId
        WHERE g.GenerationId=@id;`);
      const generation = generationRow(gen.recordset[0]);
      generation.rendererConfiguration = {
        name: gen.recordset[0].SavedRendererName,
        modelId: gen.recordset[0].SavedRendererModelId,
        backend: gen.recordset[0].SavedRendererBackend,
        revision: gen.recordset[0].SavedRendererRevision,
        imageDigest: gen.recordset[0].SavedRendererImageDigest,
        configuration: JSON.parse(gen.recordset[0].SavedRendererConfigurationJson)
      };
      const attemptId = newId();
      const start = new Date();
      await new sql.Request(tx).input('id', sql.UniqueIdentifier, row.GenerationId).input('status', sql.VarChar(32), 'starting_renderer').input('started', sql.DateTime2(3), start).query('UPDATE dbo.Generations SET Status=@status,StartedAt=@started WHERE GenerationId=@id;');
      await tx.commit();
      return { jobId: row.JobId, generation, attemptId, leaseToken, workerLease };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function setJobRunning(claim) {
  assertProviderDispatchEnabled();
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const now = new Date();
      const workerLease = await new sql.Request(tx)
        .input('name', sql.NVarChar(80), workerLeaseName)
        .input('worker', sql.NVarChar(160), claim.workerLease.workerId)
        .input('token', sql.UniqueIdentifier, claim.workerLease.leaseToken)
        .query('SELECT 1 AS found FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();');
      if (!workerLease.recordset.length) throw workerLeaseError('worker_lease_lost', 'Worker lost the active control-plane lease before renderer submission.');
      const job = await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, claim.jobId)
        .input('lease', sql.UniqueIdentifier, claim.leaseToken)
        .query("SELECT AttemptCount,StartedAt FROM dbo.Jobs WITH (UPDLOCK,HOLDLOCK) WHERE JobId=@id AND LeaseToken=@lease AND Status='starting_renderer';");
      if (!job.recordset.length || Number(job.recordset[0].AttemptCount) !== 0) throw new Error('Worker no longer owns an unstarted job lease.');
      await new sql.Request(tx)
        .input('attempt', sql.UniqueIdentifier, claim.attemptId)
        .input('generation', sql.UniqueIdentifier, claim.generation.id)
        .input('number', sql.SmallInt, 1)
        .input('status', sql.VarChar(32), 'running')
        .input('hash', sql.Binary(32), claim.generation.submittedRequestHash ? bytes32(claim.generation.submittedRequestHash) : null)
        .input('started', sql.DateTime2(3), now)
        .query('INSERT dbo.GenerationAttempts(GenerationAttemptId,GenerationId,AttemptNumber,Status,SubmittedRequestSha256,StartedAt) VALUES(@attempt,@generation,@number,@status,@hash,@started);');
      await new sql.Request(tx)
        .input('job', sql.UniqueIdentifier, claim.jobId)
        .input('generation', sql.UniqueIdentifier, claim.generation.id)
        .input('lease', sql.UniqueIdentifier, claim.leaseToken)
        .input('status', sql.VarChar(32), 'running')
        .input('started', sql.DateTime2(3), now)
        .query("UPDATE dbo.Generations SET Status=@status,StartedAt=@started WHERE GenerationId=@generation AND Status='starting_renderer'; UPDATE dbo.Jobs SET Status=@status,AttemptCount=1,StartedAt=@started WHERE JobId=@job AND LeaseToken=@lease AND Status='starting_renderer' AND AttemptCount=0;");
      await tx.commit();
      return now;
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function completeJob(claim, result) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const workerLease = await new sql.Request(tx)
        .input('name', sql.NVarChar(80), workerLeaseName)
        .input('worker', sql.NVarChar(160), claim.workerLease.workerId)
        .input('token', sql.UniqueIdentifier, claim.workerLease.leaseToken)
        .query('SELECT 1 AS found FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();');
      if (!workerLease.recordset.length) throw workerLeaseError('worker_lease_lost', 'Worker no longer owns the active control-plane lease.');
      const job = await new sql.Request(tx).input('id', sql.UniqueIdentifier, claim.jobId).input('lease', sql.UniqueIdentifier, claim.leaseToken).query("SELECT 1 AS found FROM dbo.Jobs WITH (UPDLOCK,HOLDLOCK) WHERE JobId=@id AND LeaseToken=@lease AND Status='running';");
      if (!job.recordset.length) throw new Error('Worker no longer owns the running job lease.');
      const lineageAssets = new Map();
      for (const output of result.takes) {
        lineageAssets.set(output.audioAssetId, { type: 'generated_audio', output: output.name });
        if (output.scoreAssetId) lineageAssets.set(output.scoreAssetId, { type: 'generated_score', output: output.name });
        lineageAssets.set(output.receiptAssetId, { type: 'generation_receipt', output: output.name });
      }
      for (const [assetId, details] of lineageAssets) {
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, newId())
          .input('asset', sql.UniqueIdentifier, assetId)
          .input('sourceId', sql.UniqueIdentifier, claim.generation.id)
          .input('sourceType', sql.NVarChar(40), 'Generation')
          .input('kind', sql.NVarChar(80), details.type)
          .input('details', sql.NVarChar(sql.MAX), jsonText({ generationId: claim.generation.id, generationAttemptId: claim.attemptId, output: details.output }))
          .input('created', sql.DateTime2(3), result.completedAt)
          .input('song', sql.UniqueIdentifier, claim.generation.songId)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WHERE SourceEntityType=@sourceType AND SourceEntityId=@sourceId AND ChildAssetId=@asset AND DerivationType=@kind)
                  INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,NULL,@asset,@sourceType,@sourceId,@kind,@details,@created);
                  IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WHERE SongId=@song AND AssetId=@asset AND Role=@kind)
                  INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@kind,@created);`);
      }
      for (const output of result.takes) {
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, output.takeId)
          .input('song', sql.UniqueIdentifier, claim.generation.songId)
          .input('generation', sql.UniqueIdentifier, claim.generation.id)
          .input('attempt', sql.UniqueIdentifier, claim.attemptId)
          .input('audio', sql.UniqueIdentifier, output.audioAssetId)
          .input('score', sql.UniqueIdentifier, output.scoreAssetId)
          .input('receipt', sql.UniqueIdentifier, output.receiptAssetId)
          .input('name', sql.NVarChar(120), output.name)
          .input('createdAtSource', sql.NVarChar(40), 'renderer_completed')
          .input('created', sql.DateTime2(3), result.completedAt)
          .query('INSERT dbo.Takes(TakeId,SongId,GenerationId,GenerationAttemptId,AudioAssetId,ScoreAssetId,ReceiptAssetId,OutputName,CreatedAt,CreatedAtSource) VALUES(@id,@song,@generation,@attempt,@audio,@score,@receipt,@name,@created,@createdAtSource);');
        if (output.scoreAssetId) {
          await new sql.Request(tx)
            .input('id', sql.UniqueIdentifier, output.scoreId)
            .input('song', sql.UniqueIdentifier, claim.generation.songId)
            .input('generation', sql.UniqueIdentifier, claim.generation.id)
            .input('asset', sql.UniqueIdentifier, output.scoreAssetId)
            .input('format', sql.NVarChar(24), 'abc')
            .input('created', sql.DateTime2(3), result.completedAt)
            .query(`IF NOT EXISTS (SELECT 1 FROM dbo.Scores WHERE SongId=@song AND AssetId=@asset AND NotationFormat=@format)
                    INSERT dbo.Scores(ScoreId,SongId,GenerationId,AssetId,NotationFormat,CreatedAt) VALUES(@id,@song,@generation,@asset,@format,@created);`);
        }
      }
      const completedAt = result.completedAt;
      const receiptEnvelope = generationResultEnvelope(result.receipt, result.outcomeEvidence);
      await new sql.Request(tx)
        .input('generation', sql.UniqueIdentifier, claim.generation.id)
        .input('attempt', sql.UniqueIdentifier, claim.attemptId)
        .input('job', sql.UniqueIdentifier, claim.jobId)
        .input('status', sql.VarChar(32), 'succeeded')
        .input('receipt', sql.NVarChar(sql.MAX), jsonText(receiptEnvelope))
        .input('wall', sql.Decimal(14, 3), result.wallMs)
        .input('duration', sql.Decimal(14, 3), result.audioDurationMs)
        .input('rtf', sql.Decimal(14, 6), result.rtf)
        .input('completed', sql.DateTime2(3), completedAt)
        .query(`UPDATE dbo.GenerationAttempts SET Status=@status,CompletedAt=@completed,WallMs=@wall,AudioDurationMs=@duration,Rtf=@rtf,ReceiptJson=@receipt WHERE GenerationAttemptId=@attempt;
                UPDATE dbo.Generations SET Status=@status,EffectiveReceiptJson=@receipt,WallMs=@wall,AudioDurationMs=@duration,Rtf=@rtf,CompletedAt=@completed WHERE GenerationId=@generation;
                UPDATE dbo.Jobs SET Status=@status,CompletedAt=@completed WHERE JobId=@job;`);
      await tx.commit();
      return true;
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function failJob(claim, { code, message, outcomeUnknown = false }) {
  const status = outcomeUnknown ? 'outcome_unknown' : 'failed';
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const now = new Date();
      const workerLease = await new sql.Request(tx)
        .input('name', sql.NVarChar(80), workerLeaseName)
        .input('worker', sql.NVarChar(160), claim.workerLease.workerId)
        .input('token', sql.UniqueIdentifier, claim.workerLease.leaseToken)
        .query('SELECT 1 AS found FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();');
      if (!workerLease.recordset.length) throw workerLeaseError('worker_lease_lost', 'Worker no longer owns the active control-plane lease.');
      const job = await new sql.Request(tx)
        .input('job', sql.UniqueIdentifier, claim.jobId)
        .input('lease', sql.UniqueIdentifier, claim.leaseToken)
        .query("SELECT Status,AttemptCount,StartedAt FROM dbo.Jobs WITH (UPDLOCK,HOLDLOCK) WHERE JobId=@job AND LeaseToken=@lease AND Status IN ('starting_renderer','running');");
      // A previous success may have committed even if its acknowledgement was
      // lost. Never let this error path overwrite a terminal generation.
      if (!job.recordset.length) {
        await tx.commit();
        return { noOp: true };
      }
      const jobRow = job.recordset[0];
      const messageText = String(message).slice(0, 1900);
      if (Number(jobRow.AttemptCount) === 0) {
        await new sql.Request(tx)
          .input('attempt', sql.UniqueIdentifier, claim.attemptId)
          .input('generation', sql.UniqueIdentifier, claim.generation.id)
          .input('number', sql.SmallInt, 1)
          .input('status', sql.VarChar(32), status)
          .input('hash', sql.Binary(32), claim.generation.submittedRequestHash ? bytes32(claim.generation.submittedRequestHash) : null)
          .input('started', sql.DateTime2(3), jobRow.StartedAt || now)
          .input('completed', sql.DateTime2(3), now)
          .input('code', sql.NVarChar(100), code)
          .input('message', sql.NVarChar(2000), messageText)
          .query('INSERT dbo.GenerationAttempts(GenerationAttemptId,GenerationId,AttemptNumber,Status,SubmittedRequestSha256,StartedAt,CompletedAt,ErrorCode,ErrorMessage) VALUES(@attempt,@generation,@number,@status,@hash,@started,@completed,@code,@message);');
      } else {
        const attempt = await new sql.Request(tx)
          .input('attempt', sql.UniqueIdentifier, claim.attemptId)
          .query("SELECT 1 AS found FROM dbo.GenerationAttempts WITH (UPDLOCK,HOLDLOCK) WHERE GenerationAttemptId=@attempt AND Status IN ('starting_renderer','running');");
        if (!attempt.recordset.length) throw new Error('The active generation attempt is missing while failing its job.');
        await new sql.Request(tx)
          .input('attempt', sql.UniqueIdentifier, claim.attemptId)
          .input('status', sql.VarChar(32), status)
          .input('code', sql.NVarChar(100), code)
          .input('message', sql.NVarChar(2000), messageText)
          .input('completed', sql.DateTime2(3), now)
          .query("UPDATE dbo.GenerationAttempts SET Status=@status,ErrorCode=@code,ErrorMessage=@message,CompletedAt=@completed WHERE GenerationAttemptId=@attempt AND Status IN ('starting_renderer','running');");
      }
      await new sql.Request(tx)
        .input('job', sql.UniqueIdentifier, claim.jobId)
        .input('lease', sql.UniqueIdentifier, claim.leaseToken)
        .input('generation', sql.UniqueIdentifier, claim.generation.id)
        .input('status', sql.VarChar(32), status)
        .input('code', sql.NVarChar(100), code)
        .input('message', sql.NVarChar(2000), messageText)
        .input('completed', sql.DateTime2(3), now)
        .query(`UPDATE dbo.Jobs SET Status=@status,AttemptCount=1,LastError=@message,CompletedAt=@completed WHERE JobId=@job AND LeaseToken=@lease AND Status IN ('starting_renderer','running');
                UPDATE dbo.Generations SET Status='failed',FailureCode=@code,FailureMessage=@message,CompletedAt=@completed WHERE GenerationId=@generation AND Status IN ('starting_renderer','running');`);
      await tx.commit();
      return { noOp: false };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function markInterruptedJobsUnknown() {
  return withDb(async pool => {
    const result = await pool.request().query(`
      DECLARE @now datetime2(3)=SYSUTCDATETIME();
      UPDATE g SET Status='queued',StartedAt=NULL,CompletedAt=NULL
        FROM dbo.Generations g JOIN dbo.Jobs j ON j.GenerationId=g.GenerationId
        WHERE j.Status='starting_renderer' AND j.AttemptCount=0
          AND NOT EXISTS (SELECT 1 FROM dbo.GenerationAttempts a WHERE a.GenerationId=j.GenerationId);
      UPDATE dbo.Jobs SET Status='queued',WorkerId=NULL,LeaseToken=NULL,StartedAt=NULL,CompletedAt=NULL,LastError=NULL
        WHERE Status='starting_renderer' AND AttemptCount=0
          AND NOT EXISTS (SELECT 1 FROM dbo.GenerationAttempts a WHERE a.GenerationId=dbo.Jobs.GenerationId);
      UPDATE dbo.Generations SET Status='failed',FailureCode='outcome_unknown',FailureMessage='Worker restarted after renderer dispatch was armed; renderer has no result-retrieval or idempotency API. No retry was made.',CompletedAt=@now
        WHERE GenerationId IN (SELECT GenerationId FROM dbo.Jobs WHERE Status IN ('starting_renderer','running') AND AttemptCount=1);
      UPDATE dbo.GenerationAttempts SET Status='outcome_unknown',ErrorCode='outcome_unknown',ErrorMessage='Worker restarted after renderer dispatch was armed; no automatic retry was made.',CompletedAt=@now
        WHERE GenerationId IN (SELECT GenerationId FROM dbo.Jobs WHERE Status IN ('starting_renderer','running') AND AttemptCount=1)
          AND Status IN ('starting_renderer','running');
      UPDATE dbo.Jobs SET Status='outcome_unknown',LastError='Worker restarted after renderer dispatch was armed; no automatic retry was made.',CompletedAt=@now
        WHERE Status IN ('starting_renderer','running') AND AttemptCount=1;
      SELECT @@ROWCOUNT AS changed;`);
    return Number(result.recordset[0]?.changed || 0);
  });
}

export async function importCompletedGeneration(input) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const importedAt = new Date();
      const takesInput = input.takes || [{
        takeId: input.takeId,
        takeName: input.takeName,
        createdAt: input.completedAt,
        createdAtSource: input.completedAt ? 'source_completed' : 'database_imported',
        audioAssetId: input.audioAssetId,
        scoreAssetId: input.scoreAssetId,
        receiptAssetId: input.receiptAssetId
      }];
      const existing = await new sql.Request(tx).input('key', sql.NVarChar(200), input.idempotencyKey).query('SELECT * FROM dbo.Generations WITH (UPDLOCK,HOLDLOCK) WHERE IdempotencyKey=@key;');
      if (existing.recordset[0]) {
        const row = existing.recordset[0];
        if (hex32(row.RequestSha256) !== input.requestHash || row.SongId?.toLowerCase()!==input.songId?.toLowerCase() || row.ProjectId?.toLowerCase()!==input.projectId?.toLowerCase() || input.expectedSongPlan && row.GenerationId?.toLowerCase()!==input.generationId?.toLowerCase()) throw new Error('Acceptance import key already exists with different evidence or owner.');
        await tx.commit();
        return { generationId: row.GenerationId, reused: true };
      }
      await assertGenerationImportSources(tx,input,sql);
      const rendererId = await ensureRendererConfiguration(tx, input.renderer);
      const versionResult = await new sql.Request(tx).input('song', sql.UniqueIdentifier, input.songId).query('SELECT ISNULL(MAX(VersionNumber),0)+1 AS VersionNumber FROM dbo.PromptVersions WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
      const promptId = newId();
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, promptId)
        .input('song', sql.UniqueIdentifier, input.songId)
        .input('version', sql.Int, Number(versionResult.recordset[0].VersionNumber))
        .input('request', sql.NVarChar(sql.MAX), jsonText(input.requestJson))
        .input('hash', sql.Binary(32), bytes32(input.requestHash))
        .input('created', sql.DateTime2(3), importedAt)
        .query('INSERT dbo.PromptVersions(PromptVersionId,SongId,VersionNumber,RequestJson,RequestSha256,CreatedAt) VALUES(@id,@song,@version,@request,@hash,@created);');
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, input.generationId)
        .input('project', sql.UniqueIdentifier, input.projectId)
        .input('song', sql.UniqueIdentifier, input.songId)
        .input('prompt', sql.UniqueIdentifier, promptId)
        .input('renderer', sql.UniqueIdentifier, rendererId)
        .input('key', sql.NVarChar(200), input.idempotencyKey)
        .input('hash', sql.Binary(32), bytes32(input.requestHash))
        .input('submittedHash', sql.Binary(32), input.submittedRequestSha256 ? bytes32(input.submittedRequestSha256) : null)
        .input('abcHash', sql.Binary(32), input.submittedAbcSha256 ? bytes32(input.submittedAbcSha256) : null)
        .input('request', sql.NVarChar(sql.MAX), jsonText(input.requestJson))
        .input('settings', sql.NVarChar(sql.MAX), jsonText(input.submittedSettings))
        .input('receipt', sql.NVarChar(sql.MAX), input.receipt == null ? null : jsonText(input.receipt))
        .input('status', sql.VarChar(32), 'succeeded')
        .input('submitted', sql.DateTime2(3), input.submittedAt)
        .input('started', sql.DateTime2(3), input.startedAt || null)
        .input('completed', sql.DateTime2(3), input.completedAt)
        .input('wall', sql.Decimal(14, 3), input.wallMs)
        .input('duration', sql.Decimal(14, 3), input.audioDurationMs)
        .input('rtf', sql.Decimal(14, 6), input.rtf)
        .query(`INSERT dbo.Generations(GenerationId,ProjectId,SongId,PromptVersionId,RendererConfigurationId,IdempotencyKey,RequestSha256,SubmittedRequestSha256,SubmittedAbcSha256,RequestJson,SubmittedSettingsJson,EffectiveReceiptJson,Status,SubmittedAt,StartedAt,CompletedAt,WallMs,AudioDurationMs,Rtf)
                VALUES(@id,@project,@song,@prompt,@renderer,@key,@hash,@submittedHash,@abcHash,@request,@settings,@receipt,@status,@submitted,@started,@completed,@wall,@duration,@rtf);`);
      const attemptId = newId();
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, attemptId)
        .input('generation', sql.UniqueIdentifier, input.generationId)
        .input('status', sql.VarChar(32), 'succeeded')
        .input('hash', sql.Binary(32), input.submittedRequestSha256 ? bytes32(input.submittedRequestSha256) : null)
        .input('started', sql.DateTime2(3), input.startedAt || null)
        .input('completed', sql.DateTime2(3), input.completedAt)
        .input('wall', sql.Decimal(14, 3), input.wallMs)
        .input('duration', sql.Decimal(14, 3), input.audioDurationMs)
        .input('rtf', sql.Decimal(14, 6), input.rtf)
        .input('receipt', sql.NVarChar(sql.MAX), input.receipt == null ? null : jsonText(input.receipt))
        .query('INSERT dbo.GenerationAttempts(GenerationAttemptId,GenerationId,AttemptNumber,Status,SubmittedRequestSha256,StartedAt,CompletedAt,WallMs,AudioDurationMs,Rtf,ReceiptJson) VALUES(@id,@generation,1,@status,@hash,@started,@completed,@wall,@duration,@rtf,@receipt);');
      const jobId = newId();
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, jobId)
        .input('generation', sql.UniqueIdentifier, input.generationId)
        .input('created', sql.DateTime2(3), importedAt)
        .input('started', sql.DateTime2(3), input.startedAt || null)
        .input('completed', sql.DateTime2(3), input.completedAt || null)
        .query(`INSERT dbo.Jobs(JobId,GenerationId,Status,AttemptCount,QueuedAt,StartedAt,CompletedAt) VALUES(@id,@generation,'succeeded',1,@created,@started,@completed);`);
      for (const take of takesInput) {
        const takeCreatedAt = take.createdAt || input.completedAt || importedAt;
        const takeCreatedAtSource = take.createdAtSource || (input.completedAt ? 'source_completed' : 'database_imported');
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, take.takeId)
          .input('song', sql.UniqueIdentifier, input.songId)
          .input('generation', sql.UniqueIdentifier, input.generationId)
          .input('attempt', sql.UniqueIdentifier, attemptId)
          .input('audio', sql.UniqueIdentifier, take.audioAssetId)
          .input('score', sql.UniqueIdentifier, take.scoreAssetId)
          .input('receiptAsset', sql.UniqueIdentifier, take.receiptAssetId)
          .input('name', sql.NVarChar(120), take.takeName)
          .input('createdAtSource', sql.NVarChar(40), takeCreatedAtSource)
          .input('created', sql.DateTime2(3), takeCreatedAt)
          .query('INSERT dbo.Takes(TakeId,SongId,GenerationId,GenerationAttemptId,AudioAssetId,ScoreAssetId,ReceiptAssetId,OutputName,CreatedAt,CreatedAtSource) VALUES(@id,@song,@generation,@attempt,@audio,@score,@receiptAsset,@name,@created,@createdAtSource);');
        if (take.scoreAssetId) {
          await new sql.Request(tx)
            .input('id', sql.UniqueIdentifier, newId())
            .input('song', sql.UniqueIdentifier, input.songId)
            .input('generation', sql.UniqueIdentifier, input.generationId)
            .input('asset', sql.UniqueIdentifier, take.scoreAssetId)
            .input('format', sql.NVarChar(24), 'abc')
            .input('created', sql.DateTime2(3), takeCreatedAt)
            .query(`IF NOT EXISTS (SELECT 1 FROM dbo.Scores WHERE SongId=@song AND AssetId=@asset AND NotationFormat=@format)
                    INSERT dbo.Scores(ScoreId,SongId,GenerationId,AssetId,NotationFormat,CreatedAt) VALUES(@id,@song,@generation,@asset,@format,@created);`);
        }
      }
      const derivedAssets = [
        ...takesInput.flatMap(take => [
          [take.audioAssetId, 'generated_audio'],
          [take.scoreAssetId, 'generated_score'],
          [take.receiptAssetId, input.evidenceClass || (input.receipt == null ? 'original_library_record' : 'generation_receipt')]
        ]),
        ...(input.otherAssetIds || []).map(assetId => [assetId, 'preserved_library_artifact'])
      ].filter(([assetId]) => assetId);
      for (const [assetId, kind] of derivedAssets) {
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, newId())
          .input('asset', sql.UniqueIdentifier, assetId)
          .input('sourceType', sql.NVarChar(40), 'Generation')
          .input('sourceId', sql.UniqueIdentifier, input.generationId)
          .input('kind', sql.NVarChar(80), kind)
          .input('details', sql.NVarChar(sql.MAX), jsonText({ imported: true, originalSubmittedAt: input.submittedAt?.toISOString() || null, originalCompletedAt: input.completedAt?.toISOString() || null, importedAt: importedAt.toISOString() }))
          .input('created', sql.DateTime2(3), input.completedAt || importedAt)
          .input('song', sql.UniqueIdentifier, input.songId)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WHERE SourceEntityType=@sourceType AND SourceEntityId=@sourceId AND ChildAssetId=@asset AND DerivationType=@kind)
                  INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,NULL,@asset,@sourceType,@sourceId,@kind,@details,@created);
                  IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WHERE SongId=@song AND AssetId=@asset AND Role=@kind)
                  INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@kind,@created);`);
      }
      await tx.commit();
      return { generationId: input.generationId, attemptId, jobId, reused: false };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}
