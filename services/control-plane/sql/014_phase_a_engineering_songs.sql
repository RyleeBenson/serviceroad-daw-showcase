CREATE TABLE dbo.PhaseAEngineeringSongs (
  SongId uniqueidentifier NOT NULL PRIMARY KEY,
  RegistrationReason nvarchar(1000) NOT NULL,
  CreatedAt datetime2(3) NOT NULL,
  CONSTRAINT FK_PhaseAEngineeringSongs_Song FOREIGN KEY(SongId) REFERENCES dbo.Songs(SongId),
  CONSTRAINT CK_PhaseAEngineeringSongs_Reason CHECK(LEN(LTRIM(RTRIM(RegistrationReason)))>0)
);
GO
CREATE TRIGGER dbo.TR_PhaseAEngineeringSongs_Immutable ON dbo.PhaseAEngineeringSongs INSTEAD OF UPDATE,DELETE AS
BEGIN SET NOCOUNT ON; THROW 51015,'Phase A engineering Song registrations are immutable.',1; END;
GO
