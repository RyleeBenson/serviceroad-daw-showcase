import { withDb, sql } from './sql.mjs';
import { HttpError } from './domain.mjs';
import { assertRecordingSourceIdentity, validateRecordingCapture, recordingManifestHash, recordingManifestBytes, RECORDING_MANIFEST_CONTENT_TYPE } from './recording-capture.mjs';

const hex = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value ?? '');
const id = value => String(value).toLowerCase();
const conflict = () => { throw new HttpError(409, 'recording_capture_conflict', 'This capture identity already belongs to a different immutable manifest.'); };
const select = `SELECT c.SongId,c.CaptureId,c.PlanId,c.BaseRevisionId,c.SourceAssetId,c.ManifestAssetId,c.ManifestSha256,c.EncodedSha256,c.EncodedByteCount,c.CreatedAt,
  a.Sha256 AS AssetSha256,a.ByteCount AS AssetByteCount,a.ContentType AS AssetContentType,a.BlobName,
  CASE WHEN l.AssetId IS NULL THEN 0 ELSE 1 END AS IsLinked
  FROM dbo.SongRecordingCaptures c JOIN dbo.Assets a ON a.AssetId=c.ManifestAssetId
  LEFT JOIN dbo.SongAssets l ON l.SongId=c.SongId AND l.AssetId=c.ManifestAssetId AND l.Role='recording_manifest'`;
function binding(row) {
  return row ? { songId: id(row.SongId), captureId: id(row.CaptureId), planId: id(row.PlanId), baseRevisionId: id(row.BaseRevisionId), sourceAssetId: id(row.SourceAssetId),
    manifestSha256: hex(row.ManifestSha256), encodedSha256: hex(row.EncodedSha256), encodedByteCount: Number(row.EncodedByteCount), createdAt: row.CreatedAt, linked: !!row.IsLinked,
    manifestAsset: { id: id(row.ManifestAssetId), sha256: hex(row.AssetSha256), byteCount: Number(row.AssetByteCount), contentType: row.AssetContentType, blobName: row.BlobName } } : null;
}
export async function getRecordingBaseRevision(songId, revisionId, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, revisionId)
      .query('SELECT p.PlanId FROM dbo.SongPlans p JOIN dbo.PlanRevisions r ON r.PlanId=p.PlanId WHERE p.SongId=@song AND r.PlanRevisionId=@revision;');
    return result.recordset[0] ? { planId: id(result.recordset[0].PlanId), revisionId } : null;
  });
}
export async function getRecordingCapture(songId, captureId, { database = withDb, Sql = sql } = {}) {
  return database(async pool => binding((await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId).input('capture', Sql.UniqueIdentifier, captureId)
    .query(`${select} WHERE c.SongId=@song AND c.CaptureId=@capture;`)).recordset[0]));
}
export async function listRecordingCaptures(songId, cursor = null, { database = withDb, Sql = sql } = {}) {
  return database(async pool => {
    const result = await new Sql.Request(pool).input('song', Sql.UniqueIdentifier, songId).input('cursor', Sql.UniqueIdentifier, cursor)
      .query(`${select} WHERE c.SongId=@song AND (@cursor IS NULL OR c.CaptureId>@cursor) ORDER BY c.CaptureId OFFSET 0 ROWS FETCH NEXT 51 ROWS ONLY;`);
    const rows = result.recordset.slice(0, 50).map(binding);
    return { recordings: rows, cursor: result.recordset.length > 50 ? rows.at(-1).captureId : null };
  });
}

/** Blob verification precedes this transaction. Recheck membership and immutable
 * asset metadata at publication, then bind the unique capture and Song role in
 * one serializable commit. Callers reconcile every unknown commit by exact read. */
