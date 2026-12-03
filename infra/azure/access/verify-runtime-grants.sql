-- Read-only administrative metadata verification; no transaction or security changes.
-- Run in the existing Entra-admin route. A different session_id cannot prove an earlier session rolled back.
-- No application rows are read. A failed/missing result is not verification.
-- Capture ambient state before metadata reads; report it and current-session DMV count independently.
-- Portal can return XACT_STATE=1 with zero nesting and no session transaction; never treat that scalar alone as rollback proof.
DECLARE @initialTransactionCount int = @@TRANCOUNT, @initialTransactionState smallint = XACT_STATE();
DECLARE @runtimeName sysname = N'id-serviceroad-daw-runtime-wus3';
DECLARE @expectedSid binary(16) = 0x59658ac5794cae448f28604310c00b49;
DECLARE @principalId int = USER_ID(@runtimeName);
;WITH required_tables AS (
  SELECT table_name, needs_update FROM (VALUES
    (N'dbo.AssetDerivations', 0),
    (N'dbo.Assets', 0),
    (N'dbo.AudioRegions', 1),
    (N'dbo.CommitManifests', 0),
    (N'dbo.CompositionRunProviderAttemptEvents', 0),
    (N'dbo.CompositionRuns', 1),
    (N'dbo.CoproducerMessages', 0),
    (N'dbo.CoproducerProposals', 1),
    (N'dbo.CoproducerThreads', 1),
    (N'dbo.Evaluations', 1),
    (N'dbo.FlipCandidates', 0),
    (N'dbo.FlipSets', 1),
    (N'dbo.GenerationAttempts', 1),
    (N'dbo.Generations', 1),
    (N'dbo.Jobs', 1),
    (N'dbo.MusicReferenceSnapshots', 0),
    (N'dbo.MusicalPlanReviews', 0),
    (N'dbo.PhaseAEngineeringSongs', 0),
    (N'dbo.PlanRevisions', 0),
    (N'dbo.PreviewCandidates', 0),
    (N'dbo.PreviewSets', 1),
    (N'dbo.Projects', 0),
    (N'dbo.PromptVersions', 0),
    (N'dbo.RendererConfigurations', 0),
    (N'dbo.Scores', 0),
    (N'dbo.SongArrangementRenders', 0),
    (N'dbo.SongAssets', 0),
    (N'dbo.SongAudioAssets', 0),
    (N'dbo.SongPartPerformanceAttempts', 1),
    (N'dbo.SongPartPerformances', 1),
    (N'dbo.SongPlanPublications', 0),
    (N'dbo.SongPlans', 1),
    (N'dbo.SongRecordingCaptures', 0),
    (N'dbo.Songs', 0),
    (N'dbo.Takes', 0),
    (N'dbo.WorkerLeases', 1)
  ) v(table_name, needs_update)
), expected AS (
  SELECT 1 AS class, OBJECT_ID(t.table_name,N'U') AS major_id, p.permission_name COLLATE DATABASE_DEFAULT AS permission_name
  FROM required_tables t CROSS JOIN (VALUES (N'SELECT'),(N'INSERT')) p(permission_name)
  UNION ALL SELECT 1,OBJECT_ID(table_name,N'U'),N'UPDATE' COLLATE DATABASE_DEFAULT FROM required_tables WHERE needs_update=1
  UNION ALL SELECT 0,0,N'CONNECT' COLLATE DATABASE_DEFAULT
), actual AS (
  SELECT class,major_id,minor_id,state,permission_name COLLATE DATABASE_DEFAULT AS permission_name
  FROM sys.database_permissions WHERE grantee_principal_id=@principalId
), facts AS (
 SELECT
  (SELECT COUNT(*) FROM sys.dm_tran_session_transactions WHERE session_id=@@SPID) AS session_transaction_count,
  (SELECT COUNT(*) FROM sys.database_principals WHERE name=@runtimeName AND type='E' AND sid=@expectedSid) AS exact_identity_count,
  (SELECT COUNT(*) FROM sys.database_principals WHERE sid=@expectedSid AND name<>@runtimeName) AS other_identity_alias_count,
  (SELECT COUNT(*) FROM required_tables WHERE OBJECT_ID(table_name,N'U') IS NULL) AS missing_table_count,
  (SELECT COUNT(*) FROM expected) AS expected_permission_count,
  (SELECT COUNT(*) FROM actual) AS actual_permission_count,
  (SELECT COUNT(*) FROM expected e WHERE NOT EXISTS (SELECT 1 FROM actual a WHERE a.class=e.class AND a.major_id=e.major_id AND a.minor_id=0 AND a.state='G' AND a.permission_name COLLATE DATABASE_DEFAULT=e.permission_name COLLATE DATABASE_DEFAULT)) AS missing_permission_count,
  (SELECT COUNT(*) FROM actual a WHERE a.minor_id<>0 OR a.state<>'G' OR NOT EXISTS (SELECT 1 FROM expected e WHERE a.class=e.class AND a.major_id=e.major_id AND a.permission_name COLLATE DATABASE_DEFAULT=e.permission_name COLLATE DATABASE_DEFAULT)) AS unexpected_permission_count,
  (SELECT COUNT(*) FROM sys.database_role_members WHERE member_principal_id=@principalId) AS role_membership_count,
  (SELECT COUNT(*) FROM sys.databases WHERE database_id=DB_ID() AND owner_sid=@expectedSid) AS database_ownership_count,
  (SELECT COUNT(*) FROM sys.schemas WHERE principal_id=@principalId) AS schema_ownership_count,
  (SELECT COUNT(*) FROM sys.objects WHERE principal_id=@principalId) AS object_ownership_count,
  (SELECT COUNT(*) FROM sys.database_principals WHERE owning_principal_id=@principalId) AS principal_ownership_count
)
SELECT CASE WHEN @initialTransactionCount=0 AND @initialTransactionState IN (0,1) AND @@TRANCOUNT=0 AND XACT_STATE() IN (0,1) AND session_transaction_count=0
       AND LOWER(CONVERT(nvarchar(256),SERVERPROPERTY('ServerName'))) IN (N'srserviceroadcontrol260924',N'srserviceroadcontrol260924.database.windows.net')
       AND DB_NAME()=N'service-road-control'
       AND HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'CONTROL')=1
       AND exact_identity_count=1 AND other_identity_alias_count=0 AND missing_table_count=0
       AND expected_permission_count=87 AND actual_permission_count=87
       AND missing_permission_count=0 AND unexpected_permission_count=0 AND role_membership_count=0
       AND database_ownership_count=0 AND schema_ownership_count=0 AND object_ownership_count=0 AND principal_ownership_count=0
       THEN N'VERIFIED_EXACT_DIRECT_GRANTS' ELSE N'NOT_VERIFIED_STOP' END AS verification,
       CASE WHEN session_transaction_count=0 THEN N'NO_SESSION_TRANSACTION_OBSERVED' ELSE N'ACTIVE_SESSION_TRANSACTION_STOP' END AS transaction_observation,
       @@SPID AS session_id, @initialTransactionCount AS initial_transaction_count, @initialTransactionState AS initial_transaction_state,
       @@TRANCOUNT AS current_transaction_count, XACT_STATE() AS current_transaction_state,
       DB_NAME() AS database_name, CONVERT(nvarchar(256),SERVERPROPERTY('ServerName')) AS server_name,
       (SELECT name FROM sys.database_principals WHERE principal_id=@principalId) AS runtime_name,
       (SELECT type_desc FROM sys.database_principals WHERE principal_id=@principalId) AS runtime_type,
       (SELECT TRY_CONVERT(uniqueidentifier,sid) FROM sys.database_principals WHERE principal_id=@principalId) AS runtime_client_id,
       HAS_PERMS_BY_NAME(DB_NAME(),N'DATABASE',N'CONTROL') AS administrative_metadata_visibility,
       CONVERT(nvarchar(128),DATABASEPROPERTYEX(DB_NAME(),N'Collation')) AS database_collation,
       f.* FROM facts f;
-- This verifies direct grants plus explicit roles/ownership. It does not claim to audit all public/inherited effective permissions.
