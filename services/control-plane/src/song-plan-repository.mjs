import { assertDelegatedCompositionPublicationInTransaction } from './delegated-composition-publication.mjs';
import { assertAudioPlanCheckpointInTransaction } from './plan-audio-step-publication.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import { withDb, sql, timedQuery } from './sql.mjs';
import { HttpError, newId, requireUuid, stableJson } from './domain.mjs';
import { blankSongPlan } from './song-plan.mjs';
import { validateV3SourceLocksInTransaction } from './phase-a-repository.mjs';
import { assertSongPlanPublicationMatches, songPlanDocumentHash, validateSongPlanPublication } from './song-plan-publication.mjs';
import { validateSourceSelectionManifest } from './source-selection-manifest.mjs';
import { validateSongRootDependencies } from './song-root-dependencies.mjs';
import {validateProductionArchive} from './production-archive.mjs';
import {productionHash,validateProductionDecision} from './production-decision.mjs';

function revisionRow(row) {
  if (!row) return null;
  return {
    id: row.PlanRevisionId,
    songPlanId: row.PlanId,
    revisionNumber: Number(row.VersionNumber),
    parentRevisionId: row.ParentRevisionId,
    schemaVersion: Number(row.SchemaVersion),
    document: JSON.parse(row.DocumentJson),
    origin: row.Origin,
    summary: row.Summary,
    restoreFromRevisionId: row.RestoreFromRevisionId,
    createdAt: row.CreatedAt
  };
}

function songPlanRow(row) {
  if (!row) return null;
  const currentRevision = revisionRow(row);
  const undoTarget = row.UndoRevisionId ? {
    id: row.UndoRevisionId,
    songPlanId: row.PlanId,
    revisionNumber: Number(row.UndoVersionNumber),
    parentRevisionId: row.UndoParentRevisionId,
    schemaVersion: Number(row.UndoSchemaVersion),
    document: JSON.parse(row.UndoDocumentJson),
    origin: row.UndoOrigin,
    summary: row.UndoSummary,
    restoreFromRevisionId: row.UndoRestoreFromRevisionId,
    createdAt: row.UndoCreatedAt
  } : null;
  return {
    songPlanId: row.PlanId,
    songId: row.SongId,
    createdAt: row.PlanCreatedAt,
    updatedAt: row.PlanUpdatedAt,
    currentRevision,
    ...(undoTarget ? { undoTarget } : {})
  };
}

const planSelect = `
  SELECT p.PlanId,p.SongId,p.CreatedAt AS PlanCreatedAt,p.UpdatedAt AS PlanUpdatedAt,
         c.PlanRevisionId,c.VersionNumber,c.ParentRevisionId,c.SchemaVersion,c.DocumentJson,c.Origin,c.Summary,c.RestoreFromRevisionId,c.CreatedAt,
         u.PlanRevisionId AS UndoRevisionId,u.VersionNumber AS UndoVersionNumber,u.ParentRevisionId AS UndoParentRevisionId,
         u.SchemaVersion AS UndoSchemaVersion,
         u.DocumentJson AS UndoDocumentJson,u.Origin AS UndoOrigin,u.Summary AS UndoSummary,
         u.RestoreFromRevisionId AS UndoRestoreFromRevisionId,u.CreatedAt AS UndoCreatedAt
  FROM dbo.SongPlans p
  JOIN dbo.PlanRevisions c ON c.PlanId=p.PlanId AND c.PlanRevisionId=p.CurrentRevisionId
  LEFT JOIN dbo.PlanRevisions u ON u.PlanId=p.PlanId AND u.PlanRevisionId=c.ParentRevisionId`;

const publicationSelect = `SELECT pub.PublicationId,pub.SchemaVersion AS PublicationSchemaVersion,pub.SongId,pub.OperationId,
    pub.BaseRevisionId,pub.CandidateManifestHash,pub.Purpose,pub.DocumentHash,pub.CreatedAt AS PublishedAt,
    pr.PlanId,pr.PlanRevisionId,pr.VersionNumber,pr.ParentRevisionId,pr.SchemaVersion,pr.DocumentJson,
    pr.Origin,pr.Summary,pr.RestoreFromRevisionId,pr.CreatedAt
  FROM dbo.SongPlanPublications pub
  LEFT JOIN dbo.PlanRevisions pr ON pr.PlanId=pub.PlanId AND pr.PlanRevisionId=pub.PlanRevisionId`;

function verifiedPublication(row, expected, documentHash = null) {
  const publication = {
    schemaVersion: Number(row.PublicationSchemaVersion), publicationId: row.PublicationId?.toLowerCase(),
    songId: row.SongId?.toLowerCase(), operationId: row.OperationId?.toLowerCase(),
    baseRevisionId: row.BaseRevisionId?.toLowerCase(), candidateManifestHash: row.CandidateManifestHash,
    purpose: row.Purpose, documentHash: row.DocumentHash,
    planRevisionId: row.PlanRevisionId?.toLowerCase(), createdAt: row.PublishedAt
  };
  assertSongPlanPublicationMatches(expected, publication, documentHash);
  const publishedRevision = row.PlanRevisionId && revisionRow(row);
  if (!publishedRevision || publishedRevision.parentRevisionId?.toLowerCase() !== publication.baseRevisionId
      || songPlanDocumentHash(publishedRevision.document) !== publication.documentHash) {
    throw new HttpError(409, 'song_publication_integrity_failed', 'The exact saved revision no longer matches its immutable publication receipt.');
  }
  return { publication: { ...publication, status: 'saved' }, publishedRevision };
}

