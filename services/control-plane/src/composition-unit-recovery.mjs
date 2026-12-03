import { HttpError, newId, sha256Hex, stableJson } from './domain.mjs';
import { referenceSetHash } from './musical-plan.mjs';
import { normalizeCompositionUnitRationals, expandCompositionPatterns } from './composition-patterns.mjs';
import { normalizeAuthoredCompositionMotifPlacements } from './composition-motif-authoring-contract.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from './composition-entry-voice.mjs';
import { compileCompositionEventIdentities } from './composition-event-identities.mjs';
import { compileCompositionBoundaryReceipts } from './composition-boundary-receipts.mjs';
import { assembleCompositionV3, validateCompositionUnitV3, validateCompositionUnitMotifHistoryV3 } from './composition-v3.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';

const VERSION = 1;
const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/;
const UNIT_KINDS = new Set(['pitched', 'percussion', 'vocal']);
const EVENT_KINDS = new Set(['note', 'chord', 'percussion', 'rest']);
const UNIT_IDENTITY_FIELDS = ['schemaVersion', 'runId', 'planRevisionId', 'planSha256', 'occurrenceId'];
const hash = value => sha256Hex(stableJson(value));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function reject(code, message, status = 409, details = undefined) {
  throw new HttpError(status, code, message, details);
}

function requireObject(value, label) {
  if (!isObject(value)) reject('invalid_composition_recovery', `${label} must be an object.`, 400);
  return value;
}

function assertSha(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) reject('invalid_composition_recovery', `${label} must be a lowercase SHA-256 digest.`, 400);
  return value;
}

function planContext(run) {
  requireObject(run, 'run');
  requireObject(run.state, 'run.state');
  const state = run.state;
  if (typeof run.id !== 'string' || !run.id || typeof run.reviewId !== 'string' || !run.reviewId) {
    reject('invalid_composition_recovery', 'The composition run and approved review identities are required.', 400);
  }
  if (typeof state.baseRevisionId !== 'string' || !state.baseRevisionId || typeof state.planSha256 !== 'string'
    || typeof state.referenceSetSha256 !== 'string' || !isObject(state.planDocument)) {
    reject('invalid_composition_recovery', 'The saved run must include its reviewed Plan, revision, and reference-set identities.', 400);
  }
  const actualPlanSha256 = hash(state.planDocument);
  if (state.planSha256 !== actualPlanSha256) reject('composition_recovery_stale', 'The saved Plan document no longer matches its pinned hash.');
  if (!Array.isArray(state.references)) reject('invalid_composition_recovery', 'The saved run must include its reviewed reference snapshots.', 400);
  const actualReferenceSetSha256 = referenceSetHash(state.references);
  if (state.referenceSetSha256 !== actualReferenceSetSha256) reject('composition_recovery_stale', 'The saved reference set no longer matches its pinned hash.');
  const plan = state.planDocument.musicalPlan ?? state.planDocument;
  if (!Array.isArray(plan.occurrences) || !plan.occurrences.length) reject('invalid_composition_recovery', 'The reviewed Plan must contain ordered occurrences.', 400);
  if (!Array.isArray(state.units)) reject('invalid_composition_recovery', 'The saved run units must be an array.', 400);
  const stateSha256 = hash(state);
  return { run, state, stateSha256, plan, occurrences: plan.occurrences, actualPlanSha256, actualReferenceSetSha256 };
}

function prefixAndTarget(context, occurrenceId) {
  const { state, occurrences } = context;
  if (state.units.length >= occurrences.length) reject('composition_recovery_stale', 'There is no missing Plan occurrence to recover.');
  if (state.units.length > occurrences.length) reject('composition_recovery_stale', 'The saved units exceed the reviewed Plan form.');
  for (let index = 0; index < state.units.length; index += 1) {
    if (state.units[index]?.occurrenceId !== occurrences[index]?.id) reject('composition_recovery_stale', 'Saved units must remain an exact Plan-ordered prefix.');
  }
  const target = occurrences[state.units.length];
  if (!target || target.id !== occurrenceId || state.units.some(unit => unit?.occurrenceId === occurrenceId)) {
    reject('composition_recovery_stale', 'Only the first missing Plan occurrence can be recovered.');
  }
  return { prefixUnits: state.units, occurrence: target, prefixUnitsSha256: hash(state.units) };
}

function semanticCompositionContext(context, occurrenceId, { allowRunningAcceptedReplay = false } = {}) {
  const { run, state, occurrences, plan, actualPlanSha256, actualReferenceSetSha256 } = context;
  const reviewableRun = run.status === 'review_required';
  const ownedReplay = allowRunningAcceptedReplay === true && run.status === 'running' && typeof run.leaseToken === 'string' && run.leaseToken.length > 0;
  if ((!reviewableRun && !ownedReplay) || state.requiresPlanConformance !== true || state.planConformance?.status !== 'review_required'
    || state.planConformance?.contractVersion !== 1) {
    reject('composition_recovery_stale', 'Only a completed score with a saved review-required Plan-conformance result can use semantic section recovery.');
  }
  if (!state.composition || !isObject(state.composition) || !Array.isArray(state.units)
    || state.units.length !== occurrences.length) {
    reject('composition_recovery_stale', 'Semantic section recovery requires the complete retained arrangement.');
  }
  const compositionSha256 = hash(state.composition);
  if (state.compositionSha256 !== compositionSha256 || state.planConformance.planSha256 !== actualPlanSha256
    || state.planConformance.compositionSha256 !== compositionSha256) {
    reject('composition_recovery_stale', 'The conformance result no longer matches the exact approved Plan and complete saved score.');
  }
  const failedOccurrenceIds = state.planConformance.failedOccurrenceIds;
  if (!Array.isArray(failedOccurrenceIds) || !failedOccurrenceIds.length
    || new Set(failedOccurrenceIds).size !== failedOccurrenceIds.length
    || failedOccurrenceIds.some(id => !occurrences.some(item => item.id === id))) {
    reject('composition_recovery_stale', 'The conformance result does not identify a valid failed Plan occurrence.');
  }
  for (let index = 0; index < occurrences.length; index += 1) {
    if (state.units[index]?.occurrenceId !== occurrences[index]?.id) reject('composition_recovery_stale', 'The completed score units must remain in exact Plan order.');
    try {
      const checked = validateCompositionUnitV3(state.units[index], {
        planDocument: state.planDocument,
        planRevisionId: state.baseRevisionId,
        planSha256: state.planSha256,
        runId: run.id,
        occurrenceId: occurrences[index].id
      });
      validateUnitSourceLocks(checked, plan, state.references, occurrences[index]);
    } catch (error) {
      reject('composition_recovery_stale', `The retained completed unit ${occurrences[index].id} is no longer valid: ${error.message}`);
    }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: state.planDocument, units: state.units }); }
  catch (error) { reject('composition_recovery_stale', `The retained completed motif history is no longer valid: ${error.message}`); }
  let rebuilt;
  try {
    rebuilt = assembleCompositionV3({
      planDocument: state.planDocument,
      planRevisionId: state.baseRevisionId,
      planSha256: state.planSha256,
      runId: run.id,
      planReviewId: run.reviewId,
      referenceSetSha256: actualReferenceSetSha256,
      units: state.units,
      ...(state.compositionTitle !== undefined ? { title: state.compositionTitle } : {})
    });
  } catch (error) { reject('composition_recovery_stale', `The complete retained score cannot be reconstructed from its exact units: ${error.message}`); }
  if (hash(rebuilt) !== compositionSha256) reject('composition_recovery_stale', 'The saved complete score differs from its retained section units.');
  const targetIndex = occurrences.findIndex(item => item.id === occurrenceId);
  if (targetIndex < 0 || !failedOccurrenceIds.includes(occurrenceId)) {
    reject('composition_recovery_stale', 'The selected occurrence is not one of the saved Plan-conformance failures.');
  }
  return {
    targetIndex,
    occurrence: occurrences[targetIndex],
    compositionSha256,
    planConformanceSha256: hash(state.planConformance),
    failedOccurrenceIds: [...failedOccurrenceIds],
    unitSha256s: state.units.map(hash),
    allUnitsSha256: hash(state.units)
  };
}

function outputTextFromEvidence(evidenceOutput) {
  if (!Array.isArray(evidenceOutput)) reject('composition_recovery_receipt_invalid', 'The immutable provider receipt has no Responses output array.');
  let text = '';
  let found = false;
  for (const item of evidenceOutput) {
    if (!isObject(item)) continue;
    for (const content of (Array.isArray(item.content) ? item.content : [])) {
      if (!isObject(content) || content.type !== 'output_text') continue;
      if (typeof content.text !== 'string') reject('composition_recovery_receipt_invalid', 'Provider output_text content must be exact text.');
      found = true;
      text += content.text;
    }
  }
  if (!found) reject('composition_recovery_receipt_invalid', 'The immutable provider receipt contains no output_text content.');
  return text;
}

