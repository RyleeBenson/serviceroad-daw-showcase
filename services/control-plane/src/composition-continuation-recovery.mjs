import { HttpError, newId, sha256Hex, stableJson } from './domain.mjs';
import { referenceSetHash } from './musical-plan.mjs';
import { validateCompositionContinuationSeed } from './composition-continuation-source.mjs';
import { validateHeldCompositionDraftSeed } from './composition-held-draft-source.mjs';
import { assembleCompositionV3, validateCompositionUnitMotifHistoryV3, validateCompositionUnitV3 } from './composition-v3.mjs';
import { normalizeCompositionUnitRationals, expandCompositionPatterns } from './composition-patterns.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from './composition-entry-voice.mjs';
import { compileCompositionBoundaryReceipts } from './composition-boundary-receipts.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';
import { validateCompositionSourceLocks } from './composition-source-locks.mjs';

const VERSION = 1;
const HELD_SEED_KIND = 'held_complete_draft_continuation';
const HELD_SOURCE_HASH_FIELDS = ['sourceCompositionSha256', 'sourceConformanceReportSha256', 'sourceSqlAttestationSha256', 'sourceUnitOriginProofSha256'];

/** Select the genuine held source without pretending it has a completed proposal. */
export function getCompositionContinuationRecoverySourceOptions(seedSource) {
  return seedSource?.kind === HELD_SEED_KIND ? {
    sourceMode: 'held_complete_draft',
    expectedStateSha256: seedSource.sourceRunStateSha256,
    expectedCompositionSha256: seedSource.sourceCompositionSha256
  } : {};
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const hash = value => sha256Hex(stableJson(value));
const same = (left, right) => stableJson(left) === stableJson(right);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const normalizedUuid = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
const sameUuid = (left, right) => normalizedUuid(left) !== null && normalizedUuid(left) === normalizedUuid(right);
const sameOptionalUuid = (left, right) => left == null || right == null
  ? left == null && right == null
  : sameUuid(left, right);

function reject(code, message, status = 409) {
  throw new HttpError(status, code, message);
}

function requireObject(value, label) {
  if (!isObject(value)) reject('invalid_continuation_recovery', `${label} must be an object.`, 400);
  return value;
}

function requireHash(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) reject('invalid_continuation_recovery', `${label} must be a lowercase SHA-256 digest.`, 400);
  return value;
}

function deepDiff(before, after, path = '') {
  if (stableJson(before) === stableJson(after)) return [];
  if (isObject(before) && isObject(after)) {
    const changes = [];
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const child = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      if (!Object.hasOwn(before, key)) changes.push({ path: child, operation: 'add', after: structuredClone(after[key]) });
      else if (!Object.hasOwn(after, key)) changes.push({ path: child, operation: 'remove', before: structuredClone(before[key]) });
      else changes.push(...deepDiff(before[key], after[key], child));
    }
    return changes;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes = [];
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
      const child = `${path}/${index}`;
      if (index >= before.length) changes.push({ path: child, operation: 'add', after: structuredClone(after[index]) });
      else if (index >= after.length) changes.push({ path: child, operation: 'remove', before: structuredClone(before[index]) });
      else changes.push(...deepDiff(before[index], after[index], child));
    }
    return changes;
  }
  return [{ path: path || '/', operation: 'replace', before: structuredClone(before), after: structuredClone(after) }];
}

function withoutProposalHash(decision) {
  const { proposalSha256: _proposal, status: _status, reviewedAt: _reviewedAt, ...content } = decision;
  return content;
}

function withoutAttachmentHash(attachment) {
  const { attachmentSha256: _attachment, ...content } = attachment;
  return content;
}

function candidateCore(candidate) {
  const { candidateSha256: _candidate, ...content } = candidate;
  return content;
}

function withoutContinuationRecoverySourceFrameHash(frame) {
  const { sourceFrameSha256: _sha256, ...content } = frame;
  return content;
}

function withoutContinuationRecoverySelectionFrameHash(frame) {
  const { sourceFrameSha256: _sha256, ...content } = frame;
  return content;
}

function sameExceptFailure(expected, actual) {
  if (!isObject(expected) || !isObject(actual)) return false;
  const comparable = structuredClone(expected);
  if (Object.hasOwn(actual, 'failure')) comparable.failure = structuredClone(actual.failure);
  else delete comparable.failure;
  return same(comparable, actual);
}

function validManualSelection(selection, decisionId) {
  return isObject(selection)
    && selection.mode === 'manual_only'
    && selection.decisionId === decisionId
    && typeof selection.selectedAt === 'string'
    && Number.isFinite(Date.parse(selection.selectedAt))
    && new Date(selection.selectedAt).toISOString() === selection.selectedAt
    && SHA256.test(selection.sourceStateSha256 ?? '');
}

function validateContinuationRecoverySelectionSourceFrameRecord(run, state, frame) {
  const fields = ['schemaVersion','decisionId','selectionHistoryIndex','selection','sourceStateSha256','sourceState','sourceFrameSha256'];
  if (!isObject(frame) || Object.keys(frame).length !== fields.length || Object.keys(frame).some(key => !fields.includes(key))
    || frame.schemaVersion !== 1 || typeof frame.decisionId !== 'string'
    || !Number.isInteger(frame.selectionHistoryIndex) || frame.selectionHistoryIndex < 1
    || !validManualSelection(frame.selection, frame.decisionId)
    || !SHA256.test(frame.sourceStateSha256 ?? '') || !isObject(frame.sourceState)
    || !SHA256.test(frame.sourceFrameSha256 ?? '') || !Array.isArray(state?.manualRecoveryDecisions)
    || !Array.isArray(state?.unitRecoveryDecisions)) return false;
  try {
    if (frame.sourceFrameSha256 !== hash(withoutContinuationRecoverySelectionFrameHash(frame))
      || frame.sourceStateSha256 !== frame.selection.sourceStateSha256
      || hash(frame.sourceState) !== frame.sourceStateSha256
      || !same(state.manualRecoveryDecisions[frame.selectionHistoryIndex], frame.selection)) return false;
  } catch {
    return false;
  }
  const decision = state.unitRecoveryDecisions.find(item => item?.id === frame.decisionId);
  return Boolean(decision && decision.status === 'kept' && savedContinuationCandidateMatchesDecision(run, decision));
}

function buildContinuationRecoverySelectionSourceFrame({ decisionId, selectionHistoryIndex, selection, sourceState }) {
  const sourceFrameCore = {
    schemaVersion: 1,
    decisionId,
    selectionHistoryIndex,
    selection: structuredClone(selection),
    sourceStateSha256: selection.sourceStateSha256,
    sourceState: structuredClone(sourceState)
  };
  return { ...sourceFrameCore, sourceFrameSha256: hash(sourceFrameCore) };
}

function appendManualSelection(sourceState, selection, sourceFrame = null) {
  const next = structuredClone(sourceState);
  delete next.reviewCurrentMode;
  next.manualRecoveryMode = structuredClone(selection);
  next.manualRecoveryDecisions = [...(next.manualRecoveryDecisions ?? []), structuredClone(selection)];
  if (sourceFrame) {
    next.continuationRecoverySelectionSourceFrames = [
      ...(next.continuationRecoverySelectionSourceFrames ?? []),
      structuredClone(sourceFrame)
    ];
  }
  return next;
}

