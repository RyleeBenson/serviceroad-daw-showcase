import { decodeCompositionEventTable } from './composition-event-table.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const APPROVED_PLAN_PROMPT_ENCODING_VERSION = 1;
export const APPROVED_PLAN_PROMPT_ENCODING_VERSION_EVENT_RECORDS = 2;

const MARKER = '$serviceRoadApprovedPlanScoreRef';
const KIND = 'service-road-approved-plan-score-reference';
const MAX_EVENT_RECORDS = 100_000;
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const SHA256 = /^[a-f0-9]{64}$/;

function invalid(message) {
  throw new HttpError(409, 'approved_plan_prompt_encoding_invalid', message);
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be an object.`);
  return value;
}

function assertSha(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) invalid(`${label} must be a SHA-256 digest.`);
  return value;
}

function pathsContainingMarker(value, path = [], found = []) {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => pathsContainingMarker(item, [...path, index], found));
    return found;
  }
  if (Object.hasOwn(value, MARKER)) found.push(path);
  for (const [key, item] of Object.entries(value)) pathsContainingMarker(item, [...path, key], found);
  return found;
}

function scoreEvents({ score, eventEncoding }) {
  object(score, 'score');
  object(eventEncoding, 'eventEncoding');
  let events, encoding;
  try {
    if (score.eventTable) {
      if (score.events !== undefined) invalid('A score cannot contain both a packed event table and a second event array.');
      events = decodeCompositionEventTable(score.eventTable);
      encoding = 'exact_event_table_v1';
    } else if (Array.isArray(score.events)) {
      events = clone(score.events);
      encoding = 'raw_events';
    } else invalid('The complete score must retain its event table or full event array.');
  } catch (error) {
    if (error?.code === 'approved_plan_prompt_encoding_invalid') throw error;
    invalid(`The score event encoding is invalid: ${error.message}`);
  }
  if (eventEncoding.encoding !== encoding || eventEncoding.eventCount !== events.length
    || eventEncoding.eventsSha256 !== hash(events)) {
    invalid('eventEncoding does not authenticate the complete score event sequence.');
  }
  return events;
}

function makeReference(replacement, scoreSha256, encodingVersion, records = null) {
  const reference = {
    kind: KIND,
    version: encodingVersion,
    path: clone(replacement.path),
    sourceProperty: replacement.sourceProperty,
    decode: replacement.decode,
    scoreSha256,
    valueSha256: replacement.valueSha256
  };
  if (replacement.decode === 'score_event_records_v2') reference.records = clone(records);
  return { [MARKER]: reference };
}

function encodeEventRecordsV2(originalEvents, scoreEvents) {
  if (originalEvents.length > MAX_EVENT_RECORDS) invalid(`The approved Plan event list exceeds the ${MAX_EVENT_RECORDS} record limit.`);
  const availableIndexes = new Map();
  scoreEvents.forEach((event, index) => {
    const key = stableJson(event);
    const indexes = availableIndexes.get(key) ?? [];
    indexes.push(index);
    availableIndexes.set(key, indexes);
  });
  return originalEvents.map(event => {
    const indexes = availableIndexes.get(stableJson(event));
    const scoreIndex = indexes?.shift();
    return scoreIndex === undefined ? { inline: clone(event) } : { ref: scoreIndex };
  });
}

function sourceForCompositionProperty({ field, score, events, eventEncoding }) {
  if (field === 'events') {
    if (score.eventTable) return { sourceProperty: 'eventTable', decode: 'exact_event_table_v1', value: events };
    if (Array.isArray(score.events)) return { sourceProperty: 'events', decode: 'identity', value: score.events };
    return null;
  }
  if (!Object.hasOwn(score, field)) return null;
  return { sourceProperty: field, decode: 'identity', value: score[field] };
}

function resolveSource({ replacement, score, eventEncoding, events, records = null, encodingVersion }) {
  if (replacement.decode === 'score_event_records_v2') {
    if (encodingVersion !== APPROVED_PLAN_PROMPT_ENCODING_VERSION_EVENT_RECORDS
      || replacement.path[0] !== 'composition' || replacement.path[1] !== 'events'
      || replacement.sourceProperty !== 'events' || !Array.isArray(records) || records.length > MAX_EVENT_RECORDS) {
      invalid('An event-list reference does not match the authenticated v2 score event source.');
    }
    const usedIndexes = new Set();
    const restored = records.map((record, index) => {
      object(record, `eventRecords[${index}]`);
      const keys = Object.keys(record).sort();
      if (keys.length === 1 && keys[0] === 'ref') {
        if (!Number.isSafeInteger(record.ref) || record.ref < 0 || record.ref >= events.length || usedIndexes.has(record.ref)) {
          invalid(`eventRecords[${index}] has an invalid or reused score event index.`);
        }
        usedIndexes.add(record.ref);
        return clone(events[record.ref]);
      }
      if (keys.length === 1 && keys[0] === 'inline') return clone(record.inline);
      invalid(`eventRecords[${index}] must contain exactly one score reference or one inline source event.`);
    });
    if (hash(restored) !== replacement.valueSha256) invalid('The reconstructed event list does not match its original SHA-256.');
    return restored;
  }
  if (replacement.decode === 'exact_event_table_v1') {
    if (replacement.path[1] !== 'events' || replacement.sourceProperty !== 'eventTable'
      || !score.eventTable || eventEncoding.encoding !== 'exact_event_table_v1') {
      invalid('The event-array reference does not match the authenticated event-table source.');
    }
    return events;
  }
  if (replacement.decode !== 'identity' || replacement.sourceProperty !== replacement.path[1]
    || !Object.hasOwn(score, replacement.sourceProperty)) {
    invalid('A Plan composition field reference does not match its complete-score source property.');
  }
  return score[replacement.sourceProperty];
}

function validateEncoding(encoding) {
  object(encoding, 'approvedPlanEncoding');
  const expectedKeys = [
    'schemaVersion', 'kind', 'originalDocumentSha256', 'originalCompositionSha256',
    'encodedApprovedPlanSha256', 'scoreSha256', 'eventEncodingSha256', 'replacements'
  ].sort();
  const expectedVersion = encoding.schemaVersion;
  const expectedKind = expectedVersion === APPROVED_PLAN_PROMPT_ENCODING_VERSION
    ? 'approved_plan_score_references_v1'
    : expectedVersion === APPROVED_PLAN_PROMPT_ENCODING_VERSION_EVENT_RECORDS
      ? 'approved_plan_score_references_v2'
      : null;
  if (stableJson(Object.keys(encoding).sort()) !== stableJson(expectedKeys)
    || !expectedKind
    || encoding.kind !== expectedKind
    || !Array.isArray(encoding.replacements)) {
    invalid('approvedPlanEncoding has an unsupported shape or version.');
  }
  assertSha(encoding.originalDocumentSha256, 'approvedPlanEncoding.originalDocumentSha256');
  assertSha(encoding.encodedApprovedPlanSha256, 'approvedPlanEncoding.encodedApprovedPlanSha256');
  assertSha(encoding.scoreSha256, 'approvedPlanEncoding.scoreSha256');
  assertSha(encoding.eventEncodingSha256, 'approvedPlanEncoding.eventEncodingSha256');
  if (encoding.originalCompositionSha256 !== null) assertSha(encoding.originalCompositionSha256, 'approvedPlanEncoding.originalCompositionSha256');
}

/** Replace duplicate score fields with typed references; v2 also shares matching events one at a time. */
export function encodeApprovedPlanPrompt({ planDocument, score, eventEncoding, encodingVersion = APPROVED_PLAN_PROMPT_ENCODING_VERSION } = {}) {
  object(planDocument, 'planDocument');
  object(score, 'score');
  object(eventEncoding, 'eventEncoding');
  if (![APPROVED_PLAN_PROMPT_ENCODING_VERSION, APPROVED_PLAN_PROMPT_ENCODING_VERSION_EVENT_RECORDS].includes(encodingVersion)) {
    invalid('The approved Plan prompt encoding version is unsupported.');
  }
  if (pathsContainingMarker(planDocument).length) invalid('The source Plan uses a reserved typed-reference marker.');

  const events = scoreEvents({ score, eventEncoding });
  const scoreSha256 = hash(score);
  const eventEncodingSha256 = hash(eventEncoding);
  const approvedPlan = clone(planDocument);
  const replacements = [];
  const composition = planDocument.composition;
  if (composition !== undefined) {
    object(composition, 'planDocument.composition');
    const compactComposition = approvedPlan.composition;
    for (const field of Object.keys(composition)) {
      const source = sourceForCompositionProperty({ field, score, events, eventEncoding });
      const isExactMatch = source && stableJson(source.value) === stableJson(composition[field]);
      const isV2EventList = encodingVersion === APPROVED_PLAN_PROMPT_ENCODING_VERSION_EVENT_RECORDS
        && field === 'events' && Array.isArray(composition.events);
      if (!isExactMatch && !isV2EventList) continue;
      const replacement = isExactMatch
        ? {
          path: ['composition', field],
          sourceProperty: source.sourceProperty,
          decode: source.decode,
          valueSha256: hash(composition[field])
        }
        : {
          path: ['composition', 'events'],
          sourceProperty: 'events',
          decode: 'score_event_records_v2',
          valueSha256: hash(composition.events)
        };
      const records = replacement.decode === 'score_event_records_v2'
        ? encodeEventRecordsV2(composition.events, events)
        : null;
      Object.defineProperty(compactComposition, field, {
        value: makeReference(replacement, scoreSha256, encodingVersion, records), enumerable: true, configurable: true, writable: true
      });
      replacements.push(replacement);
    }
  }

  const approvedPlanEncoding = {
    schemaVersion: encodingVersion,
    kind: encodingVersion === APPROVED_PLAN_PROMPT_ENCODING_VERSION
      ? 'approved_plan_score_references_v1' : 'approved_plan_score_references_v2',
    originalDocumentSha256: hash(planDocument),
    originalCompositionSha256: composition === undefined ? null : hash(composition),
    encodedApprovedPlanSha256: hash(approvedPlan),
    scoreSha256,
    eventEncodingSha256,
    replacements
  };
  return { approvedPlan, approvedPlanEncoding };
}

/** Reconstruct and authenticate the exact original approved Plan document. */
export function decodeApprovedPlanPrompt({ approvedPlan, approvedPlanEncoding, score, eventEncoding } = {}) {
  object(approvedPlan, 'approvedPlan');
  object(score, 'score');
  object(eventEncoding, 'eventEncoding');
  validateEncoding(approvedPlanEncoding);
  if (hash(approvedPlan) !== approvedPlanEncoding.encodedApprovedPlanSha256
    || hash(score) !== approvedPlanEncoding.scoreSha256
    || hash(eventEncoding) !== approvedPlanEncoding.eventEncodingSha256) {
    invalid('The encoded Plan, full score, or event encoding changed after prompt preparation.');
  }
  const events = scoreEvents({ score, eventEncoding });
  const markerPaths = pathsContainingMarker(approvedPlan);
  const replacements = approvedPlanEncoding.replacements;
  const replacementPaths = new Set();
  for (const replacement of replacements) {
    object(replacement, 'approvedPlanEncoding.replacement');
    if (stableJson(Object.keys(replacement).sort()) !== stableJson(['path', 'sourceProperty', 'decode', 'valueSha256'].sort())
      || !Array.isArray(replacement.path) || replacement.path.length !== 2
      || replacement.path[0] !== 'composition' || typeof replacement.path[1] !== 'string') {
      invalid('A Plan composition field reference has an invalid path or shape.');
    }
    assertSha(replacement.valueSha256, 'approvedPlanEncoding.replacement.valueSha256');
    const pathKey = stableJson(replacement.path);
    if (replacementPaths.has(pathKey)) invalid('approvedPlanEncoding contains duplicate replacement paths.');
    replacementPaths.add(pathKey);
    const actual = Object.hasOwn(approvedPlan.composition ?? {}, replacement.path[1])
      ? approvedPlan.composition[replacement.path[1]] : undefined;
    const records = replacement.decode === 'score_event_records_v2' ? actual?.[MARKER]?.records : null;
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)
      || (replacement.decode === 'score_event_records_v2' && !Array.isArray(records))
      || stableJson(actual) !== stableJson(makeReference(replacement, approvedPlanEncoding.scoreSha256, approvedPlanEncoding.schemaVersion, records))) {
      invalid(`The typed reference at ${pathKey} is missing or changed.`);
    }
  }
  if (markerPaths.length !== replacements.length
    || markerPaths.some(markerPath => !replacementPaths.has(stableJson(markerPath)))) {
    invalid('The encoded Plan contains an unlisted or misplaced typed reference.');
  }

  const original = clone(approvedPlan);
  for (const replacement of replacements) {
    const records = replacement.decode === 'score_event_records_v2'
      ? original.composition?.events?.[MARKER]?.records : null;
    const value = resolveSource({ replacement, score, eventEncoding, events, records, encodingVersion: approvedPlanEncoding.schemaVersion });
    if (hash(value) !== replacement.valueSha256) invalid(`The complete score source for ${stableJson(replacement.path)} does not match its original Plan value.`);
    Object.defineProperty(original.composition, replacement.path[1], {
      value: clone(value), enumerable: true, configurable: true, writable: true
    });
  }
  if (hash(original) !== approvedPlanEncoding.originalDocumentSha256) {
    invalid('The reconstructed approved Plan does not match its original full-document SHA.');
  }
  const compositionSha256 = original.composition === undefined ? null : hash(original.composition);
  if (compositionSha256 !== approvedPlanEncoding.originalCompositionSha256) {
    invalid('The reconstructed approved Plan composition does not match its original composition SHA.');
  }
  return original;
}
