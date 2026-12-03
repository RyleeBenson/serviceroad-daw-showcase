import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompositionPlanConformanceCitationSanitizationReport,
  buildCompositionPlanConformanceCitationRepairReport,
  buildCompositionPlanConformanceCitationRepairRequest,
  sanitizeCompositionPlanConformanceCitations,
  validateCompositionPlanConformanceCitationRepairResponse
} from '../src/composition-plan-conformance-citation-repair.mjs';
import { buildCompositionPlanConformanceRequest } from '../src/composition-plan-conformance.mjs';
import { decodeApprovedPlanPrompt } from '../src/approved-plan-prompt-encoding.mjs';
import { decodeCompositionEventTable } from '../src/composition-event-table.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = (n, d = 1) => ({ n, d });
const hash = value => sha256Hex(stableJson(value));

function fixture({ optionalPart = false, drumPart = false, addUnscheduledMotif = false } = {}) {
  const parts = [
    { id: 'guitar', name: 'Guitar', role: 'A clear, repeating counter-theme.', kind: 'pitched', required: true },
    ...(optionalPart ? [{ id: 'bell', name: 'Bell', role: 'A restrained bell color.', kind: 'pitched', required: false }] : []),
    ...(drumPart ? [{ id: 'drums', name: 'Drums', role: 'Use one quiet kick accent.', kind: 'percussion', required: false }] : [])
  ];
  const planDocument = {
    schemaVersion: 2,
    title: 'Citation Repair Fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental chamber rock',
      brief: 'A short two-part score with a recurring motif and a precise transition.',
      durationSeconds: 4,
      parts,
      occurrences: [
        {
          id: 'theme_a', name: 'Theme A', startBeat: beat(0), durationBeats: beat(4),
          requiredPartIds: ['guitar'], harmonicIntent: 'Establish a restrained C-centered theme.',
          recurringIdeaIds: ['counter_theme'], transitionIntent: 'Carry the counter-theme into Theme B.'
        },
        {
          id: 'theme_b', name: 'Theme B', startBeat: beat(4), durationBeats: beat(4),
          requiredPartIds: ['guitar'], harmonicIntent: 'Resolve the phrase with a measured return.',
          recurringIdeaIds: ['counter_theme'], transitionIntent: ''
        }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [
        { id: 'counter_theme', description: 'Repeat the four-note contour in both themes, with a small rhythmic variation.' },
        ...(addUnscheduledMotif ? [{ id: 'unused_idea', description: 'A motif not assigned to any occurrence.' }] : [])
      ],
      lyrics: [],
      ending: { occurrenceId: 'theme_b', intent: 'End on the held C note at beat 8.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const runId = 'citation_repair_run';
  const planRevisionId = 'citation_repair_revision';
  const common = { schemaVersion: 1, runId, planRevisionId, planSha256 };
  const units = [
    {
      ...common,
      occurrenceId: 'theme_a',
      voices: [
        { id: 'theme_a:guitar', partId: 'guitar', name: 'Guitar', kind: 'pitched' },
        ...(drumPart ? [{ id: 'theme_a:drums', partId: 'drums', name: 'Drums', kind: 'percussion' }] : [])
      ],
      events: [
        { id: 'theme_a:entry', partId: 'guitar', voiceId: 'theme_a:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, motifId: 'counter_theme' },
        { id: 'theme_a:rest', partId: 'guitar', voiceId: 'theme_a:guitar', startBeat: beat(1), durationBeats: beat(2), kind: 'rest' },
        { id: 'theme_a:boundary', partId: 'guitar', voiceId: 'theme_a:guitar', startBeat: beat(3), durationBeats: beat(1), kind: 'note', midi: 62 },
        ...(drumPart ? [{ id: 'theme_a:drum-hit', partId: 'drums', voiceId: 'theme_a:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'kick' }] : [])
      ],
      harmony: [],
      motifs: [{ motifId: 'counter_theme', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['theme_a:entry'] }],
      grooveMap: [],
      transition: { toOccurrenceId: 'theme_b', intent: planDocument.musicalPlan.occurrences[0].transitionIntent, eventIds: ['theme_a:boundary', 'theme_b:entry'] }
    },
    {
      ...common,
      occurrenceId: 'theme_b',
      voices: [{ id: 'theme_b:guitar', partId: 'guitar', name: 'Guitar', kind: 'pitched' }],
      events: [
        { id: 'theme_b:entry', partId: 'guitar', voiceId: 'theme_b:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 64, motifId: 'counter_theme' },
        { id: 'theme_b:rest', partId: 'guitar', voiceId: 'theme_b:guitar', startBeat: beat(1), durationBeats: beat(2), kind: 'rest' },
        { id: 'theme_b:end', partId: 'guitar', voiceId: 'theme_b:guitar', startBeat: beat(3), durationBeats: beat(1), kind: 'note', midi: 60 }
      ],
      harmony: [],
      motifs: [{ motifId: 'counter_theme', startBeat: beat(0), durationBeats: beat(1), relation: 'variation', eventIds: ['theme_b:entry'] }],
      grooveMap: [],
      ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['theme_b:end'] }
    }
  ];
  const composition = assembleCompositionV3({
    planDocument, planRevisionId, planSha256, runId, planReviewId: 'citation_repair_review', units,
    title: planDocument.title, reviewState: 'review_required'
  });
  return { planDocument, composition };
}

function evidenceFor(request, value, overrides = {}) {
  return {
    requestSha256: request.providerRequestSha256,
    requestedModel: 'gpt-6-luna',
    model: 'gpt-6-luna-2026-09-22',
    resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna',
    reasoningEffort: 'max',
    maxOutputTokens: 128000,
    responseStream: true,
    responseFormat: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true },
    input: request.input,
    instructions: request.instructions,
    startedAt: '2026-09-29T12:00:00.000Z',
    dispatchedAt: '2026-09-29T12:00:01.000Z',
    completedAt: '2026-09-29T12:00:02.000Z',
    responseId: 'resp_citation_repair_fixture',
    httpStatus: 200,
    status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
    ...overrides
  };
}

function actualProviderRequestSha256(request) {
  return hash({
    model: 'serviceroad-coproducer-luna',
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: 128000,
    store: false,
    stream: true,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true } }
  });
}

function makeSource({ composition, planDocument, failPartRole = false, addUnscheduledMotif = false, completeMotif = false, promptEncodingVersion = 1 } = {}) {
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition, promptEncodingVersion });
  const requirementAssessments = request.requirements.map(item => {
    let eventIds = [];
    if (item.kind === 'part_role') eventIds = item.partId === 'guitar' ? ['theme_a:entry', 'theme_b:entry']
      : item.partId === 'drums' ? ['theme_a:drum-hit'] : [];
    else if (item.kind === 'occurrence_harmony') eventIds = [item.occurrenceId === 'theme_a' ? 'theme_a:entry' : 'theme_b:entry'];
    else if (item.kind === 'occurrence_transition') eventIds = ['theme_a:boundary', 'theme_b:entry'];
    else if (item.kind === 'motif_realization') eventIds = item.motifId === 'unused_idea'
      ? ['theme_a:entry']
      : completeMotif ? ['theme_a:entry', 'theme_b:entry'] : ['theme_a:entry'];
    else if (item.kind === 'ending_realization') eventIds = ['theme_b:end'];
    const isFailed = failPartRole && item.kind === 'part_role' && item.partId === 'guitar';
    return {
      requirementId: item.requirementId,
      status: isFailed ? 'fail' : 'pass',
      eventIds,
      reason: isFailed ? 'Keep this source finding unchanged.' : `The score events support ${item.intent}.`
    };
  });
  const hasFailure = requirementAssessments.some(item => item.status !== 'pass') || failPartRole;
  const value = {
    status: hasFailure ? 'review_required' : 'pass',
    requirementAssessments,
    issues: failPartRole ? ['Retain this independent issue.'] : []
  };
  const evidence = evidenceFor(request, value);
  return { request, value, evidence };
}

function buildRepair(source, context, options = {}) {
  return buildCompositionPlanConformanceCitationRepairRequest({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, ...options
  });
}

function repairValue(repairRequest, additions) {
  return {
    planSha256: repairRequest.planSha256,
    compositionSha256: repairRequest.compositionSha256,
    sourceRequestSha256: repairRequest.sourceRequestSha256,
    sourceEvidenceSha256: repairRequest.sourceEvidenceSha256,
    sourceOutputTextSha256: repairRequest.sourceOutputTextSha256,
    sourceAssessmentSha256: repairRequest.sourceAssessmentSha256,
    ...(repairRequest.citationSanitizationSha256 ? { citationSanitizationSha256: repairRequest.citationSanitizationSha256 } : {}),
    ...(repairRequest.baseAssessmentSha256 ? { baseAssessmentSha256: repairRequest.baseAssessmentSha256 } : {}),
    additions
  };
}

function validateRepair({ context, source, repairRequest, value, baseAssessment = source.value, sanitization = null, repairEvidence = evidenceFor(repairRequest, value) }) {
  return validateCompositionPlanConformanceCitationRepairResponse({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    sourceValue: source.value, sourceEvidence: source.evidence,
    baseAssessment, sanitization,
    repairRequest, repairValue: value, repairEvidence
  });
}

test('Metal-like missing motif occurrence citation is repaired by appending an existing event ID only', () => {
  const context = fixture();
  const source = makeSource(context);
  const originalBytes = JSON.stringify(source.value);
  const repairRequest = buildRepair(source, context);
  const motifRequirementId = '/musicalPlan/motifs/0/description';
  assert.deepEqual(repairRequest.missingPassingCoverage.map(item => item.requirementId), [motifRequirementId]);
  assert.deepEqual(repairRequest.missingPassingCoverage[0].candidateEventIds, ['theme_b:entry']);
  assert.equal(repairRequest.sourceRequestSha256, source.request.providerRequestSha256);
  assert.equal(repairRequest.providerRequestSha256, actualProviderRequestSha256(repairRequest));
  assert.equal(repairRequest.sourceOutputTextSha256, sha256Hex(JSON.stringify(source.value)));
  assert.equal(JSON.stringify(source.value), originalBytes);
  assert.equal('uniqueItems' in repairRequest.schema.properties.additions.items.properties.addEventIds, false);

  const value = repairValue(repairRequest, [{ requirementId: motifRequirementId, addEventIds: ['theme_b:entry'] }]);
  const envelope = validateRepair({ context, source, repairRequest, value });
  assert.equal(envelope.status, 'pass');
  assert.equal(envelope.sourceEvidenceSha256, hash(source.evidence));
  assert.equal(envelope.mergedAssessmentSha256, hash(envelope.assessment));
  assert.deepEqual(envelope.assessment.requirementAssessments.find(item => item.requirementId === motifRequirementId).eventIds, ['theme_a:entry', 'theme_b:entry']);
  const report = buildCompositionPlanConformanceCitationRepairReport({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    sourceValue: source.value, sourceEvidence: source.evidence,
    repairRequest, repairValue: value, repairEvidence: evidenceFor(repairRequest, value)
  });
  assert.equal(report.contractVersion, 1);
  assert.equal(report.evidenceSha256, envelope.sourceEvidenceSha256);
  assert.equal(report.assessment.status, 'pass');
  assert.equal(report.citationRepair.mergedAssessmentSha256, envelope.mergedAssessmentSha256);
  assert.deepEqual(report.failedOccurrenceIds, []);
  assert.equal(JSON.stringify(source.value), originalBytes);
});

test('known wrong-part citation is removed exactly and the source report remains byte-for-byte intact', () => {
  const context = fixture({ drumPart: true });
  const source = makeSource({ ...context, completeMotif: true });
  const bass = source.value.requirementAssessments.find(item => item.requirementId === '/musicalPlan/parts/0/role');
  bass.eventIds.push('theme_a:drum-hit');
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const sourceBytes = JSON.stringify(source.value);
  const sourceEvidenceBytes = JSON.stringify(source.evidence);

  const sanitized = sanitizeCompositionPlanConformanceCitations({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence
  });
  assert.equal(sanitized.changed, true);
  assert.deepEqual(sanitized.assessment.requirementAssessments.find(item => item.requirementId === bass.requirementId).eventIds,
    ['theme_a:entry', 'theme_b:entry']);
  assert.deepEqual(sanitized.audit.removed, [{
    requirementId: bass.requirementId,
    eventId: 'theme_a:drum-hit',
    reason: 'event_part_id_mismatch',
    expectedPartId: 'guitar',
    occurrenceIds: ['theme_a', 'theme_b'],
    actualPartId: 'drums',
    actualOccurrenceId: 'theme_a'
  }]);
  const report = buildCompositionPlanConformanceCitationSanitizationReport({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, sanitization: sanitized
  });
  assert.equal(report.status, 'pass');
  assert.deepEqual(report.citationSanitization, sanitized.audit);
  assert.equal(JSON.stringify(source.value), sourceBytes);
  assert.equal(JSON.stringify(source.evidence), sourceEvidenceBytes);
});

test('sanitization preserves source negative verdicts, reasons, and issues', () => {
  const context = fixture({ drumPart: true });
  const source = makeSource({ ...context, failPartRole: true, completeMotif: true });
  const bass = source.value.requirementAssessments.find(item => item.requirementId === '/musicalPlan/parts/0/role');
  bass.eventIds.push('theme_a:drum-hit');
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const before = structuredClone(source.value);
  const sanitized = sanitizeCompositionPlanConformanceCitations({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence
  });
  const report = buildCompositionPlanConformanceCitationSanitizationReport({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, sanitization: sanitized
  });
  assert.equal(report.status, 'review_required');
  assert.deepEqual(report.assessment.issues, before.issues);
  assert.deepEqual(report.assessment.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })),
    before.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })));
  assert.deepEqual(report.assessment.requirementAssessments.find(item => item.requirementId === bass.requirementId).eventIds, ['theme_a:entry', 'theme_b:entry']);
  assert.deepEqual(source.value, before);
});

