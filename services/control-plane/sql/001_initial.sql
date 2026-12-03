CREATE TABLE dbo.Projects (
  ProjectId uniqueidentifier NOT NULL PRIMARY KEY,
  Name nvarchar(200) NOT NULL,
  ExternalKey nvarchar(240) NULL,
  Description nvarchar(2000) NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL
);
CREATE UNIQUE INDEX UQ_Projects_ExternalKey ON dbo.Projects(ExternalKey) WHERE ExternalKey IS NOT NULL;

CREATE TABLE dbo.Songs (
  SongId uniqueidentifier NOT NULL PRIMARY KEY,
  ProjectId uniqueidentifier NOT NULL,
  Name nvarchar(200) NOT NULL,
  ExternalKey nvarchar(240) NULL,
  Description nvarchar(2000) NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_Songs_Projects FOREIGN KEY (ProjectId) REFERENCES dbo.Projects(ProjectId)
);
CREATE UNIQUE INDEX UQ_Songs_ExternalKey ON dbo.Songs(ExternalKey) WHERE ExternalKey IS NOT NULL;
CREATE INDEX IX_Songs_Project ON dbo.Songs(ProjectId, CreatedAt);

CREATE TABLE dbo.Assets (
  AssetId uniqueidentifier NOT NULL PRIMARY KEY,
  Sha256 binary(32) NOT NULL,
  ContentType nvarchar(200) NOT NULL,
  ByteCount bigint NOT NULL,
  DurationMs decimal(14,3) NULL,
  SampleRateHz int NULL,
  Channels smallint NULL,
  ContainerName nvarchar(63) NOT NULL,
  BlobName nvarchar(1024) NOT NULL,
  MetadataJson nvarchar(max) NOT NULL,
  ProvenanceJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_Assets_Sha256 UNIQUE (Sha256),
  CONSTRAINT UQ_Assets_Blob UNIQUE (ContainerName, BlobName),
  CONSTRAINT CK_Assets_ByteCount CHECK (ByteCount >= 0),
  CONSTRAINT CK_Assets_Duration CHECK (DurationMs IS NULL OR DurationMs >= 0),
  CONSTRAINT CK_Assets_SampleRate CHECK (SampleRateHz IS NULL OR SampleRateHz > 0),
  CONSTRAINT CK_Assets_Channels CHECK (Channels IS NULL OR Channels > 0),
  CONSTRAINT CK_Assets_MetadataJson CHECK (ISJSON(MetadataJson) = 1),
  CONSTRAINT CK_Assets_ProvenanceJson CHECK (ISJSON(ProvenanceJson) = 1)
);

