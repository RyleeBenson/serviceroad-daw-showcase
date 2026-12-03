import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { qualifyPlanConformance } from '../scripts/run-phase-a-catalog.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));

function fixture({ drumPart = false } = {}) {
  const planDocument = {
    schemaVersion: 2,
    title: 'Catalog citation fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Instrumental piano',
      brief: 'A complete short piano composition.',
      durationSeconds: 0.5,
      parts: [
        { id: 'keys', name: 'Piano', role: 'Hold one clear, intentional note.', kind: 'pitched', required: true },
        ...(drumPart ? [{ id: 'drums', name: 'Drums', role: 'Add one quiet kick.', kind: 'percussion', required: false }] : [])
      ],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Use one settled C pitch.', recurringIdeaIds: ['single_note'], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [{ id: 'single_note', description: 'Introduce the single C note once.' }],
      lyrics: [],
      ending: { occurrenceId: 'ending', intent: 'Hold C through the exact final boundary.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const unit = {
    schemaVersion: 1,
    runId: 'catalog_citation_run',
    planRevisionId: 'catalog_citation_revision',
    planSha256,
    occurrenceId: 'ending',
    voices: [
      { id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' },
      ...(drumPart ? [{ id: 'ending:drums', partId: 'drums', name: 'Drums', kind: 'percussion' }] : [])
    ],
    events: [
      { id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, motifId: 'single_note' },
      ...(drumPart ? [{ id: 'ending:drum-pickup', partId: 'drums', voiceId: 'ending:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'kick' }] : [])
    ],
    harmony: [],
    motifs: [{ motifId: 'single_note', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['ending:entry'] }],
    grooveMap: [],
    ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['ending:entry'] }
  };
  const composition = assembleCompositionV3({
    planDocument, planRevisionId: unit.planRevisionId, planSha256, runId: unit.runId,
    planReviewId: 'catalog_citation_review', units: [unit], title: planDocument.title
  });
  return { planDocument, composition };
}

function providerEvidence(request, value) {
  const payload = {
    model: 'serviceroad-coproducer-luna',
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: 128000,
    store: false,
    stream: request.stream,
    text: { format: request.schema
      ? { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true }
      : { type: 'json_object' } }
  };
  const responseFormat = payload.text.format;
  return {
    requestSha256: hash(payload),
    requestedModel: 'gpt-6-luna', model: 'gpt-6-luna-2026-09-22', resolvedModel: 'gpt-6-luna-2026-09-22',
    deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max', maxOutputTokens: 128000,
    responseStream: request.stream, responseFormat, input: request.input, instructions: request.instructions,
    startedAt: '2026-09-29T15:00:00.000Z', dispatchedAt: '2026-09-29T15:00:01.000Z', completedAt: '2026-09-29T15:00:02.000Z',
    responseId: `resp-${request.sourceRequestSha256 ? 'repair' : 'source'}`, httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function sourceAssessment(request, { negative = false, wrongPartCitation = false, allWrongPartCitation = false } = {}) {
  const requirementAssessments = request.requirements.map(requirement => {
    const status = negative && requirement.kind === 'part_role' ? 'uncertain' : 'pass';
    const eventIds = requirement.kind === 'part_role'
      ? allWrongPartCitation && requirement.partId === 'keys' ? ['ending:drum-pickup']
        : allWrongPartCitation && requirement.partId === 'drums' ? ['ending:drum-pickup']
        : negative ? ['ending:entry']
        : wrongPartCitation && requirement.partId === 'keys' ? ['ending:entry', 'ending:drum-pickup']
          : wrongPartCitation && requirement.partId === 'drums' ? ['ending:drum-pickup']
            : []
      : ['ending:entry'];
    return {
      requirementId: requirement.requirementId,
      status,
      eventIds,
      reason: negative && requirement.kind === 'part_role' ? 'Keep the authored role uncertainty.' : `These written events support ${requirement.intent}.`
    };
  });
  return {
    status: negative ? 'review_required' : 'pass',
    requirementAssessments,
    issues: negative ? ['Retain the independent role concern.'] : []
  };
}

function responseForRepair(request, { malformed = false } = {}) {
  const requirementId = request.missingPassingCoverage[0].requirementId;
  return {
    planSha256: request.planSha256,
    compositionSha256: request.compositionSha256,
    sourceRequestSha256: request.sourceRequestSha256,
    sourceEvidenceSha256: request.sourceEvidenceSha256,
    sourceOutputTextSha256: request.sourceOutputTextSha256,
    sourceAssessmentSha256: request.sourceAssessmentSha256,
    ...(request.citationSanitizationSha256 ? { citationSanitizationSha256: request.citationSanitizationSha256 } : {}),
    ...(request.baseAssessmentSha256 ? { baseAssessmentSha256: request.baseAssessmentSha256 } : {}),
    additions: [{ requirementId, addEventIds: [request.missingPassingCoverage[0].candidateEventIds[0]] }],
    ...(malformed ? { status: 'pass' } : {})
  };
}

async function temporaryFolder() {
  return mkdtemp(path.join(os.tmpdir(), 'phase-a-catalog-citation-repair-'));
}

function runFor(context) {
  return { id: 'catalog_citation_run', state: { ...context, compositionSha256: hash(context.composition), attempts: [] } };
}

test('catalog qualification retains source and repair receipts separately and qualifies only the merged passing report', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture(), run = runFor(context), calls = [];
    const invoke = async request => {
      calls.push(structuredClone(request));
      const value = request.sourceRequestSha256
        ? responseForRepair(request)
        : sourceAssessment(request);
      const evidence = providerEvidence(request, value);
      assert.equal(evidence.requestSha256, request.providerRequestSha256);
      return { value, evidence };
    };
    const report = await qualifyPlanConformance({ folder, run, invoke });
    assert.equal(report.status, 'pass');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].sourceRequestSha256, undefined);
    assert.equal(calls[1].sourceRequestSha256, calls[0].providerRequestSha256);
    assert.equal(report.citationRepair.assessment.requirementAssessments[0].eventIds.includes('ending:entry'), true);

    const sourceFile = path.join(folder, `plan-conformance-v5-${report.compositionSha256}.json`);
    const repairFile = path.join(folder, `plan-conformance-citation-repair-v5-${report.compositionSha256}.json`);
    const savedSource = JSON.parse(await readFile(sourceFile, 'utf8'));
    const savedRepair = JSON.parse(await readFile(repairFile, 'utf8'));
    assert.deepEqual(savedSource.response.value, sourceAssessment(calls[0]));
    assert.deepEqual(savedRepair.response.value, responseForRepair(calls[1]));
    assert.equal(savedSource.response.value.requirementAssessments[0].eventIds.length, 0);
    assert.equal(savedRepair.response.evidence.requestSha256, calls[1].providerRequestSha256);
    const savedReport = JSON.parse(await readFile(path.join(folder, 'plan-conformance.json'), 'utf8'));
    assert.equal(savedReport.status, 'pass');
    assert.equal(savedReport.receiptFile, path.basename(sourceFile));
    assert.equal(savedReport.citationRepairReceiptFile, path.basename(repairFile));
    assert.equal(savedReport.citationRepair.mergedAssessmentSha256, report.citationRepair.mergedAssessmentSha256);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('catalog keeps a valid negative source review negative and does not request citation repair', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture(), run = runFor(context), calls = [];
    const invoke = async request => {
      calls.push(request);
      const value = sourceAssessment(request, { negative: true });
      return { value, evidence: providerEvidence(request, value) };
    };
    await assert.rejects(qualifyPlanConformance({ folder, run, invoke }), /needs corrections/);
    assert.equal(calls.length, 1);
    const sourcePath = path.join(folder, `plan-conformance-v5-${hash(context.composition)}.json`);
    const repairPath = path.join(folder, `plan-conformance-citation-repair-v5-${hash(context.composition)}.json`);
    const source = JSON.parse(await readFile(sourcePath, 'utf8'));
    const report = JSON.parse(await readFile(path.join(folder, 'plan-conformance.json'), 'utf8'));
    assert.equal(source.response.value.status, 'review_required');
    assert.equal(source.response.value.requirementAssessments[0].status, 'uncertain');
    assert.deepEqual(report.assessment.issues, source.response.value.issues);
    await assert.rejects(readFile(repairPath, 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('catalog removes a known foreign-part event citation without another provider call', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture({ drumPart: true }), run = runFor(context), calls = [];
    const invoke = async request => {
      calls.push(request);
      const value = sourceAssessment(request, { wrongPartCitation: true });
      return { value, evidence: providerEvidence(request, value) };
    };
    const report = await qualifyPlanConformance({ folder, run, invoke });
    assert.equal(report.status, 'pass');
    assert.equal(calls.length, 1);
    assert.deepEqual(report.citationSanitization.removed.map(item => [item.requirementId, item.eventId, item.reason]), [
      ['/musicalPlan/parts/0/role', 'ending:drum-pickup', 'event_part_id_mismatch']
    ]);
    const sourceFile = path.join(folder, `plan-conformance-v5-${report.compositionSha256}.json`);
    const source = JSON.parse(await readFile(sourceFile, 'utf8'));
    assert.ok(source.response.value.requirementAssessments[0].eventIds.includes('ending:drum-pickup'));
    const savedReport = JSON.parse(await readFile(path.join(folder, 'plan-conformance.json'), 'utf8'));
    assert.deepEqual(savedReport.citationSanitization, report.citationSanitization);
    assert.equal(savedReport.citationRepair, undefined);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('catalog sanitizes out-of-scope IDs before its single missing-coverage repair', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture({ drumPart: true }), run = runFor(context), calls = [];
    const invoke = async request => {
      calls.push(structuredClone(request));
      const value = request.sourceRequestSha256
        ? responseForRepair(request)
        : sourceAssessment(request, { allWrongPartCitation: true });
      return { value, evidence: providerEvidence(request, value) };
    };
    const report = await qualifyPlanConformance({ folder, run, invoke });
    assert.equal(report.status, 'pass');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].sourceRequestSha256, calls[0].providerRequestSha256);
    assert.equal(calls[1].citationSanitizationSha256, hash(report.citationSanitization));
    assert.deepEqual(report.citationSanitization.removed.map(item => item.eventId), ['ending:drum-pickup']);
    assert.deepEqual(report.assessment.requirementAssessments[0].eventIds, ['ending:entry']);
    const source = JSON.parse(await readFile(path.join(folder, `plan-conformance-v5-${report.compositionSha256}.json`), 'utf8'));
    const repair = JSON.parse(await readFile(path.join(folder, `plan-conformance-citation-repair-v5-${report.compositionSha256}.json`), 'utf8'));
    assert.deepEqual(source.response.value.requirementAssessments[0].eventIds, ['ending:drum-pickup']);
    assert.deepEqual(calls[1].input.sourceAssessment, source.response.value);
    assert.deepEqual(calls[1].input.sanitizedBaseAssessment.requirementAssessments[0].eventIds, []);
    assert.deepEqual(repair.response.value.additions[0].addEventIds, ['ending:entry']);
    assert.equal(report.citationRepair.sourceAssessmentSha256, hash(source.response.value));
    assert.equal(report.citationRepair.citationSanitization.auditSha256, report.citationSanitization.auditSha256);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('completed malformed citation repair is retained and never called again', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture(), run = runFor(context);
    let calls = 0;
    const invoke = async request => {
      calls += 1;
      const value = request.sourceRequestSha256
        ? responseForRepair(request, { malformed: true })
        : sourceAssessment(request);
      return { value, evidence: providerEvidence(request, value) };
    };
    await assert.rejects(qualifyPlanConformance({ folder, run, invoke }), /only the exact SHA pins and additions/);
    assert.equal(calls, 2);
    await assert.rejects(qualifyPlanConformance({ folder, run, invoke, retryFailed: true }), /only the exact SHA pins and additions/);
    assert.equal(calls, 2);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('citation repair retries only after explicit acknowledgement and remains capped at two attempts', async () => {
  const folder = await temporaryFolder();
  try {
    const context = fixture(), run = runFor(context), calls = [];
    const invoke = async request => {
      calls.push(structuredClone(request));
      if (request.sourceRequestSha256) throw new Error('mock repair transport interruption');
      const value = sourceAssessment(request);
      return { value, evidence: providerEvidence(request, value) };
    };
    await assert.rejects(qualifyPlanConformance({ folder, run, invoke }), /mock repair transport interruption/);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].sourceRequestSha256, calls[0].providerRequestSha256, 'attempt 1 is the source-bound citation-only repair');
    const repairIdentity = hash(calls[1]);
    const repairDirectory = path.join(folder, '.phase-a-catalog-review-store', repairIdentity);
    const attempt1Path = path.join(repairDirectory, 'attempt-1-failed.json');
    const attempt1Before = await readFile(attempt1Path, 'utf8');

    await assert.rejects(qualifyPlanConformance({ folder, run, invoke }), /Explicit acknowledgement is required/);
    assert.equal(calls.length, 2, 'default behavior does not redispatch the failed request');
    assert.equal(await readFile(attempt1Path, 'utf8'), attempt1Before, 'the original failed receipt is immutable');

    await assert.rejects(qualifyPlanConformance({ folder, run, invoke, retryFailed: true }), /mock repair transport interruption/);
    assert.equal(calls.length, 3, 'explicit --retry-failed dispatches one retry at the citation-repair stage');
    assert.equal(hash(calls[2]), repairIdentity, 'the retry is for the exact same pinned request');
    assert.equal(await readFile(attempt1Path, 'utf8'), attempt1Before, 'attempt 1 remains retained byte-for-byte');
    const attempt2Path = path.join(repairDirectory, 'attempt-2-failed.json');
    const attempt2 = JSON.parse(await readFile(attempt2Path, 'utf8'));
    assert.equal(attempt2.status, 'failed');
    assert.equal(attempt2.attempt, 2);
    assert.deepEqual(attempt2.request, calls[1]);

    await assert.rejects(qualifyPlanConformance({ folder, run, invoke, retryFailed: true }), /Both bounded catalog review attempts are already unresolved/);
    assert.equal(calls.length, 3, 'the durable store blocks a third provider attempt');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