function replayLegacyManualSelectionFrames(run, state, decision, sourceFrame, { latestSourceState = null, requireAllFrames = true } = {}) {
  if (!isObject(state) || !Array.isArray(state.manualRecoveryDecisions)
    || !isObject(sourceFrame) || !validateContinuationRecoverySourceFrameRecord(run, state, sourceFrame)
    || !savedContinuationCandidateMatchesDecision(run, decision)) return null;

  const originalSourceState = sourceFrame.sourceState;
  const priorManualHistory = originalSourceState.manualRecoveryDecisions ?? [];
  if (!Array.isArray(priorManualHistory)
    || !same(state.manualRecoveryDecisions.slice(0, priorManualHistory.length), priorManualHistory)) return null;
  const selections = state.manualRecoveryDecisions.slice(priorManualHistory.length);
  if (!selections.length || selections.some(selection => !validManualSelection(selection, decision.id))) return null;

  const priorDecisions = originalSourceState.unitRecoveryDecisions ?? [];
  if (!Array.isArray(priorDecisions) || priorDecisions.some(item => item?.id === decision.id)) return null;
  const selectedSourceState = structuredClone(originalSourceState);
  selectedSourceState.unitRecoveryDecisions = [...structuredClone(priorDecisions), structuredClone(decision)];
  if (hash(selectedSourceState) !== selections[0].sourceStateSha256) return null;
  const firstSelectedState = appendManualSelection(selectedSourceState, selections[0]);
  const firstFrames = originalSourceState.continuationRecoverySourceFrames ?? [];
  if (!Array.isArray(firstFrames)) return null;
  firstSelectedState.continuationRecoverySourceFrames = [...structuredClone(firstFrames), structuredClone(sourceFrame)];
  if (!hasExactManualOnlySelectionForDecision(firstSelectedState, decision.id)
    || !exactLegacyManualReplayMatches(run, firstSelectedState, decision, originalSourceState, sourceFrame)) return null;

  const extraCount = selections.length - 1;
  const storedFrames = state.continuationRecoverySelectionSourceFrames ?? [];
  if (!Array.isArray(storedFrames)) return null;
  const hasStoredField = Object.hasOwn(state, 'continuationRecoverySelectionSourceFrames');
  const byIndex = new Map();
  for (const frame of storedFrames) {
    if (!validateContinuationRecoverySelectionSourceFrameRecord(run, state, frame)
      || frame.decisionId !== decision.id || byIndex.has(frame.selectionHistoryIndex)) return null;
    byIndex.set(frame.selectionHistoryIndex, frame);
  }
  const firstExtraIndex = priorManualHistory.length + 1;
  if ([...byIndex.keys()].some(index => index < firstExtraIndex || index >= priorManualHistory.length + selections.length)) return null;
  const missingIndexes = [];
  for (let index = firstExtraIndex; index < priorManualHistory.length + selections.length; index += 1) {
    if (!byIndex.has(index)) missingIndexes.push(index);
  }
  const latestIndex = priorManualHistory.length + selections.length - 1;
  if (missingIndexes.length > 1 || (missingIndexes.length && missingIndexes[0] !== latestIndex)
    || (requireAllFrames && missingIndexes.length)) return null;
  if (missingIndexes.length && (!isObject(latestSourceState) || hash(latestSourceState) !== selections.at(-1).sourceStateSha256)) return null;
  if (!missingIndexes.length && latestSourceState && !same(latestSourceState, byIndex.get(latestIndex).sourceState)) return null;

  let expected = firstSelectedState;
  let expectedBeforeLatestFrame = null;
  let latestFrame = null;
  let latestFrameAlreadyStored = false;
  for (let offset = 1; offset < selections.length; offset += 1) {
    const selection = selections[offset];
    const selectionHistoryIndex = priorManualHistory.length + offset;
    const stored = byIndex.get(selectionHistoryIndex) ?? null;
    const sourceSnapshot = stored?.sourceState ?? (selectionHistoryIndex === latestIndex ? latestSourceState : null);
    if (!isObject(sourceSnapshot) || hash(sourceSnapshot) !== selection.sourceStateSha256 || !sameExceptFailure(expected, sourceSnapshot)) return null;
    let sourceFrameRecord = stored;
    if (stored) {
      latestFrameAlreadyStored = selectionHistoryIndex === latestIndex;
    } else {
      sourceFrameRecord = buildContinuationRecoverySelectionSourceFrame({ decisionId: decision.id, selectionHistoryIndex, selection, sourceState: sourceSnapshot });
    }
    if (!sourceFrameRecord || sourceFrameRecord.selectionHistoryIndex !== selectionHistoryIndex
      || !same(sourceFrameRecord.selection, selection)
      || !validateContinuationRecoverySelectionSourceFrameRecord(run, {
        ...state,
        manualRecoveryDecisions: [...state.manualRecoveryDecisions.slice(0, selectionHistoryIndex), selection],
        continuationRecoverySelectionSourceFrames: storedFrames
      }, sourceFrameRecord)) return null;
    if (!stored && selectionHistoryIndex === latestIndex) {
      expectedBeforeLatestFrame = appendManualSelection(sourceSnapshot, selection);
    }
    expected = appendManualSelection(sourceSnapshot, selection, sourceFrameRecord);
    if (selectionHistoryIndex === latestIndex) latestFrame = sourceFrameRecord;
  }

  if (extraCount === 0) {
    if (storedFrames.length || hasStoredField) return null;
    expected = firstSelectedState;
  }
  const currentExpectedState = expectedBeforeLatestFrame ?? expected;
  if (!sameExceptFailure(currentExpectedState, state)) return null;
  return { expectedState: currentExpectedState, restoredState: expected, latestFrame, latestFrameAlreadyStored, missingIndexes };
}

function validateContinuationRecoverySourceFrameRecord(run, state, frame) {
  const fields = ['schemaVersion','decisionId','proposalSha256','sourceRunStateSha256','sourceState','sourceFrameSha256'];
  if (!isObject(frame) || Object.keys(frame).length !== fields.length || Object.keys(frame).some(key => !fields.includes(key))
    || frame.schemaVersion !== 1 || typeof frame.decisionId !== 'string'
    || !SHA256.test(frame.proposalSha256 ?? '') || !SHA256.test(frame.sourceRunStateSha256 ?? '')
    || !isObject(frame.sourceState) || !SHA256.test(frame.sourceFrameSha256 ?? '')
    || !Array.isArray(state?.unitRecoveryDecisions)) return false;
  try {
    if (frame.sourceFrameSha256 !== hash(withoutContinuationRecoverySourceFrameHash(frame))
      || hash(frame.sourceState) !== frame.sourceRunStateSha256) return false;
  } catch {
    return false;
  }
  const saved = state.unitRecoveryDecisions.find(item => item?.id === frame.decisionId);
  if (!saved || saved.status !== 'kept' || saved.proposalSha256 !== frame.proposalSha256
    || saved.source?.runStateSha256 !== frame.sourceRunStateSha256
    || !savedContinuationCandidateMatchesDecision(run, saved)) return false;
  const source = saved.source, sourceState = frame.sourceState;
  const plan = sourceState.planDocument?.musicalPlan ?? sourceState.planDocument;
  const occurrenceIndex = Array.isArray(plan?.occurrences)
    ? plan.occurrences.findIndex(item => item?.id === source.occurrenceId) : -1;
  return source.mode === 'continuation_source'
    && source.priorRecoveryDecisionFieldPresent === Object.hasOwn(sourceState, 'unitRecoveryDecisions')
    && typeof source.priorRecoveryDecisionFieldPresent === 'boolean'
    && (!source.priorRecoveryDecisionFieldPresent || Array.isArray(sourceState.unitRecoveryDecisions))
    && SHA256.test(source.planSha256 ?? '')
    && sourceState.planSha256 === source.planSha256
    && isObject(sourceState.planDocument)
    && hash(sourceState.planDocument) === source.planSha256
    && SHA256.test(source.referenceSetSha256 ?? '')
    && sourceState.referenceSetSha256 === source.referenceSetSha256
    && Array.isArray(sourceState.references)
    && isObject(sourceState.composition)
    && SHA256.test(source.compositionSha256 ?? '')
    && sourceState.compositionSha256 === source.compositionSha256
    && hash(sourceState.composition) === source.compositionSha256
    && isObject(sourceState.planConformance)
    && isObject(source.planConformanceSnapshot)
    && SHA256.test(source.planConformanceSha256 ?? '')
    && hash(sourceState.planConformance) === source.planConformanceSha256
    && hash(sourceState.planConformance) === hash(source.planConformanceSnapshot)
    && Array.isArray(sourceState.units)
    && sourceState.units.every(isObject)
    && Array.isArray(source.unitSha256s)
    && source.unitSha256s.length === sourceState.units.length
    && SHA256.test(source.allUnitsSha256 ?? '')
    && hash(sourceState.units) === source.allUnitsSha256
    && hash(sourceState.units.map(hash)) === hash(source.unitSha256s)
    && Number.isInteger(source.targetUnitIndex)
    && source.targetUnitIndex >= 0
    && source.targetUnitIndex < sourceState.units.length
    && occurrenceIndex === source.targetUnitIndex
    && SHA256.test(source.beforeUnitSha256 ?? '')
    && hash(sourceState.units[occurrenceIndex]) === source.beforeUnitSha256
    && SHA256.test(source.seedSourceSha256 ?? '')
    && isObject(sourceState.seedSource)
    && sourceState.seedSource?.seedSourceSha256 === source.seedSourceSha256;
}

function continuationRecoveryReplayProjection(state, { decisionId = null, priorRecoveryDecisionFieldPresent = null } = {}) {
  const projection = structuredClone(state);
  // Recovery mode and the most recent failure can be recorded after a
  // correction is proposed. They do not alter the reviewed Plan or score.
  delete projection.failure;
  delete projection.manualRecoveryMode;
  delete projection.manualRecoveryDecisions;
  // Selecting a kept held-section correction retires the prior review-current
  // mode. Its exact value remains pinned in the manual replay baseline below.
  if (state.seedSource?.kind === HELD_SEED_KIND) delete projection.reviewCurrentMode;
  if (decisionId !== null) {
    projection.unitRecoveryDecisions = (projection.unitRecoveryDecisions ?? []).filter(item => item?.id !== decisionId);
    if (priorRecoveryDecisionFieldPresent === false && projection.unitRecoveryDecisions.length === 0) {
      delete projection.unitRecoveryDecisions;
    }
  }
  return projection;
}

function savedContinuationCandidateMatchesDecision(run, decision) {
  const source = decision?.source;
  if (!isObject(source) || !SHA256.test(source.candidateSha256 ?? '')
    || source.runStateSha256 !== decision.runStateSha256) return false;
  const { candidateSha256: _candidate, ...candidateSource } = source;
  const candidate = {
    schemaVersion: VERSION,
    runId: decision.runId,
    songId: decision.songId ?? null,
    runStateSha256: source.runStateSha256,
    seedSourceSha256: source.seedSourceSha256,
    source: candidateSource,
    baselineUnit: decision.baselineUnit
  };
  return sameUuid(candidate.runId, run.id)
    && sameOptionalUuid(candidate.songId, run.songId)
    && hash(candidate) === source.candidateSha256;
}

function hasExactManualOnlySelectionForDecision(state, decisionId) {
  const selection = state.manualRecoveryMode;
  const history = state.manualRecoveryDecisions;
  return isObject(selection)
    && selection.mode === 'manual_only'
    && selection.decisionId === decisionId
    && typeof selection.selectedAt === 'string'
    && Number.isFinite(Date.parse(selection.selectedAt))
    && new Date(selection.selectedAt).toISOString() === selection.selectedAt
    && SHA256.test(selection.sourceStateSha256 ?? '')
    && Array.isArray(history)
    && history.length > 0
    && same(history.at(-1), selection);
}

function manualRecoveryBaseline(state) {
  const modePresent = Object.hasOwn(state, 'manualRecoveryMode');
  const decisionsPresent = Object.hasOwn(state, 'manualRecoveryDecisions');
  return {
    schemaVersion: 1,
    modePresent,
    mode: modePresent ? structuredClone(state.manualRecoveryMode) : null,
    decisionsPresent,
    decisions: decisionsPresent ? structuredClone(state.manualRecoveryDecisions) : null,
    ...(state.seedSource?.kind === HELD_SEED_KIND ? {
      reviewCurrentModePresent: Object.hasOwn(state, 'reviewCurrentMode'),
      reviewCurrentMode: Object.hasOwn(state, 'reviewCurrentMode') ? structuredClone(state.reviewCurrentMode) : null
    } : {})
  };
}

