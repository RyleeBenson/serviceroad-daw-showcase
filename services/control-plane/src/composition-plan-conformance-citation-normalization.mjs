import {
  attestCompositionPlanConformanceSource,
  buildCompositionPlanConformanceRequest,
  validateCompositionPlanConformanceAssessment
} from './composition-plan-conformance.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const COMPOSITION_PLAN_CONFORMANCE_CITATION_NORMALIZATION_VERSION = 1;

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);

function invalid(message) {
  throw new HttpError(400, 'composition_conformance_citation_normalization_invalid', message);
}

function sameBeat(left, right) {
  return Boolean(left && right
    && Number.isSafeInteger(left.n) && Number.isSafeInteger(left.d) && left.d > 0
    && Number.isSafeInteger(right.n) && Number.isSafeInteger(right.d) && right.d > 0
    && BigInt(left.n) * BigInt(right.d) === BigInt(right.n) * BigInt(left.d));
}

function endBeat(value) {
  const start = value?.startBeat, duration = value?.durationBeats;
  if (!sameBeat(start, start) || !sameBeat(duration, duration)) return null;
  let n = BigInt(start.n) * BigInt(duration.d) + BigInt(duration.n) * BigInt(start.d);
  let d = BigInt(start.d) * BigInt(duration.d);
  let a = n < 0n ? -n : n, b = d;
  while (b) [a, b] = [b, a % b];
  const divisor = a || 1n;
  n /= divisor;
  d /= divisor;
  if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER)
    || d > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { n: Number(n), d: Number(d) };
}

function assertSourceShape(value, requirementById) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'issues,requirementAssessments,status'
    || !['pass', 'review_required'].includes(value.status)
    || !Array.isArray(value.requirementAssessments) || !Array.isArray(value.issues)
    || value.requirementAssessments.length !== requirementById.size
    || value.issues.length > 40
    || value.issues.some(issue => typeof issue !== 'string' || !issue.trim() || issue.length > 2000)) {
    invalid('The source assessment must retain the exact assessment shape, valid issues, and every approved Plan requirement.');
  }
  const seen = new Set();
  for (const row of value.requirementAssessments) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).sort().join(',') !== 'eventIds,reason,requirementId,status'
      || typeof row.requirementId !== 'string' || !requirementById.has(row.requirementId)
      || !['pass', 'fail', 'uncertain'].includes(row.status)
      || typeof row.reason !== 'string' || !row.reason.trim() || row.reason.length > 4000
      || !Array.isArray(row.eventIds) || row.eventIds.length > 100000
      || row.eventIds.some(id => typeof id !== 'string' || !id.length || id.length > 192)) {
      invalid('A source assessment row is malformed or names an unknown Plan requirement.');
    }
    if (seen.has(row.requirementId)) invalid(`Requirement ${row.requirementId} is duplicated in the source assessment.`);
    seen.add(row.requirementId);
  }
  const shouldPass = value.requirementAssessments.every(row => row.status === 'pass') && value.issues.length === 0;
  if ((value.status === 'pass') !== shouldPass) invalid('The source overall verdict is inconsistent with its requirement verdicts and issues.');
}

