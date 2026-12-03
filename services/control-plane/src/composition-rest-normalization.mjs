import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION = 1;

const MAX_EVENTS = 100_000;
const MAX_INSERTED_RESTS = 4_096;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(reason, message) {
  throw new HttpError(409, `composition_rest_normalization_${reason}`, message);
}

function safeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    fail('invalid_unit', `${label} must be a stable identifier.`);
  }
  return value;
}

function rational(value, label, { positive = false } = {}) {
  if (!isRecord(value) || Object.keys(value).length !== 2
    || !Object.hasOwn(value, 'n') || !Object.hasOwn(value, 'd')
    || !Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d)
    || value.d < 1 || value.d > 1_000_000_000
    || value.n < 0 || value.n > 1_000_000_000
    || (positive && value.n === 0)) {
    fail('invalid_rational', `${label} must be an exact bounded ${positive ? 'positive' : 'non-negative'} rational beat.`);
  }
  const numerator = BigInt(value.n);
  const denominator = BigInt(value.d);
  const divisor = gcd(numerator, denominator);
  return { n: Number(numerator / divisor), d: Number(denominator / divisor) };
}

function gcd(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

function compare(left, right) {
  const a = BigInt(left.n) * BigInt(right.d);
  const b = BigInt(right.n) * BigInt(left.d);
  return a < b ? -1 : a > b ? 1 : 0;
}

function add(left, right) {
  const numerator = BigInt(left.n) * BigInt(right.d) + BigInt(right.n) * BigInt(left.d);
  const denominator = BigInt(left.d) * BigInt(right.d);
  const divisor = gcd(numerator, denominator);
  const n = numerator / divisor;
  const d = denominator / divisor;
  if (n > 1_000_000_000n || d > 1_000_000_000n) {
    fail('invalid_rational', 'A derived event boundary exceeds the supported exact rational range.');
  }
  return { n: Number(n), d: Number(d) };
}

function subtract(left, right) {
  const numerator = BigInt(left.n) * BigInt(right.d) - BigInt(right.n) * BigInt(left.d);
  const denominator = BigInt(left.d) * BigInt(right.d);
  if (numerator <= 0n) fail('invalid_rational', 'An uncovered span must have positive exact duration.');
  const divisor = gcd(numerator, denominator);
  const n = numerator / divisor;
  const d = denominator / divisor;
  if (n > 1_000_000_000n || d > 1_000_000_000n) {
    fail('invalid_rational', 'A derived rest duration exceeds the supported exact rational range.');
  }
  return { n: Number(n), d: Number(d) };
}

function planContext(planDocument, occurrenceId) {
  if (!isRecord(planDocument)) fail('invalid_plan', 'An approved Plan document is required.');
  const plan = planDocument.musicalPlan ?? planDocument;
  if (!isRecord(plan) || !Array.isArray(plan.parts) || !Array.isArray(plan.occurrences)) {
    fail('invalid_plan', 'The approved Plan must retain its parts and ordered occurrences.');
  }
  const occurrences = plan.occurrences.filter(item => item?.id === occurrenceId);
  if (occurrences.length !== 1) fail('invalid_plan', 'The unit occurrence must identify exactly one approved Plan occurrence.');
  const occurrence = occurrences[0];
  const durationBeats = rational(occurrence.durationBeats, `occurrences.${occurrenceId}.durationBeats`, { positive: true });
  const partIds = new Set(plan.parts.map((part, index) => safeId(part?.id, `parts[${index}].id`)));
  const requiredPartIds = occurrence.requiredPartIds
    ?? plan.parts.filter(part => part.required === true).map(part => part.id);
  if (!Array.isArray(requiredPartIds)) fail('invalid_plan', 'Occurrence requiredPartIds must be an array.');
  const seen = new Set();
  for (const [index, rawId] of requiredPartIds.entries()) {
    const id = safeId(rawId, `occurrences.${occurrenceId}.requiredPartIds[${index}]`);
    if (!partIds.has(id) || seen.has(id)) fail('invalid_plan', 'Required parts must be declared and unique.');
    seen.add(id);
  }
  return { occurrence, durationBeats, requiredPartIds: [...seen] };
}

function collectReservedStrings(value, reserved = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectReservedStrings(item, reserved);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'id' && typeof item === 'string') reserved.add(item);
      if (key === 'eventId' && typeof item === 'string') reserved.add(item);
      if (key === 'eventIds' && Array.isArray(item)) {
        for (const eventId of item) if (typeof eventId === 'string') reserved.add(eventId);
      }
      collectReservedStrings(item, reserved);
    }
  }
  return reserved;
}

