import {
  attestCompositionPlanConformanceSource,
  buildCompositionPlanConformanceRequest,
  deriveCompositionPlanConformanceRequirements,
  validateCompositionPlanConformanceAssessment
} from './composition-plan-conformance.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const COMPOSITION_PLAN_CONFORMANCE_CITATION_REPAIR_VERSION = 1;
export const COMPOSITION_PLAN_CONFORMANCE_CITATION_REPAIR_PROMPT_VERSION = 2;

const DEPLOYMENT = 'serviceroad-coproducer-luna';
const OUTPUT_TOKENS = 128000;
const HEX_SHA256 = /^[a-f0-9]{64}$/;
const hash = value => sha256Hex(stableJson(value));

function invalid(code, message, status = 400) {
  throw new HttpError(status, code, message);
}

function clone(value) { return structuredClone(value); }

function safeBeat(value) {
  return value && Number.isSafeInteger(value.n) && Number.isSafeInteger(value.d) && value.d > 0
    ? { n: BigInt(value.n), d: BigInt(value.d) }
    : null;
}

function compareBeat(left, right) {
  const a = safeBeat(left), b = safeBeat(right);
  if (!a || !b) return null;
  const x = a.n * b.d, y = b.n * a.d;
  return x < y ? -1 : x > y ? 1 : 0;
}

function addBeat(left, right) {
  const a = safeBeat(left), b = safeBeat(right);
  if (!a || !b) return null;
  const numerator = a.n * b.d + b.n * a.d;
  const denominator = a.d * b.d;
  const gcd = (x, y) => {
    x = x < 0n ? -x : x;
    y = y < 0n ? -y : y;
    while (y) [x, y] = [y, x % y];
    return x || 1n;
  };
  const divisor = gcd(numerator, denominator);
  const n = numerator / divisor, d = denominator / divisor;
  if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER)
    || d < 1n || d > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { n: Number(n), d: Number(d) };
}

function eventEnd(event) {
  return addBeat(event?.startBeat, event?.durationBeats);
}

function eventScope(requirement, composition) {
  const occurrences = new Set(requirement.occurrenceIds ?? []);
  return composition.events.filter(event => {
    if (requirement.partId && event.partId !== requirement.partId) return false;
    if (requirement.kind !== 'part_role' && occurrences.size && !occurrences.has(event.occurrenceId)) return false;
    return true;
  });
}

function setProbeStatus(value) {
  value.status = value.requirementAssessments.every(item => item.status === 'pass') && value.issues.length === 0
    ? 'pass'
    : 'review_required';
  return value;
}

function validationError(value, request, composition) {
  try {
    validateCompositionPlanConformanceAssessment({ request, value, composition });
    return null;
  } catch (error) {
    return error;
  }
}

function expectedOverallStatus(value) {
  return value.requirementAssessments.every(item => item?.status === 'pass') && value.issues.length === 0
    ? 'pass'
    : 'review_required';
}

function conformanceReport({ request, planDocument, source, assessment, citationRepair, citationSanitization }) {
  const failed = new Set();
  const requirementById = new Map(request.requirements.map(item => [item.requirementId, item]));
  for (const item of assessment.requirementAssessments) {
    if (item.status === 'pass') continue;
    for (const occurrenceId of requirementById.get(item.requirementId)?.occurrenceIds ?? []) failed.add(occurrenceId);
  }
  const plan = planDocument?.musicalPlan ?? planDocument;
  return {
    contractVersion: 1,
    ...(request.promptEncodingVersion>=2?{promptEncodingVersion:request.promptEncodingVersion}:{}),
    status: assessment.status,
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    evidenceSha256: source.evidenceSha256,
    requirements: request.requirements,
    assessment,
    failedOccurrenceIds: plan.occurrences.map(item => item.id).filter(id => failed.has(id)),
    ...(citationSanitization ? { citationSanitization } : {}),
    ...(citationRepair ? { citationRepair } : {})
  };
}