test('an unknown source citation can be audited away only from an already negative assessment', () => {
  const context = fixture();
  const source = makeSource({ ...context, failPartRole: true, completeMotif: true });
  const failedRole = source.value.requirementAssessments.find(item => item.requirementId === '/musicalPlan/parts/0/role');
  failedRole.eventIds.push('verse_2:b09-app1');
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const before = structuredClone(source.value), sourceBytes = JSON.stringify(source.value);
  const sanitized = sanitizeCompositionPlanConformanceCitations({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence
  });
  assert.equal(sanitized.changed, true);
  assert.deepEqual(sanitized.audit.removed, [{
    requirementId: failedRole.requirementId,
    eventId: 'verse_2:b09-app1',
    reason: 'score_event_not_found',
    expectedPartId: 'guitar',
    occurrenceIds: ['theme_a', 'theme_b'],
    actualPartId: null,
    actualOccurrenceId: null
  }]);
  const report = buildCompositionPlanConformanceCitationSanitizationReport({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, sanitization: sanitized
  });
  assert.equal(report.status, 'review_required');
  assert.deepEqual(report.assessment.issues, before.issues);
  assert.deepEqual(report.assessment.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })),
    before.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })));
  assert.equal(JSON.stringify(source.value), sourceBytes);
});

test('all-out-of-scope citations stay nonpassing and become eligible only for missing-coverage repair', () => {
  const context = fixture({ drumPart: true });
  const source = makeSource(context);
  const bass = source.value.requirementAssessments.find(item => item.requirementId === '/musicalPlan/parts/0/role');
  bass.eventIds = ['theme_a:drum-hit'];
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const sanitized = sanitizeCompositionPlanConformanceCitations({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence
  });
  assert.deepEqual(sanitized.assessment.requirementAssessments.find(item => item.requirementId === bass.requirementId).eventIds, []);
  assert.throws(() => buildCompositionPlanConformanceCitationSanitizationReport({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, sanitization: sanitized
  }), /must cite written score events/);
  const repairRequest = buildCompositionPlanConformanceCitationRepairRequest({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence, baseAssessment: sanitized.assessment, sanitization: sanitized.audit
  });
  assert.deepEqual(repairRequest.missingPassingCoverage.find(item => item.requirementId === bass.requirementId).candidateEventIds, ['theme_a:entry']);
  assert.equal(repairRequest.citationSanitizationSha256, hash(sanitized.audit));
  assert.equal(repairRequest.baseAssessmentSha256, hash(sanitized.assessment));
});

