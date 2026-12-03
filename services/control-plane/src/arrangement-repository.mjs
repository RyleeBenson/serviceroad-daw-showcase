import { withDb, sql } from './sql.mjs';
import { HttpError, requireUuid, stableJson, sha256Hex, newId } from './domain.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { validateSongPlanAssetsInTransaction } from './song-plan-repository.mjs';

import { assertProductionSourceAssetsInTransaction } from './production-source-assets.mjs';
import { assertProductionCompilationCurrent, materializeProductionArrangement } from './production-compiler.mjs';
import { productionHash } from './production-decision.mjs';


async function productionEvidence(tx, songId, planRevisionId, Sql = sql) {
  const refs = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).query(`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;`);
  const references = refs.recordset.map(row => ({ ...JSON.parse(row.SnapshotJson), id: String(row.ReferenceId).toLowerCase(), contentHash: row.ContentHash, createdAt: row.CreatedAt }));
  await assertProductionSourceAssetsInTransaction({ tx, Sql, songId, references });
  const reviews = await new Sql.Request(tx).input('song', Sql.UniqueIdentifier, songId).input('revision', Sql.UniqueIdentifier, planRevisionId).query(`SELECT TOP(1) ReviewId,SongId,PlanRevisionId,PlanSha256,ReferenceSetSha256 FROM dbo.MusicalPlanReviews WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND PlanRevisionId=@revision ORDER BY CreatedAt DESC,ReviewId DESC;`);
  const review = reviews.recordset[0];
  return { references, planReview: review ? { id: String(review.ReviewId).toLowerCase(), songId: String(review.SongId).toLowerCase(), planRevisionId: String(review.PlanRevisionId).toLowerCase(), planSha256: review.PlanSha256, referenceSetSha256: review.ReferenceSetSha256 } : null };
}

