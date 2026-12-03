import {validatePerformanceAudioExtent,validatePreparedPerformanceAudioExtent} from './performance-audio-extent.mjs';
import {validatePartPerformanceReceipt} from './performance-receipt.mjs';
import {withDb,sql} from './sql.mjs';
import {performanceRequestHash,requirePerformanceKey} from './performance-request.mjs';
import {HttpError,newId,requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';

export const PERFORMANCE_LEASE_NAME='service-road-sampled-performer';
const hashHex=value=>Buffer.isBuffer(value)?value.toString('hex'):String(value);
export function partPerformanceRow(row){
 if(!row)return null;
 const manifest=row.ManifestJson?JSON.parse(row.ManifestJson):null,sourceTiming=manifest?.sourceTiming;
 const audioExtent=manifest?.audioExtent?validatePerformanceAudioExtent({audioExtent:manifest.audioExtent,endingPolicy:manifest.endingPolicy,sourceRoot:manifest.sourceRoot,performanceScope:manifest.performanceScope,
  profileId:manifest.profileId,profileSha256:manifest.profileSha256,definitionSha256:manifest.sourceSampleProfile?.definitionSha256,...(row.Status==='completed'?{sampleCount:Number(row.SampleCount)}:{})}):null;
 return {...(audioExtent?{endingPolicy:manifest.endingPolicy,audioExtent}:{}),...(sourceTiming?{sourceTiming:{request:sourceTiming.request,mode:sourceTiming.mode,timingBasis:sourceTiming.timingBasis,requestedTempoBpm:sourceTiming.requestedTempoBpm}}:{}),id:row.PartPerformanceId,songId:row.SongId,revisionId:row.PlanRevisionId,partId:row.PartId,status:row.Status,artifactKey:hashHex(row.ArtifactKey),audioAssetId:row.AudioAssetId??null,receiptAssetId:row.ReceiptAssetId??null,failureCode:row.FailureCode??null,failureMessage:row.FailureMessage??null,audio:row.Status==='completed'&&row.AudioAssetId&&row.AudioSha256?{id:row.AudioAssetId,sha256:hashHex(row.AudioSha256),contentType:row.AudioContentType,byteCount:Number(row.AudioByteCount),sampleRateHz:Number(row.SampleRateHz),sampleCount:Number(row.SampleCount)}:null,createdAt:row.CreatedAt,startedAt:row.StartedAt??null,completedAt:row.CompletedAt??null};
}

/** Persist an internally prepared immutable job; never store raw HTTP schedules.
 * The serializable revision check closes the preparation/enqueue race. */
export async function enqueuePartPerformance({prepared,idempotencyKey,database=withDb,Sql=sql}){
 const {manifest,job}=prepared;
 const songId=requireUuid(manifest.sourceRoot.songId,'songId');
 const revisionId=requireUuid(manifest.sourceRoot.revisionId,'revisionId');
 requirePerformanceKey(idempotencyKey);
 validatePreparedPerformanceAudioExtent(prepared);
 const publicHash=performanceRequestHash(songId,{revisionId,partId:manifest.partId,endingPolicy:manifest.endingPolicy,...(manifest.sourceRoot?.performanceScope?.occurrenceId?{occurrenceId:manifest.sourceRoot.performanceScope.occurrenceId}:{}),...(manifest.sourceRoot?.scopedMaterial?.materialId?{materialId:manifest.sourceRoot.scopedMaterial.materialId}:{}),...(manifest.sourceTiming?{sourceTiming:manifest.sourceTiming.request}:{}),...(manifest.reviewPreview?{sourcePreview:{previewId:manifest.reviewPreview.authority.previewId,previewAuthoritySha256:manifest.reviewPreview.authority.authoritySha256,profileId:manifest.reviewPreview.profileId,definitionSha256:manifest.reviewPreview.definitionSha256,profileSha256:manifest.profileSha256,materialBindingId:manifest.reviewPreview.materialBindingId,...(manifest.endingAuthorization?{endingAuthorizationSha256:manifest.endingAuthorization.authoritySha256}:{})}}:{})});
 if(sha256Hex(stableJson(job))!==manifest.jobSha256||stableJson(job.sourceRoot)!==stableJson(manifest.sourceRoot)||job.schedule.partId!==manifest.partId||job.schedule.commandsSha256!==manifest.commandsSha256)throw new HttpError(409,'performance_manifest_mismatch','Prepared performance identity is inconsistent.');
 const requestHash=sha256Hex(stableJson({manifest,job}));
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const existing=(await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('key',Sql.NVarChar(160),idempotencyKey).query('SELECT * FROM dbo.SongPartPerformances WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND IdempotencyKey=@key;')).recordset[0];
   if(existing){
    if(hashHex(existing.PublicRequestSha256)!==publicHash)throw new HttpError(409,'idempotency_conflict','This request key already belongs to different performance input.');
    await tx.commit();return {job:partPerformanceRow(existing),reused:true};
   }
   const revision=(await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('revision',Sql.UniqueIdentifier,revisionId).query(`SELECT p.PlanId,pr.DocumentJson FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.PlanRevisions pr WITH (UPDLOCK,HOLDLOCK) ON pr.PlanId=p.PlanId AND pr.PlanRevisionId=p.CurrentRevisionId
    WHERE p.SongId=@song AND p.CurrentRevisionId=@revision;`)).recordset[0];
   if(!revision||sha256Hex(stableJson(JSON.parse(revision.DocumentJson)))!==manifest.sourceRoot.documentSha256)throw new HttpError(409,'stale_plan_revision','The Song changed before performance admission.');
   const id=stableUuid(`part-performance:${songId}:${idempotencyKey}`);
   const result=await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,id).input('song',Sql.UniqueIdentifier,songId).input('plan',Sql.UniqueIdentifier,revision.PlanId).input('revision',Sql.UniqueIdentifier,revisionId)
    .input('part',Sql.NVarChar(192),manifest.partId).input('key',Sql.NVarChar(160),idempotencyKey).input('requestHash',Sql.Binary(32),Buffer.from(requestHash,'hex')).input('publicHash',Sql.Binary(32),Buffer.from(publicHash,'hex')).input('artifactKey',Sql.Binary(32),Buffer.from(manifest.artifactKey,'hex'))
    .input('manifest',Sql.NVarChar(Sql.MAX),stableJson(manifest)).input('job',Sql.NVarChar(Sql.MAX),stableJson(job))
    .query(`INSERT dbo.SongPartPerformances(PartPerformanceId,SongId,PlanId,PlanRevisionId,PartId,IdempotencyKey,RequestSha256,PublicRequestSha256,ArtifactKey,ManifestJson,JobJson,Status,CreatedAt)
     OUTPUT inserted.* VALUES(@id,@song,@plan,@revision,@part,@key,@requestHash,@publicHash,@artifactKey,@manifest,@job,'queued',SYSUTCDATETIME());`);
   await tx.commit();return {job:partPerformanceRow(result.recordset[0]),reused:false};
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

export async function getPartPerformance(songId,id){
 songId=requireUuid(songId,'songId');id=requireUuid(id,'performanceId');
 return withDb(async pool=>partPerformanceRow((await pool.request().input('song',sql.UniqueIdentifier,songId).input('id',sql.UniqueIdentifier,id).query('SELECT * FROM dbo.SongPartPerformances WHERE SongId=@song AND PartPerformanceId=@id;')).recordset[0]));
}

/** Cancellation revokes publication immediately. A running process is stopped by
 * its supervisor after the next status check; no automatic retry is authorized. */
export async function cancelPartPerformance(songId,id){
 songId=requireUuid(songId,'songId');id=requireUuid(id,'performanceId');
 return withDb(async pool=>{
  const result=await pool.request().input('song',sql.UniqueIdentifier,songId).input('id',sql.UniqueIdentifier,id).query(`UPDATE dbo.SongPartPerformances SET Status='cancelled',CompletedAt=SYSUTCDATETIME(),FailureCode='owner_cancelled'
   WHERE SongId=@song AND PartPerformanceId=@id AND Status IN ('queued','running','interrupted','failed');
   SELECT * FROM dbo.SongPartPerformances WHERE SongId=@song AND PartPerformanceId=@id;`);
  return partPerformanceRow(result.recordset[0]);
 });
}

async function assertPerformanceLease(tx,lease,Sql=sql){
 const result=await new Sql.Request(tx).input('name',Sql.NVarChar(80),PERFORMANCE_LEASE_NAME).input('worker',Sql.NVarChar(160),lease.workerId).input('token',Sql.UniqueIdentifier,lease.leaseToken)
  .query('SELECT 1 AS found FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();');
 if(!result.recordset.length)throw new HttpError(409,'performance_lease_lost','This worker no longer owns the sampled-performance lease.');
}

export async function acquirePerformanceLease(workerId,leaseMs,{database=withDb,Sql=sql}={}){
 if(typeof workerId!=='string'||!workerId||workerId.length>160||!Number.isInteger(leaseMs)||leaseMs<1000||leaseMs>300000)throw new TypeError('Invalid sampled-worker lease request.');
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const prior=(await new Sql.Request(tx).input('name',Sql.NVarChar(80),PERFORMANCE_LEASE_NAME).query('SELECT WorkerId,CASE WHEN ExpiresAt>SYSUTCDATETIME() THEN 1 ELSE 0 END AS IsActive FROM dbo.WorkerLeases WITH (UPDLOCK,HOLDLOCK) WHERE LeaseName=@name;')).recordset[0];
   if(prior&&Number(prior.IsActive)===1)throw new HttpError(409,'performance_lease_held','A sampled-performance worker is already active.');
   // Interrupted work is retained for artifact reconciliation, never blindly rerun.
   if(prior)await new Sql.Request(tx).input('owner',Sql.NVarChar(160),prior.WorkerId).query("UPDATE dbo.SongPartPerformances SET Status='interrupted',FailureCode='worker_lease_expired',FailureMessage='Prior worker expired; retained artifacts require reconciliation.',CompletedAt=SYSUTCDATETIME() WHERE WorkerId=@owner AND Status='running';");
   const leaseToken=newId();
   const lease=(await new Sql.Request(tx).input('name',Sql.NVarChar(80),PERFORMANCE_LEASE_NAME).input('worker',Sql.NVarChar(160),workerId).input('token',Sql.UniqueIdentifier,leaseToken).input('duration',Sql.Int,leaseMs)
    .query(`${prior?'UPDATE dbo.WorkerLeases SET WorkerId=@worker,LeaseToken=@token,ExpiresAt=DATEADD(MILLISECOND,@duration,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME() WHERE LeaseName=@name;':'INSERT dbo.WorkerLeases(LeaseName,WorkerId,LeaseToken,ExpiresAt,UpdatedAt) VALUES(@name,@worker,@token,DATEADD(MILLISECOND,@duration,SYSUTCDATETIME()),SYSUTCDATETIME());'}
     SELECT ExpiresAt,DATEDIFF_BIG(MILLISECOND,SYSUTCDATETIME(),ExpiresAt) AS RemainingMs FROM dbo.WorkerLeases WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;`)).recordset[0];
   if(!lease)throw Error('Worker lease was not persisted.');
   await tx.commit();return {workerId,leaseToken,expiresAt:lease.ExpiresAt,remainingMs:Number(lease.RemainingMs)};
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

export async function renewPerformanceLease(lease,leaseMs){
 if(!Number.isInteger(leaseMs)||leaseMs<1000||leaseMs>300000)throw new TypeError('Invalid lease duration.');
 return withDb(async pool=>{
  const row=(await pool.request().input('name',sql.NVarChar(80),PERFORMANCE_LEASE_NAME).input('worker',sql.NVarChar(160),lease.workerId).input('token',sql.UniqueIdentifier,lease.leaseToken).input('duration',sql.Int,leaseMs)
   .query(`UPDATE dbo.WorkerLeases SET ExpiresAt=DATEADD(MILLISECOND,@duration,SYSUTCDATETIME()),UpdatedAt=SYSUTCDATETIME() WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token AND ExpiresAt>SYSUTCDATETIME();
    DECLARE @renewed int=@@ROWCOUNT;
    IF @renewed=1 SELECT ExpiresAt,DATEDIFF_BIG(MILLISECOND,SYSUTCDATETIME(),ExpiresAt) AS RemainingMs FROM dbo.WorkerLeases WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;`)).recordset?.[0];
  return row?{expiresAt:row.ExpiresAt,remainingMs:Number(row.RemainingMs)}:null;
 });
}

export async function claimPartPerformance(lease,{database=withDb,Sql=sql}={}){
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,lease,Sql);
   const candidate=(await new Sql.Request(tx).query("SELECT TOP (1) PartPerformanceId FROM dbo.SongPartPerformances WITH (UPDLOCK,HOLDLOCK) WHERE Status='queued' ORDER BY CreatedAt,PartPerformanceId;")).recordset[0];
   if(!candidate){await tx.commit();return null;}
   // The immutable-input AFTER UPDATE trigger forbids bare OUTPUT. Read the
   // post-trigger row under this same serializable claim lock instead.
   const token=newId(),attemptId=newId();
   const row=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,candidate.PartPerformanceId).input('worker',Sql.NVarChar(160),lease.workerId).input('token',Sql.UniqueIdentifier,token)
    .query("UPDATE dbo.SongPartPerformances SET Status='running',WorkerId=@worker,LeaseToken=@token,StartedAt=SYSUTCDATETIME() WHERE PartPerformanceId=@id AND Status='queued'; DECLARE @changed int=@@ROWCOUNT; SELECT * FROM dbo.SongPartPerformances WHERE @changed=1 AND PartPerformanceId=@id AND Status='running' AND WorkerId=@worker AND LeaseToken=@token;")).recordset[0];
   if(!row)throw Error('Sampled job was not claimed.');
   await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,attemptId).input('job',Sql.UniqueIdentifier,row.PartPerformanceId).input('worker',Sql.NVarChar(160),lease.workerId).input('workerToken',Sql.UniqueIdentifier,lease.leaseToken).input('jobToken',Sql.UniqueIdentifier,token)
    .query("INSERT dbo.SongPartPerformanceAttempts(AttemptId,PartPerformanceId,WorkerId,WorkerLeaseToken,JobLeaseToken,Stage,ArtifactJournalJson,CreatedAt,UpdatedAt) VALUES(@id,@job,@worker,@workerToken,@jobToken,'claimed','{}',SYSUTCDATETIME(),SYSUTCDATETIME());");
   await tx.commit();return {id:row.PartPerformanceId,attemptId,workerLease:lease,leaseToken:token,manifest:JSON.parse(row.ManifestJson),job:JSON.parse(row.JobJson)};
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

