-- Additive sampled-part jobs. These are authored performances, not YuE generations.
CREATE TABLE dbo.SongPartPerformances (
  PartPerformanceId uniqueidentifier NOT NULL CONSTRAINT PK_SongPartPerformances PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  PlanRevisionId uniqueidentifier NOT NULL,
  PartId nvarchar(192) NOT NULL,
  IdempotencyKey nvarchar(160) NOT NULL,
  RequestSha256 binary(32) NOT NULL,
  PublicRequestSha256 binary(32) NOT NULL,
  ArtifactKey binary(32) NOT NULL,
  ManifestJson nvarchar(max) NOT NULL,
  JobJson nvarchar(max) NOT NULL,
  Status nvarchar(24) NOT NULL,
  WorkerId nvarchar(160) NULL,
  LeaseToken uniqueidentifier NULL,
  AudioAssetId uniqueidentifier NULL,
  ReceiptAssetId uniqueidentifier NULL,
  SampleRateHz int NULL,
  SampleCount bigint NULL,
  Channels smallint NULL,
  FailureCode nvarchar(80) NULL,
  FailureMessage nvarchar(2000) NULL,
  CreatedAt datetime2(3) NOT NULL,
  StartedAt datetime2(3) NULL,
  CompletedAt datetime2(3) NULL,
  CONSTRAINT UQ_SongPartPerformances_Idempotency UNIQUE (SongId, IdempotencyKey),
  CONSTRAINT FK_SongPartPerformances_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_SongPartPerformances_PlanSong FOREIGN KEY (PlanId,SongId) REFERENCES dbo.SongPlans(PlanId,SongId),
  CONSTRAINT FK_SongPartPerformances_Revision FOREIGN KEY (PlanId,PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId,PlanRevisionId),
  CONSTRAINT FK_SongPartPerformances_Audio FOREIGN KEY (AudioAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_SongPartPerformances_Receipt FOREIGN KEY (ReceiptAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_SongPartPerformances_Json CHECK (ISJSON(ManifestJson)=1 AND ISJSON(JobJson)=1),
  CONSTRAINT CK_SongPartPerformances_Status CHECK (Status IN ('queued','running','completed','failed','cancelled','interrupted')),
  CONSTRAINT CK_SongPartPerformances_Completed CHECK (Status<>'completed' OR (AudioAssetId IS NOT NULL AND ReceiptAssetId IS NOT NULL AND CompletedAt IS NOT NULL AND SampleRateHz IS NOT NULL AND SampleRateHz>0 AND SampleCount IS NOT NULL AND SampleCount>0 AND Channels IS NOT NULL AND Channels=2)),
  CONSTRAINT CK_SongPartPerformances_Running CHECK (Status<>'running' OR (WorkerId IS NOT NULL AND LeaseToken IS NOT NULL AND StartedAt IS NOT NULL))
);
CREATE INDEX IX_SongPartPerformances_Queue ON dbo.SongPartPerformances(Status,CreatedAt) INCLUDE (SongId,PlanRevisionId,PartId);
CREATE INDEX IX_SongPartPerformances_Song ON dbo.SongPartPerformances(SongId,CreatedAt DESC) INCLUDE (Status,PlanRevisionId,PartId,AudioAssetId,ReceiptAssetId);

CREATE TABLE dbo.SongPartPerformanceAttempts (
  AttemptId uniqueidentifier NOT NULL CONSTRAINT PK_SongPartPerformanceAttempts PRIMARY KEY,
  PartPerformanceId uniqueidentifier NOT NULL,
  WorkerId nvarchar(160) NOT NULL,
  WorkerLeaseToken uniqueidentifier NOT NULL,
  JobLeaseToken uniqueidentifier NOT NULL,
  Stage nvarchar(24) NOT NULL,
  ArtifactJournalJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_SongPartPerformanceAttempts_Job FOREIGN KEY (PartPerformanceId) REFERENCES dbo.SongPartPerformances(PartPerformanceId),
  CONSTRAINT UQ_SongPartPerformanceAttempts_Token UNIQUE (PartPerformanceId,JobLeaseToken),
  CONSTRAINT CK_SongPartPerformanceAttempts_Stage CHECK (Stage IN ('claimed','rendered','audio_uploaded','receipt_uploaded','completed','failed','cancelled','interrupted')),
  CONSTRAINT CK_SongPartPerformanceAttempts_Journal CHECK (ISJSON(ArtifactJournalJson)=1)
);
GO
CREATE TRIGGER dbo.TR_SongPartPerformances_ImmutableInput
ON dbo.SongPartPerformances
AFTER UPDATE
AS
BEGIN
  SET NOCOUNT ON;
  IF UPDATE(PartPerformanceId) OR UPDATE(SongId) OR UPDATE(PlanId) OR UPDATE(PlanRevisionId)
     OR UPDATE(PartId) OR UPDATE(IdempotencyKey) OR UPDATE(RequestSha256) OR UPDATE(PublicRequestSha256)
     OR UPDATE(ArtifactKey) OR UPDATE(ManifestJson) OR UPDATE(JobJson) OR UPDATE(CreatedAt)
    THROW 51015, 'Sampled performance input is immutable; submit a new pinned request instead.', 1;
END;