function receiptOutput(receipt, attempt, { mode = 'validation_failed' } = {}) {
  requireObject(receipt, 'receipt');
  requireObject(receipt.evidence, 'receipt.evidence');
  const evidence = receipt.evidence;
  const resolvedLuna = mode === 'semantic_conformance'
    ? /^gpt-6-luna(?:-|$)/.test(String(evidence.resolvedModel ?? ''))
    : evidence.resolvedModel === 'gpt-6-luna';
  if (evidence.status !== 'completed' || !Number.isInteger(evidence.httpStatus) || evidence.httpStatus < 200 || evidence.httpStatus >= 300
    || evidence.requestedModel !== 'gpt-6-luna' || !resolvedLuna || evidence.reasoningEffort !== 'max'
    || (evidence.outcome != null && ['unknown', 'failed', 'error'].includes(String(evidence.outcome).toLowerCase()))) {
    reject('composition_recovery_receipt_invalid', 'Only a completed successful GPT-6 Luna max response can be edited.');
  }
  if (!Object.hasOwn(receipt, 'output') || !isObject(receipt.output)) reject('composition_recovery_receipt_invalid', 'The immutable receipt must contain a parsed unit object.');
  const parsedOutputSha256 = hash(receipt.output);
  if (!attempt || (mode === 'validation_failed'
    ? attempt.validationFailed !== true || attempt.status !== 'failed'
    : mode === 'semantic_conformance'
      ? attempt.status !== 'completed'
      : mode === 'attached_legacy_semantic'
        ? attempt.validationFailed !== true || attempt.status !== 'failed'
        : true)) {
    reject('composition_recovery_stale', mode === 'semantic_conformance'
      ? 'The source attempt must be a retained completed section result.'
      : 'The source attempt must be a retained failed validation result.');
  }
  assertSha(attempt.outputSha256, 'attempt.outputSha256');
  if (attempt.outputSha256 !== parsedOutputSha256) reject('composition_recovery_receipt_invalid', 'The parsed receipt does not match the attempt output hash.');
  if (attempt.output !== undefined && hash(attempt.output) !== parsedOutputSha256) reject('composition_recovery_receipt_invalid', 'The retained attempt output differs from its immutable receipt.');
  const rawText = outputTextFromEvidence(receipt.evidence.output);
  let parsedText;
  try { parsedText = JSON.parse(rawText); }
  catch { reject('composition_recovery_receipt_invalid', 'The receipt output_text is not parseable JSON.'); }
  if (!isObject(parsedText) || stableJson(parsedText) !== stableJson(receipt.output)) {
    reject('composition_recovery_receipt_invalid', 'The parsed receipt does not exactly match its original output_text.');
  }
  const summaryOutputSha256 = attempt.evidenceSummary?.providerOutputSha256;
  if (summaryOutputSha256 && summaryOutputSha256 !== hash(receipt.evidence.output)) {
    reject('composition_recovery_receipt_invalid', 'The provider output differs from the immutable attempt summary.');
  }
  return {
    output: structuredClone(receipt.output),
    parsedOutputSha256,
    rawText,
    rawTextSha256: sha256Hex(rawText),
    providerOutputSha256: hash(receipt.evidence.output),
    providerEvidenceSha256: hash(receipt.evidence)
  };
}

function historicalPrefixUnits(context, decision) {
  const source = decision.source;
  const targetIndex = context.occurrences.findIndex(item => item.id === source.occurrenceId);
  if (targetIndex < 0 || !Array.isArray(source.prefixUnitSha256s) || source.prefixUnitSha256s.length !== targetIndex) {
    reject('composition_recovery_stale', 'The attached legacy correction has no ordered hash for each original prefix unit.');
  }
  let prefix;
  if (Array.isArray(decision.prefixUnitsSnapshot)) prefix = structuredClone(decision.prefixUnitsSnapshot);
  else {
    const decisions = context.state.unitRecoveryDecisions ?? [];
    prefix = [];
    for (let index = 0; index < targetIndex; index += 1) {
      const expectedSha256 = source.prefixUnitSha256s[index];
      const current = context.state.units[index];
      if (hash(current) === expectedSha256) { prefix.push(structuredClone(current)); continue; }
      const occurrenceId = context.occurrences[index].id;
      let recovered = null;
      for (const saved of [...decisions].reverse()) {
        if (saved?.status !== 'kept' || saved.source?.occurrenceId !== occurrenceId) continue;
        const attachment = context.state.unitRecoveryAttachments?.find(item => item?.decisionId === saved.id);
        if (!attachment) continue;
        if (hash(saved.correctedUnit) === expectedSha256) { recovered = saved.correctedUnit; break; }
        if (saved.source?.mode === 'semantic_conformance' && hash(saved.baselineUnit) === expectedSha256) { recovered = saved.baselineUnit; break; }
      }
      if (!recovered) reject('composition_recovery_stale', `The historical prefix occurrence ${occurrenceId} cannot be reconstructed from its exact saved correction records.`);
      prefix.push(structuredClone(recovered));
    }
  }
  if (prefix.length !== targetIndex || hash(prefix) !== source.prefixUnitsSha256
    || hash(prefix.map(hash)) !== hash(source.prefixUnitSha256s)) {
    reject('composition_recovery_stale', 'The immutable historical prefix differs from the failed-attempt source hashes.');
  }
  return prefix;
}

function assertUnitIdentity(unit, { run, state, occurrence }) {
  requireObject(unit, 'provider unit');
  const expected = {
    schemaVersion: 1,
    runId: run.id,
    planRevisionId: state.baseRevisionId,
    planSha256: state.planSha256,
    occurrenceId: occurrence.id
  };
  for (const key of UNIT_IDENTITY_FIELDS) {
    if (unit[key] !== expected[key]) reject('composition_recovery_identity_mismatch', `The source unit ${key} must match the approved run.`);
  }
}

function uneditable(message) {
  reject('composition_recovery_uneditable', `The completed response cannot be represented in the section editor; its original evidence remains retained. ${message}`, 409);
}

function safeRationalPair(value) {
  return isObject(value) && Object.keys(value).length === 2
    && Object.hasOwn(value, 'n') && Object.hasOwn(value, 'd')
    && Number.isSafeInteger(value.n) && Number.isSafeInteger(value.d) && value.d > 0;
}

/** Reject malformed shapes that the section editor cannot safely traverse. Musical coverage and timing remain for editable validation. */
function assertEditorSafeUnit(unit, { allowDuplicateEventIds = false } = {}) {
  if (!isObject(unit) || !Array.isArray(unit.voices) || unit.voices.length < 1 || unit.voices.length > 128
    || !Array.isArray(unit.events) || unit.events.length < 1 || unit.events.length > 100_000) {
    uneditable('Voices and events must be bounded arrays.');
  }
  const voices = new Map();
  for (const voice of unit.voices) {
    if (!isObject(voice) || typeof voice.id !== 'string' || !SAFE_ID.test(voice.id)
      || typeof voice.partId !== 'string' || !SAFE_ID.test(voice.partId)
      || typeof voice.name !== 'string' || !voice.name.trim() || voice.name.length > 120
      || !UNIT_KINDS.has(voice.kind) || voices.has(voice.id)) {
      uneditable('Every voice needs a unique stable identity, part, display name, and supported kind.');
    }
    voices.set(voice.id, voice);
  }
  const eventIds = new Set();
  for (const event of unit.events) {
    if (!isObject(event) || typeof event.id !== 'string' || !SAFE_ID.test(event.id)
      || (!allowDuplicateEventIds && eventIds.has(event.id))
      || typeof event.voiceId !== 'string' || !SAFE_ID.test(event.voiceId)
      || typeof event.partId !== 'string' || !SAFE_ID.test(event.partId)
      || !EVENT_KINDS.has(event.kind)
      || !safeRationalPair(event.startBeat) || !safeRationalPair(event.durationBeats)) {
      uneditable('Every event needs a unique stable ID, a supported kind, and exact safe start/duration fractions.');
    }
    const voice = voices.get(event.voiceId);
    if (!voice || voice.partId !== event.partId) uneditable('Every event must point to a declared voice on the same part.');
    if (event.occurrenceId != null && event.occurrenceId !== unit.occurrenceId) uneditable('Event occurrence IDs must match the recovered section.');
    if (event.pitchesMidi != null && (!Array.isArray(event.pitchesMidi) || event.pitchesMidi.length > 32)) {
      uneditable('Chord pitch lists must remain bounded arrays.');
    }
    if (event.hitName != null && (typeof event.hitName !== 'string' || event.hitName.length > 80)) {
      uneditable('Percussion names must be bounded text.');
    }
    eventIds.add(event.id);
  }
}

function normalizeAndExpand(value) {
  const normalized = normalizeCompositionUnitRationals(value);
  try { return { unit: expandCompositionPatterns(normalized), diagnostics: [] }; }
  catch (error) {
    return {
      unit: normalized,
      diagnostics: [{ phase: 'pattern_expansion', code: error.code || 'pattern_expansion_failed', message: String(error.message || error).slice(0, 640) }]
    };
  }
}

function compileBaseline({ rawOutput, context, occurrence, prefixUnits, boundaryUnits = null, targetUnitIndex = prefixUnits.length, strictCompleteUnit = false, contractVersion = 1 }) {
  const canonical = normalizeAuthoredCompositionMotifPlacements(rawOutput, { planDocument: context.state.planDocument,
    occurrenceId: occurrence.id, contractVersion, priorUnits: prefixUnits });
  const transformed = normalizeAndExpand(canonical);
  let baseline = transformed.unit;
  const diagnostics = [...transformed.diagnostics];
  let identityAudit = { changed: false, originalSha256: hash(baseline), resultSha256: hash(baseline), renames: [] };
  let entryVoiceAudit = null;
  let boundaryAudit = null;
  let canonicalizationAudit = null;
  try {
    const compiled = compileCompositionEventIdentities({
      unit: transformed.unit,
      planDocument: context.state.planDocument,
      priorUnits: prefixUnits
    });
    identityAudit = compiled.audit;
    baseline = compiled.unit;
  }
  catch (error) { diagnostics.push({ phase: 'event_identity', code: error.code || 'event_identity_compile_failed', message: String(error.message || error).slice(0, 640) }); }
  try {
    const ordered = reorderCompositionUnitEntryVoiceV3(baseline);
    baseline = ordered.unit;
    entryVoiceAudit = ordered.audit;
  } catch (error) { diagnostics.push({ phase: 'entry_voice_order', code: error.code || 'entry_voice_order_failed', message: String(error.message || error).slice(0, 640) }); }
  try {
    const units = boundaryUnits ? structuredClone(boundaryUnits) : [...prefixUnits, baseline];
    if (units[targetUnitIndex]?.occurrenceId !== occurrence.id) throw new Error('The target occurrence is not at its pinned Plan position.');
    units[targetUnitIndex] = baseline;
    const compiled = compileCompositionBoundaryReceipts({ planDocument: context.state.planDocument, units });
    boundaryAudit = compiled.audit;
    baseline = compiled.compiledUnits[targetUnitIndex];
  } catch (error) {
    diagnostics.push({ phase: 'boundary_receipts', code: error.code || 'boundary_receipts_failed', message: String(error.message || error).slice(0, 640) });
  }
  if (strictCompleteUnit) {
    const compiledUnitSha256 = hash(baseline);
    try {
      baseline = validateCompositionUnitV3(baseline, {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.run.id,
        occurrenceId: occurrence.id
      });
      validateUnitSourceLocks(baseline, context.plan, context.state.references, occurrence);
      canonicalizationAudit = { compiledUnitSha256, canonicalUnitSha256: hash(baseline) };
    } catch (error) {
      diagnostics.push({ phase: 'completed_unit_canonicalization', code: error.code || 'completed_unit_canonicalization_failed', message: String(error.message || error).slice(0, 640) });
      canonicalizationAudit = { compiledUnitSha256, canonicalUnitSha256: null };
    }
  }
  // Identity checks are not musical validation and remain mandatory even for an editable invalid result.
  assertUnitIdentity(baseline, { run: context.run, state: context.state, occurrence });
  const compilationAudits = { eventIdentity: identityAudit, entryVoice: entryVoiceAudit, boundaryReceipts: boundaryAudit, ...(strictCompleteUnit ? { canonicalization: canonicalizationAudit } : {}) };
  return { baselineUnit: baseline, diagnostics, compilationAudits, sourceAuditSha256: hash(compilationAudits) };
}

