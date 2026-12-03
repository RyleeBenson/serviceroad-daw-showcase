import { HttpError, stableJson } from './domain.mjs';

// Half-open coordinates in the ORIGINAL parent's decoded sample clock. Omission
// is the legacy whole-source request, not an alias for an explicit full range.
export function validateStemSourceRegion(value, source) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 3 || Object.keys(value).some(key => !['startSample', 'endSample', 'sampleRateHz'].includes(key))
      || !Number.isSafeInteger(value.startSample) || value.startSample < 0
      || !Number.isSafeInteger(value.endSample) || value.endSample <= value.startSample
      || !Number.isSafeInteger(value.sampleRateHz) || value.sampleRateHz < 1) {
    throw new HttpError(400, 'invalid_stem_source_region', 'sourceRegion needs exact half-open startSample, endSample and sampleRateHz integers.');
  }
  if (source && (value.sampleRateHz !== source.sampleRateHz || !Number.isSafeInteger(source.sampleCount) || value.endSample > source.sampleCount)) {
    throw new HttpError(422, 'stem_source_region_out_of_bounds', 'The selected range must use the original recording’s measured sample rate and fit its decoded frames.');
  }
  return { startSample: value.startSample, endSample: value.endSample, sampleRateHz: value.sampleRateHz };
}

export const sameStemSourceRegion = (a, b) => stableJson(a ?? null) === stableJson(b ?? null);
