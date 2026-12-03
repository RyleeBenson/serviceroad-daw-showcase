-- Expand PreviewSets without changing legacy compiler-v1 inputs or historical hashes.
-- Deploy typed readers before admitting canonical rows. Never fabricate section UUIDs.
ALTER TABLE dbo.PreviewSets ALTER COLUMN SectionDefinitionId uniqueidentifier NULL;
ALTER TABLE dbo.PreviewSets ADD
  ScopeKind varchar(32) NOT NULL CONSTRAINT DF_PreviewSets_ScopeKind DEFAULT ('legacy_section') WITH VALUES,
  ScopeJson nvarchar(max) NULL;
GO
ALTER TABLE dbo.PreviewSets ADD CONSTRAINT CK_PreviewSets_TypedScope CHECK (
  (ScopeKind='legacy_section' AND SectionDefinitionId IS NOT NULL AND ScopeJson IS NULL AND CompilerVersion=1)
  OR
  (ScopeKind='canonical_occurrence_v1' AND SectionDefinitionId IS NULL AND SectionInstanceId IS NULL AND CompilerVersion=2
   AND ScopeJson IS NOT NULL AND ISJSON(ScopeJson)=1
   AND ISNULL(JSON_VALUE(ScopeJson,'$.version'),'')='1'
   AND ISNULL(JSON_VALUE(ScopeJson,'$.kind'),'')='canonical_occurrence_v1'
   AND ISNULL(JSON_VALUE(ScopeJson,'$.intent'),'')='generated_interpretation_preview'
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.songId'),''))=36
   AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ScopeJson,'$.songId')) IS NOT NULL
   AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ScopeJson,'$.songId'))=SongId
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.planRevisionId'),''))=36
   AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ScopeJson,'$.planRevisionId')) IS NOT NULL
   AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ScopeJson,'$.planRevisionId'))=SourcePlanRevisionId
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.proposalId'),''))=36
   AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ScopeJson,'$.proposalId')) IS NOT NULL
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.occurrenceId'),'')) BETWEEN 1 AND 192
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.compositionSha256'),''))=64
   AND JSON_VALUE(ScopeJson,'$.compositionSha256') COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.reviewSelectionSha256'),''))=64
   AND JSON_VALUE(ScopeJson,'$.reviewSelectionSha256') COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.preparationSha256'),''))=64
   AND JSON_VALUE(ScopeJson,'$.preparationSha256') COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-f]%'
   AND ISNULL(JSON_VALUE(ScopeJson,'$.purpose'),'') IN ('vocal','instrumental')
   AND ISNULL(JSON_VALUE(ScopeJson,'$.harmony.mode'),'') IN ('canonical','none')
   AND ISNULL(JSON_VALUE(ScopeJson,'$.harmony.acknowledged'),'')='true'
   AND LEN(ISNULL(JSON_VALUE(ScopeJson,'$.melody.voiceId'),'')) BETWEEN 1 AND 192
   AND LEFT(ISNULL(JSON_QUERY(ScopeJson,'$.melody.eventIds'),''),1)='['
   AND LEFT(ISNULL(JSON_QUERY(ScopeJson,'$.harmony.eventIds'),''),1)='['
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.startBeat.n')) IS NOT NULL
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.startBeat.n')) BETWEEN 0 AND 9007199254740991
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.endBeat.n')) IS NOT NULL
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.endBeat.n')) BETWEEN 0 AND 9007199254740991
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.startBeat.d')) IS NOT NULL
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.startBeat.d')) BETWEEN 1 AND 9007199254740991
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.endBeat.d')) IS NOT NULL
   AND TRY_CONVERT(bigint,JSON_VALUE(ScopeJson,'$.range.endBeat.d')) BETWEEN 1 AND 9007199254740991
   AND TRY_CONVERT(decimal(38,0),JSON_VALUE(ScopeJson,'$.range.startBeat.n')) * TRY_CONVERT(decimal(38,0),JSON_VALUE(ScopeJson,'$.range.endBeat.d'))
       < TRY_CONVERT(decimal(38,0),JSON_VALUE(ScopeJson,'$.range.endBeat.n')) * TRY_CONVERT(decimal(38,0),JSON_VALUE(ScopeJson,'$.range.startBeat.d'))
   AND JSON_QUERY(ScopeJson,'$.range') IS NOT NULL
   AND JSON_QUERY(ScopeJson,'$.melody') IS NOT NULL
   AND JSON_QUERY(ScopeJson,'$.harmony') IS NOT NULL)
);
CREATE INDEX IX_PreviewSets_SongScopeCreated ON dbo.PreviewSets(SongId,ScopeKind,CreatedAt DESC);
