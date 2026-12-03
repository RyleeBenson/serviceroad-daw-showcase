import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompositionUnitRecoveryCandidate,
  buildCompositionUnitRecoveryProposal,
  validateAcceptedCompositionUnitRecovery
} from '../src/composition-unit-recovery.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';

const beat = (n, d = 1) => ({ n, d });
const hash = value => sha256Hex(stableJson(value));

function fixture() {
  const planDocument = {
    title: 'Section recovery fixture',
    schemaVersion: 2,
    musicalPlan: {
      style: 'instrumental post-rock',
      brief: 'A compact two-section instrumental.',
      durationSeconds: 5,
      parts: [{ id: 'guitar', name: 'Guitar', role: 'Lead guitar', kind: 'pitched', required: true }],
      occurrences: [
        { id: 'verse', name: 'Verse', startBeat: beat(0), durationBeats: beat(4), requiredPartIds: ['guitar'], harmonicIntent: 'Open fifths.', recurringIdeaIds: [], transitionIntent: 'Carry the last note into the refrain.' },
        { id: 'refrain', name: 'Refrain', startBeat: beat(4), durationBeats: beat(4), requiredPartIds: ['guitar'], harmonicIntent: 'Resolve cleanly.', recurringIdeaIds: [], transitionIntent: '' }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 100 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [{ id: 'theme', description: 'A brief opening theme.' }],
      lyrics: [],
      referenceUses: [],
      ending: { occurrenceId: 'refrain', intent: 'Land and stop.' },
      openChoices: []
    }
  };
  const planSha256 = hash(planDocument);
  const sourceUnit = {
    schemaVersion: 1,
    runId: 'recovery-run',
    planRevisionId: 'reviewed-revision',
    planSha256,
    occurrenceId: 'verse',
    voices: [{ id: 'verse:guitar', partId: 'guitar', name: 'Electric guitar', kind: 'pitched' }],
    // This source response has an uncovered three-beat gap; candidate building must preserve it for editing.
    events: [{ id: 'verse:entry', partId: 'guitar', voiceId: 'verse:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 52, motifId: 'theme' }],
    harmony: [], motifs: [{ motifId: 'theme', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['verse:entry'] }], grooveMap: [],
    transition: { fromOccurrenceId: 'verse', toOccurrenceId: 'refrain', intent: 'Carry the last note into the refrain.', eventIds: [] }
  };
  const rawText = JSON.stringify(sourceUnit);
  const evidence = {
    status: 'completed', httpStatus: 200,
    requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', resolvedModelVersion: '2026-09-22', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  };
  const attempt = {
    id: 'failed-unit-attempt', stage: 'occurrence:verse', status: 'failed', validationFailed: true,
    output: structuredClone(sourceUnit), outputSha256: hash(sourceUnit),
    evidenceSummary: { providerOutputSha256: hash(evidence.output) }
  };
  const run = {
    id: 'recovery-run', songId: 'recovery-song', reviewId: 'approved-review',
    state: {
      schemaVersion: 1,
      baseRevisionId: 'reviewed-revision', planDocument, planSha256,
      referenceSetSha256: referenceSetHash([]), references: [], units: [], attempts: [attempt]
    }
  };
  const receipt = { output: structuredClone(sourceUnit), evidence };
  const correctedUnit = {
    ...structuredClone(sourceUnit),
    events: [
      structuredClone(sourceUnit.events[0]),
      { id: 'verse:tail', partId: 'guitar', voiceId: 'verse:guitar', startBeat: beat(1), durationBeats: beat(3), kind: 'rest' }
    ],
    transition: { fromOccurrenceId: 'verse', toOccurrenceId: 'refrain', intent: 'Carry the last note into the refrain.', eventIds: ['verse:tail', 'refrain:entry'] }
  };
  const nextUnit = {
    schemaVersion: 1, runId: 'recovery-run', planRevisionId: 'reviewed-revision', planSha256,
    occurrenceId: 'refrain',
    voices: [{ id: 'refrain:guitar', partId: 'guitar', name: 'Electric guitar', kind: 'pitched' }],
    events: [{ id: 'refrain:entry', partId: 'guitar', voiceId: 'refrain:guitar', startBeat: beat(0), durationBeats: beat(4), kind: 'note', midi: 59 }],
    harmony: [], motifs: [], grooveMap: [],
    ending: { occurrenceId: 'refrain', intent: 'Land and stop.', eventIds: ['refrain:entry'] }
  };
  return { run, receipt, sourceUnit, rawText, correctedUnit, nextUnit };
}

function semanticFixture() {
  const input = fixture();
  const { run } = input;
  const state = run.state;
  state.units = [input.correctedUnit, input.nextUnit].map(unit => validateCompositionUnitV3(unit, {
    planDocument: state.planDocument,
    planRevisionId: state.baseRevisionId,
    planSha256: state.planSha256,
    runId: run.id,
    occurrenceId: unit.occurrenceId
  }));
  state.attempts[0].status = 'completed';
  state.attempts[0].revalidatedRetainedOutput = true;
  state.attempts[0].output = structuredClone(input.correctedUnit);
  state.attempts[0].outputSha256 = hash(input.correctedUnit);
  const rawText = JSON.stringify(input.correctedUnit);
  const evidence = {
    status: 'completed', httpStatus: 200,
    requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', resolvedModelVersion: 'deployment-evidence', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  };
  state.attempts[0].evidenceSummary.providerOutputSha256 = hash(evidence.output);
  input.receipt = { output: structuredClone(input.correctedUnit), evidence };
  run.status = 'review_required';
  state.requiresPlanConformance = true;
  state.composition = assembleCompositionV3({
    planDocument: state.planDocument,
    planRevisionId: state.baseRevisionId,
    planSha256: state.planSha256,
    runId: run.id,
    planReviewId: run.reviewId,
    referenceSetSha256: state.referenceSetSha256,
    units: state.units
  });
  state.compositionSha256 = hash(state.composition);
  state.planConformance = {
    contractVersion: 1,
    status: 'review_required',
    planSha256: state.planSha256,
    compositionSha256: state.compositionSha256,
    failedOccurrenceIds: ['verse'],
    assessment: { issues: ['The first section needs a reviewed correction.'] }
  };
  return input;
}

function refreshSemanticComposition(input, failedOccurrenceIds = ['verse']) {
  const { run } = input;
  const state = run.state;
  state.composition = assembleCompositionV3({
    planDocument: state.planDocument,
    planRevisionId: state.baseRevisionId,
    planSha256: state.planSha256,
    runId: run.id,
    planReviewId: run.reviewId,
    referenceSetSha256: state.referenceSetSha256,
    units: state.units
  });
  state.compositionSha256 = hash(state.composition);
  state.planConformance = {
    ...state.planConformance,
    status: 'review_required',
    compositionSha256: state.compositionSha256,
    failedOccurrenceIds
  };
}

function replaceSourceOutput(input, output) {
  const rawText = JSON.stringify(output);
  const evidence = {
    status: 'completed', httpStatus: 200, requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', resolvedModelVersion: '2026-09-22', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  };
  input.receipt = { output: structuredClone(output), evidence };
  input.run.state.attempts[0].output = structuredClone(output);
  input.run.state.attempts[0].outputSha256 = hash(output);
  input.run.state.attempts[0].evidenceSummary.providerOutputSha256 = hash(evidence.output);
  return input;
}

test('candidate preserves a completed but musically invalid response with exact parsed and original-text pins', () => {
  const input = fixture();
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  assert.equal(candidate.source.parsedOutputSha256, hash(input.sourceUnit));
  assert.equal(candidate.source.rawTextSha256, sha256Hex(input.rawText));
  assert.equal(candidate.source.providerOutputSha256, hash(input.receipt.evidence.output));
  assert.equal(candidate.source.providerEvidenceSha256, hash(input.receipt.evidence));
  assert.equal(candidate.source.baselineUnitSha256, hash(candidate.baselineUnit));
  assert(candidate.baselineCompilationDiagnostics.some(item => item.phase === 'boundary_receipts'));
  assert.deepEqual(candidate.baselineUnit.events, input.sourceUnit.events);
  assert.equal(input.run.state.units.length, 0);
});

test('resolved deployment version is retained as evidence without imposing a version allowlist', () => {
  const input = fixture();
  input.receipt.evidence.resolvedModelVersion = 'provider-version-not-in-policy';
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  assert.equal(candidate.source.providerEvidenceSha256, hash(input.receipt.evidence));
});

test('safe rational structure still allows semantically invalid onset and duration for correction', () => {
  const input = fixture();
  const output = structuredClone(input.sourceUnit);
  output.events[0].startBeat = beat(-1, 2);
  output.events[0].durationBeats = beat(0);
  replaceSourceOutput(input, output);
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  assert.deepEqual(candidate.baselineUnit.events[0].startBeat, beat(-1, 2));
  assert.deepEqual(candidate.baselineUnit.events[0].durationBeats, beat(0));
  assert(candidate.baselineCompilationDiagnostics.length > 0);
});

test('candidate intake rejects wrong model, non-success responses, altered raw text, and mismatched parsed output', () => {
  const input = fixture();
  for (const patch of [
    { evidence: { requestedModel: 'gpt-6-astra' } },
    { evidence: { resolvedModel: 'gpt-6-astra' } },
    { evidence: { resolvedModel: undefined } },
    { evidence: { status: 'incomplete' } },
    { evidence: { httpStatus: 500 } },
    { evidence: { reasoningEffort: 'high' } }
  ]) {
    const receipt = structuredClone(input.receipt);
    Object.assign(receipt.evidence, patch.evidence);
    assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt }), /completed successful GPT-6 Luna max/);
  }
  const altered = structuredClone(input.receipt);
  altered.evidence.output[0].content[0].text += ' ';
  assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: altered }), /provider output differs from the immutable attempt summary/);
  const mismatched = structuredClone(input.receipt);
  mismatched.output.events[0].midi = 53;
  assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: mismatched }), /parsed receipt does not match the attempt output hash/);
});

