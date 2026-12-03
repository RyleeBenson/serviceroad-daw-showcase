-- A capture identity is authoritative only through this immutable association,
-- never through user-supplied generic Asset metadata.
CREATE TABLE dbo.SongRecordingCaptures (
  SongId uniqueidentifier NOT NULL,
  CaptureId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  BaseRevisionId uniqueidentifier NOT NULL,
  SourceAssetId uniqueidentifier NOT NULL,
  ManifestAssetId uniqueidentifier NOT NULL,
  ManifestSha256 binary(32) NOT NULL,
  EncodedSha256 binary(32) NOT NULL,
  EncodedByteCount bigint NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT PK_SongRecordingCaptures PRIMARY KEY (SongId,CaptureId),
  CONSTRAINT FK_SongRecordingCaptures_PlanSong FOREIGN KEY (PlanId,SongId) REFERENCES dbo.SongPlans(PlanId,SongId),
  CONSTRAINT FK_SongRecordingCaptures_BaseSamePlan FOREIGN KEY (PlanId,BaseRevisionId) REFERENCES dbo.PlanRevisions(PlanId,PlanRevisionId),
  CONSTRAINT FK_SongRecordingCaptures_SourceSameSong FOREIGN KEY (SongId,SourceAssetId) REFERENCES dbo.SongAudioAssets(SongId,AssetId),
  CONSTRAINT FK_SongRecordingCaptures_Manifest FOREIGN KEY (ManifestAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_SongRecordingCaptures_Bytes CHECK (EncodedByteCount BETWEEN 1 AND 268435456)
);
GO
CREATE TRIGGER dbo.TR_SongRecordingCaptures_Immutable
ON dbo.SongRecordingCaptures
INSTEAD OF UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;
  THROW 51018, 'Recording capture receipts are immutable; retain the original capture association.', 1;
END;