/** Stably deduplicate exact IDs and remove out-of-scope citations; unknown IDs require an already negative source assessment. */
export function sanitizeCompositionPlanConformanceCitations({ request, planDocument, composition, value, evidence } = {}) {
  const source = attestCompositionPlanConformanceSource({ request, planDocument, composition, value, evidence });
  const currentRequest = buildCompositionPlanConformanceRequest({ planDocument, composition,promptEncodingVersion:request?.promptEncodingVersion??1 });
  if (stableJson(request) !== stableJson(currentRequest)) {
    invalid('composition_conformance_stale', 'The original conformance request no longer matches the exact approved Plan and score.', 409);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !['pass', 'review_required'].includes(value.status)
    || !Array.isArray(value.requirementAssessments) || !Array.isArray(value.issues)
    || value.status !== expectedOverallStatus(value)) {
    invalid('composition_conformance_citation_sanitization_invalid', 'The retained assessment shape or overall verdict is invalid.');
  }
  const requirementById = new Map(currentRequest.requirements.map(item => [item.requirementId, item]));
  const eventById = new Map(composition.events.map(event => [event.id, event]));
  const sanitizedAssessment = clone(value);
  const removed = [];
  const deduplicated = [];
  const seenRequirements = new Set();
  for (const assessment of sanitizedAssessment.requirementAssessments) {
    if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)
      || !['pass', 'fail', 'uncertain'].includes(assessment.status)
      || typeof assessment.requirementId !== 'string' || !requirementById.has(assessment.requirementId)
      || !Array.isArray(assessment.eventIds)) {
      invalid('composition_conformance_citation_sanitization_invalid', 'A source assessment row is malformed or names an unknown Plan requirement.');
    }
    if (seenRequirements.has(assessment.requirementId)) {
      invalid('composition_conformance_citation_sanitization_invalid', `Requirement ${assessment.requirementId} is duplicated.`);
    }
    seenRequirements.add(assessment.requirementId);
    const requirement = requirementById.get(assessment.requirementId);
    const originalIds = assessment.eventIds;
    const firstSourceIndexById = new Map();
    const kept = [];
    for (const [sourceIndex, eventId] of originalIds.entries()) {
      if (typeof eventId !== 'string' || !eventId.length || eventId.length > 192) {
        invalid('composition_conformance_citation_sanitization_invalid', `Requirement ${assessment.requirementId} contains a malformed event ID.`);
      }
      if (firstSourceIndexById.has(eventId)) {
        // Positions address this row's original eventIds, even if its first citation is out of scope.
        deduplicated.push({
          requirementId: requirement.requirementId,
          eventId,
          firstSourceIndex: firstSourceIndexById.get(eventId),
          duplicateSourceIndex: sourceIndex
        });
        continue;
      }
      firstSourceIndexById.set(eventId, sourceIndex);
      const event = eventById.get(eventId);
      if (!event && value.status === 'review_required') {
        removed.push({
          requirementId: requirement.requirementId,
          eventId,
          reason: 'score_event_not_found',
          ...(requirement.partId ? { expectedPartId: requirement.partId } : {}),
          occurrenceIds: [...(requirement.occurrenceIds ?? [])],
          actualPartId: null,
          actualOccurrenceId: null
        });
        continue;
      }
      if (!event) {
        invalid('composition_conformance_citation_sanitization_invalid', `Citation ${eventId} is not present in the exact composition score; unknown IDs cannot be sanitized.`);
      }
      let reason = null;
      if (requirement.kind === 'part_role' && event.partId !== requirement.partId) reason = 'event_part_id_mismatch';
      else if (requirement.kind === 'motif_realization' && !(requirement.occurrenceIds ?? []).length) reason = 'motif_has_no_assigned_occurrence';
      else if (requirement.kind !== 'part_role' && requirement.occurrenceIds?.length
        && !requirement.occurrenceIds.includes(event.occurrenceId)) reason = 'event_occurrence_out_of_scope';
      if (reason) {
        removed.push({
          requirementId: requirement.requirementId,
          eventId,
          reason,
          ...(requirement.partId ? { expectedPartId: requirement.partId } : {}),
          occurrenceIds: [...(requirement.occurrenceIds ?? [])],
          actualPartId: event.partId,
          actualOccurrenceId: event.occurrenceId
        });
      } else kept.push(eventId);
    }
    assessment.eventIds = kept;
  }
  if (seenRequirements.size !== requirementById.size) {
    invalid('composition_conformance_citation_sanitization_invalid', 'The source assessment is missing one or more required Plan rows.');
  }

  const structuralProbe = clone(sanitizedAssessment);
  for (const item of structuralProbe.requirementAssessments) item.status = 'fail';
  structuralProbe.status = 'review_required';
  const structuralError = validationError(structuralProbe, currentRequest, composition);
  if (structuralError) {
    invalid('composition_conformance_citation_sanitization_invalid', `The source assessment has a defect beyond out-of-scope citations: ${structuralError.message}`);
  }
  const auditCore = {
    contractVersion: 1,
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    sourceRequestSha256: source.requestSha256,
    sourceEvidenceSha256: source.evidenceSha256,
    sourceOutputTextSha256: source.outputTextSha256,
    sourceAssessmentSha256: source.assessmentSha256,
    sanitizedAssessmentSha256: hash(sanitizedAssessment),
    removed,
    // Do not add an empty field: historical valid audits and their SHA pins must replay unchanged.
    ...(deduplicated.length ? { deduplicated } : {})
  };
  return {
    changed: removed.length > 0 || deduplicated.length > 0,
    assessment: sanitizedAssessment,
    audit: { ...auditCore, auditSha256: hash(auditCore) }
  };
}

function checkedSanitization({ request, planDocument, composition, value, evidence, baseAssessment, sanitization }) {
  if (sanitization == null) {
    if (stableJson(baseAssessment) !== stableJson(value)) {
      invalid('composition_conformance_citation_sanitization_stale', 'A changed base assessment requires its exact citation-sanitization audit.');
    }
    return null;
  }
  const canonical = sanitizeCompositionPlanConformanceCitations({ request, planDocument, composition, value, evidence });
  if (!canonical.changed || stableJson(canonical.audit) !== stableJson(sanitization)
    || stableJson(canonical.assessment) !== stableJson(baseAssessment)) {
    invalid('composition_conformance_citation_sanitization_stale', 'The sanitized assessment or audit does not match the deterministic source-derived citation cleanup.', 409);
  }
  return canonical;
}