function sourcePins(context, attemptId, occurrenceId, prefixUnitsSha256, receiptInfo, baselineUnitSha256, compilationAudits = null) {
  return {
    reviewId: context.run.reviewId,
    baseRevisionId: context.state.baseRevisionId,
    planSha256: context.state.planSha256,
    referenceSetSha256: context.state.referenceSetSha256,
    prefixUnitsSha256,
    attemptId,
    occurrenceId,
    parsedOutputSha256: receiptInfo.parsedOutputSha256,
    rawTextSha256: receiptInfo.rawTextSha256,
    providerOutputSha256: receiptInfo.providerOutputSha256,
    providerEvidenceSha256: receiptInfo.providerEvidenceSha256,
    baselineUnitSha256,
    ...(compilationAudits ? { compilationAudits: structuredClone(compilationAudits), sourceAuditSha256: hash(compilationAudits) } : {})
  };
}

function candidateCore(candidate) {
  return {
    schemaVersion: candidate.schemaVersion,
    runId: candidate.runId,
    songId: candidate.songId,
    source: candidate.source,
    baselineUnit: candidate.baselineUnit,
    baselineCompilationDiagnostics: candidate.baselineCompilationDiagnostics
  };
}

function attachedSemanticDecision(context, targetIndex, attemptId, receiptInfo, currentUnit) {
  const decisions = context.state.unitRecoveryDecisions ?? [];
  const attachments = context.state.unitRecoveryAttachments ?? [];
  if (!Array.isArray(decisions) || !Array.isArray(attachments)) reject('composition_recovery_stale', 'Saved correction history is malformed.');
  for (const attachment of [...attachments].reverse()) {
    if (attachment?.targetUnitIndex !== targetIndex || attachment?.replacesExistingUnit !== true) continue;
    const decision = decisions.find(item => item?.id === attachment.decisionId);
    if (!decision || decision.status !== 'kept' || decision.source?.mode !== 'semantic_conformance'
      || decision.source.targetUnitIndex !== targetIndex) continue;
    verifyDecisionContent(decision);
    const source = decision.source;
    if (source.occurrenceId !== currentUnit.occurrenceId || source.attemptId !== attemptId
      || source.parsedOutputSha256 !== receiptInfo.parsedOutputSha256
      || source.rawTextSha256 !== receiptInfo.rawTextSha256
      || source.providerOutputSha256 !== receiptInfo.providerOutputSha256
      || source.providerEvidenceSha256 !== receiptInfo.providerEvidenceSha256
      || source.baselineUnitSha256 !== hash(decision.baselineUnit)
      || attachment.proposalSha256 !== decision.proposalSha256
      || attachment.correctedUnitSha256 !== decision.correctedUnitSha256
      || attachment.sourceAuditSha256 !== source.sourceAuditSha256
      || hash(currentUnit) !== decision.correctedUnitSha256) {
      reject('composition_recovery_stale', 'The latest attached correction for this occurrence does not match its retained receipt or current unit.');
    }
    return { decision, attachment };
  }
  return null;
}

function semanticRepairProviderProof(context, attempt, receipt, receiptInfo, occurrenceId) {
  const state = context.state;
  const intents = state.semanticRepairIntents ?? [];
  const audits = state.semanticRepairs ?? [];
  if (!Array.isArray(intents) || !Array.isArray(audits)) reject('composition_recovery_stale', 'The semantic repair provenance arrays are malformed.');
  const matchingIntents = intents.filter(item => item?.stage === attempt.stage && item?.occurrenceId === occurrenceId);
  if (matchingIntents.length !== 1) reject('composition_recovery_stale', 'The completed semantic repair has no unique persisted request intent.');
  const intent = matchingIntents[0];
  const { intentSha256: _intentSha, dispatchAllowed: _dispatch, ...intentCore } = intent;
  if (intent.intentSha256 !== hash(intentCore) || intent.stage !== `semantic_repair:${intent.sourceCompositionSha256}:${occurrenceId}`) {
    reject('composition_recovery_stale', 'The semantic repair request intent failed its immutable digest or stage check.');
  }
  const matchingAudits = audits.filter(item => item?.intentSha256 === intent.intentSha256 && item?.occurrenceId === occurrenceId);
  if (matchingAudits.length !== 1) reject('composition_recovery_stale', 'The completed semantic repair has no unique saved correction audit.');
  const audit = matchingAudits[0];
  const { auditSha256: _auditSha, ...auditCore } = audit;
  if (audit.auditSha256 !== hash(auditCore) || audit.stage !== attempt.stage
    || audit.providerRequestSha256 !== intent.requestSha256 || audit.sourceCompositionSha256 !== intent.sourceCompositionSha256
    || audit.sourcePlanConformanceSha256 !== intent.sourcePlanConformanceSha256
    || audit.rawUnitSha256 !== receiptInfo.parsedOutputSha256 || audit.outputTextSha256 !== receiptInfo.rawTextSha256
    || audit.providerOutputSha256 !== receiptInfo.providerOutputSha256 || audit.providerEvidenceSha256 !== receiptInfo.providerEvidenceSha256
    || hash(audit.correctedUnit) !== audit.correctedUnitSha256 || attempt.outputSha256 !== audit.rawUnitSha256
    || (attempt.evidenceSummary?.providerOutputSha256 != null && attempt.evidenceSummary.providerOutputSha256 !== audit.providerOutputSha256)) {
    reject('composition_recovery_stale', 'The semantic repair attempt, exact completed response, and saved repair audit do not agree.');
  }
  const evidence = receipt?.evidence;
  const expectedResponseFormat = { type: 'json_schema', name: 'phase_a_music', schema: intent.schema, strict: true };
  if (evidence?.requestSha256 !== intent.requestSha256 || stableJson(evidence.input) !== stableJson(intent.input)
    || evidence.instructions !== intent.instructions || stableJson(evidence.responseFormat) !== stableJson(expectedResponseFormat)) {
    reject('composition_recovery_receipt_invalid', 'The completed semantic repair receipt does not authenticate the exact saved request.');
  }
  return { intent, audit };
}

function attachedLegacyDecision(context, targetIndex, attemptId, receipt, currentUnit) {
  const decisions = context.state.unitRecoveryDecisions ?? [];
  const attachments = context.state.unitRecoveryAttachments ?? [];
  if (!Array.isArray(decisions) || !Array.isArray(attachments)) reject('composition_recovery_stale', 'Saved correction history is malformed.');
  for (const attachment of [...attachments].reverse()) {
    const targetMatches = attachment?.targetUnitIndex === targetIndex
      || (attachment?.targetUnitIndex === undefined && attachment?.occurrenceId === currentUnit.occurrenceId);
    if (!targetMatches || (attachment.replacesExistingUnit === true)) continue;
    const decision = decisions.find(item => item?.id === attachment.decisionId);
    if (!decision || decision.status !== 'kept' || decision.source?.attemptId !== attemptId
      || decision.source?.occurrenceId !== currentUnit.occurrenceId || decision.source?.mode === 'semantic_conformance') continue;
    const checked = validateAcceptedCompositionUnitRecovery({ run: context.run, decision, receipt, alreadyAttached: true });
    if (checked.correctedUnitSha256 !== hash(currentUnit) || attachment.correctedUnitSha256 !== hash(currentUnit)) {
      reject('composition_recovery_stale', 'The completed score no longer equals the exact attached legacy correction for this occurrence.');
    }
    return { decision, attachment };
  }
  return null;
}

