// Shared vocabulary for bounded auditions, full-Song projection and native
// admission. No chord-core substitution or inferred voicing is performed.
export const NATIVE_YUE2_CHORD_PATTERN = /^[A-G](?:bb|##|b|#)?(?:m|dim|aug|7|maj7|m7|dim7|m7b5|sus4|sus2|6|m6|7sus4|m\(maj7\))?(?:\/[A-G](?:bb|##|b|#)?)?$/;

export function validateNativeHarmonyChoice(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['mode', 'eventIds'].includes(key))
    || !['canonical', 'none'].includes(value.mode)
    || !Array.isArray(value.eventIds) || value.eventIds.length > 100000
    || value.eventIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(id))
    || new Set(value.eventIds).size !== value.eventIds.length) {
    throw new Error('Harmony selection requires mode canonical or none and an explicit array of unique stable event IDs; no other fields are accepted.');
  }
  if ((value.mode === 'none' && value.eventIds.length) || (value.mode === 'canonical' && !value.eventIds.length)) {
    throw new Error('Canonical harmony requires selected event IDs; an explicit omission requires an empty eventIds array.');
  }
  return { mode: value.mode, eventIds: [...value.eventIds] };
}