test('malformed completed units fail closed before editor traversal while keeping their original evidence intact', () => {
  const malformed = [];
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.events = 'not an event array'; malformed.push(replaceSourceOutput(input, output)); }
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.voices = null; malformed.push(replaceSourceOutput(input, output)); }
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.events.push(structuredClone(output.events[0])); malformed.push(replaceSourceOutput(input, output)); }
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.events[0].voiceId = null; malformed.push(replaceSourceOutput(input, output)); }
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.events[0].startBeat.d = 0; malformed.push(replaceSourceOutput(input, output)); }
  { const input = fixture(); const output = structuredClone(input.sourceUnit); output.events[0].durationBeats.d = -1; malformed.push(replaceSourceOutput(input, output)); }
  for (const input of malformed) {
    const attemptBefore = structuredClone(input.run.state.attempts[0]);
    const receiptBefore = structuredClone(input.receipt);
    assert.throws(
      () => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt }),
      error => error.code === 'composition_recovery_uneditable' && error.status === 409 && /original evidence remains retained/.test(error.message)
    );
    assert.deepEqual(input.run.state.attempts[0], attemptBefore);
    assert.deepEqual(input.receipt, receiptBefore);
  }
});

test('candidate is limited to the first missing Plan occurrence and its failed validation attempt', () => {
  const input = fixture();
  input.run.state.attempts[0].stage = 'occurrence:refrain';
  assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt }), /first missing Plan occurrence/);
  input.run.state.attempts[0].stage = 'occurrence:verse';
  input.run.state.units = [{ occurrenceId: 'verse' }];
  assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt }), /no missing Plan occurrence|first missing Plan occurrence/);
});