function buildCandidateInternal({ run, attemptId, receipt, occurrenceId: requestedOccurrenceId = null, allowRunningAcceptedReplay = false }) {
  const context = planContext(run);
  if (typeof attemptId !== 'string' || !attemptId) reject('invalid_composition_recovery', 'attemptId is required.', 400);
  const matches = context.state.attempts?.filter(attempt => attempt?.id === attemptId) ?? [];
  if (matches.length !== 1) reject('composition_recovery_stale', 'The provider attempt is missing or ambiguous.');
  const attempt = matches[0];
  const semanticRepairAttempt = typeof attempt.stage === 'string' && attempt.stage.startsWith('semantic_repair:');
  if (typeof attempt.stage !== 'string' || (!attempt.stage.startsWith('occurrence:') && !semanticRepairAttempt)) {
    reject('composition_recovery_stale', 'The source attempt is not an occurrence or authenticated semantic repair unit.');
  }
  const semanticRepairOccurrence = semanticRepairAttempt
    ? (context.state.semanticRepairs ?? []).find(item => item?.stage === attempt.stage)?.occurrenceId ?? null
    : null;
  const occurrenceId = requestedOccurrenceId ?? (semanticRepairAttempt ? semanticRepairOccurrence : attempt.stage.slice('occurrence:'.length));
  if (!occurrenceId || (semanticRepairAttempt
    ? (!requestedOccurrenceId || attempt.stage !== `semantic_repair:${(context.state.semanticRepairs ?? []).find(item => item?.stage === attempt.stage)?.sourceCompositionSha256}:${occurrenceId}`)
    : attempt.stage !== `occurrence:${occurrenceId}`)) {
    reject('composition_recovery_stale', 'The source attempt does not belong to the requested occurrence.');
  }
  const semantic = requestedOccurrenceId !== null;
  const semanticPins = semantic ? semanticCompositionContext(context, occurrenceId, { allowRunningAcceptedReplay }) : null;
  const { occurrence, prefixUnits, prefixUnitsSha256 } = semantic
    ? { occurrence: semanticPins.occurrence, prefixUnits: context.state.units.slice(0, semanticPins.targetIndex), prefixUnitsSha256: hash(context.state.units.slice(0, semanticPins.targetIndex)) }
    : prefixAndTarget(context, occurrenceId);
  const attachedLegacyAttempt = semantic && attempt.status === 'failed' && attempt.validationFailed === true;
  const receiptInfo = receiptOutput(receipt, attempt, {
    mode: semantic ? (attachedLegacyAttempt ? 'attached_legacy_semantic' : 'semantic_conformance') : 'validation_failed'
  });
  const semanticRepairProof = semanticRepairAttempt
    ? semanticRepairProviderProof(context, attempt, receipt, receiptInfo, occurrenceId)
    : null;
  assertUnitIdentity(receiptInfo.output, { run, state: context.state, occurrence });
  assertEditorSafeUnit(receiptInfo.output, { allowDuplicateEventIds: semantic });
  const compiled = compileBaseline({
    rawOutput: receiptInfo.output, context, occurrence, prefixUnits, contractVersion: attempt.authoringContractVersion ?? 1,
    ...(semantic ? { boundaryUnits: context.state.units, targetUnitIndex: semanticPins.targetIndex, strictCompleteUnit: true } : {})
  });
  let baselineUnit = compiled.baselineUnit;
  if (semanticRepairProof && hash(semanticRepairProof.audit.correctedUnit) !== hash(baselineUnit)) {
    reject('composition_recovery_stale', 'The semantic repair receipt no longer compiles to its exact audited unit.');
  }
  let diagnostics = compiled.diagnostics;
  let sourceAudit = { kind: 'completed_provider_receipt', compilationAudits: compiled.compilationAudits, compiledBaselineSha256: hash(baselineUnit) };
  let predecessor = null;
  let legacyPredecessor = null;
  if (semantic) {
    const currentUnit = context.state.units[semanticPins.targetIndex];
    assertEditorSafeUnit(currentUnit);
    if (attachedLegacyAttempt) {
      predecessor = attachedSemanticDecision(context, semanticPins.targetIndex, attemptId, receiptInfo, currentUnit);
      if (predecessor) {
        baselineUnit = structuredClone(currentUnit);
        diagnostics = structuredClone(predecessor.decision.baselineCompilationDiagnostics ?? []);
        sourceAudit = {
          kind: 'attached_recovery_baseline',
          decisionId: predecessor.decision.id,
          proposalSha256: predecessor.decision.proposalSha256,
          attachmentSha256: hash(predecessor.attachment),
          predecessorSourceAuditSha256: predecessor.decision.source.sourceAuditSha256,
          baselineUnitSha256: hash(baselineUnit)
        };
      } else {
        legacyPredecessor = attachedLegacyDecision(context, semanticPins.targetIndex, attemptId, receipt, currentUnit);
        if (!legacyPredecessor) reject('composition_recovery_stale', 'A failed provider attempt can replace a completed section only when its exact legacy correction is already kept and attached.');
        baselineUnit = structuredClone(currentUnit);
        diagnostics = structuredClone(legacyPredecessor.decision.baselineCompilationDiagnostics ?? []);
        sourceAudit = {
          kind: 'attached_legacy_recovery_baseline',
          decisionId: legacyPredecessor.decision.id,
          proposalSha256: legacyPredecessor.decision.proposalSha256,
          attachmentSha256: hash(legacyPredecessor.attachment),
          legacyCorrectedUnitSha256: legacyPredecessor.decision.correctedUnitSha256,
          baselineUnitSha256: hash(baselineUnit)
        };
      }
    }
    if (hash(baselineUnit) !== hash(currentUnit)) {
      predecessor ||= attachedSemanticDecision(context, semanticPins.targetIndex, attemptId, receiptInfo, currentUnit);
      if (!predecessor) reject('composition_recovery_stale', 'The completed provider receipt cannot be deterministically reconstructed as the retained target unit.');
      baselineUnit = structuredClone(currentUnit);
      diagnostics = structuredClone(predecessor.decision.baselineCompilationDiagnostics ?? []);
      sourceAudit = {
        kind: 'attached_recovery_baseline',
        decisionId: predecessor.decision.id,
        proposalSha256: predecessor.decision.proposalSha256,
        attachmentSha256: hash(predecessor.attachment),
        predecessorSourceAuditSha256: predecessor.decision.source.sourceAuditSha256,
        baselineUnitSha256: hash(baselineUnit)
      };
    }
    if (diagnostics.length && sourceAudit.kind === 'completed_provider_receipt') {
      reject('composition_recovery_stale', 'The completed provider response cannot be deterministically compiled to the retained score unit.');
    }
  } else assertEditorSafeUnit(baselineUnit);
  const baselineUnitSha256 = hash(baselineUnit);
  const source = sourcePins(context, attemptId, occurrenceId, prefixUnitsSha256, receiptInfo, baselineUnitSha256,
    semantic ? { ...sourceAudit, digest: hash(sourceAudit) } : null);
  source.prefixUnitSha256s = prefixUnits.map(hash);
  if (semantic) {
    source.mode = 'semantic_conformance';
    source.targetUnitIndex = semanticPins.targetIndex;
    source.replacesExistingUnit = true;
    source.beforeUnitSha256 = baselineUnitSha256;
    source.allUnitsSha256 = semanticPins.allUnitsSha256;
    source.unitSha256s = semanticPins.unitSha256s;
    source.compositionSha256 = semanticPins.compositionSha256;
    source.planConformanceSha256 = semanticPins.planConformanceSha256;
    source.failedOccurrenceIds = semanticPins.failedOccurrenceIds;
    source.baselineOrigin = sourceAudit.kind;
    source.planConformanceSnapshot = structuredClone(context.state.planConformance);
    if (semanticRepairProof) {
      source.providerSourceKind = 'semantic_repair';
      source.providerStage = attempt.stage;
      source.semanticRepairIntentSha256 = semanticRepairProof.intent.intentSha256;
      source.semanticRepairAuditSha256 = semanticRepairProof.audit.auditSha256;
      source.semanticRepairSourceCompositionSha256 = semanticRepairProof.intent.sourceCompositionSha256;
      source.semanticRepairSourcePlanConformanceSha256 = semanticRepairProof.intent.sourcePlanConformanceSha256;
    }
    if (predecessor) {
      source.predecessorDecisionId = predecessor.decision.id;
      source.predecessorProposalSha256 = predecessor.decision.proposalSha256;
      source.predecessorAttachmentSha256 = hash(predecessor.attachment);
    }
    if (legacyPredecessor) {
      source.predecessorDecisionId = legacyPredecessor.decision.id;
      source.predecessorProposalSha256 = legacyPredecessor.decision.proposalSha256;
      source.predecessorAttachmentSha256 = hash(legacyPredecessor.attachment);
    }
  } else {
    source.mode = 'validation_failed';
    source.targetUnitIndex = prefixUnits.length;
    source.replacesExistingUnit = false;
  }
  const candidate = {
    schemaVersion: VERSION,
    runId: run.id,
    songId: run.songId ?? null,
    runStateSha256: context.stateSha256,
    source,
    baselineUnit,
    baselineCompilationDiagnostics: diagnostics
  };
  candidate.candidateSha256 = hash(candidateCore(candidate));
  return { context, occurrence, prefixUnits, attempt, receiptInfo, candidate };
}

export function buildCompositionUnitRecoveryCandidate({ run, attemptId, receipt, occurrenceId = null } = {}) {
  return buildCandidateInternal({ run, attemptId, receipt, occurrenceId }).candidate;
}

function deepDiff(before, after, path = '') {
  if (stableJson(before) === stableJson(after)) return [];
  if (isObject(before) && isObject(after)) {
    const changes = [];
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const childPath = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      if (!Object.hasOwn(before, key)) changes.push({ path: childPath, operation: 'add', after: structuredClone(after[key]) });
      else if (!Object.hasOwn(after, key)) changes.push({ path: childPath, operation: 'remove', before: structuredClone(before[key]) });
      else changes.push(...deepDiff(before[key], after[key], childPath));
    }
    return changes;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes = [];
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index += 1) {
      const childPath = `${path}/${index}`;
      if (index >= before.length) changes.push({ path: childPath, operation: 'add', after: structuredClone(after[index]) });
      else if (index >= after.length) changes.push({ path: childPath, operation: 'remove', before: structuredClone(before[index]) });
      else changes.push(...deepDiff(before[index], after[index], childPath));
    }
    return changes;
  }
  return [{ path: path || '/', operation: 'replace', before: structuredClone(before), after: structuredClone(after) }];
}

function withoutProposalHash(decision) {
  const { proposalSha256: _ignored, status: _status, reviewedAt: _reviewedAt, ...content } = decision;
  return content;
}

function normalizeCorrectedUnit(correctedUnit, candidate, context, occurrence, prefixUnits) {
  requireObject(correctedUnit, 'correctedUnit');
  const expected = {
    schemaVersion: 1,
    runId: context.run.id,
    planRevisionId: context.state.baseRevisionId,
    planSha256: context.state.planSha256,
    occurrenceId: occurrence.id
  };
  for (const key of UNIT_IDENTITY_FIELDS) {
    if (correctedUnit[key] !== expected[key] || candidate.baselineUnit[key] !== expected[key]) {
      reject('composition_recovery_identity_mismatch', `The corrected unit ${key} must preserve the exact source identity.`, 400);
    }
  }
  const checkedPrefix = [];
  for (let index = 0; index < prefixUnits.length; index += 1) {
    let checked;
    try {
      checked = validateCompositionUnitV3(prefixUnits[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.run.id,
        occurrenceId: prefixUnits[index].occurrenceId
      });
      validateUnitSourceLocks(checked, context.plan, context.state.references, context.occurrences[index]);
    } catch (error) { reject('composition_recovery_prefix_invalid', `Saved occurrence ${context.occurrences[index].id} is not valid for section recovery: ${error.message}`); }
    checkedPrefix.push(checked);
  }
  const transformed = normalizeAndExpand(correctedUnit);
  if (transformed.diagnostics.length) reject('composition_recovery_invalid_correction', 'Corrected musical patterns could not be expanded.', 400, { diagnostics: transformed.diagnostics });
  let value;
  try { value = reorderCompositionUnitEntryVoiceV3(transformed.unit).unit; }
  catch (error) { reject('composition_recovery_invalid_correction', error.message, 400); }
  let compiled;
  try { compiled = compileCompositionBoundaryReceipts({ planDocument: context.state.planDocument, units: [...prefixUnits, value] }); }
  catch (error) { reject('composition_recovery_invalid_correction', `Corrected unit boundary metadata is invalid: ${error.message}`, 400); }
  const compiledUnits = compiled.compiledUnits;
  let validated;
  try {
    validated = validateCompositionUnitV3(compiledUnits.at(-1), {
      planDocument: context.state.planDocument,
      planRevisionId: context.state.baseRevisionId,
      planSha256: context.state.planSha256,
      runId: context.run.id,
      occurrenceId: occurrence.id
    });
    validateUnitSourceLocks(validated, context.plan, context.state.references, occurrence);
    validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: [...checkedPrefix, validated] });
  } catch (error) { reject('composition_recovery_invalid_correction', `Corrected unit failed full musical or source-lock validation: ${error.message}`, 400); }
  return validated;
}