test('sanitization rejects unknown or missing authority and audits stable duplicate normalization', () => {
  const context = fixture({ drumPart: true });
  const base = makeSource(context);
  const prepare = mutate => {
    const source = structuredClone(base);
    mutate(source.value);
    source.evidence.output[0].content[0].text = JSON.stringify(source.value);
    return source;
  };
  const invalidSource = source => sanitizeCompositionPlanConformanceCitations({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    value: source.value, evidence: source.evidence
  });
  assert.throws(() => invalidSource(prepare(value => value.requirementAssessments[0].eventIds.push('missing-event'))), /not present in the exact composition score/);
  const duplicate = prepare(value => {
    const ids = value.requirementAssessments[0].eventIds;
    ids.push(ids[0], ids[0]);
  });
  const original = structuredClone(duplicate.value), row = original.requirementAssessments[0];
  const normalized = invalidSource(duplicate);
  assert.equal(normalized.changed, true);
  assert.deepEqual(duplicate.value, original, 'retained provider assessment stays unchanged');
  assert.deepEqual(normalized.assessment, base.value, 'only repeated IDs are normalized');
  assert.deepEqual(normalized.audit.deduplicated, [row.eventIds.length - 2, row.eventIds.length - 1].map(duplicateSourceIndex => ({
    requirementId: row.requirementId, eventId: row.eventIds[0], firstSourceIndex: 0, duplicateSourceIndex
  })));
  assert.deepEqual(normalized.audit.removed, []);
  const { auditSha256, ...auditCore } = normalized.audit;
  assert.equal(auditSha256, sha256Hex(stableJson(auditCore)));
  assert.throws(() => invalidSource(prepare(value => value.requirementAssessments.pop())), /missing one or more required Plan rows/);
});