function normalizeSourceReferences({ assessment, requirements, eventById, eventIndexById }) {
  const deduplicated = [], contextReferences = [];
  for (const [requirementAssessmentIndex, row] of assessment.requirementAssessments.entries()) {
    const requirement = requirements.get(row.requirementId);
    const localOccurrenceIds = new Set(requirement.occurrenceIds ?? []);
    const firstSourceIndexById = new Map();
    const localIds = [];
    for (const [sourceIndex, eventId] of row.eventIds.entries()) {
      const event = eventById.get(eventId);
      if (!event) invalid(`Citation ${eventId} is absent from the exact saved score; unknown IDs cannot be normalized.`);
      if (requirement.partId && event.partId !== requirement.partId) {
        invalid(`Citation ${eventId} does not belong to its declared Plan part; part mismatches cannot be normalized.`);
      }
      if (firstSourceIndexById.has(eventId)) {
        deduplicated.push({
          requirementId: requirement.requirementId,
          requirementAssessmentIndex,
          eventId,
          firstSourceIndex: firstSourceIndexById.get(eventId),
          duplicateSourceIndex: sourceIndex
        });
        continue;
      }
      firstSourceIndexById.set(eventId, sourceIndex);
      if (requirement.kind !== 'part_role' && !localOccurrenceIds.has(event.occurrenceId)) {
        contextReferences.push({
          requirementId: requirement.requirementId,
          requirementAssessmentIndex,
          requirementKind: requirement.kind,
          eventId,
          sourceIndex,
          scoreEventIndex: eventIndexById.get(eventId),
          requirementOccurrenceIds: [...localOccurrenceIds],
          eventOccurrenceId: event.occurrenceId,
          eventPartId: event.partId,
          reason: 'event_occurrence_outside_local_requirement_scope',
          contextLabel: 'provider_cited_cross_occurrence_context',
          countsTowardLocalCoverage: false
        });
      } else {
        localIds.push(eventId);
      }
    }
    row.eventIds = localIds;
  }
  return { deduplicated, contextReferences };
}

function deriveOutgoingBoundaryWitnesses({ assessment, requirements, composition, eventById }) {
  const witnesses = [];
  const occurrenceById = new Map(composition.occurrences.map(occurrence => [occurrence.id, occurrence]));
  for (const [requirementAssessmentIndex, row] of assessment.requirementAssessments.entries()) {
    const requirement = requirements.get(row.requirementId);
    if (row.status !== 'pass' || requirement.kind !== 'occurrence_transition') continue;
    const from = occurrenceById.get(requirement.fromOccurrenceId);
    const to = occurrenceById.get(requirement.toOccurrenceId);
    const fromEnd = endBeat(from);
    const cited = row.eventIds.map(id => eventById.get(id));
    const hasOutgoingBoundary = cited.some(event => event.occurrenceId === requirement.fromOccurrenceId
      && sameBeat(endBeat(event), fromEnd));
    if (hasOutgoingBoundary) continue;

    const incomingBoundaryEventIds = cited.filter(event => event.occurrenceId === requirement.toOccurrenceId
      && sameBeat(event.startBeat, to?.startBeat)).map(event => event.id);
    if (!incomingBoundaryEventIds.length || !sameBeat(fromEnd, to?.startBeat)) {
      invalid(`Requirement ${requirement.requirementId} cannot derive an outgoing witness without an existing incoming citation at the same exact occurrence boundary.`);
    }

    // Keep every qualifying event in score order. Choosing a musical exemplar is
    // a provider decision; this derivation proves only written boundary coverage.
    const additions = composition.events.flatMap((event, scoreEventIndex) => {
      if (event.occurrenceId !== requirement.fromOccurrenceId) return [];
      const eventEnd = endBeat(event);
      if (!sameBeat(eventEnd, fromEnd)) return [];
      return [{ event, scoreEventIndex, eventEnd }];
    });
    if (!additions.length) invalid(`Requirement ${requirement.requirementId} has no existing exact outgoing-boundary event to cite.`);
    for (const { event, scoreEventIndex, eventEnd } of additions) {
      row.eventIds.push(event.id);
      witnesses.push({
        requirementId: requirement.requirementId,
        requirementAssessmentIndex,
        requirementKind: requirement.kind,
        eventId: event.id,
        scoreEventIndex,
        eventKind: event.kind,
        partId: event.partId,
        voiceId: event.voiceId,
        fromOccurrenceId: requirement.fromOccurrenceId,
        toOccurrenceId: requirement.toOccurrenceId,
        startBeat: clone(event.startBeat),
        durationBeats: clone(event.durationBeats),
        endBeat: eventEnd,
        fromOccurrenceEndBeat: clone(fromEnd),
        toOccurrenceStartBeat: clone(to.startBeat),
        incomingBoundaryEventIds: [...incomingBoundaryEventIds],
        reason: 'missing_outgoing_boundary_citation',
        derivation: 'all_existing_from_occurrence_events_ending_at_exact_boundary_in_score_order'
      });
    }
  }
  return witnesses;
}

