import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { qualifyPlanConformance } from '../scripts/run-phase-a-catalog.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { buildCompositionPlanConformanceRequest, deriveCompositionAuthoredPartDirectionFacts } from '../src/composition-plan-conformance.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const hash = value => sha256Hex(stableJson(value));

function planBase() {
  return {
    schemaVersion: 2,
    title: 'Prompt version fixture',
    musicalPlan: {
      schemaVersion: 1,
      style: 'Piano',
      brief: 'A single clear note with an intentional ending.',
      durationSeconds: 0.5,
      parts: [{ id: 'keys', name: 'Piano', role: 'Play the single C note.', kind: 'pitched', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(1), requiredPartIds: ['keys'],
        harmonicIntent: 'Use C as the settled final pitch.', recurringIdeaIds: ['single_note'], transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      meterMap: [{ atBeat: beat(0), numerator: 1, denominator: 4 }],
      motifs: [{ id: 'single_note', description: 'Introduce the single C note once.' }],
      lyrics: [],
      ending: { occurrenceId: 'ending', intent: 'Hold C through the exact final boundary.' },
      openChoices: []
    }
  };
}

function compositionFor(planDocument, suffix = 'current') {
  const planSha256 = hash(planDocument);
  const unit = {
    schemaVersion: 1,
    runId: `version_${suffix}_run`,
    planRevisionId: `version_${suffix}_revision`,
    planSha256,
    occurrenceId: 'ending',
    voices: [{ id: 'ending:keys', partId: 'keys', name: 'Piano', kind: 'pitched' }],
    events: [{ id: 'ending:entry', partId: 'keys', voiceId: 'ending:keys', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 60, motifId: 'single_note' }],
    harmony: [],
    motifs: [{ motifId: 'single_note', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['ending:entry'] }],
    grooveMap: [],
    ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['ending:entry'] }
  };
  return assembleCompositionV3({
    planDocument, planRevisionId: unit.planRevisionId, planSha256, runId: unit.runId,
    planReviewId: `version_${suffix}_review`, units: [unit], title: planDocument.title
  });
}

function context({ embedded = false } = {}) {
  const base = planBase();
  if (!embedded) return { planDocument: base, composition: compositionFor(base) };
  const earlierComposition = compositionFor(base, 'prior');
  const planDocument = { ...base, composition: earlierComposition };
  return { planDocument, composition: compositionFor(planDocument) };
}

test('historical v1-v4 conformance request payload hashes remain pinned', () => {
  const ctx=context({embedded:true});
  const expected={
    1:'9e2764abb2eb72ae6c0beaabdffd88a755119d03c9facf02ec26def5869e7e10',
    2:'b04dca115edd9e293d01fe49b5b01eb550717edfe23faf9c4b1d139e19ecc685',
    3:'9b04e05c0f85f4e97048eadee45e082c891d26d006b5f8fba06f69eb0927cd0e',
    4:'4ff902bb39dfb3c2a7aff344a7b2b18fbac4a2cdc60a74b8de12f02c459b7891'
  };
  for(const [version,sha256] of Object.entries(expected)){
    const request=buildCompositionPlanConformanceRequest({...ctx,promptEncodingVersion:Number(version)});
    assert.equal(request.providerRequestSha256,sha256,`historical v${version} provider request changed`);
    assert.equal(Object.hasOwn(request.input,'authoredPartDirectionFacts'),false);
  }
});

test('v5 ledger exposes the exact saved part-role field and Plan comparison without changing score evidence', () => {
  const ctx=context({embedded:true});
  const request=buildCompositionPlanConformanceRequest({...ctx,promptEncodingVersion:5});
  const facts=request.input.authoredPartDirectionFacts;
  assert.equal(request.promptEncodingVersion,5);
  assert.equal(request.input.promptEncodingVersion,5);
  assert.equal(request.input.approvedPlanEncoding.schemaVersion,2);
  assert.equal(facts.length,ctx.planDocument.musicalPlan.parts.length);
  assert.ok(request.instructions.includes('input.authoredPartDirectionFacts'));
  assert.ok(request.instructions.includes('does not prove that any notes, pitches, rhythm, harmony'));
  assert.ok(request.instructions.includes('cite their real event IDs'));
  assert.equal(request.input.authoredPartDirectionFactsSha256,hash(facts));
  for(const [index,part] of ctx.planDocument.musicalPlan.parts.entries()){
    const fact=facts[index];
    assert.equal(fact.requirementId,`/musicalPlan/parts/${index}/role`);
    assert.equal(fact.partId,part.id);
    assert.equal(fact.scorePartMatchCount,1);
    assert.deepEqual(fact.scorePartIndexes,[index]);
    assert.deepEqual(fact.scoreRolePaths,[`/composition/parts/${index}/role`]);
    assert.equal(fact.scoreRolePath,`/composition/parts/${index}/role`);
    assert.equal(fact.scoreRoleFieldPresent,true);
    assert.equal(fact.scoreRoleText,part.role);
    assert.equal(fact.scoreRoleValueSha256,hash(part.role));
    assert.equal(fact.planRoleText,part.role);
    assert.equal(fact.planRoleSha256,hash(part.role));
    assert.equal(fact.exactTextMatch,true);
  }
});

test('v5 ledger distinguishes all-missing and different authored part roles', () => {
  const ctx=context();
  const missing=structuredClone(ctx.composition);
  for(const part of missing.parts)delete part.role;
  const missingFacts=deriveCompositionAuthoredPartDirectionFacts({planDocument:ctx.planDocument,composition:missing});
  assert.ok(missingFacts.every(fact=>fact.scorePartMatchCount===1&&fact.scoreRoleFieldPresent===false&&fact.scoreRoleText===null&&fact.scoreRoleValueSha256===null&&fact.exactTextMatch===false));

  const different=structuredClone(ctx.composition);
  different.parts[0].role='A different authored direction.';
  const differentFacts=deriveCompositionAuthoredPartDirectionFacts({planDocument:ctx.planDocument,composition:different});
  assert.equal(differentFacts[0].scoreRoleFieldPresent,true);
  assert.equal(differentFacts[0].scoreRoleText,'A different authored direction.');
  assert.equal(differentFacts[0].scoreRoleValueSha256,hash('A different authored direction.'));
  assert.equal(differentFacts[0].planRoleText,ctx.planDocument.musicalPlan.parts[0].role);
  assert.equal(differentFacts[0].exactTextMatch,false);
});

function validAssessment(request, { omitPartCitation = false } = {}) {
  return {
    status: 'pass',
    requirementAssessments: request.requirements.map(requirement => ({
      requirementId: requirement.requirementId,
      status: 'pass',
      eventIds: omitPartCitation && requirement.kind === 'part_role' ? [] : ['ending:entry'],
      reason: `The written score supports ${requirement.intent}.`
    })),
    issues: []
  };
}

function providerEvidence(request, value, responseId = 'response-source') {
  const payload = {
    model: 'serviceroad-coproducer-luna',
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: 128000,
    store: false,
    stream: true,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true } }
  };
  return {
    requestSha256: hash(payload), requestedModel: 'gpt-6-luna', model: 'gpt-6-luna-2026-09-22',
    resolvedModel: 'gpt-6-luna-2026-09-22', deployment: 'serviceroad-coproducer-luna', reasoningEffort: 'max',
    maxOutputTokens: 128000, responseStream: true,
    responseFormat: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true },
    input: request.input, instructions: request.instructions,
    startedAt: '2026-09-29T15:00:00.000Z', dispatchedAt: '2026-09-29T15:00:01.000Z', completedAt: '2026-09-29T15:00:02.000Z',
    responseId, httpStatus: 200, status: 'completed',
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }]
  };
}