export function completePartPerformance(claim,result,options={}){
 return publishPartPerformance(claim,result,{database:options.database,Sql:options.Sql});
}
export function completeRecoveredPartPerformance(claim,result,recoveryLease,options={}){
 if(!recoveryLease?.workerId||!recoveryLease?.leaseToken)throw new TypeError('Recovery requires a current worker lease.');
 return publishPartPerformance(claim,result,{...options,recoveryLease});
}
async function publishPartPerformance(claim,result,{database=withDb,Sql=sql,recoveryLease=null}={}){
 const audioId=requireUuid(result.audioAssetId,'audioAssetId'),receiptId=requireUuid(result.receiptAssetId,'receiptAssetId');
 const outputEndFrame=validatePreparedPerformanceAudioExtent(claim);
 if(result.sampleCount!==outputEndFrame||claim.manifest.audioExtent&&stableJson(result.receipt?.audioExtent)!==stableJson(claim.manifest.audioExtent))throw new HttpError(409,'performance_audio_extent_changed','Completed audio and receipt differ from the exact approved output extent.');
 const receiptSha256=validatePartPerformanceReceipt(claim,result,result.receipt);
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,recoveryLease??claim.workerLease,Sql);
   const row=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('worker',Sql.NVarChar(160),claim.workerLease.workerId)
    .query(`SELECT * FROM dbo.SongPartPerformances WITH (UPDLOCK,HOLDLOCK) WHERE PartPerformanceId=@id AND LeaseToken=@token AND WorkerId=@worker AND ${recoveryLease?"Status IN ('interrupted','failed','completed')":"Status='running'"};`)).recordset[0];
   if(!row)throw new HttpError(409,'performance_job_ineligible','Cancelled, replaced or finished work cannot publish again.');
   const savedManifest=JSON.parse(row.ManifestJson),savedJob=JSON.parse(row.JobJson);
   if(stableJson(savedManifest)!==stableJson(claim.manifest)||stableJson(savedJob)!==stableJson(claim.job))throw new HttpError(409,'performance_manifest_mismatch','Claim does not match the saved job.');
   if(recoveryLease&&row.Status==='completed'){
    if(row.AudioAssetId?.toLowerCase()!==audioId||row.ReceiptAssetId?.toLowerCase()!==receiptId)throw new HttpError(409,'performance_recovery_conflict','Completed work differs from the recovery result.');
    await tx.commit();return partPerformanceRow(row);
   }
   const attempt=(await new Sql.Request(tx).input('attempt',Sql.UniqueIdentifier,claim.attemptId).input('job',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('workerToken',Sql.UniqueIdentifier,claim.workerLease.leaseToken)
    .query("SELECT ArtifactJournalJson FROM dbo.SongPartPerformanceAttempts WITH (UPDLOCK,HOLDLOCK) WHERE AttemptId=@attempt AND PartPerformanceId=@job AND JobLeaseToken=@token AND WorkerLeaseToken=@workerToken AND Stage='receipt_uploaded';")).recordset[0];
   const journal=attempt?JSON.parse(attempt.ArtifactJournalJson):null;
   if(!journal||journal.audioAssetId?.toLowerCase()!==audioId||journal.receiptAssetId?.toLowerCase()!==receiptId||journal.artifactKey!==savedManifest.artifactKey||savedManifest.audioExtent&&stableJson(journal.audioExtent)!==stableJson(savedManifest.audioExtent)||journal.decoded?.sha256!==result.sha256||stableJson(journal.sourceRoot)!==stableJson(savedManifest.sourceRoot))throw new HttpError(409,'performance_attempt_ineligible','A matching uploaded-asset journal is required before publication.');
   const assets=(await new Sql.Request(tx).input('audio',Sql.UniqueIdentifier,audioId).input('receipt',Sql.UniqueIdentifier,receiptId).query('SELECT AssetId,Sha256,ContentType FROM dbo.Assets WITH (UPDLOCK,HOLDLOCK) WHERE AssetId IN (@audio,@receipt);')).recordset;
   const audio=assets.find(a=>a.AssetId.toLowerCase()===audioId),receipt=assets.find(a=>a.AssetId.toLowerCase()===receiptId);
   if(!audio||hashHex(audio.Sha256)!==result.sha256||audio.ContentType!=='audio/wav'||!receipt||hashHex(receipt.Sha256)!==receiptSha256||receipt.ContentType!=='application/json')throw new HttpError(409,'performance_asset_mismatch','Saved audio and receipt assets could not be verified.');
   for(const [assetId,role] of [[audioId,'sampled_part'],[receiptId,'part_performance_receipt']]){
    await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,row.SongId).input('asset',Sql.UniqueIdentifier,assetId).input('role',Sql.NVarChar(40),role)
     .query('IF NOT EXISTS (SELECT 1 FROM dbo.SongAssets WITH (UPDLOCK,HOLDLOCK) WHERE SongId=@song AND AssetId=@asset AND Role=@role) INSERT dbo.SongAssets(SongId,AssetId,Role,CreatedAt) VALUES(@song,@asset,@role,SYSUTCDATETIME());');
    await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,newId()).input('asset',Sql.UniqueIdentifier,assetId).input('source',Sql.UniqueIdentifier,claim.id).input('kind',Sql.NVarChar(80),role).input('details',Sql.NVarChar(Sql.MAX),stableJson({sourceRoot:savedManifest.sourceRoot,...(savedManifest.audioExtent?{audioExtent:savedManifest.audioExtent}:{}),partId:row.PartId,artifactKey:savedManifest.artifactKey,receiptAssetId:receiptId}))
     .query("INSERT dbo.AssetDerivations(AssetDerivationId,ParentAssetId,ChildAssetId,SourceEntityType,SourceEntityId,DerivationType,DetailsJson,CreatedAt) VALUES(@id,NULL,@asset,'PartPerformance',@source,@kind,@details,SYSUTCDATETIME());");
   }
   // Normal completion and retained-artifact recovery share this trigger-safe
   // publication readback. All earlier lease/attempt/asset guards stay locked.
   const complete=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.id).input('audio',Sql.UniqueIdentifier,audioId).input('receipt',Sql.UniqueIdentifier,receiptId).input('rate',Sql.Int,result.sampleRateHz).input('frames',Sql.BigInt,result.sampleCount)
    .query("UPDATE dbo.SongPartPerformances SET Status='completed',AudioAssetId=@audio,ReceiptAssetId=@receipt,SampleRateHz=@rate,SampleCount=@frames,Channels=2,FailureCode=NULL,FailureMessage=NULL,CompletedAt=SYSUTCDATETIME() WHERE PartPerformanceId=@id; DECLARE @changed int=@@ROWCOUNT; SELECT * FROM dbo.SongPartPerformances WHERE @changed=1 AND PartPerformanceId=@id AND Status='completed' AND AudioAssetId=@audio AND ReceiptAssetId=@receipt;")).recordset[0];
   if(!complete)throw new HttpError(409,'performance_publication_unconfirmed','The exact completed performance row was not retained.');
   await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).query("UPDATE dbo.SongPartPerformanceAttempts SET Stage='completed',UpdatedAt=SYSUTCDATETIME() WHERE PartPerformanceId=@id AND JobLeaseToken=@token;");
   await tx.commit();return partPerformanceRow(complete);
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