function manualRecoveryReplayMatches(state, baseline, decisionId) {
  if (!isObject(baseline) || baseline.schemaVersion !== 1
    || typeof baseline.modePresent !== 'boolean' || typeof baseline.decisionsPresent !== 'boolean'
    || (baseline.modePresent ? baseline.mode !== null && !isObject(baseline.mode) : baseline.mode !== null)
    || (baseline.decisionsPresent ? !Array.isArray(baseline.decisions) : baseline.decisions !== null)) return false;

  const current = manualRecoveryBaseline(state);
  if (state.seedSource?.kind === HELD_SEED_KIND
    && (typeof baseline.reviewCurrentModePresent !== 'boolean'
      || (baseline.reviewCurrentModePresent ? baseline.reviewCurrentMode !== null && !isObject(baseline.reviewCurrentMode) : baseline.reviewCurrentMode !== null))) return false;
  if (same(current, baseline)) return true;
  if (state.seedSource?.kind === HELD_SEED_KIND && current.reviewCurrentModePresent) return false;

  const previousHistory = baseline.decisionsPresent ? baseline.decisions : [];
  const currentHistory = current.decisionsPresent ? current.decisions : [];
  const selection = state.manualRecoveryMode;
  return isObject(selection)
    && selection.mode === 'manual_only'
    && selection.decisionId === decisionId
    && hasExactManualOnlySelectionForDecision(state, decisionId)
    && currentHistory.length === previousHistory.length + 1
    && same(currentHistory.slice(0, previousHistory.length), previousHistory)
    && same(currentHistory.at(-1), selection);
}

function exactLegacyManualReplayMatches(run, state, decision, sourceState, selectedSourceFrame, { requireFrameAttached = true } = {}) {
  if (!isObject(sourceState) || !hasExactManualOnlySelectionForDecision(state, decision.id)
    || !savedContinuationCandidateMatchesDecision(run, decision)
    || hash(sourceState) !== decision.source.runStateSha256
    || decision.source.priorRecoveryDecisionFieldPresent !== Object.hasOwn(sourceState, 'unitRecoveryDecisions')) return false;
  const priorDecisions = sourceState.unitRecoveryDecisions ?? [];
  if (!Array.isArray(priorDecisions) || priorDecisions.some(item => item?.id === decision.id)) return false;
  const selectedSourceState = structuredClone(sourceState);
  selectedSourceState.unitRecoveryDecisions = [...structuredClone(priorDecisions), structuredClone(decision)];
  const selection = state.manualRecoveryMode;
  if (hash(selectedSourceState) !== selection.sourceStateSha256) return false;

  const priorManualDecisions = sourceState.manualRecoveryDecisions ?? [];
  if (!Array.isArray(priorManualDecisions)) return false;
  const expected = structuredClone(selectedSourceState);
  expected.manualRecoveryMode = structuredClone(selection);
  expected.manualRecoveryDecisions = [...structuredClone(priorManualDecisions), structuredClone(selection)];
  if (Object.hasOwn(state, 'failure')) expected.failure = structuredClone(state.failure);
  else delete expected.failure;

  const priorFrames = sourceState.continuationRecoverySourceFrames ?? [];
  const currentFrames = state.continuationRecoverySourceFrames ?? [];
  if (!Array.isArray(priorFrames) || !Array.isArray(currentFrames)) return false;
  if (requireFrameAttached) {
    if (!Array.isArray(state.continuationRecoverySourceFrames)
      || !selectedSourceFrame
      || !same(currentFrames, [...priorFrames, selectedSourceFrame])) return false;
    expected.continuationRecoverySourceFrames = [...structuredClone(priorFrames), structuredClone(selectedSourceFrame)];
  } else {
    if (!same(currentFrames, priorFrames)
      || Object.hasOwn(state, 'continuationRecoverySourceFrames') !== Object.hasOwn(sourceState, 'continuationRecoverySourceFrames')) return false;
    if (Object.hasOwn(sourceState, 'continuationRecoverySourceFrames')) {
      expected.continuationRecoverySourceFrames = structuredClone(priorFrames);
    } else delete expected.continuationRecoverySourceFrames;
  }
  return same(state, expected);
}

function legacyContinuationSourceFrameForDecision(run, state, decision) {
  const frames = state.continuationRecoverySourceFrames;
  if (!Array.isArray(frames)) return null;
  for (const frame of frames) {
    if (!validateContinuationRecoverySourceFrameRecord(run, state, frame)) return null;
  }
  const matches = frames.filter(frame => frame.decisionId === decision.id);
  if (matches.length !== 1 || matches[0].proposalSha256 !== decision.proposalSha256
    || matches[0].sourceRunStateSha256 !== decision.source?.runStateSha256) return null;
  return matches[0];
}

function assertDecisionDigest(decision, { allowPending = false } = {}) {
  requireObject(decision, 'decision');
  if (decision.schemaVersion !== VERSION || !['kept', ...(allowPending ? ['pending', 'dismissed'] : [])].includes(decision.status)) {
    reject('continuation_recovery_not_kept', 'Only an explicitly kept continuation correction can be attached.');
  }
  requireHash(decision.proposalSha256, 'decision.proposalSha256');
  if (decision.proposalSha256 !== hash(withoutProposalHash(decision))) reject('continuation_recovery_decision_corrupt', 'The continuation correction digest is invalid.');
  requireHash(decision.correctedUnitSha256, 'decision.correctedUnitSha256');
  if (hash(decision.correctedUnit) !== decision.correctedUnitSha256) reject('continuation_recovery_decision_corrupt', 'The corrected unit differs from its immutable digest.');
  if (typeof decision.reason !== 'string' || !decision.reason.trim() || typeof decision.engineeringDecision !== 'boolean') {
    reject('continuation_recovery_decision_corrupt', 'The continuation correction is missing its review reason or decision label.');
  }
  if (decision.source?.mode !== 'continuation_source') reject('continuation_recovery_decision_corrupt', 'The correction does not identify an imported continuation source.');
}

function validateRunStatus(run, { allowRunning = false, allowCompleted = false } = {}) {
  if (run.status === 'review_required') return;
  if (allowRunning && run.status === 'running' && typeof run.leaseToken === 'string' && run.leaseToken) return;
  if (allowCompleted && ['completed', 'cancelled'].includes(run.status)) return;
  reject('continuation_recovery_unavailable', 'Continuation recovery requires a stopped run with a review-required Plan-conformance result.');
}

function seedContext({ run, sourceRun, sourceProposal, sourceAppliedPlan = null, semanticRepairHistory = null,
  allowRunning = false, allowCompleted = false } = {}) {
  requireObject(run, 'run');
  const state = requireObject(run.state, 'run.state');
  validateRunStatus(run, { allowRunning, allowCompleted });
  const runId = normalizedUuid(run.id), runReviewId = normalizedUuid(run.reviewId);
  const runSongId = normalizedUuid(run.songId), baseRevisionId = normalizedUuid(state.baseRevisionId);
  if (!runId || !runReviewId || !runSongId || !baseRevisionId
    || !isObject(state.planDocument) || !Array.isArray(state.references)
    || !Array.isArray(state.seededUnits) || !isObject(state.seededPalette) || !Array.isArray(state.units)) {
    reject('continuation_recovery_stale', 'The run is missing its original imported units, seed proof, approved Plan, or reference snapshots.');
  }
  const planSha256 = hash(state.planDocument);
  if (state.planSha256 !== planSha256 || state.referenceSetSha256 !== referenceSetHash(state.references)) {
    reject('continuation_recovery_stale', 'The approved Plan or reference-set hash no longer matches the run snapshots.');
  }
  const heldSeed = state.seedSource?.kind === HELD_SEED_KIND;
  let authenticatedSeed;
  try {
    const validateSeed = heldSeed ? validateHeldCompositionDraftSeed : validateCompositionContinuationSeed;
    authenticatedSeed = validateSeed({
      sourceRun, sourceProposal, sourceAppliedPlan,
      seedSource: state.seedSource,
      units: state.seededUnits,
      palette: state.seededPalette,
      ...(heldSeed ? { composition: state.seededComposition, compositionSha256: state.seededCompositionSha256 } : {}),
      planDocument: state.planDocument,
      references: state.references
    });
  } catch (error) {
    reject('continuation_recovery_seed_invalid', `The imported source proof could not be authenticated: ${error.message}`);
  }
  if (!sameUuid(runId, authenticatedSeed.seedSource.targetRunId)
    || !sameUuid(runReviewId, authenticatedSeed.seedSource.targetPlanReviewId)
    || !sameUuid(baseRevisionId, authenticatedSeed.seedSource.targetPlanRevisionId)
    || state.planSha256 !== authenticatedSeed.seedSource.targetPlanSha256
    || state.referenceSetSha256 !== authenticatedSeed.seedSource.targetReferenceSetSha256
    || !sameUuid(runSongId, authenticatedSeed.seedSource.sourceSongId)) {
    reject('continuation_recovery_stale', 'The current run identity differs from the authenticated continuation seed.');
  }
  if (state.requiresPlanConformance !== true || ![HELD_SEED_KIND, 'completed_composition_continuation'].includes(state.seedSource?.kind)) {
    reject('continuation_recovery_stale', 'Only a complete imported continuation that requires Plan conformance can be corrected here.');
  }
  if (heldSeed) {
    const decisions = state.unitRecoveryDecisions ?? [], attachments = state.unitRecoveryAttachments ?? [];
    const repairs = state.semanticRepairs ?? [], intents = state.semanticRepairIntents ?? [], failures = state.semanticRepairFailures ?? [];
    if (!same(state.palette, authenticatedSeed.palette)
      || !Array.isArray(repairs) || repairs.length || !Array.isArray(intents) || intents.length || !Array.isArray(failures) || failures.length
      || !Array.isArray(decisions) || !Array.isArray(attachments)
      || decisions.some(decision => decision?.source?.mode !== 'continuation_source')
      || attachments.some(attachment => !decisions.some(decision => decision?.id === attachment?.decisionId))) {
      reject('continuation_recovery_stale', 'A held draft may change only through kept, exact imported-section corrections; its palette and original seed stay unchanged.');
    }
  }
  if (state.seededUnits.length !== state.units.length || !state.units.length) {
    reject('continuation_recovery_stale', 'The full imported arrangement must remain present while reviewing a continuation correction.');
  }
  const plan = state.planDocument.musicalPlan ?? state.planDocument;
  if (!Array.isArray(plan.occurrences) || plan.occurrences.length !== state.units.length) {
    reject('continuation_recovery_stale', 'The complete imported unit set no longer matches the approved Plan form.');
  }
  const stateSha256 = hash(state);
  return {
    run, state, stateSha256, runId, runReviewId, runSongId, baseRevisionId, plan, occurrences: plan.occurrences,
    seedSource: state.seedSource, seedSourceSha256: state.seedSource.seedSourceSha256,
    seedUnits: authenticatedSeed.units, palette: authenticatedSeed.palette,
    sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory, heldSeed
  };
}

