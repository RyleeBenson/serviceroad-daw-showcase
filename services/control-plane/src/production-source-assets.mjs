import {HttpError,requireUuid} from './domain.mjs';

const fail=(referenceId,message)=>{throw new HttpError(409,'production_source_changed',message,{referenceId});};
export function productionSourceAssetClaims(references){
  return references.filter(reference=>reference.assetId||reference.sourceAsset?.assetId).map(reference=>{
    const source=reference.sourceAsset||reference,selection=reference.selection||reference;
    return {referenceId:reference.id,assetId:requireUuid(source.assetId,'source.assetId'),sha256:source.sha256??reference.sha256,
      byteCount:source.byteCount??reference.byteCount??null,kind:reference.kind,
      startSample:reference.kind==='audio'?Number(selection.startSample):null,endSample:reference.kind==='audio'?Number(selection.endSample):null,sampleRateHz:reference.kind==='audio'?selection.sampleRateHz:null};
  });
}
export function assertProductionSourceAssetRows(claims,rows){
  for(const claim of claims){
    const row=rows.find(row=>String(row.ReferenceId).toLowerCase()===String(claim.referenceId).toLowerCase());
    if(!row?.AssetId||row.IsLinked!==true&&row.IsLinked!==1)fail(claim.referenceId,'The original source is no longer linked to this Song.');
    if(String(row.AssetId).toLowerCase()!==claim.assetId||String(row.AssetSha256).toLowerCase()!==claim.sha256)fail(claim.referenceId,'The original source asset identity or SHA-256 changed.');
    if(claim.byteCount!==null&&String(row.ByteCount)!==String(claim.byteCount))fail(claim.referenceId,'The original source byte count changed.');
    if(claim.kind==='audio'){
      if(!String(row.ContentType).toLowerCase().startsWith('audio/')||Number(row.DecodedSampleRateHz)!==claim.sampleRateHz||!Number.isSafeInteger(Number(row.DecodedSampleCount))||Number(row.DecodedSampleCount)<1)
        fail(claim.referenceId,'The original audio has no matching exact decoded frame evidence.');
      if(!Number.isSafeInteger(claim.startSample)||!Number.isSafeInteger(claim.endSample)||claim.startSample<0||claim.endSample<=claim.startSample||claim.endSample>Number(row.DecodedSampleCount))fail(claim.referenceId,'The immutable source crop exceeds the original decoded audio frames.');
    }
  }
  return true;
}

/** Recheck original linkage and exact decoded bounds under the final admission
 * transaction. AudioRegion editing never changes the immutable selected crop. */
export async function assertProductionSourceAssetsInTransaction({tx,Sql,songId,references}){
  const claims=productionSourceAssetClaims(references);if(!claims.length)return true;
  const result=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('sources',Sql.NVarChar(Sql.MAX),JSON.stringify(claims)).query(`
    SELECT ids.ReferenceId,a.AssetId,a.ContentType,a.ByteCount,CONVERT(varchar(64),a.Sha256,2) AS AssetSha256,
      CASE WHEN EXISTS(SELECT 1 FROM dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) WHERE sa.SongId=@song AND sa.AssetId=a.AssetId) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS IsLinked,
      COALESCE(saa.DecodeSampleRateHz,TRY_CONVERT(int,JSON_VALUE(a.MetadataJson,'$.decodeEvidence.sampleRateHz'))) AS DecodedSampleRateHz,
      COALESCE(saa.SampleCount,TRY_CONVERT(bigint,JSON_VALUE(a.MetadataJson,'$.decodedSampleCount'))) AS DecodedSampleCount
    FROM OPENJSON(@sources) WITH(ReferenceId uniqueidentifier '$.referenceId',AssetId uniqueidentifier '$.assetId') ids
    LEFT JOIN dbo.Assets a WITH(UPDLOCK,HOLDLOCK) ON a.AssetId=ids.AssetId
    LEFT JOIN dbo.SongAudioAssets saa WITH(UPDLOCK,HOLDLOCK) ON saa.SongId=@song AND saa.AssetId=ids.AssetId;`);
  return assertProductionSourceAssetRows(claims,result.recordset);
}
