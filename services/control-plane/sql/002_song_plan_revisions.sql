CREATE TABLE dbo.SongPlans (
  PlanId uniqueidentifier NOT NULL CONSTRAINT PK_SongPlans PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  CurrentRevisionId uniqueidentifier NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_SongPlans_Song UNIQUE (SongId),
  CONSTRAINT UQ_SongPlans_PlanSong UNIQUE (PlanId, SongId),
  CONSTRAINT FK_SongPlans_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId)
);

CREATE TABLE dbo.PlanRevisions (
  PlanRevisionId uniqueidentifier NOT NULL CONSTRAINT PK_PlanRevisions PRIMARY KEY,
  PlanId uniqueidentifier NOT NULL,
  VersionNumber int NOT NULL,
  ParentRevisionId uniqueidentifier NULL,
  SchemaVersion smallint NOT NULL,
  DocumentJson nvarchar(max) NOT NULL,
  Origin nvarchar(32) NOT NULL,
  Summary nvarchar(1000) NULL,
  RestoreFromRevisionId uniqueidentifier NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_PlanRevisions_PlanVersion UNIQUE (PlanId, VersionNumber),
  CONSTRAINT UQ_PlanRevisions_PlanId UNIQUE (PlanId, PlanRevisionId),
  CONSTRAINT CK_PlanRevisions_Version CHECK (VersionNumber >= 1),
  CONSTRAINT CK_PlanRevisions_Origin CHECK (Origin IN ('user_edit','restore','future_ai_proposal','import')),
  CONSTRAINT CK_PlanRevisions_RestoreOrigin CHECK ((Origin = 'restore' AND RestoreFromRevisionId IS NOT NULL) OR (Origin <> 'restore' AND RestoreFromRevisionId IS NULL)),
  CONSTRAINT CK_PlanRevisions_DocumentJson CHECK (
    ISJSON(DocumentJson) = 1
    AND SchemaVersion = 1
    AND COALESCE(TRY_CONVERT(int, JSON_VALUE(DocumentJson, '$.schemaVersion')), -1) = SchemaVersion
  ),
  CONSTRAINT FK_PlanRevisions_Plan FOREIGN KEY (PlanId) REFERENCES dbo.SongPlans(PlanId),
  CONSTRAINT FK_PlanRevisions_ParentSamePlan FOREIGN KEY (PlanId, ParentRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT FK_PlanRevisions_RestoreSamePlan FOREIGN KEY (PlanId, RestoreFromRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId)
);
CREATE INDEX IX_PlanRevisions_PlanCreated ON dbo.PlanRevisions(PlanId, VersionNumber DESC);

ALTER TABLE dbo.SongPlans
  ADD CONSTRAINT FK_SongPlans_CurrentRevisionSamePlan
  FOREIGN KEY (PlanId, CurrentRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId);
GO

CREATE TRIGGER dbo.TR_PlanRevisions_Immutable
ON dbo.PlanRevisions
INSTEAD OF UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;
  THROW 51001, 'Plan revisions are immutable; append a new revision instead.', 1;
END;
