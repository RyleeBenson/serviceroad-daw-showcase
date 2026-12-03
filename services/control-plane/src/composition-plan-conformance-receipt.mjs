import { buildCompositionPlanConformanceRequest, validateCompositionPlanConformanceResponse } from './composition-plan-conformance.mjs';
import {
  buildCompositionPlanConformanceCitationRepairRequest,
  buildCompositionPlanConformanceCitationRepairReport,
  buildCompositionPlanConformanceCitationSanitizationReport,
  citationRepairPromptVersionFromInput,
  sanitizeCompositionPlanConformanceCitations
} from './composition-plan-conformance-citation-repair.mjs';
import { HttpError, stableJson } from './domain.mjs';
import {buildCompositionPlanConformanceCitationNormalizationReport} from './composition-plan-conformance-citation-normalization.mjs';

function invalid(message, status = 409) {
  throw new HttpError(status, 'composition_conformance_receipt_invalid', message);
}

function assertReceipt(receipt, label) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
    || Object.keys(receipt).sort().join(',') !== 'evidence,output'
    || receipt.output === undefined || receipt.evidence === undefined) {
    invalid(`${label} must contain exactly its retained output and provider evidence.`);
  }
}

function assertAttemptId(value, label, required) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || !value.trim()) invalid(`${label} is required and must be a non-empty string.`);
  return value;
}

function attachAttemptIds(report, providerAttemptId, citationRepairAttemptId = null) {
  return {
    ...report,
    providerAttemptId,
    ...(citationRepairAttemptId ? { citationRepairAttemptId } : {})
  };
}

/**
 * Rebuild the exact saved contract-v1 conformance report from authenticated
 * completed receipts. This helper never reads stores, contacts providers, or
 * modifies the assessment; it only replays the existing validators/audits.
 */
export function reconcileCompositionPlanConformanceReceipt({
  planDocument,
  composition,
  sourceReceipt,
  providerAttemptId,
  repairReceipt = null,
  citationRepairAttemptId = null,
  citationNormalizationVersion = null
} = {}) {
  assertReceipt(sourceReceipt, 'The source Plan-to-score receipt');
  const sourceId = assertAttemptId(providerAttemptId, 'providerAttemptId', true);
  const repairId = assertAttemptId(citationRepairAttemptId, 'citationRepairAttemptId', false);
  const hasRepairReceipt = repairReceipt != null;
  if (hasRepairReceipt !== Boolean(repairId)) invalid('A citation-repair receipt and its provider attempt ID must be supplied together.');
  if (hasRepairReceipt) assertReceipt(repairReceipt, 'The citation-repair receipt');

  const request = buildCompositionPlanConformanceRequest({ planDocument, composition,promptEncodingVersion:sourceReceipt.evidence?.input?.promptEncodingVersion??1 });
  // New normalization is selected explicitly, or by its saved report marker
  // during authentication. Historical V1/V2/sanitization reports keep the exact
  // legacy path and hashes below, even when normalization would now be possible.
  if(citationNormalizationVersion!==null){
    if(citationNormalizationVersion!==1||hasRepairReceipt)
      invalid('Deterministic citation normalization requires version 1 and its original assessment receipt only.');
    const normalized=buildCompositionPlanConformanceCitationNormalizationReport({
      request,planDocument,composition,value:sourceReceipt.output,evidence:sourceReceipt.evidence});
    return attachAttemptIds(normalized,sourceId);
  }
  let sourceReport;
  let sourceError = null;
  try {
    sourceReport = validateCompositionPlanConformanceResponse({
      request, planDocument, composition, value: sourceReceipt.output, evidence: sourceReceipt.evidence
    });
  } catch (error) {
    sourceError = error;
  }
  if (!sourceError) {
    if (hasRepairReceipt) invalid('A valid original assessment cannot be accompanied by an unused citation-repair receipt.');
    return attachAttemptIds(sourceReport, sourceId);
  }
  if (sourceError.code !== 'composition_conformance_assessment_invalid') throw sourceError;

  const citation = {
    request, planDocument, composition, value: sourceReceipt.output, evidence: sourceReceipt.evidence
  };
  const sanitized = sanitizeCompositionPlanConformanceCitations(citation);
  if (sanitized.changed) {
    try {
      const cleanupReport = buildCompositionPlanConformanceCitationSanitizationReport({ ...citation, sanitization: sanitized });
      if (hasRepairReceipt) invalid('A cleanup-only valid assessment cannot be accompanied by an unused citation-repair receipt.');
      return attachAttemptIds(cleanupReport, sourceId);
    } catch (error) {
      if (error.code !== 'composition_conformance_assessment_invalid') throw error;
    }
  }

  if (!hasRepairReceipt) invalid('The source assessment needs a separate completed citation-repair receipt before it can be reconstructed.');
  const sanitizedPins = sanitized.changed
    ? { baseAssessment: sanitized.assessment, sanitization: sanitized.audit }
    : {};
  const repairRequest = buildCompositionPlanConformanceCitationRepairRequest({
    ...citation, ...sanitizedPins,
    citationRepairPromptVersion: citationRepairPromptVersionFromInput(repairReceipt.evidence?.input)
  });
  const repairedReport = buildCompositionPlanConformanceCitationRepairReport({
    request, planDocument, composition,
    sourceValue: sourceReceipt.output,
    sourceEvidence: sourceReceipt.evidence,
    repairRequest,
    repairValue: repairReceipt.output,
    repairEvidence: repairReceipt.evidence,
    ...sanitizedPins
  });
  return attachAttemptIds(repairedReport, sourceId, repairId);
}

/** Authenticate the saved report by exact canonical reconstruction; negative reports are valid receipts. */
export function attestSavedCompositionPlanConformanceReport({
  planDocument,
  composition,
  report,
  sourceReceipt,
  repairReceipt = null
} = {}) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) invalid('A saved Plan-to-score report is required.');
  const canonical = reconcileCompositionPlanConformanceReceipt({
    planDocument,
    composition,
    sourceReceipt,
    providerAttemptId: report.providerAttemptId,
    repairReceipt,
    citationRepairAttemptId: report.citationRepairAttemptId ?? null,
    citationNormalizationVersion: report.citationNormalization?.contractVersion ?? null
  });
  if (stableJson(canonical) !== stableJson(report)) {
    invalid('The saved Plan-to-score report does not match its exact Plan, score, source receipt, and optional repair receipt.');
  }
  return canonical;
}
