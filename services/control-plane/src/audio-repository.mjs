import { withDb, sql } from './sql.mjs';
import { normalizeStemModelName, stemModelSpec, exactStemNames, isSixStemModel } from './stem-models.mjs';
import { HttpError, newId, requireUuid, stableJson, sha256Hex } from './domain.mjs';

const jsonText = value => JSON.stringify(value ?? {});
const hex32 = value => Buffer.isBuffer(value) ? value.toString('hex') : String(value || '');
const numberOrNull = value => value == null ? null : Number(value);

function assetEntry(row, prefix = '') {
  const get = name => row[`${prefix}${name}`];
  if (!get('AssetId')) return null;
  return {
    id: get('AssetId'),
    sha256: hex32(get('Sha256')),
    contentType: get('ContentType'),
    byteCount: Number(get('ByteCount')),
    durationMs: numberOrNull(get('DurationMs')),
    sampleRateHz: get('SampleRateHz') == null ? null : Number(get('SampleRateHz')),
    channels: get('Channels') == null ? null : Number(get('Channels')),
    contentUrl: `/control/v1/assets/${get('AssetId')}/content`
  };
}

function audioRegionRow(row) {
  if (!row) return null;
  const sampleRateHz = Number(row.SampleRateHz);
  const startSample = Number(row.StartSample);
  const endSample = Number(row.EndSample);
  return {
    id: row.RegionId,
    songId: row.SongId,
    sourceAssetId: row.SourceAssetId,
    sourceRole: row.SourceRole,
    startSample,
    endSample,
    sampleRateHz,
    startSeconds: startSample / sampleRateHz,
    endSeconds: endSample / sampleRateHz,
    label: row.Label,
    intent: row.Intent,
    inspirationRole: row.InspirationRole,
    sampleType: row.SampleType ?? null,
    tempoBpm: row.TempoBpm == null ? null : Number(row.TempoBpm),
    musicalKey: row.MusicalKey ?? null,
    sectionInstanceId: row.SectionInstanceId,
    planRevisionId: row.PlanRevisionId,
    createdAt: row.CreatedAt,
    updatedAt: row.UpdatedAt
  };
}