/** Null means an actual successful lookup found no committed tuple. Read errors
 * propagate; callers must not interpret a storage outage as permission to retry. */
export async function getSongPlanPublication({ songId, publication }, { database = withDb, Sql = sql } = {}) {
  const expected = validateSongPlanPublication(publication, { songId });
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, expected.songId)
      .input('publication', Sql.UniqueIdentifier, expected.publicationId)
      .query(`${publicationSelect} WHERE pub.SongId=@song AND pub.PublicationId=@publication;`);
    if (!result.recordset[0]) return null;
    const receipt = verifiedPublication(result.recordset[0], expected);
    const currentResult = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, expected.songId)
      .query(`${planSelect} WHERE p.SongId=@song;`);
    const currentPlan = songPlanRow(currentResult.recordset[0]);
    if (!currentPlan || currentPlan.songPlanId.toLowerCase() !== receipt.publishedRevision.songPlanId.toLowerCase()) {
      throw new HttpError(409, 'song_publication_integrity_failed', 'The saved publication is no longer attached to its Song Plan.');
    }
    return { ...currentPlan, ...receipt };
  });
}

function publicationReadbackPending(publication) {
  return new HttpError(503, 'song_publication_readback_pending', 'Publication outcome requires exact saved-revision readback. Recover this publication; do not create a new operation.', {
    publicationId: publication.publicationId, publicationStatus: 'committed_readback_pending', outcome: 'unknown'
  });
}

/** An archive is a pointer into this Song's immutable revision history, not a
 * flag that relaxes validation of a live production decision. New pointers may
 * only archive the current accepted applied receipt; inherited pointers must
 * remain exact. Historical restores must already have passed exact-document
 * restoration validation before supplying verifiedRestoreRevisionId. */
export async function assertSongPlanProductionArchiveInTransaction({tx,Sql=sql,songId,currentPlan,document,verifiedRestoreRevisionId=null}){
  const current=currentPlan?.currentRevision,prior=current?.document?.productionArchive,next=document.productionArchive;
  if(prior===undefined&&next===undefined)return true;
  const fail=message=>{throw new HttpError(409,'production_archive_changed',message);};
  if(!current?.id||!currentPlan?.songPlanId)fail('The production archive requires the locked current Song revision.');
  if(next===undefined){if(verifiedRestoreRevisionId)return true;fail('Retain the inherited production archive when editing this Song.');}
  const archive=validateProductionArchive(next);
  const unchanged=prior!==undefined&&stableJson(prior)===stableJson(archive);
  if(!unchanged&&!verifiedRestoreRevisionId){
    if(requireUuid(archive.sourceRevisionId,'sourceRevisionId')!==requireUuid(current.id,'currentRevisionId')||!current.document.production?.application)fail('A new production archive must identify the applied receipt in the current base revision.');
    if(productionHash(current.document.production)!==archive.productionHash||productionHash(current.document.production.application)!==archive.applicationHash)fail('The archive hashes differ from the current applied production receipt.');
    if(document.production&&productionHash(document.production)===archive.productionHash)fail('An archived receipt cannot remain the active applied production decision.');
  }
  const result=await new Sql.Request(tx)
    .input('song',Sql.UniqueIdentifier,songId).input('plan',Sql.UniqueIdentifier,currentPlan.songPlanId)
    .input('archiveRevision',Sql.UniqueIdentifier,archive.sourceRevisionId).input('currentVersion',Sql.Int,current.revisionNumber)
    .input('restoreRevision',Sql.UniqueIdentifier,verifiedRestoreRevisionId)
    .query(`SELECT pr.PlanRevisionId,pr.PlanId,pr.VersionNumber,pr.DocumentJson,p.SongId
      FROM dbo.PlanRevisions pr WITH(UPDLOCK,HOLDLOCK)
      JOIN dbo.SongPlans p WITH(UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId
      WHERE p.SongId=@song AND p.PlanId=@plan AND pr.PlanRevisionId=@archiveRevision AND pr.VersionNumber<=@currentVersion
        AND (@restoreRevision IS NULL OR pr.VersionNumber<(SELECT restored.VersionNumber FROM dbo.PlanRevisions restored WITH(UPDLOCK,HOLDLOCK)
          WHERE restored.PlanId=@plan AND restored.PlanRevisionId=@restoreRevision));`);
  const row=result.recordset[0];
  if(!row||String(row.SongId).toLowerCase()!==songId.toLowerCase()||String(row.PlanId).toLowerCase()!==currentPlan.songPlanId.toLowerCase()||String(row.PlanRevisionId).toLowerCase()!==archive.sourceRevisionId.toLowerCase()||!Number.isSafeInteger(Number(row.VersionNumber))||Number(row.VersionNumber)>current.revisionNumber)fail('The archived applied revision does not belong to this Song history.');
  const archivedDocument=JSON.parse(row.DocumentJson),production=archivedDocument.production;
  if(!production?.application||productionHash(production)!==archive.productionHash||productionHash(production.application)!==archive.applicationHash)fail('The immutable archived revision differs from its exact decision or application hashes.');
  // Resolve the historical immutable snapshots, not today's corrected source
  // set, so a valid owner-supplied per-source role remains valid on reopen.
  const referenceIds=[...new Set((production.materials??[]).flatMap(material=>(material.sourceReferences??[]).map(reference=>reference.referenceId)))];
  let references=[];
  if(referenceIds.length){
    const snapshots=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('archiveReferences',Sql.NVarChar(Sql.MAX),stableJson(referenceIds))
      .query(`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
        WHERE r.SongId=@song AND r.ReferenceId IN(SELECT TRY_CONVERT(uniqueidentifier,[value]) FROM OPENJSON(@archiveReferences));`);
    references=snapshots.recordset.map(reference=>({...JSON.parse(reference.SnapshotJson),id:String(reference.ReferenceId).toLowerCase(),contentHash:reference.ContentHash,createdAt:reference.CreatedAt}));
    if(references.length!==referenceIds.length)fail('The original archived source snapshots are no longer available in this Song.');
  }
  validateProductionDecision(production,{document:archivedDocument,references,songId});
  return true;
}

