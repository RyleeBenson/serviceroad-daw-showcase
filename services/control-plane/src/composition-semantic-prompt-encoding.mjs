import { decodeCompositionEventTable } from './composition-event-table.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const COMPOSITION_SEMANTIC_PROMPT_ENCODING_VERSION = 2;

const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));

function invalid(message) {
  throw new HttpError(409, 'composition_semantic_prompt_invalid', message);
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be an object.`);
  return value;
}

function sha(value, label) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid(`${label} must be a SHA-256 digest.`);
  return value;
}

function gcd(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

function rational(value, label) {
  if (!value || !Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d) || value.d < 1) {
    invalid(`${label} must be an exact rational beat.`);
  }
  const n = BigInt(value.n), d = BigInt(value.d), divisor = gcd(n, d);
  return { n: Number(n / divisor), d: Number(d / divisor) };
}

function addBeats(left, right, label) {
  const a = rational(left, `${label}.left`), b = rational(right, `${label}.right`);
  const n = BigInt(a.n) * BigInt(b.d) + BigInt(b.n) * BigInt(a.d);
  const d = BigInt(a.d) * BigInt(b.d), divisor = gcd(n, d);
  const result = { n: Number(n / divisor), d: Number(d / divisor) };
  if (!Number.isSafeInteger(result.n) || !Number.isSafeInteger(result.d)) invalid(`${label} exceeds exact rational range.`);
  return result;
}

function subtractBeats(left, right, label) {
  return addBeats(left, { n: -right.n, d: right.d }, label);
}

function scoreEventsFor(input) {
  const wholeScore = object(input.wholeScore, 'wholeScore');
  const encoding = object(input.wholeScoreEncoding, 'wholeScoreEncoding');
  let events, source;
  try {
    if (wholeScore.eventTable) {
      events = decodeCompositionEventTable(wholeScore.eventTable);
      source = 'wholeScore.eventTable';
    } else if (Array.isArray(wholeScore.events)) {
      events = clone(wholeScore.events);
      source = 'wholeScore.events';
    } else invalid('wholeScore must retain its complete event table or event array.');
  } catch (error) {
    if (error?.code === 'composition_semantic_prompt_invalid') throw error;
    invalid(`The complete wholeScore event encoding is invalid: ${error.message}`);
  }
  if (!Array.isArray(events) || !events.length || encoding.eventCount !== events.length
    || encoding.eventsSha256 !== hash(events)) {
    invalid('wholeScoreEncoding does not authenticate the complete saved score events.');
  }
  const ids = new Map();
  const byOccurrence = new Map();
  for (const [index, event] of events.entries()) {
    if (!event || typeof event.id !== 'string' || !event.id || typeof event.occurrenceId !== 'string') {
      invalid(`wholeScore event ${index} is missing its stable ID or occurrence ID.`);
    }
    if (ids.has(event.id)) invalid(`wholeScore contains duplicate event ID ${event.id}.`);
    ids.set(event.id, index);
    const group = byOccurrence.get(event.occurrenceId) ?? [];
    group.push(index);
    byOccurrence.set(event.occurrenceId, group);
  }
  return { events, source, ids, byOccurrence };
}

function occurrenceIndex(input) {
  const plan = input.approvedPlan?.musicalPlan ?? input.approvedPlan;
  const score = input.wholeScore;
  if (!Array.isArray(plan?.occurrences) || !Array.isArray(score?.occurrences)) {
    invalid('The complete approved Plan and whole score must retain their ordered occurrences.');
  }
  const planById = new Map(), scoreById = new Map();
  for (const [label, source, target] of [
    ['approved Plan', plan.occurrences, planById],
    ['whole score', score.occurrences, scoreById]
  ]) {
    for (const occurrence of source) {
      if (!occurrence || typeof occurrence.id !== 'string' || target.has(occurrence.id)) {
        invalid(`${label} has an invalid or duplicate occurrence ID.`);
      }
      target.set(occurrence.id, occurrence);
    }
  }
  return { planById, scoreById };
}

function localEventFromScore(event, offset, label) {
  const local = clone(event);
  local.startBeat = subtractBeats(event.startBeat, offset, `${label}.startBeat`);
  return local;
}

function compactTargetUnit(unitValue, { label, expectedOccurrenceId, expectedSha, input, eventSource, scoreEvents, occurrenceMaps }) {
  if (unitValue == null) return unitValue;
  const unit = object(unitValue, `target.${label}`);
  if (!Array.isArray(unit.events) || !unit.events.length) invalid(`target.${label}.events must contain its complete authored event sequence.`);
  if (unit.occurrenceId !== expectedOccurrenceId) invalid(`target.${label} does not match its approved neighboring occurrence identity.`);
  if (unit.runId !== input.run?.id || unit.planRevisionId !== input.run?.baseRevisionId || unit.planSha256 !== input.planSha256) {
    invalid(`target.${label} has a different run or approved Plan identity.`);
  }
  const unitSha256 = hash(unit);
  if (expectedSha !== undefined && sha(expectedSha, `target.${label} SHA`) !== unitSha256) {
    invalid(`target.${label} does not match its exact saved unit SHA.`);
  }
  const planOccurrence = occurrenceMaps.planById.get(expectedOccurrenceId);
  const scoreOccurrence = occurrenceMaps.scoreById.get(expectedOccurrenceId);
  if (!planOccurrence || !scoreOccurrence || stableJson(planOccurrence.startBeat) !== stableJson(scoreOccurrence.startBeat)
    || stableJson(planOccurrence.durationBeats) !== stableJson(scoreOccurrence.durationBeats)) {
    invalid(`target.${label} does not match the approved Plan and complete-score occurrence timing.`);
  }
  const offset = rational(scoreOccurrence.startBeat, `wholeScore.occurrences.${expectedOccurrenceId}.startBeat`);
  const scoreIndices = scoreEvents.byOccurrence.get(expectedOccurrenceId) ?? [];
  if (scoreIndices.length !== unit.events.length) invalid(`target.${label} does not cover the complete saved event set for ${expectedOccurrenceId}.`);

  const localIds = new Set();
  const eventIndices = unit.events.map((event, eventIndex) => {
    if (!event || typeof event.id !== 'string' || localIds.has(event.id)) invalid(`target.${label}.events has an invalid or duplicate event ID.`);
    localIds.add(event.id);
    const scoreIndex = scoreEvents.ids.get(event.id);
    if (scoreIndex === undefined || !scoreIndices.includes(scoreIndex)) invalid(`target.${label} event ${event.id} is absent from its complete-score occurrence.`);
    const scoreEvent = scoreEvents.events[scoreIndex];
    const reconstructed = localEventFromScore(scoreEvent, offset, `target.${label}.events[${eventIndex}]`);
    if (stableJson(reconstructed) !== stableJson(event)) invalid(`target.${label} event ${event.id} differs from the complete saved score.`);
    return scoreIndex;
  });
  if (localIds.size !== scoreIndices.length || scoreIndices.some(index => !localIds.has(scoreEvents.events[index].id))) {
    invalid(`target.${label} omits or adds authored events for ${expectedOccurrenceId}.`);
  }

  const compact = clone(unit);
  delete compact.events;
  compact.eventsRef = {
    source: scoreEvents.source,
    occurrenceId: expectedOccurrenceId,
    occurrenceOffset: { startBeat: offset },
    eventCount: eventIndices.length,
    eventIndices,
    unitEventsSha256: hash(unit.events),
    unitSha256
  };
  return compact;
}

function compactPassingCitations(conformance, scoreEvents) {
  if (!conformance || typeof conformance !== 'object') return;
  const assessments = conformance.assessment?.requirementAssessments;
  if (!Array.isArray(assessments)) invalid('wholePlanConformance must retain its complete requirement assessments.');
  conformance.assessment.requirementAssessments = assessments.map((assessment, rowIndex) => {
    if (assessment?.status !== 'pass') return assessment;
    if (!Array.isArray(assessment.eventIds)) invalid(`Passing conformance row ${rowIndex} is missing its exact event citations.`);
    const eventIndices = assessment.eventIds.map(eventId => {
      const index = scoreEvents.ids.get(eventId);
      if (index === undefined) invalid(`Passing conformance citation ${eventId} is absent from the saved score.`);
      return index;
    });
    const compact = { ...assessment };
    delete compact.eventIds;
    compact.eventIdsRef = {
      source: scoreEvents.source,
      eventIndices,
      eventIdsSha256: hash(assessment.eventIds)
    };
    return compact;
  });
}

function compactEstablishedMotifPlacements(motifVocabulary, wholeScore, occurrenceMaps) {
  if (!motifVocabulary || typeof motifVocabulary !== 'object' || !Array.isArray(motifVocabulary.establishedPlacements)) return;
  if (!Array.isArray(wholeScore.motifPlacements)) return;
  motifVocabulary.establishedPlacements = motifVocabulary.establishedPlacements.map(placement => {
    const offset = occurrenceMaps.scoreById.get(placement?.occurrenceId)?.startBeat;
    if (!offset) return placement;
    const matches = [];
    wholeScore.motifPlacements.forEach((scorePlacement, index) => {
      if (scorePlacement?.motifId !== placement?.motifId || scorePlacement?.occurrenceId !== placement?.occurrenceId) return;
      try {
        const local = clone(scorePlacement);
        local.startBeat = subtractBeats(scorePlacement.startBeat, offset, `wholeScore.motifPlacements[${index}].startBeat`);
        if (stableJson(local) === stableJson(placement)) matches.push(index);
      } catch {
        // An unrelated malformed placement is not a source for this pointer.
      }
    });
    if (matches.length !== 1) return placement;
    const index = matches[0];
    return {
      motifPlacementRef: {
        source: 'wholeScore.motifPlacements',
        index,
        motifId: placement.motifId,
        occurrenceId: placement.occurrenceId,
        occurrenceOffset: { startBeat: rational(offset, `wholeScore.occurrences.${placement.occurrenceId}.startBeat`) },
        placementSha256: hash(placement)
      }
    };
  });
}

/**
 * Deterministically removes duplicate score-event bodies from a future semantic
 * repair prompt while keeping exact references to their complete score source.
 * The input and its immutable source hashes are never modified.
 */
export function encodeCompositionSemanticRepairPrompt(inputValue) {
  const input = object(inputValue, 'semantic repair input');
  if (input.promptEncodingVersion === COMPOSITION_SEMANTIC_PROMPT_ENCODING_VERSION) {
    invalid('A v2 semantic repair input must be validated or reused by its version-aware caller, not re-encoded.');
  }
  if (input.promptEncodingVersion !== undefined && input.promptEncodingVersion !== 1) {
    invalid('The semantic repair prompt encoding version is unsupported.');
  }
  const encoded = clone(input);
  const scoreEvents = scoreEventsFor(input);
  const occurrenceMaps = occurrenceIndex(input);
  const target = object(encoded.target, 'target');
  const originalTarget = object(input.target, 'target');
  const targetOccurrenceId = originalTarget.occurrenceId ?? originalTarget.occurrence?.id;
  if (typeof targetOccurrenceId !== 'string' || targetOccurrenceId !== originalTarget.occurrence?.id) {
    invalid('The target occurrence ID does not match its complete Plan occurrence.');
  }
  target.baselineUnit = compactTargetUnit(originalTarget.baselineUnit, {
    label: 'baselineUnit', expectedOccurrenceId: targetOccurrenceId, expectedSha: originalTarget.baselineUnitSha256,
    input, eventSource: scoreEvents.source, scoreEvents, occurrenceMaps
  });
  for (const [key, occurrenceKey, unitLabel] of [
    ['previousUnit', 'previousOccurrence', 'previousUnit'],
    ['nextUnit', 'nextOccurrence', 'nextUnit']
  ]) {
    const unit = originalTarget[key];
    if (!unit) {
      target[key] = unit == null ? unit : clone(unit);
      continue;
    }
    const expectedOccurrenceId = originalTarget[occurrenceKey]?.id;
    if (typeof expectedOccurrenceId !== 'string') invalid(`target.${occurrenceKey} is missing its exact neighboring occurrence identity.`);
    target[key] = compactTargetUnit(unit, {
      label: unitLabel, expectedOccurrenceId, input, eventSource: scoreEvents.source, scoreEvents, occurrenceMaps
    });
  }

  compactPassingCitations(encoded.wholePlanConformance, scoreEvents);
  compactEstablishedMotifPlacements(encoded.motifVocabulary, encoded.wholeScore, occurrenceMaps);
  encoded.promptEncodingVersion = COMPOSITION_SEMANTIC_PROMPT_ENCODING_VERSION;
  return encoded;
}