test('proposal validates a full corrected unit and accepted resume reauthenticates without mutating provider attempts', () => {
  const input = fixture();
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  const originalAttempt = structuredClone(input.run.state.attempts[0]);
  const decision = buildCompositionUnitRecoveryProposal({
    run: input.run, candidate, correctedUnit: input.correctedUnit,
    reason: 'Restore the missing tail and preserve the planned carry into the refrain.'
  });
  assert.equal(decision.status, 'pending');
  assert.equal(decision.source.attemptId, 'failed-unit-attempt');
  assert(decision.changes.some(change => change.path.startsWith('/events/')));
  assert.equal(input.run.state.attempts[0].status, 'failed');
  assert.deepEqual(input.run.state.attempts[0], originalAttempt);
  decision.status = 'kept';
  decision.reviewedAt = '2026-09-29T12:00:00.000Z';
  input.run.state.unitRecoveryDecisions = [decision];
  const accepted = validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt });
  assert.equal(accepted.correctedUnitSha256, decision.correctedUnitSha256);
  assert.deepEqual(accepted.correctedUnit, decision.correctedUnit);
  assert.equal(accepted.targetUnitIndex,0);
  assert.equal(accepted.replacesExistingUnit,false);
  const attachment={decisionId:decision.id,targetUnitIndex:accepted.targetUnitIndex,replacesExistingUnit:accepted.replacesExistingUnit};
  assert.deepEqual(JSON.parse(stableJson(attachment)),attachment);

  input.run.state.units = [structuredClone(decision.correctedUnit), structuredClone(input.nextUnit)];
  const attached = validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt });
  assert.deepEqual(attached.correctedUnit, decision.correctedUnit);
});