export async function validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass = sql.Request }) {
  await validateV3SourceLocksInTransaction({ tx, songId, document, RequestClass });
  if (document.sourceSelectionManifest !== undefined) {
    const manifest = validateSourceSelectionManifest(document.sourceSelectionManifest);
    const result = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('selections', sql.NVarChar(sql.MAX), stableJson(manifest.selections))
      .query(`WITH Selections AS (
          SELECT selectionId,assetId FROM OPENJSON(@selections)
          WITH (selectionId uniqueidentifier '$.id',assetId uniqueidentifier '$.asset.assetId')
        )
        SELECT s.selectionId,a.AssetId,a.ContentType,CONVERT(varchar(64),a.Sha256,2) AS AssetSha256,
          CASE WHEN sa.SongId IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS IsLinked,
          COALESCE(saa.DecodeSampleRateHz,ar.SampleRateHz,pp.SampleRateHz,
            TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz'))) AS DecodedSampleRateHz,
          COALESCE(saa.SampleCount,ar.SampleCount,pp.SampleCount,
            TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount'))) AS DecodedSampleCount,
          COALESCE(ar.Channels,pp.Channels,TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.channels')),a.Channels) AS DecodedChannels
        FROM Selections s
        LEFT JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=s.assetId
        LEFT JOIN dbo.SongAssets sa WITH (UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId AND sa.SongId=@song
        LEFT JOIN dbo.SongAudioAssets saa WITH (UPDLOCK,HOLDLOCK) ON saa.AssetId=a.AssetId AND saa.SongId=@song
        OUTER APPLY (SELECT TOP (1) r.SampleRateHz,r.SampleCount,r.Channels FROM dbo.SongArrangementRenders r WITH (UPDLOCK,HOLDLOCK)
          WHERE r.SongId=@song AND r.AssetId=a.AssetId ORDER BY r.CreatedAt DESC) ar
        OUTER APPLY (SELECT TOP (1) p.SampleRateHz,p.SampleCount,p.Channels FROM dbo.SongPartPerformances p WITH (UPDLOCK,HOLDLOCK)
          WHERE p.SongId=@song AND p.AudioAssetId=a.AssetId AND p.Status='completed' ORDER BY p.CompletedAt DESC) pp;`);
    const rows = new Map(result.recordset.map(row => [row.selectionId.toLowerCase(), row]));
    for (const selection of manifest.selections) {
      const row = rows.get(selection.id.toLowerCase());
      const invalid = reason => ({ kind: 'source_selection', resourceId: selection.id, assetId: selection.asset.assetId, reason });
      if (!row?.AssetId) return invalid('asset_not_found');
      if (!row.IsLinked) return invalid('asset_not_linked_to_song');
      if (!String(row.ContentType).toLowerCase().startsWith('audio/')) return invalid('asset_not_audio_content');
      if (String(row.AssetSha256).toLowerCase() !== selection.asset.sha256) return invalid('asset_sha256_changed');
      const { frameCount, sampleRateHz, channels } = selection.asset.decoded;
      if (Number(row.DecodedSampleCount) !== frameCount || Number(row.DecodedSampleRateHz) !== sampleRateHz || Number(row.DecodedChannels) !== channels) {
        return invalid('decoded_identity_changed_or_unavailable');
      }
    }
  }
  const assetIds = [...new Set(document.sectionDefinitions
    .map(definition => definition.abc.assetId)
    .filter(Boolean)
    .map(assetId => assetId.toLowerCase()))];
  for (const assetId of assetIds) {
    const result = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, assetId)
      .query(`SELECT a.AssetId,a.ContentType,
                     CASE WHEN sa.SongId IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS IsLinked
              FROM dbo.Assets a WITH (UPDLOCK,HOLDLOCK)
              LEFT JOIN dbo.SongAssets sa WITH (UPDLOCK,HOLDLOCK)
                ON sa.AssetId=a.AssetId AND sa.SongId=@song
              WHERE a.AssetId=@asset;`);
    const row = result.recordset[0];
    if (!row) return { assetId, reason: 'asset_not_found' };
    if (!row.IsLinked) return { assetId, reason: 'asset_not_linked_to_song' };
    if (typeof row.ContentType !== 'string' || !row.ContentType.toLowerCase().startsWith('text/x-abc')) {
      return { assetId, reason: 'asset_not_abc_content' };
    }
  }

  if (document.arrangement) {
    const trackKindById = new Map(document.arrangement.tracks.map(track => [track.id.toLowerCase(), track.kind]));
    const clipsWithTrackKind = document.arrangement.clips.map(clip => ({
      ...clip,
      trackKind: trackKindById.get(clip.trackId.toLowerCase()) ?? null
    }));
    const clipsJson = JSON.stringify(clipsWithTrackKind);
    const result = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('clips', sql.NVarChar(sql.MAX), clipsJson)
      .query(`WITH Clips AS (
              SELECT sourceAssetId,sourceSha256,sourceSampleRateHz,startSample,endSample,
                       takeId,audioRegionId,flipCandidateId,previewCandidateId,performanceJobId,trackKind
                FROM OPENJSON(@clips) WITH (
                  sourceAssetId uniqueidentifier '$.source.assetId',
                  sourceSha256 varchar(64) '$.source.sha256',
                  sourceSampleRateHz int '$.source.sampleRateHz',
                  startSample bigint '$.source.startSample',
                  endSample bigint '$.source.endSample',
                  takeId uniqueidentifier '$.source.takeId',
                  audioRegionId uniqueidentifier '$.source.audioRegionId',
                  flipCandidateId uniqueidentifier '$.source.flipCandidateId',
                  previewCandidateId uniqueidentifier '$.source.previewCandidateId',
                  performanceJobId uniqueidentifier '$.source.performanceJobId',
                  trackKind varchar(32) '$.trackKind'
                )
              )
              SELECT c.sourceAssetId,c.sourceSha256,c.sourceSampleRateHz,c.startSample,c.endSample,c.trackKind,c.performanceJobId,
                     a.AssetId,a.ContentType,CONVERT(varchar(64),a.Sha256,2) AS AssetSha256,
                     CASE WHEN sa.SongId IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS IsLinked,
                     saa.Role AS SongAudioRole,
                     COALESCE(saa.DecodeSampleRateHz, ar.SampleRateHz, pp.SampleRateHz,
                       CASE WHEN JSON_VALUE(a.MetadataJson,'$.role') IN ('generated_audio','arrangement_render')
                                  AND TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount')) > 0
                                  AND TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz')) > 0
                            THEN TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz')) END) AS DecodedSampleRateHz,
                     COALESCE(saa.SampleCount, ar.SampleCount, pp.SampleCount,
                       CASE WHEN JSON_VALUE(a.MetadataJson,'$.role') IN ('generated_audio','arrangement_render')
                                  AND TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount')) > 0
                                  AND TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz')) > 0
                            THEN TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount')) END) AS DecodedSampleCount,
                     CASE WHEN c.takeId IS NULL OR EXISTS (
                       SELECT 1 FROM dbo.Takes t WITH (UPDLOCK,HOLDLOCK)
                       WHERE t.SongId=@song AND t.TakeId=c.takeId AND t.AudioAssetId=c.sourceAssetId
                     ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS TakeReferenceValid,
                     CASE WHEN c.audioRegionId IS NULL OR EXISTS (
                       SELECT 1 FROM dbo.AudioRegions r WITH (UPDLOCK,HOLDLOCK)
                       WHERE r.SongId=@song AND r.RegionId=c.audioRegionId
                         AND (
                           (c.flipCandidateId IS NULL AND r.SourceAssetId=c.sourceAssetId)
                           OR (c.flipCandidateId IS NOT NULL AND EXISTS (
                             SELECT 1 FROM dbo.FlipCandidates f WITH (UPDLOCK,HOLDLOCK)
                             JOIN dbo.FlipSets fs WITH (UPDLOCK,HOLDLOCK)
                               ON fs.SongId=f.SongId AND fs.FlipSetId=f.FlipSetId
                             WHERE f.SongId=@song AND f.CandidateId=c.flipCandidateId
                               AND f.AssetId=c.sourceAssetId AND fs.RegionId=r.RegionId
                           ))
                         )
                     ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS AudioRegionReferenceValid,
                     CASE WHEN c.flipCandidateId IS NULL OR EXISTS (
                       SELECT 1 FROM dbo.FlipCandidates f WITH (UPDLOCK,HOLDLOCK)
                       WHERE f.SongId=@song AND f.CandidateId=c.flipCandidateId AND f.AssetId=c.sourceAssetId
                     ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS FlipCandidateReferenceValid,
                     CASE WHEN c.previewCandidateId IS NULL OR EXISTS (
                       SELECT 1 FROM dbo.PreviewCandidates pc WITH (UPDLOCK,HOLDLOCK)
                       JOIN dbo.Generations g WITH (UPDLOCK,HOLDLOCK)
                         ON g.GenerationId=pc.GenerationId AND g.SongId=pc.SongId AND g.Status='succeeded'
                       JOIN dbo.Takes t WITH (UPDLOCK,HOLDLOCK)
                         ON t.GenerationId=pc.GenerationId AND t.SongId=@song AND t.AudioAssetId=c.sourceAssetId
                       WHERE pc.SongId=@song AND pc.CandidateId=c.previewCandidateId
                     ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS PreviewCandidateReferenceValid,
                     CASE WHEN c.performanceJobId IS NULL OR pp.PartPerformanceId IS NOT NULL THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS PerformanceReferenceValid
              FROM Clips c
              LEFT JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=c.sourceAssetId
              LEFT JOIN dbo.SongAssets sa WITH (UPDLOCK,HOLDLOCK)
                ON sa.AssetId=c.sourceAssetId AND sa.SongId=@song
              LEFT JOIN dbo.SongAudioAssets saa WITH (UPDLOCK,HOLDLOCK)
                ON saa.AssetId=c.sourceAssetId AND saa.SongId=@song
              OUTER APPLY (
                SELECT TOP (1) render.SampleRateHz,render.SampleCount
                FROM dbo.SongArrangementRenders render WITH (UPDLOCK,HOLDLOCK)
                WHERE render.SongId=@song AND render.AssetId=c.sourceAssetId
                ORDER BY render.CreatedAt DESC
              ) ar
              OUTER APPLY (
                SELECT TOP (1) job.PartPerformanceId,job.SampleRateHz,job.SampleCount
                FROM dbo.SongPartPerformances job WITH (UPDLOCK,HOLDLOCK)
                WHERE job.SongId=@song AND job.AudioAssetId=c.sourceAssetId AND job.Status='completed'
                  AND (c.performanceJobId IS NULL OR job.PartPerformanceId=c.performanceJobId)
                ORDER BY job.CompletedAt DESC
              ) pp;`);
    for (const row of result.recordset) {
      const assetId = row.sourceAssetId;
      const base = { kind: 'arrangement_asset', resourceId: assetId };
      if (!row.AssetId) return { ...base, reason: 'asset_not_found' };
      if (!row.IsLinked) return { ...base, reason: 'asset_not_linked_to_song' };
      if (typeof row.ContentType !== 'string' || !row.ContentType.toLowerCase().startsWith('audio/')) {
        return { ...base, reason: 'asset_not_audio_content' };
      }
      if (row.SongAudioRole === 'estimated_stem' && row.trackKind !== 'estimated_stem') {
        return { ...base, reason: 'estimated_stem_track_required' };
      }
      if (row.trackKind === 'estimated_stem' && row.SongAudioRole !== 'estimated_stem') {
        return { ...base, reason: 'estimated_stem_asset_required' };
      }
      if (String(row.AssetSha256).toLowerCase() !== String(row.sourceSha256).toLowerCase()) {
        return { ...base, reason: 'asset_sha256_changed' };
      }
      const sampleCount = row.DecodedSampleCount == null ? null : Number(row.DecodedSampleCount);
      const sampleRateHz = row.DecodedSampleRateHz == null ? null : Number(row.DecodedSampleRateHz);
      if (!Number.isSafeInteger(sampleCount) || sampleCount < 1 || !Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1) {
        return { ...base, reason: 'decoded_sample_count_unavailable' };
      }
      if (sampleRateHz !== Number(row.sourceSampleRateHz)) return { ...base, reason: 'decoded_sample_rate_mismatch' };
      if (Number(row.startSample) < 0 || Number(row.endSample) <= Number(row.startSample) || Number(row.endSample) > sampleCount) {
        return { ...base, reason: 'source_range_out_of_bounds', sampleCount };
      }
      if (!row.TakeReferenceValid) return { ...base, reason: 'take_reference_mismatch' };
      if (!row.AudioRegionReferenceValid) return { ...base, reason: 'audio_region_reference_mismatch' };
      if (!row.FlipCandidateReferenceValid) return { ...base, reason: 'flip_candidate_reference_mismatch' };
      if (!row.PreviewCandidateReferenceValid) return { ...base, reason: 'preview_candidate_reference_mismatch' };
      if (row.performanceJobId && !row.PerformanceReferenceValid) return { ...base, reason: 'performance_reference_mismatch' };
    }

    const compositionRevisionId = document.arrangement.grid.sourceCompositionRevisionId;
    if (compositionRevisionId) {
      const revision = await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('revision', sql.UniqueIdentifier, compositionRevisionId)
        .query(`SELECT pr.SchemaVersion,pr.DocumentJson
                FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId
                WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;`);
      const sourceDocument = revision.recordset[0]?.DocumentJson ? JSON.parse(revision.recordset[0].DocumentJson) : null;
      if (!sourceDocument) return { kind: 'arrangement_grid', resourceId: compositionRevisionId, reason: 'composition_revision_not_in_song' };
      if (Number(revision.recordset[0].SchemaVersion) !== 2 || !sourceDocument.composition) {
        return { kind: 'arrangement_grid', resourceId: compositionRevisionId, reason: 'composition_not_found_in_revision' };
      }
    }
  }
  return null;
}

