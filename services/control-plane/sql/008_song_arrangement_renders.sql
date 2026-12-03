CREATE TABLE dbo.SongArrangementRenders (
  ArrangementRenderId uniqueidentifier NOT NULL CONSTRAINT PK_SongArrangementRenders PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanRevisionId uniqueidentifier NOT NULL,
  ArrangementId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  SampleRateHz int NOT NULL,
  SampleCount bigint NOT NULL,
  DurationMs decimal(18,3) NOT NULL,
  Channels smallint NOT NULL,
  ActiveClipCount int NOT NULL,
  Decoder nvarchar(40) NOT NULL,
  DecoderVersion nvarchar(1800) NOT NULL,
  SourceAssetIdsJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_SongArrangementRenders_RevisionAsset UNIQUE (SongId, PlanRevisionId, ArrangementId, AssetId),
  CONSTRAINT FK_SongArrangementRenders_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_SongArrangementRenders_Revision FOREIGN KEY (PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanRevisionId),
  CONSTRAINT FK_SongArrangementRenders_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_SongArrangementRenders_Decode CHECK (SampleRateHz > 0 AND SampleCount > 0 AND DurationMs > 0 AND Channels = 2),
  CONSTRAINT CK_SongArrangementRenders_ActiveClips CHECK (ActiveClipCount > 0),
  CONSTRAINT CK_SongArrangementRenders_Decoder CHECK (LEN(Decoder) > 0 AND LEN(DecoderVersion) > 0),
  CONSTRAINT CK_SongArrangementRenders_Sources CHECK (ISJSON(SourceAssetIdsJson) = 1)
);
CREATE INDEX IX_SongArrangementRenders_SongCreated
  ON dbo.SongArrangementRenders(SongId, CreatedAt DESC)
  INCLUDE (PlanRevisionId, ArrangementId, AssetId, SampleRateHz, SampleCount, DurationMs, Channels);