function repairResponse(request) {
  const target = request.missingPassingCoverage[0];
  return {
    planSha256: request.planSha256,
    compositionSha256: request.compositionSha256,
    sourceRequestSha256: request.sourceRequestSha256,
    sourceEvidenceSha256: request.sourceEvidenceSha256,
    sourceOutputTextSha256: request.sourceOutputTextSha256,
    sourceAssessmentSha256: request.sourceAssessmentSha256,
    additions: [{ requirementId: target.requirementId, addEventIds: [target.candidateEventIds[0]] }]
  };
}

async function temporaryFolder() { return mkdtemp(path.join(os.tmpdir(), 'phase-a-prompt-version-')); }
function runFor({ planDocument, composition, planConformance = undefined }) {
  return { id: 'prompt_version_run', state: {
    planDocument, composition, compositionSha256: hash(composition), attempts: [],
    ...(planConformance ? { planConformance } : {})
  } };
}

test('new conformance for a Plan with an embedded prior composition uses prompt v5 and the event-sharing Plan codec', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx), calls = [];
    const invoke = async request => {
      calls.push(structuredClone(request));
      const value = request.sourceRequestSha256 ? repairResponse(request) : validAssessment(request, { omitPartCitation: true });
      return { value, evidence: providerEvidence(request, value, request.sourceRequestSha256 ? 'response-repair' : 'response-source') };
    };
    const report = await qualifyPlanConformance({ folder, run, invoke });
    const compositionSha256 = hash(ctx.composition);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].promptEncodingVersion, 5);
    assert.equal(calls[0].input.promptEncodingVersion, 5);
    assert.equal(calls[0].input.approvedPlanEncoding.schemaVersion, 2);
    assert.ok(calls[0].instructions.includes('exact_event_table_v1'));
    assert.ok(calls[0].instructions.includes('composition.eventTable'));
    assert.equal(calls[0].instructions.includes('wholeScore.eventTable'), false);
    assert.ok(calls[0].instructions.includes('score_event_records_v2'));
    assert.ok(calls[0].instructions.includes('Restore the complete score event array in global-index order'));
    assert.ok(calls[0].instructions.includes('This reconstructed Plan score is historical context only'));
    assert.ok(calls[0].instructions.includes('composition.parts[].role'));
    assert.ok(calls[0].instructions.includes('exact rational startBeat and durationBeats'));
    assert.equal(calls[0].input.authoredPartDirectionFacts.length, ctx.planDocument.musicalPlan.parts.length);
    assert.equal(calls[1].input.originalConformanceInput.promptEncodingVersion, 5);
    assert.equal(report.promptEncodingVersion, 5);
    assert.ok(await readFile(path.join(folder, `plan-conformance-v5-${compositionSha256}.json`), 'utf8'));
    assert.ok(await readFile(path.join(folder, `plan-conformance-citation-repair-v5-${compositionSha256}.json`), 'utf8'));
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v1-${compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v2-${compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v3-${compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v4-${compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a fresh conformance review also defaults to v5 when the approved Plan has no embedded score', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context(), run = runFor(ctx), calls = [];
    const report = await qualifyPlanConformance({ folder, run, invoke: async request => {
      calls.push(structuredClone(request));
      const value = validAssessment(request);
      return { value, evidence: providerEvidence(request, value) };
    } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].promptEncodingVersion, 5);
    assert.equal(calls[0].input.promptEncodingVersion, 5);
    assert.equal(report.promptEncodingVersion, 5);
    assert.ok(await readFile(path.join(folder, `plan-conformance-v5-${hash(ctx.composition)}.json`), 'utf8'));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('an existing historical v1 request and evidence win over the new embedded-Plan default and remain byte-identical', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 1 });
    assert.equal(request.instructions.includes('exact_event_table_v1'), false);
    const value = validAssessment(request);
    const source = { request, response: { value, evidence: providerEvidence(request, value) } };
    const file = path.join(folder, `plan-conformance-v1-${request.compositionSha256}.json`);
    await writeFile(file, JSON.stringify(source, null, 2));
    const before = await readFile(file, 'utf8');
    let calls = 0;
    const report = await qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; throw new Error('should reuse v1 receipt'); } });
    assert.equal(report.status, 'pass');
    assert.equal(report.promptEncodingVersion, undefined);
    assert.equal(calls, 0);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v2-${request.compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('an existing v2 source request and evidence are reused from their versioned receipt without rewriting them', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 2 });
    assert.equal(request.instructions.includes('exact_event_table_v1'), false);
    const value = validAssessment(request);
    const source = { request, response: { value, evidence: providerEvidence(request, value) } };
    const file = path.join(folder, `plan-conformance-v2-${request.compositionSha256}.json`);
    await writeFile(file, JSON.stringify(source, null, 2));
    const before = await readFile(file, 'utf8');
    let calls = 0;
    const report = await qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; throw new Error('should reuse v2 receipt'); } });
    assert.equal(report.status, 'pass');
    assert.equal(report.promptEncodingVersion, 2);
    assert.equal(calls, 0);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v1-${request.compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('an existing v3 source receipt is reused byte-for-byte instead of upgraded to fresh v5', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 3 });
    const value = validAssessment(request);
    const file = path.join(folder, `plan-conformance-v3-${request.compositionSha256}.json`);
    await writeFile(file, JSON.stringify({ request, response: { value, evidence: providerEvidence(request, value) } }, null, 2));
    const before = await readFile(file, 'utf8');
    let calls = 0;
    const report = await qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; throw new Error('should reuse v3 receipt'); } });
    assert.equal(report.status, 'pass');
    assert.equal(report.promptEncodingVersion, 3);
    assert.equal(calls, 0);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v5-${request.compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('an existing v4 source receipt is reused byte-for-byte instead of upgraded to fresh v5', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 4 });
    assert.equal(Object.hasOwn(request.input, 'authoredPartDirectionFacts'), false);
    const value = validAssessment(request);
    const file = path.join(folder, `plan-conformance-v4-${request.compositionSha256}.json`);
    await writeFile(file, JSON.stringify({ request, response: { value, evidence: providerEvidence(request, value) } }, null, 2));
    const before = await readFile(file, 'utf8');
    let calls = 0;
    const report = await qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; throw new Error('should reuse v4 receipt'); } });
    assert.equal(report.status, 'pass');
    assert.equal(report.promptEncodingVersion, 4);
    assert.equal(calls, 0);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v5-${request.compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a retained prompt v2 request continues to use the original approved-Plan codec v1 byte-for-byte', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 2 });
    assert.equal(request.input.approvedPlanEncoding.schemaVersion, 1);
    const value = validAssessment(request);
    const source = { request, response: { value, evidence: providerEvidence(request, value) } };
    const file = path.join(folder, `plan-conformance-v2-${request.compositionSha256}.json`);
    await writeFile(file, JSON.stringify(source, null, 2));
    const before = await readFile(file, 'utf8');
    let calls = 0;
    const report = await qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; throw new Error('should reuse prompt v2 receipt'); } });
    assert.equal(report.promptEncodingVersion, 2);
    assert.equal(calls, 0);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(readFile(path.join(folder, `plan-conformance-v3-${request.compositionSha256}.json`), 'utf8'), error => error.code === 'ENOENT');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a saved legacy v1 run report restores the v1 request when only its completed evidence is retained', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true });
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 1 });
    const value = validAssessment(request);
    const retained = { output: value, evidence: providerEvidence(request, value) };
    const run = runFor({ ...ctx, planConformance: {
      status: 'pass', compositionSha256: request.compositionSha256, providerAttemptId: 'legacy-v1-attempt'
    } });
    let reads = 0, calls = 0;
    const report = await qualifyPlanConformance({
      folder, run,
      evidenceStore: { readCompleted: async ({ runId, attemptId }) => {
        reads += 1;
        assert.equal(runId, run.id);
        assert.equal(attemptId, 'legacy-v1-attempt');
        return retained;
      } },
      invoke: async () => { calls += 1; throw new Error('should restore retained v1 evidence'); }
    });
    assert.equal(report.status, 'pass');
    assert.equal(report.promptEncodingVersion, undefined);
    assert.equal(reads, 1);
    assert.equal(calls, 0);
    const file = path.join(folder, `plan-conformance-v1-${request.compositionSha256}.json`);
    const restored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(restored.request.promptEncodingVersion, undefined);
    assert.equal(restored.response.evidence.requestSha256, request.providerRequestSha256);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a stored v2 report selects v2 when restoring a completed source receipt', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true });
    const request = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 2 });
    const value = validAssessment(request);
    const run = runFor({ ...ctx, planConformance: {
      status: 'pass', compositionSha256: request.compositionSha256, promptEncodingVersion: 2, providerAttemptId: 'v2-attempt'
    } });
    let calls = 0;
    const report = await qualifyPlanConformance({
      folder, run,
      evidenceStore: { readCompleted: async () => ({ output: value, evidence: providerEvidence(request, value) }) },
      invoke: async () => { calls += 1; throw new Error('should restore retained v2 evidence'); }
    });
    assert.equal(report.promptEncodingVersion, 2);
    assert.equal(calls, 0);
    const file = path.join(folder, `plan-conformance-v2-${request.compositionSha256}.json`);
    const restored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(restored.request.promptEncodingVersion, 2);
    assert.equal(restored.response.evidence.requestSha256, request.providerRequestSha256);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('conflicting retained v1 and v2 source receipts fail closed without changing either', async () => {
  const folder = await temporaryFolder();
  try {
    const ctx = context({ embedded: true }), run = runFor(ctx);
    const v1 = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 1 });
    const v2 = buildCompositionPlanConformanceRequest({ ...ctx, promptEncodingVersion: 2 });
    const v1Value = validAssessment(v1), v2Value = validAssessment(v2);
    const v1Path = path.join(folder, `plan-conformance-v1-${v1.compositionSha256}.json`);
    const v2Path = path.join(folder, `plan-conformance-v2-${v2.compositionSha256}.json`);
    await writeFile(v1Path, JSON.stringify({ request: v1, response: { value: v1Value, evidence: providerEvidence(v1, v1Value) } }));
    await writeFile(v2Path, JSON.stringify({ request: v2, response: { value: v2Value, evidence: providerEvidence(v2, v2Value) } }));
    const before = await Promise.all([readFile(v1Path, 'utf8'), readFile(v2Path, 'utf8')]);
    let calls = 0;
    await assert.rejects(qualifyPlanConformance({ folder, run, invoke: async () => { calls += 1; } }), /Multiple retained source receipts/);
    assert.equal(calls, 0);
    assert.deepEqual(await Promise.all([readFile(v1Path, 'utf8'), readFile(v2Path, 'utf8')]), before);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