function verifyCandidateForProposal({ run, candidate, receipt = null }) {
  const context = planContext(run);
  requireObject(candidate, 'candidate');
  if (candidate.schemaVersion !== VERSION || candidate.runId !== run.id || (candidate.songId ?? null) !== (run.songId ?? null)
    || candidate.runStateSha256 !== context.stateSha256) {
    reject('composition_recovery_stale', 'The section candidate was prepared against a different run state.');
  }
  assertSha(candidate.candidateSha256, 'candidate.candidateSha256');
  if (candidate.candidateSha256 !== hash(candidateCore(candidate))) reject('composition_recovery_candidate_mismatch', 'The section candidate content hash is invalid.');
  const source = requireObject(candidate.source, 'candidate.source');
  if (source.mode === 'semantic_conformance') {
    if (!receipt) reject('composition_recovery_receipt_invalid', 'The immutable completed section receipt is required to propose this replacement.');
    const rebuilt = buildCandidateInternal({ run, attemptId: source.attemptId, receipt, occurrenceId: source.occurrenceId }).candidate;
    if (rebuilt.candidateSha256 !== candidate.candidateSha256
      || stableJson(candidateCore(rebuilt)) !== stableJson(candidateCore(candidate))) {
      reject('composition_recovery_candidate_mismatch', 'The semantic correction candidate no longer matches the exact current run, conformance result, and completed receipt.');
    }
    return { context, source, occurrence: context.occurrences[source.targetUnitIndex], prefixUnits: context.state.units.slice(0, source.targetUnitIndex), attempt: context.state.attempts.find(item => item?.id === source.attemptId) };
  }
  const { occurrence, prefixUnits, prefixUnitsSha256 } = prefixAndTarget(context, source.occurrenceId);
  const attempt = context.state.attempts?.find(item => item?.id === source.attemptId);
  if (!attempt || attempt.stage !== `occurrence:${occurrence.id}` || attempt.validationFailed !== true || attempt.status !== 'failed') {
    reject('composition_recovery_stale', 'The section candidate no longer identifies a failed validation attempt.');
  }
  if (source.prefixUnitsSha256 !== prefixUnitsSha256 || source.reviewId !== run.reviewId
    || source.baseRevisionId !== context.state.baseRevisionId || source.planSha256 !== context.state.planSha256
    || source.referenceSetSha256 !== context.state.referenceSetSha256 || source.parsedOutputSha256 !== attempt.outputSha256
    || source.mode !== 'validation_failed' || source.targetUnitIndex !== prefixUnits.length || source.replacesExistingUnit !== false) {
    reject('composition_recovery_stale', 'The section candidate source pins no longer match the run.');
  }
  assertSha(source.rawTextSha256, 'candidate.source.rawTextSha256');
  assertSha(source.providerOutputSha256, 'candidate.source.providerOutputSha256');
  assertSha(source.providerEvidenceSha256, 'candidate.source.providerEvidenceSha256');
  assertSha(source.baselineUnitSha256, 'candidate.source.baselineUnitSha256');
  if (!Array.isArray(source.prefixUnitSha256s)
    || hash(source.prefixUnitSha256s) !== hash(prefixUnits.map(hash))) {
    reject('composition_recovery_stale', 'The source candidate no longer matches the accepted musical prefix.');
  }
  if (attempt.evidenceSummary?.providerOutputSha256 && attempt.evidenceSummary.providerOutputSha256 !== source.providerOutputSha256) {
    reject('composition_recovery_stale', 'The source provider output pin differs from the failed attempt.');
  }
  if (attempt.output === undefined || hash(attempt.output) !== source.parsedOutputSha256) {
    reject('composition_recovery_stale', 'The failed parsed response is no longer retained on the run.');
  }
  const baseline = compileBaseline({ rawOutput: attempt.output, context, occurrence, prefixUnits, contractVersion: attempt.authoringContractVersion ?? 1 });
  const baselineSha256 = hash(baseline.baselineUnit);
  if (baselineSha256 !== source.baselineUnitSha256 || baselineSha256 !== hash(candidate.baselineUnit)) {
    reject('composition_recovery_candidate_mismatch', 'The editable baseline differs from the retained failed output.');
  }
  if (hash(baseline.diagnostics) !== hash(candidate.baselineCompilationDiagnostics)) {
    reject('composition_recovery_candidate_mismatch', 'The candidate baseline diagnostics differ from deterministic compilation.');
  }
  assertUnitIdentity(candidate.baselineUnit, { run, state: context.state, occurrence });
  if (source.baselineUnitSha256 !== hash(candidate.baselineUnit)) reject('composition_recovery_candidate_mismatch', 'The candidate baseline hash is invalid.');
  return { context, source, occurrence, prefixUnits, attempt };
}

function normalizeSemanticReplacement(correctedUnit, candidate, context, occurrence, source) {
  requireObject(correctedUnit, 'correctedUnit');
  const expected = {
    schemaVersion: 1,
    runId: context.run.id,
    planRevisionId: context.state.baseRevisionId,
    planSha256: context.state.planSha256,
    occurrenceId: occurrence.id
  };
  for (const key of UNIT_IDENTITY_FIELDS) {
    if (correctedUnit[key] !== expected[key] || candidate.baselineUnit[key] !== expected[key]) {
      reject('composition_recovery_identity_mismatch', `The corrected unit ${key} must preserve the exact source identity.`, 400);
    }
  }
  if (source.replacesExistingUnit !== true || source.targetUnitIndex < 0
    || context.state.units[source.targetUnitIndex]?.occurrenceId !== occurrence.id
    || hash(context.state.units[source.targetUnitIndex]) !== source.beforeUnitSha256
    || hash(candidate.baselineUnit) !== source.beforeUnitSha256) {
    reject('composition_recovery_stale', 'The replacement target no longer matches its exact reviewed source unit.');
  }
  const transformed = normalizeAndExpand(correctedUnit);
  if (transformed.diagnostics.length) reject('composition_recovery_invalid_correction', 'Corrected musical patterns could not be expanded.', 400, { diagnostics: transformed.diagnostics });
  let ordered;
  try { ordered = reorderCompositionUnitEntryVoiceV3(transformed.unit).unit; }
  catch (error) { reject('composition_recovery_invalid_correction', error.message, 400); }
  const proposedUnits = structuredClone(context.state.units);
  proposedUnits[source.targetUnitIndex] = ordered;
  let compiled;
  try { compiled = compileCompositionBoundaryReceipts({ planDocument: context.state.planDocument, units: proposedUnits }); }
  catch (error) { reject('composition_recovery_invalid_correction', `Corrected unit boundary metadata is invalid: ${error.message}`, 400); }
  for (let index = 0; index < compiled.compiledUnits.length; index += 1) {
    if (index !== source.targetUnitIndex && hash(compiled.compiledUnits[index]) !== hash(context.state.units[index])) {
      reject('composition_recovery_invalid_correction', 'The correction would rewrite another retained occurrence boundary.', 400);
    }
  }
  const checkedUnits = [];
  for (let index = 0; index < compiled.compiledUnits.length; index += 1) {
    const currentOccurrence = context.occurrences[index];
    try {
      const checked = validateCompositionUnitV3(compiled.compiledUnits[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.run.id,
        occurrenceId: currentOccurrence.id
      });
      validateUnitSourceLocks(checked, context.plan, context.state.references, currentOccurrence);
      checkedUnits.push(checked);
    } catch (error) {
      reject('composition_recovery_invalid_correction', `Corrected full arrangement failed validation at ${currentOccurrence.id}: ${error.message}`, 400);
    }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: checkedUnits }); }
  catch (error) { reject('composition_recovery_invalid_correction', `Corrected full motif history failed validation: ${error.message}`, 400); }
  return checkedUnits[source.targetUnitIndex];
}

export function buildCompositionUnitRecoveryProposal({ run, candidate, receipt = null, correctedUnit, reason, engineeringDecision = false } = {}) {
  const verified = verifyCandidateForProposal({ run, candidate, receipt });
  // Semantic candidates are rebuilt from the authenticated completed receipt
  // above; successful attempts are deliberately compacted out of run state.
  // Legacy validation-failure candidates still require their exact parsed
  // output to remain inline because that path has no semantic receipt binding.
  if (verified.source.mode !== 'semantic_conformance' && verified.attempt.output === undefined) {
    reject('composition_recovery_stale', 'The failed output is no longer present in the run state.');
  }
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000) reject('invalid_composition_recovery', 'A correction reason must contain 1 to 2000 characters.', 400);
  if (typeof engineeringDecision !== 'boolean') reject('invalid_composition_recovery', 'engineeringDecision must be a boolean.', 400);
  const { context, source, occurrence, prefixUnits } = verified;
  const semantic = source.mode === 'semantic_conformance';
  const normalized = semantic
    ? normalizeSemanticReplacement(correctedUnit, candidate, context, occurrence, source)
    : normalizeCorrectedUnit(correctedUnit, candidate, context, occurrence, prefixUnits);
  const correctedUnitSha256 = hash(normalized);
  if (correctedUnitSha256 === source.baselineUnitSha256) reject('composition_recovery_unchanged', 'The corrected unit must change the retained candidate.', 400);
  const changes = deepDiff(candidate.baselineUnit, normalized);
  if (!changes.length) reject('composition_recovery_unchanged', 'The corrected unit must contain an exact change.', 400);
  const stateDecisions = context.state.unitRecoveryDecisions ?? [];
  if (!Array.isArray(stateDecisions)) reject('invalid_composition_recovery', 'Existing recovery decisions must be an array.', 400);
  if (stateDecisions.some(item => item?.source?.attemptId === source.attemptId && item.status === 'pending')) {
    reject('composition_recovery_already_decided', 'This provider attempt already has a pending correction.');
  }
  if (!semantic && stateDecisions.some(item => item?.source?.attemptId === source.attemptId && item.status === 'kept')) {
    reject('composition_recovery_already_decided', 'This failed provider attempt already has a kept correction.');
  }
  const decision = {
    schemaVersion: VERSION,
    id: newId(),
    status: 'pending',
    runId: context.run.id,
    songId: context.run.songId ?? null,
    runStateSha256: context.stateSha256,
    source: { ...structuredClone(source), candidateSha256: candidate.candidateSha256 },
    baselineUnit: structuredClone(candidate.baselineUnit),
    ...(semantic ? {} : { prefixUnitsSnapshot: structuredClone(prefixUnits) }),
    baselineCompilationDiagnostics: structuredClone(candidate.baselineCompilationDiagnostics),
    correctedUnit: normalized,
    correctedUnitSha256,
    changes,
    reason: reason.trim(),
    engineeringDecision
  };
  decision.proposalSha256 = hash(withoutProposalHash(decision));
  return decision;
}

