// Internal call-site policy, never selected from a raw generation request body.
export const RAW_STYLE_POLICY = 'raw_request_v1';
export const FULL_SCORE_STYLE_POLICY = 'compiled_full_score_v1';
export const NATIVE_SONG_STYLE_POLICY = 'compiled_native_song_v1';
export function stylePolicyLimit(policy = RAW_STYLE_POLICY) {
  if (policy === RAW_STYLE_POLICY) return 1000;
  if (policy === FULL_SCORE_STYLE_POLICY || policy === NATIVE_SONG_STYLE_POLICY) return 16000;
  throw new Error('Unknown internal request style policy.');
}
export function compiledStylePolicy(projection) {
  if (['rational-composition-to-native-yue2-abc-v2', 'rational-composition-to-native-yue2-abc-v3'].includes(projection?.version)
    && projection.status === 'ready' && projection.includedInRendererRequest === true) return NATIVE_SONG_STYLE_POLICY;
  // Retained for immutable historical requests and their exact replay.
  return projection?.version === 'rational-composition-full-score-to-yue2-abc-experimental-v1'
    && projection.mode === 'complete_score_experimental' && projection.status === 'ready'
    && projection.includedInRendererRequest === true
    ? FULL_SCORE_STYLE_POLICY : RAW_STYLE_POLICY;
}
