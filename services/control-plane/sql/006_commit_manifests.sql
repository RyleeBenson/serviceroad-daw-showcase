CREATE TABLE dbo.CommitManifests (
  CommitId uniqueidentifier NOT NULL CONSTRAINT PK_CommitManifests PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  PlanRevisionId uniqueidentifier NOT NULL,
  IdempotencyKey nvarchar(200) NOT NULL,
  ManifestSha256 binary(32) NOT NULL,
  ManifestJson nvarchar(max) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_CommitManifests_Idempotency UNIQUE (IdempotencyKey),
  CONSTRAINT UQ_CommitManifests_SongCommit UNIQUE (SongId, CommitId),
  CONSTRAINT FK_CommitManifests_Song FOREIGN KEY (SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT FK_CommitManifests_PlanSong FOREIGN KEY (PlanId, SongId) REFERENCES dbo.SongPlans(PlanId, SongId),
  CONSTRAINT FK_CommitManifests_PlanRevision FOREIGN KEY (PlanId, PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT CK_CommitManifests_ManifestJson CHECK (ISJSON(ManifestJson) = 1)
);
CREATE INDEX IX_CommitManifests_SongCreated ON dbo.CommitManifests(SongId, CreatedAt DESC);
GO

ALTER TABLE dbo.Generations ADD CommitId uniqueidentifier NULL;
GO

ALTER TABLE dbo.Generations
  ADD CONSTRAINT FK_Generations_CommitSameSong
  FOREIGN KEY (SongId, CommitId) REFERENCES dbo.CommitManifests(SongId, CommitId);
CREATE UNIQUE INDEX UQ_Generations_Commit ON dbo.Generations(CommitId) WHERE CommitId IS NOT NULL;
GO

CREATE TRIGGER dbo.TR_CommitManifests_Immutable
ON dbo.CommitManifests
INSTEAD OF UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;
  THROW 51002, 'Commit manifests are immutable; create a new Commit instead.', 1;
END;
GO
