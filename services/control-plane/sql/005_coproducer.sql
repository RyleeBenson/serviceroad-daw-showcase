CREATE TABLE dbo.CoproducerThreads (
  ThreadId uniqueidentifier NOT NULL CONSTRAINT PK_CoproducerThreads PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  PlanId uniqueidentifier NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_CoproducerThreads_Song UNIQUE (SongId),
  CONSTRAINT UQ_CoproducerThreads_SongThread UNIQUE (SongId, ThreadId),
  CONSTRAINT UQ_CoproducerThreads_PlanSongThread UNIQUE (PlanId, SongId, ThreadId),
  CONSTRAINT FK_CoproducerThreads_PlanSong FOREIGN KEY (PlanId, SongId) REFERENCES dbo.SongPlans(PlanId, SongId)
);

CREATE TABLE dbo.CoproducerProposals (
  ProposalId uniqueidentifier NOT NULL CONSTRAINT PK_CoproducerProposals PRIMARY KEY,
  PlanId uniqueidentifier NOT NULL,
  SongId uniqueidentifier NOT NULL,
  ThreadId uniqueidentifier NOT NULL,
  BasePlanRevisionId uniqueidentifier NOT NULL,
  BaseRevisionNumber int NOT NULL,
  Status varchar(16) NOT NULL,
  Summary nvarchar(300) NOT NULL,
  Rationale nvarchar(1500) NOT NULL,
  AssumptionsJson nvarchar(max) NOT NULL,
  QuestionsJson nvarchar(max) NOT NULL,
  WarningsJson nvarchar(max) NOT NULL,
  OperationsJson nvarchar(max) NOT NULL,
  BeforeDocumentJson nvarchar(max) NOT NULL,
  AfterDocumentJson nvarchar(max) NOT NULL,
  ProviderUsageJson nvarchar(max) NULL,
  ProviderDeployment nvarchar(120) NULL,
  AppliedPlanRevisionId uniqueidentifier NULL,
  CreatedAt datetime2(3) NOT NULL,
  UpdatedAt datetime2(3) NOT NULL,
  CONSTRAINT UQ_CoproducerProposals_ThreadProposal UNIQUE (ThreadId, ProposalId),
  CONSTRAINT FK_CoproducerProposals_Thread FOREIGN KEY (PlanId, SongId, ThreadId) REFERENCES dbo.CoproducerThreads(PlanId, SongId, ThreadId),
  CONSTRAINT FK_CoproducerProposals_BaseRevision FOREIGN KEY (PlanId, BasePlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT FK_CoproducerProposals_AppliedRevision FOREIGN KEY (PlanId, AppliedPlanRevisionId) REFERENCES dbo.PlanRevisions(PlanId, PlanRevisionId),
  CONSTRAINT CK_CoproducerProposals_Status CHECK (Status IN ('proposed','applied','dismissed','stale')),
  CONSTRAINT CK_CoproducerProposals_Revision CHECK (BaseRevisionNumber >= 1),
  CONSTRAINT CK_CoproducerProposals_Applied CHECK ((Status = 'applied' AND AppliedPlanRevisionId IS NOT NULL) OR (Status <> 'applied' AND AppliedPlanRevisionId IS NULL)),
  CONSTRAINT CK_CoproducerProposals_Json CHECK (
    ISJSON(AssumptionsJson) = 1 AND ISJSON(QuestionsJson) = 1 AND ISJSON(WarningsJson) = 1
    AND ISJSON(OperationsJson) = 1 AND ISJSON(BeforeDocumentJson) = 1 AND ISJSON(AfterDocumentJson) = 1
    AND (ProviderUsageJson IS NULL OR ISJSON(ProviderUsageJson) = 1)
  )
);
CREATE INDEX IX_CoproducerProposals_SongCreated ON dbo.CoproducerProposals(SongId, CreatedAt, ProposalId);
CREATE INDEX IX_CoproducerProposals_Pending ON dbo.CoproducerProposals(PlanId, BasePlanRevisionId) WHERE Status = 'proposed';

CREATE TABLE dbo.CoproducerMessages (
  MessageId uniqueidentifier NOT NULL CONSTRAINT PK_CoproducerMessages PRIMARY KEY,
  SongId uniqueidentifier NOT NULL,
  ThreadId uniqueidentifier NOT NULL,
  ProposalId uniqueidentifier NULL,
  Role varchar(16) NOT NULL,
  Kind varchar(20) NOT NULL,
  Content nvarchar(max) NOT NULL,
  ContextJson nvarchar(max) NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_CoproducerMessages_Thread FOREIGN KEY (SongId, ThreadId) REFERENCES dbo.CoproducerThreads(SongId, ThreadId),
  CONSTRAINT FK_CoproducerMessages_Proposal FOREIGN KEY (ThreadId, ProposalId) REFERENCES dbo.CoproducerProposals(ThreadId, ProposalId),
  CONSTRAINT CK_CoproducerMessages_RoleKind CHECK (
    (Role = 'user' AND Kind = 'request' AND ProposalId IS NULL)
    OR (Role = 'assistant' AND Kind = 'notice')
    OR (Role = 'assistant' AND Kind IN ('proposal','disposition') AND ProposalId IS NOT NULL)
  ),
  CONSTRAINT CK_CoproducerMessages_Context CHECK (ContextJson IS NULL OR ISJSON(ContextJson) = 1)
);
CREATE INDEX IX_CoproducerMessages_ThreadCreated ON dbo.CoproducerMessages(ThreadId, CreatedAt, MessageId);
GO

CREATE TRIGGER dbo.TR_CoproducerProposals_StaleOnPlanRevision
ON dbo.PlanRevisions
AFTER INSERT
AS
BEGIN
  SET NOCOUNT ON;
  UPDATE p
  SET Status='stale', UpdatedAt=i.CreatedAt
  FROM dbo.CoproducerProposals p
  JOIN inserted i ON i.PlanId=p.PlanId
  WHERE p.Status='proposed' AND p.BasePlanRevisionId<>i.PlanRevisionId;
END;