test('citation repair preserves every negative status, reason, issue, and the overall negative verdict', () => {
  const context = fixture();
  const source = makeSource({ ...context, failPartRole: true });
  const original = structuredClone(source.value);
  const repairRequest = buildRepair(source, context);
  const id = '/musicalPlan/motifs/0/description';
  const envelope = validateRepair({ context, source, repairRequest, value: repairValue(repairRequest, [{ requirementId: id, addEventIds: ['theme_b:entry'] }]) });
  assert.equal(envelope.status, 'review_required');
  assert.deepEqual(envelope.assessment.issues, original.issues);
  for (const before of original.requirementAssessments) {
    const after = envelope.assessment.requirementAssessments.find(item => item.requirementId === before.requirementId);
    assert.equal(after.status, before.status);
    assert.equal(after.reason, before.reason);
    if (before.requirementId !== id) assert.deepEqual(after.eventIds, before.eventIds);
  }
  assert.equal(source.value.status, original.status);
  assert.deepEqual(source.value, original);
});

test('repair is ineligible when a passing requirement has no qualifying score event', () => {
  const context = fixture({ optionalPart: true });
  const source = makeSource(context);
  const item = source.value.requirementAssessments.find(entry => entry.requirementId === '/musicalPlan/parts/1/role');
  item.eventIds = [];
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  assert.throws(() => buildRepair(source, context), /no existing score events/);
});