function verifyDecisionContent(decision) {
  requireObject(decision, 'decision');
  if (decision.schemaVersion !== VERSION || !['kept'].includes(decision.status)) reject('composition_recovery_not_kept', 'Only an explicitly kept section correction can be applied.');
  assertSha(decision.proposalSha256, 'decision.proposalSha256');
  if (decision.proposalSha256 !== hash(withoutProposalHash(decision))) reject('composition_recovery_decision_corrupt', 'The saved correction proposal hash is invalid.');
  assertSha(decision.runStateSha256, 'decision.runStateSha256');
  assertSha(decision.correctedUnitSha256, 'decision.correctedUnitSha256');
  if (hash(decision.correctedUnit) !== decision.correctedUnitSha256) reject('composition_recovery_decision_corrupt', 'The saved corrected unit hash is invalid.');
  if (decision.source?.mode === 'semantic_conformance') {
    assertSha(decision.source.sourceAuditSha256, 'decision.source.sourceAuditSha256');
    assertSha(decision.source.baselineUnitSha256, 'decision.source.baselineUnitSha256');
    if (!isObject(decision.baselineUnit) || hash(decision.baselineUnit) !== decision.source.baselineUnitSha256
      || hash(decision.baselineUnit) !== decision.source.beforeUnitSha256) {
      reject('composition_recovery_decision_corrupt', 'The saved semantic replacement baseline does not match its exact source hash.');
    }
    if (!isObject(decision.source.compilationAudits) || hash(decision.source.compilationAudits) !== decision.source.sourceAuditSha256) {
      reject('composition_recovery_decision_corrupt', 'The saved semantic source audit hash is invalid.');
    }
    if (decision.source.providerSourceKind === 'semantic_repair') {
      for (const field of ['semanticRepairIntentSha256','semanticRepairAuditSha256',
        'semanticRepairSourceCompositionSha256','semanticRepairSourcePlanConformanceSha256']) {
        assertSha(decision.source[field], `decision.source.${field}`);
      }
      if (typeof decision.source.providerStage !== 'string' || !decision.source.providerStage.startsWith('semantic_repair:')) {
        reject('composition_recovery_decision_corrupt', 'The semantic repair source stage is missing.');
      }
    } else if (decision.source.providerSourceKind != null && decision.source.providerSourceKind !== 'occurrence') {
      reject('composition_recovery_decision_corrupt', 'The semantic replacement provider source kind is unsupported.');
    }
    if (decision.source.planConformanceSnapshot !== undefined
      && (!isObject(decision.source.planConformanceSnapshot)
        || hash(decision.source.planConformanceSnapshot) !== decision.source.planConformanceSha256
        || decision.source.planConformanceSnapshot.compositionSha256 !== decision.source.compositionSha256
        || decision.source.planConformanceSnapshot.planSha256 !== decision.source.planSha256
        || decision.source.planConformanceSnapshot.status !== 'review_required'
        || !decision.source.planConformanceSnapshot.failedOccurrenceIds?.includes(decision.source.occurrenceId))) {
      reject('composition_recovery_decision_corrupt', 'The saved semantic source conformance snapshot does not match its exact negative score.');
    }
  }
  if (typeof decision.reason !== 'string' || !decision.reason.trim() || typeof decision.engineeringDecision !== 'boolean') reject('composition_recovery_decision_corrupt', 'The saved correction decision is incomplete.');
}

function semanticReceiptMatches(receiptInfo, source) {
  if (receiptInfo.parsedOutputSha256 !== source.parsedOutputSha256
    || receiptInfo.rawTextSha256 !== source.rawTextSha256
    || receiptInfo.providerOutputSha256 !== source.providerOutputSha256
    || receiptInfo.providerEvidenceSha256 !== source.providerEvidenceSha256) {
    reject('composition_recovery_stale', 'The immutable source provider receipt changed after review.');
  }
}

function validateSemanticAccepted({ context, decision, receipt, alreadyAttached }) {
  const source = requireObject(decision.source, 'decision.source');
  if (source.mode !== 'semantic_conformance' || source.reviewId !== context.run.reviewId
    || source.baseRevisionId !== context.state.baseRevisionId || source.planSha256 !== context.state.planSha256
    || source.referenceSetSha256 !== context.state.referenceSetSha256) {
    reject('composition_recovery_stale', 'The semantic correction no longer matches its approved Plan or reference set.');
  }
  const targetIndex = source.targetUnitIndex;
  if (!Number.isSafeInteger(targetIndex) || targetIndex < 0 || targetIndex >= context.occurrences.length
    || context.occurrences[targetIndex]?.id !== source.occurrenceId || source.replacesExistingUnit !== true) {
    reject('composition_recovery_decision_corrupt', 'The semantic replacement target index is invalid.');
  }
  const attempt = context.state.attempts?.find(item => item?.id === source.attemptId);
  const semanticRepairSource = source.providerSourceKind === 'semantic_repair';
  if (!attempt || (semanticRepairSource
    ? attempt.stage !== source.providerStage || !attempt.stage.startsWith('semantic_repair:')
    : attempt.stage !== `occurrence:${source.occurrenceId}`)) {
    reject('composition_recovery_stale', 'The kept correction no longer identifies its retained source section attempt.');
  }
  let receiptInfo;
  if (attempt.status === 'completed') {
    receiptInfo = receiptOutput(receipt, attempt, { mode: 'semantic_conformance' });
  } else if (attempt.status === 'failed' && attempt.validationFailed === true
    && source.baselineOrigin === 'attached_legacy_recovery_baseline') {
    receiptInfo = receiptOutput(receipt, attempt, { mode: 'attached_legacy_semantic' });
    const predecessor = context.state.unitRecoveryDecisions?.find(item => item?.id === source.predecessorDecisionId);
    if (!predecessor || predecessor.status !== 'kept' || predecessor.source?.mode === 'semantic_conformance'
      || predecessor.source?.attemptId !== source.attemptId || predecessor.source?.occurrenceId !== source.occurrenceId) {
      reject('composition_recovery_stale', 'A failed legacy response can support semantic replacement only through its exact kept correction.');
    }
    const legacy = validateAcceptedCompositionUnitRecovery({ run: context.run, decision: predecessor, receipt, alreadyAttached: true });
    const predecessorAttachment = context.state.unitRecoveryAttachments?.find(item => item?.decisionId === predecessor.id);
    if (!predecessorAttachment || predecessor.proposalSha256 !== source.predecessorProposalSha256
      || hash(predecessorAttachment) !== source.predecessorAttachmentSha256
      || hash(legacy.correctedUnit) !== source.beforeUnitSha256) {
      reject('composition_recovery_stale', 'The semantic replacement no longer matches the exact attached legacy correction baseline.');
    }
  } else {
    reject('composition_recovery_stale', 'Only a completed response or an attached kept legacy correction can support semantic replacement.');
  }
  semanticReceiptMatches(receiptInfo, source);
  if (semanticRepairSource) {
    const proof = semanticRepairProviderProof(context, attempt, receipt, receiptInfo, source.occurrenceId);
    if (source.semanticRepairIntentSha256 !== proof.intent.intentSha256
      || source.semanticRepairAuditSha256 !== proof.audit.auditSha256
      || source.semanticRepairSourceCompositionSha256 !== proof.intent.sourceCompositionSha256
      || source.semanticRepairSourcePlanConformanceSha256 !== proof.intent.sourcePlanConformanceSha256) {
      reject('composition_recovery_stale', 'The manual replacement no longer matches the exact semantic repair intent and audit.');
    }
  }
  const attachmentRecords = context.state.unitRecoveryAttachments ?? [];
  if (!Array.isArray(attachmentRecords)) reject('composition_recovery_stale', 'The saved correction attachments are malformed.');
  const attachment = attachmentRecords.find(item => item?.decisionId === decision.id) ?? null;
  if (alreadyAttached === true && !attachment) reject('composition_recovery_stale', 'The requested attached correction has no immutable attachment record.');
  if (!attachment) {
    if (alreadyAttached === true) reject('composition_recovery_stale', 'The correction has not been attached to the complete arrangement.');
    const semantic = semanticCompositionContext(context, source.occurrenceId, { allowRunningAcceptedReplay: true });
    if (semantic.targetIndex !== targetIndex || semantic.compositionSha256 !== source.compositionSha256
      || semantic.planConformanceSha256 !== source.planConformanceSha256
      || semantic.allUnitsSha256 !== source.allUnitsSha256
      || hash(semantic.unitSha256s) !== hash(source.unitSha256s)
      || hash(context.state.units[targetIndex]) !== source.beforeUnitSha256
      || hash(context.state.units) !== source.allUnitsSha256) {
      reject('composition_recovery_stale', 'The complete score or target unit changed after the correction was reviewed.');
    }
    const prefixUnits = context.state.units.slice(0, targetIndex);
    const rebuilt = buildCandidateInternal({ run: context.run, attemptId: source.attemptId, receipt, occurrenceId: source.occurrenceId, allowRunningAcceptedReplay: true }).candidate;
    const candidateSource = structuredClone(source);
    delete candidateSource.candidateSha256;
    if (rebuilt.candidateSha256 !== source.candidateSha256 || hash(rebuilt.source) !== hash(candidateSource)
      || hash(rebuilt.baselineUnit) !== hash(decision.baselineUnit)
      || hash(rebuilt.baselineCompilationDiagnostics) !== hash(decision.baselineCompilationDiagnostics)) {
      reject('composition_recovery_candidate_mismatch', 'The reviewed semantic baseline cannot be reconstructed from its exact source receipt.');
    }
    const candidate = { ...rebuilt, source: candidateSource };
    const corrected = normalizeSemanticReplacement(decision.correctedUnit, candidate, context, context.occurrences[targetIndex], source);
    const diff = deepDiff(decision.baselineUnit, corrected);
    if (hash(corrected) !== decision.correctedUnitSha256 || hash(diff) !== hash(decision.changes)) {
      reject('composition_recovery_decision_corrupt', 'The saved semantic correction differs from its exact reviewed diff.');
    }
    return { decision: structuredClone(decision), correctedUnit: corrected, correctedUnitSha256: hash(corrected), targetUnitIndex: targetIndex, replacesExistingUnit: true, attached: false };
  }

  const currentAttachment = attachment;
  if (currentAttachment.proposalSha256 !== decision.proposalSha256
    || currentAttachment.occurrenceId !== source.occurrenceId
    || currentAttachment.targetUnitIndex !== targetIndex
    || currentAttachment.replacesExistingUnit !== true
    || currentAttachment.beforeUnitSha256 !== source.beforeUnitSha256
    || currentAttachment.sourceAttemptId !== source.attemptId
    || currentAttachment.parsedOutputSha256 !== source.parsedOutputSha256
    || currentAttachment.sourceAuditSha256 !== source.sourceAuditSha256
    || currentAttachment.correctedUnitSha256 !== decision.correctedUnitSha256) {
    reject('composition_recovery_stale', 'The immutable attachment record differs from the exact kept replacement.');
  }
  const decisions = context.state.unitRecoveryDecisions ?? [];
  const attachedForTarget = attachmentRecords.filter(item =>
    (item?.targetUnitIndex === targetIndex || (item?.targetUnitIndex === undefined && item?.occurrenceId === source.occurrenceId))
    && (item?.replacesExistingUnit === true || item?.replacesExistingUnit === false || item?.replacesExistingUnit === undefined))
    .map(item => ({ item, decision: decisions.find(saved => saved?.id === item.decisionId) }))
    .filter(entry => entry.decision?.status === 'kept'
      && ['semantic_conformance', 'validation_failed', undefined].includes(entry.decision.source?.mode)
      && entry.decision.source?.occurrenceId === source.occurrenceId)
    .sort((left, right) => attachmentRecords.indexOf(left.item) - attachmentRecords.indexOf(right.item));
  if (!attachedForTarget.length || !attachedForTarget.some(entry => entry.decision.id === decision.id)) {
    reject('composition_recovery_stale', 'The kept semantic replacement is missing from its occurrence attachment history.');
  }
  for (let index = 0; index < attachedForTarget.length; index += 1) {
    const entry = attachedForTarget[index];
    const saved = entry.decision;
    verifyDecisionContent(saved);
    const savedSource = saved.source;
    if ((savedSource.targetUnitIndex !== undefined && savedSource.targetUnitIndex !== targetIndex) || savedSource.occurrenceId !== source.occurrenceId
      || savedSource.attemptId !== source.attemptId || savedSource.parsedOutputSha256 !== source.parsedOutputSha256
      || (savedSource.providerSourceKind ?? 'occurrence') !== (source.providerSourceKind ?? 'occurrence')
      || (savedSource.mode === 'semantic_conformance' && savedSource.sourceAuditSha256 !== entry.item.sourceAuditSha256)
      || entry.item.proposalSha256 !== saved.proposalSha256
      || (entry.item.beforeUnitSha256 !== undefined && entry.item.beforeUnitSha256 !== savedSource.beforeUnitSha256)
      || (entry.item.targetUnitIndex !== undefined && entry.item.targetUnitIndex !== targetIndex)
      || (entry.item.replacesExistingUnit !== undefined && entry.item.replacesExistingUnit !== (savedSource.mode === 'semantic_conformance'))
      || entry.item.correctedUnitSha256 !== saved.correctedUnitSha256) {
      reject('composition_recovery_stale', 'A saved semantic correction attachment has inconsistent source pins.');
    }
    if (index > 0) {
      const previous = attachedForTarget[index - 1];
      if (savedSource.mode !== 'semantic_conformance'
        || hash(saved.baselineUnit) !== previous.decision.correctedUnitSha256
        || savedSource.predecessorDecisionId !== previous.decision.id
        || savedSource.predecessorProposalSha256 !== previous.decision.proposalSha256
        || savedSource.predecessorAttachmentSha256 !== hash(previous.item)) {
        reject('composition_recovery_stale', 'The target correction history does not form an exact immutable replacement chain.');
      }
    }
  }
  const latest = attachedForTarget.at(-1);
  if (context.state.units[targetIndex] == null || hash(context.state.units[targetIndex]) !== latest.decision.correctedUnitSha256) {
    reject('composition_recovery_stale', 'The current target unit differs from the latest kept and attached correction.');
  }
  if (alreadyAttached === false && attachedForTarget.some(entry => entry.decision.id === decision.id)) {
    reject('composition_recovery_stale', 'This correction is already attached.');
  }
  if (decision.id === latest.decision.id) {
    const checkedUnits = [];
    for (let index = 0; index < context.state.units.length; index += 1) {
      try {
        const checked = validateCompositionUnitV3(context.state.units[index], {
          planDocument: context.state.planDocument,
          planRevisionId: context.state.baseRevisionId,
          planSha256: context.state.planSha256,
          runId: context.run.id,
          occurrenceId: context.occurrences[index].id
        });
        validateUnitSourceLocks(checked, context.plan, context.state.references, context.occurrences[index]);
        checkedUnits.push(checked);
      } catch (error) { reject('composition_recovery_prefix_invalid', `The attached arrangement is invalid at ${context.occurrences[index].id}: ${error.message}`); }
    }
    try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: checkedUnits }); }
    catch (error) { reject('composition_recovery_prefix_invalid', `The attached motif history is invalid: ${error.message}`); }
  }
  return {
    decision: structuredClone(decision),
    correctedUnit: structuredClone(decision.correctedUnit),
    correctedUnitSha256: decision.correctedUnitSha256,
    targetUnitIndex: targetIndex,
    replacesExistingUnit: true,
    attached: true,
    latestAttachedDecisionId: latest.decision.id
  };
}