CREATE TABLE dbo.AssetDerivations (
  AssetDerivationId uniqueidentifier NOT NULL PRIMARY KEY,
  ParentAssetId uniqueidentifier NULL,
  ChildAssetId uniqueidentifier NOT NULL,
  SourceEntityType nvarchar(40) NULL,
  SourceEntityId uniqueidentifier NULL,
  DerivationType nvarchar(80) NOT NULL,
  DetailsJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_AssetDerivations_Parent FOREIGN KEY (ParentAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_AssetDerivations_Child FOREIGN KEY (ChildAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_AssetDerivations_DetailsJson CHECK (ISJSON(DetailsJson) = 1),
  CONSTRAINT CK_AssetDerivations_Source CHECK ((SourceEntityType IS NULL AND SourceEntityId IS NULL) OR (SourceEntityType IS NOT NULL AND SourceEntityId IS NOT NULL)),
  CONSTRAINT CK_AssetDerivations_ParentOrSource CHECK (ParentAssetId IS NOT NULL OR SourceEntityId IS NOT NULL),
  CONSTRAINT CK_AssetDerivations_NoSelf CHECK (ParentAssetId IS NULL OR ParentAssetId <> ChildAssetId)
);
CREATE UNIQUE INDEX UQ_AssetDerivations_Parent ON dbo.AssetDerivations(ParentAssetId,ChildAssetId,DerivationType) WHERE ParentAssetId IS NOT NULL;
CREATE UNIQUE INDEX UQ_AssetDerivations_Source ON dbo.AssetDerivations(SourceEntityType,SourceEntityId,ChildAssetId,DerivationType) WHERE SourceEntityId IS NOT NULL;

CREATE TABLE dbo.SongAssets (
  SongId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  Role nvarchar(40) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT PK_SongAssets PRIMARY KEY (SongId, AssetId, Role),
  CONSTRAINT FK_SongAssets_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_SongAssets_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId)
);

CREATE TABLE dbo.RendererConfigurations (
  RendererConfigurationId uniqueidentifier NOT NULL PRIMARY KEY,
  Name nvarchar(160) NOT NULL,
  ModelId nvarchar(120) NOT NULL,
  Backend nvarchar(40) NOT NULL,
  RendererRevision nvarchar(200) NOT NULL,
  ImageDigest nvarchar(160) NOT NULL,
  ConfigurationJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_RendererConfigurations_Identity UNIQUE (ModelId, Backend, RendererRevision, ImageDigest),
  CONSTRAINT CK_RendererConfigurations_Json CHECK (ISJSON(ConfigurationJson) = 1)
);

CREATE TABLE dbo.PromptVersions (
  PromptVersionId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  VersionNumber int NOT NULL,
  RequestJson nvarchar(max) NOT NULL,
  RequestSha256 binary(32) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_PromptVersions_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT UQ_PromptVersions_SongVersion UNIQUE (SongId, VersionNumber),
  CONSTRAINT CK_PromptVersions_RequestJson CHECK (ISJSON(RequestJson) = 1)
);

CREATE TABLE dbo.Generations (
  GenerationId uniqueidentifier NOT NULL PRIMARY KEY,
  ProjectId uniqueidentifier NOT NULL,
  SongId uniqueidentifier NOT NULL,
  PromptVersionId uniqueidentifier NULL,
  RendererConfigurationId uniqueidentifier NOT NULL,
  IdempotencyKey nvarchar(200) NOT NULL,
  RequestSha256 binary(32) NOT NULL,
  SubmittedRequestSha256 binary(32) NULL,
  SubmittedAbcSha256 binary(32) NULL,
  RequestJson nvarchar(max) NOT NULL,
  SubmittedSettingsJson nvarchar(max) NOT NULL,
  EffectiveReceiptJson nvarchar(max) NULL,
  Status varchar(32) NOT NULL,
  SubmittedAt datetime2(3) NULL,
  StartedAt datetime2(3) NULL,
  CompletedAt datetime2(3) NULL,
  WallMs decimal(14,3) NULL,
  AudioDurationMs decimal(14,3) NULL,
  Rtf decimal(14,6) NULL,
  FailureCode nvarchar(100) NULL,
  FailureMessage nvarchar(2000) NULL,
  CONSTRAINT UQ_Generations_Idempotency UNIQUE (IdempotencyKey),
  CONSTRAINT FK_Generations_Project FOREIGN KEY (ProjectId) REFERENCES dbo.Projects(ProjectId),
  CONSTRAINT FK_Generations_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_Generations_Prompt FOREIGN KEY (PromptVersionId) REFERENCES dbo.PromptVersions(PromptVersionId),
  CONSTRAINT FK_Generations_Renderer FOREIGN KEY (RendererConfigurationId) REFERENCES dbo.RendererConfigurations(RendererConfigurationId),
  CONSTRAINT CK_Generations_Status CHECK (Status IN ('queued','starting_renderer','running','succeeded','failed')),
  CONSTRAINT CK_Generations_RequestJson CHECK (ISJSON(RequestJson) = 1),
  CONSTRAINT CK_Generations_SubmittedSettingsJson CHECK (ISJSON(SubmittedSettingsJson) = 1),
  CONSTRAINT CK_Generations_ReceiptJson CHECK (EffectiveReceiptJson IS NULL OR ISJSON(EffectiveReceiptJson) = 1)
);
CREATE INDEX IX_Generations_Song ON dbo.Generations(SongId, SubmittedAt DESC);
CREATE INDEX IX_Generations_Status ON dbo.Generations(Status, SubmittedAt);

CREATE TABLE dbo.GenerationAttempts (
  GenerationAttemptId uniqueidentifier NOT NULL PRIMARY KEY,
  GenerationId uniqueidentifier NOT NULL,
  AttemptNumber smallint NOT NULL,
  Status varchar(32) NOT NULL,
  SubmittedRequestSha256 binary(32) NULL,
  StartedAt datetime2(3) NULL,
  CompletedAt datetime2(3) NULL,
  WallMs decimal(14,3) NULL,
  AudioDurationMs decimal(14,3) NULL,
  Rtf decimal(14,6) NULL,
  ReceiptJson nvarchar(max) NULL,
  ErrorCode nvarchar(100) NULL,
  ErrorMessage nvarchar(2000) NULL,
  CONSTRAINT FK_GenerationAttempts_Generation FOREIGN KEY (GenerationId) REFERENCES dbo.Generations(GenerationId),
  CONSTRAINT UQ_GenerationAttempts_Number UNIQUE (GenerationId, AttemptNumber),
  CONSTRAINT CK_GenerationAttempts_Status CHECK (Status IN ('starting_renderer','running','succeeded','failed','outcome_unknown')),
  CONSTRAINT CK_GenerationAttempts_ReceiptJson CHECK (ReceiptJson IS NULL OR ISJSON(ReceiptJson) = 1)
);

CREATE TABLE dbo.Jobs (
  JobId uniqueidentifier NOT NULL PRIMARY KEY,
  GenerationId uniqueidentifier NOT NULL,
  Status varchar(32) NOT NULL,
  AttemptCount smallint NOT NULL,
  WorkerId nvarchar(160) NULL,
  LeaseToken uniqueidentifier NULL,
  QueuedAt datetime2(3) NOT NULL,
  StartedAt datetime2(3) NULL,
  CompletedAt datetime2(3) NULL,
  LastError nvarchar(2000) NULL,
  CONSTRAINT UQ_Jobs_Generation UNIQUE (GenerationId),
  CONSTRAINT FK_Jobs_Generation FOREIGN KEY (GenerationId) REFERENCES dbo.Generations(GenerationId),
  CONSTRAINT CK_Jobs_Status CHECK (Status IN ('queued','starting_renderer','running','succeeded','failed','outcome_unknown')),
  CONSTRAINT CK_Jobs_AttemptCount CHECK (AttemptCount BETWEEN 0 AND 1)
);
CREATE INDEX IX_Jobs_Claim ON dbo.Jobs(Status, QueuedAt);

CREATE TABLE dbo.WorkerLeases (
  LeaseName nvarchar(80) NOT NULL PRIMARY KEY,
  WorkerId nvarchar(160) NOT NULL,
  LeaseToken uniqueidentifier NOT NULL,
  ExpiresAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL
);

CREATE TABLE dbo.Takes (
  TakeId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  GenerationId uniqueidentifier NOT NULL,
  GenerationAttemptId uniqueidentifier NOT NULL,
  AudioAssetId uniqueidentifier NOT NULL,
  ScoreAssetId uniqueidentifier NULL,
  ReceiptAssetId uniqueidentifier NOT NULL,
  OutputName nvarchar(120) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CreatedAtSource nvarchar(40) NOT NULL,
  CONSTRAINT CK_Takes_CreatedAtSource CHECK (CreatedAtSource IN ('renderer_completed','browser_track_created','source_completed','database_imported')),
  CONSTRAINT FK_Takes_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_Takes_Generation FOREIGN KEY (GenerationId) REFERENCES dbo.Generations(GenerationId),
  CONSTRAINT FK_Takes_Attempt FOREIGN KEY (GenerationAttemptId) REFERENCES dbo.GenerationAttempts(GenerationAttemptId),
  CONSTRAINT FK_Takes_Audio FOREIGN KEY (AudioAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_Takes_Score FOREIGN KEY (ScoreAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_Takes_Receipt FOREIGN KEY (ReceiptAssetId) REFERENCES dbo.Assets(AssetId)
);
CREATE INDEX IX_Takes_Song ON dbo.Takes(SongId, CreatedAt DESC);

CREATE TABLE dbo.Scores (
  ScoreId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  GenerationId uniqueidentifier NULL,
  AssetId uniqueidentifier NOT NULL,
  NotationFormat nvarchar(24) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_Scores_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_Scores_Generation FOREIGN KEY (GenerationId) REFERENCES dbo.Generations(GenerationId),
  CONSTRAINT FK_Scores_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT UQ_Scores_SongAsset UNIQUE (SongId, AssetId, NotationFormat)
);

CREATE TABLE dbo.TempoMaps (
  TempoMapId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NULL,
  TempoJson nvarchar(max) NOT NULL,
  Source nvarchar(80) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_TempoMaps_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_TempoMaps_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_TempoMaps_Json CHECK (ISJSON(TempoJson) = 1)
);

CREATE TABLE dbo.Sections (
  SectionId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  Name nvarchar(120) NOT NULL,
  StartMs decimal(14,3) NOT NULL,
  EndMs decimal(14,3) NOT NULL,
  Source nvarchar(80) NOT NULL,
  Confidence decimal(6,5) NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_Sections_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT CK_Sections_Range CHECK (StartMs >= 0 AND EndMs > StartMs),
  CONSTRAINT CK_Sections_Confidence CHECK (Confidence IS NULL OR Confidence BETWEEN 0 AND 1)
);

CREATE TABLE dbo.ReferenceRegions (
  ReferenceRegionId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  StartMs decimal(14,3) NOT NULL,
  EndMs decimal(14,3) NOT NULL,
  Label nvarchar(200) NULL,
  MetadataJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_ReferenceRegions_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_ReferenceRegions_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_ReferenceRegions_Range CHECK (StartMs >= 0 AND EndMs > StartMs),
  CONSTRAINT CK_ReferenceRegions_Json CHECK (ISJSON(MetadataJson) = 1)
);

CREATE TABLE dbo.SampleClips (
  SampleClipId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  StartMs decimal(14,3) NOT NULL,
  EndMs decimal(14,3) NOT NULL,
  Label nvarchar(200) NULL,
  MetadataJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_SampleClips_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_SampleClips_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT CK_SampleClips_Range CHECK (StartMs >= 0 AND EndMs > StartMs),
  CONSTRAINT CK_SampleClips_Json CHECK (ISJSON(MetadataJson) = 1)
);

CREATE TABLE dbo.StemSets (
  StemSetId uniqueidentifier NOT NULL PRIMARY KEY,
  TakeId uniqueidentifier NOT NULL,
  Status varchar(24) NOT NULL,
  MetadataJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_StemSets_Take FOREIGN KEY (TakeId) REFERENCES dbo.Takes(TakeId),
  CONSTRAINT CK_StemSets_Status CHECK (Status IN ('pending','ready','failed')),
  CONSTRAINT CK_StemSets_Json CHECK (ISJSON(MetadataJson) = 1)
);

CREATE TABLE dbo.Stems (
  StemId uniqueidentifier NOT NULL PRIMARY KEY,
  StemSetId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  Name nvarchar(120) NOT NULL,
  Ordinal smallint NOT NULL,
  MetadataJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_Stems_Set FOREIGN KEY (StemSetId) REFERENCES dbo.StemSets(StemSetId),
  CONSTRAINT FK_Stems_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT UQ_Stems_SetOrdinal UNIQUE (StemSetId, Ordinal),
  CONSTRAINT CK_Stems_Json CHECK (ISJSON(MetadataJson) = 1)
);

CREATE TABLE dbo.Evaluations (
  EvaluationId uniqueidentifier NOT NULL PRIMARY KEY,
  TakeId uniqueidentifier NOT NULL,
  Evaluator nvarchar(120) NOT NULL,
  Rating decimal(7,4) NULL,
  EvaluationJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_Evaluations_Take FOREIGN KEY (TakeId) REFERENCES dbo.Takes(TakeId),
  CONSTRAINT CK_Evaluations_Json CHECK (ISJSON(EvaluationJson) = 1)
);