test('unscheduled motif cannot be repaired into a passing realization', () => {
  const context = fixture({ addUnscheduledMotif: true });
  const source = makeSource({ ...context, addUnscheduledMotif: true });
  assert.throws(() => buildRepair(source, context), /not invalid solely because citation coverage is missing|no existing score events/);
});

test('repair rejects invented, out-of-scope, duplicate, repeated, or missing event citations', () => {
  const context = fixture();
  const source = makeSource(context);
  const repairRequest = buildRepair(source, context);
  const motifId = '/musicalPlan/motifs/0/description';
  const mutateAndValidate = value => validateRepair({ context, source, repairRequest, value });

  assert.throws(() => mutateAndValidate(repairValue(repairRequest, [{ requirementId: motifId, addEventIds: ['fictional:event'] }])), /absent from the exact saved score/);
  const harmonicSource = structuredClone(source);
  const harmonyId = '/musicalPlan/occurrences/0/harmonicIntent';
  harmonicSource.value.requirementAssessments.find(item => item.requirementId === harmonyId).eventIds = [];
  harmonicSource.evidence.output[0].content[0].text = JSON.stringify(harmonicSource.value);
  const harmonicRequest = buildRepair(harmonicSource, context);
  assert.throws(() => validateRepair({
    context, source: harmonicSource, repairRequest: harmonicRequest,
    value: repairValue(harmonicRequest, [
      { requirementId: harmonyId, addEventIds: ['theme_b:entry'] },
      { requirementId: motifId, addEventIds: ['theme_b:entry'] }
    ])
  }), /outside the Plan occurrence requirement/);
  assert.throws(() => mutateAndValidate(repairValue(repairRequest, [{ requirementId: motifId, addEventIds: ['theme_b:entry', 'theme_b:entry'] }])), /repeats an event ID/);
  assert.throws(() => validateRepair({ context, source: harmonicSource, repairRequest: harmonicRequest, value: repairValue(harmonicRequest, [
    { requirementId: harmonyId, addEventIds: ['theme_a:entry'] },
    { requirementId: harmonyId, addEventIds: ['theme_a:boundary'] }
  ]) }), /duplicated in the repair/);
  assert.throws(() => mutateAndValidate(repairValue(repairRequest, [])), /exactly one additions item/);
});

test('changed Plan, score, source bytes, source verdict, or source reason invalidates the repair pins', () => {
  const context = fixture();
  const source = makeSource(context);
  const repairRequest = buildRepair(source, context);
  const motifId = '/musicalPlan/motifs/0/description';
  const value = repairValue(repairRequest, [{ requirementId: motifId, addEventIds: ['theme_b:entry'] }]);
  const validate = overrides => validateCompositionPlanConformanceCitationRepairResponse({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    sourceValue: source.value, sourceEvidence: source.evidence, repairRequest,
    repairValue: value, repairEvidence: evidenceFor(repairRequest, value), ...overrides
  });

  const changedComposition = structuredClone(context.composition);
  changedComposition.events.find(event => event.id === 'theme_b:entry').midi = 65;
  assert.throws(() => validate({ composition: changedComposition }), /no longer matches|exact approved Plan and score/);
  const changedPlan = structuredClone(context.planDocument);
  changedPlan.musicalPlan.occurrences[0].harmonicIntent += ' Add an upper neighbor.';
  assert.throws(() => buildCompositionPlanConformanceCitationRepairRequest({
    request: source.request, planDocument: changedPlan, composition: context.composition,
    value: source.value, evidence: source.evidence
  }), /does not exactly match|does not match the exact approved Plan/);
  const changedSourceValue = structuredClone(source.value);
  changedSourceValue.requirementAssessments[0].reason += ' edited';
  assert.throws(() => validate({ sourceValue: changedSourceValue }), /does not match the exact retained provider output_text/);
  const changedSourceVerdict = structuredClone(source.value);
  changedSourceVerdict.status = 'review_required';
  assert.throws(() => validate({ sourceValue: changedSourceVerdict }), /does not match the exact retained provider output_text/);
  const changedSourceBytes = structuredClone(source.evidence);
  changedSourceBytes.output[0].content[0].text = JSON.stringify({ ...source.value, status: 'review_required' });
  assert.throws(() => validate({ sourceEvidence: changedSourceBytes }), /does not match the exact retained provider output_text/);
  const changedRequest = structuredClone(repairRequest);
  changedRequest.sourceEvidenceSha256 = 'a'.repeat(64);
  assert.throws(() => validate({ repairRequest: changedRequest }), /does not exactly match/);
  const changedVerdict = structuredClone(value);
  changedVerdict.status = 'review_required';
  const changedEvidence = evidenceFor(repairRequest, changedVerdict);
  assert.throws(() => validateCompositionPlanConformanceCitationRepairResponse({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    sourceValue: source.value, sourceEvidence: source.evidence,
    repairRequest, repairValue: changedVerdict, repairEvidence: changedEvidence
  }), /only the exact SHA pins and additions|does not match|citation repair/);
});

