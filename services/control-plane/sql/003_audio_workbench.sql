CREATE TABLE dbo.SongAudioAssets (
  SongId uniqueidentifier NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  Role varchar(24) NOT NULL,
  FileName nvarchar(240) NOT NULL,
  DecodeSampleRateHz int NOT NULL,
  SampleCount bigint NOT NULL,
  PeaksAssetId uniqueidentifier NOT NULL,
  SourceAssetId uniqueidentifier NULL,
  VariantSlot char(1) NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT PK_SongAudioAssets PRIMARY KEY (SongId, AssetId),
  CONSTRAINT FK_SongAudioAssets_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_SongAudioAssets_Asset FOREIGN KEY (AssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_SongAudioAssets_Peaks FOREIGN KEY (PeaksAssetId) REFERENCES dbo.Assets(AssetId),
  CONSTRAINT FK_SongAudioAssets_Source FOREIGN KEY (SongId, SourceAssetId) REFERENCES dbo.SongAudioAssets(SongId, AssetId),
  CONSTRAINT CK_SongAudioAssets_Decode CHECK (DecodeSampleRateHz > 0 AND SampleCount > 0),
  CONSTRAINT CK_SongAudioAssets_Role CHECK (
    (Role = 'source' AND SourceAssetId IS NULL AND VariantSlot IS NULL)
    OR (Role = 'flip_candidate' AND SourceAssetId IS NOT NULL AND VariantSlot IS NOT NULL AND VariantSlot IN ('A','B','C'))
  )
);
ALTER TABLE dbo.SongAudioAssets
  ADD CONSTRAINT UQ_SongAudioAssets_SongAssetRole UNIQUE (SongId, AssetId, Role);
CREATE INDEX IX_SongAudioAssets_SongCreated ON dbo.SongAudioAssets(SongId, CreatedAt DESC);

CREATE TABLE dbo.AudioRegions (
  RegionId uniqueidentifier NOT NULL CONSTRAINT PK_AudioRegions PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  SourceAssetId uniqueidentifier NOT NULL,
  SourceRole varchar(24) NOT NULL CONSTRAINT DF_AudioRegions_SourceRole DEFAULT ('source'),
  StartSample bigint NOT NULL,
  EndSample bigint NOT NULL,
  SampleRateHz int NOT NULL,
  Label nvarchar(200) NULL,
  Intent varchar(24) NOT NULL,
  InspirationRole varchar(32) NULL,
  PlanRevisionId uniqueidentifier NULL,
  SectionInstanceId nvarchar(36) NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_AudioRegions_SongRegion UNIQUE (SongId, RegionId),
  CONSTRAINT FK_AudioRegions_Source FOREIGN KEY (SongId, SourceAssetId, SourceRole) REFERENCES dbo.SongAudioAssets(SongId, AssetId, Role),
  CONSTRAINT FK_AudioRegions_PlanRevision FOREIGN KEY (PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanRevisionId),
  CONSTRAINT CK_AudioRegions_Range CHECK (StartSample >= 0 AND EndSample > StartSample AND SampleRateHz > 0),
  CONSTRAINT CK_AudioRegions_SourceRole CHECK (SourceRole = 'source'),
  CONSTRAINT CK_AudioRegions_Intent CHECK (
    (Intent = 'inspiration' AND InspirationRole IS NOT NULL AND InspirationRole IN ('groove','guitar_tone','riff_character','melody','harmony','drums','vocal_phrasing','arrangement','general'))
    OR (Intent IN ('literal_sample','flip') AND InspirationRole IS NULL)
  ),
  CONSTRAINT CK_AudioRegions_SectionRef CHECK (
    (PlanRevisionId IS NULL AND SectionInstanceId IS NULL)
    OR (PlanRevisionId IS NOT NULL AND SectionInstanceId IS NOT NULL AND TRY_CONVERT(uniqueidentifier, SectionInstanceId) IS NOT NULL)
  )
);
CREATE INDEX IX_AudioRegions_SongUpdated ON dbo.AudioRegions(SongId, UpdatedAt DESC);

CREATE TABLE dbo.FlipSets (
  FlipSetId uniqueidentifier NOT NULL CONSTRAINT PK_FlipSets PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  RegionId uniqueidentifier NOT NULL,
  AlgorithmVersion nvarchar(120) NOT NULL,
  Preset nvarchar(80) NOT NULL,
  Status varchar(16) NOT NULL,
  SelectedSlot varchar(8) NULL,
  KeptCandidateId uniqueidentifier NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_FlipSets_SongId UNIQUE (SongId, FlipSetId),
  CONSTRAINT FK_FlipSets_Region FOREIGN KEY (SongId, RegionId) REFERENCES dbo.AudioRegions(SongId, RegionId),
  CONSTRAINT CK_FlipSets_Status CHECK (Status IN ('running','ready','failed')),
  CONSTRAINT CK_FlipSets_SelectedSlot CHECK (SelectedSlot IS NULL OR SelectedSlot IN ('A','B','C','none')),
  CONSTRAINT CK_FlipSets_KeepChoice CHECK (KeptCandidateId IS NULL OR (SelectedSlot IS NOT NULL AND SelectedSlot IN ('A','B','C')))
);
CREATE INDEX IX_FlipSets_Region ON dbo.FlipSets(SongId, RegionId, CreatedAt DESC);

CREATE TABLE dbo.FlipCandidates (
  CandidateId uniqueidentifier NOT NULL CONSTRAINT PK_FlipCandidates PRIMARY KEY,
  FlipSetId uniqueidentifier NOT NULL,
  SongId uniqueidentifier NOT NULL,
  Slot char(1) NOT NULL,
  AssetId uniqueidentifier NOT NULL,
  RecipeJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_FlipCandidates_SetSlot UNIQUE (FlipSetId, Slot),
  CONSTRAINT UQ_FlipCandidates_SetCandidate UNIQUE (FlipSetId, CandidateId),
  CONSTRAINT FK_FlipCandidates_Set FOREIGN KEY (SongId, FlipSetId) REFERENCES dbo.FlipSets(SongId, FlipSetId),
  CONSTRAINT FK_FlipCandidates_Asset FOREIGN KEY (SongId, AssetId) REFERENCES dbo.SongAudioAssets(SongId, AssetId),
  CONSTRAINT CK_FlipCandidates_Slot CHECK (Slot IN ('A','B','C')),
  CONSTRAINT CK_FlipCandidates_Recipe CHECK (ISJSON(RecipeJson) = 1)
);

ALTER TABLE dbo.FlipSets
  ADD CONSTRAINT FK_FlipSets_KeptCandidate
  FOREIGN KEY (FlipSetId, KeptCandidateId) REFERENCES dbo.FlipCandidates(FlipSetId, CandidateId);