test('proposal refuses unchanged corrections, altered candidate source, and invalid musical edits', () => {
  const input = fixture();
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  assert.throws(() => buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: candidate.baselineUnit, reason: 'Try again.' }), /failed the retained failed output|failed validation|full musical|unchanged|boundary metadata/);
  const changedCandidate = structuredClone(candidate);
  changedCandidate.source.prefixUnitsSha256 = 'f'.repeat(64);
  changedCandidate.candidateSha256 = hash({ schemaVersion: changedCandidate.schemaVersion, runId: changedCandidate.runId, songId: changedCandidate.songId, source: changedCandidate.source, baselineUnit: changedCandidate.baselineUnit, baselineCompilationDiagnostics: changedCandidate.baselineCompilationDiagnostics });
  assert.throws(() => buildCompositionUnitRecoveryProposal({ run: input.run, candidate: changedCandidate, correctedUnit: input.correctedUnit, reason: 'Correct the gap.' }), /source pins no longer match/);
  const invalid = structuredClone(input.correctedUnit);
  invalid.events[1].durationBeats = beat(2);
  assert.throws(() => buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: invalid, reason: 'Change the duration.' }), /boundary metadata is invalid|full musical or source-lock validation/);
});

test('proposal rejects a correction that changes exact imported source notes', () => {
  const input = fixture();
  const reference = {
    id: 'locked-midi', kind: 'midi', reviewState: 'confirmed',
    symbolic: { events: [{ id: 'source-note', kind: 'note', midi: 52, velocity: 96, startQuarterNotes: beat(0), durationQuarterNotes: beat(1) }] }
  };
  input.run.state.planDocument.musicalPlan.referenceUses = [{
    referenceId: reference.id, role: 'Preserve the opening source note', exact: true,
    placements: [{ occurrenceId: 'verse', partId: 'guitar', startBeat: beat(0), sourceStartBeat: beat(0), sourceEndBeat: beat(1) }]
  }];
  input.run.state.planSha256 = hash(input.run.state.planDocument);
  input.run.state.references = [reference];
  input.run.state.referenceSetSha256 = referenceSetHash(input.run.state.references);
  input.sourceUnit.planSha256 = input.run.state.planSha256;
  input.run.state.attempts[0].output = structuredClone(input.sourceUnit);
  input.run.state.attempts[0].outputSha256 = hash(input.sourceUnit);
  const rawText = JSON.stringify(input.sourceUnit);
  input.receipt = { output: structuredClone(input.sourceUnit), evidence: {
    status: 'completed', httpStatus: 200, requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', resolvedModelVersion: '2026-09-22', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  } };
  input.run.state.attempts[0].evidenceSummary.providerOutputSha256 = hash(input.receipt.evidence.output);
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  const changed = structuredClone(input.correctedUnit);
  changed.planSha256 = input.run.state.planSha256;
  changed.events[0].midi = 53;
  assert.throws(() => buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: changed, reason: 'Change the protected opening pitch.' }), /exact source event pitch|source-lock validation/);
});

