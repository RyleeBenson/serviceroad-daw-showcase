ALTER TABLE dbo.AudioRegions DROP CONSTRAINT CK_AudioRegions_SourceRole;
ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_SourceRole CHECK (SourceRole IN ('source','estimated_stem'));