function makeRestId({ unit, partId, voiceId, startBeat, durationBeats, reserved }) {
  const digest = sha256Hex(stableJson({ occurrenceId: unit.occurrenceId, partId, voiceId, startBeat, durationBeats })).slice(0, 20);
  const prefix = `${unit.occurrenceId}:canonical-rest:`;
  const base = `${prefix}${digest}`;
  if (base.length > 192) fail('id_exhausted', 'The occurrence ID leaves no room for a safe canonical rest ID.');
  for (let collision = 0; collision < 1_000; collision += 1) {
    const id = collision === 0 ? base : `${base}-${collision}`;
    if (id.length > 192) break;
    if (SAFE_ID.test(id) && !reserved.has(id)) {
      reserved.add(id);
      return id;
    }
  }
  fail('id_exhausted', 'A unique canonical rest ID could not be generated safely.');
}

function validatedUnit(value, planDocument) {
  if (!isRecord(value)) fail('invalid_unit', 'A composition unit object is required.');
  if (Object.hasOwn(value, 'patterns')) {
    fail('unexpanded_patterns', 'Expand every authored pattern before normalizing interior silences.');
  }
  const occurrenceId = safeId(value.occurrenceId, 'unit.occurrenceId');
  if (!Array.isArray(value.voices) || !value.voices.length || value.voices.length > 128) {
    fail('invalid_unit', 'The unit must retain its declared voices.');
  }
  if (!Array.isArray(value.events) || !value.events.length || value.events.length > MAX_EVENTS) {
    fail('invalid_unit', `The unit must retain 1 through ${MAX_EVENTS} authored events.`);
  }

  const { durationBeats, requiredPartIds } = planContext(planDocument, occurrenceId);
  const voices = new Map();
  for (const [index, raw] of value.voices.entries()) {
    if (!isRecord(raw)) fail('invalid_unit', `voices[${index}] must be an object.`);
    const id = safeId(raw.id, `voices[${index}].id`);
    const partId = safeId(raw.partId, `voices[${index}].partId`);
    if (voices.has(id)) fail('invalid_unit', `Voice ${id} is duplicated.`);
    voices.set(id, { id, partId });
  }

  const events = [];
  const eventIds = new Set();
  for (const [index, raw] of value.events.entries()) {
    if (!isRecord(raw)) fail('invalid_unit', `events[${index}] must be an object.`);
    const id = safeId(raw.id, `events[${index}].id`);
    const partId = safeId(raw.partId, `events[${index}].partId`);
    const voiceId = safeId(raw.voiceId, `events[${index}].voiceId`);
    if (eventIds.has(id)) fail('invalid_unit', `Event ID ${id} is duplicated.`);
    eventIds.add(id);
    const voice = voices.get(voiceId);
    if (!voice || voice.partId !== partId) fail('invalid_unit', `Event ${id} does not identify one declared voice in its Plan part.`);
    const startBeat = rational(raw.startBeat, `events[${index}].startBeat`);
    const duration = rational(raw.durationBeats, `events[${index}].durationBeats`, { positive: true });
    const endBeat = add(startBeat, duration);
    if (compare(endBeat, durationBeats) > 0) fail('invalid_unit', `Event ${id} extends beyond its approved occurrence.`);
    events.push({ id, partId, voiceId, startBeat, durationBeats: duration, endBeat, source: raw });
  }
  return { value, occurrenceId, durationBeats, requiredPartIds, voices, events };
}