test('accepted recovery rejects changed source receipt, stale Plan pins, prefix music, and corrected content', () => {
  const input = fixture();
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  const decision = buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: input.correctedUnit, reason: 'Restore the full section.' });
  decision.status = 'kept';
  input.run.state.unitRecoveryDecisions = [decision];
  const receiptChange = structuredClone(input.receipt);
  receiptChange.evidence.output[0].content[0].text = JSON.stringify({ ...input.sourceUnit, events: [] });
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: receiptChange }), /does not exactly match|receipt changed/);
  const planChange = structuredClone(input.run);
  planChange.state.referenceSetSha256 = 'a'.repeat(64);
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: planChange, decision, receipt: input.receipt }), /reference set no longer matches|Plan or reference set changed/);
  const contentChange = structuredClone(input.run);
  contentChange.state.unitRecoveryDecisions[0].correctedUnit.events[0].midi = 60;
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: contentChange, decision: contentChange.state.unitRecoveryDecisions[0], receipt: input.receipt }), /proposal hash|corrected unit hash|decision corrupt/);
  const decisionMissing = structuredClone(input.run);
  decisionMissing.state.unitRecoveryDecisions = [];
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: decisionMissing, decision, receipt: input.receipt }), /not the immutable decision saved/);
});

test('attached recovery rejects valid motif-metadata edits even when every note and pitch stays unchanged', () => {
  const input = fixture();
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: 'failed-unit-attempt', receipt: input.receipt });
  const decision = buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: input.correctedUnit, reason: 'Restore the missing tail.' });
  decision.status = 'kept';
  input.run.state.unitRecoveryDecisions = [decision];
  input.run.state.units = [structuredClone(decision.correctedUnit)];
  const altered = structuredClone(input.run.state.units[0]);
  altered.motifs[0].durationBeats = beat(2);
  const context = { planDocument: input.run.state.planDocument, planRevisionId: input.run.state.baseRevisionId, planSha256: input.run.state.planSha256, runId: input.run.id, occurrenceId: 'verse' };
  // This metadata edit remains musically valid by itself; the kept decision still pins the exact reviewed unit.
  assert.doesNotThrow(() => validateCompositionUnitV3(altered, context));
  input.run.state.units[0] = altered;
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt }), /attached occurrence differs from the exact corrected unit/);
});

test('kept recovery rejects accepted-prefix metadata edits even when they remain valid', () => {
  const input = fixture();
  input.run.state.units = [structuredClone(input.correctedUnit)];
  const badOutput = structuredClone(input.nextUnit);
  badOutput.events[0].durationBeats = beat(1);
  const rawText = JSON.stringify(badOutput);
  const evidence = {
    status: 'completed', httpStatus: 200, requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna', resolvedModelVersion: '2026-09-22', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  };
  const attempt = {
    id: 'failed-refrain-attempt', stage: 'occurrence:refrain', status: 'failed', validationFailed: true,
    output: badOutput, outputSha256: hash(badOutput), evidenceSummary: { providerOutputSha256: hash(evidence.output) }
  };
  input.run.state.attempts.push(attempt);
  const receipt = { output: structuredClone(badOutput), evidence };
  const candidate = buildCompositionUnitRecoveryCandidate({ run: input.run, attemptId: attempt.id, receipt });
  const decision = buildCompositionUnitRecoveryProposal({ run: input.run, candidate, correctedUnit: input.nextUnit, reason: 'Restore the final held note.' });
  decision.status = 'kept';
  input.run.state.unitRecoveryDecisions = [decision];
  const changedPrefix = structuredClone(input.run.state.units[0]);
  changedPrefix.transition.eventIds = ['verse:entry', 'verse:tail', 'refrain:entry'];
  const context = { planDocument: input.run.state.planDocument, planRevisionId: input.run.state.baseRevisionId, planSha256: input.run.state.planSha256, runId: input.run.id, occurrenceId: 'verse' };
  assert.doesNotThrow(() => validateCompositionUnitV3(changedPrefix, context));
  input.run.state.units[0] = changedPrefix;
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt }), /accepted prefix differs from the exact source snapshot/);
});

