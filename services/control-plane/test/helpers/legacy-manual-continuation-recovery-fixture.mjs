import { randomUUID } from 'node:crypto';
import { sha256Hex, stableJson } from '../../src/domain.mjs';
import { restoreCompositionContinuationRecoverySourceFrame } from '../../src/composition-continuation-recovery.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);

function candidateSha256({ runId, songId, source, baselineUnit }) {
  const { candidateSha256: _candidate, ...candidateSource } = source;
  return hash({
    schemaVersion: 1,
    runId,
    songId,
    runStateSha256: source.runStateSha256,
    seedSourceSha256: source.seedSourceSha256,
    source: candidateSource,
    baselineUnit
  });
}

function proposalSha256(decision) {
  const { proposalSha256: _proposal, status: _status, reviewedAt: _reviewedAt, ...content } = decision;
  return hash(content);
}

/**
 * Small, source-pinned legacy state for repository/API compare-and-swap tests.
 * It models an old kept continuation correction whose review predates replay
 * projections, followed by an exact manual-only selection and one failed retry.
 */
export function buildLegacyManualContinuationRecoveryFixture() {
  const runId = randomUUID();
  const songId = randomUUID();
  const reviewId = randomUUID();
  const decisionId = randomUUID();
  const occurrenceId = 'legacy-ending';
  const unit = { occurrenceId, events: [{ id: `${occurrenceId}:note`, midi: 60 }] };
  const planDocument = {
    schemaVersion: 1,
    notes: '',
    sectionDefinitions: [],
    sectionInstances: [],
    musicalPlan: {
      schemaVersion: 1,
      style: 'Rock',
      brief: 'A compact instrumental ending.',
      vocalTreatment: 'Instrumental.',
      durationSeconds: 2,
      parts: [{ id: 'keys', name: 'Guitar', role: 'Carry a single held note.', kind: 'pitched', required: true }],
      occurrences: [{ id: occurrenceId, name: 'Ending', startBeat: { n: 0, d: 1 }, durationBeats: { n: 4, d: 1 },
        requiredPartIds: ['keys'], recurringIdeaIds: [], harmonicIntent: 'Resolve on C.', transitionIntent: 'End cleanly.' }],
      tempoMap: [{ atBeat: { n: 0, d: 1 }, bpm: 120 }],
      meterMap: [{ atBeat: { n: 0, d: 1 }, numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      referenceUses: [],
      protectedMaterial: [],
      ending: { occurrenceId, intent: 'End on a held note.' },
      openChoices: []
    }
  };
  const composition = { title: 'Legacy fixture', occurrenceIds: [occurrenceId] };
  const planConformance = { status: 'review_required', failedOccurrenceIds: [occurrenceId] };
  const references = [];
  const units = [unit];
  const seedSource = { seedSourceSha256: hash({ fixture: 'legacy-continuation-seed' }) };
  const sourceState = {
    baseRevisionId: randomUUID(),
    planDocument,
    planSha256: hash(planDocument),
    references,
    referenceSetSha256: hash(references),
    composition,
    compositionSha256: hash(composition),
    planConformance,
    units,
    seedSource,
    palette: { fixture: 'original' },
    attempts: [{ id: randomUUID(), stage: 'occurrence:legacy-ending', status: 'completed' }],
    failure: { code: 'original_failure', message: 'Original failure before correction.' }
  };
  const runStateSha256 = hash(sourceState);
  const baselineUnit = clone(unit);
  const correctedUnit = { ...clone(unit), events: [{ id: `${occurrenceId}:note`, midi: 62 }] };
  const source = {
    mode: 'continuation_source',
    occurrenceId,
    targetUnitIndex: 0,
    replacesExistingUnit: true,
    beforeUnitSha256: hash(unit),
    runStateSha256,
    priorRecoveryDecisionFieldPresent: false,
    seedSourceSha256: seedSource.seedSourceSha256,
    planSha256: sourceState.planSha256,
    referenceSetSha256: sourceState.referenceSetSha256,
    compositionSha256: sourceState.compositionSha256,
    planConformanceSha256: hash(planConformance),
    planConformanceSnapshot: clone(planConformance),
    allUnitsSha256: hash(units),
    unitSha256s: units.map(hash)
  };
  source.candidateSha256 = candidateSha256({ runId, songId, source, baselineUnit });
  const decision = {
    schemaVersion: 1,
    id: decisionId,
    runId,
    songId,
    runStateSha256,
    source,
    baselineUnit,
    correctedUnit,
    correctedUnitSha256: hash(correctedUnit),
    changes: [{ path: '/events/0/midi', operation: 'replace', before: 60, after: 62 }],
    reason: 'Legacy manual-only correction fixture.',
    engineeringDecision: true
  };
  decision.proposalSha256 = proposalSha256(decision);
  const keptDecision = { ...decision, status: 'kept', reviewedAt: '2026-09-30T00:00:00.000Z' };
  const selectedState = clone(sourceState);
  selectedState.unitRecoveryDecisions = [keptDecision];
  const selection = {
    mode: 'manual_only',
    selectedAt: '2026-09-30T00:00:01.000Z',
    sourceStateSha256: hash(selectedState),
    decisionId
  };
  const state = {
    ...clone(selectedState),
    manualRecoveryMode: selection,
    manualRecoveryDecisions: [clone(selection)],
    failure: { code: 'retry_failure', message: 'Failure changed after manual-only selection.' }
  };
  const run = { id: runId, songId, reviewId, status: 'review_required', state };
  const expectedStateSha256 = hash(state);
  return { run, sourceState, decisionId, expectedStateSha256 };
}

/**
 * A legacy run after the UI persisted a second same-decision manual-only
 * selection. The first selection has its original authenticated continuation
 * frame; the returned sourceState is the full preselection snapshot needed by
 * the new dedicated selection-frame restore CAS path.
 */
export function buildRepeatedManualContinuationRecoveryFixture() {
  const initial = buildLegacyManualContinuationRecoveryFixture();
  const firstRestore = restoreCompositionContinuationRecoverySourceFrame({ run: initial.run, decisionId: initial.decisionId,
    expectedStateSha256: initial.expectedStateSha256, sourceState: initial.sourceState });
  initial.run.state = firstRestore.state;
  const sourceState = clone(initial.run.state);
  const selection = {
    mode: 'manual_only',
    selectedAt: '2026-09-30T09:00:58.292Z',
    sourceStateSha256: hash(sourceState),
    decisionId: initial.decisionId
  };
  initial.run.state.manualRecoveryMode = selection;
  initial.run.state.manualRecoveryDecisions = [...initial.run.state.manualRecoveryDecisions, clone(selection)];
  initial.run.state.failure = { code: 'continuation_recovery_stale', message: 'A later repeated-selection attempt failed.' };
  return {
    run: initial.run,
    decisionId: initial.decisionId,
    sourceState,
    expectedStateSha256: hash(initial.run.state),
    originalSourceState: initial.sourceState,
    originalSourceFrame: firstRestore.sourceFrame
  };
}