function validateLegacyAttached({ context, decision, receipt }) {
  const source = requireObject(decision.source, 'decision.source');
  const occurrenceIndex = context.occurrences.findIndex(item => item.id === source.occurrenceId);
  if (occurrenceIndex < 0
    || (source.targetUnitIndex !== undefined && source.targetUnitIndex !== occurrenceIndex)
    || (source.replacesExistingUnit !== undefined && source.replacesExistingUnit !== false)
    || (source.mode !== undefined && source.mode !== 'validation_failed')) {
    reject('composition_recovery_decision_corrupt', 'The attached failed-attempt correction has an invalid ordered target.');
  }
  const attempt = context.state.attempts?.find(item => item?.id === source.attemptId);
  if (!attempt || attempt.stage !== `occurrence:${source.occurrenceId}` || attempt.validationFailed !== true || attempt.status !== 'failed') {
    reject('composition_recovery_stale', 'The attached correction no longer identifies its retained failed validation result.');
  }
  const receiptInfo = receiptOutput(receipt, attempt);
  if (receiptInfo.parsedOutputSha256 !== source.parsedOutputSha256
    || receiptInfo.rawTextSha256 !== source.rawTextSha256
    || receiptInfo.providerOutputSha256 !== source.providerOutputSha256
    || receiptInfo.providerEvidenceSha256 !== source.providerEvidenceSha256) {
    reject('composition_recovery_stale', 'The immutable failed-attempt receipt changed after its correction was reviewed.');
  }
  const prefixUnits = historicalPrefixUnits(context, decision);
  const strictPrefix = [];
  for (let index = 0; index < prefixUnits.length; index += 1) {
    if (prefixUnits[index]?.occurrenceId !== context.occurrences[index]?.id) reject('composition_recovery_stale', 'The saved correction prefix is not in exact Plan order.');
    try {
      const checked = validateCompositionUnitV3(prefixUnits[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.run.id,
        occurrenceId: context.occurrences[index].id
      });
      validateUnitSourceLocks(checked, context.plan, context.state.references, context.occurrences[index]);
      strictPrefix.push(checked);
    } catch (error) { reject('composition_recovery_prefix_invalid', `Saved original prefix occurrence ${context.occurrences[index].id} is invalid: ${error.message}`); }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: strictPrefix }); }
  catch (error) { reject('composition_recovery_prefix_invalid', `The original correction prefix motif history is invalid: ${error.message}`); }
  const occurrence = context.occurrences[occurrenceIndex];
  const baseline = compileBaseline({ rawOutput: receiptInfo.output, context, occurrence, prefixUnits, contractVersion: attempt.authoringContractVersion ?? 1 });
  const sourceWithoutCandidate = structuredClone(source);
  delete sourceWithoutCandidate.candidateSha256;
  const candidate = {
    schemaVersion: VERSION,
    runId: context.run.id,
    songId: context.run.songId ?? null,
    source: sourceWithoutCandidate,
    baselineUnit: baseline.baselineUnit,
    baselineCompilationDiagnostics: decision.baselineCompilationDiagnostics
  };
  if (hash(baseline.baselineUnit) !== source.baselineUnitSha256
    || (decision.baselineUnit !== undefined && hash(baseline.baselineUnit) !== hash(decision.baselineUnit))
    || hash(baseline.diagnostics) !== hash(decision.baselineCompilationDiagnostics)
    || hash(candidateCore(candidate)) !== source.candidateSha256) {
    reject('composition_recovery_candidate_mismatch', 'The attached failed-attempt baseline cannot be reconstructed from its immutable receipt and prefix.');
  }
  const corrected = normalizeCorrectedUnit(decision.correctedUnit, candidate, context, occurrence, prefixUnits);
  const diff = deepDiff(candidate.baselineUnit, corrected);
  if (hash(corrected) !== decision.correctedUnitSha256 || hash(diff) !== hash(decision.changes)) {
    reject('composition_recovery_decision_corrupt', 'The attached failed-attempt correction no longer matches its exact reviewed change set.');
  }
  const attachment = context.state.unitRecoveryAttachments?.find(item => item?.decisionId === decision.id);
  if (!attachment || attachment.proposalSha256 !== decision.proposalSha256
    || attachment.occurrenceId !== source.occurrenceId
    || attachment.correctedUnitSha256 !== decision.correctedUnitSha256
    || attachment.sourceAttemptId !== source.attemptId
    || attachment.parsedOutputSha256 !== source.parsedOutputSha256
    || (attachment.targetUnitIndex !== undefined && attachment.targetUnitIndex !== occurrenceIndex)
    || (attachment.replacesExistingUnit !== undefined && attachment.replacesExistingUnit !== false)
    || (attachment.beforeUnitSha256 !== undefined && attachment.beforeUnitSha256 !== source.baselineUnitSha256)
    || (attachment.sourceAuditSha256 !== undefined && attachment.sourceAuditSha256 !== source.sourceAuditSha256)) {
    reject('composition_recovery_stale', 'The immutable append attachment record does not match the reviewed correction.');
  }
  const targetAttachments = (context.state.unitRecoveryAttachments ?? [])
    .filter(item => item?.targetUnitIndex === occurrenceIndex || (item?.targetUnitIndex === undefined && item?.occurrenceId === source.occurrenceId))
    .map(item => ({ item, decision: context.state.unitRecoveryDecisions?.find(saved => saved?.id === item.decisionId) }))
    .filter(entry => entry.decision?.status === 'kept')
    .sort((left, right) => context.state.unitRecoveryAttachments.indexOf(left.item) - context.state.unitRecoveryAttachments.indexOf(right.item));
  const selectedIndex = targetAttachments.findIndex(entry => entry.decision.id === decision.id);
  if (selectedIndex < 0) reject('composition_recovery_stale', 'The legacy correction is missing from its target attachment history.');
  let latestTargetDecision = decision;
  for (let index = selectedIndex + 1; index < targetAttachments.length; index += 1) {
    const prior = latestTargetDecision;
    const entry = targetAttachments[index];
    const later = entry.decision;
    const laterSource = later.source ?? {};
    if (laterSource.mode !== 'semantic_conformance') reject('composition_recovery_stale', 'An attached correction supersedes this legacy section without an authenticated semantic replacement link.');
    verifyDecisionContent(later);
    if (laterSource.targetUnitIndex !== occurrenceIndex || laterSource.occurrenceId !== source.occurrenceId
      || laterSource.beforeUnitSha256 !== prior.correctedUnitSha256
      || hash(later.baselineUnit) !== prior.correctedUnitSha256
      || laterSource.predecessorDecisionId !== prior.id
      || laterSource.predecessorProposalSha256 !== prior.proposalSha256
      || laterSource.predecessorAttachmentSha256 !== hash(targetAttachments[index - 1].item)
      || laterSource.attemptId !== source.attemptId
      || laterSource.parsedOutputSha256 !== source.parsedOutputSha256
      || laterSource.rawTextSha256 !== source.rawTextSha256
      || laterSource.providerOutputSha256 !== source.providerOutputSha256
      || laterSource.providerEvidenceSha256 !== source.providerEvidenceSha256
      || entry.item.proposalSha256 !== later.proposalSha256
      || entry.item.sourceAuditSha256 !== laterSource.sourceAuditSha256
      || entry.item.beforeUnitSha256 !== laterSource.beforeUnitSha256
      || entry.item.correctedUnitSha256 !== later.correctedUnitSha256) {
      reject('composition_recovery_stale', 'The later semantic correction does not form an exact continuation of the attached legacy decision.');
    }
    latestTargetDecision = later;
  }
  if (context.state.units.length <= occurrenceIndex || hash(context.state.units[occurrenceIndex]) !== latestTargetDecision.correctedUnitSha256) {
    reject('composition_recovery_stale', 'The current unit differs from the latest attached correction at its Plan position.');
  }
  const checkedUnits = [];
  for (let index = 0; index < context.state.units.length; index += 1) {
    if (context.state.units[index]?.occurrenceId !== context.occurrences[index]?.id) reject('composition_recovery_stale', 'Current saved units are not an ordered Plan prefix.');
    try {
      const checked = validateCompositionUnitV3(context.state.units[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: context.run.id,
        occurrenceId: context.occurrences[index].id
      });
      validateUnitSourceLocks(checked, context.plan, context.state.references, context.occurrences[index]);
      checkedUnits.push(checked);
    } catch (error) { reject('composition_recovery_prefix_invalid', `The attached arrangement is invalid at ${context.occurrences[index].id}: ${error.message}`); }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: checkedUnits }); }
  catch (error) { reject('composition_recovery_prefix_invalid', `The attached motif history is invalid: ${error.message}`); }
  return { decision: structuredClone(decision), correctedUnit: corrected, correctedUnitSha256: hash(corrected), targetUnitIndex: occurrenceIndex, replacesExistingUnit: false, attached: true };
}

