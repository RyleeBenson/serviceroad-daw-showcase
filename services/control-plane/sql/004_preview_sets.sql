CREATE TABLE dbo.PreviewSets (
  PreviewSetId uniqueidentifier NOT NULL CONSTRAINT PK_PreviewSets PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  SourcePlanRevisionId uniqueidentifier NOT NULL,
  SectionDefinitionId uniqueidentifier NOT NULL,
  SectionInstanceId uniqueidentifier NULL,
  IdempotencyKey nvarchar(200) NOT NULL,
  RequestSha256 binary(32) NOT NULL,
  CompilerVersion smallint NOT NULL,
  ContextJson nvarchar(max) NOT NULL,
  ConstraintsJson nvarchar(max) NOT NULL,
  DecisionJson nvarchar(max) NULL,
  DecisionAt datetime2(3) NULL,
  AppliedPlanRevisionId uniqueidentifier NULL,
  AppliedCandidateAbcAsSectionDraft bit NOT NULL CONSTRAINT DF_PreviewSets_AppliedCandidateAbcAsSectionDraft DEFAULT (0),
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_PreviewSets_Idempotency UNIQUE (IdempotencyKey),
  CONSTRAINT UQ_PreviewSets_SongId UNIQUE (SongId, PreviewSetId),
  CONSTRAINT FK_PreviewSets_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_PreviewSets_PlanSong FOREIGN KEY (PlanId, SongId) REFERENCES dbo.SongPlans(PlanId, SongId),
  CONSTRAINT FK_PreviewSets_SourceRevision FOREIGN KEY (PlanId, SourcePlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT FK_PreviewSets_AppliedRevision FOREIGN KEY (PlanId, AppliedPlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT CK_PreviewSets_CompilerVersion CHECK (CompilerVersion >= 1),
  CONSTRAINT CK_PreviewSets_ContextJson CHECK (ISJSON(ContextJson) = 1),
  CONSTRAINT CK_PreviewSets_ConstraintsJson CHECK (ISJSON(ConstraintsJson) = 1),
  CONSTRAINT CK_PreviewSets_DecisionState CHECK ((DecisionJson IS NULL AND DecisionAt IS NULL) OR (DecisionJson IS NOT NULL AND DecisionAt IS NOT NULL)),
  CONSTRAINT CK_PreviewSets_DecisionJson CHECK (DecisionJson IS NULL OR ISJSON(DecisionJson) = 1)
);
CREATE INDEX IX_PreviewSets_SongCreated ON dbo.PreviewSets(SongId, CreatedAt DESC);

CREATE TABLE dbo.PreviewCandidates (
  CandidateId uniqueidentifier NOT NULL CONSTRAINT PK_PreviewCandidates PRIMARY KEY,
  PreviewSetId uniqueidentifier NOT NULL,
  SongId uniqueidentifier NOT NULL,
  Slot char(1) NOT NULL,
  GenerationId uniqueidentifier NOT NULL,
  CandidateJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_PreviewCandidates_SetSlot UNIQUE (PreviewSetId, Slot),
  CONSTRAINT UQ_PreviewCandidates_SetCandidate UNIQUE (PreviewSetId, CandidateId),
  CONSTRAINT UQ_PreviewCandidates_Generation UNIQUE (GenerationId),
  CONSTRAINT FK_PreviewCandidates_Set FOREIGN KEY (SongId, PreviewSetId) REFERENCES dbo.PreviewSets(SongId, PreviewSetId),
  CONSTRAINT FK_PreviewCandidates_Generation FOREIGN KEY (GenerationId) REFERENCES dbo.Generations(GenerationId),
  CONSTRAINT CK_PreviewCandidates_Slot CHECK (Slot IN ('A','B','C')),
  CONSTRAINT CK_PreviewCandidates_CandidateJson CHECK (ISJSON(CandidateJson) = 1)
);
CREATE INDEX IX_PreviewCandidates_SetCreated ON dbo.PreviewCandidates(PreviewSetId, CreatedAt, Slot);