/** Build the normal contract-v1 report after deterministic citation deduplication and scope cleanup. */
export function buildCompositionPlanConformanceCitationSanitizationReport({
  request, planDocument, composition, value, evidence, sanitization
} = {}) {
  const source = attestCompositionPlanConformanceSource({ request, planDocument, composition, value, evidence });
  const canonical = checkedSanitization({ request, planDocument, composition, value, evidence, baseAssessment: sanitization?.assessment, sanitization: sanitization?.audit });
  if (!canonical) invalid('composition_conformance_citation_sanitization_invalid', 'A changed citation-sanitization audit is required to build this report.');
  const assessment = validateCompositionPlanConformanceAssessment({ request, value: canonical.assessment, composition });
  return conformanceReport({ request, planDocument, source, assessment, citationSanitization: canonical.audit });
}

function requirementProbe(sourceValue, targetRequirementId) {
  const probe = clone(sourceValue);
  for (const item of probe.requirementAssessments) {
    if (item.requirementId !== targetRequirementId) item.status = 'fail';
  }
  return setProbeStatus(probe);
}

function firstEvent(events, predicate) {
  return events.find(predicate)?.id ?? null;
}

/** Pick only existing events sufficient to satisfy the validator's exact citation rule. */
function minimumQualifyingIds(requirement, assessment, composition) {
  const cited = new Set(assessment.eventIds);
  const scoped = eventScope(requirement, composition);
  const additions = [];
  const append = id => {
    if (typeof id === 'string' && !cited.has(id) && !additions.includes(id)) additions.push(id);
  };

  if (requirement.kind === 'part_role') {
    if (!assessment.eventIds.some(id => composition.events.some(event => event.id === id && event.partId === requirement.partId))) {
      append(firstEvent(scoped, event => event.partId === requirement.partId));
    }
  } else if (requirement.kind === 'occurrence_harmony' || requirement.kind === 'final_tail_intent') {
    const allowed = new Set(requirement.occurrenceIds ?? []);
    if (!assessment.eventIds.some(id => composition.events.some(event => event.id === id && allowed.has(event.occurrenceId)))) {
      append(firstEvent(scoped, event => allowed.has(event.occurrenceId)));
    }
  } else if (requirement.kind === 'occurrence_transition') {
    const from = composition.occurrences.find(item => item.id === requirement.fromOccurrenceId);
    const to = composition.occurrences.find(item => item.id === requirement.toOccurrenceId);
    const fromEnd = from && addBeat(from.startBeat, from.durationBeats);
    const outgoingId = firstEvent(scoped, event => event.occurrenceId === requirement.fromOccurrenceId
      && compareBeat(eventEnd(event), fromEnd) === 0);
    const incomingId = firstEvent(scoped, event => event.occurrenceId === requirement.toOccurrenceId
      && compareBeat(event.startBeat, to?.startBeat) === 0);
    if (!assessment.eventIds.some(id => composition.events.some(event => event.id === id && event.occurrenceId === requirement.fromOccurrenceId
      && compareBeat(eventEnd(event), fromEnd) === 0))) append(outgoingId);
    if (!assessment.eventIds.some(id => composition.events.some(event => event.id === id && event.occurrenceId === requirement.toOccurrenceId
      && compareBeat(event.startBeat, to?.startBeat) === 0))) append(incomingId);
  } else if (requirement.kind === 'motif_realization') {
    for (const occurrenceId of requirement.occurrenceIds) {
      if (!assessment.eventIds.some(id => composition.events.some(event => event.id === id && event.occurrenceId === occurrenceId))) {
        append(firstEvent(scoped, event => event.occurrenceId === occurrenceId));
      }
    }
  } else if (requirement.kind === 'ending_realization') {
    const endingIds = new Set(composition.ending.eventIds);
    if (!assessment.eventIds.some(id => endingIds.has(id) && composition.events.some(event => event.id === id
      && compareBeat(eventEnd(event), composition.durationBeats) === 0))) {
      append(firstEvent(scoped, event => endingIds.has(event.id) && compareBeat(eventEnd(event), composition.durationBeats) === 0));
    }
  }

  return { scoped, additions };
}