function assemble({ run, state, units, reviewState = 'review_required' }) {
  const saved = isObject(state.composition) ? state.composition : null;
  const sourcePlanRevisionId = saved?.sourceIntegrity?.planRevisionId ?? saved?.sourcePlanRevisionId ?? state.baseRevisionId;
  const sourceRunId = saved?.provenance?.runId ?? run.id;
  const sourcePlanReviewId = saved?.provenance?.planReviewId ?? run.reviewId;
  if (!sameUuid(sourcePlanRevisionId, state.baseRevisionId)
    || (saved?.sourcePlanRevisionId != null && saved?.sourceIntegrity?.planRevisionId != null
      && saved.sourcePlanRevisionId !== saved.sourceIntegrity.planRevisionId)
    || !sameUuid(sourceRunId, run.id)
    || (sourcePlanReviewId != null && !sameUuid(sourcePlanReviewId, run.reviewId))) {
    reject('continuation_recovery_stale', 'The saved composition identity envelope no longer matches the approved continuation run.');
  }
  return assembleCompositionV3({
    planDocument: state.planDocument,
    // Preserve the exact spelling of the immutable composition envelope. SQL
    // UUID comparisons are case-insensitive, but these strings participate in
    // the saved composition hash and must not be normalized during replay.
    planRevisionId: sourcePlanRevisionId,
    planSha256: state.planSha256,
    runId: sourceRunId,
    planReviewId: sourcePlanReviewId,
    referenceSetSha256: state.referenceSetSha256,
    units,
    title: state.compositionTitle ?? state.composition?.title,
    reviewState
  });
}

function validateWholeUnits(context, units, { errorCode = 'continuation_recovery_invalid_correction' } = {}) {
  if (!Array.isArray(units) || units.length !== context.occurrences.length) reject(errorCode, 'The full ordered unit set is required.');
  const checked = [];
  for (let index = 0; index < units.length; index += 1) {
    const occurrence = context.occurrences[index];
    if (units[index]?.occurrenceId !== occurrence?.id) reject(errorCode, `Unit ${index} does not match its Plan occurrence.`);
    try {
      const unit = validateCompositionUnitV3(units[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.runId,
        occurrenceId: occurrence.id
      });
      validateUnitSourceLocks(unit, context.plan, context.state.references, occurrence);
      checked.push(unit);
    } catch (error) { reject(errorCode, `The saved unit ${occurrence.id} is invalid: ${error.message}`); }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: checked }); }
  catch (error) { reject(errorCode, `The full motif history is invalid: ${error.message}`); }
  let composition;
  try {
    composition = assemble({ run: context.run, state: context.state, units: checked,
      reviewState: context.state.composition?.reviewState ?? 'review_required' });
    validateCompositionSourceLocks(composition, context.plan, context.state.references);
  } catch (error) { reject(errorCode, `The full arrangement cannot be assembled with its reviewed source locks: ${error.message}`); }
  return { units: checked, composition, compositionSha256: hash(composition) };
}

function verifyConformance(context, { requireFailed = true, historicalCompositions = [] } = {}) {
  const report = context.state.planConformance;
  if (!context.state.composition || !isObject(context.state.composition)
    || context.state.compositionSha256 !== hash(context.state.composition)
    || !isObject(report) || report.contractVersion !== 1
    || !['review_required', 'pass'].includes(report.status)
    || report.planSha256 !== context.state.planSha256) {
    reject('continuation_recovery_stale', 'The whole-score conformance result does not match the exact saved Plan and composition.');
  }
  if (report.compositionSha256 !== context.state.compositionSha256) {
    const originalReview = context.heldSeed && report.status === 'review_required'
      && historicalCompositions.some(item => item.compositionSha256 === report.compositionSha256
        && item.conformanceSnapshot && same(item.conformanceSnapshot, report));
    if (!originalReview) reject('continuation_recovery_stale', 'The saved assessment is not bound to the current score or an authenticated earlier held score in this exact correction chain.');
  }
  const failed = report.failedOccurrenceIds;
  if (!Array.isArray(failed) || new Set(failed).size !== failed.length
    || failed.some(id => !context.occurrences.some(item => item.id === id))) {
    reject('continuation_recovery_stale', 'The conformance result contains invalid failed occurrence identities.');
  }
  if (requireFailed && report.status !== 'review_required') reject('continuation_recovery_stale', 'The whole-score conformance result no longer requires a correction.');
  return report;
}

function attachmentRecords(context) {
  const decisions = context.state.unitRecoveryDecisions ?? [];
  const attachments = context.state.unitRecoveryAttachments ?? [];
  if (!Array.isArray(decisions) || !Array.isArray(attachments)) reject('continuation_recovery_stale', 'The saved correction history is malformed.');
  const continuationDecisions = decisions.filter(item => item?.source?.mode === 'continuation_source');
  const continuationAttachments = attachments.filter(item => {
    const decision = decisions.find(saved => saved?.id === item?.decisionId);
    return decision?.source?.mode === 'continuation_source';
  });
  const decisionIds = new Set();
  const retryIds = new Set();
  for (const decision of continuationDecisions) {
    assertDecisionDigest(decision, { allowPending: true });
    if (decisionIds.has(decision.id)) reject('continuation_recovery_stale', 'Continuation correction decision IDs must be unique.');
    decisionIds.add(decision.id);
  }
  for (const attachment of continuationAttachments) {
    const fields = ['schemaVersion','decisionId','proposalSha256','occurrenceId','targetUnitIndex','replacesExistingUnit','beforeUnitSha256','correctedUnitSha256','sourceSeedSha256','attachedAt','attachmentSha256'];
    if (!isObject(attachment) || Object.keys(attachment).length !== fields.length || Object.keys(attachment).some(key => !fields.includes(key))
      || attachment.schemaVersion !== VERSION || typeof attachment.decisionId !== 'string'
      || !Number.isSafeInteger(attachment.targetUnitIndex) || attachment.targetUnitIndex < 0
      || attachment.replacesExistingUnit !== true || typeof attachment.occurrenceId !== 'string'
      || typeof attachment.attachedAt !== 'string' || !Number.isFinite(Date.parse(attachment.attachedAt))
      || new Date(attachment.attachedAt).toISOString() !== attachment.attachedAt
      || !SHA256.test(attachment.attachmentSha256 ?? '') || attachment.attachmentSha256 !== hash(withoutAttachmentHash(attachment))) {
      reject('continuation_recovery_attachment_corrupt', 'A saved continuation attachment failed its immutable integrity check.');
    }
    if (retryIds.has(attachment.decisionId)) reject('continuation_recovery_attachment_corrupt', 'A continuation correction cannot be attached more than once.');
    retryIds.add(attachment.decisionId);
  }
  return { decisions: continuationDecisions, attachments: continuationAttachments };
}