test('a source report with complete passing citations is not eligible for repair', () => {
  const context = fixture();
  const source = makeSource({ ...context, completeMotif: true });
  assert.throws(() => buildRepair(source, context), /no missing passing citation coverage/);
});

test('repair response requires exact source SHA pins and completed max-reasoning evidence', () => {
  const context = fixture();
  const source = makeSource(context);
  const repairRequest = buildRepair(source, context);
  const motifId = '/musicalPlan/motifs/0/description';
  const value = repairValue(repairRequest, [{ requirementId: motifId, addEventIds: ['theme_b:entry'] }]);
  const wrongPin = structuredClone(value);
  wrongPin.sourceAssessmentSha256 = 'b'.repeat(64);
  assert.throws(() => validateRepair({ context, source, repairRequest, value: wrongPin }), /does not match the pinned/);
  const badModelEvidence = evidenceFor(repairRequest, value, { resolvedModel: 'gpt-6-astra-2026-09-22' });
  assert.throws(() => validateCompositionPlanConformanceCitationRepairResponse({
    request: source.request, planDocument: context.planDocument, composition: context.composition,
    sourceValue: source.value, sourceEvidence: source.evidence, repairRequest, repairValue: value,
    repairEvidence: badModelEvidence
  }), /completed GPT-6 Luna Max/);
});

test('legacy citation-repair requests retain golden bytes with and without sanitization', () => {
  const expected = [
    {
      request: '1249d1d4eae6db249fa03cd6a19257398e453adf5fc0c81d0c025d952f9438a2',
      input: '12dbfe2c1a7b7536150abe9b21cf85e9e5fa2b1c662b47f1edce4c6ac8d4dcd9',
      instructions: 'cc1246f30045dd641bccb1a23eebafd6d4fe5b54458a5410f39154264b69513a',
      schema: '159fa99b6e5147909ed368ae5f5a734111d43193aeb55787e86c799260acb912',
      provider: '6d629ab57e7584b29993cd3549d1b5f72ef02a1322c64bf7df57393d0f93c57c'
    },
    {
      request: 'b0ac7b2a99180866614943ed73a4109a9ee6c6703c6450e7b8f9d38cabfaa736',
      input: '0f520d405b0a1e21463cd7798b4a9ca26d757627d407130d5c88962fe736b05e',
      instructions: 'cc1246f30045dd641bccb1a23eebafd6d4fe5b54458a5410f39154264b69513a',
      schema: '069e157236e9b35e83ad1010d75e07cb784ebaf80109b714c92b8ecb6b2ef3f3',
      provider: 'e331f5715690af0fc335b8cafbdb752e7db02f22f903e9fc0c7201da9b66ef60'
    }
  ];
  for (const sanitize of [false, true]) {
    const context = fixture({ drumPart: sanitize }), source = makeSource(context);
    if (sanitize) {
      source.value.requirementAssessments[0].eventIds = ['theme_a:drum-hit'];
      source.evidence.output[0].content[0].text = JSON.stringify(source.value);
    }
    const cleaned = sanitize ? sanitizeCompositionPlanConformanceCitations({ ...context, ...source }) : null;
    const options = cleaned ? { baseAssessment: cleaned.assessment, sanitization: cleaned.audit } : {};
    const request = buildRepair(source, context, options);
    const explicit = buildRepair(source, context, { ...options, citationRepairPromptVersion: 1 });
    assert.equal(JSON.stringify(request), JSON.stringify(explicit));
    assert.equal(Object.hasOwn(request, 'citationRepairPromptVersion'), false);
    assert.equal(Object.hasOwn(request.input, 'citationRepairPromptVersion'), false);
    assert.deepEqual({
      request: hash(request), input: hash(request.input), instructions: hash(request.instructions),
      schema: hash(request.schema), provider: request.providerRequestSha256
    }, expected[Number(sanitize)]);
  }
});

function assertPortableSchema(schema) {
  const supportedKeywords = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum']);
  assert.ok(Object.keys(schema).every(key => supportedKeywords.has(key)), 'provider schema uses only portable strict keywords');
  if (schema.type === 'object') {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    Object.values(schema.properties).forEach(assertPortableSchema);
  }
  if (schema.type === 'array') assertPortableSchema(schema.items);
}