export function validateAcceptedCompositionUnitRecovery({ run, decision, receipt, alreadyAttached } = {}) {
  verifyDecisionContent(decision);
  const context = planContext(run);
  const persistedDecision = context.state.unitRecoveryDecisions?.find(item => item?.id === decision.id);
  if (!persistedDecision || persistedDecision.status !== 'kept'
    || persistedDecision.proposalSha256 !== decision.proposalSha256
    || hash(withoutProposalHash(persistedDecision)) !== hash(withoutProposalHash(decision))) {
    reject('composition_recovery_stale', 'The kept correction is not the immutable decision saved on this run.');
  }
  if (decision.runId !== run.id || (decision.songId ?? null) !== (run.songId ?? null)) reject('composition_recovery_stale', 'The kept correction belongs to another run.');
  if (decision.source?.mode === 'semantic_conformance') {
    return validateSemanticAccepted({ context, decision, receipt, alreadyAttached });
  }
  if (alreadyAttached === true) return validateLegacyAttached({ context, decision, receipt });
  const source = requireObject(decision.source, 'decision.source');
  if (source.reviewId !== run.reviewId || source.baseRevisionId !== context.state.baseRevisionId
    || source.planSha256 !== context.state.planSha256 || source.referenceSetSha256 !== context.state.referenceSetSha256) {
    reject('composition_recovery_stale', 'The approved Plan or reference set changed after this correction was reviewed.');
  }
  if (source.attemptId == null || source.occurrenceId == null || source.candidateSha256 == null) reject('composition_recovery_decision_corrupt', 'The kept correction has incomplete source identity pins.');
  const occurrenceIndex = context.occurrences.findIndex(item => item.id === source.occurrenceId);
  if (occurrenceIndex < 0) reject('composition_recovery_stale', 'The recovered occurrence is not in the reviewed Plan.');
  const attempt = context.state.attempts?.find(item => item?.id === source.attemptId);
  if (!attempt || attempt.stage !== `occurrence:${source.occurrenceId}` || attempt.validationFailed !== true || attempt.status !== 'failed') {
    reject('composition_recovery_stale', 'The kept correction no longer identifies its failed validation attempt.');
  }
  const receiptInfo = receiptOutput(receipt, attempt);
  if (receiptInfo.parsedOutputSha256 !== source.parsedOutputSha256
    || receiptInfo.rawTextSha256 !== source.rawTextSha256
    || receiptInfo.providerOutputSha256 !== source.providerOutputSha256
    || receiptInfo.providerEvidenceSha256 !== source.providerEvidenceSha256) {
    reject('composition_recovery_stale', 'The immutable source provider receipt changed after review.');
  }
  const isAttached = context.state.units.length > occurrenceIndex;
  const prefixUnits = context.state.units.slice(0, occurrenceIndex);
  if (!isAttached && context.state.units.length !== occurrenceIndex) reject('composition_recovery_stale', 'A later occurrence cannot precede the kept correction.');
  if (isAttached && context.state.units.length > context.occurrences.length) reject('composition_recovery_stale', 'The saved units exceed the reviewed Plan.');
  if (hash(prefixUnits) !== source.prefixUnitsSha256) {
    reject('composition_recovery_stale', 'The accepted prefix differs from the exact source snapshot.');
  }
  const occurrence = context.occurrences[occurrenceIndex];
  const baseline = compileBaseline({ rawOutput: receiptInfo.output, context, occurrence, prefixUnits, contractVersion: attempt.authoringContractVersion ?? 1 });
  const candidate = {
    schemaVersion: VERSION,
    runId: run.id,
    songId: run.songId ?? null,
    source: structuredClone(source),
    baselineUnit: baseline.baselineUnit,
    baselineCompilationDiagnostics: decision.baselineCompilationDiagnostics
  };
  delete candidate.source.candidateSha256;
  const candidateSha256 = hash(candidateCore(candidate));
  if (candidateSha256 !== source.candidateSha256 || hash(baseline.baselineUnit) !== source.baselineUnitSha256
    || hash(baseline.diagnostics) !== hash(decision.baselineCompilationDiagnostics)) {
    reject('composition_recovery_candidate_mismatch', 'The original failed provider candidate no longer matches the kept correction.');
  }
  const strictPrefix = [];
  const unitsToValidate = isAttached ? context.state.units : prefixUnits;
  for (let index = 0; index < unitsToValidate.length; index += 1) {
    let checked;
    try {
      checked = validateCompositionUnitV3(unitsToValidate[index], {
        planDocument: context.state.planDocument,
        planRevisionId: context.state.baseRevisionId,
        planSha256: context.state.planSha256,
        runId: run.id,
        occurrenceId: context.occurrences[index].id
      });
      validateUnitSourceLocks(checked, context.plan, context.state.references, context.occurrences[index]);
    } catch (error) { reject('composition_recovery_prefix_invalid', `Saved occurrence ${context.occurrences[index].id} is not valid for section recovery: ${error.message}`); }
    strictPrefix.push(checked);
  }
  if (isAttached) {
    if (hash(strictPrefix[occurrenceIndex]) !== decision.correctedUnitSha256) {
      reject('composition_recovery_stale', 'The attached occurrence differs from the exact corrected unit that was kept.');
    }
  }
  try { validateCompositionUnitMotifHistoryV3({ planDocument: context.state.planDocument, units: strictPrefix }); }
  catch (error) { reject('composition_recovery_prefix_invalid', `The saved motif history is no longer valid: ${error.message}`); }
  const candidateForValidation = { ...candidate, candidateSha256 };
  const corrected = normalizeCorrectedUnit(decision.correctedUnit, candidateForValidation, context, occurrence, prefixUnits);
  const correctedUnitSha256 = hash(corrected);
  if (correctedUnitSha256 !== decision.correctedUnitSha256 || stableJson(corrected) !== stableJson(decision.correctedUnit)) {
    reject('composition_recovery_decision_corrupt', 'The kept corrected unit no longer passes deterministic full validation.');
  }
  const changes = deepDiff(candidate.baselineUnit, corrected);
  if (!changes.length || hash(changes) !== hash(decision.changes)) reject('composition_recovery_decision_corrupt', 'The saved exact correction diff does not match its source and corrected units.');
  // Resume may already have attached this exact correction; any later metadata rewrite also requires a separately reviewed recovery.
  return { decision: structuredClone(decision), correctedUnit: corrected, candidateSha256, correctedUnitSha256,
    targetUnitIndex: occurrenceIndex, replacesExistingUnit: false };
}
