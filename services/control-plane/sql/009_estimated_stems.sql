ALTER TABLE dbo.SongAudioAssets DROP CONSTRAINT CK_SongAudioAssets_Role;
ALTER TABLE dbo.SongAudioAssets WITH CHECK
  ADD CONSTRAINT CK_SongAudioAssets_Role CHECK (
    (Role = 'source' AND SourceAssetId IS NULL AND VariantSlot IS NULL)
    OR (Role = 'flip_candidate' AND SourceAssetId IS NOT NULL AND VariantSlot IS NOT NULL AND VariantSlot IN ('A','B','C'))
    OR (Role = 'estimated_stem' AND SourceAssetId IS NOT NULL AND VariantSlot IS NULL)
  );