function findInteriorGaps(partId, partEvents, occurrenceDuration) {
  if (!partEvents.length) fail('unbracketed_gap', `Required part ${partId} has no events to bracket its missing coverage.`);
  const ordered = [...partEvents].sort((left, right) =>
    compare(left.startBeat, right.startBeat)
      || compare(left.endBeat, right.endBeat)
      || left.id.localeCompare(right.id));
  let coveredUntil = { n: 0, d: 1 };
  const gaps = [];

  for (const event of ordered) {
    if (compare(event.startBeat, coveredUntil) > 0) {
      const startBeat = coveredUntil;
      const endBeat = event.startBeat;
      if (compare(startBeat, { n: 0, d: 1 }) <= 0 || compare(endBeat, occurrenceDuration) >= 0) {
        fail('unbracketed_gap', `Required part ${partId} has a leading or trailing uncovered span; only interior silences can be normalized.`);
      }
      const left = ordered.filter(candidate => compare(candidate.endBeat, startBeat) === 0);
      const right = ordered.filter(candidate => compare(candidate.startBeat, endBeat) === 0);
      const pairs = [];
      for (const before of left) {
        for (const after of right) {
          if (before.voiceId === after.voiceId) pairs.push({ before, after, voiceId: before.voiceId });
        }
      }
      if (pairs.length !== 1) {
        fail('ambiguous_voice', `Required part ${partId} has an uncovered span without one unique same-voice event pair.`);
      }
      gaps.push({ partId, voiceId: pairs[0].voiceId, startBeat, durationBeats: subtract(endBeat, startBeat) });
      if (gaps.length > MAX_INSERTED_RESTS) fail('too_many_gaps', `The unit exceeds the ${MAX_INSERTED_RESTS}-rest normalization limit.`);
    }
    if (compare(event.endBeat, coveredUntil) > 0) coveredUntil = event.endBeat;
  }

  if (compare(coveredUntil, occurrenceDuration) < 0) {
    fail('unbracketed_gap', `Required part ${partId} has a trailing uncovered span; only interior silences can be normalized.`);
  }
  return gaps;
}

/**
 * Add explicit rest records for only those required-part coverage gaps that are
 * bounded by one unique pair of adjacent authored events in the same existing
 * voice. The input and its original events are never mutated or rewritten.
 */
export function normalizeInteriorGapsToExplicitRests({ unit, planDocument } = {}) {
  const context = validatedUnit(unit, planDocument);
  const reserved = collectReservedStrings(unit);
  const insertedRests = [];

  for (const partId of context.requiredPartIds) {
    const gaps = findInteriorGaps(
      partId,
      context.events.filter(event => event.partId === partId),
      context.durationBeats
    );
    for (const gap of gaps) {
      if (insertedRests.length >= MAX_INSERTED_RESTS) {
        fail('too_many_gaps', `The unit exceeds the ${MAX_INSERTED_RESTS}-rest normalization limit.`);
      }
      const rest = {
        id: makeRestId({ ...gap, unit, reserved }),
        partId: gap.partId,
        voiceId: gap.voiceId,
        startBeat: gap.startBeat,
        durationBeats: gap.durationBeats,
        kind: 'rest'
      };
      insertedRests.push(rest);
    }
  }
  if (context.events.length + insertedRests.length > MAX_EVENTS) {
    fail('too_many_events', `Canonicalization would exceed the ${MAX_EVENTS}-event unit limit.`);
  }

  const rawUnitSha256 = sha256Hex(stableJson(unit));
  if (!insertedRests.length) {
    return {
      unit,
      audit: {
        version: COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION,
        changed: false,
        rawUnitSha256,
        canonicalUnitSha256: rawUnitSha256,
        insertedRests: []
      }
    };
  }

  const canonicalUnit = { ...unit, events: [...unit.events, ...insertedRests] };
  return {
    unit: canonicalUnit,
    audit: {
      version: COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION,
      changed: true,
      rawUnitSha256,
      canonicalUnitSha256: sha256Hex(stableJson(canonicalUnit)),
      insertedRests: insertedRests.map(({ id, partId, voiceId, startBeat, durationBeats }) => ({
        id, partId, voiceId, startBeat, durationBeats
      }))
    }
  };
}