test('semantic candidate binds the exact completed score, failed occurrence, source receipt, and ordered unit snapshot', () => {
  const input = semanticFixture();
  const attemptBefore = structuredClone(input.run.state.attempts[0]);
  const receiptBefore = structuredClone(input.receipt);
  const candidate = buildCompositionUnitRecoveryCandidate({
    run: input.run, attemptId: attemptBefore.id, occurrenceId: 'verse', receipt: input.receipt
  });
  assert.equal(candidate.source.mode, 'semantic_conformance');
  assert.equal(candidate.source.targetUnitIndex, 0);
  assert.equal(candidate.source.replacesExistingUnit, true);
  assert.equal(candidate.source.beforeUnitSha256, hash(input.run.state.units[0]));
  assert.equal(candidate.source.allUnitsSha256, hash(input.run.state.units));
  assert.deepEqual(candidate.source.unitSha256s, input.run.state.units.map(hash));
  assert.equal(candidate.source.compositionSha256, input.run.state.compositionSha256);
  assert.equal(candidate.source.planConformanceSha256, hash(input.run.state.planConformance));
  assert.equal(candidate.source.sourceAuditSha256, hash(candidate.source.compilationAudits));
  assert.deepEqual(candidate.baselineUnit, input.run.state.units[0]);
  assert.deepEqual(input.run.state.attempts[0], attemptBefore);
  assert.deepEqual(input.receipt, receiptBefore);
});

test('semantic replacement is fully validated and attached only at its pinned index', () => {
  const input = semanticFixture();
  const candidate = buildCompositionUnitRecoveryCandidate({
    run: input.run, attemptId: 'failed-unit-attempt', occurrenceId: 'verse', receipt: input.receipt
  });
  const originalAttempts = structuredClone(input.run.state.attempts);
  const corrected = structuredClone(candidate.baselineUnit);
  corrected.events[0].midi = 55;
  const decision = buildCompositionUnitRecoveryProposal({
    run: input.run, candidate, receipt: input.receipt, correctedUnit: corrected,
    reason: 'Make the opening pitch match the intended phrase.'
  });
  assert.equal(decision.status, 'pending');
  assert.deepEqual(decision.baselineUnit, candidate.baselineUnit);
  assert.equal(decision.source.beforeUnitSha256, hash(candidate.baselineUnit));
  assert.equal(decision.source.targetUnitIndex, 0);
  assert.equal(decision.source.replacesExistingUnit, true);
  decision.status = 'kept';
  input.run.state.unitRecoveryDecisions = [decision];
  const beforeAttachment = validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt });
  assert.equal(beforeAttachment.attached, false);
  assert.equal(beforeAttachment.targetUnitIndex, 0);
  assert.equal(beforeAttachment.correctedUnitSha256, hash(decision.correctedUnit));
  input.run.status = 'running';
  input.run.leaseToken = 'claimed-worker-lease';
  assert.equal(validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt }).attached, false,
    'the composer must be able to authenticate a kept correction under its live lease');

  input.run.state.units[0] = structuredClone(decision.correctedUnit);
  input.run.state.unitRecoveryAttachments = [{
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    occurrenceId: decision.source.occurrenceId,
    targetUnitIndex: decision.source.targetUnitIndex,
    replacesExistingUnit: true,
    beforeUnitSha256: decision.source.beforeUnitSha256,
    sourceAttemptId: decision.source.attemptId,
    parsedOutputSha256: decision.source.parsedOutputSha256,
    sourceAuditSha256: decision.source.sourceAuditSha256,
    correctedUnitSha256: decision.correctedUnitSha256,
    attachedAt: '2026-09-30T02:00:00.000Z'
  }];
  const attached = validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt, alreadyAttached: true });
  assert.equal(attached.attached, true);
  assert.equal(attached.latestAttachedDecisionId, decision.id);
  assert.deepEqual(input.run.state.attempts, originalAttempts);

  const changedMetadata = structuredClone(input.run.state.units[0]);
  changedMetadata.motifs[0].durationBeats = beat(2);
  input.run.state.units[0] = changedMetadata;
  assert.throws(() => validateAcceptedCompositionUnitRecovery({ run: input.run, decision, receipt: input.receipt, alreadyAttached: true }), /current target unit differs from the latest kept and attached correction/);
});

