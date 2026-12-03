import { requireUuid } from './domain.mjs';

const SHA256 = /^[a-f0-9]{64}$/;

/**
 * Advisory only. The repository must authenticate the original SQL request,
 * completion, tombstones and held-score ancestry before attaching any report.
 * This selects one already completed assessment; it never selects another call.
 */
export function compositionAssessmentReceiptRecoveryCandidate(run) {
  try {
    const state = run?.state;
    if (run?.status !== 'review_required' || run.proposalId != null
      || state?.requiresPlanConformance !== true || !Array.isArray(state.attempts)) return null;
    const compositionSha256 = state.compositionSha256;
    if (!SHA256.test(compositionSha256 ?? '') || !SHA256.test(state.planSha256 ?? '')
      || !SHA256.test(state.referenceSetSha256 ?? '') || !state.composition
      || !Array.isArray(state.units) || !state.units.length || !state.palette) return null;
    const decisions = state.reviewCurrentDecisions ?? [];
    const corrections = state.unitRecoveryDecisions ?? [];
    if (!Array.isArray(decisions) || !Array.isArray(corrections) || corrections.some(item => item?.status === 'pending')) return null;
    const selection = state.reviewCurrentMode ?? null;
    if (selection && (selection.sourceCompositionSha256 !== compositionSha256
      || selection.stage !== `plan_conformance_review_v5:${compositionSha256}`
      || selection.decisionId !== decisions.at(-1)?.decisionId
      || selection.auditSha256 !== decisions.at(-1)?.auditSha256)) return null;
    if (!selection && decisions.some(item => item.sourceCompositionSha256 === compositionSha256)) return null;
    const stage = selection ? `plan_conformance_review_v5:${compositionSha256}` : `plan_conformance:${compositionSha256}`;
    const matching = state.attempts.filter(attempt => attempt?.stage === stage);
    if (matching.length !== 1) return null;
    const attempt = matching[0];
    const sourceAttemptId = requireUuid(attempt.id, 'sourceAttemptId');
    const attached = state.planConformance?.providerAttemptId?.toLowerCase() === sourceAttemptId;
    const finalizationPending = attached && state.planConformance.status === 'pass'
      && state.planConformance.compositionSha256 === compositionSha256
      && state.planConformance.planSha256 === state.planSha256
      && state.planConformance.citationRepairAttemptId == null
      && (state.planConformance.citationNormalization?.contractVersion === 1
        || state.planConformance.citationSanitization?.deduplicated?.length > 0
          && state.planConformance.citationSanitization?.removed?.length === 0);
    if (state.failure?.code !== 'composition_conformance_citation_sanitization_invalid' && !finalizationPending) return null;
    if (attempt !== state.attempts.at(-1) || attempt.status !== 'completed'
      || attempt.evidenceDurablyReconciled !== true || attempt.validationFailed === true
      || !Number.isSafeInteger(attempt.attempt) || attempt.attempt < 0
      || state.attempts.filter(item => typeof item?.id === 'string' && item.id.toLowerCase() === sourceAttemptId).length !== 1
      || attached && !finalizationPending
      || state.citationRepairRecoveryMode?.sourceAttemptId === sourceAttemptId
      || (state.citationRepairRecoveryDecisions ?? []).some(item => item?.sourceAttemptId === sourceAttemptId)) return null;
    return { sourceAttemptId, stage, compositionSha256 };
  } catch {
    return null;
  }
}