function sourceAssessmentGaps({ request, value, composition }) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !['pass', 'review_required'].includes(value.status)
    || !Array.isArray(value.requirementAssessments) || !Array.isArray(value.issues)) {
    invalid('composition_conformance_citation_repair_ineligible', 'The retained source assessment is not a structured Plan-to-score report.');
  }
  const expectedPass = value.requirementAssessments.every(item => item?.status === 'pass') && value.issues.length === 0;
  if ((value.status === 'pass') !== expectedPass) {
    invalid('composition_conformance_citation_repair_ineligible', 'The source assessment has an inconsistent overall verdict and cannot receive a citation-only repair.');
  }

  const structurallyChecked = clone(value);
  for (const item of structurallyChecked.requirementAssessments) {
    if (!['pass', 'fail', 'uncertain'].includes(item?.status)) {
      invalid('composition_conformance_citation_repair_ineligible', 'The source assessment contains an unsupported requirement verdict.');
    }
    item.status = 'fail';
  }
  structurallyChecked.status = 'review_required';
  const structuralError = validationError(structurallyChecked, request, composition);
  if (structuralError) {
    invalid('composition_conformance_citation_repair_ineligible', `The source report has a defect beyond missing passing citations: ${structuralError.message}`);
  }

  const requirementById = new Map(request.requirements.map(item => [item.requirementId, item]));
  const gaps = [];
  for (const sourceItem of value.requirementAssessments) {
    if (sourceItem.status !== 'pass') continue;
    const probe = requirementProbe(value, sourceItem.requirementId);
    const error = validationError(probe, request, composition);
    if (!error) continue;
    if (!/must cite/i.test(error.message)) {
      invalid('composition_conformance_citation_repair_ineligible', `Passing requirement ${sourceItem.requirementId} is not invalid solely because citation coverage is missing: ${error.message}`);
    }

    const requirement = requirementById.get(sourceItem.requirementId);
    const { additions } = minimumQualifyingIds(requirement, sourceItem, composition);
    if (!additions.length) {
      invalid('composition_conformance_citation_repair_ineligible', `Passing requirement ${sourceItem.requirementId} has no existing score events that can complete its required citation coverage.`);
    }
    const candidate = requirementProbe(value, sourceItem.requirementId);
    const target = candidate.requirementAssessments.find(item => item.requirementId === sourceItem.requirementId);
    target.eventIds = [...target.eventIds, ...additions];
    const candidateError = validationError(candidate, request, composition);
    if (candidateError) {
      invalid('composition_conformance_citation_repair_ineligible', `Existing score events cannot complete the missing coverage for ${sourceItem.requirementId}: ${candidateError.message}`);
    }
    gaps.push({ requirement, candidateEventIds: additions });
  }
  if (!gaps.length) {
    invalid('composition_conformance_citation_repair_not_needed', 'The source assessment has no missing passing citation coverage.');
  }
  return gaps;
}

function citationRepairSchema(gaps, sanitization = null) {
  const repairableIds = gaps.map(item => item.requirement.requirementId);
  const properties = {
    planSha256: { type: 'string', pattern: HEX_SHA256.source },
    compositionSha256: { type: 'string', pattern: HEX_SHA256.source },
    sourceRequestSha256: { type: 'string', pattern: HEX_SHA256.source },
    sourceEvidenceSha256: { type: 'string', pattern: HEX_SHA256.source },
    sourceOutputTextSha256: { type: 'string', pattern: HEX_SHA256.source },
    sourceAssessmentSha256: { type: 'string', pattern: HEX_SHA256.source },
    additions: {
      type: 'array', minItems: repairableIds.length, maxItems: repairableIds.length,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          requirementId: { type: 'string', enum: repairableIds },
          addEventIds: { type: 'array', minItems: 1, maxItems: 100000, items: { type: 'string', minLength: 1, maxLength: 192 } }
        },
        required: ['requirementId', 'addEventIds']
      }
    }
  };
  const required = [
    'planSha256', 'compositionSha256', 'sourceRequestSha256', 'sourceEvidenceSha256',
    'sourceOutputTextSha256', 'sourceAssessmentSha256', 'additions'
  ];
  if (sanitization) {
    properties.citationSanitizationSha256 = { type: 'string', pattern: HEX_SHA256.source };
    properties.baseAssessmentSha256 = { type: 'string', pattern: HEX_SHA256.source };
    required.push('citationSanitizationSha256', 'baseAssessmentSha256');
  }
  return {
    type: 'object', additionalProperties: false,
    properties,
    required
  };
}

/** Keep provider constraints portable; the unchanged response validator enforces every bound. */
function citationRepairSchemaV2(gaps, pins) {
  const properties = Object.fromEntries(Object.entries(pins).map(([key, value]) => [key, { type: 'string', enum: [value] }]));
  properties.additions = {
    type: 'array',
    items: {
      type: 'object', additionalProperties: false,
      properties: {
        requirementId: { type: 'string', enum: gaps.map(item => item.requirement.requirementId) },
        addEventIds: { type: 'array', items: { type: 'string' } }
      },
      required: ['requirementId', 'addEventIds']
    }
  };
  return { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) };
}

function assertCitationRepairPromptVersion(version) {
  if (![1, COMPOSITION_PLAN_CONFORMANCE_CITATION_REPAIR_PROMPT_VERSION].includes(version)) {
    invalid('composition_conformance_citation_repair_stale', 'The citation-repair prompt version is unsupported.', 409);
  }
  return version;
}

/** Only an absent pin selects the historical request; malformed explicit pins never fall back. */
export function citationRepairPromptVersionFromInput(input) {
  return assertCitationRepairPromptVersion(input && Object.hasOwn(input, 'citationRepairPromptVersion')
    ? input.citationRepairPromptVersion : 1);
}

