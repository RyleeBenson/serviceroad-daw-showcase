import { withDb, sql } from './sql.mjs';
import { normalizeStemModelName } from './stem-models.mjs';
import { validateStemSourceRegion } from './stem-region.mjs';
import { HttpError, requireUuid } from './domain.mjs';

/** Read only an already committed, same-Song complete separation registration.
 * This does not register assets, start processing or infer a job from filenames. */
export async function getSavedStemRegistration({ songId, sourceAssetId, jobId }, { database = withDb, RequestClass = sql.Request } = {}) {
  songId = requireUuid(songId, 'songId'); sourceAssetId = requireUuid(sourceAssetId, 'sourceAssetId'); jobId = requireUuid(jobId, 'jobId');
  return database(async pool => {
    const result = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId)
      .input('source', sql.UniqueIdentifier, sourceAssetId).input('job', sql.NVarChar(36), jobId)
      .query(`SELECT TOP (2) d.ChildAssetId,d.DetailsJson,d.CreatedAt
        FROM dbo.AssetDerivations d
        JOIN dbo.SongAssets s ON s.AssetId=d.ChildAssetId AND s.SongId=@song AND s.Role='separation_receipt'
        WHERE d.ParentAssetId=@source AND d.DerivationType='htdemucs_separation_manifest'
          AND LOWER(JSON_VALUE(d.DetailsJson,'$.jobId'))=@job
        ORDER BY d.CreatedAt;`);
    if (result.recordset.length > 1) throw new HttpError(409, 'stem_registration_ambiguous', 'More than one completion receipt names this exact estimate job. Nothing was replayed.');
    const row = result.recordset[0];
    if (!row) return null;
    const details = JSON.parse(row.DetailsJson);
    return { receiptAssetId: row.ChildAssetId, ...details, registeredAt: new Date(row.CreatedAt).toISOString() };
  });
}


/** Scope the old saved-estimates duplicate guard to the original exact request
 * range. Use same-Song derivations, never a content-deduplicated Asset's first
 * provenance value. Missing range is a legacy whole-recording estimate. */
export async function getSavedStemSourceRegions({ songId, sourceAssetId }, { database = withDb, RequestClass = sql.Request } = {}) {
  songId = requireUuid(songId, 'songId'); sourceAssetId = requireUuid(sourceAssetId, 'sourceAssetId');
  return database(async pool => {
    const result = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId)
      .input('source', sql.UniqueIdentifier, sourceAssetId)
      .query(`SELECT TOP (1001) d.ChildAssetId,d.DetailsJson,d.DerivationType
        FROM dbo.AssetDerivations d
        WHERE d.ParentAssetId=@source AND (
          (d.DerivationType='htdemucs_estimated_stem' AND EXISTS (
            SELECT 1 FROM dbo.SongAudioAssets s WHERE s.AssetId=d.ChildAssetId AND s.SongId=@song
              AND s.SourceAssetId=@source AND s.Role='estimated_stem'))
          OR (d.DerivationType='htdemucs_separation_manifest' AND EXISTS (
            SELECT 1 FROM dbo.SongAssets s WHERE s.AssetId=d.ChildAssetId AND s.SongId=@song AND s.Role='separation_receipt'))
        );`);
    if (result.recordset.length > 1000) throw new HttpError(409, 'stem_history_bound', 'Saved estimate history exceeds the bounded range lookup. Existing estimates were not repeated.');
    const manifestRanges = [], legacyRanges = [];
    for (const row of result.recordset) {
      const details = JSON.parse(row.DetailsJson), sourceRegion = validateStemSourceRegion(details.sourceRegion), modelName = normalizeStemModelName(details.modelName);
      // Identical audio bytes (e.g. silence) may be deduplicated across excerpts.
      // Each receipt still binds its full output set to that particular range.
      if (row.DerivationType === 'htdemucs_separation_manifest') {
        if (!Array.isArray(details.outputAssetIds) || ![4, 6].includes(details.outputAssetIds.length)) throw new HttpError(409, 'stem_registration_changed', 'A saved separation receipt lacks its supported output identities.');
        manifestRanges.push(...details.outputAssetIds.map(id => ({ assetId: requireUuid(id, 'assetId'), ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}) })));
      } else {
        legacyRanges.push({ assetId: row.ChildAssetId, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}) });
      }
    }
    const described = new Set(manifestRanges.map(item => item.assetId.toLowerCase()));
    // A first-writer global derivation may describe another Song's selection.
    // Current same-Song manifests supersede that fallback for each output.
    return [...manifestRanges, ...legacyRanges.filter(item => !described.has(item.assetId.toLowerCase()))];
  });
}
