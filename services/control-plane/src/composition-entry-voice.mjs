import { sha256Hex, stableJson } from './domain.mjs';

const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/;

function invalid(message) {
  throw new Error(`compositionUnit entry voice ordering: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireId(value, label) {
  if (typeof value !== 'string' || !STABLE_ID.test(value)) invalid(`${label} must be a stable identifier.`);
  return value;
}

function requireEntryZero(entry) {
  const beat = entry.startBeat;
  if (!isRecord(beat) || Object.keys(beat).length !== 2
    || !Object.hasOwn(beat, 'n') || !Object.hasOwn(beat, 'd')
    || !Number.isSafeInteger(beat.n) || beat.n !== 0
    || !Number.isSafeInteger(beat.d) || beat.d !== 1) {
    invalid('the exact entry event must start at canonical rational beat zero.');
  }
}

/**
 * Reorder only the declared voice metadata so the authored occurrence entry's
 * voice is first, matching validateCompositionUnitV3's leading-voice contract.
 */
export function reorderCompositionUnitEntryVoiceV3(value) {
  if (!isRecord(value)) invalid('the unit must be an object.');
  const occurrenceId = requireId(value.occurrenceId, 'occurrenceId');
  if (!Array.isArray(value.events) || !value.events.length) invalid('events must contain the exact occurrence entry.');
  if (!Array.isArray(value.voices) || !value.voices.length) invalid('voices must contain the entry voice declaration.');

  const matchingEntries = value.events.filter(event => isRecord(event) && event.id === `${occurrenceId}:entry`);
  if (matchingEntries.length !== 1) invalid('events must contain exactly one exact occurrenceId:entry event.');
  const entry = matchingEntries[0];
  requireEntryZero(entry);
  const entryVoiceId = requireId(entry.voiceId, 'entry voiceId');
  const entryPartId = requireId(entry.partId, 'entry partId');

  const seenVoiceIds = new Set();
  let entryVoiceIndex = -1;
  for (let index = 0; index < value.voices.length; index += 1) {
    const voice = value.voices[index];
    if (!isRecord(voice)) invalid(`voices[${index}] must be an object.`);
    const id = requireId(voice.id, `voices[${index}].id`);
    if (!id.startsWith(`${occurrenceId}:`)) invalid(`voices[${index}].id must be namespaced with ${occurrenceId}:.`);
    if (seenVoiceIds.has(id)) invalid(`voice id ${id} is declared more than once.`);
    seenVoiceIds.add(id);
    requireId(voice.partId, `voices[${index}].partId`);
    if (typeof voice.name !== 'string' || !voice.name.trim() || voice.name.length > 120) {
      invalid(`voices[${index}].name must be non-empty text no longer than 120 characters.`);
    }
    if (!['pitched', 'percussion', 'vocal'].includes(voice.kind)) invalid(`voices[${index}].kind is invalid.`);
    if (id === entryVoiceId) entryVoiceIndex = index;
  }

  if (entryVoiceIndex < 0) invalid(`entry voice ${entryVoiceId} is not declared.`);
  const entryVoice = value.voices[entryVoiceIndex];
  if (entryVoice.partId !== entryPartId) invalid('the entry event partId does not match its declared voice.');

  const originalSha256 = sha256Hex(stableJson(value));
  const changed = entryVoiceIndex !== 0;
  const unit = changed
    ? { ...value, voices: [value.voices[entryVoiceIndex], ...value.voices.slice(0, entryVoiceIndex), ...value.voices.slice(entryVoiceIndex + 1)] }
    : value;
  const resultSha256 = changed ? sha256Hex(stableJson(unit)) : originalSha256;

  return {
    unit,
    audit: {
      changed,
      originalSha256,
      resultSha256,
      occurrenceId,
      entryEventId: entry.id,
      leadingVoiceId: entryVoiceId
    }
  };
}