function exactGapContext(requirement, composition, baseAssessment) {
  const occurrenceIds = new Set(requirement.occurrenceIds ?? []);
  return {
    existingEventIds: [...baseAssessment.requirementAssessments.find(item => item.requirementId === requirement.requirementId).eventIds],
    // Include every allowed score record, not just the first feasible validator witness.
    scopedEventRecords: clone(eventScope(requirement, composition)),
    occurrenceBoundaries: composition.occurrences.filter(item => occurrenceIds.has(item.id)).map(item => ({
      occurrenceId: item.id,
      startBeat: clone(item.startBeat),
      endBeat: addBeat(item.startBeat, item.durationBeats)
    })),
    ...(requirement.kind === 'ending_realization' ? {
      endingEventIds: [...composition.ending.eventIds],
      compositionEndBeat: clone(composition.durationBeats)
    } : {})
  };
}

function providerPayload(request) {
  return {
    model: DEPLOYMENT,
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: OUTPUT_TOKENS,
    store: false,
    stream: true,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true } }
  };
}

const citationRepairInstructions = [
  'You are repairing citation coverage in a completed Plan-to-score conformance assessment.',
  'Do not change the original assessment verdicts, reasons, issues, or conclusions. Add only IDs of events already present in the exact supplied symbolic score.',
  'For each listed requirement, add the minimum exact score event IDs that fill its stated missing coverage. Do not invent IDs, cite Plan labels, or infer missing musical content.',
  'The server will preserve the original assessment and append these IDs before running its full validator. If no existing event supports the required boundary or occurrence, do not fabricate one.'
].join('\n');

const citationRepairInstructionsV2 = [
  citationRepairInstructions,
  'Citation-repair prompt v2: copy every supplied SHA pin exactly; the hashes authenticate server-held content and must not be recomputed. Return exactly one additions row for every missingPassingCoverage requirement, with no other requirement rows or fields. Each addEventIds list must contain 1 to 100000 distinct, nonempty event IDs of at most 192 characters; the combined added citation count must not exceed 100000. Never repeat an existing citation.',
  'The full original source input is retained at originalConformanceInput, with originalConformanceRequirements and originalConformanceInstructions as context. The original instructions describe the completed review, not a new request to change its verdicts. Rebase every original input path to originalConformanceInput: composition means originalConformanceInput.composition, approvedPlan means originalConformanceInput.approvedPlan, eventEncoding means originalConformanceInput.eventEncoding, approvedPlanEncoding means originalConformanceInput.approvedPlanEncoding, and input.authoredPartDirectionFacts means originalConformanceInput.authoredPartDirectionFacts. Requirement IDs remain the original Plan paths and must not be rebased.',
  'Exact score decoding: originalConformanceInput.composition.eventTable, when present, is an exact_event_table_v1 table. For each group, row[0] is the zero-based global event index; pair group.columns with the remaining cells and set kind from group.kind. Integer cells in columns listed in group.dictionaries index that column\'s original strings. Cells in group.rationalColumns are [numerator, denominator] and decode to {n, d}. Null cells mean the property was absent. Restore every event in global-index order. If originalConformanceInput.composition.events is present instead, it already contains the complete events in global order.',
  'Embedded approved Plan decoding: typed $serviceRoadApprovedPlanScoreRef markers inside originalConformanceInput.approvedPlan reference the separately supplied originalConformanceInput.composition. For decode identity, copy the exact sourceProperty from that complete score. For decode exact_event_table_v1, use the complete decoded score event array. For decode score_event_records_v2, preserve records in their original embedded Plan order: {ref: i} copies complete score event i, while {inline: event} retains that exact historical Plan event. Preserve order and duplicates; a historical embedded Plan can contain a subset or different events. The reference path identifies the property within the approved Plan, not a root-level repair-input path. This restores historical context only; cite IDs exclusively from the current complete originalConformanceInput.composition.',
  'Each missingPassingCoverage row includes all exact scopedEventRecords allowed by that requirement, existingEventIds from the unchanged base assessment, and exact occurrenceBoundaries. These records are an unpruned convenience view of the complete score, not a chosen answer or proof of musical support. Read the original reason and intent and select only genuinely supporting existing events. Compute every event end as its rational startBeat plus durationBeats, never from row order or the next onset.',
  'Boundary coverage is an exact time-and-scope citation task, not a second musical verdict. A real written rest may witness an explicitly written boundary when its exact end or start meets that boundary; it does not become a sounding note or prove a new musical claim. Preserve all original claims and negative findings unchanged.',
  'Coverage rules remain exact: part_role needs an event of its partId; occurrence_harmony and final_tail_intent need events in their assigned occurrence; motif_realization needs a citation in every assigned occurrence. occurrence_transition needs an outgoing event whose end equals the fromOccurrenceId end boundary and an incoming event whose start equals the toOccurrenceId start boundary. ending_realization needs a listed endingEventId in the final occurrence that ends exactly at compositionEndBeat. Existing citations may already cover some of these obligations. Add the minimum supported missing IDs. Do not infer review approval from a mechanically qualifying record. If the original assessment is negative, it must remain negative.'
].join('\n');

