import { createHash } from 'node:crypto';
import { HttpError, stableJson, stableUuid } from './domain.mjs';
import { blankSongPlan } from './song-plan.mjs';
import { compileCoproducerProposal } from './coproducer.mjs';

export const outlineRecoveryHash = value => createHash('sha256').update(stableJson(value)).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const unavailable = () => { throw new HttpError(409, 'saved_outline_unavailable', 'This saved response cannot be restored against the current Song and its original inputs. Nothing was changed or sent to the model.'); };

/** Provider-boundary compatibility only. Never sort, fill gaps, coerce strings,
 * repair duplicate ordinals or alter canonical Song Plan validation. */
export function normalizeProviderOutlineOrdinals(response) {
  const operations = response?.operations;
  if (!Array.isArray(operations) || operations.length !== 1 || operations[0]?.type !== 'set_outline') return { response, normalization: null };
  const sequence = operations[0].outline?.sequence;
  if (!Array.isArray(sequence) || sequence.length < 1 || sequence.length > 128
      || !sequence.every((entry, index) => entry && Number.isSafeInteger(entry.order) && entry.order === index)) return { response, normalization: null };
  const normalized = structuredClone(response);
  normalized.operations[0].outline.sequence.forEach((entry, index) => { entry.order = index + 1; });
  return {
    response: normalized,
    normalization: {
      kind: 'outline_sequence_zero_based_to_one_based',
      path: 'operations[0].outline.sequence',
      originalOrders: sequence.map(entry => entry.order),
      canonicalOrders: sequence.map((_, index) => index + 1),
      rawProposalSha256: outlineRecoveryHash(response),
      normalizedProposalSha256: outlineRecoveryHash(normalized)
    }
  };
}

export function outlineSourceBinding({ document, context, materials }) {
  return {
    schemaVersion: 1,
    sourceDocumentSha256: outlineRecoveryHash(document),
    context: structuredClone(context ?? null),
    materials: structuredClone(materials ?? { lyrics: '', referenceNotes: '' }),
    contextSha256: outlineRecoveryHash(context ?? null),
    materialsSha256: outlineRecoveryHash(materials ?? { lyrics: '', referenceNotes: '' })
  };
}

export function savedOutlineIdentity({ songId, history, failureMessageId, baseRevisionId }) {
  const notice = history?.messages?.find(item => same(item.id, failureMessageId));
  const failure = notice?.context?.failure;
  const request = history?.messages?.find(item => same(item.id, failure?.messageId));
  if (!notice || notice.role !== 'assistant' || notice.kind !== 'notice'
      || !request || request.role !== 'user' || request.kind !== 'request'
      || !same(notice.threadId, request.threadId) || !same(history.thread?.songId, songId)
      || !same(notice.threadId, history.thread?.id)
      || failure.stage !== 'proposal_validation' || !same(failure.baseRevisionId, baseRevisionId)
      || failure.validationError?.code !== 'coproducer_response_invalid'
      || failure.validationError?.message !== 'response.outline.sequence[0].order: must equal 1.'
      || request.context?.conversationMode !== true || request.context?.audioExecution
      || Object.hasOwn(failure.structuredProposal ?? {}, 'audioAction')) unavailable();
  const context = request.context;
  if (!((context.kind === 'song' && same(context.id, songId) && same(context.basePlanRevisionId, baseRevisionId))
      || (context.kind === 'plan_revision' && same(context.id, baseRevisionId)))) unavailable();
  if (context.rationalSelection || context.compositionSelection) unavailable();
  const normalized = normalizeProviderOutlineOrdinals(failure.structuredProposal);
  if (!normalized.normalization) unavailable();
  return { notice, failure, request, ...normalized,
    proposalId: stableUuid(`saved-outline-recovery:${notice.id.toLowerCase()}`) };
}

/** Only the saved failed outline is compiled. Reference/material inputs must
 * be retained exactly; old evidence is eligible only for an empty initial
 * Plan with no supplied/inherited materials or linked reference context. */
export function compileSavedOutlineRecovery({ songId, history, plan, failureMessageId, baseRevisionId }) {
  const selected = savedOutlineIdentity({ songId, history, failureMessageId, baseRevisionId });
  const { request, failure, notice, response, normalization } = selected;
  if (!same(plan?.currentRevision?.id, baseRevisionId)) unavailable();
  const requestedAt = new Date(request.createdAt).getTime();
  if (!Number.isFinite(requestedAt) || history.messages.some(item => item.role === 'user' && item.kind === 'request'
      && !same(item.id, request.id) && new Date(item.createdAt).getTime() >= requestedAt)) unavailable();
  const document = plan.currentRevision.document;
  let binding = failure.sourceBinding;
  if (binding) {
    if (binding.schemaVersion !== 1 || binding.sourceDocumentSha256 !== outlineRecoveryHash(document)
        || binding.contextSha256 !== outlineRecoveryHash(request.context)
        || binding.contextSha256 !== outlineRecoveryHash(binding.context)
        || binding.materialsSha256 !== outlineRecoveryHash(binding.materials)
        || typeof binding.materials?.lyrics !== 'string' || typeof binding.materials?.referenceNotes !== 'string') unavailable();
  } else {
    if (stableJson(document) !== stableJson(blankSongPlan()) || request.context.materials
        || history.messages.some(item => new Date(item.createdAt).getTime() <= requestedAt && item.context?.materials)) unavailable();
    binding = outlineSourceBinding({ document, context: request.context, materials: { lyrics: '', referenceNotes: '' } });
  }
  const compiled = compileCoproducerProposal({ document, response, idSeed: request.id.toLowerCase(), baseRevisionId,
    context: binding.context, materials: binding.materials, requestMessage: request.content, requestMode: 'conversation', conversationIdeas: [] });
  if (compiled.operations.length !== 1 || compiled.operations[0].type !== 'set_outline') unavailable();
  return { ...selected, compiled,
    recoveryContext: {
      kind: 'saved_outline_recovery', failureMessageId: notice.id.toLowerCase(), requestMessageId: request.id.toLowerCase(),
      baseRevisionId: baseRevisionId.toLowerCase(), requestContentSha256: outlineRecoveryHash(request.content), sourceBinding: binding,
      structuredProposal: structuredClone(failure.structuredProposal), normalization,
      referenceBinding: failure.sourceBinding ? 'retained_context_and_materials' : 'empty_initial_plan_no_reference_inputs',
      modelReplayed: false, audioProduced: false
    }
  };
}

export function recoverableSavedOutlines({ songId, history, plan }) {
  return (history?.messages ?? []).flatMap(notice => {
    try {
      const failure = notice.context?.failure;
      if (!failure?.structuredProposal) return [];
      const selected = compileSavedOutlineRecovery({ songId, history, plan, failureMessageId: notice.id, baseRevisionId: failure.baseRevisionId });
      if (history.proposals?.some(item => same(item.id, selected.proposalId))) return [];
      return [{ failureMessageId: notice.id, requestMessageId: selected.request.id, baseRevisionId: failure.baseRevisionId,
        summary: selected.compiled.summary, normalization: selected.normalization.kind }];
    } catch { return []; }
  });
}