async function insertSongLink(tx, { songId, assetId, role, createdAt }, RequestClass = sql.Request) {
  await new RequestClass(tx)
    .input('song', sql.UniqueIdentifier, songId)
    .input('asset', sql.UniqueIdentifier, assetId)
    .input('role', sql.NVarChar(40), role)
    .input('created', sql.DateTime2(3), createdAt)
    .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset AND Role=@role)
            INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@role,@created);`);
}

async function insertDerivation(tx, { parentAssetId, childAssetId, derivationType, details, createdAt }, RequestClass = sql.Request) {
  await new RequestClass(tx)
    .input('id', sql.UniqueIdentifier, newId())
    .input('parent', sql.UniqueIdentifier, parentAssetId)
    .input('child', sql.UniqueIdentifier, childAssetId)
    .input('kind', sql.NVarChar(80), derivationType)
    .input('details', sql.NVarChar(sql.MAX), jsonText(details))
    .input('created', sql.DateTime2(3), createdAt)
    .query(`IF NOT EXISTS (SELECT 1 FROM dbo.AssetDerivations WITH (UPDLOCK,HOLDLOCK)
                            WHERE ParentAssetId=@parent AND ChildAssetId=@child AND DerivationType=@kind)
            INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,DerivationType,DetailsJson,CreatedAt)
            VALUES(@id,@parent,@child,@kind,@details,@created);`);
}

async function validatePlanReference(tx, { songId, planRevisionId, sectionInstanceId }, RequestClass = sql.Request) {
  if (!planRevisionId && !sectionInstanceId) return null;
  if (!planRevisionId || !sectionInstanceId) return { reason: 'plan_section_pair_required' };
  const result = await new RequestClass(tx)
    .input('song', sql.UniqueIdentifier, songId)
    .input('revision', sql.UniqueIdentifier, planRevisionId)
    .query(`SELECT pr.DocumentJson
            FROM dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK)
            JOIN dbo.SongPlans p ON p.PlanId=pr.PlanId
            WHERE p.SongId=@song AND pr.PlanRevisionId=@revision;`);
  if (!result.recordset[0]) return { reason: 'plan_revision_not_in_song' };
  let document;
  try { document = JSON.parse(result.recordset[0].DocumentJson); } catch { return { reason: 'invalid_plan_document' }; }
  const exists = Array.isArray(document.sectionInstances)
    && document.sectionInstances.some(instance => String(instance?.id).toLowerCase() === sectionInstanceId.toLowerCase());
  return exists ? null : { reason: 'section_instance_not_in_revision' };
}

async function getSongAudioByRoles(songId, assetId, roles, { database = withDb, RequestClass = sql.Request } = {}) {
  return database(async pool => {
    const request = new RequestClass(pool)
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, assetId);
    const roleParameters = roles.map((role, index) => {
      const name = `role${index}`;
      request.input(name, sql.NVarChar(24), role);
      return `@${name}`;
    });
    const result = await request.query(`SELECT a.AssetId,a.Sha256,a.ContentType,a.ByteCount,a.DurationMs,a.SampleRateHz,a.Channels,
                     s.DecodeSampleRateHz,s.SampleCount,s.FileName,s.Role,s.SourceAssetId,s.VariantSlot,s.PeaksAssetId
              FROM dbo.SongAudioAssets s JOIN dbo.Assets a ON a.AssetId=s.AssetId
              WHERE s.SongId=@song AND s.AssetId=@asset AND s.Role IN (${roleParameters.join(',')});`);
    const row = result.recordset[0];
    return row ? {
      asset: assetEntry({ ...row, SampleRateHz: row.SampleRateHz, Channels: row.Channels }),
      fileName: row.FileName,
      role: row.Role,
      ...(row.Role === 'estimated_stem' ? { sourceAssetId: row.SourceAssetId } : {}),
      decodeSampleRateHz: Number(row.DecodeSampleRateHz),
      sampleCount: Number(row.SampleCount),
      peaksAssetId: row.PeaksAssetId
    } : null;
  });
}

// Stem separation is deliberately limited to original, user-provided sources.
export async function getSongAudioSource(songId, assetId, dependencies = {}) {
  return getSongAudioByRoles(songId, assetId, ['source'], dependencies);
}

// Arrange regions and local Flip may use an estimated stem while retaining the
// same-Song link and exact decoder evidence. This lookup is not used for stem
// separation, so estimated outputs cannot be recursively separated by mistake.
export async function getSongAudioRegionSource(songId, assetId, dependencies = {}) {
  return getSongAudioByRoles(songId, assetId, ['source', 'estimated_stem'], dependencies);
}

// Reconstruction alone can consume a registered separated estimate. The
// separator's original-only resolver above must not become recursive. Read
// lineage from same-Song links/derivations, never a deduplicated Asset's global
// ProvenanceJson (which can describe another Song or the first role alias).
export async function getSongWaveformSource(songId, assetId, { database = withDb, RequestClass = sql.Request } = {}) {
  const source = await getSongAudioByRoles(songId, assetId, ['source', 'estimated_stem'], { database, RequestClass });
  if (!source || source.role === 'source') return source;
  const invalid = () => { throw new HttpError(409, 'waveform_source_provenance_changed', 'The estimated stem no longer has verified same-Song separation lineage.'); };
  const parse = value => { try { const parsed = JSON.parse(value); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) invalid(); return parsed; } catch { return invalid(); } };
  return database(async pool => {
    const linked = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, assetId).input('parent', sql.UniqueIdentifier, source.sourceAssetId)
      .query(`SELECT p.AssetId AS ParentAssetId,a.Sha256 AS ParentSha256,p.DecodeSampleRateHz AS ParentDecodeSampleRateHz,
                     p.SampleCount AS ParentSampleCount,d.DetailsJson,r.Role AS StemRole
              FROM dbo.SongAudioAssets p JOIN dbo.Assets a ON a.AssetId=p.AssetId
              JOIN dbo.AssetDerivations d ON d.ParentAssetId=p.AssetId AND d.ChildAssetId=@asset AND d.DerivationType='htdemucs_estimated_stem'
              JOIN dbo.SongAssets r ON r.SongId=p.SongId AND r.AssetId=@asset
                AND r.Role IN ('estimated_drums','estimated_bass','estimated_other','estimated_vocals','estimated_guitar','estimated_piano')
              WHERE p.SongId=@song AND p.AssetId=@parent AND p.Role='source';`);
    const rows = linked.recordset;
    if (!rows.length || new Set(rows.map(row => row.DetailsJson)).size !== 1) invalid();
    const row = rows[0], details = parse(row.DetailsJson), parentAssetId = String(row.ParentAssetId).toLowerCase(), parentSha256 = hex32(row.ParentSha256);
    const parentDecodeSampleRateHz = Number(row.ParentDecodeSampleRateHz), parentSampleCount = Number(row.ParentSampleCount);
    const stemRoles = [...new Set(rows.map(row => estimatedStemRoles.get(row.StemRole)))].sort();
    if (parentAssetId !== String(source.sourceAssetId).toLowerCase() || !/^[a-f0-9]{64}$/.test(parentSha256)
        || !Number.isSafeInteger(parentDecodeSampleRateHz) || parentDecodeSampleRateHz < 1 || !Number.isSafeInteger(parentSampleCount) || parentSampleCount < 1
        || !stemRoles.length || stemRoles.some(role => !role) || details.estimated !== true
        || details.sourceSha256 !== parentSha256 || details.outputSha256 !== source.asset.sha256
        || !['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(details.stemName) || typeof details.modelRevision !== 'string' || !details.modelRevision.length || details.modelRevision.length > 200) invalid();
    let jobId;
    try { jobId = requireUuid(details.jobId, 'separationJobId'); } catch { invalid(); }
    const validateRegion = region => {
      if (region !== undefined && (!region || Object.keys(region).sort().join(',') !== 'endSample,sampleRateHz,startSample'
          || !Number.isSafeInteger(region.startSample) || region.startSample < 0
          || !Number.isSafeInteger(region.endSample) || region.endSample <= region.startSample
          || region.endSample > parentSampleCount || region.sampleRateHz !== parentDecodeSampleRateHz
          || !Number.isSafeInteger(source.decodeSampleRateHz) || source.decodeSampleRateHz < 1 || !Number.isSafeInteger(source.sampleCount) || source.sampleCount < 1
          || Math.abs(source.sampleCount / source.decodeSampleRateHz - (region.endSample - region.startSample) / region.sampleRateHz) > 1 / source.decodeSampleRateHz + 1e-9)) invalid();
    };
    validateRegion(details.sourceRegion);
    const manifests = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId)
      .input('parent', sql.UniqueIdentifier, parentAssetId).input('asset', sql.UniqueIdentifier, assetId)
      .query(`SELECT TOP (65) a.AssetId,a.Sha256,a.ContentType,d.DetailsJson
              FROM dbo.AssetDerivations d JOIN dbo.Assets a ON a.AssetId=d.ChildAssetId
              JOIN dbo.SongAssets s ON s.AssetId=a.AssetId AND s.SongId=@song AND s.Role='separation_receipt'
              WHERE d.ParentAssetId=@parent AND d.DerivationType='htdemucs_separation_manifest'
                AND EXISTS (SELECT 1 FROM OPENJSON(d.DetailsJson,'$.outputAssetIds') outputs
                            WHERE TRY_CONVERT(uniqueidentifier,outputs.[value])=@asset);`);
    if (manifests.recordset.length > 64) throw new HttpError(409, 'waveform_source_provenance_bound', 'This stem has more separation receipts than the bounded reconstruction evidence can retain. Existing saved jobs were not changed.');
    const receipts = manifests.recordset.map(saved => {
      const manifest = parse(saved.DetailsJson), sha256 = hex32(saved.Sha256);
      if (saved.ContentType !== 'application/json' || !/^[a-f0-9]{64}$/.test(sha256) || manifest.receiptSha256 !== sha256
          || manifest.sourceSha256 !== parentSha256 || typeof manifest.modelRevision !== 'string' || !manifest.modelRevision.length || manifest.modelRevision.length > 200
          || !Array.isArray(manifest.outputAssetIds) || !manifest.outputAssetIds.some(id => String(id).toLowerCase() === assetId.toLowerCase())) invalid();
      let receiptJobId;
      try { receiptJobId = requireUuid(manifest.jobId, 'separationJobId'); } catch { invalid(); }
      validateRegion(manifest.sourceRegion);
      let outputRoles;
      if (manifest.outputRoles !== undefined) {
        if (!Array.isArray(manifest.outputRoles) || manifest.outputRoles.length > 6
            || manifest.outputRoles.some(output => !output || typeof output !== 'object' || !['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(output.name)
              || !/^[a-f0-9]{64}$/.test(output.sha256 ?? '') || !manifest.outputAssetIds.some(id => String(id).toLowerCase() === String(output.assetId).toLowerCase()))
            || new Set(manifest.outputRoles.map(output => output.name)).size !== manifest.outputRoles.length) invalid();
        outputRoles = manifest.outputRoles.map(output => ({ name: output.name, assetId: String(output.assetId).toLowerCase(), sha256: output.sha256 })).sort((a, b) => a.name.localeCompare(b.name));
      }
      return { assetId: String(saved.AssetId).toLowerCase(), sha256, jobId: receiptJobId, modelRevision: manifest.modelRevision,
        sourceRegion: manifest.sourceRegion ?? null, detailsSha256: sha256Hex(stableJson(manifest)),
        ...(typeof manifest.modelName === 'string' ? { modelName: manifest.modelName } : {}), ...(outputRoles ? { outputRoles } : {}) };
    }).sort((a, b) => a.assetId.localeCompare(b.assetId));
    // Extended categories require a real six-target, same-Song receipt map.
    // A guitar/piano alias alone cannot relabel the legacy four-target 'other'.
    for (const role of stemRoles.filter(role => ['guitar', 'piano'].includes(role))) {
      if (!receipts.some(receipt => isSixStemModel(receipt.modelName) && receipt.outputRoles?.map(output => output.name).sort().join(',') === 'bass,drums,guitar,other,piano,vocals'
          && receipt.outputRoles.some(output => output.name === role && output.assetId === assetId.toLowerCase() && output.sha256 === source.asset.sha256))) invalid();
    }
    // Content deduplication can retain the first global derivation while this
    // Song has a later receipt for the same bytes from another source interval.
    // Prefer its actual same-Song receipt evidence, never the first writer's
    // range or job. Multiple incompatible mappings require explicit future
    // separation-job selection; do not silently choose one of those ranges.
    if (new Set(receipts.map(receipt => stableJson(receipt.sourceRegion))).size > 1
        || new Set(receipts.map(receipt => receipt.modelRevision)).size > 1)
      throw new HttpError(409, 'waveform_source_provenance_ambiguous', 'These identical stem bytes have multiple separation ranges or models in this Song. An explicit separation result is required before reconstruction.');
    const sourceRegion = receipts.length ? receipts[0].sourceRegion ?? undefined : details.sourceRegion;
    return { ...source, waveformProvenance: {
      schemaVersion: 'serviceroad.waveform.estimated-source.v1', category: 'estimated_separated_source', estimated: true,
      parentAssetId, parentSha256, parentDecodeSampleRateHz, parentSampleCount, stemRoles,
      derivation: { type: 'htdemucs_estimated_stem', jobId, modelRevision: details.modelRevision, recordedStemRole: details.stemName,
        outputSha256: details.outputSha256, detailsSha256: sha256Hex(stableJson(details)), ...(details.sourceRegion ? { recordedSourceRegion: structuredClone(details.sourceRegion) } : {}) },
      // Legacy links can have no same-Song receipt; keep that limitation exact.
      receipts, rangeEvidence: receipts.length ? 'same_song_separation_receipts' : 'registered_asset_derivation',
      ...(sourceRegion ? { sourceRegion: structuredClone(sourceRegion), alignment: 'original_source_region_to_output_zero' } : {})
    } };
  });
}

export async function registerSourceAudio({ songId, assetId, peaksAssetId, fileName, contentType, decodeSampleRateHz, sampleCount }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('asset', sql.UniqueIdentifier, assetId)
        .query(`SELECT SongId,AssetId,Role,FileName,DecodeSampleRateHz,SampleCount,PeaksAssetId
                FROM dbo.SongAudioAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset;`);
      if (!existing.recordset.length) {
        const now = new Date();
        await new sql.Request(tx)
          .input('song', sql.UniqueIdentifier, songId)
          .input('asset', sql.UniqueIdentifier, assetId)
          .input('role', sql.VarChar(24), 'source')
          .input('name', sql.NVarChar(240), fileName)
          .input('rate', sql.Int, decodeSampleRateHz)
          .input('samples', sql.BigInt, sampleCount)
          .input('peaks', sql.UniqueIdentifier, peaksAssetId)
          .input('created', sql.DateTime2(3), now)
          .query(`INSERT dbo.SongAudioAssets(SongId,AssetId,Role,FileName,DecodeSampleRateHz,SampleCount,PeaksAssetId,SourceAssetId,VariantSlot,CreatedAt)
                  VALUES(@song,@asset,@role,@name,@rate,@samples,@peaks,NULL,NULL,@created);`);
        await insertSongLink(tx, { songId, assetId, role: 'audio_source', createdAt: now });
        await insertSongLink(tx, { songId, assetId: peaksAssetId, role: 'waveform_peaks', createdAt: now });
        await insertDerivation(tx, {
          parentAssetId: assetId,
          childAssetId: peaksAssetId,
          derivationType: 'waveform_peaks',
          details: { sourceContentType: contentType, sampleRateHz: decodeSampleRateHz, sampleCount },
          createdAt: now
        });
      }
      await tx.commit();
      return await getSongAudioSource(songId, assetId);
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function registerEstimatedStemOutputs({ songId, sourceAssetId, jobId, modelRevision, sourceSha256, sourceRegion, modelName, outputs, receiptAssetId, receiptSha256 }, { database = withDb, RequestClass = sql.Request, TransactionClass = sql.Transaction } = {}) {
  modelName = normalizeStemModelName(modelName);
  const spec = stemModelSpec(modelName);
  if (!exactStemNames(outputs?.map(output => output?.name), modelName)) throw new TypeError(`Exactly the admitted ${spec.names.join(', ')} estimated stem outputs are required.`);
  if (modelName && (modelRevision !== spec.model.revision || !receiptAssetId || outputs.some(output => !/^[a-f0-9]{64}$/.test(output.sha256 ?? '')))) throw new TypeError('Six-stem registration requires its pinned model revision, every output hash and complete saved receipt.');
  if ((receiptAssetId === undefined) !== (receiptSha256 === undefined) || (receiptAssetId !== undefined && !/^[a-f0-9]{64}$/.test(receiptSha256))) throw new TypeError('A separation receipt requires its exact asset identity and SHA-256.');
  return database(async pool => {
    const tx = new TransactionClass(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const source = await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('asset', sql.UniqueIdentifier, sourceAssetId)
        .query(`SELECT s.AssetId,a.Sha256,s.DecodeSampleRateHz,s.SampleCount FROM dbo.SongAudioAssets s WITH (UPDLOCK,HOLDLOCK)
                JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=s.AssetId
                WHERE s.SongId=@song AND s.AssetId=@asset AND s.Role='source';`);
      if (!source.recordset.length) {
        await tx.rollback();
        return false;
      }
      if (hex32(source.recordset[0].Sha256) !== sourceSha256) throw new Error('The separation source hash changed before registration.');
      if (sourceRegion !== undefined && (!sourceRegion || Object.keys(sourceRegion).sort().join(',') !== 'endSample,sampleRateHz,startSample'
          || !Number.isSafeInteger(sourceRegion.startSample) || sourceRegion.startSample < 0
          || !Number.isSafeInteger(sourceRegion.endSample) || sourceRegion.endSample <= sourceRegion.startSample
          || sourceRegion.endSample > Number(source.recordset[0].SampleCount)
          || sourceRegion.sampleRateHz !== Number(source.recordset[0].DecodeSampleRateHz))) throw new Error('The separation source region changed before registration.');
      if (receiptAssetId !== undefined) {
        const savedReceipt = await new RequestClass(tx).input('receipt', sql.UniqueIdentifier, receiptAssetId)
          .query('SELECT Sha256,ContentType FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId=@receipt;');
        if (!savedReceipt.recordset[0] || hex32(savedReceipt.recordset[0].Sha256) !== receiptSha256 || savedReceipt.recordset[0].ContentType !== 'application/json') throw new Error('The saved separation receipt does not match its immutable bytes.');
      }
      if (modelName) {
        const duration = sourceRegion ? (sourceRegion.endSample - sourceRegion.startSample) / sourceRegion.sampleRateHz
          : Number(source.recordset[0].SampleCount) / Number(source.recordset[0].DecodeSampleRateHz);
        if (!Number.isFinite(duration) || duration <= 0 || outputs.some(output => output.decodeSampleRateHz !== 44100 || !Number.isSafeInteger(output.sampleCount)
            || output.sampleCount !== outputs[0].sampleCount || Math.abs(output.sampleCount / 44100 - duration) > 1 / 44100 + 1e-9)) throw new Error('Six-stem outputs must share the exact admitted source duration and normalized clock.');
      }
      const now = new Date();
      for (const output of outputs) {
        if (modelName) {
          const saved = await new RequestClass(tx).input('asset', sql.UniqueIdentifier, output.assetId)
            .query('SELECT Sha256,ContentType,SampleRateHz,Channels FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId=@asset;');
          const row = saved.recordset[0];
          if (!row || hex32(row.Sha256) !== output.sha256 || row.ContentType !== 'audio/wav' || Number(row.SampleRateHz) !== 44100 || Number(row.Channels) !== 2) throw new Error('A named six-stem output does not match its saved audio identity.');
        }
        const existing = await new RequestClass(tx)
          .input('song', sql.UniqueIdentifier, songId)
          .input('asset', sql.UniqueIdentifier, output.assetId)
          .query(`SELECT Role,SourceAssetId,DecodeSampleRateHz,SampleCount,PeaksAssetId
                  FROM dbo.SongAudioAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset;`);
        const row = existing.recordset[0];
        if (row && (row.Role !== 'estimated_stem' || String(row.SourceAssetId).toLowerCase() !== sourceAssetId.toLowerCase()
          || Number(row.DecodeSampleRateHz) !== output.decodeSampleRateHz || Number(row.SampleCount) !== output.sampleCount
          || String(row.PeaksAssetId).toLowerCase() !== output.peaksAssetId.toLowerCase())) {
          throw new Error('An estimated stem Asset is already registered with different Song, source, or decoded-audio evidence.');
        }
        if (!row) {
          await new RequestClass(tx)
            .input('song', sql.UniqueIdentifier, songId)
            .input('asset', sql.UniqueIdentifier, output.assetId)
            .input('role', sql.VarChar(24), 'estimated_stem')
            .input('name', sql.NVarChar(240), output.fileName)
            .input('rate', sql.Int, output.decodeSampleRateHz)
            .input('samples', sql.BigInt, output.sampleCount)
            .input('peaks', sql.UniqueIdentifier, output.peaksAssetId)
            .input('source', sql.UniqueIdentifier, sourceAssetId)
            .input('created', sql.DateTime2(3), now)
            .query(`INSERT dbo.SongAudioAssets(SongId,AssetId,Role,FileName,DecodeSampleRateHz,SampleCount,PeaksAssetId,SourceAssetId,VariantSlot,CreatedAt)
                    VALUES(@song,@asset,@role,@name,@rate,@samples,@peaks,@source,NULL,@created);`);
        }
        await insertSongLink(tx, { songId, assetId: output.assetId, role: `estimated_${output.name}`, createdAt: now }, RequestClass);
        await insertSongLink(tx, { songId, assetId: output.peaksAssetId, role: 'waveform_peaks', createdAt: now }, RequestClass);
        await insertDerivation(tx, {
          parentAssetId: sourceAssetId,
          childAssetId: output.assetId,
          derivationType: 'htdemucs_estimated_stem',
          details: { estimated: true, ...(modelName ? { modelName } : {}), jobId, stemName: output.name, sourceSha256, outputSha256: output.sha256, modelRevision, ...(sourceRegion ? { sourceRegion } : {}) },
          createdAt: now
        }, RequestClass);
        await insertDerivation(tx, {
          parentAssetId: output.assetId,
          childAssetId: output.peaksAssetId,
          derivationType: 'waveform_peaks',
          details: { sampleRateHz: output.decodeSampleRateHz, sampleCount: output.sampleCount, decoder: output.decoder, decoderVersion: output.decoderVersion },
          createdAt: now
        }, RequestClass);
      }
      if (receiptAssetId !== undefined) {
        await insertSongLink(tx, { songId, assetId: receiptAssetId, role: 'separation_receipt', createdAt: now }, RequestClass);
        await insertDerivation(tx, { parentAssetId: sourceAssetId, childAssetId: receiptAssetId, derivationType: 'htdemucs_separation_manifest', details: { jobId, sourceSha256, receiptSha256, modelRevision, ...(modelName ? { modelName, outputRoles: outputs.map(output => ({ name: output.name, assetId: output.assetId, sha256: output.sha256 })) } : {}), outputAssetIds: outputs.map(output => output.assetId), ...(sourceRegion ? { sourceRegion } : {}) }, createdAt: now }, RequestClass);
      }
      await tx.commit();
      return true;
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

async function validateRegionSource(tx, { songId, sourceAssetId, startSample, endSample, sampleRateHz }, RequestClass = sql.Request) {
  const result = await new RequestClass(tx)
      .input('song', sql.UniqueIdentifier, songId)
      .input('asset', sql.UniqueIdentifier, sourceAssetId)
      .query(`SELECT Role,DecodeSampleRateHz,SampleCount FROM dbo.SongAudioAssets WITH (UPDLOCK,HOLDLOCK)
            WHERE SongId=@song AND AssetId=@asset AND Role IN ('source','estimated_stem');`);
  const row = result.recordset[0];
  if (!row) return { reason: 'source_not_linked_to_song' };
  if (!['source', 'estimated_stem'].includes(row.Role)) return { reason: 'unsupported_source_role' };
  const sampleCount = Number(row.SampleCount);
  const rate = Number(row.DecodeSampleRateHz);
  if (sampleRateHz !== rate) return { reason: 'sample_rate_mismatch', expectedSampleRateHz: rate };
  if (startSample < 0 || endSample <= startSample || endSample > sampleCount) {
    return { reason: 'sample_range_out_of_bounds', sampleCount };
  }
  return { sourceRole: row.Role };
}

export async function getAudioRegion(songId, regionId, { database = withDb, RequestClass = sql.Request } = {}) {
  return database(async pool => {
    const result = await new RequestClass(pool)
      .input('song', sql.UniqueIdentifier, songId)
      .input('region', sql.UniqueIdentifier, regionId)
      .query('SELECT * FROM dbo.AudioRegions WHERE SongId=@song AND RegionId=@region;');
    return audioRegionRow(result.recordset[0]);
  });
}

export async function saveAudioRegion({ songId, regionId = null, sourceAssetId, startSample, endSample, sampleRateHz, label = null, intent, inspirationRole = null, sampleType = null, tempoBpm = null, musicalKey = null, planRevisionId = null, sectionInstanceId = null }, { database = withDb, RequestClass = sql.Request, TransactionClass = sql.Transaction, createRegionId = null } = {}) {
  // Private worker option, never forwarded from the ordinary region API body.
  // A repeated creation observes the exact original interval; it cannot edit it.
  if (createRegionId !== null) {
    createRegionId = requireUuid(createRegionId, 'createRegionId');
    if (regionId !== null) throw new HttpError(400, 'audio_region_creation_conflict', 'Choose either immutable region creation or an existing-region edit.');
  }
  return database(async pool => {
    const tx = new TransactionClass(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const source = await validateRegionSource(tx, { songId, sourceAssetId, startSample, endSample, sampleRateHz }, RequestClass);
      if (source.reason) {
        await tx.rollback();
        return { invalidSource: source };
      }
      const sourceRole = source.sourceRole;
      const planError = await validatePlanReference(tx, { songId, planRevisionId, sectionInstanceId }, RequestClass);
      if (planError) {
        await tx.rollback();
        return { invalidPlan: planError };
      }
      const now = new Date();
      if (createRegionId) {
        const found = await new RequestClass(tx).input('song', sql.UniqueIdentifier, songId)
          .input('region', sql.UniqueIdentifier, createRegionId)
          .query('SELECT * FROM dbo.AudioRegions WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
        if (found.recordset.length) {
          const saved = audioRegionRow(found.recordset[0]);
          const identity = value => ({ sourceAssetId: value.sourceAssetId.toLowerCase(), startSample: Number(value.startSample),
            endSample: Number(value.endSample), sampleRateHz: Number(value.sampleRateHz), label: value.label ?? null,
            intent: value.intent, inspirationRole: value.inspirationRole ?? null, sampleType: value.sampleType ?? null,
            tempoBpm: value.tempoBpm ?? null, musicalKey: value.musicalKey ?? null,
            planRevisionId: value.planRevisionId?.toLowerCase() ?? null, sectionInstanceId: value.sectionInstanceId?.toLowerCase() ?? null });
          if (stableJson(identity(saved)) !== stableJson(identity({ sourceAssetId, startSample, endSample, sampleRateHz,
            label, intent, inspirationRole, sampleType, tempoBpm, musicalKey, planRevisionId, sectionInstanceId }))) {
            throw new HttpError(409, 'audio_region_creation_conflict', 'This saved region creation belongs to a different source or interval.');
          }
          await tx.commit();
          return saved;
        }
      }
      if (regionId) {
        const current = await new RequestClass(tx)
          .input('song', sql.UniqueIdentifier, songId)
          .input('region', sql.UniqueIdentifier, regionId)
          .query('SELECT RegionId FROM dbo.AudioRegions WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
        if (!current.recordset.length) {
          await tx.rollback();
          return null;
        }
        await new RequestClass(tx)
          .input('song', sql.UniqueIdentifier, songId)
          .input('region', sql.UniqueIdentifier, regionId)
          .input('asset', sql.UniqueIdentifier, sourceAssetId)
          .input('role', sql.VarChar(24), sourceRole)
          .input('start', sql.BigInt, startSample)
          .input('end', sql.BigInt, endSample)
          .input('rate', sql.Int, sampleRateHz)
          .input('label', sql.NVarChar(200), label)
          .input('intent', sql.VarChar(24), intent)
          .input('inspiration', sql.VarChar(32), inspirationRole)
          .input('sampleType', sql.VarChar(16), sampleType)
          .input('tempo', sql.Decimal(5, 2), tempoBpm)
          .input('musicalKey', sql.NVarChar(32), musicalKey)
          .input('revision', sql.UniqueIdentifier, planRevisionId)
          .input('section', sql.NVarChar(36), sectionInstanceId)
          .input('updated', sql.DateTime2(3), now)
          .query(`UPDATE dbo.AudioRegions SET SourceAssetId=@asset,SourceRole=@role,StartSample=@start,EndSample=@end,SampleRateHz=@rate,
                    Label=@label,Intent=@intent,InspirationRole=@inspiration,SampleType=@sampleType,TempoBpm=@tempo,MusicalKey=@musicalKey,
                    PlanRevisionId=@revision,SectionInstanceId=@section,UpdatedAt=@updated
                  WHERE SongId=@song AND RegionId=@region;`);
      } else {
        regionId = createRegionId ?? newId();
        await new RequestClass(tx)
          .input('region', sql.UniqueIdentifier, regionId)
          .input('song', sql.UniqueIdentifier, songId)
          .input('asset', sql.UniqueIdentifier, sourceAssetId)
          .input('role', sql.VarChar(24), sourceRole)
          .input('start', sql.BigInt, startSample)
          .input('end', sql.BigInt, endSample)
          .input('rate', sql.Int, sampleRateHz)
          .input('label', sql.NVarChar(200), label)
          .input('intent', sql.VarChar(24), intent)
          .input('inspiration', sql.VarChar(32), inspirationRole)
          .input('sampleType', sql.VarChar(16), sampleType)
          .input('tempo', sql.Decimal(5, 2), tempoBpm)
          .input('musicalKey', sql.NVarChar(32), musicalKey)
          .input('revision', sql.UniqueIdentifier, planRevisionId)
          .input('section', sql.NVarChar(36), sectionInstanceId)
          .input('created', sql.DateTime2(3), now)
          .query(`INSERT dbo.AudioRegions(RegionId,SongId,SourceAssetId,SourceRole,StartSample,EndSample,SampleRateHz,Label,Intent,InspirationRole,SampleType,TempoBpm,MusicalKey,PlanRevisionId,SectionInstanceId,CreatedAt,UpdatedAt)
                  VALUES(@region,@song,@asset,@role,@start,@end,@rate,@label,@intent,@inspiration,@sampleType,@tempo,@musicalKey,@revision,@section,@created,@created);`);
      }
      await tx.commit();
      return await getAudioRegion(songId, regionId, { database, RequestClass });
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function createFlipSet({ songId, regionId, expectedRegion, algorithmVersion, preset, candidates }, {
  database = withDb,
  RequestClass = sql.Request,
  TransactionClass = sql.Transaction
} = {}) {
  return database(async pool => {
    const tx = new TransactionClass(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const regionResult = await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('region', sql.UniqueIdentifier, regionId)
        .query('SELECT SourceAssetId,StartSample,EndSample,SampleRateHz,Intent FROM dbo.AudioRegions WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RegionId=@region;');
      const region = regionResult.recordset[0];
      if (!region) {
        await tx.rollback();
        return null;
      }
      if (region.Intent !== 'flip') {
        await tx.rollback();
        return { invalidIntent: true };
      }
      if (!expectedRegion || String(region.SourceAssetId).toLowerCase() !== String(expectedRegion.sourceAssetId).toLowerCase()
          || Number(region.StartSample) !== expectedRegion.startSample
          || Number(region.EndSample) !== expectedRegion.endSample
          || Number(region.SampleRateHz) !== expectedRegion.sampleRateHz) {
        await tx.rollback();
        return { regionChanged: true };
      }
      const flipSetId = newId();
      const now = new Date();
      await new RequestClass(tx)
        .input('id', sql.UniqueIdentifier, flipSetId)
        .input('song', sql.UniqueIdentifier, songId)
        .input('region', sql.UniqueIdentifier, regionId)
        .input('algorithm', sql.NVarChar(120), algorithmVersion)
        .input('preset', sql.NVarChar(80), preset)
        .input('status', sql.VarChar(16), 'ready')
        .input('created', sql.DateTime2(3), now)
        .query(`INSERT dbo.FlipSets(FlipSetId,SongId,RegionId,AlgorithmVersion,Preset,Status,SelectedSlot,KeptCandidateId,CreatedAt,UpdatedAt)
                VALUES(@id,@song,@region,@algorithm,@preset,@status,NULL,NULL,@created,@created);`);

      for (const candidate of candidates) {
        const link = await new RequestClass(tx)
          .input('song', sql.UniqueIdentifier, songId)
          .input('asset', sql.UniqueIdentifier, candidate.assetId)
          .input('role', sql.VarChar(24), 'flip_candidate')
          .input('name', sql.NVarChar(240), candidate.fileName)
          .input('rate', sql.Int, candidate.sampleRateHz)
          .input('samples', sql.BigInt, candidate.sampleCount)
          .input('peaks', sql.UniqueIdentifier, candidate.peaksAssetId)
          .input('source', sql.UniqueIdentifier, region.SourceAssetId)
          .input('slot', sql.Char(1), candidate.slot)
          .input('created', sql.DateTime2(3), now)
          .query(`IF NOT EXISTS (SELECT 1 FROM dbo.SongAudioAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset)
                    INSERT dbo.SongAudioAssets(SongId,AssetId,Role,FileName,DecodeSampleRateHz,SampleCount,PeaksAssetId,SourceAssetId,VariantSlot,CreatedAt)
                    VALUES(@song,@asset,@role,@name,@rate,@samples,@peaks,@source,@slot,@created);
                  SELECT Role FROM dbo.SongAudioAssets WHERE SongId=@song AND AssetId=@asset;`);
        if (!link.recordset[0]) throw new Error('Candidate audio asset association was not created.');
        await insertSongLink(tx, { songId, assetId: candidate.assetId, role: 'audio_flip_candidate', createdAt: now });
        await insertSongLink(tx, { songId, assetId: candidate.peaksAssetId, role: 'waveform_peaks', createdAt: now });
        if (region.SourceAssetId !== candidate.assetId) {
          await insertDerivation(tx, {
            parentAssetId: region.SourceAssetId,
            childAssetId: candidate.assetId,
            derivationType: 'audio_flip',
            details: { flipSetId, regionId, slot: candidate.slot, algorithmVersion, preset, recipe: candidate.recipe },
            createdAt: now
          });
        }
        await insertDerivation(tx, {
          parentAssetId: candidate.assetId,
          childAssetId: candidate.peaksAssetId,
          derivationType: 'waveform_peaks',
          details: { sampleRateHz: candidate.sampleRateHz, sampleCount: candidate.sampleCount },
          createdAt: now
        });
        await new RequestClass(tx)
          .input('id', sql.UniqueIdentifier, candidate.id || newId())
          .input('flip', sql.UniqueIdentifier, flipSetId)
          .input('song', sql.UniqueIdentifier, songId)
          .input('slot', sql.Char(1), candidate.slot)
          .input('asset', sql.UniqueIdentifier, candidate.assetId)
          .input('recipe', sql.NVarChar(sql.MAX), jsonText(candidate.recipe))
          .input('created', sql.DateTime2(3), now)
          .query(`INSERT dbo.FlipCandidates(CandidateId,FlipSetId,SongId,Slot,AssetId,RecipeJson,CreatedAt)
                  VALUES(@id,@flip,@song,@slot,@asset,@recipe,@created);`);
      }
      await tx.commit();
      return await getFlipSet(songId, flipSetId);
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function decideFlipSet({ songId, flipSetId, choice, keep }, { database = withDb, RequestClass = sql.Request, TransactionClass = sql.Transaction } = {}) {
  return database(async pool => {
    const tx = new TransactionClass(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const setResult = await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('id', sql.UniqueIdentifier, flipSetId)
        .query('SELECT FlipSetId FROM dbo.FlipSets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND FlipSetId=@id;');
      if (!setResult.recordset.length) {
        await tx.rollback();
        return null;
      }
      const candidateResult = choice === 'none' ? null : await new RequestClass(tx)
        .input('flip', sql.UniqueIdentifier, flipSetId)
        .input('slot', sql.Char(1), choice)
        .query('SELECT CandidateId FROM dbo.FlipCandidates WHERE FlipSetId=@flip AND Slot=@slot;');
      if (choice !== 'none' && !candidateResult?.recordset[0]) {
        await tx.rollback();
        return { invalidChoice: true };
      }
      const candidateId = keep && choice !== 'none' ? candidateResult.recordset[0].CandidateId : null;
      await new RequestClass(tx)
        .input('song', sql.UniqueIdentifier, songId)
        .input('id', sql.UniqueIdentifier, flipSetId)
        .input('choice', sql.VarChar(8), choice)
        .input('candidate', sql.UniqueIdentifier, candidateId)
        .input('updated', sql.DateTime2(3), new Date())
        .query('UPDATE dbo.FlipSets SET SelectedSlot=@choice,KeptCandidateId=@candidate,UpdatedAt=@updated WHERE SongId=@song AND FlipSetId=@id;');
      await tx.commit();
      return await getFlipSet(songId, flipSetId, { database, RequestClass });
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  });
}

export async function getFlipSet(songId, flipSetId, { database = withDb, RequestClass = sql.Request } = {}) {
  return database(async pool => {
    const result = await new RequestClass(pool)
      .input('song', sql.UniqueIdentifier, songId)
      .input('id', sql.UniqueIdentifier, flipSetId)
      .query(`SELECT f.FlipSetId,f.SongId,f.RegionId,f.AlgorithmVersion,f.Preset,f.Status,f.SelectedSlot,f.KeptCandidateId,f.CreatedAt,f.UpdatedAt,
                     c.CandidateId,c.Slot,c.RecipeJson,a.AssetId,a.Sha256,a.ContentType,a.ByteCount,a.DurationMs,a.SampleRateHz,a.Channels
              FROM dbo.FlipSets f
              LEFT JOIN dbo.FlipCandidates c ON c.FlipSetId=f.FlipSetId
              LEFT JOIN dbo.Assets a ON a.AssetId=c.AssetId
              WHERE f.SongId=@song AND f.FlipSetId=@id ORDER BY c.Slot;`);
    if (!result.recordset.length) return null;
    const first = result.recordset[0];
    return {
      id: first.FlipSetId,
      songId: first.SongId,
      regionId: first.RegionId,
      algorithmVersion: first.AlgorithmVersion,
      preset: first.Preset,
      status: first.Status,
      selectedSlot: first.SelectedSlot,
      keptCandidateId: first.KeptCandidateId,
      createdAt: first.CreatedAt,
      updatedAt: first.UpdatedAt,
      candidates: result.recordset.filter(row => row.CandidateId).map(row => ({
        id: row.CandidateId,
        slot: row.Slot,
        asset: assetEntry(row),
        recipe: JSON.parse(row.RecipeJson)
      }))
    };
  });
}

const estimatedStemRoles = new Map([
  ['estimated_drums', 'drums'],
  ['estimated_bass', 'bass'],
  ['estimated_other', 'other'],
  ['estimated_vocals', 'vocals'],
  ['estimated_guitar', 'guitar'],
  ['estimated_piano', 'piano']
]);

export async function listAudioWorkbench(songId, { database = withDb, RequestClass = sql.Request } = {}) {
  return database(async pool => {
    const assetsResult = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId).query(`
      SELECT s.SongId,s.AssetId,s.Role,s.FileName,s.DecodeSampleRateHz,s.SampleCount,s.PeaksAssetId,s.SourceAssetId,s.VariantSlot,
             a.Sha256,a.ContentType,a.ByteCount,a.DurationMs,a.SampleRateHz,a.Channels,
             stemRoleLink.Role AS EstimatedStemSongAssetRole,
             CASE WHEN s.Role='estimated_stem' THEN JSON_VALUE(a.ProvenanceJson,'$.modelName') END AS StemModelName
      FROM dbo.SongAudioAssets s JOIN dbo.Assets a ON a.AssetId=s.AssetId
      LEFT JOIN dbo.SongAssets stemRoleLink
        ON stemRoleLink.SongId=s.SongId AND stemRoleLink.AssetId=s.AssetId AND s.Role='estimated_stem'
        AND stemRoleLink.Role IN ('estimated_drums','estimated_bass','estimated_other','estimated_vocals','estimated_guitar','estimated_piano')
      WHERE s.SongId=@song
      ORDER BY s.CreatedAt,a.AssetId,
        CASE stemRoleLink.Role WHEN 'estimated_drums' THEN 1 WHEN 'estimated_bass' THEN 2
             WHEN 'estimated_other' THEN 3 WHEN 'estimated_vocals' THEN 4
             WHEN 'estimated_guitar' THEN 5 WHEN 'estimated_piano' THEN 6 ELSE 7 END;`);
    const regionsResult = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId)
      .query('SELECT * FROM dbo.AudioRegions WHERE SongId=@song ORDER BY CreatedAt;');
    const flipResult = await new RequestClass(pool).input('song', sql.UniqueIdentifier, songId).query(`
      SELECT f.FlipSetId,f.SongId,f.RegionId,f.AlgorithmVersion,f.Preset,f.Status,f.SelectedSlot,f.KeptCandidateId,f.CreatedAt,f.UpdatedAt,
             c.CandidateId,c.Slot,c.RecipeJson,a.AssetId,a.Sha256,a.ContentType,a.ByteCount,a.DurationMs,a.SampleRateHz,a.Channels
      FROM dbo.FlipSets f
      LEFT JOIN dbo.FlipCandidates c ON c.FlipSetId=f.FlipSetId
      LEFT JOIN dbo.Assets a ON a.AssetId=c.AssetId
      WHERE f.SongId=@song ORDER BY f.CreatedAt,c.Slot;`);

    const stemRolesByAssetId = new Map();
    for (const row of assetsResult.recordset) {
      const stemRole = estimatedStemRoles.get(row.EstimatedStemSongAssetRole);
      if (!stemRole) continue;
      const roles = stemRolesByAssetId.get(row.AssetId) || [];
      if (!roles.includes(stemRole)) roles.push(stemRole);
      stemRolesByAssetId.set(row.AssetId, roles);
    }

    const uniqueAssetRows = new Map();
    for (const row of assetsResult.recordset) {
      if (!uniqueAssetRows.has(row.AssetId)) uniqueAssetRows.set(row.AssetId, row);
    }

    const assets = [...uniqueAssetRows.values()].map(row => {
      const stemRoles = row.Role === 'estimated_stem' ? stemRolesByAssetId.get(row.AssetId) || [] : [];
      const estimatedStemChoices = stemRoles.map(stemRole => ({
        assetId: row.AssetId,
        stemRole,
        ...(stemRoles.length > 1 ? { sharedStemRoles: [...stemRoles] } : {})
      }));
      return {
        songId: row.SongId,
        asset: assetEntry({
          AssetId: row.AssetId, Sha256: row.Sha256, ContentType: row.ContentType, ByteCount: row.ByteCount,
          DurationMs: row.DurationMs, SampleRateHz: row.SampleRateHz, Channels: row.Channels
        }),
        // Stems saved before names followed the model all say "HTDemucs - …".
        fileName: row.Role === 'estimated_stem' && row.StemModelName === 'bs_roformer_sw' ? row.FileName.replace(/^HTDemucs - /, 'BS-RoFormer SW - ') : row.FileName,
        role: row.Role,
        decodeSampleRateHz: Number(row.DecodeSampleRateHz),
        sampleCount: Number(row.SampleCount),
        sourceAssetId: row.SourceAssetId,
        variant: row.VariantSlot,
        peaksAssetId: row.PeaksAssetId,
        // The saved receipt names the model; older filenames always said HTDemucs.
        ...(row.Role === 'estimated_stem' ? { stemModel: row.StemModelName || 'htdemucs' } : {}),
        ...(estimatedStemChoices.length ? { estimatedStemChoices } : {})
      };
    });

    const regions = new Map(regionsResult.recordset.map(row => [row.RegionId, { ...audioRegionRow(row), flipSets: [] }]));
    const sets = new Map();
    for (const row of flipResult.recordset) {
      let flipSet = sets.get(row.FlipSetId);
      if (!flipSet) {
        flipSet = {
          id: row.FlipSetId,
          songId: row.SongId,
          regionId: row.RegionId,
          algorithmVersion: row.AlgorithmVersion,
          preset: row.Preset,
          status: row.Status,
          selectedSlot: row.SelectedSlot,
          keptCandidateId: row.KeptCandidateId,
          createdAt: row.CreatedAt,
          updatedAt: row.UpdatedAt,
          candidates: []
        };
        sets.set(row.FlipSetId, flipSet);
        regions.get(row.RegionId)?.flipSets.push(flipSet);
      }
      if (row.CandidateId) flipSet.candidates.push({
        id: row.CandidateId,
        slot: row.Slot,
        asset: assetEntry(row),
        recipe: JSON.parse(row.RecipeJson)
      });
    }
    return {
      assets: assets.map(({ peaksAssetId, ...entry }) => ({ ...entry, _peaksAssetId: peaksAssetId })),
      regions: [...regions.values()]
    };
  });
}

/** A derived estimate remains estimated. This is not a new four-stem model
 * result: its completed Take and immutable boundary receipt prove the single
 * derivative, while its parent retains the original separation lineage. */
export async function registerEstimatedAudioDerivative({ songId, assetId, sourceAssetId, sourceSha256,
  sha256, takeId, requestSha256, receiptAssetId, receiptSha256, peaksAssetId, peaksSha256,
  decodeSampleRateHz, sampleCount, sourceSampleCount, channels, fileName }) {
  return withDb(async pool => {
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const parent = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('parent', sql.UniqueIdentifier, sourceAssetId)
        .query(`SELECT a.Sha256,s.Role,s.DecodeSampleRateHz,s.SampleCount FROM dbo.SongAudioAssets s WITH (UPDLOCK,HOLDLOCK)
          JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=s.AssetId
          WHERE s.SongId=@song AND s.AssetId=@parent;`);
      const p = parent.recordset[0];
      if (!p || p.Role !== 'estimated_stem' || hex32(p.Sha256) !== sourceSha256
          || Number(p.DecodeSampleRateHz) !== decodeSampleRateHz || Number(p.SampleCount) !== sourceSampleCount)
        throw new Error('The bounded estimate parent lost its same-Song separation or decoded identity.');
      const selected = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('asset', sql.UniqueIdentifier, assetId)
        .input('take', sql.UniqueIdentifier, takeId).input('receipt', sql.UniqueIdentifier, receiptAssetId).input('peaks', sql.UniqueIdentifier, peaksAssetId)
        .query(`SELECT a.Sha256,a.MetadataJson,a.ProvenanceJson,a.SampleRateHz,a.Channels,
          g.RequestSha256,r.Sha256 AS ReceiptSha256,k.Sha256 AS PeaksSha256,k.MetadataJson AS PeaksMetadata
          FROM dbo.Takes t WITH (UPDLOCK,HOLDLOCK)
          JOIN dbo.Generations g WITH (UPDLOCK,HOLDLOCK) ON g.GenerationId=t.GenerationId
          JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=t.AudioAssetId
          JOIN dbo.Assets r WITH (UPDLOCK,HOLDLOCK) ON r.AssetId=t.ReceiptAssetId
          JOIN dbo.Assets k WITH (UPDLOCK,HOLDLOCK) ON k.AssetId=@peaks
          WHERE t.SongId=@song AND g.SongId=@song AND t.TakeId=@take AND a.AssetId=@asset
            AND r.AssetId=@receipt AND g.Status='succeeded';`);
      const row = selected.recordset[0], metadata = row && JSON.parse(row.MetadataJson), provenance = row && JSON.parse(row.ProvenanceJson);
      const peaks = row && JSON.parse(row.PeaksMetadata);
      if (!row || hex32(row.Sha256) !== sha256 || hex32(row.RequestSha256) !== requestSha256
          || hex32(row.ReceiptSha256) !== receiptSha256 || hex32(row.PeaksSha256) !== peaksSha256
          || metadata.kind !== 'requested-duration-boundary-v1' || metadata.estimated !== true || metadata.decodedSampleCount !== sampleCount
          || Number(row.SampleRateHz) !== decodeSampleRateHz || Number(row.Channels) !== channels
          || provenance.requestSha256 !== requestSha256 || provenance.parentAssetId?.toLowerCase() !== sourceAssetId.toLowerCase()
          || provenance.parentSha256 !== sourceSha256 || peaks.sampleRateHz !== decodeSampleRateHz || peaks.sampleCount !== sampleCount)
        throw new Error('The bounded estimate Take, decoded data or immutable parent/receipt evidence changed.');
      const existing = await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('asset', sql.UniqueIdentifier, assetId)
        .query('SELECT Role,SourceAssetId,DecodeSampleRateHz,SampleCount,PeaksAssetId FROM dbo.SongAudioAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset;');
      const prior = existing.recordset[0];
      if (prior && (prior.Role !== 'estimated_stem' || String(prior.SourceAssetId).toLowerCase() !== sourceAssetId.toLowerCase()
          || Number(prior.DecodeSampleRateHz) !== decodeSampleRateHz || Number(prior.SampleCount) !== sampleCount
          || String(prior.PeaksAssetId).toLowerCase() !== peaksAssetId.toLowerCase()))
        throw new Error('The bounded estimate already has conflicting source registration; it was not relabeled.');
      const createdAt = new Date();
      if (!prior) await new sql.Request(tx).input('song', sql.UniqueIdentifier, songId).input('asset', sql.UniqueIdentifier, assetId)
        .input('parent', sql.UniqueIdentifier, sourceAssetId).input('rate', sql.Int, decodeSampleRateHz).input('frames', sql.BigInt, sampleCount)
        .input('peaks', sql.UniqueIdentifier, peaksAssetId).input('name', sql.NVarChar(240), fileName).input('created', sql.DateTime2(3), createdAt)
        .query(`INSERT dbo.SongAudioAssets(SongId,AssetId,Role,FileName,DecodeSampleRateHz,SampleCount,PeaksAssetId,SourceAssetId,VariantSlot,CreatedAt)
          VALUES(@song,@asset,'estimated_stem',@name,@rate,@frames,@peaks,@parent,NULL,@created);`);
      await insertSongLink(tx, { songId, assetId, role: 'estimated_audio_derivative', createdAt });
      await insertSongLink(tx, { songId, assetId: peaksAssetId, role: 'waveform_peaks', createdAt });
      await insertSongLink(tx, { songId, assetId: receiptAssetId, role: 'duration_boundary_receipt', createdAt });
      await insertDerivation(tx, { parentAssetId: sourceAssetId, childAssetId: assetId, derivationType: 'estimated_duration_boundary',
        details: { estimated: true, sourceSha256, outputSha256: sha256, requestSha256, receiptAssetId, receiptSha256, sampleCount, sampleRateHz: decodeSampleRateHz }, createdAt });
      await insertDerivation(tx, { parentAssetId: assetId, childAssetId: peaksAssetId, derivationType: 'waveform_peaks',
        details: { sampleRateHz: decodeSampleRateHz, sampleCount, decoder: 'service-road-float32-wav-inspector', decoderVersion: '1' }, createdAt });
      await tx.commit();
      return true;
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  });
}