export async function validateSongPlanContextReferencesInTransaction({ tx, songId, document, RequestClass = sql.Request }) {
  for (const direction of document.previewDirections || []) {
    const sourceSongId = direction.sourceSongId || songId;
    const sourceSectionDefinitionId = direction.sourceSectionDefinitionId || direction.sectionDefinitionId;
    const request = new RequestClass(tx)
      .input('sourceSong', sql.UniqueIdentifier, sourceSongId)
      .input('set', sql.UniqueIdentifier, direction.previewSetId)
      .input('revision', sql.UniqueIdentifier, direction.sourcePlanRevisionId)
      .input('definition', sql.UniqueIdentifier, sourceSectionDefinitionId);
    const result = direction.candidateId == null
      ? await request.query(`SELECT p.PreviewSetId
              FROM dbo.PreviewSets p WITH (UPDLOCK,HOLDLOCK)
              WHERE p.SongId=@sourceSong AND p.PreviewSetId=@set AND p.SourcePlanRevisionId=@revision
                AND p.SectionDefinitionId=@definition;`)
      : await request
        .input('candidate', sql.UniqueIdentifier, direction.candidateId)
        .query(`SELECT p.PreviewSetId,c.CandidateId
              FROM dbo.PreviewSets p WITH (UPDLOCK,HOLDLOCK)
              JOIN dbo.PreviewCandidates c WITH (UPDLOCK,HOLDLOCK)
                ON c.SongId=p.SongId AND c.PreviewSetId=p.PreviewSetId
              JOIN dbo.Generations g WITH (UPDLOCK,HOLDLOCK) ON g.GenerationId=c.GenerationId
              WHERE p.SongId=@sourceSong AND p.PreviewSetId=@set AND p.SourcePlanRevisionId=@revision
                AND p.SectionDefinitionId=@definition AND c.CandidateId=@candidate AND g.Status='succeeded';`);
    if (!result.recordset.length) {
      return {
        kind: 'preview_direction', resourceId: direction.candidateId || direction.previewSetId,
        reason: direction.candidateId == null ? 'preview_set_source_mismatch' : 'candidate_not_succeeded_for_preview_source'
      };
    }
  }

  for (const inspiration of document.inspirations || []) {
    const result = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('region', sql.UniqueIdentifier, inspiration.audioRegionId)
      .input('role', sql.VarChar(32), inspiration.role)
      .query(`SELECT RegionId FROM dbo.AudioRegions WITH (UPDLOCK,HOLDLOCK)
              WHERE SongId=@song AND RegionId=@region AND Intent='inspiration' AND InspirationRole=@role;`);
    if (!result.recordset.length) {
      return { kind: 'inspiration', resourceId: inspiration.audioRegionId, reason: 'region_not_inspiration_for_song' };
    }
  }
  return null;
}