export async function registerRecordingCapture({ songId, manifest, manifestAsset }, { database = withDb, Sql = sql } = {}) {
  manifest = validateRecordingCapture(manifest, songId);
  if (manifestAsset.sha256 !== recordingManifestHash(manifest) || manifestAsset.byteCount !== recordingManifestBytes(manifest).length)
    throw new HttpError(409, 'recording_capture_identity_mismatch', 'The manifest asset does not bind the exact validated capture.');
  return database(async pool => {
    const tx = new Sql.Transaction(pool); await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const request = () => new Sql.Request(tx);
      const existing = (await request().input('song', Sql.UniqueIdentifier, songId).input('capture', Sql.UniqueIdentifier, manifest.session.id)
        .query('SELECT ManifestSha256,ManifestAssetId FROM dbo.SongRecordingCaptures WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND CaptureId=@capture;')).recordset[0];
      if (existing) {
        if (hex(existing.ManifestSha256) !== manifestAsset.sha256 || id(existing.ManifestAssetId) !== id(manifestAsset.id)) conflict();
        await tx.commit(); return { reused: true };
      }
      const revision = (await request().input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, manifest.session.baseRevisionId)
        .query('SELECT p.PlanId FROM dbo.SongPlans p WITH(UPDLOCK,HOLDLOCK) JOIN dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) ON r.PlanId=p.PlanId WHERE p.SongId=@song AND r.PlanRevisionId=@revision;')).recordset[0];
      if (!revision) throw new HttpError(409, 'recording_capture_revision_mismatch', 'The original capture revision does not belong to this Song.');
      const source = (await request().input('song', Sql.UniqueIdentifier, songId).input('source', Sql.UniqueIdentifier, manifest.sourceAssetId)
        .query(`SELECT s.Role,s.DecodeSampleRateHz,s.SampleCount,a.AssetId,a.Sha256,a.ByteCount,a.Channels,a.ContentType FROM dbo.SongAudioAssets s WITH(UPDLOCK,HOLDLOCK)
          JOIN dbo.Assets a WITH(UPDLOCK,HOLDLOCK) ON a.AssetId=s.AssetId WHERE s.SongId=@song AND s.AssetId=@source AND s.Role='source';`)).recordset[0];
      assertRecordingSourceIdentity(manifest, source && { role: source.Role, decodeSampleRateHz: Number(source.DecodeSampleRateHz), sampleCount: Number(source.SampleCount),
        asset: { id: id(source.AssetId), sha256: hex(source.Sha256), byteCount: Number(source.ByteCount), channels: Number(source.Channels), contentType: source.ContentType } });
      const asset = (await request().input('manifest', Sql.UniqueIdentifier, manifestAsset.id)
        .query('SELECT Sha256,ByteCount,ContentType,BlobName FROM dbo.Assets WITH(UPDLOCK,HOLDLOCK) WHERE AssetId=@manifest;')).recordset[0];
      if (!asset || hex(asset.Sha256) !== manifestAsset.sha256 || Number(asset.ByteCount) !== manifestAsset.byteCount || asset.ContentType !== RECORDING_MANIFEST_CONTENT_TYPE || asset.BlobName !== manifestAsset.blobName)
        throw new HttpError(409, 'recording_capture_identity_mismatch', 'The canonical recording manifest asset changed before publication.');
      await request().input('song', Sql.UniqueIdentifier, songId).input('capture', Sql.UniqueIdentifier, manifest.session.id).input('plan', Sql.UniqueIdentifier, revision.PlanId)
        .input('revision', Sql.UniqueIdentifier, manifest.session.baseRevisionId).input('source', Sql.UniqueIdentifier, manifest.sourceAssetId).input('manifest', Sql.UniqueIdentifier, manifestAsset.id)
        .input('manifestHash', Sql.Binary(32), Buffer.from(manifestAsset.sha256, 'hex')).input('encodedHash', Sql.Binary(32), Buffer.from(manifest.encodedSha256, 'hex'))
        .input('bytes', Sql.BigInt, manifest.session.byteCount).input('created', Sql.DateTime2(3), new Date())
        .query(`INSERT dbo.SongRecordingCaptures(SongId,CaptureId,PlanId,BaseRevisionId,SourceAssetId,ManifestAssetId,ManifestSha256,EncodedSha256,EncodedByteCount,CreatedAt)
          VALUES(@song,@capture,@plan,@revision,@source,@manifest,@manifestHash,@encodedHash,@bytes,@created);
          IF NOT EXISTS(SELECT 1 FROM dbo.SongAssets WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@manifest AND Role='recording_manifest')
          INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@manifest,'recording_manifest',@created);`);
      await tx.commit(); return { reused: false };
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  });
}
