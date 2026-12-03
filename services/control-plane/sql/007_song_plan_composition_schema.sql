ALTER TABLE dbo.PlanRevisions
  DROP CONSTRAINT CK_PlanRevisions_DocumentJson;

ALTER TABLE dbo.PlanRevisions WITH CHECK
  ADD CONSTRAINT CK_PlanRevisions_DocumentJson CHECK (
    ISJSON(DocumentJson) = 1
    AND SchemaVersion IN (1, 2)
    AND COALESCE(TRY_CONVERT(int, JSON_VALUE(DocumentJson, '$.schemaVersion')), -1) = SchemaVersion
  );
