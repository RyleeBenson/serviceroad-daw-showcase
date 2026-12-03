import { HttpError, sha256Hex, stableJson } from './domain.mjs';

const MAX_EVENT_ID_LENGTH = 192;
const MAX_EVENTS = 100_000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(code, message, status = 409) {
  throw new HttpError(status, code, message);
}

function collectIds(value, ids = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, ids);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'id' && typeof item === 'string') ids.add(item);
      collectIds(item, ids);
    }
  }
  return ids;
}

function collectEventReferences(value, refs = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectEventReferences(item, refs));
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'eventId' && typeof item === 'string') refs.push(item);
      if (key === 'eventIds' && Array.isArray(item)) {
        for (const eventId of item) if (typeof eventId === 'string') refs.push(eventId);
      }
      collectEventReferences(item, refs);
    }
  }
  return refs;
}

function namespacedId(originalId, eventIndex, reservedIds) {
  for (let collision = 0; collision < 1_000_000; collision += 1) {
    const suffix = `:identity_fix_${eventIndex}${collision ? `_${collision}` : ''}`;
    const prefixLength = MAX_EVENT_ID_LENGTH - suffix.length;
    if (prefixLength < 1) fail('composition_event_identity_exhausted', 'A unique event identity cannot fit the supported ID length.');
    const candidate = `${originalId.slice(0, prefixLength)}${suffix}`;
    if (SAFE_ID.test(candidate) && !reservedIds.has(candidate)) {
      reservedIds.add(candidate);
      return candidate;
    }
  }
  fail('composition_event_identity_exhausted', 'A unique event identity could not be generated without colliding with existing IDs.');
}

/**
 * Preserve every event while giving later events with a reused ID a deterministic,
 * occurrence-local identity. The input is expected to be pattern-expanded.
 */
export function compileCompositionEventIdentities({ unit, planDocument = null, priorUnits = [] } = {}) {
  if (!isRecord(unit) || !Array.isArray(unit.events) || unit.events.length > MAX_EVENTS) {
    fail('invalid_composition_event_identity', 'An expanded composition unit with a bounded events array is required.', 400);
  }
  if (!Array.isArray(priorUnits) || (planDocument !== null && !isRecord(planDocument))) {
    fail('invalid_composition_event_identity', 'Prior units and Plan context must use their saved object shapes.', 400);
  }

  const positionsById = new Map();
  for (let index = 0; index < unit.events.length; index += 1) {
    const event = unit.events[index];
    if (!isRecord(event) || typeof event.id !== 'string' || !SAFE_ID.test(event.id)) {
      fail('invalid_composition_event_identity', `Event ${index} needs a safe ID of at most ${MAX_EVENT_ID_LENGTH} characters.`, 400);
    }
    const positions = positionsById.get(event.id) || [];
    positions.push(index);
    positionsById.set(event.id, positions);
  }

  const duplicates = [...positionsById].filter(([, indices]) => indices.length > 1);
  const originalSha256 = sha256Hex(stableJson(unit));
  if (duplicates.length === 0) {
    return {
      unit,
      audit: { originalSha256, resultSha256: originalSha256, changed: false, renames: [] }
    };
  }

  const entryId = typeof unit.occurrenceId === 'string' ? `${unit.occurrenceId}:entry` : null;
  if (duplicates.some(([eventId]) => eventId === entryId)) {
    fail('composition_entry_identity_duplicate', 'The required occurrence entry event ID is duplicated and cannot be automatically renamed.');
  }

  const duplicateIds = new Set(duplicates.map(([eventId]) => eventId));
  const references = [unit, ...priorUnits, ...(planDocument ? [planDocument] : [])]
    .flatMap(value => collectEventReferences(value));
  const referencedIds = new Set(references);
  const ambiguousReferences = [...duplicateIds].filter(eventId => referencedIds.has(eventId));
  if (ambiguousReferences.length) {
    fail(
      'composition_event_identity_ambiguous',
      `Duplicate event IDs are referenced by saved music or the Plan and cannot be renamed safely: ${ambiguousReferences.join(', ')}.`
    );
  }

  const reservedIds = collectIds([unit, ...priorUnits, ...(planDocument ? [planDocument] : [])]);
  const result = structuredClone(unit);
  const seen = new Set();
  const renames = [];
  for (let index = 0; index < result.events.length; index += 1) {
    const event = result.events[index];
    if (!duplicateIds.has(event.id)) continue;
    if (!seen.has(event.id)) {
      seen.add(event.id);
      continue;
    }
    const originalId = event.id;
    const resultId = namespacedId(originalId, index, reservedIds);
    event.id = resultId;
    renames.push({ index, originalId, resultId });
  }

  return {
    unit: result,
    audit: {
      originalSha256,
      resultSha256: sha256Hex(stableJson(result)),
      changed: renames.length > 0,
      renames
    }
  };
}