/** Build a one-purpose request for missing citations in a completed source review. */
export function buildCompositionPlanConformanceCitationRepairRequest({
  request, planDocument, composition, value, evidence, baseAssessment = value, sanitization = null,
  citationRepairPromptVersion = 1
} = {}) {
  assertCitationRepairPromptVersion(citationRepairPromptVersion);
  const source = attestCompositionPlanConformanceSource({ request, planDocument, composition, value, evidence });
  const currentRequest = buildCompositionPlanConformanceRequest({ planDocument, composition,promptEncodingVersion:request?.promptEncodingVersion??1 });
  if (stableJson(request) !== stableJson(currentRequest)) {
    invalid('composition_conformance_stale', 'The original conformance request no longer matches the exact approved Plan and score.', 409);
  }
  const canonicalSanitization = checkedSanitization({ request, planDocument, composition, value, evidence, baseAssessment, sanitization });
  const gaps = sourceAssessmentGaps({ request: currentRequest, value: baseAssessment, composition });
  const sanitizationSha256 = canonicalSanitization ? hash(canonicalSanitization.audit) : null;
  const baseAssessmentSha256 = canonicalSanitization ? hash(canonicalSanitization.assessment) : null;
  const pins = {
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    sourceRequestSha256: source.requestSha256,
    sourceEvidenceSha256: source.evidenceSha256,
    sourceOutputTextSha256: source.outputTextSha256,
    sourceAssessmentSha256: source.assessmentSha256,
    ...(canonicalSanitization ? { citationSanitizationSha256: sanitizationSha256, baseAssessmentSha256 } : {})
  };
  const coverage = gaps.map(({ requirement, candidateEventIds }) => ({
    requirementId: requirement.requirementId,
    kind: requirement.kind,
    ...(requirement.partId ? { partId: requirement.partId } : {}),
    ...(requirement.fromOccurrenceId ? { fromOccurrenceId: requirement.fromOccurrenceId } : {}),
    ...(requirement.toOccurrenceId ? { toOccurrenceId: requirement.toOccurrenceId } : {}),
    occurrenceIds: [...(requirement.occurrenceIds ?? [])],
    intent: requirement.intent,
    ...(citationRepairPromptVersion === 1 ? { candidateEventIds } : exactGapContext(requirement, composition, baseAssessment))
  }));
  const repairRequest = {
    contractVersion: COMPOSITION_PLAN_CONFORMANCE_CITATION_REPAIR_VERSION,
    ...(citationRepairPromptVersion === 2 ? { citationRepairPromptVersion } : {}),
    ...pins,
    missingPassingCoverage: coverage,
    instructions: citationRepairPromptVersion === 1 ? citationRepairInstructions : citationRepairInstructionsV2,
    schema: citationRepairPromptVersion === 1 ? citationRepairSchema(gaps, canonicalSanitization) : citationRepairSchemaV2(gaps, pins),
    input: {
      ...pins,
      ...(citationRepairPromptVersion === 2 ? {
        citationRepairPromptVersion,
        originalConformanceInstructions: currentRequest.instructions,
        originalConformanceRequirements: clone(currentRequest.requirements)
      } : {}),
      originalConformanceInput: clone(currentRequest.input),
      sourceAssessment: clone(value),
      ...(canonicalSanitization ? { sanitizedBaseAssessment: clone(canonicalSanitization.assessment), citationSanitization: clone(canonicalSanitization.audit) } : {}),
      missingPassingCoverage: coverage
    },
    stream: true
  };
  repairRequest.providerRequestSha256 = hash(providerPayload(repairRequest));
  return repairRequest;
}

function rawOutputText(evidence) {
  if (!Array.isArray(evidence?.output)) return null;
  const chunks = evidence.output.flatMap(item => Array.isArray(item?.content) ? item.content : [])
    .filter(item => item?.type === 'output_text' && typeof item.text === 'string')
    .map(item => item.text);
  return chunks.length ? chunks.join('') : null;
}

function repairEvidenceMatches(evidence, request) {
  if (!evidence || typeof evidence !== 'object' || evidence.httpStatus !== 200 || evidence.status !== 'completed'
    || typeof evidence.responseId !== 'string' || !evidence.responseId.trim()
    || typeof evidence.completedAt !== 'string' || !Number.isFinite(Date.parse(evidence.completedAt))
    || evidence.requestedModel !== 'gpt-6-luna' || evidence.reasoningEffort !== 'max'
    || evidence.deployment !== DEPLOYMENT || evidence.maxOutputTokens !== OUTPUT_TOKENS
    || evidence.responseStream !== true || evidence.requestSha256 !== request.providerRequestSha256
    || !HEX_SHA256.test(evidence.requestSha256 ?? '')
    || stableJson(evidence.input) !== stableJson(request.input)
    || evidence.instructions !== request.instructions
    || !evidence.output?.some(item => item?.type === 'message' && item?.status === 'completed')
    || stableJson(evidence.responseFormat) !== stableJson({
      type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true
    })) return false;
  const directModel = evidence.model !== evidence.deployment
    && /^gpt-6-luna(?:-|$)/.test(String(evidence.model ?? ''))
    && /^gpt-6-luna(?:-|$)/.test(String(evidence.resolvedModel ?? ''));
  const verifiedDeploymentAlias = evidence.model === evidence.deployment
    && evidence.resolvedModel === 'gpt-6-luna'
    && typeof evidence.resolvedModelVersion === 'string' && evidence.resolvedModelVersion.trim().length > 0
    && typeof evidence.deploymentVerifiedAt === 'string' && Number.isFinite(Date.parse(evidence.deploymentVerifiedAt));
  return directModel || verifiedDeploymentAlias;
}