/**
 * Explicitly selected, deterministic normalization of an authenticated completed
 * assessment. Original provider bytes and musical judgments remain authoritative:
 * only citation placement, duplicate indexing, and exact outgoing witnesses change.
 * This is not a second provider response or a citation-repair receipt.
 */
export function buildCompositionPlanConformanceCitationNormalizationReport({
  request, planDocument, composition, value, evidence
} = {}) {
  const source = attestCompositionPlanConformanceSource({ request, planDocument, composition, value, evidence });
  const currentRequest = buildCompositionPlanConformanceRequest({
    planDocument, composition, promptEncodingVersion: request.promptEncodingVersion ?? 1
  });
  const requirementById = new Map(currentRequest.requirements.map(requirement => [requirement.requirementId, requirement]));
  assertSourceShape(value, requirementById);
  const eventById = new Map(composition.events.map(event => [event.id, event]));
  const eventIndexById = new Map(composition.events.map((event, index) => [event.id, index]));
  const normalized = clone(value);
  const { deduplicated, contextReferences } = normalizeSourceReferences({
    assessment: normalized, requirements: requirementById, eventById, eventIndexById
  });
  const outgoingBoundaryWitnesses = deriveOutgoingBoundaryWitnesses({
    assessment: normalized, requirements: requirementById, composition, eventById
  });

  // Context is deliberately absent from eventIds. Every other strict local
  // coverage rule, including incoming transition evidence, still has to pass.
  const assessment = validateCompositionPlanConformanceAssessment({ request: currentRequest, value: normalized, composition });
  if (!deduplicated.length && !contextReferences.length && !outgoingBoundaryWitnesses.length) {
    throw new HttpError(400, 'composition_conformance_citation_normalization_not_needed', 'The source assessment needs no citation normalization.');
  }
  if (assessment.status !== value.status || stableJson(assessment.issues) !== stableJson(value.issues)
    || assessment.requirementAssessments.some((row, index) => {
      const original = value.requirementAssessments[index];
      return row.requirementId !== original.requirementId || row.status !== original.status || row.reason !== original.reason;
    })) {
    invalid('Citation normalization cannot change provider verdicts, reasons, issues, or requirement order.');
  }

  const auditCore = {
    contractVersion: COMPOSITION_PLAN_CONFORMANCE_CITATION_NORMALIZATION_VERSION,
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    sourceRequestSha256: source.requestSha256,
    sourceEvidenceSha256: source.evidenceSha256,
    sourceOutputTextSha256: source.outputTextSha256,
    sourceAssessmentSha256: source.assessmentSha256,
    normalizedAssessmentSha256: hash(assessment),
    deduplicated,
    contextReferences,
    outgoingBoundaryWitnesses
  };
  const failedOccurrenceIds = new Set();
  for (const row of assessment.requirementAssessments) {
    if (row.status === 'pass') continue;
    for (const id of requirementById.get(row.requirementId).occurrenceIds ?? []) failedOccurrenceIds.add(id);
  }
  const plan = planDocument.musicalPlan ?? planDocument;
  return {
    contractVersion: 1,
    ...(currentRequest.promptEncodingVersion >= 2 ? { promptEncodingVersion: currentRequest.promptEncodingVersion } : {}),
    status: assessment.status,
    planSha256: source.planSha256,
    compositionSha256: source.compositionSha256,
    evidenceSha256: source.evidenceSha256,
    requirements: currentRequest.requirements,
    assessment,
    failedOccurrenceIds: plan.occurrences.map(occurrence => occurrence.id).filter(id => failedOccurrenceIds.has(id)),
    citationNormalization: { ...auditCore, auditSha256: hash(auditCore) }
  };
}
