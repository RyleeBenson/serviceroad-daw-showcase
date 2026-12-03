ALTER TABLE dbo.CompositionRuns
ADD CONSTRAINT UQ_CompositionRuns_SongRun UNIQUE(SongId,RunId);
GO
CREATE TABLE dbo.CompositionRunProviderAttemptEvents (
  EventOrdinal bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
  AttemptEventId uniqueidentifier NOT NULL UNIQUE,
  SongId uniqueidentifier NOT NULL,
  RunId uniqueidentifier NOT NULL,
  AttemptId uniqueidentifier NOT NULL,
  Stage nvarchar(200) NOT NULL,
  AttemptNumber int NOT NULL CHECK(AttemptNumber>=0),
  EventType varchar(32) NOT NULL CHECK(EventType IN ('started','completed','failed','outcome_unknown','validation_failed','acknowledged_interruption')),
  PayloadJson nvarchar(max) NOT NULL CHECK(ISJSON(PayloadJson)=1),
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_CompositionRunProviderAttemptEvents_Run FOREIGN KEY(SongId,RunId) REFERENCES dbo.CompositionRuns(SongId,RunId),
  CONSTRAINT UQ_CompositionRunProviderAttemptEvents_Event UNIQUE(RunId,AttemptId,EventType)
);
CREATE INDEX IX_CompositionRunProviderAttemptEvents_Run ON dbo.CompositionRunProviderAttemptEvents(SongId,RunId,EventOrdinal);
GO
CREATE TRIGGER dbo.TR_CompositionRunProviderAttemptEvents_Immutable ON dbo.CompositionRunProviderAttemptEvents INSTEAD OF UPDATE,DELETE AS
BEGIN SET NOCOUNT ON; THROW 51014,'Composition provider attempt events are append-only.',1; END;
GO