test('semantic corrections supersede attached target history through exact unit and audit pins', () => {
  const input = semanticFixture();
  const run = input.run;
  const receipt = input.receipt;
  const attemptId = 'failed-unit-attempt';
  const attachmentFor = decision => ({
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    occurrenceId: decision.source.occurrenceId,
    targetUnitIndex: decision.source.targetUnitIndex,
    replacesExistingUnit: true,
    beforeUnitSha256: decision.source.beforeUnitSha256,
    sourceAttemptId: decision.source.attemptId,
    parsedOutputSha256: decision.source.parsedOutputSha256,
    sourceAuditSha256: decision.source.sourceAuditSha256,
    correctedUnitSha256: decision.correctedUnitSha256,
    attachedAt: `2026-09-30T02:00:0${run.state.unitRecoveryAttachments?.length ?? 0}.000Z`
  });
  const firstCandidate = buildCompositionUnitRecoveryCandidate({ run, attemptId, occurrenceId: 'verse', receipt });
  const firstCorrection = structuredClone(firstCandidate.baselineUnit);
  firstCorrection.events[0].midi = 54;
  const first = buildCompositionUnitRecoveryProposal({ run, candidate: firstCandidate, receipt, correctedUnit: firstCorrection, reason: 'Correct the first reviewed phrase.' });
  first.status = 'kept';
  run.state.unitRecoveryDecisions = [first];
  run.state.units[0] = structuredClone(first.correctedUnit);
  run.state.unitRecoveryAttachments = [attachmentFor(first)];
  refreshSemanticComposition(input);
  assert.equal(validateAcceptedCompositionUnitRecovery({ run, decision: first, receipt, alreadyAttached: true }).attached, true);

  const secondCandidate = buildCompositionUnitRecoveryCandidate({ run, attemptId, occurrenceId: 'verse', receipt });
  assert.equal(secondCandidate.source.baselineOrigin, 'attached_recovery_baseline');
  assert.deepEqual(secondCandidate.baselineUnit, first.correctedUnit);
  const secondCorrection = structuredClone(secondCandidate.baselineUnit);
  secondCorrection.events[0].midi = 55;
  const second = buildCompositionUnitRecoveryProposal({ run, candidate: secondCandidate, receipt, correctedUnit: secondCorrection, reason: 'Refine the reviewed phrase after the first correction.' });
  second.status = 'kept';
  run.state.unitRecoveryDecisions.push(second);
  assert.equal(validateAcceptedCompositionUnitRecovery({ run, decision: second, receipt }).attached, false);
  run.state.units[0] = structuredClone(second.correctedUnit);
  run.state.unitRecoveryAttachments.push(attachmentFor(second));

  const checkedOld = validateAcceptedCompositionUnitRecovery({ run, decision: first, receipt, alreadyAttached: true });
  const checkedLatest = validateAcceptedCompositionUnitRecovery({ run, decision: second, receipt, alreadyAttached: true });
  assert.equal(checkedOld.latestAttachedDecisionId, second.id);
  assert.deepEqual(checkedOld.correctedUnit, first.correctedUnit);
  assert.deepEqual(checkedLatest.correctedUnit, second.correctedUnit);
});