function expectedResponseValue(source, canonicalSanitization = null) {
  return {
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    sourceRequestSha256: source.requestSha256,
    sourceEvidenceSha256: source.evidenceSha256,
    sourceOutputTextSha256: source.outputTextSha256,
    sourceAssessmentSha256: source.assessmentSha256,
    ...(canonicalSanitization ? {
      citationSanitizationSha256: hash(canonicalSanitization.audit),
      baseAssessmentSha256: hash(canonicalSanitization.assessment)
    } : {})
  };
}

function validateRepairValue({ repairRequest, repairValue, source, composition, baseAssessment, canonicalSanitization }) {
  const pins = expectedResponseValue(source, canonicalSanitization);
  const expectedKeys = [...Object.keys(pins), 'additions'].sort().join(',');
  if (!repairValue || typeof repairValue !== 'object' || Array.isArray(repairValue)
    || Object.keys(repairValue).sort().join(',') !== expectedKeys) {
    invalid('composition_conformance_citation_repair_invalid', 'The repair response must contain only the exact SHA pins and additions.');
  }
  for (const [key, expected] of Object.entries(pins)) {
    if (!HEX_SHA256.test(String(repairValue[key] ?? '')) || repairValue[key] !== expected) {
      invalid('composition_conformance_citation_repair_stale', `Repair response ${key} does not match the pinned Plan, score, source report, or repair request.`, 409);
    }
  }
  const missingIds = repairRequest.missingPassingCoverage.map(item => item.requirementId);
  if (!Array.isArray(repairValue.additions) || repairValue.additions.length !== missingIds.length) {
    invalid('composition_conformance_citation_repair_invalid', 'The repair must provide exactly one additions item for every eligible missing-coverage requirement.');
  }
  const sourceByRequirement = new Map(baseAssessment.requirementAssessments.map(item => [item.requirementId, item]));
  const requirementsById = new Map(repairRequest.missingPassingCoverage.map(item => [item.requirementId, item]));
  const events = new Map(composition.events.map(event => [event.id, event]));
  const seenRequirements = new Set();
  const additionsByRequirement = new Map();
  let totalAdded = 0;
  for (const item of repairValue.additions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).sort().join(',') !== 'addEventIds,requirementId'
      || typeof item.requirementId !== 'string' || !requirementsById.has(item.requirementId)
      || !Array.isArray(item.addEventIds) || item.addEventIds.length < 1 || item.addEventIds.length > 100000
      || item.addEventIds.some(id => typeof id !== 'string' || !id.length || id.length > 192)) {
      invalid('composition_conformance_citation_repair_invalid', 'A repair addition has malformed fields or an ineligible requirement ID.');
    }
    if (seenRequirements.has(item.requirementId)) invalid('composition_conformance_citation_repair_invalid', `Requirement ${item.requirementId} is duplicated in the repair.`);
    seenRequirements.add(item.requirementId);
    const original = sourceByRequirement.get(item.requirementId);
    const existing = new Set(original.eventIds);
    const unique = new Set(item.addEventIds);
    if (unique.size !== item.addEventIds.length) invalid('composition_conformance_citation_repair_invalid', `Repair for ${item.requirementId} repeats an event ID.`);
    for (const eventId of item.addEventIds) {
      const event = events.get(eventId);
      if (!event) invalid('composition_conformance_citation_repair_invalid', `Repair cited event ${eventId} that is absent from the exact saved score.`);
      if (existing.has(eventId)) invalid('composition_conformance_citation_repair_invalid', `Repair for ${item.requirementId} must add new IDs, not repeat original citations.`);
      const sourceGap = repairRequest.missingPassingCoverage.find(entry => entry.requirementId === item.requirementId);
      if (sourceGap.kind === 'part_role' && event.partId !== sourceGap.partId) {
        invalid('composition_conformance_citation_repair_invalid', `Repair cited event ${eventId} outside the Plan part requirement.`);
      }
      if (sourceGap.kind !== 'part_role' && sourceGap.occurrenceIds.length && !sourceGap.occurrenceIds.includes(event.occurrenceId)) {
        invalid('composition_conformance_citation_repair_invalid', `Repair cited event ${eventId} outside the Plan occurrence requirement.`);
      }
    }
    totalAdded += item.addEventIds.length;
    additionsByRequirement.set(item.requirementId, [...item.addEventIds]);
  }
  if (seenRequirements.size !== requirementsById.size) invalid('composition_conformance_citation_repair_invalid', 'At least one eligible requirement is missing from the repair.');
  if (totalAdded > 100000) invalid('composition_conformance_citation_repair_invalid', 'The repair adds too many event citations.');
  return additionsByRequirement;
}

