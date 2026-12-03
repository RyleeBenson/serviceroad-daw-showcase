-- Only committed publications live here. Candidate/pending/failed states belong
-- to the durable operation ledger; no provider call runs in this transaction.
CREATE TABLE dbo.SongPlanPublications (
  PublicationId uniqueidentifier NOT NULL CONSTRAINT PK_SongPlanPublications PRIMARY KEY,
  SchemaVersion smallint NOT NULL,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  OperationId uniqueidentifier NOT NULL,
  BaseRevisionId uniqueidentifier NOT NULL,
  CandidateManifestHash varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  Purpose varchar(96) COLLATE Latin1_General_100_BIN2 NOT NULL,
  PlanRevisionId uniqueidentifier NOT NULL,
  DocumentHash varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_SongPlanPublications_Tuple UNIQUE (SongId,OperationId,BaseRevisionId,CandidateManifestHash,Purpose),
  CONSTRAINT UQ_SongPlanPublications_Revision UNIQUE (PlanId,PlanRevisionId),
  CONSTRAINT CK_SongPlanPublications_Version CHECK (SchemaVersion=1),
  CONSTRAINT CK_SongPlanPublications_Hashes CHECK (
    LEN(CandidateManifestHash)=64 AND CandidateManifestHash NOT LIKE '%[^a-f0-9]%'
    AND LEN(DocumentHash)=64 AND DocumentHash NOT LIKE '%[^a-f0-9]%'),
  CONSTRAINT FK_SongPlanPublications_PlanSong FOREIGN KEY (PlanId,SongId) REFERENCES dbo.SongPlans(PlanId,SongId),
  CONSTRAINT FK_SongPlanPublications_BaseSamePlan FOREIGN KEY (PlanId,BaseRevisionId) REFERENCES dbo.PlanRevisions(PlanId,PlanRevisionId),
  CONSTRAINT FK_SongPlanPublications_RevisionSamePlan FOREIGN KEY (PlanId,PlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId,PlanRevisionId)
);
CREATE INDEX IX_SongPlanPublications_SongCreated ON dbo.SongPlanPublications(SongId,CreatedAt DESC);
GO

CREATE TRIGGER dbo.TR_SongPlanPublications_Immutable
ON dbo.SongPlanPublications
INSTEAD OF UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;
  THROW 51017, 'Song publication receipts are immutable; retain the exact committed association.', 1;
END;