export async function getSongPlan(songId) {
  return withDb(async pool => {
    const request = pool.request().input('song', sql.UniqueIdentifier, songId);
    const result = await timedQuery(request, `${planSelect} WHERE p.SongId=@song;`, 'song_plan.current');
    return songPlanRow(result.recordset[0]);
  });
}

export async function createSongPlan(songId) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const song = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query('SELECT SongId FROM dbo.Songs WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
      if (!song.recordset.length) {
        await tx.rollback();
        return null;
      }
      const existing = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .query('SELECT PlanId FROM dbo.SongPlans WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song;');
      if (existing.recordset.length) {
        await tx.commit();
        return { conflict: true };
      }

      const now = new Date();
      const planId = newId();
      const revisionId = newId();
      const document = blankSongPlan();
      await new sql.Request(tx)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('song', sql.UniqueIdentifier, songId)
        .input('now', sql.DateTime2(3), now)
        .query('INSERT dbo.SongPlans(PlanId,SongId,CurrentRevisionId,CreatedAt,UpdatedAt) VALUES(@plan,@song,NULL,@now,@now);');
      await new sql.Request(tx)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('version', sql.Int, 1)
        .input('schemaVersion', sql.SmallInt, document.schemaVersion)
        .input('document', sql.NVarChar(sql.MAX), stableJson(document))
        .input('origin', sql.NVarChar(32), 'user_edit')
        .input('summary', sql.NVarChar(1000), 'Initial blank plan')
        .input('now', sql.DateTime2(3), now)
        .query(`INSERT dbo.PlanRevisions(PlanRevisionId,PlanId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt)
                VALUES(@revision,@plan,@version,NULL,@schemaVersion,@document,@origin,@summary,NULL,@now);`);
      await new sql.Request(tx)
        .input('plan', sql.UniqueIdentifier, planId)
        .input('revision', sql.UniqueIdentifier, revisionId)
        .input('now', sql.DateTime2(3), now)
        .query('UPDATE dbo.SongPlans SET CurrentRevisionId=@revision,UpdatedAt=@now WHERE PlanId=@plan;');
      await tx.commit();
      return {
        songPlanId: planId,
        songId,
        createdAt: now,
        updatedAt: now,
        currentRevision: {
          id: revisionId,
          songPlanId: planId,
          revisionNumber: 1,
          parentRevisionId: null,
          schemaVersion: document.schemaVersion,
          document,
          origin: 'user_edit',
          summary: 'Initial blank plan',
          restoreFromRevisionId: null,
          createdAt: now
        }
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function appendSongPlanRevision({ songId, baseRevisionId, document, origin, summary, restoreFromRevisionId, planningRequestId }, { database = withDb, Sql = sql, beforeWrite = null, publication = null, delegatedCompositionCheckpoint = null, audioPlanCheckpoint = null } = {}) {
  const planningRequest = planningRequestId == null ? null : requireUuid(planningRequestId, 'planningRequestId');
  const expectedPublication = publication == null ? null : validateSongPlanPublication(publication, { songId, baseRevisionId });
  // Snapshot caller-owned data before any asynchronous guard can yield. The
  // manifest and document hash must identify the exact bytes inserted below.
  document = JSON.parse(stableJson(document));
  if (document.rootDependencies !== undefined) validateSongRootDependencies(document.rootDependencies, document);
  const documentHash = songPlanDocumentHash(document);
  let commitAttempted = false, result;
  try { result = await database(async pool => {
    const tx = new Sql.Transaction(pool);
    await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      if (expectedPublication) {
        const existing = await new Sql.Request(tx)
          .input('publication', Sql.UniqueIdentifier, expectedPublication.publicationId)
          .query(`${publicationSelect.replace('FROM dbo.SongPlanPublications pub', 'FROM dbo.SongPlanPublications pub WITH (UPDLOCK,HOLDLOCK)')} WHERE pub.PublicationId=@publication;`);
        if (existing.recordset[0]) {
          // An ACK retry remains valid after later edits, source changes or an
          // expired worker lease. It observes the old commit, never writes again.
          verifiedPublication(existing.recordset[0], expectedPublication, documentHash);
          commitAttempted = true;
          await tx.commit();
          return { publicationCommitted: true, reused: true };
        }
      }
      const currentResult = await new Sql.Request(tx)
        .input('song', Sql.UniqueIdentifier, songId)
        .query(`${planSelect.replace('FROM dbo.SongPlans p', 'FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)')} WHERE p.SongId=@song;`);
      const currentPlan = songPlanRow(currentResult.recordset[0]);
      if (!currentPlan) {
        const exists = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query('SELECT 1 AS found FROM dbo.Songs WHERE SongId=@song;');
        await tx.rollback();
        return exists.recordset.length ? { missingPlan: true } : null;
      }
      const current = currentPlan.currentRevision;
      if (current.id.toLowerCase() !== baseRevisionId.toLowerCase()) {
        await tx.commit();
        return { stale: true, currentRevision: current };
      }
      if (planningRequest) {
        const latestResult = await new Sql.Request(tx)
          .input('song', Sql.UniqueIdentifier, songId)
          .query(`SELECT TOP (1) MessageId
                  FROM dbo.CoproducerMessages WITH (UPDLOCK,HOLDLOCK)
                  WHERE SongId=@song AND Role='user' AND Kind='request'
                    AND JSON_VALUE(ContextJson,'$.phaseAPlanning')='true'
                  ORDER BY COALESCE(TRY_CONVERT(bigint,JSON_VALUE(ContextJson,'$.planningSequence')),0) DESC,
                           CreatedAt DESC,MessageId DESC;`);
        const latestRequestId = latestResult.recordset[0]?.MessageId?.toLowerCase() || null;
        if (latestRequestId !== planningRequest) {
          throw new HttpError(409, 'superseded_planning_request', 'A newer planning request exists; this candidate cannot replace the current Plan.', {
            planningRequestId: planningRequest,
            latestPlanningRequestId: latestRequestId
          });
        }
      }
      const explicitHistoricalRestore = origin === 'restore' && Boolean(restoreFromRevisionId);
      if (!explicitHistoricalRestore) {assertSongRevisionPreservation(current.document, document, {allowMusicalMaterialChange: Boolean(audioPlanCheckpoint)}); }
      const invalidPlanAsset = await validateSongPlanAssetsInTransaction({ tx, songId, document, RequestClass: Sql.Request });
      if (invalidPlanAsset) {
        await tx.rollback();
        return { invalidPlanAsset };
      }
      const invalidPlanContext = await validateSongPlanContextReferencesInTransaction({ tx, songId, document, RequestClass: Sql.Request });
      if (invalidPlanContext) {
        await tx.rollback();
        return { invalidPlanContext };
      }
      if (restoreFromRevisionId) {
        const previous = await new Sql.Request(tx)
          .input('plan', Sql.UniqueIdentifier, currentPlan.songPlanId)
          .input('revision', Sql.UniqueIdentifier, restoreFromRevisionId)
          .input('beforeVersion', Sql.Int, current.revisionNumber)
          .query('SELECT PlanRevisionId,DocumentJson FROM dbo.PlanRevisions WHERE PlanId=@plan AND PlanRevisionId=@revision AND VersionNumber<@beforeVersion;');
        if (!previous.recordset.length) {
          await tx.rollback();
          return { invalidRestore: true };
        }
        if (stableJson(JSON.parse(previous.recordset[0].DocumentJson)) !== stableJson(document)) {
          await tx.rollback();
          return { restoreDocumentMismatch: true };
        }
      }

      await assertDelegatedCompositionPublicationInTransaction({ tx, Sql, songId, currentPlan, document,
        checkpoint: delegatedCompositionCheckpoint, verifiedRestore: explicitHistoricalRestore });
      await assertAudioPlanCheckpointInTransaction({ tx, Sql, songId, currentPlan, document,
        checkpoint: audioPlanCheckpoint, verifiedRestore: explicitHistoricalRestore });

      await assertSongPlanProductionArchiveInTransaction({tx,Sql,songId,currentPlan,document,
        verifiedRestoreRevisionId:explicitHistoricalRestore?restoreFromRevisionId:null});

      // Server-owned admission guard for a bounded integration. Never accepted
      // from a request body; runs under the same revision/assets transaction.
      if(beforeWrite)await beforeWrite({tx,Sql,currentPlan,document});
      if (songPlanDocumentHash(document) !== documentHash) {
        throw new HttpError(409, expectedPublication ? 'song_publication_conflict' : 'song_revision_candidate_changed', 'Revision admission changed the validated candidate document.');
      }

      const now = new Date();
      const revisionId = newId();
      const nextVersion = current.revisionNumber + 1;
      await new Sql.Request(tx)
        .input('revision', Sql.UniqueIdentifier, revisionId)
        .input('plan', Sql.UniqueIdentifier, currentPlan.songPlanId)
        .input('version', Sql.Int, nextVersion)
        .input('parent', Sql.UniqueIdentifier, current.id)
        .input('schemaVersion', Sql.SmallInt, document.schemaVersion)
        .input('document', Sql.NVarChar(Sql.MAX), stableJson(document))
        .input('origin', Sql.NVarChar(32), origin)
        .input('summary', Sql.NVarChar(1000), summary)
        .input('restore', Sql.UniqueIdentifier, restoreFromRevisionId)
        .input('now', Sql.DateTime2(3), now)
        .query(`INSERT dbo.PlanRevisions(PlanRevisionId,PlanId,VersionNumber,ParentRevisionId,SchemaVersion,DocumentJson,Origin,Summary,RestoreFromRevisionId,CreatedAt)
                VALUES(@revision,@plan,@version,@parent,@schemaVersion,@document,@origin,@summary,@restore,@now);`);
      await new Sql.Request(tx)
        .input('plan', Sql.UniqueIdentifier, currentPlan.songPlanId)
        .input('revision', Sql.UniqueIdentifier, revisionId)
        .input('now', Sql.DateTime2(3), now)
        .query('UPDATE dbo.SongPlans SET CurrentRevisionId=@revision,UpdatedAt=@now WHERE PlanId=@plan;');
      if (expectedPublication) {
        await new Sql.Request(tx)
          .input('publication', Sql.UniqueIdentifier, expectedPublication.publicationId)
          .input('song', Sql.UniqueIdentifier, expectedPublication.songId)
          .input('plan', Sql.UniqueIdentifier, currentPlan.songPlanId)
          .input('operation', Sql.UniqueIdentifier, expectedPublication.operationId)
          .input('base', Sql.UniqueIdentifier, expectedPublication.baseRevisionId)
          .input('candidate', Sql.VarChar(64), expectedPublication.candidateManifestHash)
          .input('purpose', Sql.VarChar(96), expectedPublication.purpose)
          .input('revision', Sql.UniqueIdentifier, revisionId)
          .input('documentHash', Sql.VarChar(64), documentHash)
          .input('now', Sql.DateTime2(3), now)
          .query(`INSERT dbo.SongPlanPublications(PublicationId,SchemaVersion,SongId,PlanId,OperationId,BaseRevisionId,CandidateManifestHash,Purpose,PlanRevisionId,DocumentHash,CreatedAt)
                  VALUES(@publication,1,@song,@plan,@operation,@base,@candidate,@purpose,@revision,@documentHash,@now);`);
        commitAttempted = true;
      }
      await tx.commit();
      if (expectedPublication) return { publicationCommitted: true, reused: false };
      const newRevision = {
        id: revisionId,
        songPlanId: currentPlan.songPlanId,
        revisionNumber: nextVersion,
        parentRevisionId: current.id,
        schemaVersion: document.schemaVersion,
        document,
        origin,
        summary,
        restoreFromRevisionId,
        createdAt: now
      };
      return {
        ...currentPlan,
        updatedAt: now,
        undoTarget: current,
        currentRevision: newRevision
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  }); } catch (error) {
    if (!expectedPublication || !commitAttempted) throw error;
    // The commit acknowledgement is not authoritative. Read the durable tuple
    // first; only an actual absent read permits the original error to propagate.
    let recovered;
    try { recovered = await getSongPlanPublication({ songId, publication: expectedPublication }, { database, Sql }); }
    catch (readError) {
      if (['song_publication_conflict', 'song_publication_integrity_failed'].includes(readError.code)) throw readError;
      throw publicationReadbackPending(expectedPublication);
    }
    if (recovered) { assertSongPlanPublicationMatches(expectedPublication, recovered.publication, documentHash); return { ...recovered, reused: true }; }
    throw error;
  }
  if (!result?.publicationCommitted) return result;
  let readback;
  try { readback = await getSongPlanPublication({ songId, publication: expectedPublication }, { database, Sql }); }
  catch (error) {
    if (['song_publication_conflict', 'song_publication_integrity_failed'].includes(error.code)) throw error;
    throw publicationReadbackPending(expectedPublication);
  }
  if (!readback) throw publicationReadbackPending(expectedPublication);
  assertSongPlanPublicationMatches(expectedPublication, readback.publication, documentHash);
  return { ...readback, reused: result.reused };
}