function verifyDecisionSource(context, decision, { currentPins = false, historicalCompositions = [] } = {}) {
  const source = requireObject(decision.source, 'decision.source');
  const index = context.occurrences.findIndex(item => item.id === source.occurrenceId);
  if (source.mode !== 'continuation_source' || index < 0 || source.targetUnitIndex !== index || source.replacesExistingUnit !== true
    || source.seedSourceSha256 !== context.seedSourceSha256
    || !sameUuid(source.sourceRunId, context.seedSource.sourceRunId)
    || source.sourceRunStateSha256 !== context.seedSource.sourceRunStateSha256
    || !sameUuid(source.reviewId, context.runReviewId) || !sameUuid(source.baseRevisionId, context.baseRevisionId)
    || source.planSha256 !== context.state.planSha256 || source.referenceSetSha256 !== context.state.referenceSetSha256) {
    reject('continuation_recovery_stale', 'The correction no longer matches its authenticated seed and approved target Plan.');
  }
  requireHash(source.sourceRunStateSha256, 'source.sourceRunStateSha256');
  requireHash(source.runStateSha256, 'source.runStateSha256');
  if (context.heldSeed) {
    if (source.sourceKind !== HELD_SEED_KIND || Object.hasOwn(source, 'sourceProposalId') || Object.hasOwn(source, 'sourceProposalSha256')) {
      reject('continuation_recovery_stale', 'The correction must retain its held-draft identity without a completed source proposal.');
    }
    for (const field of HELD_SOURCE_HASH_FIELDS) {
      requireHash(source[field], `source.${field}`);
      if (source[field] !== context.seedSource[field]) reject('continuation_recovery_stale', 'The correction no longer pins its original held score, negative review, and SQL source proof.');
    }
  } else {
    if (source.sourceKind !== undefined || !sameUuid(source.sourceProposalId, context.seedSource.sourceProposalId)
      || source.sourceProposalSha256 !== context.seedSource.sourceProposalSha256) {
      reject('continuation_recovery_stale', 'The correction no longer pins its completed source proposal.');
    }
    requireHash(source.sourceProposalSha256, 'source.sourceProposalSha256');
  }
  requireHash(source.seedSourceSha256, 'source.seedSourceSha256');
  requireHash(source.beforeUnitSha256, 'source.beforeUnitSha256');
  requireHash(source.originalSeedUnitSha256, 'source.originalSeedUnitSha256');
  requireHash(source.compositionSha256, 'source.compositionSha256');
  requireHash(source.planConformanceSha256, 'source.planConformanceSha256');
  requireHash(source.allUnitsSha256, 'source.allUnitsSha256');
  if (source.replayStateProjectionSha256 !== undefined) requireHash(source.replayStateProjectionSha256, 'source.replayStateProjectionSha256');
  if (source.replayStateProjectionSha256 !== undefined
    && (!isObject(source.manualRecoveryBaseline) || source.manualRecoveryBaseline.schemaVersion !== 1)) {
    reject('continuation_recovery_decision_corrupt', 'The correction is missing its original manual-recovery replay baseline.');
  }
  if (typeof source.priorRecoveryDecisionFieldPresent !== 'boolean') {
    reject('continuation_recovery_decision_corrupt', 'The correction is missing its original recovery-history field-presence pin.');
  }
  if (decision.runStateSha256 !== undefined && !savedContinuationCandidateMatchesDecision(context.run, decision)) {
    reject('continuation_recovery_decision_corrupt', 'The saved correction no longer matches its original authenticated candidate digest.');
  }
  if (!Array.isArray(source.unitSha256s) || source.unitSha256s.length !== context.occurrences.length
    || source.unitSha256s.some(item => !SHA256.test(item))) reject('continuation_recovery_decision_corrupt', 'The correction does not pin every saved unit.');
  if (!isObject(source.planConformanceSnapshot) || hash(source.planConformanceSnapshot) !== source.planConformanceSha256
    || source.planConformanceSnapshot.contractVersion !== 1 || source.planConformanceSnapshot.status !== 'review_required'
    || source.planConformanceSnapshot.planSha256 !== source.planSha256
    || (!context.heldSeed && source.planConformanceSnapshot.compositionSha256 !== source.compositionSha256)
    || !Array.isArray(source.failedOccurrenceIds)
    || hash(source.failedOccurrenceIds) !== hash(source.planConformanceSnapshot.failedOccurrenceIds)
    || !source.failedOccurrenceIds.includes(source.occurrenceId)) {
    reject('continuation_recovery_decision_corrupt', 'The correction’s saved whole-score conformance evidence is invalid.');
  }
  if (source.originalSeedUnitSha256 !== hash(context.seedUnits[index])) reject('continuation_recovery_stale', 'The original imported unit snapshot has changed.');
  if (currentPins) {
    const report = verifyConformance(context, { historicalCompositions });
    if (source.runStateSha256 !== context.stateSha256
      || source.compositionSha256 !== context.state.compositionSha256
      || source.planConformanceSha256 !== hash(report)
      || source.allUnitsSha256 !== hash(context.state.units)
      || hash(source.unitSha256s) !== hash(context.state.units.map(hash))) {
      reject('continuation_recovery_stale', 'The proposal was prepared against different run, composition, conformance, or unit snapshots.');
    }
  }
  return index;
}

function validateCorrectedWhole(context, index, correctedUnit, baselineUnit, unitsBefore) {
  requireObject(correctedUnit, 'correctedUnit');
  if (hash(correctedUnit) === hash(baselineUnit)) reject('continuation_recovery_unchanged', 'The correction must change the selected imported unit.', 400);
  const occurrence = context.occurrences[index];
  const expected = {
    schemaVersion: 1,
    runId: context.runId,
    planRevisionId: context.baseRevisionId,
    planSha256: context.state.planSha256,
    occurrenceId: occurrence.id
  };
  for (const [key, value] of Object.entries(expected)) {
    if (correctedUnit[key] !== value || baselineUnit[key] !== value) reject('continuation_recovery_identity_mismatch', `The corrected unit ${key} must remain bound to this approved continuation.`, 400);
  }
  let normalized;
  try { normalized = expandCompositionPatterns(normalizeCompositionUnitRationals(correctedUnit)); }
  catch (error) { reject('continuation_recovery_invalid_correction', `The corrected unit’s exact patterns could not be expanded: ${error.message}`, 400); }
  try { normalized = reorderCompositionUnitEntryVoiceV3(normalized).unit; }
  catch (error) { reject('continuation_recovery_invalid_correction', error.message, 400); }
  const proposedUnits = structuredClone(unitsBefore);
  proposedUnits[index] = normalized;
  let compiled;
  try { compiled = compileCompositionBoundaryReceipts({ planDocument: context.state.planDocument, units: proposedUnits }); }
  catch (error) { reject('continuation_recovery_invalid_correction', `The corrected boundary receipts are invalid: ${error.message}`, 400); }
  for (let other = 0; other < compiled.compiledUnits.length; other += 1) {
    if (other !== index && hash(compiled.compiledUnits[other]) !== hash(unitsBefore[other])) {
      reject('continuation_recovery_invalid_correction', 'The correction would change another imported occurrence.', 400);
    }
  }
  const validated = validateWholeUnits(context, compiled.compiledUnits);
  return { correctedUnit: validated.units[index], units: validated.units, composition: validated.composition, compositionSha256: validated.compositionSha256 };
}

function replaySemanticRepairAttachments(context, { allowUnattachedDecisionId = null, verifyCurrentComposition = true } = {}) {
  const { state, semanticRepairHistory } = context;
  const audits = state.semanticRepairs ?? [];
  if (!Array.isArray(audits) || audits.length === 0) return null;
  if (!isObject(semanticRepairHistory)
    || !Array.isArray(semanticRepairHistory.audits)
    || !same(semanticRepairHistory.audits, audits)
    || !same(semanticRepairHistory.units, state.units)
    || !same(semanticRepairHistory.composition, state.composition)
    || semanticRepairHistory.compositionSha256 !== state.compositionSha256) {
    reject('continuation_recovery_semantic_history_invalid',
      'The exact authenticated semantic-repair replay for the current saved score is required before editing an imported section.');
  }
  if (!Array.isArray(state.unitRecoveryDecisions ?? []) || !Array.isArray(state.unitRecoveryAttachments ?? [])) {
    reject('continuation_recovery_stale', 'The saved correction history is malformed.');
  }
  const decisions = state.unitRecoveryDecisions ?? [];
  const attachments = state.unitRecoveryAttachments ?? [];
  const decisionsById = new Map();
  for (const decision of decisions) {
    if (!isObject(decision) || typeof decision.id !== 'string' || decisionsById.has(decision.id)
      || !['pending', 'kept', 'dismissed'].includes(decision.status)) {
      reject('continuation_recovery_stale', 'Saved correction decisions have invalid or duplicate identities.');
    }
    decisionsById.set(decision.id, decision);
  }
  const attachedIds = new Set();
  const lastAttachmentByTarget = new Map();
  for (const attachment of attachments) {
    if (!isObject(attachment) || typeof attachment.decisionId !== 'string' || attachedIds.has(attachment.decisionId)) {
      reject('continuation_recovery_attachment_corrupt', 'Saved correction attachments have invalid or duplicate identities.');
    }
    const decision = decisionsById.get(attachment.decisionId);
    if (!decision || decision.status !== 'kept') {
      reject('continuation_recovery_attachment_corrupt', 'An attachment does not refer to one kept correction.');
    }
    attachedIds.add(attachment.decisionId);
    if (decision.source?.mode === 'continuation_source') {
      const index = context.occurrences.findIndex(item => item.id === decision.source.occurrenceId);
      if (index < 0 || decision.source.targetUnitIndex !== index || attachment.occurrenceId !== decision.source.occurrenceId
        || attachment.targetUnitIndex !== index || attachment.proposalSha256 !== decision.proposalSha256) {
        reject('continuation_recovery_attachment_corrupt', 'An imported correction attachment does not match its saved occurrence and decision.');
      }
      lastAttachmentByTarget.set(index, { decision, attachment });
    }
  }
  for (const decision of decisions) {
    if (decision.status === 'kept' && !attachedIds.has(decision.id) && decision.id !== allowUnattachedDecisionId) {
      reject('continuation_recovery_attachment_missing', 'A kept correction has not been attached to the current score.');
    }
    if (decision.status !== 'kept' && attachedIds.has(decision.id)) {
      reject('continuation_recovery_attachment_corrupt', 'A dismissed or pending correction cannot be attached.');
    }
  }
  if (allowUnattachedDecisionId && attachedIds.has(allowUnattachedDecisionId)) {
    reject('continuation_recovery_attachment_corrupt', 'A correction marked for attachment is already attached.');
  }
  const current = validateWholeUnits(context, semanticRepairHistory.units);
  if (current.compositionSha256 !== state.compositionSha256 || !same(current.composition, state.composition)) {
    reject('continuation_recovery_semantic_history_invalid', 'The authenticated semantic repair result does not reproduce the current full score.');
  }
  if (verifyCurrentComposition) verifyConformance(context, { requireFailed: false });
  return {
    decisions: decisions.filter(item => item.source?.mode === 'continuation_source'),
    attachments: attachments.filter(item => decisionsById.get(item.decisionId)?.source?.mode === 'continuation_source'),
    units: structuredClone(semanticRepairHistory.units), attachedIds, lastAttachmentByTarget,
    historicalCompositions: [{ units: structuredClone(semanticRepairHistory.units), composition: structuredClone(semanticRepairHistory.composition),
      compositionSha256: semanticRepairHistory.compositionSha256, conformanceSnapshot: structuredClone(state.planConformance) }], current
  };
}