test('semantic replacement rejects a nonfailed target, stale full composition, and changed neighboring unit', () => {
  const input = semanticFixture();
  const candidate = buildCompositionUnitRecoveryCandidate({
    run: input.run, attemptId: 'failed-unit-attempt', occurrenceId: 'verse', receipt: input.receipt
  });
  const corrected = structuredClone(candidate.baselineUnit);
  corrected.events[0].midi = 55;
  const other = structuredClone(input.run.state.units[1]);
  other.events[0].midi = 60;
  input.run.state.units[1] = other;
  assert.throws(() => buildCompositionUnitRecoveryProposal({ run: input.run, candidate, receipt: input.receipt, correctedUnit: corrected, reason: 'Change the lead pitch.' }), /candidate was prepared against a different run state/);

  const refreshed = semanticFixture();
  refreshed.run.state.planConformance.failedOccurrenceIds = ['refrain'];
  refreshed.run.state.planConformance.compositionSha256 = refreshed.run.state.compositionSha256;
  assert.throws(() => buildCompositionUnitRecoveryCandidate({ run: refreshed.run, attemptId: 'failed-unit-attempt', occurrenceId: 'verse', receipt: refreshed.receipt }), /not one of the saved Plan-conformance failures/);
});

test('attached failed-attempt correction revalidates against its pinned historical prefix after an earlier section is corrected', () => {
  const input = fixture();
  const run = input.run;
  const earlier = structuredClone(input.correctedUnit);
  run.state.units = [earlier];
  const failedFinal = structuredClone(input.nextUnit);
  failedFinal.events[0].durationBeats = beat(1);
  const rawText = JSON.stringify(failedFinal);
  const evidence = {
    status: 'completed', httpStatus: 200, requestedModel: 'gpt-6-luna', resolvedModel: 'gpt-6-luna',
    resolvedModelVersion: 'deployment-evidence', reasoningEffort: 'max',
    output: [{ type: 'message', content: [{ type: 'output_text', text: rawText }] }]
  };
  const attempt = {
    id: 'failed-final-attempt', stage: 'occurrence:refrain', status: 'failed', validationFailed: true,
    output: failedFinal, outputSha256: hash(failedFinal), evidenceSummary: { providerOutputSha256: hash(evidence.output) }
  };
  run.state.attempts.push(attempt);
  const receipt = { output: failedFinal, evidence };
  const candidate = buildCompositionUnitRecoveryCandidate({ run, attemptId: attempt.id, receipt });
  assert.deepEqual(candidate.source.prefixUnitSha256s, [hash(earlier)]);
  const decision = buildCompositionUnitRecoveryProposal({ run, candidate, correctedUnit: input.nextUnit, receipt, reason: 'Restore the final held note.' });
  decision.status = 'kept';
  run.state.unitRecoveryDecisions = [decision];
  run.state.units.push(structuredClone(decision.correctedUnit));
  run.state.unitRecoveryAttachments = [{
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    occurrenceId: 'refrain',
    targetUnitIndex: 1,
    replacesExistingUnit: false,
    correctedUnitSha256: decision.correctedUnitSha256,
    sourceAttemptId: attempt.id,
    parsedOutputSha256: decision.source.parsedOutputSha256,
    attachedAt: '2026-09-30T03:00:00.000Z'
  }];
  const changedEarlier = structuredClone(run.state.units[0]);
  changedEarlier.events[0].midi = 53;
  run.state.units[0] = changedEarlier;
  assert.notEqual(hash(run.state.units.slice(0, 1)), decision.source.prefixUnitsSha256);
  const result = validateAcceptedCompositionUnitRecovery({ run, decision, receipt, alreadyAttached: true });
  assert.equal(result.attached, true);
  assert.deepEqual(result.correctedUnit, decision.correctedUnit);
});