export async function checkpointPartPerformance(claim,stage,journal,{database=withDb,Sql=sql}={}){
 const priorStage={claimed:'claimed',rendered:'claimed',audio_uploaded:'rendered',receipt_uploaded:'audio_uploaded'}[stage];
 if(!priorStage||Buffer.byteLength(stableJson(journal))>65536)throw new TypeError('Invalid bounded performance checkpoint.');
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,claim.workerLease,Sql);
   const eligible=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken)
    .query("SELECT 1 AS found FROM dbo.SongPartPerformances WITH (UPDLOCK,HOLDLOCK) WHERE PartPerformanceId=@id AND LeaseToken=@token AND Status='running';")).recordset.length;
   if(!eligible)throw new HttpError(409,'performance_job_ineligible','This job is no longer eligible to publish.');
   const result=await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.attemptId).input('job',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('stage',Sql.NVarChar(24),stage).input('priorStage',Sql.NVarChar(24),priorStage).input('journal',Sql.NVarChar(Sql.MAX),stableJson(journal))
    .query("UPDATE dbo.SongPartPerformanceAttempts SET Stage=@stage,ArtifactJournalJson=@journal,UpdatedAt=SYSUTCDATETIME() WHERE AttemptId=@id AND PartPerformanceId=@job AND JobLeaseToken=@token AND Stage IN (@priorStage,@stage); SELECT @@ROWCOUNT AS changed;");
   if(Number(result.recordset[0]?.changed)!==1)throw new HttpError(409,'performance_attempt_ineligible','The retained attempt is no longer eligible.');
   await tx.commit();return true;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

export async function listPartPerformances(songId,{database=withDb}={}){
 songId=requireUuid(songId,'songId');
 return database(async pool=>(await pool.request().input('song',sql.UniqueIdentifier,songId).query(`WITH Recent AS (SELECT TOP (100) PartPerformanceId FROM dbo.SongPartPerformances WHERE SongId=@song ORDER BY CreatedAt DESC),
    Referenced AS (SELECT TRY_CONVERT(uniqueidentifier,JSON_VALUE(c.value,'$.source.performanceJobId')) AS PartPerformanceId
      FROM dbo.SongPlans sp JOIN dbo.PlanRevisions pr ON pr.PlanId=sp.PlanId AND pr.PlanRevisionId=sp.CurrentRevisionId
      CROSS APPLY OPENJSON(pr.DocumentJson,'$.arrangement.clips') c WHERE sp.SongId=@song)
    SELECT p.*,a.Sha256 AS AudioSha256,a.ContentType AS AudioContentType,a.ByteCount AS AudioByteCount
      FROM dbo.SongPartPerformances p LEFT JOIN dbo.Assets a ON a.AssetId=p.AudioAssetId
      WHERE p.SongId=@song AND (p.PartPerformanceId IN (SELECT PartPerformanceId FROM Recent)
        OR p.PartPerformanceId IN (SELECT PartPerformanceId FROM Referenced)) ORDER BY p.CreatedAt DESC;`)).recordset.map(partPerformanceRow));
}

export async function failPartPerformance(claim,code='performance_failed'){
 return withDb(async pool=>{
  const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,claim.workerLease);
   const result=await new sql.Request(tx).input('id',sql.UniqueIdentifier,claim.id).input('token',sql.UniqueIdentifier,claim.leaseToken).input('code',sql.NVarChar(80),String(code).slice(0,80))
    .query("UPDATE dbo.SongPartPerformances SET Status='failed',FailureCode=@code,FailureMessage='The sampled performance failed. Retained artifacts require reconciliation before retry.',CompletedAt=SYSUTCDATETIME() WHERE PartPerformanceId=@id AND LeaseToken=@token AND Status='running'; SELECT @@ROWCOUNT AS changed;");
   if(Number(result.recordset[0]?.changed)===1)await new sql.Request(tx).input('job',sql.UniqueIdentifier,claim.id).input('token',sql.UniqueIdentifier,claim.leaseToken).query("UPDATE dbo.SongPartPerformanceAttempts SET Stage='failed',UpdatedAt=SYSUTCDATETIME() WHERE PartPerformanceId=@job AND JobLeaseToken=@token AND Stage<>'completed';");
   await tx.commit();return Number(result.recordset[0]?.changed)===1;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}
export async function releasePerformanceLease(lease){
 return withDb(async pool=>{await pool.request().input('name',sql.NVarChar(80),PERFORMANCE_LEASE_NAME).input('worker',sql.NVarChar(160),lease.workerId).input('token',sql.UniqueIdentifier,lease.leaseToken).query('UPDATE dbo.WorkerLeases SET ExpiresAt=SYSUTCDATETIME(),UpdatedAt=SYSUTCDATETIME() WHERE LeaseName=@name AND WorkerId=@worker AND LeaseToken=@token;');});
}

export async function findPartPerformanceByKey(songId,key){
 songId=requireUuid(songId,'songId');requirePerformanceKey(key);
 return withDb(async pool=>{
  const row=(await pool.request().input('song',sql.UniqueIdentifier,songId).input('key',sql.NVarChar(160),key).query('SELECT * FROM dbo.SongPartPerformances WHERE SongId=@song AND IdempotencyKey=@key;')).recordset[0];
  return row?{job:partPerformanceRow(row),publicRequestSha256:hashHex(row.PublicRequestSha256)}:null;
 });
}

export async function getCompletedPartPerformance(songId,id){
 songId=requireUuid(songId,'songId');id=requireUuid(id,'performanceId');
 return withDb(async pool=>{
  const row=(await pool.request().input('song',sql.UniqueIdentifier,songId).input('id',sql.UniqueIdentifier,id).query(`SELECT p.*,a.Sha256 AS AudioSha256,a.ContentType AS AudioContentType,a.ByteCount AS AudioByteCount FROM dbo.SongPartPerformances p
   JOIN dbo.Assets a ON a.AssetId=p.AudioAssetId WHERE p.SongId=@song AND p.PartPerformanceId=@id AND p.Status='completed';`)).recordset[0];
  return row?{...partPerformanceRow(row),manifest:JSON.parse(row.ManifestJson),sampleRateHz:Number(row.SampleRateHz),sampleCount:Number(row.SampleCount),channels:Number(row.Channels),sha256:hashHex(row.AudioSha256)}:null;
 });
}

/** Read retained attempts under the new global worker lease. Never reclaim rendering. */
export async function listRecoverablePartPerformances(lease,{requestedOnly=false,database=withDb,Sql=sql}={}){
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,lease,Sql);
   const rows=(await new Sql.Request(tx).input('requestedOnly',Sql.Bit,requestedOnly).query(`SELECT TOP(20) p.*,a.AttemptId,a.WorkerId AS RenderWorkerId,a.WorkerLeaseToken,a.JobLeaseToken,a.ArtifactJournalJson,a.Stage
    FROM dbo.SongPartPerformances p WITH(UPDLOCK,HOLDLOCK)
    CROSS APPLY(SELECT TOP(1) * FROM dbo.SongPartPerformanceAttempts a WHERE a.PartPerformanceId=p.PartPerformanceId ORDER BY a.CreatedAt DESC,a.AttemptId DESC) a
    WHERE p.Status IN ('interrupted','failed') AND (ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryRequestId'),'')<>ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryProcessedRequestId'),'') OR JSON_VALUE(a.ArtifactJournalJson,'$.recoveryCheckedAt') IS NULL OR TRY_CONVERT(datetime2,JSON_VALUE(a.ArtifactJournalJson,'$.recoveryCheckedAt'))<DATEADD(MINUTE,-5,SYSUTCDATETIME())) AND (@requestedOnly=0 OR ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryRequestId'),'')<>ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryProcessedRequestId'),''))
    ORDER BY CASE WHEN ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryRequestId'),'')<>ISNULL(JSON_VALUE(a.ArtifactJournalJson,'$.recoveryProcessedRequestId'),'') THEN 0 ELSE 1 END,a.UpdatedAt,p.CreatedAt,p.PartPerformanceId;`)).recordset;
   // Rotate bounded scans without changing the retained journal or render lineage.
   for(const row of rows)await new Sql.Request(tx).input('attempt',Sql.UniqueIdentifier,row.AttemptId).query('UPDATE dbo.SongPartPerformanceAttempts SET UpdatedAt=SYSUTCDATETIME() WHERE AttemptId=@attempt;');
   await tx.commit();return rows.map(row=>({id:row.PartPerformanceId,attemptId:row.AttemptId,leaseToken:row.JobLeaseToken,workerLease:{workerId:row.RenderWorkerId,leaseToken:row.WorkerLeaseToken},manifest:JSON.parse(row.ManifestJson),job:JSON.parse(row.JobJson),journal:JSON.parse(row.ArtifactJournalJson),stage:row.Stage}));
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}
export async function checkpointRecoveredPartPerformance(claim,lease,journal,{ready=false,database=withDb,Sql=sql}={}){
 if(Buffer.byteLength(stableJson(journal))>65536)throw new TypeError('Recovery checkpoint exceeds its bound.');
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,lease,Sql);
   const eligible=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('worker',Sql.NVarChar(160),claim.workerLease.workerId)
    .query("SELECT 1 AS found FROM dbo.SongPartPerformances WITH(UPDLOCK,HOLDLOCK) WHERE PartPerformanceId=@id AND LeaseToken=@token AND WorkerId=@worker AND Status IN ('interrupted','failed');")).recordset.length;
   if(!eligible)throw new HttpError(409,'performance_job_ineligible','Cancelled or completed work cannot be changed by recovery.');
   const result=await new Sql.Request(tx).input('attempt',Sql.UniqueIdentifier,claim.attemptId).input('id',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('workerToken',Sql.UniqueIdentifier,claim.workerLease.leaseToken).input('journal',Sql.NVarChar(Sql.MAX),stableJson(journal))
    .query(`UPDATE dbo.SongPartPerformanceAttempts SET ArtifactJournalJson=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@journal,'$.recoveryRequestId',JSON_VALUE(ArtifactJournalJson,'$.recoveryRequestId')),'$.recoveryProcessedRequestId',JSON_VALUE(ArtifactJournalJson,'$.recoveryProcessedRequestId')),'$.recoveryCheckedAt',JSON_VALUE(ArtifactJournalJson,'$.recoveryCheckedAt')),${ready?"Stage='receipt_uploaded',":''}UpdatedAt=SYSUTCDATETIME() WHERE AttemptId=@attempt AND PartPerformanceId=@id AND JobLeaseToken=@token AND WorkerLeaseToken=@workerToken AND Stage<>'completed'; SELECT @@ROWCOUNT AS changed;`);
   if(Number(result.recordset[0]?.changed)!==1)throw new HttpError(409,'performance_attempt_ineligible','Original render attempt is no longer eligible for recovery.');
   await tx.commit();return true;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

/** Internal read-only recovery observation. This never claims, requests, or
 * restarts a render, and exposes no artifact paths or journal payloads. */
export async function getPartPerformanceRecoveryStatus(songId,id,{database=withDb,Sql=sql}={}){
 songId=requireUuid(songId,'songId');id=requireUuid(id,'performanceId');
 return database(async pool=>{
  const row=(await pool.request().input('song',Sql.UniqueIdentifier,songId).input('id',Sql.UniqueIdentifier,id).query(`SELECT p.PartPerformanceId,p.Status,a.AttemptId,a.Stage,a.ArtifactJournalJson
   FROM dbo.SongPartPerformances p
   CROSS APPLY(SELECT TOP(1) AttemptId,Stage,ArtifactJournalJson FROM dbo.SongPartPerformanceAttempts a WHERE a.PartPerformanceId=p.PartPerformanceId ORDER BY a.CreatedAt DESC,a.AttemptId DESC) a
   WHERE p.SongId=@song AND p.PartPerformanceId=@id;`)).recordset[0];
  if(!row)return null;
  const journal=JSON.parse(row.ArtifactJournalJson);
  if(!journal||typeof journal!=='object'||Array.isArray(journal))throw new HttpError(409,'performance_recovery_state_invalid','The retained performance recovery state is unavailable.');
  const recoveryRequestId=journal.recoveryRequestId==null?null:requireUuid(journal.recoveryRequestId,'recoveryRequestId');
  const recoveryProcessedRequestId=journal.recoveryProcessedRequestId==null?null:requireUuid(journal.recoveryProcessedRequestId,'recoveryProcessedRequestId');
  return {performanceId:requireUuid(row.PartPerformanceId,'performanceId'),attemptId:requireUuid(row.AttemptId,'attemptId'),status:row.Status,stage:row.Stage,
   recoveryRequestId,recoveryProcessedRequestId,recoveryCheckedAt:journal.recoveryCheckedAt??null,
   journalSha256:sha256Hex(stableJson(journal)),pending:recoveryRequestId!==null&&recoveryRequestId!==recoveryProcessedRequestId,
   processed:recoveryRequestId!==null&&recoveryRequestId===recoveryProcessedRequestId};
 });
}

/** A durable request survives API/worker restarts and coalesces repeated clicks. */
export async function requestPartPerformanceRecovery(songId,id,{database=withDb,Sql=sql}={}){
 songId=requireUuid(songId,'songId');id=requireUuid(id,'performanceId');
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const row=(await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('id',Sql.UniqueIdentifier,id).query('SELECT * FROM dbo.SongPartPerformances WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND PartPerformanceId=@id;')).recordset[0];
   if(!row)throw new HttpError(404,'not_found','Performance was not found.');
   if(row.Status==='completed'){await tx.commit();return{job:partPerformanceRow(row),requested:false};}
   if(!['interrupted','failed'].includes(row.Status))throw new HttpError(409,'performance_recovery_ineligible','This recording is no longer eligible for recovery.');
   const attempt=(await new Sql.Request(tx).input('id',Sql.UniqueIdentifier,id).query('SELECT TOP(1) AttemptId,ArtifactJournalJson FROM dbo.SongPartPerformanceAttempts WITH(UPDLOCK,HOLDLOCK) WHERE PartPerformanceId=@id ORDER BY CreatedAt DESC,AttemptId DESC;')).recordset[0];
   if(!attempt)throw new HttpError(409,'performance_attempt_ineligible','No retained render attempt is available.');
   const journal=JSON.parse(attempt.ArtifactJournalJson),pending=journal.recoveryRequestId&&journal.recoveryRequestId!==journal.recoveryProcessedRequestId;
   if(!pending)await new Sql.Request(tx).input('attempt',Sql.UniqueIdentifier,attempt.AttemptId).input('request',Sql.NVarChar(36),newId()).query("UPDATE dbo.SongPartPerformanceAttempts SET ArtifactJournalJson=JSON_MODIFY(ArtifactJournalJson,'$.recoveryRequestId',@request),UpdatedAt=SYSUTCDATETIME() WHERE AttemptId=@attempt;");
   await tx.commit();return{job:partPerformanceRow(row),requested:true};
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}
export async function markPartRecoveryRequestProcessed(claim,lease,{database=withDb,Sql=sql}={}){
 const request=claim.journal.recoveryRequestId??null;
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   await assertPerformanceLease(tx,lease,Sql);
   await new Sql.Request(tx).input('attempt',Sql.UniqueIdentifier,claim.attemptId).input('job',Sql.UniqueIdentifier,claim.id).input('token',Sql.UniqueIdentifier,claim.leaseToken).input('request',Sql.NVarChar(36),request)
    .query("UPDATE dbo.SongPartPerformanceAttempts SET ArtifactJournalJson=JSON_MODIFY(CASE WHEN @request IS NULL THEN ArtifactJournalJson ELSE JSON_MODIFY(ArtifactJournalJson,'$.recoveryProcessedRequestId',@request) END,'$.recoveryCheckedAt',CONVERT(nvarchar(33),SYSUTCDATETIME(),126)),UpdatedAt=SYSUTCDATETIME() WHERE AttemptId=@attempt AND PartPerformanceId=@job AND JobLeaseToken=@token;");
   await tx.commit();
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}
