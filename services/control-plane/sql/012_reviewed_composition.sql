CREATE TABLE dbo.MusicReferenceSnapshots (
  ReferenceId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL REFERENCES dbo.Songs(SongId),
  AssetId uniqueidentifier NULL REFERENCES dbo.Assets(AssetId),
  SupersedesReferenceId uniqueidentifier NULL REFERENCES dbo.MusicReferenceSnapshots(ReferenceId),
  ContentHash varchar(64) NOT NULL,
  SnapshotJson nvarchar(max) NOT NULL CHECK (ISJSON(SnapshotJson)=1),
  CreatedAt datetime2(3) NOT NULL,
  UNIQUE(SongId,ReferenceId)
);
CREATE INDEX IX_MusicReferences_Song ON dbo.MusicReferenceSnapshots(SongId,CreatedAt);
CREATE TABLE dbo.MusicalPlanReviews (
  ReviewId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  PlanRevisionId uniqueidentifier NOT NULL,
  PlanSha256 varchar(64) NOT NULL,
  ReferenceSetSha256 varchar(64) NOT NULL,
  IsEngineeringDecision bit NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  FOREIGN KEY(PlanId,SongId) REFERENCES dbo.SongPlans(PlanId,SongId),
  FOREIGN KEY(PlanId,PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId,PlanRevisionId),
  UNIQUE(SongId,ReviewId)
);
CREATE TABLE dbo.CompositionRuns (
  RunId uniqueidentifier NOT NULL PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  ReviewId uniqueidentifier NOT NULL,
  IdempotencyKey nvarchar(200) NOT NULL,
  RequestHash varchar(64) NOT NULL,
  Status varchar(24) NOT NULL CHECK(Status IN ('queued','running','review_required','cancelled','completed','stale')),
  StateJson nvarchar(max) NOT NULL CHECK(ISJSON(StateJson)=1),
  LeaseToken uniqueidentifier NULL,
  LeaseExpiresAt datetime2(3) NULL,
  ProposalId uniqueidentifier NULL REFERENCES dbo.CoproducerProposals(ProposalId),
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  FOREIGN KEY(SongId,ReviewId) REFERENCES dbo.MusicalPlanReviews(SongId,ReviewId),
  UNIQUE(SongId,IdempotencyKey)
);
CREATE INDEX IX_CompositionRuns_Song ON dbo.CompositionRuns(SongId,CreatedAt);
GO
CREATE TRIGGER dbo.TR_MusicReferences_Immutable ON dbo.MusicReferenceSnapshots INSTEAD OF UPDATE,DELETE AS
BEGIN SET NOCOUNT ON; THROW 51012,'Music reference snapshots are immutable.',1; END;
GO
CREATE TRIGGER dbo.TR_MusicalPlanReviews_Immutable ON dbo.MusicalPlanReviews INSTEAD OF UPDATE,DELETE AS
BEGIN SET NOCOUNT ON; THROW 51013,'Plan reviews are immutable.',1; END;