function replayAttachments(context, { allowUnattachedDecisionId = null, verifyCurrentComposition = true } = {}) {
  if ((context.state.semanticRepairs ?? []).length) {
    return replaySemanticRepairAttachments(context, { allowUnattachedDecisionId, verifyCurrentComposition });
  }
  const { decisions, attachments } = attachmentRecords(context);
  let units = structuredClone(context.seedUnits);
  const attachedIds = new Set();
  const lastAttachmentByTarget = new Map();
  const source = context.seedSource;
  const initial = validateWholeUnits(context, units);
  const historicalCompositions = [{ units: structuredClone(units), composition: initial.composition, compositionSha256: initial.compositionSha256, conformanceSnapshot: null }];
  for (const attachment of attachments) {
    const decision = decisions.find(item => item.id === attachment.decisionId);
    if (!decision || decision.status !== 'kept' || attachedIds.has(decision.id)) reject('continuation_recovery_attachment_corrupt', 'Every continuation attachment must point to one unique kept decision.');
    const index = verifyDecisionSource(context, decision);
    if (attachment.occurrenceId !== decision.source.occurrenceId || attachment.targetUnitIndex !== index
      || attachment.proposalSha256 !== decision.proposalSha256
      || attachment.beforeUnitSha256 !== hash(units[index])
      || decision.source.beforeUnitSha256 !== hash(units[index])
      || attachment.correctedUnitSha256 !== decision.correctedUnitSha256
      || attachment.sourceSeedSha256 !== source.seedSourceSha256
      || decision.source.allUnitsSha256 !== hash(units)
      || hash(decision.source.unitSha256s) !== hash(units.map(hash))) {
      reject('continuation_recovery_attachment_corrupt', 'A saved correction attachment does not continue the exact prior imported-unit state.');
    }
    const previous = lastAttachmentByTarget.get(index) ?? null;
    const predecessor = decision.source.predecessor ?? null;
    if ((previous == null && predecessor !== null)
      || (previous && (!predecessor || predecessor.decisionId !== previous.decision.id
        || predecessor.proposalSha256 !== previous.decision.proposalSha256
        || predecessor.attachmentSha256 !== previous.attachment.attachmentSha256))) {
      reject('continuation_recovery_attachment_corrupt', 'The correction does not name the exact prior replacement for its occurrence.');
    }
    const beforeComposition = validateWholeUnits(context, units).composition;
    if (hash(beforeComposition) !== decision.source.compositionSha256) reject('continuation_recovery_attachment_corrupt', 'The correction’s full composition pin does not match the exact preceding units.');
    const report = decision.source.planConformanceSnapshot;
    const reviewedPredecessor = report.compositionSha256 === hash(beforeComposition);
    const retainedHeldReview = context.heldSeed && historicalCompositions.some(item =>
      item.compositionSha256 === report.compositionSha256 && item.conformanceSnapshot && same(item.conformanceSnapshot, report));
    if ((!reviewedPredecessor && !retainedHeldReview) || report.planSha256 !== context.state.planSha256
      || report.status !== 'review_required' || report.contractVersion !== 1) {
      reject('continuation_recovery_attachment_corrupt', 'The correction’s assessment does not match its preceding score or an authenticated earlier held score.');
    }
    if (reviewedPredecessor) historicalCompositions.at(-1).conformanceSnapshot = structuredClone(report);
    if (hash(decision.baselineUnit) !== decision.source.beforeUnitSha256) reject('continuation_recovery_decision_corrupt', 'The correction baseline differs from its pinned imported unit.');
    const replacement = validateCorrectedWhole(context, index, decision.correctedUnit, decision.baselineUnit, units);
    if (hash(replacement.correctedUnit) !== decision.correctedUnitSha256
      || hash(deepDiff(decision.baselineUnit, replacement.correctedUnit)) !== hash(decision.changes)) {
      reject('continuation_recovery_decision_corrupt', 'The exact diff no longer matches the attached correction.');
    }
    const expectedAttachment = {
      schemaVersion: VERSION,
      decisionId: decision.id,
      proposalSha256: decision.proposalSha256,
      occurrenceId: decision.source.occurrenceId,
      targetUnitIndex: index,
      replacesExistingUnit: true,
      beforeUnitSha256: hash(units[index]),
      correctedUnitSha256: decision.correctedUnitSha256,
      sourceSeedSha256: source.seedSourceSha256,
      attachedAt: attachment.attachedAt
    };
    if (hash(expectedAttachment) !== hash(withoutAttachmentHash(attachment))) reject('continuation_recovery_attachment_corrupt', 'The attachment fields do not exactly match their kept decision.');
    units = replacement.units;
    attachedIds.add(decision.id);
    const entry = { decision, attachment };
    lastAttachmentByTarget.set(index, entry);
    historicalCompositions.push({ units: structuredClone(units), composition: replacement.composition,
      compositionSha256: hash(replacement.composition), conformanceSnapshot: null });
  }
  for (const decision of decisions) {
    if (decision.status === 'kept' && !attachedIds.has(decision.id) && decision.id !== allowUnattachedDecisionId) {
      reject('continuation_recovery_attachment_missing', 'A kept correction has not been attached to the current continuation yet.');
    }
    if (decision.status !== 'kept' && attachedIds.has(decision.id)) reject('continuation_recovery_attachment_corrupt', 'A dismissed or pending correction cannot be attached.');
  }
  if (hash(units) !== hash(context.state.units)) reject('continuation_recovery_stale', 'The current units differ from the authenticated seed and exact kept-correction attachment history.');
  const current = validateWholeUnits(context, context.state.units);
  if (verifyCurrentComposition) {
    if (hash(context.state.composition) !== context.state.compositionSha256) {
      reject('continuation_recovery_stale', 'The saved complete composition hash is invalid.');
    }
    if (hash(current.composition) !== context.state.compositionSha256) {
      const latestAttachment = attachments.at(-1);
      const latestDecision = latestAttachment && decisions.find(item => item.id === latestAttachment.decisionId);
      const preceding = historicalCompositions.at(-2);
      const exactCheckpointGap = latestDecision && preceding
        && hash(context.state.composition) === context.state.compositionSha256
        && context.state.compositionSha256 === latestDecision.source.compositionSha256
        && hash(context.state.composition) === hash(preceding.composition)
        && hash(context.state.planConformance) === latestDecision.source.planConformanceSha256
        && stableJson(context.state.planConformance) === stableJson(latestDecision.source.planConformanceSnapshot)
        && preceding.compositionSha256 === latestDecision.source.compositionSha256
        && preceding.conformanceSnapshot != null
        && stableJson(preceding.conformanceSnapshot) === stableJson(latestDecision.source.planConformanceSnapshot);
      if (!exactCheckpointGap) reject('continuation_recovery_stale', 'The saved complete composition differs from its authenticated current unit set.');
    } else {
      verifyConformance(context, { requireFailed: false, historicalCompositions });
    }
  }
  return { decisions, attachments, units, attachedIds, lastAttachmentByTarget, historicalCompositions, current };
}

function makeSource(context, index, previousTargetAttachment = null, historicalCompositions = []) {
  const conformance = verifyConformance(context, { historicalCompositions });
  return {
    mode: 'continuation_source',
    occurrenceId: context.occurrences[index].id,
    targetUnitIndex: index,
    replacesExistingUnit: true,
    beforeUnitSha256: hash(context.state.units[index]),
    originalSeedUnitSha256: hash(context.seedUnits[index]),
    seedSourceSha256: context.seedSourceSha256,
    sourceRunId: context.seedSource.sourceRunId,
    sourceRunStateSha256: context.seedSource.sourceRunStateSha256,
    ...(context.heldSeed ? {
      sourceKind: HELD_SEED_KIND,
      ...Object.fromEntries(HELD_SOURCE_HASH_FIELDS.map(field => [field, context.seedSource[field]]))
    } : { sourceProposalId: context.seedSource.sourceProposalId, sourceProposalSha256: context.seedSource.sourceProposalSha256 }),
    reviewId: context.run.reviewId,
    baseRevisionId: context.state.baseRevisionId,
    planSha256: context.state.planSha256,
    referenceSetSha256: context.state.referenceSetSha256,
    runStateSha256: context.stateSha256,
    replayStateProjectionSha256: hash(continuationRecoveryReplayProjection(context.state)),
    manualRecoveryBaseline: manualRecoveryBaseline(context.state),
    compositionSha256: context.state.compositionSha256,
    planConformanceSha256: hash(conformance),
    planConformanceSnapshot: structuredClone(conformance),
    failedOccurrenceIds: [...conformance.failedOccurrenceIds],
    allUnitsSha256: hash(context.state.units),
    unitSha256s: context.state.units.map(hash),
    priorRecoveryDecisionFieldPresent: Object.hasOwn(context.state, 'unitRecoveryDecisions'),
    predecessor: previousTargetAttachment ? {
      decisionId: previousTargetAttachment.decision.id,
      proposalSha256: previousTargetAttachment.decision.proposalSha256,
      attachmentSha256: previousTargetAttachment.attachment.attachmentSha256
    } : null
  };
}

/** Replay the original authenticated seed plus every explicitly kept section edit.
 * Callers tolerating a pre-review checkpoint must still compare current's exact
 * composition and hash; a fresh SQL-authenticated conformance result is required
 * separately before publishing or adopting it.
 */
export function validateCompositionContinuationRecoveryHistory({ run, sourceRun, sourceProposal, sourceAppliedPlan = null,
  semanticRepairHistory = null, allowUnattachedDecisionId = null, verifyCurrentComposition = true } = {}) {
  const context = seedContext({ run, sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory,
    allowRunning: true, allowCompleted: true });
  return replayAttachments(context, { allowUnattachedDecisionId, verifyCurrentComposition });
}