test('V2 provider schema uses exact singleton SHA enums and only portable strict keywords', () => {
  for (const sanitize of [false, true]) {
    const context = fixture({ drumPart: sanitize }), source = makeSource(context);
    if (sanitize) {
      source.value.requirementAssessments[0].eventIds = ['theme_a:drum-hit'];
      source.evidence.output[0].content[0].text = JSON.stringify(source.value);
    }
    const cleaned = sanitize ? sanitizeCompositionPlanConformanceCitations({ ...context, ...source }) : null;
    const request = buildRepair(source, context, {
      citationRepairPromptVersion: 2,
      ...(cleaned ? { baseAssessment: cleaned.assessment, sanitization: cleaned.audit } : {})
    });
    assert.equal(request.citationRepairPromptVersion, 2);
    assert.equal(request.input.citationRepairPromptVersion, 2);
    assertPortableSchema(request.schema);
    const pins = Object.entries(request.schema.properties).filter(([key]) => key.endsWith('Sha256'));
    assert.equal(pins.length, sanitize ? 8 : 6);
    for (const [key, property] of pins) assert.deepEqual(property, { type: 'string', enum: [request[key]] });
    assert.deepEqual(request.schema.properties.additions.items.properties.requirementId.enum,
      request.missingPassingCoverage.map(item => item.requirementId));
    assert.equal(request.providerRequestSha256, actualProviderRequestSha256(request));
    assert.deepEqual(request.input.originalConformanceInput, source.request.input);
    assert.deepEqual(request.input.originalConformanceRequirements, source.request.requirements);
    assert.equal(request.input.originalConformanceInstructions, source.request.instructions);
  }
});

test('V2 rebases exact packed score and historical embedded Plan decoding without discarding context', () => {
  const context = fixture();
  context.planDocument.composition = structuredClone(context.composition);
  // Preserve a historical subset with repeated and older records, independent of the current score.
  context.planDocument.composition.events = [
    structuredClone(context.composition.events[3]), structuredClone(context.composition.events[0]),
    { ...structuredClone(context.composition.events[0]), midi: 67 }, structuredClone(context.composition.events[0])
  ];
  context.composition.provenance.approvedPlanDocument = structuredClone(context.planDocument);
  context.composition.sourceIntegrity.canonicalDocumentSha256 = hash(context.planDocument);
  const source = makeSource({ ...context, promptEncodingVersion: 5 });
  const request = buildRepair(source, context, { citationRepairPromptVersion: 2 });
  const input = request.input.originalConformanceInput;
  assert.equal(input.composition.eventTable.encoding, 'exact_event_table_v1');
  assert.deepEqual(decodeCompositionEventTable(input.composition.eventTable), context.composition.events);
  assert.deepEqual(decodeApprovedPlanPrompt({
    approvedPlan: input.approvedPlan, approvedPlanEncoding: input.approvedPlanEncoding,
    score: input.composition, eventEncoding: input.eventEncoding
  }), context.planDocument);
  for (const text of ['originalConformanceInput.composition.eventTable', 'originalConformanceInput.composition.events',
    'originalConformanceInput.approvedPlan', 'originalConformanceInput.authoredPartDirectionFacts',
    'score_event_records_v2', '{ref: i}', '{inline: event}', 'global-index order', 'Requirement IDs remain']) {
    assert.ok(request.instructions.includes(text), text);
  }
  assert.deepEqual(request.input.originalConformanceInput, source.request.input);
});

test('V2 keeps every scoped event and lets completed review choose a non-first real boundary witness', () => {
  const context = fixture({ drumPart: true });
  const boundary = context.composition.events.find(event => event.id === 'theme_a:boundary');
  boundary.kind = 'rest';
  delete boundary.midi;
  context.composition.events.find(event => event.id === 'theme_a:drum-hit').durationBeats = beat(4);
  const source = makeSource({ ...context, completeMotif: true, failPartRole: true });
  const id = '/musicalPlan/occurrences/0/transitionIntent';
  source.value.requirementAssessments.find(row => row.requirementId === id).eventIds = ['theme_a:entry'];
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const sourceBytes = JSON.stringify(source), request = buildRepair(source, context, { citationRepairPromptVersion: 2 });
  assert.deepEqual(request.missingPassingCoverage.map(row => row.requirementId), [id]);
  const gap = request.missingPassingCoverage[0];
  assert.equal(Object.hasOwn(gap, 'candidateEventIds'), false);
  assert.deepEqual(gap.scopedEventRecords, context.composition.events);
  assert.deepEqual(gap.occurrenceBoundaries, [
    { occurrenceId: 'theme_a', startBeat: beat(0), endBeat: beat(4) },
    { occurrenceId: 'theme_b', startBeat: beat(4), endBeat: beat(8) }
  ]);
  assert.deepEqual(gap.existingEventIds, ['theme_a:entry']);
  assert.match(request.instructions, /real written rest may witness/);
  for (const outgoing of ['theme_a:boundary', 'theme_a:drum-hit']) {
    const value = repairValue(request, [{ requirementId: id, addEventIds: [outgoing, 'theme_b:entry'] }]);
    const envelope = validateRepair({ context, source, repairRequest: request, value });
    assert.equal(envelope.citationRepairPromptVersion, 2);
    assert.equal(envelope.status, 'review_required');
    assert.deepEqual(envelope.assessment.issues, source.value.issues);
    assert.deepEqual(envelope.assessment.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })),
      source.value.requirementAssessments.map(({ requirementId, status, reason }) => ({ requirementId, status, reason })));
    assert.deepEqual(envelope.assessment.requirementAssessments.find(row => row.requirementId === id).eventIds,
      ['theme_a:entry', outgoing, 'theme_b:entry']);
  }
  assert.equal(JSON.stringify(source), sourceBytes);
});