export async function getValidatedArrangementSource(songId, planRevisionId, { production = false, allowMissingArrangement = false } = {}) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const revisionResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .query(`SELECT pr.PlanRevisionId,pr.SchemaVersion,pr.DocumentJson,pr.ParentRevisionId,p.CurrentRevisionId
                FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId
                WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;`);
      const row = revisionResult.recordset[0];
      if (!row) { await tx.rollback(); return { missingRevision: true }; }
      let document;
      try { document = validateSongPlanDocument(JSON.parse(row.DocumentJson)); }
      catch { await tx.rollback(); return { invalidPlan: true }; }
      if (!document.arrangement && !allowMissingArrangement) { await tx.rollback(); return { arrangementMissing: true }; }
      const invalidPlanAsset = await validateSongPlanAssetsInTransaction({ tx, songId, document });
      if (invalidPlanAsset) { await tx.rollback(); return { invalidPlanAsset }; }
      const producer = production ? await productionEvidence(tx, songId, planRevisionId) : null;
      const sourceAssetIds = [...new Set([...(document.arrangement?.clips ?? []).map(clip => clip.source.assetId.toLowerCase()), ...(producer?.references ?? []).map(ref => ref.assetId ?? ref.sourceAsset?.assetId).filter(Boolean).map(id => String(id).toLowerCase())])];
      const assetsResult = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('assets', sql.NVarChar(sql.MAX), JSON.stringify(sourceAssetIds))
      .query(`SELECT DISTINCT a.AssetId,a.Sha256,a.ContentType,a.ByteCount,a.DurationMs,a.SampleRateHz,a.Channels,a.BlobName
                FROM OPENJSON(@assets) WITH (AssetId uniqueidentifier '$') ids
                JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=ids.AssetId
                JOIN dbo.SongAssets sa WITH (UPDLOCK,HOLDLOCK) ON sa.SongId=@song AND sa.AssetId=a.AssetId;`);
      await tx.commit();
      return {
        planRevisionId: String(row.PlanRevisionId).toLowerCase(),
        ...(production ? { document, parentRevisionId: row.ParentRevisionId ? String(row.ParentRevisionId).toLowerCase() : null, currentRevisionId: String(row.CurrentRevisionId).toLowerCase(), ...producer } : {}),
        planSchemaVersion: Number(row.SchemaVersion),
        arrangement: document.arrangement,
        assets: assetsResult.recordset.map(asset => ({
          id: String(asset.AssetId).toLowerCase(),
          sha256: Buffer.isBuffer(asset.Sha256) ? asset.Sha256.toString('hex') : String(asset.Sha256 || ''),
          contentType: asset.ContentType,
          byteCount: Number(asset.ByteCount),
          durationMs: asset.DurationMs == null ? null : Number(asset.DurationMs),
          sampleRateHz: asset.SampleRateHz == null ? null : Number(asset.SampleRateHz),
          channels: asset.Channels == null ? null : Number(asset.Channels),
          blobName: asset.BlobName
        }))
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function registerArrangementRender({ songId, planRevisionId, assetId, sourceAssetIds, arrangementId, sampleRateHz, sampleCount, durationMs, channels = 2, activeClipCount, decoder = 'ffmpeg', decoderVersion, recordingProtection = null, headroom = null, productionCompilation = null, productionRuntime = {}, createdAt = new Date() }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const revision = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .query(productionCompilation || headroom ? `SELECT pr.DocumentJson,pr.ParentRevisionId,p.CurrentRevisionId FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId
                WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;` : `SELECT 1 AS Found FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId
                WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;`);
      if (!revision.recordset.length) { await tx.rollback(); return { missingRevision: true }; }
      if (productionCompilation) {
        const row = revision.recordset[0], document = validateSongPlanDocument(JSON.parse(row.DocumentJson));
        if (requireUuid(row.CurrentRevisionId, 'currentRevisionId') !== requireUuid(planRevisionId, 'planRevisionId')) throw new HttpError(409, 'production_compilation_stale', 'The Song changed during arrangement rendering; its output remains an unaccepted asset.');
        const producer = await productionEvidence(tx, songId, planRevisionId);
        const invalidPlanAsset = await validateSongPlanAssetsInTransaction({ tx, songId, document });
        if (invalidPlanAsset) throw new HttpError(409, 'production_source_changed', 'An original arrangement source changed during rendering.', invalidPlanAsset);
        assertProductionCompilationCurrent({ compilation: productionCompilation, source: { songId, baseRevisionId: planRevisionId, reviewedBaseRevisionId: row.ParentRevisionId, document, ...producer }, runtime: productionRuntime });
        if (productionCompilation.status !== 'executable' || productionCompilation.execution?.adapter !== 'existing_arrangement') throw new HttpError(409, 'production_compilation_blocked', 'This producer compilation cannot register an arrangement output.');
      }
      const savedAsset = await new sql.Request(tx)
        .input('asset', sql.UniqueIdentifier, assetId)
        .query('SELECT AssetId,Sha256 FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId=@asset;');
      if (!savedAsset.recordset.length) { await tx.rollback(); return { missingAsset: true }; }
      if (headroom) {
        const assetDigest = savedAsset.recordset[0].Sha256;
        const digest = Buffer.isBuffer(assetDigest) ? assetDigest.toString('hex') : String(assetDigest ?? '');
        const document = validateSongPlanDocument(JSON.parse(revision.recordset[0].DocumentJson));
        if (headroom.version !== 'attenuate_only_peak_headroom_v1' || headroom.outputSha256 !== digest
          || headroom.arrangementSha256 !== sha256Hex(stableJson(document.arrangement))
          || headroom.sampleRateHz !== sampleRateHz || headroom.sampleCount !== sampleCount
          || !Number.isFinite(headroom.inputPeak) || headroom.inputPeak < 0
          || !Number.isFinite(headroom.outputPeak) || headroom.outputPeak < 0 || headroom.outputPeak > 1
          || !Number.isFinite(headroom.appliedGainDb) || headroom.appliedGainDb > 0
          || headroom.outputPeak > headroom.inputPeak * 10 ** (headroom.appliedGainDb / 20) + 1 / 32768 + 1e-7
          || headroom.targetPeakDbfs !== -1 || headroom.clippedBeforeEncoding !== false
          || headroom.sourceAssetsModified !== false || headroom.relativeBalancePreserved !== true
          || headroom.musicalAcceptance !== 'unreviewed' || headroom.preserveExactPcm && headroom.appliedGainDb !== 0)
          throw new HttpError(409, 'arrangement_headroom_receipt_invalid', 'The measured headroom receipt differs from this exact saved mix.');
        await new sql.Request(tx).input('id', sql.UniqueIdentifier, newId()).input('revision', sql.UniqueIdentifier, planRevisionId)
          .input('child', sql.UniqueIdentifier, assetId).input('kind', sql.NVarChar(80), 'arrangement_headroom_v1')
          .input('details', sql.NVarChar(sql.MAX), stableJson(headroom)).input('created', sql.DateTime2(3), createdAt)
          .query(`IF EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK) WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind AND DetailsJson<>@details) THROW 51000,'The exact mix headroom receipt changed.',1;
            IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK) WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind)
            INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt)
            VALUES(@id,NULL,@child,'plan_revision',@revision,@kind,@details,@created);`);
      }
      await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('asset', sql.UniqueIdentifier, assetId)
        .input('role', sql.NVarChar(40), 'arrangement_render')
        .input('created', sql.DateTime2(3), createdAt)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset AND Role=@role)
                  INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@role,@created);`);
      for (const parentAssetId of [...new Set(sourceAssetIds.map(String))]) {
        if (parentAssetId.toLowerCase() === String(assetId).toLowerCase()) continue;
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, newId())
          .input('parent', sql.UniqueIdentifier, parentAssetId)
          .input('child', sql.UniqueIdentifier, assetId)
          .input('kind', sql.NVarChar(80), 'arrangement_mix')
          .input('details', sql.NVarChar(sql.MAX), stableJson({ planRevisionId, arrangementId, sampleRateHz, sampleCount, durationMs }))
          .input('created', sql.DateTime2(3), createdAt)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK)
                                  WHERE ParentAssetId=@parent AND ChildAssetId=@child AND DerivationType=@kind)
                    INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt)
                    VALUES(@id,@parent,@child,NULL,NULL,@kind,@details,@created);`);
      }
      if (recordingProtection) {
        // Assets are content-deduplicated across revisions. Keep this proof in
        // the same transaction as its render, keyed by immutable Plan revision,
        // rather than relying on mutable/first-writer Asset metadata.
        await new sql.Request(tx)
          .input('id', sql.UniqueIdentifier, newId())
          .input('revision', sql.UniqueIdentifier, planRevisionId)
          .input('child', sql.UniqueIdentifier, assetId)
          .input('kind', sql.NVarChar(80), 'arrangement_exact_pcm_v1')
          .input('details', sql.NVarChar(sql.MAX), stableJson(recordingProtection))
          .input('created', sql.DateTime2(3), createdAt)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK)
                                  WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind)
                    INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt)
                    VALUES(@id,NULL,@child,'plan_revision',@revision,@kind,@details,@created);`);
      }
      if (productionCompilation) {
        await new sql.Request(tx).input('id', sql.UniqueIdentifier, newId()).input('revision', sql.UniqueIdentifier, planRevisionId).input('child', sql.UniqueIdentifier, assetId)
          .input('kind', sql.NVarChar(80), 'arrangement_production_v1').input('details', sql.NVarChar(sql.MAX), stableJson(productionCompilation)).input('created', sql.DateTime2(3), createdAt)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK)
            WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind AND DetailsJson=@details)
            INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt)
            VALUES(@id,NULL,@child,'plan_revision',@revision,@kind,@details,@created);`);
      }
      await new sql.Request(tx)
        .input('id', sql.UniqueIdentifier, newId())
        .input('song', sql.UniqueIdentifier, songId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .input('arrangement', sql.UniqueIdentifier, arrangementId)
        .input('asset', sql.UniqueIdentifier, assetId)
        .input('rate', sql.Int, sampleRateHz)
        .input('samples', sql.BigInt, sampleCount)
        .input('duration', sql.Decimal(18, 3), durationMs)
        .input('channels', sql.SmallInt, channels)
        .input('clipCount', sql.Int, activeClipCount)
        .input('decoder', sql.NVarChar(40), decoder)
        .input('decoderVersion', sql.NVarChar(1800), decoderVersion)
        .input('sources', sql.NVarChar(sql.MAX), stableJson([...new Set(sourceAssetIds.map(String))]))
        .input('created', sql.DateTime2(3), createdAt)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongArrangementRenders WITH (UPDLOCK,HOLDLOCK)
                                WHERE SongId=@song AND PlanRevisionId=@revision AND ArrangementId=@arrangement AND AssetId=@asset)
                  INSERT dbo.SongArrangementRenders(ArrangementRenderId,SongId,PlanRevisionId,ArrangementId,AssetId,SampleRateHz,SampleCount,DurationMs,Channels,ActiveClipCount,Decoder,DecoderVersion,SourceAssetIdsJson,CreatedAt)
                  VALUES(@id,@song,@revision,@arrangement,@asset,@rate,@samples,@duration,@channels,@clipCount,@decoder,@decoderVersion,@sources,@created);`);
      const renderRecord = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('revision', sql.UniqueIdentifier, planRevisionId)
        .input('arrangement', sql.UniqueIdentifier, arrangementId)
        .input('asset', sql.UniqueIdentifier, assetId)
        .query(`SELECT ArrangementRenderId FROM dbo.SongArrangementRenders WITH (UPDLOCK,HOLDLOCK)
                WHERE SongId=@song AND PlanRevisionId=@revision AND ArrangementId=@arrangement AND AssetId=@asset;`);
      await tx.commit();
      return { registered: true, arrangementRenderId: renderRecord.recordset[0]?.ArrangementRenderId };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

function publicArrangementRender(row) {
  const candidate = row.ProductionCandidateJson ? JSON.parse(row.ProductionCandidateJson) : null;
  return {
    id: row.ArrangementRenderId,
    ...(row.ProductionCompilationJson ? { productionCompilation: JSON.parse(row.ProductionCompilationJson) } : candidate ? { productionCompilation: candidate.productionCompilation } : {}),
    ...(candidate ? { productionDisposition: candidate.productionDisposition, candidateReceiptHash: candidate.contentHash } : {}),
    ...(row.HeadroomJson ? { headroom: JSON.parse(row.HeadroomJson) } : candidate?.headroom ? { headroom: candidate.headroom } : {}),
    ...(row.RecordingProtectionJson ? { recordingProtection: JSON.parse(row.RecordingProtectionJson) } : {}),
    planRevisionId: row.PlanRevisionId,
    arrangementId: row.ArrangementId,
    activeClipCount: Number(row.ActiveClipCount),
    timelineFrames: Number(row.SampleCount),
    durationMs: Number(row.DurationMs),
    decodedSampleCount: Number(row.SampleCount),
    sampleRateHz: Number(row.SampleRateHz),
    channels: Number(row.Channels),
    decoder: row.Decoder,
    decoderVersion: row.DecoderVersion,
    sourceAssetIds: JSON.parse(row.SourceAssetIdsJson),
    createdAt: row.CreatedAt,
    asset: {
      id: row.AssetId,
      sha256: Buffer.isBuffer(row.Sha256) ? row.Sha256.toString('hex') : String(row.Sha256 || ''),
      contentType: row.ContentType,
      byteCount: Number(row.ByteCount),
      durationMs: row.AssetDurationMs == null ? null : Number(row.AssetDurationMs),
      sampleRateHz: row.AssetSampleRateHz == null ? null : Number(row.AssetSampleRateHz),
      channels: row.AssetChannels == null ? null : Number(row.AssetChannels),
      decodedSampleCount: Number(row.SampleCount),
      contentUrl: `/control/v1/assets/${row.AssetId}/content`
    }
  };
}

const renderHistorySelect = `
  SELECT r.SongId,r.ArrangementRenderId,r.PlanRevisionId,r.ArrangementId,r.AssetId,
         r.SampleRateHz,r.SampleCount,r.DurationMs,r.Channels,r.ActiveClipCount,r.Decoder,r.DecoderVersion,
         r.SourceAssetIdsJson,r.CreatedAt,headroom.DetailsJson AS HeadroomJson,proof.DetailsJson AS RecordingProtectionJson,production.DetailsJson AS ProductionCompilationJson,candidate.DetailsJson AS ProductionCandidateJson,
         a.Sha256,a.ContentType,a.ByteCount,a.DurationMs AS AssetDurationMs,a.SampleRateHz AS AssetSampleRateHz,a.Channels AS AssetChannels
  FROM dbo.SongArrangementRenders r
  JOIN dbo.SongPlans p ON p.SongId=r.SongId
  JOIN dbo.PlanRevisions pr ON pr.PlanId=p.PlanId AND pr.PlanRevisionId=r.PlanRevisionId
  JOIN dbo.Assets a ON a.AssetId=r.AssetId
  OUTER APPLY (SELECT TOP (1) d.DetailsJson FROM dbo.AssetDerivations d
    WHERE d.ChildAssetId=r.AssetId AND d.SourceEntityType='plan_revision' AND d.SourceEntityId=r.PlanRevisionId AND d.DerivationType='arrangement_exact_pcm_v1'
    ORDER BY d.CreatedAt DESC,d.AssetDerivationId DESC) proof
  OUTER APPLY (SELECT TOP (1) d.DetailsJson FROM dbo.AssetDerivations d
    WHERE d.ChildAssetId=r.AssetId AND d.SourceEntityType='plan_revision' AND d.SourceEntityId=r.PlanRevisionId AND d.DerivationType='arrangement_production_v1'
    ORDER BY d.CreatedAt DESC,d.AssetDerivationId DESC) production
  OUTER APPLY (SELECT TOP (1) d.DetailsJson FROM dbo.AssetDerivations d
    WHERE d.ChildAssetId=r.AssetId AND d.SourceEntityType='plan_revision' AND d.SourceEntityId=r.PlanRevisionId AND d.DerivationType='arrangement_production_candidate_v1'
    ORDER BY d.CreatedAt DESC,d.AssetDerivationId DESC) candidate
  OUTER APPLY (SELECT TOP (1) d.DetailsJson FROM dbo.AssetDerivations d
    WHERE d.ChildAssetId=r.AssetId AND d.SourceEntityType='plan_revision' AND d.SourceEntityId=r.PlanRevisionId AND d.DerivationType='arrangement_headroom_v1'
    ORDER BY d.CreatedAt DESC,d.AssetDerivationId DESC) headroom`;

export async function findArrangementRender(songId, planRevisionId, arrangementId, assetId = null) {
  return withDb(async pool => {
    const result = await pool.request()
      .input('song', sql.UniqueIdentifier, songId)
      .input('revision', sql.UniqueIdentifier, planRevisionId)
      .input('arrangement', sql.UniqueIdentifier, arrangementId)
      .input('asset', sql.UniqueIdentifier, assetId)
      .query(`${renderHistorySelect}
        WHERE r.SongId=@song AND r.PlanRevisionId=@revision AND r.ArrangementId=@arrangement AND (@asset IS NULL OR r.AssetId=@asset)
        ORDER BY r.CreatedAt DESC,r.ArrangementRenderId DESC;`);
    return result.recordset.length ? publicArrangementRender(result.recordset[0]) : null;
  });
}

export async function listArrangementRenders(songId) {
  return withDb(async pool => {
    const song = await pool.request().input('song', sql.UniqueIdentifier, songId)
      .query('SELECT SongId FROM dbo.Songs WHERE SongId=@song;');
    if (!song.recordset.length) return null;
    const result = await pool.request().input('song', sql.UniqueIdentifier, songId).query(`
      SELECT TOP (100) history.*
      FROM (${renderHistorySelect}) AS history
      WHERE history.SongId=@song
      ORDER BY history.CreatedAt DESC,history.ArrangementRenderId DESC;`);
    return result.recordset.map(publicArrangementRender);
  });
}

/** Called by the existing Plan writer under its serializable lock immediately before append. */
export async function assertProductionArrangementApplicationInTransaction({ tx, Sql = sql, currentPlan, document, songId, productionDecisionHash }) {
  const current = currentPlan.currentRevision;
  if (!current?.document?.production || productionHash(current.document.production) !== productionDecisionHash) throw new HttpError(409, 'production_decision_changed', 'The source-edit decision changed before Keep.');
  const producer = await productionEvidence(tx, songId, current.id, Sql);
  const replay = materializeProductionArrangement({ source: { songId, baseRevisionId: current.id, reviewedBaseRevisionId: current.parentRevisionId, document: current.document, ...producer } });
  if (stableJson(replay.afterDocument) !== stableJson(document)) throw new HttpError(409, 'production_source_application_changed', 'The typed operation batch or source evidence changed before Keep.');
  return true;
}

/** Retain late/failed output on its immutable original revision, without a successful render or Keep receipt. */
export async function retainArrangementProductionCandidate({ songId, planRevisionId, assetId, sha256, byteCount, productionCompilation, failureCode, sampleRateHz, sampleCount, durationMs, channels = 2, activeClipCount, decoderVersion, sourceAssetIds, headroom = null }) {
  const { contentHash, ...body } = productionCompilation ?? {};
  if (productionHash(body) !== contentHash) throw new HttpError(409, 'production_candidate_input_changed', 'Cannot retain a candidate against a changed compilation.');
  return withDb(async pool => {
    const tx = new sql.Transaction(pool); await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const revision = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('revision', sql.UniqueIdentifier, planRevisionId)
        .query(`SELECT pr.DocumentJson,pr.ParentRevisionId,p.CurrentRevisionId FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK) JOIN dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK) ON p.PlanId=pr.PlanId WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;`);
      if (!revision.recordset.length) throw new HttpError(409, 'production_candidate_revision_missing', 'The output’s original Song revision is unavailable.');
      const arrangement = JSON.parse(revision.recordset[0].DocumentJson).arrangement;
      const result = await new sql.Request(tx).input('asset', sql.UniqueIdentifier, assetId).query('SELECT AssetId,Sha256,ByteCount FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId=@asset;');
      const asset = result.recordset[0], actualSha = Buffer.isBuffer(asset?.Sha256) ? asset.Sha256.toString('hex') : String(asset?.Sha256 ?? '').toLowerCase();
      if (!asset || actualSha !== sha256 || Number(asset.ByteCount) !== byteCount) throw new HttpError(409, 'production_candidate_asset_changed', 'The retained candidate does not match its exact returned output hash.');
      const expected = productionCompilation.operations[0]?.expectedOutputs?.[0];
      if (!expected || sampleRateHz !== expected.sampleRateHz || sampleCount !== expected.sampleCount || channels !== expected.channels || !Number.isFinite(durationMs) || !Number.isSafeInteger(activeClipCount)) throw new HttpError(409, 'production_candidate_output_changed', 'The candidate decoded output does not match its exact retained compilation.');
      if (headroom && (headroom.version !== 'attenuate_only_peak_headroom_v1' || headroom.outputSha256 !== sha256 || headroom.arrangementSha256 !== sha256Hex(stableJson(arrangement)) || headroom.sampleRateHz !== sampleRateHz || headroom.sampleCount !== sampleCount)) throw new HttpError(409, 'arrangement_headroom_receipt_invalid', 'The unaccepted mix headroom receipt belongs to different source or output.');
      const now = new Date(), disposition = { schemaVersion: 1, status: ['production_compilation_stale', 'production_source_changed', 'production_compilation_changed'].includes(failureCode) ? 'stale_unaccepted' : 'unaccepted_registration_failed', originalCompilationHash: productionCompilation.contentHash, originalPlanRevisionId: requireUuid(planRevisionId, 'planRevisionId'), currentRevisionIdAtCompletion: requireUuid(revision.recordset[0].CurrentRevisionId, 'currentRevisionId'), reasonCode: String(failureCode || 'registration_unconfirmed').slice(0, 160), automaticallyAccepted: false };
      await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('asset', sql.UniqueIdentifier, assetId).input('role', sql.NVarChar(40), 'arrangement_candidate').input('created', sql.DateTime2(3), now)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset AND Role=@role) INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@role,@created);`);
      await new sql.Request(tx).input('id', sql.UniqueIdentifier, newId()).input('song', sql.UniqueIdentifier, songId).input('revision', sql.UniqueIdentifier, planRevisionId).input('arrangement', sql.UniqueIdentifier, arrangement.id).input('asset', sql.UniqueIdentifier, assetId)
        .input('rate', sql.Int, sampleRateHz).input('samples', sql.BigInt, sampleCount).input('duration', sql.Decimal(18, 3), durationMs).input('channels', sql.SmallInt, channels).input('clipCount', sql.Int, activeClipCount).input('decoder', sql.NVarChar(40), 'ffmpeg').input('decoderVersion', sql.NVarChar(1800), decoderVersion).input('sources', sql.NVarChar(sql.MAX), stableJson(sourceAssetIds)).input('created', sql.DateTime2(3), now)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongArrangementRenders WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND PlanRevisionId=@revision AND ArrangementId=@arrangement AND AssetId=@asset)
          INSERT dbo.SongArrangementRenders(ArrangementRenderId,SongId,PlanRevisionId,ArrangementId,AssetId,SampleRateHz,SampleCount,DurationMs,Channels,ActiveClipCount,Decoder,DecoderVersion,SourceAssetIdsJson,CreatedAt)
          VALUES(@id,@song,@revision,@arrangement,@asset,@rate,@samples,@duration,@channels,@clipCount,@decoder,@decoderVersion,@sources,@created);`);
      const rendered = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('revision', sql.UniqueIdentifier, planRevisionId).input('arrangement', sql.UniqueIdentifier, arrangement.id).input('asset', sql.UniqueIdentifier, assetId)
        .query('SELECT ArrangementRenderId FROM dbo.SongArrangementRenders WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND PlanRevisionId=@revision AND ArrangementId=@arrangement AND AssetId=@asset;');
      if (!rendered.recordset[0]?.ArrangementRenderId) throw new HttpError(500, 'production_candidate_registration_unconfirmed', 'The candidate render record was not confirmed.');
      const record = { schemaVersion: 1, kind: 'production_arrangement_candidate', status: 'unaccepted', songId: requireUuid(songId, 'songId'), planRevisionId: requireUuid(planRevisionId, 'planRevisionId'), renderId: requireUuid(rendered.recordset[0].ArrangementRenderId, 'renderId'),
        outputAsset: { assetId: requireUuid(assetId, 'assetId'), sha256, byteCount }, ...(headroom ? { headroom } : {}), productionCompilation, productionDisposition: disposition, automaticallyAccepted: false };
      const candidate = { ...record, contentHash: productionHash(record) };
      await new sql.Request(tx).input('id', sql.UniqueIdentifier, newId()).input('revision', sql.UniqueIdentifier, planRevisionId).input('child', sql.UniqueIdentifier, assetId).input('kind', sql.NVarChar(80), 'arrangement_production_candidate_v1')
        .input('details', sql.NVarChar(sql.MAX), stableJson(candidate)).input('created', sql.DateTime2(3), now)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK) WHERE SourceEntityType='plan_revision' AND SourceEntityId=@revision AND ChildAssetId=@child AND DerivationType=@kind AND DetailsJson=@details)
          INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,NULL,@child,'plan_revision',@revision,@kind,@details,@created);`);
      await tx.commit(); return candidate;
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  });
}