export function buildCompositionContinuationRecoveryCandidate({ run, sourceRun, sourceProposal, sourceAppliedPlan = null,
  semanticRepairHistory = null, occurrenceId } = {}) {
  const context = seedContext({ run, sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory });
  const history = replayAttachments(context);
  const conformance = verifyConformance(context, { historicalCompositions: history.historicalCompositions });
  if (!Array.isArray(conformance.failedOccurrenceIds) || !conformance.failedOccurrenceIds.length) {
    reject('continuation_recovery_unavailable', 'The failed conformance result has no occurrence available for correction.');
  }
  const index = context.occurrences.findIndex(item => item.id === occurrenceId);
  if (index < 0 || !conformance.failedOccurrenceIds.includes(occurrenceId)) {
    reject('continuation_recovery_target_invalid', 'Only an occurrence explicitly named in the saved failed conformance result can be corrected.');
  }
  const source = makeSource(context, index, history.lastAttachmentByTarget.get(index) ?? null, history.historicalCompositions);
  const candidate = {
    schemaVersion: VERSION,
    runId: run.id,
    songId: run.songId ?? null,
    runStateSha256: context.stateSha256,
    seedSourceSha256: context.seedSourceSha256,
    source,
    baselineUnit: structuredClone(context.state.units[index])
  };
  candidate.candidateSha256 = hash(candidateCore(candidate));
  return candidate;
}

function verifyCandidate({ run, candidate, sourceRun, sourceProposal, sourceAppliedPlan = null, semanticRepairHistory = null } = {}) {
  requireObject(candidate, 'candidate');
  if (candidate.schemaVersion !== VERSION || !sameUuid(candidate.runId, run.id) || !sameOptionalUuid(candidate.songId, run.songId)) {
    reject('continuation_recovery_stale', 'The section candidate belongs to another continuation run.');
  }
  requireHash(candidate.candidateSha256, 'candidate.candidateSha256');
  if (candidate.candidateSha256 !== hash(candidateCore(candidate))) reject('continuation_recovery_candidate_mismatch', 'The candidate digest is invalid.');
  const context = seedContext({ run, sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory });
  if (candidate.runStateSha256 !== context.stateSha256 || candidate.seedSourceSha256 !== context.seedSourceSha256) {
    reject('continuation_recovery_stale', 'The section candidate was prepared against another run or imported source proof.');
  }
  const history = replayAttachments(context);
  const index = verifyDecisionSource(context, { source: candidate.source }, { currentPins: true, historicalCompositions: history.historicalCompositions });
  if (hash(candidate.baselineUnit) !== candidate.source.beforeUnitSha256
    || hash(candidate.baselineUnit) !== hash(context.state.units[index])) {
    reject('continuation_recovery_candidate_mismatch', 'The editable baseline differs from the exact saved imported unit.');
  }
  const rebuilt = buildCompositionContinuationRecoveryCandidate({ run, sourceRun, sourceProposal, sourceAppliedPlan,
    semanticRepairHistory, occurrenceId: candidate.source.occurrenceId });
  if (rebuilt.candidateSha256 !== candidate.candidateSha256 || hash(candidateCore(rebuilt)) !== hash(candidateCore(candidate))) {
    reject('continuation_recovery_candidate_mismatch', 'The candidate no longer matches the authenticated source, full score, and conformance result.');
  }
  return { context, index, history };
}

export function buildCompositionContinuationRecoveryProposal({ run, candidate, sourceRun, sourceProposal, sourceAppliedPlan = null,
  semanticRepairHistory = null, correctedUnit, reason, engineeringDecision = false } = {}) {
  const verified = verifyCandidate({ run, candidate, sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory });
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000) reject('invalid_continuation_recovery', 'A correction reason must contain 1 to 2000 characters.', 400);
  if (typeof engineeringDecision !== 'boolean') reject('invalid_continuation_recovery', 'engineeringDecision must be a boolean.', 400);
  const { context, index, history } = verified;
  if (history.decisions.some(item => item.status === 'pending')) reject('continuation_recovery_pending', 'Keep or dismiss the current continuation correction before proposing another.');
  if (history.decisions.some(item => item.status === 'kept' && !history.attachedIds.has(item.id))) reject('continuation_recovery_attachment_missing', 'Continue the saved run so its kept correction is attached before proposing another.');
  const replacement = validateCorrectedWhole(context, index, correctedUnit, candidate.baselineUnit, context.state.units);
  const correctedUnitSha256 = hash(replacement.correctedUnit);
  const changes = deepDiff(candidate.baselineUnit, replacement.correctedUnit);
  if (!changes.length) reject('continuation_recovery_unchanged', 'The corrected unit must contain an exact change.', 400);
  const decision = {
    schemaVersion: VERSION,
    id: newId(),
    status: 'pending',
    runId: context.run.id,
    songId: context.run.songId ?? null,
    runStateSha256: context.stateSha256,
    source: { ...structuredClone(candidate.source), candidateSha256: candidate.candidateSha256 },
    baselineUnit: structuredClone(candidate.baselineUnit),
    correctedUnit: replacement.correctedUnit,
    correctedUnitSha256,
    changes,
    reason: reason.trim(),
    engineeringDecision
  };
  decision.proposalSha256 = hash(withoutProposalHash(decision));
  return decision;
}

function verifyDecisionInRun(context, decision) {
  assertDecisionDigest(decision);
  if (!sameUuid(decision.runId, context.runId) || !sameOptionalUuid(decision.songId, context.runSongId)) {
    reject('continuation_recovery_stale', 'The kept correction belongs to another run.');
  }
  const saved = (context.state.unitRecoveryDecisions ?? []).find(item => item?.id === decision.id);
  if (!saved || saved.status !== 'kept' || saved.proposalSha256 !== decision.proposalSha256
    || hash(withoutProposalHash(saved)) !== hash(withoutProposalHash(decision))) {
    reject('continuation_recovery_stale', 'The correction is not the exact immutable kept decision saved on this run.');
  }
  return saved;
}

export function validateAcceptedCompositionContinuationRecovery({ run, decision, sourceRun, sourceProposal, sourceAppliedPlan = null,
  semanticRepairHistory = null, alreadyAttached = false } = {}) {
  requireObject(decision, 'decision');
  const context = seedContext({ run, sourceRun, sourceProposal, sourceAppliedPlan, semanticRepairHistory,
    allowRunning: true, allowCompleted: alreadyAttached === true });
  const saved = verifyDecisionInRun(context, decision);
  const index = verifyDecisionSource(context, saved);
  const history = replayAttachments(context, { allowUnattachedDecisionId: alreadyAttached ? null : saved.id, verifyCurrentComposition: alreadyAttached });
  if (hash(saved.baselineUnit) !== saved.source.beforeUnitSha256
    || hash(deepDiff(saved.baselineUnit, saved.correctedUnit)) !== hash(saved.changes)) {
    reject('continuation_recovery_decision_corrupt', 'The kept correction baseline or exact diff has changed.');
  }
  if (!alreadyAttached) {
    const priorState = structuredClone(context.state);
    if (Array.isArray(priorState.unitRecoveryDecisions)) {
      const priorDecisions = priorState.unitRecoveryDecisions.filter(item => item?.id !== saved.id);
      if (saved.source.priorRecoveryDecisionFieldPresent === true || priorDecisions.length) priorState.unitRecoveryDecisions = priorDecisions;
      else delete priorState.unitRecoveryDecisions;
    }
    const exactHistoricalStateMatch = saved.source.runStateSha256 === hash(priorState);
    const replayProjectionMatch = saved.source.replayStateProjectionSha256 !== undefined
      && saved.source.replayStateProjectionSha256 === hash(continuationRecoveryReplayProjection(context.state, {
        decisionId: saved.id,
        priorRecoveryDecisionFieldPresent: saved.source.priorRecoveryDecisionFieldPresent
      }))
      && manualRecoveryReplayMatches(context.state, saved.source.manualRecoveryBaseline, saved.id);
    // Older kept decisions predate the replay projection. A durable source
    // frame must reconstruct both the exact pre-proposal state and the exact
    // state hash used when manual-only was selected. Never infer that history
    // from the current score alone.
    const legacyFrame = saved.source.replayStateProjectionSha256 === undefined
      ? legacyContinuationSourceFrameForDecision(context.run, context.state, saved)
      : null;
    const legacyManualReplayMatch = legacyFrame !== null
      && (exactLegacyManualReplayMatches(context.run, context.state, saved, legacyFrame.sourceState, legacyFrame)
        || replayLegacyManualSelectionFrames(context.run, context.state, saved, legacyFrame) !== null);
    if (history.attachedIds.has(saved.id) || hash(context.state.units[index]) !== saved.source.beforeUnitSha256
      || (!exactHistoricalStateMatch && !replayProjectionMatch && !legacyManualReplayMatch)
      || saved.source.compositionSha256 !== context.state.compositionSha256
      || saved.source.planConformanceSha256 !== hash(verifyConformance(context, { historicalCompositions: history.historicalCompositions }))
      || saved.source.allUnitsSha256 !== hash(context.state.units)
      || hash(saved.source.unitSha256s) !== hash(context.state.units.map(hash))) {
      reject('continuation_recovery_stale', 'The kept correction no longer matches the exact current full arrangement.');
    }
    const checked = validateCorrectedWhole(context, index, saved.correctedUnit, saved.baselineUnit, context.state.units);
    if (hash(checked.correctedUnit) !== saved.correctedUnitSha256) reject('continuation_recovery_decision_corrupt', 'The kept correction is not valid against the current whole arrangement.');
    return { decision: structuredClone(saved), correctedUnit: structuredClone(checked.correctedUnit), correctedUnitSha256: saved.correctedUnitSha256, targetUnitIndex: index, replacesExistingUnit: true, attached: false };
  }
  const attachment = history.attachments.find(item => item.decisionId === saved.id);
  if (!attachment || !history.attachedIds.has(saved.id)) reject('continuation_recovery_attachment_missing', 'The kept continuation correction has not been attached.');
  const latest = history.lastAttachmentByTarget.get(index);
  if (!latest) reject('continuation_recovery_attachment_missing', 'The target has no saved continuation replacement history.');
  return {
    decision: structuredClone(saved),
    correctedUnit: structuredClone(latest.decision.correctedUnit),
    correctedUnitSha256: latest.decision.correctedUnitSha256,
    targetUnitIndex: index,
    replacesExistingUnit: true,
    attached: true,
    superseded: latest.decision.id !== saved.id,
    latestAttachedDecisionId: latest.decision.id
  };
}