test('V2 preserves server-side bounds, exact eligible rows, scope, duplicate and verdict rejection', () => {
  const context = fixture({ drumPart: true }), source = makeSource(context);
  const harmonyId = '/musicalPlan/occurrences/0/harmonicIntent', motifId = '/musicalPlan/motifs/0/description';
  source.value.requirementAssessments.find(row => row.requirementId === harmonyId).eventIds = [];
  source.evidence.output[0].content[0].text = JSON.stringify(source.value);
  const request = buildRepair(source, context, { citationRepairPromptVersion: 2 });
  const additions = [
    { requirementId: harmonyId, addEventIds: ['theme_a:entry'] },
    { requirementId: motifId, addEventIds: ['theme_b:entry'] }
  ];
  const valid = repairValue(request, additions);
  assert.equal(validateRepair({ context, source, repairRequest: request, value: valid }).status, 'pass');
  const check = (mutate, pattern) => {
    const value = structuredClone(valid);
    mutate(value);
    assert.throws(() => validateRepair({ context, source, repairRequest: request, value }), pattern);
  };
  check(value => { value.sourceAssessmentSha256 = 'a'.repeat(64); }, /does not match the pinned/);
  for (const field of ['status', 'reason', 'issues']) check(value => { value[field] = 'changed'; }, /only the exact SHA pins/);
  check(value => { value.additions[0].status = 'pass'; }, /malformed fields/);
  check(value => { value.additions[0].addEventIds = ['invented:event']; }, /absent from the exact saved score/);
  check(value => { value.additions[0].addEventIds = ['theme_b:entry']; }, /outside the Plan occurrence/);
  check(value => { value.additions[1].addEventIds = ['theme_a:entry']; }, /not repeat original citations/);
  check(value => { value.additions[1].addEventIds = ['theme_b:entry', 'theme_b:entry']; }, /repeats an event ID/);
  check(value => { value.additions[1].requirementId = harmonyId; }, /duplicated in the repair/);
  check(value => { value.additions[1].requirementId = '/musicalPlan/ending/intent'; }, /ineligible requirement/);
  check(value => { value.additions.pop(); }, /exactly one additions item/);
  for (const ids of [[], [''], ['x'.repeat(193)], [12], Array(100001).fill('theme_b:entry')]) {
    check(value => { value.additions[1].addEventIds = ids; }, /malformed fields/);
  }
});

test('V2 requires genuine completed response and untouched retained output text', () => {
  const context = fixture(), source = makeSource(context), request = buildRepair(source, context, { citationRepairPromptVersion: 2 });
  const value = repairValue(request, [{ requirementId: '/musicalPlan/motifs/0/description', addEventIds: ['theme_b:entry'] }]);
  for (const overrides of [
    { status: 'incomplete' }, { status: 'failed' }, { httpStatus: 500 }, { completedAt: null }, { responseId: '' },
    { reasoningEffort: 'low' }, { responseStream: false }, { requestedModel: 'gpt-6-astra' },
    { output: [{ type: 'message', status: 'in_progress', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] },
    { output: [{ type: 'message', status: 'completed', content: [] }] },
    { output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: '{broken' }] }] },
    { output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify({ ...value, additions: [] }) }] }] }
  ]) {
    assert.throws(() => validateRepair({ context, source, repairRequest: request, value, repairEvidence: evidenceFor(request, value, overrides) }),
      error => error.code === 'composition_conformance_citation_repair_evidence_invalid');
  }
  const partialSource = structuredClone(source);
  partialSource.evidence.status = 'incomplete';
  assert.throws(() => buildRepair(partialSource, context, { citationRepairPromptVersion: 2 }), /completed/);
});

test('repair prompt version is opt-in and tampering cannot reinterpret historical evidence', () => {
  const context = fixture(), source = makeSource(context);
  for (const unsupported of [0, 3, '2', null]) {
    assert.throws(() => buildRepair(source, context, { citationRepairPromptVersion: unsupported }), /version is unsupported/);
  }
  for (const version of [1, 2]) {
    const request = buildRepair(source, context, { citationRepairPromptVersion: version });
    const value = repairValue(request, [{ requirementId: '/musicalPlan/motifs/0/description', addEventIds: ['theme_b:entry'] }]);
    const evidence = evidenceFor(request, value);
    for (const mutate of [
      req => { req.input.citationRepairPromptVersion = version === 1 ? 2 : 1; },
      req => { req.input.citationRepairPromptVersion = null; },
      req => { req.citationRepairPromptVersion = version === 1 ? 2 : 1; },
      ...(version === 2 ? [req => { delete req.input.citationRepairPromptVersion; }, req => { delete req.citationRepairPromptVersion; }] : [])
    ]) {
      const changed = structuredClone(request);
      mutate(changed);
      assert.throws(() => validateRepair({ context, source, repairRequest: changed, value, repairEvidence: evidence }),
        /does not exactly match|version is unsupported/);
    }
  }
});
