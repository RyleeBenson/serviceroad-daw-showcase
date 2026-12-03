import { HttpError } from './domain.mjs';

// Existing exports retain their original bytes/meaning for historical jobs.
export const STEM_NAMES = Object.freeze(['drums', 'bass', 'other', 'vocals']);
export const STEM_MODEL = Object.freeze({
  family: 'htdemucs', revision: '83c5d96c03023ff5a7712570d057ce26c8769f98',
  repository: 'audio-cpp/audio.cpp-gguf', file: 'HTDemucs-GGUF/htdemucs-f16.gguf',
  sha256: 'f8c54ba35df95aafea7881eac214b58ec18a73cbcb6ff5a90f4b762631a286b6',
  bytes: 84059168, license: 'MIT', licenseUrl: 'https://github.com/facebookresearch/demucs/blob/main/LICENSE',
  sourceUrl: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/83c5d96c03023ff5a7712570d057ce26c8769f98/HTDemucs-GGUF/htdemucs-f16.gguf'
});
export const STEM_SIX_MODEL = Object.freeze({
  family: 'htdemucs_6stems', revision: '936a892d28bfbb7ccd67da8b4243b3bcf598ae28',
  repository: 'audio-cpp/audio.cpp-gguf', file: 'HTDemucs-6stems-GGUF/htdemucs-6stems-f16.gguf',
  sha256: '1db9bd58af6995d8caab209c99f5a284212e5bd0654fbfd7e50ce1d5ac140ba9',
  bytes: 54919200, license: 'MIT', licenseUrl: 'https://github.com/facebookresearch/demucs/blob/main/LICENSE',
  sourceUrl: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/936a892d28bfbb7ccd67da8b4243b3bcf598ae28/HTDemucs-6stems-GGUF/htdemucs-6stems-f16.gguf'
});
/** BS-RoFormer SW (six stems) via python-audio-separator on the sr-stems-t4 GPU job.
 * Licence undeclared by its author; Service Road is personal, non-commercial use. */
export const STEM_SW_MODEL = Object.freeze({
  family: 'bs_roformer_sw', revision: 'BS-Roformer-SW.ckpt@audio-separator-0.48.0',
  repository: 'nomadkaraoke/python-audio-separator model-configs', file: 'BS-Roformer-SW.ckpt',
  sha256: '24e7d35ee9c64415673d3fd33e06a67cac2c103c5df6267ba1576459c775916e',
  bytes: 699412152, license: 'undeclared (personal non-commercial use)', licenseUrl: 'https://huggingface.co/FractalSurfer/BS-RoFormer-SW-6stem',
  sourceUrl: 'https://github.com/nomadkaraoke/python-audio-separator'
});
export const STEM_NATIVE_SOURCE_COMMIT = 'f2b4937306daa25f5c78520f3c626ed31495a37a';
// Filled only with the reviewed, applicable native backport. An incomplete pin
// cannot qualify a runtime; it is never inferred from a config file.
export const STEM_SIX_PATCH_SHA256 = '8913dd3d94c188f46e6e98d2eb74bb4a940882988079ce278958aec0e4a25faf';
const specs = Object.freeze({
  htdemucs: Object.freeze({ modelName: 'htdemucs', nativeFamily: 'htdemucs', names: STEM_NAMES, model: STEM_MODEL, sumPolicy: 'unity_sum_all_four_no_normalization' }),
  htdemucs_6s: Object.freeze({ modelName: 'htdemucs_6s', nativeFamily: 'htdemucs_6stems', names: Object.freeze([...STEM_NAMES, 'guitar', 'piano']), model: STEM_SIX_MODEL, sumPolicy: 'unity_sum_all_six_no_normalization' }),
  bs_roformer_sw: Object.freeze({ modelName: 'bs_roformer_sw', nativeFamily: 'bs_roformer_sw', names: Object.freeze([...STEM_NAMES, 'guitar', 'piano']), model: STEM_SW_MODEL, sumPolicy: 'unity_sum_all_six_no_normalization', remote: true })
});
export function normalizeStemModelName(value) {
  if (value === undefined || value === 'htdemucs') return undefined;
  if (value === 'htdemucs_6s' || value === 'bs_roformer_sw') return value;
  throw new HttpError(400, 'invalid_stem_model', 'Choose four-stem htdemucs, six-stem htdemucs_6s, or six-stem bs_roformer_sw (T4).');
}
export function stemModelSpec(value) { return specs[normalizeStemModelName(value) ?? 'htdemucs']; }
export function exactStemNames(names, modelName) {
  return Array.isArray(names) && names.every(name => typeof name === 'string') && names.length === stemModelSpec(modelName).names.length
    && [...names].sort().join(',') === [...stemModelSpec(modelName).names].sort().join(',');
}
/** Models whose receipts carry real guitar and piano outputs. */
export const isSixStemModel = name => name === 'htdemucs_6s' || name === 'bs_roformer_sw';