export function buildCompositionContinuationRecoveryAttachment({ decision, attachedAt = new Date().toISOString() } = {}) {
  assertDecisionDigest(decision);
  if (typeof attachedAt !== 'string' || !Number.isFinite(Date.parse(attachedAt)) || new Date(attachedAt).toISOString() !== attachedAt) {
    reject('invalid_continuation_recovery', 'attachedAt must be a canonical ISO timestamp.', 400);
  }
  const attachment = {
    schemaVersion: VERSION,
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    occurrenceId: decision.source.occurrenceId,
    targetUnitIndex: decision.source.targetUnitIndex,
    replacesExistingUnit: true,
    beforeUnitSha256: decision.source.beforeUnitSha256,
    correctedUnitSha256: decision.correctedUnitSha256,
    sourceSeedSha256: decision.source.seedSourceSha256,
    attachedAt
  };
  attachment.attachmentSha256 = hash(attachment);
  return attachment;
}

/**
 * Restore the immutable pre-proposal run-state frame needed to replay a kept
 * legacy continuation correction after manual-only selection changed the
 * mutable run state. Callers must source this frame from a durable trusted
 * recovery artifact; the frame's full hash must equal the decision's original
 * candidate state hash. The returned state is a copy for the repository's
 * existing compare-and-swap persistence path.
 */
export function restoreCompositionContinuationRecoverySourceFrame({ run, decisionId, expectedStateSha256, sourceState } = {}) {
  requireObject(run, 'run');
  const state = requireObject(run.state, 'run.state');
  requireHash(expectedStateSha256, 'expectedStateSha256');
  if (hash(state) !== expectedStateSha256) reject('continuation_recovery_stale', 'The saved run changed before its legacy recovery frame could be restored.');
  if (!['review_required', 'cancelled'].includes(run.status)) {
    reject('continuation_recovery_unavailable', 'Restore a legacy recovery frame only for a stopped run awaiting review.');
  }
  const decisions = state.unitRecoveryDecisions;
  if (!Array.isArray(decisions)) reject('continuation_recovery_stale', 'The saved run has no continuation correction decision history.');
  const decision = decisions.find(item => item?.id === decisionId);
  if (!decision || decision.source?.mode !== 'continuation_source' || decision.source.replayStateProjectionSha256 !== undefined) {
    reject('continuation_recovery_stale', 'Only a kept legacy continuation correction without a replay projection can restore a source frame.');
  }
  assertDecisionDigest(decision);
  if (!sameUuid(decision.runId, run.id) || !sameOptionalUuid(decision.songId, run.songId)
    || decision.status !== 'kept' || !savedContinuationCandidateMatchesDecision(run, decision)) {
    reject('continuation_recovery_stale', 'The legacy correction no longer matches its original saved candidate.');
  }
  requireObject(sourceState, 'sourceState');
  if (hash(sourceState) !== decision.source.runStateSha256) {
    reject('continuation_recovery_stale', 'The supplied source frame does not match the correction’s exact pre-proposal run-state hash.');
  }
  if (!validateContinuationRecoverySourceFrameRecord(run, {
    ...state,
    unitRecoveryDecisions: [...decisions.filter(item => item?.id !== decision.id), decision]
  }, {
    schemaVersion: 1,
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    sourceRunStateSha256: decision.source.runStateSha256,
    sourceState,
    sourceFrameSha256: hash({
      schemaVersion: 1,
      decisionId: decision.id,
      proposalSha256: decision.proposalSha256,
      sourceRunStateSha256: decision.source.runStateSha256,
      sourceState
    })
  })) {
    reject('continuation_recovery_stale', 'The supplied source frame does not match the correction’s exact Plan, score, conformance, and unit pins.');
  }

  const sourceFrameCore = {
    schemaVersion: 1,
    decisionId: decision.id,
    proposalSha256: decision.proposalSha256,
    sourceRunStateSha256: decision.source.runStateSha256,
    sourceState: structuredClone(sourceState)
  };
  const sourceFrame = { ...sourceFrameCore, sourceFrameSha256: hash(sourceFrameCore) };
  const existingFrames = state.continuationRecoverySourceFrames;
  if (existingFrames !== undefined && !Array.isArray(existingFrames)) reject('continuation_recovery_stale', 'The saved continuation source-frame history is malformed.');
  const frames = existingFrames ?? [];
  for (const frame of frames) {
    if (!validateContinuationRecoverySourceFrameRecord(run, state, frame)) {
      reject('continuation_recovery_stale', 'An earlier continuation source-frame record failed its immutable integrity check.');
    }
  }
  const matches = frames.filter(frame => frame.decisionId === decision.id);
  if (matches.length > 1 || (matches.length === 1 && !same(matches[0], sourceFrame))) {
    reject('continuation_recovery_stale', 'A different source frame is already saved for this continuation correction.');
  }
  const reused = matches.length === 1;
  if (!exactLegacyManualReplayMatches(run, state, decision, sourceState, sourceFrame, { requireFrameAttached: reused })) {
    reject('continuation_recovery_stale', 'The source frame, kept correction, manual-only selection, and current run state do not form the exact recovery chain.');
  }
  const updatedState = structuredClone(state);
  if (!reused) updatedState.continuationRecoverySourceFrames = [...frames, sourceFrame];
  return { state: updatedState, sourceFrame: structuredClone(sourceFrame), stateSha256: hash(updatedState), reused };
}

/**
 * Restore the exact preselection snapshot for an already-persisted repeated
 * manual-only selection. The snapshot must extend the original authenticated
 * legacy frame and all prior selections; its only permitted later difference
 * from the live state is the mutable failure record. The selection history is
 * retained and a separately hashed append-only frame records this proof.
 */
export function restoreCompositionManualSelectionSourceFrame({ run, decisionId, expectedStateSha256, sourceState } = {}) {
  requireObject(run, 'run');
  const state = requireObject(run.state, 'run.state');
  requireHash(expectedStateSha256, 'expectedStateSha256');
  if (hash(state) !== expectedStateSha256) reject('continuation_recovery_stale', 'The saved run changed before its repeated-selection source frame could be restored.');
  if (!['review_required', 'cancelled'].includes(run.status)) {
    reject('continuation_recovery_unavailable', 'Restore a repeated-selection frame only for a stopped run awaiting review.');
  }
  if (!isObject(sourceState)) reject('invalid_continuation_recovery', 'sourceState must be a complete saved run-state object.', 400);
  const decisions = state.unitRecoveryDecisions;
  const history = state.manualRecoveryDecisions;
  if (!Array.isArray(decisions) || !Array.isArray(history) || history.length < 2
    || !validManualSelection(state.manualRecoveryMode, decisionId)
    || !same(history.at(-1), state.manualRecoveryMode)) {
    reject('continuation_recovery_stale', 'The saved run has no exact repeated manual-only selection to authenticate.');
  }
  const decision = decisions.find(item => item?.id === decisionId);
  if (!decision || decision.status !== 'kept' || decision.source?.mode !== 'continuation_source'
    || decision.source.replayStateProjectionSha256 !== undefined) {
    reject('continuation_recovery_stale', 'Only a kept legacy continuation correction with an authenticated source frame can restore repeated selection history.');
  }
  assertDecisionDigest(decision);
  if (!sameUuid(decision.runId, run.id) || !sameOptionalUuid(decision.songId, run.songId)
    || !savedContinuationCandidateMatchesDecision(run, decision)) {
    reject('continuation_recovery_stale', 'The repeated selection no longer matches its original kept correction.');
  }
  const originalSourceFrame = legacyContinuationSourceFrameForDecision(run, state, decision);
  if (!originalSourceFrame) reject('continuation_recovery_stale', 'The original authenticated continuation source frame is missing or invalid.');
  const replayed = replayLegacyManualSelectionFrames(run, state, decision, originalSourceFrame, {
    latestSourceState: sourceState,
    requireAllFrames: false
  });
  if (!replayed || !replayed.latestFrame || replayed.missingIndexes.length > 1
    || (replayed.missingIndexes.length === 1 && replayed.missingIndexes[0] !== history.length - 1)) {
    reject('continuation_recovery_stale', 'The full repeated-selection snapshot does not extend the exact saved correction and selection chain.');
  }
  const updatedState = structuredClone(replayed.restoredState);
  if (Object.hasOwn(state, 'failure')) updatedState.failure = structuredClone(state.failure);
  else delete updatedState.failure;
  const reused = replayed.latestFrameAlreadyStored;
  if (!same(updatedState, state) && !reused) {
    // The only state change allowed by this operation is appending the source
    // frame for the final already-recorded selection.
    const expectedWithoutFrame = structuredClone(replayed.expectedState);
    if (Object.hasOwn(state, 'failure')) expectedWithoutFrame.failure = structuredClone(state.failure);
    else delete expectedWithoutFrame.failure;
    if (!same(expectedWithoutFrame, state)) reject('continuation_recovery_stale', 'The repeated-selection proof would alter state beyond its append-only source frame.');
  }
  if (reused && !same(updatedState, state)) reject('continuation_recovery_stale', 'The saved repeated-selection source frame no longer matches the current state.');
  return { state: updatedState, sourceFrame: structuredClone(replayed.latestFrame), stateSha256: hash(updatedState), reused };
}