/** Validate one exact repair response, append only its new IDs, and run the original full validator. */
export function validateCompositionPlanConformanceCitationRepairResponse({
  request, planDocument, composition, sourceValue, sourceEvidence, baseAssessment = sourceValue, sanitization = null,
  repairRequest, repairValue, repairEvidence
} = {}) {
  const canonicalSanitization = checkedSanitization({
    request, planDocument, composition, value: sourceValue, evidence: sourceEvidence, baseAssessment, sanitization
  });
  const canonicalRepairRequest = buildCompositionPlanConformanceCitationRepairRequest({
    request, planDocument, composition, value: sourceValue, evidence: sourceEvidence, baseAssessment, sanitization,
    citationRepairPromptVersion: citationRepairPromptVersionFromInput(repairRequest?.input)
  });
  if (stableJson(repairRequest) !== stableJson(canonicalRepairRequest)) {
    invalid('composition_conformance_citation_repair_stale', 'The repair request does not exactly match the current Plan, score, source assessment, and completed source evidence.', 409);
  }
  if (!repairEvidenceMatches(repairEvidence, canonicalRepairRequest)) {
    invalid('composition_conformance_citation_repair_evidence_invalid', 'Provider evidence does not prove a completed GPT-6 Luna Max response for this exact citation-repair request.');
  }
  const raw = rawOutputText(repairEvidence);
  if (raw === null) invalid('composition_conformance_citation_repair_evidence_invalid', 'Completed repair evidence has no retained output_text payload.');
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { invalid('composition_conformance_citation_repair_evidence_invalid', 'Retained citation-repair output_text is not valid JSON.'); }
  if (stableJson(parsed) !== stableJson(repairValue)) {
    invalid('composition_conformance_citation_repair_evidence_invalid', 'Parsed repair response does not match the exact retained provider output_text.');
  }

  const source = attestCompositionPlanConformanceSource({
    request, planDocument, composition, value: sourceValue, evidence: sourceEvidence
  });
  const additions = validateRepairValue({ repairRequest: canonicalRepairRequest, repairValue, source, composition, baseAssessment, canonicalSanitization });
  const mergedValue = clone(baseAssessment);
  for (const [requirementId, eventIds] of additions) {
    const target = mergedValue.requirementAssessments.find(item => item.requirementId === requirementId);
    target.eventIds = [...target.eventIds, ...eventIds];
  }
  const finalAssessment = validateCompositionPlanConformanceAssessment({ request, value: mergedValue, composition });
  const unchangedVerdicts = mergedValue.requirementAssessments.every((item, index) => {
    const original = sourceValue.requirementAssessments[index];
    return item.requirementId === original.requirementId && item.status === original.status && item.reason === original.reason;
  });
  if (!unchangedVerdicts || mergedValue.status !== sourceValue.status || stableJson(mergedValue.issues) !== stableJson(sourceValue.issues)) {
    invalid('composition_conformance_citation_repair_invalid', 'A citation-only repair cannot change the source verdicts, reasons, or issues.');
  }

  const finalSource = attestCompositionPlanConformanceSource({ request, planDocument, composition, value: sourceValue, evidence: sourceEvidence });
  return {
    contractVersion: COMPOSITION_PLAN_CONFORMANCE_CITATION_REPAIR_VERSION,
    ...(canonicalRepairRequest.citationRepairPromptVersion === 2 ? { citationRepairPromptVersion: 2 } : {}),
    status: finalAssessment.status,
    planSha256: finalSource.planSha256,
    compositionSha256: finalSource.compositionSha256,
    sourceRequestSha256: finalSource.requestSha256,
    sourceEvidenceSha256: finalSource.evidenceSha256,
    sourceOutputTextSha256: finalSource.outputTextSha256,
    sourceAssessmentSha256: finalSource.assessmentSha256,
    repairRequestSha256: canonicalRepairRequest.providerRequestSha256,
    repairEvidenceSha256: hash(repairEvidence),
    mergedAssessmentSha256: hash(finalAssessment),
    missingPassingCoverage: canonicalRepairRequest.missingPassingCoverage,
    assessment: finalAssessment,
    ...(canonicalSanitization ? { citationSanitization: canonicalSanitization.audit } : {})
  };
}

/** Build the existing contract-v1 conformance report with a separately retained citation-repair attestation. */
export function buildCompositionPlanConformanceCitationRepairReport(args = {}) {
  const envelope = validateCompositionPlanConformanceCitationRepairResponse(args);
  const request = buildCompositionPlanConformanceRequest({
    planDocument: args.planDocument,
    composition: args.composition,
    promptEncodingVersion:args.request?.promptEncodingVersion??args.sourceEvidence?.input?.promptEncodingVersion??1
  });
  const source = attestCompositionPlanConformanceSource({
    request, planDocument: args.planDocument, composition: args.composition,
    value: args.sourceValue, evidence: args.sourceEvidence
  });
  return conformanceReport({
    request, planDocument: args.planDocument, source, assessment: envelope.assessment,
    citationRepair: envelope,
    ...(envelope.citationSanitization ? { citationSanitization: envelope.citationSanitization } : {})
  });
}
