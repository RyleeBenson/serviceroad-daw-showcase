ALTER TABLE dbo.AudioRegions
  ADD SampleType varchar(16) NULL,
      TempoBpm decimal(5,2) NULL,
      MusicalKey nvarchar(32) NULL;
GO

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_SampleType CHECK (
    SampleType IS NULL OR SampleType IN ('one_shot','loop')
  );

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_TempoBpm CHECK (
    TempoBpm IS NULL OR TempoBpm BETWEEN 1 AND 999.99
  );

ALTER TABLE dbo.AudioRegions WITH CHECK
  ADD CONSTRAINT CK_AudioRegions_LiteralSampleMetadata CHECK (
    Intent = 'literal_sample'
    OR (SampleType IS NULL AND TempoBpm IS NULL AND MusicalKey IS NULL)
  );
