import { HttpError, sha256Hex, stableJson } from './domain.mjs';

/** Pin a deliberate recovery choice before claiming its durable run lease. */
export function selectCompositionRecoveryMode({ run, manualRecoveryOnly, recoveryStateSha256, selectedAt = new Date().toISOString() }) {
  if (manualRecoveryOnly === undefined) return run.state;
  if (typeof manualRecoveryOnly !== 'boolean') throw new HttpError(400, 'invalid_composition_recovery_mode', 'Choose a valid composition recovery mode.');
  if (!manualRecoveryOnly && run.state.seedSource?.kind === 'held_complete_draft_continuation') {
    throw new HttpError(409, 'composition_held_draft_manual_only', 'This held draft supports exact kept section corrections and full-score review only. Automatic musical regeneration is unavailable.');
  }
  const actual = sha256Hex(stableJson(run.state));
  if (!/^[a-f0-9]{64}$/.test(recoveryStateSha256 || '') || recoveryStateSha256 !== actual) throw new HttpError(409, 'stale_composition_recovery', 'The saved composition changed. Reload its correction before continuing.');
  if (!['review_required', 'cancelled'].includes(run.status)) throw new HttpError(409, 'composition_recovery_unavailable', 'Stop and review the saved composition before choosing its recovery mode.');
  const state = structuredClone(run.state);
  const occurrences = state.planDocument?.musicalPlan?.occurrences;
  if (!Array.isArray(occurrences) || state.units.length !== occurrences.length || !state.compositionSha256) throw new HttpError(409, 'composition_recovery_incomplete', 'Reviewing a section correction requires the retained complete arrangement.');
  const attachments = new Set((state.unitRecoveryAttachments || []).map(item => item.decisionId));
  const kept = (state.unitRecoveryDecisions || []).filter(item => item.status === 'kept' && !attachments.has(item.id));
  if (manualRecoveryOnly && kept.length !== 1) throw new HttpError(409, 'composition_recovery_selection_required', 'Keep exactly one section correction before reviewing it against the full arrangement.');
  if (manualRecoveryOnly && kept[0].source?.replacesExistingUnit !== true) throw new HttpError(409, 'composition_recovery_selection_required', 'Choose a reviewed replacement for a saved section before reviewing the full arrangement.');
  if (!manualRecoveryOnly && kept.length) throw new HttpError(409, 'composition_recovery_selection_required', 'Review your kept section correction before choosing automatic recovery.');

  const currentMode = state.manualRecoveryMode;
  if (manualRecoveryOnly && currentMode?.mode === 'manual_only' && currentMode.decisionId === kept[0].id) {
    const history = state.manualRecoveryDecisions;
    const exactKeys = isExactManualSelectionShape(currentMode);
    const validSelectedAt = typeof currentMode.selectedAt === 'string'
      && Number.isFinite(Date.parse(currentMode.selectedAt))
      && new Date(currentMode.selectedAt).toISOString() === currentMode.selectedAt;
    if (!exactKeys || !validSelectedAt || !/^[a-f0-9]{64}$/.test(currentMode.sourceStateSha256 || '')
      || !Array.isArray(history) || !history.length || stableJson(history.at(-1)) !== stableJson(currentMode)) {
      throw new HttpError(409, 'invalid_composition_recovery_history', 'The saved manual correction selection history is incomplete. Reload it before continuing.');
    }
    return state;
  }

  delete state.reviewCurrentMode;
  const decision = { mode: manualRecoveryOnly ? 'manual_only' : 'automatic', selectedAt, sourceStateSha256: actual, ...(manualRecoveryOnly ? { decisionId: kept[0].id } : {}) };
  state.manualRecoveryMode = decision;
  state.manualRecoveryDecisions = [...(state.manualRecoveryDecisions || []), decision];
  return state;
}

function isExactManualSelectionShape(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  return stableJson(keys) === stableJson(['decisionId', 'mode', 'selectedAt', 'sourceStateSha256']);
}
